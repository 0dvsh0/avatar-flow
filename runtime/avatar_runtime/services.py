"""Process-wide services, loaded once at startup (Req 18.9) and shared by every Session.

``build_default_services`` wires the production engines. Each engine is created
lazily from the Model_Manifest, so a missing weight file or Python package marks
only that component *not ready* (reported by /health, answered with 503 NOT_READY
on create-session) instead of crashing the process. Tests pass fakes directly.
"""
from __future__ import annotations

import asyncio
import importlib.util
import os
import re
import shutil
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from .avatar.channel_map import BlenderConfig, blender_config_from_json
from .avatar.liveportrait_dml import LivePortraitDirectMlBackend, directml_available
from .avatar.portrait import FaceDetector, OnnxScrfdFaceDetector, validate_portrait
from .avatar.worker import AvatarWorker, PortraitPreviewBackend, cuda_available, select_backend
from .config import Settings
from .llm.lane_a import LaneA
from .llm.lane_b import LaneB
from .llm.server import LlamaServerSupervisor
from .memory.embedding import EMBEDDING_DIM, OnnxMiniLmEmbeddingEncoder
from .speech.asr import AsrEngine
from .speech.tts import TtsEngine
from .speech.vad import Vad
from .speech.voice import SpeakerConditionalsCache, VoiceConditioner, validate_voice_reference

COMPONENTS = ("avatar_worker", "tts_engine", "vad", "asr_engine", "llm_server", "embedding_encoder")


@dataclass(frozen=True)
class ComponentStatus:
    ready: bool
    reason: str | None = None


class UnavailableEncoder:
    """Placeholder until an Embedding_Encoder model is provisioned. Episodic calls answer DB_UNAVAILABLE."""

    dim = EMBEDDING_DIM

    def encode(self, texts: list[str]) -> np.ndarray:
        raise RuntimeError("Embedding_Encoder is not provisioned")


@dataclass
class RuntimeServices:
    worker: AvatarWorker
    speaker_cache: SpeakerConditionalsCache
    encoder: Any
    tts: TtsEngine | None = None
    asr: AsrEngine | None = None
    #: Builds a fresh VAD per Session (the VAD is stateful).
    vad_factory: Callable[[], Vad] | None = None
    lane_a: LaneA | None = None
    #: ``factory(on_summary)`` builds the Session's Lane_B.
    lane_b_factory: Callable[[Callable[[str], None]], LaneB] | None = None
    llm: LlamaServerSupervisor | None = None
    face_detector: FaceDetector | None = None
    default_portrait: bytes | None = None
    portrait_size: int = 512
    #: component name -> reason it could not be created.
    unavailable: dict[str, str] = field(default_factory=dict)
    _warm_peer: bool = False
    _warm_engines: bool = False
    _base_dir: Path | None = None
    _engines_ready: bool = True
    _engines_reason: str | None = None
    _llm_task: asyncio.Task[Any] | None = None
    _warm_task: asyncio.Task[Any] | None = None

    def component_status(self) -> dict[str, ComponentStatus]:
        def present(name: str, obj: Any) -> ComponentStatus:
            if obj is None:
                return ComponentStatus(False, self.unavailable.get(name, "not configured"))
            return ComponentStatus(True)

        def warmable(name: str, obj: Any) -> ComponentStatus:
            if obj is None:
                return ComponentStatus(False, self.unavailable.get(name, "not configured"))
            if not self._engines_ready:
                return ComponentStatus(False, self._engines_reason or "warming up")
            return ComponentStatus(True)

        if self.llm is not None:
            s = self.llm.status()
            llm = ComponentStatus(s.ready, s.reason)
        else:
            llm = present("llm_server", self.lane_a)
        return {
            "avatar_worker": ComponentStatus(not self.worker.dead, "unrecoverable failure" if self.worker.dead else None),
            "tts_engine": warmable("tts_engine", self.tts),
            "vad": present("vad", self.vad_factory),
            "asr_engine": warmable("asr_engine", self.asr),
            "llm_server": llm,
            "embedding_encoder": (
                ComponentStatus(False, self.unavailable.get("embedding_encoder", "not provisioned"))
                if isinstance(self.encoder, UnavailableEncoder)
                else ComponentStatus(True)
            ),
        }

    # -- lifecycle ----------------------------------------------------------

    async def start(self) -> None:
        """Start llama-server and pre-warm heavy imports/models in the background."""
        loop = asyncio.get_running_loop()
        if self.llm is not None and self._llm_task is None:
            self._llm_task = loop.create_task(self.llm.start())
        if (self._warm_peer or self._warm_engines) and self._warm_task is None:
            self._warm_task = loop.create_task(self._run_warmup())

    async def _run_warmup(self) -> None:
        try:
            if self._warm_peer:
                await asyncio.to_thread(_warm_peer_imports)
            if self._warm_engines:
                await asyncio.to_thread(
                    _warm_speech_engines,
                    self.tts,
                    self.asr,
                    self.speaker_cache,
                    self._base_dir,
                    self.worker,
                    self.default_portrait,
                    self.face_detector,
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self._engines_reason = f"warmup failed: {type(exc).__name__}: {exc}"
            return
        if self._llm_task is not None and self.lane_a is not None:
            try:
                await self._llm_task
                from .llm.http_client import request as llm_request

                resp = await llm_request(
                    self.lane_a.host,
                    self.lane_a.port,
                    "POST",
                    "/completion",
                    {
                        "prompt": '<|im_start|>user\nReady.<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n{"spoken_text":"',
                        "stream": False,
                        "n_predict": 8,
                        "temperature": 0.1,
                    },
                )
                resp.close()
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
        self._engines_reason = None
        self._engines_ready = True

    async def stop(self) -> None:
        for attr in ("_warm_task", "_llm_task"):
            task = getattr(self, attr)
            setattr(self, attr, None)
            if task is not None and not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        if self.llm is not None:
            await self.llm.astop()
        self.worker.stop()


def _require_module(name: str) -> None:
    if importlib.util.find_spec(name) is None:
        raise ModuleNotFoundError(f"python package {name!r} is not installed")


def _warm_peer_imports() -> None:
    try:
        import av  # noqa: F401
        import aiortc  # noqa: F401
    except ImportError:
        pass


def _warm_speech_engines(
    tts: TtsEngine | None,
    asr: AsrEngine | None,
    speaker_cache: SpeakerConditionalsCache,
    base_dir: Path | None,
    worker: AvatarWorker | None = None,
    default_portrait: bytes | None = None,
    face_detector: FaceDetector | None = None,
) -> None:
    """Pre-load local TTS/ASR weights, GPU LivePortrait shaders, and bundled preset caches."""
    load_tts = getattr(tts, "_load", None)
    if callable(load_tts):
        load_tts()
    if tts is not None:
        warm_conds: Any = None
        has_warm_conds = False
        if base_dir is not None:
            conditioner = VoiceConditioner(tts, speaker_cache)
            presets_dir = base_dir.parent / "apps" / "custom-interviewer" / "src" / "content" / "presets"
            if presets_dir.is_dir():
                for wav in sorted(presets_dir.glob("*/voice.wav")):
                    try:
                        conds = conditioner.prepare(validate_voice_reference(wav.read_bytes()))
                        if not has_warm_conds:
                            warm_conds = conds
                            has_warm_conds = True
                    except Exception:
                        pass
        try:
            tts.synthesize("Hi.", warm_conds if has_warm_conds else None)
            tts.synthesize("How did you scale your Python workers?", warm_conds if has_warm_conds else None)
            tts.synthesize("Welcome, please walk me through your architecture.", warm_conds if has_warm_conds else None)
        except Exception:
            pass
    load_asr = getattr(asr, "_load", None)
    if callable(load_asr):
        load_asr()
    if asr is not None:
        try:
            import numpy as np

            asr.transcribe(np.zeros(16_000, dtype=np.float32))
        except Exception:
            pass
    if worker is not None:
        warmup_be = getattr(worker._backend, "warmup", None)
        if callable(warmup_be):
            try:
                warmup_be()
            except Exception:
                pass
        if default_portrait is not None:
            try:
                worker.conditioning_cache.get_or_prepare(default_portrait)
            except Exception:
                pass
        if base_dir is not None:
            presets_dir = base_dir.parent / "apps" / "custom-interviewer" / "src" / "content" / "presets"
            if presets_dir.is_dir():
                for png in sorted(presets_dir.glob("*/portrait.png")):
                    try:
                        raw = png.read_bytes()
                        cropped = (
                            validate_portrait(raw, face_detector, worker.frame_shape[0]).png_bytes
                            if face_detector is not None
                            else raw
                        )
                        worker.conditioning_cache.get_or_prepare(cropped)
                    except Exception:
                        pass


def _resolve_llama_binary(configured: str) -> str:
    """Resolve ``llama-server`` on PATH or common WinGet installation locations."""
    found = shutil.which(configured)
    if found:
        return found
    if os.name == "nt" and configured in ("llama-server", "llama-server.exe"):
        local = os.environ.get("LOCALAPPDATA")
        if local:
            link = Path(local) / "Microsoft" / "WinGet" / "Links" / "llama-server.exe"
            if link.is_file():
                return str(link)
            pkg_root = Path(local) / "Microsoft" / "WinGet" / "Packages"
            if pkg_root.is_dir():
                for match in sorted(pkg_root.glob("ggml.llamacpp*/llama-server.exe")):
                    if match.is_file():
                        return str(match)
    return configured


def _detect_vulkan_device(binary: str) -> str | None:
    """Return the first Vulkan device ID (e.g. ``Vulkan0``) reported by llama-server, or ``None``."""
    try:
        res = subprocess.run([binary, "--list-devices"], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    for line in f"{res.stdout}\n{res.stderr}".splitlines():
        m = re.match(r"^\s*(Vulkan\d+)\s*:", line)
        if m:
            return m.group(1)
    return None


def _load_default_portrait(
    base_dir: Path, face_detector: FaceDetector | None, portrait_size: int
) -> bytes | None:
    candidate = base_dir.parent / "apps" / "custom-interviewer" / "src" / "content" / "presets" / "professional-panel" / "portrait.png"
    if not candidate.is_file():
        return None
    raw = candidate.read_bytes()
    if face_detector is None:
        return raw
    try:
        return validate_portrait(raw, face_detector, portrait_size).png_bytes
    except Exception:
        return None


def build_default_services(settings: Settings, channel_map: dict[str, Any], preset_table: dict[str, Any]) -> RuntimeServices:
    from .speech.asr import WhisperCppAsrEngine
    from .speech.tts import ChatterboxNanoTtsEngine, FastVitsTtsEngine
    from .speech.vad import SileroVadModel
    from .speech.manifest import resolve_model_path

    manifest = settings.resolve(settings.paths.model_manifest)
    unavailable: dict[str, str] = {}

    def attempt(name: str, build: Callable[[], Any]) -> Any:
        try:
            return build()
        except Exception as exc:  # any failure only marks this component not ready
            unavailable[name] = f"{type(exc).__name__}: {exc}"
            return None

    def make_tts() -> Any:
        try:
            vits_path = resolve_model_path(manifest, settings.base_dir, "fast-vits-tts")
            vits_cfg = resolve_model_path(manifest, settings.base_dir, "fast-vits-tts-config")
            lex_path = resolve_model_path(manifest, settings.base_dir, "cmudict-ipa-lexicon")
            if vits_path.is_file() and vits_cfg.is_file() and lex_path.is_file():
                _require_module("onnxruntime")
                threads = min(4, max(2, (os.cpu_count() or 8) // 2))
                return FastVitsTtsEngine(
                    vits_path,
                    vits_cfg,
                    lex_path,
                    device=settings.devices.tts,
                    n_threads=threads,
                    length_scale=0.78,
                )
        except KeyError:
            pass
        _require_module("chatterbox")
        return ChatterboxNanoTtsEngine.from_manifest(manifest, settings.base_dir, device=settings.devices.tts)

    def make_asr() -> Any:
        _require_module("pywhispercpp")
        threads = min(6, max(4, (os.cpu_count() or 8) - 2))
        return WhisperCppAsrEngine.from_manifest(
            manifest, settings.base_dir, device=settings.devices.asr, n_threads=threads
        )

    def make_vad() -> Callable[[], Vad]:
        _require_module("torch")
        vad_path = resolve_model_path(manifest, settings.base_dir, "silero-vad")
        silence = settings.speech.end_of_turn_silence_ms
        return lambda: Vad(SileroVadModel(vad_path, device=settings.devices.vad), silence)

    cfg: BlenderConfig = blender_config_from_json(channel_map, preset_table, settings.blender.transition_ms)
    use_cuda = settings.devices.avatar_worker == "cuda" and cuda_available()
    lp_dir = settings.base_dir / "models" / "liveportrait"
    if use_cuda:
        backend: Any = select_backend(True)
    elif directml_available() and (lp_dir / "warp_network.onnx").is_file() and (lp_dir / "decoder.onnx").is_file():
        backend = LivePortraitDirectMlBackend(lp_dir, 512)
    else:
        backend = PortraitPreviewBackend(512)
    worker = AvatarWorker(backend, cfg)

    def make_llm() -> LlamaServerSupervisor:
        model = resolve_model_path(manifest, settings.base_dir, settings.llm.model)
        binary = _resolve_llama_binary(settings.llm.binary)
        threads = min(6, max(4, (os.cpu_count() or 8) - 2))
        vulkan_dev = None if use_cuda else _detect_vulkan_device(binary)
        return LlamaServerSupervisor(
            binary,
            model,
            host=settings.llm.host,
            port=settings.llm.port,
            ctx_size=min(settings.llm.ctx_size, 1536),
            threads=threads,
            n_gpu_layers=99 if vulkan_dev else 0,
            gpu_device=vulkan_dev,
            extra_args=["--reasoning-budget", "0", "-np", "1", "-fa", "on", "-b", "512", "-ub", "512"],
        )

    def make_encoder() -> Any:
        _require_module("onnxruntime")
        _require_module("transformers")
        model_path = resolve_model_path(manifest, settings.base_dir, "embedding-all-minilm-l6-v2")
        tok_dir = model_path.parent
        if not model_path.is_file() or not (tok_dir / "tokenizer.json").is_file():
            raise FileNotFoundError(f"missing embedding weight or tokenizer in {tok_dir}")
        return OnnxMiniLmEmbeddingEncoder(model_path, tok_dir, device=settings.devices.embedding_encoder)

    def make_face_detector() -> FaceDetector | None:
        try:
            _require_module("onnxruntime")
            det_path = resolve_model_path(manifest, settings.base_dir, "insightface-det")
            return OnnxScrfdFaceDetector(det_path) if det_path.is_file() else None
        except Exception:
            return None

    encoder = attempt("embedding_encoder", make_encoder) or UnavailableEncoder()
    llm = attempt("llm_server", make_llm)
    lane_a = attempt(
        "llm_server",
        lambda: LaneA(
            settings.llm.host,
            settings.llm.port,
            n_predict=72,
            temperature=0.35,
            total_timeout_ms=10000,
            use_grammar=False,
            json_prefill='{"spoken_text":"',
        ),
    )
    llm_host, llm_port = settings.llm.host, settings.llm.port
    face_detector = make_face_detector()
    default_portrait = _load_default_portrait(settings.base_dir, face_detector, 512)
    return RuntimeServices(
        worker=worker,
        speaker_cache=SpeakerConditionalsCache(),
        encoder=encoder,
        tts=attempt("tts_engine", make_tts),
        asr=attempt("asr_engine", make_asr),
        vad_factory=attempt("vad", make_vad),
        lane_a=lane_a if llm is not None else None,
        lane_b_factory=lambda on_summary: LaneB(llm_host, llm_port, on_summary=lambda s: on_summary(s)),
        llm=llm,
        face_detector=face_detector,
        default_portrait=default_portrait,
        unavailable=unavailable,
        _warm_peer=True,
        _warm_engines=True,
        _base_dir=settings.base_dir,
        _engines_ready=False,
        _engines_reason="warming up",
    )
