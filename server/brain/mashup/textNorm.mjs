import { stripChordNotationFromText } from "../../../shared/chordCleaner.mjs";
import { tokenizeLyricWords } from "../../local/subtitles.mjs";
import { cleanAcousticToken, extractSongMetadata, isAllCapsSongHeaderLine, isMetadataCreditLine, isStrongTitleMatch, normalizeVi, stripLrcTimestamps } from "../alignerCommon.mjs";
import { searchLoiNhacSongCandidates } from "../loiNhacSong.mjs";
import { fetchLyricsCandidatePool } from "../lyricsAligner.mjs";

var MASHUP_KEYWORD_RE = /\b(?:mashup|li[êe]n\s*kh[úu]c|lk|medley|nonstop|\d+\s*in\s*1)\b/i;
var MASHUP_PREFIX_RE = /^\s*(?:mashup|li[êe]n\s*kh[úu]c|lk|medley|nonstop|\d+\s*in\s*1)\b[\s:.\-–—|]*/i;
var MULTI_TITLE_CONNECTOR_RE = /\s+[x×+]\s+|\s+&\s+|\s*\/\s*/i;
var STRICT_MASHUP_CONNECTOR_RE = /\s+[x×+]\s+/i;
var PRODUCER_COLLAB_TOKEN_RE = /\b(?:dj|prod\.?|remix|ft\.?|feat\.?|h2o|masew|orinn|freak\s*d|cm1x|acv|drum7|onionn)\b/i;
var GENERIC_NON_TITLE_RE = /^(?:nh[ạa]c\s+tr[ẻe](?:\s+bu[ồo]n)?|nh[ạa]c\s+bu[ồo]n|nh[ạa]c\s+hoa|nh[ạa]c\s+remix|remix|vinahouse|nonstop|hot\s*trend|vol\.?\s*\d+|p\.?\s*\d+|ph[ầa]n\s*\d+|t[ậa]p\s*\d+|top\s*\d+|tuy[ểe]n\s*t[ậa]p|best\s*of|mix)$/i;
function cleanSingleTitlePart(raw) {
  const cleaned = extractSongMetadata(raw).title.replace(MASHUP_PREFIX_RE, "").replace(/^\s*\d+[\s.):\-]+/, "").replace(/^[•·\-–—*]+\s*/, "").replace(/\s+(?:ft\.?|feat\.?)\s+.*$/i, "").replace(/\s{2,}/g, " ").trim();
  if (!cleaned || cleaned.length < 2) return "";
  if (GENERIC_NON_TITLE_RE.test(cleaned)) return "";
  return cleaned;
}
function looksLikePastedLyricsText(rawText) {
  const text = String(rawText || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 3) return false;
  const titleLike = lines.filter((l) => /\s[-–—|]\s|\|/.test(l)).length;
  if (titleLike / lines.length >= 0.5) return false;
  const wordCounts = lines.map((l) => l.split(/\s+/).filter(Boolean).length);
  const total = wordCounts.reduce((a, b) => a + b, 0);
  const avg = total / lines.length;
  const stanzaBreaks = (text.trim().match(/\n\s*\n/g) || []).length;
  return lines.length >= 4 && avg >= 6.5 || lines.length >= 6 && avg >= 5 && stanzaBreaks >= 1 || total >= 60;
}
function normalizeMashupLyricsBody(body) {
  if (!body || typeof body !== "object") return false;
  const src = String(body.lyricSource || "auto");
  if (src === "mashup-titles") {
    const txt = String(body.mashupTitlesText || "");
    if (!looksLikePastedLyricsText(txt)) return false;
    body.lyricSource = "custom-paste";
    body.customLyricsText = txt;
    body.mashupTitlesText = "";
    body._autoConvertedMashupLyrics = true;
    body._smartLyricNote = "Tự nhận: lời bài hát";
    return true;
  }
  if (src !== "auto") return false;
  const unified = String(body.customLyricsText || "").trim();
  if (!unified) return false;
  if (looksLikePastedLyricsText(unified)) {
    body.lyricSource = "custom-paste";
    body._smartLyricNote = "Tự nhận: lời bài hát";
    return true;
  }
  const info = parseMashupTitles("", unified);
  if (info.titles.length >= 2) {
    body.lyricSource = "mashup-titles";
    body.mashupTitlesText = unified;
    body.customLyricsText = "";
    body._smartLyricNote = `Tự nhận: Mashup ${info.titles.length} bài`;
    return true;
  }
  if (info.titles.length === 1) {
    body.lyricSource = "auto";
    body.videoTitle = info.titles[0];
    body.songTitle = info.titles[0];
    body.customLyricsText = "";
    body._smartLyricNote = `Tự nhận: bài đơn "${info.titles[0]}"`;
    return true;
  }
  return false;
}
function parseMashupTitles(songHint, manualTitlesText = "") {
  const manualClean = (manualTitlesText || "").trim();
  if (manualClean) {
    const rawItems = manualClean.split(/\r?\n/).flatMap((line) => {
      const trimmed = line.trim();
      if (!trimmed) return [];
      return MULTI_TITLE_CONNECTOR_RE.test(trimmed) ? trimmed.split(MULTI_TITLE_CONNECTOR_RE) : [trimmed];
    }).map((item) => cleanSingleTitlePart(item)).filter(Boolean);
    const unique = [...new Set(rawItems)];
    return {
      isMashup: unique.length > 0,
      hasMashupKeyword: true,
      titles: unique.slice(0, 12)
    };
  }
  const nfc = (songHint || "").normalize("NFC").trim();
  if (!nfc) return { isMashup: false, hasMashupKeyword: false, titles: [] };
  const strippedExt = nfc.replace(/\.(mp4|mkv|avi|mov|webm|mp3|wav|flac|m4a)$/i, "").replace(/^\d+[\s._-]+/, "").replace(/\[[^\]]*\]/g, " ").replace(/_/g, " ").replace(/\s{2,}/g, " ").trim();
  const hasMashupKeyword = MASHUP_KEYWORD_RE.test(strippedExt);
  const outerParts = strippedExt.split(/\s+[-–—|]\s+|\s*\|\s*/).map((p) => p.trim()).filter(Boolean);
  const connectorPart = hasMashupKeyword ? outerParts.find((p) => MULTI_TITLE_CONNECTOR_RE.test(p)) : outerParts.length === 1 && STRICT_MASHUP_CONNECTOR_RE.test(outerParts[0]) ? outerParts[0] : void 0;
  if (connectorPart) {
    const splitter = hasMashupKeyword ? MULTI_TITLE_CONNECTOR_RE : STRICT_MASHUP_CONNECTOR_RE;
    const rawSubParts = connectorPart.replace(MASHUP_PREFIX_RE, "").split(splitter);
    const looksLikeProducerCollab = !hasMashupKeyword && rawSubParts.some((raw) => {
      const cleaned = cleanSingleTitlePart(raw);
      const wc = cleaned.split(/\s+/).filter(Boolean).length;
      return wc < 2 || PRODUCER_COLLAB_TOKEN_RE.test(raw);
    });
    if (!looksLikeProducerCollab) {
      const subParts = rawSubParts.map((s) => cleanSingleTitlePart(s)).filter(Boolean);
      const unique = [...new Set(subParts)];
      if (unique.length >= 2) {
        return {
          isMashup: true,
          hasMashupKeyword: true,
          titles: unique.slice(0, 10)
        };
      }
    }
  }
  if (hasMashupKeyword) {
    const cleanedParts = outerParts.map((p) => cleanSingleTitlePart(p)).filter(Boolean);
    const expanded = [];
    for (const part of cleanedParts) {
      if (part.includes(",")) {
        for (const sub of part.split(",")) {
          const c = cleanSingleTitlePart(sub);
          if (c) expanded.push(c);
        }
      } else {
        expanded.push(part);
      }
    }
    const unique = [...new Set(expanded)];
    return {
      isMashup: true,
      hasMashupKeyword: true,
      titles: unique.length >= 2 ? unique.slice(0, 10) : []
    };
  }
  return { isMashup: false, hasMashupKeyword: false, titles: [] };
}
function parseCustomMultiSongText(rawText) {
  const normalized = (rawText || "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;
  const dividerRe = /^\s*(?:---+|===+|\*\*\*+)\s*$/;
  const songHeaderRe = /^\s*(?:\[\s*(?:b[àa]i|song|track)\s*\d*[^\]]*\]|(?:b[àa]i|song|track)\s*\d+\s*[:：\-]\s*(.*))$/i;
  // Decorated headers: "=== 02. Xin Một Đêm Yêu Em — Châu Dương ===", "--- Bài B ---", "*** Title ***", "### Title"
  const decoratedHeaderRe = /^\s*(?:={3,}|-{3,}|\*{3,}|#{2,})\s*(.*?\S)\s*(?:={3,}|-{3,}|\*{3,}|#{2,})?\s*$/;
  const cleanHeaderTitle = (raw) => String(raw || "").replace(/^\s*(?:b[àa]i|song|track)?\s*\d{1,3}\s*[.):\-]\s*/i, "").split(/\s+[—–-]\s+/)[0].replace(/^[\s"'“”]+|[\s"'“”]+$/g, "").trim();
  const blocks = [];
  let curTitle = "B\xE0i 1";
  let curLines = [];
  const titleCounts = /* @__PURE__ */ new Map();
  const pushBlock = () => {
    const cleanBodyLines = curLines.filter((l) => l.trim() && !isMetadataCreditLine(l));
    const body = cleanBodyLines.join("\n").trim();
    if (body.length >= 20) {
      const baseTitle = (curTitle || `B\xE0i ${blocks.length + 1}`).trim();
      const normKey = normalizeVi(baseTitle) || baseTitle.toLowerCase();
      const prevCount = titleCounts.get(normKey) || 0;
      titleCounts.set(normKey, prevCount + 1);
      const finalTitle = prevCount > 0 ? `${baseTitle} (Ph\u1EA7n ${prevCount + 1})` : baseTitle;
      blocks.push({ title: finalTitle, lines: cleanBodyLines });
    }
    curLines = [];
  };
  for (const rawLine of normalized.split("\n")) {
    if (dividerRe.test(rawLine)) {
      pushBlock();
      curTitle = `B\xE0i ${blocks.length + 1}`;
      continue;
    }
    const decoM = rawLine.match(decoratedHeaderRe);
    if (decoM) {
      pushBlock();
      curTitle = cleanHeaderTitle(decoM[1]) || `B\xE0i ${blocks.length + 1}`;
      continue;
    }
    const headerM = rawLine.match(songHeaderRe);
    if (headerM) {
      pushBlock();
      const extracted = (headerM[1] || rawLine.replace(/^\[|\]$/g, "")).trim();
      curTitle = extracted || `B\xE0i ${blocks.length + 1}`;
      continue;
    }
    if (isAllCapsSongHeaderLine(rawLine)) {
      pushBlock();
      const extractedTitle = rawLine.trim().replace(/[:：]\s*$/, "").trim();
      curTitle = extractedTitle || `B\xE0i ${blocks.length + 1}`;
      continue;
    }
    if (isMetadataCreditLine(rawLine)) {
      continue;
    }
    curLines.push(rawLine);
  }
  pushBlock();
  if (blocks.length < 2) return null;
  return blocks.map((b, idx) => ({
    trackName: b.title || `B\xE0i ${idx + 1}`,
    plainLyrics: stripChordNotationFromText(b.lines.join("\n")).trim() || b.lines.join("\n").trim(),
    source: "custom"
  }));
}
async function fetchMultiSongCandidatePool(titles, tempDir, maxConcurrency = 3) {
  const cleanTitles = [...new Set(titles.map((t) => t.trim()).filter(Boolean))].slice(0, 10);
  if (cleanTitles.length === 0) return [];
  const pool = [];
  const seen = /* @__PURE__ */ new Set();
  const addUnique = (cand) => {
    const txt = (cand.syncedLyrics || cand.plainLyrics || "").trim();
    if (txt.length <= 40) return;
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}:${txt.slice(0, 80)}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    pool.push(cand);
  };
  let cursor = 0;
  const workers = Array.from({ length: Math.min(maxConcurrency, cleanTitles.length) }, async () => {
    while (cursor < cleanTitles.length) {
      const title = cleanTitles[cursor++];
      try {
        const list = await fetchLyricsCandidatePool(title, tempDir, { skipPrefixFallback: true });
        let exactMatches = list.filter((item) => isStrongTitleMatch(item.trackName, title));
        let lnsList = [];
        const hasViSiteExact = exactMatches.some(
          (item) => item.source === "lyrics.vn" || item.source === "loinhacsong.pro"
        );
        if (exactMatches.length === 0 || !hasViSiteExact && exactMatches.length < 3) {
          lnsList = await searchLoiNhacSongCandidates(title, tempDir, { mode: "title", maxFetch: 3 });
          exactMatches = [...exactMatches, ...lnsList.filter((item) => isStrongTitleMatch(item.trackName, title))];
        }
        if (exactMatches.length > 0) {
          for (const item of exactMatches) addUnique(item);
        } else {
          for (const item of [...list, ...lnsList]) addUnique(item);
        }
      } catch {
      }
    }
  });
  await Promise.all(workers);
  return pool;
}
function fnv1aHash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function buildWhisperHotwordsFromText(rawText, maxUniqueWords = 380) {
  const cleaned = stripLrcTimestamps(stripChordNotationFromText(rawText || "") || rawText || "");
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^[-_=~*]{3,}$/.test(trimmed) || /^(?:={3,}|-{3,}|\*{3,}|#{2,})\s*.*\S\s*(?:={3,}|-{3,}|\*{3,}|#{2,})?$/.test(trimmed)) continue;
    for (const tok of tokenizeLyricWords(trimmed)) {
      const clean = cleanAcousticToken(tok);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
      if (out.length >= maxUniqueWords) {
        break;
      }
    }
    if (out.length >= maxUniqueWords) break;
  }
  out.sort((a, b) => fnv1aHash32(a) - fnv1aHash32(b));
  return out.join(" ");
}
function buildWhisperHotwordsFromCandidates(candidates, maxUniqueWords = 380) {
  if (!candidates || candidates.length === 0) return "";
  const combined = candidates.map((c) => c.plainLyrics || c.syncedLyrics || "").filter(Boolean).join("\n");
  return buildWhisperHotwordsFromText(combined, maxUniqueWords);
}

export {
  GENERIC_NON_TITLE_RE,
  MASHUP_KEYWORD_RE,
  MASHUP_PREFIX_RE,
  MULTI_TITLE_CONNECTOR_RE,
  PRODUCER_COLLAB_TOKEN_RE,
  STRICT_MASHUP_CONNECTOR_RE,
  buildWhisperHotwordsFromCandidates,
  buildWhisperHotwordsFromText,
  cleanSingleTitlePart,
  fetchMultiSongCandidatePool,
  fnv1aHash32,
  looksLikePastedLyricsText,
  normalizeMashupLyricsBody,
  parseCustomMultiSongText,
  parseMashupTitles
};
