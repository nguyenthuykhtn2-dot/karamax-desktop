// Pure Unicode / Vietnamese Smart-Case Utilities (reusable across renderer addons)

const FIRST_LETTER_RE = /\p{L}/u;
const ENGLISH_I_RE = /^[^a-zA-Z0-9\p{L}]*I(?:'(?:m|ll|ve|d))?[^a-zA-Z0-9\p{L}]*$/u;
const ROLE_PREFIX_RE = /^(\s*(?:\[[^\]]+\]\s*|(?:Nam|Nữ|Song\s*ca|Tốp\s*ca|Rap|Bè)\s*:\s*))/i;

export function extractLetters(word) {
  return String(word || "").replace(/[^\p{L}]/gu, "");
}

export function isAllCapsWord(word) {
  const letters = extractLetters(word);
  if (letters.length < 2) return false;
  return letters === letters.toLocaleUpperCase("vi") && letters !== letters.toLocaleLowerCase("vi");
}

export function isAllCapsLine(sylls) {
  if (!Array.isArray(sylls)) return false;
  const letterWords = sylls.map((s) => extractLetters(typeof s === "string" ? s : s?.text)).filter(Boolean);
  if (letterWords.length < 2) return false;
  return letterWords.every((w) => w === w.toLocaleUpperCase("vi") && w !== w.toLocaleLowerCase("vi"));
}

export function isTitleCaseWord(word) {
  const str = String(word || "");
  const m = str.match(FIRST_LETTER_RE);
  if (!m) return false;
  if (isAllCapsWord(str) || ENGLISH_I_RE.test(str)) return false;
  const ch = m[0];
  return ch === ch.toLocaleUpperCase("vi") && ch !== ch.toLocaleLowerCase("vi");
}

export function capitalizeFirstLetter(word) {
  const str = String(word || "");
  if (!str || isAllCapsWord(str)) return str;
  const idx = str.search(FIRST_LETTER_RE);
  if (idx < 0) return str;
  const ch = str[idx];
  const up = ch.toLocaleUpperCase("vi");
  return up === ch ? str : str.slice(0, idx) + up + str.slice(idx + 1);
}

export function lowercaseFirstLetter(word) {
  const str = String(word || "");
  if (!str || !isTitleCaseWord(str)) return str;
  const idx = str.search(FIRST_LETTER_RE);
  if (idx < 0) return str;
  const ch = str[idx];
  const lo = ch.toLocaleLowerCase("vi");
  return lo === ch ? str : str.slice(0, idx) + lo + str.slice(idx + 1);
}

export function applySyllableTextPatch(lines, mutations) {
  if (!Array.isArray(lines) || !mutations || mutations.size === 0) return null;
  let changed = false;
  const nextLines = lines.map((ln, lineIdx) => {
    const wordMap = mutations.get(lineIdx);
    if (!wordMap || !ln || !Array.isArray(ln.syllables)) return ln;
    let lineChanged = false;
    const nextSylls = ln.syllables.map((sy, wIdx) => {
      if (!wordMap.has(wIdx)) return sy;
      const nextWord = wordMap.get(wIdx);
      if (nextWord === sy.text) return sy;
      lineChanged = true;
      return { ...sy, text: nextWord };
    });
    if (!lineChanged) return ln;
    changed = true;
    return { ...ln, syllables: nextSylls, text: nextSylls.map((sy) => sy.text).join(" ") };
  });
  return changed ? nextLines : null;
}

export function setWordPatch(mutations, lineIdx, wordIdx, nextText) {
  if (!mutations.has(lineIdx)) mutations.set(lineIdx, new Map());
  mutations.get(lineIdx).set(wordIdx, nextText);
}

function normToken(w) {
  return String(w || "").toLocaleLowerCase("vi").replace(/[^\p{L}\p{N}]/gu, "");
}

function flattenWithOrigin(rawLines) {
  const flat = [];
  for (const raw of rawLines) {
    const m = String(raw || "").match(ROLE_PREFIX_RE);
    const body = m ? String(raw).slice(m[1].length) : String(raw || "");
    const words = body.trim().split(/\s+/).filter(Boolean);
    const allCaps = isAllCapsLine(words);
    words.forEach((w, idx) => {
      flat.push({ word: w, norm: normToken(w), wasStart: idx === 0, fromAllCaps: allCaps });
    });
  }
  return flat;
}

export function normalizeReflowedLineStrings(prevRawLines, nextRawLines) {
  const prevFlat = flattenWithOrigin(prevRawLines);
  const nextMeta = nextRawLines.map((raw) => {
    const m = String(raw || "").match(ROLE_PREFIX_RE);
    const prefix = m ? m[1] : "";
    const body = m ? String(raw).slice(prefix.length) : String(raw || "");
    const words = body.trim().split(/\s+/).filter(Boolean);
    return { raw: String(raw || ""), prefix, words, allCaps: isAllCapsLine(words) };
  });

  const nextFlatNorms = [];
  for (const item of nextMeta) {
    for (const w of item.words) nextFlatNorms.push(normToken(w));
  }

  const canMapExact =
    prevFlat.length === nextFlatNorms.length &&
    prevFlat.every((p, i) => p.norm === nextFlatNorms[i]);

  let cursor = 0;
  let anyChanged = false;
  const out = nextMeta.map((item) => {
    if (item.words.length === 0) return item.raw;
    const outWords = item.words.map((w, idx) => {
      const origin = canMapExact ? prevFlat[cursor] : null;
      cursor++;
      if (item.allCaps || origin?.fromAllCaps) return w;
      if (idx === 0) return capitalizeFirstLetter(w);
      if (origin && origin.wasStart) return lowercaseFirstLetter(w);
      return w;
    });
    const rebuilt = item.prefix + outWords.join(" ");
    if (rebuilt !== item.raw) anyChanged = true;
    return rebuilt;
  });

  return anyChanged ? out : null;
}

export function normalizeBulkSplitGroups(lines) {
  const out = lines.map((ln) => ({
    ...ln,
    syllables: Array.isArray(ln.syllables) ? ln.syllables.map((sy) => ({ ...sy })) : []
  }));
  let i = 0;
  while (i < out.length) {
    const gid = out[i]?.splitGroupId;
    const srcText = out[i]?.splitSourceText;
    if (!gid || typeof srcText !== "string" || !srcText.trim()) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < out.length && out[j]?.splitGroupId === gid && out[j]?.splitSourceText === srcText) j++;
    const srcLines = srcText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const curLines = out.slice(i, j).map((ln) => ln.text || "");
    const fixed = normalizeReflowedLineStrings(srcLines, curLines);
    if (fixed) {
      for (let k = 0; k < fixed.length; k++) {
        const words = fixed[k].trim().split(/\s+/).filter(Boolean);
        const target = out[i + k];
        if (target && words.length === target.syllables.length) {
          target.syllables = target.syllables.map((sy, wi) => ({ ...sy, text: words[wi] }));
          target.text = words.join(" ");
        }
      }
    }
    i = j;
  }
  return out;
}
