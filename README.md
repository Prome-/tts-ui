> **Superseded — archived.** This UI was replaced by
> [TalkWithMe](https://github.com/scorbo2/TalkWithMe), which covers the same ground with more
> polish: local LLM chat, local TTS, and browser recording through one proxy. This repo is
> kept for reference and is no longer developed.
>
> The part that still has a job is the STT service in
> [whisper-service](https://github.com/Prome-/whisper-service): an OpenAI-compatible
> `/v1/audio/transcriptions` endpoint, which is what TalkWithMe talks to.

# tts-ui

A browser UI for two local services: a **chat** with voice input and spoken replies, and a
**studio** for single-shot speech synthesis.

- **Chat** — type or talk; speech is transcribed to text and kept in the history like any
  other message; replies stream in as text and are read aloud sentence by sentence.
- **Studio** — type text, pick a voice, get one WAV back.

Speech comes from **VelvetVoice** (`/synthesize`), text from **Basalt** (an OpenAI-compatible
local LLM), and transcription from **whisper-service** (`/v1/audio/transcriptions`).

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

### Serving it properly

```bash
npm run build
npm start          # serves dist/ and proxies the three services on :5173
```

`server/serve.mjs` is a small Node server with no dependencies: it serves the built UI
and forwards `/api`, `/llm` and `/stt` to the services, so the browser only ever talks to
one origin. No CORS is involved anywhere, and the microphone keeps its secure context.

| Env var | Default | Meaning |
|---|---|---|
| `PORT` | `5173` | listen port |
| `BIND` | `0.0.0.0` | interface |
| `STATIC_DIR` | `dist` | what to serve |
| `VELVET_API` | `http://127.0.0.1:7500` | TTS |
| `BASALT_API` | `http://127.0.0.1:8080` | LLM |
| `WHISPER_API` | `http://127.0.0.1:8081` | STT |

Hosting the built files *without* that server (a plain static host) also works: drop a
`config.json` next to `index.html` with absolute service URLs, e.g.
`{"tts":"http://box:7500","llm":"http://box:8080","stt":"http://box:8081"}`. The services
must then send CORS headers, because the browser calls them directly.

Service locations can be overridden individually:

```bash
VELVET_API=http://192.168.1.20:7500 BASALT_API=... WHISPER_API=... npm run dev
```

### Transcription

```bat
whisper-server.exe -m models\ggml-large-v3-turbo.bin --host 0.0.0.0 --port 8081
```

The UI speaks the OpenAI-compatible contract — multipart `POST /v1/audio/transcriptions`
with `file`, `model`, `language`, `response_format=json` returning `{"text": "..."}` — and
falls back to whisper.cpp's own `/inference` if that route 404s. So `whisper-server`,
`faster-whisper-server`, Speaches and friends all work without changes.

Audio is recorded as 16 kHz mono WAV in the browser, so no ffmpeg is needed server-side.
Recordings are gated before upload: takes shorter than 0.35 s or quieter than about
-34 dBFS are rejected locally, because Whisper happily invents words on silence.
Recording stops automatically at 60 s (Whisper's window is 30 s, so longer only adds
latency). The input language is a setting — pick `Auto-detect` to let Whisper decide.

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
  lib/config.js      runtime service locations (same-origin defaults, config.json override)
scripts/serve.mjs    dev-server launcher with per-machine service defaults
server/serve.mjs     production server: static dist/ + proxies for the three services
public/audio-test.html  playback self-test
SPEC.md, SPEC-CHAT.md   design contracts and measurements
```

Notable behaviours, all deliberate:

- Replies are spoken as **one continuous file per batch** (up to 3 sentences / 7 s),
  concatenated client-side after trimming the engine's silent padding. One reused
  `<audio>` element plays every batch (only `src` changes), so overlapping playback is
  impossible and the device stream stays warm between batches.
- Streaming text updates are coalesced per animation frame, and `localStorage` writes are
  debounced, so nothing competes with audio playback on weak hardware.
- Requests are serialised: the LLM has one slot and the TTS engine generates one clip at a
  time, so the UI queues speech strictly in order.

## Status

Chat, voice input and Studio are implemented; the UI was exercised in a host browser.
Voice input is wired end to end but its in-browser path (mic capture → transcript) is the
least tested part of the app. The production server is verified for static serving, SPA
fallback, path traversal, all three proxies, SSE streaming and multipart uploads.
