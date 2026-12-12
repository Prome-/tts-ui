// Basalt (OpenAI-compatible) streaming chat completions.

import { api } from './config.js'

export const SYSTEM_PROMPT =
  'You are a helpful voice assistant. Your replies are read aloud, so keep them ' +
  'concise and conversational: short sentences, no long lists, no code unless asked, ' +
  'and no markdown headings. Say the answer first, then at most a sentence of detail.'

export async function streamChat({ messages, thinking = false, signal, onDelta, onReasoning }) {
  const res = await fetch(`${api('llm')}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model: 'qwen4-35b',
      messages,
      stream: true,
      temperature: 0.7,
      enable_thinking: thinking,
    }),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`LLM ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let answer = ''
  let reasoning = ''

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let nl
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('data:')) continue // skips ": keep-alive" comments
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') continue
      let json
      try {
        json = JSON.parse(payload)
      } catch {
        continue
      }
      const delta = json.choices?.[0]?.delta || {}
      if (delta.reasoning_content) {
        reasoning += delta.reasoning_content
        onReasoning?.(delta.reasoning_content)
      }
      if (delta.content) {
        answer += delta.content
        onDelta?.(delta.content)
      }
    }
  }

  return { answer, reasoning }
}

// STT dialects: the OpenAI-compatible route is the contract we target, with
// whisper.cpp's own /inference as a fallback. The first that answers is
// remembered, so the probe costs one extra request only once.
let sttPath = null

async function tryTranscribe(path, blob, { language, signal } = {}) {
  const form = new FormData()
  form.append('file', blob, 'speech.wav')
  form.append('model', 'whisper-1')
  if (language) form.append('language', language)
  form.append('response_format', 'json')
  const res = await fetch(`${api('stt')}${path}`, { method: 'POST', body: form, signal })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    const err = new Error(`STT ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`)
    err.status = res.status
    throw err
  }
  const data = await res.json().catch(() => null)
  const text = data?.text ?? data?.result ?? ''
  return String(text).trim()
}

export async function transcribe(blob, { language = 'en', signal } = {}) {
  const candidates = sttPath ? [sttPath] : ['/v1/audio/transcriptions', '/inference']
  let lastError
  for (const path of candidates) {
    try {
      const text = await tryTranscribe(path, blob, { language, signal })
      sttPath = path
      return text
    } catch (err) {
      lastError = err
      if (err.name === 'AbortError' || err.status !== 404) throw err
    }
  }
  throw lastError
}

export async function probeStt() {
  try {
    const res = await fetch(`${api('stt')}/`, { method: 'GET' })
    return res.ok
  } catch {
    return false
  }
}

export async function probeServices() {
  const check = async (url, transform) => {
    try {
      const res = await fetch(url)
      if (!res.ok) return null
      return transform(await res.json())
    } catch {
      return null
    }
  }

  const [tts, llm] = await Promise.all([
    check(`${api('tts')}/health`, (h) => `${h.serverType} ${h.device}`),
    check(`${api('llm')}/props`, (p) => p.model_alias || 'llm'),
  ])
  const stt = (await probeStt()) ? 'whisper' : null
  return { tts, llm, stt }
}
