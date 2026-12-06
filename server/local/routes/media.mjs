import { ensureFfmpegPath, extractAudioWav, extractWavPeaks, generateVideoThumb, hashFilePath, inspectBatchMediaFiles, probeMediaMeta, scanVideoFilesRecursive, streamLocalMedia } from "../media.mjs";
import { clearPreviewProxyCache, getPreviewProxyStatus, requestPreviewProxy } from "#runtime/previewProxy.mjs";
import { spawn as spawn4 } from "child_process";
import { Router as Router3 } from "express";
import fs17 from "fs";
import multer from "multer";
import path18 from "path";

function createMediaRouter(ctx) {
  const router = Router3();
  const upload = multer({ dest: ctx.uploadsDir });
  router.get("/api/media/stream", streamLocalMedia);
  router.get("/api/media/pcm", (req, res) => {
    const filePath = String(req.query.path || "");
    if (!filePath || !fs17.existsSync(filePath)) {
      return res.status(404).json({ error: "Audio/video file not found" });
    }
    const sr = Math.max(4e3, Math.min(48e3, Math.round(Number(req.query.sr) || 16e3)));
    const maxSec = Math.max(5, Math.min(900, Number(req.query.maxSec) || 420));
    const maxMb = Math.max(1, Math.min(96, Number(req.query.maxMb) || 32));
    const maxBytes = Math.floor(maxMb * 1024 * 1024 / 4) * 4;
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      filePath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(sr),
      "-t",
      String(maxSec),
      "-f",
      "f32le",
      "pipe:1"
    ];
    const proc = spawn4("ffmpeg", args, { windowsHide: true });
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    proc.stdout?.on("data", (buf) => {
      if (totalBytes >= maxBytes) return;
      const remain = maxBytes - totalBytes;
      if (buf.length <= remain) {
        chunks.push(buf);
        totalBytes += buf.length;
      } else {
        chunks.push(buf.subarray(0, remain));
        totalBytes += remain;
        try {
          proc.kill("SIGKILL");
        } catch {
        }
      }
    });
    const finish = (ok, errMsg = "") => {
      if (settled) return;
      settled = true;
      if (!ok || totalBytes < 4) {
        if (!res.headersSent) {
          res.status(500).json({ error: errMsg || "Failed to decode PCM stream" });
        }
        return;
      }
      const alignedBytes = Math.floor(totalBytes / 4) * 4;
      const payload = Buffer.concat(chunks, totalBytes).subarray(0, alignedBytes);
      const samplesCount = alignedBytes / 4;
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("X-Sample-Rate", String(sr));
      res.setHeader("X-Channels", "1");
      res.setHeader("X-Samples-Count", String(samplesCount));
      res.setHeader("Content-Length", String(payload.length));
      res.send(payload);
    };
    proc.on("error", (err) => finish(false, err.message));
    proc.on("close", (code) => finish(code === 0 || totalBytes >= 4, `ffmpeg exited ${code}`));
    req.on("close", () => {
      if (!settled) {
        try {
          proc.kill("SIGKILL");
        } catch {
        }
      }
    });
  });
  router.post("/api/media/check-paths", (req, res) => {
    try {
      const rawPaths = Array.isArray(req.body?.paths) ? req.body.paths : [];
      const seen = /* @__PURE__ */ new Set();
      const exists = {};
      for (const item of rawPaths) {
        if (typeof item !== "string") continue;
        const p = item.trim();
        if (!p || seen.has(p)) continue;
        seen.add(p);
        if (seen.size > 250) break;
        let ok = false;
        try {
          ok = fs17.existsSync(p) && fs17.statSync(p).isFile();
        } catch {
          ok = false;
        }
        exists[p] = ok;
      }
      res.json({ ok: true, exists });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err), exists: {} });
    }
  });
  router.post("/api/media/probe", async (req, res) => {
    try {
      const videoPath = String(req.body?.videoPath || "");
      if (!videoPath || !fs17.existsSync(videoPath)) {
        return res.status(400).json({ error: `Video file not found: ${videoPath}` });
      }
      const meta = probeMediaMeta(videoPath);
      const id = `${Date.now()}_${Math.floor(Math.random() * 9e3 + 1e3)}`;
      const wavPath = path18.join(ctx.tempDir, `audio_source_${id}.wav`);
      const thumbPath = path18.join(ctx.tempDir, `thumb_${id}.jpg`);
      const [extractedWav, thumb] = await Promise.all([
        extractAudioWav(videoPath, wavPath).catch(() => null),
        meta.hasVideo ? generateVideoThumb(videoPath, thumbPath) : Promise.resolve(null)
      ]);
      const waveform = extractedWav ? extractWavPeaks(extractedWav, 300) : [];
      const extLow = path18.extname(videoPath).toLowerCase();
      const browserNativeAudio = new Set([".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".weba"]);
      const playableMediaPath = !meta.hasVideo && extractedWav && !browserNativeAudio.has(extLow) ? extractedWav : videoPath;
      return res.json({
        success: true,
        ...meta,
        audioSourcePath: extractedWav,
        thumbnailUrl: thumb ? `/temp/${path18.basename(thumb)}` : null,
        videoUrl: `/api/media/stream?path=${encodeURIComponent(playableMediaPath)}`,
        waveform
      });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/media/upload", upload.single("video"), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No video uploaded" });
    const ext = path18.extname(req.file.originalname) || ".mp4";
    const renamed = `${req.file.path}${ext}`;
    fs17.renameSync(req.file.path, renamed);
    const meta = probeMediaMeta(renamed);
    return res.json({
      success: true,
      ...meta,
      fileName: req.file.originalname,
      videoUrl: `/api/media/stream?path=${encodeURIComponent(renamed)}`
    });
  });
  router.get("/api/media/quick-meta", (req, res) => {
    const fp = String(req.query.path || "");
    if (!fp || !fs17.existsSync(fp)) return res.status(404).json({ error: "File not found" });
    return res.json(probeMediaMeta(fp));
  });
  router.post("/api/media/proxy", (req, res) => {
    try {
      ensureFfmpegPath();
      const fp = String(req.body?.filePath || req.body?.videoPath || "").trim();
      if (!fp || !fs17.existsSync(fp)) {
        return res.status(404).json({ ok: false, status: "error", error: "File not found" });
      }
      const result = requestPreviewProxy(fp, { force: Boolean(req.body?.force), quality: req.body?.quality }, ctx);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ ok: false, status: "error", error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/media/proxy/status", (req, res) => {
    const key = String(req.query.key || "").trim();
    return res.json(getPreviewProxyStatus(key));
  });
  router.post("/api/media/proxy/clear", (_req, res) => {
    return res.json(clearPreviewProxyCache(ctx));
  });
  router.get("/api/media/quick-thumb", async (req, res) => {
    const fp = String(req.query.path || "");
    if (!fp || !fs17.existsSync(fp)) return res.status(404).json({ error: "File not found" });
    const out = path18.join(ctx.thumbsCacheDir, `mini_${hashFilePath(fp)}.jpg`);
    const generated = await generateVideoThumb(fp, out);
    if (!generated) return res.status(500).json({ error: "Failed to generate thumbnail" });
    return res.sendFile(generated);
  });
  router.post("/api/media/waveform", (req, res) => {
    const audioPath = String(req.body?.audioPath || "");
    if (!audioPath || !fs17.existsSync(audioPath)) {
      return res.status(400).json({ error: "Audio file not found" });
    }
    const peaks = extractWavPeaks(audioPath, Number(req.body?.numPeaks) || 300, ctx.tempDir);
    return res.json({ success: true, waveform: peaks });
  });
  router.post("/api/batch/scan-folder", (req, res) => {
    const folderPath = String(req.body?.folderPath || "");
    if (!folderPath || !fs17.existsSync(folderPath)) {
      return res.status(400).json({ error: "Folder not found" });
    }
    const includeAudio = req.body?.includeAudio !== false;
    const files = scanVideoFilesRecursive(folderPath, 3, includeAudio);
    return res.json({ success: true, folderPath, files });
  });
  router.post("/api/batch/inspect-files", (req, res) => {
    const filePaths = Array.isArray(req.body?.filePaths) ? req.body.filePaths : [];
    const files = inspectBatchMediaFiles(filePaths);
    return res.json({ ok: true, files });
  });
  return router;
}

export {
  createMediaRouter
};
