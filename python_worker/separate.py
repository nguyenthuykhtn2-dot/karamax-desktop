#!/usr/bin/env python3
"""
KaraStudio AI — UVR-MDX-NET ONNX Vocal, Instrumental & Dry-Vocal (De-Reverb) Worker.
Stage 1: UVR-MDX-NET-Inst_HQ_3.onnx -> clean Karaoke Instrumental + Full Vocals.
Stage 2: UVR-MDX-NET-Voc_FT.onnx + Reverb_HQ_By_FoxJoy.onnx (+ DSP Mid-Side De-Reverb)
         -> razor-sharp dry lead vocal (vocals_dry.wav) specifically for ASR & ±20ms CTC.
"""

import argparse
import hashlib
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from local_runtime_utils import (  # noqa: E402
    SHARED_MODELS_ROOT,
    bootstrap_runtime_paths,
    emit_progress,
    progress_callback_scope,
    rescue_wet_erased_vocals,
    set_progress_callback,
    set_progress_emitter,
)

bootstrap_runtime_paths()

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import numpy as np  # noqa: E402


MDX_MODEL_DATA_URL = (
    "https://raw.githubusercontent.com/TRVLVR/application_data/main/mdx_model_data/model_data.json"
)

UVR_MODELS: Dict[str, Dict[str, Any]] = {
    "inst_hq_3": {
        "filename": "UVR-MDX-NET-Inst_HQ_3.onnx",
        "url": "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
        "default_cfg": {
            "mdx_n_fft_scale_set": 6144,
            "mdx_dim_f_set": 3072,
            "mdx_dim_t_set": 8,
            "compensate": 1.022,
            "primary_stem": "Instrumental",
        },
    },
    "voc_ft": {
        "filename": "UVR-MDX-NET-Voc_FT.onnx",
        "url": "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx",
        "default_cfg": {
            "mdx_n_fft_scale_set": 6144,
            "mdx_dim_f_set": 3072,
            "mdx_dim_t_set": 8,
            "compensate": 1.035,
            "primary_stem": "Vocals",
        },
    },
    "reverb_hq": {
        "filename": "Reverb_HQ_By_FoxJoy.onnx",
        "url": "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/Reverb_HQ_By_FoxJoy.onnx",
        "default_cfg": {
            "mdx_n_fft_scale_set": 6144,
            "mdx_dim_f_set": 3072,
            "mdx_dim_t_set": 9,
            "compensate": 1.035,
            "primary_stem": "Reverb",
        },
    },
}

DEFAULT_MDX_MODEL_URL = UVR_MODELS["inst_hq_3"]["url"]
DEFAULT_MDX_CONFIG = dict(UVR_MODELS["inst_hq_3"]["default_cfg"])


def emit_result(success: bool, data: Optional[Dict[str, str]] = None, error: Optional[str] = None) -> None:
    payload: Dict[str, object] = {"status": "success" if success else "error"}
    if data:
        payload.update(data)
    if error:
        payload["error"] = error
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def compute_uvr_model_hash(model_path: Path) -> str:
    size = model_path.stat().st_size
    read_len = min(10_000 * 1024, size)
    with open(model_path, "rb") as f:
        f.seek(size - read_len)
        return hashlib.md5(f.read(read_len)).hexdigest()


def ensure_mdx_model_data_cache(project_root: Path) -> Optional[Path]:
    for cand in [
        project_root / "models" / "mdx_model_data.json",
        SHARED_MODELS_ROOT / "uvr_models" / "mdx_model_data.json",
    ]:
        if cand.exists() and cand.stat().st_size > 100:
            return cand
    try:
        dest_dir = SHARED_MODELS_ROOT / "uvr_models"
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest_path = dest_dir / "mdx_model_data.json"
        req = urllib.request.Request(MDX_MODEL_DATA_URL, headers={"User-Agent": "KaraStudioAI/1.0"})
        with urllib.request.urlopen(req, timeout=12) as resp:
            data = resp.read()
        if len(data) > 100:
            dest_path.write_bytes(data)
            return dest_path
    except Exception:
        pass
    return None


def load_mdx_config(
    project_root: Path,
    model_path: Path,
    default_cfg: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    base_cfg = dict(default_cfg or DEFAULT_MDX_CONFIG)
    cfg_file = ensure_mdx_model_data_cache(project_root)
    if cfg_file and cfg_file.exists():
        try:
            all_cfgs = json.loads(cfg_file.read_text(encoding="utf-8"))
            h = compute_uvr_model_hash(model_path)
            if h in all_cfgs and isinstance(all_cfgs[h], dict):
                merged = {**base_cfg, **all_cfgs[h]}
                # Keep Reverb primary_stem semantics intact for FoxJoy Reverb_HQ
                if "reverb" in model_path.name.lower():
                    merged["primary_stem"] = "Reverb"
                return merged
        except Exception:
            pass
    return base_cfg


def resolve_uvr_model_path(
    project_root: Path,
    model_key: str = "inst_hq_3",
    allow_download: bool = True,
    progress_pct: int = 8,
) -> Optional[Path]:
    spec = UVR_MODELS[model_key]
    model_name = str(spec["filename"])
    candidates = [
        project_root / "models" / model_name,
        SHARED_MODELS_ROOT / "uvr_models" / model_name,
        SHARED_MODELS_ROOT / "models" / model_name,
    ]
    for cand in candidates:
        if cand.exists() and cand.stat().st_size > 1_000_000:
            return cand

    if not allow_download:
        return None

    dest_dir = SHARED_MODELS_ROOT / "uvr_models"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_path = dest_dir / model_name
    tmp_path = dest_dir / f"{model_name}.tmp"
    emit_progress(progress_pct, f"Đang tải model {model_name} (~66 MB)...")
    try:
        req = urllib.request.Request(str(spec["url"]), headers={"User-Agent": "KaraStudioAI/1.0"})
        with urllib.request.urlopen(req, timeout=180) as resp, open(tmp_path, "wb") as out_f:
            while True:
                buf = resp.read(1024 * 512)
                if not buf:
                    break
                out_f.write(buf)
        if tmp_path.stat().st_size > 1_000_000:
            tmp_path.replace(dest_path)
            return dest_path
    except Exception:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
    return None


def resolve_mdx_model_path(project_root: Path) -> Path:
    path = resolve_uvr_model_path(project_root, "inst_hq_3", allow_download=True, progress_pct=8)
    if path is None:
        raise RuntimeError("Could not locate or download UVR-MDX-NET-Inst_HQ_3.onnx")
    return path


def stft_chunk_numpy(mix_chunk: np.ndarray, n_fft: int, hop: int, dim_f: int) -> np.ndarray:
    """Compute stereo STFT returning shape (1, 4, dim_f, dim_t) [L_re, L_im, R_re, R_im]."""
    from scipy.signal import stft

    window = np.hanning(n_fft).astype(np.float32)
    ch_specs: List[np.ndarray] = []
    for ch in range(2):
        _, _, zxx = stft(
            mix_chunk[ch],
            nperseg=n_fft,
            noverlap=n_fft - hop,
            window=window,
            boundary="zeros",
            padded=True,
            return_onesided=True,
        )
        # SciPy scales by 1 / sum(window); rescale to standard unnormalized STFT matching PyTorch
        zxx = (zxx * window.sum()).astype(np.complex64)[:dim_f, :]
        ch_specs.append(zxx.real)
        ch_specs.append(zxx.imag)
    return np.stack(ch_specs, axis=0)[np.newaxis, :, :, :]


def istft_chunk_numpy(spec_4ch: np.ndarray, n_fft: int, hop: int, target_len: int) -> np.ndarray:
    """Invert (1, 4, dim_f, dim_t) back to stereo PCM (2, target_len)."""
    from scipy.signal import istft

    n_bins = n_fft // 2 + 1
    dim_f = spec_4ch.shape[2]
    dim_t = spec_4ch.shape[3]
    window = np.hanning(n_fft).astype(np.float32)
    win_sum = float(window.sum())

    out_channels: List[np.ndarray] = []
    for ch in range(2):
        re = spec_4ch[0, ch * 2]
        im = spec_4ch[0, ch * 2 + 1]
        full = np.zeros((n_bins, dim_t), dtype=np.complex64)
        full[:dim_f, :] = (re + 1j * im) / win_sum
        _, rec = istft(
            full,
            nperseg=n_fft,
            noverlap=n_fft - hop,
            window=window,
            boundary=True,
        )
        if len(rec) < target_len:
            rec = np.pad(rec, (0, target_len - len(rec)))
        out_channels.append(rec[:target_len].astype(np.float32))
    return np.stack(out_channels, axis=0)


def select_onnx_providers() -> Tuple[List[str], str]:
    import onnxruntime as ort

    force_cpu = os.environ.get("KARAMAX_FORCE_CPU", "0").strip().lower() in ("1", "true", "yes")
    disable_cuda = os.environ.get("ORT_DISABLE_CUDA", "0").strip().lower() in ("1", "true", "yes")
    cuda_vis = os.environ.get("CUDA_VISIBLE_DEVICES", "").strip()
    if force_cpu:
        return ["CPUExecutionProvider"], "cpu"

    available = ort.get_available_providers()
    if "CUDAExecutionProvider" in available and not disable_cuda and cuda_vis != "-1":
        return ["CUDAExecutionProvider", "CPUExecutionProvider"], "cuda"
    if "DmlExecutionProvider" in available:
        return ["DmlExecutionProvider", "CPUExecutionProvider"], "directml"
    return ["CPUExecutionProvider"], "cpu"


def _create_ort_session(
    ort: Any,
    model_path: Path,
    providers: List[str],
    device_tag: str,
) -> Any:
    sess_opts = ort.SessionOptions()
    sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    if device_tag == "directml":
        sess_opts.enable_mem_pattern = False
        sess_opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return ort.InferenceSession(str(model_path), sess_options=sess_opts, providers=providers)


def run_onnx_mdx_inference(
    mix: np.ndarray,
    model_path: Path,
    mdx_config: Dict[str, Any],
    pct_start: int,
    pct_end: int,
    stage_label: str,
    session_cache: Optional[Dict[str, Any]] = None,
) -> Tuple[np.ndarray, str]:
    """
    Run chunked ONNX MDX-NET inference on stereo array (2, samples), returning primary stem.
    Includes DirectML `fixBatch` patching, `accel.json` crash watchdog (`trying -> bad`),
    chunk-0 DirectML vs CPU parity + amortization benchmark, and automatic CPU fallback.
    """
    import time
    import onnxruntime as ort
    from onnx_patcher import (
        build_hw_fingerprint,
        ensure_fixed_batch_model,
        get_user_data_dir,
        load_accel_state,
        save_accel_state,
        should_accept_gpu,
        tensors_are_close,
    )

    providers, device_tag = select_onnx_providers()
    effective_model_path = Path(model_path)
    accel_path = get_user_data_dir() / "accel.json"
    hw_key = build_hw_fingerprint(app_version="1.0.0", ort_version=getattr(ort, "__version__", "unknown"))
    accel_state: Optional[Dict[str, Any]] = None
    needs_dml_benchmark = False
    dml_open_ms = 0.0

    if device_tag == "directml":
        try:
            accel_state = load_accel_state(accel_path, hw_key)
            bad_list = accel_state.get("bad", [])
            if "dml0" in bad_list or accel_state.get("choice") == "cpu":
                providers, device_tag = ["CPUExecutionProvider"], "cpu"
            else:
                effective_model_path = ensure_fixed_batch_model(model_path)
                if accel_state.get("choice") != "dml0":
                    needs_dml_benchmark = True
                    accel_state["trying"] = "dml0"
                    save_accel_state(accel_path, accel_state)
        except Exception:
            providers, device_tag = ["CPUExecutionProvider"], "cpu"

    cache_key = f"{str(effective_model_path)}:{device_tag}"
    if session_cache is not None and cache_key in session_cache:
        session = session_cache[cache_key]
        emit_progress(pct_start, f"Reusing {stage_label} ({device_tag.upper()})...")
    else:
        emit_progress(pct_start, f"Loading {stage_label} ({device_tag.upper()})...")
        t_open = time.perf_counter()
        try:
            session = _create_ort_session(ort, effective_model_path, providers, device_tag)
            dml_open_ms = (time.perf_counter() - t_open) * 1000.0
        except Exception:
            if device_tag == "directml":
                if accel_state is not None:
                    accel_state["trying"] = None
                    if "dml0" not in accel_state.get("bad", []):
                        accel_state.setdefault("bad", []).append("dml0")
                    save_accel_state(accel_path, accel_state)
                providers, device_tag = ["CPUExecutionProvider"], "cpu"
                effective_model_path = Path(model_path)
                cache_key = f"{str(effective_model_path)}:{device_tag}"
                needs_dml_benchmark = False
                session = _create_ort_session(ort, effective_model_path, providers, device_tag)
            else:
                raise
        if session_cache is not None:
            session_cache[cache_key] = session

    # Sync actual active provider tag (ONNX Runtime can silently fall back from CUDA -> CPU)
    try:
        active_provs = session.get_providers() or []
        if device_tag == "cuda" and "CUDAExecutionProvider" not in active_provs:
            device_tag = "directml" if "DmlExecutionProvider" in active_provs else "cpu"
        elif device_tag == "directml" and "DmlExecutionProvider" not in active_provs:
            device_tag = "cpu"
    except Exception:
        pass

    inp_meta = session.get_inputs()[0]
    input_name = inp_meta.name
    inp_shape = inp_meta.shape  # typically [batch, 4, dim_f, dim_t]

    n_fft = int(mdx_config.get("mdx_n_fft_scale_set", 6144))
    hop = 1024
    dim_f = int(mdx_config.get("mdx_dim_f_set", 3072))
    dim_t = 2 ** int(mdx_config.get("mdx_dim_t_set", 8))
    compensate = float(mdx_config.get("compensate", 1.022))

    # Auto-align dim_f / dim_t directly to the ONNX graph's static tensor shape when present
    if len(inp_shape) == 4:
        if isinstance(inp_shape[2], int) and inp_shape[2] > 0:
            dim_f = int(inp_shape[2])
            if n_fft // 2 + 1 < dim_f:
                n_fft = max(6144, (dim_f * 2))
        if isinstance(inp_shape[3], int) and inp_shape[3] > 0:
            dim_t = int(inp_shape[3])

    n_samples = mix.shape[1]
    chunk_size = hop * (dim_t - 1)
    trim = n_fft // 2
    gen_size = max(hop, chunk_size - 2 * trim)
    pad = gen_size - (n_samples % gen_size) if n_samples % gen_size != 0 else 0

    mix_padded = np.concatenate(
        [
            np.zeros((2, trim), dtype=np.float32),
            mix.astype(np.float32, copy=False),
            np.zeros((2, pad + trim), dtype=np.float32),
        ],
        axis=1,
    )

    chunks: List[np.ndarray] = []
    pos = 0
    while pos < n_samples + pad:
        seg = mix_padded[:, pos : pos + chunk_size]
        if seg.shape[1] < chunk_size:
            seg = np.pad(seg, ((0, 0), (0, chunk_size - seg.shape[1])))
        chunks.append(seg)
        pos += gen_size

    total_chunks = max(1, len(chunks))
    out_segments: List[np.ndarray] = []

    def _switch_to_cpu_fallback(reason: str) -> Any:
        nonlocal session, providers, device_tag, cache_key, input_name
        if accel_state is not None:
            accel_state["trying"] = None
            if "dml0" not in accel_state.get("bad", []):
                accel_state.setdefault("bad", []).append("dml0")
            accel_state["choice"] = "cpu"
            accel_state["reason"] = reason
            save_accel_state(accel_path, accel_state)
        if session_cache is not None and cache_key in session_cache:
            session_cache.pop(cache_key, None)
        providers, device_tag = ["CPUExecutionProvider"], "cpu"
        cache_key = f"{str(model_path)}:cpu"
        if session_cache is not None and cache_key in session_cache:
            session = session_cache[cache_key]
        else:
            session = _create_ort_session(ort, Path(model_path), providers, "cpu")
            if session_cache is not None:
                session_cache[cache_key] = session
        input_name = session.get_inputs()[0].name
        emit_progress(pct_start, f"{stage_label}: DirectML fallback -> CPU ({reason})")
        return session

    for idx, chunk in enumerate(chunks):
        spec = stft_chunk_numpy(chunk, n_fft, hop, dim_f)
        if spec.shape[3] > dim_t:
            spec = spec[:, :, :, :dim_t]
        elif spec.shape[3] < dim_t:
            spec = np.pad(spec, ((0, 0), (0, 0), (0, 0), (0, dim_t - spec.shape[3])))

        if idx == 0 and device_tag == "directml" and needs_dml_benchmark:
            try:
                t_gpu = time.perf_counter()
                pred_gpu = session.run(None, {input_name: spec})[0]
                gpu_ms = (time.perf_counter() - t_gpu) * 1000.0

                cpu_sess = _create_ort_session(ort, Path(model_path), ["CPUExecutionProvider"], "cpu")
                cpu_in = cpu_sess.get_inputs()[0].name
                t_cpu = time.perf_counter()
                pred_cpu = cpu_sess.run(None, {cpu_in: spec})[0]
                cpu_ms = (time.perf_counter() - t_cpu) * 1000.0

                parity_ok = tensors_are_close(pred_gpu, pred_cpu)
                speed_ok = should_accept_gpu(dml_open_ms, gpu_ms, cpu_ms, n_chunks=max(40, total_chunks))
                if parity_ok and speed_ok:
                    pred = pred_gpu
                    if accel_state is not None:
                        accel_state["trying"] = None
                        accel_state["choice"] = "dml0"
                        accel_state["ms"] = {
                            "open_ms": round(dml_open_ms, 1),
                            "gpu_ms": round(gpu_ms, 1),
                            "cpu_ms": round(cpu_ms, 1),
                        }
                        save_accel_state(accel_path, accel_state)
                    del cpu_sess
                else:
                    reason = "parity_mismatch" if not parity_ok else "cpu_faster"
                    pred = pred_cpu
                    if session_cache is not None:
                        session_cache[f"{str(model_path)}:cpu"] = cpu_sess
                    _switch_to_cpu_fallback(reason)
            except Exception as dml_err:
                _switch_to_cpu_fallback(f"chunk0_error:{type(dml_err).__name__}")
                pred = session.run(None, {input_name: spec})[0]
        else:
            try:
                pred = session.run(None, {input_name: spec})[0]
                if device_tag == "directml" and not bool(np.all(np.isfinite(pred))):
                    _switch_to_cpu_fallback("non_finite_output")
                    pred = session.run(None, {input_name: spec})[0]
            except Exception as run_err:
                if device_tag == "directml":
                    _switch_to_cpu_fallback(f"runtime_error:{type(run_err).__name__}")
                    pred = session.run(None, {input_name: spec})[0]
                else:
                    raise

        rec = istft_chunk_numpy(pred, n_fft, hop, chunk_size)
        out_segments.append(rec[:, trim : trim + gen_size])

        if idx == 0 or idx == total_chunks - 1 or (idx + 1) % 3 == 0:
            pct = pct_start + int(((idx + 1) / total_chunks) * max(1, pct_end - pct_start))
            emit_progress(pct, f"{stage_label} ({device_tag.upper()}): {idx + 1}/{total_chunks}...")

    primary = np.concatenate(out_segments, axis=1)[:, :n_samples] * compensate
    primary = np.clip(primary, -1.0, 1.0).astype(np.float32)
    return primary, device_tag


def suppress_stereo_reverb_dsp(
    stereo_vocals: np.ndarray,
    sr: int,
    apply_spectral_gate: bool = True,
) -> np.ndarray:
    """
    Fast, zero-download Mid-Side Center-Vocal + Spectral Reverb-Tail Attenuation.
    Removes diffuse stereo reverb/delay (which lives mostly in the Side L-R channel)
    and trims high-pass/low-pass non-vocal rumble so ASR & CTC see crisp vocal onsets.
    Input: stereo (2, N) float32; Output: dry mono-centered stereo (2, N) float32.
    """
    from scipy.signal import butter, istft, sosfiltfilt, stft

    if stereo_vocals.ndim == 1:
        mid = stereo_vocals.astype(np.float32)
        side = np.zeros_like(mid)
    else:
        left = stereo_vocals[0].astype(np.float32)
        right = stereo_vocals[1].astype(np.float32)
        mid = 0.5 * (left + right)
        side = 0.5 * (left - right)

    # 1. Vocal-band conditioning (95Hz - 7600Hz) removes EDM sub-bass thump & hi-hat sizzle
    nyq = 0.5 * float(sr)
    lo = max(0.002, min(0.45, 95.0 / nyq))
    hi = max(lo + 0.05, min(0.96, 7600.0 / nyq))
    sos = butter(4, [lo, hi], btype="bandpass", output="sos")
    mid_bp = sosfiltfilt(sos, mid).astype(np.float32)
    side_bp = sosfiltfilt(sos, side).astype(np.float32)

    if not apply_spectral_gate:
        dry = np.clip(mid_bp, -1.0, 1.0).astype(np.float32)
        return np.stack([dry, dry], axis=0)

    # 2. Spectral Center-Mask (Mid-Side Wiener Gain) + Exponential Reverb-Tail Suppression
    n_fft = 2048 if sr >= 32000 else 1024
    hop = n_fft // 4
    _, _, zm = stft(mid_bp, fs=sr, nperseg=n_fft, noverlap=n_fft - hop)
    _, _, zs = stft(side_bp, fs=sr, nperseg=n_fft, noverlap=n_fft - hop)

    mag_m = np.abs(zm)
    mag_s = np.abs(zs)
    # Diffuse stereo reverb has |S| ~ |M|; dry centered lead vocal has |M| >> |S|
    pow_m = mag_m * mag_m
    pow_s = mag_s * mag_s
    center_gain = np.clip((pow_m - 1.35 * pow_s) / (pow_m + 1e-9), 0.14, 1.0)

    # Exponential late-reverb tail estimator along time axis (frames ~ 11.6ms at 44.1kHz)
    decay = 0.86
    reverb_est = np.zeros_like(pow_m)
    for t in range(1, pow_m.shape[1]):
        reverb_est[:, t] = decay * reverb_est[:, t - 1] + (1.0 - decay) * (pow_m[:, t - 1] * 0.42)
    tail_gain = np.clip((pow_m - 0.55 * reverb_est) / (pow_m + 1e-9), 0.18, 1.0)

    total_gain = np.sqrt(center_gain * tail_gain).astype(np.float32)
    zm_clean = zm * total_gain
    _, dry = istft(zm_clean, fs=sr, nperseg=n_fft, noverlap=n_fft - hop)
    n_len = len(mid_bp)
    if len(dry) < n_len:
        dry = np.pad(dry, (0, n_len - len(dry)))
    dry = np.clip(dry[:n_len], -1.0, 1.0).astype(np.float32)
    return np.stack([dry, dry], axis=0)


def write_audio_stem(
    out_path: Path,
    audio_2ch: np.ndarray,
    sr: int,
    stem_format: str = "wav",
    stem_subtype: str = "PCM_16",
) -> None:
    import soundfile as sf

    suffix = out_path.suffix.lower()
    fmt = "FLAC" if (suffix == ".flac" or (suffix not in (".wav", ".flac") and stem_format == "flac")) else "WAV"
    subtype = stem_subtype if stem_subtype in ("PCM_16", "PCM_24") else "PCM_16"
    data = audio_2ch.T
    if subtype == "PCM_16":
        data = np.clip(np.round(data * 32767.0), -32768, 32767).astype(np.int16)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out_path), data, sr, format=fmt, subtype=subtype)


def read_stereo_audio(audio_path: Path) -> Tuple[np.ndarray, int]:
    import soundfile as sf

    audio, sr = sf.read(str(audio_path), dtype="float32", always_2d=True)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    elif audio.shape[1] > 2:
        audio = audio[:, :2]
    return audio.T.astype(np.float32), int(sr)


def _should_use_roformer(vocal_engine: str) -> bool:
    mode = (vocal_engine or "auto").strip().lower()
    if mode == "mdx":
        return False
    if mode == "roformer":
        return True
    try:
        import torch

        return bool(torch.cuda.is_available())
    except Exception:
        return False


def build_dry_vocal_stem(
    source_mix: Optional[np.ndarray],
    stage1_vocals: np.ndarray,
    sr: int,
    project_root: Path,
    pct_start: int = 62,
    pct_end: int = 94,
    allow_download: bool = True,
    vocal_engine: str = "auto",
    stage1_is_roformer: bool = False,
    stage1_device: str = "",
    roformer_cache: Optional[Dict[str, Any]] = None,
    mdx_cache: Optional[Dict[str, Any]] = None,
    roformer_max_cache: int = 2,
) -> Tuple[np.ndarray, str]:
    """
    Create razor-sharp dry lead vocal (vocals_dry.wav / .flac) specifically for AI ASR & ±20ms CTC:
      - When Mel-Band RoFormer is enabled on GPU:
          1) If source_mix is available & Stage 1 was NOT RoFormer, extract direct lead vocal via
             Mel-Band RoFormer Viperx (SDR 11.43 dB).
          2) Strip neural reverb/echo via Mel-Band RoFormer De-Reverb Anvuew (SDR 19.17 dB).
      - Automatic fallback (or MDX mode):
          1) UVR-MDX-NET-Voc_FT.onnx (direct vocal) + Reverb_HQ_By_FoxJoy.onnx (de-reverb).
      - Final polish: gentle Mid-Side vocal-band conditioning + safe peak normalization.
    """
    tags: List[str] = []
    cur_vocals = stage1_vocals
    pre_dereverb_vocals = stage1_vocals
    use_roformer = _should_use_roformer(vocal_engine)
    used_neural_dereverb = False
    # Fast-CPU optimization: when Stage 1 ran on pure CPU (no CUDA/DirectML GPU), running two more
    # full ONNX passes (Voc_FT + Reverb_HQ) triples separation time (3-5 min on long remixes).
    # Reuse Stage-1 vocals + fast Mid-Side Spectral De-Reverb DSP (0.4s) for ~3x faster CPU stems.
    cpu_fast_stage2 = (
        (stage1_device == "cpu")
        and (not use_roformer)
        and (os.environ.get("KARAMAX_CPU_FULL_STAGE2", "0").strip().lower() not in ("1", "true", "yes"))
    )
    if cpu_fast_stage2:
        tags.append("cpu_fast_stage2")

    if use_roformer:
        try:
            if str(_THIS_DIR) not in sys.path:
                sys.path.insert(0, str(_THIS_DIR))
            from mel_band_roformer import resolve_roformer_checkpoint, run_mel_band_roformer_inference

            # Step 2A (RoFormer): If Stage 1 wasn't RoFormer and raw mix is available, extract SOTA lead vocal
            if source_mix is not None and not stage1_is_roformer:
                rf_voc_ckpt = resolve_roformer_checkpoint(
                    project_root,
                    SHARED_MODELS_ROOT,
                    "vocal_viperx_1143",
                    allow_download=allow_download,
                    progress_cb=emit_progress,
                    progress_pct=pct_start,
                )
                if rf_voc_ckpt is not None:
                    cur_vocals, dev = run_mel_band_roformer_inference(
                        source_mix,
                        rf_voc_ckpt,
                        "vocal_viperx_1143",
                        pct_start=pct_start,
                        pct_end=pct_start + (pct_end - pct_start) // 2,
                        stage_label="Mel-Band RoFormer Vocal (11.4dB)",
                        progress_cb=emit_progress,
                        model_cache=roformer_cache,
                        max_cached_models=roformer_max_cache,
                    )
                    pre_dereverb_vocals = cur_vocals
                    tags.append(f"roformer_voc_{dev}")
            # Step 2B below applies MIT UVR-MDX Reverb_HQ_By_FoxJoy + Mid-Side DSP de-reverb.
        except Exception as rf_err:
            emit_progress(pct_start + 1, f"RoFormer Vocal fallback -> UVR-MDX ({rf_err})")

    # Fallback / MDX Step 2A: Direct Lead Vocal Extraction (Voc_FT) when RoFormer vocal didn't run
    if not cpu_fast_stage2 and not used_neural_dereverb and source_mix is not None and not stage1_is_roformer and not any("roformer_voc" in t for t in tags):
        voc_ft_path = resolve_uvr_model_path(
            project_root, "voc_ft", allow_download=allow_download, progress_pct=pct_start
        )
        if voc_ft_path is not None:
            try:
                voc_cfg = load_mdx_config(project_root, voc_ft_path, UVR_MODELS["voc_ft"]["default_cfg"])
                voc_direct, dev = run_onnx_mdx_inference(
                    source_mix,
                    voc_ft_path,
                    voc_cfg,
                    pct_start=pct_start,
                    pct_end=pct_start + (pct_end - pct_start) // 2,
                    stage_label="UVR-Voc_FT (Tách giọng chính)",
                    session_cache=mdx_cache,
                )
                cur_vocals = np.clip(voc_direct, -1.0, 1.0).astype(np.float32)
                pre_dereverb_vocals = cur_vocals
                tags.append(f"voc_ft_{dev}")
            except Exception:
                tags.append("voc_stage1_fallback")

    # Fallback / MDX Step 2B: Neural De-Reverb (Reverb_HQ_By_FoxJoy)
    if not cpu_fast_stage2 and not used_neural_dereverb:
        reverb_pct_start = pct_start + (pct_end - pct_start) // 2 if source_mix is not None else pct_start
        reverb_path = resolve_uvr_model_path(
            project_root, "reverb_hq", allow_download=allow_download, progress_pct=reverb_pct_start
        )
        if reverb_path is not None:
            try:
                rev_cfg = load_mdx_config(project_root, reverb_path, UVR_MODELS["reverb_hq"]["default_cfg"])
                reverb_pred, dev = run_onnx_mdx_inference(
                    cur_vocals,
                    reverb_path,
                    rev_cfg,
                    pct_start=reverb_pct_start,
                    pct_end=pct_end - 2,
                    stage_label="UVR-Reverb_HQ (Khử vang/nhại)",
                    session_cache=mdx_cache,
                )
                cur_vocals = np.clip(cur_vocals - reverb_pred, -1.0, 1.0).astype(np.float32)
                used_neural_dereverb = True
                tags.append(f"dereverb_hq_{dev}")
            except Exception:
                pass

    # Step 2C: Mid-Side Center-Vocal Conditioning (lighter if neural De-Reverb ran, full spectral gate if offline)
    emit_progress(pct_end - 1, "Hoàn thiện giọng khô cho AI (Mid-Side De-Reverb)...")
    dry_vocals = suppress_stereo_reverb_dsp(
        cur_vocals, sr, apply_spectral_gate=(not used_neural_dereverb)
    )
    if not used_neural_dereverb:
        tags.append("dsp_dereverb")

    # Step 2D: Wet-Vocal Safety Rescue — if neural de-reverb erased a heavily-reverbed intro/bridge
    # singing section (>68% attenuation over >=0.45s while pre-dereverb vocal is strongly active),
    # smoothly blend back vocal-bandpassed wet singing so ASR & CTC never miss wet vocal intros.
    try:
        dry_vocals, rescued_sec = rescue_wet_erased_vocals(dry_vocals, pre_dereverb_vocals, sr=sr)
        if rescued_sec >= 0.45:
            tags.append(f"wet_rescue_{rescued_sec:.1f}s")
    except Exception:
        pass

    # Normalize dry peak gently so quiet/de-reverbed sections remain clearly audible to Whisper/Wav2Vec2
    peak = float(np.max(np.abs(dry_vocals)))
    if 1e-4 < peak < 0.85:
        dry_vocals = np.clip(dry_vocals * (0.90 / peak), -1.0, 1.0).astype(np.float32)

    return dry_vocals, "+".join(tags) if tags else "dsp_dereverb"


def separate_with_onnx_mdx(
    input_file: Path,
    inst_path: Path,
    vocal_path: Path,
    model_path: Optional[Path],
    mdx_config: Optional[Dict[str, Any]],
    dry_vocal_path: Optional[Path] = None,
    project_root: Optional[Path] = None,
    enable_dry_vocal: bool = True,
    vocal_engine: str = "auto",
    stem_format: str = "wav",
    stem_subtype: str = "PCM_16",
    roformer_cache: Optional[Dict[str, Any]] = None,
    mdx_cache: Optional[Dict[str, Any]] = None,
    roformer_max_cache: int = 2,
) -> Tuple[str, Optional[str]]:
    emit_progress(12, f"Reading source audio ({input_file.name})...")
    mix, sr = read_stereo_audio(input_file)

    stage1_end = 58 if (enable_dry_vocal and dry_vocal_path is not None) else 92
    use_roformer = _should_use_roformer(vocal_engine)
    stage1_is_roformer = False
    stage1_device = ""
    engine_tag = ""
    vocals: Optional[np.ndarray] = None
    instrumental: Optional[np.ndarray] = None

    if use_roformer and project_root is not None:
        try:
            if str(_THIS_DIR) not in sys.path:
                sys.path.insert(0, str(_THIS_DIR))
            from mel_band_roformer import resolve_roformer_checkpoint, run_mel_band_roformer_inference

            rf_ckpt = resolve_roformer_checkpoint(
                project_root,
                SHARED_MODELS_ROOT,
                "vocal_viperx_1143",
                allow_download=True,
                progress_cb=emit_progress,
                progress_pct=14,
            )
            if rf_ckpt is not None:
                vocals, dev = run_mel_band_roformer_inference(
                    mix,
                    rf_ckpt,
                    "vocal_viperx_1143",
                    pct_start=16,
                    pct_end=stage1_end,
                    stage_label="Mel-Band RoFormer Vocal (SOTA 11.4dB)",
                    progress_cb=emit_progress,
                    model_cache=roformer_cache,
                    max_cached_models=roformer_max_cache,
                )
                instrumental = np.clip(mix - vocals, -1.0, 1.0).astype(np.float32)
                stage1_is_roformer = True
                stage1_device = dev
                engine_tag = f"mel_band_roformer_viperx_1143_{dev}"
        except Exception as rf_err:
            emit_progress(16, f"RoFormer Vocal fallback -> UVR-MDX-NET ({rf_err})")

    if vocals is None or instrumental is None:
        if model_path is None and project_root is not None:
            model_path = resolve_mdx_model_path(project_root)
            mdx_config = load_mdx_config(project_root, model_path, UVR_MODELS["inst_hq_3"]["default_cfg"])
        if model_path is None or mdx_config is None:
            raise RuntimeError("Could not resolve UVR-MDX-NET fallback model")
        instrumental, device_tag = run_onnx_mdx_inference(
            mix,
            model_path,
            mdx_config,
            pct_start=16,
            pct_end=stage1_end,
            stage_label="UVR-MDX-NET Inst_HQ_3 (Tách Beat)",
            session_cache=mdx_cache,
        )
        vocals = np.clip(mix - instrumental, -1.0, 1.0).astype(np.float32)
        stage1_device = device_tag
        engine_tag = f"uvr_mdx_net_inst_hq_3_{device_tag}"

    dry_engine_tag: Optional[str] = None
    if enable_dry_vocal and dry_vocal_path is not None and project_root is not None:
        dry_vocals, dry_engine_tag = build_dry_vocal_stem(
            source_mix=mix,
            stage1_vocals=vocals,
            sr=sr,
            project_root=project_root,
            pct_start=60,
            pct_end=94,
            allow_download=True,
            vocal_engine=vocal_engine,
            stage1_is_roformer=stage1_is_roformer,
            stage1_device=stage1_device,
            roformer_cache=roformer_cache,
            mdx_cache=mdx_cache,
            roformer_max_cache=roformer_max_cache,
        )
        write_audio_stem(dry_vocal_path, dry_vocals, sr, stem_format=stem_format, stem_subtype=stem_subtype)

    emit_progress(96, f"Writing {inst_path.name} & {vocal_path.name}...")
    write_audio_stem(inst_path, instrumental, sr, stem_format=stem_format, stem_subtype=stem_subtype)
    write_audio_stem(vocal_path, vocals, sr, stem_format=stem_format, stem_subtype=stem_subtype)
    emit_progress(100, f"Separation complete ({engine_tag})!")
    return engine_tag, dry_engine_tag


def run_dereverb_only(
    vocals_input: Path,
    dry_output: Path,
    project_root: Path,
    raw_mix_input: Optional[Path] = None,
    vocal_engine: str = "auto",
    stem_format: str = "wav",
    stem_subtype: str = "PCM_16",
    roformer_cache: Optional[Dict[str, Any]] = None,
    mdx_cache: Optional[Dict[str, Any]] = None,
    roformer_max_cache: int = 2,
) -> str:
    emit_progress(10, f"Đang khử vang/nhại giọng hát ({vocals_input.name})...")
    vocals, sr = read_stereo_audio(vocals_input)
    source_mix: Optional[np.ndarray] = None
    if raw_mix_input is not None and raw_mix_input.exists():
        try:
            mix_arr, mix_sr = read_stereo_audio(raw_mix_input)
            if mix_sr == sr and abs(mix_arr.shape[1] - vocals.shape[1]) <= sr:
                min_n = min(mix_arr.shape[1], vocals.shape[1])
                source_mix = mix_arr[:, :min_n]
                vocals = vocals[:, :min_n]
        except Exception:
            source_mix = None

    dry_vocals, dry_tag = build_dry_vocal_stem(
        source_mix=source_mix,
        stage1_vocals=vocals,
        sr=sr,
        project_root=project_root,
        pct_start=15,
        pct_end=94,
        allow_download=True,
        vocal_engine=vocal_engine,
        stage1_is_roformer=False,
        roformer_cache=roformer_cache,
        mdx_cache=mdx_cache,
        roformer_max_cache=roformer_max_cache,
    )
    write_audio_stem(dry_output, dry_vocals, sr, stem_format=stem_format, stem_subtype=stem_subtype)
    emit_progress(100, f"Đã tạo giọng khô cho AI ({dry_tag})!")
    return dry_tag


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="KaraStudio AI — Mel-Band RoFormer / UVR-MDX-NET Separator & De-Reverb")
    parser.add_argument("input_audio", nargs="?", help="Path to source audio file")
    parser.add_argument("output_dir", nargs="?", help="Directory to write separated stems")
    parser.add_argument("--no-dry-vocal", action="store_true", help="Skip Stage-2 De-Reverb vocals_dry stem")
    parser.add_argument(
        "--vocal-engine",
        choices=["auto", "roformer", "mdx"],
        default="auto",
        help="Vocal & De-Reverb engine: auto (RoFormer on CUDA, MDX on CPU), roformer (SOTA), or mdx (lightweight)",
    )
    parser.add_argument(
        "--stem-format",
        choices=["wav", "flac"],
        default="wav",
        help="Output stem container format: wav (default) or flac (lossless)",
    )
    parser.add_argument(
        "--stem-subtype",
        choices=["PCM_16", "PCM_24"],
        default="PCM_16",
        help="PCM bit depth for WAV/FLAC stems (default PCM_16)",
    )
    parser.add_argument("--dereverb-only", default=None, help="Run Stage-2 De-Reverb on an existing vocals stem")
    parser.add_argument("--raw-mix", default=None, help="Optional original mix audio to pair with --dereverb-only")
    parser.add_argument("--output-dry", default=None, help="Output path for --dereverb-only vocals_dry stem")
    return parser


def run_separate_task(
    input_audio: Optional[Union[Path, str]] = None,
    output_dir: Optional[Union[Path, str]] = None,
    no_dry_vocal: bool = False,
    vocal_engine: str = "auto",
    stem_format: str = "wav",
    stem_subtype: str = "PCM_16",
    dereverb_only: Optional[Union[Path, str]] = None,
    raw_mix: Optional[Union[Path, str]] = None,
    output_dry: Optional[Union[Path, str]] = None,
    project_root: Optional[Path] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    roformer_cache: Optional[Dict[str, Any]] = None,
    mdx_cache: Optional[Dict[str, Any]] = None,
    roformer_max_cache: int = 2,
) -> Dict[str, Any]:
    proj_root = project_root or Path(
        os.environ.get("KARASTUDIO_PROJECT_ROOT") or Path(__file__).resolve().parent.parent
    )
    fmt = "flac" if str(stem_format or "wav").strip().lower() == "flac" else "wav"
    subtype = stem_subtype if stem_subtype in ("PCM_16", "PCM_24") else "PCM_16"

    with progress_callback_scope(progress_cb):
        if dereverb_only:
            voc_in = Path(dereverb_only).resolve()
            if not voc_in.exists():
                raise FileNotFoundError(f"Vocals file not found: {voc_in}")
            if output_dry:
                dry_out = Path(output_dry).resolve()
                dry_fmt = "flac" if dry_out.suffix.lower() == ".flac" else fmt
            else:
                dry_fmt = "flac" if (fmt == "flac" or voc_in.suffix.lower() == ".flac") else "wav"
                dry_out = voc_in.parent / f"vocals_dry.{dry_fmt}"
            raw_mix_p = Path(raw_mix).resolve() if raw_mix else None
            dry_tag = run_dereverb_only(
                voc_in,
                dry_out,
                proj_root,
                raw_mix_input=raw_mix_p,
                vocal_engine=vocal_engine,
                stem_format=dry_fmt,
                stem_subtype=subtype,
                roformer_cache=roformer_cache,
                mdx_cache=mdx_cache,
                roformer_max_cache=roformer_max_cache,
            )
            return {
                "status": "success",
                "vocalsDry": str(dry_out),
                "engine": dry_tag,
                "stemFormat": dry_fmt,
            }

        if not input_audio or not output_dir:
            raise ValueError("Usage: separate.py <input_audio> <output_dir> [--no-dry-vocal]")

        input_file = Path(input_audio).resolve()
        out_dir = Path(output_dir).resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        if not input_file.exists():
            raise FileNotFoundError(f"Input audio not found: {input_file}")

        use_roformer = _should_use_roformer(vocal_engine)
        model_path: Optional[Path] = None
        mdx_config: Optional[Dict[str, Any]] = None
        if not use_roformer:
            emit_progress(5, "Resolving UVR-MDX-NET model...")
            model_path = resolve_mdx_model_path(proj_root)
            mdx_config = load_mdx_config(proj_root, model_path, UVR_MODELS["inst_hq_3"]["default_cfg"])
        else:
            emit_progress(5, "Preparing Mel-Band RoFormer (GPU CUDA)...")

        inst_path = out_dir / f"instrumental.{fmt}"
        vocal_path = out_dir / f"vocals.{fmt}"
        dry_vocal_path = out_dir / f"vocals_dry.{fmt}"

        engine, dry_tag = separate_with_onnx_mdx(
            input_file,
            inst_path,
            vocal_path,
            model_path,
            mdx_config,
            dry_vocal_path=dry_vocal_path,
            project_root=proj_root,
            enable_dry_vocal=(not no_dry_vocal),
            vocal_engine=vocal_engine,
            stem_format=fmt,
            stem_subtype=subtype,
            roformer_cache=roformer_cache,
            mdx_cache=mdx_cache,
            roformer_max_cache=roformer_max_cache,
        )
        data: Dict[str, Any] = {
            "status": "success",
            "instrumental": str(inst_path),
            "vocals": str(vocal_path),
            "engine": engine,
            "stemFormat": fmt,
        }
        if (not no_dry_vocal) and dry_vocal_path.exists():
            data["vocalsDry"] = str(dry_vocal_path)
            if dry_tag:
                data["dryEngine"] = dry_tag
        return data


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    try:
        res = run_separate_task(
            input_audio=args.input_audio,
            output_dir=args.output_dir,
            no_dry_vocal=args.no_dry_vocal,
            vocal_engine=args.vocal_engine,
            stem_format=args.stem_format,
            stem_subtype=args.stem_subtype,
            dereverb_only=args.dereverb_only,
            raw_mix=args.raw_mix,
            output_dry=args.output_dry,
            progress_cb=None,
        )
        data = {k: str(v) for k, v in res.items() if k != "status"}
        emit_result(True, data=data)
        return 0
    except Exception as exc:
        import traceback

        tb_str = ""
        try:
            frames = traceback.extract_tb(exc.__traceback__)
            if frames:
                last_f = frames[-1]
                tb_str = f" ({Path(last_f.filename).name}:{last_f.lineno})"
            if isinstance(exc, SyntaxError) and getattr(exc, "filename", None):
                tb_str = f" ({exc.filename}:{exc.lineno or 0})"
            traceback.print_exc(file=sys.stderr)
        except Exception:
            pass
        emit_result(False, error=f"{exc}{tb_str}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
