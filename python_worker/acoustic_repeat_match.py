#!/usr/bin/env python3
"""
KaraStudio AI — Offline Acoustic Self-Similarity & DTW Repeated-Chorus Transfer Engine.
Finds clean, well-aligned choruses/stanzas in a song or Mashup and detects acoustic repeats
inside heavy-reverb/EDM/unmatched sections directly via 24-band vocal-formant log-STFT
cross-correlation + Sakoe-Chiba banded DTW (zero Whisper dependency, < 0.5s runtime).
"""

import argparse
import json
import os
import re
import sys
import unicodedata
from math import gcd
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from ctc_common import bootstrap_runtime_paths, load_audio_mono_16k  # noqa: E402

bootstrap_runtime_paths()

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import numpy as np  # noqa: E402


def normalize_vi_simple(text: str) -> str:
    s = unicodedata.normalize("NFD", (text or "").lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn").replace("đ", "d")
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return " ".join(s.split())


def token_jaccard(text_a: str, text_b: str) -> float:
    sa = set(normalize_vi_simple(text_a).split())
    sb = set(normalize_vi_simple(text_b).split())
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / float(len(sa | sb))


def extract_vocal_formant_features(audio_16k: np.ndarray, sr: int = 16000) -> Tuple[np.ndarray, float]:
    """
    Compute 50fps (20ms hop) 24-band vocal-formant (250Hz-3600Hz) z-normalized log-STFT
    features of shape (24, T) plus frame_sec (0.02s).
    """
    from scipy.signal import stft

    hop = int(sr * 0.02)  # 320 samples = 20ms
    nperseg = hop * 2  # 640 samples = 40ms
    f, _t, Z = stft(audio_16k.astype(np.float32), fs=sr, nperseg=nperseg, noverlap=nperseg - hop)
    mask = (f >= 250.0) & (f <= 3600.0)
    S = np.log1p(np.abs(Z[mask, :]) * 10.0).astype(np.float32)  # (bins, T)

    bins = S.shape[0]
    n_bands = 24
    edges = np.linspace(0, bins, n_bands + 1, dtype=int)
    feat = np.vstack([S[edges[i] : max(edges[i] + 1, edges[i + 1])].mean(axis=0) for i in range(n_bands)])
    # Zero-mean, unit-norm per frame so cosine similarity is a simple dot product
    feat = feat - feat.mean(axis=0, keepdims=True)
    norms = np.linalg.norm(feat, axis=0, keepdims=True) + 1e-6
    feat_unit = (feat / norms).astype(np.float32)
    return feat_unit, float(hop) / float(sr)


def banded_dtw_warp(
    query: np.ndarray,
    target: np.ndarray,
    band_radius: int = 55,
) -> Tuple[np.ndarray, float]:
    """
    Sakoe-Chiba banded DTW aligning query (D, L) onto target (D, M) where both are unit-norm.
    Returns (mapping[q_idx] -> target_idx, mean_cosine_similarity).
    """
    L = query.shape[1]
    M = target.shape[1]
    if L < 4 or M < 4:
        return np.linspace(0, max(0, M - 1), L), 0.0

    # Cosine similarity matrix (L, M)
    sim_mat = np.clip(query.T @ target, -1.0, 1.0)
    cost_mat = 1.0 - sim_mat

    INF = 1e12
    dp = np.full((L, M), INF, dtype=np.float64)
    ptr = np.zeros((L, M), dtype=np.int8)  # 0=diag, 1=up (repeat t), 2=left (repeat q)

    # Allow slight start slack (first ~1.0s of target)
    start_slack = min(M - 1, max(10, M - L))
    for j in range(start_slack + 1):
        dp[0, j] = cost_mat[0, j]

    slope = float(M) / float(max(1, L))
    for i in range(1, L):
        center = int(round(i * slope))
        j_lo = max(0, center - band_radius)
        j_hi = min(M - 1, center + band_radius)
        for j in range(j_lo, j_hi + 1):
            c_diag = dp[i - 1, j - 1] if j > 0 else INF
            c_up = dp[i - 1, j]
            c_left = dp[i, j - 1] if j > 0 else INF
            if c_diag <= c_up and c_diag <= c_left:
                dp[i, j] = cost_mat[i, j] + c_diag
                ptr[i, j] = 0
            elif c_up <= c_left:
                dp[i, j] = cost_mat[i, j] + c_up + 0.02
                ptr[i, j] = 1
            else:
                dp[i, j] = cost_mat[i, j] + c_left + 0.02
                ptr[i, j] = 2

    # Allow slight end slack
    end_lo = max(0, M - 1 - start_slack)
    best_j = int(end_lo + np.argmin(dp[L - 1, end_lo:]))
    if not np.isfinite(dp[L - 1, best_j]) or dp[L - 1, best_j] >= INF * 0.5:
        return np.linspace(0, max(0, M - 1), L), 0.0

    # Backtrack
    path_i = []
    path_j = []
    ci, cj = L - 1, best_j
    while ci > 0:
        path_i.append(ci)
        path_j.append(cj)
        move = ptr[ci, cj]
        if move == 0 and cj > 0:
            ci -= 1
            cj -= 1
        elif move == 1:
            ci -= 1
        elif cj > 0:
            cj -= 1
        else:
            ci -= 1
    path_i.append(0)
    path_j.append(cj)

    # Collapse path to monotonic mapping q_idx -> mean target_idx
    buckets: Dict[int, List[int]] = {}
    sims: List[float] = []
    for pi, pj in zip(path_i, path_j):
        buckets.setdefault(pi, []).append(pj)
        sims.append(float(sim_mat[pi, pj]))

    mapping = np.zeros(L, dtype=np.float32)
    last_v = float(cj)
    for qi in range(L):
        if qi in buckets:
            last_v = float(np.mean(buckets[qi]))
        mapping[qi] = last_v

    return mapping, float(np.mean(sims)) if sims else 0.0


def line_is_anomalous(line: Dict[str, Any]) -> bool:
    """Return True if a line is a raw Whisper fallback, severely stretched, or severely crushed."""
    if line.get("_isWhisperFallback"):
        return True
    st = float(line.get("startTime", 0.0))
    et = float(line.get("endTime", st))
    dur = max(0.0, et - st)
    words = [w for w in str(line.get("text") or "").split() if w]
    wc = max(1, len(words))
    sylls = line.get("syllables") or []
    # Severely stretched check: distinguish a natural slow-ballad final sustained note (e.g. "em về——"
    # held 3-6.5s at the end of a chorus) from genuinely bloated interior syllables or interlude leaks.
    if len(sylls) >= 3:
        body_st = float(sylls[0].get("startTime", st))
        body_et = float(sylls[-2].get("endTime", et))
        body_dur = max(0.0, body_et - body_st)
        last_dur = max(0.0, float(sylls[-1].get("endTime", et)) - float(sylls[-1].get("startTime", et)))
        if body_dur >= max(3.15, (wc - 1) * 0.68) or last_dur > 7.5:
            return True
    elif len(sylls) == 2:
        first_dur = max(0.0, float(sylls[0].get("endTime", st)) - float(sylls[0].get("startTime", st)))
        last_dur = max(0.0, float(sylls[-1].get("endTime", et)) - float(sylls[-1].get("startTime", et)))
        if first_dur >= 2.2 or last_dur > 7.5:
            return True
    else:
        if dur >= max(4.20, wc * 0.78):
            return True
    # Severely crushed (e.g., 4w line crammed into 0.34s)
    if wc >= 3 and dur < wc * 0.13:
        return True
    # Bridged across a wide internal pause/chop (>= 1.50s gap between adjacent syllables inside one line)
    for k in range(1, len(sylls)):
        if float(sylls[k].get("startTime", 0.0)) - float(sylls[k - 1].get("endTime", 0.0)) >= 1.50:
            return True
    return False


def build_clean_template_blocks(lines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Extract clean, well-aligned multi-line sections (>= 4 lines, >= 7.0s) as acoustic templates.
    Includes sliding chorus-sized windows (6-10 lines) inside longer continuous singing blocks.
    """
    if len(lines) < 4:
        return []

    # First collect contiguous runs of clean non-anomalous lines (gap <= 1.8s)
    runs: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    for l in lines:
        if line_is_anomalous(l):
            if len(cur) >= 4:
                runs.append(cur)
            cur = []
            continue
        if cur:
            gap = float(l.get("startTime", 0.0)) - float(cur[-1].get("endTime", 0.0))
            prev_tag = cur[-1].get("_songTag")
            cur_tag = l.get("_songTag")
            cross_song = bool(prev_tag and cur_tag and prev_tag != cur_tag)
            if gap > 1.8 or cross_song:
                if len(cur) >= 4:
                    runs.append(cur)
                cur = []
        cur.append(l)
    if len(cur) >= 4:
        runs.append(cur)

    templates: List[Dict[str, Any]] = []
    for run in runs:
        run_st = float(run[0]["startTime"])
        run_et = float(run[-1]["endTime"])
        run_dur = run_et - run_st
        if 7.0 <= run_dur <= 24.0 and len(run) >= 4:
            templates.append({"lines": run, "start": run_st, "end": run_et, "dur": run_dur})
        elif run_dur > 24.0:
            # Slice overlapping chorus-length sub-blocks (~12-18s)
            i = 0
            while i < len(run) - 3:
                j = i + 4
                while j < len(run) and (float(run[j]["endTime"]) - float(run[i]["startTime"])) < 16.5:
                    j += 1
                sub = run[i:j]
                sub_dur = float(sub[-1]["endTime"]) - float(sub[0]["startTime"])
                if len(sub) >= 4 and 8.0 <= sub_dur <= 22.0:
                    templates.append(
                        {
                            "lines": sub,
                            "start": float(sub[0]["startTime"]),
                            "end": float(sub[-1]["endTime"]),
                            "dur": sub_dur,
                        }
                    )
                i += max(2, len(sub) // 2)

    # Prefer longer, richer chorus blocks first
    templates.sort(key=lambda t: (len(t["lines"]), t["dur"]), reverse=True)
    return templates[:16]


def region_needs_repeat_repair(
    existing_lines: List[Dict[str, Any]],
    tpl_lines: List[Dict[str, Any]],
    t_start: float,
    t_end: float,
    rms_10ms: Optional[np.ndarray] = None,
    rms_hop_sec: float = 0.01,
    active_thresh: float = 0.0,
) -> Tuple[bool, List[Dict[str, Any]]]:
    """
    Decide whether target window [t_start, t_end] is missing lines, degraded, or anomalous
    relative to the clean acoustic template. Never overwrites an already-clean, different-lyrics
    section (e.g. Verse 2 / Outro sharing the same chord progression as Chorus 1) or already-good
    matching lines, and measures coverage against ACTIVE vocal time rather than trailing silence.
    """
    region_dur = max(0.5, t_end - t_start)
    # Measure active vocal span inside [t_start, t_end] so trailing instrumental silence NEVER
    # inflates max_gap or deflates coverage_ratio!
    active_dur = region_dur
    active_end = t_end
    if rms_10ms is not None and len(rms_10ms) > 0 and active_thresh > 0.0:
        r0 = max(0, min(len(rms_10ms) - 1, int(t_start / rms_hop_sec)))
        r1 = max(r0 + 1, min(len(rms_10ms), int(t_end / rms_hop_sec)))
        seg_rms = rms_10ms[r0:r1]
        active_idx = np.where(seg_rms >= active_thresh)[0]
        if len(active_idx) == 0:
            return False, []
        active_dur = max(0.5, float(len(active_idx)) * rms_hop_sec)
        active_end = min(t_end, (r0 + int(active_idx[-1]) + 1) * rms_hop_sec)

    overlapping: List[Dict[str, Any]] = []
    for l in existing_lines:
        ls = float(l.get("startTime", 0.0))
        le = float(l.get("endTime", ls))
        mid = 0.5 * (ls + le)
        # Protect a preceding line that clearly began before the repeat (its reverb tail will be trimmed cleanly)
        if ls < t_start - 0.55 and mid < t_start + 0.35:
            continue
        ov = min(t_end + 0.25, le) - max(t_start - 0.25, ls)
        if (t_start - 0.35 <= mid <= t_end + 0.35) or (ov >= 0.45 * max(0.2, le - ls)):
            overlapping.append(l)

    if not overlapping:
        return True, []

    official_lines = [l for l in overlapping if not l.get("_isWhisperFallback")]
    good_lines = [l for l in overlapping if not line_is_anomalous(l)]
    anomalous_count = len(overlapping) - len(good_lines)
    official_word_count = sum(len(str(l.get("text") or "").split()) for l in official_lines)

    # Compute total non-anomalous covered duration AND total verified-official duration inside [t_start, active_end]
    covered = 0.0
    for l in good_lines:
        ov = max(0.0, min(active_end, float(l["endTime"])) - max(t_start, float(l["startTime"])))
        covered += ov
    official_covered = 0.0
    for l in official_lines:
        ov = max(0.0, min(active_end, float(l["endTime"])) - max(t_start, float(l["startTime"])))
        official_covered += ov
    eff_span = max(0.5, active_end - t_start)
    coverage_ratio = covered / eff_span
    active_cov = covered / max(0.5, active_dur)
    official_cov_span = official_covered / eff_span
    official_cov_active = official_covered / max(0.5, active_dur)

    # Check whether existing lines already mostly match the SAME template lyrics
    tpl_text = " ".join(str(x.get("text") or "") for x in tpl_lines)
    ov_text = " ".join(str(x.get("text") or "") for x in overlapping)
    text_sim = token_jaccard(tpl_text, ov_text)

    # Check if there is a wide ACTIVE-VOCAL internal gap >= 1.15s among existing lines inside [t_start, active_end]
    # (Silent/instrumental breath pauses between Chorus 2 and Chorus 3 are NOT missing lyric holes!)
    def _active_gap_sec(g_st: float, g_et: float) -> float:
        raw_g = max(0.0, g_et - g_st)
        if raw_g < 0.4 or rms_10ms is None or len(rms_10ms) == 0 or active_thresh <= 0.0:
            return raw_g
        r0 = max(0, min(len(rms_10ms) - 1, int(g_st / rms_hop_sec)))
        r1 = max(r0 + 1, min(len(rms_10ms), int(g_et / rms_hop_sec)))
        seg_r = rms_10ms[r0:r1]
        return float(np.sum(seg_r >= active_thresh)) * rms_hop_sec

    ov_sorted = sorted(overlapping, key=lambda x: float(x["startTime"]))
    max_gap = _active_gap_sec(t_start, float(ov_sorted[0]["startTime"]))
    for k in range(1, len(ov_sorted)):
        max_gap = max(max_gap, _active_gap_sec(float(ov_sorted[k - 1]["endTime"]), float(ov_sorted[k]["startTime"])))
    max_gap = max(max_gap, _active_gap_sec(float(ov_sorted[-1]["endTime"]), active_end))

    # 1. If the target region is ALREADY clean, dense, and has >= as many good lines as template -> keep it!
    if anomalous_count == 0 and len(good_lines) >= len(tpl_lines) and coverage_ratio >= 0.72 and max_gap < 1.15:
        return False, overlapping

    # 2. Protect already-good matching chorus sections (e.g. DP already aligned the same chorus cleanly!)
    if anomalous_count == 0 and text_sim >= 0.50 and (coverage_ratio >= 0.68 or active_cov >= 0.75) and max_gap < 1.35:
        return False, overlapping

    # 3. Protect an already-verified, complete SAME-LYRICS official chorus (e.g. slow ballad with one
    #    dramatic held syllable) when NO line is a fallback, crushed, or internally gapped >= 1.50s!
    has_no_fallback = len(official_lines) == len(overlapping)
    has_structural_defect = False
    for l in official_lines:
        l_st = float(l.get("startTime", 0.0))
        l_et = float(l.get("endTime", l_st))
        l_wc = max(1, len([w for w in str(l.get("text") or "").split() if w]))
        if l_wc >= 3 and (l_et - l_st) < l_wc * 0.13:
            has_structural_defect = True
            break
        l_sylls = l.get("syllables") or []
        for sk in range(1, len(l_sylls)):
            if float(l_sylls[sk].get("startTime", 0.0)) - float(l_sylls[sk - 1].get("endTime", 0.0)) >= 1.50:
                has_structural_defect = True
                break
        if has_structural_defect:
            break
    if (
        has_no_fallback
        and not has_structural_defect
        and len(official_lines) >= max(2, len(tpl_lines) - 1)
        and text_sim >= 0.65
        and (official_cov_span >= 0.68 or official_cov_active >= 0.75)
        and max_gap < 1.35
    ):
        return False, overlapping

    # 4. CRITICAL: Protect a verified DIFFERENT-LYRICS official verse/outro that happens to share the
    #    same chord progression / melody as an earlier chorus! Uses official_covered (not good_lines) so
    #    slow sustained ballad outro lines (e.g. 10w held over 7.5s) are NEVER mistaken for errors!
    if (
        has_no_fallback
        and len(official_lines) >= 2
        and official_word_count >= 14
        and text_sim < 0.25
        and (official_cov_span >= 0.58 or official_cov_active >= 0.65)
    ):
        return False, overlapping

    # Repair when: missing lines, fallback lines, bloated/crushed lines, or big uncovered active gaps!
    needs_repair = (
        anomalous_count >= 1
        or len(good_lines) <= len(tpl_lines) - 2
        or coverage_ratio < 0.68
        or max_gap >= 1.20
    )
    return needs_repair, overlapping


def transfer_template_lines_via_dtw(
    tpl_lines: List[Dict[str, Any]],
    tpl_start: float,
    target_win_start: float,
    dtw_map: np.ndarray,
    frame_sec: float,
    Q: Optional[np.ndarray] = None,
    T_feat: Optional[np.ndarray] = None,
) -> List[Dict[str, Any]]:
    """Map every line & syllable from a clean template through the DTW frame warp onto the target repeat."""
    L = len(dtw_map)

    def warp_sec(t_orig: float) -> float:
        rel_f = (t_orig - tpl_start) / frame_sec
        idx = int(round(max(0.0, min(float(L - 1), rel_f))))
        return round(target_win_start + float(dtw_map[idx]) * frame_sec, 3)

    def local_line_sim(orig_st: float, orig_et: float) -> float:
        if Q is None or T_feat is None or L == 0 or T_feat.shape[1] == 0:
            return 1.0
        fa = max(0, min(L - 1, int(round((orig_st - tpl_start) / frame_sec))))
        fb = max(fa + 1, min(L, int(round((orig_et - tpl_start) / frame_sec))))
        t_max = T_feat.shape[1] - 1
        sims = []
        for qi in range(fa, fb):
            tj = int(round(max(0.0, min(float(t_max), float(dtw_map[qi])))))
            sims.append(float(np.dot(Q[:, qi], T_feat[:, tj])))
        return float(np.mean(sims)) if sims else 0.0

    transferred: List[Dict[str, Any]] = []
    for l in tpl_lines:
        orig_l_st = float(l["startTime"])
        orig_l_et = float(l["endTime"])
        l_st = warp_sec(orig_l_st)
        l_et = max(l_st + 0.25, warp_sec(orig_l_et))
        l_sim = local_line_sim(orig_l_st, orig_l_et)
        orig_sylls = l.get("syllables") or []
        new_sylls: List[Dict[str, Any]] = []
        if orig_sylls:
            for s in orig_sylls:
                s_st = warp_sec(float(s["startTime"]))
                s_et = max(s_st + 0.06, warp_sec(float(s["endTime"])))
                if new_sylls and s_st < new_sylls[-1]["startTime"] + 0.05:
                    s_st = round(new_sylls[-1]["startTime"] + 0.05, 3)
                if new_sylls and new_sylls[-1]["endTime"] > s_st:
                    new_sylls[-1]["endTime"] = round(s_st, 3)
                s_et = max(round(s_st + 0.06, 3), s_et)
                new_sylls.append(
                    {
                        "text": str(s["text"]),
                        "startTime": s_st,
                        "endTime": s_et,
                        "durationCs": max(5, int(round((s_et - s_st) * 100))),
                    }
                )
        else:
            words = [w for w in str(l.get("text") or "").split() if w]
            step = (l_et - l_st) / max(1, len(words))
            for k, w in enumerate(words):
                s_st = round(l_st + k * step, 3)
                s_et = round(l_st + (k + 1) * step, 3)
                new_sylls.append(
                    {
                        "text": w,
                        "startTime": s_st,
                        "endTime": max(round(s_st + 0.06, 3), s_et),
                        "durationCs": max(5, int(round(step * 100))),
                    }
                )
        if not new_sylls:
            continue
        transferred.append(
            {
                "lineIndex": len(transferred) + 1,
                "role": str(l.get("role") or "Nam"),
                "text": str(l.get("text") or " ".join(s["text"] for s in new_sylls)),
                "startTime": new_sylls[0]["startTime"],
                "endTime": new_sylls[-1]["endTime"],
                "syllables": new_sylls,
                "_transferredByAcousticDtw": True,
                "_lineDtwSim": round(l_sim, 4),
                "_origDur": round(max(0.15, orig_l_et - orig_l_st), 3),
            }
        )
    return transferred


def repair_repeated_choruses_via_acoustics(
    vocals_path: Path,
    lines_input: List[Dict[str, Any]],
    min_cos_sim: float = 0.38,
    min_z_score: float = 4.0,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Main Acoustic Self-Similarity + Banded DTW repair routine.
    Returns (updated_lines, repair_events).
    """
    if len(lines_input) < 5:
        return lines_input, []

    audio = load_audio_mono_16k(vocals_path)
    sr = 16000

    feat, frame_sec = extract_vocal_formant_features(audio, sr)
    T = feat.shape[1]

    # Compute 10ms vocal RMS envelope so DTW never copies lyrics onto instrumental silence/outros!
    rms_hop = max(1, int(sr * 0.01))
    rms_win = max(rms_hop, int(sr * 0.025))
    n_rms = max(1, (len(audio) - rms_win) // rms_hop + 1)
    rms_10ms = np.zeros(n_rms, dtype=np.float32)
    for ri in range(n_rms):
        s0 = ri * rms_hop
        seg_a = audio[s0 : s0 + rms_win]
        rms_10ms[ri] = float(np.sqrt(np.mean(seg_a * seg_a))) if len(seg_a) > 0 else 0.0
    rms_hop_sec = rms_hop / float(sr)
    track_p95 = float(np.percentile(rms_10ms, 95)) if len(rms_10ms) > 0 else 0.0
    active_thresh = track_p95 * 0.14

    def _line_has_vocal_energy(st_s: float, et_s: float) -> bool:
        if track_p95 <= 1e-6 or len(rms_10ms) == 0:
            return True
        r0 = max(0, min(len(rms_10ms) - 1, int(st_s / rms_hop_sec)))
        r1 = max(r0 + 1, min(len(rms_10ms), int(et_s / rms_hop_sec)))
        seg_r = rms_10ms[r0:r1]
        p85 = float(np.percentile(seg_r, 85))
        act_frac = float(np.mean(seg_r >= active_thresh))
        return p85 >= track_p95 * 0.16 and act_frac >= 0.22

    working_lines = [dict(l) for l in lines_input]
    templates = build_clean_template_blocks(working_lines)
    if not templates:
        return working_lines, []

    repaired_spans: List[Tuple[float, float]] = []
    repair_events: List[Dict[str, Any]] = []

    stride = 5  # 100ms stride for coarse search
    for tpl in templates:
        q0 = max(0, min(T - 1, int(round(tpl["start"] / frame_sec))))
        q1 = max(q0 + 10, min(T, int(round(tpl["end"] / frame_sec))))
        L = q1 - q0
        if L < 250 or L >= T - 100:
            continue
        Q = feat[:, q0:q1]  # (24, L)

        # Fast vectorized coarse scan across the full track (excludes self +/- max(12s, 0.85*dur))
        excl_frames = int(max(12.0, tpl["dur"] * 0.85) / frame_sec)
        positions = list(range(0, T - L, stride))
        if len(positions) < 10:
            continue

        scores = np.full(len(positions), -1.0, dtype=np.float32)
        valid_mask = np.zeros(len(positions), dtype=bool)
        for idx_p, pos in enumerate(positions):
            if abs(pos - q0) < excl_frames:
                continue
            seg = feat[:, pos : pos + L]
            scores[idx_p] = float(np.mean(np.sum(Q * seg, axis=0)))
            valid_mask[idx_p] = True

        valid_scores = scores[valid_mask]
        if len(valid_scores) < 10:
            continue
        med = float(np.median(valid_scores))
        mad = float(np.median(np.abs(valid_scores - med))) * 1.4826 + 1e-4

        # Extract top non-overlapping peaks above threshold
        cand_indices = np.where(valid_mask & (scores >= min_cos_sim))[0]
        if len(cand_indices) == 0:
            continue
        cand_order = cand_indices[np.argsort(scores[cand_indices])[::-1]]

        picked_peaks: List[Tuple[int, float, float]] = []
        for idx_p in cand_order:
            pos = positions[int(idx_p)]
            sim_val = float(scores[int(idx_p)])
            z_val = (sim_val - med) / mad
            if z_val < min_z_score:
                break
            if any(abs(pos - p_pos) < int(L * 0.75) for p_pos, _, _ in picked_peaks):
                continue
            picked_peaks.append((pos, sim_val, z_val))
            if len(picked_peaks) >= 3:
                break

        for pos, coarse_sim, z_val in picked_peaks:
            cand_st = pos * frame_sec
            cand_et = (pos + L) * frame_sec
            # Skip only if the vast majority (> 70%) of this candidate window was already repaired;
            # partial overlaps (e.g. a second template extending into an unrepaired chorus outro!)
            # are trimmed to their unrepaired tail after DTW warping below.
            if any(
                (min(cand_et, rs_e) - max(cand_st, rs_s)) > 0.70 * max(0.5, cand_et - cand_st)
                for rs_s, rs_e in repaired_spans
            ):
                continue

            needs_repair, overlapping = region_needs_repeat_repair(
                working_lines,
                tpl["lines"],
                cand_st,
                cand_et,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                active_thresh=active_thresh,
            )
            if not needs_repair:
                continue

            # Fine tempo-adaptive banded DTW refinement (+/- 1.2s pad)
            pad_f = int(1.2 / frame_sec)
            t0 = max(0, pos - pad_f)
            t1 = min(T, pos + L + pad_f)
            dtw_map, dtw_sim = banded_dtw_warp(Q, feat[:, t0:t1], band_radius=60)
            if dtw_sim < max(min_cos_sim, coarse_sim - 0.03):
                continue

            new_lines = transfer_template_lines_via_dtw(
                tpl["lines"], tpl["start"], t0 * frame_sec, dtw_map, frame_sec, Q=Q, T_feat=feat[:, t0:t1]
            )
            if not new_lines:
                continue

            # Per-line Vocal Energy + Adaptive Core-Relative DTW Cosine Gate + Contiguous Run Extraction:
            # Prevents a partial repeat (e.g. Verse 1 tail + Chorus 1 matching Chorus 2 tail + Chorus 3,
            # or a Chorus followed by an English EDM drop!) from copying non-repeating leading/trailing
            # lines onto different lyrics or silence — even when an outermost edge line barely exceeds 0.36
            # while an adjacent line drops to 0.20!
            line_sims = [float(nl.get("_lineDtwSim", 1.0)) for nl in new_lines]
            if line_sims:
                med_sim = float(np.median(line_sims))
                above_med = [s for s in line_sims if s >= med_sim]
                core_sim = max(float(np.percentile(line_sims, 75)), float(np.mean(above_med)))
            else:
                core_sim = min_cos_sim
            # Tighten core-relative cliff when chorus core matches strongly (core_sim >= 0.78)
            # so a wordless vowel ad-lib bridge cannot ride along with a clean chorus suffix.
            core_margin = 0.26 if core_sim >= 0.78 else 0.30
            line_min_sim = max(0.36, min_cos_sim - 0.02, core_sim - core_margin)
            bridge_min_sim = max(0.36, line_min_sim - 0.10)

            ov_good = [l for l in overlapping if not line_is_anomalous(l)]
            ov_anomalous_count = len(overlapping) - len(ov_good)
            ov_official = [l for l in overlapping if not l.get("_isWhisperFallback")]
            tpl_text_all = " ".join(str(x.get("text") or "") for x in tpl["lines"])
            ov_text_all = " ".join(str(x.get("text") or "") for x in overlapping)
            ov_text_sim = token_jaccard(tpl_text_all, ov_text_all)
            has_clean_matching_core = (
                ov_anomalous_count == 0
                and len(ov_official) >= 2
                and ov_text_sim >= 0.50
            )
            should_trim_unbacked_edges = (
                has_clean_matching_core
                or core_sim >= 0.78
                or ov_text_sim >= 0.45
            )

            def _clashes_with_clean_different_official(nl: Dict[str, Any], sim_v: float) -> bool:
                if sim_v >= 0.82:
                    return False
                ns = float(nl["startTime"])
                ne = float(nl["endTime"])
                ntxt = str(nl.get("text") or "")
                for ex in working_lines:
                    if ex.get("_isWhisperFallback") or line_is_anomalous(ex):
                        continue
                    es = float(ex.get("startTime", 0.0))
                    ee = float(ex.get("endTime", es))
                    if ee <= ns or es >= ne:
                        continue
                    ov = min(ne, ee) - max(ns, es)
                    if ov >= 0.45 * max(0.25, min(ne - ns, ee - es)):
                        if token_jaccard(ntxt, str(ex.get("text") or "")) < 0.25:
                            return True
                return False

            def _has_natural_warp_ratio(nl: Dict[str, Any]) -> bool:
                orig_d = max(0.25, float(nl.get("_origDur", 1.0)))
                warped_d = max(0.06, float(nl["endTime"]) - float(nl["startTime"]))
                ratio = warped_d / orig_d
                return 0.45 <= ratio <= 1.90

            strict_ok = [
                (
                    line_sims[idx_l] >= line_min_sim
                    and _line_has_vocal_energy(float(nl["startTime"]), float(nl["endTime"]))
                    and _has_natural_warp_ratio(nl)
                    and not _clashes_with_clean_different_official(nl, line_sims[idx_l])
                )
                for idx_l, nl in enumerate(new_lines)
            ]
            # Allow a single-line interior vocal ornament dip ONLY when flanked on BOTH sides by strong matches
            valid_mask_lines = list(strict_ok)
            for idx_l in range(1, len(new_lines) - 1):
                if (
                    not valid_mask_lines[idx_l]
                    and strict_ok[idx_l - 1]
                    and strict_ok[idx_l + 1]
                    and line_sims[idx_l] >= bridge_min_sim
                    and _line_has_vocal_energy(float(new_lines[idx_l]["startTime"]), float(new_lines[idx_l]["endTime"]))
                ):
                    valid_mask_lines[idx_l] = True

            # Extract the highest-similarity contiguous valid run [best_lo..best_hi]
            best_run: Optional[Tuple[int, int, float]] = None
            run_lo = -1
            for idx_l, is_v in enumerate(valid_mask_lines + [False]):
                if is_v:
                    if run_lo < 0:
                        run_lo = idx_l
                elif run_lo >= 0:
                    run_hi = idx_l - 1
                    run_len = run_hi - run_lo + 1
                    run_score = sum(line_sims[run_lo : run_hi + 1])
                    if run_len >= 2 and (best_run is None or run_score > best_run[2]):
                        best_run = (run_lo, run_hi, run_score)
                    run_lo = -1

            if best_run is None:
                continue
            b_lo, b_hi, _ = best_run
            trimmed_any = (b_lo > 0) or (b_hi < len(new_lines) - 1)
            new_lines = new_lines[b_lo : b_hi + 1]
            if should_trim_unbacked_edges and new_lines:
                edge_min_sim = max(0.64, core_sim - 0.20)

                def _is_backed_by_existing(nl_item: Dict[str, Any]) -> bool:
                    ns = float(nl_item["startTime"])
                    ne = float(nl_item["endTime"])
                    ntxt = str(nl_item.get("text") or "")
                    for ex in working_lines:
                        if ex.get("_isWhisperFallback") or line_is_anomalous(ex):
                            continue
                        es = float(ex.get("startTime", 0.0))
                        ee = float(ex.get("endTime", es))
                        if (min(ne, ee) - max(ns, es)) >= 0.25 and token_jaccard(ntxt, str(ex.get("text") or "")) >= 0.25:
                            return True
                    return False

                while new_lines and float(new_lines[0].get("_lineDtwSim", 1.0)) < edge_min_sim and not _is_backed_by_existing(new_lines[0]):
                    new_lines.pop(0)
                    trimmed_any = True
                while new_lines and float(new_lines[-1].get("_lineDtwSim", 1.0)) < edge_min_sim and not _is_backed_by_existing(new_lines[-1]):
                    new_lines.pop()
                    trimmed_any = True

            min_kept_lines = 2 if len(tpl["lines"]) <= 4 else 3
            if len(new_lines) < min_kept_lines:
                continue
            if float(new_lines[-1]["endTime"]) - float(new_lines[0]["startTime"]) < 3.2:
                continue

            # If part of this template overlaps an earlier repaired span (e.g. chorus outro extension),
            # drop ONLY the already-repaired prefix/suffix lines so we never re-overwrite an earlier
            # repair while still rescuing the unrepaired tail!
            def _in_repaired_span(nl: Dict[str, Any]) -> bool:
                mid_t = 0.5 * (float(nl["startTime"]) + float(nl["endTime"]))
                return any(rs_s - 0.15 <= mid_t <= rs_e + 0.15 for rs_s, rs_e in repaired_spans)

            while new_lines and _in_repaired_span(new_lines[0]):
                new_lines.pop(0)
                trimmed_any = True
            while new_lines and _in_repaired_span(new_lines[-1]):
                new_lines.pop()
                trimmed_any = True
            if len(new_lines) < 2 or float(new_lines[-1]["endTime"]) - float(new_lines[0]["startTime"]) < 2.2:
                continue

            rep_st = float(new_lines[0]["startTime"])
            rep_et = float(new_lines[-1]["endTime"])
            if any(
                (min(rep_et, rs_e) - max(rep_st, rs_s)) > 0.35 * max(0.5, rep_et - rep_st)
                for rs_s, rs_e in repaired_spans
            ):
                continue

            # If edge lines were trimmed (e.g. non-repeating Verse tail or DJ drop stripped!), or when
            # overlapping already had matching official/text coverage, re-verify that [rep_st, rep_et] STILL needs repair!
            if trimmed_any or has_clean_matching_core or ov_text_sim >= 0.45:
                sub_needs, overlapping = region_needs_repeat_repair(
                    working_lines,
                    new_lines,
                    rep_st,
                    rep_et,
                    rms_10ms=rms_10ms,
                    rms_hop_sec=rms_hop_sec,
                    active_thresh=active_thresh,
                )
                if not sub_needs:
                    continue

            for nl in new_lines:
                nl.pop("_lineDtwSim", None)

            # Remove overlapped broken/incomplete lines inside [rep_st, rep_et] while keeping clean neighbors
            ov_ids = {id(x) for x in overlapping}
            first_new_text = str(new_lines[0].get("text") or "")
            last_new_text = str(new_lines[-1].get("text") or "")

            def _is_boundary_dup(a_txt: str, b_txt: str) -> bool:
                if token_jaccard(a_txt, b_txt) >= 0.45:
                    return True
                ta = set(normalize_vi_simple(a_txt).split())
                tb = set(normalize_vi_simple(b_txt).split())
                if not ta or not tb:
                    return False
                min_len = min(len(ta), len(tb))
                return min_len >= 3 and (len(ta & tb) / float(min_len)) >= 0.65

            kept: List[Dict[str, Any]] = []
            for ex in working_lines:
                if id(ex) in ov_ids:
                    continue
                es = float(ex.get("startTime", 0.0))
                ee = float(ex.get("endTime", es))
                ex_txt = str(ex.get("text") or "")
                # If an immediately preceding line stretched into rep_st (like #70 02:48.05-02:51.50),
                # drop it if it is actually a leading-stretched duplicate of new_lines[0], otherwise
                # compress/trim its end cleanly WITHOUT EVER dropping trailing words!
                if es < rep_st - 0.25 and ee > rep_st - 0.04:
                    if _is_boundary_dup(ex_txt, first_new_text):
                        continue
                    ex_copy = dict(ex)
                    orig_span = max(0.3, ee - es)
                    trim_end = round(max(es + 0.45, rep_st - 0.06), 3)
                    new_span = max(0.35, trim_end - es)
                    scale = min(1.0, new_span / orig_span)
                    ex_copy["endTime"] = trim_end
                    if ex_copy.get("syllables"):
                        tr_sylls = []
                        n_s = len(ex_copy["syllables"])
                        for si, s in enumerate(ex_copy["syllables"]):
                            sc = dict(s)
                            rel_st = max(0.0, float(sc["startTime"]) - es) * scale
                            rel_et = max(rel_st + 0.05, (float(sc["endTime"]) - es) * scale)
                            st_v = round(es + rel_st, 3)
                            et_v = round(min(trim_end, es + rel_et), 3)
                            if tr_sylls and st_v < tr_sylls[-1]["startTime"] + 0.05:
                                st_v = round(tr_sylls[-1]["startTime"] + 0.05, 3)
                            if tr_sylls and tr_sylls[-1]["endTime"] > st_v:
                                tr_sylls[-1]["endTime"] = st_v
                                tr_sylls[-1]["durationCs"] = max(5, int(round((tr_sylls[-1]["endTime"] - tr_sylls[-1]["startTime"]) * 100)))
                            if si == n_s - 1:
                                et_v = max(round(st_v + 0.06, 3), trim_end)
                            else:
                                et_v = max(round(st_v + 0.05, 3), min(trim_end, et_v))
                            sc["startTime"] = st_v
                            sc["endTime"] = et_v
                            sc["durationCs"] = max(5, int(round((et_v - st_v) * 100)))
                            tr_sylls.append(sc)
                        if tr_sylls:
                            ex_copy["syllables"] = tr_sylls
                            ex_copy["endTime"] = tr_sylls[-1]["endTime"]
                    kept.append(ex_copy)
                    continue
                # Drop any remaining partial overlap fully inside [rep_st, rep_et] or trailing duplicate of new_lines[-1]
                if es < rep_et + 0.15 and ee > rep_et - 0.25 and _is_boundary_dup(ex_txt, last_new_text):
                    continue
                if (min(rep_et + 0.15, ee) - max(rep_st - 0.15, es)) > 0.35 * max(0.2, ee - es):
                    continue
                kept.append(ex)

            working_lines = kept + new_lines
            working_lines.sort(key=lambda x: float(x.get("startTime", 0.0)))
            repaired_spans.append((rep_st, rep_et))
            repair_events.append(
                {
                    "templateStart": round(tpl["start"], 2),
                    "templateEnd": round(tpl["end"], 2),
                    "targetStart": round(rep_st, 2),
                    "targetEnd": round(rep_et, 2),
                    "lineCount": len(new_lines),
                    "coarseSim": round(coarse_sim, 4),
                    "dtwSim": round(dtw_sim, 4),
                    "zScore": round(z_val, 2),
                }
            )

    for idx, l in enumerate(working_lines):
        l["lineIndex"] = idx + 1
        l.pop("_origDur", None)
        l.pop("_songTag", None)
    return working_lines, repair_events


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="KaraStudio AI — Acoustic DTW Repeated-Chorus Matcher")
    parser.add_argument("--vocals", required=True, help="Path to vocals_dry.wav or vocals.wav")
    parser.add_argument("--lines-json", required=True, help="Path to current aligned lines JSON")
    parser.add_argument("--output-json", required=True, help="Path to output repaired lines JSON")
    parser.add_argument("--min-sim", type=float, default=0.38, help="Minimum cosine similarity threshold")
    parser.add_argument("--min-z", type=float, default=4.0, help="Minimum z-score above track background")
    return parser


def run_acoustic_repeat(
    vocals_path: Union[Path, str],
    output_json: Union[Path, str],
    lines_json: Optional[Union[Path, str]] = None,
    lines_input: Optional[List[Dict[str, Any]]] = None,
    min_sim: float = 0.38,
    min_z: float = 4.0,
) -> Dict[str, Any]:
    vocals = Path(vocals_path).resolve()
    if not vocals.exists():
        raise FileNotFoundError(f"Missing vocals file: {vocals}")

    if lines_input is not None:
        lines_in = list(lines_input)
    elif lines_json is not None:
        lines_p = Path(lines_json).resolve()
        if not lines_p.exists():
            raise FileNotFoundError(f"Missing lines JSON: {lines_p}")
        lines_in = json.loads(lines_p.read_text(encoding="utf-8-sig"))
    else:
        raise ValueError("Either lines_json or lines_input must be provided")

    repaired, events = repair_repeated_choruses_via_acoustics(
        vocals_path=vocals,
        lines_input=lines_in,
        min_cos_sim=float(min_sim),
        min_z_score=float(min_z),
    )
    out_path = Path(output_json).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(repaired, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "status": "success",
        "repairedEvents": events,
        "lineCount": len(repaired),
        "output": str(out_path),
    }


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    vocals_path = Path(args.vocals).resolve()
    lines_path = Path(args.lines_json).resolve()
    if not vocals_path.exists() or not lines_path.exists():
        print(json.dumps({"status": "error", "error": "Missing vocals or lines JSON"}), flush=True)
        return 1

    try:
        res = run_acoustic_repeat(
            vocals_path=vocals_path,
            output_json=Path(args.output_json).resolve(),
            lines_json=lines_path,
            min_sim=args.min_sim,
            min_z=args.min_z,
        )
        print(
            json.dumps(
                {
                    "status": "success",
                    "repairedEvents": res["repairedEvents"],
                    "lineCount": res["lineCount"],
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
