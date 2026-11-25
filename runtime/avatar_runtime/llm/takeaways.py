"""Session takeaways (Requirement 30.12 to 30.14).

One LLM_Server request with a 60-second timeout and one retry. When the retry
fails too, no takeaways are returned and the caller stores nothing.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Sequence

from ._http import HttpError, request
from .prompt_builder import TranscriptTurn, build_takeaways_prompt

log = logging.getLogger("avatar_runtime.llm.takeaways")

TAKEAWAYS_TIMEOUT_MS = 60000
MIN_TAKEAWAYS = 3
MAX_TAKEAWAYS = 5
MAX_TAKEAWAY_CHARS = 280

_BULLET = re.compile(r"^\s*(?:[-*\u2022]|\d+[.)])\s*")


def parse_takeaways(text: str) -> list[str]:
    """One takeaway per non-empty line, bullets removed, at most 5 of 1..280 characters.

    Raises ValueError when fewer than 3 valid takeaways remain.
    """
    items = [_BULLET.sub("", ln).strip() for ln in text.splitlines()]
    items = [t[:MAX_TAKEAWAY_CHARS].rstrip() for t in items if t]
    items = [t for t in items if t][:MAX_TAKEAWAYS]
    if len(items) < MIN_TAKEAWAYS:
        raise ValueError(f"expected at least {MIN_TAKEAWAYS} takeaways, got {len(items)}")
    return items


class TakeawayGenerator:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 8080,
        *,
        timeout_ms: float = TAKEAWAYS_TIMEOUT_MS,
        n_predict: int = 400,
    ) -> None:
        self.host = host
        self.port = port
        self.timeout_ms = timeout_ms
        self.n_predict = n_predict
        self.attempts = 0

    async def generate(self, transcript: Sequence[TranscriptTurn]) -> list[str] | None:
        """Return 3 to 5 takeaways, or None after the single retry also failed."""
        prompt = build_takeaways_prompt(transcript)
        for attempt in (1, 2):
            self.attempts += 1
            try:
                async with asyncio.timeout(self.timeout_ms / 1000):
                    text = await self._request(prompt)
                return parse_takeaways(text)
            except TimeoutError:
                log.warning("takeaway request %d timed out", attempt)
            except (HttpError, OSError, ValueError) as exc:
                log.warning("takeaway request %d failed: %s", attempt, exc)
        log.error("takeaways failed after retry; no episodic memories stored")
        return None

    async def _request(self, prompt: str) -> str:
        body = {"prompt": prompt, "stream": False, "n_predict": self.n_predict, "temperature": 0.3}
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
