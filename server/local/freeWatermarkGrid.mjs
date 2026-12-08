// Karamax Free-Tier Animated Scattered Grid Watermark Generator
// Generates 2 seamlessly tileable RGBA watermark sheets (2*W x (H+44)) rendered once via
// @napi-rs/canvas, dimmed cleanly in FFmpeg via `format=rgba,colorchannelmixer=aa=...`,
// and composited with opposing horizontal drift + out-of-phase vertical sinusoidal motion
// (`eof_action=repeat` — decoded once, animated smoothly across every frame).
// Includes a pure FFmpeg multi-row drawtext fallback when @napi-rs/canvas is unavailable.

import fs from "fs";
import path from "path";
import { createRequire } from "module";

function loadNapiCanvasSafe(runtimeRoot) {
  const roots = [];
  const addRoot = (r) => {
    if (!r) return;
    const norm = path.resolve(r);
    if (!roots.includes(norm)) roots.push(norm);
    if (/\.asar$/i.test(norm)) {
      const unpacked = norm.replace(/\.asar$/i, ".asar.unpacked");
      if (!roots.includes(unpacked)) roots.push(unpacked);
    }
  };
  addRoot(process.env.KARASTUDIO_UNPACKED_ROOT);
  addRoot(runtimeRoot);

  const candidates = [];
  for (const root of roots) {
    candidates.push(path.join(root, "nle_bridge", "frame_server", "node_modules", "@napi-rs", "canvas"));
    candidates.push(path.join(root, "node_modules", "@napi-rs", "canvas"));
  }
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    try {
      const req = createRequire(path.join(dir, "package.json"));
      const mod = req(dir);
      if (mod && typeof mod.createCanvas === "function") return mod;
    } catch {
      // try next candidate
    }
  }
  return null;
}

// Deterministic Mulberry32 PRNG so scattered layout is richly varied yet clean
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawTiledMark(ctx, W, x, y, text, fontPx, angleRad, fillStyle) {
  // Repeat across horizontal period W so mod(t*v, W) scrolls seamlessly with 0 edge seam
  for (const shiftX of [-W, 0, W, W * 2]) {
    const px = x + shiftX;
    if (px < -fontPx * 8 || px > W * 2 + fontPx * 8) continue;
    ctx.save();
    ctx.translate(px, y);
    ctx.rotate(angleRad);
    ctx.font = `700 ${Math.round(fontPx)}px "Be Vietnam Pro", "Inter", "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // Subtle dark drop halo so semi-transparent white remains gently legible even on bright scenes
    ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
    ctx.shadowBlur = Math.max(4, Math.round(fontPx * 0.24));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = fillStyle;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
}

function renderSheetPng(canvasMod, {
  W,
  H,
  padY,
  cols,
  rows,
  seed,
  offsetHalfCell,
  angleRangeDeg,
  labels,
  fillStyle
}) {
  const sheetW = W * 2;
  const sheetH = H + padY * 2;
  const cv = canvasMod.createCanvas(sheetW, sheetH);
  const ctx = cv.getContext("2d");
  const rng = makeRng(seed);

  const cellW = W / cols;
  const cellH = H / rows;
  const baseFontPx = Math.max(20, Math.round(Math.min(W, H) * 0.031));
  const [minDeg, maxDeg] = angleRangeDeg;

  for (let r = 0; r < rows; r++) {
    const rowShift = ((r % 2) * 0.45 + (offsetHalfCell ? 0.5 : 0)) * cellW;
    for (let c = 0; c < cols; c++) {
      const jitterX = (rng() - 0.5) * cellW * 0.46;
      const jitterY = (rng() - 0.5) * cellH * 0.48;
      const rawX = (c + 0.5) * cellW + rowShift + jitterX;
      const x = ((rawX % W) + W) % W;
      const y = padY + (r + 0.5) * cellH + jitterY;

      const scale = 0.85 + rng() * 0.28;
      const fontPx = baseFontPx * scale;
      let deg = minDeg + rng() * (maxDeg - minDeg);
      if (rng() < 0.28) deg = -deg * 0.7;
      const angleRad = (deg * Math.PI) / 180;
      const label = labels[Math.floor(rng() * labels.length)];

      drawTiledMark(ctx, W, x, y, label, fontPx, angleRad, fillStyle);
    }
  }
  return cv.toBuffer("image/png");
}

/**
 * Prepare FFmpeg inputs + filter chain for Karamax Free animated scattered grid watermark.
 * Returns { inputArgs, nextInputIdx, filterFragment, outputLabel, tempFiles }.
 */
export function buildFreeWatermarkGridFilter({
  currentVideoLabel,
  targetW,
  targetH,
  nextInputIdx,
  tempDir,
  runtimeRoot,
  escapeFfmpegFilterPath
}) {
  const W = Math.max(320, Math.round(Number(targetW) || 1920));
  const H = Math.max(240, Math.round(Number(targetH) || 1080));
  const isVert = H > W;
  const cols = isVert ? 3 : 4;
  const rows = isVert ? 6 : 4;
  const padY = 22;

  const canvasMod = loadNapiCanvasSafe(runtimeRoot);
  if (canvasMod && tempDir) {
    try {
      if (canvasMod.GlobalFonts?.registerFromPath) {
        for (const rel of ["BeVietnamPro-Bold.ttf", "Inter-Bold.ttf"]) {
          const fp = path.join(runtimeRoot || "", "public", "fonts", rel);
          if (fs.existsSync(fp)) {
            try {
              canvasMod.GlobalFonts.registerFromPath(fp);
            } catch {
              // ignore
            }
          }
        }
      }

      const stamp = `${Date.now()}_${Math.floor(Math.random() * 1e5)}`;
      const sheetAPath = path.join(tempDir, `kmx_free_wm_a_${stamp}.png`);
      const sheetBPath = path.join(tempDir, `kmx_free_wm_b_${stamp}.png`);

      const bufA = renderSheetPng(canvasMod, {
        W,
        H,
        padY,
        cols,
        rows,
        seed: 0x4b4d5841,
        offsetHalfCell: false,
        angleRangeDeg: [-26, -12],
        labels: ["KARAMAX", "KARAMAX FREE", "◆ KARAMAX"],
        fillStyle: "#FFFFFF"
      });
      const bufB = renderSheetPng(canvasMod, {
        W,
        H,
        padY,
        cols,
        rows,
        seed: 0x4b4d5842,
        offsetHalfCell: true,
        angleRangeDeg: [10, 24],
        labels: ["KARAMAX FREE", "KARAMAX", "KARAMAX.VN"],
        fillStyle: "#EAF4FF"
      });

      fs.mkdirSync(tempDir, { recursive: true });
      fs.writeFileSync(sheetAPath, bufA);
      fs.writeFileSync(sheetBPath, bufB);

      const idxA = nextInputIdx;
      const idxB = nextInputIdx + 1;
      const speedA = Math.max(46, Math.round(W * 0.038)); // ~73 px/s @ 1080p left
      const speedB = Math.max(32, Math.round(W * 0.027)); // ~52 px/s @ 1080p right

      // Subtle soft translucency ("mờ 1 xíu"): Layer A = 22%, Layer B = 17%
      const filterFragment =
        `;[${idxA}:v]format=rgba,colorchannelmixer=aa=0.22[wma]` +
        `;[${idxB}:v]format=rgba,colorchannelmixer=aa=0.17[wmb]` +
        `;${currentVideoLabel}[wma]overlay=x='-mod(t*${speedA},W)':y='-${padY}+round(12*sin(t*0.72))':eof_action=repeat:format=auto[vfw_a]` +
        `;[vfw_a][wmb]overlay=x='mod(t*${speedB},W)-W':y='-${padY}+round(14*cos(t*0.95))':eof_action=repeat:format=auto[vfreewm]`;

      return {
        inputArgs: ["-i", sheetAPath, "-i", sheetBPath],
        nextInputIdx: nextInputIdx + 2,
        filterFragment,
        outputLabel: "[vfreewm]",
        tempFiles: [sheetAPath, sheetBPath]
      };
    } catch (err) {
      console.warn("[FreeWatermark] Canvas grid generation failed, falling back to drawtext grid:", err?.message || err);
    }
  }

  // Fallback: multi-row opposing-direction scrolling drawtext grid
  const wmFontCandidates = [
    path.join(runtimeRoot || "", "public", "fonts", "BeVietnamPro-Bold.ttf"),
    path.join(runtimeRoot || "", "public", "fonts", "Inter-Bold.ttf"),
    "C:\\Windows\\Fonts\\seguisb.ttf",
    "C:\\Windows\\Fonts\\arial.ttf"
  ];
  const wmFont = wmFontCandidates.find((fp) => fp && fs.existsSync(fp)) || "";
  const fontArg = wmFont && typeof escapeFfmpegFilterPath === "function"
    ? `fontfile='${escapeFfmpegFilterPath(wmFont)}':`
    : "";
  const wmSize = Math.max(20, Math.round(Math.min(W, H) * 0.03));
  const rowSpecs = [
    { yPct: 0.14, vx: -68, amp: 14, freq: 0.7, phase: 0.2, text: "KARAMAX FREE     ◆     KARAMAX     ◆     KARAMAX FREE" },
    { yPct: 0.32, vx: 54,  amp: 16, freq: 0.9, phase: 1.5, text: "◆     KARAMAX     ◆     KARAMAX FREE     ◆     KARAMAX" },
    { yPct: 0.52, vx: -76, amp: 12, freq: 0.6, phase: 2.8, text: "KARAMAX FREE     ◆     KARAMAX.VN     ◆     KARAMAX" },
    { yPct: 0.72, vx: 62,  amp: 15, freq: 0.85, phase: 4.1, text: "KARAMAX     ◆     KARAMAX FREE     ◆     KARAMAX" },
    { yPct: 0.88, vx: -58, amp: 11, freq: 1.0, phase: 5.3, text: "◆     KARAMAX FREE     ◆     KARAMAX     ◆     KARAMAX" }
  ];
  const chain = rowSpecs.map((r) => {
    const baseY = Math.round(H * r.yPct);
    const xExpr = r.vx < 0
      ? `w-mod(t*${Math.abs(r.vx)}+${Math.round(r.phase * 180)},w+tw)`
      : `mod(t*${r.vx}+${Math.round(r.phase * 180)},w+tw)-tw`;
    const yExpr = `${baseY}+round(${r.amp}*sin(t*${r.freq}+${r.phase}))`;
    return `drawtext=${fontArg}text='${r.text}':fontsize=${wmSize}:fontcolor=white@0.20:shadowcolor=black@0.35:shadowx=1:shadowy=1:x='${xExpr}':y='${yExpr}'`;
  }).join(",");

  return {
    inputArgs: [],
    nextInputIdx,
    filterFragment: `;${currentVideoLabel}${chain}[vfreewm]`,
    outputLabel: "[vfreewm]",
    tempFiles: []
  };
}
