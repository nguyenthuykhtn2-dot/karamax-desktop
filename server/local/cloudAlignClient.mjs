import { Router } from "express";

/**
 * Cloud Alignment Client Router (Phase 1 stub -> activated in Phase 3-4).
 * Mounted ONLY when building with `--target=client-commercial`, completely
 * excluding `server/brain/` from the shipped client bundle.
 */
export function createCloudAlignRouter(ctx) {
  const router = Router();
  const getCloudBaseUrl = () => {
    const cfg = typeof ctx?.loadConfig === "function" ? ctx.loadConfig() : {};
    return String(process.env.KARASTUDIO_CLOUD_API_URL || cfg?.cloudApiUrl || "").trim().replace(/\/+$/, "");
  };

  const handleUnconfigured = (endpoint) => (_req, res) => {
    const baseUrl = getCloudBaseUrl();
    if (!baseUrl) {
      return res.status(503).json({
        ok: false,
        code: "CLOUD_ALIGN_NOT_CONFIGURED",
        endpoint,
        message: "Karamax Cloud Alignment Server (#3 + #5) chưa được cấu hình. Vui lòng đăng nhập tài khoản Karamax hoặc kết nối máy chủ."
      });
    }
    return res.status(501).json({
      ok: false,
      code: "CLOUD_ALIGN_PHASE4_PENDING",
      endpoint,
      cloudBaseUrl: baseUrl,
      message: "Kênh đồng bộ Karamax Cloud sẽ được kích hoạt đầy đủ ở Giai đoạn 4."
    });
  };

  router.post("/api/ai/prefetch-start", (_req, res) => {
    return res.json({ success: true, prefetchId: null, cloudMode: true });
  });
  router.post("/api/ai/realign-region", handleUnconfigured("/api/ai/realign-region"));
  router.post("/api/ai/transcribe-region", handleUnconfigured("/api/ai/transcribe-region"));
  router.post("/api/ai/detect-section-map", handleUnconfigured("/api/ai/detect-section-map"));
  router.post("/api/ai/align-stanza-anchors", handleUnconfigured("/api/ai/align-stanza-anchors"));
  router.post("/api/ai/forced-align", handleUnconfigured("/api/ai/forced-align"));
  router.post(["/api/ai/lyrics-align", "/api/ai/gemini-lyrics"], handleUnconfigured("/api/ai/lyrics-align"));

  router.get("/api/ai/learning/status", (_req, res) => {
    return res.json({ ok: true, cloudManaged: true, songsLearned: 0 });
  });
  router.post("/api/ai/learning/record", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/distill-cloud", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/lexicon", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/reset", (_req, res) => res.json({ ok: true, cloudManaged: true }));

  return router;
}
