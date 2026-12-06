import { sanitizeHomoglyphsAndUnicode } from "../server/local/subtitles.mjs";

var UNICODE_TO_VNI_MAP = {
  // Lowercase a / ă / â
  "\xE1": "a\xF9",
  "\xE0": "a\xF8",
  "\u1EA3": "a\xFB",
  "\xE3": "a\xF5",
  "\u1EA1": "a\xEF",
  "\u0103": "a\xEA",
  "\u1EAF": "a\xE9",
  "\u1EB1": "a\xE8",
  "\u1EB3": "a\xFA",
  "\u1EB5": "a\xFC",
  "\u1EB7": "a\xEB",
  "\xE2": "a\xE2",
  "\u1EA5": "a\xE1",
  "\u1EA7": "a\xE0",
  "\u1EA9": "a\xE5",
  "\u1EAB": "a\xE3",
  "\u1EAD": "a\xE4",
  // Uppercase A / Ă / Â
  "\xC1": "A\xD9",
  "\xC0": "A\xD8",
  "\u1EA2": "A\xDB",
  "\xC3": "A\xD5",
  "\u1EA0": "A\xCF",
  "\u0102": "A\xCA",
  "\u1EAE": "A\xC9",
  "\u1EB0": "A\xC8",
  "\u1EB2": "A\xDA",
  "\u1EB4": "A\xDC",
  "\u1EB6": "A\xCB",
  "\xC2": "A\xC2",
  "\u1EA4": "A\xC1",
  "\u1EA6": "A\xC0",
  "\u1EA8": "A\xC5",
  "\u1EAA": "A\xC3",
  "\u1EAC": "A\xC4",
  // đ / Đ
  "\u0111": "\xF1",
  "\u0110": "\xD1",
  // Lowercase e / ê
  "\xE9": "e\xF9",
  "\xE8": "e\xF8",
  "\u1EBB": "e\xFB",
  "\u1EBD": "e\xF5",
  "\u1EB9": "e\xEF",
  "\xEA": "e\xE2",
  "\u1EBF": "e\xE1",
  "\u1EC1": "e\xE0",
  "\u1EC3": "e\xE5",
  "\u1EC5": "e\xE3",
  "\u1EC7": "e\xE4",
  // Uppercase E / Ê
  "\xC9": "E\xD9",
  "\xC8": "E\xD8",
  "\u1EBA": "E\xDB",
  "\u1EBC": "E\xD5",
  "\u1EB8": "E\xCF",
  "\xCA": "E\xC2",
  "\u1EBE": "E\xC1",
  "\u1EC0": "E\xC0",
  "\u1EC2": "E\xC5",
  "\u1EC4": "E\xC3",
  "\u1EC6": "E\xC4",
  // Lowercase i & Uppercase I
  "\xED": "\xED",
  "\xEC": "\xEC",
  "\u1EC9": "\xE6",
  "\u0129": "\xF3",
  "\u1ECB": "\xF2",
  "\xCD": "\xCD",
  "\xCC": "\xCC",
  "\u1EC8": "\xC6",
  "\u0128": "\xD3",
  "\u1ECA": "\xD2",
  // Lowercase o / ô / ơ
  "\xF3": "o\xF9",
  "\xF2": "o\xF8",
  "\u1ECF": "o\xFB",
  "\xF5": "o\xF5",
  "\u1ECD": "o\xEF",
  "\xF4": "o\xE2",
  "\u1ED1": "o\xE1",
  "\u1ED3": "o\xE0",
  "\u1ED5": "o\xE5",
  "\u1ED7": "o\xE3",
  "\u1ED9": "o\xE4",
  "\u01A1": "\xF4",
  "\u1EDB": "\xF4\xF9",
  "\u1EDD": "\xF4\xF8",
  "\u1EDF": "\xF4\xFB",
  "\u1EE1": "\xF4\xF5",
  "\u1EE3": "\xF4\xEF",
  // Uppercase O / Ô / Ơ
  "\xD3": "O\xD9",
  "\xD2": "O\xD8",
  "\u1ECE": "O\xDB",
  "\xD5": "O\xD5",
  "\u1ECC": "O\xCF",
  "\xD4": "O\xC2",
  "\u1ED0": "O\xC1",
  "\u1ED2": "O\xC0",
  "\u1ED4": "O\xC5",
  "\u1ED6": "O\xC3",
  "\u1ED8": "O\xC4",
  "\u01A0": "\xD4",
  "\u1EDA": "\xD4\xD9",
  "\u1EDC": "\xD4\xD8",
  "\u1EDE": "\xD4\xDB",
  "\u1EE0": "\xD4\xD5",
  "\u1EE2": "\xD4\xCF",
  // Lowercase u / ư
  "\xFA": "u\xF9",
  "\xF9": "u\xF8",
  "\u1EE7": "u\xFB",
  "\u0169": "u\xF5",
  "\u1EE5": "u\xEF",
  "\u01B0": "\xF6",
  "\u1EE9": "\xF6\xF9",
  "\u1EEB": "\xF6\xF8",
  "\u1EED": "\xF6\xFB",
  "\u1EEF": "\xF6\xF5",
  "\u1EF1": "\xF6\xEF",
  // Uppercase U / Ư
  "\xDA": "U\xD9",
  "\xD9": "U\xD8",
  "\u1EE6": "U\xDB",
  "\u0168": "U\xD5",
  "\u1EE4": "U\xCF",
  "\u01AF": "\xD6",
  "\u1EE8": "\xD6\xD9",
  "\u1EEA": "\xD6\xD8",
  "\u1EEC": "\xD6\xDB",
  "\u1EEE": "\xD6\xD5",
  "\u1EF0": "\xD6\xCF",
  // Lowercase y & Uppercase Y
  "\xFD": "y\xF9",
  "\u1EF3": "y\xF8",
  "\u1EF7": "y\xFB",
  "\u1EF9": "y\xF5",
  "\u1EF5": "\xEE",
  "\xDD": "Y\xD9",
  "\u1EF2": "Y\xD8",
  "\u1EF6": "Y\xDB",
  "\u1EF8": "Y\xD5",
  "\u1EF4": "\xCE"
};
function isVniFont(fontName) {
  if (!fontName) return false;
  return /^vni[\s\-_]/i.test(fontName.trim());
}
function unicodeToVniWindows(text) {
  if (!text) return text;
  const nfc = sanitizeHomoglyphsAndUnicode(String(text));
  let out = "";
  for (let i = 0; i < nfc.length; i++) {
    const ch = nfc[i];
    out += UNICODE_TO_VNI_MAP[ch] ?? ch;
  }
  return out;
}
function formatTextForFont(text, fontName) {
  if (!text) return text;
  const safe = sanitizeHomoglyphsAndUnicode(String(text));
  return isVniFont(fontName) ? unicodeToVniWindows(safe) : safe;
}

export {
  formatTextForFont,
  isVniFont
};
