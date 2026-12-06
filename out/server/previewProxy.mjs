/**
 * KaraStudio AI — CapCut-Style Smart Preview Proxy Engine
 *
 * Generates ultra-fast-seek 720p H.264 preview proxies (-bf 0 -g 30 -movflags +faststart)
 * for heavy source codecs (AV1, HEVC/H.265, VP9, ProRes, >1080p 2K/4K/8K) using NVENC/QSV/AMF
 * with automatic libx264 ultrafast fallback.
 *
 * - Deduplicates concurrent builds for identical files (e.g. Gốc + V1 sharing the same MP4).
 * - Persists in <userData>/proxy_cache with automatic LRU eviction (<= 24 files, <= 3.5 GB).
 * - Preview-ONLY: never touches source file paths, so Export always uses 100% original media.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { execFileSync, spawn } from "child_process";

const HEAVY_CODECS = new Set([
  "av1",
  "hevc",
  "h265",
  "vp9",
  "prores",
  "dnxhd",
  "mpeg2video",
  "mjpeg",
  "vc1",
  "wmv3"
]);

const MAX_CACHE_FILES = 24;
const MAX_CACHE_BYTES = 3.5 * 1024 * 1024 * 1024;
const PROXY_QUALITY_PRESETS = {
  high: { key: "high", maxShortEdge: 1080, cq: 23, bitrate: "6000k", maxrate: "8M", bufsize: "10M", tag: "1080p_g30_v1" },
  medium: { key: "medium", maxShortEdge: 720, cq: 25, bitrate: "3500k", maxrate: "5M", bufsize: "6M", tag: "720p_g30_v1" },
  low: { key: "low", maxShortEdge: 480, cq: 28, bitrate: "1800k", maxrate: "2500k", bufsize: "3M", tag: "480p_g30_v1" }
};

function resolveProxyPreset(quality) {
  const q = String(quality || "medium").trim().toLowerCase();
  return PROXY_QUALITY_PRESETS[q] || PROXY_QUALITY_PRESETS.medium;
}

const codecProbeCache = new Map();
const inFlightJobs = new Map();
const finishedJobs = new Map();

function normalizeCachePath(fp) {
  try {
    const resolved = path.resolve(fp);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    return String(fp || "");
  }
}

function buildProxyKey(filePath, fileSize, mtimeMs, versionTag = "720p_g30_v1") {
  const raw = `${normalizeCachePath(filePath)}|${fileSize}|${Math.trunc(mtimeMs)}|${versionTag}`;
  return crypto.createHash("sha1").update(raw).digest("hex").slice(0, 16);
}

function parseFfmpegTimeSec(chunk) {
  const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(chunk);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function probeVideoCodecFast(filePath, fileSize, mtimeMs) {
  const cacheKey = normalizeCachePath(filePath);
  const cached = codecProbeCache.get(cacheKey);
  if (cached && cached.fileSize === fileSize && cached.mtimeMs === mtimeMs) {
    return cached.info;
  }
  const fallback = {
    hasVideo: false,
    hasAudio: false,
    videoCodec: "",
    audioCodec: "",
    width: 0,
    height: 0,
    fps: 30,
    duration: 0,
    probeOk: false
  };
  try {
    const out = execFileSync(
      "ffprobe",
      [
        "-v", "error",
        "-print_format", "json",
        "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,disposition",
        filePath
      ],
      { encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
    );
    const parsed = JSON.parse(out);
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === "video" && !(s.disposition && Number(s.disposition.attached_pic) === 1));
    const aStream = streams.find((s) => s.codec_type === "audio");
    let fps = 30;
    if (vStream) {
      const rateStr = String(vStream.avg_frame_rate || vStream.r_frame_rate || "");
      const rm = rateStr.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
      if (rm && Number(rm[2]) > 0) {
        const val = Number(rm[1]) / Number(rm[2]);
        if (Number.isFinite(val) && val >= 1 && val <= 240) fps = Number(val.toFixed(2));
      }
    }
    const info = {
      hasVideo: Boolean(vStream && parseInt(vStream.width, 10) > 0 && parseInt(vStream.height, 10) > 0),
      hasAudio: Boolean(aStream),
      videoCodec: String(vStream?.codec_name || "").toLowerCase(),
      audioCodec: String(aStream?.codec_name || "").toLowerCase(),
      width: parseInt(vStream?.width, 10) || 0,
      height: parseInt(vStream?.height, 10) || 0,
      fps,
      duration: parseFloat(parsed?.format?.duration || "0") || 0,
      probeOk: true
    };
    codecProbeCache.set(cacheKey, { fileSize, mtimeMs, info });
    return info;
  } catch {
    return fallback;
  }
}

function evaluateProxyNeed(info, force = false, preset = PROXY_QUALITY_PRESETS.medium) {
  if (!info || !info.hasVideo) {
    return { needed: false, reason: "no_video" };
  }
  const codec = String(info.videoCodec || "").toLowerCase();
  const shortEdge = Math.min(info.width || 0, info.height || 0);
  const maxDim = Math.max(info.width || 0, info.height || 0);
  const isHeavyCodec = HEAVY_CODECS.has(codec);
  const isAbovePresetRes = shortEdge > (preset.maxShortEdge || 720) + 16;
  const isHighRes = maxDim > 1920;
  const isHighFps = (info.fps || 30) > 65;
  if (isHeavyCodec) {
    return { needed: true, reason: `codec_${codec}` };
  }
  if (isHighRes || (preset.key !== "high" && isAbovePresetRes)) {
    return { needed: true, reason: `res_${info.width}x${info.height}_to_${preset.maxShortEdge}p` };
  }
  if (isHighFps) {
    return { needed: true, reason: `high_fps_${Math.round(info.fps)}` };
  }
  if (force) {
    return { needed: true, reason: "forced" };
  }
  return { needed: false, reason: "already_lightweight" };
}

function getProxyCacheDir(ctx) {
  const baseDir = ctx?.userDataDir || (ctx?.tempDir ? path.dirname(ctx.tempDir) : process.cwd());
  const dir = path.join(baseDir, "proxy_cache");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function pruneProxyCache(cacheDir, keepFileName = "") {
  try {
    if (!fs.existsSync(cacheDir)) return;
    const entries = fs.readdirSync(cacheDir)
      .filter((name) => name.endsWith(".mp4") && !name.endsWith(".tmp.mp4") && name !== keepFileName)
      .map((name) => {
        const fp = path.join(cacheDir, name);
        try {
          const st = fs.statSync(fp);
          return { name, fp, size: st.size, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    let totalBytes = 0;
    for (let i = 0; i < entries.length; i++) {
      totalBytes += entries[i].size;
      if (i >= MAX_CACHE_FILES - 1 || totalBytes > MAX_CACHE_BYTES) {
        try { fs.unlinkSync(entries[i].fp); } catch {}
      }
    }
  } catch {
    // non-fatal cache cleanup
  }
}

function buildEncodeArgs(filePath, tmpOutPath, info, hwProfile, useHardware = true, preset = PROXY_QUALITY_PRESETS.medium) {
  const isPortrait = (info.height || 0) > (info.width || 0);
  const maxShort = Number(preset?.maxShortEdge) || 720;
  const scaleExpr = isPortrait
    ? `scale='min(${maxShort},iw)':-2:flags=fast_bilinear,setsar=1,format=yuv420p`
    : `scale=-2:'min(${maxShort},ih)':flags=fast_bilinear,setsar=1,format=yuv420p`;

  const cqStr = String(preset?.cq || 25);
  const brStr = String(preset?.bitrate || "3500k");
  const maxRateStr = String(preset?.maxrate || "5M");
  const bufSizeStr = String(preset?.bufsize || "6M");

  let vArgs;
  let encoderUsed = "libx264";
  if (useHardware && hwProfile?.hasNvenc) {
    encoderUsed = "h264_nvenc";
    vArgs = [
      "-c:v", "h264_nvenc",
      "-preset", "p1",
      "-rc", "vbr",
      "-cq", cqStr,
      "-b:v", brStr,
      "-maxrate", maxRateStr,
      "-bufsize", bufSizeStr,
      "-g", "30",
      "-bf", "0",
      "-pix_fmt", "yuv420p"
    ];
  } else if (useHardware && hwProfile?.hasQsv) {
    encoderUsed = "h264_qsv";
    vArgs = [
      "-c:v", "h264_qsv",
      "-preset", "veryfast",
      "-global_quality", cqStr,
      "-g", "30",
      "-bf", "0",
      "-pix_fmt", "yuv420p"
    ];
  } else if (useHardware && hwProfile?.hasAmf) {
    encoderUsed = "h264_amf";
    vArgs = [
      "-c:v", "h264_amf",
      "-quality", "speed",
      "-b:v", brStr,
      "-g", "30",
      "-bf", "0",
      "-pix_fmt", "yuv420p"
    ];
  } else {
    encoderUsed = "libx264";
    vArgs = [
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-tune", "fastdecode",
      "-crf", String(Math.max(20, (preset?.cq || 25) - 1)),
      "-g", "30",
      "-bf", "0",
      "-pix_fmt", "yuv420p"
    ];
  }

  const aArgs = !info.hasAudio
    ? ["-an"]
    : info.audioCodec === "aac"
      ? ["-c:a", "copy"]
      : ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"];

  const args = [
    "-y",
    "-hide_banner",
    "-i", filePath,
    "-map", "0:v:0",
    ...(info.hasAudio ? ["-map", "0:a:0?"] : []),
    "-vf", scaleExpr,
    ...vArgs,
    ...aArgs,
    "-movflags", "+faststart",
    tmpOutPath
  ];
  return { args, encoderUsed };
}

function runFfmpegProxyOnce(args, durationSec, job, registerProcess) {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    if (typeof registerProcess === "function") {
      try { registerProcess(proc, `proxy_${job.key}`); } catch {}
    }
    let errTail = "";
    proc.stderr?.on("data", (chunk) => {
      const s = chunk.toString();
      errTail = (errTail + s).slice(-1200);
      const t = parseFfmpegTimeSec(s);
      if (t !== null && durationSec > 0) {
        const pct = Math.min(97, Math.max(5, Math.round((t / durationSec) * 95)));
        if (pct > job.progress) job.progress = pct;
      }
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg proxy exited ${code}: ${errTail.slice(-300)}`));
    });
  });
}

export function requestPreviewProxy(filePath, opts = {}, ctx = {}) {
  const cleanPath = String(filePath || "").trim();
  if (!cleanPath || !fs.existsSync(cleanPath)) {
    return { ok: false, status: "error", error: "Source video not found" };
  }
  let stat;
  try {
    stat = fs.statSync(cleanPath);
    if (!stat.isFile()) return { ok: false, status: "error", error: "Not a file" };
  } catch (err) {
    return { ok: false, status: "error", error: err instanceof Error ? err.message : String(err) };
  }

  const preset = resolveProxyPreset(opts.quality);
  const info = probeVideoCodecFast(cleanPath, stat.size, stat.mtimeMs);
  const need = evaluateProxyNeed(info, Boolean(opts.force), preset);
  const key = buildProxyKey(cleanPath, stat.size, stat.mtimeMs, preset.tag);

  if (!need.needed) {
    return {
      ok: true,
      status: "skipped",
      key,
      quality: preset.key,
      reason: need.reason,
      codec: info.videoCodec,
      width: info.width,
      height: info.height,
      fps: info.fps
    };
  }

  const cacheDir = getProxyCacheDir(ctx);
  const finalName = `proxy_${key}_${preset.tag}.mp4`;
  const finalPath = path.join(cacheDir, finalName);

  // Instant hit from persistent proxy cache!
  if (fs.existsSync(finalPath)) {
    try {
      const pStat = fs.statSync(finalPath);
      if (pStat.size > 16384) {
        const now = new Date();
        try { fs.utimesSync(finalPath, now, now); } catch {}
        return {
          ok: true,
          status: "ready",
          key,
          progress: 100,
          cached: true,
          reason: need.reason,
          codec: info.videoCodec,
          width: info.width,
          height: info.height,
          proxyPath: finalPath,
          proxyUrl: `/api/media/stream?path=${encodeURIComponent(finalPath)}`
        };
      }
    } catch {}
  }

  // Deduplicate in-flight build for the same file
  const existing = inFlightJobs.get(key);
  if (existing) {
    return {
      ok: true,
      status: existing.status,
      key,
      progress: existing.progress,
      reason: existing.reason,
      codec: existing.codec,
      width: existing.width,
      height: existing.height,
      proxyPath: existing.proxyPath || null,
      proxyUrl: existing.proxyUrl || null,
      encoderUsed: existing.encoderUsed || null
    };
  }

  const tmpPath = path.join(cacheDir, `proxy_${key}_${Date.now()}.tmp.mp4`);
  const job = {
    key,
    filePath: cleanPath,
    status: "building",
    progress: 4,
    reason: need.reason,
    codec: info.videoCodec,
    width: info.width,
    height: info.height,
    proxyPath: null,
    proxyUrl: null,
    encoderUsed: null,
    error: null,
    startedAt: Date.now()
  };
  inFlightJobs.set(key, job);
  finishedJobs.delete(key);

  (async () => {
    try {
      const hwPlan = buildEncodeArgs(cleanPath, tmpPath, info, ctx.hwProfile, true, preset);
      job.encoderUsed = hwPlan.encoderUsed;
      try {
        await runFfmpegProxyOnce(hwPlan.args, info.duration, job, ctx.registerSubprocess);
      } catch (hwErr) {
        if (hwPlan.encoderUsed !== "libx264") {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
          const cpuPlan = buildEncodeArgs(cleanPath, tmpPath, info, ctx.hwProfile, false, preset);
          job.encoderUsed = cpuPlan.encoderUsed;
          job.progress = 5;
          await runFfmpegProxyOnce(cpuPlan.args, info.duration, job, ctx.registerSubprocess);
        } else {
          throw hwErr;
        }
      }
      if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size < 8192) {
        throw new Error("Generated proxy file is empty");
      }
      try { if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); } catch {}
      fs.renameSync(tmpPath, finalPath);
      pruneProxyCache(cacheDir, finalName);
      job.status = "ready";
      job.progress = 100;
      job.proxyPath = finalPath;
      job.proxyUrl = `/api/media/stream?path=${encodeURIComponent(finalPath)}`;
      finishedJobs.set(key, { ...job, elapsedMs: Date.now() - job.startedAt });
    } catch (err) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      job.status = "error";
      job.error = err instanceof Error ? err.message : String(err);
      finishedJobs.set(key, { ...job });
    } finally {
      inFlightJobs.delete(key);
    }
  })();

  return {
    ok: true,
    status: "building",
    key,
    progress: job.progress,
    reason: need.reason,
    codec: info.videoCodec,
    width: info.width,
    height: info.height,
    encoderUsed: job.encoderUsed
  };
}

export function getPreviewProxyStatus(key) {
  const k = String(key || "").trim();
  if (!k) return { ok: false, status: "error", error: "Missing proxy key" };
  const active = inFlightJobs.get(k);
  if (active) {
    return {
      ok: true,
      status: active.status,
      key: k,
      progress: active.progress,
      codec: active.codec,
      width: active.width,
      height: active.height,
      encoderUsed: active.encoderUsed,
      proxyPath: active.proxyPath,
      proxyUrl: active.proxyUrl
    };
  }
  const done = finishedJobs.get(k);
  if (done) {
    return {
      ok: done.status === "ready",
      status: done.status,
      key: k,
      progress: done.progress,
      codec: done.codec,
      width: done.width,
      height: done.height,
      encoderUsed: done.encoderUsed,
      elapsedMs: done.elapsedMs,
      proxyPath: done.proxyPath,
      proxyUrl: done.proxyUrl,
      error: done.error
    };
  }
  return { ok: false, status: "unknown", key: k };
}

export function clearPreviewProxyCache(ctx = {}) {
  const cacheDir = getProxyCacheDir(ctx);
  let removed = 0;
  let freedBytes = 0;
  try {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.endsWith(".mp4")) continue;
      const fp = path.join(cacheDir, name);
      try {
        const st = fs.statSync(fp);
        fs.unlinkSync(fp);
        removed += 1;
        freedBytes += st.size;
      } catch {}
    }
  } catch {}
  finishedJobs.clear();
  return { ok: true, removed, freedBytes };
}
