#!/usr/bin/env python3
"""
KaraStudio AI — Automated 4-Scenario Regression Benchmark.

Evaluates the real Python AI pipeline (`vocal_transcribe_align`, `acoustic_repeat_match`,
`ctc_common` / `ctc_forced_align`, `ctc_phrase_spotter`, and optionally `ai_daemon.py`) across
4 canonical track archetypes:
  1) single_slow    (Đơn chậm)
  2) single_remix   (Đơn remix)
  3) mashup_2in1    (Mashup 2-in-1)
  4) edm_vocal_chop (EDM vocal-chop)

Supports both built-in deterministic synthetic WAV + ground-truth scenarios (default, offline)
and external real-audio benchmark configs via `--config <json>` or `KARASTUDIO_BENCHMARK_CONFIG`.
Computes real `% câu khớp` (matchPct), `gap > 1.5s` (gapsOver1_5s), and `hallucination`
(hallucinations) metrics with zero hardcoded scores.
"""

from __future__ import annotations

import argparse
from difflib import SequenceMatcher
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional, Tuple

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import ctc_common  # noqa: E402

ctc_common.bootstrap_runtime_paths()

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

try:
    import acoustic_repeat_match  # noqa: E402
except ImportError:
    acoustic_repeat_match = None  # type: ignore[assignment]
import ctc_forced_align  # noqa: E402
try:
    import ctc_phrase_spotter  # noqa: E402
except ImportError:
    ctc_phrase_spotter = None  # type: ignore[assignment]
try:
    import vocal_transcribe_align  # noqa: E402
except ImportError:
    vocal_transcribe_align = None  # type: ignore[assignment]


SCENARIO_LABELS = {
    "single_slow": "Đơn chậm",
    "single_remix": "Đơn remix",
    "mashup_2in1": "Mashup 2-in-1",
    "edm_vocal_chop": "EDM vocal-chop",
}


class DaemonRpcClient:
    """Minimal synchronous JSON-RPC client for `--use-daemon` benchmark verification."""

    def __init__(self, python_exe: Optional[str] = None) -> None:
        import threading

        self.python_exe = python_exe or sys.executable
        self.proc = subprocess.Popen(
            [self.python_exe, str(_THIS_DIR / "ai_daemon.py"), "--idle-timeout", "120"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        self._req_seq = 0
        self._stderr_lines: List[str] = []

        def _drain_stderr() -> None:
            if self.proc.stderr is None:
                return
            try:
                for line in self.proc.stderr:
                    self._stderr_lines.append(line)
                    if len(self._stderr_lines) > 200:
                        self._stderr_lines.pop(0)
            except Exception:
                pass

        self._stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
        self._stderr_thread.start()

    def call(self, method: str, params: Optional[Dict[str, Any]] = None, timeout: float = 180.0) -> Dict[str, Any]:
        assert self.proc.stdin is not None and self.proc.stdout is not None
        self._req_seq += 1
        req_id = f"bench-{self._req_seq}"
        payload = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}}
        self.proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()

        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            line = self.proc.stdout.readline()
            if not line:
                stderr_tail = "".join(self._stderr_lines[-30:])
                raise RuntimeError(f"ai_daemon EOF during '{method}': {stderr_tail}")
            msg = json.loads(line)
            if msg.get("method") == "progress":
                continue
            if msg.get("id") == req_id:
                if "error" in msg:
                    raise RuntimeError(f"ai_daemon RPC error in '{method}': {msg['error']}")
                return msg.get("result") or {}
        raise TimeoutError(f"ai_daemon timed out on '{method}'")

    def close(self) -> None:
        try:
            self.call("shutdown", {}, timeout=10.0)
        except Exception:
            try:
                self.proc.terminate()
            except Exception:
                pass
        try:
            self.proc.wait(timeout=5.0)
        except Exception:
            self.proc.kill()
        for stream in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass


def _synth_vocal_segment(
    sr: int,
    dur_sec: float,
    f0_hz: float = 190.0,
    vibrato_hz: float = 5.0,
    vibrato_depth: float = 0.025,
    amp: float = 0.35,
    seed: int = 0,
) -> np.ndarray:
    """Synthesize harmonic vocal-band signal (220Hz-3600Hz) with natural syllable envelope."""
    n = max(1, int(round(dur_sec * sr)))
    t = np.arange(n, dtype=np.float32) / float(sr)
    rng = np.random.default_rng(seed)

    inst_f0 = f0_hz * (1.0 + vibrato_depth * np.sin(2.0 * np.pi * vibrato_hz * t))
    phase = 2.0 * np.pi * np.cumsum(inst_f0) / float(sr)
    sig = (
        0.48 * np.sin(phase)
        + 0.32 * np.sin(2.0 * phase)
        + 0.22 * np.sin(3.0 * phase)
        + 0.14 * np.sin(4.0 * phase)
    )
    # Syllable modulation + attack/release envelope
    syll_mod = 0.72 + 0.28 * np.sin(2.0 * np.pi * 2.8 * t + float(rng.uniform(0, np.pi)))
    fade = min(n // 4, int(0.03 * sr))
    env = np.ones(n, dtype=np.float32)
    if fade > 1:
        env[:fade] = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        env[-fade:] = np.linspace(1.0, 0.0, fade, dtype=np.float32)
    return (amp * sig * syll_mod * env).astype(np.float32)


def _synth_melody_contour(
    sr: int,
    dur_sec: float,
    f0_base: float = 360.0,
    amp: float = 0.36,
) -> np.ndarray:
    """Synthesize distinctive harmonic F0 contour so Acoustic DTW self-similarity locks accurately."""
    n = max(1, int(round(dur_sec * sr)))
    t = np.arange(n, dtype=np.float32) / float(sr)
    f0 = f0_base + 145.0 * np.sin(2.0 * np.pi * 0.45 * t) + 75.0 * np.cos(2.0 * np.pi * 1.15 * t)
    phase = 2.0 * np.pi * np.cumsum(f0) / float(sr)
    sig = 0.45 * np.sin(phase) + 0.30 * np.sin(2.0 * phase) + 0.18 * np.sin(3.0 * phase)
    fade = min(n // 8, int(0.04 * sr))
    env = np.ones(n, dtype=np.float32)
    if fade > 1:
        env[:fade] = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        env[-fade:] = np.linspace(1.0, 0.0, fade, dtype=np.float32)
    return (amp * sig * env).astype(np.float32)


def _make_line(idx: int, text: str, start: float, end: float, role: str = "Nam", song_tag: Optional[str] = None) -> Dict[str, Any]:
    words = [w for w in text.split() if w]
    wc = max(1, len(words))
    step = (end - start) / float(wc)
    sylls = []
    for k, w in enumerate(words):
        st = round(start + k * step, 3)
        et = round(start + (k + 1) * step, 3)
        sylls.append(
            {
                "text": w,
                "startTime": st,
                "endTime": max(round(st + 0.06, 3), et),
                "durationCs": max(6, int(round((et - st) * 100))),
            }
        )
    obj: Dict[str, Any] = {
        "lineIndex": idx,
        "role": role,
        "text": text,
        "startTime": round(start, 3),
        "endTime": round(end, 3),
        "syllables": sylls,
    }
    if song_tag:
        obj["_songTag"] = song_tag
    return obj


def _build_synthetic_scenarios(work_dir: Path) -> List[Dict[str, Any]]:
    sr = 16000
    rng = np.random.default_rng(2026)
    scenarios: List[Dict[str, Any]] = []

    # 1. single_slow (Đơn chậm) — 6 lines with sustained endings + 3.2s clean interlude
    dur1 = 25.0
    audio1 = rng.normal(0.0, 0.004, int(dur1 * sr)).astype(np.float32)
    spec1 = [
        ("Chiều nay mưa rơi bên hiên vắng", 1.0, 4.1),
        ("Lòng anh nhớ em đến nao lòng", 4.6, 7.7),
        ("Giọt buồn ngân dài theo tiếng hát", 8.2, 11.4),
        # 3.2s clean instrumental interlude: 11.4 -> 14.6
        ("Đường xưa còn in dấu chân quen", 14.6, 17.7),
        ("Tìm lại hương xưa giữa mây ngàn", 18.2, 21.2),
        ("Còn đây lời thương mãi không phai", 21.7, 24.4),
    ]
    ref1: List[Dict[str, Any]] = []
    for i, (txt, st, et) in enumerate(spec1, start=1):
        seg = _synth_vocal_segment(sr, et - st, f0_hz=185.0 + i * 4.0, seed=10 + i)
        s0 = int(st * sr)
        audio1[s0 : s0 + len(seg)] += seg
        ref1.append(_make_line(i, txt, st, et))
    wav1 = work_dir / "single_slow.wav"
    sf.write(str(wav1), audio1, sr)
    scenarios.append(
        {
            "key": "single_slow",
            "name": SCENARIO_LABELS["single_slow"],
            "audioPath": str(wav1),
            "referenceLines": ref1,
            "inputLines": [dict(l) for l in ref1],
            "nonVocalRegions": [[11.4, 14.6]],
        }
    )

    # 2. single_remix (Đơn remix) — repeated Chorus 2 crushed in input, rescued by Acoustic DTW
    dur2 = 44.0
    audio2 = rng.normal(0.0, 0.008, int(dur2 * sr)).astype(np.float32)
    verse2 = [
        ("Đêm nay ánh đèn quay cuồng", 0.8, 2.8),
        ("Bước chân lạc giữa nhịp nhạc", 3.0, 5.0),
    ]
    chorus_texts = [
        "Đôi ta lựa chọn buông tay",
        "Buông câu từ không áy náy",
        "Quên câu hẹn thề năm ấy",
        "Xoá hết chữ vấn chữ vương",
    ]
    # Gap > 1.8s after verse so Chorus 1 (7.2..16.0s) is extracted as a clean independent template
    chorus1_spans = [(7.2, 9.2), (9.4, 11.4), (11.6, 13.6), (13.8, 16.0)]
    chorus2_spans = [(24.2, 26.2), (26.4, 28.4), (28.6, 30.6), (30.8, 33.0)]
    outro2 = [
        ("Giữ lại một chút hơi ấm", 35.2, 37.5),
        ("Cho ngày mai thôi vấn vương", 37.8, 40.3),
    ]
    for i, (txt, st, et) in enumerate(verse2 + outro2):
        seg = _synth_vocal_segment(sr, et - st, f0_hz=280.0, seed=100 + i)
        audio2[int(st * sr) : int(st * sr) + len(seg)] += seg

    c_melody = _synth_melody_contour(sr, 16.0 - 7.2, f0_base=400.0, amp=0.38)
    audio2[int(7.2 * sr) : int(7.2 * sr) + len(c_melody)] += c_melody
    # Chorus 2 repeats same acoustic melody with reverb/noise floor
    audio2[int(24.2 * sr) : int(24.2 * sr) + len(c_melody)] += (
        0.88 * c_melody + rng.normal(0.0, 0.04, len(c_melody)).astype(np.float32)
    )

    ref2: List[Dict[str, Any]] = []
    idx2 = 1
    for txt, st, et in verse2:
        ref2.append(_make_line(idx2, txt, st, et))
        idx2 += 1
    for txt, (st, et) in zip(chorus_texts, chorus1_spans):
        ref2.append(_make_line(idx2, txt, st, et))
        idx2 += 1
    for txt, (st, et) in zip(chorus_texts, chorus2_spans):
        ref2.append(_make_line(idx2, txt, st, et))
        idx2 += 1
    for txt, st, et in outro2:
        ref2.append(_make_line(idx2, txt, st, et))
        idx2 += 1

    # Damaged input: Chorus 2 has only 1 crushed fallback line instead of 4
    input2 = [dict(l) for l in ref2[:6]]
    damaged_c2 = _make_line(7, "Lựa chọn buông", 27.0, 32.0)
    damaged_c2["_isWhisperFallback"] = True
    input2.append(damaged_c2)
    for l in ref2[10:]:
        input2.append(dict(l))

    wav2 = work_dir / "single_remix.wav"
    sf.write(str(wav2), audio2, sr)
    scenarios.append(
        {
            "key": "single_remix",
            "name": SCENARIO_LABELS["single_remix"],
            "audioPath": str(wav2),
            "referenceLines": ref2,
            "inputLines": input2,
            "nonVocalRegions": [[16.1, 24.1]],
            "runAcousticRepeat": True,
        }
    )

    # 3. mashup_2in1 (Mashup 2-in-1) — Song A (male F0=240Hz) -> transition -> Song B (female F0=340Hz)
    dur3 = 28.0
    audio3 = rng.normal(0.0, 0.005, int(dur3 * sr)).astype(np.float32)
    song_a = [
        ("Anh vẫn đứng đợi dưới mưa", 1.0, 3.2),
        ("Nghe thời gian trôi qua rất khẽ", 3.5, 5.8),
        ("Bao kỷ niệm xưa giờ ở đâu", 6.1, 8.4),
        ("Chờ một câu nói quay về", 8.7, 10.9),
    ]
    song_b = [
        ("Em bước đi giữa phố đông người", 14.0, 16.4),
        ("Ánh nắng chiều rơi trên vai áo", 16.7, 19.1),
        ("Quên hết ưu tư theo gió bay", 19.4, 21.8),
        ("Hát khúc ca mới cho ngày mai", 22.1, 24.6),
    ]
    ref3: List[Dict[str, Any]] = []
    idx3 = 1
    for txt, st, et in song_a:
        seg = _synth_vocal_segment(sr, et - st, f0_hz=240.0, seed=200 + idx3)
        audio3[int(st * sr) : int(st * sr) + len(seg)] += seg
        ref3.append(_make_line(idx3, txt, st, et, role="Nam", song_tag="song_a"))
        idx3 += 1
    for txt, st, et in song_b:
        seg = _synth_vocal_segment(sr, et - st, f0_hz=340.0, seed=300 + idx3)
        audio3[int(st * sr) : int(st * sr) + len(seg)] += seg
        ref3.append(_make_line(idx3, txt, st, et, role="Nữ", song_tag="song_b"))
        idx3 += 1

    wav3 = work_dir / "mashup_2in1.wav"
    sf.write(str(wav3), audio3, sr)
    scenarios.append(
        {
            "key": "mashup_2in1",
            "name": SCENARIO_LABELS["mashup_2in1"],
            "audioPath": str(wav3),
            "referenceLines": ref3,
            "inputLines": [dict(l) for l in ref3],
            "nonVocalRegions": [[11.0, 13.9]],
            "runAcousticRepeat": True,
            "runSectionMap": True,
            "stanzas": [
                {"label": "Bài A", "lines": [x[0] for x in song_a]},
                {"label": "Bài B", "lines": [x[0] for x in song_b]},
            ],
        }
    )

    # 4. edm_vocal_chop (EDM vocal-chop) — vocals + 8.0s EDM vocal-chop drop + injected hallucinations filtered by real guards
    dur4 = 28.0
    audio4 = rng.normal(0.0, 0.005, int(dur4 * sr)).astype(np.float32)
    edm_a = [
        ("Bầu trời đêm nay sáng muôn sao", 1.0, 3.2),
        ("Nhịp tim vang lên giữa không gian", 3.5, 5.7),
        ("Cùng hoà theo khúc nhạc đam mê", 6.0, 8.2),
        ("Bùng cháy lên ánh sáng rạng ngời", 8.5, 10.6),
    ]
    edm_b = [
        ("Vượt qua màn đêm tới bình minh", 20.0, 22.4),
        ("Cất tiếng hát vang mãi không dừng", 22.7, 25.2),
    ]
    ref4: List[Dict[str, Any]] = []
    idx4 = 1
    for txt, st, et in edm_a + edm_b:
        seg = _synth_vocal_segment(sr, et - st, f0_hz=310.0, amp=0.38, seed=400 + idx4)
        audio4[int(st * sr) : int(st * sr) + len(seg)] += seg
        ref4.append(_make_line(idx4, txt, st, et))
        idx4 += 1

    # Add short 0.16s vocal-chop blips every 0.65s inside the 8.0s EDM drop [11.2, 19.2]
    chop_t = 11.4
    while chop_t < 18.9:
        blip = _synth_vocal_segment(sr, 0.16, f0_hz=330.0, amp=0.22, seed=int(chop_t * 10))
        s0 = int(chop_t * sr)
        audio4[s0 : s0 + len(blip)] += blip
        chop_t += 0.65

    wav4 = work_dir / "edm_vocal_chop.wav"
    sf.write(str(wav4), audio4, sr)

    # Simulated ASR output containing both real lines + YouTube/loop hallucinations inside the EDM drop
    raw_asr4 = [dict(l) for l in ref4[:4]]
    raw_asr4.append(_make_line(5, "Đăng ký kênh để không bỏ lỡ những video hấp dẫn", 12.2, 14.8))
    raw_asr4.append(_make_line(6, "Hãy hãy hãy hãy hãy hãy", 15.8, 17.6))
    for l in ref4[4:]:
        raw_asr4.append(dict(l))

    scenarios.append(
        {
            "key": "edm_vocal_chop",
            "name": SCENARIO_LABELS["edm_vocal_chop"],
            "audioPath": str(wav4),
            "referenceLines": ref4,
            "inputLines": raw_asr4,
            "nonVocalRegions": [[11.2, 19.2]],
            "filterHallucinations": True,
        }
    )

    return scenarios


def _interval_overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def _token_jaccard(a: str, b: str) -> float:
    sa = set(acoustic_repeat_match.normalize_vi_simple(a).split())
    sb = set(acoustic_repeat_match.normalize_vi_simple(b).split())
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / float(len(sa | sb))


def _char_sim(a: str, b: str) -> float:
    na = acoustic_repeat_match.normalize_vi_simple(a)
    nb = acoustic_repeat_match.normalize_vi_simple(b)
    if not na or not nb:
        return 0.0
    return SequenceMatcher(None, na, nb).ratio()


def evaluate_scenario_metrics(
    pred_lines: List[Dict[str, Any]],
    ref_lines: List[Dict[str, Any]],
    non_vocal_regions: List[List[float]],
    rms_10ms: Optional[np.ndarray] = None,
    rms_hop_sec: float = 0.01,
) -> Dict[str, Any]:
    """Compute real `% câu khớp`, `gap > 1.5s`, and `hallucination` metrics."""
    has_rms = rms_10ms is not None and len(rms_10ms) > 0
    peak_rms = float(np.percentile(rms_10ms, 95)) if has_rms else 0.0
    active_th = peak_rms * 0.14

    def _rms_active_ratio(st: float, et: float) -> float:
        if not has_rms or peak_rms <= 1e-4 or et <= st:
            return 0.0
        i0 = max(0, min(len(rms_10ms) - 1, int(st / rms_hop_sec)))
        i1 = max(i0 + 1, min(len(rms_10ms), int(et / rms_hop_sec)))
        return float(np.mean(rms_10ms[i0:i1] >= active_th))

    def _has_real_vocal_energy(st: float, et: float) -> bool:
        if not has_rms:
            return True
        if peak_rms <= 1e-4 or et <= st:
            return False
        i0 = max(0, min(len(rms_10ms) - 1, int(st / rms_hop_sec)))
        i1 = max(i0 + 1, min(len(rms_10ms), int(et / rms_hop_sec)))
        seg_rms = rms_10ms[i0:i1]
        if len(seg_rms) == 0 or float(np.max(seg_rms)) <= 1e-4:
            return False
        return _rms_active_ratio(st, et) >= 0.05

    used_pred: set[int] = set()
    matched_ref = 0

    for r_line in ref_lines:
        r_txt = str(r_line.get("text") or "")
        r_st = float(r_line.get("startTime", 0.0))
        r_et = float(r_line.get("endTime", r_st))
        r_mid = 0.5 * (r_st + r_et)

        best_j: Optional[int] = None
        best_score = -1.0
        for j, p_line in enumerate(pred_lines):
            if j in used_pred:
                continue
            p_txt = str(p_line.get("text") or "")
            p_st = float(p_line.get("startTime", 0.0))
            p_et = float(p_line.get("endTime", p_st))
            p_mid = 0.5 * (p_st + p_et)

            ov = _interval_overlap(p_st, p_et, r_st - 0.65, r_et + 0.65)
            if ov <= 0.0 or abs(p_mid - r_mid) > 1.25:
                continue
            if not _has_real_vocal_energy(p_st, p_et):
                continue
            jac = _token_jaccard(r_txt, p_txt)
            csim = _char_sim(r_txt, p_txt)
            if jac >= 0.65 or csim >= 0.72:
                score = max(jac, csim) - 0.1 * abs(p_mid - r_mid)
                if score > best_score:
                    best_score = score
                    best_j = j

        if best_j is not None:
            used_pred.add(best_j)
            matched_ref += 1

    match_pct = round(100.0 * matched_ref / max(1, len(ref_lines)), 2)

    def _covered_by_non_vocal(st: float, et: float) -> bool:
        dur = max(0.05, et - st)
        ov = sum(_interval_overlap(st, et, float(nv[0]), float(nv[1])) for nv in non_vocal_regions)
        return ov >= 0.50 * dur

    # Gap > 1.5s check
    gaps_over_1_5s = 0
    sorted_pred = sorted(pred_lines, key=lambda l: float(l.get("startTime", 0.0)))
    for k in range(1, len(sorted_pred)):
        g_st = float(sorted_pred[k - 1].get("endTime", 0.0))
        g_et = float(sorted_pred[k].get("startTime", 0.0))
        if (g_et - g_st) > 1.5 and not _covered_by_non_vocal(g_st, g_et):
            has_ref_inside = any(
                _interval_overlap(float(r.get("startTime", 0.0)), float(r.get("endTime", 0.0)), g_st, g_et) > 0.35
                for r in ref_lines
            )
            if has_ref_inside or _rms_active_ratio(g_st, g_et) >= 0.45:
                gaps_over_1_5s += 1

    # Internal syllable gap > 1.5s check
    for p_line in sorted_pred:
        sylls = p_line.get("syllables") or []
        for si in range(1, len(sylls)):
            sg = float(sylls[si].get("startTime", 0.0)) - float(sylls[si - 1].get("endTime", 0.0))
            if sg > 1.5:
                gaps_over_1_5s += 1

    # Hallucinations check
    hallucinations = 0
    for j, p_line in enumerate(pred_lines):
        p_txt = str(p_line.get("text") or "")
        p_st = float(p_line.get("startTime", 0.0))
        p_et = float(p_line.get("endTime", p_st))
        if vocal_transcribe_align.is_hallucinated_segment(p_txt):
            hallucinations += 1
            continue
        if j in used_pred:
            continue
        if _covered_by_non_vocal(p_st, p_et):
            hallucinations += 1
            continue
        near_ref = any(
            _interval_overlap(p_st, p_et, float(r.get("startTime", 0.0)) - 2.0, float(r.get("endTime", 0.0)) + 2.0) > 0.0
            and _token_jaccard(p_txt, str(r.get("text") or "")) >= 0.30
            for r in ref_lines
        )
        if not near_ref:
            hallucinations += 1

    return {
        "matchPct": match_pct,
        "matchedLines": matched_ref,
        "referenceLines": len(ref_lines),
        "predictedLines": len(pred_lines),
        "gapsOver1_5s": gaps_over_1_5s,
        "hallucinations": hallucinations,
    }


def _filter_hallucinated_lines(
    lines: List[Dict[str, Any]],
    singing_regions: List[Tuple[float, float]],
) -> List[Dict[str, Any]]:
    kept: List[Dict[str, Any]] = []
    for line in lines:
        txt = str(line.get("text") or "")
        if vocal_transcribe_align.is_hallucinated_segment(txt):
            continue
        st = float(line.get("startTime", 0.0))
        et = float(line.get("endTime", st))
        if singing_regions:
            in_singing = any(_interval_overlap(st, et, r0 - 0.2, r1 + 0.2) > 0.25 for r0, r1 in singing_regions)
            if not in_singing:
                continue
        sylls = line.get("syllables") or []
        if sylls:
            cleaned_sylls, _ = vocal_transcribe_align.strip_word_repetition_runs(sylls, min_run=4)
            if not cleaned_sylls:
                continue
            line = dict(line)
            line["syllables"] = cleaned_sylls
            line["text"] = " ".join(str(s.get("text") or "") for s in cleaned_sylls)
        kept.append(line)
    return kept


def run_single_scenario(
    scenario: Dict[str, Any],
    work_dir: Path,
    ctc_engine: str,
    with_whisper: bool,
    daemon: Optional[DaemonRpcClient],
    min_match_pct: float,
    max_gaps: int,
    max_hallucinations: int,
    scorer_mode: str = "auto",
    joint_weights_json: Optional[str] = None,
) -> Dict[str, Any]:
    t0 = time.monotonic()
    key = str(scenario.get("key") or "unknown")
    name = str(scenario.get("name") or key)
    audio_path = Path(str(scenario["audioPath"])).resolve()
    ref_lines: List[Dict[str, Any]] = list(scenario.get("referenceLines") or [])
    non_vocal_regions: List[List[float]] = list(scenario.get("nonVocalRegions") or [])

    audio_16k = ctc_common.load_audio_mono_16k(audio_path)
    rms_10ms, rms_hop_sec = ctc_common.compute_vocal_rms_10ms(audio_16k, sr=16000)
    vta_rms, vta_times = vocal_transcribe_align.compute_vocal_band_rms(audio_16k, 16000, 160)
    singing_regions = vocal_transcribe_align.detect_singing_regions(vta_rms, vta_times)

    scen_dir = work_dir / f"out_{key}"
    scen_dir.mkdir(parents=True, exist_ok=True)
    input_json = scen_dir / "input_lines.json"
    repaired_json = scen_dir / "repaired_lines.json"
    aligned_json = scen_dir / "aligned_lines.json"

    working_lines: Optional[List[Dict[str, Any]]] = scenario.get("inputLines")
    if with_whisper or working_lines is None:
        whisper_out = scen_dir / "whisper_lines.json"
        model_name = str(scenario.get("whisperModel") or "small")
        if daemon is not None:
            daemon.call(
                "transcribe",
                {"vocals": str(audio_path), "output_json": str(whisper_out), "model": model_name, "cpu_threads": 4},
            )
            working_lines = json.loads(whisper_out.read_text(encoding="utf-8"))
        else:
            working_lines = vocal_transcribe_align.transcribe_and_align(
                vocals_path=audio_path,
                output_json=whisper_out,
                lyrics_json=None,
                model_name=model_name,
                prompt_hint="",
                cpu_threads=4,
            )

    if scenario.get("filterHallucinations") or with_whisper:
        working_lines = _filter_hallucinated_lines(working_lines, singing_regions)

    if scenario.get("runAcousticRepeat"):
        input_json.write_text(json.dumps(working_lines, ensure_ascii=False, indent=2), encoding="utf-8")
        if daemon is not None:
            daemon.call(
                "acoustic_repeat",
                {"vocals": str(audio_path), "lines_json": str(input_json), "output_json": str(repaired_json)},
            )
            working_lines = json.loads(repaired_json.read_text(encoding="utf-8"))
        else:
            working_lines, _ = acoustic_repeat_match.repair_repeated_choruses_via_acoustics(
                vocals_path=audio_path,
                lines_input=working_lines,
            )

    if scenario.get("runSectionMap") and scenario.get("stanzas"):
        smap_in = scen_dir / "section_map_in.json"
        smap_out = scen_dir / "section_map_out.json"
        smap_in.write_text(json.dumps({"stanzas": scenario["stanzas"]}, ensure_ascii=False), encoding="utf-8")
        if daemon is not None:
            daemon.call(
                "ctc_spot",
                {
                    "audio_path": str(audio_path),
                    "mode": "section-map",
                    "input_json": str(smap_in),
                    "output_json": str(smap_out),
                    "ctc_engine": ctc_engine,
                },
            )
        else:
            ctc_phrase_spotter.run_ctc_spot(
                audio_path=audio_path,
                mode="section-map",
                output_json=smap_out,
                input_json=smap_in,
                ctc_engine=ctc_engine,
            )

    input_json.write_text(json.dumps(working_lines, ensure_ascii=False, indent=2), encoding="utf-8")
    if daemon is not None:
        daemon.call(
            "ctc_align",
            {
                "vocals": str(audio_path),
                "lines_json": str(input_json),
                "output_json": str(aligned_json),
                "mode": "anchored",
                "ctc_engine": ctc_engine,
                "scorer_mode": scorer_mode,
                "joint_weights_json": joint_weights_json,
            },
        )
        pred_lines = json.loads(aligned_json.read_text(encoding="utf-8"))
    else:
        pred_lines = ctc_forced_align.run_ctc_forced_alignment(
            vocals_path=audio_path,
            lines_input=working_lines,
            output_json=aligned_json,
            mode="anchored",
            ctc_engine=ctc_engine,
            scorer_mode=scorer_mode,
            joint_weights_json=joint_weights_json,
        )

    metrics = evaluate_scenario_metrics(
        pred_lines=pred_lines,
        ref_lines=ref_lines,
        non_vocal_regions=non_vocal_regions,
        rms_10ms=rms_10ms,
        rms_hop_sec=rms_hop_sec,
    )
    onset_timing = compute_onset_timing_metrics(pred_lines=pred_lines, ref_lines=ref_lines)
    elapsed = round(time.monotonic() - t0, 2)
    passed = (
        metrics["matchPct"] >= min_match_pct
        and metrics["gapsOver1_5s"] <= max_gaps
        and metrics["hallucinations"] <= max_hallucinations
    )
    return {
        "key": key,
        "name": name,
        **metrics,
        "onsetTiming": onset_timing,
        "elapsedSec": elapsed,
        "passed": passed,
    }


def compute_onset_timing_metrics(
    pred_lines: List[Dict[str, Any]],
    ref_lines: List[Dict[str, Any]],
    max_match_sec: float = 0.50,
) -> Dict[str, Any]:
    """
    Quantitative syllable-level onset timing evaluator (Spec §4):
      - Overall MAE (ms), Median (p50 ms), Tail (p90 ms), signed Bias (ms)
      - % <= 30ms, % <= 50ms, % > 80ms, % > 100ms
      - Breakdown by 4 Vietnamese onset classes (0=fric, 1=stop, 2=son, 3=vow).
    """
    from acoustic_onsets import classify_vietnamese_onset
    from train_joint_scorer import flatten_syllables, normalize_word_text

    pred_s = flatten_syllables(pred_lines)
    ref_s = flatten_syllables(ref_lines)
    if not pred_s or not ref_s:
        return {"count": 0, "mae_ms": 0.0, "p50_ms": 0.0, "p90_ms": 0.0}

    ref_norm = [normalize_word_text(s.get("text")) for s in ref_s]
    ref_t = [float(s["startTime"]) for s in ref_s]
    used: set[int] = set()
    cursor = 0

    abs_errs: List[float] = []
    signed_errs: List[float] = []
    by_cls: Dict[int, List[float]] = {0: [], 1: [], 2: [], 3: []}

    for ps in pred_s:
        pn = normalize_word_text(ps.get("text"))
        pt = float(ps["startTime"])
        if not pn:
            continue
        while cursor < len(ref_s) and ref_t[cursor] < pt - max_match_sec - 0.15:
            cursor += 1
        best_ri = -1
        best_d = max_match_sec + 1.0
        for ri in range(cursor, min(len(ref_s), cursor + 24)):
            if ri in used:
                continue
            if ref_t[ri] > pt + max_match_sec + 0.15:
                break
            if ref_norm[ri] == pn:
                d = abs(ref_t[ri] - pt)
                if d <= max_match_sec and d < best_d:
                    best_d = d
                    best_ri = ri
        if best_ri >= 0:
            used.add(best_ri)
            err_ms = (pt - ref_t[best_ri]) * 1000.0
            a_err = abs(err_ms)
            abs_errs.append(a_err)
            signed_errs.append(err_ms)
            cid = int(ps.get("onsetClass", classify_vietnamese_onset(str(ps.get("text") or ""))))
            by_cls[max(0, min(3, cid))].append(a_err)

    if not abs_errs:
        return {"count": 0, "mae_ms": 0.0, "p50_ms": 0.0, "p90_ms": 0.0}

    arr = np.asarray(abs_errs, dtype=np.float64)
    s_arr = np.asarray(signed_errs, dtype=np.float64)
    cls_names = {0: "fric", 1: "stop", 2: "son", 3: "vow"}
    per_class = {}
    for cid in range(4):
        ca = np.asarray(by_cls[cid], dtype=np.float64)
        per_class[cls_names[cid]] = {
            "count": int(len(ca)),
            "mae_ms": round(float(np.mean(ca)), 2) if len(ca) else 0.0,
            "p50_ms": round(float(np.median(ca)), 2) if len(ca) else 0.0,
            "p90_ms": round(float(np.percentile(ca, 90)), 2) if len(ca) else 0.0,
            "pct_le_30ms": round(float(np.mean(ca <= 30.0) * 100.0), 2) if len(ca) else 0.0,
            "pct_le_50ms": round(float(np.mean(ca <= 50.0) * 100.0), 2) if len(ca) else 0.0,
        }

    return {
        "count": int(len(arr)),
        "mae_ms": round(float(np.mean(arr)), 2),
        "bias_ms": round(float(np.mean(s_arr)), 2),
        "p50_ms": round(float(np.median(arr)), 2),
        "p90_ms": round(float(np.percentile(arr, 90)), 2),
        "pct_le_30ms": round(float(np.mean(arr <= 30.0) * 100.0), 2),
        "pct_le_50ms": round(float(np.mean(arr <= 50.0) * 100.0), 2),
        "pct_gt_80ms": round(float(np.mean(arr > 80.0) * 100.0), 2),
        "pct_gt_100ms": round(float(np.mean(arr > 100.0) * 100.0), 2),
        "per_class": per_class,
    }


def run_ablation_benchmark(args: argparse.Namespace) -> Dict[str, Any]:
    """
    Run full 4-way Onset Refinement Ablation (Spec §4):
      1. CTC only
      2. CTC + Rule-based hiện tại
      3. CTC + Joint Scoring Viterbi (Pass 1 — no beat)
      4. CTC + Joint Scoring Viterbi (Pass 2 — with beat, gated rho > 0.35)
    """
    from joint_scorer import build_default_weights, load_joint_weights, load_teacher_priors
    from train_joint_scorer import (
        evaluate_records_with_mode,
        load_learning_dir_records,
        load_pipeline_db_records,
    )

    priors = load_teacher_priors(args.teacher_priors_json)
    weights_obj = load_joint_weights(args.joint_weights_json) or build_default_weights()

    records: List[Dict[str, Any]] = []
    audit: List[Dict[str, Any]] = []
    if args.ablation_learning_dir:
        extra_dirs = [Path(p) for p in (args.ablation_extra_features_dir or [])]
        l_recs, l_aud = load_learning_dir_records(Path(args.ablation_learning_dir), extra_features_dirs=extra_dirs, dedup_songs=True)
        records.extend(l_recs)
        audit.extend(l_aud)
    if args.ablation_pipeline_db:
        p_recs = load_pipeline_db_records(
            Path(args.ablation_pipeline_db),
            songs_per_genre=args.ablation_songs_per_genre,
            max_chunks_per_song=args.ablation_chunks_per_song,
            workers=args.ablation_workers,
            seed=args.ablation_seed,
        )
        records.extend(p_recs)

    if not records:
        return {"status": "error", "error": "No validated records loaded for ablation benchmark.", "audit": audit[:20]}

    modes = [
        ("ctc_only", "1. CTC only"),
        ("rules", "2. CTC + Rule-based"),
        ("joint_pass1", "3. Joint Viterbi (Pass 1)"),
        ("joint_pass2", "4. Joint Viterbi (Pass 2)"),
    ]
    ablation: Dict[str, Any] = {}
    for m_key, _label in modes:
        ablation[m_key] = evaluate_records_with_mode(records, m_key, priors, weights_obj=weights_obj)

    header = f"{'Chế độ':<26} | {'MAE(ms)':>7} | {'p50(ms)':>7} | {'p90(ms)':>7} | {'<=30ms':>7} | {'<=50ms':>7} | {'>80ms':>7} | {'>100ms':>7}"
    sep = "-" * len(header)
    print("\n=== 4-WAY ONSET ABLATION BENCHMARK ===")
    print(sep)
    print(header)
    print(sep)
    for m_key, label in modes:
        r = ablation[m_key]
        print(
            f"{label:<26} | {r['mae_ms']:>7.2f} | {r['p50_ms']:>7.2f} | {r['p90_ms']:>7.2f} | "
            f"{r['pct_le_30ms']:>6.2f}% | {r['pct_le_50ms']:>6.2f}% | "
            f"{r['pct_gt_80ms']:>6.2f}% | {r['pct_gt_100ms']:>6.2f}%"
        )
    print(sep)

    p2 = ablation["joint_pass2"]
    print("\n--- Per-4-Onset-Class Breakdown (Joint Viterbi Pass 2) ---")
    for cname in ("fric", "stop", "son", "vow"):
        c = p2["per_class"][cname]
        print(
            f"  {cname:<5} (n={c['count']:>5}): MAE={c['mae_ms']:>6.2f}ms | p50={c['p50_ms']:>6.2f}ms | "
            f"p90={c['p90_ms']:>6.2f}ms | <=30ms={c['pct_le_30ms']:>5.1f}% | <=50ms={c['pct_le_50ms']:>5.1f}%"
        )
    print(
        f"Rubato safety (rho <= 0.35): rubato_records={p2['rubato_records']}, "
        f"pass2_violations={p2['rubato_pass2_violations']} (target: 0)"
    )

    report = {
        "status": "success",
        "mode": "ablation_4way",
        "weightsSource": weights_obj.get("source"),
        "recordsCount": len(records),
        "uniqueSongGroups": len({r["group_key"] for r in records}),
        "ablation": ablation,
        "summary": {
            "passed": (
                p2["rubato_pass2_violations"] == 0
                and p2["mae_ms"] <= ablation["rules"]["mae_ms"]
            )
        },
    }
    if args.output_json:
        out_p = Path(args.output_json).resolve()
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def _print_summary_table(results: List[Dict[str, Any]], summary: Dict[str, Any]) -> None:
    header = f"{'Kịch bản':<18} | {'% câu khớp':>10} | {'gap > 1.5s':>10} | {'hallucination':>13} | {'Thời gian (s)':>13} | {'Kết quả':<8}"
    sep = "-" * len(header)
    print(sep)
    print(header)
    print(sep)
    for r in results:
        status_str = "PASS" if r["passed"] else "FAIL"
        print(
            f"{r['name']:<18} | {r['matchPct']:>9.2f}% | {r['gapsOver1_5s']:>10d} | {r['hallucinations']:>13d} | {r['elapsedSec']:>13.2f} | {status_str:<8}"
        )
    print(sep)
    overall_str = "PASS" if summary["passed"] else "FAIL"
    print(
        f"{'TỔNG HỢP':<18} | {summary['avgMatchPct']:>9.2f}% | {summary['totalGapsOver1_5s']:>10d} | {summary['totalHallucinations']:>13d} | {summary['totalElapsedSec']:>13.2f} | {overall_str:<8}"
    )
    print(sep)


def run_benchmark(args: argparse.Namespace) -> Dict[str, Any]:
    config_path = args.config or os.environ.get("KARASTUDIO_BENCHMARK_CONFIG")
    cleanup_dir: Optional[tempfile.TemporaryDirectory[str]] = None
    if args.work_dir:
        work_dir = Path(args.work_dir).resolve()
        work_dir.mkdir(parents=True, exist_ok=True)
    else:
        cleanup_dir = tempfile.TemporaryDirectory(prefix="karastudio_bench_")
        work_dir = Path(cleanup_dir.name)

    daemon: Optional[DaemonRpcClient] = None
    try:
        if config_path:
            cfg = json.loads(Path(config_path).read_text(encoding="utf-8-sig"))
            scenarios = list(cfg.get("scenarios") or cfg)
            mode = "config"
        else:
            scenarios = _build_synthetic_scenarios(work_dir)
            mode = "synthetic"

        if args.use_daemon:
            daemon = DaemonRpcClient()
            daemon.call("ping", {})

        results: List[Dict[str, Any]] = []
        for sc in scenarios:
            res = run_single_scenario(
                scenario=sc,
                work_dir=work_dir,
                ctc_engine=args.ctc_engine,
                with_whisper=args.with_whisper,
                daemon=daemon,
                min_match_pct=args.min_match_pct,
                max_gaps=args.max_gaps,
                max_hallucinations=args.max_hallucinations,
                scorer_mode=args.scorer_mode,
                joint_weights_json=args.joint_weights_json,
            )
            results.append(res)

        avg_match = round(sum(r["matchPct"] for r in results) / max(1, len(results)), 2)
        total_gaps = sum(int(r["gapsOver1_5s"]) for r in results)
        total_hall = sum(int(r["hallucinations"]) for r in results)
        total_time = round(sum(float(r["elapsedSec"]) for r in results), 2)
        all_passed = all(bool(r["passed"]) for r in results)

        summary = {
            "avgMatchPct": avg_match,
            "totalGapsOver1_5s": total_gaps,
            "totalHallucinations": total_hall,
            "totalElapsedSec": total_time,
            "passed": all_passed,
        }
        report = {
            "status": "success",
            "mode": mode,
            "ctcEngine": args.ctc_engine,
            "useDaemon": bool(args.use_daemon),
            "withWhisper": bool(args.with_whisper),
            "scenarios": results,
            "summary": summary,
        }

        _print_summary_table(results, summary)
        if args.output_json:
            out_p = Path(args.output_json).resolve()
            out_p.parent.mkdir(parents=True, exist_ok=True)
            out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        return report
    finally:
        if daemon is not None:
            daemon.close()
        ctc_common.unload_ctc_backend()
        if cleanup_dir is not None:
            cleanup_dir.cleanup()


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")

    parser = argparse.ArgumentParser(description="KaraStudio AI — 4-Scenario Regression Benchmark")
    parser.add_argument("--config", default=None, help="External JSON benchmark config path")
    parser.add_argument("--output-json", default=None, help="Output JSON report path")
    parser.add_argument("--work-dir", default=None, help="Working directory to preserve synthetic WAVs/outputs")
    parser.add_argument("--ctc-engine", choices=["auto", "wav2vec2_vi", "wav2vec2_en"], default="wav2vec2_vi")
    parser.add_argument("--with-whisper", action="store_true", help="Run Faster-Whisper ASR pass before CTC")
    parser.add_argument("--use-daemon", action="store_true", help="Route AI stages through ai_daemon.py JSON-RPC")
    parser.add_argument("--strict", action="store_true", help="Exit non-zero if any scenario fails thresholds")
    parser.add_argument("--min-match-pct", type=float, default=80.0, help="Minimum %% câu khớp threshold")
    parser.add_argument("--max-gaps", type=int, default=0, help="Maximum allowed gap > 1.5s count")
    parser.add_argument("--max-hallucinations", type=int, default=0, help="Maximum allowed hallucination count")
    parser.add_argument("--scorer-mode", choices=["auto", "joint", "rules", "off"], default="auto")
    parser.add_argument("--joint-weights-json", default=None, help="Optional path to joint_weights.json")
    parser.add_argument("--teacher-priors-json", default=None, help="Optional path to teacher_priors.json")
    parser.add_argument("--ablation-learning-dir", default=None, help="Run 4-way onset ablation on learning_data/")
    parser.add_argument("--ablation-extra-features-dir", action="append", default=[], help="Extra dir(s) with *_feats.npz + beat_grid.json")
    parser.add_argument("--ablation-pipeline-db", default=None, help="Run 4-way onset ablation on pipeline_state.sqlite")
    parser.add_argument("--ablation-songs-per-genre", type=int, default=6)
    parser.add_argument("--ablation-chunks-per-song", type=int, default=2)
    parser.add_argument("--ablation-workers", type=int, default=6)
    parser.add_argument("--ablation-seed", type=int, default=123)
    args = parser.parse_args()

    if args.ablation_learning_dir or args.ablation_pipeline_db:
        report = run_ablation_benchmark(args)
    else:
        report = run_benchmark(args)
    if args.strict and not report.get("summary", {}).get("passed", False):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
