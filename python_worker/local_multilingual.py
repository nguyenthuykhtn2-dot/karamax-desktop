#!/usr/bin/env python3
"""
Karamax — Standalone Public Multilingual Transcription & Word-Timing Runner (MIT / Apache-2.0).
Runs public `mobiuslabsgmbh/faster-whisper-large-v3-turbo` (99 languages) directly on the
customer's local GPU (float16) or CPU (int8) with zero Cloud VPS CPU load.
Zero dependency on proprietary cloud alignment modules.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import types
from typing import Any, Dict, List, Optional

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from local_runtime_utils import bootstrap_runtime_paths, emit_progress  # noqa: E402

SHARED_ROOT = bootstrap_runtime_paths()


def _is_cjk_char(ch: str) -> bool:
    code = ord(ch)
    return (
        0x4E00 <= code <= 0x9FFF
        or 0x3400 <= code <= 0x4DBF
        or 0x3040 <= code <= 0x30FF
        or 0x31F0 <= code <= 0x31FF
    )


def find_local_multilingual_model_dir() -> Optional[str]:
    candidates: List[Path] = [
        SHARED_ROOT / "multilingual_models" / "faster-whisper-large-v3-turbo",
        SHARED_ROOT / "faster-whisper-large-v3-turbo",
    ]
    hf_hub = Path.home() / ".cache" / "huggingface" / "hub"
    for repo_folder in (
        "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo",
        "models--deepdml--faster-whisper-large-v3-turbo-ct2",
    ):
        snap_root = hf_hub / repo_folder / "snapshots"
        if snap_root.is_dir():
            snaps = sorted(snap_root.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
            candidates.extend(snaps)

    for cand in candidates:
        if cand.is_dir() and (cand / "model.bin").is_file():
            return str(cand)
    return None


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


def split_word_token_units(word_text: str, st: float, et: float) -> List[Dict[str, Any]]:
    txt = (word_text or "").strip()
    if not txt:
        return []
    if any(_is_cjk_char(c) for c in txt) and len(txt) > 1:
        chars = [c for c in txt if not c.isspace()]
        dur = max(0.05, et - st)
        step = dur / max(1, len(chars))
        return [
            {
                "text": ch,
                "startTime": round(st + idx * step, 3),
                "endTime": round(st + (idx + 1) * step, 3),
                "durationCs": max(5, int(round(step * 100))),
            }
            for idx, ch in enumerate(chars)
        ]
    dur = max(0.05, et - st)
    return [
        {
            "text": txt,
            "startTime": round(st, 3),
            "endTime": round(st + dur, 3),
            "durationCs": max(5, int(round(dur * 100))),
        }
    ]


def run_local_multilingual(args: argparse.Namespace) -> Dict[str, Any]:
    model_dir = find_local_multilingual_model_dir()
    if not model_dir:
        return {
            "status": "error",
            "code": "MULTILINGUAL_PACK_MISSING",
            "error": "Chưa cài đặt Gói AI Đa Ngữ Offline (Faster-Whisper Turbo). Vui lòng tải gói Đa ngữ trong Cài đặt Runtime.",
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

    emit_progress(15, f"Đang nạp AI Đa ngữ Offline ({device.upper()} {compute_type})...")
    model = WhisperModel(
        model_dir,
        device=device,
        compute_type=compute_type,
        cpu_threads=cpu_threads,
        local_files_only=True,
    )

    emit_progress(28, "Đang đọc âm thanh vocal...")
    wav_16k, offset_sec = load_mono_16k_slice(args.audio, args.start, args.end)
    lang_arg = None if not args.language or args.language == "auto" else args.language

    emit_progress(40, "Đang nhận diện & canh nhịp đa ngữ trên máy của bạn...")
    segments, info = model.transcribe(
        wav_16k,
        language=lang_arg,
        initial_prompt=(args.prompt or "").strip()[:220] or None,
        beam_size=2 if device == "cpu" else 4,
        word_timestamps=True,
        vad_filter=True,
        condition_on_previous_text=False,
    )

    lines: List[Dict[str, Any]] = []
    for seg in segments:
        seg_txt = (seg.text or "").strip()
        if not seg_txt:
            continue
        sylls: List[Dict[str, Any]] = []
        for w in seg.words or []:
            w_st = float(w.start) + offset_sec
            w_et = max(w_st + 0.05, float(w.end) + offset_sec)
            sylls.extend(split_word_token_units(w.word, w_st, w_et))
        if not sylls:
            s_st = float(seg.start) + offset_sec
            s_et = max(s_st + 0.2, float(seg.end) + offset_sec)
            sylls = split_word_token_units(seg_txt, s_st, s_et)
        if not sylls:
            continue
        lines.append(
            {
                "lineIndex": len(lines) + 1,
                "role": args.role or "Nam",
                "text": " ".join(s["text"] for s in sylls),
                "startTime": sylls[0]["startTime"],
                "endTime": sylls[-1]["endTime"],
                "hasTiming": True,
                "syllables": sylls,
            }
        )

    emit_progress(90, "Hoàn tất nhận diện đa ngữ Local!")
    return {
        "status": "success",
        "engine": f"Local Multilingual Turbo ({device.upper()} {compute_type})",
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
