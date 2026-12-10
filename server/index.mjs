import cors from "cors";
import crypto from "crypto";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createStreamExportRouter } from "#runtime/webcodecsMuxer.mjs";
import { ensureAdobeBridgeRegistry } from "#runtime/nle/adobeBridge.mjs";
import { createServerContext } from "./local/routes/context.mjs";
import { verifyUnpackedIntegrity } from "./local/licenseGuard.mjs";
import { streamLocalMedia } from "./local/media.mjs";
import { createSystemRouter } from "./local/routes/system.mjs";
import { createAccountRouter } from "./local/routes/accountRoutes.mjs";
import { createRuntimeRouter } from "./local/routes/runtimeRoutes.mjs";
import { createUpdateRouter } from "./local/routes/updateRoutes.mjs";
import { createProjectsRouter } from "./local/routes/projects.mjs";
import { createMediaRouter } from "./local/routes/media.mjs";
import { consumeFreeExportQuota, createExportRouter } from "./local/routes/export.mjs";
import { createAiLocalRouter } from "./local/routes/aiLocal.mjs";
import { createCloudAlignRouter } from "./local/cloudAlignClient.mjs";
import { createAiAlignRouter } from "#align-router";

export function isAllowedLocalOrigin(origin) {
  if (!origin || origin === "null") return true;
  if (origin.startsWith("file://")) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
}

function createAppTokenAuthMiddleware(expectedToken) {
  const isCommercial = typeof __KARAMAX_COMMERCIAL__ !== "undefined" && Boolean(__KARAMAX_COMMERCIAL__);
  const tokenStr = String(expectedToken || "").trim();
  const skipAuth = !isCommercial && (process.env.KARASTUDIO_DEV_NO_AUTH === "1" || !tokenStr);
  const expectedBuf = tokenStr ? Buffer.from(tokenStr, "utf8") : null;

  return (req, res, next) => {
    if (skipAuth || req.method === "OPTIONS") return next();
    const rawHeader = req.headers["x-app-token"];
    const provided = Array.isArray(rawHeader) ? String(rawHeader[0] || "") : String(rawHeader || "");
    if (!provided || !expectedBuf) {
      return res.status(401).json({ ok: false, error: "Unauthorized: missing X-App-Token" });
    }
    const providedBuf = Buffer.from(provided, "utf8");
    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return res.status(401).json({ ok: false, error: "Unauthorized: invalid X-App-Token" });
    }
    return next();
  };
}

function createServerApp(options) {
  const isCommercial = typeof __KARAMAX_COMMERCIAL__ !== "undefined" && Boolean(__KARAMAX_COMMERCIAL__);
  const projectRoot = options?.projectRoot || process.env.KARASTUDIO_PROJECT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  if (isCommercial) {
    const parentDir = path.dirname(projectRoot);
    if (path.basename(projectRoot).toLowerCase() === "app.asar" && fs.existsSync(path.join(parentDir, "app.asar.unpacked"))) {
      const check = verifyUnpackedIntegrity(parentDir);
      if (!check.valid) {
        console.error(`[SECURITY] Unpacked resource integrity failure (${check.reason}). Terminating.`);
        process.exit(87);
      }
    }
  }
  const apiToken = options?.apiToken !== void 0 ? options.apiToken : process.env.KARASTUDIO_API_TOKEN || "";
  const ctx = createServerContext({
    projectRoot
  });

  const app = express();
  app.use(cors({
    origin: (origin, callback) => {
      if (isAllowedLocalOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
    exposedHeaders: ["Content-Range", "Accept-Ranges", "X-Sample-Rate", "X-Channels", "X-Samples-Count"]
  }));

  const authMiddleware = createAppTokenAuthMiddleware(apiToken);
  app.use(["/api", "/temp", "/output"], authMiddleware);

  app.use(express.json({ limit: "50mb" }));
  app.use(express.text({ limit: "50mb", type: "text/plain" }));
  app.use(express.urlencoded({ extended: true, limit: "50mb" }));

  // Hard-lock hidden Batch Auto-Pilot endpoints in backend (403 AUTOPILOT_LOCKED)
  const AUTOPILOT_BACKEND_LOCKED = true;
  if (AUTOPILOT_BACKEND_LOCKED) {
    app.use("/api", (req, res, next) => {
      const reqPath = String(req.path || "").toLowerCase();
      if (reqPath === "/batch" || reqPath.startsWith("/batch/") || Boolean(req.body && typeof req.body === "object" && req.body.isBatch === true)) {
        return res.status(403).json({
          ok: false,
          success: false,
          code: "AUTOPILOT_LOCKED",
          error: "Tính năng Auto-Pilot (Xử lý hàng loạt) hiện đang tạm khóa."
        });
      }
      return next();
    });
  }

  app.use("/temp", (req, res, next) => {
    if (req.method !== "GET" || !req.headers.range) return next();
    const rel = decodeURIComponent(String(req.path || "").replace(/^\/+/, ""));
    if (!rel || !/\.(wav|mp3|flac|m4a|ogg|aac|opus|mp4|mov|mkv|webm)$/i.test(rel)) return next();
    const roots = [path.resolve(ctx.tempDir), path.resolve(path.join(ctx.projectRoot, "temp"))];
    for (const rootDir of roots) {
      const full = path.resolve(rootDir, rel);
      if ((full === rootDir || full.startsWith(rootDir + path.sep)) && fs.existsSync(full)) {
        req.query = { ...req.query, path: full };
        return streamLocalMedia(req, res);
      }
    }
    return next();
  });
  app.use("/temp", express.static(ctx.tempDir));
  app.use("/temp", express.static(path.join(ctx.projectRoot, "temp")));
  app.use("/output", express.static(ctx.outputDir));

  app.use(createSystemRouter(ctx));
  app.use(createAccountRouter(ctx));
  app.use(createRuntimeRouter(ctx));
  app.use(createUpdateRouter(ctx));
  app.use(createProjectsRouter(ctx));
  app.use(createMediaRouter(ctx));

  // Strict mutual-exclusion guard between heavy AI tasks and Export jobs:
  // never allow exporting video/audio/CapCut mid-separation or mid-align (and vice versa),
  // and run BEFORE Free export quota consumption so rejected 409 calls never consume daily quota.
  const AI_JOB_ROUTE_RE = /^\/api\/ai\/(separate|lyrics-align|gemini-lyrics|realign-region|transcribe-region|forced-align|dereverb)(?:\?|$)/i;
  const EXPORT_JOB_ROUTE_RE = /^\/api\/(export\/render|export\/audio|export\/stream\/start|nle\/export-capcut)(?:\?|$)/i;
  const STREAM_CHUNK_RE = /^\/api\/export\/stream\/chunk\/([^/?#]+)/i;
  const STREAM_END_RE = /^\/api\/export\/stream\/(?:finish|abort)\/([^/?#]+)/i;
  const STREAM_LOCK_TTL_MS = 120_000;
  const activeAiJobs = new Map();
  const activeExportJobs = new Map();
  const activeStreamLocks = new Map();
  let lockSeq = 0;
  ctx.setOnJobsCancelled?.(() => {
    activeStreamLocks.clear();
  });

  const pruneExpiredStreams = () => {
    const now = Date.now();
    for (const [sid, exp] of activeStreamLocks.entries()) {
      if (now > exp) activeStreamLocks.delete(sid);
    }
  };
  const describeAiBusy = () => {
    if (activeAiJobs.size > 0) return [...activeAiJobs.values()][0];
    const runningSem = Math.max(0, (ctx.aiSemaphore?.active || 0) - (ctx.aiSemaphore?.reservedCount || 0));
    if (runningSem > 0 || (ctx.aiSemaphore?.pending || 0) > 0) return "tách nhạc nền / xử lý AI";
    return "";
  };
  const describeExportBusyDetail = () => {
    pruneExpiredStreams();
    if (activeExportJobs.size > 0) return { label: [...activeExportJobs.values()][0], source: "activeExportJobs" };
    if (activeStreamLocks.size > 0) return { label: "xuất video", source: "activeStreamLocks" };
    const runningSem = Math.max(0, (ctx.renderSemaphore?.active || 0) - (ctx.renderSemaphore?.reservedCount || 0));
    if (runningSem > 0 || (ctx.renderSemaphore?.pending || 0) > 0) return { label: "xuất video", source: "renderSemaphore" };
    return { label: "", source: null };
  };
  const describeExportBusy = () => describeExportBusyDetail().label;
  const trackUntilResponseEnds = (map, label, res) => {
    const token = ++lockSeq;
    map.set(token, label);
    let freed = false;
    const free = () => {
      if (freed) return;
      freed = true;
      map.delete(token);
    };
    res.once("finish", free);
    res.once("close", free);
  };

  app.get("/api/system/busy-state", (_req, res) => {
    const aiLabel = describeAiBusy();
    const exp = describeExportBusyDetail();
    return res.json({
      ok: true,
      aiActive: Boolean(aiLabel),
      aiLabel: aiLabel || null,
      exportActive: Boolean(exp.label),
      exportLabel: exp.label || null,
      exportSource: exp.source
    });
  });

  app.use((req, res, next) => {
    if (req.method !== "POST") return next();
    const reqPath = String(req.path || "");

    const chunkMatch = reqPath.match(STREAM_CHUNK_RE);
    if (chunkMatch) {
      const sid = decodeURIComponent(chunkMatch[1]);
      if (activeStreamLocks.has(sid)) {
        activeStreamLocks.set(sid, Date.now() + STREAM_LOCK_TTL_MS);
      }
      return next();
    }

    const endMatch = reqPath.match(STREAM_END_RE);
    if (endMatch) {
      const sid = decodeURIComponent(endMatch[1]);
      const clearStream = () => activeStreamLocks.delete(sid);
      res.once("finish", clearStream);
      res.once("close", clearStream);
      return next();
    }

    const aiMatch = reqPath.match(AI_JOB_ROUTE_RE);
    if (aiMatch) {
      const exportBusy = describeExportBusy();
      if (exportBusy) {
        return res.status(409).json({
          ok: false,
          success: false,
          code: "EXPORT_IN_PROGRESS",
          error: `Đang ${exportBusy}. Vui lòng chờ hoàn tất (hoặc bấm Hủy xuất) trước khi chạy tách nhạc / khớp lời AI.`
        });
      }
      const kind = String(aiMatch[1] || "").toLowerCase();
      const label = kind === "separate" ? "tách nhạc nền" : kind === "dereverb" ? "khử vang giọng hát" : "khớp phụ đề AI";
      trackUntilResponseEnds(activeAiJobs, label, res);
      return next();
    }

    const expMatch = reqPath.match(EXPORT_JOB_ROUTE_RE);
    if (expMatch) {
      const aiBusy = describeAiBusy();
      if (aiBusy) {
        return res.status(409).json({
          ok: false,
          success: false,
          code: "AI_JOB_IN_PROGRESS",
          error: `Đang ${aiBusy}. Vui lòng chờ hoàn tất mọi tiến trình (hoặc bấm Dừng) trước khi xuất.`
        });
      }
      const exportBusy = describeExportBusy();
      if (exportBusy) {
        return res.status(409).json({
          ok: false,
          success: false,
          code: "EXPORT_IN_PROGRESS",
          error: `Đang có tiến trình ${exportBusy} chưa hoàn tất. Vui lòng chờ xong (hoặc bấm Hủy xuất) rồi thử lại.`
        });
      }
      const kind = String(expMatch[1] || "").toLowerCase();
      const label = kind === "export/audio" ? "xuất âm thanh" : kind === "nle/export-capcut" ? "xuất sang CapCut" : "xuất video";
      trackUntilResponseEnds(activeExportJobs, label, res);
      if (kind === "export/stream/start") {
        const origJson = res.json.bind(res);
        res.json = (payload) => {
          if (res.statusCode < 400 && payload?.sessionId) {
            activeStreamLocks.set(String(payload.sessionId), Date.now() + STREAM_LOCK_TTL_MS);
          }
          return origJson(payload);
        };
      }
      return next();
    }

    return next();
  });

  app.use(createAiLocalRouter(ctx));

  // Record AI Sync usage on backend for Free/Pro 5-gate output accuracy
  app.use((req, res, next) => {
    if (req.method === "POST" && /^\/api\/ai\/(lyrics-align|gemini-lyrics|realign-region|transcribe-region|forced-align)(?:\?|$)/i.test(req.path)) {
      const origJson = res.json.bind(res);
      res.json = (payload) => {
        try {
          const ok = payload && payload.ok !== false && payload.success !== false;
          const lines = Array.isArray(payload?.lines) ? payload.lines : Array.isArray(payload?.lyricsLines) ? payload.lyricsLines : [];
          if (ok && lines.length > 0 && ctx.accountStore) {
            ctx.accountStore.recordAiUsage({
              projectId: req.body?.projectId || "",
              vocalsPath: req.body?.vocalsPath || req.body?.audioPath || "",
              videoPath: req.body?.videoPath || "",
              songTitle: req.body?.songTitle || req.body?.videoTitle || req.body?.fileName || "",
              aiReceipt: payload?.aiReceipt || "",
              source: payload?.cloudMode ? "karamax_cloud_ai" : "karamax_ai"
            });
          }
        } catch {
          // non-fatal
        }
        return origJson(payload);
      };
    }
    return next();
  });

  // Allow switching to Cloud Alignment at runtime even in dev build when enabled
  const cloudAlignRouter = createCloudAlignRouter(ctx);
  app.use((req, res, next) => {
    const cfg = ctx.loadConfig();
    if (cfg?.useCloudAlign || process.env.KARASTUDIO_USE_CLOUD_ALIGN === "1") {
      return cloudAlignRouter(req, res, next);
    }
    return next();
  });
  app.use(createAiAlignRouter(ctx));
  app.use(createExportRouter(ctx));

  // Enforce 5-clean / 7-hard daily Free quota on WebCodecs stream exports too
  // (WebCodecs frames cannot have backend watermark burned in, so exports 6..7 must use /api/export/render).
  app.post("/api/export/stream/start", async (req, res, next) => {
    try {
      if (!ctx.licenseGuard) return next();
      const b = req.body || {};
      const gate = ctx.licenseGuard.evaluateOutputGate({
        action: b.isBatch ? "export_batch" : "export_video",
        project: { id: b.projectId || "", proMeta: b.proMeta || b.subtitleStyle?.proMeta || {} },
        subtitleStyle: b.subtitleStyle || {},
        exportConfig: {
          resolution: b.resolution || (b.width && b.height ? `${b.width}x${b.height}` : "1080p"),
          customWidth: b.width || b.customWidth,
          customHeight: b.height || b.customHeight,
          fps: b.fps,
          formatMode: b.formatMode || b.alphaCodec || "mp4_h264",
          alphaMode: Boolean(b.alphaMode),
          forceKaramaxFreeWatermark: false
        },
        allowFreeWatermark: false
      });
      if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      if (!gate.isPro) {
        const quota = await consumeFreeExportQuota(ctx, {
          jobId: b.jobId ? String(b.jobId) : `wc_${Date.now()}`,
          allowFreeWatermark: false
        });
        if (!quota.allowed) {
          return res.status(quota.statusCode || 402).json(quota.payload);
        }
      }
      if (
        typeof ctx.refreshHardwareProfile === "function" &&
        (!ctx.hwProfile?.ffmpegAvailable || (ctx.hwProfile?.hasNvidiaGpu && !ctx.hwProfile?.hasNvenc))
      ) {
        ctx.refreshHardwareProfile(true);
      }
      return next();
    } catch (err) {
      return next(err);
    }
  });

  app.use(createStreamExportRouter(ctx));

  // Global Express 4-arg error middleware (prevents leaking raw stack traces or crashing process)
  app.use((err, _req, res, _next) => {
    const status = Number.isInteger(err?.statusCode)
      ? err.statusCode
      : Number.isInteger(err?.status)
        ? err.status
        : 500;
    const rawMsg = err instanceof Error ? err.message : String(err || "Internal server error");
    const safeMsg = typeof ctx.redactSecretText === "function" ? ctx.redactSecretText(rawMsg) : rawMsg;
    console.error(`[Karamax Backend Error ${status}]`, safeMsg);
    if (!res.headersSent) {
      res.status(status).json({ ok: false, error: safeMsg });
    }
  });

  return {
    app,
    projectRoot: ctx.projectRoot,
    unpackedRoot: ctx.unpackedRoot,
    dataRoot: ctx.dataRoot,
    tempDir: ctx.tempDir,
    outputDir: ctx.outputDir,
    accountStore: ctx.accountStore,
    licenseGuard: ctx.licenseGuard,
    pythonDaemon: ctx.pythonDaemon,
    updateJobProgress: ctx.updateJobProgress,
    terminateAllSubprocesses: ctx.terminateAllSubprocesses
  };
}

let utilityServerStarted = false;

function startBackendServerFromUtility() {
  if (utilityServerStarted) return;
  utilityServerStarted = true;
  process.on("uncaughtException", (err) => {
    console.error("[Karamax Backend] Uncaught exception:", err?.stack || err);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[Karamax Backend] Unhandled rejection:", reason);
  });

  const PORT = parseInt(process.env.PORT || "3008", 10);
  const instance = createServerApp();
  const server = instance.app.listen(PORT, "127.0.0.1", () => {
    console.log(`[Karamax] Backend listening on http://127.0.0.1:${PORT}`);
    setImmediate(() => {
      try {
        ensureAdobeBridgeRegistry(instance.unpackedRoot || instance.projectRoot);
      } catch {
        // non-fatal
      }
    });
    try {
      process.parentPort?.postMessage({ type: "ready", port: PORT });
    } catch {
      // ignore outside utilityProcess
    }
  });
  server.timeout = 0;
  server.requestTimeout = 0;
  server.keepAliveTimeout = 6e5;
  server.headersTimeout = 605e3;

  const gracefulExit = () => {
    try {
      instance.terminateAllSubprocesses();
    } catch {
      // ignore
    }
    try {
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1200).unref();
  };

  process.on("SIGINT", gracefulExit);
  process.on("SIGTERM", gracefulExit);
  try {
    process.parentPort?.on("message", (event) => {
      if (event?.data?.type === "shutdown") {
        gracefulExit();
      }
    });
  } catch {
    // ignore outside utilityProcess
  }
  return { server, instance };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isDirectRun) {
  startBackendServerFromUtility();
}

export {
  createServerApp,
  startBackendServerFromUtility
};
