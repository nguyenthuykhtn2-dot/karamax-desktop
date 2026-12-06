import { buildPythonWorkerEnv, resolvePythonBinary } from "../../local/hardware.mjs";
import { DaemonCancelledError } from "../../local/pythonDaemon.mjs";
import { spawn as spawn4 } from "child_process";
import crypto2 from "crypto";
import fs7 from "fs";
import path8 from "path";

export function createAiWorkerRunners(ctx) {
  async function runSherpaAligner(vocalsPath, jobId, priority = 10) {
    ctx.updateJobProgress(jobId, { lyricsProgress: 12, lyricsMsg: "Running Sherpa-ONNX Zipformer-VI (CPU)..." });
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const outJson = path8.join(ctx.tempDir, `sherpa_aligned_${suffix}.json`);
    try {
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(ctx.projectRoot, "python_worker", "sherpa_aligner.py");
      if (!fs7.existsSync(pyScript)) return null;
      const cliArgs = ["--vocals", vocalsPath, "--output-json", outJson];
      await ctx.runPythonStageWithFallback({
        method: "sherpa_align",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          lyricsProgress: pct,
          lyricsMsg: msg || "Sherpa-ONNX Zipformer-VI..."
        }),
        mapDaemonResult: () => {
          if (!fs7.existsSync(outJson)) {
            throw new Error("Daemon sherpa_align did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, [pyScript, ...cliArgs], {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (fs7.existsSync(outJson)) {
        const raw = JSON.parse(fs7.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw) && raw.length > 0) return raw;
      }
      return null;
    } catch {
      return null;
    } finally {
      ctx.aiSemaphore.release();
      try {
        if (fs7.existsSync(outJson)) fs7.unlinkSync(outJson);
      } catch {
      }
    }
  }
  function formatOfflineAsrLabel(modelName) {
    const key = String(modelName || "medium").trim().toLowerCase();
    if (key === "qwen3-asr-1.7b-lyrics-vi") return "Qwen3-ASR 1.7B Lyrics-VI";
    if (key === "phowhisper-medium") return "PhoWhisper Medium";
    if (key === "phowhisper-large") return "PhoWhisper Large";
    return `Faster-Whisper (${modelName})`;
  }
  async function runWhisperAligner(vocalsPath, lyricsHintJsonPath, promptText, modelName, jobId, hotwordsText, priority = 10, ctcEngineOverride) {
    ctx.updateJobProgress(jobId, { lyricsProgress: 5, lyricsMsg: `Starting ${formatOfflineAsrLabel(modelName)}...` });
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const outJson = path8.join(ctx.tempDir, `whisper_aligned_${suffix}.json`);
    const hotwordsPath = hotwordsText && hotwordsText.trim() ? path8.join(ctx.tempDir, `whisper_hotwords_${suffix}.txt`) : null;
    try {
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(ctx.projectRoot, "python_worker", "vocal_transcribe_align.py");
      const effectiveCtcForAsr = String(ctcEngineOverride || cfg.ctcEngine || "auto");
      const cliArgs = [
        "--vocals",
        vocalsPath,
        "--output-json",
        outJson,
        "--model",
        modelName,
        "--cpu-threads",
        String(ctx.hwProfile.cpuThreadsPerWorker || 4),
        "--ctc-engine",
        effectiveCtcForAsr
      ];
      if (lyricsHintJsonPath && fs7.existsSync(lyricsHintJsonPath)) {
        cliArgs.push("--lyrics-json", lyricsHintJsonPath);
      }
      if (hotwordsPath && hotwordsText) {
        fs7.writeFileSync(hotwordsPath, hotwordsText, "utf8");
        cliArgs.push("--hotwords-file", hotwordsPath);
      }
      if (promptText) {
        cliArgs.push("--prompt", promptText);
      }
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "transcribe",
        cliArgs,
        jobId,
        timeoutMs: 6e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          lyricsProgress: pct,
          lyricsMsg: msg || "Aligning vocals..."
        }),
        mapDaemonResult: () => {
          if (!fs7.existsSync(outJson)) {
            throw new Error("Daemon transcribe did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const lines = carry.split(/\r?\n/);
            carry = lines.pop() || "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: p.progress,
                    lyricsMsg: p.message || "Aligning vocals..."
                  });
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs7.existsSync(outJson)) {
        const raw = JSON.parse(fs7.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw) && raw.length > 0) {
          return raw;
        }
      }
      return null;
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [outJson, hotwordsPath]) {
        if (!fp) continue;
        try {
          if (fs7.existsSync(fp)) fs7.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function runTargetedHoleWhisper(vocalsPath, holeSpecs, modelName, promptText, jobId, priority = 11) {
    if (!vocalsPath || !fs7.existsSync(vocalsPath) || holeSpecs.length === 0) return [];
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 68,
      lyricsMsg: `Qu\xE9t b\u1ED5 sung ${holeSpecs.length} \u0111o\u1EA1n gi\u1ECDng h\xE1t c\xF2n thi\u1EBFu l\u1EDDi...`
    });
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const holesJson = path8.join(ctx.tempDir, `whisper_holes_in_${suffix}.json`);
    const outJson = path8.join(ctx.tempDir, `whisper_holes_out_${suffix}.json`);
    try {
      fs7.writeFileSync(
        holesJson,
        JSON.stringify(
          holeSpecs.map((h) => ({
            start: h.start,
            end: h.end,
            hotwords: h.hotwords
          }))
        ),
        "utf8"
      );
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(ctx.projectRoot, "python_worker", "vocal_transcribe_align.py");
      const cliArgs = [
        "--vocals",
        vocalsPath,
        "--holes-json",
        holesJson,
        "--output-json",
        outJson,
        "--model",
        modelName,
        "--cpu-threads",
        String(ctx.hwProfile.cpuThreadsPerWorker || 4)
      ];
      if (promptText) cliArgs.push("--prompt", promptText);
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "transcribe",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        mapDaemonResult: () => {
          if (!fs7.existsSync(outJson)) {
            throw new Error("Daemon targeted hole whisper did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs7.existsSync(outJson)) {
        const raw = JSON.parse(fs7.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw)) {
          return raw;
        }
      }
      return [];
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [holesJson, outJson]) {
        try {
          if (fs7.existsSync(fp)) fs7.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function ensureDryVocalsForAi(vocalsPath, enableDryVocal, jobId, vocalEngineOverride, priority = 8) {
    if (!enableDryVocal || !vocalsPath || !fs7.existsSync(vocalsPath)) return vocalsPath;
    const baseLower = path8.basename(vocalsPath).toLowerCase();
    if (baseLower === "vocals_dry.wav" || baseLower === "vocals_dry.flac") return vocalsPath;
    const cfg = ctx.loadConfig();
    const effectiveVocalEngine = vocalEngineOverride || cfg.vocalEngine || "auto";
    const wantRoformer = effectiveVocalEngine === "roformer" || effectiveVocalEngine === "auto" && ctx.hwProfile.hasNvidiaGpu;
    const preferredExt = path8.extname(vocalsPath).toLowerCase() === ".flac" || ctx.normalizeStemFormat(cfg.stemFormat) === "flac" ? ".flac" : ".wav";
    const vocalsDir = path8.dirname(vocalsPath);
    const siblingCandidates = [.../* @__PURE__ */ new Set([`vocals_dry${preferredExt}`, "vocals_dry.wav", "vocals_dry.flac"])].map(
      (name) => path8.join(vocalsDir, name)
    );
    const siblingDry = path8.join(vocalsDir, `vocals_dry${preferredExt}`);
    const siblingMeta = path8.join(vocalsDir, "vocals_dry.meta.json");
    try {
      const existingDry = siblingCandidates.find((p) => fs7.existsSync(p) && fs7.statSync(p).size > 16e3);
      if (existingDry) {
        let metaEngine = "";
        if (fs7.existsSync(siblingMeta)) {
          try {
            metaEngine = String(JSON.parse(fs7.readFileSync(siblingMeta, "utf8"))?.engine || "");
          } catch {
            metaEngine = "";
          }
        }
        if (!wantRoformer || metaEngine.includes("roformer")) {
          return existingDry;
        }
      }
    } catch {
    }
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 6,
      lyricsMsg: wantRoformer ? "\u0110ang kh\u1EED vang/nh\u1EA1i SOTA (Mel-Band RoFormer 19.2dB GPU) t\u1EA1o gi\u1ECDng kh\xF4 cho AI..." : "\u0110ang kh\u1EED vang/nh\u1EA1i (UVR De-Reverb) t\u1EA1o gi\u1ECDng kh\xF4 cho AI..."
    });
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    try {
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(ctx.projectRoot, "python_worker", "separate.py");
      let resolvedDryEngine = wantRoformer ? "roformer_dereverb" : "dereverb_hq";
      const dereverbCliArgs = [
        "--dereverb-only",
        vocalsPath,
        "--output-dry",
        siblingDry,
        "--vocal-engine",
        effectiveVocalEngine
      ];
      if (preferredExt === ".flac") {
        dereverbCliArgs.push("--stem-format", "flac");
      }
      const dereverbArgs = [pyScript, ...dereverbCliArgs];
      await ctx.runPythonStageWithFallback({
        method: "separate",
        cliArgs: dereverbCliArgs,
        jobId,
        timeoutMs: 6e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          lyricsProgress: Math.min(18, 6 + Math.round(pct * 0.12)),
          lyricsMsg: msg || "\u0110ang kh\u1EED vang gi\u1ECDng h\xE1t..."
        }),
        mapDaemonResult: (res) => {
          if (res.engine) {
            resolvedDryEngine = String(res.engine);
          }
          if (!fs7.existsSync(siblingDry)) {
            throw new Error("Daemon dereverb did not produce vocals_dry output");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, dereverbArgs, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: Math.min(18, 6 + Math.round(p.progress * 0.12)),
                    lyricsMsg: p.message || "\u0110ang kh\u1EED vang gi\u1ECDng h\xE1t..."
                  });
                } else if (p.status === "success" && p.engine) {
                  resolvedDryEngine = String(p.engine);
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (fs7.existsSync(siblingDry) && fs7.statSync(siblingDry).size > 16e3) {
        try {
          fs7.writeFileSync(siblingMeta, JSON.stringify({ engine: resolvedDryEngine }), "utf8");
        } catch {
        }
        return siblingDry;
      }
    } catch (err) {
      if (err instanceof DaemonCancelledError) throw err;
    } finally {
      ctx.aiSemaphore.release();
    }
    return vocalsPath;
  }
  async function runCtcPhraseSpotter(vocalsPath, mode, payload, ctcEngine = "wav2vec2_vi", jobId, priority = 11) {
    if (!vocalsPath || !fs7.existsSync(vocalsPath)) return null;
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inJson = path8.join(ctx.tempDir, `spotter_in_${suffix}.json`);
    const outJson = path8.join(ctx.tempDir, `spotter_out_${suffix}.json`);
    try {
      fs7.writeFileSync(inJson, JSON.stringify(payload), "utf8");
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(ctx.projectRoot, "python_worker", "ctc_phrase_spotter.py");
      const cliArgs = [
        vocalsPath,
        "--mode",
        mode,
        "--input-json",
        inJson,
        "--output-json",
        outJson,
        "--ctc-engine",
        ctcEngine === "mms_fa" ? "mms_fa" : ctcEngine === "lyric_align_vi" ? "lyric_align_vi" : "wav2vec2_vi"
      ];
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "ctc_spot",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        onProgress: (pct, msg) => {
          if (jobId) {
            ctx.updateJobProgress(jobId, {
              lyricsProgress: Math.min(82, 70 + Math.round(pct * 0.12)),
              lyricsMsg: msg || "\u0110ang d\xF2 \xE2m v\u1ECB CTC Wav2Vec2-VN..."
            });
          }
        },
        mapDaemonResult: () => {
          if (!fs7.existsSync(outJson)) {
            throw new Error("Daemon ctc_spot did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number" && jobId) {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: Math.min(82, 70 + Math.round(p.progress * 0.12)),
                    lyricsMsg: p.message || "\u0110ang d\xF2 \xE2m v\u1ECB CTC Wav2Vec2-VN..."
                  });
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs7.existsSync(outJson)) {
        return JSON.parse(fs7.readFileSync(outJson, "utf8"));
      }
      return null;
    } catch (err) {
      if (err instanceof DaemonCancelledError) throw err;
      return null;
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [inJson, outJson]) {
        try {
          if (fs7.existsSync(fp)) fs7.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function runAcousticRepeatMatcher(vocalsPath, lines, jobId) {
    if (!vocalsPath || !fs7.existsSync(vocalsPath) || lines.length < 5) {
      return { lines, repairedEvents: [] };
    }
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 70,
      lyricsMsg: "\u0110ang \u0111\u1ED1i chi\u1EBFu ph\u1ED5 \xE2m thanh (Acoustic DTW) ph\u1EE5c h\u1ED3i \u0111i\u1EC7p kh\xFAc l\u1EB7p..."
    });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inJson = path8.join(ctx.tempDir, `dtw_in_${suffix}.json`);
    const outJson = path8.join(ctx.tempDir, `dtw_out_${suffix}.json`);
    try {
      fs7.writeFileSync(inJson, JSON.stringify(lines), "utf8");
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(ctx.projectRoot, "python_worker", "acoustic_repeat_match.py");
      let repairedEvents = [];
      const cliArgs = ["--vocals", vocalsPath, "--lines-json", inJson, "--output-json", outJson];
      await ctx.runPythonStageWithFallback({
        method: "acoustic_repeat",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        mapDaemonResult: (rpcRes) => {
          if (Array.isArray(rpcRes.repairedEvents)) {
            repairedEvents = rpcRes.repairedEvents;
          }
          if (!fs7.existsSync(outJson)) {
            throw new Error("Daemon acoustic_repeat did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, [pyScript, ...cliArgs], {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (p.status === "success" && Array.isArray(p.repairedEvents)) {
                  repairedEvents = p.repairedEvents;
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs7.existsSync(outJson)) {
        const raw = JSON.parse(fs7.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw) && raw.length > 0) {
          return { lines: raw, repairedEvents };
        }
      }
      return { lines, repairedEvents: [] };
    } catch (err) {
      if (err instanceof DaemonCancelledError) throw err;
      return { lines, repairedEvents: [] };
    } finally {
      for (const fp of [inJson, outJson]) {
        try {
          if (fs7.existsSync(fp)) fs7.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function runCtcForcedAligner(vocalsPath, lines, mode = "anchored", ktvLeadMs = 15, jobId, holeSpecs, options) {
    if (!vocalsPath || !fs7.existsSync(vocalsPath)) return null;
    if (mode !== "stanzas" && lines.length === 0) return null;
    if (mode === "stanzas" && (!options?.stanzas || options.stanzas.length === 0)) return null;
    const cfg = ctx.loadConfig();
    const ctcEngine = options?.ctcEngine || cfg.ctcEngine || "auto";
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 72,
      lyricsMsg: `Running GPU CTC Forced Alignment (${ctcEngine === "mms_fa" ? "MMS_FA" : ctcEngine === "lyric_align_vi" ? "Lyric-Align Large-VI" : "Wav2Vec2-VN / MMS_FA"} \xB120ms)...`
    });
    const alignPriority = Number.isFinite(Number(options?.priority)) ? Number(options.priority) : 12;
    await ctx.aiSemaphore.acquire(jobId || null, alignPriority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inJson = path8.join(ctx.tempDir, `ctc_in_${suffix}.json`);
    const outJson = path8.join(ctx.tempDir, `ctc_out_${suffix}.json`);
    const stanzasJson = mode === "stanzas" && options?.stanzas ? path8.join(ctx.tempDir, `ctc_stanzas_${suffix}.json`) : null;
    const holeCandJson = mode === "anchored" && holeSpecs && holeSpecs.length > 0 ? path8.join(ctx.tempDir, `ctc_holes_${suffix}.json`) : null;
    try {
      fs7.writeFileSync(inJson, JSON.stringify(lines), "utf8");
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path8.join(ctx.projectRoot, "python_worker", "ctc_forced_align.py");
      const cliArgs = [
        "--vocals",
        vocalsPath,
        "--lines-json",
        inJson,
        "--output-json",
        outJson,
        "--mode",
        mode,
        "--ctc-engine",
        ctcEngine,
        "--ktv-lead-ms",
        String(Math.max(0, Number.isFinite(ktvLeadMs) ? ktvLeadMs : 15))
      ];
      if (mode === "region" && typeof options?.regionStart === "number" && typeof options?.regionEnd === "number") {
        cliArgs.push("--region-start", String(options.regionStart), "--region-end", String(options.regionEnd));
      }
      if (stanzasJson && options?.stanzas) {
        fs7.writeFileSync(stanzasJson, JSON.stringify(options.stanzas), "utf8");
        cliArgs.push("--stanzas-json", stanzasJson);
      }
      if (holeCandJson && holeSpecs) {
        fs7.writeFileSync(
          holeCandJson,
          JSON.stringify(
            holeSpecs.map((h) => ({
              start: h.start,
              end: h.end,
              role: h.role,
              candidates: h.candidates,
              controls: h.controls
            }))
          ),
          "utf8"
        );
        cliArgs.push("--hole-candidates-json", holeCandJson);
      }
      if (options?.beatAudioPath && fs7.existsSync(options.beatAudioPath)) {
        cliArgs.push("--beat-audio", options.beatAudioPath);
        const beatHash = crypto2.createHash("sha1").update(String(options.beatAudioPath)).digest("hex").slice(0, 12);
        const beatCachePath = options.beatGridJsonPath || path8.join(ctx.tempDir, `beat_grid_${beatHash}.json`);
        cliArgs.push("--beat-grid-json", beatCachePath);
      }
      if (options?.disableBeatSnap) {
        cliArgs.push("--disable-beat-snap");
      }
      if (options?.disableAcousticOnset) {
        cliArgs.push("--disable-acoustic-onset");
      }
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "ctc_align",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          lyricsProgress: pct,
          lyricsMsg: msg || "CTC Forced Alignment..."
        }),
        mapDaemonResult: () => {
          if (!fs7.existsSync(outJson)) {
            throw new Error("Daemon ctc_align did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn4(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: p.progress,
                    lyricsMsg: p.message || "CTC Forced Alignment..."
                  });
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs7.existsSync(outJson)) {
        const raw = JSON.parse(fs7.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw) && raw.length > 0) {
          return raw;
        }
      }
      return null;
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [inJson, outJson, holeCandJson, stanzasJson]) {
        if (!fp) continue;
        try {
          if (fs7.existsSync(fp)) fs7.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  function resolveBeatAudioPath(reqBody, targetAudio) {
    const candidates = [
      reqBody?.beatAudioPath,
      reqBody?.instrumentalPath,
      reqBody?.audioPath
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.trim() && fs7.existsSync(c)) {
        return c;
      }
    }
    if (targetAudio) {
      const dir = path8.dirname(targetAudio);
      for (const name of ["instrumental.wav", "instrumental.flac", "no_vocals.wav", "no_vocals.flac"]) {
        const sibling = path8.join(dir, name);
        if (fs7.existsSync(sibling)) return sibling;
      }
    }
    return void 0;
  }
  return {
    runSherpaAligner,
    formatOfflineAsrLabel,
    runWhisperAligner,
    runTargetedHoleWhisper,
    ensureDryVocalsForAi,
    runCtcPhraseSpotter,
    runAcousticRepeatMatcher,
    runCtcForcedAligner,
    resolveBeatAudioPath
  };
}
