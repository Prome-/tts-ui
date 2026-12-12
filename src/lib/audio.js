// Microphone capture -> 16 kHz mono 16-bit WAV.
// We build the WAV ourselves instead of using MediaRecorder because Whisper
// servers accept WAV without needing ffmpeg for webm/opus.

const TARGET_RATE = 16000

export async function startRecording({ onTick } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })

  // Asking for 16 kHz makes the browser resample for us.
  const ctx = new AudioContext({ sampleRate: TARGET_RATE })
  const source = ctx.createMediaStreamSource(stream)
  const processor = ctx.createScriptProcessor(4096, 1, 1)
  const chunks = []
  let stopped = false

  processor.onaudioprocess = (e) => {
    chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)))
  }

  // A muted sink keeps the graph running without monitoring the mic.
  const sink = ctx.createGain()
  sink.gain.value = 0
  source.connect(processor)
  processor.connect(sink)
  sink.connect(ctx.destination)

  const startedAt = performance.now()
  const timer = onTick
    ? setInterval(() => onTick((performance.now() - startedAt) / 1000), 200)
    : null

  const teardown = async () => {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    processor.disconnect()
    source.disconnect()
    sink.disconnect()
    stream.getTracks().forEach((t) => t.stop())
    if (ctx.state !== 'closed') await ctx.close()
  }

  return {
    async stop() {
      const seconds = (performance.now() - startedAt) / 1000
      await teardown()
      const { peak, rms } = analyze(chunks)
      const wav = encodeWav(chunks, TARGET_RATE)
      return { blob: wav, seconds, peak, rms }
    },
    async cancel() {
      await teardown()
    },
  }
}

// Peak and RMS of everything captured, so callers can reject near-silence
// before spending a transcription on it (Whisper invents words on silence).
function analyze(chunks) {
  let peak = 0
  let sum = 0
  let count = 0
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const v = chunk[i]
      const abs = v < 0 ? -v : v
      if (abs > peak) peak = abs
      sum += v * v
      count++
    }
  }
  return { peak, rms: count ? Math.sqrt(sum / count) : 0 }
}

function floatTo16BitPCM(view, offset, samples) {
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
}

export function encodeWav(chunks, sampleRate) {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const buffer = new ArrayBuffer(44 + total * 2)
  const view = new DataView(buffer)

  const writeString = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }

  writeString(0, 'RIFF')
  view.setUint32(4, 36 + total * 2, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM subchunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeString(36, 'data')
  view.setUint32(40, total * 2, true)

  let offset = 44
  for (const chunk of chunks) {
    floatTo16BitPCM(view, offset, chunk)
    offset += chunk.length * 2
  }

  return new Blob([buffer], { type: 'audio/wav' })
}

export function base64ToBytes(b64) {
  // NB: Uint8Array.from(atob(x), c => c.charCodeAt(0)) is ~20x slower (a JS
  // callback per byte, 60-100 ms on a 500 KB clip) and stalls audio playback.
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

export function base64ToWavUrl(b64) {
  const bytes = base64ToBytes(b64)
  return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
}
