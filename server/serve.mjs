// Production entry point: serves the built UI and proxies the three services,
// so the browser only ever talks to one origin — no CORS anywhere, and the
// microphone keeps its secure context (127.0.0.1 or a TLS terminator in front).
//
//   npm run build && npm start
//
// Configuration (environment):
//   PORT        port to listen on                  (default 5173)
//   BIND        interface to bind                  (default 0.0.0.0)
//   STATIC_DIR  directory to serve                 (default dist)
//   VELVET_API  TTS service base URL               (default http://127.0.0.1:7500)
//   BASALT_API  LLM service base URL               (default http://127.0.0.1:8080)
//   WHISPER_API STT service base URL               (default http://127.0.0.1:8081)

import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'

const PORT = Number(process.env.PORT || 5173)
const BIND = process.env.BIND || '0.0.0.0'
const ROOT = resolve(process.env.STATIC_DIR || 'dist')

const ROUTES = [
  { prefix: '/api', target: process.env.VELVET_API || 'http://127.0.0.1:7500' },
  { prefix: '/llm', target: process.env.BASALT_API || 'http://127.0.0.1:8080' },
  { prefix: '/stt', target: process.env.WHISPER_API || 'http://127.0.0.1:8081' },
]

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.map': 'application/json; charset=utf-8',
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

function proxy(req, res, route) {
  const target = new URL(route.target)
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest

  const headers = {}
  for (const [key, value] of Object.entries(req.headers)) {
    if (HOP_BY_HOP.has(key.toLowerCase())) continue
    headers[key] = value
  }
  headers.host = target.host

  const path = req.url.slice(route.prefix.length) || '/'
  const upstream = send(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path,
      headers,
    },
    (upRes) => {
      const outHeaders = {}
      for (const [key, value] of Object.entries(upRes.headers)) {
        if (HOP_BY_HOP.has(key.toLowerCase())) continue
        outHeaders[key] = value
      }
      res.writeHead(upRes.statusCode || 502, outHeaders)
      upRes.pipe(res) // streams SSE chunk by chunk; nothing is buffered
    },
  )

  upstream.on('error', (err) => {
    const body = JSON.stringify({ detail: `${route.prefix} upstream unreachable: ${err.code || err.message}` })
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    }
    res.end(body)
  })

  upstream.setTimeout(0) // LLM streams and TTS clips can be slow; no artificial cap
  req.pipe(upstream)
}

function serveStatic(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost')
  const decoded = decodeURIComponent(pathname)
  let relative = normalize(decoded).replace(/^([/\\])+/, '')

  let file = join(ROOT, relative)
  if (!file.startsWith(ROOT + sep) && file !== ROOT) {
    res.writeHead(403).end('forbidden')
    return
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')

  if (!existsSync(file)) {
    // SPA fallback for client-side routes, but 404 for anything asset-shaped.
    if (extname(relative)) {
      res.writeHead(404).end('not found')
      return
    }
    file = join(ROOT, 'index.html')
    if (!existsSync(file)) {
      res.writeHead(500, { 'content-type': 'text/plain' }).end(`no build found in ${ROOT} — run npm run build`)
      return
    }
  }

  const type = MIME[extname(file)] || 'application/octet-stream'
  const isHtml = type.startsWith('text/html')
  res.writeHead(200, {
    'content-type': type,
    'cache-control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
  })
  createReadStream(file).pipe(res)
}

const server = createServer((req, res) => {
  const route = ROUTES.find((r) => req.url === r.prefix || req.url.startsWith(`${r.prefix}/`) || req.url.startsWith(`${r.prefix}?`))
  if (route) {
    proxy(req, res, route)
    return
  }
  serveStatic(req, res)
})

server.listen(PORT, BIND, () => {
  console.log(`[serve] UI on http://${BIND === '0.0.0.0' ? 'localhost' : BIND}:${PORT} from ${ROOT}`)
  for (const r of ROUTES) console.log(`[serve] ${r.prefix.padEnd(5)} -> ${r.target}`)
})
