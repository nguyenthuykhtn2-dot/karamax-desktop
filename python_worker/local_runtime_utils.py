#!/usr/bin/env python3
"""
Karamax — Standalone Local Runtime Bootstrap, Progress & Wet-Vocal Rescue Utilities.
Shipped with the commercial desktop client alongside separate.py, mel_band_roformer.py,
and onnx_patcher.py (zero dependency on cloud/brain CTC modules).
"""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
import json
import os
from pathlib import Path
import sys
from typing import Any, Callable, Iterator, List, Optional, Tuple


_DLL_DIRS_REGISTERED: set[str] = set()


def _site_package_priority(path_str: str) -> int:
    norm = path_str.replace("\\", "/").lower().rstrip("/")
    if "ort_directml_site_packages" in norm:
        return -1
    if "python_runtime/site_packages" in norm or norm.endswith("python_runtime/site_packages"):
        return 0
    if norm.endswith("/omnivoice") or norm == "omnivoice":
        return 2
    if "omnivoice_site_packages" in norm:
        return 3
    if "vieneu" in norm:
        return 5
    return 4


def _has_cuda_ort_installed(shared_root: Path) -> bool:
    capi_dir = shared_root / "python_runtime" / "site_packages" / "onnxruntime" / "capi"
    return (capi_dir / "onnxruntime_providers_cuda.dll").is_file()


def _has_nvidia_gpu_fast() -> bool:
    if os.environ.get("KARASTUDIO_FORCE_DIRECTML", "").strip() in ("1", "true", "yes"):
        return False
    gpu_fp = os.environ.get("KARASTUDIO_GPU_FINGERPRINT", "").lower()
    if "10de:" in gpu_fp:
        return True
    try:
        import shutil
        return bool(shutil.which("nvidia-smi"))
    except Exception:
        return False


def bootstrap_runtime_paths() -> Path:
    """
    Extend sys.path and Windows DLL search directories for embedded/shared Python 3.11.
    Always enforces the safe priority order:
      0. (Optional, non-CUDA hosts only) ort_directml_site_packages (onnxruntime-directml)
      1. python_runtime/site_packages (onnxruntime_gpu 1.23.2, faster_whisper, ctranslate2)
      2. omnivoice (torch 2.8.0+cu128, torchaudio)
      3. omnivoice/omnivoice_site_packages (transformers 5.3.0, tokenizers 0.22.2)
      4. VieNeu/site_packages (scipy, librosa fallback — NEVER shadows onnxruntime or tokenizers)
    """
    local_app_data = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    shared_root = Path(
        os.environ.get("KARASTUDIO_MODELS_DIR")
        or (
            Path(local_app_data) / "aitudonghoa" / "shared_models"
            if (Path(local_app_data) / "aitudonghoa" / "shared_models").exists()
            else Path(local_app_data) / "KaraStudioAI" / "models"
        )
    )

    extra_env = os.environ.get("KARASTUDIO_EXTRA_SITE_PACKAGES", "")
    raw_candidates = [p for p in extra_env.split(os.pathsep) if p] if extra_env else []
    default_candidates: List[str] = []
    dml_sp = shared_root / "ort_directml_site_packages"
    if dml_sp.is_dir() and (not _has_nvidia_gpu_fast() or not _has_cuda_ort_installed(shared_root)):
        default_candidates.append(str(dml_sp))
    default_candidates.append(str(shared_root / "python_runtime" / "site_packages"))
    default_candidates.extend([
        str(shared_root / "omnivoice"),
        str(shared_root / "omnivoice" / "omnivoice_site_packages"),
        str(shared_root / "VieNeu" / "site_packages"),
    ])

    merged: List[str] = []
    seen_norm: set[str] = set()
    for p in raw_candidates + default_candidates:
        if not p or not os.path.isdir(p):
            continue
        norm = os.path.normcase(os.path.abspath(p))
        if norm not in seen_norm:
            seen_norm.add(norm)
            merged.append(p)

    ordered = sorted(merged, key=_site_package_priority)

    managed_norms = {os.path.normcase(os.path.abspath(p)) for p in ordered}
    roaming_py = os.path.normcase(os.path.abspath(os.path.join(os.environ.get("APPDATA") or "", "Python"))) if os.environ.get("APPDATA") else ""
    sys.path[:] = [
        entry
        for entry in sys.path
        if os.path.normcase(os.path.abspath(entry or ".")) not in managed_norms
        and not (roaming_py and os.path.normcase(os.path.abspath(entry or ".")).startswith(roaming_py))
    ]
    for sp in reversed(ordered):
        sys.path.insert(0, sp)

    worker_dir = str(Path(__file__).resolve().parent)
    worker_norm = os.path.normcase(os.path.abspath(worker_dir))
    sys.path[:] = [
        entry
        for entry in sys.path
        if os.path.normcase(os.path.abspath(entry or ".")) != worker_norm
    ]
    sys.path.insert(0, worker_dir)

    if sys.platform == "win32" and hasattr(os, "add_dll_directory"):
        py_ort_capi = shared_root / "python_runtime" / "site_packages" / "onnxruntime" / "capi"
        vieneu_ort_capi = shared_root / "VieNeu" / "site_packages" / "onnxruntime" / "capi"
        dll_dirs: List[Path] = [
            shared_root / "omnivoice" / "torch" / "lib",
            shared_root / "omnivoice" / "torch" / "bin",
        ]
        if py_ort_capi.is_dir():
            dll_dirs.append(py_ort_capi)
        elif vieneu_ort_capi.is_dir():
            dll_dirs.append(vieneu_ort_capi)

        managed_path_norms = {os.path.normcase(os.path.abspath(str(p))) for p in dll_dirs}
        if py_ort_capi.is_dir():
            managed_path_norms.add(os.path.normcase(os.path.abspath(str(vieneu_ort_capi))))

        existing_path = os.environ.get("PATH", "")
        path_parts: List[str] = []
        seen_path_norms: set[str] = set()
        for p in existing_path.split(os.pathsep):
            if not p:
                continue
            p_norm = os.path.normcase(os.path.abspath(p))
            if p_norm in managed_path_norms or p_norm in seen_path_norms:
                continue
            seen_path_norms.add(p_norm)
            path_parts.append(p)

        for d in reversed(dll_dirs):
            if not d.is_dir():
                continue
            d_str = str(d)
            d_norm = os.path.normcase(os.path.abspath(d_str))
            if d_norm not in _DLL_DIRS_REGISTERED:
                try:
                    os.add_dll_directory(d_str)
                    _DLL_DIRS_REGISTERED.add(d_norm)
                except OSError:
                    pass
            path_parts.insert(0, d_str)
        os.environ["PATH"] = os.pathsep.join(path_parts)

    hf_cache = shared_root / "hf_cache"
    if hf_cache.exists():
        os.environ.setdefault("HF_HOME", str(hf_cache))

    return shared_root


SHARED_MODELS_ROOT = bootstrap_runtime_paths()

_PROGRESS_CB_VAR: ContextVar[Optional[Callable[[int, str], None]]] = ContextVar(
    "karastudio_progress_cb", default=None
)
_GLOBAL_PROGRESS_CB: Optional[Callable[[int, str], None]] = None


def set_progress_callback(cb: Optional[Callable[[int, str], None]]) -> Optional[Callable[[int, str], None]]:
    """Set global/context progress callback; returns the previous callback."""
    global _GLOBAL_PROGRESS_CB
    prev = _PROGRESS_CB_VAR.get() or _GLOBAL_PROGRESS_CB
    _GLOBAL_PROGRESS_CB = cb
    _PROGRESS_CB_VAR.set(cb)
    return prev


set_progress_emitter = set_progress_callback


@contextmanager
def progress_callback_scope(cb: Optional[Callable[[int, str], None]]) -> Iterator[None]:
    """Temporarily route emit_progress(...) calls to `cb` safely via ContextVar without mutating global state."""
    if cb is None:
        yield
        return
    token = _PROGRESS_CB_VAR.set(cb)
    try:
        yield
    finally:
        _PROGRESS_CB_VAR.reset(token)


def emit_progress(percent: int, message: str) -> None:
    cb = _PROGRESS_CB_VAR.get()
    if cb is None:
        cb = _GLOBAL_PROGRESS_CB
    if cb is not None:
        cb(int(percent), str(message))
        return
    print(json.dumps({"progress": int(percent), "message": message}, ensure_ascii=False), flush=True)


def _fast_vocal_rms_10ms(mono: Any, sr: int) -> Tuple[Any, float]:
    """Vectorized 10ms vocal-band (220Hz-3800Hz) RMS envelope for fast wet-vs-dry comparison."""
    import numpy as np
    from scipy.signal import butter, sosfiltfilt

    hop = max(80, int(round(sr * 0.01)))
    hop_sec = hop / float(sr)
    y = np.asarray(mono, dtype=np.float32).reshape(-1)
    if len(y) < hop * 4:
        return np.zeros(1, dtype=np.float32), hop_sec

    nyq = 0.5 * float(sr)
    lo = max(0.002, min(0.45, 220.0 / nyq))
    hi = max(lo + 0.05, min(0.96, 3800.0 / nyq))
    sos = butter(4, [lo, hi], btype="bandpass", output="sos")
    filt = sosfiltfilt(sos, y).astype(np.float32)

    n_frames = max(1, len(filt) // hop)
    sq = filt[: n_frames * hop].reshape(n_frames, hop)
    rms = np.sqrt(np.mean(sq * sq, axis=1) + 1e-12).astype(np.float32)
    kernel = np.ones(3, dtype=np.float32) / 3.0
    rms = np.convolve(rms, kernel, mode="same").astype(np.float32)
    return rms, hop_sec


def rescue_wet_erased_vocals(
    dry_audio: Any,
    wet_audio: Any,
    sr: int = 16000,
    min_run_sec: float = 0.28,
) -> Tuple[Any, float]:
    """
    Safeguard against neural de-reverb erasing 100%-wet heavily-reverbed or telephone/radio-filtered
    singing sections (such as dreamy remix intros, bridges, or bandpass vocal effects). Compares
    300ms-smoothed vocal-band RMS of dry vs pre-dereverb wet vocals and smoothly restores
    vocal-bandpassed wet audio ONLY on passages (>= 0.28s) where wet singing is clearly active
    (>= 14% p95) yet de-reverb attenuated dry vocals by > 64%. Normal dry sections stay untouched.
    Supports mono (N,) or stereo (2, N) float32 arrays.
    """
    import numpy as np
    from scipy.signal import butter, sosfiltfilt

    is_stereo = dry_audio.ndim == 2
    n_len = min(dry_audio.shape[-1], wet_audio.shape[-1])
    if n_len < int(sr * 0.6):
        return dry_audio, 0.0

    dry_mono = (
        0.5 * (dry_audio[0, :n_len] + dry_audio[1, :n_len])
        if is_stereo
        else dry_audio[:n_len]
    )
    wet_mono = (
        0.5 * (wet_audio[0, :n_len] + wet_audio[1, :n_len])
        if wet_audio.ndim == 2
        else wet_audio[:n_len]
    )

    rms_dry, hop_sec = _fast_vocal_rms_10ms(dry_mono, sr)
    rms_wet, _ = _fast_vocal_rms_10ms(wet_mono, sr)
    m = min(len(rms_dry), len(rms_wet))
    if m < 60:
        return dry_audio, 0.0
    rms_dry = rms_dry[:m]
    rms_wet = rms_wet[:m]

    wet_p95 = float(np.percentile(rms_wet, 95))
    if wet_p95 < 1e-4:
        return dry_audio, 0.0

    k_len = max(8, int(round(0.30 / hop_sec)))
    kern = np.ones(k_len, dtype=np.float32) / float(k_len)
    sm_wet = np.convolve(rms_wet, kern, mode="same")
    sm_dry = np.convolve(rms_dry, kern, mode="same")

    raw_erased = (sm_wet >= wet_p95 * 0.14) & (sm_dry < sm_wet * 0.36)
    if not np.any(raw_erased):
        return dry_audio, 0.0

    min_run_f = max(10, int(round(min_run_sec / hop_sec)))
    erased = np.zeros(m, dtype=bool)
    run_st = -1
    for i in range(m + 1):
        flag = bool(raw_erased[i]) if i < m else False
        if flag and run_st < 0:
            run_st = i
        elif not flag and run_st >= 0:
            if (i - run_st) >= min_run_f:
                erased[run_st:i] = True
            run_st = -1

    rescued_sec = float(np.sum(erased)) * hop_sec
    if rescued_sec < min_run_sec:
        return dry_audio, 0.0

    sm_win = max(5, int(round(0.25 / hop_sec)))
    blend_f = np.convolve(
        erased.astype(np.float32),
        np.ones(sm_win, dtype=np.float32) / float(sm_win),
        mode="same",
    )
    blend_f = np.clip(blend_f * 1.15, 0.0, 0.85)

    nyq = 0.5 * float(sr)
    lo = max(0.002, min(0.45, 100.0 / nyq))
    hi = max(lo + 0.05, min(0.96, 7200.0 / nyq))
    sos = butter(4, [lo, hi], btype="bandpass", output="sos")
    wet_bp_mono = sosfiltfilt(sos, wet_mono.astype(np.float32)).astype(np.float32)

    t_frames = np.arange(m, dtype=np.float32) * (hop_sec * float(sr))
    t_samps = np.arange(n_len, dtype=np.float32)
    blend_s = np.interp(t_samps, t_frames, blend_f).astype(np.float32)

    if is_stereo:
        out = dry_audio.astype(np.float32, copy=True)
        for ch in range(out.shape[0]):
            out[ch, :n_len] = np.clip(
                out[ch, :n_len] * (1.0 - 0.35 * blend_s) + wet_bp_mono * blend_s,
                -1.0,
                1.0,
            )
        return out, rescued_sec

    out_mono = dry_audio.astype(np.float32, copy=True)
    out_mono[:n_len] = np.clip(
        out_mono[:n_len] * (1.0 - 0.35 * blend_s) + wet_bp_mono * blend_s,
        -1.0,
        1.0,
    )
    return out_mono, rescued_sec
