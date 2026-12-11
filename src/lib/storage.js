const KEY = 'velvetvoice.chat.v1'

export function loadMessages() {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // Audio blobs are session-only; drop stale urls from a previous run.
    return parsed.map((m) => ({ ...m, audioUrl: null, speaking: false }))
  } catch {
    return []
  }
}

export function saveMessages(messages) {
  try {
    const slim = messages.map(({ id, role, content, reasoning, at, source }) => ({
      id,
      role,
      content,
      reasoning: reasoning || '',
      at,
      source: source || 'text',
    }))
    localStorage.setItem(KEY, JSON.stringify(slim))
  } catch {
    /* quota or private mode: not fatal */
  }
}

export function clearMessages() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}

export const newId = () =>
  (globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(16).slice(2)}`)
