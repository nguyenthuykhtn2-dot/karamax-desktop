// Karamax Local Runtime Bootstrap Routes (/api/runtime/*)
// Powers the First-Run Setup Wizard & Runtime Manager UI.

import { Router } from "express";
import { createRuntimeBootstrapManager } from "../runtimeBootstrap.mjs";

export function createRuntimeRouter(ctx) {
  const router = Router();
  const manager = ctx.runtimeBootstrap || createRuntimeBootstrapManager(ctx);
  ctx.runtimeBootstrap = manager;

  router.get("/api/runtime/status", async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const status = manager.getStatus({ forceRefresh });
      const manifest = await manager.fetchManifest({ force: forceRefresh });
      const packsSummary = Object.values(manifest.packs || {}).map((p) => ({
        id: p.id,
        title: p.title,
        subtitle: p.subtitle,
        recommendedFor: p.recommendedFor,
        totalSizeMb: p.totalSizeMb,
        requiresNvidia: Boolean(p.requiresNvidia),
        minVramGb: p.minVramGb || 0,
        includesPack: p.includesPack || null,
        fileCount: (p.files || []).length
      }));
      return res.json({
        ok: true,
        status,
        manifestVersion: manifest.manifestVersion,
        manifestSource: manifest.source || "fallback",
        packs: packsSummary,
        download: manager.getDownloadState()
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });

  router.get("/api/runtime/manifest", async (req, res) => {
    try {
      const force = req.query.refresh === "1" || req.query.refresh === "true";
      const manifest = await manager.fetchManifest({ force });
      return res.json({ ok: true, manifest });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });

  router.post("/api/runtime/download", async (req, res) => {
    try {
      const packId = String(req.body?.packId || "default_cpu").trim();
      if (!["default_cpu", "rtx_roformer", "multilingual_turbo"].includes(packId)) {
        return res.status(400).json({ ok: false, error: `Gói runtime không hợp lệ: ${packId}` });
      }
      const result = await manager.startPackDownload(packId);
      return res.status(result.started ? 202 : 200).json({
        ok: true,
        started: Boolean(result.started),
        alreadyRunning: Boolean(result.alreadyRunning),
        alreadyInstalled: Boolean(result.alreadyInstalled),
        download: result.download
      });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err?.message || String(err) });
    }
  });

  router.post("/api/runtime/pause", (_req, res) => {
    const result = manager.pauseDownload();
    return res.json(result);
  });

  router.post("/api/runtime/cancel", (_req, res) => {
    const result = manager.cancelDownload();
    return res.json(result);
  });

  router.post("/api/runtime/verify", (_req, res) => {
    try {
      const status = manager.getStatus({ forceRefresh: true });
      return res.json({ ok: true, status, download: manager.getDownloadState() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });

  return router;
}
