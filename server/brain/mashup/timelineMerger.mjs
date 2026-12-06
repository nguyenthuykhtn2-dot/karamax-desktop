import { VOCALIZATION_FILLER_EXACT, exactLowerToken, isGarbledWhisperToken, isWhisperHyphenOrVocalizationGibberish } from "../../../shared/textGuards.mjs";
import { capitalizeFirstChar, tokenizeLyricWords } from "../../local/subtitles.mjs";
import { CONSECUTIVE_PRONOUN_STUTTERS, WHISPER_HALLUCINATION_RE, buildAcousticSyllableLine, cleanAcousticToken, flattenWhisperToAcousticWords, looksLikePureDjStutter, matchCapitalization, normalizeMidSentenceCase, normalizeVi, splitAcousticRunIntoSubLines, wordSimilarity } from "../alignerCommon.mjs";
import { prepareUniqueSongCatalog } from "./segmentMatcher.mjs";
import { buildWhisperHotwordsFromCandidates, buildWhisperHotwordsFromText } from "./textNorm.mjs";

function stripDjStutterFromAcousticSpan(words) {
  if (!Array.isArray(words) || words.length === 0) return { words: [], hadStutter: false };
  const norms = words.map((w) => normalizeVi(w.text));
  const out = [];
  let hadStutter = false;
  let i = 0;
  while (i < words.length) {
    let j = i + 1;
    while (j < words.length && norms[j] && norms[j] === norms[i]) {
      j++;
    }
    const runLen = j - i;
    if (runLen >= 3) {
      hadStutter = true;
      out.push(words[i]);
      i = j;
    } else {
      out.push(words[i]);
      i++;
    }
  }
  return { words: out, hadStutter };
}
function fuseWordSequenceWithAsr(offWords, asrSpanWords, hadStutter, boundaryCtx = null) {
  const M = offWords.length;
  const K = asrSpanWords.length;
  if (M === 0 || K === 0) return null;
  const dp = Array.from({ length: M + 1 }, () => new Float32Array(K + 1));
  const bt = Array.from({ length: M + 1 }, () => new Uint8Array(K + 1));
  for (let i = 1; i <= M; i++) {
    dp[i][0] = i * -0.55;
    bt[i][0] = 2;
  }
  for (let j = 1; j <= K; j++) {
    dp[0][j] = j * -0.55;
    bt[0][j] = 3;
  }
  for (let i = 1; i <= M; i++) {
    for (let j = 1; j <= K; j++) {
      const o = offWords[i - 1];
      const a = asrSpanWords[j - 1].text;
      const sim = wordSimilarity(o, a);
      const subScore = sim >= 0.72 ? sim * 2.2 : sim >= 0.55 ? 0.5 : -0.35;
      const d = dp[i - 1][j - 1] + subScore;
      const u = dp[i - 1][j] - 0.55;
      const l = dp[i][j - 1] - 0.55;
      if (d >= u && d >= l) {
        dp[i][j] = d;
        bt[i][j] = 1;
      } else if (u >= l) {
        dp[i][j] = u;
        bt[i][j] = 2;
      } else {
        dp[i][j] = l;
        bt[i][j] = 3;
      }
    }
  }
  const ops = [];
  let i = M;
  let j = K;
  while (i > 0 || j > 0) {
    const dir = bt[i][j];
    if (i > 0 && j > 0 && dir === 1) {
      ops.push({ type: "sub", oi: i - 1, aj: j - 1 });
      i--;
      j--;
    } else if (i > 0 && (j === 0 || dir === 2)) {
      ops.push({ type: "delOff", oi: i - 1, aj: -1 });
      i--;
    } else {
      ops.push({ type: "insAsr", oi: -1, aj: j - 1 });
      j--;
    }
  }
  ops.reverse();
  const firstMatchedOpIdx = (() => {
    for (let k = 0; k < ops.length; k++) {
      if (ops[k].type === "sub" && wordSimilarity(offWords[ops[k].oi], asrSpanWords[ops[k].aj].text) >= 0.65) {
        return k;
      }
    }
    return ops.length;
  })();
  const lastMatchedOpIdx = (() => {
    for (let k = ops.length - 1; k >= 0; k--) {
      if (ops[k].type === "sub" && wordSimilarity(offWords[ops[k].oi], asrSpanWords[ops[k].aj].text) >= 0.65) {
        return k;
      }
    }
    return -1;
  })();
  const offFirstNorm = normalizeVi(offWords[0] || "");
  const offLastNorm = normalizeVi(offWords[M - 1] || "");
  const prevLastNorm = boundaryCtx?.prevLastNorm || "";
  const prevEndTime = Number.isFinite(boundaryCtx?.prevEndTime) ? boundaryCtx.prevEndTime : -Infinity;
  const nextFirstNorm = boundaryCtx?.nextFirstNorm || "";
  const nextStartTime = Number.isFinite(boundaryCtx?.nextStartTime) ? boundaryCtx.nextStartTime : Infinity;
  const opMatchedSub = ops.map((op) => {
    if (op.type !== "sub") return false;
    const oTok = offWords[op.oi];
    const aClean = cleanAcousticToken(asrSpanWords[op.aj].text) || asrSpanWords[op.aj].text;
    const oNorm = normalizeVi(oTok);
    const aNorm = normalizeVi(aClean);
    const isPronounOrRoleSwap = oNorm === "anh" && aNorm === "em" || oNorm === "em" && aNorm === "anh" || oNorm === "nang" && aNorm === "chang" || oNorm === "chang" && aNorm === "nang";
    return !isPronounOrRoleSwap && wordSimilarity(oTok, aClean) >= 0.68;
  });
  const offHasConsecutiveDup = (normW) => {
    for (let m = 1; m < M; m++) {
      if (normalizeVi(offWords[m]) === normW && normalizeVi(offWords[m - 1]) === normW) return true;
    }
    return false;
  };
  const fused = [];
  const fusedTimings = [];
  let changedCount = 0;
  let matchedCount = 0;
  for (let opIdx = 0; opIdx < ops.length; opIdx++) {
    const op = ops[opIdx];
    if (op.type === "sub") {
      const oTok = offWords[op.oi];
      const aObj = asrSpanWords[op.aj];
      const aClean = cleanAcousticToken(aObj.text) || aObj.text;
      if (opMatchedSub[opIdx]) {
        fused.push(oTok);
        fusedTimings.push(aObj);
        matchedCount++;
      } else {
        const repRaw = matchCapitalization(oTok, aClean);
        const rep = fused.length === 0 ? repRaw : normalizeMidSentenceCase(repRaw, fused[fused.length - 1]);
        const repNorm = normalizeVi(rep);
        const prevNorm = fused.length > 0 ? normalizeVi(fused[fused.length - 1]) : "";
        if (repNorm && repNorm === prevNorm && CONSECUTIVE_PRONOUN_STUTTERS.has(repNorm) && !offHasConsecutiveDup(repNorm)) {
          changedCount++;
          continue;
        }
        fused.push(rep);
        fusedTimings.push(aObj);
        if (exactLowerToken(rep) !== exactLowerToken(oTok)) changedCount++;
      }
    } else if (op.type === "insAsr") {
      const aObj = asrSpanWords[op.aj];
      const aClean = cleanAcousticToken(aObj.text);
      if (aClean && !isGarbledWhisperToken(aClean) && !VOCALIZATION_FILLER_EXACT.has(exactLowerToken(aClean))) {
        const aNorm = normalizeVi(aClean);
        // Guard against boundary bleed-over: do NOT append an extra ASR word at the very end of this line
        // if it duplicates the opening word of the immediately following line (e.g. "Hát dân ca [anh]" | "anh thấy yêu câu").
        const isTrailingBleed =
          opIdx > lastMatchedOpIdx &&
          nextFirstNorm &&
          aNorm === nextFirstNorm &&
          offLastNorm !== nextFirstNorm &&
          nextStartTime - aObj.endTime < 0.55;
        const isLeadingBleed =
          opIdx < firstMatchedOpIdx &&
          prevLastNorm &&
          aNorm === prevLastNorm &&
          offFirstNorm !== prevLastNorm &&
          aObj.startTime - prevEndTime < 0.55;
        if (isTrailingBleed || isLeadingBleed) {
          continue;
        }
        const prevNorm = fused.length > 0 ? normalizeVi(fused[fused.length - 1]) : "";
        if (aNorm && aNorm === prevNorm && !offHasConsecutiveDup(aNorm)) {
          continue;
        }
        const insTok = fused.length === 0 ? aClean : normalizeMidSentenceCase(aClean, fused[fused.length - 1]);
        fused.push(insTok);
        fusedTimings.push(aObj);
        changedCount++;
      }
    } else if (op.type === "delOff") {
      // If DJ stutter truncated the sung phrase (e.g. "Đêm phương Nam nằm nghe dòng sông [sông sông...]"),
      // drop unsung trailing official words ("nước chảy") instead of hallucinating them!
      if (hadStutter && opIdx > lastMatchedOpIdx) {
        changedCount++;
        continue;
      }
      // If official line is much longer than what was actually sung (e.g. different verse/chorus),
      // drop unsung official words when ASR cleanly heard a shorter sung phrase.
      if (K >= 2 && K < M && opIdx > lastMatchedOpIdx && M - K >= 2) {
        changedCount++;
        continue;
      }
      // Keep short missing interior official words ONLY if flanked by ACTUALLY MATCHED anchors
      const prevWasMatch = opIdx > 0 && opMatchedSub[opIdx - 1];
      const nextWasMatch = opIdx + 1 < ops.length && opMatchedSub[opIdx + 1];
      if (prevWasMatch && nextWasMatch) {
        fused.push(offWords[op.oi]);
        fusedTimings.push(null);
      } else {
        changedCount++;
      }
    }
  }
  if (fused.length === 0) return null;
  fused[0] = capitalizeFirstChar(fused[0]);
  return {
    words: fused,
    timings: fusedTimings,
    text: fused.join(" "),
    changedCount,
    matchedCount
  };
}
function fuseAlignedLinesWithAsrEvidence(lines, asrWords, options = {}) {
  if (!Array.isArray(lines) || lines.length === 0 || !Array.isArray(asrWords) || asrWords.length === 0) {
    return { lines: lines || [], altCount: 0, directAppliedCount: 0, gapRecoveredCount: 0 };
  }
  const allowCustomFuse = Boolean(options.smartFuseCustomLyrics);
  const isCloudAsr = Boolean(options.isCloudAsr);
  if (options.isCustomLyrics && (!allowCustomFuse || !isCloudAsr)) {
    // Offline Whisper is too noisy on heavy remixes to overwrite custom-pasted Vietnamese spelling
    // or inject raw gap lines — only Cloud ASR (ElevenLabs Scribe / Gemini Audio full) may fuse custom lyrics.
    return { lines, altCount: 0, directAppliedCount: 0, gapRecoveredCount: 0 };
  }
  const applyDirectlyWithoutCtc = Boolean(options.applyDirectlyWithoutCtc);
  const vocalActivity = options.vocalActivity || null;
  const defaultRole = lines[0]?.role || asrWords[0]?.role || "Nam";
  let altCount = 0;
  let directAppliedCount = 0;
  let gapRecoveredCount = 0;

  // Assign each ASR word exclusively to at most ONE aligned line so boundary words
  // (e.g. "anh" opening the next line) can NEVER bleed into and duplicate at the end of the previous line!
  const sortedLineOrder = lines
    .map((l, origIdx) => {
      const toks = tokenizeLyricWords(l?.text || "");
      return {
        origIdx,
        startTime: Number(l?.startTime) || 0,
        endTime: Number(l?.endTime) || 0,
        firstNorm: normalizeVi(toks[0] || ""),
        lastNorm: normalizeVi(toks[toks.length - 1] || "")
      };
    })
    .sort((a, b) => a.startTime - b.startTime || a.origIdx - b.origIdx);

  const neighborCtxByOrigIdx = new Map();
  for (let si = 0; si < sortedLineOrder.length; si++) {
    const curMeta = sortedLineOrder[si];
    const prevMeta = si > 0 ? sortedLineOrder[si - 1] : null;
    const nextMeta = si + 1 < sortedLineOrder.length ? sortedLineOrder[si + 1] : null;
    neighborCtxByOrigIdx.set(curMeta.origIdx, {
      prevLastNorm: prevMeta?.lastNorm || "",
      prevEndTime: prevMeta ? prevMeta.endTime : -Infinity,
      nextFirstNorm: nextMeta?.firstNorm || "",
      nextStartTime: nextMeta ? nextMeta.startTime : Infinity
    });
  }

  const assignedAsrByOrigIdx = new Map();
  for (const w of asrWords) {
    const mid = 0.5 * (w.startTime + w.endTime);
    const wNorm = normalizeVi(cleanAcousticToken(w.text) || w.text);
    const cands = [];
    for (let si = 0; si < sortedLineOrder.length; si++) {
      const m = sortedLineOrder[si];
      if (mid >= m.startTime - 0.14 && mid <= m.endTime + 0.14) {
        cands.push(si);
      }
    }
    if (cands.length === 0) continue;
    let chosenSi = cands[0];
    if (cands.length > 1) {
      let bestScore = -Infinity;
      for (const si of cands) {
        const m = sortedLineOrder[si];
        const insideDist = mid < m.startTime ? m.startTime - mid : mid > m.endTime ? mid - m.endTime : 0;
        let score = -insideDist * 10;
        // Prefer the line whose edge word matches this boundary word (and penalize stealing neighbor's opening/closing word)
        if (wNorm) {
          const isNearStart = Math.abs(mid - m.startTime) <= 0.35;
          const isNearEnd = Math.abs(mid - m.endTime) <= 0.35;
          if (isNearStart && m.firstNorm === wNorm) score += 2.5;
          if (isNearEnd && m.lastNorm === wNorm) score += 2.5;
        }
        if (score > bestScore) {
          bestScore = score;
          chosenSi = si;
        }
      }
    }
    const targetOrigIdx = sortedLineOrder[chosenSi].origIdx;
    let bucket = assignedAsrByOrigIdx.get(targetOrigIdx);
    if (!bucket) {
      bucket = [];
      assignedAsrByOrigIdx.set(targetOrigIdx, bucket);
    }
    bucket.push(w);
  }

  const outLines = lines.map((rawLine, origIdx) => {
    const ln = {
      ...rawLine,
      syllables: Array.isArray(rawLine.syllables) ? rawLine.syllables.map((s) => ({ ...s })) : []
    };
    if (ln._isWhisperFallback || ln._fromCloudAsr || ln._fromCloudAsrGap) {
      return ln;
    }
    const rawSpan = assignedAsrByOrigIdx.get(origIdx) || [];
    const cleanRaw = rawSpan.filter((w) => {
      const c = cleanAcousticToken(w.text);
      return Boolean(c && !isGarbledWhisperToken(c));
    });
    if (cleanRaw.length < 2) return ln;

    // Diarized speaker role from Cloud ASR (e.g. Nam / Nữ duet separation)
    const roleCounts = /* @__PURE__ */ new Map();
    for (const w of cleanRaw) {
      if (w.role === "Nam" || w.role === "N\u1EEF" || w.role === "Song ca") {
        roleCounts.set(w.role, (roleCounts.get(w.role) || 0) + 1);
      }
    }
    let majorityRole = "";
    let bestRoleCnt = 0;
    for (const [r, cnt] of roleCounts.entries()) {
      if (cnt > bestRoleCnt) {
        bestRoleCnt = cnt;
        majorityRole = r;
      }
    }
    const hasConfidentRole = Boolean(isCloudAsr && majorityRole && bestRoleCnt / cleanRaw.length >= 0.65);

    const { words: dedupSpan, hadStutter } = stripDjStutterFromAcousticSpan(cleanRaw);
    if (dedupSpan.length < 2) return ln;
    if (isWhisperHyphenOrVocalizationGibberish(dedupSpan)) return ln;
    const spanText = dedupSpan.map((w) => w.text).join(" ");
    if (WHISPER_HALLUCINATION_RE.test(spanText)) return ln;

    const confVals = dedupSpan.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
    const avgAsrConf = confVals.length > 0 ? confVals.reduce((a, b) => a + b, 0) / confVals.length : isCloudAsr ? 0.8 : 0.62;
    const offWords = tokenizeLyricWords(ln.text);
    if (offWords.length === 0) return ln;

    const bCtx = neighborCtxByOrigIdx.get(origIdx) || null;
    const fused = fuseWordSequenceWithAsr(offWords, dedupSpan, hadStutter, bCtx);
    if (!fused || fused.words.length < 2 || fused.words.length > Math.max(10, offWords.length + 4)) {
      if (hasConfidentRole) ln.role = majorityRole;
      return ln;
    }

    const offExactStr = offWords.map((w) => exactLowerToken(w)).filter(Boolean).join(" ");
    const fusedExactStr = fused.words.map((w) => exactLowerToken(w)).filter(Boolean).join(" ");
    if (fused.changedCount === 0 || offExactStr === fusedExactStr) {
      if (hasConfidentRole) ln.role = majorityRole;
      return ln;
    }

    // Anti-Frankenstein Gate:
    // Only blend official + ASR words when they clearly come from the SAME lyric line
    // (>= 50% matched anchors and <= 45% changed words). When agreement is low (e.g. a Mashup
    // forced an official line onto an un-pasted extra song!), NEVER splice half of Song A with
    // half of Song B — instead compete the PURE, coherent Cloud ASR line in the CTC Acoustic Duel!
    const matchRatio = fused.matchedCount / Math.max(1, Math.min(offWords.length, dedupSpan.length));
    const offMatchRatio = fused.matchedCount / Math.max(1, offWords.length);
    const isCoherentSurgicalFuse =
      matchRatio >= 0.5 &&
      offMatchRatio >= 0.45 &&
      fused.changedCount <= Math.max(2, Math.floor(offWords.length * 0.45));

    let chosenWords = fused.words;
    let chosenTimings = fused.timings;
    let chosenText = fused.text;
    let isPureAsrReplace = false;

    if (!isCoherentSurgicalFuse) {
      if (!isCloudAsr || avgAsrConf < 0.68) {
        if (hasConfidentRole) ln.role = majorityRole;
        return ln;
      }
      const pureWords = [];
      const pureTimings = [];
      for (let wi = 0; wi < dedupSpan.length; wi++) {
        const wObj = dedupSpan[wi];
        const wClean = cleanAcousticToken(wObj.text);
        if (!wClean || VOCALIZATION_FILLER_EXACT.has(exactLowerToken(wClean))) continue;
        const wNorm = normalizeVi(wClean);
        if (wi === 0 && bCtx?.prevLastNorm && wNorm === bCtx.prevLastNorm && wObj.startTime - bCtx.prevEndTime < 0.4) continue;
        if (wi === dedupSpan.length - 1 && bCtx?.nextFirstNorm && wNorm === bCtx.nextFirstNorm && bCtx.nextStartTime - wObj.endTime < 0.4) continue;
        if (pureWords.length > 0 && wNorm === normalizeVi(pureWords[pureWords.length - 1]) && CONSECUTIVE_PRONOUN_STUTTERS.has(wNorm)) continue;
        const disp = pureWords.length === 0
          ? capitalizeFirstChar(wClean)
          : normalizeMidSentenceCase(wClean, pureWords[pureWords.length - 1]);
        pureWords.push(disp);
        pureTimings.push(wObj);
      }
      if (pureWords.length < 2 || pureWords.length > Math.max(10, offWords.length + 4)) {
        if (hasConfidentRole) ln.role = majorityRole;
        return ln;
      }
      chosenWords = pureWords;
      chosenTimings = pureTimings;
      chosenText = pureWords.join(" ");
      isPureAsrReplace = true;
    }

    if (applyDirectlyWithoutCtc && isCloudAsr && (avgAsrConf >= 0.78 || hadStutter) && (!isPureAsrReplace || avgAsrConf >= 0.84)) {
      const spanStart = dedupSpan[0].startTime;
      const spanEnd = Math.max(spanStart + 0.25, dedupSpan[dedupSpan.length - 1].endTime);
      const step = (spanEnd - spanStart) / chosenWords.length;
      const newSylls = chosenWords.map((txt, idx) => {
        const tObj = chosenTimings[idx];
        const st = tObj ? tObj.startTime : spanStart + idx * step;
        const et = tObj ? Math.max(st + 0.05, tObj.endTime) : Math.max(st + 0.05, spanStart + (idx + 1) * step);
        return {
          text: txt,
          startTime: Number(st.toFixed(3)),
          endTime: Number(et.toFixed(3)),
          durationCs: Math.max(5, Math.round((et - st) * 100))
        };
      });
      ln.text = chosenText;
      ln.syllables = newSylls;
      ln.startTime = newSylls[0].startTime;
      ln.endTime = newSylls[newSylls.length - 1].endTime;
      if (hasConfidentRole) ln.role = majorityRole;
      ln._asrFusedApplied = true;
      directAppliedCount++;
      return ln;
    }

    // Attach clean alternative for Wav2Vec2-VN Acoustic Duel inside ctc_forced_align.py!
    ln._asrAltText = chosenText;
    ln._asrAltConfidence = Number(avgAsrConf.toFixed(3));
    ln._asrIsCloud = isCloudAsr;
    ln._asrIsCustom = Boolean(options.isCustomLyrics);
    if (isPureAsrReplace) {
      ln._asrAltIsPureReplace = true;
    }
    if (hasConfidentRole) {
      ln._asrAltRole = majorityRole;
      ln.role = majorityRole;
    }
    altCount++;
    return ln;
  });

  // Part 2: Recover clean sung verses clearly heard by Cloud ASR (ElevenLabs Scribe / Gemini Audio)
  // that sat in uncovered vocal gaps because pasted/web lyrics missed them! Never run on noisy offline Whisper.
  if (isCloudAsr && outLines.length > 0) {
    const minGapWords = isCloudAsr ? 3 : 4;
    const minGapDur = isCloudAsr ? 0.75 : 0.9;
    const minGapConf = isCloudAsr ? 0.6 : 0.68;
    const minGapActive = isCloudAsr ? 0.4 : 0.48;
    const sortedRef = [...outLines].sort((a, b) => a.startTime - b.startTime);
    const rangeStart = Math.max(0, sortedRef[0].startTime - 15);
    const rangeEnd = sortedRef[sortedRef.length - 1].endTime + 18;
    const isCoveredByLine = (w) => {
      const mid = 0.5 * (w.startTime + w.endTime);
      return sortedRef.some((ln) => mid >= ln.startTime - 0.14 && mid <= ln.endTime + 0.14);
    };
    const uncoveredRuns = [];
    let cur = [];
    const flushRun = () => {
      if (cur.length >= minGapWords) uncoveredRuns.push(cur);
      cur = [];
    };
    for (const w of asrWords) {
      if (isCoveredByLine(w)) {
        flushRun();
        continue;
      }
      if (cur.length > 0 && w.startTime - cur[cur.length - 1].endTime >= 1.15) {
        flushRun();
      }
      cur.push(w);
    }
    flushRun();

    for (const run of uncoveredRuns) {
      const { words: cleanRun } = stripDjStutterFromAcousticSpan(run);
      if (cleanRun.length < minGapWords) continue;
      const runStartT = cleanRun[0].startTime;
      const runEndT = cleanRun[cleanRun.length - 1].endTime;
      const isFarOutsideSong = runEndT < rangeStart || runStartT > rangeEnd;
      // Short spoken intros/outros far outside the aligned song are still skipped,
      // while genuine long sung passages (>=10 words & >=3.0s) before/after pass1 are recovered.
      if (isFarOutsideSong && (cleanRun.length < 10 || runEndT - runStartT < 3.0)) {
        continue;
      }
      const subLines = splitAcousticRunIntoSubLines(cleanRun, 0.85, 7);
      const effMinConf = isFarOutsideSong ? Math.max(minGapConf, 0.65) : minGapConf;
      const effMinActive = isFarOutsideSong ? Math.max(minGapActive, 0.45) : minGapActive;
      for (const sub of subLines) {
        if (sub.length < minGapWords) continue;
        if (looksLikePureDjStutter(sub) || isWhisperHyphenOrVocalizationGibberish(sub)) continue;
        const txt = sub.map((w) => w.text).join(" ");
        if (WHISPER_HALLUCINATION_RE.test(txt)) continue;
        const st = sub[0].startTime;
        const et = sub[sub.length - 1].endTime;
        if (et - st < minGapDur) continue;
        const confs = sub.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
        const avgC = confs.length > 0 ? confs.reduce((a, b) => a + b, 0) / confs.length : isCloudAsr ? 0.78 : 0.7;
        if (avgC < effMinConf) continue;
        if (vocalActivity && vocalActivity.getActiveRatio(st, et) < effMinActive) continue;
        const overlapsAny = outLines.some((ln) => Math.min(ln.endTime, et) - Math.max(ln.startTime, st) > 0.15);
        if (overlapsAny) continue;
        const built = buildAcousticSyllableLine(sub, defaultRole, outLines.length + 1);
        built._fromCloudAsrGap = true;
        outLines.push(built);
        gapRecoveredCount++;
      }
    }
  }

  outLines.sort((a, b) => a.startTime - b.startTime);
  outLines.forEach((l, idx) => {
    l.lineIndex = idx + 1;
  });
  return { lines: outLines, altCount, directAppliedCount, gapRecoveredCount };
}
function findUncoveredVocalHoles(vocalActivity, alignedLines, opts = {}) {
  if (!vocalActivity || vocalActivity.activeFlags.length === 0) return [];
  const minHoleSec = opts.minHoleSec ?? 1.25;
  const minActiveSec = opts.minActiveSec ?? 0.95;
  const minActiveRatio = opts.minActiveRatio ?? 0.55;
  const mergeGapSec = opts.mergeGapSec ?? 0.55;
  const { activeFlags, frameSec, durationSec } = vocalActivity;
  const covered = new Uint8Array(activeFlags.length);
  for (const line of alignedLines) {
    const lo = Math.max(0, Math.floor((line.startTime - 0.12) / frameSec));
    const hi = Math.min(activeFlags.length - 1, Math.ceil((line.endTime + 0.12) / frameSec));
    for (let i = lo; i <= hi; i++) covered[i] = 1;
  }
  const rawRuns = [];
  let s = -1;
  for (let i = 0; i < activeFlags.length; i++) {
    const uncoveredActive = activeFlags[i] === 1 && covered[i] === 0;
    if (uncoveredActive && s < 0) {
      s = i;
    } else if (!uncoveredActive && s >= 0) {
      rawRuns.push({ start: s * frameSec, end: i * frameSec });
      s = -1;
    }
  }
  if (s >= 0) {
    rawRuns.push({ start: s * frameSec, end: Math.min(durationSec, activeFlags.length * frameSec) });
  }
  if (rawRuns.length === 0) return [];
  const merged = [];
  for (const r of rawRuns) {
    const prev = merged[merged.length - 1];
    if (prev && r.start - prev.end <= mergeGapSec) {
      const hasLineBetween = alignedLines.some((l) => l.startTime >= prev.end - 0.05 && l.endTime <= r.start + 0.05);
      if (!hasLineBetween) {
        prev.end = r.end;
        continue;
      }
    }
    merged.push({ ...r });
  }
  const matchedStart = alignedLines.length > 0 ? Math.min(...alignedLines.map((l) => l.startTime)) : 0;
  const matchedEnd = alignedLines.length > 0 ? Math.max(...alignedLines.map((l) => l.endTime)) : durationSec;
  const holes = [];
  for (const seg of merged) {
    const dur = seg.end - seg.start;
    if (dur < minHoleSec) continue;
    const activeSec = vocalActivity.getActiveSeconds(seg.start, seg.end);
    const activeRatio = vocalActivity.getActiveRatio(seg.start, seg.end);
    if (activeSec < minActiveSec || activeRatio < minActiveRatio) continue;
    if (alignedLines.length > 0 && dur < 1.8 && (seg.end < matchedStart - 8 || seg.start > matchedEnd + 8)) {
      continue;
    }
    holes.push({
      start: Number(seg.start.toFixed(3)),
      end: Number(seg.end.toFixed(3)),
      duration: Number(dur.toFixed(3)),
      activeSec: Number(activeSec.toFixed(3)),
      activeRatio: Number(activeRatio.toFixed(3))
    });
  }
  return holes;
}
function lineTextMatchRatio(a, b) {
  const ta = tokenizeLyricWords(a).map((w) => normalizeVi(w)).filter(Boolean);
  const tb = tokenizeLyricWords(b).map((w) => normalizeVi(w)).filter(Boolean);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  let hits = 0;
  for (const w of ta) if (setB.has(w)) hits++;
  return hits / Math.max(ta.length, tb.length);
}
function buildHoleRecoverySpecs(holes, alignedLines, candidatePool, defaultRole = "Nam") {
  if (holes.length === 0 || candidatePool.length === 0) return [];
  const catalog = prepareUniqueSongCatalog(candidatePool);
  if (catalog.length === 0) return [];
  const sortedAligned = [...alignedLines].sort((a, b) => a.startTime - b.startTime);
  const poolHotwords = buildWhisperHotwordsFromCandidates(candidatePool, 260);
  const specs = [];
  for (const hole of holes) {
    let prevLine = null;
    let nextLine = null;
    for (const al of sortedAligned) {
      if (al.endTime <= hole.start + 0.28) prevLine = al;
      else if (!nextLine && al.startTime >= hole.end - 0.28) nextLine = al;
    }
    const candidates = [];
    const seenCandKeys = /* @__PURE__ */ new Set();
    const usedLineNorms = /* @__PURE__ */ new Set();
    const addCand = (lines, source, trackName) => {
      const clean = lines.map((l) => l.trim()).filter(Boolean);
      if (clean.length === 0) return;
      // Never inject tiny < 4-word single-line fragments (e.g. "Làm hai phần") into instrumental gaps
      if (clean.length === 1 && tokenizeLyricWords(clean[0]).length < 4) return;
      const key = clean.map((l) => normalizeVi(l)).join(" || ");
      if (!key || seenCandKeys.has(key)) return;
      seenCandKeys.add(key);
      for (const cl of clean) usedLineNorms.add(normalizeVi(cl));
      candidates.push({ lines: clean, source, trackName });
    };
    // If prevLine and nextLine are already consecutive official lines in the same song (zero missing lines between them,
    // including when splitLongLyricLines split the previous/next line into prefix/suffix chunks),
    // skip hole recovery completely so guitar/bass solos or crowd shouts never get hallucinated lyrics!
    const lineMatchesEdge = (alignedText, officialText, side) => {
      if (lineTextMatchRatio(alignedText, officialText) >= 0.72) return true;
      const aNorm = normalizeVi(alignedText);
      const oNorm = normalizeVi(officialText);
      if (!aNorm || !oNorm || aNorm.split(" ").length < 3) return false;
      return side === "end" ? oNorm.endsWith(aNorm) : oNorm.startsWith(aNorm);
    };
    const isConsecutiveOfficialBoundary = Boolean(
      prevLine && nextLine && catalog.some((song) => {
        const ols = song.officialLines;
        for (let idx = 0; idx + 1 < ols.length; idx++) {
          if (
            lineMatchesEdge(prevLine.text, ols[idx].text, "end") &&
            lineMatchesEdge(nextLine.text, ols[idx + 1].text, "start")
          ) {
            return true;
          }
        }
        return false;
      })
    );
    if (isConsecutiveOfficialBoundary) {
      continue;
    }
    const neighborSongKeys = /* @__PURE__ */ new Set();
    if (nextLine) {
      for (const song of catalog) {
        const ols = song.officialLines;
        for (let idx = 0; idx < ols.length; idx++) {
          if (lineTextMatchRatio(nextLine.text, ols[idx].text) >= 0.72) {
            neighborSongKeys.add(song.key);
            if (idx >= 1) {
              addCand([ols[idx - 1].text], "before_next", song.trackName);
            }
            if (idx >= 2 && hole.duration >= 3.4) {
              addCand([ols[idx - 2].text, ols[idx - 1].text], "before_next", song.trackName);
              addCand([ols[idx - 2].text], "before_next", song.trackName);
            }
            if (idx >= 3 && hole.duration >= 5.2) {
              addCand([ols[idx - 3].text, ols[idx - 2].text, ols[idx - 1].text], "before_next", song.trackName);
            }
          }
        }
      }
    }
    if (prevLine) {
      for (const song of catalog) {
        const ols = song.officialLines;
        for (let idx = 0; idx < ols.length; idx++) {
          if (lineTextMatchRatio(prevLine.text, ols[idx].text) >= 0.72) {
            neighborSongKeys.add(song.key);
            if (idx + 1 < ols.length) {
              addCand([ols[idx + 1].text], "after_prev", song.trackName);
            }
            if (idx + 2 < ols.length && hole.duration >= 3.4) {
              addCand([ols[idx + 1].text, ols[idx + 2].text], "after_prev", song.trackName);
              addCand([ols[idx + 2].text], "after_prev", song.trackName);
            }
            if (idx + 3 < ols.length && hole.duration >= 5.2) {
              addCand([ols[idx + 1].text, ols[idx + 2].text, ols[idx + 3].text], "after_prev", song.trackName);
            }
            if (idx + 4 < ols.length && hole.duration >= 6.8) {
              addCand(
                [ols[idx + 1].text, ols[idx + 2].text, ols[idx + 3].text, ols[idx + 4].text],
                "after_prev",
                song.trackName
              );
            }
          }
        }
      }
    }
    const controls = [];
    const seenCtrl = /* @__PURE__ */ new Set();
    const tryAddControl = (txt) => {
      const n = normalizeVi(txt);
      const wc = tokenizeLyricWords(txt).length;
      if (!n || wc < 5 || wc > 12 || usedLineNorms.has(n) || seenCtrl.has(n)) return;
      seenCtrl.add(n);
      controls.push(txt);
    };
    for (const song of catalog) {
      if (neighborSongKeys.size > 0 && neighborSongKeys.has(song.key) && catalog.length > 1) continue;
      for (const ol of song.officialLines) {
        tryAddControl(ol.text);
        if (controls.length >= 3) break;
      }
      if (controls.length >= 3) break;
    }
    if (controls.length < 2) {
      for (const song of catalog) {
        for (let idx = song.officialLines.length - 1; idx >= 0; idx--) {
          tryAddControl(song.officialLines[idx].text);
          if (controls.length >= 3) break;
        }
        if (controls.length >= 3) break;
      }
    }
    const boundaryText = candidates.flatMap((c) => c.lines).join(" ");
    const holeHotwords = buildWhisperHotwordsFromText(`${boundaryText}
${poolHotwords}`, 300);
    specs.push({
      start: hole.start,
      end: hole.end,
      role: nextLine?.role || prevLine?.role || defaultRole,
      hotwords: holeHotwords,
      candidates: candidates.slice(0, 10),
      controls
    });
  }
  return specs;
}
function mergeHoleWordsIntoWhisperLines(baseWhisperLines, holeResults, defaultRole = "Nam") {
  const validHoles = holeResults.filter((h) => {
    if (!Array.isArray(h.words) || h.words.length < 2) return false;
    const asAcoustic = h.words.map((w, idx) => ({
      text: String(w.text || ""),
      startTime: Number(w.startTime),
      endTime: Number(w.endTime),
      role: defaultRole,
      globalIdx: idx
    }));
    return !isWhisperHyphenOrVocalizationGibberish(asAcoustic);
  });
  if (validHoles.length === 0) return baseWhisperLines;
  const baseWords = flattenWhisperToAcousticWords(baseWhisperLines, defaultRole);
  const kept = baseWords.filter((w) => {
    const mid = (w.startTime + w.endTime) * 0.5;
    return !validHoles.some((h) => mid >= h.start - 0.12 && mid <= h.end + 0.12);
  });
  const merged = kept.map((w) => ({
    text: w.text,
    startTime: w.startTime,
    endTime: w.endTime,
    role: w.role
  }));
  for (const h of validHoles) {
    for (const w of h.words) {
      const txt = String(w.text || "").trim();
      if (!txt) continue;
      merged.push({
        text: txt,
        startTime: Number(w.startTime),
        endTime: Number(Math.max(w.startTime + 0.06, w.endTime)),
        role: defaultRole
      });
    }
  }
  merged.sort((a, b) => a.startTime - b.startTime);
  const deduped = [];
  for (const w of merged) {
    const prev = deduped[deduped.length - 1];
    if (prev) {
      if (w.startTime < prev.startTime + 0.04) continue;
      if (prev.endTime > w.startTime) prev.endTime = w.startTime;
    }
    deduped.push(w);
  }
  const outLines = [];
  let cur = [];
  const flush = () => {
    if (cur.length === 0) return;
    const sylls = cur.map((w) => ({
      text: w.text,
      startTime: Number(w.startTime.toFixed(3)),
      endTime: Number(Math.max(w.startTime + 0.06, w.endTime).toFixed(3)),
      durationCs: Math.max(6, Math.round((Math.max(w.startTime + 0.06, w.endTime) - w.startTime) * 100))
    }));
    outLines.push({
      lineIndex: outLines.length + 1,
      role: cur[0].role || defaultRole,
      text: sylls.map((s) => s.text).join(" "),
      startTime: sylls[0].startTime,
      endTime: sylls[sylls.length - 1].endTime,
      syllables: sylls
    });
    cur = [];
  };
  for (const w of deduped) {
    if (cur.length > 0 && (w.startTime - cur[cur.length - 1].endTime >= 0.85 || cur.length >= 10 || w.endTime - cur[0].startTime >= 4.8)) {
      flush();
    }
    cur.push(w);
  }
  flush();
  return outLines;
}

export {
  buildHoleRecoverySpecs,
  findUncoveredVocalHoles,
  fuseAlignedLinesWithAsrEvidence,
  fuseWordSequenceWithAsr,
  lineTextMatchRatio,
  mergeHoleWordsIntoWhisperLines,
  stripDjStutterFromAcousticSpan
};
