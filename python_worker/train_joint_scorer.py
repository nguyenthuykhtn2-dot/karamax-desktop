#!/usr/bin/env python3
"""
KaraStudio AI — Joint Scoring Viterbi Weight Trainer (`train_joint_scorer.py`)
===============================================================================
Trains the compact 84-dim `joint_weights.json` (< 10 KB) for the 2-Pass Joint
Scoring Viterbi onset refinement engine (`joint_scorer.py`) using:
  - Exact Listwise Softmax + L2 Regularization (`scipy.optimize.minimize`, L-BFGS-B)
    with analytical gradients and [35ms, 60ms] ambiguity-zone masking.
  - Strict Anti-Leakage Deduplication & GroupKFold by normalized `songTitle` /
    `work_key` / `session_id` (NEVER by file `id`), preventing duplicated songs
    from leaking across train/validation splits.
  - Audio-Label Sanity Validator (duration coherence + vocal-energy overlap >= 0.65
    + landmark proximity check), catching cross-song session mismatches such as
    `session_1796030338044_7p314`.
  - Multi-source support:
      1) `--learning-dir` (`gold_dataset/` + `teacher_dataset/` with `*_feats.npz`
         + `*_beat_grid.json` or live WAVs, plus optional `--extra-features-dir`).
      2) `--pipeline-db` (`data/pipeline_state.sqlite` real vocal FLACs + real mix
         Ellis beat grids + ElevenLabs Scribe word timestamps across all 7 VN genres,
         with either `--use-real-ctc` or empirically calibrated CTC priors).

Runs 100% on CPU (`CUDA_VISIBLE_DEVICES=""` safe) in seconds to minutes.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import re
import sqlite3
import sys
import time
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
from scipy.optimize import minimize

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from acoustic_onsets import (
    classify_vietnamese_onset,
    extract_vocal_acoustic_features,
)
from beat_grid import extract_beat_grid
from joint_scorer import (
    DEFAULT_RHO_THRESHOLD,
    DEFAULT_WEIGHTS_PATH,
    FEATURE_NAMES,
    FEATURE_VERSION,
    NUM_FEATURES,
    build_default_weights,
    compute_beat_lock_params,
    extract_joint_candidates_and_features,
    load_compact_features_npz,
    load_teacher_priors,
    prepare_acoustic_cache,
    refine_lines_joint_viterbi,
)

# ---------------------------------------------------------------------------
# 1. Anti-Leakage Normalization, Deduplication & Audio-Label Sanity Validator
# ---------------------------------------------------------------------------

_TITLE_NOISE_RE = re.compile(
    r"\b(karaoke|beat|official|mv|visualizer|lyrics?|lyric|hd|4k|full|audio|"
    r"video|remix|nonstop|version|ver|v\d+|tone\s+nam|tone\s+nu|lsx|202\d)\b",
    flags=re.IGNORECASE,
)


def extract_session_id(path_str: Any) -> str:
    """Extract `session_<id>` token from a vocals/audio path if present."""
    m = re.search(r"session_[a-zA-Z0-9_-]+", str(path_str or ""))
    return m.group(0) if m else ""


def normalize_song_group_key(
    song_title: Any = "",
    work_key: Any = "",
    vocals_path: Any = "",
) -> str:
    """
    Canonical song identity key for anti-leakage deduplication and GroupKFold.
    NEVER uses record `id`; collapses duplicate runs of the same song title
    (even with different suffixes/run hashes) into a single group key.
    """
    wk = str(work_key or "").strip().lower()
    if wk:
        return f"wk:{wk}"

    raw = str(song_title or "").strip()
    if not raw:
        sid = extract_session_id(vocals_path)
        return f"sid:{sid}" if sid else "unknown"

    s = unicodedata.normalize("NFKD", raw.lower())
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.replace("đ", "d")
    s = re.sub(r"\.[a-z0-9]{2,5}$", " ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    # Keep core tokens so near-identical titles (e.g. truncated vs full) map together
    cleaned = _TITLE_NOISE_RE.sub(" ", s)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    core = cleaned if len(cleaned) >= 6 else s
    # Use first 6 significant words (handles truncated YouTube titles cleanly)
    toks = core.split()[:6]
    return "title:" + "_".join(toks) if toks else "unknown"


def normalize_word_text(text: Any) -> str:
    s = unicodedata.normalize("NFC", str(text or "").strip().lower())
    return re.sub(r"[^\w]+", "", s)


def flatten_syllables(lines: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for li, ln in enumerate(lines or []):
        for wi, s in enumerate(ln.get("syllables") or []):
            if s.get("startTime") is None:
                continue
            item = dict(s)
            item["_line_idx"] = li
            item["_word_idx"] = wi
            out.append(item)
    return out


def validate_audio_label_pair(
    acoustic_feats: Dict[str, Any],
    target_lines: Sequence[Dict[str, Any]],
    meta_duration_sec: float = 0.0,
    min_vocal_overlap: float = 0.65,
    min_landmark_proximity: float = 0.35,
) -> Tuple[bool, str, Dict[str, float]]:
    """
    Audio-Label Sanity Validator (prevents cross-song session pairing bugs like
    `session_1796030338044_7p314` shared between two different songs).

    Checks:
      1) Duration coherence between audio features, metadata duration, and label span.
      2) Vocal loudness energy overlap (`L >= top - 28 dB`) on labeled syllables >= 65%.
      3) Fraction of labeled onsets within +/-140ms of any acoustic landmark >= 35%.
    """
    acache = prepare_acoustic_cache(acoustic_feats)
    L: np.ndarray = acache["L"]
    top: float = float(acache["top"])
    hop_sec: float = float(acache["hop_sec"])
    n_f: int = int(acache["n_frames"])
    audio_dur: float = float(acache["duration"])
    lm_times: np.ndarray = acache["lm_times"]

    sylls = flatten_syllables(target_lines)
    if len(sylls) < 4 or n_f < 20 or audio_dur < 1.0:
        return False, "insufficient_syllables_or_audio", {"audio_dur": audio_dur, "n_sylls": float(len(sylls))}

    max_end = max(float(s.get("endTime") or (float(s["startTime"]) + 0.15)) for s in sylls)
    min_st = min(float(s["startTime"]) for s in sylls)

    # Check 1a: Metadata duration vs actual audio duration (if meta_duration_sec provided)
    if meta_duration_sec > 5.0:
        dur_diff = abs(audio_dur - meta_duration_sec)
        if dur_diff > max(15.0, 0.25 * meta_duration_sec):
            return (
                False,
                f"duration_mismatch(audio={audio_dur:.1f}s,meta={meta_duration_sec:.1f}s)",
                {"audio_dur": audio_dur, "meta_dur": meta_duration_sec, "max_end": max_end},
            )

    # Check 1b: Labels exceeding audio length
    if max_end > audio_dur + 3.5:
        return (
            False,
            f"labels_exceed_audio(max_end={max_end:.1f}s,audio={audio_dur:.1f}s)",
            {"audio_dur": audio_dur, "max_end": max_end},
        )

    # Check 1c: Suspiciously tiny label coverage on a full song (> 60s)
    if audio_dur > 60.0 and (max_end - min_st) < 0.20 * audio_dur:
        return (
            False,
            f"label_span_too_short(span={max_end - min_st:.1f}s,audio={audio_dur:.1f}s)",
            {"audio_dur": audio_dur, "max_end": max_end},
        )

    # Check 2: Vocal-energy overlap on labeled syllables
    active_hits = 0
    lm_hits = 0
    evaluated = 0
    thresh_db = top - 28.0

    for s in sylls:
        st = float(s["startTime"])
        et = float(s.get("endTime") or (st + 0.18))
        if st < 0.0 or st >= audio_dur:
            continue
        evaluated += 1
        f0 = max(0, min(n_f - 1, int(round(st / hop_sec))))
        f1 = max(f0 + 1, min(n_f, int(round(min(et, st + 0.28) / hop_sec))))
        if float(np.max(L[f0:f1])) >= thresh_db:
            active_hits += 1
        if len(lm_times) > 0:
            idx = int(np.searchsorted(lm_times, st))
            best_d = 999.0
            if idx < len(lm_times):
                best_d = min(best_d, abs(float(lm_times[idx]) - st))
            if idx > 0:
                best_d = min(best_d, abs(float(lm_times[idx - 1]) - st))
            if best_d <= 0.14:
                lm_hits += 1

    if evaluated < 4:
        return False, "no_in_range_syllables", {"audio_dur": audio_dur, "evaluated": float(evaluated)}

    vocal_overlap = active_hits / float(evaluated)
    lm_prox = lm_hits / float(evaluated)
    stats = {
        "audio_dur": round(audio_dur, 2),
        "max_end": round(max_end, 2),
        "evaluated": float(evaluated),
        "vocal_overlap": round(vocal_overlap, 4),
        "landmark_proximity": round(lm_prox, 4),
    }

    if vocal_overlap < min_vocal_overlap:
        return False, f"low_vocal_energy_overlap({vocal_overlap:.2f}<{min_vocal_overlap:.2f})", stats
    if lm_prox < min_landmark_proximity:
        return False, f"low_landmark_proximity({lm_prox:.2f}<{min_landmark_proximity:.2f})", stats

    return True, "ok", stats


def deduplicate_records_by_song(
    records: List[Dict[str, Any]],
    keep_best_per_group: bool = True,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Group records strictly by normalized `group_key` (`songTitle`/`work_key`, NEVER `id`).
    When `keep_best_per_group=True`, deduplicates multiple copies of the same song,
    prioritizing: gold > elevenlabs > gemini > pipeline, then higher word count, then newest.
    Returns `(kept_records, dropped_duplicates)`.
    """
    priority = {"gold": 4, "elevenlabs": 3, "gemini": 2, "pipeline": 1}
    by_group: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for rec in records:
        by_group[rec["group_key"]].append(rec)

    if not keep_best_per_group:
        # Normalize weights inside each group so duplicated songs cannot dominate the loss
        out = []
        for gkey, items in by_group.items():
            scale = 1.0 / float(len(items))
            for it in items:
                cp = dict(it)
                cp["sample_weight"] = float(cp.get("sample_weight", 1.0)) * scale
                out.append(cp)
        return out, []

    kept: List[Dict[str, Any]] = []
    dropped: List[Dict[str, Any]] = []
    for gkey, items in sorted(by_group.items()):
        items_sorted = sorted(
            items,
            key=lambda r: (
                priority.get(str(r.get("source_kind", "")), 0),
                1 if r.get("has_real_ctc") else 0,
                int(r.get("word_count", 0)),
                int(r.get("captured_at", 0)),
            ),
            reverse=True,
        )
        kept.append(items_sorted[0])
        for dup in items_sorted[1:]:
            dropped.append(
                {
                    "file": dup.get("record_id"),
                    "songTitle": dup.get("song_title"),
                    "group_key": gkey,
                    "reason": f"duplicate_of:{items_sorted[0].get('record_id')}",
                }
            )
    return kept, dropped


def make_group_kfold_splits(
    records: Sequence[Dict[str, Any]],
    n_splits: int = 5,
    seed: int = 42,
) -> List[Tuple[List[int], List[int]]]:
    """
    Deterministic GroupKFold splitting strictly by `group_key` (and merging any shared
    `session_id` into the same connected component so zero title OR session can EVER leak).
    """
    n = len(records)
    if n < 2:
        return []

    # Union-Find to merge records sharing either group_key OR non-empty session_id
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    seen_gkey: Dict[str, int] = {}
    seen_sid: Dict[str, int] = {}
    for idx, rec in enumerate(records):
        gk = str(rec.get("group_key") or f"idx:{idx}")
        if gk in seen_gkey:
            union(idx, seen_gkey[gk])
        else:
            seen_gkey[gk] = idx
        sid = str(rec.get("session_id") or "").strip()
        if sid:
            if sid in seen_sid:
                union(idx, seen_sid[sid])
            else:
                seen_sid[sid] = idx

    comp_map: Dict[int, List[int]] = defaultdict(list)
    for idx in range(n):
        comp_map[find(idx)].append(idx)

    # Sort components deterministically by descending word count, balanced into k folds
    components = list(comp_map.values())
    rng = np.random.RandomState(seed)
    # Shuffle ties reproducibly before greedy size-balanced assignment
    perm = rng.permutation(len(components))
    components = [components[i] for i in perm]
    components.sort(
        key=lambda idxs: sum(int(records[i].get("word_count", 1)) for i in idxs),
        reverse=True,
    )

    k = min(max(2, n_splits), len(components))
    fold_bins: List[List[int]] = [[] for _ in range(k)]
    fold_loads = [0] * k

    for comp in components:
        w = sum(int(records[i].get("word_count", 1)) for i in comp)
        best_f = int(np.argmin(fold_loads))
        fold_bins[best_f].extend(comp)
        fold_loads[best_f] += max(1, w)

    splits: List[Tuple[List[int], List[int]]] = []
    for f in range(k):
        val_idx = sorted(fold_bins[f])
        val_set = set(val_idx)
        train_idx = [i for i in range(n) if i not in val_set]
        if not train_idx or not val_idx:
            continue
        # Strict leakage assertion: ZERO overlap in group_key OR session_id
        tr_gk = {records[i]["group_key"] for i in train_idx}
        va_gk = {records[i]["group_key"] for i in val_idx}
        assert len(tr_gk & va_gk) == 0, f"GroupKFold title leakage detected: {tr_gk & va_gk}"
        tr_sid = {records[i]["session_id"] for i in train_idx if records[i].get("session_id")}
        va_sid = {records[i]["session_id"] for i in val_idx if records[i].get("session_id")}
        assert len(tr_sid & va_sid) == 0, f"GroupKFold session leakage detected: {tr_sid & va_sid}"
        splits.append((train_idx, val_idx))
    return splits


# ---------------------------------------------------------------------------
# 2. Pair CTC Input Lines with Ground-Truth Target Onsets
# ---------------------------------------------------------------------------

def pair_ctc_lines_with_targets(
    ctc_lines: Sequence[Dict[str, Any]],
    target_lines: Sequence[Dict[str, Any]],
    max_match_sec: float = 0.45,
) -> List[Dict[str, Any]]:
    """
    Monotonically match each syllable in `ctc_lines` to its ground-truth `target_start`
    in `target_lines` (by normalized text within +/-max_match_sec).
    Returns lines in standard KaraStudio format where matched syllables carry `targetStart`.
    """
    ref_sylls = flatten_syllables(target_lines)
    if not ref_sylls or not ctc_lines:
        return []

    ref_norm = [normalize_word_text(s.get("text")) for s in ref_sylls]
    ref_t = [float(s["startTime"]) for s in ref_sylls]
    n_ref = len(ref_sylls)
    used_ref: Set[int] = set()
    cursor = 0

    paired_lines: List[Dict[str, Any]] = []
    for ln in ctc_lines:
        sylls = ln.get("syllables") or []
        if not sylls:
            continue
        out_sylls: List[Dict[str, Any]] = []
        for s in sylls:
            if s.get("startTime") is None:
                continue
            cp = dict(s)
            st = float(cp["startTime"])
            et = float(cp.get("endTime", st + 0.16))
            cp["startTime"] = st
            cp["endTime"] = max(st + 0.05, et)
            cp.setdefault("confidence", 0.65)
            cp.setdefault("unc", float(cp["confidence"]) < 0.45)
            cp.setdefault("isFallback", False)
            cp.setdefault("onsetClass", classify_vietnamese_onset(str(cp.get("text") or "")))

            wn = normalize_word_text(cp.get("text"))
            while cursor < n_ref and ref_t[cursor] < st - max_match_sec - 0.15:
                cursor += 1
            best_ri = -1
            best_d = max_match_sec + 1.0
            if wn:
                for ri in range(cursor, min(n_ref, cursor + 24)):
                    if ri in used_ref:
                        continue
                    if ref_t[ri] > st + max_match_sec + 0.15:
                        break
                    if ref_norm[ri] == wn:
                        d = abs(ref_t[ri] - st)
                        if d <= max_match_sec and d < best_d:
                            best_d = d
                            best_ri = ri
            if best_ri >= 0:
                used_ref.add(best_ri)
                cp["targetStart"] = round(float(ref_t[best_ri]), 4)
            out_sylls.append(cp)

        if out_sylls:
            nl = dict(ln)
            nl["syllables"] = out_sylls
            nl["startTime"] = out_sylls[0]["startTime"]
            nl["endTime"] = out_sylls[-1]["endTime"]
            paired_lines.append(nl)
    return paired_lines


# ---------------------------------------------------------------------------
# 3. Empirical CTC Error Calibration & Data Loaders
# ---------------------------------------------------------------------------

# Empirical confidence-stratified (t_ctc - t_star) mixture measured on 6,842 real
# non-holdout KARAOKE MARK syllables (after removing post-alignment 15ms KTV lead):
#   - 82% high_conf (>=0.75): 88% tight core (std ~18ms, small class bias), 12% pre-echo tail
#   - 11% mid_conf (0.45..0.75): 75% moderate (std ~30ms), 25% tail (std ~95ms)
#   - 7%  low_conf (<0.45 / unc): heavy tail (std ~125ms)
EMPIRICAL_CTC_BIAS_BY_CLS: Dict[int, float] = {
    0: -0.012,  # fricatives
    1: -0.006,  # stops
    2: -0.010,  # sonorants
    3: -0.006,  # vowels
}


def build_lines_from_scribe_words(
    words: Sequence[Dict[str, Any]],
    duration_sec: float,
    rng: np.random.RandomState,
    phrase_gap_sec: float = 0.65,
    max_words_per_line: int = 10,
    min_mean_prob: float = 0.88,
    min_word_prob: float = 0.65,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Filter high-consensus ElevenLabs Scribe words, group into natural KaraStudio lines,
    and construct realistic confidence-stratified CTC inputs matching KARAOKE MARK's
    pre-KTV-lead distribution (tight high-conf anchors + realistic low-conf tails).
    """
    clean_words = []
    for w in words:
        if w.get("type", "word") != "word":
            continue
        txt = str(w.get("text") or "").strip()
        if not txt or w.get("start") is None:
            continue
        prob = float(w.get("probability", 0.90))
        if prob < min_word_prob:
            return [], []
        st = max(0.0, float(w["start"]))
        et = max(st + 0.06, float(w.get("end", st + 0.18)))
        if st >= duration_sec - 0.05:
            continue
        clean_words.append(
            {
                "text": txt,
                "start": st,
                "end": min(duration_sec, et),
                "prob": prob,
            }
        )
    if len(clean_words) < 4:
        return [], []
    if float(np.mean([w["prob"] for w in clean_words])) < min_mean_prob:
        return [], []

    # Split into natural vocal phrases
    raw_lines: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    for w in clean_words:
        if cur:
            gap = w["start"] - cur[-1]["end"]
            if gap >= phrase_gap_sec or len(cur) >= max_words_per_line:
                raw_lines.append(cur)
                cur = []
        cur.append(w)
    if cur:
        raw_lines.append(cur)

    target_lines: List[Dict[str, Any]] = []
    ctc_lines: List[Dict[str, Any]] = []

    for l_words in raw_lines:
        if len(l_words) < 2:
            continue
        t_sylls: List[Dict[str, Any]] = []
        c_sylls: List[Dict[str, Any]] = []

        prev_c_st = -1.0
        for w in l_words:
            t_star = w["start"]
            e_star = w["end"]
            cls_id = classify_vietnamese_onset(w["text"])
            cls_bias = EMPIRICAL_CTC_BIAS_BY_CLS.get(cls_id, -0.008)

            u_tier = float(rng.rand())
            is_fb = False
            if u_tier < 0.82:
                # High-confidence tier (conf >= 0.75)
                conf = float(np.clip(0.75 + 0.24 * rng.beta(4.5, 1.6), 0.75, 0.99))
                if rng.rand() < 0.88:
                    err = float(rng.normal(cls_bias, 0.018))
                    err = max(-0.055, min(0.055, err))
                else:
                    err = float(rng.normal(cls_bias - 0.030, 0.068))
                    err = max(-0.19, min(0.16, err))
            elif u_tier < 0.93:
                # Mid-confidence tier (0.45 <= conf < 0.75)
                conf = float(rng.uniform(0.46, 0.74))
                if rng.rand() < 0.75:
                    err = float(rng.normal(cls_bias, 0.032))
                    err = max(-0.10, min(0.10, err))
                else:
                    err = float(rng.normal(cls_bias - 0.025, 0.095))
                    err = max(-0.24, min(0.22, err))
            else:
                # Low-confidence / uncertain tier (conf < 0.45)
                conf = float(np.clip(rng.beta(1.7, 3.8), 0.10, 0.44))
                err = float(rng.normal(0.0, 0.125))
                err = max(-0.28, min(0.28, err))
                is_fb = bool(conf < 0.23 and rng.rand() < 0.5)

            t_ctc = round(max(0.0, min(duration_sec - 0.06, t_star + err)), 3)
            if prev_c_st >= 0.0 and t_ctc < prev_c_st + 0.05:
                t_ctc = round(prev_c_st + 0.05, 3)
            prev_c_st = t_ctc
            e_ctc = max(t_ctc + 0.06, min(duration_sec, e_star + float(rng.normal(0.0, 0.020))))

            t_sylls.append(
                {
                    "text": w["text"],
                    "startTime": round(t_star, 4),
                    "endTime": round(e_star, 4),
                    "onsetClass": cls_id,
                }
            )
            c_sylls.append(
                {
                    "text": w["text"],
                    "startTime": round(t_ctc, 4),
                    "endTime": round(e_ctc, 4),
                    "targetStart": round(t_star, 4),
                    "confidence": round(conf, 3),
                    "unc": bool(conf < 0.45),
                    "isFallback": is_fb,
                    "onsetClass": cls_id,
                }
            )

        for k in range(len(c_sylls) - 1):
            if c_sylls[k]["endTime"] > c_sylls[k + 1]["startTime"]:
                c_sylls[k]["endTime"] = c_sylls[k + 1]["startTime"]

        line_txt = " ".join(w["text"] for w in l_words)
        target_lines.append(
            {
                "text": line_txt,
                "startTime": t_sylls[0]["startTime"],
                "endTime": t_sylls[-1]["endTime"],
                "syllables": t_sylls,
            }
        )
        ctc_lines.append(
            {
                "text": line_txt,
                "startTime": c_sylls[0]["startTime"],
                "endTime": c_sylls[-1]["endTime"],
                "syllables": c_sylls,
            }
        )

    return ctc_lines, target_lines


def _locate_features_for_learning_record(
    sample_path: Path,
    doc: Dict[str, Any],
    extra_dirs: Sequence[Path],
) -> Tuple[Optional[Path], Optional[Path], Optional[Path], Optional[Path]]:
    """
    Search for compact `*_feats.npz` (+ `*_beat_grid.json`) or live WAV paths for a
    `learning_data/` JSON record. Returns `(npz_path, beat_grid_path, vocals_wav, mix_wav)`.
    """
    stem = sample_path.stem
    rec_id = str(doc.get("id") or "")
    sid = str(doc.get("sessionId") or extract_session_id(doc.get("vocalsPath") or doc.get("audioSourcePath")))

    npz_candidates: List[Path] = []
    bg_candidates: List[Path] = []

    if doc.get("featuresNpzFile"):
        npz_candidates.append(sample_path.parent / str(doc["featuresNpzFile"]))
    npz_candidates.append(sample_path.parent / f"{stem}_feats.npz")

    if doc.get("beatGridFile"):
        bg_candidates.append(sample_path.parent / str(doc["beatGridFile"]))
    bg_candidates.append(sample_path.parent / f"{stem}_beat_grid.json")

    for ed in extra_dirs:
        if not ed.exists():
            continue
        for cand_name in filter(
            None,
            [
                f"{stem}_feats.npz",
                f"{rec_id}_feats.npz" if rec_id else "",
                f"{sid}_feats.npz" if sid else "",
                f"{sid}_feats_100fps.npz" if sid else "",
                f"sessions/{sid}_feats_100fps.npz" if sid else "",
                f"{sid}/feats_100fps.npz" if sid else "",
                f"{sid}/vocals_feats.npz" if sid else "",
            ],
        ):
            npz_candidates.append(ed / cand_name)
        for bg_name in filter(
            None,
            [
                f"{stem}_beat_grid.json",
                f"{rec_id}_beat_grid.json" if rec_id else "",
                f"{sid}_beat_grid.json" if sid else "",
                f"sessions/{sid}_beat_grid.json" if sid else "",
                f"{sid}/beat_grid.json" if sid else "",
            ],
        ):
            bg_candidates.append(ed / bg_name)

    npz_p = next((p for p in npz_candidates if p.exists() and p.is_file()), None)
    bg_p = next((p for p in bg_candidates if p.exists() and p.is_file()), None)

    v_raw = str(doc.get("vocalsPath") or "").strip()
    a_raw = str(doc.get("audioSourcePath") or "").strip()
    v_wav = Path(v_raw) if (v_raw and Path(v_raw).exists()) else None
    a_wav = Path(a_raw) if (a_raw and Path(a_raw).exists()) else None
    if v_wav and bg_p is None:
        sib_bg = v_wav.parent / "beat_grid.json"
        if sib_bg.exists():
            bg_p = sib_bg
    return npz_p, bg_p, v_wav, a_wav


def load_learning_dir_records(
    learning_dir: Path,
    extra_features_dirs: Sequence[Path] = (),
    dedup_songs: bool = True,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Load clean, sanity-validated records from `gold_dataset/` + `teacher_dataset/`.
    Returns `(valid_records, audit_log)`.
    """
    from ctc_common import load_audio_mono_16k

    gold_dir = learning_dir / "gold_dataset"
    teacher_dir = learning_dir / "teacher_dataset"
    raw_items: List[Tuple[Path, str]] = []
    if gold_dir.exists():
        for fp in sorted(gold_dir.glob("song_*.json")):
            if not fp.name.endswith("_beat_grid.json"):
                raw_items.append((fp, "gold"))
    if teacher_dir.exists():
        for fp in sorted(teacher_dir.glob("teacher_*.json")):
            if not fp.name.endswith("_beat_grid.json"):
                raw_items.append((fp, "teacher"))

    audit: List[Dict[str, Any]] = []
    candidates: List[Dict[str, Any]] = []

    for fp, kind in raw_items:
        try:
            doc = json.loads(fp.read_text(encoding="utf-8-sig"))
        except Exception as exc:
            audit.append({"file": fp.name, "status": "rejected", "reason": f"json_parse_error:{exc}"})
            continue

        title = str(doc.get("songTitle") or fp.stem)
        sid = str(doc.get("sessionId") or extract_session_id(doc.get("vocalsPath") or doc.get("audioSourcePath")))
        gkey = normalize_song_group_key(title, vocals_path=doc.get("vocalsPath") or "")

        target_lines = doc.get("goldLines") if kind == "gold" else doc.get("teacherLines")
        ctc_lines_raw = (
            doc.get("rawAiLines")
            if kind == "gold"
            else (doc.get("ctcAlignedLines") or doc.get("studentWhisperLines"))
        )
        if not target_lines:
            audit.append({"file": fp.name, "songTitle": title, "status": "rejected", "reason": "no_target_lines"})
            continue

        npz_p, bg_p, v_wav, a_wav = _locate_features_for_learning_record(fp, doc, extra_features_dirs)
        if npz_p is None and v_wav is None:
            audit.append(
                {
                    "file": fp.name,
                    "songTitle": title,
                    "group_key": gkey,
                    "session_id": sid,
                    "status": "skipped_no_audio",
                    "reason": "missing_feats_npz_and_wav",
                }
            )
            continue

        # Load real acoustic features + beat grid
        try:
            if npz_p is not None:
                feats, b_grid = load_compact_features_npz(npz_p, beat_grid_json_path=bg_p)
            else:
                audio_16k = load_audio_mono_16k(v_wav)  # type: ignore[arg-type]
                feats = extract_vocal_acoustic_features(audio_16k, sr=16000)
                b_grid = None
                if bg_p is not None and bg_p.exists():
                    b_grid = json.loads(bg_p.read_text(encoding="utf-8-sig"))
                elif a_wav is not None and a_wav.exists():
                    b_grid = extract_beat_grid(a_wav)
        except Exception as exc:
            audit.append({"file": fp.name, "songTitle": title, "status": "rejected", "reason": f"feature_load_error:{exc}"})
            continue

        # Run strict Audio-Label Sanity Validator (catches session_1796030338044_7p314 mismatch!)
        ok, reason, vstats = validate_audio_label_pair(
            feats,
            target_lines,
            meta_duration_sec=float(doc.get("durationSec") or 0.0),
        )
        if not ok:
            audit.append(
                {
                    "file": fp.name,
                    "songTitle": title,
                    "group_key": gkey,
                    "session_id": sid,
                    "status": "rejected_mismatch",
                    "reason": reason,
                    "stats": vstats,
                }
            )
            continue

        has_real_ctc = bool(ctc_lines_raw and len(flatten_syllables(ctc_lines_raw)) >= 4)
        if not has_real_ctc:
            audit.append(
                {
                    "file": fp.name,
                    "songTitle": title,
                    "group_key": gkey,
                    "status": "skipped_no_ctc_input",
                    "reason": "missing_rawAiLines_or_ctcAlignedLines",
                }
            )
            continue

        paired_lines = pair_ctc_lines_with_targets(ctc_lines_raw, target_lines)
        matched_words = sum(1 for s in flatten_syllables(paired_lines) if s.get("targetStart") is not None)
        if matched_words < 4:
            audit.append(
                {
                    "file": fp.name,
                    "songTitle": title,
                    "status": "rejected",
                    "reason": f"too_few_matched_ctc_words({matched_words})",
                }
            )
            continue

        provider = "gold" if kind == "gold" else str(doc.get("provider") or "teacher")
        sw = 2.0 if kind == "gold" else float(doc.get("qualityWeight") or 0.90)
        candidates.append(
            {
                "record_id": fp.name,
                "song_title": title,
                "group_key": gkey,
                "session_id": sid,
                "source_kind": provider,
                "genre": str(doc.get("tempoBucket") or "unknown"),
                "has_real_ctc": True,
                "sample_weight": sw,
                "word_count": matched_words,
                "captured_at": int(doc.get("capturedAt") or 0),
                "lines": paired_lines,
                "acoustic_feats": feats,
                "beat_grid": b_grid,
                "sanity": vstats,
            }
        )

    kept, dropped = deduplicate_records_by_song(candidates, keep_best_per_group=dedup_songs)
    for d in dropped:
        audit.append({**d, "status": "dedup_dropped"})
    return kept, audit


def _process_pipeline_song_task(task: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Worker function (CPU-only) to extract real 100fps acoustics + real mix beat grid for one song's chunks."""
    import soundfile as sf

    song_id = task["song_id"]
    work_key = task["work_key"]
    genre = task["genre"]
    source_path = task["source_path"]
    chunks = task["chunks"]
    seed = int(task["seed"])

    # Extract real Ellis beat grid once per full song mix (CPU ~0.35s)
    song_beats: List[float] = []
    song_period = 0.5
    song_bpm = 120.0
    if source_path and Path(source_path).exists():
        try:
            bg = extract_beat_grid(source_path)
            if bg and bg.get("beats"):
                song_beats = [float(b) for b in bg["beats"]]
                song_period = float(bg.get("periodSec", 0.5))
                song_bpm = float(bg.get("bpm", 120.0))
        except Exception:
            song_beats = []

    rng = np.random.RandomState(seed)
    chunk_records: List[Dict[str, Any]] = []

    for ch in chunks:
        vp = Path(ch["vocal_clean_path"])
        if not vp.exists():
            continue
        try:
            wav, sr = sf.read(str(vp), dtype="float32", always_2d=False)
            if wav.ndim == 2:
                wav = wav.mean(axis=1)
            if sr != 16000:
                from scipy.signal import resample_poly
                from math import gcd

                g = gcd(sr, 16000)
                wav = resample_poly(wav, 16000 // g, sr // g).astype(np.float32)
                sr = 16000
            if len(wav) < 16000:
                continue
            dur = len(wav) / 16000.0
            words = json.loads(ch["scribe_words_json"])
            ctc_lines, target_lines = build_lines_from_scribe_words(words, dur, rng)
            if not ctc_lines:
                continue

            feats = extract_vocal_acoustic_features(wav, sr=16000)
            ok, _reason, vstats = validate_audio_label_pair(
                feats,
                target_lines,
                meta_duration_sec=float(ch.get("duration_sec") or dur),
                min_vocal_overlap=0.65,
                min_landmark_proximity=0.35,
            )
            if not ok:
                continue

            # Slice full song beat grid to chunk time window [orig_start_sec, orig_end_sec]
            c_bg: Optional[Dict[str, Any]] = None
            if song_beats and ch.get("orig_start_sec") is not None:
                o0 = float(ch["orig_start_sec"])
                o1 = float(ch.get("orig_end_sec") or (o0 + dur))
                local_b = [round(b - o0, 4) for b in song_beats if (o0 - 0.5) <= b <= (o1 + 0.5)]
                if len(local_b) >= 6:
                    c_bg = {
                        "beats": local_b,
                        "periodSec": song_period,
                        "bpm": song_bpm,
                        "fps": 100.0,
                    }

            w_cnt = sum(len(ln.get("syllables") or []) for ln in ctc_lines)
            chunk_records.append(
                {
                    "record_id": ch["chunk_id"],
                    "song_title": work_key or song_id,
                    "group_key": normalize_song_group_key(work_key=work_key or song_id),
                    "session_id": "",
                    "source_kind": "pipeline",
                    "genre": genre,
                    "has_real_ctc": False,
                    "sample_weight": 1.0 if ch.get("quality_tier") == "gold" else 0.85,
                    "word_count": w_cnt,
                    "captured_at": 0,
                    "lines": ctc_lines,
                    "acoustic_feats": feats,
                    "beat_grid": c_bg,
                    "sanity": vstats,
                }
            )
        except Exception:
            continue

    return {"song_id": song_id, "records": chunk_records}


# Canonical hold-out song title substrings from `karastudio_real_acoustic_features.zip`
# strictly excluded from pipeline_db sampling to guarantee 0.0% hold-out leakage.
DEFAULT_HOLDOUT_TITLE_BLACKLIST: Tuple[str, ...] = (
    "tat_ca_la_hong_an",
    "tat ca la hong an",
    "pho_khong_buon",
    "pho khong buon",
    "goi_do",
    "goi do",
    "ve_dau_mai_toc",
    "ve dau mai toc",
    "thiep_hong",
    "thiep hong",
    "viet_tiep_cau_chuyen_hoa_binh",
    "viet tiep cau chuyen hoa binh",
)


def load_pipeline_db_records(
    db_path: Path,
    songs_per_genre: int = 45,
    max_chunks_per_song: int = 2,
    workers: int = 6,
    seed: int = 42,
    gold_only: bool = True,
    exclude_substrings: Sequence[str] = DEFAULT_HOLDOUT_TITLE_BLACKLIST,
) -> List[Dict[str, Any]]:
    """
    Load stratified balanced real Vietnamese singing audio + real mix beat grids + high-consensus
    ElevenLabs Scribe word timestamps across all 7 genres from `pipeline_state.sqlite` (100% CPU).
    Strictly groups by `work_key` and excludes any hold-out song titles.
    """
    tiers = ("gold",) if gold_only else ("gold", "silver")
    tier_sql = "('gold')" if gold_only else "('gold', 'silver')"

    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    genres = [
        r[0]
        for r in conn.execute(
            f"""
            SELECT DISTINCT genre FROM chunks
            WHERE scribe_words_json IS NOT NULL AND length(scribe_words_json) > 80
              AND quality_tier IN {tier_sql} AND is_nospeech = 0
              AND (cer_consensus IS NULL OR cer_consensus <= 0.10)
            ORDER BY genre
            """
        ).fetchall()
    ]

    excl_norm = [s.lower().strip() for s in (exclude_substrings or ()) if s.strip()]
    rng = np.random.RandomState(seed)
    song_tasks: List[Dict[str, Any]] = []
    seen_work_keys: Set[str] = set()

    for gi, genre in enumerate(genres):
        rows = conn.execute(
            f"""
            SELECT c.song_id, c.work_key, s.source_path, count(*) as n_ch
            FROM chunks c JOIN song_jobs s ON c.song_id = s.song_id
            WHERE c.genre = ?
              AND c.scribe_words_json IS NOT NULL AND length(c.scribe_words_json) > 80
              AND c.quality_tier IN {tier_sql} AND c.is_nospeech = 0
              AND (c.cer_consensus IS NULL OR c.cer_consensus <= 0.10)
              AND c.duration_sec BETWEEN 7.0 AND 20.0
            GROUP BY c.song_id
            HAVING n_ch >= 1
            ORDER BY c.song_id
            """,
            (genre,),
        ).fetchall()

        if not rows:
            continue
        perm = rng.permutation(len(rows))
        picked_for_genre = 0
        for pi in perm:
            if picked_for_genre >= songs_per_genre:
                break
            song_id, work_key, source_path, _nch = rows[pi]
            wk_norm = normalize_song_group_key(work_key=work_key or song_id)
            src_norm = normalize_song_group_key(song_title=Path(source_path).stem if source_path else "")
            check_blob = f"{wk_norm} {src_norm} {(work_key or '').lower()}"
            if any(bad in check_blob for bad in excl_norm):
                continue
            if wk_norm in seen_work_keys:
                continue
            ch_rows = conn.execute(
                f"""
                SELECT chunk_id, vocal_clean_path, orig_start_sec, orig_end_sec,
                       duration_sec, quality_tier, scribe_words_json
                FROM chunks
                WHERE song_id = ?
                  AND scribe_words_json IS NOT NULL AND length(scribe_words_json) > 80
                  AND quality_tier IN {tier_sql} AND is_nospeech = 0
                  AND (cer_consensus IS NULL OR cer_consensus <= 0.10)
                ORDER BY orig_start_sec
                LIMIT ?
                """,
                (song_id, max_chunks_per_song),
            ).fetchall()
            ch_list = [
                {
                    "chunk_id": r[0],
                    "vocal_clean_path": r[1],
                    "orig_start_sec": r[2],
                    "orig_end_sec": r[3],
                    "duration_sec": r[4],
                    "quality_tier": r[5],
                    "scribe_words_json": r[6],
                }
                for r in ch_rows
                if r[1] and Path(r[1]).exists()
            ]
            if not ch_list:
                continue
            seen_work_keys.add(wk_norm)
            picked_for_genre += 1
            song_tasks.append(
                {
                    "song_id": song_id,
                    "work_key": work_key or song_id,
                    "genre": genre,
                    "source_path": source_path or "",
                    "chunks": ch_list,
                    "seed": int(seed + gi * 10000 + picked_for_genre),
                }
            )
    conn.close()

    all_records: List[Dict[str, Any]] = []
    max_w = max(1, min(workers, len(song_tasks)))
    if max_w == 1:
        for t in song_tasks:
            res = _process_pipeline_song_task(t)
            if res:
                all_records.extend(res["records"])
    else:
        with concurrent.futures.ProcessPoolExecutor(max_workers=max_w) as ex:
            for res in ex.map(_process_pipeline_song_task, song_tasks):
                if res:
                    all_records.extend(res["records"])
    return all_records


# ---------------------------------------------------------------------------
# 4. Candidate Matrix Extraction & Exact Listwise Softmax + L2 Optimizer
# ---------------------------------------------------------------------------

def build_training_examples_for_record(
    rec: Dict[str, Any],
    teacher_priors: Dict[str, Any],
    pos_tol_sec: float = 0.035,
    neg_min_sec: float = 0.060,
    rho_threshold: float = DEFAULT_RHO_THRESHOLD,
) -> List[Dict[str, Any]]:
    """
    Extract exact listwise candidate groups `(Phi, pos_mask, weight)` for a record.
    Extracts Pass-1 candidates (beat=0) ALWAYS, plus Pass-2 candidates (beat active)
    when the record has a rhythmic beat grid with Rayleigh `rho > rho_threshold`.
    """
    feats = rec["acoustic_feats"]
    b_grid = rec.get("beat_grid")
    lines = rec["lines"]
    sw = float(rec.get("sample_weight", 1.0))
    acache = prepare_acoustic_cache(feats)
    duration = float(acache["duration"])

    # Determine whether this song has rhythmic beat lock (rho > 0.35)
    beat_lock = compute_beat_lock_params(lines, b_grid, rho_threshold=rho_threshold)
    passes: List[Tuple[Optional[Dict[str, Any]], float]] = [(None, 1.0)]
    if beat_lock.get("active", False):
        # Include both Pass-1 (no beat) and Pass-2 (with beat) with balanced 0.5/0.5 weight
        passes = [(None, 0.55), (beat_lock, 0.45)]

    examples: List[Dict[str, Any]] = []
    for bl, p_scale in passes:
        for li, ln in enumerate(lines):
            sylls = ln.get("syllables") or []
            if not sylls:
                continue
            prev_end = float(lines[li - 1]["endTime"]) if li > 0 else 0.0
            next_st = float(lines[li + 1]["startTime"]) if (li + 1 < len(lines)) else duration
            cands_per_word = extract_joint_candidates_and_features(
                syllables=sylls,
                acoustic_feats=feats,
                teacher_priors=teacher_priors,
                beat_lock=bl,
                line_floor_sec=max(0.0, prev_end - 0.05),
                line_ceil_sec=min(duration, next_st),
            )
            for wi, s in enumerate(sylls):
                t_star = s.get("targetStart")
                if t_star is None:
                    continue
                t_star_f = float(t_star)
                cands = cands_per_word[wi]
                if len(cands) < 2:
                    continue

                # Build active candidate subset: exclude ambiguity band (35ms, 60ms)
                active_phis: List[np.ndarray] = []
                is_pos: List[bool] = []
                for c in cands:
                    err = abs(float(c["t"]) - t_star_f)
                    if err <= pos_tol_sec:
                        active_phis.append(c["phi"])
                        is_pos.append(True)
                    elif err >= neg_min_sec:
                        active_phis.append(c["phi"])
                        is_pos.append(False)

                n_pos = sum(1 for p in is_pos if p)
                n_neg = len(is_pos) - n_pos
                if n_pos == 0 or n_neg == 0:
                    continue

                examples.append(
                    {
                        "Phi": np.asarray(active_phis, dtype=np.float64),
                        "pos_mask": np.asarray(is_pos, dtype=bool),
                        "weight": sw * p_scale,
                        "cls_id": int(s.get("onsetClass", 3)),
                    }
                )
    return examples


def fit_listwise_softmax_l2(
    examples: Sequence[Dict[str, Any]],
    l2_reg: float = 0.02,
    w_init: Optional[np.ndarray] = None,
    maxiter: int = 250,
) -> Tuple[np.ndarray, float]:
    """
    Minimize weighted Listwise Softmax NLL + 0.5 * l2_reg * ||w||^2 via L-BFGS-B
    with exact analytical gradients. Strictly convex -> guaranteed global optimum.
    """
    if not examples:
        return np.zeros(NUM_FEATURES, dtype=np.float64), 0.0

    # Pack all candidates into contiguous arrays for fast vectorized L-BFGS-B steps
    phis_list = [ex["Phi"] for ex in examples]
    Phi_all = np.vstack(phis_list)
    pos_all = np.concatenate([ex["pos_mask"] for ex in examples])
    weights = np.asarray([ex["weight"] for ex in examples], dtype=np.float64)
    total_w = float(np.sum(weights)) + 1e-12
    norm_w = weights / total_w

    offsets = np.zeros(len(examples) + 1, dtype=np.int64)
    cur = 0
    for i, ph in enumerate(phis_list):
        cur += ph.shape[0]
        offsets[i + 1] = cur

    n_ex = len(examples)
    w0 = np.zeros(NUM_FEATURES, dtype=np.float64) if w_init is None else np.asarray(w_init, dtype=np.float64).copy()

    def loss_and_grad(w: np.ndarray) -> Tuple[float, np.ndarray]:
        z_all = Phi_all @ w
        loss = 0.5 * l2_reg * float(np.dot(w, w))
        # Accumulate per-candidate coefficient dL/dz_k, then single GEMV Phi_all.T @ dz
        dz_all = np.zeros_like(z_all)

        for i in range(n_ex):
            a = int(offsets[i])
            b = int(offsets[i + 1])
            zi = z_all[a:b]
            pm = pos_all[a:b]
            wi = float(norm_w[i])

            # Stable logsumexp over all active candidates A_i
            m_all = float(np.max(zi))
            exp_all = np.exp(zi - m_all)
            sum_all = float(np.sum(exp_all))
            lse_all = m_all + math.log(sum_all)

            # Stable logsumexp over positive candidates P_i
            z_pos = zi[pm]
            m_pos = float(np.max(z_pos))
            exp_pos = np.exp(z_pos - m_pos)
            sum_pos = float(np.sum(exp_pos))
            lse_pos = m_pos + math.log(sum_pos)

            loss += wi * (lse_all - lse_pos)

            p_all = exp_all / sum_all
            p_pos = np.zeros_like(p_all)
            p_pos[pm] = exp_pos / sum_pos
            dz_all[a:b] = wi * (p_all - p_pos)

        grad = (Phi_all.T @ dz_all) + l2_reg * w
        return float(loss), grad

    res = minimize(
        loss_and_grad,
        w0,
        method="L-BFGS-B",
        jac=True,
        options={"maxiter": maxiter, "ftol": 1e-9, "gtol": 1e-6},
    )
    return res.x.astype(np.float64), float(res.fun)


# ---------------------------------------------------------------------------
# 5. End-to-End 2-Pass Viterbi Evaluation Metrics
# ---------------------------------------------------------------------------

def evaluate_records_with_mode(
    records: Sequence[Dict[str, Any]],
    mode: str,
    teacher_priors: Dict[str, Any],
    weights_obj: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Evaluate one mode across a set of records:
      - `ctc_only`: raw CTC `startTime`
      - `rules`: legacy `acoustic_onsets.refine_line_onsets_with_acoustics` + `beat_grid.snap_lines_to_beat_grid`
      - `joint_pass1`: 2-Pass Joint Viterbi with Pass 2 disabled
      - `joint_pass2`: full 2-Pass Joint Viterbi (with Pass 2 gated by rho > 0.35)
    Returns detailed overall + per-4-class onset timing metrics + rubato safety stats.
    """
    from acoustic_onsets import refine_line_onsets_with_acoustics
    from beat_grid import snap_lines_to_beat_grid

    abs_errs_ms: List[float] = []
    signed_errs_ms: List[float] = []
    by_cls: Dict[int, List[float]] = {0: [], 1: [], 2: [], 3: []}
    by_genre: Dict[str, List[float]] = defaultdict(list)
    by_rhythm: Dict[str, List[float]] = {"rhythmic_gt_035": [], "rubato_le_035": []}
    rubato_count = 0
    rubato_pass2_violations = 0
    pass2_triggered_count = 0

    for rec in records:
        lines = rec["lines"]
        feats = rec["acoustic_feats"]
        b_grid = rec.get("beat_grid")
        genre = str(rec.get("genre") or "unknown")
        dur = float(feats.get("duration", 0.0))

        # Pre-assess Rayleigh beat phase lock so every mode can be stratified by rhythmic vs rubato!
        rec_bl = compute_beat_lock_params(lines, b_grid, rho_threshold=DEFAULT_RHO_THRESHOLD)
        is_rhythmic_rec = bool(rec_bl.get("active", False))
        rhythm_key = "rhythmic_gt_035" if is_rhythmic_rec else "rubato_le_035"

        if mode == "ctc_only":
            pred_lines = lines
        elif mode == "rules":
            rule_lines: List[Dict[str, Any]] = []
            for li, ln in enumerate(lines):
                sylls = [dict(s) for s in (ln.get("syllables") or [])]
                if not sylls:
                    continue
                words = [str(s.get("text") or "") for s in sylls]
                st_l = [float(s["startTime"]) for s in sylls]
                et_l = [float(s.get("endTime", st_l[k] + 0.15)) for k, s in enumerate(sylls)]
                nxt_st = float(lines[li + 1]["startTime"]) if (li + 1 < len(lines)) else dur
                st_r, et_r, _oc = refine_line_onsets_with_acoustics(
                    words=words,
                    st_list=st_l,
                    et_list=et_l,
                    feats=feats,
                    right_limit=nxt_st,
                )
                for k in range(len(sylls)):
                    sylls[k]["startTime"] = round(float(st_r[k]), 4)
                    sylls[k]["endTime"] = round(float(et_r[k]), 4)
                nl = dict(ln)
                nl["syllables"] = sylls
                nl["startTime"] = sylls[0]["startTime"]
                nl["endTime"] = sylls[-1]["endTime"]
                rule_lines.append(nl)
            if b_grid and b_grid.get("beats"):
                pred_lines, _rho = snap_lines_to_beat_grid(rule_lines, b_grid, acoustic_feats=feats)
            else:
                pred_lines = rule_lines
        elif mode == "joint_pass1":
            pred_lines, _meta = refine_lines_joint_viterbi(
                lines,
                feats,
                beat_grid=None,
                teacher_priors=teacher_priors,
                weights=weights_obj,
                enable_pass2_beat=False,
            )
        elif mode == "joint_pass2":
            pred_lines, meta = refine_lines_joint_viterbi(
                lines,
                feats,
                beat_grid=b_grid,
                teacher_priors=teacher_priors,
                weights=weights_obj,
                enable_pass2_beat=True,
            )
            rho = float(meta.get("rho", 0.0))
            p2 = bool(meta.get("pass2Used", False))
            if p2:
                pass2_triggered_count += 1
            if rho <= DEFAULT_RHO_THRESHOLD:
                rubato_count += 1
                if p2:
                    rubato_pass2_violations += 1
        else:
            raise ValueError(f"Unknown eval mode: {mode}")

        # Collect per-syllable onset errors against targetStart
        for ln_orig, ln_pred in zip(lines, pred_lines):
            for s_orig, s_pred in zip(ln_orig.get("syllables") or [], ln_pred.get("syllables") or []):
                t_star = s_orig.get("targetStart")
                if t_star is None:
                    continue
                err_ms = (float(s_pred["startTime"]) - float(t_star)) * 1000.0
                a_err = abs(err_ms)
                abs_errs_ms.append(a_err)
                signed_errs_ms.append(err_ms)
                cls_id = int(s_orig.get("onsetClass", classify_vietnamese_onset(str(s_orig.get("text") or ""))))
                by_cls[max(0, min(3, cls_id))].append(a_err)
                by_genre[genre].append(a_err)
                by_rhythm[rhythm_key].append(a_err)

    arr = np.asarray(abs_errs_ms, dtype=np.float64)
    s_arr = np.asarray(signed_errs_ms, dtype=np.float64)
    if len(arr) == 0:
        return {"count": 0, "mae_ms": 0.0}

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

    per_genre = {}
    for g, vals in sorted(by_genre.items()):
        ga = np.asarray(vals, dtype=np.float64)
        per_genre[g] = {
            "count": int(len(ga)),
            "mae_ms": round(float(np.mean(ga)), 2),
            "p50_ms": round(float(np.median(ga)), 2),
            "p90_ms": round(float(np.percentile(ga, 90)), 2),
            "pct_le_50ms": round(float(np.mean(ga <= 50.0) * 100.0), 2),
        }

    rhythm_cohorts = {}
    for rk, rvals in by_rhythm.items():
        ra = np.asarray(rvals, dtype=np.float64)
        rhythm_cohorts[rk] = {
            "count": int(len(ra)),
            "mae_ms": round(float(np.mean(ra)), 2) if len(ra) else 0.0,
            "p50_ms": round(float(np.median(ra)), 2) if len(ra) else 0.0,
            "p90_ms": round(float(np.percentile(ra, 90)), 2) if len(ra) else 0.0,
            "pct_le_30ms": round(float(np.mean(ra <= 30.0) * 100.0), 2) if len(ra) else 0.0,
            "pct_le_50ms": round(float(np.mean(ra <= 50.0) * 100.0), 2) if len(ra) else 0.0,
        }

    return {
        "mode": mode,
        "count": int(len(arr)),
        "mae_ms": round(float(np.mean(arr)), 2),
        "bias_ms": round(float(np.mean(s_arr)), 2),
        "p50_ms": round(float(np.median(arr)), 2),
        "p90_ms": round(float(np.percentile(arr, 90)), 2),
        "pct_le_30ms": round(float(np.mean(arr <= 30.0) * 100.0), 2),
        "pct_le_50ms": round(float(np.mean(arr <= 50.0) * 100.0), 2),
        "pct_gt_80ms": round(float(np.mean(arr > 80.0) * 100.0), 2),
        "pct_gt_100ms": round(float(np.mean(arr > 100.0) * 100.0), 2),
        "pass2_triggered_records": pass2_triggered_count,
        "rubato_records": rubato_count,
        "rubato_pass2_violations": rubato_pass2_violations,
        "rhythm_cohorts": rhythm_cohorts,
        "per_class": per_class,
        "per_genre": per_genre,
    }


def evaluate_real_holdout_manifest(
    manifest_path: Path,
    learning_dir: Path,
    teacher_priors: Dict[str, Any],
    weights_obj: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Evaluate trained weights strictly Zero-Shot / Hold-out on `karastudio_real_acoustic_features.zip`:
      - Part A: 4 independent ElevenLabs-verified real KARAOKE MARK songs (1,765 matched words across
        Thánh ca chậm, Rap nhanh, Bolero chậm, Mashup Rock), undoing post-alignment 15ms KTV display lead
        so inputs match the exact pre-KTV-lead stage inside `ctc_forced_align.py`.
      - Part B: Full 6-session acoustic sanity + Rayleigh phase-lock (`rho`) + rubato zero-delta audit
        (covering all 6 songs including Gọi Đò & Viết Tiếp Câu Chuyện Hòa Bình Live Concert).
    """
    base_dir = manifest_path.parent
    manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))

    # 1. Audit all 6 unique real sessions (vocal overlap + Rayleigh rho + rubato zero-delta check)
    session_audits: List[Dict[str, Any]] = []
    for sid, sinfo in sorted(manifest.get("uniqueSessions", {}).items()):
        feats, _ = load_compact_features_npz(base_dir / sinfo["featsNpz"])
        lm_raw = json.loads((base_dir / sinfo["landmarksJson"]).read_text(encoding="utf-8-sig"))
        for lm in lm_raw:
            if isinstance(lm.get("kinds"), list):
                lm["kinds"] = set(lm["kinds"])
        feats["landmarks"] = lm_raw
        b_grid = json.loads((base_dir / sinfo["beatGridJson"]).read_text(encoding="utf-8-sig"))
        ws_lines = json.loads((base_dir / sinfo["workspaceLabelJson"]).read_text(encoding="utf-8-sig")).get("lines") or []
        ok, reason, st = validate_audio_label_pair(feats, ws_lines, meta_duration_sec=float(sinfo.get("durationSec", 0.0)))

        p1_lines, m1 = refine_lines_joint_viterbi(ws_lines, feats, beat_grid=None, teacher_priors=teacher_priors, weights=weights_obj, enable_pass2_beat=False)
        p2_lines, m2 = refine_lines_joint_viterbi(ws_lines, feats, beat_grid=b_grid, teacher_priors=teacher_priors, weights=weights_obj, enable_pass2_beat=True)
        max_beat_delta_ms = 0.0
        for l1, l2 in zip(p1_lines, p2_lines):
            for s1, s2 in zip(l1.get("syllables") or [], l2.get("syllables") or []):
                max_beat_delta_ms = max(max_beat_delta_ms, abs(float(s2["startTime"]) - float(s1["startTime"])) * 1000.0)

        session_audits.append(
            {
                "sessionId": sid,
                "title": sinfo.get("workspaceTitle", sid),
                "durationSec": sinfo.get("durationSec"),
                "bpm": b_grid.get("bpm"),
                "sanityPassed": ok,
                "vocalOverlap": st.get("vocal_overlap", 0.0),
                "rho": m2.get("rho", 0.0),
                "pass2Used": bool(m2.get("pass2Used", False)),
                "maxBeatDeltaMs": round(max_beat_delta_ms, 2),
            }
        )

    # 2. Exact 4-Way MAE Ablation on the 4 independent ElevenLabs-verified hold-out songs
    holdout_specs = [
        ("session_1796030338044_7p314", "Tất Cả Là Hồng Ân (Thánh ca chậm)", "teacher_elevenlabs_8ead020e4124.json", "ctcAlignedLines"),
        ("session_1796140603312_zfr6a", "Pháo - Phố Không Buồn (Rap nhanh)", "teacher_elevenlabs_d0a0ca918883.json", "workspace"),
        ("session_1796205162108_5iuqg", "Về Đâu Mái Tóc Người Thương (Bolero chậm)", "teacher_elevenlabs_ca46232aa107.json", "workspace"),
        ("session_1796206806971_sv4mi", "Mashup Rock Thiệp Hồng (Rock/Mashup)", "teacher_elevenlabs_526271970519.json", "ctcAlignedLines"),
    ]
    ho_recs: List[Dict[str, Any]] = []
    for sid, label, tf_name, ctc_src in holdout_specs:
        sinfo = manifest["uniqueSessions"][sid]
        feats, _ = load_compact_features_npz(base_dir / sinfo["featsNpz"])
        lm_raw = json.loads((base_dir / sinfo["landmarksJson"]).read_text(encoding="utf-8-sig"))
        for lm in lm_raw:
            if isinstance(lm.get("kinds"), list):
                lm["kinds"] = set(lm["kinds"])
        feats["landmarks"] = lm_raw
        b_grid = json.loads((base_dir / sinfo["beatGridJson"]).read_text(encoding="utf-8-sig"))

        tdoc = json.loads((learning_dir / "teacher_dataset" / tf_name).read_text(encoding="utf-8-sig"))
        tgt_lines = tdoc["teacherLines"]
        raw_ctc = (
            json.loads((base_dir / sinfo["workspaceLabelJson"]).read_text(encoding="utf-8-sig"))["lines"]
            if ctc_src == "workspace"
            else tdoc["ctcAlignedLines"]
        )
        # Restore +15ms post-alignment KTV display lead to match pre-KTV-lead stage
        unleaded_ctc = []
        for ln in raw_ctc:
            nl = dict(ln)
            ns = []
            for s in ln.get("syllables") or []:
                cs = dict(s)
                cs["startTime"] = round(float(cs["startTime"]) + 0.015, 4)
                cs["endTime"] = round(max(cs["startTime"] + 0.05, float(cs.get("endTime", cs["startTime"] + 0.15)) + 0.015), 4)
                ns.append(cs)
            nl["syllables"] = ns
            if ns:
                nl["startTime"] = ns[0]["startTime"]
                nl["endTime"] = ns[-1]["endTime"]
            unleaded_ctc.append(nl)

        paired = pair_ctc_lines_with_targets(unleaded_ctc, tgt_lines)
        ho_recs.append(
            {
                "record_id": sid,
                "song_title": label,
                "group_key": sid,
                "session_id": sid,
                "genre": label,
                "lines": paired,
                "acoustic_feats": feats,
                "beat_grid": b_grid,
            }
        )

    agg = {
        m: evaluate_records_with_mode(ho_recs, m, teacher_priors, weights_obj=weights_obj)
        for m in ("ctc_only", "rules", "joint_pass1", "joint_pass2")
    }
    per_song = []
    for rec in ho_recs:
        row = {"sessionId": rec["record_id"], "song": rec["song_title"]}
        for m in ("ctc_only", "rules", "joint_pass1", "joint_pass2"):
            ev = evaluate_records_with_mode([rec], m, teacher_priors, weights_obj=weights_obj)
            row[m] = {
                "count": ev["count"],
                "mae_ms": ev["mae_ms"],
                "p50_ms": ev["p50_ms"],
                "p90_ms": ev["p90_ms"],
                "pct_le_30ms": ev["pct_le_30ms"],
                "pct_le_50ms": ev["pct_le_50ms"],
            }
        per_song.append(row)

    return {
        "sixSessionAudit": session_audits,
        "aggregate4Way": agg,
        "perSong4Way": per_song,
    }


def _make_weights_payload(
    w_vec: np.ndarray,
    viterbi_params: Dict[str, Any],
    source_tag: str,
    meta: Dict[str, Any],
) -> Dict[str, Any]:
    return {
        "version": FEATURE_VERSION,
        "feature_names": list(FEATURE_NAMES),
        "weights": [round(float(x), 6) for x in w_vec],
        "bias": 0.0,
        "viterbi_params": viterbi_params,
        "source": source_tag,
        "meta": meta,
    }


# ---------------------------------------------------------------------------
# 6. CLI Training Orchestrator (5-Fold GroupKFold + 4-Way Ablation)
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description="KaraStudio AI — Train Joint Scoring Viterbi Weights (CPU-only)")
    parser.add_argument("--learning-dir", default=None, help="Path to KaraStudio learning_data/ (gold_dataset + teacher_dataset)")
    parser.add_argument("--extra-features-dir", action="append", default=[], help="Extra dir(s) containing <id|session>_feats.npz + beat_grid.json")
    parser.add_argument("--pipeline-db", default=None, help="Optional path to pipeline_state.sqlite (real vocal FLACs + mix beat grids + Scribe words)")
    parser.add_argument("--songs-per-genre", type=int, default=45, help="Songs per genre to sample from --pipeline-db (default 45 -> ~315 stratified songs)")
    parser.add_argument("--chunks-per-song", type=int, default=2, help="Max chunks per song from --pipeline-db (default 2)")
    parser.add_argument("--include-silver", action="store_true", help="Allow silver-tier chunks in addition to gold-tier consensus chunks")
    parser.add_argument("--workers", type=int, default=6, help="CPU worker processes for feature extraction (default 6)")
    parser.add_argument("--n-splits", type=int, default=5, help="GroupKFold splits (default 5)")
    parser.add_argument("--no-dedup", action="store_true", help="Disable song deduplication (still groups by normalized songTitle in GroupKFold)")
    parser.add_argument("--teacher-priors-json", default=None, help="Optional teacher_priors.json path")
    parser.add_argument("--holdout-manifest", default=None, help="Optional path to real_features_manifest.json for strictly held-out evaluation")
    parser.add_argument("--holdout-learning-dir", default=None, help="Path to learning_data/ containing teacher/gold labels for --holdout-manifest")
    parser.add_argument("--output-weights", default=str(DEFAULT_WEIGHTS_PATH), help="Output joint_weights.json path")
    parser.add_argument("--report-json", default=None, help="Optional path to write full CV + 4-way Ablation report JSON")
    parser.add_argument("--seed", type=int, default=42, help="Random seed")
    args = parser.parse_args()

    t0 = time.time()
    priors = load_teacher_priors(args.teacher_priors_json)
    all_records: List[Dict[str, Any]] = []
    audit_log: List[Dict[str, Any]] = []

    if args.learning_dir:
        ld = Path(args.learning_dir)
        extra_dirs = [Path(p) for p in (args.extra_features_dir or [])]
        l_recs, l_audit = load_learning_dir_records(ld, extra_features_dirs=extra_dirs, dedup_songs=(not args.no_dedup))
        all_records.extend(l_recs)
        audit_log.extend(l_audit)
        print(f"[learning-dir] loaded {len(l_recs)} clean validated songs (audit entries: {len(l_audit)})", flush=True)

    if args.pipeline_db:
        pdb = Path(args.pipeline_db)
        print(
            f"[pipeline-db] sampling up to {args.songs_per_genre} real songs/genre x {args.chunks_per_song} chunks "
            f"(workers={args.workers}, CPU-only)...",
            flush=True,
        )
        p_recs = load_pipeline_db_records(
            pdb,
            songs_per_genre=args.songs_per_genre,
            max_chunks_per_song=args.chunks_per_song,
            workers=args.workers,
            seed=args.seed,
            gold_only=(not args.include_silver),
        )
        all_records.extend(p_recs)
        print(f"[pipeline-db] loaded {len(p_recs)} validated real vocal chunks", flush=True)

    if len(all_records) < 2:
        print(
            json.dumps(
                {
                    "status": "error",
                    "error": "Need at least 2 validated audio+label records to run GroupKFold training.",
                    "recordsLoaded": len(all_records),
                    "audit": audit_log[:30],
                },
                ensure_ascii=False,
                indent=2,
            ),
            flush=True,
        )
        return 1

    unique_groups = sorted({r["group_key"] for r in all_records})
    n_native_ctc = sum(1 for r in all_records if r.get("has_real_ctc"))
    total_words = sum(int(r.get("word_count", 0)) for r in all_records)
    print(
        f"[dataset] records={len(all_records)}, unique_song_groups={len(unique_groups)}, "
        f"total_words={total_words}, native_ctc_records={n_native_ctc}",
        flush=True,
    )

    # Pre-extract candidate feature matrices once per record
    print("[features] extracting 84-dim joint candidate matrices...", flush=True)
    examples_by_rec: List[List[Dict[str, Any]]] = [
        build_training_examples_for_record(rec, priors) for rec in all_records
    ]
    total_ex = sum(len(x) for x in examples_by_rec)
    print(f"[features] built {total_ex} listwise training examples in {time.time() - t0:.1f}s", flush=True)

    splits = make_group_kfold_splits(all_records, n_splits=args.n_splits, seed=args.seed)
    print(f"[cv] created {len(splits)} leakage-free GroupKFold splits", flush=True)

    base_vparams = build_default_weights()["viterbi_params"]
    l2_grid = [0.002, 0.01, 0.03, 0.08, 0.20]
    grid_results: List[Dict[str, Any]] = []

    best_l2 = 0.03
    best_cv_mae = 1e9
    best_oof_summary: Dict[str, Any] = {}

    for l2 in l2_grid:
        fold_maes: List[float] = []
        fold_le50: List[float] = []
        for tr_idx, va_idx in splits:
            tr_ex = [ex for idx in tr_idx for ex in examples_by_rec[idx]]
            w_fold, _ = fit_listwise_softmax_l2(tr_ex, l2_reg=l2)
            w_obj = _make_weights_payload(w_fold, base_vparams, "cv_fold", {})
            va_recs = [all_records[i] for i in va_idx]
            ev = evaluate_records_with_mode(va_recs, "joint_pass2", priors, weights_obj=w_obj)
            if ev["count"] > 0:
                fold_maes.append(ev["mae_ms"])
                fold_le50.append(ev["pct_le_50ms"])
        mean_mae = round(float(np.mean(fold_maes)), 2) if fold_maes else 999.0
        mean_le50 = round(float(np.mean(fold_le50)), 2) if fold_le50 else 0.0
        grid_results.append({"l2": l2, "cv_mae_ms": mean_mae, "cv_pct_le_50ms": mean_le50})
        print(f"  [L2={l2:<6}] GroupKFold Val MAE = {mean_mae:.2f} ms | <=50ms = {mean_le50:.2f}%", flush=True)
        if mean_mae < best_cv_mae:
            best_cv_mae = mean_mae
            best_l2 = l2

    # Out-of-fold 4-way Ablation using the selected best_l2 (strictly leakage-free!)
    print(f"[ablation] running strictly out-of-fold 4-way ablation (best L2={best_l2})...", flush=True)
    oof_buckets: Dict[str, List[Dict[str, Any]]] = {
        "ctc_only": [],
        "rules": [],
        "joint_pass1": [],
        "joint_pass2": [],
    }
    # To aggregate exact out-of-fold word-level metrics across all folds cleanly,
    # evaluate each fold's held-out records using the fold's trained weights.
    fold_models: List[Dict[str, Any]] = []
    for fi, (tr_idx, va_idx) in enumerate(splits):
        tr_ex = [ex for idx in tr_idx for ex in examples_by_rec[idx]]
        w_fold, loss_val = fit_listwise_softmax_l2(tr_ex, l2_reg=best_l2)
        w_obj = _make_weights_payload(w_fold, base_vparams, f"cv_fold_{fi}", {})
        fold_models.append({"fold": fi, "train_loss": round(loss_val, 5), "n_val_recs": len(va_idx)})
        va_recs = [all_records[i] for i in va_idx]
        for mode_name in ("ctc_only", "rules", "joint_pass1", "joint_pass2"):
            oof_buckets[mode_name].append(
                evaluate_records_with_mode(va_recs, mode_name, priors, weights_obj=w_obj)
            )

    def _merge_fold_metrics(fold_evs: List[Dict[str, Any]]) -> Dict[str, Any]:
        tot = sum(e["count"] for e in fold_evs)
        if tot == 0:
            return {"count": 0}
        def wavg(key: str) -> float:
            return round(sum(e[key] * e["count"] for e in fold_evs) / float(tot), 2)
        merged_cls = {}
        for cname in ("fric", "stop", "son", "vow"):
            ctot = sum(e["per_class"][cname]["count"] for e in fold_evs)
            if ctot > 0:
                merged_cls[cname] = {
                    "count": ctot,
                    "mae_ms": round(sum(e["per_class"][cname]["mae_ms"] * e["per_class"][cname]["count"] for e in fold_evs) / float(ctot), 2),
                    "p50_ms": round(sum(e["per_class"][cname]["p50_ms"] * e["per_class"][cname]["count"] for e in fold_evs) / float(ctot), 2),
                    "p90_ms": round(sum(e["per_class"][cname]["p90_ms"] * e["per_class"][cname]["count"] for e in fold_evs) / float(ctot), 2),
                    "pct_le_30ms": round(sum(e["per_class"][cname]["pct_le_30ms"] * e["per_class"][cname]["count"] for e in fold_evs) / float(ctot), 2),
                    "pct_le_50ms": round(sum(e["per_class"][cname]["pct_le_50ms"] * e["per_class"][cname]["count"] for e in fold_evs) / float(ctot), 2),
                }
        merged_cohorts = {}
        for rk in ("rhythmic_gt_035", "rubato_le_035"):
            rtot = sum(e.get("rhythm_cohorts", {}).get(rk, {}).get("count", 0) for e in fold_evs)
            if rtot > 0:
                merged_cohorts[rk] = {
                    "count": rtot,
                    "mae_ms": round(sum(e["rhythm_cohorts"][rk]["mae_ms"] * e["rhythm_cohorts"][rk]["count"] for e in fold_evs) / float(rtot), 2),
                    "p50_ms": round(sum(e["rhythm_cohorts"][rk]["p50_ms"] * e["rhythm_cohorts"][rk]["count"] for e in fold_evs) / float(rtot), 2),
                    "p90_ms": round(sum(e["rhythm_cohorts"][rk]["p90_ms"] * e["rhythm_cohorts"][rk]["count"] for e in fold_evs) / float(rtot), 2),
                    "pct_le_30ms": round(sum(e["rhythm_cohorts"][rk]["pct_le_30ms"] * e["rhythm_cohorts"][rk]["count"] for e in fold_evs) / float(rtot), 2),
                    "pct_le_50ms": round(sum(e["rhythm_cohorts"][rk]["pct_le_50ms"] * e["rhythm_cohorts"][rk]["count"] for e in fold_evs) / float(rtot), 2),
                }
        return {
            "count": tot,
            "mae_ms": wavg("mae_ms"),
            "bias_ms": wavg("bias_ms"),
            "p50_ms": wavg("p50_ms"),
            "p90_ms": wavg("p90_ms"),
            "pct_le_30ms": wavg("pct_le_30ms"),
            "pct_le_50ms": wavg("pct_le_50ms"),
            "pct_gt_80ms": wavg("pct_gt_80ms"),
            "pct_gt_100ms": wavg("pct_gt_100ms"),
            "pass2_triggered_records": sum(e.get("pass2_triggered_records", 0) for e in fold_evs),
            "rubato_records": sum(e.get("rubato_records", 0) for e in fold_evs),
            "rubato_pass2_violations": sum(e.get("rubato_pass2_violations", 0) for e in fold_evs),
            "rhythm_cohorts": merged_cohorts,
            "per_class": merged_cls,
        }

    ablation_summary = {m: _merge_fold_metrics(evs) for m, evs in oof_buckets.items()}

    # Refit final production weights on 100% of clean deduplicated groups
    all_ex = [ex for sub in examples_by_rec for ex in sub]
    w_final, final_loss = fit_listwise_softmax_l2(all_ex, l2_reg=best_l2)

    is_native_only = n_native_ctc == len(all_records)
    if is_native_only:
        src_tag = "trained_native_ctc_learning_dir"
    elif n_native_ctc > 0:
        src_tag = "trained_hybrid_native_and_pipeline_real_audio"
    else:
        src_tag = "trained_pipeline_real_audio_calibrated_ctc"

    top_feats = sorted(
        [(FEATURE_NAMES[i], round(float(w_final[i]), 4)) for i in range(NUM_FEATURES)],
        key=lambda kv: abs(kv[1]),
        reverse=True,
    )[:15]

    payload = _make_weights_payload(
        w_final,
        base_vparams,
        source_tag=src_tag,
        meta={
            "trainedAt": int(time.time()),
            "isNativeCtcOnly": is_native_only,
            "nativeCtcRecords": n_native_ctc,
            "totalRecords": len(all_records),
            "uniqueSongGroups": len(unique_groups),
            "totalSyllables": total_words,
            "listwiseExamples": len(all_ex),
            "bestL2": best_l2,
            "finalObjectiveLoss": round(final_loss, 6),
            "cvMaeMs": ablation_summary["joint_pass2"].get("mae_ms"),
            "cvPctLe50Ms": ablation_summary["joint_pass2"].get("pct_le_50ms"),
            "topFeatures": top_feats,
        },
    )

    holdout_eval: Optional[Dict[str, Any]] = None
    if args.holdout_manifest and Path(args.holdout_manifest).exists():
        h_ld = Path(args.holdout_learning_dir or args.learning_dir or (_THIS_DIR.parent.parent / "learning_data"))
        print("[holdout] evaluating final weights on strictly held-out real KARAOKE MARK sessions...", flush=True)
        holdout_eval = evaluate_real_holdout_manifest(
            Path(args.holdout_manifest),
            h_ld,
            priors,
            payload,
        )
        payload["meta"]["realHoldoutMaeMs"] = holdout_eval["aggregate4Way"]["joint_pass2"]["mae_ms"]
        payload["meta"]["realHoldoutPctLe50Ms"] = holdout_eval["aggregate4Way"]["joint_pass2"]["pct_le_50ms"]

    out_p = Path(args.output_weights)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    tmp_p = out_p.with_suffix(".tmp.json")
    tmp_p.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(str(tmp_p), str(out_p))

    report = {
        "status": "success",
        "elapsedSec": round(time.time() - t0, 2),
        "weightsPath": str(out_p),
        "weightsSizeBytes": out_p.stat().st_size,
        "source": src_tag,
        "isNativeCtcOnly": is_native_only,
        "dataset": {
            "records": len(all_records),
            "uniqueSongGroups": len(unique_groups),
            "totalSyllables": total_words,
            "listwiseExamples": len(all_ex),
        },
        "l2GridSearch": grid_results,
        "bestL2": best_l2,
        "ablationOutOfFold": ablation_summary,
        "realHoldoutEvaluation": holdout_eval,
        "topFeatures": top_feats,
        "auditSummary": {
            "totalAuditEntries": len(audit_log),
            "sampleEntries": audit_log[:25],
        },
    }

    if args.report_json:
        rp = Path(args.report_json)
        rp.parent.mkdir(parents=True, exist_ok=True)
        rp.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n=== 4-WAY OUT-OF-FOLD ABLATION (GroupKFold, Zero Leakage) ===", flush=True)
    print(f"{'Mode':<16} {'MAE(ms)':>8} {'p50(ms)':>8} {'p90(ms)':>8} {'<=30ms':>8} {'<=50ms':>8} {'>80ms':>8} {'>100ms':>8}", flush=True)
    for m in ("ctc_only", "rules", "joint_pass1", "joint_pass2"):
        r = ablation_summary[m]
        print(
            f"{m:<16} {r['mae_ms']:>8.2f} {r['p50_ms']:>8.2f} {r['p90_ms']:>8.2f} "
            f"{r['pct_le_30ms']:>7.2f}% {r['pct_le_50ms']:>7.2f}% "
            f"{r['pct_gt_80ms']:>7.2f}% {r['pct_gt_100ms']:>7.2f}%",
            flush=True,
        )

    print("\n--- Rhythm Cohort Split (Out-of-Fold: Rhythmic rho>0.35 vs Rubato rho<=0.35) ---", flush=True)
    for rk, rlabel in (("rhythmic_gt_035", "Rhythmic (rho > 0.35)"), ("rubato_le_035", "Rubato/Slow (rho <= 0.35)")):
        c_p1 = ablation_summary["joint_pass1"].get("rhythm_cohorts", {}).get(rk, {})
        c_p2 = ablation_summary["joint_pass2"].get("rhythm_cohorts", {}).get(rk, {})
        c_ru = ablation_summary["rules"].get("rhythm_cohorts", {}).get(rk, {})
        if c_p2.get("count", 0) > 0:
            print(
                f"  {rlabel:<26} (n={c_p2['count']:>5}): Rules MAE={c_ru.get('mae_ms',0):>5.2f}ms | "
                f"Pass1 MAE={c_p1.get('mae_ms',0):>5.2f}ms | Pass2 MAE={c_p2.get('mae_ms',0):>5.2f}ms "
                f"(<=50ms: {c_p2.get('pct_le_50ms',0):.1f}%)",
                flush=True,
            )

    if holdout_eval:
        print("\n=== REAL KARAOKE MARK 6-SESSION HOLD-OUT EVALUATION (ZERO LEAKAGE) ===", flush=True)
        print(f"{'Mode':<16} {'MAE(ms)':>8} {'p50(ms)':>8} {'p90(ms)':>8} {'<=30ms':>8} {'<=50ms':>8} {'>80ms':>8} {'>100ms':>8}", flush=True)
        for m in ("ctc_only", "rules", "joint_pass1", "joint_pass2"):
            r = holdout_eval["aggregate4Way"][m]
            print(
                f"{m:<16} {r['mae_ms']:>8.2f} {r['p50_ms']:>8.2f} {r['p90_ms']:>8.2f} "
                f"{r['pct_le_30ms']:>7.2f}% {r['pct_le_50ms']:>7.2f}% "
                f"{r['pct_gt_80ms']:>7.2f}% {r['pct_gt_100ms']:>7.2f}%",
                flush=True,
            )
        print("\n--- Hold-out Per-Song Breakdown ---", flush=True)
        for ps in holdout_eval["perSong4Way"]:
            print(
                f"  {ps['song']:<43} (n={ps['ctc_only']['count']:>3}): "
                f"CTC={ps['ctc_only']['mae_ms']:>5.1f} | Rules={ps['rules']['mae_ms']:>5.1f} | "
                f"J-P1={ps['joint_pass1']['mae_ms']:>5.1f} | J-P2={ps['joint_pass2']['mae_ms']:>5.1f} "
                f"(<=50ms: {ps['rules']['pct_le_50ms']:.1f}% -> {ps['joint_pass2']['pct_le_50ms']:.1f}%)",
                flush=True,
            )

    print(f"\nSaved joint_weights.json ({out_p.stat().st_size} bytes) -> {out_p}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
