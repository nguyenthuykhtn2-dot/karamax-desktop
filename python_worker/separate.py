#!/usr/bin/env python3
"""
KaraStudio AI — UVR-MDX-NET ONNX Vocal, Instrumental & Dry-Vocal (De-Reverb) Worker.
Stage 1: UVR-MDX-NET-Inst_HQ_3.onnx -> clean Karaoke Instrumental + Full Vocals.
Stage 2: UVR-MDX-NET-Voc_FT.onnx + Reverb_HQ_By_FoxJoy.onnx (+ DSP Mid-Side De-Reverb)
         -> razor-sharp dry lead vocal (vocals_dry.wav) specifically for ASR & ±20ms CTC.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes
import hashlib
import json
import math
import os
import sys
import tarfile
import threading
import urllib.request
import warnings
import zipfile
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

SPLEETER_ZIP_SHA256 = "0cda719fa38966e967c214c52f6dd1fb2e48731bc1563074036b398dccb88bc4"
SPLEETER_GITHUB_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/source-separation-models/"
    "sherpa-onnx-spleeter-2stems-fp16.tar.bz2"
)
_HANN_CACHE: Dict[Tuple[int, bool], Tuple[np.ndarray, float]] = {}
_SCIPY_SIGNAL: Any = None
_PHYS_CORES_CACHE: Optional[int] = None


def _get_scipy_signal() -> Any:
    global _SCIPY_SIGNAL
    if _SCIPY_SIGNAL is None:
        from scipy import signal as sp_sig
        _SCIPY_SIGNAL = sp_sig
    return _SCIPY_SIGNAL


def _get_hann_window(n_fft: int, sym: bool = True) -> Tuple[np.ndarray, float]:
    key = (int(n_fft), bool(sym))
    hit = _HANN_CACHE.get(key)
    if hit is not None:
        return hit
    if sym:
        win = np.hanning(n_fft).astype(np.float32)
    else:
        win = _get_scipy_signal().windows.hann(n_fft, sym=False).astype(np.float32)
    pair = (win, float(win.sum()))
    _HANN_CACHE[key] = pair
    return pair


def _detect_physical_cpu_cores() -> int:
    global _PHYS_CORES_CACHE
    if _PHYS_CORES_CACHE is not None:
        return _PHYS_CORES_CACHE
    env_t = os.environ.get("KARAMAX_CPU_THREADS", "").strip()
    if env_t.isdigit() and int(env_t) >= 1:
        _PHYS_CORES_CACHE = int(env_t)
        return _PHYS_CORES_CACHE
    logical = max(1, os.cpu_count() or 4)
    phys = 0
    if os.name == "nt":
        try:
            k32 = ctypes.windll.kernel32
            buf_len = ctypes.c_ulong(0)
            k32.GetLogicalProcessorInformation(None, ctypes.byref(buf_len))
            if buf_len.value > 0:
                buf = ctypes.create_string_buffer(buf_len.value)
                if k32.GetLogicalProcessorInformation(buf, ctypes.byref(buf_len)):
                    # SYSTEM_LOGICAL_PROCESSOR_INFORMATION is 32 bytes on x64 (Relationship DWORD at offset 8; 0 = Core)
                    stride = 32 if ctypes.sizeof(ctypes.c_void_p) == 8 else 24
                    rel_off = ctypes.sizeof(ctypes.c_void_p)
                    raw = buf.raw[: buf_len.value]
                    for off in range(0, len(raw) - stride + 1, stride):
                        if int.from_bytes(raw[off + rel_off : off + rel_off + 4], "little") == 0:
                            phys += 1
        except Exception:
            phys = 0
    if phys <= 0:
        phys = max(1, logical // 2) if logical >= 8 else logical
    # Cap at 12 threads to prevent L3 cache thrashing on hybrid P/E-core desktop CPUs
    _PHYS_CORES_CACHE = max(1, min(phys, 12))
    return _PHYS_CORES_CACHE


def resolve_spleeter_model_dir(
    project_root: Path,
    allow_download: bool = True,
    progress_pct: int = 8,
) -> Path:
    def _has_pair(d: Path) -> bool:
        return (
            (d / "vocals.fp16.onnx").is_file()
            and (d / "accompaniment.fp16.onnx").is_file()
            and (d / "vocals.fp16.onnx").stat().st_size > 15_000_000
            and (d / "accompaniment.fp16.onnx").stat().st_size > 15_000_000
        )

    for cand in [
        project_root / "models" / "spleeter_2stems",
        SHARED_MODELS_ROOT / "spleeter_2stems",
    ]:
        if _has_pair(cand):
            return cand

    if not allow_download:
        raise FileNotFoundError("Chưa cài gói model Spleeter 2-stems FP16.")

    dest_dir = SHARED_MODELS_ROOT / "spleeter_2stems"
    dest_dir.mkdir(parents=True, exist_ok=True)
    tmp_zip = dest_dir / "spleeter-2stems-fp16.zip.part"

    # Prefer fast Cloudflare R2 APAC presigned URL from runtime manifest with strict SHA-256 verification
    zip_url = ""
    expected_sha = SPLEETER_ZIP_SHA256
    api_base = (os.environ.get("KARAMAX_CLOUD_API_URL") or "https://api.karamax.vn").strip().rstrip("/")
    try:
        m_req = urllib.request.Request(f"{api_base}/v1/runtime/manifest", headers={"User-Agent": "KaramaxDesktop/1.5"})
        with urllib.request.urlopen(m_req, timeout=10) as resp:
            manifest = json.loads(resp.read().decode("utf-8"))
        for pack in (manifest.get("packs") or {}).values():
            for item in pack.get("files") or []:
                if item.get("id") == "spleeter_2stems_fp16" and item.get("url"):
                    zip_url = str(item["url"])
                    if item.get("sha256"):
                        expected_sha = str(item["sha256"]).lower()
                    break
            if zip_url:
                break
    except Exception:
        zip_url = ""

    if zip_url:
        emit_progress(progress_pct, "Đang tải Spleeter 2-stems Siêu nhanh (~35 MB, 1 lần duy nhất)...")
        try:
            hasher = hashlib.sha256()
            req = urllib.request.Request(zip_url, headers={"User-Agent": "KaramaxDesktop/1.5"})
            with urllib.request.urlopen(req, timeout=180) as resp, open(tmp_zip, "wb") as out_f:
                total = int(resp.headers.get("Content-Length") or 36366482)
                done = 0
                while True:
                    buf = resp.read(1024 * 512)
                    if not buf:
                        break
                    out_f.write(buf)
                    hasher.update(buf)
                    done += len(buf)
                    if total > 0:
                        pct = min(progress_pct + 5, progress_pct + int((done / total) * 5))
                        emit_progress(pct, f"Đang tải Spleeter Siêu nhanh: {done / 1048576:.1f}/{total / 1048576:.1f} MB...")
            if hasher.hexdigest().lower() != expected_sha:
                raise RuntimeError("SHA-256 mismatch for spleeter-2stems-fp16.zip")
            with zipfile.ZipFile(tmp_zip, "r") as zf:
                for info in zf.infolist():
                    bn = os.path.basename(info.filename)
                    if bn in ("vocals.fp16.onnx", "accompaniment.fp16.onnx", "LICENSE.txt"):
                        t_out = dest_dir / f"{bn}.tmp"
                        with zf.open(info, "r") as src_f, open(t_out, "wb") as dst_f:
                            dst_f.write(src_f.read())
                        t_out.replace(dest_dir / bn)
            if _has_pair(dest_dir):
                return dest_dir
        except Exception:
            pass
        finally:
            try:
                if tmp_zip.exists():
                    tmp_zip.unlink()
            except OSError:
                pass

    # Fallback: official k2-fsa/sherpa-onnx MIT release tarball
    tmp_tbz = dest_dir / "spleeter-2stems-fp16.tar.bz2.part"
    emit_progress(progress_pct, "Đang tải Spleeter 2-stems từ máy chủ dự phòng (~34 MB)...")
    try:
        req = urllib.request.Request(SPLEETER_GITHUB_URL, headers={"User-Agent": "KaramaxDesktop/1.5"})
        with urllib.request.urlopen(req, timeout=240) as resp, open(tmp_tbz, "wb") as out_f:
            while True:
                buf = resp.read(1024 * 512)
                if not buf:
                    break
                out_f.write(buf)
        with tarfile.open(tmp_tbz, "r:bz2") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                bn = os.path.basename(member.name)
                if bn in ("vocals.fp16.onnx", "accompaniment.fp16.onnx"):
                    src_f = tf.extractfile(member)
                    if src_f is None:
                        continue
                    t_out = dest_dir / f"{bn}.tmp"
                    with src_f, open(t_out, "wb") as dst_f:
                        dst_f.write(src_f.read())
                    t_out.replace(dest_dir / bn)
        if _has_pair(dest_dir):
            return dest_dir
    finally:
        try:
            if tmp_tbz.exists():
                tmp_tbz.unlink()
        except OSError:
            pass

    raise RuntimeError("Không thể tải gói model Spleeter 2-stems FP16. Vui lòng kiểm tra kết nối mạng.")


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


def stft_batch_numpy(mix_batch: np.ndarray, n_fft: int, hop: int, dim_f: int, dim_t: int) -> np.ndarray:
    """Vectorized stereo STFT: (B, 2, chunk_size) -> contiguous float32 (B, 4, dim_f, dim_t)."""
    sp_sig = _get_scipy_signal()
    window, win_sum = _get_hann_window(n_fft, sym=True)
    _, _, zxx = sp_sig.stft(
        mix_batch,
        nperseg=n_fft,
        noverlap=n_fft - hop,
        window=window,
        boundary="zeros",
        padded=True,
        return_onesided=True,
        axis=-1,
    )
    zxx = (zxx[:, :, :dim_f, :] * win_sum).astype(np.complex64, copy=False)
    bsz = zxx.shape[0]
    t_got = zxx.shape[3]
    out = np.zeros((bsz, 4, dim_f, dim_t), dtype=np.float32)
    t_use = min(t_got, dim_t)
    out[:, 0, :, :t_use] = zxx[:, 0, :, :t_use].real
    out[:, 1, :, :t_use] = zxx[:, 0, :, :t_use].imag
    out[:, 2, :, :t_use] = zxx[:, 1, :, :t_use].real
    out[:, 3, :, :t_use] = zxx[:, 1, :, :t_use].imag
    return out


def istft_batch_numpy(spec_batch: np.ndarray, n_fft: int, hop: int, target_len: int) -> np.ndarray:
    """Vectorized stereo ISTFT: (B, 4, dim_f, dim_t) -> float32 (B, 2, target_len)."""
    sp_sig = _get_scipy_signal()
    bsz, _, dim_f, dim_t = spec_batch.shape
    n_bins = n_fft // 2 + 1
    window, win_sum = _get_hann_window(n_fft, sym=True)
    inv_sum = np.float32(1.0 / win_sum)
    full = np.zeros((bsz, 2, n_bins, dim_t), dtype=np.complex64)
    full[:, 0, :dim_f, :].real = spec_batch[:, 0] * inv_sum
    full[:, 0, :dim_f, :].imag = spec_batch[:, 1] * inv_sum
    full[:, 1, :dim_f, :].real = spec_batch[:, 2] * inv_sum
    full[:, 1, :dim_f, :].imag = spec_batch[:, 3] * inv_sum
    _, rec = sp_sig.istft(
        full,
        nperseg=n_fft,
        noverlap=n_fft - hop,
        window=window,
        boundary=True,
        time_axis=-1,
        freq_axis=-2,
    )
    if rec.shape[-1] < target_len:
        rec = np.pad(rec, ((0, 0), (0, 0), (0, target_len - rec.shape[-1])))
    return rec[:, :, :target_len].astype(np.float32, copy=False)


def stft_chunk_numpy(mix_chunk: np.ndarray, n_fft: int, hop: int, dim_f: int, dim_t: int = 0) -> np.ndarray:
    t_target = dim_t if dim_t > 0 else (mix_chunk.shape[1] // hop + 1)
    return stft_batch_numpy(mix_chunk[np.newaxis, :, :], n_fft, hop, dim_f, t_target)


def istft_chunk_numpy(spec_4ch: np.ndarray, n_fft: int, hop: int, target_len: int) -> np.ndarray:
    return istft_batch_numpy(spec_4ch, n_fft, hop, target_len)[0]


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
    elif device_tag == "cpu":
        sess_opts.intra_op_num_threads = _detect_physical_cpu_cores()
        sess_opts.inter_op_num_threads = 1
    return ort.InferenceSession(str(model_path), sess_options=sess_opts, providers=providers)


def run_onnx_spleeter_inference(
    mix: np.ndarray,
    sr: int,
    model_dir: Path,
    pct_start: int,
    pct_end: int,
    session_cache: Optional[Dict[str, Any]] = None,
) -> Tuple[np.ndarray, np.ndarray, str]:
    """
    Ultra-fast MIT Deezer Spleeter 2-stems FP16 ONNX separation matching sherpa-onnx STFT contract
    (sample_rate=44100, n_fft=4096, hop=1024, center=False, periodic Hann, splits of 512 frames).
    Preserves crisp >11 kHz air/cymbals in instrumental via phase-coherent residual (mix - vocals).
    """
    import onnxruntime as ort

    sp_sig = _get_scipy_signal()
    orig_len = mix.shape[1]
    target_sr = 44100
    work_mix = mix.astype(np.float32, copy=False)
    if sr != target_sr and sr > 0:
        g = math.gcd(target_sr, sr)
        work_mix = sp_sig.resample_poly(work_mix, target_sr // g, sr // g, axis=-1).astype(np.float32, copy=False)

    providers, device_tag = select_onnx_providers()
    voc_path = model_dir / "vocals.fp16.onnx"
    acc_path = model_dir / "accompaniment.fp16.onnx"

    def _load_pair(provs: List[str], tag: str) -> Tuple[Any, Any, str]:
        vk = f"spleeter:{voc_path}:{tag}"
        ak = f"spleeter:{acc_path}:{tag}"
        if session_cache is not None and vk in session_cache and ak in session_cache:
            emit_progress(pct_start, f"Đang dùng lại Spleeter Siêu nhanh ({tag.upper()})...")
            return session_cache[vk], session_cache[ak], tag
        emit_progress(pct_start, f"Đang nạp Spleeter Siêu nhanh ({tag.upper()})...")
        vs = _create_ort_session(ort, voc_path, provs, tag)
        as_ = _create_ort_session(ort, acc_path, provs, tag)
        eff_tag = tag
        try:
            ap = vs.get_providers() or []
            if tag == "cuda" and "CUDAExecutionProvider" not in ap:
                eff_tag = "directml" if "DmlExecutionProvider" in ap else "cpu"
            elif tag == "directml" and "DmlExecutionProvider" not in ap:
                eff_tag = "cpu"
        except Exception:
            pass
        if session_cache is not None:
            session_cache[f"spleeter:{voc_path}:{eff_tag}"] = vs
            session_cache[f"spleeter:{acc_path}:{eff_tag}"] = as_
        return vs, as_, eff_tag

    try:
        voc_sess, acc_sess, device_tag = _load_pair(providers, device_tag)
    except Exception:
        if device_tag != "cpu":
            voc_sess, acc_sess, device_tag = _load_pair(["CPUExecutionProvider"], "cpu")
        else:
            raise

    n_fft = 4096
    hop = 1024
    edge_pad = n_fft - hop
    n_bins_model = 1024
    split_frames = 512
    work_len = work_mix.shape[1]
    mix_pad = np.pad(work_mix, ((0, 0), (edge_pad, edge_pad)), mode="reflect" if work_len > edge_pad else "constant")
    window, win_sum = _get_hann_window(n_fft, sym=False)
    _, _, zxx = sp_sig.stft(
        mix_pad,
        nperseg=n_fft,
        noverlap=n_fft - hop,
        window=window,
        boundary=None,
        padded=True,
        return_onesided=True,
        axis=-1,
    )
    zxx = (zxx * win_sum).astype(np.complex64, copy=False)  # (2, 2049, orig_frames)
    orig_frames = zxx.shape[2]
    rem = orig_frames % split_frames
    pad_frames = (split_frames - rem) if rem != 0 else 0
    total_frames = orig_frames + pad_frames
    num_splits = total_frames // split_frames

    mag = np.zeros((2, total_frames, n_bins_model), dtype=np.float32)
    mag[:, :orig_frames, :] = np.abs(zxx[:, :n_bins_model, :]).transpose(0, 2, 1)
    mag_splits = mag.reshape(2, num_splits, split_frames, n_bins_model)

    v_out = np.empty_like(mag_splits)
    a_out = np.empty_like(mag_splits)
    v_in_name = voc_sess.get_inputs()[0].name
    a_in_name = acc_sess.get_inputs()[0].name

    k = 0
    while k < num_splits:
        chunk = np.ascontiguousarray(mag_splits[:, k : k + 1, :, :])
        try:
            vp = voc_sess.run(None, {v_in_name: chunk})[0]
            ap = acc_sess.run(None, {a_in_name: chunk})[0]
            if device_tag != "cpu" and not (np.all(np.isfinite(vp)) and np.all(np.isfinite(ap))):
                raise RuntimeError("Non-finite Spleeter GPU output")
        except Exception:
            if device_tag != "cpu":
                voc_sess, acc_sess, device_tag = _load_pair(["CPUExecutionProvider"], "cpu")
                v_in_name = voc_sess.get_inputs()[0].name
                a_in_name = acc_sess.get_inputs()[0].name
                k = 0
                continue
            raise
        v_out[:, k : k + 1, :, :] = vp
        a_out[:, k : k + 1, :, :] = ap
        k += 1
        pct = pct_start + int((k / max(1, num_splits)) * max(1, pct_end - pct_start))
        emit_progress(pct, f"Spleeter Siêu nhanh ({device_tag.upper()}): {k}/{num_splits}...")

    v2 = v_out.reshape(2, total_frames, n_bins_model)[:, :orig_frames, :] ** 2
    a2 = a_out.reshape(2, total_frames, n_bins_model)[:, :orig_frames, :] ** 2
    mask_v = (v2 + 0.5e-10) / (v2 + a2 + 1e-10)

    z_voc = np.zeros_like(zxx)
    z_voc[:, :n_bins_model, :] = (zxx[:, :n_bins_model, :] * mask_v.transpose(0, 2, 1)) * np.float32(1.0 / win_sum)
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="NOLA condition failed", category=UserWarning)
        _, rec_voc = sp_sig.istft(
            z_voc,
            nperseg=n_fft,
            noverlap=n_fft - hop,
            window=window,
            boundary=False,
            input_onesided=True,
            time_axis=-1,
            freq_axis=-2,
        )
    if rec_voc.shape[1] < edge_pad + work_len:
        rec_voc = np.pad(rec_voc, ((0, 0), (0, edge_pad + work_len - rec_voc.shape[1])))
    vocals = rec_voc[:, edge_pad : edge_pad + work_len].astype(np.float32, copy=False)
    if sr != target_sr and sr > 0:
        g = math.gcd(sr, target_sr)
        vocals = sp_sig.resample_poly(vocals, sr // g, target_sr // g, axis=-1).astype(np.float32, copy=False)
        if vocals.shape[1] < orig_len:
            vocals = np.pad(vocals, ((0, 0), (0, orig_len - vocals.shape[1])))
        vocals = vocals[:, :orig_len]
    vocals = np.clip(vocals, -1.0, 1.0).astype(np.float32, copy=False)
    instrumental = np.clip(mix.astype(np.float32, copy=False) - vocals, -1.0, 1.0).astype(np.float32, copy=False)
    return instrumental, vocals, device_tag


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

    dynamic_batch = not (len(inp_shape) >= 1 and isinstance(inp_shape[0], int) and inp_shape[0] > 0)
    batch_size = 1
    if device_tag == "cuda" and dynamic_batch:
        env_mb = os.environ.get("KARAMAX_MDX_CUDA_BATCH", "").strip()
        batch_size = max(1, min(8, int(env_mb))) if env_mb.isdigit() else 1

    def _prep_batch(start_i: int, bs: int) -> np.ndarray:
        arr = np.stack(chunks[start_i : start_i + bs], axis=0)
        return stft_batch_numpy(arr, n_fft, hop, dim_f, dim_t)

    idx = 0
    with ThreadPoolExecutor(max_workers=1) as prefetch_pool:
        next_fut = prefetch_pool.submit(_prep_batch, 0, batch_size) if total_chunks > 0 else None
        next_meta = (0, batch_size)
        while idx < len(chunks):
            cur_bs = min(batch_size, len(chunks) - idx)
            if next_fut is not None and next_meta == (idx, cur_bs):
                spec = next_fut.result()
            else:
                spec = _prep_batch(idx, cur_bs)
            nxt_idx = idx + cur_bs
            if nxt_idx < len(chunks):
                nxt_bs = min(batch_size, len(chunks) - nxt_idx)
                next_fut = prefetch_pool.submit(_prep_batch, nxt_idx, nxt_bs)
                next_meta = (nxt_idx, nxt_bs)
            else:
                next_fut = None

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
                    if device_tag == "cuda" and cur_bs > 1:
                        batch_size = 1
                        continue
                    if device_tag == "directml":
                        _switch_to_cpu_fallback(f"runtime_error:{type(run_err).__name__}")
                        pred = session.run(None, {input_name: spec})[0]
                    else:
                        raise

            rec_batch = istft_batch_numpy(pred, n_fft, hop, chunk_size)
            for b_i in range(cur_bs):
                out_segments.append(rec_batch[b_i, :, trim : trim + gen_size])

            done_cnt = idx + cur_bs
            if idx == 0 or done_cnt >= total_chunks or (done_cnt % max(3, cur_bs)) == 0:
                pct = pct_start + int((done_cnt / total_chunks) * max(1, pct_end - pct_start))
                emit_progress(pct, f"{stage_label} ({device_tag.upper()}): {done_cnt}/{total_chunks}...")
            idx = done_cnt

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
    if mode in ("mdx", "spleeter"):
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
    # Fast 1-pass Stage 2: on CPU, DirectML (iGPU / lightweight NVIDIA pack), or explicit Spleeter
    # ultra-fast mode, skip 2 extra full ONNX passes (Voc_FT + Reverb_HQ) and reuse Stage-1 vocals
    # + Mid-Side Spectral De-Reverb DSP (0.4s) for ~2.5-3x faster separation.
    force_full_stage2 = (
        os.environ.get("KARAMAX_FULL_STAGE2", "0").strip().lower() in ("1", "true", "yes")
        or os.environ.get("KARAMAX_CPU_FULL_STAGE2", "0").strip().lower() in ("1", "true", "yes")
    )
    is_spleeter = (vocal_engine or "").strip().lower() == "spleeter"
    cpu_fast_stage2 = is_spleeter or (
        (stage1_device in ("cpu", "directml"))
        and (not use_roformer)
        and (not force_full_stage2)
    )
    if cpu_fast_stage2:
        tags.append("spleeter_fast_stage2" if is_spleeter else f"{stage1_device}_fast_stage2")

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
    use_spleeter = (vocal_engine or "").strip().lower() == "spleeter"
    use_roformer = _should_use_roformer(vocal_engine)
    stage1_is_roformer = False
    stage1_device = ""
    engine_tag = ""
    vocals: Optional[np.ndarray] = None
    instrumental: Optional[np.ndarray] = None

    if use_spleeter and project_root is not None:
        sp_dir = resolve_spleeter_model_dir(project_root, allow_download=True, progress_pct=13)
        instrumental, vocals, device_tag = run_onnx_spleeter_inference(
            mix,
            sr,
            sp_dir,
            pct_start=16,
            pct_end=90 if enable_dry_vocal else stage1_end,
            session_cache=mdx_cache,
        )
        stage1_device = device_tag
        engine_tag = f"spleeter_2stems_fp16_{device_tag}"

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

    dry_vocals: Optional[np.ndarray] = None
    dry_engine_tag: Optional[str] = None
    if enable_dry_vocal and dry_vocal_path is not None and project_root is not None:
        dry_vocals, dry_engine_tag = build_dry_vocal_stem(
            source_mix=mix,
            stage1_vocals=vocals,
            sr=sr,
            project_root=project_root,
            pct_start=90 if use_spleeter else 60,
            pct_end=94,
            allow_download=True,
            vocal_engine=vocal_engine,
            stage1_is_roformer=stage1_is_roformer,
            stage1_device=stage1_device,
            roformer_cache=roformer_cache,
            mdx_cache=mdx_cache,
            roformer_max_cache=roformer_max_cache,
        )

    emit_progress(96, f"Writing {inst_path.name} & {vocal_path.name}...")
    write_jobs: List[Tuple[Path, np.ndarray]] = [(inst_path, instrumental), (vocal_path, vocals)]
    if dry_vocals is not None and dry_vocal_path is not None:
        write_jobs.append((dry_vocal_path, dry_vocals))
    with ThreadPoolExecutor(max_workers=len(write_jobs)) as io_pool:
        futs = [
            io_pool.submit(write_audio_stem, p, arr, sr, stem_format=stem_format, stem_subtype=stem_subtype)
            for p, arr in write_jobs
        ]
        for fut in futs:
            fut.result()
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
        choices=["auto", "roformer", "mdx", "spleeter"],
        default="auto",
        help="Vocal engine: auto (RoFormer on CUDA, MDX on DirectML/CPU), roformer (SOTA), mdx (balanced), or spleeter (ultra-fast MIT)",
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
    parser.add_argument("--daemon", action="store_true", help="Run persistent warm JSON-RPC loop over stdio")
    parser.add_argument("--idle-timeout", type=float, default=300.0, help="Idle exit timeout in seconds for --daemon mode")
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

        use_spleeter = (vocal_engine or "").strip().lower() == "spleeter"
        use_roformer = _should_use_roformer(vocal_engine)
        model_path: Optional[Path] = None
        mdx_config: Optional[Dict[str, Any]] = None
        if use_spleeter:
            emit_progress(5, "Đang chuẩn bị Spleeter 2-stems Siêu nhanh...")
        elif not use_roformer:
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


def _run_separate_daemon_loop(idle_timeout_sec: float = 300.0) -> int:
    """Warm local JSON-RPC worker compatible with PythonDaemonManager (keeps ONNX/RoFormer sessions hot)."""
    rpc_out = sys.stdout
    write_lock = threading.Lock()
    sys.stdout = sys.stderr
    roformer_cache: Dict[str, Any] = {}
    mdx_cache: Dict[str, Any] = {}
    parser = build_arg_parser()

    def _send(obj: Dict[str, Any]) -> None:
        line = json.dumps(obj, ensure_ascii=False) + "\n"
        with write_lock:
            rpc_out.write(line)
            rpc_out.flush()

    timeout_val = float(idle_timeout_sec) if (idle_timeout_sec and idle_timeout_sec > 0) else 0.0
    raw_in = getattr(sys.stdin, "buffer", sys.stdin)

    while True:
        # Read stdin strictly on the main thread (never overlap a blocked ReadFile(stdin) thread
        # with Windows OpenBLAS/libgfortran DllMain initialization when importing scipy/onnxruntime).
        idle_timer: Optional[threading.Timer] = None
        if timeout_val > 0:
            idle_timer = threading.Timer(timeout_val, lambda: os._exit(0))
            idle_timer.daemon = True
            idle_timer.start()
        try:
            raw = raw_in.readline()
        finally:
            if idle_timer is not None:
                idle_timer.cancel()
        if not raw:
            break
        raw_line = raw.decode("utf-8", errors="replace") if isinstance(raw, (bytes, bytearray)) else raw
        trimmed = raw_line.strip()
        if not trimmed:
            continue
        req_id = None
        try:
            msg = json.loads(trimmed)
            req_id = msg.get("id")
            method = str(msg.get("method") or "")
            params = msg.get("params") or {}
            if method == "ping":
                _send({"jsonrpc": "2.0", "id": req_id, "result": {"ok": True}})
                continue
            if method == "shutdown":
                _send({"jsonrpc": "2.0", "id": req_id, "result": {"ok": True}})
                break
            if method not in ("separate", "dereverb"):
                _send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Unsupported method: {method}"}})
                continue
            cli_args = [str(a) for a in (params.get("args") or [])]
            parsed = parser.parse_args(cli_args)

            def _on_prog(pct: int, text: str, _rid: Any = req_id) -> None:
                _send({"jsonrpc": "2.0", "method": "progress", "params": {"id": _rid, "progress": pct, "message": text}})

            res = run_separate_task(
                input_audio=parsed.input_audio,
                output_dir=parsed.output_dir,
                no_dry_vocal=parsed.no_dry_vocal,
                vocal_engine=parsed.vocal_engine,
                stem_format=parsed.stem_format,
                stem_subtype=parsed.stem_subtype,
                dereverb_only=parsed.dereverb_only,
                raw_mix=parsed.raw_mix,
                output_dry=parsed.output_dry,
                progress_cb=_on_prog,
                roformer_cache=roformer_cache,
                mdx_cache=mdx_cache,
                roformer_max_cache=1,
            )
            _send({"jsonrpc": "2.0", "id": req_id, "result": {k: str(v) for k, v in res.items() if k != "status"}})
        except SystemExit as se:
            _send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": f"Invalid arguments (exit={se.code})"}})
        except Exception as exc:
            _send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32000, "message": str(exc)}})
    return 0


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()
    if args.daemon:
        return _run_separate_daemon_loop(args.idle_timeout)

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
