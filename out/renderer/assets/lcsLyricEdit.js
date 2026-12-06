/**
 * Pure-ESM 2-level LCS timestamp-preserving lyric editing utilities.
 * Zero DOM / React / Electron dependencies (importable directly under `node --test`).
 */

const PRESERVED_WORD_KEYS = [
  "confidence",
  "logProb",
  "unc",
  "isFallback",
  "onsetClass",
  "beatSnapped",
  "isRecovered",
  "phoneticText",
];

function round3(val) {
  return Math.round(val * 1000) / 1000;
}

function calcDurationCs(startTime, endTime) {
  return Math.max(5, Math.round((endTime - startTime) * 100));
}

export function tokenizeLineText(text) {
  return String(text ?? "")
    .normalize("NFC")
    .split(/\s+/)
    .filter(Boolean);
}

export function normWord(word) {
  return String(word ?? "")
    .normalize("NFC")
    .toLowerCase()
    .trim();
}

function normWordLoose(word) {
  const basic = normWord(word);
  const stripped = basic.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  return stripped || basic;
}

function normLineKey(line) {
  if (!line) return "";
  const raw =
    typeof line.text === "string" && line.text.trim()
      ? line.text
      : Array.isArray(line.syllables)
        ? line.syllables.map((s) => (s && s.text) || "").join(" ")
        : "";
  return raw
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isSyllableTimed(sy) {
  if (!sy) return false;
  return (
    Number.isFinite(sy.startTime) &&
    Number.isFinite(sy.endTime) &&
    (sy.endTime > sy.startTime || sy.startTime > 0)
  );
}

function isLineTimed(line) {
  if (!line || line.hasTiming === false) return false;
  if (
    Number.isFinite(line.startTime) &&
    Number.isFinite(line.endTime) &&
    (line.endTime > line.startTime || line.startTime > 0)
  ) {
    return true;
  }
  if (Array.isArray(line.syllables)) {
    return line.syllables.some(isSyllableTimed);
  }
  return false;
}

function cloneSyllable(sy, textOverride) {
  const out = {
    text: textOverride !== undefined ? textOverride : String(sy.text ?? ""),
    startTime: Number.isFinite(sy.startTime) ? sy.startTime : 0,
    endTime: Number.isFinite(sy.endTime) ? sy.endTime : 0,
    durationCs: Number.isFinite(sy.durationCs)
      ? sy.durationCs
      : isSyllableTimed(sy)
        ? calcDurationCs(sy.startTime, sy.endTime)
        : 0,
  };
  for (const key of PRESERVED_WORD_KEYS) {
    if (sy[key] !== undefined) {
      out[key] = sy[key];
    }
  }
  return out;
}

function makeEditedSyllable(text, startTime, endTime, timed = true) {
  if (!timed) {
    return {
      text,
      startTime: 0,
      endTime: 0,
      durationCs: 0,
      unc: false,
      isFallback: false,
    };
  }
  const s0 = round3(Math.max(0, startTime));
  const s1 = round3(Math.max(s0, endTime));
  return {
    text,
    startTime: s0,
    endTime: s1,
    durationCs: Math.max(1, Math.round((s1 - s0) * 100)),
    unc: false,
    isFallback: false,
  };
}

function getLineSyllables(line) {
  if (Array.isArray(line.syllables) && line.syllables.length > 0) {
    return line.syllables;
  }
  const words = tokenizeLineText(line.text);
  if (words.length === 0) return [];
  if (!isLineTimed(line)) {
    return words.map((w) => ({
      text: w,
      startTime: 0,
      endTime: 0,
      durationCs: 0,
    }));
  }
  const st = Number.isFinite(line.startTime) ? line.startTime : 0;
  const et =
    Number.isFinite(line.endTime) && line.endTime > st
      ? line.endTime
      : st + Math.max(0.3, words.length * 0.25);
  return distributeSpanAcrossWords(words, st, et);
}

/**
 * Distribute `[spanStart, spanEnd]` across `words` proportionally to `(w.length + 1)`.
 * Returns newly created syllables with `unc: false, isFallback: false`.
 */
function distributeSpanAcrossWords(words, spanStart, spanEnd) {
  const m = words.length;
  if (m === 0) return [];
  const start = Math.max(0, spanStart);
  const end = Math.max(start + 0.01 * m, spanEnd);
  const span = end - start;
  const totalWeight = words.reduce((acc, w) => acc + w.length + 1, 0);
  const out = new Array(m);
  let cum = 0;
  let prevEnd = round3(start);
  for (let i = 0; i < m; i++) {
    const w = words[i];
    const s0 = i === 0 ? prevEnd : prevEnd;
    cum += w.length + 1;
    let s1 =
      i === m - 1
        ? round3(end)
        : round3(start + (span * cum) / totalWeight);
    if (s1 <= s0) {
      s1 = round3(s0 + Math.min(0.01, Math.max(0.001, (end - s0) / (m - i))));
    }
    out[i] = {
      text: w,
      startTime: s0,
      endTime: s1,
      durationCs: Math.max(5, Math.round((s1 - s0) * 100)),
      unc: false,
      isFallback: false,
    };
    prevEnd = s1;
  }
  return out;
}

/**
 * Re-distribute `[spanStart, spanEnd]` across an existing list of syllable templates
 * where each item `{ text, preserveFrom }` either preserves metadata from an unchanged
 * LCS-matched word or is an edited/inserted word (`unc: false, isFallback: false`).
 */
function distributeSpanAcrossEntries(entries, spanStart, spanEnd) {
  const m = entries.length;
  if (m === 0) return [];
  const start = Math.max(0, spanStart);
  const end = Math.max(start + 0.01 * m, spanEnd);
  const span = end - start;
  const totalWeight = entries.reduce((acc, e) => acc + e.text.length + 1, 0);
  const out = new Array(m);
  let cum = 0;
  let prevEnd = round3(start);
  for (let i = 0; i < m; i++) {
    const entry = entries[i];
    const s0 = prevEnd;
    cum += entry.text.length + 1;
    let s1 =
      i === m - 1
        ? round3(end)
        : round3(start + (span * cum) / totalWeight);
    if (s1 <= s0) {
      s1 = round3(s0 + Math.min(0.01, Math.max(0.001, (end - s0) / (m - i))));
    }
    if (entry.preserveFrom) {
      const cloned = cloneSyllable(entry.preserveFrom, entry.text);
      cloned.startTime = s0;
      cloned.endTime = s1;
      cloned.durationCs = calcDurationCs(s0, s1);
      out[i] = cloned;
    } else {
      out[i] = {
        text: entry.text,
        startTime: s0,
        endTime: s1,
        durationCs: calcDurationCs(s0, s1),
        unc: false,
        isFallback: false,
      };
    }
    prevEnd = s1;
  }
  return out;
}

/**
 * Exact LCS index pairs using Uint16Array (for words) or Uint32Array (for lines).
 */
function computeLcsPairs(seqA, seqB, useUint32 = false) {
  const n = seqA.length;
  const m = seqB.length;
  if (n === 0 || m === 0) return [];
  const cols = m + 1;
  const dp =
    useUint32 || n > 65534 || m > 65534
      ? new Uint32Array((n + 1) * cols)
      : new Uint16Array((n + 1) * cols);

  for (let i = n - 1; i >= 0; i--) {
    const rowOff = i * cols;
    const nextRowOff = (i + 1) * cols;
    const aVal = seqA[i];
    for (let j = m - 1; j >= 0; j--) {
      if (aVal === seqB[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (seqA[i] === seqB[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

/**
 * Recompute `uncCount` and `lineConfidence` summary fields on a line (immutable).
 */
export function recomputeLineUncSummary(line) {
  if (!line || typeof line !== "object") return line;
  const sylls = Array.isArray(line.syllables) ? line.syllables : [];
  let uncCount = 0;
  let confSum = 0;
  let confCount = 0;
  for (let i = 0; i < sylls.length; i++) {
    const s = sylls[i];
    if (!s) continue;
    if (s.unc) uncCount++;
    if (typeof s.confidence === "number" && Number.isFinite(s.confidence)) {
      confSum += s.confidence;
      confCount++;
    }
  }
  const out = { ...line, uncCount };
  if (confCount > 0) {
    out.lineConfidence = Number((confSum / confCount).toFixed(3));
  } else {
    delete out.lineConfidence;
  }
  return out;
}

/**
 * Level 2: Word-level LCS edit on a single line.
 *
 * Preserves exact timestamps and metadata (`confidence`, `logProb`, `unc`,
 * `isFallback`, `onsetClass`, `beatSnapped`, `isRecovered`, `phoneticText`) on
 * every unchanged LCS-matched word, while setting `unc: false, isFallback: false`
 * on edited or inserted words.
 *
 * @param {object} oldLine
 * @param {string} newText
 * @param {object} [ctx] Optional context: `{ prevLineEnd, nextLineStart, end }`
 * @returns {object|null} New updated line object, or `null` if `newText` is empty.
 */
export function editLineWordsLcs(oldLine, newText, ctx = {}) {
  if (!oldLine || typeof oldLine !== "object") return null;
  const newWords = tokenizeLineText(newText);
  if (newWords.length === 0) return null;

  const timed = isLineTimed(oldLine);
  if (!timed) {
    const untimedSylls = newWords.map((w) => ({
      text: w,
      startTime: 0,
      endTime: 0,
      durationCs: 0,
      unc: false,
      isFallback: false,
    }));
    return recomputeLineUncSummary({
      ...oldLine,
      text: newWords.join(" "),
      startTime: 0,
      endTime: 0,
      hasTiming: false,
      syllables: untimedSylls,
    });
  }

  const oldSylls = getLineSyllables(oldLine);
  const oldNorms = oldSylls.map((s) => normWord(s.text));
  const newNorms = newWords.map((w) => normWord(w));

  // Fast path: identical normalized word sequence (only whitespace or case changed)
  if (
    oldSylls.length === newWords.length &&
    oldNorms.every((nw, idx) => nw === newNorms[idx])
  ) {
    const clonedSylls = oldSylls.map((s, idx) => cloneSyllable(s, newWords[idx]));
    return recomputeLineUncSummary({
      ...oldLine,
      text: newWords.join(" "),
      startTime: clonedSylls[0].startTime,
      endTime: clonedSylls[clonedSylls.length - 1].endTime,
      hasTiming: true,
      syllables: clonedSylls,
    });
  }

  // Build alternating gap / anchor hunks from word-level LCS
  const lcsPairs = computeLcsPairs(oldNorms, newNorms, false);
  const sentinels = lcsPairs.concat([[oldSylls.length, newWords.length]]);
  const hunks = [];
  let prevOi = 0;
  let prevNi = 0;

  for (const [oi, ni] of sentinels) {
    if (oi > prevOi || ni > prevNi) {
      hunks.push({
        a: prevOi,
        b: oi,
        n: newWords.slice(prevNi, ni),
        anchor: false,
      });
    }
    if (oi < oldSylls.length) {
      hunks.push({
        a: oi,
        b: oi + 1,
        n: [newWords[ni]],
        anchor: true,
      });
    }
    prevOi = oi + 1;
    prevNi = ni + 1;
  }

  const prevLineEnd =
    Number.isFinite(ctx.prevLineEnd) && ctx.prevLineEnd >= 0
      ? ctx.prevLineEnd
      : 0;
  const nextLineStart =
    Number.isFinite(ctx.nextLineStart) && ctx.nextLineStart > 0
      ? ctx.nextLineStart
      : null;
  const lineEndHint =
    Number.isFinite(ctx.end) && ctx.end > 0
      ? ctx.end
      : Number.isFinite(oldLine.endTime) && oldLine.endTime > 0
        ? oldLine.endTime
        : null;

  const result = [];
  let pendingLeadingInsert = null;

  const MIN_INSERT_DUR = 0.06;
  const DEFAULT_BORROW_PER_WORD = 0.22;

  for (let hi = 0; hi < hunks.length; hi++) {
    const hunk = hunks[hi];
    const oldCount = hunk.b - hunk.a;
    const newCount = hunk.n.length;

    // Pure deletion
    if (newCount === 0) continue;

    // Exact LCS anchor (unchanged word)
    if (hunk.anchor && oldCount === 1 && newCount === 1) {
      const matched = cloneSyllable(oldSylls[hunk.a], hunk.n[0]);
      if (pendingLeadingInsert) {
        const insWords = pendingLeadingInsert;
        pendingLeadingInsert = null;
        const avail = matched.startTime - prevLineEnd;
        const minNeeded = MIN_INSERT_DUR * insWords.length;
        if (avail >= minNeeded) {
          const take = Math.min(
            avail,
            Math.max(minNeeded, DEFAULT_BORROW_PER_WORD * insWords.length)
          );
          const insStart = round3(Math.max(prevLineEnd, matched.startTime - take));
          result.push(
            ...distributeSpanAcrossWords(insWords, insStart, matched.startTime)
          );
          result.push(matched);
        } else {
          // No gap before first word: split first word proportionally while preserving its metadata
          const spanEnd = Math.max(
            matched.endTime,
            matched.startTime + 0.08 * (insWords.length + 1)
          );
          const entries = insWords
            .map((w) => ({ text: w, preserveFrom: null }))
            .concat([{ text: matched.text, preserveFrom: oldSylls[hunk.a] }]);
          result.push(
            ...distributeSpanAcrossEntries(entries, matched.startTime, spanEnd)
          );
        }
      } else {
        result.push(matched);
      }
      continue;
    }

    // Pure insertion (`a === b`, `newCount > 0`)
    if (oldCount === 0) {
      const hasPrev = result.length > 0;
      const nextOld = hunk.b < oldSylls.length ? oldSylls[hunk.b] : null;
      const hasNext = nextOld !== null && isSyllableTimed(nextOld);

      if (hasPrev && hasNext) {
        const prevSyll = result[result.length - 1];
        const gapStart = prevSyll.endTime;
        const gapEnd = nextOld.startTime;
        const gap = gapEnd - gapStart;
        const minNeeded = MIN_INSERT_DUR * newCount;

        if (gap >= minNeeded) {
          // Borrow neighbor gap cleanly without touching adjacent words
          result.push(...distributeSpanAcrossWords(hunk.n, gapStart, gapEnd));
        } else {
          // Gap too small: split adjacent previous word proportionally by `(w.length + 1)`
          const prevPopped = result.pop();
          const prevOrig =
            hunk.a > 0 && normWord(oldSylls[hunk.a - 1].text) === normWord(prevPopped.text)
              ? oldSylls[hunk.a - 1]
              : prevPopped;
          const combinedStart = prevPopped.startTime;
          const combinedEnd = Math.max(
            gapEnd,
            prevPopped.endTime,
            combinedStart + 0.05 * (newCount + 1)
          );
          const entries = [{ text: prevPopped.text, preserveFrom: prevOrig }].concat(
            hunk.n.map((w) => ({ text: w, preserveFrom: null }))
          );
          result.push(
            ...distributeSpanAcrossEntries(entries, combinedStart, combinedEnd)
          );
        }
      } else if (!hasPrev && hasNext) {
        // Insertion before the very first word: resolve when the next word/hunk arrives
        pendingLeadingInsert = pendingLeadingInsert
          ? pendingLeadingInsert.concat(hunk.n)
          : hunk.n.slice();
      } else if (hasPrev && !hasNext) {
        // Insertion after the very last word
        const prevSyll = result[result.length - 1];
        const upperLimit =
          nextLineStart !== null && nextLineStart > prevSyll.endTime
            ? nextLineStart
            : lineEndHint !== null && lineEndHint > prevSyll.endTime
              ? lineEndHint
              : null;
        const avail =
          upperLimit !== null ? upperLimit - prevSyll.endTime : Infinity;
        const minNeeded = MIN_INSERT_DUR * newCount;

        if (avail >= minNeeded) {
          const take = Number.isFinite(avail)
            ? Math.min(
                avail,
                Math.max(minNeeded, DEFAULT_BORROW_PER_WORD * newCount)
              )
            : DEFAULT_BORROW_PER_WORD * newCount;
          const insEnd = round3(prevSyll.endTime + take);
          result.push(
            ...distributeSpanAcrossWords(hunk.n, prevSyll.endTime, insEnd)
          );
        } else {
          // Tight against next line: split the last word proportionally
          const prevPopped = result.pop();
          const prevOrig =
            hunk.a > 0 && normWord(oldSylls[hunk.a - 1].text) === normWord(prevPopped.text)
              ? oldSylls[hunk.a - 1]
              : prevPopped;
          const combinedEnd = Math.max(
            upperLimit ?? prevPopped.endTime,
            prevPopped.endTime
          );
          const entries = [{ text: prevPopped.text, preserveFrom: prevOrig }].concat(
            hunk.n.map((w) => ({ text: w, preserveFrom: null }))
          );
          result.push(
            ...distributeSpanAcrossEntries(entries, prevPopped.startTime, combinedEnd)
          );
        }
      } else {
        // Fallback: no timed neighbor found (e.g., all old words deleted)
        const baseStart = Number.isFinite(oldLine.startTime)
          ? oldLine.startTime
          : 0;
        const baseEnd = Math.max(
          baseStart + 0.08 * newCount,
          Number.isFinite(oldLine.endTime) ? oldLine.endTime : baseStart + 0.3 * newCount
        );
        result.push(...distributeSpanAcrossWords(hunk.n, baseStart, baseEnd));
      }
      continue;
    }

    // Modified / substituted / split / merged hunk (`oldCount > 0 && newCount > 0`)
    const hunkWords = pendingLeadingInsert
      ? pendingLeadingInsert.concat(hunk.n)
      : hunk.n;
    pendingLeadingInsert = null;

    const firstOld = oldSylls[hunk.a];
    const lastOld = oldSylls[hunk.b - 1];

    // Equal count 1-to-1 substitution (edited word text, same word count)
    if (oldCount === hunkWords.length) {
      for (let k = 0; k < oldCount; k++) {
        const src = oldSylls[hunk.a + k];
        const s0 = Number.isFinite(src.startTime) ? src.startTime : 0;
        const s1 = Number.isFinite(src.endTime)
          ? Math.max(s0 + 0.05, src.endTime)
          : s0 + 0.2;
        result.push({
          text: hunkWords[k],
          startTime: round3(s0),
          endTime: round3(s1),
          durationCs: Number.isFinite(src.durationCs)
            ? src.durationCs
            : calcDurationCs(s0, s1),
          unc: false,
          isFallback: false,
        });
      }
      continue;
    }

    // Proportional distribution across modified / split / merged hunk
    const spanStart = Number.isFinite(firstOld.startTime)
      ? firstOld.startTime
      : Number.isFinite(oldLine.startTime)
        ? oldLine.startTime
        : 0;

    let spanEnd;
    if (
      Number.isFinite(lastOld.endTime) &&
      Number.isFinite(lastOld.startTime) &&
      lastOld.endTime > lastOld.startTime + 0.03
    ) {
      spanEnd = lastOld.endTime;
    } else if (hunk.b < oldSylls.length && isSyllableTimed(oldSylls[hunk.b])) {
      spanEnd = oldSylls[hunk.b].startTime;
    } else if (lineEndHint !== null && lineEndHint > spanStart) {
      spanEnd = lineEndHint;
    } else {
      spanEnd = (Number.isFinite(lastOld.startTime) ? lastOld.startTime : spanStart) + 0.5;
    }

    const minSpan = 0.08 * hunkWords.length;
    if (spanEnd - spanStart < minSpan) {
      const upperBound =
        hunk.b < oldSylls.length && isSyllableTimed(oldSylls[hunk.b])
          ? oldSylls[hunk.b].startTime
          : nextLineStart !== null && nextLineStart > spanStart
            ? nextLineStart
            : Infinity;
      const desiredEnd = spanStart + minSpan;
      spanEnd = Number.isFinite(upperBound)
        ? Math.max(spanEnd, Math.min(upperBound, desiredEnd))
        : desiredEnd;
    }

    result.push(...distributeSpanAcrossWords(hunkWords, spanStart, spanEnd));
  }

  // Handle any leftover pending leading insert (if all old words were deleted)
  if (pendingLeadingInsert && pendingLeadingInsert.length > 0) {
    const baseStart = Number.isFinite(oldLine.startTime) ? oldLine.startTime : 0;
    const baseEnd = Math.max(
      baseStart + 0.08 * pendingLeadingInsert.length,
      Number.isFinite(oldLine.endTime)
        ? oldLine.endTime
        : baseStart + 0.25 * pendingLeadingInsert.length
    );
    result.push(
      ...distributeSpanAcrossWords(pendingLeadingInsert, baseStart, baseEnd)
    );
  }

  if (result.length === 0) return null;

  return recomputeLineUncSummary({
    ...oldLine,
    text: result.map((s) => s.text).join(" "),
    startTime: result[0].startTime,
    endTime: result[result.length - 1].endTime,
    hasTiming: true,
    syllables: result,
  });
}

function wordSimilarity(lineA, lineB) {
  const wordsA = getLineSyllables(lineA).map((s) => normWordLoose(s.text));
  const wordsB = getLineSyllables(lineB).map((s) => normWordLoose(s.text));
  const denom = Math.max(wordsA.length, wordsB.length, 1);
  if (wordsA.length === 0 || wordsB.length === 0) return 0;
  return computeLcsPairs(wordsA, wordsB, false).length / denom;
}

/**
 * Word-stream LCS reconciliation for multi-line gaps (1->N auto-wrap/split,
 * N->1 merge, bulk reflow with punctuation stripping or simultaneous word edits).
 * Preserves exact word timestamps & metadata on every matched word across split
 * or merged line boundaries while leaving genuinely unrelated new lines untimed.
 */
function reconcileGapWordStream(oldSlice, newSlice, startOldIdx, safeOld, endOldIdx) {
  const oldStream = [];
  for (let relOi = 0; relOi < oldSlice.length; relOi++) {
    const oldLine = oldSlice[relOi];
    if (!isLineTimed(oldLine)) continue;
    const sylls = getLineSyllables(oldLine);
    const absOi = startOldIdx + relOi;
    for (let wi = 0; wi < sylls.length; wi++) {
      const sy = sylls[wi];
      if (!isSyllableTimed(sy)) continue;
      oldStream.push({
        text: sy.text,
        norm: normWordLoose(sy.text),
        syl: sy,
        relOi,
        absOi,
        oldLine,
        wi,
        lineLen: sylls.length,
      });
    }
  }

  if (oldStream.length === 0) {
    return newSlice.map((pl) => cloneFreshParsedLine(pl, 0));
  }

  const newStream = [];
  const newLineRanges = new Array(newSlice.length);
  for (let li = 0; li < newSlice.length; li++) {
    const parsed = newSlice[li];
    const words = tokenizeLineText(
      parsed.text ||
        (Array.isArray(parsed.syllables)
          ? parsed.syllables.map((s) => s.text).join(" ")
          : "")
    );
    const vStart = newStream.length;
    for (let wi = 0; wi < words.length; wi++) {
      newStream.push({
        text: words[wi],
        norm: normWordLoose(words[wi]),
        li,
        wi,
      });
    }
    newLineRanges[li] = {
      vStart,
      vEnd: newStream.length - 1,
      count: words.length,
    };
  }

  if (newStream.length === 0 || oldStream.length * newStream.length > 4000000) {
    return null;
  }

  const oldNorms = oldStream.map((x) => x.norm);
  const newNorms = newStream.map((x) => x.norm);
  const pairs = computeLcsPairs(oldNorms, newNorms, true);
  if (pairs.length === 0) {
    return newSlice.map((pl) => cloneFreshParsedLine(pl, 0));
  }

  const newToOld = new Int32Array(newStream.length).fill(-1);
  const oldToNew = new Int32Array(oldStream.length).fill(-1);
  for (let p = 0; p < pairs.length; p++) {
    const [u, v] = pairs[p];
    newToOld[v] = u;
    oldToNew[u] = v;
  }

  const qualified = new Array(newSlice.length).fill(false);
  for (let li = 0; li < newSlice.length; li++) {
    const { vStart, vEnd, count } = newLineRanges[li];
    if (count === 0) continue;
    const matchedVs = [];
    for (let v = vStart; v <= vEnd; v++) {
      if (newToOld[v] >= 0) matchedVs.push(v);
    }
    const matchedCount = matchedVs.length;
    if (matchedCount === 0) continue;

    const uMin = newToOld[matchedVs[0]];
    const uMax = newToOld[matchedVs[matchedCount - 1]];
    const uSpan = uMax - uMin + 1;
    const ratio = matchedCount / count;
    const isAdjacentInOld =
      (uMin > 0 && oldToNew[uMin - 1] >= 0) ||
      (uMax + 1 < oldStream.length && oldToNew[uMax + 1] >= 0);

    if (count === 1) {
      qualified[li] = oldStream[uMin].lineLen === 1 || isAdjacentInOld;
    } else if (ratio >= 0.5) {
      qualified[li] =
        matchedCount >= 2 || oldStream[uMin].lineLen <= 2 || isAdjacentInOld;
    } else if (matchedCount >= 2 && ratio >= 0.34 && uSpan <= count + 2) {
      qualified[li] = true;
    }
  }

  // Release any accidental oldStream matches claimed by unqualified lines
  for (let li = 0; li < newSlice.length; li++) {
    if (qualified[li]) continue;
    const { vStart, vEnd } = newLineRanges[li];
    for (let v = vStart; v <= vEnd; v++) {
      const u = newToOld[v];
      if (u >= 0) {
        newToOld[v] = -1;
        oldToNew[u] = -1;
      }
    }
  }

  const MIN_INSERT_DUR = 0.06;
  const DEFAULT_BORROW_PER_WORD = 0.22;

  let prevEmittedEnd =
    startOldIdx > 0 && isLineTimed(safeOld[startOldIdx - 1])
      ? safeOld[startOldIdx - 1].endTime
      : 0;
  const nextGapStart =
    endOldIdx < safeOld.length && isLineTimed(safeOld[endOldIdx])
      ? safeOld[endOldIdx].startTime
      : null;

  const findNextQualifiedStart = (afterLi) => {
    for (let li2 = afterLi + 1; li2 < newSlice.length; li2++) {
      if (!qualified[li2]) continue;
      const r2 = newLineRanges[li2];
      for (let v2 = r2.vStart; v2 <= r2.vEnd; v2++) {
        if (newToOld[v2] >= 0) {
          return oldStream[newToOld[v2]].syl.startTime;
        }
      }
    }
    return nextGapStart;
  };

  const usedForceSignalOldAbs = new Set();
  const outLines = [];

  for (let li = 0; li < newSlice.length; li++) {
    const parsed = newSlice[li];
    if (!qualified[li]) {
      outLines.push(cloneFreshParsedLine(parsed, 0));
      continue;
    }

    const { vStart, vEnd } = newLineRanges[li];
    const anchorsInLine = [];
    const matchedOldLines = new Set();
    for (let v = vStart; v <= vEnd; v++) {
      if (newToOld[v] >= 0) {
        anchorsInLine.push(v);
        matchedOldLines.add(oldStream[newToOld[v]].absOi);
      }
    }
    const primaryOldAbsOi = oldStream[newToOld[anchorsInLine[0]]].absOi;
    const primaryOldLine = safeOld[primaryOldAbsOi];
    const lineNextBound = findNextQualifiedStart(li);

    const lineSylls = [];
    let v = vStart;
    while (v <= vEnd) {
      if (newToOld[v] >= 0) {
        lineSylls.push(cloneSyllable(oldStream[newToOld[v]].syl, newStream[v].text));
        v++;
        continue;
      }

      const vRunStart = v;
      while (v <= vEnd && newToOld[v] < 0) v++;
      const vRunEnd = v - 1;
      const runWords = [];
      for (let rv = vRunStart; rv <= vRunEnd; rv++) runWords.push(newStream[rv].text);
      const runLen = runWords.length;

      const hasLeft = vRunStart > vStart && newToOld[vRunStart - 1] >= 0;
      const hasRight = vRunEnd < vEnd && newToOld[vRunEnd + 1] >= 0;

      if (hasLeft && hasRight) {
        const leftU = newToOld[vRunStart - 1];
        const rightU = newToOld[vRunEnd + 1];
        const unmappedOld = [];
        for (let u = leftU + 1; u < rightU; u++) {
          if (oldToNew[u] < 0) unmappedOld.push(oldStream[u]);
        }

        if (unmappedOld.length === runLen) {
          for (let k = 0; k < runLen; k++) {
            const src = unmappedOld[k].syl;
            const s0 = Number.isFinite(src.startTime) ? src.startTime : 0;
            const s1 = Number.isFinite(src.endTime)
              ? Math.max(s0 + 0.05, src.endTime)
              : s0 + 0.2;
            lineSylls.push({
              text: runWords[k],
              startTime: round3(s0),
              endTime: round3(s1),
              durationCs: Number.isFinite(src.durationCs)
                ? src.durationCs
                : calcDurationCs(s0, s1),
              unc: false,
              isFallback: false,
            });
          }
        } else if (unmappedOld.length > 0) {
          const spanStart = unmappedOld[0].syl.startTime;
          const spanEnd = Math.max(
            spanStart + 0.05 * runLen,
            unmappedOld[unmappedOld.length - 1].syl.endTime
          );
          lineSylls.push(...distributeSpanAcrossWords(runWords, spanStart, spanEnd));
        } else {
          const prevSyll = lineSylls[lineSylls.length - 1];
          const nextSyl = oldStream[rightU].syl;
          const gapStart = prevSyll.endTime;
          const gapEnd = nextSyl.startTime;
          if (gapEnd - gapStart >= MIN_INSERT_DUR * runLen) {
            lineSylls.push(...distributeSpanAcrossWords(runWords, gapStart, gapEnd));
          } else {
            const popped = lineSylls.pop();
            const entries = [{ text: popped.text, preserveFrom: oldStream[leftU].syl }].concat(
              runWords.map((w) => ({ text: w, preserveFrom: null }))
            );
            const combinedEnd = Math.max(
              gapEnd,
              popped.endTime,
              popped.startTime + 0.05 * (runLen + 1)
            );
            lineSylls.push(
              ...distributeSpanAcrossEntries(entries, popped.startTime, combinedEnd)
            );
          }
        }
      } else if (!hasLeft && hasRight) {
        const rightU = newToOld[vRunEnd + 1];
        const rightSyl = oldStream[rightU].syl;
        const unmappedBefore = [];
        for (let u = rightU - 1; u >= 0; u--) {
          if (oldToNew[u] >= 0) break;
          if (!matchedOldLines.has(oldStream[u].absOi)) break;
          if (rightSyl.startTime - oldStream[u].syl.endTime > 1.5 && unmappedBefore.length === 0) {
            break;
          }
          unmappedBefore.unshift(oldStream[u]);
        }
        const useBefore =
          unmappedBefore.length > runLen
            ? unmappedBefore.slice(unmappedBefore.length - runLen)
            : unmappedBefore;

        if (useBefore.length === runLen) {
          for (let k = 0; k < runLen; k++) {
            const src = useBefore[k].syl;
            const s0 = Number.isFinite(src.startTime) ? src.startTime : 0;
            const s1 = Number.isFinite(src.endTime)
              ? Math.max(s0 + 0.05, src.endTime)
              : s0 + 0.2;
            lineSylls.push({
              text: runWords[k],
              startTime: round3(s0),
              endTime: round3(s1),
              durationCs: Number.isFinite(src.durationCs)
                ? src.durationCs
                : calcDurationCs(s0, s1),
              unc: false,
              isFallback: false,
            });
          }
        } else if (useBefore.length > 0) {
          const spanStart = Math.max(prevEmittedEnd, useBefore[0].syl.startTime);
          const spanEnd = Math.max(
            spanStart + 0.05 * runLen,
            useBefore[useBefore.length - 1].syl.endTime
          );
          lineSylls.push(...distributeSpanAcrossWords(runWords, spanStart, spanEnd));
        } else {
          const avail = rightSyl.startTime - prevEmittedEnd;
          const minNeeded = MIN_INSERT_DUR * runLen;
          if (avail >= minNeeded) {
            const take = Math.min(
              avail,
              Math.max(minNeeded, DEFAULT_BORROW_PER_WORD * runLen)
            );
            const insStart = round3(Math.max(prevEmittedEnd, rightSyl.startTime - take));
            lineSylls.push(...distributeSpanAcrossWords(runWords, insStart, rightSyl.startTime));
          } else {
            // Split right anchor proportionally while preserving its metadata
            const spanEnd = Math.max(
              rightSyl.endTime,
              rightSyl.startTime + 0.08 * (runLen + 1)
            );
            const entries = runWords
              .map((w) => ({ text: w, preserveFrom: null }))
              .concat([{ text: newStream[vRunEnd + 1].text, preserveFrom: rightSyl }]);
            lineSylls.push(...distributeSpanAcrossEntries(entries, rightSyl.startTime, spanEnd));
            v++; // right anchor already emitted inside entries
          }
        }
      } else if (hasLeft && !hasRight) {
        const leftU = newToOld[vRunStart - 1];
        const leftSyl = oldStream[leftU].syl;
        const unmappedAfter = [];
        for (let u = leftU + 1; u < oldStream.length; u++) {
          if (oldToNew[u] >= 0) break;
          if (!matchedOldLines.has(oldStream[u].absOi)) break;
          if (oldStream[u].syl.startTime - leftSyl.endTime > 1.5 && unmappedAfter.length === 0) {
            break;
          }
          unmappedAfter.push(oldStream[u]);
        }
        const useAfter =
          unmappedAfter.length > runLen ? unmappedAfter.slice(0, runLen) : unmappedAfter;

        if (useAfter.length === runLen) {
          for (let k = 0; k < runLen; k++) {
            const src = useAfter[k].syl;
            const s0 = Number.isFinite(src.startTime) ? src.startTime : 0;
            const s1 = Number.isFinite(src.endTime)
              ? Math.max(s0 + 0.05, src.endTime)
              : s0 + 0.2;
            lineSylls.push({
              text: runWords[k],
              startTime: round3(s0),
              endTime: round3(s1),
              durationCs: Number.isFinite(src.durationCs)
                ? src.durationCs
                : calcDurationCs(s0, s1),
              unc: false,
              isFallback: false,
            });
          }
        } else if (useAfter.length > 0) {
          const spanStart = useAfter[0].syl.startTime;
          const rawEnd = useAfter[useAfter.length - 1].syl.endTime;
          const spanEnd =
            lineNextBound !== null && lineNextBound > spanStart
              ? Math.min(rawEnd, lineNextBound)
              : rawEnd;
          lineSylls.push(
            ...distributeSpanAcrossWords(
              runWords,
              spanStart,
              Math.max(spanStart + 0.05 * runLen, spanEnd)
            )
          );
        } else {
          const prevSyll = lineSylls[lineSylls.length - 1];
          const upperLimit =
            lineNextBound !== null && lineNextBound > prevSyll.endTime
              ? lineNextBound
              : null;
          const avail = upperLimit !== null ? upperLimit - prevSyll.endTime : Infinity;
          const minNeeded = MIN_INSERT_DUR * runLen;
          if (avail >= minNeeded) {
            const take = Number.isFinite(avail)
              ? Math.min(avail, Math.max(minNeeded, DEFAULT_BORROW_PER_WORD * runLen))
              : DEFAULT_BORROW_PER_WORD * runLen;
            lineSylls.push(
              ...distributeSpanAcrossWords(runWords, prevSyll.endTime, round3(prevSyll.endTime + take))
            );
          } else {
            const popped = lineSylls.pop();
            const entries = [{ text: popped.text, preserveFrom: leftSyl }].concat(
              runWords.map((w) => ({ text: w, preserveFrom: null }))
            );
            const combinedEnd = Math.max(upperLimit ?? popped.endTime, popped.endTime);
            lineSylls.push(...distributeSpanAcrossEntries(entries, popped.startTime, combinedEnd));
          }
        }
      }
    }

    if (lineSylls.length === 0) {
      outLines.push(cloneFreshParsedLine(parsed, 0));
      continue;
    }

    const merged = {
      ...primaryOldLine,
      lineIndex: 0,
      role: parsed.role ?? primaryOldLine.role,
      text: lineSylls.map((s) => s.text).join(" "),
      startTime: lineSylls[0].startTime,
      endTime: lineSylls[lineSylls.length - 1].endTime,
      hasTiming: true,
      syllables: lineSylls,
    };
    if (parsed.actorName !== undefined) {
      merged.actorName = parsed.actorName;
    } else if (primaryOldLine.actorName !== undefined) {
      merged.actorName = primaryOldLine.actorName;
    }
    if (
      typeof primaryOldLine.forceSignal === "boolean" &&
      !usedForceSignalOldAbs.has(primaryOldAbsOi)
    ) {
      merged.forceSignal = primaryOldLine.forceSignal;
      usedForceSignalOldAbs.add(primaryOldAbsOi);
    } else {
      delete merged.forceSignal;
    }

    prevEmittedEnd = Math.max(prevEmittedEnd, merged.endTime);
    outLines.push(recomputeLineUncSummary(merged));
  }

  return outLines;
}

function cloneLinePreserveMeta(oldLine, parsedLine, lineIndex1Based) {
  const newWords = tokenizeLineText(
    parsedLine.text ||
      (Array.isArray(parsedLine.syllables)
        ? parsedLine.syllables.map((s) => s.text).join(" ")
        : "")
  );
  const oldSylls = getLineSyllables(oldLine);
  const sylls =
    oldSylls.length === newWords.length
      ? oldSylls.map((s, idx) => cloneSyllable(s, newWords[idx]))
      : oldSylls.map((s) => cloneSyllable(s));

  const out = {
    ...oldLine,
    lineIndex: lineIndex1Based,
    role: parsedLine.role ?? oldLine.role,
    text: sylls.map((s) => s.text).join(" "),
    syllables: sylls,
  };
  if (parsedLine.actorName !== undefined) {
    out.actorName = parsedLine.actorName;
  } else if (oldLine.actorName !== undefined) {
    out.actorName = oldLine.actorName;
  }
  if (typeof oldLine.forceSignal === "boolean") {
    out.forceSignal = oldLine.forceSignal;
  }
  return recomputeLineUncSummary(out);
}

function cloneFreshParsedLine(parsedLine, lineIndex1Based) {
  const sylls = Array.isArray(parsedLine.syllables)
    ? parsedLine.syllables.map((s) => cloneSyllable(s))
    : tokenizeLineText(parsedLine.text).map((w) => ({
        text: w,
        startTime: 0,
        endTime: 0,
        durationCs: 0,
      }));
  return recomputeLineUncSummary({
    ...parsedLine,
    lineIndex: lineIndex1Based,
    text: parsedLine.text || sylls.map((s) => s.text).join(" "),
    syllables: sylls,
  });
}

/**
 * Level 1: Line-level + gap-similarity LCS reconciliation across bulk lyric edits.
 *
 * Ports `lyrMerge` (`app.js:324-393`) while preserving all syllable & line metadata
 * (`confidence`, `logProb`, `unc`, `isFallback`, `onsetClass`, `beatSnapped`,
 * `isRecovered`, `phoneticText`, `forceSignal`, `actorName`, `beatLockRho`).
 *
 * @param {Array<object>} oldLines
 * @param {Array<object>} parsedLines
 * @returns {Array<object>} Reconciled lines array (1-based `lineIndex`)
 */
export function reconcileLinesLcs(oldLines, parsedLines) {
  if (!Array.isArray(parsedLines) || parsedLines.length === 0) return [];
  const safeOld = Array.isArray(oldLines) ? oldLines : [];
  const hasAnyTimed = safeOld.some(isLineTimed);
  if (safeOld.length === 0 || !hasAnyTimed) {
    return parsedLines.map((pl, idx) => cloneFreshParsedLine(pl, idx + 1));
  }

  const oldKeys = safeOld.map(normLineKey);
  const newKeys = parsedLines.map(normLineKey);
  let anchors = computeLcsPairs(oldKeys, newKeys, true);

  // Dissolve misleading duplicate-line anchors when a line ending/starting with a
  // repeated phrase is split (e.g. ["Ôi tình yêu sợ quá đi thôi", "Sợ quá đi thôi"]
  // -> ["Ôi tình yêu", "Sợ quá đi thôi", "Sợ quá đi thôi"]).
  // Without dissolving that stolen anchor, line-level LCS pins old[1] onto new[1],
  // discarding old[0]'s suffix timing and leaving new[2] untimed (0.00-0.00).
  const countGapWords = (arr, lo, hi) => {
    let total = 0;
    for (let idx = lo; idx < hi; idx++) {
      const ln = arr[idx];
      if (!ln) continue;
      if (Array.isArray(ln.syllables) && ln.syllables.length > 0) {
        total += ln.syllables.length;
      } else {
        total += tokenizeLineText(ln.text).length;
      }
    }
    return total;
  };
  let dissolvedAny = true;
  let dissolveGuard = 0;
  while (dissolvedAny && anchors.length > 0 && dissolveGuard < 32) {
    dissolvedAny = false;
    dissolveGuard++;
    const nextAnchors = [];
    for (let a = 0; a < anchors.length; a++) {
      const [oi, ni] = anchors[a];
      const leftOld = a > 0 ? anchors[a - 1][0] + 1 : 0;
      const leftNew = a > 0 ? anchors[a - 1][1] + 1 : 0;
      const rightOld = a + 1 < anchors.length ? anchors[a + 1][0] : safeOld.length;
      const rightNew = a + 1 < anchors.length ? anchors[a + 1][1] : parsedLines.length;

      const oldBefore = countGapWords(safeOld, leftOld, oi);
      const newBefore = countGapWords(parsedLines, leftNew, ni);
      const oldAfter = countGapWords(safeOld, oi + 1, rightOld);
      const newAfter = countGapWords(parsedLines, ni + 1, rightNew);

      const leftSurplusRightDeficit = oldBefore > newBefore && oldAfter < newAfter;
      const leftDeficitRightSurplus = oldBefore < newBefore && oldAfter > newAfter;
      let shouldDissolve = false;

      if (leftSurplusRightDeficit || leftDeficitRightSurplus) {
        const aKey = oldKeys[oi];
        if (aKey) {
          const checkOverlap = (keysArr, lo, hi) => {
            for (let idx = lo; idx < hi; idx++) {
              const k = keysArr[idx];
              if (!k) continue;
              if (k === aKey || k.includes(aKey) || aKey.includes(k)) return true;
            }
            return false;
          };
          if (leftSurplusRightDeficit) {
            shouldDissolve =
              checkOverlap(oldKeys, leftOld, oi) || checkOverlap(newKeys, ni + 1, rightNew);
          } else {
            shouldDissolve =
              checkOverlap(newKeys, leftNew, ni) || checkOverlap(oldKeys, oi + 1, rightOld);
          }
        }
      }

      if (shouldDissolve) {
        dissolvedAny = true;
      } else {
        nextAnchors.push(anchors[a]);
      }
    }
    anchors = nextAnchors;
  }

  const result = [];
  let prevOld = 0;
  let prevNew = 0;

  const getOldCtx = (oi) => ({
    prevLineEnd:
      oi > 0 && isLineTimed(safeOld[oi - 1]) ? safeOld[oi - 1].endTime : 0,
    nextLineStart:
      oi + 1 < safeOld.length && isLineTimed(safeOld[oi + 1])
        ? safeOld[oi + 1].startTime
        : null,
    end: isLineTimed(safeOld[oi]) ? safeOld[oi].endTime : null,
  });

  const processGap = (endOld, endNew) => {
    const oldGapCount = endOld - prevOld;
    const newGapCount = endNew - prevNew;
    if (newGapCount <= 0) return;

    // Multi-line gap (1->N split / auto-wrap, N->1 merge, bulk reflow):
    // align flattened word streams across the entire gap so wrapped lines NEVER drop timing.
    if (oldGapCount > 0 && (oldGapCount > 1 || newGapCount > 1)) {
      const reflowed = reconcileGapWordStream(
        safeOld.slice(prevOld, endOld),
        parsedLines.slice(prevNew, endNew),
        prevOld,
        safeOld,
        endOld
      );
      if (reflowed !== null) {
        for (const ln of reflowed) {
          result.push({ ...ln, lineIndex: result.length + 1 });
        }
        return;
      }
    }

    let scanOld = prevOld;
    for (let ni = prevNew; ni < endNew; ni++) {
      const parsed = parsedLines[ni];
      let matchOi = -1;
      for (let oi = scanOld; oi < endOld; oi++) {
        if (wordSimilarity(safeOld[oi], parsed) >= 0.5) {
          matchOi = oi;
          break;
        }
      }
      if (matchOi < 0) {
        result.push(cloneFreshParsedLine(parsed, result.length + 1));
        continue;
      }
      scanOld = matchOi + 1;
      const oldLine = safeOld[matchOi];
      const newText =
        parsed.text ||
        (Array.isArray(parsed.syllables)
          ? parsed.syllables.map((s) => s.text).join(" ")
          : "");
      const edited = editLineWordsLcs(oldLine, newText, getOldCtx(matchOi));
      if (!edited) {
        result.push(cloneFreshParsedLine(parsed, result.length + 1));
        continue;
      }
      const merged = {
        ...edited,
        lineIndex: result.length + 1,
        role: parsed.role ?? oldLine.role,
      };
      if (parsed.actorName !== undefined) {
        merged.actorName = parsed.actorName;
      } else if (oldLine.actorName !== undefined) {
        merged.actorName = oldLine.actorName;
      }
      if (typeof oldLine.forceSignal === "boolean") {
        merged.forceSignal = oldLine.forceSignal;
      }
      result.push(recomputeLineUncSummary(merged));
    }
  };

  for (const [oi, ni] of anchors) {
    processGap(oi, ni);
    result.push(
      cloneLinePreserveMeta(safeOld[oi], parsedLines[ni], result.length + 1)
    );
    prevOld = oi + 1;
    prevNew = ni + 1;
  }
  processGap(safeOld.length, parsedLines.length);

  return result;
}

/**
 * Split a lyric line at `splitWordIdx` (`1 <= splitWordIdx < syllables.length`)
 * while preserving timestamps and metadata on both halves.
 *
 * @param {object} line
 * @param {number} splitWordIdx
 * @param {object} [ctx] Optional `{ end, nextLineStart }`
 * @returns {[object, object]|null} Pair `[leftLine, rightLine]` or `null` if invalid.
 */
export function splitLinePreserveTiming(line, splitWordIdx, ctx = {}) {
  if (!line || typeof line !== "object") return null;
  const sylls = getLineSyllables(line);
  if (
    !Number.isInteger(splitWordIdx) ||
    splitWordIdx <= 0 ||
    splitWordIdx >= sylls.length
  ) {
    return null;
  }

  const timed = isLineTimed(line);
  let leftSylls = sylls.slice(0, splitWordIdx).map((s) => cloneSyllable(s));
  let rightSylls = sylls.slice(splitWordIdx).map((s) => cloneSyllable(s));

  if (!timed) {
    const zero = (s) => ({
      ...s,
      startTime: 0,
      endTime: 0,
      durationCs: 0,
    });
    leftSylls = leftSylls.map(zero);
    rightSylls = rightSylls.map(zero);
    const leftLine = recomputeLineUncSummary({
      ...line,
      text: leftSylls.map((s) => s.text).join(" "),
      startTime: 0,
      endTime: 0,
      hasTiming: false,
      syllables: leftSylls,
    });
    const rightLine = recomputeLineUncSummary({
      ...line,
      lineIndex: Number.isFinite(line.lineIndex) ? line.lineIndex + 1 : undefined,
      forceSignal: undefined,
      text: rightSylls.map((s) => s.text).join(" "),
      startTime: 0,
      endTime: 0,
      hasTiming: false,
      syllables: rightSylls,
    });
    if (rightLine.forceSignal === undefined) delete rightLine.forceSignal;
    return [leftLine, rightLine];
  }

  // Handle partially timed line (line-level start only, untimed right half)
  const rightHasTiming = rightSylls.some(isSyllableTimed);
  if (!rightHasTiming) {
    const lineStart = isSyllableTimed(leftSylls[0])
      ? leftSylls[0].startTime
      : Number.isFinite(line.startTime)
        ? line.startTime
        : 0;
    const totalWeight = sylls.reduce((acc, s) => acc + s.text.length + 1, 0);
    const leftWeight = leftSylls.reduce((acc, s) => acc + s.text.length + 1, 0);
    let lineEnd =
      Number.isFinite(ctx.end) && ctx.end > lineStart
        ? ctx.end
        : Number.isFinite(line.endTime) && line.endTime > lineStart
          ? line.endTime
          : lineStart + totalWeight * 0.28;
    const splitTime = round3(
      lineStart + ((lineEnd - lineStart) * leftWeight) / Math.max(1, totalWeight)
    );
    if (!leftSylls.every(isSyllableTimed)) {
      leftSylls = distributeSpanAcrossEntries(
        leftSylls.map((s) => ({ text: s.text, preserveFrom: s })),
        lineStart,
        splitTime
      );
    }
    rightSylls = distributeSpanAcrossEntries(
      rightSylls.map((s) => ({ text: s.text, preserveFrom: s })),
      splitTime,
      Math.max(splitTime + 0.08 * rightSylls.length, lineEnd)
    );
  }

  const leftLine = recomputeLineUncSummary({
    ...line,
    text: leftSylls.map((s) => s.text).join(" "),
    startTime: leftSylls[0].startTime,
    endTime: leftSylls[leftSylls.length - 1].endTime,
    hasTiming: true,
    syllables: leftSylls,
  });

  const rightLineBase = {
    ...line,
    text: rightSylls.map((s) => s.text).join(" "),
    startTime: rightSylls[0].startTime,
    endTime: rightSylls[rightSylls.length - 1].endTime,
    hasTiming: true,
    syllables: rightSylls,
  };
  if (Number.isFinite(line.lineIndex)) {
    rightLineBase.lineIndex = line.lineIndex + 1;
  }
  delete rightLineBase.forceSignal;

  return [leftLine, recomputeLineUncSummary(rightLineBase)];
}

/**
 * Merge two consecutive lyric lines (`lineA` followed by `lineB`) while
 * preserving word timestamps and metadata.
 *
 * @param {object} lineA
 * @param {object} lineB
 * @returns {object|null} Merged line object
 */
export function mergeNextPreserveTiming(lineA, lineB) {
  if (!lineA && !lineB) return null;
  if (!lineB) {
    return recomputeLineUncSummary({
      ...lineA,
      syllables: getLineSyllables(lineA).map((s) => cloneSyllable(s)),
    });
  }
  if (!lineA) {
    return recomputeLineUncSummary({
      ...lineB,
      syllables: getLineSyllables(lineB).map((s) => cloneSyllable(s)),
    });
  }

  const timedA = isLineTimed(lineA);
  const timedB = isLineTimed(lineB);
  let syllsA = getLineSyllables(lineA).map((s) => cloneSyllable(s));
  let syllsB = getLineSyllables(lineB).map((s) => cloneSyllable(s));

  if (!timedA && !timedB) {
    const mergedSylls = syllsA.concat(syllsB).map((s) => ({
      ...s,
      startTime: 0,
      endTime: 0,
      durationCs: 0,
    }));
    return recomputeLineUncSummary({
      ...lineA,
      text: mergedSylls.map((s) => s.text).join(" "),
      startTime: 0,
      endTime: 0,
      hasTiming: false,
      syllables: mergedSylls,
    });
  }

  if (timedA && !timedB && syllsB.length > 0) {
    const baseStart =
      syllsA.length > 0
        ? syllsA[syllsA.length - 1].endTime
        : Number.isFinite(lineA.endTime)
          ? lineA.endTime
          : 0;
    const estDur = Math.max(0.12 * syllsB.length, 0.25);
    syllsB = distributeSpanAcrossEntries(
      syllsB.map((s) => ({ text: s.text, preserveFrom: null })),
      baseStart,
      baseStart + estDur
    );
  } else if (!timedA && timedB && syllsA.length > 0) {
    const baseEnd =
      syllsB.length > 0
        ? syllsB[0].startTime
        : Number.isFinite(lineB.startTime)
          ? lineB.startTime
          : 0;
    const estDur = Math.max(0.12 * syllsA.length, 0.25);
    const start = Math.max(0, baseEnd - estDur);
    syllsA = distributeSpanAcrossEntries(
      syllsA.map((s) => ({ text: s.text, preserveFrom: null })),
      start,
      Math.max(start + 0.05 * syllsA.length, baseEnd)
    );
  }

  const mergedSylls = syllsA.concat(syllsB);
  const startTime =
    mergedSylls.length > 0
      ? mergedSylls[0].startTime
      : Math.min(lineA.startTime || 0, lineB.startTime || 0);
  const endTime =
    mergedSylls.length > 0
      ? mergedSylls[mergedSylls.length - 1].endTime
      : Math.max(lineA.endTime || 0, lineB.endTime || 0);

  const merged = {
    ...lineA,
    text: mergedSylls.map((s) => s.text).join(" "),
    startTime,
    endTime,
    hasTiming: true,
    syllables: mergedSylls,
  };
  if (merged.beatLockRho === undefined && lineB.beatLockRho !== undefined) {
    merged.beatLockRho = lineB.beatLockRho;
  }
  return recomputeLineUncSummary(merged);
}
