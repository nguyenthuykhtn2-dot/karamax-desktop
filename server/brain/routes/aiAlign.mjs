import { normalizeMashupLyricsBody } from "../mashup/textNorm.mjs";
import { Router } from "express";
import { createAiWorkerRunners } from "./aiWorkerRunners.mjs";
import { registerAiRegionRoutes } from "./aiRegionRoutes.mjs";
import { registerAiLyricsRoute } from "./aiLyricsRoute.mjs";
import { registerAiLearningRoutes } from "./aiLearningRoutes.mjs";

export function createAiAlignRouter(ctx) {
  const router = Router();
  router.use((req, _res, next) => {
    try {
      if (req.method === "POST" && String(req.path || req.url || "").startsWith("/api/ai/") && req.body && typeof req.body === "object") {
        normalizeMashupLyricsBody(req.body);
      }
    } catch {
    }
    next();
  });
  const runners = createAiWorkerRunners(ctx);
  registerAiRegionRoutes(router, ctx, runners);
  registerAiLyricsRoute(router, ctx, runners);
  registerAiLearningRoutes(router, ctx);
  return router;
}
