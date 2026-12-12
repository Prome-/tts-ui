import { useEffect, useRef, useState } from 'react'
import { startRecording } from './lib/audio.js'
import { Speaker, takeSentences, toSpeakable } from './lib/speech.js'
import { streamChat, transcribe, SYSTEM_PROMPT } from './lib/chat-api.js'
import { loadMessages, saveMessages, clearMessages, newId } from './lib/storage.js'

// Whisper's window is 30 s; past this, latency grows for no gain.
const MAX_RECORD_SECONDS = 60
const LANGUAGE_KEY = 'velvetvoice.sttLanguage'
const AUTO_SEND_KEY = 'velvetvoice.autoSend'
const LANGUAGES = [
  ['en', 'English'],
  ['fi', 'Finnish'],
  ['sv', 'Swedish'],
  ['de', 'German'],
  ['fr', 'French'],
  ['es', 'Spanish'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['ru', 'Russian'],
  ['', 'Auto-detect'],
]

export default function Chat({ sttOnline }) {
  const [messages, setMessages] = useState(loadMessages)
  const [input, setInput] = useState('')
  const [thinking, setThinking] = useState(false)
  const [speechOn, setSpeechOn] = useState(true)
  const [busy, setBusy] = useState(false)
  const [speakState, setSpeakState] = useState('idle') // idle | synthesizing | speaking
  const [activeSpeakId, setActiveSpeakId] = useState(null)
  const [error, setError] = useState(null)

  const [recording, setRecording] = useState(false)
  const [recSeconds, setRecSeconds] = useState(0)
  const [transcribing, setTranscribing] = useState(false)
  const [sttLanguage, setSttLanguage] = useState(
    () => localStorage.getItem(LANGUAGE_KEY) ?? 'en',
  )
  const [autoSend, setAutoSend] = useState(
    () => localStorage.getItem(AUTO_SEND_KEY) === 'true',
  )

  const speakerRef = useRef(null)
  const autoStopRef = useRef(null)
  const recorderRef = useRef(null)
  const abortRef = useRef(null)
  const threadRef = useRef(null)
  const pinnedRef = useRef(true)
  const inputRef = useRef(null)

  // One speaker for the life of the component.
  if (!speakerRef.current) {
    speakerRef.current = new Speaker({
      onState: (s) => setSpeakState(s),
    })
  }

  useEffect(() => {
    // Debounced: streaming changes `messages` many times per second, and a
    // synchronous localStorage write on each token competes with playback.
    const t = setTimeout(() => saveMessages(messages), 400)
    return () => clearTimeout(t)
  }, [messages])

  useEffect(() => {
    if (!pinnedRef.current) return
    const el = threadRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages])

  // The indicator follows the audio queue, not the text stream: leave the
  // "speaking" pill up until the last queued sentence has finished playing.
  useEffect(() => {
    if (speakState === 'idle') setActiveSpeakId(null)
  }, [speakState])

  useEffect(() => {
    localStorage.setItem(LANGUAGE_KEY, sttLanguage)
  }, [sttLanguage])

  useEffect(() => {
    localStorage.setItem(AUTO_SEND_KEY, String(autoSend))
  }, [autoSend])

  useEffect(() => {
    return () => {
      speakerRef.current?.stop()
      abortRef.current?.abort()
      if (autoStopRef.current) clearTimeout(autoStopRef.current)
      recorderRef.current?.cancel()
    }
  }, [])

  const patch = (id, updater) =>
    setMessages((prev) => prev.map((m) => (m.id === id ? updater(m) : m)))

  function onThreadScroll() {
    const el = threadRef.current
    if (!el) return
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }

  async function send(rawText) {
    const text = rawText.trim()
    if (!text || busy) return

    setError(null)
    speakerRef.current.reset()
    setActiveSpeakId(null)
    setInput('')
    setBusy(true)

    const userMsg = { id: newId(), role: 'user', content: text, at: Date.now(), source: 'text' }
    const replyId = newId()
    const replyMsg = {
      id: replyId,
      role: 'assistant',
      content: '',
      reasoning: '',
      at: Date.now(),
      source: 'voice',
    }
    setMessages((prev) => [...prev, userMsg, replyMsg])

    const speaker = speakerRef.current
    const willSpeak = speechOn
    if (willSpeak) setActiveSpeakId(replyId)

    const history = [...messages, userMsg]
      .filter((m) => m.content.trim())
      .map((m) => ({ role: m.role, content: m.content }))

    const controller = new AbortController()
    abortRef.current = controller

    let streamed = ''
    let pending = ''
    let reasoning = ''
    let frame = 0

    // Coalesce token updates into one render per frame: re-rendering the whole
    // thread per SSE chunk competes with audio playback on weak hardware.
    const flushFrame = () => {
      frame = 0
      patch(replyId, (m) => ({ ...m, content: streamed, reasoning }))
    }
    const scheduleFlush = () => {
      if (!frame) frame = requestAnimationFrame(flushFrame)
    }

    try {
      await streamChat({
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...history],
        thinking,
        signal: controller.signal,
        onDelta: (delta) => {
          streamed += delta
          scheduleFlush()
          if (willSpeak) {
            pending += delta
            const [sentences, rest] = takeSentences(pending)
            pending = rest
            sentences.forEach((s) => speaker.enqueue(s))
          }
        },
        onReasoning: (delta) => {
          reasoning += delta
          scheduleFlush()
        },
      })

      if (willSpeak) {
        const [sentences] = takeSentences(pending, { force: true })
        sentences.forEach((s) => speaker.enqueue(s))
        speaker.finish() // tells the queue no more text is coming
      }
      if (!streamed.trim()) {
        patch(replyId, (m) => ({ ...m, content: '(empty reply)' }))
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        patch(replyId, (m) => ({ ...m, content: m.content || '(stopped)' }))
      } else {
        setError(err.message || String(err))
        patch(replyId, (m) => ({ ...m, content: m.content || '(failed)' }))
      }
    } finally {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      patch(replyId, (m) => ({
        ...m,
        content: streamed || m.content,
        reasoning: reasoning || m.reasoning,
      }))
      abortRef.current = null
      setBusy(false)
    }
  }

  function stopEverything() {
    abortRef.current?.abort()
    speakerRef.current.stop()
    setActiveSpeakId(null)
  }

  async function replay(message) {
    speakerRef.current.reset()
    setActiveSpeakId(message.id)
    const sentences = [toSpeakable(message.content)]
    const [parts] = takeSentences(sentences[0], { force: true })
    parts.forEach((p) => speakerRef.current.enqueue(p))
    speakerRef.current.finish()
  }

  async function finishRecording() {
    const rec = recorderRef.current
    if (!rec) return
    recorderRef.current = null
    if (autoStopRef.current) {
      clearTimeout(autoStopRef.current)
      autoStopRef.current = null
    }
    setRecording(false)
    setRecSeconds(0)

    const { blob, seconds, peak } = await rec.stop()

    // Whisper invents words on silence, so reject empty takes locally.
    if (seconds < 0.35) {
      setError('That was too short to transcribe — hold the button while you speak.')
      return
    }
    if (peak < 0.02) {
      setError('I could not hear anything — check the microphone level and try again.')
      return
    }

    setTranscribing(true)
    try {
      const text = await transcribe(blob, { language: sttLanguage || undefined })
      if (text) {
        if (autoSend) {
          // Anything already typed goes with it, so a half-written message is
          // not silently discarded.
          const queued = input.trim()
          send(queued ? `${queued} ${text}` : text)
        } else {
          setInput((prev) => (prev ? `${prev} ${text}` : text))
          inputRef.current?.focus()
        }
      } else {
        setError('Nothing was transcribed — try again, a little closer to the mic.')
      }
    } catch (err) {
      setError(`Transcription failed (${err.message}). Is whisper-server reachable?`)
    } finally {
      setTranscribing(false)
    }
  }

  async function startRec() {
    speakerRef.current.stop()
    setError(null)
    try {
      recorderRef.current = await startRecording({ onTick: setRecSeconds })
      setRecording(true)
      // Whisper's window is 30 s; past that latency grows for no gain.
      autoStopRef.current = setTimeout(() => finishRecording(), MAX_RECORD_SECONDS * 1000)
    } catch (err) {
      setError(`Microphone unavailable: ${err.message}`)
    }
  }

  function toggleRecording() {
    if (recording) finishRecording()
    else startRec()
  }

  function onKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send(input)
    }
  }

  function resetChat() {
    stopEverything()
    clearMessages()
    setMessages([])
    setError(null)
  }

  const canSend = input.trim().length > 0 && !busy

  return (
    <div className="chat">
      <div className="chat-tools">
        <label className="toggle">
          <input type="checkbox" checked={speechOn} onChange={(e) => setSpeechOn(e.target.checked)} />
          <span>Speak replies</span>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={thinking} onChange={(e) => setThinking(e.target.checked)} />
          <span>Think first (slower)</span>
        </label>
        <label className="select">
          <span>Voice input</span>
          <select value={sttLanguage} onChange={(e) => setSttLanguage(e.target.value)}>
            {LANGUAGES.map(([value, label]) => (
              <option key={value || 'auto'} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={autoSend} onChange={(e) => setAutoSend(e.target.checked)} />
          <span>Send after transcribing</span>
        </label>
        <span className="grow" />
        {speakState !== 'idle' && (
          <span className="speaking-pill">
            {speakState === 'synthesizing' ? 'preparing voice…' : 'speaking…'}
            <button type="button" className="linkish" onClick={stopEverything}>
              stop
            </button>
          </span>
        )}
        <button type="button" className="linkish" onClick={resetChat} disabled={!messages.length}>
          New chat
        </button>
      </div>

      <div className="thread" ref={threadRef} onScroll={onThreadScroll}>
        {!messages.length && (
          <div className="empty">
            <p>Talk or type. Replies are spoken aloud.</p>
            <p className="hint">
              Voice input is transcribed to text by whisper on your host, then kept in the
              history like any other message.
            </p>
          </div>
        )}
        {messages.map((m) => (
          <MessageRow
            key={m.id}
            message={m}
            speaking={activeSpeakId === m.id && speakState !== 'idle'}
            onReplay={() => replay(m)}
            onStop={stopEverything}
            busy={busy}
          />
        ))}
      </div>

      {error && (
        <div className="error-card" role="alert">
          <strong>Problem.</strong> {error}
          <button type="button" className="linkish" onClick={() => setError(null)}>
            dismiss
          </button>
        </div>
      )}

      <div className="composer">
        <button
          type="button"
          className={`mic ${recording ? 'rec' : ''}`}
          onClick={toggleRecording}
          disabled={busy || transcribing}
          title={recording ? 'Stop and transcribe' : 'Record a message'}
          aria-label={recording ? 'Stop recording' : 'Start recording'}
        >
          {recording ? <span className="dot-pulse" /> : <MicIcon />}
        </button>

        <textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          rows={2}
          placeholder={
            recording
              ? `Recording… ${recSeconds.toFixed(1)} s — press the mic to stop`
              : transcribing
                ? 'Transcribing…'
                : sttOnline === false
                  ? 'Type a message (voice input offline)'
                  : 'Type a message, or press the mic'
          }
          disabled={recording || transcribing}
        />

        {busy ? (
          <button type="button" className="primary stop" onClick={stopEverything}>
            Stop
          </button>
        ) : (
          <button type="button" className="primary" onClick={() => send(input)} disabled={!canSend}>
            Send
          </button>
        )}
      </div>
    </div>
  )
}

function MessageRow({ message, speaking, onReplay, onStop, busy }) {
  const [showReasoning, setShowReasoning] = useState(false)
  const isUser = message.role === 'user'
  return (
    <div className={`msg ${isUser ? 'user' : 'assistant'}`}>
      <div className="bubble">
        {!isUser && message.reasoning && (
          <div className="reasoning">
            <button type="button" className="linkish" onClick={() => setShowReasoning((v) => !v)}>
              {showReasoning ? '▾' : '▸'} thinking ({message.reasoning.length} chars)
            </button>
            {showReasoning && <pre>{message.reasoning}</pre>}
          </div>
        )}
        <div className="text">{message.content || (busy ? '…' : '')}</div>
        {!isUser && message.content && (
          <div className="msg-actions">
            {speaking ? (
              <button type="button" className="linkish" onClick={onStop}>
                ■ stop
              </button>
            ) : (
              <button type="button" className="linkish" onClick={onReplay} disabled={busy}>
                ▶ speak again
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-4 4.9V20h2v2H9v-2h2v-3.1A5 5 0 0 1 7 12h2a3 3 0 0 0 6 0h2Z"
      />
    </svg>
  )
}
