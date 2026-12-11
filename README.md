# tts-ui

A browser UI for two local services: a **chat** with voice input and spoken replies, and a
**studio** for single-shot speech synthesis.

- **Chat** — type or talk; speech is transcribed to text and kept in the history like any
  other message; replies stream in as text and are read aloud sentence by sentence.
- **Studio** — type text, pick a voice, get one WAV back.

Speech comes from **VelvetVoice** (`/synthesize`), text from **Basalt** (an OpenAI-compatible
local LLM), and transcription from **whisper.cpp**.

## Services

| Service | Default port | Used for |
|---|---|---|
| VelvetVoice TTS | 7500 | replies read aloud, Studio output |
| Basalt LLM | 8080 | chat completions (`/v1/chat/completions`, SSE) |
| whisper.cpp `whisper-server` | 8081 | voice input → text |

None of them send CORS headers, so the browser never calls them directly: the Vite dev
server proxies `/api` → TTS, `/llm` → LLM, `/stt` → whisper.

## Running it

```bash
npm install
npm run dev          # services expected on 10.0.2.2 (inside a VirtualBox guest)
npm run dev:host     # services expected on 127.0.0.1 (on the host itself)
```

Open <http://127.0.0.1:5173>.

Service locations can be overridden individually:

```bash
VELVET_API=http://192.168.1.20:7500 BASALT_API=... WHISPER_API=... npm run dev
```

### Transcription

```bat
whisper-server.exe -m models\ggml-large-v3-turbo.bin --host 0.0.0.0 --port 8081
```

The client posts multipart WAV to `/inference` and falls back to
`/v1/audio/transcriptions` if that path 404s, so other OpenAI-compatible Whisper servers
work too. Audio is recorded as 16 kHz mono WAV in the browser — no ffmpeg needed.

### Microphone

`getUserMedia` requires a secure context: use `http://127.0.0.1:5173`, not the machine's
LAN IP. From a guest VM, reach the host's server with a port-forward:

```
VBoxManage modifyvm "<VM name>" --natpf1 "tts-ui,tcp,127.0.0.1,5173,,5173"
```

## Audio diagnostics

`/audio-test.html` plays a tone generated in the page (no server, no network, no base64)
and the real TTS audio, measuring whether playback keeps pace with the wall clock. If the
generated tone stutters, the problem is the browser/audio device, not this app — useful on
virtual machines, whose emulated sound cards drop samples under load.

## How the pieces fit

```
src/
  App.jsx            tab shell (Chat | Studio) + service status badges
  Chat.jsx           thread, streaming replies, push-to-talk, barge-in, persistence
  Studio.jsx         single-shot synthesis playground
  lib/audio.js       mic capture → 16 kHz WAV; base64 → bytes → blob URL
  lib/speech.js      speakable-text cleanup, sentence splitting, WAV trim/join, speech queue
  lib/chat-api.js    SSE streaming, transcription with endpoint fallback, health probes
  lib/storage.js     conversation persistence (localStorage)
scripts/serve.mjs    dev-server launcher with per-machine service defaults
public/audio-test.html  playback self-test
SPEC.md, SPEC-CHAT.md   design contracts and measurements
```

Notable behaviours, all deliberate:

- Replies are spoken as **one continuous file per batch** (up to 3 sentences / 7 s),
  concatenated client-side after trimming the engine's silent padding. A single `<audio>`
  element plays it, so overlapping playback is impossible.
- Streaming text updates are coalesced per animation frame, and `localStorage` writes are
  debounced, so nothing competes with audio playback on weak hardware.
- Requests are serialised: the LLM has one slot and the TTS engine generates one clip at a
  time, so the UI queues speech strictly in order.

## Status

Chat, voice input plumbing and Studio are implemented. Voice input and spoken output are
verified against the live services from the CLI; in-browser microphone capture has not been
exercised yet.
