import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Host services, reached from inside the VirtualBox VM via 10.0.2.2.
// None of them send CORS headers, so the browser only ever calls this dev
// server origin; Vite proxies the three prefixes below.
const VELVET_API = process.env.VELVET_API || 'http://10.0.2.2:7500' // VelvetVoice TTS
const BASALT_API = process.env.BASALT_API || 'http://10.0.2.2:8080' // Basalt LLM
const WHISPER_API = process.env.WHISPER_API || 'http://10.0.2.2:8081' // whisper.cpp STT

const strip = (prefix) => (p) => p.replace(new RegExp(`^${prefix}`), '')

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // listen on 0.0.0.0 so a Windows-host browser can reach it via port-forward
    port: 5173, // 8080 is taken by Basalt on the host
    strictPort: true,
    proxy: {
      '/api': { target: VELVET_API, changeOrigin: true, rewrite: strip('/api') },
      '/llm': { target: BASALT_API, changeOrigin: true, rewrite: strip('/llm') },
      '/stt': { target: WHISPER_API, changeOrigin: true, rewrite: strip('/stt') },
    },
  },
})
