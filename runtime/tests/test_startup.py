import hashlib
import json
from pathlib import Path

import pytest

from avatar_runtime.config import Settings, load_settings
from avatar_runtime.startup import (
    Environment,
    StartupError,
    check_cuda,
    check_devices,
    check_environment,
    check_vram_ceiling,
    run_startup_gate,
    verify_manifest,
)

WSL = Environment((3, 11, 4), "Linux", "5.15.90.1-microsoft-standard-WSL2")
def code_of(fn, *args, **kwargs) -> str:
    with pytest.raises(StartupError) as ei:
        fn(*args, **kwargs)
    return ei.value.code


# --- environment / devices / VRAM / CUDA ------------------------------------


def test_environment_ok():
    check_environment(WSL)


def test_unsupported_python():
    assert code_of(check_environment, Environment((3, 12, 0), "Linux", "x-microsoft-y")) == "UNSUPPORTED_PYTHON"
    assert code_of(check_environment, Environment((3, 10, 9), "Linux", "x-microsoft-y")) == "UNSUPPORTED_PYTHON"


def test_unsupported_platform():
    assert code_of(check_environment, Environment((3, 11, 0), "Windows", "10")) == "UNSUPPORTED_PLATFORM"
    assert code_of(check_environment, Environment((3, 11, 0), "Linux", "6.1.0-generic")) == "UNSUPPORTED_PLATFORM"


def test_non_cpu_device():
    devices = {"tts": "cpu", "vad": "cpu", "asr": "cpu", "llm_server": "cpu", "embedding_encoder": "cpu"}
    check_devices(devices)
    assert code_of(check_devices, {**devices, "asr": "cuda"}) == "NON_CPU_DEVICE"
    assert code_of(check_devices, {k: v for k, v in devices.items() if k != "vad"}) == "NON_CPU_DEVICE"


@pytest.mark.parametrize("mib", [0, 1023, 8193, 100_000])
def test_invalid_vram_ceiling(mib):
    assert code_of(check_vram_ceiling, mib) == "INVALID_VRAM_CEILING"


@pytest.mark.parametrize("mib", [1024, 6656, 8192])
def test_valid_vram_ceiling(mib):
    check_vram_ceiling(mib)


def test_no_cuda_device():
    check_cuda(lambda: True)
    assert code_of(check_cuda, lambda: False) == "NO_CUDA_DEVICE"


# --- Model_Manifest ----------------------------------------------------------


def write_manifest(tmp_path: Path, entries) -> Path:
    p = tmp_path / "manifest.json"
    p.write_text(json.dumps(entries), encoding="utf-8")
    return p


def test_manifest_ok(tmp_path):
    data = b"weights"
    (tmp_path / "m.bin").write_bytes(data)
    entry = {"name": "m", "path": "m.bin", "sha256": hashlib.sha256(data).hexdigest().upper()}
    assert verify_manifest(write_manifest(tmp_path, [entry]), tmp_path) == [entry]


def test_manifest_missing(tmp_path):
    assert code_of(verify_manifest, tmp_path / "nope.json", tmp_path) == "MANIFEST_MISSING"


def test_manifest_invalid(tmp_path):
    p = tmp_path / "manifest.json"
    p.write_text("{not json", encoding="utf-8")
    assert code_of(verify_manifest, p, tmp_path) == "MANIFEST_INVALID"
    p.write_text('{"a": 1}', encoding="utf-8")
    assert code_of(verify_manifest, p, tmp_path) == "MANIFEST_INVALID"
    bad = write_manifest(tmp_path, [{"name": "m", "path": "m.bin"}])
    assert code_of(verify_manifest, bad, tmp_path) == "MANIFEST_INVALID"


def test_optional_and_unpinned_entries_do_not_block_startup(tmp_path):
    entries = [
        {"name": "absent", "path": "absent.bin", "sha256": "UNPINNED", "optional": True},
        {"name": "present", "path": "p.bin", "sha256": "UNPINNED", "optional": True},
    ]
    (tmp_path / "p.bin").write_bytes(b"x")
    assert verify_manifest(write_manifest(tmp_path, entries), tmp_path) == entries
    required = [{"name": "absent", "path": "absent.bin", "sha256": "UNPINNED"}]
    assert code_of(verify_manifest, write_manifest(tmp_path, required), tmp_path) == "FILE_MISSING"


def test_manifest_file_missing_and_hash_mismatch(tmp_path):
    good_hash = hashlib.sha256(b"abc").hexdigest()
    m = write_manifest(tmp_path, [{"name": "m", "path": "m.bin", "sha256": good_hash}])
    assert code_of(verify_manifest, m, tmp_path) == "FILE_MISSING"
    (tmp_path / "m.bin").write_bytes(b"tampered")
    assert code_of(verify_manifest, m, tmp_path) == "HASH_MISMATCH"


# --- full gate ---------------------------------------------------------------


def gate_settings(tmp_path: Path, **overrides) -> Settings:
    (tmp_path / "model_manifest.json").write_text("[]", encoding="utf-8")
    s = load_settings()
    data = s.model_dump()
    data["base_dir"] = tmp_path
    for section, values in overrides.items():
        data[section].update(values)
    return Settings(**data)


def test_gate_passes_without_any_cuda_device(tmp_path):
    result = run_startup_gate(gate_settings(tmp_path), env=WSL, cuda_probe=lambda: False)
    assert result.manifest == []


def test_gate_passes_on_windows_unless_strict_hardware_is_requested(tmp_path):
    windows = Environment((3, 11, 4), "Windows", "10")
    assert run_startup_gate(gate_settings(tmp_path), env=windows).manifest == []
    assert code_of(run_startup_gate, gate_settings(tmp_path), env=windows, strict_platform=True) == "UNSUPPORTED_PLATFORM"


def test_gate_order_and_codes(tmp_path):
    s = gate_settings(tmp_path)
    assert code_of(run_startup_gate, s, env=Environment((3, 12, 0), "Linux", "microsoft")) == "UNSUPPORTED_PYTHON"
    bad_vram = gate_settings(tmp_path, vram={"ceiling_mib": 99})
    assert code_of(run_startup_gate, bad_vram, env=WSL) == "INVALID_VRAM_CEILING"
    bad_dev = gate_settings(tmp_path, devices={"tts": "cuda"})
    assert code_of(run_startup_gate, bad_dev, env=WSL) == "NON_CPU_DEVICE"


def test_the_runtime_has_no_avatar_worker_device_or_renderer_config():
    s = load_settings()
    assert "avatar_worker" not in s.devices.model_dump()
    assert not hasattr(s, "blender")
    assert s.speech.asr_language == "auto"
    assert (s.speech.tts_primary, s.speech.tts_fallback) == ("chatterbox-multilingual", "kokoro-82m")
