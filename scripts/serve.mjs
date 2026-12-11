// Starts Vite with the service locations filled in for the machine you are on.
//
//   node scripts/serve.mjs             -> services on 10.0.2.2 (inside the VM)
//   node scripts/serve.mjs --host-mode -> services on 127.0.0.1 (on the host)
//
// Any of VELVET_API / BASALT_API / WHISPER_API already set in the environment wins.

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const hostMode = process.argv.includes('--host-mode')
const base = hostMode ? 'http://127.0.0.1' : 'http://10.0.2.2'

const env = { ...process.env }
const setDefault = (key, value) => {
  if (!env[key]) env[key] = value
}

setDefault('VELVET_API', `${base}:7500`) // VelvetVoice TTS
setDefault('BASALT_API', `${base}:8080`) // Basalt LLM
setDefault('WHISPER_API', `${base}:8081`) // whisper.cpp STT

const viteBin = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url))
const passthrough = process.argv.slice(2).filter((a) => a !== '--host-mode')

console.log(
  `[serve] ${hostMode ? 'host' : 'vm'} mode — TTS ${env.VELVET_API}, LLM ${env.BASALT_API}, STT ${env.WHISPER_API}`,
)

const child = spawn(process.execPath, [viteBin, ...passthrough], { stdio: 'inherit', env })
child.on('exit', (code) => process.exit(code ?? 0))
