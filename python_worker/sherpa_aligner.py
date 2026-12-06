#!/usr/bin/env python3
"""
KaraStudio AI — Optional Lightweight CPU Vietnamese ASR via `sherpa-onnx` Zipformer-vi-30M int8.

Designed as an optional fast CPU anchor transcriber for custom-paste lyrics on non-NVIDIA PCs.
Downloads and SHA-256 verifies `sherpa-onnx-zipformer-vi-30M-int8-2026-02-09.tar.bz2` on demand
into `userData/asr/`, runs energy-windowed (max 22s + 0.3s pad) decoding via `OfflineRecognizer`,
and outputs `[{ lineIndex, role, text, startTime, endTime, syllables }]` matching
`vocal_transcribe_align.py`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tarfile
import unicodedata
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from ctc_common import (  # noqa: E402
    SHARED_MODELS_ROOT,
    bootstrap_runtime_paths,
    emit_progress,
    load_audio_mono_16k,
    progress_callback_scope,
)
from onnx_patcher import get_user_data_dir  # noqa: E402

bootstrap_runtime_paths()

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import numpy as np  # noqa: E402


SR = 16000
HOP_10MS = 160  # 100 fps
WIN_30MS = 480

ZIPFORMER_VI_ARCHIVE_NAME = "sherpa-onnx-zipformer-vi-30M-int8-2026-02-09.tar.bz2"
ZIPFORMER_VI_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
    + ZIPFORMER_VI_ARCHIVE_NAME
)
ZIPFORMER_VI_ARCHIVE_SIZE = 26442384  # 0x1937a90

# Exact file byte sizes and SHA-256 digests verified against k2-fsa release archive
ZIPFORMER_VI_FILES: Dict[str, Tuple[int, str]] = {
    "encoder.int8.onnx": (
        27699063,  # 0x1a6a777
        "8ef5286dd427eb108055c2ddc1982aa31e544706072d5ea228729292dacade68",
    ),
    "decoder.onnx": (
        5165084,  # 0x4ed01c
        "cf2aa385b82c9d5d40cd29c3188af52d0249b3b78f0d4b7eb84ad502d50c7e7f",
    ),
    "joiner.int8.onnx": (
        1033417,  # 0xfc4c9
        "7311d2e17b810ecea515d79c71cc4668af8759256a06fa01d27047772320c821",
    ),
    "tokens.txt": (
        23238,  # 0x5ac6
        "ca8171f8bbd516c050b627582f2125c8f5f1f6ed967ab41b0fa9aae2cf61b492",
    ),
}

_SHERPA_DLL_DIRS_REGISTERED: set[str] = set()
_CJK_RE = re.compile(r"[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]")


def _get_sherpa_site_packages_candidates() -> List[Path]:
    candidates: List[Path] = []
    env_sp = os.environ.get("KARASTUDIO_SHERPA_SITE_PACKAGES", "").strip()
    if env_sp:
        for p in env_sp.split(os.pathsep):
            if p.strip():
                candidates.append(Path(p.strip()))
    candidates.append(SHARED_MODELS_ROOT / "sherpa_site_packages")
    return candidates


def _bootstrap_sherpa_runtime() -> None:
    """Add `shared_models/sherpa_site_packages` and its Windows DLL dir if present."""
    for sp in _get_sherpa_site_packages_candidates():
        if not sp.is_dir():
            continue
        sp_str = str(sp.resolve())
        sp_norm = os.path.normcase(sp_str)
        if not any(os.path.normcase(os.path.abspath(e or ".")) == sp_norm for e in sys.path):
            sys.path.insert(0, sp_str)
        if sys.platform == "win32" and hasattr(os, "add_dll_directory"):
            for lib_dir in (sp / "sherpa_onnx" / "lib", sp / "sherpa_onnx"):
                if lib_dir.is_dir():
                    lib_str = str(lib_dir.resolve())
                    lib_norm = os.path.normcase(lib_str)
                    if lib_norm not in _SHERPA_DLL_DIRS_REGISTERED:
                        try:
                            os.add_dll_directory(lib_str)
                            _SHERPA_DLL_DIRS_REGISTERED.add(lib_norm)
                        except OSError:
                            pass


def _is_noncommercial_allowed() -> bool:
    return os.environ.get("KARASTUDIO_ALLOW_NONCOMMERCIAL", "").strip().lower() in ("1", "true", "yes")


def is_sherpa_available() -> bool:
    """Return True if `sherpa_onnx` with `OfflineRecognizer` can be imported and non-commercial guard allows it."""
    if not _is_noncommercial_allowed():
        return False
    _bootstrap_sherpa_runtime()
    try:
        import sherpa_onnx  # type: ignore

        return hasattr(sherpa_onnx, "OfflineRecognizer")
    except Exception:
        return False


def _require_sherpa_onnx() -> Any:
    _bootstrap_sherpa_runtime()
    try:
        import sherpa_onnx  # type: ignore

        if not hasattr(sherpa_onnx, "OfflineRecognizer"):
            raise ImportError("sherpa_onnx.OfflineRecognizer is unavailable")
        return sherpa_onnx
    except Exception as exc:
        expected_dir = SHARED_MODELS_ROOT / "sherpa_site_packages"
        raise RuntimeError(
            f"sherpa_onnx is not installed in Python runtime ({expected_dir}). "
            f"Unpack a Python 3.11 Windows wheel of `sherpa-onnx` into `{expected_dir}` "
            f"or switch ASR engine back to Faster-Whisper. Underlying error: {exc}"
        ) from exc


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _verify_existing_model_dir(target_dir: Path, verify_hash: bool = True) -> Optional[Dict[str, Path]]:
    if not target_dir.is_dir():
        return None
    for fname, (expected_size, expected_sha) in ZIPFORMER_VI_FILES.items():
        fp = target_dir / fname
        if not fp.is_file():
            return None
        try:
            if fp.stat().st_size != expected_size:
                return None
            if verify_hash and _sha256_file(fp) != expected_sha:
                return None
        except OSError:
            return None
    return {
        "dir": target_dir,
        "encoder": target_dir / "encoder.int8.onnx",
        "decoder": target_dir / "decoder.onnx",
        "joiner": target_dir / "joiner.int8.onnx",
        "tokens": target_dir / "tokens.txt",
    }


def ensure_zipformer_vi_model(
    asr_dir: Optional[Union[Path, str]] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Path]:
    """
    Ensure `sherpa-onnx-zipformer-vi-30M-int8-2026-02-09` model files exist and match exact
    byte lengths + SHA-256 digests under `asr_dir` (defaulting to `userData/asr/`).
    Downloads and verifies the `.tar.bz2` release archive on demand if missing.
    """
    target_dir = Path(asr_dir).resolve() if asr_dir is not None else (get_user_data_dir() / "asr")
    nested_dir = target_dir / "sherpa-onnx-zipformer-vi-30M-int8-2026-02-09"

    existing = _verify_existing_model_dir(target_dir, verify_hash=True)
    if existing is not None:
        return existing
    existing_nested = _verify_existing_model_dir(nested_dir, verify_hash=True)
    if existing_nested is not None:
        return existing_nested

    def _report(pct: int, msg: str) -> None:
        if progress_cb is not None:
            progress_cb(pct, msg)
        else:
            emit_progress(pct, msg)

    target_dir.mkdir(parents=True, exist_ok=True)
    tmp_archive = target_dir / f"{ZIPFORMER_VI_ARCHIVE_NAME}.{os.getpid()}.part"

    _report(2, "Downloading sherpa-onnx Zipformer-vi-30M int8 model...")
    try:
        req = urllib.request.Request(
            ZIPFORMER_VI_URL,
            headers={"User-Agent": "KaraStudioAI/1.0 (sherpa-onnx-downloader)"},
        )
        with urllib.request.urlopen(req, timeout=60) as resp:
            status = getattr(resp, "status", 200)
            if status and int(status) >= 400:
                raise RuntimeError(f"Model download failed with HTTP {status}")
            total_hdr = resp.headers.get("Content-Length")
            total_bytes = int(total_hdr) if total_hdr and total_hdr.isdigit() else ZIPFORMER_VI_ARCHIVE_SIZE
            downloaded = 0
            last_pct = -1
            with open(tmp_archive, "wb") as out_f:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    out_f.write(chunk)
                    downloaded += len(chunk)
                    pct = min(22, 2 + int((downloaded / max(1, total_bytes)) * 20))
                    if pct != last_pct:
                        last_pct = pct
                        _report(pct, f"Downloading Zipformer-vi-30M ({downloaded // 1048576} MB)...")

        _report(24, "Verifying SHA-256 & extracting Zipformer-vi-30M...")
        extracted: Dict[str, bytes] = {}
        wanted = set(ZIPFORMER_VI_FILES.keys())
        with tarfile.open(tmp_archive, mode="r:bz2") as tf:
            for member in tf.getmembers():
                if not member.isfile():
                    continue
                base = Path(member.name).name
                if base not in wanted:
                    continue
                fobj = tf.extractfile(member)
                if fobj is None:
                    continue
                extracted[base] = fobj.read()

        for fname, (expected_size, expected_sha) in ZIPFORMER_VI_FILES.items():
            blob = extracted.get(fname)
            if blob is None:
                raise RuntimeError(f"Archive missing expected file: {fname}")
            if len(blob) != expected_size:
                raise RuntimeError(
                    f"Size mismatch for {fname}: got {len(blob)} bytes, expected {expected_size}"
                )
            actual_sha = _sha256_bytes(blob)
            if actual_sha != expected_sha:
                raise RuntimeError(
                    f"SHA-256 verification failed for {fname}: got {actual_sha}, expected {expected_sha}"
                )
            part_file = target_dir / f"{fname}.{os.getpid()}.part"
            dst_file = target_dir / fname
            try:
                part_file.write_bytes(blob)
                os.replace(part_file, dst_file)
            finally:
                if part_file.exists():
                    try:
                        part_file.unlink()
                    except OSError:
                        pass
    finally:
        if tmp_archive.exists():
            try:
                tmp_archive.unlink()
            except OSError:
                pass

    verified = _verify_existing_model_dir(target_dir, verify_hash=False)
    if verified is None:
        raise RuntimeError(f"Failed to verify extracted Zipformer-vi-30M model in {target_dir}")
    _report(28, "Zipformer-vi-30M int8 model ready.")
    return verified


# ---------------------------------------------------------------------------
# Energy-Windowed Segmentation (Max 22s + 0.3s Pad) & Line Assembly
# ---------------------------------------------------------------------------

def _compute_100fps_db_loudness(audio_16k: np.ndarray) -> Tuple[np.ndarray, float]:
    """Compute 30ms window / 10ms hop (100 fps) dB loudness and 97th-percentile top."""
    y = np.asarray(audio_16k, dtype=np.float32)
    n_samples = len(y)
    if n_samples == 0:
        return np.zeros(0, dtype=np.float32), -100.0
    n_frames = max(1, 1 + max(0, n_samples - WIN_30MS) // HOP_10MS)
    if n_samples < WIN_30MS:
        y = np.pad(y, (0, WIN_30MS - n_samples))
    sq = y.astype(np.float64) ** 2
    csum = np.concatenate(([0.0], np.cumsum(sq)))
    starts = np.arange(n_frames) * HOP_10MS
    ends = np.minimum(len(y), starts + WIN_30MS)
    counts = np.maximum(1, ends - starts)
    mean_sq = (csum[ends] - csum[starts]) / counts
    L = (10.0 * np.log10(mean_sq + 1e-10)).astype(np.float32)
    top = float(np.percentile(L, 97)) if len(L) > 0 else -100.0
    return L, top


def _detect_energy_regions(
    L: np.ndarray,
    top: float,
    thresh_db: float = 32.0,
    gap_sec: float = 0.3,
    min_dur_sec: float = 0.12,
) -> List[Tuple[float, float]]:
    """Detect vocal-active intervals >= `top - thresh_db` (port of aknew.js `regions`)."""
    n = len(L)
    if n == 0:
        return []
    cutoff = top - thresh_db
    gap_frames = int(round(gap_sec * 100.0))
    regions: List[Tuple[float, float]] = []
    start = -1
    last_active = -1
    for i in range(n):
        if L[i] >= cutoff:
            if start < 0:
                start = i
            last_active = i
        elif start >= 0 and (i - last_active) > gap_frames:
            if (last_active - start + 1) / 100.0 >= min_dur_sec:
                regions.append((start / 100.0, (last_active + 1) / 100.0))
            start = -1
    if start >= 0 and (last_active - start + 1) / 100.0 >= min_dur_sec:
        regions.append((start / 100.0, (last_active + 1) / 100.0))
    return regions


def _build_asr_windows(
    L: np.ndarray,
    regions: List[Tuple[float, float]],
    merge_gap_sec: float = 1.2,
    pad_sec: float = 0.3,
    max_win_sec: float = 22.0,
) -> List[Tuple[float, float, float, float]]:
    """
    Merge nearby regions, recursively split spans > 22s at lowest 200ms energy dip inside [30%, 70%],
    and pad outer edges by 0.3s (port of aknew.js `windows`).
    Returns `(win_start, win_end, core_start, core_end)`.
    """
    total_sec = len(L) / 100.0
    if total_sec <= 0.0:
        return []

    merged: List[List[float]] = []
    for st, et in regions:
        if merged and (st - merged[-1][1]) <= merge_gap_sec:
            merged[-1][1] = et
        else:
            merged.append([st, et])

    if not merged:
        merged = [[0.0, total_sec]]

    raw_chunks: List[Tuple[float, float, bool, bool]] = []

    def _split_recursive(a: float, b: float, out_list: List[Tuple[float, float]]) -> None:
        if (b - a) <= max_win_sec:
            out_list.append((a, b))
            return
        i_lo = max(0, int((a + (b - a) * 0.3) * 100.0))
        i_hi = min(max(0, len(L) - 1), int((a + (b - a) * 0.7) * 100.0))
        if i_hi <= i_lo:
            mid = 0.5 * (a + b)
            _split_recursive(a, mid, out_list)
            _split_recursive(mid, b, out_list)
            return
        best_idx = i_lo + 10
        best_sum = float("inf")
        n_l = len(L)
        for idx in range(i_lo, i_hi):
            seg_end = min(n_l, idx + 20)
            s_val = float(np.sum(L[idx:seg_end])) + (20 - (seg_end - idx)) * (-100.0)
            if s_val < best_sum:
                best_sum = s_val
                best_idx = idx + 10
        split_t = best_idx / 100.0
        if split_t <= a + 0.5 or split_t >= b - 0.5:
            split_t = 0.5 * (a + b)
        _split_recursive(a, split_t, out_list)
        _split_recursive(split_t, b, out_list)

    for st, et in merged:
        sub: List[Tuple[float, float]] = []
        _split_recursive(st, et, sub)
        for k, (ca, cb) in enumerate(sub):
            raw_chunks.append((ca, cb, k == 0, k == len(sub) - 1))

    windows: List[Tuple[float, float, float, float]] = []
    for ca, cb, is_first, is_last in raw_chunks:
        ws = max(0.0, ca - pad_sec) if is_first else ca
        we = min(total_sec, cb + pad_sec) if is_last else cb
        if we - ws >= 0.08:
            windows.append((ws, we, ca, cb))
    return windows


def _compute_vocal_rms_10ms(audio_16k: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """10ms vocal-band RMS envelope (matches `vocal_transcribe_align.py` sustain & lead snapping)."""
    y = np.asarray(audio_16k, dtype=np.float32)
    try:
        from scipy.signal import butter, sosfiltfilt

        nyq = 0.5 * SR
        sos = butter(4, [220.0 / nyq, 3800.0 / nyq], btype="bandpass", output="sos")
        filtered = sosfiltfilt(sos, y).astype(np.float32)
    except Exception:
        filtered = y

    frame_len = max(HOP_10MS * 2, int(SR * 0.025))
    n_frames = max(1, 1 + max(0, len(filtered) - frame_len) // HOP_10MS)
    if len(filtered) < frame_len:
        filtered = np.pad(filtered, (0, frame_len - len(filtered)))
    sq = filtered.astype(np.float64) ** 2
    csum = np.concatenate(([0.0], np.cumsum(sq)))
    starts = np.arange(n_frames) * HOP_10MS
    ends = np.minimum(len(filtered), starts + frame_len)
    rms = np.sqrt(np.maximum(0.0, (csum[ends] - csum[starts]) / np.maximum(1, ends - starts)) + 1e-12).astype(
        np.float32
    )
    kernel = np.ones(5, dtype=np.float32) / 5.0
    rms = np.convolve(rms, kernel, mode="same").astype(np.float32)
    times = (np.arange(n_frames, dtype=np.float32) * HOP_10MS) / float(SR)
    return rms, times


def _clean_word_text(raw: str) -> str:
    txt = unicodedata.normalize("NFC", str(raw or "")).strip()
    txt = re.sub(r"\s+", " ", txt)
    return txt


def _decode_window_words(
    recognizer: Any,
    audio_16k: np.ndarray,
    win_start: float,
    win_end: float,
) -> List[Dict[str, Any]]:
    s_idx = max(0, int(round(win_start * SR)))
    e_idx = min(len(audio_16k), int(round(win_end * SR)))
    if e_idx - s_idx < int(0.05 * SR):
        return []

    samples = np.ascontiguousarray(audio_16k[s_idx:e_idx], dtype=np.float32)
    stream = recognizer.create_stream()
    stream.accept_waveform(SR, samples)
    recognizer.decode_stream(stream)
    res = stream.result

    tokens = list(getattr(res, "tokens", None) or [])
    timestamps = list(getattr(res, "timestamps", None) or [])

    grouped: List[List[Any]] = []
    current: Optional[List[Any]] = None
    for idx, tok in enumerate(tokens):
        tok_str = str(tok or "")
        if not tok_str:
            continue
        t_abs = win_start + (float(timestamps[idx]) if idx < len(timestamps) else 0.0)
        if tok_str.startswith(("▁", " ")) or current is None:
            if current is not None:
                grouped.append(current)
            current = [tok_str.lstrip("▁ "), t_abs]
        else:
            current[0] += tok_str
    if current is not None:
        grouped.append(current)

    words: List[Dict[str, Any]] = []
    cleaned_pairs: List[Tuple[str, float]] = []
    for raw_txt, ts in grouped:
        cleaned = _clean_word_text(raw_txt)
        if cleaned:
            cleaned_pairs.append((cleaned, ts))

    for i, (txt, st) in enumerate(cleaned_pairs):
        st_r = round(max(0.0, st), 3)
        if i + 1 < len(cleaned_pairs):
            nxt_st = round(max(st_r + 0.06, cleaned_pairs[i + 1][1]), 3)
            et_r = round(min(nxt_st, st_r + 0.65), 3)
        else:
            et_r = round(min(win_end, max(st_r + 0.08, st_r + 0.38)), 3)
        if et_r < st_r + 0.06:
            et_r = round(st_r + 0.06, 3)
        words.append(
            {
                "text": txt,
                "startTime": st_r,
                "endTime": et_r,
                "durationCs": max(6, int(round((et_r - st_r) * 100))),
            }
        )
    return words


def _join_phrase_tokens(phrase: List[Dict[str, Any]]) -> str:
    parts: List[str] = []
    for idx, w in enumerate(phrase):
        txt = str(w["text"]).strip()
        if not txt:
            continue
        if idx > 0 and _CJK_RE.search(parts[-1]) and _CJK_RE.search(txt):
            parts.append(txt)
        elif idx > 0:
            parts.append(" " + txt)
        else:
            parts.append(txt)
    return "".join(parts)


def _extend_word_sustain(
    w_st: float,
    w_et: float,
    hard_ceil: float,
    rms: np.ndarray,
    times: np.ndarray,
    vad_thresh: float,
    max_hold_sec: float = 2.4,
) -> float:
    if len(rms) == 0 or hard_ceil <= w_et + 0.08:
        return round(min(w_et, hard_ceil), 3)
    max_end = min(hard_ceil, w_st + max_hold_sec)
    idx = int(np.searchsorted(times, w_et))
    end_idx = int(np.searchsorted(times, max_end))
    cur_end = w_et
    silent_frames = 0
    for k in range(idx, min(len(rms), end_idx)):
        if rms[k] >= vad_thresh:
            cur_end = float(times[k])
            silent_frames = 0
        else:
            silent_frames += 1
            if silent_frames >= 6:
                break
    return round(min(hard_ceil, max(w_et, cur_end)), 3)


def _segment_words_into_lines(
    words: List[Dict[str, Any]],
    rms: np.ndarray,
    times: np.ndarray,
    vad_thresh: float,
) -> List[Dict[str, Any]]:
    if not words:
        return []

    phrases: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    for w in words:
        if cur:
            gap = w["startTime"] - cur[-1]["endTime"]
            dur = w["endTime"] - cur[0]["startTime"]
            if gap >= 0.85 or len(cur) >= 10 or dur >= 4.8:
                phrases.append(cur)
                cur = []
        cur.append(dict(w))
    if cur:
        phrases.append(cur)

    lines: List[Dict[str, Any]] = []
    for idx, phrase in enumerate(phrases):
        # Redistribute compressed bunched syllables (< 60ms spacing)
        i = 0
        while i < len(phrase):
            j = i
            while j + 1 < len(phrase) and (phrase[j + 1]["startTime"] - phrase[j]["startTime"]) < 0.06:
                j += 1
            if j > i:
                span_start = phrase[i]["startTime"]
                count = j - i + 1
                span_end = max(phrase[j]["endTime"], span_start + 0.16 * count)
                step = (span_end - span_start) / count
                for k in range(count):
                    w_st = span_start + k * step
                    w_et = max(w_st + 0.08, span_start + (k + 1) * step)
                    phrase[i + k]["startTime"] = round(w_st, 3)
                    phrase[i + k]["endTime"] = round(w_et, 3)
                    phrase[i + k]["durationCs"] = max(8, int(round((w_et - w_st) * 100)))
            i = j + 1

        next_start = (
            phrases[idx + 1][0]["startTime"] - 0.06
            if idx + 1 < len(phrases)
            else phrase[-1]["endTime"] + 2.5
        )
        last_w = phrase[-1]
        last_w["endTime"] = _extend_word_sustain(
            last_w["startTime"], last_w["endTime"], next_start, rms, times, vad_thresh
        )
        last_w["durationCs"] = max(8, int(round((last_w["endTime"] - last_w["startTime"]) * 100)))

        lines.append(
            {
                "lineIndex": idx + 1,
                "role": "Nam",
                "text": _join_phrase_tokens(phrase),
                "startTime": phrase[0]["startTime"],
                "endTime": phrase[-1]["endTime"],
                "syllables": phrase,
            }
        )
    return lines


def run_sherpa_transcribe(
    vocals_path: Union[Path, str],
    output_json: Optional[Union[Path, str]],
    model_dir: Optional[Union[Path, str]] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
    cpu_threads: int = 4,
) -> List[Dict[str, Any]]:
    """
    Transcribe isolated Vietnamese vocals on CPU using `sherpa-onnx` Zipformer-vi-30M int8.
    Outputs `[{ lineIndex, role, text, startTime, endTime, syllables }]` matching
    `vocal_transcribe_align.py` and writes JSON to `output_json` (if provided).
    """
    if not _is_noncommercial_allowed():
        raise RuntimeError(
            "sherpa-onnx-zipformer-vi-30M-int8 uses a CC BY-NC-ND 4.0 (non-commercial) license "
            "and is disabled by default for commercial Karamax builds. Use Faster-Whisper / [NT 30K] "
            "or set KARASTUDIO_ALLOW_NONCOMMERCIAL=1 for internal research only."
        )
    sherpa_onnx = _require_sherpa_onnx()

    vocals = Path(vocals_path).resolve()
    if not vocals.exists():
        raise FileNotFoundError(f"Vocals file not found: {vocals}")

    with progress_callback_scope(progress_cb):
        emit_progress(2, "Checking sherpa-onnx Zipformer-vi-30M model...")
        target_asr_dir = Path(model_dir).resolve() if model_dir is not None else (get_user_data_dir() / "asr")
        model_files = ensure_zipformer_vi_model(target_asr_dir, progress_cb=progress_cb)

        emit_progress(30, "Loading vocals audio & computing energy windows...")
        audio_16k = load_audio_mono_16k(vocals)
        L, top = _compute_100fps_db_loudness(audio_16k)
        regions = _detect_energy_regions(L, top, thresh_db=32.0, gap_sec=0.3, min_dur_sec=0.12)
        windows = _build_asr_windows(L, regions, merge_gap_sec=1.2, pad_sec=0.3, max_win_sec=22.0)

        emit_progress(35, "Initializing Zipformer-vi-30M int8 CPU recognizer...")
        recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            tokens=str(model_files["tokens"]),
            encoder=str(model_files["encoder"]),
            decoder=str(model_files["decoder"]),
            joiner=str(model_files["joiner"]),
            num_threads=max(1, int(cpu_threads)),
            sample_rate=SR,
            feature_dim=80,
            decoding_method="modified_beam_search",
            max_active_paths=4,
            provider="cpu",
        )

        all_words: List[Dict[str, Any]] = []
        total_wins = max(1, len(windows))
        for idx, (ws, we, _cs, _ce) in enumerate(windows):
            pct = 38 + int(((idx + 1) / total_wins) * 52)
            emit_progress(pct, f"Sherpa ASR window {idx + 1}/{total_wins}...")
            win_words = _decode_window_words(recognizer, audio_16k, ws, we)
            for w in win_words:
                if all_words:
                    if w["startTime"] < all_words[-1]["startTime"] + 0.05:
                        continue
                    if all_words[-1]["endTime"] > w["startTime"]:
                        all_words[-1]["endTime"] = w["startTime"]
                        all_words[-1]["durationCs"] = max(
                            6, int(round((all_words[-1]["endTime"] - all_words[-1]["startTime"]) * 100))
                        )
                all_words.append(w)

        emit_progress(93, "Segmenting words into karaoke lines...")
        rms, times = _compute_vocal_rms_10ms(audio_16k)
        peak = float(np.percentile(rms, 98)) if len(rms) > 0 else 0.0
        vad_thresh = max(peak * 0.10, float(np.median(rms)) * 1.5) if len(rms) > 0 else 1e-3
        lines = _segment_words_into_lines(all_words, rms, times, vad_thresh)

        if output_json is not None:
            out_path = Path(output_json).resolve()
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(lines, ensure_ascii=False, indent=2), encoding="utf-8")

        emit_progress(100, f"Sherpa-ONNX aligned {len(lines)} lyric lines!")
        return lines


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="KaraStudio AI — Lightweight CPU Vietnamese ASR (sherpa-onnx Zipformer-vi-30M int8)"
    )
    parser.add_argument("--vocals", default=None, help="Path to isolated vocals.wav")
    parser.add_argument("--output-json", default=None, help="Path to output aligned JSON")
    parser.add_argument(
        "--model-dir",
        default=None,
        help="Optional directory for Zipformer-vi-30M files (defaults to userData/asr)",
    )
    parser.add_argument("--cpu-threads", type=int, default=4, help="CPU threads for sherpa-onnx")
    parser.add_argument(
        "--check-available",
        action="store_true",
        help="Print JSON availability status of sherpa_onnx and exit",
    )
    return parser


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    if args.check_available:
        available = is_sherpa_available()
        print(
            json.dumps(
                {
                    "status": "success",
                    "available": available,
                    "expectedSitePackages": str(SHARED_MODELS_ROOT / "sherpa_site_packages"),
                    "defaultModelDir": str(get_user_data_dir() / "asr"),
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
        return 0

    if not args.vocals or not args.output_json:
        print(
            json.dumps(
                {"status": "error", "error": "--vocals and --output-json are required"},
                ensure_ascii=False,
            ),
            flush=True,
        )
        return 1

    try:
        lines = run_sherpa_transcribe(
            vocals_path=Path(args.vocals).resolve(),
            output_json=Path(args.output_json).resolve(),
            model_dir=Path(args.model_dir).resolve() if args.model_dir else None,
            progress_cb=None,
            cpu_threads=max(1, int(args.cpu_threads)),
        )
        print(
            json.dumps(
                {
                    "status": "success",
                    "output": str(Path(args.output_json).resolve()),
                    "model": "sherpa-zipformer-vi-30m",
                    "lineCount": len(lines),
                },
                ensure_ascii=False,
            ),
            flush=True,
        )
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
