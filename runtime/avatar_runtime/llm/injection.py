"""Python twin of the Injection_Screen (Requirement 25.8).

Patterns come from ``packages/avatar-os-core/golden/injection-patterns.json``,
the same file the TypeScript implementation is generated from.
"""

from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

GOLDEN_PATH = (
    Path(__file__).resolve().parents[3] / "packages" / "avatar-os-core" / "golden" / "injection-patterns.json"
)

# Same character set as ECMAScript `\s`.
_WS_RUN = re.compile("[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+")
_TRIM = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def normalize_for_screen(text: str) -> str:
    """NFKC, lower case, strip Cf characters, collapse whitespace runs, trim."""
    s = unicodedata.normalize("NFKC", text).lower()
    s = "".join(c for c in s if unicodedata.category(c) != "Cf")
    return _WS_RUN.sub(" ", s).strip(_TRIM)


@dataclass(frozen=True)
class ScreenResult:
    flagged: bool
    matched: list[str]


class InjectionScreen:
    def __init__(self, patterns: list[tuple[str, re.Pattern[str]]]) -> None:
        self._patterns = patterns

    @classmethod
    def load(cls, path: Path | str = GOLDEN_PATH) -> "InjectionScreen":
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        # re.ASCII keeps `\b` aligned with ECMAScript; whitespace is already collapsed.
        flags = re.ASCII
        if "i" in data.get("flags", ""):
            flags |= re.IGNORECASE
        return cls([(p["id"], re.compile(p["source"], flags)) for p in data["patterns"]])

    @property
    def pattern_ids(self) -> list[str]:
        return [pid for pid, _ in self._patterns]

    def screen(self, text: str) -> ScreenResult:
        normalized = normalize_for_screen(text)
        matched = [pid for pid, rx in self._patterns if rx.search(normalized)]
        return ScreenResult(bool(matched), matched)


_default: InjectionScreen | None = None


def screen_injection(text: str) -> ScreenResult:
    global _default
    if _default is None:
        _default = InjectionScreen.load()
    return _default.screen(text)
