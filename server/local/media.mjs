import { bootstrapBinPaths } from "./hardware.mjs";
import { execFileSync as execFileSync2, spawn as spawn2, spawnSync } from "child_process";
import crypto2 from "crypto";
import fs5 from "fs";
import path6 from "path";

var ffmpegBootstrapped = false;
function ensureFfmpegPath() {
  if (!ffmpegBootstrapped) {
    ffmpegBootstrapped = true;
    try {
      bootstrapBinPaths();
    } catch {
    }
  }
}
var VIDEO_EXTENSIONS = /* @__PURE__ */ new Set([
  ".mp4",
  ".mkv",
  ".avi",
  ".mov",
  ".webm",
  ".ts",
  ".m4v",
  ".flv",
  ".wmv",
  ".mpg",
  ".mpeg"
]);
var AUDIO_EXTENSIONS_BATCH = /* @__PURE__ */ new Set([
  ".wav",
  ".mp3",
  ".flac",
  ".m4a",
  ".aac",
  ".ogg",
  ".opus",
  ".wma"
]);
var LYRIC_SIBLING_PRIORITY_SERVER = [".kmx", ".kax", ".kas", ".ass", ".lrc", ".srt", ".txt"];
var quickMetaCache = /* @__PURE__ */ new Map();
function hashFilePath(fp) {
  return crypto2.createHash("md5").update(fp.toLowerCase()).digest("hex").slice(0, 10);
}
function findSiblingLyricFileServer(mediaFilePath, dirFilesCache) {
  try {
    const dir = path6.dirname(mediaFilePath);
    const ext = path6.extname(mediaFilePath);
    const stemLow = path6.basename(mediaFilePath, ext).toLowerCase();
    let entries = dirFilesCache?.get(dir);
    if (!entries) {
      entries = fs5.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      if (dirFilesCache) dirFilesCache.set(dir, entries);
    }
    const found = /* @__PURE__ */ new Map();
    for (const name of entries) {
      const eExt = path6.extname(name).toLowerCase();
      if (!LYRIC_SIBLING_PRIORITY_SERVER.includes(eExt)) continue;
      const eStem = path6.basename(name, path6.extname(name)).toLowerCase();
      if (eStem === stemLow && !found.has(eExt)) {
        found.set(eExt, path6.join(dir, name));
      }
    }
    for (const pExt of LYRIC_SIBLING_PRIORITY_SERVER) {
      if (found.has(pExt)) return found.get(pExt);
    }
  } catch {
  }
  return null;
}
function inspectBatchMediaFiles(filePaths) {
  const dirCache = /* @__PURE__ */ new Map();
  const out = [];
  for (const rawPath of Array.isArray(filePaths) ? filePaths : []) {
    const fp = String(rawPath || "").trim();
    if (!fp) continue;
    const ext = path6.extname(fp).toLowerCase();
    const isVideo = VIDEO_EXTENSIONS.has(ext);
    const isAudio = AUDIO_EXTENSIONS_BATCH.has(ext);
    const siblingLyricPath = fs5.existsSync(fp) ? findSiblingLyricFileServer(fp, dirCache) : null;
    out.push({
      filePath: fp,
      fileName: path6.basename(fp) || fp,
      isAudioOnly: !isVideo && isAudio,
      ...siblingLyricPath ? { siblingLyricPath } : {}
    });
  }
  return out;
}
function scanVideoFilesRecursive(rootFolder, maxDepth = 3, includeAudio = false) {
  const results = [];
  const dirCache = /* @__PURE__ */ new Map();
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs5.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirCache.set(dir, entries.filter((e) => e.isFile()).map((e) => e.name));
    for (const entry of entries) {
      const fullPath = path6.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
          walk(fullPath, depth + 1);
        }
      } else if (entry.isFile()) {
        const ext = path6.extname(entry.name).toLowerCase();
        const isVideo = VIDEO_EXTENSIONS.has(ext);
        const isAudio = includeAudio && AUDIO_EXTENSIONS_BATCH.has(ext);
        if (isVideo || isAudio) {
          const siblingLyricPath = includeAudio ? findSiblingLyricFileServer(fullPath, dirCache) : null;
          results.push({
            fileName: entry.name,
            filePath: fullPath,
            isAudioOnly: !isVideo && isAudio,
            ...siblingLyricPath ? { siblingLyricPath } : {}
          });
        }
      }
    }
  }
  walk(rootFolder, 0);
  results.sort(
    (a, b) => a.fileName.localeCompare(b.fileName, void 0, { numeric: true, sensitivity: "base" })
  );
  return results;
}
function probeMediaMeta(filePath) {
  let duration = 0;
  let width = 1920;
  let height = 1080;
  let fps = 30;
  let hasAudio = true;
  let hasVideo = false;
  let fileSize = 0;
  let mtimeMs = -1;
  let probeOk = false;
  const cacheKey = (() => {
    try {
      const resolved = path6.resolve(filePath);
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    } catch {
      return String(filePath || "");
    }
  })();
  try {
    const st = fs5.statSync(filePath);
    fileSize = st.size;
    mtimeMs = st.mtimeMs;
  } catch {
    fileSize = 0;
    mtimeMs = -1;
  }
  const cached = quickMetaCache.get(cacheKey);
  if (cached && cached.meta?.probeOk === true && cached.size === fileSize && cached.mtimeMs === mtimeMs && mtimeMs >= 0) {
    return cached.meta;
  }
  ensureFfmpegPath();
  const runProbeOnce = (timeoutMs) => {
    const out = execFileSync2(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
    );
    const parsed = JSON.parse(out);
    duration = parseFloat(parsed?.format?.duration || "0") || 0;
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === "video" && !(s.disposition && Number(s.disposition.attached_pic) === 1));
    const aStream = streams.find((s) => s.codec_type === "audio");
    hasAudio = Boolean(aStream);
    hasVideo = Boolean(vStream && parseInt(vStream.width, 10) > 0 && parseInt(vStream.height, 10) > 0);
    if (vStream) {
      let rawW = parseInt(vStream.width, 10) || 1920;
      let rawH = parseInt(vStream.height, 10) || 1080;
      const sarMatch = String(vStream.sample_aspect_ratio || "").match(/^(\d+):(\d+)$/);
      if (sarMatch && Number(sarMatch[1]) > 0 && Number(sarMatch[2]) > 0) {
        const sarNum = Number(sarMatch[1]);
        const sarDen = Number(sarMatch[2]);
        if (Math.abs(sarNum / sarDen - 1) > 0.02) {
          rawW = Math.max(2, Math.round((rawW * sarNum / sarDen) / 2) * 2);
        }
      }
      width = rawW;
      height = rawH;
      const rateStr = String(vStream.avg_frame_rate || vStream.r_frame_rate || "");
      const rm = rateStr.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
      if (rm && Number(rm[2]) > 0) {
        const parsedFps = Number(rm[1]) / Number(rm[2]);
        if (Number.isFinite(parsedFps) && parsedFps >= 1 && parsedFps <= 240) {
          fps = Number(parsedFps.toFixed(2));
        }
      }
    }
    probeOk = Boolean(duration > 0 || hasVideo || hasAudio);
  };
  try {
    runProbeOnce(1e4);
  } catch {
    try {
      runProbeOnce(15e3);
    } catch {
      probeOk = false;
    }
  }
  if (!probeOk) {
    const extLow = path6.extname(String(filePath || "")).toLowerCase();
    hasVideo = VIDEO_EXTENSIONS.has(extLow);
  }
  const meta = {
    filePath,
    fileName: path6.basename(filePath),
    duration,
    width,
    height,
    fps,
    hasAudio,
    hasVideo,
    isAudioOnly: Boolean(!hasVideo && hasAudio),
    isVertical: height > width,
    fileSize,
    probeOk
  };
  // Never poison quickMetaCache with a failed ffprobe call!
  if (probeOk && mtimeMs >= 0) {
    quickMetaCache.set(cacheKey, { size: fileSize, mtimeMs, meta });
  }
  return meta;
}
function hasRiffWaveHeader(filePath) {
  let fd = null;
  try {
    fd = fs5.openSync(filePath, "r");
    const header = Buffer.allocUnsafe(12);
    const bytesRead = fs5.readSync(fd, header, 0, 12, 0);
    if (bytesRead < 12) return false;
    return header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WAVE";
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs5.closeSync(fd);
      } catch {
      }
    }
  }
}
function parseRiffWave(buf) {
  if (buf.length < 44) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let audioFormat = 1;
  let numChannels = 2;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === "fmt " && offset + 24 <= buf.length) {
      audioFormat = buf.readUInt16LE(offset + 8);
      numChannels = Math.max(1, buf.readUInt16LE(offset + 10));
      sampleRate = Math.max(8e3, buf.readUInt32LE(offset + 12));
      bitsPerSample = buf.readUInt16LE(offset + 22);
    } else if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buf.length - dataOffset);
      break;
    }
    offset += 8 + chunkSize + chunkSize % 2;
  }
  if (dataOffset < 0 || dataSize <= 0) return null;
  return { audioFormat, numChannels, sampleRate, bitsPerSample, dataOffset, dataSize };
}
function tryReadValidPeaksCache(cachePath) {
  try {
    if (!fs5.existsSync(cachePath)) return { version: 1, entries: {} };
    const parsed = JSON.parse(fs5.readFileSync(cachePath, "utf8"));
    if (!parsed || parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) {
      return { version: 1, entries: {} };
    }
    return { version: 1, entries: { ...parsed.entries } };
  } catch {
    return { version: 1, entries: {} };
  }
}
function writePeaksCacheAtomic(cachePath, cache) {
  const dir = path6.dirname(cachePath);
  const tmpPath = path6.join(
    dir,
    `.waveform.peaks.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`
  );
  const json = JSON.stringify(cache);
  try {
    fs5.writeFileSync(tmpPath, json, "utf8");
    try {
      fs5.renameSync(tmpPath, cachePath);
    } catch {
      fs5.writeFileSync(cachePath, json, "utf8");
    }
  } finally {
    try {
      if (fs5.existsSync(tmpPath)) fs5.unlinkSync(tmpPath);
    } catch {
    }
  }
}
function computePeaksFromPcmBuffer(buf, dataOffset, dataSize, audioFormat, bitsPerSample, numPeaks) {
  const bytesPerSample = bitsPerSample / 8;
  if (bytesPerSample !== 2 && bytesPerSample !== 3 && bytesPerSample !== 4) return [];
  const sampleCount = Math.floor(dataSize / bytesPerSample);
  if (sampleCount <= 0) return [];
  const blockSize = Math.max(1, Math.floor(sampleCount / numPeaks));
  const stride = Math.max(1, Math.floor(blockSize / 64));
  const peaks = [];
  let globalMax = audioFormat === 3 && bytesPerSample === 4 ? 1e-6 : 1;
  for (let i = 0; i < numPeaks; i++) {
    const startSample = i * blockSize;
    const endSample = Math.min(sampleCount, startSample + blockSize);
    let maxVal = 0;
    for (let s = startSample; s < endSample; s += stride) {
      const bytePos = dataOffset + s * bytesPerSample;
      if (bytePos + bytesPerSample > buf.length) break;
      let v = 0;
      if (audioFormat === 3 && bytesPerSample === 4) {
        v = Math.abs(buf.readFloatLE(bytePos));
      } else if (bytesPerSample === 2) {
        v = Math.abs(buf.readInt16LE(bytePos));
      } else if (bytesPerSample === 3) {
        const b0 = buf[bytePos];
        const b1 = buf[bytePos + 1];
        const b2 = buf[bytePos + 2];
        const raw = b0 | b1 << 8 | b2 << 16;
        const signed = raw & 8388608 ? raw | ~16777215 : raw;
        v = Math.abs(signed / 256);
      } else {
        v = Math.abs(buf.readInt32LE(bytePos) / 65536);
      }
      if (v > maxVal) maxVal = v;
    }
    if (maxVal > globalMax) globalMax = maxVal;
    peaks.push(maxVal);
  }
  return peaks.map((p) => Number((p / globalMax).toFixed(3)));
}
function decodeAudioToMonoPcm16(filePath, sampleRate) {
  ensureFfmpegPath();
  const res = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", filePath, "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "pipe:1"],
    { maxBuffer: 128 * 1024 * 1024, windowsHide: true }
  );
  if (res.error || res.status !== 0 || !res.stdout || res.stdout.length < 2) {
    return null;
  }
  return res.stdout;
}
function extractWavPeaks(filePath, numPeaks = 300, cacheTempDir = null) {
  try {
    if (!filePath || !fs5.existsSync(filePath)) return [];
    const stat = fs5.statSync(filePath);
    if (!stat.isFile()) return [];
    const safeNumPeaks = Math.max(1, Math.min(1e4, Math.floor(Number(numPeaks) || 300)));
    const resolvedFile = path6.resolve(filePath);
    const fallbackTempDir = cacheTempDir || (process.env.KARASTUDIO_USER_DATA ? path6.join(process.env.KARASTUDIO_USER_DATA, "temp") : null);
    let cachePath = path6.join(path6.dirname(filePath), "waveform.peaks.json");
    if (fallbackTempDir) {
      const resolvedTemp = path6.resolve(fallbackTempDir).toLowerCase();
      const isInsideTemp = resolvedFile.toLowerCase().startsWith(resolvedTemp + path6.sep) || resolvedFile.toLowerCase().startsWith(resolvedTemp + "/");
      if (!isInsideTemp) {
        fs5.mkdirSync(fallbackTempDir, { recursive: true });
        const extHash = crypto2.createHash("sha1").update(resolvedFile).digest("hex").slice(0, 16);
        cachePath = path6.join(fallbackTempDir, `ext_peaks_${extHash}.json`);
      }
    }
    const entryKey = path6.basename(filePath);
    const existingCache = tryReadValidPeaksCache(cachePath);
    const cachedEntry = existingCache.entries[entryKey];
    if (cachedEntry && typeof cachedEntry === "object" && cachedEntry.size === stat.size && cachedEntry.mtimeMs === stat.mtimeMs && cachedEntry.numPeaks === safeNumPeaks && Array.isArray(cachedEntry.peaks) && cachedEntry.peaks.length === safeNumPeaks && cachedEntry.peaks.every((v) => typeof v === "number" && Number.isFinite(v))) {
      return [...cachedEntry.peaks];
    }
    let peaks = [];
    let riff = null;
    let wavBuf = null;
    if (hasRiffWaveHeader(filePath)) {
      wavBuf = fs5.readFileSync(filePath);
      riff = parseRiffWave(wavBuf);
    }
    if (riff && wavBuf && riff.audioFormat !== 65534) {
      peaks = computePeaksFromPcmBuffer(
        wavBuf,
        riff.dataOffset,
        riff.dataSize,
        riff.audioFormat,
        riff.bitsPerSample,
        safeNumPeaks
      );
    }
    if (peaks.length === 0) {
      const pcm = decodeAudioToMonoPcm16(filePath, 8e3);
      if (pcm) {
        peaks = computePeaksFromPcmBuffer(pcm, 0, pcm.length, 1, 16, safeNumPeaks);
      }
    }
    if (peaks.length > 0) {
      try {
        const latestCache = tryReadValidPeaksCache(cachePath);
        latestCache.entries[entryKey] = {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          numPeaks: safeNumPeaks,
          peaks
        };
        writePeaksCacheAtomic(cachePath, latestCache);
      } catch {
      }
    }
    return peaks;
  } catch {
    return [];
  }
}
function computeVocalActivityFromPcm(buf, audioFormat, numChannels, sampleRate, bitsPerSample, dataOffset, dataSize, frameSec, opts = {}) {
  const bytesPerSample = bitsPerSample / 8;
  if (bytesPerSample !== 2 && bytesPerSample !== 4) return null;
  const bytesPerFrame = bytesPerSample * numChannels;
  const totalFrames = Math.floor(dataSize / bytesPerFrame);
  if (totalFrames <= 0) return null;
  const samplesPerHop = Math.max(1, Math.round(sampleRate * frameSec));
  const numHops = Math.ceil(totalFrames / samplesPerHop);
  const rmsArr = new Float32Array(numHops);
  const stride = Math.max(1, Math.floor(samplesPerHop / 80));
  for (let h = 0; h < numHops; h++) {
    const fStart = h * samplesPerHop;
    const fEnd = Math.min(totalFrames, fStart + samplesPerHop);
    let sumSq = 0;
    let cnt = 0;
    for (let f = fStart; f < fEnd; f += stride) {
      const bytePos = dataOffset + f * bytesPerFrame;
      if (bytePos + bytesPerFrame > buf.length) break;
      let mono = 0;
      if (audioFormat === 3 && bytesPerSample === 4) {
        for (let ch = 0; ch < numChannels; ch++) {
          mono += buf.readFloatLE(bytePos + ch * 4);
        }
        mono /= numChannels;
      } else if (bytesPerSample === 2) {
        for (let ch = 0; ch < numChannels; ch++) {
          mono += buf.readInt16LE(bytePos + ch * 2) / 32768;
        }
        mono /= numChannels;
      } else {
        for (let ch = 0; ch < numChannels; ch++) {
          mono += buf.readInt32LE(bytePos + ch * 4) / 2147483648;
        }
        mono /= numChannels;
      }
      sumSq += mono * mono;
      cnt++;
    }
    rmsArr[h] = cnt > 0 ? Math.sqrt(sumSq / cnt) : 0;
  }
  const sorted = Float32Array.from(rmsArr).sort();
  const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] || 0.05;
  const p20 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.2))] || 0;
  const threshold = opts.localClipMode
    ? (p90 < 0.018 ? 1 : Math.max(0.015, Math.min(0.032, p90 * 0.18)))
    : Math.max(0.02, p20 * 2.5, p90 * 0.24);
  const activeFlags = new Uint8Array(numHops);
  for (let h = 0; h < numHops; h++) {
    if (rmsArr[h] >= threshold) activeFlags[h] = 1;
  }
  for (let h = 1; h < numHops - 1; h++) {
    if (!activeFlags[h] && activeFlags[h - 1] && activeFlags[h + 1]) {
      activeFlags[h] = 1;
    }
  }
  const durationSec = totalFrames / sampleRate;
  const getActiveSeconds = (startSec, endSec) => {
    if (endSec <= startSec) return 0;
    const i0 = Math.max(0, Math.floor(startSec / frameSec));
    const i1 = Math.min(numHops, Math.ceil(endSec / frameSec));
    let activeCount = 0;
    for (let i = i0; i < i1; i++) {
      if (activeFlags[i]) activeCount++;
    }
    return Number((activeCount * frameSec).toFixed(3));
  };
  const getActiveRatio = (startSec, endSec) => {
    const span = endSec - startSec;
    if (span <= 0.01) return 0;
    return Math.min(1, getActiveSeconds(startSec, endSec) / span);
  };
  const getMeanRms = (startSec, endSec) => {
    if (endSec <= startSec) return 0;
    const i0 = Math.max(0, Math.floor(startSec / frameSec));
    const i1 = Math.min(numHops, Math.ceil(endSec / frameSec));
    if (i1 <= i0) return 0;
    let sum = 0;
    for (let i = i0; i < i1; i++) sum += rmsArr[i];
    return sum / (i1 - i0);
  };
  return {
    frameSec,
    durationSec,
    p90,
    activeFlags,
    getActiveSeconds,
    getActiveRatio,
    getMeanRms
  };
}
function extractSingleVocalActivityMap(filePath, frameSec = 0.05, opts = {}) {
  if (!filePath || !fs5.existsSync(filePath)) return null;
  if (hasRiffWaveHeader(filePath)) {
    const buf = fs5.readFileSync(filePath);
    const riff = parseRiffWave(buf);
    if (riff) {
      return computeVocalActivityFromPcm(
        buf,
        riff.audioFormat,
        riff.numChannels,
        riff.sampleRate,
        riff.bitsPerSample,
        riff.dataOffset,
        riff.dataSize,
        frameSec,
        opts
      );
    }
  }
  const pcm = decodeAudioToMonoPcm16(filePath, 16e3);
  if (!pcm) return null;
  return computeVocalActivityFromPcm(pcm, 1, 1, 16e3, 16, 0, pcm.length, frameSec, opts);
}
function extractVocalActivityMap(filePath, frameSec = 0.05) {
  try {
    const primary = extractSingleVocalActivityMap(filePath, frameSec);
    if (!primary) return null;
    // Wet-Vocal Activity Rescue for pre-existing vocals_dry.* sessions:
    // If neural de-reverb silenced a sustained wet-reverbed singing passage (>= 0.6s)
    // that is clearly active in sibling vocals.wav / vocals.flac, union those sustained runs!
    const baseName = path6.basename(filePath || "").toLowerCase();
    if (baseName.startsWith("vocals_dry.")) {
      const dir = path6.dirname(filePath);
      const ext = path6.extname(filePath);
      for (const candExt of [ext, ".wav", ".flac"]) {
        const sibPath = path6.join(dir, `vocals${candExt}`);
        if (sibPath !== filePath && fs5.existsSync(sibPath)) {
          const wetMap = extractSingleVocalActivityMap(sibPath, frameSec);
          if (wetMap && wetMap.activeFlags.length > 0) {
            const len = Math.min(primary.activeFlags.length, wetMap.activeFlags.length);
            const minRunFrames = Math.max(4, Math.round(0.2 / frameSec));
            let runSt = -1;
            for (let i = 0; i <= len; i++) {
              const wetOnly = i < len && wetMap.activeFlags[i] === 1 && primary.activeFlags[i] === 0;
              if (wetOnly && runSt < 0) {
                runSt = i;
              } else if (!wetOnly && runSt >= 0) {
                if (i - runSt >= minRunFrames) {
                  for (let k = runSt; k < i; k++) primary.activeFlags[k] = 1;
                }
                runSt = -1;
              }
            }
          }
          break;
        }
      }
    }
    return primary;
  } catch {
    return null;
  }
}
function extractAudioWav(videoPath, outWavPath) {
  return new Promise((resolve, reject) => {
    const proc = spawn2(
      "ffmpeg",
      ["-y", "-threads", "0", "-i", videoPath, "-vn", "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", outWavPath],
      { windowsHide: true }
    );
    let errBuf = "";
    proc.stderr?.on("data", (d) => {
      errBuf += d.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0 && fs5.existsSync(outWavPath)) {
        resolve(outWavPath);
      } else {
        reject(new Error(`FFmpeg audio extract failed (${code}): ${errBuf.slice(-300)}`));
      }
    });
  });
}
function generateVideoThumb(videoPath, outJpgPath) {
  return new Promise((resolve) => {
    if (fs5.existsSync(outJpgPath)) return resolve(outJpgPath);
    const proc = spawn2(
      "ffmpeg",
      ["-y", "-ss", "00:00:02", "-i", videoPath, "-frames:v", "1", "-vf", "scale=480:-1", "-q:v", "4", outJpgPath],
      { windowsHide: true }
    );
    proc.on("error", () => resolve(null));
    proc.on("close", () => resolve(fs5.existsSync(outJpgPath) ? outJpgPath : null));
  });
}
var MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".ts": "video/mp2t",
  ".flv": "video/x-flv",
  ".wmv": "video/x-ms-wmv",
  ".mpg": "video/mpeg",
  ".mpeg": "video/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".mp3": "audio/mpeg",
  ".mp2": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".m4b": "audio/mp4",
  ".m4r": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/opus",
  ".weba": "audio/webm",
  ".wma": "audio/x-ms-wma",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
  ".aifc": "audio/aiff",
  ".mka": "audio/x-matroska",
  ".ac3": "audio/ac3",
  ".amr": "audio/amr",
  ".caf": "audio/x-caf",
  ".au": "audio/basic",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp"
};
function streamLocalMedia(req, res) {
  const filePath = String(req.query.path || "");
  if (!filePath || !fs5.existsSync(filePath)) {
    res.status(404).json({ error: "Media file not found" });
    return;
  }
  const stat = fs5.statSync(filePath);
  if (!stat.isFile()) {
    res.status(404).json({ error: "Media file not found" });
    return;
  }
  const fileSize = stat.size;
  const ext = path6.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || "application/octet-stream";
  const isAudioFile = ext === ".wav" || ext === ".mp3" || ext === ".flac" || ext === ".ogg" || ext === ".m4a" || ext === ".aac" || ext === ".opus";
  const isImageFile = ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp" || ext === ".gif" || ext === ".svg";
  const etag = `"${fileSize}-${Math.trunc(stat.mtimeMs)}"`;
  const reqOrigin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  const isLocalOrigin = reqOrigin === "null" || reqOrigin.startsWith("file://") || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(reqOrigin);
  const cacheHeaders = {
    ...isLocalOrigin ? { "Access-Control-Allow-Origin": reqOrigin, "Vary": "Origin" } : {},
    "Accept-Ranges": "bytes",
    "Cache-Control": isImageFile ? "private, max-age=3600" : "no-store",
    "ETag": etag
  };
  const rawRange = req.headers.range;
  const range = Array.isArray(rawRange) ? rawRange[0] : rawRange;
  if (range !== void 0) {
    if (fileSize === 0) {
      res.writeHead(416, {
        "Content-Range": "bytes */0",
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    const match = /^bytes=(\d*)-(\d*)$/i.exec(String(range).trim());
    if (!match) {
      res.writeHead(416, {
        "Content-Range": `bytes */${fileSize}`,
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    const [, startStr, endStr] = match;
    let start;
    let end;
    if (startStr === "" && endStr !== "") {
      const suffixLen = parseInt(endStr, 10);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.writeHead(416, {
          "Content-Range": `bytes */${fileSize}`,
          "Accept-Ranges": "bytes"
        });
        res.end();
        return;
      }
      start = Math.max(0, fileSize - suffixLen);
      end = fileSize - 1;
    } else if (startStr !== "") {
      start = parseInt(startStr, 10);
      // Cap open-ended Range chunks to 2MB for both audio & video so Chromium finishes each 206 immediately
      // and never starves the 6-socket HTTP/1.1 pool when multiple stems + video layers are mounted!
      const defaultSpan = Math.min(start + 2 * 1024 * 1024 - 1, fileSize - 1);
      const rawEnd = endStr !== "" ? parseInt(endStr, 10) : defaultSpan;
      end = Math.min(rawEnd, fileSize - 1);
    } else {
      res.writeHead(416, {
        "Content-Range": `bytes */${fileSize}`,
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || start > end) {
      res.writeHead(416, {
        "Content-Range": `bytes */${fileSize}`,
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...cacheHeaders,
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Content-Length": chunkSize,
      "Content-Type": contentType
    });
    const stream = fs5.createReadStream(filePath, { start, end, highWaterMark: 256 * 1024 });
    res.on("close", () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on("error", () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  } else {
    res.writeHead(200, {
      ...cacheHeaders,
      "Content-Length": fileSize,
      "Content-Type": contentType
    });
    if (fileSize === 0) {
      res.end();
      return;
    }
    const stream = fs5.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    res.on("close", () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on("error", () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  }
}

export {
  VIDEO_EXTENSIONS,
  ensureFfmpegPath,
  extractAudioWav,
  extractSingleVocalActivityMap,
  extractVocalActivityMap,
  extractWavPeaks,
  generateVideoThumb,
  hashFilePath,
  inspectBatchMediaFiles,
  probeMediaMeta,
  scanVideoFilesRecursive,
  streamLocalMedia
};
