/**
 * KaraStudio AI — Unified Canvas 2D WYSIWYG Karaoke Renderer (Phase 6 / Area 4b)
 *
 * Single rendering engine used by both live Canvas preview and offscreen export.
 * Supports:
 * - Background scaling (cover/contain), solid chroma-key, and transparent alpha/noBg mode
 * - Audio spectrum visualizer bars (`specData` or waveform fallback), progress bar, timecode
 * - Watermark text/logo and animated intro title card
 * - Countdown beat signals (Karamax vector icons, dots, numbers, volume bars, stars, laser, etc.)
 * - 2-row alternating and 1-row karaoke layouts with actor tags/icons and enter/exit transitions
 * - Multi-stroke (`stroke3 -> stroke2 -> stroke1`), vertical gradients, crisp wipe, 8-slice soft
 *   feathered wipe, neon glow overdraw, wordfade, discrete, bounce/wave/zoom word transforms
 * - Multi-sample shutter motion blur during export (`isExport && sweepSpeed > 1.5`)
 * - Video Lyrics kinetic modes (`fade`, `rise`, `pop`, `wave`, `typewriter`, `zoom`, `scroll`)
 * - Built-in VNI-Windows font encoding (or custom `opts.formatText`)
 */

import { resolveActorTagSvgIcon } from "./actorTagIconsData.js";
import {
  drawIntroCardBanner,
  resolveIntroCardWindow,
  resolveIntroCardWindows,
  isIntroCardActiveAt
} from "./introCardEngine.js";
export { resolveIntroCardWindow, resolveIntroCardWindows };

const TWO_PI = Math.PI * 2;
const DEFAULT_ACTOR_KEY = "[Default]";
const SAME_SECTION_MAX_BRIEF_HOLD_SEC = 0.32;
const SAME_SECTION_HANDOFF_GAP_SEC = 0.03;
const CROSS_SECTION_CLEAR_GAP_SEC = 0.15;
const SHUTTER_SUBSAMPLES = 10;

// ---------------------------------------------------------------------------
// Built-in Unicode -> VNI-Windows table (matches KaraStudio renderer bundle)
// ---------------------------------------------------------------------------
const UNICODE_TO_VNI_MAP = {
  "á": "aù", "à": "aø", "ả": "aû", "ã": "aõ", "ạ": "aï",
  "ă": "aê", "ắ": "aé", "ằ": "aè", "ẳ": "aú", "ẵ": "aü", "ặ": "aë",
  "â": "aâ", "ấ": "aá", "ầ": "aà", "ẩ": "aå", "ẫ": "aã", "ậ": "aä",
  "Á": "AÙ", "À": "AØ", "Ả": "AÛ", "Ã": "AÕ", "Ạ": "AÏ",
  "Ă": "AÊ", "Ắ": "AÉ", "Ằ": "AÈ", "Ẳ": "AÚ", "Ẵ": "AÜ", "Ặ": "AË",
  "Â": "AÂ", "Ấ": "AÁ", "Ầ": "AÀ", "Ẩ": "AÅ", "Ẫ": "AÃ", "Ậ": "AÄ",
  "đ": "ñ", "Đ": "Ñ",
  "é": "eù", "è": "eø", "ẻ": "eû", "ẽ": "eõ", "ẹ": "eï",
  "ê": "eâ", "ế": "eá", "ề": "eà", "ể": "eå", "ễ": "eã", "ệ": "eä",
  "É": "EÙ", "È": "EØ", "Ẻ": "EÛ", "Ẽ": "EÕ", "Ẹ": "EÏ",
  "Ê": "EÂ", "Ế": "EÁ", "Ề": "EÀ", "Ể": "EÅ", "Ễ": "EÃ", "Ệ": "EÄ",
  "í": "í", "ì": "ì", "ỉ": "æ", "ĩ": "ó", "ị": "ò",
  "Í": "Í", "Ì": "Ì", "Ỉ": "Æ", "Ĩ": "Ó", "Ị": "Ò",
  "ó": "où", "ò": "oø", "ỏ": "oû", "õ": "oõ", "ọ": "oï",
  "ô": "oâ", "ố": "oá", "ồ": "oà", "ổ": "oå", "ỗ": "oã", "ộ": "oä",
  "ơ": "ô", "ớ": "ôù", "ờ": "ôø", "ở": "ôû", "ỡ": "ôõ", "ợ": "ôï",
  "Ó": "OÙ", "Ò": "OØ", "Ỏ": "OÛ", "Õ": "OÕ", "Ọ": "OÏ",
  "Ô": "OÂ", "Ố": "OÁ", "Ồ": "OÀ", "Ổ": "OÅ", "Ỗ": "OÃ", "Ộ": "OÄ",
  "Ơ": "Ô", "Ớ": "ÔÙ", "Ờ": "ÔØ", "Ở": "ÔÛ", "Ỡ": "ÔÕ", "Ợ": "ÔÏ",
  "ú": "uù", "ù": "uø", "ủ": "uû", "ũ": "uõ", "ụ": "uï",
  "ư": "ö", "ứ": "öù", "ừ": "öø", "ử": "öû", "ữ": "öõ", "ự": "öï",
  "Ú": "UÙ", "Ù": "UØ", "Ủ": "UÛ", "Ũ": "UÕ", "Ụ": "UÏ",
  "Ư": "Ö", "Ứ": "ÖÙ", "Ừ": "ÖØ", "Ử": "ÖÛ", "Ữ": "ÖÕ", "Ự": "ÖÏ",
  "ý": "yù", "ỳ": "yø", "ỷ": "yû", "ỹ": "yõ", "ỵ": "î",
  "Ý": "YÙ", "Ỳ": "YØ", "Ỷ": "YÛ", "Ỹ": "YÕ", "Ỵ": "Î"
};

export function isVniFont(fontName) {
  if (!fontName) return false;
  return /^vni[\s\-_]/i.test(String(fontName).trim());
}

const HOMOGLYPH_TO_LATIN_MAP = {
  "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p", "\u0441": "c",
  "\u0443": "y", "\u0445": "x", "\u0456": "i", "\u0458": "j", "\u0455": "s",
  "\u0501": "d", "\u04BB": "h", "\u0475": "v", "\u051D": "w", "\u0454": "e",
  "\u0410": "A", "\u0412": "B", "\u0415": "E", "\u041A": "K", "\u041C": "M",
  "\u041D": "H", "\u041E": "O", "\u0420": "P", "\u0421": "C", "\u0422": "T",
  "\u0425": "X", "\u0406": "I", "\u0408": "J", "\u0405": "S", "\u04AE": "Y", "\u0423": "Y",
  "\u03B1": "a", "\u03B5": "e", "\u03BF": "o", "\u03C1": "p", "\u03BD": "v", "\u03B9": "i", "\u03BA": "k", "\u03C4": "t", "\u03C5": "u", "\u03C7": "x",
  "\u0391": "A", "\u0392": "B", "\u0395": "E", "\u0396": "Z", "\u0397": "H", "\u0399": "I",
  "\u039A": "K", "\u039C": "M", "\u039D": "N", "\u039F": "O", "\u03A1": "P", "\u03A4": "T", "\u03A5": "Y", "\u03A7": "X"
};
const NON_HOMOGLYPH_CYRILLIC_RE = /[\u0411\u0413\u0414\u0416\u0417\u0418\u0419\u041B\u041F\u0424\u0426\u0427\u0428\u0429\u042A\u042B\u042C\u042D\u042E\u042F\u0431\u0432\u0433\u0434\u0436\u0437\u0438\u0439\u043A\u043B\u043C\u043D\u043F\u0442\u0444\u0446\u0447\u0448\u0449\u044A\u044B\u044C\u044D\u044E\u044F\u0401\u0451]/g;

export function sanitizeHomoglyphsAndUnicode(text) {
  if (typeof text !== "string" || !text) return text || "";
  const cleaned = text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, "")
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ")
    .normalize("NFC");
  if (!/[\u0370-\u052F]/.test(cleaned)) return cleaned;
  const hasLatin = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/.test(cleaned);
  const cyrUnique = cleaned.match(NON_HOMOGLYPH_CYRILLIC_RE);
  if (!hasLatin && cyrUnique && cyrUnique.length >= 2) return cleaned;
  let out = "";
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    out += HOMOGLYPH_TO_LATIN_MAP[ch] ?? ch;
  }
  return out.normalize("NFC");
}

export function unicodeToVniWindows(text) {
  if (!text) return "";
  const nfc = sanitizeHomoglyphsAndUnicode(String(text));
  let out = "";
  for (let i = 0; i < nfc.length; i++) {
    const ch = nfc[i];
    out += UNICODE_TO_VNI_MAP[ch] ?? ch;
  }
  return out;
}

export function formatTextForFont(text, fontName) {
  if (!text) return "";
  const str = sanitizeHomoglyphsAndUnicode(String(text));
  return isVniFont(fontName) ? unicodeToVniWindows(str) : str;
}

// ---------------------------------------------------------------------------
// Karamax vector countdown signal icons (100x100 SVG path space)
// ---------------------------------------------------------------------------
export const KARAMAX_SIGNAL_PATHS = {
  "karamax-orb": {
    svgPath: "M 50 8 A 42 42 0 1 0 50 92 A 42 42 0 1 0 50 8 Z",
    svgHighlightPath: "M 36 24 A 14 9 -30 1 0 36 42 A 14 9 -30 1 0 36 24 Z"
  },
  "karamax-star": {
    svgPath: "M 50 6 L 63 35 L 95 38 L 71 59 L 78 91 L 50 74 L 22 91 L 29 59 L 5 38 L 37 35 Z"
  },
  "karamax-heart": {
    svgPath: "M 50 88 C 20 68 6 52 6 33 C 6 17 18 8 31 8 C 40 8 46 13 50 21 C 54 13 60 8 69 8 C 82 8 94 17 94 33 C 94 52 80 68 50 88 Z"
  },
  "karamax-note": {
    svgPath: "M 36 18 L 86 8 L 86 68 C 86 78 78 86 67 86 C 57 86 50 80 50 72 C 50 64 57 58 67 58 C 71 58 74 59 77 61 L 77 25 L 45 31 L 45 76 C 45 86 37 94 26 94 C 16 94 9 88 9 80 C 9 72 16 66 26 66 C 30 66 33 67 36 69 Z"
  },
  "karamax-diamond": {
    svgPath: "M 25 14 L 75 14 L 94 40 L 50 92 L 6 40 Z",
    svgHighlightPath: "M 32 22 L 68 22 L 50 40 Z"
  },
  "karamax-flower": {
    svgPath: "M 50 32 C 42 10 58 10 50 32 C 70 16 86 30 66 44 C 92 46 86 68 62 60 C 74 84 52 94 50 68 C 48 94 26 84 38 60 C 14 68 8 46 34 44 C 14 30 30 16 50 32 Z"
  },
  "karamax-mic": {
    svgPath: "M 36 24 C 36 14 42 8 50 8 C 58 8 64 14 64 24 L 64 46 C 64 56 58 62 50 62 C 42 62 36 56 36 46 Z M 24 44 L 30 44 C 30 57 39 67 50 67 C 61 67 70 57 70 44 L 76 44 C 76 60 66 72 53 74 L 53 86 L 68 86 L 68 92 L 32 92 L 32 86 L 47 86 L 47 74 C 34 72 24 60 24 44 Z"
  },
  "karamax-butterfly": {
    svgPath: "M 48 44 C 38 14 8 10 8 34 C 8 50 24 56 42 54 C 24 58 14 70 20 82 C 26 92 42 84 48 64 L 52 64 C 58 84 74 92 80 82 C 86 70 76 58 58 54 C 76 56 92 50 92 34 C 92 10 62 14 52 44 Z"
  },
  "karamax-crown": {
    svgPath: "M 10 78 L 6 26 L 32 48 L 50 16 L 68 48 L 94 26 L 90 78 Z M 12 84 L 88 84 L 88 92 L 12 92 Z"
  },
  "karamax-ring": {
    svgPath: "M 50 8 A 42 42 0 1 0 50 92 A 42 42 0 1 0 50 8 Z M 50 22 A 28 28 0 1 1 50 78 A 28 28 0 1 1 50 22 Z M 50 36 A 14 14 0 1 0 50 64 A 14 14 0 1 0 50 36 Z"
  }
};

const path2DCache = new Map();
function getCachedPath2D(svgPathStr) {
  if (!svgPathStr || typeof Path2D === "undefined") return null;
  let p = path2DCache.get(svgPathStr);
  if (!p) {
    p = new Path2D(svgPathStr);
    path2DCache.set(svgPathStr, p);
  }
  return p;
}

// ---------------------------------------------------------------------------
// High-Performance Offscreen Bitmap & Font-Metric Caches (60fps+ Real-Time NLE)
// ---------------------------------------------------------------------------
function createOffscreen2D(w, h) {
  const cw = Math.max(1, Math.ceil(w));
  const ch = Math.max(1, Math.ceil(h));
  try {
    let canvas = null;
    if (typeof OffscreenCanvas !== "undefined") {
      canvas = new OffscreenCanvas(cw, ch);
    } else if (typeof document !== "undefined" && typeof document.createElement === "function") {
      canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
    }
    if (!canvas) return null;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    return {
      canvas,
      ctx,
      offscreenCtor: typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : null
    };
  } catch {
    return null;
  }
}

const _fontMetricsCache = new Map();
function getCachedFontMetrics(ctx, fontCss, fontPx) {
  const hit = _fontMetricsCache.get(fontCss);
  if (hit) return hit;

  ctx.save();
  ctx.font = fontCss;
  ctx.textBaseline = "alphabetic";
  const mA = ctx.measureText("H");
  ctx.textBaseline = "middle";
  const mM = ctx.measureText("H");
  ctx.restore();

  const hasRealAsc = Number.isFinite(mA.fontBoundingBoxAscent) && mA.fontBoundingBoxAscent > 0;
  const hasRealDesc = Number.isFinite(mA.fontBoundingBoxDescent) && mA.fontBoundingBoxDescent > 0;
  const hasRealMid = Number.isFinite(mM.actualBoundingBoxDescent) && mM.actualBoundingBoxDescent > 0;

  const metrics = {
    fontAsc: hasRealAsc ? mA.fontBoundingBoxAscent : fontPx * 0.85,
    fontDesc: hasRealDesc ? mA.fontBoundingBoxDescent : fontPx * 0.22,
    midBaselineOffset: hasRealMid ? mM.actualBoundingBoxDescent : fontPx * 0.3
  };
  // Only cache real Canvas/Skia metrics (never pollute cache with unit-test mock contexts)
  if (hasRealAsc) {
    if (_fontMetricsCache.size >= 64) {
      _fontMetricsCache.delete(_fontMetricsCache.keys().next().value);
    }
    _fontMetricsCache.set(fontCss, metrics);
  }
  return metrics;
}

const _actorTagIconCache = new Map();
const MAX_ACTOR_ICON_CACHE = 24;
function getCachedActorIconBitmap(svgIcon, iconPx, roleKind, pWhite, pRed, pBlue) {
  const ctor = typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : null;
  const key = `${svgIcon.id || roleKind}|${iconPx}|${svgIcon.redColor || ""}|${svgIcon.blueColor || ""}`;
  const hit = _actorTagIconCache.get(key);
  if (hit && hit.offscreenCtor === ctor) {
    _actorTagIconCache.delete(key);
    _actorTagIconCache.set(key, hit);
    return hit;
  }

  const scale = iconPx / 112;
  const strokeW = 5.4;
  const pad = Math.ceil(Math.max(12, 8 / Math.max(0.15, scale) + 10));
  const sz = Math.ceil(iconPx) + pad * 2;
  const off = createOffscreen2D(sz, sz);
  if (!off) return null;

  const ictx = off.ctx;
  ictx.save();
  ictx.translate(pad + 6 * scale, pad + 6 * scale);
  ictx.scale(scale, scale);
  ictx.lineJoin = "round";
  ictx.lineCap = "round";
  ictx.shadowColor = "rgba(0,0,0,0.88)";
  ictx.shadowBlur = 1.6 / scale;
  ictx.shadowOffsetX = 1 / scale;
  ictx.shadowOffsetY = 2 / scale;

  const paintLayer = (path2d, fillCol, lw) => {
    if (!path2d) return;
    ictx.strokeStyle = "#FFFFFF";
    ictx.lineWidth = lw;
    ictx.stroke(path2d);
    ictx.shadowColor = "transparent";
    ictx.shadowBlur = 0;
    ictx.shadowOffsetX = 0;
    ictx.shadowOffsetY = 0;
    ictx.fillStyle = fillCol;
    ictx.fill(path2d, "evenodd");
  };

  if (pWhite) paintLayer(pWhite, "#FFFFFF", strokeW);
  if (pRed) paintLayer(pRed, svgIcon.redColor || "#FF2B1E", pWhite ? 1.1 : strokeW);
  if (pBlue) paintLayer(pBlue, svgIcon.blueColor || "#0E24DF", pWhite ? 1.1 : strokeW);
  ictx.restore();

  const entry = { canvas: off.canvas, pad, size: sz, offscreenCtor: off.offscreenCtor };
  if (_actorTagIconCache.size >= MAX_ACTOR_ICON_CACHE) {
    _actorTagIconCache.delete(_actorTagIconCache.keys().next().value);
  }
  _actorTagIconCache.set(key, entry);
  return entry;
}

function serializeStrokeSpec(s) {
  if (!s || !s.enabled || !(s.width > 0)) return "0";
  return `${s.width}|${s.mode || ""}|${s.color || ""}|${s.color2 || ""}|${s.soften || 0}`;
}

function serializeFillSpec(f) {
  if (!f || f.enabled === false) return "0";
  return `${f.mode || ""}|${f.color || ""}|${f.color2 || ""}|${f.color3 || ""}|${f.color4 || ""}|${f.angle ?? ""}`;
}

function serializeShadowSpec(sh) {
  if (!sh || !sh.enabled) return "0";
  return `${sh.color || ""}|${sh.distance ?? 4}|${sh.angle ?? 45}|${sh.soften ?? 0}|${sh.spread ?? 0}`;
}

const _lineLayerCache = new Map();
const MAX_LINE_LAYER_CACHE = 16;
function getOrCreateLineLayerCache(key, bw, bh, padX, padY) {
  const ctor = typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : null;
  const hit = _lineLayerCache.get(key);
  if (hit && hit.offscreenCtor === ctor && hit.bw === bw && hit.bh === bh) {
    _lineLayerCache.delete(key);
    _lineLayerCache.set(key, hit);
    return hit;
  }
  if (bw * bh > 4500 * 1400) return null;
  const entry = {
    key,
    bw,
    bh,
    padX,
    padY,
    offscreenCtor: ctor,
    baseCanvas: null,
    sungCanvas: null
  };
  if (_lineLayerCache.size >= MAX_LINE_LAYER_CACHE) {
    _lineLayerCache.delete(_lineLayerCache.keys().next().value);
  }
  _lineLayerCache.set(key, entry);
  return entry;
}

function bakeLineLayerToCanvas(bw, bh, padX, padY, fontCss, trackingPx, drawFn) {
  const off = createOffscreen2D(bw, bh);
  if (!off) return null;
  const bctx = off.ctx;
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  bctx.globalAlpha = 1;
  bctx.globalCompositeOperation = "source-over";
  if ("filter" in bctx) bctx.filter = "none";
  bctx.font = fontCss;
  bctx.textBaseline = "middle";
  bctx.textAlign = "left";
  bctx.lineJoin = "round";
  bctx.lineCap = "round";
  bctx.miterLimit = 2;
  if ("letterSpacing" in bctx && trackingPx) {
    bctx.letterSpacing = `${trackingPx.toFixed(2)}px`;
  }
  bctx.save();
  bctx.translate(padX, padY);
  drawFn(bctx);
  bctx.restore();
  return off.canvas;
}

// ---------------------------------------------------------------------------
// Math / Color / Curve Helpers
// ---------------------------------------------------------------------------
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(x) {
  const c = clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
}

function evaluateMotionCurve(t, curve = "ease-out") {
  const x = clamp(t, 0, 1);
  switch (curve) {
    case "linear":
      return x;
    case "ease-in":
      return x * x * x;
    case "ease-out":
      return 1 - Math.pow(1 - x, 3);
    case "ease-inout":
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case "spring": {
      const c4 = (2 * Math.PI) / 3;
      return x === 0 ? 0 : x === 1 ? 1 : Math.pow(2, -8 * x) * Math.sin((x * 8 - 0.75) * c4) + 1;
    }
    default:
      return 1 - Math.pow(1 - x, 3);
  }
}

function normalizeHexColor(hex, fallback = "#000000") {
  if (!hex || typeof hex !== "string") return fallback;
  const clean = hex.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(clean)) return clean;
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean}`;
  return clean || fallback;
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function formatTimecodeDisplay(sec, format = "mm:ss", flashSep = false) {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalSec = Math.floor(safe);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const sep = flashSep && Math.floor(safe * 2) % 2 === 1 ? " " : ":";
  if (format === "hh:mm:ss" || h > 0) {
    return `${String(h).padStart(2, "0")}${sep}${String(m).padStart(2, "0")}${sep}${String(s).padStart(2, "0")}`;
  }
  return `${String(h * 60 + m).padStart(2, "0")}${sep}${String(s).padStart(2, "0")}`;
}

function mergeDefined(target, patch) {
  if (!patch || typeof patch !== "object") return target;
  const result = { ...target };
  for (const key of Object.keys(patch)) {
    const val = patch[key];
    if (val === undefined) continue;
    const prev = result[key];
    if (
      val !== null &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      prev !== null &&
      typeof prev === "object" &&
      !Array.isArray(prev)
    ) {
      result[key] = mergeDefined(prev, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

function getRoleDefaultColor(base, actorName) {
  if (actorName === "Nữ") return base.activeColorFemale || base.activeColor || "#EC4899";
  if (actorName === "Song ca") return base.activeColorDuet || base.activeColor || "#F59E0B";
  if (actorName === "Nam") return base.activeColor || "#06B6D4";
  if (base.activeRole === "Nữ") return base.activeColorFemale || base.activeColor || "#EC4899";
  if (base.activeRole === "Song ca") return base.activeColorDuet || base.activeColor || "#F59E0B";
  return base.activeColor || "#06B6D4";
}

function classifyActorRole(roleOrActor) {
  const norm = String(roleOrActor || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .trim();
  if (!norm) return "male";
  if (norm.includes("song") || norm.includes("duet") || norm.includes("chung") || norm.includes("ca hai")) {
    return "duet";
  }
  if (norm.includes("nu") || norm.includes("female") || norm.includes("girl") || norm.includes("chi")) {
    return "female";
  }
  return "male";
}

// ---------------------------------------------------------------------------
// Style Resolution (100% compatible with KaraStudio AI subtitleStyle + Karamax)
// ---------------------------------------------------------------------------
export function resolveStyleForActor(rawStyle = {}, actorName) {
  const base = rawStyle || {};
  const actorKey = actorName && actorName !== DEFAULT_ACTOR_KEY ? actorName : undefined;
  const actorOverride = actorKey ? base.actorStyles?.[actorKey] : undefined;
  const roleColor = actorOverride?.activeColor || getRoleDefaultColor(base, actorKey);

  const mergedBase = {
    ...base,
    ...(actorOverride?.normalColor ? { normalColor: actorOverride.normalColor } : {}),
    ...(actorOverride?.activeColor ? { activeColor: actorOverride.activeColor } : {}),
    ...(actorOverride?.strokeColor ? { strokeColor: actorOverride.strokeColor } : {}),
    ...(actorOverride?.activeStrokeColor !== undefined ? { activeStrokeColor: actorOverride.activeStrokeColor } : {}),
    ...(actorOverride?.strokeWidth !== undefined ? { strokeWidth: actorOverride.strokeWidth } : {}),
    ...(actorOverride?.shadowGlow !== undefined ? { shadowGlow: actorOverride.shadowGlow } : {}),
    ...(actorOverride?.shadowColor ? { shadowColor: actorOverride.shadowColor } : {}),
    ...(actorOverride?.wipeStyle ? { wipeStyle: actorOverride.wipeStyle } : {})
  };

  const isCenter = mergedBase.layout === "center" || mergedBase.wipeStyle === "center-zoom";
  let basic = {
    screenPreset: "auto",
    pixelAspectRatio: "square",
    screenWidth: 0,
    screenHeight: 0,
    layoutMode: mergedBase.wipeStyle === "center-zoom" ? "one-row" : isCenter ? "center" : "two-rows",
    row1Align: isCenter ? "center" : "left",
    row1OffsetX: 0,
    row1OffsetY: 0,
    row2Align: isCenter ? "center" : "right",
    row2OffsetX: 0,
    row2OffsetY: 0,
    layoutScalePct: 100,
    verticalText: false,
    pathCurvature: 0,
    lineSpacing: 1.4,
    mergedRowsSpacing: 12,
    rightToLeft: false,
    syncEnding: "section-ending",
    viewportAlign: "bottom",
    viewportOffsetX: 0,
    viewportOffsetY: mergedBase.verticalMargin ?? 45,
    viewportScalePct: 100,
    viewportRotationDeg: 0,
    viewportRotation3dX: 0,
    viewportRotation3dY: 0,
    stepInMs: 3600,
    stepOutMs: 1800,
    showActorLabel: false,
    actorTagMode: "text",
    actorTagVisibilityRule: "on-change",
    actorTagIcon: "pack-classic",
    actorTagIconSizePct: 115,
    actorLabelSpacing: 10,
    actorTagOffsetX: 0,
    actorTagOffsetY: 0,
    actorTagOffsetXVertical: 0,
    actorTagOffsetYVertical: 0
  };
  basic = mergeDefined(basic, base.karamax?.basic);
  basic = mergeDefined(basic, actorOverride?.karamax?.basic);
  if (
    base.karamax?.basic?.viewportOffsetY === undefined &&
    actorOverride?.karamax?.basic?.viewportOffsetY === undefined &&
    base.verticalMargin !== undefined
  ) {
    basic.viewportOffsetY = base.verticalMargin;
  }

  const strokeW = mergedBase.strokeWidth ?? 3.5;
  const strokeCol = mergedBase.strokeColor || "#000000";
  const shadowGlow = mergedBase.shadowGlow ?? 55;
  let subtitle = {
    aspectPct: 100,
    tracking: 0,
    slantDeg: 0,
    rotationDeg: 0,
    fill: {
      enabled: true,
      mode: "solid",
      color: mergedBase.normalColor || "#FFFFFF",
      color2: "#CBD5E1",
      color3: "#E2E8F0",
      color4: "#94A3B8",
      angle: 90,
      overall: false
    },
    stroke1: { enabled: strokeW > 0, width: strokeW, mode: "solid", color: strokeCol, color2: "#1E293B", soften: 0 },
    stroke2: { enabled: false, width: 2, mode: "solid", color: "#FFFF00", color2: "#F59E0B", soften: 0 },
    stroke3: { enabled: false, width: 2, mode: "solid", color: "#00FF66", color2: "#06B6D4", soften: 0 },
    shadow: {
      enabled: true,
      color: mergedBase.shadowColor || "#000000",
      distance: 4,
      angle: 45,
      spread: shadowGlow,
      soften: Math.max(0, Math.round((shadowGlow / 12) * 10) / 10)
    },
    blendMode: "normal",
    phonetic: {
      enabled: false,
      offsetX: 0,
      offsetY: 0,
      scalePct: 50,
      rotationDeg: 0,
      minSpacing: 5,
      restrictBoundary: false,
      enableEffects: true
    }
  };
  subtitle = mergeDefined(subtitle, base.karamax?.subtitle);
  subtitle = mergeDefined(subtitle, actorOverride?.karamax?.subtitle);

  const activeStrokeHex = String(mergedBase.activeStrokeColor || "").trim();
  const effectiveActiveStroke = activeStrokeHex || strokeCol;
  const hasSwappedWhiteStroke = Boolean(
    activeStrokeHex && activeStrokeHex.toLowerCase() !== strokeCol.toLowerCase()
  );
  const useTopGrad = Boolean(base.useGrad || base.sungColor2);
  let effects = {
    enabled: true,
    fill: {
      enabled: true,
      mode: useTopGrad ? "linear-gradient" : "solid",
      color: roleColor,
      color2: base.sungColor2 || "#FFFFFF",
      color3: roleColor,
      color4: "#F59E0B",
      angle: 180,
      overall: false
    },
    stroke1: {
      enabled: (mergedBase.strokeWidth ?? 4) > 0,
      width: mergedBase.strokeWidth ?? 4,
      mode: "solid",
      color: effectiveActiveStroke,
      color2: "#FFFFFF",
      soften: 0
    },
    stroke2: {
      enabled: hasSwappedWhiteStroke,
      width: 2.2,
      mode: "solid",
      color: "#000000",
      color2: "#111827",
      soften: 0.6
    },
    stroke3: {
      enabled: false,
      width: 2,
      mode: "solid",
      color: "#00FF66",
      color2: "#06B6D4",
      soften: 1.5
    },
    gradientOverlayEnabled: mergedBase.wipeStyle !== "discrete",
    gradientOverlayRegion: 22,
    gradientOverlayLightenPct: 0,
    transformEnabled: false,
    transformZoomPct: 120,
    transformRotationDeg: 0,
    transformDelayMs: 500,
    transformCurve: "ease-out",
    overlayScope: "default",
    showingScope: "all-rows",
    runningColor: mergedBase.wipeStyle !== "discrete",
    blendMode: "normal",
    transitionEnabled: true,
    transitionScope: "every-row",
    transitionInType: "crossfade",
    transitionInDurationMs: 220,
    transitionInAmount: 24,
    transitionInCurve: "ease-out",
    transitionOutSameAsIn: true,
    transitionOutType: "crossfade",
    transitionOutDurationMs: 220
  };
  effects = mergeDefined(effects, base.karamax?.effects);
  if (actorKey && !actorOverride?.karamax?.effects?.fill?.color) {
    effects.fill.color = roleColor;
  }
  effects = mergeDefined(effects, actorOverride?.karamax?.effects);
  if (base.sungColor2 && effects.fill.mode === "solid" && base.useGrad !== false) {
    effects.fill.mode = "linear-gradient";
    effects.fill.color2 = base.sungColor2;
  }

  let decoration = {
    signalsEnabled: base.countdownType !== "none",
    signalMode: base.countdownType === "equalizer" ? "volume" : "lits",
    signalCount: 4,
    signalSpacing: 10,
    signalOffsetX: 0,
    signalOffsetY: 0,
    signalOffsetXVertical: 0,
    signalOffsetYVertical: 0,
    signalForceNewSection: true,
    signalUsePerLitColors: false,
    signalLitColors: ["#F43F5E", "#F59E0B", "#10B981", roleColor],
    signalDimColor: "#64748B",
    signalEdgeBrightness: 35,
    signalStrokeWidth: 6.5,
    signalStrokeColor: "#FFFFFF",
    signalCustomImagePath: "",
    signalTransitionMode: "scale",
    watermarkImagePath: "",
    watermarkScalePct: 100,
    timecodeEnabled: false,
    timecodeFormat: "mm:ss",
    timecodePosition: "top-left",
    timecodeFontSize: 22,
    timecodeColor: "#FFFFFF",
    timecodeSeparatorFlash: false,
    colorBarEnabled: false,
    colorBarColor: "#090D16",
    colorBarOpacityPct: 58,
    colorBarHeightPx: 145,
    colorBarRadiusPx: 14,
    colorBarOffsetY: 0,
    colorBarStrokeWidth: 0,
    colorBarStrokeColor: "#38BDF8",
    progressBarEnabled: false,
    progressBarPosition: "bottom",
    progressBarHeightPx: 5,
    progressBarTrackColor: "#1E293B",
    progressBarFillColor: roleColor,
    progressBarOffsetY: 6,
    spectrumEnabled: false,
    spectrumStyle: "bars",
    spectrumBandCount: 28,
    spectrumColor: roleColor,
    spectrumColor2: "#F59E0B",
    spectrumHeightPx: 72,
    spectrumOpacityPct: 75,
    spectrumOffsetY: 8,
    spectrumSyncBpm: false,
    spectrumBpm: 120
  };
  decoration = mergeDefined(decoration, base.karamax?.decoration);
  decoration = mergeDefined(decoration, actorOverride?.karamax?.decoration);

  const font = actorOverride?.font || base.font || "UVN Hong Ha";
  const fontSize = actorOverride?.fontSize ?? base.fontSize ?? 24;
  const isBold = actorOverride?.isBold ?? base.isBold !== false;
  const isItalic = actorOverride?.isItalic ?? Boolean(base.isItalic);
  const wipeStyle = actorOverride?.wipeStyle || base.wipeStyle || base.run || "smooth";
  const runMode = base.run || wipeStyle;

  return {
    font,
    fontSize,
    isBold,
    isItalic,
    wipeStyle,
    runMode,
    lyricsKineticMode: base.lyricsKineticMode || null,
    mode: base.mode || "karaoke",
    basic,
    subtitle,
    effects,
    decoration
  };
}

// ---------------------------------------------------------------------------
// Beat Signal Detection & 2-Row / 1-Row Slot Scheduler
// ---------------------------------------------------------------------------
function isBeatLineTimed(line) {
  if (!line || line.hasTiming === false) return false;
  return Number.isFinite(line.startTime) && Number.isFinite(line.endTime) && line.endTime > line.startTime;
}

function countLineWords(line) {
  if (Array.isArray(line?.syllables) && line.syllables.length > 0) return line.syllables.length;
  return String(line?.text || "").trim().split(/\s+/).filter(Boolean).length;
}

export function computeEffectiveSignals(lines = [], options = {}) {
  const leadTime = Math.max(1, Number(options.leadTimeSec) || 3.5);
  const breakThreshold = Math.max(options.minBreakGapSec ?? 5.5, leadTime + 1.5);
  const minIntroSec = options.minIntroSec ?? 3;
  const minAutoCooldown = options.minAutoCooldownSec ?? 10;
  const result = new Array(lines.length).fill(false);
  if (!Array.isArray(lines) || lines.length === 0) return result;

  const timedIndices = [];
  for (let i = 0; i < lines.length; i++) {
    if (isBeatLineTimed(lines[i])) timedIndices.push(i);
  }
  const totalTimed = timedIndices.length;
  const timedPosByIdx = new Map();
  timedIndices.forEach((arrIdx, pos) => timedPosByIdx.set(arrIdx, pos));

  const isSubstantialSection = (timedStartPos) => {
    if (totalTimed <= 2) return true;
    let sectionLines = 0;
    let sectionWords = 0;
    const firstLine = lines[timedIndices[timedStartPos]];
    let lastEnd = firstLine.endTime;
    for (let p = timedStartPos; p < totalTimed; p++) {
      const cur = lines[timedIndices[p]];
      if (p > timedStartPos && cur.startTime - lastEnd >= breakThreshold) break;
      sectionLines++;
      sectionWords += countLineWords(cur);
      lastEnd = Math.max(lastEnd, cur.endTime);
      if (sectionLines >= 3) return true;
    }
    return sectionLines >= 2 && sectionWords >= 12 && (lastEnd - firstLine.startTime) >= 5;
  };

  let lastAutoSignalTime = -Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.forceSignal === false) {
      result[i] = false;
      continue;
    }
    if (line.forceSignal === true) {
      result[i] = true;
      continue;
    }
    const tPos = timedPosByIdx.get(i);
    if (tPos === undefined) {
      result[i] = false;
      continue;
    }
    if (tPos === 0) {
      if (line.startTime >= minIntroSec && isSubstantialSection(0)) {
        result[i] = true;
        lastAutoSignalTime = line.startTime;
      }
      continue;
    }
    const prevLine = lines[timedIndices[tPos - 1]];
    const gap = line.startTime - prevLine.endTime;
    if (
      gap >= breakThreshold &&
      line.startTime - lastAutoSignalTime >= minAutoCooldown &&
      isSubstantialSection(tPos)
    ) {
      result[i] = true;
      lastAutoSignalTime = line.startTime;
    }
  }
  return result;
}

export function scheduleCanvasSlots(lines = [], styleConfig = {}) {
  const resolved = resolveStyleForActor(styleConfig);
  const basic = resolved.basic;
  const decor = resolved.decoration;
  const isOneRow =
    Boolean(styleConfig?.isOneRow) ||
    basic.layoutMode === "one-row" ||
    styleConfig?.wipeStyle === "center-zoom" ||
    Boolean(styleConfig?.lyricsKineticMode);
  const preRollSec = Math.max(0.3, (Number(basic.stepInMs) || 3600) / 1000);
  const effectivePreRoll = isOneRow ? Math.min(preRollSec, 2.5) : preRollSec;
  const postRollSec = Math.max(0.15, (Number(basic.stepOutMs) || 1800) / 1000);
  const leadTime = Math.max(1, Number(styleConfig?.countdownLeadTime) || 3.5);
  const signalsActive = decor.signalsEnabled && styleConfig?.countdownType !== "none";
  const effectiveSignals = computeEffectiveSignals(lines, { leadTimeSec: leadTime });
  const countdownLeadTimeSec = signalsActive ? leadTime : 0;
  const forceNewSectionOnSignal = decor.signalForceNewSection !== false;
  const syncEnding = basic.syncEnding ?? "section-ending";

  const trackAssignment = new Array(lines.length).fill(-1);
  const sectionStarts = new Set();
  const sectionEnds = new Set();
  if (!Array.isArray(lines) || lines.length === 0) {
    return { topItems: [], bottomItems: [], trackAssignment, sectionStarts, sectionEnds, effectiveSignals, isOneRow };
  }

  const timedEntries = [];
  let sectionId = -1;
  let posInSection = 0;
  let prevSingEnd = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.hasTiming === false) {
      trackAssignment[i] = -1;
      continue;
    }
    const sylls = line.syllables;
    const hasSylls = Array.isArray(sylls) && sylls.length > 0;
    const singStart = Math.max(0, Number(hasSylls ? sylls[0].startTime : line.startTime) || 0);
    const rawSingEnd = Number(hasSylls ? sylls[sylls.length - 1].endTime : line.endTime) || singStart + 0.5;
    const singEnd = Math.max(singStart + 0.15, rawSingEnd);
    const startsNew =
      prevSingEnd === null ||
      (forceNewSectionOnSignal && Boolean(effectiveSignals[i])) ||
      singStart - prevSingEnd >= 4;

    if (startsNew) {
      if (timedEntries.length > 0) {
        const prevEntry = timedEntries[timedEntries.length - 1];
        prevEntry.isSectionEnd = true;
        sectionEnds.add(prevEntry.line.lineIndex ?? prevEntry.sourceIndex);
      }
      sectionId++;
      posInSection = 0;
      sectionStarts.add(line.lineIndex ?? i);
    }

    const row = isOneRow ? 0 : posInSection % 2;
    trackAssignment[i] = row;
    timedEntries.push({
      line,
      sourceIndex: i,
      row,
      sectionId,
      posInSection,
      isSectionStart: posInSection === 0,
      isSectionEnd: false,
      singStart,
      singEnd
    });
    prevSingEnd = singEnd;
    posInSection++;
  }

  if (timedEntries.length > 0) {
    const lastEntry = timedEntries[timedEntries.length - 1];
    lastEntry.isSectionEnd = true;
    sectionEnds.add(lastEntry.line.lineIndex ?? lastEntry.sourceIndex);
  }

  const topRaw = timedEntries.filter((e) => e.row === 0);
  const bottomRaw = isOneRow ? [] : timedEntries.filter((e) => e.row === 1);
  const sectionStartDisplayStart = new Map();

  const computeIdealStart = (entry) => {
    if (entry.isSectionStart) {
      const lead = effectiveSignals[entry.sourceIndex]
        ? Math.max(effectivePreRoll, countdownLeadTimeSec)
        : effectivePreRoll;
      return Math.max(0, entry.singStart - lead);
    }
    const base = Math.max(0, entry.singStart - effectivePreRoll);
    if (!isOneRow && entry.posInSection === 1) {
      const partnerTopStart = sectionStartDisplayStart.get(entry.sectionId);
      if (partnerTopStart !== undefined) return Math.min(base, partnerTopStart);
    }
    return base;
  };

  const computeHandoffDisplayEnd = (cur, next) => {
    if (!next) return cur.singEnd + Math.max(1.2, postRollSec);
    const nextIdealStart = computeIdealStart(next);
    if (next.sectionId !== cur.sectionId) {
      const avail = nextIdealStart - cur.singEnd;
      if (avail >= 0.35) {
        return Math.min(cur.singEnd + postRollSec, nextIdealStart - CROSS_SECTION_CLEAR_GAP_SEC);
      }
    }
    const gap = next.singStart - cur.singEnd;
    if (gap <= 0.04) {
      return Math.max(cur.singStart + 0.05, Math.min(cur.singEnd, next.singStart - 0.01));
    }
    const handoffGap = Math.min(SAME_SECTION_HANDOFF_GAP_SEC, gap * 0.18);
    const maxHoldBudget = Math.max(0, gap - handoffGap - 0.04);
    const briefHold = Math.min(postRollSec, SAME_SECTION_MAX_BRIEF_HOLD_SEC, Math.max(0.06, gap * 0.24), maxHoldBudget);
    const desiredEnd = Math.min(
      cur.singEnd + postRollSec,
      Math.max(cur.singEnd + briefHold, nextIdealStart - handoffGap)
    );
    return Math.min(desiredEnd, next.singStart - handoffGap);
  };

  const scheduleRow = (rawList, recordSectionStart) => {
    const scheduled = [];
    for (let k = 0; k < rawList.length; k++) {
      const cur = rawList[k];
      const next = k + 1 < rawList.length ? rawList[k + 1] : null;
      const idealStart = computeIdealStart(cur);
      let displayStart;
      if (k === 0) {
        displayStart = Math.min(cur.singStart, idealStart);
      } else {
        const prevItem = scheduled[k - 1];
        if (prevItem.displayEnd > cur.singStart) {
          prevItem.displayEnd = Math.max(prevItem.displayStart, cur.singStart - 0.005);
        }
        const prevEnd = prevItem.displayEnd;
        const spaceToSing = cur.singStart - prevEnd;
        if (spaceToSing <= 0) {
          displayStart = Math.max(prevEnd, cur.singStart);
        } else {
          const handoff = Math.min(SAME_SECTION_HANDOFF_GAP_SEC, spaceToSing * 0.25);
          displayStart = Math.min(cur.singStart, Math.max(prevEnd + handoff, idealStart));
        }
      }
      if (recordSectionStart && cur.isSectionStart) {
        sectionStartDisplayStart.set(cur.sectionId, displayStart);
      }
      const displayEnd = Math.max(cur.singStart + 0.05, computeHandoffDisplayEnd(cur, next));
      scheduled.push({
        line: cur.line,
        sourceIndex: cur.sourceIndex,
        row: cur.row,
        sectionId: cur.sectionId,
        posInSection: cur.posInSection,
        isSectionStart: cur.isSectionStart,
        isSectionEnd: cur.isSectionEnd,
        singStart: cur.singStart,
        singEnd: cur.singEnd,
        displayStart,
        displayEnd
      });
    }
    return scheduled;
  };

  const topItems = scheduleRow(topRaw, true);
  const bottomItems = isOneRow ? [] : scheduleRow(bottomRaw, false);

  if (!isOneRow && (syncEnding === "section-ending" || syncEnding === "sync-all")) {
    const topIdxByKey = new Map();
    const bottomIdxByKey = new Map();
    topItems.forEach((it, idx) => topIdxByKey.set(`${it.sectionId}:${it.posInSection}`, idx));
    bottomItems.forEach((it, idx) => bottomIdxByKey.set(`${it.sectionId}:${it.posInSection}`, idx));
    for (const lastItem of [...topItems, ...bottomItems]) {
      if (!lastItem.isSectionEnd || lastItem.posInSection < 1) continue;
      const partnerKey = `${lastItem.sectionId}:${lastItem.posInSection - 1}`;
      const partnerArr = lastItem.row === 0 ? bottomItems : topItems;
      const partnerIdx = (lastItem.row === 0 ? bottomIdxByKey : topIdxByKey).get(partnerKey);
      if (partnerIdx === undefined) continue;
      const penultItem = partnerArr[partnerIdx];
      const nextOnPartnerRow = partnerIdx + 1 < partnerArr.length ? partnerArr[partnerIdx + 1] : null;
      const maxAllowed = nextOnPartnerRow ? nextOnPartnerRow.displayStart - CROSS_SECTION_CLEAR_GAP_SEC : Infinity;
      const syncedEnd = Math.min(lastItem.displayEnd, maxAllowed);
      if (syncedEnd > penultItem.displayEnd) {
        penultItem.displayEnd = syncedEnd;
      }
    }
  }

  const displayStartByIdx = new Map();
  for (const it of topItems) displayStartByIdx.set(it.sourceIndex, it.displayStart);
  for (const it of bottomItems) displayStartByIdx.set(it.sourceIndex, it.displayStart);
  return { topItems, bottomItems, displayStartByIdx, trackAssignment, sectionStarts, sectionEnds, effectiveSignals, isOneRow };
}

export function findActiveSlot(slotItems, t) {
  let lo = 0;
  let hi = slotItems.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = slotItems[mid];
    if (t < item.displayStart) {
      hi = mid - 1;
    } else if (t > item.displayEnd) {
      lo = mid + 1;
    } else {
      return {
        line: item.line,
        sourceIndex: item.sourceIndex,
        isPreRoll: t < item.singStart,
        singStart: item.singStart,
        singEnd: item.singEnd,
        slotStart: item.displayStart,
        slotEnd: item.displayEnd,
        isSectionStart: item.isSectionStart,
        isSectionEnd: item.isSectionEnd
      };
    }
  }
  return null;
}

function shouldShowActorTagAtIndex(lines, index, rule = "on-change", effectiveSignals) {
  if (index < 0 || index >= lines.length) return false;
  if (rule === "every-line") return true;
  if (index === 0) return true;
  const curKey = String(lines[index]?.actorName || lines[index]?.role || "Nam").trim().toLowerCase();
  const prevKey = String(lines[index - 1]?.actorName || lines[index - 1]?.role || "Nam").trim().toLowerCase();
  if (curKey !== prevKey) return true;
  if (rule !== "on-change-only") {
    if (effectiveSignals && Boolean(effectiveSignals[index])) return true;
    if (lines[index]?.forceSignal === true) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Background, Spectrum, Progress Bar, Timecode, Watermark, Intro, Countdown
// ---------------------------------------------------------------------------
function getSourceDimensions(src) {
  if (!src) return { w: 0, h: 0 };
  const w = src.displayWidth || src.videoWidth || src.naturalWidth || src.width || 0;
  const h = src.displayHeight || src.videoHeight || src.naturalHeight || src.height || 0;
  return { w, h };
}

function drawBackgroundLayer(ctx, width, height, opts) {
  if (opts.noBg || opts.alphaMode) {
    ctx.clearRect(0, 0, width, height);
    return;
  }
  if (opts.chromaKeyHex) {
    ctx.fillStyle = normalizeHexColor(opts.chromaKeyHex, "#00ff00");
    ctx.fillRect(0, 0, width, height);
    return;
  }
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);
  if (!opts.bgSource) return;

  const { w: sw, h: sh } = getSourceDimensions(opts.bgSource);
  if (sw <= 0 || sh <= 0) return;
  const fit = opts.bgFit === "contain" ? "contain" : "cover";
  const rawScalePct = Number(opts.videoScalePct);
  const userScale = Number.isFinite(rawScalePct) && rawScalePct > 0
    ? Math.max(10, Math.min(400, rawScalePct)) / 100
    : 1;
  const baseScale = fit === "contain" ? Math.min(width / sw, height / sh) : Math.max(width / sw, height / sh);
  const scale = baseScale * userScale;
  const dw = sw * scale;
  const dh = sh * scale;
  const rawOffX = Number(opts.videoOffsetXPct);
  const rawOffY = Number(opts.videoOffsetYPct);
  const offXPct = Number.isFinite(rawOffX) ? Math.max(-150, Math.min(150, rawOffX)) : 0;
  const offYPct = Number.isFinite(rawOffY) ? Math.max(-150, Math.min(150, rawOffY)) : 0;
  const dx = (width - dw) * 0.5 + (width * offXPct) / 100;
  const dy = (height - dh) * 0.5 + (height * offYPct) / 100;
  try {
    ctx.drawImage(opts.bgSource, dx, dy, dw, dh);
  } catch {
    // Ignore transient unready video frame draws
  }
}

function sampleSpectrumBins(specData, t, count, durationSec, waveform, syncBpm, bpm) {
  const out = new Float32Array(count);
  if (specData) {
    // Case A: { data: Float32Array|Uint8Array, frames, bins, fps }
    if (specData.data && specData.frames > 0 && specData.bins > 0) {
      const fps = specData.fps || 60;
      const bins = specData.bins;
      const fPos = clamp(t * fps, 0, Math.max(0, specData.frames - 1.001));
      const f0 = Math.floor(fPos);
      const f1 = Math.min(specData.frames - 1, f0 + 1);
      const frac = fPos - f0;
      const isU8 = specData.data instanceof Uint8Array;
      const inv = isU8 ? 1 / 255 : 1;
      for (let i = 0; i < count; i++) {
        const b = Math.min(bins - 1, Math.floor((i / count) * bins));
        const v0 = specData.data[f0 * bins + b] * inv;
        const v1 = specData.data[f1 * bins + b] * inv;
        out[i] = clamp(v0 * (1 - frac) + v1 * frac, 0.04, 1);
      }
      return out;
    }
    // Case B: direct array of bar amplitudes
    if (typeof specData.length === "number" && specData.length > 0) {
      const isU8 = specData instanceof Uint8Array;
      const inv = isU8 ? 1 / 255 : 1;
      for (let i = 0; i < count; i++) {
        const idx = Math.min(specData.length - 1, Math.floor((i / count) * specData.length));
        out[i] = clamp((Number(specData[idx]) || 0) * inv, 0.04, 1);
      }
      return out;
    }
  }
  // Fallback: synthesize from waveform + BPM pulse (matches DOM preview)
  const wave = Array.isArray(waveform) || ArrayBuffer.isView(waveform) ? waveform : [];
  const progressRatio = durationSec > 0 ? clamp(t / durationSec, 0, 1) : 0;
  const center = Math.floor(progressRatio * Math.max(1, wave.length - 1));
  const bpmPulse = syncBpm ? 0.72 + 0.28 * Math.abs(Math.sin((t * Math.PI * (bpm || 120)) / 60)) : 1;
  for (let i = 0; i < count; i++) {
    const idx = clamp(center + (i - Math.floor(count / 2)), 0, Math.max(0, wave.length - 1));
    const baseAmp = wave.length > 0 ? Number(wave[idx]) || 0.2 : 0.35;
    const harmonic = 0.55 + 0.45 * Math.abs(Math.sin(t * 6.5 + i * 0.65));
    out[i] = clamp(baseAmp * harmonic * bpmPulse, 0.08, 1);
  }
  return out;
}

function drawSpectrumBars(ctx, width, height, scaleRatio, decor, specData, t, durationSec, waveform) {
  if (!decor.spectrumEnabled && !specData) return;
  if (decor.spectrumEnabled === false) return;
  const count = clamp(Math.round(decor.spectrumBandCount || 28), 10, 64);
  const bars = sampleSpectrumBins(
    specData,
    t,
    count,
    durationSec,
    waveform,
    decor.spectrumSyncBpm,
    decor.spectrumBpm
  );
  const areaX = width * 0.06;
  const areaW = width * 0.88;
  const areaH = Math.max(16, (decor.spectrumHeightPx || 72) * scaleRatio);
  const bottomY = height - Math.max(4, (decor.spectrumOffsetY || 8) * scaleRatio);
  const gap = Math.max(2, Math.round(2 * scaleRatio));
  const barW = Math.max(2, (areaW - gap * (count - 1)) / count);
  const c1 = normalizeHexColor(decor.spectrumColor, "#06B6D4");
  const c2 = normalizeHexColor(decor.spectrumColor2 || c1, c1);
  const isMirror = decor.spectrumStyle === "mirror";

  ctx.save();
  ctx.globalAlpha *= clamp((decor.spectrumOpacityPct ?? 75) / 100, 0.05, 1);
  const grad = ctx.createLinearGradient(0, bottomY - areaH, 0, bottomY);
  grad.addColorStop(0, c2);
  grad.addColorStop(1, c1);
  ctx.fillStyle = grad;

  for (let i = 0; i < count; i++) {
    const h = Math.max(2, bars[i] * areaH);
    const x = areaX + i * (barW + gap);
    const y = isMirror ? bottomY - areaH * 0.5 - h * 0.5 : bottomY - h;
    drawRoundedRectPath(ctx, x, y, barW, h, Math.min(barW * 0.35, 4 * scaleRatio));
    ctx.fill();
  }
  ctx.restore();
}

function drawProgressBar(ctx, width, height, scaleRatio, decor, t, durationSec) {
  if (!decor.progressBarEnabled) return;
  const pct = durationSec > 0 ? clamp(t / durationSec, 0, 1) : 0;
  const barX = width * 0.04;
  const barW = width * 0.92;
  const barH = Math.max(2, (decor.progressBarHeightPx || 5) * scaleRatio);
  const offY = Math.max(2, (decor.progressBarOffsetY || 6) * scaleRatio);
  const barY = decor.progressBarPosition === "top" ? offY : height - offY - barH;

  ctx.save();
  drawRoundedRectPath(ctx, barX, barY, barW, barH, barH * 0.5);
  ctx.fillStyle = normalizeHexColor(decor.progressBarTrackColor, "#1E293B");
  ctx.fill();
  if (pct > 0.001) {
    drawRoundedRectPath(ctx, barX, barY, Math.max(barH, barW * pct), barH, barH * 0.5);
    ctx.fillStyle = normalizeHexColor(decor.progressBarFillColor, "#06B6D4");
    ctx.fill();
  }
  ctx.restore();
}

function drawTimecode(ctx, width, height, scaleRatio, decor, t) {
  if (!decor.timecodeEnabled) return;
  const text = formatTimecodeDisplay(t, decor.timecodeFormat || "mm:ss", Boolean(decor.timecodeSeparatorFlash));
  const fontSize = Math.max(11, Math.round((decor.timecodeFontSize || 22) * scaleRatio));
  const padX = Math.round(8 * scaleRatio);
  const padY = Math.round(4 * scaleRatio);
  const marginX = Math.round(16 * scaleRatio);
  const marginY = Math.round(12 * scaleRatio);

  ctx.save();
  ctx.font = `700 ${fontSize}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
  const tw = ctx.measureText(text).width;
  const boxW = tw + padX * 2;
  const boxH = fontSize + padY * 2;
  const pos = decor.timecodePosition || "top-left";
  const x = pos.endsWith("right") ? width - marginX - boxW : marginX;
  const y = pos.startsWith("bottom") ? height - marginY - boxH : marginY;

  drawRoundedRectPath(ctx, x, y, boxW, boxH, 4 * scaleRatio);
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.fill();

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0,0,0,0.95)";
  ctx.shadowBlur = 4 * scaleRatio;
  ctx.shadowOffsetY = 1 * scaleRatio;
  ctx.fillStyle = normalizeHexColor(decor.timecodeColor, "#FFFFFF");
  ctx.fillText(text, x + padX, y + boxH * 0.5);
  ctx.restore();
}

function drawWatermark(ctx, width, height, scaleRatio, style, resolved, opts, fmt) {
  if (style.watermarkPosition === "none") return;
  const text = String(style.watermarkText || "").trim();
  const wmImg = opts.watermarkImage || null;
  if (!text && !wmImg) return;

  const decor = resolved.decoration;
  const fontPx = Math.max(12, Math.round(height * 0.025));
  const padX = Math.round(width * 0.03);
  const padY = Math.round(height * 0.03);
  const opacity = clamp((style.watermarkOpacity ?? 75) / 100, 0.05, 1);

  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.shadowColor = "rgba(0,0,0,0.9)";
  ctx.shadowBlur = 4 * scaleRatio;
  ctx.shadowOffsetY = 1 * scaleRatio;

  let imgW = 0;
  let imgH = 0;
  if (wmImg) {
    const dim = getSourceDimensions(wmImg);
    if (dim.w > 0 && dim.h > 0) {
      imgH = Math.max(18, height * 0.065 * ((decor.watermarkScalePct || 100) / 100));
      imgW = (dim.w / dim.h) * imgH;
    }
  }

  let textW = 0;
  const displayText = text ? fmt(text, resolved.font) : "";
  const starStr = "✦ ";
  if (displayText) {
    ctx.font = `700 ${fontPx}px "${resolved.font}", "Segoe UI", sans-serif`;
    textW = ctx.measureText(starStr + displayText).width;
  }

  const gap = imgW > 0 && textW > 0 ? Math.round(8 * scaleRatio) : 0;
  const totalW = imgW + gap + textW;
  const totalH = Math.max(imgH, fontPx * 1.2);
  const pos = style.watermarkPosition || "top-right";
  const x = pos === "top-left" ? padX : width - padX - totalW;
  const y = pos === "bottom-right" ? height - padY - totalH : padY;

  let curX = x;
  if (wmImg && imgW > 0) {
    try {
      ctx.drawImage(wmImg, curX, y + (totalH - imgH) * 0.5, imgW, imgH);
    } catch {
      // Ignore image draw failure
    }
    curX += imgW + gap;
  }

  if (displayText) {
    const cy = y + totalH * 0.5;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.font = `700 ${fontPx}px "Segoe UI Symbol", "Segoe UI", sans-serif`;
    ctx.fillStyle = resolved.effects.fill.color;
    ctx.fillText(starStr, curX, cy);
    const starW = ctx.measureText(starStr).width;

    ctx.font = `700 ${fontPx}px "${resolved.font}", "Segoe UI", sans-serif`;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(displayText, curX + starW, cy);
  }
  ctx.restore();
}

function drawIntroCard(ctx, width, height, fontPx, strokeUnitPx, scaleRatio, style, resolved, timedLines, t, fmt, opts) {
  return drawIntroCardBanner(ctx, width, height, t, style, resolved, timedLines, {
    fmt,
    watermarkImage: opts?.watermarkImage || null,
    introLogoImage: opts?.introLogoImage || null,
    durationSec: Number(opts?.durationSec) || 0
  });
}

function measureCountdownSignalApproxWidth(style, decor, scaleRatio, isVertical, height) {
  const count = clamp(Math.round(decor.signalCount || 4), 2, 6);
  const signalScale = clamp((style.countdownSize || 32) / 32, 0.45, 2.6);
  const iconPx = Math.max(12, height * (isVertical ? 0.028 : 0.042) * signalScale);
  const gapPx = Math.max(2, Math.round((decor.signalSpacing ?? 10) * scaleRatio));
  if (style.countdownType === "numbers") return iconPx * 1.1;
  if (decor.signalMode === "volume") {
    const barW = Math.max(6, Math.round(iconPx * 0.36));
    const vGap = Math.max(3, Math.round(gapPx * 0.6));
    return count * barW + (count - 1) * vGap;
  }
  return count * iconPx + (count - 1) * gapPx + iconPx * 0.14;
}

function drawCountdownSignal(ctx, x, y, align, progress, col, style, decor, scaleRatio, isVertical, height, strokeUnitPx, customImg, sigOpts = null) {
  const count = clamp(Math.round(decor.signalCount || 4), 2, 6);
  const rem = Math.max(1, count - Math.floor(progress * count));
  const rem3 = Math.max(1, 3 - Math.floor(progress * 3));
  const signalScale = clamp((style.countdownSize || 32) / 32, 0.45, 2.6);
  const iconPx = Math.max(12, height * (isVertical ? 0.028 : 0.042) * signalScale);
  const textPx = Math.max(12, height * (isVertical ? 0.028 : 0.04) * signalScale);
  const gapPx = Math.max(2, Math.round((decor.signalSpacing ?? 10) * scaleRatio));
  const rawOffX = sigOpts && Number.isFinite(sigOpts.offsetXOverride) ? sigOpts.offsetXOverride : (decor.signalOffsetX || 0);
  const rawOffY = sigOpts && Number.isFinite(sigOpts.offsetYOverride) ? sigOpts.offsetYOverride : (decor.signalOffsetY || 0);
  const offX = rawOffX * scaleRatio;
  const offY = rawOffY * scaleRatio;

  ctx.save();
  ctx.translate(x + offX, y + offY);

  const litColors = Array.isArray(decor.signalLitColors) && decor.signalLitColors.length
    ? decor.signalLitColors
    : ["#F43F5E", "#F59E0B", "#10B981", col];
  const dimCol = decor.signalDimColor || "#64748B";
  const getLitCol = (idx) => (decor.signalUsePerLitColors ? litColors[idx % litColors.length] || col : col);

  const startXForTotal = (totalW) => (align === "center" ? -totalW * 0.5 : align === "right" ? -totalW : 0);

  if (decor.signalMode === "pic" && customImg) {
    const sizes = Array.from({ length: count }, (_, idx) => (idx + 1 === rem ? iconPx * 1.14 : iconPx));
    const totalW = sizes.reduce((a, b) => a + b, 0) + (count - 1) * gapPx;
    let cx = startXForTotal(totalW);
    for (let idx = 0; idx < count; idx++) {
      const n = idx + 1;
      const isLit = n <= rem;
      const sz = sizes[idx];
      ctx.save();
      ctx.globalAlpha *= isLit ? 1 : 0.28;
      if (isLit) {
        ctx.shadowColor = col;
        ctx.shadowBlur = 6 * scaleRatio;
      }
      try {
        ctx.drawImage(customImg, cx, -sz * 0.5, sz, sz);
      } catch {
        // ignore
      }
      ctx.restore();
      cx += sz + gapPx;
    }
    ctx.restore();
    return;
  }

  if (decor.signalMode === "volume") {
    const barW = Math.max(6, Math.round(iconPx * 0.36));
    const vGap = Math.max(3, Math.round(gapPx * 0.6));
    const totalW = count * barW + (count - 1) * vGap;
    let cx = startXForTotal(totalW);
    for (let idx = 0; idx < count; idx++) {
      const n = idx + 1;
      const isLit = n <= rem;
      const litCol = getLitCol(idx);
      const h = iconPx * (0.4 + ((count - idx) / count) * 0.6);
      ctx.save();
      ctx.globalAlpha *= isLit ? 1 : 0.35;
      if (isLit) {
        ctx.shadowColor = litCol;
        ctx.shadowBlur = 8 * scaleRatio;
      }
      drawRoundedRectPath(ctx, cx, iconPx * 0.5 - h, barW, h, 2 * scaleRatio);
      ctx.fillStyle = isLit ? litCol : dimCol;
      ctx.fill();
      ctx.lineWidth = Math.max(1, 1.5 * scaleRatio);
      ctx.strokeStyle = isLit ? decor.signalStrokeColor || "#FFFFFF" : "#334155";
      ctx.stroke();
      ctx.restore();
      cx += barW + vGap;
    }
    ctx.restore();
    return;
  }

  const normalizedCountdownType = String(style.countdownType || "").replace(/^sayatoo-/i, "karamax-");
  const iconDef = KARAMAX_SIGNAL_PATHS[normalizedCountdownType];
  if (iconDef) {
    const pMain = getCachedPath2D(iconDef.svgPath);
    const pHi = iconDef.svgHighlightPath ? getCachedPath2D(iconDef.svgHighlightPath) : null;
    const sizes = Array.from({ length: count }, (_, idx) =>
      idx + 1 === rem && decor.signalTransitionMode === "scale" ? iconPx * 1.14 : iconPx
    );
    const totalW = sizes.reduce((a, b) => a + b, 0) + (count - 1) * gapPx;
    let cx = startXForTotal(totalW);
    for (let idx = 0; idx < count; idx++) {
      const n = idx + 1;
      const isLit = n <= rem;
      const litCol = getLitCol(idx);
      const sz = sizes[idx];
      ctx.save();
      ctx.translate(cx + sz * 0.5, 0);
      ctx.scale(sz / 100, sz / 100);
      ctx.translate(-50, -50);
      const baseAlpha = ctx.globalAlpha;
      if (isLit) {
        ctx.shadowColor = litCol;
        ctx.shadowBlur = Math.max(2, iconPx * 0.14);
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 0;
      } else {
        ctx.globalAlpha = baseAlpha * 0.3;
      }
      if (pMain) {
        ctx.fillStyle = isLit ? litCol : dimCol;
        ctx.fill(pMain);
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.lineWidth = isLit ? decor.signalStrokeWidth || 6.5 : 5;
        ctx.strokeStyle = isLit ? decor.signalStrokeColor || "#FFFFFF" : "#334155";
        if (!isLit) {
          // Avoid double-alpha darkening where stroke overlaps fill (matches DOM SVG group opacity: 0.3)
          ctx.globalAlpha = baseAlpha * 0.22;
        }
        ctx.stroke(pMain);
        if (isLit && pHi) {
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          ctx.fillStyle = "rgba(255,255,255,0.45)";
          ctx.fill(pHi);
        }
      } else {
        ctx.beginPath();
        ctx.arc(50, 50, 38, 0, TWO_PI);
        ctx.fillStyle = isLit ? litCol : dimCol;
        ctx.fill();
      }
      ctx.restore();
      cx += sz + gapPx;
    }
    ctx.restore();
    return;
  }

  // Text / glyph based countdown types
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.shadowColor = "rgba(0,0,0,0.95)";
  ctx.shadowBlur = 6 * scaleRatio;
  ctx.shadowOffsetY = 2 * scaleRatio;

  if (style.countdownType === "numbers") {
    const str = String(rem3);
    ctx.font = `800 ${Math.round(textPx * 1.15)}px "${style.font || "Segoe UI"}", "Segoe UI", sans-serif`;
    const w = ctx.measureText(str).width;
    const sx = startXForTotal(w);
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(2, strokeUnitPx * 5.2);
    ctx.strokeStyle = "#000000";
    ctx.strokeText(str, sx, 0);
    ctx.fillStyle = rem3 === 1 ? col : "#FBBF24";
    ctx.fillText(str, sx, 0);
    ctx.restore();
    return;
  }

  let items = [];
  if (style.countdownType === "dots") {
    items = Array.from({ length: count }, (_, idx) => ({
      ch: idx + 1 <= rem ? "●" : "○",
      color: idx + 1 <= rem ? getLitCol(idx) : dimCol
    }));
  } else if (style.countdownType === "golden-stars") {
    items = Array.from({ length: count }, (_, idx) => ({
      ch: idx + 1 <= rem ? "★" : "☆",
      color: idx + 1 <= rem ? "#FBBF24" : dimCol
    }));
  } else if (style.countdownType === "music-notes") {
    const notes = ["♪", "♫", "♬", "♩"];
    items = notes.map((ch, idx) => ({ ch, color: idx + 1 <= rem ? col : dimCol }));
  } else if (style.countdownType === "neon-arrows") {
    items = Array.from({ length: count }, (_, idx) => ({ ch: "»", color: idx + 1 <= rem ? col : dimCol }));
  } else if (style.countdownType === "equalizer") {
    const bars = ["█", "▆", "▄", "▂"];
    items = bars.map((ch, idx) => ({ ch, color: idx + 1 <= rem ? col : dimCol }));
  } else if (style.countdownType === "laser-bar") {
    const activeBars = Math.max(2, (6 - Math.floor(progress * 6)) * 2);
    items = [
      { ch: "⚡ ", color: "#67E8F9" },
      { ch: "▰".repeat(activeBars), color: col },
      { ch: "▱".repeat(Math.max(0, 12 - activeBars)), color: "#64748B" }
    ];
  } else if (style.countdownType === "role-cue") {
    items = [
      { ch: "♦ ", color: col },
      { ch: String(rem3), color: "#FFFFFF" }
    ];
  } else {
    items = Array.from({ length: count }, (_, idx) => ({
      ch: idx + 1 <= rem ? "●" : "○",
      color: idx + 1 <= rem ? getLitCol(idx) : dimCol
    }));
  }

  ctx.font = `700 ${Math.round(textPx)}px "Segoe UI Symbol", "Segoe UI", sans-serif`;
  const itemGap = style.countdownType === "laser-bar" || style.countdownType === "role-cue" ? 0 : gapPx * 0.5;
  const widths = items.map((it) => ctx.measureText(it.ch).width);
  const totalW = widths.reduce((a, b) => a + b, 0) + itemGap * Math.max(0, items.length - 1);
  let cx = startXForTotal(totalW);
  for (let i = 0; i < items.length; i++) {
    ctx.fillStyle = items[i].color;
    ctx.fillText(items[i].ch, cx, 0);
    cx += widths[i] + itemGap;
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Text Fill, Multi-Stroke (`stroke3 -> stroke2 -> stroke1`), Shadow, Actor Tag
// ---------------------------------------------------------------------------
function createFillStyle(ctx, fillSpec, fontPx, boxWidth = 200) {
  if (!fillSpec || fillSpec.enabled === false) return "transparent";
  const c1 = normalizeHexColor(fillSpec.color, "#FFFFFF");
  if (fillSpec.mode === "linear-gradient") {
    const c2 = normalizeHexColor(fillSpec.color2, "#FFFFFF");
    const angleDeg = Number.isFinite(fillSpec.angle) ? fillSpec.angle : 180;
    // Vertical gradient by default (top -> bottom across text height)
    if (Math.abs((angleDeg % 180) - 90) > 45) {
      const grad = ctx.createLinearGradient(0, -fontPx * 0.5, 0, fontPx * 0.5);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      return grad;
    }
    const grad = ctx.createLinearGradient(0, 0, Math.max(1, boxWidth), 0);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    return grad;
  }
  if (fillSpec.mode === "radial-gradient") {
    const c2 = normalizeHexColor(fillSpec.color2, "#FFFFFF");
    const r = Math.max(fontPx, boxWidth * 0.5);
    const grad = ctx.createRadialGradient(boxWidth * 0.5, 0, 0, boxWidth * 0.5, 0, r);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    return grad;
  }
  if (fillSpec.mode === "four-color") {
    const grad = ctx.createLinearGradient(0, -fontPx * 0.5, Math.max(1, boxWidth), fontPx * 0.5);
    grad.addColorStop(0, c1);
    grad.addColorStop(0.35, normalizeHexColor(fillSpec.color2, c1));
    grad.addColorStop(0.7, normalizeHexColor(fillSpec.color3, c1));
    grad.addColorStop(1, normalizeHexColor(fillSpec.color4, c1));
    return grad;
  }
  return c1;
}

function drawMultiStrokeText(ctx, text, x, y, fillSpec, s1, s2, s3, shadowSpec, fontPx, strokeUnitPx, strokeScaleFactor, scaleRatio, opts = {}) {
  const showStroke = opts.overlayScope !== "fill-only";
  const showFill = opts.overlayScope !== "stroke-only";
  // Match DOM live preview (`buildHybridRoundStyle` outer radius = strokeW * 0.5):
  // Canvas 2D `strokeText` paints half inside (covered by `fillText`) and half outside (`lineWidth * 0.5`),
  // so setting `lineWidth = s.width * strokeUnitPx * strokeScaleFactor` produces the EXACT same outer radius!
  const w1 = s1?.enabled && s1.width > 0 ? s1.width * strokeUnitPx * strokeScaleFactor : 0;
  const w2 = s2?.enabled && s2.width > 0 ? w1 + s2.width * strokeUnitPx * strokeScaleFactor : 0;
  const w3 = s3?.enabled && s3.width > 0 ? (w2 || w1) + s3.width * strokeUnitPx * strokeScaleFactor : 0;
  const boxWidth = opts.boxWidth || Math.max(1, ctx.measureText(text).width);

  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.miterLimit = 2;

  // Helper to paint either a single string or an array of positioned word segments (`opts.wordSegments`)
  // so every stroke layer renders cleanly across all words BEFORE the next inner layer / fill.
  const segments = Array.isArray(opts.wordSegments) && opts.wordSegments.length > 0 ? opts.wordSegments : null;
  const paintStroke = () => {
    if (segments) {
      for (let i = 0; i < segments.length; i++) {
        ctx.strokeText(segments[i].text, x + segments[i].x, y);
      }
    } else {
      ctx.strokeText(text, x, y);
    }
  };
  const paintFill = (dx = 0, dy = 0) => {
    if (segments) {
      for (let i = 0; i < segments.length; i++) {
        ctx.fillText(segments[i].text, x + segments[i].x + dx, y + dy);
      }
    } else {
      ctx.fillText(text, x + dx, y + dy);
    }
  };

  // 3D Cinema depth shadow pass
  if (opts.is3DCinema && shadowSpec?.enabled) {
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,0.85)";
    for (let d = 4; d >= 1; d--) {
      paintFill(d * 1.4 * scaleRatio, d * 1.6 * scaleRatio);
    }
    ctx.restore();
  }

  // Drop shadow on outermost stroke (or fill if no stroke) — matches DOM `computeShadowCss`
  const applyShadow = () => {
    if (!shadowSpec?.enabled || opts.skipShadow) return;
    const dist = Math.max(0, (shadowSpec.distance ?? 4) * scaleRatio);
    const rad = ((shadowSpec.angle ?? 45) * Math.PI) / 180;
    const baseBlur = Math.max(0, (shadowSpec.soften ?? 0) * scaleRatio);
    const spreadGlow = shadowSpec.spread > 0 ? Math.max(1, (shadowSpec.spread / 8) * scaleRatio) : 0;
    ctx.shadowColor = normalizeHexColor(shadowSpec.color, "rgba(0,0,0,0.85)");
    ctx.shadowBlur = baseBlur + spreadGlow;
    ctx.shadowOffsetX = Math.cos(rad) * dist;
    ctx.shadowOffsetY = Math.sin(rad) * dist;
  };

  let shadowApplied = false;

  // stroke3 -> stroke2 -> stroke1
  const strokeLayers = [
    { w: w3, spec: s3 },
    { w: w2, spec: s2 },
    { w: w1, spec: s1 }
  ];
  if (showStroke) {
    for (const layer of strokeLayers) {
      if (!(layer.w > 0) || !layer.spec) continue;
      ctx.save();
      if (!shadowApplied) {
        applyShadow();
        shadowApplied = true;
      }
      if (layer.spec.soften > 0 && "filter" in ctx) {
        ctx.filter = `blur(${(layer.spec.soften * scaleRatio).toFixed(2)}px)`;
      }
      ctx.lineWidth = layer.w;
      if (layer.spec.mode && layer.spec.mode !== "solid") {
        ctx.strokeStyle = createFillStyle(ctx, { ...layer.spec, enabled: true }, fontPx, boxWidth);
      } else {
        ctx.strokeStyle = normalizeHexColor(layer.spec.color, "#000000");
      }
      paintStroke();
      ctx.restore();
    }
  }

  // Fill pass
  if (showFill && fillSpec?.enabled !== false) {
    ctx.save();
    if (!shadowApplied) {
      applyShadow();
    }
    ctx.fillStyle = createFillStyle(ctx, fillSpec, fontPx, boxWidth);
    paintFill();
    ctx.restore();
  }
}

function measureActorTagVisualSize(ctx, actorLabel, lBasic, fontPx, scaleRatio) {
  const mode = lBasic.actorTagMode || "text";
  const showIcon = mode === "icon" || mode === "icon-text";
  const showText = mode === "text" || mode === "icon-text";
  const iconPx = Math.max(18, Math.round(fontPx * 1.15 * ((lBasic.actorTagIconSizePct ?? 115) / 100)));
  const spacing = Math.max(2, (lBasic.actorLabelSpacing ?? 10) * scaleRatio);
  // Match DOM `SingleLineFittedRow` flex container (`gap-x-[0.26em]`) between actor tag span & first word!
  const flexWordGap = fontPx * 0.26;
  const innerGap = showIcon && showText ? Math.max(3, 5 * scaleRatio) : 0;

  let textW = 0;
  let textH = 0;
  if (showText) {
    ctx.save();
    const tagFontPx = Math.max(11, Math.round(fontPx * 0.44));
    ctx.font = `700 ${tagFontPx}px "Segoe UI", Arial, sans-serif`;
    textW = ctx.measureText(`${actorLabel}:`).width + Math.round(12 * scaleRatio);
    textH = tagFontPx + Math.round(6 * scaleRatio);
    ctx.restore();
  }
  const visualW = (showIcon ? iconPx : 0) + innerGap + textW;
  const visualH = Math.max(showIcon ? iconPx : 0, textH);
  const gap = spacing + flexWordGap;
  return { visualW, visualH, gap, advanceW: visualW + gap };
}

function measureActorTagWidth(ctx, actorLabel, lBasic, fontPx, scaleRatio) {
  return measureActorTagVisualSize(ctx, actorLabel, lBasic, fontPx, scaleRatio).advanceW;
}

function drawActorTag(ctx, x, y, actorLabel, lBasic, fontPx, scaleRatio, baselineOffsetY, tagOpts = null) {
  const mode = lBasic.actorTagMode || "text";
  const showIcon = mode === "icon" || mode === "icon-text";
  const showText = mode === "text" || mode === "icon-text";
  const iconPx = Math.max(18, Math.round(fontPx * 1.15 * ((lBasic.actorTagIconSizePct ?? 115) / 100)));
  const innerGap = showIcon && showText ? Math.max(3, 5 * scaleRatio) : 0;
  const roleKind = classifyActorRole(actorLabel);
  const rawOffX = tagOpts && Number.isFinite(tagOpts.offsetXOverride) ? tagOpts.offsetXOverride : (lBasic.actorTagOffsetX || 0);
  const rawOffY = tagOpts && Number.isFinite(tagOpts.offsetYOverride) ? tagOpts.offsetYOverride : (lBasic.actorTagOffsetY || 0);
  const tagOffX = rawOffX * scaleRatio;
  const tagOffY = rawOffY * scaleRatio;

  ctx.save();
  if (tagOffX !== 0 || tagOffY !== 0) {
    ctx.translate(tagOffX, tagOffY);
  }

  let curX = x;
  if (showIcon) {
    const svgIcon = resolveActorTagSvgIcon(lBasic.actorTagIcon, roleKind);
    const pWhite = svgIcon?.whiteSvg ? getCachedPath2D(svgIcon.whiteSvg) : null;
    const pRed = svgIcon?.redSvg ? getCachedPath2D(svgIcon.redSvg) : null;
    const pBlue = svgIcon?.blueSvg ? getCachedPath2D(svgIcon.blueSvg) : null;
    // Vertically centered on the lyric line midpoint `y` (1:1 match to Live Preview `alignSelf: "center"`)
    const iconTopY = y - iconPx * 0.5;
    const iconCenterY = y;

    if (pWhite || pRed || pBlue) {
      // Exact 1:1 vector match to App's `ActorTagIconSvg` (viewBox "-6 -6 112 112"), bitmap-cached for 60fps+ playback
      const cachedIcon = getCachedActorIconBitmap(svgIcon, iconPx, roleKind, pWhite, pRed, pBlue);
      if (cachedIcon) {
        ctx.drawImage(cachedIcon.canvas, curX - cachedIcon.pad, iconTopY - cachedIcon.pad);
      } else {
        const scale = iconPx / 112;
        const strokeW = 5.4;
        ctx.save();
        ctx.translate(curX + 6 * scale, iconTopY + 6 * scale);
        ctx.scale(scale, scale);
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.shadowColor = "rgba(0,0,0,0.88)";
        ctx.shadowBlur = 1.6 / scale;
        ctx.shadowOffsetX = 1 / scale;
        ctx.shadowOffsetY = 2 / scale;

        const paintLayer = (path2d, fillCol, lw) => {
          if (!path2d) return;
          ctx.strokeStyle = "#FFFFFF";
          ctx.lineWidth = lw;
          ctx.stroke(path2d);
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 0;
          ctx.fillStyle = fillCol;
          ctx.fill(path2d, "evenodd");
        };

        if (pWhite) paintLayer(pWhite, "#FFFFFF", strokeW);
        if (pRed) paintLayer(pRed, svgIcon.redColor || "#FF2B1E", pWhite ? 1.1 : strokeW);
        if (pBlue) paintLayer(pBlue, svgIcon.blueColor || "#0E24DF", pWhite ? 1.1 : strokeW);
        ctx.restore();
      }
    } else {
      const r = iconPx * 0.46;
      const cx = curX + iconPx * 0.5;
      const badgeColor = roleKind === "female" ? "#E11D48" : roleKind === "duet" ? "#9333EA" : "#2563EB";
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 5 * scaleRatio;
      ctx.fillStyle = badgeColor;
      ctx.beginPath();
      ctx.arc(cx, y, r, 0, TWO_PI);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineWidth = Math.max(1.5, iconPx * 0.06);
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();
      ctx.restore();
    }
    curX += iconPx + innerGap;
  }

  if (showText) {
    ctx.save();
    const tagFontPx = Math.max(11, Math.round(fontPx * 0.44));
    ctx.font = `700 ${tagFontPx}px "Segoe UI", Arial, sans-serif`;
    const label = `${actorLabel}:`;
    const tw = ctx.measureText(label).width;
    const padX = Math.round(6 * scaleRatio);
    const padY = Math.round(3 * scaleRatio);
    const bw = tw + padX * 2;
    const bh = tagFontPx + padY * 2;
    drawRoundedRectPath(ctx, curX, y - bh * 0.5, bw, bh, 4 * scaleRatio);
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fill();
    ctx.lineWidth = Math.max(1, scaleRatio);
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.stroke();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#FCD34D";
    ctx.fillText(label, curX + padX, y);
    ctx.restore();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Shutter Motion Blur Helpers (exact port of kara_deobf/renderer/render.js)
// ---------------------------------------------------------------------------
function sampleShutterPositions(evalSweepX, t, shutterDur, currentX) {
  if (!(shutterDur > 0)) return [currentX];
  const samples = [];
  for (let i = 0; i < SHUTTER_SUBSAMPLES; i++) {
    samples.push(evalSweepX(t - (shutterDur * (SHUTTER_SUBSAMPLES - i)) / SHUTTER_SUBSAMPLES));
  }
  samples.push(currentX);
  for (let i = SHUTTER_SUBSAMPLES - 1; i >= 0; i--) {
    if (!(samples[i] <= samples[i + 1])) samples[i] = samples[i + 1];
  }
  return samples;
}

function drawShutterSlices(samples, drawSlice, leftBound) {
  const last = samples.length - 1;
  const x0 = samples[0];
  const x1 = samples[last];
  const sweepSpeed = x1 - x0;
  if (!(sweepSpeed > 1.5)) {
    drawSlice(leftBound, x1, 1);
    return;
  }
  const coverageAt = (x) => {
    for (let i = 0; i < last; i++) {
      if (x < samples[i + 1]) {
        const span = samples[i + 1] - samples[i];
        return 1 - (i + (span > 0 ? (x - samples[i]) / span : 0)) / last;
      }
    }
    return 0;
  };
  drawSlice(leftBound, x0, 1);
  const slices = Math.min(12, Math.ceil(sweepSpeed / 3));
  for (let i = 0; i < slices; i++) {
    const sx0 = x0 + (sweepSpeed * i) / slices;
    const sx1 = x0 + (sweepSpeed * (i + 1)) / slices;
    const alpha = coverageAt((sx0 + sx1) * 0.5);
    if (alpha > 0.004) drawSlice(sx0, sx1, alpha);
  }
}

// ---------------------------------------------------------------------------
// Karaoke Row Renderer (2-Row / 1-Row Mode)
// ---------------------------------------------------------------------------
function getLineWords(line) {
  if (Array.isArray(line.syllables) && line.syllables.length > 0) {
    return line.syllables;
  }
  const rawWords = String(line.text || "").trim().split(/\s+/).filter(Boolean);
  if (!rawWords.length) return [];
  const start = Number(line.startTime) || 0;
  const end = Math.max(start + 0.2, Number(line.endTime) || start + 1);
  const step = (end - start) / rawWords.length;
  return rawWords.map((text, idx) => ({
    text,
    startTime: start + idx * step,
    endTime: start + (idx + 1) * step
  }));
}

function computeRowAnchorGeometry(ctx, slotData, rowSlot, rowY, params) {
  if (!slotData || !slotData.line) return null;
  const {
    width,
    height,
    scaleRatio,
    baseRelFont,
    isOneRow,
    isTwoRows,
    style,
    timedLines,
    effectiveSignals,
    fmt
  } = params;

  const { line } = slotData;
  const actorLabel = line.actorName || line.role || "Nam";
  const lineRes = resolveStyleForActor(style, actorLabel);
  const lBasic = lineRes.basic;
  const lSub = lineRes.subtitle;
  const lEff = lineRes.effects;

  const userScale = Math.max(0.4, (lineRes.fontSize || 24) / 24);
  const layoutScale = clamp((Number(lBasic.layoutScalePct) || 100) / 100, 0.3, 2.5);
  const fontPx = Math.max(14, height * baseRelFont * userScale * layoutScale * (isOneRow ? 1.15 : 1));
  const isRtl = Boolean(lBasic.rightToLeft);
  const isVerticalText = Boolean(lBasic.verticalText);
  const pathCurvature = clamp(Number(lBasic.pathCurvature) || 0, -100, 100);
  const hasCurve = !isVerticalText && Math.abs(pathCurvature) >= 0.5;

  const align = isOneRow
    ? lBasic.row1Align || "center"
    : isTwoRows
      ? rowSlot === "row1"
        ? lBasic.row1Align
        : lBasic.row2Align
      : "center";
  const rowOffX = (rowSlot === "row1" ? lBasic.row1OffsetX : lBasic.row2OffsetX) * scaleRatio;
  const rowOffY = (rowSlot === "row1" ? lBasic.row1OffsetY : lBasic.row2OffsetY) * scaleRatio;

  const words = getLineWords(line);
  if (!words.length) return null;
  const fontCss = `${lineRes.isItalic ? "italic " : ""}${lineRes.isBold ? "800 " : "500 "}${Math.round(fontPx)}px "${lineRes.font}", "Segoe UI", Arial, sans-serif`;

  ctx.save();
  ctx.font = fontCss;
  if ("letterSpacing" in ctx && lSub.tracking) {
    ctx.letterSpacing = `${(lSub.tracking * scaleRatio).toFixed(2)}px`;
  }
  const formattedWords = words.map((w) => fmt(w.text, lineRes.font));
  const spaceW = fontPx * 0.26;
  const wordMetrics = [];
  let cursor = 0;
  let maxWordW = 0;
  for (let i = 0; i < formattedWords.length; i++) {
    const ww = ctx.measureText(formattedWords[i]).width;
    if (ww > maxWordW) maxWordW = ww;
    wordMetrics.push({
      text: formattedWords[i],
      raw: words[i],
      x: cursor,
      w: ww
    });
    cursor += ww + (i < formattedWords.length - 1 ? spaceW : 0);
  }
  const textTotalW = Math.max(1, cursor);
  if (isRtl && !isVerticalText) {
    for (let i = 0; i < wordMetrics.length; i++) {
      wordMetrics[i].x = textTotalW - (wordMetrics[i].x + wordMetrics[i].w);
    }
  }

  const actorTagRule = lBasic.actorTagVisibilityRule || "on-change";
  const allowTag =
    slotData.showTagByRule !== undefined
      ? slotData.showTagByRule
      : slotData.sourceIndex !== undefined
        ? shouldShowActorTagAtIndex(timedLines, slotData.sourceIndex, actorTagRule, effectiveSignals)
        : true;
  const showTag = Boolean(lBasic.showActorLabel && allowTag);
  const tagInfo = showTag
    ? measureActorTagVisualSize(ctx, actorLabel, lBasic, fontPx, scaleRatio)
    : { visualW: 0, visualH: 0, gap: 0, advanceW: 0 };
  const tagWidth = showTag ? tagInfo.advanceW : 0;
  ctx.restore();

  const aspectScaleX = (lSub.aspectPct || 100) / 100;
  const contentTotalW = tagWidth + textTotalW;
  const safeMaxW = width * 0.88;
  const fitScale = contentTotalW * aspectScaleX > safeMaxW ? safeMaxW / (contentTotalW * aspectScaleX) : 1;
  const leftPad = width * 0.06;
  const rightPad = width * 0.94;
  const scaledContentW = contentTotalW * fitScale * aspectScaleX;
  const scaledTagW = tagWidth * fitScale * aspectScaleX;
  const scaledTextW = textTotalW * fitScale * aspectScaleX;
  let anchorX;
  if (align === "left") anchorX = leftPad;
  else if (align === "right") anchorX = rightPad - scaledContentW;
  else anchorX = (width - scaledContentW) * 0.5;

  const rowLeftX = anchorX + rowOffX;
  const rowRightX = anchorX + rowOffX + scaledContentW;
  const rowCenterX = anchorX + rowOffX + scaledContentW * 0.5;
  const textLeftX = isRtl ? rowLeftX : rowLeftX + scaledTagW;
  const textRightX = isRtl ? rowRightX - scaledTagW : rowRightX;
  const rowMidY = rowY + rowOffY;

  // Vertical column geometry (shared 1:1 between drawKaraokeRow and Countdown)
  const stepY = fontPx * 1.14;
  const wordsH = Math.max(fontPx, wordMetrics.length * stepY);
  const tagGapV = Math.max(6 * scaleRatio, fontPx * 0.24);
  const tagBlockH = showTag ? tagInfo.visualH + tagGapV : 0;
  const colTotalH = tagBlockH + wordsH;
  const vMargin = Math.max(8, height * (height > width ? 0.08 : 0.045) * ((lBasic.viewportOffsetY ?? style.verticalMargin ?? 45) / 45));
  const signalReserveH = Number(params.verticalSignalReserveH) || 0;
  const maxColH = Math.max(height * 0.42, height - vMargin * 2 - signalReserveH);
  const vFitScale = colTotalH > maxColH ? Math.max(0.35, maxColH / colTotalH) : 1;
  const effColH = colTotalH * vFitScale;
  const vpAl = String(lBasic.viewportAlign || "bottom");
  let colTopBaseY;
  if (vpAl.startsWith("top")) {
    colTopBaseY = vMargin + signalReserveH;
  } else if (vpAl === "left" || vpAl === "center" || vpAl === "right") {
    colTopBaseY = Math.max(vMargin + signalReserveH, (height - effColH) * 0.5);
  } else {
    colTopBaseY = Math.max(vMargin + signalReserveH, height - vMargin - effColH);
  }
  const colCenterBaseY = colTopBaseY + effColH * 0.5;
  const colCenterBaseX = Number.isFinite(params.verticalColCenterX) ? params.verticalColCenterX : width * 0.5;
  const colCenterX = colCenterBaseX + rowOffX;
  const colCenterY = colCenterBaseY + rowOffY;
  const colTopY = colTopBaseY + rowOffY;

  return {
    actorLabel,
    lineRes,
    lBasic,
    lSub,
    lEff,
    fontPx,
    fontCss,
    words,
    formattedWords,
    wordMetrics,
    textTotalW,
    maxWordW,
    isRtl,
    isVerticalText,
    pathCurvature,
    hasCurve,
    align,
    rowOffX,
    rowOffY,
    showTag,
    tagInfo,
    tagWidth,
    aspectScaleX,
    contentTotalW,
    fitScale,
    scaledContentW,
    scaledTagW,
    scaledTextW,
    anchorX,
    rowLeftX,
    rowRightX,
    rowCenterX,
    textLeftX,
    textRightX,
    rowMidY,
    rotationDeg: Number(lSub.rotationDeg) || 0,
    // Vertical metrics
    stepY,
    tagGapV,
    tagBlockH,
    colTotalH,
    vFitScale,
    effColH,
    colCenterBaseX,
    colCenterBaseY,
    colCenterX,
    colCenterY,
    colTopY
  };
}

function drawKaraokeRow(ctx, slotData, rowSlot, rowY, params) {
  if (!slotData || !slotData.line) return;
  const {
    width,
    height,
    scaleRatio,
    baseRelFont,
    isOneRow,
    isTwoRows,
    style,
    timedLines,
    effectiveSignals,
    t,
    opts,
    fmt
  } = params;

  const { line, isPreRoll, demoWipePct } = slotData;
  const actorLabel = line.actorName || line.role || "Nam";
  const lineRes = resolveStyleForActor(style, actorLabel);
  const lBasic = lineRes.basic;
  const lSub = lineRes.subtitle;
  const lEff = lineRes.effects;

  const userScale = Math.max(0.4, (lineRes.fontSize || 24) / 24);
  const layoutScale = clamp((Number(lBasic.layoutScalePct) || 100) / 100, 0.3, 2.5);
  const fontPx = Math.max(14, height * baseRelFont * userScale * layoutScale * (isOneRow ? 1.15 : 1));
  const strokeUnitPx = Math.max(0.7, (fontPx * 0.045) / 3.5);
  const isKaramaxClassic = lineRes.wipeStyle === "karamax-classic";
  const is3DCinema = lineRes.wipeStyle === "3d-cinema";
  const strokeScaleFactor = isKaramaxClassic ? 1.85 : 1;
  const isRtl = Boolean(lBasic.rightToLeft);
  const isVerticalText = Boolean(lBasic.verticalText);
  const pathCurvature = clamp(Number(lBasic.pathCurvature) || 0, -100, 100);
  const hasCurve = !isVerticalText && Math.abs(pathCurvature) >= 0.5;

  const align = isOneRow
    ? lBasic.row1Align || "center"
    : isTwoRows
      ? rowSlot === "row1"
        ? lBasic.row1Align
        : lBasic.row2Align
      : "center";
  const rowOffX = (rowSlot === "row1" ? lBasic.row1OffsetX : lBasic.row2OffsetX) * scaleRatio;
  const rowOffY = (rowSlot === "row1" ? lBasic.row1OffsetY : lBasic.row2OffsetY) * scaleRatio;

  // Row enter/exit transitions
  let transOpacity = isPreRoll && lineRes.wipeStyle === "apple-sing" ? 0.52 : 1;
  let transDx = 0;
  let transDy = 0;
  let transScale = 1;
  let transRotDeg = 0;

  if (lEff.transitionEnabled && demoWipePct === undefined && slotData.slotStart !== undefined && slotData.slotEnd !== undefined) {
    const rawInDur = Math.max(0.05, (lEff.transitionInDurationMs || 220) / 1000);
    const outType = lEff.transitionOutSameAsIn ? lEff.transitionInType : lEff.transitionOutType;
    const rawOutDur = Math.max(
      0.05,
      ((lEff.transitionOutSameAsIn ? lEff.transitionInDurationMs : lEff.transitionOutDurationMs) || 220) / 1000
    );
    const singStart = slotData.singStart ?? line.startTime;
    const singEnd = slotData.singEnd ?? line.endTime;
    const preRollSpan = Math.max(0, singStart - slotData.slotStart);
    const postRollSpan = Math.max(0, slotData.slotEnd - singEnd);
    const slotSpan = Math.max(0.1, slotData.slotEnd - slotData.slotStart);
    const inDur = preRollSpan >= rawInDur ? rawInDur : Math.min(rawInDur, slotSpan * 0.48);
    const outDur = postRollSpan >= rawOutDur ? rawOutDur : Math.min(rawOutDur, slotSpan * 0.48);
    const applyIn = lEff.transitionScope === "every-row" || Boolean(slotData.isSectionStart);
    const applyOut = lEff.transitionScope === "every-row" || Boolean(slotData.isSectionEnd);
    const inAmt = (lEff.transitionInAmount || 24) * scaleRatio;
    const outAmt = ((lEff.transitionOutSameAsIn ? lEff.transitionInAmount : lEff.transitionOutAmount ?? lEff.transitionInAmount) || 24) * scaleRatio;
    const outCurve = lEff.transitionOutSameAsIn ? lEff.transitionInCurve : lEff.transitionOutCurve || lEff.transitionInCurve;

    if (applyIn && lEff.transitionInType !== "none" && inDur > 0 && t - slotData.slotStart < inDur) {
      const p = evaluateMotionCurve((t - slotData.slotStart) / inDur, lEff.transitionInCurve);
      transOpacity *= clamp(p, 0, 1);
      if (lEff.transitionInType === "falling") transDy += (1 - p) * -inAmt;
      else if (lEff.transitionInType === "roll") transDx += (1 - p) * -inAmt * 1.4;
      else if (lEff.transitionInType === "zoom") transScale *= 0.72 + 0.28 * p;
      else if (lEff.transitionInType === "twist") transRotDeg += (1 - p) * -14;
    } else if (applyOut && outType !== "none" && outDur > 0 && slotData.slotEnd - t < outDur) {
      const p = evaluateMotionCurve((slotData.slotEnd - t) / outDur, outCurve);
      transOpacity *= clamp(p, 0, 1);
      if (outType === "falling") transDy += (1 - p) * outAmt;
      else if (outType === "roll") transDx += (1 - p) * outAmt * 1.4;
      else if (outType === "zoom") transScale *= 0.75 + 0.25 * p;
      else if (outType === "twist") transRotDeg += (1 - p) * 14;
    }
  }
  if (transOpacity <= 0.005) return;

  const words = getLineWords(line);
  if (!words.length) return;

  const fontCss = `${lineRes.isItalic ? "italic " : ""}${lineRes.isBold ? "800 " : "500 "}${Math.round(fontPx)}px "${lineRes.font}", "Segoe UI", Arial, sans-serif`;

  ctx.save();
  ctx.font = fontCss;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  if ("letterSpacing" in ctx && lSub.tracking) {
    ctx.letterSpacing = `${(lSub.tracking * scaleRatio).toFixed(2)}px`;
  }

  const formattedWords = words.map((w) => fmt(w.text, lineRes.font));
  const fullLineText = formattedWords.join(" ");
  // Exact match to DOM `SingleLineFittedRow` (`gap-x-[0.26em]`) between word spans!
  const spaceW = fontPx * 0.26;
  const wordMetrics = [];
  let cursor = 0;
  for (let i = 0; i < formattedWords.length; i++) {
    const ww = ctx.measureText(formattedWords[i]).width;
    wordMetrics.push({
      text: formattedWords[i],
      raw: words[i],
      x: cursor,
      w: ww
    });
    cursor += ww + (i < formattedWords.length - 1 ? spaceW : 0);
  }
  const textTotalW = Math.max(1, cursor);
  if (isRtl && !isVerticalText) {
    for (let i = 0; i < wordMetrics.length; i++) {
      wordMetrics[i].x = textTotalW - (wordMetrics[i].x + wordMetrics[i].w);
    }
  }

  const actorTagRule = lBasic.actorTagVisibilityRule || "on-change";
  const allowTag =
    slotData.showTagByRule !== undefined
      ? slotData.showTagByRule
      : slotData.sourceIndex !== undefined
        ? shouldShowActorTagAtIndex(timedLines, slotData.sourceIndex, actorTagRule, effectiveSignals)
        : true;
  const showTag = Boolean(lBasic.showActorLabel && allowTag);
  const tagInfo = showTag
    ? measureActorTagVisualSize(ctx, actorLabel, lBasic, fontPx, scaleRatio)
    : { visualW: 0, visualH: 0, gap: 0, advanceW: 0 };
  const tagWidth = showTag ? tagInfo.advanceW : 0;

  const contentTotalW = tagWidth + textTotalW;
  const safeMaxW = width * 0.88;
  const aspectScaleX = (lSub.aspectPct || 100) / 100;
  const fitScale = contentTotalW * aspectScaleX > safeMaxW ? safeMaxW / (contentTotalW * aspectScaleX) : 1;

  const leftPad = width * 0.06;
  const rightPad = width * 0.94;
  const scaledContentW = contentTotalW * fitScale * aspectScaleX;
  let anchorX;
  if (align === "left") anchorX = leftPad;
  else if (align === "right") anchorX = rightPad - scaledContentW;
  else anchorX = (width - scaledContentW) * 0.5;

  ctx.globalAlpha *= transOpacity;
  // Only apply non-normal blend modes when compositing over a visible background (never on transparent overlay canvases
  // where modes like "lighten" would corrupt the sung layer composited over the white unsung base!).
  const activeRowBlend =
    lEff.blendMode && lEff.blendMode !== "normal"
      ? lEff.blendMode
      : lSub.blendMode && lSub.blendMode !== "normal"
        ? lSub.blendMode
        : null;
  if (!opts.noBg && !opts.alphaMode && activeRowBlend) {
    try {
      ctx.globalCompositeOperation = activeRowBlend;
    } catch {
      // ignore unsupported composite op
    }
  }

  const tx = transDx === 0 ? Math.round(anchorX + rowOffX) : anchorX + rowOffX + transDx;
  const ty = transDy === 0 ? Math.round(rowY + rowOffY) : rowY + rowOffY + transDy;
  ctx.translate(tx, ty);
  if (transScale !== 1 || fitScale !== 1) {
    const cx = scaledContentW * 0.5;
    ctx.translate(cx, 0);
    ctx.scale(transScale, transScale);
    ctx.translate(-cx, 0);
  }
  if (transRotDeg !== 0 || lSub.rotationDeg) {
    const cx = scaledContentW * 0.5;
    ctx.translate(cx, 0);
    ctx.rotate(((transRotDeg + (lSub.rotationDeg || 0)) * Math.PI) / 180);
    ctx.translate(-cx, 0);
  }
  ctx.scale(fitScale * aspectScaleX, fitScale);
  if (lSub.slantDeg) {
    ctx.transform(1, 0, -Math.tan((lSub.slantDeg * Math.PI) / 180), 1, 0, 0);
  }

  // Draw actor tag at the reading start of horizontal lyrics (LEFT for LTR, RIGHT for RTL),
  // following pathCurvature arc height & tangent; verticalText draws its tag centered above word 0 below!
  if (showTag && !isVerticalText) {
    const fm = getCachedFontMetrics(ctx, fontCss, fontPx);
    const tagX = isRtl ? textTotalW + tagInfo.gap : 0;
    const tagOpts = isRtl ? { offsetXOverride: -(lBasic.actorTagOffsetX || 0) } : null;
    if (hasCurve) {
      const curveNorm = pathCurvature / 100;
      const u0 = isRtl ? 1 : -1;
      const wy0 = (1 - 0.35) * curveNorm * fontPx * 1.15;
      const wRot0 = curveNorm * u0 * 18 * 0.65;
      ctx.save();
      ctx.translate(tagX + tagInfo.visualW * 0.5, wy0);
      if (Math.abs(wRot0) > 0.05) ctx.rotate((wRot0 * Math.PI) / 180);
      drawActorTag(ctx, -tagInfo.visualW * 0.5, 0, actorLabel, lBasic, fontPx, scaleRatio, fm.midBaselineOffset, tagOpts);
      ctx.restore();
    } else {
      drawActorTag(ctx, tagX, 0, actorLabel, lBasic, fontPx, scaleRatio, fm.midBaselineOffset, tagOpts);
    }
  }

  if (!isRtl && !isVerticalText) {
    ctx.translate(Math.round(tagWidth), 0);
  }

  // Determine sweep mode
  const runStyle = String(lineRes.runMode || lineRes.wipeStyle || "wipe").toLowerCase();
  const isDiscrete = !lEff.runningColor || runStyle === "discrete";
  const isWordFade = runStyle === "wordfade";
  const isSoft = !isDiscrete && Boolean(lEff.gradientOverlayEnabled);
  const lightenPct = lEff.gradientOverlayEnabled ? clamp(Number(lEff.gradientOverlayLightenPct) || 0, 0, 100) : 0;
  const effCompositeOp =
    !opts.noBg && !opts.alphaMode && lEff.blendMode && lEff.blendMode !== "normal" && lEff.blendMode !== activeRowBlend
      ? lEff.blendMode
      : null;
  const isLuminous =
    runStyle === "glow" ||
    runStyle === "neon-trail" ||
    runStyle === "laser-beam" ||
    runStyle === "royal-sparkle" ||
    runStyle === "apple-sing";
  const hasWordMotion =
    lEff.transformEnabled ||
    runStyle === "bounce" ||
    runStyle === "wave" ||
    runStyle === "float-glide" ||
    runStyle === "apple-sing";

  const strokePad = Math.max(
    8,
    ((lEff.stroke1?.width || 4) + (lEff.stroke2?.enabled ? lEff.stroke2.width : 0) + (lEff.stroke3?.enabled ? lEff.stroke3.width : 0)) *
      strokeUnitPx *
      strokeScaleFactor *
      0.95
  );

  // Exact match to App DOM live preview feather formula (`computeKaraokePixelWavefrontMask` + `computeKaraokePixelBaseMask`)
  const isSwappedStroke = Boolean(
    lSub.stroke1?.enabled &&
      lEff.stroke1?.enabled &&
      String(lSub.stroke1.color || "").trim().toLowerCase() !== String(lEff.stroke1.color || "").trim().toLowerCase()
  );
  const effRegionPct = isSwappedStroke
    ? Math.min(clamp(lEff.gradientOverlayRegion || 22, 6, 45), 16)
    : clamp(lEff.gradientOverlayRegion || 22, 6, 45);
  const featherMaxPx = Math.max(6 * scaleRatio, Math.min(26 * scaleRatio, effRegionPct * 0.015 * fontPx));
  const isStrokeOnlyScope = lEff.overlayScope === "stroke-only";
  const maskBaseOut = lEff.overlayScope !== "fill-only";

  // Helper: wrap sung drawing with stroke-only base-fill preservation & gradientOverlayLightenPct brightness boost
  const applySungModifiers = (rawSungFn, fallbackFillSpec, textOrSegs, boxW) => (c2) => {
    c2.save();
    if (lightenPct > 0 && "filter" in c2) {
      try {
        c2.filter = `brightness(${(1 + lightenPct / 100).toFixed(2)})`;
      } catch { /* ignore unsupported filter */ }
    }
    rawSungFn(c2);
    if (isStrokeOnlyScope && fallbackFillSpec?.enabled !== false) {
      if ("filter" in c2) c2.filter = "none";
      c2.shadowColor = "transparent";
      c2.shadowBlur = 0;
      c2.shadowOffsetX = 0;
      c2.shadowOffsetY = 0;
      c2.fillStyle = createFillStyle(c2, fallbackFillSpec, fontPx, boxW);
      if (Array.isArray(textOrSegs)) {
        for (let k = 0; k < textOrSegs.length; k++) c2.fillText(textOrSegs[k].text, textOrSegs[k].x, 0);
      } else {
        c2.fillText(textOrSegs, 0, 0);
      }
    }
    c2.restore();
  };

  // Helper: render a layer to scratch canvas with an arbitrary `destination-in` linear mask,
  // guaranteeing zero banding, zero muddy grey halo, and zero base stroke bleed-through!
  const drawMaskedLayer = (targetCtx, drawFn, boxW, setupMaskGrad) => {
    const padX = Math.max(Math.ceil(strokePad * 2.2), Math.ceil(fontPx * 0.55));
    const padY = Math.max(Math.ceil(strokePad * 2), Math.ceil(fontPx * 1.45));
    const sw = Math.ceil(boxW + padX * 2);
    const sh = Math.ceil(padY * 2);
    const scratch = getFeatherScratchCanvas(sw, sh);
    if (!scratch || !scratch.ctx) return false;
    const sctx = scratch.ctx;
    const ox = padX;
    const oy = padY;
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalAlpha = 1;
    sctx.globalCompositeOperation = "source-over";
    if ("filter" in sctx) sctx.filter = "none";
    sctx.clearRect(0, 0, sw, sh);
    sctx.font = fontCss;
    sctx.textBaseline = "middle";
    sctx.textAlign = "left";
    sctx.lineJoin = "round";
    sctx.lineCap = "round";
    sctx.miterLimit = 2;
    if ("letterSpacing" in sctx && lSub.tracking) {
      sctx.letterSpacing = `${(lSub.tracking * scaleRatio).toFixed(2)}px`;
    }
    sctx.save();
    sctx.translate(ox, oy);
    drawFn(sctx);
    sctx.globalCompositeOperation = "destination-in";
    if ("filter" in sctx) sctx.filter = "none";
    sctx.fillStyle = setupMaskGrad(sctx, ox, oy, sw, sh);
    sctx.fillRect(-ox, -oy, sw, sh);
    sctx.restore();
    targetCtx.drawImage(scratch.canvas, 0, 0, sw, sh, -ox, -oy, sw, sh);
    return true;
  };

  // Helper: complementary base + silky-feathered sung crossfade (matches App DOM 1:1, supports LTR & RTL!)
  const drawBaseAndSungPair = (targetCtx, drawBaseFn, drawSungFn, localSweepX, boxW, isFullyCovered, rtl = false) => {
    const withSungBlend = (fn) => {
      if (!effCompositeOp) {
        fn();
        return;
      }
      targetCtx.save();
      try {
        targetCtx.globalCompositeOperation = effCompositeOp;
      } catch { /* ignore */ }
      fn();
      targetCtx.restore();
    };
    const drawHardClip = (fn, x0, x1, sliceAlpha = 1) => {
      if (!(x1 > x0) || sliceAlpha <= 0.004) return;
      targetCtx.save();
      targetCtx.globalAlpha *= sliceAlpha;
      targetCtx.beginPath();
      targetCtx.rect(x0, -fontPx * 1.25, x1 - x0, fontPx * 2.5);
      targetCtx.clip();
      fn(targetCtx);
      targetCtx.restore();
    };

    const fullLeft = -strokePad * 1.8;
    const fullRight = boxW + strokePad * 1.8;

    // Not yet swept -> pure unsung base
    if (localSweepX <= fullLeft && !isFullyCovered) {
      drawBaseFn(targetCtx);
      return;
    }

    // Fully swept -> skip unsung base (unless fill-only) so base stroke never doubles behind sung stroke!
    if (isFullyCovered) {
      if (!maskBaseOut) drawBaseFn(targetCtx);
      withSungBlend(() => drawSungFn(targetCtx));
      return;
    }

    const sweepEdge = rtl ? boxW - localSweepX : localSweepX;

    // Crisp wipe (non-soft)
    if (!isSoft) {
      if (rtl) {
        if (maskBaseOut) {
          drawHardClip(drawBaseFn, fullLeft, sweepEdge, 1);
        } else {
          drawBaseFn(targetCtx);
        }
        withSungBlend(() => drawHardClip(drawSungFn, sweepEdge, fullRight, 1));
      } else {
        if (maskBaseOut) {
          drawHardClip(drawBaseFn, localSweepX, fullRight, 1);
        } else {
          drawBaseFn(targetCtx);
        }
        withSungBlend(() => drawHardClip(drawSungFn, fullLeft, localSweepX, 1));
      }
      return;
    }

    // Soft silky feathered crossfade matching DOM `computeKaraokePixelWavefrontMask` + `computeKaraokePixelBaseMask`
    const featherSpan = Math.min(featherMaxPx, Math.max(6 * scaleRatio, boxW * 0.42));
    const half = Math.max(3 * scaleRatio, featherSpan * 0.5);
    const gradLeft = localSweepX - half;
    const gradRight = localSweepX + half;

    if (gradLeft >= boxW + strokePad * 0.85) {
      if (!maskBaseOut) drawBaseFn(targetCtx);
      withSungBlend(() => drawSungFn(targetCtx));
      return;
    }

    // 1. Base (unsung) layer: masked out cleanly behind swept side so black stroke never bleeds under white active stroke!
    if (maskBaseOut) {
      const baseOk = drawMaskedLayer(targetCtx, drawBaseFn, boxW, (sctx, ox) => {
        if (rtl) {
          const b0 = Math.min(boxW + ox, sweepEdge + half * 1.0);
          const b1 = Math.min(b0 - 1, sweepEdge + half * 0.30);
          const g = sctx.createLinearGradient(b0, 0, b1, 0);
          g.addColorStop(0, "rgba(0,0,0,0)");
          g.addColorStop(1, "rgba(0,0,0,1)");
          return g;
        }
        const b0 = Math.max(-ox, localSweepX - half * 1.0);
        const b1 = Math.max(b0 + 1, localSweepX - half * 0.30);
        const g = sctx.createLinearGradient(b0, 0, b1, 0);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(1, "rgba(0,0,0,1)");
        return g;
      });
      if (!baseOk) {
        if (rtl) drawHardClip(drawBaseFn, fullLeft, sweepEdge + half * 0.4, 1);
        else drawHardClip(drawBaseFn, localSweepX - half * 0.4, fullRight, 1);
      }
    } else {
      drawBaseFn(targetCtx);
    }

    // 2. Sung overlay layer: smooth 5-stop S-curve feather from swept edge (1) -> unswept (0)
    withSungBlend(() => {
      const ovOk = drawMaskedLayer(targetCtx, drawSungFn, boxW, (sctx, ox) => {
        if (rtl) {
          const g0 = Math.min(boxW + ox, sweepEdge + half);
          const g1 = Math.min(g0 - 1, sweepEdge - half);
          const g = sctx.createLinearGradient(g0, 0, g1, 0);
          g.addColorStop(0, "rgba(0,0,0,1)");
          g.addColorStop(0.25, "rgba(0,0,0,0.88)");
          g.addColorStop(0.5, "rgba(0,0,0,0.5)");
          g.addColorStop(0.75, "rgba(0,0,0,0.12)");
          g.addColorStop(1, "rgba(0,0,0,0)");
          return g;
        }
        const g0 = Math.max(-ox, gradLeft);
        const g1 = Math.max(g0 + 1, gradRight);
        const g = sctx.createLinearGradient(g0, 0, g1, 0);
        g.addColorStop(0, "rgba(0,0,0,1)");
        g.addColorStop(0.25, "rgba(0,0,0,0.88)");
        g.addColorStop(0.5, "rgba(0,0,0,0.5)");
        g.addColorStop(0.75, "rgba(0,0,0,0.12)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        return g;
      });
      if (!ovOk) {
        if (rtl) {
          drawHardClip(drawSungFn, sweepEdge, fullRight, 1);
        } else {
          const coreEnd = Math.max(fullLeft, gradLeft);
          if (coreEnd > fullLeft) drawHardClip(drawSungFn, fullLeft, coreEnd, 1);
          const span = Math.max(1, gradRight - gradLeft);
          const N = 16;
          for (let k = 0; k < N; k++) {
            const sx0 = gradLeft + (span * k) / N;
            const sx1 = (k === N - 1 ? gradRight : gradLeft + (span * (k + 1)) / N) + 0.6;
            drawHardClip(drawSungFn, sx0, sx1, 1 - smoothstep((k + 0.5) / N));
          }
        }
      }
    });
  };

  // Legato-bridged & velocity-equalized word spans (matching Kara Studio's uniform pacing)
  const pacedWords = wordMetrics.map((wm, idx) => {
    const st = Number(wm.raw.startTime) || 0;
    const et = Math.max(st + 0.05, Number(wm.raw.endTime) || st + 0.25);
    const spanW = idx < wordMetrics.length - 1 ? Math.max(8, wordMetrics[idx + 1].x - wm.x) : Math.max(8, wm.w);
    return { st, et, w: spanW };
  });
  for (let i = 0; i < pacedWords.length - 1; i++) {
    const gap = pacedWords[i + 1].st - pacedWords[i].et;
    if (gap > 0 && gap <= 0.45) {
      pacedWords[i].et = pacedWords[i + 1].st;
    } else if (gap < 0) {
      pacedWords[i].et = Math.max(pacedWords[i].st + 0.05, pacedWords[i + 1].st);
    }
  }
  {
    let subStart = 0;
    while (subStart < pacedWords.length) {
      let subEnd = subStart;
      while (subEnd < pacedWords.length - 1 && pacedWords[subEnd + 1].st - pacedWords[subEnd].et <= 0.015) {
        subEnd++;
      }
      if (subEnd - subStart + 1 >= 3) {
        const interiorEnd = subEnd - 1;
        const phraseStart = pacedWords[subStart].st;
        const phraseEnd = pacedWords[interiorEnd].et;
        const phraseDur = Math.max(0.15, phraseEnd - phraseStart);
        let totalW = 0;
        for (let k = subStart; k <= interiorEnd; k++) totalW += pacedWords[k].w;
        if (totalW > 0 && phraseDur >= (interiorEnd - subStart + 1) * 0.12) {
          let cumW = 0;
          for (let k = subStart; k < interiorEnd; k++) {
            cumW += pacedWords[k].w;
            const evenB = phraseStart + phraseDur * (cumW / totalW);
            const rawB = pacedWords[k].et;
            const delta = clamp((evenB - rawB) * 0.68, -0.11, 0.11);
            const minB = pacedWords[k].st + 0.07;
            const maxB = pacedWords[k + 1].et - 0.07;
            if (maxB > minB) {
              const nextB = clamp(rawB + delta, minB, maxB);
              pacedWords[k].et = nextB;
              pacedWords[k + 1].st = nextB;
            }
          }
        }
      }
      subStart = subEnd + 1;
    }
  }

  // Compute continuous inter-word sweep X at any timestamp `sampleT`
  const evalSweepX = (sampleT) => {
    if (isPreRoll || !lEff.enabled) return 0;
    if (demoWipePct !== undefined) {
      return textTotalW * clamp(demoWipePct / 100, 0, 1);
    }
    let sx = 0;
    for (let i = 0; i < wordMetrics.length; i++) {
      const wm = wordMetrics[i];
      const pw = pacedWords[i];
      const st = pw.st;
      const et = pw.et;
      if (sampleT < st) break;
      if (sampleT >= et) {
        if (i < wordMetrics.length - 1) {
          const nextWm = wordMetrics[i + 1];
          const nextSt = pacedWords[i + 1].st;
          const gap = nextSt - et;
          if (sampleT < nextSt) {
            if (gap > 0.001 && gap <= 0.45) {
              const gp = smoothstep(clamp((sampleT - et) / gap, 0, 1));
              sx = wm.x + wm.w + (nextWm.x - (wm.x + wm.w)) * gp;
            } else {
              sx = wm.x + wm.w + spaceW * 0.35;
            }
            break;
          }
          sx = nextWm.x;
        } else {
          const endPad = strokePad + (isSoft ? featherMaxPx * 0.7 : 0);
          const finishP = smoothstep(clamp((sampleT - et) / 0.08, 0, 1));
          sx = wm.x + wm.w + endPad * finishP;
        }
      } else {
        const p = isDiscrete ? 1 : clamp((sampleT - st) / Math.max(0.05, et - st), 0, 1);
        const spanEndX = i < wordMetrics.length - 1 && pacedWords[i + 1].st - et <= 0.015 ? wordMetrics[i + 1].x : wm.x + wm.w;
        sx = wm.x + (spanEndX - wm.x) * p;
        break;
      }
    }
    return sx;
  };

  // Optional phonetic ruby above words
  if (lSub.phonetic?.enabled) {
    const phFontPx = Math.max(10, Math.round(fontPx * ((lSub.phonetic.scalePct || 50) / 100)));
    ctx.save();
    ctx.font = `700 ${phFontPx}px "${resolvedOrFallbackFont(lSub.phonetic.fontFamily, lineRes.font)}", "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.miterLimit = 2;
    for (let i = 0; i < wordMetrics.length; i++) {
      const wm = wordMetrics[i];
      const phText = wm.raw.phoneticText || (i === 0 ? line.phoneticText : "");
      if (!phText) continue;
      const dur = Math.max(0.05, wm.raw.endTime - wm.raw.startTime);
      const p = demoWipePct !== undefined ? demoWipePct / 100 : clamp((t - wm.raw.startTime) / dur, 0, 1);
      const activePh = lSub.phonetic.enableEffects && !isPreRoll && p >= 0.5;
      const phX = wm.x + wm.w * 0.5 + (lSub.phonetic.offsetX || 0) * scaleRatio;
      const phY = -fontPx * 0.55 + (lSub.phonetic.offsetY || 0) * scaleRatio - Math.max(2, (lSub.phonetic.minSpacing || 5) * 0.4);
      ctx.lineWidth = Math.max(1.5, strokeUnitPx * 2);
      ctx.strokeStyle = lSub.stroke1.color;
      const renderedPh = fmt(phText, lSub.phonetic.fontFamily || lineRes.font);
      ctx.strokeText(renderedPh, phX, phY);
      ctx.fillStyle = activePh ? lEff.fill.color : lSub.fill.color;
      ctx.fillText(renderedPh, phX, phY);
    }
    ctx.restore();
  }

  // Per-word smooth eased motion / vertical column / curved path / RTL mode
  if (hasWordMotion || hasCurve || isRtl || isVerticalText) {
    if (isVerticalText) {
      // Undo horizontal row transform & position as a clean upright vertical word column
      // with Actor Tag centered directly ABOVE word 0 (exact parity with computeRowAnchorGeometry).
      ctx.restore();
      ctx.save();
      ctx.font = fontCss;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.globalAlpha *= transOpacity;
      if ("letterSpacing" in ctx && lSub.tracking) {
        ctx.letterSpacing = `${(lSub.tracking * scaleRatio).toFixed(2)}px`;
      }
      const stepY = fontPx * 1.14;
      const wordsH = Math.max(fontPx, wordMetrics.length * stepY);
      const tagGapV = Math.max(6 * scaleRatio, fontPx * 0.24);
      const tagBlockH = showTag ? tagInfo.visualH + tagGapV : 0;
      const colTotalH = tagBlockH + wordsH;
      const vMargin = Math.max(8, height * (height > width ? 0.08 : 0.045) * ((lBasic.viewportOffsetY ?? style.verticalMargin ?? 45) / 45));
      const signalReserveH = Number(params.verticalSignalReserveH) || 0;
      const maxColH = Math.max(height * 0.42, height - vMargin * 2 - signalReserveH);
      const vFitScale = colTotalH > maxColH ? Math.max(0.35, maxColH / colTotalH) : 1;
      const effColH = colTotalH * vFitScale;
      const colCenterX = Number.isFinite(params.verticalColCenterX) ? params.verticalColCenterX : width * 0.5;
      const vpAl = String(lBasic.viewportAlign || "bottom");
      let colTopBaseY;
      if (vpAl.startsWith("top")) {
        colTopBaseY = vMargin + signalReserveH;
      } else if (vpAl === "left" || vpAl === "center" || vpAl === "right") {
        colTopBaseY = Math.max(vMargin + signalReserveH, (height - effColH) * 0.5);
      } else {
        colTopBaseY = Math.max(vMargin + signalReserveH, height - vMargin - effColH);
      }
      const colCenterY = colTopBaseY + effColH * 0.5;
      ctx.translate(colCenterX + rowOffX + transDx, colCenterY + rowOffY + transDy);
      if (transScale !== 1) ctx.scale(transScale, transScale);
      if (transRotDeg !== 0 || lSub.rotationDeg) {
        ctx.rotate(((transRotDeg + (lSub.rotationDeg || 0)) * Math.PI) / 180);
      }
      const localTopY = -colTotalH * 0.5;
      if (showTag) {
        const fm = getCachedFontMetrics(ctx, fontCss, fontPx);
        const tagCenterY = localTopY + tagInfo.visualH * 0.5;
        ctx.save();
        ctx.scale(vFitScale, vFitScale);
        drawActorTag(
          ctx,
          -tagInfo.visualW * 0.5,
          tagCenterY,
          actorLabel,
          lBasic,
          fontPx,
          scaleRatio,
          fm.midBaselineOffset,
          {
            offsetXOverride: lBasic.actorTagOffsetXVertical || 0,
            offsetYOverride: lBasic.actorTagOffsetYVertical || 0
          }
        );
        ctx.restore();
      }
      ctx.scale(vFitScale * aspectScaleX, vFitScale);
      if (lSub.slantDeg) {
        ctx.transform(1, 0, -Math.tan((lSub.slantDeg * Math.PI) / 180), 1, 0, 0);
      }
      const startTopY = localTopY + tagBlockH + stepY * 0.5;
      for (let i = 0; i < wordMetrics.length; i++) {
        const wm = wordMetrics[i];
        const pw = pacedWords[i];
        const st = pw ? pw.st : Number(wm.raw.startTime) || 0;
        const et = pw ? pw.et : Math.max(st + 0.05, Number(wm.raw.endTime) || st + 0.25);
        const dur = Math.max(0.05, et - st);
        let p = 0;
        if (demoWipePct !== undefined) {
          const span = 100 / wordMetrics.length;
          p = clamp((demoWipePct - i * span) / span, 0, 1);
        } else if (!isPreRoll) {
          p = isDiscrete ? (t >= st ? 1 : 0) : clamp((t - st) / dur, 0, 1);
        }
        ctx.save();
        ctx.translate(-wm.w * 0.5, startTopY + i * stepY);
        const drawWordBase = (c2) => {
          drawMultiStrokeText(
            c2, wm.text, 0, 0, lSub.fill, lSub.stroke1, lSub.stroke2, lSub.stroke3,
            lSub.shadow, fontPx, strokeUnitPx, strokeScaleFactor, scaleRatio,
            { is3DCinema, boxWidth: wm.w }
          );
        };
        if (!isPreRoll && lEff.enabled && p > 0) {
          const wordFeather = Math.min(featherMaxPx * 0.85, Math.max(6 * scaleRatio, wm.w * 0.35));
          const wordSweepX = isSoft && p < 0.999 ? -wordFeather * 0.35 + p * (wm.w + wordFeather * 0.7) : wm.w * p;
          const drawWordSung = applySungModifiers(
            (c2) => {
              drawMultiStrokeText(
                c2, wm.text, 0, 0, lEff.fill, lEff.stroke1, lEff.stroke2, lEff.stroke3,
                lSub.shadow, fontPx, strokeUnitPx, strokeScaleFactor, scaleRatio,
                { is3DCinema, overlayScope: lEff.overlayScope, skipShadow: !maskBaseOut, boxWidth: wm.w }
              );
            },
            lSub.fill,
            wm.text,
            wm.w
          );
          drawBaseAndSungPair(ctx, drawWordBase, drawWordSung, wordSweepX, wm.w, p >= 0.999, isRtl);
        } else {
          drawWordBase(ctx);
        }
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    for (let i = 0; i < wordMetrics.length; i++) {
      const wm = wordMetrics[i];
      const pw = pacedWords[i];
      const st = pw ? pw.st : Number(wm.raw.startTime) || 0;
      const et = pw ? pw.et : Math.max(st + 0.05, Number(wm.raw.endTime) || st + 0.25);
      const dur = Math.max(0.05, et - st);
      let p = 0;
      let env = 0;
      let tp = 0;

      if (demoWipePct !== undefined) {
        const span = 100 / wordMetrics.length;
        p = clamp((demoWipePct - i * span) / span, 0, 1);
        env = p > 0 && p < 1 ? Math.sin(p * Math.PI) : 0;
        tp = env > 0 ? 0.65 * env : 0;
      } else if (!isPreRoll) {
        p = isDiscrete ? (t >= st ? 1 : 0) : clamp((t - st) / dur, 0, 1);
        const tailSec = runStyle === "apple-sing" || runStyle === "float-glide" ? 0.22 : 0.18;
        if (t >= st && t <= et) {
          env = Math.sin(p * Math.PI);
        } else if (t > et && t <= et + tailSec) {
          env = smoothstep(1 - (t - et) / tailSec) * 0.22;
        }
        if (lEff.transformEnabled && t >= st) {
          const delaySec = Math.max(0.06, (lEff.transformDelayMs || 500) / 1000);
          const elapsed = t - st;
          const peakTime = Math.min(dur * 0.45, 0.22);
          if (elapsed <= peakTime) {
            tp = evaluateMotionCurve(elapsed / Math.max(0.04, peakTime), lEff.transformCurve);
          } else if (t <= et + delaySec) {
            const decaySpan = Math.max(0.06, et + delaySec - (st + peakTime));
            tp = 1 - evaluateMotionCurve((t - (st + peakTime)) / decaySpan, lEff.transformCurve);
          }
        }
      }

      let wy = 0;
      let wScale = 1;
      let wRot = 0;
      if (hasCurve) {
        const uRaw = wordMetrics.length > 1 ? (i / (wordMetrics.length - 1)) * 2 - 1 : 0;
        const u = isRtl ? -uRaw : uRaw;
        const curveNorm = pathCurvature / 100;
        wy += (u * u - 0.35) * curveNorm * fontPx * 1.15;
        wRot += curveNorm * u * 18;
      }
      if (hasWordMotion && env > 0.001) {
        const eased = Math.pow(env, 0.78);
        if (runStyle === "bounce") {
          wy += -5.5 * eased * scaleRatio;
          wScale = 1 + 0.065 * eased;
        } else if (runStyle === "wave") {
          wy += -6 * env * scaleRatio;
          wScale = 1 + 0.025 * env;
        } else if (runStyle === "float-glide") {
          wy += -3.5 * eased * scaleRatio;
          wScale = 1 + 0.03 * eased;
        } else if (runStyle === "apple-sing") {
          wy += -3.2 * eased * scaleRatio;
          wScale = 1 + 0.04 * eased;
        }
      }
      if (lEff.transformEnabled && tp > 0.005) {
        wScale *= 1 + (((lEff.transformZoomPct || 120) - 100) / 100) * tp;
        wRot += (lEff.transformRotationDeg || 0) * tp;
      }

      ctx.save();
      ctx.translate(wm.x + wm.w * 0.5, wy);
      if (wRot !== 0) ctx.rotate((wRot * Math.PI) / 180);
      if (wScale !== 1) ctx.scale(wScale, wScale);
      ctx.translate(-wm.w * 0.5, 0);

      const drawWordBase = (c2) => {
        drawMultiStrokeText(
          c2, wm.text, 0, 0, lSub.fill, lSub.stroke1, lSub.stroke2, lSub.stroke3,
          lSub.shadow, fontPx, strokeUnitPx, strokeScaleFactor, scaleRatio,
          { is3DCinema, boxWidth: wm.w }
        );
      };
      // Sung silky-feathered overlay on word (complementary base masking matches App DOM 1:1)
      if (!isPreRoll && lEff.enabled && p > 0) {
        const wordFeather = Math.min(featherMaxPx * 0.85, Math.max(6 * scaleRatio, wm.w * 0.35));
        const wordSweepX = isSoft && p < 0.999 ? -wordFeather * 0.35 + p * (wm.w + wordFeather * 0.7) : wm.w * p;
        const drawWordSung = applySungModifiers(
          (c2) => {
            drawMultiStrokeText(
              c2, wm.text, 0, 0, lEff.fill, lEff.stroke1, lEff.stroke2, lEff.stroke3,
              lSub.shadow, fontPx, strokeUnitPx, strokeScaleFactor, scaleRatio,
              { is3DCinema, overlayScope: lEff.overlayScope, skipShadow: !maskBaseOut, boxWidth: wm.w }
            );
          },
          lSub.fill,
          wm.text,
          wm.w
        );
        drawBaseAndSungPair(ctx, drawWordBase, drawWordSung, wordSweepX, wm.w, p >= 0.999, isRtl);
        if (runStyle === "apple-sing" && env > 0.05) {
          ctx.save();
          ctx.globalAlpha *= clamp(env * 0.48, 0, 0.48);
          ctx.shadowColor = normalizeHexColor(lEff.fill.color, "#FFFFFF");
          ctx.shadowBlur = 18 * scaleRatio * env;
          ctx.fillStyle = createFillStyle(ctx, lEff.fill, fontPx, wm.w);
          ctx.beginPath();
          ctx.rect(-strokePad, -fontPx * 1.1, Math.min(wm.w + strokePad, wm.w * p + strokePad), fontPx * 2.2);
          ctx.clip();
          ctx.fillText(wm.text, 0, 0);
          ctx.restore();
        }
      } else {
        drawWordBase(ctx);
      }
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  // Standard whole-line multi-stroke helpers (rendered at exact `0.26em` wordMetrics positions matching App DOM 1:1)
  const rawDrawLineBase = (target) => {
    drawMultiStrokeText(
      target,
      fullLineText,
      0,
      0,
      lSub.fill,
      lSub.stroke1,
      lSub.stroke2,
      lSub.stroke3,
      lSub.shadow,
      fontPx,
      strokeUnitPx,
      strokeScaleFactor,
      scaleRatio,
      { is3DCinema, boxWidth: textTotalW, wordSegments: wordMetrics }
    );
  };

  const rawDrawLineSung = applySungModifiers(
    (target) => {
      drawMultiStrokeText(
        target,
        fullLineText,
        0,
        0,
        lEff.fill,
        lEff.stroke1,
        lEff.stroke2,
        lEff.stroke3,
        lSub.shadow,
        fontPx,
        strokeUnitPx,
        strokeScaleFactor,
        scaleRatio,
        { is3DCinema, overlayScope: lEff.overlayScope, skipShadow: !maskBaseOut, boxWidth: textTotalW, wordSegments: wordMetrics }
      );
    },
    lSub.fill,
    wordMetrics,
    textTotalW
  );

  // Pre-rendered per-line static bitmap cache: bakes multi-stroke + blur + drop-shadow ONCE per line
  // instead of re-rasterizing 21+ stroked paths & Gaussian blurs on all ~180 frames of a line!
  let cachedEntry = null;
  if (!opts.disableLineCache && (typeof OffscreenCanvas !== "undefined" || (typeof document !== "undefined" && typeof document.createElement === "function"))) {
    const subStrokeSum =
      (lSub.stroke1?.enabled ? lSub.stroke1.width || 0 : 0) +
      (lSub.stroke2?.enabled ? lSub.stroke2.width || 0 : 0) +
      (lSub.stroke3?.enabled ? lSub.stroke3.width || 0 : 0);
    const effStrokeSum =
      (lEff.stroke1?.enabled ? lEff.stroke1.width || 0 : 0) +
      (lEff.stroke2?.enabled ? lEff.stroke2.width || 0 : 0) +
      (lEff.stroke3?.enabled ? lEff.stroke3.width || 0 : 0);
    const maxStrokePx = Math.max(subStrokeSum, effStrokeSum) * strokeUnitPx * strokeScaleFactor;
    const maxSoftenPx =
      Math.max(
        lSub.stroke1?.soften || 0,
        lSub.stroke2?.soften || 0,
        lSub.stroke3?.soften || 0,
        lEff.stroke1?.soften || 0,
        lEff.stroke2?.soften || 0,
        lEff.stroke3?.soften || 0
      ) *
      scaleRatio *
      3.2;
    const sh = lSub.shadow;
    const maxShadowPx = sh?.enabled
      ? ((sh.distance ?? 4) + (sh.soften ?? 0) + (sh.spread > 0 ? sh.spread / 8 : 0)) * scaleRatio * 2.2
      : 0;
    const italicPadX = lineRes.isItalic ? fontPx * 0.48 : fontPx * 0.22;
    const padX = Math.ceil(Math.max(strokePad * 2.2, fontPx * 0.55) + maxStrokePx * 0.65 + maxSoftenPx + maxShadowPx + italicPadX);
    const padY = Math.ceil(Math.max(strokePad * 2.0, fontPx * 1.15) + maxStrokePx * 0.65 + maxSoftenPx + maxShadowPx);
    const bw = Math.ceil(textTotalW + padX * 2);
    const bh = Math.ceil(padY * 2);
    const lineCacheKey = [
      fullLineText,
      fontCss,
      Math.round(fontPx * 100),
      Math.round(strokeUnitPx * 1000),
      strokeScaleFactor,
      Math.round(scaleRatio * 1000),
      Math.round((lSub.tracking || 0) * 100),
      is3DCinema ? 1 : 0,
      lEff.overlayScope || "",
      maskBaseOut ? 1 : 0,
      serializeFillSpec(lSub.fill),
      serializeStrokeSpec(lSub.stroke1),
      serializeStrokeSpec(lSub.stroke2),
      serializeStrokeSpec(lSub.stroke3),
      serializeShadowSpec(lSub.shadow),
      serializeFillSpec(lEff.fill),
      serializeStrokeSpec(lEff.stroke1),
      serializeStrokeSpec(lEff.stroke2),
      serializeStrokeSpec(lEff.stroke3)
    ].join("#");
    cachedEntry = getOrCreateLineLayerCache(lineCacheKey, bw, bh, padX, padY);
  }

  const trackingPx = (lSub.tracking || 0) * scaleRatio;
  const ensureBaseBitmap = () => {
    if (!cachedEntry) return null;
    if (!cachedEntry.baseCanvas) {
      cachedEntry.baseCanvas = bakeLineLayerToCanvas(
        cachedEntry.bw,
        cachedEntry.bh,
        cachedEntry.padX,
        cachedEntry.padY,
        fontCss,
        trackingPx,
        rawDrawLineBase
      );
    }
    return cachedEntry.baseCanvas;
  };
  const ensureSungBitmap = () => {
    if (!cachedEntry) return null;
    if (!cachedEntry.sungCanvas) {
      cachedEntry.sungCanvas = bakeLineLayerToCanvas(
        cachedEntry.bw,
        cachedEntry.bh,
        cachedEntry.padX,
        cachedEntry.padY,
        fontCss,
        trackingPx,
        rawDrawLineSung
      );
    }
    return cachedEntry.sungCanvas;
  };

  const drawLineBase = (target) => {
    const bmp = ensureBaseBitmap();
    if (bmp) {
      target.drawImage(bmp, -cachedEntry.padX, -cachedEntry.padY);
    } else {
      rawDrawLineBase(target);
    }
  };

  const drawLineSung = (target) => {
    const bmp = ensureSungBitmap();
    if (bmp) {
      target.drawImage(bmp, -cachedEntry.padX, -cachedEntry.padY);
    } else {
      rawDrawLineSung(target);
    }
  };

  // Ultra-fast cached feathered sweep: blits opaque left/right bitmap spans directly with ZERO scratch
  // overhead and applies the 5-stop `destination-in` gradient ONLY across the narrow (~23px) feather strip!
  const drawCachedBaseAndSungSoft = (localSweepX, isLineComplete) => {
    if (!cachedEntry) return false;
    const baseBmp = ensureBaseBitmap();
    const sungBmp = ensureSungBitmap();
    if (!baseBmp || !sungBmp) return false;

    const { padX, padY, bw, bh } = cachedEntry;
    const minX = -padX;
    const maxX = bw - padX;
    const fullLeft = -strokePad * 1.8;

    if (localSweepX <= fullLeft && !isLineComplete) {
      ctx.drawImage(baseBmp, minX, -padY);
      return true;
    }
    if (isLineComplete) {
      if (!maskBaseOut) ctx.drawImage(baseBmp, minX, -padY);
      ctx.drawImage(sungBmp, minX, -padY);
      return true;
    }

    const featherSpan = Math.min(featherMaxPx, Math.max(6 * scaleRatio, textTotalW * 0.42));
    const half = Math.max(3 * scaleRatio, featherSpan * 0.5);
    const gradLeft = localSweepX - half;
    const gradRight = localSweepX + half;

    if (gradLeft >= textTotalW + strokePad * 0.85) {
      if (!maskBaseOut) ctx.drawImage(baseBmp, minX, -padY);
      ctx.drawImage(sungBmp, minX, -padY);
      return true;
    }

    const scratch = getFeatherScratchCanvas(Math.ceil(featherSpan) + 16, bh);
    if (!scratch || !scratch.ctx) return false;
    const sctx = scratch.ctx;

    // 1. Base (unsung) layer: skip alpha=0 left, mask narrow [b0..b1] strip, direct blit opaque right
    if (maskBaseOut) {
      const b0 = Math.max(minX, localSweepX - half * 1.0);
      const b1 = Math.max(b0 + 1, localSweepX - half * 0.30);
      const stripStart = clamp(Math.floor(b0), minX, maxX);
      const stripEnd = clamp(Math.ceil(b1), stripStart, maxX);
      const stripW = stripEnd - stripStart;
      if (stripW > 0) {
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.globalAlpha = 1;
        sctx.globalCompositeOperation = "source-over";
        if ("filter" in sctx) sctx.filter = "none";
        sctx.clearRect(0, 0, stripW, bh);
        sctx.drawImage(baseBmp, stripStart + padX, 0, stripW, bh, 0, 0, stripW, bh);
        sctx.globalCompositeOperation = "destination-in";
        const g = sctx.createLinearGradient(b0 - stripStart, 0, b1 - stripStart, 0);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(1, "rgba(0,0,0,1)");
        sctx.fillStyle = g;
        sctx.fillRect(0, 0, stripW, bh);
        ctx.drawImage(scratch.canvas, 0, 0, stripW, bh, stripStart, -padY, stripW, bh);
      }
      const rightW = maxX - stripEnd;
      if (rightW > 0) {
        ctx.drawImage(baseBmp, stripEnd + padX, 0, rightW, bh, stripEnd, -padY, rightW, bh);
      }
    } else {
      ctx.drawImage(baseBmp, minX, -padY);
    }

    // 2. Sung overlay layer: direct blit opaque left, mask narrow [gradLeft..gradRight] strip, skip alpha=0 right
    const sStart = clamp(Math.floor(gradLeft), minX, maxX);
    const sEnd = clamp(Math.ceil(gradRight), sStart, maxX);
    const leftW = sStart - minX;
    if (leftW > 0) {
      ctx.drawImage(sungBmp, 0, 0, leftW, bh, minX, -padY, leftW, bh);
    }
    const sStripW = sEnd - sStart;
    if (sStripW > 0) {
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.globalAlpha = 1;
      sctx.globalCompositeOperation = "source-over";
      if ("filter" in sctx) sctx.filter = "none";
      sctx.clearRect(0, 0, sStripW, bh);
      sctx.drawImage(sungBmp, sStart + padX, 0, sStripW, bh, 0, 0, sStripW, bh);
      sctx.globalCompositeOperation = "destination-in";
      const g0 = Math.max(0, gradLeft - sStart);
      const g1 = Math.max(g0 + 1, gradRight - sStart);
      const g = sctx.createLinearGradient(g0, 0, g1, 0);
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(0.25, "rgba(0,0,0,0.88)");
      g.addColorStop(0.5, "rgba(0,0,0,0.5)");
      g.addColorStop(0.75, "rgba(0,0,0,0.12)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      sctx.fillStyle = g;
      sctx.fillRect(0, 0, sStripW, bh);
      ctx.drawImage(scratch.canvas, 0, 0, sStripW, bh, sStart, -padY, sStripW, bh);
    }
    return true;
  };

  // Helper to render clipped sung overlay slice `[x0, x1]` with alpha
  const drawSungSlice = (x0, x1, sliceAlpha) => {
    if (!(x1 > x0) || sliceAlpha <= 0.004) return;
    ctx.save();
    ctx.globalAlpha *= sliceAlpha;
    ctx.beginPath();
    ctx.rect(x0, -fontPx * 1.25, x1 - x0, fontPx * 2.5);
    ctx.clip();
    drawLineSung(ctx);
    ctx.restore();
  };

  if (isPreRoll || !lEff.enabled) {
    drawLineBase(ctx);
  } else if (isWordFade) {
    drawLineBase(ctx);
    // Per-word smooth fade-in over clamped word duration
    for (let i = 0; i < wordMetrics.length; i++) {
      const wm = wordMetrics[i];
      const dur = clamp((wm.raw.endTime || 0) - (wm.raw.startTime || 0), 0.12, 0.5);
      const a = smoothstep(
        demoWipePct !== undefined
          ? clamp((demoWipePct / 100) * wordMetrics.length - i, 0, 1)
          : clamp((t - (wm.raw.startTime || 0)) / dur, 0, 1)
      );
      if (a > 0.005) {
        drawSungSlice(wm.x - strokePad * 0.5, wm.x + wm.w + strokePad * 0.5, a);
      }
    }
  } else {
    let sweepX = evalSweepX(t);
    // 22ms low-lag exponential sweep velocity damper (clamped within 10ms of beat):
    // - Live preview: uses stateful `opts.smoothState`
    // - Export / NLE: uses exact deterministic 7-tap causal exponential kernel (100% parallel-worker safe!)
    if (!isDiscrete && demoWipePct === undefined && sweepX > 0) {
      if (opts.smoothState && !opts.isExport) {
        const sm = opts.smoothState;
        const smKey = `${rowSlot}:${line.lineIndex ?? 0}`;
        const prev = sm.map.get(smKey);
        if (prev && sweepX > prev.x && sm.nowSec > prev.t && sm.nowSec - prev.t < 0.25) {
          const alpha = 1 - Math.exp(-(sm.nowSec - prev.t) / 0.022);
          const damped = prev.x + (sweepX - prev.x) * alpha;
          sweepX = Math.max(damped, Math.min(sweepX, evalSweepX(t - 0.01)));
        }
        sm.map.set(smKey, { x: sweepX, t: sm.nowSec });
      } else {
        const dtTap = 0.008;
        const damped =
          sweepX * 0.305 +
          evalSweepX(Math.max(0, t - dtTap)) * 0.212 +
          evalSweepX(Math.max(0, t - dtTap * 2)) * 0.148 +
          evalSweepX(Math.max(0, t - dtTap * 3)) * 0.103 +
          evalSweepX(Math.max(0, t - dtTap * 4)) * 0.072 +
          evalSweepX(Math.max(0, t - dtTap * 5)) * 0.050 +
          evalSweepX(Math.max(0, t - dtTap * 6)) * 0.110;
        const lagFloor = evalSweepX(Math.max(0, t - 0.01));
        sweepX = Math.max(damped, Math.min(sweepX, lagFloor));
      }
    }
    if (sweepX <= 0) {
      drawLineBase(ctx);
    } else if (isSoft) {
      const isLineComplete = sweepX >= textTotalW + strokePad + featherMaxPx * 0.5;
      if (!drawCachedBaseAndSungSoft(sweepX, isLineComplete)) {
        drawBaseAndSungPair(ctx, drawLineBase, drawLineSung, sweepX, textTotalW, isLineComplete);
      }
    } else {
      // Crisp wipe with optional export shutter motion blur (sweepSpeed > 1.5px)
      const shutterDur = opts.isExport && !isDiscrete && demoWipePct === undefined
        ? 1 / Math.max(1, Number(opts.fps) || 60)
        : 0;
      const samples = sampleShutterPositions(evalSweepX, t, shutterDur, sweepX);
      if (samples.length <= 1) {
        const isLineComplete = sweepX >= textTotalW + strokePad;
        drawBaseAndSungPair(ctx, drawLineBase, drawLineSung, sweepX, textTotalW, isLineComplete);
      } else {
        if (maskBaseOut) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(samples[0], -fontPx * 1.25, textTotalW + strokePad * 2 - samples[0], fontPx * 2.5);
          ctx.clip();
          drawLineBase(ctx);
          ctx.restore();
        } else {
          drawLineBase(ctx);
        }
        drawShutterSlices(samples, drawSungSlice, -strokePad * 1.5);
      }
    }

    // Luminous leading-edge bloom glow for glow / neon-trail / laser-beam / royal-sparkle
    if (isLuminous && sweepX > 2 && sweepX < textTotalW + strokePad * 0.5) {
      const glowW = Math.max(22 * scaleRatio, fontPx * 0.85);
      ctx.save();
      ctx.globalAlpha *= runStyle === "laser-beam" || runStyle === "neon-trail" ? 0.58 : 0.42;
      ctx.beginPath();
      ctx.rect(
        Math.max(-strokePad, sweepX - glowW),
        -fontPx * 1.15,
        glowW * 1.28,
        fontPx * 2.3
      );
      ctx.clip();
      ctx.shadowColor = normalizeHexColor(lEff.fill.color, "#06B6D4");
      ctx.shadowBlur = (runStyle === "laser-beam" ? 32 : 24) * scaleRatio;
      ctx.fillStyle = createFillStyle(ctx, lEff.fill, fontPx, textTotalW);
      for (let wi = 0; wi < wordMetrics.length; wi++) {
        ctx.fillText(wordMetrics[wi].text, wordMetrics[wi].x, 0);
      }
      ctx.restore();
    }
  }

  ctx.restore();
}

let _featherScratch = null;
function getFeatherScratchCanvas(minW, minH) {
  const w = Math.max(32, Math.ceil(minW));
  const h = Math.max(32, Math.ceil(minH));
  const curCtor = typeof OffscreenCanvas !== "undefined" ? OffscreenCanvas : null;
  if (_featherScratch && _featherScratch.canvas && _featherScratch.offscreenCtor === curCtor) {
    if (_featherScratch.canvas.width < w || _featherScratch.canvas.height < h) {
      _featherScratch.canvas.width = Math.max(_featherScratch.canvas.width, w);
      _featherScratch.canvas.height = Math.max(_featherScratch.canvas.height, h);
    }
    return _featherScratch;
  }
  const off = createOffscreen2D(w, h);
  if (!off) return null;
  _featherScratch = off;
  return _featherScratch;
}

function resolvedOrFallbackFont(preferred, fallback) {
  return preferred && preferred !== "auto" ? preferred : fallback || "Segoe UI";
}

// ---------------------------------------------------------------------------
// Video Lyrics Kinetic Mode Renderer (`fade`, `rise`, `pop`, `wave`, `typewriter`, `zoom`, `scroll`)
// ---------------------------------------------------------------------------
function wrapWordsToLines(ctx, words, maxWidth) {
  const rows = [];
  let cur = [];
  for (const w of words) {
    const candidate = cur.map((x) => x.text).concat(w.text).join(" ");
    if (cur.length > 0 && ctx.measureText(candidate).width > maxWidth) {
      rows.push(cur);
      cur = [w];
    } else {
      cur.push(w);
    }
  }
  if (cur.length > 0) rows.push(cur);
  return rows;
}

function drawKineticLyricsMode(ctx, timedLines, style, resolved, t, width, height, scaleRatio, opts, fmt) {
  if (!timedLines.length) return;
  const kineticMode = String(
    style.lyricsKineticMode || (style.wipeStyle === "center-zoom" ? "zoom" : "fade")
  ).toLowerCase();

  const inDur = Math.max(0.15, (resolved.effects.transitionInDurationMs || 350) / 1000);
  const outDur = Math.max(0.15, (resolved.effects.transitionOutDurationMs || 400) / 1000);
  const decor = resolved.decoration;
  const signalsActive = decor.signalsEnabled && style.countdownType !== "none";
  const leadTime = Math.max(1, Number(style.countdownLeadTime) || 3.5);
  const schedule = opts.slotSchedule || scheduleCanvasSlots(timedLines, style);
  const isVertical = Boolean(opts.isVertical ?? (height > width));

  // Locate active line (or nearest pre-roll / countdown lead-in line)
  let activeIdx = -1;
  for (let i = 0; i < timedLines.length; i++) {
    const ln = timedLines[i];
    const hasSig = signalsActive && Boolean(schedule.effectiveSignals[i]);
    const prevEnd = i > 0 ? Math.max(0, Number(timedLines[i - 1]?.endTime) || 0) : 0;
    const preWindow = hasSig ? Math.max(0.35, Math.min(leadTime, ln.startTime - prevEnd)) : (kineticMode === "typewriter" ? 0.1 : 0.35);
    const start = Math.max(0, ln.startTime - preWindow);
    const end = ln.endTime + outDur;
    if (t >= start && t <= end) {
      activeIdx = i;
      break;
    }
  }
  if (activeIdx < 0) return;

  const drawSingleKineticLine = (line, lineIdx, cy, alphaMult, scaleMult, isPrimary) => {
    const actorLabel = line.actorName || line.role || "Nam";
    const lineRes = resolveStyleForActor(style, actorLabel);
    const lBasic = lineRes.basic;
    const lSub = lineRes.subtitle;
    const lEff = lineRes.effects;
    const userScale = Math.max(0.4, (lineRes.fontSize || 24) / 24);
    const fontPx = Math.max(16, height * 0.056 * userScale);
    const strokeUnitPx = Math.max(0.7, (fontPx * 0.045) / 3.5);
    const lineGap = fontPx * 1.24;
    const maxW = width * 0.84;
    const isRtl = Boolean(lBasic.rightToLeft);

    const rawWords = getLineWords(line);
    const formattedWords = rawWords.map((w) => ({
      text: fmt(w.text, lineRes.font),
      startTime: Number(w.startTime) || line.startTime,
      endTime: Math.max((Number(w.startTime) || line.startTime) + 0.08, Number(w.endTime) || line.endTime)
    }));

    const hasSig = isPrimary && signalsActive && Boolean(schedule.effectiveSignals[lineIdx]);
    const prevEnd = lineIdx > 0 ? Math.max(0, Number(timedLines[lineIdx - 1]?.endTime) || 0) : 0;
    const cueStart = hasSig ? Math.max(0, line.startTime - leadTime, prevEnd) : line.startTime - 0.3;
    const enterBase = hasSig ? cueStart : line.startTime - 0.3;
    const enterP = smoothstep(clamp((t - enterBase) / inDur, 0, 1));
    const exitP = smoothstep(clamp((line.endTime + outDur - t) / outDur, 0, 1));
    const baseAlpha = Math.min(enterP, exitP) * alphaMult;
    if (baseAlpha <= 0.005) return;

    ctx.save();
    const fontCss = `${lineRes.isItalic ? "italic " : ""}${lineRes.isBold ? "800 " : "600 "}${Math.round(fontPx)}px "${lineRes.font}", "Segoe UI", Arial, sans-serif`;
    ctx.font = fontCss;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";

    const wrapped = wrapWordsToLines(ctx, formattedWords, maxW);
    const totalH = wrapped.length * lineGap;
    const actorTagRule = lBasic.actorTagVisibilityRule || "on-change";
    const allowTag = shouldShowActorTagAtIndex(timedLines, lineIdx, actorTagRule, schedule.effectiveSignals);
    const showTag = Boolean(isPrimary && lBasic.showActorLabel && allowTag);
    const tagInfo = showTag ? measureActorTagVisualSize(ctx, actorLabel, lBasic, fontPx, scaleRatio) : { visualW: 0, visualH: 0, gap: 0, advanceW: 0 };

    let dx = 0;
    let dy = 0;
    let sc = scaleMult;
    if (kineticMode === "rise") {
      dy += (1 - enterP) * 34 * scaleRatio - (1 - exitP) * 20 * scaleRatio;
    } else if (kineticMode === "zoom") {
      sc *= 0.84 + 0.16 * enterP + (1 - exitP) * 0.1;
    }

    ctx.globalAlpha *= baseAlpha;
    ctx.translate(width * 0.5 + dx, cy + dy);
    if (sc !== 1) ctx.scale(sc, sc);

    const totalChars = formattedWords.reduce((acc, w) => acc + w.text.length + 1, 0);
    const lineSpan = Math.max(0.25, line.endTime - line.startTime);
    const lineReveal = clamp((t - line.startTime) / lineSpan, 0, 1);
    let charCounter = 0;
    let waveIdx = 0;
    let firstRowStartX = 0;
    let firstRowW = 0;
    let firstRowRy = -totalH * 0.5 + 0.5 * lineGap;

    for (let r = 0; r < wrapped.length; r++) {
      const rowWords = wrapped[r];
      const rowText = rowWords.map((w) => w.text).join(" ");
      const rowW = ctx.measureText(rowText).width;
      const startX = -rowW * 0.5;
      const ry = -totalH * 0.5 + (r + 0.5) * lineGap;
      if (r === 0) {
        firstRowStartX = startX;
        firstRowW = rowW;
        firstRowRy = ry;
      }
      if (r === 0 && showTag) {
        const fm = getCachedFontMetrics(ctx, fontCss, fontPx);
        const tagX = isRtl ? startX + rowW + tagInfo.gap : startX - tagInfo.advanceW;
        drawActorTag(ctx, tagX, ry, actorLabel, lBasic, fontPx, scaleRatio, fm.midBaselineOffset, isRtl ? { offsetXOverride: -(lBasic.actorTagOffsetX || 0) } : null);
      }

      if (kineticMode === "typewriter") {
        const revealed = Math.max(0, Math.round(lineReveal * totalChars) - charCounter);
        charCounter += rowText.length + 1;
        const shown = lineReveal >= 1 ? rowText : rowText.slice(0, Math.min(rowText.length, revealed));
        if (shown) {
          drawMultiStrokeText(
            ctx, shown, startX, ry, lEff.fill, lEff.stroke1, lEff.stroke2, lEff.stroke3,
            lSub.shadow, fontPx, strokeUnitPx, 1, scaleRatio, { boxWidth: rowW }
          );
        }
        if (revealed > 0 && revealed <= rowText.length && lineReveal < 1 && Math.floor(t * 3) % 2 === 0) {
          const curW = ctx.measureText(shown).width;
          ctx.fillStyle = lEff.fill.color2 || lEff.fill.color;
          ctx.fillRect(startX + curW + 4 * scaleRatio, ry - fontPx * 0.42, 4 * scaleRatio, fontPx * 0.84);
        }
      } else if (kineticMode === "pop") {
        let wx = startX;
        const spW = ctx.measureText(" ").width;
        for (const w of rowWords) {
          const ww = ctx.measureText(w.text).width;
          const wp = smoothstep(clamp((t - w.startTime) / 0.28, 0, 1));
          if (wp > 0.005) {
            const popScale = 1 + 0.35 * Math.sin(wp * Math.PI) * (1 - wp * 0.4);
            const activeFill = isPrimary && t >= w.startTime && t <= w.endTime ? lEff.fill : lSub.fill;
            ctx.save();
            ctx.globalAlpha *= Math.min(1, wp * 2.4);
            ctx.translate(wx + ww * 0.5, ry);
            ctx.scale(popScale, popScale);
            drawMultiStrokeText(
              ctx, w.text, -ww * 0.5, 0, activeFill, lSub.stroke1, lSub.stroke2, lSub.stroke3,
              lSub.shadow, fontPx, strokeUnitPx, 1, scaleRatio, { boxWidth: ww }
            );
            ctx.restore();
          }
          wx += ww + spW;
        }
      } else if (kineticMode === "wave") {
        let cx = startX;
        for (const ch of [...rowText]) {
          const cw = ctx.measureText(ch).width;
          const cp = smoothstep(clamp((t - line.startTime - waveIdx * 0.025) / 0.3, 0, 1));
          waveIdx++;
          if (cp > 0.005 && ch !== " ") {
            ctx.save();
            ctx.globalAlpha *= cp;
            const wy = ry + (1 - cp) * 26 * scaleRatio + Math.sin(t * 4.5 + waveIdx * 0.55) * 3 * scaleRatio;
            drawMultiStrokeText(
              ctx, ch, cx, wy, lEff.fill, lEff.stroke1, lEff.stroke2, lEff.stroke3,
              lSub.shadow, fontPx, strokeUnitPx, 1, scaleRatio, { boxWidth: cw }
            );
            ctx.restore();
          }
          cx += cw;
        }
      } else {
        // fade / rise / zoom / scroll with karaoke fill sweep
        drawMultiStrokeText(
          ctx, rowText, startX, ry, lSub.fill, lSub.stroke1, lSub.stroke2, lSub.stroke3,
          lSub.shadow, fontPx, strokeUnitPx, 1, scaleRatio, { boxWidth: rowW }
        );
        if (isPrimary && lEff.enabled) {
          let wx = 0;
          let fillW = 0;
          const spW = ctx.measureText(" ").width;
          for (const w of rowWords) {
            const ww = ctx.measureText(w.text).width;
            const wp = clamp((t - w.startTime) / Math.max(0.05, w.endTime - w.startTime), 0, 1);
            if (wp > 0) fillW = wx + ww * wp;
            wx += ww + spW;
          }
          if (fillW > 0.5) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(startX - 12 * scaleRatio, ry - fontPx, fillW + 12 * scaleRatio, fontPx * 2);
            ctx.clip();
            drawMultiStrokeText(
              ctx, rowText, startX, ry, lEff.fill, lEff.stroke1, lEff.stroke2, lEff.stroke3,
              lSub.shadow, fontPx, strokeUnitPx, 1, scaleRatio, { skipShadow: true, boxWidth: rowW }
            );
            ctx.restore();
          }
        }
      }
    }
    if (hasSig && line.startTime - cueStart >= 0.65 && t >= cueStart && t < line.startTime) {
      const progress = clamp((t - cueStart) / Math.max(0.5, line.startTime - cueStart), 0, 1);
      const signalScale = clamp((style.countdownSize || 32) / 32, 0.45, 2.6);
      const signalIconPx = Math.max(12, height * (isVertical ? 0.028 : 0.042) * signalScale);
      const sigAnchorX = isRtl ? (showTag ? firstRowStartX + firstRowW + tagInfo.advanceW : firstRowStartX + firstRowW) : (showTag ? firstRowStartX - tagInfo.advanceW : firstRowStartX);
      const sigY = firstRowRy - fontPx * 0.72 - (signalIconPx * 1.14) * 0.5 - 6 * scaleRatio;
      drawCountdownSignal(
        ctx,
        sigAnchorX,
        sigY,
        isRtl ? "right" : "left",
        progress,
        lEff.fill.color,
        style,
        decor,
        scaleRatio,
        isVertical,
        height,
        strokeUnitPx,
        opts.signalCustomImage || null,
        {
          offsetXOverride: isRtl ? -(decor.signalOffsetX || 0) : (decor.signalOffsetX || 0),
          offsetYOverride: decor.signalOffsetY || 0
        }
      );
    }
    ctx.restore();
  };

  if (kineticMode === "scroll") {
    const gapY = height * 0.14;
    if (activeIdx > 0) drawSingleKineticLine(timedLines[activeIdx - 1], activeIdx - 1, height * 0.5 - gapY, 0.38, 0.84, false);
    drawSingleKineticLine(timedLines[activeIdx], activeIdx, height * 0.5, 1.0, 1.0, true);
    if (activeIdx + 1 < timedLines.length) {
      drawSingleKineticLine(timedLines[activeIdx + 1], activeIdx + 1, height * 0.5 + gapY, 0.42, 0.84, false);
    }
  } else {
    drawSingleKineticLine(timedLines[activeIdx], activeIdx, height * 0.52, 1.0, 1.0, true);
  }
}

// ---------------------------------------------------------------------------
// Main Unified Entry Point
// ---------------------------------------------------------------------------
export function drawKaraokeFrame(ctx, state = {}, t = 0, width = 1920, height = 1080, opts = {}) {
  if (!ctx) return;
  const W = Math.max(2, Math.round(width));
  const H = Math.max(2, Math.round(height));

  const lines = Array.isArray(state.lines)
    ? state.lines
    : Array.isArray(state.lyricsLines)
      ? state.lyricsLines
      : [];
  const style = state.style || state.subtitleStyle || {};
  const syncOffsetMs = Number(opts.syncOffsetMs ?? state.syncOffsetMs ?? 0) || 0;
  const effT = Math.max(0, (Number(t) || 0) - syncOffsetMs / 1000);
  const durationSec = Number(opts.durationSec ?? state.duration ?? 0) || 0;
  const isVertical = Boolean(opts.isVertical ?? (H > W));
  const scaleRatio = H / 540;
  const fmt = typeof opts.formatText === "function" ? opts.formatText : formatTextForFont;

  const baseResolved = resolveStyleForActor(style);
  const basic = baseResolved.basic;
  const decor = baseResolved.decoration;
  const timedLines = lines.filter((l) => l && l.hasTiming !== false);

  const isKinetic =
    style.wipeStyle === "center-zoom" ||
    Boolean(style.lyricsKineticMode) ||
    style.mode === "lyrics";
  const isOneRow = basic.layoutMode === "one-row" || isKinetic;
  const isTwoRows = !isVertical && !isOneRow && basic.layoutMode === "two-rows";

  const baseRelFont = isVertical ? 0.034 : 0.05;
  const userScale = Math.max(0.4, (style.fontSize || 24) / 24);
  const layoutScale = clamp((Number(basic.layoutScalePct) || 100) / 100, 0.3, 2.5);
  const fontPx = Math.max(14, H * baseRelFont * userScale * layoutScale * (isOneRow ? 1.15 : 1));
  const strokeUnitPx = Math.max(0.7, (fontPx * 0.045) / 3.5);
  const mergedGapDelta = ((basic.mergedRowsSpacing ?? 12) - 12) * scaleRatio;
  const bottomMarginPx = Math.max(
    8,
    H * (isVertical ? 0.08 : 0.045) * ((basic.viewportOffsetY ?? style.verticalMargin ?? 45) / 45)
  );

  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  if ("filter" in ctx) ctx.filter = "none";

  // 1. Background / Chroma Key / Alpha clear
  const bgOpts =
    opts.videoScalePct !== undefined && opts.videoOffsetXPct !== undefined && opts.videoOffsetYPct !== undefined
      ? opts
      : {
          ...opts,
          videoScalePct: opts.videoScalePct ?? style?.karamax?.basic?.videoScalePct ?? 100,
          videoOffsetXPct: opts.videoOffsetXPct ?? style?.karamax?.basic?.videoOffsetXPct ?? 0,
          videoOffsetYPct: opts.videoOffsetYPct ?? style?.karamax?.basic?.videoOffsetYPct ?? 0
        };
  drawBackgroundLayer(ctx, W, H, bgOpts);

  // 2. Audio spectrum bars
  const activeWave = opts.waveform || (state.instrumentalWaveform?.length ? state.instrumentalWaveform : state.masterWaveform);
  drawSpectrumBars(ctx, W, H, scaleRatio, decor, opts.specData || state.specData || null, effT, durationSec, activeWave);

  // 3. Progress bar & timecode
  drawProgressBar(ctx, W, H, scaleRatio, decor, effT, durationSec);
  drawTimecode(ctx, W, H, scaleRatio, decor, effT);

  // 4. Watermark text / logo
  drawWatermark(ctx, W, H, scaleRatio, style, baseResolved, opts, fmt);

  // 5. Intro title card (Broadcast Templates + Motion Graphics)
  if (!opts.skipIntroCard) {
    drawIntroCard(ctx, W, H, fontPx, strokeUnitPx, scaleRatio, style, baseResolved, timedLines, effT, fmt, opts);
  }

  // 6. Schedule & render lyrics + countdown signals
  if (isKinetic) {
    drawKineticLyricsMode(ctx, timedLines, style, baseResolved, effT, W, H, scaleRatio, opts, fmt);
    ctx.restore();
    return { empty: false, dirtyMinY: 0, dirtyMaxY: H };
  }

  const schedule = opts.slotSchedule || scheduleCanvasSlots(timedLines, style);
  const topSlot = findActiveSlot(schedule.topItems, effT);
  const bottomSlot = isOneRow ? null : findActiveSlot(schedule.bottomItems, effT);
  const hasVisibleSub = Boolean(topSlot || bottomSlot);

  const minRowHeight = fontPx * Math.max(1.1, (basic.lineSpacing || 1.4) * 0.92);
  const rowGap = Math.max(0, Math.round(((basic.lineSpacing || 1.4) - 1.15) * fontPx * 0.35 + mergedGapDelta));

  // Lock BOTH Row 1 and Row 2 to ONE rock-solid constant row box computed solely from base text metrics
  // (independent of actor tag toggle/size so Row 1, Row 2 & Countdown NEVER shift vertically!).
  const baseFontCss = `${baseResolved.isItalic ? "italic " : ""}${baseResolved.isBold ? "800 " : "500 "}${Math.round(fontPx)}px "${baseResolved.font}", "Segoe UI", Arial, sans-serif`;
  const baseMetrics = getCachedFontMetrics(ctx, baseFontCss, fontPx);
  const cssLineH = fontPx * 1.5;
  const halfLead = (cssLineH - (baseMetrics.fontAsc + baseMetrics.fontDesc)) * 0.5;
  const textAbove = baseMetrics.fontAsc + halfLead;
  const textBelow = baseMetrics.fontDesc + halfLead;
  const stableRowAbove = textAbove;
  const stableContentH = stableRowAbove + textBelow;
  const stableRowH = Math.max(minRowHeight, stableContentH);
  const stableBaselineFromTop = (stableRowH - stableContentH) * 0.5 + stableRowAbove;
  const stableRowBox = {
    rowH: stableRowH,
    textMiddleFromTop: stableBaselineFromTop - baseMetrics.midBaselineOffset
  };

  const row1Box = stableRowBox;
  const row2Box = isOneRow ? { rowH: 0, textMiddleFromTop: 0 } : stableRowBox;
  const blockH = isOneRow ? row1Box.rowH : row1Box.rowH + rowGap + row2Box.rowH;

  let blockTopY;
  const vpAlign = basic.viewportAlign || "bottom";
  if (vpAlign.startsWith("top")) {
    blockTopY = bottomMarginPx;
  } else if (vpAlign === "left" || vpAlign === "center" || vpAlign === "right") {
    blockTopY = (H - blockH) * 0.5;
  } else {
    blockTopY = H - bottomMarginPx - blockH;
  }

  const vpOffX = (basic.viewportOffsetX || 0) * scaleRatio;
  const vpScale = (basic.viewportScalePct || 100) / 100;
  const vpRot = ((basic.viewportRotationDeg || 0) * Math.PI) / 180;
  const rot3dXDeg = clamp(Number(basic.viewportRotation3dX) || 0, -75, 75);
  const rot3dYDeg = clamp(Number(basic.viewportRotation3dY) || 0, -75, 75);
  const hasRot3d = Math.abs(rot3dXDeg) > 0.05 || Math.abs(rot3dYDeg) > 0.05;
  const vpOriginXRatio = vpAlign.endsWith("left") || vpAlign === "left" ? 0.06 : vpAlign.endsWith("right") || vpAlign === "right" ? 0.94 : 0.5;
  const vpOriginY = vpAlign.startsWith("top") ? blockTopY : vpAlign === "left" || vpAlign === "center" || vpAlign === "right" ? blockTopY + blockH * 0.5 : blockTopY + blockH;

  ctx.save();
  if (vpOffX !== 0 || vpScale !== 1 || vpRot !== 0 || hasRot3d) {
    const cx = W * vpOriginXRatio;
    const cy = vpOriginY;
    ctx.translate(cx + vpOffX, cy);
    if (vpScale !== 1) ctx.scale(vpScale, vpScale);
    if (vpRot !== 0) ctx.rotate(vpRot);
    if (hasRot3d) {
      const rx = (rot3dXDeg * Math.PI) / 180;
      const ry = (rot3dYDeg * Math.PI) / 180;
      ctx.transform(
        Math.max(0.22, Math.cos(ry)),
        Math.sin(ry) * 0.18,
        -Math.sin(rx) * 0.18,
        Math.max(0.22, Math.cos(rx)),
        0,
        0
      );
    }
    ctx.translate(-cx, -cy);
  }

  let dirtyMinY = H;
  let dirtyMaxY = 0;
  const expandDirtyY = (y0, y1) => {
    if (y0 < dirtyMinY) dirtyMinY = y0;
    if (y1 > dirtyMaxY) dirtyMaxY = y1;
  };

  // Color bar behind subtitles
  if (decor.colorBarEnabled && hasVisibleSub) {
    const barW = W * 0.92;
    const barX = W * 0.04;
    const barH = Math.max(32, (decor.colorBarHeightPx || 145) * scaleRatio);
    const barY = blockTopY + blockH - barH - (decor.colorBarOffsetY || 0) * scaleRatio + 6 * scaleRatio;
    ctx.save();
    ctx.globalAlpha *= clamp((decor.colorBarOpacityPct ?? 58) / 100, 0.05, 1);
    drawRoundedRectPath(ctx, barX, barY, barW, barH, Math.max(0, (decor.colorBarRadiusPx || 14) * scaleRatio));
    ctx.fillStyle = normalizeHexColor(decor.colorBarColor, "#090D16");
    ctx.fill();
    if (decor.colorBarStrokeWidth > 0) {
      ctx.lineWidth = decor.colorBarStrokeWidth * scaleRatio;
      ctx.strokeStyle = normalizeHexColor(decor.colorBarStrokeColor, "#38BDF8");
      ctx.stroke();
    }
    ctx.restore();
    expandDirtyY(barY - 24 * scaleRatio, barY + barH + 24 * scaleRatio);
  }

  // Pre-compute layout parameters & vertical column centers BEFORE Countdown so Countdown & Rows share 1:1 geometry!
  const signalsActive = decor.signalsEnabled && style.countdownType !== "none";
  const signalScale = clamp((style.countdownSize || 32) / 32, 0.45, 2.6);
  const signalIconPx = Math.max(12, H * (isVertical ? 0.028 : 0.042) * signalScale);
  const sigHalfH = (signalIconPx * 1.14) * 0.5;
  const row1Y = Math.round(blockTopY + row1Box.textMiddleFromTop);
  const row2Y = Math.round(blockTopY + row1Box.rowH + rowGap + row2Box.textMiddleFromTop);
  const row2TopBaseY = blockTopY + row1Box.rowH + rowGap;

  const topActorBasic = topSlot?.line ? resolveStyleForActor(style, topSlot.line.actorName || topSlot.line.role).basic : basic;
  const bottomActorBasic = bottomSlot?.line ? resolveStyleForActor(style, bottomSlot.line.actorName || bottomSlot.line.role).basic : basic;
  const isVerticalTextLayout = Boolean(basic.verticalText || topActorBasic?.verticalText || bottomActorBasic?.verticalText);
  const verticalSignalReserveH = isVerticalTextLayout && signalsActive ? signalIconPx * 1.45 + 18 * scaleRatio : 0;

  const baseSharedParams = {
    width: W,
    height: H,
    scaleRatio,
    baseRelFont,
    isOneRow,
    isTwoRows,
    style,
    timedLines,
    effectiveSignals: schedule.effectiveSignals,
    t: effT,
    opts,
    fmt,
    verticalSignalReserveH
  };

  let vColSpread = Math.max(fontPx * 1.45, Math.min(W * 0.28, fontPx * 1.85 + Math.abs(mergedGapDelta)));
  if (isVerticalTextLayout && !isOneRow) {
    const gTopTmp = topSlot ? computeRowAnchorGeometry(ctx, topSlot, "row1", row1Y, baseSharedParams) : null;
    const gBotTmp = bottomSlot ? computeRowAnchorGeometry(ctx, bottomSlot, "row2", row2Y, baseSharedParams) : null;
    const maxColWordW = Math.max(
      gTopTmp ? Math.max(gTopTmp.maxWordW * gTopTmp.vFitScale * gTopTmp.aspectScaleX, gTopTmp.showTag ? gTopTmp.tagInfo.visualW * gTopTmp.vFitScale : 0) : 0,
      gBotTmp ? Math.max(gBotTmp.maxWordW * gBotTmp.vFitScale * gBotTmp.aspectScaleX, gBotTmp.showTag ? gBotTmp.tagInfo.visualW * gBotTmp.vFitScale : 0) : 0
    );
    if (maxColWordW > 0) {
      vColSpread = Math.max(vColSpread, Math.min(W * 0.3, maxColWordW * 0.62 + 22 * scaleRatio));
    }
  }
  const vColCenterY = Math.round(H * 0.5);
  const vRow1ColX = isOneRow ? W * 0.5 : basic.rightToLeft ? W * 0.5 + vColSpread : W * 0.5 - vColSpread;
  const vRow2ColX = basic.rightToLeft ? W * 0.5 - vColSpread : W * 0.5 + vColSpread;

  const row1Params = isVerticalTextLayout ? { ...baseSharedParams, verticalColCenterX: vRow1ColX, verticalColCenterY: vColCenterY } : baseSharedParams;
  const row2Params = isVerticalTextLayout ? { ...baseSharedParams, verticalColCenterX: vRow2ColX, verticalColCenterY: vColCenterY } : baseSharedParams;

  // Countdown signal banner synchronized directly to the exact target row geometry
  // (works identically across two-rows, one-row, center, scroll, left/right align, RTL, curved path, row offsets, and verticalText!)
  let signalDrawn = false;
  if (signalsActive && timedLines.length > 0) {
    const leadTime = Math.max(1, Number(style.countdownLeadTime) || 3.5);
    for (let i = 0; i < timedLines.length; i++) {
      if (!schedule.effectiveSignals[i]) continue;
      const ln = timedLines[i];
      if (topSlot?.line !== ln && bottomSlot?.line !== ln) continue;
      const prevEnd = i > 0 ? Math.max(0, Number(timedLines[i - 1]?.endTime) || 0) : 0;
      const schedStart = schedule.displayStartByIdx?.get(i) ?? 0;
      const cueStart = Math.max(0, ln.startTime - leadTime, prevEnd, schedStart);
      if (ln.startTime - cueStart < 0.65) continue;
      if (effT >= cueStart && effT < ln.startTime) {
        const progress = clamp((effT - cueStart) / Math.max(0.5, ln.startTime - cueStart), 0, 1);
        const targetIsRow1 = topSlot?.line === ln;
        const targetSlot = targetIsRow1 ? topSlot : bottomSlot;
        const targetRowSlot = targetIsRow1 ? "row1" : "row2";
        const targetRowY = targetIsRow1 ? row1Y : row2Y;
        const targetParams = targetIsRow1 ? row1Params : row2Params;
        const geom = computeRowAnchorGeometry(ctx, targetSlot, targetRowSlot, targetRowY, targetParams);
        const lineRes = geom ? geom.lineRes : resolveStyleForActor(style, ln.actorName || ln.role);

        let sigX = isTwoRows ? W * 0.06 : W * 0.5;
        let sigY = blockTopY - rowGap - 4 * scaleRatio - sigHalfH;
        let sigAlign = isTwoRows ? "left" : "center";
        let sigOpts = null;

        if (geom) {
          if (geom.isVerticalText) {
            const sigGapV = Math.max(8 * scaleRatio, geom.fontPx * 0.18 * geom.vFitScale);
            sigX = geom.colCenterX;
            sigY = Math.max(sigHalfH + 8 * scaleRatio, geom.colTopY - sigGapV - sigHalfH);
            sigAlign = "center";
            sigOpts = {
              offsetXOverride: decor.signalOffsetXVertical || 0,
              offsetYOverride: decor.signalOffsetYVertical || 0
            };
          } else {
            sigAlign = geom.isRtl ? "right" : "left";
            sigX = geom.isRtl ? geom.rowRightX : geom.rowLeftX;
            const effOffX = geom.isRtl ? -(decor.signalOffsetX || 0) : (decor.signalOffsetX || 0);
            sigOpts = {
              offsetXOverride: effOffX,
              offsetYOverride: decor.signalOffsetY || 0
            };
            let baseTopY = (targetIsRow1 ? blockTopY : row2TopBaseY) + geom.rowOffY;
            const approxSigW = measureCountdownSignalApproxWidth(style, decor, scaleRatio, isVertical, H);
            const sigVisualLeft = (sigAlign === "right" ? sigX - approxSigW : sigX) + effOffX * scaleRatio;
            const sigVisualRight = sigVisualLeft + approxSigW;
            if (!targetIsRow1 && topSlot) {
              const gRow1 = computeRowAnchorGeometry(ctx, topSlot, "row1", row1Y, row1Params);
              if (gRow1 && !gRow1.isVerticalText) {
                const overlapsRow1X = sigVisualRight > gRow1.rowLeftX - 8 * scaleRatio && sigVisualLeft < gRow1.rowRightX + 8 * scaleRatio;
                if (overlapsRow1X) {
                  baseTopY = Math.min(baseTopY, blockTopY + gRow1.rowOffY);
                }
              }
            }
            let curveDy = 0;
            if (geom.hasCurve && geom.scaledTextW > 1) {
              const curveNorm = geom.pathCurvature / 100;
              let minCurveOffset = Infinity;
              for (let sIdx = 0; sIdx <= 4; sIdx++) {
                const sampleX = sigVisualLeft + (approxSigW * sIdx) / 4;
                const frac = clamp((sampleX - geom.textLeftX) / geom.scaledTextW, 0, 1);
                const uSample = frac * 2 - 1;
                const dySample = (uSample * uSample - 0.35) * curveNorm * geom.fontPx * 1.15 * geom.fitScale;
                if (dySample < minCurveOffset) minCurveOffset = dySample;
              }
              if (Number.isFinite(minCurveOffset)) curveDy = minCurveOffset;
            }
            let rotDy = 0;
            if (Math.abs(geom.rotationDeg) > 0.1) {
              const rad = (geom.rotationDeg * Math.PI) / 180;
              const relAnchorX = (sigVisualLeft + sigVisualRight) * 0.5 - geom.rowCenterX;
              rotDy = Math.sin(rad) * relAnchorX;
            }
            sigY = baseTopY + curveDy + rotDy - rowGap - 4 * scaleRatio - sigHalfH;
          }
        }

        drawCountdownSignal(
          ctx,
          sigX,
          sigY,
          sigAlign,
          progress,
          lineRes.effects.fill.color,
          style,
          decor,
          scaleRatio,
          isVertical,
          H,
          strokeUnitPx,
          opts.signalCustomImage || null,
          sigOpts
        );
        signalDrawn = true;
        expandDirtyY(sigY - signalIconPx * 1.3 - 36 * scaleRatio, sigY + signalIconPx * 1.3 + 36 * scaleRatio);
        break;
      }
    }
  }

  // Draw Row 1 & Row 2 (honoring effects.showingScope: all-rows | current-rows | actor-rows)
  const showingScope = baseResolved.effects?.showingScope || "all-rows";
  let showTop = Boolean(topSlot);
  let showBot = Boolean(!isOneRow && bottomSlot);
  if (showingScope === "current-rows" && showTop && showBot) {
    const topAct = !topSlot.isPreRoll && effT >= (topSlot.singStart ?? topSlot.line?.startTime ?? 0) - 0.02;
    const botAct = !bottomSlot.isPreRoll && effT >= (bottomSlot.singStart ?? bottomSlot.line?.startTime ?? 0) - 0.02;
    if (topAct && !botAct) showBot = false;
    else if (botAct && !topAct) showTop = false;
    else if (!topAct && !botAct) {
      const topS = Number(topSlot.singStart ?? topSlot.line?.startTime ?? Infinity);
      const botS = Number(bottomSlot.singStart ?? bottomSlot.line?.startTime ?? Infinity);
      if (topS <= botS) showBot = false;
      else showTop = false;
    }
  } else if (showingScope === "actor-rows" && showTop && showBot) {
    const topAct = !topSlot.isPreRoll && effT >= (topSlot.singStart ?? topSlot.line?.startTime ?? 0) - 0.02;
    const botAct = !bottomSlot.isPreRoll && effT >= (bottomSlot.singStart ?? bottomSlot.line?.startTime ?? 0) - 0.02;
    const refSlot = topAct ? topSlot : botAct ? bottomSlot : (Number(topSlot.singStart ?? 0) <= Number(bottomSlot.singStart ?? 0) ? topSlot : bottomSlot);
    const refActor = String(refSlot.line?.actorName || refSlot.line?.role || "").trim().toLowerCase();
    const topActor = String(topSlot.line?.actorName || topSlot.line?.role || "").trim().toLowerCase();
    const botActor = String(bottomSlot.line?.actorName || bottomSlot.line?.role || "").trim().toLowerCase();
    if (topActor !== refActor) showTop = false;
    if (botActor !== refActor) showBot = false;
  }

  if (showTop) {
    drawKaraokeRow(ctx, topSlot, "row1", row1Y, row1Params);
  }
  if (showBot) {
    drawKaraokeRow(ctx, bottomSlot, "row2", row2Y, row2Params);
  }

  if (hasVisibleSub) {
    const rOffMin = Math.min(0, basic.row1OffsetY || 0, basic.row2OffsetY || 0, basic.actorTagOffsetY || 0) * scaleRatio;
    const rOffMax = Math.max(0, basic.row1OffsetY || 0, basic.row2OffsetY || 0, basic.actorTagOffsetY || 0) * scaleRatio;
    const transPad = baseResolved.effects?.transitionEnabled
      ? ((baseResolved.effects.transitionInAmount || 24) + 20) * scaleRatio
      : 0;
    const subPad = Math.ceil(fontPx * 0.9 + 40 * scaleRatio + transPad);
    expandDirtyY(blockTopY + rOffMin - subPad, blockTopY + blockH + rOffMax + subPad);
  }

  ctx.restore();
  ctx.restore();

  // Compute conservative dirty vertical band for NLE frame server (avoids full-frame 1080p getImageData)
  const introActive = isIntroCardActiveAt(style, timedLines, effT, durationSec);
  const fullFrameOverlayActive = Boolean(
    !opts.noBg ||
      decor.spectrumEnabled ||
      decor.progressBarEnabled ||
      decor.timecodeEnabled ||
      style.showWatermark ||
      style.watermarkText ||
      opts.watermarkImage ||
      introActive ||
      vpScale !== 1 ||
      vpRot !== 0 ||
      hasRot3d ||
      Boolean(basic.verticalText) ||
      Math.abs(Number(basic.pathCurvature) || 0) >= 0.5
  );
  if (fullFrameOverlayActive) {
    return { empty: false, dirtyMinY: 0, dirtyMaxY: H };
  }
  if (!hasVisibleSub && !signalDrawn) {
    return { empty: true, dirtyMinY: 0, dirtyMaxY: 0 };
  }
  const finalMinY = clamp(Math.floor(dirtyMinY), 0, H);
  const finalMaxY = clamp(Math.ceil(dirtyMaxY), finalMinY, H);
  return {
    empty: finalMaxY <= finalMinY,
    dirtyMinY: finalMinY,
    dirtyMaxY: finalMaxY
  };
}
