import copy
import hashlib
import json
from pathlib import Path

import pytest

from avatar_runtime.config import RUNTIME_ROOT, Settings, load_settings
from avatar_runtime.startup import (
    Environment,
    StartupError,
    check_cuda,
    check_devices,
    check_environment,
    check_vram_ceiling,
    run_startup_gate,
    validate_channel_map,
    validate_preset_table,
    validate_transition_ms,
    verify_manifest,
)

WSL = Environment((3, 11, 4), "Linux", "5.15.90.1-microsoft-standard-WSL2")
CHANNEL_MAP = json.loads((RUNTIME_ROOT / "channel_map.json").read_text(encoding="utf-8"))
PRESET_TABLE = json.loads((RUNTIME_ROOT / "preset_table.json").read_text(encoding="utf-8"))


def code_of(fn, *args, **kwargs) -> str:
    with pytest.raises(StartupError) as ei:
        fn(*args, **kwargs)
    return ei.value.code


def cm(**edit):
    c = copy.deepcopy(CHANNEL_MAP)
    for k, v in edit.items():
        c[k] = v
    return c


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


# --- Channel_Map -------------------------------------------------------------


def test_default_channel_map_valid():
    groups = validate_channel_map(CHANNEL_MAP)
    assert sorted(i for g in groups.values() for i in g) == list(range(42))


def test_channel_map_not_object_or_missing_group():
    assert code_of(validate_channel_map, []) == "INVALID_CHANNEL_MAP"
    c = copy.deepcopy(CHANNEL_MAP)
    del c["groups"]["passthrough"]
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_MAP"


def test_channel_map_duplicate_unassigned_out_of_range():
    c = copy.deepcopy(CHANNEL_MAP)
    c["groups"]["passthrough"].append(c["groups"]["lip_sync"][0])  # duplicate
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_MAP"

    c = copy.deepcopy(CHANNEL_MAP)
    c["groups"]["passthrough"].pop()  # unassigned
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_MAP"

    c = copy.deepcopy(CHANNEL_MAP)
    c["groups"]["passthrough"].append(42)  # out of range
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_MAP"


def test_channel_range_missing_inverted_nonfinite_and_offset_excludes_zero():
    exp = str(CHANNEL_MAP["groups"]["expressive"][0])

    c = copy.deepcopy(CHANNEL_MAP)
    del c["abs_range"][exp]
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_RANGE"

    c = copy.deepcopy(CHANNEL_MAP)
    c["abs_range"][exp] = [1.0, -1.0]
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_RANGE"

    c = copy.deepcopy(CHANNEL_MAP)
    c["abs_range"][exp] = [float("-inf"), 1.0]
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_RANGE"

    c = copy.deepcopy(CHANNEL_MAP)
    c["offset_range"][exp] = [0.1, 0.5]
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_RANGE"

    c = copy.deepcopy(CHANNEL_MAP)
    c["offset_range"] = "nope"
    assert code_of(validate_channel_map, c) == "INVALID_CHANNEL_RANGE"


# --- Transition_Ms / Preset_Table --------------------------------------------


@pytest.mark.parametrize("v", [0, 300, 5000, 12.5])
def test_transition_ms_valid(v):
    validate_transition_ms(v)


@pytest.mark.parametrize("v", [-1, 5000.1, float("nan"), float("inf"), "300", None, True])
def test_transition_ms_invalid(v):
    assert code_of(validate_transition_ms, v) == "INVALID_TRANSITION_MS"


def test_default_preset_table_valid():
    validate_preset_table(PRESET_TABLE, CHANNEL_MAP["groups"]["expressive"])


def test_preset_table_missing_preset_pair_or_nonfinite():
    expressive = CHANNEL_MAP["groups"]["expressive"]
    t = copy.deepcopy(PRESET_TABLE)
    del t["warm"]
    assert code_of(validate_preset_table, t, expressive) == "INVALID_PRESET_TABLE"

    t = copy.deepcopy(PRESET_TABLE)
    del t["stern"][str(expressive[0])]
    assert code_of(validate_preset_table, t, expressive) == "INVALID_PRESET_TABLE"

    t = copy.deepcopy(PRESET_TABLE)
    t["curious"][str(expressive[0])] = float("nan")
    assert code_of(validate_preset_table, t, expressive) == "INVALID_PRESET_TABLE"

    assert code_of(validate_preset_table, [], expressive) == "INVALID_PRESET_TABLE"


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


def test_manifest_file_missing_and_hash_mismatch(tmp_path):
    good_hash = hashlib.sha256(b"abc").hexdigest()
    m = write_manifest(tmp_path, [{"name": "m", "path": "m.bin", "sha256": good_hash}])
    assert code_of(verify_manifest, m, tmp_path) == "FILE_MISSING"
    (tmp_path / "m.bin").write_bytes(b"tampered")
    assert code_of(verify_manifest, m, tmp_path) == "HASH_MISMATCH"


# --- full gate ---------------------------------------------------------------


def gate_settings(tmp_path: Path, **overrides) -> Settings:
    (tmp_path / "channel_map.json").write_text(json.dumps(CHANNEL_MAP), encoding="utf-8")
    (tmp_path / "preset_table.json").write_text(json.dumps(PRESET_TABLE), encoding="utf-8")
    (tmp_path / "model_manifest.json").write_text("[]", encoding="utf-8")
    s = load_settings()
    data = s.model_dump()
    data["base_dir"] = tmp_path
    for section, values in overrides.items():
        data[section].update(values)
    return Settings(**data)


def test_gate_passes_with_injected_env_and_probe(tmp_path):
    result = run_startup_gate(gate_settings(tmp_path), env=WSL, cuda_probe=lambda: True)
    assert result.manifest == [] and result.channel_map == CHANNEL_MAP


def test_gate_order_and_codes(tmp_path):
    s = gate_settings(tmp_path)
    assert code_of(run_startup_gate, s, env=Environment((3, 12, 0), "Linux", "microsoft"), cuda_probe=lambda: True) == "UNSUPPORTED_PYTHON"
    assert code_of(run_startup_gate, s, env=WSL, cuda_probe=lambda: False) == "NO_CUDA_DEVICE"
    bad_vram = gate_settings(tmp_path, vram={"ceiling_mib": 99})
    assert code_of(run_startup_gate, bad_vram, env=WSL, cuda_probe=lambda: False) == "INVALID_VRAM_CEILING"
    bad_dev = gate_settings(tmp_path, devices={"tts": "cuda"})
    assert code_of(run_startup_gate, bad_dev, env=WSL, cuda_probe=lambda: True) == "NON_CPU_DEVICE"
    bad_ms = gate_settings(tmp_path, blender={"transition_ms": 9999})
    assert code_of(run_startup_gate, bad_ms, env=WSL, cuda_probe=lambda: True) == "INVALID_TRANSITION_MS"


def test_gate_unreadable_channel_map_and_preset_table(tmp_path):
    s = gate_settings(tmp_path)
    (tmp_path / "preset_table.json").write_text("{oops", encoding="utf-8")
    assert code_of(run_startup_gate, s, env=WSL, cuda_probe=lambda: True) == "INVALID_PRESET_TABLE"
    (tmp_path / "channel_map.json").unlink()
    assert code_of(run_startup_gate, s, env=WSL, cuda_probe=lambda: True) == "INVALID_CHANNEL_MAP"
