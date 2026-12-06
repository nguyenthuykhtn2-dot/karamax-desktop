import fs from "fs";
import path from "path";

export const KMX_SCHEMA_VERSION = 1;
export const KMX_MAGIC = "KARAMAX_KMX_V1";

function safeNum(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function evenDim(v, fallback) {
  const n = Math.round(safeNum(v, fallback));
  if (n < 64) return fallback;
  return Math.max(64, Math.min(7680, Math.round(n / 2) * 2));
}

function inferDurationSec(lines, explicitDur) {
  const d = safeNum(explicitDur, 0);
  let maxEnd = 0;
  if (Array.isArray(lines)) {
    for (const ln of lines) {
      const et = safeNum(ln?.endTime, 0);
      if (et > maxEnd) maxEnd = et;
    }
  }
  const best = Math.max(d, maxEnd > 0 ? maxEnd + 2.0 : 0);
  return Number(Math.max(1.0, best).toFixed(3));
}

/**
 * Serialize a Karamax Studio project / subtitle set into the native `.kmx` JSON format.
 *
 * IMPORTANT: `magic`, `kmxVersion`, and `meta` (`width`, `height`, `fps`, `durationSec`)
 * are intentionally serialized FIRST in the root object so native C++ importers
 * (`KaramaxImporter.prm`) can parse header metadata in <0.1ms from the first ~512 bytes.
 */
export function buildKmxObject({
  lines = [],
  subtitleStyle = {},
  songTitle = "",
  width = 1920,
  height = 1080,
  fps = 60,
  durationSec = 0,
  syncOffsetMs = 0,
  media = {}
} = {}) {
  const cleanLines = (Array.isArray(lines) ? lines : [])
    .filter((ln) => ln && typeof ln.text === "string" && ln.text.trim().length > 0)
    .map((ln, idx) => {
      const st = Number(safeNum(ln.startTime, 0).toFixed(3));
      const et = Number(Math.max(st + 0.05, safeNum(ln.endTime, st + 1.5)).toFixed(3));
      const rawSyls = Array.isArray(ln.syllables) ? ln.syllables : [];
      const syllables = rawSyls
        .filter((s) => s && typeof s.text === "string" && s.text.length > 0)
        .map((s) => {
          const sSt = Number(safeNum(s.startTime, st).toFixed(3));
          const sEt = Number(Math.max(sSt + 0.02, safeNum(s.endTime, sSt + 0.1)).toFixed(3));
          const sylPh = String(s.phoneticText || s.phonetic || "").trim();
          return {
            text: String(s.text),
            startTime: sSt,
            endTime: sEt,
            durationCs: Math.max(2, Math.round((sEt - sSt) * 100)),
            ...(sylPh ? { phoneticText: sylPh, phonetic: sylPh } : {})
          };
        });
      const linePh = String(ln.phoneticText || ln.phonetic || "").trim();
      return {
        lineIndex: idx + 1,
        role: ln.role || "Nam",
        ...(ln.actorName ? { actorName: String(ln.actorName) } : {}),
        text: ln.text.trim(),
        startTime: st,
        endTime: et,
        hasTiming: ln.hasTiming !== false,
        syllables,
        ...(linePh ? { phoneticText: linePh, phonetic: linePh } : {}),
        ...(ln.isSectionBreak ? { isSectionBreak: true } : {})
      };
    });

  const resolvedWidth = evenDim(width, 1920);
  const resolvedHeight = evenDim(height, 1080);
  const rawFps = safeNum(fps, 60);
  const resolvedFps = rawFps === 24 || rawFps === 25 || rawFps === 30 || rawFps === 50 || rawFps === 60
    ? rawFps
    : rawFps > 45
      ? 60
      : 30;
  const resolvedDuration = inferDurationSec(cleanLines, durationSec);

  return {
    magic: KMX_MAGIC,
    kmxVersion: KMX_SCHEMA_VERSION,
    meta: {
      width: resolvedWidth,
      height: resolvedHeight,
      fps: resolvedFps,
      durationSec: resolvedDuration,
      syncOffsetMs: Math.round(safeNum(syncOffsetMs, 0)),
      title: String(songTitle || subtitleStyle?.introCardTitle || "Karamax Karaoke").trim(),
      lineCount: cleanLines.length,
      updatedAt: new Date().toISOString()
    },
    style: subtitleStyle && typeof subtitleStyle === "object" ? subtitleStyle : {},
    media: {
      ...(media?.instrumentalPath ? { instrumentalPath: String(media.instrumentalPath) } : {}),
      ...(media?.vocalsPath ? { vocalsPath: String(media.vocalsPath) } : {}),
      ...(media?.videoPath ? { videoPath: String(media.videoPath) } : {}),
      ...(media?.backgroundVideoPath ? { backgroundVideoPath: String(media.backgroundVideoPath) } : {}),
      ...(Number.isFinite(Number(media?.pitchShift)) ? { pitchShift: Number(media.pitchShift) } : {})
    },
    lyricsLines: cleanLines
  };
}

export function serializeKmxContent(opts) {
  return JSON.stringify(buildKmxObject(opts), null, 2);
}

export function writeKmxFile(targetPath, opts) {
  const absPath = path.resolve(String(targetPath));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const content = serializeKmxContent(opts);
  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    try {
      fs.renameSync(tmpPath, absPath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      fs.writeFileSync(absPath, content, "utf8");
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    if (err && (err.code === "EPERM" || err.code === "EBUSY" || err.code === "EACCES")) {
      throw new Error(
        `Không thể ghi đè tệp "${path.basename(absPath)}" vì tệp đang bị ứng dụng khác khóa độc quyền. Hãy lưu sang tên khác hoặc đóng tệp đó rồi thử lại.`
      );
    }
    throw err;
  }
  const stat = fs.statSync(absPath);
  return {
    kmxPath: absPath,
    sizeBytes: stat.size,
    mtimeMs: Math.round(stat.mtimeMs)
  };
}

export function parseKmxContent(rawText) {
  const parsed = JSON.parse(String(rawText || ""));
  if (!parsed || (parsed.magic !== KMX_MAGIC && !Array.isArray(parsed.lyricsLines))) {
    throw new Error("Tệp .kmx không hợp lệ hoặc bị hỏng.");
  }
  const meta = parsed.meta || {};
  return {
    magic: KMX_MAGIC,
    kmxVersion: Number(parsed.kmxVersion) || 1,
    meta: {
      width: evenDim(meta.width, 1920),
      height: evenDim(meta.height, 1080),
      fps: safeNum(meta.fps, 60) > 0 ? safeNum(meta.fps, 60) : 60,
      durationSec: inferDurationSec(parsed.lyricsLines, meta.durationSec),
      syncOffsetMs: safeNum(meta.syncOffsetMs, 0),
      title: String(meta.title || ""),
      lineCount: Array.isArray(parsed.lyricsLines) ? parsed.lyricsLines.length : 0
    },
    style: parsed.style && typeof parsed.style === "object" ? parsed.style : {},
    media: parsed.media && typeof parsed.media === "object" ? parsed.media : {},
    lyricsLines: Array.isArray(parsed.lyricsLines) ? parsed.lyricsLines : []
  };
}

export function readKmxFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  return parseKmxContent(raw);
}
