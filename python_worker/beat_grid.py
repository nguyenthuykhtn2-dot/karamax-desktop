#!/usr/bin/env python3
"""
KaraStudio AI — Phase 2 (Area 2): Musical Beat-Grid Extraction & Soft Subdivision Snapping.
Computes a 40-band Mel log-flux onset envelope (30-8000 Hz, 100fps) from original mix/beat audio,
runs Ellis DP beat tracking (40-240 BPM with log-normal tempo prior centered at 120 BPM),
measures circular phase concentration `rho` on high-confidence CTC words, and softly pulls
low-confidence/jittery words onto valid musical subdivisions ONLY when `rho > 0.35`.
"""

from __future__ import annotations

import json
import math
import os
from math import gcd
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np


def _build_mel_bank_40(sr: int = 22050, n_fft: int = 1024, n_mels: int = 40, fmin: float = 30.0, fmax: float = 8000.0) -> np.ndarray:
    """Pure-NumPy 40-band Mel triangular filterbank (30-8000 Hz)."""
    n_bins = n_fft // 2 + 1
    fmax_eff = min(float(fmax), 0.5 * float(sr) - 1.0)

    def hz_to_mel(hz: float) -> float:
        return 2595.0 * math.log10(1.0 + hz / 700.0)

    def mel_to_hz(mel: float) -> float:
        return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)

    mels = np.linspace(hz_to_mel(fmin), hz_to_mel(fmax_eff), n_mels + 2, dtype=np.float64)
    hz_pts = np.array([mel_to_hz(m) for m in mels], dtype=np.float64)
    freqs = np.linspace(0.0, 0.5 * float(sr), n_bins, dtype=np.float64)

    fb = np.zeros((n_mels, n_bins), dtype=np.float32)
    for m in range(n_mels):
        fl, fc, fr = hz_pts[m], hz_pts[m + 1], hz_pts[m + 2]
        if fc <= fl or fr <= fc:
            continue
        up = (freqs - fl) / (fc - fl)
        dn = (fr - freqs) / (fr - fc)
        fb[m] = np.maximum(0.0, np.minimum(up, dn)).astype(np.float32)
    return fb


def load_audio_mono_22k(audio_path: Union[Path, str], target_sr: int = 22050) -> Tuple[np.ndarray, int]:
    """Load WAV/FLAC/MP3 audio as mono 22050Hz float32 (via soundfile, with FFmpeg fallback)."""
    import soundfile as sf
    from scipy.signal import resample_poly

    p = Path(audio_path)
    try:
        audio, sr = sf.read(str(p), dtype="float32")
    except Exception:
        # Fallback to FFmpeg pipe for MP4/M4A/AAC/MP3 if soundfile cannot decode container directly
        import subprocess

        cmd = [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(p),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(target_sr),
            "-f",
            "f32le",
            "pipe:1",
        ]
        res = subprocess.run(cmd, capture_output=True, check=True)
        return np.frombuffer(res.stdout, dtype=np.float32).copy(), target_sr

    if audio.ndim > 1:
        audio = np.mean(audio, axis=1).astype(np.float32)
    else:
        audio = audio.astype(np.float32, copy=False)

    sr_int = int(sr)
    if sr_int != target_sr:
        g = gcd(sr_int, target_sr)
        audio = resample_poly(audio, target_sr // g, sr_int // g).astype(np.float32)
    return audio, target_sr


def compute_mel_onset_env(samples: np.ndarray, sr: int = 22050, fps: float = 100.0) -> np.ndarray:
    """
    Compute 100fps 40-band Mel median log-flux onset strength envelope (matching akbeat.js):
      - 40 Mel bands (30-8000 Hz), 10*log10(E + 1e-12) floored at maxDb - 80
      - Half-wave rectified first difference per band, median across all 40 bands
      - Subtract +/- 0.5s moving mean (half-wave rectified), divide by global std dev.
    """
    y = np.asarray(samples, dtype=np.float32).reshape(-1)
    n_fft = 1024
    hop = max(1, int(round(sr / float(fps))))
    if len(y) < n_fft + hop * 4:
        return np.zeros(0, dtype=np.float32)

    n_frames = 1 + (len(y) - n_fft) // hop
    stride = y.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        y,
        shape=(n_frames, n_fft),
        strides=(stride * hop, stride),
    )
    hann = np.hanning(n_fft).astype(np.float32)
    spec = np.fft.rfft(frames * hann[None, :], n=n_fft, axis=1)
    power = (spec.real * spec.real + spec.imag * spec.imag).astype(np.float32)

    fb = _build_mel_bank_40(sr=sr, n_fft=n_fft, n_mels=40, fmin=30.0, fmax=8000.0)
    mel_e = power @ fb.T  # (N, 40)
    mel_db = 10.0 * np.log10(mel_e + 1e-12)
    max_db = float(np.max(mel_db)) if mel_db.size > 0 else 0.0
    mel_db = np.maximum(mel_db, max_db - 80.0)

    diff = np.zeros_like(mel_db)
    diff[1:] = np.maximum(0.0, mel_db[1:] - mel_db[:-1])
    flux = np.median(diff, axis=1).astype(np.float32)

    # Subtract +/- 0.5s (+/- 50 frames) moving mean
    win_m = max(3, int(round(fps)))  # 100 frames = 1.0s
    kernel = np.ones(win_m, dtype=np.float32) / float(win_m)
    local_mean = np.convolve(flux, kernel, mode="same")
    oenv = np.maximum(0.0, flux - local_mean)
    std = float(np.std(oenv))
    if std > 1e-8:
        oenv = oenv / std
    return oenv.astype(np.float32)


def ellis_beat_track(
    oenv: np.ndarray,
    fps: float = 100.0,
    tight: float = 300.0,
) -> Dict[str, Any]:
    """
    Autocorrelation tempo estimation (40-240 BPM with log-normal prior centered at 120 BPM)
    followed by Ellis DP beat tracking.
    """
    n = len(oenv)
    if n < 200:
        return {"beats": [], "periodSec": 0.5, "bpm": 120.0, "fps": fps}

    # 1. FFT-based autocorrelation for lags 25..150 (240..40 BPM at 100fps)
    min_lag = max(10, int(round(60.0 * fps / 240.0)))  # 25
    max_lag = min(n // 2, int(round(60.0 * fps / 40.0)))  # 150
    if max_lag <= min_lag:
        return {"beats": [], "periodSec": 0.5, "bpm": 120.0, "fps": fps}

    fft_n = 1
    while fft_n < n * 2:
        fft_n <<= 1
    x = oenv.astype(np.float64) - float(np.mean(oenv))
    fx = np.fft.rfft(x, n=fft_n)
    ac = np.fft.irfft(fx * np.conj(fx), n=fft_n)[: max_lag + 1]

    lags = np.arange(min_lag, max_lag + 1, dtype=np.float64)
    # Log-normal tempo prior centered at 120 BPM (lag = 0.5 * fps = 50), sigma = 1.0 octave
    prior_lag = 0.5 * float(fps)
    log_ratio = np.log2(lags / prior_lag)
    prior = np.exp(-0.5 * (log_ratio / 1.0) ** 2)
    weighted = np.maximum(0.0, ac[min_lag : max_lag + 1]) * prior
    best_lag = int(min_lag + int(np.argmax(weighted)))
    period_f = float(best_lag)
    period_sec = period_f / float(fps)
    bpm = 60.0 / max(1e-4, period_sec)

    # 2. Smooth onset strength slightly (Gaussian ~40ms) for beat pulse scoring
    sig = max(1.0, fps * 0.02)
    rad = int(round(sig * 3))
    gx = np.arange(-rad, rad + 1, dtype=np.float64)
    gk = np.exp(-0.5 * (gx / sig) ** 2)
    gk /= np.sum(gk)
    local_score = np.convolve(oenv.astype(np.float64), gk, mode="same")

    # 3. Ellis DP across 0..n-1
    dp = local_score.copy()
    back = np.full(n, -1, dtype=np.int32)
    lo_dt = max(1, int(round(0.5 * period_f)))
    hi_dt = min(n - 1, int(round(2.0 * period_f)))
    dts = np.arange(lo_dt, hi_dt + 1, dtype=np.float64)
    penalties = -float(tight) * (np.log(dts / period_f) ** 2)

    for i in range(lo_dt, n):
        max_k = min(hi_dt, i)
        # Candidate predecessors: i - max_k .. i - lo_dt
        # dt indices correspond to dts[0 : max_k - lo_dt + 1] in reverse order
        c_len = max_k - lo_dt + 1
        # dp[i - dt] for dt = lo_dt..max_k
        prev_vals = dp[i - lo_dt : (i - max_k - 1 if i - max_k > 0 else None) : -1]
        cand = prev_vals + penalties[:c_len]
        best_rel = int(np.argmax(cand))
        best_val = float(cand[best_rel]) + float(local_score[i])
        if best_val > dp[i]:
            dp[i] = best_val
            back[i] = i - (lo_dt + best_rel)

    # Backtrack from best score in final 2*period window
    tail_lo = max(0, n - hi_dt)
    cur = int(tail_lo + int(np.argmax(dp[tail_lo:])))
    beat_frames: List[int] = []
    while cur >= 0:
        beat_frames.append(cur)
        cur = int(back[cur])
    beat_frames.reverse()

    beats = [round(f / float(fps), 4) for f in beat_frames]
    return {
        "beats": beats,
        "periodSec": round(period_sec, 4),
        "bpm": round(bpm, 2),
        "fps": float(fps),
    }


def extract_beat_grid(
    beat_audio_path: Union[Path, str],
    cache_json_path: Optional[Union[Path, str]] = None,
) -> Dict[str, Any]:
    """Extract (or load cached) beat grid from an original mix or instrumental audio file."""
    src = Path(beat_audio_path).resolve()
    if cache_json_path:
        cp = Path(cache_json_path)
        if cp.exists():
            try:
                cached = json.loads(cp.read_text(encoding="utf-8"))
                if (
                    isinstance(cached, dict)
                    and cached.get("sourcePath") == str(src)
                    and cached.get("sourceSize") == src.stat().st_size
                    and isinstance(cached.get("beats"), list)
                ):
                    return cached
            except Exception:
                pass

    audio_22k, sr = load_audio_mono_22k(src, target_sr=22050)
    oenv = compute_mel_onset_env(audio_22k, sr=sr, fps=100.0)
    grid = ellis_beat_track(oenv, fps=100.0, tight=300.0)
    grid["sourcePath"] = str(src)
    try:
        grid["sourceSize"] = int(src.stat().st_size)
    except OSError:
        grid["sourceSize"] = 0

    if cache_json_path:
        try:
            cp = Path(cache_json_path)
            cp.parent.mkdir(parents=True, exist_ok=True)
            tmp = cp.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(grid, ensure_ascii=False), encoding="utf-8")
            os.replace(str(tmp), str(cp))
        except Exception:
            pass

    return grid


def _phase_in_beats(beats: np.ndarray, t: float, sub: int) -> Optional[Tuple[float, float]]:
    """Return (phase_u_mod_1, sub_period_sec) for timestamp `t` inside beat array `beats`."""
    if len(beats) < 2 or t < float(beats[0]) or t >= float(beats[-1]):
        return None
    j = int(np.searchsorted(beats, t, side="right")) - 1
    if j < 0 or j + 1 >= len(beats):
        return None
    b0 = float(beats[j])
    b1 = float(beats[j + 1])
    span = b1 - b0
    if span <= 1e-4:
        return None
    u = ((t - b0) / span) * float(sub)
    return u % 1.0, span / float(sub)


def compute_circular_phase_lock(
    beats: List[float],
    anchor_times: List[float],
    sub: int,
) -> Tuple[float, float, int]:
    """
    Compute circular phase concentration `rho` (resultant length in [0, 1]) and mean phase `phi`
    in [0, 1) of `anchor_times` against beat subdivision `sub` (matching akbeat.js:gridOf).
    """
    if len(beats) < 2 or not anchor_times:
        return 0.0, 0.0, 0
    b_arr = np.asarray(beats, dtype=np.float64)
    sum_cos = 0.0
    sum_sin = 0.0
    cnt = 0
    two_pi = 2.0 * math.pi
    for t in anchor_times:
        res = _phase_in_beats(b_arr, float(t), sub)
        if res is None:
            continue
        u_mod, _ = res
        ang = two_pi * u_mod
        sum_cos += math.cos(ang)
        sum_sin += math.sin(ang)
        cnt += 1
    if cnt < 8:
        return 0.0, 0.0, cnt
    rho = math.hypot(sum_cos, sum_sin) / float(cnt)
    phi = (math.atan2(sum_sin, sum_cos) / two_pi) % 1.0
    return float(rho), float(phi), cnt


def _signed_subdivision_delta(
    beats: np.ndarray,
    t: float,
    sub: int,
    phi: float,
) -> Optional[float]:
    """Signed time delta (target_subdivision_t - t) in seconds to nearest phase-aligned subdivision."""
    res = _phase_in_beats(beats, t, sub)
    if res is None:
        return None
    u_mod, sub_period = res
    # Signed circular phase error in [-0.5, 0.5)
    d_phase = ((phi - u_mod + 0.5) % 1.0) - 0.5
    return float(d_phase * sub_period)


def snap_lines_to_beat_grid(
    lines: List[Dict[str, Any]],
    beat_grid: Optional[Dict[str, Any]],
    acoustic_feats: Optional[Dict[str, Any]] = None,
    rho_threshold: float = 0.35,
    max_snap_sec: float = 0.060,
) -> Tuple[List[Dict[str, Any]], float]:
    """
    Confidence-gated musical beat-grid snapping:
      - Measures circular phase lock `rho` using ONLY high-confidence CTC words (!unc & conf >= 0.65).
      - When `rho <= 0.35` (rubato / free-tempo ballads), modifies ZERO words (max delta == 0 ms).
      - When `rho > 0.35`, computes `r = clamp((rho - 0.35) / 0.35, 0, 1)` and softly pulls ONLY
        low-confidence / jittery words (`unc` or `confidence < 0.65`) toward the nearest phase-locked
        musical subdivision within +/-60ms, verified against vocal energy when acoustic_feats exist.
      - High-confidence words (`confidence >= 0.75`) are never altered.
    """
    if not lines or not beat_grid or not beat_grid.get("beats") or len(beat_grid["beats"]) < 4:
        return lines, 0.0

    beats_list: List[float] = [float(b) for b in beat_grid["beats"]]
    beats_arr = np.asarray(beats_list, dtype=np.float64)
    period_sec = float(beat_grid.get("periodSec") or 0.5)

    # Collect high-confidence anchor word start times
    anchor_times: List[float] = []
    for ln in lines:
        for s in ln.get("syllables") or []:
            conf = float(s.get("confidence", 0.0))
            if (not s.get("unc", False)) and conf >= 0.65:
                anchor_times.append(float(s["startTime"]))

    if len(anchor_times) < 8:
        for ln in lines:
            ln["beatLockRho"] = 0.0
        return lines, 0.0

    # Candidate coarse (0.30..0.60s) & fine (0.15..0.30s) beat subdivisions from [1, 2, 4, 8]
    coarse_subs = [sub for sub in (1, 2, 4, 8) if 0.30 <= (period_sec / float(sub)) < 0.60]
    fine_subs = [sub for sub in (1, 2, 4, 8) if 0.15 <= (period_sec / float(sub)) < 0.30]
    cand_subs = list(dict.fromkeys(coarse_subs + fine_subs)) or [1, 2]

    best_rho = 0.0
    best_phi = 0.0
    best_sub = cand_subs[0]
    for sub in cand_subs:
        rho, phi, cnt = compute_circular_phase_lock(beats_list, anchor_times, sub)
        if cnt >= 8 and rho > best_rho:
            best_rho = rho
            best_phi = phi
            best_sub = sub

    rho_rounded = round(best_rho, 3)
    if best_rho <= rho_threshold:
        for ln in lines:
            ln["beatLockRho"] = rho_rounded
        return lines, rho_rounded

    r_strength = min(1.0, max(0.0, (best_rho - rho_threshold) / max(1e-6, rho_threshold)))

    L_arr: Optional[np.ndarray] = acoustic_feats.get("L") if acoustic_feats else None
    top_db: float = float(acoustic_feats.get("top", -60.0)) if acoustic_feats else -60.0
    hop_sec: float = float(acoustic_feats.get("hop_sec", 0.01)) if acoustic_feats else 0.01

    out_lines: List[Dict[str, Any]] = []
    for i, ln in enumerate(lines):
        new_ln = dict(ln)
        new_ln["beatLockRho"] = rho_rounded
        sylls = [dict(s) for s in (ln.get("syllables") or [])]
        if not sylls:
            out_lines.append(new_ln)
            continue

        prev_line_end = float(out_lines[-1]["endTime"]) if out_lines else 0.0
        next_line_start = (
            float(lines[i + 1]["startTime"]) if (i + 1 < len(lines) and lines[i + 1].get("startTime") is not None) else 999999.0
        )

        for k, s in enumerate(sylls):
            conf = float(s.get("confidence", 0.5))
            is_unc = bool(s.get("unc", False))
            # Never touch high-confidence words
            if (not is_unc) and conf >= 0.65:
                s.setdefault("beatSnapped", False)
                continue

            t0 = float(s["startTime"])
            delta = _signed_subdivision_delta(beats_arr, t0, best_sub, best_phi)
            if delta is None or abs(delta) > max_snap_sec or abs(delta) < 0.008:
                s.setdefault("beatSnapped", False)
                continue

            # Soft Gaussian/linear pull scaled by phase-lock strength r and uncertainty (1 - conf)
            max_pull = max_snap_sec * r_strength * max(0.25, 1.0 - conf)
            pull = max(-max_pull, min(max_pull, delta))
            cand_t = t0 + pull

            # Verify vocal energy near target (prevent pulling into dead silence)
            if L_arr is not None and len(L_arr) > 0 and hop_sec > 0.0:
                fi = max(0, min(len(L_arr) - 1, int(round(cand_t / hop_sec))))
                lo_f = max(0, fi - 3)
                hi_f = min(len(L_arr), fi + 4)
                if float(np.max(L_arr[lo_f:hi_f])) < top_db - 28.0:
                    s.setdefault("beatSnapped", False)
                    continue

            # Enforce strict monotonicity against neighbors
            floor_t = (float(sylls[k - 1]["startTime"]) + 0.05) if k > 0 else max(0.0, prev_line_end)
            ceil_t = (
                (float(sylls[k + 1]["startTime"]) - 0.06)
                if k + 1 < len(sylls)
                else min(next_line_start - 0.06, float(s["endTime"]) - 0.06)
            )
            if floor_t <= cand_t <= ceil_t:
                s["startTime"] = round(cand_t, 3)
                if k > 0 and float(sylls[k - 1]["endTime"]) > s["startTime"]:
                    sylls[k - 1]["endTime"] = s["startTime"]
                    sylls[k - 1]["durationCs"] = max(
                        5, int(round((sylls[k - 1]["endTime"] - float(sylls[k - 1]["startTime"])) * 100))
                    )
                if float(s["endTime"]) < s["startTime"] + 0.06:
                    s["endTime"] = round(s["startTime"] + 0.06, 3)
                s["durationCs"] = max(5, int(round((float(s["endTime"]) - s["startTime"]) * 100)))
                s["beatSnapped"] = True
            else:
                s.setdefault("beatSnapped", False)

        new_ln["syllables"] = sylls
        new_ln["startTime"] = sylls[0]["startTime"]
        new_ln["endTime"] = sylls[-1]["endTime"]
        out_lines.append(new_ln)

    return out_lines, rho_rounded
