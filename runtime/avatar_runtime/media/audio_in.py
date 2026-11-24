"""Incoming user audio: decode to 16 kHz mono and fan out (Req 22.1).

The same read-only array object goes to every sink (VAD, ASR_Engine and the
Avatar_Worker Listen_Stream), in order, so the sinks see identical samples.
"""

from __future__ import annotations

from typing import Callable

import numpy as np

from .resample import StreamingResampler

TARGET_RATE = 16_000

Sink = Callable[[np.ndarray], None]


def frame_to_mono(frame) -> tuple[np.ndarray, int]:
    """Convert an ``av.AudioFrame`` to (mono float32 in [-1, 1], sample_rate)."""
    arr = frame.to_ndarray()
    channels = len(frame.layout.channels)
    name = frame.format.name
    planar = name.endswith("p")
    if planar:
        mono = arr.astype(np.float64).mean(axis=0)
    else:
        mono = arr.reshape(-1, channels).astype(np.float64).mean(axis=1)
    base = name.rstrip("p")
    if base == "s16":
        mono /= 32768.0
    elif base == "s32":
        mono /= 2147483648.0
    elif base not in ("flt", "dbl"):
        raise ValueError(f"unsupported audio format {name}")
    return mono.astype(np.float32), int(frame.sample_rate)


class AudioIn:
    """Decodes input blocks to 16 kHz mono and delivers them to all sinks."""

    def __init__(self, sinks: list[Sink] | None = None) -> None:
        self._sinks: list[Sink] = list(sinks or [])
        self._resampler: StreamingResampler | None = None
        self._rate: int | None = None

    def add_sink(self, sink: Sink) -> None:
        self._sinks.append(sink)

    def push_mono(self, samples: np.ndarray, sample_rate: int) -> np.ndarray:
        """Resample a mono block and fan it out. Returns the delivered block."""
        if self._resampler is None or self._rate != sample_rate:
            if self._resampler is not None:
                self._deliver(self._resampler.flush())
            self._resampler = StreamingResampler(sample_rate, TARGET_RATE)
            self._rate = sample_rate
        return self._deliver(self._resampler.process(samples))

    def push_frame(self, frame) -> np.ndarray:
        mono, rate = frame_to_mono(frame)
        return self.push_mono(mono, rate)

    def close(self) -> np.ndarray:
        if self._resampler is None:
            return np.zeros(0, dtype=np.float32)
        out = self._deliver(self._resampler.flush())
        self._resampler = None
        return out

    def _deliver(self, block: np.ndarray) -> np.ndarray:
        if block.size == 0:
            return block
        block.setflags(write=False)
        for sink in self._sinks:
            sink(block)
        return block
