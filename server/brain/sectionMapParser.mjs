import { stripChordNotationFromText } from "../../shared/chordCleaner.mjs";
import { isWhisperHyphenOrVocalizationGibberish } from "../../shared/textGuards.mjs";
import { computeSemanticSplitRanges } from "../../shared/vietnameseLyricSplitter.mjs";
import { capitalizeFirstChar, hasCjkText, tokenizeLyricWords } from "../local/subtitles.mjs";
import { ONSET_CONFUSABLES, WHISPER_HALLUCINATION_RE, decomposeViSyllable, isViPhoneticCodaConfusion, normalizeEnglishSingingToken, normalizeVi, normalizedLevenshteinSim, parseLrcLines, splitPlainOfficialLines } from "./alignerCommon.mjs";
import { fetchLoiNhacSong, fetchSingleSongCandidatePool } from "./loiNhacSong.mjs";
import { fetchLRCLIB, fetchLyricsVn, sanitizeOnlineLyricLine } from "./lyricsAligner.mjs";
import { LrclibCache } from "./lyricsCache.mjs";
import { buildWhisperHotwordsFromCandidates, buildWhisperHotwordsFromText, fetchMultiSongCandidatePool, parseCustomMultiSongText, parseMashupTitles } from "./mashup/textNorm.mjs";

function parseLyricsToSectionStanzas(rawText, maxLinesPerStanza = 6) {
  const cleaned = (rawText || "").replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  const songChunks = cleaned.split(/\n\s*(?:---+|\={3,}|\*{3,})\s*\n/g).map((s) => s.trim()).filter(Boolean);
  const stanzas = [];
  for (let sIdx = 0; sIdx < songChunks.length; sIdx++) {
    const songNum = sIdx + 1;
    let songBody = songChunks[sIdx];
    let songLabel = songChunks.length > 1 ? `B\xE0i ${songNum}` : "L\u1EDDi b\xE0i h\xE1t";
    const firstNl = songBody.indexOf("\n");
    const firstLine = (firstNl >= 0 ? songBody.slice(0, firstNl) : songBody).trim();
    const headerMatch = firstLine.match(/^(?:#+\s*|\[(?:bài|song|track)\s*\d*[:.\-\s]*)(.+?)\]?$/i);
    if (headerMatch && headerMatch[1].trim().length >= 2 && firstNl >= 0) {
      songLabel = headerMatch[1].trim().slice(0, 36);
      songBody = songBody.slice(firstNl + 1).trim();
    }
    const rawBlocks = songBody.split(/\n\s*\n+/).map((blk) => {
      const chordClean = stripChordNotationFromText(blk) || blk;
      return chordClean.split("\n").map((l) => l.replace(/^\[[^\]]+\]\s*/, "").trim()).filter(
        (l) => l && !/^[-=*]{3,}$/.test(l) && !/^(?:verse|chorus|điệp khúc|pre-chorus|bridge|outro|intro|rap)\s*\d*:?$/i.test(l)
      );
    }).filter((lines) => lines.length > 0);
    let localStanzaNum = 0;
    for (const blk of rawBlocks) {
      if (blk.length > maxLinesPerStanza + 2) {
        for (let i = 0; i < blk.length; i += maxLinesPerStanza) {
          const slice = blk.slice(i, i + maxLinesPerStanza);
          if (slice.length === 0) continue;
          localStanzaNum++;
          const preview = slice[0].split(/\s+/).slice(0, 5).join(" ");
          stanzas.push({
            stanzaIndex: stanzas.length,
            songIndex: songNum,
            songLabel,
            label: `${songLabel} \xB7 Kh\u1ED5 ${localStanzaNum} (${preview}\u2026)`,
            lines: slice
          });
        }
      } else {
        localStanzaNum++;
        const preview = blk[0].split(/\s+/).slice(0, 5).join(" ");
        stanzas.push({
          stanzaIndex: stanzas.length,
          songIndex: songNum,
          songLabel,
          label: `${songLabel} \xB7 Kh\u1ED5 ${localStanzaNum} (${preview}\u2026)`,
          lines: blk
        });
      }
    }
  }
  return stanzas;
}
function buildPhraseSpotterCandidates(pool) {
  const out = [];
  const seenPerSong = /* @__PURE__ */ new Map();
  for (let sIdx = 0; sIdx < pool.length; sIdx++) {
    const cand = pool[sIdx];
    const songId = sIdx + 1;
    const rawText = (cand.plainLyrics || "").trim() || (cand.syncedLyrics || "").trim();
    if (!rawText) continue;
    const rawParsed = parseLrcLines(rawText);
    const parsed = cand.source === "custom" ? rawParsed.map((item) => ({ ...item, text: item.text.replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0) : rawParsed.map((item) => ({ ...item, text: sanitizeOnlineLyricLine(item.text).replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0);
    let lineIdx = 0;
    const pushCand = (txt, ordIdx) => {
      const clean = (txt || "").trim();
      const ws = clean.split(/\s+/).filter(Boolean);
      if (ws.length < 2) return;
      const dedupKey = `${songId}|${normalizeVi(clean)}`;
      const existing = seenPerSong.get(dedupKey);
      if (existing) {
        if (!existing.allLineIndices.includes(ordIdx)) {
          existing.allLineIndices.push(ordIdx);
        }
        return;
      }
      const entry = { songId, lineIdx: ordIdx, allLineIndices: [ordIdx], text: clean };
      seenPerSong.set(dedupKey, entry);
      out.push(entry);
    };
    for (const item of parsed) {
      const txt = (item.text || "").trim();
      const words = txt.split(/\s+/).filter(Boolean);
      if (words.length < 2) continue;
      const formatSubClause = (rawSub) => {
        const t = String(rawSub || "").replace(/^[,;.\-–—\s]+|[,;\-–—\s]+$/g, "").trim();
        return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
      };
      // Align spotter primary lines 1-to-1 with prepareUniqueSongCatalog's splitPlainOfficialLines(9, 11)
      // so 12-16 word double-clause pasted lines become separate first-class lines (NOT penalized as isSubClause!)
      // and never split across clause boundaries (e.g. dangling subject "ta"!).
      const primaryChunks = splitPlainOfficialLines([item], 9, 11)
        .map((ch) => formatSubClause(ch.text))
        .filter(Boolean);
      const chunkPool = primaryChunks.length >= 2 ? primaryChunks : [txt];
      for (const chTxt of chunkPool) {
        const chWords = chTxt.split(/\s+/).filter(Boolean);
        if (chWords.length < 2) continue;
        const chIdx = lineIdx++;
        pushCand(chTxt, chIdx);
        if (chWords.length > 7) {
          const ranges = computeSemanticSplitRanges(
            chWords.map((w) => ({ text: w })),
            7
          );
          if (ranges.length >= 2) {
            for (const [a, b] of ranges) {
              const sub = formatSubClause(chWords.slice(a, b).join(" "));
              if (b - a >= 4 && sub) pushCand(sub, chIdx);
            }
          }
        }
        if (chWords.length >= 6 && /[,;…]|\.{2,}|\s[—–-]\s/.test(chTxt)) {
          const clauses = chTxt.split(/(?:[,;…]|\.{2,}|\s+[—–-]\s+)/).map((c) => formatSubClause(c)).filter(Boolean);
          if (clauses.length >= 2) {
            for (const cl of clauses) {
              const cw = cl.split(/\s+/).filter(Boolean);
              if (cw.length >= 4 && cw.length < chWords.length) {
                pushCand(cl, chIdx);
              }
            }
          }
        }
      }
    }
  }
  return out;
}
function mergeRecoveredLinesIntoTimeline(existingLines, recoveredLines) {
  if (!recoveredLines || recoveredLines.length === 0) {
    return { lines: existingLines, addedCount: 0 };
  }
  const base = existingLines.map((l) => ({ ...l }));
  const officialNormsInBase = /* @__PURE__ */ new Set(
    base.filter((ex) => !ex._isWhisperFallback && ex.text).map((ex) => normalizeVi(ex.text)).filter(Boolean)
  );
  const accepted = [];
  for (const rec of recoveredLines) {
    if (!rec || !rec.text || !rec.text.trim()) continue;
    const rSt = Number(rec.startTime);
    const rEt = Number(rec.endTime);
    if (!Number.isFinite(rSt) || !Number.isFinite(rEt) || rEt <= rSt + 0.12) continue;
    const recNorm = normalizeVi(rec.text);
    const recWc = recNorm ? recNorm.split(" ").filter(Boolean).length : 0;
    const recDur = rEt - rSt;
    // Reject weak short fragment false positives (e.g. 3-word tail fragments hallucinated onto guitar/bass solos)
    if (recWc <= 4) {
      const llr = typeof rec.acousticLlr === "number" ? rec.acousticLlr : null;
      const psim = typeof rec.phoneticSim === "number" ? rec.phoneticSim : null;
      const conf = typeof rec.lineConfidence === "number" ? rec.lineConfidence : null;
      if ((llr !== null && llr < -0.58) || (psim !== null && psim < 0.42) || (conf !== null && conf < 0.68)) {
        continue;
      }
      // If this short fragment already exists as an aligned official line AND sits isolated inside a long gap (>= 4s from neighbors), skip it
      if (recNorm && officialNormsInBase.has(recNorm)) {
        let nearestGap = Infinity;
        for (const ex of base) {
          if (ex._isWhisperFallback) continue;
          const gap = Math.max(rSt - ex.endTime, ex.startTime - rEt);
          if (gap < nearestGap) nearestGap = gap;
        }
        if (nearestGap >= 4.0) continue;
      }
    }
    const recLlr = typeof rec.acousticLlr === "number" ? rec.acousticLlr : -9;
    const recPsim = typeof rec.phoneticSim === "number" ? rec.phoneticSim : 0;
    const highConfFullRec = recWc >= 5 && (
      (recLlr >= -0.65 && recPsim >= 0.25) ||
      (recLlr >= -0.85 && recPsim >= 0.42)
    );
    const maxEdgeOv = 0.95;
    const trimQueue = [];
    const conflictsOfficial = base.some((ex) => {
      if (ex._isWhisperFallback) return false;
      const ov = Math.min(rEt, ex.endTime) - Math.max(rSt, ex.startTime);
      if (ov > 0) {
        const exDur = Math.max(0.25, ex.endTime - ex.startTime);
        const minDur = Math.max(0.25, Math.min(recDur, exDur));
        const isMildEdgeTrim =
          highConfFullRec &&
          ov <= maxEdgeOv &&
          ov / recDur < 0.52 &&
          ov / exDur < 0.38 &&
          exDur - ov >= 0.60 &&
          ((ex.startTime < rSt && ex.endTime <= rSt + maxEdgeOv) || (ex.endTime > rEt && ex.startTime >= rEt - maxEdgeOv));
        if (isMildEdgeTrim) {
          trimQueue.push(ex);
        } else if (ov / minDur >= 0.35) {
          return true;
        }
      }
      // Prevent accidental back-to-back duplicate insertion of the exact same official line during hole recovery
      const exNorm = normalizeVi(ex.text);
      if (recNorm && recNorm === exNorm && recWc >= 2) {
        const edgeGap = Math.max(rSt - ex.endTime, ex.startTime - rEt);
        const exDur = ex.endTime - ex.startTime;
        const maxDupGap = recWc <= 4 ? 3.0 : 0.85;
        if (edgeGap <= maxDupGap && (recDur < 2.2 || exDur < 2.2 || recWc <= 4)) {
          return true;
        }
      }
      return false;
    });
    if (conflictsOfficial) continue;
    const conflictsAccepted = accepted.some((ac) => {
      const ov = Math.min(rEt, ac.endTime) - Math.max(rSt, ac.startTime);
      if (ov > 0.2) return true;
      const acNorm = normalizeVi(ac.text);
      if (recNorm && recNorm === acNorm && recWc >= 2) {
        const edgeGap = Math.max(rSt - ac.endTime, ac.startTime - rEt);
        const maxDupGap = recWc <= 4 ? 3.5 : 0.85;
        if (edgeGap <= maxDupGap && (recDur < 2.2 || ac.endTime - ac.startTime < 2.2 || recWc <= 4)) {
          return true;
        }
      }
      return false;
    });
    if (conflictsAccepted) continue;
    for (const ex of trimQueue) {
      if (ex.startTime < rSt && ex.endTime > rSt - 0.04) {
        const oldStart = ex.startTime;
        const oldEnd = ex.endTime;
        const newEnd = Number(Math.max(oldStart + 0.35, rSt - 0.05).toFixed(3));
        ex.endTime = newEnd;
        if (Array.isArray(ex.syllables) && ex.syllables.length > 0 && ex.syllables.some((s) => s.endTime > newEnd + 0.02)) {
          const scale = Math.max(0.1, newEnd - oldStart) / Math.max(0.1, oldEnd - oldStart);
          ex.syllables = ex.syllables.map((s) => {
            const sSt = Number((oldStart + (s.startTime - oldStart) * scale).toFixed(3));
            const sEt = Number(Math.max(sSt + 0.05, oldStart + (s.endTime - oldStart) * scale).toFixed(3));
            return { ...s, startTime: sSt, endTime: sEt, durationCs: Math.max(5, Math.round((sEt - sSt) * 100)) };
          });
        }
      } else if (ex.endTime > rEt && ex.startTime < rEt + 0.04) {
        const oldStart = ex.startTime;
        const oldEnd = ex.endTime;
        const newStart = Number(Math.min(oldEnd - 0.35, rEt + 0.05).toFixed(3));
        if (newStart > oldStart) {
          ex.startTime = newStart;
          if (Array.isArray(ex.syllables) && ex.syllables.length > 0 && ex.syllables.some((s) => s.startTime < newStart - 0.02)) {
            const scale = Math.max(0.1, oldEnd - newStart) / Math.max(0.1, oldEnd - oldStart);
            ex.syllables = ex.syllables.map((s) => {
              const sSt = Number((newStart + (s.startTime - oldStart) * scale).toFixed(3));
              const sEt = Number(Math.max(sSt + 0.05, newStart + (s.endTime - oldStart) * scale).toFixed(3));
              return { ...s, startTime: sSt, endTime: sEt, durationCs: Math.max(5, Math.round((sEt - sSt) * 100)) };
            });
          }
        }
      }
    }
    accepted.push({ ...rec, _isWhisperFallback: false });
  }
  if (accepted.length === 0) {
    return { lines: existingLines, addedCount: 0 };
  }
  const keptBase = base.filter((ex) => {
    if (!ex._isWhisperFallback) return true;
    const exDur = Math.max(0.2, ex.endTime - ex.startTime);
    return !accepted.some((ac) => {
      const ov = Math.min(ex.endTime, ac.endTime) - Math.max(ex.startTime, ac.startTime);
      if (!(ov > 0 && ov / exDur >= 0.3)) return false;
      if (ex._fromCloudAsr) {
        const llr = typeof ac.acousticLlr === "number" ? ac.acousticLlr : -9;
        const psim = typeof ac.phoneticSim === "number" ? ac.phoneticSim : 0;
        return llr >= -0.78 && psim >= 0.48;
      }
      return true;
    });
  });
  const merged = [...keptBase, ...accepted].sort((a, b) => a.startTime - b.startTime);
  for (let i = 0; i < merged.length; i++) {
    merged[i].lineIndex = i + 1;
  }
  return { lines: merged, addedCount: accepted.length };
}
function regionWordSim(a, b) {
  const na = normalizeVi(a || "");
  const nb = normalizeVi(b || "");
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na === "anh" && nb === "em" || na === "em" && nb === "anh") return 0.92;
  if (hasCjkText(a) || hasCjkText(b)) return 0;
  const e1 = normalizeEnglishSingingToken(na);
  const e2 = normalizeEnglishSingingToken(nb);
  if (e1 === e2) return 1;
  const lev = normalizedLevenshteinSim(e1, e2);
  const p1 = decomposeViSyllable(a);
  const p2 = decomposeViSyllable(b);
  if (!p1.norm || !p2.norm) return lev;
  const rhymeSim = normalizedLevenshteinSim(p1.rhyme, p2.rhyme);
  const o1 = ONSET_CONFUSABLES[p1.onset] || p1.onset;
  const o2 = ONSET_CONFUSABLES[p2.onset] || p2.onset;
  const NEAR_ONSET_GROUPS = [
    ["b", "v", "ph", "p"],
    ["n", "l"],
    ["t", "z"],
    ["k", "g"]
  ];
  const isNearPlaceOnset = (x, y) => Boolean(x && y && NEAR_ONSET_GROUPS.some((grp) => grp.includes(x) && grp.includes(y)));
  let onsetSim;
  if (!p1.onset && !p2.onset) {
    onsetSim = rhymeSim >= 0.65 ? 0.85 : rhymeSim >= 0.45 ? 0.45 : 0.2;
  } else if (p1.onset === p2.onset) {
    onsetSim = 1;
  } else if (o1 === o2) {
    onsetSim = 0.88;
  } else if (isNearPlaceOnset(o1, o2)) {
    onsetSim = 0.55;
  } else {
    onsetSim = normalizedLevenshteinSim(o1, o2);
  }
  const codaBonus = p1.rhyme !== p2.rhyme && onsetSim >= 0.7 && isViPhoneticCodaConfusion(p1.rhyme, p2.rhyme) ? 0.16 : 0;
  let viSim = Math.min(0.95, rhymeSim * 0.65 + onsetSim * 0.35 + codaBonus);
  // Prevent pure rhyme-only coincidences across totally different Vietnamese initial consonants (e.g. "Hương"/"đường", "nồng"/"bông")
  // and prevent single-letter onset-only coincidences with totally different vowels (e.g. "đang"/"đầy")
  const strongConsonantClash = Boolean(p1.onset && p2.onset && onsetSim < 0.25);
  if (strongConsonantClash) {
    viSim = Math.min(viSim, 0.42);
  }
  if (rhymeSim < 0.4) {
    viSim = Math.min(viSim, 0.42);
  }
  if (strongConsonantClash && (e1.length < 6 || e2.length < 6)) {
    return Number(viSim.toFixed(3));
  }
  return Number(Math.max(lev >= 0.72 && !strongConsonantClash ? lev : 0, viSim).toFixed(3));
}
function scoreBoundaryEdgeMatch(edgeWords, targetWords, mode) {
  if (edgeWords.length < 2 || targetWords.length < edgeWords.length + 2) return 0;
  const slice = mode === "prefix" ? targetWords.slice(0, edgeWords.length) : targetWords.slice(targetWords.length - edgeWords.length);
  let sum = 0;
  for (let i = 0; i < edgeWords.length; i++) {
    sum += regionWordSim(edgeWords[i], slice[i]);
  }
  return sum / edgeWords.length;
}
function alignCandWordsToAsrSlice(candWords, asrWords) {
  const M = candWords.length;
  const N = asrWords.length;
  if (M === 0 || N === 0) return null;
  const dp = Array.from({ length: M + 1 }, () => new Float32Array(N + 1));
  const bt = Array.from({ length: M + 1 }, () => new Uint8Array(N + 1));
  for (let i = 1; i <= M; i++) {
    dp[i][0] = i * -0.55;
    bt[i][0] = 2;
  }
  for (let j = 0; j <= N; j++) {
    dp[0][j] = 0;
    bt[0][j] = 0;
  }
  for (let i = 1; i <= M; i++) {
    const cw = candWords[i - 1];
    for (let j = 1; j <= N; j++) {
      const sim = regionWordSim(cw, asrWords[j - 1].text);
      const subScore = sim >= 0.62 ? 0.45 + 1.55 * sim : sim >= 0.46 ? 0.2 : -0.48;
      const d = dp[i - 1][j - 1] + subScore;
      const u = dp[i - 1][j] - 0.55;
      const l = dp[i][j - 1] - 0.34;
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
  let bestJ = -1;
  let bestScore = -1e9;
  for (let j = 1; j <= N; j++) {
    if (dp[M][j] > bestScore) {
      bestScore = dp[M][j];
      bestJ = j;
    }
  }
  if (bestJ <= 0 || bestScore <= 0) return null;
  const wordAsrIdx = new Int32Array(M).fill(-1);
  let i = M;
  let j = bestJ;
  let a0 = bestJ - 1;
  let a1 = -1;
  let matchedSimSum = 0;
  let matchedCount = 0;
  let strongCount = 0;
  let exactCount = 0;
  while (i > 0) {
    const dir = bt[i][j];
    if (j > 0 && dir === 1) {
      const sim = regionWordSim(candWords[i - 1], asrWords[j - 1].text);
      if (sim >= 0.46) {
        wordAsrIdx[i - 1] = j - 1;
        matchedSimSum += sim;
        if (sim >= 0.56) matchedCount++;
        if (sim >= 0.72) strongCount++;
        if (sim >= 0.9) exactCount++;
        if (j - 1 < a0) a0 = j - 1;
        if (j - 1 > a1) a1 = j - 1;
      }
      i--;
      j--;
    } else if (j === 0 || dir === 2) {
      i--;
    } else {
      j--;
    }
  }
  if (a1 < a0 || matchedCount === 0) return null;
  const asrSpanLen = a1 - a0 + 1;
  const candRecall = matchedSimSum / M;
  const localPrecision = matchedSimSum / Math.max(1, asrSpanLen);
  return {
    a0,
    a1,
    asrSpanLen,
    matchedCount,
    strongCount,
    exactCount,
    matchedSimSum,
    candRecall,
    localPrecision,
    dpScore: bestScore,
    wordAsrIdx
  };
}
function buildRegionOfficialCandidates(pool, opts = {}) {
  const prevWords = tokenizeLyricWords(String(opts.prevLineText || ""));
  const nextWords = tokenizeLyricWords(String(opts.nextLineText || ""));
  const out = [];
  const seenPerSong = /* @__PURE__ */ new Map();
  for (let sIdx = 0; sIdx < pool.length; sIdx++) {
    const cand = pool[sIdx];
    const songId = sIdx + 1;
    const rawText = (cand.plainLyrics || "").trim() || (cand.syncedLyrics || "").trim();
    if (!rawText) continue;
    const rawParsed = parseLrcLines(rawText);
    const parsed = cand.source === "custom" ? rawParsed.map((item) => ({ ...item, text: item.text.replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0) : rawParsed.map((item) => ({ ...item, text: sanitizeOnlineLyricLine(item.text).replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0);
    let lineIdx = 0;
    const pushEntry = (txt, ordIdx, flags = {}) => {
      const clean = (txt || "").trim().replace(/^[,;:\-–—\s]+|[,;:\-–—\s]+$/g, "").trim();
      const ws = tokenizeLyricWords(clean);
      if (ws.length < 2) return;
      const dedupKey = `${songId}|${normalizeVi(clean)}`;
      const existing = seenPerSong.get(dedupKey);
      if (existing) {
        if (!existing.allLineIndices.includes(ordIdx)) existing.allLineIndices.push(ordIdx);
        if (!flags.isSubClause) existing.isSubClause = false;
        if (flags.isPrevRemainder) existing.isPrevRemainder = true;
        if (flags.isNextRemainder) existing.isNextRemainder = true;
        return;
      }
      const entry = {
        idx: out.length,
        songId,
        trackName: cand.trackName || "",
        lineIdx: ordIdx,
        allLineIndices: [ordIdx],
        text: capitalizeFirstChar(clean),
        words: ws,
        isSubClause: Boolean(flags.isSubClause),
        isPrevRemainder: Boolean(flags.isPrevRemainder),
        isNextRemainder: Boolean(flags.isNextRemainder)
      };
      seenPerSong.set(dedupKey, entry);
      out.push(entry);
    };
    for (const item of parsed) {
      const txt = (item.text || "").trim();
      const words = tokenizeLyricWords(txt);
      if (words.length < 2) continue;
      const baseIdx = lineIdx++;
      pushEntry(txt, baseIdx, { isSubClause: false });
      const punctParts = txt.split(/[,;]+/).map((p) => p.trim()).filter(Boolean);
      if (punctParts.length >= 2) {
        for (const p of punctParts) {
          if (tokenizeLyricWords(p).length >= 2) {
            pushEntry(p, baseIdx, { isSubClause: true });
          }
        }
      }
      if (words.length > 7) {
        const ranges = computeSemanticSplitRanges(words.map((w) => ({ text: w })), 7);
        if (ranges.length >= 2) {
          for (const [a, b] of ranges) {
            if (b - a >= 3) {
              pushEntry(words.slice(a, b).join(" "), baseIdx, { isSubClause: true });
            }
          }
        }
      }
      if (prevWords.length >= 2 && words.length >= prevWords.length + 2) {
        if (scoreBoundaryEdgeMatch(prevWords, words, "prefix") >= 0.72) {
          pushEntry(words.slice(prevWords.length).join(" "), baseIdx, { isSubClause: true, isPrevRemainder: true });
        }
      }
      if (nextWords.length >= 2 && words.length >= nextWords.length + 2) {
        if (scoreBoundaryEdgeMatch(nextWords, words, "suffix") >= 0.72) {
          pushEntry(words.slice(0, words.length - nextWords.length).join(" "), baseIdx, { isSubClause: true, isNextRemainder: true });
        }
      }
    }
  }
  return out;
}
function matchRegionWordsToOfficialPool(asrWords, pool, opts = {}) {
  const defaultRole = opts.defaultRole || "Nam";
  const candidates = Array.isArray(opts.preBuiltCandidates) ? opts.preBuiltCandidates : buildRegionOfficialCandidates(pool, opts);
  if (!Array.isArray(asrWords) || asrWords.length === 0 || candidates.length === 0) {
    return { matchedLines: [], consumedMask: new Uint8Array(asrWords?.length || 0), consumedWordCount: 0, candidates };
  }
  const isMultiSongPool = Array.isArray(pool) && pool.length >= 2;
  const isCleanCloudAsr = Boolean(opts.usedCloudAsr);
  const findAnchorLineKeys = (primaryText, fallbackText) => {
    const matchSingleAnchor = (rawTxt) => {
      const keys2 = /* @__PURE__ */ new Set();
      const songIds2 = /* @__PURE__ */ new Set();
      const atoks = tokenizeLyricWords(String(rawTxt || ""));
      if (atoks.length < 2) return { keys: keys2, songIds: songIds2, tokLen: atoks.length };
      const anchorAsr = atoks.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 }));
      const scored = [];
      for (const ce of candidates) {
        const fwd = alignCandWordsToAsrSlice(ce.words, anchorAsr);
        const rev = alignCandWordsToAsrSlice(atoks, ce.words.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 })));
        const sim = Math.max(
          fwd && fwd.strongCount >= Math.min(2, atoks.length) ? Math.min(fwd.candRecall, fwd.localPrecision) : 0,
          rev && rev.strongCount >= Math.min(2, atoks.length) ? Math.min(rev.candRecall, rev.localPrecision) : 0
        );
        if (sim >= 0.68) scored.push({ sim, ce });
      }
      scored.sort((a, b) => b.sim - a.sim);
      for (const hit of scored.slice(0, 3)) {
        songIds2.add(hit.ce.songId);
        for (const li of hit.ce.allLineIndices) keys2.add(`${hit.ce.songId}|${li}`);
      }
      return { keys: keys2, songIds: songIds2, tokLen: atoks.length };
    };
    const p1 = matchSingleAnchor(primaryText);
    // In a multi-song Mashup, do NOT leak prev2/next2 song neighbor bonuses across an unlisted song boundary
    // when the immediately adjacent line (3+ words) does not belong to any pasted song!
    if (p1.keys.size > 0 || (isMultiSongPool && p1.tokLen >= 3)) {
      return { keys: p1.keys, songIds: p1.songIds };
    }
    const p2 = matchSingleAnchor(fallbackText);
    return { keys: p2.keys, songIds: p2.songIds };
  };
  const prevAnc = findAnchorLineKeys(opts.prevLineText, opts.prev2LineText);
  const nextAnc = findAnchorLineKeys(opts.nextLineText, opts.next2LineText);
  const prevNbrKeys = /* @__PURE__ */ new Set();
  const nextNbrKeys = /* @__PURE__ */ new Set();
  // Group anchor line indices per songId so when prev & next form a causal sandwich [p, n] (p <= n <= p + 5),
  // neither prevNbrKeys nor nextNbrKeys leaks outside [p, n] into already-sung past lines or future lines!
  const prevBySong = /* @__PURE__ */ new Map();
  const nextBySong = /* @__PURE__ */ new Map();
  for (const k of prevAnc.keys) {
    const [sid, liStr] = k.split("|");
    if (!prevBySong.has(sid)) prevBySong.set(sid, []);
    prevBySong.get(sid).push(Number(liStr));
  }
  for (const k of nextAnc.keys) {
    const [sid, liStr] = k.split("|");
    if (!nextBySong.has(sid)) nextBySong.set(sid, []);
    nextBySong.get(sid).push(Number(liStr));
  }
  const sandwichedSongs = /* @__PURE__ */ new Set();
  for (const [sid, pList] of prevBySong.entries()) {
    const nList = nextBySong.get(sid);
    if (!nList || nList.length === 0) continue;
    const tightPairs = [];
    for (const p of pList) {
      for (const n of nList) {
        if (p <= n && n - p <= 5) tightPairs.push([p, n]);
      }
    }
    if (tightPairs.length > 0) {
      sandwichedSongs.add(sid);
      for (const [p, n] of tightPairs) {
        for (let li = p; li <= n; li++) {
          prevNbrKeys.add(`${sid}|${li}`);
          nextNbrKeys.add(`${sid}|${li}`);
        }
      }
    }
  }
  for (const [sid, pList] of prevBySong.entries()) {
    if (sandwichedSongs.has(sid)) continue;
    for (const li of pList) {
      for (const d of [0, 1, 2, 3]) prevNbrKeys.add(`${sid}|${li + d}`);
    }
  }
  for (const [sid, nList] of nextBySong.entries()) {
    if (sandwichedSongs.has(sid)) continue;
    for (const li of nList) {
      for (const d of [0, 1, 2, 3]) {
        if (li - d >= 0) nextNbrKeys.add(`${sid}|${li - d}`);
      }
    }
  }
  const prevExactNorm = normalizeVi(String(opts.prevLineText || ""));
  const nextExactNorm = normalizeVi(String(opts.nextLineText || ""));
  const hasKey = (ce, keySet) => ce.allLineIndices.some((li) => keySet.has(`${ce.songId}|${li}`));
  const consumedMask = new Uint8Array(asrWords.length);
  const matchedLines = [];
  const acceptedIndices = [];
  const usedCandIdx = /* @__PURE__ */ new Set();
  const windows = [{ lo: 0, hi: asrWords.length - 1 }];
  let guardIter = 0;

  while (windows.length > 0 && guardIter < 16) {
    guardIter++;
    const win = windows.shift();
    if (!win || win.hi - win.lo + 1 < 2) continue;
    const slice = asrWords.slice(win.lo, win.hi + 1);
    const sliceLen = slice.length;
    const evals = [];
    for (const ce of candidates) {
      if (usedCandIdx.has(ce.idx)) continue;
      if (ce.words.length > sliceLen + 5) continue;
      const al = alignCandWordsToAsrSlice(ce.words, slice);
      if (!al) continue;
      const ceNorm = normalizeVi(ce.text);
      const isExactEdgeDup = Boolean((prevExactNorm && ceNorm === prevExactNorm) || (nextExactNorm && ceNorm === nextExactNorm));
      if (isExactEdgeDup && (al.candRecall < 0.78 || al.exactCount < Math.min(3, ce.words.length))) continue;
      const isPrevNbr = !isExactEdgeDup && (hasKey(ce, prevNbrKeys) || ce.isPrevRemainder);
      const isNextNbr = !isExactEdgeDup && (hasKey(ce, nextNbrKeys) || ce.isNextRemainder);
      const isSandwiched = (isPrevNbr && isNextNbr) || ce.isPrevRemainder || ce.isNextRemainder;
      const rawSeqNbr = acceptedIndices.some((acc) => acc.songId === ce.songId && ce.allLineIndices.some((li) => Math.abs(li - acc.lineIdx) <= 2));
      const isSeqNbr = rawSeqNbr && (!sandwichedSongs.has(String(ce.songId)) || isPrevNbr || isNextNbr);
      const isDynSandwiched = !isSandwiched && isSeqNbr && (isPrevNbr || isNextNbr) && al.exactCount >= 2 && al.strongCount >= 2;
      const hasContextNbr = isPrevNbr || isNextNbr || isSeqNbr;
      const baseNonNbrRecall = isMultiSongPool ? (isCleanCloudAsr ? 0.66 : 0.62) : (isCleanCloudAsr ? 0.60 : 0.56);
      const baseNonNbrPrec = isMultiSongPool ? (isCleanCloudAsr ? 0.64 : 0.60) : (isCleanCloudAsr ? 0.58 : 0.54);
      const minRecall = (isSandwiched || isDynSandwiched) ? 0.40 : hasContextNbr ? 0.48 : ce.words.length <= 3 ? (isMultiSongPool ? 0.78 : 0.72) : baseNonNbrRecall;
      const minPrec = (isSandwiched || isDynSandwiched) ? 0.40 : hasContextNbr ? 0.48 : baseNonNbrPrec;
      if (al.candRecall < minRecall || al.localPrecision < minPrec) continue;
      if (ce.words.length >= 4 && al.matchedCount < 2) continue;
      // Lexical anchor guard: block pure phonetic-coincidence false matches on unlisted Mashup songs!
      if (ce.words.length >= 4) {
        if (isSandwiched) {
          if (al.strongCount < 1) continue;
        } else if (hasContextNbr) {
          const minStrong = Math.max(2, Math.ceil(ce.words.length * 0.25));
          if (al.strongCount < minStrong || al.exactCount < 1) continue;
        } else {
          const minStrong = Math.max(2, Math.ceil(ce.words.length * (isMultiSongPool ? 0.4 : 0.32)));
          const minExact = isMultiSongPool ? 2 : 1;
          if (al.strongCount < minStrong || al.exactCount < minExact) continue;
        }
      } else {
        if (!isSandwiched && !hasContextNbr) {
          if (al.strongCount < 2 || al.exactCount < (isMultiSongPool ? 2 : 1)) continue;
        } else if (al.strongCount < 1) {
          continue;
        }
      }
      const f1 = 2 * al.candRecall * al.localPrecision / Math.max(1e-6, al.candRecall + al.localPrecision);
      const winCov = Math.min(1, al.asrSpanLen / Math.max(1, sliceLen));
      const ctxBonus = (isSandwiched ? 0.16 : isPrevNbr || isNextNbr ? 0.09 : 0) + (isSeqNbr ? 0.08 : 0);
      const subPenalty = ce.isSubClause && !ce.isPrevRemainder && !ce.isNextRemainder ? -0.04 : 0;
      const lenBonus = 0.06 * Math.min(10, al.matchedSimSum) / 10;
      const score = f1 + 0.18 * winCov + ctxBonus + lenBonus + subPenalty;
      evals.push({ ce, al, score, f1, isPrevNbr, isNextNbr, isSandwiched });
    }
    if (evals.length === 0) continue;
    evals.sort((a, b) => b.score - a.score);
    let best = evals[0];
    // Promote a sub-clause to its complete parent line when the full line cleanly explains >= 1 extra strong ASR word!
    if (best.ce.isSubClause) {
      const fullParent = evals.find(
        (ev) => !ev.ce.isSubClause && ev.ce.songId === best.ce.songId && ev.ce.lineIdx === best.ce.lineIdx && ev.ce.words.length > best.ce.words.length && ev.al.matchedSimSum >= best.al.matchedSimSum + 0.85 && ev.al.strongCount >= best.al.strongCount + 1 && ev.al.candRecall >= (ev.isSandwiched ? 0.42 : 0.48) && ev.al.localPrecision >= (ev.isSandwiched ? 0.42 : 0.48)
      );
      if (fullParent) best = fullParent;
    }
    const gA0 = win.lo + best.al.a0;
    const gA1 = win.lo + best.al.a1;
    for (let k = gA0; k <= gA1; k++) consumedMask[k] = 1;
    usedCandIdx.add(best.ce.idx);
    acceptedIndices.push({ songId: best.ce.songId, lineIdx: best.ce.lineIdx });

    const spanStart = asrWords[gA0].startTime;
    const spanEnd = Math.max(spanStart + 0.25, asrWords[gA1].endTime);
    const words = best.ce.words;
    const sylls = words.map((w, wi) => {
      const relIdx = best.al.wordAsrIdx[wi];
      if (relIdx >= 0 && slice[relIdx]) {
        const aw = slice[relIdx];
        return {
          text: w,
          startTime: Number(aw.startTime.toFixed(3)),
          endTime: Number(Math.max(aw.startTime + 0.05, aw.endTime).toFixed(3)),
          durationCs: Math.max(5, Math.round((Math.max(aw.startTime + 0.05, aw.endTime) - aw.startTime) * 100))
        };
      }
      const frac0 = wi / Math.max(1, words.length);
      const frac1 = (wi + 1) / Math.max(1, words.length);
      const st = Number((spanStart + frac0 * (spanEnd - spanStart)).toFixed(3));
      const et = Number(Math.max(st + 0.05, spanStart + frac1 * (spanEnd - spanStart)).toFixed(3));
      return { text: w, startTime: st, endTime: et, durationCs: Math.max(5, Math.round((et - st) * 100)) };
    });
    for (let wi = 1; wi < sylls.length; wi++) {
      if (sylls[wi].startTime < sylls[wi - 1].startTime) {
        sylls[wi].startTime = Number((sylls[wi - 1].startTime + 0.04).toFixed(3));
      }
      if (sylls[wi].endTime <= sylls[wi].startTime) {
        sylls[wi].endTime = Number((sylls[wi].startTime + 0.06).toFixed(3));
      }
      sylls[wi].durationCs = Math.max(5, Math.round((sylls[wi].endTime - sylls[wi].startTime) * 100));
    }
    const roleCounts = /* @__PURE__ */ new Map();
    for (let k = gA0; k <= gA1; k++) {
      const r = asrWords[k].role;
      if (r === "Nam" || r === "N\u1EEF" || r === "Song ca") roleCounts.set(r, (roleCounts.get(r) || 0) + 1);
    }
    let lineRole = defaultRole;
    let bestRC = 0;
    for (const [r, c] of roleCounts.entries()) {
      if (c > bestRC) {
        bestRC = c;
        lineRole = r;
      }
    }
    matchedLines.push({
      lineIndex: matchedLines.length + 1,
      role: lineRole,
      text: best.ce.text,
      startTime: Number(Math.min(spanStart, sylls[0].startTime).toFixed(3)),
      endTime: Number(Math.max(spanEnd, sylls[sylls.length - 1].endTime).toFixed(3)),
      hasTiming: true,
      syllables: sylls,
      _officialMatched: true,
      _matchScore: Number(best.f1.toFixed(3))
    });

    if (gA0 - win.lo >= 2) windows.push({ lo: win.lo, hi: gA0 - 1 });
    if (win.hi - gA1 >= 2) windows.push({ lo: gA1 + 1, hi: win.hi });
  }

  matchedLines.sort((a, b) => a.startTime - b.startTime);
  matchedLines.forEach((l, i) => {
    l.lineIndex = i + 1;
  });
  let consumedWordCount = 0;
  for (let k = 0; k < consumedMask.length; k++) if (consumedMask[k]) consumedWordCount++;
  return { matchedLines, consumedMask, consumedWordCount, candidates };
}
async function resolveRegionCandidatePool({
  lyricSource,
  customLyricsText,
  mashupTitlesText,
  mashupSegments,
  songHint,
  rStart,
  rEnd,
  surroundingTexts,
  tempDir
}) {
  const src = String(lyricSource || "auto");
  if (src === "whisper-only") {
    return { pool: [], isCustomPool: false, sourceLabel: "" };
  }
  const paste = String(customLyricsText || "").trim();
  if ((src === "custom-paste" || src === "custom") && paste) {
    const multi = parseCustomMultiSongText(paste);
    if (multi && multi.length > 0) {
      return { pool: multi, isCustomPool: true, sourceLabel: "Kh\u1EDBp l\u1EDDi d\xE1n (Mashup)" };
    }
    const cleaned = stripChordNotationFromText(paste) || paste;
    return {
      pool: [{ trackName: songHint || "Custom Lyrics", plainLyrics: cleaned, source: "custom" }],
      isCustomPool: true,
      sourceLabel: "Kh\u1EDBp l\u1EDDi d\xE1n"
    };
  }
  const withTimeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve([]), ms))]);
  const segTitles = [];
  if (Array.isArray(mashupSegments) && mashupSegments.length > 0) {
    const mid = 0.5 * (rStart + rEnd);
    const rankedSegs = [...mashupSegments].filter((s) => s && String(s.trackName || "").trim()).sort((a, b) => {
      const da = mid >= (a.startTime ?? 0) - 2 && mid <= (a.endTime ?? 0) + 2 ? 0 : Math.min(Math.abs(mid - (a.startTime ?? 0)), Math.abs(mid - (a.endTime ?? 0)));
      const db = mid >= (b.startTime ?? 0) - 2 && mid <= (b.endTime ?? 0) + 2 ? 0 : Math.min(Math.abs(mid - (b.startTime ?? 0)), Math.abs(mid - (b.endTime ?? 0)));
      return da - db;
    });
    for (const s of rankedSegs) {
      const t = String(s.trackName || "").trim();
      if (t && !segTitles.includes(t)) segTitles.push(t);
    }
  }
  const mashupInfo = src === "mashup-titles" ? parseMashupTitles(songHint, String(mashupTitlesText || "")) : parseMashupTitles(songHint);
  if (segTitles.length > 0 || src === "mashup-titles" || mashupInfo.isMashup) {
    const titles = [.../* @__PURE__ */ new Set([...segTitles, ...(mashupInfo.titles || [])])].slice(0, 8);
    if (titles.length > 0) {
      const pool = await withTimeout(fetchMultiSongCandidatePool(titles, tempDir, 3).catch(() => []), 5500);
      if (Array.isArray(pool) && pool.length > 0) {
        return { pool, isCustomPool: false, sourceLabel: "Kh\u1EDBp l\u1EDDi b\xE0i h\xE1t" };
      }
    }
  }
  const lrcCache = new LrclibCache(tempDir);
  const cached = songHint ? lrcCache.get(songHint) : null;
  let pool = [];
  if (songHint) {
    pool = await withTimeout(fetchSingleSongCandidatePool(songHint, tempDir).catch(() => []), 5e3);
  }
  if ((!Array.isArray(pool) || pool.length === 0) && cached && (cached.plainLyrics || cached.syncedLyrics)) {
    pool = [cached];
  }
  if ((!Array.isArray(pool) || pool.length === 0) && Array.isArray(surroundingTexts) && surroundingTexts.length > 0) {
    const pseudoLines = surroundingTexts.slice(0, 6).map((t, i) => ({
      lineIndex: i + 1,
      role: "Nam",
      text: String(t || "").trim(),
      startTime: i * 2,
      endTime: (i + 1) * 2
    })).filter((l) => l.text.length >= 6);
    if (pseudoLines.length > 0) {
      const probed = await withTimeout(
        Promise.all([
          fetchLRCLIB(songHint, tempDir, pseudoLines, { acousticOnly: true }).catch(() => null),
          fetchLyricsVn(songHint, tempDir, pseudoLines).catch(() => null),
          fetchLoiNhacSong(songHint, tempDir, pseudoLines).catch(() => null)
        ]),
        4500
      );
      pool = (Array.isArray(probed) ? probed : []).filter((c) => c && (c.plainLyrics || c.syncedLyrics));
    }
  }
  if (Array.isArray(pool) && pool.length > 0) {
    return { pool, isCustomPool: false, sourceLabel: "Kh\u1EDBp l\u1EDDi Online" };
  }
  if (paste) {
    const cleaned = stripChordNotationFromText(paste) || paste;
    return {
      pool: [{ trackName: songHint || "Custom Lyrics", plainLyrics: cleaned, source: "custom" }],
      isCustomPool: true,
      sourceLabel: "Kh\u1EDBp l\u1EDDi d\xE1n"
    };
  }
  return { pool: [], isCustomPool: false, sourceLabel: "" };
}
function buildScopedRegionHotwords(pool, customLyricsText, opts = {}) {
  const maxScoped = opts.maxScopedWords ?? 96;
  const maxFallback = opts.maxFallbackWords ?? 140;
  const prevText = String(opts.prevLineText || "").trim();
  const nextText = String(opts.nextLineText || "").trim();
  if (Array.isArray(pool) && pool.length > 0 && (prevText || nextText)) {
    const prevToks = tokenizeLyricWords(prevText);
    const nextToks = tokenizeLyricWords(nextText);
    const scopedLines = [];
    for (const cand of pool) {
      const rawText = (cand.plainLyrics || "").trim() || (cand.syncedLyrics || "").trim();
      if (!rawText) continue;
      const lines = parseLrcLines(rawText).map((item) => String(item.text || "").trim()).filter(Boolean);
      if (lines.length === 0) continue;
      const anchorIdxs = [];
      for (let i = 0; i < lines.length; i++) {
        const lToks = tokenizeLyricWords(lines[i]);
        if (lToks.length < 2) continue;
        for (const aToks of [prevToks, nextToks]) {
          if (aToks.length < 2) continue;
          const asrMock = aToks.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 }));
          const fwd = alignCandWordsToAsrSlice(lToks, asrMock);
          const rev = alignCandWordsToAsrSlice(aToks, lToks.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 })));
          const sim = Math.max(
            fwd && fwd.strongCount >= Math.min(2, aToks.length) ? Math.min(fwd.candRecall, fwd.localPrecision) : 0,
            rev && rev.strongCount >= Math.min(2, aToks.length) ? Math.min(rev.candRecall, rev.localPrecision) : 0
          );
          if (sim >= 0.65) {
            anchorIdxs.push(i);
            break;
          }
        }
      }
      if (anchorIdxs.length > 0) {
        const keepSet = /* @__PURE__ */ new Set();
        for (const ai of anchorIdxs) {
          for (let j = Math.max(0, ai - 4); j <= Math.min(lines.length - 1, ai + 6); j++) {
            keepSet.add(j);
          }
        }
        for (const j of [...keepSet].sort((a, b) => a - b)) {
          scopedLines.push(lines[j]);
        }
      }
    }
    if (scopedLines.length > 0) {
      return buildWhisperHotwordsFromText(scopedLines.join("\n"), maxScoped);
    }
  }
  if (String(customLyricsText || "").trim()) {
    return buildWhisperHotwordsFromText(String(customLyricsText), maxFallback);
  }
  if (Array.isArray(pool) && pool.length > 0) {
    return buildWhisperHotwordsFromCandidates(pool, maxFallback);
  }
  return "";
}
function looksLikeForeignOrRapLine(text) {
  const toks = tokenizeLyricWords(String(text || ""));
  if (toks.length === 0) return false;
  const EN_COMMON = /* @__PURE__ */ new Set([
    "you", "your", "baby", "lady", "yeah", "yuh", "yah", "my", "me", "the", "and", "all", "day",
    "love", "night", "time", "like", "just", "with", "call", "sorry", "lonely", "dream", "wanna",
    "gonna", "never", "ever", "more", "heart", "soul", "fire", "team", "hit", "flow", "beat",
    "drop", "check", "money", "party", "pepsi", "underdogs", "rap", "king", "boss", "real", "one"
  ]);
  let nonViCount = 0;
  for (const raw of toks) {
    const low = raw.toLowerCase();
    if (
      /[fjzw]/.test(low) ||
      /(?:ee|oo|ou|sh|ck|wh|th(?![aàáảãạăằắẳẵặâầấẩẫậeèéẻẽẹêềếểễệiìíỉĩịoòóỏõọôồốổỗộơờớởỡợuùúủũụưừứửữựyỳýỷỹỵ]))/.test(low) ||
      EN_COMMON.has(low)
    ) {
      nonViCount++;
    }
  }
  return nonViCount >= Math.max(1, Math.ceil(toks.length * 0.28));
}
function applyRegionAntiHallucinationAndBoundaryShield(lines, opts = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const {
    rStart = 0,
    rEnd = 0,
    effectiveMinStart = 0,
    effectiveMaxEnd = 1e9,
    prevLineText = "",
    nextLineText = "",
    vocalActivity = null,
    poolSize = 0,
    usedCloudAsr = false,
    ctcRan = false
  } = opts;
  const normToks = (s) => tokenizeLyricWords(String(s || "")).map((w) => normalizeVi(w)).filter(Boolean);
  const edgeOverlapRatio = (aToks, bToks) => {
    if (aToks.length === 0 || bToks.length === 0) return 0;
    const bSet = new Set(bToks);
    let hits = 0;
    for (const t of aToks) if (bSet.has(t)) hits++;
    return hits / aToks.length;
  };
  const prevToks = normToks(prevLineText);
  const nextToks = normToks(nextLineText);

  const filtered = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const txt = String(ln?.text || "").trim();
    if (!txt || WHISPER_HALLUCINATION_RE.test(txt)) continue;
    const syls = Array.isArray(ln?.syllables) ? ln.syllables : [];
    if (syls.length > 0 && isWhisperHyphenOrVocalizationGibberish(syls)) continue;

    // 1. Neighbor edge-duplicate guard (avoid repeating already-existing prev/next line at region borders)
    const lnToks = normToks(txt);
    if (i === 0 && prevToks.length >= 2 && lnToks.length >= 2 && Number(ln.startTime) <= rStart + 0.85) {
      if (edgeOverlapRatio(lnToks, prevToks) >= 0.78 && lnToks.length <= prevToks.length + 1) {
        continue;
      }
    }
    if (i === lines.length - 1 && nextToks.length >= 2 && lnToks.length >= 2 && Number(ln.endTime) >= rEnd - 0.85) {
      if (edgeOverlapRatio(lnToks, nextToks) >= 0.78 && lnToks.length <= nextToks.length + 1) {
        continue;
      }
    }

    // 2. Clamp cleanly inside neighbor-safe bounds so generated lines never bleed into #prev or #next
    let st = Number(ln.startTime) || 0;
    let et = Math.max(st + 0.08, Number(ln.endTime) || st + 0.2);
    const clampedSylls = syls.map((sy) => {
      const s0 = Number(Math.max(effectiveMinStart, Math.min(effectiveMaxEnd - 0.05, Number(sy.startTime) || st)).toFixed(3));
      const s1 = Number(Math.max(s0 + 0.05, Math.min(effectiveMaxEnd, Number(sy.endTime) || s0 + 0.06)).toFixed(3));
      return { ...sy, startTime: s0, endTime: s1, durationCs: Math.max(5, Math.round((s1 - s0) * 100)) };
    });
    if (clampedSylls.length > 0) {
      st = clampedSylls[0].startTime;
      et = clampedSylls[clampedSylls.length - 1].endTime;
    } else {
      st = Number(Math.max(effectiveMinStart, Math.min(effectiveMaxEnd - 0.08, st)).toFixed(3));
      et = Number(Math.max(st + 0.08, Math.min(effectiveMaxEnd, et)).toFixed(3));
    }

    // 3. Acoustic Proof Gate (silence ghost purge + unmatched anti-hallucination purge)
    const actSec = vocalActivity ? vocalActivity.getActiveSeconds(st, et) : (et - st);
    const actRatio = vocalActivity ? vocalActivity.getActiveRatio(st, et) : 1;
    if (vocalActivity && actSec < 0.18 && actRatio < 0.18) {
      continue;
    }
    if (ctcRan && clampedSylls.length > 0) {
      let confSum = 0;
      let uncCnt = 0;
      for (const s of clampedSylls) {
        if (typeof s.confidence === "number") confSum += s.confidence;
        if (s.unc) uncCnt++;
      }
      const conf = typeof ln.lineConfidence === "number" ? ln.lineConfidence : confSum / clampedSylls.length;
      const uncRatio = (typeof ln.uncCount === "number" ? ln.uncCount : uncCnt) / clampedSylls.length;
      const isOfficial = Boolean(ln._officialMatched);
      const isForeignOrRap = looksLikeForeignOrRapLine(txt);
      if (isOfficial) {
        if (clampedSylls.length >= 4 && conf < 0.16 && uncRatio >= 0.88 && actRatio < 0.35) {
          continue;
        }
      } else if (!isForeignOrRap) {
        if (poolSize === 1 && !usedCloudAsr) {
          if (clampedSylls.length < 2 || conf < 0.46 || uncRatio >= 0.5 || actRatio < 0.35) {
            continue;
          }
        } else {
          if ((conf < 0.34 && uncRatio >= 0.6) || (clampedSylls.length === 1 && conf < 0.55)) {
            continue;
          }
        }
      }
    }

    filtered.push({
      ...ln,
      startTime: st,
      endTime: et,
      syllables: clampedSylls
    });
  }
  return filtered;
}

export {
  applyRegionAntiHallucinationAndBoundaryShield,
  buildPhraseSpotterCandidates,
  buildRegionOfficialCandidates,
  buildScopedRegionHotwords,
  matchRegionWordsToOfficialPool,
  mergeRecoveredLinesIntoTimeline,
  parseLyricsToSectionStanzas,
  resolveRegionCandidatePool
};
