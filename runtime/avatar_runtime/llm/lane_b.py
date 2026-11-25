"""Lane_B asynchronous vision summary (Requirement 25.3 to 25.11).

One request in flight at most and one pending image slot (newer images replace
older pending ones). Lane_B never blocks Lane_A.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
from collections.abc import Callable

from ._http import HttpError, request
from .injection import ScreenResult, screen_injection
from .prompt_builder import build_vision_prompt

log = logging.getLogger("avatar_runtime.llm.lane_b")

LANE_B_TIMEOUT_MS = 20000
MAX_SUMMARY_LINES = 3
MAX_LINE_CHARS = 120
#: llama-server marker that is replaced by the attached image.
MEDIA_MARKER = "<__media__>"


def truncate_summary(text: str) -> str:
    """First 3 non-empty lines, each cut to at most 120 characters."""
    lines = [ln.strip() for ln in text.splitlines()]
    kept = [ln[:MAX_LINE_CHARS] for ln in lines if ln][:MAX_SUMMARY_LINES]
    return "\n".join(kept)


SummaryCallback = Callable[[str], None]


class LaneB:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 8080,
        *,
        screen: Callable[[str], ScreenResult] = screen_injection,
        on_summary: SummaryCallback | None = None,
        timeout_ms: float = LANE_B_TIMEOUT_MS,
        n_predict: int = 160,
    ) -> None:
        self.host = host
        self.port = port
        self._screen = screen
        #: Called with the new Visual_Summary after the injection flag is set
        #: (the caller sends the SCREEN_CONTEXT Perception_Event).
        self._on_summary = on_summary
        self.timeout_ms = timeout_ms
        self.n_predict = n_predict
        self.visual_summary: str = ""
        self.injection_flag: bool = False
        self.requests_sent = 0
        self._pending: bytes | None = None
        self._task: asyncio.Task[None] | None = None
        self._generation = 0

    @property
    def in_flight(self) -> bool:
        return self._task is not None and not self._task.done()

    @property
    def pending_image(self) -> bytes | None:
        return self._pending

    def submit(self, image: bytes) -> None:
        """Accept a validated image. Must run inside the event loop."""
        if self.in_flight:
            self._pending = image  # single slot: replaces any older pending image
            return
        self._task = asyncio.get_running_loop().create_task(self._drain(image, self._generation))

    async def wait_idle(self) -> None:
        task = self._task
        if task is not None and not task.done():
            await asyncio.wait({task})

    async def close(self) -> None:
        """Session end: cancel the request, discard image, summary and flag (25.11)."""
        self._generation += 1
        self._pending = None
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        self.visual_summary = ""
        self.injection_flag = False

    async def _drain(self, image: bytes | None, generation: int) -> None:
        while image is not None and generation == self._generation:
            await self._summarize(image, generation)
            if generation != self._generation:
                return
            image, self._pending = self._pending, None

    async def _summarize(self, image: bytes, generation: int) -> None:
        self.requests_sent += 1
        try:
            async with asyncio.timeout(self.timeout_ms / 1000):
                text = await self._request(image)
        except TimeoutError:
            log.warning("Lane_B request timed out after %g ms", self.timeout_ms)
            return
        except (HttpError, OSError, ValueError) as exc:
            log.warning("Lane_B request failed: %s", exc)
            return
        summary = truncate_summary(text)
        if not summary:
            log.warning("Lane_B produced empty output")
            return
        if generation != self._generation:
            return
        # The flag is set together with the summary, before anything can read it.
        flagged = self._screen(summary).flagged
        self.visual_summary = summary
        self.injection_flag = flagged
        if self._on_summary is not None:
            self._on_summary(summary)

    async def _request(self, image: bytes) -> str:
        prompt = build_vision_prompt(self.visual_summary) + "\n\n" + MEDIA_MARKER
        body = {
            "prompt": {"prompt_string": prompt, "multimodal_data": [base64.b64encode(image).decode("ascii")]},
            "stream": False,
            "n_predict": self.n_predict,
            "temperature": 0.2,
        }
        resp = await request(self.host, self.port, "POST", "/completion", body)
        try:
            data = await resp.read()
        finally:
            resp.close()
        if resp.status != 200:
            raise HttpError(f"LLM_Server returned HTTP {resp.status}")
        obj = json.loads(data)
        content = obj.get("content") if isinstance(obj, dict) else None
        if not isinstance(content, str):
            raise ValueError("response has no content")
        return content
