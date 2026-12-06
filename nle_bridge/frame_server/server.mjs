/**
 * Karamax Studio — Native NLE Frame Server (Phase 2)
 *
 * Serves pixel-perfect WYSIWYG transparent RGBA karaoke frames directly to
 * Adobe Premiere Pro, After Effects, and Media Encoder via `KaramaxImporter.prm`
 * over a zero-overhead Windows Named Pipe (`\\.\pipe\KaramaxFrameBridge_v1`).
 *
 * Uses the EXACT `karaokeCanvasEngine.js` rendered through Skia (`@napi-rs/canvas`),
 * guaranteeing 100% visual parity with Karamax Studio's live preview!
 *
 * Binary Protocol (Little-Endian):
 *   Request:
 *     [0..3]   uint32  magic       = 0x51524D4B ('KMRQ')
 *     [4..7]   uint32  cmd         = 1 (RENDER_FRAME) | 2 (PING) | 3 (INVALIDATE) | 4 (SHUTDOWN)
 *     [8..11]  uint32  reqWidth
 *     [12..15] uint32  reqHeight
 *     [16..23] float64 timeSec
 *     [24..31] uint64  mtimeMs     (file mtime in ms; triggers instant hot-reload on change)
 *     [32..35] uint32  pathLen     (UTF-8 byte length of kmx file path)
 *     [36..]   bytes   pathUtf8
 *
 *   Response:
 *     [0..3]   uint32  magic       = 0x53524D4B ('KMRS')
 *     [4..7]   uint32  status      = 0 (OK_RGBA_BAND) | 1 (OK_EMPTY_FRAME) | 2 (ERR)
 *     [8..11]  uint32  width
 *     [12..15] uint32  height
 *     [16..19] uint32  bandY       (first non-empty top-down row index)
 *     [20..23] uint32  bandH       (number of rows in payload; 0 when status == OK_EMPTY_FRAME)
 *     [24..27] uint32  payloadLen  (width * bandH * 4 bytes, tight RGBA straight alpha)
 *     [28..31] uint32  reserved    (0)
 *     [32..]   bytes   rgbaBandPixels
 */

import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { createCanvas, GlobalFonts, Path2D as SkiaPath2D } from "@napi-rs/canvas";

// Expose Skia's Path2D & OffscreenCanvas globally so `karaokeCanvasEngine.js` vector countdown icons
// and zero-banding `destination-in` silky feathered sweep work identically to Chromium!
if (typeof globalThis.Path2D === "undefined" && SkiaPath2D) {
  globalThis.Path2D = SkiaPath2D;
}
if (typeof globalThis.OffscreenCanvas === "undefined") {
  globalThis.OffscreenCanvas = class SkiaOffscreenCanvas {
    constructor(w, h) {
      return createCanvas(Math.max(1, Math.round(w || 1)), Math.max(1, Math.round(h || 1)));
    }
  };
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..", "..");

const engineUrl = pathToFileURL(
  path.join(APP_ROOT, "out", "renderer", "assets", "karaokeCanvasEngine.js")
).href;
const kmxFormatUrl = pathToFileURL(
  path.join(APP_ROOT, "out", "server", "nle", "kmxFormat.mjs")
).href;

const { drawKaraokeFrame, scheduleCanvasSlots } = await import(engineUrl);
const { parseKmxContent } = await import(kmxFormatUrl);

const PIPE_NAME = process.env.KARAMAX_FRAME_PIPE || "\\\\.\\pipe\\KaramaxFrameBridge_v1";
const REQ_MAGIC = 0x51524d4b; // 'KMRQ'
const RES_MAGIC = 0x53524d4b; // 'KMRS'
const CMD_RENDER = 1;
const CMD_PING = 2;
const CMD_INVALIDATE = 3;
const CMD_SHUTDOWN = 4;

const STATUS_OK_BAND = 0;
const STATUS_OK_EMPTY = 1;
const STATUS_ERR = 2;

const IDLE_EXIT_MS = Number(process.env.KARAMAX_IDLE_EXIT_MS || 5 * 60 * 1000);
const MAX_FRAME_CACHE_BYTES = Number(process.env.KARAMAX_CACHE_MB || 512) * 1024 * 1024;
const LOG_PATH = path.join(os.tmpdir(), "karamax_frame_server.log");
const loggedResKeys = new Set();

function logInfo(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    fs.appendFileSync(LOG_PATH, line, "utf8");
  } catch {
    // ignore log failures
  }
  if (process.env.KARAMAX_DEBUG_LOG === "1") {
    process.stdout.write(line);
  }
}

// ---------------------------------------------------------------------------
// Font Discovery: Register bundled app fonts + Windows user fonts into Skia
// ---------------------------------------------------------------------------
function registerAllFonts() {
  const fontDirs = [
    path.join(APP_ROOT, "out", "public", "fonts"),
    path.join(APP_ROOT, "public", "fonts"),
    path.join(process.env.APPDATA || "", "KaraStudioAI_Data", "fonts"),
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts")
  ];
  let added = 0;
  for (const dir of fontDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!/\.(ttf|otf|ttc|woff2?)$/i.test(ent.name)) continue;
      const fp = path.join(dir, ent.name);
      try {
        GlobalFonts.registerFromPath(fp);
        added++;
      } catch {
        // skip invalid font file
      }
    }
  }
  logInfo(`Fonts registered: +${added} custom/user fonts (total families: ${GlobalFonts.families.length})`);
}

// ---------------------------------------------------------------------------
// Loaded .kmx Document Cache (auto hot-reload on mtime change)
// ---------------------------------------------------------------------------
const docCache = new Map(); // normPath -> { mtimeMs, doc, slotSchedule, activeIntervals, alwaysVisible }

function computeActiveIntervals(doc) {
  const style = doc.style || {};
  const decor = style.decoration || style.karamaxConfig?.decoration || {};
  const hasAlwaysOnOverlay = Boolean(
    style.watermarkText ||
      style.showWatermark ||
      decor.progressBarEnabled ||
      decor.timecodeEnabled ||
      decor.spectrumEnabled
  );
  if (hasAlwaysOnOverlay) {
    return { alwaysVisible: true, intervals: [] };
  }

  const intervals = [];
  // Intro card window
  if (style.showIntroCard !== false && (style.introCardTitle || doc.meta?.title)) {
    const introDur = Math.max(2.5, Number(style.introCardDuration) || 5.0);
    intervals.push([0, introDur + 1.0]);
  }

  const lines = doc.lyricsLines || [];
  const lead = Math.max(1.5, Number(style.countdownLeadTime) || 3.5) + 1.2;
  const hold = 1.2;
  for (const ln of lines) {
    if (!ln || ln.hasTiming === false) continue;
    const st = Math.max(0, (Number(ln.startTime) || 0) - lead);
    const et = (Number(ln.endTime) || st) + hold;
    intervals.push([st, et]);
  }
  if (intervals.length === 0) return { alwaysVisible: false, intervals: [] };

  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const prev = merged[merged.length - 1];
    if (intervals[i][0] <= prev[1] + 0.15) {
      prev[1] = Math.max(prev[1], intervals[i][1]);
    } else {
      merged.push(intervals[i]);
    }
  }
  return { alwaysVisible: false, intervals: merged };
}

function isTimePotentiallyActive(entry, effT) {
  if (entry.alwaysVisible) return true;
  const ivs = entry.activeIntervals;
  let lo = 0;
  let hi = ivs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = ivs[mid];
    if (effT < a) hi = mid - 1;
    else if (effT > b) lo = mid + 1;
    else return true;
  }
  return false;
}

function loadKmxEntry(kmxPath, clientMtimeMs) {
  const normKey = path.resolve(kmxPath).toLowerCase();
  let diskMtime = Number(clientMtimeMs) || 0;
  if (diskMtime <= 0) {
    try {
      diskMtime = Math.round(fs.statSync(kmxPath).mtimeMs);
    } catch {
      diskMtime = 0;
    }
  }
  const existing = docCache.get(normKey);
  if (existing && existing.mtimeMs === diskMtime) {
    return existing;
  }
  // File changed or newly opened -> reload & purge stale frames for this file!
  if (existing) {
    purgeFramesForDoc(normKey);
    logInfo(`Hot-reloaded .kmx: ${kmxPath} (mtime ${existing.mtimeMs} -> ${diskMtime})`);
  }
  const raw = fs.readFileSync(kmxPath, "utf8");
  const doc = parseKmxContent(raw);
  const timedLines = (doc.lyricsLines || []).filter((l) => l && l.hasTiming !== false);
  const slotSchedule = scheduleCanvasSlots(timedLines, doc.style || {});
  const act = computeActiveIntervals(doc);
  const entry = {
    normKey,
    kmxPath,
    mtimeMs: diskMtime,
    doc,
    slotSchedule,
    alwaysVisible: act.alwaysVisible,
    activeIntervals: act.intervals
  };
  docCache.set(normKey, entry);
  return entry;
}

// ---------------------------------------------------------------------------
// Reusable Skia Canvas Pool (keyed by "WxH") + Tight Band LRU Frame Cache
// ---------------------------------------------------------------------------
const canvasPool = new Map(); // "WxH" -> { canvas, ctx, lastDirtyY0, lastDirtyH }

function getCanvasForSize(w, h) {
  const key = `${w}x${h}`;
  let pair = canvasPool.get(key);
  if (!pair) {
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    pair = { canvas, ctx, lastDirtyY0: 0, lastDirtyH: 0 };
    canvasPool.set(key, pair);
    if (canvasPool.size > 6) {
      const oldest = canvasPool.keys().next().value;
      canvasPool.delete(oldest);
    }
  }
  return pair;
}

const frameCache = new Map(); // cacheKey -> { status, width, height, bandY, bandH, rgbaBand, bytes, docKey }
let frameCacheBytes = 0;

function purgeFramesForDoc(normDocKey) {
  for (const [k, v] of frameCache.entries()) {
    if (v.docKey === normDocKey) {
      frameCacheBytes -= v.bytes;
      frameCache.delete(k);
    }
  }
}

function putFrameCache(cacheKey, item) {
  const prev = frameCache.get(cacheKey);
  if (prev) {
    frameCacheBytes -= prev.bytes;
    frameCache.delete(cacheKey);
  }
  while (frameCacheBytes + item.bytes > MAX_FRAME_CACHE_BYTES && frameCache.size > 0) {
    const oldestKey = frameCache.keys().next().value;
    const oldest = frameCache.get(oldestKey);
    frameCacheBytes -= oldest.bytes;
    frameCache.delete(oldestKey);
  }
  if (item.bytes <= MAX_FRAME_CACHE_BYTES) {
    frameCache.set(cacheKey, item);
    frameCacheBytes += item.bytes;
  }
}

function getFrameCache(cacheKey) {
  const hit = frameCache.get(cacheKey);
  if (!hit) return null;
  // Refresh LRU order
  frameCache.delete(cacheKey);
  frameCache.set(cacheKey, hit);
  return hit;
}

/**
 * Find the tight vertical bounding band [y0, y1] containing any pixel with alpha > 0.
 * Checks alpha channel via Uint32Array word scan (~0.25ms for 1920x1080!).
 */
function findNonEmptyVerticalBand(rgbaUint8, width, height) {
  const u32 = new Uint32Array(rgbaUint8.buffer, rgbaUint8.byteOffset, width * height);
  let top = -1;
  let bottom = -1;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if ((u32[rowOff + x] & 0xff000000) !== 0) {
        top = y;
        break;
      }
    }
    if (top >= 0) break;
  }
  if (top < 0) return null;

  for (let y = height - 1; y >= top; y--) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if ((u32[rowOff + x] & 0xff000000) !== 0) {
        bottom = y;
        break;
      }
    }
    if (bottom >= 0) break;
  }
  return { bandY: top, bandH: bottom - top + 1 };
}

function renderFrameForRequest(kmxPath, clientMtimeMs, timeSec, reqWidth, reqHeight) {
  const entry = loadKmxEntry(kmxPath, clientMtimeMs);
  const doc = entry.doc;
  const W = Math.max(16, Math.min(7680, Math.round(reqWidth || doc.meta.width || 1920)));
  const H = Math.max(16, Math.min(4320, Math.round(reqHeight || doc.meta.height || 1080)));
  const resLogKey = `${entry.normKey}|${W}x${H}`;
  if (!loggedResKeys.has(resLogKey)) {
    loggedResKeys.add(resLogKey);
    logInfo(`Serving .kmx frames at ${W}x${H} (doc meta: ${doc.meta.width}x${doc.meta.height}) for ${path.basename(kmxPath)}`);
  }
  const safeT = Math.max(0, Number(timeSec) || 0);
  const syncOffsetMs = Number(doc.meta?.syncOffsetMs || 0);
  const effT = Math.max(0, safeT - syncOffsetMs / 1000);

  // Quantize cache key to 1ms precision (exact frame identity across 24/25/30/50/60fps)
  const timeMs = Math.round(safeT * 1000);
  const cacheKey = `${entry.normKey}|${entry.mtimeMs}|${W}x${H}|${timeMs}`;
  const cached = getFrameCache(cacheKey);
  if (cached) return cached;

  // Fast empty-frame skip during pure instrumental gaps (< 0.05ms!)
  if (!isTimePotentiallyActive(entry, effT)) {
    const emptyRes = {
      status: STATUS_OK_EMPTY,
      width: W,
      height: H,
      bandY: 0,
      bandH: 0,
      rgbaBand: Buffer.alloc(0),
      bytes: 64,
      docKey: entry.normKey
    };
    putFrameCache(cacheKey, emptyRes);
    return emptyRes;
  }

  const pair = getCanvasForSize(W, H);
  const { ctx } = pair;
  if (pair.lastDirtyH > 0) {
    ctx.clearRect(0, pair.lastDirtyY0, W, pair.lastDirtyH);
    pair.lastDirtyY0 = 0;
    pair.lastDirtyH = 0;
  }

  const bounds = drawKaraokeFrame(
    ctx,
    {
      lyricsLines: doc.lyricsLines,
      subtitleStyle: doc.style,
      syncOffsetMs,
      duration: doc.meta.durationSec
    },
    safeT,
    W,
    H,
    {
      noBg: true,
      alphaMode: true,
      transparent: true,
      isExport: false,
      durationSec: doc.meta.durationSec,
      syncOffsetMs,
      slotSchedule: entry.slotSchedule
    }
  );

  if (bounds && bounds.empty) {
    const emptyRes = {
      status: STATUS_OK_EMPTY,
      width: W,
      height: H,
      bandY: 0,
      bandH: 0,
      rgbaBand: Buffer.alloc(0),
      bytes: 64,
      docKey: entry.normKey
    };
    putFrameCache(cacheKey, emptyRes);
    return emptyRes;
  }

  // Tight-band readback: only pull the active vertical slice from Skia instead of all 1080 rows (~2.2x faster!)
  const readY0 = bounds && Number.isFinite(bounds.dirtyMinY) ? Math.max(0, Math.min(H - 1, bounds.dirtyMinY | 0)) : 0;
  const readY1 = bounds && Number.isFinite(bounds.dirtyMaxY) ? Math.max(readY0 + 1, Math.min(H, Math.ceil(bounds.dirtyMaxY))) : H;
  const readH = readY1 - readY0;
  pair.lastDirtyY0 = readY0;
  pair.lastDirtyH = readH;

  const imgData = ctx.getImageData(0, readY0, W, readH);
  const band = findNonEmptyVerticalBand(imgData.data, W, readH);
  if (!band) {
    const emptyRes = {
      status: STATUS_OK_EMPTY,
      width: W,
      height: H,
      bandY: 0,
      bandH: 0,
      rgbaBand: Buffer.alloc(0),
      bytes: 64,
      docKey: entry.normKey
    };
    putFrameCache(cacheKey, emptyRes);
    return emptyRes;
  }

  const absBandY = readY0 + band.bandY;
  const startByte = band.bandY * W * 4;
  const byteLen = band.bandH * W * 4;
  // Copy only the active non-empty rows (typically ~25% of frame height = 4x faster IPC & 4x smaller cache!)
  const bandBuf = Buffer.from(imgData.data.buffer, imgData.data.byteOffset + startByte, byteLen);
  const copiedBuf = Buffer.allocUnsafe(byteLen);
  bandBuf.copy(copiedBuf);

  const res = {
    status: STATUS_OK_BAND,
    width: W,
    height: H,
    bandY: absBandY,
    bandH: band.bandH,
    rgbaBand: copiedBuf,
    bytes: byteLen + 64,
    docKey: entry.normKey
  };
  putFrameCache(cacheKey, res);
  return res;
}

// ---------------------------------------------------------------------------
// Binary Named Pipe Server (zero-concat corked header+payload writes)
// ---------------------------------------------------------------------------
function sendResponse(socket, status, width = 0, height = 0, bandY = 0, bandH = 0, payload = null) {
  const payloadLen = payload ? payload.length : 0;
  const hdr = Buffer.allocUnsafe(32);
  hdr.writeUInt32LE(RES_MAGIC, 0);
  hdr.writeUInt32LE(status, 4);
  hdr.writeUInt32LE(width, 8);
  hdr.writeUInt32LE(height, 12);
  hdr.writeUInt32LE(bandY, 16);
  hdr.writeUInt32LE(bandH, 20);
  hdr.writeUInt32LE(payloadLen, 24);
  hdr.writeUInt32LE(0, 28);
  if (payloadLen > 0) {
    socket.cork();
    socket.write(hdr);
    socket.write(payload);
    socket.uncork();
  } else {
    socket.write(hdr);
  }
}

let lastActivityTs = Date.now();
let activeConnections = 0;

function handleBinaryMessage(socket, msgBuf) {
  lastActivityTs = Date.now();
  const cmd = msgBuf.readUInt32LE(4);
  if (cmd === CMD_PING) {
    sendResponse(socket, STATUS_OK_EMPTY, 0, 0, 0, 0);
    return;
  }
  if (cmd === CMD_SHUTDOWN) {
    sendResponse(socket, STATUS_OK_EMPTY, 0, 0, 0, 0);
    setTimeout(() => process.exit(0), 100);
    return;
  }

  const reqW = msgBuf.readUInt32LE(8);
  const reqH = msgBuf.readUInt32LE(12);
  const timeSec = msgBuf.readDoubleLE(16);
  const mtimeMs = Number(msgBuf.readBigUInt64LE(24));
  const pathLen = msgBuf.readUInt32LE(32);
  const kmxPath = msgBuf.subarray(36, 36 + pathLen).toString("utf8");

  if (cmd === CMD_INVALIDATE) {
    if (kmxPath) {
      const normKey = path.resolve(kmxPath).toLowerCase();
      docCache.delete(normKey);
      purgeFramesForDoc(normKey);
    } else {
      docCache.clear();
      frameCache.clear();
      frameCacheBytes = 0;
    }
    sendResponse(socket, STATUS_OK_EMPTY, 0, 0, 0, 0);
    return;
  }

  if (cmd === CMD_RENDER) {
    try {
      const res = renderFrameForRequest(kmxPath, mtimeMs, timeSec, reqW, reqH);
      sendResponse(socket, res.status, res.width, res.height, res.bandY, res.bandH, res.rgbaBand);
    } catch (err) {
      logInfo(`Render error for ${kmxPath} @ ${timeSec.toFixed(3)}s: ${err instanceof Error ? err.message : String(err)}`);
      sendResponse(socket, STATUS_ERR, 0, 0, 0, 0);
    }
    return;
  }

  sendResponse(socket, STATUS_ERR, 0, 0, 0, 0);
}

registerAllFonts();

const server = net.createServer((socket) => {
  activeConnections++;
  lastActivityTs = Date.now();
  let rxBuf = Buffer.alloc(0);

  socket.on("data", (chunk) => {
    rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
    while (rxBuf.length >= 36) {
      const magic = rxBuf.readUInt32LE(0);
      if (magic !== REQ_MAGIC) {
        logInfo(`Invalid magic 0x${magic.toString(16)}; closing client.`);
        socket.destroy();
        return;
      }
      const pathLen = rxBuf.readUInt32LE(32);
      if (pathLen > 65536) {
        socket.destroy();
        return;
      }
      const totalLen = 36 + pathLen;
      if (rxBuf.length < totalLen) break;
      const msg = rxBuf.subarray(0, totalLen);
      rxBuf = rxBuf.subarray(totalLen);
      handleBinaryMessage(socket, msg);
    }
  });

  socket.on("error", () => {});
  socket.on("close", () => {
    activeConnections = Math.max(0, activeConnections - 1);
  });
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    logInfo(`Pipe ${PIPE_NAME} already active (another instance is running). Exiting cleanly.`);
    process.exit(0);
  }
  logInfo(`Server error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

server.listen(PIPE_NAME, () => {
  logInfo(`Karamax Frame Server listening on ${PIPE_NAME} (PID ${process.pid})`);
});

if (IDLE_EXIT_MS > 0) {
  const idleTimer = setInterval(() => {
    if (activeConnections === 0 && Date.now() - lastActivityTs >= IDLE_EXIT_MS) {
      logInfo("Idle timeout reached; shutting down cleanly.");
      server.close(() => process.exit(0));
    }
  }, 15000);
  idleTimer.unref();
}
