"""10 ms frame queue for the outgoing 48 kHz audio track (Req 23.3).

The track pulls one 480-sample frame every 10 ms. When nothing is queued it
gets silence. ``flush`` discards queued audio and bumps the generation so the
next pulled frame is silent and later pushes from the interrupted turn are
dropped.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

SAMPLE_RATE = 48_000
FRAME_SAMPLES = 480  # 10 ms


@dataclass(frozen=True)
class AudioFrame10ms:
    pts: int  # in samples at 48 kHz
    samples: np.ndarray  # int16, length FRAME_SAMPLES
    silent: bool


def to_int16(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x)
    if x.dtype == np.int16:
        return x
    return np.clip(np.rint(x.astype(np.float64) * 32767.0), -32768, 32767).astype(np.int16)


class OutgoingAudioQueue:
    def __init__(self) -> None:
        self._buf = np.zeros(0, dtype=np.int16)
        self._pts = 0
        self.generation = 0

    @property
    def buffered_samples(self) -> int:
        return int(self._buf.size)

    def push(self, pcm48k: np.ndarray, generation: int | None = None) -> bool:
        """Queue 48 kHz mono audio. Stale-generation audio is discarded."""
        if generation is not None and generation != self.generation:
            return False
        self._buf = np.concatenate([self._buf, to_int16(pcm48k).reshape(-1)])
        return True

    def flush(self) -> int:
        """Replace queued audio with silence; returns dropped sample count."""
        dropped = int(self._buf.size)
        self._buf = np.zeros(0, dtype=np.int16)
        self.generation += 1
        return dropped

    def pop_frame(self) -> AudioFrame10ms:
        """Next 10 ms frame; silence if empty, zero-padded if partially filled."""
        pts = self._pts
        self._pts += FRAME_SAMPLES
        if self._buf.size == 0:
            return AudioFrame10ms(pts, np.zeros(FRAME_SAMPLES, dtype=np.int16), True)
        n = min(FRAME_SAMPLES, self._buf.size)
        frame = np.zeros(FRAME_SAMPLES, dtype=np.int16)
        frame[:n] = self._buf[:n]
        self._buf = self._buf[n:]
        return AudioFrame10ms(pts, frame, False)
