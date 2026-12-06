/**
 * KaraStudio AI — Persistent Two-Phase Editable Batch Auto-Pilot Orchestrator
 *
 * Lives outside React views so background AI preparation & WYSIWYG GPU export
 * continue seamlessly while the user opens, previews, and edits individual songs
 * inside Studio (Timeline, Region-AI v2, Style, Pitch, Background, etc.).
 */

import { exportKaraokeCanvasStream } from "./webcodecsExport.js";

export const DEFAULT_BATCH_CONFIG = {
  runMode: "prep-then-review", // "prep-then-review" (Mode A) | "full-autopilot-editable" (Mode B)
  autoSeparateBeat: true,
  autoGenerateLyrics: true,
  useCanvasExport: true,
  useDefaultTemplate: true,
  pitchShift: 0,
  vocalGuideMode: "pure-beat", // "pure-beat" | "soft-guide" | "full-guide"
  backgroundMode: "keep-original", // "keep-original" | "pool-sequential" | "pool-random"
  replacementFolderPath: "",
  replacementPoolFiles: [],
  outputSuffix: "_Karaoke",
  cleanFileName: true,
  concurrencyMode: "auto",
  maxConcurrentJobs: 2,
  randomPresetMode: false
};

const ACTIVE_PREP_STATUSES = new Set(["probing", "separating", "aligning"]);
const ACTIVE_ALL_STATUSES = new Set(["probing", "separating", "aligning", "export_queued", "rendering"]);

function deepClone(val) {
  return JSON.parse(JSON.stringify(val));
}

function formatMmSs(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function normalizeBatchOverrides(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  return {
    songTitle: typeof o.songTitle === "string" ? o.songTitle : "",
    lyricFilePath: typeof o.lyricFilePath === "string" && o.lyricFilePath.trim() ? o.lyricFilePath.trim() : null,
    customLyricsText: typeof o.customLyricsText === "string" ? o.customLyricsText : "",
    lyricMode:
      o.lyricMode === "auto" || o.lyricMode === "custom" || o.lyricMode === "custom-paste" || o.lyricMode === "imported"
        ? o.lyricMode
        : "inherit",
    backgroundVideoPath: typeof o.backgroundVideoPath === "string" && o.backgroundVideoPath.trim() ? o.backgroundVideoPath.trim() : null,
    presetId: typeof o.presetId === "string" && o.presetId.trim() ? o.presetId.trim() : null,
    pitchShift: typeof o.pitchShift === "number" && Number.isFinite(o.pitchShift) ? o.pitchShift : null,
    vocalGuideMode:
      o.vocalGuideMode === "pure-beat" || o.vocalGuideMode === "soft-guide" || o.vocalGuideMode === "full-guide"
        ? o.vocalGuideMode
        : null,
    syncOffsetMs: typeof o.syncOffsetMs === "number" && Number.isFinite(o.syncOffsetMs) ? o.syncOffsetMs : null,
    outputSuffix: typeof o.outputSuffix === "string" ? o.outputSuffix : ""
  };
}

export function normalizeBatchJob(raw, fallbackIndex = 0) {
  const id =
    typeof raw?.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : `job_${Date.now()}_${fallbackIndex}_${Math.random().toString(36).slice(2, 7)}`;
  const filePath = String(raw?.filePath || "").trim();
  const fileName = String(raw?.fileName || filePath.split(/[\\/]/).pop() || filePath);
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  const audioExts = new Set(["wav", "mp3", "flac", "m4a", "aac", "ogg", "opus", "wma"]);
  const isAudioOnly = typeof raw?.isAudioOnly === "boolean" ? raw.isAudioOnly : audioExts.has(ext);
  const siblingLyricPath =
    typeof raw?.siblingLyricPath === "string" && raw.siblingLyricPath.trim() ? raw.siblingLyricPath.trim() : null;
  const completedStages = {
    probe: Boolean(raw?.completedStages?.probe),
    separate: Boolean(raw?.completedStages?.separate),
    align: Boolean(raw?.completedStages?.align)
  };
  const overrides = normalizeBatchOverrides(raw?.overrides);
  if (siblingLyricPath && !overrides.lyricFilePath && !overrides.customLyricsText) {
    overrides.lyricFilePath = siblingLyricPath;
  }
  const projectId =
    typeof raw?.projectId === "string" && raw.projectId.trim()
      ? raw.projectId.trim()
      : `batchproj_${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return {
    id,
    projectId,
    filePath,
    fileName,
    isAudioOnly,
    siblingLyricPath,
    status: typeof raw?.status === "string" ? raw.status : "queued",
    progress: Number.isFinite(Number(raw?.progress)) ? Number(raw.progress) : 0,
    stageMessage: typeof raw?.stageMessage === "string" ? raw.stageMessage : "Chờ xử lý",
    error: typeof raw?.error === "string" ? raw.error : null,
    selected: raw?.selected !== false,
    completedStages,
    qualityAudit: raw?.qualityAudit && typeof raw.qualityAudit === "object" ? raw.qualityAudit : null,
    overrides,
    assignedBgPath: typeof raw?.assignedBgPath === "string" ? raw.assignedBgPath : null,
    assignedPresetId: typeof raw?.assignedPresetId === "string" ? raw.assignedPresetId : null,
    outputPath: typeof raw?.outputPath === "string" ? raw.outputPath : null,
    encoderUsed: typeof raw?.encoderUsed === "string" ? raw.encoderUsed : null,
    editedAt: Number.isFinite(Number(raw?.editedAt)) ? Number(raw.editedAt) : null,
    exportedAt: Number.isFinite(Number(raw?.exportedAt)) ? Number(raw.exportedAt) : null,
    tempCleaned: Boolean(raw?.tempCleaned),
    duration: Number.isFinite(Number(raw?.duration)) ? Number(raw.duration) : 0
  };
}

/**
 * Pure heuristic quality audit over aligned karaoke lines + vocal waveform.
 * Flags mistimed/abnormal lines & uncovered vocal singing segments so users
 * can jump directly to suspect spots in Studio.
 */
export function computeBatchQualityAudit(lines, durationSec = 0, vocalsWaveform = []) {
  const safeLines = Array.isArray(lines) ? lines : [];
  if (safeLines.length === 0) {
    return {
      score: 0,
      level: "danger",
      lineCount: 0,
      timedCount: 0,
      suspiciousIndices: [],
      suspiciousCount: 0,
      uncoveredTimesSec: [],
      missingLyrics: true,
      warnings: ["Chưa có câu phụ đề nào"]
    };
  }

  const suspiciousSet = new Set();
  const warnings = [];
  let untimedCount = 0;
  let abnormalDurCount = 0;
  let overlapCount = 0;
  let badWordSpanCount = 0;
  let lowConfCount = 0;

  const timedEntries = [];
  for (let i = 0; i < safeLines.length; i++) {
    const line = safeLines[i];
    const st = Number(line?.startTime);
    const et = Number(line?.endTime);
    const hasTiming = line?.hasTiming !== false && Number.isFinite(st) && Number.isFinite(et) && et > st;
    if (!hasTiming) {
      untimedCount++;
      suspiciousSet.add(i);
      continue;
    }
    timedEntries.push({ idx: i, st, et });
    const dur = et - st;
    if (dur < 0.35 || dur > 12.0) {
      abnormalDurCount++;
      suspiciousSet.add(i);
    }
    const syls = Array.isArray(line.syllables) ? line.syllables : [];
    if (syls.length >= 4 && syls.length / Math.max(0.2, dur) > 7.8) {
      abnormalDurCount++;
      suspiciousSet.add(i);
    }
    let hasBadWord = false;
    for (let w = 0; w < syls.length; w++) {
      const wst = Number(syls[w]?.startTime);
      const wet = Number(syls[w]?.endTime);
      if (!Number.isFinite(wst) || !Number.isFinite(wet) || wet <= wst || wet - wst > 4.8) {
        hasBadWord = true;
        break;
      }
    }
    if (hasBadWord) {
      badWordSpanCount++;
      suspiciousSet.add(i);
    }
    if (
      line.lowConfidence === true ||
      (typeof line.confidence === "number" && Number.isFinite(line.confidence) && line.confidence < 0.55)
    ) {
      lowConfCount++;
      suspiciousSet.add(i);
    }
  }

  for (let k = 1; k < timedEntries.length; k++) {
    if (timedEntries[k].st < timedEntries[k - 1].et - 0.18) {
      overlapCount++;
      suspiciousSet.add(timedEntries[k].idx);
    }
  }

  // Check vocal waveform energy segments that have zero subtitle coverage
  const uncoveredTimesSec = [];
  const dur = Number(durationSec) || (timedEntries.length > 0 ? timedEntries[timedEntries.length - 1].et : 0);
  if (Array.isArray(vocalsWaveform) && vocalsWaveform.length >= 60 && dur > 12) {
    const n = vocalsWaveform.length;
    const sorted = [...vocalsWaveform].map((v) => Math.max(0, Number(v) || 0)).sort((a, b) => a - b);
    const p50 = sorted[Math.floor(n * 0.5)] || 0.05;
    const p85 = sorted[Math.floor(n * 0.85)] || 0.25;
    const activeThresh = Math.max(0.16, Math.min(0.45, Math.max(p50 * 2.1, p85 * 0.45)));
    const secPerBin = dur / n;
    let runStartBin = -1;
    for (let b = 0; b <= n; b++) {
      const val = b < n ? Number(vocalsWaveform[b]) || 0 : 0;
      const tBin = (b + 0.5) * secPerBin;
      const covered =
        b < n &&
        timedEntries.some((te) => tBin >= te.st - 0.65 && tBin <= te.et + 0.65);
      const activeUncovered = b < n && val >= activeThresh && !covered;
      if (activeUncovered) {
        if (runStartBin < 0) runStartBin = b;
      } else if (runStartBin >= 0) {
        const spanSec = (b - runStartBin) * secPerBin;
        if (spanSec >= 3.0) {
          uncoveredTimesSec.push(Number((runStartBin * secPerBin).toFixed(2)));
        }
        runStartBin = -1;
      }
    }
  }

  if (timedEntries.length === 0) {
    return {
      score: 15,
      level: "danger",
      lineCount: safeLines.length,
      timedCount: 0,
      suspiciousIndices: Array.from(suspiciousSet).sort((a, b) => a - b),
      suspiciousCount: suspiciousSet.size,
      uncoveredTimesSec,
      missingLyrics: false,
      warnings: ["Lời chưa có mốc thời gian"]
    };
  }

  if (untimedCount > 0) warnings.push(`${untimedCount} câu chưa gắn nhịp`);
  if (abnormalDurCount > 0) warnings.push(`${abnormalDurCount} câu dài/ngắn bất thường`);
  if (overlapCount > 0) warnings.push(`${overlapCount} câu chồng nhịp`);
  if (badWordSpanCount > 0) warnings.push(`${badWordSpanCount} câu kéo từ bất thường`);
  if (lowConfCount > 0) warnings.push(`${lowConfCount} câu AI kém tự tin`);
  if (uncoveredTimesSec.length > 0) {
    const sample = uncoveredTimesSec.slice(0, 2).map(formatMmSs).join(", ");
    warnings.push(`${uncoveredTimesSec.length} đoạn vocal chưa có sub (${sample})`);
  }

  const suspRatio = suspiciousSet.size / Math.max(1, safeLines.length);
  let score = 100;
  score -= Math.round(suspRatio * 55);
  score -= Math.min(28, uncoveredTimesSec.length * 8);
  score -= Math.min(20, untimedCount * 4);
  if (safeLines.length < 4 && dur > 60) {
    score -= 25;
    warnings.push("Số câu quá ít so với độ dài bài hát");
  }
  score = Math.max(5, Math.min(100, score));

  const level = score >= 88 && uncoveredTimesSec.length === 0 ? "good" : score >= 65 ? "warn" : "danger";
  return {
    score,
    level,
    lineCount: safeLines.length,
    timedCount: timedEntries.length,
    suspiciousIndices: Array.from(suspiciousSet).sort((a, b) => a - b),
    suspiciousCount: suspiciousSet.size,
    uncoveredTimesSec,
    missingLyrics: false,
    warnings
  };
}

export function buildBatchContentSignature(proj) {
  if (!proj) return "";
  try {
    return JSON.stringify([
      proj.currentVideo?.filePath || "",
      proj.backgroundVideo?.filePath || "",
      Boolean(proj.useBackgroundVideo),
      Number(proj.backgroundVideoOffset) || 0,
      proj.instrumentalPath || "",
      proj.vocalsPath || "",
      proj.externalBeatTrack?.filePath || "",
      Boolean(proj.externalBeatTrack?.enabled),
      Number(proj.externalBeatTrack?.offsetSec) || 0,
      proj.activeAudioTrack || "original",
      Boolean(proj.mainAudioMuted),
      Array.isArray(proj.audioTracks)
        ? proj.audioTracks.map((t) => `${t.filePath || ""}:${Number(t.offsetSec) || 0}:${Number(t.volumeDb) || 0}:${t.muted ? 1 : 0}`)
        : [],
      Number(proj.beatVolumeDb) || 0,
      Number(proj.vocalVolumeDb) || 0,
      Boolean(proj.isBeatMuted),
      Boolean(proj.isVocalMuted),
      Number(proj.pitchShift) || 0,
      Number(proj.syncOffsetMs) || 0,
      proj.selectedPreset || "",
      proj.subtitleStyle || {},
      proj.lyricsLines || []
    ]);
  } catch {
    return String(Date.now());
  }
}

/**
 * Shared WYSIWYG Canvas 2D + WebCodecs GPU + FFmpeg ASS fallback video exporter
 * used identically by both Studio Single Export and Batch Auto-Pilot Export.
 */
export async function exportProjectVideo({
  project,
  exportConfig = {},
  exportDir = "",
  apiBase,
  jobId,
  signal,
  onProgress,
  outputSuffixOverride,
  cleanFileNameOverride,
  useCanvasOverride,
  cleanSongTitle
}) {
  if (!project || !project.currentVideo) {
    throw new Error("Dự án chưa có file video/nhạc nguồn.");
  }
  const timedLinesForExport = (Array.isArray(project.lyricsLines) ? project.lyricsLines : []).filter(
    (l) => l && l.hasTiming !== false
  );
  if (timedLinesForExport.length === 0) {
    throw new Error("Chưa có câu phụ đề nào được gắn nhịp thời gian để xuất video.");
  }

  const cfg = exportConfig || {};
  const formatMode = cfg.formatMode || "mp4_h264";
  const resolvedExportFps = cfg.fps === void 0 || cfg.fps === null || cfg.fps === "" ? 60 : Number(cfg.fps);
  const effectiveExportFps = Number.isFinite(resolvedExportFps) ? resolvedExportFps : 60;
  const outputSuffix =
    typeof outputSuffixOverride === "string" && outputSuffixOverride.trim()
      ? outputSuffixOverride
      : cfg.outputSuffix || "_Karaoke";
  const customNameMap = cfg.outputNamesByProject && typeof cfg.outputNamesByProject === "object" ? cfg.outputNamesByProject : null;
  const rawCustomOutName = customNameMap && Object.prototype.hasOwnProperty.call(customNameMap, project.id)
    ? String(customNameMap[project.id] || "").trim()
    : "";
  const defaultCleanBaseName =
    typeof cleanSongTitle === "function" && project.currentVideo?.fileName
      ? cleanSongTitle(project.currentVideo.fileName)
      : project.name || "";
  const effectiveOutputFileName =
    typeof outputSuffixOverride === "string" && outputSuffixOverride.trim()
      ? ""
      : (rawCustomOutName || defaultCleanBaseName);
  const bitratePreset = cfg.bitratePreset || "recommended";
  const cleanFileName =
    typeof cleanFileNameOverride === "boolean" ? cleanFileNameOverride : cfg.cleanFileName !== false;
  const songTitle =
    project.subtitleStyle?.introCardTitle ||
    (typeof cleanSongTitle === "function" ? cleanSongTitle(project.currentVideo.fileName) : project.name);

  const shouldUseCanvas =
    useCanvasOverride !== void 0
      ? Boolean(useCanvasOverride)
      : Boolean(cfg.useCanvasEngine !== false && cfg.forceBrowserWebCodecs !== false);

  const basicScreen = project.subtitleStyle?.karamax?.basic || {};
  const rawScreenW = Number(basicScreen.screenWidth) || 0;
  const rawScreenH = Number(basicScreen.screenHeight) || 0;
  const hasCustomScreen = rawScreenW >= 320 && rawScreenH >= 240;
  const customW = hasCustomScreen ? Math.max(320, Math.round(rawScreenW / 2) * 2) : 0;
  const customH = hasCustomScreen ? Math.max(240, Math.round(rawScreenH / 2) * 2) : 0;
  const resolvedActiveAudioTrack = project.activeAudioTrack === "beat" ? "beat" : "original";

  let data = null;
  if (shouldUseCanvas) {
    try {
      const hasBg = Boolean(project.useBackgroundVideo && project.backgroundVideo);
      const isAudioOnly = Boolean(project.currentVideo.isAudioOnly);
      const isVert = hasCustomScreen
        ? customH > customW
        : hasBg
          ? Boolean(project.backgroundVideo.isVertical)
          : Boolean(project.currentVideo.isVertical);
      const resStr = cfg.resolution || "1080p";
      const targetW = hasCustomScreen
        ? customW
        : resStr.includes("4K")
          ? (isVert ? 2160 : 3840)
          : resStr.includes("2K")
            ? (isVert ? 1440 : 2560)
            : resStr.includes("720")
              ? (isVert ? 720 : 1280)
              : isVert
                ? 1080
                : 1920;
      const targetH = hasCustomScreen
        ? customH
        : resStr.includes("4K")
          ? (isVert ? 3840 : 2160)
          : resStr.includes("2K")
            ? (isVert ? 2560 : 1440)
            : resStr.includes("720")
              ? (isVert ? 1280 : 720)
              : isVert
                ? 1920
                : 1080;
      const extraVideoExtRe = /\.(mp4|mkv|mov|webm|avi|m4v|ts|flv|wmv|mpg|mpeg)$/i;
      const visibleExtraVideo = Array.isArray(project.audioTracks)
        ? [...project.audioTracks].reverse().find((t2) => t2 && !t2.videoHidden && !t2.isMissing && t2.filePath && (t2.hasVideo === true || extraVideoExtRe.test(String(t2.filePath || t2.name || ""))))
        : null;
      const mainVideoHidden = Boolean(project.mainVideoHidden);
      const visualUrl = hasBg
        ? `${apiBase}${project.backgroundVideo.videoUrl}`
        : visibleExtraVideo
          ? `${apiBase}${visibleExtraVideo.audioUrl || `/api/media/stream?path=${encodeURIComponent(visibleExtraVideo.filePath)}`}`
          : mainVideoHidden || isAudioOnly
            ? null
            : `${apiBase}${project.currentVideo.videoUrl}`;
      const visualSource = hasBg
        ? project.backgroundVideo.filePath
        : visibleExtraVideo
          ? visibleExtraVideo.filePath
          : mainVideoHidden
            ? ""
            : project.currentVideo.filePath;
      const isAlpha = formatMode.startsWith("alpha_");
      const isChroma = formatMode === "chroma_mp4";

      const streamRes = await exportKaraokeCanvasStream({
        apiBase,
        state: {
          lines: timedLinesForExport,
          style: project.subtitleStyle,
          syncOffsetMs: Number(project.syncOffsetMs) || 0,
          isVertical: isVert,
          durationSec: project.duration || project.currentVideo.duration || 180,
          masterWaveform: project.masterWaveform,
          instrumentalWaveform: project.instrumentalWaveform
        },
        videoUrl: visualUrl,
        durationSec: project.duration || project.currentVideo.duration || 180,
        width: targetW,
        height: targetH,
        fps: effectiveExportFps === 0 ? Math.max(15, Math.min(120, Math.round(project.currentVideo.fps || 30))) : effectiveExportFps,
        codec: formatMode === "mp4_hevc" || formatMode === "mov_hevc" ? "hevc" : "h264",
        alphaMode: isAlpha ? formatMode : false,
        chromaKeyHex: isChroma ? cfg.chromaKeyHex || "#00ff00" : null,
        canFastPath: !isAlpha && !isChroma && Boolean(visualUrl),
        audioOpts: {
          videoPath: project.currentVideo.filePath,
          visualSource,
          useBackgroundVideo: hasBg,
          backgroundVideoPath: project.backgroundVideo?.filePath,
          backgroundVideoOffset: Number(project.backgroundVideoOffset) || 0,
          alphaCodec: isAlpha ? formatMode : void 0,
          formatMode,
          jobId,
          instrumentalPath: project.instrumentalPath,
          vocalsPath: project.vocalsPath,
          externalBeat: project.externalBeatTrack,
          extraAudioTracks: Array.isArray(project.audioTracks) ? project.audioTracks : [],
          activeAudioTrack: resolvedActiveAudioTrack,
          mainAudioMuted: Boolean(project.mainAudioMuted),
          mainVideoHidden: Boolean(project.mainVideoHidden),
          pitchShift: Number(project.pitchShift) || 0,
          beatVolumeDb: Number(project.beatVolumeDb) || 0,
          vocalVolumeDb: Number(project.vocalVolumeDb) || 0,
          isVocalMuted: Boolean(project.isVocalMuted),
          isBeatMuted: Boolean(project.isBeatMuted),
          loudnessPreset: cfg.loudnessPreset || "off",
          loudnessI: cfg.loudnessI,
          loudnessTP: cfg.loudnessTP,
          customExportDir: exportDir || void 0,
          outputFileName: effectiveOutputFileName || void 0,
          bitratePreset,
          outputSuffix,
          cleanFileName,
          songTitle
        },
        signal,
        onProgress
      });
      if (streamRes?.success && streamRes?.outputPath) {
        data = {
          success: true,
          outputPath: streamRes.outputPath,
          fileName: streamRes.fileName || streamRes.outputPath.split(/[\\/]/).pop(),
          encoderUsed: streamRes.encoderUsed || `Canvas2D/${streamRes.tier || "webcodecs"}`
        };
      }
    } catch (canvasErr) {
      if (canvasErr?.name === "AbortError" || signal?.aborted) throw canvasErr;
      const reason = canvasErr instanceof Error ? canvasErr.message : String(canvasErr);
      console.warn("[KaraStudio Batch] Canvas/WebCodecs export failed, falling back to FFmpeg ASS:", reason);
      onProgress?.({ percent: 12, message: `Chuyển dự phòng FFmpeg ASS (${reason.slice(0, 60)})...` });
    }
  }

  if (!data) {
    const res = await fetch(`${apiBase}/api/export/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        videoPath: project.currentVideo.filePath,
        backgroundVideoPath: project.backgroundVideo?.filePath,
        useBackgroundVideo: Boolean(project.useBackgroundVideo && project.backgroundVideo),
        backgroundVideoOffset: Number(project.backgroundVideoOffset) || 0,
        instrumentalPath: project.instrumentalPath,
        vocalsPath: project.vocalsPath,
        externalBeat: project.externalBeatTrack,
        extraAudioTracks: Array.isArray(project.audioTracks) ? project.audioTracks : [],
        activeAudioTrack: resolvedActiveAudioTrack,
        mainAudioMuted: Boolean(project.mainAudioMuted),
        mainVideoHidden: Boolean(project.mainVideoHidden),
        pitchShift: Number(project.pitchShift) || 0,
        beatVolumeDb: Number(project.beatVolumeDb) || 0,
        vocalVolumeDb: Number(project.vocalVolumeDb) || 0,
        isVocalMuted: Boolean(project.isVocalMuted),
        isBeatMuted: Boolean(project.isBeatMuted),
        resolution: cfg.resolution || "1080p",
        customWidth: hasCustomScreen ? customW : void 0,
        customHeight: hasCustomScreen ? customH : void 0,
        isVertical: hasCustomScreen
          ? customH > customW
          : Boolean(project.useBackgroundVideo && project.backgroundVideo ? project.backgroundVideo.isVertical : project.currentVideo.isVertical),
        durationSec: Number(project.duration || project.currentVideo.duration) || void 0,
        videoWidth: Number(project.useBackgroundVideo && project.backgroundVideo ? project.backgroundVideo.width : project.currentVideo.width) || void 0,
        videoHeight: Number(project.useBackgroundVideo && project.backgroundVideo ? project.backgroundVideo.height : project.currentVideo.height) || void 0,
        videoFps: Number(project.useBackgroundVideo && project.backgroundVideo ? project.backgroundVideo.fps : project.currentVideo.fps) || void 0,
        fps: effectiveExportFps,
        formatMode,
        bitratePreset,
        chromaKeyHex: cfg.chromaKeyHex || "#00ff00",
        loudnessPreset: cfg.loudnessPreset || "off",
        loudnessI: cfg.loudnessI,
        loudnessTP: cfg.loudnessTP,
        subtitleStyle: project.subtitleStyle,
        lyricsLines: timedLinesForExport,
        syncOffsetMs: Number(project.syncOffsetMs) || 0,
        customExportDir: exportDir || void 0,
        outputFileName: effectiveOutputFileName || void 0,
        outputSuffix,
        cleanFileName,
        songTitle,
        jobId
      })
    });
    data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || "FFmpeg render failed");
    }
  }
  return data;
}

export function createBatchOrchestrator(deps) {
  const {
    useStudioStore,
    API_BASE,
    cleanSongTitle,
    KARAOKE_PRESETS,
    DEFAULT_SUBTITLE_STYLE,
    createBlankProject,
    captureActiveProjectFromState
  } = deps;

  const jobControllers = new Map(); // jobId -> AbortController
  const cancelledJobs = new Set(); // jobId
  const prefetchIds = new Map(); // jobId -> prefetchId
  const lastContentSigByJob = new Map(); // jobId -> sig (to avoid marking done->needs_reexport on preview-only open)
  const preExportStatusByJob = new Map(); // jobId -> status prior to export_queued
  const pendingExportIds = [];
  let prepStopRequested = false;
  let exportStopRequested = false;
  let prepLoopRunning = false;
  let exportLoopRunning = false;
  let persistTimer = null;
  let activeBatchSyncTimer = null;

  function getStore() {
    return useStudioStore.getState();
  }

  function updateJob(jobId, patch) {
    getStore().updateBatchJob(jobId, patch);
    schedulePersistState();
  }

  function schedulePersistState(delayMs = 450) {
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void flushPersistState(false);
    }, delayMs);
  }

  async function flushPersistState(useBeacon = false) {
    const st = getStore();
    if (!st.batchHydrated) return false;
    const payload = {
      version: 2,
      batchQueue: st.batchQueue,
      batchConfig: st.batchConfig,
      savedAt: Date.now()
    };
    const json = JSON.stringify(payload);
    if (useBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      try {
        navigator.sendBeacon(`${API_BASE}/api/batch/state`, new Blob([json], { type: "text/plain" }));
        return true;
      } catch {
        return false;
      }
    }
    try {
      const res = await fetch(`${API_BASE}/api/batch/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: json
      });
      if (res.ok) {
        useStudioStore.setState({ batchLastSavedAt: Date.now() });
        return true;
      }
    } catch {
    }
    return false;
  }

  async function loadBatchProject(projectId) {
    try {
      const res = await fetch(`${API_BASE}/api/batch/project/${encodeURIComponent(projectId)}`);
      if (!res.ok) return null;
      const data = await res.json();
      return data?.ok && data.project ? data.project : null;
    } catch {
      return null;
    }
  }

  async function saveBatchProject(projectId, project, useBeacon = false) {
    const body = JSON.stringify({ project: { ...project, id: projectId, origin: "batch" } });
    if (useBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      try {
        navigator.sendBeacon(
          `${API_BASE}/api/batch/project/${encodeURIComponent(projectId)}`,
          new Blob([body], { type: "text/plain" })
        );
        return true;
      } catch {
        return false;
      }
    }
    try {
      const res = await fetch(`${API_BASE}/api/batch/project/${encodeURIComponent(projectId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function deleteBatchProject(projectId) {
    try {
      await fetch(`${API_BASE}/api/batch/project/${encodeURIComponent(projectId)}`, { method: "DELETE" });
    } catch {
    }
  }

  async function hydrateFromBackend() {
    try {
      const res = await fetch(`${API_BASE}/api/batch/state`);
      if (!res.ok) {
        useStudioStore.setState({ batchHydrated: true });
        return;
      }
      const data = await res.json();
      const saved = data?.ok ? data.state : null;
      if (!saved) {
        useStudioStore.setState({ batchHydrated: true });
        return;
      }
      const restoredQueue = (Array.isArray(saved.batchQueue) ? saved.batchQueue : []).map((raw, idx) => {
        const j = normalizeBatchJob(raw, idx);
        // Recover interrupted active states cleanly after app restart
        if (ACTIVE_PREP_STATUSES.has(j.status)) {
          j.status = j.completedStages.align ? "ready_to_edit" : "queued";
          j.progress = j.completedStages.align ? 100 : 0;
          j.stageMessage = j.completedStages.align
            ? "Đã khôi phục — sẵn sàng chỉnh sửa"
            : "Đã khôi phục hàng đợi (sẵn sàng chạy tiếp)";
        } else if (j.status === "export_queued" || j.status === "rendering") {
          j.status = j.completedStages.align ? "approved" : "queued";
          j.progress = j.completedStages.align ? 100 : 0;
          j.stageMessage = "Đã khôi phục — sẵn sàng xuất video";
        }
        return j;
      });
      const prevCfg = getStore().batchConfig;
      const mergedCfg = {
        ...DEFAULT_BATCH_CONFIG,
        ...prevCfg,
        ...(saved.batchConfig && typeof saved.batchConfig === "object" ? saved.batchConfig : {})
      };
      useStudioStore.setState({
        batchQueue: restoredQueue,
        batchConfig: mergedCfg,
        batchHydrated: true,
        batchLastSavedAt: saved.savedAt || Date.now()
      });
    } catch {
      useStudioStore.setState({ batchHydrated: true });
    }
  }

  async function addFilesFromPaths(filePaths) {
    if (!Array.isArray(filePaths) || filePaths.length === 0) return [];
    let inspected = filePaths.map((fp) => ({
      filePath: fp,
      fileName: fp.split(/[\\/]/).pop() || fp
    }));
    try {
      const res = await fetch(`${API_BASE}/api/batch/inspect-files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePaths })
      });
      if (res.ok) {
        const d = await res.json();
        if (d?.ok && Array.isArray(d.files)) inspected = d.files;
      }
    } catch {
    }
    getStore().addBatchFiles(inspected);
    schedulePersistState(150);
    return inspected;
  }

  function addScannedFiles(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return;
    getStore().addBatchFiles(entries);
    schedulePersistState(150);
  }

  function resolveJobStyle(job, index, st, importedStyle) {
    const cfg = st.batchConfig;
    const baseStyle =
      cfg.useDefaultTemplate && st.defaultTemplate?.settings?.subtitleStyle
        ? { ...DEFAULT_SUBTITLE_STYLE, ...deepClone(st.defaultTemplate.settings.subtitleStyle) }
        : { ...DEFAULT_SUBTITLE_STYLE, ...deepClone(st.subtitleStyle) };

    const overridePresetId = job.overrides?.presetId || null;
    const preset = overridePresetId
      ? KARAOKE_PRESETS.find((p) => p.id === overridePresetId) || null
      : cfg.randomPresetMode
        ? KARAOKE_PRESETS[index % KARAOKE_PRESETS.length]
        : null;

    const songTitle = (job.overrides?.songTitle || "").trim() || cleanSongTitle(job.fileName);
    let merged = preset
      ? {
          ...baseStyle,
          font: preset.font,
          activeColor: preset.activeColor,
          activeColorFemale: preset.activeColorFemale,
          activeColorDuet: preset.activeColorDuet,
          normalColor: preset.normalColor,
          strokeColor: preset.strokeColor,
          activeStrokeColor: preset.activeStrokeColor ?? "",
          strokeWidth: preset.strokeWidth,
          shadowGlow: preset.shadowGlow,
          shadowColor: preset.shadowColor,
          wipeStyle: preset.wipeStyle,
          layout: preset.layout,
          isBold: preset.isBold ?? true,
          isItalic: preset.isItalic ?? false,
          introCardTitle: songTitle
        }
      : { ...baseStyle, introCardTitle: songTitle };

    if (importedStyle && typeof importedStyle === "object") {
      merged = { ...merged, ...importedStyle, introCardTitle: songTitle };
    }
    return {
      style: merged,
      presetId: preset?.id || (cfg.useDefaultTemplate ? st.defaultTemplate?.settings?.selectedPreset : null) || st.selectedPreset,
      songTitle
    };
  }

  async function resolveBackgroundMeta(bgPath, signal) {
    if (!bgPath) return null;
    try {
      const res = await fetch(`${API_BASE}/api/media/quick-meta?path=${encodeURIComponent(bgPath)}`, { signal });
      if (!res.ok) return null;
      const meta = await res.json();
      return {
        filePath: bgPath,
        fileName: bgPath.split(/[\\/]/).pop() || bgPath,
        videoUrl: `/api/media/stream?path=${encodeURIComponent(bgPath)}`,
        duration: Number(meta?.duration) || 0,
        width: Number(meta?.width) || 1920,
        height: Number(meta?.height) || 1080,
        fps: Number(meta?.fps) || 30,
        isVertical: Boolean(meta?.isVertical) || Number(meta?.height) > Number(meta?.width)
      };
    } catch {
      return null;
    }
  }

  async function processPrepJob(jobId, index, opts = {}) {
    if ((!opts.ignorePrepStop && prepStopRequested) || cancelledJobs.has(jobId)) return;
    const st0 = getStore();
    const job = st0.batchQueue.find((j) => j.id === jobId);
    if (!job) return;

    const controller = new AbortController();
    jobControllers.set(jobId, controller);
    cancelledJobs.delete(jobId);

    let completed = { ...job.completedStages };

    try {
      const cfg = st0.batchConfig;
      const forceProbe = Boolean(opts.forceProbe);
      const forceSeparate = Boolean(opts.forceSeparate);
      const forceAlign = Boolean(opts.forceAlign);

      // Load any cached project for stage reuse
      let proj = await loadBatchProject(job.projectId);
      const songTitleBase = (job.overrides?.songTitle || "").trim() || cleanSongTitle(job.fileName);
      if (!proj) {
        proj = createBlankProject(songTitleBase, st0.selectedPreset, st0.subtitleStyle, cfg.useDefaultTemplate ? st0.defaultTemplate : null);
        proj.id = job.projectId;
        proj.origin = "batch";
        proj.batchJobId = job.id;
      }

      completed = { ...job.completedStages };

      // ── STAGE 1: PROBE ──────────────────────────────────────────────
      if (forceProbe || !completed.probe || !proj.currentVideo?.audioSourcePath) {
        updateJob(jobId, {
          status: "probing",
          progress: 8,
          error: null,
          stageMessage: "Đang đọc thông số media & tạo waveform..."
        });
        const probeRes = await fetch(`${API_BASE}/api/media/probe`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ videoPath: job.filePath })
        });
        const probeData = await probeRes.json();
        if (!probeRes.ok || !probeData.success) {
          throw new Error(probeData.error || "Probe media thất bại");
        }
        proj.currentVideo = {
          filePath: job.filePath,
          fileName: job.fileName,
          videoUrl: probeData.videoUrl,
          thumbnailUrl: probeData.thumbnailUrl || null,
          audioSourcePath: probeData.audioSourcePath || null,
          duration: Number(probeData.duration) || 0,
          width: Number(probeData.width) || 1920,
          height: Number(probeData.height) || 1080,
          fps: Number(probeData.fps) || 30,
          isVertical: Boolean(probeData.isVertical),
          hasAudio: probeData.hasAudio !== false,
          isAudioOnly: Boolean(job.isAudioOnly)
        };
        proj.duration = Number(probeData.duration) || 0;
        proj.masterWaveform = Array.isArray(probeData.waveform) ? probeData.waveform : [];
        completed.probe = true;
        await saveBatchProject(job.projectId, proj);
        updateJob(jobId, { completedStages: { ...completed }, duration: proj.duration });
      }

      if ((!opts.ignorePrepStop && prepStopRequested) || cancelledJobs.has(jobId)) throw Object.assign(new Error("Đã hủy"), { name: "AbortError" });

      // Resolve background video assignment
      let assignedBgPath = job.overrides?.backgroundVideoPath || proj.backgroundVideo?.filePath || null;
      const pool = Array.isArray(cfg.replacementPoolFiles) ? cfg.replacementPoolFiles : [];
      if (!assignedBgPath && pool.length > 0) {
        if (cfg.backgroundMode === "pool-sequential") {
          assignedBgPath = pool[index % pool.length]?.filePath || null;
        } else if (cfg.backgroundMode === "pool-random") {
          assignedBgPath = pool[Math.floor(Math.random() * pool.length)]?.filePath || null;
        } else if (job.isAudioOnly) {
          // Audio-only songs automatically borrow a background from pool if available
          assignedBgPath = pool[index % pool.length]?.filePath || null;
        }
      }
      if (assignedBgPath && proj.backgroundVideo?.filePath !== assignedBgPath) {
        const bgMeta = await resolveBackgroundMeta(assignedBgPath, controller.signal);
        if (bgMeta) {
          proj.backgroundVideo = bgMeta;
          proj.useBackgroundVideo = true;
        }
      }

      // Resolve lyrics source (user custom text OR sibling/override file OR auto)
      let effectiveLyricSource = "auto";
      let effectiveCustomLyricsText = "";
      let importedTimedLines = null;
      let importedStyle = null;
      const wantsRawCustom = job.overrides?.lyricMode === "custom" || job.overrides?.lyricMode === "custom-paste";

      if (job.overrides?.customLyricsText?.trim()) {
        effectiveLyricSource = "custom-paste";
        effectiveCustomLyricsText = job.overrides.customLyricsText.trim();
      } else if (job.overrides?.lyricFilePath || job.siblingLyricPath) {
        const lyrPath = job.overrides?.lyricFilePath || job.siblingLyricPath;
        try {
          const lrRes = await fetch(`${API_BASE}/api/batch/read-lyric-file`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({ filePath: lyrPath })
          });
          if (lrRes.ok) {
            const lrData = await lrRes.json();
            if (lrData?.ok) {
              if (lrData.hasTiming && Array.isArray(lrData.lines) && lrData.lines.length > 0 && !wantsRawCustom) {
                importedTimedLines = lrData.lines;
                if (lrData.style) importedStyle = lrData.style;
                effectiveCustomLyricsText = lrData.rawText || "";
                effectiveLyricSource = "custom-paste";
              } else if (lrData.rawText && lrData.rawText.trim()) {
                effectiveLyricSource = "custom-paste";
                effectiveCustomLyricsText = lrData.rawText.trim();
              }
            }
          }
        } catch {
        }
      }
      if (job.overrides?.lyricMode === "auto") {
        effectiveLyricSource = "auto";
        effectiveCustomLyricsText = "";
        importedTimedLines = null;
      }

      proj.lyricSource = effectiveLyricSource;
      proj.customLyricsText = effectiveCustomLyricsText;

      // ── STAGE 2: SEPARATE BEAT (RoFormer GPU / MDX + Dry Vocal) ─────
      const stBatch = getStore();
      let batchPrefetchId = null;
      let prefetchReq = null;
      const needsAlign = cfg.autoGenerateLyrics && (forceAlign || !completed.align || (proj.lyricsLines?.length || 0) === 0);

      if (cfg.autoSeparateBeat && (forceSeparate || !completed.separate || !proj.instrumentalPath || !proj.vocalsPath)) {
        if (needsAlign && !importedTimedLines && stBatch.parallelPipelineEnabled && proj.currentVideo?.audioSourcePath) {
          prefetchReq = fetch(`${API_BASE}/api/ai/prefetch-start`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              audioPath: proj.currentVideo.audioSourcePath,
              fileName: job.fileName,
              videoTitle: songTitleBase,
              lyricSource: effectiveLyricSource,
              customLyricsText: effectiveCustomLyricsText,
              useGeminiAudio: stBatch.useGeminiAudio,
              geminiMode: stBatch.geminiMode,
              geminiApiKey: stBatch.geminiApiKey,
              geminiModel: stBatch.geminiModel,
              useElevenLabsScribe: stBatch.useElevenLabsScribe,
              elevenLabsApiKey: stBatch.elevenLabsApiKey,
              elevenLabsModel: stBatch.elevenLabsModel,
              jobId
            })
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d?.success && d.prefetchId) {
                prefetchIds.set(jobId, d.prefetchId);
                return d.prefetchId;
              }
              return null;
            })
            .catch(() => null);
        }

        updateJob(jobId, {
          status: "separating",
          progress: 18,
          stageMessage: prefetchReq
            ? "Song song: Tách Beat GPU + Tải kho lời / Cloud..."
            : "Đang tách Beat (RoFormer GPU / MDX)..."
        });

        const sepRes = await fetch(`${API_BASE}/api/ai/separate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            audioPath: proj.currentVideo.audioSourcePath,
            videoPath: job.filePath,
            enableDryVocal: stBatch.enableDryVocal,
            vocalEngine: stBatch.vocalEngine,
            stemFormat: stBatch.stemFormat,
            jobId,
            chainLyrics: Boolean(needsAlign && !importedTimedLines),
            isBatch: true
          })
        });
        const sepData = await sepRes.json();
        if (prefetchReq) batchPrefetchId = await prefetchReq;
        if (!sepRes.ok || !sepData.success) {
          if (batchPrefetchId) {
            fetch(`${API_BASE}/api/ai/prefetch-cancel`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ prefetchId: batchPrefetchId })
            }).catch(() => {});
            prefetchIds.delete(jobId);
          }
          throw new Error(sepData.error || "Tách Beat thất bại");
        }
        proj.instrumentalUrl = sepData.instrumentalUrl || null;
        proj.vocalsUrl = sepData.vocalsUrl || null;
        proj.instrumentalPath = sepData.instrumentalPath || null;
        proj.vocalsPath = sepData.vocalsPath || null;
        proj.instrumentalWaveform = Array.isArray(sepData.instrumentalWaveform) ? sepData.instrumentalWaveform : [];
        proj.vocalsWaveform = Array.isArray(sepData.vocalsWaveform) ? sepData.vocalsWaveform : [];
        proj.activeAudioTrack = proj.instrumentalUrl ? "beat" : "original";
        completed.separate = true;
        await saveBatchProject(job.projectId, proj);
        updateJob(jobId, { completedStages: { ...completed } });
      }

      if ((!opts.ignorePrepStop && prepStopRequested) || cancelledJobs.has(jobId)) throw Object.assign(new Error("Đã hủy"), { name: "AbortError" });

      // ── STAGE 3: LYRICS ALIGN / IMPORT ──────────────────────────────
      if (needsAlign) {
        if (importedTimedLines && importedTimedLines.length > 0) {
          updateJob(jobId, {
            status: "aligning",
            progress: 70,
            stageMessage: `Đang nạp ${importedTimedLines.length} câu từ file phụ đề kèm theo...`
          });
          proj.lyricsLines = importedTimedLines;
          completed.align = true;
        } else {
          const targetVocals = proj.vocalsPath || proj.currentVideo?.audioSourcePath;
          if (targetVocals) {
            updateJob(jobId, {
              status: "aligning",
              progress: 55,
              stageMessage:
                effectiveLyricSource === "custom-paste" || effectiveLyricSource === "custom"
                  ? "Đang ép nhịp CTC ±20ms theo lời chuẩn của bài..."
                  : batchPrefetchId
                    ? "Đang chốt phụ đề từ luồng song song + CTC ±20ms..."
                    : "Đang tạo & căn chỉnh phụ đề AI (CTC ±20ms)..."
            });
            const stCur = getStore();
            const lyrRes = await fetch(`${API_BASE}/api/ai/lyrics-align`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({
                vocalsPath: targetVocals,
                instrumentalPath: proj.instrumentalPath || void 0,
                audioPath: proj.currentVideo?.audioSourcePath || void 0,
                beatAudioPath: proj.instrumentalPath || proj.currentVideo?.audioSourcePath || void 0,
                fileName: job.fileName,
                videoTitle: songTitleBase,
                whisperModel: stCur.whisperModel,
                lyricSource: effectiveLyricSource,
                customLyricsText: effectiveCustomLyricsText,
                enableForcedAlign: stCur.enableForcedAlign,
                ctcEngine: stCur.ctcEngine,
                vocalEngine: stCur.vocalEngine,
                ktvLeadMs: stCur.ktvLeadMs,
                enableDryVocal: stCur.enableDryVocal,
                enableCtcPhraseSpotter: stCur.enableCtcPhraseSpotter,
                useGeminiAudio: stCur.useGeminiAudio,
                geminiMode: stCur.geminiMode,
                geminiApiKey: stCur.geminiApiKey,
                geminiModel: stCur.geminiModel,
                useElevenLabsScribe: stCur.useElevenLabsScribe,
                elevenLabsApiKey: stCur.elevenLabsApiKey,
                elevenLabsModel: stCur.elevenLabsModel,
                cloudFastSkipCtc: stCur.cloudFastSkipCtc,
                smartFuseCustomLyrics: stCur.smartFuseCustomLyrics,
                prefetchId: batchPrefetchId || void 0,
                jobId,
                isBatch: true
              })
            });
            prefetchIds.delete(jobId);
            const lyrData = await lyrRes.json();
            if (!lyrRes.ok || !lyrData.success) {
              throw new Error(lyrData.error || "Tạo phụ đề AI thất bại");
            }
            proj.lyricsLines = Array.isArray(lyrData.lines) ? lyrData.lines : [];
            proj.mashupSegments = Array.isArray(lyrData.mashupSegments) ? lyrData.mashupSegments : [];
            completed.align = true;
          }
        }
      }

      if ((!opts.ignorePrepStop && prepStopRequested) || cancelledJobs.has(jobId)) throw Object.assign(new Error("Đã hủy"), { name: "AbortError" });

      // ── STAGE 4: APPLY STYLE / AUDIO MIX + SAVE .KSPROJ + QUALITY AUDIT ──
      const stFinal = getStore();
      const { style, presetId, songTitle } = resolveJobStyle(job, index, stFinal, importedStyle);
      const vocalGuideMode = job.overrides?.vocalGuideMode || stFinal.batchConfig.vocalGuideMode || "pure-beat";
      proj.name = songTitle;
      proj.subtitleStyle = style;
      proj.selectedPreset = presetId;
      proj.isVocalMuted = vocalGuideMode === "pure-beat";
      proj.vocalVolumeDb = vocalGuideMode === "soft-guide" ? -10 : vocalGuideMode === "full-guide" ? 0 : -60;
      proj.beatVolumeDb = 0;
      proj.isBeatMuted = false;
      proj.pitchShift =
        job.overrides?.pitchShift !== null && job.overrides?.pitchShift !== void 0
          ? job.overrides.pitchShift
          : Number(stFinal.batchConfig.pitchShift) || 0;
      proj.syncOffsetMs =
        job.overrides?.syncOffsetMs !== null && job.overrides?.syncOffsetMs !== void 0
          ? job.overrides.syncOffsetMs
          : Number(proj.syncOffsetMs) || 0;
      proj.updatedAt = Date.now();
      proj.origin = "batch";
      proj.batchJobId = job.id;

      await saveBatchProject(job.projectId, proj);
      lastContentSigByJob.set(jobId, buildBatchContentSignature(proj));

      const qualityAudit = computeBatchQualityAudit(proj.lyricsLines, proj.duration, proj.vocalsWaveform);
      const shouldChainExport =
        stFinal.batchConfig.runMode === "full-autopilot-editable" && opts.autoChainExport !== false;

      const summaryBadge =
        qualityAudit.level === "good"
          ? `Chuẩn ${qualityAudit.score}%`
          : qualityAudit.level === "warn"
            ? `Cần soát (${qualityAudit.score}%)`
            : `Kiểm tra (${qualityAudit.score}%)`;

      updateJob(jobId, {
        status: shouldChainExport ? "export_queued" : "ready_to_edit",
        progress: shouldChainExport ? 78 : 100,
        stageMessage: shouldChainExport
          ? `AI xong (${qualityAudit.lineCount} câu · ${summaryBadge}) — chờ xuất video...`
          : `Sẵn sàng chỉnh sửa · ${qualityAudit.lineCount} câu · ${summaryBadge}`,
        error: null,
        completedStages: completed,
        qualityAudit,
        assignedBgPath: proj.backgroundVideo?.filePath || null,
        assignedPresetId: presetId,
        duration: proj.duration,
        tempCleaned: false
      });

      // If this job happens to be open in Studio right now, refresh its live data
      if (getStore().editingBatchJobId === jobId) {
        await openJobInStudio(jobId, { keepStudioMode: true, skipFlush: true });
      }

      if (shouldChainExport) {
        preExportStatusByJob.set(jobId, "ready_to_edit");
        enqueueExportJobs([jobId]);
      }
    } catch (err) {
      const isAborted = err?.name === "AbortError" || cancelledJobs.has(jobId) || (!opts.ignorePrepStop && prepStopRequested);
      if (isAborted) {
        const curJob = getStore().batchQueue.find((j) => j.id === jobId);
        if (curJob) {
          updateJob(jobId, {
            completedStages: { ...completed },
            status: completed.align ? "ready_to_edit" : "paused",
            stageMessage: "Đã tạm dừng / hủy"
          });
        }
      } else {
        const errMsg = err instanceof Error ? err.message : String(err);
        updateJob(jobId, {
          completedStages: { ...completed },
          status: "error",
          stageMessage: "Lỗi xử lý AI",
          error: errMsg
        });
        getStore().addToast("error", `[Auto-Pilot] Lỗi "${job.fileName}": ${errMsg}`);
      }
    } finally {
      jobControllers.delete(jobId);
      const pf = prefetchIds.get(jobId);
      if (pf) {
        prefetchIds.delete(jobId);
        fetch(`${API_BASE}/api/ai/prefetch-cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefetchId: pf })
        }).catch(() => {});
      }
    }
  }

  async function startPrep(targetJobIds = null, opts = {}) {
    if (prepLoopRunning) return;
    const st = getStore();
    const pending = targetJobIds
      ? st.batchQueue.filter((j) => targetJobIds.includes(j.id))
      : st.batchQueue.filter((j) => j.status === "queued" || j.status === "error" || j.status === "paused");
    if (pending.length === 0) return;

    prepStopRequested = false;
    prepLoopRunning = true;
    for (const j of pending) {
      cancelledJobs.delete(j.id);
    }
    const startedIds = new Set(pending.map((j) => j.id));
    st.setBatchRunning(true, false);

    try {
      const cfg = st.batchConfig;
      const concurrency = Math.max(
        1,
        Math.min(
          4,
          cfg.concurrencyMode === "auto" ? st.hardwareProfile?.recommendedConcurrency || 2 : Number(cfg.maxConcurrentJobs) || 2
        )
      );
      let cursor = 0;
      const workers = Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
        while (cursor < pending.length && !prepStopRequested) {
          const idx = cursor++;
          const job = pending[idx];
          const globalIdx = getStore().batchQueue.findIndex((x) => x.id === job.id);
          await processPrepJob(job.id, globalIdx >= 0 ? globalIdx : idx, opts);
        }
      });
      await Promise.all(workers);
    } finally {
      prepLoopRunning = false;
      const curSt = getStore();
      curSt.setBatchRunning(false, prepStopRequested);
      void flushPersistState(false);

      if (!prepStopRequested) {
        const finished = curSt.batchQueue.filter((j) => startedIds.has(j.id));
        const readyCount = finished.filter((j) =>
          ["ready_to_edit", "approved", "export_queued", "rendering", "done"].includes(j.status)
        ).length;
        const errCount = finished.filter((j) => j.status === "error").length;
        if (readyCount > 0 || errCount > 0) {
          curSt.addToast(
            errCount > 0 ? "warning" : "success",
            errCount > 0
              ? `Auto-Pilot Pha 1 xong: ${readyCount}/${finished.length} bài sẵn sàng chỉnh sửa, ${errCount} bài lỗi.`
              : `Auto-Pilot đã chuẩn bị xong ${readyCount}/${finished.length} bài! Bạn có thể bấm "Mở sửa Studio" hoặc "Xuất hàng loạt".`
          );
        }
      }
    }
  }

  function enqueueExportJobs(jobIds) {
    for (const id of jobIds) {
      if (!pendingExportIds.includes(id)) pendingExportIds.push(id);
    }
    if (!exportLoopRunning) {
      void drainExportQueue();
    }
  }

  async function processSingleExportJob(jobId) {
    if (exportStopRequested || cancelledJobs.has(jobId)) return;
    const st0 = getStore();
    const job = st0.batchQueue.find((j) => j.id === jobId);
    if (!job) return;

    // If user is currently editing this exact job in Studio, flush latest edits first!
    if (st0.editingBatchJobId === jobId) {
      await syncActiveStudioEditToBatch(true);
    }

    const proj = await loadBatchProject(job.projectId);
    if (exportStopRequested || cancelledJobs.has(jobId)) return;
    if (!proj || !proj.currentVideo) {
      updateJob(jobId, {
        status: "error",
        stageMessage: "Thiếu dữ liệu dự án (hãy chạy lại Pha 1)",
        error: "Không tìm thấy file .ksproj của bài này."
      });
      return;
    }

    const controller = new AbortController();
    jobControllers.set(jobId, controller);
    cancelledJobs.delete(jobId);

    const useCanvas = st0.batchConfig.useCanvasExport !== false;
    updateJob(jobId, {
      status: "rendering",
      progress: 5,
      error: null,
      stageMessage: useCanvas ? "Đang xuất Canvas 2D WYSIWYG + WebCodecs GPU..." : "Đang xuất FFmpeg NVENC/CPU..."
    });

    try {
      const renderJobId = `${jobId}_exp_${Date.now()}`;
      const suffix = job.overrides?.outputSuffix?.trim() || st0.batchConfig.outputSuffix || "_Karaoke";
      const data = await exportProjectVideo({
        project: proj,
        exportConfig: st0.exportConfig,
        exportDir: st0.exportDir,
        apiBase: API_BASE,
        jobId: renderJobId,
        signal: controller.signal,
        outputSuffixOverride: suffix,
        cleanFileNameOverride: st0.batchConfig.cleanFileName,
        useCanvasOverride: useCanvas,
        cleanSongTitle,
        onProgress: (p) => {
          const pct = typeof p?.percent === "number" ? Math.max(2, Math.min(99, Math.round(p.percent))) : void 0;
          updateJob(jobId, {
            ...(pct !== void 0 ? { progress: pct } : {}),
            ...(p?.message ? { stageMessage: p.message } : {})
          });
        }
      });

      const exportedAt = Date.now();
      lastContentSigByJob.set(jobId, buildBatchContentSignature(proj));
      updateJob(jobId, {
        status: "done",
        progress: 100,
        stageMessage: `Đã xuất xong (${data.encoderUsed})`,
        outputPath: data.outputPath,
        encoderUsed: data.encoderUsed,
        exportedAt,
        error: null
      });
    } catch (err) {
      const isAborted = err?.name === "AbortError" || cancelledJobs.has(jobId) || exportStopRequested;
      if (isAborted) {
        const curJob = getStore().batchQueue.find((j) => j.id === jobId);
        updateJob(jobId, {
          status: resolvePostCancelExportStatus(curJob),
          progress: curJob?.completedStages?.align ? 100 : 0,
          stageMessage: "Đã hủy xuất video"
        });
      } else {
        const errMsg = err instanceof Error ? err.message : String(err);
        updateJob(jobId, {
          status: "error",
          stageMessage: "Lỗi xuất video",
          error: errMsg
        });
        getStore().addToast("error", `[Xuất Batch] Lỗi "${job.fileName}": ${errMsg}`);
      }
    } finally {
      jobControllers.delete(jobId);
      preExportStatusByJob.delete(jobId);
    }
  }

  async function drainExportQueue() {
    if (exportLoopRunning) return;
    exportStopRequested = false;
    exportLoopRunning = true;
    useStudioStore.setState({ isBatchExporting: true });
    let doneCount = 0;
    let errCount = 0;

    try {
      while (pendingExportIds.length > 0 && !exportStopRequested) {
        const jobId = pendingExportIds.shift();
        if (!jobId) continue;
        await processSingleExportJob(jobId);
        const after = getStore().batchQueue.find((j) => j.id === jobId);
        if (after?.status === "done") doneCount++;
        else if (after?.status === "error") errCount++;
      }
    } finally {
      exportLoopRunning = false;
      useStudioStore.setState({ isBatchExporting: false });
      void flushPersistState(false);
      if (!exportStopRequested && (doneCount > 0 || errCount > 0)) {
        getStore().addToast(
          errCount > 0 ? "warning" : "success",
          errCount > 0
            ? `Xuất hàng loạt xong: ${doneCount} bài thành công, ${errCount} bài lỗi.`
            : `Đã xuất xong ${doneCount} video Karaoke chuẩn WYSIWYG!`
        );
      }
    }
  }

  function resolvePostCancelExportStatus(curJob) {
    if (!curJob) return "ready_to_edit";
    const prevStatus = preExportStatusByJob.get(curJob.id);
    preExportStatusByJob.delete(curJob.id);
    if (prevStatus && prevStatus !== "export_queued" && prevStatus !== "rendering") {
      return prevStatus;
    }
    if (curJob.outputPath) return "needs_reexport";
    if (curJob.completedStages?.align) return "ready_to_edit";
    return "queued";
  }

  function startExport(targetJobIds = null) {
    const st = getStore();
    const candidates = targetJobIds
      ? st.batchQueue.filter((j) => targetJobIds.includes(j.id))
      : st.batchQueue.filter((j) =>
          ["approved", "needs_reexport", "ready_to_edit"].includes(j.status) && j.selected !== false
        );
    const valid = candidates.filter((j) => j.completedStages?.probe && !j.tempCleaned);
    if (valid.length === 0) {
      st.addToast("warning", "Chưa có bài nào sẵn sàng để xuất! Hãy chạy Pha 1 (Chuẩn bị AI) trước.");
      return;
    }
    exportStopRequested = false;
    for (const j of valid) {
      cancelledJobs.delete(j.id);
      if (j.status !== "export_queued" && j.status !== "rendering") {
        preExportStatusByJob.set(j.id, j.status);
      }
      updateJob(j.id, {
        status: "export_queued",
        progress: 0,
        stageMessage: "Đang xếp hàng xuất video..."
      });
    }
    enqueueExportJobs(valid.map((j) => j.id));
  }

  async function cancelJob(jobId) {
    cancelledJobs.add(jobId);
    const idxInExp = pendingExportIds.indexOf(jobId);
    if (idxInExp >= 0) pendingExportIds.splice(idxInExp, 1);

    const ctrl = jobControllers.get(jobId);
    if (!ctrl) {
      const curJob = getStore().batchQueue.find((j) => j.id === jobId);
      if (curJob && curJob.status === "export_queued") {
        updateJob(jobId, {
          status: resolvePostCancelExportStatus(curJob),
          progress: curJob.completedStages?.align ? 100 : 0,
          stageMessage: "Đã hủy xếp hàng xuất"
        });
      }
    }
    if (ctrl) {
      try {
        ctrl.abort();
      } catch {
      }
    }
    const pf = prefetchIds.get(jobId);
    if (pf) {
      prefetchIds.delete(jobId);
      fetch(`${API_BASE}/api/ai/prefetch-cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prefetchId: pf })
      }).catch(() => {});
    }
    await fetch(`${API_BASE}/api/jobs/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId })
    }).catch(() => {});
  }

  async function pauseAll() {
    prepStopRequested = true;
    exportStopRequested = true;
    const queuedExpIds = [...pendingExportIds];
    pendingExportIds.length = 0;
    const activeIds = Array.from(jobControllers.keys());
    const activeSet = new Set(activeIds);
    for (const qId of queuedExpIds) {
      if (activeSet.has(qId)) continue;
      const curJob = getStore().batchQueue.find((j) => j.id === qId);
      if (curJob && curJob.status === "export_queued") {
        updateJob(qId, {
          status: resolvePostCancelExportStatus(curJob),
          progress: curJob.completedStages?.align ? 100 : 0,
          stageMessage: "Đã tạm dừng xếp hàng xuất"
        });
      }
    }
    await Promise.all(activeIds.map((id) => cancelJob(id)));
    getStore().setBatchRunning(false, true);
    useStudioStore.setState({ isBatchExporting: false });
  }

  // ── STUDIO INTEGRATION: OPEN / SYNC / APPROVE / NAVIGATE ────────────
  async function syncActiveStudioEditToBatch(silent = true, useBeacon = false) {
    const st = getStore();
    const jobId = st.editingBatchJobId;
    if (!jobId) return false;
    const job = st.batchQueue.find((j) => j.id === jobId);
    if (!job || st.activeProjectId !== job.projectId) return false;

    const snap = captureActiveProjectFromState(st);
    snap.origin = "batch";
    snap.batchJobId = jobId;
    snap.id = job.projectId;

    const ok = await saveBatchProject(job.projectId, snap, useBeacon);
    const newSig = buildBatchContentSignature(snap);
    const prevSig = lastContentSigByJob.get(jobId);
    const contentChanged = prevSig !== void 0 && prevSig !== newSig;
    lastContentSigByJob.set(jobId, newSig);

    const audit = computeBatchQualityAudit(snap.lyricsLines, snap.duration, snap.vocalsWaveform);
    const patch = {
      qualityAudit: audit,
      duration: snap.duration || job.duration,
      assignedBgPath: snap.useBackgroundVideo ? snap.backgroundVideo?.filePath || null : null,
      assignedPresetId: snap.selectedPreset || job.assignedPresetId,
      completedStages: {
        probe: Boolean(snap.currentVideo?.audioSourcePath || job.completedStages?.probe),
        separate: Boolean(snap.instrumentalPath || job.completedStages?.separate),
        align: Boolean((snap.lyricsLines?.length || 0) > 0 || job.completedStages?.align)
      }
    };
    if (contentChanged) {
      patch.editedAt = Date.now();
      if (job.status === "done") {
        patch.status = "needs_reexport";
        patch.stageMessage = "Đã sửa trong Studio — cần xuất lại";
      } else if (job.status === "ready_to_edit" || job.status === "approved") {
        patch.stageMessage = `Đã lưu chỉnh sửa · ${audit.lineCount} câu · ${audit.score}%`;
      }
    }
    updateJob(jobId, patch);
    if (!silent) {
      st.setStatusBanner(`Đã lưu bài Auto-Pilot "${snap.name}" (${audit.lineCount} câu · ${audit.score}%)`);
    }
    return ok;
  }

  function scheduleActiveStudioSync() {
    if (activeBatchSyncTimer !== null) clearTimeout(activeBatchSyncTimer);
    activeBatchSyncTimer = setTimeout(() => {
      activeBatchSyncTimer = null;
      void syncActiveStudioEditToBatch(true, false);
    }, 600);
  }

  async function detachActiveBatchProject(restoreManualProject = true) {
    if (activeBatchSyncTimer !== null) {
      clearTimeout(activeBatchSyncTimer);
      activeBatchSyncTimer = null;
    }
    const st = getStore();
    if (!st.editingBatchJobId) return;
    await syncActiveStudioEditToBatch(true, false);
    const stAfter = getStore();
    const manualProjects = stAfter.projects.filter((p) => p.origin !== "batch");
    const targetManualId =
      restoreManualProject && stAfter.studioReturnProjectId && manualProjects.some((p) => p.id === stAfter.studioReturnProjectId)
        ? stAfter.studioReturnProjectId
        : manualProjects[0]?.id || null;

    stAfter.detachBatchProjectFromStudio(targetManualId);
  }

  async function openJobInStudio(jobId, opts = {}) {
    const st0 = getStore();
    const job = st0.batchQueue.find((j) => j.id === jobId);
    if (!job) return false;
    if (job.tempCleaned) {
      st0.addToast("warning", `File tạm của "${job.fileName}" đã được dọn. Hãy bấm "Chạy lại AI" nếu muốn sửa lại.`);
      return false;
    }
    if (ACTIVE_PREP_STATUSES.has(job.status)) {
      st0.addToast("info", `"${job.fileName}" đang chạy AI (${job.stageMessage}). Chờ xong vài giây rồi mở sửa nhé!`);
      return false;
    }

    if (!opts.skipFlush && st0.editingBatchJobId && st0.editingBatchJobId !== jobId) {
      await syncActiveStudioEditToBatch(true, false);
    }

    let proj = await loadBatchProject(job.projectId);
    if (!proj) {
      // Allow opening even a queued job by probing on the fly!
      cancelledJobs.delete(jobId);
      st0.addToast("info", `Đang nạp "${job.fileName}" vào Studio...`);
      await processPrepJob(jobId, Math.max(0, st0.batchQueue.findIndex((x) => x.id === jobId)), {
        autoChainExport: false,
        ignorePrepStop: true
      });
      proj = await loadBatchProject(job.projectId);
      if (!proj) return false;
    }

    window.dispatchEvent(new CustomEvent("karastudio:pause"));
    proj.origin = "batch";
    proj.batchJobId = jobId;
    lastContentSigByJob.set(jobId, buildBatchContentSignature(proj));
    getStore().mountBatchProjectInStudio(jobId, proj, !opts.keepStudioMode);
    return true;
  }

  async function returnToBatchView() {
    window.dispatchEvent(new CustomEvent("karastudio:pause"));
    await detachActiveBatchProject(true);
    getStore().setStudioMode("batch");
  }

  function approveJob(jobId, approve = true) {
    const job = getStore().batchQueue.find((j) => j.id === jobId);
    if (!job) return;
    if (approve) {
      if (job.status === "done") return;
      updateJob(jobId, {
        status: job.status === "needs_reexport" ? "needs_reexport" : "approved",
        selected: true,
        stageMessage: job.status === "needs_reexport" ? "Đã duyệt bản sửa — sẵn sàng xuất lại" : "Đã duyệt — sẵn sàng xuất hàng loạt"
      });
    } else if (job.status === "approved") {
      updateJob(jobId, {
        status: "ready_to_edit",
        stageMessage: "Sẵn sàng chỉnh sửa"
      });
    }
  }

  async function approveAndOpenNext() {
    const st = getStore();
    const curId = st.editingBatchJobId;
    if (!curId) return;
    await syncActiveStudioEditToBatch(true, false);
    const syncedJob = getStore().batchQueue.find((j) => j.id === curId);
    if (syncedJob && syncedJob.status !== "done") {
      approveJob(curId, true);
    }

    const queue = getStore().batchQueue;
    const curIdx = queue.findIndex((j) => j.id === curId);
    const isEditable = (j) =>
      j.id !== curId && !j.tempCleaned && ["ready_to_edit", "needs_reexport", "approved", "done"].includes(j.status);
    // Prefer next unapproved ready_to_edit/needs_reexport song first
    const nextUnreviewed =
      queue.slice(curIdx + 1).find((j) => !j.tempCleaned && (j.status === "ready_to_edit" || j.status === "needs_reexport")) ||
      queue.slice(0, Math.max(0, curIdx)).find((j) => !j.tempCleaned && (j.status === "ready_to_edit" || j.status === "needs_reexport"));
    if (nextUnreviewed) {
      await openJobInStudio(nextUnreviewed.id);
      return;
    }
    const nextAny = queue.slice(curIdx + 1).find(isEditable);
    if (nextAny) {
      await openJobInStudio(nextAny.id);
      return;
    }
    getStore().addToast("success", "Đã duyệt xong tất cả các bài sẵn sàng! Quay về bảng Auto-Pilot để xuất hàng loạt.");
    await returnToBatchView();
  }

  async function openAdjacentBatchJob(delta) {
    const st = getStore();
    const curId = st.editingBatchJobId;
    if (!curId) return false;
    const queue = st.batchQueue;
    const editable = queue.filter(
      (j) => !j.tempCleaned && ["ready_to_edit", "approved", "needs_reexport", "done"].includes(j.status)
    );
    const pos = editable.findIndex((j) => j.id === curId);
    if (pos < 0 || editable.length <= 1) return false;
    const nextIdx = (pos + delta + editable.length) % editable.length;
    return openJobInStudio(editable[nextIdx].id);
  }

  function updateJobOverrides(jobId, overridePatch) {
    const job = getStore().batchQueue.find((j) => j.id === jobId);
    if (!job) return;
    const nextOverrides = { ...normalizeBatchOverrides(job.overrides), ...overridePatch };
    updateJob(jobId, { overrides: nextOverrides });
  }

  async function applyBulkStyleFromStudio(jobIds) {
    const st = getStore();
    const baseStyle = deepClone(st.subtitleStyle);
    const basePreset = st.selectedPreset;
    let updated = 0;
    for (const id of jobIds) {
      const job = st.batchQueue.find((j) => j.id === id);
      if (!job || job.tempCleaned) continue;
      const proj = await loadBatchProject(job.projectId);
      if (proj) {
        const keepTitle = proj.subtitleStyle?.introCardTitle || cleanSongTitle(job.fileName);
        proj.subtitleStyle = { ...baseStyle, introCardTitle: keepTitle };
        proj.selectedPreset = basePreset;
        proj.updatedAt = Date.now();
        await saveBatchProject(job.projectId, proj);
        updateJob(id, {
          assignedPresetId: basePreset,
          ...(job.status === "done" ? { status: "needs_reexport", stageMessage: "Đã đổi Style — cần xuất lại" } : {})
        });
        updated++;
      } else {
        updateJobOverrides(id, { presetId: basePreset });
        updated++;
      }
    }
    st.addToast("success", `Đã áp dụng Style hiện tại của Studio cho ${updated} bài!`);
  }

  async function removeJob(jobId) {
    const st = getStore();
    const job = st.batchQueue.find((j) => j.id === jobId);
    if (!job) return;
    await cancelJob(jobId);
    if (st.editingBatchJobId === jobId) {
      await detachActiveBatchProject(true);
    }
    await deleteBatchProject(job.projectId);
    lastContentSigByJob.delete(jobId);
    getStore().removeBatchJob(jobId);
    schedulePersistState(100);
  }

  async function clearCompletedJobs() {
    const st = getStore();
    const doneJobs = st.batchQueue.filter((j) => j.status === "done");
    for (const j of doneJobs) {
      if (st.editingBatchJobId === j.id) {
        await detachActiveBatchProject(true);
      }
      await deleteBatchProject(j.projectId);
      lastContentSigByJob.delete(j.id);
    }
    getStore().clearCompletedBatch();
    schedulePersistState(100);
  }

  async function cleanupCompletedTemps(targetJobIds = null) {
    const st = getStore();
    const targets = (targetJobIds
      ? st.batchQueue.filter((j) => targetJobIds.includes(j.id))
      : st.batchQueue.filter((j) => j.status === "done")
    ).filter((j) => j.status === "done" && !j.tempCleaned);

    if (targets.length === 0) {
      st.addToast("info", "Không có bài đã xuất xong nào cần dọn file tạm.");
      return null;
    }

    for (const j of targets) {
      if (st.editingBatchJobId === j.id) {
        await detachActiveBatchProject(true);
      }
    }

    try {
      const res = await fetch(`${API_BASE}/api/batch/cleanup-temp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectIds: targets.map((j) => j.projectId) })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.abortedReason || data.error || "Dọn file tạm thất bại");
      }
      for (const j of targets) {
        updateJob(j.id, {
          tempCleaned: true,
          stageMessage: `Đã xuất xong · Đã dọn file tạm (${j.encoderUsed || "MP4"})`
        });
      }
      const freedMb = ((Number(data.freedBytes) || 0) / (1024 * 1024)).toFixed(1);
      st.addToast(
        "success",
        `Đã dọn file tạm của ${targets.length} bài đã xuất xong — giải phóng ${freedMb} MB (${data.deletedSessions || 0} phiên).`
      );
      void flushPersistState(false);
      return data;
    } catch (err) {
      st.addToast("error", `Lỗi dọn file tạm: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  function handleStudioRenderCompleted(projectId, result) {
    const st = getStore();
    const job = st.batchQueue.find((j) => j.projectId === projectId);
    if (!job) return;
    const snap = st.activeProjectId === projectId ? captureActiveProjectFromState(st) : null;
    if (snap) {
      lastContentSigByJob.set(job.id, buildBatchContentSignature(snap));
      void saveBatchProject(projectId, snap, false);
    }
    updateJob(job.id, {
      status: "done",
      progress: 100,
      outputPath: result.outputPath,
      encoderUsed: result.encoderUsed,
      exportedAt: Date.now(),
      stageMessage: `Đã xuất từ Studio (${result.encoderUsed})`,
      error: null
    });
  }

  return {
    hydrateFromBackend,
    schedulePersistState,
    flushPersistState,
    loadBatchProject,
    saveBatchProject,
    deleteBatchProject,
    addFilesFromPaths,
    addScannedFiles,
    startPrep,
    startExport,
    cancelJob,
    pauseAll,
    openJobInStudio,
    syncActiveStudioEditToBatch,
    scheduleActiveStudioSync,
    detachActiveBatchProject,
    returnToBatchView,
    approveJob,
    approveAndOpenNext,
    openAdjacentBatchJob,
    updateJobOverrides,
    applyBulkStyleFromStudio,
    removeJob,
    clearCompletedJobs,
    cleanupCompletedTemps,
    handleStudioRenderCompleted
  };
}
