import { useEffect, useState } from 'react'
import Chat from './Chat.jsx'
import Studio from './Studio.jsx'
import { probeServices } from './lib/chat-api.js'

export default function App() {
  const [tab, setTab] = useState('chat')
  const [services, setServices] = useState(null) // null = checking

  useEffect(() => {
    let cancelled = false
    const check = async () => {
      const s = await probeServices()
      if (!cancelled) setServices(s)
    }
    check()
    const t = setInterval(check, 30000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [])

  return (
    <div className="app">
      <header>
        <h1>VelvetVoice</h1>
        <nav className="tabs-inline">
          <button
            type="button"
            className={tab === 'chat' ? 'active' : ''}
            onClick={() => setTab('chat')}
          >
            Chat
          </button>
          <button
            type="button"
            className={tab === 'studio' ? 'active' : ''}
            onClick={() => setTab('studio')}
          >
            Studio
          </button>
        </nav>
        <span className="grow" />
        <div className="services">
          <Badge label="LLM" value={services?.llm} />
          <Badge label="TTS" value={services?.tts} />
          <Badge label="STT" value={services?.stt} />
        </div>
      </header>

      {tab === 'chat' ? <Chat sttOnline={services ? !!services.stt : null} /> : <Studio />}
    </div>
  )
}

function Badge({ label, value }) {
  return (
    <span className={`badge ${value ? 'ok' : 'bad'}`} title={value || 'unreachable'}>
      <span className="dot" />
      {label}
    </span>
  )
}
