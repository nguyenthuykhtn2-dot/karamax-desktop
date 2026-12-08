#!/usr/bin/env python3
"""
Karamax — Standalone Public Multilingual Transcription & Word-Timing Runner (MIT / Apache-2.0).
Runs public Faster-Whisper (`large-v3` or `large-v3-turbo`, 99 languages) directly on the
customer's local GPU (float16) or CPU (int8) with zero Cloud VPS CPU load.
Zero dependency on proprietary cloud alignment modules.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys
import types
from typing import Any, Dict, List, Optional, Tuple
import unicodedata

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from local_runtime_utils import bootstrap_runtime_paths, emit_progress  # noqa: E402

SHARED_ROOT = bootstrap_runtime_paths()

_HALLUCINATION_RE = re.compile(
    r"(subscribe\s+cho\s+kênh|la\s*la\s*school|lalaschool|ghiền\s*mì\s*gõ|ghien\s*mi\s*go|"
    r"đăng\s*ký\s*kênh\s*để\s*không\s*bỏ\s*lỡ|cảm\s*ơn\s*các\s*bạn\s*đã\s*(theo\s*dõi|xem\s*video)|"
    r"thanks?\s+for\s+watching|please\s+subscribe|subtitles?\s+by|amara\.org|mbc\s*뉴스)",
    re.IGNORECASE,
)
_TRAILING_PUNCT_RE = re.compile(r"^[、。，！？；：」』）】》,.!?;:]+$")
_THAI_RE = re.compile(r"[\u0E00-\u0E7F]")


def _is_cjk_char(ch: str) -> bool:
    code = ord(ch)
    return (
        0x4E00 <= code <= 0x9FFF
        or 0x3400 <= code <= 0x4DBF
        or 0x3040 <= code <= 0x30FF
        or 0x31F0 <= code <= 0x31FF
    )


def _starts_with_combining_mark(txt: str) -> bool:
    if not txt:
        return False
    return unicodedata.category(txt[0]) in ("Mn", "Mc")


def _is_hallucinated_segment(text: str) -> bool:
    clean = re.sub(r"\s+", " ", str(text or "")).strip()
    if not clean:
        return True
    if _HALLUCINATION_RE.search(clean):
        return True
    return False


def find_local_multilingual_model_dir(preferred_model: str = "large-v3-turbo") -> Tuple[Optional[str], str]:
    pref = str(preferred_model or "large-v3-turbo").strip().lower()
    hf_hub = Path.home() / ".cache" / "huggingface" / "hub"

    def _probe(rel_dirs: List[Path], repos: Tuple[str, ...]) -> Optional[str]:
        candidates: List[Path] = list(rel_dirs)
        for repo_folder in repos:
            snap_root = hf_hub / repo_folder / "snapshots"
            if snap_root.is_dir():
                snaps = sorted(snap_root.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
                candidates.extend(snaps)
        for cand in candidates:
            if cand.is_dir() and (cand / "model.bin").is_file():
                return str(cand)
        return None

    large_v3_dirs = [
        SHARED_ROOT / "multilingual_models" / "faster-whisper-large-v3",
        SHARED_ROOT / "faster-whisper-large-v3",
    ]
    large_v3_repos = ("models--Systran--faster-whisper-large-v3",)

    turbo_dirs = [
        SHARED_ROOT / "multilingual_models" / "faster-whisper-large-v3-turbo",
        SHARED_ROOT / "faster-whisper-large-v3-turbo",
    ]
    turbo_repos = (
        "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo",
        "models--deepdml--faster-whisper-large-v3-turbo-ct2",
    )

    if pref == "large-v3":
        hit = _probe(large_v3_dirs, large_v3_repos)
        if hit:
            return hit, "Large-v3"
        hit_fb = _probe(turbo_dirs, turbo_repos)
        if hit_fb:
            return hit_fb, "Turbo"
        return None, "Large-v3"

    hit = _probe(turbo_dirs, turbo_repos)
    if hit:
        return hit, "Turbo"
    hit_fb = _probe(large_v3_dirs, large_v3_repos)
    if hit_fb:
        return hit_fb, "Large-v3"
    return None, "Turbo"


def load_mono_16k_slice(audio_path: str, start_sec: Optional[float], end_sec: Optional[float]):
    import numpy as np
    from scipy.signal import resample_poly
    import soundfile as sf

    audio, sr = sf.read(audio_path, dtype="float32")
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1).astype(np.float32)
    else:
        audio = audio.astype(np.float32, copy=False)

    offset_sec = 0.0
    if start_sec is not None and end_sec is not None and end_sec > start_sec + 0.2:
        i0 = max(0, int(round(start_sec * sr)))
        i1 = min(len(audio), int(round(end_sec * sr)))
        audio = audio[i0:i1]
        offset_sec = float(i0) / float(sr)

    if sr != 16000 and len(audio) > 0:
        from math import gcd

        g = gcd(int(sr), 16000)
        audio = resample_poly(audio, 16000 // g, int(sr) // g).astype(np.float32)

    return audio, offset_sec


def append_word_token_units(
    sylls: List[Dict[str, Any]],
    raw_word_text: str,
    st: float,
    et: float,
) -> None:
    raw = str(raw_word_text or "")
    has_leading_space = bool(raw) and raw[0].isspace()
    txt = raw.strip()
    if not txt:
        return

    # Attach trailing punctuation or combining marks (Thai vowels/tones, Indic matras) to preceding unit
    prev_ends_combining = bool(sylls) and bool(sylls[-1]["text"]) and unicodedata.category(sylls[-1]["text"][-1]) in ("Mn", "Mc")
    if sylls and (
        _TRAILING_PUNCT_RE.match(txt)
        or (not has_leading_space and _starts_with_combining_mark(txt))
        or (
            not has_leading_space
            and _THAI_RE.search(txt)
            and _THAI_RE.search(sylls[-1]["text"])
            and (prev_ends_combining or len(sylls[-1]["text"]) + len(txt) <= 22)
        )
    ):
        prev = sylls[-1]
        prev["text"] += txt
        prev["endTime"] = round(max(float(prev["endTime"]), et), 3)
        prev["durationCs"] = max(5, int(round((prev["endTime"] - prev["startTime"]) * 100)))
        return

    if any(_is_cjk_char(c) for c in txt) and len(txt) > 1:
        # Group trailing CJK punctuation onto its preceding CJK character instead of standalone syllables
        units: List[str] = []
        for ch in txt:
            if ch.isspace():
                continue
            if _TRAILING_PUNCT_RE.match(ch) and units:
                units[-1] += ch
            else:
                units.append(ch)
        if not units:
            return
        dur = max(0.05 * len(units), et - st)
        step = dur / float(len(units))
        for idx, u in enumerate(units):
            u_st = round(st + idx * step, 3)
            u_et = round(max(u_st + 0.05, st + (idx + 1) * step), 3)
            sylls.append(
                {
                    "text": u,
                    "startTime": u_st,
                    "endTime": u_et,
                    "durationCs": max(5, int(round((u_et - u_st) * 100))),
                }
            )
        return

    dur = max(0.05, et - st)
    sylls.append(
        {
            "text": txt,
            "startTime": round(st, 3),
            "endTime": round(st + dur, 3),
            "durationCs": max(5, int(round(dur * 100))),
        }
    )


def _enforce_monotonic_lines(lines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    prev_end = 0.0
    out: List[Dict[str, Any]] = []
    for ln in lines:
        raw_sylls = ln.get("syllables") or []
        clean_sylls: List[Dict[str, Any]] = []
        for sy in raw_sylls:
            st = round(max(prev_end, float(sy.get("startTime", prev_end))), 3)
            et = round(max(st + 0.05, float(sy.get("endTime", st + 0.05))), 3)
            prev_end = et
            clean_sylls.append(
                {
                    "text": sy["text"],
                    "startTime": st,
                    "endTime": et,
                    "durationCs": max(5, int(round((et - st) * 100))),
                }
            )
        if not clean_sylls:
            continue
        is_cjk = any(_is_cjk_char(c) for s in clean_sylls for c in s["text"])
        joined_text = ("" if is_cjk else " ").join(s["text"] for s in clean_sylls).strip()
        out.append(
            {
                "lineIndex": len(out) + 1,
                "role": ln.get("role") or "Nam",
                "text": joined_text,
                "startTime": clean_sylls[0]["startTime"],
                "endTime": clean_sylls[-1]["endTime"],
                "hasTiming": True,
                "syllables": clean_sylls,
            }
        )
    return out


def _collect_segments(
    segments: Any,
    offset_sec: float,
    role: str,
) -> List[Dict[str, Any]]:
    lines: List[Dict[str, Any]] = []
    for seg in segments:
        seg_txt = (getattr(seg, "text", "") or "").strip()
        if _is_hallucinated_segment(seg_txt):
            continue
        sylls: List[Dict[str, Any]] = []
        for w in getattr(seg, "words", None) or []:
            w_st = float(w.start) + offset_sec
            w_et = max(w_st + 0.05, float(w.end) + offset_sec)
            append_word_token_units(sylls, w.word, w_st, w_et)
        if not sylls:
            s_st = float(seg.start) + offset_sec
            s_et = max(s_st + 0.2, float(seg.end) + offset_sec)
            append_word_token_units(sylls, seg_txt, s_st, s_et)
        if not sylls:
            continue
        lines.append({"role": role, "syllables": sylls})
    return _enforce_monotonic_lines(lines)


def run_local_multilingual(args: argparse.Namespace) -> Dict[str, Any]:
    model_dir, model_label = find_local_multilingual_model_dir(getattr(args, "model", "large-v3-turbo"))
    if not model_dir:
        return {
            "status": "error",
            "code": "MULTILINGUAL_PACK_MISSING",
            "error": "Chưa cài đặt Gói AI Đa Ngữ Offline (Faster-Whisper). Vui lòng tải gói Đa ngữ trong Cài đặt Runtime.",
        }

    if "av" not in sys.modules:
        try:
            import av  # noqa: F401
        except ImportError:
            sys.modules["av"] = types.ModuleType("av")

    import ctranslate2
    from faster_whisper import WhisperModel

    use_cuda = False
    try:
        use_cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        use_cuda = False

    device = "cuda" if use_cuda else "cpu"
    compute_type = "float16" if use_cuda else "int8"
    cpu_threads = min(8, max(2, (os.cpu_count() or 4) // 2))

    emit_progress(15, f"Đang nạp AI Đa ngữ Offline {model_label} ({device.upper()} {compute_type})...")
    model = WhisperModel(
        model_dir,
        device=device,
        compute_type=compute_type,
        cpu_threads=cpu_threads,
        local_files_only=True,
    )

    emit_progress(28, "Đang đọc âm thanh vocal...")
    is_region = args.start is not None and args.end is not None and args.end > args.start + 0.2
    # Pad region slice with 1.5s lead-in & 0.5s trail-out so Whisper hears clean phrase onsets
    # (prevents mid-word cuts from triggering YouTube boilerplate hallucinations), then crop back.
    slice_start = max(0.0, float(args.start) - 1.5) if is_region else args.start
    slice_end = (float(args.end) + 0.5) if is_region else args.end
    wav_16k, offset_sec = load_mono_16k_slice(args.audio, slice_start, slice_end)
    lang_arg = None if not args.language or args.language == "auto" else args.language
    prompt_arg = (args.prompt or "").strip()[:220] or None

    def _crop_to_region(in_lines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        if not is_region:
            return in_lines
        lo = float(args.start) - 0.15
        hi = float(args.end) + 0.15
        kept: List[Dict[str, Any]] = []
        for ln in in_lines:
            kept_sylls = [
                sy for sy in (ln.get("syllables") or [])
                if float(sy["endTime"]) > lo and float(sy["startTime"]) < hi
            ]
            if not kept_sylls:
                continue
            is_cjk = any(_is_cjk_char(c) for s in kept_sylls for c in s["text"])
            kept.append(
                {
                    **ln,
                    "lineIndex": len(kept) + 1,
                    "text": ("" if is_cjk else " ").join(s["text"] for s in kept_sylls).strip(),
                    "startTime": kept_sylls[0]["startTime"],
                    "endTime": kept_sylls[-1]["endTime"],
                    "syllables": kept_sylls,
                }
            )
        return kept

    emit_progress(40, "Đang nhận diện & canh nhịp đa ngữ trên máy của bạn...")
    segments, info = model.transcribe(
        wav_16k,
        language=lang_arg,
        initial_prompt=prompt_arg,
        beam_size=2 if device == "cpu" else 4,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 350, "speech_pad_ms": 200},
        no_speech_threshold=0.6,
        log_prob_threshold=-1.0,
        compression_ratio_threshold=2.2,
        hallucination_silence_threshold=1.5,
        condition_on_previous_text=False,
    )
    lines = _crop_to_region(_collect_segments(segments, offset_sec, args.role or "Nam"))

    # Retry once without aggressive VAD on short region slices if VAD clipped singing vocals
    if not lines and is_region and len(wav_16k) >= 3200:
        emit_progress(68, "Thử quét lại vùng chọn ở chế độ nhạy giọng hát...")
        segments2, info2 = model.transcribe(
            wav_16k,
            language=lang_arg,
            initial_prompt=prompt_arg,
            beam_size=2 if device == "cpu" else 4,
            word_timestamps=True,
            vad_filter=False,
            no_speech_threshold=0.75,
            log_prob_threshold=-1.2,
            compression_ratio_threshold=2.4,
            condition_on_previous_text=False,
        )
        lines = _crop_to_region(_collect_segments(segments2, offset_sec, args.role or "Nam"))
        if lines:
            info = info2

    emit_progress(90, "Hoàn tất nhận diện đa ngữ Local!")
    return {
        "status": "success",
        "engine": f"Local Multilingual {model_label} ({device.upper()} {compute_type})",
        "language": getattr(info, "language", lang_arg or "auto"),
        "durationSec": round(len(wav_16k) / 16000.0, 2),
        "lines": lines,
    }


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--language", default="auto")
    ap.add_argument("--model", default="large-v3-turbo")
    ap.add_argument("--start", type=float, default=None)
    ap.add_argument("--end", type=float, default=None)
    ap.add_argument("--prompt", default="")
    ap.add_argument("--role", default="Nam")
    ap.add_argument("--output", default="")
    args = ap.parse_args()

    try:
        out = run_local_multilingual(args)
    except Exception as exc:
        out = {"status": "error", "error": str(exc)}

    if args.output and out.get("status") == "success":
        Path(args.output).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
