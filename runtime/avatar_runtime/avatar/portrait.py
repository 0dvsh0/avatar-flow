"""Portrait_Validator (Requirement 19.1-19.9).

The validated portrait is the reference image the client's GLSL face samples
(app1-interrogator Req 1); the Runtime never renders it. Pillow and numpy are
imported lazily. A face detector may be injected (CPU only); without one the
portrait is centre-cropped with the head-and-shoulders bias of 19.8.
"""

from __future__ import annotations

import hashlib
import io
import math
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

MAX_PORTRAIT_BYTES = 10_485_760
MIN_SIDE_PX = 512
HEAD_TO_FRAME = 3.0  # crop side as a multiple of the larger face box side
FACE_CENTER_Y = 0.4  # face center at 40% of the crop height

UNSUPPORTED_IMAGE = "UNSUPPORTED_IMAGE"
IMAGE_TOO_LARGE = "IMAGE_TOO_LARGE"
IMAGE_TOO_SMALL = "IMAGE_TOO_SMALL"
NO_FACE = "NO_FACE"
MULTIPLE_FACES = "MULTIPLE_FACES"


@dataclass(frozen=True)
class FaceBox:
    """Pixel bounding box of a detected face in the decoded image."""

    x: float
    y: float
    w: float
    h: float


# detector(rgb uint8 ndarray HxWx3) -> face boxes
FaceDetector = Callable[[Any], Sequence[FaceBox]]


class PortraitError(Exception):
    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code


@dataclass(frozen=True)
class ValidatedPortrait:
    sha256: str  # of the uploaded bytes (19.9)
    png_bytes: bytes  # cropped portrait, output_size x output_size
    size: int
    face_box: FaceBox  # face box in the original image


def sniff_format(data: bytes) -> str | None:
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def crop_window(face: FaceBox, out_size: int) -> tuple[float, float, float]:
    """Return (x0, y0, side) of the head-and-shoulders window in image coordinates.

    The window may extend past the image; the caller pads with edge pixels so
    the face center stays horizontally centered (19.8).
    """
    side = max(HEAD_TO_FRAME * max(face.w, face.h), 1.0)
    cx = face.x + face.w / 2
    cy = face.y + face.h / 2
    return cx - side / 2, cy - FACE_CENTER_Y * side, side


def validate_portrait(data: bytes, detector: FaceDetector | None, output_size: int) -> ValidatedPortrait:
    """Validate and crop an uploaded portrait. Pure: stores nothing."""
    if len(data) > MAX_PORTRAIT_BYTES:  # 19.3, before decoding
        raise PortraitError(IMAGE_TOO_LARGE)
    if sniff_format(data) is None:  # 19.2
        raise PortraitError(UNSUPPORTED_IMAGE, "unrecognized signature")

    import numpy as np
    from PIL import Image, ImageOps

    try:
        img = Image.open(io.BytesIO(data))
        img.load()
        img = ImageOps.exif_transpose(img).convert("RGB")
    except Exception as exc:
        raise PortraitError(UNSUPPORTED_IMAGE, "cannot decode") from exc

    width, height = img.size
    if min(width, height) < MIN_SIDE_PX:  # 19.4
        raise PortraitError(IMAGE_TOO_SMALL)

    rgb = np.asarray(img)
    if detector is None:
        side = float(min(width, height))
        faces = [FaceBox((width - side / 3) / 2, max(0.0, height * 0.4 - side / 6), side / 3, side / 3)]
    else:
        faces = list(detector(rgb))
    if len(faces) == 0:  # 19.5
        raise PortraitError(NO_FACE)
    if len(faces) >= 2:  # 19.6
        raise PortraitError(MULTIPLE_FACES)
    face = faces[0]
    if not all(math.isfinite(v) for v in (face.x, face.y, face.w, face.h)) or face.w <= 0 or face.h <= 0:
        raise PortraitError(NO_FACE, "invalid face box")

    x0, y0, side = crop_window(face, output_size)
    left, top = math.floor(x0), math.floor(y0)
    right, bottom = math.ceil(x0 + side), math.ceil(y0 + side)
    pad_l, pad_t = max(0, -left), max(0, -top)
    pad_r, pad_b = max(0, right - width), max(0, bottom - height)
    if pad_l or pad_t or pad_r or pad_b:
        rgb = np.pad(rgb, ((pad_t, pad_b), (pad_l, pad_r), (0, 0)), mode="edge")
    left, top, right, bottom = left + pad_l, top + pad_t, right + pad_l, bottom + pad_t
    crop = Image.fromarray(np.ascontiguousarray(rgb[top:bottom, left:right]))
    crop = crop.resize((output_size, output_size), Image.LANCZOS)

    buf = io.BytesIO()
    crop.save(buf, format="PNG")
    return ValidatedPortrait(
        sha256=hashlib.sha256(data).hexdigest(),
        png_bytes=buf.getvalue(),
        size=output_size,
        face_box=face,
    )


class PortraitStore:
    """Holds the portrait for the next Session. Rejected uploads never touch it (19.2-19.6)."""

    def __init__(self, default_portrait: bytes | None = None) -> None:
        self._lock = threading.Lock()
        self._stored: ValidatedPortrait | None = None
        self._default = default_portrait

    def store(self, portrait: ValidatedPortrait) -> str:
        with self._lock:
            self._stored = portrait
        return portrait.sha256

    def upload(self, data: bytes, detector: FaceDetector | None, output_size: int) -> str:
        """Validate then store; returns the SHA-256 of `data` (19.9)."""
        return self.store(validate_portrait(data, detector, output_size))

    def portrait_for_session(self) -> bytes | None:
        """Cropped portrait bytes, else the configured default (19.13)."""
        with self._lock:
            return self._stored.png_bytes if self._stored is not None else self._default

    def purge(self) -> None:
        with self._lock:
            self._stored = None


