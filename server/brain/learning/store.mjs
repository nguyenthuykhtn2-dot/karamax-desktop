import { exportTeacherPriorsForPython } from "./priorsExporter.mjs";
import { resolveUserDataRoot } from "#runtime/userDataPaths.mjs";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __SELF_LEARNING_DIR = path.dirname(fileURLToPath(import.meta.url));

const MEMORY_VERSION = 1;

const AUTOTUNE_TARGET_SONGS = 15;

const FINETUNE_TARGET_SONGS = 50;

function extractSessionIdFromPath(filePath) {
  const m = String(filePath || "").match(/session_[a-zA-Z0-9_-]+/);
  return m ? m[0] : "";
}

function resolveSharedModelsRootForLearning() {
  if (process.env.KARASTUDIO_MODELS_DIR) return process.env.KARASTUDIO_MODELS_DIR;
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const existingShared = path.join(localAppData, "aitudonghoa", "shared_models");
  if (fs.existsSync(existingShared)) return existingShared;
  return path.join(localAppData, "KaraStudioAI", "models");
}

function resolveJointExtractorSpec(pythonExeOverride = null) {
  const projectRootEnv = String(process.env.KARASTUDIO_PROJECT_ROOT || "").trim();
  const workerCandidates = [
    projectRootEnv ? path.resolve(projectRootEnv, "python_worker", "joint_scorer.py") : "",
    path.resolve(__SELF_LEARNING_DIR, "..", "..", "python_worker", "joint_scorer.py"),
    path.resolve(__SELF_LEARNING_DIR, "..", "python_worker", "joint_scorer.py"),
    path.resolve(process.cwd(), "python_worker", "joint_scorer.py"),
    path.resolve(process.cwd(), "server", "..", "python_worker", "joint_scorer.py")
  ].filter(Boolean);
  const scriptPath = workerCandidates.find((p) => fs.existsSync(p)) || "";
  if (!scriptPath) return null;

  const sharedRoot = resolveSharedModelsRootForLearning();
  const pyCandidates = [
    pythonExeOverride,
    process.env.KARASTUDIO_PYTHON_EXE,
    process.env.PYTHON_EXE,
    path.resolve(path.dirname(scriptPath), ".venv", "Scripts", "python.exe"),
    path.resolve(path.dirname(scriptPath), "..", ".venv", "Scripts", "python.exe"),
    path.join(sharedRoot, "python_runtime", "python.exe"),
    path.resolve(path.dirname(scriptPath), ".venv", "bin", "python"),
    "python"
  ].filter(Boolean);

  let pythonExe = "python";
  for (const cand of pyCandidates) {
    if (cand === "python" || cand === "python3") {
      pythonExe = cand;
      break;
    }
    if (fs.existsSync(cand)) {
      pythonExe = cand;
      break;
    }
  }
  return { pythonExe, scriptPath, sharedRoot };
}

function persistCompactAcousticFeatures({
  sampleDir,
  sampleStem,
  vocalsPath = "",
  audioSourcePath = "",
  beatGridPath = "",
  pythonExe = null,
  fireAndForget = true
} = {}) {
  const npzFile = `${sampleStem}_feats.npz`;
  const beatGridFile = `${sampleStem}_beat_grid.json`;
  const npzAbs = path.join(sampleDir, npzFile);
  const beatGridAbs = path.join(sampleDir, beatGridFile);

  const hasVocals = Boolean(vocalsPath && fs.existsSync(vocalsPath));
  const hasAudioSrc = Boolean(audioSourcePath && fs.existsSync(audioSourcePath));

  // Locate any precomputed beat_grid.json next to vocalsPath (or explicit beatGridPath)
  let existingBeatGrid = "";
  if (beatGridPath && fs.existsSync(beatGridPath)) {
    existingBeatGrid = beatGridPath;
  } else if (hasVocals) {
    const siblingBg = path.join(path.dirname(vocalsPath), "beat_grid.json");
    if (fs.existsSync(siblingBg)) existingBeatGrid = siblingBg;
  }

  // Synchronously persist existing beat_grid.json right away (<1 ms) before temp GC can delete it
  let beatGridCopiedSync = false;
  if (existingBeatGrid && !fs.existsSync(beatGridAbs)) {
    try {
      fs.mkdirSync(sampleDir, { recursive: true });
      fs.copyFileSync(existingBeatGrid, beatGridAbs);
      beatGridCopiedSync = true;
    } catch {
    }
  }

  if (!hasVocals) {
    const result = {
      scheduled: false,
      featuresNpzFile: fs.existsSync(npzAbs) ? npzFile : "",
      beatGridFile: fs.existsSync(beatGridAbs) ? beatGridFile : ""
    };
    return fireAndForget ? result : Promise.resolve(result);
  }

  const spec = resolveJointExtractorSpec(pythonExe);
  if (!spec) {
    const result = {
      scheduled: false,
      featuresNpzFile: fs.existsSync(npzAbs) ? npzFile : "",
      beatGridFile: fs.existsSync(beatGridAbs) ? beatGridFile : ""
    };
    return fireAndForget ? result : Promise.resolve(result);
  }

  const args = [
    spec.scriptPath,
    "--extract-npz",
    npzAbs,
    "--vocals",
    vocalsPath,
    "--beat-grid-out",
    beatGridAbs
  ];
  if (hasAudioSrc) {
    args.push("--beat-audio", audioSourcePath);
  }
  if (existingBeatGrid) {
    args.push("--beat-grid-in", existingBeatGrid);
  }

  const extraSitePackages = [
    path.join(spec.sharedRoot, "python_runtime", "site_packages"),
    path.join(spec.sharedRoot, "omnivoice"),
    path.join(spec.sharedRoot, "omnivoice", "omnivoice_site_packages"),
    path.join(spec.sharedRoot, "VieNeu", "site_packages")
  ].filter((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });

  const spawnEnv = {
    ...process.env,
    KARASTUDIO_MODELS_DIR: process.env.KARASTUDIO_MODELS_DIR || spec.sharedRoot,
    ...(extraSitePackages.length > 0 && !process.env.KARASTUDIO_EXTRA_SITE_PACKAGES
      ? { KARASTUDIO_EXTRA_SITE_PACKAGES: extraSitePackages.join(path.delimiter) }
      : {}),
    CUDA_VISIBLE_DEVICES: "",
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8"
  };

  const launch = () =>
    spawn(spec.pythonExe, args, {
      env: spawnEnv,
      stdio: fireAndForget ? "ignore" : ["ignore", "pipe", "pipe"],
      windowsHide: true
    });

  if (fireAndForget) {
    try {
      const child = launch();
      child.on("error", () => {});
      if (typeof child.unref === "function") child.unref();
      return {
        scheduled: true,
        featuresNpzFile: npzFile,
        beatGridFile: beatGridCopiedSync || hasAudioSrc || Boolean(existingBeatGrid) ? beatGridFile : ""
      };
    } catch {
      return {
        scheduled: false,
        featuresNpzFile: fs.existsSync(npzAbs) ? npzFile : "",
        beatGridFile: fs.existsSync(beatGridAbs) ? beatGridFile : ""
      };
    }
  }

  return new Promise((resolve) => {
    try {
      const child = launch();
      let stdout = "";
      let stderr = "";
      if (child.stdout) child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
      if (child.stderr) child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
      child.on("error", (err) => {
        resolve({
          ok: false,
          error: String(err?.message || err),
          featuresNpzFile: fs.existsSync(npzAbs) ? npzFile : "",
          beatGridFile: fs.existsSync(beatGridAbs) ? beatGridFile : ""
        });
      });
      child.on("close", (code) => {
        resolve({
          ok: code === 0 && fs.existsSync(npzAbs),
          code,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          featuresNpzFile: fs.existsSync(npzAbs) ? npzFile : "",
          beatGridFile: fs.existsSync(beatGridAbs) ? beatGridFile : ""
        });
      });
    } catch (err) {
      resolve({
        ok: false,
        error: String(err?.message || err),
        featuresNpzFile: fs.existsSync(npzAbs) ? npzFile : "",
        beatGridFile: fs.existsSync(beatGridAbs) ? beatGridFile : ""
      });
    }
  });
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const content = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
    }
    fs.writeFileSync(filePath, content, "utf8");
  }
}

function normalizeViToken(text) {
  return String(text || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function stripDiacriticsSimple(text) {
  return normalizeViToken(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .normalize("NFC");
}

function createEmptyBucket() {
  return { startBiasMs: 0, endBiasMs: 0, sampleCount: 0, songCount: 0 };
}

function createDefaultLearningMemory() {
  return {
    version: MEMORY_VERSION,
    updatedAt: Date.now(),
    stats: {
      songsLearned: 0,
      goldDatasetCount: 0,
      teacherDatasetCount: 0,
      elevenLabsSongs: 0,
      geminiSongs: 0,
      geminiRescues: 0,
      totalTimingCorrections: 0,
      totalTextCorrections: 0,
      totalAutoRepairsApplied: 0,
      totalPass2Runs: 0,
      rollingMaeMs: 0
    },
    timingCalibration: {
      globalStartBiasMs: 0,
      globalEndBiasMs: 0,
      sampleCount: 0,
      byTempoBucket: {
        slow: createEmptyBucket(),
        medium: createEmptyBucket(),
        fast: createEmptyBucket()
      }
    },
    cloudDistillation: {
      codaDurationWeights: {
        open: 1.16,
        nasal: 1.06,
        stop: 0.72,
        foreign: 1.05,
        sampleCount: 0
      },
      phraseGapSec: 0.78,
      phraseGapSamples: 0,
      wordDurationSec: {},
      phoneticAliases: {},
      recentRuns: []
    },
    lexicon: {
      customHotwords: {},
      confusionMap: {},
      wordTimingBias: {}
    },
    songHistory: []
  };
}

function resolveLearningPaths(dataRootOverride = null) {
  const root = dataRootOverride ? path.resolve(dataRootOverride) : resolveUserDataRoot();
  const learningDir = path.join(root, "learning");
  const goldDir = path.join(learningDir, "gold_dataset");
  const teacherDir = path.join(learningDir, "teacher_dataset");
  const memoryPath = path.join(learningDir, "learning_memory.json");
  const manifestPath = path.join(goldDir, "manifest.jsonl");
  const teacherManifestPath = path.join(teacherDir, "manifest.jsonl");
  const teacherPriorsPath = path.join(learningDir, "teacher_priors.json");
  fs.mkdirSync(goldDir, { recursive: true });
  fs.mkdirSync(teacherDir, { recursive: true });
  return { learningDir, goldDir, teacherDir, memoryPath, manifestPath, teacherManifestPath, teacherPriorsPath };
}

function loadLearningMemory(dataRootOverride = null) {
  const { memoryPath } = resolveLearningPaths(dataRootOverride);
  try {
    if (!fs.existsSync(memoryPath)) return createDefaultLearningMemory();
    const parsed = JSON.parse(fs.readFileSync(memoryPath, "utf8"));
    const def = createDefaultLearningMemory();
    return {
      ...def,
      ...parsed,
      stats: { ...def.stats, ...(parsed?.stats || {}) },
      timingCalibration: {
        ...def.timingCalibration,
        ...(parsed?.timingCalibration || {}),
        byTempoBucket: {
          slow: { ...createEmptyBucket(), ...(parsed?.timingCalibration?.byTempoBucket?.slow || {}) },
          medium: { ...createEmptyBucket(), ...(parsed?.timingCalibration?.byTempoBucket?.medium || {}) },
          fast: { ...createEmptyBucket(), ...(parsed?.timingCalibration?.byTempoBucket?.fast || {}) }
        }
      },
      cloudDistillation: {
        ...def.cloudDistillation,
        ...(parsed?.cloudDistillation || {}),
        codaDurationWeights: {
          ...def.cloudDistillation.codaDurationWeights,
          ...(parsed?.cloudDistillation?.codaDurationWeights || {})
        },
        wordDurationSec: { ...(parsed?.cloudDistillation?.wordDurationSec || {}) },
        phoneticAliases: { ...(parsed?.cloudDistillation?.phoneticAliases || {}) },
        recentRuns: Array.isArray(parsed?.cloudDistillation?.recentRuns) ? parsed.cloudDistillation.recentRuns.slice(0, 60) : []
      },
      lexicon: {
        customHotwords: { ...(parsed?.lexicon?.customHotwords || {}) },
        confusionMap: { ...(parsed?.lexicon?.confusionMap || {}) },
        wordTimingBias: { ...(parsed?.lexicon?.wordTimingBias || {}) }
      },
      songHistory: Array.isArray(parsed?.songHistory) ? parsed.songHistory.slice(0, 120) : []
    };
  } catch {
    return createDefaultLearningMemory();
  }
}

function saveLearningMemory(memory, dataRootOverride = null) {
  const { memoryPath } = resolveLearningPaths(dataRootOverride);
  memory.updatedAt = Date.now();
  writeJsonAtomic(memoryPath, memory);
  try {
    exportTeacherPriorsForPython(memory, dataRootOverride);
  } catch {
  }
  return memory;
}

function addManualLexiconRule({ wrong = "", right = "", hotword = "" }, dataRootOverride = null) {
  const memory = loadLearningMemory(dataRootOverride);
  const now = Date.now();
  let changed = false;

  const cleanWrong = normalizeViToken(wrong);
  const cleanRight = String(right || "").trim();
  if (cleanWrong && cleanRight && cleanWrong !== normalizeViToken(cleanRight)) {
    memory.lexicon.confusionMap[cleanWrong] = {
      right: cleanRight,
      count: Math.max(3, (memory.lexicon.confusionMap[cleanWrong]?.count || 0) + 2),
      manual: true,
      lastSeenAt: now
    };
    const hwKey = normalizeViToken(cleanRight);
    memory.lexicon.customHotwords[hwKey] = {
      word: cleanRight,
      count: Math.max(3, (memory.lexicon.customHotwords[hwKey]?.count || 0) + 1),
      manual: true,
      lastSeenAt: now
    };
    changed = true;
  }

  const cleanHw = String(hotword || "").trim();
  if (cleanHw) {
    const hwKey = normalizeViToken(cleanHw);
    if (hwKey) {
      memory.lexicon.customHotwords[hwKey] = {
        word: cleanHw,
        count: Math.max(3, (memory.lexicon.customHotwords[hwKey]?.count || 0) + 1),
        manual: true,
        lastSeenAt: now
      };
      changed = true;
    }
  }

  if (changed) saveLearningMemory(memory, dataRootOverride);
  return { ok: changed, summary: buildLearningSummary(memory, dataRootOverride) };
}

function deleteLexiconRule({ type = "confusion", key = "" }, dataRootOverride = null) {
  const memory = loadLearningMemory(dataRootOverride);
  const normKey = normalizeViToken(key);
  let deleted = false;
  if (type === "confusion" && memory.lexicon.confusionMap[normKey]) {
    delete memory.lexicon.confusionMap[normKey];
    deleted = true;
  } else if (type === "hotword" && memory.lexicon.customHotwords[normKey]) {
    delete memory.lexicon.customHotwords[normKey];
    deleted = true;
  }
  if (deleted) saveLearningMemory(memory, dataRootOverride);
  return { ok: deleted, summary: buildLearningSummary(memory, dataRootOverride) };
}

function resetLearningMemory({ clearDataset = false } = {}, dataRootOverride = null) {
  const { goldDir, teacherDir, manifestPath, teacherManifestPath } = resolveLearningPaths(dataRootOverride);
  const fresh = createDefaultLearningMemory();
  if (clearDataset) {
    for (const dir of [goldDir, teacherDir]) {
      try {
        for (const f of fs.readdirSync(dir)) {
          fs.unlinkSync(path.join(dir, f));
        }
      } catch {
      }
    }
    for (const mp of [manifestPath, teacherManifestPath]) {
      try {
        if (fs.existsSync(mp)) fs.unlinkSync(mp);
      } catch {
      }
    }
  } else {
    try {
      const sampleFiles = fs
        .readdirSync(goldDir)
        .filter((f) => f.startsWith("song_") && f.endsWith(".json") && !f.endsWith("_beat_grid.json"));
      fresh.stats.goldDatasetCount = sampleFiles.length;
    } catch {
    }
    try {
      const tFiles = fs
        .readdirSync(teacherDir)
        .filter((f) => f.startsWith("teacher_") && f.endsWith(".json") && !f.endsWith("_beat_grid.json"));
      fresh.stats.teacherDatasetCount = tFiles.length;
    } catch {
    }
  }
  saveLearningMemory(fresh, dataRootOverride);
  return { ok: true, summary: buildLearningSummary(fresh, dataRootOverride) };
}

function buildLearningSummary(memoryInput = null, dataRootOverride = null) {
  const memory = memoryInput || loadLearningMemory(dataRootOverride);
  const { learningDir, goldDir, teacherDir, teacherPriorsPath } = resolveLearningPaths(dataRootOverride);
  const hotwords = Object.entries(memory.lexicon.customHotwords || {})
    .map(([key, v]) => ({ key, word: v.word, count: v.count || 1, manual: Boolean(v.manual), source: v.source || "user" }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 60);
  const confusionRules = Object.entries(memory.lexicon.confusionMap || {})
    .map(([wrong, v]) => ({ wrong, right: v.right, count: v.count || 1, manual: Boolean(v.manual), source: v.source || "user" }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 60);

  const cd = memory.cloudDistillation || createDefaultLearningMemory().cloudDistillation;
  const songsLearned = memory.stats.songsLearned || 0;
  const goldDatasetCount = memory.stats.goldDatasetCount || 0;
  const teacherDatasetCount = memory.stats.teacherDatasetCount || 0;
  const combinedDatasetCount = goldDatasetCount + teacherDatasetCount;
  const cal = memory.timingCalibration;
  const calibrationActive = (cal.sampleCount || 0) >= 16;

  return {
    version: memory.version,
    updatedAt: memory.updatedAt,
    storageDir: learningDir,
    goldDatasetDir: goldDir,
    teacherDatasetDir: teacherDir,
    teacherPriorsPath,
    stats: {
      ...memory.stats,
      songsLearned,
      goldDatasetCount,
      teacherDatasetCount,
      combinedDatasetCount,
      elevenLabsSongs: memory.stats.elevenLabsSongs || 0,
      geminiSongs: memory.stats.geminiSongs || 0,
      geminiRescues: memory.stats.geminiRescues || 0,
      hotwordCount: Object.keys(memory.lexicon.customHotwords || {}).length,
      confusionRuleCount: Object.keys(memory.lexicon.confusionMap || {}).length,
      wordDurationCount: Object.keys(cd.wordDurationSec || {}).length,
      phoneticAliasCount: Object.keys(cd.phoneticAliases || {}).length,
      autoTuneTarget: AUTOTUNE_TARGET_SONGS,
      fineTuneTarget: FINETUNE_TARGET_SONGS,
      autoTuneProgressPct: Math.min(100, Math.round((combinedDatasetCount / AUTOTUNE_TARGET_SONGS) * 100)),
      fineTuneProgressPct: Math.min(100, Math.round((combinedDatasetCount / FINETUNE_TARGET_SONGS) * 100)),
      readyForAutoTune: combinedDatasetCount >= AUTOTUNE_TARGET_SONGS,
      readyForFineTune: combinedDatasetCount >= FINETUNE_TARGET_SONGS
    },
    timingCalibration: {
      ...cal,
      active: calibrationActive
    },
    cloudDistillation: {
      codaDurationWeights: cd.codaDurationWeights,
      phraseGapSec: cd.phraseGapSec,
      phraseGapSamples: cd.phraseGapSamples || 0,
      wordDurationCount: Object.keys(cd.wordDurationSec || {}).length,
      phoneticAliasCount: Object.keys(cd.phoneticAliases || {}).length,
      recentRuns: (cd.recentRuns || []).slice(0, 10)
    },
    hotwords,
    confusionRules,
    recentSongs: (memory.songHistory || []).slice(0, 12)
  };
}

export {
  AUTOTUNE_TARGET_SONGS,
  FINETUNE_TARGET_SONGS,
  MEMORY_VERSION,
  __SELF_LEARNING_DIR,
  addManualLexiconRule,
  buildLearningSummary,
  createDefaultLearningMemory,
  createEmptyBucket,
  deleteLexiconRule,
  extractSessionIdFromPath,
  loadLearningMemory,
  normalizeViToken,
  persistCompactAcousticFeatures,
  resetLearningMemory,
  resolveJointExtractorSpec,
  resolveLearningPaths,
  resolveSharedModelsRootForLearning,
  saveLearningMemory,
  stripDiacriticsSimple,
  writeJsonAtomic
};
