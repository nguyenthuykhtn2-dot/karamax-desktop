/**
 * Pure-ESM 2-track audio synchronization engine (coarse 3-band onset FFT lag +
 * 14-window high-pass fine cross-correlation + OLS clock-drift compensation).
 *
 * Zero DOM / React / Electron dependencies (importable directly under `node --test`).
 *
 * Sign convention:
 *   `lagSec` satisfies `ref(t + lagSec) ≈ target(t)`.
 *   Equivalently, `target` starts at `t = lagSec` on `ref`'s timeline
 *   (`targetTime = refTime - lagSec`).
 */

export const SYNC_FPS = 200;
export const MIN_SYNC_CONF = 1.15;
export const DRIFT_CENTER_THRESHOLD = 1e-5;
export const DRIFT_WARN_THRESHOLD = 5e-5;

const BAND_WEIGHTS = [1.0, 1.2, 1.0];

/**
 * In-place Radix-2 Cooley-Tukey FFT (`inverse = false` for FFT, `true` for IFFT).
 * Operates on `Float64Array` buffers of power-of-2 length.
 */
function fftRadix2(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
      tmp = im[i];
      im[i] = im[j];
      im[j] = tmp;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const ang = ((2 * Math.PI) / size) * (inverse ? 1 : -1);
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    const half = size >> 1;

    for (let i = 0; i < n; i += size) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const u = i + j;
        const v = u + half;
        const tr = re[v] * wRe - im[v] * wIm;
        const ti = re[v] * wIm + im[v] * wRe;
        re[v] = re[u] - tr;
        im[v] = im[u] - ti;
        re[u] += tr;
        im[u] += ti;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * Compute 3-band 1-pole IIR (`250 Hz` / `2500 Hz`) onset features at 200 FPS:
 * - RMS -> `log(1 + 10000 * mean_sq)` per frame
 * - `[1, 2, 1] / 4` temporal smoothing
 * - 3-frame (`15 ms`) half-wave rectified positive onset difference
 * - Zero-mean, unit-variance standardization per band
 *
 * @param {Float32Array|ArrayLike<number>} pcm Mono PCM samples
 * @param {number} [sr=8000] Sample rate in Hz
 * @returns {[Float32Array, Float32Array, Float32Array]}
 */
export function computeSyncFeatures(pcm, sr = 8000) {
  const sampleRate = Number(sr) > 0 ? Number(sr) : 8000;
  const hop = Math.max(1, Math.round(sampleRate / SYNC_FPS));
  const frames = Math.floor((pcm ? pcm.length : 0) / hop);

  const aLow = 1 - Math.exp((-2 * Math.PI * 250) / sampleRate);
  const aHigh = 1 - Math.exp((-2 * Math.PI * 2500) / sampleRate);

  const rawBands = [
    new Float32Array(frames),
    new Float32Array(frames),
    new Float32Array(frames),
  ];

  let lpLow = 0;
  let lpHigh = 0;

  for (let f = 0; f < frames; f++) {
    let e0 = 0;
    let e1 = 0;
    let e2 = 0;
    const base = f * hop;
    for (let i = base; i < base + hop; i++) {
      const x = pcm[i];
      lpLow += aLow * (x - lpLow);
      lpHigh += aHigh * (x - lpHigh);
      const b0 = lpLow;
      const b1 = lpHigh - lpLow;
      const b2 = x - lpHigh;
      e0 += b0 * b0;
      e1 += b1 * b1;
      e2 += b2 * b2;
    }
    rawBands[0][f] = Math.log(1 + (10000 * e0) / hop);
    rawBands[1][f] = Math.log(1 + (10000 * e1) / hop);
    rawBands[2][f] = Math.log(1 + (10000 * e2) / hop);
  }

  const outBands = [];
  for (let b = 0; b < 3; b++) {
    const band = rawBands[b];
    const smoothed = new Float32Array(frames);
    for (let i = 1; i < frames - 1; i++) {
      smoothed[i] = (band[i - 1] + 2 * band[i] + band[i + 1]) * 0.25;
    }

    const onset = new Float32Array(frames);
    for (let i = 3; i < frames; i++) {
      const diff = smoothed[i] - smoothed[i - 3];
      onset[i] = diff > 0 ? diff : 0;
    }

    let sum = 0;
    for (let i = 0; i < frames; i++) sum += onset[i];
    const mean = sum / Math.max(1, frames);

    let varSum = 0;
    for (let i = 0; i < frames; i++) {
      const d = onset[i] - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / Math.max(1, frames)) || 1;

    for (let i = 0; i < frames; i++) {
      onset[i] = (onset[i] - mean) / std;
    }
    outBands.push(onset);
  }

  return outBands;
}

/**
 * Coarse lag estimation via weighted `[1.0, 1.2, 1.0]` Radix-2 FFT cross-correlation.
 *
 * @param {Float32Array[]} refFeat 3-band onset features of reference track
 * @param {Float32Array[]} targetFeat 3-band onset features of target track
 * @param {number} [maxLagSec=120] Maximum search lag in seconds (`±maxLagSec`)
 * @returns {{ lagSec: number, conf: number, score: number }|null}
 */
export function findCoarseLag(refFeat, targetFeat, maxLagSec = 120) {
  if (
    !Array.isArray(refFeat) ||
    !Array.isArray(targetFeat) ||
    refFeat.length < 3 ||
    targetFeat.length < 3
  ) {
    return null;
  }

  const lenA = refFeat[0].length;
  const lenB = targetFeat[0].length;
  if (lenA < 50 || lenB < 50) return null;

  let fftN = 1;
  while (fftN < lenA + lenB) fftN <<= 1;

  const combinedCorr = new Float64Array(fftN);
  const reA = new Float64Array(fftN);
  const imA = new Float64Array(fftN);
  const reB = new Float64Array(fftN);
  const imB = new Float64Array(fftN);

  for (let b = 0; b < 3; b++) {
    reA.fill(0);
    imA.fill(0);
    reB.fill(0);
    imB.fill(0);
    reA.set(refFeat[b]);
    reB.set(targetFeat[b]);

    fftRadix2(reA, imA, false);
    fftRadix2(reB, imB, false);

    // Cross-power spectrum: R[k] * conj(T[k])
    for (let k = 0; k < fftN; k++) {
      const rRe = reA[k];
      const rIm = imA[k];
      const tRe = reB[k];
      const tIm = imB[k];
      reA[k] = tRe * rRe + tIm * rIm;
      imA[k] = tRe * rIm - tIm * rRe;
    }

    fftRadix2(reA, imA, true);

    const weight = BAND_WEIGHTS[b];
    for (let k = 0; k < fftN; k++) {
      combinedCorr[k] += reA[k] * weight;
    }
  }

  const maxLagFrames = Math.min(
    Math.round((Number(maxLagSec) > 0 ? Number(maxLagSec) : 120) * SYNC_FPS),
    fftN >> 1
  );

  const scoreAt = (lag) => {
    const overlap = Math.min(lenA, lenB + lag) - Math.max(0, lag);
    if (overlap < SYNC_FPS) return -Infinity; // Require overlap >= 200 frames (1.0s)
    return combinedCorr[(lag + fftN) % fftN] / Math.sqrt(overlap);
  };

  let bestScore = -Infinity;
  let bestLag = 0;
  for (let lag = -maxLagFrames; lag <= maxLagFrames; lag++) {
    const sc = scoreAt(lag);
    if (sc > bestScore) {
      bestScore = sc;
      bestLag = lag;
    }
  }

  if (!Number.isFinite(bestScore)) return null;

  const exclRadius = SYNC_FPS * 0.15; // ±0.15s exclusion around main peak
  let secondBest = -Infinity;
  for (let lag = -maxLagFrames; lag <= maxLagFrames; lag++) {
    if (Math.abs(lag - bestLag) < exclRadius) continue;
    const sc = scoreAt(lag);
    if (sc > secondBest) secondBest = sc;
  }

  // Parabolic sub-frame peak refinement
  const sPrev = scoreAt(bestLag - 1);
  const sCurr = bestScore;
  const sNext = scoreAt(bestLag + 1);
  let frac = 0;
  if (Number.isFinite(sPrev) && Number.isFinite(sNext)) {
    const denom = sPrev - 2 * sCurr + sNext;
    if (denom < 0) {
      frac = (0.5 * (sPrev - sNext)) / denom;
    }
  }

  const conf = secondBest > 0 ? bestScore / secondBest : bestScore > 0 ? 10 : 0;

  return {
    lagSec: (bestLag + frac) / SYNC_FPS,
    conf,
    score: bestScore,
  };
}

function highPassAlpha002(pcm) {
  const n = pcm.length;
  const out = new Float32Array(n);
  let lp = 0;
  const alpha = 0.02;
  for (let i = 0; i < n; i++) {
    lp += alpha * (pcm[i] - lp);
    out[i] = pcm[i] - lp;
  }
  return out;
}

function medianOf(values) {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

function weightedMedianD(observations) {
  const sorted = observations.slice().sort((a, b) => a.d - b.d);
  let totalW = 0;
  for (let i = 0; i < sorted.length; i++) totalW += sorted[i].w;
  const halfW = totalW * 0.5;
  let acc = 0;
  for (let i = 0; i < sorted.length; i++) {
    acc += sorted[i].w;
    if (acc >= halfW) return sorted[i].d;
  }
  return sorted[0].d;
}

/**
 * Fine sub-millisecond lag refinement & clock-drift estimation:
 * - 1-pole high-pass (`alpha = 0.02`) on both tracks
 * - Up to 14 top-40%-RMS `3.0s` windows (50% overlap)
 * - Exact normalized cross-correlation over `±0.06s` (accelerated via Radix-2 FFT + prefix sum)
 * - Rejects peaks `< 0.08` or touching window edges; parabolic sub-sample interpolation
 * - Robust median pairwise slope + 3ms inlier filtering
 * - OLS linear regression when `inliers >= 5` & `span >= 20s`, midpoint centering if `|drift| > 1e-5`
 *
 * @param {Float32Array|ArrayLike<number>} refPcm
 * @param {Float32Array|ArrayLike<number>} targetPcm
 * @param {number} sr Sample rate in Hz
 * @param {number} coarseLagSec Coarse lag from `findCoarseLag`
 * @param {object} [opts] Optional `{ win: 3.0, range: 0.06, windows: 14, min: 0.08 }`
 */
export function refineSyncLag(refPcm, targetPcm, sr, coarseLagSec, opts = {}) {
  const sampleRate = Number(sr) > 0 ? Number(sr) : 8000;
  const winLen = Math.round((opts.win || 3.0) * sampleRate);
  const rangeLen = Math.round((opts.range || 0.06) * sampleRate);
  const maxWindows = opts.windows || 14;
  const minPeak = opts.min || 0.08;

  const fallback = (nObs) => ({
    lagSec: coarseLagSec,
    refined: false,
    inliers: nObs,
    drift: 0,
    spanSec: 0,
    spread: 0,
  });

  if (
    !refPcm ||
    !targetPcm ||
    winLen < 64 ||
    rangeLen < 2 ||
    targetPcm.length < winLen
  ) {
    return fallback(0);
  }

  const refHp = highPassAlpha002(refPcm);
  const targetHp = highPassAlpha002(targetPcm);
  const coarseLagSamples = Math.round(coarseLagSec * sampleRate);
  const step = winLen >> 1;
  const numCand = Math.floor((targetHp.length - winLen) / step);
  if (numCand < 3) return fallback(0);

  // Enumerate overlapping 3.0s candidate windows lying strictly inside refHp
  const candidates = [];
  for (let k = 0; k < numCand; k++) {
    const s = k * step;
    const refStartMin = s + coarseLagSamples - rangeLen;
    const refEndMax = s + coarseLagSamples + winLen + rangeLen;
    if (refStartMin < 0 || refEndMax > refHp.length) continue;

    let energy = 0;
    for (let i = s; i < s + winLen; i += 4) {
      const v = targetHp[i];
      energy += v * v;
    }
    candidates.push({ s, e: energy });
  }

  if (candidates.length < 3) return fallback(0);

  // Keep top-40% RMS windows (guaranteeing at least 3 windows on very short clips)
  const desc = candidates.slice().sort((a, b) => b.e - a.e);
  const top40Idx = Math.min(
    desc.length - 1,
    Math.max(Math.min(desc.length - 1, 2), Math.floor(desc.length * 0.4))
  );
  const energyThresh = desc[top40Idx].e;
  const loud = candidates.filter((c) => c.e >= energyThresh);

  // Pick up to 14 windows evenly distributed across chronological span
  const chosen = [];
  if (loud.length <= maxWindows) {
    for (let i = 0; i < loud.length; i++) chosen.push(loud[i]);
  } else {
    for (let i = 0; i < maxWindows; i++) {
      const idx = Math.floor((i * (loud.length - 1)) / (maxWindows - 1));
      chosen.push(loud[idx]);
    }
  }

  // Prepare reusable FFT buffers for exact normalized cross-correlation over ±rangeLen
  const refSliceLen = winLen + 2 * rangeLen;
  let fftN = 1;
  while (fftN < refSliceLen) fftN <<= 1;

  const reR = new Float64Array(fftN);
  const imR = new Float64Array(fftN);
  const reT = new Float64Array(fftN);
  const imT = new Float64Array(fftN);
  const refSqPrefix = new Float64Array(refSliceLen + 1);
  const corrCurve = new Float64Array(2 * rangeLen + 1);

  const observations = [];

  for (let wi = 0; wi < chosen.length; wi++) {
    const winStart = chosen[wi].s;
    let energyT = 0;
    for (let i = 0; i < winLen; i++) {
      const v = targetHp[winStart + i];
      energyT += v * v;
    }
    if (energyT < 1e-9) continue;

    const refBase = winStart + coarseLagSamples - rangeLen;
    reR.fill(0);
    imR.fill(0);
    reT.fill(0);
    imT.fill(0);

    refSqPrefix[0] = 0;
    for (let i = 0; i < refSliceLen; i++) {
      const rv = refHp[refBase + i];
      reR[i] = rv;
      refSqPrefix[i + 1] = refSqPrefix[i] + rv * rv;
    }
    for (let i = 0; i < winLen; i++) {
      reT[i] = targetHp[winStart + i];
    }

    fftRadix2(reR, imR, false);
    fftRadix2(reT, imT, false);

    // R[k] * conj(T[k]) => IFFT[m] = sum_{i=0}^{winLen-1} refSlice[m + i] * targetSlice[i]
    for (let k = 0; k < fftN; k++) {
      const rRe = reR[k];
      const rIm = imR[k];
      const tRe = reT[k];
      const tIm = imT[k];
      reR[k] = rRe * tRe + rIm * tIm;
      imR[k] = rIm * tRe - rRe * tIm;
    }
    fftRadix2(reR, imR, true);

    let bestPeak = -2;
    let bestD = 0;
    const totalLags = 2 * rangeLen + 1;
    for (let m = 0; m < totalLags; m++) {
      const energyR = refSqPrefix[m + winLen] - refSqPrefix[m];
      const cc =
        energyR > 1e-12 ? reR[m] / Math.sqrt(energyR * energyT) : -1;
      corrCurve[m] = cc;
      if (cc > bestPeak) {
        bestPeak = cc;
        bestD = m - rangeLen;
      }
    }

    if (bestPeak < minPeak || bestD === -rangeLen || bestD === rangeLen) {
      continue;
    }

    const idx = bestD + rangeLen;
    const y0 = corrCurve[idx - 1];
    const y1 = corrCurve[idx];
    const y2 = corrCurve[idx + 1];
    const denom = y0 - 2 * y1 + y2;
    const frac = denom < 0 ? (0.5 * (y0 - y2)) / denom : 0;

    observations.push({
      t: (winStart + winLen * 0.5) / sampleRate,
      d: (bestD + frac) / sampleRate,
      w: bestPeak,
    });
  }

  if (observations.length < 3) return fallback(observations.length);

  // Median pairwise slope + 3ms inlier filtering
  const slopes = [];
  for (let i = 0; i < observations.length; i++) {
    for (let j = i + 1; j < observations.length; j++) {
      const dt = observations[j].t - observations[i].t;
      if (Math.abs(dt) > 5) {
        slopes.push((observations[j].d - observations[i].d) / dt);
      }
    }
  }

  const medSlope = slopes.length > 0 ? medianOf(slopes) : 0;
  const medIntercept = medianOf(
    observations.map((o) => o.d - medSlope * o.t)
  );

  let inliers = observations.filter(
    (o) => Math.abs(o.d - (medIntercept + medSlope * o.t)) < 0.003
  );
  if (inliers.length < 3) inliers = observations;

  let residualLag = weightedMedianD(inliers);
  let drift = 0;

  let minT = Infinity;
  let maxT = -Infinity;
  let minD = Infinity;
  let maxD = -Infinity;
  for (let i = 0; i < inliers.length; i++) {
    const o = inliers[i];
    if (o.t < minT) minT = o.t;
    if (o.t > maxT) maxT = o.t;
    if (o.d < minD) minD = o.d;
    if (o.d > maxD) maxD = o.d;
  }
  const spanSec = maxT - minT;
  const spread = maxD - minD;

  // OLS linear regression for clock drift when >= 5 inliers spanning >= 20s
  if (inliers.length >= 5 && spanSec >= 20) {
    let sumT = 0;
    let sumD = 0;
    for (let i = 0; i < inliers.length; i++) {
      sumT += inliers[i].t;
      sumD += inliers[i].d;
    }
    const meanT = sumT / inliers.length;
    const meanD = sumD / inliers.length;

    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < inliers.length; i++) {
      const dt = inliers[i].t - meanT;
      sxx += dt * dt;
      sxy += dt * (inliers[i].d - meanD);
    }

    const olsSlope = sxx > 0 ? sxy / sxx : 0;
    if (Math.abs(olsSlope) > DRIFT_CENTER_THRESHOLD) {
      drift = olsSlope;
      residualLag = meanD; // Midpoint centering
    }
  }

  return {
    lagSec: coarseLagSamples / sampleRate + residualLag,
    refined: true,
    inliers: inliers.length,
    drift,
    spanSec,
    spread,
  };
}

/**
 * Full 2-stage audio synchronization pipeline (`computeSyncFeatures` -> `findCoarseLag`
 * -> `refineSyncLag`) with confidence gating (`conf >= 1.15`) and clock-drift warning
 * (`|drift| > 5e-5`).
 *
 * @param {Float32Array|ArrayLike<number>} refPcm Reference track mono PCM
 * @param {Float32Array|ArrayLike<number>} targetPcm Target track mono PCM
 * @param {number} [sr=8000] Sample rate in Hz
 * @param {number} [maxLagSec=120] Maximum search lag in seconds
 */
export function autoSyncAudioTracks(
  refPcm,
  targetPcm,
  sr = 8000,
  maxLagSec = 120
) {
  const refFeat = computeSyncFeatures(refPcm, sr);
  const targetFeat = computeSyncFeatures(targetPcm, sr);
  const coarse = findCoarseLag(refFeat, targetFeat, maxLagSec);

  if (!coarse || coarse.conf < MIN_SYNC_CONF) {
    const conf = coarse ? coarse.conf : 0;
    return {
      ok: false,
      lagSec: 0,
      coarseLagSec: coarse ? coarse.lagSec : 0,
      conf,
      score: coarse ? coarse.score : 0,
      refined: false,
      drift: 0,
      spanSec: 0,
      inliers: 0,
      spread: 0,
      warningMsg: `Không tìm thấy đoạn khớp đủ chắc chắn (độ tin cậy ${conf.toFixed(2)} < ${MIN_SYNC_CONF})`,
    };
  }

  const fine = refineSyncLag(refPcm, targetPcm, sr, coarse.lagSec);
  const finalLagSec = fine.refined ? fine.lagSec : coarse.lagSec;
  const drift = fine.refined ? fine.drift : 0;

  let warningMsg = null;
  if (Math.abs(drift) > DRIFT_WARN_THRESHOLD) {
    const msPerMin = Math.round(Math.abs(drift) * 60000);
    warningMsg = `Phát hiện trôi nhịp ~${msPerMin} ms/phút; đã căn giữa đoạn nhạc`;
  }

  return {
    ok: true,
    lagSec: finalLagSec,
    coarseLagSec: coarse.lagSec,
    conf: coarse.conf,
    score: coarse.score,
    refined: fine.refined,
    drift,
    spanSec: fine.spanSec,
    inliers: fine.inliers,
    spread: fine.spread,
    warningMsg,
  };
}
