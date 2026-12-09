/**
 * Karamax Vocal Waveform, 3-Band Studio RGB, YIN Pitch (F0) & Onset DSP Engine.
 *
 * - Runs off-thread via a self-contained Blob Web Worker (safe under Electron
 *   `sandbox: true` + `file://`) with synchronous fallback `analyzeVocalWaveformSync`.
 * - Zero top-level DOM/Worker access so this module can be imported & unit-tested
 *   directly in Node.js.
 * - Produces compact typed arrays (~0.6 MB for a 5-minute song @ 100 fps = 10ms/bin):
 *     peak[f], rms[f], sibilant[f], activity[f],
 *     bandLow[f], bandMid[f], bandHigh[f],
 *     pitchNorm[f], pitchNotes (packed [startSec, endSec, avgNorm]),
 *     onsetsSec (Float32Array, sorted seconds)
 */

function analyzeVocalWaveformCore(monoInput, sampleRate, opts) {
  const sr = Number(sampleRate) > 0 ? Number(sampleRate) : 16000;
  const fps = Math.max(25, Math.min(200, Math.round(Number(opts?.fps) || 100)));
  const isVocalStem = Boolean(opts?.isVocalStem);
  const computePitch = opts?.computePitch !== false;

  const mono = monoInput instanceof Float32Array ? monoInput : new Float32Array(monoInput || 0);
  const totalSamples = mono.length;
  const hop = Math.max(1, Math.round(sr / fps));
  const frames = totalSamples > 0 ? Math.ceil(totalSamples / hop) : 0;
  const durationSec = totalSamples / sr;

  if (frames === 0) {
    return {
      frames: 0,
      fps,
      durationSec: 0,
      isVocalStem,
      peak: new Uint8Array(0),
      rms: new Uint8Array(0),
      sibilant: new Uint8Array(0),
      activity: new Uint8Array(0),
      bandLow: new Uint8Array(0),
      bandMid: new Uint8Array(0),
      bandHigh: new Uint8Array(0),
      pitchNorm: new Uint8Array(0),
      pitchNotes: new Float32Array(0),
      onsetsSec: new Float32Array(0)
    };
  }

  // --- Biquad filter design helpers (Audio EQ Cookbook, Butterworth Q = 0.7071) ---
  function makeBiquad(type, fc, q) {
    const clampedFc = Math.max(20, Math.min(sr * 0.45, fc));
    const w0 = (2 * Math.PI * clampedFc) / sr;
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    const alpha = sinW / (2 * (q || 0.7071));
    let b0, b1, b2, a0, a1, a2;
    if (type === "lowpass") {
      b0 = (1 - cosW) * 0.5;
      b1 = 1 - cosW;
      b2 = (1 - cosW) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW;
      a2 = 1 - alpha;
    } else {
      // highpass
      b0 = (1 + cosW) * 0.5;
      b1 = -(1 + cosW);
      b2 = (1 + cosW) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW;
      a2 = 1 - alpha;
    }
    return {
      b0: b0 / a0,
      b1: b1 / a0,
      b2: b2 / a0,
      a1: a1 / a0,
      a2: a2 / a0
    };
  }

  // 3-band crossover: Low (<250Hz), Vocal Mid (300Hz-3500Hz), High/Sibilants (>3600Hz)
  // Unpacked into scalar registers + anti-denormal flush (prevents 30x x86 subnormal slowdown in silence!)
  const fLow = makeBiquad("lowpass", 250, 0.7071);
  const fMidHp = makeBiquad("highpass", 300, 0.7071);
  const fMidLp = makeBiquad("lowpass", 3500, 0.7071);
  const fHigh = makeBiquad("highpass", 3600, 0.7071);

  const lB0 = fLow.b0, lB1 = fLow.b1, lB2 = fLow.b2, lA1 = fLow.a1, lA2 = fLow.a2;
  const mhB0 = fMidHp.b0, mhB1 = fMidHp.b1, mhB2 = fMidHp.b2, mhA1 = fMidHp.a1, mhA2 = fMidHp.a2;
  const mlB0 = fMidLp.b0, mlB1 = fMidLp.b1, mlB2 = fMidLp.b2, mlA1 = fMidLp.a1, mlA2 = fMidLp.a2;
  const hB0 = fHigh.b0, hB1 = fHigh.b1, hB2 = fHigh.b2, hA1 = fHigh.a1, hA2 = fHigh.a2;

  let lX1 = 0, lX2 = 0, lY1 = 0, lY2 = 0;
  let mhX1 = 0, mhX2 = 0, mhY1 = 0, mhY2 = 0;
  let mlX1 = 0, mlX2 = 0, mlY1 = 0, mlY2 = 0;
  let hX1 = 0, hX2 = 0, hY1 = 0, hY2 = 0;

  const rawPeak = new Float32Array(frames);
  const rawRms = new Float32Array(frames);
  const rawLow = new Float32Array(frames);
  const rawMid = new Float32Array(frames);
  const rawHigh = new Float32Array(frames);
  const rawZcr = new Float32Array(frames);

  let prevSample = 0;
  for (let fi = 0; fi < frames; fi++) {
    const s0 = fi * hop;
    const s1 = Math.min(totalSamples, s0 + hop);
    const n = Math.max(1, s1 - s0);
    let pk = 0;
    let sumSq = 0;
    let sumLowSq = 0;
    let sumMidSq = 0;
    let sumHighSq = 0;
    let zc = 0;

    for (let i = s0; i < s1; i++) {
      const x = mono[i];
      const ax = x < 0 ? -x : x;
      if (ax > pk) pk = ax;
      sumSq += x * x;
      if ((x >= 0 && prevSample < 0) || (x < 0 && prevSample >= 0)) zc++;
      prevSample = x;

      const lo = lB0 * x + lB1 * lX1 + lB2 * lX2 - lA1 * lY1 - lA2 * lY2;
      lX2 = lX1; lX1 = x; lY2 = lY1; lY1 = lo;

      const m1 = mhB0 * x + mhB1 * mhX1 + mhB2 * mhX2 - mhA1 * mhY1 - mhA2 * mhY2;
      mhX2 = mhX1; mhX1 = x; mhY2 = mhY1; mhY1 = m1;

      const mi = mlB0 * m1 + mlB1 * mlX1 + mlB2 * mlX2 - mlA1 * mlY1 - mlA2 * mlY2;
      mlX2 = mlX1; mlX1 = m1; mlY2 = mlY1; mlY1 = mi;

      const hi = hB0 * x + hB1 * hX1 + hB2 * hX2 - hA1 * hY1 - hA2 * hY2;
      hX2 = hX1; hX1 = x; hY2 = hY1; hY1 = hi;

      sumLowSq += lo * lo;
      sumMidSq += mi * mi;
      sumHighSq += hi * hi;
    }

    // Flush subnormal floats at frame boundary (10ms) to keep x86 FPU at full speed
    if (lY1 > -1e-12 && lY1 < 1e-12) lY1 = 0;
    if (lY2 > -1e-12 && lY2 < 1e-12) lY2 = 0;
    if (mhY1 > -1e-12 && mhY1 < 1e-12) mhY1 = 0;
    if (mhY2 > -1e-12 && mhY2 < 1e-12) mhY2 = 0;
    if (mlY1 > -1e-12 && mlY1 < 1e-12) mlY1 = 0;
    if (mlY2 > -1e-12 && mlY2 < 1e-12) mlY2 = 0;
    if (hY1 > -1e-12 && hY1 < 1e-12) hY1 = 0;
    if (hY2 > -1e-12 && hY2 < 1e-12) hY2 = 0;

    rawPeak[fi] = pk;
    rawRms[fi] = Math.sqrt(sumSq / n);
    rawLow[fi] = Math.sqrt(sumLowSq / n);
    rawMid[fi] = Math.sqrt(sumMidSq / n);
    rawHigh[fi] = Math.sqrt(sumHighSq / n);
    rawZcr[fi] = zc / n;
  }

  // --- Robust 98.5th-percentile reference for normalization (prevents 1 click from squashing song) ---
  function percentileRef(arr, pct, floor) {
    const step = Math.max(1, Math.floor(arr.length / 2048));
    const sample = [];
    for (let i = 0; i < arr.length; i += step) {
      if (arr[i] > 1e-6) sample.push(arr[i]);
    }
    if (sample.length === 0) return floor;
    sample.sort((a, b) => a - b);
    const idx = Math.min(sample.length - 1, Math.floor(sample.length * pct));
    return Math.max(floor, sample[idx]);
  }

  const refPeak = percentileRef(rawPeak, 0.985, 0.04);
  const refRms = percentileRef(rawRms, 0.985, 0.025);
  const refLow = percentileRef(rawLow, 0.985, 0.02);
  const refMid = percentileRef(rawMid, 0.985, 0.02);
  const refHigh = percentileRef(rawHigh, 0.985, 0.008);

  // Noise gate: -45 dB relative to vocal reference (0.0056), soft knee up to -36 dB (0.0158)
  const gateFloor = isVocalStem ? refRms * 0.012 : refMid * 0.02;
  const gateCeil = gateFloor * 2.8;

  const peak = new Uint8Array(frames);
  const rms = new Uint8Array(frames);
  const sibilant = new Uint8Array(frames);
  const activity = new Uint8Array(frames);
  const bandLow = new Uint8Array(frames);
  const bandMid = new Uint8Array(frames);
  const bandHigh = new Uint8Array(frames);

  const envForFlux = new Float32Array(frames);
  const hfForFlux = new Float32Array(frames);

  for (let fi = 0; fi < frames; fi++) {
    // 3-band studio RGB normalized & gently compressed
    const nLow = Math.min(1, rawLow[fi] / refLow);
    const nMid = Math.min(1, rawMid[fi] / refMid);
    const nHigh = Math.min(1, rawHigh[fi] / refHigh);
    bandLow[fi] = Math.min(255, Math.round(Math.pow(nLow, 0.56) * 255));
    bandMid[fi] = Math.min(255, Math.round(Math.pow(nMid, 0.52) * 255));
    bandHigh[fi] = Math.min(255, Math.round(Math.pow(nHigh, 0.58) * 255));

    // Vocal envelope with soft-knee Noise Gate (-45dB) + nonlinear |x|^0.45 compression
    const energy = isVocalStem ? rawRms[fi] : rawMid[fi];
    let gateGain = 0;
    if (energy > gateFloor) {
      gateGain = energy >= gateCeil ? 1 : (energy - gateFloor) / (gateCeil - gateFloor);
    }

    const pNorm = Math.min(1, rawPeak[fi] / refPeak) * gateGain;
    const rNorm = Math.min(1, (isVocalStem ? rawRms[fi] : rawMid[fi]) / (isVocalStem ? refRms : refMid)) * gateGain;

    const pComp = pNorm > 0.001 ? Math.min(1, Math.pow(pNorm, 0.45)) : 0;
    const rComp = rNorm > 0.001 ? Math.min(1, Math.pow(rNorm, 0.48) * 0.92) : 0;

    peak[fi] = Math.min(255, Math.round(pComp * 255));
    rms[fi] = Math.min(255, Math.round(Math.min(pComp, rComp) * 255));

    // Sibilant / unvoiced consonant attack score (s, x, t, th, ch, h, ph)
    // High-frequency energy ratio + elevated Zero-Crossing Rate (>0.24 @ 16kHz)
    let sibScore = 0;
    if (gateGain > 0.15 && rawRms[fi] > 1e-5) {
      const hfRatio = rawHigh[fi] / (rawMid[fi] + rawHigh[fi] + 1e-6);
      const zcrScore = Math.max(0, Math.min(1, (rawZcr[fi] - 0.19) / 0.24));
      const hfScore = Math.max(0, Math.min(1, (hfRatio - 0.26) / 0.34));
      sibScore = Math.min(1, hfScore * 0.65 + zcrScore * 0.55);
      if (sibScore < 0.28) sibScore = 0;
    }
    sibilant[fi] = Math.min(255, Math.round(sibScore * 255));

    envForFlux[fi] = Math.log1p(45 * rNorm);
    hfForFlux[fi] = Math.log1p(50 * nHigh * gateGain);
  }

  // --- Smooth 3px Vocal Activity strip (bridges micro <40ms consonant dips, keeps real breath gaps crisp) ---
  const actTmp = new Float32Array(frames);
  for (let fi = 0; fi < frames; fi++) {
    let sum = 0;
    let cnt = 0;
    for (let k = -2; k <= 2; k++) {
      const idx = fi + k;
      if (idx >= 0 && idx < frames) {
        sum += rms[idx];
        cnt++;
      }
    }
    const avg = sum / cnt;
    actTmp[fi] = avg >= 26 ? avg : 0;
  }
  for (let fi = 0; fi < frames; fi++) {
    activity[fi] = Math.min(255, Math.round(actTmp[fi]));
  }

  // --- Syllable Onset Detection (Log-Energy + High-Freq Consonant Flux, adaptive threshold) ---
  const flux = new Float32Array(frames);
  for (let fi = 1; fi < frames; fi++) {
    const prevEnv = fi >= 2 ? Math.min(envForFlux[fi - 1], envForFlux[fi - 2]) : envForFlux[fi - 1];
    const dEnv = Math.max(0, envForFlux[fi] - prevEnv);
    const dHf = Math.max(0, hfForFlux[fi] - hfForFlux[fi - 1]);
    flux[fi] = dEnv + 0.55 * dHf;
  }

  const onsetList = [];
  const winHalf = Math.max(4, Math.round(0.08 * fps)); // ±80ms local adaptive baseline
  const minGapFrames = Math.max(4, Math.round(0.095 * fps)); // >= 95ms between syllable onsets
  const fluxFloor = isVocalStem ? 0.24 : 0.34;
  let lastOnsetFrame = -minGapFrames;

  for (let fi = 2; fi < frames - 2; fi++) {
    const cur = flux[fi];
    if (cur < fluxFloor) continue;
    // Strict local peak in ±2 frames
    if (cur < flux[fi - 1] || cur <= flux[fi + 1] || cur < flux[fi - 2] || cur < flux[fi + 2]) continue;
    if (fi - lastOnsetFrame < minGapFrames) continue;

    // Require real vocal presence right after onset
    const postPeak = Math.max(peak[fi], peak[fi + 1], peak[fi + 2]);
    if (postPeak < 42) continue;

    // Local mean threshold
    const w0 = Math.max(0, fi - winHalf);
    const w1 = Math.min(frames - 1, fi + winHalf);
    let localSum = 0;
    for (let k = w0; k <= w1; k++) localSum += flux[k];
    const localMean = localSum / (w1 - w0 + 1);
    if (cur < localMean * 1.48 + fluxFloor * 0.55) continue;

    // Backtrack 1 frame if energy rise starts right before flux peak
    let exactFrame = fi;
    if (fi > 1 && flux[fi - 1] > cur * 0.45 && rms[fi - 1] > 18) {
      exactFrame = fi - 1;
    }
    lastOnsetFrame = exactFrame;
    onsetList.push(Number((exactFrame / fps).toFixed(3)));
  }
  const onsetsSec = new Float32Array(onsetList);

  // --- YIN Pitch Contour (F0) @ 50fps (20ms step, interpolated to 100fps) ---
  const pitchNorm = new Uint8Array(frames);
  const pitchNoteList = [];

  if (computePitch && totalSamples >= 512) {
    const yinWin = Math.min(512, Math.max(256, Math.round(sr * 0.032))); // 32ms window
    const halfWin = yinWin >> 1;
    // Vocal F0 range: ~95 Hz (G2) .. ~980 Hz (B5)
    const tauMin = Math.max(8, Math.floor(sr / 980));
    const tauMax = Math.min(halfWin - 2, Math.ceil(sr / 95));
    const yinBuf = new Float32Array(tauMax + 2);
    const rawMidi = new Float32Array(frames); // 0 = unvoiced

    const stepFrames = Math.max(1, Math.round(fps / 33)); // ~30ms stride (33Hz tracks 5-7Hz vibrato cleanly)
    for (let fi = 0; fi < frames; fi += stepFrames) {
      if (rms[fi] < 32) continue;
      // Skip strongly unvoiced pure sibilants
      if (sibilant[fi] > 195 && rms[fi] < 90) continue;

      const s0 = fi * hop;
      if (s0 + yinWin >= totalSamples) break;

      // Step 1 & 2: Difference function d(tau) (stride-2 subsampling = 8kHz effective, 4x faster, exact for F0 < 1kHz) + CMNDF
      yinBuf[0] = 1;
      let runningSum = 0;
      let bestTau = -1;
      let bestVal = 1;
      const yinThresh = 0.16;

      for (let tau = 1; tau <= tauMax; tau++) {
        let diff = 0;
        for (let j = 0; j < halfWin; j += 2) {
          const d = mono[s0 + j] - mono[s0 + j + tau];
          diff += d * d;
        }
        runningSum += diff;
        const cmndf = runningSum > 1e-12 ? (diff * tau) / runningSum : 1;
        yinBuf[tau] = cmndf;

        if (tau >= tauMin) {
          if (cmndf < yinThresh) {
            bestVal = cmndf;
            bestTau = tau;
            // Walk to true local minimum
            while (tau + 1 <= tauMax) {
              let nextDiff = 0;
              const nt = tau + 1;
              for (let j = 0; j < halfWin; j += 2) {
                const d = mono[s0 + j] - mono[s0 + j + nt];
                nextDiff += d * d;
              }
              runningSum += nextDiff;
              const nextCm = runningSum > 1e-12 ? (nextDiff * nt) / runningSum : 1;
              yinBuf[nt] = nextCm;
              if (nextCm < bestVal) {
                tau = nt;
                bestVal = nextCm;
                bestTau = nt;
              } else {
                break;
              }
            }
            break;
          } else if (cmndf < bestVal) {
            bestVal = cmndf;
            bestTau = tau;
          }
        }
      }

      if (bestTau >= tauMin && bestVal < 0.24) {
        // Parabolic interpolation around bestTau
        let refinedTau = bestTau;
        if (bestTau > tauMin && bestTau < tauMax) {
          const a = yinBuf[bestTau - 1];
          const b = yinBuf[bestTau];
          const c = yinBuf[bestTau + 1];
          const denom = 2 * (2 * b - a - c);
          if (Math.abs(denom) > 1e-6) {
            refinedTau = bestTau + (a - c) / denom;
          }
        }
        const hz = sr / Math.max(tauMin, refinedTau);
        if (hz >= 95 && hz <= 980) {
          const midi = 69 + 12 * Math.log2(hz / 440);
          for (let k = 0; k < stepFrames && fi + k < frames; k++) {
            rawMidi[fi + k] = midi;
          }
        }
      }
    }

    // 5-frame median filter to remove single-frame octave glitches
    const cleanMidi = new Float32Array(frames);
    let minMidi = 999;
    let maxMidi = 0;
    const med = new Float32Array(5);

    for (let fi = 0; fi < frames; fi++) {
      if (rawMidi[fi] <= 0) continue;
      let cnt = 0;
      for (let k = -2; k <= 2; k++) {
        const idx = fi + k;
        if (idx >= 0 && idx < frames && rawMidi[idx] > 0) {
          med[cnt++] = rawMidi[idx];
        }
      }
      if (cnt < 2) continue;
      // Insertion sort tiny buffer
      for (let a = 1; a < cnt; a++) {
        const key = med[a];
        let b = a - 1;
        while (b >= 0 && med[b] > key) {
          med[b + 1] = med[b];
          b--;
        }
        med[b + 1] = key;
      }
      const mVal = med[cnt >> 1];
      cleanMidi[fi] = mVal;
      if (mVal < minMidi) minMidi = mVal;
      if (mVal > maxMidi) maxMidi = mVal;
    }

    // Normalize pitch smoothly to the song's vocal range (padded to >=16 semitones so melodies aren't exaggerated)
    if (maxMidi > minMidi) {
      const center = (minMidi + maxMidi) * 0.5;
      const span = Math.max(16, Math.min(36, (maxMidi - minMidi) + 4));
      const loM = center - span * 0.5;
      const hiM = center + span * 0.5;
      for (let fi = 0; fi < frames; fi++) {
        const m = cleanMidi[fi];
        if (m > 0) {
          const norm = Math.max(0.05, Math.min(0.95, (m - loM) / (hiM - loM)));
          pitchNorm[fi] = Math.max(1, Math.min(255, Math.round(norm * 255)));
        }
      }

      // Group contiguous voiced pitch frames into flat Melodyne-like note pills (startSec, endSec, avgNorm)
      let segStart = -1;
      let segSum = 0;
      let segCount = 0;
      let segLastMidi = 0;
      const flushSeg = (endFi) => {
        if (segStart >= 0 && segCount >= 4) {
          const avgNorm = segSum / segCount;
          pitchNoteList.push(segStart / fps, endFi / fps, avgNorm);
        }
        segStart = -1;
        segSum = 0;
        segCount = 0;
        segLastMidi = 0;
      };
      for (let fi = 0; fi < frames; fi++) {
        const m = cleanMidi[fi];
        const pn = pitchNorm[fi];
        if (m <= 0 || pn === 0) {
          flushSeg(fi);
          continue;
        }
        if (segStart < 0) {
          segStart = fi;
          segSum = pn;
          segCount = 1;
          segLastMidi = m;
        } else if (Math.abs(m - segLastMidi) > 1.8) {
          flushSeg(fi);
          segStart = fi;
          segSum = pn;
          segCount = 1;
          segLastMidi = m;
        } else {
          segSum += pn;
          segCount++;
          segLastMidi = segLastMidi * 0.75 + m * 0.25;
        }
      }
      flushSeg(frames);
    }
  }

  return {
    frames,
    fps,
    durationSec,
    isVocalStem,
    peak,
    rms,
    sibilant,
    activity,
    bandLow,
    bandMid,
    bandHigh,
    pitchNorm,
    pitchNotes: new Float32Array(pitchNoteList),
    onsetsSec
  };
}

export function analyzeVocalWaveformSync(monoInput, sampleRate, opts = {}) {
  return analyzeVocalWaveformCore(monoInput, sampleRate, opts);
}

/**
 * Binary search for nearest acoustic onset within `±toleranceSec` (default ±15ms).
 * Returns snapped second (number) or null if no onset is within tolerance.
 */
export function findNearestOnsetSec(onsetsSec, targetSec, toleranceSec = 0.015) {
  if (!onsetsSec || onsetsSec.length === 0 || !Number.isFinite(targetSec)) return null;
  const n = onsetsSec.length;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (onsetsSec[mid] < targetSec) lo = mid + 1;
    else hi = mid;
  }
  let bestSec = null;
  let bestDist = toleranceSec + 1e-9;
  for (let i = Math.max(0, lo - 1); i <= Math.min(n - 1, lo + 1); i++) {
    const d = Math.abs(onsetsSec[i] - targetSec);
    if (d <= bestDist) {
      bestDist = d;
      bestSec = onsetsSec[i];
    }
  }
  return bestSec;
}

/**
 * Create a self-contained Blob Web Worker for off-thread DSP analysis.
 * Safe under Electron `sandbox: true` + `file://`.
 */
export function createVocalWaveformWorker() {
  if (typeof Worker !== "function" || typeof Blob !== "function" || typeof URL === "undefined") {
    return null;
  }
  const src = `
${analyzeVocalWaveformCore.toString()}
self.onmessage = function(ev) {
  var d = ev.data || {};
  try {
    var mono = d.mono instanceof Float32Array ? d.mono : new Float32Array(d.mono || 0);
    var res = analyzeVocalWaveformCore(mono, d.sr || 16000, {
      fps: d.fps || 100,
      isVocalStem: Boolean(d.isVocalStem),
      computePitch: d.computePitch !== false
    });
    var transfers = [
      res.peak.buffer,
      res.rms.buffer,
      res.sibilant.buffer,
      res.activity.buffer,
      res.bandLow.buffer,
      res.bandMid.buffer,
      res.bandHigh.buffer,
      res.pitchNorm.buffer,
      res.pitchNotes.buffer,
      res.onsetsSec.buffer
    ];
    self.postMessage({ id: d.id, ok: true, result: res }, transfers);
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, err: String(err && err.message || err) });
  }
};
`;
  const blob = new Blob([src], { type: "application/javascript" });
  const url = URL.createObjectURL(blob);
  const worker = new Worker(url);
  try {
    URL.revokeObjectURL(url);
  } catch {
    // ignore
  }
  return worker;
}
