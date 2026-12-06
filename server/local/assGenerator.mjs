import { resolveActorTagIcon, shouldShowActorTagAtIndex } from "../../shared/actorTagIcons.mjs";
import { computeEffectiveBeatSignals } from "../../shared/beatSignalRules.mjs";
import { KARAMAX_SIGNAL_MAP, isKaramaxSignalIcon, normalizeKaramaxSignalId } from "../../shared/karamaxSignals.mjs";
import { resolveEffectiveKaramaxStyle } from "../../shared/karamaxStyleResolver.mjs";
import { scheduleKaraokeSlots } from "../../shared/karaokeSlotScheduler.mjs";
import { formatTextForFont, isVniFont } from "../../shared/vniEncoder.mjs";
import { hasCjkText, normalizeLyricsTimestamps, tokenizeLyricWords } from "./subtitles.mjs";
import fs7 from "fs";
import { createRequire as createRequireAss } from "module";
import path20 from "path";
import { fileURLToPath } from "url";

function hexToAssColor(hex, defaultAss = "&H00FFFFFF") {
  if (!hex || typeof hex !== "string") return defaultAss;
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return defaultAss;
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H00${b}${g}${r}`;
}
function opacityPctToAssAlphaByte(opacityPct) {
  const clamped = Math.max(0, Math.min(100, opacityPct));
  return Math.round((100 - clamped) / 100 * 255).toString(16).padStart(2, "0").toUpperCase();
}
function formatAssTime(sec) {
  const totalCs = Math.round(Math.max(0, sec) * 100);
  const h = Math.floor(totalCs / 36e4);
  const m = Math.floor(totalCs % 36e4 / 6e3);
  const s = Math.floor(totalCs % 6e3 / 100);
  const cs = totalCs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}
var LATIN_ONLY_FONTS = /* @__PURE__ */ new Set([
  "be vietnam pro",
  "montserrat",
  "nunito",
  "lexend",
  "roboto",
  "inter",
  "tahoma",
  "verdana"
]);
var isZhJaChar = (str) => /^[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]+$/.test(str);
function rowAlignToAss(rowAlign, viewportAlign) {
  const isTop = viewportAlign.startsWith("top");
  const isMid = viewportAlign === "left" || viewportAlign === "center" || viewportAlign === "right";
  const base = isTop ? 7 : isMid ? 4 : 1;
  if (rowAlign === "center") return base + 1;
  if (rowAlign === "right") return base + 2;
  return base;
}
function estimateAssRenderedTextWidthPx(rawText, fontSize, isBold, isItalic, strokeWidth, fontName = "") {
  const clean = (rawText || "").trim();
  if (!clean || fontSize <= 0) return 0;
  let units = 0;
  for (const ch of clean) {
    if (ch === " ") {
      units += 0.28;
    } else if (isZhJaChar(ch)) {
      units += 1;
    } else if (/[iljI1.,;:'"!|]/.test(ch)) {
      units += 0.29;
    } else if (/[frt]/.test(ch)) {
      units += 0.36;
    } else if (/[mwMW]/.test(ch)) {
      units += 0.85;
    } else if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) {
      units += 0.69;
    } else {
      units += 0.57;
    }
  }
  const fLow = fontName.toLowerCase();
  const fontMult = /(montserrat|verdana|tahoma|lexend|be vietnam|nunito|vni-meli)/.test(fLow) ? 1.06 : /(times|georgia|cambria|garamond|condensed|narrow|oswald)/.test(fLow) ? 0.94 : 1;
  const emPx = fontSize * 0.87;
  const styleMult = (isBold ? 1.04 : 0.98) * (isItalic ? 1.01 : 1);
  return units * emPx * styleMult * fontMult + strokeWidth * 1.15;
}
function estimateAssLineWidthPx(rawText, fontSize, isBold, isItalic, strokeWidth) {
  const clean = (rawText || "").trim();
  if (!clean || fontSize <= 0) return 0;
  let units = 0;
  for (const ch of clean) {
    if (ch === " ") {
      units += 0.3;
    } else if (isZhJaChar(ch)) {
      units += 1.02;
    } else if (/[iljtfrI1.,;:'"!|]/.test(ch)) {
      units += 0.34;
    } else if (/[mwMWĐÔƠƯÂĂÊ]/.test(ch)) {
      units += 0.78;
    } else if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) {
      units += 0.66;
    } else {
      units += 0.55;
    }
  }
  const styleMult = (isBold ? 1.09 : 1) * (isItalic ? 1.05 : 1);
  return units * fontSize * styleMult + strokeWidth * 2.5 + fontSize * 0.45;
}
function computeAssLineFitScalePct(rawText, fontSize, isBold, isItalic, strokeWidth, maxSafeWidthPx) {
  const clean = (rawText || "").trim();
  if (!clean || fontSize <= 0 || maxSafeWidthPx <= 0) return 100;
  const estWidth = estimateAssLineWidthPx(clean, fontSize, isBold, isItalic, strokeWidth);
  if (estWidth <= maxSafeWidthPx) return 100;
  return Math.max(55, Math.min(99, Math.floor(maxSafeWidthPx / estWidth * 100)));
}
var _assMeasureCtx = null;
var _assMeasureInitTried = false;
function getAssSkiaMeasureCtx() {
  if (_assMeasureInitTried) return _assMeasureCtx;
  _assMeasureInitTried = true;
  try {
    const serverDir = path20.dirname(fileURLToPath(import.meta.url));
    const appRoot = path20.resolve(serverDir, "..", "..");
    const frameServerPkg = path20.join(appRoot, "nle_bridge", "frame_server", "package.json");
    if (!fs7.existsSync(frameServerPkg)) return null;
    const reqCanvas = createRequireAss(frameServerPkg);
    const { createCanvas, GlobalFonts } = reqCanvas("@napi-rs/canvas");
    const fontDirs = [
      path20.join(appRoot, "out", "public", "fonts"),
      path20.join(appRoot, "public", "fonts"),
      path20.join(process.env.APPDATA || "", "KaraStudioAI_Data", "fonts"),
      path20.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts")
    ];
    for (const dir of fontDirs) {
      if (!dir || !fs7.existsSync(dir)) continue;
      try {
        for (const f of fs7.readdirSync(dir)) {
          if (/\.(ttf|otf|ttc)$/i.test(f)) {
            try {
              GlobalFonts.registerFromPath(path20.join(dir, f));
            } catch {
            }
          }
        }
      } catch {
      }
    }
    const c = createCanvas(32, 32);
    _assMeasureCtx = c.getContext("2d");
  } catch {
    _assMeasureCtx = null;
  }
  return _assMeasureCtx;
}
function measureAssClipWordPositions({
  actorPrefix,
  builtSylls,
  fontName,
  assFontSize,
  isBold,
  isItalic,
  fitScaleX,
  trackingPx,
  strokeWidth
}) {
  const sx = Math.max(0.25, (Number(fitScaleX) || 100) / 100);
  const sp = Number(trackingPx) || 0;
  const mctx = getAssSkiaMeasureCtx();
  if (mctx) {
    const probePx = 200;
    const weight = isBold ? "700" : "400";
    const slant = isItalic ? "italic " : "";
    mctx.font = `${slant}${weight} ${probePx}px "${fontName}", "Segoe UI", Arial, sans-serif`;
    mctx.textBaseline = "alphabetic";
    const mH = mctx.measureText("ÁgH");
    const asc = mH.fontBoundingBoxAscent;
    const desc = mH.fontBoundingBoxDescent;
    const emRatio = Number.isFinite(asc) && Number.isFinite(desc) && asc + desc > 0 ? probePx / (asc + desc) * 1.03 : 0.88;
    const emPx = Math.max(10, assFontSize * emRatio);
    mctx.font = `${slant}${weight} ${emPx.toFixed(2)}px "${fontName}", "Segoe UI", Arial, sans-serif`;
    const measureStr = (str) => {
      if (!str) return 0;
      return mctx.measureText(str).width * sx + Math.max(0, str.length - 1) * sp * sx;
    };
    const prefixW = measureStr(actorPrefix || "");
    const spaceW = measureStr(" ");
    let prefix = actorPrefix || "";
    const segs = [];
    for (let i = 0; i < builtSylls.length; i++) {
      const sy = builtSylls[i];
      const beforeWord = prefix + sy.sep;
      const afterWord = beforeWord + sy.encodedTxt;
      const x0 = measureStr(beforeWord);
      const x1 = measureStr(afterWord);
      segs.push({ x0, x1 });
      prefix = afterWord;
    }
    const totalW = measureStr(prefix);
    return { prefixW, spaceW, totalW, segs };
  }
  // Fallback estimation when @napi-rs/canvas is unavailable
  const estStr = (str) =>
    str
      ? estimateAssRenderedTextWidthPx(str, assFontSize, Boolean(isBold), Boolean(isItalic), strokeWidth, fontName) * sx +
        Math.max(0, str.length - 1) * sp * sx
      : 0;
  const prefixW = estStr(actorPrefix || "");
  const spaceW = estStr(" ");
  let cursor = prefixW;
  const segs = [];
  for (let i = 0; i < builtSylls.length; i++) {
    const sy = builtSylls[i];
    if (sy.sep) cursor += spaceW;
    const ww = estStr(sy.encodedTxt);
    segs.push({ x0: cursor, x1: cursor + ww });
    cursor += ww;
  }
  return { prefixW, spaceW, totalW: cursor, segs };
}
function generateAssContent(lines, styleConfig = {}) {
  const isVertical = Boolean(styleConfig.isVertical);
  const playResX = isVertical ? 1080 : 1920;
  const playResY = isVertical ? 1920 : 1080;
  const baseResolved = resolveEffectiveKaramaxStyle(styleConfig);
  const basic = baseResolved.basic;
  const baseSub = baseResolved.subtitle;
  const baseEff = baseResolved.effects;
  const decor = baseResolved.decoration;
  let font = (styleConfig.font || baseResolved.font || "UVN Hong Ha").trim();
  let forceBold = styleConfig.isBold !== false;
  const corpus = `${styleConfig.songTitle || ""} ${(lines || []).map((l) => l.text || "").join(" ")}`;
  if (hasCjkText(corpus) && (LATIN_ONLY_FONTS.has(font.toLowerCase()) || isVniFont(font))) {
    const hasHangul = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(corpus);
    font = hasHangul ? "Malgun Gothic" : "Microsoft YaHei UI";
    forceBold = true;
  }
  const encodeForFont = (text, targetFont = font) => formatTextForFont(text, targetFont);
  const wipeStyle = styleConfig.wipeStyle || "smooth";
  const isCenterZoom = wipeStyle === "center-zoom" || basic.layoutMode === "one-row";
  const is3DCinema = wipeStyle === "3d-cinema";
  const isKaramaxClassic = wipeStyle === "karamax-classic";
  const baseRelFont = isVertical ? 0.034 : 0.05;
  const userScale = Math.max(0.4, (Number(styleConfig.fontSize) || 24) / 24);
  const vpScale = Math.max(0.4, (basic.viewportScalePct || 100) / 100);
  const cssFontSizePx = playResY * baseRelFont * userScale * vpScale * (isCenterZoom ? 1.15 : 1);
  const fontSize = Math.max(16, Math.round(cssFontSizePx * 1.18));
  const rawStroke = styleConfig.strokeWidth !== void 0 ? Number(styleConfig.strokeWidth) : baseSub.stroke1.width;
  const strokeScale = Math.max(0.2, (Number.isFinite(rawStroke) ? rawStroke : 3.5) / 3.5);
  // ASS \bord paints outward at 1.0x radius whereas CSS/Canvas paints 0.5x outward (0.5 * 1.85 on karamax-classic).
  const assStrokeMult = isKaramaxClassic ? 0.72 : 0.5;
  const strokeUnitAss = cssFontSizePx * 0.045 / 3.5 * assStrokeMult;
  const strokeWidth = baseSub.stroke1.enabled ? Math.max(0.5, Math.round(cssFontSizePx * 0.045 * strokeScale * assStrokeMult * 10) / 10) : 0;
  const shadow = baseSub.shadow.enabled ? is3DCinema ? Math.max(3, Math.round(cssFontSizePx * 0.065)) : isKaramaxClassic ? Math.max(2.5, Math.round(cssFontSizePx * 0.045 * 10) / 10) : Math.max(0, Math.round(baseSub.shadow.distance * 0.55 * 10) / 10) : 0;
  const isBold = forceBold ? -1 : 0;
  const isItalic = styleConfig.isItalic ? -1 : 0;
  const layout = isVertical || isCenterZoom ? "center" : styleConfig.layout || "ktv-alternate";
  const countdownType = decor.signalsEnabled ? normalizeKaramaxSignalId(styleConfig.countdownType || "karamax-orb") : "none";
  const countdownLeadTime = Math.max(1, Number(styleConfig.countdownLeadTime) || 3.5);
  const countdownScale = Math.max(0.45, Math.min(2.6, (Number(styleConfig.countdownSize) || 32) / 32));
  const unsungCol = hexToAssColor(baseSub.fill.color || styleConfig.normalColor, "&H00FFFFFF");
  const sungColMale = hexToAssColor(baseEff.fill.color || styleConfig.activeColor || "#06B6D4", "&H00D4B606");
  const sungColFemale = hexToAssColor(
    styleConfig.activeColorFemale || styleConfig.activeColor || "#EC4899",
    "&H009948EC"
  );
  const sungColDuet = hexToAssColor(
    styleConfig.activeColorDuet || styleConfig.activeColor || "#F59E0B",
    "&H000B9EF5"
  );
  const outlineHex = (baseSub.stroke1.color || styleConfig.strokeColor || "#000000").trim();
  const outlineCol = hexToAssColor(outlineHex, "&H00000000");
  const activeOutlineHex = (styleConfig.activeStrokeColor || baseEff.stroke1.color || "").trim();
  const hasSwappedStroke = Boolean(
    activeOutlineHex && activeOutlineHex.toLowerCase() !== outlineHex.toLowerCase()
  );
  const activeOutlineCol = hasSwappedStroke ? hexToAssColor(activeOutlineHex, "&H00FFFFFF") : outlineCol;
  const glowAssCol = hexToAssColor(
    styleConfig.shadowColor || baseSub.shadow.color || styleConfig.activeColor || "#06B6D4",
    sungColMale
  );
  const backShadowCol = is3DCinema ? "&H10000000" : isKaramaxClassic ? "&H20000000" : "&H50000000";
  const isAlternate = !isVertical && !isCenterZoom && layout === "ktv-alternate" && basic.layoutMode === "two-rows";
  const alignTop = isAlternate ? rowAlignToAss(basic.row1Align || "left", basic.viewportAlign) : rowAlignToAss(basic.layoutMode === "two-rows" ? basic.row1Align : "center", basic.viewportAlign);
  const alignBottom = isAlternate ? rowAlignToAss(basic.row2Align || "right", basic.viewportAlign) : rowAlignToAss(basic.layoutMode === "two-rows" ? basic.row2Align : "center", basic.viewportAlign);
  const marginL = Math.max(20, Math.round(playResX * 0.06 + (basic.viewportOffsetX || 0)));
  const marginR = Math.max(20, Math.round(playResX * 0.06 - (basic.viewportOffsetX || 0)));
  const baseRelVMargin = isVertical ? 0.08 : 0.045;
  const rawVMargin = basic.viewportOffsetY !== void 0 ? Number(basic.viewportOffsetY) : styleConfig.verticalMargin !== void 0 ? Number(styleConfig.verticalMargin) : 45;
  const vMarginScale = Math.max(0.2, (Number.isFinite(rawVMargin) ? rawVMargin : 45) / 45);
  const marginVBottom = Math.max(15, Math.round(playResY * baseRelVMargin * vMarginScale));
  const rowGapFactor = Math.max(0.95, Math.min(2.3, basic.lineSpacing || (isVertical ? 1.45 : 1.4)));
  const marginVTop = isCenterZoom ? marginVBottom : marginVBottom + Math.round(cssFontSizePx * rowGapFactor);
  const marginVCountdown = marginVTop + Math.round(cssFontSizePx * 1.24);
  const countdownFontSize = Math.max(16, Math.round(playResY * (isVertical ? 0.028 : 0.04) * countdownScale));
  const countdownStroke = Math.max(1.2, Math.round(Math.max(2, strokeWidth) * 0.78 * 10) / 10);
  const baseAspectPct = Math.round(baseSub.aspectPct || 100);
  const baseSpacingPx = Number((baseSub.tracking || 0).toFixed(1));
  const baseAngleDeg = Number((-(baseSub.rotationDeg || 0) - (basic.viewportRotationDeg || 0)).toFixed(1));
  const introFontSize = Math.max(24, Math.round(fontSize * 1.12));
  const introSubFontSize = Math.max(16, Math.round(fontSize * 0.62));
  const watermarkFontSize = Math.max(16, Math.round(playResY * (isVertical ? 0.02 : 0.026)));
  const wmPos = styleConfig.watermarkPosition || "top-right";
  const wmAlign = wmPos === "top-left" ? 7 : wmPos === "bottom-right" ? 3 : 9;
  const wmMarginV = Math.round(playResY * 0.038);
  const wmOpacityPct = Math.max(15, Math.min(100, Number(styleConfig.watermarkOpacity ?? 75)));
  const wmAlphaByte = opacityPctToAssAlphaByte(wmOpacityPct);
  const wmPrimaryCol = `&H${wmAlphaByte}FFFFFF`;
  const wmOutlineCol = `&H${wmAlphaByte}000000`;
  const phRes = baseResolved.phoneticResolved;
  const phFontSize = Math.max(12, Math.round(fontSize * ((baseSub.phonetic.scalePct || 50) / 100)));
  const phFillCol = hexToAssColor(phRes.fillColor, unsungCol);
  const phStrokeCol = hexToAssColor(phRes.stroke1.color, outlineCol);
  const phStrokeW = phRes.stroke1.enabled ? Math.max(0.8, Number((phRes.stroke1.width * 0.7).toFixed(1))) : 0;
  let ass = `[Script Info]
Title: KaraStudio AI Karaoke Master
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709
PlayResX: ${playResX}
PlayResY: ${playResY}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KaraokeTop,${font},${fontSize},${sungColMale},${unsungCol},${outlineCol},${backShadowCol},${isBold},${isItalic},0,0,${baseAspectPct},100,${baseSpacingPx},${baseAngleDeg},1,${strokeWidth},${shadow},${alignTop},${marginL},${marginR},${marginVTop},1
Style: KaraokeBottom,${font},${fontSize},${sungColMale},${unsungCol},${outlineCol},${backShadowCol},${isBold},${isItalic},0,0,${baseAspectPct},100,${baseSpacingPx},${baseAngleDeg},1,${strokeWidth},${shadow},${alignBottom},${marginL},${marginR},${marginVBottom},1
Style: KaraokeCountdown,${font},${countdownFontSize},${sungColMale},${unsungCol},${outlineCol},${backShadowCol},-1,0,0,0,100,100,0,0,1,${countdownStroke},2,${alignTop},${marginL},${marginR},${marginVCountdown},1
Style: KaraokeIntroTitle,${font},${introFontSize},${sungColMale},${unsungCol},${outlineCol},&H60000000,-1,0,0,0,100,100,0.5,0,1,${Math.max(2, strokeWidth)},3,5,${marginL},${marginR},${marginVBottom},1
Style: KaraokeWatermark,${font},${watermarkFontSize},${wmPrimaryCol},${wmPrimaryCol},${wmOutlineCol},&H60000000,-1,0,0,0,100,100,0.5,0,1,2.0,1,${wmAlign},${marginL},${marginR},${wmMarginV},1
Style: KaraokePhonetic,${phRes.fontFamily},${phFontSize},${sungColMale},${phFillCol},${phStrokeCol},${backShadowCol},${phRes.isBold ? -1 : 0},${phRes.isItalic ? -1 : 0},0,0,${Math.round(phRes.aspectPct || 100)},100,${phRes.tracking || 0},0,1,${phStrokeW},1,${alignTop},${marginL},${marginR},${marginVTop + Math.round(fontSize * 0.92)},1
Style: KaraokeDecor,${font},${Math.max(16, Math.round(decor.timecodeFontSize * (playResY / 540)))},${hexToAssColor(decor.timecodeColor, "&H00FFFFFF")},&H00FFFFFF,&H00000000,&H60000000,-1,0,0,0,100,100,0,0,1,2,1,7,32,32,28,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const sorted = normalizeLyricsTimestamps(lines || []);
  const totalVideoSec = Math.max(
    styleConfig.totalDurationSec || 0,
    sorted.length > 0 ? sorted[sorted.length - 1].endTime + 3 : 30
  );
  const getLineColor = (line) => {
    const actor = line?.actorName || line?.role;
    const lineRes = resolveEffectiveKaramaxStyle(styleConfig, actor);
    if (lineRes.effects.fill.color) return hexToAssColor(lineRes.effects.fill.color, sungColMale);
    if (line?.role === "N\u1EEF") return sungColFemale;
    if (line?.role === "Song ca") return sungColDuet;
    if (line?.role === "Nam") return sungColMale;
    if (styleConfig.activeRole === "N\u1EEF") return sungColFemale;
    if (styleConfig.activeRole === "Song ca") return sungColDuet;
    return sungColMale;
  };
  const rawGlow = styleConfig.shadowGlow !== void 0 ? Number(styleConfig.shadowGlow) : 55;
  const glowScale = Math.max(0, (Number.isFinite(rawGlow) ? rawGlow : 55) / 55);
  const glowBlur = Math.max(2, Math.round(cssFontSizePx * 0.14 * glowScale * 10) / 10);
  const events = [];
  const rawWatermark = String(styleConfig.watermarkText || "").trim();
  if (rawWatermark && wmPos !== "none") {
    const safeWm = encodeForFont(rawWatermark.replace(/[{}\\]/g, ""));
    events.push({
      layer: 4,
      start: 0,
      end: 35999,
      style: "KaraokeWatermark",
      text: `{\\fnSegoe UI Symbol\\1c${sungColMale}&}\u2726 {\\fn${font}\\1c&HFFFFFF&\\1a&H${wmAlphaByte}&}${safeWm}`
    });
  }
  if (decor.colorBarEnabled && sorted.length > 0) {
    const barCol = hexToAssColor(decor.colorBarColor, "&H00160D09");
    const barAlpha = opacityPctToAssAlphaByte(decor.colorBarOpacityPct ?? 58);
    const barH = Math.max(50, Math.round((decor.colorBarHeightPx || 145) * (playResY / 540)));
    const barX0 = Math.round(playResX * 0.04);
    const barX1 = Math.round(playResX * 0.96);
    const barY1 = Math.max(barH + 10, playResY - marginVBottom + 18 - Math.round((decor.colorBarOffsetY || 0) * (playResY / 540)));
    const barY0 = Math.max(0, barY1 - barH);
    const barBorder = decor.colorBarStrokeWidth > 0 ? Math.round(decor.colorBarStrokeWidth * 1.5) : 0;
    const barStrokeCol = hexToAssColor(decor.colorBarStrokeColor, "&H00F8BD38");
    const rectDraw = `m ${barX0} ${barY0} l ${barX1} ${barY0} ${barX1} ${barY1} ${barX0} ${barY1}`;
    const barStart = Math.max(0, sorted[0].startTime - Math.max(0.5, (basic.stepInMs || 3600) / 1e3));
    const barEnd = sorted[sorted.length - 1].endTime + 2.5;
    events.push({
      layer: 0,
      start: barStart,
      end: barEnd,
      style: "KaraokeDecor",
      text: `{\\an7\\pos(0,0)\\1c${barCol}&\\1a&H${barAlpha}&\\3c${barStrokeCol}&\\bord${barBorder}\\shad0\\p1}${rectDraw}{\\p0}`
    });
  }
  if (decor.progressBarEnabled && totalVideoSec > 1) {
    const pbH = Math.max(4, Math.round((decor.progressBarHeightPx || 5) * (playResY / 540)));
    const pbX0 = Math.round(playResX * 0.04);
    const pbX1 = Math.round(playResX * 0.96);
    const pbOff = Math.round((decor.progressBarOffsetY || 6) * (playResY / 540));
    const pbY0 = decor.progressBarPosition === "top" ? pbOff : Math.max(0, playResY - pbOff - pbH);
    const pbY1 = pbY0 + pbH;
    const trackCol = hexToAssColor(decor.progressBarTrackColor, "&H003B291E");
    const fillCol = hexToAssColor(decor.progressBarFillColor, sungColMale);
    const trackRect = `m ${pbX0} ${pbY0} l ${pbX1} ${pbY0} ${pbX1} ${pbY1} ${pbX0} ${pbY1}`;
    events.push({
      layer: 4,
      start: 0,
      end: totalVideoSec,
      style: "KaraokeDecor",
      text: `{\\an7\\pos(0,0)\\1c${trackCol}&\\1a&H30&\\bord0\\shad0\\p1}${trackRect}{\\p0}`
    });
    events.push({
      layer: 4,
      start: 0,
      end: totalVideoSec,
      style: "KaraokeDecor",
      text: `{\\an7\\pos(0,0)\\1c${fillCol}&\\1a&H00&\\bord0\\shad0\\clip(${pbX0},${pbY0},${pbX0},${pbY1})\\t(0,${Math.round(totalVideoSec * 1e3)},\\clip(${pbX0},${pbY0},${pbX1},${pbY1}))\\p1}${trackRect}{\\p0}`
    });
  }
  if (decor.timecodeEnabled && totalVideoSec > 0) {
    const tcAlign = decor.timecodePosition === "top-right" ? 9 : decor.timecodePosition === "bottom-left" ? 1 : decor.timecodePosition === "bottom-right" ? 3 : 7;
    const maxSecs = Math.min(7200, Math.ceil(totalVideoSec));
    for (let s = 0; s < maxSecs; s++) {
      const h = Math.floor(s / 3600);
      const m = Math.floor(s % 3600 / 60);
      const sec = s % 60;
      const label = decor.timecodeFormat === "hh:mm:ss" ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${String(h * 60 + m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
      events.push({
        layer: 4,
        start: s,
        end: s + 1,
        style: "KaraokeDecor",
        text: `{\\an${tcAlign}}${label}`
      });
    }
  }
  const introCfg = decor.introCard || {};
  const rawIntroTitle = String(styleConfig.introCardTitle || styleConfig.songTitle || "").trim();
  const rawIntroSub = [String(introCfg.subtitle || "").trim(), String(introCfg.author || "").trim()].filter(Boolean).join(" · ");
  const rawIntroChannel = String(introCfg.channelLine || "").trim();
  const rawIntroCues = Array.isArray(introCfg.cues) ? introCfg.cues : [];
  if (styleConfig.showIntroCard !== false && (rawIntroTitle || rawIntroSub || rawIntroChannel || (introCfg.timingMode === "multi" && rawIntroCues.some((c) => c?.title)))) {
    const durDefault = Math.max(0.5, Number(introCfg.durationSec) || 6.5);
    const introWins = [];
    const firstLineSt = sorted.length > 0 ? sorted[0].startTime : 8.5;
    const pushAutoIntro = () => {
      if (firstLineSt < 1.8) return;
      const st = Math.min(0.65, Math.max(0.25, firstLineSt * 0.08));
      const maxEnd = Math.max(st + 1.8, firstLineSt - 0.55);
      const et = Math.min(st + Math.max(3.6, durDefault), maxEnd);
      if (et - st >= 1.2) introWins.push({ start: st, end: et, title: rawIntroTitle, sub: rawIntroSub });
    };
    if (introCfg.timingMode === "custom") {
      const st = Number.isFinite(Number(introCfg.startSec)) ? Math.max(0, Number(introCfg.startSec)) : 0.5;
      introWins.push({ start: st, end: st + durDefault, title: rawIntroTitle, sub: rawIntroSub });
    } else if (introCfg.timingMode === "multi") {
      const src = rawIntroCues.length > 0 ? rawIntroCues : [{ startSec: Number(introCfg.startSec) || 0.5, durationSec: durDefault }];
      for (const c of src) {
        if (!c || !Number.isFinite(Number(c.startSec))) continue;
        const st = Math.max(0, Number(c.startSec));
        const d = Math.max(1.2, Number(c.durationSec) || durDefault);
        introWins.push({
          start: st,
          end: st + d,
          title: String(c.title || "").trim() || rawIntroTitle,
          sub: String(c.subtitle || "").trim() || rawIntroSub
        });
      }
    } else {
      pushAutoIntro();
      if (introCfg.timingMode === "intro-and-interlude") {
        let bestGap = null;
        for (let gi = 0; gi < sorted.length - 1; gi++) {
          const g = sorted[gi + 1].startTime - sorted[gi].endTime;
          if (g >= 5.5 && (!bestGap || g > bestGap.g)) bestGap = { prevEnd: sorted[gi].endTime, nextStart: sorted[gi + 1].startTime, g };
        }
        if (bestGap) {
          const st = bestGap.prevEnd + Math.min(2.2, bestGap.g * 0.18);
          const et = Math.min(st + durDefault, bestGap.nextStart - 0.75);
          if (et - st >= 1.5) introWins.push({ start: st, end: et, title: rawIntroTitle, sub: rawIntroSub });
        }
      } else if (introCfg.timingMode === "intro-and-outro" && sorted.length > 0) {
        const lastEnd = Number(sorted[sorted.length - 1].endTime || sorted[sorted.length - 1].startTime || 0);
        if (lastEnd > 5) introWins.push({ start: lastEnd + 1.0, end: lastEnd + 1.0 + durDefault, title: rawIntroTitle, sub: rawIntroSub });
      }
    }
    const mainActiveCol = getLineColor(sorted[0] || null);
    const badgeTxt = String(introCfg.badgeTitle || "KARAOKE STUDIO").replace(/[{}\\]/g, "").toUpperCase();
    const introFontName = String(introCfg.fontFamily || "").trim() || font;
    const safeChannel = rawIntroChannel ? rawIntroChannel.replace(/[{}\\]/g, "") : "";
    for (const w of introWins) {
      const safeTitle = encodeForFont(String(w.title || "").replace(/[{}\\]/g, "").toUpperCase());
      const safeSub = w.sub ? String(w.sub).replace(/[{}\\]/g, "") : "";
      const extraLines = [
        safeSub ? `\\N{\\fnSegoe UI\\fs${Math.round(introSubFontSize * 0.92)}\\1c&H00FFFFFF&}${safeSub}` : "",
        safeChannel ? `\\N{\\fnSegoe UI\\fs${Math.round(introSubFontSize * 0.84)}\\1c&H00CCF5FF&}${safeChannel}` : ""
      ].join("");
      events.push({
        layer: 4,
        start: w.start,
        end: w.end,
        style: "KaraokeIntroTitle",
        text: `{\\fad(350,450)\\fs${introSubFontSize}\\1c${unsungCol}&}{\\fnSegoe UI Symbol}\u2726 {\\fn${introFontName}}${badgeTxt} {\\fnSegoe UI Symbol}\u2726\\N{\\fn${introFontName}\\fs${introFontSize}\\1c${mainActiveCol}&}${safeTitle}${extraLines}`
      });
    }
  }
  if (sorted.length === 0) {
    for (const ev of events) {
      ass += `Dialogue: ${ev.layer},${formatAssTime(ev.start)},${formatAssTime(ev.end)},${ev.style},,0,0,0,,${ev.text}
`;
    }
    return ass;
  }
  const effectiveSignals = computeEffectiveBeatSignals(sorted, {
    leadTimeSec: countdownLeadTime
  });
  const preRollSec = Math.max(0.3, (basic.stepInMs || 3600) / 1e3);
  const postRollSec = Math.max(0.15, (basic.stepOutMs || 1800) / 1e3);
  const schedule = scheduleKaraokeSlots(sorted, {
    preRollSec,
    postRollSec,
    isOneRow: isCenterZoom,
    countdownLeadTimeSec: countdownType !== "none" ? countdownLeadTime : 0,
    effectiveSignals,
    forceNewSectionOnSignal: decor.signalForceNewSection,
    syncEnding: basic.syncEnding
  });
  const { sectionStarts, sectionEnds } = schedule;
  const slots = isCenterZoom ? [{ name: "KaraokeTop", items: schedule.topItems }] : [
    { name: "KaraokeTop", items: schedule.topItems },
    { name: "KaraokeBottom", items: schedule.bottomItems }
  ];
  for (const slot of slots) {
    slot.items.forEach((schedItem) => {
      const line = schedItem.line;
      const hasSylls = line.syllables.length > 0;
      const st = schedItem.singStart;
      const et = schedItem.singEnd;
      const pSt = schedItem.displayStart;
      const actEt = schedItem.displayEnd;
      const hasPreRoll = st - pSt >= 0.08;
      const lineActor = line.actorName || line.role;
      const lineRes = resolveEffectiveKaramaxStyle(styleConfig, lineActor);
      const lSub = lineRes.subtitle;
      const lEff = lineRes.effects;
      const lBasic = lineRes.basic;
      const lineFont = lineRes.font && lineRes.font !== font ? lineRes.font : font;
      const lineActiveCol = getLineColor(line);
      const lineUnsungCol = hexToAssColor(lSub.fill.color, unsungCol);
      const lineGlowCol = styleConfig.shadowColor ? glowAssCol : lineActiveCol;
      const lStroke1W = lEff.stroke1.enabled ? Math.max(0.5, Math.round(lEff.stroke1.width * strokeUnitAss * 10) / 10) : 0;
      const lStroke1Col = hexToAssColor(lEff.stroke1.color, activeOutlineCol);
      const lStroke1Blur = lEff.stroke1.soften > 0 ? `\\blur${lEff.stroke1.soften.toFixed(1)}` : "";
      const lSubStroke1Col = hexToAssColor(lSub.stroke1.color, outlineCol);
      const lineHasSwappedStroke = hasSwappedStroke || lStroke1Col.toLowerCase() !== lSubStroke1Col.toLowerCase() || lEff.stroke2.enabled || lEff.stroke3.enabled;
      const extraGeoTags = [];
      if (lineFont !== font) extraGeoTags.push(`\\fn${lineFont}`);
      if (lSub.slantDeg && Math.abs(lSub.slantDeg) >= 0.2) {
        const shear = Math.tan(lSub.slantDeg * Math.PI / 180);
        extraGeoTags.push(`\\fax${shear.toFixed(3)}`);
      }
      if (lSub.tracking && lSub.tracking !== baseSub.tracking) {
        extraGeoTags.push(`\\fsp${lSub.tracking.toFixed(1)}`);
      }
      if (lSub.rotationDeg && lSub.rotationDeg !== baseSub.rotationDeg) {
        extraGeoTags.push(`\\frz${(-lSub.rotationDeg).toFixed(1)}`);
      }
      let preRollTransTags = "";
      let activeTransTags = "";
      let activeInMs = 0;
      let activeOutMs = 0;
      let activeTwistTag = "";
      if (lEff.transitionEnabled) {
        const applyIn = lEff.transitionScope === "every-row" || sectionStarts.has(line.lineIndex);
        const applyOut = lEff.transitionScope === "every-row" || sectionEnds.has(line.lineIndex);
        const rawInMs = applyIn && lEff.transitionInType !== "none" ? Math.round(lEff.transitionInDurationMs || 220) : 0;
        const outType = lEff.transitionOutSameAsIn ? lEff.transitionInType : lEff.transitionOutType;
        const rawOutMs = applyOut && outType !== "none" ? Math.round((lEff.transitionOutSameAsIn ? lEff.transitionInDurationMs : lEff.transitionOutDurationMs) || 220) : 0;
        const preRollSpanMs = Math.max(0, Math.round((st - pSt) * 1e3));
        const postRollSpanMs = Math.max(0, Math.round((actEt - et) * 1e3));
        const inMs = hasPreRoll && rawInMs > 0 ? Math.min(rawInMs, Math.max(40, preRollSpanMs)) : rawInMs;
        const outMs = postRollSpanMs >= 40 && rawOutMs > 0 ? Math.min(rawOutMs, postRollSpanMs) : 0;
        activeOutMs = outMs;
        if (hasPreRoll) {
          if (inMs > 0) preRollTransTags += `\\fad(${inMs},0)`;
          if (applyIn && inMs > 0 && lEff.transitionInType === "twist") {
            preRollTransTags += `\\frz12\\t(0,${inMs},\\frz0)`;
          }
          if (outMs > 0) activeTransTags += `\\fad(0,${outMs})`;
        } else {
          activeInMs = inMs;
          if (inMs > 0 || outMs > 0) {
            activeTransTags += `\\fad(${inMs},${outMs})`;
          }
          if (applyIn && inMs > 0 && lEff.transitionInType === "twist") {
            activeTwistTag = `\\frz12\\t(0,${inMs},\\frz0)`;
            activeTransTags += activeTwistTag;
          }
        }
      }
      const builtSylls = [];
      const lineStartCs = Math.floor(st * 100);
      if (hasSylls) {
        let cursorCs = lineStartCs;
        let prevTxt = "";
        const validRawSylls = line.syllables.filter((s) => s && s.text.trim().replace(/[{}\\]/g, ""));
        for (let si = 0; si < validRawSylls.length; si++) {
          const s = validRawSylls[si];
          const txt = s.text.trim().replace(/[{}\\]/g, "");
          if (!txt) continue;
          const targetStartCs = Math.max(cursorCs, Math.round(s.startTime * 100));
          let targetEndCs = Math.max(targetStartCs + 5, Math.round(s.endTime * 100));
          if (si + 1 < validRawSylls.length) {
            const nextStartCs = Math.round(validRawSylls[si + 1].startTime * 100);
            if (nextStartCs > targetEndCs && nextStartCs - targetEndCs <= 45) {
              targetEndCs = nextStartCs;
            }
          }
          const gapCs = Math.max(0, targetStartCs - cursorCs);
          const durCs = Math.max(5, targetEndCs - targetStartCs);
          cursorCs = targetEndCs;
          const sep = builtSylls.length === 0 ? "" : isZhJaChar(prevTxt) && isZhJaChar(txt) ? "" : " ";
          const relStartMs = Math.max(0, (targetStartCs - lineStartCs) * 10);
          const relEndMs = relStartMs + durCs * 10;
          const relBorderStartMs = relStartMs + Math.round(durCs * 4.2);
          const relBorderEndMs = Math.max(
            relBorderStartMs + 45,
            relStartMs + Math.round(durCs * 7.2)
          );
          builtSylls.push({
            rawTxt: txt,
            encodedTxt: encodeForFont(txt, lineFont),
            phoneticTxt: s.phoneticText?.trim(),
            sep,
            gapCs,
            durCs,
            relStartMs,
            relEndMs,
            relBorderStartMs,
            relBorderEndMs
          });
          prevTxt = txt;
        }
      }
      if (builtSylls.length === 0) {
        const words = tokenizeLyricWords(line.text);
        const totalCs = Math.max(20, Math.round((et - st) * 100));
        const perWord = Math.max(15, Math.floor(totalCs / Math.max(1, words.length)));
        let cursorCs = 0;
        words.forEach((w, wIdx) => {
          const safeW = w.replace(/[{}\\]/g, "");
          if (!safeW) return;
          const sep = builtSylls.length === 0 ? "" : isZhJaChar(words[wIdx - 1]) && isZhJaChar(w) ? "" : " ";
          const relStartMs = cursorCs * 10;
          const relEndMs = relStartMs + perWord * 10;
          const relBorderStartMs = relStartMs + Math.round(perWord * 4.2);
          const relBorderEndMs = Math.max(
            relBorderStartMs + 45,
            relStartMs + Math.round(perWord * 7.2)
          );
          builtSylls.push({
            rawTxt: safeW,
            encodedTxt: encodeForFont(safeW, lineFont),
            sep,
            gapCs: 0,
            durCs: perWord,
            relStartMs,
            relEndMs,
            relBorderStartMs,
            relBorderEndMs
          });
          cursorCs += perWord;
        });
      }
      const actorTagMode = lBasic.actorTagMode || "text";
      const actorTagRule = lBasic.actorTagVisibilityRule || "on-change";
      const lineAllowsActorTag = lBasic.showActorLabel && shouldShowActorTagAtIndex(sorted, schedItem.sourceIndex, actorTagRule, effectiveSignals);
      const showActorText = lineAllowsActorTag && (actorTagMode === "text" || actorTagMode === "icon-text");
      const showActorIcon = lineAllowsActorTag && (actorTagMode === "icon" || actorTagMode === "icon-text");
      const actorPrefix = showActorText ? `${encodeForFont(lineActor, lineFont)}: ` : "";
      const rawActorIconPx = showActorIcon ? Math.max(22, Math.round(cssFontSizePx * 1.15 * ((lBasic.actorTagIconSizePct ?? 115) / 100))) : 0;
      const actorIconGapPx = showActorIcon ? Math.round(Math.max(4, (lBasic.actorLabelSpacing ?? 10) * (playResY / 540))) : 0;
      const maxSafeLineWidth = Math.max(
        200,
        playResX - marginL - marginR - 16 - (showActorIcon ? rawActorIconPx + actorIconGapPx : 0)
      );
      const rawLineForFit = `${showActorText ? `${lineActor}: ` : ""}${builtSylls.map((sy) => `${sy.sep}${sy.rawTxt}`).join("")}`;
      const lineFitPct = computeAssLineFitScalePct(
        rawLineForFit,
        fontSize,
        Boolean(forceBold),
        Boolean(styleConfig.isItalic),
        strokeWidth,
        maxSafeLineWidth
      );
      const slotAlign = slot.name === "KaraokeTop" ? alignTop : alignBottom;
      const slotAlignHoriz = (slotAlign - 1) % 3 + 1;
      const fittedActorIconPx = showActorIcon ? Math.max(18, Math.round(rawActorIconPx * lineFitPct / 100)) : 0;
      const lineEventMarginL = showActorIcon && (slotAlignHoriz === 1 || slotAlignHoriz === 2) ? marginL + fittedActorIconPx + actorIconGapPx : 0;
      const fitScaleX = Math.round(lineFitPct * (lSub.aspectPct || 100) / 100);
      const fitScaleTag = lineFitPct < 100 || lSub.aspectPct && lSub.aspectPct !== 100 ? `\\fscx${fitScaleX}\\fscy${lineFitPct}` : "";
      const basePrefixTags = `${fitScaleTag}${extraGeoTags.join("")}`;
      const commonPrefixTags = `${basePrefixTags}${activeTransTags}`;
      const preRollPrefixTags = `${basePrefixTags}${preRollTransTags}`;
      const kCmd = !lEff.runningColor || wipeStyle === "discrete" ? "k" : "kf";
      const buildTransformTags = (sy) => {
        if (!lEff.transformEnabled) {
          if (wipeStyle === "bounce" || wipeStyle === "apple-sing" || wipeStyle === "float-glide") {
            const zPct = wipeStyle === "bounce" ? 107 : wipeStyle === "apple-sing" ? 104 : 103;
            const zX = Math.round(fitScaleX * zPct / 100);
            const zY = Math.round(lineFitPct * zPct / 100);
            const t0 = sy.relStartMs;
            const spanMs = Math.max(60, sy.relEndMs - sy.relStartMs);
            const tPeak = t0 + Math.round(spanMs * 0.45);
            const tEnd = sy.relEndMs + 180;
            return `\\t(${t0},${tPeak},\\fscx${zX}\\fscy${zY})\\t(${tPeak},${tEnd},\\fscx${fitScaleX}\\fscy${lineFitPct})`;
          }
          return "";
        }
        const z = Math.max(60, Math.min(180, lEff.transformZoomPct || 120));
        const zX = Math.round(fitScaleX * z / 100);
        const zY = Math.round(lineFitPct * z / 100);
        const rot = Number((-(lEff.transformRotationDeg || 0)).toFixed(1));
        const delayMs = Math.max(40, Math.round(lEff.transformDelayMs || 500));
        const t0 = sy.relStartMs;
        const tPeak = sy.relStartMs + Math.min(220, Math.max(45, Math.round((sy.relEndMs - sy.relStartMs) * 0.45)));
        const tEnd = sy.relEndMs + delayMs;
        if (lEff.transformCurve === "spring") {
          const tOvershoot = Math.round((tPeak + tEnd) * 0.55);
          const settleX = Math.round(fitScaleX * (100 - (z - 100) * 0.15) / 100);
          const settleY = Math.round(lineFitPct * (100 - (z - 100) * 0.15) / 100);
          return `\\t(${t0},${tPeak},\\fscx${zX}\\fscy${zY}\\frz${rot})\\t(${tPeak},${tOvershoot},\\fscx${settleX}\\fscy${settleY}\\frz0)\\t(${tOvershoot},${tEnd},\\fscx${fitScaleX}\\fscy${lineFitPct}\\frz0)`;
        }
        return `\\t(${t0},${tPeak},\\fscx${zX}\\fscy${zY}\\frz${rot})\\t(${tPeak},${tEnd},\\fscx${fitScaleX}\\fscy${lineFitPct}\\frz0)`;
      };
      const joinedKParts = actorPrefix + builtSylls.map((sy) => {
        const xform = buildTransformTags(sy);
        const kPart = `{\\${kCmd}${sy.durCs}${xform}}${sy.encodedTxt}`;
        return sy.gapCs > 0 ? `{\\k${sy.gapCs}}${sy.sep}${kPart}` : `${sy.sep}${kPart}`;
      }).join("");
      if (lineHasSwappedStroke && lEff.enabled) {
        const w1 = lStroke1W > 0 ? lStroke1W : strokeWidth;
        const w2Extra = lEff.stroke2.enabled ? Math.max(0.5, Math.round(lEff.stroke2.width * strokeUnitAss * 10) / 10) : hasSwappedStroke ? 1.4 : 0;
        const w2Total = w2Extra > 0 ? Number((w1 + w2Extra).toFixed(1)) : 0;
        const w3Total = lEff.stroke3.enabled && lEff.stroke3.width > 0 ? Number(((w2Total || w1) + Math.max(0.5, lEff.stroke3.width * strokeUnitAss)).toFixed(1)) : 0;
        const subStrokeW = lSub.stroke1.enabled ? Math.max(0.5, Math.round(lSub.stroke1.width * strokeUnitAss * 10) / 10) : strokeWidth;
        const subBlurTag = lSub.stroke1.soften > 0 ? `\\blur${lSub.stroke1.soften.toFixed(1)}` : "";

        // Complementary horizontal \iclip (unsung base) + \clip (sung fill + swapped white stroke + outer halo)
        // Eliminates ALL grey-stroke interpolation artifacts, blue-on-black letters, and white-on-white blobs!
        const geom = measureAssClipWordPositions({
          actorPrefix,
          builtSylls,
          fontName: lineFont,
          assFontSize: fontSize,
          isBold: Boolean(forceBold),
          isItalic: Boolean(styleConfig.isItalic),
          fitScaleX,
          trackingPx: lSub.tracking !== void 0 ? lSub.tracking : baseSub.tracking,
          strokeWidth
        });
        const effMarginL = lineEventMarginL > 0 ? lineEventMarginL : marginL;
        const effMarginR = marginR;
        let lineLeftX = effMarginL;
        if (slotAlignHoriz === 3) {
          lineLeftX = playResX - effMarginR - geom.totalW;
        } else if (slotAlignHoriz === 2) {
          lineLeftX = effMarginL + (playResX - effMarginL - effMarginR - geom.totalW) * 0.5;
        }
        const maxBorderPx = Math.max(w3Total, w2Total, w1, subStrokeW);
        const padStart = Math.ceil(maxBorderPx * 2.5 + 24);
        const padEnd = Math.ceil(maxBorderPx * 2.5 + 72);
        const initClipX = Math.max(0, Math.min(playResX, Math.round(lineLeftX + geom.prefixW - (geom.prefixW > 0 ? 4 : padStart))));
        const finalClipX = Math.max(initClipX, Math.min(playResX, Math.round(lineLeftX + geom.totalW + padEnd)));

        const isDiscreteRun = kCmd === "k";
        let iclipAnim = `\\iclip(0,0,${initClipX},${playResY})`;
        let clipAnim = `\\clip(0,0,${initClipX},${playResY})`;
        let prevEndX = initClipX;
        for (let si = 0; si < builtSylls.length; si++) {
          const sy = builtSylls[si];
          const seg = geom.segs[si];
          const isLast = si === builtSylls.length - 1;
          const targetX = isLast
            ? finalClipX
            : Math.max(prevEndX, Math.min(finalClipX, Math.round(lineLeftX + (seg ? seg.x1 : 0) + geom.spaceW * 0.5)));
          const t0 = Math.max(0, sy.relStartMs);
          const t1 = isDiscreteRun ? t0 + 1 : Math.max(t0 + 10, sy.relEndMs);
          if (targetX > prevEndX || isLast) {
            iclipAnim += `\\t(${t0},${t1},\\iclip(0,0,${targetX},${playResY}))`;
            clipAnim += `\\t(${t0},${t1},\\clip(0,0,${targetX},${playResY}))`;
            prevEndX = targetX;
          }
        }

        const swappedLineText = actorPrefix + builtSylls.map((sy) => {
          const xform = buildTransformTags(sy);
          return xform ? `${sy.sep}{${xform}}${sy.encodedTxt}` : `${sy.sep}${sy.encodedTxt}`;
        }).join("");

        // Prevent dark outer halo from bleeding through white inner stroke during fade-out:
        // fade out the outer halo ahead of Layer 3 so white stroke stays bright white throughout fade-out!
        const activeSpanMs = Math.max(100, Math.round((actEt - st) * 1e3));
        let haloPrefixTags = `${basePrefixTags}${activeTwistTag}`;
        if (activeInMs > 0) haloPrefixTags += `\\fad(${activeInMs},0)`;
        let haloFadeOutTag = "";
        if (activeOutMs > 0) {
          const hf0 = Math.max(0, activeSpanMs - activeOutMs);
          const hf1 = Math.max(hf0 + 25, activeSpanMs - Math.round(activeOutMs * 0.58));
          haloFadeOutTag = `\\t(${hf0},${hf1},\\3a&HFF&\\4a&HFF&)`;
        }

        // Layer 0: Unsung base (white fill + crisp black stroke), cleanly masked out left of sweep via \iclip
        events.push({
          layer: 0,
          start: st,
          end: actEt,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${commonPrefixTags}${iclipAnim}\\1c${lineUnsungCol}&\\3c${lSubStroke1Col}&\\bord${subStrokeW.toFixed(1)}${subBlurTag}}${swappedLineText}`
        });
        // Layer 1: Optional outer stroke 3, revealed left of sweep via \clip
        if (w3Total > 0) {
          const col3 = hexToAssColor(lEff.stroke3.color, "&H0066FF00");
          const blur3 = lEff.stroke3.soften > 0 ? lEff.stroke3.soften.toFixed(1) : "0.4";
          events.push({
            layer: 1,
            start: st,
            end: actEt,
            style: slot.name,
            marginL: lineEventMarginL,
            text: `{${haloPrefixTags}${clipAnim}\\1a&HFF&\\2a&HFF&\\3c${col3}&\\4c&H000000&\\4a&H40&\\bord${w3Total.toFixed(1)}\\shad0\\blur${blur3}${haloFadeOutTag}}${swappedLineText}`
          });
        }
        // Layer 2: Outer black halo stroke 2, revealed left of sweep via \clip
        if (w2Total > 0) {
          const col2 = lEff.stroke2.enabled ? hexToAssColor(lEff.stroke2.color, "&H00000000") : "&H00000000";
          const blur2 = lEff.stroke2.enabled && lEff.stroke2.soften > 0 ? lEff.stroke2.soften.toFixed(1) : "0.6";
          events.push({
            layer: 2,
            start: st,
            end: actEt,
            style: slot.name,
            marginL: lineEventMarginL,
            text: `{${haloPrefixTags}${clipAnim}\\1a&HFF&\\2a&HFF&\\3c${col2}&\\4c&H000000&\\4a&H20&\\bord${w2Total.toFixed(1)}\\shad2.5\\blur${blur2}${haloFadeOutTag}}${swappedLineText}`
          });
        }
        // Layer 3: Sung foreground (active fill + crisp swapped inner stroke), revealed left of sweep via \clip
        events.push({
          layer: 3,
          start: st,
          end: actEt,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${commonPrefixTags}${clipAnim}\\1c${lineActiveCol}&\\3c${lStroke1Col}&\\bord${w1.toFixed(1)}\\shad0${lStroke1Blur}}${swappedLineText}`
        });
      } else {
        if (glowScale > 0.05 && wipeStyle !== "minimal-studio" && lEff.enabled) {
          events.push({
            layer: 1,
            start: st,
            end: actEt,
            style: slot.name,
            marginL: lineEventMarginL,
            text: `{${commonPrefixTags}\\1c${lineGlowCol}&\\2c${lineGlowCol}&\\3c${lineGlowCol}&\\1a&H35&\\2a&HFF&\\3a&HFF&\\4a&HFF&\\bord0\\blur${glowBlur}\\shad0}${joinedKParts}`
          });
        }
        events.push({
          layer: 2,
          start: st,
          end: actEt,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${commonPrefixTags}\\1c${lEff.enabled ? lineActiveCol : lineUnsungCol}&\\2c${lineUnsungCol}&\\3c${lSubStroke1Col}&${lStroke1Blur}}${joinedKParts}`
        });
      }
      if (hasPreRoll) {
        const rawText = `${actorPrefix}${encodeForFont(line.text.trim().replace(/[{}\\]/g, ""), lineFont)}`;
        const appleTag = wipeStyle === "apple-sing" ? "\\alpha&H75&\\blur0.6" : "";
        const preRollBlur = lSub.stroke1.soften > 0 ? `\\blur${lSub.stroke1.soften.toFixed(1)}` : "";
        events.push({
          layer: 0,
          start: pSt,
          end: st,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${preRollPrefixTags}\\1c${lineUnsungCol}&\\3c${lSubStroke1Col}&${preRollBlur}${appleTag}}${rawText}`
        });
      }
      if (showActorIcon && fittedActorIconPx > 0) {
        const actorIcon = resolveActorTagIcon(lBasic.actorTagIcon, lineActor);
        const rowMarginV = slot.name === "KaraokeTop" ? marginVTop : marginVBottom;
        const estTextW = Math.round(
          estimateAssRenderedTextWidthPx(
            rawLineForFit,
            fontSize * lineFitPct / 100,
            Boolean(forceBold),
            Boolean(styleConfig.isItalic),
            strokeWidth,
            lineFont
          ) * ((lSub.aspectPct || 100) / 100)
        );
        let iconLeftX = marginL;
        if (slotAlignHoriz === 3) {
          iconLeftX = Math.max(marginL, Math.round(playResX - marginR - estTextW - actorIconGapPx - fittedActorIconPx));
        } else if (slotAlignHoriz === 2) {
          iconLeftX = Math.max(
            marginL,
            Math.round((playResX - (estTextW + actorIconGapPx + fittedActorIconPx)) / 2)
          );
        }
        const actorTagOffX = Math.round((lBasic.actorTagOffsetX ?? 0) * (playResY / 540));
        const actorTagOffY = Math.round((lBasic.actorTagOffsetY ?? 0) * (playResY / 540));
        iconLeftX = Math.max(4, Math.min(playResX - fittedActorIconPx - 4, iconLeftX + actorTagOffX));
        const scaledFontH = fontSize * lineFitPct / 100;
        let iconTopY;
        if (slotAlign >= 7) {
          iconTopY = Math.round(rowMarginV + scaledFontH * 0.5 - fittedActorIconPx * 0.5);
        } else if (slotAlign >= 4) {
          iconTopY = Math.round(playResY / 2 - fittedActorIconPx * 0.5);
        } else {
          iconTopY = Math.round(playResY - rowMarginV - scaledFontH * 0.5 - fittedActorIconPx * 0.5);
        }
        iconTopY = Math.max(8, Math.min(playResY - fittedActorIconPx - 8, iconTopY + actorTagOffY));
        const iconBord = Math.max(1.8, Math.round(fittedActorIconPx * 0.055 * 10) / 10);
        const iconFadeTag = lEff.transitionEnabled ? `\\fad(180,160)` : "";
        const iconStart = hasPreRoll ? pSt : st;
        const blueAssCol = hexToAssColor(actorIcon.blueColor, "&H00DF240E");
        const redAssCol = hexToAssColor(actorIcon.redColor, "&H001E2BFF");
        if (actorIcon.whiteAss) {
          events.push({
            layer: 3,
            start: iconStart,
            end: actEt,
            style: "KaraokeDecor",
            text: `{\\an7\\pos(${iconLeftX},${iconTopY})\\bord${iconBord}\\shad2\\1c&HFFFFFF&\\3c&HFFFFFF&\\4c&H000000&\\4a&H40&${iconFadeTag}\\fscx${fittedActorIconPx}\\fscy${fittedActorIconPx}\\p1}${actorIcon.whiteAss}{\\p0}`
          });
        }
        if (actorIcon.redAss) {
          const rBord = actorIcon.whiteAss ? 0.5 : iconBord;
          const rShad = actorIcon.whiteAss ? 0 : 2;
          events.push({
            layer: 4,
            start: iconStart,
            end: actEt,
            style: "KaraokeDecor",
            text: `{\\an7\\pos(${iconLeftX},${iconTopY})\\bord${rBord}\\shad${rShad}\\1c${redAssCol}&\\3c&HFFFFFF&\\4c&H000000&\\4a&H40&${iconFadeTag}\\fscx${fittedActorIconPx}\\fscy${fittedActorIconPx}\\p1}${actorIcon.redAss}{\\p0}`
          });
        }
        if (actorIcon.blueAss) {
          events.push({
            layer: 5,
            start: iconStart,
            end: actEt,
            style: "KaraokeDecor",
            text: `{\\an7\\pos(${iconLeftX},${iconTopY})\\bord${iconBord}\\shad2\\1c${blueAssCol}&\\3c&HFFFFFF&\\4c&H000000&\\4a&H40&${iconFadeTag}\\fscx${fittedActorIconPx}\\fscy${fittedActorIconPx}\\p1}${actorIcon.blueAss}{\\p0}`
          });
        }
      }
      if (lSub.phonetic.enabled) {
        const phoneticPieces = builtSylls.map((sy) => sy.phoneticTxt || "").filter(Boolean);
        const fullPhonetic = phoneticPieces.length > 0 ? phoneticPieces.join(" ") : (line.phoneticText || "").trim();
        if (fullPhonetic) {
          const safePh = encodeForFont(fullPhonetic.replace(/[{}\\]/g, ""), lineRes.phoneticResolved.fontFamily);
          const phMarginV = Math.max(0, (slot.name === "KaraokeTop" ? marginVTop : marginVBottom) + Math.round(fontSize * 0.96) - Math.round(lSub.phonetic.offsetY || 0));
          events.push({
            layer: 3,
            start: pSt,
            end: actEt,
            style: "KaraokePhonetic",
            marginV: phMarginV,
            text: `{\\an${slot.name === "KaraokeTop" ? alignTop : alignBottom}\\1c${lSub.phonetic.enableEffects ? lineActiveCol : phFillCol}&}${safePh}`
          });
        }
      }
    });
  }
  if (countdownType !== "none") {
    const displayStartByIdx = /* @__PURE__ */ new Map();
    for (const it of schedule.topItems) displayStartByIdx.set(it.sourceIndex, it.displayStart);
    for (const it of schedule.bottomItems) displayStartByIdx.set(it.sourceIndex, it.displayStart);
    const dimCol = hexToAssColor(decor.signalDimColor || "#64748B", "&H008B7464");
    const goldCol = hexToAssColor("#FBBF24", "&H0024BFFB");
    const cyanLaserCol = hexToAssColor("#00F5FF", "&H00FFF500");
    const whiteCol = hexToAssColor(decor.signalStrokeColor || "#FFFFFF", "&H00FFFFFF");
    sorted.forEach((line, idx) => {
      if (!effectiveSignals[idx]) return;
      const st = line.startTime;
      const prevEnd = idx > 0 ? Math.max(0, Number(sorted[idx - 1]?.endTime) || 0) : 0;
      const schedStart = displayStartByIdx.get(idx) ?? 0;
      const leadStart = Math.max(0, st - countdownLeadTime, prevEnd, schedStart);
      const leadEnd = st;
      if (leadEnd - leadStart < 0.65) return;
      const effDur = Math.max(0.5, leadEnd - leadStart);
      const cueCol = getLineColor(line);
      if (isKaramaxSignalIcon(countdownType)) {
        const iconDef = KARAMAX_SIGNAL_MAP[countdownType];
        const iconCount = Math.max(2, Math.min(6, decor.signalCount || iconDef.count || 4));
        const iconPx = Math.max(18, Math.round(playResY * (isVertical ? 0.028 : 0.042) * countdownScale));
        const iconStepX = Math.round(iconPx + Math.max(4, (decor.signalSpacing || 10) * (playResY / 540)));
        const startCenterX = (isAlternate ? marginL + Math.round(iconPx * 0.55) : Math.round(playResX / 2 - (iconCount - 1) * iconStepX / 2)) + Math.round((decor.signalOffsetX || 0) * (playResY / 540));
        const centerY = Math.max(
          Math.round(iconPx * 0.8),
          playResY - marginVCountdown - Math.round(iconPx * 0.42)
        ) + Math.round((decor.signalOffsetY || 0) * (playResY / 540));
        const iconBord = Math.max(1.4, Math.round(iconPx * 0.065 * 10) / 10);
        const stepDur = effDur / iconCount;
        for (let step = 0; step < iconCount; step++) {
          const remaining = iconCount - step;
          const evStart = leadStart + step * stepDur;
          const evEnd = step === iconCount - 1 ? leadEnd : leadStart + (step + 1) * stepDur;
          for (let i = 0; i < iconCount; i++) {
            const isLit = i + 1 <= remaining;
            const isCurrentBeat = i + 1 === remaining;
            const scalePct = isCurrentBeat ? Math.round(iconPx * 1.12) : iconPx;
            const ix = startCenterX + i * iconStepX;
            const perLitCol = decor.signalUsePerLitColors ? hexToAssColor(decor.signalLitColors[i % decor.signalLitColors.length], cueCol) : cueCol;
            const fillCol = isLit ? perLitCol : dimCol;
            const rimCol = isLit ? whiteCol : "&H334155";
            const alphaTag = isLit ? "\\1a&H00&\\3a&H00&" : "\\1a&H95&\\3a&H85&";
            events.push({
              layer: 3,
              start: evStart,
              end: evEnd,
              style: "KaraokeCountdown",
              text: `{\\an5\\pos(${ix},${centerY})\\bord${iconBord}\\shad2\\1c${fillCol}&\\3c${rimCol}&\\4c&H000000&\\4a&H30&${alphaTag}\\fscx${scalePct}\\fscy${scalePct}\\p1}${iconDef.assDrawing}{\\p0}`
            });
          }
        }
      } else if (countdownType === "dots") {
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const dots = [1, 2, 3, 4].map(
            (i) => i <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}\u25CF` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}\u25CB`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: dots
          });
        }
      } else if (countdownType === "numbers") {
        const stepDur = effDur / 3;
        for (let step = 0; step < 3; step++) {
          const num = 3 - step;
          const numCol = num === 1 ? cueCol : goldCol;
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 2 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: `{\\fn${font}\\1c${numCol}&}${num}`
          });
        }
      } else if (countdownType === "laser-bar") {
        const stepDur = effDur / 6;
        for (let step = 0; step < 6; step++) {
          const activeCount = (6 - step) * 2;
          const inactiveCount = 12 - activeCount;
          const inactiveStr = inactiveCount > 0 ? `{\\1c${dimCol}&}${"\u25B1".repeat(inactiveCount)}` : "";
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 5 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: `{\\fnSegoe UI Symbol\\1c${cyanLaserCol}&}\u26A1 {\\1c${cueCol}&}${"\u25B0".repeat(activeCount)}${inactiveStr}`
          });
        }
      } else if (countdownType === "golden-stars") {
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const stars = [1, 2, 3, 4].map(
            (i) => i <= remaining ? `{\\fnSegoe UI Symbol\\1c${goldCol}&}\u2605` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}\u2606`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: stars
          });
        }
      } else if (countdownType === "music-notes") {
        const notes = ["\u266A", "\u266B", "\u266C", "\u2669"];
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const parts = notes.map(
            (n, nIdx) => nIdx + 1 <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}${n}` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}${n}`
          ).join("  ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: parts
          });
        }
      } else if (countdownType === "neon-arrows") {
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const arrows = [1, 2, 3, 4].map(
            (i) => i <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}\xBB` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}\xBB`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: arrows
          });
        }
      } else if (countdownType === "equalizer") {
        const bars = ["\u2588", "\u2586", "\u2584", "\u2582"];
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const barParts = bars.map(
            (b, bIdx) => bIdx + 1 <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}${b}` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}${b}`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: barParts
          });
        }
      } else if (countdownType === "role-cue") {
        const stepDur = effDur / 3;
        for (let step = 0; step < 3; step++) {
          const num = 3 - step;
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 2 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: `{\\fnSegoe UI Symbol\\1c${cueCol}&}\u2666 {\\fn${font}\\1c${whiteCol}&}${num}`
          });
        }
      }
    });
  }
  for (const slotName of ["KaraokeTop", "KaraokeBottom"]) {
    for (const lyr of [0, 1, 2, 3]) {
      const group = events.filter((e) => e.style === slotName && e.layer === lyr).sort((a, b) => a.start - b.start);
      for (let i = 0; i < group.length - 1; i++) {
        if (group[i + 1].start < group[i].end - 0.02) {
          group[i].end = Math.max(group[i].start + 0.15, group[i + 1].start - 0.04);
        }
      }
    }
  }
  events.sort((a, b) => a.start - b.start || a.layer - b.layer);
  for (const ev of events) {
    ass += `Dialogue: ${ev.layer},${formatAssTime(ev.start)},${formatAssTime(ev.end)},${ev.style},,${ev.marginL || 0},${ev.marginR || 0},${ev.marginV || 0},,${ev.text}
`;
  }
  return ass;
}

export {
  generateAssContent
};
