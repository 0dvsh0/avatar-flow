"""Avatar_Worker wrapper (Requirements 26, 28).

Runs the backend (AVTR-1 TensorRT in production) on one dedicated thread fed by
bounded queues. Only the backend touches CUDA; this module never imports torch
or tensorrt at import time.

Per-Chunk path: speech + listen PCM -> motion -> blend() -> render.
"""

from __future__ import annotations

import hashlib
import io
import logging
import math
import queue
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol

import numpy as np

from .blender import BlenderState, blend, create_blender_state
from .channel_map import MOTION_VECTOR_SIZE, BlenderConfig
from .conditioning import ConditioningCache, ConditioningError
from .fps import FpsChange, FpsController

log = logging.getLogger(__name__)

PCM_RATE = 16_000  # Speech_Stream and Listen_Stream rate fed to motion generation
FRAMES_PER_CHUNK = 5  # 26.6
MAX_RESTARTS = 3  # 26.11
RESTART_DEADLINE_S = 5.0  # 26.11
AVATAR_WORKER_FAILED = "AVATAR_WORKER_FAILED"

Frame = np.ndarray  # HxWx3 uint8


class AvatarBackend(Protocol):
    """Motion model + renderer. Implementations own all GPU memory."""

    frame_shape: tuple[int, int, int]

    def prepare_conditioning(self, portrait_bytes: bytes) -> Any: ...

    def generate_motion(
        self,
        conditioning: Any,
        speech_pcm: np.ndarray,
        listen_pcm: np.ndarray,
        n_frames: int,
        speaking: bool,
        fps: int,
    ) -> Sequence[Sequence[float]]:
        """Return `n_frames` Motion_Vectors of 42 values."""
        ...

    def render(self, conditioning: Any, motion: Sequence[float]) -> Frame: ...

    def restart(self, conditioning: Any) -> None:
        """Reload the model using the cached conditioning."""
        ...

    def close(self) -> None: ...


class FakeBackend:
    """Deterministic CPU backend for tests and GPU-less hosts."""

    def __init__(self, size: int = 64) -> None:
        self.frame_shape = (size, size, 3)
        self._t = 0  # frames generated, drives listening motion
        self.restarts = 0

    def prepare_conditioning(self, portrait_bytes: bytes) -> Any:
        return {"sha": hashlib.sha256(portrait_bytes).hexdigest()}

    def generate_motion(self, conditioning, speech_pcm, listen_pcm, n_frames, speaking, fps):
        out = []
        per = len(speech_pcm) // n_frames if n_frames else 0
        for i in range(n_frames):
            v = [0.0] * MOTION_VECTOR_SIZE
            t = self._t / fps
            self._t += 1
            # Listening: head rotation drifts (changes within 5 s) and a blink recurs (within 10 s).
            for k in range(3):
                v[k] = 0.1 * math.sin(2 * math.pi * t / 4.0 + k)
            v[3] = 1.0 if (self._t % (fps * 4)) < 3 else 0.0
            if speaking and per:
                seg = speech_pcm[i * per : (i + 1) * per]
                v[4] = float(np.sqrt(np.mean(np.square(seg)))) if len(seg) else 0.0
            out.append(v)
        return out

    def render(self, conditioning, motion):
        h, w, _ = self.frame_shape
        shade = int(np.clip(128 + 100 * float(motion[0]), 0, 255))
        return np.full((h, w, 3), shade, dtype=np.uint8)

    def restart(self, conditioning):
        self.restarts += 1

    def close(self):
        pass


class PortraitPreviewBackend(FakeBackend):
    """Animated portrait fallback backend when TensorRT/CUDA is unavailable."""

    _PAD = 16

    def __init__(self, size: int = 512) -> None:
        super().__init__(size=size)

    def prepare_conditioning(self, portrait_bytes: bytes) -> Any:
        base = super().prepare_conditioning(portrait_bytes)
        try:
            from PIL import Image

            with Image.open(io.BytesIO(portrait_bytes)) as img:
                rgb = img.convert("RGB")
                h, w, _ = self.frame_shape
                padded_w = w + 2 * self._PAD
                padded_h = h + 2 * self._PAD
                resized = rgb.resize((padded_w, padded_h), Image.Resampling.LANCZOS)
                canvas = np.asarray(resized, dtype=np.uint8).copy()
                return {**base, "canvas": canvas}
        except Exception:
            return base

    def render(self, conditioning, motion):
        canvas = conditioning.get("canvas") if isinstance(conditioning, dict) else None
        if canvas is None:
            return super().render(conditioning, motion)
        h, w, _ = self.frame_shape
        pad = self._PAD
        dx = int(np.clip(round(float(motion[0]) * 60.0), -pad, pad))
        dy = int(np.clip(round(float(motion[1]) * 45.0), -pad, pad))
        x0 = pad + dx
        y0 = pad + dy
        frame = canvas[y0 : y0 + h, x0 : x0 + w]
        speech_energy = float(motion[4]) if len(motion) > 4 else 0.0
        if speech_energy <= 0.01:
            return frame.copy()
        out = frame.astype(np.float32) * min(1.08, 1.0 + 0.08 * speech_energy)
        return np.clip(out, 0, 255).astype(np.uint8)


class TensorRtBackend:
    """AVTR-1 on TensorRT 10.x / CUDA 12.x (26.1). Integration stub.

    TensorRT and CUDA imports happen inside the methods so the module can be
    imported on hosts without a GPU.
    """

    def __init__(self, size: int = 512) -> None:
        self.frame_shape = (size, size, 3)

    def _unavailable(self) -> NotImplementedError:
        return NotImplementedError("AVTR-1 TensorRT engine integration is not implemented yet")

    def prepare_conditioning(self, portrait_bytes: bytes) -> Any:
        import tensorrt  # noqa: F401  (fails on hosts without TensorRT)

        raise self._unavailable()

    def generate_motion(self, conditioning, speech_pcm, listen_pcm, n_frames, speaking, fps):
        raise self._unavailable()

    def render(self, conditioning, motion):
        raise self._unavailable()

    def restart(self, conditioning):
        raise self._unavailable()

    def close(self):
        pass


def cuda_available() -> bool:
    try:
        import torch  # imported lazily; absence means no CUDA backend

        return bool(torch.cuda.is_available())
    except Exception:
        return False


def select_backend(cuda: bool | None = None, size: int = 512) -> AvatarBackend:
    """TensorRT backend only when CUDA is present, otherwise the fake backend."""
    has_cuda = cuda_available() if cuda is None else cuda
    if has_cuda:
        return TensorRtBackend(size)
    return FakeBackend(min(size, 64))


@dataclass(frozen=True)
class WorkerError:
    """Payload of the `error` Channel_Message for a worker failure."""

    code: str = AVATAR_WORKER_FAILED
    unrecoverable: bool = False
    detail: str = ""


@dataclass
class ChunkResult:
    index: int
    frames: list[Frame]
    fps: int
    chunk_latency_ms: float
    speaking: bool
    repeated: bool = False  # frames are repeats of the last rendered frame (26.9)
    speech_samples_consumed: int = 0


class PcmBuffer:
    """Thread-safe FIFO of float32 PCM. Every sample is consumed exactly once (28.7)."""

    def __init__(self, max_samples: int = PCM_RATE * 30) -> None:
        self._buf = np.zeros(0, dtype=np.float32)
        self._lock = threading.Lock()
        self._max = max_samples

    def push(self, pcm: np.ndarray) -> None:
        arr = np.asarray(pcm, dtype=np.float32).reshape(-1)
        with self._lock:
            self._buf = np.concatenate([self._buf, arr])[-self._max :] if self._max else self._buf

    def pull(self, n: int) -> tuple[np.ndarray, int]:
        """Return exactly `n` samples, zero-padded (26.2), and the count of real samples."""
        with self._lock:
            real = min(n, len(self._buf))
            out = np.zeros(n, dtype=np.float32)
            out[:real] = self._buf[:real]
            self._buf = self._buf[real:]
        return out, real

    def clear(self) -> None:
        with self._lock:
            self._buf = np.zeros(0, dtype=np.float32)

    def __len__(self) -> int:
        with self._lock:
            return len(self._buf)


_STOP = object()


class AvatarWorker:
    def __init__(
        self,
        backend: AvatarBackend,
        blender_cfg: BlenderConfig,
        cache: ConditioningCache | None = None,
        *,
        clock: Callable[[], float] = time.perf_counter,
        queue_size: int = 8,
        max_restarts: int = MAX_RESTARTS,
        restart_deadline_s: float = RESTART_DEADLINE_S,
        on_error: Callable[[WorkerError], None] | None = None,
        on_fps_change: Callable[[FpsChange], None] | None = None,
    ) -> None:
        self._backend = backend
        self._cfg = blender_cfg
        self._cache = cache or ConditioningCache(backend.prepare_conditioning)
        self._clock = clock
        self._max_restarts = max_restarts
        self._restart_deadline_s = restart_deadline_s
        self._on_error = on_error or (lambda e: None)
        self._on_fps_change = on_fps_change or (lambda c: None)
        self._on_result: Callable[[], None] | None = None

        self._jobs: queue.Queue = queue.Queue(maxsize=queue_size)
        self.results: queue.Queue[ChunkResult] = queue.Queue(maxsize=queue_size)
        self.speech = PcmBuffer()
        self.listen = PcmBuffer()

        self._expr_lock = threading.Lock()
        self._preset = "neutral"
        self._intensity = 0.0

        self._thread: threading.Thread | None = None
        self._conditioning: Any = None
        self._conditioning_key: str | None = None
        self._blend_state: BlenderState | None = None
        self._fps = FpsController()
        self._last_frame: Frame | None = None
        self._chunk_index = 0
        self.dead = False  # set after an unrecoverable failure

    def set_callbacks(
        self,
        on_error: Callable[[WorkerError], None] | None = None,
        on_fps_change: Callable[[FpsChange], None] | None = None,
        on_result: Callable[[], None] | None = None,
    ) -> None:
        """Rebind the error and FPS-change sinks (called from the worker thread) per Session."""
        self._on_error = on_error or (lambda e: None)
        self._on_fps_change = on_fps_change or (lambda c: None)
        self._on_result = on_result

    # --- session control -------------------------------------------------

    @property
    def fps(self) -> int:
        return self._fps.fps

    @property
    def conditioning_cache(self) -> ConditioningCache:
        return self._cache

    @property
    def frame_shape(self) -> tuple[int, int, int]:
        return self._backend.frame_shape

    @property
    def conditioning_key(self) -> str | None:
        return self._conditioning_key

    @property
    def neutral_frame(self) -> Frame | None:
        """Pre-rendered neutral portrait frame from conditioning, if available."""
        if isinstance(self._conditioning, dict):
            return self._conditioning.get("neutral_frame")
        return None

    def start_session(
        self,
        portrait_bytes: bytes,
        default_preset: str = "neutral",
        default_intensity: float = 0.0,
    ) -> str:
        """Prepare conditioning (once, cached by SHA-256) and start the thread.

        Raises ConditioningError (AVATAR_CONDITIONING_FAILED) with no cache entry
        left behind if preparation fails (19.10-19.12).
        """
        self.stop()
        key, cond = self._cache.get_or_prepare(portrait_bytes)
        self._conditioning, self._conditioning_key = cond, key
        self._blend_state = create_blender_state(self._cfg, default_preset, default_intensity)
        self.set_expression(default_preset, default_intensity)
        self._fps = FpsController()  # 28.1
        self._last_frame = None
        self._chunk_index = 0
        self.dead = False
        self.speech.clear()
        self.listen.clear()
        self._jobs = queue.Queue(maxsize=self._jobs.maxsize)
        self._thread = threading.Thread(target=self._run, name="avatar-worker", daemon=True)
        self._thread.start()
        return key

    def stop(self) -> None:
        t = self._thread
        if t is None:
            return
        self._thread = None
        try:
            self._jobs.put_nowait(_STOP)
        except queue.Full:
            try:
                self._jobs.get_nowait()
            except queue.Empty:
                pass
            self._jobs.put_nowait(_STOP)
        t.join(timeout=10)
        try:
            self._backend.close()
        except Exception:
            log.exception("backend close failed")

    # --- inputs ----------------------------------------------------------

    def push_speech(self, pcm: np.ndarray) -> None:
        self.speech.push(pcm)

    def push_listen(self, pcm: np.ndarray) -> None:
        self.listen.push(pcm)

    def flush_speech(self) -> None:
        """Barge_In: drop pending speech so the next Chunk is a listening Chunk."""
        self.speech.clear()

    def set_expression(self, preset: str, intensity: float) -> None:
        with self._expr_lock:
            self._preset, self._intensity = preset, intensity

    def request_chunk(self) -> bool:
        """Queue one Chunk render. Returns False if the bounded queue is full or the worker is dead."""
        if self.dead or self._thread is None:
            return False
        try:
            self._jobs.put_nowait(object())
            return True
        except queue.Full:
            return False

    def join_idle(self, timeout: float = 10.0) -> None:
        """Test helper: wait until every queued job has been processed."""
        deadline = time.monotonic() + timeout
        while self._jobs.unfinished_tasks and not self.dead and time.monotonic() < deadline:
            time.sleep(0.001)

    # --- worker thread ---------------------------------------------------

    def _run(self) -> None:
        while True:
            job = self._jobs.get()
            if job is _STOP:
                self._jobs.task_done()
                return
            try:
                self._process_chunk()
            except Exception:  # never let the thread die silently
                log.exception("avatar worker chunk failed unexpectedly")
                self._fail_and_restart("unexpected")
            self._jobs.task_done()
            if self.dead:
                return

    def _process_chunk(self) -> None:
        fps = self._fps.fps
        n = FRAMES_PER_CHUNK
        samples = PCM_RATE * n // fps
        start = self._clock()
        speech, real = self.speech.pull(samples)
        listen, _ = self.listen.pull(samples)
        speaking = real > 0  # 26.5: Speaking_State from the Chunk that has speech audio
        with self._expr_lock:
            preset, intensity = self._preset, self._intensity
        try:
            motion = self._backend.generate_motion(self._conditioning, speech, listen, n, speaking, fps)
            if len(motion) != n:
                raise RuntimeError(f"backend returned {len(motion)} motion vectors, expected {n}")
            state = self._blend_state
            blended = []
            for vec in motion:
                out, state = blend(vec, state, preset, intensity, speaking, 1.0 / fps, self._cfg)
                blended.append(out)
            batch_render = getattr(self._backend, "render_batch", None)
            if callable(batch_render):
                frames = list(batch_render(self._conditioning, blended))
            else:
                frames = [self._backend.render(self._conditioning, out) for out in blended]
        except Exception as exc:
            log.warning("avatar render failed: %s", exc)
            self._emit_result(self._repeat_chunk(fps, speaking, real, start))
            self._fail_and_restart(str(exc) or type(exc).__name__)
            return

        self._blend_state = state
        self._last_frame = frames[-1]
        latency_ms = (self._clock() - start) * 1000.0
        self._emit_result(
            ChunkResult(self._chunk_index, frames, fps, latency_ms, speaking, False, real)
        )
        self._chunk_index += 1
        change = self._fps.record(latency_ms)  # applies from the next Chunk (28.2, 28.3)
        if change is not None:
            self._on_fps_change(change)  # 28.6

    def _repeat_chunk(self, fps: int, speaking: bool, real: int, start: float) -> ChunkResult:
        frame = self._last_frame
        if frame is None:
            frame = np.zeros(self._backend.frame_shape, dtype=np.uint8)
        result = ChunkResult(
            self._chunk_index,
            [frame] * FRAMES_PER_CHUNK,
            fps,
            (self._clock() - start) * 1000.0,
            speaking,
            True,
            real,
        )
        self._chunk_index += 1
        return result

    def _emit_result(self, result: ChunkResult) -> None:
        while True:
            try:
                self.results.put_nowait(result)
                break
            except queue.Full:
                try:
                    self.results.get_nowait()  # drop oldest; never block the render thread
                except queue.Empty:
                    pass
        if self._on_result is not None:
            self._on_result()

    def _fail_and_restart(self, detail: str) -> None:
        # 26.10: exactly one error per failure.
        self._on_error(WorkerError(AVATAR_WORKER_FAILED, False, detail))
        deadline = self._clock() + self._restart_deadline_s
        for attempt in range(self._max_restarts):  # 26.11
            if self._clock() > deadline:
                break
            try:
                self._backend.restart(self._conditioning)
                return
            except Exception:
                log.exception("avatar worker restart attempt %d failed", attempt + 1)
        self.dead = True  # 26.12
        self._on_error(WorkerError(AVATAR_WORKER_FAILED, True, "restart attempts exhausted"))


__all__ = [
    "AvatarBackend",
    "AvatarWorker",
    "ChunkResult",
    "ConditioningError",
    "FakeBackend",
    "PcmBuffer",
    "PortraitPreviewBackend",
    "TensorRtBackend",
    "WorkerError",
    "cuda_available",
    "select_backend",
]
