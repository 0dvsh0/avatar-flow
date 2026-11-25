"""Real-time audio-driven LivePortrait backend using ONNX Runtime DirectML (AMD/Windows GPU).

Decomposes 5D ``GridSample3D`` in LivePortrait's ``warp_network`` into standard ONNX
DirectML-compatible primitives and fuses ``warp_tail`` + FP16 ``decoder`` + ``uint8`` RGB
post-processing into a single GPU graph so 5-frame chunks render in < 200 ms (25 FPS) on an
8 GB Radeon RX 6600 without CPU pixel readback overhead.
"""

from __future__ import annotations

import hashlib
import io
import math
import tempfile
import threading
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from .channel_map import MOTION_VECTOR_SIZE

LP_IMAGE_SIZE = 256
LP_OUT_SIZE = 512
_D, _H, _W, _C = 16, 64, 64, 32
_M = _D * _H * _W


def directml_available() -> bool:
    """Return True when ONNX Runtime exposes ``DmlExecutionProvider``."""
    try:
        import onnxruntime as ort  # type: ignore[import-not-found]

        return "DmlExecutionProvider" in ort.get_available_providers()
    except Exception:
        return False


def _emit_gridsample3d_gather(
    x_in: str,
    grid_in: str,
    out_name: str,
    channels: int,
    new_nodes: list[Any],
    needed_inits: dict[str, Any],
    counter: list[int],
) -> None:
    """Emit ONNX ops implementing 5D trilinear GridSample (align_corners=False, zeros padding) via INT32 Gather."""
    from onnx import TensorProto, helper, numpy_helper  # type: ignore[import-not-found]

    def const(val: Any, dtype: int = TensorProto.FLOAT) -> str:
        counter[0] += 1
        cname = f"_gs3d_c_{counter[0]}"
        dt = {TensorProto.FLOAT: np.float32, TensorProto.INT64: np.int64, TensorProto.INT32: np.int32}[dtype]
        needed_inits[cname] = numpy_helper.from_array(np.array(val, dtype=dt), name=cname)
        return cname

    def mk(op: str, ins: list[str], outs: int | list[str] = 1, **attrs: Any) -> Any:
        counter[0] += 1
        out_names = [f"_gs3d_o_{counter[0]}_{j}" for j in range(outs)] if isinstance(outs, int) else outs
        new_nodes.append(helper.make_node(op, ins, out_names, name=f"_gs3d_{op}_{counter[0]}", **attrs))
        return out_names[0] if len(out_names) == 1 else out_names

    xt = mk("Transpose", [x_in], perm=[0, 2, 3, 4, 1])
    n_dim = mk("Slice", [mk("Shape", [x_in]), const([0], TensorProto.INT64), const([1], TensorProto.INT64)])
    x_flat = mk("Reshape", [xt, const([-1, channels], TensorProto.INT64)])
    g_flat = mk("Reshape", [grid_in, mk("Concat", [n_dim, const([_M, 3], TensorProto.INT64)], axis=0)])

    gx, gy, gz = mk("Split", [g_flat], 3, axis=-1)
    gx = mk("Squeeze", [gx, const([-1], TensorProto.INT64)])
    gy = mk("Squeeze", [gy, const([-1], TensorProto.INT64)])
    gz = mk("Squeeze", [gz, const([-1], TensorProto.INT64)])

    n_scalar = mk("Squeeze", [n_dim, const([0], TensorProto.INT64)])
    batch_idx = mk(
        "Range",
        [const(0, TensorProto.INT32), mk("Cast", [n_scalar], to=TensorProto.INT32), const(1, TensorProto.INT32)],
    )
    batch_off = mk("Unsqueeze", [mk("Mul", [batch_idx, const(_M, TensorProto.INT32)]), const([1], TensorProto.INT64)])
    half, one, zero = const(0.5), const(1.0), const(0.0)

    def axis_coords(g: str, sz: int) -> tuple[str, str, str, str, str, str]:
        coord = mk("Sub", [mk("Mul", [mk("Add", [g, one]), const(sz * 0.5)]), half])
        f = mk("Floor", [coord])
        w1 = mk("Sub", [coord, f])
        w0 = mk("Sub", [one, w1])
        f1 = mk("Add", [f, one])
        hi = const(float(sz - 1))
        v0 = mk(
            "Mul",
            [
                mk("Cast", [mk("GreaterOrEqual", [f, zero])], to=TensorProto.FLOAT),
                mk("Cast", [mk("LessOrEqual", [f, hi])], to=TensorProto.FLOAT),
            ],
        )
        v1 = mk(
            "Mul",
            [
                mk("Cast", [mk("GreaterOrEqual", [f1, zero])], to=TensorProto.FLOAT),
                mk("Cast", [mk("LessOrEqual", [f1, hi])], to=TensorProto.FLOAT),
            ],
        )
        i0 = mk("Cast", [mk("Clip", [f, zero, hi])], to=TensorProto.INT32)
        i1 = mk("Cast", [mk("Clip", [f1, zero, hi])], to=TensorProto.INT32)
        return i0, i1, w0, w1, v0, v1

    x0, x1, wx0, wx1, vx0, vx1 = axis_coords(gx, _W)
    y0, y1, wy0, wy1, vy0, vy1 = axis_coords(gy, _H)
    z0, z1, wz0, wz1, vz0, vz1 = axis_coords(gz, _D)
    hw_c, w_c = const(_H * _W, TensorProto.INT32), const(_W, TensorProto.INT32)

    acc: str | None = None
    for zi, zw, zv in ((z0, wz0, vz0), (z1, wz1, vz1)):
        for yi, yw, yv in ((y0, wy0, vy0), (y1, wy1, vy1)):
            for xi, xw, xv in ((x0, wx0, vx0), (x1, wx1, vx1)):
                fidx = mk("Add", [mk("Add", [batch_off, mk("Mul", [zi, hw_c])]), mk("Add", [mk("Mul", [yi, w_c]), xi])])
                vals = mk("Gather", [x_flat, mk("Reshape", [fidx, const([-1], TensorProto.INT64)])], axis=0)
                wv = mk(
                    "Reshape",
                    [
                        mk("Mul", [mk("Mul", [mk("Mul", [zw, yw]), xw]), mk("Mul", [mk("Mul", [zv, yv]), xv])]),
                        const([-1, 1], TensorProto.INT64),
                    ],
                )
                term = mk("Mul", [vals, wv])
                acc = term if acc is None else mk("Add", [acc, term])

    assert acc is not None
    res_nhwc = mk("Reshape", [acc, mk("Concat", [n_dim, const([_D, _H, _W, channels], TensorProto.INT64)], axis=0)])
    mk("Transpose", [res_nhwc], [out_name], perm=[0, 4, 1, 2, 3])


def _finalize_fp16_dml(model: Any) -> bytes:
    """Convert ONNX model to DirectML-safe FP16 with unique node names."""
    from onnxruntime.transformers import float16  # type: ignore[import-not-found]

    for idx, node in enumerate(model.graph.node):
        if not node.name:
            node.name = f"_node_{idx}"
    m16 = float16.convert_float_to_float16(
        model,
        keep_io_types=True,
        op_block_list=["Clip", "Cast", "GreaterOrEqual", "LessOrEqual", "Floor", "Range"],
    )
    seen: set[str] = set()
    for idx, node in enumerate(m16.graph.node):
        if not node.name or node.name in seen:
            node.name = f"{node.name or node.op_type}_{idx}"
        seen.add(node.name)
    return m16.SerializeToString()


def _build_dense_motion_subgraph(wm: Any) -> bytes:
    """Extract ``dense_motion_network`` (inputs -> deformation, occlusion) for DirectML FP16 conditioning."""
    import onnx  # type: ignore[import-not-found]
    from onnx.utils import Extractor  # type: ignore[import-not-found]

    wm_sh = onnx.shape_inference.infer_shapes(wm)
    sub = Extractor(wm_sh).extract_model(
        ["feature_3d", "kp_source", "kp_driving"],
        ["/dense_motion_network/Transpose_1_output_0", "/dense_motion_network/Sigmoid_output_0"],
    )
    new_nodes: list[Any] = []
    needed_inits: dict[str, Any] = {}
    counter = [1000]
    for node in sub.graph.node:
        if node.op_type == "GridSample3D":
            _emit_gridsample3d_gather(node.input[0], node.input[1], node.output[0], 4, new_nodes, needed_inits, counter)
        else:
            new_nodes.append(node)
    del sub.graph.node[:]
    sub.graph.node.extend(new_nodes)
    sub.graph.initializer.extend(list(needed_inits.values()))
    return _finalize_fp16_dml(sub)


def _build_fused_tail_decoder_fp16(warp_path: Path, decoder_path: Path) -> bytes:
    """Fuse LivePortrait warp tail (decomposed 3D GridSample + conv3/4) + decoder + uint8 RGB in FP16."""
    import onnx  # type: ignore[import-not-found]
    from onnx import TensorProto, compose, helper, numpy_helper  # type: ignore[import-not-found]

    wm = onnx.shape_inference.infer_shapes(onnx.load(str(warp_path)))
    tail_nodes = list(wm.graph.node[77:])
    inits = {i.name: i for i in wm.graph.initializer}
    needed_inits: dict[str, Any] = {}
    new_nodes: list[Any] = []
    counter = [0]

    def c_i64(val: Any) -> str:
        counter[0] += 1
        cname = f"_wt_c_{counter[0]}"
        needed_inits[cname] = numpy_helper.from_array(np.array(val, dtype=np.int64), name=cname)
        return cname

    _emit_gridsample3d_gather(
        "feature_3d",
        "deformation",
        "/GridSample_output_0",
        _C,
        new_nodes,
        needed_inits,
        counter,
    )
    n_dim = "_wt_ndim"
    new_nodes.append(helper.make_node("Shape", ["feature_3d"], ["_wt_f3d_sh"], name="_wt_shape"))
    new_nodes.append(
        helper.make_node(
            "Slice",
            ["_wt_f3d_sh", c_i64([0]), c_i64([1])],
            [n_dim],
            name="_wt_slice_n",
        )
    )
    new_nodes.append(
        helper.make_node(
            "Concat",
            [n_dim, c_i64([512, _H, _W])],
            ["_wt_rsh_target"],
            axis=0,
            name="_wt_concat_rsh",
        )
    )
    new_nodes.append(
        helper.make_node(
            "Reshape",
            ["/GridSample_output_0", "_wt_rsh_target"],
            ["/Reshape_output_0"],
            name="_wt_reshape_tail",
        )
    )
    for node in tail_nodes[2:]:
        for inp in node.input:
            if inp in inits:
                needed_inits[inp] = inits[inp]
        new_nodes.append(node)

    tail_graph = helper.make_graph(
        new_nodes,
        "warp_tail",
        [
            helper.make_tensor_value_info("feature_3d", TensorProto.FLOAT, ["B", _C, _D, _H, _W]),
            helper.make_tensor_value_info("deformation", TensorProto.FLOAT, ["B", _D, _H, _W, 3]),
            helper.make_tensor_value_info("/dense_motion_network/Sigmoid_output_0", TensorProto.FLOAT, ["B", 1, _H, _W]),
        ],
        [helper.make_tensor_value_info("out", TensorProto.FLOAT, ["B", 256, _H, _W])],
        initializer=list(needed_inits.values()),
    )
    tail_model = helper.make_model(tail_graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=8)

    dec_model = onnx.load(str(decoder_path))
    dec_model.graph.input[0].type.tensor_type.shape.dim[0].dim_param = "B"
    dec_model.graph.output[0].type.tensor_type.shape.dim[0].dim_param = "B"
    for vi in dec_model.graph.value_info:
        if vi.type.tensor_type.shape.dim and vi.type.tensor_type.shape.dim[0].dim_value == 1:
            vi.type.tensor_type.shape.dim[0].dim_param = "B"
    dec_model = compose.add_prefix(dec_model, "dec_")
    merged = compose.merge_models(tail_model, dec_model, io_map=[("out", "dec_feature")])

    out_fp = merged.graph.output[0].name
    merged.graph.initializer.append(numpy_helper.from_array(np.array(255.0, dtype=np.float32), name="_c255"))
    merged.graph.initializer.append(numpy_helper.from_array(np.array(0.0, dtype=np.float32), name="_c0"))
    merged.graph.node.append(helper.make_node("Transpose", [out_fp], ["_nhwc"], perm=[0, 2, 3, 1], name="_post_tr"))
    merged.graph.node.append(helper.make_node("Mul", ["_nhwc", "_c255"], ["_scaled"], name="_post_mul"))
    merged.graph.node.append(helper.make_node("Clip", ["_scaled", "_c0", "_c255"], ["_clipped"], name="_post_clip"))
    merged.graph.node.append(helper.make_node("Cast", ["_clipped"], ["rgb_uint8"], to=TensorProto.UINT8, name="_post_cast"))
    del merged.graph.output[:]
    merged.graph.output.append(helper.make_tensor_value_info("rgb_uint8", TensorProto.UINT8, ["B", 512, 512, 3]))
    return _finalize_fp16_dml(merged)


def _basis_kp_deltas() -> dict[str, np.ndarray]:
    """Semantic LivePortrait 21-keypoint expression displacements for speech & emotion."""
    specs: dict[str, list[tuple[int, int, float]]] = {
        "jaw_mid": [(19, 1, 0.032), (20, 1, -0.008)],
        "mouth_oo": [(17, 0, 0.012), (18, 0, -0.012), (19, 1, 0.048), (20, 1, -0.012)],
        "mouth_ee": [(17, 0, -0.014), (18, 0, 0.014), (19, 1, 0.030), (20, 1, -0.008)],
        "blink": [(11, 1, 0.055), (15, 1, 0.055)],
        "smile": [(17, 0, -0.012), (18, 0, 0.012), (17, 1, -0.008), (18, 1, -0.008), (19, 1, 0.006)],
        "brow_up": [(12, 1, -0.020), (16, 1, -0.020)],
        "brow_stern": [(12, 1, 0.016), (16, 1, 0.016)],
        "head_nod": [(0, 1, 0.012), (5, 1, 0.006)],
    }
    out: dict[str, np.ndarray] = {}
    for name, items in specs.items():
        d = np.zeros((1, 21, 3), dtype=np.float32)
        for kp_i, axis, val in items:
            d[0, kp_i, axis] = val
        out[name] = d
    return out


class LivePortraitDirectMlBackend:
    """Audio-driven neural LivePortrait backend accelerated on DirectML GPU (AMD/Intel/NVIDIA)."""

    def __init__(self, models_dir: Path | str, size: int = LP_OUT_SIZE) -> None:
        self._dir = Path(models_dir)
        self.frame_shape = (size, size, 3)
        self._lock = threading.Lock()
        self._sessions: dict[str, Any] | None = None
        self._phase = 0.0
        self._smooth_open = 0.0
        self._smooth_oo = 0.0
        self._smooth_ee = 0.0
        self._blink_timer = 1.6
        self._idle_cache: dict[tuple[Any, ...], np.ndarray] = {}

    def _ensure_sessions(self) -> dict[str, Any]:
        with self._lock:
            if self._sessions is not None:
                return self._sessions
            import onnx  # type: ignore[import-not-found]
            import onnxruntime as ort  # type: ignore[import-not-found]

            opts = ort.SessionOptions()
            opts.log_severity_level = 3
            opts.enable_mem_pattern = False
            opts.enable_cpu_mem_arena = False
            opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

            dml_prov = ["DmlExecutionProvider", "CPUExecutionProvider"]
            app_s = ort.InferenceSession(str(self._dir / "appearance_extractor.onnx"), sess_options=opts, providers=dml_prov)
            mot_s = ort.InferenceSession(str(self._dir / "motion_extractor.onnx"), sess_options=opts, providers=dml_prov)
            stitch_s = ort.InferenceSession(str(self._dir / "stitch_network.onnx"), sess_options=opts, providers=["CPUExecutionProvider"])

            warp_path = self._dir / "warp_network.onnx"
            dec_path = self._dir / "decoder.onnx"
            key_src = f"v3:{warp_path.stat().st_size}:{warp_path.stat().st_mtime_ns}:{dec_path.stat().st_size}:{dec_path.stat().st_mtime_ns}"
            cache_dir = Path(tempfile.gettempdir()) / "avatar_flow_lp_cache"
            cache_dir.mkdir(parents=True, exist_ok=True)
            tag = hashlib.sha256(key_src.encode()).hexdigest()[:16]
            dm_cache = cache_dir / f"dense_motion_dml_{tag}.onnx"
            fused_cache = cache_dir / f"fused_tail_dec_fp16_{tag}.onnx"

            if not dm_cache.is_file():
                dm_cache.write_bytes(_build_dense_motion_subgraph(onnx.load(str(warp_path))))
            if not fused_cache.is_file():
                fused_cache.write_bytes(_build_fused_tail_decoder_fp16(warp_path, dec_path))

            dm_cpu = ort.InferenceSession(str(dm_cache), sess_options=opts, providers=dml_prov)
            fused_dml = ort.InferenceSession(str(fused_cache), sess_options=opts, providers=dml_prov)

            self._sessions = {
                "app": app_s,
                "mot": mot_s,
                "stitch": stitch_s,
                "dm_cpu": dm_cpu,
                "fused_dml": fused_dml,
            }
            return self._sessions

    def warmup(self) -> None:
        """Load ONNX sessions and compile DirectML shaders before session start."""
        sess = self._ensure_sessions()
        dummy_f = np.zeros((1, _C, _D, _H, _W), dtype=np.float32)
        dummy_d = np.zeros((1, _D, _H, _W, 3), dtype=np.float32)
        dummy_o = np.ones((1, 1, _H, _W), dtype=np.float32)
        sess["fused_dml"].run(None, {"feature_3d": dummy_f, "deformation": dummy_d, "/dense_motion_network/Sigmoid_output_0": dummy_o})

    def prepare_conditioning(self, portrait_bytes: bytes) -> dict[str, Any]:
        sess = self._ensure_sessions()
        img = Image.open(io.BytesIO(portrait_bytes)).convert("RGB")
        rgb256 = np.asarray(img.resize((LP_IMAGE_SIZE, LP_IMAGE_SIZE), Image.LANCZOS), dtype=np.float32) / 255.0
        img_in = np.transpose(rgb256, (2, 0, 1))[None, ...].astype(np.float32)

        feat3d = sess["app"].run(None, {"image": img_in})[0]
        _p, _y, _r, _t, exp, _scale, kp = sess["mot"].run(None, {"image": img_in})
        kp = kp.reshape(1, 21, 3)
        exp = exp.reshape(1, 21, 3)
        kp_src = kp + exp

        st0 = sess["stitch"].run(None, {"kp_source": kp_src, "kp_driving": kp_src})[0]
        base_def, base_occ = sess["dm_cpu"].run(None, {"feature_3d": feat3d, "kp_source": kp_src, "kp_driving": st0})

        deltas: dict[str, tuple[np.ndarray, np.ndarray]] = {}
        for name, d_exp in _basis_kp_deltas().items():
            st = sess["stitch"].run(None, {"kp_source": kp_src, "kp_driving": kp_src + d_exp})[0]
            df, occ = sess["dm_cpu"].run(None, {"feature_3d": feat3d, "kp_source": kp_src, "kp_driving": st})
            deltas[name] = ((df - base_def).astype(np.float32), (occ - base_occ).astype(np.float32))

        cond: dict[str, Any] = {
            "feature_3d": feat3d.astype(np.float32),
            "base_def": base_def.astype(np.float32),
            "base_occ": base_occ.astype(np.float32),
            "deltas": deltas,
            "feature_3d_5": np.repeat(feat3d.astype(np.float32), 5, axis=0),
        }
        # Pre-render the neutral idle frame so WebRTC VideoFrameSource never emits an initial black frame.
        cond["neutral_frame"] = self.render(cond, [0.0] * MOTION_VECTOR_SIZE)
        return cond

    def generate_motion(
        self,
        conditioning: Any,
        speech_pcm: np.ndarray,
        listen_pcm: np.ndarray,
        n_frames: int,
        speaking: bool,
        fps: int,
    ) -> list[list[float]]:
        speech = np.asarray(speech_pcm, dtype=np.float32).reshape(-1)
        listen = np.asarray(listen_pcm, dtype=np.float32).reshape(-1)
        step = max(1, speech.size // max(1, n_frames))
        dt = 1.0 / max(1, fps)
        hann = np.hanning(max(64, step * 2)).astype(np.float32)

        motions: list[list[float]] = []
        for i in range(n_frames):
            self._phase += dt
            self._blink_timer += dt

            # Periodic natural eye blink (~every 3.8s, 180ms envelope).
            blink = 0.0
            cycle = self._blink_timer % 3.8
            if cycle < 0.18:
                blink = math.sin(math.pi * (cycle / 0.18))

            s_win = speech[i * step : (i + 1) * step]
            if speaking and s_win.size > 0:
                rms = float(np.sqrt(np.mean(np.square(s_win, dtype=np.float64))))
                target_open = min(1.0, max(0.0, (rms - 0.008) / 0.14) ** 0.72)

                # Spectral tilt differentiates rounded vowels ("OO") from wide syllables ("EE").
                pad = np.zeros(hann.size, dtype=np.float32)
                take = min(s_win.size, hann.size)
                pad[:take] = s_win[:take]
                spec = np.abs(np.fft.rfft(pad * hann))
                # 16 kHz / N: bins up to ~750 Hz vs 850..3600 Hz
                hz_per_bin = 16000.0 / max(1, hann.size)
                lo_e = float(np.sum(spec[max(1, int(100 / hz_per_bin)) : int(750 / hz_per_bin)])) + 1e-6
                hi_e = float(np.sum(spec[int(850 / hz_per_bin) : int(3600 / hz_per_bin)])) + 1e-6
                ratio = hi_e / (lo_e + hi_e)
                syllable_mod = 0.85 + 0.15 * math.sin(self._phase * 9.5)
                target_open = min(1.0, target_open * syllable_mod)
                target_oo = target_open * max(0.0, min(1.0, 1.35 * (1.0 - ratio)))
                target_ee = target_open * max(0.0, min(1.0, 1.8 * (ratio - 0.22)))
            else:
                target_open = 0.0
                target_oo = 0.0
                target_ee = 0.0

            # Smooth attack/decay across frames so lip motion is crisp yet natural.
            a_open = 0.72 if target_open >= self._smooth_open else 0.48
            self._smooth_open += a_open * (target_open - self._smooth_open)
            self._smooth_oo += 0.65 * (target_oo - self._smooth_oo)
            self._smooth_ee += 0.65 * (target_ee - self._smooth_ee)

            listen_rms = float(np.sqrt(np.mean(np.square(listen[i * step : (i + 1) * step], dtype=np.float64)))) if listen.size else 0.0
            nod = 0.25 * math.sin(self._phase * 1.4) + min(0.45, listen_rms * 2.5) * math.sin(self._phase * 2.3)

            vec = [0.0] * MOTION_VECTOR_SIZE
            vec[0] = float(self._smooth_open)
            vec[1] = float(self._smooth_oo)
            vec[2] = float(self._smooth_ee)
            vec[3] = float(blink)
            vec[4] = float(nod)
            motions.append(vec)
        return motions

    def _compose_deformation(self, cond: dict[str, Any], motion: Any) -> tuple[np.ndarray, np.ndarray]:
        jaw_open = float(np.clip(motion[0], 0.0, 1.0))
        oo_w = float(np.clip(motion[1], 0.0, 1.0))
        ee_w = float(np.clip(motion[2], 0.0, 1.0))
        blink_w = float(np.clip(motion[3], 0.0, 1.0))
        nod_w = float(np.clip(motion[4], -1.0, 1.0))

        # Blended expressive channels 10..21 set by Blender from preset_table.json.
        brow_val = 0.5 * (float(motion[10]) + float(motion[11]))
        brow_up = max(0.0, min(1.0, brow_val * 4.0))
        brow_stern = max(0.0, min(1.0, -brow_val * 4.0))
        smile_w = max(0.0, min(1.0, 0.5 * (float(motion[16]) + float(motion[17])) * 5.0))

        mid_w = max(0.0, jaw_open - 0.55 * max(oo_w, ee_w))
        weights = {
            "jaw_mid": mid_w,
            "mouth_oo": oo_w,
            "mouth_ee": ee_w,
            "blink": blink_w,
            "smile": smile_w,
            "brow_up": brow_up,
            "brow_stern": brow_stern,
            "head_nod": nod_w * 0.4,
        }

        df = cond["base_def"].copy()
        occ = cond["base_occ"].copy()
        deltas = cond["deltas"]
        for key, w in weights.items():
            if w != 0.0 and key in deltas:
                d_df, d_occ = deltas[key]
                df += w * d_df
                occ += w * d_occ
        return df, np.clip(occ, 0.0, 1.0)

    @staticmethod
    def _idle_key(conditioning: dict[str, Any], motion: Any) -> tuple[Any, ...] | None:
        if abs(float(motion[0])) >= 0.01 or abs(float(motion[1])) >= 0.01 or abs(float(motion[2])) >= 0.01:
            return None
        return (
            id(conditioning),
            round(float(motion[3]) / 0.25),
            round(float(motion[4]) / 0.08),
            round(float(motion[10]) / 0.03),
            round(float(motion[11]) / 0.03),
            round(float(motion[16]) / 0.03),
            round(float(motion[17]) / 0.03),
        )

    def render_batch(self, conditioning: dict[str, Any], motions: list[Any]) -> list[np.ndarray]:
        idle_keys = [self._idle_key(conditioning, m) for m in motions]
        if all(k is not None and k in self._idle_cache for k in idle_keys):
            return [self._idle_cache[k] for k in idle_keys if k is not None]

        sess = self._ensure_sessions()
        pairs = [self._compose_deformation(conditioning, m) for m in motions]
        dfs = np.concatenate([p[0] for p in pairs], axis=0)
        occs = np.concatenate([p[1] for p in pairs], axis=0)
        f3d = conditioning["feature_3d_5"] if len(motions) == 5 else np.repeat(conditioning["feature_3d"], len(motions), axis=0)
        out = sess["fused_dml"].run(
            None,
            {
                "feature_3d": f3d,
                "deformation": dfs,
                "/dense_motion_network/Sigmoid_output_0": occs,
            },
        )[0]
        target_h, target_w = self.frame_shape[:2]
        frames: list[np.ndarray] = []
        for idx in range(out.shape[0]):
            frame = np.ascontiguousarray(out[idx])
            if frame.shape[0] != target_h or frame.shape[1] != target_w:
                frame = np.asarray(Image.fromarray(frame).resize((target_w, target_h), Image.BILINEAR), dtype=np.uint8)
            key = idle_keys[idx]
            if key is not None:
                if len(self._idle_cache) >= 256:
                    self._idle_cache.clear()
                self._idle_cache[key] = frame
            frames.append(frame)
        return frames

    def render(self, conditioning: dict[str, Any], motion: Any) -> np.ndarray:
        return self.render_batch(conditioning, [motion])[0]

    def restart(self, conditioning: Any) -> None:
        self._smooth_open = 0.0
        self._smooth_oo = 0.0
        self._smooth_ee = 0.0

    def close(self) -> None:
        self._idle_cache.clear()
