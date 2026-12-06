import { generateAssContent } from "../assGenerator.mjs";
import { exportSeparatedAudio } from "../audioExporter.mjs";
import { exportKaxFile, findKaramaxInstallation, generateKaramaxKasContent, importKaxFile, parseKaramaxKasContent } from "../karamaxKax.mjs";
import { renderKaraokeVideo } from "../renderer.mjs";
import { generateLrcContent, generateSrtContent, normalizeLyricsTimestamps, parseImportedSubtitleContent, splitLongLyricLines } from "../subtitles.mjs";
import { getAdobePluginStatus, installAdobePlugin, notifyFrameServerInvalidate } from "#runtime/nle/adobeBridge.mjs";
import { exportProjectToCapCut, getCapCutStatus, openCapCutDesktop } from "#runtime/nle/capcutExporter.mjs";
import { readKmxFile, writeKmxFile } from "#runtime/nle/kmxFormat.mjs";
import { spawn as spawn7 } from "child_process";
import { Router as Router2 } from "express";
import fs16 from "fs";
import path17 from "path";

function createExportRouter(ctx) {
  const router = Router2();
  router.get("/api/subtitles/karamax-status", (_req, res) => {
    const install = findKaramaxInstallation();
    return res.json({
      ok: true,
      installed: Boolean(install),
      version: install?.version || null,
      installDir: install?.installDir || null,
      hasKaramaxl: Boolean(install?.karamaxlPath),
      hasSayaSub: Boolean(install?.sayaSubPath)
    });
  });
  router.post("/api/subtitles/open-in-karamax", (req, res) => {
    try {
      const targetPath = String(req.body?.filePath || "").trim();
      if (!targetPath || !fs16.existsSync(targetPath)) {
        return res.status(400).json({ success: false, error: "Kh\xF4ng t\xECm th\u1EA5y t\u1EC7p ph\u1EE5 \u0111\u1EC1 c\u1EA7n m\u1EDF." });
      }
      const install = findKaramaxInstallation();
      if (!install?.sayaSubPath) {
        return res.status(404).json({
          success: false,
          error: ctx.sayaSubNotFoundError
        });
      }
      const child = spawn7(install.sayaSubPath, [targetPath], {
        cwd: install.installDir,
        detached: true,
        stdio: "ignore"
      });
      child.unref();
      return res.json({ success: true, filePath: targetPath, sayaSubPath: install.sayaSubPath });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/subtitles/import", async (req, res) => {
    try {
      const { filePath, content, ext } = req.body || {};
      let raw = typeof content === "string" ? content : "";
      let resolvedExt = String(ext || (filePath ? path17.extname(String(filePath)) : ".lrc") || ".lrc").toLowerCase();
      if (resolvedExt === ".kmx") {
        if (!filePath || !fs16.existsSync(String(filePath))) {
          return res.status(400).json({ success: false, error: "Kh\xF4ng t\xECm th\u1EA5y t\u1EC7p .kmx." });
        }
        const kmxDoc = readKmxFile(String(filePath));
        return res.json({
          success: true,
          lines: kmxDoc.lyricsLines,
          count: kmxDoc.lyricsLines.length,
          style: kmxDoc.style,
          meta: kmxDoc.meta,
          format: "kmx"
        });
      }
      if (resolvedExt === ".kax") {
        if (!filePath || !fs16.existsSync(String(filePath))) {
          return res.status(400).json({ success: false, error: "Kh\xF4ng t\xECm th\u1EA5y t\u1EC7p .kax." });
        }
        const lines2 = await importKaxFile(String(filePath));
        return res.json({ success: true, lines: lines2, count: lines2.length, format: "kax" });
      }
      if (!raw && filePath && fs16.existsSync(String(filePath))) {
        raw = fs16.readFileSync(String(filePath), "utf8");
        resolvedExt = (path17.extname(String(filePath)) || ".lrc").toLowerCase();
      }
      if (!raw) {
        return res.status(400).json({ success: false, error: "No subtitle content provided" });
      }
      if (resolvedExt === ".kas") {
        const lines2 = parseKaramaxKasContent(raw);
        return res.json({ success: true, lines: lines2, count: lines2.length, format: "kas" });
      }
      const lines = normalizeLyricsTimestamps(splitLongLyricLines(parseImportedSubtitleContent(raw, resolvedExt), 7));
      return res.json({ success: true, lines, count: lines.length });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/read-lyric-file", async (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      if (!filePath || !fs16.existsSync(filePath)) {
        return res.status(400).json({ ok: false, error: "Kh\xF4ng t\xECm th\u1EA5y t\u1EC7p l\u1EDDi." });
      }
      const ext = (path17.extname(filePath) || ".txt").toLowerCase();
      if (ext === ".kmx") {
        const kmxDoc = readKmxFile(filePath);
        const lines2 = Array.isArray(kmxDoc.lyricsLines) ? kmxDoc.lyricsLines : [];
        const rawText = lines2.map((l) => l.text || "").filter(Boolean).join("\n");
        return res.json({
          ok: true,
          ext,
          rawText,
          hasTiming: lines2.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)),
          lines: lines2,
          style: kmxDoc.style || null
        });
      }
      if (ext === ".kax") {
        const lines2 = await importKaxFile(filePath);
        const rawText = lines2.map((l) => l.text || "").filter(Boolean).join("\n");
        return res.json({
          ok: true,
          ext,
          rawText,
          hasTiming: lines2.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)),
          lines: lines2,
          style: null
        });
      }
      const raw = fs16.readFileSync(filePath, "utf8");
      if (ext === ".txt") {
        return res.json({ ok: true, ext, rawText: raw, hasTiming: false, lines: [], style: null });
      }
      if (ext === ".kas") {
        const lines2 = parseKaramaxKasContent(raw);
        const rawText = lines2.map((l) => l.text || "").filter(Boolean).join("\n");
        return res.json({
          ok: true,
          ext,
          rawText,
          hasTiming: lines2.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)),
          lines: lines2,
          style: null
        });
      }
      const parsed = normalizeLyricsTimestamps(splitLongLyricLines(parseImportedSubtitleContent(raw, ext), 7));
      const hasTiming = parsed.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime));
      const rawText = parsed.length > 0 ? parsed.map((l) => l.text || "").filter(Boolean).join("\n") : raw;
      return res.json({ ok: true, ext, rawText, hasTiming, lines: hasTiming ? parsed : [], style: null });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/subtitles/export", async (req, res) => {
    try {
      const {
        filePath,
        savePath,
        format = "ass",
        lines = [],
        subtitleStyle,
        style,
        songTitle = "",
        syncOffsetMs = 0,
        durationSec = 0,
        width = 1920,
        height = 1080,
        fps = 60,
        media = {},
        mediaFilePath = null
      } = req.body || {};
      if (ctx.licenseGuard) {
        const gate = ctx.licenseGuard.evaluateOutputGate({
          action: "export_adobe",
          subtitleStyle: subtitleStyle || style || {},
          mediaKeys: {
            projectId: req.body?.projectId || "",
            vocalsPath: media?.vocalsPath || "",
            videoPath: mediaFilePath || media?.videoPath || "",
            songTitle
          }
        });
        if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      }
      const targetPath = String(filePath || savePath || "").trim();
      const resolvedStyle = subtitleStyle || style || {};
      const shiftedLines = normalizeLyricsTimestamps(lines, Number(syncOffsetMs || 0) / 1e3);
      const extFromPath = targetPath ? path17.extname(targetPath).replace(/^\./, "").toLowerCase() : "";
      const lowerFmt = String(format || extFromPath || "ass").toLowerCase().replace(/^\./, "");
      if (lowerFmt === "kmx") {
        if (!targetPath) {
          return res.status(400).json({ success: false, error: "Thi\u1EBFu \u0111\u01B0\u1EDDng d\u1EABn l\u01B0u t\u1EC7p .kmx." });
        }
        const kmxResult = writeKmxFile(targetPath, {
          lines: shiftedLines,
          subtitleStyle: resolvedStyle,
          songTitle,
          width: Number(width) || 1920,
          height: Number(height) || 1080,
          fps: Number(fps) || 60,
          durationSec: Number(durationSec) || 0,
          syncOffsetMs: 0,
          media: {
            ...(media && typeof media === "object" ? media : {}),
            ...(mediaFilePath ? { videoPath: String(mediaFilePath) } : {})
          }
        });
        notifyFrameServerInvalidate(kmxResult.kmxPath);
        return res.json({
          success: true,
          filePath: kmxResult.kmxPath,
          sizeBytes: kmxResult.sizeBytes,
          format: "kmx"
        });
      }
      if (lowerFmt === "kax") {
        if (!targetPath) {
          return res.status(400).json({ success: false, error: "Thi\u1EBFu \u0111\u01B0\u1EDDng d\u1EABn l\u01B0u t\u1EC7p .kax." });
        }
        const result = await exportKaxFile(targetPath, shiftedLines, resolvedStyle, {
          durationSec: Number(durationSec) || 0,
          mediaFilePath: mediaFilePath ? String(mediaFilePath) : null,
          songTitle
        });
        return res.json({
          success: true,
          filePath: result.kaxPath,
          format: "kax",
          karamaxVersion: result.karamaxVersion,
          hasSayaSub: Boolean(result.sayaSubPath),
          warning: result.warning || null
        });
      }
      let text = "";
      if (lowerFmt === "kas") {
        text = generateKaramaxKasContent(shiftedLines, resolvedStyle, {
          durationSec: Number(durationSec) || 0,
          mediaFilePath: mediaFilePath ? String(mediaFilePath) : null,
          songTitle
        });
      } else if (lowerFmt === "lrc") {
        text = generateLrcContent(shiftedLines, songTitle);
      } else if (lowerFmt === "srt") {
        text = generateSrtContent(shiftedLines);
      } else {
        text = generateAssContent(shiftedLines, { ...resolvedStyle, songTitle });
      }
      if (targetPath) {
        fs16.mkdirSync(path17.dirname(targetPath), { recursive: true });
        fs16.writeFileSync(targetPath, text, "utf8");
      }
      return res.json({ success: true, filePath: targetPath || null, format: lowerFmt, content: text });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/export/progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId && ctx.jobProgressMap.has(jobId)) {
      const st = ctx.jobProgressMap.get(jobId);
      return res.json({ progress: st.renderProgress, message: st.renderMsg });
    }
    return res.json(ctx.getGlobalRender());
  });
  router.post("/api/export/render", async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const rawBody = req.body || {};
    let renderBody = rawBody;
    if (ctx.licenseGuard) {
      const isBatchExport = Boolean(rawBody.isBatch);
      const gate = ctx.licenseGuard.evaluateOutputGate({
        action: isBatchExport ? "export_batch" : "export_video",
        project: {
          id: rawBody.projectId || "",
          proMeta: rawBody.proMeta || rawBody.subtitleStyle?.proMeta || {}
        },
        subtitleStyle: rawBody.subtitleStyle || {},
        exportConfig: {
          resolution: rawBody.resolution || "1080p",
          customWidth: rawBody.customWidth,
          customHeight: rawBody.customHeight,
          fps: rawBody.fps,
          formatMode: rawBody.formatMode || rawBody.format || "mp4_h264",
          forceKaramaxFreeWatermark: Boolean(rawBody.forceKaramaxFreeWatermark)
        },
        allowFreeWatermark: Boolean(rawBody.forceKaramaxFreeWatermark),
        mediaKeys: {
          projectId: rawBody.projectId || "",
          vocalsPath: rawBody.vocalsPath || "",
          videoPath: rawBody.videoPath || "",
          songTitle: rawBody.songTitle || ""
        }
      });
      if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      if (gate.forceWatermark) {
        renderBody = {
          ...rawBody,
          resolution: "1080p Full HD (1920 x 1080)",
          customWidth: 0,
          customHeight: 0,
          fps: Math.min(30, Number(rawBody.fps) || 30),
          formatMode: "mp4_h264",
          forceKaramaxFreeWatermark: true
        };
      }
    }
    const jobId = renderBody?.jobId ? String(renderBody.jobId) : void 0;
    ctx.updateJobProgress(jobId, { renderProgress: 3, renderMsg: "Waiting for render slot..." });
    await ctx.renderSemaphore.acquire(jobId || null, 5);
    try {
      const cfg = ctx.loadConfig();
      const result = await renderKaraokeVideo(renderBody, {
        projectRoot: ctx.unpackedRoot || ctx.projectRoot,
        tempDir: ctx.tempDir,
        defaultExportDir: cfg.exportDir || ctx.defaultExportDir,
        hwProfile: ctx.hwProfile,
        resolveFontFiles: (family) => ctx.fontLibrary.resolveFontFilesForFamily(family),
        registerProcess: ctx.registerSubprocess,
        onProgress: (percent, message) => {
          ctx.updateJobProgress(jobId, { renderProgress: percent, renderMsg: message });
        }
      });
      return res.json({
        ...result,
        videoUrl: `/api/media/stream?path=${encodeURIComponent(result.outputPath)}`
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      ctx.renderSemaphore.release();
    }
  });
  router.post("/api/export/audio", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    try {
      const cfg = ctx.loadConfig();
      const result = await exportSeparatedAudio(req.body || {}, {
        defaultExportDir: cfg.exportDir || ctx.defaultExportDir,
        hwProfile: ctx.hwProfile,
        registerProcess: ctx.registerSubprocess
      });
      return res.json(result);
    } catch (err) {
      return res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
  router.get("/api/nle/adobe-plugin-status", (_req, res) => {
    try {
      return res.json(getAdobePluginStatus(ctx.unpackedRoot || ctx.projectRoot));
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/nle/install-adobe-plugin", (_req, res) => {
    try {
      const result = installAdobePlugin(ctx.unpackedRoot || ctx.projectRoot);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/nle/capcut-status", (_req, res) => {
    try {
      return res.json(getCapCutStatus());
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/nle/open-capcut", (_req, res) => {
    try {
      return res.json(openCapCutDesktop());
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/nle/export-capcut", async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    if (ctx.licenseGuard) {
      const b = req.body || {};
      const gate = ctx.licenseGuard.evaluateOutputGate({
        action: "export_capcut",
        subtitleStyle: b.subtitleStyle || {},
        mediaKeys: {
          projectId: b.projectId || "",
          vocalsPath: b.vocalsPath || "",
          videoPath: b.videoPath || "",
          songTitle: b.songTitle || b.projectName || ""
        }
      });
      if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
    }
    const jobId = req.body?.jobId ? String(req.body.jobId) : void 0;
    ctx.updateJobProgress(jobId, { renderProgress: 3, renderMsg: "Đang chờ hàng đợi xuất CapCut..." });
    await ctx.renderSemaphore.acquire(jobId || null, 5);
    try {
      const result = await exportProjectToCapCut(req.body || {}, {
        projectRoot: ctx.unpackedRoot || ctx.projectRoot,
        tempDir: ctx.tempDir,
        hwProfile: ctx.hwProfile,
        resolveFontFiles: (family) => ctx.fontLibrary.resolveFontFilesForFamily(family),
        registerProcess: ctx.registerSubprocess,
        onProgress: (percent, message) => {
          ctx.updateJobProgress(jobId, { renderProgress: percent, renderMsg: message });
        }
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      ctx.renderSemaphore.release();
    }
  });
  return router;
}

export {
  createExportRouter
};
