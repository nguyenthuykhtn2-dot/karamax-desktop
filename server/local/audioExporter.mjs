import { probeMediaMeta } from "./media.mjs";
import { buildProAudioGraph, measureAudioLead } from "#runtime/proExporter.mjs";
import { buildSafeOutputFilePath } from "#runtime/userDataPaths.mjs";
import { spawn as spawn5 } from "child_process";
import fs13 from "fs";
import path14 from "path";

var VALID_TRACKS = /* @__PURE__ */ new Set(["beat", "vocals", "mix"]);
function sanitizeFileStem(raw) {
  const withoutExt = raw.replace(/\.[^.]+$/, "");
  const cleaned = withoutExt.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim();
  return cleaned || "KaraStudio_Audio";
}
function resolveUniqueFilePath(exportDir, stem, ext, cleanFileName) {
  const res = buildSafeOutputFilePath(exportDir, stem, "", ext, cleanFileName, "KaraStudio_Audio");
  return { filePath: res.outputPath, fileName: res.fileName };
}
function buildPitchFilterChain(pitchShift, hasRubberband, sampleRate) {
  if (!Number.isFinite(pitchShift) || Math.abs(pitchShift) < 0.05) return "";
  const pitchFactor = Math.pow(2, pitchShift / 12);
  const invTempo = Math.max(0.5, Math.min(2, 1 / pitchFactor));
  if (hasRubberband) {
    return `rubberband=pitch=${pitchFactor.toFixed(5)}`;
  }
  return `aresample=${sampleRate},asetrate=${Math.round(sampleRate * pitchFactor)},aresample=${sampleRate},atempo=${invTempo.toFixed(5)}`;
}
function runFfmpegAudioExport(args, registerProcess, jobId) {
  return new Promise((resolve, reject) => {
    const proc = registerProcess(spawn5("ffmpeg", args, { windowsHide: true }), jobId);
    let errTail = "";
    proc.stderr?.on("data", (chunk) => {
      errTail = (errTail + chunk.toString()).slice(-1200);
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg audio export exited (${code}): ${errTail.slice(-360)}`));
      }
    });
  });
}
async function exportSeparatedAudio(req, ctx) {
  const rawTracks = Array.isArray(req.tracks) ? req.tracks : ["beat"];
  const tracks = [];
  for (const t of rawTracks) {
    if (VALID_TRACKS.has(t) && !tracks.includes(t)) {
      tracks.push(t);
    }
  }
  if (tracks.length === 0) {
    throw new Error("Vui l\xF2ng ch\u1ECDn \xEDt nh\u1EA5t 1 ngu\u1ED3n \xE2m thanh c\u1EA7n xu\u1EA5t (Beat ho\u1EB7c L\u1EDDi).");
  }
  const customSaveExt = req.customSavePath && tracks.length === 1 ? path14.extname(req.customSavePath).toLowerCase() : "";
  const format = customSaveExt === ".wav" ? "wav" : customSaveExt === ".mp3" ? "mp3" : req.format === "wav" ? "wav" : "mp3";
  const mp3Bitrate = req.mp3Bitrate === 192 || req.mp3Bitrate === 256 || req.mp3Bitrate === 320 ? req.mp3Bitrate : 320;
  const wavBitDepth = req.wavBitDepth === 24 ? 24 : 16;
  const sampleRate = req.sampleRate === 48e3 ? 48e3 : 44100;
  const cleanFileName = req.cleanFileName !== false;
  const hasBeat = Boolean(req.instrumentalPath && fs13.existsSync(req.instrumentalPath));
  const hasVocals = Boolean(req.vocalsPath && fs13.existsSync(req.vocalsPath));
  const extBeatObj = req.externalBeat && req.externalBeat.enabled && req.externalBeat.filePath && fs13.existsSync(req.externalBeat.filePath) ? req.externalBeat : null;
  const validExtraTracks = Array.isArray(req.extraAudioTracks) ? req.extraAudioTracks.filter((t2) => t2 && !t2.muted && (t2.filePath || t2.path) && fs13.existsSync(t2.filePath || t2.path)) : [];
  const hasVideoAudio = Boolean(req.videoPath && fs13.existsSync(req.videoPath) && probeMediaMeta(req.videoPath).hasAudio !== false);
  const activeAudioTrack = req.activeAudioTrack === "original" ? "original" : "beat";
  const mainAudioMuted = Boolean(req.mainAudioMuted);
  const isBeatMuted = Boolean(req.isBeatMuted);
  const isVocalMuted = Boolean(req.isVocalMuted);
  const hasAnyMixSource = Boolean(
    (!mainAudioMuted && (hasBeat || hasVocals || extBeatObj || hasVideoAudio)) || validExtraTracks.length > 0
  );
  for (const track of tracks) {
    if (track === "beat" && !hasBeat) {
      throw new Error('Ch\u01B0a c\xF3 file Nh\u1EA1c Beat \u0111\xE3 t\xE1ch. H\xE3y b\u1EA5m "T\xE1ch Beat (UVR)" tr\u01B0\u1EDBc khi xu\u1EA5t!');
    }
    if (track === "vocals" && !hasVocals) {
      throw new Error('Ch\u01B0a c\xF3 file Gi\u1ECDng h\xE1t (L\u1EDDi) \u0111\xE3 t\xE1ch. H\xE3y b\u1EA5m "T\xE1ch Beat (UVR)" tr\u01B0\u1EDBc khi xu\u1EA5t!');
    }
    if (track === "mix" && !hasAnyMixSource) {
      throw new Error("Kh\xF4ng c\xF3 k\xEAnh \xE2m thanh n\xE0o \u0111ang b\u1EADt \u0111\u1EC3 xu\u1EA5t B\u1EA3n tr\u1ED9n!");
    }
  }
  const exportDir = req.customSavePath ? path14.dirname(req.customSavePath) : req.customExportDir?.trim() || ctx.defaultExportDir;
  fs13.mkdirSync(exportDir, { recursive: true });
  const baseStem = sanitizeFileStem(req.sourceName || "KaraStudio_Track");
  const applyPitch = Boolean(req.applyPitchShift);
  const pitchShift = applyPitch ? Number(req.pitchShift) || 0 : 0;
  const pitchTag = Math.abs(pitchShift) >= 0.05 ? `_${pitchShift > 0 ? "+" : ""}${Number.isInteger(pitchShift) ? pitchShift : pitchShift.toFixed(1)}st` : "";
  const pitchFilter = buildPitchFilterChain(pitchShift, ctx.hwProfile.hasRubberband, sampleRate);
  const beatGain = Math.pow(10, (req.beatVolumeDb ?? 0) / 20).toFixed(4);
  const vocalGain = Math.pow(10, (req.vocalVolumeDb ?? -14) / 20).toFixed(4);
  const codecArgs = format === "mp3" ? ["-vn", "-c:a", "libmp3lame", "-b:a", `${mp3Bitrate}k`, "-ar", String(sampleRate), "-ac", "2", "-id3v2_version", "3"] : ["-vn", "-c:a", wavBitDepth === 24 ? "pcm_s24le" : "pcm_s16le", "-ar", String(sampleRate), "-ac", "2"];
  const exportedFiles = [];
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    const suffix = track === "beat" ? "_Beat" : track === "vocals" ? "_Vocals" : "_Mix";
    const trackLabel = track === "beat" ? "Beat" : track === "vocals" ? "Vocals" : "Mix";
    let targetPath;
    let fileName;
    if (req.customSavePath && tracks.length === 1) {
      const expectedExt = `.${format}`;
      targetPath = req.customSavePath.toLowerCase().endsWith(expectedExt) ? req.customSavePath : `${req.customSavePath}${expectedExt}`;
      fileName = path14.basename(targetPath);
    } else {
      const resolved = buildSafeOutputFilePath(exportDir, baseStem, `${suffix}${pitchTag}`, format, cleanFileName, "KaraStudio_Audio");
      targetPath = resolved.outputPath;
      fileName = resolved.fileName;
    }
    const tmpPath = path14.join(
      path14.dirname(targetPath),
      `.tmp_${process.pid}_${Date.now()}_${i}.${format}`
    );
    const args = ["-y"];
    if (track === "beat") {
      args.push("-i", req.instrumentalPath);
      if (pitchFilter) {
        args.push("-af", pitchFilter);
      }
    } else if (track === "vocals") {
      args.push("-i", req.vocalsPath);
      if (pitchFilter) {
        args.push("-af", pitchFilter);
      }
    } else {
      const mixBeatGain = Number(Math.pow(10, (isBeatMuted ? -100 : req.beatVolumeDb ?? 0) / 20).toFixed(4));
      const mixVocalGain = Number(Math.pow(10, (isVocalMuted ? -100 : req.vocalVolumeDb ?? -14) / 20).toFixed(4));
      const usePreviewMix = Boolean(req.activeAudioTrack || req.videoPath || extBeatObj || validExtraTracks.length > 0 || mainAudioMuted || isBeatMuted || isVocalMuted);
      if (usePreviewMix) {
        const useSepMix = activeAudioTrack !== "original" && (Boolean(extBeatObj) || hasBeat);
        const [bLead, vLead, sLead, extrasLead] = await Promise.all([
          !mainAudioMuted && useSepMix && !isBeatMuted && extBeatObj ? measureAudioLead(extBeatObj.filePath) : !mainAudioMuted && useSepMix && !isBeatMuted && hasBeat ? measureAudioLead(req.instrumentalPath) : Promise.resolve(0),
          !mainAudioMuted && useSepMix && hasVocals && !isVocalMuted && mixVocalGain > 1e-3 ? measureAudioLead(req.vocalsPath) : Promise.resolve(0),
          !mainAudioMuted && !useSepMix && hasVideoAudio ? measureAudioLead(req.videoPath) : Promise.resolve(0),
          validExtraTracks.length > 0 ? Promise.all(validExtraTracks.map(async (t2) => ({ ...t2, leadSec: await measureAudioLead(t2.filePath || t2.path) }))) : Promise.resolve([])
        ]);
        const mixGraph = buildProAudioGraph({
          inputs: {
            instrumentalPath: hasBeat ? req.instrumentalPath : null,
            vocalsPath: hasVocals ? req.vocalsPath : null,
            videoAudioPath: hasVideoAudio ? req.videoPath : null,
            isBeatMuted,
            isVocalMuted,
            forceSeparateVideoAudio: true,
            useSourceAudio0: false
          },
          pitchFilter,
          beatGain: mixBeatGain,
          vocalGain: mixVocalGain,
          durationSec: 0,
          externalBeat: extBeatObj,
          extraAudioTracks: extrasLead,
          activeAudioTrack,
          mainAudioMuted,
          beatLeadSec: bLead,
          vocalLeadSec: vLead,
          srcLeadSec: sLead,
          startInputIdx: 0
        });
        if (!mixGraph.audioOutLabel) {
          throw new Error("T\u1EA5t c\u1EA3 k\xEAnh \xE2m thanh \u0111ang b\u1ECB t\u1EAFt ti\u1EBFng (mute) \u2014 kh\xF4ng th\u1EC3 xu\u1EA5t B\u1EA3n tr\u1ED9n!");
        }
        args.push(...mixGraph.audioInputArgs, "-filter_complex", mixGraph.audioFilterGraph, "-map", mixGraph.audioOutLabel);
      } else {
        args.push("-i", req.instrumentalPath, "-i", req.vocalsPath);
        const pfx = pitchFilter ? `${pitchFilter},` : "";
        args.push(
          "-filter_complex",
          `[0:a]${pfx}volume=${beatGain}[b];[1:a]${pfx}volume=${vocalGain}[v];[b][v]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.97[aout]`,
          "-map",
          "[aout]"
        );
      }
    }
    if (format === "mp3") {
      args.push("-metadata", `title=${baseStem} (${trackLabel})`);
    }
    args.push(...codecArgs, tmpPath);
    try {
      await runFfmpegAudioExport(args, ctx.registerProcess, req.jobId);
      if (!fs13.existsSync(tmpPath)) {
        throw new Error(`Kh\xF4ng t\u1EA1o \u0111\u01B0\u1EE3c file \xE2m thanh: ${fileName}`);
      }
      if (fs13.existsSync(targetPath)) {
        fs13.unlinkSync(targetPath);
      }
      fs13.renameSync(tmpPath, targetPath);
      const stat = fs13.statSync(targetPath);
      const meta = probeMediaMeta(targetPath);
      exportedFiles.push({
        track,
        format,
        outputPath: targetPath,
        fileName,
        sizeBytes: stat.size,
        durationSec: Number((meta.duration || 0).toFixed(2))
      });
    } finally {
      if (fs13.existsSync(tmpPath)) {
        try {
          fs13.unlinkSync(tmpPath);
        } catch {
        }
      }
    }
  }
  return {
    success: true,
    files: exportedFiles,
    exportDir
  };
}

export {
  exportSeparatedAudio
};
