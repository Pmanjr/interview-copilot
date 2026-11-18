"""Interview Copilot STT sidecar.

A local WebSocket server. The Electron main process streams 16 kHz mono int16 PCM
to it; Silero VAD cuts the stream into utterances and faster-whisper transcribes them.

Protocol
  client -> server, binary : byte 0 = channel (0 interviewer, 1 me), rest = int16 LE PCM
  client -> server, text   : {"type": "config", "model", "language", "silence_ms", "device"}
                             {"type": "reset"}
  server -> client, text   : {"type": "status", "state": "loading|ready|error", ...}
                             {"type": "speech_start", "channel"}
                             {"type": "partial", "channel", "text"}
                             {"type": "final", "channel", "text", "speech_end_ms", "stt_ms", "audio_ms"}
                             {"type": "discard", "channel"}
"""

from __future__ import annotations

import argparse
import asyncio
import importlib.util
import json
import os
import sys
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Optional

import numpy as np

SAMPLE_RATE = 16000
FRAME = 512  # Silero VAD window at 16 kHz (32 ms)
FRAME_MS = FRAME * 1000 / SAMPLE_RATE
VAD_CONTEXT = 64
START_THRESHOLD = 0.5
END_THRESHOLD = 0.35
PRE_ROLL_FRAMES = 10  # ~320 ms kept before speech onset
MIN_VOICED_MS = 250
MAX_UTTERANCE_MS = 28_000
PARTIAL_EVERY_MS = 900
CHANNELS = {0: "interviewer", 1: "me"}

# Whisper tends to emit these on short noise bursts.
HALLUCINATIONS = {
    "", ".", "you", "thank you.", "thank you", "thanks for watching!", "thanks for watching.",
    "bye.", "bye", "so", "okay.", "uh", "um",
}


def log(*args: Any) -> None:
    print("[sidecar]", *args, flush=True)


def add_nvidia_dll_dirs() -> None:
    """Make the pip-installed cuBLAS / cuDNN DLLs visible to CTranslate2 on Windows."""
    if os.name != "nt":
        return
    import site

    for sp in site.getsitepackages():
        for sub in ("cublas", "cudnn", "cuda_nvrtc", "cuda_runtime"):
            path = os.path.join(sp, "nvidia", sub, "bin")
            if os.path.isdir(path):
                os.add_dll_directory(path)
                os.environ["PATH"] = path + os.pathsep + os.environ.get("PATH", "")


class SileroVAD:
    """Streaming Silero VAD on onnxruntime (no torch needed)."""

    def __init__(self) -> None:
        import onnxruntime as ort

        spec = importlib.util.find_spec("silero_vad")
        if spec is None or not spec.submodule_search_locations:
            raise RuntimeError("silero-vad is not installed. Run: npm run setup")
        path = os.path.join(list(spec.submodule_search_locations)[0], "data", "silero_vad.onnx")
        opts = ort.SessionOptions()
        opts.inter_op_num_threads = 1
        opts.intra_op_num_threads = 1
        opts.log_severity_level = 3
        self.session = ort.InferenceSession(path, sess_options=opts, providers=["CPUExecutionProvider"])
        self.sr = np.array(SAMPLE_RATE, dtype=np.int64)

    @staticmethod
    def new_state() -> dict[str, np.ndarray]:
        return {
            "state": np.zeros((2, 1, 128), dtype=np.float32),
            "context": np.zeros((1, VAD_CONTEXT), dtype=np.float32),
        }

    def prob(self, st: dict[str, np.ndarray], frame: np.ndarray) -> float:
        x = np.concatenate([st["context"], frame[None, :]], axis=1)
        out, state = self.session.run(None, {"input": x, "state": st["state"], "sr": self.sr})
        st["state"] = state
        st["context"] = x[:, -VAD_CONTEXT:]
        return float(out[0][0])


class Stream:
    """Per-channel VAD state machine. feed() returns the events it produced."""

    def __init__(self, channel: int, vad: SileroVAD) -> None:
        self.channel = channel
        self.vad = vad
        self.reset()

    def reset(self) -> None:
        self.vstate = SileroVAD.new_state()
        self.pending = np.zeros(0, dtype=np.float32)
        self.pre: deque[np.ndarray] = deque(maxlen=PRE_ROLL_FRAMES)
        self.frames: list[np.ndarray] = []
        self.in_speech = False
        self.onset = 0
        self.silence = 0
        self.voiced = 0
        self.utt = getattr(self, "utt", 0) + 1
        self.last_audio = time.time()
        self.since_partial_ms = 0.0
        self.partial_busy = False

    def feed(self, pcm: bytes, silence_ms: int) -> list[tuple]:
        events: list[tuple] = []
        self.last_audio = time.time()
        samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
        buf = np.concatenate([self.pending, samples]) if len(self.pending) else samples
        n = len(buf) // FRAME
        for i in range(n):
            frame = buf[i * FRAME:(i + 1) * FRAME]
            p = self.vad.prob(self.vstate, frame)
            if not self.in_speech:
                self.pre.append(frame)
                self.onset = self.onset + 1 if p >= START_THRESHOLD else 0
                if self.onset >= 2:
                    self.in_speech = True
                    self.frames = list(self.pre)
                    self.pre.clear()
                    self.silence = 0
                    self.voiced = 2
                    self.since_partial_ms = 0.0
                    events.append(("speech_start",))
                continue

            self.frames.append(frame)
            self.since_partial_ms += FRAME_MS
            if p < END_THRESHOLD:
                self.silence += 1
            else:
                self.silence = 0
                self.voiced += 1

            if self.silence * FRAME_MS >= silence_ms:
                events.append(self.finish())
            elif len(self.frames) * FRAME_MS >= MAX_UTTERANCE_MS:
                events.append(self.finish())
            elif self.since_partial_ms >= PARTIAL_EVERY_MS and not self.partial_busy:
                self.since_partial_ms = 0.0
                events.append(("partial", self.utt, np.concatenate(self.frames)))
        self.pending = buf[n * FRAME:].copy()
        return events

    def finish(self) -> tuple:
        """Close the current utterance. Returns a final or discard event."""
        silence_ms = self.silence * FRAME_MS
        speech_end_ms = time.time() * 1000 - silence_ms
        keep = len(self.frames) - max(0, self.silence - 6)  # leave ~200 ms of tail
        audio = np.concatenate(self.frames[:max(keep, 1)])
        voiced_ms = self.voiced * FRAME_MS
        self.in_speech = False
        self.frames = []
        self.onset = 0
        self.silence = 0
        self.voiced = 0
        self.utt += 1
        if voiced_ms < MIN_VOICED_MS:
            return ("discard",)
        return ("final", audio, speech_end_ms)


class Server:
    def __init__(self) -> None:
        self.vad = SileroVAD()
        self.streams = {ch: Stream(ch, self.vad) for ch in CHANNELS}
        self.model: Any = None
        self.model_key: Optional[tuple] = None
        self.device = "cpu"
        self.language: Optional[str] = "en"
        self.silence_ms = 700
        self.ws: Any = None
        self.pool = ThreadPoolExecutor(max_workers=1)  # whisper jobs run one at a time
        self.queued = 0
        # Set when whisper is slow (CPU with a big model). Partials are then skipped,
        # since each one would hold up the final transcript behind it.
        self.slow = False
        self.status: dict[str, Any] = {"type": "status", "state": "idle", "message": "Waiting for config"}

    async def send(self, msg: dict[str, Any]) -> None:
        if self.ws is None:
            return
        try:
            await self.ws.send(json.dumps(msg))
        except Exception:
            pass

    async def set_status(self, state: str, message: str = "") -> None:
        self.status = {
            "type": "status", "state": state, "message": message,
            "model": self.model_key[0] if self.model_key else None, "device": self.device,
        }
        log("status:", state, message)
        await self.send(self.status)

    # ---- model -------------------------------------------------------------

    def _load_model(self, name: str, device_pref: str):
        import ctranslate2
        from faster_whisper import WhisperModel

        attempts: list[tuple[str, str]] = []
        if device_pref in ("auto", "cuda"):
            try:
                if ctranslate2.get_cuda_device_count() > 0:
                    attempts.append(("cuda", "float16"))
            except Exception:
                pass
        attempts.append(("cpu", "int8"))

        last: Optional[Exception] = None
        for device, compute in attempts:
            try:
                t0 = time.time()
                threads = max(2, min(8, (os.cpu_count() or 4) - 2))
                model = WhisperModel(name, device=device, compute_type=compute, cpu_threads=threads)
                # Warm up: also proves the CUDA libraries really load, else we fall back to CPU.
                segs, _ = model.transcribe(np.zeros(SAMPLE_RATE, dtype=np.float32), language="en", beam_size=1)
                list(segs)
                log(f"model {name} ready on {device}/{compute} in {time.time() - t0:.1f}s")
                return model, device
            except Exception as exc:  # noqa: BLE001
                last = exc
                log(f"loading {name} on {device} failed: {exc!r}")
        raise RuntimeError(f"Could not load model {name}: {last!r}")

    async def configure(self, cfg: dict[str, Any]) -> None:
        self.silence_ms = int(cfg.get("silence_ms", self.silence_ms))
        lang = cfg.get("language", "en")
        self.language = None if lang in (None, "", "auto") else lang
        name = cfg.get("model", "small.en")
        device_pref = cfg.get("device", "auto")
        key = (name, device_pref)
        if key == self.model_key and self.model is not None:
            await self.set_status("ready", f"{name} on {self.device}")
            return
        self.model = None
        self.model_key = key
        await self.set_status("loading", f"Loading {name} (first run downloads it)")
        loop = asyncio.get_running_loop()
        try:
            model, device = await loop.run_in_executor(self.pool, self._load_model, name, device_pref)
        except Exception as exc:  # noqa: BLE001
            self.model_key = None
            await self.set_status("error", str(exc))
            return
        if self.model_key != key:
            return  # superseded by a newer config
        self.model, self.device = model, device
        await self.set_status("ready", f"{name} on {device}")

    # ---- transcription -----------------------------------------------------

    def _transcribe(self, audio: np.ndarray, final: bool) -> str:
        model = self.model
        if model is None:
            return ""
        beam = 5 if (final and self.device == "cuda") else 1
        segments, _info = model.transcribe(
            audio,
            language=self.language,
            beam_size=beam,
            temperature=0.0,
            vad_filter=False,
            condition_on_previous_text=False,
            without_timestamps=True,
        )
        parts = [s.text.strip() for s in segments if s.no_speech_prob < 0.85]
        return " ".join(p for p in parts if p).strip()

    async def do_final(self, channel: int, audio: np.ndarray, speech_end_ms: float) -> None:
        name = CHANNELS[channel]
        if self.model is None:
            await self.send({"type": "discard", "channel": name})
            return
        loop = asyncio.get_running_loop()
        self.queued += 1
        try:
            t0 = time.time()
            text = await loop.run_in_executor(self.pool, self._transcribe, audio, True)
            stt_ms = (time.time() - t0) * 1000
            self.slow = stt_ms > 600
        except Exception as exc:  # noqa: BLE001
            log("transcribe failed:", repr(exc))
            await self.send({"type": "discard", "channel": name})
            return
        finally:
            self.queued -= 1
        audio_ms = len(audio) * 1000 / SAMPLE_RATE
        if text.lower() in HALLUCINATIONS and audio_ms < 2000:
            await self.send({"type": "discard", "channel": name})
            return
        await self.send({
            "type": "final", "channel": name, "text": text,
            "speech_end_ms": round(speech_end_ms), "stt_ms": round(stt_ms), "audio_ms": round(audio_ms),
        })

    async def do_partial(self, channel: int, utt: int, audio: np.ndarray) -> None:
        stream = self.streams[channel]
        if self.model is None or self.queued > 0 or self.slow:
            return  # never delay a final for a partial
        stream.partial_busy = True
        loop = asyncio.get_running_loop()
        self.queued += 1
        try:
            text = await loop.run_in_executor(self.pool, self._transcribe, audio, False)
        except Exception:  # noqa: BLE001
            text = ""
        finally:
            self.queued -= 1
            stream.partial_busy = False
        if text and stream.utt == utt and stream.in_speech:
            await self.send({"type": "partial", "channel": CHANNELS[channel], "text": text})

    async def dispatch(self, channel: int, events: list[tuple]) -> None:
        name = CHANNELS[channel]
        for ev in events:
            if ev[0] == "speech_start":
                await self.send({"type": "speech_start", "channel": name})
            elif ev[0] == "discard":
                await self.send({"type": "discard", "channel": name})
            elif ev[0] == "final":
                asyncio.create_task(self.do_final(channel, ev[1], ev[2]))
            elif ev[0] == "partial":
                asyncio.create_task(self.do_partial(channel, ev[1], ev[2]))

    async def watchdog(self) -> None:
        """Close an utterance if its audio stream stops arriving mid-speech."""
        while True:
            await asyncio.sleep(0.1)
            now = time.time()
            for ch, stream in self.streams.items():
                if stream.in_speech and now - stream.last_audio > self.silence_ms / 1000 + 0.3:
                    # No trailing silence frames were recorded, so the end is the last audio.
                    ev = stream.finish()
                    if ev[0] == "final":
                        ev = ("final", ev[1], stream.last_audio * 1000)
                    await self.dispatch(ch, [ev])

    async def handler(self, ws: Any) -> None:
        self.ws = ws
        log("client connected")
        await self.send(self.status)
        try:
            async for msg in ws:
                if isinstance(msg, (bytes, bytearray)):
                    if len(msg) < 3:
                        continue
                    channel = msg[0]
                    stream = self.streams.get(channel)
                    if stream is None:
                        continue
                    body = bytes(msg[1:])
                    if len(body) % 2:
                        body = body[:-1]
                    events = stream.feed(body, self.silence_ms)
                    if events:
                        await self.dispatch(channel, events)
                else:
                    data = json.loads(msg)
                    kind = data.get("type")
                    if kind == "config":
                        asyncio.create_task(self.configure(data))
                    elif kind == "reset":
                        for stream in self.streams.values():
                            stream.reset()
        except Exception as exc:  # noqa: BLE001
            log("connection closed:", repr(exc))
        finally:
            if self.ws is ws:
                self.ws = None
            log("client disconnected")


def watch_stdin() -> None:
    """Exit when the parent process goes away (its end of our stdin pipe closes)."""
    try:
        while sys.stdin.buffer.read(1024):
            pass
    except Exception:
        pass
    os._exit(0)


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--watch-stdin", action="store_true")
    args = parser.parse_args()

    if args.watch_stdin:
        threading.Thread(target=watch_stdin, daemon=True).start()

    add_nvidia_dll_dirs()
    import websockets

    server = Server()
    asyncio.create_task(server.watchdog())
    async with websockets.serve(server.handler, "127.0.0.1", args.port, max_size=4 * 1024 * 1024):
        log(f"listening on ws://127.0.0.1:{args.port}")
        await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
