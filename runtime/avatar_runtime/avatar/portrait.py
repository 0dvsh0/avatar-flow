"""Portrait_Validator (Requirement 19.1-19.9).

Pillow and numpy are imported lazily so importing the module stays cheap. The
face detector is injected (CPU only; no GPU allocation here).
"""

from __future__ import annotations

import hashlib
import io
import math
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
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


def validate_portrait(data: bytes, detector: FaceDetector, output_size: int) -> ValidatedPortrait:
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

    def upload(self, data: bytes, detector: FaceDetector, output_size: int) -> str:
        """Validate then store; returns the SHA-256 of `data` (19.9)."""
        return self.store(validate_portrait(data, detector, output_size))

    def portrait_for_session(self) -> bytes | None:
        """Cropped portrait bytes, else the configured default (19.13)."""
        with self._lock:
            return self._stored.png_bytes if self._stored is not None else self._default

    def purge(self) -> None:
        with self._lock:
            self._stored = None


class OnnxScrfdFaceDetector:
    """CPU InsightFace SCRFD face detector (``insightface_det.onnx``)."""

    def __init__(self, model_path: Path | str, *, threshold: float = 0.5, nms_threshold: float = 0.4) -> None:
        self._model_path = Path(model_path)
        self._threshold = threshold
        self._nms_threshold = nms_threshold
        self._session: Any = None

    def _load(self) -> Any:
        if self._session is None:
            import onnxruntime as ort  # type: ignore[import-not-found]

            opts = ort.SessionOptions()
            opts.log_severity_level = 3
            self._session = ort.InferenceSession(
                str(self._model_path), sess_options=opts, providers=["CPUExecutionProvider"]
            )
        return self._session

    def __call__(self, rgb: Any) -> list[FaceBox]:
        import numpy as np
        from PIL import Image

        arr = np.asarray(rgb, dtype=np.uint8)
        h, w = arr.shape[:2]
        scale = min(512.0 / max(1, w), 512.0 / max(1, h))
        nw, nh = max(1, int(w * scale)), max(1, int(h * scale))
        resized = np.asarray(Image.fromarray(arr).resize((nw, nh), Image.BILINEAR), dtype=np.float32)
        canvas = np.zeros((512, 512, 3), dtype=np.float32)
        canvas[:nh, :nw, :] = resized
        bgr = (canvas[..., ::-1] - 127.5) / 128.0
        blob = np.transpose(bgr, (2, 0, 1))[None, ...].astype(np.float32)

        sess = self._load()
        in_name = sess.get_inputs()[0].name
        outs = sess.run(None, {in_name: blob})
        boxes, scores = [], []
        for idx, stride in enumerate((8, 16, 32)):
            sc = outs[idx].reshape(-1)
            bx = outs[idx + 3] * stride
            fw = 512 // stride
            ys, xs = np.mgrid[:fw, :fw]
            centers = np.repeat(np.stack([xs, ys], axis=-1).reshape(-1, 2) * stride, 2, axis=0)
            keep = np.where(sc >= self._threshold)[0]
            if keep.size == 0:
                continue
            c, b = centers[keep], bx[keep]
            boxes.append(
                np.stack(
                    [(c[:, 0] - b[:, 0]) / scale, (c[:, 1] - b[:, 1]) / scale, (c[:, 0] + b[:, 2]) / scale, (c[:, 1] + b[:, 3]) / scale],
                    axis=1,
                )
            )
            scores.append(sc[keep])
        if not boxes:
            return []
        b_all = np.concatenate(boxes, axis=0)
        s_all = np.concatenate(scores, axis=0)
        order = s_all.argsort()[::-1]
        out: list[FaceBox] = []
        while order.size > 0:
            i = order[0]
            x1, y1, x2, y2 = b_all[i]
            out.append(FaceBox(float(x1), float(y1), float(x2 - x1), float(y2 - y1)))
            xx1 = np.maximum(x1, b_all[order[1:], 0])
            yy1 = np.maximum(y1, b_all[order[1:], 1])
            xx2 = np.minimum(x2, b_all[order[1:], 2])
            yy2 = np.minimum(y2, b_all[order[1:], 3])
            inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
            area_i = max(0.0, float(x2 - x1)) * max(0.0, float(y2 - y1))
            area_o = np.maximum(0.0, b_all[order[1:], 2] - b_all[order[1:], 0]) * np.maximum(
                0.0, b_all[order[1:], 3] - b_all[order[1:], 1]
            )
            iou = inter / np.maximum(area_i + area_o - inter, 1e-6)
            order = order[1:][iou <= self._nms_threshold]
        return out
