"""TTS_Engine interface, fake and Chatterbox-Nano wrapper (Req 20).

The engine runs on the CPU. Speaker_Conditionals are computed by
:meth:`TtsEngine.compute_conditionals` (see ``voice.VoiceConditioner`` for the
once-per-clip cache) and passed to every :meth:`TtsEngine.synthesize` call, so
the Voice_Reference is never re-encoded per Clause (Req 20.8).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from .manifest import require_cpu

TTS_SAMPLE_RATE = 24_000


@dataclass(frozen=True)
class SynthesizedAudio:
    samples: np.ndarray  # float32 mono at ``sample_rate``
    sample_rate: int = TTS_SAMPLE_RATE
    #: True when the PerTh watermark is embedded (Req 20.12).
    watermarked: bool = True

    @property
    def duration_s(self) -> float:
        return self.samples.size / self.sample_rate


class TtsEngine(Protocol):
    def compute_conditionals(self, clip: bytes) -> Any:
        """Encode a Voice_Reference clip. May raise on failure."""
        ...

    def synthesize(self, text: str, conditionals: Any | None) -> SynthesizedAudio:
        """Synthesize one Clause. ``None`` selects the built-in default voice."""
        ...


class FakeTtsEngine:
    """Deterministic fake: a tone whose length scales with the Word count."""

    def __init__(self, seconds_per_word: float = 0.3, fail_on: set[str] | None = None) -> None:
        self.seconds_per_word = seconds_per_word
        self.fail_on = fail_on or set()
        self.compute_calls = 0
        self.fail_conditioning = False
        self.synth_calls: list[tuple[str, Any]] = []

    def compute_conditionals(self, clip: bytes) -> Any:
        self.compute_calls += 1
        if self.fail_conditioning:
            raise RuntimeError("conditioning failed")
        return ("conditionals", hashlib.sha256(clip).hexdigest())

    def synthesize(self, text: str, conditionals: Any | None) -> SynthesizedAudio:
        self.synth_calls.append((text, conditionals))
        if text in self.fail_on:
            raise RuntimeError("synthesis failed")
        words = max(1, len(text.split()))
        n = int(words * self.seconds_per_word * TTS_SAMPLE_RATE)
        t = np.arange(n, dtype=np.float32) / TTS_SAMPLE_RATE
        return SynthesizedAudio((0.1 * np.sin(2 * np.pi * 220.0 * t)).astype(np.float32))


_GPT2_SMALL_CONFIG: dict[str, Any] = {
    "activation_function": "gelu_new",
    "architectures": ["GPT2LMHeadModel"],
    "attn_pdrop": 0.1,
    "bos_token_id": 50256,
    "embd_pdrop": 0.1,
    "eos_token_id": 50256,
    "initializer_range": 0.02,
    "layer_norm_epsilon": 1e-05,
    "model_type": "gpt2",
    "n_ctx": 8196,
    "n_embd": 768,
    "hidden_size": 768,
    "n_head": 12,
    "n_layer": 12,
    "n_positions": 8196,
    "n_special": 0,
    "predict_special_tokens": True,
    "resid_pdrop": 0.1,
    "summary_activation": None,
    "summary_first_dropout": 0.1,
    "summary_proj_to_labels": True,
    "summary_type": "cls_index",
    "summary_use_proj": True,
    "task_specific_params": {"text-generation": {"do_sample": True, "max_length": 50}},
    "vocab_size": 50276,
}


def _resolve_ckpt_dir(path: Path | str) -> Path:
    p = Path(path)
    return p.parent if p.suffix == ".safetensors" or p.is_file() else p


def _load_nano_via_turbo(ckpt_dir: Path, device: str) -> Any:
    """Load ResembleAI/chatterbox-nano weights even when chatterbox-tts lacks tts_nano.py."""
    import torch
    from safetensors.torch import load_file
    from transformers import AutoTokenizer
    from chatterbox.models.s3gen import S3Gen
    from chatterbox.models.t3 import T3
    from chatterbox.models.t3.llama_configs import LLAMA_CONFIGS
    from chatterbox.models.t3.modules.t3_config import T3Config
    from chatterbox.models.voice_encoder import VoiceEncoder
    from chatterbox.tts_turbo import ChatterboxTurboTTS, Conditionals

    LLAMA_CONFIGS.setdefault("GPT2_small", _GPT2_SMALL_CONFIG)
    map_location = torch.device("cpu") if device in ("cpu", "mps") else None

    ve = VoiceEncoder()
    ve.load_state_dict(load_file(ckpt_dir / "ve.safetensors"))
    ve.to(device).eval()

    hp = T3Config(text_tokens_dict_size=50276)
    hp.llama_config_name = "GPT2_small"
    hp.speech_tokens_dict_size = 6563
    hp.input_pos_emb = None
    hp.speech_cond_prompt_len = 375
    hp.use_perceiver_resampler = False
    hp.emotion_adv = False

    t3 = T3(hp)
    t3_state = load_file(ckpt_dir / "t3_nano_v1.safetensors")
    if "model" in t3_state:
        t3_state = t3_state["model"][0]
    t3.load_state_dict(t3_state)
    del t3.tfmr.wte
    t3.to(device).eval()

    s3gen = S3Gen(meanflow=True)
    s3gen.load_state_dict(load_file(ckpt_dir / "s3gen_meanflow.safetensors"), strict=True)
    s3gen.to(device).eval()

    tokenizer = AutoTokenizer.from_pretrained(str(ckpt_dir), local_files_only=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    conds = None
    builtin_voice = ckpt_dir / "conds.pt"
    if builtin_voice.exists():
        conds = Conditionals.load(builtin_voice, map_location=map_location).to(device)

    return ChatterboxTurboTTS(t3, s3gen, ve, tokenizer, device, conds=conds)


def _ensure_pkg_resources() -> None:
    """Provide ``pkg_resources.resource_filename`` when ``setuptools>=82`` omits it."""
    import importlib.resources
    import sys
    import types

    try:
        import pkg_resources  # noqa: F401
    except ImportError:
        mod = types.ModuleType("pkg_resources")
        mod.resource_filename = lambda pkg, res: str(importlib.resources.files(pkg).joinpath(res))  # type: ignore[attr-defined]
        sys.modules["pkg_resources"] = mod
        if "perth" in sys.modules and getattr(sys.modules["perth"], "PerthImplicitWatermarker", None) is None:
            for name in [k for k in sys.modules if k == "perth" or k.startswith("perth.")]:
                del sys.modules[name]


class ChatterboxNanoTtsEngine:
    """Chatterbox-Nano on the CPU, loaded lazily from the Model_Manifest.

    Chatterbox embeds the PerTh watermark in every generated waveform, so
    ``watermarked`` is always True and the watermark is never disabled here.
    """

    def __init__(self, model_dir: Path | str, device: str = "cpu") -> None:
        require_cpu(device, "TTS_Engine")
        self._model_dir = str(_resolve_ckpt_dir(model_dir))
        self._model = None
        self._default_conds: Any = None

    @classmethod
    def from_manifest(
        cls, manifest_path: Path | str, base_dir: Path | str, name: str = "chatterbox-nano", **kw
    ) -> "ChatterboxNanoTtsEngine":
        from .manifest import resolve_model_path

        return cls(resolve_model_path(manifest_path, base_dir, name), **kw)

    def _load(self):
        if self._model is None:
            import torch

            torch.set_num_threads(max(4, min(8, os.cpu_count() or 8)))
            _ensure_pkg_resources()
            try:
                from chatterbox.tts_nano import ChatterboxNanoTTS  # type: ignore[import-not-found]

                self._model = ChatterboxNanoTTS.from_local(self._model_dir, device="cpu")
            except ImportError:
                self._model = _load_nano_via_turbo(Path(self._model_dir), device="cpu")
            self._default_conds = getattr(self._model, "conds", None)
        return self._model

    def compute_conditionals(self, clip: bytes) -> Any:
        model = self._load()
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "voice.wav"
            path.write_bytes(clip)
            model.prepare_conditionals(str(path))
        return model.conds

    def synthesize(self, text: str, conditionals: Any | None) -> SynthesizedAudio:
        model = self._load()
        # None selects the built-in default voice (Req 20.9).
        model.conds = conditionals if conditionals is not None else self._default_conds
        wav = model.generate(text)
        samples = np.asarray(wav.detach().cpu().numpy() if hasattr(wav, "detach") else wav, dtype=np.float32)
        return SynthesizedAudio(samples.reshape(-1), int(getattr(model, "sr", TTS_SAMPLE_RATE)), True)


_ONES = (
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
)
_TENS = ("", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")

_OOV_RULES: tuple[tuple[str, str], ...] = (
    ("tion", "ʃən"),
    ("sion", "ʒən"),
    ("tch", "tʃ"),
    ("ch", "tʃ"),
    ("sh", "ʃ"),
    ("th", "θ"),
    ("ph", "f"),
    ("qu", "kw"),
    ("ng", "ŋ"),
    ("ck", "k"),
    ("ee", "iː"),
    ("ea", "iː"),
    ("oo", "uː"),
    ("ai", "eɪ"),
    ("ay", "eɪ"),
    ("oa", "oʊ"),
    ("ou", "aʊ"),
    ("ow", "aʊ"),
    ("er", "ɚ"),
    ("or", "ɔːɹ"),
    ("ar", "ɑːɹ"),
    ("a", "æ"),
    ("c", "k"),
    ("e", "ɛ"),
    ("g", "ɡ"),
    ("i", "ɪ"),
    ("j", "dʒ"),
    ("o", "ɑː"),
    ("q", "k"),
    ("r", "ɹ"),
    ("u", "ʌ"),
    ("x", "ks"),
    ("y", "j"),
)


def _digits_to_words(tok: str) -> str:
    n = int(tok)
    if 0 <= n < 20:
        return _ONES[n]
    if n < 100:
        t, o = divmod(n, 10)
        return _TENS[t] if o == 0 else f"{_TENS[t]} {_ONES[o]}"
    if n < 1000:
        h, r = divmod(n, 100)
        return f"{_ONES[h]} hundred" if r == 0 else f"{_ONES[h]} hundred {_digits_to_words(str(r))}"
    if n < 10000:
        k, r = divmod(n, 1000)
        return f"{_ONES[k]} thousand" if r == 0 else f"{_ONES[k]} thousand {_digits_to_words(str(r))}"
    return " ".join(_ONES[int(d)] for d in tok)


def _oov_english_to_ipa(word: str) -> str:
    out: list[str] = []
    i = 0
    n = len(word)
    while i < n:
        matched = False
        for pat, rep in _OOV_RULES:
            if word.startswith(pat, i):
                out.append(rep)
                i += len(pat)
                matched = True
                break
        if not matched:
            ch = word[i]
            if ch.isalpha():
                out.append(ch)
            i += 1
    return "".join(out)


def _english_to_piper_ids(text: str, phoneme_map: dict[str, list[int]], lexicon: dict[str, str]) -> np.ndarray:
    """Convert English text to Piper VITS phoneme IDs using CMUdict-IPA + OOV rules."""
    cleaned = (
        text.replace("’", "'")
        .replace("‘", "'")
        .replace("“", '"')
        .replace("”", '"')
        .replace("—", ", ")
        .replace("–", ", ")
    )
    cleaned = re.sub(r"\b(\d+)\b", lambda m: _digits_to_words(m.group(1)), cleaned)
    tokens = re.findall(r"[A-Za-z]+(?:'[A-Za-z]+)?|[.,!?;:()\-]", cleaned)

    parts: list[str] = []
    for tok in tokens:
        if tok in ".,!?;:()":
            if parts:
                parts[-1] = parts[-1] + tok
            else:
                parts.append(tok)
            continue
        if tok == "-":
            parts.append(",")
            continue
        low = tok.lower()
        ipa = lexicon.get(low)
        if ipa is None and low.endswith("'s") and len(low) > 2:
            base = lexicon.get(low[:-2])
            if base is not None:
                ipa = f"{base}z"
        if ipa is None and any(c.isupper() for c in tok) and not any(c in lexicon for c in (low,)):
            if len(tok) <= 5 and sum(1 for c in tok if c.isupper()) >= 2:
                spelled = [lexicon.get(ch.lower()) or _oov_english_to_ipa(ch.lower()) for ch in tok]
                ipa = " ".join(spelled)
        if ipa is None:
            ipa = _oov_english_to_ipa(low)
        parts.append(ipa.replace("ɝ", "ɜː"))

    ipa_str = " ".join(parts)
    ids: list[int] = []
    ids.extend(phoneme_map.get("^", [1]))
    ids.extend(phoneme_map.get("_", [0]))
    for ch in ipa_str:
        mapped = phoneme_map.get(ch)
        if mapped:
            ids.extend(mapped)
            ids.extend(phoneme_map.get("_", [0]))
    ids.extend(phoneme_map.get("$", [2]))
    return np.asarray([ids], dtype=np.int64)


class FastVitsTtsEngine:
    """CPU-only MIT Piper VITS (en_US-amy-low) + CMUdict-IPA + PerTh watermark."""

    def __init__(
        self,
        model_path: Path | str,
        config_path: Path | str,
        lexicon_path: Path | str,
        *,
        device: str = "cpu",
        n_threads: int = 8,
        length_scale: float = 0.82,
    ) -> None:
        require_cpu(device, "TTS_Engine")
        self._model_path = Path(model_path)
        self._config_path = Path(config_path)
        self._lexicon_path = Path(lexicon_path)
        self._n_threads = max(1, int(n_threads))
        self._length_scale = float(length_scale)
        self._session: Any = None
        self._phoneme_map: dict[str, list[int]] = {}
        self._scales: np.ndarray | None = None
        self._native_sr = 16_000
        self._lexicon: dict[str, str] = {}
        self._watermarker: Any = None
        self._torch: Any = None
        self._lock = threading.Lock()

    def _load(self) -> None:
        if self._session is not None:
            return
        with self._lock:
            if self._session is not None:
                return
            import onnxruntime as ort
            import torch

            torch.set_num_threads(min(4, max(2, os.cpu_count() or 4)))
            self._torch = torch

            cfg = json.loads(self._config_path.read_text(encoding="utf-8"))
            self._phoneme_map = cfg["phoneme_id_map"]
            self._native_sr = int(cfg.get("audio", {}).get("sample_rate", 16_000))
            inf = cfg.get("inference", {})
            self._scales = np.asarray(
                [float(inf.get("noise_scale", 0.667)), self._length_scale, float(inf.get("noise_w", 0.8))],
                dtype=np.float32,
            )
            self._lexicon = json.loads(self._lexicon_path.read_text(encoding="utf-8"))

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = self._n_threads
            opts.inter_op_num_threads = 1
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
            self._session = ort.InferenceSession(
                str(self._model_path), sess_options=opts, providers=["CPUExecutionProvider"]
            )
            _ensure_pkg_resources()
            import perth

            self._watermarker = perth.PerthImplicitWatermarker()

    def compute_conditionals(self, clip: bytes) -> Any:
        # Built-in voice is always used; preserve per-clip conditioning cache interface on CPU.
        self._load()
        return hashlib.sha256(clip).hexdigest()

    def synthesize(self, text: str, conditionals: Any | None) -> SynthesizedAudio:
        del conditionals
        self._load()
        assert self._session is not None and self._scales is not None and self._watermarker is not None
        stripped = (text or "").strip()
        if not stripped:
            quiet = np.zeros(int(0.08 * self._native_sr), dtype=np.float32)
            wm = self._watermarker.apply_watermark(quiet, sample_rate=self._native_sr)
            return SynthesizedAudio(np.asarray(wm, dtype=np.float32), self._native_sr, True)

        phoneme_ids = _english_to_piper_ids(stripped, self._phoneme_map, self._lexicon)
        lengths = np.asarray([phoneme_ids.shape[1]], dtype=np.int64)
        with self._lock:
            raw = self._session.run(
                None,
                {"input": phoneme_ids, "input_lengths": lengths, "scales": self._scales},
            )[0]
            wav = np.asarray(raw, dtype=np.float32).reshape(-1)
            # Trim excess leading/trailing VITS silence to reduce time-to-first-phoneme.
            voiced = np.flatnonzero(np.abs(wav) > 0.0025)
            if voiced.size:
                pad_lead = int(0.01 * self._native_sr)
                pad_tail = int(0.03 * self._native_sr)
                start = max(0, int(voiced[0]) - pad_lead)
                end = min(wav.size, int(voiced[-1]) + pad_tail)
                wav = wav[start:end]
            peak = float(np.max(np.abs(wav))) if wav.size else 0.0
            if peak > 0.92:
                wav = wav * (0.90 / peak)
            with self._torch.inference_mode():
                watermarked = self._watermarker.apply_watermark(wav, sample_rate=self._native_sr)
        out = np.ascontiguousarray(watermarked, dtype=np.float32).reshape(-1)
        return SynthesizedAudio(out, self._native_sr, True)
