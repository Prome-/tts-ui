import { useEffect, useRef, useState } from 'react'
import { base64ToWavUrl } from './lib/audio.js'
import { api } from './lib/config.js'

const KNOWN_VOICES = ['alba', 'anna', 'eve', 'vera']

function extractDetail(data) {
  if (!data || data.detail == null) return null
  if (typeof data.detail === 'string') return data.detail
  if (Array.isArray(data.detail)) {
    return data.detail
      .map((d) => {
        const loc = Array.isArray(d.loc) ? d.loc.filter((x) => x !== 'body').join('.') : ''
        return loc ? `${loc}: ${d.msg}` : d.msg
      })
      .join('; ')
  }
  return JSON.stringify(data.detail)
}

// The original single-shot playground: text in, one WAV out.
export default function Studio() {
  const [text, setText] = useState('')
  const [voiceMode, setVoiceMode] = useState('preset')
  const [voice, setVoice] = useState('')
  const [voiceDescription, setVoiceDescription] = useState('')
  const [seed, setSeed] = useState('')
  const [normalize, setNormalize] = useState(false)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)
  const audioUrlRef = useRef(null)

  useEffect(() => {
    return () => {
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current)
    }
  }, [])

  const seedNum = seed === '' ? null : Number(seed)
  const seedValid = seedNum === null || (Number.isInteger(seedNum) && seedNum >= 1 && seedNum <= 1000)
  const voiceChoiceValid = voiceMode === 'preset' || voiceDescription.trim().length > 0
  const canSynthesize = text.trim().length > 0 && seedValid && voiceChoiceValid && !busy

  async function synthesize() {
    setBusy(true)
    setError(null)
    try {
      const body = { text }
      if (voiceMode === 'preset' && voice.trim()) body.voice = voice.trim()
      if (voiceMode === 'description' && voiceDescription.trim())
        body.voice_description = voiceDescription.trim()
      if (seedNum !== null) body.seed = seedNum
      if (normalize) body.normalize_text = true

      const r = await fetch(`${api('tts')}/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await r.json().catch(() => null)
      if (!r.ok) throw new Error(extractDetail(data) || `HTTP ${r.status}`)

      const url = base64ToWavUrl(data.audio_base64)
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current)
      audioUrlRef.current = url
      setResult({
        url,
        sizeKb: Math.round((data.audio_base64.length * 3) / 4 / 1024),
        sampleRate: data.sample_rate,
        seed: data.seed,
        timeUsed: data.time_used,
        rtf: data.rtf,
        fid: data.fid,
      })
    } catch (e) {
      setError(e.message || String(e))
      setResult(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="studio">
      <section className="card">
        <label className="field">
          <span>
            Text <em>({text.length} chars)</em>
          </span>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type the text to speak…"
            rows={5}
          />
        </label>

        <div className="field">
          <span>Voice source</span>
          <div className="segmented" role="radiogroup" aria-label="Voice source">
            <button
              type="button"
              className={voiceMode === 'preset' ? 'active' : ''}
              onClick={() => setVoiceMode('preset')}
            >
              Preset voice
            </button>
            <button
              type="button"
              className={voiceMode === 'description' ? 'active' : ''}
              onClick={() => setVoiceMode('description')}
            >
              Described voice
            </button>
          </div>
          <p className="hint">
            {voiceMode === 'preset'
              ? 'Pick a bundle preset or type any name (the bundle offers 27; an unknown name returns a list of valid ones).'
              : 'Describe the voice in words, e.g. "a gruff old sailor".'}
          </p>
        </div>

        {voiceMode === 'preset' ? (
          <label className="field">
            <span>Voice name</span>
            <input
              list="known-voices"
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              placeholder="default (omit) or e.g. alba"
            />
            <datalist id="known-voices">
              {KNOWN_VOICES.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </label>
        ) : (
          <label className="field">
            <span>Voice description</span>
            <input
              value={voiceDescription}
              onChange={(e) => setVoiceDescription(e.target.value)}
              placeholder="a gruff old sailor"
            />
          </label>
        )}

        <div className="row">
          <label className="field small">
            <span>Seed (1–1000, optional)</span>
            <input
              type="number"
              min="1"
              max="1000"
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
              className={!seedValid ? 'invalid' : ''}
              placeholder="random"
            />
            {!seedValid && <em className="error-text">Must be a whole number 1–1000.</em>}
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={normalize}
              onChange={(e) => setNormalize(e.target.checked)}
            />
            <span>
              Normalize text
              <em> — expand symbols &amp; numbers before speaking</em>
            </span>
          </label>
        </div>

        <button className="primary" disabled={!canSynthesize} onClick={synthesize}>
          {busy ? 'Synthesizing…' : 'Synthesize'}
        </button>
      </section>

      {error && (
        <section className="card error-card" role="alert">
          <strong>Request failed.</strong> {error}
        </section>
      )}

      {result && (
        <section className="card">
          <h2>Result</h2>
          <audio controls src={result.url} autoPlay />
          <div className="stats">
            <span>{result.timeUsed.toFixed(2)} s generated</span>
            <span>RTF {result.rtf != null ? result.rtf.toFixed(2) : '—'}</span>
            <span>seed {result.seed}</span>
            <span>{(result.sampleRate / 1000).toFixed(0)} kHz</span>
            <span>~{result.sizeKb} KB</span>
          </div>
          <a className="download" href={result.url} download={`velvetvoice-${result.fid || 'take'}.wav`}>
            Download WAV
          </a>
        </section>
      )}
    </div>
  )
}
