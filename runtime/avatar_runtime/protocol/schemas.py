"""Channel_Message JSON Schema validation (Req 9.3, 9.14).

The schema is exported from the TypeScript `channelJsonSchema` into
`packages/avatar-os-core/golden/channel.schema.json` and is the single source of truth.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from jsonschema import Draft7Validator, ValidationError, validators

CHANNEL_TYPES = (
    "perception_event",
    "turn_request",
    "turn_envelope",
    "playback_event",
    "fsm_snapshot",
    "workspace_command",
    "workspace_ack",
    "vocal_telemetry",
    "metrics",
    "error",
)

# 9.10: maximum size of one serialized message in UTF-8 bytes.
MAX_CHANNEL_MESSAGE_BYTES = 65_536

# runtime/avatar_runtime/protocol/schemas.py -> repo root is parents[3]
DEFAULT_SCHEMA_PATH = (
    Path(__file__).resolve().parents[3] / "packages" / "avatar-os-core" / "golden" / "channel.schema.json"
)


def _utf16_len(s: str) -> int:
    return len(s) + sum(1 for ch in s if ord(ch) > 0xFFFF)


def _min_length(validator: Any, limit: int, instance: Any, schema: Any):
    # Zod counts UTF-16 code units, jsonschema counts code points; follow Zod for parity (9.17).
    if validator.is_type(instance, "string") and _utf16_len(instance) < limit:
        yield ValidationError(f"{instance[:40]!r} is too short")


def _max_length(validator: Any, limit: int, instance: Any, schema: Any):
    if validator.is_type(instance, "string") and _utf16_len(instance) > limit:
        yield ValidationError(f"{instance[:40]!r} is too long")


_ChannelValidator = validators.extend(Draft7Validator, {"minLength": _min_length, "maxLength": _max_length})


@lru_cache(maxsize=4)
def load_channel_validator(path: Path | None = None) -> Draft7Validator:
    schema_path = path or DEFAULT_SCHEMA_PATH
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    Draft7Validator.check_schema(schema)
    return _ChannelValidator(schema)


def format_path(path: Any) -> str:
    parts = list(path)
    if not parts:
        return "(root)"
    out = ""
    for p in parts:
        out += f"[{p}]" if isinstance(p, int) else (f".{p}" if out else str(p))
    return out


def cross_field_error(message: Any) -> str | None:
    """Cross-field rules the Zod schema enforces with `superRefine` but JSON Schema cannot express.

    Applies to `workspace_command` payloads only; call after the JSON Schema check passed.
    """
    if not isinstance(message, dict) or message.get("type") != "workspace_command":
        return None
    cmd = message.get("payload")
    kind = cmd.get("type")
    if kind == "HIGHLIGHT_BBOX":
        x0, y0, x1, y1 = cmd["bbox"]
        if not x0 < x1:
            return "payload.bbox[2]: x0 must be less than x1"
        if not y0 < y1:
            return "payload.bbox[3]: y0 must be less than y1"
    elif kind == "TICK_TIMER":
        if cmd["remaining_ms"] > cmd["total_ms"]:
            return "payload.remaining_ms: remaining_ms must not exceed total_ms"
    elif kind == "MUTATE_CODE":
        for i, e in enumerate(cmd["edits"]):
            if e["start_line"] > e["end_line"] or (
                e["start_line"] == e["end_line"] and e["start_column"] > e["end_column"]
            ):
                return f"payload.edits[{i}].end_line: start position must be at or before end position"
    return None


def first_error(message: Any, validator: Draft7Validator | None = None) -> str | None:
    """Return a short description of the first violation (schema, then cross-field), or None if valid."""
    v = validator or load_channel_validator()
    err = next(iter(sorted(v.iter_errors(message), key=lambda e: list(map(str, e.path)))), None)
    if err is None:
        return cross_field_error(message)
    return f"{format_path(err.path)}: {err.message[:200]}"
