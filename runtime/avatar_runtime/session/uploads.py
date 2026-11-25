"""Stored uploads: validated portraits, Voice_References and the rejection record (Req 19, 20, 18.2).

A rejected upload stores nothing. Its SHA-256 is remembered only so a later
create-session request that references it can name the rejection code (Req 18.2).
"""
from __future__ import annotations

import shutil
import threading
from pathlib import Path

from ..avatar.portrait import FaceDetector, PortraitError, PortraitStore, validate_portrait
from ..speech.voice import VoiceError, VoiceReference, validate_voice_reference


class UploadRefError(Exception):
    """A create-session request references an upload that is unknown or was rejected."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class UploadStore:
    def __init__(
        self,
        root: Path,
        *,
        face_detector: FaceDetector | None,
        portrait_size: int,
        default_portrait: bytes | None = None,
    ) -> None:
        self.root = Path(root)
        self.face_detector = face_detector
        self.portrait_size = portrait_size
        self._lock = threading.Lock()
        self._portraits: dict[str, bytes] = {}
        self._voices: dict[str, VoiceReference] = {}
        self._rejected: dict[str, str] = {}
        self._latest = PortraitStore(default_portrait)

    # ------------------------------------------------------------------ add

    def add_portrait(self, data: bytes) -> str:
        """Validate, crop and store a portrait. Raises PortraitError and stores nothing on rejection."""
        if self.face_detector is None:
            raise RuntimeError("no face detector configured")
        import hashlib

        sha = hashlib.sha256(data).hexdigest()
        try:
            portrait = validate_portrait(data, self.face_detector, self.portrait_size)
        except PortraitError as exc:
            with self._lock:
                self._rejected[sha] = exc.code
            raise
        with self._lock:
            self._portraits[sha] = portrait.png_bytes
            self._rejected.pop(sha, None)
        self._latest.store(portrait)
        self._write("portrait", sha, portrait.png_bytes)
        return sha

    def add_voice(self, data: bytes) -> str:
        import hashlib

        sha = hashlib.sha256(data).hexdigest()
        try:
            voice = validate_voice_reference(data)
        except VoiceError as exc:
            with self._lock:
                self._rejected[sha] = exc.code
            raise
        with self._lock:
            self._voices[sha] = voice
            self._rejected.pop(sha, None)
        self._write("voice", sha, data)
        return sha

    # ------------------------------------------------------------------ lookup

    def _check(self, sha: str) -> None:
        with self._lock:
            code = self._rejected.get(sha)
        if code is not None:
            raise UploadRefError(code)

    def portrait_for_session(self, sha: str | None) -> bytes | None:
        """Portrait bytes for a Session: the referenced upload, else the latest stored, else the default (19.13)."""
        if sha is None:
            return self._latest.portrait_for_session()
        self._check(sha)
        with self._lock:
            data = self._portraits.get(sha)
        if data is None:
            raise UploadRefError("UPLOAD_NOT_FOUND")
        return data

    def voice_for_session(self, sha: str | None) -> VoiceReference | None:
        """The referenced Voice_Reference, or ``None`` for the built-in default voice (20.9)."""
        if sha is None:
            return None
        self._check(sha)
        with self._lock:
            voice = self._voices.get(sha)
        if voice is None:
            raise UploadRefError("UPLOAD_NOT_FOUND")
        return voice

    # ------------------------------------------------------------------ purge

    def purge(self) -> None:
        """Delete every stored upload (19.14). Returns after the deletions finished."""
        with self._lock:
            self._portraits.clear()
            self._voices.clear()
            self._rejected.clear()
        self._latest.purge()
        shutil.rmtree(self.root, ignore_errors=True)

    def _write(self, kind: str, sha: str, data: bytes) -> None:
        d = self.root / kind
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{sha}.bin").write_bytes(data)
