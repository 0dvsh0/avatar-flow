"""CUDA memory guard (Req 4.7, 4.8): no Runtime component should allocate any.

The probe returns ``(current_bytes, peak_bytes)`` for the process that hosts the
Avatar_Worker, or ``None`` when no CUDA device is usable. torch is imported lazily.
"""
from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

MIB = 1024 * 1024

VramProbe = Callable[[], "tuple[int, int] | None"]


def default_probe() -> tuple[int, int] | None:
    try:
        import torch  # type: ignore[import-not-found]
    except ImportError:
        return None
    if not torch.cuda.is_available():
        return None
    return int(torch.cuda.memory_allocated()), int(torch.cuda.max_memory_allocated())


class VramMonitor:
    def __init__(self, ceiling_mib: int, probe: VramProbe = default_probe, logger: Any | None = None) -> None:
        self.ceiling_mib = ceiling_mib
        self._probe = probe
        self._log = logger
        self._peak_mib = 0
        self._warned = False
        self._lock = threading.Lock()

    def sample(self) -> dict[str, Any]:
        """Fresh measurement as integer MiB. Warns once when the peak first exceeds the ceiling."""
        try:
            reading = self._probe()
        except Exception:  # a failing probe must not break /health
            reading = None
        with self._lock:
            if reading is None:
                return {
                    "available": False,
                    "current_mib": 0,
                    "peak_mib": self._peak_mib,
                    "ceiling_mib": self.ceiling_mib,
                }
            current = int(reading[0] // MIB)
            self._peak_mib = max(self._peak_mib, current, int(reading[1] // MIB))
            peak = self._peak_mib
            warn = peak > self.ceiling_mib and not self._warned
            if warn:
                self._warned = True
        if warn and self._log is not None:
            self._log.warning("VRAM_CEILING_EXCEEDED", peak_mib=peak, ceiling_mib=self.ceiling_mib)
        return {"available": True, "current_mib": current, "peak_mib": peak, "ceiling_mib": self.ceiling_mib}
