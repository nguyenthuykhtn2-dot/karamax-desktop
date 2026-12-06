#!/usr/bin/env python3
"""
KaraStudio AI (KARAOKE MARK) — Joint Scoring + 2-Pass Viterbi Alignment Refiner.

Replaces disconnected rule-based post-processing (`acoustic_onsets.py` + `beat_grid.py`)
with a unified, globally optimal 2-Pass Viterbi decoder scored by a trained linear model
(`joint_weights.json`, < 10 KB, pure NumPy inference < 5 ms/song) over 84 scale-normalized
features combining:
  A. 24 acoustic vocal features at 100fps (L, P, C, H, M + e/m/p landmarks)
  B. 2 local loudness normalization features (rel_lv, lv_abs)
  C. 36 Vietnamese 4-class onset interactions (fric/stop/son/vow)
  D. 10 CTC 20ms prior, confidence & emission-posterior features
  E. 6 line-context, pause & teacher_priors.json coda-weight features
  F. 6 musical beat-grid features (activated ONLY in Pass 2 when Rayleigh rho > 0.35)

Also provides compact float16 `.npz` feature persistence (~250-400 KB/song) so
`aiSelfLearning.mjs` can archive vocal acoustic features & beat grids permanently
without losing training signals when temporary WAV caches are garbage-collected.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import numpy as np

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from acoustic_onsets import (  # noqa: E402
    classify_vietnamese_onset,
    detect_acoustic_landmarks,
    extract_vocal_acoustic_features,
)
from beat_grid import (  # noqa: E402
    _signed_subdivision_delta,
    compute_circular_phase_lock,
    extract_beat_grid,
)


DEFAULT_WEIGHTS_PATH = _THIS_DIR / "joint_weights.json"
DEFAULT_RHO_THRESHOLD = 0.35
FEATURE_VERSION = 1

# Group sizes -> 24 + 2 + 36 + 10 + 6 + 6 = 84 dimensions
FEATURE_NAMES: List[str] = [
    # Group A: 24 base acoustic features
    "a_is_e",
    "a_is_m",
    "a_is_p",
    "a_e_db",
    "a_m_q",
    "a_p_jump",
    "a_rise_120ms",
    "a_valley_pre",
    "a_valley_post",
    "a_voiced_pre",
    "a_voiced_post",
    "a_voiced_delta",
    "a_h_pre_mean",
    "a_h_pre_max",
    "a_h_at",
    "a_h_post_mean",
    "a_c_min_near",
    "a_c_post_mean",
    "a_l_sustain_post",
    "a_l_pre_mean",
    "a_voiced_run_pre",
    "a_unvoiced_run_pre",
    "a_deep_sil_pre",
    "a_mel_flux_at",
    # Group B: 2 local loudness normalization features
    "b_rel_lv",
    "b_lv_abs",
    # Group C: 4 class one-hot + 4*8 = 32 class interactions (36 total)
    "c_cls0_fric",
    "c_cls1_stop",
    "c_cls2_son",
    "c_cls3_vow",
]
_CLS_INTERACTION_KEYS = (
    "is_e",
    "e_db",
    "m_q",
    "p_jump",
    "h_pre",
    "voiced_pre",
    "valley_pre",
    "c_min",
)
for _c_idx in range(4):
    for _k_name in _CLS_INTERACTION_KEYS:
        FEATURE_NAMES.append(f"c_cls{_c_idx}_x_{_k_name}")

# Group D: 10 CTC 20ms prior & confidence features
FEATURE_NAMES.extend(
    [
        "d_is_ctc_anchor",
        "d_conf_ctc",
        "d_is_unc",
        "d_is_fallback",
        "d_dt_signed",
        "d_abs_dt",
        "d_gauss_30ms",
        "d_gauss_80ms",
        "d_conf_x_abs_dt",
        "d_ctc_post_at",
    ]
)

# Group E: 6 context, pause & teacher_priors features
FEATURE_NAMES.extend(
    [
        "e_is_line_first",
        "e_line_first_x_sil",
        "e_after_long_sustain",
        "e_gap_from_prev",
        "e_coda_weight",
        "e_is_interjection",
    ]
)

# Group F: 6 musical beat-grid features (Pass 2 only when rho > 0.35)
FEATURE_NAMES.extend(
    [
        "f_g0_gauss",
        "f_g0_lin",
        "f_g1_gauss",
        "f_g1_lin",
        "f_unc_x_g1",
        "f_lowconf_x_g1",
    ]
)

NUM_FEATURES = len(FEATURE_NAMES)
assert NUM_FEATURES == 84

_INTERJECTION_WORDS = {
    "ư", "ứ", "ừ", "ử", "ữ", "ự",
    "à", "á", "ả", "ã", "ạ", "a",
    "ơ", "ớ", "ờ", "ở", "ỡ", "ợ",
    "ơi", "ới", "ời", "ô", "ố", "ồ", "ổ", "ỗ", "ộ", "o",
    "ê", "ế", "ề", "ể", "ễ", "ệ",
    "i", "í", "ì", "u", "ú", "ù",
    "la", "lá", "là", "na", "ná", "nà", "ha", "há", "hà", "hơ", "hờ", "hớ",
    "oh", "ooh", "ah", "aah", "eh", "uh", "yeah", "yea", "woah", "whoa", "hmm", "mm",
}

_STOP_CODAS = ("p", "t", "c", "ch")
_NASAL_CODAS = ("m", "n", "ng", "nh")


def _normalize_word_token(word: str) -> str:
    s = unicodedata.normalize("NFC", str(word or "").strip().lower())
    return re.sub(r"^[^\wđ]+|[^\wđ]+$", "", s, flags=re.UNICODE)


def _strip_accents_keep_base(word: str) -> str:
    s = _normalize_word_token(word).replace("đ", "\x01")
    nfd = unicodedata.normalize("NFD", s)
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn").replace("\x01", "đ")


def estimate_teacher_syllable_weight(word: str, teacher_priors: Optional[Dict[str, Any]] = None) -> float:
    """
    Estimate relative syllable duration weight from `teacher_priors.json`
    (`wordWeights` + `codaDurationWeights`), mirroring KaraStudio AI self-learning priors.
    """
    norm = _normalize_word_token(word)
    if not norm:
        return 1.0

    priors = teacher_priors or {}
    word_weights = priors.get("wordWeights") or {}
    if norm in word_weights:
        try:
            val = float(word_weights[norm])
            if math.isfinite(val) and 0.35 <= val <= 2.5:
                return val
        except Exception:
            pass

    coda_weights = priors.get("codaDurationWeights") or {}
    base = _strip_accents_keep_base(norm)
    # Detect foreign/English-like tokens (f, j, w, z or consonant clusters at end)
    if re.search(r"[fjwz]", base) or (len(base) >= 5 and re.search(r"[bcdfghklmnpqrstvxz]{2,}$", base) and not base.endswith(("ng", "nh", "ch"))):
        return float(coda_weights.get("foreign", 1.187))
    if any(base.endswith(c) for c in _STOP_CODAS):
        return float(coda_weights.get("stop", 0.950))
    if any(base.endswith(c) for c in _NASAL_CODAS):
        return float(coda_weights.get("nasal", 1.008))
    return float(coda_weights.get("open", 1.037))


def is_vocal_interjection(word: str) -> bool:
    norm = _normalize_word_token(word)
    if not norm:
        return False
    if "-" in norm:
        parts = [p for p in norm.split("-") if p]
        if len(parts) >= 2 and all(len(p) <= 3 for p in parts):
            return True
    return norm in _INTERJECTION_WORDS


def build_default_weights() -> Dict[str, Any]:
    """
    Safe, conservative hand-initialized prior weights used only if `joint_weights.json`
    is missing. Strongly respects confident CTC anchors while mildly favoring crisp
    acoustic onsets and beat alignment on low-confidence syllables.
    """
    w = np.zeros(NUM_FEATURES, dtype=np.float64)
    idx = {name: i for i, name in enumerate(FEATURE_NAMES)}
    # Acoustic evidence
    w[idx["a_is_e"]] = 0.55
    w[idx["a_is_m"]] = 0.25
    w[idx["a_is_p"]] = 0.25
    w[idx["a_e_db"]] = 0.45
    w[idx["a_m_q"]] = 0.20
    w[idx["a_p_jump"]] = 0.30
    w[idx["a_rise_120ms"]] = 0.35
    w[idx["a_valley_pre"]] = 0.30
    w[idx["a_voiced_delta"]] = 0.25
    w[idx["a_l_sustain_post"]] = 0.25
    w[idx["a_mel_flux_at"]] = 0.20
    w[idx["b_rel_lv"]] = 0.15
    # Class interactions
    w[idx["c_cls0_x_h_pre"]] = 0.40
    w[idx["c_cls1_x_is_e"]] = 0.45
    w[idx["c_cls1_x_e_db"]] = 0.35
    w[idx["c_cls2_x_m_q"]] = 0.25
    w[idx["c_cls3_x_p_jump"]] = 0.30
    # CTC prior (protects high-confidence CTC anchors)
    w[idx["d_is_ctc_anchor"]] = 0.85
    w[idx["d_gauss_30ms"]] = 1.10
    w[idx["d_gauss_80ms"]] = 0.65
    w[idx["d_abs_dt"]] = -0.80
    w[idx["d_conf_x_abs_dt"]] = -2.20
    w[idx["d_ctc_post_at"]] = 0.45
    # Context
    w[idx["e_line_first_x_sil"]] = 0.35
    # Beat grid (Pass 2)
    w[idx["f_g0_gauss"]] = 0.25
    w[idx["f_g0_lin"]] = -0.15
    w[idx["f_g1_gauss"]] = 0.35
    w[idx["f_g1_lin"]] = -0.20
    w[idx["f_unc_x_g1"]] = 0.40
    w[idx["f_lowconf_x_g1"]] = 0.45

    return {
        "version": FEATURE_VERSION,
        "feature_names": list(FEATURE_NAMES),
        "weights": [round(float(x), 6) for x in w],
        "bias": 0.0,
        "viterbi_params": {
            "w_z": 1.0,
            "lambda_sil": 2.4,
            "lambda_near": 12.0,
            "lambda_long": 0.8,
            "lambda_coda_ratio": 0.45,
            "rho_threshold": DEFAULT_RHO_THRESHOLD,
        },
        "source": "default_prior",
    }


def load_joint_weights(weights_path: Optional[Union[Path, str]] = None) -> Optional[Dict[str, Any]]:
    """Load trained `joint_weights.json` if valid and matching feature schema."""
    candidates: List[Path] = []
    if weights_path:
        candidates.append(Path(weights_path))
    env_p = os.environ.get("KARASTUDIO_JOINT_WEIGHTS", "").strip()
    if env_p:
        candidates.append(Path(env_p))
    candidates.append(DEFAULT_WEIGHTS_PATH)

    for p in candidates:
        if p.exists() and p.is_file():
            try:
                data = json.loads(p.read_text(encoding="utf-8-sig"))
                if (
                    isinstance(data, dict)
                    and isinstance(data.get("weights"), list)
                    and len(data["weights"]) == NUM_FEATURES
                    and int(data.get("version", 0)) == FEATURE_VERSION
                ):
                    return data
            except Exception:
                continue
    return None


def resolve_scorer_mode(
    requested_mode: str = "auto",
    weights_path: Optional[Union[Path, str]] = None,
    disable_acoustic_onset: bool = False,
) -> str:
    """
    Resolve effective onset refinement mode with safe production fallback:
      - Env `KARASTUDIO_JOINT_SCORER=0|false|off|rules` forces immediate fallback to legacy `rules`
        (unless `requested_mode == "off"`).
      - `off`: pure CTC output without acoustic rules or beat snapping (Ablation #1).
      - `rules`: legacy `acoustic_onsets.py` + `beat_grid.py` (Ablation #2 / production fallback).
      - `joint`: 2-Pass Joint Scoring Viterbi (uses `joint_weights.json` or built-in prior weights).
      - `auto`: `joint` when valid `joint_weights.json` is available (and acoustic onset enabled),
        otherwise falls back cleanly to `rules`.
    """
    req = str(requested_mode or "auto").strip().lower()
    if req == "off":
        return "off"

    env_flag = os.environ.get("KARASTUDIO_JOINT_SCORER", "").strip().lower()
    if env_flag in ("0", "false", "off", "rules", "legacy"):
        return "rules"

    if req == "rules":
        return "rules"
    if req == "joint":
        return "off" if disable_acoustic_onset else "joint"

    # auto mode
    if disable_acoustic_onset:
        return "rules"
    if load_joint_weights(weights_path) is not None:
        return "joint"
    return "rules"


def load_teacher_priors(priors_path: Optional[Union[Path, str]] = None) -> Dict[str, Any]:
    """Load `teacher_priors.json` from explicit path, env var, or default KaraStudio data dirs."""
    candidates: List[Path] = []
    if priors_path:
        candidates.append(Path(priors_path))
    env_p = os.environ.get("KARASTUDIO_TEACHER_PRIORS", "").strip()
    if env_p:
        candidates.append(Path(env_p))
    appdata = os.environ.get("APPDATA", "").strip()
    if appdata:
        candidates.append(Path(appdata) / "KaraStudioAI_Data" / "learning" / "teacher_priors.json")
    candidates.append(_THIS_DIR / "teacher_priors.json")
    candidates.append(_THIS_DIR.parent.parent / "learning_data" / "teacher_priors.json")

    for p in candidates:
        if p.exists() and p.is_file():
            try:
                data = json.loads(p.read_text(encoding="utf-8-sig"))
                if isinstance(data, dict):
                    return data
            except Exception:
                continue
    return {}


def save_compact_features_npz(
    npz_path: Union[Path, str],
    acoustic_feats: Dict[str, Any],
    beat_grid: Optional[Dict[str, Any]] = None,
    beat_grid_json_path: Optional[Union[Path, str]] = None,
) -> Path:
    """
    Save compact float16 100fps acoustic features (+ optional beat grid) to `<id>_feats.npz`
    (~250-400 KB/song) and optionally write sibling `<id>_beat_grid.json` so training data
    survives temporary WAV cleanup.
    """
    out = Path(npz_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    payload: Dict[str, Any] = {
        "L": np.asarray(acoustic_feats["L"], dtype=np.float16),
        "P": np.asarray(acoustic_feats["P"], dtype=np.float16),
        "C": np.asarray(acoustic_feats["C"], dtype=np.float16),
        "H": np.asarray(acoustic_feats["H"], dtype=np.float16),
        "M": np.asarray(acoustic_feats["M"], dtype=np.float16),
        "top": np.asarray([float(acoustic_feats["top"])], dtype=np.float32),
        "hop_sec": np.asarray([float(acoustic_feats["hop_sec"])], dtype=np.float32),
        "sr": np.asarray([int(acoustic_feats.get("sr", 16000))], dtype=np.int32),
        "duration": np.asarray([float(acoustic_feats.get("duration", 0.0))], dtype=np.float32),
    }
    if beat_grid and beat_grid.get("beats"):
        payload["beats"] = np.asarray(beat_grid["beats"], dtype=np.float32)
        payload["period_sec"] = np.asarray([float(beat_grid.get("periodSec", 0.5))], dtype=np.float32)
        payload["bpm"] = np.asarray([float(beat_grid.get("bpm", 120.0))], dtype=np.float32)
    else:
        payload["beats"] = np.zeros(0, dtype=np.float32)
        payload["period_sec"] = np.asarray([0.5], dtype=np.float32)
        payload["bpm"] = np.asarray([120.0], dtype=np.float32)

    tmp = out.with_suffix(".tmp.npz")
    np.savez_compressed(str(tmp), **payload)
    os.replace(str(tmp), str(out))

    if beat_grid_json_path and beat_grid and beat_grid.get("beats"):
        bg_out = Path(beat_grid_json_path)
        bg_out.parent.mkdir(parents=True, exist_ok=True)
        bg_payload = {
            "bpm": round(float(beat_grid.get("bpm", 120.0)), 2),
            "periodSec": round(float(beat_grid.get("periodSec", 0.5)), 5),
            "fps": float(beat_grid.get("fps", 100.0)),
            "beats": [round(float(b), 4) for b in beat_grid["beats"]],
        }
        bg_tmp = bg_out.with_suffix(".tmp.json")
        bg_tmp.write_text(json.dumps(bg_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(str(bg_tmp), str(bg_out))

    return out


def load_compact_features_npz(
    npz_path: Union[Path, str],
    beat_grid_json_path: Optional[Union[Path, str]] = None,
) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    """Load compact `.npz` features (+ optional sibling `beat_grid.json`) and reconstruct landmarks."""
    p = Path(npz_path)
    with np.load(str(p)) as z:
        L = z["L"].astype(np.float32)
        n_f = int(len(L))
        hop_sec = float(z["hop_sec"][0]) if "hop_sec" in z else 0.01
        sr = int(z["sr"][0]) if "sr" in z else 16000
        top = float(z["top"][0]) if "top" in z else (float(np.percentile(L, 99.0)) if n_f > 0 else -60.0)
        duration = float(z["duration"][0]) if "duration" in z else float(n_f * hop_sec)
        feats: Dict[str, Any] = {
            "L": L,
            "P": z["P"].astype(np.float32),
            "C": z["C"].astype(np.float32),
            "H": z["H"].astype(np.float32),
            "M": z["M"].astype(np.float32),
            "top": top,
            "hop_sec": hop_sec,
            "sr": sr,
            "n_frames": n_f,
            "duration": duration,
        }
        beats_arr = z["beats"] if "beats" in z else np.zeros(0, dtype=np.float32)
        period_val = float(z["period_sec"][0]) if "period_sec" in z else 0.5
        bpm_val = float(z["bpm"][0]) if "bpm" in z else 120.0

    feats["landmarks"] = detect_acoustic_landmarks(feats)

    b_grid: Optional[Dict[str, Any]] = None
    if len(beats_arr) >= 4:
        b_grid = {
            "beats": [round(float(b), 4) for b in beats_arr],
            "periodSec": period_val,
            "bpm": bpm_val,
            "fps": 100.0,
        }
    else:
        bg_candidates: List[Path] = []
        if beat_grid_json_path:
            bg_candidates.append(Path(beat_grid_json_path))
        stem = p.stem
        if stem.endswith("_feats"):
            bg_candidates.append(p.parent / f"{stem[:-6]}_beat_grid.json")
        bg_candidates.append(p.parent / f"{stem}_beat_grid.json")
        bg_candidates.append(p.parent / "beat_grid.json")
        for bg_p in bg_candidates:
            if bg_p.exists() and bg_p.is_file():
                try:
                    raw_bg = json.loads(bg_p.read_text(encoding="utf-8-sig"))
                    if isinstance(raw_bg, dict) and isinstance(raw_bg.get("beats"), list) and len(raw_bg["beats"]) >= 4:
                        b_grid = raw_bg
                        break
                except Exception:
                    continue
    return feats, b_grid


def _precompute_mel_novelty(M: np.ndarray, L: np.ndarray, top: float) -> np.ndarray:
    """Vectorized 24-band Mel spectral novelty curve (100fps)."""
    n = len(L)
    nov = np.zeros(n, dtype=np.float32)
    if n < 10 or M.ndim != 2 or M.shape[0] != n:
        return nov
    # Cumulative sum for O(N) 4-frame pre vs 4-frame post mean difference
    cs = np.vstack([np.zeros((1, M.shape[1]), dtype=np.float32), np.cumsum(M, axis=0, dtype=np.float32)])
    pre_mean = (cs[4 : n - 5] - cs[0 : n - 9]) * 0.25
    post_mean = (cs[9:n] - cs[5 : n - 4]) * 0.25
    norms = np.linalg.norm(post_mean - pre_mean, axis=1).astype(np.float32)
    active = L[4 : n - 5] >= (top - 38.0)
    nov[4 : n - 5] = np.where(active, norms, 0.0)
    return nov


def _precompute_run_lengths(voiced_mask: np.ndarray, hop_sec: float) -> Tuple[np.ndarray, np.ndarray]:
    """Return arrays (voiced_run_pre_sec, unvoiced_run_pre_sec) ending at frame i-1."""
    n = len(voiced_mask)
    v_run = np.zeros(n, dtype=np.float32)
    u_run = np.zeros(n, dtype=np.float32)
    vc = 0
    uc = 0
    for i in range(n):
        v_run[i] = min(0.5, vc * hop_sec)
        u_run[i] = min(0.5, uc * hop_sec)
        if voiced_mask[i]:
            vc += 1
            uc = 0
        else:
            uc += 1
            vc = 0
    return v_run, u_run


def prepare_acoustic_cache(feats: Dict[str, Any]) -> Dict[str, Any]:
    """Attach lightweight precomputed arrays to acoustic_feats for fast O(1) feature lookup."""
    if "_joint_cache" in feats:
        return feats["_joint_cache"]
    L: np.ndarray = feats["L"]
    top = float(feats["top"])
    P: np.ndarray = feats["P"]
    C: np.ndarray = feats["C"]
    H: np.ndarray = feats["H"]
    M: np.ndarray = feats["M"]
    hop_sec = float(feats["hop_sec"])
    voiced_mask = (P > 0.0) & (C >= 0.40) & (L >= top - 38.0)
    v_run, u_run = _precompute_run_lengths(voiced_mask, hop_sec)
    nov = _precompute_mel_novelty(M, L, top)
    landmarks = feats.get("landmarks")
    if landmarks is None:
        landmarks = detect_acoustic_landmarks(feats)
        feats["landmarks"] = landmarks
    lm_times = np.asarray([float(lm["t"]) for lm in landmarks], dtype=np.float64) if landmarks else np.zeros(0, dtype=np.float64)
    cache = {
        "voiced_mask": voiced_mask,
        "v_run": v_run,
        "u_run": u_run,
        "nov": nov,
        "lm_times": lm_times,
        "landmarks": landmarks,
        "L": L,
        "P": P,
        "C": C,
        "H": H,
        "top": top,
        "hop_sec": hop_sec,
        "n_frames": len(L),
        "duration": float(feats.get("duration", len(L) * hop_sec)),
    }
    feats["_joint_cache"] = cache
    return cache


def compute_beat_lock_params(
    lines: Sequence[Dict[str, Any]],
    beat_grid: Optional[Dict[str, Any]],
    rho_threshold: float = DEFAULT_RHO_THRESHOLD,
) -> Dict[str, Any]:
    """
    Compute Rayleigh circular phase concentration for coarse (0.30..0.60s) and fine (0.15..0.30s)
    beat subdivisions using ONLY high-confidence anchor words (`not unc and conf >= 0.65`).
    """
    empty = {
        "active": False,
        "best_rho": 0.0,
        "sub0": 1,
        "rho0": 0.0,
        "phi0": 0.0,
        "r0": 0.0,
        "step0": 0.5,
        "sub1": 2,
        "rho1": 0.0,
        "phi1": 0.0,
        "r1": 0.0,
        "step1": 0.25,
        "beats_arr": np.zeros(0, dtype=np.float64),
    }
    if not beat_grid or not beat_grid.get("beats") or len(beat_grid["beats"]) < 4:
        return empty

    beats_list = [float(b) for b in beat_grid["beats"]]
    beats_arr = np.asarray(beats_list, dtype=np.float64)
    period_sec = float(beat_grid.get("periodSec") or 0.5)

    anchor_times: List[float] = []
    for ln in lines:
        for s in ln.get("syllables") or []:
            conf = float(s.get("confidence", 0.5))
            if (not bool(s.get("unc", False))) and (not bool(s.get("isFallback", False))) and conf >= 0.65:
                anchor_times.append(float(s["startTime"]))

    if len(anchor_times) < 8:
        return empty

    coarse_subs = [sub for sub in (1, 2, 4, 8) if 0.30 <= (period_sec / float(sub)) < 0.60] or [1]
    fine_subs = [sub for sub in (1, 2, 4, 8) if 0.15 <= (period_sec / float(sub)) < 0.30] or [2]

    best0 = (coarse_subs[0], 0.0, 0.0)
    for sub in coarse_subs:
        rho, phi, cnt = compute_circular_phase_lock(beats_list, anchor_times, sub)
        if cnt >= 8 and rho > best0[1]:
            best0 = (sub, rho, phi)

    best1 = (fine_subs[0], 0.0, 0.0)
    for sub in fine_subs:
        rho, phi, cnt = compute_circular_phase_lock(beats_list, anchor_times, sub)
        if cnt >= 8 and rho > best1[1]:
            best1 = (sub, rho, phi)

    best_rho = round(float(max(best0[1], best1[1])), 4)
    if best_rho <= rho_threshold:
        empty["best_rho"] = best_rho
        return empty

    denom = max(1e-6, 1.0 - rho_threshold)
    r0 = max(0.0, min(1.0, (best0[1] - rho_threshold) / max(1e-6, min(0.35, denom))))
    r1 = max(0.0, min(1.0, (best1[1] - rho_threshold) / max(1e-6, min(0.35, denom))))
    return {
        "active": True,
        "best_rho": round(float(best_rho), 4),
        "sub0": int(best0[0]),
        "rho0": float(best0[1]),
        "phi0": float(best0[2]),
        "r0": float(r0),
        "step0": period_sec / float(best0[0]),
        "sub1": int(best1[0]),
        "rho1": float(best1[1]),
        "phi1": float(best1[2]),
        "r1": float(r1),
        "step1": period_sec / float(best1[0]),
        "beats_arr": beats_arr,
    }


def _nearest_subdivision_time(beats_arr: np.ndarray, t: float, sub: int, phi: float) -> Optional[float]:
    d = _signed_subdivision_delta(beats_arr, t, sub, phi)
    if d is None:
        return None
    return float(t + d)


def _longest_silent_gap_sec(L: np.ndarray, top: float, hop_sec: float, t_a: float, t_b: float) -> float:
    if t_b <= t_a + hop_sec:
        return 0.0
    n = len(L)
    fa = max(0, min(n - 1, int(round(t_a / hop_sec))))
    fb = max(fa, min(n, int(round(t_b / hop_sec))))
    if fb <= fa:
        return 0.0
    sil = L[fa:fb] < (top - 18.0)
    best = 0
    cur = 0
    for flag in sil:
        if flag:
            cur += 1
            if cur > best:
                best = cur
        else:
            cur = 0
    return float(best * hop_sec)


def _compute_candidate_feature_vector(
    t_cand: float,
    is_ctc_anchor: bool,
    lm_info: Optional[Dict[str, Any]],
    word_idx: int,
    syll: Dict[str, Any],
    prev_syll: Optional[Dict[str, Any]],
    cls_id: int,
    max_lv_window: float,
    acache: Dict[str, Any],
    teacher_priors: Optional[Dict[str, Any]],
    beat_lock: Optional[Dict[str, Any]],
    ctc_post_score: float = 0.0,
) -> np.ndarray:
    """Compute exact 84-dim normalized feature vector phi(i, k) shared 100% by train & inference."""
    phi = np.zeros(NUM_FEATURES, dtype=np.float64)
    L: np.ndarray = acache["L"]
    C: np.ndarray = acache["C"]
    H: np.ndarray = acache["H"]
    voiced_mask: np.ndarray = acache["voiced_mask"]
    v_run: np.ndarray = acache["v_run"]
    u_run: np.ndarray = acache["u_run"]
    nov: np.ndarray = acache["nov"]
    top: float = float(acache["top"])
    hop_sec: float = float(acache["hop_sec"])
    n_f: int = int(acache["n_frames"])

    f = max(0, min(n_f - 1, int(round(t_cand / hop_sec))))

    def _slice(lo_s: float, hi_s: float) -> Tuple[int, int]:
        a = max(0, min(n_f - 1, int(round((t_cand + lo_s) / hop_sec))))
        b = max(a + 1, min(n_f, int(round((t_cand + hi_s) / hop_sec))))
        return a, b

    # Group A (24 dims)
    kinds = lm_info["kinds"] if lm_info is not None else set()
    is_e = 1.0 if "e" in kinds else 0.0
    is_m = 1.0 if "m" in kinds else 0.0
    is_p = 1.0 if "p" in kinds else 0.0
    e_db = min(3.0, max(0.0, float(lm_info.get("e_db", 0.0)) / 12.0)) if lm_info is not None else 0.0
    m_q = min(2.0, max(0.0, float(lm_info.get("q", 0.0)))) if (lm_info is not None and is_m > 0) else 0.0
    p_jump = min(3.0, max(0.0, float(lm_info.get("p_jump", 0.0)) / 3.0)) if lm_info is not None else 0.0

    a_pre12, b_pre12 = _slice(-0.12, 0.01)
    a_post12, b_post12 = _slice(0.0, 0.12)
    min_pre12 = float(np.min(L[a_pre12:b_pre12]))
    max_post12 = float(np.max(L[a_post12:b_post12]))
    lv_at = float(L[f])

    rise_120 = max(-2.0, min(3.0, (max_post12 - min_pre12) / 12.0))
    valley_pre = max(-2.0, min(3.0, (lv_at - min_pre12) / 12.0))
    valley_post = max(-2.0, min(3.0, (max_post12 - lv_at) / 12.0))

    a_vp, b_vp = _slice(-0.10, -0.02)
    a_vo, b_vo = _slice(0.02, 0.10)
    voiced_pre = float(np.mean(voiced_mask[a_vp:b_vp]))
    voiced_post = float(np.mean(voiced_mask[a_vo:b_vo]))
    voiced_delta = voiced_post - voiced_pre

    a_hp, b_hp = _slice(-0.08, -0.01)
    a_hm, b_hm = _slice(-0.15, -0.01)
    h_pre_mean = min(3.0, float(np.mean(H[a_hp:b_hp])) * 2.5)
    h_pre_max = min(3.0, float(np.max(H[a_hm:b_hm])) * 2.0)
    h_at = min(3.0, float(H[f]) * 2.5)
    h_post_mean = min(3.0, float(np.mean(H[a_vo:b_vo])) * 2.5)

    a_cn, b_cn = _slice(-0.05, 0.03)
    a_cp, b_cp = _slice(0.02, 0.12)
    c_min_near = float(np.min(C[a_cn:b_cn]))
    c_post_mean = float(np.mean(C[a_cp:b_cp]))

    a_ls, b_ls = _slice(0.02, 0.15)
    a_lp, b_lp = _slice(-0.12, -0.02)
    l_sustain_post = max(-3.0, min(2.0, (float(np.mean(L[a_ls:b_ls])) - (top - 25.0)) / 10.0))
    l_pre_mean = max(-3.0, min(2.0, (float(np.mean(L[a_lp:b_lp])) - (top - 25.0)) / 10.0))

    voiced_run_pre = float(v_run[f]) / 0.5
    unvoiced_run_pre = float(u_run[f]) / 0.5

    a_ds, b_ds = _slice(-0.25, -0.05)
    deep_sil_pre = float(np.mean(L[a_ds:b_ds] < (top - 30.0)))
    mel_flux_at = min(3.0, float(nov[f]) / 6.0)

    phi[0:24] = [
        is_e, is_m, is_p, e_db, m_q, p_jump,
        rise_120, valley_pre, valley_post,
        voiced_pre, voiced_post, voiced_delta,
        h_pre_mean, h_pre_max, h_at, h_post_mean,
        c_min_near, c_post_mean,
        l_sustain_post, l_pre_mean,
        voiced_run_pre, unvoiced_run_pre,
        deep_sil_pre, mel_flux_at,
    ]

    # Group B (2 dims): Local loudness normalization
    rel_lv = max(-3.0, min(0.0, (lv_at - max_lv_window) / 10.0))
    lv_abs = max(-3.0, min(2.0, (lv_at - (top - 15.0)) / 10.0))
    phi[24] = rel_lv
    phi[25] = lv_abs

    # Group C (36 dims): 4-class one-hot + 4*8 interactions
    c_clamped = max(0, min(3, int(cls_id)))
    phi[26 + c_clamped] = 1.0
    disc8 = (is_e, e_db, m_q, p_jump, h_pre_mean, voiced_pre, valley_pre, c_min_near)
    base_c = 30 + c_clamped * 8
    for j, val in enumerate(disc8):
        phi[base_c + j] = val

    # Group D (10 dims): CTC 20ms prior & confidence
    t_ctc = float(syll["startTime"])
    conf_ctc = max(0.0, min(1.0, float(syll.get("confidence", 0.5))))
    is_unc = 1.0 if bool(syll.get("unc", False)) else 0.0
    is_fb = 1.0 if bool(syll.get("isFallback", False)) else 0.0
    dt = t_cand - t_ctc
    dt_norm = max(-3.0, min(3.0, dt / 0.15))
    abs_dt_norm = min(3.0, abs(dt) / 0.15)
    g30 = math.exp(-0.5 * (dt / 0.030) ** 2)
    g80 = math.exp(-0.5 * (dt / 0.080) ** 2)
    phi[62:72] = [
        1.0 if is_ctc_anchor else 0.0,
        conf_ctc,
        is_unc,
        is_fb,
        dt_norm,
        abs_dt_norm,
        g30,
        g80,
        conf_ctc * abs_dt_norm,
        max(-3.0, min(3.0, float(ctc_post_score))),
    ]

    # Group E (6 dims): Context, pause & teacher_priors
    is_first = 1.0 if word_idx == 0 else 0.0
    after_long = 0.0
    gap_prev = 0.0
    if prev_syll is not None:
        prev_st = float(prev_syll["startTime"])
        prev_et = float(prev_syll.get("endTime", prev_st + 0.2))
        if (prev_et - prev_st) >= 0.70 or voiced_run_pre >= 0.85:
            after_long = 1.0
        gap_prev = min(2.0, _longest_silent_gap_sec(L, top, hop_sec, prev_st, t_cand) / 0.5)
    coda_w = estimate_teacher_syllable_weight(str(syll.get("text") or ""), teacher_priors) - 1.0
    is_interj = 1.0 if is_vocal_interjection(str(syll.get("text") or "")) else 0.0
    phi[72:78] = [
        is_first,
        is_first * deep_sil_pre,
        after_long,
        gap_prev,
        max(-1.0, min(1.5, coda_w)),
        is_interj,
    ]

    # Group F (6 dims): Beat grid features (Pass 2 only when active)
    if beat_lock is not None and beat_lock.get("active"):
        beats_arr = beat_lock["beats_arr"]
        d0 = _signed_subdivision_delta(beats_arr, t_cand, int(beat_lock["sub0"]), float(beat_lock["phi0"]))
        d1 = _signed_subdivision_delta(beats_arr, t_cand, int(beat_lock["sub1"]), float(beat_lock["phi1"]))
        r0 = float(beat_lock["r0"])
        r1 = float(beat_lock["r1"])
        step0 = max(1e-4, float(beat_lock["step0"]))
        step1 = max(1e-4, float(beat_lock["step1"]))

        g0_gauss = r0 * math.exp(-0.5 * (d0 / 0.020) ** 2) if d0 is not None else 0.0
        g0_lin = r0 * min(1.0, abs(d0) / (step0 * 0.5)) if d0 is not None else 0.0
        g1_gauss = r1 * math.exp(-0.5 * (d1 / 0.020) ** 2) if d1 is not None else 0.0
        g1_lin = r1 * min(1.0, abs(d1) / (step1 * 0.5)) if d1 is not None else 0.0
        phi[78:84] = [
            g0_gauss,
            g0_lin,
            g1_gauss,
            g1_lin,
            is_unc * g1_gauss,
            (1.0 - conf_ctc) * g1_gauss,
        ]

    return phi


def extract_joint_candidates_and_features(
    syllables: Sequence[Dict[str, Any]],
    acoustic_feats: Dict[str, Any],
    teacher_priors: Optional[Dict[str, Any]] = None,
    beat_lock: Optional[Dict[str, Any]] = None,
    line_floor_sec: float = 0.0,
    line_ceil_sec: Optional[float] = None,
    ctc_emissions: Optional[Dict[str, Any]] = None,
) -> List[List[Dict[str, Any]]]:
    """
    Generate adaptive candidate onset set C_i and 84-dim joint feature vectors phi(i, k)
    for every syllable i in a line. Shared 100% between training and runtime inference.
    """
    n = len(syllables)
    if n == 0:
        return []

    acache = prepare_acoustic_cache(acoustic_feats)
    L: np.ndarray = acache["L"]
    C: np.ndarray = acache["C"]
    H: np.ndarray = acache["H"]
    top: float = float(acache["top"])
    hop_sec: float = float(acache["hop_sec"])
    n_f: int = int(acache["n_frames"])
    duration: float = float(acache["duration"])
    landmarks: List[Dict[str, Any]] = acache["landmarks"]
    lm_times: np.ndarray = acache["lm_times"]

    ceil_eff = min(duration, float(line_ceil_sec)) if line_ceil_sec is not None else duration

    # Local max loudness in line window for rel_lv volume invariance
    st_all = [float(s["startTime"]) for s in syllables]
    et_all = [float(s.get("endTime", float(s["startTime"]) + 0.15)) for s in syllables]
    f_w0 = max(0, min(n_f - 1, int(round((min(st_all) - 0.35) / hop_sec))))
    f_w1 = max(f_w0 + 1, min(n_f, int(round((max(et_all) + 0.35) / hop_sec))))
    max_lv_window = float(np.max(L[f_w0:f_w1])) if f_w1 > f_w0 else top

    # Pre-find confident neighbor indices for weak-word search bounds
    conf_indices = [
        idx
        for idx, s in enumerate(syllables)
        if (not bool(s.get("unc", False)))
        and (not bool(s.get("isFallback", False)))
        and float(s.get("confidence", 0.5)) >= 0.65
    ]

    # Optional CTC emission log-posterior helper (20ms frames)
    em_mat = None
    em_frame_sec = 0.02
    em_offset = 0.0
    em_vocab = None
    em_tok_fn = None
    if isinstance(ctc_emissions, dict) and ctc_emissions.get("emission") is not None:
        em_mat = ctc_emissions["emission"]
        em_frame_sec = float(ctc_emissions.get("frame_sec", 0.02))
        em_offset = float(ctc_emissions.get("offset_sec", 0.0))
        em_vocab = ctc_emissions.get("vocab")
        em_tok_fn = ctc_emissions.get("tokenizer_fn")

    def _ctc_post_at(t_sec: float, first_tid: Optional[int]) -> float:
        if em_mat is None or first_tid is None:
            return 0.0
        fi0 = int(round((t_sec - em_offset) / max(1e-4, em_frame_sec)))
        fi1 = int(round((t_sec + 0.06 - em_offset) / max(1e-4, em_frame_sec)))
        n_em = em_mat.shape[0]
        if fi1 <= 0 or fi0 >= n_em:
            return 0.0
        fi0 = max(0, min(n_em - 1, fi0))
        fi1 = max(fi0 + 1, min(n_em, fi1))
        try:
            vals = em_mat[fi0:fi1, first_tid]
            mean_lp = float(vals.mean().item()) if hasattr(vals, "mean") else float(np.mean(vals))
            # Center around -4.0 so higher posterior gives positive value in [-3, +2]
            return max(-3.0, min(2.0, (mean_lp + 4.0) / 3.0))
        except Exception:
            return 0.0

    all_cands: List[List[Dict[str, Any]]] = []
    for i, s in enumerate(syllables):
        t_ctc = float(s["startTime"])
        conf = float(s.get("confidence", 0.5))
        is_unc = bool(s.get("unc", False))
        is_fb = bool(s.get("isFallback", False))
        cls_id = int(s["onsetClass"]) if "onsetClass" in s and s["onsetClass"] is not None else classify_vietnamese_onset(str(s.get("text") or ""))

        # Adaptive search window per spec section 2.1
        if (not is_unc) and (not is_fb) and conf >= 0.75:
            win_back, win_fwd = 0.10, 0.08
        elif (not is_fb) and conf >= 0.40:
            win_back, win_fwd = 0.20, 0.25
        else:
            prev_anc = max((c_i for c_i in conf_indices if c_i < i), default=-1)
            next_anc = min((c_i for c_i in conf_indices if c_i > i), default=-1)
            max_back = (t_ctc - float(syllables[prev_anc]["startTime"]) - 0.04) if prev_anc >= 0 else 0.50
            max_fwd = (float(syllables[next_anc]["startTime"]) - t_ctc - 0.04) if next_anc >= 0 else 0.80
            win_back = max(0.10, min(0.50, max_back))
            win_fwd = max(0.10, min(0.80, max_fwd))

        lo_t = max(line_floor_sec, t_ctc - win_back)
        hi_t = min(ceil_eff, t_ctc + win_fwd)

        first_tid: Optional[int] = None
        if em_mat is not None and em_vocab is not None and em_tok_fn is not None:
            try:
                tids = em_tok_fn(str(s.get("text") or ""), em_vocab)
                if tids:
                    first_tid = int(tids[0])
            except Exception:
                first_tid = None

        # Gather raw candidate timestamps: (t, is_anchor, lm_info)
        raw_pts: List[Tuple[float, bool, Optional[Dict[str, Any]]]] = []

        # 1. Always include exact CTC anchor (attach closest landmark within 15ms if present)
        near_lm = None
        if len(lm_times) > 0:
            idx_l = int(np.searchsorted(lm_times, lo_t, side="left"))
            idx_r = int(np.searchsorted(lm_times, hi_t, side="right"))
            best_d = 0.015
            for li in range(idx_l, idx_r):
                lm = landmarks[li]
                d_anc = abs(float(lm["t"]) - t_ctc)
                if d_anc <= best_d:
                    best_d = d_anc
                    near_lm = lm
            raw_pts.append((t_ctc, True, near_lm))

            # 2. Acoustic landmarks inside adaptive window
            for li in range(idx_l, idx_r):
                lm = landmarks[li]
                t_lm = float(lm["t"])
                if abs(t_lm - t_ctc) > 0.012:
                    raw_pts.append((t_lm, False, lm))
        else:
            raw_pts.append((t_ctc, True, None))

        # 3. Extra sibilant attack candidate for Class 0 (fricatives)
        if cls_id == 0:
            f_cur = max(0, min(n_f - 1, int(round(t_ctc / hop_sec))))
            f_lo = max(0, min(f_cur, int(round(max(lo_t, t_ctc - 0.10) / hop_sec))))
            f_hi = max(f_lo, min(f_cur, int(round((t_ctc - 0.02) / hop_sec))))
            sib_fi = -1
            for fi in range(f_hi, f_lo - 1, -1):
                if float(H[fi]) >= 0.15 and float(C[fi]) < 0.50 and float(L[fi]) >= top - 36.0:
                    sib_fi = fi
                elif sib_fi >= 0:
                    break
            if sib_fi >= 0:
                t_sib = float(sib_fi * hop_sec)
                if lo_t <= t_sib <= hi_t and abs(t_sib - t_ctc) > 0.012:
                    raw_pts.append((t_sib, False, None))

        # 4. Beat-subdivision candidates in Pass 2 when Rayleigh rho > 0.35
        if beat_lock is not None and beat_lock.get("active"):
            beats_arr = beat_lock["beats_arr"]
            for sub_k, phi_k in ((int(beat_lock["sub0"]), float(beat_lock["phi0"])), (int(beat_lock["sub1"]), float(beat_lock["phi1"]))):
                t_b = _nearest_subdivision_time(beats_arr, t_ctc, sub_k, phi_k)
                if t_b is not None and lo_t <= t_b <= hi_t and abs(t_b - t_ctc) > 0.010:
                    # Keep beat snap tight for high-conf words
                    if (not is_unc) and conf >= 0.75 and abs(t_b - t_ctc) > 0.045:
                        continue
                    raw_pts.append((t_b, False, None))

        # Deduplicate non-anchor candidates within 12ms (keep anchor intact)
        raw_pts.sort(key=lambda item: (item[0], 0 if item[1] else 1))
        deduped: List[Tuple[float, bool, Optional[Dict[str, Any]]]] = []
        for pt in raw_pts:
            if not deduped:
                deduped.append(pt)
                continue
            prev_pt = deduped[-1]
            if abs(pt[0] - prev_pt[0]) <= 0.012:
                if pt[1] and not prev_pt[1]:
                    deduped[-1] = pt
                elif (not prev_pt[1]) and prev_pt[2] is None and pt[2] is not None:
                    deduped[-1] = pt
            else:
                deduped.append(pt)

        # Cap candidates per word to <= 16 (keep anchor + closest/strongest)
        if len(deduped) > 16:
            anchors = [pt for pt in deduped if pt[1]]
            others = [pt for pt in deduped if not pt[1]]
            others.sort(key=lambda pt: abs(pt[0] - t_ctc))
            deduped = sorted(anchors + others[: 16 - len(anchors)], key=lambda pt: pt[0])

        prev_syll = syllables[i - 1] if i > 0 else None
        word_cands: List[Dict[str, Any]] = []
        for t_c, is_anc, lm_obj in deduped:
            f_c = max(0, min(n_f - 1, int(round(t_c / hop_sec))))
            f_c_end = max(f_c + 1, min(n_f, int(round((t_c + 0.08) / hop_sec))))
            is_sil = bool(float(np.max(L[f_c:f_c_end])) < top - 30.0)
            c_post = _ctc_post_at(t_c, first_tid)
            feat_vec = _compute_candidate_feature_vector(
                t_cand=t_c,
                is_ctc_anchor=is_anc,
                lm_info=lm_obj,
                word_idx=i,
                syll=s,
                prev_syll=prev_syll,
                cls_id=cls_id,
                max_lv_window=max_lv_window,
                acache=acache,
                teacher_priors=teacher_priors,
                beat_lock=beat_lock,
                ctc_post_score=c_post,
            )
            word_cands.append(
                {
                    "t": float(t_c),
                    "is_ctc_anchor": bool(is_anc),
                    "is_silent": is_sil,
                    "phi": feat_vec,
                    "cls_id": cls_id,
                }
            )
        all_cands.append(word_cands)

    return all_cands


def _decode_line_viterbi(
    syllables: Sequence[Dict[str, Any]],
    cands_per_word: List[List[Dict[str, Any]]],
    w_vec: np.ndarray,
    bias: float,
    v_params: Dict[str, Any],
    teacher_priors: Optional[Dict[str, Any]] = None,
) -> List[int]:
    """
    Globally optimal Viterbi DP across all N syllables of a line minimizing:
      E(k_0..k_{N-1}) = sum_i (-w_z * z(i, k_i) + lambda_sil * I[silent]) + sum_{i>=1} Psi(i, t_{i-1}, t_i)
    Returns list of chosen candidate indices [k_0, ..., k_{N-1}].
    """
    n = len(syllables)
    if n == 0:
        return []

    w_z = float(v_params.get("w_z", 1.0))
    lambda_sil = float(v_params.get("lambda_sil", 2.4))
    lambda_near = float(v_params.get("lambda_near", 12.0))
    lambda_long = float(v_params.get("lambda_long", 0.8))
    lambda_coda = float(v_params.get("lambda_coda_ratio", 0.45))

    # Compute local median IOI from CTC spans for adaptive monotonic bounds
    iois = [
        max(0.05, float(syllables[i]["startTime"]) - float(syllables[i - 1]["startTime"]))
        for i in range(1, n)
    ]
    med_ioi = float(np.median(iois)) if iois else 0.25
    delta_min = min(0.09, max(0.045, 0.40 * med_ioi))
    delta_near = min(0.14, max(delta_min + 0.02, 0.65 * med_ioi))

    coda_w = [estimate_teacher_syllable_weight(str(s.get("text") or ""), teacher_priors) for s in syllables]
    is_weak = [bool(s.get("unc", False)) or float(s.get("confidence", 0.5)) < 0.55 for s in syllables]

    # Node unary costs
    unary: List[np.ndarray] = []
    for i in range(n):
        cands = cands_per_word[i]
        m = len(cands)
        costs = np.empty(m, dtype=np.float64)
        for k, c in enumerate(cands):
            z = float(np.dot(w_vec, c["phi"]) + bias)
            sil_pen = lambda_sil if (c["is_silent"] and not c["is_ctc_anchor"]) else 0.0
            costs[k] = -w_z * z + sil_pen
        unary.append(costs)

    dp: List[np.ndarray] = [unary[0].copy()]
    back: List[np.ndarray] = [np.full(len(cands_per_word[0]), -1, dtype=np.int32)]

    INF = 1e12
    for i in range(1, n):
        cur_cands = cands_per_word[i]
        prev_cands = cands_per_word[i - 1]
        m_cur = len(cur_cands)
        m_prev = len(prev_cands)
        cur_dp = np.full(m_cur, INF, dtype=np.float64)
        cur_bp = np.zeros(m_cur, dtype=np.int32)

        prev_dp = dp[i - 1]
        both_weak = is_weak[i - 1] and is_weak[i]
        exp_dt = max(0.08, med_ioi * (coda_w[i - 1] / max(0.35, 0.5 * (coda_w[i - 1] + coda_w[i]))))

        for k in range(m_cur):
            t_k = cur_cands[k]["t"]
            best_val = INF
            best_p = 0
            for p in range(m_prev):
                if prev_dp[p] >= INF * 0.5:
                    continue
                dt = t_k - prev_cands[p]["t"]
                if dt < delta_min:
                    continue
                trans = 0.0
                if dt < delta_near:
                    trans += lambda_near * (delta_near - dt)
                if dt > 2.0:
                    trans += lambda_long * (dt - 2.0)
                if both_weak and lambda_coda > 0.0:
                    trans += lambda_coda * abs(math.log(max(0.05, dt) / exp_dt))
                cand_val = prev_dp[p] + trans + unary[i][k]
                if cand_val < best_val:
                    best_val = cand_val
                    best_p = p
            cur_dp[k] = best_val
            cur_bp[k] = best_p

        # Fallback safeguard if every candidate violated strict delta_min (e.g. crushed CTC input)
        if float(np.min(cur_dp)) >= INF * 0.5:
            best_prev = int(np.argmin(prev_dp))
            anc_k = next((idx for idx, c in enumerate(cur_cands) if c["is_ctc_anchor"]), 0)
            cur_dp[anc_k] = prev_dp[best_prev] + unary[i][anc_k]
            cur_bp[anc_k] = best_prev

        dp.append(cur_dp)
        back.append(cur_bp)

    chosen = [0] * n
    chosen[n - 1] = int(np.argmin(dp[n - 1]))
    for i in range(n - 2, -1, -1):
        chosen[i] = int(back[i + 1][chosen[i + 1]])
    return chosen


def _apply_chosen_starts_to_line(
    line_obj: Dict[str, Any],
    chosen_starts: List[float],
    next_line_start: float,
    rho_val: float,
    beat_active: bool,
) -> Dict[str, Any]:
    """Update a line's syllables cleanly while enforcing monotonic durations and endTime coherence."""
    new_ln = dict(line_obj)
    new_ln["beatLockRho"] = round(float(rho_val), 3)
    new_ln["jointScored"] = True
    sylls = [dict(s) for s in (line_obj.get("syllables") or [])]
    n = len(sylls)
    if n == 0 or len(chosen_starts) != n:
        return new_ln

    for k in range(n):
        orig_t = float(sylls[k]["startTime"])
        new_t = round(float(chosen_starts[k]), 3)
        if k > 0 and new_t < float(sylls[k - 1]["startTime"]) + 0.045:
            new_t = round(float(sylls[k - 1]["startTime"]) + 0.045, 3)
        sylls[k]["startTime"] = new_t
        sylls[k]["jointDeltaMs"] = round((new_t - orig_t) * 1000.0, 1)
        if beat_active and abs(new_t - orig_t) >= 0.008:
            sylls[k]["beatSnapped"] = True
        else:
            sylls[k].setdefault("beatSnapped", False)

    for k in range(n):
        st_k = float(sylls[k]["startTime"])
        et_k = float(sylls[k].get("endTime", st_k + 0.15))
        if k + 1 < n:
            nxt_st = float(sylls[k + 1]["startTime"])
            if et_k > nxt_st:
                et_k = nxt_st
            elif et_k < st_k + 0.05:
                et_k = min(nxt_st, st_k + 0.06)
        else:
            if et_k > next_line_start - 0.02:
                et_k = max(st_k + 0.06, next_line_start - 0.02)
            if et_k < st_k + 0.06:
                et_k = st_k + 0.06
        sylls[k]["endTime"] = round(et_k, 3)
        sylls[k]["durationCs"] = max(5, int(round((sylls[k]["endTime"] - st_k) * 100.0)))

    new_ln["syllables"] = sylls
    new_ln["startTime"] = sylls[0]["startTime"]
    new_ln["endTime"] = sylls[-1]["endTime"]
    return new_ln


def refine_lines_joint_viterbi(
    lines: List[Dict[str, Any]],
    acoustic_feats: Optional[Dict[str, Any]],
    beat_grid: Optional[Dict[str, Any]] = None,
    teacher_priors: Optional[Dict[str, Any]] = None,
    weights: Optional[Dict[str, Any]] = None,
    ctc_emissions: Optional[Dict[str, Any]] = None,
    enable_pass2_beat: bool = True,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """
    2-Pass Joint Scoring Viterbi Refinement over all lines in a song:
      - Pass 1 (beat features disabled): globally optimizes CTC + 100fps acoustics + 4-class VN onsets.
      - Rayleigh phase lock check on Pass-1 high-confidence anchors.
      - Pass 2 (ONLY if enable_pass2_beat and rho > rho_threshold): re-runs Viterbi with 6 beat features.
    Returns `(refined_lines, meta_stats)`.
    """
    if not lines or acoustic_feats is None:
        return lines, {"applied": False, "reason": "missing_inputs", "rho": 0.0, "pass2Used": False}

    w_obj = weights or load_joint_weights() or build_default_weights()
    w_vec = np.asarray(w_obj["weights"], dtype=np.float64)
    bias = float(w_obj.get("bias", 0.0))
    v_params = dict(w_obj.get("viterbi_params") or {})
    rho_threshold = float(v_params.get("rho_threshold", DEFAULT_RHO_THRESHOLD))
    priors = teacher_priors if teacher_priors is not None else load_teacher_priors()

    if len(w_vec) != NUM_FEATURES:
        return lines, {"applied": False, "reason": "weight_dim_mismatch", "rho": 0.0, "pass2Used": False}

    # Precompute acoustic cache once per song
    acache = prepare_acoustic_cache(acoustic_feats)
    duration = float(acache["duration"])

    # --- Pass 1: Joint Viterbi without beat grid ---
    pass1_lines: List[Dict[str, Any]] = []
    pass1_shifted = 0
    total_words = 0

    for li, ln in enumerate(lines):
        sylls = ln.get("syllables") or []
        if not sylls:
            pass1_lines.append(dict(ln))
            continue
        prev_end = float(pass1_lines[-1]["endTime"]) if (pass1_lines and pass1_lines[-1].get("endTime") is not None) else 0.0
        next_st = (
            float(lines[li + 1]["startTime"])
            if (li + 1 < len(lines) and lines[li + 1].get("startTime") is not None)
            else duration
        )
        cands = extract_joint_candidates_and_features(
            syllables=sylls,
            acoustic_feats=acoustic_feats,
            teacher_priors=priors,
            beat_lock=None,
            line_floor_sec=max(0.0, prev_end - 0.05),
            line_ceil_sec=min(duration, next_st),
            ctc_emissions=ctc_emissions,
        )
        chosen_idx = _decode_line_viterbi(sylls, cands, w_vec, bias, v_params, teacher_priors=priors)
        chosen_starts = [cands[k][chosen_idx[k]]["t"] for k in range(len(sylls))]
        for k, s in enumerate(sylls):
            total_words += 1
            if abs(chosen_starts[k] - float(s["startTime"])) >= 0.008:
                pass1_shifted += 1
        pass1_lines.append(_apply_chosen_starts_to_line(ln, chosen_starts, next_st, rho_val=0.0, beat_active=False))

    # --- Compute Rayleigh phase lock from Pass-1 anchors ---
    beat_lock = compute_beat_lock_params(pass1_lines, beat_grid, rho_threshold=rho_threshold) if enable_pass2_beat else {"active": False, "best_rho": 0.0}
    rho_val = float(beat_lock.get("best_rho", 0.0))

    if not beat_lock.get("active", False):
        for ln in pass1_lines:
            ln["beatLockRho"] = round(rho_val, 3)
        return pass1_lines, {
            "applied": True,
            "source": str(w_obj.get("source", "trained")),
            "totalWords": total_words,
            "shiftedWords": pass1_shifted,
            "rho": round(rho_val, 4),
            "pass2Used": False,
        }

    # --- Pass 2: Global Joint Viterbi WITH 6 beat-grid features ---
    pass2_lines: List[Dict[str, Any]] = []
    pass2_shifted = 0
    for li, ln in enumerate(lines):
        # Preserve original CTC timestamps/confidences as anchors so Pass 2 optimizes CTC + Acoustics + Beat jointly!
        sylls = ln.get("syllables") or []
        if not sylls:
            pass2_lines.append(dict(ln))
            continue
        prev_end = float(pass2_lines[-1]["endTime"]) if (pass2_lines and pass2_lines[-1].get("endTime") is not None) else 0.0
        next_st = (
            float(lines[li + 1]["startTime"])
            if (li + 1 < len(lines) and lines[li + 1].get("startTime") is not None)
            else duration
        )
        cands = extract_joint_candidates_and_features(
            syllables=sylls,
            acoustic_feats=acoustic_feats,
            teacher_priors=priors,
            beat_lock=beat_lock,
            line_floor_sec=max(0.0, prev_end - 0.05),
            line_ceil_sec=min(duration, next_st),
            ctc_emissions=ctc_emissions,
        )
        chosen_idx = _decode_line_viterbi(sylls, cands, w_vec, bias, v_params, teacher_priors=priors)
        chosen_starts = [cands[k][chosen_idx[k]]["t"] for k in range(len(sylls))]
        for k, s in enumerate(sylls):
            if abs(chosen_starts[k] - float(s["startTime"])) >= 0.008:
                pass2_shifted += 1
        pass2_lines.append(_apply_chosen_starts_to_line(ln, chosen_starts, next_st, rho_val=rho_val, beat_active=True))

    return pass2_lines, {
        "applied": True,
        "source": str(w_obj.get("source", "trained")),
        "totalWords": total_words,
        "shiftedWords": pass2_shifted,
        "rho": round(rho_val, 4),
        "pass2Used": True,
        "sub0": int(beat_lock["sub0"]),
        "sub1": int(beat_lock["sub1"]),
    }


def extract_and_save_compact_features(
    vocals_path: Union[Path, str],
    out_npz_path: Union[Path, str],
    beat_audio_path: Optional[Union[Path, str]] = None,
    beat_grid_in_path: Optional[Union[Path, str]] = None,
    beat_grid_out_path: Optional[Union[Path, str]] = None,
) -> Dict[str, Any]:
    """Extract 100fps vocal features (+ beat grid) and persist `<id>_feats.npz` + `<id>_beat_grid.json`."""
    from ctc_common import load_audio_mono_16k

    audio_16k = load_audio_mono_16k(Path(vocals_path))
    feats = extract_vocal_acoustic_features(audio_16k, sr=16000)

    b_grid: Optional[Dict[str, Any]] = None
    if beat_grid_in_path and Path(beat_grid_in_path).exists():
        try:
            raw_bg = json.loads(Path(beat_grid_in_path).read_text(encoding="utf-8-sig"))
            if isinstance(raw_bg, dict) and raw_bg.get("beats"):
                b_grid = raw_bg
        except Exception:
            b_grid = None

    if b_grid is None and beat_audio_path and Path(beat_audio_path).exists():
        try:
            b_grid = extract_beat_grid(beat_audio_path)
        except Exception:
            b_grid = None

    out_p = save_compact_features_npz(
        out_npz_path,
        feats,
        beat_grid=b_grid,
        beat_grid_json_path=beat_grid_out_path,
    )
    bg_written = bool(beat_grid_out_path and Path(beat_grid_out_path).exists())
    return {
        "status": "success",
        "npz": str(out_p),
        "sizeBytes": out_p.stat().st_size,
        "beatGridJson": str(beat_grid_out_path) if bg_written else None,
        "beatGridSizeBytes": Path(beat_grid_out_path).stat().st_size if bg_written else 0,
        "frames": int(feats["n_frames"]),
        "durationSec": round(float(feats.get("duration", 0.0)), 3),
        "beats": len((b_grid or {}).get("beats") or []),
        "bpm": round(float((b_grid or {}).get("bpm", 0.0)), 2) if b_grid else 0.0,
    }


def main() -> int:
    """CLI utility for compact `.npz` + `beat_grid.json` feature extraction (invoked by `aiSelfLearning.mjs`)."""
    parser = argparse.ArgumentParser(description="KaraStudio AI — Joint Scorer & Compact Feature Extractor")
    parser.add_argument("--extract-npz", required=True, help="Output path for compact <song>_feats.npz")
    parser.add_argument("--vocals", required=True, help="Path to isolated vocals WAV/FLAC")
    parser.add_argument("--beat-audio", default=None, help="Optional original mix/beat audio path for Ellis beat grid")
    parser.add_argument("--beat-grid-in", default=None, help="Optional precomputed beat_grid.json to reuse")
    parser.add_argument("--beat-grid-out", default=None, help="Optional output path for persistent <song>_beat_grid.json")
    args = parser.parse_args()

    res = extract_and_save_compact_features(
        vocals_path=args.vocals,
        out_npz_path=args.extract_npz,
        beat_audio_path=args.beat_audio,
        beat_grid_in_path=args.beat_grid_in,
        beat_grid_out_path=args.beat_grid_out,
    )
    print(json.dumps(res, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
