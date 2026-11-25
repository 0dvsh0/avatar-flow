"""Channel_Map and blender configuration (Requirement 27).

Typed, immutable view of `channel_map.json` / `preset_table.json` consumed by
`blender.blend`. Startup validation lives in `startup.py`; `from_startup`
assumes those checks already passed.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

MOTION_VECTOR_SIZE = 42


@dataclass(frozen=True)
class ExpressiveChannel:
    index: int
    offset_range: tuple[float, float]
    absolute_range: tuple[float, float]


@dataclass(frozen=True)
class ChannelMap:
    lip_sync: tuple[int, ...]
    expressive: tuple[ExpressiveChannel, ...]
    passthrough: tuple[int, ...]


@dataclass(frozen=True)
class BlenderConfig:
    channel_map: ChannelMap
    # preset name -> expressive channel index (as string) -> offset at intensity 1.0
    preset_table: Mapping[str, Mapping[str, float]]
    transition_ms: float


def _range(raw: Any) -> tuple[float, float]:
    return (float(raw[0]), float(raw[1]))


def channel_map_from_json(cm: Mapping[str, Any]) -> ChannelMap:
    """Build a ChannelMap from the parsed `channel_map.json` structure."""
    groups = cm["groups"]
    offset_range = cm["offset_range"]
    abs_range = cm["abs_range"]
    expressive = tuple(
        ExpressiveChannel(
            index=int(idx),
            offset_range=_range(offset_range[str(idx)]),
            absolute_range=_range(abs_range[str(idx)]),
        )
        for idx in groups["expressive"]
    )
    return ChannelMap(
        lip_sync=tuple(int(i) for i in groups["lip_sync"]),
        expressive=expressive,
        passthrough=tuple(int(i) for i in groups["passthrough"]),
    )


def blender_config_from_json(
    channel_map: Mapping[str, Any],
    preset_table: Mapping[str, Mapping[str, float]],
    transition_ms: float,
) -> BlenderConfig:
    return BlenderConfig(
        channel_map=channel_map_from_json(channel_map),
        preset_table=preset_table,
        transition_ms=float(transition_ms),
    )
