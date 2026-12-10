// Karamax Studio Vocal Waveform, 3-Band Matte RGB, Pitch (F0) & Onset Snap Addon
// Option A: Premiere Teal & Slate — Strict flat-dark workstation palette (zero neon glow)

import { u as useStudioStore } from "../index-BMfrwukX.js";
import {
  createVocalWaveformWorker,
  analyzeVocalWaveformSync,
  findNearestOnsetSec
} from "./vocalWaveformDsp.js";

const API_BASE = "http://127.0.0.1:3008";
const PREFS_STORAGE_KEY = "kmx_vocal_wave_prefs_v1";
const ONSET_SNAP_TOLERANCE_SEC = 0.015; // ±15ms magnetic onset snap
const MAX_CACHE_ENTRIES = 4;

// Option A: Premiere Teal & Slate (approved flat-dark studio palette)
const PALETTE_A = Object.freeze({
  wellBg: "#14161A",
  centerLine: "rgba(255, 255, 255, 0.055)",
  gridLine: "rgba(255, 255, 255, 0.038)",
  mediaEndShade: "rgba(0, 0, 0, 0.28)",
  mediaEndLine: "rgba(255, 255, 255, 0.14)",
  // Vocal 2-layer + Beat
  beatBar: "rgba(59, 77, 94, 0.42)",
  vocalPeak: "#298C82",
  vocalRms: "#46BDB0",
  sibPeak: "#8AA8C4",
  sibRms: "#B5CFE6",
  activityWell: "#101215",
  activityBar: "rgba(62, 179, 167, 0.72)",
  // Onset Snap guides
  onsetLine: "rgba(181, 207, 230, 0.22)",
  onsetActiveLine: "rgba(127, 179, 213, 0.88)",
  onsetTick: "#7FB3D5",
  // Mode 2: Studio Matte 3-Band RGB
  rgbLow: "#324961",
  rgbMid: "#3A9E93",
  rgbHigh: "#C2D3E4",
  // Mode 3: Studio Matte Pitch Contour (F0)
  pitchGrid: "rgba(255, 255, 255, 0.04)",
  pitchGhost: "rgba(75, 102, 122, 0.26)",
  pitchPillFill: "rgba(56, 178, 166, 0.16)",
  pitchPillStroke: "rgba(56, 178, 166, 0.42)",
  pitchLine: "#58C2B7"
});

const MODE_OPTIONS = Object.freeze([
  Object.freeze({ id: "vocal", label: "Sóng Vocal (Chồng Beat mờ)", btnLabel: "Sóng Vocal" }),
  Object.freeze({ id: "rgb", label: "Sóng màu RGB (3 dải tần)", btnLabel: "Sóng RGB" }),
  Object.freeze({ id: "pitch", label: "Đường cao độ Pitch (F0)", btnLabel: "Cao độ F0" }),
  Object.freeze({ id: "default", label: "Sóng Gốc mặc định", btnLabel: "Sóng Gốc" })
]);

const CARET_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" class="kmx-vw-caret"><path d="M4.22 6.22a.75.75 0 0 1 1.06 0L8 8.94l2.72-2.72a.75.75 0 1 1 1.06 1.06l-3.25 3.25a.75.75 0 0 1-1.06 0L4.22 7.28a.75.75 0 0 1 0-1.06Z"/></svg>';

function loadPrefs() {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(PREFS_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      const mode = ["vocal", "rgb", "pitch", "default"].includes(parsed?.mode) ? parsed.mode : "default";
      const onsetSnap = parsed?.onsetSnap === true;
      return { mode, onsetSnap };
    }
  } catch {
    // ignore
  }
  return { mode: "default", onsetSnap: false };
}

function savePrefs(prefs) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ mode: prefs.mode, onsetSnap: Boolean(prefs.onsetSnap) }));
    }
  } catch {
    // ignore
  }
}

function parseRulerLabelToSec(txt) {
  const clean = String(txt || "").trim();
  const m = clean.match(/^(\d+):(\d+(?:\.\d+)?)$/);
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

function round3(v) {
  return Number(Number(v).toFixed(3));
}

/**
 * Pure magnetic ±15ms onset snapping helper applied to a Timeline drag's `lyricsLines` patch.
 * Exported for automated unit testing.
 */
export function applyOnsetSnapToLyricsPatch(prevLines, nextLines, onsetsSec, toleranceSec = ONSET_SNAP_TOLERANCE_SEC) {
  if (
    !Array.isArray(prevLines) ||
    !Array.isArray(nextLines) ||
    prevLines.length !== nextLines.length ||
    !onsetsSec ||
    onsetsSec.length === 0
  ) {
    return { lines: nextLines, snappedSec: null };
  }

  const changedIndices = [];
  for (let i = 0; i < nextLines.length; i++) {
    if (nextLines[i] !== prevLines[i]) changedIndices.push(i);
  }
  if (changedIndices.length === 0) return { lines: nextLines, snappedSec: null };

  // Case 1: Multiple lines shifted together (line-move multi) -> snap lead line's startTime
  if (changedIndices.length > 1) {
    const leadIdx = changedIndices[0];
    const prevLead = prevLines[leadIdx];
    const nextLead = nextLines[leadIdx];
    if (!prevLead || !nextLead || !Number.isFinite(nextLead.startTime)) {
      return { lines: nextLines, snappedSec: null };
    }
    const snapT = findNearestOnsetSec(onsetsSec, nextLead.startTime, toleranceSec);
    if (snapT === null || Math.abs(snapT - nextLead.startTime) < 0.0005) {
      return { lines: nextLines, snappedSec: null };
    }
    const delta = snapT - nextLead.startTime;
    const out = nextLines.slice();
    for (const ci of changedIndices) {
      const ln = out[ci];
      if (!ln || !Array.isArray(ln.syllables)) continue;
      const newSylls = ln.syllables.map((s) => {
        const st = Math.max(0, round3(s.startTime + delta));
        const et = Math.max(st + 0.05, round3(s.endTime + delta));
        return { ...s, startTime: st, endTime: et, durationCs: Math.max(5, Math.round((et - st) * 100)) };
      });
      out[ci] = {
        ...ln,
        syllables: newSylls,
        startTime: newSylls.length ? newSylls[0].startTime : Math.max(0, round3(ln.startTime + delta)),
        endTime: newSylls.length ? newSylls[newSylls.length - 1].endTime : Math.max(0.05, round3(ln.endTime + delta))
      };
    }
    return { lines: out, snappedSec: snapT };
  }

  // Case 2: Single line modified (word-left, word-right, word-move, or single line-move)
  const li = changedIndices[0];
  const prevL = prevLines[li];
  const nextL = nextLines[li];
  if (!prevL || !nextL || !Array.isArray(prevL.syllables) || !Array.isArray(nextL.syllables)) {
    return { lines: nextLines, snappedSec: null };
  }
  if (prevL.syllables.length !== nextL.syllables.length || nextL.syllables.length === 0) {
    return { lines: nextLines, snappedSec: null };
  }

  const pSylls = prevL.syllables;
  const nSylls = nextL.syllables;
  const movedWords = [];
  for (let wi = 0; wi < nSylls.length; wi++) {
    const dS = Math.abs(nSylls[wi].startTime - pSylls[wi].startTime);
    const dE = Math.abs(nSylls[wi].endTime - pSylls[wi].endTime);
    if (dS > 0.0005 || dE > 0.0005) {
      movedWords.push({ wi, dS, dE });
    }
  }
  if (movedWords.length === 0) return { lines: nextLines, snappedSec: null };

  // Check if entire line shifted rigidly (all words moved by same delta)
  const firstDeltaS = nSylls[movedWords[0].wi].startTime - pSylls[movedWords[0].wi].startTime;
  const allRigid =
    movedWords.length === nSylls.length &&
    movedWords.every(({ wi }) => {
      const ds = nSylls[wi].startTime - pSylls[wi].startTime;
      const de = nSylls[wi].endTime - pSylls[wi].endTime;
      return Math.abs(ds - firstDeltaS) < 0.003 && Math.abs(de - firstDeltaS) < 0.003;
    });

  if (allRigid) {
    const snapT = findNearestOnsetSec(onsetsSec, nSylls[0].startTime, toleranceSec);
    if (snapT === null || Math.abs(snapT - nSylls[0].startTime) < 0.0005) {
      return { lines: nextLines, snappedSec: null };
    }
    const delta = snapT - nSylls[0].startTime;
    const newSylls = nSylls.map((s) => {
      const st = Math.max(0, round3(s.startTime + delta));
      const et = Math.max(st + 0.05, round3(s.endTime + delta));
      return { ...s, startTime: st, endTime: et, durationCs: Math.max(5, Math.round((et - st) * 100)) };
    });
    const out = nextLines.slice();
    out[li] = {
      ...nextL,
      syllables: newSylls,
      startTime: newSylls[0].startTime,
      endTime: newSylls[newSylls.length - 1].endTime
    };
    return { lines: out, snappedSec: snapT };
  }

  // Detect single word-left, single word-right, shared boundary (adjacent linked), or single word-move
  const clonedSylls = nSylls.map((s) => ({ ...s }));
  let snappedSec = null;

  if (movedWords.length === 1) {
    const { wi, dS, dE } = movedWords[0];
    const w = clonedSylls[wi];
    const prevW = wi > 0 ? clonedSylls[wi - 1] : null;
    const nextW = wi + 1 < clonedSylls.length ? clonedSylls[wi + 1] : null;

    if (dS > 0.0005 && dE <= 0.0005) {
      // word-left edge drag
      const snapT = findNearestOnsetSec(onsetsSec, w.startTime, toleranceSec);
      if (snapT !== null) {
        const minT = prevW ? prevW.endTime : 0;
        const clamped = round3(Math.max(minT, Math.min(w.endTime - 0.05, snapT)));
        if (Math.abs(clamped - snapT) < 0.002) {
          w.startTime = clamped;
          w.durationCs = Math.max(5, Math.round((w.endTime - w.startTime) * 100));
          snappedSec = clamped;
        }
      }
    } else if (dE > 0.0005 && dS <= 0.0005) {
      // word-right edge drag
      const snapT = findNearestOnsetSec(onsetsSec, w.endTime, toleranceSec);
      if (snapT !== null) {
        const maxT = nextW ? nextW.startTime : Infinity;
        const clamped = round3(Math.max(w.startTime + 0.05, Math.min(maxT, snapT)));
        if (Math.abs(clamped - snapT) < 0.002) {
          w.endTime = clamped;
          w.durationCs = Math.max(5, Math.round((w.endTime - w.startTime) * 100));
          snappedSec = clamped;
        }
      }
    } else if (dS > 0.0005 && dE > 0.0005) {
      // word-move (both start & end moved together) -> snap startTime preserving duration
      const dur = Math.max(0.05, w.endTime - w.startTime);
      const snapT = findNearestOnsetSec(onsetsSec, w.startTime, toleranceSec);
      if (snapT !== null) {
        const minT = prevW ? prevW.endTime : 0;
        const maxS = nextW ? nextW.startTime - dur : Infinity;
        if (snapT >= minT - 0.001 && snapT <= maxS + 0.001) {
          w.startTime = round3(Math.max(0, snapT));
          w.endTime = round3(w.startTime + dur);
          w.durationCs = Math.max(5, Math.round(dur * 100));
          snappedSec = w.startTime;
        }
      }
    }
  } else if (movedWords.length === 2 && movedWords[1].wi === movedWords[0].wi + 1) {
    // Adjacent linked seam drag: prevW.endTime === curW.startTime
    const leftW = clonedSylls[movedWords[0].wi];
    const rightW = clonedSylls[movedWords[1].wi];
    if (Math.abs(leftW.endTime - rightW.startTime) < 0.003) {
      const snapT = findNearestOnsetSec(onsetsSec, rightW.startTime, toleranceSec);
      if (snapT !== null) {
        const clamped = round3(Math.max(leftW.startTime + 0.05, Math.min(rightW.endTime - 0.05, snapT)));
        if (Math.abs(clamped - snapT) < 0.002) {
          leftW.endTime = clamped;
          leftW.durationCs = Math.max(5, Math.round((leftW.endTime - leftW.startTime) * 100));
          rightW.startTime = clamped;
          rightW.durationCs = Math.max(5, Math.round((rightW.endTime - rightW.startTime) * 100));
          snappedSec = clamped;
        }
      }
    }
  }

  if (snappedSec === null) return { lines: nextLines, snappedSec: null };

  const out = nextLines.slice();
  out[li] = {
    ...nextL,
    syllables: clonedSylls,
    startTime: round3(Math.min(...clonedSylls.map((s) => s.startTime))),
    endTime: round3(Math.max(...clonedSylls.map((s) => s.endTime)))
  };
  return { lines: out, snappedSec };
}

function initVocalWaveformAddon() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__kmxVocalWaveformAddonInit) return;
  window.__kmxVocalWaveformAddonInit = true;

  const prefs = loadPrefs();
  const analysisCache = new Map(); // key -> DSP result
  let worker = null;
  let activeReqId = 0;
  let activeAbort = null;
  let loadedSourceKey = "";
  let currentDsp = null;
  let isAnalyzing = false;

  // UI elements
  let toolbarBtn = null;
  let toolbarBtnLabel = null;
  let menuEl = null;
  let menuOpen = false;

  // Timeline DOM handles
  let scrollEl = null;
  let nativeWaveCanvas = null;
  let waveLaneEl = null;
  let tracksAreaEl = null;
  let waveOverlayCanvas = null;
  let onsetGuidesCanvas = null;
  let nativeStyleObs = null;
  let resizeObs = null;

  // Magnetic onset snap state during active Timeline drag
  let isDraggingLyric = false;
  let dragAltBypass = false;
  let dragBeforeLines = null;
  let activeSnapSec = null;

  function getActiveAudioSourceInfo(st) {
    if (!st) return { path: "", isVocalStem: false, duration: 0 };
    const duration = Math.max(0, Number(st.duration) || 0);
    const vocalsPath = String(st.vocalsPath || "").trim();
    const instPath = String(st.instrumentalPath || "").trim();
    const mainPath = String(st.currentVideo?.audioSourcePath || st.currentVideo?.filePath || "").trim();

    // For RGB mode on a separated track, prefer original mixed master so bass + mid + high are all present
    if (prefs.mode === "rgb" && mainPath) {
      return { path: mainPath, isVocalStem: false, duration };
    }
    if (vocalsPath) {
      return { path: vocalsPath, isVocalStem: true, duration };
    }
    if (mainPath) {
      return { path: mainPath, isVocalStem: false, duration };
    }
    if (instPath) {
      return { path: instPath, isVocalStem: false, duration };
    }
    return { path: "", isVocalStem: false, duration };
  }

  function getEffectiveRenderMode(st) {
    if (prefs.mode === "default") return "default";
    const hasVocalData = Boolean(
      (currentDsp && currentDsp.isVocalStem && currentDsp.frames > 0) ||
        st?.vocalsPath ||
        (Array.isArray(st?.vocalsWaveform) && st.vocalsWaveform.length > 0)
    );
    // Automatic graceful fallback: if user chose "Sóng Vocal" on an unseparated track, show Studio Matte 3-Band RGB!
    if (prefs.mode === "vocal" && !hasVocalData) {
      return "rgb";
    }
    return prefs.mode;
  }

  function isSpectrogramActive() {
    const btns = document.querySelectorAll("button.ks-btn");
    for (const b of btns) {
      if (b.textContent && /Phổ âm/i.test(b.textContent) && b.classList.contains("ks-btn-active")) {
        return true;
      }
    }
    return false;
  }

  function readExactPxPerSec() {
    // 1. Sub-pixel exact measurement from Timeline ruler ticks (`style.left = sec * pxPerSec`)
    if (scrollEl) {
      const inner = scrollEl.firstElementChild;
      const ruler = inner?.firstElementChild;
      if (ruler && ruler.children && ruler.children.length >= 2) {
        const first = ruler.children[0];
        const last = ruler.children[ruler.children.length - 1];
        const s0 = parseRulerLabelToSec(first.textContent);
        const s1 = parseRulerLabelToSec(last.textContent);
        const x0 = parseFloat(first.style?.left);
        const x1 = parseFloat(last.style?.left);
        if (Number.isFinite(s0) && Number.isFinite(s1) && s1 > s0 && Number.isFinite(x0) && Number.isFinite(x1) && x1 > x0) {
          return (x1 - x0) / (s1 - s0);
        }
      }
    }
    // 2. Fallback: zoom slider aria-valuenow
    const slider = document.querySelector('[aria-valuemin][aria-valuemax][title*="px/s"]');
    const vNow = Number(slider?.getAttribute?.("aria-valuenow"));
    if (Number.isFinite(vNow) && vNow >= 10) return vNow;
    return 110;
  }

  function readAudioDuration(st) {
    const dur = Number(st?.duration) || 0;
    if (dur > 0) return dur;
    if (currentDsp && currentDsp.durationSec > 0) return currentDsp.durationSec;
    const lines = st?.lyricsLines || [];
    let maxEnd = 0;
    for (let i = 0; i < lines.length; i++) {
      const e = Number(lines[i]?.endTime) || 0;
      if (e > maxEnd) maxEnd = e;
    }
    return Math.max(30, maxEnd > 0 ? maxEnd + 2 : 60);
  }

  // --- Off-thread PCM Analysis with LRU Cache ---
  function putCache(key, value) {
    if (analysisCache.has(key)) analysisCache.delete(key);
    analysisCache.set(key, value);
    while (analysisCache.size > MAX_CACHE_ENTRIES) {
      const oldestKey = analysisCache.keys().next().value;
      analysisCache.delete(oldestKey);
    }
  }

  function ensureAnalysisForCurrentTrack() {
    const st = useStudioStore.getState();
    const needAnalysis = prefs.mode !== "default" || prefs.onsetSnap;
    const src = getActiveAudioSourceInfo(st);

    if (!needAnalysis || !src.path) {
      if (!src.path) {
        loadedSourceKey = "";
        currentDsp = null;
      }
      isAnalyzing = false;
      updateToolbarBtnUi();
      scheduleDraw();
      return;
    }

    const wantPitch = true; // Only ~84ms for a 4-min track off-thread; makes switching to Pitch (F0) 0ms instant!
    const key = `${src.path}|${src.isVocalStem ? "V" : "M"}`;
    if (analysisCache.has(key)) {
      loadedSourceKey = key;
      currentDsp = analysisCache.get(key);
      isAnalyzing = false;
      updateToolbarBtnUi();
      scheduleDraw();
      return;
    }

    if (loadedSourceKey === key && isAnalyzing) return;

    loadedSourceKey = key;
    if (!currentDsp || !loadedSourceKey.startsWith(`${src.path}|`)) {
      currentDsp = null;
    }
    isAnalyzing = true;
    updateToolbarBtnUi();
    scheduleDraw();

    if (activeAbort) {
      try {
        activeAbort.abort();
      } catch {
        // ignore
      }
    }
    const reqId = ++activeReqId;
    const ac = new AbortController();
    activeAbort = ac;

    (async () => {
      try {
        const res = await window.fetch(
          `${API_BASE}/api/media/pcm?path=${encodeURIComponent(src.path)}&sr=16000&maxSec=900&maxMb=64`,
          { signal: ac.signal }
        );
        if (!res.ok) throw new Error(`PCM HTTP ${res.status}`);
        const sr = Number(res.headers.get("X-Sample-Rate")) || 16000;
        const ab = await res.arrayBuffer();
        if (reqId !== activeReqId) return;
        const mono = new Float32Array(ab);

        const finish = (dspRes) => {
          if (reqId !== activeReqId) return;
          putCache(key, dspRes);
          currentDsp = dspRes;
          isAnalyzing = false;
          updateToolbarBtnUi();
          if (menuOpen) renderMenuContents();
          scheduleDraw();
        };

        try {
          if (!worker) worker = createVocalWaveformWorker();
          if (worker) {
            const onMsg = (ev) => {
              const d = ev.data || {};
              if (d.id !== reqId) return;
              worker.removeEventListener("message", onMsg);
              if (d.ok && d.result) {
                finish(d.result);
              } else {
                finish(analyzeVocalWaveformSync(mono, sr, { fps: 100, isVocalStem: src.isVocalStem, computePitch: wantPitch }));
              }
            };
            worker.addEventListener("message", onMsg);
            worker.postMessage(
              { id: reqId, mono, sr, fps: 100, isVocalStem: src.isVocalStem, computePitch: wantPitch },
              [mono.buffer]
            );
            return;
          }
        } catch {
          // fallback to sync
        }
        finish(analyzeVocalWaveformSync(mono, sr, { fps: 100, isVocalStem: src.isVocalStem, computePitch: wantPitch }));
      } catch (err) {
        if (reqId !== activeReqId) return;
        if (err?.name !== "AbortError") {
          isAnalyzing = false;
          updateToolbarBtnUi();
          scheduleDraw();
        }
      }
    })();
  }

  // --- High-FPS Canvas Rendering (Option A: Premiere Teal & Slate) ---
  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function drawAllCanvases() {
    if (!scrollEl || !nativeWaveCanvas || !nativeWaveCanvas.isConnected) return;

    const st = useStudioStore.getState();
    const effMode = getEffectiveRenderMode(st);
    const showWaveOverlay = effMode !== "default";
    const showOnsets = Boolean(prefs.onsetSnap && currentDsp && currentDsp.onsetsSec && currentDsp.onsetsSec.length > 0);

    // Toggle visibility cleanly when user picks "Sóng Gốc mặc định" without Onsets
    if (waveOverlayCanvas) {
      waveOverlayCanvas.style.display = showWaveOverlay || showOnsets ? "" : "none";
    }
    if (onsetGuidesCanvas) {
      onsetGuidesCanvas.style.display = showOnsets ? "" : "none";
    }
    if (!showWaveOverlay && !showOnsets) return;

    const originLeft = Math.max(0, parseFloat(nativeWaveCanvas.style.left) || 0);
    const w = Math.max(100, parseFloat(nativeWaveCanvas.style.width) || scrollEl.clientWidth || 800);
    const h = Math.max(24, nativeWaveCanvas.clientHeight || parseFloat(nativeWaveCanvas.style.height) || 64);
    const pxPerSec = readExactPxPerSec();
    const audioDur = readAudioDuration(st);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const hasSpec = isSpectrogramActive();

    // 1. Render Waveform Overlay Canvas
    if (waveOverlayCanvas) {
      waveOverlayCanvas.style.left = `${originLeft}px`;
      waveOverlayCanvas.style.width = `${w}px`;
      waveOverlayCanvas.style.height = `${h}px`;
      const pxW = Math.floor(w * dpr);
      const pxH = Math.floor(h * dpr);
      if (waveOverlayCanvas.width !== pxW || waveOverlayCanvas.height !== pxH) {
        waveOverlayCanvas.width = pxW;
        waveOverlayCanvas.height = pxH;
      }
      const ctx = waveOverlayCanvas.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const mediaEndX = Math.max(0, Math.min(w, Math.ceil(audioDur * pxPerSec - originLeft)));
        const actStripH = 4;
        const usableH = Math.max(16, h - actStripH);
        const midY = usableH * 0.5;
        const maxBarH = Math.max(10, usableH - 8);

        if (showWaveOverlay) {
          // Flat dark well background (transparent when Spectrogram is active so Spectrogram shines through!)
          if (!hasSpec) {
            ctx.fillStyle = PALETTE_A.wellBg;
            ctx.fillRect(0, 0, w, h);
          }

          // Center 0dB hairline + subtle 1s grid lines
          ctx.strokeStyle = PALETTE_A.centerLine;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, Math.round(midY) + 0.5);
          ctx.lineTo(mediaEndX, Math.round(midY) + 0.5);
          ctx.stroke();

          if (!hasSpec) {
            const startSec = Math.floor(originLeft / pxPerSec);
            const endSec = Math.min(Math.floor(audioDur), Math.ceil((originLeft + w) / pxPerSec));
            ctx.strokeStyle = PALETTE_A.gridLine;
            for (let s = Math.max(0, startSec); s <= endSec; s++) {
              const gx = Math.round(s * pxPerSec - originLeft) + 0.5;
              ctx.beginPath();
              ctx.moveTo(gx, 0);
              ctx.lineTo(gx, usableH);
              ctx.stroke();
            }
          }

          if (mediaEndX < w) {
            ctx.fillStyle = PALETTE_A.mediaEndShade;
            ctx.fillRect(mediaEndX, 0, w - mediaEndX, h);
            ctx.strokeStyle = PALETTE_A.mediaEndLine;
            ctx.beginPath();
            ctx.moveTo(mediaEndX + 0.5, 0);
            ctx.lineTo(mediaEndX + 0.5, h);
            ctx.stroke();
          }

          ctx.save();
          if (hasSpec) ctx.globalAlpha = 0.68;

          const barStep = 3;
          const dsp = currentDsp;
          const beatArr =
            Array.isArray(st?.instrumentalWaveform) && st.instrumentalWaveform.length > 0
              ? st.instrumentalWaveform
              : Array.isArray(st?.masterWaveform)
                ? st.masterWaveform
                : [];
          const storeVocalArr = Array.isArray(st?.vocalsWaveform) ? st.vocalsWaveform : [];

          if (effMode === "vocal") {
            // Layer 1: Muted Beat background
            if (beatArr.length > 0) {
              ctx.fillStyle = PALETTE_A.beatBar;
              for (let x = 0; x < mediaEndX; x += barStep) {
                const sec = (originLeft + x) / pxPerSec;
                const bi = Math.min(beatArr.length - 1, Math.floor((sec / audioDur) * beatArr.length));
                const amp = Math.max(0.03, beatArr[bi] || 0);
                const bh = Math.max(2, amp * maxBarH * 0.88);
                ctx.fillRect(x, midY - bh * 0.5, 2, bh);
              }
            }

            // Layer 2: High-res Vocal Peak + RMS core + Matte ice-steel sibilants (s/t/h)
            if (dsp && dsp.frames > 0) {
              const fps = dsp.fps;
              const frames = dsp.frames;
              const pkArr = dsp.peak;
              const rmArr = dsp.rms;
              const sbArr = dsp.sibilant;
              const secPerBar = barStep / pxPerSec;

              for (let x = 0; x < mediaEndX; x += barStep) {
                const sec0 = (originLeft + x) / pxPerSec;
                const f0 = Math.floor(sec0 * fps);
                if (f0 < 0 || f0 >= frames) continue;
                const f1 = Math.min(frames - 1, Math.max(f0, Math.floor((sec0 + secPerBar) * fps)));

                let maxPk = 0;
                let maxRm = 0;
                let maxSb = 0;
                for (let f = f0; f <= f1; f++) {
                  if (pkArr[f] > maxPk) maxPk = pkArr[f];
                  if (rmArr[f] > maxRm) maxRm = rmArr[f];
                  if (sbArr[f] > maxSb) maxSb = sbArr[f];
                }
                if (maxPk <= 6) continue;

                const isSib = maxSb >= 92;
                const vh = Math.max(2, (maxPk / 255) * maxBarH * 0.94);
                const rh = Math.max(2, (maxRm / 255) * maxBarH * 0.94);
                ctx.fillStyle = isSib ? PALETTE_A.sibPeak : PALETTE_A.vocalPeak;
                ctx.fillRect(x, midY - vh * 0.5, 2, vh);
                ctx.fillStyle = isSib ? PALETTE_A.sibRms : PALETTE_A.vocalRms;
                ctx.fillRect(x, midY - rh * 0.5, 2, rh);
              }
            } else if (storeVocalArr.length > 0) {
              // Instant 0ms preview from store vocalsWaveform while Web Worker finishes (~200ms)
              for (let x = 0; x < mediaEndX; x += barStep) {
                const sec = (originLeft + x) / pxPerSec;
                const vi = Math.min(storeVocalArr.length - 1, Math.floor((sec / audioDur) * storeVocalArr.length));
                const raw = storeVocalArr[vi] || 0;
                if (raw < 0.025) continue;
                const comp = Math.pow(Math.min(1, raw), 0.45);
                const vh = Math.max(2, comp * maxBarH * 0.92);
                const rh = Math.max(2, vh * 0.66);
                ctx.fillStyle = PALETTE_A.vocalPeak;
                ctx.fillRect(x, midY - vh * 0.5, 2, vh);
                ctx.fillStyle = PALETTE_A.vocalRms;
                ctx.fillRect(x, midY - rh * 0.5, 2, rh);
              }
            }

            // Layer 3: Crisp FLAT 3px Vocal Activity strip along bottom hairline
            const actY = h - 3;
            if (!hasSpec) {
              ctx.fillStyle = PALETTE_A.activityWell;
              ctx.fillRect(0, h - 4, mediaEndX, 4);
            }
            if (dsp && dsp.frames > 0) {
              const actArr = dsp.activity;
              const fps = dsp.fps;
              const frames = dsp.frames;
              const secPerBar = barStep / pxPerSec;
              ctx.fillStyle = PALETTE_A.activityBar;
              for (let x = 0; x < mediaEndX; x += barStep) {
                const sec0 = (originLeft + x) / pxPerSec;
                const f0 = Math.floor(sec0 * fps);
                if (f0 < 0 || f0 >= frames) continue;
                const f1 = Math.min(frames - 1, Math.max(f0, Math.floor((sec0 + secPerBar) * fps)));
                let maxA = 0;
                for (let f = f0; f <= f1; f++) {
                  if (actArr[f] > maxA) maxA = actArr[f];
                }
                if (maxA >= 28) {
                  ctx.fillRect(x, actY, barStep, 3);
                }
              }
            }
          } else if (effMode === "rgb") {
            // Mode 2: Studio Matte 3-Band RGB (Low Navy + Mid Studio Teal + High Ice Silver)
            if (dsp && dsp.frames > 0) {
              const fps = dsp.fps;
              const frames = dsp.frames;
              const bLo = dsp.bandLow;
              const bMi = dsp.bandMid;
              const bHi = dsp.bandHigh;
              const secPerBar = barStep / pxPerSec;

              for (let x = 0; x < mediaEndX; x += barStep) {
                const sec0 = (originLeft + x) / pxPerSec;
                const f0 = Math.floor(sec0 * fps);
                if (f0 < 0 || f0 >= frames) continue;
                const f1 = Math.min(frames - 1, Math.max(f0, Math.floor((sec0 + secPerBar) * fps)));
                let lo = 0;
                let mi = 0;
                let hi = 0;
                for (let f = f0; f <= f1; f++) {
                  if (bLo[f] > lo) lo = bLo[f];
                  if (bMi[f] > mi) mi = bMi[f];
                  if (bHi[f] > hi) hi = bHi[f];
                }
                if (lo > 8) {
                  const lh = Math.max(2, (lo / 255) * maxBarH * 0.94);
                  ctx.fillStyle = PALETTE_A.rgbLow;
                  ctx.fillRect(x, midY - lh * 0.5, 2, lh);
                }
                if (mi > 10) {
                  const mh = Math.max(2, (mi / 255) * maxBarH * 0.88);
                  ctx.fillStyle = PALETTE_A.rgbMid;
                  ctx.fillRect(x, midY - mh * 0.5, 2, mh);
                }
                if (hi > 46) {
                  const hh = Math.max(2, (hi / 255) * maxBarH * 0.58);
                  ctx.fillStyle = PALETTE_A.rgbHigh;
                  ctx.fillRect(x, midY - hh * 0.5, 2, hh);
                }
              }
            } else if (beatArr.length > 0) {
              ctx.fillStyle = PALETTE_A.rgbLow;
              for (let x = 0; x < mediaEndX; x += barStep) {
                const sec = (originLeft + x) / pxPerSec;
                const bi = Math.min(beatArr.length - 1, Math.floor((sec / audioDur) * beatArr.length));
                const bh = Math.max(2, (beatArr[bi] || 0) * maxBarH * 0.88);
                ctx.fillRect(x, midY - bh * 0.5, 2, bh);
              }
            }
          } else if (effMode === "pitch") {
            // Mode 3: Studio Matte Pitch Contour (F0)
            ctx.strokeStyle = PALETTE_A.pitchGrid;
            ctx.lineWidth = 1;
            for (let g = 1; g <= 3; g++) {
              const gy = Math.round((usableH * g) / 4) + 0.5;
              ctx.beginPath();
              ctx.moveTo(0, gy);
              ctx.lineTo(mediaEndX, gy);
              ctx.stroke();
            }

            if (dsp && dsp.frames > 0) {
              const fps = dsp.fps;
              const frames = dsp.frames;
              const pkArr = dsp.peak;
              const pArr = dsp.pitchNorm;
              const secPerBar = barStep / pxPerSec;

              // Subtle ghost vocal waveform behind pitch contour
              ctx.fillStyle = PALETTE_A.pitchGhost;
              for (let x = 0; x < mediaEndX; x += barStep) {
                const sec0 = (originLeft + x) / pxPerSec;
                const f0 = Math.floor(sec0 * fps);
                if (f0 < 0 || f0 >= frames) continue;
                const f1 = Math.min(frames - 1, Math.max(f0, Math.floor((sec0 + secPerBar) * fps)));
                let maxPk = 0;
                for (let f = f0; f <= f1; f++) {
                  if (pkArr[f] > maxPk) maxPk = pkArr[f];
                }
                if (maxPk > 10) {
                  const gh = Math.max(2, (maxPk / 255) * maxBarH * 0.72);
                  ctx.fillRect(x, midY - gh * 0.5, 2, gh);
                }
              }

              const padY = 8;
              const pitchSpanH = Math.max(12, usableH - padY * 2);
              const normToY = (n255) => usableH - padY - (n255 / 255) * pitchSpanH;

              // Flat translucent voiced note pills
              const notes = dsp.pitchNotes;
              const visStartSec = originLeft / pxPerSec;
              const visEndSec = (originLeft + w) / pxPerSec;
              ctx.fillStyle = PALETTE_A.pitchPillFill;
              ctx.strokeStyle = PALETTE_A.pitchPillStroke;
              ctx.lineWidth = 1;
              for (let ni = 0; ni + 2 < notes.length; ni += 3) {
                const ns = notes[ni];
                const ne = notes[ni + 1];
                if (ne < visStartSec || ns > visEndSec) continue;
                const x0 = ns * pxPerSec - originLeft;
                const x1 = ne * pxPerSec - originLeft;
                const py = normToY(notes[ni + 2]);
                drawRoundedRect(ctx, x0, py - 6, Math.max(4, x1 - x0 - 1), 12, 3);
                ctx.fill();
                ctx.stroke();
              }

              // Crisp 1.8px F0 contour curve (breaks cleanly on unvoiced silence)
              ctx.strokeStyle = PALETTE_A.pitchLine;
              ctx.lineWidth = 1.8;
              ctx.lineJoin = "round";
              ctx.lineCap = "round";
              const fStart = Math.max(0, Math.floor(visStartSec * fps));
              const fEnd = Math.min(frames - 1, Math.ceil(visEndSec * fps));
              let inPath = false;
              let lastX = -999;
              ctx.beginPath();
              for (let f = fStart; f <= fEnd; f++) {
                const pn = pArr[f];
                if (pn === 0) {
                  inPath = false;
                  continue;
                }
                const fx = (f / fps) * pxPerSec - originLeft;
                if (fx - lastX < 1.2 && inPath) continue;
                const fy = normToY(pn);
                if (!inPath) {
                  ctx.moveTo(fx, fy);
                  inPath = true;
                } else {
                  ctx.lineTo(fx, fy);
                }
                lastX = fx;
              }
              ctx.stroke();
            }
          }

          ctx.restore();
        }

        // Layer 4 (on waveform canvas): Onset dashed vertical lines + 4px flat top ticks
        if (showOnsets) {
          const onsets = currentDsp.onsetsSec;
          const visStartSec = originLeft / pxPerSec;
          const visEndSec = (originLeft + w) / pxPerSec;
          const tickY = h - 5;

          ctx.save();
          ctx.setLineDash([2, 3]);
          ctx.lineWidth = 1;
          ctx.strokeStyle = PALETTE_A.onsetLine;
          ctx.beginPath();
          for (let i = 0; i < onsets.length; i++) {
            const os = onsets[i];
            if (os < visStartSec) continue;
            if (os > visEndSec) break;
            const ox = Math.round(os * pxPerSec - originLeft) + 0.5;
            ctx.moveTo(ox, 0);
            ctx.lineTo(ox, h);
          }
          ctx.stroke();
          ctx.setLineDash([]);

          // Tiny 4px flat triangles along bottom hairline
          ctx.fillStyle = PALETTE_A.onsetTick;
          for (let i = 0; i < onsets.length; i++) {
            const os = onsets[i];
            if (os < visStartSec) continue;
            if (os > visEndSec) break;
            const ox = os * pxPerSec - originLeft;
            ctx.beginPath();
            ctx.moveTo(ox - 2.5, tickY - 2);
            ctx.lineTo(ox + 2.5, tickY - 2);
            ctx.lineTo(ox, tickY + 2);
            ctx.closePath();
            ctx.fill();
          }

          // Active snapped onset solid highlight
          if (activeSnapSec !== null && activeSnapSec >= visStartSec && activeSnapSec <= visEndSec) {
            const sx = Math.round(activeSnapSec * pxPerSec - originLeft) + 0.5;
            ctx.strokeStyle = PALETTE_A.onsetActiveLine;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(sx, 0);
            ctx.lineTo(sx, h);
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }

    // 2. Render Onset Vertical Guides across the Lyric Tracks area below
    if (onsetGuidesCanvas && showOnsets && tracksAreaEl && tracksAreaEl.isConnected) {
      const th = Math.max(40, tracksAreaEl.clientHeight || 110);
      onsetGuidesCanvas.style.left = `${originLeft}px`;
      onsetGuidesCanvas.style.width = `${w}px`;
      onsetGuidesCanvas.style.height = `${th}px`;
      const pxW = Math.floor(w * dpr);
      const pxH = Math.floor(th * dpr);
      if (onsetGuidesCanvas.width !== pxW || onsetGuidesCanvas.height !== pxH) {
        onsetGuidesCanvas.width = pxW;
        onsetGuidesCanvas.height = pxH;
      }
      const gctx = onsetGuidesCanvas.getContext("2d");
      if (gctx) {
        gctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        gctx.clearRect(0, 0, w, th);
        const onsets = currentDsp.onsetsSec;
        const visStartSec = originLeft / pxPerSec;
        const visEndSec = (originLeft + w) / pxPerSec;

        gctx.save();
        gctx.setLineDash([2, 3]);
        gctx.lineWidth = 1;
        gctx.strokeStyle = PALETTE_A.onsetLine;
        gctx.beginPath();
        for (let i = 0; i < onsets.length; i++) {
          const os = onsets[i];
          if (os < visStartSec) continue;
          if (os > visEndSec) break;
          const ox = Math.round(os * pxPerSec - originLeft) + 0.5;
          gctx.moveTo(ox, 0);
          gctx.lineTo(ox, th);
        }
        gctx.stroke();

        if (activeSnapSec !== null && activeSnapSec >= visStartSec && activeSnapSec <= visEndSec) {
          gctx.setLineDash([]);
          gctx.strokeStyle = PALETTE_A.onsetActiveLine;
          gctx.lineWidth = 1.5;
          const sx = Math.round(activeSnapSec * pxPerSec - originLeft) + 0.5;
          gctx.beginPath();
          gctx.moveTo(sx, 0);
          gctx.lineTo(sx, th);
          gctx.stroke();
        }
        gctx.restore();
      }
    }
  }

  let drawRaf = 0;
  function scheduleDraw() {
    if (drawRaf) return;
    drawRaf = window.requestAnimationFrame(() => {
      drawRaf = 0;
      drawAllCanvases();
    });
  }

  // --- Toolbar Button & Flat Dropdown Menu ---
  function updateToolbarBtnUi() {
    if (!toolbarBtn || !toolbarBtnLabel) return;
    const st = useStudioStore.getState();
    const effMode = getEffectiveRenderMode(st);
    const opt = MODE_OPTIONS.find((m) => m.id === prefs.mode) || MODE_OPTIONS[0];
    const isEnhanced = prefs.mode !== "default" || prefs.onsetSnap;
    toolbarBtn.classList.toggle("is-active", isEnhanced);
    toolbarBtn.classList.toggle("is-loading", isAnalyzing);
    toolbarBtnLabel.textContent = isAnalyzing ? `${opt.btnLabel}...` : opt.btnLabel;
    const modeDesc =
      prefs.mode === "vocal" && effMode === "rgb"
        ? "Đang dùng Sóng RGB 3 dải tần (tự chuyển sang Sóng Vocal khi tách nhạc)"
        : opt.label;
    toolbarBtn.title = `Chế độ hiển thị giọng hát: ${modeDesc}${prefs.onsetSnap ? " · Bắt dính Onset ±15ms: Bật (giữ Alt để tắt tạm)" : ""}`;
  }

  function closeMenu() {
    menuOpen = false;
    if (menuEl && menuEl.parentElement) menuEl.remove();
  }

  function renderMenuContents() {
    if (!menuEl) return;
    const st = useStudioStore.getState();
    const hasVocalStem = Boolean(st?.vocalsPath || (currentDsp && currentDsp.isVocalStem));
    const onsetCount = currentDsp?.onsetsSec?.length || 0;

    menuEl.innerHTML = "";

    const hdr = document.createElement("div");
    hdr.className = "kmx-vw-menu-hdr";
    const hdrTitle = document.createElement("span");
    hdrTitle.textContent = "Hiển thị sóng âm";
    const hdrSrc = document.createElement("span");
    hdrSrc.className = `kmx-vw-menu-src${hasVocalStem ? "" : " is-fallback"}`;
    hdrSrc.textContent = isAnalyzing
      ? "Đang phân tích..."
      : hasVocalStem
        ? "Nguồn: Vocal rời"
        : "Nhạc gốc (chưa tách)";
    hdr.appendChild(hdrTitle);
    hdr.appendChild(hdrSrc);
    menuEl.appendChild(hdr);

    for (const opt of MODE_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `kmx-vw-item${prefs.mode === opt.id ? " is-selected" : ""}`;
      btn.setAttribute("data-kmx-vw-mode", opt.id);

      const chk = document.createElement("span");
      chk.className = "kmx-vw-check";
      chk.textContent = prefs.mode === opt.id ? "✓" : "";

      const txt = document.createElement("span");
      txt.className = "kmx-vw-item-text";
      txt.textContent = opt.label;

      btn.appendChild(chk);
      btn.appendChild(txt);
      if (opt.id === "vocal" && !hasVocalStem) {
        const sub = document.createElement("span");
        sub.className = "kmx-vw-item-sub";
        sub.textContent = "→ RGB";
        btn.appendChild(sub);
      }
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        prefs.mode = opt.id;
        savePrefs(prefs);
        updateToolbarBtnUi();
        ensureAnalysisForCurrentTrack();
        scheduleDraw();
        closeMenu();
      });
      menuEl.appendChild(btn);
    }

    const sep = document.createElement("div");
    sep.className = "kmx-vw-sep";
    menuEl.appendChild(sep);

    const onsetBtn = document.createElement("button");
    onsetBtn.type = "button";
    onsetBtn.className = `kmx-vw-item${prefs.onsetSnap ? " is-selected" : ""}`;
    onsetBtn.setAttribute("data-kmx-vw-onset-toggle", "true");
    const oChk = document.createElement("span");
    oChk.className = "kmx-vw-check";
    oChk.textContent = prefs.onsetSnap ? "✓" : "";
    const oTxt = document.createElement("span");
    oTxt.className = "kmx-vw-item-text";
    oTxt.textContent = "Vạch bắt dính Onset (±15ms)";
    onsetBtn.appendChild(oChk);
    onsetBtn.appendChild(oTxt);
    if (onsetCount > 0) {
      const cnt = document.createElement("span");
      cnt.className = "kmx-vw-item-sub";
      cnt.textContent = `${onsetCount}`;
      onsetBtn.appendChild(cnt);
    }
    onsetBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      prefs.onsetSnap = !prefs.onsetSnap;
      savePrefs(prefs);
      updateToolbarBtnUi();
      ensureAnalysisForCurrentTrack();
      scheduleDraw();
      renderMenuContents();
    });
    menuEl.appendChild(onsetBtn);

    const hint = document.createElement("div");
    hint.className = "kmx-vw-hint";
    hint.textContent = "Giữ phím Alt khi kéo chữ để tắt tạm bắt dính Onset.";
    menuEl.appendChild(hint);
  }

  function openMenu() {
    if (!toolbarBtn) return;
    if (!menuEl) {
      menuEl = document.createElement("div");
      menuEl.id = "kmx-vocal-wave-menu";
      menuEl.className = "kmx-vw-menu";
    }
    renderMenuContents();
    if (!menuEl.parentElement) document.body.appendChild(menuEl);

    const r = toolbarBtn.getBoundingClientRect();
    const mw = Math.max(228, menuEl.offsetWidth || 236);
    const mh = menuEl.offsetHeight || 195;

    let left = r.right - mw;
    left = Math.max(8, Math.min(window.innerWidth - mw - 8, left));

    // Open upward if Timeline toolbar sits near bottom of viewport
    const spaceBelow = window.innerHeight - r.bottom;
    const top = spaceBelow >= mh + 10 ? r.bottom + 4 : Math.max(8, r.top - mh - 4);

    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
    menuOpen = true;
  }

  function mountToolbarButton() {
    // Anchor right before "Dính chữ" or "Phổ âm" on the Timeline right toolbar
    let anchorBtn = null;
    for (const b of document.querySelectorAll("button.ks-btn")) {
      const t = (b.textContent || "").trim();
      if (t === "Dính chữ" || /^Phổ âm/i.test(t)) {
        anchorBtn = b;
        if (t === "Dính chữ") break;
      }
    }
    if (!anchorBtn || !anchorBtn.parentElement) return;

    const existing = document.getElementById("kmx-vocal-wave-btn");
    if (existing && existing.parentElement === anchorBtn.parentElement) {
      toolbarBtn = existing;
      toolbarBtnLabel = existing.querySelector(".kmx-vw-label");
      updateToolbarBtnUi();
      return;
    }
    existing?.remove();

    const btn = document.createElement("button");
    btn.id = "kmx-vocal-wave-btn";
    btn.type = "button";
    btn.className = "kmx-vw-btn";
    btn.setAttribute("data-vocal-waveform-btn", "true");
    btn.innerHTML = `<span class="kmx-vw-dot"></span><span class="kmx-vw-label">Sóng Vocal</span>${CARET_SVG}`;
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (menuOpen) closeMenu();
      else openMenu();
    });

    anchorBtn.insertAdjacentElement("beforebegin", btn);
    toolbarBtn = btn;
    toolbarBtnLabel = btn.querySelector(".kmx-vw-label");
    updateToolbarBtnUi();
  }

  // --- Mount Overlay Canvases onto Timeline ---
  function mountTimelineCanvases() {
    const nextScroll = document.querySelector('[data-timeline-scroll-container="true"]');
    if (!nextScroll) return;

    const inner = nextScroll.firstElementChild;
    const nextNativeCanvas = inner?.querySelector("canvas") || null;
    if (!nextNativeCanvas || !nextNativeCanvas.parentElement) return;

    const nextWaveLane = nextNativeCanvas.parentElement;
    const nextTracksArea = nextWaveLane.nextElementSibling || null;

    if (scrollEl !== nextScroll) {
      if (scrollEl) scrollEl.removeEventListener("scroll", scheduleDraw);
      scrollEl = nextScroll;
      scrollEl.addEventListener("scroll", scheduleDraw, { passive: true });
    }

    if (nativeWaveCanvas !== nextNativeCanvas) {
      if (nativeStyleObs) nativeStyleObs.disconnect();
      nativeWaveCanvas = nextNativeCanvas;
      nativeStyleObs = new MutationObserver(() => scheduleDraw());
      nativeStyleObs.observe(nativeWaveCanvas, { attributes: true, attributeFilter: ["style", "width", "height"] });
    }

    if (waveLaneEl !== nextWaveLane || !waveOverlayCanvas || !waveOverlayCanvas.isConnected) {
      waveLaneEl = nextWaveLane;
      document.getElementById("kmx-vocal-wave-canvas")?.remove();
      const cvs = document.createElement("canvas");
      cvs.id = "kmx-vocal-wave-canvas";
      cvs.setAttribute("data-kmx-vocal-wave-canvas", "true");
      waveLaneEl.appendChild(cvs);
      waveOverlayCanvas = cvs;

      if (resizeObs) resizeObs.disconnect();
      if (typeof ResizeObserver === "function") {
        resizeObs = new ResizeObserver(() => scheduleDraw());
        resizeObs.observe(waveLaneEl);
        if (scrollEl) resizeObs.observe(scrollEl);
      }
    }

    if (nextTracksArea && (tracksAreaEl !== nextTracksArea || !onsetGuidesCanvas || !onsetGuidesCanvas.isConnected)) {
      tracksAreaEl = nextTracksArea;
      document.getElementById("kmx-onset-guides-canvas")?.remove();
      const gcvs = document.createElement("canvas");
      gcvs.id = "kmx-onset-guides-canvas";
      gcvs.setAttribute("data-kmx-onset-guides-canvas", "true");
      tracksAreaEl.appendChild(gcvs);
      onsetGuidesCanvas = gcvs;
    }

    scheduleDraw();
  }

  // --- Install Live ±15ms Magnetic Onset Snap Hook on useStudioStore.setState ---
  function installOnsetSnapHook() {
    if (!useStudioStore || typeof useStudioStore.setState !== "function") return;
    if (useStudioStore.setState.__kmxOnsetSnapWrapped) return;
    const origSetState = useStudioStore.setState.bind(useStudioStore);

    const wrappedSetState = (partial, replace) => {
      if (
        isDraggingLyric &&
        prefs.onsetSnap &&
        !dragAltBypass &&
        partial &&
        typeof partial === "object" &&
        !Array.isArray(partial) &&
        Array.isArray(partial.lyricsLines) &&
        currentDsp &&
        currentDsp.onsetsSec &&
        currentDsp.onsetsSec.length > 0 &&
        dragBeforeLines
      ) {
        const { lines, snappedSec } = applyOnsetSnapToLyricsPatch(
          dragBeforeLines,
          partial.lyricsLines,
          currentDsp.onsetsSec,
          ONSET_SNAP_TOLERANCE_SEC
        );
        if (snappedSec !== activeSnapSec) {
          activeSnapSec = snappedSec;
          scheduleDraw();
        }
        if (lines !== partial.lyricsLines) {
          return origSetState({ ...partial, lyricsLines: lines }, replace);
        }
      }
      return origSetState(partial, replace);
    };
    wrappedSetState.__kmxOnsetSnapWrapped = true;
    useStudioStore.setState = wrappedSetState;
  }

  // Global pointer & keyboard listeners (lightweight, passive where possible)
  window.addEventListener(
    "mousedown",
    (ev) => {
      if (menuOpen && menuEl && !menuEl.contains(ev.target) && !toolbarBtn?.contains(ev.target)) {
        closeMenu();
      }
      if (ev.button === 0 && ev.target?.closest?.("[data-timeline-line-idx]")) {
        isDraggingLyric = true;
        dragAltBypass = Boolean(ev.altKey);
        dragBeforeLines = useStudioStore.getState()?.lyricsLines || null;
        activeSnapSec = null;
      }
    },
    true
  );

  const endLyricDrag = () => {
    if (!isDraggingLyric) return;
    isDraggingLyric = false;
    dragAltBypass = false;
    dragBeforeLines = null;
    if (activeSnapSec !== null) {
      activeSnapSec = null;
      scheduleDraw();
    }
  };
  window.addEventListener("mouseup", endLyricDrag, true);
  window.addEventListener("blur", () => {
    endLyricDrag();
    closeMenu();
  });
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && menuOpen) closeMenu();
    if (isDraggingLyric && ev.key === "Alt") dragAltBypass = true;
  });
  window.addEventListener("keyup", (ev) => {
    if (isDraggingLyric && ev.key === "Alt") dragAltBypass = false;
  });

  // Re-sync cleanly when Spectrogram button is toggled
  document.addEventListener("click", (ev) => {
    const b = ev.target?.closest?.("button.ks-btn");
    if (b && b.textContent && /Phổ âm/i.test(b.textContent)) {
      window.setTimeout(scheduleDraw, 30);
    }
  });

  // Watch store ONLY for relevant audio/project/waveform fields (zero playback noise!)
  let prevTrackSig = "";
  useStudioStore.subscribe((st, prev) => {
    if (!st) return;
    const sig = [
      st.activeProjectId || "",
      st.vocalsPath || "",
      st.instrumentalPath || "",
      st.currentVideo?.audioSourcePath || "",
      st.duration || 0,
      st.vocalsWaveform?.length || 0,
      st.instrumentalWaveform?.length || 0,
      st.masterWaveform?.length || 0
    ].join("|");
    if (sig !== prevTrackSig) {
      prevTrackSig = sig;
      mountToolbarButton();
      mountTimelineCanvases();
      ensureAnalysisForCurrentTrack();
    } else if (prev && st.studioMode !== prev.studioMode) {
      window.setTimeout(() => {
        mountToolbarButton();
        mountTimelineCanvases();
        scheduleDraw();
      }, 60);
    }
  });

  // Lightweight mount check when Timeline first mounts or swaps layout
  let mountRaf = 0;
  const scheduleMount = () => {
    if (mountRaf) return;
    mountRaf = window.requestAnimationFrame(() => {
      mountRaf = 0;
      if (!toolbarBtn || !toolbarBtn.isConnected) mountToolbarButton();
      if (!waveOverlayCanvas || !waveOverlayCanvas.isConnected) mountTimelineCanvases();
    });
  };

  new MutationObserver((muts) => {
    if (toolbarBtn?.isConnected && waveOverlayCanvas?.isConnected && onsetGuidesCanvas?.isConnected) return;
    for (let i = 0; i < muts.length; i++) {
      if (muts[i].addedNodes && muts[i].addedNodes.length > 0) {
        scheduleMount();
        break;
      }
    }
  }).observe(document.body, { childList: true, subtree: true });

  installOnsetSnapHook();
  mountToolbarButton();
  mountTimelineCanvases();
  ensureAnalysisForCurrentTrack();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initVocalWaveformAddon, { once: true });
  } else {
    initVocalWaveformAddon();
  }
}
