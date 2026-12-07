#!/usr/bin/env python3
"""
KaraStudio AI — Faster-Whisper Vocal Transcriber & Acoustic Word Aligner.
Performs 10ms vocal-band (220Hz-3800Hz) hysteresis VAD, lyric-guided Faster-Whisper
word-level transcription, bunched syllable redistribution, and vocal sustain extension.
"""

import argparse
import gc
import json
import os
import re
import sys
import types
import unicodedata
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from ctc_common import (  # noqa: E402
    SHARED_MODELS_ROOT,
    bootstrap_runtime_paths,
    classify_vi_coda,
    emit_progress,
    estimate_teacher_syllable_weight,
    get_custom_trained_models_cfg,
    load_audio_mono_16k,
    load_teacher_priors,
    progress_callback_scope,
    set_progress_callback,
    set_progress_emitter,
)

bootstrap_runtime_paths()

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import numpy as np  # noqa: E402


CJK_RE = re.compile(r"[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]")


def compute_vocal_band_rms(y: np.ndarray, sr: int, hop_length: int) -> Tuple[np.ndarray, np.ndarray]:
    """Zero-phase band-pass filter to singing voice range (220Hz-3800Hz) and compute 10ms RMS envelope."""
    from scipy.signal import butter, sosfiltfilt

    nyq = 0.5 * sr
    low = max(0.005, min(0.95, 220.0 / nyq))
    high = max(low + 0.01, min(0.98, 3800.0 / nyq))
    sos = butter(4, [low, high], btype="bandpass", output="sos")
    filtered = np.ascontiguousarray(sosfiltfilt(sos, y.astype(np.float32)), dtype=np.float32)

    frame_len = max(hop_length * 2, int(sr * 0.025))
    n_frames = max(1, 1 + (len(filtered) - frame_len) // hop_length)
    if len(filtered) >= frame_len and n_frames > 0:
        stride = filtered.strides[0]
        frames = np.lib.stride_tricks.as_strided(
            filtered, shape=(n_frames, frame_len), strides=(stride * hop_length, stride)
        )
        rms = np.sqrt(np.mean(frames * frames, axis=1) + 1e-12).astype(np.float32)
    else:
        rms = np.array([float(np.sqrt(np.mean(filtered * filtered) + 1e-12))], dtype=np.float32)

    # Smooth over ~50ms
    kernel = np.ones(5, dtype=np.float32) / 5.0
    rms = np.convolve(rms, kernel, mode="same")
    times = (np.arange(n_frames, dtype=np.float32) * hop_length) / float(sr)
    return rms, times


def split_long_region_at_energy_dips(
    st: float,
    et: float,
    rms: np.ndarray,
    times: np.ndarray,
    max_chunk_sec: float = 16.0,
    min_chunk_sec: float = 6.5,
) -> List[Tuple[float, float]]:
    """Split singing regions > 16s at local vocal breath/pause energy minima (VAD Vocal Phrases)."""
    if (et - st) <= max_chunk_sec or len(rms) == 0:
        return [(st, et)]

    chunks: List[Tuple[float, float]] = []
    cur_start = st
    while (et - cur_start) > max_chunk_sec:
        # Search for quietest breath/pause dip between [cur_start + 6.5s, cur_start + max_chunk_sec]
        win_lo = cur_start + max(min_chunk_sec, max_chunk_sec * 0.45)
        win_hi = min(et - 2.0, cur_start + max_chunk_sec)
        if win_hi <= win_lo:
            break
        i_lo = int(np.searchsorted(times, win_lo))
        i_hi = int(np.searchsorted(times, win_hi))
        if i_hi > i_lo:
            sub = rms[i_lo:i_hi]
            # 120ms smoothing prefers genuine inter-phrase breaths over single consonant dips
            k_len = min(len(sub), 12)
            if k_len >= 3:
                sm = np.convolve(sub, np.ones(k_len, dtype=np.float32) / float(k_len), mode="same")
                rel_min = int(np.argmin(sm))
            else:
                rel_min = int(np.argmin(sub))
            split_t = float(times[i_lo + rel_min])
        else:
            split_t = cur_start + max_chunk_sec
        chunks.append((cur_start, min(et, split_t + 0.14)))
        cur_start = max(cur_start + 1.0, split_t - 0.10)

    if et - cur_start >= 0.4:
        chunks.append((cur_start, et))
    return chunks


def detect_singing_regions(
    rms: np.ndarray,
    times: np.ndarray,
    min_region_sec: float = 0.6,
    merge_gap_sec: float = 1.25,
    max_chunk_sec: float = 16.0,
) -> List[Tuple[float, float]]:
    """Hysteresis Voice Activity Detection isolating vocal regions and splitting long sections <= 24s."""
    if len(rms) == 0:
        return []

    peak = float(np.percentile(rms, 98))
    if peak < 1e-4:
        return []

    # Use low-percentile noise floor (p15 on long songs, 0 on short <12s clips that may be 100% singing)
    # instead of median(rms)*2.2, which mistakenly treated soft verses in dense vocal songs as silence!
    total_dur_probe = float(times[-1]) if len(times) > 0 else 0.0
    noise_floor = float(np.percentile(rms, 15)) if total_dur_probe >= 12.0 else 0.0
    high_thresh = min(peak * 0.22, max(peak * 0.11, noise_floor * 2.2))
    low_thresh = high_thresh * 0.55

    active = np.zeros(len(rms), dtype=bool)
    in_voice = False
    for i, val in enumerate(rms):
        if not in_voice and val >= high_thresh:
            in_voice = True
        elif in_voice and val < low_thresh:
            in_voice = False
        active[i] = in_voice

    raw_regions: List[Tuple[float, float]] = []
    start_idx: Optional[int] = None
    for i, flag in enumerate(active):
        if flag and start_idx is None:
            start_idx = i
        elif not flag and start_idx is not None:
            raw_regions.append((float(times[start_idx]), float(times[i])))
            start_idx = None
    if start_idx is not None:
        raw_regions.append((float(times[start_idx]), float(times[-1])))

    if not raw_regions:
        raw_regions = [(0.0, float(times[-1]))]

    # Merge nearby segments and pad edges slightly
    total_dur = float(times[-1])
    merged: List[Tuple[float, float]] = []
    for st, et in raw_regions:
        if not merged or st - merged[-1][1] > merge_gap_sec:
            merged.append((max(0.0, st - 0.25), min(total_dur, et + 0.35)))
        else:
            merged[-1] = (merged[-1][0], min(total_dur, et + 0.35))

    final_regions: List[Tuple[float, float]] = []
    for st, et in merged:
        if (et - st) < min_region_sec:
            continue
        final_regions.extend(split_long_region_at_energy_dips(st, et, rms, times, max_chunk_sec=max_chunk_sec))

    # Drop tiny isolated instrumental/ad-lib blips (<= 2.6s) sitting inside long (>= 8s) silent gaps
    # or isolated trailing outro tags (<= 2.6s) sitting >= 10s after the final singing region.
    if len(final_regions) >= 2:
        cleaned_regions: List[Tuple[float, float]] = []
        for idx, (st, et) in enumerate(final_regions):
            dur = et - st
            prev_gap = st - final_regions[idx - 1][1] if idx > 0 else 0.0
            next_gap = final_regions[idx + 1][0] - et if idx + 1 < len(final_regions) else 0.0
            is_mid_blip = idx > 0 and idx < len(final_regions) - 1 and dur <= 2.6 and prev_gap >= 8.0 and next_gap >= 8.0
            is_outro_tag = idx == len(final_regions) - 1 and dur <= 2.6 and prev_gap >= 10.0
            if is_mid_blip or is_outro_tag:
                continue
            cleaned_regions.append((st, et))
        return cleaned_regions

    return final_regions


def parse_lyrics_hint(lyrics_json_path: Optional[str]) -> Tuple[List[Dict[str, Any]], List[str]]:
    if not lyrics_json_path or not os.path.exists(lyrics_json_path):
        return [], []
    try:
        data = json.loads(Path(lyrics_json_path).read_text(encoding="utf-8"))
    except Exception:
        return [], []

    synced: List[Dict[str, Any]] = []
    plain: List[str] = []
    for raw in str(data.get("syncedLyrics") or "").splitlines():
        m = re.match(r"^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$", raw.strip())
        if m:
            sec = int(m.group(1)) * 60 + float(m.group(2))
            txt = re.sub(r"\s*\([^)]*\)\s*", " ", m.group(3)).strip()
            if txt:
                synced.append({"timeSec": sec, "text": txt})
    for raw in str(data.get("plainLyrics") or "").splitlines():
        txt = raw.strip()
        if txt:
            plain.append(txt)
    return synced, plain


def build_window_lyric_prompt(
    _win_start: float,
    _win_end: float,
    _synced: List[Dict[str, Any]],
    _plain: List[str],
    default_prompt: str,
) -> str:
    """Use a neutral song-title prompt only; never inject time-windowed LRCLIB lines that can cause hallucinations on covers/interludes."""
    return (default_prompt or "Official song lyrics, clear singing words:")[:160]


def redistribute_bunched_syllables(
    phrase: List[Dict[str, Any]],
    rms: np.ndarray,
    sr: int,
    hop_length: int,
) -> List[Dict[str, Any]]:
    """Spread compressed/zero-duration Whisper word timestamps using Teacher-distilled syllable weights & vocal energy."""
    if len(phrase) <= 1:
        return phrase

    priors = load_teacher_priors()
    out = [dict(w) for w in phrase]
    i = 0
    while i < len(out):
        j = i
        while j + 1 < len(out) and (out[j + 1]["startTime"] - out[j]["startTime"]) < 0.06:
            j += 1
        if j > i:
            span_start = out[i]["startTime"]
            span_end = max(out[j]["endTime"], span_start + 0.16 * (j - i + 1))
            count = j - i + 1
            weights = [
                estimate_teacher_syllable_weight(str(out[i + k].get("text") or ""), priors)
                for k in range(count)
            ]
            total_w = sum(weights) or float(count)
            span_dur = max(0.08 * count, span_end - span_start)
            cur_t = span_start
            for k in range(count):
                w_dur = max(0.075, span_dur * (weights[k] / total_w))
                w_st = cur_t
                w_et = span_end if k == count - 1 else min(span_end, cur_t + w_dur)
                w_et = max(w_st + 0.075, w_et)
                cur_t = w_et
                out[i + k]["startTime"] = round(w_st, 3)
                out[i + k]["endTime"] = round(w_et, 3)
                out[i + k]["durationCs"] = max(8, int(round((w_et - w_st) * 100)))
        i = j + 1
    return out


def _max_whisper_word_cap_sec(word_text: str) -> float:
    """Allow open/nasal Vietnamese vowels to hold long folk melismas while keeping checked stops crisp."""
    return 5.8 if classify_vi_coda(word_text) in ("open", "nasal") else 2.2


def extend_word_along_vocal_sustain(
    w_st: float,
    w_et: float,
    hard_ceil: float,
    rms: np.ndarray,
    times: np.ndarray,
    vad_thresh: float,
    max_hold_sec: float = 2.4,
    min_silent_frames: int = 6,
) -> float:
    """Extend a held final note along active vocal energy without crossing hard_ceil."""
    if len(rms) == 0 or hard_ceil <= w_et + 0.08:
        return min(w_et, hard_ceil)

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
            if silent_frames >= min_silent_frames:
                break
    return round(min(hard_ceil, max(w_et, cur_end)), 3)


def join_phrase_tokens(phrase: List[Dict[str, Any]]) -> str:
    parts: List[str] = []
    for idx, w in enumerate(phrase):
        txt = w["text"].strip()
        if not txt:
            continue
        if idx > 0 and CJK_RE.search(parts[-1]) and CJK_RE.search(txt):
            parts.append(txt)
        elif idx > 0:
            parts.append(" " + txt)
        else:
            parts.append(txt)
    return "".join(parts)


def find_cached_whisper_snapshot(model_name: str) -> str:
    repo_candidates = {
        "small": ["models--Systran--faster-whisper-small"],
        "base": ["models--Systran--faster-whisper-base"],
        "tiny": ["models--Systran--faster-whisper-tiny"],
        "medium": ["models--Systran--faster-whisper-medium"],
        "large-v3-turbo": [
            "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo",
            "models--deepdml--faster-whisper-large-v3-turbo-ct2",
        ],
        "large-v3": ["models--Systran--faster-whisper-large-v3"],
    }.get(model_name, [f"models--Systran--faster-whisper-{model_name}"])

    search_roots = [
        SHARED_MODELS_ROOT / "hf_cache" / "hub",
        SHARED_MODELS_ROOT / "whisper",
        Path.home() / ".cache" / "huggingface" / "hub",
    ]
    for root in search_roots:
        for repo in repo_candidates:
            snaps = root / repo / "snapshots"
            if snaps.is_dir():
                for child in snaps.iterdir():
                    if (child / "model.bin").exists():
                        return str(child)
    return model_name


def segment_words_into_lines(
    words: List[Dict[str, Any]],
    rms: np.ndarray,
    times: np.ndarray,
    sr: int,
    hop_length: int,
    vad_thresh: float,
) -> List[Dict[str, Any]]:
    if not words:
        return []

    priors = load_teacher_priors()
    learned_gap = float(priors.get("phraseGapSec", 0.85)) if isinstance(priors, dict) else 0.85
    phrase_gap_sec = max(0.55, min(1.08, learned_gap))
    phrases: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []

    for w in words:
        if cur:
            gap = w["startTime"] - cur[-1]["endTime"]
            dur = w["endTime"] - cur[0]["startTime"]
            max_line_dur = 6.8 if len(cur) <= 5 else 4.8
            if gap >= phrase_gap_sec or len(cur) >= 10 or dur >= max_line_dur:
                phrases.append(cur)
                cur = []
        cur.append(w)
    if cur:
        phrases.append(cur)

    lines: List[Dict[str, Any]] = []
    for idx, phrase in enumerate(phrases):
        phrase = redistribute_bunched_syllables(phrase, rms, sr, hop_length)

        # Snap leading word start forward if Whisper placed it in pre-vocal silence/breath
        if len(rms) > 0 and phrase:
            first_w = phrase[0]
            f_start = int(np.searchsorted(times, first_w["startTime"]))
            f_end = int(np.searchsorted(times, min(first_w["endTime"], first_w["startTime"] + 0.6)))
            if f_start < len(rms) and rms[f_start] < vad_thresh:
                for k in range(f_start, min(len(rms), f_end)):
                    if rms[k] >= vad_thresh:
                        snapped = round(float(times[k]), 3)
                        if snapped < first_w["endTime"] - 0.06:
                            first_w["startTime"] = snapped
                            first_w["durationCs"] = max(6, int(round((first_w["endTime"] - snapped) * 100)))
                        break

        last_w = phrase[-1]
        last_is_open = classify_vi_coda(str(last_w.get("text") or "")) in ("open", "nasal")
        is_finale_phrase = idx + 1 >= len(phrases)
        next_start = (
            phrases[idx + 1][0]["startTime"] - 0.06
            if not is_finale_phrase
            else last_w["endTime"] + (6.2 if last_is_open else 2.2)
        )
        avail_tail = next_start - last_w["startTime"]
        if last_is_open:
            max_hold = 6.2 if (is_finale_phrase or avail_tail >= 4.2) else 3.8
            min_sil_f = 10  # 100ms tolerance for folk vibrato dips
        else:
            max_hold = 1.8
            min_sil_f = 6
        last_w["endTime"] = extend_word_along_vocal_sustain(
            last_w["startTime"],
            last_w["endTime"],
            next_start,
            rms,
            times,
            vad_thresh,
            max_hold_sec=max_hold,
            min_silent_frames=min_sil_f,
        )
        last_w["durationCs"] = max(8, int(round((last_w["endTime"] - last_w["startTime"]) * 100)))

        lines.append(
            {
                "lineIndex": idx + 1,
                "role": "Nam",
                "text": join_phrase_tokens(phrase),
                "startTime": phrase[0]["startTime"],
                "endTime": phrase[-1]["endTime"],
                "syllables": phrase,
            }
        )
    return lines


HALLUCINATION_RE = re.compile(
    r"(?:subscribe|ghiền\s*mì\s*gõ|đăng\s*ký\s*kênh|bỏ\s*lỡ\s*những\s*video|video\s*hấp\s*dẫn|"
    r"hẹn\s*gặp\s*lại|gặp\s*lại\s*các|video\s*tiếp\s*theo|"
    r"tạm\s*biệt\s*(?:tất\s*cả\s*)?(?:mọi\s*người|các\s*bạn)|"
    r"cảm\s*ơn\s*(?:các\s*bạn|quý\s*vị)\s*đã\s*(?:theo\s*dõi|xem)|thank\s*you\s*for\s*watching|"
    r"subtitles\s*by|amara\.org|la\s*la\s*la\s*la\s*la)",
    re.IGNORECASE,
)


VI_DIACRITIC_RE = re.compile(
    r"[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]",
    re.IGNORECASE,
)

# Non-Vietnamese Latin Extended-B (U+0180..U+024F excl. Vietnamese Ơ/ơ U+01A0..U+01A1, Ư/ư U+01AF..U+01B0)
# plus IPA Extensions (U+0250..U+02AF) and Phonetic Extensions (U+1D00..U+1DBF).
NON_VI_LATIN_EXT_B_IPA_RE = re.compile(
    r"[\u0180-\u019F\u01A2-\u01AE\u01B1-\u02AF\u1D00-\u1DBF]"
)
ELONGATED_CHAR_LOOP_RE = re.compile(r"([^\W\d_])\1{4,}", flags=re.IGNORECASE | re.UNICODE)

VOCALIZATION_FILLER_EXACT = {
    "a", "à", "á", "ả", "ã", "ạ", "ah", "aah", "ha", "há", "hà", "hả", "hạ", "aha", "haha",
    "ơ", "ờ", "ớ", "ở", "ỡ", "ợ", "ư", "ừ", "ứ", "ử", "ữ", "ự",
    "uh", "uhh", "uhm", "um", "hm", "hmm", "hừ", "hử", "hừm",
    "ô", "ồ", "ố", "ổ", "ỗ", "ộ", "oh", "ohh", "ooh", "hô", "hồ", "hố", "hò",
    "o", "ò", "ó", "u", "ù", "ú", "hu", "hù", "hú",
    "ê", "ề", "ế", "eh", "he", "hê", "i", "ì", "í", "hi",
    "ơi",
    "na", "nana", "nanana", "la", "lala", "lalala", "da", "dada",
    "ya", "yah", "yuh", "yeah", "yo", "woah", "whoa", "ou",
}


def infer_hint_language(text: str) -> Optional[str]:
    if not text:
        return None
    if VI_DIACRITIC_RE.search(text):
        return "vi"
    if re.search(r"[\uAC00-\uD7AF]", text):
        return "ko"
    if re.search(r"[\u3040-\u30FF]", text):
        return "ja"
    if re.search(r"[\u4E00-\u9FFF]", text):
        return "zh"
    return None


def _tokenize_alpha_lower(text: str) -> List[str]:
    nfc = unicodedata.normalize("NFC", text or "")
    return re.findall(r"[^\W\d_]+", nfc.lower(), flags=re.UNICODE)


def is_repetitive_loop_segment(seg_text: str) -> bool:
    """Detect Whisper decoder repetition loops (e.g. 'Hãy hãy hãy...', 'đẹp đẹp đẹp...')."""
    toks = _tokenize_alpha_lower(seg_text)
    if len(toks) < 4:
        return False
    max_consec = 1
    cur_consec = 1
    for i in range(1, len(toks)):
        if toks[i] == toks[i - 1]:
            cur_consec += 1
            if cur_consec > max_consec:
                max_consec = cur_consec
        else:
            cur_consec = 1
    uniq_ratio = len(set(toks)) / float(len(toks))
    if max_consec >= 4:
        return True
    if len(toks) >= 6 and uniq_ratio < 0.42:
        return True
    if max_consec >= 3 and len(toks) >= 5 and uniq_ratio < 0.50:
        return True
    return False


def strip_word_repetition_runs(words: List[Dict[str, Any]], min_run: int = 4) -> Tuple[List[Dict[str, Any]], bool]:
    """
    Strip runs of >= min_run consecutive identical words (Whisper stutter loops mixed into a valid
    segment) so valid neighbor words survive while the corrupted span opens up for Hole Scanner v2.
    """
    if len(words) < min_run:
        return words, False
    norms = [(_tokenize_alpha_lower(w.get("text", "")) or [""])[0] for w in words]
    keep = [True] * len(words)
    stripped_any = False
    i = 0
    while i < len(norms):
        j = i + 1
        while j < len(norms) and norms[j] and norms[j] == norms[i]:
            j += 1
        if norms[i] and (j - i) >= min_run:
            for k in range(i, j):
                keep[k] = False
            stripped_any = True
        i = j
    if not stripped_any:
        return words, False
    return [w for w, ok in zip(words, keep) if ok], True


def has_non_vi_latin_ext_b_or_ipa(text: str) -> bool:
    nfc = unicodedata.normalize("NFC", text or "")
    return bool(NON_VI_LATIN_EXT_B_IPA_RE.search(nfc))


def is_garbled_whisper_word(word_text: str) -> bool:
    nfc = unicodedata.normalize("NFC", (word_text or "").strip())
    if not nfc:
        return True
    if NON_VI_LATIN_EXT_B_IPA_RE.search(nfc):
        return True
    if ELONGATED_CHAR_LOOP_RE.search(nfc):
        return True
    return False


def sanitize_whisper_words(words: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], bool]:
    """Drop individual garbled Whisper tokens (non-Vi Latin Ext-B/IPA or 5+ repeated-char screams)."""
    kept: List[Dict[str, Any]] = []
    stripped_any = False
    for w in words:
        if is_garbled_whisper_word(str(w.get("text") or "")):
            stripped_any = True
            continue
        kept.append(w)
    return kept, stripped_any


def strip_singing_breath_fillers(
    words: List[Dict[str, Any]],
    language: Optional[str] = None,
    is_custom_singing: bool = False,
) -> Tuple[List[Dict[str, Any]], bool]:
    """
    Remove non-lyric singing breath/vocalization filler artifacts emitted during pauses/fades
    by fine-tuned singing Whisper models (e.g. 'A er hann', 'A er', 'er hann', 'hann', 'Bye bye bye')
    at word level BEFORE line grouping, without falsely tripping hallucination bisection.
    """
    if not words:
        return words, False
    n = len(words)
    norms = [_exact_lower_token(str(w.get("text") or "")) for w in words]
    drop = [False] * n
    is_non_en = (language or "").strip().lower() != "en"

    # 1. Exact non-Vietnamese Scribe breath tokens ('hann', 'er') and directly adjacent 'a' fillers
    for i, tok in enumerate(norms):
        if tok == "hann" or (tok == "er" and is_non_en):
            drop[i] = True

    # Expand to immediately adjacent unaccented 'a' / 'er' tokens attached to a dropped breath filler
    changed = True
    while changed:
        changed = False
        for i in range(n):
            if drop[i]:
                continue
            if norms[i] == "a":
                prev_dropped = i > 0 and drop[i - 1]
                next_dropped = (i + 1) < n and drop[i + 1]
                if prev_dropped or next_dropped:
                    drop[i] = True
                    changed = True

    # 2. Repeated 'bye bye' fade/silence hallucinations (>=2 on custom non-English singing, >=3 always)
    min_bye_run = 2 if (is_custom_singing and is_non_en) else 3
    i = 0
    while i < n:
        if norms[i] == "bye":
            j = i + 1
            while j < n and norms[j] == "bye":
                j += 1
            if (j - i) >= min_bye_run:
                for k in range(i, j):
                    drop[k] = True
                # Also drop an immediately trailing/leading bare 'a' attached to the bye-loop
                if j < n and norms[j] == "a":
                    drop[j] = True
                if i > 0 and norms[i - 1] == "a" and (i == 1 or drop[i - 2]):
                    drop[i - 1] = True
            i = j
        else:
            i += 1

    if not any(drop):
        return words, False
    return [w for w, d in zip(words, drop) if not d], True


def is_latin_ext_b_ipa_hallucination(seg_text: str) -> bool:
    """Detect segments corrupted by non-Vietnamese Latin Extended-B / IPA or elongated-vowel screams."""
    nfc = unicodedata.normalize("NFC", seg_text or "").strip()
    if not nfc:
        return False
    raw_toks = [t for t in re.split(r"\s+", nfc) if t]
    if not raw_toks:
        return False
    garbled_toks = sum(1 for t in raw_toks if is_garbled_whisper_word(t))
    if garbled_toks == 0:
        return False
    if garbled_toks >= 2 or (garbled_toks / len(raw_toks)) >= 0.30:
        return True
    if len(raw_toks) <= 3:
        return True
    return False


def _exact_lower_token(raw: str) -> str:
    s = unicodedata.normalize("NFC", (raw or "").strip().lstrip("-").lower())
    return re.sub(r"[^\w]", "", s, flags=re.UNICODE).replace("_", "")


def _has_timestamp_pileup(words: List[Dict[str, Any]]) -> bool:
    """Detect Whisper hotword-soup hallucinations where >=4 words pile onto nearly the same timestamp."""
    if len(words) < 4:
        return False
    starts = sorted(float(w.get("startTime", 0.0)) for w in words)
    for i in range(len(starts) - 3):
        if (starts[i + 3] - starts[i]) <= 0.22:
            return True
    return False


def is_vocalization_or_hyphen_gibberish(words: List[Dict[str, Any]]) -> bool:
    """Detect Tier 3A targeted-hole pure vocalizations (e.g. 'oh oh oh') or BPE hyphen-stutters ('-u -u')."""
    if not words:
        return True
    hyphen_count = 0
    filler_count = 0
    garbled_count = 0
    for w in words:
        trimmed = str(w.get("text") or "").strip()
        if re.match(r"^-\S", trimmed):
            hyphen_count += 1
        if is_garbled_whisper_word(trimmed):
            garbled_count += 1
            filler_count += 1
            continue
        ex = _exact_lower_token(trimmed)
        if not ex or ex in VOCALIZATION_FILLER_EXACT:
            filler_count += 1
    if garbled_count >= 1:
        return True
    if hyphen_count >= 2 or (hyphen_count >= 1 and len(words) <= 3):
        return True
    if (filler_count / float(len(words))) >= 0.60:
        return True
    return False


def is_hallucinated_segment(seg_text: str) -> bool:
    return (
        bool(HALLUCINATION_RE.search(seg_text or ""))
        or is_repetitive_loop_segment(seg_text)
        or is_latin_ext_b_ipa_hallucination(seg_text)
    )


def _fnv1a_hash32(text: str) -> int:
    h = 0x811C9DC5
    for ch in text:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def load_hotwords_text(hotwords_file: Optional[str], max_words: int = 380) -> Optional[str]:
    if not hotwords_file or not os.path.exists(hotwords_file):
        return None
    try:
        raw = Path(hotwords_file).read_text(encoding="utf-8").strip()
    except Exception:
        return None
    if not raw:
        return None
    seen = set()
    uniq_tokens: List[str] = []
    for tok in re.split(r"[\s,]+", raw):
        clean = tok.strip(".,!?;:\"'()[]{}…-–—")
        if not clean:
            continue
        key = clean.lower()
        if key in seen:
            continue
        seen.add(key)
        uniq_tokens.append(key)
        if len(uniq_tokens) >= max_words:
            break
    if not uniq_tokens:
        return None
    uniq_tokens.sort(key=_fnv1a_hash32)
    return " ".join(uniq_tokens)


class _SimpleWord:
    __slots__ = ("word", "start", "end")

    def __init__(self, word: str, start: float, end: float) -> None:
        self.word = word
        self.start = float(start)
        self.end = float(end)


class _SimpleSegment:
    __slots__ = ("text", "start", "end", "words")

    def __init__(self, text: str, start: float, end: float, words: List[_SimpleWord]) -> None:
        self.text = text
        self.start = float(start)
        self.end = float(end)
        self.words = words


class _SimpleInfo:
    __slots__ = ("language",)

    def __init__(self, language: str = "vi") -> None:
        self.language = language


PHOWHISPER_REPO_MAP: Dict[str, str] = {
    "phowhisper-medium": "vinai/PhoWhisper-medium",
    "phowhisper-large": "vinai/PhoWhisper-large",
}

QWEN3_ASR_REPO_MAP: Dict[str, str] = {
    "qwen3-asr-1.7b-lyrics-vi": "sunbv56/Qwen3-ASR-1.7B-Lyrics-Viet",
}


def is_phowhisper_model(model_name: str) -> bool:
    return (model_name or "").strip().lower() in PHOWHISPER_REPO_MAP


def is_qwen3_asr_model(model_name: str) -> bool:
    return (model_name or "").strip().lower() in QWEN3_ASR_REPO_MAP


def _distribute_words_across_energy(
    tokens: List[str],
    audio_chunk: np.ndarray,
    sr: int,
    seg_start: float,
    seg_end: float,
) -> List[_SimpleWord]:
    """Map decoded words across vocal-active intervals inside [seg_start, seg_end] using active-energy CDF."""
    if not tokens:
        return []
    dur = max(0.25, seg_end - seg_start)
    weights = [max(1.0, min(2.0, (len(t) / 3.0) ** 0.5)) for t in tokens]
    total_w = sum(weights) or float(len(tokens))

    # Distribute words proportionally across vocal-active frames (skipping interior instrumental pauses!)
    hop = max(80, int(sr * 0.01))
    try:
        rms, times = compute_vocal_band_rms(audio_chunk, sr, hop)
        if len(rms) > 8:
            p90 = float(np.percentile(rms, 90))
            thresh = max(1e-4, p90 * 0.16)
            active = np.where(rms >= thresh)[0]
            if len(active) >= max(4, len(tokens)):
                act_st = float(times[active[0]])
                act_et = float(times[active[-1]]) + 0.04
                if act_et - act_st >= max(0.25, len(tokens) * 0.08):
                    # Build active-only cumulative weight curve so silent breaks get 0 word mass
                    frame_w = np.where(rms >= thresh, np.clip(rms / max(p90, 1e-4), 0.35, 1.5), 0.0).astype(np.float64)
                    cdf = np.cumsum(frame_w)
                    total_mass = float(cdf[-1])
                    if total_mass > 1e-6:
                        out_e: List[_SimpleWord] = []
                        cum = 0.0
                        for tok, w in zip(tokens, weights):
                            target_lo = (cum / total_w) * total_mass
                            cum += w
                            target_hi = (cum / total_w) * total_mass
                            i0 = int(np.searchsorted(cdf, target_lo))
                            i1 = int(np.searchsorted(cdf, target_hi))
                            i0 = max(0, min(len(times) - 1, i0))
                            i1 = max(i0, min(len(times) - 1, i1))
                            w_st = max(seg_start, float(times[i0]))
                            w_et = min(seg_end, max(w_st + 0.06, float(times[i1]) + 0.02))
                            if out_e and w_st < out_e[-1].start + 0.05:
                                w_st = out_e[-1].start + 0.05
                                w_et = max(w_st + 0.06, w_et)
                            out_e.append(_SimpleWord(tok, round(w_st, 3), round(w_et, 3)))
                        if out_e:
                            return out_e
                seg_start = max(seg_start, act_st)
                seg_end = min(seg_end, max(seg_start + 0.25, act_et))
                dur = seg_end - seg_start
    except Exception:
        pass

    out: List[_SimpleWord] = []
    cur = seg_start
    for tok, w in zip(tokens, weights):
        wdur = max(0.06, dur * (w / total_w))
        et = min(seg_end, cur + wdur)
        out.append(_SimpleWord(tok, round(cur, 3), round(max(cur + 0.06, et), 3)))
        cur = et
    return out


def _can_keep_whisper_with_ctc(model: Any) -> bool:
    """Keep Faster-Whisper resident alongside Wav2Vec2-VN CTC on CPU workers or >=10GB VRAM GPUs."""
    if bool(getattr(model, "_karastudio_is_cpu_int8", False)):
        return True
    if os.environ.get("KARAMAX_KEEP_MODELS_WARM", "0").strip().lower() in ("1", "true", "yes"):
        return not isinstance(model, (PhoWhisperModelAdapter, Qwen3ASRModelAdapter))
    if isinstance(model, (PhoWhisperModelAdapter, Qwen3ASRModelAdapter)):
        return False
    try:
        import torch

        if torch.cuda.is_available():
            _, total_b = torch.cuda.mem_get_info(0)
            return (total_b // (1024 * 1024)) >= 10240
    except Exception:
        pass
    return False


def _use_fast_gpu_ctc_timing(model: Any) -> bool:
    """
    On GPU [NT 30K] custom singing Whisper, skip slow 32-layer CPU cross-attention DTW
    (`word_timestamps=True` adds ~13s/song) and snap word boundaries directly via cached
    FP16 GPU Wav2Vec2-VN CTC (~0.9s, reused in 0ms by downstream spotter & forced aligner).
    """
    if bool(getattr(model, "_karastudio_is_cpu_int8", False)):
        return False
    if not bool(getattr(model, "_karastudio_is_custom_singing", False)):
        return False
    if os.environ.get("KARAMAX_WHISPER_SLOW_WORD_TS", "0").strip().lower() in ("1", "true", "yes"):
        return False
    return True


def _align_non_timestamped_regions_with_ctc(
    vocals_path: Path,
    audio: np.ndarray,
    sr: int,
    region_groups: List[Tuple[float, float, List[Dict[str, Any]]]],
    rms: np.ndarray,
    times: np.ndarray,
    ctc_engine: str,
    model: Any,
    model_cache: Optional[Dict[str, Tuple[Any, str]]] = None,
) -> List[Dict[str, Any]]:
    """
    Upgrade Qwen3-ASR / PhoWhisper text-only chunk outputs from rough linear timestamps (±1.5s)
    to true ±20ms acoustic word timestamps using the selected GPU CTC model (and cache the
    full-song CTC emissions so downstream ctc_phrase_spotter & ctc_forced_align reuse them in 0s!).
    """
    flat_fallback: List[Dict[str, Any]] = []
    for _rs, _re, rw in region_groups:
        flat_fallback.extend(rw)
    if not flat_fallback:
        return []

    try:
        import torch
        import ctc_common

        # Release Qwen3-ASR / PhoWhisper (or Whisper on low-VRAM <=8GB GPUs) before loading CTC.
        # On pure CPU INT8 workers and >=10GB VRAM GPUs (RTX 3060 12GB / RTX A4500 20GB),
        # keep Faster-Whisper [NT 30K] warm alongside Wav2Vec2-VN CTC (~2.9GB total) for 0s reload!
        if not _can_keep_whisper_with_ctc(model):
            if model_cache is not None:
                for k in list(model_cache.keys()):
                    old_m, _ = model_cache.pop(k)
                    unload_asr_model(old_m)
            else:
                unload_asr_model(model)

        emit_progress(86, "Đang định vị mốc từng từ bằng Wav2Vec2-VN CTC (±20ms)...")
        force_cpu = os.environ.get("KARAMAX_FORCE_CPU", "0").strip().lower() in ("1", "true", "yes")
        device = torch.device("cpu" if force_cpu or not torch.cuda.is_available() else "cuda")
        probe_lines = [{"text": " ".join(w["text"] for w in flat_fallback[:40])}]
        engine_tag, ctc_model, vocab, blank_id, tokenizer_fn = ctc_common.load_ctc_backend(
            ctc_engine or "auto", probe_lines, device, use_cache=True
        )
        full_emission, frame_sec = ctc_common.get_or_compute_ctc_emissions(
            vocals_path, audio, engine_tag, ctc_model, device
        )
        total_frames = int(full_emission.shape[0])
        total_dur = len(audio) / float(sr)
        rms_10ms, rms_hop = ctc_common.get_or_compute_vocal_rms_10ms(vocals_path, audio, sr)
        peak_global = float(np.percentile(rms_10ms, 95)) if len(rms_10ms) > 0 else 0.0
        sil_th = max(1e-4, peak_global * 0.13)

        aligned_all: List[Dict[str, Any]] = []
        for reg_start, reg_end, reg_words in region_groups:
            if not reg_words:
                continue
            toks = [str(w.get("text") or "").strip() for w in reg_words if str(w.get("text") or "").strip()]
            if not toks:
                continue
            pad_lo = max(0.0, float(reg_start) - 0.30)
            pad_hi = min(total_dur, float(reg_end) + 0.45)
            f0 = max(0, min(total_frames - 1, int(pad_lo / frame_sec)))
            f1 = max(f0 + 1, min(total_frames, int(pad_hi / frame_sec)))
            det = ctc_common.align_word_block_detailed(
                full_emission[f0:f1],
                f0 * frame_sec,
                frame_sec,
                toks,
                vocab,
                device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
            )
            if det is None or len(det[0]) != len(toks):
                aligned_all.extend(reg_words)
                continue

            spans, scores = det
            mean_lp = float(np.mean(scores)) if scores else -99.0
            if mean_lp < -9.2:
                aligned_all.extend(reg_words)
                continue

            reg_out: List[Dict[str, Any]] = []
            for idx, (tok, (st_v, et_v)) in enumerate(zip(toks, spans)):
                t0 = float(st_v)
                t1 = max(t0 + 0.06, float(et_v))
                # Extend spiky CTC word end naturally along vocal sustain up to silence break or next word
                next_t0 = float(spans[idx + 1][0]) if idx + 1 < len(spans) else min(pad_hi, t0 + 1.40)
                if next_t0 > t1 + 0.02 and len(rms_10ms) > 4:
                    fa = max(0, min(len(rms_10ms) - 1, int(t1 / rms_hop)))
                    fb = max(fa + 1, min(len(rms_10ms), int(min(next_t0, t0 + 1.45) / rms_hop)))
                    q_run = 0
                    last_act = fa
                    for fi in range(fa, fb):
                        if float(rms_10ms[fi]) >= sil_th:
                            last_act = fi
                            q_run = 0
                        else:
                            q_run += 1
                            if q_run >= 12:  # >= 120ms real vocal pause -> end word cleanly before pause!
                                break
                    cand_et = min(next_t0, (last_act + 2) * rms_hop)
                    # If no real pause before next word and gap <= 0.38s, bridge smoothly
                    if q_run < 12 and (next_t0 - t1) <= 0.38:
                        cand_et = next_t0
                    t1 = max(t1, min(next_t0, cand_et))
                elif next_t0 > t1 and (next_t0 - t1) <= 0.35:
                    t1 = next_t0

                t1 = min(t0 + _max_whisper_word_cap_sec(tok), max(t0 + 0.06, t1))
                if idx + 1 < len(spans) and t1 > float(spans[idx + 1][0]):
                    t1 = max(t0 + 0.05, float(spans[idx + 1][0]))

                w_st = round(t0, 3)
                w_et = round(max(w_st + 0.05, t1), 3)
                reg_out.append(
                    {
                        "text": tok,
                        "startTime": w_st,
                        "endTime": w_et,
                        "durationCs": max(5, int(round((w_et - w_st) * 100))),
                    }
                )
            aligned_all.extend(reg_out)

        if not aligned_all:
            return flat_fallback

        aligned_all.sort(key=lambda w: w["startTime"])
        deduped: List[Dict[str, Any]] = []
        for w in aligned_all:
            if deduped:
                if w["startTime"] < deduped[-1]["startTime"] + 0.05:
                    continue
                if deduped[-1]["endTime"] > w["startTime"]:
                    deduped[-1]["endTime"] = w["startTime"]
                    deduped[-1]["durationCs"] = max(
                        5, int(round((deduped[-1]["endTime"] - deduped[-1]["startTime"]) * 100))
                    )
            deduped.append(w)
        return deduped
    except Exception:
        return flat_fallback


class PhoWhisperModelAdapter:
    """
    HuggingFace Transformers adapter for VinAI PhoWhisper (vinai/PhoWhisper-medium / large),
    presenting the same .transcribe() surface as faster_whisper.WhisperModel so VAD, Hole Scanner v2,
    anti-loop guards, and Tier-3A hole re-scans work identically on Vietnamese singing.
    """

    def __init__(self, repo_id: str) -> None:
        import torch
        from transformers import AutoProcessor, WhisperForConditionalGeneration

        self.repo_id = repo_id
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.dtype = torch.float16 if self.device.type == "cuda" else torch.float32
        self.processor = AutoProcessor.from_pretrained(repo_id)
        self.model = WhisperForConditionalGeneration.from_pretrained(
            repo_id,
            torch_dtype=self.dtype,
            low_cpu_mem_usage=True,
        ).to(self.device)
        self.model.eval()

    def transcribe(
        self,
        audio: np.ndarray,
        language: Optional[str] = "vi",
        beam_size: int = 5,
        repetition_penalty: float = 1.15,
        no_repeat_ngram_size: int = 3,
        **kwargs: Any,
    ) -> Tuple[List[_SimpleSegment], _SimpleInfo]:
        import torch

        sr = 16000
        chunk_dur = max(0.1, len(audio) / float(sr))
        if len(audio) < 400:
            return [], _SimpleInfo("vi")

        inputs = self.processor(audio, sampling_rate=sr, return_tensors="pt")
        input_features = inputs.input_features.to(self.device, dtype=self.dtype)

        gen_kwargs: Dict[str, Any] = {
            "num_beams": max(1, min(5, int(beam_size or 3))),
            "repetition_penalty": float(repetition_penalty or 1.15),
            "no_repeat_ngram_size": int(no_repeat_ngram_size or 3),
            "max_new_tokens": 220,
        }

        decoded_segments: List[_SimpleSegment] = []
        with torch.inference_mode():
            # Attempt timestamped generation first; gracefully fall back to plain chunk decoding
            try:
                out = self.model.generate(
                    input_features,
                    return_timestamps=True,
                    **gen_kwargs,
                )
                decoded = self.processor.batch_decode(out, skip_special_tokens=False)[0]
                # Parse <|start|> text <|end|> timestamp spans when emitted by model
                ts_matches = re.findall(
                    r"<\|(\d+\.\d+)\|>\s*([^<]+?)\s*<\|(\d+\.\d+)\|>",
                    decoded,
                )
                if ts_matches:
                    for st_s, txt_s, et_s in ts_matches:
                        clean_txt = re.sub(r"<\|[^|]+\|>", "", txt_s).strip()
                        toks = [w for w in clean_txt.split() if w]
                        if not toks:
                            continue
                        st_v = max(0.0, min(chunk_dur, float(st_s)))
                        et_v = max(st_v + 0.15, min(chunk_dur, float(et_s)))
                        sub_audio = audio[int(st_v * sr) : max(int(st_v * sr) + 160, int(et_v * sr))]
                        words = _distribute_words_across_energy(toks, sub_audio, sr, st_v, et_v)
                        decoded_segments.append(_SimpleSegment(clean_txt, st_v, et_v, words))
            except Exception:
                decoded_segments = []

            if not decoded_segments:
                out_plain = self.model.generate(input_features, **gen_kwargs)
                plain_txt = self.processor.batch_decode(out_plain, skip_special_tokens=True)[0].strip()
                toks = [w for w in plain_txt.split() if w]
                if toks:
                    words = _distribute_words_across_energy(toks, audio, sr, 0.0, chunk_dur)
                    decoded_segments.append(_SimpleSegment(plain_txt, 0.0, chunk_dur, words))

        return decoded_segments, _SimpleInfo(language or "vi")


class Qwen3ASRModelAdapter:
    """
    HuggingFace Transformers adapter for Qwen3-ASR-1.7B-Lyrics-Viet (sunbv56/Qwen3-ASR-1.7B-Lyrics-Viet),
    presenting the same .transcribe() surface as faster_whisper.WhisperModel so VAD, Hole Scanner v2,
    anti-loop guards, and downstream CTC ±20ms forced alignment work seamlessly on Vietnamese singing.
    """

    def __init__(self, repo_id: str) -> None:
        import torch
        from transformers import AutoConfig, AutoModel, AutoProcessor
        from qwen3_asr_backend import (
            Qwen3ASRConfig,
            Qwen3ASRForConditionalGeneration,
            Qwen3ASRProcessor,
        )

        for reg_fn, args in (
            (AutoConfig.register, ("qwen3_asr", Qwen3ASRConfig)),
            (AutoModel.register, (Qwen3ASRConfig, Qwen3ASRForConditionalGeneration)),
            (AutoProcessor.register, (Qwen3ASRConfig, Qwen3ASRProcessor)),
        ):
            try:
                reg_fn(*args, exist_ok=True)
            except TypeError:
                try:
                    reg_fn(*args)
                except ValueError:
                    pass
            except ValueError:
                pass

        self.repo_id = repo_id
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        if self.device.type == "cuda":
            self.dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        else:
            self.dtype = torch.float32

        load_kwargs: Dict[str, Any] = {
            "dtype": self.dtype,
            "low_cpu_mem_usage": True,
        }
        if self.device.type == "cuda":
            load_kwargs["device_map"] = {"": 0}
        try:
            self.processor = AutoProcessor.from_pretrained(repo_id, local_files_only=True)
            self.model = Qwen3ASRForConditionalGeneration.from_pretrained(repo_id, local_files_only=True, **load_kwargs)
        except Exception:
            self.processor = AutoProcessor.from_pretrained(repo_id)
            self.model = Qwen3ASRForConditionalGeneration.from_pretrained(repo_id, **load_kwargs)
        if self.device.type != "cuda":
            self.model = self.model.to(self.device)
        if (
            hasattr(self.model, "thinker")
            and hasattr(self.model.thinker, "lm_head")
            and hasattr(self.model.thinker, "model")
            and hasattr(self.model.thinker.model, "embed_tokens")
            and self.model.thinker.lm_head.weight.data_ptr()
            != self.model.thinker.model.embed_tokens.weight.data_ptr()
        ):
            self.model.thinker.lm_head.weight = self.model.thinker.model.embed_tokens.weight
        if (
            hasattr(self.model, "thinker")
            and hasattr(self.model.thinker, "audio_tower")
            and hasattr(self.model.thinker.audio_tower, "positional_embedding")
            and hasattr(self.model.thinker.audio_tower.positional_embedding, "ensure_initialized")
        ):
            self.model.thinker.audio_tower.positional_embedding.ensure_initialized()
        self.model.eval()

    def transcribe(
        self,
        audio: np.ndarray,
        language: Optional[str] = "vi",
        repetition_penalty: float = 1.05,
        **kwargs: Any,
    ) -> Tuple[List[_SimpleSegment], _SimpleInfo]:
        import torch
        from qwen3_asr_backend.text_utils import parse_asr_output

        sr = 16000
        chunk_dur = max(0.1, len(audio) / float(sr))
        if len(audio) < 400:
            return [], _SimpleInfo("vi")

        wav_in = np.asarray(audio, dtype=np.float32)
        peak = float(np.max(np.abs(wav_in))) if wav_in.size > 0 else 0.0
        if peak > 1.0:
            wav_in = wav_in / peak
        wav_in = np.clip(wav_in, -1.0, 1.0).astype(np.float32, copy=False)

        # Per sunbv56/Qwen3-ASR-1.7B-Lyrics-Viet docs: always pass empty system context + language="Vietnamese"
        msgs = [
            {"role": "system", "content": ""},
            {"role": "user", "content": [{"type": "audio", "audio": ""}]},
        ]
        prompt = self.processor.apply_chat_template(msgs, add_generation_prompt=True, tokenize=False)
        prompt = prompt + "language Vietnamese<asr_text>"

        inputs = self.processor(text=[prompt], audio=[wav_in], return_tensors="pt", padding=True)
        inputs = inputs.to(self.device)
        for k, v in list(inputs.items()):
            if isinstance(v, torch.Tensor) and v.is_floating_point():
                inputs[k] = v.to(dtype=self.dtype)

        rep_pen = max(1.0, min(1.18, float(repetition_penalty or 1.05)))
        with torch.inference_mode():
            out = self.model.generate(
                **inputs,
                max_new_tokens=256,
                do_sample=False,
                repetition_penalty=rep_pen,
            )
        seq = out.sequences if hasattr(out, "sequences") else out
        gen_ids = seq[:, inputs["input_ids"].shape[1] :]
        raw = self.processor.batch_decode(
            gen_ids,
            skip_special_tokens=True,
            clean_up_tokenization_spaces=False,
        )[0]
        _lang, decoded_txt = parse_asr_output(raw, user_language="Vietnamese")
        if not decoded_txt:
            return [], _SimpleInfo("vi")

        # Preserve natural line breaks emitted by Qwen3-ASR while stripping decorative trailing periods
        raw_lines = [ln.strip() for ln in decoded_txt.splitlines() if ln.strip()]
        cleaned_lines: List[Tuple[str, List[str]]] = []
        all_toks: List[str] = []
        for ln in raw_lines:
            clean_ln = re.sub(r"\s+", " ", ln).strip()
            clean_ln = re.sub(r"\.+$", "", clean_ln).strip()
            toks = [w for w in clean_ln.split() if w]
            if toks:
                cleaned_lines.append((clean_ln, toks))
                all_toks.extend(toks)

        if not all_toks:
            return [], _SimpleInfo("vi")

        all_words = _distribute_words_across_energy(all_toks, wav_in, sr, 0.0, chunk_dur)
        decoded_segments: List[_SimpleSegment] = []
        cursor = 0
        for line_txt, toks in cleaned_lines:
            cnt = len(toks)
            seg_words = all_words[cursor : cursor + cnt]
            cursor += cnt
            if seg_words:
                decoded_segments.append(
                    _SimpleSegment(line_txt, seg_words[0].start, seg_words[-1].end, seg_words)
                )

        return decoded_segments, _SimpleInfo("vi")


def unload_asr_model(model: Any) -> None:
    """Release Faster-Whisper (CTranslate2), PhoWhisper, or Qwen3-ASR model from VRAM immediately."""
    if model is None:
        return
    try:
        if isinstance(model, (PhoWhisperModelAdapter, Qwen3ASRModelAdapter)):
            if getattr(model, "model", None) is not None:
                try:
                    model.model.to("cpu")
                except Exception:
                    pass
                del model.model
            if getattr(model, "processor", None) is not None:
                del model.processor
        else:
            inner = getattr(model, "model", None)
            if inner is not None and hasattr(inner, "unload_model"):
                try:
                    inner.unload_model()
                except Exception:
                    pass
    except Exception:
        pass
    del model
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            if hasattr(torch.cuda, "ipc_collect"):
                torch.cuda.ipc_collect()
    except Exception:
        pass


def should_use_custom_singing_whisper(model_name: str, custom_cfg: Dict[str, Any]) -> bool:
    """
    Use custom-trained [NT 30K] Vietnamese singing Whisper ONLY when the user selects
    the Vietnamese model (`large-v3-turbo` / default). When the user explicitly selects
    `large-v3` (Multilingual), load genuine multilingual Faster-Whisper `large-v3`.
    """
    key = (model_name or "large-v3-turbo").strip().lower()
    if key == "large-v3" or is_qwen3_asr_model(key) or is_phowhisper_model(key):
        return False
    custom_w_dir = str(custom_cfg.get("faster_whisper_dir") or "").strip()
    return bool(custom_cfg.get("enabled")) and bool(custom_w_dir) and (Path(custom_w_dir) / "model.bin").exists()


def load_asr_model(model_name: str, cpu_threads: int) -> Tuple[Any, str]:
    """Load Custom Fine-Tuned Singing Whisper [NT 30K] (VI) or Faster-Whisper Large-v3 (Multilingual)."""
    key = (model_name or "large-v3-turbo").strip().lower()
    if key in QWEN3_ASR_REPO_MAP:
        repo_id = QWEN3_ASR_REPO_MAP[key]
        emit_progress(26, f"Đang tải {repo_id} (Qwen3-ASR Chuyên Nhạc Việt GPU)...")
        try:
            adapter = Qwen3ASRModelAdapter(repo_id)
            return adapter, f"{key} ({adapter.device.type.upper()})"
        except Exception as exc:
            emit_progress(27, f"Qwen3-ASR-1.7B-Lyrics-Viet chưa sẵn sàng ({exc}), tự chuyển về Whisper [NT]...")
            model_name = "large-v3-turbo"
            key = "large-v3-turbo"

    if key in PHOWHISPER_REPO_MAP:
        repo_id = PHOWHISPER_REPO_MAP[key]
        emit_progress(26, f"Đang tải {repo_id} (Chuyên Tiếng Việt GPU)...")
        try:
            adapter = PhoWhisperModelAdapter(repo_id)
            return adapter, f"{key} ({adapter.device.type.upper()})"
        except Exception as exc:
            emit_progress(27, f"PhoWhisper chưa sẵn sàng ({exc}), tự chuyển về Whisper [NT]...")
            model_name = "large-v3-turbo"
            key = "large-v3-turbo"

    custom_cfg = get_custom_trained_models_cfg()
    custom_w_dir = str(custom_cfg.get("faster_whisper_dir") or "").strip()
    if should_use_custom_singing_whisper(key, custom_cfg):
        if "av" not in sys.modules:
            try:
                import av  # noqa: F401
            except ImportError:
                sys.modules["av"] = types.ModuleType("av")
        from faster_whisper import WhisperModel

        force_cpu = os.environ.get("KARAMAX_FORCE_CPU", "0").strip().lower() in ("1", "true", "yes")
        use_cuda = False
        if not force_cpu:
            try:
                import ctranslate2

                use_cuda = ctranslate2.get_cuda_device_count() > 0
            except Exception:
                use_cuda = False
        device = "cuda" if use_cuda else "cpu"
        compute_type = "float16" if use_cuda else "int8"
        thr_env = os.environ.get("KARAMAX_WHISPER_CPU_THREADS") or os.environ.get("KARAMAX_CPU_THREADS") or ""
        eff_threads = int(thr_env) if thr_env.strip().isdigit() else cpu_threads
        wrk_env = os.environ.get("KARAMAX_WHISPER_WORKERS", "").strip()
        eff_workers = (int(wrk_env) if wrk_env.isdigit() else 1) if not use_cuda else 1
        lbl = str(custom_cfg.get("label") or "Custom-Trained")
        emit_progress(28, f"⚡ Đang chép lời bằng Faster-Whisper Tự Train [{lbl}] ({device.upper()} {compute_type})...")
        model = WhisperModel(
            custom_w_dir,
            device=device,
            compute_type=compute_type,
            cpu_threads=eff_threads,
            num_workers=max(1, eff_workers),
            local_files_only=True,
        )
        setattr(model, "_karastudio_is_custom_singing", True)
        setattr(model, "_karastudio_is_cpu_int8", not use_cuda)
        setattr(model, "_karastudio_num_workers", max(1, eff_workers))
        return model, f"KaraStudio-Custom-Whisper [{lbl}] ({device.upper()} {compute_type})"

    if "av" not in sys.modules:
        try:
            import av  # noqa: F401
        except ImportError:
            sys.modules["av"] = types.ModuleType("av")

    from faster_whisper import WhisperModel

    use_cuda = False
    try:
        import ctranslate2

        use_cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        use_cuda = False

    device = "cuda" if use_cuda else "cpu"
    compute_type = "float16" if use_cuda else "int8"
    model_source = find_cached_whisper_snapshot(model_name)
    emit_progress(28, f"Loading Faster-Whisper ({model_name} on {device.upper()} {compute_type})...")
    try:
        local_only = os.path.isdir(model_source)
        model = WhisperModel(
            model_source,
            device=device,
            compute_type=compute_type,
            cpu_threads=cpu_threads,
            local_files_only=local_only,
        )
    except Exception:
        model_name = "medium" if os.path.isdir(find_cached_whisper_snapshot("medium")) else "small"
        model_source = find_cached_whisper_snapshot(model_name)
        device = "cpu"
        compute_type = "int8"
        model = WhisperModel(
            model_source,
            device=device,
            compute_type=compute_type,
            cpu_threads=cpu_threads,
            local_files_only=os.path.isdir(model_source),
        )
    return model, f"{model_name} ({device.upper()} {compute_type})"


def _run_whisper_transcribe(
    model: Any,
    chunk: np.ndarray,
    language: Optional[str],
    hotwords: Optional[str] = None,
    repetition_penalty: float = 1.15,
    no_repeat_ngram_size: int = 3,
    no_speech_threshold: float = 0.88,
    beam_size: int = 5,
    temperature: Any = (0.0, 0.2),
    log_prob_threshold: Optional[float] = -1.0,
    compression_ratio_threshold: Optional[float] = 2.2,
    initial_prompt: Optional[str] = None,
) -> Tuple[List[Any], Any]:
    """Call Faster-Whisper, PhoWhisper, or Qwen3-ASR adapter with anti-repetition + optional hotwords/prompt."""
    if isinstance(model, Qwen3ASRModelAdapter):
        segs, info = model.transcribe(
            chunk,
            language=language or "vi",
            repetition_penalty=min(1.12, max(1.0, float(repetition_penalty or 1.05))),
        )
        return list(segs), info

    if isinstance(model, PhoWhisperModelAdapter):
        segs, info = model.transcribe(
            chunk,
            language=language or "vi",
            beam_size=beam_size,
            repetition_penalty=repetition_penalty,
            no_repeat_ngram_size=no_repeat_ngram_size,
        )
        return list(segs), info

    is_custom_singing = bool(getattr(model, "_karastudio_is_custom_singing", False))
    is_cpu_fast = bool(getattr(model, "_karastudio_is_cpu_int8", False))
    is_gpu_fast_ctc = _use_fast_gpu_ctc_timing(model)
    # Custom fine-tuned Singing Whisper models are trained without <|startofprev|> prompt/hotword
    # conditioning. Passing a long lyric hotword list via <|startofprev|> degrades decoding into
    # hotword-soup repetition and early EOS truncation, so disable hotwords/initial_prompt for them.
    eff_initial_prompt = (
        None
        if is_custom_singing
        else (initial_prompt.strip()[:160] if isinstance(initial_prompt, str) and initial_prompt.strip() else None)
    )
    eff_hotwords = None if is_custom_singing else hotwords

    # Skip slow 32-layer Python cross-attention DTW (`word_timestamps=True` takes 3x longer!) on CPU INT8
    # and on GPU [NT 30K] (where cached FP16 Wav2Vec2-VN CTC snaps every word to ±14ms in <1s!).
    use_word_ts = not (is_cpu_fast or is_gpu_fast_ctc)
    eff_beam = 1 if is_cpu_fast else (min(2, int(beam_size or 2)) if is_gpu_fast_ctc else beam_size)
    base_kwargs: Dict[str, Any] = {
        "language": language,
        "word_timestamps": use_word_ts,
        "initial_prompt": eff_initial_prompt,
        "vad_filter": False,
        "condition_on_previous_text": False,
        "no_speech_threshold": no_speech_threshold,
        "beam_size": eff_beam,
        "temperature": temperature,
        "log_prob_threshold": log_prob_threshold,
        "compression_ratio_threshold": compression_ratio_threshold,
    }
    adv_kwargs = dict(base_kwargs)
    adv_kwargs["repetition_penalty"] = repetition_penalty
    adv_kwargs["no_repeat_ngram_size"] = no_repeat_ngram_size
    if eff_hotwords:
        adv_kwargs["hotwords"] = eff_hotwords
    try:
        segs_iter, info = model.transcribe(chunk, **adv_kwargs)
        raw_segs = list(segs_iter)
    except TypeError:
        # Fallback if an older faster-whisper build does not accept hotwords/no_repeat_ngram_size
        segs_iter, info = model.transcribe(chunk, **base_kwargs)
        raw_segs = list(segs_iter)

    if not use_word_ts and raw_segs:
        sr = 16000
        chunk_dur = max(0.1, len(chunk) / float(sr))
        synth_segs: List[_SimpleSegment] = []
        for s in raw_segs:
            clean_txt = (getattr(s, "text", "") or "").strip()
            toks = [w for w in clean_txt.split() if w]
            if not toks:
                continue
            st_v = max(0.0, min(chunk_dur, float(getattr(s, "start", 0.0) or 0.0)))
            et_v = max(st_v + 0.12, min(chunk_dur, float(getattr(s, "end", chunk_dur) or chunk_dur)))
            sub_audio = chunk[int(st_v * sr) : max(int(st_v * sr) + 160, int(et_v * sr))]
            words = _distribute_words_across_energy(toks, sub_audio, sr, st_v, et_v)
            synth_segs.append(_SimpleSegment(clean_txt, st_v, et_v, words))
        return synth_segs, info
    return raw_segs, info


def transcribe_chunk_with_recovery(
    model: Any,
    audio: np.ndarray,
    sr: int,
    reg_start: float,
    reg_end: float,
    detected_language: Optional[str],
    hotwords: Optional[str] = None,
    depth: int = 0,
) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    """Transcribe a vocal region with anti-loop decoding; if hallucinated or sparse, bisect & retry."""
    s_idx = max(0, int(reg_start * sr))
    e_idx = min(len(audio), int(reg_end * sr))
    chunk = audio[s_idx:e_idx]
    if len(chunk) < int(sr * 0.3):
        return [], detected_language

    is_cpu_fast = bool(getattr(model, "_karastudio_is_cpu_int8", False))
    is_gpu_fast_ctc = _use_fast_gpu_ctc_timing(model)
    eff_beam = (2 if depth == 0 else 1) if (is_cpu_fast or is_gpu_fast_ctc) else 5
    eff_temp = ((0.0,) if depth == 0 else (0.0, 0.2)) if is_cpu_fast else ((0.0, 0.2) if depth == 0 else (0.0, 0.2, 0.4))

    segments, info = _run_whisper_transcribe(
        model,
        chunk,
        language=detected_language,
        hotwords=hotwords,
        repetition_penalty=(1.05 if depth == 0 else 1.12) if isinstance(model, Qwen3ASRModelAdapter) else (1.15 if depth == 0 else 1.22),
        no_repeat_ngram_size=3,
        no_speech_threshold=0.88 if depth == 0 else 0.95,
        beam_size=eff_beam,
        temperature=eff_temp,
        log_prob_threshold=-1.0 if depth == 0 else None,
        compression_ratio_threshold=2.2,
    )

    lang_out = detected_language
    if lang_out is None and getattr(info, "language_probability", 0.0) >= 0.7 and (reg_end - reg_start) >= 6.0:
        lang_out = info.language

    had_hallucination = any(is_hallucinated_segment(getattr(s, "text", "")) for s in segments)
    valid_words: List[Dict[str, Any]] = []
    for seg in segments:
        seg_txt = getattr(seg, "text", "") or ""
        if HALLUCINATION_RE.search(seg_txt) or is_latin_ext_b_ipa_hallucination(seg_txt):
            had_hallucination = True
            continue
        if not seg.words:
            continue
        seg_words: List[Dict[str, Any]] = []
        for w in seg.words:
            txt = (w.word or "").strip()
            if not txt:
                continue
            w_st = round(reg_start + float(w.start), 3)
            w_et = round(min(w_st + _max_whisper_word_cap_sec(txt), max(w_st + 0.06, reg_start + float(w.end))), 3)
            seg_words.append(
                {
                    "text": txt,
                    "startTime": w_st,
                    "endTime": w_et,
                    "durationCs": max(6, int(round((w_et - w_st) * 100))),
                }
            )
        seg_words, did_sanitize = sanitize_whisper_words(seg_words)
        if did_sanitize:
            had_hallucination = True
        seg_words, _ = strip_singing_breath_fillers(
            seg_words,
            language=lang_out,
            is_custom_singing=bool(getattr(model, "_karastudio_is_custom_singing", False)),
        )
        if not seg_words:
            continue
        if is_repetitive_loop_segment(seg_txt):
            cleaned_seg, did_strip = strip_word_repetition_runs(seg_words, min_run=3)
            # Only salvage non-loop words if the remaining words are genuinely diverse
            rem_toks = _tokenize_alpha_lower(" ".join(w["text"] for w in cleaned_seg))
            if did_strip and len(rem_toks) >= 3 and (len(set(rem_toks)) / len(rem_toks)) >= 0.65:
                valid_words.extend(cleaned_seg)
            had_hallucination = True
            continue
        cleaned_seg, did_strip = strip_word_repetition_runs(seg_words, min_run=4)
        if did_strip:
            had_hallucination = True
        valid_words.extend(cleaned_seg)

    dur = reg_end - reg_start
    max_bisect_depth = 1 if is_cpu_fast else (2 if is_gpu_fast_ctc else 3)
    sparse_word_floor = max(1, int(dur * 0.28)) if is_cpu_fast else max(2, int(dur * 0.55))
    # If hallucination/loop occurred or a >= 4s singing region yielded sparse words, bisect and retry
    if (had_hallucination or len(valid_words) < sparse_word_floor) and dur >= 4.0 and depth < max_bisect_depth:
        mid = (reg_start + reg_end) / 2.0
        left_words, lang_out = transcribe_chunk_with_recovery(
            model, audio, sr, reg_start, mid, lang_out, hotwords=hotwords, depth=depth + 1
        )
        right_words, lang_out = transcribe_chunk_with_recovery(
            model, audio, sr, mid, reg_end, lang_out, hotwords=hotwords, depth=depth + 1
        )
        combined = left_words + right_words
        if len(combined) >= len(valid_words):
            return combined, lang_out

    return valid_words, lang_out


def transcribe_targeted_holes(
    vocals_path: Path,
    holes_json_path: Path,
    output_json: Path,
    model_name: str,
    global_hotwords: Optional[str],
    language_hint: Optional[str],
    cpu_threads: int,
    model_cache: Optional[Dict[str, Tuple[Any, str]]] = None,
) -> List[Dict[str, Any]]:
    """
    Fast Tier-3A targeted Whisper re-transcription ONLY on uncovered active-vocal holes.
    Takes ~1-2s on GPU and uses hole-scoped candidate hotwords + anti-loop decoding.
    """
    if not is_phowhisper_model(model_name) and not is_qwen3_asr_model(model_name):
        if "av" not in sys.modules:
            try:
                import av  # noqa: F401
            except ImportError:
                sys.modules["av"] = types.ModuleType("av")

    holes_in = json.loads(holes_json_path.read_text(encoding="utf-8"))
    if not isinstance(holes_in, list) or not holes_in:
        output_json.parent.mkdir(parents=True, exist_ok=True)
        output_json.write_text("[]", encoding="utf-8")
        return []

    audio = load_audio_mono_16k(vocals_path)
    sr = 16000
    total_dur = len(audio) / float(sr)

    _cc = get_custom_trained_models_cfg()
    _m_low = (model_name or "large-v3-turbo").strip().lower()
    _eff_key = "custom_trained_whisper" if should_use_custom_singing_whisper(_m_low, _cc) else _m_low
    cache_key = f"{_eff_key}:{int(cpu_threads)}"
    if model_cache is not None and cache_key in model_cache:
        model, _model_tag = model_cache[cache_key]
    else:
        if model_cache:
            for k in list(model_cache.keys()):
                old_m, _ = model_cache.pop(k)
                unload_asr_model(old_m)
        model, _model_tag = load_asr_model(model_name, cpu_threads)
        if model_cache is not None:
            model_cache[cache_key] = (model, _model_tag)

    results: List[Dict[str, Any]] = []
    for h_idx, hole in enumerate(holes_in):
        g_st = max(0.0, float(hole.get("start", 0.0)))
        g_et = min(total_dur, float(hole.get("end", 0.0)))
        if g_et - g_st < 0.35:
            continue
        hole_hw = str(hole.get("hotwords") or "").strip() or global_hotwords
        hole_prompt = str(hole.get("prompt") or "").strip() or None
        lang = str(hole.get("language") or "").strip() or language_hint or infer_hint_language(hole_hw or hole_prompt or "")

        def _extract_sub_chunk(p_st: float, p_et: float) -> np.ndarray:
            sc = audio[int(p_st * sr) : int(p_et * sr)]
            if len(sc) == 0:
                return sc
            pk = float(np.max(np.abs(sc)))
            if 0.015 <= pk < 0.25:
                gain = min(5.0, 0.55 / pk)
                sc = np.clip(sc * gain, -0.98, 0.98).astype(np.float32)
            return sc

        pad_margin = 0.55 if (g_et - g_st) < 3.5 else 0.35
        pad_st = max(0.0, g_st - pad_margin)
        pad_et = min(total_dur, g_et + pad_margin)
        sub_chunk = _extract_sub_chunk(pad_st, pad_et)
        if len(sub_chunk) < int(sr * 0.4):
            continue

        best_words: List[Dict[str, Any]] = []
        best_clean_score: float = -1.0
        is_cpu_fast_holes = bool(getattr(model, "_karastudio_is_cpu_int8", False))
        if isinstance(model, Qwen3ASRModelAdapter):
            retry_plan = [
                dict(hotwords=None, prompt=None, repetition_penalty=1.05, beam_size=1, temperature=(0.0,), wide=False),
                dict(hotwords=None, prompt=None, repetition_penalty=1.08, beam_size=1, temperature=(0.0,), wide=True),
            ]
        elif is_cpu_fast_holes:
            retry_plan = [
                dict(hotwords=hole_hw, prompt=hole_prompt, repetition_penalty=1.15, beam_size=1, temperature=(0.0,), wide=False),
                dict(hotwords=None, prompt=None, repetition_penalty=1.18, beam_size=1, temperature=(0.0,), wide=True),
            ]
        else:
            retry_plan = [
                dict(hotwords=hole_hw, prompt=hole_prompt, repetition_penalty=1.15, beam_size=5, temperature=(0.0, 0.2, 0.4), wide=False),
                # Pure-acoustic pass (no hotwords) protects against hotword-soup hallucinations on soft/filtered vocals!
                dict(hotwords=None, prompt=hole_prompt, repetition_penalty=1.18, beam_size=5, temperature=(0.0, 0.2, 0.4), wide=False),
                # Wide-context anti-hallucination rescue: short mid-sentence 2-3s clips often cause Whisper to
                # hallucinate YouTube outro text ("Hãy subscribe...") when cut off from the preceding phrase.
                # Expanding -2.4s / +1.5s gives Whisper natural phrase continuity while slicing output strictly to [g_st, g_et]!
                dict(hotwords=hole_hw, prompt=hole_prompt, repetition_penalty=1.15, beam_size=5, temperature=(0.0, 0.2, 0.4), wide=True),
                dict(hotwords=None, prompt=None, repetition_penalty=1.18, beam_size=5, temperature=(0.0, 0.2, 0.4), wide=True),
                dict(hotwords=hole_hw, prompt=hole_prompt, repetition_penalty=1.22, beam_size=3, temperature=(0.2, 0.4, 0.6), wide=True),
            ]
        for pass_i, retry_cfg in enumerate(retry_plan):
            if isinstance(model, Qwen3ASRModelAdapter) and pass_i >= 1 and best_words:
                break
            if pass_i >= 2 and best_words:
                break
            if retry_cfg["wide"]:
                cur_pad_st = max(0.0, g_st - 2.40)
                cur_pad_et = min(total_dur, g_et + 1.50)
                cur_chunk = _extract_sub_chunk(cur_pad_st, cur_pad_et)
                if len(cur_chunk) <= len(sub_chunk) + int(sr * 0.25):
                    continue
            else:
                cur_pad_st = pad_st
                cur_chunk = sub_chunk
            segs, _ = _run_whisper_transcribe(
                model,
                cur_chunk,
                language=lang,
                hotwords=retry_cfg["hotwords"],
                repetition_penalty=retry_cfg["repetition_penalty"],
                no_repeat_ngram_size=5,
                no_speech_threshold=0.98,
                beam_size=retry_cfg["beam_size"],
                temperature=retry_cfg["temperature"],
                log_prob_threshold=None,
                compression_ratio_threshold=2.3,
                initial_prompt=retry_cfg["prompt"],
            )
            recovered: List[Dict[str, Any]] = []
            for seg in segs:
                seg_txt = getattr(seg, "text", "") or ""
                if is_hallucinated_segment(seg_txt):
                    continue
                seg_words: List[Dict[str, Any]] = []
                for rw in (seg.words or []):
                    txt = (rw.word or "").strip()
                    if not txt:
                        continue
                    rw_st = round(cur_pad_st + float(rw.start), 3)
                    rw_et = round(min(rw_st + _max_whisper_word_cap_sec(txt), max(rw_st + 0.06, cur_pad_st + float(rw.end))), 3)
                    mid = (rw_st + rw_et) * 0.5
                    if g_st - 0.18 <= mid <= g_et + 0.18:
                        seg_words.append(
                            {
                                "text": txt,
                                "startTime": rw_st,
                                "endTime": rw_et,
                                "durationCs": max(6, int(round((rw_et - rw_st) * 100))),
                            }
                        )
                seg_words, _ = sanitize_whisper_words(seg_words)
                seg_words, _ = strip_singing_breath_fillers(
                    seg_words,
                    language=lang,
                    is_custom_singing=bool(getattr(model, "_karastudio_is_custom_singing", False)),
                )
                if not seg_words or is_vocalization_or_hyphen_gibberish(seg_words) or _has_timestamp_pileup(seg_words):
                    continue
                recovered.extend(seg_words)
            recovered, _ = strip_word_repetition_runs(recovered, min_run=4)
            recovered, _ = sanitize_whisper_words(recovered)
            recovered, _ = strip_singing_breath_fillers(
                recovered,
                language=lang,
                is_custom_singing=bool(getattr(model, "_karastudio_is_custom_singing", False)),
            )
            if recovered and (is_vocalization_or_hyphen_gibberish(recovered) or _has_timestamp_pileup(recovered)):
                recovered = []
            # Score recovered hypothesis (prefer non-pileup natural pacing)
            if recovered:
                cand_score = float(len(recovered)) + (0.5 if retry_cfg["hotwords"] is not None else 0.0)
                if cand_score > best_clean_score:
                    best_clean_score = cand_score
                    best_words = recovered
            if pass_i == 0 and len(best_words) >= max(3, int((g_et - g_st) * 1.1)):
                break

        results.append(
            {
                "holeIndex": h_idx,
                "start": round(g_st, 3),
                "end": round(g_et, 3),
                "words": best_words,
            }
        )

    output_json.parent.mkdir(parents=True, exist_ok=True)
    output_json.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    return results


def transcribe_and_align(
    vocals_path: Path,
    output_json: Path,
    lyrics_json: Optional[str],
    model_name: str,
    prompt_hint: str,
    cpu_threads: int,
    hotwords_file: Optional[str] = None,
    model_cache: Optional[Dict[str, Tuple[Any, str]]] = None,
    ctc_engine: str = "auto",
) -> List[Dict[str, Any]]:
    emit_progress(10, f"Loading isolated vocals ({vocals_path.name})...")
    audio = load_audio_mono_16k(vocals_path)
    sr = 16000

    hop_length = int(sr * 0.01)  # 10ms
    emit_progress(18, "Analyzing 10ms vocal-band energy (220Hz-3800Hz) + hysteresis VAD...")
    rms, times = compute_vocal_band_rms(audio, sr, hop_length)
    regions = detect_singing_regions(rms, times)
    vad_thresh = float(np.percentile(rms, 95)) * 0.11 if len(rms) > 0 else 0.01

    _cc = get_custom_trained_models_cfg()
    _m_low = (model_name or "large-v3-turbo").strip().lower()
    _eff_key = "custom_trained_whisper" if should_use_custom_singing_whisper(_m_low, _cc) else _m_low
    cache_key = f"{_eff_key}:{int(cpu_threads)}"
    if model_cache is not None and cache_key in model_cache:
        model, _model_tag = model_cache[cache_key]
    else:
        if model_cache:
            for k in list(model_cache.keys()):
                old_m, _ = model_cache.pop(k)
                unload_asr_model(old_m)
        model, _model_tag = load_asr_model(model_name, cpu_threads)
        if model_cache is not None:
            model_cache[cache_key] = (model, _model_tag)

    synced_hint, plain_hint = parse_lyrics_hint(lyrics_json)
    hotwords_text = load_hotwords_text(hotwords_file)
    hint_corpus = " ".join(
        [prompt_hint or "", hotwords_text or "", " ".join(plain_hint[:6]), " ".join(s["text"] for s in synced_hint[:6])]
    )
    detected_language: Optional[str] = infer_hint_language(hint_corpus)
    all_words: List[Dict[str, Any]] = []
    is_gpu_fast_ctc = _use_fast_gpu_ctc_timing(model)
    needs_ctc_word_timing = (
        isinstance(model, (Qwen3ASRModelAdapter, PhoWhisperModelAdapter))
        or bool(getattr(model, "_karastudio_is_cpu_int8", False))
        or is_gpu_fast_ctc
    )
    ctc_region_groups: List[Tuple[float, float, List[Dict[str, Any]]]] = []

    total_regions = max(1, len(regions))
    par_workers = int(getattr(model, "_karastudio_num_workers", 1) or 1)
    is_cpu_par = bool(getattr(model, "_karastudio_is_cpu_int8", False)) and par_workers >= 2 and len(regions) >= 2

    region_results: List[List[Dict[str, Any]]] = [[] for _ in range(len(regions))]
    used_gpu_batch = False
    if is_gpu_fast_ctc and len(regions) >= 2:
        try:
            from faster_whisper import BatchedInferencePipeline

            batched = getattr(model, "_karastudio_batched_pipe", None)
            if batched is None:
                batched = BatchedInferencePipeline(model=model)
                setattr(model, "_karastudio_batched_pipe", batched)

            total_dur_sec = len(audio) / float(sr)
            clip_ts: List[Dict[str, float]] = []
            clip_reg_map: List[int] = []
            prev_ce = 0.0
            for r_idx, (rs, re_t) in enumerate(regions):
                cs = max(prev_ce, float(rs))
                ce = min(total_dur_sec, float(re_t))
                if ce - cs >= 0.35:
                    clip_ts.append({"start": round(cs, 3), "end": round(ce, 3)})
                    clip_reg_map.append(r_idx)
                    prev_ce = ce

            if clip_ts:
                emit_progress(38, f"Đang chép lời song song {len(clip_ts)} phân đoạn trên GPU...")
                batch_sz = max(4, min(16, int(os.environ.get("KARAMAX_WHISPER_BATCH_SIZE", "16"))))
                b_segs_iter, b_info = batched.transcribe(
                    audio,
                    language=detected_language,
                    batch_size=batch_sz,
                    clip_timestamps=clip_ts,
                    word_timestamps=False,
                    vad_filter=False,
                    beam_size=2,
                    temperature=(0.0, 0.2),
                    log_prob_threshold=-1.0,
                    compression_ratio_threshold=2.2,
                    repetition_penalty=1.15,
                    no_repeat_ngram_size=3,
                )
                b_segs = list(b_segs_iter)
                if detected_language is None and getattr(b_info, "language_probability", 0.0) >= 0.7:
                    detected_language = b_info.language

                # Group batched segments back into their corresponding singing regions
                segs_by_reg: List[List[Any]] = [[] for _ in range(len(regions))]
                for seg in b_segs:
                    s_st = float(getattr(seg, "start", 0.0) or 0.0)
                    s_et = float(getattr(seg, "end", s_st) or s_st)
                    s_mid = 0.5 * (s_st + s_et)
                    best_r = -1
                    for ci, c_obj in enumerate(clip_ts):
                        if c_obj["start"] - 0.15 <= s_mid <= c_obj["end"] + 0.15:
                            best_r = clip_reg_map[ci]
                            break
                    if best_r < 0:
                        best_r = min(
                            range(len(regions)),
                            key=lambda ri: abs(0.5 * (regions[ri][0] + regions[ri][1]) - s_mid),
                        )
                    segs_by_reg[best_r].append(seg)

                is_custom_s = bool(getattr(model, "_karastudio_is_custom_singing", False))
                for r_idx, (reg_start, reg_end) in enumerate(regions):
                    r_segs = segs_by_reg[r_idx]
                    had_hall = any(is_hallucinated_segment(getattr(s, "text", "")) for s in r_segs)
                    valid_words: List[Dict[str, Any]] = []
                    for seg in r_segs:
                        seg_txt = (getattr(seg, "text", "") or "").strip()
                        if not seg_txt:
                            continue
                        if HALLUCINATION_RE.search(seg_txt) or is_latin_ext_b_ipa_hallucination(seg_txt):
                            had_hall = True
                            continue
                        toks = [w for w in seg_txt.split() if w]
                        if not toks:
                            continue
                        st_v = max(reg_start, min(reg_end, float(getattr(seg, "start", reg_start) or reg_start)))
                        et_v = max(st_v + 0.12, min(reg_end, float(getattr(seg, "end", reg_end) or reg_end)))
                        sub_audio = audio[int(st_v * sr) : max(int(st_v * sr) + 160, int(et_v * sr))]
                        dist_words = _distribute_words_across_energy(toks, sub_audio, sr, 0.0, et_v - st_v)
                        seg_words: List[Dict[str, Any]] = []
                        for dw in dist_words:
                            txt = (dw.word or "").strip()
                            if not txt:
                                continue
                            w_st = round(st_v + float(dw.start), 3)
                            w_et = round(
                                min(w_st + _max_whisper_word_cap_sec(txt), max(w_st + 0.06, st_v + float(dw.end))),
                                3,
                            )
                            seg_words.append(
                                {
                                    "text": txt,
                                    "startTime": w_st,
                                    "endTime": w_et,
                                    "durationCs": max(6, int(round((w_et - w_st) * 100))),
                                }
                            )
                        seg_words, did_san = sanitize_whisper_words(seg_words)
                        if did_san:
                            had_hall = True
                        seg_words, _ = strip_singing_breath_fillers(
                            seg_words, language=detected_language, is_custom_singing=is_custom_s
                        )
                        if not seg_words:
                            continue
                        if is_repetitive_loop_segment(seg_txt):
                            cleaned_seg, did_strip = strip_word_repetition_runs(seg_words, min_run=3)
                            rem_toks = _tokenize_alpha_lower(" ".join(w["text"] for w in cleaned_seg))
                            if did_strip and len(rem_toks) >= 3 and (len(set(rem_toks)) / len(rem_toks)) >= 0.65:
                                valid_words.extend(cleaned_seg)
                            had_hall = True
                            continue
                        cleaned_seg, did_strip = strip_word_repetition_runs(seg_words, min_run=4)
                        if did_strip:
                            had_hall = True
                        valid_words.extend(cleaned_seg)

                    dur = reg_end - reg_start
                    sparse_floor = max(2, int(dur * 0.40))
                    if (had_hall or len(valid_words) < sparse_floor) and dur >= 4.0:
                        rec_words, detected_language = transcribe_chunk_with_recovery(
                            model, audio, sr, reg_start, reg_end, detected_language, hotwords=hotwords_text, depth=1
                        )
                        if len(rec_words) >= len(valid_words):
                            valid_words = rec_words
                    region_results[r_idx] = valid_words
                used_gpu_batch = True
                emit_progress(82, f"Hoàn tất chép lời GPU ({len(regions)} phân đoạn)...")
        except Exception as _batch_exc:
            used_gpu_batch = False
            sys.stderr.write(f"[vocal_transcribe_align] Batched GPU fallback -> sequential ({_batch_exc})\n")
            sys.stderr.flush()

    if used_gpu_batch:
        pass
    elif is_cpu_par:
        from concurrent.futures import ThreadPoolExecutor

        start_idx = 0
        if detected_language is None and regions:
            emit_progress(36, f"Transcribing vocal region 1/{total_regions}...")
            w0, detected_language = transcribe_chunk_with_recovery(
                model, audio, sr, regions[0][0], regions[0][1], detected_language, hotwords=hotwords_text, depth=0
            )
            region_results[0] = w0
            start_idx = 1

        def _proc_region(idx: int) -> Tuple[int, List[Dict[str, Any]]]:
            rs, re = regions[idx]
            cw, _ = transcribe_chunk_with_recovery(
                model, audio, sr, rs, re, detected_language, hotwords=hotwords_text, depth=0
            )
            return idx, cw

        done_cnt = start_idx
        with ThreadPoolExecutor(max_workers=par_workers) as pool:
            for idx_done, cw_done in pool.map(_proc_region, range(start_idx, len(regions))):
                region_results[idx_done] = cw_done
                done_cnt += 1
                pct = 35 + int((done_cnt / total_regions) * 48)
                emit_progress(pct, f"Transcribing vocal region {done_cnt}/{total_regions}...")
    else:
        for r_idx, (reg_start, reg_end) in enumerate(regions):
            pct = 35 + int(((r_idx + 1) / total_regions) * 48)
            emit_progress(pct, f"Transcribing vocal region {r_idx + 1}/{total_regions}...")
            chunk_words, detected_language = transcribe_chunk_with_recovery(
                model, audio, sr, reg_start, reg_end, detected_language, hotwords=hotwords_text, depth=0
            )
            region_results[r_idx] = chunk_words

    for r_idx, (reg_start, reg_end) in enumerate(regions):
        chunk_words = region_results[r_idx]
        if needs_ctc_word_timing and chunk_words:
            ctc_region_groups.append((float(reg_start), float(reg_end), list(chunk_words)))
        for w in chunk_words:
            # Deduplicate only true boundary duplicates by startTime (never drop later words due to a stretched prev endTime!)
            if all_words:
                if w["startTime"] < all_words[-1]["startTime"] + 0.05:
                    continue
                if all_words[-1]["endTime"] > w["startTime"]:
                    all_words[-1]["endTime"] = w["startTime"]
                    all_words[-1]["durationCs"] = max(
                        6, int(round((all_words[-1]["endTime"] - all_words[-1]["startTime"]) * 100))
                    )
            all_words.append(w)

    # Vocal-Energy Hole Scanner v2: find ANY >= 1.2s gap inside an active singing region where vocal RMS
    # is clearly above vad_thresh yet Whisper emitted 0 valid words (including intervals cleared from
    # repetition loops or YouTube hallucinations!), and re-transcribe with hotwords + anti-loop fallback!
    if len(rms) > 0:
        filled_holes: List[Dict[str, Any]] = []
        for reg_start, reg_end in regions:
            reg_words = [w for w in all_words if w["endTime"] >= reg_start - 0.1 and w["startTime"] <= reg_end + 0.1]
            # Build list of uncovered sub-intervals inside [reg_start, reg_end]
            gaps: List[Tuple[float, float]] = []
            cursor_t = reg_start
            for w in reg_words:
                if w["startTime"] - cursor_t >= 1.2:
                    gaps.append((cursor_t, w["startTime"]))
                cursor_t = max(cursor_t, w["endTime"])
            if reg_end - cursor_t >= 1.2:
                gaps.append((cursor_t, reg_end))

            for g_st, g_et in gaps:
                i0 = int(np.searchsorted(times, g_st))
                i1 = int(np.searchsorted(times, g_et))
                if i1 <= i0:
                    continue
                active_ratio = float(np.mean(rms[i0:i1] >= vad_thresh))
                if active_ratio >= 0.45:
                    # Singing energy is clearly present here — force targeted Whisper recovery!
                    pad_st = max(0.0, g_st - 0.25)
                    pad_et = min(len(audio) / float(sr), g_et + 0.25)
                    s_i = int(pad_st * sr)
                    e_i = int(pad_et * sr)
                    sub_chunk = audio[s_i:e_i]
                    if len(sub_chunk) < int(sr * 0.4):
                        continue
                    is_cpu_hole = bool(getattr(model, "_karastudio_is_cpu_int8", False))
                    hole_retries = (
                        ((1, (0.0,)),)
                        if (isinstance(model, Qwen3ASRModelAdapter) or is_cpu_hole)
                        else (
                            ((2, (0.0, 0.2)),)
                            if is_gpu_fast_ctc
                            else ((5, (0.0, 0.2, 0.4)), (3, (0.2, 0.4, 0.6)))
                        )
                    )
                    for retry_beam, retry_temp in hole_retries:
                        segs_list, _ = _run_whisper_transcribe(
                            model,
                            sub_chunk,
                            language=detected_language,
                            hotwords=hotwords_text,
                            repetition_penalty=1.08 if isinstance(model, Qwen3ASRModelAdapter) else 1.20,
                            no_repeat_ngram_size=3,
                            no_speech_threshold=0.98,
                            beam_size=retry_beam,
                            temperature=retry_temp,
                            log_prob_threshold=None,
                            compression_ratio_threshold=2.3,
                        )
                        recovered: List[Dict[str, Any]] = []
                        for seg in segs_list:
                            if is_hallucinated_segment(getattr(seg, "text", "")):
                                continue
                            for rw in (seg.words or []):
                                txt = (rw.word or "").strip()
                                if not txt:
                                    continue
                                rw_st = round(pad_st + float(rw.start), 3)
                                rw_et = round(min(rw_st + _max_whisper_word_cap_sec(txt), max(rw_st + 0.06, pad_st + float(rw.end))), 3)
                                if rw_st >= g_st - 0.14 and rw_st <= g_et + 0.08:
                                    recovered.append(
                                        {
                                            "text": txt,
                                            "startTime": rw_st,
                                            "endTime": rw_et,
                                            "durationCs": max(6, int(round((rw_et - rw_st) * 100))),
                                        }
                                    )
                        recovered, _ = strip_word_repetition_runs(recovered, min_run=4)
                        recovered, _ = sanitize_whisper_words(recovered)
                        recovered, _ = strip_singing_breath_fillers(
                            recovered,
                            language=detected_language,
                            is_custom_singing=bool(getattr(model, "_karastudio_is_custom_singing", False)),
                        )
                        if len(recovered) >= 2:
                            filled_holes.extend(recovered)
                            if needs_ctc_word_timing:
                                ctc_region_groups.append((float(g_st), float(g_et), list(recovered)))
                            break

        if filled_holes:
            all_words.extend(filled_holes)
            all_words.sort(key=lambda w: w["startTime"])
            deduped: List[Dict[str, Any]] = []
            for w in all_words:
                if deduped:
                    if w["startTime"] < deduped[-1]["startTime"] + 0.05:
                        continue
                    if deduped[-1]["endTime"] > w["startTime"]:
                        deduped[-1]["endTime"] = w["startTime"]
                deduped.append(w)
            all_words = deduped

    if needs_ctc_word_timing and ctc_region_groups:
        all_words = _align_non_timestamped_regions_with_ctc(
            vocals_path=vocals_path,
            audio=audio,
            sr=sr,
            region_groups=ctc_region_groups,
            rms=rms,
            times=times,
            ctc_engine=ctc_engine,
            model=model,
            model_cache=model_cache,
        )

    emit_progress(94, "Refining word timelines & sustain holds...")
    lines = segment_words_into_lines(all_words, rms, times, sr, hop_length, vad_thresh)
    output_json.parent.mkdir(parents=True, exist_ok=True)
    output_json.write_text(json.dumps(lines, ensure_ascii=False, indent=2), encoding="utf-8")
    emit_progress(100, f"Aligned {len(lines)} lyric lines!")
    return lines


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="KaraStudio AI — Faster-Whisper Vocal Aligner")
    parser.add_argument("--vocals", required=True, help="Path to isolated vocals.wav")
    parser.add_argument("--output-json", required=True, help="Path to output aligned JSON")
    parser.add_argument("--lyrics-json", default=None, help="Optional LRCLIB lyrics JSON hint")
    parser.add_argument("--hotwords-file", default=None, help="Optional UTF-8 file of lyric vocabulary hotwords")
    parser.add_argument("--holes-json", default=None, help="Optional JSON of targeted uncovered vocal holes to re-scan")
    parser.add_argument("--model", default="small", help="Whisper model size (small, medium, large-v3-turbo)")
    parser.add_argument("--prompt", default="", help="Initial prompt / song title hint")
    parser.add_argument("--cpu-threads", type=int, default=4, help="CPU threads per worker")
    parser.add_argument("--ctc-engine", default="auto", help="CTC engine for aligning non-timestamped offline ASR")
    return parser


def run_transcribe_task(
    vocals_path: Union[Path, str],
    output_json: Union[Path, str],
    lyrics_json: Optional[str] = None,
    hotwords_file: Optional[str] = None,
    holes_json: Optional[Union[Path, str]] = None,
    model_name: str = "small",
    prompt_hint: str = "",
    cpu_threads: int = 4,
    ctc_engine: str = "auto",
    progress_cb: Optional[Callable[[int, str], None]] = None,
    model_cache: Optional[Dict[str, Tuple[Any, str]]] = None,
) -> Dict[str, Any]:
    vocals = Path(vocals_path).resolve()
    if not vocals.exists():
        raise FileNotFoundError(f"Vocals file not found: {vocals}")
    out_path = Path(output_json).resolve()
    threads = max(1, int(cpu_threads))

    with progress_callback_scope(progress_cb):
        if holes_json:
            holes_path = Path(holes_json).resolve()
            if not holes_path.exists():
                raise FileNotFoundError(f"Holes JSON not found: {holes_path}")
            global_hw = load_hotwords_text(hotwords_file)
            lang_hint = infer_hint_language(" ".join([prompt_hint or "", global_hw or ""]))
            results = transcribe_targeted_holes(
                vocals_path=vocals,
                holes_json_path=holes_path,
                output_json=out_path,
                model_name=model_name,
                global_hotwords=global_hw,
                language_hint=lang_hint,
                cpu_threads=threads,
                model_cache=model_cache,
            )
            tag = next(iter(model_cache.values()))[1] if model_cache else model_name
            return {
                "status": "success",
                "output": str(out_path),
                "model": tag,
                "holeCount": len(results),
            }

        lines = transcribe_and_align(
            vocals_path=vocals,
            output_json=out_path,
            lyrics_json=lyrics_json,
            model_name=model_name,
            prompt_hint=prompt_hint,
            cpu_threads=threads,
            hotwords_file=hotwords_file,
            model_cache=model_cache,
            ctc_engine=ctc_engine,
        )
        tag = next(iter(model_cache.values()))[1] if model_cache else model_name
        return {
            "status": "success",
            "output": str(out_path),
            "model": tag,
            "lineCount": len(lines),
        }


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    vocals_path = Path(args.vocals).resolve()
    if not vocals_path.exists():
        print(json.dumps({"status": "error", "error": f"Vocals file not found: {vocals_path}"}), flush=True)
        return 1

    try:
        if args.holes_json and not Path(args.holes_json).resolve().exists():
            print(json.dumps({"status": "error", "error": f"Holes JSON not found: {Path(args.holes_json).resolve()}"}), flush=True)
            return 1

        run_transcribe_task(
            vocals_path=vocals_path,
            output_json=Path(args.output_json).resolve(),
            lyrics_json=args.lyrics_json,
            hotwords_file=args.hotwords_file,
            holes_json=args.holes_json,
            model_name=args.model,
            prompt_hint=args.prompt,
            cpu_threads=max(1, args.cpu_threads),
            ctc_engine=args.ctc_engine,
            progress_cb=None,
            model_cache=None,
        )
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
