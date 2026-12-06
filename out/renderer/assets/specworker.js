/**
 * Off-thread Radix-2 STFT spectrogram worker factory (Blob URL safe under Electron
 * `sandbox: true` + `file://`) plus synchronous headless fallback `computeSpectrogramSync`.
 *
 * Zero top-level DOM/Worker access so this module can also be imported directly under Node.
 */

function computeSpectrogramCore(monoFloat32, sr, fps, nb, onProgress) {
  const sampleRate = Number(sr) > 0 ? Number(sr) : 44100;
  const targetFps = Number(fps) > 0 ? Number(fps) : 60;
  const numBins = Number(nb) > 0 ? Math.floor(Number(nb)) : 96;
  const mono =
    monoFloat32 instanceof Float32Array
      ? monoFloat32
      : new Float32Array(monoFloat32 || 0);

  const N = 2048;
  const halfN = N >> 1;
  const hop = Math.max(1, Math.round(sampleRate / targetFps));
  const frames = mono.length > 0 ? Math.ceil(mono.length / hop) : 0;

  if (frames === 0) {
    return {
      spec: new Uint8Array(0),
      frames: 0,
      bins: numBins,
      fps: targetFps,
    };
  }

  // Precompute Radix-2 bit-reversal table and twiddle factors for N = 2048
  const bits = 11; // log2(2048)
  const rev = new Uint32Array(N);
  for (let i = 0; i < N; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) {
      if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    }
    rev[i] = r;
  }

  const twoPi = 2 * Math.PI;
  const cosTbl = new Float32Array(halfN);
  const sinTbl = new Float32Array(halfN);
  for (let k = 0; k < halfN; k++) {
    const ang = (twoPi * k) / N;
    cosTbl[k] = Math.cos(ang);
    sinTbl[k] = -Math.sin(ang);
  }

  // Precompute Hann window
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((twoPi * i) / (N - 1));
  }

  // Log-spaced frequency bin boundaries: 40 Hz .. min(14000, 0.95 * sr / 2)
  const fMin = 40;
  const fMax = Math.max(fMin * 1.1, Math.min(14000, 0.95 * (sampleRate / 2)));
  const ratio = fMax / fMin;
  const df = sampleRate / N;
  const binIdx = new Int32Array(numBins + 1);
  for (let b = 0; b <= numBins; b++) {
    const freq = fMin * Math.pow(ratio, b / numBins);
    binIdx[b] = Math.max(1, Math.min(halfN - 1, Math.floor(freq / df)));
  }

  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const raw = new Float32Array(frames * numBins);
  const invLog10 = 1 / Math.LN10;
  const monoLen = mono.length;

  // Frame STFT pass
  for (let f = 0; f < frames; f++) {
    const center = f * hop;
    const start = center - halfN;

    for (let i = 0; i < N; i++) {
      const idx = start + i;
      re[i] = idx >= 0 && idx < monoLen ? mono[idx] * win[i] : 0;
      im[i] = 0;
    }

    // In-place Radix-2 Cooley-Tukey FFT
    for (let i = 0; i < N; i++) {
      const j = rev[i];
      if (j > i) {
        let tmp = re[i];
        re[i] = re[j];
        re[j] = tmp;
        tmp = im[i];
        im[i] = im[j];
        im[j] = tmp;
      }
    }

    for (let size = 2; size <= N; size <<= 1) {
      const halfSize = size >> 1;
      const step = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0, tw = 0; j < halfSize; j++, tw += step) {
          const u = i + j;
          const v = u + halfSize;
          const c = cosTbl[tw];
          const s = sinTbl[tw];
          const tr = re[v] * c - im[v] * s;
          const ti = re[v] * s + im[v] * c;
          re[v] = re[u] - tr;
          im[v] = im[u] - ti;
          re[u] += tr;
          im[u] += ti;
        }
      }
    }

    const frameOff = f * numBins;
    for (let b = 0; b < numBins; b++) {
      const k0 = binIdx[b];
      const k1 = Math.max(k0 + 1, binIdx[b + 1]);
      let maxMagSq = 0;
      for (let k = k0; k < k1 && k < halfN; k++) {
        const rr = re[k];
        const ii = im[k];
        const magSq = rr * rr + ii * ii;
        if (magSq > maxMagSq) maxMagSq = magSq;
      }
      const mag = Math.sqrt(maxMagSq);
      const db = 20 * Math.log(mag / 512 + 1e-6) * invLog10;
      let norm = (db + 75) / 65;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      raw[frameOff + b] = norm * (1 + (0.5 * b) / numBins);
    }

    if (onProgress && f > 0 && f % 400 === 0) {
      onProgress(f / frames);
    }
  }

  // Estimate 95th percentile (subsampled stride 7 for speed, exact on small inputs)
  const totalCells = raw.length;
  const stride = totalCells > 1024 ? 7 : 1;
  const sampleCount = Math.ceil(totalCells / stride);
  const sampleBuf = new Float32Array(sampleCount);
  for (let i = 0, p = 0; i < totalCells; i += stride, p++) {
    sampleBuf[p] = raw[i];
  }
  sampleBuf.sort();
  const p95Idx = Math.min(sampleCount - 1, Math.floor(sampleCount * 0.95));
  const p95 = sampleBuf[p95Idx] || 1;
  const gain = 0.85 / Math.max(0.2, p95);

  // Normalize, apply IIR temporal decay `max(x, prev * 0.84)`, and quantize to Uint8Array
  const spec = new Uint8Array(totalCells);
  for (let f = 0; f < frames; f++) {
    const frameOff = f * numBins;
    const prevOff = frameOff - numBins;
    for (let b = 0; b < numBins; b++) {
      const idx = frameOff + b;
      let x = raw[idx] * gain;
      if (x < 0) x = 0;
      else if (x > 1) x = 1;
      const prev = f > 0 ? raw[prevOff + b] : 0;
      const decayed = prev * 0.84;
      const val = x > decayed ? x : decayed;
      raw[idx] = val;
      const q = Math.round(val * 255);
      spec[idx] = q < 0 ? 0 : q > 255 ? 255 : q;
    }
  }

  return {
    spec,
    frames,
    bins: numBins,
    fps: targetFps,
  };
}

/**
 * Synchronous headless spectrogram computation (usable in Node tests or fallback).
 *
 * @param {Float32Array} monoFloat32 Mono PCM samples in `[-1, 1]`
 * @param {number} sr Sample rate in Hz (e.g. `44100`)
 * @param {number} [fps=60] Output spectrogram frame rate
 * @param {number} [nb=96] Number of log-spaced frequency bins
 * @returns {{ spec: Uint8Array, frames: number, bins: number, fps: number }}
 */
export function computeSpectrogramSync(monoFloat32, sr, fps = 60, nb = 96) {
  return computeSpectrogramCore(monoFloat32, sr, fps, nb, null);
}

const WORKER_SOURCE = `"use strict";
${computeSpectrogramCore.toString()}
self.onmessage = function (ev) {
  const data = ev && ev.data ? ev.data : {};
  const id = data.id;
  const mono = data.mono;
  const sr = data.sr || 44100;
  const fps = data.fps || 60;
  const nb = data.nb || 96;
  try {
    const res = computeSpectrogramCore(mono, sr, fps, nb, function (progress) {
      self.postMessage({ id, progress });
    });
    self.postMessage(
      { id, spec: res.spec, frames: res.frames, bins: res.bins, fps: res.fps },
      [res.spec.buffer]
    );
  } catch (err) {
    self.postMessage({
      id,
      err: String((err && err.message) || err),
    });
  }
};
`;

/**
 * Create a sandbox-safe (`file://` + Electron `sandbox: true`) Web Worker backed by
 * a same-origin `Blob` URL, with wrapped `terminate()` that revokes the `Blob` URL.
 *
 * @returns {Worker}
 */
export function createSpecWorker() {
  if (
    typeof Worker === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    throw new Error("Web Worker / Blob URL API is unavailable in this environment");
  }

  const blob = new Blob([WORKER_SOURCE], { type: "application/javascript" });
  const blobUrl = URL.createObjectURL(blob);
  const worker = new Worker(blobUrl);

  let revoked = false;
  const revoke = () => {
    if (!revoked) {
      revoked = true;
      try {
        URL.revokeObjectURL(blobUrl);
      } catch (_) {
        // Ignore revoke failures during page teardown
      }
    }
  };

  const origTerminate = worker.terminate.bind(worker);
  worker.terminate = () => {
    revoke();
    return origTerminate();
  };
  worker.addEventListener("error", () => {
    revoke();
  });

  return worker;
}
