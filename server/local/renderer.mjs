import { resolveEffectiveKaramaxStyle } from "../../shared/karamaxStyleResolver.mjs";
import { generateAssContent } from "./assGenerator.mjs";
import { VIDEO_EXTENSIONS, probeMediaMeta } from "./media.mjs";
import { normalizeLyricsTimestamps } from "./subtitles.mjs";
import { appendLoudnormPass2, buildProAudioGraph, buildProVideoSpec, measureAudioLead, measureLoudnormPass1, resolveLoudnessSpec } from "#runtime/proExporter.mjs";
import { prepareSkiaVideoPlan } from "#runtime/skiaVideoRenderer.mjs";
import { buildFreeWatermarkGridFilter } from "./freeWatermarkGrid.mjs";
import { buildSafeOutputFilePath, escapeFfmpegFilterPath } from "#runtime/userDataPaths.mjs";
import { spawn as spawn6 } from "child_process";
import fs14 from "fs";
import path15 from "path";

function parseFfmpegTimeToSec(line) {
  const m = line.match(/time=(\d{2}):(\d{2}):(\d{2}\.\d{2})/);
  if (!m) return null;
  return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
}
function clampEvenRange(val, minVal, maxVal) {
  const lo = Math.max(0, Math.ceil(minVal / 2) * 2);
  const hi = Math.max(lo, Math.floor(maxVal / 2) * 2);
  const rounded = Math.round(val / 2) * 2;
  return Math.max(lo, Math.min(hi, rounded));
}
function normalizeVideoScalePct(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 100;
  return Math.max(10, Math.min(400, Math.round(n)));
}
function normalizeVideoOffsetPct(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.max(-150, Math.min(150, n));
  return Math.abs(clamped) < 0.005 ? 0 : clamped;
}
function computeScaledVideoBox(srcW, srcH, targetW, targetH, videoScalePct = 100, videoOffsetXPct = 0, videoOffsetYPct = 0) {
  const tw = Math.max(2, Math.floor(Number(targetW) / 2) * 2);
  const th = Math.max(2, Math.floor(Number(targetH) / 2) * 2);
  const sw = Number(srcW) > 0 ? Math.round(Number(srcW)) : tw;
  const sh = Number(srcH) > 0 ? Math.round(Number(srcH)) : th;
  const pct = normalizeVideoScalePct(videoScalePct);
  const offXPct = normalizeVideoOffsetPct(videoOffsetXPct);
  const offYPct = normalizeVideoOffsetPct(videoOffsetYPct);
  const userScale = pct / 100;
  const isIdentity = Math.abs(userScale - 1) < 0.001 && Math.abs(offXPct) < 0.005 && Math.abs(offYPct) < 0.005;
  if (isIdentity && sw === tw && sh === th) {
    return {
      offscreen: false,
      needsCrop: false,
      cropW: sw,
      cropH: sh,
      cropX: 0,
      cropY: 0,
      needsScale: false,
      fitW: tw,
      fitH: th,
      needsPad: false,
      padX: 0,
      padY: 0
    };
  }
  const baseScale = Math.min(tw / sw, th / sh);
  const effScale = baseScale * userScale;
  const drawW = sw * effScale;
  const drawH = sh * effScale;
  const vx0 = (tw - drawW) * 0.5 + (tw * offXPct) / 100;
  const vy0 = (th - drawH) * 0.5 + (th * offYPct) / 100;
  const vx1 = vx0 + drawW;
  const vy1 = vy0 + drawH;

  const visX0 = Math.max(0, vx0);
  const visY0 = Math.max(0, vy0);
  const visX1 = Math.min(tw, vx1);
  const visY1 = Math.min(th, vy1);
  if (visX1 - visX0 < 2 || visY1 - visY0 < 2) {
    return {
      offscreen: true,
      needsCrop: false,
      cropW: sw,
      cropH: sh,
      cropX: 0,
      cropY: 0,
      needsScale: true,
      fitW: tw,
      fitH: th,
      needsPad: false,
      padX: 0,
      padY: 0
    };
  }

  const coversFullX = visX0 <= 1 && visX1 >= tw - 1;
  const coversFullY = visY0 <= 1 && visY1 >= th - 1;
  const clippedLeftOrRight = vx0 < -0.5 || vx1 > tw + 0.5;
  const clippedTopOrBottom = vy0 < -0.5 || vy1 > th + 0.5;

  const srcX0 = (visX0 - vx0) / effScale;
  const srcY0 = (visY0 - vy0) / effScale;
  const srcCropW = (visX1 - visX0) / effScale;
  const srcCropH = (visY1 - visY0) / effScale;

  const cropW = clippedLeftOrRight ? clampEvenRange(srcCropW, 2, sw) : sw;
  const cropH = clippedTopOrBottom ? clampEvenRange(srcCropH, 2, sh) : sh;
  const cropX = clippedLeftOrRight ? clampEvenRange(srcX0, 0, Math.max(0, sw - cropW)) : 0;
  const cropY = clippedTopOrBottom ? clampEvenRange(srcY0, 0, Math.max(0, sh - cropH)) : 0;
  const needsCrop = cropW < sw || cropH < sh || cropX > 0 || cropY > 0;

  let fitW = coversFullX ? tw : clampEvenRange(visX1 - visX0, 2, tw);
  let fitH = coversFullY ? th : clampEvenRange(visY1 - visY0, 2, th);
  if (coversFullX || Math.abs(tw - fitW) <= 2 && visX0 <= 1) fitW = tw;
  if (coversFullY || Math.abs(th - fitH) <= 2 && visY0 <= 1) fitH = th;

  const needsPad = fitW < tw || fitH < th;
  const padX = needsPad ? clampEvenRange(visX0, 0, Math.max(0, tw - fitW)) : 0;
  const padY = needsPad ? clampEvenRange(visY0, 0, Math.max(0, th - fitH)) : 0;
  const needsScale = fitW !== cropW || fitH !== cropH;
  return { offscreen: false, needsCrop, cropW, cropH, cropX, cropY, needsScale, fitW, fitH, needsPad, padX, padY };
}
function buildCpuVideoScaleFilter(srcW, srcH, targetW, targetH, videoScalePct = 100, videoOffsetXPct = 0, videoOffsetYPct = 0) {
  const pct = normalizeVideoScalePct(videoScalePct);
  const offX = normalizeVideoOffsetPct(videoOffsetXPct);
  const offY = normalizeVideoOffsetPct(videoOffsetYPct);
  const hasDims = Number(srcW) > 0 && Number(srcH) > 0;
  if (!hasDims && pct === 100 && offX === 0 && offY === 0) {
    return `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  }
  const box = computeScaledVideoBox(hasDims ? srcW : targetW, hasDims ? srcH : targetH, targetW, targetH, pct, offX, offY);
  if (box.offscreen) {
    return `scale=${targetW}:${targetH}:flags=fast_bilinear,drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill,setsar=1`;
  }
  const stages = [];
  if (box.needsCrop) {
    stages.push(`crop=${box.cropW}:${box.cropH}:${box.cropX}:${box.cropY}`);
  }
  if (box.needsScale) {
    const flags = pct !== 100 || offX !== 0 || offY !== 0 ? "bicubic" : "fast_bilinear";
    stages.push(`scale=${box.fitW}:${box.fitH}:flags=${flags}`);
  }
  if (box.needsPad) {
    stages.push(`pad=${targetW}:${targetH}:${box.padX}:${box.padY}:color=black`);
  }
  stages.push("setsar=1");
  return stages.join(",");
}
function runFfmpegEncode(args, cwd, totalDurationSec, registerProcess, onProgress, jobId, encoderLabel = "") {
  const cleanEnc = String(encoderLabel || "").trim();
  const encSuffix = cleanEnc
    ? ` [${/^(libx264|libx265|libvpx)/.test(cleanEnc) ? `${cleanEnc} CPU` : cleanEnc}]`
    : "";
  return new Promise((resolve, reject) => {
    const proc = registerProcess(spawn6("ffmpeg", args, { cwd, windowsHide: true }), jobId);
    let errTail = "";
    proc.stderr?.on("data", (chunk) => {
      const str = chunk.toString();
      errTail = (errTail + str).slice(-1200);
      const t = parseFfmpegTimeToSec(str);
      if (t !== null && totalDurationSec > 0) {
        const pct = Math.min(98, Math.max(8, Math.round(t / totalDurationSec * 95)));
        onProgress(pct, `Rendering video${encSuffix} (${pct}%)...`);
      }
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg render exited with code ${code}: ${errTail.slice(-400)}`));
      }
    });
  });
}
async function renderKaraokeVideo(req, ctx) {
  const exportDir = req.customExportDir?.trim() || ctx.defaultExportDir;
  fs14.mkdirSync(exportDir, { recursive: true });
  const customOutputName = typeof req.outputFileName === "string"
    ? req.outputFileName.trim().replace(/\.(mp4|mov|webm|mkv)$/i, "").trim()
    : "";
  const baseName = customOutputName || (req.videoPath ? path15.basename(req.videoPath, path15.extname(req.videoPath)) : "Karamax_Track");
  const suffix = customOutputName ? "" : (req.outputSuffix !== void 0 ? String(req.outputSuffix) : "_Karaoke");
  const requestedFormatMode = String(
    req.formatMode || (String(req.format || "").toLowerCase().includes("hevc") ? "mp4_hevc" : "mp4_h264")
  ).trim().toLowerCase();
  const isSyntheticBg = requestedFormatMode === "chroma_mp4" || requestedFormatMode.startsWith("alpha_");
  const useBg = !isSyntheticBg && Boolean(req.useBackgroundVideo && req.backgroundVideoPath && fs14.existsSync(req.backgroundVideoPath));
  const visibleExtraVideoTrack = !isSyntheticBg && !useBg && Array.isArray(req.extraAudioTracks)
    ? [...req.extraAudioTracks].reverse().find((t2) => {
        if (!t2 || t2.videoHidden) return false;
        const fp = t2.filePath || t2.path;
        if (!fp || !fs14.existsSync(fp)) return false;
        const pm = probeMediaMeta(fp);
        if (pm.hasVideo === true) return true;
        return pm.probeOk === false && (t2.hasVideo === true || VIDEO_EXTENSIONS.has(path15.extname(fp).toLowerCase()));
      })
    : null;
  const mainVideoHidden = Boolean(req.mainVideoHidden);
  const visualOffsetSec = visibleExtraVideoTrack ? Number(visibleExtraVideoTrack.offsetSec) || 0 : 0;
  const visualSource = useBg
    ? req.backgroundVideoPath
    : visibleExtraVideoTrack
      ? (visibleExtraVideoTrack.filePath || visibleExtraVideoTrack.path)
      : mainVideoHidden
        ? ""
        : req.videoPath;
  if (!isSyntheticBg && !mainVideoHidden && !visibleExtraVideoTrack && (!visualSource || !fs14.existsSync(visualSource))) {
    throw new Error(`Source video not found: ${visualSource || "(none)"}`);
  }
  const rawVisualMeta = visualSource && fs14.existsSync(visualSource)
    ? probeMediaMeta(visualSource)
    : { width: Number(req.videoWidth) || 1920, height: Number(req.videoHeight) || 1080, duration: 0, isVertical: Boolean(req.isVertical), fps: Number(req.videoFps) || 30, hasVideo: false, probeOk: false };
  const visualMeta = rawVisualMeta.probeOk === false && visualSource
    ? {
        ...rawVisualMeta,
        width: Number(req.videoWidth) || rawVisualMeta.width || 1920,
        height: Number(req.videoHeight) || rawVisualMeta.height || 1080,
        fps: Number(req.videoFps) || rawVisualMeta.fps || 30,
        duration: Number(req.durationSec) || rawVisualMeta.duration || 0,
        isVertical: req.isVertical !== void 0 ? Boolean(req.isVertical) : (Number(req.videoHeight) || 1080) > (Number(req.videoWidth) || 1920)
      }
    : rawVisualMeta;
  const hasVisualVideo = !isSyntheticBg && Boolean(visualSource && fs14.existsSync(visualSource) && visualMeta.hasVideo === true);
  const effectiveVisualSource = hasVisualVideo ? visualSource : "";
  const isUsingMainVisual = Boolean(!isSyntheticBg && !useBg && hasVisualVideo && effectiveVisualSource === req.videoPath && Math.abs(visualOffsetSec) < 0.01);
  const audioMeta = req.videoPath && fs14.existsSync(req.videoPath) ? probeMediaMeta(req.videoPath) : visualMeta;
  const maxLyricEnd = Array.isArray(req.lyricsLines) && req.lyricsLines.length > 0 ? Math.max(...req.lyricsLines.map((l) => Number(l?.endTime) || 0)) + 2 : 0;
  const totalDuration = Math.max(0.5, Number(req.durationSec) || audioMeta.duration || visualMeta.duration || maxLyricEnd || 180);
  const rawCustomW = Number(req.customWidth || req.subtitleStyle?.karamax?.basic?.screenWidth) || 0;
  const rawCustomH = Number(req.customHeight || req.subtitleStyle?.karamax?.basic?.screenHeight) || 0;
  const hasCustomScreen = rawCustomW >= 320 && rawCustomH >= 240;
  const isVertical = hasCustomScreen ? rawCustomH > rawCustomW : Boolean(req.isVertical !== void 0 ? req.isVertical : visualMeta.isVertical);
  const cleanTitle = (req.songTitle || baseName).replace(/^\d+[\s._-]+/, "").replace(/\[[^\]]*\]/g, " ").replace(/_/g, " ").replace(/\s{2,}/g, " ").trim();
  const offsetSec = Number(req.syncOffsetMs || 0) / 1e3;
  const normalizedLyrics = normalizeLyricsTimestamps(req.lyricsLines || [], offsetSec);
  let assPath = null;
  let stagedFontsDir = null;
  const freeWmTempFiles = [];
  let outFilePath = "";
  const isCancelled = () => Boolean(ctx.isJobCancelled?.());
  const throwIfCancelled = () => {
    if (isCancelled()) {
      const err = new Error("Xuất video đã bị hủy bởi người dùng.");
      err.code = "EXPORT_CANCELLED";
      throw err;
    }
  };
  try {
    throwIfCancelled();
    let targetW = isVertical ? 1080 : 1920;
    let targetH = isVertical ? 1920 : 1080;
    let targetBv = "8M";
    let targetMaxRate = "12M";
    let targetBufSize = "16M";
    if (hasCustomScreen) {
      targetW = Math.max(320, Math.min(7680, Math.round(rawCustomW / 2) * 2));
      targetH = Math.max(240, Math.min(4320, Math.round(rawCustomH / 2) * 2));
      const pixels = targetW * targetH;
      if (pixels >= 7e6) {
        targetBv = "22M";
        targetMaxRate = "32M";
        targetBufSize = "44M";
      } else if (pixels >= 3.2e6) {
        targetBv = "14M";
        targetMaxRate = "20M";
        targetBufSize = "28M";
      }
    } else {
      const resStr = req.resolution || "1080p";
      if (resStr.includes("4K")) {
        targetW = isVertical ? 2160 : 3840;
        targetH = isVertical ? 3840 : 2160;
        targetBv = "22M";
        targetMaxRate = "32M";
        targetBufSize = "44M";
      } else if (resStr.includes("2K")) {
        targetW = isVertical ? 1440 : 2560;
        targetH = isVertical ? 2560 : 1440;
        targetBv = "14M";
        targetMaxRate = "20M";
        targetBufSize = "28M";
      } else if (resStr.includes("720")) {
        targetW = isVertical ? 720 : 1280;
        targetH = isVertical ? 1280 : 720;
        targetBv = "5M";
        targetMaxRate = "8M";
        targetBufSize = "12M";
      }
    }
    const videoScalePct = normalizeVideoScalePct(req.subtitleStyle?.karamax?.basic?.videoScalePct);
    const videoOffsetXPct = normalizeVideoOffsetPct(req.subtitleStyle?.karamax?.basic?.videoOffsetXPct);
    const videoOffsetYPct = normalizeVideoOffsetPct(req.subtitleStyle?.karamax?.basic?.videoOffsetYPct);
    const scaleFilter = hasVisualVideo
      ? buildCpuVideoScaleFilter(visualMeta.width, visualMeta.height, targetW, targetH, videoScalePct, videoOffsetXPct, videoOffsetYPct)
      : "";
    const outFps = Number(req.fps) > 0 ? Number(req.fps) : Math.round(visualMeta.fps || 30) || 30;
    const runtimeRoot = ctx.unpackedRoot || ctx.projectRoot;
    const safeCwd = ctx.safeCwd || runtimeRoot;
    const publicFontsDir = path15.join(runtimeRoot, "public", "fonts");
    let resolvedFontsDir = fs14.existsSync(publicFontsDir) ? publicFontsDir : "";
    const requestedFonts = /* @__PURE__ */ new Set();
    const pushFont = (f) => {
      const s = String(f || "").trim();
      if (s && s.toLowerCase() !== "auto") requestedFonts.add(s);
    };
    pushFont(req.subtitleStyle?.font);
    pushFont(req.subtitleStyle?.karamax?.subtitle?.phonetic?.fontFamily);
    const actorOverridesObj = req.subtitleStyle?.karamax?.actorStyles || req.subtitleStyle?.actorStyles || {};
    if (actorOverridesObj && typeof actorOverridesObj === "object") {
      for (const ov of Object.values(actorOverridesObj)) {
        pushFont(ov?.font);
        pushFont(ov?.karamax?.subtitle?.phonetic?.fontFamily);
      }
    }
    const matchedFiles = [];
    if (requestedFonts.size > 0 && ctx.resolveFontFiles) {
      for (const fam of requestedFonts) {
        for (const fp of ctx.resolveFontFiles(fam) || []) {
          if (!matchedFiles.includes(fp)) matchedFiles.push(fp);
        }
      }
    }
    const resolvedStyle = resolveEffectiveKaramaxStyle(req.subtitleStyle || {});
    const decor = resolvedStyle.decoration;
    const beatGain = Number(Math.pow(10, (req.isBeatMuted ? -100 : req.beatVolumeDb ?? 0) / 20).toFixed(4));
    const vocalGain = Number(Math.pow(10, (req.isVocalMuted ? -100 : req.vocalVolumeDb ?? -60) / 20).toFixed(4));
    const isAlphaMode = requestedFormatMode.startsWith("alpha_");
    const isChromaMode = requestedFormatMode === "chroma_mp4";
    const extBeat = req.externalBeat && req.externalBeat.enabled && req.externalBeat.filePath && fs14.existsSync(req.externalBeat.filePath) ? req.externalBeat : null;
    const mainAudioMuted = Boolean(req.mainAudioMuted);
    const activeAudioTrack = req.activeAudioTrack === "original" ? "original" : "beat";
    const isBeatMuted = Boolean(req.isBeatMuted);
    const validExtraAudioTracks = Array.isArray(req.extraAudioTracks) ? req.extraAudioTracks.filter((t2) => t2 && !t2.muted && (t2.filePath || t2.path) && fs14.existsSync(t2.filePath || t2.path)) : [];
    const hasInst = Boolean(req.instrumentalPath && fs14.existsSync(req.instrumentalPath));
    const hasVocal = Boolean(req.vocalsPath && fs14.existsSync(req.vocalsPath));
    const videoHasAudio = Boolean(req.videoPath && fs14.existsSync(req.videoPath) && audioMeta.hasAudio !== false);
    const useSeparatedAudio = activeAudioTrack !== "original" && (Boolean(extBeat) || hasInst);
    const shouldIncludeAudioPre = req.includeAudio !== void 0 ? Boolean(req.includeAudio) : !isAlphaMode;
    const hasMainAudioPre = !mainAudioMuted && Boolean(
      useSeparatedAudio ? (!isBeatMuted && beatGain > 1e-4 && (Boolean(extBeat) || hasInst)) || (hasVocal && !req.isVocalMuted && vocalGain > 1e-3) : videoHasAudio
    );
    const willHaveAudio = shouldIncludeAudioPre && Boolean(hasMainAudioPre || validExtraAudioTracks.length > 0);
    const useFfmpegSpectrum = Boolean(decor.spectrumEnabled && !isAlphaMode && willHaveAudio);
    const forceFreeWatermark = Boolean(req.forceKaramaxFreeWatermark && !isAlphaMode);
    const canUseNvencCuda = forceFreeWatermark
      ? false
      : (requestedFormatMode === "mp4_hevc" || requestedFormatMode === "mov_hevc")
        ? Boolean(ctx.hwProfile?.hasHevcNvenc)
        : !isAlphaMode && Boolean(ctx.hwProfile?.hasNvenc);
    const skiaPlan = req.forceAssRenderer === true || Math.abs(visualOffsetSec) >= 0.01 ? null : await prepareSkiaVideoPlan({
      projectRoot: runtimeRoot,
      lyricsLines: normalizedLyrics,
      subtitleStyle: req.subtitleStyle || {},
      resolvedStyle,
      width: targetW,
      height: targetH,
      fps: outFps,
      durationSec: totalDuration,
      isVertical,
      isAlpha: isAlphaMode,
      isChromaKey: isChromaMode,
      chromaKeyHex: req.chromaKeyHex || "#00ff00",
      visualSource: effectiveVisualSource,
      visualWidth: visualMeta.width || targetW,
      visualHeight: visualMeta.height || targetH,
      videoScalePct,
      videoOffsetXPct,
      videoOffsetYPct,
      scaleFilter,
      useBg,
      bgOffset: Number(req.backgroundVideoOffset) || 0,
      useFfmpegSpectrum,
      cleanTitle,
      extraFontFiles: matchedFiles,
      canUseNvencCuda
    });
    let assFilter = "";
    if (!skiaPlan) {
      const assFileName = `karaoke_${Date.now()}_${Math.floor(Math.random() * 1e4)}.ass`;
      assPath = path15.join(ctx.tempDir, assFileName);
      const assContent = generateAssContent(normalizedLyrics, {
        ...req.subtitleStyle || {},
        isVertical,
        totalDurationSec: totalDuration,
        songTitle: cleanTitle
      });
      fs14.writeFileSync(assPath, assContent, "utf8");
      if (matchedFiles.length > 0) {
        const needsStaging = matchedFiles.some((fp) => {
          const low = path15.resolve(fp).toLowerCase();
          const inPublic = low.startsWith(path15.resolve(publicFontsDir).toLowerCase());
          const inWinFonts = low.startsWith("c:\\windows\\fonts\\");
          return !inPublic && !inWinFonts;
        });
        if (needsStaging) {
          const dirName = `fonts_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
          stagedFontsDir = path15.join(ctx.tempDir, dirName);
          fs14.mkdirSync(stagedFontsDir, { recursive: true });
          for (const fp of matchedFiles) {
            try {
              if (fs14.existsSync(fp)) {
                fs14.copyFileSync(fp, path15.join(stagedFontsDir, path15.basename(fp)));
              }
            } catch {
            }
          }
          if (fs14.existsSync(publicFontsDir)) {
            for (const f of fs14.readdirSync(publicFontsDir)) {
              const srcF = path15.join(publicFontsDir, f);
              const dstF = path15.join(stagedFontsDir, f);
              if (!fs14.existsSync(dstF) && fs14.statSync(srcF).isFile()) {
                try {
                  fs14.copyFileSync(srcF, dstF);
                } catch {
                }
              }
            }
          }
          resolvedFontsDir = stagedFontsDir;
        }
      }
      const escAss = escapeFfmpegFilterPath(assPath);
      assFilter = resolvedFontsDir ? `ass='${escAss}':fontsdir='${escapeFfmpegFilterPath(resolvedFontsDir)}'` : `ass='${escAss}'`;
    }
    const videoSpec = buildProVideoSpec({
      formatMode: requestedFormatMode,
      hwProfile: ctx.hwProfile,
      targetW,
      targetH,
      targetBv,
      targetMaxRate,
      targetBufSize,
      bitratePreset: req.bitratePreset || "recommended",
      threads: ctx.hwProfile.cpuThreadsPerWorker || 4,
      fps: outFps,
      forceFps: Number(req.fps) > 0,
      durationSec: totalDuration,
      chromaKeyHex: req.chromaKeyHex || "#00ff00",
      assFilter,
      scaleFilter,
      visualSource: effectiveVisualSource,
      useBg,
      bgOffset: Number(req.backgroundVideoOffset) || 0,
      visualOffsetSec
    });
    const outExt = videoSpec.ext || ".mp4";
    const safeOut = buildSafeOutputFilePath(exportDir, baseName, suffix, outExt, Boolean(req.cleanFileName), "Karamax_Track");
    const fileName = safeOut.fileName;
    outFilePath = safeOut.outputPath;
    const pitch = Number(req.pitchShift) || 0;
    const pitchFactor = Math.pow(2, pitch / 12);
    const invTempo = Math.max(0.5, Math.min(2, 1 / pitchFactor));
    const pitchFilter = Math.abs(pitch) >= 0.05 ? ctx.hwProfile.hasRubberband ? `rubberband=pitch=${pitchFactor.toFixed(5)}` : `asetrate=${Math.round(48e3 * pitchFactor)},aresample=48000,atempo=${invTempo.toFixed(5)}` : "";
    const shouldIncludeAudio = req.includeAudio !== void 0 ? Boolean(req.includeAudio) : videoSpec.includeAudio;
    const [beatLeadSec, vocalLeadSec, srcLeadSec, extraTracksWithLead] = shouldIncludeAudio ? await Promise.all([
      !mainAudioMuted && useSeparatedAudio && !isBeatMuted && extBeat ? measureAudioLead(extBeat.filePath) : !mainAudioMuted && useSeparatedAudio && !isBeatMuted && hasInst ? measureAudioLead(req.instrumentalPath) : Promise.resolve(0),
      !mainAudioMuted && useSeparatedAudio && hasVocal && !req.isVocalMuted && vocalGain > 1e-3 ? measureAudioLead(req.vocalsPath) : Promise.resolve(0),
      !mainAudioMuted && !useSeparatedAudio && videoHasAudio ? measureAudioLead(req.videoPath) : Promise.resolve(0),
      validExtraAudioTracks.length > 0 ? Promise.all(
        validExtraAudioTracks.map(async (t2) => ({
          ...t2,
          leadSec: await measureAudioLead(t2.filePath || t2.path)
        }))
      ) : Promise.resolve([])
    ]) : [0, 0, 0, []];
    let nextInputIdx = skiaPlan ? skiaPlan.nextInputIdx : videoSpec.nextInputIdx;
    const inputArgs = [...skiaPlan ? skiaPlan.videoInputArgs : videoSpec.videoInputArgs];
    let filterComplex = skiaPlan ? skiaPlan.videoFilterBase : videoSpec.videoFilterBase;
    let currentVideoLabel = "[vbase]";
    let audioMap = null;
    if (shouldIncludeAudio) {
      const audioGraph = buildProAudioGraph({
        inputs: {
          instrumentalPath: hasInst ? req.instrumentalPath : null,
          vocalsPath: hasVocal ? req.vocalsPath : null,
          videoAudioPath: videoHasAudio ? req.videoPath : null,
          isBeatMuted,
          isVocalMuted: Boolean(req.isVocalMuted),
          useBg: Boolean(!isUsingMainVisual),
          useSourceAudio0: isUsingMainVisual && videoHasAudio
        },
        pitchFilter,
        beatGain,
        vocalGain,
        durationSec: totalDuration,
        externalBeat: extBeat,
        extraAudioTracks: extraTracksWithLead,
        activeAudioTrack,
        mainAudioMuted,
        beatLeadSec,
        vocalLeadSec,
        srcLeadSec,
        startInputIdx: nextInputIdx
      });
      nextInputIdx = audioGraph.nextInputIdx;
      if (audioGraph.audioOutLabel) {
        let finalAudioGraph = audioGraph.audioFilterGraph;
        let finalAudioLabel = audioGraph.audioOutLabel;
        const loudSpec = resolveLoudnessSpec(
          req.loudnessPreset || "off",
          req.loudnessI,
          req.loudnessTP,
          req.loudnessLRA
        );
        if (loudSpec.enabled) {
          ctx.onProgress(4, `Đang đo chuẩn âm lượng EBU R128 (${loudSpec.targetI} LUFS)...`);
          const pass1Inputs = audioGraph.audioInputArgs.length > 0 ? audioGraph.audioInputArgs : hasVisualVideo && visualSource ? ["-i", visualSource] : videoHasAudio && req.videoPath ? ["-i", req.videoPath] : [];
          const stats = await measureLoudnormPass1({
            audioInputArgs: pass1Inputs,
            audioFilterGraph: finalAudioGraph,
            audioOutLabel: finalAudioLabel,
            durationSec: totalDuration,
            targetI: loudSpec.targetI,
            targetTP: loudSpec.targetTP,
            targetLRA: loudSpec.targetLRA,
            registerProcess: ctx.registerProcess,
            jobId: req.jobId,
            cwd: safeCwd
          });
          if (stats) {
            finalAudioGraph = appendLoudnormPass2(
              finalAudioGraph,
              finalAudioLabel,
              stats,
              loudSpec.targetI,
              loudSpec.targetTP,
              loudSpec.targetLRA
            );
            finalAudioLabel = "[aout]";
          }
        }
        inputArgs.push(...audioGraph.audioInputArgs);
        if (finalAudioGraph) {
          filterComplex += `;${finalAudioGraph}`;
        }
        audioMap = finalAudioLabel;
      }
    }
    if (!skiaPlan?.skipFfmpegWatermarkLogo && decor.watermarkImagePath && fs14.existsSync(decor.watermarkImagePath) && req.subtitleStyle?.watermarkPosition !== "none") {
      const logoIdx = nextInputIdx++;
      inputArgs.push("-i", decor.watermarkImagePath);
      const logoH = Math.max(24, Math.round(targetH * 0.065 * ((decor.watermarkScalePct || 100) / 100) / 2) * 2);
      const wmAlpha = Math.max(0.1, Math.min(1, (req.subtitleStyle?.watermarkOpacity ?? 75) / 100)).toFixed(2);
      const pos = req.subtitleStyle?.watermarkPosition || "top-right";
      const padX = Math.round(targetW * 0.03);
      const padY = Math.round(targetH * 0.03);
      const ovPos = pos === "top-left" ? `${padX}:${padY}` : pos === "bottom-right" ? `W-w-${padX}:H-h-${padY}` : `W-w-${padX}:${padY}`;
      const ovFormat = videoSpec.isAlpha ? "rgb" : "yuv420";
      filterComplex += `;[${logoIdx}:v]scale=-2:${logoH},format=rgba,colorchannelmixer=aa=${wmAlpha}${videoSpec.isAlpha ? "" : ",format=yuva420p"}[wmlogo];${currentVideoLabel}[wmlogo]overlay=${ovPos}:format=${ovFormat}[vwm]`;
      currentVideoLabel = "[vwm]";
    }
    if (decor.spectrumEnabled && !videoSpec.isAlpha && audioMap) {
      const specW = Math.round(targetW * 0.88);
      const specH = Math.max(36, Math.round((decor.spectrumHeightPx || 72) * (targetH / 540)));
      const specColor = (decor.spectrumColor || "#06B6D4").replace(/^#/, "0x");
      const specOpacity = Math.max(0.1, Math.min(1, (decor.spectrumOpacityPct ?? 75) / 100)).toFixed(2);
      const specX = Math.round(targetW * 0.06);
      const specY = Math.max(0, targetH - specH - Math.round((decor.spectrumOffsetY || 8) * (targetH / 540)));
      filterComplex += `;${audioMap}asplit=2[aout_enc][aout_spec];[aout_spec]showfreqs=s=${specW}x${specH}:mode=bar:fscale=log:colors=${specColor},format=rgba,colorkey=0x000000:0.08:0.08,colorchannelmixer=aa=${specOpacity}[specv];${currentVideoLabel}[specv]overlay=${specX}:${specY}:shortest=1[vspec]`;
      audioMap = "[aout_enc]";
      currentVideoLabel = "[vspec]";
    }
    if (forceFreeWatermark) {
      const wmGrid = buildFreeWatermarkGridFilter({
        currentVideoLabel,
        targetW,
        targetH,
        nextInputIdx,
        tempDir: ctx.tempDir,
        runtimeRoot,
        escapeFfmpegFilterPath
      });
      if (wmGrid.inputArgs.length > 0) {
        inputArgs.push(...wmGrid.inputArgs);
        nextInputIdx = wmGrid.nextInputIdx;
      }
      if (wmGrid.tempFiles.length > 0) {
        freeWmTempFiles.push(...wmGrid.tempFiles);
      }
      filterComplex += wmGrid.filterFragment;
      currentVideoLabel = wmGrid.outputLabel;
    }
    filterComplex += `;${videoSpec.videoFinalizeFilter(currentVideoLabel)}`;
    let encoderUsed = videoSpec.encoderUsed;
    let rendererUsed = skiaPlan ? skiaPlan.cudaEnabled ? "skia_wysiwyg_cuda" : "skia_wysiwyg" : "libass";
    const buildFullArgs = (videoCodecArgs, overrideSpec = null) => {
      const useOverride = Boolean(overrideSpec && skiaPlan);
      const vInputArgs = useOverride ? [...overrideSpec.videoInputArgs, ...inputArgs.slice(skiaPlan.videoInputArgs.length)] : inputArgs;
      const vFilter = useOverride ? `${overrideSpec.videoFilterBase}${filterComplex.slice(skiaPlan.videoFilterBase.length)}` : filterComplex;
      const isCudaAttempt = Boolean(skiaPlan && (overrideSpec ? overrideSpec.useCuda : skiaPlan.primarySpec?.useCuda));
      const effCodecArgs = isCudaAttempt ? skiaPlan.stripPixFmtForCuda(videoCodecArgs) : videoCodecArgs;
      return [
        ...vInputArgs,
        "-filter_complex",
        vFilter,
        "-map",
        "[vout]",
        ...audioMap ? ["-map", audioMap, ...videoSpec.audioCodecArgs] : ["-an"],
        ...effCodecArgs,
        ...skiaPlan || Number(req.fps) > 0 ? ["-r", String(outFps)] : [],
        ...videoSpec.containerArgs,
        ...videoSpec.durationArgs,
        outFilePath
      ];
    };
    const runEncodeAttempt = (videoCodecArgs, overrideSpec = null, encLabel = encoderUsed) => skiaPlan ? skiaPlan.renderToFfmpeg({
      ffmpegArgs: buildFullArgs(videoCodecArgs, overrideSpec),
      cwd: safeCwd,
      registerProcess: ctx.registerProcess,
      onProgress: ctx.onProgress,
      jobId: req.jobId,
      graphSpec: overrideSpec || skiaPlan.primarySpec,
      encoderLabel: encLabel,
      isCancelled
    }) : runFfmpegEncode(
      buildFullArgs(videoCodecArgs),
      safeCwd,
      totalDuration,
      ctx.registerProcess,
      ctx.onProgress,
      req.jobId,
      encLabel
    );
    ctx.onProgress(8, `Starting ${skiaPlan ? skiaPlan.cudaEnabled ? "WYSIWYG Skia CUDA" : "WYSIWYG Skia" : "FFmpeg"} render (${encoderUsed} · ${videoSpec.formatMode})...`);
    const attempts = [
      {
        codecArgs: videoSpec.preferredArgs,
        spec: skiaPlan?.primarySpec || null,
        encName: videoSpec.encoderUsed,
        rendName: rendererUsed,
        msg: null
      }
    ];
    if (skiaPlan?.cudaEnabled) {
      if (videoSpec.safeHwArgs) {
        attempts.push({
          codecArgs: videoSpec.safeHwArgs,
          spec: skiaPlan.primarySpec,
          encName: videoSpec.encoderUsed,
          rendName: "skia_wysiwyg_cuda",
          msg: `Retrying compatible hardware profile (${videoSpec.encoderUsed} · CUDA)...`
        });
      }
      attempts.push({
        codecArgs: videoSpec.preferredArgs,
        spec: skiaPlan.cpuFallbackSpec,
        encName: videoSpec.encoderUsed,
        rendName: "skia_wysiwyg",
        msg: `CUDA overlay fallback -> ${videoSpec.encoderUsed} CPU overlay...`
      });
      if (videoSpec.safeHwArgs) {
        attempts.push({
          codecArgs: videoSpec.safeHwArgs,
          spec: skiaPlan.cpuFallbackSpec,
          encName: videoSpec.encoderUsed,
          rendName: "skia_wysiwyg",
          msg: `Compatible hardware profile fallback (${videoSpec.encoderUsed})...`
        });
      }
      if (videoSpec.fallbackArgs) {
        const fbName = videoSpec.fallbackEncoder || "libx264";
        attempts.push({
          codecArgs: videoSpec.fallbackArgs,
          spec: skiaPlan.cpuFallbackSpec,
          encName: fbName,
          rendName: "skia_wysiwyg",
          msg: `Hardware encoder failed, falling back to CPU ${fbName}...`
        });
      }
    } else {
      if (skiaPlan?.hwDecodeEnabled && skiaPlan.cpuFallbackSpec) {
        attempts.push({
          codecArgs: videoSpec.preferredArgs,
          spec: skiaPlan.cpuFallbackSpec,
          encName: videoSpec.encoderUsed,
          rendName: rendererUsed,
          msg: `Hardware decode fallback -> software decode (${videoSpec.encoderUsed})...`
        });
      }
      if (videoSpec.safeHwArgs) {
        attempts.push({
          codecArgs: videoSpec.safeHwArgs,
          spec: skiaPlan?.cpuFallbackSpec || null,
          encName: videoSpec.encoderUsed,
          rendName: rendererUsed,
          msg: `Retrying compatible hardware profile (${videoSpec.encoderUsed})...`
        });
      }
      if (videoSpec.fallbackArgs) {
        const fbName = videoSpec.fallbackEncoder || "libx264";
        attempts.push({
          codecArgs: videoSpec.fallbackArgs,
          spec: skiaPlan?.cpuFallbackSpec || null,
          encName: fbName,
          rendName: rendererUsed,
          msg: `Hardware encoder failed, falling back to CPU ${fbName}...`
        });
      }
    }
    let lastEncodeErr = null;
    for (let i = 0; i < attempts.length; i++) {
      throwIfCancelled();
      const att = attempts[i];
      if (att.msg) ctx.onProgress(10, att.msg);
      encoderUsed = att.encName;
      rendererUsed = att.rendName;
      try {
        await runEncodeAttempt(att.codecArgs, att.spec, att.encName);
        lastEncodeErr = null;
        break;
      } catch (err) {
        if (isCancelled() || err?.code === "EXPORT_CANCELLED") {
          try {
            if (outFilePath && fs14.existsSync(outFilePath)) fs14.unlinkSync(outFilePath);
          } catch {
          }
          throwIfCancelled();
          throw err;
        }
        lastEncodeErr = err;
        if (i + 1 < attempts.length) {
          console.warn(`[Export] Attempt ${i + 1} (${att.encName} / ${att.rendName}) failed: ${err?.message || err}`);
        }
      }
    }
    throwIfCancelled();
    if (lastEncodeErr) throw lastEncodeErr;
    ctx.onProgress(100, "Render complete!");
    return {
      success: true,
      outputPath: outFilePath,
      fileName,
      encoderUsed,
      formatMode: videoSpec.formatMode,
      rendererUsed
    };
  } finally {
    try {
      if (assPath && fs14.existsSync(assPath)) fs14.unlinkSync(assPath);
    } catch {
    }
    if (stagedFontsDir) {
      try {
        fs14.rmSync(stagedFontsDir, { recursive: true, force: true });
      } catch {
      }
    }
    for (const fp of freeWmTempFiles) {
      try {
        if (fp && fs14.existsSync(fp)) fs14.unlinkSync(fp);
      } catch {
      }
    }
  }
}

export {
  renderKaraokeVideo
};
