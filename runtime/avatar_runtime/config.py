"""Runtime configuration, loaded from ``config.toml`` into typed models."""

from __future__ import annotations

import tomllib
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

RUNTIME_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG_PATH = RUNTIME_ROOT / "config.toml"

# Components that must run on the CPU (Req 4.2, 4.4).
CPU_ONLY_COMPONENTS = ("tts", "vad", "asr", "llm_server", "embedding_encoder")


class _Section(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ServerConfig(_Section):
    host: str = "127.0.0.1"
    port: int = 8000
    allowed_origin: str = "http://127.0.0.1:5173"


class DevicesConfig(_Section):
    avatar_worker: str = "cuda"
    tts: str = "cpu"
    vad: str = "cpu"
    asr: str = "cpu"
    llm_server: str = "cpu"
    embedding_encoder: str = "cpu"


class VramConfig(_Section):
    # Range is enforced by the startup gate so it can report INVALID_VRAM_CEILING.
    ceiling_mib: int = 6656


class SpeechConfig(_Section):
    end_of_turn_silence_ms: int = 700


class BlenderConfig(_Section):
    # Range is enforced by the startup gate (Req 27.4).
    transition_ms: float = 300


class PathsConfig(_Section):
    channel_map: str = "channel_map.json"
    preset_table: str = "preset_table.json"
    model_manifest: str = "model_manifest.json"
    data_dir: str = "data"


class LoggingConfig(_Section):
    debug: bool = False


class AppsConfig(_Section):
    # App_Plugin ids a create-session request may name (Req 18.2 UNKNOWN_APP).
    registered: list[str] = Field(
        default_factory=lambda: ["core-demo", "skinwalker-interviewer", "custom-interviewer", "explainer-buddy"]
    )


class LlmConfig(_Section):
    host: str = "127.0.0.1"
    port: int = 8080
    binary: str = "llama-server"
    model: str = "qwen3.5-2b"  # Model_Manifest entry name
    ctx_size: int = 4096


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    server: ServerConfig = Field(default_factory=ServerConfig)
    devices: DevicesConfig = Field(default_factory=DevicesConfig)
    vram: VramConfig = Field(default_factory=VramConfig)
    speech: SpeechConfig = Field(default_factory=SpeechConfig)
    blender: BlenderConfig = Field(default_factory=BlenderConfig)
    paths: PathsConfig = Field(default_factory=PathsConfig)
    logging: LoggingConfig = Field(default_factory=LoggingConfig)
    apps: AppsConfig = Field(default_factory=AppsConfig)
    llm: LlmConfig = Field(default_factory=LlmConfig)
    # Directory that relative paths in ``paths`` resolve against.
    base_dir: Path = RUNTIME_ROOT

    def resolve(self, relative: str) -> Path:
        p = Path(relative)
        return p if p.is_absolute() else self.base_dir / p


def load_settings(path: Path | str | None = None) -> Settings:
    cfg_path = Path(path) if path is not None else DEFAULT_CONFIG_PATH
    data = tomllib.loads(cfg_path.read_text(encoding="utf-8"))
    return Settings(**data, base_dir=cfg_path.resolve().parent)
