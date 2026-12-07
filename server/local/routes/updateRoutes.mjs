// Karamax Local Auto-Updater Routes (/api/updates/*)
// Powers the 3-Tier Update Notification & Mandatory Upgrade UI Addon.

import { Router } from "express";
import { createAutoUpdater } from "../autoUpdater.mjs";

export function createUpdateRouter(ctx) {
  const router = Router();
  const updater = ctx.autoUpdater || createAutoUpdater(ctx);
  ctx.autoUpdater = updater;

  router.get("/api/updates/status", async (req, res) => {
    try {
      const shouldCheck = req.query.check === "1" || req.query.check === "true";
      if (shouldCheck) {
        await updater.checkForUpdates();
      }
      return res.json({ ok: true, ...updater.getStatusSnapshot() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });

  router.post("/api/updates/check", async (_req, res) => {
    try {
      const out = await updater.checkForUpdates();
      return res.json({
        ok: out.ok,
        code: out.code || out.check?.code || "OK",
        error: out.error || "",
        ...updater.getStatusSnapshot()
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });

  router.post("/api/updates/download", async (_req, res) => {
    try {
      const out = await updater.startDownload();
      if (!out.ok) {
        return res.status(400).json({
          ok: false,
          code: out.code || "DOWNLOAD_FAILED",
          error: out.error || "Không thể tải bản cập nhật.",
          download: out.download
        });
      }
      return res.status(out.started ? 202 : 200).json({
        ok: true,
        started: Boolean(out.started),
        alreadyRunning: Boolean(out.alreadyRunning),
        download: out.download
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });

  router.post("/api/updates/pause", (_req, res) => {
    return res.json(updater.pauseDownload());
  });

  router.post("/api/updates/cancel", (_req, res) => {
    return res.json(updater.cancelDownload());
  });

  router.post("/api/updates/apply", async (req, res) => {
    try {
      const dryRun = Boolean(req.body?.dryRun);
      const silent = Boolean(req.body?.silent);
      const autoLaunch = Boolean(req.body?.autoLaunch);
      const out = await updater.applyUpdate({ dryRun, silent, autoLaunch });
      if (!out.ok) {
        return res.status(400).json(out);
      }
      return res.json(out);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });

  return router;
}
