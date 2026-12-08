/**
 * KaraStudio AI — 3-Tier WebCodecs / Fast Path / image2pipe Streaming Exporter (Phase 6 / Area 4b)
 *
 * Cascade order:
 *   Tier 1: WebCodecs `VideoEncoder` (Annex-B H.264 / HEVC -> FFmpeg `-c:v copy`)
 *   Tier 2: Fast Path transparent PNG overlay (`noBg: true`, `EXP_PAR = 4` -> FFmpeg `overlay`)
 *   Tier 3: `image2pipe` fallback (JPEG 0.97 or PNG for alpha -> FFmpeg HW/CPU encode)
 *
 * Streams binary chunks over HTTP POST `/api/export/stream/chunk/:sessionId` with
 * sequential backpressure. On Tier 1 codec failure (not user abort), cleanly aborts
 * the failed server session and transparently falls back to Tier 2 or Tier 3.
 */

import { drawKaraokeFrame, scheduleCanvasSlots } from "./karaokeCanvasEngine.js";
import { createVideoFrameReader } from "./vdec.js";

const ANNEXB_BATCH_BYTES = 2 * 1024 * 1024; // 2 MB chunk upload threshold
const MAX_ENCODE_QUEUE = 3;

function even(n) {
  return Math.max(2, Math.round((Number(n) || 2) / 2) * 2);
}

function defaultBitrateKbps(width, height, fps, codec) {
  const px = width * height;
  const fpsScale = fps > 35 ? 1.45 : 1.0;
  const hevcScale = codec === "hevc" ? 0.72 : 1.0;
  let base = 8000;
  if (px >= 3840 * 2160 * 0.9) base = 22000;
  else if (px >= 2560 * 1440 * 0.9) base = 14000;
  else if (px <= 1280 * 720 * 1.05) base = 5000;
  return Math.round(base * fpsScale * hevcScale);
}

function normalizeCodecFamily(codec) {
  const c = String(codec || "h264").toLowerCase();
  if (c.includes("hevc") || c.includes("265") || c === "hvc1") return "hevc";
  return "h264";
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error(`canvas.toBlob(${type}) returned null`));
        else resolve(blob);
      },
      type,
      quality
    );
  });
}

function createAbortError(message = "Export cancelled by user") {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isAbortError(err, signal) {
  return Boolean(signal?.aborted || err?.name === "AbortError");
}

function getDefaultParallelism(fallback = 4) {
  const cores = typeof navigator !== "undefined" ? Number(navigator.hardwareConcurrency) || 4 : 4;
  return Math.max(1, Math.min(8, cores >= 8 ? 6 : fallback));
}

/**
 * Probe whether WebCodecs `VideoEncoder` supports hardware (or optional software)
 * Annex-B encoding for the requested resolution, fps, and codec family.
 */
export async function canUseWebCodecsEncoder({
  width = 1920,
  height = 1080,
  fps = 30,
  codec = "h264",
  bitrateKbps = 0,
  allowSoftware = false
} = {}) {
  const family = normalizeCodecFamily(codec);
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return { supported: false, config: null, codec: family, hw: false };
  }

  const w = even(width);
  const h = even(height);
  const rate = Math.max(1, Math.round(Number(fps) || 30));
  const kbps = bitrateKbps > 0 ? Math.round(bitrateKbps) : defaultBitrateKbps(w, h, rate, family);
  const px = w * h;
  const isHigh4k = px * rate > 3840 * 2160 * 30 * 1.01;
  const avcLevel =
    px > 2560 * 1440
      ? isHigh4k
        ? "34"
        : "33"
      : px > 1920 * 1080
        ? "32"
        : px > 1280 * 720
          ? "2a"
          : "1f";

  const codecCandidates =
    family === "hevc"
      ? [
          {
            codec: px > 1920 * 1080 ? "hvc1.1.6.L153.B0" : "hvc1.1.6.L123.B0",
            hevc: { format: "annexb" }
          }
        ]
      : [
          { codec: `avc1.6400${avcLevel}`, avc: { format: "annexb" } },
          { codec: `avc1.4d00${avcLevel}`, avc: { format: "annexb" } }
        ];

  const hwModes = allowSoftware ? ["prefer-hardware", "no-preference"] : ["prefer-hardware"];

  for (const hwMode of hwModes) {
    for (const candidate of codecCandidates) {
      const cfg = {
        width: w,
        height: h,
        bitrate: kbps * 1000,
        bitrateMode: "variable",
        framerate: rate,
        latencyMode: "quality",
        hardwareAcceleration: hwMode,
        ...candidate
      };
      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res && res.supported) {
          return {
            supported: true,
            config: cfg,
            codec: family,
            hw: hwMode === "prefer-hardware"
          };
        }
      } catch {
        // Try next candidate
      }
    }
  }

  return { supported: false, config: null, codec: family, hw: false };
}

async function postJson(url, payload, signal) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status} on ${url}`);
  }
  return data;
}

async function postBinaryChunk(apiBase, sessionId, bytes, signal) {
  const res = await fetch(`${apiBase}/api/export/stream/chunk/${encodeURIComponent(sessionId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes,
    signal
  });
  if (!res.ok) {
    let msg = `Chunk upload failed (${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson?.error) msg = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
}

async function abortServerSession(apiBase, sessionId) {
  if (!sessionId) return;
  try {
    await fetch(`${apiBase}/api/export/stream/abort/${encodeURIComponent(sessionId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
  } catch {
    // Best-effort abort cleanup
  }
}

function concatChunks(chunks, totalBytes) {
  const out = new Uint8Array(totalBytes);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

async function loadOptionalImage(url) {
  if (!url || typeof Image === "undefined") return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/**
 * Run the 3-tier Canvas 2D WYSIWYG streaming export cascade against `/api/export/stream/*`.
 */
export async function exportKaraokeCanvasStream({
  apiBase = "http://127.0.0.1:3008",
  state = {},
  videoUrl = null,
  durationSec = 0,
  width = 1920,
  height = 1080,
  fps = 30,
  codec = "h264",
  alphaMode = false,
  chromaKeyHex = null,
  canFastPath = false,
  audioOpts = {},
  onProgress = null,
  signal = null
} = {}) {
  const baseUrl = String(apiBase || "").replace(/\/+$/, "");
  const W = even(width);
  const H = even(height);
  const rate = Math.max(1, Math.round(Number(fps) || 30));
  const dur = Math.max(0.5, Number(durationSec) || Number(state?.duration) || 10);
  const totalFrames = Math.max(1, Math.ceil(dur * rate));
  const family = normalizeCodecFamily(codec);
  const isAlpha = Boolean(alphaMode);
  const hasChroma = Boolean(!isAlpha && chromaKeyHex);

  const report = (patch) => {
    if (typeof onProgress === "function") {
      try {
        onProgress(patch);
      } catch {
        // ignore observer errors
      }
    }
  };

  if (signal?.aborted) throw createAbortError();

  // Preload optional watermark & custom countdown images once across cascade retries
  const style = state?.style || state?.subtitleStyle || {};
  const rawVideoScalePct = Number(style?.karamax?.basic?.videoScalePct ?? audioOpts?.videoScalePct);
  const videoScalePct = Number.isFinite(rawVideoScalePct) && rawVideoScalePct > 0
    ? Math.max(10, Math.min(400, Math.round(rawVideoScalePct)))
    : 100;
  const rawOffX = Number(style?.karamax?.basic?.videoOffsetXPct ?? audioOpts?.videoOffsetXPct);
  const rawOffY = Number(style?.karamax?.basic?.videoOffsetYPct ?? audioOpts?.videoOffsetYPct);
  const videoOffsetXPct = Number.isFinite(rawOffX) ? Math.max(-150, Math.min(150, rawOffX)) : 0;
  const videoOffsetYPct = Number.isFinite(rawOffY) ? Math.max(-150, Math.min(150, rawOffY)) : 0;
  const resolvedBgFit = audioOpts?.bgFit || "contain";
  const decor = style?.karamax?.decoration || {};
  const wmUrl = decor.watermarkImagePath
    ? `${baseUrl}/api/media/stream?path=${encodeURIComponent(decor.watermarkImagePath)}`
    : null;
  const introLogoPath = String(decor.introCard?.logoImagePath || "").trim();
  const introLogoUrl = introLogoPath
    ? `${baseUrl}/api/media/stream?path=${encodeURIComponent(introLogoPath)}`
    : null;
  const sigImgUrl =
    decor.signalMode === "pic" && decor.signalCustomImagePath
      ? `${baseUrl}/api/media/stream?path=${encodeURIComponent(decor.signalCustomImagePath)}`
      : null;
  const [watermarkImage, introLogoImage, signalCustomImage] = await Promise.all([
    loadOptionalImage(wmUrl),
    loadOptionalImage(introLogoUrl),
    loadOptionalImage(sigImgUrl)
  ]);

  // Precompute slot schedule once for deterministic frame rendering
  const lines = Array.isArray(state?.lines)
    ? state.lines
    : Array.isArray(state?.lyricsLines)
      ? state.lyricsLines
      : [];
  const timedLines = lines.filter((l) => l && l.hasTiming !== false);
  const slotSchedule = scheduleCanvasSlots(timedLines, style);

  // Build 3-tier cascade plan
  const tiers = [];
  if (!isAlpha && !hasChroma && audioOpts?.disableWebCodecs !== true) {
    const wcProbe = await canUseWebCodecsEncoder({
      width: W,
      height: H,
      fps: rate,
      codec: family,
      bitrateKbps: audioOpts?.bitrateKbps || 0,
      allowSoftware: Boolean(audioOpts?.allowWebCodecsSoftware)
    });
    if (wcProbe.supported) {
      tiers.push({ mode: "webcodecs", wc: wcProbe });
    }
  }
  if (!isAlpha && !hasChroma && canFastPath) {
    tiers.push({ mode: "fastpath" });
  }
  tiers.push({ mode: "image2pipe" });

  let videoReader = null;
  const ensureVideoReader = async () => {
    if (videoReader || !videoUrl || isAlpha || hasChroma) return videoReader;
    report({ phase: "prepare", percent: 2, message: "Đang mở bộ giải mã video nguồn..." });
    videoReader = await createVideoFrameReader(videoUrl, {
      filePath: audioOpts?.visualSource || audioOpts?.videoPath || undefined,
      signal
    });
    return videoReader;
  };

  const startedAtAll = performance.now();
  let lastError = null;

  try {
    for (let tierIdx = 0; tierIdx < tiers.length; tierIdx++) {
      if (signal?.aborted) throw createAbortError();
      const tier = tiers[tierIdx];
      const isTierFast = tier.mode === "fastpath";
      const isTierWebCodecs = tier.mode === "webcodecs";
      const needCanvasAlpha = isAlpha || isTierFast;
      const frameMime = needCanvasAlpha ? "image/png" : "image/jpeg";
      const frameFormat = needCanvasAlpha ? "png" : "mjpeg";

      let sessionId = null;
      let encoder = null;

      try {
        // Tier 1 and Tier 3 need decoded background video frames in Canvas; Tier 2 lets FFmpeg decode/overlay
        const reader = !isTierFast && !isAlpha && !hasChroma && videoUrl ? await ensureVideoReader() : null;

        report({
          phase: "start",
          tier: tier.mode,
          percent: 4,
          message: isTierWebCodecs
            ? "Đang khởi tạo WebCodecs GPU muxer..."
            : isTierFast
              ? "Đang khởi tạo Fast Path PNG overlay..."
              : "Đang khởi tạo FFmpeg image2pipe..."
        });

        const resolvedAlphaCodec =
          typeof alphaMode === "string" && alphaMode.trim()
            ? alphaMode.trim()
            : audioOpts?.alphaCodec || (isAlpha ? audioOpts?.formatMode : null) || null;
        const startRes = await postJson(
          `${baseUrl}/api/export/stream/start`,
          {
            transportMode: tier.mode,
            codec: family,
            width: W,
            height: H,
            fps: rate,
            totalFrames,
            durationSec: dur,
            alphaMode: isAlpha,
            alphaCodec: resolvedAlphaCodec,
            chromaKeyHex: hasChroma ? chromaKeyHex : null,
            frameFormat,
            bgFit: resolvedBgFit,
            videoScalePct,
            videoOffsetXPct,
            videoOffsetYPct,
            ...audioOpts
          },
          signal
        );
        sessionId = startRes?.sessionId;
        if (!sessionId) throw new Error("Server did not return a stream export sessionId");

        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d", { alpha: needCanvasAlpha });
        if (!ctx) throw new Error("Unable to acquire 2D canvas context");

        let pendingUpload = Promise.resolve();
        let uploadErr = null;
        const enqueueUpload = (bytes) => {
          const prev = pendingUpload;
          const next = prev.then(() => {
            if (uploadErr) throw uploadErr;
            if (signal?.aborted) throw createAbortError();
            return postBinaryChunk(baseUrl, sessionId, bytes, signal);
          });
          pendingUpload = next.catch((e) => {
            if (!uploadErr) uploadErr = e;
            throw e;
          });
          return next;
        };

        // Tier 1: WebCodecs VideoEncoder state
        let encErr = null;
        let annexChunks = [];
        let annexBytes = 0;
        const flushAnnexBatch = async () => {
          if (annexBytes <= 0) return;
          const payload = concatChunks(annexChunks, annexBytes);
          annexChunks = [];
          annexBytes = 0;
          await enqueueUpload(payload);
        };

        if (isTierWebCodecs) {
          encoder = new VideoEncoder({
            output: (chunk) => {
              const buf = new Uint8Array(chunk.byteLength);
              chunk.copyTo(buf);
              annexChunks.push(buf);
              annexBytes += buf.byteLength;
            },
            error: (e) => {
              encErr = e instanceof Error ? e : new Error(String(e));
            }
          });
          encoder.configure(tier.wc.config);
        }

        // Tier 2 / Tier 3 parallel toBlob queue (`EXP_PAR = 4` for fastpath, adaptive for image2pipe)
        const expPar = isTierFast ? 4 : getDefaultParallelism(4);
        const blobQueue = [];
        const tierStartMs = performance.now();
        let lastProgressMs = 0;
        const keyInterval = Math.max(1, Math.round(rate * 2));

        for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
          if (signal?.aborted) throw createAbortError();
          if (uploadErr) throw uploadErr;
          if (encErr) throw encErr;

          const tSec = frameIdx / rate;
          let bgSource = null;
          if (reader) {
            let sampleT = tSec;
            if (audioOpts?.useBackgroundVideo && Number(reader.duration) > 0.1) {
              const bgOff = Math.max(0, Number(audioOpts?.backgroundVideoOffset) || 0);
              const bgDur = Number(reader.duration);
              sampleT = (tSec + bgOff) % bgDur;
            }
            bgSource = await reader.getFrameAt(sampleT);
          }

          drawKaraokeFrame(ctx, state, tSec, W, H, {
            noBg: isTierFast || isAlpha,
            alphaMode: isAlpha,
            chromaKeyHex: hasChroma ? chromaKeyHex : null,
            bgSource,
            bgFit: resolvedBgFit,
            videoScalePct,
            videoOffsetXPct,
            videoOffsetYPct,
            isExport: true,
            fps: rate,
            durationSec: dur,
            slotSchedule,
            watermarkImage,
            introLogoImage,
            signalCustomImage,
            specData: state?.specData || audioOpts?.specData || null,
            formatText: audioOpts?.formatText || null
          });

          if (encoder) {
            if (encErr) throw encErr;
            const vf = new VideoFrame(canvas, {
              timestamp: Math.round((frameIdx * 1e6) / rate),
              duration: Math.round(1e6 / rate)
            });
            try {
              encoder.encode(vf, { keyFrame: frameIdx % keyInterval === 0 });
            } finally {
              vf.close();
            }
            while (encoder.encodeQueueSize > MAX_ENCODE_QUEUE && !encErr && !signal?.aborted) {
              await new Promise((r) => setTimeout(r, 1));
            }
            if (encErr) throw encErr;
            if (annexBytes >= ANNEXB_BATCH_BYTES) {
              await flushAnnexBatch();
            }
          } else {
            const blobPromise = canvasToBlob(canvas, frameMime, needCanvasAlpha ? undefined : 0.97)
              .then((b) => b.arrayBuffer())
              .then((ab) => new Uint8Array(ab));
            blobQueue.push(blobPromise);
            if (blobQueue.length >= expPar) {
              const nextBytes = await blobQueue.shift();
              await enqueueUpload(nextBytes);
            }
          }

          const now = performance.now();
          if (frameIdx === 0 || now - lastProgressMs >= 250 || frameIdx === totalFrames - 1) {
            lastProgressMs = now;
            const elapsedSec = Math.max(0.001, (now - tierStartMs) / 1000);
            const curFps = (frameIdx + 1) / elapsedSec;
            const etaSec = frameIdx > 5 ? (totalFrames - frameIdx - 1) / Math.max(0.01, curFps) : null;
            const pct = Math.min(96, Math.max(5, Math.round(((frameIdx + 1) / totalFrames) * 92 + 4)));
            report({
              phase: "encode",
              tier: tier.mode,
              frame: frameIdx + 1,
              totalFrames,
              percent: pct,
              fps: Number(curFps.toFixed(1)),
              etaSec: etaSec !== null ? Math.round(etaSec) : null,
              message: `Đang xuất ${frameIdx + 1}/${totalFrames} khung (${pct}%) · ${curFps.toFixed(1)} fps [${tier.mode}]`
            });
            // Yield to event loop so UI updates and abort button stays responsive
            await new Promise((r) => setTimeout(r, 0));
          }
        }

        // Drain queued blobs / encoder tail
        while (blobQueue.length > 0) {
          if (signal?.aborted) throw createAbortError();
          const nextBytes = await blobQueue.shift();
          await enqueueUpload(nextBytes);
        }

        if (encoder) {
          await encoder.flush();
          if (encErr) throw encErr;
          await flushAnnexBatch();
          try {
            encoder.close();
          } catch {
            // ignore
          }
          encoder = null;
        }

        await pendingUpload;
        if (uploadErr) throw uploadErr;
        if (signal?.aborted) throw createAbortError();

        report({ phase: "finalize", tier: tier.mode, percent: 97, message: "Đang đóng gói video & âm thanh..." });
        const finishRes = await postJson(
          `${baseUrl}/api/export/stream/finish/${encodeURIComponent(sessionId)}`,
          {},
          signal
        );
        sessionId = null; // Finalized cleanly

        const totalElapsedSec = (performance.now() - startedAtAll) / 1000;
        report({ phase: "done", tier: tier.mode, percent: 100, message: "Xuất video hoàn tất!" });
        return {
          success: true,
          outputPath: finishRes.outputPath,
          fileName: finishRes.fileName,
          encoderUsed: finishRes.encoderUsed || tier.mode,
          transportMode: tier.mode,
          videoUrl: finishRes.videoUrl || `${baseUrl}/api/media/stream?path=${encodeURIComponent(finishRes.outputPath)}`,
          elapsedSec: Number(totalElapsedSec.toFixed(2)),
          totalFrames
        };
      } catch (err) {
        if (encoder) {
          try {
            if (encoder.state !== "closed") encoder.close();
          } catch {
            // ignore
          }
          encoder = null;
        }
        if (sessionId) {
          await abortServerSession(baseUrl, sessionId);
          sessionId = null;
        }
        if (isAbortError(err, signal)) {
          report({ phase: "aborted", percent: 0, message: "Đã hủy xuất video." });
          throw createAbortError();
        }
        lastError = err;
        if (tierIdx < tiers.length - 1) {
          const nextTier = tiers[tierIdx + 1];
          report({
            phase: "fallback",
            tier: nextTier.mode,
            percent: 4,
            message: `${tier.mode} thất bại (${err?.message || "lỗi"}), tự động chuyển sang ${nextTier.mode}...`
          });
          continue;
        }
        throw err;
      }
    }
    throw lastError || new Error("All export tiers failed");
  } finally {
    if (videoReader) {
      try {
        videoReader.close();
      } catch {
        // ignore
      }
    }
  }
}
