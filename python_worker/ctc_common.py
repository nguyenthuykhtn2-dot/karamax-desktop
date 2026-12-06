#!/usr/bin/env python3
"""
KaraStudio AI — Shared CTC Runtime, Audio Utilities, and Model Cache.
Centralizes:
  1) Deterministic sys.path & Windows DLL search ordering (fixing VieNeu vs python_runtime/omnivoice shadowing).
  2) Thread/Context-safe progress emission (supporting CLI stdout and ai_daemon JSON-RPC notifications).
  3) Single-instance VRAM cache for Wav2Vec2-VN / Meta MMS_FA shared by ctc_forced_align & ctc_phrase_spotter.
  4) Shared CTC emissions, 10ms vocal RMS, tokenization, and Timing Precision Engine v2 functions.
"""

from contextlib import contextmanager
from contextvars import ContextVar
import gc
from math import gcd
import json
import os
from pathlib import Path
import re
import sys
import threading
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple, Union
import unicodedata


_DLL_DIRS_REGISTERED: set[str] = set()


def _site_package_priority(path_str: str) -> int:
    norm = path_str.replace("\\", "/").lower().rstrip("/")
    if "ort_directml_site_packages" in norm:
        return -1
    if "python_runtime/site_packages" in norm or norm.endswith("python_runtime/site_packages"):
        return 0
    if "sherpa_site_packages" in norm:
        return 1
    if norm.endswith("/omnivoice") or norm == "omnivoice":
        return 2
    if "omnivoice_site_packages" in norm:
        return 3
    if "vieneu" in norm:
        return 5
    return 4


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
      2. (Optional) sherpa_site_packages (sherpa-onnx Zipformer-vi CPU fallback)
      3. omnivoice (torch 2.8.0+cu128, torchaudio)
      4. omnivoice/omnivoice_site_packages (transformers 5.3.0, tokenizers 0.22.2)
      5. VieNeu/site_packages (scipy, librosa fallback — NEVER shadows onnxruntime or tokenizers)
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
    if dml_sp.is_dir() and not _has_nvidia_gpu_fast():
        default_candidates.append(str(dml_sp))
    default_candidates.append(str(shared_root / "python_runtime" / "site_packages"))
    sherpa_sp = shared_root / "sherpa_site_packages"
    if sherpa_sp.is_dir():
        default_candidates.append(str(sherpa_sp))
    default_candidates.extend([
        str(shared_root / "omnivoice"),
        str(shared_root / "omnivoice" / "omnivoice_site_packages"),
        str(shared_root / "VieNeu" / "site_packages"),
    ])

    # Merge env candidates + default candidates, deduplicate, and enforce deterministic priority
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

    # Remove existing entries for managed dirs so VieNeu can never stay ahead of python_runtime/omnivoice
    managed_norms = {os.path.normcase(os.path.abspath(p)) for p in ordered}
    sys.path[:] = [
        entry
        for entry in sys.path
        if os.path.normcase(os.path.abspath(entry or ".")) not in managed_norms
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

        # Insert in reverse priority order so highest-priority dir ends up first in PATH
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

import numpy as np  # noqa: E402


CJK_SPLIT_RE = re.compile(r"([\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF])")
VI_DIACRITIC_RE = re.compile(
    r"[ăâđêôơưĂÂĐÊÔƠƯáàảãạấầẩẫậắằẳẵặéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]",
    re.UNICODE,
)
WAV2VEC2_VI_REPO = os.environ.get(
    "KARASTUDIO_WAV2VEC2_VI_REPO",
    "avtanh/wav2vec2-large-xls-r-300m-vietnamese-cv11.0-colab",
)
WAV2VEC2_EN_REPO = os.environ.get(
    "KARASTUDIO_WAV2VEC2_EN_REPO",
    "facebook/wav2vec2-base-960h",
)
LYRIC_ALIGN_VI_REPO = "nguyenvulebinh/lyric-alignment"
VI_CTC_ENGINES = ("wav2vec2_vi", "lyric_align_vi")
CUSTOM_MODELS_CFG_PATH = Path(__file__).resolve().parent / "custom_trained_models.json"


def get_custom_trained_models_cfg() -> Dict[str, Any]:
    """Reads custom_trained_models.json dynamically so user can hot-toggle custom trained models."""
    if not CUSTOM_MODELS_CFG_PATH.exists():
        return {"enabled": False}
    try:
        data = json.loads(CUSTOM_MODELS_CFG_PATH.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {"enabled": False}
    except Exception:
        return {"enabled": False}


def is_vi_ctc_engine(engine_tag: str) -> bool:
    return str(engine_tag or "").strip().lower() in VI_CTC_ENGINES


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


def _fast_vocal_rms_10ms(mono: np.ndarray, sr: int) -> Tuple[np.ndarray, float]:
    """Vectorized 10ms vocal-band (220Hz-3800Hz) RMS envelope for fast wet-vs-dry comparison."""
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
    dry_audio: np.ndarray,
    wet_audio: np.ndarray,
    sr: int = 16000,
    min_run_sec: float = 0.28,
) -> Tuple[np.ndarray, float]:
    """
    Safeguard against neural de-reverb erasing 100%-wet heavily-reverbed or telephone/radio-filtered
    singing sections (such as dreamy remix intros, bridges, or bandpass vocal effects). Compares
    300ms-smoothed vocal-band RMS of dry vs pre-dereverb wet vocals and smoothly restores
    vocal-bandpassed wet audio ONLY on passages (>= 0.28s) where wet singing is clearly active
    (>= 14% p95) yet de-reverb attenuated dry vocals by > 64%. Normal dry sections stay untouched.
    Supports mono (N,) or stereo (2, N) float32 arrays.
    """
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

    # 300ms moving average captures both sustained wet intros and shorter 0.3-0.5s telephone/filtered tails
    k_len = max(8, int(round(0.30 / hop_sec)))
    kern = np.ones(k_len, dtype=np.float32) / float(k_len)
    sm_wet = np.convolve(rms_wet, kern, mode="same")
    sm_dry = np.convolve(rms_dry, kern, mode="same")

    raw_erased = (sm_wet >= wet_p95 * 0.14) & (sm_dry < sm_wet * 0.36)
    if not np.any(raw_erased):
        return dry_audio, 0.0

    # Keep only sustained erased runs >= min_run_sec so short consonant/tail dips stay dry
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

    # Smooth 250ms blend envelope for click-free crossfade
    sm_win = max(5, int(round(0.25 / hop_sec)))
    blend_f = np.convolve(erased.astype(np.float32), np.ones(sm_win, dtype=np.float32) / float(sm_win), mode="same")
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


def load_audio_mono_16k(audio_path: Union[Path, str], rescue_sibling_wet: bool = True) -> np.ndarray:
    """
    Load any WAV/FLAC audio file as mono 16kHz float32.
    When loading `vocals_dry.*` and a sibling `vocals.*` exists, automatically applies
    wet-erased vocal rescue on-the-fly so pre-existing sessions with de-reverb-erased
    heavily-reverbed intros/bridges still transcribe and CTC-align accurately.
    """
    import soundfile as sf
    from scipy.signal import resample_poly

    p = Path(audio_path)
    audio, sr = sf.read(str(p), dtype="float32")
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1).astype(np.float32)
    else:
        audio = audio.astype(np.float32, copy=False)
    if int(sr) != 16000:
        g = gcd(int(sr), 16000)
        audio = resample_poly(audio, 16000 // g, int(sr) // g).astype(np.float32)

    if rescue_sibling_wet and p.stem.lower() == "vocals_dry":
        for ext in (p.suffix, ".wav", ".flac"):
            sib = p.with_name(f"vocals{ext}")
            if sib.exists() and sib.resolve() != p.resolve() and sib.stat().st_size > 4096:
                try:
                    wet_audio = load_audio_mono_16k(sib, rescue_sibling_wet=False)
                    audio, _rescued = rescue_wet_erased_vocals(audio, wet_audio, sr=16000)
                except Exception:
                    pass
                break
    return audio


def tokenize_lyric_words(text: str) -> List[str]:
    if not text:
        return []
    spaced = CJK_SPLIT_RE.sub(r" \1 ", text).strip()
    return [w for w in spaced.split() if w]


_TEACHER_PRIORS_CACHE: Dict[str, Any] = {"path": "", "mtime": -1.0, "data": None}


def _resolve_teacher_priors_path() -> Path:
    env_dir = os.environ.get("KARASTUDIO_USER_DATA", "").strip()
    if env_dir:
        root = Path(env_dir).resolve()
    else:
        appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        root = Path(appdata) / "KaraStudioAI_Data"
    return root / "learning" / "teacher_priors.json"


def _norm_vi_simple(text: str) -> str:
    s = unicodedata.normalize("NFC", str(text or "")).lower()
    s = re.sub(r"[^\w\s]", " ", s, flags=re.UNICODE)
    return re.sub(r"\s+", " ", s).strip()


def _strip_vi_diacritics(text: str) -> str:
    norm = unicodedata.normalize("NFD", _norm_vi_simple(text))
    out = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")
    return out.replace("đ", "d")


def load_teacher_priors() -> Dict[str, Any]:
    """Load ElevenLabs/Gemini/User distilled priors (mtime-cached, fail-safe)."""
    try:
        p = _resolve_teacher_priors_path()
        p_str = str(p)
        if not p.is_file():
            return {}
        mt = p.stat().st_mtime
        if _TEACHER_PRIORS_CACHE["path"] == p_str and _TEACHER_PRIORS_CACHE["mtime"] == mt and isinstance(_TEACHER_PRIORS_CACHE["data"], dict):
            return _TEACHER_PRIORS_CACHE["data"]
        data = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            _TEACHER_PRIORS_CACHE["path"] = p_str
            _TEACHER_PRIORS_CACHE["mtime"] = mt
            _TEACHER_PRIORS_CACHE["data"] = data
            return data
    except Exception:
        pass
    return {}


def classify_vi_coda(word: str) -> str:
    ascii_w = _strip_vi_diacritics(word)
    if not ascii_w:
        return "open"
    if re.search(r"[fjwz]", ascii_w) or len(ascii_w) >= 7:
        return "foreign"
    if re.search(r"(ch|p|t|c)$", ascii_w):
        return "stop"
    if re.search(r"(ng|nh|n|m)$", ascii_w):
        return "nasal"
    return "open"


def estimate_teacher_syllable_weight(word: str, priors: Optional[Dict[str, Any]] = None) -> float:
    """
    Estimate realistic singing syllable duration weight using:
      1) Per-word duration ratio distilled from ElevenLabs Scribe / Gemini Audio (when available)
      2) Vietnamese rhyme/coda duration ratio (open vowel vs nasal vs checked stop -p/-t/-c/-ch)
      3) Mild character-length prior
    """
    pr = priors if isinstance(priors, dict) else load_teacher_priors()
    norm = _norm_vi_simple(word)
    char_base = max(0.75, min(1.55, (max(1, len(norm)) / 3.2) ** 0.42))
    coda = classify_vi_coda(word)
    coda_map = pr.get("codaDurationWeights") if isinstance(pr.get("codaDurationWeights"), dict) else {}
    default_coda = {"open": 1.16, "nasal": 1.06, "stop": 0.72, "foreign": 1.05}
    coda_w = float(coda_map.get(coda, default_coda.get(coda, 1.0)))
    base = 0.65 * coda_w + 0.35 * char_base
    word_weights = pr.get("wordWeights") if isinstance(pr.get("wordWeights"), dict) else {}
    if norm and norm in word_weights:
        try:
            learned_w = float(word_weights[norm])
            if 0.45 <= learned_w <= 2.3:
                return float(max(0.5, min(2.2, 0.65 * learned_w + 0.35 * base)))
        except Exception:
            pass
    return float(max(0.55, min(2.0, base)))


def match_teacher_phonetic_alias(cand_word: str, heard_word: str, priors: Optional[Dict[str, Any]] = None) -> bool:
    """Return True if ElevenLabs/Gemini/User distillation taught that `heard_word` corresponds to `cand_word`."""
    pr = priors if isinstance(priors, dict) else load_teacher_priors()
    aliases = pr.get("phoneticAliases")
    if not isinstance(aliases, dict) or not aliases:
        return False
    c_norm = _norm_vi_simple(cand_word)
    h_norm = _norm_vi_simple(heard_word)
    if not c_norm or not h_norm:
        return False
    entry = aliases.get(h_norm)
    if isinstance(entry, dict):
        r_norm = _norm_vi_simple(entry.get("rightNorm") or entry.get("right") or "")
        if r_norm and r_norm == c_norm:
            return True
    entry_rev = aliases.get(c_norm)
    if isinstance(entry_rev, dict):
        r_norm2 = _norm_vi_simple(entry_rev.get("rightNorm") or entry_rev.get("right") or "")
        if r_norm2 and r_norm2 == h_norm:
            return True
    return False


def is_predominantly_vietnamese(lines: List[Dict[str, Any]]) -> bool:
    """Return True if at least 12% of words carry Vietnamese diacritics (activates tonal Wav2Vec2-VN)."""
    total = 0
    vi_hits = 0
    for l in lines:
        txt = str(l.get("text") or "")
        for w in txt.split():
            total += 1
            if VI_DIACRITIC_RE.search(w):
                vi_hits += 1
    return total > 0 and (vi_hits / float(total)) >= 0.12


def romanize_token_for_mms(token: str, vocab: Dict[str, int]) -> List[int]:
    """Convert a Vietnamese / Latin / CJK word token into MMS_FA CTC label IDs."""
    norm = unicodedata.normalize("NFD", token.lower())
    norm = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")
    norm = norm.replace("đ", "d")
    ids: List[int] = []
    star_id = vocab.get("*", 28)
    for ch in norm:
        if ch in vocab and ch != "-":
            ids.append(vocab[ch])
        elif ch.isalnum():
            ids.append(star_id)
    if not ids:
        ids.append(star_id)
    return ids


def encode_token_for_wav2vec2_vi(token: str, vocab: Dict[str, int]) -> List[int]:
    """
    Convert a Vietnamese word token into native tonal/diacritic Wav2Vec2-VN CTC label IDs
    (preserving ă â ê ô ơ ư đ and all 6 Vietnamese tones instead of flattening to ASCII).
    """
    norm = unicodedata.normalize("NFC", (token or "").lower().strip())
    unk_id = vocab.get("<unk>", vocab.get("[UNK]", vocab.get("unk", 0)))
    pad_tokens = ("<pad>", "[PAD]", "|", " ")
    ids: List[int] = []
    for ch in norm:
        if ch in vocab and ch not in pad_tokens:
            ids.append(vocab[ch])
        elif ch.isalpha():
            base = unicodedata.normalize("NFD", ch)
            base = "".join(c for c in base if unicodedata.category(c) != "Mn").replace("đ", "d")
            for bc in base:
                if bc in vocab and bc not in pad_tokens:
                    ids.append(vocab[bc])
    if not ids:
        ids.append(int(unk_id))
    return ids


def encode_token_for_wav2vec2_en(token: str, vocab: Dict[str, int]) -> List[int]:
    """
    Convert an English / Latin word token into commercial Apache-2.0 `facebook/wav2vec2-base-960h`
    CTC label IDs (vocab uses uppercase A-Z and apostrophe).
    """
    norm = unicodedata.normalize("NFD", (token or "").strip())
    norm = "".join(c for c in norm if unicodedata.category(c) != "Mn").replace("đ", "d").replace("Đ", "D")
    unk_id = vocab.get("<unk>", vocab.get("[UNK]", vocab.get("unk", 0)))
    pad_tokens = ("<pad>", "[PAD]", "|", " ")
    ids: List[int] = []
    for ch in norm:
        cand = ch.upper() if ch.upper() in vocab else ch.lower()
        if cand in vocab and cand not in pad_tokens:
            ids.append(vocab[cand])
    if not ids:
        ids.append(int(unk_id))
    return ids


def encode_token_for_lyric_align_vi(token: str, vocab: Dict[str, int]) -> List[int]:
    """
    Convert a written lyric token (including numbers, times like 0h/13h, and English loanwords)
    into Vietnamese spoken syllables via vi_spoken_norm, then encode into nguyenvulebinh/lyric-alignment
    tonal character CTC IDs (with '|' between spoken sub-syllables of one written word).
    """
    try:
        from vi_spoken_norm import normalize_word_to_spoken_vi

        spoken = normalize_word_to_spoken_vi(token)
    except Exception:
        spoken = unicodedata.normalize("NFC", (token or "").lower().strip())

    if not spoken:
        return encode_token_for_wav2vec2_vi(token, vocab)

    parts = [p for p in spoken.split() if p]
    if len(parts) <= 1:
        return encode_token_for_wav2vec2_vi(spoken, vocab)

    sep_id = vocab.get("|", vocab.get(" ", None))
    unk_id = vocab.get("<unk>", vocab.get("[UNK]", 94))
    ids: List[int] = []
    for idx, part in enumerate(parts):
        sub_ids = encode_token_for_wav2vec2_vi(part, vocab)
        if not sub_ids or (len(sub_ids) == 1 and sub_ids[0] == unk_id):
            continue
        if idx > 0 and sep_id is not None and ids:
            ids.append(int(sep_id))
        ids.extend(sub_ids)
    if not ids:
        return encode_token_for_wav2vec2_vi(token, vocab)
    return ids


def _build_lyric_alignment_model_class():
    """Exact Wav2Vec2ForCTC architecture from nguyenvulebinh/lyric-alignment (model_handling.py)."""
    from collections import OrderedDict
    from torch import nn
    from transformers import Wav2Vec2Model, Wav2Vec2PreTrainedModel
    from transformers.modeling_outputs import CausalLMOutput

    class LyricAlignmentWav2Vec2ForCTC(Wav2Vec2PreTrainedModel):
        def __init__(self, config):
            super().__init__(config)
            self.wav2vec2 = Wav2Vec2Model(config)
            self.dropout = nn.Dropout(config.final_dropout)
            self.feature_transform = nn.Sequential(
                OrderedDict(
                    [
                        ("linear1", nn.Linear(config.hidden_size, config.hidden_size)),
                        ("bn1", nn.BatchNorm1d(config.hidden_size)),
                        ("activation1", nn.LeakyReLU()),
                        ("drop1", nn.Dropout(config.final_dropout)),
                        ("linear2", nn.Linear(config.hidden_size, config.hidden_size)),
                        ("bn2", nn.BatchNorm1d(config.hidden_size)),
                        ("activation2", nn.LeakyReLU()),
                        ("drop2", nn.Dropout(config.final_dropout)),
                        ("linear3", nn.Linear(config.hidden_size, config.hidden_size)),
                        ("bn3", nn.BatchNorm1d(config.hidden_size)),
                        ("activation3", nn.LeakyReLU()),
                        ("drop3", nn.Dropout(config.final_dropout)),
                    ]
                )
            )
            self.lm_head = nn.Linear(config.hidden_size, config.vocab_size)
            self.post_init()

        def forward(
            self,
            input_values,
            attention_mask=None,
            output_attentions=None,
            output_hidden_states=None,
            return_dict=None,
        ):
            return_dict = return_dict if return_dict is not None else self.config.use_return_dict
            outputs = self.wav2vec2(
                input_values,
                attention_mask=attention_mask,
                output_attentions=output_attentions,
                output_hidden_states=output_hidden_states,
                return_dict=return_dict,
            )
            hidden_states = self.dropout(outputs[0])
            b_sz, t_sz, f_sz = hidden_states.size()
            hidden_states = self.feature_transform(hidden_states.reshape(b_sz * t_sz, f_sz)).reshape(b_sz, t_sz, f_sz)
            logits = self.lm_head(hidden_states)
            if not return_dict:
                return (logits,) + outputs[2:]
            return CausalLMOutput(logits=logits, hidden_states=outputs.hidden_states, attentions=outputs.attentions)

    return LyricAlignmentWav2Vec2ForCTC


def compute_vocal_rms_10ms(audio_16k: np.ndarray, sr: int = 16000) -> Tuple[np.ndarray, float]:
    """Compute 10ms vocal-band (220Hz-3800Hz) RMS envelope for onset snapping & reverb-tail trimming."""
    from scipy.signal import butter, sosfiltfilt

    hop = max(80, int(sr * 0.01))
    hop_sec = hop / float(sr)
    if len(audio_16k) < hop * 4:
        return np.zeros(1, dtype=np.float32), hop_sec

    nyq = 0.5 * float(sr)
    sos = butter(4, [220.0 / nyq, 3800.0 / nyq], btype="bandpass", output="sos")
    filt = sosfiltfilt(sos, audio_16k.astype(np.float32)).astype(np.float32)

    win = max(hop * 2, int(sr * 0.025))
    n_frames = max(1, 1 + (len(filt) - win) // hop)
    rms = np.zeros(n_frames, dtype=np.float32)
    for i in range(n_frames):
        seg = filt[i * hop : i * hop + win]
        rms[i] = float(np.sqrt(np.mean(seg * seg) + 1e-12))
    kernel = np.ones(3, dtype=np.float32) / 3.0
    rms = np.convolve(rms, kernel, mode="same").astype(np.float32)
    return rms, hop_sec


def compute_mms_emissions_chunked(
    waveform_16k: np.ndarray,
    model: Any,
    device: Any,
    chunk_sec: float = 30.0,
) -> Tuple[Any, float]:
    """Compute CTC log-posterior emissions across an entire song using bounded GPU memory."""
    import torch

    sr = 16000
    chunk_samples = int(chunk_sec * sr)
    total_samples = len(waveform_16k)
    emissions_list = []

    with torch.inference_mode():
        pos = 0
        while pos < total_samples:
            seg = waveform_16k[pos : min(total_samples, pos + chunk_samples)]
            if len(seg) < 400:
                break
            wav_t = torch.from_numpy(seg).unsqueeze(0).to(device)
            em, _ = model(wav_t)
            log_probs = torch.log_softmax(em[0].float(), dim=-1).cpu()
            emissions_list.append(log_probs)
            pos += chunk_samples

    if not emissions_list:
        raise RuntimeError("Audio too short for CTC forced alignment")

    full_emission = torch.cat(emissions_list, dim=0)
    frame_sec = (total_samples / float(sr)) / float(full_emission.shape[0])
    return full_emission, frame_sec


def compute_wav2vec2_emissions_chunked(
    waveform_16k: np.ndarray,
    model: Any,
    device: Any,
    chunk_sec: float = 20.0,
    overlap_sec: float = 1.0,
) -> Tuple[Any, float]:
    """Compute native Vietnamese Wav2Vec2-VN / Lyric-Align CTC log-posteriors with overlap padding to avoid chunk-boundary artifacts."""
    import torch

    sr = 16000
    chunk_samples = int(chunk_sec * sr)
    overlap_samples = max(0, int(overlap_sec * sr))
    total_samples = len(waveform_16k)
    emissions_list = []

    with torch.inference_mode():
        pos = 0
        while pos < total_samples:
            end_pos = min(total_samples, pos + chunk_samples)
            if (end_pos - pos) < 400:
                break
            pad_lo = max(0, pos - overlap_samples)
            pad_hi = min(total_samples, end_pos + overlap_samples)
            seg = waveform_16k[pad_lo:pad_hi].astype(np.float32)
            seg_std = float(np.std(seg))
            if seg_std > 1e-6:
                seg_norm = (seg - float(np.mean(seg))) / seg_std
            else:
                seg_norm = seg
            wav_t = torch.from_numpy(seg_norm).unsqueeze(0).to(device)
            logits = model(wav_t).logits[0].float()
            log_probs = torch.log_softmax(logits, dim=-1).cpu()
            t_pad = int(log_probs.shape[0])
            pad_len = float(max(1, pad_hi - pad_lo))
            f_lo = int(round(((pos - pad_lo) / pad_len) * t_pad)) if pos > pad_lo else 0
            f_hi = int(round(((end_pos - pad_lo) / pad_len) * t_pad)) if end_pos < pad_hi else t_pad
            f_lo = max(0, min(t_pad - 1, f_lo))
            f_hi = max(f_lo + 1, min(t_pad, f_hi))
            emissions_list.append(log_probs[f_lo:f_hi])
            pos = end_pos

    if not emissions_list:
        raise RuntimeError("Audio too short for Wav2Vec2-VN CTC forced alignment")

    full_emission = torch.cat(emissions_list, dim=0)
    frame_sec = (total_samples / float(sr)) / float(full_emission.shape[0])
    return full_emission, frame_sec


_CTC_LOCK = threading.RLock()
_CTC_CACHE: Optional[Dict[str, Any]] = None
_EMISSION_CACHE: Optional[Dict[str, Any]] = None


def get_or_compute_ctc_emissions(
    audio_path: Optional[Union[Path, str]],
    waveform_16k: np.ndarray,
    engine_tag: str,
    model: Any,
    device: Any,
) -> Tuple[Any, float]:
    """Compute or reuse cached full-song CTC log-posterior emissions across transcribe/spotter/align stages."""
    global _EMISSION_CACHE
    cache_key: Optional[Tuple[str, int, int, int, str]] = None
    if audio_path is not None:
        try:
            p = Path(audio_path).resolve()
            st = p.stat()
            cache_key = (str(p), int(st.st_mtime_ns), int(st.st_size), int(len(waveform_16k)), str(engine_tag))
        except Exception:
            cache_key = None

    with _CTC_LOCK:
        if cache_key is not None and _EMISSION_CACHE is not None and _EMISSION_CACHE.get("key") == cache_key:
            return _EMISSION_CACHE["emission"], float(_EMISSION_CACHE["frame_sec"])

    if engine_tag in ("wav2vec2_vi", "lyric_align_vi"):
        full_emission, frame_sec = compute_wav2vec2_emissions_chunked(waveform_16k, model, device)
    else:
        full_emission, frame_sec = compute_mms_emissions_chunked(waveform_16k, model, device)

    if cache_key is not None:
        with _CTC_LOCK:
            _EMISSION_CACHE = {
                "key": cache_key,
                "emission": full_emission,
                "frame_sec": float(frame_sec),
            }
    return full_emission, frame_sec


def get_ctc_cache_info() -> Optional[Dict[str, str]]:
    """Return metadata for the currently cached CTC model, or None if empty."""
    with _CTC_LOCK:
        if _CTC_CACHE is None:
            return None
        return {
            "engine": str(_CTC_CACHE["engine"]),
            "device": str(_CTC_CACHE["device"]),
        }


def unload_ctc_backend() -> bool:
    """Release any cached CTC model from RAM/VRAM and run torch.cuda.empty_cache()."""
    global _CTC_CACHE, _EMISSION_CACHE
    with _CTC_LOCK:
        _EMISSION_CACHE = None
        if _CTC_CACHE is None:
            return False
        cache = _CTC_CACHE
        _CTC_CACHE = None
        try:
            model = cache.get("model")
            if model is not None and hasattr(model, "to"):
                try:
                    model.to("cpu")
                except Exception:
                    pass
            cache.clear()
            del model
        except Exception:
            pass
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            if hasattr(torch.cuda, "ipc_collect"):
                torch.cuda.ipc_collect()
    except Exception:
        pass
    return True


def load_ctc_backend(
    engine_choice: str,
    lines_input: List[Dict[str, Any]],
    device: Any,
    use_cache: bool = True,
) -> Tuple[str, Any, Dict[str, int], int, Any]:
    """
    Load either native tonal Vietnamese Wav2Vec2-VN or Meta MMS_FA.
    Caches a single active model instance in VRAM so ctc_forced_align and ctc_phrase_spotter
    share the exact same model object without redundant reloads.
    Returns (engine_tag, model, vocab, blank_id, tokenizer_fn).
    """
    global _CTC_CACHE
    custom_cfg = get_custom_trained_models_cfg()
    custom_ctc_dir = str(custom_cfg.get("wav2vec2_ctc_dir") or "").strip()
    use_custom_ctc = bool(custom_cfg.get("enabled")) and bool(custom_ctc_dir) and os.path.isdir(custom_ctc_dir)

    choice = (engine_choice or "auto").strip().lower()
    allow_noncommercial = os.environ.get("KARASTUDIO_ALLOW_NONCOMMERCIAL", "").strip().lower() in ("1", "true", "yes")
    want_lyric_align = choice == "lyric_align_vi" and not use_custom_ctc
    if choice == "lyric_align_vi" and not allow_noncommercial and not use_custom_ctc:
        raise RuntimeError(
            "nguyenvulebinh/lyric-alignment uses a CC BY-NC 4.0 (non-commercial) license and is disabled by default "
            "for commercial Karamax builds. Use 'wav2vec2_vi' / custom [NT 30K] CTC, or set "
            "KARASTUDIO_ALLOW_NONCOMMERCIAL=1 for internal research only."
        )
    want_mms_explicit = choice == "mms_fa"
    if want_mms_explicit and not allow_noncommercial:
        raise RuntimeError(
            "Meta MMS_FA uses a CC BY-NC 4.0 (non-commercial) license and is disabled by default "
            "for commercial Karamax builds. Use 'wav2vec2_vi' / 'wav2vec2_en' / custom [NT 30K] CTC, or set "
            "KARASTUDIO_ALLOW_NONCOMMERCIAL=1 for internal research only."
        )
    want_en = choice == "wav2vec2_en" or (
        choice == "auto"
        and os.environ.get("KARASTUDIO_AUTO_EN_CTC", "0").strip().lower() in ("1", "true", "yes")
        and bool(lines_input)
        and not is_predominantly_vietnamese(lines_input)
    )
    # Default 'auto' strictly prefers commercial-safe wav2vec2_vi (or custom [NT 30K] CTC),
    # never silently falling back to CC BY-NC MMS_FA.
    want_vi = (not want_en) and (want_lyric_align or choice in ("wav2vec2_vi", "auto") or use_custom_ctc)
    target_engine = (
        "wav2vec2_en"
        if want_en
        else ("lyric_align_vi" if want_lyric_align else ("wav2vec2_vi" if want_vi else "mms_fa"))
    )
    active_vi_repo = custom_ctc_dir if (want_vi and not want_lyric_align and use_custom_ctc) else WAV2VEC2_VI_REPO
    active_repo = WAV2VEC2_EN_REPO if want_en else active_vi_repo
    device_str = str(device)

    with _CTC_LOCK:
        if (
            use_cache
            and _CTC_CACHE is not None
            and _CTC_CACHE.get("engine") == target_engine
            and _CTC_CACHE.get("device") == device_str
            and _CTC_CACHE.get("repo", WAV2VEC2_VI_REPO)
            == (active_repo if target_engine in ("wav2vec2_vi", "wav2vec2_en") else _CTC_CACHE.get("repo", WAV2VEC2_VI_REPO))
        ):
            emit_progress(76, f"Reusing cached {target_engine} model on {device.type.upper()}...")
            return (
                _CTC_CACHE["engine"],
                _CTC_CACHE["model"],
                _CTC_CACHE["vocab"],
                _CTC_CACHE["blank_id"],
                _CTC_CACHE["tokenizer_fn"],
            )

        if want_en:
            if _CTC_CACHE is not None:
                unload_ctc_backend()
            from huggingface_hub import hf_hub_download
            from transformers import Wav2Vec2ForCTC

            emit_progress(76, f"Loading English Commercial CTC ({WAV2VEC2_EN_REPO} on {device.type.upper()})...")
            vocab_path = (
                str(Path(WAV2VEC2_EN_REPO) / "vocab.json")
                if os.path.isdir(WAV2VEC2_EN_REPO)
                else hf_hub_download(repo_id=WAV2VEC2_EN_REPO, filename="vocab.json")
            )
            vocab = json.loads(Path(vocab_path).read_text(encoding="utf-8-sig"))
            model = Wav2Vec2ForCTC.from_pretrained(WAV2VEC2_EN_REPO).to(device)
            model.eval()
            raw_pad = getattr(model.config, "pad_token_id", None)
            blank_id = int(vocab.get("<pad>", vocab.get("[PAD]", 0)) if raw_pad is None else raw_pad)
            if use_cache:
                _CTC_CACHE = {
                    "engine": "wav2vec2_en",
                    "repo": WAV2VEC2_EN_REPO,
                    "device": device_str,
                    "model": model,
                    "vocab": vocab,
                    "blank_id": blank_id,
                    "tokenizer_fn": encode_token_for_wav2vec2_en,
                }
            return "wav2vec2_en", model, vocab, blank_id, encode_token_for_wav2vec2_en

        if want_lyric_align:
            if _CTC_CACHE is not None:
                unload_ctc_backend()
            try:
                from huggingface_hub import hf_hub_download

                emit_progress(76, f"Loading Lyric-Align Large-VI ({LYRIC_ALIGN_VI_REPO} on {device.type.upper()})...")
                vocab_path = hf_hub_download(repo_id=LYRIC_ALIGN_VI_REPO, filename="vocab.json")
                vocab = json.loads(Path(vocab_path).read_text(encoding="utf-8-sig"))
                model_cls = _build_lyric_alignment_model_class()
                model = model_cls.from_pretrained(LYRIC_ALIGN_VI_REPO).to(device)
                model.eval()
                raw_pad = getattr(model.config, "pad_token_id", None)
                blank_id = int(vocab.get("<pad>", 95) if raw_pad is None else raw_pad)
                if use_cache:
                    _CTC_CACHE = {
                        "engine": "lyric_align_vi",
                        "device": device_str,
                        "model": model,
                        "vocab": vocab,
                        "blank_id": blank_id,
                        "tokenizer_fn": encode_token_for_lyric_align_vi,
                    }
                return "lyric_align_vi", model, vocab, blank_id, encode_token_for_lyric_align_vi
            except Exception as exc:
                emit_progress(77, f"Lyric-Align Large-VI chưa tải được ({exc}), tự chuyển về Wav2Vec2-VN...")

        if want_vi:
            # Evict incompatible cached model before loading new one
            if _CTC_CACHE is not None:
                unload_ctc_backend()
            try:
                from huggingface_hub import hf_hub_download
                from transformers import Wav2Vec2ForCTC

                if os.path.isdir(active_vi_repo):
                    lbl = str(custom_cfg.get("label") or "Custom-Trained")
                    emit_progress(76, f"⚡ Đang căn chữ ±20ms bằng Wav2Vec2-VN Tự Train [{lbl}] ({device.type.upper()})...")
                    vocab_path = str(Path(active_vi_repo) / "vocab.json")
                else:
                    emit_progress(76, f"Loading Vietnamese Tonal CTC ({active_vi_repo} on {device.type.upper()})...")
                    vocab_path = hf_hub_download(repo_id=active_vi_repo, filename="vocab.json")
                vocab = json.loads(Path(vocab_path).read_text(encoding="utf-8-sig"))
                model = Wav2Vec2ForCTC.from_pretrained(active_vi_repo).to(device)
                model.eval()
                raw_pad = getattr(model.config, "pad_token_id", None)
                blank_id = int(
                    vocab.get("<pad>", vocab.get("[PAD]", 0)) if raw_pad is None else raw_pad
                )
                if use_cache:
                    _CTC_CACHE = {
                        "engine": "wav2vec2_vi",
                        "repo": active_vi_repo,
                        "device": device_str,
                        "model": model,
                        "vocab": vocab,
                        "blank_id": blank_id,
                        "tokenizer_fn": encode_token_for_wav2vec2_vi,
                    }
                return "wav2vec2_vi", model, vocab, blank_id, encode_token_for_wav2vec2_vi
            except Exception as exc:
                if not allow_noncommercial:
                    raise RuntimeError(
                        f"Wav2Vec2-VN CTC model failed to load ({exc}). Commercial mode blocks "
                        f"automatic fallback to CC BY-NC MMS_FA; verify local model files or set "
                        f"KARASTUDIO_ALLOW_NONCOMMERCIAL=1 for research fallback."
                    ) from exc
                emit_progress(77, f"Wav2Vec2-VN chưa tải được ({exc}), fallback nghiên cứu sang MMS_FA...")

        # Fallback or explicit MMS_FA
        if (
            use_cache
            and _CTC_CACHE is not None
            and _CTC_CACHE.get("engine") == "mms_fa"
            and _CTC_CACHE.get("device") == device_str
        ):
            emit_progress(76, f"Reusing cached mms_fa model on {device.type.upper()}...")
            return (
                _CTC_CACHE["engine"],
                _CTC_CACHE["model"],
                _CTC_CACHE["vocab"],
                _CTC_CACHE["blank_id"],
                _CTC_CACHE["tokenizer_fn"],
            )

        if _CTC_CACHE is not None:
            unload_ctc_backend()

        import torchaudio

        emit_progress(76, f"Loading Meta MMS_FA CTC model on {device.type.upper()}...")
        bundle = torchaudio.pipelines.MMS_FA
        vocab = bundle.get_dict()
        model = bundle.get_model().to(device)
        model.eval()
        if use_cache:
            _CTC_CACHE = {
                "engine": "mms_fa",
                "device": device_str,
                "model": model,
                "vocab": vocab,
                "blank_id": 0,
                "tokenizer_fn": romanize_token_for_mms,
            }
        return "mms_fa", model, vocab, 0, romanize_token_for_mms


def detect_leading_dead_silence_onset(
    rms_10ms: Optional[np.ndarray],
    rms_hop_sec: float,
    span_st: float,
    span_et: float,
    n_words: int,
) -> Optional[float]:
    """
    Detect when a line begins across a true dead-silence break (>= 0.38s with rms < 12% peak)
    preceded by at most 0.26s of previous-line tail bleed (e.g. Whisper/CTC starting a rap/verse
    line 1.4s early across silence after the previous line).
    Strictly preserves genuine mid-line breath pauses (> 0.26s of active singing before the pause)
    and short staccato vocal rests (< 0.38s).
    """
    if rms_10ms is None or len(rms_10ms) <= 10 or rms_hop_sec <= 0.0:
        return None
    if span_et - span_st < 0.70:
        return None
    f_a = max(0, min(len(rms_10ms) - 1, int(span_st / rms_hop_sec)))
    f_b = max(f_a + 1, min(len(rms_10ms), int(span_et / rms_hop_sec)))
    if f_b - f_a < int(0.65 / rms_hop_sec):
        return None

    seg = rms_10ms[f_a:f_b]
    peak_rms = float(np.max(seg))
    if peak_rms <= 1e-4:
        return None

    dead_th = peak_rms * 0.12
    active_th = peak_rms * 0.22
    min_dead_f = max(25, int(0.38 / rms_hop_sec))
    max_lead_bleed_f = int(0.26 / rms_hop_sec)

    run_start = -1
    run_len = 0
    dead_end_rel = -1
    for rel in range(len(seg)):
        if seg[rel] < dead_th:
            if run_start < 0:
                run_start = rel
            run_len += 1
        else:
            if run_len >= min_dead_f and run_start <= max_lead_bleed_f:
                dead_end_rel = rel
                break
            run_start = -1
            run_len = 0

    if dead_end_rel < 0:
        return None

    onset_rel = dead_end_rel
    while onset_rel < len(seg) - 2 and seg[onset_rel] < active_th:
        onset_rel += 1
    onset_rel = max(dead_end_rel, onset_rel - 2)
    onset_sec = (f_a + onset_rel) * rms_hop_sec

    rem_dur = span_et - onset_sec
    min_rem = max(0.22, n_words * 0.105) if n_words >= 2 else 0.18
    if onset_sec <= span_st + 0.30 or rem_dur < min_rem:
        return None

    post_seg = seg[onset_rel:]
    if len(post_seg) < 5 or float(np.mean(post_seg >= active_th)) < 0.40:
        return None

    return round(onset_sec, 3)


def _has_midline_silent_breath_pause(
    g_st: float,
    g_et: float,
    rms_10ms: Optional[np.ndarray],
    rms_hop_sec: float,
    peak_rms: float,
) -> bool:
    """Return True when [g_st, g_et] contains a genuine silent breath pause (>= 0.28s below 12% peak)."""
    gap_sec = g_et - g_st
    if gap_sec < 0.32:
        return False
    if rms_10ms is None or len(rms_10ms) <= 10 or rms_hop_sec <= 0.0 or peak_rms <= 1e-4:
        return gap_sec >= 0.42
    ga = max(0, min(len(rms_10ms) - 1, int(g_st / rms_hop_sec)))
    gb = max(ga + 1, min(len(rms_10ms), int(g_et / rms_hop_sec)))
    if gb <= ga:
        return False
    silence_th = max(peak_rms * 0.12, 1e-4)
    min_silent_f = max(18, int(0.28 / rms_hop_sec))
    run = 0
    for fi in range(ga, gb):
        if rms_10ms[fi] < silence_th:
            run += 1
            if run >= min_silent_f:
                return True
        else:
            run = 0
    return False


def calibrate_ctc_word_confidence(
    log_prob: Optional[float],
    engine_tag: str = "wav2vec2_vi",
    is_fallback: bool = False,
) -> Tuple[float, float, bool]:
    """
    Calibrate raw CTC mean character log-posterior into (logProb, confidence in [0.01, 0.99], unc).
    Engine-specific logistic sigmoid pivots match empirical wav2vec2_vi (-8.4 floor) vs mms_fa (-7.2 floor).
    """
    import math

    lp = float(log_prob) if (log_prob is not None and math.isfinite(float(log_prob))) else -10.0
    lp = min(0.0, max(-20.0, lp))
    if str(engine_tag or "").lower() == "mms_fa":
        pivot, scale = -3.2, 1.25
    else:
        pivot, scale = -3.8, 1.40
    z = max(-20.0, min(20.0, (lp - pivot) / scale))
    conf = 1.0 / (1.0 + math.exp(-z))
    conf = max(0.01, min(0.99, conf))
    if is_fallback:
        conf = min(conf, 0.25)
    unc = bool(is_fallback or conf < 0.45)
    return round(lp, 3), round(conf, 3), unc


def recompute_line_confidence(line_obj: Dict[str, Any]) -> Dict[str, Any]:
    """Attach lineConfidence (mean syllable confidence) and uncCount to a line dictionary."""
    sylls = line_obj.get("syllables") or []
    if not sylls:
        line_obj["lineConfidence"] = 0.0
        line_obj["uncCount"] = 0
        return line_obj
    confs = [float(s.get("confidence", 0.5)) for s in sylls]
    line_obj["lineConfidence"] = round(sum(confs) / float(len(confs)), 3)
    line_obj["uncCount"] = sum(1 for s in sylls if bool(s.get("unc", False)))
    return line_obj


def snap_and_regularize_line_syllables(
    words: List[str],
    spans: List[Tuple[float, float]],
    right_limit: float,
    rms_10ms: Optional[np.ndarray] = None,
    rms_hop_sec: float = 0.01,
    is_tight_next: bool = False,
    word_scores: Optional[List[float]] = None,
    is_fallback: bool = False,
    engine_tag: str = "wav2vec2_vi",
    acoustic_feats: Optional[Dict[str, Any]] = None,
    is_recovered: bool = False,
    next_line_start: Optional[float] = None,
    left_limit: Optional[float] = None,
    enable_acoustic_onset_rules: bool = True,
) -> List[Dict[str, Any]]:
    """
    Timing Precision Engine v3 post-processor for one CTC-aligned line:
      0) Optional rule-based acoustic vocal-onset refinement (disabled when Joint Scorer Viterbi is active).
      1) Snaps pre-echo early line starts forward onto the true vocal RMS onset.
      2) Trims trailing reverb decay on the last word using vocal RMS energy drop.
      3) Enforces realistic interior/final word caps and smoothly rebalances any
         CTC-crushed word run (<0.115s/word while a sibling word stretches >=0.9s).
      4) Attaches calibrated per-word logProb, confidence, unc, isFallback, and onsetClass.
    """
    n = len(words)
    if n == 0 or len(spans) != n:
        return []

    st_list = [float(s[0]) for s in spans]
    et_list = [max(float(s[0]) + 0.06, float(s[1])) for s in spans]

    onset_classes: Optional[List[int]] = None
    if enable_acoustic_onset_rules and acoustic_feats is not None:
        try:
            from acoustic_onsets import refine_line_onsets_with_acoustics

            st_list, et_list, onset_classes = refine_line_onsets_with_acoustics(
                words=words,
                st_list=st_list,
                et_list=et_list,
                feats=acoustic_feats,
                right_limit=right_limit,
                word_scores=word_scores,
            )
        except Exception:
            onset_classes = None
    if onset_classes is None:
        try:
            from acoustic_onsets import classify_vietnamese_onset

            onset_classes = [classify_vietnamese_onset(w) for w in words]
        except Exception:
            onset_classes = [3] * n

    peak_rms = 0.0

    if rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0:
        dead_onset = detect_leading_dead_silence_onset(rms_10ms, rms_hop_sec, st_list[0], et_list[-1], n)
        if dead_onset is not None and dead_onset > st_list[0] + 0.30:
            first_after = next((idx for idx in range(n) if st_list[idx] >= dead_onset - 0.04), n)
            if first_after >= n:
                avail = max(0.18, et_list[-1] - dead_onset)
                step = avail / float(n)
                for idx in range(n):
                    st_list[idx] = dead_onset + idx * step
                    et_list[idx] = dead_onset + (idx + 1) * step
            elif first_after > 0:
                anchor_t = st_list[first_after]
                min_lead = first_after * 0.11
                if anchor_t - dead_onset >= min_lead:
                    step = (anchor_t - dead_onset) / float(first_after)
                    for idx in range(first_after):
                        st_list[idx] = dead_onset + idx * step
                        et_list[idx] = dead_onset + (idx + 1) * step
                else:
                    avail = max(min_lead + 0.12, et_list[-1] - dead_onset)
                    step = avail / float(n)
                    for idx in range(n):
                        st_list[idx] = dead_onset + idx * step
                        et_list[idx] = dead_onset + (idx + 1) * step

        f_a = max(0, min(len(rms_10ms) - 1, int(st_list[0] / rms_hop_sec)))
        f_b = max(f_a + 1, min(len(rms_10ms), int(et_list[-1] / rms_hop_sec)))
        peak_rms = float(np.max(rms_10ms[f_a:f_b])) if f_b > f_a else 0.0
        if peak_rms > 1e-4:
            if rms_10ms[f_a] < peak_rms * 0.18:
                w0_ceil_f = (
                    min(f_b - 2, int((st_list[1] - 0.08) / rms_hop_sec))
                    if n >= 2
                    else min(f_b - 2, int((et_list[0] - 0.07) / rms_hop_sec))
                )
                max_nudge_f = min(w0_ceil_f, f_a + int(1.35 / rms_hop_sec))
                for fi in range(f_a + 2, max(f_a + 2, max_nudge_f)):
                    if rms_10ms[fi] >= peak_rms * 0.26:
                        new_st = fi * rms_hop_sec
                        if new_st < et_list[0] - 0.07:
                            st_list[0] = new_st
                        break
            elif (
                (et_list[0] - st_list[0]) <= 0.24
                and classify_vi_coda(words[0]) in ("open", "nasal")
                and rms_10ms[f_a] >= peak_rms * 0.28
                and (
                    (onset_classes is not None and onset_classes[0] == 3)
                    or (engine_tag != "lyric_align_vi" and onset_classes is not None and onset_classes[0] == 2)
                )
            ):
                # Folk/Melisma Leading-Onset Backward Pullback:
                # On heavily melismatic vowel-initial opening syllables (e.g. "Ơ~~~~i đò"), Wav2Vec2
                # sometimes emits a tiny 50-180ms spike on the closing diphthong glide (-i) 0.5-1.2s
                # AFTER the singer already started the vowel attack. Never fire on stop/fricative
                # consonant attacks (e.g. "Cạn", "Giữ", "Cho") where CTC fires crisply on the attack.
                lead_floor_sec = (
                    max(0.0, float(left_limit) + 0.04)
                    if left_limit is not None
                    else max(0.0, st_list[0] - 1.35)
                )
                back_lo_sec = max(lead_floor_sec, st_list[0] - 1.35)
                back_lo_f = max(0, min(f_a, int(back_lo_sec / rms_hop_sec)))
                if f_a - back_lo_f >= 18:
                    pre_win = rms_10ms[max(back_lo_f, f_a - 12) : f_a]
                    pre_min_ok = len(pre_win) >= 8 and float(np.min(pre_win)) >= peak_rms * 0.20
                    if pre_min_ok and float(np.mean(pre_win)) >= peak_rms * 0.34:
                        # 1) Walk backward for a clear quiet break (< 16% peak for >= 40ms)
                        lead_quiet_th = max(peak_rms * 0.16, 1e-4)
                        q_run = 0
                        onset_f = -1
                        for ri in range(f_a - 1, back_lo_f - 1, -1):
                            if rms_10ms[ri] < lead_quiet_th:
                                q_run += 1
                                if q_run >= 4:
                                    onset_f = ri + q_run
                                    break
                            else:
                                q_run = 0
                        if onset_f >= 0:
                            while onset_f < f_a - 2 and rms_10ms[onset_f] < peak_rms * 0.22:
                                onset_f += 1
                        else:
                            # 2) Continuous backing-choir/legato bridge: find deepest vocal valley
                            #    between previous phrase echo and lead's melismatic attack.
                            seg_back = rms_10ms[back_lo_f : f_a - 6]
                            if len(seg_back) >= 8:
                                if len(seg_back) >= 5:
                                    sm_back = np.convolve(
                                        seg_back, np.array([0.25, 0.5, 0.25], dtype=np.float32), mode="same"
                                    )
                                else:
                                    sm_back = seg_back
                                v_rel = int(np.argmin(sm_back))
                                v_idx = back_lo_f + v_rel
                                v_val = float(sm_back[v_rel])
                                post_seg = rms_10ms[v_idx:f_a]
                                post_pk = float(np.max(post_seg)) if len(post_seg) > 0 else peak_rms
                                post_act = (
                                    float(np.mean(post_seg >= peak_rms * 0.24)) if len(post_seg) > 0 else 0.0
                                )
                                if v_val < post_pk * 0.62 and v_val < peak_rms * 0.55 and post_act >= 0.72:
                                    rise_th = v_val + (post_pk - v_val) * 0.25
                                    onset_f = v_idx
                                    while onset_f < f_a - 2 and rms_10ms[onset_f] < rise_th:
                                        onset_f += 1
                                elif (
                                    left_limit is not None
                                    and float(np.mean(rms_10ms[back_lo_f:f_a] >= peak_rms * 0.26)) >= 0.85
                                ):
                                    # Entire span from left_limit+0.04 to f_a is one unbroken loud vowel
                                    onset_f = back_lo_f

                        if onset_f >= back_lo_f:
                            cand_st = onset_f * rms_hop_sec
                            if (
                                cand_st >= lead_floor_sec
                                and cand_st <= st_list[0] - 0.14
                                and (st_list[0] - cand_st) <= 1.30
                            ):
                                span_chk = rms_10ms[onset_f:f_a]
                                if len(span_chk) >= 8 and float(np.mean(span_chk)) >= peak_rms * 0.25:
                                    st_list[0] = cand_st
                                    f_a = onset_f

            quiet_th = peak_rms * 0.20
            min_valley_f = max(10, int(0.14 / rms_hop_sec))
            if n >= 2:
                w0_span = max(et_list[0], st_list[1]) - st_list[0]
                w1_dur = (st_list[2] if n >= 3 else et_list[1]) - st_list[1]
                if w0_span >= 0.58 and w1_dur <= 0.48:
                    va = max(0, min(len(rms_10ms) - 1, int(st_list[0] / rms_hop_sec)))
                    vb = max(va + 1, min(len(rms_10ms), int(st_list[1] / rms_hop_sec)))
                    run = 0
                    last_valley_end = -1
                    for fi in range(va, vb):
                        if rms_10ms[fi] < quiet_th:
                            run += 1
                        else:
                            if run >= min_valley_f:
                                last_valley_end = fi
                            run = 0
                    if last_valley_end > va + 4:
                        cand_st = max(st_list[0], (last_valley_end - 1) * rms_hop_sec)
                        if cand_st < st_list[1] - 0.08:
                            st_list[0] = cand_st
                            et_list[0] = max(cand_st + 0.08, min(et_list[0], st_list[1]))

                if n >= 3:
                    w0_short = et_list[0] - st_list[0]
                    w1_span = st_list[2] - st_list[1]
                    w2_dur = (st_list[3] if n >= 4 else et_list[2]) - st_list[2]
                    if (
                        w0_short <= 0.35
                        and w1_span >= 0.75
                        and w2_dur <= 0.48
                        and not _has_midline_silent_breath_pause(
                            et_list[1], st_list[2], rms_10ms, rms_hop_sec, peak_rms
                        )
                    ):
                        va = max(0, min(len(rms_10ms) - 1, int(st_list[1] / rms_hop_sec)))
                        vb = max(va + 1, min(len(rms_10ms), int(st_list[2] / rms_hop_sec)))
                        run = 0
                        last_valley_end = -1
                        for fi in range(va, vb):
                            if rms_10ms[fi] < quiet_th:
                                run += 1
                            else:
                                if run >= min_valley_f:
                                    last_valley_end = fi
                                run = 0
                        if last_valley_end > va + 6:
                            onset_after_valley = (last_valley_end - 1) * rms_hop_sec
                            avail = st_list[2] - onset_after_valley
                            if avail >= 0.24:
                                half = avail * 0.45
                                st_list[0] = onset_after_valley
                                et_list[0] = onset_after_valley + max(0.08, half)
                                st_list[1] = et_list[0]
                                et_list[1] = max(st_list[1] + 0.08, st_list[2])

                if n >= 3:
                    gap01 = st_list[1] - et_list[0]
                    w0_step = st_list[1] - st_list[0]
                    rest_steps = [
                        max(0.06, (st_list[k + 1] if k + 1 < n else et_list[k]) - st_list[k])
                        for k in range(1, n)
                    ]
                    med_rest = float(np.median(rest_steps)) if rest_steps else 0.30
                    if (
                        (gap01 >= 0.35 or (w0_step >= 0.72 and (et_list[0] - st_list[0]) <= 0.42))
                        and med_rest <= 0.48
                        and not _has_midline_silent_breath_pause(
                            et_list[0], st_list[1], rms_10ms, rms_hop_sec, peak_rms
                        )
                    ):
                        va = max(0, min(len(rms_10ms) - 1, int((st_list[0] + 0.06) / rms_hop_sec)))
                        vb = max(va + 1, min(len(rms_10ms), int((st_list[1] - 0.03) / rms_hop_sec)))
                        if vb > va + 8:
                            seg_v = rms_10ms[va:vb]
                            min_rel = int(np.argmin(seg_v))
                            local_min = float(seg_v[min_rel])
                            local_max = float(np.max(seg_v))
                            if local_max > 1e-6 and local_min < min(local_max * 0.32, peak_rms * 0.16):
                                re_idx = va + min_rel
                                rise_th = local_min + (local_max - local_min) * 0.28
                                while re_idx < vb - 2 and rms_10ms[re_idx] < rise_th:
                                    re_idx += 1
                                re_onset = re_idx * rms_hop_sec
                                max_w0_dur = max(0.28, min(0.46, med_rest * 1.35))
                                pulled_st = max(st_list[0], re_onset, st_list[1] - max_w0_dur)
                                if pulled_st > st_list[0] + 0.14 and pulled_st < st_list[1] - 0.10:
                                    st_list[0] = pulled_st
                                    et_list[0] = st_list[1]

            if n >= 2:
                gap_active_th = max(peak_rms * 0.20, 1e-4)
                gap_quiet_th = max(peak_rms * 0.14, 1e-4)
                min_silence_break_f = max(5, int(0.08 / rms_hop_sec))
                for k in range(n - 1):
                    g_st = et_list[k]
                    g_et = st_list[k + 1]
                    gap_sec = g_et - g_st
                    if gap_sec < 0.18:
                        continue
                    ga = max(0, min(len(rms_10ms) - 1, int(g_st / rms_hop_sec)))
                    gb = max(ga + 1, min(len(rms_10ms), int(g_et / rms_hop_sec)))
                    seg_raw = rms_10ms[ga:gb]
                    seg_len = len(seg_raw)
                    if seg_len < 12:
                        continue
                    if seg_len >= 5:
                        seg_sm = np.convolve(seg_raw, np.array([0.25, 0.5, 0.25], dtype=np.float32), mode="same")
                    else:
                        seg_sm = seg_raw

                    gap_peak = float(np.max(seg_sm))
                    next_word_dur = et_list[k + 1] - st_list[k + 1]
                    next_coda = classify_vi_coda(words[k + 1])
                    is_melisma_candidate = (k + 1 == n - 1) and next_coda in ("open", "nasal")
                    is_spiky_next = next_word_dur <= (0.28 if is_melisma_candidate else 0.24)
                    prev_word_dur = et_list[k] - st_list[k]
                    prev_coda = classify_vi_coda(words[k])
                    # Spiky CTC engines (especially Lyric-Align Large-VI, where every syllable fires
                    # as a crisp 60-120ms onset spike) leave word k's sustained vowel inside [et[k], st[k+1]].
                    # NEVER pull st[k+1] backward across a normal syllable sustain (< 1.05s; < 1.55s on
                    # Lyric-Align) — only rescue genuine multi-second late-glide melisma / choir-echo gaps!
                    if engine_tag == "lyric_align_vi":
                        min_gap_for_pull = 1.55 if is_melisma_candidate else 1.85
                    else:
                        min_gap_for_pull = 1.05 if is_melisma_candidate else 1.25
                    if is_spiky_next and is_melisma_candidate:
                        max_gap_for_pull = 6.50
                    elif is_spiky_next:
                        max_gap_for_pull = 3.20
                    elif is_melisma_candidate and prev_word_dur <= 0.72:
                        # Handle call-and-response choir echo anchoring final open/nasal word 1.1-4.2s late
                        max_gap_for_pull = 4.20
                    else:
                        max_gap_for_pull = 1.65

                    if min_gap_for_pull <= gap_sec <= max_gap_for_pull and gap_peak >= gap_active_th:
                        tail_n = min(4, seg_len)
                        tail_rms = float(np.mean(seg_sm[-tail_n:]))
                        tail_min_th = (
                            max(gap_active_th * 0.65, gap_peak * 0.22)
                            if is_melisma_candidate
                            else max(gap_active_th, gap_peak * 0.30)
                        )
                        if tail_rms >= tail_min_th or (
                            is_melisma_candidate
                            and gap_sec >= 1.10
                            and float(np.mean(seg_sm >= gap_active_th)) >= 0.55
                        ):
                            back_limit = 0
                            silent_run = 0
                            for ri in range(seg_len - 1, -1, -1):
                                if seg_sm[ri] < gap_quiet_th:
                                    silent_run += 1
                                    if silent_run >= min_silence_break_f:
                                        back_limit = ri + silent_run
                                        break
                                else:
                                    silent_run = 0

                            # Folk call-and-response choir-echo guard:
                            # If CTC anchored the final melismatic word (e.g. "ơi") on a trailing
                            # backing-choir echo AFTER a brief quiet dip, while the lead singer's
                            # loud melisma already sang for >= 0.55s BEFORE that dip, pull st_list[k+1]
                            # back into the lead's pre-dip melisma instead of stopping at back_limit!
                            choir_echo_pulled = False
                            if (
                                is_melisma_candidate
                                and back_limit >= int(0.55 / rms_hop_sec)
                                and prev_word_dur <= 0.72
                                and gap_sec >= 1.10
                            ):
                                pre_seg = seg_sm[:back_limit]
                                pre_active_frac = float(np.mean(pre_seg >= gap_active_th)) if len(pre_seg) > 0 else 0.0
                                nxt_fa = max(0, min(len(rms_10ms) - 1, int(st_list[k + 1] / rms_hop_sec)))
                                nxt_fb = max(nxt_fa + 1, min(len(rms_10ms), int(et_list[k + 1] / rms_hop_sec) + 1))
                                nxt_pk = float(np.max(rms_10ms[nxt_fa:nxt_fb])) if nxt_fb > nxt_fa else 0.0
                                pre_pk = float(np.max(pre_seg)) if len(pre_seg) > 0 else 0.0
                                if pre_active_frac >= 0.62 and pre_pk >= max(gap_active_th, nxt_pk * 0.85):
                                    early_hi = min(len(pre_seg), max(6, int(0.85 / rms_hop_sec)))
                                    ev_idx = int(np.argmin(pre_seg[:early_hi]))
                                    ev_val = float(pre_seg[ev_idx])
                                    post_ev = pre_seg[ev_idx:]
                                    post_ev_pk = float(np.max(post_ev)) if len(post_ev) > 0 else pre_pk
                                    re_ev = ev_idx
                                    if ev_val < post_ev_pk * 0.68:
                                        rise_th = ev_val + (post_ev_pk - ev_val) * 0.25
                                        while re_ev < len(pre_seg) - 2 and pre_seg[re_ev] < rise_th:
                                            re_ev += 1
                                    cand_st = max(g_st, (ga + re_ev) * rms_hop_sec)
                                    # Trim end of pulled word to end of lead sustain (before choir echo dip)
                                    lead_end_f = back_limit - 1
                                    while lead_end_f > re_ev + 6 and pre_seg[lead_end_f] < gap_active_th * 0.75:
                                        lead_end_f -= 1
                                    cand_et = max(cand_st + 0.25, (ga + lead_end_f + 2) * rms_hop_sec)
                                    if cand_st < g_et - 0.35:
                                        st_list[k + 1] = cand_st
                                        et_list[k + 1] = min(et_list[k + 1], cand_et)
                                        valley_sec = (ga + ev_idx) * rms_hop_sec
                                        if valley_sec > et_list[k] + 0.03 and valley_sec <= cand_st:
                                            et_list[k] = valley_sec
                                        choir_echo_pulled = True
                            if choir_echo_pulled:
                                continue

                            search_hi = max(back_limit + 1, seg_len - 4)
                            if search_hi > back_limit + 2:
                                found_onset = False
                                v_idx = back_limit
                                re_idx = back_limit

                                if back_limit > 0:
                                    # A silence/dip break was already found right before back_limit.
                                    # Check if there is a genuine interior valley (drop + re-attack)
                                    # inside seg_sm[back_limit:]; otherwise back_limit itself is the true
                                    # onset of the sustained note (avoiding argmin landing on trailing decay).
                                    interior_v_ok = False
                                    if search_hi > back_limit + 10:
                                        iv_sub = seg_sm[back_limit + 4 : search_hi]
                                        iv_idx = back_limit + 4 + int(np.argmin(iv_sub))
                                        iv_val = float(seg_sm[iv_idx])
                                        iv_post = seg_sm[iv_idx:]
                                        iv_pre = seg_sm[back_limit:iv_idx]
                                        iv_post_peak = float(np.max(iv_post)) if len(iv_post) > 0 else 0.0
                                        iv_pre_peak = float(np.max(iv_pre)) if len(iv_pre) > 0 else 0.0
                                        if (
                                            len(iv_post) >= 10
                                            and iv_pre_peak >= gap_active_th
                                            and iv_post_peak >= gap_active_th
                                            and iv_val < iv_post_peak * 0.55
                                            and float(np.mean(iv_post >= gap_active_th)) >= 0.65
                                        ):
                                            v_idx = iv_idx
                                            rise_th = iv_val + (iv_post_peak - iv_val) * 0.25
                                            re_idx = iv_idx
                                            while re_idx < seg_len - 2 and seg_sm[re_idx] < rise_th:
                                                re_idx += 1
                                            interior_v_ok = True
                                            found_onset = True

                                    if not interior_v_ok:
                                        post_break = seg_sm[back_limit:]
                                        pb_peak = float(np.max(post_break)) if len(post_break) > 0 else 0.0
                                        pb_active_frac = (
                                            float(np.mean(post_break >= gap_active_th))
                                            if len(post_break) > 0
                                            else 0.0
                                        )
                                        if len(post_break) >= 10 and pb_peak >= gap_active_th and pb_active_frac >= 0.65:
                                            v_idx = back_limit
                                            rise_th = max(gap_quiet_th, gap_quiet_th + (pb_peak - gap_quiet_th) * 0.20)
                                            re_idx = back_limit
                                            while re_idx < seg_len - 2 and seg_sm[re_idx] < rise_th:
                                                re_idx += 1
                                            found_onset = True
                                else:
                                    # When a final open/nasal melisma spans >= 1.25s continuously
                                    # (e.g. "đò" -> 5s "ơ~~~~~~~i"), check the EARLY syllable transition
                                    # window first so a vibrato dip near the trailing decay doesn't
                                    # hijack argmin away from the true melisma onset!
                                    early_melisma_hit = False
                                    if (
                                        is_melisma_candidate
                                        and gap_sec >= 1.25
                                        and (is_spiky_next or prev_word_dur <= 0.72)
                                        and float(np.mean(seg_sm >= gap_active_th)) >= 0.68
                                    ):
                                        early_hi = min(search_hi, max(8, int(1.05 / rms_hop_sec)))
                                        early_sub = seg_sm[0:early_hi]
                                        ev_idx = int(np.argmin(early_sub))
                                        ev_val = float(seg_sm[ev_idx])
                                        post_ev = seg_sm[ev_idx:]
                                        post_ev_pk = float(np.max(post_ev)) if len(post_ev) > 0 else gap_peak
                                        post_ev_act = (
                                            float(np.mean(post_ev >= gap_active_th)) if len(post_ev) > 0 else 0.0
                                        )
                                        has_early_valley = ev_val < post_ev_pk * 0.68
                                        seamless_legato_hold = (
                                            is_spiky_next
                                            and prev_word_dur >= 0.22
                                            and float(np.mean(seg_sm >= gap_active_th)) >= 0.75
                                        )
                                        if post_ev_pk >= gap_active_th and post_ev_act >= 0.68 and (
                                            has_early_valley or seamless_legato_hold
                                        ):
                                            v_idx = ev_idx
                                            if has_early_valley:
                                                rise_th = ev_val + (post_ev_pk - ev_val) * 0.25
                                                re_idx = ev_idx
                                                while re_idx < seg_len - 2 and seg_sm[re_idx] < rise_th:
                                                    re_idx += 1
                                            else:
                                                # Seamless legato vowel-to-vowel hold (e.g. "đò" -> "ơ~~~i"):
                                                # pick shallowest dip in the first 0.55s right after word k
                                                tight_hi = min(search_hi, max(4, int(0.55 / rms_hop_sec)))
                                                v_idx = int(np.argmin(seg_sm[:tight_hi]))
                                                re_idx = v_idx
                                            early_melisma_hit = True
                                            found_onset = True

                                    if not early_melisma_hit:
                                        sub_v = seg_sm[back_limit:search_hi]
                                        v_rel = int(np.argmin(sub_v))
                                        v_idx = back_limit + v_rel
                                        v_val = float(seg_sm[v_idx])
                                        post_slice = seg_sm[v_idx:]
                                        post_peak = float(np.max(post_slice)) if len(post_slice) > 0 else gap_peak
                                        post_active_frac = (
                                            float(np.mean(post_slice >= gap_active_th)) if len(post_slice) > 0 else 0.0
                                        )
                                        # Extended >1.35s sustained-belt pullback without a silence break requires
                                        # a clear vocal valley so we never steal a flat legato sustain from word k.
                                        has_valley = v_val < post_peak * 0.55
                                        if (
                                            post_peak >= gap_active_th
                                            and post_active_frac >= 0.65
                                            and (gap_sec <= 1.35 or has_valley)
                                        ):
                                            if has_valley:
                                                rise_th = v_val + (post_peak - v_val) * 0.25
                                                re_idx = v_idx
                                                while re_idx < seg_len - 2 and seg_sm[re_idx] < rise_th:
                                                    re_idx += 1
                                            else:
                                                re_idx = v_idx
                                            found_onset = True

                                if found_onset:
                                    if is_spiky_next and is_melisma_candidate:
                                        max_pull_sec = 5.80
                                    elif is_spiky_next:
                                        max_pull_sec = 2.65
                                    elif is_melisma_candidate and prev_word_dur <= 0.72:
                                        max_pull_sec = 3.80
                                    else:
                                        max_pull_sec = 0.95
                                    min_prev_keep = 0.28 if prev_coda in ("open", "nasal") else 0.16
                                    new_next_st = max(
                                        g_st,
                                        st_list[k] + min_prev_keep,
                                        g_et - max_pull_sec,
                                        (ga + re_idx) * rms_hop_sec,
                                    )
                                    if new_next_st < g_et - 0.12:
                                        st_list[k + 1] = new_next_st
                                        valley_sec = (ga + v_idx) * rms_hop_sec
                                        if valley_sec > et_list[k] + 0.03 and valley_sec <= new_next_st:
                                            if float(np.mean(seg_sm[: max(1, v_idx)] >= gap_active_th)) >= 0.50:
                                                et_list[k] = valley_sec
                                        continue

                    wa = max(0, min(len(rms_10ms) - 1, int(st_list[k] / rms_hop_sec)))
                    wb = max(wa + 1, min(len(rms_10ms), int(et_list[k] / rms_hop_sec)))
                    word_pk = float(np.max(rms_10ms[wa:wb]))
                    local_ref = max(word_pk, peak_rms * 0.28)
                    head_active_th = max(local_ref * 0.12, peak_rms * 0.055, 1e-4)
                    head_quiet_th = max(local_ref * 0.08, peak_rms * 0.038, 1e-4)

                    head_n = min(6, seg_len)
                    if float(np.max(seg_sm[:head_n])) >= head_active_th or float(np.max(seg_sm)) >= head_active_th * 1.4:
                        min_pause_f = max(10, int(0.14 / rms_hop_sec))
                        pause_idx = seg_len
                        q_run = 0
                        for ri in range(seg_len):
                            if seg_sm[ri] < head_quiet_th:
                                q_run += 1
                                if q_run >= min_pause_f:
                                    pause_idx = ri - q_run + 1
                                    break
                            else:
                                q_run = 0
                        last_act = -1
                        for ri in range(pause_idx - 1, -1, -1):
                            if seg_sm[ri] >= head_active_th:
                                last_act = ri
                                break
                        if last_act > 2:
                            tail_end_sec = (ga + last_act + 1) * rms_hop_sec
                            if tail_end_sec > et_list[k] + 0.04 and tail_end_sec <= g_et - 0.04:
                                et_list[k] = min(et_list[k] + 0.95, tail_end_sec)

            last_dur = et_list[-1] - st_list[-1]
            if last_dur > 0.75:
                lf_a = max(0, min(len(rms_10ms) - 1, int(st_list[-1] / rms_hop_sec)))
                lf_b = max(lf_a + 1, min(len(rms_10ms), int(et_list[-1] / rms_hop_sec)))
                last_peak = float(np.max(rms_10ms[lf_a:lf_b])) if lf_b > lf_a else peak_rms
                thresh = max(peak_rms * 0.16, last_peak * 0.22)
                active_end_f = lf_b - 1
                while active_end_f > lf_a + int(0.22 / rms_hop_sec) and rms_10ms[active_end_f] < thresh:
                    active_end_f -= 1
                trimmed_et = (active_end_f + 3) * rms_hop_sec
                if trimmed_et < et_list[-1]:
                    et_list[-1] = max(st_list[-1] + 0.22, trimmed_et)

            if n >= 2:
                last_word_dur = et_list[-1] - st_list[-1]
                if (
                    last_word_dur <= 0.42
                    and right_limit > st_list[-1] - 0.15
                    and right_limit - st_list[-1] <= 0.65
                    and (
                        st_list[-1] - st_list[-2] >= 0.90
                        or st_list[-1] - et_list[-2] >= 0.55
                    )
                ):
                    rl_a = max(0, min(len(rms_10ms) - 1, int(right_limit / rms_hop_sec)))
                    rl_b = max(
                        rl_a + 1,
                        min(len(rms_10ms), int((right_limit + 0.25) / rms_hop_sec)),
                    )
                    next_line_active = (
                        (
                            rl_b > rl_a + 2
                            and float(np.mean(rms_10ms[rl_a:rl_b] >= peak_rms * 0.18)) >= 0.50
                        )
                        or (
                            is_tight_next
                            and rl_a < len(rms_10ms)
                            and float(rms_10ms[rl_a]) >= peak_rms * 0.18
                        )
                    )
                    has_gap_before_right = False
                    if next_line_active:
                        lw_a = max(0, min(len(rms_10ms) - 1, int(st_list[-1] / rms_hop_sec)))
                        lw_b = max(lw_a + 1, min(len(rms_10ms), int(et_list[-1] / rms_hop_sec)))
                        lw_active_th = max(peak_rms * 0.18, 1e-4)
                        lw_seg = rms_10ms[lw_a:lw_b]
                        lw_active_frames = int(np.sum(lw_seg >= lw_active_th))
                        lw_has_independent_energy = (
                            len(lw_seg) > 0
                            and float(np.max(lw_seg)) >= lw_active_th
                            and lw_active_frames >= max(4, int(round(0.08 / rms_hop_sec)))
                            and (lw_active_frames / float(len(lw_seg))) >= 0.40
                        )
                        if lw_has_independent_energy and (right_limit - et_list[-1]) >= 0.06:
                            gp_a = max(0, min(len(rms_10ms) - 1, int(et_list[-1] / rms_hop_sec)))
                            gp_b = max(gp_a + 1, min(len(rms_10ms), int(right_limit / rms_hop_sec)))
                            if gp_b > gp_a:
                                gap_quiet_th = max(peak_rms * 0.16, 1e-4)
                                min_gap_f = max(3, int(round(0.05 / rms_hop_sec)))
                                min_long_gap_f = max(4, int(round(0.08 / rms_hop_sec)))
                                max_delay_f = max(2, int(round(0.04 / rms_hop_sec)))
                                gap_seg = rms_10ms[gp_a:gp_b]
                                gap_quiet_frac = float(np.mean(gap_seg < gap_quiet_th))
                                q_run = 0
                                q_start = -1
                                for fi in range(gp_a, gp_b):
                                    if rms_10ms[fi] < gap_quiet_th:
                                        if q_run == 0:
                                            q_start = fi
                                        q_run += 1
                                        if (
                                            q_run >= min_gap_f and (q_start - gp_a) <= max_delay_f
                                        ) or (
                                            q_run >= min_long_gap_f and gap_quiet_frac >= 0.50
                                        ):
                                            has_gap_before_right = True
                                            break
                                    else:
                                        q_run = 0
                                        q_start = -1
                    if next_line_active and not has_gap_before_right:
                        sa = max(0, min(len(rms_10ms) - 1, int(st_list[-2] / rms_hop_sec)))
                        sb = max(sa + 1, min(len(rms_10ms), int(st_list[-1] / rms_hop_sec)))
                        valley_quiet_th = max(peak_rms * 0.14, 1e-4)
                        valley_active_th = max(peak_rms * 0.20, 1e-4)
                        min_val_f = max(10, int(0.14 / rms_hop_sec))
                        min_act_f = max(15, int(0.25 / rms_hop_sec))
                        max_post_valley_f = int(0.35 / rms_hop_sec)
                        val_start = -1
                        val_end = -1
                        run = 0
                        for fi in range(sb - 1, sa - 1, -1):
                            if rms_10ms[fi] < valley_quiet_th:
                                run += 1
                                if run >= min_val_f and val_end < 0:
                                    val_end = fi + run
                            else:
                                if val_end >= 0:
                                    val_start = fi + 1
                                    break
                                run = 0
                        if val_end >= 0 and val_start < 0:
                            val_start = sa
                        if (
                            val_end >= 0
                            and val_start > sa + min_act_f
                            and (sb - val_end) <= max_post_valley_f
                        ):
                            act_end = -1
                            for fi in range(val_start - 1, sa - 1, -1):
                                if rms_10ms[fi] >= valley_active_th:
                                    act_end = fi
                                    break
                            if act_end >= sa:
                                act_count = int(
                                    np.sum(rms_10ms[sa : act_end + 1] >= valley_active_th)
                                )
                                if act_count >= min_act_f:
                                    pre_valley_end = (act_end + 1) * rms_hop_sec
                                    if (
                                        pre_valley_end <= st_list[-1] - 0.35
                                        and pre_valley_end >= st_list[-2] + 0.18
                                    ):
                                        w_last_dur = min(
                                            0.65,
                                            max(0.16, (pre_valley_end - st_list[-2]) * 0.45),
                                        )
                                        st_list[-1] = pre_valley_end - w_last_dur
                                        et_list[-1] = pre_valley_end
                                        et_list[-2] = min(et_list[-2], st_list[-1])

            first_is_open = classify_vi_coda(words[0]) in ("open", "nasal")
            if (
                n == 1
                and (et_list[0] - st_list[0]) < (4.20 if first_is_open else 0.75)
                and right_limit > et_list[0] + 0.20
            ):
                max_hold_et = min(right_limit - 0.05, st_list[0] + (5.20 if first_is_open else 1.85))
                sf_a = max(0, min(len(rms_10ms) - 1, int(et_list[0] / rms_hop_sec)))
                sf_b = max(sf_a + 1, min(len(rms_10ms), int(max_hold_et / rms_hop_sec)))
                if sf_b > sf_a + 10:
                    s_th = max(peak_rms * (0.16 if first_is_open else 0.18), 1e-4)
                    cur_f = sf_a
                    quiet_run = 0
                    min_break_f = max(8 if first_is_open else 6, int((0.10 if first_is_open else 0.08) / rms_hop_sec))
                    for fi in range(sf_a, sf_b):
                        if rms_10ms[fi] >= s_th:
                            cur_f = fi
                            quiet_run = 0
                        else:
                            quiet_run += 1
                            if quiet_run >= min_break_f:
                                break
                    ext_et = (cur_f + 2) * rms_hop_sec
                    if ext_et > et_list[0] + 0.12:
                        et_list[0] = min(max_hold_et, ext_et)

            # Multi-word final-word sustained-note extension:
            # CTC emissions are peaky and often fire on the attack or closing glide of a held
            # final vowel (e.g. "ơi——", "đò——", "thương——", "em——"), leaving the final word ending
            # early while continuous vocal energy is still held. Open/nasal Vietnamese codas support
            # extended folk/bolero melismas (up to 6.5s on finales, 3.8s mid-song) while checked stop
            # codas (-p/-t/-c/-ch) stay crisp and tight (1.55s).
            sustain_ceil = (
                min(right_limit - 0.05, float(next_line_start) - 0.06)
                if next_line_start is not None
                else (right_limit - 0.05 if not is_tight_next else et_list[-1])
            )
            last_is_open = classify_vi_coda(words[-1]) in ("open", "nasal")
            max_trigger_dur = 4.50 if last_is_open else 0.72
            if n >= 2 and (et_list[-1] - st_list[-1]) < max_trigger_dur and sustain_ceil > et_list[-1] + 0.08:
                room_to_next = (
                    (float(next_line_start) - st_list[-1])
                    if next_line_start is not None
                    else (right_limit - st_list[-1])
                )
                if last_is_open:
                    max_hold_span = 6.50 if (not is_tight_next and room_to_next >= 4.2) else 3.80
                else:
                    max_hold_span = 1.55
                max_hold_et = min(sustain_ceil, st_list[-1] + max_hold_span)
                lw_a = max(0, min(len(rms_10ms) - 1, int(st_list[-1] / rms_hop_sec)))
                sf_a = max(lw_a, min(len(rms_10ms) - 1, int(et_list[-1] / rms_hop_sec)))
                sf_b = max(sf_a + 1, min(len(rms_10ms), int(max_hold_et / rms_hop_sec)))
                if sf_b > sf_a + 6:
                    lw_pk = float(np.max(rms_10ms[lw_a : max(lw_a + 1, sf_a + 1)]))
                    ln_a = max(0, min(len(rms_10ms) - 1, int(st_list[0] / rms_hop_sec)))
                    line_pk = float(np.max(rms_10ms[ln_a : max(ln_a + 1, sf_a + 1)]))
                    if last_is_open:
                        global_scaled = min(peak_rms * 0.20, max(peak_rms * 0.10, line_pk * 0.36))
                        s_th = max(global_scaled, lw_pk * 0.26, 1e-4)
                        min_break_f = max(8, int(0.10 / rms_hop_sec))
                    else:
                        global_scaled = min(peak_rms * 0.22, max(peak_rms * 0.10, line_pk * 0.42))
                        s_th = max(global_scaled, lw_pk * 0.30, 1e-4)
                        min_break_f = max(4, int(0.06 / rms_hop_sec))
                    # Require active vocal energy right at the current end before extending
                    if float(np.max(rms_10ms[max(0, sf_a - 2) : min(len(rms_10ms), sf_a + 3)])) >= s_th:
                        cur_f = sf_a
                        quiet_run = 0
                        for fi in range(sf_a, sf_b):
                            if rms_10ms[fi] >= s_th:
                                cur_f = fi
                                quiet_run = 0
                            else:
                                quiet_run += 1
                                if quiet_run >= min_break_f:
                                    break
                        ext_et = (cur_f + 2) * rms_hop_sec
                        if ext_et > et_list[-1] + 0.06:
                            et_list[-1] = min(max_hold_et, ext_et)

    segments: List[Tuple[int, int]] = []
    seg_lo = 0
    for k in range(n - 1):
        if _has_midline_silent_breath_pause(et_list[k], st_list[k + 1], rms_10ms, rms_hop_sec, peak_rms):
            segments.append((seg_lo, k))
            seg_lo = k + 1
    segments.append((seg_lo, n - 1))

    for s_lo, s_hi in segments:
        seg_n = s_hi - s_lo + 1
        if seg_n < 3:
            continue
        seg_start = st_list[s_lo]
        seg_end = (
            min(right_limit, et_list[s_hi])
            if (s_hi == n - 1 and right_limit > seg_start + 0.25)
            else et_list[s_hi]
        )
        seg_dur = max(0.12, seg_end - seg_start)
        if seg_dur < seg_n * 0.19:
            continue
        seg_word_durs = [
            max(0.06, (st_list[k + 1] if k + 1 <= s_hi else seg_end) - st_list[k])
            for k in range(s_lo, s_hi + 1)
        ]
        interior_max = max(seg_word_durs[:-1]) if seg_n >= 2 else seg_word_durs[0]
        crushed_run = False
        if seg_n >= 4:
            for k in range(s_lo, s_hi - 1):
                run_dur = (st_list[k + 3] if k + 3 <= s_hi else seg_end) - st_list[k]
                if run_dur < 0.345:
                    crushed_run = True
                    break
        crushed_words = sum(1 for d in seg_word_durs if d < 0.11)
        is_severe_3w_crush = (
            seg_n == 3
            and seg_dur >= 0.85
            and interior_max >= 1.55
            and min(seg_word_durs) < 0.095
            and (interior_max / max(0.06, min(seg_word_durs))) > 12.0
        )
        if is_severe_3w_crush or (
            seg_n >= 4
            and interior_max >= 0.90
            and (
                crushed_run
                or (crushed_words >= 2 and (interior_max / max(0.06, float(np.median(seg_word_durs))) > 5.2))
            )
        ):
            teacher_priors = load_teacher_priors()
            weights = [estimate_teacher_syllable_weight(words[k], teacher_priors) for k in range(s_lo, s_hi + 1)]
            total_w = sum(weights) or float(seg_n)
            even_st = []
            even_et = []
            cur = seg_start
            for w in weights:
                wd = seg_dur * (w / total_w)
                even_st.append(cur)
                even_et.append(cur + wd)
                cur += wd
            for offset, k in enumerate(range(s_lo, s_hi + 1)):
                st_list[k] = 0.30 * st_list[k] + 0.70 * even_st[offset]
                et_list[k] = max(st_list[k] + 0.08, 0.30 * et_list[k] + 0.70 * even_et[offset])

    # Dead-Silence Chasm Outlier Pullback:
    # If CTC Viterbi jumped 1+ edge words across a wide dead-silence/instrumental chasm
    # (>= 2.0s gap containing >= 1.50s continuous silence < 12% peak, e.g. jumping 14s onto a DJ blip),
    # pull those straggler words back onto the dominant active-vocal cluster so no line ever spans 10-16s!
    if n >= 2 and rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0.0 and peak_rms > 1e-4:
        chasm_sil_th = max(peak_rms * 0.12, 1e-4)
        min_chasm_sil_f = max(20, int(round(1.50 / rms_hop_sec)))

        def _has_dead_silence_chasm(g_st: float, g_et: float) -> bool:
            if g_et - g_st < 2.0:
                return False
            fa_c = max(0, min(len(rms_10ms) - 1, int(g_st / rms_hop_sec)))
            fb_c = max(fa_c + 1, min(len(rms_10ms), int(g_et / rms_hop_sec)))
            if fb_c - fa_c < min_chasm_sil_f:
                return False
            q_run = 0
            for fi in range(fa_c, fb_c):
                if rms_10ms[fi] < chasm_sil_th:
                    q_run += 1
                    if q_run >= min_chasm_sil_f:
                        return True
                else:
                    q_run = 0
            return False

        clusters: List[Tuple[int, int]] = []
        c_lo = 0
        for k in range(n - 1):
            if _has_dead_silence_chasm(et_list[k], st_list[k + 1]):
                clusters.append((c_lo, k))
                c_lo = k + 1
        clusters.append((c_lo, n - 1))

        if len(clusters) >= 2:
            # Pick largest cluster (tie-break: earliest cluster so trailing stragglers snap back)
            dom_lo, dom_hi = max(clusters, key=lambda c: (c[1] - c[0] + 1, -c[0]))
            dom_st = st_list[dom_lo]
            dom_et = et_list[dom_hi]
            # Pull straggling trailing words back into the end of the dominant active vocal block
            if dom_hi < n - 1:
                n_tail = (n - 1) - dom_hi
                # Find true end of vocal activity right after dom_et (before the dead-silence chasm)
                f_d0 = max(0, min(len(rms_10ms) - 1, int(dom_et / rms_hop_sec)))
                f_d1 = max(f_d0 + 1, min(len(rms_10ms), int(min(st_list[dom_hi + 1], dom_et + 2.5) / rms_hop_sec)))
                active_end = dom_et
                q_run = 0
                for fi in range(f_d0, f_d1):
                    if rms_10ms[fi] >= chasm_sil_th * 1.4:
                        active_end = (fi + 1) * rms_hop_sec
                        q_run = 0
                    else:
                        q_run += 1
                        if q_run >= int(round(0.35 / rms_hop_sec)):
                            break
                tail_end = max(active_end, dom_et + n_tail * 0.24)
                tail_end = min(tail_end, dom_et + max(0.85, n_tail * 0.55))
                if right_limit > dom_et + 0.15:
                    tail_end = min(tail_end, right_limit)
                # If dominant last word itself stretched to absorb the missing tail, share its tail cleanly
                share_st = dom_et
                if tail_end - share_st < n_tail * 0.16 and (et_list[dom_hi] - st_list[dom_hi]) >= 0.45:
                    borrow = min((et_list[dom_hi] - st_list[dom_hi]) * 0.45, n_tail * 0.26)
                    share_st = max(st_list[dom_hi] + 0.12, dom_et - borrow)
                    et_list[dom_hi] = share_st
                    tail_end = max(tail_end, share_st + n_tail * 0.22)
                step = max(0.10, (tail_end - share_st) / float(n_tail))
                for off in range(n_tail):
                    idx = dom_hi + 1 + off
                    st_list[idx] = share_st + off * step
                    et_list[idx] = share_st + (off + 1) * step
            # Pull straggling leading words forward right before the dominant cluster
            if dom_lo > 0:
                n_head = dom_lo
                head_dur = min(dom_st, max(0.24 * n_head, min(0.45 * n_head, dom_st - st_list[0])))
                head_st = max(0.0, dom_st - head_dur)
                step = max(0.10, (dom_st - head_st) / float(n_head))
                for off in range(n_head):
                    st_list[off] = head_st + off * step
                    et_list[off] = head_st + (off + 1) * step

    # Kara Studio `natEnds` legato rule: interior words seamlessly bridge into the next
    # word's onset unless there is a true silent breath pause (>= 150ms below 12% of p90 RMS
    # after the first 150ms). Eliminates zip-then-freeze speed jitter between syllables.
    if n >= 2 and rms_10ms is not None and len(rms_10ms) > 0:
        for k in range(n - 1):
            w_st = st_list[k]
            next_st = st_list[k + 1]
            if next_st <= w_st + 0.06:
                continue
            f_start = max(0, min(len(rms_10ms) - 1, int(w_st / rms_hop_sec)))
            f_end = max(f_start + 1, min(len(rms_10ms), int(next_st / rms_hop_sec)))
            nat_end = next_st
            if f_end - f_start > 20:
                seg_rms = rms_10ms[f_start:f_end]
                p90 = float(np.percentile(seg_rms, 90))
                if p90 > 1e-5:
                    sil_th = p90 * 0.12
                    q_run = 0
                    for fi in range(f_start + 15, f_end):
                        if rms_10ms[fi] < sil_th:
                            q_run += 1
                            if q_run >= 15:
                                nat_end = (fi - q_run + 1) * rms_hop_sec
                                break
                        else:
                            q_run = 0
            et_list[k] = max(et_list[k], min(next_st, max(w_st + 0.06, nat_end)))
    elif n >= 2:
        for k in range(n - 1):
            if st_list[k + 1] - et_list[k] <= 0.42:
                et_list[k] = max(et_list[k], st_list[k + 1])

    out_s: List[Dict[str, Any]] = []
    for k in range(n):
        t0 = st_list[k]
        if k > 0 and t0 < out_s[k - 1]["startTime"] + 0.05:
            t0 = out_s[k - 1]["startTime"] + 0.05
        if k > 0 and out_s[k - 1]["endTime"] > t0:
            out_s[k - 1]["endTime"] = round(t0, 3)

        is_last = k == n - 1
        is_open_coda = classify_vi_coda(words[k]) in ("open", "nasal")
        max_word_dur = (1.35 if is_tight_next else 1.85) if is_last else 1.05
        if (
            et_list[k] > t0 + max_word_dur
            and rms_10ms is not None
            and len(rms_10ms) > 10
            and rms_hop_sec > 0
            and peak_rms > 1e-4
        ):
            hold_probe_st = t0 + max_word_dur * 0.65
            hold_probe_et = min(et_list[k], right_limit) if is_last and right_limit > t0 + 0.08 else et_list[k]
            if not is_last and k + 1 < n and st_list[k + 1] > t0 + 0.06:
                hold_probe_et = min(hold_probe_et, st_list[k + 1])
            if hold_probe_et > hold_probe_st + 0.08 and not _has_midline_silent_breath_pause(
                t0, hold_probe_et, rms_10ms, rms_hop_sec, peak_rms
            ):
                ha = max(0, min(len(rms_10ms) - 1, int(hold_probe_st / rms_hop_sec)))
                hb = max(ha + 1, min(len(rms_10ms), int(hold_probe_et / rms_hop_sec)))
                hold_th = peak_rms * (0.18 if is_open_coda else 0.22)
                if hb > ha + 4 and float(np.mean(rms_10ms[ha:hb] >= hold_th)) >= 0.65:
                    if is_last:
                        max_word_dur = (3.80 if is_tight_next else 6.80) if is_open_coda else (1.85 if is_tight_next else 2.20)
                    else:
                        max_word_dur = 3.20 if is_open_coda else 1.45
        t1 = min(et_list[k], t0 + max_word_dur)
        if is_last and right_limit > t0 + 0.08:
            t1 = min(t1, right_limit)
        if not is_last and k + 1 < n and st_list[k + 1] > t0 + 0.06:
            t1 = min(t1, st_list[k + 1])
        t1 = max(t0 + 0.06, t1)
        raw_lp = word_scores[k] if (word_scores is not None and k < len(word_scores)) else (-10.0 if is_fallback else -2.0)
        lp_val, conf_val, unc_val = calibrate_ctc_word_confidence(raw_lp, engine_tag=engine_tag, is_fallback=is_fallback)
        entry: Dict[str, Any] = {
            "text": words[k],
            "startTime": round(t0, 3),
            "endTime": round(t1, 3),
            "logProb": lp_val,
            "confidence": conf_val,
            "unc": unc_val,
            "isFallback": bool(is_fallback),
            "onsetClass": int(onset_classes[k]) if onset_classes and k < len(onset_classes) else 3,
        }
        if is_recovered:
            entry["isRecovered"] = True
        out_s.append(entry)
    return out_s


def align_word_block_detailed(
    emission_slice: Any,
    window_start_sec: float,
    frame_sec: float,
    words: List[str],
    vocab: Dict[str, int],
    device: Any,
    blank_id: int = 0,
    tokenizer_fn: Any = None,
) -> Optional[Tuple[List[Tuple[float, float]], List[float]]]:
    """Run torchaudio.functional.forced_align and return ([(start, end), ...], per_word_mean_log_prob)."""
    import torch
    import torchaudio.functional as F

    if not words or emission_slice.shape[0] < 4:
        return None

    tok_fn = tokenizer_fn or romanize_token_for_mms
    token_groups: List[List[int]] = [tok_fn(w, vocab) for w in words]
    flat_targets: List[int] = []
    word_char_ranges: List[Tuple[int, int]] = []

    for grp in token_groups:
        start_idx = len(flat_targets)
        flat_targets.extend(grp)
        word_char_ranges.append((start_idx, len(flat_targets)))

    if emission_slice.shape[0] < len(flat_targets) + 2:
        return None

    em_t = emission_slice.unsqueeze(0).to(device)
    tgt_t = torch.tensor([flat_targets], dtype=torch.int32, device=device)

    try:
        aligned_tokens, scores = F.forced_align(em_t, tgt_t, blank=blank_id)
        spans = F.merge_tokens(aligned_tokens[0].cpu(), scores[0].cpu(), blank=blank_id)
    except Exception:
        aligned_tokens, scores = F.forced_align(em_t.cpu(), tgt_t.cpu(), blank=blank_id)
        spans = F.merge_tokens(aligned_tokens[0], scores[0], blank=blank_id)

    if len(spans) != len(flat_targets):
        if len(spans) == 0:
            return None
        total_spans = len(spans)
        total_chars = max(1, len(flat_targets))
        results: List[Tuple[float, float]] = []
        word_scores: List[float] = []
        for s_i, e_i in word_char_ranges:
            sp_start = min(total_spans - 1, int(round((s_i / total_chars) * total_spans)))
            sp_end = min(total_spans - 1, max(sp_start, int(round((e_i / total_chars) * total_spans)) - 1))
            t0 = window_start_sec + spans[sp_start].start * frame_sec
            t1 = window_start_sec + spans[sp_end].end * frame_sec
            results.append((round(t0, 3), round(max(t0 + 0.06, t1), 3)))
            sc_slice = [float(spans[idx].score) for idx in range(sp_start, sp_end + 1)]
            word_scores.append(float(np.mean(sc_slice)) if sc_slice else -10.0)
        return results, word_scores

    results = []
    word_scores = []
    for s_i, e_i in word_char_ranges:
        first_span = spans[s_i]
        last_span = spans[e_i - 1]
        t0 = window_start_sec + first_span.start * frame_sec
        t1 = window_start_sec + last_span.end * frame_sec
        results.append((round(t0, 3), round(max(t0 + 0.06, t1), 3)))
        sc_slice = [float(spans[idx].score) for idx in range(s_i, e_i)]
        word_scores.append(float(np.mean(sc_slice)) if sc_slice else -10.0)
    return results, word_scores


def align_word_block(
    emission_slice: Any,
    window_start_sec: float,
    frame_sec: float,
    words: List[str],
    vocab: Dict[str, int],
    device: Any,
    blank_id: int = 0,
    tokenizer_fn: Any = None,
) -> Optional[List[Tuple[float, float]]]:
    """Run torchaudio.functional.forced_align on a vocal window and return [(start, end), ...] per word."""
    detailed = align_word_block_detailed(
        emission_slice,
        window_start_sec,
        frame_sec,
        words,
        vocab,
        device,
        blank_id=blank_id,
        tokenizer_fn=tokenizer_fn,
    )
    return detailed[0] if detailed is not None else None
