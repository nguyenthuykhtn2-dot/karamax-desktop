import { VOCALIZATION_FILLER_EXACT, exactLowerToken, isGarbledWhisperToken } from "../../shared/textGuards.mjs";
import { computeSemanticSplitRanges } from "../../shared/vietnameseLyricSplitter.mjs";
import { hasCjkText, tokenizeLyricWords } from "../local/subtitles.mjs";

var CJK_SPLIT_RE2 = /([\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF])/g;
function normalizeVi(str) {
  if (!str) return "";
  return str.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/đ/g, "d").replace(CJK_SPLIT_RE2, " $1 ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
var EN_CONTRACTIONS = {
  wanna: "want",
  gonna: "going",
  gotta: "got",
  tryna: "trying",
  lemme: "let",
  gimme: "give",
  kinda: "kind",
  outta: "out",
  cuz: "because",
  cause: "because",
  cos: "because",
  aint: "isnt",
  ya: "you",
  em: "them"
};
function normalizeEnglishSingingToken(w) {
  if (!w) return "";
  const s = w.toLowerCase().replace(/['’]/g, "");
  if (EN_CONTRACTIONS[s]) return EN_CONTRACTIONS[s];
  if (s.length >= 4 && s.endsWith("in")) return `${s}g`;
  return s;
}
function normalizedLevenshteinSim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  const maxLen = Math.max(m, n);
  if (maxLen === 0) return 1;
  if (Math.abs(m - n) > Math.ceil(maxLen * 0.55)) return 0;
  const dp = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return Math.max(0, 1 - dp[n] / maxLen);
}
var VI_ONSETS2 = [
  "ngh",
  "ng",
  "nh",
  "ch",
  "tr",
  "th",
  "ph",
  "kh",
  "gh",
  "gi",
  "qu",
  "b",
  "c",
  "d",
  "g",
  "h",
  "k",
  "l",
  "m",
  "n",
  "p",
  "r",
  "s",
  "t",
  "v",
  "x"
];
var ONSET_CONFUSABLES = {
  c: "k",
  q: "k",
  gh: "g",
  ngh: "ng",
  d: "z",
  gi: "z",
  r: "z",
  s: "x",
  tr: "ch"
};
function decomposeViSyllable(word) {
  const norm = normalizeVi(word).replace(/\s+/g, "");
  for (const onset of VI_ONSETS2) {
    if (norm.startsWith(onset) && norm.length > onset.length) {
      return { onset, rhyme: norm.slice(onset.length), norm };
    }
  }
  return { onset: "", rhyme: norm, norm };
}
function isViPhoneticCodaConfusion(r1, r2) {
  const splitRhyme = (r) => {
    let coda = "";
    let base = r;
    for (const c of ["ng", "nh", "ch", "m", "n", "p", "t", "c"]) {
      if (base.endsWith(c) && base.length > c.length) {
        coda = c;
        base = base.slice(0, -c.length);
        break;
      }
    }
    const codaClass = coda === "m" || coda === "n" || coda === "ng" || coda === "nh" ? "nasal" : coda === "p" || coda === "t" || coda === "c" || coda === "ch" ? "stop" : "open";
    const v = base[0] || "";
    const nucleus = v === "i" || v === "y" ? "I" : v === "e" ? "E" : v === "a" ? "A" : v === "o" ? "O" : v === "u" ? "U" : v;
    return { nucleus, codaClass };
  };
  const a = splitRhyme(r1);
  const b = splitRhyme(r2);
  return Boolean(a.nucleus && a.nucleus === b.nucleus && a.codaClass !== "open" && a.codaClass === b.codaClass);
}
function viSyllableSim(w1, w2) {
  const p1 = decomposeViSyllable(w1);
  const p2 = decomposeViSyllable(w2);
  if (!p1.norm || !p2.norm) return 0;
  if (p1.norm === p2.norm) return 1;
  const rhymeSim = normalizedLevenshteinSim(p1.rhyme, p2.rhyme);
  const o1 = ONSET_CONFUSABLES[p1.onset] || p1.onset;
  const o2 = ONSET_CONFUSABLES[p2.onset] || p2.onset;
  const onsetSim = p1.onset === p2.onset ? 1 : o1 === o2 ? 0.85 : normalizedLevenshteinSim(o1, o2);
  const codaBonus = isViPhoneticCodaConfusion(p1.rhyme, p2.rhyme) ? 0.18 : 0;
  return Number(Math.min(0.95, rhymeSim * 0.65 + onsetSim * 0.35 + codaBonus).toFixed(3));
}
function wordSimilarity(s1, s2) {
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (hasCjkText(s1) || hasCjkText(s2)) {
    return s1.trim() === s2.trim() ? 1 : 0;
  }
  const n1 = normalizeEnglishSingingToken(normalizeVi(s1));
  const n2 = normalizeEnglishSingingToken(normalizeVi(s2));
  if (!n1 || !n2) return 0;
  if (n1 === n2) return 1;
  const lev = normalizedLevenshteinSim(n1, n2);
  const viSim = viSyllableSim(s1, s2);
  return Math.max(lev, viSim);
}
function isVietnameseText(str) {
  return /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(str);
}
function extractSongMetadata(songHint) {
  const nfc = (songHint || "").normalize("NFC").trim();
  const cleanPromoNoise = (s) => s.replace(
    /\b(?:official\s+music\s+video|official\s+mv|official\s+video|official\s+lyric\s+video|lyric\s+video|mv\s+hd|full\s+hd|4k\s+uhd|1080p|720p|karaoke|remix\s+hot\s+trend|nh[ạa]c\s+tr[ẻe]\s+remix|b[ảa]n\s+hit\s+g[âa]y\s+nghi[ệe]n|nghe\s+l[àa]\s+d[íi]nh|hot\s+tik\s*tok|hot\s+trend|hot\s+hit|viral|vinahouse|nonstop|speed\s*up|slowed|reverb|lofi|dj\s+remix|remix|tiktok|tik\s*tok|master|full\s+beat|beat\s+chu[ẩa]n)\b/gi,
    " "
  ).replace(/\b20[12]\d\b/g, " ").replace(/\(\s*[-–—,.;:/]*\s*\)/g, " ").replace(/\s{2,}/g, " ").trim();
  const cleaned = nfc.replace(/\.(mp4|mkv|avi|mov|webm|mp3|wav|flac|m4a)$/i, "").replace(/^(?:\d{1,3}[._-]+|\d{2,3}\s+[-–—.]\s*|0\d\s+)\s*/, "").replace(/\[[^\]]*\]/g, " ").replace(
    /\((?:official|mv|music\s*video|lyric|lyrics|audio|hd|4k|1080p|karaoke|beat|remix|cover|live|hot(?:\s*(?:tik\s*tok|trend|hit|remix|song))?|viral|trend(?:ing)?|edm|vinahouse|nonstop|speed\s*up|slowed|reverb|lofi|version|ver\.?|prod\.?[^)]*|b[ảa]n\s+[^)]*|nh[ạa]c\s+[^)]*|peak\s+[^)]*|tik\s*tok[^)]*|\d+)[^)]*\)/gi,
    " "
  ).replace(/_1(?=\s*$)/g, "").replace(/_/g, " ").replace(/\s{2,}/g, " ").trim();
  const rawParts = cleaned.split(/\s+[-–—|/]\s+|\s*\|\s*/).map((p) => cleanPromoNoise(p)).filter(Boolean);
  if (rawParts.length >= 2) {
    return {
      title: rawParts[0],
      artist: rawParts[1],
      rawParts,
      nfc: cleanPromoNoise(cleaned)
    };
  }
  const singleTitle = rawParts[0] || cleanPromoNoise(cleaned) || cleaned;
  return {
    title: singleTitle,
    artist: "",
    rawParts: singleTitle ? [singleTitle] : [],
    nfc: singleTitle
  };
}
function buildTitlePrefixQueries(title) {
  const words = (title || "").trim().split(/\s+/).filter(Boolean);
  const queries = [];
  if (words.length === 0) return queries;
  queries.push(words.join(" "));
  if (words.length >= 5) queries.push(words.slice(0, 4).join(" "));
  if (words.length >= 4) queries.push(words.slice(0, 3).join(" "));
  if (words.length >= 3) queries.push(words.slice(0, 2).join(" "));
  return [...new Set(queries)];
}
function stripLrcTimestamps(text) {
  if (!text) return "";
  return text.split(/\r?\n/).map(
    (line) => line.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, " ").replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, " ").replace(/^\[[a-z]+:.*\]$/i, "").trim()
  ).filter((line) => line.length > 0 && !isMetadataCreditLine(line)).join("\n");
}
function normalizeForLyricCompare(str) {
  const cleaned = stripLrcTimestamps(str);
  return tokenizeLyricWords(normalizeVi(cleaned)).map(
    (tok) => tok === "anh" || tok === "em" ? "_p_" : tok
  );
}
function buildBigramSet(tokens) {
  const set = /* @__PURE__ */ new Set();
  for (let i = 0; i < tokens.length - 1; i++) {
    set.add(`${tokens[i]} ${tokens[i + 1]}`);
  }
  return set;
}
function tokenOverlapRatio(a, b) {
  const ta = new Set(tokenizeLyricWords(normalizeVi(stripLrcTimestamps(a))));
  const tb = new Set(tokenizeLyricWords(normalizeVi(stripLrcTimestamps(b))));
  if (ta.size === 0 || tb.size === 0) return 0;
  let overlap = 0;
  for (const tok of ta) {
    if (tb.has(tok)) overlap++;
  }
  return overlap / Math.min(ta.size, tb.size);
}
function computeLyricMatchMetrics(whisperText, candidateText) {
  const wToks = normalizeForLyricCompare(whisperText);
  const cToks = normalizeForLyricCompare(candidateText);
  if (wToks.length === 0 || cToks.length === 0) {
    return {
      unigramF1: 0,
      unigramMinOverlap: 0,
      bigramF1: 0,
      bigramMinOverlap: 0,
      whisperBigramRecall: 0,
      sharedBigramCount: 0
    };
  }
  const wUni = new Set(wToks);
  const cUni = new Set(cToks);
  let uniShared = 0;
  for (const t of wUni) {
    if (cUni.has(t)) uniShared++;
  }
  const unigramF1 = 2 * uniShared / Math.max(1, wUni.size + cUni.size);
  const unigramMinOverlap = uniShared / Math.max(1, Math.min(wUni.size, cUni.size));
  const wBi = buildBigramSet(wToks);
  const cBi = buildBigramSet(cToks);
  let sharedBigramCount = 0;
  for (const bg of wBi) {
    if (cBi.has(bg)) sharedBigramCount++;
  }
  const bigramF1 = wBi.size > 0 && cBi.size > 0 ? 2 * sharedBigramCount / (wBi.size + cBi.size) : 0;
  const bigramMinOverlap = wBi.size > 0 && cBi.size > 0 ? sharedBigramCount / Math.min(wBi.size, cBi.size) : 0;
  const whisperBigramRecall = wBi.size > 0 ? sharedBigramCount / wBi.size : 0;
  return {
    unigramF1,
    unigramMinOverlap,
    bigramF1,
    bigramMinOverlap,
    whisperBigramRecall,
    sharedBigramCount
  };
}
function scoreLyricStructureQuality(lyricsText) {
  const lines = stripLrcTimestamps(lyricsText).split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 4) return -0.8;
  const wordCounts = lines.map((l) => tokenizeLyricWords(l).length).filter((c) => c > 0);
  if (wordCounts.length === 0) return -0.8;
  const sorted = [...wordCounts].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const longProseLines = wordCounts.filter((c) => c >= 16).length;
  const hasSmsSlang = /\b(?:ko|dc|đc|hok|iu|bik)\b/i.test(lyricsText);
  let bonus = 0;
  if (median >= 3 && median <= 11) bonus += 0.6;
  if (lines.length >= 16) bonus += 0.4;
  else if (lines.length <= 10) bonus -= 0.4;
  if (longProseLines >= 2) bonus -= 0.7;
  if (hasSmsSlang) bonus -= 0.6;
  return bonus;
}
function titleOverlapWithSequelGuard(queryTitle, candTitle) {
  if (!queryTitle || !candTitle) return 0;
  const qNorm = normalizeVi(queryTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
  const cNorm = normalizeVi(candTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
  const qNum = qNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  const cNum = cNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  if (qNum && qNum !== cNum) return 0;
  return tokenOverlapRatio(queryTitle, candTitle);
}
function isLrclibCandidateValid(cand, whisperLines = [], songHint = "") {
  if (!cand) return false;
  const rawLyrics = cand.syncedLyrics || cand.plainLyrics || "";
  const cleanLyrics = stripLrcTimestamps(rawLyrics);
  if (cleanLyrics.trim().length < 40) return false;
  const { title } = extractSongMetadata(songHint);
  const titleSim = title && cand.trackName ? titleOverlapWithSequelGuard(title, cand.trackName) : 0;
  if (whisperLines.length > 0) {
    const wText = whisperLines.map((l) => l.text).join(" ");
    const wIsVi = isVietnameseText(wText);
    const cIsVi = isVietnameseText(cleanLyrics);
    if (wIsVi && !cIsVi && titleSim < 0.7) return false;
    const wIsCjk = hasCjkText(wText);
    const cIsCjk = hasCjkText(cleanLyrics);
    if (wIsCjk !== cIsCjk && titleSim < 0.8) return false;
    const metrics = computeLyricMatchMetrics(wText.slice(0, 3200), cleanLyrics.slice(0, 4200));
    if (titleSim >= 0.75) {
      if (metrics.unigramMinOverlap < 0.14) return false;
      if (metrics.sharedBigramCount < 2 && metrics.unigramF1 < 0.14) return false;
    } else {
      if (metrics.sharedBigramCount < 5 || metrics.bigramMinOverlap < 0.08 || metrics.unigramF1 < 0.22) {
        return false;
      }
    }
  }
  return true;
}
function pickBestCandidate(candidates, whisperLines = [], songHint = "") {
  const { title, artist } = extractSongMetadata(songHint);
  const wText = whisperLines.map((l) => l.text).join(" ").slice(0, 3200);
  let best = null;
  let bestScore = -1;
  for (const cand of candidates) {
    if (!isLrclibCandidateValid(cand, whisperLines, songHint)) continue;
    const rawLyric = cand.syncedLyrics || cand.plainLyrics || "";
    const cleanLyric = stripLrcTimestamps(rawLyric);
    const syncedLineCount = cand.syncedLyrics ? parseLrcLines(cand.syncedLyrics).filter((l) => l.startTime !== null).length : 0;
    let score = 0;
    if (syncedLineCount >= 8) score += 2.4;
    else if (syncedLineCount >= 3) score += 1.2;
    if (title && cand.trackName) score += titleOverlapWithSequelGuard(title, cand.trackName) * 2.5;
    if (artist && cand.artistName) score += tokenOverlapRatio(artist, cand.artistName) * 1;
    score += scoreLyricStructureQuality(rawLyric);
    if (isVietnameseText(cleanLyric)) score += 0.4;
    if (wText) {
      const metrics = computeLyricMatchMetrics(wText, cleanLyric.slice(0, 4200));
      score += metrics.bigramF1 * 10;
      score += metrics.unigramF1 * 6;
      score += metrics.whisperBigramRecall * 4;
    }
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}
var METADATA_LINE_RE = /^(?:bài\s*hát|ca\s*s[ĩi]|sáng\s*tác|nhạc\s*s[ĩi]|trình\s*bày|thể\s*hiện|lời\s*(?:bài\s*hát)?|nhạc|lyric(?:s)?|title|artist|album|composer|author|by|made\s+by|karaoke)\s*[:：\-]/i;
var MUSICAL_KEY_META_RE = /^(?:key(?:\s*g[ốo]c)?|tone(?:\s*g[ốo]c)?|t[ôo]ng(?:\s*g[ốo]c)?|tempo|bpm|capo)\b[\s:.\-–—]*[a-g0-9#b\s/mM]{0,16}$/i;
var MASHUP_HEADER_META_RE = /^(?:mash\s*up|li[êe]n\s*kh[úu]c)\s+\d+\s*(?:b[àa]i|ca\s*kh[úu]c)\b/i;
var SECTION_HEADER_RE = /^(?:[\[(]?\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc|đoạn|lời|mở\s*đầu|kết|tăng\s*tone|lên\s*tone|tone\s*up|key\s*change|giang\s*tấu|nhạc\s*dạo|guitar\s*solo|solo)(?:\s*\d+)?\s*(?:[:：\-])?\s*[\])]?|\[\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc)(?:\s*\d+)?\s*[:：\-][^\]]+\])$/i;
var REPEAT_MARKER_ONLY_RE = /^[\[(]?\s*(?:x\s*\d+|\d+\s*x|\d+\s*lần)\s*[\])]?$/i;
function isAllCapsSongHeaderLine(text) {
  const t = (text || "").normalize("NFC").trim();
  if (!t || !/[:：]\s*$/.test(t)) return false;
  const body = t.replace(/[:：]\s*$/, "").trim();
  if (!body) return false;
  const words = body.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 9) return false;
  const letters = body.replace(/[^\p{L}]/gu, "");
  if (letters.length < 2) return false;
  return letters === letters.toLocaleUpperCase("vi-VN") && letters !== letters.toLocaleLowerCase("vi-VN");
}
function isSectionHeaderLine(text) {
  const t = (text || "").trim();
  if (!t) return true;
  return SECTION_HEADER_RE.test(t) || REPEAT_MARKER_ONLY_RE.test(t) || isAllCapsSongHeaderLine(t);
}
function isMetadataCreditLine(text) {
  const t = (text || "").trim();
  if (!t) return true;
  if (METADATA_LINE_RE.test(t)) return true;
  if (MUSICAL_KEY_META_RE.test(t)) return true;
  if (MASHUP_HEADER_META_RE.test(t)) return true;
  if (isSectionHeaderLine(t)) return true;
  if (/https?:\/\/|www\./i.test(t)) return true;
  return false;
}
function parseLrcLines(lrcText) {
  const result = [];
  for (const raw of (lrcText || "").split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/);
    if (m) {
      const txt = m[3].replace(/<[^>]+>/g, "").trim();
      if (txt && !/^\[.*\]$/.test(txt) && !isMetadataCreditLine(txt)) {
        result.push({
          startTime: parseInt(m[1], 10) * 60 + parseFloat(m[2]),
          text: txt
        });
      }
    } else if (!/^\[[a-z]+:.*\]$/i.test(trimmed) && !isMetadataCreditLine(trimmed)) {
      result.push({ startTime: null, text: trimmed });
    }
  }
  return result;
}
function splitPlainOfficialLines(lines, maxWords = 9, splitTriggerWords = 11) {
  const limit = Math.max(4, Math.floor(maxWords));
  const trigger = Math.max(limit, Math.floor(splitTriggerWords));
  const out = [];
  for (const ol of lines) {
    if (ol.startTime !== null) {
      out.push(ol);
      continue;
    }
    const isCjk = hasCjkText(ol.text);
    const effLimit = isCjk ? Math.max(limit, 10) : limit;
    const effTrigger = isCjk ? Math.max(trigger, 12) : trigger;
    const toks = tokenizeLyricWords(ol.text);
    // Split long double-clause lines (e.g. "Ôi tình yêu sợ quá đi thôi, sợ quá đi thôi")
    // cleanly at explicit comma/semicolon boundaries when >= 9 words and each clause has >= 3 words
    if (!isCjk && toks.length >= 9 && /[,;]/.test(ol.text)) {
      const clauseParts = ol.text
        .split(/(?<=[,;])\s+/)
        .map((p) => p.replace(/[,;]+$/, "").trim())
        .filter(Boolean);
      if (clauseParts.length >= 2 && clauseParts.every((p) => tokenizeLyricWords(p).length >= 3)) {
        clauseParts.forEach((part, partIdx) => {
          const chunk = tokenizeLyricWords(part);
          if (chunk.length === 0) return;
          if (partIdx > 0 && chunk[0]) {
            chunk[0] = chunk[0].charAt(0).toUpperCase() + chunk[0].slice(1);
          }
          out.push({ startTime: null, text: chunk.join(" ") });
        });
        continue;
      }
    }
    if (toks.length <= effTrigger) {
      out.push(ol);
      continue;
    }
    const ranges = computeSemanticSplitRanges(
      toks.map((text) => ({ text })),
      effLimit
    );
    ranges.forEach(([st, et], partIdx) => {
      const chunk = toks.slice(st, et);
      if (chunk.length === 0) return;
      if (partIdx < ranges.length - 1) {
        chunk[chunk.length - 1] = chunk[chunk.length - 1].replace(/[,;]+$/, "").trim() || chunk[chunk.length - 1];
      }
      if (partIdx > 0 && !isCjk && chunk[0]) {
        chunk[0] = chunk[0].charAt(0).toUpperCase() + chunk[0].slice(1);
      }
      out.push({
        startTime: null,
        text: chunk.join(isCjk ? "" : " ")
      });
    });
  }
  return out;
}
function isStrongTitleMatch(candidateTitle, queryTitle) {
  if (!candidateTitle || !queryTitle) return false;
  const cleanCand = candidateTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
  const cleanQuery = queryTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
  const cNorm = normalizeVi(cleanCand);
  const qNorm = normalizeVi(cleanQuery);
  if (!cNorm || !qNorm) return false;
  if (cNorm === qNorm) return true;
  const qNum = qNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  const cNum = cNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  if (qNum !== cNum) return false;
  const qToks = tokenizeLyricWords(qNorm);
  const cToks = tokenizeLyricWords(cNorm);
  if (qToks.length === 0 || cToks.length === 0) return false;
  const qSet = new Set(qToks);
  const cSet = new Set(cToks);
  let shared = 0;
  for (const t of qSet) {
    if (cSet.has(t)) shared++;
  }
  const f1 = 2 * shared / (qSet.size + cSet.size);
  return f1 >= 0.85;
}
function isViGenderPronounPair(a, b) {
  const na = normalizeVi(a);
  const nb = normalizeVi(b);
  return na === "anh" && nb === "em" || na === "em" && nb === "anh";
}
function applyPronounCase(template, replacementLower) {
  const firstChar = template.trim()[0] || "";
  const isUpper = firstChar === firstChar.toUpperCase() && firstChar !== firstChar.toLowerCase();
  const punct = template.replace(/^[\p{L}\p{N}]+/u, "");
  const word = isUpper ? replacementLower[0].toUpperCase() + replacementLower.slice(1) : replacementLower;
  return word + punct;
}
function swapAnhEmWord(token) {
  const norm = normalizeVi(token);
  if (norm === "anh") return applyPronounCase(token, "em");
  if (norm === "em") return applyPronounCase(token, "anh");
  return token;
}
function cleanAcousticToken(raw) {
  return (raw || "").replace(/^[.,!?;:"'()\[\]…]+|[.,!?;:"'()\[\]…]+$/g, "").trim();
}
function matchCapitalization(template, word) {
  const clean = cleanAcousticToken(word);
  if (!clean) return template;
  const firstT = template.trim()[0] || "";
  const isUpper = firstT === firstT.toUpperCase() && firstT !== firstT.toLowerCase();
  if (isUpper) {
    return clean[0].toUpperCase() + clean.slice(1).toLowerCase();
  }
  return clean.toLowerCase();
}
var WHISPER_HALLUCINATION_RE = /(?:subscribe|đăng\s*ký\s*kênh|ghiền\s*mì\s*gõ|la\s*la\s*school|hẹn\s*gặp\s*lại\s*các\s*bạn|tạm\s*biệt\s*(?:tất\s*cả\s*)?(?:mọi\s*người|các\s*bạn)|cảm\s*ơn\s*các\s*bạn\s*đã\s*(?:xem|theo\s*dõi)|like\s*(?:và|and)\s*share|bấm\s*chuông)/i;
var WHISPER_OUTRO_HALLUCINATION_PHRASES = [
  ["tam", "biet", "tat", "ca", "moi", "nguoi"],
  ["tam", "biet", "moi", "nguoi"],
  ["tam", "biet", "cac", "ban"],
  ["hen", "gap", "lai", "cac", "ban"],
  ["cam", "on", "cac", "ban", "da", "xem"],
  ["cam", "on", "cac", "ban", "da", "theo", "doi"],
  ["hay", "dang", "ky", "kenh"],
  ["dang", "ky", "kenh"]
];
var LEADING_FILLER_NORM_SET = /* @__PURE__ */ new Set(["nhung", "va", "ma", "thi", "roi", "la", "oi", "a"]);
VOCALIZATION_FILLER_EXACT.add("\u1EE3");
function isTrailingCustomOutroVocalization(slice, survivingRunWords, droppedGibberishInRun) {
  if (slice.length === 0) return true;
  if (droppedGibberishInRun >= 1 && survivingRunWords < 12) return true;
  const runDur = Math.max(0.2, slice[slice.length - 1].endTime - slice[0].startTime);
  const wordsPerSec = slice.length / runDur;
  let fillerOrShortCount = 0;
  const norms = [];
  for (const w of slice) {
    const trimmed = (w.text || "").trim();
    const ex = exactLowerToken(trimmed);
    if (isGarbledWhisperToken(trimmed) || !ex || VOCALIZATION_FILLER_EXACT.has(ex) || ex.length <= 1) {
      fillerOrShortCount++;
    }
    const n = normalizeVi(trimmed);
    if (n) norms.push(n);
  }
  const fillerRatio = fillerOrShortCount / slice.length;
  const uniqRatio = norms.length > 0 ? new Set(norms).size / norms.length : 0;
  if (fillerRatio >= 0.45) return true;
  if (uniqRatio < 0.55) return true;
  if (wordsPerSec < 1.35 && fillerRatio >= 0.25) return true;
  return false;
}
function looksLikePureDjStutter(words) {
  const norms = words.map((w) => normalizeVi(w.text)).filter(Boolean);
  if (norms.length === 0) return true;
  const uniq = new Set(norms);
  if (norms.length <= 12 && uniq.size / norms.length <= 0.4) return true;
  return false;
}
function hasConsecutiveWordStutter(norms) {
  for (let k = 2; k < norms.length; k++) {
    if (norms[k] === norms[k - 1] && norms[k] === norms[k - 2]) {
      return true;
    }
  }
  return false;
}
function findNearestBoundingLines(lines, st, et) {
  let prevLine = null;
  let nextLine = null;
  for (const al of lines) {
    if (al.endTime <= st + 0.35) prevLine = al;
    else if (!nextLine && al.startTime >= et - 0.35) nextLine = al;
  }
  return { prevLine, nextLine };
}
function hasDjTailEcho(uniqNorms, prevLine, st, normCount) {
  if (!prevLine || normCount > 6 || st - prevLine.endTime > 3.5) return false;
  const prevTail = tokenizeLyricWords(prevLine.text).slice(-4).map((t) => normalizeVi(t)).filter(Boolean);
  const tailSet = new Set(prevTail);
  let echoHits = 0;
  for (const u of uniqNorms) {
    if (tailSet.has(u)) echoHits++;
  }
  return echoHits / Math.max(1, uniqNorms.size) >= 0.5;
}
function isIsolatedShortVocalChop(normCount, runTotalWords, prevLine, nextLine, st, et, includeLeadingLongGap) {
  if (runTotalWords > 8 || normCount > 6) return false;
  const prevGap = prevLine ? st - prevLine.endTime : 999;
  const nextGap = nextLine ? nextLine.startTime - et : 999;
  return prevGap >= 2.2 && nextGap >= 2.2 || Boolean(prevLine && nextGap >= 8 && prevGap <= 3.5) || Boolean(includeLeadingLongGap && nextLine && prevGap >= 8 && nextGap <= 3.5);
}
var PROPER_NOUN_MODIFIER_NORMS = /* @__PURE__ */ new Set([
  "mien", "phuong", "xu", "dat", "troi", "song", "bien", "nui", "pho", "thanh", "tinh", "lang", "ben", "cau", "viet", "sai", "ha"
]);
var CONSECUTIVE_PRONOUN_STUTTERS = /* @__PURE__ */ new Set(["anh", "em", "minh", "ta", "nguoi", "toi"]);
function normalizeMidSentenceCase(word, prevWord = "") {
  const s = (word || "").trim();
  if (!s) return s;
  if (s === "I") return s;
  if (s.length >= 2 && s === s.toUpperCase() && s !== s.toLowerCase()) return s;
  const first = s.charAt(0);
  const rest = s.slice(1);
  const isTitle = first === first.toLocaleUpperCase("vi-VN") && first !== first.toLocaleLowerCase("vi-VN") && rest === rest.toLocaleLowerCase("vi-VN");
  if (!isTitle) return s;
  if (PROPER_NOUN_MODIFIER_NORMS.has(normalizeVi(prevWord))) return s;
  return s.toLocaleLowerCase("vi-VN");
}
function splitAcousticRunIntoSubLines(slice, pauseSec = 0.85, maxWords = 7) {
  if (!Array.isArray(slice) || slice.length === 0) return [];
  const phrases = [];
  let curPhrase = [];
  for (const w of slice) {
    if (curPhrase.length > 0 && w.startTime - curPhrase[curPhrase.length - 1].endTime >= pauseSec) {
      phrases.push(curPhrase);
      curPhrase = [];
    }
    curPhrase.push(w);
  }
  if (curPhrase.length > 0) phrases.push(curPhrase);
  const subLines = [];
  for (const phrase of phrases) {
    if (phrase.length <= maxWords) {
      subLines.push(phrase);
      continue;
    }
    const ranges = computeSemanticSplitRanges(phrase, maxWords);
    for (const [a, b] of ranges) {
      if (b > a) subLines.push(phrase.slice(a, b));
    }
  }
  return subLines;
}
function buildAcousticSyllableLine(sub, defaultRole, lineIndex) {
  const sylls = [];
  for (let idx = 0; idx < sub.length; idx++) {
    const w = sub[idx];
    const clean = cleanAcousticToken(w.text) || w.text;
    if (!clean) continue;
    if (sylls.length > 0) {
      const prevSyll = sylls[sylls.length - 1];
      const curNorm = normalizeVi(clean);
      if (CONSECUTIVE_PRONOUN_STUTTERS.has(curNorm) && curNorm === normalizeVi(prevSyll.text) && w.startTime - prevSyll.endTime < 0.25) {
        prevSyll.endTime = Number(Math.max(prevSyll.endTime, w.endTime).toFixed(3));
        prevSyll.durationCs = Math.max(6, Math.round((prevSyll.endTime - prevSyll.startTime) * 100));
        continue;
      }
    }
    const text = sylls.length === 0
      ? clean.charAt(0).toLocaleUpperCase("vi-VN") + clean.slice(1)
      : normalizeMidSentenceCase(clean, sylls[sylls.length - 1].text);
    sylls.push({
      text,
      startTime: Number(w.startTime.toFixed(3)),
      endTime: Number(Math.max(w.startTime + 0.06, w.endTime).toFixed(3)),
      durationCs: Math.max(6, Math.round((w.endTime - w.startTime) * 100))
    });
  }
  if (sylls.length === 0) {
    return {
      lineIndex,
      role: sub[0]?.role || defaultRole,
      text: "",
      startTime: Number((sub[0]?.startTime || 0).toFixed(3)),
      endTime: Number((sub[0]?.endTime || 0.1).toFixed(3)),
      syllables: []
    };
  }
  return {
    lineIndex,
    role: sub[0].role || defaultRole,
    text: sylls.map((s) => s.text).join(" "),
    startTime: sylls[0].startTime,
    endTime: sylls[sylls.length - 1].endTime,
    syllables: sylls
  };
}
function flattenOfficialLinesToWords(officialLines) {
  const officialWords = [];
  officialLines.forEach((ol, lineIdx) => {
    for (const tok of tokenizeLyricWords(ol.text)) {
      officialWords.push({ text: tok, lineIdx, lrcHintTime: ol.startTime });
    }
  });
  return officialWords;
}
function flattenWhisperToAcousticWords(whisperLines, defaultRole = "Nam", options = {}) {
  const rawWords = [];
  for (const wl of whisperLines) {
    if (wl.syllables.length > 0) {
      for (const s of wl.syllables) {
        rawWords.push({
          text: s.text,
          startTime: s.startTime,
          endTime: s.endTime,
          role: wl.role || defaultRole,
          ...(typeof s.confidence === "number" && Number.isFinite(s.confidence) ? { confidence: s.confidence } : {}),
          globalIdx: rawWords.length
        });
      }
    } else {
      const toks = tokenizeLyricWords(wl.text);
      const step = Math.max(0.15, (wl.endTime - wl.startTime) / Math.max(1, toks.length));
      toks.forEach((t, idx) => {
        rawWords.push({
          text: t,
          startTime: wl.startTime + idx * step,
          endTime: wl.startTime + (idx + 1) * step,
          role: wl.role || defaultRole,
          ...(typeof wl.lineConfidence === "number" && Number.isFinite(wl.lineConfidence) ? { confidence: wl.lineConfidence } : {}),
          globalIdx: rawWords.length
        });
      });
    }
  }
  if (options.stripOutroHallucinations === false) {
    return rawWords;
  }
  const norms = rawWords.map((w) => normalizeVi(w.text));
  const drop = new Uint8Array(rawWords.length);
  for (let i = 0; i < norms.length; i++) {
    if (drop[i]) continue;
    for (const phrase of WHISPER_OUTRO_HALLUCINATION_PHRASES) {
      if (i + phrase.length > norms.length) continue;
      let match = true;
      for (let k = 0; k < phrase.length; k++) {
        if (norms[i + k] !== phrase[k]) {
          match = false;
          break;
        }
      }
      if (match) {
        for (let k = 0; k < phrase.length; k++) drop[i + k] = 1;
        break;
      }
    }
  }
  const acousticWords = [];
  for (let i = 0; i < rawWords.length; i++) {
    if (drop[i]) continue;
    acousticWords.push({ ...rawWords[i], globalIdx: acousticWords.length });
  }
  return acousticWords;
}
function alignOfficialSliceToAcoustic(officialLines, acousticWords, defaultRole, options = {}) {
  const officialWords = flattenOfficialLinesToWords(officialLines);
  const M = officialWords.length;
  const N = acousticWords.length;
  if (M === 0 || N === 0) return null;
  const isLocalSlice = Boolean(options.isLocalSlice);
  const useFullMatrix = M * N <= 12e5;
  const band = useFullMatrix ? Math.max(M, N) : Math.max(150, Math.ceil(Math.abs(M - N) + Math.max(M, N) * 0.45));
  const GAP_PENALTY = isLocalSlice ? -0.62 : -0.45;
  const NEG_INF = -1e9;
  const score = Array.from({ length: M + 1 }, () => new Float32Array(N + 1).fill(NEG_INF));
  const back = Array.from({ length: M + 1 }, () => new Uint8Array(N + 1));
  for (let i2 = 0; i2 <= M; i2++) score[i2][0] = isLocalSlice ? 0 : i2 * GAP_PENALTY;
  for (let j2 = 0; j2 <= N; j2++) score[0][j2] = 0;
  for (let i2 = 1; i2 <= M; i2++) {
    const center = Math.round(i2 / M * N);
    const jMin = useFullMatrix ? 1 : Math.max(1, center - band);
    const jMax = useFullMatrix ? N : Math.min(N, center + band);
    for (let j2 = jMin; j2 <= jMax; j2++) {
      const oTxt = officialWords[i2 - 1].text;
      const aTxt = acousticWords[j2 - 1].text;
      const sim = isViGenderPronounPair(oTxt, aTxt) ? 0.72 : wordSimilarity(oTxt, aTxt);
      const matchReward = isLocalSlice ? sim >= 0.65 ? sim * 2.6 : sim >= 0.5 ? 0.35 : -0.95 + sim * 0.45 : sim >= 0.65 ? sim * 2.8 : sim >= 0.5 ? 0.5 : -0.65 + sim * 0.6;
      const diag = score[i2 - 1][j2 - 1] + matchReward;
      const up = score[i2 - 1][j2] + GAP_PENALTY;
      const left = score[i2][j2 - 1] + GAP_PENALTY;
      if (diag >= up && diag >= left) {
        score[i2][j2] = diag;
        back[i2][j2] = 1;
      } else if (up >= left) {
        score[i2][j2] = up;
        back[i2][j2] = 2;
      } else {
        score[i2][j2] = left;
        back[i2][j2] = 3;
      }
    }
  }
  const mappedAcousticIdx = new Int32Array(M).fill(-1);
  const mappedPairSim = new Float32Array(M).fill(0);
  const substitutedAcousticIdx = new Int32Array(M).fill(-1);
  let i = M;
  let j = N;
  let bestEndScore = score[M][N];
  const jEndMin = useFullMatrix ? 1 : Math.max(1, N - band);
  for (let jj = jEndMin; jj <= N; jj++) {
    if (score[M][jj] > bestEndScore) {
      bestEndScore = score[M][jj];
      i = M;
      j = jj;
    }
  }
  const trailingNoiseWindow = Math.max(1, N - 10);
  for (let ii = 1; ii <= M; ii++) {
    for (let jj = trailingNoiseWindow; jj <= N; jj++) {
      if (score[ii][jj] > bestEndScore) {
        bestEndScore = score[ii][jj];
        i = ii;
        j = jj;
      }
    }
  }
  let matchedCount = 0;
  while (i > 0 && j > 0) {
    const dir = back[i][j];
    if (dir === 1) {
      const oTxt = officialWords[i - 1].text;
      const aTxt = acousticWords[j - 1].text;
      const sim = isViGenderPronounPair(oTxt, aTxt) ? 0.72 : wordSimilarity(oTxt, aTxt);
      if (sim >= 0.5) {
        mappedAcousticIdx[i - 1] = j - 1;
        mappedPairSim[i - 1] = sim;
        matchedCount++;
      } else {
        substitutedAcousticIdx[i - 1] = j - 1;
        mappedPairSim[i - 1] = sim;
      }
      i--;
      j--;
    } else if (dir === 2) {
      i--;
    } else if (dir === 3) {
      j--;
    } else {
      i--;
      j--;
    }
  }
  const confirmedOfficialWordNorms = new Set(options.inheritedConfirmedNorms || []);
  for (let k = 0; k < M; k++) {
    if (mappedAcousticIdx[k] >= 0 && mappedPairSim[k] >= 0.62) {
      confirmedOfficialWordNorms.add(normalizeVi(officialWords[k].text));
    }
  }
  const canonicalizeGenderNounParody = (officialWord, acousticWord) => {
    const cleanLower = cleanAcousticToken(officialWord).toLowerCase();
    if (cleanLower === "d\xE2u" && viSyllableSim(acousticWord, "ch\u1ED3ng") >= 0.72) {
      return matchCapitalization(officialWord, "ch\u1ED3ng");
    }
    if (cleanLower === "v\u1EE3" && viSyllableSim(acousticWord, "ch\u1ED3ng") >= 0.72) {
      return matchCapitalization(officialWord, "ch\u1ED3ng");
    }
    if (cleanLower === "ch\u1ED3ng" && viSyllableSim(acousticWord, "d\xE2u") >= 0.72) {
      return matchCapitalization(officialWord, "d\xE2u");
    }
    if (cleanLower === "ch\u1ED3ng" && viSyllableSim(acousticWord, "v\u1EE3") >= 0.72) {
      return matchCapitalization(officialWord, "v\u1EE3");
    }
    if (cleanLower === "ch\u1ED3ng" && viSyllableSim(acousticWord, "ng\u01B0\u1EDDi") >= 0.75) {
      return matchCapitalization(officialWord, "ng\u01B0\u1EDDi");
    }
    if (cleanLower === "ch\xE0ng" && viSyllableSim(acousticWord, "n\xE0ng") >= 0.72) {
      return matchCapitalization(officialWord, "n\xE0ng");
    }
    if (cleanLower === "n\xE0ng" && viSyllableSim(acousticWord, "ch\xE0ng") >= 0.72) {
      return matchCapitalization(officialWord, "ch\xE0ng");
    }
    return null;
  };
  const isTrueParodySubstitution = (officialWord, acousticWord) => {
    return Boolean(canonicalizeGenderNounParody(officialWord, acousticWord));
  };
  const isParodiedWord = new Uint8Array(M);
  for (let k = 0; k < M; k++) {
    const subIdx = substitutedAcousticIdx[k];
    if (subIdx < 0) continue;
    const hasLeftAnchor = k > 0 && mappedAcousticIdx[k - 1] >= 0 || k > 1 && mappedAcousticIdx[k - 2] >= 0;
    const hasRightAnchor = k + 1 < M && mappedAcousticIdx[k + 1] >= 0 || k + 2 < M && mappedAcousticIdx[k + 2] >= 0;
    const cleanA = cleanAcousticToken(acousticWords[subIdx].text);
    const isCleanWord = Boolean(cleanA && /^[\p{L}\p{N}'-]+$/u.test(cleanA));
    if (isCleanWord && (hasLeftAnchor || hasRightAnchor)) {
      mappedAcousticIdx[k] = subIdx;
      isParodiedWord[k] = isTrueParodySubstitution(officialWords[k].text, cleanA) ? 1 : 0;
    }
  }
  const matchedPositions = [];
  for (let k = 0; k < M; k++) {
    if (mappedAcousticIdx[k] >= 0) matchedPositions.push(k);
  }
  for (let idx = 0; idx < matchedPositions.length - 1; idx++) {
    const kCur = matchedPositions[idx];
    const kNext = matchedPositions[idx + 1];
    const dt = acousticWords[mappedAcousticIdx[kNext]].startTime - acousticWords[mappedAcousticIdx[kCur]].endTime;
    const wordGap = kNext - kCur;
    if (idx < 2 && wordGap <= 4 && dt > 12) {
      for (let m = 0; m <= idx; m++) {
        mappedAcousticIdx[matchedPositions[m]] = -1;
        isParodiedWord[matchedPositions[m]] = 0;
        matchedCount = Math.max(0, matchedCount - 1);
      }
    }
  }
  for (let idx = matchedPositions.length - 1; idx > 0; idx--) {
    const kPrev = matchedPositions[idx - 1];
    const kCur = matchedPositions[idx];
    if (mappedAcousticIdx[kPrev] < 0 || mappedAcousticIdx[kCur] < 0) continue;
    const dt = acousticWords[mappedAcousticIdx[kCur]].startTime - acousticWords[mappedAcousticIdx[kPrev]].endTime;
    const wordGap = kCur - kPrev;
    if (matchedPositions.length - 1 - idx < 2 && wordGap <= 4 && dt > 12) {
      for (let m = idx; m < matchedPositions.length; m++) {
        if (mappedAcousticIdx[matchedPositions[m]] >= 0) {
          mappedAcousticIdx[matchedPositions[m]] = -1;
          isParodiedWord[matchedPositions[m]] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
      break;
    }
  }
  const lineWordIndices = /* @__PURE__ */ new Map();
  for (let k = 0; k < M; k++) {
    const li = officialWords[k].lineIdx;
    const arr = lineWordIndices.get(li);
    if (arr) arr.push(k);
    else lineWordIndices.set(li, [k]);
  }
  // Precompute rough per-line median timestamps so multi-cluster interlude jumps
  // (e.g. a chorus tail jumping 38s onto the next chorus or 14s onto a DJ blip)
  // always keep the cluster continuous with neighboring lines!
  const lineRoughCenter = /* @__PURE__ */ new Map();
  for (const [li, indices] of lineWordIndices.entries()) {
    const anc = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    if (anc.length > 0) {
      const ts = anc.map((k) => acousticWords[mappedAcousticIdx[k]].startTime).sort((a, b) => a - b);
      lineRoughCenter.set(li, ts[Math.floor(ts.length / 2)]);
    }
  }
  const orderedLineKeys = [...lineWordIndices.keys()].sort((a, b) => a - b);
  for (let lPos = 0; lPos < orderedLineKeys.length; lPos++) {
    const li = orderedLineKeys[lPos];
    const indices = lineWordIndices.get(li);
    const anchored = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    if (anchored.length < 2) continue;

    // 1. Intra-line interlude/silence jump split: partition anchored words into contiguous time clusters
    //    whenever consecutive matched words leap across a wide silence/interlude gap (> 3.2s..4.8s).
    const clusters = [[anchored[0]]];
    for (let idx = 1; idx < anchored.length; idx++) {
      const prevK = anchored[idx - 1];
      const curK = anchored[idx];
      const wGap = curK - prevK;
      const dtGap = acousticWords[mappedAcousticIdx[curK]].startTime - acousticWords[mappedAcousticIdx[prevK]].endTime;
      const maxAllowGap = Math.min(4.8, Math.max(3.2, wGap * 1.45));
      if (dtGap > maxAllowGap) {
        clusters.push([curK]);
      } else {
        clusters[clusters.length - 1].push(curK);
      }
    }
    if (clusters.length >= 2) {
      let prevNeighborT = null;
      for (let p = lPos - 1; p >= 0; p--) {
        if (lineRoughCenter.has(orderedLineKeys[p])) {
          prevNeighborT = lineRoughCenter.get(orderedLineKeys[p]);
          break;
        }
      }
      let nextNeighborT = null;
      for (let p = lPos + 1; p < orderedLineKeys.length; p++) {
        if (lineRoughCenter.has(orderedLineKeys[p])) {
          nextNeighborT = lineRoughCenter.get(orderedLineKeys[p]);
          break;
        }
      }
      let bestCluster = clusters[0];
      let bestClusterScore = -Infinity;
      for (const cl of clusters) {
        const cStart = acousticWords[mappedAcousticIdx[cl[0]]].startTime;
        const cEnd = acousticWords[mappedAcousticIdx[cl[cl.length - 1]]].endTime;
        let simSum = 0;
        for (const k of cl) simSum += mappedPairSim[k] || 0.5;
        let sc = simSum + cl.length * 0.45;
        if (prevNeighborT !== null) {
          const dPrev = cStart - prevNeighborT;
          if (dPrev >= -0.5 && dPrev <= 6.5) sc += 2.6;
          else if (dPrev > 12) sc -= 3.2;
        }
        if (nextNeighborT !== null) {
          const dNext = nextNeighborT - cEnd;
          if (dNext >= -0.5 && dNext <= 6.5) sc += 2.6;
          else if (dNext > 12) sc -= 3.2;
        }
        if (sc > bestClusterScore) {
          bestClusterScore = sc;
          bestCluster = cl;
        }
      }
      const keepSet = new Set(bestCluster);
      for (const k of anchored) {
        if (!keepSet.has(k)) {
          mappedAcousticIdx[k] = -1;
          isParodiedWord[k] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
    }

    const postCluster = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    if (postCluster.length >= 3) {
      const timesSorted = postCluster.map((k) => acousticWords[mappedAcousticIdx[k]].startTime).sort((a, b) => a - b);
      const medianT = timesSorted[Math.floor(timesSorted.length / 2)];
      const maxHalfSpan = Math.max(4.5, indices.length * 0.65);
      for (const k of postCluster) {
        const t = acousticWords[mappedAcousticIdx[k]].startTime;
        if (Math.abs(t - medianT) > maxHalfSpan) {
          mappedAcousticIdx[k] = -1;
          isParodiedWord[k] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
    }
    // 2. Hard total line span cap: drop extreme outlier edges if a line still spans > max(7.5s, wc * 1.05)
    let remaining = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    const hardLineSpan = Math.max(7.5, indices.length * 1.05);
    while (remaining.length >= 2) {
      const firstK = remaining[0];
      const lastK = remaining[remaining.length - 1];
      const spanSec = acousticWords[mappedAcousticIdx[lastK]].endTime - acousticWords[mappedAcousticIdx[firstK]].startTime;
      if (spanSec <= hardLineSpan) break;
      const headGap = remaining.length >= 2 ? acousticWords[mappedAcousticIdx[remaining[1]]].startTime - acousticWords[mappedAcousticIdx[firstK]].endTime : 0;
      const tailGap = remaining.length >= 2 ? acousticWords[mappedAcousticIdx[lastK]].startTime - acousticWords[mappedAcousticIdx[remaining[remaining.length - 2]]].endTime : 0;
      const dropK = tailGap >= headGap ? lastK : firstK;
      mappedAcousticIdx[dropK] = -1;
      isParodiedWord[dropK] = 0;
      matchedCount = Math.max(0, matchedCount - 1);
      remaining = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    }
    if (remaining.length >= 3) {
      const lastK = remaining[remaining.length - 1];
      const prevK = remaining[remaining.length - 2];
      const wordStep = lastK - prevK;
      const acStep = mappedAcousticIdx[lastK] - mappedAcousticIdx[prevK];
      const tailDt = acousticWords[mappedAcousticIdx[lastK]].startTime - acousticWords[mappedAcousticIdx[prevK]].endTime;
      if (wordStep === 1 && (acStep >= 4 || tailDt >= 2.8)) {
        const candidateAdj = mappedAcousticIdx[prevK] + 1;
        const alreadyTaken = mappedAcousticIdx.includes(candidateAdj);
        if (candidateAdj < N && !alreadyTaken && acousticWords[candidateAdj].startTime - acousticWords[mappedAcousticIdx[prevK]].endTime < 0.8) {
          mappedAcousticIdx[lastK] = candidateAdj;
          isParodiedWord[lastK] = isTrueParodySubstitution(
            officialWords[lastK].text,
            cleanAcousticToken(acousticWords[candidateAdj].text)
          ) ? 1 : 0;
        } else {
          mappedAcousticIdx[lastK] = -1;
          isParodiedWord[lastK] = 0;
        }
      }
      const firstK = remaining[0];
      const nextK = remaining[1];
      const headWordStep = nextK - firstK;
      const headAcStep = mappedAcousticIdx[nextK] - mappedAcousticIdx[firstK];
      const headDt = acousticWords[mappedAcousticIdx[nextK]].startTime - acousticWords[mappedAcousticIdx[firstK]].endTime;
      if (headWordStep === 1 && ((headAcStep >= 3 && headDt >= 0.65) || headDt >= 1.25) && mappedPairSim[firstK] < 0.78) {
        const candidateAdj = mappedAcousticIdx[nextK] - 1;
        const alreadyTaken = mappedAcousticIdx.includes(candidateAdj);
        if (candidateAdj >= 0 && !alreadyTaken && acousticWords[mappedAcousticIdx[nextK]].startTime - acousticWords[candidateAdj].endTime < 0.6 && wordSimilarity(officialWords[firstK].text, acousticWords[candidateAdj].text) >= 0.55) {
          mappedAcousticIdx[firstK] = candidateAdj;
          isParodiedWord[firstK] = isTrueParodySubstitution(
            officialWords[firstK].text,
            cleanAcousticToken(acousticWords[candidateAdj].text)
          ) ? 1 : 0;
        } else {
          mappedAcousticIdx[firstK] = -1;
          isParodiedWord[firstK] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
    }
  }
  const minRatio = options.minMatchRatio ?? 0.22;
  if (matchedCount / Math.max(1, Math.min(M, N)) < minRatio) {
    return null;
  }
  let pronounMatchedTotal = 0;
  let pronounSwappedCount = 0;
  let pronounStrongSwappedCount = 0;
  let firstGlobalIdx = Number.MAX_SAFE_INTEGER;
  let lastGlobalIdx = -1;
  for (let k = 0; k < M; k++) {
    const aIdx = mappedAcousticIdx[k];
    if (aIdx < 0) continue;
    const gIdx = acousticWords[aIdx].globalIdx;
    if (gIdx < firstGlobalIdx) firstGlobalIdx = gIdx;
    if (gIdx > lastGlobalIdx) lastGlobalIdx = gIdx;
    const oNorm = normalizeVi(officialWords[k].text);
    const aNorm = normalizeVi(acousticWords[aIdx].text);
    if ((oNorm === "anh" || oNorm === "em") && (aNorm === "anh" || aNorm === "em")) {
      pronounMatchedTotal++;
      if (oNorm !== aNorm) {
        pronounSwappedCount++;
        const acConf = acousticWords[aIdx].confidence;
        if (acConf === void 0 || !Number.isFinite(acConf) || acConf >= 0.55) {
          pronounStrongSwappedCount++;
        }
      }
    }
  }
  const isGenderSwappedCover = Boolean(
    options.inheritedGenderSwap ||
    (pronounSwappedCount >= 3 && pronounSwappedCount / Math.max(1, pronounMatchedTotal) >= 0.65) ||
    (!options.isCustomLyrics && pronounStrongSwappedCount >= 2 && pronounMatchedTotal === 2)
  );
  const keepOfficialLine = /* @__PURE__ */ new Set();
  const lineBounds = /* @__PURE__ */ new Map();
  for (const [li, indices] of lineWordIndices.entries()) {
    const anchored = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    const directMatches = anchored.filter((k) => mappedPairSim[k] >= 0.5);
    const strongMatches = anchored.filter((k) => mappedPairSim[k] >= 0.65);
    const directCoverage = directMatches.length / Math.max(1, indices.length);
    const refMatches = strongMatches.length >= 2 ? strongMatches : directMatches;
    const acPositions = refMatches.map((k) => mappedAcousticIdx[k]);
    const acSpan = acPositions.length > 0 ? Math.max(...acPositions) - Math.min(...acPositions) + 1 : 999;
    const acDensity = refMatches.length / Math.max(1, acSpan);
    const hasEnoughMatches = isLocalSlice && !options.allowPhoneticBoundary ? strongMatches.length >= 4 && acDensity >= 0.6 || strongMatches.length >= 3 && directCoverage >= 0.36 && acDensity >= 0.45 || strongMatches.length >= 2 && directMatches.length >= 4 && directCoverage >= 0.5 && acDensity >= 0.52 || indices.length <= 5 && strongMatches.length >= 2 && directCoverage >= 0.4 && acDensity >= 0.48 || indices.length <= 4 && directMatches.length >= 2 && directCoverage >= 0.5 && acDensity >= 0.5 || indices.length <= 2 && strongMatches.length >= 1 : strongMatches.length >= 4 && acDensity >= 0.65 || strongMatches.length >= 2 && directCoverage >= 0.34 && acDensity >= 0.42 || directMatches.length >= 2 && indices.length <= 5 && directCoverage >= 0.4 && acDensity >= 0.45 || indices.length <= 2 && directMatches.length >= 1;
    let passesLocalLexicalGuard = true;
    if (hasEnoughMatches && isLocalSlice && options.isCloudAsr && indices.length >= 4 && acPositions.length > 0) {
      const veryStrongMatches = anchored.filter((k) => {
        const oN = normalizeVi(officialWords[k].text);
        const aN = normalizeVi(acousticWords[mappedAcousticIdx[k]].text);
        return mappedPairSim[k] >= 0.85 || oN === aN || oN === "anh" && aN === "em" || oN === "em" && aN === "anh";
      });
      const vsRatio = veryStrongMatches.length / Math.max(1, indices.length);
      const lineAcLo = Math.max(0, Math.min(...acPositions) - 1);
      const lineAcHi = Math.min(N - 1, Math.max(...acPositions) + 1);
      const lineAcText = acousticWords.slice(lineAcLo, lineAcHi + 1).map((w) => w.text).join(" ");
      const lineM = computeLyricMatchMetrics(lineAcText, officialLines[li]?.text || "");
      passesLocalLexicalGuard = lineM.sharedBigramCount >= 1 || veryStrongMatches.length >= 3 && vsRatio >= 0.42;
    }
    if (hasEnoughMatches && passesLocalLexicalGuard) {
      keepOfficialLine.add(li);
      const starts = directMatches.map((k) => acousticWords[mappedAcousticIdx[k]].startTime);
      const ends = directMatches.map((k) => acousticWords[mappedAcousticIdx[k]].endTime);
      lineBounds.set(li, {
        start: Math.min(...starts),
        end: Math.max(...ends),
        count: indices.length
      });
    } else {
      for (const k of indices) {
        mappedAcousticIdx[k] = -1;
        isParodiedWord[k] = 0;
      }
    }
  }
  const vocalActivity = options.vocalActivity || null;
  const rescuedLines = /* @__PURE__ */ new Set();
  const sortedLineIds = [...lineWordIndices.keys()].sort((a, b) => a - b);
  let idxPos = 0;
  while (idxPos < sortedLineIds.length) {
    const li = sortedLineIds[idxPos];
    if (keepOfficialLine.has(li)) {
      idxPos++;
      continue;
    }
    const runStart = idxPos;
    while (idxPos < sortedLineIds.length && !keepOfficialLine.has(sortedLineIds[idxPos])) {
      idxPos++;
    }
    const missingLineIds = sortedLineIds.slice(runStart, idxPos);
    const prevKeptId = runStart > 0 ? sortedLineIds[runStart - 1] : null;
    const nextKeptId = idxPos < sortedLineIds.length ? sortedLineIds[idxPos] : null;
    if (prevKeptId !== null && nextKeptId !== null && missingLineIds.length >= 1) {
      const prevB = lineBounds.get(prevKeptId);
      const nextB = lineBounds.get(nextKeptId);
      if (prevB && nextB) {
        const gapSec = nextB.start - prevB.end;
        const missingWords = missingLineIds.reduce(
          (acc, id) => acc + (lineWordIndices.get(id)?.length || 0),
          0
        );
        const gapAcWords = acousticWords.filter(
          (w) => w.startTime >= prevB.end + 0.05 && w.endTime <= nextB.start - 0.05
        );
        let isDifferentSungSection = false;
        const isTightSingleLineGap = missingLineIds.length === 1 && gapSec <= Math.max(3.2, missingWords * 0.48) && gapAcWords.length <= missingWords + 2;
        const minCheckGapWords = isLocalSlice ? 4 : Math.max(5, Math.floor(missingWords * 0.4));
        if (gapAcWords.length >= 3) {
          const gapText = gapAcWords.map((w) => w.text).join(" ");
          const missingText = missingLineIds.map((id) => officialLines[id]?.text || "").join(" ");
          const gapOverlap = tokenOverlapRatio(gapText, missingText);
          const gapMetrics = computeLyricMatchMetrics(gapText, missingText);
          const gapConfs = gapAcWords.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
          const gapAvgConf = gapConfs.length > 0 ? gapConfs.reduce((a, b) => a + b, 0) / gapConfs.length : 0;
          const strongAsrDisagrees = gapConfs.length >= 3 && gapAvgConf >= 0.72 && !looksLikePureDjStutter(gapAcWords) && gapOverlap < 0.34 && gapMetrics.sharedBigramCount === 0;
          if (strongAsrDisagrees) {
            isDifferentSungSection = true;
          } else if (!isTightSingleLineGap && gapAcWords.length >= minCheckGapWords) {
            if (gapOverlap < (isLocalSlice ? 0.28 : 0.25) || gapAcWords.length >= (isLocalSlice ? 5 : 6) && gapMetrics.sharedBigramCount === 0 && gapMetrics.unigramMinOverlap < 0.36) {
              isDifferentSungSection = true;
            }
          }
        }
        let shouldRescue = false;
        const maxRescueWithVad = isLocalSlice ? 2 : 12;
        const maxRescueNoVad = isLocalSlice ? 1 : 6;
        const maxGapMult = isLocalSlice ? 0.65 : 0.85;
        const maxGapFloor = isLocalSlice ? 5 : 10;
        if (!isDifferentSungSection) {
          if (vocalActivity && missingLineIds.length <= maxRescueWithVad) {
            const activeSec = vocalActivity.getActiveSeconds(prevB.end, nextB.start);
            const activeRatio = vocalActivity.getActiveRatio(prevB.end, nextB.start);
            shouldRescue = activeRatio >= 0.55 && activeSec >= Math.max(0.65, missingWords * 0.14) && gapSec <= Math.max(maxGapFloor, missingWords * maxGapMult);
          } else if (!vocalActivity && missingLineIds.length <= maxRescueNoVad) {
            shouldRescue = gapSec >= Math.max(0.9, missingWords * 0.14) && gapSec <= Math.max(maxGapFloor, missingWords * maxGapMult);
          }
        }
        if (shouldRescue) {
          for (const midId of missingLineIds) {
            keepOfficialLine.add(midId);
            rescuedLines.add(midId);
            for (const k of lineWordIndices.get(midId) || []) {
              mappedAcousticIdx[k] = -1;
              isParodiedWord[k] = 0;
            }
          }
        }
      }
    } else if (!isLocalSlice && vocalActivity && missingLineIds.length === 1) {
      const missingWords = missingLineIds.reduce(
        (acc, id) => acc + (lineWordIndices.get(id)?.length || 0),
        0
      );
      const estDur = Math.max(1.4, missingWords * 0.34);
      if (prevKeptId === null && nextKeptId !== null) {
        const nextB = lineBounds.get(nextKeptId);
        if (nextB && nextB.start >= estDur * 0.7) {
          const winStart = Math.max(0, nextB.start - estDur - 0.3);
          const activeSec = vocalActivity.getActiveSeconds(winStart, nextB.start);
          const activeRatio = vocalActivity.getActiveRatio(winStart, nextB.start);
          if (activeRatio >= 0.72 && activeSec >= Math.max(1, missingWords * 0.2)) {
            for (const midId of missingLineIds) {
              keepOfficialLine.add(midId);
              rescuedLines.add(midId);
              for (const k of lineWordIndices.get(midId) || []) {
                mappedAcousticIdx[k] = -1;
                isParodiedWord[k] = 0;
              }
            }
          }
        }
      }
    }
  }
  if (isLocalSlice && keepOfficialLine.size > 0) {
    const isStrongBoundaryLine = (li, isDisconnected) => {
      if (rescuedLines.has(li)) return false;
      const indices = lineWordIndices.get(li) || [];
      if (indices.length === 0) return false;
      const strongMatches = indices.filter((k) => mappedAcousticIdx[k] >= 0 && mappedPairSim[k] >= 0.65);
      const veryStrongMatches = indices.filter((k) => mappedAcousticIdx[k] >= 0 && mappedPairSim[k] >= 0.78);
      const strongRatio = strongMatches.length / indices.length;
      const acIndices = indices.map((k) => mappedAcousticIdx[k]).filter((a) => a >= 0);
      if (acIndices.length === 0) return false;
      const minA = Math.max(0, Math.min(...acIndices) - 1);
      const maxA = Math.min(N - 1, Math.max(...acIndices) + 1);
      const localAcText = acousticWords.slice(minA, maxA + 1).map((w) => w.text).join(" ");
      const metrics = computeLyricMatchMetrics(localAcText, officialLines[li]?.text || "");
      if (isDisconnected) {
        return metrics.sharedBigramCount >= 2 || metrics.sharedBigramCount >= 1 && veryStrongMatches.length >= 3 && strongRatio >= 0.5 || veryStrongMatches.length >= 4 && strongRatio >= 0.55;
      }
      if (options.allowPhoneticBoundary) {
        if (strongMatches.length >= 3 && strongRatio >= 0.35) return true;
        if (metrics.sharedBigramCount >= 1 && strongMatches.length >= 2) return true;
        return indices.length <= 5 && strongMatches.length >= 2 && strongRatio >= 0.4;
      }
      if (veryStrongMatches.length >= 4 && strongRatio >= 0.5) return true;
      if (metrics.sharedBigramCount >= 1 && (strongMatches.length >= 2 || strongRatio >= 0.45)) {
        return true;
      }
      if (indices.length <= 4 && veryStrongMatches.length >= 2 && strongRatio >= 0.5) {
        return true;
      }
      return veryStrongMatches.length >= 3 && strongRatio >= 0.55;
    };
    const orderedKept = [...keepOfficialLine].sort((a, b) => a - b);
    while (orderedKept.length > 0) {
      const firstLi = orderedKept[0];
      const nextLi = orderedKept.length > 1 ? orderedKept[1] : null;
      const b0 = lineBounds.get(firstLi);
      const b1 = nextLi !== null ? lineBounds.get(nextLi) : void 0;
      const isDisconnected = nextLi !== null && nextLi - firstLi >= 2 && Boolean(b0 && b1 && b1.start - b0.end >= 2.2);
      if (isStrongBoundaryLine(firstLi, isDisconnected)) break;
      const dropLi = orderedKept.shift();
      keepOfficialLine.delete(dropLi);
      for (const k of lineWordIndices.get(dropLi) || []) {
        mappedAcousticIdx[k] = -1;
        isParodiedWord[k] = 0;
      }
    }
    while (orderedKept.length > 0) {
      const lastLi = orderedKept[orderedKept.length - 1];
      const prevLi = orderedKept.length > 1 ? orderedKept[orderedKept.length - 2] : null;
      const bLast = lineBounds.get(lastLi);
      const bPrev = prevLi !== null ? lineBounds.get(prevLi) : void 0;
      const isDisconnected = prevLi !== null && lastLi - prevLi >= 2 && Boolean(bLast && bPrev && bLast.start - bPrev.end >= 2.2);
      if (isStrongBoundaryLine(lastLi, isDisconnected)) break;
      const dropLi = orderedKept.pop();
      keepOfficialLine.delete(dropLi);
      for (const k of lineWordIndices.get(dropLi) || []) {
        mappedAcousticIdx[k] = -1;
        isParodiedWord[k] = 0;
      }
    }
  }
  const wordTimings = new Array(M).fill(null);
  for (let k = 0; k < M; k++) {
    if (!keepOfficialLine.has(officialWords[k].lineIdx)) continue;
    const aIdx = mappedAcousticIdx[k];
    if (aIdx >= 0) {
      wordTimings[k] = {
        startTime: acousticWords[aIdx].startTime,
        endTime: acousticWords[aIdx].endTime,
        role: acousticWords[aIdx].role
      };
    }
  }
  const maxAudioSec = vocalActivity?.durationSec || Number.MAX_SAFE_INTEGER;
  const assignEvenSpan = (indices, tStart, tEnd, role) => {
    if (indices.length === 0) return;
    const safeStart = Math.max(0, tStart);
    const effSpan = Math.max(0.06 * indices.length, tEnd - safeStart);
    const step = effSpan / indices.length;
    for (let idx = 0; idx < indices.length; idx++) {
      const st = safeStart + idx * step;
      const et = safeStart + (idx + 1) * step;
      wordTimings[indices[idx]] = {
        startTime: Number(st.toFixed(3)),
        endTime: Number(Math.max(st + 0.05, et).toFixed(3)),
        role
      };
    }
  };
  for (let k = 0; k < M; k++) {
    if (!keepOfficialLine.has(officialWords[k].lineIdx)) continue;
    if (wordTimings[k]) continue;
    let prev = k - 1;
    while (prev >= 0 && (!keepOfficialLine.has(officialWords[prev].lineIdx) || !wordTimings[prev])) prev--;
    let next = k + 1;
    while (next < M && (!keepOfficialLine.has(officialWords[next].lineIdx) || !wordTimings[next])) next++;
    const gapKept = [];
    for (let u = Math.max(0, prev + 1); u < Math.min(M, next); u++) {
      if (keepOfficialLine.has(officialWords[u].lineIdx) && !wordTimings[u]) {
        gapKept.push(u);
      }
    }
    if (gapKept.length === 0) continue;
    if (prev >= 0 && next < M) {
      const gapCount = gapKept.length;
      const prevLine = officialWords[prev].lineIdx;
      const nextLine = officialWords[next].lineIdx;
      const prevRole = wordTimings[prev].role;
      const nextRole = wordTimings[next].role;
      const spanStart = wordTimings[prev].endTime;
      const spanEnd = wordTimings[next].startTime;
      const availableGap = spanEnd - spanStart;
      if (gapCount === 1) {
        const onlyIdx = gapKept[0];
        const onlyLine = officialWords[onlyIdx].lineIdx;
        const lineFirstWord = (lineWordIndices.get(onlyLine) || [])[0];
        const nextWordDur = wordTimings[next].endTime - wordTimings[next].startTime;
        const prevDirectlyMatched = mappedAcousticIdx[prev] >= 0 && mappedPairSim[prev] >= 0.6;
        if (!options.isCustomLyrics && prevDirectlyMatched && onlyIdx === lineFirstWord && prevLine !== onlyLine && nextLine === onlyLine && !rescuedLines.has(onlyLine) && availableGap < 0.06 && nextWordDur < 0.55 && LEADING_FILLER_NORM_SET.has(normalizeVi(officialWords[onlyIdx].text))) {
          continue;
        }
      }
      const maxNaturalSpan = Math.max(3.5, gapCount * 0.95);
      if (availableGap > maxNaturalSpan) {
        const prevTail = gapKept.filter((u) => officialWords[u].lineIdx === prevLine);
        const nextHead = gapKept.filter((u) => officialWords[u].lineIdx === nextLine && prevLine !== nextLine);
        const middleRescued = gapKept.filter(
          (u) => officialWords[u].lineIdx !== prevLine && officialWords[u].lineIdx !== nextLine
        );
        let midStart = spanStart;
        let midEnd = spanEnd;
        if (prevTail.length > 0) {
          const tailEnd = Math.min(spanEnd - 0.1, spanStart + prevTail.length * 0.28);
          assignEvenSpan(prevTail, spanStart, tailEnd, prevRole);
          midStart = tailEnd + 0.05;
        }
        if (nextHead.length > 0) {
          const headStart = Math.max(midStart + 0.05, spanEnd - nextHead.length * 0.28);
          assignEvenSpan(nextHead, headStart, spanEnd, nextRole);
          midEnd = headStart - 0.05;
        }
        if (middleRescued.length > 0) {
          assignEvenSpan(middleRescued, midStart, Math.max(midStart + 0.1, midEnd), prevRole);
        }
      } else if (availableGap >= 0.05 * gapCount) {
        assignEvenSpan(gapKept, spanStart, spanEnd, prevRole);
      } else {
        const prevStart = wordTimings[prev].startTime;
        const nextEnd = wordTimings[next].endTime;
        const sameLineAll = prevLine === nextLine;
        const allOnPrevLine = gapKept.every((u) => officialWords[u].lineIdx === prevLine);
        const allOnNextLine = gapKept.every((u) => officialWords[u].lineIdx === nextLine);
        if (sameLineAll) {
          const combined = [prev, ...gapKept, next];
          assignEvenSpan(combined, prevStart, nextEnd, prevRole);
        } else if (allOnPrevLine) {
          const combined = [prev, ...gapKept];
          assignEvenSpan(combined, prevStart, Math.max(wordTimings[prev].endTime, spanEnd), prevRole);
        } else if (allOnNextLine) {
          const combined = [...gapKept, next];
          assignEvenSpan(combined, Math.min(spanStart, wordTimings[next].startTime), nextEnd, nextRole);
        } else {
          const combined = [prev, ...gapKept, next];
          assignEvenSpan(combined, prevStart, nextEnd, prevRole);
        }
      }
    } else if (prev >= 0 && next >= M) {
      const spanStart = wordTimings[prev].endTime;
      const targetEnd = Math.min(maxAudioSec, spanStart + gapKept.length * 0.28);
      assignEvenSpan(gapKept, spanStart, Math.max(spanStart + 0.06 * gapKept.length, targetEnd), wordTimings[prev].role);
    } else if (prev < 0 && next < M) {
      const spanEnd = wordTimings[next].startTime;
      const targetStart = Math.max(0, spanEnd - gapKept.length * 0.28);
      assignEvenSpan(gapKept, targetStart, Math.max(targetStart + 0.06 * gapKept.length, spanEnd), wordTimings[next].role);
    }
  }
  const lines = [];
  const consumedGlobalIndices = [];
  let cursor = 0;
  officialLines.forEach((ol, lineIdx) => {
    const toks = tokenizeLyricWords(ol.text);
    const sylls = [];
    let lineRole = defaultRole;
    const lineStartCursor = cursor;
    let lineHasGenderNounParody = false;
    for (let t = 0; t < toks.length; t++) {
      if (isParodiedWord[lineStartCursor + t]) {
        lineHasGenderNounParody = true;
        break;
      }
    }
    const lineNormText = normalizeVi(ol.text);
    const blockEmToAnhSwap = !lineHasGenderNounParody && /\b(?:theo chong|lay chong|nha chong|lam dau|co dau)\b/.test(lineNormText);
    const blockAnhToEmSwap = !lineHasGenderNounParody && /\b(?:cuoi vo|lay vo|chu re|thang toi)\b/.test(lineNormText);
    for (let t = 0; t < toks.length; t++) {
      const wIdx = cursor++;
      if (!keepOfficialLine.has(lineIdx)) continue;
      const wt = wordTimings[wIdx];
      if (!wt) continue;
      if (sylls.length === 0) lineRole = wt.role;
      let displayTok = toks[t];
      const oNorm = normalizeVi(displayTok);
      const aIdx = mappedAcousticIdx[wIdx];
      if (aIdx >= 0) {
        consumedGlobalIndices.push(acousticWords[aIdx].globalIdx);
      }
      if (isParodiedWord[wIdx] && aIdx >= 0) {
        const canonical = canonicalizeGenderNounParody(displayTok, acousticWords[aIdx].text);
        displayTok = canonical || matchCapitalization(displayTok, acousticWords[aIdx].text);
      } else if (oNorm === "anh" || oNorm === "em") {
        if (isGenderSwappedCover && !(oNorm === "em" && blockEmToAnhSwap) && !(oNorm === "anh" && blockAnhToEmSwap)) {
          displayTok = swapAnhEmWord(displayTok);
        }
      }
      sylls.push({
        text: displayTok,
        startTime: Number(wt.startTime.toFixed(3)),
        endTime: Number(Math.max(wt.startTime + 0.05, wt.endTime).toFixed(3)),
        durationCs: Math.max(5, Math.round((wt.endTime - wt.startTime) * 100))
      });
    }
    if (sylls.length > 0) {
      lines.push({
        lineIndex: lines.length + 1,
        role: lineRole,
        text: sylls.map((s) => s.text).join(" "),
        startTime: sylls[0].startTime,
        endTime: sylls[sylls.length - 1].endTime,
        syllables: sylls
      });
    }
  });
  const firstKeptOfficialLineIdx = keepOfficialLine.size > 0 ? Math.min(...keepOfficialLine) : Number.MAX_SAFE_INTEGER;
  const lastKeptOfficialLineIdx = keepOfficialLine.size > 0 ? Math.max(...keepOfficialLine) : -1;
  const keptFirstGlobalIdx = consumedGlobalIndices.length > 0 ? Math.min(...consumedGlobalIndices) : firstGlobalIdx;
  const keptLastGlobalIdx = consumedGlobalIndices.length > 0 ? Math.max(...consumedGlobalIndices) : lastGlobalIdx;
  return {
    lines,
    consumedGlobalIndices,
    firstGlobalIdx: keptFirstGlobalIdx,
    lastGlobalIdx: keptLastGlobalIdx,
    firstKeptOfficialLineIdx,
    lastKeptOfficialLineIdx,
    matchedCount,
    isGenderSwappedCover,
    confirmedWordNorms: confirmedOfficialWordNorms
  };
}
function findBestRepeatedOfficialBlock(officialWords, seg, opts = {}) {
  const M = officialWords.length;
  const K = seg.length;
  if (M < 4 || K < 4) return null;
  if (M * K > 15e5) return null;
  const strict = Boolean(opts.strictBoundaries);
  const GAP = strict ? -1.15 : -0.55;
  const score = Array.from({ length: M + 1 }, () => new Float32Array(K + 1));
  const back = Array.from({ length: M + 1 }, () => new Uint8Array(K + 1));
  const oNorms = officialWords.map((w) => normalizeVi(w.text));
  const aNorms = seg.map((w) => normalizeVi(w.text));
  const simMemo = /* @__PURE__ */ new Map();
  const fastSim = (iIdx, jIdx) => {
    const on = oNorms[iIdx];
    const an = aNorms[jIdx];
    if (!on || !an) return 0;
    if (on === an) return 1;
    if (on === "anh" && an === "em" || on === "em" && an === "anh") return 0.72;
    const key = `${on}|${an}`;
    let cached = simMemo.get(key);
    if (cached === void 0) {
      cached = wordSimilarity(officialWords[iIdx].text, seg[jIdx].text);
      simMemo.set(key, cached);
    }
    return cached;
  };
  let bestScore = 0;
  let bestI = 0;
  let bestJ = 0;
  for (let i2 = 1; i2 <= M; i2++) {
    for (let j2 = 1; j2 <= K; j2++) {
      const sim = fastSim(i2 - 1, j2 - 1);
      const reward = strict ? sim >= 0.8 ? sim * 2.5 : sim >= 0.65 ? sim * 2 : sim >= 0.5 ? 0.15 : -1.55 : sim >= 0.65 ? sim * 2.8 : sim >= 0.5 ? 0.5 : -0.75 + sim * 0.6;
      const diag = score[i2 - 1][j2 - 1] + reward;
      const up = score[i2 - 1][j2] + GAP;
      const left = score[i2][j2 - 1] + GAP;
      let val = 0;
      let dir = 0;
      if (diag > val) {
        val = diag;
        dir = 1;
      }
      if (up > val) {
        val = up;
        dir = 2;
      }
      if (left > val) {
        val = left;
        dir = 3;
      }
      score[i2][j2] = val;
      back[i2][j2] = dir;
      if (val > bestScore) {
        bestScore = val;
        bestI = i2;
        bestJ = j2;
      }
    }
  }
  const minScoreFloor = (opts.minStrongWords ?? 8) <= 5 ? 6.5 : 8.5;
  if (bestScore < minScoreFloor || bestI === 0 || bestJ === 0) return null;
  const traceSteps = [];
  let i = bestI;
  let j = bestJ;
  while (i > 0 && j > 0 && score[i][j] > 0) {
    const dir = back[i][j];
    const stepScore = score[i][j];
    if (dir === 1) {
      const sim = fastSim(i - 1, j - 1);
      traceSteps.push({
        oIdx: i - 1,
        sIdx: j - 1,
        score: stepScore,
        isMatch: sim >= 0.5,
        isStrong: sim >= 0.65,
        dir
      });
      i--;
      j--;
    } else if (dir === 2) {
      traceSteps.push({ oIdx: i - 1, sIdx: -1, score: stepScore, isMatch: false, isStrong: false, dir });
      i--;
    } else if (dir === 3) {
      traceSteps.push({ oIdx: -1, sIdx: j - 1, score: stepScore, isMatch: false, isStrong: false, dir });
      j--;
    } else {
      break;
    }
  }
  if (traceSteps.length === 0) return null;
  traceSteps.reverse();
  let activeSteps = traceSteps;
  let effectiveScore = bestScore;
  if (strict && traceSteps.length >= 16) {
    const subRanges = [];
    let segBegin = 0;
    let peakIdx = 0;
    let peakScore = traceSteps[0].score;
    let troughIdx = 0;
    let troughScore = traceSteps[0].score;
    for (let t = 1; t < traceSteps.length; t++) {
      const sc = traceSteps[t].score;
      if (sc < troughScore) {
        troughScore = sc;
        troughIdx = t;
      } else if (sc >= troughScore + 8 && peakScore - troughScore >= 13) {
        let valleyAcCount = 0;
        let firstValleyAc = -1;
        let lastValleyAc = -1;
        for (let v = peakIdx + 1; v <= troughIdx; v++) {
          const sIdx = traceSteps[v].sIdx;
          if (sIdx >= 0) {
            valleyAcCount++;
            if (firstValleyAc < 0) firstValleyAc = sIdx;
            lastValleyAc = sIdx;
          }
        }
        const valleyDur = firstValleyAc >= 0 && lastValleyAc >= firstValleyAc ? seg[lastValleyAc].endTime - seg[firstValleyAc].startTime : 0;
        if (valleyAcCount >= 10 && valleyDur >= 3) {
          const baseScore = segBegin > 0 ? traceSteps[segBegin - 1].score : 0;
          subRanges.push({ lo: segBegin, hi: peakIdx, gain: peakScore - baseScore });
          segBegin = troughIdx + 1;
          peakIdx = t;
          peakScore = sc;
          troughIdx = t;
          troughScore = sc;
          continue;
        }
      }
      if (sc > peakScore) {
        peakScore = sc;
        peakIdx = t;
        troughScore = sc;
        troughIdx = t;
      }
    }
    if (segBegin < traceSteps.length) {
      const baseScore = segBegin > 0 ? traceSteps[segBegin - 1].score : 0;
      subRanges.push({
        lo: segBegin,
        hi: traceSteps.length - 1,
        gain: traceSteps[traceSteps.length - 1].score - baseScore
      });
    }
    if (subRanges.length > 1) {
      subRanges.sort((a, b) => b.gain - a.gain);
      const bestRange = subRanges[0];
      let lo = bestRange.lo;
      let hi = bestRange.hi;
      while (lo < hi && !traceSteps[lo].isMatch) lo++;
      while (hi > lo && !traceSteps[hi].isMatch) hi--;
      if (hi >= lo && traceSteps[lo].isMatch) {
        activeSteps = traceSteps.slice(lo, hi + 1);
        effectiveScore = Math.max(0, bestRange.gain);
      }
    }
  }
  let matchedWords = 0;
  let strongMatchedWords = 0;
  let consecutiveStrongPairs = 0;
  let prevWasStrongDiag = false;
  let offStart = Number.MAX_SAFE_INTEGER;
  let offEnd = -1;
  let segStart = Number.MAX_SAFE_INTEGER;
  let segEnd = -1;
  for (const st of activeSteps) {
    if (st.oIdx >= 0) {
      if (st.oIdx < offStart) offStart = st.oIdx;
      if (st.oIdx > offEnd) offEnd = st.oIdx;
    }
    if (st.sIdx >= 0) {
      if (st.sIdx < segStart) segStart = st.sIdx;
      if (st.sIdx > segEnd) segEnd = st.sIdx;
    }
    if (st.dir === 1) {
      if (st.isMatch) matchedWords++;
      if (st.isStrong) {
        strongMatchedWords++;
        if (prevWasStrongDiag) consecutiveStrongPairs++;
        prevWasStrongDiag = true;
      } else {
        prevWasStrongDiag = false;
      }
    } else {
      prevWasStrongDiag = false;
    }
  }
  if (offStart > offEnd || segStart > segEnd || effectiveScore < minScoreFloor) return null;
  const dur = seg[segEnd].endTime - seg[segStart].startTime;
  const offSpan = Math.max(1, offEnd - offStart + 1);
  const segSpan = Math.max(1, segEnd - segStart + 1);
  const minSpanLen = Math.min(offSpan, segSpan);
  const maxSpanLen = Math.max(offSpan, segSpan);
  const matchRatio = matchedWords / minSpanLen;
  const strongRatio = strongMatchedWords / minSpanLen;
  const symmetricStrongRatio = strongMatchedWords / maxSpanLen;
  const startLine = officialWords[offStart].lineIdx;
  const endLine = officialWords[offEnd].lineIdx;
  const minStrongWords = opts.minStrongWords ?? 8;
  const minStrongRatio = opts.minStrongRatio ?? 0.45;
  const minMatchRatio = opts.minMatchRatio ?? 0.5;
  const minDur = opts.minDur ?? 1.8;
  const minConsecutivePairs = opts.minConsecutivePairs ?? 3;
  const allowSingleLine = Boolean(opts.allowSingleLine) || strongMatchedWords >= 10;
  if (strongMatchedWords < minStrongWords || strongRatio < minStrongRatio || symmetricStrongRatio < (strict ? 0.34 : 0.28) || consecutiveStrongPairs < minConsecutivePairs || !allowSingleLine && endLine - startLine < 1 || matchRatio < minMatchRatio || dur < minDur) {
    return null;
  }
  return {
    startLine,
    endLine,
    segStart,
    segEnd,
    matchedWords,
    strongMatchedWords,
    matchRatio,
    strongRatio,
    score: effectiveScore
  };
}

export {
  CONSECUTIVE_PRONOUN_STUTTERS,
  ONSET_CONFUSABLES,
  WHISPER_HALLUCINATION_RE,
  alignOfficialSliceToAcoustic,
  buildAcousticSyllableLine,
  buildTitlePrefixQueries,
  cleanAcousticToken,
  computeLyricMatchMetrics,
  decomposeViSyllable,
  extractSongMetadata,
  findBestRepeatedOfficialBlock,
  findNearestBoundingLines,
  flattenOfficialLinesToWords,
  flattenWhisperToAcousticWords,
  hasConsecutiveWordStutter,
  hasDjTailEcho,
  isAllCapsSongHeaderLine,
  isIsolatedShortVocalChop,
  isLrclibCandidateValid,
  isMetadataCreditLine,
  isStrongTitleMatch,
  isTrailingCustomOutroVocalization,
  isViPhoneticCodaConfusion,
  isVietnameseText,
  looksLikePureDjStutter,
  matchCapitalization,
  normalizeEnglishSingingToken,
  normalizeMidSentenceCase,
  normalizeVi,
  normalizedLevenshteinSim,
  parseLrcLines,
  pickBestCandidate,
  scoreLyricStructureQuality,
  splitAcousticRunIntoSubLines,
  splitPlainOfficialLines,
  stripLrcTimestamps,
  viSyllableSim,
  wordSimilarity
};
