import { sanitizeHomoglyphsAndUnicode } from "../server/local/subtitles.mjs";

var SINGLE_CHORD_BODY = "(?:[A-G](?:[#b\u266F\u266D])?(?:maj|min|dim|aug|sus|add|m|M)?(?:\\d{1,2})?(?:(?:[#b\u266F\u266D+\\-]\\d{1,2})|(?:sus\\d|add\\d|maj\\d|dim\\d?))*(?:\\s*/\\s*[A-G](?:[#b\u266F\u266D])?)?|N\\.?C\\.?)";
var INLINE_CHORD_TAG_RE = new RegExp(`\\[\\s*${SINGLE_CHORD_BODY}\\s*\\]`, "g");
var STANDALONE_CHORD_TOKEN_RE = new RegExp(`^${SINGLE_CHORD_BODY}$`);
var LEADING_SECTION_PREFIX_RE = /^\s*(?:\[\s*)?(?:đk|điệp\s*khúc|chorus|verse\s*\d*|pre[\s-]?chorus|bridge|rap|outro|intro|gian\s*tấu|giang\s*tấu|kết|tăng\s*tone|lên\s*tone)\s*(?:[:：\-]\s*)?(?:\]\s*)?/i;
var SECTION_HEADER_ONLY_RE = /^\s*(?:[\[(]?\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc|đoạn|lời|mở\s*đầu|kết|tăng\s*tone|lên\s*tone|tone\s*up|key\s*change|giang\s*tấu|gian\s*tấu|nhạc\s*dạo|guitar\s*solo|solo|dạo\s*nhạc)(?:\s*\d+)?\s*(?:[:：\-])?\s*[\])]?|\[\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc)(?:\s*\d+)?\s*[:：\-][^\]]+\])\s*$/i;
var GENIUS_RECOMMEND_HEADER_RE = /^\s*you\s+might\s+also\s+like\s*$/i;
var LEADING_VERSE_NUM_RE = /^\s*(?:\d{1,2}\.\s+|(?:\(\*\)|\*+)\s*)/;
var TRAILING_REPEAT_RE = /\s*(?:\(\s*(?:x\s*\d+|\d+\s*x|\d+\s*lần)\s*\)|\bx\s*\d+)\s*$/i;
function isPureChordLine(rawLine) {
  const withoutLabels = (rawLine || "").replace(LEADING_SECTION_PREFIX_RE, "").replace(INLINE_CHORD_TAG_RE, " ").replace(/[|/\-–—•·.,:()[\]]+/g, " ").trim();
  if (!withoutLabels) {
    return INLINE_CHORD_TAG_RE.test(rawLine) || SECTION_HEADER_ONLY_RE.test(rawLine);
  }
  const tokens = withoutLabels.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const allChords = tokens.every((tok) => STANDALONE_CHORD_TOKEN_RE.test(tok));
  if (!allChords) return false;
  if (tokens.length >= 2) return true;
  return /^[A-G][#b♯♭mM\d/]/.test(tokens[0]);
}
function stripChordNotationFromLine(rawLine) {
  if (!rawLine) return "";
  const trimmed = rawLine.replace(/\u00A0/g, " ").replace(/\uFFFD/g, "").trim();
  if (!trimmed) return "";
  if (SECTION_HEADER_ONLY_RE.test(trimmed)) return "";
  if (isPureChordLine(trimmed)) return "";
  let line = trimmed.replace(INLINE_CHORD_TAG_RE, " ").replace(LEADING_VERSE_NUM_RE, "").replace(TRAILING_REPEAT_RE, "");
  if (/^\s*(?:\[\s*)?(?:đk|điệp\s*khúc|chorus|verse\s*\d*|pre[\s-]?chorus|bridge|rap)\s*[:：]\s*(?:\]\s*)?/i.test(
    line
  )) {
    line = line.replace(
      /^\s*(?:\[\s*)?(?:đk|điệp\s*khúc|chorus|verse\s*\d*|pre[\s-]?chorus|bridge|rap)\s*[:：]\s*(?:\]\s*)?/i,
      ""
    );
  }
  line = line.replace(/\s+/g, " ").trim();
  if (!line || SECTION_HEADER_ONLY_RE.test(line) || isPureChordLine(line)) return "";
  return line;
}
function stripChordNotationFromText(rawText) {
  const rawLines = sanitizeHomoglyphsAndUnicode(String(rawText || "")).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let skipGeniusAds = 0;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (GENIUS_RECOMMEND_HEADER_RE.test(trimmed)) {
      skipGeniusAds = 10;
      continue;
    }
    if (skipGeniusAds > 0) {
      if (!trimmed || SECTION_HEADER_ONLY_RE.test(trimmed)) {
        skipGeniusAds = 0;
        continue;
      }
      skipGeniusAds--;
      continue;
    }
    const cleaned = stripChordNotationFromLine(rawLine);
    if (cleaned) out.push(cleaned);
  }
  return out.join("\n");
}

export {
  stripChordNotationFromLine,
  stripChordNotationFromText
};
