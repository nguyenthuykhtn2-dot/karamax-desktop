import { createDefaultLearningMemory, createEmptyBucket, loadLearningMemory, normalizeViToken, resolveLearningPaths, stripDiacriticsSimple, writeJsonAtomic } from "./store.mjs";

function classifyViCoda(word) {
  const ascii = stripDiacriticsSimple(word);
  if (!ascii) return "open";
  if (/[fjwz]/.test(ascii) || ascii.length >= 7) return "foreign";
  if (/(ch|p|t|c)$/.test(ascii)) return "stop";
  if (/(ng|nh|n|m)$/.test(ascii)) return "nasal";
  return "open";
}

function exportTeacherPriorsForPython(memory, dataRootOverride = null) {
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

function estimateTempoBucket(lines) {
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

function buildLearningPriors(dataRootOverride = null, tempoHint = "medium") {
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

export {
  buildLearningPriors,
  classifyViCoda,
  estimateTempoBucket,
  exportTeacherPriorsForPython,
  flattenTimedWords,
  isInterestingHotword,
  trimmedMean
};
