import { cleanTemp, getTempStats } from "../tempGc.mjs";
import { Router as Router5 } from "express";
import fs18 from "fs";
import path19 from "path";

function createSystemRouter(ctx) {
  const router = Router5();
  router.get("/api/system/health", (_req, res) => {
    res.json({
      ok: true,
      app: "Karamax",
      version: ctx.appVersion || "1.4.0",
      uptimeSec: Math.round(process.uptime()),
      activeSubprocesses: ctx.activeProcs.size
    });
  });
  router.get("/api/system/status", (_req, res) => {
    const cfg = ctx.loadConfig();
    res.json({
      ok: true,
      hardware: ctx.hwProfile,
      config: ctx.sanitizeConfigForResponse(cfg),
      semaphores: {
        ai: { active: ctx.aiSemaphore.active, max: ctx.aiSemaphore.max, pending: ctx.aiSemaphore.pending },
        render: { active: ctx.renderSemaphore.active, max: ctx.renderSemaphore.max, pending: ctx.renderSemaphore.pending }
      }
    });
  });
  router.get(["/api/system/hardware-profile", "/api/system/hardware"], (_req, res) => {
    res.json(ctx.hwProfile);
  });
  router.post("/api/system/concurrency", (req, res) => {
    const aiMax = Number(req.body?.aiConcurrency);
    const renderMax = Number(req.body?.renderConcurrency);
    if (Number.isFinite(aiMax) && aiMax >= 1) ctx.aiSemaphore.setMaxConcurrency(Math.min(2, aiMax));
    if (Number.isFinite(renderMax) && renderMax >= 1) ctx.renderSemaphore.setMaxConcurrency(Math.min(4, renderMax));
    res.json({
      ok: true,
      aiConcurrency: ctx.aiSemaphore.max,
      renderConcurrency: ctx.renderSemaphore.max
    });
  });
  router.get("/api/config", (_req, res) => {
    res.json(ctx.sanitizeConfigForResponse(ctx.loadConfig()));
  });
  router.post("/api/config", (req, res) => {
    let payload = req.body;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        return res.status(400).json({ ok: false, error: "Config payload ph\u1EA3i l\xE0 JSON h\u1EE3p l\u1EC7." });
      }
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return res.status(400).json({ ok: false, error: "Config payload ph\u1EA3i l\xE0 m\u1ED9t \u0111\u1ED1i t\u01B0\u1EE3ng JSON." });
    }
    const updated = ctx.saveConfig(payload);
    return res.json({ ok: true, config: ctx.sanitizeConfigForResponse(updated) });
  });
  router.get("/api/system/temp-stats", (_req, res) => {
    try {
      const stats = getTempStats({
        tempDir: ctx.tempDir,
        uploadsDir: ctx.uploadsDir,
        projectsDir: ctx.projectsDir,
        activeSessionIds: ctx.collectActiveSessionIds(),
        activeRootFiles: ctx.collectActiveRootFiles()
      });
      res.json(stats);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/system/clean-temp", (req, res) => {
    try {
      const includeRecentOrphans = Boolean(req.body?.includeRecentOrphans);
      const maxAgeDays = typeof req.body?.maxAgeDays === "number" && Number.isFinite(req.body.maxAgeDays) && req.body.maxAgeDays >= 0 ? req.body.maxAgeDays : 7;
      const result = cleanTemp({
        tempDir: ctx.tempDir,
        uploadsDir: ctx.uploadsDir,
        projectsDir: ctx.projectsDir,
        includeRecentOrphans,
        maxAgeDays,
        activeSessionIds: ctx.collectActiveSessionIds(),
        activeRootFiles: ctx.collectActiveRootFiles()
      });
      if (result.abortedReason) {
        return res.status(409).json({
          ok: false,
          error: result.abortedReason,
          deletedSessions: [],
          deletedFiles: 0,
          freedBytes: 0,
          protectedCount: result.protectedCount,
          abortedReason: result.abortedReason
        });
      }
      return res.json({
        ok: true,
        deletedSessions: result.deletedSessions,
        deletedFiles: result.deletedFiles,
        freedBytes: result.freedBytes,
        protectedCount: result.protectedCount,
        ...result.skippedLockedCount ? { skippedLockedCount: result.skippedLockedCount } : {}
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/fonts", (req, res) => {
    try {
      const refresh = String(req.query.refresh || "") === "1";
      const catalog = ctx.fontLibrary.getCatalog(refresh);
      res.json({ ok: true, ...catalog });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/fonts/file/:id", (req, res) => {
    const id = String(req.params.id || "").replace(/[^a-fA-F0-9]/g, "");
    const fontPath = ctx.fontLibrary.getFontFilePathById(id);
    if (!fontPath || !fs18.existsSync(fontPath)) {
      return res.status(404).end("Font not found");
    }
    const ext = path19.extname(fontPath).toLowerCase();
    const mime = ext === ".otf" ? "font/otf" : ext === ".ttc" ? "font/collection" : "font/ttf";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.sendFile(fontPath);
  });
  router.post("/api/fonts/import", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const imported = ctx.fontLibrary.importFontFile(filePath);
      const catalog = ctx.fontLibrary.getCatalog();
      return res.json({ ok: true, font: imported, catalog });
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
  router.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    req.socket?.setTimeout?.(0);
    ctx.sseClients.add(res);
    try {
      res.write(": connected\n\n");
    } catch {
      ctx.sseClients.delete(res);
      return;
    }
    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(": ping\n\n");
      } catch {
        cleanup();
      }
    }, 2e4);
    heartbeat.unref?.();
    ctx.sseTimers.add(heartbeat);
    let cleaned = false;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      ctx.sseTimers.delete(heartbeat);
      ctx.sseClients.delete(res);
    }
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  });
  router.get("/api/batch/job-progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId) {
      return res.json(ctx.jobProgressMap.get(jobId) || null);
    }
    return res.json(Object.fromEntries(ctx.jobProgressMap.entries()));
  });
  router.post(["/api/jobs/cancel", "/api/export/cancel"], (req, res) => {
    const jobId = req.body?.jobId ? String(req.body.jobId) : void 0;
    ctx.terminateJobSubprocesses(jobId);
    res.json({ ok: true, cancelledJobId: jobId || "all" });
  });
  router.post("/api/system/shutdown", (_req, res) => {
    ctx.terminateAllSubprocesses();
    res.json({ ok: true });
  });
  return router;
}

export {
  createSystemRouter
};
