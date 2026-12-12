# tts-ui — chat mode (phase 2)

Voice-and-text chat UI over the two host services. Supersedes the single-shot MVP as
the primary screen; the MVP "Studio" stays available as a tab.

## Services (all on the Windows host, reached from the VM at 10.0.2.2)

| Service | Port | Purpose | Notes |
|---|---|---|---|
| VelvetVoice TTS | 7500 | text → speech | RTF ~0.1, serialized, returns full WAV b64 |
| Basalt LLM | 8080 | chat completions | OpenAI-compatible SSE, 1 slot, 262k ctx |
| Whisper STT | user-chosen (default 8081) | speech → text | **user-provided on host** |

None send CORS headers → everything is proxied. Distinct prefixes: `/api` → 7500,
`/llm` → 8080, `/stt` → Whisper.

Two servers provide those proxies: the Vite dev server (`npm run dev`) and a dependency-free
production server (`npm start`, `server/serve.mjs`) that also serves `dist/`. The browser
always talks to a single origin, so no CORS and no build-time URLs.

Service locations are runtime configuration (`src/lib/config.js`): same-origin paths by
default, overridable by a `config.json` next to `index.html` for static hosting without the
proxy — that case does require CORS on the services.

## STT contract (client side)

`POST <stt>/v1/audio/transcriptions`, multipart: `file` = 16 kHz mono WAV (encoded in the
browser via Web Audio API — avoids MediaRecorder's webm/opus, which needs ffmpeg
server-side), `model=whisper-1`, optional `language`, `response_format=json`
→ `{"text": "..."}`. If that route 404s, the client retries whisper.cpp's `/inference`
and remembers whichever answered, so both dialects work without configuration.

Quality guards, client-side:

- takes under 0.35 s, or with a peak below ~0.02 (-34 dBFS), are rejected before upload —
  Whisper hallucinates words on silence;
- recording auto-stops at 60 s;
- input language is a user setting persisted in localStorage, with `Auto-detect` sending
  no `language` field at all.

Mic is captured by the browser, so it must be a secure context (`127.0.0.1`/`localhost`).

## LLM requests

`POST /llm/v1/chat/completions`, `stream: true`.
- History: full message array from localStorage (262k context).
- `enable_thinking` toggle (verified: unset → `reasoning_content` is emitted and burns
  tokens; `false` → no reasoning, ~2x faster on trivial prompts). Default: **off**.
- Reasoning, when enabled, is streamed separately and shown in a collapsible block;
  it is never spoken.

## TTS behaviour

- Response text is cleaned before synthesis: markdown stripped, code fences dropped,
  URLs reduced to "link", reasoning excluded.
- **Continuous single-stream playback.** Each sentence is synthesised as soon as it
  completes (prefetch keeps 1-3 sentences ready), then the clips are decoded client-side,
  their edge silence trimmed (40 ms kept at the head, 120 ms at the tail), and up to
  3 sentences / 7 s concatenated into ONE WAV per batch. All batches play through the
  **same** `<audio>` element, with only its `src` swapped: creating a new element per
  batch opens a new device stream each time, and some output paths (device
  pop-suppression, Bluetooth, sound servers) ramp the gain in on every new stream.
  `volume` is set explicitly to 1 so a ramp is never inherited.
- Why not Web Audio: an earlier version scheduled `AudioBufferSourceNode`s on the
  AudioContext clock and produced overlapping/garbled speech (a suspended context makes
  `currentTime` stall, so clips start together). The `<audio>`+blob path was verified
  clean and is what ships. Only one element ever exists, so overlap is impossible.
- Each assistant message keeps its audio URL (blob) for replay/download for the session.
- Playback controls per message: replay, stop. Users can interrupt (barge-in) by
  pressing the mic button or Stop; interrupting cancels the TTS queue and tears down
  the audio element before anything new starts.
- Autoplay is unlocked on the first user gesture (send/mic click) to satisfy browser
  autoplay policy.

## UI

Single scrollable thread, pinned to bottom while streaming, free scroll if the user
scrolls up (with a "jump to latest" affordance). Composer at the bottom:
textarea + Send, and a push-to-talk mic button showing recording state, elapsed time,
and "transcribing…". Voice transcripts are inserted as normal text messages (persisted
as text, plus the audio kept in memory for replay), so they are editable/retryable like
any other message.

Composer options: input language, and **Send after transcribing** — when on, a finished
transcript is sent immediately (any text already in the composer is prepended rather than
discarded); when off it lands in the composer for editing. Both settings persist.

Message rows: user right-aligned, assistant left-aligned. Assistant row shows streaming
text, a "speaking" indicator while audio plays, and per-message actions
(replay / stop / copy). Reasoning (if enabled) is a collapsible block above the answer.

Tabs: **Chat** (default) and **Studio** (existing MVP playground).

## Persistence

`localStorage`: conversations (id, title from first message, messages with role, text,
reasoning, timestamps). Audio blobs are not persisted across reloads (regenerate on
demand via replay button = re-synthesize that message).

## How to run

**On the Windows host** — start Whisper (one-time):

```bat
whisper-server.exe -m models\ggml-large-v3-turbo.bin --host 0.0.0.0 --port 8081
```

`--host 0.0.0.0` matters: the VM reaches it as `10.0.2.2:8081`. Other OpenAI-compatible
Whisper servers work too — point `WHISPER_API` at them.

**In the VM:**

```bash
npm install
npm run dev          # http://localhost:5173, proxies /api /llm /stt
```

Overrides: `VELVET_API`, `BASALT_API`, `WHISPER_API` (base URLs, default
`http://10.0.2.2:{7500,8080,8081}`), `WHISPER_PATH` (default tries `/inference` then
`/v1/audio/transcriptions`).

**From the Windows browser:** expose the dev server once with

```
VBoxManage modifyvm "<VM name>" --natpf1 "tts-ui,tcp,127.0.0.1,5173,,5173"
```

then open `http://127.0.0.1:5173`. Use `127.0.0.1`, not the VM's LAN IP — **the
microphone requires a secure context**, and only `localhost`/`127.0.0.1` qualify over
plain HTTP. Opening the VM IP directly would disable recording.

## Verified against the live services

- LLM streaming SSE, first token ~0.5 s, ~38 words/s; `enable_thinking:false` suppresses
  the `reasoning_content` channel (with thinking on, note that reasoning consumes the
  token budget — no `max_tokens` cap is sent, so replies still complete).
- TTS RTF ~0.1 (7.6 s of audio from 3 sentences in 0.74 s).
- Clips carry ~0.1 s of lead and ~0.3-0.4 s of trailing silence; trimming to 40/120 ms
  and concatenating removes ~0.7 s of dead air per sentence boundary. WAV round-trip is
  byte-exact and joins sit in near-silence (peak 15/32767), so no clicks.
- Full turn through the proxy: send → first spoken sentence ready **~1 s** later; a
  3-sentence reply plays as one continuous file.
- `toSpeakable`/`takeSentences` behave on markdown, code fences, URLs, abbreviations-free
  text; sentence audio is queued strictly sequentially.
- Not yet verified in a real browser: mic capture and the visual layout (no usable
  browser in the VM). Speech playback is confirmed clean in the browser.

## Out of scope for this phase

Multiple conversation list/sidebar, TTS voice cloning from uploaded samples, streaming
partial TTS of a sentence before it is complete, markdown rendering beyond plain
paragraphs/code blocks.
