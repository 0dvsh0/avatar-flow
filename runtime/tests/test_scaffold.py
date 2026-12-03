import json
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_package_imports():
    import avatar_runtime  # noqa: F401


def test_config_and_manifest_parse():
    cfg = tomllib.loads((ROOT / "config.toml").read_text(encoding="utf-8"))
    assert cfg["server"]["host"] == "127.0.0.1"
    entries = json.loads((ROOT / "model_manifest.json").read_text(encoding="utf-8"))
    assert entries and len({e["name"] for e in entries}) == len(entries)
    for e in entries:
        assert {"name", "path", "sha256", "source_url", "license"} <= set(e) <= {"name", "path", "sha256", "source_url", "license", "optional"}
        assert all(isinstance(v, str) and v for k, v in e.items() if k != "optional")
    # Names the runtime resolves by default (config.llm.model and the speech wrappers).
    assert {"qwen3.5-2b", "chatterbox-nano", "whisper-base-int8"} <= {e["name"] for e in entries}
