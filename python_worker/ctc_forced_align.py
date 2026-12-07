#!/usr/bin/env python3
"""
KaraStudio AI — GPU-Accelerated CTC Forced Aligner (Meta torchaudio MMS_FA).
Aligns lyrics word-by-word directly against isolated vocals.wav at 20ms frame resolution,
eliminating Whisper DTW lag and fast-chorus timing drift.
"""

import argparse
import json
import os
import re
import sys
import unicodedata
from math import gcd
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from ctc_common import (  # noqa: E402
    CJK_SPLIT_RE,
    SHARED_MODELS_ROOT,
    VI_DIACRITIC_RE,
    WAV2VEC2_VI_REPO,
    align_word_block,
    align_word_block_detailed,
    bootstrap_runtime_paths,
    calibrate_ctc_word_confidence,
    classify_vi_coda,
    compute_vocal_rms_10ms,
    compute_wav2vec2_emissions_chunked,
    detect_leading_dead_silence_onset,
    emit_progress,
    encode_token_for_wav2vec2_vi,
    get_cached_ctc_emission_slice,
    get_ctc_cache_info,
    get_or_compute_acoustic_features,
    get_or_compute_ctc_emissions,
    get_or_compute_vocal_rms_10ms,
    is_predominantly_vietnamese,
    load_audio_mono_16k,
    load_ctc_backend,
    progress_callback_scope,
    recompute_line_confidence,
    set_progress_callback,
    set_progress_emitter,
    snap_and_regularize_line_syllables,
    tokenize_lyric_words,
    unload_ctc_backend,
)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import numpy as np  # noqa: E402


def should_accept_back_to_back_repeat(
    word_count: int,
    h1_span_dur: float,
    h1_max_gap: float,
    c_single: float,
    c1: float,
    c2: float,
    copy1_spans: List[Tuple[float, float]],
    copy2_spans: List[Tuple[float, float]],
) -> bool:
    """
    Bayesian CTC phoneme likelihood-ratio decision for back-to-back repeated remix lines (L -> L + L).
    Accepts ONLY when BOTH copies lock onto real spoken phonemes with balanced duration and confidence,
    while strictly rejecting slow/sustained single-pass ballad lines.
    """
    if word_count < 3 or len(copy1_spans) != word_count or len(copy2_spans) != word_count:
        return False

    dur1 = copy1_spans[-1][1] - copy1_spans[0][0]
    dur2 = copy2_spans[-1][1] - copy2_spans[0][0]
    min_copy_dur = max(0.85, word_count * 0.16)
    if dur1 < min_copy_dur or dur2 < min_copy_dur:
        return False
    ratio = dur1 / max(0.1, dur2)
    if ratio < 0.35 or ratio > 2.85:
        return False

    # Neither copy should contain an internal dead hole wider than 1.45s (unless strictly tighter than H1)
    max_gap1 = max((copy1_spans[k][0] - copy1_spans[k - 1][1] for k in range(1, word_count)), default=0.0)
    max_gap2 = max((copy2_spans[k][0] - copy2_spans[k - 1][1] for k in range(1, word_count)), default=0.0)
    if max(max_gap1, max_gap2) > max(1.45, h1_max_gap * 0.8):
        return False

    min_copy_lp = min(c1, c2)
    lp_drop = min_copy_lp - c_single
    copy_imbalance = abs(c1 - c2)

    # Strong empirical separation measured on MMS_FA log-prob emissions:
    # - True back-to-back repeats: min_copy_lp >= -5.2, lp_drop >= -1.8, imbalance <= 1.6
    # - Single sustained ballad lines: min_copy_lp <= -6.7, lp_drop <= -4.4, imbalance >= 3.1
    if min_copy_lp < -5.6 or lp_drop < -2.35 or copy_imbalance > 2.2:
        return False

    # Require anomalous stretch OR large internal gap in H1 (prevents splitting normal brisk phrases)
    has_big_gap = h1_max_gap >= 0.80
    has_strong_stretch = (h1_span_dur / float(word_count)) >= 0.70 and h1_span_dur >= 3.6
    if not (has_big_gap or has_strong_stretch):
        return False
    if not has_big_gap and min_copy_lp < -4.9:
        return False

    return True


def expand_back_to_back_repeated_lines(
    lines: List[Dict[str, Any]],
    full_emission: Any,
    frame_sec: float,
    total_dur: float,
    vocab: Dict[str, int],
    device: Any,
    blank_id: int = 0,
    tokenizer_fn: Any = None,
    engine_tag: str = "wav2vec2_vi",
) -> List[Dict[str, Any]]:
    """
    Detect remix/mashup back-to-back repeated lines or leading hook repeats (e.g.
    "Về thấy nỗi buồn hôm nay ghé chơi" x2 or "Ước chi anh nhìn thấy" x2) where official
    lyrics only list 1 copy, using direct MMS_FA 20ms CTC phoneme hypothesis testing (H1 vs H2).
    """
    if not lines:
        return lines

    def clamp_word_durs(
        words: List[str],
        spans: List[Tuple[float, float]],
        scores: Optional[List[float]] = None,
    ) -> List[Dict[str, Any]]:
        out_s: List[Dict[str, Any]] = []
        for idx, (w_txt, (t0, t1)) in enumerate(zip(words, spans)):
            max_d = 2.6 if idx == len(words) - 1 else 1.8
            et = round(min(t1, t0 + max_d), 3)
            raw_lp = scores[idx] if (scores is not None and idx < len(scores)) else -2.0
            lp_v, conf_v, unc_v = calibrate_ctc_word_confidence(raw_lp, engine_tag=engine_tag, is_fallback=False)
            out_s.append(
                {
                    "text": w_txt,
                    "startTime": round(t0, 3),
                    "endTime": max(round(t0 + 0.06, 3), et),
                    "logProb": lp_v,
                    "confidence": conf_v,
                    "unc": unc_v,
                    "isFallback": False,
                }
            )
        return out_s

    def test_repeat_subspan(
        sub_sylls: List[Dict[str, Any]],
        win_lo: float,
        win_hi: float,
    ) -> Optional[Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]]:
        w_cnt = len(sub_sylls)
        if w_cnt < 3 or w_cnt > 10:
            return None
        words = [str(s["text"]) for s in sub_sylls]
        sub_st = float(sub_sylls[0]["startTime"])
        sub_et = float(sub_sylls[-1]["endTime"])
        sub_dur = sub_et - sub_st
        h1_max_gap = max(
            (float(sub_sylls[k]["startTime"]) - float(sub_sylls[k - 1]["endTime"]) for k in range(1, w_cnt)),
            default=0.0,
        )
        # Fast pre-filter: only run H1/H2 CTC test on genuinely stretched spans or lines with >= 0.8s internal holes
        is_suspicious = (sub_dur >= max(3.6, w_cnt * 0.65)) or (
            h1_max_gap >= 0.80 and sub_dur >= max(3.2, w_cnt * 0.50)
        )
        if not is_suspicious:
            return None

        t_lo = max(win_lo, sub_st - 0.25)
        t_hi = min(win_hi, sub_et + 0.25)
        f0 = max(0, min(full_emission.shape[0] - 1, int(t_lo / frame_sec)))
        f1 = max(f0 + 1, min(full_emission.shape[0], int(t_hi / frame_sec)))
        em_slice = full_emission[f0:f1]
        win_start = f0 * frame_sec

        res1 = align_word_block_detailed(
            em_slice, win_start, frame_sec, words, vocab, device, blank_id=blank_id, tokenizer_fn=tokenizer_fn
        )
        if res1 is None:
            return None
        spans1, sc1 = res1
        res2 = align_word_block_detailed(
            em_slice, win_start, frame_sec, words + words, vocab, device, blank_id=blank_id, tokenizer_fn=tokenizer_fn
        )
        if res2 is None:
            return None
        spans2, sc2 = res2
        if len(spans2) != 2 * w_cnt or len(sc2) != 2 * w_cnt:
            return None

        c_single = float(np.mean(sc1))
        c1 = float(np.mean(sc2[:w_cnt]))
        c2 = float(np.mean(sc2[w_cnt:]))
        h1_span_dur = spans1[-1][1] - spans1[0][0]
        h1_gap = max(
            h1_max_gap,
            max((spans1[k][0] - spans1[k - 1][1] for k in range(1, w_cnt)), default=0.0),
        )
        if not should_accept_back_to_back_repeat(
            w_cnt, h1_span_dur, h1_gap, c_single, c1, c2, spans2[:w_cnt], spans2[w_cnt:]
        ):
            return None

        return clamp_word_durs(words, spans2[:w_cnt], sc2[:w_cnt]), clamp_word_durs(words, spans2[w_cnt:], sc2[w_cnt:])

    expanded: List[Dict[str, Any]] = []
    for idx, line in enumerate(lines):
        sylls = line.get("syllables") or []
        w_cnt = len(sylls)
        if w_cnt < 3:
            expanded.append(line)
            continue

        prev_end = float(expanded[-1]["endTime"]) + 0.04 if expanded else 0.0
        next_start = (
            float(lines[idx + 1]["startTime"]) - 0.04
            if idx + 1 < len(lines)
            else total_dur
        )

        # Case 1: Entire line repeated back-to-back (e.g. "Về thấy nỗi buồn hôm nay ghé chơi" x2)
        if 3 <= w_cnt <= 10:
            full_rep = test_repeat_subspan(sylls, prev_end, next_start)
            if full_rep is not None:
                c1_sylls, c2_sylls = full_rep
                line1 = dict(line)
                line1["syllables"] = c1_sylls
                line1["text"] = " ".join(s["text"] for s in c1_sylls)
                line1["startTime"] = c1_sylls[0]["startTime"]
                line1["endTime"] = c1_sylls[-1]["endTime"]

                line2 = dict(line)
                line2.pop("forceSignal", None)
                line2["syllables"] = c2_sylls
                line2["text"] = " ".join(s["text"] for s in c2_sylls)
                line2["startTime"] = c2_sylls[0]["startTime"]
                line2["endTime"] = c2_sylls[-1]["endTime"]

                expanded.append(line1)
                expanded.append(line2)
                continue

        # Case 2: Stretched leading hook phrase inside a longer line (e.g. "Ước chi anh nhìn thấy" x2 + "em đã đớn đau")
        split_handled = False
        if w_cnt >= 7:
            for k in range(4, min(8, w_cnt - 2)):
                gap_after_k = float(sylls[k]["startTime"]) - float(sylls[k - 1]["endTime"])
                lead_dur = float(sylls[k - 1]["endTime"]) - float(sylls[0]["startTime"])
                if gap_after_k >= 0.55 and lead_dur >= max(3.6, k * 0.72):
                    lead_hi = float(sylls[k]["startTime"]) - 0.04
                    lead_rep = test_repeat_subspan(sylls[:k], prev_end, lead_hi)
                    if lead_rep is not None:
                        c1_sylls, c2_sylls = lead_rep
                        tail_sylls = [dict(s) for s in sylls[k:]]
                        if tail_sylls and tail_sylls[0].get("text"):
                            t0 = str(tail_sylls[0]["text"])
                            tail_sylls[0]["text"] = t0[0].upper() + t0[1:]

                        line1 = dict(line)
                        line1["syllables"] = c1_sylls
                        line1["text"] = " ".join(s["text"] for s in c1_sylls)
                        line1["startTime"] = c1_sylls[0]["startTime"]
                        line1["endTime"] = c1_sylls[-1]["endTime"]

                        line2 = dict(line)
                        line2.pop("forceSignal", None)
                        line2["syllables"] = c2_sylls
                        line2["text"] = " ".join(s["text"] for s in c2_sylls)
                        line2["startTime"] = c2_sylls[0]["startTime"]
                        line2["endTime"] = c2_sylls[-1]["endTime"]

                        line3 = dict(line)
                        line3.pop("forceSignal", None)
                        line3["syllables"] = tail_sylls
                        line3["text"] = " ".join(s["text"] for s in tail_sylls)
                        line3["startTime"] = tail_sylls[0]["startTime"]
                        line3["endTime"] = tail_sylls[-1]["endTime"]

                        expanded.extend([line1, line2, line3])
                        split_handled = True
                        break

        if not split_handled:
            expanded.append(line)

    for i, l in enumerate(expanded):
        l["lineIndex"] = i + 1
    return expanded


def group_lines_into_vocal_blocks(
    lines: List[Dict[str, Any]],
    gap_threshold_sec: float = 2.6,
) -> List[List[int]]:
    """Group consecutive anchored lines into continuous singing blocks separated by instrumental breaks."""
    if not lines:
        return []
    blocks: List[List[int]] = [[0]]
    for idx in range(1, len(lines)):
        prev_end = float(lines[idx - 1].get("endTime", 0.0))
        cur_start = float(lines[idx].get("startTime", 0.0))
        if (cur_start - prev_end) >= gap_threshold_sec:
            blocks.append([idx])
        else:
            blocks[-1].append(idx)
    return blocks


def apply_ktv_lead_and_monotone_clamp(
    lines: List[Dict[str, Any]],
    ktv_lead_sec: float = 0.08,
    max_legato_bridge_sec: float = 0.42,
) -> List[Dict[str, Any]]:
    """
    Apply KTV consonant-attack lead shift, enforce strictly monotonic non-overlapping words,
    and smoothly bridge small inter-syllable legato micro-gaps (<= 0.42s) inside each line
    WITHOUT altering any word's ±20ms CTC startTime.
    This eliminates choppy run-stop-run-stop karaoke wiping both in live preview and exported
    .ASS/.MP4 videos while preserving genuine mid-line breath pauses (> 0.42s).
    """
    out_lines: List[Dict[str, Any]] = []
    for i, line in enumerate(lines):
        sylls = [dict(s) for s in line.get("syllables", [])]
        if not sylls:
            continue
        next_line_start = (
            float(lines[i + 1]["syllables"][0]["startTime"]) - ktv_lead_sec
            if i + 1 < len(lines) and lines[i + 1].get("syllables")
            else 999999.0
        )

        prev_end = 0.0 if i == 0 else float(out_lines[-1]["endTime"])
        for k, s in enumerate(sylls):
            st = max(0.0, float(s["startTime"]) - ktv_lead_sec)
            et = max(st + 0.06, float(s["endTime"]) - ktv_lead_sec * 0.4)
            if k == 0 and i > 0 and st < prev_end:
                st = prev_end
            if k > 0:
                if st < sylls[k - 1]["startTime"] + 0.05:
                    st = round(sylls[k - 1]["startTime"] + 0.05, 3)
                if sylls[k - 1]["endTime"] > st:
                    sylls[k - 1]["endTime"] = round(st, 3)
                    sylls[k - 1]["durationCs"] = max(
                        5, int(round((sylls[k - 1]["endTime"] - sylls[k - 1]["startTime"]) * 100))
                    )
            if et > next_line_start - 0.04 and next_line_start > st + 0.06:
                et = next_line_start - 0.04
            if et <= st + 0.05:
                et = st + 0.08
            s["startTime"] = round(st, 3)
            s["endTime"] = round(et, 3)
            s["durationCs"] = max(5, int(round((et - st) * 100)))

        # Legato KTV Flow Pass: bridge short consonant/vowel-transition micro-gaps (<= max_legato_bridge_sec)
        # edge-to-edge so color glides smoothly across words while keeping exact ±20ms CTC startTimes!
        if max_legato_bridge_sec > 0.0 and len(sylls) >= 2:
            for k in range(len(sylls) - 1):
                cur_et = float(sylls[k]["endTime"])
                nxt_st = float(sylls[k + 1]["startTime"])
                gap = nxt_st - cur_et
                if 0.001 < gap <= max_legato_bridge_sec:
                    sylls[k]["endTime"] = round(nxt_st, 3)
                    sylls[k]["durationCs"] = max(
                        5, int(round((sylls[k]["endTime"] - float(sylls[k]["startTime"])) * 100))
                    )

        new_line = dict(line)
        new_line["lineIndex"] = len(out_lines) + 1
        new_line["syllables"] = sylls
        new_line["startTime"] = sylls[0]["startTime"]
        new_line["endTime"] = sylls[-1]["endTime"]
        recompute_line_confidence(new_line)
        out_lines.append(new_line)
    return out_lines


def _find_silence_valley(
    rms_10ms: Optional[np.ndarray],
    rms_hop_sec: float,
    t_lo: float,
    t_hi: float,
    min_valley_sec: float = 0.14,
) -> Optional[Tuple[float, float]]:
    """
    Return (valley_start_sec, valley_end_sec) of the last >= min_valley_sec silence valley
    in [t_lo, t_hi] where rms < max(local_peak * 0.14, 1e-4), or None if no valley exists.
    """
    if rms_10ms is None or len(rms_10ms) <= 10 or rms_hop_sec <= 0.0 or t_hi <= t_lo + min_valley_sec:
        return None
    f_lo = max(0, min(len(rms_10ms) - 1, int(t_lo / rms_hop_sec)))
    f_hi = max(f_lo + 1, min(len(rms_10ms), int(t_hi / rms_hop_sec)))
    seg = rms_10ms[f_lo:f_hi]
    if len(seg) < 4:
        return None
    local_peak = float(np.max(seg))
    if local_peak <= 1e-4:
        return None
    thresh = max(local_peak * 0.14, 1e-4)
    min_frames = max(4, int(round(min_valley_sec / rms_hop_sec)))
    run_start = -1
    run_len = 0
    best_span: Optional[Tuple[int, int]] = None
    for rel in range(len(seg)):
        if float(seg[rel]) < thresh:
            if run_start < 0:
                run_start = rel
            run_len += 1
        else:
            if run_len >= min_frames:
                best_span = (run_start, rel)
            run_start = -1
            run_len = 0
    if run_len >= min_frames:
        best_span = (run_start, len(seg))
    if best_span is None:
        return None
    return ((f_lo + best_span[0]) * rms_hop_sec, (f_lo + best_span[1]) * rms_hop_sec)


def has_phonemic_lyric_evidence(
    em_slice: Any,
    frame_sec: float,
    st: float,
    et: float,
    words: List[str],
    mean_lp: float,
    vocab: Dict[str, int],
    blank_id: int = 0,
    engine_tag: str = "wav2vec2_vi",
    tokenizer_fn: Any = None,
    slice_start_sec: float = 0.0,
) -> bool:
    """
    Verify that an aligned line span carries genuine lexical phoneme evidence rather than a
    wordless vowel/humming vocalization or silence. Trims 0.12s edges on >= 1.2s spans so
    adjacent-line consonant/vowel bleed cannot inflate the score.
    """
    if em_slice is None or getattr(em_slice, "shape", (0,))[0] == 0 or frame_sec <= 0.0:
        return False

    if engine_tag not in ("wav2vec2_vi", "lyric_align_vi"):
        return float(mean_lp) >= -5.0

    if float(mean_lp) < -4.8:
        return False

    eval_st = float(st)
    eval_et = float(et)
    if eval_et - eval_st >= 1.2:
        eval_st += 0.12
        eval_et -= 0.12

    total_f = int(em_slice.shape[0])
    f0 = max(0, min(total_f - 1, int((eval_st - slice_start_sec) / frame_sec)))
    f1 = max(f0 + 1, min(total_f, int((eval_et - slice_start_sec) / frame_sec)))
    sub_em = em_slice[f0:f1]
    if sub_em.shape[0] == 0:
        return False

    import torch

    pred_ids = sub_em.argmax(dim=-1).tolist()
    pipe_id = vocab.get("|", -1)
    greedy_chars = 0
    prev_id = None
    for pid in pred_ids:
        if pid != prev_id:
            if pid != blank_id and pid != pipe_id:
                greedy_chars += 1
            prev_id = pid

    tok_fn = tokenizer_fn or encode_token_for_wav2vec2_vi
    exp_chars = max(1, sum(len(tok_fn(w, vocab)) for w in words))
    greedy_ratio = greedy_chars / float(exp_chars)

    probs = torch.exp(sub_em.float())
    if 0 <= blank_id < probs.shape[-1]:
        probs_nb = probs.clone()
        probs_nb[:, blank_id] = 0.0
    else:
        probs_nb = probs
    mean_nb_p = float(probs_nb.max(dim=-1).values.mean().item()) if probs_nb.shape[0] > 0 else 0.0

    if float(mean_lp) < -3.6 and greedy_ratio < 0.30 and mean_nb_p < 0.06:
        return False
    return True


def compute_anchored_line_window(
    anchor_start: float,
    anchor_end: float,
    prev_committed_end: float,
    next_anchor_start: float,
    prev_gap: float,
    next_gap: float,
    total_dur: float,
    tight: bool = False,
    rms_10ms: Optional[np.ndarray] = None,
    rms_hop_sec: float = 0.01,
) -> Tuple[float, float]:
    """
    Compute a strictly bounded acoustic search window [win_lo, win_hi] around one anchored line.
    Keeps CTC Viterbi ±20ms refinement locked locally to the line's vocal phrase so reverb or
    adjacent songs can never cause multi-second timing drift or 0.3s crushed lines, and never
    bleeds across a silence valley onto the next line's vocal onset.
    """
    valley_clamped = False
    if tight:
        pad_l = 0.32
        pad_r = 0.38
        left_floor = max(0.0, prev_committed_end - 0.04) if prev_committed_end > 0.0 else 0.0
        if next_anchor_start < total_dur:
            if next_gap >= 0.8:
                right_ceil = min(total_dur, next_anchor_start - 0.05)
            elif next_gap >= 0.45:
                right_ceil = min(total_dur, next_anchor_start - 0.04)
            else:
                right_ceil = min(total_dur, next_anchor_start + 0.16)
        else:
            right_ceil = total_dur
    else:
        pad_l = 1.05 if prev_gap >= 1.5 else 0.70
        if next_gap >= 1.2:
            pad_r = min(2.20, max(1.25, next_gap - 0.10))
        else:
            pad_r = 0.75
        left_floor = max(0.0, prev_committed_end - 0.06) if prev_committed_end > 0.0 else 0.0
        if next_anchor_start < total_dur:
            if next_gap >= 0.8:
                right_ceil = min(total_dur, next_anchor_start - 0.08)
            elif next_gap >= 0.45:
                right_ceil = min(total_dur, next_anchor_start - 0.04)
            else:
                right_ceil = min(total_dur, next_anchor_start + 0.35)
        else:
            right_ceil = total_dur

        # Folk/Melisma Finale Window Expansion:
        # If Whisper/ASR cut off early during a 3-6s held melisma (e.g. final "ơi~~~~~" at song end)
        # while continuous active vocal energy persists past anchor_end, expand pad_r along active
        # vocal energy up to +5.2s so CTC sees the complete sustained phrase.
        if next_gap >= 2.2 and rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0.0:
            fa_l = max(0, min(len(rms_10ms) - 1, int(anchor_start / rms_hop_sec)))
            fb_l = max(fa_l + 1, min(len(rms_10ms), int(anchor_end / rms_hop_sec)))
            line_pk = float(np.max(rms_10ms[fa_l:fb_l])) if fb_l > fa_l else 0.0
            if line_pk > 1e-4:
                scan_hi_sec = min(right_ceil, anchor_end + 5.20)
                f_scan_end = max(fb_l, min(len(rms_10ms), int(scan_hi_sec / rms_hop_sec)))
                if f_scan_end > fb_l + 15:
                    s_th = max(line_pk * 0.16, 1e-4)
                    # Require active vocal right around anchor_end before scanning forward
                    if float(np.max(rms_10ms[max(0, fb_l - 4) : min(len(rms_10ms), fb_l + 4)])) >= s_th:
                        cur_act_f = fb_l
                        q_run = 0
                        min_stop_f = max(12, int(round(0.35 / rms_hop_sec)))
                        for fi in range(fb_l, f_scan_end):
                            if float(rms_10ms[fi]) >= s_th:
                                cur_act_f = fi
                                q_run = 0
                            else:
                                q_run += 1
                                if q_run >= min_stop_f:
                                    break
                        sustain_end_sec = (cur_act_f + 4) * rms_hop_sec
                        if sustain_end_sec > anchor_end + pad_r:
                            pad_r = min(5.40, (sustain_end_sec - anchor_end) + 0.35)

    if next_anchor_start < total_dur and next_gap < 0.8 and rms_10ms is not None:
        v_lo = max(anchor_start, next_anchor_start - 0.90)
        v_hi = min(total_dur, next_anchor_start + 0.08)
        valley = _find_silence_valley(rms_10ms, rms_hop_sec, v_lo, v_hi, min_valley_sec=0.14)
        if valley is not None:
            _v_st, v_et = valley
            right_ceil = min(right_ceil, v_et - 0.02, next_anchor_start - 0.04)
            valley_clamped = True

    win_lo = max(left_floor, anchor_start - pad_l)
    win_hi = min(right_ceil, anchor_end + pad_r)
    if win_hi < win_lo + 0.35:
        win_hi = min(right_ceil, max(win_lo + 0.35, anchor_end + 0.25))
    if win_hi <= win_lo + 0.08:
        win_lo = max(0.0, min(win_lo, win_hi - 0.35))
    if win_lo >= win_hi:
        win_lo = max(0.0, min(anchor_start, total_dur - 0.35))
        win_hi = min(
            right_ceil if right_ceil > win_lo + 0.08 else total_dur,
            max(win_lo + 0.35, anchor_end),
        )
    return win_lo, win_hi


def _find_dead_silence_chasm_in_spans(
    spans: List[Tuple[float, float]],
    rms_10ms: Optional[np.ndarray],
    rms_hop_sec: float = 0.01,
    min_gap_sec: float = 2.0,
    min_silence_sec: float = 1.50,
) -> Optional[Tuple[int, float, float]]:
    """
    Detect when two consecutive words inside ONE line are separated by a wide dead-silence /
    instrumental chasm (>= min_gap_sec gap containing >= min_silence_sec continuous silence
    below 12% of the line's peak vocal RMS, or an unconditional >= 3.2s gap).
    Returns (split_after_word_idx, silence_start_sec, silence_end_sec) or None.
    """
    wc = len(spans)
    if wc < 2:
        return None
    l_st = float(spans[0][0])
    l_et = float(spans[-1][1])
    line_peak = 0.0
    if rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0.0:
        pa = max(0, min(len(rms_10ms) - 1, int(l_st / rms_hop_sec)))
        pb = max(pa + 1, min(len(rms_10ms), int(l_et / rms_hop_sec)))
        line_peak = float(np.max(rms_10ms[pa:pb])) if pb > pa else 0.0
    sil_th = max(line_peak * 0.12, 1e-4)
    min_sil_f = max(20, int(round(min_silence_sec / max(1e-4, rms_hop_sec))))

    for k in range(wc - 1):
        g_st = float(spans[k][1])
        g_et = float(spans[k + 1][0])
        gap = g_et - g_st
        if gap < min_gap_sec:
            continue
        has_continuous_melisma = False
        if rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0.0 and line_peak > 1e-4:
            fa = max(0, min(len(rms_10ms) - 1, int(g_st / rms_hop_sec)))
            fb = max(fa + 1, min(len(rms_10ms), int(g_et / rms_hop_sec)))
            run_st = -1
            run_len = 0
            max_q_run = 0
            for fi in range(fa, fb):
                if float(rms_10ms[fi]) < sil_th:
                    if run_st < 0:
                        run_st = fi
                    run_len += 1
                    if run_len > max_q_run:
                        max_q_run = run_len
                    if run_len >= min_sil_f:
                        # Extend to end of this silent run
                        fe = fi + 1
                        while fe < fb and float(rms_10ms[fe]) < sil_th:
                            fe += 1
                        return (k, run_st * rms_hop_sec, fe * rms_hop_sec)
                else:
                    run_st = -1
                    run_len = 0
            seg_g = rms_10ms[fa:fb]
            if len(seg_g) > 0:
                act_frac = float(np.mean(seg_g >= max(line_peak * 0.16, 1e-4)))
                if act_frac >= 0.62 and max_q_run < max(15, int(round(0.45 / max(1e-4, rms_hop_sec)))):
                    has_continuous_melisma = True
        if gap >= (7.2 if has_continuous_melisma else 3.2):
            return (k, g_st, g_et)
    return None


def _realign_line_escaping_chasm(
    words: List[str],
    spans: List[Tuple[float, float]],
    scores: List[float],
    full_emission: Any,
    emission_offset_sec: float,
    frame_sec: float,
    vocab: Dict[str, int],
    device: Any,
    blank_id: int,
    tokenizer_fn: Any,
    rms_10ms: Optional[np.ndarray],
    rms_hop_sec: float = 0.01,
    win_floor: float = 0.0,
    win_ceil: float = 999999.0,
) -> Tuple[List[Tuple[float, float]], List[float]]:
    """
    If CTC Viterbi jumped 1+ words of a single line across a dead-silence / instrumental chasm
    (e.g. 'đi' at 29.0s -> 'thôi' jumping 14.3s onto a DJ blip at 44.3s, or Chorus 2 jumping
    into Chorus 3), tightly re-align the line inside its dominant contiguous vocal side!
    """
    chasm = _find_dead_silence_chasm_in_spans(spans, rms_10ms, rms_hop_sec)
    if chasm is None:
        return spans, scores
    split_k, sil_st, sil_et = chasm
    n_left = split_k + 1
    n_right = len(words) - n_left
    # Prefer the larger side (tie-break: left side which stays continuous with previous line)
    keep_left = n_left >= n_right
    if keep_left:
        sub_lo = max(win_floor, float(spans[0][0]) - 0.25)
        sub_hi = min(win_ceil, max(sub_lo + 0.55, sil_st + 0.20))
    else:
        sub_lo = max(win_floor, sil_et - 0.20)
        sub_hi = min(win_ceil, max(sub_lo + 0.55, float(spans[-1][1]) + 0.25))

    total_frames = int(full_emission.shape[0])
    f0 = max(0, min(total_frames - 1, int((sub_lo - emission_offset_sec) / frame_sec)))
    f1 = max(f0 + 1, min(total_frames, int((sub_hi - emission_offset_sec) / frame_sec)))
    if f1 <= f0 + 4:
        return spans, scores
    re_det = align_word_block_detailed(
        full_emission[f0:f1],
        emission_offset_sec + f0 * frame_sec,
        frame_sec,
        words,
        vocab,
        device,
        blank_id=blank_id,
        tokenizer_fn=tokenizer_fn,
    )
    if re_det is not None and len(re_det[0]) == len(words):
        re_spans, re_scores = re_det
        if _find_dead_silence_chasm_in_spans(re_spans, rms_10ms, rms_hop_sec) is None:
            return re_spans, re_scores
    return spans, scores


def _trim_edge_bleed_in_line(
    words: List[str],
    spans: List[Tuple[float, float]],
    scores: List[float],
    full_emission: Any,
    emission_offset_sec: float,
    frame_sec: float,
    vocab: Dict[str, int],
    device: Any,
    blank_id: int,
    tokenizer_fn: Any,
    rms_10ms: Optional[np.ndarray],
    rms_hop_sec: float = 0.01,
    win_floor: float = 0.0,
    win_ceil: float = 999999.0,
) -> Tuple[List[Tuple[float, float]], List[float]]:
    """
    Prevent first/last word of a closed-window line from bleeding across a dead-air pause
    or previous line's reverb tail (e.g. pulling word 1 back 2s onto a prior echo).
    """
    if len(words) < 3 or len(spans) != len(words):
        return spans, scores
    total_frames = int(full_emission.shape[0])
    old_mean = float(np.mean(scores)) if scores else -10.0

    # 1. Leading bleed check: word 0 stretches >= 1.15s before word 1 starts compared to line pace
    rest_dur = max(0.25, float(spans[-1][1]) - float(spans[1][0]))
    rest_pace = rest_dur / float(max(1, len(words) - 1))
    lead_span = float(spans[1][0]) - float(spans[0][0])
    if lead_span >= max(1.15, rest_pace * 2.4):
        tight_lo = max(win_floor, float(spans[1][0]) - max(0.55, rest_pace * 1.45))
        tight_hi = min(win_ceil, float(spans[-1][1]) + 0.15)
        f0 = max(0, min(total_frames - 1, int((tight_lo - emission_offset_sec) / frame_sec)))
        f1 = max(f0 + 1, min(total_frames, int((tight_hi - emission_offset_sec) / frame_sec)))
        if f1 > f0 + 6:
            re_det = align_word_block_detailed(
                full_emission[f0:f1],
                emission_offset_sec + f0 * frame_sec,
                frame_sec,
                words,
                vocab,
                device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
            )
            if re_det is not None and len(re_det[0]) == len(words):
                re_spans, re_scores = re_det
                re_mean = float(np.mean(re_scores)) if re_scores else -10.0
                if (float(re_spans[0][0]) - float(spans[0][0])) >= 0.45 and re_mean >= old_mean - 0.65:
                    spans, scores = re_spans, re_scores
                    old_mean = re_mean

    # 2. Trailing bleed check: huge silence gap >= 0.85s right before the final word
    #    (skip if continuous active vocal melisma fills the gap — e.g. folk held "ơi~~~~~")
    if len(words) >= 3:
        tail_gap = float(spans[-1][0]) - float(spans[-2][1])
        if tail_gap >= 0.85:
            is_active_melisma_gap = False
            if rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0.0:
                la = max(0, min(len(rms_10ms) - 1, int(float(spans[0][0]) / rms_hop_sec)))
                lb = max(la + 1, min(len(rms_10ms), int(float(spans[-1][1]) / rms_hop_sec)))
                l_pk = float(np.max(rms_10ms[la:lb])) if lb > la else 0.0
                ga = max(0, min(len(rms_10ms) - 1, int(float(spans[-2][1]) / rms_hop_sec)))
                gb = max(ga + 1, min(len(rms_10ms), int(float(spans[-1][0]) / rms_hop_sec)))
                if l_pk > 1e-4 and gb > ga + 5:
                    seg_t = rms_10ms[ga:gb]
                    q_th = max(l_pk * 0.14, 1e-4)
                    q_run = 0
                    max_q = 0
                    for v in seg_t:
                        if float(v) < q_th:
                            q_run += 1
                            if q_run > max_q:
                                max_q = q_run
                        else:
                            q_run = 0
                    if (
                        float(np.mean(seg_t >= max(l_pk * 0.16, 1e-4))) >= 0.62
                        and max_q < max(12, int(round(0.35 / rms_hop_sec)))
                    ):
                        is_active_melisma_gap = True
            if not is_active_melisma_gap:
                head_dur = max(0.25, float(spans[-2][1]) - float(spans[0][0]))
                head_pace = head_dur / float(max(1, len(words) - 1))
                tight_lo = max(win_floor, float(spans[0][0]) - 0.15)
                tight_hi = min(win_ceil, float(spans[-2][1]) + max(0.85, head_pace * 2.0))
                f0 = max(0, min(total_frames - 1, int((tight_lo - emission_offset_sec) / frame_sec)))
                f1 = max(f0 + 1, min(total_frames, int((tight_hi - emission_offset_sec) / frame_sec)))
                if f1 > f0 + 6:
                    re_det = align_word_block_detailed(
                        full_emission[f0:f1],
                        emission_offset_sec + f0 * frame_sec,
                        frame_sec,
                        words,
                        vocab,
                        device,
                        blank_id=blank_id,
                        tokenizer_fn=tokenizer_fn,
                    )
                    if re_det is not None and len(re_det[0]) == len(words):
                        re_spans, re_scores = re_det
                        re_mean = float(np.mean(re_scores)) if re_scores else -10.0
                        if (float(spans[-1][1]) - float(re_spans[-1][1])) >= 0.55 and re_mean >= old_mean - 0.65:
                            spans, scores = re_spans, re_scores

    return spans, scores


def validate_ctc_line_spans(
    spans: List[Tuple[float, float]],
    word_scores: List[float],
    anchor_start: float,
    anchor_end: float,
    prev_gap: float,
    next_gap: float,
    lp_floor: float = -7.2,
    rms_10ms: Optional[np.ndarray] = None,
    rms_hop_sec: float = 0.01,
) -> Tuple[bool, str]:
    """
    Strict per-line CTC sanity guard. Rejects degenerate crushed lines (e.g. >7 words/sec),
    wildly stretched silence-eating lines, excessive anchor drift, huge dead holes / silence
    chasms, per-word crush imbalance, or low phoneme log-prob confidence so CTC can only improve timing.
    """
    wc = len(spans)
    if wc == 0:
        return False, "empty"

    c_st = float(spans[0][0])
    c_et = float(spans[-1][1])
    c_dur = c_et - c_st
    a_dur = max(0.10, float(anchor_end) - float(anchor_start))
    mean_lp = float(np.mean(word_scores)) if word_scores else -10.0

    # 1. Crushed / unnatural supersonic speed guard
    natural_min_dur = max(0.24, wc * 0.145)
    min_dur = min(natural_min_dur, a_dur * 0.78)
    if wc >= 2 and c_dur < min_dur:
        return False, "crushed"

    # Check whether continuous active vocal sustain supports an extended folk/melisma hold
    has_active_finale_sustain = False
    val_line_peak = 0.0
    if rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0.0:
        va0 = max(0, min(len(rms_10ms) - 1, int(c_st / rms_hop_sec)))
        vb0 = max(va0 + 1, min(len(rms_10ms), int(c_et / rms_hop_sec)))
        val_seg = rms_10ms[va0:vb0]
        val_line_peak = float(np.max(val_seg)) if len(val_seg) > 0 else 0.0
        if next_gap >= 2.0 and val_line_peak > 1e-4 and len(val_seg) > 10:
            q_th = max(val_line_peak * 0.14, 1e-4)
            q_run = 0
            max_q = 0
            for v in val_seg:
                if float(v) < q_th:
                    q_run += 1
                    if q_run > max_q:
                        max_q = q_run
                else:
                    q_run = 0
            if (
                float(np.mean(val_seg >= max(val_line_peak * 0.16, 1e-4))) >= 0.65
                and max_q < max(15, int(round(0.45 / rms_hop_sec)))
            ):
                has_active_finale_sustain = True

    # 2. Wildly stretched silence-swallowing guard (hard absolute ceiling prevents bloated anchors bypassing)
    hard_dur_cap = max(8.5, wc * 1.25)
    max_dur = min(hard_dur_cap, max(a_dur * 1.65 + 0.55, wc * 0.95, 2.8 if wc <= 2 else 0.0))
    if has_active_finale_sustain:
        max_dur = max(max_dur, min(hard_dur_cap, 7.2))
    if c_dur > max_dur:
        return False, "stretched"

    # 3. Anchor drift guard (asymmetric for high-confidence forward leading-silence trim:
    #    if Whisper started 1.0-3.2s early on a previous line's held tail + pause and CTC locks
    #    cleanly forward with strong lp, allow trimming that leading silence while keeping backward
    #    drift strictly bounded!)
    max_st_back_drift = 1.45 if prev_gap >= 1.5 else 0.95
    is_bloated_anchor = a_dur >= max(3.4, wc * 0.52)
    fwd_cap = min(3.5, a_dur * 0.62) if is_bloated_anchor else min(2.0, a_dur * 0.58)
    max_st_fwd_drift = (
        max(max_st_back_drift, fwd_cap)
        if (c_st > anchor_start and c_et <= anchor_end + 0.95 and mean_lp >= max(lp_floor + 1.5, -2.0))
        else max_st_back_drift
    )
    base_et_back_drift = 1.55 if next_gap >= 1.5 else 1.05
    max_et_back_drift = (
        max(base_et_back_drift, min(2.6, a_dur * 0.38))
        if (is_bloated_anchor and c_et < anchor_end and c_st >= anchor_start - 0.50 and mean_lp >= max(lp_floor + 2.0, -2.5))
        else base_et_back_drift
    )
    tail_scores = word_scores[-min(2, len(word_scores)) :] if word_scores else [-10.0]
    strong_fwd_tail = (
        c_et > anchor_end
        and next_gap >= 1.0
        and mean_lp >= max(lp_floor + 2.0, -2.5)
        and min(tail_scores) >= -3.5
    )
    max_et_fwd_drift = (
        min(2.40, max(max_et_back_drift, next_gap - 0.08))
        if strong_fwd_tail
        else max_et_back_drift
    )
    if has_active_finale_sustain and c_et > anchor_end and mean_lp >= max(lp_floor + 1.0, -3.5):
        max_et_fwd_drift = max(max_et_fwd_drift, min(5.2, next_gap - 0.10))
    if (anchor_start - c_st) > max_st_back_drift or (c_st - anchor_start) > max_st_fwd_drift:
        return False, "start_drift"
    if (anchor_end - c_et) > max_et_back_drift or (c_et - anchor_end) > max_et_fwd_drift:
        return False, "end_drift"

    # 4. Internal dead-hole & dead-silence chasm guard (hard absolute 2.8s cap even on bloated anchors,
    #    exempting verified continuous-vocal final melisma gaps <= 6.2s so onset pullback can anchor them)
    if wc >= 2 and _find_dead_silence_chasm_in_spans(spans, rms_10ms, rms_hop_sec, min_gap_sec=2.0, min_silence_sec=1.55) is not None:
        return False, "silence_chasm"
    if wc >= 3:
        igap_lim = min(2.8, max(2.2, a_dur * 0.78))
        for k in range(1, wc):
            igap = float(spans[k][0]) - float(spans[k - 1][1])
            if igap > igap_lim:
                is_active_final_melisma = False
                if (
                    k == wc - 1
                    and igap <= 6.2
                    and rms_10ms is not None
                    and len(rms_10ms) > 10
                    and rms_hop_sec > 0.0
                    and val_line_peak > 1e-4
                ):
                    ga = max(0, min(len(rms_10ms) - 1, int(float(spans[k - 1][1]) / rms_hop_sec)))
                    gb = max(ga + 1, min(len(rms_10ms), int(float(spans[k][0]) / rms_hop_sec)))
                    seg_ig = rms_10ms[ga:gb]
                    if len(seg_ig) > 8:
                        q_th = max(val_line_peak * 0.14, 1e-4)
                        q_run = 0
                        max_q = 0
                        for v in seg_ig:
                            if float(v) < q_th:
                                q_run += 1
                                if q_run > max_q:
                                    max_q = q_run
                            else:
                                q_run = 0
                        if (
                            float(np.mean(seg_ig >= max(val_line_peak * 0.16, 1e-4))) >= 0.62
                            and max_q < max(12, int(round(0.40 / rms_hop_sec)))
                        ):
                            is_active_final_melisma = True
                if not is_active_final_melisma:
                    return False, "internal_hole"

    # 5. Per-word crush imbalance guard (catches 1 word eating reverb >= 1.1s while a 4-word suffix collapses < 0.44s)
    if wc >= 5:
        w_durs = [
            max(0.05, (float(spans[k + 1][0]) if k + 1 < wc else c_et) - float(spans[k][0]))
            for k in range(wc)
        ]
        max_w = max(w_durs)
        min_4w = min(
            (float(spans[k + 4][0]) if k + 4 < wc else c_et) - float(spans[k][0])
            for k in range(wc - 3)
        )
        if max_w >= 1.10 and min_4w < 0.44:
            return False, "word_crush"

    # 6. Phoneme emission log-prob confidence floor
    if mean_lp < lp_floor:
        return False, "low_confidence"

    return True, "ok"


def select_best_acoustic_hole_candidate(
    evaluated_candidates: List[Dict[str, Any]],
    control_scores: List[float],
    hole_start: float,
    hole_end: float,
) -> Optional[Dict[str, Any]]:
    """
    Pure Bayesian decision rule for Tier-3B Direct MMS_FA Acoustic Hole Verification.
    Competes candidate official lyric lines against unrelated null-control lines directly on
    20ms vocal phoneme posteriors, rejecting DJ chops/instrumentals while rescuing reverb-dropped lines.
    """
    hole_dur = max(0.5, float(hole_end) - float(hole_start))
    control_ref = max(control_scores) if control_scores else -5.8

    valid: List[Dict[str, Any]] = []
    for cand in evaluated_candidates:
        spans = cand.get("spans") or []
        words = cand.get("words") or []
        wc = len(words)
        if wc < 3 or len(spans) != wc:
            continue
        c_st = float(spans[0][0])
        c_et = float(spans[-1][1])
        c_dur = c_et - c_st
        if c_dur < max(0.55, wc * 0.145):
            continue
        wps = wc / max(0.05, c_dur)
        if wps < 1.25 or wps > 6.5:
            continue
        max_igap = max((float(spans[k][0]) - float(spans[k - 1][1]) for k in range(1, wc)), default=0.0)
        if max_igap > max(1.9, hole_dur * 0.65):
            continue
        overlap = min(hole_end + 0.15, c_et) - max(hole_start - 0.15, c_st)
        if overlap < max(0.45, c_dur * 0.5):
            continue
        if c_dur < min(1.0, hole_dur * 0.32):
            continue
        if cand.get("phonemic_ok") is False:
            continue
        cand_lp = float(cand.get("mean_lp", -99.0))
        if cand.get("greedy_ratio") is not None and cand.get("mean_nb_p") is not None:
            if cand_lp < -4.8 or (
                cand_lp < -3.6
                and float(cand["greedy_ratio"]) < 0.30
                and float(cand["mean_nb_p"]) < 0.06
            ):
                continue
        valid.append(cand)

    if not valid:
        return None

    valid.sort(key=lambda c: float(c.get("mean_lp", -99.0)), reverse=True)
    best = valid[0]
    best_lp = float(best.get("mean_lp", -99.0))
    margin = best_lp - control_ref

    if best_lp >= -4.8 and margin >= 0.75:
        return best
    if best_lp >= -5.35 and margin >= 1.15:
        return best
    return None


def recover_uncovered_vocal_holes_via_mms(
    lines: List[Dict[str, Any]],
    hole_specs: List[Dict[str, Any]],
    full_emission: Any,
    frame_sec: float,
    total_dur: float,
    vocab: Dict[str, int],
    device: Any,
    blank_id: int = 0,
    tokenizer_fn: Any = None,
    rms_10ms: Optional[np.ndarray] = None,
    rms_hop_sec: float = 0.01,
    engine_tag: str = "auto",
    acoustic_feats: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """
    Tier-3B: Score candidate official lines for any remaining uncovered active-vocal holes directly
    against already-computed 20ms MMS_FA / Wav2Vec2-VN phoneme posteriors and insert verified rescues in order.
    """
    if not hole_specs:
        return lines

    eff_engine = (
        ("wav2vec2_vi" if (blank_id != 0 or len(vocab) > 60) else "mms_fa")
        if engine_tag == "auto"
        else engine_tag
    )
    out_lines = [dict(l) for l in lines]
    total_frames = full_emission.shape[0]
    inserted_any = False

    for spec in hole_specs:
        h_st = max(0.0, float(spec.get("start", 0.0)))
        h_et = min(total_dur, float(spec.get("end", 0.0)))
        if h_et - h_st < 1.1:
            continue
        role = str(spec.get("role") or "Nam")
        raw_cands = spec.get("candidates") or []
        raw_controls = spec.get("controls") or []
        if not raw_cands:
            continue

        # Bound window strictly to avoid invading existing anchored (non-fallback) lines
        prev_bound = 0.0
        next_bound = total_dur
        for existing in out_lines:
            if existing.get("_isWhisperFallback"):
                continue
            est = float(existing.get("startTime", 0.0))
            eet = float(existing.get("endTime", 0.0))
            if eet <= h_st + 0.18 and eet > prev_bound:
                prev_bound = eet
            if est >= h_et - 0.18 and est < next_bound:
                next_bound = est

        win_lo = max(0.0, prev_bound + 0.02 if prev_bound > 0 else 0.0, h_st - 0.25)
        win_hi = min(total_dur, next_bound - 0.02 if next_bound < total_dur else total_dur, h_et + 0.25)
        if rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0.0:
            if prev_bound > 0.0:
                pv = _find_silence_valley(
                    rms_10ms, rms_hop_sec, max(0.0, prev_bound - 0.08), min(h_et, prev_bound + 0.90), min_valley_sec=0.14
                )
                if pv is not None:
                    win_lo = max(win_lo, pv[0] + 0.02, prev_bound + 0.04)
            if next_bound < total_dur:
                nv = _find_silence_valley(
                    rms_10ms, rms_hop_sec, max(h_st, next_bound - 0.90), min(total_dur, next_bound + 0.08), min_valley_sec=0.14
                )
                if nv is not None:
                    win_hi = min(win_hi, nv[1] - 0.02, next_bound - 0.04)
        if win_hi - win_lo < 0.8:
            continue

        f0 = max(0, min(total_frames - 1, int(win_lo / frame_sec)))
        f1 = max(f0 + 1, min(total_frames, int(win_hi / frame_sec)))
        em_slice = full_emission[f0:f1]
        win_start_sec = f0 * frame_sec

        control_scores: List[float] = []
        for ctrl_txt in raw_controls[:4]:
            ctrl_words = tokenize_lyric_words(str(ctrl_txt or ""))
            if len(ctrl_words) < 3:
                continue
            c_res = align_word_block_detailed(
                em_slice, win_start_sec, frame_sec, ctrl_words, vocab, device,
                blank_id=blank_id, tokenizer_fn=tokenizer_fn
            )
            if c_res is not None:
                _, c_sc = c_res
                if c_sc:
                    control_scores.append(float(np.mean(c_sc)))

        evaluated: List[Dict[str, Any]] = []
        for cand in raw_cands[:10]:
            cand_lines = [str(x).strip() for x in (cand.get("lines") or []) if str(x).strip()]
            if not cand_lines:
                continue
            words: List[str] = []
            counts: List[int] = []
            for cl in cand_lines:
                toks = tokenize_lyric_words(cl)
                if toks:
                    counts.append(len(toks))
                    words.extend(toks)
            if len(words) < 3:
                continue
            res = align_word_block_detailed(
                em_slice, win_start_sec, frame_sec, words, vocab, device,
                blank_id=blank_id, tokenizer_fn=tokenizer_fn
            )
            if res is None:
                continue
            spans, scores = res
            if len(spans) != len(words) or not scores:
                continue
            cand_mean_lp = float(np.mean(scores))
            phonemic_ok = has_phonemic_lyric_evidence(
                em_slice,
                frame_sec,
                float(spans[0][0]),
                float(spans[-1][1]),
                words,
                cand_mean_lp,
                vocab,
                blank_id=blank_id,
                engine_tag=eff_engine,
                tokenizer_fn=tokenizer_fn,
                slice_start_sec=win_start_sec,
            )
            evaluated.append(
                {
                    "lines": cand_lines,
                    "counts": counts,
                    "words": words,
                    "spans": spans,
                    "scores": scores,
                    "mean_lp": cand_mean_lp,
                    "phonemic_ok": phonemic_ok,
                }
            )

        winner = select_best_acoustic_hole_candidate(evaluated, control_scores, h_st, h_et)
        if not winner:
            continue

        # Remove any raw Whisper fallback lines inside this recovered hole before inserting verified official lines
        out_lines = [
            ex
            for ex in out_lines
            if not (
                ex.get("_isWhisperFallback")
                and (min(float(ex.get("endTime", 0.0)), h_et + 0.25) - max(float(ex.get("startTime", 0.0)), h_st - 0.25))
                > 0.15
            )
        ]

        cursor = 0
        prev_hole_line_end = win_lo
        for idx_c, wc in enumerate(winner["counts"]):
            line_words = winner["words"][cursor : cursor + wc]
            line_spans = winner["spans"][cursor : cursor + wc]
            line_scores = (winner.get("scores") or [])[cursor : cursor + wc]
            cursor += wc
            sylls = snap_and_regularize_line_syllables(
                words=line_words,
                spans=line_spans,
                right_limit=win_hi,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                is_tight_next=(idx_c + 1 < len(winner["counts"])),
                word_scores=line_scores if len(line_scores) == len(line_words) else None,
                is_fallback=False,
                engine_tag=eff_engine,
                acoustic_feats=acoustic_feats,
                is_recovered=True,
                left_limit=prev_hole_line_end,
            )
            if not sylls:
                continue
            st_line = sylls[0]["startTime"]
            et_line = sylls[-1]["endTime"]
            prev_hole_line_end = max(prev_hole_line_end, et_line)
            overlaps = any(
                (min(float(ex.get("endTime", 0.0)), et_line) - max(float(ex.get("startTime", 0.0)), st_line)) > 0.25
                for ex in out_lines
            )
            if overlaps:
                continue
            out_lines.append(
                {
                    "lineIndex": len(out_lines) + 1,
                    "role": role,
                    "text": " ".join(s["text"] for s in sylls),
                    "startTime": st_line,
                    "endTime": et_line,
                    "syllables": sylls,
                    "_preAlignedByHoleRecovery": True,
                }
            )
            inserted_any = True

    if inserted_any:
        out_lines.sort(key=lambda l: float(l.get("startTime", 0.0)))
        for idx, l in enumerate(out_lines):
            l["lineIndex"] = idx + 1
    return out_lines


def align_closed_window_lines(
    line_texts: List[str],
    role: str,
    win_start_sec: float,
    win_end_sec: float,
    full_emission: Any,
    emission_offset_sec: float,
    frame_sec: float,
    vocab: Dict[str, int],
    device: Any,
    blank_id: int,
    tokenizer_fn: Any,
    rms_10ms: Optional[np.ndarray] = None,
    rms_hop_sec: float = 0.01,
    engine_tag: str = "wav2vec2_vi",
    acoustic_feats: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """
    Closed-Window Forced Alignment (Pro Studio Region / Stanza Anchor Mode):
    Locks an exact user-provided list of lyric lines into [win_start_sec, win_end_sec]
    with ±20ms CTC precision + per-word anti-crush & onset-snap regularization.
    """
    clean_lines = [t.strip() for t in line_texts if str(t or "").strip()]
    if not clean_lines or win_end_sec <= win_start_sec + 0.15:
        return []

    total_frames = full_emission.shape[0]
    f0 = max(0, min(total_frames - 1, int((win_start_sec - emission_offset_sec) / frame_sec)))
    f1 = max(f0 + 1, min(total_frames, int((win_end_sec - emission_offset_sec) / frame_sec)))
    em_slice = full_emission[f0:f1]
    slice_start_sec = emission_offset_sec + f0 * frame_sec

    all_words: List[str] = []
    line_counts: List[int] = []
    for txt in clean_lines:
        toks = tokenize_lyric_words(txt)
        if toks:
            line_counts.append(len(toks))
            all_words.extend(toks)
    if not all_words:
        return []

    detailed = align_word_block_detailed(
        em_slice,
        slice_start_sec,
        frame_sec,
        all_words,
        vocab,
        device,
        blank_id=blank_id,
        tokenizer_fn=tokenizer_fn,
    )

    out_lines: List[Dict[str, Any]] = []
    if detailed is not None and len(detailed[0]) == len(all_words):
        spans_all = detailed[0]
        scores_all = detailed[1]
        cursor = 0
        for idx, wc in enumerate(line_counts):
            l_words = all_words[cursor : cursor + wc]
            l_spans = spans_all[cursor : cursor + wc]
            l_scores = scores_all[cursor : cursor + wc]
            cursor += wc
            next_st = spans_all[cursor][0] if cursor < len(spans_all) else win_end_sec
            # Lookahead guard for folk/melisma leading spikes: if the next line starts with a
            # tiny spiky open/nasal word (e.g. "Ơi" firing 0.8s late on the closing -i glide),
            # cap the current line's right ceiling at the phrase-boundary vocal valley so the
            # current line's sustain never steals the next line's leading melisma attack.
            if (
                cursor < len(spans_all)
                and rms_10ms is not None
                and len(rms_10ms) > 10
                and rms_hop_sec > 0.0
            ):
                nxt_w = all_words[cursor]
                nxt_w_dur = float(spans_all[cursor][1]) - float(spans_all[cursor][0])
                if engine_tag != "lyric_align_vi" and nxt_w_dur <= 0.24 and classify_vi_coda(nxt_w) in ("open", "nasal"):
                    v_lo = max(float(l_spans[-1][0]) + 0.30, next_st - 1.35)
                    v_hi = next_st - 0.14
                    if v_hi > v_lo + 0.12:
                        va = max(0, min(len(rms_10ms) - 1, int(v_lo / rms_hop_sec)))
                        vb = max(va + 1, min(len(rms_10ms), int(v_hi / rms_hop_sec)))
                        if vb > va + 8:
                            seg_v = rms_10ms[va:vb]
                            sm_v = np.convolve(seg_v, np.array([0.25, 0.5, 0.25], dtype=np.float32), mode="same")
                            v_rel = int(np.argmin(sm_v))
                            v_val = float(sm_v[v_rel])
                            post_f = min(len(rms_10ms), int(next_st / rms_hop_sec))
                            post_seg = rms_10ms[va + v_rel : max(va + v_rel + 1, post_f)]
                            post_pk = float(np.max(post_seg)) if len(post_seg) > 0 else 0.0
                            if post_pk > 1e-4 and v_val < post_pk * 0.65:
                                next_st = min(next_st, (va + v_rel) * rms_hop_sec)
            prev_floor = out_lines[-1]["endTime"] if out_lines else win_start_sec
            l_spans, l_scores = _realign_line_escaping_chasm(
                words=l_words,
                spans=l_spans,
                scores=l_scores,
                full_emission=full_emission,
                emission_offset_sec=emission_offset_sec,
                frame_sec=frame_sec,
                vocab=vocab,
                device=device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                win_floor=prev_floor,
                win_ceil=min(win_end_sec, next_st),
            )
            l_spans, l_scores = _trim_edge_bleed_in_line(
                words=l_words,
                spans=l_spans,
                scores=l_scores,
                full_emission=full_emission,
                emission_offset_sec=emission_offset_sec,
                frame_sec=frame_sec,
                vocab=vocab,
                device=device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                win_floor=prev_floor,
                win_ceil=min(win_end_sec, next_st),
            )
            sylls = snap_and_regularize_line_syllables(
                words=l_words,
                spans=l_spans,
                right_limit=min(win_end_sec, next_st),
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                is_tight_next=(idx + 1 < len(line_counts)),
                word_scores=l_scores,
                is_fallback=False,
                engine_tag=engine_tag,
                acoustic_feats=acoustic_feats,
                next_line_start=(next_st if idx + 1 < len(line_counts) else win_end_sec),
                left_limit=prev_floor,
            )
            if sylls:
                out_lines.append(
                    recompute_line_confidence(
                        {
                            "lineIndex": idx + 1,
                            "role": role,
                            "text": " ".join(s["text"] for s in sylls),
                            "startTime": sylls[0]["startTime"],
                            "endTime": sylls[-1]["endTime"],
                            "syllables": sylls,
                        }
                    )
                )
        if out_lines:
            return out_lines

    # Graceful even fallback inside [win_start_sec, win_end_sec] if window was too tiny for CTC
    total_w = max(1, len(all_words))
    step = (win_end_sec - win_start_sec) / float(total_w)
    cursor = 0
    for idx, wc in enumerate(line_counts):
        sylls = []
        for _ in range(wc):
            t0 = win_start_sec + cursor * step
            t1 = win_start_sec + (cursor + 1) * step
            lp_v, conf_v, unc_v = calibrate_ctc_word_confidence(-10.0, engine_tag=engine_tag, is_fallback=True)
            sylls.append(
                {
                    "text": all_words[cursor],
                    "startTime": round(t0, 3),
                    "endTime": round(max(t0 + 0.06, t1), 3),
                    "logProb": lp_v,
                    "confidence": conf_v,
                    "unc": unc_v,
                    "isFallback": True,
                }
            )
            cursor += 1
        out_lines.append(
            recompute_line_confidence(
                {
                    "lineIndex": idx + 1,
                    "role": role,
                    "text": " ".join(s["text"] for s in sylls),
                    "startTime": sylls[0]["startTime"],
                    "endTime": sylls[-1]["endTime"],
                    "syllables": sylls,
                }
            )
        )
    return out_lines


def run_ctc_forced_alignment(
    vocals_path: Path,
    lines_input: List[Dict[str, Any]],
    output_json: Path,
    mode: str = "anchored",
    ktv_lead_ms: float = 15.0,
    hole_candidates: Optional[List[Dict[str, Any]]] = None,
    ctc_engine: str = "auto",
    region_start: Optional[float] = None,
    region_end: Optional[float] = None,
    stanzas_input: Optional[List[Dict[str, Any]]] = None,
    beat_audio_path: Optional[Union[Path, str]] = None,
    beat_grid_json: Optional[Union[Path, str]] = None,
    disable_beat_snap: bool = False,
    disable_acoustic_onset: bool = False,
    scorer_mode: str = "auto",
    joint_weights_json: Optional[Union[Path, str]] = None,
    teacher_priors_json: Optional[Union[Path, str]] = None,
) -> List[Dict[str, Any]]:
    import torch

    emit_progress(72, "Loading vocals for CTC Forced Alignment (±20ms)...")
    audio = load_audio_mono_16k(vocals_path)
    sr = 16000

    total_dur = len(audio) / float(sr)
    force_cpu = os.environ.get("KARAMAX_FORCE_CPU", "0").strip().lower() in ("1", "true", "yes")
    device = torch.device("cpu" if force_cpu else ("cuda" if torch.cuda.is_available() else "cpu"))

    # Build text sample for language detection across anchored/plain/region/stanzas modes
    lang_probe_lines = list(lines_input or [])
    if not lang_probe_lines and stanzas_input:
        for stz in stanzas_input:
            for lt in (stz.get("lines") or []):
                lang_probe_lines.append({"text": str(lt)})

    # Route to Karamax Sync Global (Qwen3-ForcedAligner-0.6B, Apache 2.0) when explicitly
    # requested OR automatically when lyrics are in one of the 11 supported foreign languages.
    req_engine = str(ctc_engine or "auto").strip().lower()
    disable_qwen3 = os.environ.get("KARASTUDIO_DISABLE_QWEN3_GLOBAL", "0").strip().lower() in ("1", "true", "yes")
    should_try_qwen3 = False
    if req_engine == "qwen3_global":
        should_try_qwen3 = True
    elif req_engine == "auto" and not disable_qwen3 and lang_probe_lines:
        try:
            from qwen3_forced_aligner import detect_qwen3_global_language

            should_try_qwen3 = detect_qwen3_global_language(lang_probe_lines) is not None
        except Exception:
            should_try_qwen3 = False

    if should_try_qwen3:
        try:
            from qwen3_forced_aligner import run_qwen3_global_alignment

            qwen_lines, _qtag = run_qwen3_global_alignment(
                audio=audio,
                sr=sr,
                lines_input=lines_input,
                mode=mode,
                device=device,
                ktv_lead_ms=float(ktv_lead_ms),
                region_start=region_start,
                region_end=region_end,
                stanzas_input=stanzas_input,
                post_clamp_fn=apply_ktv_lead_and_monotone_clamp,
            )
            if qwen_lines:
                output_json.parent.mkdir(parents=True, exist_ok=True)
                output_json.write_text(json.dumps(qwen_lines, ensure_ascii=False, indent=2), encoding="utf-8")
                emit_progress(98, f"Karamax Sync Global hoàn tất ({len(qwen_lines)} câu).")
                return qwen_lines
        except Exception as qerr:
            if req_engine == "qwen3_global":
                raise
            emit_progress(74, f"Karamax Sync Global fallback -> Wav2Vec2 ({qerr})")

    engine_tag, model, vocab, blank_id, tokenizer_fn = load_ctc_backend(ctc_engine, lang_probe_lines, device)
    lp_floor = -8.4 if engine_tag in ("wav2vec2_vi", "lyric_align_vi") else -7.2

    # Fast sub-slice optimization for --mode region (reuse cached full-song emissions in 0ms when available,
    # otherwise only run neural inference on the target region!)
    emission_offset_sec = 0.0
    infer_audio = audio
    cached_region_em: Optional[Tuple[Any, float, float]] = None
    if mode == "region" and region_start is not None and region_end is not None and region_end > region_start:
        pad_lo = max(0.0, float(region_start) - 1.5)
        pad_hi = min(total_dur, float(region_end) + 1.5)
        cached_region_em = get_cached_ctc_emission_slice(vocals_path, len(audio), engine_tag, pad_lo, pad_hi)
        if cached_region_em is None:
            infer_audio = audio[int(pad_lo * sr) : int(pad_hi * sr)]
            emission_offset_sec = pad_lo

    emit_progress(82, f"Computing 20ms vocal phoneme posteriors ({engine_tag})...")
    if cached_region_em is not None:
        full_emission, emission_offset_sec, frame_sec = cached_region_em
    else:
        full_emission, frame_sec = get_or_compute_ctc_emissions(
            vocals_path if (emission_offset_sec == 0.0 and len(infer_audio) == len(audio)) else None,
            infer_audio,
            engine_tag,
            model,
            device,
        )
    total_frames = full_emission.shape[0]

    rms_10ms, rms_hop_sec = get_or_compute_vocal_rms_10ms(vocals_path, audio, sr)
    effective_scorer = "rules"
    try:
        from joint_scorer import resolve_scorer_mode

        effective_scorer = resolve_scorer_mode(
            requested_mode=scorer_mode,
            weights_path=joint_weights_json,
            disable_acoustic_onset=disable_acoustic_onset,
        )
    except Exception:
        effective_scorer = "off" if str(scorer_mode or "").strip().lower() == "off" else "rules"

    full_acoustic_feats: Optional[Dict[str, Any]] = None
    if (not disable_acoustic_onset) and effective_scorer in ("joint", "rules"):
        try:
            full_acoustic_feats = get_or_compute_acoustic_features(vocals_path, audio, sr=sr)
        except Exception:
            full_acoustic_feats = None

    # Only pass acoustic_feats into legacy per-line rule-based onset snapping when effective_scorer == "rules".
    # In "joint" mode, 2-Pass Joint Scoring Viterbi globally optimizes acoustics + CTC + beat after alignment.
    # In "off" mode, pure CTC spans are preserved without acoustic rules or beat snapping (for Ablation #1).
    acoustic_feats: Optional[Dict[str, Any]] = full_acoustic_feats if effective_scorer == "rules" else None
    refined_lines = [dict(l) for l in (lines_input or [])]

    if mode == "region":
        r_st = max(0.0, float(region_start if region_start is not None else 0.0))
        r_et = min(total_dur, float(region_end if region_end is not None else total_dur))
        role = str(refined_lines[0].get("role") or "Nam") if refined_lines else "Nam"
        texts = [str(l.get("text") or "").strip() for l in refined_lines if str(l.get("text") or "").strip()]
        emit_progress(90, f"Ép nhịp CTC vùng chọn ({r_st:.2f}s → {r_et:.2f}s, {len(texts)} câu)...")
        refined_lines = align_closed_window_lines(
            line_texts=texts,
            role=role,
            win_start_sec=r_st,
            win_end_sec=r_et,
            full_emission=full_emission,
            emission_offset_sec=emission_offset_sec,
            frame_sec=frame_sec,
            vocab=vocab,
            device=device,
            blank_id=blank_id,
            tokenizer_fn=tokenizer_fn,
            rms_10ms=rms_10ms,
            rms_hop_sec=rms_hop_sec,
            engine_tag=engine_tag,
            acoustic_feats=acoustic_feats,
        )
        # Region Wet-Vocal Fallback Duel:
        # On telephone/radio-filtered or heavy-reverb vocal lines where de-reverb degraded vocals_dry.*,
        # if closed-window CTC confidence is low (< 0.55) and sibling vocals.* exists, align on the
        # tiny wet vocal slice (~50ms GPU) and pick whichever stem matches the voice more cleanly.
        try:
            dry_confs = [float(ln.get("lineConfidence", 0.0)) for ln in refined_lines if isinstance(ln, dict)]
            mean_dry_conf = float(np.mean(dry_confs)) if dry_confs else 0.0
            vp_stem = vocals_path.stem.lower()
            if mean_dry_conf < 0.55 and vp_stem.endswith("_dry"):
                base_stem = vocals_path.stem[:-4]
                sib_wet = None
                for ext in (vocals_path.suffix, ".wav", ".flac", ".mp3"):
                    cand_w = vocals_path.with_name(base_stem + ext)
                    if cand_w.exists() and cand_w.resolve() != vocals_path.resolve():
                        sib_wet = cand_w
                        break
                if sib_wet is not None:
                    wet_audio = load_audio_mono_16k(sib_wet, rescue_sibling_wet=False)
                    wet_pad_lo = max(0.0, r_st - 1.5)
                    wet_pad_hi = min(len(wet_audio) / float(sr), r_et + 1.5)
                    wet_infer = wet_audio[int(wet_pad_lo * sr) : int(wet_pad_hi * sr)]
                    if len(wet_infer) >= int(sr * 0.25):
                        wet_em, wet_fsec = compute_wav2vec2_emissions_chunked(wet_infer, model, device)
                        wet_rms, wet_hop = compute_vocal_rms_10ms(wet_audio, sr)
                        wet_lines = align_closed_window_lines(
                            line_texts=texts,
                            role=role,
                            win_start_sec=r_st,
                            win_end_sec=r_et,
                            full_emission=wet_em,
                            emission_offset_sec=wet_pad_lo,
                            frame_sec=wet_fsec,
                            vocab=vocab,
                            device=device,
                            blank_id=blank_id,
                            tokenizer_fn=tokenizer_fn,
                            rms_10ms=wet_rms,
                            rms_hop_sec=wet_hop,
                            engine_tag=engine_tag,
                            acoustic_feats=acoustic_feats,
                        )
                        wet_confs = [float(ln.get("lineConfidence", 0.0)) for ln in wet_lines if isinstance(ln, dict)]
                        mean_wet_conf = float(np.mean(wet_confs)) if wet_confs else 0.0
                        if wet_lines and mean_wet_conf >= mean_dry_conf + 0.04:
                            refined_lines = wet_lines
        except Exception:
            pass
    elif mode == "stanzas":
        stanzas = stanzas_input or []
        combined: List[Dict[str, Any]] = []
        for s_idx, stz in enumerate(stanzas):
            s_st = max(0.0, float(stz.get("startTime", 0.0)))
            s_et = min(total_dur, float(stz.get("endTime", total_dur)))
            s_role = str(stz.get("role") or "Nam")
            s_lines = [str(x).strip() for x in (stz.get("lines") or []) if str(x).strip()]
            pct = 84 + int(((s_idx + 1) / max(1, len(stanzas))) * 14)
            emit_progress(pct, f"Ép nhịp khổ {s_idx + 1}/{len(stanzas)} ({s_st:.1f}s → {s_et:.1f}s)...")
            aligned_stz = align_closed_window_lines(
                line_texts=s_lines,
                role=s_role,
                win_start_sec=s_st,
                win_end_sec=s_et,
                full_emission=full_emission,
                emission_offset_sec=0.0,
                frame_sec=frame_sec,
                vocab=vocab,
                device=device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                engine_tag=engine_tag,
                acoustic_feats=acoustic_feats,
            )
            combined.extend(aligned_stz)
        refined_lines = combined
    elif mode == "plain":
        # Global alignment over VAD-active singing frames for pasted plain lyrics (no rough timestamps)
        from vocal_transcribe_align import compute_vocal_band_rms, detect_singing_regions

        rms, times = compute_vocal_band_rms(audio, sr, int(sr * 0.01))
        regions = detect_singing_regions(rms, times, merge_gap_sec=2.0, max_chunk_sec=120.0)
        if not regions:
            regions = [(0.0, total_dur)]

        frame_slices = []
        frame_to_sec: List[float] = []
        for reg_st, reg_et in regions:
            f0 = max(0, min(total_frames - 1, int(reg_st / frame_sec)))
            f1 = max(f0 + 1, min(total_frames, int(reg_et / frame_sec)))
            frame_slices.append(full_emission[f0:f1])
            for fi in range(f0, f1):
                frame_to_sec.append(fi * frame_sec)

        concat_em = torch.cat(frame_slices, dim=0)
        all_words: List[str] = []
        line_word_counts: List[int] = []
        for l in refined_lines:
            toks = tokenize_lyric_words(str(l.get("text") or ""))
            line_word_counts.append(len(toks))
            all_words.extend(toks)

        emit_progress(90, f"Running global CTC forced alignment on {len(all_words)} words...")
        # Align using frame indices as pseudo-seconds (frame_sec=1.0), then map via frame_to_sec
        aligned_plain = align_word_block_detailed(
            concat_em, 0.0, 1.0, all_words, vocab, device, blank_id=blank_id, tokenizer_fn=tokenizer_fn
        )
        if aligned_plain is not None and len(aligned_plain[0]) == len(all_words):
            aligned_idx_spans, aligned_plain_scores = aligned_plain
            cursor = 0
            for l_idx, wc in enumerate(line_word_counts):
                l_words: List[str] = []
                l_spans: List[Tuple[float, float]] = []
                l_scores: List[float] = []
                for _ in range(wc):
                    f_st_f, f_et_f = aligned_idx_spans[cursor]
                    l_words.append(all_words[cursor])
                    l_scores.append(aligned_plain_scores[cursor])
                    cursor += 1
                    i0 = max(0, min(len(frame_to_sec) - 1, int(round(f_st_f))))
                    i1 = max(i0, min(len(frame_to_sec) - 1, int(round(f_et_f))))
                    t0 = frame_to_sec[i0]
                    t1 = max(t0 + 0.08, frame_to_sec[i1] + frame_sec)
                    l_spans.append((t0, t1))
                if l_words:
                    prev_plain_end = float(refined_lines[l_idx - 1]["endTime"]) if l_idx > 0 and refined_lines[l_idx - 1].get("endTime") else 0.0
                    l_spans, l_scores = _realign_line_escaping_chasm(
                        words=l_words,
                        spans=l_spans,
                        scores=l_scores,
                        full_emission=full_emission,
                        emission_offset_sec=0.0,
                        frame_sec=frame_sec,
                        vocab=vocab,
                        device=device,
                        blank_id=blank_id,
                        tokenizer_fn=tokenizer_fn,
                        rms_10ms=rms_10ms,
                        rms_hop_sec=rms_hop_sec,
                        win_floor=prev_plain_end,
                        win_ceil=total_dur,
                    )
                    sylls = snap_and_regularize_line_syllables(
                        l_words,
                        l_spans,
                        total_dur,
                        rms_10ms=rms_10ms,
                        rms_hop_sec=rms_hop_sec,
                        word_scores=l_scores,
                        is_fallback=False,
                        engine_tag=engine_tag,
                        acoustic_feats=acoustic_feats,
                        left_limit=prev_plain_end,
                    )
                    refined_lines[l_idx]["syllables"] = sylls
                    refined_lines[l_idx]["startTime"] = sylls[0]["startTime"]
                    refined_lines[l_idx]["endTime"] = sylls[-1]["endTime"]
                    recompute_line_confidence(refined_lines[l_idx])
    else:
        # Tier-3B: Direct 20ms Acoustic Hole Verification before per-line locking
        if hole_candidates:
            emit_progress(83, f"Verifying {len(hole_candidates)} uncovered vocal hole(s) via {engine_tag}...")
            refined_lines = recover_uncovered_vocal_holes_via_mms(
                refined_lines,
                hole_candidates,
                full_emission,
                frame_sec,
                total_dur,
                vocab,
                device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                engine_tag=engine_tag,
                acoustic_feats=acoustic_feats,
            )

        # Tight Per-Line Bounded Anchored CTC Forced Alignment with Two-Stage Sanity Guard
        # + Timing Precision Engine v2 (Onset Snap, Reverb-Tail Trim, Anti-Crush Regularizer).
        n_lines = len(refined_lines)
        orig_starts = [float(l.get("startTime", 0.0)) for l in refined_lines]
        orig_ends = [float(l.get("endTime", orig_starts[idx] + 0.5)) for idx, l in enumerate(refined_lines)]

        prev_committed_end = 0.0
        last_kept_orig_end: Optional[float] = None
        kept_lines: List[Dict[str, Any]] = []
        non_recovered_total = 0
        non_recovered_phonemic_pass = 0

        for li in range(n_lines):
            if n_lines <= 12 or li == 0 or li == n_lines - 1 or (li + 1) % 5 == 0:
                pct = 84 + int(((li + 1) / max(1, n_lines)) * 12)
                emit_progress(pct, f"CTC Forced Aligning line {li + 1}/{n_lines} ({engine_tag})...")

            line_obj = refined_lines[li]
            asr_alt_text = str(line_obj.pop("_asrAltText", "") or "").strip()
            asr_alt_role = str(line_obj.pop("_asrAltRole", "") or "").strip()
            asr_alt_conf = float(line_obj.pop("_asrAltConfidence", 0.0) or 0.0)
            asr_is_cloud = bool(line_obj.pop("_asrIsCloud", False))
            asr_is_custom = bool(line_obj.pop("_asrIsCustom", False))
            asr_alt_is_pure_replace = bool(line_obj.pop("_asrAltIsPureReplace", False))
            from_cloud_gap = bool(line_obj.pop("_fromCloudAsrGap", False))
            _from_cloud_asr = bool(line_obj.pop("_fromCloudAsr", False))
            is_recovered_line = bool(
                line_obj.pop("_transferredByAcousticDtw", False)
                or line_obj.pop("_fromHoleRecovery", False)
                or line_obj.pop("_isWhisperFallback", False)
                or from_cloud_gap
            )
            if line_obj.pop("_preAlignedByHoleRecovery", False):
                prev_committed_end = max(prev_committed_end, float(line_obj.get("endTime", prev_committed_end)))
                last_kept_orig_end = orig_ends[li]
                kept_lines.append(line_obj)
                continue
            existing_sylls = line_obj.get("syllables") or []
            toks = [str(s.get("text", "")).strip() for s in existing_sylls if str(s.get("text", "")).strip()]
            if not toks:
                toks = tokenize_lyric_words(str(line_obj.get("text") or ""))
            if not toks:
                last_kept_orig_end = orig_ends[li]
                kept_lines.append(line_obj)
                continue

            anchor_st = orig_starts[li]
            anchor_et = max(anchor_st + 0.12, orig_ends[li])
            next_anchor_st = orig_starts[li + 1] if li + 1 < n_lines else total_dur
            prev_gap = max(0.0, anchor_st - last_kept_orig_end) if last_kept_orig_end is not None else 99.0
            next_gap = max(0.0, orig_starts[li + 1] - anchor_et) if li + 1 < n_lines else 99.0

            # Bloated-Anchor Pre-Shrinker: if an incoming anchor spans across an instrumental break
            # or multiple choruses (e.g. > max(6.5s, len(toks) * 0.95)), locate the first contiguous
            # active-vocal block before any >= 1.5s dead-silence break so CTC never jumps across silence!
            if (
                (anchor_et - anchor_st) > max(6.5, len(toks) * 0.95)
                and rms_10ms is not None
                and len(rms_10ms) > 10
                and rms_hop_sec > 0.0
            ):
                ba = max(0, min(len(rms_10ms) - 1, int(anchor_st / rms_hop_sec)))
                bb = max(ba + 1, min(len(rms_10ms), int(anchor_et / rms_hop_sec)))
                b_seg = rms_10ms[ba:bb]
                b_pk = float(np.max(b_seg)) if len(b_seg) > 0 else 0.0
                if b_pk > 1e-4:
                    sil_th = b_pk * 0.13
                    min_sil_f = max(20, int(round(1.50 / rms_hop_sec)))
                    # Find first active frame near anchor_st, then stop at the first >= 1.5s dead silence
                    act_f = -1
                    q_run = 0
                    cut_f = -1
                    for rel in range(len(b_seg)):
                        if float(b_seg[rel]) >= sil_th * 1.35:
                            if act_f < 0:
                                act_f = rel
                            q_run = 0
                        elif act_f >= 0 and float(b_seg[rel]) < sil_th:
                            q_run += 1
                            if q_run >= min_sil_f:
                                cut_f = rel - q_run + 1
                                break
                        else:
                            q_run = 0
                    if cut_f > act_f + int(round(0.35 / rms_hop_sec)):
                        shrunk_st = (ba + act_f) * rms_hop_sec
                        shrunk_et = min(anchor_et, (ba + cut_f) * rms_hop_sec + 0.20)
                        if shrunk_et - shrunk_st >= max(0.35, len(toks) * 0.12):
                            anchor_st = max(prev_committed_end, shrunk_st) if prev_committed_end > 0 else shrunk_st
                            anchor_et = max(anchor_st + 0.35, shrunk_et)
                            next_gap = max(0.0, next_anchor_st - anchor_et) if li + 1 < n_lines else 99.0

            accepted_spans: Optional[List[Tuple[float, float]]] = None
            accepted_scores: Optional[List[float]] = None
            accepted_right_limit = total_dur

            for tight_mode in (False, True):
                win_lo, win_hi = compute_anchored_line_window(
                    anchor_start=anchor_st,
                    anchor_end=anchor_et,
                    prev_committed_end=prev_committed_end,
                    next_anchor_start=next_anchor_st,
                    prev_gap=prev_gap,
                    next_gap=next_gap,
                    total_dur=total_dur,
                    tight=tight_mode,
                    rms_10ms=rms_10ms,
                    rms_hop_sec=rms_hop_sec,
                )
                f0 = max(0, min(total_frames - 1, int(win_lo / frame_sec)))
                f1 = max(f0 + 1, min(total_frames, int(win_hi / frame_sec)))
                em_slice = full_emission[f0:f1]

                detailed = align_word_block_detailed(
                    em_slice,
                    f0 * frame_sec,
                    frame_sec,
                    toks,
                    vocab,
                    device,
                    blank_id=blank_id,
                    tokenizer_fn=tokenizer_fn,
                )
                if detailed is None:
                    continue
                cand_spans, cand_scores = detailed
                if len(cand_spans) != len(toks):
                    continue

                if _find_dead_silence_chasm_in_spans(cand_spans, rms_10ms, rms_hop_sec) is not None:
                    cand_spans, cand_scores = _realign_line_escaping_chasm(
                        words=toks,
                        spans=cand_spans,
                        scores=cand_scores,
                        full_emission=full_emission,
                        emission_offset_sec=0.0,
                        frame_sec=frame_sec,
                        vocab=vocab,
                        device=device,
                        blank_id=blank_id,
                        tokenizer_fn=tokenizer_fn,
                        rms_10ms=rms_10ms,
                        rms_hop_sec=rms_hop_sec,
                        win_floor=win_lo,
                        win_ceil=win_hi,
                    )

                is_ok, _reason = validate_ctc_line_spans(
                    spans=cand_spans,
                    word_scores=cand_scores,
                    anchor_start=anchor_st,
                    anchor_end=anchor_et,
                    prev_gap=prev_gap,
                    next_gap=next_gap,
                    lp_floor=lp_floor,
                    rms_10ms=rms_10ms,
                    rms_hop_sec=rms_hop_sec,
                )
                if is_ok:
                    accepted_spans = cand_spans
                    accepted_scores = cand_scores
                    accepted_right_limit = win_hi
                    break

            # Crushed-Tail Right-Window Rescue:
            # If the last 1-2 words were crushed against win_hi with terrible phoneme log-prob
            # (e.g. Whisper/Gemini stopped before a mid-line breath pause, or a tight silence-valley
            # clamp cut off the final syllable like "anh thương" / "con đường" / "đi" / "lối."),
            # expand win_hi forward into the true sung audio and re-align if tail log-prob jumps sharply!
            if accepted_spans is not None and accepted_scores and len(accepted_scores) == len(toks):
                tail_k = min(2, len(toks))
                old_tail_scores = accepted_scores[-tail_k:]
                old_last_lp = float(accepted_scores[-1])
                old_tail_min_lp = float(min(old_tail_scores))
                old_last_dur = float(accepted_spans[-1][1]) - float(accepted_spans[-1][0])
                tail_looks_crushed = (
                    old_last_lp <= -5.0
                    or (len(toks) >= 3 and old_tail_min_lp <= -5.5)
                    or (old_last_dur <= 0.09 and old_last_lp <= -3.5)
                )
                if tail_looks_crushed:
                    cur_et_span = float(accepted_spans[-1][1])
                    if next_gap >= 0.45:
                        exp_hi = min(total_dur, next_anchor_st - 0.04, cur_et_span + 2.20)
                    else:
                        exp_hi = min(total_dur, next_anchor_st + 0.55, cur_et_span + 1.10)
                    exp_lo = max(
                        0.0,
                        prev_committed_end - 0.06 if prev_committed_end > 0.0 else 0.0,
                        min(anchor_st, float(accepted_spans[0][0])) - 0.35,
                    )
                    if exp_hi > max(accepted_right_limit, cur_et_span) + 0.12 and exp_hi > exp_lo + 0.30:
                        ef0 = max(0, min(total_frames - 1, int(exp_lo / frame_sec)))
                        ef1 = max(ef0 + 1, min(total_frames, int(exp_hi / frame_sec)))
                        exp_det = align_word_block_detailed(
                            full_emission[ef0:ef1],
                            ef0 * frame_sec,
                            frame_sec,
                            toks,
                            vocab,
                            device,
                            blank_id=blank_id,
                            tokenizer_fn=tokenizer_fn,
                        )
                        if exp_det is not None and len(exp_det[0]) == len(toks):
                            e_spans, e_scores = exp_det
                            e_dur = float(e_spans[-1][1]) - float(e_spans[0][0])
                            old_tail_mean = float(np.mean(old_tail_scores))
                            new_tail_mean = float(np.mean(e_scores[-tail_k:]))
                            old_mean_lp = float(np.mean(accepted_scores))
                            new_mean_lp = float(np.mean(e_scores))
                            max_e_dur = max(6.5, len(toks) * 0.95)
                            if (
                                float(e_spans[-1][1]) > cur_et_span + 0.06
                                and e_dur <= max_e_dur
                                and new_tail_mean >= old_tail_mean + 1.8
                                and new_mean_lp >= old_mean_lp + 0.35
                            ):
                                accepted_spans = e_spans
                                accepted_scores = e_scores
                                accepted_right_limit = exp_hi

            # Leading dead-silence re-alignment: if the anchored or CTC-accepted span starts across
            # >= 0.38s of dead silence (e.g. Whisper bridging 1.4s of silence onto the start of a rap
            # line after the prior line), re-run CTC tightly inside the active vocal region!
            probe_st = accepted_spans[0][0] if accepted_spans is not None else anchor_st
            probe_et = accepted_spans[-1][1] if accepted_spans is not None else anchor_et
            dead_onset = detect_leading_dead_silence_onset(rms_10ms, rms_hop_sec, probe_st, probe_et, len(toks))
            if dead_onset is not None and dead_onset > probe_st + 0.30:
                re_lo = max(
                    0.0,
                    prev_committed_end - 0.02 if prev_committed_end > 0.0 else 0.0,
                    dead_onset - 0.08,
                )
                if li + 1 < n_lines:
                    if next_gap >= 0.8:
                        re_ceil = min(total_dur, next_anchor_st - 0.05)
                    elif next_gap >= 0.45:
                        re_ceil = min(total_dur, next_anchor_st - 0.04)
                    else:
                        re_ceil = min(total_dur, next_anchor_st + 0.15)
                    if next_gap < 0.8:
                        re_valley = _find_silence_valley(
                            rms_10ms,
                            rms_hop_sec,
                            max(anchor_st, next_anchor_st - 0.90),
                            min(total_dur, next_anchor_st + 0.08),
                            min_valley_sec=0.14,
                        )
                        if re_valley is not None:
                            re_ceil = min(re_ceil, re_valley[1] - 0.02, next_anchor_st - 0.04)
                else:
                    re_ceil = total_dur
                re_hi = min(
                    total_dur,
                    re_ceil,
                    max(probe_et + 0.35, dead_onset + max(0.65, len(toks) * 0.25)),
                )
                if re_hi > re_lo + 0.25:
                    rf0 = max(0, min(total_frames - 1, int(re_lo / frame_sec)))
                    rf1 = max(rf0 + 1, min(total_frames, int(re_hi / frame_sec)))
                    re_det = align_word_block_detailed(
                        full_emission[rf0:rf1],
                        rf0 * frame_sec,
                        frame_sec,
                        toks,
                        vocab,
                        device,
                        blank_id=blank_id,
                        tokenizer_fn=tokenizer_fn,
                    )
                    if re_det is not None and len(re_det[0]) == len(toks):
                        re_spans, re_scores = re_det
                        re_dur = float(re_spans[-1][1]) - float(re_spans[0][0])
                        re_lp = float(np.mean(re_scores)) if re_scores else -99.0
                        if re_dur >= max(0.24, len(toks) * 0.10) and re_lp >= lp_floor:
                            accepted_spans = re_spans
                            accepted_scores = re_scores
                            accepted_right_limit = re_hi

            phonemic_ok = False
            if accepted_spans is not None and accepted_scores:
                phonemic_ok = has_phonemic_lyric_evidence(
                    full_emission,
                    frame_sec,
                    float(accepted_spans[0][0]),
                    float(accepted_spans[-1][1]),
                    toks,
                    float(np.mean(accepted_scores)),
                    vocab,
                    blank_id=blank_id,
                    engine_tag=engine_tag,
                    tokenizer_fn=tokenizer_fn,
                )

            # Acoustic CTC Duel (Scribe/ASR-Fused vs Online Lyrics):
            # When ElevenLabs Scribe / Cloud ASR disagrees with the matched Online Lyric
            # (e.g. duet/cover lyric variations, wrong website version, or DJ stutter tails),
            # align BOTH candidates on clean vocals_dry.wav via Wav2Vec2-VN and pick the
            # text that truly matches the singer's voice!
            if asr_alt_text:
                alt_toks = tokenize_lyric_words(asr_alt_text)
                if len(alt_toks) >= 2 and " ".join(alt_toks).lower() != " ".join(toks).lower():
                    alt_spans: Optional[List[Tuple[float, float]]] = None
                    alt_scores: Optional[List[float]] = None
                    alt_right_limit = total_dur
                    for tight_mode in (False, True):
                        win_lo_a, win_hi_a = compute_anchored_line_window(
                            anchor_start=anchor_st,
                            anchor_end=anchor_et,
                            prev_committed_end=prev_committed_end,
                            next_anchor_start=next_anchor_st,
                            prev_gap=prev_gap,
                            next_gap=next_gap,
                            total_dur=total_dur,
                            tight=tight_mode,
                            rms_10ms=rms_10ms,
                            rms_hop_sec=rms_hop_sec,
                        )
                        fa0 = max(0, min(total_frames - 1, int(win_lo_a / frame_sec)))
                        fa1 = max(fa0 + 1, min(total_frames, int(win_hi_a / frame_sec)))
                        alt_det = align_word_block_detailed(
                            full_emission[fa0:fa1],
                            fa0 * frame_sec,
                            frame_sec,
                            alt_toks,
                            vocab,
                            device,
                            blank_id=blank_id,
                            tokenizer_fn=tokenizer_fn,
                        )
                        if alt_det is None or len(alt_det[0]) != len(alt_toks):
                            continue
                        a_spans, a_scores = alt_det
                        a_ok, _a_reason = validate_ctc_line_spans(
                            spans=a_spans,
                            word_scores=a_scores,
                            anchor_start=anchor_st,
                            anchor_end=anchor_et,
                            prev_gap=prev_gap,
                            next_gap=next_gap,
                            lp_floor=lp_floor,
                            rms_10ms=rms_10ms,
                            rms_hop_sec=rms_hop_sec,
                        )
                        if a_ok:
                            alt_spans = a_spans
                            alt_scores = a_scores
                            alt_right_limit = win_hi_a
                            break

                    if alt_spans is not None and alt_scores:
                        alt_lp = float(np.mean(alt_scores))
                        alt_phonemic_ok = has_phonemic_lyric_evidence(
                            full_emission,
                            frame_sec,
                            float(alt_spans[0][0]),
                            float(alt_spans[-1][1]),
                            alt_toks,
                            alt_lp,
                            vocab,
                            blank_id=blank_id,
                            engine_tag=engine_tag,
                            tokenizer_fn=tokenizer_fn,
                        )
                        if alt_phonemic_ok:
                            alt_cal_conf = float(
                                np.mean(
                                    [
                                        calibrate_ctc_word_confidence(s, engine_tag=engine_tag, is_fallback=False)[1]
                                        for s in alt_scores
                                    ]
                                )
                            )
                            if accepted_spans is not None and accepted_scores and phonemic_ok:
                                pri_lp = float(np.mean(accepted_scores))
                                pri_cal_conf = float(
                                    np.mean(
                                        [
                                            calibrate_ctc_word_confidence(s, engine_tag=engine_tag, is_fallback=False)[1]
                                            for s in accepted_scores
                                        ]
                                    )
                                )
                            else:
                                pri_lp = -9.5
                                pri_cal_conf = 0.0

                            # Also compute greedy Wav2Vec2-VN phoneme agreement inside the span
                            # to confirm lexical win even when log-prob margin is tight!
                            duel_st = min(float(alt_spans[0][0]), float(accepted_spans[0][0])) if accepted_spans else float(alt_spans[0][0])
                            duel_et = max(float(alt_spans[-1][1]), float(accepted_spans[-1][1])) if accepted_spans else float(alt_spans[-1][1])
                            df0 = max(0, min(total_frames - 1, int(duel_st / frame_sec)))
                            df1 = max(df0 + 1, min(total_frames, int(duel_et / frame_sec)))
                            duel_win = False
                            if accepted_spans is None or not phonemic_ok:
                                duel_win = alt_cal_conf >= (0.55 if asr_is_custom else 0.45)
                            elif asr_is_custom:
                                # Stricter acoustic margin for user-pasted lyrics so reverb homophones
                                # never corrupt pasted Vietnamese spelling, while genuinely different
                                # sung words (or an un-pasted extra song in a Mashup where the forced
                                # official line scores poorly) still win cleanly.
                                if (
                                    asr_is_cloud
                                    and asr_alt_is_pure_replace
                                    and pri_cal_conf < 0.50
                                    and alt_cal_conf >= 0.60
                                    and alt_cal_conf >= pri_cal_conf + 0.12
                                    and alt_lp >= pri_lp + 0.15
                                ):
                                    duel_win = True
                                elif alt_cal_conf >= pri_cal_conf + 0.095 and alt_lp >= pri_lp + 0.20:
                                    duel_win = True
                            elif alt_cal_conf >= pri_cal_conf + 0.075 and alt_lp >= pri_lp + 0.14:
                                duel_win = True
                            elif (
                                asr_is_cloud
                                and asr_alt_conf >= 0.76
                                and pri_cal_conf < 0.76
                                and alt_cal_conf >= pri_cal_conf + 0.04
                                and alt_lp >= pri_lp + 0.08
                            ):
                                duel_win = True
                            elif (
                                asr_is_cloud
                                and asr_alt_conf >= 0.82
                                and alt_cal_conf >= 0.72
                                and alt_cal_conf >= pri_cal_conf + 0.025
                                and alt_lp >= pri_lp + 0.06
                            ):
                                duel_win = True

                            if not duel_win and not asr_is_custom and df1 > df0 + 4 and engine_tag in ("wav2vec2_vi", "lyric_align_vi") and alt_lp >= pri_lp - 0.05:
                                # Secondary check: compare normalized greedy character match inside the span
                                try:
                                    inv_v = {int(v): str(k) for k, v in vocab.items()}
                                    g_ids = full_emission[df0:df1].argmax(dim=-1).tolist()
                                    g_chars = []
                                    p_id = -1
                                    for gid in g_ids:
                                        if gid != p_id:
                                            if gid != blank_id:
                                                ch = inv_v.get(int(gid), "")
                                                if ch and ch not in ("<pad>", "<unk>", "<s>", "</s>", "[PAD]", "[UNK]", "*"):
                                                    g_chars.append(" " if ch == "|" else ch)
                                            p_id = gid
                                    heard_str = re.sub(r"\s+", "", "".join(g_chars).lower())
                                    if len(heard_str) >= 6:
                                        def _trigram_cov(ws: List[str]) -> float:
                                            s_raw = re.sub(r"[^\w]", "", "".join(ws).lower())
                                            if len(s_raw) < 3:
                                                return 0.0
                                            grams = [s_raw[k : k + 3] for k in range(len(s_raw) - 2)]
                                            hits = sum(1 for g in grams if g in heard_str)
                                            return hits / float(len(grams))
                                        pri_cov = _trigram_cov(toks)
                                        alt_cov = _trigram_cov(alt_toks)
                                        if alt_cov >= pri_cov + 0.16 and alt_cal_conf >= pri_cal_conf - 0.01:
                                            duel_win = True
                                except Exception:
                                    pass

                            if duel_win:
                                toks = alt_toks
                                line_obj["text"] = " ".join(alt_toks)
                                if asr_alt_role in ("Nam", "Nữ", "Song ca"):
                                    line_obj["role"] = asr_alt_role
                                accepted_spans = alt_spans
                                accepted_scores = alt_scores
                                accepted_right_limit = alt_right_limit
                                phonemic_ok = True
                                line_obj["_asrFusedApplied"] = True
            if from_cloud_gap:
                line_obj["_fromCloudAsrGap"] = True

            if not is_recovered_line:
                non_recovered_total += 1
                if accepted_spans is not None and phonemic_ok:
                    non_recovered_phonemic_pass += 1
            elif accepted_spans is None or not phonemic_ok:
                if non_recovered_phonemic_pass > 0:
                    continue
                line_obj["_pendingPhonemicDrop"] = True

            if accepted_spans is not None:
                sylls = snap_and_regularize_line_syllables(
                    words=toks,
                    spans=accepted_spans,
                    right_limit=accepted_right_limit,
                    rms_10ms=rms_10ms,
                    rms_hop_sec=rms_hop_sec,
                    is_tight_next=(next_gap < 0.8),
                    word_scores=accepted_scores,
                    is_fallback=False,
                    engine_tag=engine_tag,
                    acoustic_feats=acoustic_feats,
                    is_recovered=is_recovered_line,
                    next_line_start=(next_anchor_st if li + 1 < n_lines else total_dur),
                    left_limit=(prev_committed_end if prev_committed_end > 0.0 else None),
                )
                line_obj["syllables"] = sylls
                line_obj["startTime"] = sylls[0]["startTime"]
                line_obj["endTime"] = sylls[-1]["endTime"]
                recompute_line_confidence(line_obj)
                if not line_obj.get("_pendingPhonemicDrop"):
                    prev_committed_end = float(sylls[-1]["endTime"])
                    last_kept_orig_end = orig_ends[li]
                kept_lines.append(line_obj)
            else:
                # Safe fallback: keep original anchored timing (with onset-snap & anti-crush regularization)
                if existing_sylls and len(existing_sylls) == len(toks):
                    fb_spans = [(float(s["startTime"]), float(s["endTime"])) for s in existing_sylls]
                else:
                    step = max(0.08, (anchor_et - anchor_st) / max(1, len(toks)))
                    fb_spans = [(anchor_st + idx * step, anchor_st + (idx + 1) * step) for idx in range(len(toks))]
                fb_sylls = snap_and_regularize_line_syllables(
                    words=toks,
                    spans=fb_spans,
                    right_limit=min(total_dur, next_anchor_st + 0.15) if li + 1 < n_lines else total_dur,
                    rms_10ms=rms_10ms,
                    rms_hop_sec=rms_hop_sec,
                    is_tight_next=(next_gap < 0.8),
                    word_scores=None,
                    is_fallback=True,
                    engine_tag=engine_tag,
                    acoustic_feats=acoustic_feats,
                    is_recovered=is_recovered_line,
                    next_line_start=(next_anchor_st if li + 1 < n_lines else total_dur),
                    left_limit=(prev_committed_end if prev_committed_end > 0.0 else None),
                )
                if li > 0 and fb_sylls and float(fb_sylls[0]["startTime"]) < prev_committed_end:
                    shift = prev_committed_end - float(fb_sylls[0]["startTime"])
                    if shift <= 0.35:
                        for s in fb_sylls:
                            s["startTime"] = round(float(s["startTime"]) + shift, 3)
                            s["endTime"] = round(max(float(s["startTime"]) + 0.06, float(s["endTime"]) + shift), 3)
                line_obj["syllables"] = fb_sylls
                line_obj["startTime"] = float(fb_sylls[0]["startTime"])
                line_obj["endTime"] = float(fb_sylls[-1]["endTime"])
                recompute_line_confidence(line_obj)
                if not line_obj.get("_pendingPhonemicDrop"):
                    prev_committed_end = float(fb_sylls[-1]["endTime"])
                    last_kept_orig_end = orig_ends[li]
                kept_lines.append(line_obj)

        is_synthetic_non_speech = non_recovered_total >= 3 and non_recovered_phonemic_pass == 0
        refined_lines = []
        for kl in kept_lines:
            pending_drop = bool(kl.pop("_pendingPhonemicDrop", False))
            if pending_drop and not is_synthetic_non_speech:
                continue
            refined_lines.append(kl)

        # Post-loop single-word held vocalization sustain pass:
        # Once all adjacent lines have their final CTC startTime (e.g. next line snapped forward out of
        # an early Whisper start), extend any crushed 1-word vocalization (e.g. "You-ou-ou-ou-ou-ou-ou")
        # along continuous active vocal energy right up to the breath pause before the next line!
        if rms_10ms is not None and len(rms_10ms) > 10 and rms_hop_sec > 0:
            for li_s, ln_s in enumerate(refined_lines):
                sylls_s = ln_s.get("syllables") or []
                if len(sylls_s) != 1:
                    continue
                s0 = sylls_s[0]
                cur_st = float(s0["startTime"])
                cur_et = float(s0["endTime"])
                if (cur_et - cur_st) >= 0.85:
                    continue
                nxt_st = (
                    float(refined_lines[li_s + 1]["startTime"])
                    if li_s + 1 < len(refined_lines)
                    else total_dur
                )
                if nxt_st - cur_et < 0.30:
                    continue
                is_hyphen_voc = "-" in str(s0.get("text") or "")
                max_hold_et = min(nxt_st - 0.06, cur_st + (2.35 if is_hyphen_voc else 1.85))
                sf_a = max(0, min(len(rms_10ms) - 1, int(cur_st / rms_hop_sec)))
                sf_e = max(sf_a, min(len(rms_10ms) - 1, int(cur_et / rms_hop_sec)))
                sf_b = max(sf_e + 1, min(len(rms_10ms), int(max_hold_et / rms_hop_sec)))
                if sf_b <= sf_e + 10:
                    continue
                local_pk = float(np.max(rms_10ms[sf_a:sf_b]))
                if local_pk <= 1e-4:
                    continue
                s_th = local_pk * (0.15 if is_hyphen_voc else 0.18)
                cur_f = sf_e
                quiet_run = 0
                min_break_f = max(6, int((0.24 if is_hyphen_voc else 0.08) / rms_hop_sec))
                for fi in range(sf_e, sf_b):
                    if rms_10ms[fi] >= s_th:
                        cur_f = fi
                        quiet_run = 0
                    else:
                        quiet_run += 1
                        if quiet_run >= min_break_f:
                            break
                ext_et = round(min(max_hold_et, (cur_f + 2) * rms_hop_sec), 3)
                if ext_et > cur_et + 0.12:
                    s0["endTime"] = ext_et
                    ln_s["endTime"] = ext_et

        # Detect and expand back-to-back repeated remix/mashup lines directly from 20ms phoneme posteriors
        refined_lines = expand_back_to_back_repeated_lines(
            refined_lines,
            full_emission,
            frame_sec,
            total_dur,
            vocab,
            device,
            blank_id=blank_id,
            tokenizer_fn=tokenizer_fn,
            engine_tag=engine_tag,
        )

    # Phase 2: Load optional beat grid once (shared by Joint Viterbi Pass 2 and legacy rules)
    b_grid: Optional[Dict[str, Any]] = None
    if (not disable_beat_snap) and effective_scorer in ("joint", "rules") and (beat_audio_path or beat_grid_json) and refined_lines:
        try:
            from beat_grid import extract_beat_grid

            if beat_grid_json and Path(beat_grid_json).exists():
                b_grid = json.loads(Path(beat_grid_json).read_text(encoding="utf-8-sig"))
            elif beat_audio_path and Path(beat_audio_path).exists():
                cache_path = vocals_path.parent / "beat_grid.json"
                b_grid = extract_beat_grid(beat_audio_path, cache_json_path=cache_path)
        except Exception:
            b_grid = None

    if effective_scorer == "joint" and full_acoustic_feats is not None and refined_lines:
        try:
            from joint_scorer import (
                build_default_weights,
                load_joint_weights,
                load_teacher_priors,
                refine_lines_joint_viterbi,
            )

            j_weights = load_joint_weights(joint_weights_json) or build_default_weights()
            t_priors = load_teacher_priors(teacher_priors_json)
            refined_lines, j_meta = refine_lines_joint_viterbi(
                refined_lines,
                full_acoustic_feats,
                beat_grid=b_grid,
                teacher_priors=t_priors,
                weights=j_weights,
                ctc_emissions={
                    "emission": full_emission,
                    "frame_sec": frame_sec,
                    "offset_sec": emission_offset_sec,
                    "vocab": vocab,
                    "tokenizer_fn": tokenizer_fn,
                },
                enable_pass2_beat=(not disable_beat_snap),
            )
            emit_progress(
                96,
                f"Joint Scoring Viterbi ({j_meta.get('source', 'trained')}, "
                f"shifted {j_meta.get('shiftedWords', 0)}/{j_meta.get('totalWords', 0)}, "
                f"rho={j_meta.get('rho', 0.0):.2f}, pass2={j_meta.get('pass2Used', False)})",
            )
        except Exception as exc:
            emit_progress(96, f"Joint Scorer fallback sang legacy rules ({exc})")
            if b_grid and b_grid.get("beats"):
                try:
                    from beat_grid import snap_lines_to_beat_grid

                    refined_lines, _rho = snap_lines_to_beat_grid(
                        refined_lines,
                        b_grid,
                        acoustic_feats=full_acoustic_feats,
                    )
                except Exception:
                    pass
    elif effective_scorer == "rules" and b_grid and b_grid.get("beats") and refined_lines:
        try:
            from beat_grid import snap_lines_to_beat_grid

            refined_lines, _rho = snap_lines_to_beat_grid(
                refined_lines,
                b_grid,
                acoustic_feats=full_acoustic_feats,
            )
        except Exception:
            pass

    final_lines = apply_ktv_lead_and_monotone_clamp(refined_lines, ktv_lead_sec=max(0.0, ktv_lead_ms / 1000.0))
    output_json.parent.mkdir(parents=True, exist_ok=True)
    output_json.write_text(json.dumps(final_lines, ensure_ascii=False, indent=2), encoding="utf-8")
    emit_progress(100, f"CTC Forced Alignment complete ({len(final_lines)} lines, {engine_tag} ±20ms)!")
    return final_lines


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Karamax — Commercial CTC Forced Aligner (Wav2Vec2-VN [NT 30K] / Wav2Vec2-EN)")
    parser.add_argument("--vocals", required=True, help="Path to isolated vocals.wav or vocals_dry.wav")
    parser.add_argument("--lines-json", default=None, help="Path to input JSON lines")
    parser.add_argument("--output-json", required=True, help="Path to output aligned JSON lines")
    parser.add_argument("--mode", choices=["anchored", "plain", "region", "stanzas"], default="anchored")
    parser.add_argument("--ctc-engine", choices=["auto", "wav2vec2_vi", "wav2vec2_en", "qwen3_global"], default="auto")
    parser.add_argument("--ktv-lead-ms", type=float, default=15.0, help="KTV consonant-onset lead in ms (default 15ms)")
    parser.add_argument("--region-start", type=float, default=None, help="Start time (sec) for --mode region")
    parser.add_argument("--region-end", type=float, default=None, help="End time (sec) for --mode region")
    parser.add_argument("--stanzas-json", default=None, help="Path to stanza anchor JSON for --mode stanzas")
    parser.add_argument(
        "--hole-candidates-json",
        default=None,
        help="Optional JSON of uncovered vocal holes + candidate official lines for direct CTC verification",
    )
    parser.add_argument("--beat-audio", default=None, help="Optional original mix/beat audio path for beat-grid snapping")
    parser.add_argument("--beat-grid-json", default=None, help="Optional precomputed beat_grid.json path")
    parser.add_argument("--disable-beat-snap", action="store_true", help="Disable musical beat-grid snapping")
    parser.add_argument("--disable-acoustic-onset", action="store_true", help="Disable YIN/HF acoustic onset refinement")
    parser.add_argument(
        "--scorer-mode",
        choices=["auto", "joint", "rules", "off"],
        default="auto",
        help="Onset refinement engine: auto (joint if weights exist else rules), joint (2-Pass Viterbi), rules (legacy), off (pure CTC)",
    )
    parser.add_argument("--joint-weights-json", default=None, help="Optional path to joint_weights.json")
    parser.add_argument("--teacher-priors-json", default=None, help="Optional path to teacher_priors.json")
    return parser


def run_ctc_align(
    vocals_path: Union[Path, str],
    output_json: Union[Path, str],
    lines_input: Optional[List[Dict[str, Any]]] = None,
    lines_json: Optional[Union[Path, str]] = None,
    mode: str = "anchored",
    ktv_lead_ms: float = 15.0,
    hole_candidates: Optional[List[Dict[str, Any]]] = None,
    hole_candidates_json: Optional[Union[Path, str]] = None,
    ctc_engine: str = "auto",
    region_start: Optional[float] = None,
    region_end: Optional[float] = None,
    stanzas_input: Optional[List[Dict[str, Any]]] = None,
    stanzas_json: Optional[Union[Path, str]] = None,
    beat_audio_path: Optional[Union[Path, str]] = None,
    beat_grid_json: Optional[Union[Path, str]] = None,
    disable_beat_snap: bool = False,
    disable_acoustic_onset: bool = False,
    scorer_mode: str = "auto",
    joint_weights_json: Optional[Union[Path, str]] = None,
    teacher_priors_json: Optional[Union[Path, str]] = None,
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Any]:
    vocals = Path(vocals_path).resolve()
    if not vocals.exists():
        raise FileNotFoundError(f"Missing vocals file: {vocals}")

    lines_in: List[Dict[str, Any]] = list(lines_input) if lines_input is not None else []
    if lines_input is None and lines_json:
        lp = Path(lines_json).resolve()
        if not lp.exists():
            raise FileNotFoundError(f"Missing lines JSON: {lp}")
        lines_in = json.loads(lp.read_text(encoding="utf-8-sig"))

    stanzas_in = stanzas_input
    if stanzas_in is None and stanzas_json:
        sp = Path(stanzas_json).resolve()
        if sp.exists():
            stanzas_in = json.loads(sp.read_text(encoding="utf-8-sig"))

    hole_cands = hole_candidates
    if hole_cands is None and hole_candidates_json:
        hc_path = Path(hole_candidates_json).resolve()
        if hc_path.exists():
            hole_cands = json.loads(hc_path.read_text(encoding="utf-8-sig"))

    out_path = Path(output_json).resolve()
    with progress_callback_scope(progress_cb):
        final_lines = run_ctc_forced_alignment(
            vocals_path=vocals,
            lines_input=lines_in,
            output_json=out_path,
            mode=mode,
            ktv_lead_ms=float(ktv_lead_ms),
            hole_candidates=hole_cands,
            ctc_engine=ctc_engine,
            region_start=region_start,
            region_end=region_end,
            stanzas_input=stanzas_in,
            beat_audio_path=beat_audio_path,
            beat_grid_json=beat_grid_json,
            disable_beat_snap=disable_beat_snap,
            disable_acoustic_onset=disable_acoustic_onset,
            scorer_mode=scorer_mode,
            joint_weights_json=joint_weights_json,
            teacher_priors_json=teacher_priors_json,
        )
    used_qwen3 = bool(final_lines and isinstance(final_lines[0], dict) and final_lines[0].get("ctcEngine") == "qwen3_global")
    cache_info = get_ctc_cache_info()
    return {
        "status": "success",
        "output": str(out_path),
        "lineCount": len(final_lines),
        "engine": "qwen3_global" if used_qwen3 else (cache_info or {}).get("engine", ctc_engine),
    }


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    vocals_path = Path(args.vocals).resolve()
    if not vocals_path.exists():
        print(json.dumps({"status": "error", "error": "Missing vocals file"}), flush=True)
        return 1

    try:
        if args.lines_json and not Path(args.lines_json).resolve().exists():
            print(json.dumps({"status": "error", "error": "Missing lines JSON"}), flush=True)
            return 1

        run_ctc_align(
            vocals_path=vocals_path,
            output_json=Path(args.output_json).resolve(),
            lines_json=args.lines_json,
            mode=args.mode,
            ktv_lead_ms=args.ktv_lead_ms,
            hole_candidates_json=args.hole_candidates_json,
            ctc_engine=args.ctc_engine,
            region_start=args.region_start,
            region_end=args.region_end,
            stanzas_json=args.stanzas_json,
            beat_audio_path=args.beat_audio,
            beat_grid_json=args.beat_grid_json,
            disable_beat_snap=bool(args.disable_beat_snap),
            disable_acoustic_onset=bool(args.disable_acoustic_onset),
            scorer_mode=args.scorer_mode,
            joint_weights_json=args.joint_weights_json,
            teacher_priors_json=args.teacher_priors_json,
            progress_cb=None,
        )
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
