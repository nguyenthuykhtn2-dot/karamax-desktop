#!/usr/bin/env python3
"""
KaraStudio AI — Phase 2 (Area 1): Acoustic Vocal-Onset Refinement Engine.
Extracts 100fps vocal features (30ms dB loudness L, FFT-accelerated YIN F0 P & confidence C
with sub-harmonic octave correction, >=3kHz high-frequency sibilant ratio H, and 24-band
log-Mel M), detects energy/Mel-novelty/pitch-jump landmarks, classifies Vietnamese syllable
onsets into 4 phonetic classes (fricatives, stops, nasals/liquids, vowels), and refines
CTC word start boundaries on fricatives and flat-RMS legato pitch jumps.
"""

from __future__ import annotations

import math
import re
import unicodedata
from typing import Any, Dict, List, Optional, Tuple

import numpy as np


_ONSET_CANON_PREFIXES = (
    ("ngh", "ng"),
    ("gh", "g"),
    ("qu", "k"),
)

_ONSET_CLASSES: List[Tuple[str, int]] = sorted(
    [
        # Class 0: Fricatives & Affricates (high-frequency noise / aspirated attacks)
        ("ph", 0),
        ("th", 0),
        ("kh", 0),
        ("ch", 0),
        ("tr", 0),
        ("gi", 0),
        ("sh", 0),
        ("s", 0),
        ("x", 0),
        ("h", 0),
        ("v", 0),
        ("d", 0),
        ("r", 0),
        ("f", 0),
        ("z", 0),
        # Class 1: Stops / Plosives (brief closure + sharp energy burst)
        ("đ", 1),
        ("b", 1),
        ("t", 1),
        ("k", 1),
        ("g", 1),
        ("p", 1),
        # Class 2: Nasals & Liquids (voiced spectral transitions)
        ("ng", 2),
        ("nh", 2),
        ("m", 2),
        ("n", 2),
        ("l", 2),
    ],
    key=lambda kv: len(kv[0]),
    reverse=True,
)


def _strip_vietnamese_tone_only(word: str) -> str:
    """Strip tone marks (acute/grave/hook/tilde/dot) while preserving đ and base Latin letters."""
    s = (word or "").strip().lower()
    if not s:
        return ""
    s = re.sub(r"^[^\wđ]+|[^\wđ]+$", "", s, flags=re.UNICODE)
    if not s:
        return ""
    # Replace đ before NFD so it never collapses to d
    s = s.replace("đ", "\x01")
    nfd = unicodedata.normalize("NFD", s)
    # Remove only tone combining marks (keep circumflex/breve/horn if needed, or strip all Mn)
    stripped = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return stripped.replace("\x01", "đ")


def classify_vietnamese_onset(word: str) -> int:
    """
    Classify a Vietnamese (or English/CJK fallback) syllable into 4 acoustic onset classes:
      0: Fricatives / Affricates (s, x, ph, th, kh, h, ch, tr, v, d, gi, r, f, z, sh)
      1: Stops / Plosives        (b, đ, t, k, g, p)
      2: Nasals / Liquids        (m, n, ng, nh, l)
      3: Vowel-initial / Other
    """
    w = _strip_vietnamese_tone_only(word)
    if not w:
        return 3
    for src, dst in _ONSET_CANON_PREFIXES:
        if w.startswith(src):
            w = dst + w[len(src) :]
            break
    if w.startswith("c") and not w.startswith("ch"):
        w = "k" + w[1:]
    elif w.startswith("q"):
        w = "k" + w[1:]

    for prefix, cls_id in _ONSET_CLASSES:
        if w.startswith(prefix):
            return cls_id
    return 3


def fold_semitones(diff: float) -> float:
    """Fold semitone difference modulo 12 into [-6, +6) to reject YIN octave-flip artifacts."""
    return ((float(diff) + 6.0) % 12.0) - 6.0


def _build_mel_filterbank(sr: int, n_fft: int, n_mels: int = 24, fmin: float = 100.0, fmax: float = 6000.0) -> np.ndarray:
    """Pure-NumPy triangular Mel filterbank of shape (n_mels, n_fft // 2 + 1)."""
    n_bins = n_fft // 2 + 1
    fmax_eff = min(float(fmax), 0.5 * float(sr) - 1.0)

    def hz_to_mel(hz: float) -> float:
        return 2595.0 * math.log10(1.0 + hz / 700.0)

    def mel_to_hz(mel: float) -> float:
        return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)

    mels = np.linspace(hz_to_mel(fmin), hz_to_mel(fmax_eff), n_mels + 2, dtype=np.float64)
    hz_pts = np.array([mel_to_hz(m) for m in mels], dtype=np.float64)
    bin_freqs = np.linspace(0.0, 0.5 * float(sr), n_bins, dtype=np.float64)

    fb = np.zeros((n_mels, n_bins), dtype=np.float32)
    for m in range(n_mels):
        f_l, f_c, f_r = hz_pts[m], hz_pts[m + 1], hz_pts[m + 2]
        if f_c <= f_l or f_r <= f_c:
            continue
        up = (bin_freqs - f_l) / (f_c - f_l)
        dn = (f_r - bin_freqs) / (f_r - f_c)
        fb[m] = np.maximum(0.0, np.minimum(up, dn)).astype(np.float32)
    return fb


def _extract_yin_pitch_batch(
    frames: np.ndarray,
    active_mask: np.ndarray,
    sr: int = 16000,
    tau_min: int = 16,
    tau_max: int = 240,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Fast FFT-accelerated YIN pitch estimator over framed audio (N, W) with W=512.
    Returns (P_midi, C_conf) of length N. Unvoiced frames have P=0.0, C=0.0.
    """
    n_frames, win = frames.shape
    P = np.zeros(n_frames, dtype=np.float32)
    C = np.zeros(n_frames, dtype=np.float32)
    active_idx = np.where(active_mask)[0]
    if len(active_idx) == 0:
        return P, C

    tau_max_eff = min(int(tau_max), win - 2)
    tau_min_eff = max(2, int(tau_min))
    if tau_max_eff <= tau_min_eff:
        return P, C

    # Process in moderate chunks so peak RAM stays tiny even for 15-minute mashups
    fft_n = 1
    while fft_n < win * 2:
        fft_n <<= 1

    batch_size = 512
    taus = np.arange(1, tau_max_eff + 1, dtype=np.float32)

    for b0 in range(0, len(active_idx), batch_size):
        idxs = active_idx[b0 : b0 + batch_size]
        x = frames[idxs].astype(np.float32, copy=False)  # (B, W)
        x = x - np.mean(x, axis=1, keepdims=True)
        w_half = win - tau_max_eff  # Integration window W' = win - tau_max (272 samples = 17ms)

        # Cumulative squared energy for exact sliding-window YIN difference:
        # d(tau) = sum_{j=0}^{W'-1} (x[j] - x[j+tau])^2
        #        = E0 + E(tau) - 2 * cross_corr(x[:W'], x)[tau]
        x_sq = x * x
        cs = np.concatenate([np.zeros((len(idxs), 1), dtype=np.float32), np.cumsum(x_sq, axis=1)], axis=1)
        e0 = cs[:, w_half : w_half + 1]  # (B, 1)
        # E(tau) for tau = 0..tau_max_eff
        tau_arange = np.arange(0, tau_max_eff + 1, dtype=np.int32)
        e_tau = cs[:, tau_arange + w_half] - cs[:, tau_arange]  # (B, tau_max+1)

        # Cross-correlation via FFT: x_head = x[:, :w_half] correlated with full x
        x_head = np.zeros((len(idxs), fft_n), dtype=np.float32)
        x_head[:, :w_half] = x[:, :w_half]
        x_full = np.zeros((len(idxs), fft_n), dtype=np.float32)
        x_full[:, :win] = x
        fx_h = np.fft.rfft(x_head, n=fft_n, axis=1)
        fx_f = np.fft.rfft(x_full, n=fft_n, axis=1)
        cc = np.fft.irfft(np.conj(fx_h) * fx_f, n=fft_n, axis=1)[:, : tau_max_eff + 1]

        d = np.maximum(0.0, e0 + e_tau - 2.0 * cc)  # (B, tau_max+1)
        d_sub = d[:, 1:]  # tau = 1..tau_max_eff
        running = np.cumsum(d_sub, axis=1)
        cmndf = np.ones((len(idxs), tau_max_eff + 1), dtype=np.float32)
        cmndf[:, 1:] = np.where(running > 1e-12, d_sub * taus[None, :] / np.maximum(running, 1e-12), 1.0)

        for bi, fi in enumerate(idxs):
            row = cmndf[bi]
            # Pick first local minimum below 0.25, else global minimum below 0.45
            best = -1
            t = tau_min_eff
            while t < tau_max_eff:
                if row[t] < 0.25:
                    while t + 1 < tau_max_eff and row[t + 1] < row[t]:
                        t += 1
                    best = t
                    break
                t += 1
            if best < 0:
                sub_slice = row[tau_min_eff:tau_max_eff]
                rel = int(np.argmin(sub_slice))
                if float(sub_slice[rel]) < 0.45:
                    best = tau_min_eff + rel

            if best < tau_min_eff:
                continue

            # Sub-harmonic octave error correction ([3, 2])
            for div in (3, 2):
                cand = int(round(best / float(div)))
                if cand >= tau_min_eff:
                    lo = max(tau_min_eff, cand - 2)
                    hi = min(tau_max_eff - 1, cand + 2)
                    c_rel = lo + int(np.argmin(row[lo : hi + 1]))
                    if float(row[c_rel]) < float(row[best]) + 0.12 and float(row[c_rel]) < 0.40:
                        best = c_rel

            # Parabolic interpolation around best lag
            frac_tau = float(best)
            if 1 < best < tau_max_eff:
                y0 = float(row[best - 1])
                y1 = float(row[best])
                y2 = float(row[best + 1])
                denom = y0 - 2.0 * y1 + y2
                if abs(denom) > 1e-9:
                    delta = 0.5 * (y0 - y2) / denom
                    if abs(delta) < 1.0:
                        frac_tau = best + delta

            f0 = float(sr) / max(1.0, frac_tau)
            if 60.0 <= f0 <= 1150.0:
                P[fi] = float(69.0 + 12.0 * math.log2(f0 / 440.0))
                C[fi] = float(max(0.0, min(1.0, 1.0 - float(row[best]))))

    return P, C


def extract_vocal_acoustic_features(audio_16k: np.ndarray, sr: int = 16000) -> Dict[str, Any]:
    """
    Extract 100fps acoustic features on mono 16kHz isolated vocals:
      L:   30ms RMS loudness in dB
      top: 97th percentile loudness dB
      P:   YIN F0 in MIDI semitones (0 = unvoiced)
      C:   YIN voicing confidence [0..1]
      H:   High-frequency sibilant energy ratio (>= 3kHz)
      M:   24-band mean-normalized log-Mel spectrum (100-6000Hz)
    """
    y = np.asarray(audio_16k, dtype=np.float32).reshape(-1)
    hop = max(80, int(round(sr * 0.01)))  # 160 samples = 10ms
    win = 512
    hop_sec = hop / float(sr)

    if len(y) < win:
        y = np.pad(y, (0, win - len(y)))

    n_frames = 1 + (len(y) - win) // hop
    # Strided framing view (N, 512)
    stride = y.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        y,
        shape=(n_frames, win),
        strides=(stride * hop, stride),
    )

    # 1. 30ms (480 samples) loudness L in dB
    rms_win = min(win, int(round(sr * 0.03)))
    sq_means = np.mean(frames[:, :rms_win] ** 2, axis=1)
    L = (10.0 * np.log10(sq_means + 1e-10)).astype(np.float32)
    top = float(np.percentile(L, 97)) if len(L) > 0 else -60.0

    # 2. 512-pt Hann STFT for HF sibilant ratio H (>= 3kHz) and 24-band log-Mel M
    hann = np.hanning(win).astype(np.float32)
    spec = np.fft.rfft(frames * hann[None, :], n=win, axis=1)
    power = (spec.real * spec.real + spec.imag * spec.imag).astype(np.float32)

    hf_bin = max(4, min(power.shape[1] - 1, int(round(3000.0 * win / float(sr)))))
    total_p = np.sum(power[:, 3:], axis=1) + 1e-12
    hf_p = np.sum(power[:, hf_bin:], axis=1)
    H = np.clip(hf_p / total_p, 0.0, 1.0).astype(np.float32)

    mel_fb = _build_mel_filterbank(sr=sr, n_fft=win, n_mels=24, fmin=100.0, fmax=6000.0)
    mel_e = power @ mel_fb.T  # (N, 24)
    M = np.log(mel_e + 1e-10).astype(np.float32)
    M = M - np.mean(M, axis=1, keepdims=True)

    # 3. FFT-accelerated YIN pitch P (MIDI semitones) and confidence C
    active_mask = L >= (top - 45.0)
    P, C = _extract_yin_pitch_batch(frames, active_mask, sr=sr, tau_min=16, tau_max=240)

    feats: Dict[str, Any] = {
        "L": L,
        "top": top,
        "P": P,
        "C": C,
        "H": H,
        "M": M,
        "hop_sec": hop_sec,
        "sr": int(sr),
        "n_frames": int(n_frames),
        "duration": float(len(y) / float(sr)),
    }
    feats["landmarks"] = detect_acoustic_landmarks(feats)
    return feats


def detect_acoustic_landmarks(feats: Dict[str, Any]) -> List[Dict[str, Any]]:
    """
    Detect three complementary vocal syllable-onset landmark streams:
      - 'e': Energy rises (120ms peak >= top - 32 dB, trough rise >= 5 dB, pk - 3 dB crossing)
      - 'm': 24-band Mel spectral novelty local peaks (> p50)
      - 'p': Voiced pitch jumps (|fold(post - pre)| >= 0.8 semitones)
    Deduplicated within 30ms with priority e > m > p.
    """
    L: np.ndarray = feats["L"]
    top: float = float(feats["top"])
    P: np.ndarray = feats["P"]
    C: np.ndarray = feats["C"]
    H: np.ndarray = feats["H"]
    M: np.ndarray = feats["M"]
    hop_sec: float = float(feats["hop_sec"])
    n = len(L)
    if n < 20:
        return []

    raw_cands: List[Dict[str, Any]] = []

    # 1. Energy rise landmarks ('e')
    for i in range(15, n - 12):
        if L[i] < top - 40.0:
            continue
        tr = float(np.min(L[i - 15 : i + 1]))
        pk_rel = int(np.argmax(L[i : i + 12]))
        pk = float(L[i + pk_rel])
        if pk < top - 32.0 or (pk - tr) < 5.0:
            continue
        thresh = pk - 3.0
        # Check upward crossing right at i
        if L[i - 1] < thresh <= L[i]:
            frac = (thresh - float(L[i - 1])) / max(1e-6, float(L[i] - L[i - 1]))
            t_sec = (i - 1 + max(0.0, min(1.0, frac))) * hop_sec
            raw_cands.append(
                {
                    "t": float(t_sec),
                    "frame": i,
                    "kind": "e",
                    "prio": 3,
                    "e_db": float(pk - tr),
                    "p_jump": 0.0,
                    "q": float(min(1.5, (pk - tr) / 10.0)),
                }
            )

    # 2. Mel spectral novelty landmarks ('m')
    nov = np.zeros(n, dtype=np.float32)
    for i in range(4, n - 5):
        if L[i] < top - 35.0:
            continue
        pre_m = np.mean(M[i - 4 : i], axis=0)
        post_m = np.mean(M[i + 1 : i + 5], axis=0)
        nov[i] = float(np.linalg.norm(post_m - pre_m))
    pos_nov = nov[nov > 0.0]
    p50_nov = float(np.percentile(pos_nov, 50)) if len(pos_nov) > 0 else 1e9
    for i in range(4, n - 5):
        v = float(nov[i])
        if v <= p50_nov:
            continue
        if v >= float(np.max(nov[max(0, i - 3) : min(n, i + 4)])):
            raw_cands.append(
                {
                    "t": float(i * hop_sec),
                    "frame": i,
                    "kind": "m",
                    "prio": 2,
                    "e_db": float(max(0.0, float(np.max(L[i : min(n, i + 8)])) - float(np.min(L[max(0, i - 8) : i + 1])))),
                    "p_jump": 0.0,
                    "q": float(min(1.2, v / max(1e-4, p50_nov * 2.0))),
                }
            )

    # 3. Voiced pitch-jump landmarks ('p') — catches constant-RMS legato syllable transitions!
    last_p_frame = -100
    for i in range(8, n - 6):
        if (i - last_p_frame) < 4:  # >= 40ms min spacing
            continue
        post_p = P[i : i + 6]
        post_c = C[i : i + 6]
        post_l = L[i : i + 6]
        if not np.all((post_p > 0.0) & (post_c >= 0.40) & (post_l >= top - 32.0)):
            continue
        pre_mask = (P[i - 8 : i - 1] > 0.0) & (C[i - 8 : i - 1] >= 0.35) & (L[i - 8 : i - 1] >= top - 35.0)
        if int(np.sum(pre_mask)) < 3:
            continue
        med_post = float(np.median(post_p))
        med_pre = float(np.median(P[i - 8 : i - 1][pre_mask]))
        jump = abs(fold_semitones(med_post - med_pre))
        if jump >= 0.8 and abs(fold_semitones(float(P[i]) - med_post)) <= 0.45:
            last_p_frame = i
            raw_cands.append(
                {
                    "t": float(i * hop_sec),
                    "frame": i,
                    "kind": "p",
                    "prio": 1,
                    "e_db": 0.0,
                    "p_jump": float(jump),
                    "q": float(min(1.3, 0.55 + jump / 4.0)),
                }
            )

    if not raw_cands:
        return []

    raw_cands.sort(key=lambda x: (x["t"], -x["prio"]))
    merged: List[Dict[str, Any]] = []
    for c in raw_cands:
        if merged and (c["t"] - merged[-1]["t"]) <= 0.030:
            prev = merged[-1]
            prev["kinds"].add(c["kind"])
            prev["e_db"] = max(prev["e_db"], c["e_db"])
            prev["p_jump"] = max(prev["p_jump"], c["p_jump"])
            prev["q"] = max(prev["q"], c["q"])
            if c["prio"] > prev["prio"]:
                prev["t"] = c["t"]
                prev["frame"] = c["frame"]
                prev["kind"] = c["kind"]
                prev["prio"] = c["prio"]
        else:
            item = dict(c)
            item["kinds"] = {c["kind"]}
            f = int(c["frame"])
            pre_h = float(np.max(H[max(0, f - 15) : max(1, f)])) if f > 0 else 0.0
            post_h = float(np.mean(H[f : min(n, f + 5)]))
            item["hf_pre"] = pre_h
            item["hf_post"] = post_h
            merged.append(item)

    return merged


def refine_line_onsets_with_acoustics(
    words: List[str],
    st_list: List[float],
    et_list: List[float],
    feats: Optional[Dict[str, Any]],
    right_limit: float,
    word_scores: Optional[List[float]] = None,
) -> Tuple[List[float], List[float], List[int]]:
    """
    Apply phonetic-class-aware acoustic onset refinement (Area 1) on a line's syllable spans:
      1) Class 0 (Fricatives): pull start leftward up to -90ms onto >=3kHz unvoiced sibilant attack.
      2) Class 1 (Stops): snap to sharp energy rise (>=6dB) preceded by low-voicing closure.
      3) Legato flat-RMS pitch jumps (>=0.8 st): snap interior word boundaries onto 'p' landmarks.
      4) Leading-word legato pitch-stability rescue (akrun.js:146-173): advance mis-anchored
         first word sitting inside a flat sustained previous note.
    Returns (new_st_list, new_et_list, onset_classes).
    """
    n = len(words)
    onset_classes = [classify_vietnamese_onset(w) for w in words]
    if n == 0 or feats is None:
        return st_list, et_list, onset_classes

    L: np.ndarray = feats["L"]
    top: float = float(feats["top"])
    P: np.ndarray = feats["P"]
    C: np.ndarray = feats["C"]
    H: np.ndarray = feats["H"]
    hop_sec: float = float(feats["hop_sec"])
    n_f = len(L)
    landmarks: List[Dict[str, Any]] = feats.get("landmarks") or []

    if n_f < 20 or hop_sec <= 0.0:
        return st_list, et_list, onset_classes

    st = list(st_list)
    et = list(et_list)

    # Filter landmarks relevant to this line window for O(1) per-word scan
    win_lo = max(0.0, st[0] - 0.55)
    win_hi = min(feats.get("duration", right_limit + 2.5), max(et[-1], right_limit) + 2.1)
    line_lms = [lm for lm in landmarks if win_lo <= lm["t"] <= win_hi]

    # Step 1: Leading-word legato pitch-stability rescue (akrun.js:146-173)
    # If word 0 sits on a flat sustained voiced note with no nearby strong onset landmark,
    # advance it toward the next strong vocal onset inside [+0.25s, min(next_t-0.1, +2.0s)].
    t0 = st[0]
    has_near_strong = any((t0 - 0.50) <= lm["t"] <= (t0 + 0.25) and lm["q"] >= 0.60 for lm in line_lms)
    if not has_near_strong:
        f_a = max(0, min(n_f - 1, int((t0 - 0.50) / hop_sec)))
        f_b = max(f_a + 1, min(n_f, int((t0 + 0.20) / hop_sec)))
        if f_b - f_a >= 20:
            seg_p = P[f_a:f_b]
            seg_l = L[f_a:f_b]
            voiced_mask = (seg_p > 0.0) & (seg_l > top - 35.0)
            if float(np.mean(voiced_mask)) >= 0.90:
                vp = seg_p[voiced_mask]
                p10, p90 = float(np.percentile(vp, 10)), float(np.percentile(vp, 90))
                half = len(vp) // 2
                shift = abs(fold_semitones(float(np.median(vp[half:])) - float(np.median(vp[: max(1, half)]))))
                if (p90 - p10) <= 1.5 and shift <= 0.7:
                    next_ceil = (st[1] - 0.10) if n >= 2 else min(right_limit - 0.08, t0 + 2.0)
                    search_hi = min(next_ceil, t0 + 2.0)
                    strong_fwd = [
                        lm
                        for lm in line_lms
                        if (t0 + 0.25) <= lm["t"] <= search_hi
                        and (lm["e_db"] >= 8.0 or L[min(n_f - 1, lm["frame"])] >= top - 12.0)
                    ]
                    if strong_fwd:
                        cand_t = max(t0, strong_fwd[0]["t"] - 0.08)
                        if cand_t < et[0] - 0.06 or (n >= 2 and cand_t < st[1] - 0.08):
                            st[0] = cand_t
                            et[0] = max(cand_t + 0.08, et[0])

    # Step 2: Confidence-gated phonetic-class micro-refinement.
    # Neural CTC models (Lyric-Align Large-VI / Wav2Vec2-VN) already place confident word starts
    # within ~15-25ms median accuracy; broad ±95-160ms raw-audio heuristics degrade confident
    # neural onsets on stem bleed/vibrato. Only nudge genuinely low-confidence words (lp <= -3.5)
    # within tight bounds and never crush an adjacent word below 0.11s.
    for k in range(n):
        w_lp = float(word_scores[k]) if (word_scores is not None and k < len(word_scores)) else None
        if w_lp is not None and w_lp > -3.5:
            continue
        cls_id = onset_classes[k]
        cur_t = st[k]
        prev_floor = (st[k - 1] + 0.11) if k > 0 else max(0.0, cur_t - 0.05)
        next_ceil = (st[k + 1] - 0.11) if (k + 1 < n) else max(cur_t + 0.08, et[k] - 0.05)
        if next_ceil <= prev_floor:
            continue

        # 2A. Class 0 (Fricatives/Affricates): preserve brief unvoiced >=3kHz fricative attack up to -40ms
        if cls_id == 0:
            f_cur = max(0, min(n_f - 1, int(round(cur_t / hop_sec))))
            f_lo = max(0, min(f_cur, int(round(max(prev_floor, cur_t - 0.045) / hop_sec))))
            if f_cur > f_lo + 1:
                sib_start = -1
                for fi in range(f_cur - 1, f_lo - 1, -1):
                    if H[fi] >= 0.34 and C[fi] < 0.45 and L[fi] >= top - 34.0:
                        sib_start = fi
                    elif sib_start >= 0:
                        break
                if sib_start >= 0:
                    cand_t = max(prev_floor, cur_t - 0.040, sib_start * hop_sec)
                    if cand_t < cur_t - 0.015:
                        st[k] = cand_t
                        if k > 0 and et[k - 1] > cand_t:
                            et[k - 1] = max(st[k - 1] + 0.08, cand_t)
                        continue

        # 2B. Class 1 (Stops / Plosives): tight ±35ms snap to sharp energy rise (>= 8dB)
        if cls_id == 1:
            stop_cands = [
                lm
                for lm in line_lms
                if "e" in lm["kinds"]
                and lm["e_db"] >= 8.0
                and max(prev_floor, cur_t - 0.035) <= lm["t"] <= min(next_ceil, cur_t + 0.035)
            ]
            if stop_cands:
                best_stop = None
                best_sc = -1e9
                for lm in stop_cands:
                    f = lm["frame"]
                    min_c_pre = float(np.min(C[max(0, f - 5) : min(n_f, f + 3)]))
                    sc = lm["e_db"] * 0.15 + (0.6 if min_c_pre < 0.5 else 0.0) - abs(lm["t"] - cur_t) * 18.0
                    if sc > best_sc:
                        best_sc = sc
                        best_stop = lm
                if best_stop is not None and abs(best_stop["t"] - cur_t) >= 0.015:
                    st[k] = max(prev_floor, min(next_ceil, best_stop["t"]))
                    if k > 0 and et[k - 1] > st[k]:
                        et[k - 1] = max(st[k - 1] + 0.08, st[k])
                    continue

        # 2C. Flat-RMS Legato Pitch-Jump Snap: only on low-confidence boundaries within ±60ms & >= 1.5st jump
        if k > 0:
            fa = max(0, min(n_f - 1, int(round(max(prev_floor, cur_t - 0.06) / hop_sec))))
            fb = max(fa + 1, min(n_f, int(round(min(next_ceil, cur_t + 0.06) / hop_sec))))
            if fb - fa >= 5:
                seg_l = L[fa:fb]
                is_flat_rms = (float(np.max(seg_l)) - float(np.min(seg_l))) < 4.5 and float(np.mean(seg_l)) >= top - 28.0
                if is_flat_rms:
                    p_cands = [
                        lm
                        for lm in line_lms
                        if "p" in lm["kinds"]
                        and lm["p_jump"] >= 1.5
                        and max(prev_floor, cur_t - 0.06) <= lm["t"] <= min(next_ceil, cur_t + 0.06)
                    ]
                    if p_cands:
                        best_p = max(
                            p_cands,
                            key=lambda lm: lm["p_jump"] * 0.45 - abs(lm["t"] - cur_t) * 14.0,
                        )
                        new_t = max(prev_floor, min(next_ceil, best_p["t"]))
                        if abs(new_t - cur_t) >= 0.015:
                            st[k] = new_t
                            et[k - 1] = max(st[k - 1] + 0.08, new_t)

    # Ensure monotonic sanity before returning to existing regularizer
    for k in range(n):
        if k > 0 and st[k] < st[k - 1] + 0.05:
            st[k] = st[k - 1] + 0.05
        if k > 0 and et[k - 1] > st[k]:
            et[k - 1] = max(st[k - 1] + 0.05, st[k])
        if et[k] < st[k] + 0.06:
            et[k] = st[k] + 0.06

    return st, et, onset_classes
