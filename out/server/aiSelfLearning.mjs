import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { resolveUserDataRoot } from "./userDataPaths.mjs";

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

/**
 * Persist lightweight 100fps acoustic features (`<stem>_feats.npz`, ~250-350 KB/song)
 * AND `<stem>_beat_grid.json` into `gold_dataset/` or `teacher_dataset/` so temp WAV cleanup
 * never destroys real acoustic training signals for `train_joint_scorer.py`.
 *
 * Non-blocking by default (`fireAndForget = true`) so synchronous learning saves never stall.
 */
export function persistCompactAcousticFeatures({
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

export function normalizeViToken(text) {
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

export function createDefaultLearningMemory() {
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

export function resolveLearningPaths(dataRootOverride = null) {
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

export function loadLearningMemory(dataRootOverride = null) {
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

export function classifyViCoda(word) {
  const ascii = stripDiacriticsSimple(word);
  if (!ascii) return "open";
  if (/[fjwz]/.test(ascii) || ascii.length >= 7) return "foreign";
  if (/(ch|p|t|c)$/.test(ascii)) return "stop";
  if (/(ng|nh|n|m)$/.test(ascii)) return "nasal";
  return "open";
}

export function exportTeacherPriorsForPython(memory, dataRootOverride = null) {
  const { teacherPriorsPath } = resolveLearningPaths(dataRootOverride);
  const cd = memory?.cloudDistillation || createDefaultLearningMemory().cloudDistillation;
  const lex = memory?.lexicon || { customHotwords: {}, confusionMap: {} };

  // Merge learned phonetic aliases from BOTH Cloud Teacher distillation AND user confusion rules
  const aliasMap = {};
  for (const [wrongKey, val] of Object.entries(cd.phoneticAliases || {})) {
    if (!wrongKey || !val?.right) continue;
    aliasMap[wrongKey] = {
      right: val.right,
      rightNorm: normalizeViToken(val.right),
      count: val.count || 1
    };
  }
  for (const [wrongKey, val] of Object.entries(lex.confusionMap || {})) {
    if (!wrongKey || !val?.right) continue;
    const prev = aliasMap[wrongKey];
    if (!prev || (val.count || 1) >= (prev.count || 1)) {
      aliasMap[wrongKey] = {
        right: val.right,
        rightNorm: normalizeViToken(val.right),
        count: Math.max(val.count || 1, prev?.count || 0)
      };
    }
  }

  // Export compact per-word relative duration multipliers (normalized around 0.34s median singing syllable)
  const wordWeights = {};
  for (const [wKey, entry] of Object.entries(cd.wordDurationSec || {})) {
    if ((entry?.count || 0) >= 2 && Number(entry?.sec) > 0.06) {
      const rel = Math.max(0.55, Math.min(2.1, Number(entry.sec) / 0.34));
      wordWeights[wKey] = Number(rel.toFixed(3));
    }
  }

  const priorsDoc = {
    version: 1,
    updatedAt: Date.now(),
    phraseGapSec: Number(Math.max(0.52, Math.min(1.1, Number(cd.phraseGapSec) || 0.78)).toFixed(3)),
    codaDurationWeights: {
      open: Number(Math.max(0.85, Math.min(1.65, Number(cd.codaDurationWeights?.open) || 1.16)).toFixed(3)),
      nasal: Number(Math.max(0.8, Math.min(1.5, Number(cd.codaDurationWeights?.nasal) || 1.06)).toFixed(3)),
      stop: Number(Math.max(0.45, Math.min(1.05, Number(cd.codaDurationWeights?.stop) || 0.72)).toFixed(3)),
      foreign: Number(Math.max(0.75, Math.min(1.55, Number(cd.codaDurationWeights?.foreign) || 1.05)).toFixed(3))
    },
    wordWeights,
    phoneticAliases: aliasMap,
    hotwords: Object.values(lex.customHotwords || {})
      .sort((a, b) => (b.count || 0) - (a.count || 0))
      .slice(0, 120)
      .map((x) => x.word)
  };
  writeJsonAtomic(teacherPriorsPath, priorsDoc);
  return priorsDoc;
}

export function saveLearningMemory(memory, dataRootOverride = null) {
  const { memoryPath } = resolveLearningPaths(dataRootOverride);
  memory.updatedAt = Date.now();
  writeJsonAtomic(memoryPath, memory);
  try {
    exportTeacherPriorsForPython(memory, dataRootOverride);
  } catch {
  }
  return memory;
}

export function estimateTempoBucket(lines) {
  const timed = (Array.isArray(lines) ? lines : []).filter(
    (l) => l && l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)
  );
  if (timed.length === 0) return "medium";
  let totalWords = 0;
  let totalSingSec = 0;
  for (const ln of timed) {
    const dur = Math.max(0.2, Number(ln.endTime) - Number(ln.startTime));
    const wc = Array.isArray(ln.syllables) && ln.syllables.length > 0
      ? ln.syllables.length
      : normalizeViToken(ln.text).split(" ").filter(Boolean).length;
    if (wc > 0 && dur < 20) {
      totalWords += wc;
      totalSingSec += dur;
    }
  }
  const wps = totalSingSec > 0.5 ? totalWords / totalSingSec : 2.5;
  if (wps < 2.15) return "slow";
  if (wps > 3.25) return "fast";
  return "medium";
}

function flattenTimedWords(lines) {
  const out = [];
  if (!Array.isArray(lines)) return out;
  for (let li = 0; li < lines.length; li++) {
    const ln = lines[li];
    if (!ln || ln.hasTiming === false) continue;
    const sylls = Array.isArray(ln.syllables) && ln.syllables.length > 0
      ? ln.syllables
      : normalizeViToken(ln.text).split(" ").filter(Boolean).map((w, wi, arr) => {
          const st = Number(ln.startTime) || 0;
          const et = Math.max(st + 0.1, Number(ln.endTime) || st + 0.5);
          const step = (et - st) / Math.max(1, arr.length);
          return { text: w, startTime: st + wi * step, endTime: st + (wi + 1) * step };
        });
    for (let wi = 0; wi < sylls.length; wi++) {
      const sy = sylls[wi];
      const text = String(sy?.text || "").trim();
      const norm = normalizeViToken(text);
      if (!norm) continue;
      const st = Number(sy.startTime);
      const et = Number(sy.endTime);
      if (!Number.isFinite(st) || !Number.isFinite(et) || et <= st) continue;
      out.push({
        lineIdx: li,
        wordIdx: wi,
        isLineEnd: wi === sylls.length - 1,
        text,
        norm,
        ascii: stripDiacriticsSimple(text),
        startTime: st,
        endTime: et,
        confidence: typeof sy.confidence === "number" ? sy.confidence : (typeof ln.lineConfidence === "number" ? ln.lineConfidence : 0.75)
      });
    }
  }
  return out;
}

function trimmedMean(values, trimFrac = 0.15) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const k = Math.floor(sorted.length * trimFrac);
  const slice = sorted.slice(k, Math.max(k + 1, sorted.length - k));
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function isInterestingHotword(word) {
  const clean = String(word || "").trim();
  if (clean.length < 3 || clean.length > 28) return false;
  if (/^\d+$/.test(clean)) return false;
  // Proper nouns (capitalized inside line), foreign words (f, j, w, z, pr, tr+foreign), or uncommon tokens
  if (/[fjwz]/i.test(clean)) return true;
  if (/^[A-ZÀ-Ỹ][a-zà-ỹ]{2,}/.test(clean)) return true;
  if (clean.length >= 6) return true;
  return false;
}

/**
 * Align raw AI words with user-corrected Gold words via windowed temporal+lexical DP,
 * extract timing bias, text confusion pairs, hotwords, and save to Gold Dataset.
 */
export function learnFromUserCorrection(payload = {}, dataRootOverride = null) {
  const {
    rawAiLines = [],
    goldLines = [],
    songTitle = "Unknown Song",
    vocalsPath = "",
    audioSourcePath = "",
    durationSec = 0,
    lyricSource = "auto",
    forceCapture = false
  } = payload;

  const goldTimed = (Array.isArray(goldLines) ? goldLines : []).filter(
    (l) => l && l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)
  );
  if (goldTimed.length < 2) {
    return { ok: false, reason: "Bài hát cần ít nhất 2 câu đã có mốc thời gian để học." };
  }

  const memory = loadLearningMemory(dataRootOverride);
  const goldWords = flattenTimedWords(goldTimed);
  const rawWords = flattenTimedWords(Array.isArray(rawAiLines) ? rawAiLines : []);
  const tempoBucket = estimateTempoBucket(goldTimed);
  const songHash = crypto
    .createHash("sha1")
    .update(`${normalizeViToken(songTitle)}|${Math.round(Number(durationSec) || 0)}|${goldTimed.length}`)
    .digest("hex")
    .slice(0, 12);

  const startDeltasMs = [];
  const endDeltasMs = [];
  const absErrorsMs = [];
  let wordsTimingFixed = 0;
  let wordsTextFixed = 0;
  const newConfusionPairs = [];
  const newHotwords = new Set();

  // Extract notable proper nouns / foreign words from user's finalized gold lines
  for (const ln of goldTimed) {
    const tokens = String(ln.text || "").trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const cleaned = tokens[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (!cleaned) continue;
      // Ignore first word capitalization unless it has foreign letters
      if (i > 0 && /^[A-ZÀ-Ỹ][a-zà-ỹ]{2,}/.test(cleaned)) {
        newHotwords.add(cleaned);
      } else if (/[fjwz]/i.test(cleaned) && cleaned.length >= 3) {
        newHotwords.add(cleaned);
      }
    }
  }

  // Pair raw AI words <-> Gold words within ±1.5s window
  if (rawWords.length > 0 && goldWords.length > 0) {
    const usedRaw = new Set();
    let rawCursor = 0;
    for (let gi = 0; gi < goldWords.length; gi++) {
      const gw = goldWords[gi];
      while (rawCursor < rawWords.length && rawWords[rawCursor].endTime < gw.startTime - 1.6) {
        rawCursor++;
      }
      let bestIdx = -1;
      let bestCost = Infinity;
      let isSameLex = false;
      for (let ri = rawCursor; ri < Math.min(rawWords.length, rawCursor + 18); ri++) {
        if (usedRaw.has(ri)) continue;
        const rw = rawWords[ri];
        if (rw.startTime > gw.endTime + 1.6) break;
        const dtStart = Math.abs(gw.startTime - rw.startTime);
        const dtEnd = Math.abs(gw.endTime - rw.endTime);
        const dtAvg = (dtStart + dtEnd) * 0.5;
        const exact = rw.norm === gw.norm;
        const asciiMatch = !exact && rw.ascii === gw.ascii && gw.ascii.length >= 2;
        if (exact) {
          const cost = dtAvg;
          if (cost < bestCost && dtStart <= 1.25 && dtEnd <= 1.25) {
            bestCost = cost;
            bestIdx = ri;
            isSameLex = true;
          }
        } else if (asciiMatch && dtAvg <= 0.45) {
          const cost = dtAvg + 0.15;
          if (cost < bestCost) {
            bestCost = cost;
            bestIdx = ri;
            isSameLex = false;
          }
        } else if (!isSameLex && dtStart <= 0.22 && dtEnd <= 0.25 && Math.abs(rw.wordIdx - gw.wordIdx) <= 1) {
          // Strongly overlapping single-word substitution (likely ASR mishearing!)
          const cost = dtAvg + 0.32;
          if (cost < bestCost) {
            bestCost = cost;
            bestIdx = ri;
            isSameLex = false;
          }
        }
      }

      if (bestIdx !== -1) {
        usedRaw.add(bestIdx);
        const rw = rawWords[bestIdx];
        const dStartMs = Math.round((gw.startTime - rw.startTime) * 1000);
        const dEndMs = Math.round((gw.endTime - rw.endTime) * 1000);

        if (isSameLex) {
          // Record micro-timing calibration only for genuine alignment nudges (<= 650ms)
          if (Math.abs(dStartMs) <= 650 && Math.abs(dEndMs) <= 850) {
            startDeltasMs.push(dStartMs);
            endDeltasMs.push(dEndMs);
            absErrorsMs.push(Math.abs(dStartMs));
            if (Math.abs(dStartMs) >= 25 || Math.abs(dEndMs) >= 35) {
              wordsTimingFixed++;
              const prevBias = memory.lexicon.wordTimingBias[gw.norm] || { startBiasMs: 0, endBiasMs: 0, count: 0 };
              const nextCnt = Math.min(50, prevBias.count + 1);
              const alpha = 1 / Math.min(8, nextCnt);
              memory.lexicon.wordTimingBias[gw.norm] = {
                startBiasMs: Math.round(Math.max(-120, Math.min(120, prevBias.startBiasMs * (1 - alpha) + dStartMs * alpha))),
                endBiasMs: Math.round(Math.max(-140, Math.min(140, prevBias.endBiasMs * (1 - alpha) + dEndMs * alpha))),
                count: nextCnt
              };
            }
          }
        } else if (rw.norm && gw.norm && rw.norm !== gw.norm && rw.norm.length >= 2 && gw.norm.length >= 2) {
          wordsTextFixed++;
          newConfusionPairs.push({ wrong: rw.norm, right: gw.text });
          if (isInterestingHotword(gw.text)) {
            newHotwords.add(gw.text);
          }
        }
      }
    }
  }

  // Update confusion map & custom hotwords
  const now = Date.now();
  for (const pair of newConfusionPairs) {
    const existing = memory.lexicon.confusionMap[pair.wrong];
    if (existing && normalizeViToken(existing.right) === normalizeViToken(pair.right)) {
      existing.count = Math.min(99, (existing.count || 1) + 1);
      existing.right = pair.right;
      existing.lastSeenAt = now;
    } else {
      memory.lexicon.confusionMap[pair.wrong] = {
        right: pair.right,
        count: 1,
        lastSeenAt: now
      };
    }
  }
  for (const hw of newHotwords) {
    const key = normalizeViToken(hw);
    if (!key) continue;
    const prev = memory.lexicon.customHotwords[key];
    memory.lexicon.customHotwords[key] = {
      word: hw,
      count: Math.min(99, (prev?.count || 0) + 1),
      lastSeenAt: now
    };
  }
  // Keep lexicon bounded cleanly (top 400 hotwords, top 300 confusions, top 500 word timing biases)
  const trimDict = (obj, maxEntries) => {
    const keys = Object.keys(obj);
    if (keys.length <= maxEntries) return obj;
    keys.sort((a, b) => ((obj[b]?.count || 0) - (obj[a]?.count || 0)) || ((obj[b]?.lastSeenAt || 0) - (obj[a]?.lastSeenAt || 0)));
    const next = {};
    for (const k of keys.slice(0, maxEntries)) next[k] = obj[k];
    return next;
  };
  memory.lexicon.customHotwords = trimDict(memory.lexicon.customHotwords, 400);
  memory.lexicon.confusionMap = trimDict(memory.lexicon.confusionMap, 300);
  memory.lexicon.wordTimingBias = trimDict(memory.lexicon.wordTimingBias, 500);

  // Update damped EMA timing calibration (global + tempo bucket)
  const songStartDeltaMs = startDeltasMs.length >= 6 ? Math.round(trimmedMean(startDeltasMs, 0.18)) : 0;
  const songEndDeltaMs = endDeltasMs.length >= 6 ? Math.round(trimmedMean(endDeltasMs, 0.18)) : 0;
  const songMaeMs = absErrorsMs.length >= 4 ? Math.round(absErrorsMs.reduce((a, b) => a + b, 0) / absErrorsMs.length) : 0;

  const existingIdx = memory.songHistory.findIndex((s) => s.id === songHash);
  const isNewSong = existingIdx === -1;

  if (startDeltasMs.length >= 6 && (isNewSong || forceCapture)) {
    const cal = memory.timingCalibration;
    const prevSamples = cal.sampleCount || 0;
    const songAlpha = prevSamples === 0 ? 0.45 : Math.min(0.28, Math.max(0.08, startDeltasMs.length / (prevSamples + startDeltasMs.length)));
    cal.globalStartBiasMs = Math.round(Math.max(-100, Math.min(100, cal.globalStartBiasMs * (1 - songAlpha) + songStartDeltaMs * songAlpha)));
    cal.globalEndBiasMs = Math.round(Math.max(-130, Math.min(130, cal.globalEndBiasMs * (1 - songAlpha) + songEndDeltaMs * songAlpha)));
    cal.sampleCount = prevSamples + startDeltasMs.length;

    const bucket = cal.byTempoBucket[tempoBucket] || createEmptyBucket();
    const bAlpha = bucket.sampleCount === 0 ? 0.5 : Math.min(0.32, Math.max(0.1, startDeltasMs.length / (bucket.sampleCount + startDeltasMs.length)));
    bucket.startBiasMs = Math.round(Math.max(-100, Math.min(100, bucket.startBiasMs * (1 - bAlpha) + songStartDeltaMs * bAlpha)));
    bucket.endBiasMs = Math.round(Math.max(-130, Math.min(130, bucket.endBiasMs * (1 - bAlpha) + songEndDeltaMs * bAlpha)));
    bucket.sampleCount += startDeltasMs.length;
    if (isNewSong) bucket.songCount = (bucket.songCount || 0) + 1;
    cal.byTempoBucket[tempoBucket] = bucket;
  }

  // Save Gold Dataset record for Phase 2 Auto-Tune & Joint Scorer / GPU Fine-Tuning
  const { goldDir, manifestPath } = resolveLearningPaths(dataRootOverride);
  const goldStem = `song_${songHash}`;
  const goldSamplePath = path.join(goldDir, `${goldStem}.json`);
  const hasVocalAudio = Boolean(vocalsPath && fs.existsSync(vocalsPath));
  const persistedFeats = persistCompactAcousticFeatures({
    sampleDir: goldDir,
    sampleStem: goldStem,
    vocalsPath: hasVocalAudio ? vocalsPath : "",
    audioSourcePath: audioSourcePath && fs.existsSync(audioSourcePath) ? audioSourcePath : "",
    fireAndForget: true
  });
  const goldSample = {
    id: songHash,
    songTitle: String(songTitle || "Untitled"),
    tempoBucket,
    lyricSource,
    durationSec: Number(durationSec) || 0,
    sessionId: extractSessionIdFromPath(vocalsPath || audioSourcePath),
    vocalsPath: hasVocalAudio ? vocalsPath : "",
    audioSourcePath: audioSourcePath && fs.existsSync(audioSourcePath) ? audioSourcePath : "",
    featuresNpzFile: persistedFeats.featuresNpzFile || "",
    beatGridFile: persistedFeats.beatGridFile || "",
    capturedAt: now,
    metrics: {
      lineCount: goldTimed.length,
      wordCount: goldWords.length,
      matchedRawWords: startDeltasMs.length,
      wordsTimingFixed,
      wordsTextFixed,
      meanStartDeltaMs: songStartDeltaMs,
      meanEndDeltaMs: songEndDeltaMs,
      maeMs: songMaeMs
    },
    goldLines: goldTimed,
    rawAiLines: Array.isArray(rawAiLines) ? rawAiLines : []
  };
  writeJsonAtomic(goldSamplePath, goldSample);

  const historyEntry = {
    id: songHash,
    songTitle: String(songTitle || "Untitled").slice(0, 80),
    learnedAt: now,
    tempoBucket,
    lineCount: goldTimed.length,
    wordCount: goldWords.length,
    wordsTimingFixed,
    wordsTextFixed,
    meanStartDeltaMs: songStartDeltaMs,
    meanEndDeltaMs: songEndDeltaMs,
    maeMs: songMaeMs,
    hasVocalAudio,
    sampleFile: path.basename(goldSamplePath)
  };

  if (isNewSong) {
    memory.songHistory.unshift(historyEntry);
    memory.stats.songsLearned = (memory.stats.songsLearned || 0) + 1;
  } else {
    memory.songHistory[existingIdx] = historyEntry;
  }
  memory.songHistory = memory.songHistory.slice(0, 120);

  // Rebuild clean manifest.jsonl from disk samples
  try {
    const sampleFiles = fs
      .readdirSync(goldDir)
      .filter((f) => f.startsWith("song_") && f.endsWith(".json") && !f.endsWith("_beat_grid.json"));
    memory.stats.goldDatasetCount = sampleFiles.length;
    const manifestLines = [];
    for (const sf of sampleFiles) {
      try {
        const sObj = JSON.parse(fs.readFileSync(path.join(goldDir, sf), "utf8"));
        manifestLines.push(JSON.stringify({
          id: sObj.id,
          songTitle: sObj.songTitle,
          tempoBucket: sObj.tempoBucket,
          sessionId: sObj.sessionId || extractSessionIdFromPath(sObj.vocalsPath || sObj.audioSourcePath),
          vocalsPath: sObj.vocalsPath || "",
          audioSourcePath: sObj.audioSourcePath || "",
          featuresNpzFile: sObj.featuresNpzFile || "",
          beatGridFile: sObj.beatGridFile || "",
          sampleFile: sf,
          lineCount: sObj.metrics?.lineCount || 0,
          wordCount: sObj.metrics?.wordCount || 0,
          maeMs: sObj.metrics?.maeMs || 0,
          capturedAt: sObj.capturedAt
        }));
      } catch {
      }
    }
    fs.writeFileSync(manifestPath, manifestLines.join("\n") + (manifestLines.length ? "\n" : ""), "utf8");
  } catch {
  }

  if (isNewSong) {
    memory.stats.totalTimingCorrections = (memory.stats.totalTimingCorrections || 0) + wordsTimingFixed;
    memory.stats.totalTextCorrections = (memory.stats.totalTextCorrections || 0) + wordsTextFixed;
  }
  if (songMaeMs > 0) {
    const prevMae = memory.stats.rollingMaeMs || 0;
    memory.stats.rollingMaeMs = prevMae > 0 ? Math.round(prevMae * 0.75 + songMaeMs * 0.25) : songMaeMs;
  }

  saveLearningMemory(memory, dataRootOverride);

  return {
    ok: true,
    isNewSong,
    songId: songHash,
    tempoBucket,
    wordsTimingFixed,
    wordsTextFixed,
    meanStartDeltaMs: songStartDeltaMs,
    meanEndDeltaMs: songEndDeltaMs,
    maeMs: songMaeMs,
    hotwordsAdded: newHotwords.size,
    confusionPairsAdded: newConfusionPairs.length,
    summary: buildLearningSummary(memory, dataRootOverride)
  };
}

/**
 * Build runtime priors (learned hotwords + tempo-aware timing calibration) for a new alignment run.
 */
export function buildLearningPriors(dataRootOverride = null, tempoHint = "medium") {
  const memory = loadLearningMemory(dataRootOverride);
  const hwEntries = Object.values(memory.lexicon.customHotwords || {})
    .sort((a, b) => ((b.count || 0) - (a.count || 0)) || ((b.lastSeenAt || 0) - (a.lastSeenAt || 0)))
    .slice(0, 60)
    .map((e) => e.word);

  const confTargets = Object.values(memory.lexicon.confusionMap || {})
    .sort((a, b) => (b.count || 0) - (a.count || 0))
    .slice(0, 40)
    .map((e) => e.right);

  const mergedHotwords = [];
  const seen = new Set();
  for (const w of [...confTargets, ...hwEntries]) {
    const k = normalizeViToken(w);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    mergedHotwords.push(w);
  }

  const cal = memory.timingCalibration;
  const bucket = cal.byTempoBucket?.[tempoHint] || createEmptyBucket();
  const useBucket = (bucket.sampleCount || 0) >= 24;
  const rawStartBias = useBucket ? bucket.startBiasMs : cal.globalStartBiasMs;
  const rawEndBias = useBucket ? bucket.endBiasMs : cal.globalEndBiasMs;
  const sampleBase = useBucket ? bucket.sampleCount : cal.sampleCount;
  // Confidence ramp: 0 below 16 samples, smoothly ramps up to 1.0 at 80 samples
  const confidence = sampleBase >= 16 ? Math.min(1, (sampleBase - 12) / 68) : 0;

  return {
    memory,
    hotwordsList: mergedHotwords.slice(0, 80),
    hotwordsText: mergedHotwords.slice(0, 80).join(" "),
    calibrationConfidence: Number(confidence.toFixed(3)),
    startBiasMs: Math.round(Math.max(-75, Math.min(75, rawStartBias * confidence))),
    endBiasMs: Math.round(Math.max(-90, Math.min(90, rawEndBias * confidence))),
    confusionMap: memory.lexicon.confusionMap || {},
    wordTimingBias: memory.lexicon.wordTimingBias || {}
  };
}

function getVocalEnergyInSpan(vocalActivity, startSec, endSec) {
  if (!vocalActivity || !(endSec > startSec)) return null;
  if (typeof vocalActivity.getActiveRatio === "function") {
    const activeRatio = Number(vocalActivity.getActiveRatio(startSec, endSec)) || 0;
    const meanRms = typeof vocalActivity.getMeanRms === "function" ? Number(vocalActivity.getMeanRms(startSec, endSec)) || 0 : 0;
    return { activeRatio, meanRms, threshold: Number(vocalActivity.p90 || 0.05) * 0.2 };
  }
  if (vocalActivity.activeFlags && vocalActivity.activeFlags.length > 0 && Number(vocalActivity.frameSec) > 0) {
    const fSec = Number(vocalActivity.frameSec);
    const i0 = Math.max(0, Math.floor(startSec / fSec));
    const i1 = Math.min(vocalActivity.activeFlags.length, Math.ceil(endSec / fSec));
    if (i1 <= i0) return null;
    let active = 0;
    for (let i = i0; i < i1; i++) {
      if (vocalActivity.activeFlags[i]) active++;
    }
    return { activeRatio: active / (i1 - i0), meanRms: 0, threshold: 0.015 };
  }
  if (!Array.isArray(vocalActivity.rms) || !Array.isArray(vocalActivity.times) || vocalActivity.rms.length === 0) {
    return null;
  }
  const times = vocalActivity.times;
  const rms = vocalActivity.rms;
  const thr = Number(vocalActivity.threshold) || 0.015;
  let total = 0;
  let active = 0;
  let sumRms = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (t < startSec) continue;
    if (t > endSec) break;
    total++;
    sumRms += rms[i];
    if (rms[i] >= thr) active++;
  }
  if (total === 0) return null;
  return { activeRatio: active / total, meanRms: sumRms / total, threshold: thr };
}

function isOpenOrNasalViWord(word) {
  const norm = String(word || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  if (!norm) return true;
  return !/(?:ch|[ptc])$/.test(norm);
}

function findVocalTailEndSec(vocalActivity, fromSec, maxEndSec, options = {}) {
  if (!vocalActivity || !(maxEndSec > fromSec)) return null;
  const requireStartActive = Boolean(options?.requireStartActive);
  const maxQuietSteps = Number(options?.maxQuietSteps) || 0;
  if (vocalActivity.activeFlags && vocalActivity.activeFlags.length > 0 && Number(vocalActivity.frameSec) > 0) {
    const fSec = Number(vocalActivity.frameSec);
    const i0 = Math.max(0, Math.floor(fromSec / fSec));
    const i1 = Math.min(vocalActivity.activeFlags.length, Math.ceil(maxEndSec / fSec));
    if (requireStartActive) {
      const startOk = Boolean(vocalActivity.activeFlags[i0]) || (i0 > 0 && Boolean(vocalActivity.activeFlags[i0 - 1]));
      if (!startOk) return null;
    }
    const quietLimit = maxQuietSteps > 0 ? maxQuietSteps : 2;
    let lastActive = null;
    let consecutiveQuiet = 0;
    for (let i = i0; i < i1; i++) {
      if (vocalActivity.activeFlags[i]) {
        lastActive = (i + 1) * fSec;
        consecutiveQuiet = 0;
      } else {
        consecutiveQuiet++;
        if (consecutiveQuiet >= quietLimit && lastActive !== null) break;
      }
    }
    return lastActive !== null ? Math.min(maxEndSec, lastActive) : null;
  }
  if (!Array.isArray(vocalActivity.rms) || !Array.isArray(vocalActivity.times)) {
    return null;
  }
  const times = vocalActivity.times;
  const rms = vocalActivity.rms;
  const thr = Math.max(0.01, (Number(vocalActivity.threshold) || 0.018) * 0.72);
  if (requireStartActive) {
    let startHit = false;
    for (let i = 0; i < times.length; i++) {
      const t = times[i];
      if (t < fromSec - 0.06) continue;
      if (t > fromSec + 0.08) break;
      if (rms[i] >= thr) {
        startHit = true;
        break;
      }
    }
    if (!startHit) return null;
  }
  const quietLimit = maxQuietSteps > 0 ? maxQuietSteps : 4;
  let lastActive = null;
  let consecutiveQuiet = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (t < fromSec) continue;
    if (t > maxEndSec) break;
    if (rms[i] >= thr) {
      lastActive = t;
      consecutiveQuiet = 0;
    } else {
      consecutiveQuiet++;
      if (consecutiveQuiet >= quietLimit && lastActive !== null) break;
    }
  }
  return lastActive;
}

/**
 * Score a single aligned line across CTC confidence, uncertainty ratio, anti-bunching,
 * folk melisma-lag / crushed-short-line anomalies, and vocal activity overlap.
 */
export function scoreAlignedLineQuality(line, vocalActivity = null) {
  if (!line || line.hasTiming === false) return { score: 0, reasons: ["no_timing"] };
  const sylls = Array.isArray(line.syllables) ? line.syllables : [];
  if (sylls.length === 0) return { score: 0.1, reasons: ["no_syllables"] };

  const reasons = [];
  const confs = sylls.map((s) => (typeof s.confidence === "number" ? s.confidence : (typeof line.lineConfidence === "number" ? line.lineConfidence : 0.65)));
  const avgConf = confs.reduce((a, b) => a + b, 0) / confs.length;
  const uncCount = sylls.filter((s) => Boolean(s.unc) || Boolean(s.isFallback)).length;
  const uncRatio = uncCount / sylls.length;

  if (avgConf < 0.52) reasons.push("low_confidence");
  if (uncRatio >= 0.34) reasons.push("high_unc");

  // Bunching / collapsed syllable / crushed short folk-line check
  let microCount = 0;
  let maxDur = 0;
  let inversionCount = 0;
  const durs = [];
  for (let i = 0; i < sylls.length; i++) {
    const d = Math.max(0, (Number(sylls[i].endTime) || 0) - (Number(sylls[i].startTime) || 0));
    durs.push(d);
    if (d <= 0.085) microCount++;
    if (d > maxDur) maxDur = d;
    if (i > 0 && Number(sylls[i].startTime) < Number(sylls[i - 1].endTime) - 0.03) inversionCount++;
  }
  const totalDur = Math.max(0, (Number(line.endTime) || 0) - (Number(line.startTime) || 0));
  const avgDur = totalDur / Math.max(1, sylls.length);
  const bunched = sylls.length >= 4 && microCount >= Math.ceil(sylls.length * 0.45) && maxDur >= 1.1;
  const crushedShort =
    sylls.length >= 2 &&
    ((avgDur < 0.145 && totalDur < Math.max(0.42, sylls.length * 0.145)) ||
      (sylls.length <= 4 && microCount >= Math.max(2, Math.ceil(sylls.length * 0.6))));
  if (bunched) reasons.push("bunched_syllables");
  if (crushedShort) reasons.push("crushed_short_line");
  if (inversionCount > 0) reasons.push("overlap_inversion");

  // Folk melisma-lag / choir-echo delay check (non-final syllable stretched >= 1.65s & >= 2.8x sibling median,
  // or wide active-vocal interior dead gap >= 0.85s right before a delayed melismatic word)
  let melismaLag = false;
  if (sylls.length >= 3) {
    for (let i = 0; i < durs.length - 1; i++) {
      const others = durs.filter((_, idx) => idx !== i).sort((a, b) => a - b);
      const mid = Math.floor(others.length / 2);
      const medOther = others.length === 0
        ? 0.3
        : (others.length % 2 === 0 ? (others[mid - 1] + others[mid]) * 0.5 : others[mid]);
      if (durs[i] >= 1.65 && durs[i] >= Math.max(0.85, medOther * 2.8)) {
        melismaLag = true;
        break;
      }
    }
  }
  if (!melismaLag && sylls.length >= 2 && vocalActivity) {
    for (let i = 1; i < sylls.length; i++) {
      const gSt = Number(sylls[i - 1].endTime) || 0;
      const gEt = Number(sylls[i].startTime) || 0;
      if (gEt - gSt >= 0.85) {
        const gEn = getVocalEnergyInSpan(vocalActivity, gSt, gEt);
        if (gEn && gEn.activeRatio >= 0.6) {
          melismaLag = true;
          break;
        }
      }
    }
  }
  if (melismaLag) reasons.push("melisma_lag");

  let antiBunchScore = (bunched || crushedShort)
    ? 0.15
    : Math.max(0, 1 - (microCount / Math.max(1, sylls.length)) * 0.6 - inversionCount * 0.3);
  if (melismaLag) antiBunchScore = Math.min(antiBunchScore, 0.32);

  // Vocal activity overlap check
  let vocalScore = 0.75;
  const energy = getVocalEnergyInSpan(vocalActivity, Number(line.startTime), Number(line.endTime));
  if (energy) {
    vocalScore = Math.max(0, Math.min(1, energy.activeRatio));
    if (energy.activeRatio < 0.32 && totalDur >= 0.6) {
      reasons.push("silent_zone_drift");
    }
  }

  const anomalyPenalty = (crushedShort ? 0.28 : 0) + (melismaLag ? 0.14 : 0);
  const rawComposite =
    0.48 * Math.max(0, Math.min(1, avgConf)) +
    0.24 * (1 - uncRatio) +
    0.16 * vocalScore +
    0.12 * antiBunchScore -
    anomalyPenalty;
  const composite = Number(Math.max(0, Math.min(1, rawComposite)).toFixed(4));

  return { score: composite, avgConf, uncRatio, bunched, crushedShort, melismaLag, vocalScore, reasons };
}

/**
 * Identify low-confidence / anomalous lines and group them into compact Pass-2 repair windows.
 * Automatically expands windows around crushed short lines to include a bar-stealing stretched neighbor
 * so Pass-2 jointly re-aligns both lines and restores the stolen rhythmic bar.
 */
export function selectSelfCorrectionWindows(lines, vocalActivity = null, maxWindows = 6) {
  const flaggedMap = new Map();
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln || ln.hasTiming === false || !(Number(ln.endTime) > Number(ln.startTime))) continue;
    const q = scoreAlignedLineQuality(ln, vocalActivity);
    if (q.reasons.length > 0 || q.score < 0.6) {
      flaggedMap.set(i, { idx: i, ...q, jointNeighbor: false });
    }
  }
  if (flaggedMap.size === 0) return { flagged: [], windows: [] };

  // Expand crushed short lines to include adjacent bar-stealing stretched neighbor
  const jointIndices = new Set();
  const isStretchedNeighbor = (ln) => {
    if (!ln || ln.hasTiming === false) return false;
    const wc = Math.max(1, Array.isArray(ln.syllables) ? ln.syllables.length : String(ln.text || "").trim().split(/\s+/).length);
    const dur = (Number(ln.endTime) || 0) - (Number(ln.startTime) || 0);
    return dur >= 3.2 || (dur / wc) >= 0.72;
  };
  for (const item of Array.from(flaggedMap.values())) {
    if (!item.crushedShort) continue;
    const curLn = lines[item.idx];
    if (item.idx > 0) {
      const prevLn = lines[item.idx - 1];
      if (prevLn && (Number(curLn.startTime) - Number(prevLn.endTime)) <= 0.45 && isStretchedNeighbor(prevLn)) {
        jointIndices.add(item.idx);
        jointIndices.add(item.idx - 1);
        if (!flaggedMap.has(item.idx - 1)) {
          const pq = scoreAlignedLineQuality(prevLn, vocalActivity);
          flaggedMap.set(item.idx - 1, { idx: item.idx - 1, ...pq, jointNeighbor: true });
        }
      }
    }
    if (item.idx + 1 < lines.length) {
      const nextLn = lines[item.idx + 1];
      if (nextLn && (Number(nextLn.startTime) - Number(curLn.endTime)) <= 0.45 && isStretchedNeighbor(nextLn)) {
        jointIndices.add(item.idx);
        jointIndices.add(item.idx + 1);
        if (!flaggedMap.has(item.idx + 1)) {
          const nq = scoreAlignedLineQuality(nextLn, vocalActivity);
          flaggedMap.set(item.idx + 1, { idx: item.idx + 1, ...nq, jointNeighbor: true });
        }
      }
    }
  }

  const flagged = Array.from(flaggedMap.values()).sort((a, b) => a.idx - b.idx);

  // Group adjacent flagged lines (within <= 1 line gap and <= 14s window span)
  const windows = [];
  for (const item of flagged) {
    const ln = lines[item.idx];
    const lastW = windows[windows.length - 1];
    const canMerge = lastW &&
      item.idx - lastW.endIdx <= 2 &&
      (Number(ln.endTime) - Number(lines[lastW.startIdx].startTime)) <= 14.0;
    if (canMerge) {
      lastW.endIdx = item.idx;
      lastW.flaggedIndices.push(item.idx);
      lastW.minScore = Math.min(lastW.minScore, item.score);
      if (jointIndices.has(item.idx)) lastW.jointRepair = true;
    } else {
      windows.push({
        startIdx: item.idx,
        endIdx: item.idx,
        flaggedIndices: [item.idx],
        minScore: item.score,
        jointRepair: jointIndices.has(item.idx)
      });
    }
  }

  // Prioritize worst-scoring windows first, cap at maxWindows to stay super fast
  windows.sort((a, b) => a.minScore - b.minScore);
  const chosen = windows.slice(0, maxWindows).sort((a, b) => a.startIdx - b.startIdx);

  return {
    flagged,
    windows: chosen.map((w) => {
      const prevLine = w.startIdx > 0 ? lines[w.startIdx - 1] : null;
      const nextLine = w.endIdx + 1 < lines.length ? lines[w.endIdx + 1] : null;
      const rawStart = Number(lines[w.startIdx].startTime) || 0;
      const rawEnd = Number(lines[w.endIdx].endTime) || rawStart + 1;
      const regionStart = Number(Math.max(0, prevLine ? Math.max(prevLine.endTime + 0.02, rawStart - 1.25) : rawStart - 1.25).toFixed(3));
      const tailPad = nextLine ? 1.25 : 4.5;
      const regionEnd = Number((nextLine ? Math.min(nextLine.startTime - 0.02, rawEnd + tailPad) : rawEnd + tailPad).toFixed(3));
      return {
        ...w,
        regionStart,
        regionEnd: Math.max(regionStart + 0.5, regionEnd)
      };
    })
  };
}

/**
 * Apply learned timing calibration & high-confidence lexicon fixes + acoustic tail polish safely.
 */
export function applyLearnedPriorsAndPolish(lines, options = {}) {
  const {
    priors = null,
    vocalActivity = null,
    allowTextFixes = false,
    enableCalibration = true
  } = options;

  let calibratedWords = 0;
  let lexiconFixedCount = 0;
  let tailsExtended = 0;
  const startBiasSec = enableCalibration && priors && priors.calibrationConfidence > 0 ? (priors.startBiasMs / 1000) : 0;
  const endBiasSec = enableCalibration && priors && priors.calibrationConfidence > 0 ? (priors.endBiasMs / 1000) : 0;
  const wordBiasMap = enableCalibration && priors ? (priors.wordTimingBias || {}) : {};
  const confusionMap = allowTextFixes && priors ? (priors.confusionMap || {}) : {};

  const out = lines.map((ln) => ({
    ...ln,
    syllables: Array.isArray(ln.syllables) ? ln.syllables.map((s) => ({ ...s })) : []
  }));

  for (let i = 0; i < out.length; i++) {
    const ln = out[i];
    if (!ln || ln.hasTiming === false || ln.syllables.length === 0) continue;
    const prevEnd = i > 0 && out[i - 1]?.hasTiming !== false ? Number(out[i - 1].endTime) + 0.03 : 0;
    const nextStart = i + 1 < out.length && out[i + 1]?.hasTiming !== false ? Number(out[i + 1].startTime) - 0.03 : Infinity;

    // 1) High-confidence learned text corrections (only when NOT custom pasted lyrics, count >= 2)
    if (allowTextFixes) {
      let lineTextChanged = false;
      for (const sy of ln.syllables) {
        const key = normalizeViToken(sy.text);
        const rule = confusionMap[key];
        if (rule && (rule.count || 0) >= 2 && rule.right && normalizeViToken(rule.right) !== key) {
          sy.text = rule.right;
          lineTextChanged = true;
          lexiconFixedCount++;
        }
      }
      if (lineTextChanged) {
        ln.text = ln.syllables.map((s) => s.text).join(" ");
      }
    }

    // 2) Learned micro-timing calibration (strictly monotonic, preserving smooth legato flow!)
    if (Math.abs(startBiasSec) >= 0.005 || Math.abs(endBiasSec) >= 0.005 || Object.keys(wordBiasMap).length > 0) {
      const origStarts = ln.syllables.map((s) => Number(s.startTime));
      const origEnds = ln.syllables.map((s) => Number(s.endTime));
      const origBridged = ln.syllables.map((s, wi) =>
        wi + 1 < ln.syllables.length && (origStarts[wi + 1] - origEnds[wi]) <= 0.08
      );
      for (let wi = 0; wi < ln.syllables.length; wi++) {
        const sy = ln.syllables[wi];
        const wb = wordBiasMap[normalizeViToken(sy.text)];
        const wordStartAdj = wb && wb.count >= 3 ? (wb.startBiasMs / 1000) * 0.45 : 0;
        const wordEndAdj = wb && wb.count >= 3 ? (wb.endBiasMs / 1000) * 0.45 : 0;
        const totalStartAdj = Math.max(-0.06, Math.min(0.06, startBiasSec + wordStartAdj));
        const isFinalOrPause = wi === ln.syllables.length - 1 || !origBridged[wi];
        const totalEndAdj = isFinalOrPause ? Math.max(-0.08, Math.min(0.08, endBiasSec + wordEndAdj)) : 0;

        if (Math.abs(totalStartAdj) >= 0.004 || Math.abs(totalEndAdj) >= 0.004) {
          const origDur = Math.max(0.055, origEnds[wi] - origStarts[wi]);
          const minDur = Math.min(origDur, 0.075);
          const minStart = wi === 0 ? prevEnd : Number(ln.syllables[wi - 1].startTime) + 0.05;
          const maxEnd = wi === ln.syllables.length - 1
            ? nextStart
            : Math.max(origEnds[wi], origStarts[wi + 1] + Math.min(0.06, Math.max(-0.06, startBiasSec)));
          let nSt = origStarts[wi] + totalStartAdj;
          let nEt = isFinalOrPause ? (origEnds[wi] + totalEndAdj) : Math.max(origEnds[wi], nSt + minDur);
          nSt = Math.max(minStart, nSt);
          if (wi > 0 && Number(ln.syllables[wi - 1].endTime) > nSt) {
            ln.syllables[wi - 1].endTime = Number(Math.max(Number(ln.syllables[wi - 1].startTime) + 0.05, nSt).toFixed(3));
            ln.syllables[wi - 1].durationCs = Math.max(5, Math.round((ln.syllables[wi - 1].endTime - ln.syllables[wi - 1].startTime) * 100));
          }
          nEt = Math.min(maxEnd, Math.max(nSt + minDur, nEt));
          if (nEt > nSt + 0.04) {
            sy.startTime = Number(nSt.toFixed(3));
            sy.endTime = Number(nEt.toFixed(3));
            sy.durationCs = Math.max(5, Math.round((sy.endTime - sy.startTime) * 100));
            calibratedWords++;
          }
        }
      }
      // Re-bridge legato interior syllables edge-to-edge so calibration NEVER injects choppy micro-gaps!
      for (let wi = 0; wi + 1 < ln.syllables.length; wi++) {
        const curSy = ln.syllables[wi];
        const nxtSy = ln.syllables[wi + 1];
        const postGap = Number(nxtSy.startTime) - Number(curSy.endTime);
        if ((origBridged[wi] && postGap > 0.001 && postGap <= 0.16) || (postGap > 0.001 && postGap <= 0.10)) {
          curSy.endTime = Number(Number(nxtSy.startTime).toFixed(3));
          curSy.durationCs = Math.max(5, Math.round((curSy.endTime - curSy.startTime) * 100));
        }
      }
    }

    // 3) Acoustic tail sustain rescue:
    //    - Rescue abruptly chopped tails (< 0.17s) on any word
    //    - Rescue prematurely truncated folk/bolero open/nasal melismas ONLY when vocal energy
    //      is actively continuing right across lastSy.endTime (never jumping over silence onto echoes!).
    //      Mid-song lines only trigger when genuinely cut short (< 1.15s) and find a true vocal drop;
    //      song finales / pre-interlude holds (>= 5s open room) allow rescuing up to 5.5s holds.
    const lastSy = ln.syllables[ln.syllables.length - 1];
    if (lastSy && vocalActivity) {
      const lastDur = Number(lastSy.endTime) - Number(lastSy.startTime);
      const lastIsOpen = isOpenOrNasalViWord(lastSy.text);
      const isFinale = !Number.isFinite(nextStart);
      const roomSec = Number.isFinite(nextStart) ? (nextStart - Number(lastSy.endTime)) : 6.0;
      const isOpenFinaleOrBreak = isFinale || roomSec >= 5.0;
      const shouldRescueShort = lastDur < 0.17;
      const shouldRescueMelisma =
        !shouldRescueShort &&
        lastIsOpen &&
        roomSec >= 0.45 &&
        (isOpenFinaleOrBreak ? lastDur < 4.5 : lastDur < 1.15);
      if (shouldRescueShort || shouldRescueMelisma) {
        const maxExt = shouldRescueMelisma
          ? (isOpenFinaleOrBreak ? 5.5 : Math.min(2.6, Math.max(0.9, roomSec - 0.06)))
          : 0.9;
        const searchCap = Math.min(nextStart - (shouldRescueMelisma ? 0.06 : 0.04), Number(lastSy.endTime) + maxExt);
        if (searchCap > Number(lastSy.endTime) + 0.12) {
          const tailEnd = findVocalTailEndSec(vocalActivity, Number(lastSy.endTime), searchCap, {
            requireStartActive: shouldRescueMelisma,
            maxQuietSteps: shouldRescueMelisma ? 3 : 0
          });
          const hitNaturalRelease = isFinale || (tailEnd !== null && tailEnd < searchCap - 0.08);
          if (
            tailEnd !== null &&
            (!shouldRescueMelisma || hitNaturalRelease) &&
            tailEnd > Number(lastSy.endTime) + (shouldRescueMelisma ? 0.18 : 0.09)
          ) {
            lastSy.endTime = Number(tailEnd.toFixed(3));
            lastSy.durationCs = Math.max(5, Math.round((lastSy.endTime - lastSy.startTime) * 100));
            tailsExtended++;
          }
        }
      }
    }

    ln.startTime = Number(ln.syllables[0].startTime.toFixed(3));
    ln.endTime = Number(ln.syllables[ln.syllables.length - 1].endTime.toFixed(3));
  }

  return {
    lines: out,
    calibratedWords,
    lexiconFixedCount,
    tailsExtended,
    appliedStartBiasMs: Math.round(startBiasSec * 1000),
    appliedEndBiasMs: Math.round(endBiasSec * 1000)
  };
}

/**
 * Pass-2 Self-Correction Engine:
 * 1) Audits every Pass-1 line for low CTC confidence, bunched syllables, or silent-zone drift.
 * 2) Re-aligns flagged windows using the complementary CTC engine (Wav2Vec2-VN <-> MMS_FA ensemble).
 * 3) Accepts Pass-2 ONLY when composite quality strictly beats Pass-1 (zero-regression guarantee).
 * 4) Applies learned tempo calibration, high-confidence lexicon fixes, and acoustic sustain polish.
 */
export async function runPass2SelfCorrection({
  vocalsPath,
  lines,
  vocalActivity = null,
  primaryCtcEngine = "auto",
  ktvLeadMs = 15,
  runRegionAligner = null,
  beatAudioPath = null,
  jobId = null,
  allowTextFixes = false,
  enableSelfCorrection = true,
  enableSelfLearning = true,
  dataRootOverride = null,
  onProgress = null
}) {
  const report = {
    enabled: Boolean(enableSelfCorrection),
    learningEnabled: Boolean(enableSelfLearning),
    inspectedLines: Array.isArray(lines) ? lines.length : 0,
    flaggedCount: 0,
    windowsChecked: 0,
    repairedLines: 0,
    repairedWords: 0,
    ensembleEngineUsed: null,
    tailsExtended: 0,
    lexiconFixedCount: 0,
    appliedStartBiasMs: 0,
    appliedEndBiasMs: 0,
    details: []
  };

  if (!Array.isArray(lines) || lines.length === 0) {
    return { lines: lines || [], report };
  }

  let working = lines.map((ln) => ({
    ...ln,
    syllables: Array.isArray(ln.syllables) ? ln.syllables.map((s) => ({ ...s })) : []
  }));

  const tempoBucket = estimateTempoBucket(working);
  const priors = enableSelfLearning ? buildLearningPriors(dataRootOverride, tempoBucket) : null;

  // Step A: Cross-engine Pass-2 Ensemble Retry on weak/anomalous windows
  if (enableSelfCorrection && typeof runRegionAligner === "function" && vocalsPath && fs.existsSync(vocalsPath)) {
    const { flagged, windows } = selectSelfCorrectionWindows(working, vocalActivity, 6);
    report.flaggedCount = flagged.length;
    report.windowsChecked = windows.length;

    if (windows.length > 0) {
      const altEngine = (primaryCtcEngine === "mms_fa" || primaryCtcEngine === "lyric_align_vi") ? "wav2vec2_vi" : "mms_fa";
      report.ensembleEngineUsed = altEngine;

      for (let wi = 0; wi < windows.length; wi++) {
        const win = windows[wi];
        if (typeof onProgress === "function") {
          onProgress(
            89 + Math.round(((wi + 1) / Math.max(1, windows.length)) * 8),
            `Tự kiểm chứng & sửa lỗi lượt 2 (${wi + 1}/${windows.length} vùng · ${altEngine === "mms_fa" ? "MMS_FA" : "Wav2Vec2-VN"})...`
          );
        }
        const sliceInput = working.slice(win.startIdx, win.endIdx + 1);
        try {
          const altAligned = await runRegionAligner({
            vocalsPath,
            lines: sliceInput,
            regionStart: win.regionStart,
            regionEnd: win.regionEnd,
            ctcEngine: altEngine,
            ktvLeadMs,
            beatAudioPath,
            jobId
          });
          if (!Array.isArray(altAligned) || altAligned.length !== sliceInput.length) continue;

          // Whole-window joint acceptance for multi-line slices (critical when a stretched neighbor
          // stole a crushed short line's bar, so moving the internal boundary between them must be
          // evaluated jointly instead of clamped against the old broken boundary!).
          let acceptedJointly = false;
          if (sliceInput.length >= 2) {
            const winLowerBound = win.startIdx > 0 ? Number(working[win.startIdx - 1].endTime) - 0.02 : 0;
            const winUpperBound = win.endIdx + 1 < working.length ? Number(working[win.endIdx + 1].startTime) + 0.02 : Infinity;
            let allValid = true;
            const qOldArr = [];
            const qNewArr = [];
            for (let k = 0; k < sliceInput.length; k++) {
              const cand = altAligned[k];
              if (!cand || !Array.isArray(cand.syllables) || cand.syllables.length === 0) {
                allValid = false;
                break;
              }
              if (k > 0 && Number(cand.startTime) < Number(altAligned[k - 1].endTime) - 0.05) {
                allValid = false;
                break;
              }
              qOldArr.push(scoreAlignedLineQuality(working[win.startIdx + k], vocalActivity));
              qNewArr.push(scoreAlignedLineQuality(cand, vocalActivity));
            }
            if (
              allValid &&
              Number(altAligned[0].startTime) >= winLowerBound - 0.15 &&
              Number(altAligned[altAligned.length - 1].endTime) <= winUpperBound + 0.15
            ) {
              const oldMean = qOldArr.reduce((a, q) => a + q.score, 0) / qOldArr.length;
              const newMean = qNewArr.reduce((a, q) => a + q.score, 0) / qNewArr.length;
              const oldMin = Math.min(...qOldArr.map((q) => q.score));
              const newMin = Math.min(...qNewArr.map((q) => q.score));
              if ((win.jointRepair || newMin > oldMin + 0.08) && newMean > oldMean + 0.025 && newMin > oldMin + 0.05) {
                let runningFloor = Math.max(0, winLowerBound);
                for (let k = 0; k < sliceInput.length; k++) {
                  const globalIdx = win.startIdx + k;
                  const oldLine = working[globalIdx];
                  const candLine = altAligned[k];
                  const fixedSylls = candLine.syllables.map((s) => ({ ...s }));
                  if (fixedSylls[0].startTime < runningFloor) {
                    fixedSylls[0].startTime = Number(runningFloor.toFixed(3));
                    if (fixedSylls[0].endTime < fixedSylls[0].startTime + 0.05) {
                      fixedSylls[0].endTime = Number((fixedSylls[0].startTime + 0.06).toFixed(3));
                    }
                  }
                  const lastS = fixedSylls[fixedSylls.length - 1];
                  if (k === sliceInput.length - 1 && Number.isFinite(winUpperBound) && lastS.endTime > winUpperBound) {
                    lastS.endTime = Number(Math.max(lastS.startTime + 0.06, winUpperBound).toFixed(3));
                  }
                  const newEnd = Number(lastS.endTime.toFixed(3));
                  runningFloor = newEnd + 0.01;
                  working[globalIdx] = {
                    ...oldLine,
                    ...candLine,
                    lineIndex: oldLine.lineIndex ?? (globalIdx + 1),
                    role: oldLine.role || candLine.role || "Nam",
                    syllables: fixedSylls,
                    startTime: Number(fixedSylls[0].startTime.toFixed(3)),
                    endTime: newEnd
                  };
                  report.repairedLines++;
                  report.repairedWords += fixedSylls.length;
                  report.details.push({
                    lineIndex: globalIdx + 1,
                    text: String(oldLine.text || "").slice(0, 42),
                    beforeScore: qOldArr[k].score,
                    afterScore: qNewArr[k].score,
                    reasons: qOldArr[k].reasons,
                    engine: altEngine,
                    jointWindow: true
                  });
                }
                acceptedJointly = true;
              }
            }
          }
          if (acceptedJointly) continue;

          for (let k = 0; k < sliceInput.length; k++) {
            const globalIdx = win.startIdx + k;
            const oldLine = working[globalIdx];
            const candLine = altAligned[k];
            if (!candLine || !Array.isArray(candLine.syllables) || candLine.syllables.length === 0) continue;

            // Enforce monotonic window boundaries against outside neighbors
            const lowerBound = globalIdx > 0 ? Number(working[globalIdx - 1].endTime) - 0.02 : 0;
            const upperBound = globalIdx + 1 < working.length ? Number(working[globalIdx + 1].startTime) + 0.02 : Infinity;
            if (Number(candLine.startTime) < lowerBound - 0.15 || Number(candLine.endTime) > upperBound + 0.15) {
              continue;
            }

            const qOld = scoreAlignedLineQuality(oldLine, vocalActivity);
            const qNew = scoreAlignedLineQuality(candLine, vocalActivity);
            if (qNew.score > qOld.score + 0.035) {
              // Clamp candidate cleanly inside neighbor bounds if slightly touching
              const fixedSylls = candLine.syllables.map((s) => ({ ...s }));
              if (fixedSylls[0].startTime < lowerBound) fixedSylls[0].startTime = Number(Math.max(0, lowerBound).toFixed(3));
              const lastS = fixedSylls[fixedSylls.length - 1];
              if (Number.isFinite(upperBound) && lastS.endTime > upperBound) {
                lastS.endTime = Number(Math.max(lastS.startTime + 0.06, upperBound).toFixed(3));
              }
              working[globalIdx] = {
                ...oldLine,
                ...candLine,
                lineIndex: oldLine.lineIndex ?? (globalIdx + 1),
                role: oldLine.role || candLine.role || "Nam",
                syllables: fixedSylls,
                startTime: Number(fixedSylls[0].startTime.toFixed(3)),
                endTime: Number(fixedSylls[fixedSylls.length - 1].endTime.toFixed(3))
              };
              report.repairedLines++;
              report.repairedWords += fixedSylls.length;
              report.details.push({
                lineIndex: globalIdx + 1,
                text: String(oldLine.text || "").slice(0, 42),
                beforeScore: qOld.score,
                afterScore: qNew.score,
                reasons: qOld.reasons,
                engine: altEngine
              });
            }
          }
        } catch {
          // Graceful skip if complementary engine isn't installed locally
        }
      }
    }
  }

  // Step B: Apply Learned Online Calibration + High-Confidence Lexicon + Acoustic Tail Rescue
  const polished = applyLearnedPriorsAndPolish(working, {
    priors,
    vocalActivity,
    allowTextFixes: Boolean(enableSelfLearning && allowTextFixes),
    enableCalibration: Boolean(enableSelfLearning)
  });
  working = polished.lines;
  report.tailsExtended = polished.tailsExtended;
  report.lexiconFixedCount = polished.lexiconFixedCount;
  report.appliedStartBiasMs = polished.appliedStartBiasMs;
  report.appliedEndBiasMs = polished.appliedEndBiasMs;

  // Update lifetime self-correction counter in learning memory
  const totalFixed = report.repairedLines + report.tailsExtended + report.lexiconFixedCount;
  try {
    const mem = loadLearningMemory(dataRootOverride);
    mem.stats.totalPass2Runs = (mem.stats.totalPass2Runs || 0) + 1;
    if (totalFixed > 0) {
      mem.stats.totalAutoRepairsApplied = (mem.stats.totalAutoRepairsApplied || 0) + totalFixed;
    }
    saveLearningMemory(mem, dataRootOverride);
  } catch {
  }

  return { lines: working, report };
}

export function addManualLexiconRule({ wrong = "", right = "", hotword = "" }, dataRootOverride = null) {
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

export function deleteLexiconRule({ type = "confusion", key = "" }, dataRootOverride = null) {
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

/**
 * Teacher-Student Distillation from ElevenLabs Scribe & Gemini Audio runs:
 * Automatically distills:
 *   1) Word-splitting & syllable duration priors (Vietnamese coda weights + per-word singing durations + phrase break gap)
 *   2) Acoustic phonetic aliases & confusion pairs (Offline Student vs Cloud Teacher disagreements -> Python CTC & Whisper)
 *   3) Teacher-vs-CTC timing calibration deltas (so Offline CTC converges toward ElevenLabs Scribe precision)
 *   4) Persistent Silver/Teacher Dataset samples (accelerating Phase-2 Auto-Tune & RTX 3060 GPU Fine-Tuning)
 */
export function learnFromCloudTeacherRun(payload = {}, dataRootOverride = null) {
  const {
    provider = "gemini", // "elevenlabs" | "gemini"
    modelUsed = "",
    mode = "full",       // "full" | "parallel" | "rescue"
    songTitle = "Unknown Song",
    vocalsPath = "",
    audioSourcePath = "",
    durationSec = 0,
    teacherLines = [],
    studentWhisperLines = [],
    ctcAlignedLines = [],
    officialLines = [],
    ktvLeadMs = 15
  } = payload;

  const cleanProvider = String(provider || "").toLowerCase().includes("eleven") ? "elevenlabs" : "gemini";
  const teacherTimed = (Array.isArray(teacherLines) ? teacherLines : []).filter(
    (l) => l && l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)
  );
  if (teacherTimed.length === 0) {
    return { ok: false, reason: "Không có câu có mốc thời gian từ Cloud Teacher để chưng cất." };
  }

  const memory = loadLearningMemory(dataRootOverride);
  const cd = memory.cloudDistillation;
  const now = Date.now();
  const tempoBucket = estimateTempoBucket(teacherTimed);
  const teacherWords = flattenTimedWords(teacherTimed);

  const trimDict = (obj, maxEntries) => {
    const keys = Object.keys(obj);
    if (keys.length <= maxEntries) return obj;
    keys.sort((a, b) => ((obj[b]?.count || 0) - (obj[a]?.count || 0)) || ((obj[b]?.lastSeenAt || 0) - (obj[a]?.lastSeenAt || 0)));
    const next = {};
    for (const k of keys.slice(0, maxEntries)) next[k] = obj[k];
    return next;
  };

  // 1) Distill Vietnamese singing syllable durations & coda ratios (tách từ rõ hơn)
  const codaDurs = { open: [], nasal: [], stop: [], foreign: [] };
  let wordDurSamples = 0;
  const isWordLevelTeacher = cleanProvider === "elevenlabs" || teacherWords.some((w) => w.endTime - w.startTime > 0.08 && w.endTime - w.startTime < 1.2);
  if (isWordLevelTeacher && teacherWords.length >= 4) {
    const validDurs = [];
    for (const tw of teacherWords) {
      const dur = tw.endTime - tw.startTime;
      if (dur < 0.07 || dur > 1.35) continue;
      validDurs.push(dur);
      const coda = classifyViCoda(tw.text);
      codaDurs[coda].push(dur);

      // Update per-word singing duration prior
      if (tw.norm.length >= 2) {
        const prevW = cd.wordDurationSec[tw.norm] || { sec: dur, count: 0, lastSeenAt: now };
        const nCnt = Math.min(80, (prevW.count || 0) + 1);
        const wAlpha = cleanProvider === "elevenlabs" ? Math.max(0.12, 1 / Math.min(8, nCnt)) : Math.max(0.08, 0.7 / Math.min(10, nCnt));
        cd.wordDurationSec[tw.norm] = {
          sec: Number((prevW.sec * (1 - wAlpha) + dur * wAlpha).toFixed(3)),
          count: nCnt,
          lastSeenAt: now
        };
        wordDurSamples++;
      }
    }

    // Update coda relative duration multipliers against song median syllable duration
    if (validDurs.length >= 8) {
      const songMedian = Math.max(0.14, trimmedMean(validDurs, 0.25));
      const cWeights = cd.codaDurationWeights;
      const cAlpha = cleanProvider === "elevenlabs" ? 0.22 : 0.14;
      for (const k of ["open", "nasal", "stop", "foreign"]) {
        if (codaDurs[k].length >= 2) {
          const ratio = Math.max(0.45, Math.min(1.65, trimmedMean(codaDurs[k], 0.18) / songMedian));
          cWeights[k] = Number((cWeights[k] * (1 - cAlpha) + ratio * cAlpha).toFixed(3));
        }
      }
      cWeights.sampleCount = (cWeights.sampleCount || 0) + validDurs.length;
    }
  }

  // 2) Distill optimal singing phrase-break gap (seconds) from Cloud Teacher lines
  const lineGaps = [];
  for (let i = 1; i < teacherTimed.length; i++) {
    const g = Number(teacherTimed[i].startTime) - Number(teacherTimed[i - 1].endTime);
    if (g >= 0.32 && g <= 1.85) lineGaps.push(g);
  }
  if (lineGaps.length >= 3) {
    // 25th percentile of genuine inter-line pauses is the sweet spot separating intra-line flow vs new phrase
    lineGaps.sort((a, b) => a - b);
    const p25 = lineGaps[Math.floor(lineGaps.length * 0.25)];
    const gapAlpha = cleanProvider === "elevenlabs" ? 0.24 : 0.16;
    cd.phraseGapSec = Number(Math.max(0.52, Math.min(1.08, (cd.phraseGapSec || 0.78) * (1 - gapAlpha) + p25 * gapAlpha)).toFixed(3));
    cd.phraseGapSamples = (cd.phraseGapSamples || 0) + lineGaps.length;
  }

  // 3) Distill singing vocabulary / proper nouns into Whisper hotwords
  let hotwordsLearned = 0;
  for (const ln of teacherTimed) {
    const tokens = String(ln.text || "").trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const cleaned = tokens[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (!cleaned || cleaned.length < 3 || cleaned.length > 26) continue;
      const isSpecial = (i > 0 && /^[A-ZÀ-Ỹ][a-zà-ỹ]{2,}/.test(cleaned)) || /[fjwz]/i.test(cleaned) || (mode === "rescue" && cleaned.length >= 4);
      if (!isSpecial) continue;
      const key = normalizeViToken(cleaned);
      if (!key) continue;
      const prev = memory.lexicon.customHotwords[key];
      memory.lexicon.customHotwords[key] = {
        word: cleaned,
        count: Math.min(99, (prev?.count || 0) + 1),
        source: cleanProvider,
        lastSeenAt: now
      };
      hotwordsLearned++;
    }
  }

  // 4) Distill Phonetic Aliases & Mishearing Rules (dò âm chuẩn hơn!)
  // Compare Offline Student (Whisper) OR Pre-official CTC words against Cloud Teacher / Official lyrics
  const studentCompareLines = (Array.isArray(studentWhisperLines) && studentWhisperLines.length > 0)
    ? studentWhisperLines
    : [];
  const studentWords = flattenTimedWords(studentCompareLines);
  let phoneticAliasesLearned = 0;
  if (studentWords.length > 0 && teacherWords.length > 0) {
    const usedStudent = new Set();
    let sCursor = 0;
    for (const tw of teacherWords) {
      while (sCursor < studentWords.length && studentWords[sCursor].endTime < tw.startTime - 0.65) sCursor++;
      let bestSi = -1;
      let bestDist = Infinity;
      for (let si = sCursor; si < Math.min(studentWords.length, sCursor + 12); si++) {
        if (usedStudent.has(si)) continue;
        const sw = studentWords[si];
        if (sw.startTime > tw.endTime + 0.65) break;
        const overlap = Math.min(tw.endTime, sw.endTime) - Math.max(tw.startTime, sw.startTime);
        const dt = Math.abs(tw.startTime - sw.startTime) + Math.abs(tw.endTime - sw.endTime);
        if ((overlap > 0.05 || dt < 0.45) && dt < bestDist) {
          bestDist = dt;
          bestSi = si;
        }
      }
      if (bestSi !== -1) {
        usedStudent.add(bestSi);
        const sw = studentWords[bestSi];
        if (sw.norm && tw.norm && sw.norm !== tw.norm && sw.norm.length >= 2 && tw.norm.length >= 2) {
          const prevA = cd.phoneticAliases[sw.norm];
          if (prevA && normalizeViToken(prevA.right) === tw.norm) {
            prevA.count = Math.min(99, (prevA.count || 1) + 1);
            prevA.right = tw.text;
            prevA.lastSeenAt = now;
          } else {
            cd.phoneticAliases[sw.norm] = {
              right: tw.text,
              count: 1,
              source: cleanProvider,
              lastSeenAt: now
            };
          }
          // Also reinforce confusionMap so Offline Whisper learns from Cloud Teacher mistakes
          const prevC = memory.lexicon.confusionMap[sw.norm];
          if (prevC && normalizeViToken(prevC.right) === tw.norm) {
            prevC.count = Math.min(99, (prevC.count || 1) + 1);
            prevC.right = tw.text;
            prevC.lastSeenAt = now;
          } else {
            memory.lexicon.confusionMap[sw.norm] = {
              right: tw.text,
              count: mode === "rescue" ? 2 : 1,
              source: cleanProvider,
              lastSeenAt: now
            };
          }
          phoneticAliasesLearned++;
        }
      }
    }
  }

  // 5) Teacher-vs-Offline-CTC Micro-Timing Calibration (gắn lời chuẩn hơn!)
  // Compensate for KTV lead already subtracted from CTC startTime, and only learn endBias from
  // line-final releases (never comparing ElevenLabs non-legato interior ends vs CTC legato ends!).
  const ctcWords = flattenTimedWords(Array.isArray(ctcAlignedLines) ? ctcAlignedLines : []);
  const ktvLeadSec = Math.max(0, Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) / 1000 : 0.015);
  let teacherTimingDeltas = 0;
  let meanTeacherDeltaMs = 0;
  if (cleanProvider === "elevenlabs" && ctcWords.length >= 8 && teacherWords.length >= 8) {
    const startDiffs = [];
    const endDiffs = [];
    let cCursor = 0;
    for (const tw of teacherWords) {
      while (cCursor < ctcWords.length && ctcWords[cCursor].endTime < tw.startTime - 0.5) cCursor++;
      for (let ci = cCursor; ci < Math.min(ctcWords.length, cCursor + 8); ci++) {
        const cw = ctcWords[ci];
        if (cw.startTime > tw.endTime + 0.5) break;
        if (cw.norm === tw.norm) {
          const dSt = Math.round((tw.startTime - (cw.startTime + ktvLeadSec)) * 1000);
          if (Math.abs(dSt) <= 200) {
            startDiffs.push(dSt);
          }
          if (cw.isLineEnd && tw.isLineEnd) {
            const dEt = Math.round((tw.endTime - cw.endTime) * 1000);
            if (Math.abs(dEt) <= 280) {
              endDiffs.push(dEt);
            }
          }
          break;
        }
      }
    }
    if (startDiffs.length >= 8) {
      teacherTimingDeltas = startDiffs.length;
      meanTeacherDeltaMs = Math.round(trimmedMean(startDiffs, 0.2));
      const meanEndMs = endDiffs.length >= 4 ? Math.round(trimmedMean(endDiffs, 0.2)) : 0;
      const cal = memory.timingCalibration;
      // Gentle teacher weight (0.14 max) so User Gold always has higher authority
      const tAlpha = cal.sampleCount < 16 ? 0.22 : 0.12;
      cal.globalStartBiasMs = Math.round(Math.max(-60, Math.min(60, cal.globalStartBiasMs * (1 - tAlpha) + meanTeacherDeltaMs * tAlpha)));
      if (endDiffs.length >= 4) {
        cal.globalEndBiasMs = Math.round(Math.max(-80, Math.min(80, cal.globalEndBiasMs * (1 - tAlpha) + meanEndMs * tAlpha)));
      }
      cal.sampleCount = (cal.sampleCount || 0) + Math.round(startDiffs.length * 0.5);
      const bucket = cal.byTempoBucket[tempoBucket] || createEmptyBucket();
      bucket.startBiasMs = Math.round(Math.max(-60, Math.min(60, bucket.startBiasMs * (1 - tAlpha) + meanTeacherDeltaMs * tAlpha)));
      if (endDiffs.length >= 4) {
        bucket.endBiasMs = Math.round(Math.max(-80, Math.min(80, bucket.endBiasMs * (1 - tAlpha) + meanEndMs * tAlpha)));
      }
      bucket.sampleCount = (bucket.sampleCount || 0) + Math.round(startDiffs.length * 0.5);
      cal.byTempoBucket[tempoBucket] = bucket;
    }
  }

  // Bound dictionary sizes
  cd.wordDurationSec = trimDict(cd.wordDurationSec, 650);
  cd.phoneticAliases = trimDict(cd.phoneticAliases, 400);
  memory.lexicon.customHotwords = trimDict(memory.lexicon.customHotwords, 450);
  memory.lexicon.confusionMap = trimDict(memory.lexicon.confusionMap, 350);

  // 6) Save structured Silver/Teacher distillation dataset sample (for Phase 2 Auto-Tune & GPU Fine-Tune)
  const { teacherDir, teacherManifestPath } = resolveLearningPaths(dataRootOverride);
  const runHash = crypto
    .createHash("sha1")
    .update(`${cleanProvider}|${mode}|${normalizeViToken(songTitle)}|${teacherTimed.length}`)
    .digest("hex")
    .slice(0, 12);
  const teacherStem = `teacher_${cleanProvider}_${runHash}`;
  const samplePath = path.join(teacherDir, `${teacherStem}.json`);
  const isNewTeacherSample = !fs.existsSync(samplePath);
  const qualityWeight = cleanProvider === "elevenlabs" ? 0.92 : (mode === "rescue" ? 0.88 : 0.85);
  const hasTeacherVocals = Boolean(vocalsPath && fs.existsSync(vocalsPath));
  const persistedTeacherFeats = persistCompactAcousticFeatures({
    sampleDir: teacherDir,
    sampleStem: teacherStem,
    vocalsPath: hasTeacherVocals ? vocalsPath : "",
    audioSourcePath: audioSourcePath && fs.existsSync(audioSourcePath) ? audioSourcePath : "",
    fireAndForget: true
  });
  const sampleDoc = {
    id: runHash,
    provider: cleanProvider,
    modelUsed: String(modelUsed || ""),
    mode,
    qualityWeight,
    songTitle: String(songTitle || "Untitled"),
    tempoBucket,
    durationSec: Number(durationSec) || 0,
    sessionId: extractSessionIdFromPath(vocalsPath || audioSourcePath),
    vocalsPath: hasTeacherVocals ? vocalsPath : "",
    audioSourcePath: audioSourcePath && fs.existsSync(audioSourcePath) ? audioSourcePath : "",
    featuresNpzFile: persistedTeacherFeats.featuresNpzFile || "",
    beatGridFile: persistedTeacherFeats.beatGridFile || "",
    capturedAt: now,
    metrics: {
      teacherLineCount: teacherTimed.length,
      teacherWordCount: teacherWords.length,
      wordDurSamples,
      phoneticAliasesLearned,
      hotwordsLearned,
      teacherTimingDeltas,
      meanTeacherDeltaMs
    },
    teacherLines: teacherTimed,
    studentWhisperLines: studentCompareLines,
    ctcAlignedLines: Array.isArray(ctcAlignedLines) ? ctcAlignedLines : [],
    officialLines: Array.isArray(officialLines) ? officialLines : []
  };
  writeJsonAtomic(samplePath, sampleDoc);

  // Rebuild teacher_dataset/manifest.jsonl & update counts
  try {
    const tFiles = fs
      .readdirSync(teacherDir)
      .filter((f) => f.startsWith("teacher_") && f.endsWith(".json") && !f.endsWith("_beat_grid.json"));
    memory.stats.teacherDatasetCount = tFiles.length;
    const mLines = [];
    for (const tf of tFiles) {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(teacherDir, tf), "utf8"));
        mLines.push(JSON.stringify({
          id: doc.id,
          provider: doc.provider,
          mode: doc.mode,
          qualityWeight: doc.qualityWeight,
          songTitle: doc.songTitle,
          tempoBucket: doc.tempoBucket,
          sessionId: doc.sessionId || extractSessionIdFromPath(doc.vocalsPath || doc.audioSourcePath),
          vocalsPath: doc.vocalsPath || "",
          featuresNpzFile: doc.featuresNpzFile || "",
          beatGridFile: doc.beatGridFile || "",
          sampleFile: tf,
          lineCount: doc.metrics?.teacherLineCount || 0,
          wordCount: doc.metrics?.teacherWordCount || 0,
          capturedAt: doc.capturedAt
        }));
      } catch {
      }
    }
    fs.writeFileSync(teacherManifestPath, mLines.join("\n") + (mLines.length ? "\n" : ""), "utf8");
  } catch {
  }

  if (isNewTeacherSample) {
    if (cleanProvider === "elevenlabs") {
      memory.stats.elevenLabsSongs = (memory.stats.elevenLabsSongs || 0) + 1;
    } else if (mode === "rescue") {
      memory.stats.geminiRescues = (memory.stats.geminiRescues || 0) + 1;
    } else {
      memory.stats.geminiSongs = (memory.stats.geminiSongs || 0) + 1;
    }
  }

  const runSummary = {
    id: runHash,
    provider: cleanProvider,
    modelUsed: String(modelUsed || ""),
    mode,
    songTitle: String(songTitle || "Untitled").slice(0, 72),
    capturedAt: now,
    teacherWords: teacherWords.length,
    wordDurSamples,
    phoneticAliasesLearned,
    hotwordsLearned,
    meanTeacherDeltaMs
  };
  const existingRunIdx = (cd.recentRuns || []).findIndex((r) => r.id === runHash);
  if (existingRunIdx >= 0) cd.recentRuns[existingRunIdx] = runSummary;
  else cd.recentRuns.unshift(runSummary);
  cd.recentRuns = cd.recentRuns.slice(0, 60);

  saveLearningMemory(memory, dataRootOverride);

  return {
    ok: true,
    provider: cleanProvider,
    mode,
    isNewSample: isNewTeacherSample,
    wordDurSamples,
    phoneticAliasesLearned,
    hotwordsLearned,
    teacherTimingDeltas,
    meanTeacherDeltaMs,
    phraseGapSec: cd.phraseGapSec,
    codaDurationWeights: cd.codaDurationWeights,
    summary: buildLearningSummary(memory, dataRootOverride)
  };
}

export function resetLearningMemory({ clearDataset = false } = {}, dataRootOverride = null) {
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

export function buildLearningSummary(memoryInput = null, dataRootOverride = null) {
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
