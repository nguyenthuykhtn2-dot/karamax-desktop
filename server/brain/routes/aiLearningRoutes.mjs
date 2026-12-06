import { addManualLexiconRule, buildLearningSummary, deleteLexiconRule, learnFromCloudTeacherRun, learnFromUserCorrection, resetLearningMemory } from "#runtime/aiSelfLearning.mjs";

export function registerAiLearningRoutes(router, ctx) {
  router.get("/api/ai/learning/status", (_req, res) => {
    try {
      return res.json({ success: true, summary: buildLearningSummary() });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/record", (req, res) => {
    try {
      const result = learnFromUserCorrection(req.body || {});
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/distill-cloud", (req, res) => {
    try {
      const result = learnFromCloudTeacherRun(req.body || {});
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/lexicon", (req, res) => {
    try {
      const body = req.body || {};
      const result = body.action === "delete"
        ? deleteLexiconRule({ type: body.type, key: body.key })
        : addManualLexiconRule({ wrong: body.wrong, right: body.right, hotword: body.hotword });
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/reset", (req, res) => {
    try {
      const result = resetLearningMemory({ clearDataset: Boolean(req.body?.clearDataset) });
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
