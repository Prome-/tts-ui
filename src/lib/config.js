// Where the UI finds the services at runtime.
//
// By default everything is same-origin: the dev server and the production
// server both proxy /api, /llm and /stt, so no CORS is involved. Serving the
// built files from somewhere without those proxies (a plain static host) is
// supported by dropping a config.json next to index.html:
//
//   { "tts": "http://box:7500", "llm": "http://box:8080", "stt": "http://box:8081" }
//
// Those services must then send CORS headers, since the browser will call them
// directly.

const DEFAULTS = { tts: '/api', llm: '/llm', stt: '/stt' }

let config = { ...DEFAULTS }

export const api = (name) => config[name] || DEFAULTS[name]

export async function initConfig() {
  try {
    const res = await fetch('/config.json', { cache: 'no-store' })
    if (res.ok) {
      const overrides = await res.json()
      config = { ...DEFAULTS, ...overrides }
    }
  } catch {
    /* no config.json: same-origin defaults are correct */
  }
  return config
}
