import { createAccountStore } from "../accountStore.mjs";
import { FontLibraryManager } from "../fonts.mjs";
import { redactSecret, resolveActiveGeminiModel } from "../geminiAudioAligner.mjs";
import { bootstrapBinPaths, buildPythonWorkerEnv, detectHardwareProfile, invalidateHardwareCache, resolvePythonBinary } from "../hardware.mjs";
import { createLicenseGuard } from "../licenseGuard.mjs";
import { resolveSafeCwd, resolveUnpackedRoot } from "../../../shared/runtimePaths.mjs";
import { ProjectWorkspaceStore } from "../projects.mjs";
import { DaemonCancelledError, PythonDaemonManager } from "../pythonDaemon.mjs";
import { AsyncSemaphore } from "../semaphore.mjs";
import {
  decryptSecretValue,
  encryptSecretValue,
  hasMasterSecretKey,
  isEncryptedSecret,
  writeFileAtomicUtf8
} from "../secretStore.mjs";
import { cleanTemp, collectProtectedReferences } from "../tempGc.mjs";
import { TemplateStore } from "../templates.mjs";
import { ParallelPrefetchManager, resolveElevenLabsModel } from "#runtime/parallelPipeline.mjs";
import { enforceTempMaxSize, initUserDataLayout, migrateLegacyUserData } from "#runtime/userDataPaths.mjs";
import { execSync as execSync3 } from "child_process";
import fs12 from "fs";
import os3 from "os";
import path13 from "path";

function createServerContext(options) {
  const projectRoot = options.projectRoot;
  const unpackedRoot = resolveUnpackedRoot(projectRoot);
  const safeCwd = resolveSafeCwd(projectRoot);
  let appVersion = "1.4.0";
  try {
    const pkgPath = path13.join(projectRoot, "package.json");
    if (fs12.existsSync(pkgPath)) {
      const parsedPkg = JSON.parse(fs12.readFileSync(pkgPath, "utf8"));
      if (parsedPkg?.version) appVersion = String(parsedPkg.version);
    }
  } catch {
    // fallback version
  }
  const udLayout = initUserDataLayout(unpackedRoot);
  migrateLegacyUserData(unpackedRoot, udLayout);
  const dataRoot = udLayout.dataRoot;
  const tempDir = udLayout.tempDir;
  const outputDir = udLayout.outputDir;
  const uploadsDir = udLayout.uploadsDir;
  const thumbsCacheDir = udLayout.thumbsCacheDir;
  const configPath = udLayout.configPath;
  const defaultExportDir = path13.join(os3.homedir(), "Videos", "KaraStudio_Output");
  const projectsDir = udLayout.projectsDir;
  if (!process.env.KARASTUDIO_USER_DATA) {
    process.env.KARASTUDIO_USER_DATA = dataRoot;
  }
  function normalizeStemFormat(raw) {
    const v = String(raw || "").trim().toLowerCase();
    if (v === "wav") return "wav";
    return "flac";
  }
  function normalizeCommercialCtcEngine(raw) {
    const v = String(raw || "wav2vec2_vi").trim().toLowerCase();
    if (v === "wav2vec2_vi" || v === "wav2vec2_en" || v === "qwen3_global" || v === "auto") return v;
    return "wav2vec2_vi";
  }
  function normalizeCommercialWhisperModel(raw) {
    const v = String(raw || "large-v3-turbo").trim().toLowerCase();
    if (v === "large-v3") return "large-v3";
    return "large-v3-turbo";
  }
  function isMaskedOrEmptyApiKey(value) {
    if (typeof value !== "string") return true;
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (trimmed.toUpperCase() === "[REDACTED]") return true;
    if (/^[•*·\s]+$/.test(trimmed)) return true;
    if (trimmed.includes("\u2022\u2022\u2022\u2022") || trimmed.includes("***")) return true;
    return false;
  }
  function sanitizeConfigForResponse(cfg) {
    const hasKey = Boolean((cfg.geminiApiKey || "").trim());
    const hasElevenKey = Boolean((cfg.elevenLabsApiKey || "").trim());
    return {
      ...cfg,
      stemFormat: normalizeStemFormat(cfg.stemFormat),
      geminiApiKey: "",
      hasGeminiApiKey: hasKey,
      elevenLabsApiKey: "",
      hasElevenLabsApiKey: hasElevenKey
    };
  }
  function resolveEffectiveGeminiKey(incoming, savedKey) {
    if (typeof incoming === "string" && !isMaskedOrEmptyApiKey(incoming)) {
      return incoming.trim();
    }
    return String(savedKey || "").trim();
  }
  function resolveEffectiveElevenLabsKey(incoming, savedKey) {
    if (typeof incoming === "string" && !isMaskedOrEmptyApiKey(incoming)) {
      return incoming.trim();
    }
    return String(savedKey || "").trim();
  }
  let cachedGeminiApiKey = "";
  let cachedElevenLabsApiKey = "";
  const activeExtraSecrets = /* @__PURE__ */ new Map();
  function acquireExtraSecrets(secrets) {
    if (!secrets || secrets.length === 0) return;
    for (const raw of secrets) {
      const s = typeof raw === "string" ? raw.trim() : "";
      if (s.length >= 4) {
        activeExtraSecrets.set(s, (activeExtraSecrets.get(s) || 0) + 1);
      }
    }
  }
  function releaseExtraSecrets(secrets) {
    if (!secrets || secrets.length === 0) return;
    for (const raw of secrets) {
      const s = typeof raw === "string" ? raw.trim() : "";
      if (s.length < 4) continue;
      const prev = activeExtraSecrets.get(s) || 0;
      if (prev <= 1) activeExtraSecrets.delete(s);
      else activeExtraSecrets.set(s, prev - 1);
    }
  }
  function redactSecretText(msg, secret) {
    if (!msg) return msg;
    const allSecrets = /* @__PURE__ */ new Set();
    if (cachedGeminiApiKey && cachedGeminiApiKey.trim().length >= 4) {
      allSecrets.add(cachedGeminiApiKey.trim());
    }
    if (cachedElevenLabsApiKey && cachedElevenLabsApiKey.trim().length >= 4) {
      allSecrets.add(cachedElevenLabsApiKey.trim());
    }
    for (const s of activeExtraSecrets.keys()) {
      allSecrets.add(s);
    }
    if (Array.isArray(secret)) {
      for (const item of secret) {
        if (typeof item === "string" && item.trim().length >= 4) allSecrets.add(item.trim());
      }
    } else if (typeof secret === "string" && secret.trim().length >= 4) {
      allSecrets.add(secret.trim());
    }
    let out = msg;
    for (const s of allSecrets) {
      out = redactSecret(out, s);
    }
    return out;
  }
  const ALLOWED_CONFIG_KEYS = /* @__PURE__ */ new Set([
    "exportDir",
    "whisperModel",
    "ctcEngine",
    "vocalEngine",
    "ktvLeadMs",
    "enableDryVocal",
    "stemFormat",
    "enableCtcPhraseSpotter",
    "useGeminiAudio",
    "geminiMode",
    "geminiApiKey",
    "geminiModel",
    "useElevenLabsScribe",
    "elevenLabsApiKey",
    "elevenLabsModel",
    "parallelPipelineEnabled",
    "cloudFastSkipCtc",
    "smartFuseCustomLyrics",
    "enableSelfCorrection",
    "enableSelfLearning",
    "enableCloudDistillation",
    "savedGlobalActors",
    "cloudApiUrl",
    "useCloudAlign"
  ]);
  function writeConfigAtomicEncrypted(cfgObj) {
    const toDisk = {
      ...cfgObj,
      geminiApiKey: cfgObj.geminiApiKey ? encryptSecretValue(cfgObj.geminiApiKey) : "",
      elevenLabsApiKey: cfgObj.elevenLabsApiKey ? encryptSecretValue(cfgObj.elevenLabsApiKey) : ""
    };
    writeFileAtomicUtf8(configPath, JSON.stringify(toDisk, null, 2));
  }
  function loadConfig() {
    const defaults = {
      exportDir: defaultExportDir,
      whisperModel: "large-v3-turbo",
      ctcEngine: "wav2vec2_vi",
      vocalEngine: "spleeter",
      ktvLeadMs: 15,
      enableDryVocal: true,
      stemFormat: "flac",
      enableCtcPhraseSpotter: true,
      useGeminiAudio: false,
      geminiMode: "rescue",
      geminiApiKey: "",
      geminiModel: "gemini-flash-latest",
      useElevenLabsScribe: false,
      elevenLabsApiKey: "",
      elevenLabsModel: "scribe_v2",
      parallelPipelineEnabled: true,
      cloudFastSkipCtc: false,
      smartFuseCustomLyrics: true,
      enableSelfCorrection: true,
      enableSelfLearning: true,
      enableCloudDistillation: true
    };
    try {
      if (fs12.existsSync(configPath)) {
        const rawDisk = JSON.parse(fs12.readFileSync(configPath, "utf8"));
        const rawGemini = String(rawDisk?.geminiApiKey || "");
        const rawEleven = String(rawDisk?.elevenLabsApiKey || "");
        const merged = { ...defaults, ...rawDisk };
        merged.geminiApiKey = decryptSecretValue(rawGemini);
        merged.elevenLabsApiKey = decryptSecretValue(rawEleven);
        merged.geminiModel = resolveActiveGeminiModel(merged.geminiModel);
        merged.elevenLabsModel = resolveElevenLabsModel(merged.elevenLabsModel);
        merged.stemFormat = normalizeStemFormat(merged.stemFormat);
        merged.ctcEngine = normalizeCommercialCtcEngine(merged.ctcEngine);
        merged.whisperModel = normalizeCommercialWhisperModel(merged.whisperModel);
        if (merged.useGeminiAudio && merged.useElevenLabsScribe) {
          merged.useElevenLabsScribe = false;
        }
        // Auto-migrate legacy plaintext BYOK API keys to AES-256-GCM when DPAPI master key is available
        if (hasMasterSecretKey()) {
          const needsMigrate = (rawGemini.trim() && !isEncryptedSecret(rawGemini)) || (rawEleven.trim() && !isEncryptedSecret(rawEleven));
          if (needsMigrate) {
            try {
              writeConfigAtomicEncrypted(merged);
            } catch {
            }
          }
        }
        cachedGeminiApiKey = String(merged.geminiApiKey || "");
        cachedElevenLabsApiKey = String(merged.elevenLabsApiKey || "");
        return merged;
      }
    } catch {
    }
    cachedGeminiApiKey = "";
    cachedElevenLabsApiKey = "";
    return defaults;
  }
  function saveConfig(patch) {
    const current = loadConfig();
    const safePatchObj = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const { clearGeminiApiKey, clearElevenLabsApiKey } = safePatchObj;
    const cleanPatch = {};
    for (const [key, val] of Object.entries(safePatchObj)) {
      if (ALLOWED_CONFIG_KEYS.has(key)) {
        cleanPatch[key] = val;
      }
    }
    let nextGeminiKey = current.geminiApiKey || "";
    if (clearGeminiApiKey === true) {
      nextGeminiKey = "";
    } else if ("geminiApiKey" in cleanPatch) {
      if (!isMaskedOrEmptyApiKey(cleanPatch.geminiApiKey)) {
        nextGeminiKey = String(cleanPatch.geminiApiKey).trim();
      }
    }
    let nextElevenKey = current.elevenLabsApiKey || "";
    if (clearElevenLabsApiKey === true) {
      nextElevenKey = "";
    } else if ("elevenLabsApiKey" in cleanPatch) {
      if (!isMaskedOrEmptyApiKey(cleanPatch.elevenLabsApiKey)) {
        nextElevenKey = String(cleanPatch.elevenLabsApiKey).trim();
      }
    }
    const merged = {
      ...current,
      ...cleanPatch,
      geminiApiKey: nextGeminiKey,
      elevenLabsApiKey: nextElevenKey
    };
    if (cleanPatch.useGeminiAudio === true && cleanPatch.useElevenLabsScribe !== true) {
      merged.useElevenLabsScribe = false;
    } else if (cleanPatch.useElevenLabsScribe === true && cleanPatch.useGeminiAudio !== true) {
      merged.useGeminiAudio = false;
    } else if (merged.useGeminiAudio && merged.useElevenLabsScribe) {
      merged.useElevenLabsScribe = false;
    }
    merged.geminiModel = resolveActiveGeminiModel(merged.geminiModel);
    merged.elevenLabsModel = resolveElevenLabsModel(merged.elevenLabsModel);
    merged.stemFormat = normalizeStemFormat(merged.stemFormat);
    merged.ctcEngine = normalizeCommercialCtcEngine(merged.ctcEngine);
    merged.whisperModel = normalizeCommercialWhisperModel(merged.whisperModel);
    cachedGeminiApiKey = String(merged.geminiApiKey || "");
    cachedElevenLabsApiKey = String(merged.elevenLabsApiKey || "");
    writeConfigAtomicEncrypted(merged);
    return merged;
  }
  const prefetchManager = new ParallelPrefetchManager();
  const hwProfile = detectHardwareProfile(unpackedRoot, tempDir);
  const fontLibrary = new FontLibraryManager(unpackedRoot, udLayout.fontsDir);
  const projectStore = new ProjectWorkspaceStore(dataRoot);
  const templateStore = new TemplateStore(dataRoot);
  const accountStore = createAccountStore({ dataRoot, loadConfig });
  const licenseGuard = createLicenseGuard({ accountStore });
  const aiSemaphore = new AsyncSemaphore(hwProfile.aiConcurrency);
  const renderSemaphore = new AsyncSemaphore(hwProfile.renderConcurrency);
  function refreshHardwareProfile(forceRefresh = true) {
    bootstrapBinPaths();
    if (forceRefresh) {
      invalidateHardwareCache(tempDir);
    }
    const fresh = detectHardwareProfile(unpackedRoot, tempDir, forceRefresh);
    Object.assign(hwProfile, fresh);
    aiSemaphore.setMaxConcurrency(hwProfile.aiConcurrency);
    renderSemaphore.setMaxConcurrency(hwProfile.renderConcurrency);
    return hwProfile;
  }
  const jobProgressMap = /* @__PURE__ */ new Map();
  let globalSeparate = { progress: 0, message: "" };
  let globalLyrics = { progress: 0, message: "" };
  let globalRender = { progress: 0, message: "" };
  const sseClients = /* @__PURE__ */ new Set();
  const sseTimers = /* @__PURE__ */ new Set();
  function deriveJobStage(patch, explicitStage) {
    if (explicitStage) return explicitStage;
    if (patch.separateProgress !== void 0 || patch.separateMsg !== void 0) return "separate";
    if (patch.lyricsProgress !== void 0 || patch.lyricsMsg !== void 0) return "lyrics";
    if (patch.renderProgress !== void 0 || patch.renderMsg !== void 0) return "export";
    return "batch";
  }
  const MAX_SSE_BUFFER_BYTES = 64 * 1024;
  function broadcastJobProgressEvent(event) {
    if (sseClients.size === 0) return;
    const payload = `event: job-progress
data: ${JSON.stringify(event)}

`;
    for (const client of [...sseClients]) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      if (client.writableLength > MAX_SSE_BUFFER_BYTES) {
        sseClients.delete(client);
        try {
          client.end();
        } catch {
        }
        continue;
      }
      if (client.writableNeedDrain) {
        continue;
      }
      try {
        const ok = client.write(payload);
        if (!ok && client.writableLength > MAX_SSE_BUFFER_BYTES) {
          sseClients.delete(client);
          try {
            client.end();
          } catch {
          }
        }
      } catch {
        sseClients.delete(client);
      }
    }
  }
  function updateJobProgress(jobId, patch, explicitStage) {
    const safePatch = { ...patch };
    if (typeof safePatch.separateMsg === "string") {
      safePatch.separateMsg = redactSecretText(safePatch.separateMsg);
    }
    if (typeof safePatch.lyricsMsg === "string") {
      safePatch.lyricsMsg = redactSecretText(safePatch.lyricsMsg);
    }
    if (typeof safePatch.renderMsg === "string") {
      safePatch.renderMsg = redactSecretText(safePatch.renderMsg);
    }
    if (safePatch.separateProgress !== void 0) {
      globalSeparate = {
        progress: safePatch.separateProgress,
        message: safePatch.separateMsg ?? globalSeparate.message
      };
    }
    if (safePatch.lyricsProgress !== void 0) {
      globalLyrics = {
        progress: safePatch.lyricsProgress,
        message: safePatch.lyricsMsg ?? globalLyrics.message
      };
    }
    if (safePatch.renderProgress !== void 0) {
      globalRender = {
        progress: safePatch.renderProgress,
        message: safePatch.renderMsg ?? globalRender.message
      };
    }
    const now = Date.now();
    let nextState;
    if (jobId) {
      const prev = jobProgressMap.get(jobId) || {
        jobId,
        separateProgress: 0,
        separateMsg: "",
        lyricsProgress: 0,
        lyricsMsg: "",
        renderProgress: 0,
        renderMsg: "",
        updatedAt: now
      };
      nextState = { ...prev, ...safePatch, updatedAt: now };
      // Refresh insertion order and cap jobProgressMap at 100 entries to prevent unbounded RAM growth
      if (jobProgressMap.has(jobId)) {
        jobProgressMap.delete(jobId);
      }
      jobProgressMap.set(jobId, nextState);
      while (jobProgressMap.size > 100) {
        const oldestKey = jobProgressMap.keys().next().value;
        if (oldestKey === void 0) break;
        jobProgressMap.delete(oldestKey);
      }
    } else {
      nextState = {
        jobId: "",
        separateProgress: globalSeparate.progress,
        separateMsg: globalSeparate.message,
        lyricsProgress: globalLyrics.progress,
        lyricsMsg: globalLyrics.message,
        renderProgress: globalRender.progress,
        renderMsg: globalRender.message,
        ...safePatch,
        updatedAt: now
      };
    }
    broadcastJobProgressEvent({
      type: "job-progress",
      stage: deriveJobStage(safePatch, explicitStage),
      jobId: nextState.jobId,
      progress: nextState
    });
  }
  const activeProcs = /* @__PURE__ */ new Set();
  const activeDaemonArgs = /* @__PURE__ */ new Set();
  const activeSessionRefs = /* @__PURE__ */ new Map();
  const fullDaemonScript = path13.join(unpackedRoot, "python_worker", "ai_daemon.py");
  const sepDaemonScript = path13.join(unpackedRoot, "python_worker", "separate.py");
  const useSeparateOnlyDaemon = !fs12.existsSync(fullDaemonScript) && fs12.existsSync(sepDaemonScript);
  const pythonDaemon = new PythonDaemonManager({
    projectRoot: unpackedRoot,
    scriptPath: useSeparateOnlyDaemon ? sepDaemonScript : fullDaemonScript,
    extraArgs: useSeparateOnlyDaemon ? ["--daemon"] : [],
    idleTimeoutSec: useSeparateOnlyDaemon ? 300 : void 0,
    resolvePythonBin: () => resolvePythonBinary(unpackedRoot, loadConfig().pythonBinOverride),
    buildEnv: () => buildPythonWorkerEnv(unpackedRoot),
    redactSecret: (text) => redactSecretText(text)
  });
  function extractSessionIdFromPath(targetPath) {
    if (!targetPath || typeof targetPath !== "string") return null;
    const norm = targetPath.replace(/\\/g, "/");
    const m = norm.match(/(?:^|\/)(session_[^/?#\s]+)(?:\/|$)/i);
    return m?.[1] || null;
  }
  function acquireActiveSession(sessionOrPath) {
    if (!sessionOrPath || typeof sessionOrPath !== "string") return null;
    const sessionId = sessionOrPath.startsWith("session_") ? sessionOrPath : extractSessionIdFromPath(sessionOrPath);
    if (!sessionId) return null;
    activeSessionRefs.set(sessionId, (activeSessionRefs.get(sessionId) || 0) + 1);
    return sessionId;
  }
  function releaseActiveSession(sessionId) {
    if (!sessionId) return;
    const prev = activeSessionRefs.get(sessionId) || 0;
    if (prev <= 1) {
      activeSessionRefs.delete(sessionId);
    } else {
      activeSessionRefs.set(sessionId, prev - 1);
    }
  }
  function collectActiveSessionIds() {
    const ids = new Set(activeSessionRefs.keys());
    for (const entry of activeProcs) {
      const args = entry.proc?.spawnargs || [];
      for (const arg of args) {
        const sid = extractSessionIdFromPath(String(arg || ""));
        if (sid) ids.add(sid);
      }
    }
    for (const args of activeDaemonArgs) {
      for (const arg of args) {
        const sid = extractSessionIdFromPath(String(arg || ""));
        if (sid) ids.add(sid);
      }
    }
    return ids;
  }
  function collectActiveRootFiles() {
    const files = /* @__PURE__ */ new Set();
    const scanArgs = (args) => {
      for (const arg of args) {
        const norm = String(arg || "").replace(/\\/g, "/");
        const m = norm.match(/(?:^|\/)((?:audio_source_|thumb_|karaoke_|whisper_|spotter_|dtw_|ctc_|lrc_hint_|gemini_)[^/?#\s]+)$/);
        if (m?.[1]) files.add(m[1]);
      }
    };
    for (const entry of activeProcs) {
      scanArgs(entry.proc?.spawnargs || []);
    }
    for (const args of activeDaemonArgs) {
      scanArgs(args);
    }
    return files;
  }
  const gcTimer = setTimeout(() => {
    try {
      const activeIds = collectActiveSessionIds();
      const activeRootFiles = collectActiveRootFiles();
      cleanTemp({
        tempDir,
        projectsDir,
        includeRecentOrphans: false,
        maxAgeDays: 3,
        activeSessionIds: activeIds,
        activeRootFiles
      });
      const protection = collectProtectedReferences({
        tempDir,
        projectsDir,
        activeSessionIds: activeIds,
        activeRootFiles
      });
      if (!protection.abortedReason) {
        const protectedAll = new Set(activeIds);
        for (const sessId of protection.protectedSessions.keys()) {
          protectedAll.add(sessId);
        }
        enforceTempMaxSize(tempDir, protectedAll, 4 * 1024 * 1024 * 1024);
      }
    } catch {
    }
  }, 1500);
  gcTimer.unref?.();
  function killProcess(proc) {
    if (!proc || proc.killed || !proc.pid) return;
    try {
      if (process.platform === "win32") {
        execSync3(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore", timeout: 2e3 });
      } else {
        proc.kill("SIGKILL");
      }
    } catch {
      try {
        proc.kill();
      } catch {
      }
    }
  }
  function registerSubprocess(proc, jobId) {
    const entry = { proc, jobId };
    activeProcs.add(entry);
    const cleanup = () => activeProcs.delete(entry);
    proc.once("exit", cleanup);
    proc.once("error", cleanup);
    return proc;
  }
  const cancelledJobs = /* @__PURE__ */ new Map();
  let globalCancelEpoch = 0;
  let onJobsCancelledHook = null;
  const CANCEL_TTL_MS = 5 * 60 * 1e3;
  function pruneCancelledJobs() {
    const now = Date.now();
    for (const [id, exp] of cancelledJobs.entries()) {
      if (now > exp) cancelledJobs.delete(id);
    }
  }
  function markJobCancelled(jobId) {
    pruneCancelledJobs();
    if (jobId) {
      cancelledJobs.set(String(jobId), Date.now() + CANCEL_TTL_MS);
    } else {
      globalCancelEpoch += 1;
    }
  }
  function clearJobCancelled(jobId) {
    if (jobId) cancelledJobs.delete(String(jobId));
  }
  function getCancelEpoch() {
    return globalCancelEpoch;
  }
  function isJobCancelled(jobId, startEpoch = globalCancelEpoch) {
    pruneCancelledJobs();
    if (globalCancelEpoch > startEpoch) return true;
    return Boolean(jobId && cancelledJobs.has(String(jobId)));
  }
  function setOnJobsCancelled(fn) {
    onJobsCancelledHook = typeof fn === "function" ? fn : null;
  }
  function terminateJobSubprocesses(jobId) {
    markJobCancelled(jobId);
    pythonDaemon.cancelJob(jobId);
    for (const entry of [...activeProcs]) {
      if (!jobId || entry.jobId === jobId) {
        killProcess(entry.proc);
        activeProcs.delete(entry);
      }
    }
    try {
      onJobsCancelledHook?.(jobId);
    } catch {
    }
  }
  function terminateAllSubprocesses() {
    markJobCancelled();
    clearTimeout(gcTimer);
    pythonDaemon.terminate();
    for (const timer of [...sseTimers]) {
      clearInterval(timer);
    }
    sseTimers.clear();
    for (const client of [...sseClients]) {
      try {
        client.end();
      } catch {
      }
    }
    sseClients.clear();
    aiSemaphore.clearReservations();
    renderSemaphore.clearReservations();
    for (const entry of [...activeProcs]) {
      killProcess(entry.proc);
    }
    activeProcs.clear();
  }
  async function runPythonStageWithFallback(opts) {
    if (pythonDaemon.isJobCancelled(opts.jobId)) {
      throw new DaemonCancelledError();
    }
    activeDaemonArgs.add(opts.cliArgs);
    acquireExtraSecrets(opts.extraSecrets);
    try {
      const methodSupportedByDaemon = !useSeparateOnlyDaemon || opts.method === "separate" || opts.method === "dereverb";
      const useDaemon = methodSupportedByDaemon && process.env.KARASTUDIO_DISABLE_DAEMON !== "1" && fs12.existsSync(pythonDaemon.getScriptPath());
      if (useDaemon) {
        try {
          const envTimeout = Number(process.env.KARASTUDIO_DAEMON_CALL_TIMEOUT_MS || "");
          const effectiveTimeout = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : opts.timeoutMs;
          const rpcRes = await pythonDaemon.call(
            opts.method,
            { args: opts.cliArgs },
            {
              jobId: opts.jobId,
              timeoutMs: effectiveTimeout,
              onProgress: opts.onProgress
            }
          );
          return opts.mapDaemonResult(rpcRes);
        } catch (err) {
          if (err instanceof DaemonCancelledError || pythonDaemon.isJobCancelled(opts.jobId)) {
            throw err instanceof DaemonCancelledError ? err : new DaemonCancelledError();
          }
          const safeErr = redactSecretText(
            err instanceof Error ? err.message : String(err),
            opts.extraSecrets
          );
          console.warn(`[ai_daemon] ${opts.method} failed (${safeErr}); falling back to spawn().`);
        }
      }
      if (pythonDaemon.isJobCancelled(opts.jobId)) {
        throw new DaemonCancelledError();
      }
      return await opts.fallbackSpawn();
    } finally {
      releaseExtraSecrets(opts.extraSecrets);
      activeDaemonArgs.delete(opts.cliArgs);
    }
  }
  return {
    projectRoot,
    unpackedRoot,
    safeCwd,
    appVersion,
    dataRoot,
    udLayout,
    tempDir,
    outputDir,
    uploadsDir,
    thumbsCacheDir,
    configPath,
    defaultExportDir,
    projectsDir,
    normalizeStemFormat,
    isMaskedOrEmptyApiKey,
    sanitizeConfigForResponse,
    resolveEffectiveGeminiKey,
    resolveEffectiveElevenLabsKey,
    prefetchManager,
    redactSecretText,
    acquireExtraSecrets,
    releaseExtraSecrets,
    getCachedGeminiApiKey: () => cachedGeminiApiKey,
    loadConfig,
    saveConfig,
    hwProfile,
    refreshHardwareProfile,
    fontLibrary,
    projectStore,
    templateStore,
    accountStore,
    licenseGuard,
    aiSemaphore,
    renderSemaphore,
    jobProgressMap,
    getGlobalSeparate: () => globalSeparate,
    getGlobalLyrics: () => globalLyrics,
    getGlobalRender: () => globalRender,
    sseClients,
    sseTimers,
    updateJobProgress,
    activeProcs,
    pythonDaemon,
    acquireActiveSession,
    releaseActiveSession,
    collectActiveSessionIds,
    collectActiveRootFiles,
    registerSubprocess,
    markJobCancelled,
    clearJobCancelled,
    getCancelEpoch,
    isJobCancelled,
    setOnJobsCancelled,
    terminateJobSubprocesses,
    terminateAllSubprocesses,
    runPythonStageWithFallback
  };
}

export {
  createServerContext
};
