// Text preparation + a continuous, single-stream speech queue.
//
// Design note (after a stutter report): earlier versions scheduled clips on the
// Web Audio clock. That path misbehaved, while plain <audio src=blob> playback of
// the same bytes was verified clean in the browser. So: decode the engine's WAV
// clips ourselves, trim their silence, concatenate consecutive clips into ONE WAV,
// and play that with a single <audio> element. Never more than one element exists,
// so simultaneous/overlapping playback is structurally impossible.

import { base64ToBytes } from './audio.js'
import { api } from './config.js'

const LOOKAHEAD = 3 // sentences kept synthesised ahead of playback
const BATCH_SENTENCES = 3 // max sentences merged into one played file
const BATCH_SECONDS = 7 // ...or this much audio, whichever comes first
const LEAD_MS = 40 // kept at the start of each clip
const TRAIL_MS = 120 // kept at the end: a natural sentence pause, not dead air
const SILENCE = 0.005 // ~-46 dBFS edge threshold

// ---------------------------------------------------------------- text helpers

export function toSpeakable(markdown) {
  let t = markdown
  t = t.replace(/```[\s\S]*?```/g, ' ') // fenced code blocks: skip entirely
  t = t.replace(/`([^`]+)`/g, '$1') // inline code: keep the words
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links -> link text
  t = t.replace(/https?:\/\/\S+/g, 'link')
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '') // headings
  t = t.replace(/^\s*[-*+]\s+/gm, '') // bullets
  t = t.replace(/^\s*\d+[.)]\s+/gm, '') // ordered list markers
  t = t.replace(/(\*\*|__|\*|_|~~)/g, '') // emphasis
  t = t.replace(/^\s*>\s?/gm, '') // blockquote
  t = t.replace(/^\s*[-*_]{3,}\s*$/gm, ' ') // rules
  t = t.replace(/<[^>]+>/g, ' ') // stray html
  return t.replace(/\s+/g, ' ').trim()
}

export function takeSentences(buffer, { force = false } = {}) {
  const sentences = []
  let rest = buffer
  const boundary = /[.!?…]["')\]]*\s+|\n{2,}/g
  let match
  let last = 0
  while ((match = boundary.exec(rest)) !== null) {
    const cut = match.index + match[0].length
    const piece = rest.slice(last, cut).trim()
    if (piece) sentences.push(piece)
    last = cut
  }
  rest = rest.slice(last)

  while (rest.length > 400) {
    const space = rest.lastIndexOf(' ', 400)
    const cut = space > 200 ? space : 400
    sentences.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trimStart()
  }

  if (force) {
    if (rest.trim()) sentences.push(rest.trim())
    rest = ''
  }
  return [sentences, rest]
}

// ------------------------------------------------------------- WAV in / out

// Minimal RIFF reader: mono downmix of 16-bit PCM (what VelvetVoice returns).
export function parseWav(arrayBuffer) {
  const dv = new DataView(arrayBuffer)
  if (dv.getUint32(0, false) !== 0x52494646) throw new Error('not RIFF')
  let off = 12
  let fmt = null
  while (off + 8 <= arrayBuffer.byteLength) {
    const id = String.fromCharCode(
      dv.getUint8(off),
      dv.getUint8(off + 1),
      dv.getUint8(off + 2),
      dv.getUint8(off + 3),
    )
    const size = dv.getUint32(off + 4, true)
    if (id === 'fmt ') {
      fmt = {
        format: dv.getUint16(off + 8, true),
        channels: dv.getUint16(off + 10, true),
        rate: dv.getUint32(off + 12, true),
        bits: dv.getUint16(off + 22, true),
      }
    } else if (id === 'data') {
      if (!fmt) throw new Error('data before fmt')
      if (fmt.format !== 1 || fmt.bits !== 16) {
        throw new Error(`unsupported wav: format ${fmt.format}, ${fmt.bits}-bit`)
      }
      const frames = Math.floor(size / (fmt.channels * 2))
      const out = new Int16Array(frames)
      for (let i = 0; i < frames; i++) {
        // downmix to mono by averaging channels
        let sum = 0
        for (let c = 0; c < fmt.channels; c++) {
          sum += dv.getInt16(off + 8 + (i * fmt.channels + c) * 2, true)
        }
        out[i] = Math.round(sum / fmt.channels)
      }
      return { rate: fmt.rate, samples: out }
    }
    off += 8 + size + (size % 2)
  }
  throw new Error('no data chunk')
}

// Audible range of a clip, padded by the pauses we want to keep.
export function trimRange(samples, sampleRate, threshold = SILENCE) {
  let first = 0
  while (first < samples.length && Math.abs(samples[first]) < threshold) first++
  if (first === samples.length) return null
  let last = samples.length - 1
  while (last > first && Math.abs(samples[last]) < threshold) last--

  const leadPad = Math.round((LEAD_MS / 1000) * sampleRate)
  const trailPad = Math.round((TRAIL_MS / 1000) * sampleRate)
  return [Math.max(0, first - leadPad), Math.min(samples.length, last + 1 + trailPad)]
}

export function trimClip(clip) {
  const [start, end] = trimRange(clip.samples, clip.rate, SILENCE * 32768) || [
    0,
    clip.samples.length,
  ]
  return { rate: clip.rate, samples: clip.samples.subarray(start, end) }
}

// Join clips into one PCM16 mono WAV.
export function encodeWav(clips, rate) {
  const total = clips.reduce((n, c) => n + c.samples.length, 0)
  const buffer = new ArrayBuffer(44 + total * 2)
  const dv = new DataView(buffer)
  const str = (o, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i))
  }
  str(0, 'RIFF')
  dv.setUint32(4, 36 + total * 2, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  dv.setUint32(16, 16, true)
  dv.setUint16(20, 1, true)
  dv.setUint16(22, 1, true)
  dv.setUint32(24, rate, true)
  dv.setUint32(28, rate * 2, true)
  dv.setUint16(32, 2, true)
  dv.setUint16(34, 16, true)
  str(36, 'data')
  dv.setUint32(40, total * 2, true)

  let off = 44
  for (const c of clips) {
    for (let i = 0; i < c.samples.length; i++, off += 2) {
      dv.setInt16(off, c.samples[i], true)
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

// ------------------------------------------------------------------- network

export async function synthesizeSentence(text, { signal } = {}) {
  const res = await fetch(`${api('tts')}/synthesize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    signal,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const detail =
      typeof data?.detail === 'string'
        ? data.detail
        : Array.isArray(data?.detail)
          ? data.detail.map((d) => d.msg).join('; ')
          : `HTTP ${res.status}`
    throw new Error(detail)
  }
  return data
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------------- speaker

export class Speaker {
  constructor({ onState } = {}) {
    this.onState = onState || (() => {})
    this.gen = 0
    this.cancelled = true // nothing plays until a turn enqueues text
    this.reset()
  }

  reset() {
    this.#teardownAudio()
    this.gen++
    this.texts = [] // sentences still to synthesise
    this.clips = [] // synthesised, trimmed clips in play order
    this.busySynthesis = false
    this.ended = false
    this.running = false
    this.cancelled = false
  }

  enqueue(sentence) {
    if (this.cancelled) return
    const text = toSpeakable(sentence)
    if (!text) return
    this.texts.push(text)
    this.#pump()
  }

  // No more text will arrive for this turn.
  finish() {
    this.ended = true
    this.#pump()
  }

  // Synthesise strictly in order, one at a time (the engine serialises anyway).
  async #synthLoop(token) {
    if (this.busySynthesis) return
    this.busySynthesis = true
    try {
      while (!this.cancelled && token === this.gen && this.texts.length) {
        const text = this.texts.shift()
        if (!this.clips.length) this.onState('synthesizing')
        try {
          const data = await synthesizeSentence(text)
          if (this.cancelled || token !== this.gen) return
          const bytes = base64ToBytes(data.audio_base64)
          const clip = trimClip(parseWav(bytes.buffer))
          if (clip.samples.length) this.clips.push(clip)
        } catch (err) {
          if (!this.cancelled) console.warn('TTS failed:', err.message)
        }
      }
    } finally {
      this.busySynthesis = false
    }
  }

  async #pump() {
    if (this.running || this.cancelled) return
    const token = ++this.gen
    this.running = true
    try {
      while (token === this.gen && !this.cancelled) {
        this.#synthLoop(token) // detached: keeps clips flowing during playback

        if (!this.clips.length) {
          if (this.ended && !this.busySynthesis && !this.texts.length) break
          await sleep(30)
          continue
        }

        // Merge whatever is ready (bounded by count and duration) into one file.
        const batch = [this.clips.shift()]
        let seconds = batch[0].samples.length / batch[0].rate
        while (
          this.clips.length &&
          batch.length < BATCH_SENTENCES &&
          seconds < BATCH_SECONDS &&
          this.clips[0].rate === batch[0].rate
        ) {
          const next = this.clips.shift()
          seconds += next.samples.length / next.rate
          batch.push(next)
        }

        this.onState('speaking')
        await this.#play(encodeWav(batch, batch[0].rate))
      }
    } finally {
      if (token === this.gen) {
        this.running = false
        if (!this.cancelled) this.onState('idle')
      }
    }
  }

  // One <audio> element, one blob URL, resolved when it finishes.
  #play(blob) {
    return new Promise((resolve) => {
      if (this.cancelled) return resolve()

      // One element for the lifetime of the speaker: creating a fresh <audio>
      // per batch opens a new device stream each time, and some output paths
      // (device pop-suppression, Bluetooth, sound servers) ramp the gain in on
      // every new stream. Reusing it keeps the playback path warm.
      const el = this.#element()
      const url = URL.createObjectURL(blob)
      this.url = url
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        el.onended = null
        el.onerror = null
        el.pause()
        URL.revokeObjectURL(url)
        if (this.url === url) this.url = null
        this.finishPlay = null
        resolve()
      }
      this.finishPlay = done
      el.onended = done
      el.onerror = done
      el.volume = 1 // explicit: never inherit a volume ramp from the element
      el.src = url
      el.play().catch(done) // autoplay blocked: don't wedge the queue
    })
  }

  #element() {
    if (!this.el) {
      this.el = new Audio()
      this.el.preload = 'auto'
      this.el.volume = 1
    }
    return this.el
  }

  #teardownAudio() {
    if (this.el) {
      try {
        this.el.pause()
        this.el.removeAttribute('src')
      } catch {
        /* ignore */
      }
    }
    if (this.url) {
      URL.revokeObjectURL(this.url)
      this.url = null
    }
    if (this.finishPlay) {
      const done = this.finishPlay
      this.finishPlay = null
      done()
    }
  }

  stop() {
    this.cancelled = true
    this.gen++
    this.texts = []
    this.clips = []
    this.#teardownAudio()
    this.onState('idle')
  }
}
