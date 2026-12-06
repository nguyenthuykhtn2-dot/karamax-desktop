var VOCALIZATION_FILLER_EXACT = /* @__PURE__ */ new Set([
  "a",
  "\xE0",
  "\xE1",
  "\u1EA3",
  "\xE3",
  "\u1EA1",
  "ah",
  "ha",
  "h\xE1",
  "h\xE0",
  "h\u1EA3",
  "h\u1EA1",
  "aha",
  "haha",
  "\u01A1",
  "\u1EDD",
  "\u1EDB",
  "\u1EDF",
  "\u1EE1",
  "\u1EF1",
  "\u01B0",
  "\u1EEB",
  "\u1EE9",
  "\u1EED",
  "\u1EEF",
  "uh",
  "uhh",
  "uhm",
  "um",
  "hm",
  "hmm",
  "h\u1EEB",
  "h\u1EED",
  "h\u1EEBm",
  "\xF4",
  "\u1ED3",
  "\u1ED1",
  "\u1ED5",
  "\u1ED7",
  "\u1ED9",
  "oh",
  "ohh",
  "h\xF4",
  "h\u1ED3",
  "h\u1ED1",
  "h\xF2",
  "o",
  "\xF2",
  "\xF3",
  "u",
  "\xF9",
  "\xFA",
  "hu",
  "h\xF9",
  "h\xFA",
  "\xEA",
  "\u1EC1",
  "\u1EBF",
  "eh",
  "he",
  "h\xEA",
  "i",
  "\xEC",
  "\xED",
  "hi",
  "na",
  "nana",
  "nanana",
  "la",
  "lala",
  "lalala",
  "da",
  "dada",
  "ya",
  "yah",
  "yuh",
  "yeah",
  "yo",
  "woah",
  "whoa",
  "ou"
]);
var NON_VI_LATIN_EXT_B_IPA_RE = /[\u0180-\u019F\u01A2-\u01AE\u01B1-\u02AF\u1D00-\u1DBF]/;
var ELONGATED_CHAR_LOOP_RE = /([\p{L}])\1{4,}/iu;
function isGarbledWhisperToken(text) {
  const nfc = (text || "").trim().normalize("NFC");
  if (!nfc) return false;
  return NON_VI_LATIN_EXT_B_IPA_RE.test(nfc) || ELONGATED_CHAR_LOOP_RE.test(nfc);
}
function exactLowerToken(raw) {
  return (raw || "").trim().replace(/^-+/, "").toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]/gu, "");
}
function isWhisperHyphenOrVocalizationGibberish(sub) {
  if (sub.length === 0) return true;
  let hyphenCount = 0;
  let fillerCount = 0;
  let garbledTokenCount = 0;
  for (const w of sub) {
    const trimmed = (w.text || "").trim();
    if (/^-\S/.test(trimmed)) hyphenCount++;
    if (isGarbledWhisperToken(trimmed)) {
      garbledTokenCount++;
      fillerCount++;
      continue;
    }
    const ex = exactLowerToken(trimmed);
    if (!ex || VOCALIZATION_FILLER_EXACT.has(ex)) fillerCount++;
  }
  if (garbledTokenCount >= 1) {
    return true;
  }
  if (hyphenCount >= 2 || hyphenCount >= 1 && sub.length <= 3) {
    return true;
  }
  if (fillerCount / sub.length >= 0.6) {
    return true;
  }
  return false;
}

export {
  VOCALIZATION_FILLER_EXACT,
  exactLowerToken,
  isGarbledWhisperToken,
  isWhisperHyphenOrVocalizationGibberish
};
