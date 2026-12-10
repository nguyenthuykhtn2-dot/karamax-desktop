import { resolveEffectiveKaramaxStyle } from "../../../shared/karamaxStyleResolver.mjs";
import { generateAssContent } from "../assGenerator.mjs";
import { exportSeparatedAudio } from "../audioExporter.mjs";
import { renderKaraokeVideo } from "../renderer.mjs";
import { generateLrcContent, generateSrtContent, normalizeLyricsTimestamps, parseImportedSubtitleContent, splitLongLyricLines } from "../subtitles.mjs";
import { ensureAdobeBridgeRegistry, getAdobePluginStatus, installAdobePlugin, notifyFrameServerInvalidate } from "#runtime/nle/adobeBridge.mjs";
import { exportProjectToCapCut, getCapCutStatus, openCapCutDesktop } from "#runtime/nle/capcutExporter.mjs";
import { readKmxFile, writeKmxFile } from "#runtime/nle/kmxFormat.mjs";
import { Router as Router2 } from "express";
import fs16 from "fs";
import path17 from "path";

const LEGACY_SUBTITLE_UNSUPPORTED_ERROR = "\u0110\u1ECBnh d\u1EA1ng ph\u1EE5 \u0111\u1EC1 c\u0169 \u0111\xE3 ng\u1EEBng h\u1ED7 tr\u1EE3. Vui l\xF2ng s\u1EED d\u1EE5ng \u0111\u1ECBnh d\u1EA1ng .KMX, .ASS, .LRC ho\u1EB7c .SRT c\u1EE7a Karamax.";

async function consumeFreeExportQuota(ctx, { jobId = "", allowFreeWatermark = false } = {}) {
  const accountStore = ctx?.accountStore;
  const user = accountStore?.getUser?.() || {};
  const cleanLimit = Number(user?.freeCleanExportDailyLimit ?? 5);
  const hardLimit = Number(user?.freeHardExportDailyLimit ?? 7);
  const token = accountStore?.getAccessToken?.() || "";
  const baseUrl = accountStore?.getCloudApiUrl?.() || "";

  // Authoritative online check & atomic PostgreSQL quota consume when logged in & online
  if (token && baseUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const resp = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/license/consume-free-export`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ jobId, allowFreeWatermark: Boolean(allowFreeWatermark) }),
        signal: controller.signal
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok) {
        if (typeof data.freeExportsUsedToday === "number" && typeof accountStore.recordFreeExportToday === "function") {
          accountStore.recordFreeExportToday(data.freeExportsUsedToday);
        }
        return {
          allowed: true,
          statusCode: 200,
          forceWatermark: Boolean(data.forceWatermark),
          freeExportsUsedToday: Number(data.freeExportsUsedToday) || 0,
          freeCleanExportDailyLimit: Number(data.freeCleanExportDailyLimit ?? cleanLimit),
          freeHardExportDailyLimit: Number(data.freeHardExportDailyLimit ?? hardLimit)
        };
      }
      if (resp.status === 402 || resp.status === 429) {
        if (typeof data?.freeExportsUsedToday === "number" && typeof accountStore.recordFreeExportToday === "function") {
          accountStore.recordFreeExportToday(data.freeExportsUsedToday);
        }
        return {
          allowed: false,
          statusCode: resp.status,
          payload: data || {
            ok: false,
            code: resp.status === 429 ? "FREE_DAILY_EXPORT_LIMIT_REACHED" : "PRO_REQUIRED",
            message: resp.status === 429
              ? `Tài khoản Miễn phí đã đạt giới hạn cứng ${hardLimit} bài/ngày.`
              : "Cần nâng cấp Karamax Pro hoặc xuất có hình mờ Karamax."
          }
        };
      }
    } catch {
      // Offline / transient error -> fall back to local DPAPI-encrypted counter below
    } finally {
      clearTimeout(timer);
    }
  }

  // Offline encrypted fallback (cannot be bypassed by disconnecting Internet)
  const localUsed = typeof accountStore?.getFreeExportsUsedToday === "function"
    ? accountStore.getFreeExportsUsedToday()
    : 0;
  if (hardLimit > 0 && localUsed >= hardLimit) {
    return {
      allowed: false,
      statusCode: 429,
      payload: {
        ok: false,
        success: false,
        code: "FREE_DAILY_EXPORT_LIMIT_REACHED",
        action: "export_video",
        canStripToFreeExport: false,
        hardDailyLimitReached: true,
        freeExportsUsedToday: localUsed,
        freeCleanExportDailyLimit: cleanLimit,
        freeHardExportDailyLimit: hardLimit,
        message: `Tài khoản Miễn phí đã đạt giới hạn cứng ${hardLimit} bài/ngày (${cleanLimit} bài không hình mờ + ${Math.max(0, hardLimit - cleanLimit)} bài có hình mờ). Vui lòng quay lại ngày mai hoặc nâng cấp Karamax Pro.`
      }
    };
  }
  const needsWatermark = localUsed >= cleanLimit;
  if (needsWatermark && !allowFreeWatermark) {
    return {
      allowed: false,
      statusCode: 402,
      payload: {
        ok: false,
        success: false,
        code: "PRO_REQUIRED",
        reason: "FREE_CLEAN_QUOTA_EXHAUSTED",
        action: "export_video",
        requiresPro: true,
        canStripToFreeExport: true,
        watermarkRequired: true,
        freeExportsUsedToday: localUsed,
        freeCleanExportDailyLimit: cleanLimit,
        freeHardExportDailyLimit: hardLimit,
        message: `Bạn đã dùng hết ${cleanLimit}/${cleanLimit} bài xuất sạch không hình mờ hôm nay. Bạn còn ${Math.max(0, hardLimit - localUsed)} bài xuất có hình mờ Karamax hoặc nâng cấp Pro.`
      }
    };
  }
  const nextUsed = typeof accountStore?.recordFreeExportToday === "function"
    ? accountStore.recordFreeExportToday(localUsed + 1)
    : localUsed + 1;
  return {
    allowed: true,
    statusCode: 200,
    forceWatermark: needsWatermark,
    freeExportsUsedToday: nextUsed,
    freeCleanExportDailyLimit: cleanLimit,
    freeHardExportDailyLimit: hardLimit
  };
}

function createExportRouter(ctx) {
  const router = Router2();
  router.get("/api/subtitles/karamax-status", (_req, res) => {
    return res.json({
      ok: true,
      installed: false,
      version: null,
      installDir: null
    });
  });
  router.post("/api/subtitles/open-in-karamax", (_req, res) => {
    return res.status(410).json({
      success: false,
      error: LEGACY_SUBTITLE_UNSUPPORTED_ERROR
    });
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
      if (resolvedExt === ".kax" || resolvedExt === ".kas") {
        return res.status(400).json({ success: false, error: LEGACY_SUBTITLE_UNSUPPORTED_ERROR });
      }
      if (!raw && filePath && fs16.existsSync(String(filePath))) {
        raw = fs16.readFileSync(String(filePath), "utf8");
        resolvedExt = (path17.extname(String(filePath)) || ".lrc").toLowerCase();
      }
      if (!raw) {
        return res.status(400).json({ success: false, error: "No subtitle content provided" });
      }
      if (resolvedExt === ".kax" || resolvedExt === ".kas") {
        return res.status(400).json({ success: false, error: LEGACY_SUBTITLE_UNSUPPORTED_ERROR });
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
      if (ext === ".kax" || ext === ".kas") {
        return res.status(400).json({ ok: false, error: LEGACY_SUBTITLE_UNSUPPORTED_ERROR });
      }
      const raw = fs16.readFileSync(filePath, "utf8");
      if (ext === ".txt") {
        return res.json({ ok: true, ext, rawText: raw, hasTiming: false, lines: [], style: null });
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
        try {
          ensureAdobeBridgeRegistry(ctx.unpackedRoot || ctx.projectRoot);
        } catch {
          // non-fatal
        }
        notifyFrameServerInvalidate(kmxResult.kmxPath);
        return res.json({
          success: true,
          filePath: kmxResult.kmxPath,
          sizeBytes: kmxResult.sizeBytes,
          format: "kmx"
        });
      }
      if (lowerFmt === "kax" || lowerFmt === "kas") {
        return res.status(400).json({ success: false, error: LEGACY_SUBTITLE_UNSUPPORTED_ERROR });
      }
      let text = "";
      if (lowerFmt === "lrc") {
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
    req.setTimeout(36e5);
    res.setTimeout(36e5);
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
      if (!gate.isPro) {
        const quota = await consumeFreeExportQuota(ctx, {
          jobId: rawBody?.jobId ? String(rawBody.jobId) : "",
          allowFreeWatermark: Boolean(rawBody.forceKaramaxFreeWatermark)
        });
        if (!quota.allowed) {
          return res.status(quota.statusCode || 402).json(quota.payload);
        }
        const effectiveWm = Boolean(quota.forceWatermark || gate.forceWatermark || rawBody.forceKaramaxFreeWatermark);
        renderBody = {
          ...rawBody,
          resolution: "1080p Full HD (1920 x 1080)",
          customWidth: 0,
          customHeight: 0,
          fps: Math.min(30, Number(rawBody.fps) || 30),
          formatMode: "mp4_h264",
          forceKaramaxFreeWatermark: effectiveWm
        };
      }
    }
    const jobId = renderBody?.jobId ? String(renderBody.jobId) : `exp_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
    const cancelEpoch = ctx.getCancelEpoch?.() ?? 0;
    ctx.clearJobCancelled?.(jobId);
    let clientAborted = false;
    const isJobCancelled = () => clientAborted || Boolean(ctx.isJobCancelled?.(jobId, cancelEpoch));
    const onResClose = () => {
      if (!res.writableEnded) {
        clientAborted = true;
        ctx.markJobCancelled?.(jobId);
        ctx.terminateJobSubprocesses?.(jobId);
      }
    };
    res.once("close", onResClose);
    ctx.updateJobProgress(jobId, { renderProgress: 3, renderMsg: "Waiting for render slot..." });
    await ctx.renderSemaphore.acquire(jobId, 5);
    try {
      if (isJobCancelled()) {
        if (!res.writableEnded) {
          return res.status(499).json({ success: false, cancelled: true, error: "Xuất video đã bị hủy." });
        }
        return;
      }
      const cfg = ctx.loadConfig();
      if (
        typeof ctx.refreshHardwareProfile === "function" &&
        (!ctx.hwProfile?.ffmpegAvailable || (ctx.hwProfile?.hasNvidiaGpu && !ctx.hwProfile?.hasNvenc))
      ) {
        ctx.refreshHardwareProfile(true);
      }
      const result = await renderKaraokeVideo({ ...renderBody, jobId }, {
        projectRoot: ctx.unpackedRoot || ctx.projectRoot,
        tempDir: ctx.tempDir,
        defaultExportDir: cfg.exportDir || ctx.defaultExportDir,
        hwProfile: ctx.hwProfile,
        resolveFontFiles: (family) => ctx.fontLibrary.resolveFontFilesForFamily(family),
        registerProcess: ctx.registerSubprocess,
        isJobCancelled,
        onProgress: (percent, message) => {
          ctx.updateJobProgress(jobId, { renderProgress: percent, renderMsg: message });
        }
      });
      if (!res.writableEnded) {
        return res.json({
          ...result,
          videoUrl: `/api/media/stream?path=${encodeURIComponent(result.outputPath)}`
        });
      }
    } catch (err) {
      if (!res.writableEnded) {
        const cancelled = Boolean(err?.code === "EXPORT_CANCELLED" || isJobCancelled());
        return res.status(cancelled ? 499 : 500).json({
          success: false,
          ...(cancelled ? { cancelled: true } : {}),
          error: err instanceof Error ? err.message : String(err)
        });
      }
    } finally {
      res.off("close", onResClose);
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
    req.setTimeout(36e5);
    res.setTimeout(36e5);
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
    const jobId = req.body?.jobId ? String(req.body.jobId) : `cc_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
    const cancelEpoch = ctx.getCancelEpoch?.() ?? 0;
    ctx.clearJobCancelled?.(jobId);
    let clientAborted = false;
    const isJobCancelled = () => clientAborted || Boolean(ctx.isJobCancelled?.(jobId, cancelEpoch));
    const onResClose = () => {
      if (!res.writableEnded) {
        clientAborted = true;
        ctx.markJobCancelled?.(jobId);
        ctx.terminateJobSubprocesses?.(jobId);
      }
    };
    res.once("close", onResClose);
    ctx.updateJobProgress(jobId, { renderProgress: 3, renderMsg: "Đang chờ hàng đợi xuất CapCut..." });
    await ctx.renderSemaphore.acquire(jobId, 5);
    try {
      if (isJobCancelled()) {
        if (!res.writableEnded) {
          return res.status(499).json({ success: false, cancelled: true, error: "Export CapCut đã bị hủy." });
        }
        return;
      }
      const rawCapCutBody = req.body || {};
      const result = await exportProjectToCapCut({
        ...rawCapCutBody,
        jobId,
        resolvedStyle: rawCapCutBody.resolvedStyle || resolveEffectiveKaramaxStyle(rawCapCutBody.subtitleStyle || {})
      }, {
        projectRoot: ctx.unpackedRoot || ctx.projectRoot,
        tempDir: ctx.tempDir,
        hwProfile: ctx.hwProfile,
        resolveFontFiles: (family) => ctx.fontLibrary.resolveFontFilesForFamily(family),
        registerProcess: ctx.registerSubprocess,
        isJobCancelled,
        onProgress: (percent, message) => {
          ctx.updateJobProgress(jobId, { renderProgress: percent, renderMsg: message });
        }
      });
      if (!res.writableEnded) {
        return res.json(result);
      }
    } catch (err) {
      if (!res.writableEnded) {
        const cancelled = Boolean(err?.code === "EXPORT_CANCELLED" || isJobCancelled());
        return res.status(cancelled ? 499 : 500).json({
          success: false,
          ...(cancelled ? { cancelled: true } : {}),
          error: err instanceof Error ? err.message : String(err)
        });
      }
    } finally {
      res.off("close", onResClose);
      ctx.renderSemaphore.release();
    }
  });
  return router;
}

export {
  consumeFreeExportQuota,
  createExportRouter
};
