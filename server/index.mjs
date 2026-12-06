import cors from "cors";
import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createStreamExportRouter } from "#runtime/webcodecsMuxer.mjs";
import { createServerContext } from "./local/routes/context.mjs";
import { streamLocalMedia } from "./local/media.mjs";
import { createSystemRouter } from "./local/routes/system.mjs";
import { createProjectsRouter } from "./local/routes/projects.mjs";
import { createMediaRouter } from "./local/routes/media.mjs";
import { createExportRouter } from "./local/routes/export.mjs";
import { createAiLocalRouter } from "./local/routes/aiLocal.mjs";
import { createAiAlignRouter } from "#align-router";

const SAYASUB_NOT_FOUND_ERROR = "Kh\xF4ng t\xECm th\u1EA5y tr\xECnh m\u1EDF t\u1EC7p (SayaSub2.exe) tr\xEAn m\xE1y.";

function createServerApp(options) {
  const projectRoot = options?.projectRoot || process.env.KARASTUDIO_PROJECT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const ctx = createServerContext({
    projectRoot,
    sayaSubNotFoundError: SAYASUB_NOT_FOUND_ERROR
  });

  const app = express();
  app.use(cors({
    exposedHeaders: ["Content-Range", "Accept-Ranges", "X-Sample-Rate", "X-Channels", "X-Samples-Count"]
  }));
  app.use(express.json({ limit: "50mb" }));
  app.use(express.text({ limit: "50mb", type: "text/plain" }));
  app.use(express.urlencoded({ extended: true, limit: "50mb" }));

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
  app.use(createProjectsRouter(ctx));
  app.use(createMediaRouter(ctx));
  app.use(createAiLocalRouter(ctx));
  app.use(createAiAlignRouter(ctx));
  app.use(createExportRouter(ctx));
  app.use(createStreamExportRouter(ctx));

  return {
    app,
    projectRoot: ctx.projectRoot,
    tempDir: ctx.tempDir,
    outputDir: ctx.outputDir,
    pythonDaemon: ctx.pythonDaemon,
    updateJobProgress: ctx.updateJobProgress,
    terminateAllSubprocesses: ctx.terminateAllSubprocesses
  };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isDirectRun) {
  const PORT = parseInt(process.env.PORT || "3008", 10);
  const instance = createServerApp();
  const server = instance.app.listen(PORT, "127.0.0.1", () => {
    console.log(`[Karamax] Backend listening on http://127.0.0.1:${PORT}`);
  });
  server.timeout = 0;
  server.keepAliveTimeout = 6e5;
  server.headersTimeout = 605e3;
  process.on("SIGINT", () => {
    instance.terminateAllSubprocesses();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    instance.terminateAllSubprocesses();
    process.exit(0);
  });
}

export {
  SAYASUB_NOT_FOUND_ERROR,
  createServerApp
};
