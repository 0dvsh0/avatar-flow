"""Lane_A real-time turn generation (Requirement 24).

Posts a schema-constrained ``/completion`` request to llama-server, parses the
streamed JSON field by field, forwards ``spoken_text`` characters to the
Clause_Splitter as they arrive and validates the finished envelope against
``golden/envelope.schema.json``.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from jsonschema import Draft7Validator

from ..speech.clause_splitter import MAX_TURN_WORDS, PARALINGUISTIC_TAGS, Clause, ClauseSplitter, split_clauses
from ._http import HttpError, request

FIRST_TOKEN_TIMEOUT_MS = 4000
TOTAL_TIMEOUT_MS = 12000

GOLDEN_DIR = Path(__file__).resolve().parents[3] / "packages" / "avatar-os-core" / "golden"
ENVELOPE_SCHEMA_PATH = GOLDEN_DIR / "envelope.schema.json"


def load_envelope_schema(path: Path | str = ENVELOPE_SCHEMA_PATH) -> dict[str, Any]:
    return json.loads(Path(path).read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# Paralinguistic_Tag normalization (Requirement 8.4 to 8.6)
# ---------------------------------------------------------------------------

_BRACKETED_TAG = re.compile(r"\[[^\[\]]{1,32}\]")
_PARA = frozenset(PARALINGUISTIC_TAGS)


def normalize_spoken_text(s: str) -> str:
    """Non-streaming twin of ``normalizeSpokenText`` in the Core_Package."""
    current = s
    removed_any = False
    while True:
        kept = False
        changed = False

        def repl(m: re.Match[str]) -> str:
            nonlocal kept, changed
            tag = m.group(0)
            if tag in _PARA and not kept:
                kept = True
                return tag
            changed = True
            return ""

        current = _BRACKETED_TAG.sub(repl, current)
        if not changed:
            break
        removed_any = True
    return " ".join(current.split()) if removed_any else current


def count_words(text: str) -> int:
    stripped = _BRACKETED_TAG.sub(lambda m: "" if m.group(0) in _PARA else m.group(0), text)
    return len(stripped.split())


class SpokenTextNormalizer:
    """Streaming Paralinguistic_Tag normalization, invariant to fragmentation.

    A possible tag (``[`` up to ``]``) is held back until it can be decided.
    Non-Paralinguistic tags and every Paralinguistic_Tag after the first are dropped.
    """

    def __init__(self) -> None:
        self._held: str | None = None
        self._kept = False

    def feed(self, text: str) -> str:
        out: list[str] = []
        for ch in text:
            if self._held is None:
                if ch == "[":
                    self._held = "["
                else:
                    out.append(ch)
                continue
            if ch == "[":
                out.append(self._held)  # earlier "[" was plain text
                self._held = "["
            elif ch == "]":
                inner_len = len(self._held) - 1
                if 1 <= inner_len <= 32:
                    tag = self._held + "]"
                    if tag in _PARA and not self._kept:
                        self._kept = True
                        out.append(tag)
                else:
                    out.append(self._held + "]")
                self._held = None
            else:
                self._held += ch
                if len(self._held) - 1 > 32:
                    out.append(self._held)
                    self._held = None
        return "".join(out)

    def finish(self) -> str:
        held, self._held = self._held, None
        return held or ""


# ---------------------------------------------------------------------------
# Field-aware JSON stream parser
# ---------------------------------------------------------------------------


class JsonStreamError(ValueError):
    pass


@dataclass(frozen=True)
class FieldEvent:
    #: "chars": decoded characters of a string field arrived; "done": field complete.
    kind: str
    name: str
    #: For "chars" the new text; for "done" the complete decoded value.
    value: Any


_ESCAPES = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}
_JSON_WS = " \t\n\r"


class JsonStreamParser:
    """Incremental parser for one top-level JSON object.

    String values are reported as decoded character pieces while they arrive;
    every field is reported once complete. Fragmentation of the input never
    changes the concatenated pieces or the completed values.
    """

    def __init__(self) -> None:
        self._state = "start"
        self._key = ""
        self._buf: list[str] = []  # current string (key or value) decoded so far
        self._esc: str | None = None  # None, "\\" or "\\u" plus hex digits
        self._high: str | None = None  # pending high surrogate (value strings only)
        self._raw: list[str] = []
        self._depth = 0
        self._raw_in_str = False
        self._raw_esc = False
        self._is_value_string = False

    @property
    def done(self) -> bool:
        return self._state == "end"

    def feed(self, text: str) -> list[FieldEvent]:
        events: list[FieldEvent] = []
        pending: list[str] = []  # decoded value chars not yet reported

        def flush() -> None:
            if pending:
                events.append(FieldEvent("chars", self._key, "".join(pending)))
                pending.clear()

        for ch in text:
            st = self._state
            if st == "end":
                if ch not in _JSON_WS:
                    raise JsonStreamError("trailing data after object")
            elif st == "start":
                if ch in _JSON_WS:
                    continue
                if ch != "{":
                    raise JsonStreamError("expected '{'")
                self._state = "key_or_end"
            elif st in ("key_or_end", "key"):
                if ch in _JSON_WS:
                    continue
                if ch == "}" and st == "key_or_end":
                    self._state = "end"
                elif ch == '"':
                    self._begin_string(False)
                    self._state = "in_key"
                else:
                    raise JsonStreamError("expected key")
            elif st == "after_key":
                if ch in _JSON_WS:
                    continue
                if ch != ":":
                    raise JsonStreamError("expected ':'")
                self._state = "value"
            elif st == "value":
                if ch in _JSON_WS:
                    continue
                if ch == '"':
                    self._begin_string(True)
                    self._state = "in_value_string"
                else:
                    self._raw = [ch]
                    self._depth = 1 if ch in "{[" else 0
                    self._raw_in_str = ch == '"'
                    self._raw_esc = False
                    self._state = "in_raw"
            elif st in ("in_key", "in_value_string"):
                out = self._string_char(ch)
                if out is None:
                    continue
                if out == "":  # closing quote
                    value = "".join(self._buf)
                    if st == "in_key":
                        self._key = value
                        self._state = "after_key"
                    else:
                        flush()
                        events.append(FieldEvent("done", self._key, value))
                        self._state = "after_value"
                elif st == "in_value_string":
                    pending.append(out)
                else:
                    self._buf.append(out)
            elif st == "in_raw":
                if self._raw_char(ch):
                    events.append(FieldEvent("done", self._key, self._finish_raw()))
                    self._state = "key" if ch == "," else "end"
            elif st == "after_value":
                if ch in _JSON_WS:
                    continue
                if ch == ",":
                    self._state = "key"
                elif ch == "}":
                    self._state = "end"
                else:
                    raise JsonStreamError("expected ',' or '}'")
        flush()
        return events

    # -- strings -----------------------------------------------------------

    def _begin_string(self, is_value: bool) -> None:
        self._buf = []
        self._esc = None
        self._high = None
        self._is_value_string = is_value

    def _string_char(self, ch: str) -> str | None:
        """Consume one char of a string. Returns decoded text, "" at the closing
        quote, or None when nothing is produced yet."""
        decoded: str
        if self._esc is None:
            if ch == '"':
                if self._high is not None:
                    raise JsonStreamError("unpaired surrogate")
                return ""
            if ch == "\\":
                self._esc = "\\"
                return None
            if ch < " ":
                raise JsonStreamError("control character in string")
            decoded = ch
        elif self._esc == "\\":
            if ch == "u":
                self._esc = "\\u"
                return None
            if ch not in _ESCAPES:
                raise JsonStreamError("bad escape")
            self._esc = None
            decoded = _ESCAPES[ch]
        else:
            self._esc += ch
            hexpart = self._esc[2:]
            if not re.fullmatch(r"[0-9a-fA-F]*", hexpart):
                raise JsonStreamError("bad unicode escape")
            if len(hexpart) < 4:
                return None
            self._esc = None
            decoded = chr(int(hexpart, 16))

        # Surrogate pairs arrive as two escapes; join them into one code point.
        if "\ud800" <= decoded <= "\udbff":
            if self._high is not None:
                raise JsonStreamError("unpaired surrogate")
            self._high = decoded
            return None
        if "\udc00" <= decoded <= "\udfff":
            if self._high is None:
                raise JsonStreamError("unpaired surrogate")
            decoded = chr(0x10000 + ((ord(self._high) - 0xD800) << 10) + (ord(decoded) - 0xDC00))
            self._high = None
        elif self._high is not None:
            raise JsonStreamError("unpaired surrogate")
        if self._is_value_string:
            self._buf.append(decoded)
        return decoded

    # -- non-string values -------------------------------------------------

    def _raw_char(self, ch: str) -> bool:
        """Consume one char of a non-string value. True when the value ended
        (``ch`` is the following ',' or '}')."""
        if self._raw_in_str:
            self._raw.append(ch)
            if self._raw_esc:
                self._raw_esc = False
            elif ch == "\\":
                self._raw_esc = True
            elif ch == '"':
                self._raw_in_str = False
            return False
        if ch == '"':
            self._raw_in_str = True
        elif ch in "{[":
            self._depth += 1
        elif ch in "}]":
            if self._depth == 0:
                if ch == "}":
                    return True
                raise JsonStreamError("unexpected ']'")
            self._depth -= 1
        elif ch == "," and self._depth == 0:
            return True
        self._raw.append(ch)
        return False

    def _finish_raw(self) -> Any:
        try:
            return json.loads("".join(self._raw))
        except ValueError as exc:
            raise JsonStreamError(f"invalid value for {self._key!r}") from exc


# ---------------------------------------------------------------------------
# Lane_A request
# ---------------------------------------------------------------------------


@dataclass
class TurnRequest:
    turn_id: str
    prompt: str
    allowed_emotions: tuple[str, ...]
    default_emotion: str
    default_intensity: float
    fallback_line: str = ""


@dataclass
class LaneAResult:
    ok: bool
    clauses: list[Clause] = field(default_factory=list)
    #: The generated envelope JSON text, unmodified.
    envelope_json: str | None = None
    envelope: dict[str, Any] | None = None
    #: ``LLM_TIMEOUT`` or ``LLM_FAILED`` when not ok.
    error_code: str | None = None
    detail: str | None = None
    fallback_spoken: bool = False
    fallback_clauses: list[Clause] = field(default_factory=list)


ClauseCallback = Callable[[Clause], None]
EmotionCallback = Callable[[str, float], None]


class LaneA:
    def __init__(
        self,
        host: str = "127.0.0.1",
        port: int = 8080,
        schema: dict[str, Any] | None = None,
        *,
        first_token_timeout_ms: float = FIRST_TOKEN_TIMEOUT_MS,
        total_timeout_ms: float = TOTAL_TIMEOUT_MS,
        n_predict: int = 512,
        temperature: float = 0.7,
        use_grammar: bool = True,
        json_prefill: str = "",
        top_p: float | None = None,
        top_k: int | None = None,
        prefix_prefill: bool = False,
    ) -> None:
        self.host = host
        self.port = port
        self.schema = schema if schema is not None else load_envelope_schema()
        self._validator = Draft7Validator(self.schema)
        self.first_token_timeout_ms = first_token_timeout_ms
        self.total_timeout_ms = total_timeout_ms
        self.n_predict = n_predict
        self.temperature = temperature
        self.use_grammar = use_grammar
        self.json_prefill = json_prefill
        self.top_p = top_p
        self.top_k = top_k
        #: When True, :meth:`prefill` warms llama-server's cache with the next prompt's prefix.
        self.prefix_prefill = prefix_prefill

    def _format_prompt(self, req: TurnRequest, prefill: str) -> str:
        if not prefill or "<|im_start|>" in req.prompt:
            return req.prompt
        return (
            f"<|im_start|>user\n{req.prompt}<|im_end|>\n"
            f"<|im_start|>assistant\n<think>\n\n</think>\n{prefill}"
        )

    def _format_prefix(self, prefix: str) -> str:
        """The start of the string :meth:`_format_prompt` sends for a prompt beginning with ``prefix``."""
        if self.use_grammar or not self.json_prefill:
            return prefix
        return f"<|im_start|>user\n{prefix}"

    async def prefill(self, prefix: str, timeout_s: float = 8.0) -> int | None:
        """Evaluate ``prefix`` into llama-server's prompt cache without generating (``n_predict`` 0).

        Returns the number of prompt tokens evaluated, or ``None`` when prefilling is disabled or
        failed. A failure only costs the cache hit; the next turn still runs normally.
        """
        if not self.prefix_prefill or not prefix:
            return None
        body: dict[str, Any] = {"prompt": self._format_prefix(prefix), "n_predict": 0, "cache_prompt": True, "stream": False}
        try:
            async with asyncio.timeout(timeout_s):
                resp = await request(self.host, self.port, "POST", "/completion", body)
                try:
                    data = await resp.read()
                finally:
                    resp.close()
            if resp.status != 200:
                return None
            timings = json.loads(data).get("timings") or {}
            n = timings.get("prompt_n")
            return int(n) if isinstance(n, (int, float)) else 0
        except (TimeoutError, HttpError, OSError, ValueError):
            return None

    async def run(
        self,
        req: TurnRequest,
        on_clause: ClauseCallback,
        on_emotion: EmotionCallback | None = None,
        on_first_token: Callable[[], None] | None = None,
    ) -> LaneAResult:
        result = await self._run_once(req, on_clause, on_emotion, on_first_token, self.use_grammar, self.json_prefill)
        if (
            not result.ok
            and not self.use_grammar
            and not result.clauses
            and result.error_code == "LLM_FAILED"
        ):
            # Safe fallback to full GBNF grammar if fast prefill JSON ever failed before speaking.
            return await self._run_once(req, on_clause, on_emotion, on_first_token, True, "")
        return result

    async def _run_once(
        self,
        req: TurnRequest,
        on_clause: ClauseCallback,
        on_emotion: EmotionCallback | None,
        on_first_token: Callable[[], None] | None,
        use_grammar: bool,
        prefill: str,
    ) -> LaneAResult:
        loop = asyncio.get_running_loop()
        start = loop.time()
        first_deadline = start + self.first_token_timeout_ms / 1000
        total_deadline = start + self.total_timeout_ms / 1000

        state = _RunState(req, on_clause, on_emotion, prefill=prefill)
        state.on_first_token = on_first_token
        try:
            async with asyncio.timeout_at(first_deadline) as tm:
                await self._stream(req, state, tm, total_deadline, use_grammar=use_grammar, prefill=prefill)
        except TimeoutError:
            return self._fail(state, "LLM_TIMEOUT", "watchdog expired" + ("" if state.got_token else " before first token"))
        except (HttpError, JsonStreamError, OSError) as exc:
            return self._fail(state, "LLM_FAILED", str(exc))
        finally:
            if state.response is not None:
                state.response.close()
        return self._finish(state, use_grammar=use_grammar)

    async def _stream(
        self,
        req: TurnRequest,
        state: "_RunState",
        tm: asyncio.Timeout,
        total_deadline: float,
        *,
        use_grammar: bool = True,
        prefill: str = "",
    ) -> None:
        body: dict[str, Any] = {
            "prompt": self._format_prompt(req, prefill) if not use_grammar else req.prompt,
            "stream": True,
            "n_predict": self.n_predict,
            "temperature": self.temperature,
            "cache_prompt": True,
        }
        if self.top_p is not None:
            body["top_p"] = self.top_p
        if self.top_k is not None:
            body["top_k"] = self.top_k
        if use_grammar:
            body["json_schema"] = self.schema
        else:
            body["stop"] = ["<|im_end|>"]
        resp = await request(self.host, self.port, "POST", "/completion", body)
        state.response = resp
        if resp.status != 200:
            raise HttpError(f"LLM_Server returned HTTP {resp.status}")
        async for line in resp.iter_lines():
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if not payload:
                continue
            try:
                obj = json.loads(payload)
            except ValueError as exc:
                raise HttpError("malformed stream event") from exc
            if not isinstance(obj, dict):
                raise HttpError("malformed stream event")
            if obj.get("error"):
                raise HttpError("LLM_Server reported an error")
            content = obj.get("content") or ""
            if content:
                if not state.got_token:
                    state.got_token = True
                    tm.reschedule(total_deadline)
                    if state.on_first_token is not None:
                        state.on_first_token()
                state.consume(content)
            if obj.get("stop"):
                state.stopped = True
                return
        # Stream ended without a stop event.
        raise HttpError("stream ended before completion")

    def _fail(self, state: "_RunState", code: str, detail: str) -> LaneAResult:
        result = LaneAResult(ok=False, clauses=list(state.clauses), error_code=code, detail=detail)
        if not state.clauses and state.req.fallback_line.strip():
            fallback = split_clauses(state.req.fallback_line)
            for clause in fallback:
                state.on_clause(clause)
            result.fallback_clauses = fallback
            result.fallback_spoken = bool(fallback)
        return result

    def _finish(self, state: "_RunState", *, use_grammar: bool = True) -> LaneAResult:
        # Flush a spoken_text that never reported completion (invalid output is caught below).
        raw = state.raw
        envelope: dict[str, Any] | None = None
        if not use_grammar:
            try:
                candidate = raw.strip()
                dec = json.JSONDecoder()
                obj, idx = dec.raw_decode(candidate)
                if isinstance(obj, dict):
                    envelope = obj
                    raw = candidate[:idx]
            except ValueError:
                candidate = raw.strip()
                if not candidate.endswith("}"):
                    try:
                        obj = json.loads(candidate + "}")
                        if isinstance(obj, dict):
                            envelope = obj
                            raw = candidate + "}"
                    except ValueError:
                        envelope = None
        if envelope is None:
            try:
                envelope = json.loads(raw)
            except ValueError:
                return self._fail(state, "LLM_FAILED", "output is not valid JSON")
        errors = sorted(self._validator.iter_errors(envelope), key=lambda e: list(e.path))
        if errors:
            return self._fail(state, "LLM_FAILED", f"schema violation: {errors[0].message[:200]}")
        text = normalize_spoken_text(envelope["spoken_text"])
        if count_words(text) > MAX_TURN_WORDS:
            return self._fail(state, "LLM_FAILED", f"spoken_text exceeds {MAX_TURN_WORDS} words")
        if not state.spoken_done:
            return self._fail(state, "LLM_FAILED", "spoken_text did not complete")
        return LaneAResult(ok=True, clauses=list(state.clauses), envelope_json=raw, envelope=envelope)


class _RunState:
    def __init__(
        self,
        req: TurnRequest,
        on_clause: ClauseCallback,
        on_emotion: EmotionCallback | None,
        *,
        prefill: str = "",
    ) -> None:
        self.req = req
        self.on_clause = on_clause
        self.on_emotion = on_emotion
        self.parser = JsonStreamParser()
        self.normalizer = SpokenTextNormalizer()
        self.splitter = ClauseSplitter()
        self.clauses: list[Clause] = []
        self.raw = ""
        self.got_token = False
        self.stopped = False
        self.spoken_done = False
        self.response: Any = None
        self.on_first_token: Callable[[], None] | None = None
        self._emotion: str | None = None
        self._intensity: float | None = None
        self._emotion_sent = False
        if prefill:
            self.consume(prefill)

    def consume(self, content: str) -> None:
        self.raw += content
        for ev in self.parser.feed(content):
            if ev.name == "spoken_text":
                self._on_spoken(ev)
            elif ev.kind == "done" and ev.name == "target_emotion":
                self._emotion = ev.value if isinstance(ev.value, str) else None
                self._maybe_emotion()
            elif ev.kind == "done" and ev.name == "intensity":
                v = ev.value
                self._intensity = float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None
                self._maybe_emotion()

    def _emit(self, clauses: list[Clause]) -> None:
        for clause in clauses:
            self.clauses.append(clause)
            self.on_clause(clause)

    def _on_spoken(self, ev: FieldEvent) -> None:
        if ev.kind == "chars":
            self._emit(self.splitter.feed(self.normalizer.feed(ev.value)))
        elif not self.spoken_done:
            self.spoken_done = True
            self._emit(self.splitter.feed(self.normalizer.finish()))
            self._emit(self.splitter.finish())

    def _maybe_emotion(self) -> None:
        if self._emotion_sent or self.on_emotion is None:
            return
        if self._emotion is None or self._intensity is None:
            return
        self._emotion_sent = True
        if self._emotion in self.req.allowed_emotions:
            self.on_emotion(self._emotion, min(1.0, max(0.0, self._intensity)))
        else:
            self.on_emotion(self.req.default_emotion, self.req.default_intensity)
