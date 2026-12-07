#!/usr/bin/env python3
"""
KaraStudio AI — Direct Acoustic CTC Phrase-Spotter & Automatic Section Map Engine.
Uses native tonal Vietnamese Wav2Vec2-VN 20ms log-posterior emissions directly to:
  1) Decode an independent Vietnamese ASR stream (`freeDecodeWords`) with 20ms timestamps.
  2) Spot missed/obscured official lyric lines inside vocal holes via Contrastive
     Subsequence CTC Viterbi LLR (R[t, v] = E[t, v] - max_u E[t, u]) with multi-song
     margin verification (zero domino error on Mashups).
  3) Automatically segment a track into Vocal Blocks and predict which Stanza(s) of
     pasted lyrics belong to each block (`section-map`) with acoustic confidence scores.
"""

import argparse
from functools import lru_cache
import json
import os
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

# Reuse shared path bootstrap & Wav2Vec2-VN loaders from ctc_common
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from ctc_common import (  # noqa: E402
    align_word_block_detailed,
    bootstrap_runtime_paths,
    compute_vocal_rms_10ms,
    compute_wav2vec2_emissions_chunked,
    emit_progress,
    get_or_compute_ctc_emissions,
    get_or_compute_vocal_rms_10ms,
    load_audio_mono_16k,
    load_ctc_backend,
    load_teacher_priors,
    match_teacher_phonetic_alias,
    progress_callback_scope,
    snap_and_regularize_line_syllables,
    tokenize_lyric_words,
)

bootstrap_runtime_paths()

import numpy as np  # noqa: E402

PRONOUN_SWAP_MAP = {
    "anh": "em",
    "em": "anh",
}

_PUNCT_RE = re.compile(r"[^\w\s]", re.UNICODE)


def strip_vi_tones(text: str) -> str:
    s = unicodedata.normalize("NFD", (text or "").lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = unicodedata.normalize("NFC", s)
    s = s.replace("đ", "d")
    s = _PUNCT_RE.sub(" ", s)
    return " ".join(s.split())


@lru_cache(maxsize=8192)
def vi_phonetic_key(word: str, neutralize_pronoun: bool = True) -> str:
    """Compact Vietnamese phonetic skeleton collapsing common singing/reverb onset confusions."""
    w = strip_vi_tones(word).strip()
    if not w:
        return ""
    if neutralize_pronoun and w in ("anh", "em"):
        return "_prn_"
    # Onset normalization
    for src, dst in [
        ("ngh", "ng"),
        ("gh", "g"),
        ("ph", "f"),
        ("tr", "ch"),
        ("gi", "d"),
        ("qu", "kw"),
    ]:
        if w.startswith(src):
            w = dst + w[len(src) :]
            break
    if w.startswith("k") or w.startswith("q"):
        w = "c" + w[1:]
    elif w.startswith("r"):
        w = "d" + w[1:]
    elif w.startswith("x"):
        w = "s" + w[1:]
    elif w.startswith("v"):
        w = "d" + w[1:]
    # Coda/vowel equivalences common in singing
    w = w.replace("y", "i")
    if w.endswith("ch"):
        w = w[:-2] + "t"
    elif w.endswith("nh"):
        w = w[:-2] + "n"
    elif w.endswith("ng"):
        w = w[:-2] + "n"
    return w


@lru_cache(maxsize=32768)
def char_edit_sim(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    la, lb = len(a), len(b)
    if abs(la - lb) > max(la, lb) * 0.7:
        return 0.0
    prev = list(range(lb + 1))
    for i, ca in enumerate(a, 1):
        cur = [i] + [0] * lb
        for j, cb in enumerate(b, 1):
            cost = 0 if ca == cb else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        prev = cur
    return max(0.0, 1.0 - prev[lb] / float(max(la, lb)))


def word_phonetic_sim(w1: str, w2: str) -> float:
    k1 = vi_phonetic_key(w1, neutralize_pronoun=True)
    k2 = vi_phonetic_key(w2, neutralize_pronoun=True)
    if not k1 or not k2:
        return 0.0
    if k1 == k2:
        return 1.0
    base_sim = char_edit_sim(k1, k2)
    if base_sim < 0.90 and match_teacher_phonetic_alias(w1, w2):
        return 0.90
    return base_sim


def score_spaceless_phonetic_match(cand_keys: List[str], heard_keys: List[str]) -> float:
    """
    Space-invariant phonetic similarity for legato singing where Wav2Vec2-VN glues adjacent
    syllables without '|' word delimiters (e.g. 'thếnhmchìn', 'thơnấi', 'dânnđavề').
    Uses ordered 2-gram & 3-gram hit ratio over compact phonetic strings.
    """
    c_str = "".join(k.replace("_prn_", "an") for k in cand_keys if k)
    h_str = "".join(k.replace("_prn_", "an") for k in heard_keys if k)
    if len(c_str) < 4 or len(h_str) < 4:
        return 0.0

    # Ordered character-trigram subsequence matching with slight window slack
    c_grams = [c_str[i : i + 3] for i in range(len(c_str) - 2)]
    if not c_grams:
        return 0.0
    hits = 0
    cursor = 0
    for g in c_grams:
        pos = h_str.find(g, cursor)
        if pos >= 0:
            hits += 1
            cursor = pos + 1
        elif cursor > 0:
            # Allow a small backward look in case of minor transposition
            pos2 = h_str.find(g, max(0, cursor - 4))
            if pos2 >= 0:
                hits += 1
    tri_ratio = hits / float(len(c_grams))

    # Also compute ordered 2-gram ratio (forgiving on dropped single consonants in reverb)
    c_bi = [c_str[i : i + 2] for i in range(len(c_str) - 1)]
    bi_hits = 0
    cursor2 = 0
    for bg in c_bi:
        pos = h_str.find(bg, cursor2)
        if pos >= 0:
            bi_hits += 1
            cursor2 = pos + 1
    bi_ratio = bi_hits / float(max(1, len(c_bi)))
    return float(max(0.0, min(1.0, 0.65 * tri_ratio + 0.35 * bi_ratio)))


def score_phonetic_subsequence(cand_words: List[str], heard_words: List[str]) -> float:
    """
    Order-preserving local alignment similarity of `cand_words` inside `heard_words` (Smith-Waterman style),
    combined with space-invariant phonetic n-gram matching for glued Wav2Vec2-VN legato tokens.
    """
    m = len(cand_words)
    n = len(heard_words)
    if m == 0 or n == 0:
        return 0.0
    if m == n and cand_words == heard_words:
        return 1.0

    priors = load_teacher_priors()
    has_aliases = bool(isinstance(priors.get("phoneticAliases"), dict) and priors.get("phoneticAliases"))
    ck = [vi_phonetic_key(w, True) for w in cand_words]
    hk = [vi_phonetic_key(w, True) for w in heard_words]
    if m == n and ck == hk and any(ck):
        return 1.0

    # Local subsequence alignment using pure-Python lists (avoids slow NumPy scalar indexing in tight loops)
    prev_row = [0.0] * (n + 1)
    best_full = 0.0
    best_near = 0.0
    for i in range(1, m + 1):
        ci = ck[i - 1]
        cw_raw = cand_words[i - 1]
        cur_row = [0.0] * (n + 1)
        row_max = 0.0
        for j in range(1, n + 1):
            hj = hk[j - 1]
            if ci == hj and ci:
                sim = 1.0
            else:
                sim = char_edit_sim(ci, hj)
                if has_aliases and sim < 0.90 and match_teacher_phonetic_alias(cw_raw, heard_words[j - 1], priors):
                    sim = 0.90
            match_val = prev_row[j - 1] + (sim if sim >= 0.55 else -0.35)
            skip_heard = cur_row[j - 1] - 0.10
            skip_cand = prev_row[j] - 0.25
            v = match_val
            if skip_heard > v:
                v = skip_heard
            if skip_cand > v:
                v = skip_cand
            if v < 0.0:
                v = 0.0
            cur_row[j] = v
            if v > row_max:
                row_max = v
        if i == m:
            best_full = row_max
        elif i == m - 1 and m >= 3:
            best_near = row_max
        prev_row = cur_row

    word_score = max(0.0, min(1.0, max(best_full, best_near * 0.92) / float(m)))
    spaceless = score_spaceless_phonetic_match(ck, hk)
    return float(max(word_score, spaceless * 0.92))


def decode_ctc_free_words(
    full_emission: Any,
    frame_sec: float,
    vocab: Dict[str, int],
    blank_id: int,
) -> List[Dict[str, Any]]:
    """
    Greedy CTC decoding of full 20ms Wav2Vec2-VN emissions into timestamped Vietnamese words.
    Gives KaraStudio a second independent Vietnamese ASR transcript directly from the acoustic model.
    """
    import torch

    inv_vocab = {int(v): str(k) for k, v in vocab.items()}
    specials = {"<pad>", "<unk>", "<s>", "</s>", "[PAD]", "[UNK]", "*"}

    with torch.inference_mode():
        best_lp, best_ids = torch.max(full_emission, dim=-1)
        ids_np = best_ids.cpu().numpy()
        lp_np = best_lp.cpu().numpy()

    words: List[Dict[str, Any]] = []
    cur_chars: List[str] = []
    cur_lps: List[float] = []
    cur_start: Optional[int] = None
    cur_end: int = 0
    prev_id = -1

    def flush_word() -> None:
        nonlocal cur_chars, cur_lps, cur_start, cur_end
        if cur_chars and cur_start is not None:
            txt = "".join(cur_chars).strip()
            if txt:
                st = round(cur_start * frame_sec, 3)
                et = round(max(st + 0.06, (cur_end + 1) * frame_sec), 3)
                conf = float(np.exp(np.mean(cur_lps))) if cur_lps else 0.0
                words.append(
                    {
                        "text": txt,
                        "startTime": st,
                        "endTime": et,
                        "confidence": round(max(0.0, min(1.0, conf)), 3),
                    }
                )
        cur_chars = []
        cur_lps = []
        cur_start = None
        cur_end = 0

    for t in range(len(ids_np)):
        tid = int(ids_np[t])
        if tid == prev_id:
            if cur_start is not None and tid != blank_id:
                cur_end = t
            continue
        prev_id = tid

        if tid == blank_id:
            continue
        tok = inv_vocab.get(tid, "")
        if not tok or tok in specials:
            continue
        if tok in ("|", " "):
            flush_word()
            continue

        if cur_start is None:
            cur_start = t
        cur_end = t
        cur_chars.append(tok)
        cur_lps.append(float(lp_np[t]))

    flush_word()
    return words


def encode_phrase_ctc_tokens(
    words: List[str],
    vocab: Dict[str, int],
    tokenizer_fn: Any,
) -> List[int]:
    """Encode a list of words into Wav2Vec2-VN / MMS_FA token IDs (including '|' word boundaries when in vocab)."""
    sep_id = vocab.get("|", vocab.get(" ", None))
    toks: List[int] = []
    for wi, w in enumerate(words):
        w_ids = tokenizer_fn(w, vocab)
        if not w_ids:
            continue
        if wi > 0 and sep_id is not None and toks:
            toks.append(int(sep_id))
        toks.extend(int(x) for x in w_ids)
    return toks


def score_subsequence_ctc_llr(
    rel_em: np.ndarray,
    frame_offset: int,
    frame_sec: float,
    words: List[str],
    vocab: Dict[str, int],
    blank_id: int,
    tokenizer_fn: Any,
) -> Tuple[float, float, float]:
    """
    Contrastive Subsequence CTC Viterbi DP over per-frame relative log-likelihoods
      R[t, v] = E[t, v] - max_u E[t, u] <= 0.
    Finds the optimal sub-interval [t_start, t_end] inside `rel_em` where `words` is sung,
    returning (mean_llr_per_frame, start_sec, end_sec).

    Because R[t, v] subtracts the unconstrained peak at every frame, only phrases whose
    actual Vietnamese phonemes match the vocal track achieve LLR near 0 (typically -0.15..-1.25);
    wrong songs/unrelated phrases drop sharply (-1.8..-4.5).
    """
    toks = encode_phrase_ctc_tokens(words, vocab, tokenizer_fn)
    if not toks or rel_em.shape[0] < len(toks) + 2:
        return -99.0, 0.0, 0.0

    T = rel_em.shape[0]
    L = len(toks)
    # Build CTC expanded state sequence: [blank, tok_0, blank, tok_1, ..., tok_{L-1}, blank]
    S = 2 * L + 1
    state_toks = np.full(S, blank_id, dtype=np.int32)
    state_toks[1::2] = np.asarray(toks, dtype=np.int32)

    # Which odd states can skip the preceding blank (when tok[k] != tok[k-1])
    can_skip = np.zeros(S, dtype=bool)
    for s in range(3, S, 2):
        if state_toks[s] != state_toks[s - 2]:
            can_skip[s] = True

    n_words = max(1, len(words))
    min_frames = max(L, int(round(max(0.35, n_words * 0.11) / max(1e-4, frame_sec))))
    max_frames = max(min_frames + 10, int(round(max(1.8, n_words * 1.15) / max(1e-4, frame_sec))))

    NEG_INF = -1e9
    dp = np.full(S, NEG_INF, dtype=np.float32)
    sf = np.zeros(S, dtype=np.int32)  # start frame of first non-blank state (state 1)
    dp[0] = 0.0
    sf[0] = 0

    best_llr = -99.0
    best_f0 = 0
    best_f1 = 0
    last_nb = S - 2  # last non-blank token state (prevents blank padding inflation!)

    # Pre-index emission table for states -> shape (T, S)
    em_states = np.ascontiguousarray(rel_em[:, state_toks], dtype=np.float32)  # (T, S) float32
    new_dp = np.empty(S, dtype=np.float32)
    new_sf = np.empty(S, dtype=np.int32)
    skip_idx = np.flatnonzero(can_skip) if S >= 4 else np.empty(0, dtype=np.int32)
    has_skip = len(skip_idx) > 0
    skip_src = skip_idx - 2 if has_skip else skip_idx

    for t in range(T):
        em_t = em_states[t]
        np.copyto(new_dp, dp)
        np.copyto(new_sf, sf)

        # Transition from s - 1 -> s
        cand1 = dp[:-1]
        better1 = cand1 > new_dp[1:]
        new_dp[1:][better1] = cand1[better1]
        new_sf[1:][better1] = sf[:-1][better1]

        # Skip-blank transition s - 2 -> s (only at precomputed skip_idx positions!)
        if has_skip:
            cand2 = dp[skip_src]
            cur2 = new_dp[skip_idx]
            better2 = cand2 > cur2
            if np.any(better2):
                hit_dst = skip_idx[better2]
                new_dp[hit_dst] = cand2[better2]
                new_sf[hit_dst] = sf[skip_src[better2]]

        # Add per-frame relative emission score
        new_dp += em_t

        # Free start at state 0 (leading skip) and fresh entry into state 1 at frame t
        new_dp[0] = 0.0
        new_sf[0] = t
        fresh_s1 = float(em_t[1])
        if fresh_s1 > new_dp[1]:
            new_dp[1] = fresh_s1
            new_sf[1] = t
        elif new_sf[1] == 0 and dp[1] <= NEG_INF * 0.5:
            new_sf[1] = t

        dp, new_dp = new_dp, dp
        sf, new_sf = new_sf, sf

        end_score = float(dp[last_nb])
        if end_score > NEG_INF * 0.5:
            span = (t - int(sf[last_nb])) + 1
            if min_frames <= span <= max_frames:
                llr = end_score / float(span)
                if llr > best_llr:
                    best_llr = llr
                    best_f0 = int(sf[last_nb])
                    best_f1 = t + 1

    if best_llr <= -90.0:
        return -99.0, 0.0, 0.0

    t_start = (frame_offset + best_f0) * frame_sec
    t_end = (frame_offset + best_f1) * frame_sec
    return float(best_llr), float(t_start), float(t_end)


def build_pronoun_swap_variant(words: List[str]) -> Optional[List[str]]:
    swapped = [PRONOUN_SWAP_MAP.get(strip_vi_tones(w), w) for w in words]
    if swapped == words:
        return None
    return swapped


def score_candidate_with_pronoun_tolerance(
    rel_em: np.ndarray,
    frame_offset: int,
    frame_sec: float,
    words: List[str],
    vocab: Dict[str, int],
    blank_id: int,
    tokenizer_fn: Any,
) -> Tuple[float, float, float, List[str]]:
    llr, st, et = score_subsequence_ctc_llr(rel_em, frame_offset, frame_sec, words, vocab, blank_id, tokenizer_fn)
    best_words = words
    swapped = build_pronoun_swap_variant(words)
    if swapped is not None:
        llr2, st2, et2 = score_subsequence_ctc_llr(
            rel_em, frame_offset, frame_sec, swapped, vocab, blank_id, tokenizer_fn
        )
        # Only prefer pronoun-swapped variant if it clearly wins acoustically
        if llr2 > llr + 0.08:
            return llr2, st2, et2, words  # keep original lyric text for clean karaoke display
    return llr, st, et, best_words


def detect_vocal_blocks_for_section_map(
    rms_10ms: np.ndarray,
    hop_sec: float,
    total_dur: float,
    min_block_sec: float = 2.2,
    break_gap_sec: float = 2.0,
    max_block_sec: float = 26.0,
) -> List[Tuple[float, float]]:
    """Segment track into continuous singing blocks separated by instrumental breaks (>= 2.0s)."""
    n = len(rms_10ms)
    if n < 20:
        return [(0.0, total_dur)] if total_dur >= min_block_sec else []

    peak = float(np.percentile(rms_10ms, 98))
    if peak < 1e-4:
        return []

    high_th = max(peak * 0.14, float(np.median(rms_10ms)) * 2.0)
    low_th = high_th * 0.55

    active = np.zeros(n, dtype=bool)
    in_voice = False
    for i in range(n):
        v = float(rms_10ms[i])
        if not in_voice and v >= high_th:
            in_voice = True
        elif in_voice and v < low_th:
            in_voice = False
        active[i] = in_voice

    raw_segs: List[Tuple[float, float]] = []
    cur_s: Optional[int] = None
    for i in range(n):
        if active[i] and cur_s is None:
            cur_s = i
        elif not active[i] and cur_s is not None:
            raw_segs.append((cur_s * hop_sec, i * hop_sec))
            cur_s = None
    if cur_s is not None:
        raw_segs.append((cur_s * hop_sec, n * hop_sec))

    # Drop tiny noise blips < 0.25s before merging
    raw_segs = [(s, e) for s, e in raw_segs if (e - s) >= 0.25]
    if not raw_segs:
        return []

    # Merge gaps < break_gap_sec into continuous musical Vocal Blocks
    merged: List[Tuple[float, float]] = []
    for s, e in raw_segs:
        if merged and (s - merged[-1][1]) < break_gap_sec:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))

    # Filter out tiny ad-lib blips < min_block_sec
    merged = [(max(0.0, s - 0.15), min(total_dur, e + 0.15)) for s, e in merged if (e - s) >= min_block_sec]

    # Split extra-long continuous singing blocks (> max_block_sec) at deepest natural breath/pause dips
    final_blocks: List[Tuple[float, float]] = []
    for bs, be in merged:
        if (be - bs) <= max_block_sec:
            final_blocks.append((round(bs, 2), round(be, 2)))
            continue
        cur = bs
        while (be - cur) > max_block_sec:
            search_lo = cur + max(8.0, max_block_sec * 0.45)
            search_hi = min(be - 5.0, cur + max_block_sec)
            if search_hi <= search_lo:
                break
            f_lo = max(0, min(n - 1, int(search_lo / hop_sec)))
            f_hi = max(f_lo + 1, min(n, int(search_hi / hop_sec)))
            # Smooth over 250ms to find true pause between stanzas rather than single consonant dip
            sub = rms_10ms[f_lo:f_hi]
            win = min(len(sub), 25)
            if win >= 5:
                sm = np.convolve(sub, np.ones(win, dtype=np.float32) / float(win), mode="same")
                split_idx = f_lo + int(np.argmin(sm))
            else:
                split_idx = f_lo + int(np.argmin(sub))
            split_t = split_idx * hop_sec
            final_blocks.append((round(cur, 2), round(split_t, 2)))
            cur = split_t
        if (be - cur) >= min_block_sec:
            final_blocks.append((round(cur, 2), round(be, 2)))

    return final_blocks


def run_spot_holes_mode(
    full_emission: Any,
    frame_sec: float,
    total_dur: float,
    rms_10ms: np.ndarray,
    rms_hop_sec: float,
    vocab: Dict[str, int],
    blank_id: int,
    tokenizer_fn: Any,
    device: Any,
    payload: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Spot missed official lyric lines inside vocal holes using Contrastive Subsequence CTC LLR.
    """
    import torch

    holes = payload.get("holes") or []
    candidates = payload.get("candidates") or []
    default_role = str(payload.get("defaultRole") or "Nam")

    free_words = decode_ctc_free_words(full_emission, frame_sec, vocab, blank_id)

    # Pre-compute per-frame relative log-likelihood matrix R[t, v] = E[t, v] - max_u E[t, u]
    with torch.inference_mode():
        max_em = torch.max(full_emission, dim=-1, keepdim=True).values
        rel_full_np = (full_emission - max_em).cpu().numpy().astype(np.float32)

    total_frames = rel_full_np.shape[0]
    distinct_songs = len({c.get("songId", 1) for c in candidates})
    is_mashup = distinct_songs >= 2

    cand_entries = []
    for idx, c in enumerate(candidates):
        txt = str(c.get("text") or "").strip()
        toks = tokenize_lyric_words(txt)
        if len(toks) < 2:
            continue
        raw_all_idxs = c.get("allLineIndices")
        if isinstance(raw_all_idxs, list) and raw_all_idxs:
            all_idxs = sorted({int(x) for x in raw_all_idxs})
        else:
            all_idxs = [int(c.get("lineIdx", idx))]
        cand_entries.append(
            {
                "idx": idx,
                "songId": c.get("songId", 1),
                "lineIdx": all_idxs[0],
                "allLineIndices": all_idxs,
                "text": txt,
                "words": toks,
                "isPrevRemainder": bool(c.get("isPrevRemainder")),
                "isNextRemainder": bool(c.get("isNextRemainder")),
            }
        )

    # Identify sub-clauses vs full parent lines across ALL repeated occurrences of each line
    max_words_by_key: Dict[Tuple[Any, int], int] = {}
    full_parent_by_key: Dict[Tuple[Any, int], Dict[str, Any]] = {}
    for ce in cand_entries:
        for li in ce["allLineIndices"]:
            k = (ce["songId"], li)
            if len(ce["words"]) > max_words_by_key.get(k, 0):
                max_words_by_key[k] = len(ce["words"])
                full_parent_by_key[k] = ce
    for ce in cand_entries:
        k0 = (ce["songId"], ce["lineIdx"])
        is_rem = bool(ce.get("isPrevRemainder") or ce.get("isNextRemainder"))
        ce["isSubClause"] = (not is_rem) and (len(ce["words"]) < max_words_by_key.get(k0, len(ce["words"])))

    def _find_anchor_matches(anchor_text: str) -> List[Tuple[Any, int]]:
        atoks = tokenize_lyric_words(anchor_text)
        if len(atoks) < 2:
            return []
        hits: List[Tuple[float, Dict[str, Any]]] = []
        for ce in cand_entries:
            s1 = score_phonetic_subsequence(atoks, ce["words"])
            s2 = score_phonetic_subsequence(ce["words"], atoks)
            sim = max(s1, s2)
            if sim >= 0.58:
                hits.append((sim, ce))
        hits.sort(key=lambda x: x[0], reverse=True)
        out_anchors: List[Tuple[Any, int]] = []
        seen_a = set()
        for _, ce in hits[:3]:
            for li in ce["allLineIndices"]:
                pair = (ce["songId"], li)
                if pair not in seen_a:
                    seen_a.add(pair)
                    out_anchors.append(pair)
        return out_anchors

    def _is_neighbor(ce: Dict[str, Any], neighbor_keys: set) -> bool:
        sid = ce["songId"]
        return any((sid, li) in neighbor_keys for li in ce["allLineIndices"])

    def _has_whisper_hyphen_stutter(txt: str) -> bool:
        stutters = sum(1 for tok in re.split(r"\s+", (txt or "").strip()) if tok.startswith("-") and len(tok) >= 2)
        return stutters >= 2

    spotted_lines: List[Dict[str, Any]] = []
    boundary_repairs: List[Dict[str, Any]] = []
    repaired_idx_set = set()
    existing_lines = payload.get("existingLines") or []
    holes_queue: List[Dict[str, Any]] = [dict(h) for h in holes]
    is_custom_pool = bool(payload.get("isCustomPool"))
    is_cloud_asr = bool(payload.get("isCloudAsr"))
    is_region_spot = bool(payload.get("isRegionSpot"))
    global_rms_p95 = float(payload.get("_globalRmsP95") or 0.0)
    global_rms_p98 = float(payload.get("_globalRmsP98") or 0.0)
    track_rms_p95 = global_rms_p95 if global_rms_p95 > 1e-6 else (float(np.percentile(rms_10ms, 95)) if len(rms_10ms) > 0 else 0.0)
    track_rms_p98 = global_rms_p98 if global_rms_p98 > 1e-6 else (float(np.percentile(rms_10ms, 98)) if len(rms_10ms) > 0 else 0.0)
    min_hole_span = 0.55 if is_region_spot else 1.1
    pre_purged_ghosts: set = set()

    # Pre-map each existing official line to its best-matching official candidate (songId, allLineIndices).
    # Unverified _isWhisperFallback lines keep None so Pre-Pass 2A / Pass 2 always audit and snap them!
    exact_cand_by_norm: Dict[str, Dict[str, Any]] = {}
    for ce in cand_entries:
        ce_norm = strip_vi_tones(ce["text"])
        ce["normText"] = ce_norm
        ce["pkeys"] = [vi_phonetic_key(w, True) for w in ce["words"]]
        ce["pkeySet"] = {k for k in ce["pkeys"] if k}
        prev_c = exact_cand_by_norm.get(ce_norm)
        if ce_norm and (prev_c is None or len(ce["allLineIndices"]) > len(prev_c["allLineIndices"])):
            exact_cand_by_norm[ce_norm] = ce

    line_song_map: List[Optional[Tuple[Any, List[int]]]] = []
    if existing_lines and cand_entries:
        for ex in existing_lines:
            if ex.get("_isWhisperFallback"):
                line_song_map.append(None)
                continue
            ex_txt = str(ex.get("text") or "")
            ex_norm = strip_vi_tones(ex_txt)
            exact_ce = exact_cand_by_norm.get(ex_norm)
            if exact_ce is not None:
                line_song_map.append((exact_ce["songId"], exact_ce["allLineIndices"]))
                continue
            etoks = tokenize_lyric_words(ex_txt)
            best_m: Optional[Tuple[float, Any, List[int]]] = None
            if len(etoks) >= 2:
                e_pkeys = [vi_phonetic_key(w, True) for w in etoks]
                e_pset = {k for k in e_pkeys if k}
                for ce in cand_entries:
                    if e_pset and ce["pkeySet"] and not (e_pset & ce["pkeySet"]):
                        continue
                    sim = max(
                        score_phonetic_subsequence(etoks, ce["words"]),
                        score_phonetic_subsequence(ce["words"], etoks),
                    )
                    if sim >= 0.72 and (best_m is None or sim > best_m[0]):
                        best_m = (sim, ce["songId"], ce["allLineIndices"])
                        if sim >= 0.995:
                            break
            line_song_map.append((best_m[1], best_m[2]) if best_m else None)

    # Pre-Pass 0: Acoustic De-Bloat of Stretched Existing Lines
    # If Whisper bridged a 3-4s pause or DJ drop onto the start/end of a real line (e.g. attaching
    # a 152.69s DJ word onto "Ai cũng mong mình quên một cách vội vã" actually sung at 157.02->160.23s,
    # swallowing "Khi mà ta lìa xa" at 154.36->156.32s!), shrink the bloated line to its true 20ms
    # Wav2Vec2-VN acoustic span and immediately queue the uncovered >= 1.25s span into holes_queue!
    if existing_lines and cand_entries:
        for i, ex in enumerate(existing_lines):
            if ex.get("_isWhisperFallback"):
                continue
            ex_st = float(ex.get("startTime", 0.0))
            ex_et = float(ex.get("endTime", ex_st))
            ex_dur = ex_et - ex_st
            ex_toks = tokenize_lyric_words(str(ex.get("text") or ""))
            if len(ex_toks) < 3 or ex_dur < min(4.0, max(2.8, len(ex_toks) * 0.46)):
                continue
            df0 = max(0, min(total_frames - 1, int(max(0.0, ex_st - 0.15) / frame_sec)))
            df1 = max(df0 + 1, min(total_frames, int(min(total_dur, ex_et + 0.15) / frame_sec)))
            if df1 <= df0 + 12:
                continue
            d_llr, true_st, true_et, _ = score_candidate_with_pronoun_tolerance(
                rel_full_np[df0:df1], df0, frame_sec, ex_toks, vocab, blank_id, tokenizer_fn
            )
            true_dur = true_et - true_st
            lead_stolen = true_st - ex_st
            tail_stolen = ex_et - true_et
            tail_heard = (
                [w["text"] for w in free_words if w["startTime"] >= true_et + 0.05 and w["endTime"] <= ex_et + 0.15]
                if tail_stolen >= 0.85
                else []
            )
            lead_debloat = lead_stolen >= 1.40
            tail_debloat = tail_stolen >= 1.40 or (tail_stolen >= 0.90 and len(tail_heard) >= 2)
            if (
                d_llr >= -0.95
                and true_dur >= max(0.80, len(ex_toks) * 0.115)
                and (lead_debloat or tail_debloat)
            ):
                af0 = max(0, min(total_frames - 1, int(max(ex_st, true_st - 0.15) / frame_sec)))
                af1 = max(af0 + 1, min(total_frames, int(min(ex_et + 0.20, true_et + 0.20) / frame_sec)))
                detailed = align_word_block_detailed(
                    full_emission[af0:af1],
                    af0 * frame_sec,
                    frame_sec,
                    ex_toks,
                    vocab,
                    device,
                    blank_id=blank_id,
                    tokenizer_fn=tokenizer_fn,
                )
                if detailed is not None and len(detailed[0]) == len(ex_toks):
                    spans = detailed[0]
                    w_scores = detailed[1]
                    fb_flag = False
                else:
                    step = max(0.08, true_dur / max(1, len(ex_toks)))
                    spans = [(true_st + k * step, true_st + (k + 1) * step) for k in range(len(ex_toks))]
                    w_scores = None
                    fb_flag = True
                sylls = snap_and_regularize_line_syllables(
                    words=ex_toks,
                    spans=spans,
                    right_limit=min(total_dur, true_et + 0.25) if tail_debloat else min(total_dur, ex_et + 0.20),
                    rms_10ms=rms_10ms,
                    rms_hop_sec=rms_hop_sec,
                    is_tight_next=bool(tail_debloat),
                    word_scores=w_scores,
                    is_fallback=fb_flag,
                    engine_tag="wav2vec2_vi" if blank_id != 0 else "mms_fa",
                )
                if sylls:
                    new_st = round(float(sylls[0]["startTime"]), 3)
                    new_et = round(float(sylls[-1]["endTime"]), 3)
                    ex["startTime"] = new_st
                    ex["endTime"] = new_et
                    boundary_repairs.append(
                        {
                            "replaceIndex": i,
                            "oldText": str(ex.get("text") or ""),
                            "line": {
                                "lineIndex": i + 1,
                                "role": str(ex.get("role") or default_role),
                                "text": str(ex.get("text") or ""),
                                "startTime": new_st,
                                "endTime": new_et,
                                "syllables": sylls,
                                "acousticLlr": round(d_llr, 3),
                            },
                        }
                    )
                    repaired_idx_set.add(i)
                    if (new_st - ex_st) >= 1.15:
                        prev_t = str(existing_lines[i - 1].get("text") or "") if i > 0 else ""
                        if i > 0 and bool(existing_lines[i - 1].get("_isWhisperFallback")) and not _find_anchor_matches(prev_t):
                            for pi in range(i - 2, max(-1, i - 4), -1):
                                if not bool(existing_lines[pi].get("_isWhisperFallback")):
                                    prev_t = str(existing_lines[pi].get("text") or "")
                                    break
                        holes_queue.append(
                            {
                                "startTime": ex_st,
                                "endTime": new_st - 0.05,
                                "prevText": prev_t,
                                "nextText": str(ex.get("text") or ""),
                            }
                        )
                    if (ex_et - new_et) >= 1.15 or ((ex_et - new_et) >= 0.90 and len(tail_heard) >= 2):
                        next_t = str(existing_lines[i + 1].get("text") or "") if i + 1 < len(existing_lines) else ""
                        if i + 1 < len(existing_lines) and bool(existing_lines[i + 1].get("_isWhisperFallback")) and not _find_anchor_matches(next_t):
                            for ni in range(i + 2, min(len(existing_lines), i + 4)):
                                if not bool(existing_lines[ni].get("_isWhisperFallback")):
                                    next_t = str(existing_lines[ni].get("text") or "")
                                    break
                        holes_queue.append(
                            {
                                "startTime": new_et + 0.05,
                                "endTime": ex_et,
                                "prevText": str(ex.get("text") or ""),
                                "nextText": next_t,
                                "_fromDebloat": True,
                            }
                        )

    # Pre-Pass 0B: Custom-Paste Whisper-Fallback Gibberish Purge BEFORE holes_queue.
    # If Whisper produced raw unmatched gibberish (especially BPE hyphen-stutter loops like
    # "Trời đẹp -hô -ho -hôn..." / "Miếng mắt nó yên khô hô -hu" / "-hu -hu hôn mộng nhu bê du"
    # or EDM DJ drops) sitting outside official lines in a custom-paste track, purge the ENTIRE
    # contiguous fallback run now and push its freed active vocal span into holes_queue so CTC
    # Phrase-Spotter immediately recovers the true official lyrics there!
    if is_custom_pool and len(existing_lines) >= 3 and cand_entries:
        fb_indices = [
            i
            for i, ex in enumerate(existing_lines)
            if i not in repaired_idx_set
            and bool(ex.get("_isWhisperFallback"))
            and line_song_map[i] is None
        ]
        # Group contiguous fallback lines into runs
        fb_runs: List[List[int]] = []
        for idx_f in fb_indices:
            if (
                fb_runs
                and idx_f == fb_runs[-1][-1] + 1
                and (
                    float(existing_lines[idx_f].get("startTime", 0.0))
                    - float(existing_lines[fb_runs[-1][-1]].get("endTime", 0.0))
                )
                <= 1.25
            ):
                fb_runs[-1].append(idx_f)
            else:
                fb_runs.append([idx_f])

        for run in fb_runs:
            i0, i1 = run[0], run[-1]
            run_st = float(existing_lines[i0].get("startTime", 0.0))
            run_et = float(existing_lines[i1].get("endTime", run_st))
            run_prev_gap = (
                run_st - float(existing_lines[i0 - 1].get("endTime", 0.0)) if i0 > 0 else 99.0
            )
            run_next_gap = (
                float(existing_lines[i1 + 1].get("startTime", total_dur)) - run_et
                if i1 + 1 < len(existing_lines)
                else 99.0
            )
            any_hyphen_stutter = any(
                _has_whisper_hyphen_stutter(str(existing_lines[k].get("text") or "")) for k in run
            )
            all_low_psim = True
            any_self_verified = False
            for k in run:
                kst = float(existing_lines[k].get("startTime", 0.0))
                ket = float(existing_lines[k].get("endTime", kst))
                k_heard = [
                    w["text"]
                    for w in free_words
                    if w["endTime"] >= kst - 0.15 and w["startTime"] <= ket + 0.15
                ]
                if len(k_heard) >= 2:
                    k_toks = tokenize_lyric_words(str(existing_lines[k].get("text") or ""))
                    k_self = score_phonetic_subsequence(k_toks, k_heard) if len(k_toks) >= 2 else 0.0
                    k_is_cloud = is_cloud_asr or bool(existing_lines[k].get("_fromCloudAsr"))
                    if k_self >= (0.28 if k_is_cloud else 0.34):
                        any_self_verified = True
                k_best = (
                    max((score_phonetic_subsequence(ce["words"], k_heard) for ce in cand_entries), default=0.0)
                    if len(k_heard) >= 2
                    else 0.0
                )
                if k_best >= 0.30:
                    all_low_psim = False
                    break

            if any_hyphen_stutter or (
                all_low_psim and not any_self_verified and (run_prev_gap >= 1.2 or run_next_gap >= 1.2)
            ):
                for k in run:
                    pre_purged_ghosts.add(k)
                if (run_et - run_st) >= 1.15:
                    already_covered = any(
                        (
                            min(float(h.get("endTime", 0.0)), run_et)
                            - max(float(h.get("startTime", 0.0)), run_st)
                        )
                        >= (run_et - run_st) * 0.70
                        for h in holes_queue
                    )
                    if not already_covered:
                        prev_t = str(existing_lines[i0 - 1].get("text") or "") if i0 > 0 else ""
                        next_t = (
                            str(existing_lines[i1 + 1].get("text") or "")
                            if i1 + 1 < len(existing_lines)
                            else ""
                        )
                        next_bound = (
                            float(existing_lines[i1 + 1].get("startTime", total_dur)) - 0.05
                            if i1 + 1 < len(existing_lines)
                            else total_dur
                        )
                        holes_queue.append(
                            {
                                "startTime": run_st,
                                "endTime": min(next_bound, run_et + 0.45),
                                "prevText": prev_t,
                                "nextText": next_t,
                            }
                        )

    # Merge touching / overlapping holes (e.g. an original gap + a Pre-Pass 0 lead/tail de-bloat hole
    # on the same missing lyric line!) when no kept official line sits between them.
    if len(holes_queue) >= 2 and not is_region_spot:
        holes_queue.sort(key=lambda h: float(h.get("startTime", 0.0)))
        merged_holes: List[Dict[str, Any]] = []
        for h in holes_queue:
            hst = float(h.get("startTime", 0.0))
            het = float(h.get("endTime", 0.0))
            if merged_holes and hst <= float(merged_holes[-1].get("endTime", 0.0)) + 0.35:
                prev_et_h = float(merged_holes[-1].get("endTime", 0.0))
                has_kept_between = any(
                    (idx_e not in pre_purged_ghosts)
                    and (not bool(ex_l.get("_isWhisperFallback")))
                    and float(ex_l.get("startTime", 0.0)) >= prev_et_h - 0.10
                    and float(ex_l.get("endTime", 0.0)) <= hst + 0.10
                    for idx_e, ex_l in enumerate(existing_lines)
                )
                if not has_kept_between:
                    if het > prev_et_h:
                        merged_holes[-1]["endTime"] = het
                        if h.get("nextText"):
                            merged_holes[-1]["nextText"] = h["nextText"]
                    if h.get("_fromDebloat"):
                        merged_holes[-1]["_fromDebloat"] = True
                    continue
            merged_holes.append(h)
        holes_queue = merged_holes

    for h_idx, hole in enumerate(holes_queue):
        h_st = max(0.0, float(hole.get("startTime", 0.0)))
        h_et = min(total_dur, float(hole.get("endTime", 0.0)))
        eff_min_hole = 0.85 if hole.get("_fromDebloat") else min_hole_span
        if (h_et - h_st) < eff_min_hole or not cand_entries:
            continue

        # Identify neighboring lyric lines right after prevText and right before nextText
        # so they are ALWAYS acoustically evaluated by exact 20ms CTC LLR (never dropped by word-space glitches!)
        prev_anchors = _find_anchor_matches(str(hole.get("prevText") or ""))
        next_anchors = _find_anchor_matches(str(hole.get("nextText") or ""))
        prev_songs = {sid for sid, _ in prev_anchors}
        next_songs = {sid for sid, _ in next_anchors}
        shared_sandwich = prev_songs & next_songs
        sandwiched_song_id = next(iter(shared_sandwich)) if len(shared_sandwich) == 1 else None
        strict_between_keys = set()
        for sid_p, lp in prev_anchors:
            for sid_n, ln_idx in next_anchors:
                if sid_p == sid_n and lp < ln_idx and (ln_idx - lp) <= 4:
                    for mid_li in range(lp + 1, ln_idx):
                        strict_between_keys.add((sid_p, mid_li))
        neighbor_keys = set()
        if strict_between_keys:
            neighbor_keys.update(strict_between_keys)
        else:
            for sid, lidx in prev_anchors:
                for d in (0, 1, 2, 3):
                    neighbor_keys.add((sid, lidx + d))
            for sid, lidx in next_anchors:
                for d in (0, 1, 2, 3):
                    if lidx - d >= 0:
                        neighbor_keys.add((sid, lidx - d))

        # Iteratively spot non-overlapping lines within the hole (supports multi-line holes!)
        sub_windows: List[Tuple[float, float]] = [(h_st, h_et)]
        used_cand_indices = set()
        max_spots_in_hole = max(1, min(8 if is_region_spot else 6, int((h_et - h_st) / (1.0 if is_region_spot else 1.5))))
        spots_found = 0

        # Joint Multi-Line Sandwich CTC Solver (Full-Song + Region Mode):
        # When prevText (lp) and nextText (ln_idx) of the EXACT SAME SONG strictly bracket 2..8
        # consecutive missing official lines (e.g. a 5-bar fast-rap run dropped by Whisper or a
        # filtered breakdown), solve them jointly in one 20ms CTC Viterbi pass so line 1 cannot
        # stretch across and swallow lines 2..N!
        best_seq: Optional[List[Dict[str, Any]]] = None
        max_sandwich_n = 4 if is_region_spot else 8
        for sid_p, lp in prev_anchors:
            for sid_n, ln_idx in next_anchors:
                n_mid = ln_idx - lp - 1
                if sid_p == sid_n and 2 <= n_mid <= max_sandwich_n:
                    seq_cands = [full_parent_by_key.get((sid_p, li)) for li in range(lp + 1, ln_idx)]
                    if all(c is not None and len(c.get("words") or []) >= 2 for c in seq_cands):
                        total_mid_words = sum(len(c["words"]) for c in seq_cands)  # type: ignore[index]
                        min_span_req = n_mid * 1.45 if is_region_spot else max(1.15, total_mid_words * 0.072)
                        if (h_et - h_st) >= min_span_req:
                            if best_seq is None or len(seq_cands) < len(best_seq):
                                best_seq = seq_cands  # type: ignore[assignment]
        if best_seq:
            hr0 = max(0, min(len(rms_10ms) - 1, int(h_st / rms_hop_sec)))
            hr1 = max(hr0 + 1, min(len(rms_10ms), int(h_et / rms_hop_sec)))
            hole_p85 = float(np.percentile(rms_10ms[hr0:hr1], 85)) if hr1 > hr0 else 0.0
            if hole_p85 >= track_rms_p98 * 0.10:
                concat_words: List[str] = []
                seq_counts: List[int] = []
                for sc in best_seq:
                    concat_words.extend(sc["words"])
                    seq_counts.append(len(sc["words"]))
                j_pad = 0.15 if is_region_spot else 0.40
                jf0 = max(0, min(total_frames - 1, int(max(0.0, h_st - j_pad) / frame_sec)))
                jf1 = max(jf0 + 1, min(total_frames, int(min(total_dur, h_et + j_pad) / frame_sec)))
                j_det = align_word_block_detailed(
                    full_emission[jf0:jf1],
                    jf0 * frame_sec,
                    frame_sec,
                    concat_words,
                    vocab,
                    device,
                    blank_id=blank_id,
                    tokenizer_fn=tokenizer_fn,
                )
                if j_det is not None and len(j_det[0]) == len(concat_words):
                    j_spans, j_scores = j_det
                    j_mean_lp = float(np.mean(j_scores)) if j_scores else -10.0
                    min_j_lp = -5.2 if is_region_spot else (-2.90 if is_mashup else -3.35)
                    mashup_psim_ok = True
                    if (not is_region_spot) and is_mashup:
                        h_heard = [
                            w["text"]
                            for w in free_words
                            if w["endTime"] >= h_st - 0.30 and w["startTime"] <= h_et + 0.30
                        ]
                        mashup_psim_ok = (
                            len(h_heard) >= 3
                            and score_phonetic_subsequence(concat_words, h_heard) >= 0.25
                        )
                    if j_mean_lp >= min_j_lp and mashup_psim_ok:
                        built_seq: List[Dict[str, Any]] = []
                        cur_w = 0
                        seq_ok = True
                        good_seq_lines = 0
                        for s_idx, (sc, wc) in enumerate(zip(best_seq, seq_counts)):
                            l_words = concat_words[cur_w : cur_w + wc]
                            l_spans = j_spans[cur_w : cur_w + wc]
                            l_scores = j_scores[cur_w : cur_w + wc]
                            cur_w += wc
                            next_st = float(j_spans[cur_w][0]) if cur_w < len(j_spans) else min(total_dur, h_et + 0.20)
                            l_dur = float(l_spans[-1][1]) - float(l_spans[0][0])
                            l_lp = float(np.mean(l_scores)) if l_scores else j_mean_lp
                            lr0 = max(0, min(len(rms_10ms) - 1, int(float(l_spans[0][0]) / rms_hop_sec)))
                            lr1 = max(lr0 + 1, min(len(rms_10ms), int(float(l_spans[-1][1]) / rms_hop_sec)))
                            l_p85 = float(np.percentile(rms_10ms[lr0:lr1], 85)) if lr1 > lr0 else 0.0
                            min_l_dur = max(0.55, wc * 0.11) if is_region_spot else max(0.28, wc * 0.060)
                            if l_dur < min_l_dur or l_dur > max(6.8, wc * 1.20) or l_p85 < track_rms_p98 * 0.08:
                                seq_ok = False
                                break
                            if (not is_region_spot) and l_lp < -5.8:
                                seq_ok = False
                                break
                            if l_lp >= -4.0:
                                good_seq_lines += 1
                            sylls = snap_and_regularize_line_syllables(
                                words=l_words,
                                spans=l_spans,
                                right_limit=min(total_dur, next_st),
                                rms_10ms=rms_10ms,
                                rms_hop_sec=rms_hop_sec,
                                is_tight_next=(s_idx + 1 < len(best_seq)),
                                word_scores=l_scores,
                                is_fallback=False,
                                engine_tag="wav2vec2_vi" if blank_id != 0 else "mms_fa",
                                is_recovered=True,
                            )
                            if not sylls:
                                seq_ok = False
                                break
                            built_seq.append(
                                {
                                    "lineIndex": len(spotted_lines) + len(built_seq) + 1,
                                    "role": default_role,
                                    "text": sc["text"],
                                    "startTime": round(float(sylls[0]["startTime"]), 3),
                                    "endTime": round(float(sylls[-1]["endTime"]), 3),
                                    "syllables": sylls,
                                    "songId": sc["songId"],
                                    "acousticLlr": round(l_lp, 3),
                                    "phoneticSim": 0.5,
                                }
                            )
                        if (not is_region_spot) and good_seq_lines < max(2, int(len(best_seq) * 0.72)):
                            seq_ok = False
                        if seq_ok and len(built_seq) == len(best_seq):
                            spotted_lines.extend(built_seq)
                            sub_windows = []

        while sub_windows and spots_found < max_spots_in_hole:
            w_st, w_et = sub_windows.pop(0)
            if (w_et - w_st) < eff_min_hole:
                continue

            # Check active vocal energy inside this sub-window
            r0 = max(0, min(len(rms_10ms) - 1, int(w_st / rms_hop_sec)))
            r1 = max(r0 + 1, min(len(rms_10ms), int(w_et / rms_hop_sec)))
            if float(np.percentile(rms_10ms[r0:r1], 85)) < track_rms_p98 * 0.12:
                continue

            left_pad_s = 0.25 if is_region_spot else 0.85
            right_pad_s = 0.25 if is_region_spot else 0.75
            # Never look back/ahead past the midpoint of the immediately adjacent official lines
            prev_mid_floor = 0.0
            next_mid_ceil = total_dur
            if not is_region_spot and existing_lines:
                for ex_l in existing_lines:
                    if ex_l.get("_isWhisperFallback"):
                        continue
                    ex_l_st = float(ex_l.get("startTime", 0.0))
                    ex_l_et = float(ex_l.get("endTime", ex_l_st))
                    if ex_l_et <= w_st + 0.35 and ex_l_st < w_st:
                        prev_mid_floor = max(prev_mid_floor, 0.5 * (ex_l_st + ex_l_et))
                    if ex_l_st >= w_et - 0.35 and ex_l_et > w_et:
                        next_mid_ceil = min(next_mid_ceil, 0.5 * (ex_l_st + ex_l_et))
            search_st = max(prev_mid_floor, w_st - left_pad_s)
            search_et = min(next_mid_ceil, w_et + right_pad_s)

            heard_in_win = [
                w["text"]
                for w in free_words
                if w["endTime"] >= max(prev_mid_floor, w_st - (0.15 if is_region_spot else 0.55))
                and w["startTime"] <= min(next_mid_ceil, w_et + (0.15 if is_region_spot else 0.55))
            ]
            if len(heard_in_win) < (1 if is_region_spot else 2):
                continue

            # Shortlist top-14 diverse candidates via phonetic subsequence similarity + guaranteed context neighbors
            prev_hole_key = " ".join(vi_phonetic_key(w) for w in tokenize_lyric_words(str(hole.get("prevText") or "")))
            next_hole_key = " ".join(vi_phonetic_key(w) for w in tokenize_lyric_words(str(hole.get("nextText") or "")))
            prev_hole_norm = strip_vi_tones(str(hole.get("prevText") or ""))
            next_hole_norm = strip_vi_tones(str(hole.get("nextText") or ""))
            has_any_rem = any(bool(ce.get("isPrevRemainder") or ce.get("isNextRemainder")) for ce in cand_entries)
            scored_shortlist: List[Tuple[float, Dict[str, Any]]] = []
            neighbor_shortlist: List[Tuple[float, Dict[str, Any]]] = []
            for ce in cand_entries:
                if ce["idx"] in used_cand_indices:
                    continue
                ce_pkey = " ".join(vi_phonetic_key(w) for w in ce["words"])
                if (prev_hole_key and ce_pkey == prev_hole_key) or (next_hole_key and ce_pkey == next_hole_key):
                    continue
                if ce.get("isSubClause") and not (ce.get("isPrevRemainder") or ce.get("isNextRemainder")):
                    ce_norm = ce.get("normText") or strip_vi_tones(ce["text"])
                    if (
                        prev_hole_norm
                        and (
                            prev_hole_norm == ce_norm
                            or prev_hole_norm.startswith(ce_norm + " ")
                            or prev_hole_norm.endswith(" " + ce_norm)
                        )
                    ) or (
                        next_hole_norm
                        and (
                            next_hole_norm == ce_norm
                            or next_hole_norm.startswith(ce_norm + " ")
                            or next_hole_norm.endswith(" " + ce_norm)
                        )
                    ):
                        continue
                psim = score_phonetic_subsequence(ce["words"], heard_in_win)
                is_nbr = _is_neighbor(ce, neighbor_keys) or bool(ce.get("isPrevRemainder") or ce.get("isNextRemainder"))
                if is_nbr:
                    neighbor_shortlist.append((psim, ce))
                elif psim >= 0.28:
                    scored_shortlist.append((psim, ce))

            scored_shortlist.sort(key=lambda x: x[0], reverse=True)
            # Keep ALL phonetic-top neighbor candidates + their full parent lines (never slice off short anchor clauses!)
            neighbor_shortlist.sort(key=lambda x: x[0], reverse=True)

            shortlist: List[Tuple[float, Dict[str, Any]]] = []
            seen_idx = set()
            for psim, ce in neighbor_shortlist[:28]:
                shortlist.append((psim, ce))
                seen_idx.add(ce["idx"])
            # Also ensure full parent line of every shortlisted neighbor sub-clause is evaluated for promotion
            nbr_line_pairs = {(ce["songId"], int(ce["lineIdx"])) for _, ce in shortlist}
            for psim, ce in neighbor_shortlist[28:]:
                if ce["idx"] not in seen_idx and (ce["songId"], int(ce["lineIdx"])) in nbr_line_pairs:
                    shortlist.append((psim, ce))
                    seen_idx.add(ce["idx"])

            per_song_cap: Dict[Any, int] = {}
            for psim, ce in scored_shortlist:
                if ce["idx"] in seen_idx:
                    continue
                sid = ce["songId"]
                if per_song_cap.get(sid, 0) >= 6:
                    continue
                shortlist.append((psim, ce))
                seen_idx.add(ce["idx"])
                per_song_cap[sid] = per_song_cap.get(sid, 0) + 1
                if len(shortlist) >= 38:
                    break

            if not shortlist:
                continue

            f0 = max(0, min(total_frames - 1, int(max(0.0, search_st) / frame_sec)))
            f1 = max(f0 + 1, min(total_frames, int(min(total_dur, search_et) / frame_sec)))
            rel_slice = rel_full_np[f0:f1]

            evals: List[Dict[str, Any]] = []
            for psim, ce in shortlist:
                llr, st_s, et_s, _ = score_candidate_with_pronoun_tolerance(
                    rel_slice, f0, frame_sec, ce["words"], vocab, blank_id, tokenizer_fn
                )
                if llr <= -90.0:
                    continue
                # Ensure the spotted candidate's body genuinely covers the hole (not solely inside left overhang)
                if et_s < w_st + 0.40 or st_s > w_et - 0.30:
                    continue
                # Refine phonetic similarity specifically inside the spotted [st_s, et_s] span
                local_heard = [
                    w["text"]
                    for w in free_words
                    if w["endTime"] >= st_s - 0.20 and w["startTime"] <= et_s + 0.20
                ]
                local_psim = score_phonetic_subsequence(ce["words"], local_heard) if local_heard else psim
                is_rem = bool(ce.get("isPrevRemainder") or ce.get("isNextRemainder"))
                is_nbr = _is_neighbor(ce, neighbor_keys) or is_rem
                is_strict_between = (
                    (bool(strict_between_keys) and _is_neighbor(ce, strict_between_keys) and (not ce.get("isSubClause")))
                    or (is_region_spot and is_rem)
                )
                nbr_bonus = (0.55 if (is_region_spot and is_rem) else (0.30 if is_strict_between else 0.14)) if (is_nbr and llr >= -1.40) else 0.0
                sub_pen = (
                    -0.28
                    if (ce.get("isSubClause") and not is_nbr and len(ce["words"]) <= 4)
                    else (-0.22 if (is_region_spot and ce.get("isSubClause")) else 0.0)
                )
                combined = llr + 0.85 * local_psim + nbr_bonus + sub_pen
                evals.append(
                    {
                        "ce": ce,
                        "llr": llr,
                        "psim": local_psim,
                        "isNbr": is_nbr,
                        "combined": combined,
                        "startTime": st_s,
                        "endTime": et_s,
                    }
                )

            if not evals:
                continue
            evals.sort(key=lambda x: x["combined"], reverse=True)

            # Filter adjacent-duplicate sub-clauses (e.g. DJ stutter chop of nextText) BEFORE picking best
            # so they cannot hijack evals[0] and discard the true missing line in evals[1]!
            def _is_adj_dup_subclause(ev_item: Dict[str, Any]) -> bool:
                if not ev_item["ce"].get("isSubClause"):
                    return False
                c_norm = ev_item["ce"].get("normText") or strip_vi_tones(ev_item["ce"]["text"])
                for ex_l in existing_lines:
                    ex_n = strip_vi_tones(str(ex_l.get("text") or ""))
                    if (
                        ex_n == c_norm
                        or ex_n.startswith(c_norm + " ")
                        or ex_n.endswith(" " + c_norm)
                    ) and min(
                        abs(ev_item["startTime"] - float(ex_l.get("endTime", 0.0))),
                        abs(float(ex_l.get("startTime", 0.0)) - ev_item["endTime"]),
                    ) <= 0.85:
                        return True
                return False

            non_dup_evals = [ev for ev in evals if not _is_adj_dup_subclause(ev)]
            if not non_dup_evals:
                continue
            evals = non_dup_evals
            best = evals[0]

            # Contrastive margin against best candidate from a DIFFERENT song (prevents Mashup wrong-song hijack!)
            runner_other_llr = -99.0
            runner_other_comb = -99.0
            for ev in evals[1:]:
                if ev["ce"]["songId"] != best["ce"]["songId"]:
                    runner_other_llr = ev["llr"]
                    runner_other_comb = ev["combined"]
                    break

            # Extra anti-intrusion guard: if hole is sandwiched between two lines of the SAME song,
            # reject stray 1-line intrusions from a different song unless acoustically overwhelming!
            if sandwiched_song_id is not None and best["ce"]["songId"] != sandwiched_song_id:
                same_song_ev = next((ev for ev in evals if ev["ce"]["songId"] == sandwiched_song_id), None)
                if same_song_ev is not None:
                    if (best["llr"] - same_song_ev["llr"]) < 0.35 or best["psim"] < 0.52:
                        continue
                elif best["llr"] < -0.95 or best["psim"] < 0.55:
                    continue

            is_short_non_nbr = (not best["isNbr"]) and len(best["ce"]["words"]) <= 4
            is_mashup_region_non_nbr = bool(is_region_spot and is_mashup and (not best["isNbr"]))
            strong_nbr_llr = (
                best["isNbr"]
                and (not best["ce"].get("isSubClause"))
                and best["llr"] >= -0.52
            )
            ultra_strong_nbr_llr = (
                best["isNbr"]
                and (not best["ce"].get("isSubClause"))
                and best["llr"] >= -0.45
            )
            is_strict_between_full = (
                bool(strict_between_keys)
                and _is_neighbor(best["ce"], strict_between_keys)
                and (not best["ce"].get("isSubClause"))
            )
            best_is_rem = bool(best["ce"].get("isPrevRemainder") or best["ce"].get("isNextRemainder"))
            strict_region_between_ok = (
                is_region_spot
                and (not is_mashup)
                and (not best["ce"].get("isSubClause"))
                and (_is_neighbor(best["ce"], strict_between_keys) or best_is_rem)
                and best["llr"] >= (-1.15 if best_is_rem else -0.52)
                and (best["endTime"] - best["startTime"]) >= max(0.85, len(best["ce"]["words"]) * 0.14)
            )
            llr_ok = best["llr"] >= (
                -0.80
                if is_short_non_nbr
                else (-1.05 if is_mashup_region_non_nbr else (-1.25 if is_mashup else -1.65))
            )
            if is_mashup:
                psim_ok = best["psim"] >= (
                    0.50
                    if is_short_non_nbr
                    else (
                        0.48
                        if is_mashup_region_non_nbr
                        else (
                            0.16
                            if (is_strict_between_full and best["llr"] >= -0.40)
                            else (
                                0.20
                                if (ultra_strong_nbr_llr and best["llr"] >= -0.20)
                                else (
                                    0.26
                                    if ultra_strong_nbr_llr
                                    else (
                                        0.30
                                        if strong_nbr_llr
                                        else (0.36 if (best["isNbr"] and best["llr"] >= -1.05) else 0.44)
                                    )
                                )
                            )
                        )
                    )
                )
            else:
                psim_ok = strict_region_between_ok or (best["psim"] >= (
                    0.50
                    if is_short_non_nbr
                    else (
                        0.48
                        if is_mashup_region_non_nbr
                        else (
                            0.12
                            if ultra_strong_nbr_llr
                            else (
                                0.16
                                if strong_nbr_llr
                                else (0.30 if (best["isNbr"] and best["llr"] >= -1.10) else 0.36)
                            )
                        )
                    )
                ))
            margin_ok = (
                (not is_mashup)
                or (runner_other_llr <= -90.0)
                or ((best["llr"] - runner_other_llr) >= 0.16)
                or (best["psim"] >= 0.60)
                or (best["isNbr"] and best["llr"] >= -1.05 and (best["llr"] - runner_other_llr) >= 0.06)
                or (best["isNbr"] and best["llr"] >= -0.60 and (best["combined"] - runner_other_comb) >= 0.14)
            )
            if not (llr_ok and psim_ok and margin_ok):
                continue

            # Once the song & line are acoustically verified above, if a shorter sub-clause won on average LLR,
            # promote cleanly to its complete parent line (same songId + lineIdx) when the full line also matches well!
            # NEVER promote a prev/next remainder clause back to its full parent because the other half is already on the timeline!
            same_parent_longer = [] if best_is_rem else [
                ev
                for ev in evals
                if ev["ce"]["songId"] == best["ce"]["songId"]
                and ev["ce"]["lineIdx"] == best["ce"]["lineIdx"]
                and len(ev["ce"]["words"]) > len(best["ce"]["words"])
                and ev["llr"] >= -0.85
                and ev["psim"] >= 0.18
                and not (
                    (prev_hole_key and len(prev_hole_key.split()) >= 3 and prev_hole_key in " ".join(vi_phonetic_key(w) for w in ev["ce"]["words"]))
                    or (next_hole_key and len(next_hole_key.split()) >= 3 and next_hole_key in " ".join(vi_phonetic_key(w) for w in ev["ce"]["words"]))
                )
            ]
            if same_parent_longer:
                same_parent_longer.sort(key=lambda x: (len(x["ce"]["words"]), x["combined"]), reverse=True)
                best = same_parent_longer[0]
            elif best["ce"].get("isSubClause") and (not best_is_rem):
                # If a sub-clause won because the previous line's reverb tail clipped the parent's
                # first 1-3 words right before w_st, re-evaluate the full parent on an expanded margin!
                exp_f0 = max(0, min(total_frames - 1, int(max(0.0, w_st - 0.95) / frame_sec)))
                exp_f1 = max(exp_f0 + 1, min(total_frames, int(min(total_dur, w_et + 0.45) / frame_sec)))
                exp_slice = rel_full_np[exp_f0:exp_f1]
                exp_parents: List[Dict[str, Any]] = []
                for p_ce in cand_entries:
                    if (
                        p_ce["songId"] != best["ce"]["songId"]
                        or p_ce["lineIdx"] != best["ce"]["lineIdx"]
                        or len(p_ce["words"]) <= len(best["ce"]["words"])
                        or p_ce["idx"] in used_cand_indices
                    ):
                        continue
                    p_pkey = " ".join(vi_phonetic_key(w) for w in p_ce["words"])
                    if (prev_hole_key and len(prev_hole_key.split()) >= 3 and prev_hole_key in p_pkey) or (
                        next_hole_key and len(next_hole_key.split()) >= 3 and next_hole_key in p_pkey
                    ):
                        continue
                    p_llr, p_st, p_et, _ = score_candidate_with_pronoun_tolerance(
                        exp_slice, exp_f0, frame_sec, p_ce["words"], vocab, blank_id, tokenizer_fn
                    )
                    if p_llr < -0.80:
                        continue
                    p_heard = [
                        w["text"]
                        for w in free_words
                        if w["endTime"] >= p_st - 0.20 and w["startTime"] <= p_et + 0.20
                    ]
                    p_psim = score_phonetic_subsequence(p_ce["words"], p_heard) if p_heard else 0.0
                    if p_psim >= 0.30 and (p_et - p_st) >= len(p_ce["words"]) * 0.14:
                        exp_parents.append(
                            {
                                "ce": p_ce,
                                "llr": p_llr,
                                "psim": p_psim,
                                "isNbr": best["isNbr"],
                                "combined": p_llr + 0.85 * p_psim,
                                "startTime": p_st,
                                "endTime": p_et,
                            }
                        )
                if exp_parents:
                    exp_parents.sort(key=lambda x: (len(x["ce"]["words"]), x["combined"]), reverse=True)
                    best = exp_parents[0]

            # If a non-neighbor short sub-clause still edged out a strong exact full neighbor line inside the
            # same hole, always prefer the verified full neighbor line!
            if best["ce"].get("isSubClause") and not best["isNbr"]:
                full_nbrs = [
                    ev
                    for ev in evals
                    if ev["isNbr"]
                    and not ev["ce"].get("isSubClause")
                    and ev["llr"] >= -1.10
                    and ev["psim"] >= 0.34
                ]
                if full_nbrs:
                    full_nbrs.sort(key=lambda x: x["combined"], reverse=True)
                    best = full_nbrs[0]

            # Guard against short/weak unpromoted sub-clause hallucinations onto ad-libs/chops
            # (e.g. 3-word 0.78s "Nhớ ánh mắt," onto an ad-lib while its 12-word full parent fails!),
            # while still allowing genuine 5+ word, >= 1.10s high-confidence sung clauses ("Khi mà ta lìa xa")!
            sp_dur = best["endTime"] - best["startTime"]
            if best["ce"].get("isSubClause"):
                if (
                    len(best["ce"]["words"]) <= 4
                    and (best["llr"] < -0.35 or best["psim"] < 0.65 or sp_dur < 1.05)
                ) or (
                    (not best["isNbr"]) and (sp_dur < 1.10 or best["llr"] < -0.55 or best["psim"] < 0.45)
                ):
                    continue
                cand_norm_txt = strip_vi_tones(best["ce"]["text"])
                is_adj_dup = False
                for ex in existing_lines:
                    ex_norm_txt = strip_vi_tones(str(ex.get("text") or ""))
                    if (
                        ex_norm_txt == cand_norm_txt
                        or ex_norm_txt.startswith(cand_norm_txt + " ")
                        or ex_norm_txt.endswith(" " + cand_norm_txt)
                    ) and min(
                        abs(best["startTime"] - float(ex.get("endTime", 0.0))),
                        abs(float(ex.get("startTime", 0.0)) - best["endTime"]),
                    ) <= 0.85:
                        is_adj_dup = True
                        break
                if is_adj_dup:
                    continue
            if (not best["isNbr"]) and sp_dur < 0.85:
                continue

            # Fine-align exact word spans with CTC Viterbi inside the spotted span
            sp_st = max(0.0, min(w_st - 0.15, best["startTime"] - 0.20))
            sp_et = min(total_dur, max(w_et + 0.15, best["endTime"] + 0.25))
            af0 = max(0, min(total_frames - 1, int(sp_st / frame_sec)))
            af1 = max(af0 + 1, min(total_frames, int(sp_et / frame_sec)))
            detailed = align_word_block_detailed(
                full_emission[af0:af1],
                af0 * frame_sec,
                frame_sec,
                best["ce"]["words"],
                vocab,
                device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
            )
            if detailed is not None and len(detailed[0]) == len(best["ce"]["words"]):
                spans = detailed[0]
                w_scores = detailed[1]
                fb_flag = False
            else:
                step = max(0.08, (best["endTime"] - best["startTime"]) / max(1, len(best["ce"]["words"])))
                spans = [
                    (best["startTime"] + k * step, best["startTime"] + (k + 1) * step)
                    for k in range(len(best["ce"]["words"]))
                ]
                w_scores = None
                fb_flag = True

            sp_right_lim = min(total_dur, max(w_et + 0.05, float(best["endTime"]) + 0.12), search_et + 0.05)
            is_tight_hole_end = (
                (w_et - float(best["endTime"])) >= 1.15
                or (next_mid_ceil < total_dur and (next_mid_ceil - float(best["endTime"])) <= 2.5)
            )
            sylls = snap_and_regularize_line_syllables(
                words=best["ce"]["words"],
                spans=spans,
                right_limit=sp_right_lim,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                is_tight_next=is_tight_hole_end,
                word_scores=w_scores,
                is_fallback=fb_flag,
                engine_tag="wav2vec2_vi" if blank_id != 0 else "mms_fa",
                is_recovered=True,
            )
            if not sylls:
                continue

            line_st = float(sylls[0]["startTime"])
            line_et = float(sylls[-1]["endTime"])
            spotted_lines.append(
                {
                    "lineIndex": len(spotted_lines) + 1,
                    "role": default_role,
                    "text": best["ce"]["text"],
                    "startTime": round(line_st, 3),
                    "endTime": round(line_et, 3),
                    "syllables": sylls,
                    "songId": best["ce"]["songId"],
                    "acousticLlr": round(best["llr"], 3),
                    "phoneticSim": round(best["psim"], 3),
                }
            )
            used_cand_indices.add(best["ce"]["idx"])
            spots_found += 1

            # Queue remaining left/right uncovered parts of the hole for multi-line spotting
            rem_min_span = 0.85 if hole.get("_fromDebloat") else 1.15
            if (line_st - w_st) >= rem_min_span:
                sub_windows.append((w_st, line_st - 0.05))
            if (w_et - line_et) >= rem_min_span:
                sub_windows.append((line_et + 0.05, w_et))

    spotted_lines.sort(key=lambda x: x["startTime"])
    for i, ln in enumerate(spotted_lines):
        ln["lineIndex"] = i + 1

    # Universal Acoustic Line Audit, Ghost-Line Purge & Mashup/Neighbor Repair:
    # 1. Purge dead-silence ghosts (rms85 < 12% track p95) and isolated English DJ-drop / gibberish
    #    Whisper-fallback ghosts (zero Vietnamese phoneme match in custom-paste tracks!).
    # 2. Repair misaligned boundary lines (both cross-song Mashup switches and same-song skipped lines)
    #    whenever the current line has poor 20ms Wav2Vec2-VN match while the true adjacent official line
    #    wins decisively on BOTH acoustic LLR and phonetic similarity!
    ghost_delete_indices: List[int] = sorted(pre_purged_ghosts)

    # Pre-Pass 2A: Offline Whisper-Fallback Acoustic Snap Pass
    # When offline Whisper (Medium/Small/Large-v3/PhoWhisper) mishears a real sung lyric phrase as
    # phonetically close gibberish (e.g. "Ốm hành kỷ niệm đã khủng đắng" vs "Ôm hoài những kỷ niệm đã cũ",
    # "Mơ tiếng thư xa" vs "Mang tiếng thở dài", "Xóa hết chữ vẫn chữ thương" vs "Xoá hết chữ vấn chữ vương",
    # or split pairs like "Những gầm chắc" + "Chớ thở cha mẹ" vs "Nhưng gặp trắc trở thờ ơ cha mẹ"),
    # Pass 2 previously skipped them whenever cur_psim >= 0.28! Here we explicitly duel every
    # unverified _isWhisperFallback line (and tight adjacent fallback pairs) against the official
    # reference catalog (including d=0 split-line halves) on 20ms Wav2Vec2-VN acoustic posteriors.
    if (not is_cloud_asr) and len(existing_lines) >= 2 and cand_entries:
        def _covered_by_spotted(st_v: float, et_v: float) -> bool:
            dur_v = max(0.2, et_v - st_v)
            for sp in spotted_lines:
                ov = min(et_v, float(sp["endTime"])) - max(st_v, float(sp["startTime"]))
                if ov > 0 and (ov / dur_v) >= 0.30:
                    return True
            return False

        def _try_snap_fallback_indices(indices: List[int]) -> bool:
            i0, i1 = indices[0], indices[-1]
            fb_st = float(existing_lines[i0].get("startTime", 0.0))
            fb_et = float(existing_lines[i1].get("endTime", fb_st))
            if (fb_et - fb_st) < 0.35 or _covered_by_spotted(fb_st, fb_et):
                return False
            fb_toks: List[str] = []
            for k in indices:
                fb_toks.extend(tokenize_lyric_words(str(existing_lines[k].get("text") or "")))
            if len(fb_toks) < 2 or (len(indices) >= 2 and len(fb_toks) > 15):
                return False

            prev_bound = (
                float(existing_lines[i0 - 1].get("endTime", 0.0)) + 0.04
                if i0 > 0
                else max(0.0, fb_st - 0.65)
            )
            next_bound = (
                float(existing_lines[i1 + 1].get("startTime", total_dur)) - 0.04
                if i1 + 1 < len(existing_lines)
                else min(total_dur, fb_et + 0.85)
            )
            # Also respect boundaries & neighbor anchors of lines freshly recovered by CTC Phrase-Spotter
            spotted_prev_ce = None
            spotted_next_ce = None
            for sp in spotted_lines:
                sp_st_v = float(sp.get("startTime", 0.0))
                sp_et_v = float(sp.get("endTime", 0.0))
                if sp_et_v <= fb_st + 0.25 and sp_et_v + 0.04 > prev_bound:
                    prev_bound = sp_et_v + 0.04
                    if (fb_st - sp_et_v) <= 1.65:
                        spotted_prev_ce = exact_cand_by_norm.get(strip_vi_tones(str(sp.get("text") or "")))
                if sp_st_v >= fb_et - 0.25 and sp_st_v - 0.04 < next_bound:
                    next_bound = sp_st_v - 0.04
                    if (sp_st_v - fb_et) <= 1.65:
                        spotted_next_ce = exact_cand_by_norm.get(strip_vi_tones(str(sp.get("text") or "")))
            win_lo = max(0.0, max(prev_bound, fb_st - 1.15))
            win_hi = min(total_dur, min(next_bound, fb_et + 1.65))
            if (win_hi - win_lo) < 0.45:
                return False

            r0 = max(0, min(len(rms_10ms) - 1, int(win_lo / rms_hop_sec)))
            r1 = max(r0 + 1, min(len(rms_10ms), int(win_hi / rms_hop_sec)))
            seg_r = rms_10ms[r0:r1]
            rms85_ratio = (float(np.percentile(seg_r, 85)) / track_rms_p95) if track_rms_p95 > 1e-6 else 1.0
            if track_rms_p95 > 1e-6 and rms85_ratio < 0.12:
                return False

            prev_txt = str(existing_lines[i0 - 1].get("text") or "") if i0 > 0 else ""
            next_txt = str(existing_lines[i1 + 1].get("text") or "") if i1 + 1 < len(existing_lines) else ""
            prev_pkey = " ".join(vi_phonetic_key(w) for w in tokenize_lyric_words(prev_txt))
            next_pkey = " ".join(vi_phonetic_key(w) for w in tokenize_lyric_words(next_txt))
            prev_pwords = prev_pkey.split()
            next_pwords = next_pkey.split()

            prev_map = line_song_map[i0 - 1] if i0 > 0 else None
            next_map = line_song_map[i1 + 1] if i1 + 1 < len(existing_lines) else None
            nbr_keys = set()
            if prev_map is not None:
                for li in prev_map[1]:
                    for d in (0, 1, 2):
                        nbr_keys.add((prev_map[0], li + d))
            if spotted_prev_ce is not None:
                for li in spotted_prev_ce["allLineIndices"]:
                    for d in (0, 1, 2):
                        nbr_keys.add((spotted_prev_ce["songId"], li + d))
            if next_map is not None:
                for li in next_map[1]:
                    for d in (0, 1, 2):
                        if li - d >= 0:
                            nbr_keys.add((next_map[0], li - d))
            if spotted_next_ce is not None:
                for li in spotted_next_ce["allLineIndices"]:
                    for d in (0, 1, 2):
                        if li - d >= 0:
                            nbr_keys.add((spotted_next_ce["songId"], li - d))

            win_heard = [
                w["text"]
                for w in free_words
                if w["endTime"] >= win_lo - 0.15 and w["startTime"] <= win_hi + 0.15
            ]

            nbr_short: List[Tuple[float, float, Dict[str, Any]]] = []
            gen_short: List[Tuple[float, float, Dict[str, Any]]] = []
            for ce in cand_entries:
                ce_pkey = " ".join(vi_phonetic_key(w) for w in ce["words"])
                if (prev_pkey and ce_pkey == prev_pkey) or (next_pkey and ce_pkey == next_pkey):
                    continue
                # Avoid duplicating the already-aligned half of a split parent line
                if (
                    len(prev_pwords) >= 3
                    and len(ce["words"]) > len(prev_pwords) + 1
                    and prev_pkey in ce_pkey
                ) or (
                    len(next_pwords) >= 3
                    and len(ce["words"]) > len(next_pwords) + 1
                    and next_pkey in ce_pkey
                ):
                    continue
                psim_w = max(
                    score_phonetic_subsequence(ce["words"], fb_toks),
                    score_phonetic_subsequence(fb_toks, ce["words"]),
                )
                psim_c = score_phonetic_subsequence(ce["words"], win_heard) if len(win_heard) >= 2 else 0.0
                best_pre = max(psim_w, psim_c)
                is_nbr = _is_neighbor(ce, nbr_keys)
                if is_nbr:
                    nbr_short.append((best_pre, psim_w, ce))
                elif best_pre >= 0.36:
                    gen_short.append((best_pre, psim_w, ce))

            nbr_short.sort(key=lambda x: x[0], reverse=True)
            gen_short.sort(key=lambda x: x[0], reverse=True)
            snap_shortlist: List[Tuple[bool, float, Dict[str, Any]]] = []
            seen_ce = set()
            for _, pw, ce in nbr_short[:20]:
                snap_shortlist.append((True, pw, ce))
                seen_ce.add(ce["idx"])
            for _, pw, ce in gen_short[:18]:
                if ce["idx"] not in seen_ce:
                    snap_shortlist.append((False, pw, ce))
                    seen_ce.add(ce["idx"])
            if not snap_shortlist:
                return False

            bf0 = max(0, min(total_frames - 1, int(win_lo / frame_sec)))
            bf1 = max(bf0 + 1, min(total_frames, int(win_hi / frame_sec)))
            if bf1 <= bf0 + 10:
                return False
            rel_b = rel_full_np[bf0:bf1]

            cur_llr, _, _, _ = score_candidate_with_pronoun_tolerance(
                rel_b, bf0, frame_sec, fb_toks, vocab, blank_id, tokenizer_fn
            )
            ex0_et = float(existing_lines[i0].get("endTime", fb_et))
            ex1_st = float(existing_lines[i1].get("startTime", fb_st))
            ex0_mid = 0.5 * (fb_st + ex0_et)
            ex1_mid = 0.5 * (ex1_st + fb_et)

            best_snap: Optional[Dict[str, Any]] = None
            for is_nbr, psim_w, ce in snap_shortlist:
                wc = len(ce["words"])
                if len(indices) >= 2 and wc < max(5, int(len(fb_toks) * 0.70)):
                    continue
                if len(indices) == 1 and ce.get("isSubClause") and len(fb_toks) >= 6 and wc <= len(fb_toks) - 2:
                    parent_ce = full_parent_by_key.get((ce["songId"], ce["lineIdx"]))
                    if parent_ce is not None and len(parent_ce["words"]) > wc:
                        p_sim = max(
                            score_phonetic_subsequence(parent_ce["words"], fb_toks),
                            score_phonetic_subsequence(fb_toks, parent_ce["words"]),
                        )
                        if p_sim >= 0.65:
                            continue
                c_llr, c_st, c_et, _ = score_candidate_with_pronoun_tolerance(
                    rel_b, bf0, frame_sec, ce["words"], vocab, blank_id, tokenizer_fn
                )
                if c_llr <= -90.0:
                    continue
                c_dur = c_et - c_st
                if c_dur < max(0.42, wc * 0.105):
                    continue
                if len(indices) >= 2 and not (
                    c_st <= ex0_mid + 0.15
                    and c_et >= ex1_mid - 0.15
                    and c_dur >= (fb_et - fb_st) * 0.58
                ):
                    continue
                c_heard = [
                    w["text"]
                    for w in free_words
                    if w["endTime"] >= c_st - 0.20 and w["startTime"] <= c_et + 0.20
                ]
                c_psim = score_phonetic_subsequence(ce["words"], c_heard) if c_heard else 0.0

                if is_nbr:
                    accepted = (
                        (
                            c_llr >= -1.25
                            and c_llr >= cur_llr - 0.22
                            and (
                                c_psim >= 0.30
                                or psim_w >= 0.44
                                or (c_llr >= -0.75 and max(c_psim, psim_w) >= 0.28)
                            )
                        )
                        or (
                            # Direct sequential neighbor (d = ±1) on heavily distorted EDM choruses where
                            # Whisper Medium mangled words: accept only when Wav2Vec2-VN clearly prefers it!
                            c_llr >= -1.55
                            and c_llr >= cur_llr + 0.18
                            and max(c_psim, psim_w) >= 0.26
                        )
                    )
                else:
                    # Non-neighbor snap (jumping to an arbitrary song/line) requires STRICT dual agreement
                    # between Whisper phonetics (psim_w) AND Wav2Vec2-VN acoustics (c_psim + c_llr) so it
                    # NEVER snaps onto a wrong unrelated line!
                    accepted = (
                        wc >= 4
                        and c_llr >= -1.20
                        and c_llr >= cur_llr - 0.12
                        and psim_w >= 0.42
                        and c_psim >= 0.30
                        and max(c_psim, psim_w) >= 0.52
                    )
                if not accepted:
                    continue

                score_val = (
                    c_llr
                    + 0.80 * c_psim
                    + 0.55 * psim_w
                    + (0.28 if is_nbr else 0.0)
                    + (0.10 if not ce.get("isSubClause") else 0.0)
                )
                if best_snap is None or score_val > best_snap["score"]:
                    best_snap = {
                        "ce": ce,
                        "llr": c_llr,
                        "psim": c_psim,
                        "startTime": c_st,
                        "endTime": c_et,
                        "score": score_val,
                    }

            if best_snap is None:
                return False

            af0 = max(0, min(total_frames - 1, int(max(win_lo, best_snap["startTime"] - 0.15) / frame_sec)))
            af1 = max(af0 + 1, min(total_frames, int(min(win_hi, best_snap["endTime"] + 0.20) / frame_sec)))
            detailed = align_word_block_detailed(
                full_emission[af0:af1],
                af0 * frame_sec,
                frame_sec,
                best_snap["ce"]["words"],
                vocab,
                device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
            )
            if detailed is not None and len(detailed[0]) == len(best_snap["ce"]["words"]):
                spans = detailed[0]
                w_scores = detailed[1]
                fb_flag = False
            else:
                step = max(0.08, (best_snap["endTime"] - best_snap["startTime"]) / max(1, len(best_snap["ce"]["words"])))
                spans = [
                    (best_snap["startTime"] + k * step, best_snap["startTime"] + (k + 1) * step)
                    for k in range(len(best_snap["ce"]["words"]))
                ]
                w_scores = None
                fb_flag = True

            sylls = snap_and_regularize_line_syllables(
                words=best_snap["ce"]["words"],
                spans=spans,
                right_limit=win_hi,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                is_tight_next=True,
                word_scores=w_scores,
                is_fallback=fb_flag,
                engine_tag="wav2vec2_vi" if blank_id != 0 else "mms_fa",
                is_recovered=True,
            )
            if not sylls:
                return False

            boundary_repairs.append(
                {
                    "replaceIndex": i0,
                    "oldText": " ".join(str(existing_lines[k].get("text") or "") for k in indices),
                    "line": {
                        "lineIndex": i0 + 1,
                        "role": str(existing_lines[i0].get("role") or default_role),
                        "text": best_snap["ce"]["text"],
                        "startTime": round(float(sylls[0]["startTime"]), 3),
                        "endTime": round(float(sylls[-1]["endTime"]), 3),
                        "syllables": sylls,
                        "songId": best_snap["ce"]["songId"],
                        "acousticLlr": round(best_snap["llr"], 3),
                        "phoneticSim": round(best_snap["psim"], 3),
                    },
                }
            )
            for k in indices:
                repaired_idx_set.add(k)
            for extra_k in indices[1:]:
                if extra_k not in ghost_delete_indices:
                    ghost_delete_indices.append(extra_k)
            # Refresh song anchor on all indices of this snapped span so BOTH forward and backward passes chain!
            for k in indices:
                line_song_map[k] = (best_snap["ce"]["songId"], best_snap["ce"]["allLineIndices"])
            return True

        # Run up to 3 alternating forward + backward chaining passes so if ANY anchor line in a
        # multi-line fallback stanza snaps (e.g. the last line #72), neighbors #71 -> #70 -> #69 cascade cleanly!
        for chain_round in range(3):
            snapped_any = False
            if chain_round % 2 == 0:
                fi = 0
                while fi < len(existing_lines):
                    if (
                        fi in repaired_idx_set
                        or fi in pre_purged_ghosts
                        or not bool(existing_lines[fi].get("_isWhisperFallback"))
                    ):
                        fi += 1
                        continue
                    snapped_pair = False
                    if (
                        fi + 1 < len(existing_lines)
                        and (fi + 1) not in repaired_idx_set
                        and (fi + 1) not in pre_purged_ghosts
                        and bool(existing_lines[fi + 1].get("_isWhisperFallback"))
                    ):
                        pair_gap = float(existing_lines[fi + 1].get("startTime", 0.0)) - float(existing_lines[fi].get("endTime", 0.0))
                        if pair_gap <= 0.85:
                            snapped_pair = _try_snap_fallback_indices([fi, fi + 1])
                    if snapped_pair:
                        snapped_any = True
                        fi += 2
                        continue
                    if _try_snap_fallback_indices([fi]):
                        snapped_any = True
                    fi += 1
            else:
                fi = len(existing_lines) - 1
                while fi >= 0:
                    if (
                        fi in repaired_idx_set
                        or fi in pre_purged_ghosts
                        or not bool(existing_lines[fi].get("_isWhisperFallback"))
                    ):
                        fi -= 1
                        continue
                    if _try_snap_fallback_indices([fi]):
                        snapped_any = True
                    fi -= 1
            if not snapped_any:
                break
        ghost_delete_indices = sorted(set(ghost_delete_indices))

    if len(existing_lines) >= 3 and cand_entries:
        for i, ex in enumerate(existing_lines):
            if i in repaired_idx_set or i in pre_purged_ghosts:
                continue
            ex_st = float(ex.get("startTime", 0.0))
            ex_et = float(ex.get("endTime", ex_st))
            ex_toks = tokenize_lyric_words(str(ex.get("text") or ""))
            if (ex_et - ex_st) < 0.35 or len(ex_toks) < 2:
                continue

            # Check vocal RMS inside [ex_st, ex_et]
            r0 = max(0, min(len(rms_10ms) - 1, int(ex_st / rms_hop_sec)))
            r1 = max(r0 + 1, min(len(rms_10ms), int(ex_et / rms_hop_sec)))
            seg_r = rms_10ms[r0:r1]
            rms85_ratio = (float(np.percentile(seg_r, 85)) / track_rms_p95) if track_rms_p95 > 1e-6 else 1.0
            active_frac = float(np.mean(seg_r >= track_rms_p95 * 0.14)) if track_rms_p95 > 1e-6 else 1.0

            # 1. Dead-silence ghost purge (e.g. lines pushed into pure instrumental outro / EDM break!)
            if track_rms_p95 > 1e-6 and rms85_ratio < 0.12 and active_frac < 0.18:
                ghost_delete_indices.append(i)
                continue

            prev_gap = ex_st - float(existing_lines[i - 1].get("endTime", 0.0)) if i > 0 else 99.0
            next_gap = (
                float(existing_lines[i + 1].get("startTime", total_dur)) - ex_et
                if i + 1 < len(existing_lines)
                else 99.0
            )
            cur_heard = [
                w["text"]
                for w in free_words
                if w["endTime"] >= ex_st - 0.15 and w["startTime"] <= ex_et + 0.15
            ]
            cur_psim = score_phonetic_subsequence(ex_toks, cur_heard) if len(cur_heard) >= 2 else 0.0
            is_fallback = bool(ex.get("_isWhisperFallback"))
            cur_map = line_song_map[i]

            # 2. Custom-paste unverified Whisper-fallback gibberish purge on EDM DJ drops / English samples
            #    (e.g. "Đau sợ em À chú mẹ nè", "Thật tôi chạy xuống rồi" sitting on English DJ samples!)
            #    NEVER purge a fallback line whose own lyrics clearly match Wav2Vec2-VN heard phonemes
            #    (genuine extra song inside a Mashup that wasn't included in pasted lyrics!).
            if is_custom_pool and is_fallback and cur_map is None:
                cur_is_cloud = is_cloud_asr or bool(ex.get("_fromCloudAsr"))
                self_match_floor = 0.28 if cur_is_cloud else 0.34
                has_gibberish_non_vi = any(
                    re.search(r"[fjzw]|(?:ea|ee|oo|ou|sh|ck|wh)|[a-z][bdflrsxz]$", t.lower())
                    for t in ex_toks
                    if len(t) >= 4
                )
                # Measure gap to nearest VERIFIED official lines (ignoring neighboring DJ-drop fallbacks!)
                prev_off_et = 0.0
                for pi in range(i - 1, -1, -1):
                    if pi not in pre_purged_ghosts and (not bool(existing_lines[pi].get("_isWhisperFallback")) or pi in repaired_idx_set):
                        prev_off_et = float(existing_lines[pi].get("endTime", 0.0))
                        break
                next_off_st = total_dur
                for ni in range(i + 1, len(existing_lines)):
                    if ni not in pre_purged_ghosts and (not bool(existing_lines[ni].get("_isWhisperFallback")) or ni in repaired_idx_set):
                        next_off_st = float(existing_lines[ni].get("startTime", total_dur))
                        break
                prev_off_gap = ex_st - prev_off_et if i > 0 else 99.0
                next_off_gap = next_off_st - ex_et if i + 1 < len(existing_lines) else 99.0
                is_deep_edm_drop_island = (
                    (not cur_is_cloud)
                    and prev_off_gap >= 5.0
                    and next_off_gap >= 5.0
                    and len(ex_toks) <= 8
                    and (cur_psim < 0.45 or has_gibberish_non_vi)
                )
                if cur_psim >= self_match_floor and not _has_whisper_hyphen_stutter(str(ex.get("text") or "")) and not is_deep_edm_drop_island:
                    pass
                else:
                    best_any_psim = 0.0
                    if len(cur_heard) >= 2:
                        for ce in cand_entries:
                            ps = score_phonetic_subsequence(ce["words"], cur_heard)
                            if ps > best_any_psim:
                                best_any_psim = ps
                    psim_cap = 0.40 if (is_deep_edm_drop_island and has_gibberish_non_vi) else 0.30
                    if best_any_psim < psim_cap and (prev_gap >= 1.2 or next_gap >= 1.2 or is_deep_edm_drop_island):
                        ghost_delete_indices.append(i)
                        continue

            # 3. Isolated zero-match foreign-speech / DJ-drop ghost purge (even if matched to a candidate)
            #    Never purge an already-verified official English/mixed lyric line using Vietnamese-only Wav2Vec2-VN!
            ex_has_non_vi_letters = any(
                re.search(r"[fjzw]|(?:ee|oo|ou|sh|ck|wh|th(?![aàáảãạăằắẳẵặâầấẩẫậeèéẻẽẹêềếểễệiìíỉĩịoòóỏõọôồốổỗộơờớởỡợuùúủũụưừứửữựyỳýỷỹỵ]))", t.lower())
                or t.lower() in ("you", "yu", "baby", "lady", "yuh", "yah", "my", "dream", "wanna", "just", "with", "bout", "call", "sorry", "lonely")
                for t in ex_toks
            )
            if (
                prev_gap >= 2.2
                and next_gap >= 2.2
                and cur_psim < 0.12
                and not (not is_fallback and cur_map is not None and ex_has_non_vi_letters)
            ):
                gf0 = max(0, min(total_frames - 1, int(max(0.0, ex_st - 0.15) / frame_sec)))
                gf1 = max(gf0 + 1, min(total_frames, int(min(total_dur, ex_et + 0.15) / frame_sec)))
                if gf1 > gf0 + 6:
                    g_llr, _, _, _ = score_candidate_with_pronoun_tolerance(
                        rel_full_np[gf0:gf1], gf0, frame_sec, ex_toks, vocab, blank_id, tokenizer_fn
                    )
                    best_any_psim = (
                        max((score_phonetic_subsequence(ce["words"], cur_heard) for ce in cand_entries), default=0.0)
                        if len(cur_heard) >= 2
                        else 0.0
                    )
                    if g_llr < -0.45 and best_any_psim < 0.30:
                        ghost_delete_indices.append(i)
                        continue

            # If the existing line already clearly matches the audio, keep it untouched!
            if cur_psim >= 0.28 or len(cur_heard) < 2:
                continue

            cur_sid = cur_map[0] if cur_map is not None else None
            cur_key_set = {(cur_map[0], li) for li in cur_map[1]} if cur_map is not None else set()
            prev_map = line_song_map[i - 1] if i > 0 else None
            next_map = line_song_map[i + 1] if i + 1 < len(existing_lines) else None

            adj_targets: List[Tuple[Any, int]] = []
            # Cross-song Mashup switch neighbors
            if next_map is not None and next_map[0] != cur_sid:
                for li in next_map[1]:
                    for d in (1, 2):
                        if li - d >= 0:
                            adj_targets.append((next_map[0], li - d))
            if prev_map is not None and prev_map[0] != cur_sid:
                for li in prev_map[1]:
                    for d in (1, 2):
                        adj_targets.append((prev_map[0], li + d))
            # Same-song sequential neighbors when current line has very poor phonetic match (< 0.20)
            # (catches skipped lines like "Là ngày đôi ta chẳng ai mang tiếng thở dài" replaced by the next line!)
            # Guard: never overwrite an already-verified official English/mixed rap line (e.g. "AMEE, AMEE, baby (yuh)")
            # using Vietnamese-only Wav2Vec2-VN cur_psim, and never duplicate an adjacent line!
            adj_existing_norms = set()
            if i > 0:
                adj_existing_norms.add(" ".join(tokenize_lyric_words(str(existing_lines[i - 1].get("text") or ""))).lower())
            if i + 1 < len(existing_lines):
                adj_existing_norms.add(" ".join(tokenize_lyric_words(str(existing_lines[i + 1].get("text") or ""))).lower())

            if cur_psim < 0.20 and not (not is_fallback and cur_map is not None and ex_has_non_vi_letters):
                if prev_map is not None:
                    for li in prev_map[1]:
                        for d in (1, 2):
                            cand_k = (prev_map[0], li + d)
                            if cand_k not in cur_key_set:
                                adj_targets.append(cand_k)
                if next_map is not None:
                    for li in next_map[1]:
                        for d in (1, 2):
                            if li - d >= 0:
                                cand_k = (next_map[0], li - d)
                                if cand_k not in cur_key_set:
                                    adj_targets.append(cand_k)
            if not adj_targets:
                continue

            # Determine acoustically exact [win_lo, win_hi] using 20ms phoneme posteriors of the adjacent
            # lines themselves (NOT pre-CTC uniform Whisper syllable durations which hide reverb tails and
            # early-latched silent lead-ins!), and naturally utilize open empty gaps on either side!
            win_lo = max(0.0, ex_st - 0.35)
            if i > 0:
                p_ex = existing_lines[i - 1]
                p_st = float(p_ex.get("startTime", 0.0))
                p_et = float(p_ex.get("endTime", p_st))
                p_toks = tokenize_lyric_words(str(p_ex.get("text") or ""))
                # 0. Open empty gap before ex_st (e.g. wrong short line started 1s late after previous line!)
                if p_et < ex_st - 0.40:
                    win_lo = min(win_lo, max(p_et + 0.05, ex_st - 1.85))
                # 1. Acoustic tail measurement of immediately preceding line:
                #    Measure where all words EXCEPT the last word (p_toks[:-1]) actually finish acoustically.
                #    If the final word alone spans >= 1.05s of tail/reverb (e.g. "trong gương..." dragged 2.3s
                #    into the next song's opening words!), allow reclaiming the tail cleanly after p_body_et + 0.35s.
                if len(p_toks) >= 3 and (p_et - p_st) >= 0.60:
                    p_f0 = max(0, min(total_frames - 1, int(max(0.0, p_st - 0.20) / frame_sec)))
                    p_f1 = max(p_f0 + 1, min(total_frames, int(min(total_dur, p_et + 0.20) / frame_sec)))
                    if p_f1 > p_f0 + 6:
                        p_body = p_toks[:-1]
                        if len(p_body) > 6:
                            p_body = p_body[-6:]
                        p_llr, _p_s, p_body_et, _ = score_candidate_with_pronoun_tolerance(
                            rel_full_np[p_f0:p_f1], p_f0, frame_sec, p_body, vocab, blank_id, tokenizer_fn
                        )
                        if p_llr >= -1.80 and p_body_et > p_st + 0.20 and (p_et - p_body_et) >= 1.05:
                            win_lo = min(win_lo, max(p_st + 0.45, p_body_et + 0.35))
                # 2. Fallback heuristics if pre-existing syllable tail or overall line duration was visibly stretched
                p_sylls = p_ex.get("syllables") or []
                if p_sylls and len(p_sylls) >= 2:
                    last_dur = float(p_sylls[-1].get("endTime", p_et)) - float(p_sylls[-1].get("startTime", p_et))
                    prev_word_end = float(p_sylls[-2].get("endTime", p_st))
                    if last_dur >= 0.90 or (p_et - prev_word_end) >= 1.35:
                        win_lo = min(win_lo, max(p_st + 0.5, prev_word_end + 0.25))
                if (p_et - p_st) >= max(2.8, len(p_toks) * 0.42):
                    win_lo = min(win_lo, max(p_st + 1.2, ex_st - 1.8))
                win_lo = max(win_lo, max(0.0, ex_st - 2.6))

            win_hi = min(total_dur, ex_et + 2.20)
            if i + 1 < len(existing_lines):
                n_ex = existing_lines[i + 1]
                n_st = float(n_ex.get("startTime", win_hi))
                n_et = float(n_ex.get("endTime", max(n_st, win_hi)))
                n_toks = tokenize_lyric_words(str(n_ex.get("text") or ""))
                n_cap = n_st + 0.25
                # 1. Acoustic onset measurement of immediately following line's head words
                if len(n_toks) >= 2 and (n_et - n_st) >= 0.40:
                    n_f0 = max(0, min(total_frames - 1, int(max(ex_st, n_st - 0.20) / frame_sec)))
                    n_f1 = max(n_f0 + 1, min(total_frames, int(min(total_dur, n_et + 0.20) / frame_sec)))
                    if n_f1 > n_f0 + 6:
                        n_probe = n_toks[:min(len(n_toks), 5)]
                        n_llr, n_true_st, _n_e, _ = score_candidate_with_pronoun_tolerance(
                            rel_full_np[n_f0:n_f1], n_f0, frame_sec, n_probe, vocab, blank_id, tokenizer_fn
                        )
                        if n_llr >= -1.80 and n_true_st > n_st + 0.20 and n_true_st < n_et - 0.15:
                            n_cap = max(n_cap, n_true_st - 0.04)
                # 2. Fallback heuristic if next line's first syllable visibly latched early across a breath pause
                n_sylls = n_ex.get("syllables") or []
                if n_sylls and len(n_sylls) >= 2:
                    n_w0_dur = float(n_sylls[0].get("endTime", n_st)) - float(n_sylls[0].get("startTime", n_st))
                    n_w1_st = float(n_sylls[1].get("startTime", n_st))
                    if n_w0_dur >= 0.55 or (n_w1_st - n_st) >= 0.60:
                        n_cap = max(n_cap, n_w1_st + 0.15)
                win_hi = min(win_hi, n_cap)

            bf0 = max(0, min(total_frames - 1, int(win_lo / frame_sec)))
            bf1 = max(bf0 + 1, min(total_frames, int(win_hi / frame_sec)))
            if bf1 <= bf0 + 10:
                continue
            rel_b = rel_full_np[bf0:bf1]

            cur_llr, _, _, _ = score_candidate_with_pronoun_tolerance(
                rel_b, bf0, frame_sec, ex_toks, vocab, blank_id, tokenizer_fn
            )

            best_rep: Optional[Dict[str, Any]] = None
            for t_key in dict.fromkeys(adj_targets):
                ce = full_parent_by_key.get(t_key)
                if ce is None:
                    continue
                if " ".join(ce["words"]).lower() in adj_existing_norms:
                    continue
                c_llr, c_st, c_et, _ = score_candidate_with_pronoun_tolerance(
                    rel_b, bf0, frame_sec, ce["words"], vocab, blank_id, tokenizer_fn
                )
                if c_llr <= -90.0:
                    continue
                c_heard = [
                    w["text"]
                    for w in free_words
                    if w["endTime"] >= c_st - 0.20 and w["startTime"] <= c_et + 0.20
                ]
                c_psim = score_phonetic_subsequence(ce["words"], c_heard) if c_heard else 0.0
                # Ensure replacement candidate genuinely occupies existing_lines[i]'s span (not solely a prior gap!)
                # and NEVER overwrite an already-verified official line with strong CTC LLR (>= -0.35) using a worse LLR!
                rep_ov = min(c_et, ex_et) - max(c_st, ex_st)
                ex_span_dur = max(0.25, ex_et - ex_st)
                if (not is_fallback) and cur_llr >= -0.85 and rep_ov < ex_span_dur * 0.40:
                    continue
                if (
                    c_llr >= -0.95
                    and c_psim >= 0.28
                    and c_psim >= cur_psim + 0.14
                    and (
                        c_llr >= cur_llr + 0.22
                        or (cur_psim < 0.18 and c_psim >= 0.34 and c_llr >= cur_llr - 0.05 and cur_llr < -0.35)
                    )
                ):
                    score_val = c_llr + 0.9 * c_psim
                    if best_rep is None or score_val > best_rep["score"]:
                        best_rep = {
                            "ce": ce,
                            "llr": c_llr,
                            "psim": c_psim,
                            "startTime": c_st,
                            "endTime": c_et,
                            "score": score_val,
                        }

            if best_rep is None:
                continue

            af0 = max(0, min(total_frames - 1, int(max(win_lo, best_rep["startTime"] - 0.15) / frame_sec)))
            af1 = max(af0 + 1, min(total_frames, int(min(win_hi, best_rep["endTime"] + 0.20) / frame_sec)))
            detailed = align_word_block_detailed(
                full_emission[af0:af1],
                af0 * frame_sec,
                frame_sec,
                best_rep["ce"]["words"],
                vocab,
                device,
                blank_id=blank_id,
                tokenizer_fn=tokenizer_fn,
            )
            if detailed is not None and len(detailed[0]) == len(best_rep["ce"]["words"]):
                spans = detailed[0]
            else:
                step = max(0.08, (best_rep["endTime"] - best_rep["startTime"]) / max(1, len(best_rep["ce"]["words"])))
                spans = [
                    (best_rep["startTime"] + k * step, best_rep["startTime"] + (k + 1) * step)
                    for k in range(len(best_rep["ce"]["words"]))
                ]

            sylls = snap_and_regularize_line_syllables(
                words=best_rep["ce"]["words"],
                spans=spans,
                right_limit=win_hi,
                rms_10ms=rms_10ms,
                rms_hop_sec=rms_hop_sec,
                is_tight_next=True,
            )
            if not sylls:
                continue

            boundary_repairs.append(
                {
                    "replaceIndex": i,
                    "oldText": str(ex.get("text") or ""),
                    "line": {
                        "lineIndex": i + 1,
                        "role": str(ex.get("role") or default_role),
                        "text": best_rep["ce"]["text"],
                        "startTime": round(float(sylls[0]["startTime"]), 3),
                        "endTime": round(float(sylls[-1]["endTime"]), 3),
                        "syllables": sylls,
                        "songId": best_rep["ce"]["songId"],
                        "acousticLlr": round(best_rep["llr"], 3),
                        "phoneticSim": round(best_rep["psim"], 3),
                    },
                }
            )

    return {
        "spottedLines": spotted_lines,
        "boundaryRepairs": boundary_repairs,
        "ghostDeleteIndices": ghost_delete_indices,
        "freeDecodeWordCount": len(free_words),
        "freeDecodeWords": free_words,
    }


def run_section_map_mode(
    full_emission: Any,
    frame_sec: float,
    total_dur: float,
    rms_10ms: np.ndarray,
    rms_hop_sec: float,
    vocab: Dict[str, int],
    blank_id: int,
    tokenizer_fn: Any,
    payload: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Detect Vocal Blocks across the track and predict which Stanza(s) from pasted lyrics
    are sung in each block using Wav2Vec2-VN free-decode + Contrastive CTC LLR verification.
    """
    import torch

    stanzas = payload.get("stanzas") or []
    free_words = decode_ctc_free_words(full_emission, frame_sec, vocab, blank_id)

    with torch.inference_mode():
        max_em = torch.max(full_emission, dim=-1, keepdim=True).values
        rel_full_np = (full_emission - max_em).cpu().numpy().astype(np.float32)
    total_frames = rel_full_np.shape[0]

    blocks = detect_vocal_blocks_for_section_map(rms_10ms, rms_hop_sec, total_dur)

    # Pre-tokenize all stanzas
    stanza_meta = []
    for stz in stanzas:
        s_lines = [str(x).strip() for x in (stz.get("lines") or []) if str(x).strip()]
        line_words = [tokenize_lyric_words(ln) for ln in s_lines if tokenize_lyric_words(ln)]
        flat_words = [w for lw in line_words for w in lw]
        stanza_meta.append(
            {
                "stanzaIndex": int(stz.get("stanzaIndex", len(stanza_meta))),
                "songIndex": int(stz.get("songIndex", 1)),
                "songLabel": str(stz.get("songLabel") or "Bài 1"),
                "label": str(stz.get("label") or f"Khổ {len(stanza_meta) + 1}"),
                "lines": s_lines,
                "lineWords": line_words,
                "flatWords": flat_words,
            }
        )

    out_blocks: List[Dict[str, Any]] = []
    for b_idx, (b_st, b_et) in enumerate(blocks):
        emit_progress(
            55 + int(((b_idx + 1) / max(1, len(blocks))) * 40),
            f"Đang nhận diện khối hát {b_idx + 1}/{len(blocks)} ({b_st:.1f}s - {b_et:.1f}s)...",
        )
        b_words = [w for w in free_words if w["endTime"] >= b_st - 0.15 and w["startTime"] <= b_et + 0.15]
        heard_texts = [w["text"] for w in b_words]
        heard_preview = " ".join(heard_texts[:28])
        if len(heard_texts) > 28:
            heard_preview += " ..."

        f0 = max(0, min(total_frames - 1, int(max(0.0, b_st - 0.15) / frame_sec)))
        f1 = max(f0 + 1, min(total_frames, int(min(total_dur, b_et + 0.15) / frame_sec)))
        rel_slice = rel_full_np[f0:f1]

        # Score each stanza against this Vocal Block via phonetic line hits + CTC LLR on top candidates
        stz_prelim: List[Tuple[float, Dict[str, Any]]] = []
        for sm in stanza_meta:
            if not sm["lineWords"] or not heard_texts:
                continue
            line_sims = [score_phonetic_subsequence(lw, heard_texts) for lw in sm["lineWords"]]
            # Use top-K lines (mean of best 65% of lines) so partial stanza matches still rank accurately
            line_sims_sorted = sorted(line_sims, reverse=True)
            top_k = max(1, int(np.ceil(len(line_sims_sorted) * 0.65)))
            phon_score = float(np.mean(line_sims_sorted[:top_k]))
            stz_prelim.append((phon_score, sm))

        stz_prelim.sort(key=lambda x: x[0], reverse=True)
        top_prelim = stz_prelim[:8]

        scored_stanzas: List[Dict[str, Any]] = []
        for phon_score, sm in top_prelim:
            # Verify acoustically with Contrastive CTC LLR on up to 3 representative lines of the stanza
            sample_lines = sm["lineWords"][:4]
            llrs: List[float] = []
            hit_times: List[float] = []
            for lw in sample_lines:
                if len(lw) < 2:
                    continue
                llr, s_t, e_t = score_subsequence_ctc_llr(
                    rel_slice, f0, frame_sec, lw, vocab, blank_id, tokenizer_fn
                )
                if llr > -90.0:
                    llrs.append(llr)
                    hit_times.append(0.5 * (s_t + e_t))

            mean_llr = float(np.mean(llrs)) if llrs else -3.5
            # Map LLR in [-2.6 .. -0.35] -> [0.0 .. 1.0]
            llr_norm = float(max(0.0, min(1.0, (mean_llr + 2.45) / 2.05)))
            combined_pct = int(round(max(0.0, min(100.0, (0.58 * phon_score + 0.42 * llr_norm) * 100.0))))
            avg_pos = float(np.mean(hit_times)) if hit_times else (0.5 * (b_st + b_et))
            scored_stanzas.append(
                {
                    "stanzaIndex": sm["stanzaIndex"],
                    "songIndex": sm["songIndex"],
                    "label": sm["label"],
                    "score": combined_pct,
                    "phonScore": round(phon_score, 3),
                    "meanLlr": round(mean_llr, 3),
                    "avgPos": round(avg_pos, 2),
                }
            )

        scored_stanzas.sort(key=lambda x: x["score"], reverse=True)

        predicted_indices: List[int] = []
        confidence = 0
        if scored_stanzas and scored_stanzas[0]["score"] >= 38:
            top1 = scored_stanzas[0]
            confidence = top1["score"]
            # Check if this long block (>14s) contains 2 distinct stanzas sung sequentially!
            if (b_et - b_st) >= 14.0 and len(scored_stanzas) >= 2:
                # Look for a second stanza with high score whose matched lines sit in a different half of the block
                second_cand = None
                for sc in scored_stanzas[1:5]:
                    if sc["score"] >= max(56, top1["score"] - 14) and abs(sc["avgPos"] - top1["avgPos"]) >= 4.5:
                        second_cand = sc
                        break
                if second_cand is not None:
                    pair = sorted([top1, second_cand], key=lambda x: x["avgPos"])
                    predicted_indices = [p["stanzaIndex"] for p in pair]
                else:
                    predicted_indices = [top1["stanzaIndex"]]
            else:
                predicted_indices = [top1["stanzaIndex"]]

        # Calibrate traffic-light status (high / medium / low) considering distinct-lyric runner-up margin
        margin = 30
        if len(scored_stanzas) >= 2 and predicted_indices:
            pred_word_sets = [
                set(vi_phonetic_key(w) for w in stanza_meta[pi]["flatWords"] if w)
                for pi in predicted_indices
                if 0 <= pi < len(stanza_meta)
            ]
            diff_stz = None
            for cand_s in scored_stanzas[1:]:
                c_idx = cand_s["stanzaIndex"]
                if c_idx in predicted_indices or not (0 <= c_idx < len(stanza_meta)):
                    continue
                c_set = set(vi_phonetic_key(w) for w in stanza_meta[c_idx]["flatWords"] if w)
                is_dup_chorus = any(
                    len(c_set & p_set) / float(max(1, len(c_set | p_set))) >= 0.65
                    for p_set in pred_word_sets
                )
                if not is_dup_chorus:
                    diff_stz = cand_s
                    break
            if diff_stz is not None:
                margin = max(0, confidence - diff_stz["score"])

        if confidence >= 72 and margin >= 8:
            status = "high"
        elif confidence >= 45:
            status = "medium"
        else:
            status = "low"

        out_blocks.append(
            {
                "blockIndex": b_idx + 1,
                "startTime": round(b_st, 2),
                "endTime": round(b_et, 2),
                "duration": round(b_et - b_st, 2),
                "heardPreview": heard_preview,
                "predictedStanzaIndices": predicted_indices,
                "confidence": confidence,
                "status": status,
                "topMatches": [
                    {
                        "stanzaIndex": s["stanzaIndex"],
                        "label": s["label"],
                        "score": s["score"],
                    }
                    for s in scored_stanzas[:4]
                ],
            }
        )

    return {
        "duration": round(total_dur, 2),
        "blocks": out_blocks,
        "freeDecodeWordCount": len(free_words),
    }


def run_global_monotonic_mode(
    full_emission: Any,
    frame_sec: float,
    total_dur: float,
    rms_10ms: np.ndarray,
    rms_hop_sec: float,
    vocab: Dict[str, int],
    blank_id: int,
    tokenizer_fn: Any,
    device: Any,
    payload: Dict[str, Any],
) -> Dict[str, Any]:
    """
    Auto-gated Global Monotonic CTC Forced Alignment for exact single-song A->Z pasted lyrics
    (especially ultra-fast Vietnamese/bilingual Rap and spoken skits).
    Runs in ~0.4s on cached GPU emissions, repairs internal pause stretches (e.g. outro tags),
    snaps every syllable to 10ms RMS boundaries, and enforces 4 strict acoustic/coverage gates
    so partial copies (half-song pastes) and remixes/mashups are rejected 100% safely.
    """
    raw_lines_in = payload.get("rawLines") or []
    default_role = str(payload.get("defaultRole") or "Nam")
    ktv_lead_sec = max(0.0, min(0.25, float(payload.get("ktvLeadMs", 15.0) or 15.0) / 1000.0))
    strict_force = bool(payload.get("isStrictFullLyrics"))

    all_words: List[str] = []
    line_meta: List[Tuple[str, int, int]] = []
    for raw_item in raw_lines_in:
        txt = str(raw_item if isinstance(raw_item, str) else (raw_item.get("text") if isinstance(raw_item, dict) else "") or "").strip()
        if not txt:
            continue
        toks = tokenize_lyric_words(txt)
        if not toks:
            continue
        a = len(all_words)
        all_words.extend(toks)
        line_meta.append((txt, a, len(all_words)))

    if len(line_meta) < 4 or len(all_words) < 25:
        return {"accepted": False, "rejectReason": "too_few_lines", "metrics": {}, "lines": []}

    det = align_word_block_detailed(
        full_emission,
        0.0,
        frame_sec,
        all_words,
        vocab,
        device,
        blank_id=blank_id,
        tokenizer_fn=tokenizer_fn,
    )
    if det is None or len(det[0]) != len(all_words):
        return {"accepted": False, "rejectReason": "viterbi_failed", "metrics": {}, "lines": []}

    all_spans, all_scores = det
    total_frames = int(full_emission.shape[0])
    track_rms_p98 = float(np.percentile(rms_10ms, 98)) if len(rms_10ms) > 0 else 0.0

    # Per-line raw spans + internal-pause stretch repair (e.g. outro spoken line straddling 20s silence!)
    line_spans_list: List[List[Tuple[float, float]]] = []
    line_scores_list: List[List[float]] = []
    for txt, a, b in line_meta:
        line_spans_list.append(list(all_spans[a:b]))
        line_scores_list.append(list(all_scores[a:b]))

    for li, (txt, a, b) in enumerate(line_meta):
        l_spans = line_spans_list[li]
        l_scores = line_scores_list[li]
        wc = len(l_spans)
        if wc < 2:
            continue
        l_dur = float(l_spans[-1][1]) - float(l_spans[0][0])
        max_igap = max((float(l_spans[k][0]) - float(l_spans[k - 1][1]) for k in range(1, wc)), default=0.0)
        if max_igap >= 2.6 and l_dur > max(5.5, wc * 0.85):
            # Split into clusters separated by >= 2.4s pauses; pick dominant acoustic cluster
            clusters: List[List[int]] = [[0]]
            for k in range(1, wc):
                if float(l_spans[k][0]) - float(l_spans[k - 1][1]) >= 2.4:
                    clusters.append([k])
                else:
                    clusters[-1].append(k)
            best_cl = max(
                clusters,
                key=lambda idxs: (
                    len(idxs),
                    float(np.mean([l_scores[j] for j in idxs])) if idxs else -99.0,
                ),
            )
            cl_st = float(l_spans[best_cl[0]][0])
            cl_et = float(l_spans[best_cl[-1]][1])
            prev_et_lim = float(line_spans_list[li - 1][-1][1]) + 0.05 if li > 0 else 0.0
            next_st_lim = float(line_spans_list[li + 1][0][0]) - 0.05 if li + 1 < len(line_meta) else total_dur
            win_lo = max(prev_et_lim, cl_st - 2.2)
            win_hi = min(next_st_lim, cl_et + 2.2)
            if win_hi > win_lo + 0.4:
                rf0 = max(0, min(total_frames - 1, int(win_lo / frame_sec)))
                rf1 = max(rf0 + 1, min(total_frames, int(win_hi / frame_sec)))
                re_det = align_word_block_detailed(
                    full_emission[rf0:rf1],
                    rf0 * frame_sec,
                    frame_sec,
                    all_words[a:b],
                    vocab,
                    device,
                    blank_id=blank_id,
                    tokenizer_fn=tokenizer_fn,
                )
                if re_det is not None and len(re_det[0]) == wc:
                    re_spans, re_scores = re_det
                    re_dur = float(re_spans[-1][1]) - float(re_spans[0][0])
                    if re_dur < l_dur * 0.75 and float(np.mean(re_scores)) >= float(np.mean(l_scores)) - 1.5:
                        line_spans_list[li] = list(re_spans)
                        line_scores_list[li] = list(re_scores)

    # Regularize every line's syllables cleanly against 10ms vocal RMS
    built_lines: List[Dict[str, Any]] = []
    line_lps: List[float] = []
    line_durs: List[float] = []
    line_wcs: List[int] = []
    engine_tag_local = "wav2vec2_vi" if blank_id != 0 else "mms_fa"

    for li, (txt, a, b) in enumerate(line_meta):
        l_words = all_words[a:b]
        l_spans = line_spans_list[li]
        l_scores = line_scores_list[li]
        wc = len(l_words)
        next_st = float(line_spans_list[li + 1][0][0]) - 0.02 if li + 1 < len(line_meta) else total_dur
        right_lim = min(total_dur, max(float(l_spans[-1][1]) + 0.15, next_st))
        if li + 1 < len(line_meta):
            right_lim = min(right_lim, max(float(l_spans[0][0]) + 0.15, next_st))
        is_tight = li + 1 < len(line_meta) and (next_st - float(l_spans[-1][1])) <= 0.45
        sylls = snap_and_regularize_line_syllables(
            words=l_words,
            spans=l_spans,
            right_limit=right_lim,
            rms_10ms=rms_10ms,
            rms_hop_sec=rms_hop_sec,
            is_tight_next=is_tight,
            word_scores=l_scores,
            is_fallback=False,
            engine_tag=engine_tag_local,
            is_recovered=False,
        )
        if not sylls:
            return {"accepted": False, "rejectReason": f"empty_sylls_line_{li}", "metrics": {}, "lines": []}
        # Apply subtle KTV lead time while keeping strict monotonic non-overlap
        if ktv_lead_sec > 0.0:
            prev_end_bound = float(built_lines[-1]["endTime"]) + 0.02 if built_lines else 0.0
            for sy in sylls:
                new_s = max(prev_end_bound, round(float(sy["startTime"]) - ktv_lead_sec, 3))
                new_e = max(new_s + 0.05, round(float(sy["endTime"]) - ktv_lead_sec, 3))
                sy["startTime"] = new_s
                sy["endTime"] = new_e
                sy["durationCs"] = max(5, int(round((new_e - new_s) * 100)))
                prev_end_bound = new_e
        st_l = round(float(sylls[0]["startTime"]), 3)
        et_l = round(float(sylls[-1]["endTime"]), 3)
        l_lp = float(np.mean(l_scores)) if l_scores else -10.0
        built_lines.append(
            {
                "lineIndex": len(built_lines) + 1,
                "role": default_role,
                "text": txt,
                "startTime": st_l,
                "endTime": et_l,
                "syllables": sylls,
                "acousticLlr": round(l_lp, 3),
            }
        )
        line_lps.append(l_lp)
        line_durs.append(max(0.05, et_l - st_l))
        line_wcs.append(wc)

    # ---- 4 IRONCLAD SAFETY GATES (reject half-song pastes, missing choruses, cut/reordered remixes!) ----
    mean_word_lp = float(np.mean([sc for scs in line_scores_list for sc in scs])) if line_scores_list else -10.0
    n_lines = len(built_lines)
    good_lines = sum(1 for lp in line_lps if lp >= -3.75)
    good_line_ratio = good_lines / float(max(1, n_lines))

    bloated_count = 0
    max_consec_bad = 0
    cur_bad = 0
    bad_line_flags: List[bool] = []
    for lp, dur, wc in zip(line_lps, line_durs, line_wcs):
        is_bloated = dur > max(7.5, wc * 1.15)
        is_crushed = wc >= 3 and dur < max(0.20, wc * 0.045)
        if is_bloated:
            bloated_count += 1
        is_bad = (lp < -4.40) or is_bloated or is_crushed
        bad_line_flags.append(is_bad)
        if is_bad:
            cur_bad += 1
            if cur_bad > max_consec_bad:
                max_consec_bad = cur_bad
        else:
            cur_bad = 0

    # Active vocal coverage across the entire track (10ms RMS)
    n_rms = len(rms_10ms)
    active_vocal_cov = 1.0
    uncovered_lead_sec = 0.0
    uncovered_tail_sec = 0.0
    if n_rms > 50 and track_rms_p98 > 1e-4:
        raw_act = rms_10ms >= (track_rms_p98 * 0.14)
        # Smooth with 250ms moving average to ignore isolated percussion clicks while keeping real singing/rap
        k_sm = min(25, n_rms)
        sm_act = np.convolve(raw_act.astype(np.float32), np.ones(k_sm, dtype=np.float32) / float(k_sm), mode="same") >= 0.40
        cov_mask = np.zeros(n_rms, dtype=bool)
        for ln, is_bad in zip(built_lines, bad_line_flags):
            if is_bad:
                continue
            r0 = max(0, min(n_rms - 1, int(max(0.0, float(ln["startTime"]) - 0.15) / rms_hop_sec)))
            r1 = max(r0 + 1, min(n_rms, int(min(total_dur, float(ln["endTime"]) + 0.15) / rms_hop_sec)))
            cov_mask[r0:r1] = True
        total_act_frames = int(np.sum(sm_act))
        if total_act_frames > 0:
            active_vocal_cov = float(np.sum(sm_act & cov_mask)) / float(total_act_frames)
        first_r = max(0, min(n_rms, int(max(0.0, float(built_lines[0]["startTime"]) - 0.25) / rms_hop_sec)))
        last_r = max(0, min(n_rms, int(min(total_dur, float(built_lines[-1]["endTime"]) + 0.25) / rms_hop_sec)))
        uncovered_lead_sec = float(np.sum(sm_act[:first_r])) * rms_hop_sec
        uncovered_tail_sec = float(np.sum(sm_act[last_r:])) * rms_hop_sec

    metrics = {
        "wordCount": len(all_words),
        "lineCount": n_lines,
        "meanWordLp": round(mean_word_lp, 3),
        "goodLineRatio": round(good_line_ratio, 3),
        "activeVocalCoverage": round(active_vocal_cov, 3),
        "uncoveredLeadSec": round(uncovered_lead_sec, 2),
        "uncoveredTailSec": round(uncovered_tail_sec, 2),
        "maxConsecBad": max_consec_bad,
        "bloatedCount": bloated_count,
    }

    reject_reason = ""
    if not strict_force:
        if mean_word_lp < -2.85:
            reject_reason = f"low_mean_lp({mean_word_lp:.2f})"
        elif good_line_ratio < 0.78:
            reject_reason = f"low_good_line_ratio({good_line_ratio:.2f})"
        elif max_consec_bad > 2:
            reject_reason = f"collapsed_run({max_consec_bad})"
        elif bloated_count > max(2, int(n_lines * 0.025)):
            reject_reason = f"bloated_lines({bloated_count})"
        elif active_vocal_cov < 0.86:
            reject_reason = f"low_vocal_coverage({active_vocal_cov:.2f})"
        elif uncovered_lead_sec >= 6.0 or uncovered_tail_sec >= 6.0:
            reject_reason = f"uncovered_edges(lead={uncovered_lead_sec:.1f}s,tail={uncovered_tail_sec:.1f}s)"

    return {
        "accepted": not bool(reject_reason),
        "rejectReason": reject_reason,
        "metrics": metrics,
        "lines": built_lines if not reject_reason else [],
    }


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="KaraStudio AI — Direct Acoustic CTC Phrase-Spotter & Section Mapper")
    parser.add_argument("audio_path", help="Path to vocals_dry.wav / vocals.wav")
    parser.add_argument("--mode", choices=["spot-holes", "section-map", "free-decode", "global-monotonic"], required=True)
    parser.add_argument("--input-json", default=None, help="Input JSON path with holes/candidates or stanzas")
    parser.add_argument("--output-json", required=True, help="Output JSON path")
    parser.add_argument("--ctc-engine", choices=["auto", "wav2vec2_vi", "wav2vec2_en"], default="wav2vec2_vi")
    return parser


def run_ctc_spot(
    audio_path: Union[Path, str],
    mode: str,
    output_json: Union[Path, str],
    input_json: Optional[Union[Path, str]] = None,
    payload: Optional[Dict[str, Any]] = None,
    ctc_engine: str = "wav2vec2_vi",
    progress_cb: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Any]:
    import torch

    resolved_audio = Path(audio_path).resolve()
    if not resolved_audio.exists():
        raise FileNotFoundError(f"Audio not found: {resolved_audio}")

    req_payload: Dict[str, Any] = dict(payload) if payload is not None else {}
    if payload is None and input_json:
        req_payload = json.loads(Path(input_json).read_text(encoding="utf-8-sig"))

    out_path = Path(output_json).resolve()

    with progress_callback_scope(progress_cb):
        emit_progress(10, "Đang đọc sóng vocal 16kHz cho Wav2Vec2-VN...")
        waveform_16k = load_audio_mono_16k(resolved_audio)
        total_dur = len(waveform_16k) / 16000.0
        rms_10ms, rms_hop_sec = get_or_compute_vocal_rms_10ms(resolved_audio, waveform_16k, sr=16000)

        # Fast sub-slice optimization for region spot-holes: compute global RMS p95/p98 over the
        # full track (~20ms numpy) so silence thresholds stay globally calibrated, while running
        # neural Wav2Vec2-VN inference ONLY on [regionStart - 2.0, regionEnd + 2.0] (~0.15s GPU!).
        slice_offset_sec = 0.0
        infer_waveform = waveform_16k
        infer_total_dur = total_dur
        infer_rms_10ms = rms_10ms
        region_win = req_payload.get("regionWindow") if mode == "spot-holes" else None
        if isinstance(region_win, dict):
            rw_st = float(region_win.get("startTime", 0.0) or 0.0)
            rw_et = float(region_win.get("endTime", 0.0) or 0.0)
            if rw_et > rw_st + 0.2:
                pad_lo = max(0.0, rw_st - 2.0)
                pad_hi = min(total_dur, rw_et + 2.0)
                s0 = max(0, int(round(pad_lo * 16000)))
                s1 = min(len(waveform_16k), max(s0 + 1600, int(round(pad_hi * 16000))))
                if (s1 - s0) < len(waveform_16k) * 0.85:
                    slice_offset_sec = s0 / 16000.0
                    infer_waveform = waveform_16k[s0:s1]
                    infer_total_dur = len(infer_waveform) / 16000.0
                    r_lo = max(0, min(len(rms_10ms) - 1, int(round(slice_offset_sec / rms_hop_sec))))
                    r_hi = max(r_lo + 1, min(len(rms_10ms), int(round((slice_offset_sec + infer_total_dur) / rms_hop_sec))))
                    infer_rms_10ms = rms_10ms[r_lo:r_hi]
                    req_payload = dict(req_payload)
                    req_payload["_globalRmsP95"] = float(np.percentile(rms_10ms, 95)) if len(rms_10ms) > 0 else 0.0
                    req_payload["_globalRmsP98"] = float(np.percentile(rms_10ms, 98)) if len(rms_10ms) > 0 else 0.0
                    shifted_holes = []
                    for h in req_payload.get("holes") or []:
                        hc = dict(h)
                        hc["startTime"] = max(0.0, float(hc.get("startTime", 0.0)) - slice_offset_sec)
                        hc["endTime"] = min(infer_total_dur, max(hc["startTime"] + 0.1, float(hc.get("endTime", 0.0)) - slice_offset_sec))
                        shifted_holes.append(hc)
                    req_payload["holes"] = shifted_holes

        force_cpu = os.environ.get("KARAMAX_FORCE_CPU", "0").strip().lower() in ("1", "true", "yes")
        device = torch.device("cpu" if force_cpu else ("cuda" if torch.cuda.is_available() else "cpu"))
        seed_lines = [{"text": "tiếng việt giọng hát"}]
        engine_tag, model, vocab, blank_id, tokenizer_fn = load_ctc_backend(ctc_engine, seed_lines, device)

        emit_progress(35, f"Đang trích ma trận âm vị 20ms ({engine_tag} trên {device.type.upper()})...")
        full_emission, frame_sec = get_or_compute_ctc_emissions(
            resolved_audio if (slice_offset_sec == 0.0 and len(infer_waveform) == len(waveform_16k)) else None,
            infer_waveform,
            engine_tag,
            model,
            device,
        )

        if mode == "free-decode":
            free_words = decode_ctc_free_words(full_emission, frame_sec, vocab, blank_id)
            result: Dict[str, Any] = {
                "engine": engine_tag,
                "duration": round(total_dur, 2),
                "freeDecodeWords": free_words,
            }
        elif mode == "global-monotonic":
            emit_progress(65, "Đang kiểm định khớp thẳng CTC toàn bài (100% lời chuẩn)...")
            result = run_global_monotonic_mode(
                full_emission,
                frame_sec,
                total_dur,
                rms_10ms,
                rms_hop_sec,
                vocab,
                blank_id,
                tokenizer_fn,
                device,
                req_payload,
            )
            result["engine"] = engine_tag
        elif mode == "spot-holes":
            emit_progress(60, "Đang dò âm vị CTC trực tiếp các khoảng giọng hát bị trống...")
            result = run_spot_holes_mode(
                full_emission,
                frame_sec,
                infer_total_dur,
                infer_rms_10ms,
                rms_hop_sec,
                vocab,
                blank_id,
                tokenizer_fn,
                device,
                req_payload,
            )
            if slice_offset_sec > 0.0:
                for ln in result.get("spottedLines") or []:
                    ln["startTime"] = round(float(ln.get("startTime", 0.0)) + slice_offset_sec, 3)
                    ln["endTime"] = round(float(ln.get("endTime", 0.0)) + slice_offset_sec, 3)
                    for sy in ln.get("syllables") or []:
                        sy["startTime"] = round(float(sy.get("startTime", 0.0)) + slice_offset_sec, 3)
                        sy["endTime"] = round(float(sy.get("endTime", 0.0)) + slice_offset_sec, 3)
                for fw in result.get("freeDecodeWords") or []:
                    fw["startTime"] = round(float(fw.get("startTime", 0.0)) + slice_offset_sec, 3)
                    fw["endTime"] = round(float(fw.get("endTime", 0.0)) + slice_offset_sec, 3)
            result["engine"] = engine_tag
        else:
            emit_progress(50, "Đang phân tích Bản đồ Khổ Hát (Section Map)...")
            result = run_section_map_mode(
                full_emission,
                frame_sec,
                total_dur,
                rms_10ms,
                rms_hop_sec,
                vocab,
                blank_id,
                tokenizer_fn,
                req_payload,
            )
            result["engine"] = engine_tag

        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        emit_progress(100, "Hoàn tất phân tích âm vị CTC!")

    return {"status": "success", "engine": engine_tag, "output": str(out_path)}


def main() -> int:
    parser = build_arg_parser()
    args = parser.parse_args()

    try:
        res = run_ctc_spot(
            audio_path=args.audio_path,
            mode=args.mode,
            output_json=args.output_json,
            input_json=args.input_json,
            ctc_engine=args.ctc_engine,
            progress_cb=None,
        )
        print(json.dumps(res, ensure_ascii=False), flush=True)
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
