// Real-time stereo WSOLA overlap-add pitch shifter for KaraStudio live preview.
// Shifts pitch (-12st .. +12st) with zero tempo change and phase-coherent stereo imaging.
// When semitones === 0, crossfades smoothly to bit-exact zero-latency dry bypass.

const WSOLA_WORKLET_SOURCE = `
class KaraStudioWsolaPitchProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.BUF_SIZE = 32768;
    this.BUF_MASK = 32767;
    this.N = 2048;
    this.H = 1024;
    this.SEARCH = 256;
    this.CORR_LEN = 512;
    this.SAFETY_DELAY = 3600;

    this.inL = new Float32Array(this.BUF_SIZE);
    this.inR = new Float32Array(this.BUF_SIZE);
    this.writePos = this.SAFETY_DELAY + this.N;

    this.outL = new Float32Array(this.N);
    this.outR = new Float32Array(this.N);
    this.outRead = this.H;

    this.hann = new Float32Array(this.N);
    for (let i = 0; i < this.N; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / this.N));
    }

    this.semitones = 0;
    this.ratio = 1;
    this.wetMix = 0;
    this.targetWet = 0;
    this.prevGrainStart = this.writePos - this.SAFETY_DELAY - this.H;
    this.prevRatio = 1;

    this.port.onmessage = (ev) => {
      const d = ev.data;
      if (d && typeof d.semitones === "number" && Number.isFinite(d.semitones)) {
        const clamped = Math.max(-12, Math.min(12, d.semitones));
        this.semitones = clamped;
        this.ratio = Math.pow(2, clamped / 12);
        this.targetWet = Math.abs(clamped) >= 0.01 ? 1 : 0;
      }
    };
  }

  sampleHermite(buf, pos) {
    const mask = this.BUF_MASK;
    const i0 = Math.floor(pos);
    const f = pos - i0;
    const xm1 = buf[(i0 - 1) & mask];
    const x0 = buf[i0 & mask];
    const x1 = buf[(i0 + 1) & mask];
    const x2 = buf[(i0 + 2) & mask];
    const c0 = x0;
    const c1 = 0.5 * (x1 - xm1);
    const c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    return ((c3 * f + c2) * f + c1) * f + c0;
  }

  synthesizeGrain() {
    const N = this.N;
    const H = this.H;
    const mask = this.BUF_MASK;
    const inL = this.inL;
    const inR = this.inR;
    const outL = this.outL;
    const outR = this.outR;
    const hann = this.hann;

    // Shift second half of overlap buffer into first half
    for (let i = 0; i < H; i++) {
      outL[i] = outL[i + H];
      outR[i] = outR[i + H];
      outL[i + H] = 0;
      outR[i + H] = 0;
    }

    const ratio = this.ratio;
    const basePos = this.writePos - this.SAFETY_DELAY;
    let bestDelta = 0;

    if (Math.abs(this.semitones) >= 0.01) {
      const refStart = Math.round(this.prevGrainStart + H * this.prevRatio);
      const maxValidRef = this.writePos - this.CORR_LEN - 16;
      const minValidRef = this.writePos - this.BUF_SIZE + 64;
      if (refStart >= minValidRef && refStart <= maxValidRef) {
        let bestScore = -Infinity;
        let bestCoarse = 0;
        const S = this.SEARCH;
        const CL = this.CORR_LEN;
        // Coarse search (step 4)
        for (let d = -S; d <= S; d += 4) {
          const cand = basePos + d;
          let dot = 0;
          let eRef = 1e-9;
          let eCand = 1e-9;
          for (let k = 0; k < CL; k += 4) {
            const rv = inL[(refStart + k) & mask] + inR[(refStart + k) & mask];
            const cv = inL[(cand + k) & mask] + inR[(cand + k) & mask];
            dot += rv * cv;
            eRef += rv * rv;
            eCand += cv * cv;
          }
          const score = dot / Math.sqrt(eRef * eCand);
          if (score > bestScore) {
            bestScore = score;
            bestCoarse = d;
          }
        }
        // Fine refinement around bestCoarse (step 1)
        bestDelta = bestCoarse;
        const lo = Math.max(-S, bestCoarse - 4);
        const hi = Math.min(S, bestCoarse + 4);
        for (let d = lo; d <= hi; d++) {
          const cand = basePos + d;
          let dot = 0;
          let eRef = 1e-9;
          let eCand = 1e-9;
          for (let k = 0; k < CL; k += 2) {
            const rv = inL[(refStart + k) & mask] + inR[(refStart + k) & mask];
            const cv = inL[(cand + k) & mask] + inR[(cand + k) & mask];
            dot += rv * cv;
            eRef += rv * rv;
            eCand += cv * cv;
          }
          const score = dot / Math.sqrt(eRef * eCand);
          if (score > bestScore) {
            bestScore = score;
            bestDelta = d;
          }
        }
      }
    }

    const grainStart = basePos + bestDelta;
    for (let i = 0; i < N; i++) {
      const srcPos = grainStart + i * ratio;
      const w = hann[i];
      outL[i] += this.sampleHermite(inL, srcPos) * w;
      outR[i] += this.sampleHermite(inR, srcPos) * w;
    }

    this.prevGrainStart = grainStart;
    this.prevRatio = ratio;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const dstL = output[0];
    const dstR = output.length > 1 ? output[1] : null;
    const blockLen = dstL.length;

    const srcL = input && input.length > 0 ? input[0] : null;
    const srcR = input && input.length > 1 ? input[1] : srcL;

    const mask = this.BUF_MASK;
    const inL = this.inL;
    const inR = this.inR;

    for (let i = 0; i < blockLen; i++) {
      const sL = srcL ? srcL[i] : 0;
      const sR = srcR ? srcR[i] : 0;
      inL[this.writePos & mask] = sL;
      inR[this.writePos & mask] = sR;
      this.writePos++;

      if (this.outRead >= this.H) {
        this.synthesizeGrain();
        this.outRead = 0;
      }

      const wL = this.outL[this.outRead];
      const wR = this.outR[this.outRead];
      this.outRead++;

      if (this.wetMix < this.targetWet) {
        this.wetMix = Math.min(this.targetWet, this.wetMix + 0.0014);
      } else if (this.wetMix > this.targetWet) {
        this.wetMix = Math.max(this.targetWet, this.wetMix - 0.0014);
      }

      const wet = this.wetMix;
      if (wet <= 0.0001) {
        dstL[i] = sL;
        if (dstR) dstR[i] = sR;
      } else if (wet >= 0.9999) {
        dstL[i] = wL;
        if (dstR) dstR[i] = wR;
      } else {
        const dry = 1 - wet;
        dstL[i] = sL * dry + wL * wet;
        if (dstR) dstR[i] = sR * dry + wR * wet;
      }
    }

    return true;
  }
}

registerProcessor("karastudio-wsola-pitch", KaraStudioWsolaPitchProcessor);
`;

class LivePitchEngine {
  constructor() {
    this.ctx = null;
    this.inputBus = null;
    this.workletNode = null;
    this.fallbackNode = null;
    this.bypassActive = true;
    this.initPromise = null;
    this.connectedMap = new WeakMap();
    this.connectedCount = 0;
    this.semitones = 0;
    this.mode = "idle";
  }

  _createFallbackShifter(ctx) {
    // Pure JS fallback (ScriptProcessorNode) in case AudioWorklet is unavailable
    const BUF_SIZE = 32768;
    const BUF_MASK = 32767;
    const N = 2048;
    const H = 1024;
    const SAFETY_DELAY = 3600;
    const inL = new Float32Array(BUF_SIZE);
    const inR = new Float32Array(BUF_SIZE);
    const outL = new Float32Array(N);
    const outR = new Float32Array(N);
    const hann = new Float32Array(N);
    for (let i = 0; i < N; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N));
    let writePos = SAFETY_DELAY + N;
    let outRead = H;
    let wetMix = 0;
    const sampleLin = (buf, pos) => {
      const i0 = Math.floor(pos);
      const f = pos - i0;
      return buf[i0 & BUF_MASK] * (1 - f) + buf[(i0 + 1) & BUF_MASK] * f;
    };
    const proc = ctx.createScriptProcessor(1024, 2, 2);
    proc.onaudioprocess = (ev) => {
      const sL = ev.inputBuffer.getChannelData(0);
      const sR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : sL;
      const dL = ev.outputBuffer.getChannelData(0);
      const dR = ev.outputBuffer.numberOfChannels > 1 ? ev.outputBuffer.getChannelData(1) : null;
      const st = this.semitones;
      const ratio = Math.pow(2, st / 12);
      const targetWet = Math.abs(st) >= 0.01 ? 1 : 0;
      for (let i = 0; i < dL.length; i++) {
        inL[writePos & BUF_MASK] = sL[i];
        inR[writePos & BUF_MASK] = sR[i];
        writePos++;
        if (outRead >= H) {
          for (let j = 0; j < H; j++) {
            outL[j] = outL[j + H];
            outR[j] = outR[j + H];
            outL[j + H] = 0;
            outR[j + H] = 0;
          }
          const gStart = writePos - SAFETY_DELAY;
          for (let j = 0; j < N; j++) {
            const p = gStart + j * ratio;
            const w = hann[j];
            outL[j] += sampleLin(inL, p) * w;
            outR[j] += sampleLin(inR, p) * w;
          }
          outRead = 0;
        }
        const wL = outL[outRead];
        const wR = outR[outRead];
        outRead++;
        if (wetMix < targetWet) wetMix = Math.min(targetWet, wetMix + 0.0014);
        else if (wetMix > targetWet) wetMix = Math.max(targetWet, wetMix - 0.0014);
        if (wetMix <= 0.0001) {
          dL[i] = sL[i];
          if (dR) dR[i] = sR[i];
        } else {
          const dry = 1 - wetMix;
          dL[i] = sL[i] * dry + wL * wetMix;
          if (dR) dR[i] = sR[i] * dry + wR * wetMix;
        }
      }
    };
    return proc;
  }

  ensureContext() {
    if (this.ctx) return this.ctx;
    const AC = typeof window !== "undefined" ? window.AudioContext || window.webkitAudioContext : null;
    if (!AC) return null;
    const ctx = new AC({ latencyHint: "interactive" });
    const inputBus = ctx.createGain();
    inputBus.gain.value = 1;
    // Connect direct bypass initially so audio is never silent during async worklet load
    inputBus.connect(ctx.destination);
    this.ctx = ctx;
    this.inputBus = inputBus;
    this.bypassActive = true;
    this.mode = "bypass-loading";

    this.initPromise = (async () => {
      try {
        if (ctx.audioWorklet && typeof URL !== "undefined" && typeof Blob !== "undefined") {
          const blob = new Blob([WSOLA_WORKLET_SOURCE], { type: "application/javascript" });
          const blobUrl = URL.createObjectURL(blob);
          try {
            await ctx.audioWorklet.addModule(blobUrl);
          } finally {
            URL.revokeObjectURL(blobUrl);
          }
          const node = new AudioWorkletNode(ctx, "karastudio-wsola-pitch", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [2]
          });
          node.port.postMessage({ semitones: this.semitones });
          try {
            inputBus.disconnect(ctx.destination);
          } catch {
          }
          inputBus.connect(node);
          node.connect(ctx.destination);
          this.workletNode = node;
          this.bypassActive = false;
          this.mode = "worklet";
          return;
        }
      } catch (err) {
        console.warn("[LivePitchEngine] AudioWorklet init failed, using ScriptProcessor fallback:", err);
      }
      try {
        const fb = this._createFallbackShifter(ctx);
        try {
          inputBus.disconnect(ctx.destination);
        } catch {
        }
        inputBus.connect(fb);
        fb.connect(ctx.destination);
        this.fallbackNode = fb;
        this.bypassActive = false;
        this.mode = "fallback";
      } catch (err2) {
        console.warn("[LivePitchEngine] Fallback init failed:", err2);
        this.mode = "bypass-error";
      }
    })();

    return ctx;
  }

  connectElement(el) {
    if (!el || !this.ctx || !this.inputBus) return false;
    if (this.connectedMap.has(el)) return true;
    try {
      const src = this.ctx.createMediaElementSource(el);
      src.connect(this.inputBus);
      this.connectedMap.set(el, src);
      this.connectedCount++;
      return true;
    } catch {
      return false;
    }
  }

  sync(mediaElements, pitchSemitones, shouldResume = false) {
    const clean = Number.isFinite(Number(pitchSemitones))
      ? Math.max(-12, Math.min(12, Number(pitchSemitones)))
      : 0;
    this.semitones = clean;

    // Stay completely dormant at 0st if AudioContext was never initialized yet
    if (!this.ctx && Math.abs(clean) < 0.05) {
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    if (Array.isArray(mediaElements)) {
      for (const el of mediaElements) {
        if (el) this.connectElement(el);
      }
    }

    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ semitones: clean });
      } catch {
      }
    }

    if (shouldResume && ctx.state === "suspended") {
      void ctx.resume().catch(() => {
      });
    }
  }

  resumeIfActive() {
    if (this.ctx && this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {
      });
    }
  }

  getDebugInfo() {
    return {
      active: Boolean(this.ctx),
      state: this.ctx ? this.ctx.state : "dormant",
      mode: this.mode,
      semitones: this.semitones,
      ratio: Number(Math.pow(2, this.semitones / 12).toFixed(5)),
      connectedCount: this.connectedCount
    };
  }
}

export const livePitchEngine = new LivePitchEngine();
export { WSOLA_WORKLET_SOURCE };
