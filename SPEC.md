# tts-ui — spec (MVP)

Browser UI for the **VelvetVoice REST API** running on the Windows host.

## Access topology

- API lives on the host: reachable from this VM at `http://10.0.2.2:7500` (VirtualBox NAT gateway).
- The API sends **no CORS headers**, so the browser must not call it cross-origin.
- Solution: the Vite dev server proxies `/api/*` → the API (configured in `vite.config.js`,
  target overridable via `VELVET_API` env var). The browser only ever talks to the Vite origin.
- Dev server listens on `0.0.0.0` so a Windows-host browser can use it too, given a
  VirtualBox port-forward: `VBoxManage modifyvm "VM" --natpf1 "tts,tcp,127.0.0.1,8080,,8080"`.

## API contract used (verified 2026-12-11, server v1.6)

- `GET /health` → `{status, serverType, model, device, version}`
- `POST /synthesize` JSON body:
  - `text` (required, string)
  - `voice` (preset name; mutually exclusive with `voice_description`/`audio_base64`)
  - `voice_description` (mutually exclusive with `voice`)
  - `seed` (int 1–1000, optional; server echoes seed used)
  - `normalize_text` (bool, default false)
  - Response: `{audio_base64 (WAV PCM16), sample_rate, seed, time_used, rtf, fid}`
- Errors: FastAPI-style `detail` (string or array). Unknown voice → 400 listing bundle voices
  (27 total; only examples like alba/anna/eve/vera are advertised — full list not discoverable).

## UI scope (MVP)

1. Health indicator (model/device/version) from `/health`.
2. Text area with character count.
3. Voice mode toggle — **Preset** (select + free text, datalist of known names) or
   **Description** (free text). Mutually exclusive, enforced in UI.
4. Optional seed (1–1000) and `normalize_text` checkbox.
5. Synthesize button; disabled while busy or text empty.
6. Result panel: inline `<audio>` player (WAV blob), download button,
   stats: generation time, real-time factor, seed used, sample rate.
7. Error banner rendering server `detail` verbatim.

Out of scope (deferred): reference-audio upload/cloning, emotion/gender/speed/pitch,
history, multiple voices queue.

## Stack

React 18 + Vite, plain CSS, no other dependencies. No router, no state library.
