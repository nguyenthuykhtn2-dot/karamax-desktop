/**
 * KaraStudio AI — WebCodecs / Fast Path / image2pipe Streaming Muxer Router (Phase 6 / Area 4b)
 *
 * Exposes `createStreamExportRouter(ctx)` implementing:
 * - POST /api/export/stream/start
 * - POST /api/export/stream/chunk/:sessionId   (express.raw application/octet-stream, backpressured)
 * - POST /api/export/stream/finish/:sessionId
 * - POST /api/export/stream/abort/:sessionId
 *
 * Dynamically integrates with `./proExporter.mjs` (`measureAudioLead`, `buildProAudioGraph`,
 * `measureLoudnormPass1`, `appendLoudnormPass2`, `LOUDNESS_PRESETS`) with complete
 * built-in fallbacks so it runs cleanly even if `proExporter.mjs` is absent or evolves.
 */

import { spawn, spawnSync } from "child_process";
import crypto from "crypto";
import { Router, raw as expressRaw } from "express";
import fs from "fs";
import path from "path";
import { buildSafeOutputFilePath } from "./userDataPaths.mjs";

function probeFileHasAudioStream(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    const res = spawnSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "csv=p=0", filePath],
      { encoding: "utf8", timeout: 5000, windowsHide: true }
    );
    return res.status === 0 && String(res.stdout || "").trim().includes("audio");
  } catch {
    return false;
  }
}

function probeVideoStreamMeta(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { hasVideo: false, width: 0, height: 0 };
  try {
    const res = spawnSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v", "-show_entries", "stream=codec_type,width,height:stream_disposition=attached_pic", "-of", "json", filePath],
      { encoding: "utf8", timeout: 5000, windowsHide: true }
    );
    if (res.status !== 0) return { hasVideo: false, width: 0, height: 0 };
    const parsed = JSON.parse(String(res.stdout || "{}"));
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const found = streams.find(
      (s) =>
        s.codec_type === "video" &&
        !(s.disposition && Number(s.disposition.attached_pic) === 1) &&
        Number(s.width) > 0 &&
        Number(s.height) > 0
    );
    if (!found) return { hasVideo: false, width: 0, height: 0 };
    return { hasVideo: true, width: Number(found.width), height: Number(found.height) };
  } catch {
    return { hasVideo: false, width: 0, height: 0 };
  }
}

function buildFastPathBgFilter(srcW, srcH, targetW, targetH, bgFitMode, videoScalePct, videoOffsetXPct = 0, videoOffsetYPct = 0) {
  const pctRaw = Number(videoScalePct);
  const pct = Number.isFinite(pctRaw) && pctRaw > 0 ? Math.max(10, Math.min(400, Math.round(pctRaw))) : 100;
  const rawOffX = Number(videoOffsetXPct);
  const rawOffY = Number(videoOffsetYPct);
  const offXPct = Number.isFinite(rawOffX) ? Math.max(-150, Math.min(150, rawOffX)) : 0;
  const offYPct = Number.isFinite(rawOffY) ? Math.max(-150, Math.min(150, rawOffY)) : 0;
  const userScale = pct / 100;
  const isContain = bgFitMode !== "cover";
  const sw = Number(srcW) > 0 ? Math.round(Number(srcW)) : targetW;
  const sh = Number(srcH) > 0 ? Math.round(Number(srcH)) : targetH;
  if (Math.abs(userScale - 1) < 0.001 && Math.abs(offXPct) < 0.005 && Math.abs(offYPct) < 0.005) {
    return isContain
      ? `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2`
      : `scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}`;
  }
  const baseScale = isContain ? Math.min(targetW / sw, targetH / sh) : Math.max(targetW / sw, targetH / sh);
  const effScale = baseScale * userScale;
  const clampEvenRange = (val, minVal, maxLim) => {
    const lo = Math.max(0, Math.ceil(minVal / 2) * 2);
    const hi = Math.max(lo, Math.floor(maxLim / 2) * 2);
    return Math.max(lo, Math.min(hi, Math.round(val / 2) * 2));
  };
  const drawW = sw * effScale;
  const drawH = sh * effScale;
  const vx0 = (targetW - drawW) * 0.5 + (targetW * offXPct) / 100;
  const vy0 = (targetH - drawH) * 0.5 + (targetH * offYPct) / 100;
  const vx1 = vx0 + drawW;
  const vy1 = vy0 + drawH;
  const visX0 = Math.max(0, vx0);
  const visY0 = Math.max(0, vy0);
  const visX1 = Math.min(targetW, vx1);
  const visY1 = Math.min(targetH, vy1);
  if (visX1 - visX0 < 2 || visY1 - visY0 < 2) {
    return `scale=${targetW}:${targetH}:flags=fast_bilinear,drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill`;
  }
  const coversFullX = visX0 <= 1 && visX1 >= targetW - 1;
  const coversFullY = visY0 <= 1 && visY1 >= targetH - 1;
  const clippedX = vx0 < -0.5 || vx1 > targetW + 0.5;
  const clippedY = vy0 < -0.5 || vy1 > targetH + 0.5;
  const cropW = clippedX ? clampEvenRange((visX1 - visX0) / effScale, 2, sw) : sw;
  const cropH = clippedY ? clampEvenRange((visY1 - visY0) / effScale, 2, sh) : sh;
  const cropX = clippedX ? clampEvenRange((visX0 - vx0) / effScale, 0, Math.max(0, sw - cropW)) : 0;
  const cropY = clippedY ? clampEvenRange((visY0 - vy0) / effScale, 0, Math.max(0, sh - cropH)) : 0;
  let fitW = coversFullX ? targetW : clampEvenRange(visX1 - visX0, 2, targetW);
  let fitH = coversFullY ? targetH : clampEvenRange(visY1 - visY0, 2, targetH);
  if (coversFullX || (Math.abs(targetW - fitW) <= 2 && visX0 <= 1)) fitW = targetW;
  if (coversFullY || (Math.abs(targetH - fitH) <= 2 && visY0 <= 1)) fitH = targetH;
  const stages = [];
  if (cropW < sw || cropH < sh || cropX > 0 || cropY > 0) stages.push(`crop=${cropW}:${cropH}:${cropX}:${cropY}`);
  if (fitW !== cropW || fitH !== cropH) stages.push(`scale=${fitW}:${fitH}:flags=bicubic`);
  if (fitW < targetW || fitH < targetH) {
    const padX = clampEvenRange(visX0, 0, Math.max(0, targetW - fitW));
    const padY = clampEvenRange(visY0, 0, Math.max(0, targetH - fitH));
    stages.push(`pad=${targetW}:${targetH}:${padX}:${padY}:color=black`);
  }
  return stages.length > 0 ? stages.join(",") : "null";
}

const DEFAULT_LOUDNESS_PRESETS = {
  off: null,
  social: { i: -14, tp: -1, lra: 11 },
  apple: { i: -16, tp: -1, lra: 11 },
  strong: { i: -11, tp: -1, lra: 11 },
  tv: { i: -23, tp: -1, lra: 11 },
  tvus: { i: -24, tp: -2, lra: 11 }
};

const SESSION_IDLE_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes safety GC

let cachedProExporter = undefined;
async function loadProExporter() {
  if (cachedProExporter !== undefined) return cachedProExporter;
  try {
    cachedProExporter = await import("./proExporter.mjs");
  } catch {
    cachedProExporter = null;
  }
  return cachedProExporter;
}

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

function even(n) {
  return Math.max(2, Math.round((Number(n) || 2) / 2) * 2);
}

function resolveLoudnessTarget(body, presetsMap) {
  const preset = String(body?.loudnessPreset || "off").trim().toLowerCase();
  if (!preset || preset === "off" || preset === "none") return null;
  if (preset === "custom") {
    return {
      i: clampNum(body?.loudnessI, -36, -5, -14),
      tp: clampNum(body?.loudnessTP, -9, 0, -1),
      lra: clampNum(body?.loudnessLRA, 1, 50, 11)
    };
  }
  const found = presetsMap?.[preset] || DEFAULT_LOUDNESS_PRESETS[preset];
  if (!found) return null;
  return {
    i: clampNum(found.i ?? found.I, -36, -5, -14),
    tp: clampNum(found.tp ?? found.TP, -9, 0, -1),
    lra: clampNum(found.lra ?? found.LRA, 1, 50, 11)
  };
}

// ---------------------------------------------------------------------------
// Built-in Pro Audio Helpers (used if ./proExporter.mjs is unavailable)
// ---------------------------------------------------------------------------
function fallbackMeasureAudioLead(ffmpegBin, filePath) {
  if (!filePath || !fs.existsSync(filePath)) return Promise.resolve(0);
  return new Promise((resolve) => {
    let stderr = "";
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(val);
    };
    let proc;
    try {
      proc = spawn(
        ffmpegBin || "ffmpeg",
        ["-hide_banner", "-nostdin", "-i", filePath, "-map", "0:a:0", "-af", "ashowinfo", "-frames:a", "1", "-f", "null", "-"],
        { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] }
      );
    } catch {
      return finish(0);
    }
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(0);
    }, 8000);
    proc.stderr?.on("data", (chunk) => {
      if (stderr.length < 30720) stderr += chunk.toString("utf8");
    });
    proc.on("error", () => finish(0));
    proc.on("close", () => {
      const m = stderr.match(/pts_time:\s*(-?[0-9.]+(?:e-?\d+)?)/i);
      const pts = m ? Number(m[1]) : 0;
      finish(Number.isFinite(pts) && pts > 0.0005 && pts < 10 ? pts : 0);
    });
  });
}

function buildPitchFilterString(pitchShift, hasRubberband) {
  const pitch = Number(pitchShift) || 0;
  if (Math.abs(pitch) < 0.05) return "";
  const factor = Math.pow(2, pitch / 12);
  if (hasRubberband) {
    return `,rubberband=pitch=${factor.toFixed(5)}:pitchq=quality:transients=mixed`;
  }
  const invTempo = clampNum(1 / factor, 0.5, 2.0, 1.0);
  return `,asetrate=${Math.round(48000 * factor)},aresample=48000,atempo=${invTempo.toFixed(6)}`;
}

function fallbackBuildProAudioGraph(opts) {
  const {
    streams = [],
    durationSec = 0,
    pitchShift = 0,
    hasRubberband = false,
    startInputIdx = 1
  } = opts;

  const inputArgs = [];
  const filters = [];
  const streamLabels = [];
  let nextIdx = startInputIdx;
  const pitchStr = buildPitchFilterString(pitchShift, hasRubberband);

  for (let i = 0; i < streams.length; i++) {
    const s = streams[i];
    if (!s?.path || !fs.existsSync(s.path)) continue;
    const offsetSec = Number(s.offsetSec) || 0;
    if (offsetSec < -0.0005) {
      inputArgs.push("-ss", Math.abs(offsetSec).toFixed(3));
    }
    inputArgs.push("-i", s.path);

    const idx = nextIdx++;
    const label = `[asrc${i}]`;
    const gain = clampNum(s.gain, 0, 8, 1).toFixed(4);
    const delaySec = Math.max(0, offsetSec) + Math.max(0, Number(s.leadSec) || 0);
    const delayMs = Math.round(delaySec * 1000);

    let chain = `[${idx}:a]aresample=48000:filter_size=128:phase_shift=10:cutoff=0.98,aformat=sample_fmts=fltp:channel_layouts=stereo${pitchStr},volume=${gain}:precision=float,afade=t=in:d=0.008`;
    if (durationSec > 0.05) {
      const outStart = Math.max(0, durationSec - 0.008);
      chain += `,afade=t=out:st=${outStart.toFixed(3)}:d=0.008`;
    }
    if (delayMs > 0) {
      chain += `,adelay=${delayMs}:all=1`;
    }
    chain += label;
    filters.push(chain);
    streamLabels.push(label);
  }

  if (streamLabels.length === 0) {
    return { inputArgs: [], filters: [], outputLabel: null, nextInputIdx: nextIdx };
  }

  if (streamLabels.length === 1) {
    filters.push(`${streamLabels[0]}alimiter=limit=0.97[am]`);
  } else {
    filters.push(
      `${streamLabels.join("")}amix=inputs=${streamLabels.length}:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=0.97[am]`
    );
  }

  return { inputArgs, filters, outputLabel: "[am]", nextInputIdx: nextIdx };
}

function parseLoudnormJson(stderrText) {
  const s = String(stderrText || "");
  const end = s.lastIndexOf("}");
  const start = s.lastIndexOf("{", end);
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(s.slice(start, end + 1));
    if (Number.isFinite(Number(parsed.input_i)) && Number.isFinite(Number(parsed.input_tp))) {
      return parsed;
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

function fallbackMeasureLoudnormPass1(ffmpegBin, inputArgs, filters, outputLabel, loudTarget, durationSec) {
  if (!outputLabel || !loudTarget) return Promise.resolve(null);
  const scanFilter = `${filters.join(";")};${outputLabel}loudnorm=I=${loudTarget.i}:TP=${loudTarget.tp}:LRA=${loudTarget.lra}:print_format=json,aresample=48000,aformat=channel_layouts=stereo[ao]`;
  const args = [
    "-hide_banner",
    "-nostdin",
    "-nostats",
    "-loglevel",
    "info",
    ...inputArgs,
    "-filter_complex",
    scanFilter,
    "-map",
    "[ao]",
    ...(durationSec > 0 ? ["-t", Math.max(0.5, durationSec).toFixed(3)] : []),
    "-f",
    "null",
    "-"
  ];
  return new Promise((resolve) => {
    let stderr = "";
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    let proc;
    try {
      proc = spawn(ffmpegBin || "ffmpeg", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    } catch {
      return finish(null);
    }
    proc.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-32768);
    });
    proc.on("error", () => finish(null));
    proc.on("close", () => finish(parseLoudnormJson(stderr)));
  });
}

function fallbackAppendLoudnormPass2(filters, inputLabel, loudTarget, measured) {
  if (!inputLabel || !loudTarget) return inputLabel;
  let ln = `loudnorm=I=${loudTarget.i}:TP=${loudTarget.tp}:LRA=${loudTarget.lra}`;
  if (measured && Number.isFinite(Number(measured.input_i)) && Number.isFinite(Number(measured.target_offset))) {
    ln += `:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`;
  }
  filters.push(`${inputLabel}${ln},aresample=48000,aformat=channel_layouts=stereo[aout]`);
  return "[aout]";
}

// ---------------------------------------------------------------------------
// Video Encoder Selection (H.264 / HEVC / Alpha QTRLE / ProRes 4444 / VP9)
// ---------------------------------------------------------------------------
function resolveBitrateKbps(width, height, fps, codec, customKbps) {
  if (Number(customKbps) > 200) return Math.round(Number(customKbps));
  const px = width * height;
  const fpsMul = fps > 35 ? 1.45 : 1.0;
  const codecMul = codec === "hevc" ? 0.72 : 1.0;
  let base = 8000;
  if (px >= 3840 * 2160 * 0.9) base = 22000;
  else if (px >= 2560 * 1440 * 0.9) base = 14000;
  else if (px <= 1280 * 720 * 1.05) base = 5000;
  return Math.round(base * fpsMul * codecMul);
}

function pickVideoCodecArgs({ codec, alphaMode, alphaCodec, width, height, fps, bitrateKbps, hwProfile = {} }) {
  if (alphaMode) {
    const ac = String(alphaCodec || codec || "qtrle").toLowerCase();
    if (ac.includes("prores")) {
      return {
        ext: ".mov",
        encoderUsed: "prores_ks",
        pixFilter: `scale=${width}:${height}:flags=bicubic+accurate_rnd+full_chroma_int,format=rgba,scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuva444p10le`,
        args: [
          "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le",
          "-alpha_bits", "16", "-vendor", "apl0",
          "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"
        ]
      };
    }
    if (ac.includes("vp9") || ac.includes("webm")) {
      return {
        ext: ".webm",
        encoderUsed: "libvpx-vp9",
        pixFilter: "format=yuva420p",
        args: [
          "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "24",
          "-row-mt", "1", "-cpu-used", "4", "-auto-alt-ref", "0", "-pix_fmt", "yuva420p"
        ]
      };
    }
    return {
      ext: ".mov",
      encoderUsed: "qtrle",
      pixFilter: "format=argb",
      args: ["-c:v", "qtrle", "-pix_fmt", "argb"]
    };
  }

  const isHevc = String(codec || "").toLowerCase().includes("hevc") || String(codec || "").toLowerCase().includes("265");
  const kbps = resolveBitrateKbps(width, height, fps, isHevc ? "hevc" : "h264", bitrateKbps);
  const maxKbps = Math.round(kbps * 1.45);
  const bufKbps = kbps * 2;
  const threads = String(hwProfile.cpuThreadsPerWorker || 4);

  if (isHevc) {
    if (hwProfile.hasHevcNvenc) {
      return {
        ext: ".mp4",
        encoderUsed: "hevc_nvenc",
        pixFilter: "format=yuv420p",
        args: ["-c:v", "hevc_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "22", "-b:v", `${kbps}k`, "-maxrate", `${maxKbps}k`, "-bufsize", `${bufKbps}k`, "-tag:v", "hvc1", "-pix_fmt", "yuv420p"]
      };
    }
    if (hwProfile.hasHevcQsv) {
      return {
        ext: ".mp4",
        encoderUsed: "hevc_qsv",
        pixFilter: "format=yuv420p",
        args: ["-c:v", "hevc_qsv", "-b:v", `${kbps}k`, "-tag:v", "hvc1", "-pix_fmt", "yuv420p"]
      };
    }
    if (hwProfile.hasHevcAmf) {
      return {
        ext: ".mp4",
        encoderUsed: "hevc_amf",
        pixFilter: "format=yuv420p",
        args: ["-c:v", "hevc_amf", "-quality", "balanced", "-b:v", `${kbps}k`, "-tag:v", "hvc1", "-pix_fmt", "yuv420p"]
      };
    }
    return {
      ext: ".mp4",
      encoderUsed: "libx265",
      pixFilter: "format=yuv420p",
      args: ["-c:v", "libx265", "-preset", "fast", "-crf", "24", "-x265-params", "log-level=error", "-tag:v", "hvc1", "-pix_fmt", "yuv420p"]
    };
  }

  if (hwProfile.hasNvenc) {
    return {
      ext: ".mp4",
      encoderUsed: "h264_nvenc",
      pixFilter: "format=yuv420p",
      args: ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "20", "-b:v", `${kbps}k`, "-maxrate", `${maxKbps}k`, "-bufsize", `${bufKbps}k`, "-profile:v", "high", "-pix_fmt", "yuv420p"]
    };
  }
  if (hwProfile.hasQsv) {
    return {
      ext: ".mp4",
      encoderUsed: "h264_qsv",
      pixFilter: "format=yuv420p",
      args: ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "20", "-b:v", `${kbps}k`, "-pix_fmt", "yuv420p"]
    };
  }
  if (hwProfile.hasAmf) {
    return {
      ext: ".mp4",
      encoderUsed: "h264_amf",
      pixFilter: "format=yuv420p",
      args: ["-c:v", "h264_amf", "-quality", "balanced", "-b:v", `${kbps}k`, "-pix_fmt", "yuv420p"]
    };
  }
  return {
    ext: ".mp4",
    encoderUsed: "libx264",
    pixFilter: "format=yuv420p",
    args: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p", "-threads", threads]
  };
}

function resolveOutputPath(body, ctx, ext) {
  const cfg = typeof ctx?.loadConfig === "function" ? ctx.loadConfig() : {};
  const exportDir =
    (typeof body?.customExportDir === "string" && body.customExportDir.trim()) ||
    cfg?.exportDir ||
    ctx?.defaultExportDir ||
    ctx?.outputDir ||
    process.cwd();
  fs.mkdirSync(exportDir, { recursive: true });

  const refPath = body?.videoPath || body?.visualSource || "";
  const rawBase = refPath ? path.basename(refPath, path.extname(refPath)) : String(body?.songTitle || "KaraStudio_Track");
  const suffix = body?.outputSuffix !== undefined ? String(body.outputSuffix) : "_Karaoke";
  const { outputPath, fileName } = buildSafeOutputFilePath(
    exportDir,
    rawBase,
    suffix,
    ext,
    Boolean(body?.cleanFileName),
    "KaraStudio_Track"
  );
  return { outputPath, fileName };
}

function waitForDrainOrExit(session) {
  const stdin = session.proc.stdin;
  if (!stdin || stdin.destroyed || session.exited) {
    return Promise.reject(new Error(`FFmpeg stdin closed early: ${session.stderrTail.slice(-300)}`));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      stdin.removeListener("drain", onDrain);
      stdin.removeListener("error", onErr);
      stdin.removeListener("close", onClose);
    };
    const onDrain = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`FFmpeg stdin closed while draining: ${session.stderrTail.slice(-300)}`));
    };
    stdin.once("drain", onDrain);
    stdin.once("error", onErr);
    stdin.once("close", onClose);
    session.exitPromise.then(() => {
      if (!settled) onClose();
    });
  });
}

async function cleanupPartialFile(filePath) {
  if (!filePath) return;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 120));
    }
  }
}

async function terminateSession(session) {
  session.aborted = true;
  try {
    if (session.proc?.stdin && !session.proc.stdin.destroyed) {
      session.proc.stdin.destroy();
    }
  } catch {
    // ignore
  }
  if (session.proc && !session.exited) {
    try {
      session.proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    const forceTimer = setTimeout(() => {
      if (!session.exited) {
        try {
          session.proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }, 1500);
    forceTimer.unref?.();
    try {
      await Promise.race([session.exitPromise, new Promise((r) => setTimeout(r, 2000))]);
    } catch {
      // ignore
    } finally {
      clearTimeout(forceTimer);
    }
  }
  await cleanupPartialFile(session.outputPath);
}

/**
 * Build audio graph using `./proExporter.mjs` when available and compatible,
 * falling back cleanly to the built-in Pro Audio graph builder.
 */
async function prepareProAudioPipeline({ body, ffmpegBin, hasRubberband, startInputIdx, durationSec }) {
  const proMod = await loadProExporter();
  // Note: proExporter.measureAudioLead takes (filePath, ffmpegBin), whereas fallbackMeasureAudioLead takes (ffmpegBin, filePath)
  const measureLead = (fp) =>
    typeof proMod?.measureAudioLead === "function"
      ? proMod.measureAudioLead(fp, ffmpegBin)
      : fallbackMeasureAudioLead(ffmpegBin, fp);
  const presets = proMod?.LOUDNESS_PRESETS || DEFAULT_LOUDNESS_PRESETS;
  const loudTarget = resolveLoudnessTarget(body, presets);

  const alphaMode = Boolean(body?.alphaMode);
  if (alphaMode && !body?.includeAudio) {
    return { inputArgs: [], filters: [], audioMap: null, nextInputIdx: startInputIdx };
  }

  const beatGain = Math.pow(10, (body?.isBeatMuted ? -100 : (body?.beatVolumeDb ?? 0)) / 20);
  const vocalGain = Math.pow(10, (body?.isVocalMuted ? -100 : (body?.vocalVolumeDb ?? -60)) / 20);

  // Support both `body.externalBeat` object (from Studio renderer) and legacy `body.externalBeatPath`
  const extObj = body?.externalBeat && typeof body.externalBeat === "object" ? body.externalBeat : null;
  const extBeatEnabled = extObj ? extObj.enabled !== false : true;
  const resolvedExtBeatPath =
    (extBeatEnabled && (extObj?.filePath || extObj?.path)) || body?.externalBeatPath || null;
  const hasExtBeat = Boolean(resolvedExtBeatPath && fs.existsSync(resolvedExtBeatPath));
  const hasInst = Boolean(body?.instrumentalPath && fs.existsSync(body.instrumentalPath));
  const hasVocal = Boolean(body?.vocalsPath && fs.existsSync(body.vocalsPath));
  const hasVideoPath = Boolean(body?.videoPath && fs.existsSync(body.videoPath));

  const mainAudioMuted = Boolean(body?.mainAudioMuted);
  const activeAudioTrack = body?.activeAudioTrack === "original" ? "original" : "beat";
  const beatMuted = Boolean(body?.isBeatMuted);
  const useSeparated = activeAudioTrack !== "original" && (hasExtBeat || hasInst);
  const streamDefs = [];
  if (!mainAudioMuted) {
    if (useSeparated && hasExtBeat) {
      const extGain = beatMuted || extObj?.muted
        ? 0
        : extObj?.gain != null
          ? Number(extObj.gain)
          : extObj?.volumeDb != null
            ? Math.pow(10, Number(extObj.volumeDb) / 20)
            : beatGain;
      const extOffset = Number(extObj?.offsetSec ?? extObj?.offset ?? body?.externalBeatOffsetSec ?? 0) || 0;
      if (extGain > 1e-4) {
        const leadSec = await measureLead(resolvedExtBeatPath);
        streamDefs.push({
          path: resolvedExtBeatPath,
          gain: extGain,
          offsetSec: extOffset,
          leadSec
        });
      }
      if (hasVocal && !body?.isVocalMuted && vocalGain > 1e-3) {
        const vocLead = await measureLead(body.vocalsPath);
        streamDefs.push({ path: body.vocalsPath, gain: vocalGain, offsetSec: 0, leadSec: vocLead });
      }
    } else if (useSeparated && hasInst) {
      const wantInst = !beatMuted && beatGain > 1e-4;
      const wantVoc = hasVocal && !body?.isVocalMuted && vocalGain > 1e-3;
      const [bLead, vLead] = await Promise.all([
        wantInst ? measureLead(body.instrumentalPath) : Promise.resolve(0),
        wantVoc ? measureLead(body.vocalsPath) : Promise.resolve(0)
      ]);
      if (wantInst) {
        streamDefs.push({ path: body.instrumentalPath, gain: beatGain, offsetSec: 0, leadSec: bLead });
      }
      if (wantVoc) {
        streamDefs.push({ path: body.vocalsPath, gain: vocalGain, offsetSec: 0, leadSec: vLead });
      }
    } else if (hasVideoPath && probeFileHasAudioStream(body.videoPath)) {
      const vLead = await measureLead(body.videoPath);
      streamDefs.push({ path: body.videoPath, gain: 1, offsetSec: 0, leadSec: vLead });
    }
  }
  const rawExtraTracks = Array.isArray(body?.extraAudioTracks) ? body.extraAudioTracks : [];
  for (const trk of rawExtraTracks) {
    if (!trk || trk.muted) continue;
    const fp = trk.filePath || trk.path || null;
    if (!fp || !fs.existsSync(fp)) continue;
    const trkGain =
      trk.gain != null
        ? Number(trk.gain)
        : Math.pow(10, (Number(trk.volumeDb) || 0) / 20);
    if (!Number.isFinite(trkGain) || trkGain <= 1e-5) continue;
    const tLead = await measureLead(fp);
    streamDefs.push({
      path: fp,
      gain: trkGain,
      offsetSec: Number(trk.offsetSec) || 0,
      leadSec: tLead
    });
  }

  if (streamDefs.length === 0) {
    return { inputArgs: [], filters: [], audioMap: null, nextInputIdx: startInputIdx };
  }

  const graph = fallbackBuildProAudioGraph({
    streams: streamDefs,
    durationSec,
    pitchShift: Number(body?.pitchShift) || 0,
    hasRubberband,
    startInputIdx
  });

  let audioMap = graph.outputLabel;
  if (audioMap && loudTarget) {
    // 2-pass EBU R128 loudnorm: Pass 1 measures audio-only graph with 0-based indices
    const pass1Graph = fallbackBuildProAudioGraph({
      streams: streamDefs,
      durationSec,
      pitchShift: Number(body?.pitchShift) || 0,
      hasRubberband,
      startInputIdx: 0
    });
    let measured = null;
    if (typeof proMod?.measureLoudnormPass1 === "function") {
      try {
        measured = await proMod.measureLoudnormPass1({
          ffmpegBin,
          audioInputArgs: pass1Graph.inputArgs,
          audioFilterGraph: pass1Graph.filters.join(";"),
          audioOutLabel: pass1Graph.outputLabel,
          durationSec,
          targetI: loudTarget.i,
          targetTP: loudTarget.tp,
          targetLRA: loudTarget.lra
        });
      } catch {
        measured = null;
      }
    }
    if (!measured) {
      measured = await fallbackMeasureLoudnormPass1(
        ffmpegBin,
        pass1Graph.inputArgs,
        pass1Graph.filters,
        pass1Graph.outputLabel,
        loudTarget,
        durationSec
      );
    }

    if (typeof proMod?.appendLoudnormPass2 === "function") {
      try {
        const fullPass2 = proMod.appendLoudnormPass2(
          graph.filters.join(";"),
          audioMap,
          measured,
          loudTarget.i,
          loudTarget.tp,
          loudTarget.lra
        );
        if (typeof fullPass2 === "string" && fullPass2.includes("[aout]")) {
          graph.filters = [fullPass2];
          audioMap = "[aout]";
        } else {
          audioMap = fallbackAppendLoudnormPass2(graph.filters, audioMap, loudTarget, measured);
        }
      } catch {
        audioMap = fallbackAppendLoudnormPass2(graph.filters, audioMap, loudTarget, measured);
      }
    } else {
      audioMap = fallbackAppendLoudnormPass2(graph.filters, audioMap, loudTarget, measured);
    }
  }

  return {
    inputArgs: graph.inputArgs,
    filters: graph.filters,
    audioMap,
    nextInputIdx: graph.nextInputIdx
  };
}

/**
 * Create the Express router for `/api/export/stream/*`.
 *
 * @param {object} ctx Server context (`tempDir`, `outputDir`, `defaultExportDir`, `hwProfile`, `loadConfig`, `registerSubprocess`, `updateJobProgress`)
 */
export function createStreamExportRouter(ctx = {}) {
  const router = Router();
  const sessions = new Map();
  const ffmpegBin = ctx?.ffmpegBin || "ffmpeg";

  // Periodic cleanup of abandoned sessions
  const gcTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, sess] of sessions.entries()) {
      if (now - sess.lastActivityAt > SESSION_IDLE_TIMEOUT_MS) {
        sessions.delete(id);
        terminateSession(sess).catch(() => {});
      }
    }
  }, 60 * 1000);
  gcTimer.unref?.();

  // -------------------------------------------------------------------------
  // POST /api/export/stream/start
  // -------------------------------------------------------------------------
  router.post("/api/export/stream/start", async (req, res) => {
    try {
      const body = req.body || {};
      const transportMode = String(body.transportMode || "webcodecs").toLowerCase();
      if (!["webcodecs", "fastpath", "image2pipe"].includes(transportMode)) {
        return res.status(400).json({ ok: false, error: `Unsupported transportMode: ${transportMode}` });
      }

      const width = even(body.width || 1920);
      const height = even(body.height || 1080);
      const fps = clampNum(body.fps, 1, 120, 30);
      const durationSec = Math.max(0, Number(body.durationSec) || 0);
      const alphaMode = Boolean(body.alphaMode);
      if (ctx?.licenseGuard) {
        const gate = ctx.licenseGuard.evaluateOutputGate({
          action: body.isBatch ? "export_batch" : "export_video",
          project: {
            id: body.projectId || "",
            proMeta: body.proMeta || body.subtitleStyle?.proMeta || {}
          },
          subtitleStyle: body.subtitleStyle || {},
          exportConfig: {
            resolution: body.resolution || "",
            width,
            height,
            fps,
            formatMode: body.formatMode || body.alphaCodec || body.codec || "mp4_h264",
            alphaMode,
            forceKaramaxFreeWatermark: false
          },
          allowFreeWatermark: false,
          mediaKeys: {
            projectId: body.projectId || "",
            vocalsPath: body.vocalsPath || "",
            videoPath: body.videoPath || "",
            songTitle: body.songTitle || ""
          }
        });
        if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      }
      const isHevc =
        String(body.codec || "").toLowerCase().includes("hevc") ||
        String(body.codec || "").toLowerCase().includes("265");
      const jobId = body.jobId ? String(body.jobId) : undefined;

      const codecPlan =
        transportMode === "webcodecs"
          ? { ext: ".mp4", encoderUsed: isHevc ? "webcodecs_hevc_copy" : "webcodecs_h264_copy", args: [], pixFilter: "" }
          : pickVideoCodecArgs({
              codec: body.codec,
              alphaMode,
              alphaCodec: body.alphaCodec || body.formatMode || body.format,
              width,
              height,
              fps,
              bitrateKbps: body.bitrateKbps,
              hwProfile: ctx?.hwProfile || {}
            });

      const { outputPath, fileName } = resolveOutputPath(body, ctx, codecPlan.ext);
      const inputArgs = ["-y", "-hide_banner", "-loglevel", "error"];
      const filterParts = [];
      let nextInputIdx = 1;
      let videoMap = "0:v";

      if (transportMode === "webcodecs") {
        // Input 0: raw Annex-B elementary H.264 / HEVC stream from WebCodecs VideoEncoder
        inputArgs.push("-fflags", "+genpts", "-framerate", String(fps), "-f", isHevc ? "hevc" : "h264", "-i", "pipe:0");
        videoMap = "0:v";
      } else if (transportMode === "fastpath") {
        const useBg = Boolean(
          body.useBackgroundVideo && body.backgroundVideoPath && fs.existsSync(body.backgroundVideoPath)
        );
        const visualSource =
          (body.visualSource && fs.existsSync(body.visualSource) && body.visualSource) ||
          (useBg ? body.backgroundVideoPath : body.videoPath);
        if (!visualSource || !fs.existsSync(visualSource)) {
          return res.status(400).json({ ok: false, error: `Fast path visualSource not found: ${visualSource || "(none)"}` });
        }
        // Input 0: transparent PNG overlay stream from Canvas
        inputArgs.push("-f", "image2pipe", "-framerate", String(fps), "-vcodec", "png", "-i", "pipe:0");
        const visualMeta = probeVideoStreamMeta(visualSource);
        if (visualMeta.hasVideo) {
          // Input 1: base background video decoded natively by FFmpeg
          const bgIdx = nextInputIdx++;
          if (useBg) {
            inputArgs.push("-stream_loop", "-1");
            if (Number(body.backgroundVideoOffset) > 0) {
              inputArgs.push("-ss", Number(body.backgroundVideoOffset).toFixed(3));
            }
          }
          inputArgs.push("-i", visualSource);

          const bgFitMode = body.bgFit === "cover" ? "cover" : "contain";
          const videoScalePct = body.videoScalePct ?? body.subtitleStyle?.karamax?.basic?.videoScalePct ?? 100;
          const videoOffsetXPct = body.videoOffsetXPct ?? body.subtitleStyle?.karamax?.basic?.videoOffsetXPct ?? 0;
          const videoOffsetYPct = body.videoOffsetYPct ?? body.subtitleStyle?.karamax?.basic?.videoOffsetYPct ?? 0;
          const bgFit = buildFastPathBgFilter(
            visualMeta.width,
            visualMeta.height,
            width,
            height,
            bgFitMode,
            videoScalePct,
            videoOffsetXPct,
            videoOffsetYPct
          );
          filterParts.push(`[${bgIdx}:v]${bgFit},fps=${fps},setsar=1,format=rgba[bg]`);
        } else {
          const durSafe = Math.max(1, Number(durationSec) || 180).toFixed(3);
          filterParts.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${durSafe},format=rgba[bg]`);
        }
        filterParts.push(`[bg][0:v]overlay=format=auto:eof_action=pass,${codecPlan.pixFilter || "format=yuv420p"}[vout]`);
        videoMap = "[vout]";
      } else {
        // image2pipe fallback (JPEG or PNG for alpha)
        const vcodecIn = alphaMode || body.frameFormat === "png" ? "png" : "mjpeg";
        inputArgs.push("-f", "image2pipe", "-framerate", String(fps), "-vcodec", vcodecIn, "-i", "pipe:0");
        if (codecPlan.pixFilter) {
          filterParts.push(`[0:v]${codecPlan.pixFilter}[vout]`);
          videoMap = "[vout]";
        } else {
          videoMap = "0:v";
        }
      }

      // Build Pro Audio graph (with audioLead, 8ms de-click, alimiter, 2-pass loudnorm)
      const audioPlan = await prepareProAudioPipeline({
        body,
        ffmpegBin,
        hasRubberband: Boolean(ctx?.hwProfile?.hasRubberband),
        startInputIdx: nextInputIdx,
        durationSec
      });
      inputArgs.push(...audioPlan.inputArgs);
      filterParts.push(...audioPlan.filters);

      const ffmpegArgs = [...inputArgs];
      if (filterParts.length > 0) {
        ffmpegArgs.push("-filter_complex", filterParts.join(";"));
      }
      ffmpegArgs.push("-map", videoMap);
      if (audioPlan.audioMap) {
        ffmpegArgs.push("-map", audioPlan.audioMap);
      }

      if (transportMode === "webcodecs") {
        ffmpegArgs.push("-c:v", "copy");
        if (isHevc && (codecPlan.ext === ".mp4" || codecPlan.ext === ".mov")) {
          ffmpegArgs.push("-tag:v", "hvc1");
        }
      } else {
        ffmpegArgs.push(...codecPlan.args, "-r", String(fps));
      }

      if (audioPlan.audioMap) {
        if (codecPlan.ext === ".webm") {
          ffmpegArgs.push("-c:a", "libopus", "-b:a", "256k", "-ar", "48000", "-ac", "2");
        } else if (codecPlan.ext === ".mov") {
          ffmpegArgs.push("-c:a", "pcm_s24le", "-ar", "48000", "-ac", "2");
        } else {
          ffmpegArgs.push("-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-ac", "2");
        }
      } else {
        ffmpegArgs.push("-an");
      }

      if (durationSec > 0) {
        ffmpegArgs.push("-t", durationSec.toFixed(3));
      }
      if (codecPlan.ext === ".mp4" || codecPlan.ext === ".mov") {
        ffmpegArgs.push("-movflags", "+faststart");
      }
      ffmpegArgs.push(outputPath);

      const proc = spawn(ffmpegBin, ffmpegArgs, {
        cwd: ctx?.safeCwd || ctx?.unpackedRoot || ctx?.projectRoot || process.cwd(),
        windowsHide: true,
        stdio: ["pipe", "ignore", "pipe"]
      });
      if (typeof ctx?.registerSubprocess === "function") {
        ctx.registerSubprocess(proc, jobId);
      }

      const sessionId = `stream_${Date.now()}_${crypto.randomBytes(6).toString("hex")}`;
      let resolveExit;
      const exitPromise = new Promise((r) => {
        resolveExit = r;
      });

      const session = {
        sessionId,
        proc,
        transportMode,
        encoderUsed: codecPlan.encoderUsed,
        outputPath,
        fileName,
        jobId,
        width,
        height,
        fps,
        bytesWritten: 0,
        chunkCount: 0,
        stderrTail: "",
        exited: false,
        exitCode: null,
        spawnError: null,
        finishing: false,
        aborted: false,
        lastActivityAt: Date.now(),
        exitPromise
      };

      // Prevent unhandled EPIPE if FFmpeg terminates while client writes
      proc.stdin?.on("error", (err) => {
        session.stderrTail = (session.stderrTail + `\n[stdin error] ${err.message}`).slice(-2400);
      });
      proc.stderr?.on("data", (chunk) => {
        session.stderrTail = (session.stderrTail + chunk.toString("utf8")).slice(-2400);
      });
      proc.on("error", (err) => {
        session.spawnError = err;
        session.exited = true;
        session.exitCode = -1;
        resolveExit({ code: -1, error: err });
      });
      proc.on("close", (code) => {
        session.exited = true;
        session.exitCode = code;
        resolveExit({ code: code ?? -1, error: session.spawnError });
      });

      sessions.set(sessionId, session);
      ctx?.updateJobProgress?.(jobId, {
        renderProgress: 5,
        renderMsg: `Started stream export (${transportMode} / ${codecPlan.encoderUsed})...`
      });

      return res.json({
        ok: true,
        success: true,
        sessionId,
        transportMode,
        encoderUsed: codecPlan.encoderUsed,
        outputPath,
        fileName,
        width,
        height,
        fps
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });

  // -------------------------------------------------------------------------
  // POST /api/export/stream/chunk/:sessionId  (raw binary + drain backpressure)
  // -------------------------------------------------------------------------
  router.post(
    "/api/export/stream/chunk/:sessionId",
    expressRaw({ type: "application/octet-stream", limit: "64mb" }),
    async (req, res) => {
      const sessionId = String(req.params.sessionId || "");
      const session = sessions.get(sessionId);
      if (!session) {
        return res.status(404).json({ ok: false, error: `Unknown stream export session: ${sessionId}` });
      }
      if (session.aborted || session.finishing) {
        return res.status(409).json({ ok: false, error: "Stream export session is already closing or aborted" });
      }
      if (session.exited || !session.proc?.stdin || session.proc.stdin.destroyed) {
        return res.status(409).json({
          ok: false,
          error: `FFmpeg exited prematurely (code ${session.exitCode}): ${session.stderrTail.slice(-300)}`
        });
      }

      const buf = Buffer.isBuffer(req.body)
        ? req.body
        : req.body instanceof Uint8Array
          ? Buffer.from(req.body.buffer, req.body.byteOffset, req.body.byteLength)
          : Buffer.alloc(0);

      if (buf.length === 0) {
        return res.json({ ok: true, bytesWritten: session.bytesWritten, chunkCount: session.chunkCount });
      }

      session.lastActivityAt = Date.now();
      try {
        const canContinue = session.proc.stdin.write(buf);
        if (!canContinue) {
          await waitForDrainOrExit(session);
        }
        session.bytesWritten += buf.length;
        session.chunkCount += 1;
        return res.json({
          ok: true,
          bytesWritten: session.bytesWritten,
          chunkCount: session.chunkCount
        });
      } catch (err) {
        return res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          stderrTail: session.stderrTail.slice(-400)
        });
      }
    }
  );

  // -------------------------------------------------------------------------
  // POST /api/export/stream/finish/:sessionId
  // -------------------------------------------------------------------------
  router.post("/api/export/stream/finish/:sessionId", async (req, res) => {
    const sessionId = String(req.params.sessionId || "");
    const session = sessions.get(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, error: `Unknown stream export session: ${sessionId}` });
    }
    session.finishing = true;
    session.lastActivityAt = Date.now();

    try {
      if (session.proc?.stdin && !session.proc.stdin.destroyed && !session.proc.stdin.writableEnded) {
        session.proc.stdin.end();
      }
      const exitResult = await session.exitPromise;
      sessions.delete(sessionId);

      if (exitResult.code !== 0) {
        await cleanupPartialFile(session.outputPath);
        return res.status(500).json({
          success: false,
          error: `FFmpeg muxer exited with code ${exitResult.code}: ${session.stderrTail.slice(-500)}`
        });
      }
      if (!fs.existsSync(session.outputPath) || fs.statSync(session.outputPath).size === 0) {
        await cleanupPartialFile(session.outputPath);
        return res.status(500).json({
          success: false,
          error: "FFmpeg completed but output file is missing or empty"
        });
      }

      ctx?.updateJobProgress?.(session.jobId, { renderProgress: 100, renderMsg: "Render complete!" });
      return res.json({
        success: true,
        outputPath: session.outputPath,
        fileName: session.fileName,
        encoderUsed: session.encoderUsed,
        transportMode: session.transportMode,
        videoUrl: `/api/media/stream?path=${encodeURIComponent(session.outputPath)}`
      });
    } catch (err) {
      sessions.delete(sessionId);
      await terminateSession(session);
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });

  // -------------------------------------------------------------------------
  // POST /api/export/stream/abort/:sessionId
  // -------------------------------------------------------------------------
  router.post("/api/export/stream/abort/:sessionId", async (req, res) => {
    const sessionId = String(req.params.sessionId || "");
    const session = sessions.get(sessionId);
    if (!session) {
      return res.json({ ok: true, aborted: false, sessionId });
    }
    sessions.delete(sessionId);
    await terminateSession(session);
    return res.json({ ok: true, aborted: true, sessionId });
  });

  return router;
}
