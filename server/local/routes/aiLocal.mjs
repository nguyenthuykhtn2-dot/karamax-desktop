import { resolveActiveGeminiModel, verifyGeminiApiKey } from "../geminiAudioAligner.mjs";
import { buildPythonWorkerEnv, resolvePythonBinary } from "../hardware.mjs";
import { extractAudioWav, extractWavPeaks } from "../media.mjs";
import { verifyElevenLabsApiKey } from "#runtime/parallelPipeline.mjs";
import { spawn as spawn4 } from "child_process";
import { Router } from "express";
import fs7 from "fs";
import path8 from "path";

export function createAiLocalRouter(ctx) {
  const router = Router();
  router.get("/api/ai/separate-progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId && ctx.jobProgressMap.has(jobId)) {
      const st = ctx.jobProgressMap.get(jobId);
      return res.json({ progress: st.separateProgress, message: st.separateMsg });
    }
    return res.json(ctx.getGlobalSeparate());
  });
  router.post("/api/ai/separate", async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const { audioPath, videoPath, jobId, chainLyrics = true } = req.body || {};
    let targetAudio = audioPath ? String(audioPath) : "";
    if ((!targetAudio || !fs7.existsSync(targetAudio)) && videoPath && fs7.existsSync(String(videoPath))) {
      const fallbackWav = path8.join(ctx.tempDir, `audio_source_${Date.now()}_${Math.floor(Math.random() * 9999)}.wav`);
      try {
        targetAudio = await extractAudioWav(String(videoPath), fallbackWav);
      } catch (err) {
        return res.status(500).json({ error: `Failed to extract audio: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    if (!targetAudio || !fs7.existsSync(targetAudio)) {
      return res.status(400).json({ error: `Source audio file not found: ${targetAudio}` });
    }
    ctx.updateJobProgress(jobId, { separateProgress: 3, separateMsg: "Waiting for AI GPU slot..." });
    const sepPriority = req.body?.isBatch ? -5 : 0;
    await ctx.aiSemaphore.acquire(jobId || null, sepPriority);
    let released = false;
    const releaseAi = (handoff) => {
      if (released) return;
      released = true;
      if (handoff && jobId && chainLyrics !== false) {
        ctx.aiSemaphore.releaseWithHandoff(jobId, 6e3);
      } else {
        ctx.aiSemaphore.release();
      }
    };
    const sourceSessionRef = ctx.acquireActiveSession(targetAudio);
    let outputSessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const runtimeRoot = ctx.unpackedRoot || ctx.projectRoot;
      const safeCwd = ctx.safeCwd || runtimeRoot;
      const pyBin = resolvePythonBinary(runtimeRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(runtimeRoot, "python_worker", "separate.py");
      const sessionId = `session_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      outputSessionRef = ctx.acquireActiveSession(sessionId);
      const sessionDir = path8.join(ctx.tempDir, sessionId);
      fs7.mkdirSync(sessionDir, { recursive: true });
      const enableDryVocal = req.body?.enableDryVocal !== void 0 ? Boolean(req.body.enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = req.body?.vocalEngine || cfg.vocalEngine || "spleeter";
      const effectiveStemFormat = ctx.normalizeStemFormat(req.body?.stemFormat ?? cfg.stemFormat);
      ctx.updateJobProgress(jobId, {
        separateProgress: 6,
        separateMsg: effectiveVocalEngine === "spleeter"
          ? "Initializing Karamax Stem Siêu nhanh (Spleeter FP16)..."
          : effectiveVocalEngine === "mdx"
            ? "Initializing UVR-MDX-NET ONNX..."
            : "Initializing Mel-Band RoFormer / UVR..."
      });
      const sepCliArgs = [targetAudio, sessionDir, "--vocal-engine", effectiveVocalEngine];
      if (!enableDryVocal) sepCliArgs.push("--no-dry-vocal");
      if (effectiveStemFormat === "flac") sepCliArgs.push("--stem-format", "flac");
      const sepArgs = [pyScript, ...sepCliArgs];
      const result = await ctx.runPythonStageWithFallback({
        method: "separate",
        cliArgs: sepCliArgs,
        jobId,
        timeoutMs: 9e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          separateProgress: pct,
          separateMsg: msg || "Separating beat & vocals..."
        }),
        mapDaemonResult: (parsed) => {
          const inst = String(parsed.instrumental || "");
          const voc = String(parsed.vocals || "");
          if (!inst || !fs7.existsSync(inst)) {
            throw new Error("Daemon separation missing instrumental output");
          }
          return {
            instrumental: inst,
            vocals: voc,
            vocalsDry: parsed.vocalsDry ? String(parsed.vocalsDry) : void 0,
            engine: String(parsed.engine || "uvr_mdx_net_inst_hq_3"),
            dryEngine: parsed.dryEngine ? String(parsed.dryEngine) : void 0
          };
        },
        fallbackSpawn: () => new Promise((resolve, reject) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, sepArgs, {
              cwd: safeCwd,
              env: buildPythonWorkerEnv(runtimeRoot),
              windowsHide: true
            }),
            jobId
          );
          let stderrBuf = "";
          let stdoutCarry = "";
          let finalPayload = null;
          proc.stdout?.on("data", (chunk) => {
            stdoutCarry += chunk.toString();
            const lines = stdoutCarry.split(/\r?\n/);
            stdoutCarry = lines.pop() || "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const parsed = JSON.parse(trimmed);
                if (typeof parsed.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    separateProgress: parsed.progress,
                    separateMsg: parsed.message || "Separating beat & vocals..."
                  });
                } else if (parsed.status === "success") {
                  finalPayload = {
                    instrumental: parsed.instrumental,
                    vocals: parsed.vocals,
                    vocalsDry: parsed.vocalsDry,
                    engine: parsed.engine || "uvr_mdx_net_inst_hq_3",
                    dryEngine: parsed.dryEngine
                  };
                } else if (parsed.status === "error") {
                  reject(new Error(parsed.error || "Separation worker failed"));
                }
              } catch {
              }
            }
          });
          proc.stderr?.on("data", (d) => {
            stderrBuf = (stderrBuf + d.toString()).slice(-1500);
          });
          proc.on("error", reject);
          proc.on("close", (code) => {
            if (finalPayload && fs7.existsSync(finalPayload.instrumental)) {
              resolve(finalPayload);
            } else {
              reject(
                new Error(
                  `Separation worker exited (${code}): ${ctx.redactSecretText(stderrBuf, ctx.getCachedGeminiApiKey()).slice(-400)}`
                )
              );
            }
          });
        })
      });
      releaseAi(true);
      if (result.vocalsDry && fs7.existsSync(result.vocalsDry)) {
        try {
          fs7.writeFileSync(
            path8.join(path8.dirname(result.vocalsDry), "vocals_dry.meta.json"),
            JSON.stringify({ engine: result.dryEngine || result.engine || effectiveVocalEngine }),
            "utf8"
          );
        } catch {
        }
      }
      ctx.updateJobProgress(jobId, { separateProgress: 100, separateMsg: "Beat separation complete!" });
      const instPeaks = extractWavPeaks(result.instrumental, 300);
      const vocalPeaks = extractWavPeaks(result.vocals, 300);
      const hasDry = Boolean(result.vocalsDry && fs7.existsSync(result.vocalsDry));
      return res.json({
        success: true,
        instrumentalPath: result.instrumental,
        vocalsPath: result.vocals,
        vocalsDryPath: hasDry ? result.vocalsDry : null,
        instrumentalUrl: `/temp/${sessionId}/${path8.basename(result.instrumental)}`,
        vocalsUrl: `/temp/${sessionId}/${path8.basename(result.vocals)}`,
        vocalsDryUrl: hasDry ? `/temp/${sessionId}/${path8.basename(result.vocalsDry)}` : null,
        instrumentalWaveform: instPeaks,
        vocalsWaveform: vocalPeaks,
        engine: result.engine,
        dryEngine: result.dryEngine || null
      });
    } catch (err) {
      releaseAi(false);
      return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(outputSessionRef);
      ctx.releaseActiveSession(sourceSessionRef);
    }
  });
  router.get("/api/ai/lyrics-progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId && ctx.jobProgressMap.has(jobId)) {
      const st = ctx.jobProgressMap.get(jobId);
      return res.json({ progress: st.lyricsProgress, message: st.lyricsMsg });
    }
    return res.json(ctx.getGlobalLyrics());
  });
  router.post("/api/ai/verify-gemini-key", async (req, res) => {
    const cfg = ctx.loadConfig();
    const apiKey = ctx.resolveEffectiveGeminiKey(req.body?.apiKey, cfg.geminiApiKey);
    try {
      const model = resolveActiveGeminiModel(String(req.body?.model || cfg.geminiModel || "gemini-flash-latest"));
      const result = await verifyGeminiApiKey(apiKey, model);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        ok: false,
        message: ctx.redactSecretText(err instanceof Error ? err.message : String(err), apiKey)
      });
    }
  });
  router.post("/api/ai/verify-elevenlabs-key", async (req, res) => {
    const cfg = ctx.loadConfig();
    const apiKey = ctx.resolveEffectiveElevenLabsKey(req.body?.apiKey, cfg.elevenLabsApiKey);
    try {
      const result = await verifyElevenLabsApiKey(apiKey);
      return res.json({
        ...result,
        message: ctx.redactSecretText(result?.message || "", apiKey)
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        message: ctx.redactSecretText(err instanceof Error ? err.message : String(err), apiKey)
      });
    }
  });
  router.post("/api/ai/prefetch-cancel", (req, res) => {
    const id = String(req.body?.prefetchId || "");
    const cancelled = id ? ctx.prefetchManager.cancel(id) : false;
    return res.json({ success: true, cancelled });
  });
  return router;
}
