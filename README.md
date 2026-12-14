# Interview Copilot

A real-time interview prep assistant for Windows. Play a practice interview (a recorded
mock, a YouTube interview, a friend quizzing you over a call) and it transcribes the
questions live, works out which ones are real questions, and streams a model answer built
from *your* CV and the job description into a small overlay. You see how your real
experience maps onto each question, in STAR form for behavioural ones, and every session is
saved so you can review it afterwards.

It never invents experience: answers only use what is in your CV and notes, and when a
question goes beyond them it suggests an honest framing instead.

## Engineering highlights

- **Full-stack desktop app**: Electron + TypeScript + React (electron-vite), with a typed
  IPC bridge between the main process, the main window and the overlay
- **Local speech-to-text in a Python sidecar**: Silero VAD + faster-whisper over a local
  WebSocket, CUDA when there is an NVIDIA GPU, auto-restart with backoff
- **Sub-1.5 s speech-to-first-token latency**: question detection and the answer happen in
  one streamed Claude call, with prompt caching pre-warmed at session start
- **Secure key handling**: the API key is encrypted with Electron `safeStorage` (Windows
  DPAPI) and never reaches the renderer
- **Screenshot solving**: a hotkey sends the current screen to Claude for coding problems

## Requirements

- Windows 10 (2004 or later) or Windows 11
- Node.js 20+
- Python 3.10 to 3.12
- Optional: an NVIDIA GPU. With one, Whisper runs on CUDA. Without one it runs on the CPU (see [Latency](#latency)).

## Setup

```powershell
npm install
```

```powershell
npm run setup
```

`npm run setup` creates `.venv`, installs faster-whisper and the VAD model, installs the CUDA runtime (cuBLAS and cuDNN) if `nvidia-smi` finds an NVIDIA GPU, and downloads the default Whisper model (`base.en`, about 145 MB). Flags: `npm run setup -- --no-model` skips the download, `npm run setup -- --cpu` skips the CUDA libraries.

## Run

```powershell
npm run dev
```

This starts Electron, and Electron starts the Python sidecar. Then:

1. **Settings**: paste your Anthropic API key and press Save. It is encrypted with Electron `safeStorage` (Windows DPAPI) and kept in the main process. The UI can't read it back.
2. **Session**: upload your CV, paste the job description, add notes and extra documents.
3. Press **Start session**. The overlay appears and the app starts listening to system audio.
4. Play or join the call. The transcript fills in, and when the interviewer asks something an answer streams into the overlay.
5. Press **End session**. The transcript and Q&A are saved as JSON and Markdown in `sessions/` in this repo (git-ignored), and listed under **History**.

For development you can put the key in `.env` instead (copy `.env.example`). A key saved in Settings takes priority. `.env` is git-ignored.

## Hotkeys

Global, so they work while the call window has focus. Change them in Settings.

| Action | Default |
| --- | --- |
| Show / hide overlay | `Ctrl+Alt+H` |
| Answer the last interviewer utterance | `Ctrl+Alt+A` |
| Screenshot the screen and solve what is on it | `Ctrl+Alt+S` |
| Toggle Auto Answer | `Ctrl+Alt+T` |
| Clear current answer | `Ctrl+Alt+C` |
| Scroll answer up / down | `Ctrl+Alt+Up` / `Ctrl+Alt+Down` |

If a shortcut is already taken by another app, Settings shows a warning next to it.

## How it works

```
renderer (main window)                main process                     Python sidecar
  getDisplayMedia -> loopback   IPC     forwards PCM         WebSocket   Silero VAD cuts utterances
  getUserMedia    -> mic       ----->   over a local WS     -------->    faster-whisper transcribes
  AudioWorklet: 16 kHz int16            <- partial / final text <------
                                        on interviewer final:
                                          one Claude call, streamed
  overlay window  <------ IPC ------    NO_QUESTION or answer tokens
```

- **Audio.** System audio is captured with Electron loopback (`setDisplayMediaRequestHandler` with `audio: 'loopback'`). It records whatever plays on the default output device, so it works with headphones. The microphone is a separate channel labelled "Me". Each source has its own toggle.
- **Transcription.** The VAD closes an utterance after 700 ms of silence (configurable). Partial text is shown while someone is still speaking when Whisper is fast enough to keep up.
- **Question detection and answer in one call.** When the interviewer stops, their turn plus the recent transcript goes to Claude. The model replies `NO_QUESTION` or streams the answer. The first tokens are held back until it is clear which, so filler like "mm-hm" never wipes the answer on screen.
- **Prompt caching.** The instructions, CV, job description, notes and documents form the system prompt with a cache breakpoint. It is pre-warmed when the session starts, and each later call reads it from the cache. The console prints cache read/write token counts per call.
- **Screenshot answers.** `Ctrl+Alt+S` captures the display the cursor is on and sends it to Claude as an image, for coding problems and anything else that is shown instead of spoken. The overlay is excluded from capture, so it is not in the picture. This call lets the model think first, so it is slower than a spoken answer.
- **Overlay.** Frameless, transparent, always on top, movable by dragging its top bar (the **Move** handle), resizable from the bottom-right corner, with an opacity slider. `setContentProtection(true)` excludes it from screen capture. The main window is excluded the same way.

## Latency

Every auto answer logs a breakdown to the terminal running `npm run dev`:

```
[latency] auto claude-haiku-5-5 | speech end -> transcript 950 ms (silence wait ~700 + whisper 250) | transcript -> first token 480 ms | TOTAL speech end -> first token 1430 ms
```

What to tune, in order of effect:

1. **Whisper model** (Settings). The default is `base.en`, which takes about 0.25 s per utterance on a recent 16-thread CPU. `small.en` is more accurate but takes over a second on a CPU; on an NVIDIA GPU it takes around 0.1 to 0.2 s and is the better pick.
2. **End-of-speech silence** (Settings). 700 ms is the default. 500 ms answers sooner but splits questions at pauses more often. Split pieces are merged back into one turn, so the cost is an early partial answer that then gets replaced.
3. **Model.** Haiku 5.5 is the fastest. Sonnet 5.5 gives more detailed answers and a slower first token.

faster-whisper only uses NVIDIA GPUs. AMD and Intel GPUs fall back to the CPU.

## Troubleshooting

- **STT pill says "Python venv missing".** Run `npm run setup`.
- **STT pill says "Crashed, restarting".** The sidecar is restarted automatically with a backoff. Its output is in the terminal, prefixed with `[stt]`.
- **Audio pill is on but nothing is transcribed.** Check the level meter under "System audio". If it is flat, the call audio is going to a device other than the Windows default output.
- **Bluetooth headset sounds worse with the microphone toggle on.** Opening the mic switches the headset to its hands-free profile. That is Windows behaviour. Leave the mic toggle off or use a separate mic.
- **API pill shows an error.** Hover it for the message. "Invalid API key" means the saved key was rejected.

## Scope

This is an assistant you run for yourself. It does not hide its process, spoof window focus, or try to get around proctoring or anti-cheat tools. Recording or transcribing a call can need the other party's consent depending on where you and they are, and some employers do not allow AI help in interviews. Check before you use it on a real call.

Planned for v2: Mermaid system-design diagrams, AI post-call notes, a mock interviewer.

## Project layout

```
src/main/        Electron main: windows, IPC, hotkeys, key store, sidecar manager, Claude engine, session files
src/preload/     The typed bridge exposed to renderers as window.api
src/renderer/    React UI: main window (index.html) and overlay (overlay.html)
src/shared/      Types shared across processes
sidecar/         Python STT server (server.py)
scripts/         setup.mjs
```
