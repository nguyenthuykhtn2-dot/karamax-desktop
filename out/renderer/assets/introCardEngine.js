// KaraStudio Broadcast Intro Title Card Engine
// Shared 1:1 across Browser Live Preview, Canvas2D/WebCodecs Export, and Node Skia GPU Export.

export const INTRO_CARD_CATEGORIES = Object.freeze([
  Object.freeze({ id: "all", label: "Tất cả" }),
  Object.freeze({ id: "hien-dai", label: "Hiện đại" }),
  Object.freeze({ id: "basic", label: "Basic" }),
  Object.freeze({ id: "bolero", label: "Bolero" }),
  Object.freeze({ id: "nhac-song", label: "Nhạc sống" }),
  Object.freeze({ id: "remix", label: "Remix" })
]);

export const INTRO_CARD_TEMPLATES = Object.freeze([
  Object.freeze({
    id: "organ-gold",
    category: "nhac-song",
    name: "Nhạc Sống Vàng Xanh",
    shortName: "Vàng Xanh",
    desc: "Thanh chéo xám đen kèm sọc vàng & xanh dương nổi bật",
    defaultPosition: "bottom",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#1F2630",
      secondaryColor: "#252D38",
      accentColor: "#FFD000",
      accentColor2: "#00A8E8",
      titleColor: "#FFFFFF",
      titleStrokeColor: "#0B0E14",
      subColor: "#F8FAFC",
      channelColor: "#FFF5CC",
      bgOpacityPct: 96
    })
  }),
  Object.freeze({
    id: "crimson-broadcast",
    category: "nhac-song",
    name: "Đỏ Hoàng Kim",
    shortName: "Đỏ Hoàng Kim",
    desc: "Logo tròn vàng ánh kim & dải đỏ đô truyền hình 2 tầng",
    defaultPosition: "bottom",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#B80612",
      secondaryColor: "#5E0208",
      accentColor: "#FACC15",
      accentColor2: "#E11D48",
      titleColor: "#FFFFFF",
      titleStrokeColor: "#3B0206",
      subColor: "#FEF08A",
      channelColor: "#FFFFFF",
      bgOpacityPct: 96
    })
  }),
  Object.freeze({
    id: "live-stage-led",
    category: "nhac-song",
    name: "Nhạc Sống Sân Khấu",
    shortName: "Sân Khấu LED",
    desc: "Khung vát góc sân khấu LED vàng – xanh dương cùng cột sóng nhạc nhảy",
    defaultPosition: "bottom",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#0B1633",
      secondaryColor: "#060D21",
      accentColor: "#FFB703",
      accentColor2: "#00D4FF",
      titleColor: "#FFFFFF",
      titleStrokeColor: "#040814",
      subColor: "#FDE68A",
      channelColor: "#E0F2FE",
      bgOpacityPct: 94
    })
  }),
  Object.freeze({
    id: "sport-slash",
    category: "remix",
    name: "Gạch Chéo Đỏ Đen",
    shortName: "Đỏ Đen",
    desc: "Thanh đen nghiêng cá tính với cụm 4 sọc đỏ tốc độ",
    defaultPosition: "bottom",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#16191F",
      secondaryColor: "#1B1F27",
      accentColor: "#E11D2E",
      accentColor2: "#FFFFFF",
      titleColor: "#FFFFFF",
      titleStrokeColor: "#000000",
      subColor: "#F1F5F9",
      channelColor: "#E2E8F0",
      bgOpacityPct: 95
    })
  }),
  Object.freeze({
    id: "remix-cyber-neon",
    category: "remix",
    name: "Remix Neon Bass",
    shortName: "Remix Neon",
    desc: "Khung Cyber HUD vát góc phát sáng hồng neon – xanh cyan theo nhịp bass",
    defaultPosition: "bottom",
    defaultFont: "Impact",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#0B0617",
      secondaryColor: "#160A2B",
      accentColor: "#FF007F",
      accentColor2: "#00F5FF",
      titleColor: "#FFFFFF",
      titleStrokeColor: "#120424",
      subColor: "#67E8F9",
      channelColor: "#F9A8D4",
      bgOpacityPct: 94
    })
  }),
  Object.freeze({
    id: "modern-glass",
    category: "hien-dai",
    name: "Hiện Đại Tối Giản",
    shortName: "Hiện Đại",
    desc: "Thẻ kính tối sang trọng kiểu MV hiện đại, vạch sáng đứng & sóng nhạc",
    defaultPosition: "bottom",
    defaultFont: "Segoe UI",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#0F172A",
      secondaryColor: "#1E293B",
      accentColor: "#38BDF8",
      accentColor2: "#A855F7",
      titleColor: "#FFFFFF",
      titleStrokeColor: "#020617",
      subColor: "#CBD5E1",
      channelColor: "#7DD3FC",
      bgOpacityPct: 86
    })
  }),
  Object.freeze({
    id: "basic-minimal",
    category: "basic",
    name: "Basic Tinh Gọn",
    shortName: "Basic Gọn",
    desc: "Thanh kẻ mảnh tinh tế, sạch đẹp chuẩn MV Acoustic / Lyric Video",
    defaultPosition: "bottom",
    defaultFont: "Segoe UI",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#0B0F19",
      secondaryColor: "#111827",
      accentColor: "#FFFFFF",
      accentColor2: "#38BDF8",
      titleColor: "#FFFFFF",
      titleStrokeColor: "#000000",
      subColor: "#E2E8F0",
      channelColor: "#94A3B8",
      bgOpacityPct: 48
    })
  }),
  Object.freeze({
    id: "bolero-gold-serif",
    category: "bolero",
    name: "Bolero Hoàng Gia",
    shortName: "Bolero Vàng",
    desc: "Khung nhung đỏ đô viền chỉ vàng 24K & hoa văn góc phòng trà trữ tình",
    defaultPosition: "bottom",
    defaultFont: "Times New Roman",
    defaultSubFont: "Times New Roman",
    defaults: Object.freeze({
      primaryColor: "#2B0812",
      secondaryColor: "#17040A",
      accentColor: "#F2C94C",
      accentColor2: "#B8860B",
      titleColor: "#FFE699",
      titleStrokeColor: "#26080F",
      subColor: "#FEF3C7",
      channelColor: "#FDE68A",
      bgOpacityPct: 92
    })
  }),
  Object.freeze({
    id: "bolero-magenta",
    category: "bolero",
    name: "Hồng Tím Bolero",
    shortName: "Hồng Tím",
    desc: "Dải hồng tím tan mờ mềm mại & thanh trắng chữ đỏ nổi bật",
    defaultPosition: "bottom",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#A8007B",
      secondaryColor: "#F4F6FA",
      accentColor: "#1D4ED8",
      accentColor2: "#E10615",
      titleColor: "#1D4ED8",
      titleStrokeColor: "#FFFFFF",
      subColor: "#FFFFFF",
      channelColor: "#DC0A17",
      bgOpacityPct: 92
    })
  }),
  Object.freeze({
    id: "emerald-vertical",
    category: "basic",
    name: "Xanh Lá KTV",
    shortName: "Xanh Lá KTV",
    desc: "Cột dọc KARAOKE xanh lá cùng 3 tầng bạc - xám - đen",
    defaultPosition: "bottom",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#D6DBE2",
      secondaryColor: "#5F6670",
      accentColor: "#2E8B00",
      accentColor2: "#0B0D10",
      titleColor: "#258500",
      titleStrokeColor: "#FFFFFF",
      subColor: "#FFFFFF",
      channelColor: "#F1F5F9",
      bgOpacityPct: 95
    })
  }),
  Object.freeze({
    id: "glass-3d-ruby",
    category: "bolero",
    name: "Kính Mờ 3D Đỏ Xanh",
    shortName: "Kính 3D",
    desc: "Khung kính mờ viền góc cạnh cùng chữ 3D đỏ ruby & xanh dương",
    defaultPosition: "bottom",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#14181F",
      secondaryColor: "#E8E4D2",
      accentColor: "#E5C158",
      accentColor2: "#1638FF",
      titleColor: "#DF0E1E",
      titleStrokeColor: "#FFFFFF",
      subColor: "#183BFF",
      channelColor: "#FFFFFF",
      bgOpacityPct: 68
    })
  }),
  Object.freeze({
    id: "classic-center",
    category: "basic",
    name: "Cổ điển Giữa khung",
    shortName: "Cổ điển",
    desc: "Tiêu đề phát sáng căn giữa cổ điển, thanh lịch",
    defaultPosition: "center",
    defaultFont: "Roboto",
    defaultSubFont: "Segoe UI",
    defaults: Object.freeze({
      primaryColor: "#0F172A",
      secondaryColor: "#1E293B",
      accentColor: "#F59E0B",
      accentColor2: "#38BDF8",
      titleColor: "#FACC15",
      titleStrokeColor: "#1E1B4B",
      subColor: "#FFFFFF",
      channelColor: "#E2E8F0",
      bgOpacityPct: 0
    })
  })
]);

export const INTRO_CARD_ANIMATIONS = Object.freeze([
  Object.freeze({ value: "auto", label: "Theo mẫu (Chuẩn đẹp)" }),
  Object.freeze({ value: "slide-split", label: "Trượt tách 2 chiều (Trái / Phải)" }),
  Object.freeze({ value: "wipe-diagonal", label: "Quét rèm chéo truyền hình" }),
  Object.freeze({ value: "slide-left", label: "Trượt từ trái sang" }),
  Object.freeze({ value: "slide-up", label: "Trượt nổi từ dưới lên" }),
  Object.freeze({ value: "zoom-pop", label: "Phóng bật đàn hồi (Pop)" }),
  Object.freeze({ value: "fade", label: "Mờ dần êm dịu" }),
  Object.freeze({ value: "none", label: "Hiện trực tiếp" })
]);

export const INTRO_CARD_TIMING_MODES = Object.freeze([
  Object.freeze({ value: "auto", label: "Đầu bài (Tự động theo nhạc dạo)" }),
  Object.freeze({ value: "custom", label: "Vị trí tùy chỉnh (1 mốc thời gian)" }),
  Object.freeze({ value: "intro-and-interlude", label: "Đầu bài + Giữa bài (Nhạc dạo giữa)" }),
  Object.freeze({ value: "intro-and-outro", label: "Đầu bài + Cuối bài (Kết thúc)" }),
  Object.freeze({ value: "multi", label: "Nhiều mốc trong bài (Liên khúc / Tùy chọn)" })
]);

export const INTRO_CARD_FONT_STYLES = Object.freeze([
  Object.freeze({ value: "auto", label: "Theo mẫu" }),
  Object.freeze({ value: "bold", label: "Đậm (Bold)" }),
  Object.freeze({ value: "bold-italic", label: "Đậm nghiêng (Bold Italic)" }),
  Object.freeze({ value: "regular", label: "Thường (Regular)" }),
  Object.freeze({ value: "italic", label: "Nghiêng (Italic)" })
]);

export const INTRO_CARD_TEMPLATE_MAP = Object.freeze(
  Object.fromEntries(INTRO_CARD_TEMPLATES.map((t) => [t.id, t]))
);

export const TEMPLATE_BASE_TITLE_STROKE_PX = Object.freeze({
  "organ-gold": 3.2,
  "crimson-broadcast": 3.6,
  "live-stage-led": 3.8,
  "sport-slash": 2.6,
  "remix-cyber-neon": 3.6,
  "modern-glass": 2.2,
  "basic-minimal": 1.8,
  "bolero-gold-serif": 4.8,
  "bolero-magenta": 7.5,
  "emerald-vertical": 8.5,
  "glass-3d-ruby": 7.0,
  "classic-center": 5.0
});

export function getTemplateBaseTitleStrokePx(templateId) {
  return TEMPLATE_BASE_TITLE_STROKE_PX[templateId] ?? 3.6;
}

export const DEFAULT_INTRO_CARD_CONFIG = Object.freeze({
  templateId: "organ-gold",
  subtitle: "",
  author: "",
  channelLine: "",
  badgeTitle: "KARAOKE",
  badgeSubtitle: "Studio HD",
  useWatermarkLogo: true,
  logoImagePath: "",
  fontFamily: "",
  subFontFamily: "",
  titleFontStyle: "auto",
  subFontStyle: "auto",
  titleTextCase: "auto",
  titleLetterSpacing: 0,
  titleStrokeEnabled: true,
  titleStrokeScalePct: 100,
  titleStrokeWidthPx: null,
  titleStrokeOpacityPct: 100,
  titleStrokeJoin: "round",
  titleStrokeOuterWidth: 0,
  titleStrokeOuterColor: "#000000",
  titleStrokeShadowBlur: null,
  titleStrokeShadowColor: "",
  titleStrokeShadowOffsetY: null,
  position: "bottom",
  offsetX: 0,
  offsetY: 0,
  scalePct: 100,
  titleSizePct: 100,
  subSizePct: 100,
  lineGapPx: 0,
  bgOpacityPct: 95,
  primaryColor: "",
  secondaryColor: "",
  accentColor: "",
  accentColor2: "",
  titleColor: "",
  titleStrokeColor: "",
  subColor: "",
  channelColor: "",
  animIn: "auto",
  animOut: "auto",
  animDurationSec: 0.65,
  sheenEnabled: true,
  timingMode: "auto",
  startSec: 0.5,
  durationSec: 6.5,
  cues: Object.freeze([])
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function easeOutCubic(t) {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

function easeOutQuint(t) {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u * u * u;
}

function easeOutBack(t) {
  const x = clamp(t, 0, 1);
  const c1 = 1.45;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function easeInOutQuad(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function hexToRgba(hex, alpha = 1) {
  const raw = String(hex || "#000000").trim();
  const a = clamp(Number(alpha), 0, 1);
  const m = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return raw;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

function shadeHex(hex, delta) {
  const raw = String(hex || "#1e242c").trim();
  const m = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return raw;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const ch = (idx) => clamp(parseInt(h.slice(idx, idx + 2), 16) + delta, 0, 255).toString(16).padStart(2, "0");
  return `#${ch(0)}${ch(2)}${ch(4)}`;
}

export function normalizeIntroCardConfig(style) {
  const raw = style?.karamax?.decoration?.introCard || {};
  const tplId = INTRO_CARD_TEMPLATE_MAP[raw.templateId] ? raw.templateId : DEFAULT_INTRO_CARD_CONFIG.templateId;
  const tpl = INTRO_CARD_TEMPLATE_MAP[tplId];
  const d = tpl.defaults;
  const pickCol = (val, fallback) => (typeof val === "string" && val.trim().startsWith("#") ? val.trim() : fallback);
  const validStyle = (val) => (val === "regular" || val === "bold" || val === "italic" || val === "bold-italic" ? val : "auto");
  const validTiming = (val) => (
    val === "custom" || val === "intro-and-interlude" || val === "intro-and-outro" || val === "multi"
      ? val
      : "auto"
  );
  const rawCues = Array.isArray(raw.cues) ? raw.cues : [];
  const cues = rawCues
    .filter((c) => c && Number.isFinite(Number(c.startSec)))
    .map((c) => ({
      startSec: Math.max(0, Number(c.startSec)),
      durationSec: Number.isFinite(Number(c.durationSec)) && Number(c.durationSec) > 0
        ? clamp(Number(c.durationSec), 1.2, 45)
        : null,
      title: typeof c.title === "string" ? c.title.trim() : "",
      subtitle: typeof c.subtitle === "string" ? c.subtitle.trim() : ""
    }));
  return {
    templateId: tplId,
    template: tpl,
    title: String(style?.introCardTitle || "").trim(),
    subtitle: String(raw.subtitle || "").trim(),
    author: String(raw.author || "").trim(),
    channelLine: String(raw.channelLine !== void 0 ? raw.channelLine : "").trim(),
    badgeTitle: String(raw.badgeTitle !== void 0 ? raw.badgeTitle : DEFAULT_INTRO_CARD_CONFIG.badgeTitle).trim(),
    badgeSubtitle: String(raw.badgeSubtitle !== void 0 ? raw.badgeSubtitle : DEFAULT_INTRO_CARD_CONFIG.badgeSubtitle).trim(),
    useWatermarkLogo: raw.useWatermarkLogo !== false,
    logoImagePath: String(raw.logoImagePath || "").trim(),
    fontFamily: String(raw.fontFamily || "").trim(),
    subFontFamily: String(raw.subFontFamily || "").trim(),
    titleFontStyle: validStyle(raw.titleFontStyle),
    subFontStyle: validStyle(raw.subFontStyle),
    titleTextCase: raw.titleTextCase === "upper" || raw.titleTextCase === "preserve" ? raw.titleTextCase : "auto",
    titleLetterSpacing: clamp(Number.isFinite(Number(raw.titleLetterSpacing)) ? Number(raw.titleLetterSpacing) : 0, -4, 24),
    titleStrokeEnabled: raw.titleStrokeEnabled !== false,
    titleStrokeScalePct: clamp(raw.titleStrokeScalePct !== void 0 && raw.titleStrokeScalePct !== "" ? Number(raw.titleStrokeScalePct) : 100, 0, 300),
    titleStrokeWidthPx:
      raw.titleStrokeWidthPx !== void 0 &&
      raw.titleStrokeWidthPx !== null &&
      raw.titleStrokeWidthPx !== "" &&
      Number.isFinite(Number(raw.titleStrokeWidthPx)) &&
      (raw._strokePxSyncedScale === void 0 || Number(raw.titleStrokeScalePct) === Number(raw._strokePxSyncedScale))
        ? clamp(Number(raw.titleStrokeWidthPx), 0, 24)
        : null,
    titleStrokeOpacityPct: clamp(
      raw.titleStrokeOpacityPct !== void 0 && raw.titleStrokeOpacityPct !== "" && Number.isFinite(Number(raw.titleStrokeOpacityPct))
        ? Number(raw.titleStrokeOpacityPct)
        : 100,
      0,
      100
    ),
    titleStrokeJoin: raw.titleStrokeJoin === "miter" || raw.titleStrokeJoin === "bevel" ? raw.titleStrokeJoin : "round",
    titleStrokeOuterWidth: clamp(
      raw.titleStrokeOuterWidth !== void 0 && raw.titleStrokeOuterWidth !== "" && Number.isFinite(Number(raw.titleStrokeOuterWidth))
        ? Number(raw.titleStrokeOuterWidth)
        : 0,
      0,
      16
    ),
    titleStrokeOuterColor: pickCol(raw.titleStrokeOuterColor, "#000000"),
    titleStrokeShadowBlur:
      raw.titleStrokeShadowBlur !== void 0 && raw.titleStrokeShadowBlur !== null && raw.titleStrokeShadowBlur !== "" && Number.isFinite(Number(raw.titleStrokeShadowBlur))
        ? clamp(Number(raw.titleStrokeShadowBlur), 0, 32)
        : null,
    titleStrokeShadowColor:
      typeof raw.titleStrokeShadowColor === "string" && raw.titleStrokeShadowColor.trim().startsWith("#")
        ? raw.titleStrokeShadowColor.trim()
        : "",
    titleStrokeShadowOffsetY:
      raw.titleStrokeShadowOffsetY !== void 0 && raw.titleStrokeShadowOffsetY !== null && raw.titleStrokeShadowOffsetY !== "" && Number.isFinite(Number(raw.titleStrokeShadowOffsetY))
        ? clamp(Number(raw.titleStrokeShadowOffsetY), -12, 16)
        : null,
    position: raw.position === "top" || raw.position === "center" || raw.position === "bottom" ? raw.position : tpl.defaultPosition,
    offsetX: Number.isFinite(Number(raw.offsetX)) ? Number(raw.offsetX) : 0,
    offsetY: Number.isFinite(Number(raw.offsetY)) ? Number(raw.offsetY) : 0,
    scalePct: clamp(Number(raw.scalePct) || 100, 55, 160),
    titleSizePct: clamp(Number(raw.titleSizePct) || 100, 60, 165),
    subSizePct: clamp(Number(raw.subSizePct) || 100, 60, 165),
    lineGapPx: clamp(Number.isFinite(Number(raw.lineGapPx)) ? Number(raw.lineGapPx) : 0, -24, 48),
    bgOpacityPct: clamp(raw.bgOpacityPct !== void 0 && raw.bgOpacityPct !== "" ? Number(raw.bgOpacityPct) : d.bgOpacityPct, 0, 100),
    primaryColor: pickCol(raw.primaryColor, d.primaryColor),
    secondaryColor: pickCol(raw.secondaryColor, d.secondaryColor),
    accentColor: pickCol(raw.accentColor, d.accentColor),
    accentColor2: pickCol(raw.accentColor2, d.accentColor2),
    titleColor: pickCol(raw.titleColor, d.titleColor),
    titleStrokeColor: pickCol(raw.titleStrokeColor, d.titleStrokeColor),
    subColor: pickCol(raw.subColor, d.subColor),
    channelColor: pickCol(raw.channelColor, d.channelColor),
    animIn: String(raw.animIn || "auto"),
    animOut: String(raw.animOut || "auto"),
    animDurationSec: clamp(Number(raw.animDurationSec) || 0.65, 0.15, 2.2),
    sheenEnabled: raw.sheenEnabled !== false,
    timingMode: validTiming(raw.timingMode),
    startSec: Math.max(0, Number.isFinite(Number(raw.startSec)) ? Number(raw.startSec) : 0.5),
    durationSec: clamp(Number(raw.durationSec) || 6.5, 0.5, 3600),
    cues
  };
}

export function resolveIntroCardWindows(style, timedLines, totalDurationSec = 0) {
  if (!style?.showIntroCard) return [];
  const cfg = normalizeIntroCardConfig(style);
  const hasAnyCueText = cfg.timingMode === "multi" && cfg.cues.some((c) => Boolean(c.title || c.subtitle));
  const hasAnyText = Boolean(cfg.title || cfg.subtitle || cfg.author || cfg.channelLine || hasAnyCueText);
  if (!hasAnyText) return [];

  const validLines = Array.isArray(timedLines)
    ? timedLines.filter((l) => l && l.hasTiming !== false && Number.isFinite(Number(l.startTime)))
    : [];
  const inferredDur = Math.max(
    Number(totalDurationSec) || 0,
    validLines.length > 0 ? (Number(validLines[validLines.length - 1]?.endTime) || Number(validLines[validLines.length - 1]?.startTime) || 0) + 8 : 0
  );

  const computeAutoIntro = () => {
    const firstStart = validLines.length > 0 ? Number(validLines[0].startTime) : 8.5;
    if (firstStart < 1.8) return null;
    const startT = Math.min(0.65, Math.max(0.25, firstStart * 0.08));
    const maxAllowedEnd = Math.max(startT + 1.8, firstStart - 0.55);
    const endT = Math.min(startT + Math.max(3.6, cfg.durationSec), maxAllowedEnd);
    if (endT - startT < 1.2) return null;
    return { startT, endT, label: "Đầu bài", cfg };
  };

  if (cfg.timingMode === "custom") {
    const startT = Math.max(0, cfg.startSec);
    const endT = startT + Math.max(0.5, cfg.durationSec);
    return [{ startT, endT, label: "Mốc tùy chỉnh", cfg }];
  }

  if (cfg.timingMode === "multi") {
    const src = cfg.cues.length > 0
      ? cfg.cues
      : [{ startSec: cfg.startSec, durationSec: cfg.durationSec, title: "", subtitle: "" }];
    return src
      .map((c, idx) => {
        const startT = Math.max(0, Number(c.startSec) || 0);
        const dur = Math.max(1.2, Number(c.durationSec) || cfg.durationSec);
        return {
          startT,
          endT: startT + dur,
          label: `Mốc ${idx + 1}`,
          titleOverride: c.title || "",
          subtitleOverride: c.subtitle || "",
          cfg
        };
      })
      .sort((a, b) => a.startT - b.startT);
  }

  const out = [];
  const autoIntro = computeAutoIntro();
  if (autoIntro) out.push(autoIntro);

  if (cfg.timingMode === "intro-and-interlude") {
    let bestGap = null;
    for (let i = 0; i < validLines.length - 1; i++) {
      const prevEnd = Number(validLines[i]?.endTime);
      const nextStart = Number(validLines[i + 1]?.startTime);
      if (!Number.isFinite(prevEnd) || !Number.isFinite(nextStart)) continue;
      const gap = nextStart - prevEnd;
      if (gap < 5.5) continue;
      if (!bestGap || gap > bestGap.gap) {
        bestGap = { prevEnd, nextStart, gap };
      }
    }
    if (bestGap) {
      const startT = bestGap.prevEnd + Math.min(2.2, bestGap.gap * 0.18);
      const endT = Math.min(startT + cfg.durationSec, bestGap.nextStart - 0.75);
      if (endT - startT >= 1.5) {
        out.push({ startT, endT, label: "Nhạc dạo giữa", cfg });
      }
    } else if (inferredDur > 24) {
      const startT = Math.round(inferredDur * 0.48 * 10) / 10;
      out.push({ startT, endT: startT + cfg.durationSec, label: "Giữa bài", cfg });
    }
  } else if (cfg.timingMode === "intro-and-outro") {
    const lastEnd = validLines.length > 0
      ? Number(validLines[validLines.length - 1]?.endTime || validLines[validLines.length - 1]?.startTime || 0)
      : 0;
    const startT = lastEnd > 5
      ? lastEnd + 1.0
      : (inferredDur > cfg.durationSec + 8 ? inferredDur - cfg.durationSec - 1.5 : 0);
    if (startT > 5) {
      const maxEnd = inferredDur > startT + 2.2 ? inferredDur - 0.4 : startT + cfg.durationSec;
      const endT = Math.min(startT + cfg.durationSec, Math.max(startT + 2.0, maxEnd));
      out.push({ startT, endT, label: "Cuối bài", cfg });
    }
  }

  return out.sort((a, b) => a.startT - b.startT);
}

export function resolveIntroCardWindow(style, timedLines, tSec = null, totalDurationSec = 0) {
  const wins = resolveIntroCardWindows(style, timedLines, totalDurationSec);
  if (wins.length === 0) return null;
  if (typeof tSec === "number" && Number.isFinite(tSec)) {
    return wins.find((w) => tSec >= w.startT && tSec <= w.endT) || null;
  }
  return wins[0];
}

export function isIntroCardActiveAt(style, timedLines, tSec, totalDurationSec = 0) {
  return Boolean(resolveIntroCardWindow(style, timedLines, tSec, totalDurationSec));
}

function slantRectPath(ctx, x, y, w, h, skewPx) {
  ctx.beginPath();
  ctx.moveTo(x + skewPx, y);
  ctx.lineTo(x + w + skewPx, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function chamferRectPath(ctx, x, y, w, h, cutTL, cutTR = cutTL, cutBR = cutTL, cutBL = cutTL) {
  const c1 = Math.max(0, Math.min(cutTL, w * 0.45, h * 0.48));
  const c2 = Math.max(0, Math.min(cutTR, w * 0.45, h * 0.48));
  const c3 = Math.max(0, Math.min(cutBR, w * 0.45, h * 0.48));
  const c4 = Math.max(0, Math.min(cutBL, w * 0.45, h * 0.48));
  ctx.beginPath();
  ctx.moveTo(x + c1, y);
  ctx.lineTo(x + w - c2, y);
  ctx.lineTo(x + w, y + c2);
  ctx.lineTo(x + w, y + h - c3);
  ctx.lineTo(x + w - c3, y + h);
  ctx.lineTo(x + c4, y + h);
  ctx.lineTo(x, y + h - c4);
  ctx.lineTo(x, y + c1);
  ctx.closePath();
}

function resolveFontStyleFlags(mode, defWeight, defItalic) {
  if (mode === "regular") return { weight: 400, italic: false };
  if (mode === "bold") return { weight: Math.max(900, defWeight || 900), italic: false };
  if (mode === "italic") return { weight: 400, italic: true };
  if (mode === "bold-italic") return { weight: Math.max(900, defWeight || 900), italic: true };
  return { weight: defWeight, italic: defItalic };
}

function fitTextFontRaw(ctx, text, weight, italic, basePxAt100, minPx, fontStack, maxWidth, letterSpacingPx = 0, userScale = 1) {
  const safeScale = clamp(Number(userScale) || 1, 0.5, 2.2);
  const styleStr = italic ? "italic " : "";
  const hasLS = "letterSpacing" in ctx;
  const setLS = (ls) => {
    if (hasLS) {
      ctx.letterSpacing = Math.abs(ls) > 0.05 ? `${ls.toFixed(2)}px` : "0px";
    }
  };

  setLS(letterSpacingPx);
  const desiredPx = Math.max(Math.round(minPx * Math.min(1, safeScale)), Math.round(basePxAt100 * safeScale));
  ctx.font = `${styleStr}${weight} ${desiredPx}px ${fontStack}`;
  let tw = ctx.measureText(text).width;

  if (tw <= maxWidth || maxWidth <= 20) {
    return { px: desiredPx, tw, scaleX: 1 };
  }

  // Compute the natural 100% fitted height without extra letterSpacing distortion so that
  // dragging Title Size (e.g. 100% -> 135% -> 165%) or Letter Spacing ALWAYS produces a clear,
  // responsive broadcast typography change even on 60+ character Liên Khúc titles.
  setLS(0);
  const base100Px = Math.max(Math.round(minPx), Math.round(basePxAt100));
  ctx.font = `${styleStr}${weight} ${base100Px}px ${fontStack}`;
  const twBase0 = ctx.measureText(text).width;
  const fit100Px = twBase0 > maxWidth
    ? Math.max(Math.round(minPx), Math.floor(base100Px * (maxWidth / twBase0)))
    : base100Px;

  setLS(letterSpacingPx);
  let px = Math.max(Math.round(minPx * 0.78), Math.round(fit100Px * safeScale));
  ctx.font = `${styleStr}${weight} ${px}px ${fontStack}`;
  tw = ctx.measureText(text).width;

  let scaleX = 1;
  if (tw > maxWidth) {
    const minCompressX = safeScale > 1.02 || Math.abs(letterSpacingPx) > 0.2 ? 0.52 : 0.78;
    const neededX = maxWidth / tw;
    if (neededX >= minCompressX) {
      scaleX = neededX;
    } else {
      scaleX = minCompressX;
      px = Math.max(Math.round(minPx * 0.72), Math.floor(px * (neededX / minCompressX)));
      ctx.font = `${styleStr}${weight} ${px}px ${fontStack}`;
      tw = ctx.measureText(text).width;
      scaleX = tw > maxWidth ? Math.max(0.45, maxWidth / tw) : 1;
    }
  }
  return { px, tw, scaleX };
}

function withScaleX(ctx, x, y, scaleX, drawFn) {
  if (Math.abs((scaleX || 1) - 1) <= 0.004) {
    drawFn(x, y);
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scaleX, 1);
  drawFn(0, 0);
  ctx.restore();
}

function drawSheenOverlay(ctx, x, y, w, h, elapsedSec, enabled, skewPx = 0) {
  if (!enabled) return;
  const cycle = 2.7;
  const phase = (elapsedSec % cycle) / cycle;
  if (phase > 0.42) return;
  const p = easeInOutQuad(phase / 0.42);
  const sweepX = x - w * 0.25 + p * (w * 1.55);
  const bandW = Math.max(24, w * 0.14);
  ctx.save();
  if (skewPx !== 0) slantRectPath(ctx, x, y, w, h, skewPx);
  else {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
  }
  ctx.clip();
  const g = ctx.createLinearGradient(sweepX - bandW, y, sweepX + bandW, y + h * 0.45);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.45, "rgba(255,255,255,0.22)");
  g.addColorStop(0.55, "rgba(255,255,255,0.28)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(sweepX - bandW * 1.4, y - 4, bandW * 2.8, h + 8);
  ctx.restore();
}

const _browserIntroLogoCache = new Map();

function getBrowserIntroLogoImage(logoPath) {
  const clean = String(logoPath || "").trim();
  if (!clean || typeof window === "undefined" || typeof window.Image !== "function") return null;
  const cached = _browserIntroLogoCache.get(clean);
  if (cached) {
    return cached.ready ? cached.img : null;
  }
  const entry = { img: null, ready: false };
  _browserIntroLogoCache.set(clean, entry);
  try {
    const img = new window.Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (img.naturalWidth > 0 || img.width > 0) {
        entry.img = img;
        entry.ready = true;
        try {
          window.dispatchEvent(new CustomEvent("karastudio:introLogoLoaded", { detail: { path: clean } }));
        } catch {
          // Ignore
        }
      }
    };
    img.onerror = () => {
      _browserIntroLogoCache.delete(clean);
    };
    const apiBase = "http://127.0.0.1:3008";
    img.src = `${apiBase}/api/media/stream?path=${encodeURIComponent(clean)}`;
  } catch {
    entry.img = null;
    entry.ready = false;
  }
  return null;
}

function drawLogoOrMonogram(ctx, cx, cy, size, logoImg, badgeTitle, accentColor, textColor, fontStack) {
  const r = size * 0.46;
  if (logoImg && logoImg.complete !== false && (logoImg.width > 0 || logoImg.naturalWidth > 0)) {
    const iw = logoImg.naturalWidth || logoImg.width;
    const ih = logoImg.naturalHeight || logoImg.height;
    const diam = r * 2;
    const scaleCover = Math.max(diam / Math.max(1, iw), diam / Math.max(1, ih));
    const dw = iw * scaleCover;
    const dh = ih * scaleCover;
    ctx.save();
    // Circular drop shadow & neutral dark backing for transparent PNGs
    ctx.shadowColor = "rgba(0,0,0,0.55)";
    ctx.shadowBlur = size * 0.14;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15, 18, 24, 0.78)";
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;

    // Strictly clip uploaded logo to a circle matching the cover emblem format
    let drawn = false;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    try {
      ctx.drawImage(logoImg, cx - dw * 0.5, cy - dh * 0.5, dw, dh);
      drawn = true;
    } catch {
      drawn = false;
    }
    ctx.restore();

    if (drawn) {
      // Metallic accent ring matching the cover template border
      const ringGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
      ringGrad.addColorStop(0, shadeHex(accentColor, 48));
      ringGrad.addColorStop(0.5, accentColor);
      ringGrad.addColorStop(1, shadeHex(accentColor, -38));
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(2, size * 0.075);
      ctx.strokeStyle = ringGrad;
      ctx.stroke();
      ctx.restore();
      return;
    }
    ctx.restore();
  }
  // Crisp broadcast circular monogram badge
  const words = String(badgeTitle || "KS").trim().split(/\s+/).filter(Boolean);
  const initials = words.length >= 2
    ? (words[0][0] + words[1][0]).toUpperCase()
    : String(badgeTitle || "KS").slice(0, 2).toUpperCase();
  ctx.save();
  const ringGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  ringGrad.addColorStop(0, shadeHex(accentColor, 48));
  ringGrad.addColorStop(0.5, accentColor);
  ringGrad.addColorStop(1, shadeHex(accentColor, -38));
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(15, 18, 24, 0.72)";
  ctx.fill();
  ctx.lineWidth = Math.max(2, size * 0.075);
  ctx.strokeStyle = ringGrad;
  ctx.stroke();
  ctx.fillStyle = textColor || accentColor;
  if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
  ctx.font = `900 ${Math.round(r * 0.96)}px ${fontStack}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initials, cx, cy + r * 0.04);
  ctx.restore();
}

function computeMotionEnvelope(animType, p, dir, W, H, isExit) {
  // Returns { tx, ty, sx, sy, alpha, clipPct }
  const t = clamp(p, 0, 1);
  if (animType === "none") {
    return { tx: 0, ty: 0, sx: 1, sy: 1, alpha: 1, clipPct: 1 };
  }
  if (animType === "fade") {
    const a = easeOutCubic(t);
    return { tx: 0, ty: 0, sx: 1, sy: 1, alpha: a, clipPct: 1 };
  }
  if (animType === "slide-left") {
    const e = isExit ? easeInOutQuad(t) : easeOutQuint(t);
    const shift = (1 - e) * W * 0.42 * (isExit ? 1 : -1);
    return { tx: shift, ty: 0, sx: 1, sy: 1, alpha: clamp(t * 2.2, 0, 1), clipPct: 1 };
  }
  if (animType === "slide-split") {
    const e = isExit ? easeInOutQuad(t) : easeOutQuint(t);
    const shift = (1 - e) * W * 0.36 * dir;
    return { tx: shift, ty: 0, sx: 1, sy: 1, alpha: clamp(t * 2.4, 0, 1), clipPct: 1 };
  }
  if (animType === "slide-up") {
    const e = isExit ? easeInOutQuad(t) : easeOutQuint(t);
    const shiftY = (1 - e) * H * 0.14 * (isExit ? 0.8 : 1);
    return { tx: 0, ty: shiftY, sx: 1, sy: 1, alpha: clamp(t * 2.1, 0, 1), clipPct: 1 };
  }
  if (animType === "zoom-pop") {
    const e = isExit ? easeInOutQuad(t) : easeOutBack(t);
    const sc = isExit ? 0.82 + 0.18 * e : 0.72 + 0.28 * e;
    return { tx: 0, ty: 0, sx: sc, sy: sc, alpha: clamp(t * 2.3, 0, 1), clipPct: 1 };
  }
  if (animType === "wipe-diagonal") {
    const e = easeOutCubic(t);
    return { tx: (1 - e) * W * 0.04 * dir, ty: 0, sx: 1, sy: 1, alpha: clamp(t * 2.6, 0, 1), clipPct: e };
  }
  return { tx: 0, ty: 0, sx: 1, sy: 1, alpha: easeOutCubic(t), clipPct: 1 };
}

function resolveAutoAnimForTemplate(templateId, isExit) {
  switch (templateId) {
    case "organ-gold":
      return "slide-split";
    case "crimson-broadcast":
      return isExit ? "slide-split" : "wipe-diagonal";
    case "live-stage-led":
      return "slide-split";
    case "sport-slash":
      return "slide-split";
    case "remix-cyber-neon":
      return isExit ? "slide-split" : "wipe-diagonal";
    case "modern-glass":
      return isExit ? "fade" : "wipe-diagonal";
    case "basic-minimal":
      return isExit ? "fade" : "slide-up";
    case "bolero-gold-serif":
      return isExit ? "fade" : "zoom-pop";
    case "bolero-magenta":
      return "wipe-diagonal";
    case "emerald-vertical":
      return isExit ? "slide-left" : "wipe-diagonal";
    case "glass-3d-ruby":
      return "slide-up";
    case "classic-center":
    default:
      return "zoom-pop";
  }
}

function getTierProgress(phaseInfo, staggerFrac = 0) {
  const { isIn, isOut, pIn, pOut } = phaseInfo;
  if (isIn) {
    const span = Math.max(0.25, 1 - staggerFrac);
    return clamp((pIn - staggerFrac) / span, 0, 1);
  }
  if (isOut) {
    const span = Math.max(0.25, 1 - staggerFrac);
    return clamp((pOut - staggerFrac * 0.5) / span, 0, 1);
  }
  return 1;
}

function applyTierTransform(ctx, cx, cy, env) {
  if (env.tx !== 0 || env.ty !== 0) ctx.translate(env.tx, env.ty);
  if (env.sx !== 1 || env.sy !== 1) {
    ctx.translate(cx, cy);
    ctx.scale(env.sx, env.sy);
    ctx.translate(-cx, -cy);
  }
  ctx.globalAlpha *= clamp(env.alpha, 0, 1);
}

/**
 * Draw any of the 12 Broadcast Intro Title Templates onto Canvas 2D.
 * Works identically in Chromium Live Preview, Inspector Thumbnail Preview,
 * WebCodecs Export, and Node Skia GPU Export!
 */
export function drawIntroCardBanner(ctx, width, height, tSec, style, resolved, timedLines, opts = {}) {
  const previewPhase = typeof opts.previewElapsedSec === "number" ? opts.previewElapsedSec : null;
  const cfg = normalizeIntroCardConfig(style);
  let elapsed = 0;
  let remain = 3.0;
  let totalDur = 6.0;
  let activeWin = null;

  if (previewPhase !== null) {
    totalDur = Math.max(1.8, Number(opts.previewTotalSec) || cfg.durationSec || 5.2);
    elapsed = clamp(previewPhase, 0, totalDur);
    remain = Math.max(0, totalDur - elapsed);
  } else {
    activeWin = resolveIntroCardWindow(style, timedLines, tSec, Number(opts.durationSec) || 0);
    if (!activeWin) return false;
    totalDur = Math.max(0.8, activeWin.endT - activeWin.startT);
    elapsed = tSec - activeWin.startT;
    remain = activeWin.endT - tSec;
  }

  const animDur = Math.min(cfg.animDurationSec, totalDur * 0.38);
  const pIn = animDur > 0 ? clamp(elapsed / animDur, 0, 1) : 1;
  const pOut = animDur > 0 ? clamp(remain / animDur, 0, 1) : 1;
  const isIn = pIn < 0.999;
  const isOut = !isIn && pOut < 0.999;
  const phaseInfo = { isIn, isOut, pIn, pOut, elapsed, totalDur };

  const effAnimIn = cfg.animIn === "auto" ? resolveAutoAnimForTemplate(cfg.templateId, false) : cfg.animIn;
  const effAnimOut = cfg.animOut === "auto" ? resolveAutoAnimForTemplate(cfg.templateId, true) : cfg.animOut;
  const activeAnim = isOut ? effAnimOut : effAnimIn;

  const fmt = typeof opts.fmt === "function" ? opts.fmt : (s) => s;
  const tplDefaultFont = cfg.template?.defaultFont || "Roboto";
  const tplDefaultSubFont = cfg.template?.defaultSubFont || "Segoe UI";
  const rawFont = cfg.fontFamily || tplDefaultFont;
  const rawSubFont = cfg.subFontFamily || tplDefaultSubFont;
  const fontStack = `"${rawFont}", "Segoe UI", Arial, sans-serif`;
  const uiFontStack = `"${rawSubFont}", "Segoe UI", "Roboto", Arial, sans-serif`;
  const isLegacyFont = /^(vni-|vn|\.vn)/i.test(rawFont);
  const isLegacySubFont = /^(vni-|vn|\.vn)/i.test(rawSubFont);

  const fmtTitle = (s, defaultUpper = false) => {
    const rawStr = String(s || "");
    const cased = cfg.titleTextCase === "upper"
      ? rawStr.toUpperCase()
      : cfg.titleTextCase === "preserve"
        ? rawStr
        : (defaultUpper ? rawStr.toUpperCase() : rawStr);
    return isLegacyFont ? fmt(cased, rawFont) : cased;
  };
  const fmtSub = (s) => (isLegacySubFont ? fmt(String(s || ""), rawSubFont) : String(s || ""));

  const effTitleRaw = (activeWin && activeWin.titleOverride) ? activeWin.titleOverride : cfg.title;
  const effSubRaw = (activeWin && activeWin.subtitleOverride) ? activeWin.subtitleOverride : cfg.subtitle;
  const allEmpty = !effTitleRaw && !effSubRaw && !cfg.author && !cfg.channelLine;
  const useSampleText = Boolean(opts.isThumbnail || (opts.isPreview && allEmpty));
  const titleText = effTitleRaw || (useSampleText ? "Liên Khúc Con Đường Xưa Em Đi" : "");
  if (!titleText && !effSubRaw && !cfg.author && !cfg.channelLine) return false;

  const subText = effSubRaw || (useSampleText ? "Thể Loại : Nhạc Sống" : "");
  const authorText = cfg.author || (useSampleText ? "Sáng tác : Châu Kỳ" : "");
  const channelText = cfg.channelLine || String(style?.watermarkText || "").trim() || (useSampleText ? "KARAOKE NHẠC SỐNG HD" : "");
  const badgeTitle = cfg.badgeTitle || "KARAOKE";
  const badgeSub = cfg.badgeSubtitle || "";
  const explicitIntroLogo = cfg.logoImagePath
    ? (opts.introLogoImage || getBrowserIntroLogoImage(cfg.logoImagePath))
    : null;
  const logoImg = cfg.useWatermarkLogo
    ? (explicitIntroLogo || opts.introLogoImage || opts.watermarkImage || null)
    : null;

  const scale = (cfg.scalePct / 100) * (opts.isThumbnail ? 1.0 : 1.0);
  const titleScale = cfg.titleSizePct / 100;
  const subScale = cfg.subSizePct / 100;
  const strokeScale = clamp(cfg.titleStrokeScalePct / 100, 0, 3);
  const bgAlpha = cfg.bgOpacityPct / 100;
  const u = Math.min(width / 1280, height / 720) * scale;
  const offX = cfg.offsetX * (height / 540);
  const offY = cfg.offsetY * (height / 540);
  const titleTrackingPx = cfg.titleLetterSpacing * u;
  const lineGap = cfg.lineGapPx * u;
  const growH = Math.max(0, lineGap);
  const signedGapH = lineGap;
  const strokeAlphaGlobal = clamp(cfg.titleStrokeOpacityPct / 100, 0, 1);
  const strokeOuterGlobal = cfg.titleStrokeEnabled && strokeAlphaGlobal > 0.005 && cfg.titleStrokeOuterWidth > 0.05 ? cfg.titleStrokeOuterWidth * u : 0;
  const strokeExtraPadH = cfg.titleStrokeEnabled && strokeAlphaGlobal > 0.005
    ? Math.max(0, ((cfg.titleStrokeWidthPx !== null ? cfg.titleStrokeWidthPx * u : 3.6 * u * strokeScale) * 0.5 + strokeOuterGlobal) - 2.0 * u) * 1.8
    : 0;
  const sizeExtraTitleH = Math.max(0, (titleScale - 1) * 46) * u + strokeExtraPadH;
  const sizeExtraSubH = Math.max(0, (subScale - 1) * 24) * u;
  const sizeExtraH = sizeExtraTitleH + sizeExtraSubH;
  const hasExplicitLogo = Boolean(
    cfg.useWatermarkLogo && explicitIntroLogo && explicitIntroLogo.complete !== false && (explicitIntroLogo.width > 0 || explicitIntroLogo.naturalWidth > 0)
  );

  // Typography-aware wrappers used automatically by ALL 12 templates
  const fitTextFont = (c, text, weight, italic, basePxAt100, minPx, stack, maxWidth, userScale = 1) => {
    const isTitle = stack === fontStack;
    const styleMode = isTitle ? cfg.titleFontStyle : cfg.subFontStyle;
    const resolvedFlags = resolveFontStyleFlags(styleMode, weight, italic);
    return fitTextFontRaw(
      c,
      text,
      resolvedFlags.weight,
      resolvedFlags.italic,
      basePxAt100,
      minPx,
      stack,
      maxWidth,
      isTitle ? titleTrackingPx : 0,
      userScale
    );
  };
  const fitTitleFont = (c, text, weight, italic, basePxAt100, minPx, maxWidth) =>
    fitTextFont(c, text, weight, italic, basePxAt100, minPx, fontStack, maxWidth, titleScale);
  const fitSubFont = (c, text, weight, italic, basePxAt100, minPx, maxWidth, applySubScale = true) =>
    fitTextFont(c, text, weight, italic, basePxAt100, minPx, uiFontStack, maxWidth, applySubScale ? subScale : 1);
  const drawFittedFill = (c, text, x, y, fitInfo) => {
    withScaleX(c, x, y, fitInfo?.scaleX ?? 1, (dx, dy) => {
      c.fillText(text, dx, dy);
    });
  };
  const getEffectiveTitleStrokePad = (baseStrokeW) => {
    const strokeAlpha = clamp(cfg.titleStrokeOpacityPct / 100, 0, 1);
    const effBaseW = cfg.titleStrokeWidthPx !== null
      ? cfg.titleStrokeWidthPx * u
      : baseStrokeW * strokeScale;
    const hasStroke = cfg.titleStrokeEnabled && strokeAlpha > 0.005 && effBaseW > 0.05;
    if (!hasStroke) return 0;
    const outerW = cfg.titleStrokeOuterWidth > 0.05 ? cfg.titleStrokeOuterWidth * u : 0;
    return effBaseW * 0.5 + outerW;
  };
  const placeTitleVertically = (c, text, desiredY, fitInfo, baseStrokeW, minTopY, maxBotY = Infinity) => {
    const m = c.measureText(text || "Â");
    const pad = getEffectiveTitleStrokePad(baseStrokeW);
    const px = fitInfo?.px || 32 * u;
    const ascent = (Number.isFinite(m.actualBoundingBoxAscent) && m.actualBoundingBoxAscent > 0
      ? m.actualBoundingBoxAscent
      : px * 0.78) + pad;
    const descent = (Number.isFinite(m.actualBoundingBoxDescent) && m.actualBoundingBoxDescent > 0
      ? m.actualBoundingBoxDescent
      : px * 0.28) + pad;
    let y = Math.max(desiredY, minTopY + ascent);
    if (Number.isFinite(maxBotY)) {
      const avail = maxBotY - minTopY;
      if (ascent + descent >= avail) {
        y = minTopY + ascent + (avail - (ascent + descent)) * 0.5;
      } else {
        y = Math.min(y, maxBotY - descent);
      }
    }
    return { y, top: y - ascent, bottom: y + descent, ascent, descent };
  };
  const drawTitleWithStroke = (c, text, x, y, fitInfo, baseStrokeW, fillStyleOrFn, opts2 = {}) => {
    const strokeAlpha = clamp(cfg.titleStrokeOpacityPct / 100, 0, 1);
    const effBaseW = cfg.titleStrokeWidthPx !== null
      ? cfg.titleStrokeWidthPx * u
      : baseStrokeW * strokeScale;
    const hasStroke = cfg.titleStrokeEnabled && strokeAlpha > 0.005 && effBaseW > 0.05;
    const outerW = hasStroke && cfg.titleStrokeOuterWidth > 0.05 ? cfg.titleStrokeOuterWidth * u : 0;

    const customBlur = cfg.titleStrokeShadowBlur !== null ? cfg.titleStrokeShadowBlur * u : null;
    const customCol = cfg.titleStrokeShadowColor || null;
    const customOffY = cfg.titleStrokeShadowOffsetY !== null ? cfg.titleStrokeShadowOffsetY * u : null;

    const defShadowColor = opts2.shadowColor !== void 0 ? opts2.shadowColor : "rgba(0,0,0,0.75)";
    const defShadowBlur = opts2.shadowBlur !== void 0 ? opts2.shadowBlur : 6 * u;
    const defShadowOffY = opts2.shadowOffsetY !== void 0 ? opts2.shadowOffsetY : 2.5 * u;

    const finalShadowColor = customCol || defShadowColor;
    const finalShadowBlur = customBlur !== null ? customBlur : defShadowBlur;
    const finalShadowOffY = customOffY !== null ? customOffY : defShadowOffY;
    const hasShadow = Boolean(finalShadowColor && finalShadowColor !== "transparent" && (finalShadowBlur > 0.05 || Math.abs(finalShadowOffY) > 0.05));

    withScaleX(c, x, y, fitInfo?.scaleX ?? 1, (dx, dy) => {
      c.lineJoin = cfg.titleStrokeJoin || "round";
      c.miterLimit = 4;

      if (hasStroke) {
        c.shadowColor = hasShadow ? finalShadowColor : "transparent";
        c.shadowBlur = hasShadow ? finalShadowBlur : 0;
        c.shadowOffsetX = 0;
        c.shadowOffsetY = hasShadow ? finalShadowOffY : 0;

        if (outerW > 0.05) {
          c.lineWidth = Math.max(0.8, effBaseW + outerW * 2);
          c.strokeStyle = hexToRgba(cfg.titleStrokeOuterColor, strokeAlpha);
          c.strokeText(text, dx, dy);
          c.shadowColor = "transparent";
          c.shadowBlur = 0;
          c.shadowOffsetY = 0;
        }

        c.lineWidth = Math.max(0.8, effBaseW);
        c.strokeStyle = hexToRgba(cfg.titleStrokeColor, strokeAlpha);
        c.strokeText(text, dx, dy);

        if (opts2.fillGlowColor && customBlur === null && !customCol) {
          c.shadowColor = opts2.fillGlowColor;
          c.shadowBlur = opts2.fillGlowBlur !== void 0 ? opts2.fillGlowBlur : 10 * u;
          c.shadowOffsetY = 0;
        } else {
          c.shadowColor = "transparent";
          c.shadowBlur = 0;
          c.shadowOffsetY = 0;
        }
      } else {
        c.shadowColor = hasShadow ? finalShadowColor : "transparent";
        c.shadowBlur = hasShadow ? finalShadowBlur : 0;
        c.shadowOffsetX = 0;
        c.shadowOffsetY = hasShadow ? finalShadowOffY : 0;
      }

      c.fillStyle = typeof fillStyleOrFn === "function" ? fillStyleOrFn(dx, dy, fitInfo?.px || 32) : fillStyleOrFn;
      c.fillText(text, dx, dy);
    });
  };

  // Compute anchor Y based on position (bottom / center / top)
  const anchorY = cfg.position === "top"
    ? height * 0.22
    : cfg.position === "center"
      ? height * 0.50
      : height * 0.77;

  ctx.save();
  if (offX !== 0 || offY !== 0) ctx.translate(offX, offY);

  const tplId = cfg.templateId;

  // =========================================================================
  // TEMPLATE 1: ORGAN-GOLD ("Nhạc Sống Vàng Xanh" — Dual slanted bars + gold/cyan stripes)
  // =========================================================================
  if (tplId === "organ-gold") {
    const skew = 22 * u;
    const totalW = Math.min(width * 0.94, 1020 * u);
    const baseX = (width - totalW) * 0.5;
    const topH = Math.max(72 * u, 92 * u + sizeExtraH + signedGapH * 0.65);
    const botH = Math.max(36 * u, 44 * u + sizeExtraSubH * 0.35);
    const gapY = Math.max(2 * u, 10 * u + signedGapH * 0.35);
    const topY = anchorY - (topH + gapY + botH) * 0.5;
    const botY = topY + topH + gapY;

    const stripeW = 14 * u;
    const stripeGap = 5 * u;
    const logoW = 248 * u;
    const mainGap = 18 * u;
    const mainX = baseX + logoW + mainGap;
    const mainW = totalW - logoW - mainGap;

    // Tier 1: Top bar (Left logo badge + Right song title bar)
    const p1 = getTierProgress(phaseInfo, 0);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);
    ctx.save();
    applyTierTransform(ctx, width * 0.5, topY + topH * 0.5, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 30 * u, topY - 12 * u, (totalW + 80 * u) * env1.clipPct, topH + 24 * u);
      ctx.clip();
    }

    // Left Logo Parallelogram + Gold/Cyan edge stripes
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.55)";
    ctx.shadowBlur = 14 * u;
    ctx.shadowOffsetY = 4 * u;
    // Leftmost cyan + gold stripes
    slantRectPath(ctx, baseX, topY, stripeW, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor2, bgAlpha);
    ctx.fill();
    slantRectPath(ctx, baseX + stripeW + stripeGap, topY, stripeW * 1.15, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
    ctx.fill();

    // Logo dark slate box
    const lbX = baseX + stripeW * 2.15 + stripeGap * 2;
    const lbW = logoW - stripeW * 4.3 - stripeGap * 4;
    const lbGrad = ctx.createLinearGradient(lbX, topY, lbX + lbW, topY + topH);
    lbGrad.addColorStop(0, hexToRgba(shadeHex(cfg.primaryColor, -8), bgAlpha));
    lbGrad.addColorStop(0.5, hexToRgba(shadeHex(cfg.primaryColor, 18), bgAlpha));
    lbGrad.addColorStop(1, hexToRgba(shadeHex(cfg.primaryColor, -12), bgAlpha));
    slantRectPath(ctx, lbX, topY, lbW, topH, skew);
    ctx.fillStyle = lbGrad;
    ctx.fill();

    // Right stripes of logo box (gold + cyan)
    const lrX = lbX + lbW + stripeGap;
    slantRectPath(ctx, lrX, topY, stripeW * 1.15, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
    ctx.fill();
    slantRectPath(ctx, lrX + stripeW * 1.15 + stripeGap, topY, stripeW, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor2, bgAlpha);
    ctx.fill();
    ctx.restore();

    // Logo content inside dark box
    ctx.save();
    const logoCenterX = lbX + lbW * 0.5 + skew * 0.45;
    if (logoImg && (logoImg.width > 0 || logoImg.naturalWidth > 0)) {
      drawLogoOrMonogram(ctx, logoCenterX, topY + topH * 0.5, topH * 0.78, logoImg, badgeTitle, cfg.accentColor, cfg.accentColor, fontStack);
    } else {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const dispBadge = fmtSub(badgeTitle);
      const bf = fitSubFont(ctx, dispBadge, 900, true, 28 * u, 13 * u, lbW - 14 * u, false);
      ctx.fillStyle = cfg.accentColor;
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 4 * u;
      drawFittedFill(ctx, dispBadge, logoCenterX, topY + (badgeSub ? topH * 0.39 : topH * 0.52), bf);
      if (badgeSub) {
        const dispBadgeSub = fmtSub(badgeSub);
        const bsf = fitSubFont(ctx, dispBadgeSub, 600, true, 12 * u, 9 * u, lbW - 14 * u, false);
        ctx.fillStyle = "#E2E8F0";
        drawFittedFill(ctx, dispBadgeSub, logoCenterX, topY + topH * 0.72, bsf);
      }
    }
    ctx.restore();

    // Main Song Title Parallelogram Bar
    const rStripesW = stripeW * 2.15 + stripeGap * 2;
    const mbW = mainW - rStripesW;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.58)";
    ctx.shadowBlur = 16 * u;
    ctx.shadowOffsetY = 5 * u;
    const mGrad = ctx.createLinearGradient(mainX, topY, mainX + mbW, topY + topH);
    mGrad.addColorStop(0, hexToRgba(shadeHex(cfg.primaryColor, -6), bgAlpha));
    mGrad.addColorStop(0.45, hexToRgba(shadeHex(cfg.primaryColor, 26), bgAlpha));
    mGrad.addColorStop(1, hexToRgba(shadeHex(cfg.primaryColor, -10), bgAlpha));
    slantRectPath(ctx, mainX, topY, mbW, topH, skew);
    ctx.fillStyle = mGrad;
    ctx.fill();
    // Subtle top metallic rim
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = Math.max(1, 1.4 * u);
    ctx.stroke();

    // Right end gold + cyan stripes
    slantRectPath(ctx, mainX + mbW + stripeGap, topY, stripeW * 1.15, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
    ctx.fill();
    slantRectPath(ctx, mainX + mbW + stripeGap * 2 + stripeW * 1.15, topY, stripeW, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor2, bgAlpha);
    ctx.fill();
    ctx.restore();

    // Glossy sheen sweep
    drawSheenOverlay(ctx, mainX, topY, mbW, topH, elapsed, cfg.sheenEnabled, skew);

    // Song Title & Subtitle text
    const secondLine = [subText, authorText].filter(Boolean).join("  ·  ");
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const textLeft = mainX + skew + 22 * u;
    const textMaxW = mbW - skew - 30 * u;
    const dispTitle = fmtTitle(titleText);
    const fTitle = fitTitleFont(ctx, dispTitle, 800, false, 33 * u, 14 * u, textMaxW);
    const ogMidY = topY + topH * 0.52;
    const ogHalfSep = Math.max(11 * u, (16 * u + sizeExtraH * 0.38) + signedGapH * 0.45);
    const ogStrokeW = Math.max(1.5, 3.2 * u);
    const ogPlaced = placeTitleVertically(
      ctx,
      dispTitle,
      secondLine ? ogMidY - ogHalfSep : ogMidY,
      fTitle,
      ogStrokeW,
      topY + 9 * u,
      secondLine ? topY + topH - 29 * u : topY + topH - 8 * u
    );
    drawTitleWithStroke(ctx, dispTitle, textLeft, ogPlaced.y, fTitle, ogStrokeW, cfg.titleColor, {
      shadowColor: "rgba(0,0,0,0.85)",
      shadowBlur: 6 * u,
      shadowOffsetY: 2 * u
    });

    if (secondLine) {
      const dispSub = fmtSub(secondLine);
      const fSub = fitSubFont(ctx, dispSub, 700, true, 18.5 * u, 11 * u, textMaxW);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 4 * u;
      ctx.shadowOffsetY = 1.5 * u;
      ctx.fillStyle = cfg.subColor;
      const ogSubY = Math.min(topY + topH - 13 * u, Math.max(ogMidY + ogHalfSep, ogPlaced.bottom + 11 * u));
      drawFittedFill(ctx, dispSub, textLeft + 2 * u, ogSubY, fSub);
    }
    ctx.restore();
    ctx.restore();

    // Tier 2: Bottom Channel Ticker Parallelogram (staggered from right!)
    if (channelText) {
      const p2 = getTierProgress(phaseInfo, 0.22);
      const env2 = computeMotionEnvelope(activeAnim, p2, 1, width, height, isOut);
      ctx.save();
      applyTierTransform(ctx, width * 0.5, botY + botH * 0.5, env2);
      const bW = Math.min(totalW * 0.68, 690 * u);
      const bX = baseX + totalW - bW - 22 * u;
      if (env2.clipPct < 0.999) {
        ctx.beginPath();
        ctx.rect(bX - 24 * u, botY - 8 * u, (bW + 64 * u) * env2.clipPct, botH + 16 * u);
        ctx.clip();
      }
      const bSw = 11 * u;
      const bSg = 4 * u;
      const bInnerX = bX + bSw * 2.1 + bSg * 2;
      const bInnerW = bW - (bSw * 2.1 + bSg * 2) * 2;
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 12 * u;
      ctx.shadowOffsetY = 3 * u;
      // Left stripes
      slantRectPath(ctx, bX, botY, bSw, botH, skew * 0.65);
      ctx.fillStyle = hexToRgba(cfg.accentColor2, bgAlpha);
      ctx.fill();
      slantRectPath(ctx, bX + bSw + bSg, botY, bSw * 1.1, botH, skew * 0.65);
      ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
      ctx.fill();
      // Dark center bar
      const bGrad = ctx.createLinearGradient(bInnerX, botY, bInnerX + bInnerW, botY + botH);
      bGrad.addColorStop(0, hexToRgba(shadeHex(cfg.secondaryColor, -10), bgAlpha));
      bGrad.addColorStop(0.5, hexToRgba(shadeHex(cfg.secondaryColor, 18), bgAlpha));
      bGrad.addColorStop(1, hexToRgba(shadeHex(cfg.secondaryColor, -10), bgAlpha));
      slantRectPath(ctx, bInnerX, botY, bInnerW, botH, skew * 0.65);
      ctx.fillStyle = bGrad;
      ctx.fill();
      // Right stripes
      const brX = bInnerX + bInnerW + bSg;
      slantRectPath(ctx, brX, botY, bSw * 1.1, botH, skew * 0.65);
      ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
      ctx.fill();
      slantRectPath(ctx, brX + bSw * 1.1 + bSg, botY, bSw, botH, skew * 0.65);
      ctx.fillStyle = hexToRgba(cfg.accentColor2, bgAlpha);
      ctx.fill();
      ctx.restore();

      drawSheenOverlay(ctx, bInnerX, botY, bInnerW, botH, elapsed + 0.5, cfg.sheenEnabled, skew * 0.65);

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const chUpper = fmtSub(channelText.toUpperCase());
      const fCh = fitSubFont(ctx, chUpper, 800, true, 21 * u, 10 * u, bInnerW - 22 * u);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, chUpper, bInnerX + bInnerW * 0.5 + skew * 0.3, botY + botH * 0.53, fCh);
      ctx.restore();
      ctx.restore();
    }
  }

  // =========================================================================
  // TEMPLATE 2: CRIMSON-BROADCAST ("Đỏ Hoàng Kim" — Gold monogram + Glossy crimson dual band)
  // =========================================================================
  else if (tplId === "crimson-broadcast") {
    const totalW = Math.min(width * 0.96, 1140 * u);
    const baseX = (width - totalW) * 0.5;
    const topH = Math.max(82 * u, 106 * u + sizeExtraH + signedGapH * 0.65);
    const botH = Math.max(38 * u, 48 * u + sizeExtraSubH * 0.35);
    const gapY = Math.max(2 * u, 8 * u + signedGapH * 0.35);
    const topY = anchorY - (topH + gapY + botH) * 0.5;
    const botY = topY + topH + gapY;
    const skew = 28 * u;
    const logoW = 310 * u;

    // Tier 1: Top crimson + gold emblem band
    const p1 = getTierProgress(phaseInfo, 0);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);
    ctx.save();
    applyTierTransform(ctx, width * 0.5, topY + topH * 0.5, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 20 * u, topY - 12 * u, (totalW + 40 * u) * env1.clipPct, topH + 24 * u);
      ctx.clip();
    }

    // Left dark crimson logo panel
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.65)";
    ctx.shadowBlur = 18 * u;
    ctx.shadowOffsetY = 5 * u;
    ctx.beginPath();
    ctx.moveTo(baseX + skew, topY);
    ctx.lineTo(baseX + logoW + skew, topY);
    ctx.lineTo(baseX + logoW, topY + topH);
    ctx.lineTo(baseX, topY + topH);
    ctx.closePath();
    const leftGrad = ctx.createLinearGradient(baseX, topY, baseX + logoW, topY + topH);
    leftGrad.addColorStop(0, hexToRgba(shadeHex(cfg.secondaryColor, -15), bgAlpha));
    leftGrad.addColorStop(0.55, hexToRgba(cfg.secondaryColor, bgAlpha));
    leftGrad.addColorStop(1, hexToRgba(shadeHex(cfg.secondaryColor, -22), bgAlpha));
    ctx.fillStyle = leftGrad;
    ctx.fill();
    ctx.restore();

    // Right glossy crimson title panel
    const rightX = baseX + logoW + 10 * u;
    const rightW = totalW - logoW - 10 * u;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.65)";
    ctx.shadowBlur = 18 * u;
    ctx.shadowOffsetY = 5 * u;
    ctx.beginPath();
    ctx.moveTo(rightX + skew, topY);
    ctx.lineTo(rightX + rightW, topY);
    ctx.lineTo(rightX + rightW - skew * 0.7, topY + topH);
    ctx.lineTo(rightX, topY + topH);
    ctx.closePath();
    const rGrad = ctx.createLinearGradient(rightX, topY, rightX, topY + topH);
    rGrad.addColorStop(0, hexToRgba(shadeHex(cfg.primaryColor, 35), bgAlpha));
    rGrad.addColorStop(0.45, hexToRgba(cfg.primaryColor, bgAlpha));
    rGrad.addColorStop(1, hexToRgba(shadeHex(cfg.primaryColor, -42), bgAlpha));
    ctx.fillStyle = rGrad;
    ctx.fill();
    // Specular glass top half
    ctx.save();
    ctx.clip();
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(rightX, topY, rightW + skew, topH * 0.42);
    ctx.restore();
    ctx.restore();

    // Metallic Gold Diagonal Divider Slash between Logo and Title + Secondary Accent2 trim
    ctx.save();
    const divGrad = ctx.createLinearGradient(baseX + logoW, topY, baseX + logoW + 24 * u, topY + topH);
    divGrad.addColorStop(0, shadeHex(cfg.accentColor, 50));
    divGrad.addColorStop(0.5, cfg.accentColor);
    divGrad.addColorStop(1, shadeHex(cfg.accentColor, -35));
    slantRectPath(ctx, baseX + logoW - 4 * u, topY - 2 * u, 13 * u, topH + 4 * u, skew);
    ctx.fillStyle = divGrad;
    ctx.fill();
    // Secondary accent2 razor slash beside gold divider
    slantRectPath(ctx, baseX + logoW + 10 * u, topY, 4.5 * u, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor2, 0.92);
    ctx.fill();
    // Thin top & bottom metallic accent lines across whole top bar
    ctx.fillStyle = hexToRgba(cfg.accentColor, 0.85);
    ctx.fillRect(baseX + skew, topY, totalW - skew, Math.max(1.5, 2.2 * u));
    ctx.fillStyle = hexToRgba(cfg.accentColor2, 0.85);
    ctx.fillRect(baseX, topY + topH - Math.max(1.5, 2.2 * u), totalW - skew * 0.7, Math.max(1.5, 2.2 * u));
    ctx.restore();

    // Left Logo emblem + brand name
    const emblemSize = topH * 0.66;
    const emblemX = baseX + skew * 0.8 + emblemSize * 0.62;
    drawLogoOrMonogram(ctx, emblemX, topY + topH * 0.5, emblemSize, logoImg, badgeTitle, cfg.accentColor, cfg.accentColor, uiFontStack);
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const brandX = emblemX + emblemSize * 0.62;
    const brandMaxW = baseX + logoW - brandX - 6 * u;
    const dispBrand = fmtSub(badgeTitle.toUpperCase());
    const fBrand = fitSubFont(ctx, dispBrand, 900, false, 24 * u, 12 * u, brandMaxW, false);
    ctx.fillStyle = cfg.accentColor;
    ctx.shadowColor = "rgba(0,0,0,0.8)";
    ctx.shadowBlur = 4 * u;
    drawFittedFill(ctx, dispBrand, brandX, topY + (badgeSub ? topH * 0.39 : topH * 0.52), fBrand);
    if (badgeSub) {
      const dispBSub = fmtSub(badgeSub.toUpperCase());
      const fBSub = fitSubFont(ctx, dispBSub, 600, false, 10.5 * u, 8 * u, brandMaxW, false);
      ctx.fillStyle = "#F8FAFC";
      drawFittedFill(ctx, dispBSub, brandX, topY + topH * 0.71, fBSub);
    }
    ctx.restore();

    drawSheenOverlay(ctx, rightX, topY, rightW, topH, elapsed, cfg.sheenEnabled, skew * 0.5);

    // Right Song Title + Author/Sub
    const secondLine = [authorText, subText].filter(Boolean).join("  ·  ");
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tCx = rightX + rightW * 0.5 + skew * 0.12;
    const tMaxW = rightW - skew * 1.9 - 24 * u;
    const dispTitle = fmtTitle(titleText, true);
    const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 38 * u, 15 * u, tMaxW);
    const cbMidY = topY + topH * 0.52;
    const cbHalfSep = Math.max(12 * u, (17 * u + sizeExtraH * 0.38) + signedGapH * 0.45);
    const cbStrokeW = Math.max(1.5, 3.6 * u);
    const cbPlaced = placeTitleVertically(
      ctx,
      dispTitle,
      secondLine ? cbMidY - cbHalfSep : cbMidY,
      fTitle,
      cbStrokeW,
      topY + 13 * u,
      secondLine ? topY + topH - 31 * u : topY + topH - 11 * u
    );
    drawTitleWithStroke(ctx, dispTitle, tCx, cbPlaced.y, fTitle, cbStrokeW, cfg.titleColor, {
      shadowColor: "rgba(0,0,0,0.82)",
      shadowBlur: 7 * u,
      shadowOffsetY: 2.5 * u
    });

    if (secondLine) {
      const dispSub = fmtSub(secondLine);
      const fSub = fitSubFont(ctx, dispSub, 700, false, 18.5 * u, 10 * u, tMaxW);
      ctx.shadowColor = "rgba(0,0,0,0.82)";
      ctx.shadowBlur = 4 * u;
      ctx.shadowOffsetY = 1.5 * u;
      ctx.fillStyle = cfg.subColor;
      const cbSubY = Math.min(topY + topH - 14 * u, Math.max(cbMidY + cbHalfSep, cbPlaced.bottom + 12 * u));
      drawFittedFill(ctx, dispSub, tCx, cbSubY, fSub);
    }
    ctx.restore();
    ctx.restore();

    // Tier 2: Bottom Channel Marquee Band
    if (channelText) {
      const p2 = getTierProgress(phaseInfo, 0.2);
      const env2 = computeMotionEnvelope(activeAnim, p2, 1, width, height, isOut);
      ctx.save();
      applyTierTransform(ctx, width * 0.5, botY + botH * 0.5, env2);
      const bW = totalW * 0.96;
      const bX = (width - bW) * 0.5;
      if (env2.clipPct < 0.999) {
        ctx.beginPath();
        ctx.rect(bX - 10 * u, botY - 6 * u, (bW + 20 * u) * env2.clipPct, botH + 12 * u);
        ctx.clip();
      }
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.6)";
      ctx.shadowBlur = 14 * u;
      ctx.shadowOffsetY = 4 * u;
      const bGrad = ctx.createLinearGradient(bX, botY, bX + bW, botY);
      bGrad.addColorStop(0, hexToRgba(shadeHex(cfg.secondaryColor, -20), bgAlpha * 0.88));
      bGrad.addColorStop(0.18, hexToRgba(cfg.secondaryColor, bgAlpha));
      bGrad.addColorStop(0.82, hexToRgba(cfg.secondaryColor, bgAlpha));
      bGrad.addColorStop(1, hexToRgba(shadeHex(cfg.secondaryColor, -20), bgAlpha * 0.88));
      slantRectPath(ctx, bX, botY, bW, botH, skew * 0.55);
      ctx.fillStyle = bGrad;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(cfg.accentColor2, 0.55);
      ctx.lineWidth = Math.max(1, 1.5 * u);
      ctx.stroke();
      ctx.restore();

      drawSheenOverlay(ctx, bX, botY, bW, botH, elapsed + 0.7, cfg.sheenEnabled, skew * 0.55);

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const chUpper = fmtSub(channelText.toUpperCase());
      const fCh = fitSubFont(ctx, chUpper, 800, false, 22 * u, 10 * u, bW - skew - 28 * u);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, chUpper, bX + bW * 0.5 + skew * 0.25, botY + botH * 0.53, fCh);
      ctx.restore();
      ctx.restore();
    }
  }

  // =========================================================================
  // TEMPLATE 3: SPORT-SLASH ("Gạch Chéo Đỏ Đen" — Jet-black bars + 4 crimson speed slashes)
  // =========================================================================
  else if (tplId === "sport-slash") {
    const skew = 22 * u;
    const totalW = Math.min(width * 0.94, 960 * u);
    const baseX = (width - totalW) * 0.5;
    const topH = Math.max(48 * u, 60 * u + sizeExtraTitleH);
    const botH = Math.max(42 * u, 54 * u + sizeExtraSubH);
    const hasSubOrAuthor = Boolean(subText || authorText);
    const showChannelStrip = Boolean(channelText && hasSubOrAuthor);
    const chanH = showChannelStrip ? Math.max(22 * u, 26 * u + sizeExtraSubH * 0.25) : 0;
    const gapY = Math.max(2 * u, 12 * u + signedGapH);
    const chanGap = showChannelStrip ? Math.max(2 * u, 6 * u + signedGapH * 0.25) : 0;
    const topY = anchorY - (topH + gapY + botH + chanGap + chanH) * 0.5;
    const botY = topY + topH + gapY;
    const logoW = 215 * u;
    const slashW = 12 * u;
    const slashGap = 7 * u;

    // Tier 1: Top bar (Left brand + Red divider + Black Title bar + 4 red speed slashes on right)
    const p1 = getTierProgress(phaseInfo, 0);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);
    ctx.save();
    applyTierTransform(ctx, width * 0.5, topY + topH * 0.5, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 30 * u, topY - 12 * u, (totalW + 80 * u) * env1.clipPct, topH + 24 * u);
      ctx.clip();
    }

    // Left Logo badge
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.62)";
    ctx.shadowBlur = 14 * u;
    ctx.shadowOffsetY = 4 * u;
    slantRectPath(ctx, baseX, topY, logoW, topH, skew);
    const lGrad = ctx.createLinearGradient(baseX, topY, baseX, topY + topH);
    lGrad.addColorStop(0, hexToRgba(shadeHex(cfg.primaryColor, 18), bgAlpha));
    lGrad.addColorStop(1, hexToRgba(shadeHex(cfg.primaryColor, -8), bgAlpha));
    ctx.fillStyle = lGrad;
    ctx.fill();
    // Crimson slash right next to logo
    slantRectPath(ctx, baseX + logoW - 6 * u, topY, 18 * u, topH, skew);
    ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
    ctx.fill();

    // Main title bar
    const mX = baseX + logoW + 18 * u;
    const slashesBlockW = 4 * (slashW + slashGap);
    const mW = totalW - logoW - 18 * u - slashesBlockW;
    slantRectPath(ctx, mX, topY, mW, topH, skew);
    const mGrad = ctx.createLinearGradient(mX, topY, mX, topY + topH);
    mGrad.addColorStop(0, hexToRgba(shadeHex(cfg.primaryColor, 20), bgAlpha));
    mGrad.addColorStop(0.5, hexToRgba(cfg.primaryColor, bgAlpha));
    mGrad.addColorStop(1, hexToRgba(shadeHex(cfg.primaryColor, -10), bgAlpha));
    ctx.fillStyle = mGrad;
    ctx.fill();

    // 4 staggered crimson speed slashes on right!
    for (let i = 0; i < 4; i++) {
      const sp = isIn ? clamp((p1 - 0.25 - i * 0.1) / 0.35, 0, 1) : 1;
      if (sp <= 0.01) continue;
      ctx.save();
      ctx.globalAlpha *= easeOutCubic(sp);
      const sx = mX + mW + slashGap + i * (slashW + slashGap);
      slantRectPath(ctx, sx, topY, slashW, topH, skew);
      ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    drawSheenOverlay(ctx, mX, topY, mW, topH, elapsed, cfg.sheenEnabled, skew);

    // Logo / Brand text inside left badge
    ctx.save();
    const lCx = baseX + logoW * 0.5 + skew * 0.35;
    if (logoImg && (logoImg.width > 0 || logoImg.naturalWidth > 0)) {
      drawLogoOrMonogram(ctx, lCx, topY + topH * 0.5, topH * 0.75, logoImg, badgeTitle, cfg.accentColor, "#FFFFFF", uiFontStack);
    } else {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const dispBadge = fmtSub(badgeTitle.toUpperCase());
      const fB = fitSubFont(ctx, dispBadge, 900, true, 22 * u, 11 * u, logoW - 22 * u, false);
      ctx.fillStyle = cfg.accentColor2 || "#FFFFFF";
      drawFittedFill(ctx, dispBadge, lCx, topY + (badgeSub ? topH * 0.38 : topH * 0.52), fB);
      if (badgeSub) {
        const dispBSub = fmtSub(badgeSub.toUpperCase());
        const fBs = fitSubFont(ctx, dispBSub, 600, true, 10.5 * u, 8 * u, logoW - 22 * u, false);
        ctx.fillStyle = hexToRgba(cfg.accentColor2 || "#FFFFFF", 0.78);
        drawFittedFill(ctx, dispBSub, lCx, topY + topH * 0.74, fBs);
      }
    }
    ctx.restore();

    // Song title centered in top black bar
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const dispTitle = fmtTitle(titleText, true);
    const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 32 * u, 14 * u, mW - 26 * u);
    const ssStrokeW = Math.max(1.2, 2.6 * u);
    const ssPlaced = placeTitleVertically(ctx, dispTitle, topY + topH * 0.53, fTitle, ssStrokeW, topY + 7 * u, topY + topH - 7 * u);
    drawTitleWithStroke(ctx, dispTitle, mX + mW * 0.5 + skew * 0.4, ssPlaced.y, fTitle, ssStrokeW, cfg.titleColor, {
      shadowColor: "rgba(0,0,0,0.85)",
      shadowBlur: 5 * u,
      shadowOffsetY: 2 * u
    });
    ctx.restore();
    ctx.restore();

    // Tier 2: Bottom Artist / Author Bar (4 crimson speed slashes on LEFT + black bar + crimson end cap!)
    const botText = hasSubOrAuthor ? [subText, authorText].filter(Boolean).join("  ·  ") : channelText;
    if (botText) {
      const p2 = getTierProgress(phaseInfo, 0.22);
      const env2 = computeMotionEnvelope(activeAnim, p2, 1, width, height, isOut);
      ctx.save();
      applyTierTransform(ctx, width * 0.5, botY + botH * 0.5, env2);
      const bStartX = baseX + logoW * 0.72;
      const bTotalW = totalW - logoW * 0.52;
      if (env2.clipPct < 0.999) {
        ctx.beginPath();
        ctx.rect(bStartX - 24 * u, botY - 10 * u, (bTotalW + 64 * u) * env2.clipPct, botH + 20 * u);
        ctx.clip();
      }
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.62)";
      ctx.shadowBlur = 14 * u;
      ctx.shadowOffsetY = 4 * u;
      // 4 crimson speed slashes on LEFT
      for (let i = 0; i < 4; i++) {
        const sp = isIn ? clamp((p2 - 0.18 - i * 0.08) / 0.35, 0, 1) : 1;
        if (sp <= 0.01) continue;
        ctx.save();
        ctx.globalAlpha *= easeOutCubic(sp);
        slantRectPath(ctx, bStartX + i * (slashW + slashGap), botY, slashW, botH, skew * 0.9);
        ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
        ctx.fill();
        ctx.restore();
      }
      const bBarX = bStartX + 4 * (slashW + slashGap) + 4 * u;
      const bBarW = bTotalW - 4 * (slashW + slashGap) - 24 * u;
      slantRectPath(ctx, bBarX, botY, bBarW, botH, skew * 0.9);
      const bGrad = ctx.createLinearGradient(bBarX, botY, bBarX, botY + botH);
      bGrad.addColorStop(0, hexToRgba(shadeHex(cfg.secondaryColor, 18), bgAlpha));
      bGrad.addColorStop(1, hexToRgba(shadeHex(cfg.secondaryColor, -10), bgAlpha));
      ctx.fillStyle = bGrad;
      ctx.fill();
      // Single crimson slash end cap on right
      slantRectPath(ctx, bBarX + bBarW + 4 * u, botY, 15 * u, botH, skew * 0.9);
      ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
      ctx.fill();
      ctx.restore();

      drawSheenOverlay(ctx, bBarX, botY, bBarW, botH, elapsed + 0.55, cfg.sheenEnabled, skew * 0.9);

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const upperBot = fmtSub(botText.toUpperCase());
      const fBot = fitSubFont(ctx, upperBot, 800, false, 26 * u, 12 * u, bBarW - 24 * u);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = hasSubOrAuthor ? cfg.subColor : cfg.channelColor;
      drawFittedFill(ctx, upperBot, bBarX + bBarW * 0.5 + skew * 0.4, botY + botH * 0.53, fBot);
      ctx.restore();
      ctx.restore();
    }

    // Tier 3 (when both subtitle/author AND channelLine are set): sleek slanted channel footer strip
    if (showChannelStrip) {
      const p3 = getTierProgress(phaseInfo, 0.3);
      const env3 = computeMotionEnvelope(activeAnim, p3, 1, width, height, isOut);
      const chY = botY + botH + chanGap;
      const chW = Math.min(totalW * 0.56, 480 * u);
      const chX = baseX + totalW - chW - 18 * u;
      ctx.save();
      applyTierTransform(ctx, chX + chW * 0.5, chY + chanH * 0.5, env3);
      if (env3.clipPct < 0.999) {
        ctx.beginPath();
        ctx.rect(chX - 14 * u, chY - 6 * u, (chW + 32 * u) * env3.clipPct, chanH + 12 * u);
        ctx.clip();
      }
      slantRectPath(ctx, chX, chY, 8 * u, chanH, skew * 0.45);
      ctx.fillStyle = hexToRgba(cfg.accentColor, bgAlpha);
      ctx.fill();
      slantRectPath(ctx, chX + 11 * u, chY, chW - 11 * u, chanH, skew * 0.45);
      ctx.fillStyle = hexToRgba(shadeHex(cfg.secondaryColor, -12), bgAlpha * 0.92);
      ctx.fill();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const chDisp = fmtSub(channelText.toUpperCase());
      const fCh = fitSubFont(ctx, chDisp, 700, false, 14.5 * u, 9 * u, chW - 28 * u);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 3 * u;
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, chDisp, chX + 11 * u + (chW - 11 * u) * 0.5 + skew * 0.2, chY + chanH * 0.52, fCh);
      ctx.restore();
    }
  }

  // =========================================================================
  // TEMPLATE 4: BOLERO-MAGENTA ("Hồng Tím Bolero" — Soft-fade magenta + frosted white ribbons)
  // =========================================================================
  else if (tplId === "bolero-magenta") {
    const ribbonW = Math.min(width * 0.92, 780 * u);
    const hasBadgeKicker = Boolean(badgeTitle);
    const topH = Math.max(88 * u, (hasBadgeKicker ? 124 : 108) * u + sizeExtraH + signedGapH * 0.7);
    const botH = Math.max(36 * u, 44 * u + sizeExtraSubH * 0.35);
    const gapBetween = Math.max(0, signedGapH * 0.25);
    const topY = anchorY - (topH + gapBetween + botH) * 0.5;
    const botY = topY + topH + gapBetween;

    // Tier 1: Magenta-purple soft-fade ribbon anchored flush left
    const p1 = getTierProgress(phaseInfo, 0);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);
    ctx.save();
    applyTierTransform(ctx, ribbonW * 0.5, topY + topH * 0.5, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(0, topY - 12 * u, (ribbonW + 30 * u) * env1.clipPct, topH + 24 * u);
      ctx.clip();
    }
    const g1 = ctx.createLinearGradient(0, topY, ribbonW, topY);
    g1.addColorStop(0, hexToRgba(cfg.primaryColor, bgAlpha));
    g1.addColorStop(0.62, hexToRgba(shadeHex(cfg.primaryColor, -14), bgAlpha * 0.92));
    g1.addColorStop(0.86, hexToRgba(cfg.primaryColor, bgAlpha * 0.45));
    g1.addColorStop(1, hexToRgba(cfg.primaryColor, 0));
    ctx.fillStyle = g1;
    ctx.fillRect(0, topY, ribbonW, topH);

    // Left vertical accent pillar + luminous top highlight line (accentColor)
    ctx.fillStyle = hexToRgba(cfg.accentColor, Math.max(0.75, bgAlpha));
    ctx.fillRect(0, topY, 6 * u, topH);
    const edgeG = ctx.createLinearGradient(0, topY, ribbonW * 0.85, topY);
    edgeG.addColorStop(0, hexToRgba(cfg.accentColor, 0.9));
    edgeG.addColorStop(0.55, "rgba(255,255,255,0.45)");
    edgeG.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = edgeG;
    ctx.fillRect(0, topY, ribbonW * 0.85, Math.max(1.5, 2.4 * u));

    // Bottom divider hairline accent (accentColor2)
    const botEdgeG = ctx.createLinearGradient(0, topY + topH, ribbonW * 0.88, topY + topH);
    botEdgeG.addColorStop(0, hexToRgba(cfg.accentColor2, 0.95));
    botEdgeG.addColorStop(0.68, hexToRgba(cfg.accentColor2, 0.55));
    botEdgeG.addColorStop(1, hexToRgba(cfg.accentColor2, 0));
    ctx.fillStyle = botEdgeG;
    ctx.fillRect(0, topY + topH - Math.max(1.5, 2.5 * u), ribbonW * 0.88, Math.max(1.5, 2.5 * u));

    drawSheenOverlay(ctx, 0, topY, ribbonW * 0.88, topH, elapsed, cfg.sheenEnabled, 0);

    // Optional explicit circular cover logo on the left
    let padX = Math.max(24 * u, width * 0.032);
    if (hasExplicitLogo) {
      const emSz = Math.min(topH * 0.72, 68 * u);
      drawLogoOrMonogram(ctx, padX + emSz * 0.45, topY + topH * 0.5, emSz, explicitIntroLogo, badgeTitle, cfg.accentColor, cfg.titleColor, uiFontStack);
      padX += emSz + 14 * u;
    }

    // Title (royal blue + thick crisp white outline) + Author/Sub (white)
    const maxW = Math.max(120 * u, ribbonW * 0.88 - padX);
    const secondLine = [authorText, subText].filter(Boolean).join("  ·  ");
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    if (hasBadgeKicker) {
      const dispBadge = fmtSub(badgeTitle.toUpperCase());
      const fBg = fitSubFont(ctx, dispBadge, 800, false, 11.5 * u, 8.5 * u, maxW * 0.45, false);
      const pw = Math.min(maxW * 0.5, fBg.tw * fBg.scaleX + 14 * u);
      const ph = 16.5 * u;
      const py = topY + 14 * u;
      roundedRectPath(ctx, padX, py - ph * 0.5, pw, ph, ph * 0.5);
      ctx.fillStyle = hexToRgba(cfg.accentColor, 0.28);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(cfg.accentColor, 0.72);
      ctx.lineWidth = Math.max(0.8, 1 * u);
      ctx.stroke();
      ctx.fillStyle = "#FFFFFF";
      drawFittedFill(ctx, dispBadge, padX + 7 * u, py + 0.5 * u, fBg);
    }

    const dispTitle = fmtTitle(titleText);
    const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 42 * u, 16 * u, maxW);
    const bmMidY = topY + topH * (hasBadgeKicker ? 0.62 : 0.54);
    const bmHalfSep = Math.max(13 * u, (18.5 * u + sizeExtraH * 0.38) + signedGapH * 0.45);
    const bmStrokeW = Math.max(3, 7.5 * u);
    const bmMinTop = hasBadgeKicker ? topY + 29 * u : topY + 10 * u;
    const bmPlaced = placeTitleVertically(
      ctx,
      dispTitle,
      secondLine ? bmMidY - bmHalfSep : bmMidY,
      fTitle,
      bmStrokeW,
      bmMinTop,
      secondLine ? topY + topH - 34 * u : topY + topH - 10 * u
    );
    drawTitleWithStroke(ctx, dispTitle, padX, bmPlaced.y, fTitle, bmStrokeW, cfg.titleColor, {
      shadowColor: "rgba(0,0,0,0.42)",
      shadowBlur: 7 * u,
      shadowOffsetY: 2.5 * u
    });

    if (secondLine) {
      const dispSub = fmtSub(secondLine);
      const fSub = fitSubFont(ctx, dispSub, 800, false, 22 * u, 11 * u, maxW);
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.subColor;
      const bmSubY = Math.min(topY + topH - 15 * u, Math.max(bmMidY + bmHalfSep, bmPlaced.bottom + 14 * u));
      drawFittedFill(ctx, dispSub, padX + 2 * u, bmSubY, fSub);
    }
    ctx.restore();
    ctx.restore();

    // Tier 2: Frosted pearl-white lower ribbon fading right + crimson channel text
    if (channelText) {
      const p2 = getTierProgress(phaseInfo, 0.2);
      const env2 = computeMotionEnvelope(activeAnim, p2, -1, width, height, isOut);
      ctx.save();
      applyTierTransform(ctx, ribbonW * 0.5, botY + botH * 0.5, env2);
      const bW = ribbonW * 0.94;
      if (env2.clipPct < 0.999) {
        ctx.beginPath();
        ctx.rect(0, botY - 4 * u, (bW + 20 * u) * env2.clipPct, botH + 10 * u);
        ctx.clip();
      }
      const g2 = ctx.createLinearGradient(0, botY, bW, botY);
      g2.addColorStop(0, hexToRgba(cfg.secondaryColor, bgAlpha * 0.94));
      g2.addColorStop(0.62, hexToRgba(cfg.secondaryColor, bgAlpha * 0.78));
      g2.addColorStop(1, hexToRgba(cfg.secondaryColor, 0));
      ctx.fillStyle = g2;
      ctx.fillRect(0, botY, bW, botH);
      // Left matching accent2 tick
      ctx.fillStyle = hexToRgba(cfg.accentColor2, Math.max(0.75, bgAlpha));
      ctx.fillRect(0, botY, 6 * u, botH);

      ctx.save();
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const dispCh = fmtSub(channelText);
      const fCh = fitSubFont(ctx, dispCh, 900, false, 24 * u, 11 * u, Math.max(120 * u, bW * 0.85 - padX));
      ctx.shadowColor = "rgba(255,255,255,0.6)";
      ctx.shadowBlur = 3 * u;
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, dispCh, padX, botY + botH * 0.52, fCh);
      ctx.restore();
      ctx.restore();
    }
  }

  // =========================================================================
  // TEMPLATE 5: EMERALD-VERTICAL ("Xanh Lá KTV" — Vertical green KARAOKE pillar + 3 horizontal tiers)
  // =========================================================================
  else if (tplId === "emerald-vertical") {
    const totalW = Math.min(width * 0.95, 960 * u);
    const baseX = (width - totalW) * 0.5;
    const pillarW = hasExplicitLogo ? 56 * u : 44 * u;
    const tier1H = Math.max(58 * u, 78 * u + sizeExtraTitleH + signedGapH * 0.45);
    const tier2H = Math.max(44 * u, 62 * u + sizeExtraSubH + signedGapH * 0.75);
    const tier3H = Math.max(24 * u, 28 * u + sizeExtraSubH * 0.35);
    const tierGap = Math.max(0, signedGapH * 0.16);
    const totalH = tier1H + tier2H + tier3H + tierGap * 2;
    const topY = anchorY - totalH * 0.5;
    const barX = baseX + pillarW;
    const barW = totalW - pillarW;

    // Pillar animates cohesively with activeAnim (never stuck ignoring animIn/animOut)
    const pPillar = getTierProgress(phaseInfo, 0);
    const pillarEnv = computeMotionEnvelope(activeAnim, pPillar, -1, width, height, isOut);
    ctx.save();
    applyTierTransform(ctx, baseX + pillarW * 0.5, topY + totalH * 0.5, pillarEnv);
    if (activeAnim === "wipe-diagonal" && pillarEnv.clipPct < 0.999) {
      const pillarScaleY = isIn ? easeOutBack(clamp(pPillar * 1.4, 0, 1)) : isOut ? easeInOutQuad(pPillar) : 1;
      ctx.translate(baseX + pillarW * 0.5, topY + totalH * 0.5);
      ctx.scale(1, pillarScaleY);
      ctx.translate(-(baseX + pillarW * 0.5), -(topY + totalH * 0.5));
    }
    const pGrad = ctx.createLinearGradient(baseX, topY, baseX + pillarW, topY + totalH);
    pGrad.addColorStop(0, hexToRgba(shadeHex(cfg.accentColor, 20), bgAlpha));
    pGrad.addColorStop(1, hexToRgba(shadeHex(cfg.accentColor, -22), bgAlpha));
    ctx.fillStyle = pGrad;
    ctx.fillRect(baseX, topY, pillarW, totalH);
    if (hasExplicitLogo) {
      const emSz = Math.min(pillarW * 0.88, 46 * u);
      drawLogoOrMonogram(ctx, baseX + pillarW * 0.5, topY + emSz * 0.62, emSz, explicitIntroLogo, badgeTitle, "#FFFFFF", "#FFFFFF", uiFontStack);
      // Vertical rotated text below logo
      const remTop = topY + emSz * 1.15;
      const remH = Math.max(24 * u, topY + totalH - remTop - 6 * u);
      ctx.save();
      ctx.translate(baseX + pillarW * 0.52, remTop + remH * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const vText = fmtSub((badgeTitle || "KARAOKE").toUpperCase());
      const fV = fitSubFont(ctx, vText, 700, false, 16 * u, 9 * u, remH, false);
      ctx.fillStyle = "rgba(240, 253, 244, 0.92)";
      drawFittedFill(ctx, vText, 0, 0, fV);
      ctx.restore();
    } else {
      // Vertical rotated text "KARAOKE" (or badgeTitle)
      ctx.save();
      ctx.translate(baseX + pillarW * 0.52, topY + totalH * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const vText = fmtSub((badgeTitle || "KARAOKE").toUpperCase());
      const fV = fitSubFont(ctx, vText, 700, false, 20 * u, 10 * u, totalH - 16 * u, false);
      ctx.fillStyle = "rgba(240, 253, 244, 0.92)";
      drawFittedFill(ctx, vText, 0, 0, fV);
      ctx.restore();
    }
    ctx.restore();

    // Helper for the 3 staggered right-fading bands
    const drawBand = (bandY, bandH, colHex, stagger, alphaBoost = 1, drawContent) => {
      const pb = getTierProgress(phaseInfo, stagger);
      const env = computeMotionEnvelope(activeAnim, pb, -1, width, height, isOut);
      ctx.save();
      applyTierTransform(ctx, barX + barW * 0.5, bandY + bandH * 0.5, env);
      if (env.clipPct < 0.999) {
        ctx.beginPath();
        ctx.rect(barX, bandY - 4 * u, barW * env.clipPct, bandH + 8 * u);
        ctx.clip();
      }
      const g = ctx.createLinearGradient(barX, bandY, barX + barW, bandY);
      g.addColorStop(0, hexToRgba(colHex, bgAlpha * alphaBoost));
      g.addColorStop(0.78, hexToRgba(colHex, bgAlpha * 0.88 * alphaBoost));
      g.addColorStop(0.98, hexToRgba(colHex, 0));
      ctx.fillStyle = g;
      ctx.fillRect(barX, bandY, barW, bandH);
      drawContent(barX + 18 * u, bandY, barW * 0.92 - 22 * u, bandH);
      ctx.restore();
    };

    // Tier 1: Silver top band + Bold emerald uppercase title with customizable stroke
    drawBand(topY, tier1H, cfg.primaryColor, 0.1, 1, (tx, ty, maxW, h) => {
      drawSheenOverlay(ctx, barX, ty, barW * 0.9, h, elapsed, cfg.sheenEnabled, 0);
      ctx.save();
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const dispTitle = fmtTitle(titleText, true);
      const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 44 * u, 16 * u, maxW);
      const emStrokeW = Math.max(3, 8.5 * u);
      const emPlaced = placeTitleVertically(ctx, dispTitle, ty + h * 0.56, fTitle, emStrokeW, ty + 9 * u, ty + h - 8 * u);
      drawTitleWithStroke(ctx, dispTitle, tx, emPlaced.y, fTitle, emStrokeW, cfg.titleColor, {
        shadowColor: "rgba(0,0,0,0.45)",
        shadowBlur: 6 * u,
        shadowOffsetY: 2.5 * u
      });
      ctx.restore();
    });

    // Tier 2: Steel-grey middle band + Author & Artist lines
    drawBand(topY + tier1H + tierGap, tier2H, cfg.secondaryColor, 0.2, 0.96, (tx, ty, maxW, h) => {
      ctx.save();
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 3 * u;
      ctx.fillStyle = cfg.subColor;
      const lineA = authorText || subText;
      const lineB = authorText && subText ? subText : "";
      if (lineA && lineB) {
        const emMid = ty + h * 0.51;
        const emSep = Math.max(8 * u, 13.5 * u + sizeExtraSubH * 0.35 + signedGapH * 0.45);
        const dispA = fmtSub(lineA);
        const fA = fitSubFont(ctx, dispA, 800, false, 21 * u, 11 * u, maxW);
        drawFittedFill(ctx, dispA, tx, emMid - emSep, fA);
        const dispB = fmtSub(lineB);
        const fB = fitSubFont(ctx, dispB, 800, false, 21 * u, 11 * u, maxW);
        drawFittedFill(ctx, dispB, tx, emMid + emSep, fB);
      } else if (lineA) {
        const dispA = fmtSub(lineA);
        const fA = fitSubFont(ctx, dispA, 800, false, 23 * u, 11 * u, maxW);
        drawFittedFill(ctx, dispA, tx, ty + h * 0.52, fA);
      }
      ctx.restore();
    });

    // Tier 3: Jet-black bottom footer strip + Channel / Website credit
    drawBand(topY + tier1H + tier2H + tierGap * 2, tier3H, cfg.accentColor2 || "#0B0D10", 0.3, 1, (tx, ty, maxW, h) => {
      if (!channelText) return;
      ctx.save();
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const dispCh = fmtSub(channelText);
      const fCh = fitSubFont(ctx, dispCh, 600, false, 15.5 * u, 9 * u, maxW);
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, dispCh, tx, ty + h * 0.52, fCh);
      ctx.restore();
    });
  }

  // =========================================================================
  // TEMPLATE 6: GLASS-3D-RUBY ("Kính Mờ 3D Đỏ Xanh" — Frosted glass card + stepped border + 3D ruby/blue)
  // =========================================================================
  else if (tplId === "glass-3d-ruby") {
    const totalW = Math.min(width * 0.96, 1120 * u);
    const baseX = (width - totalW) * 0.5;
    const totalH = Math.max(142 * u, 174 * u + sizeExtraH + signedGapH * 0.8);
    const topY = anchorY - totalH * 0.5;
    const botStripH = Math.max(30 * u, 38 * u + sizeExtraSubH * 0.3);

    const p1 = getTierProgress(phaseInfo, 0);
    const env1 = computeMotionEnvelope(activeAnim, p1, 0, width, height, isOut);
    ctx.save();
    applyTierTransform(ctx, width * 0.5, topY + totalH * 0.5, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 10 * u, topY - 10 * u, (totalW + 20 * u) * env1.clipPct, totalH + 20 * u);
      ctx.clip();
    }

    // Translucent dark-glass main panel
    ctx.save();
    const gBg = ctx.createLinearGradient(baseX, topY, baseX + totalW, topY + totalH);
    gBg.addColorStop(0, hexToRgba(cfg.primaryColor, bgAlpha * 0.72));
    gBg.addColorStop(0.5, hexToRgba(shadeHex(cfg.primaryColor, 18), bgAlpha * 0.58));
    gBg.addColorStop(1, hexToRgba(cfg.primaryColor, bgAlpha * 0.68));
    ctx.fillStyle = gBg;
    ctx.fillRect(baseX, topY, totalW, totalH - botStripH);

    // Lower lighter frosted ivory/glass strip
    const gStrip = ctx.createLinearGradient(baseX, topY + totalH - botStripH, baseX + totalW, topY + totalH);
    gStrip.addColorStop(0, hexToRgba(cfg.secondaryColor, bgAlpha * 0.65));
    gStrip.addColorStop(0.65, hexToRgba(cfg.secondaryColor, bgAlpha * 0.52));
    gStrip.addColorStop(1, hexToRgba(cfg.primaryColor, bgAlpha * 0.58));
    ctx.fillStyle = gStrip;
    ctx.fillRect(baseX, topY + totalH - botStripH, totalW, botStripH);

    // Crisp glass outer hairline border
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = Math.max(1, 1.4 * u);
    ctx.strokeRect(baseX, topY, totalW, totalH);

    // Iconic stepped geometric framing line (accentColor -> accentColor2 gradient)
    const stepX = baseX + totalW * 0.76;
    const midY = topY + totalH - botStripH;
    const stepTopY = topY + totalH * 0.32;
    ctx.beginPath();
    ctx.moveTo(baseX + totalW * 0.11, topY + totalH);
    ctx.lineTo(baseX + totalW * 0.11, midY);
    ctx.lineTo(stepX, midY);
    ctx.lineTo(stepX, stepTopY);
    ctx.lineTo(baseX + totalW, stepTopY);
    ctx.strokeStyle = "rgba(0,0,0,0.68)";
    ctx.lineWidth = Math.max(2, 4.5 * u);
    ctx.stroke();
    const stepGrad = ctx.createLinearGradient(baseX + totalW * 0.11, midY, baseX + totalW, stepTopY);
    stepGrad.addColorStop(0, hexToRgba(cfg.accentColor, 0.92));
    stepGrad.addColorStop(0.6, hexToRgba(cfg.accentColor, 0.92));
    stepGrad.addColorStop(1, hexToRgba(cfg.accentColor2, 0.95));
    ctx.strokeStyle = stepGrad;
    ctx.lineWidth = Math.max(1.2, 2.1 * u);
    ctx.stroke();
    ctx.restore();

    drawSheenOverlay(ctx, baseX, topY, totalW, totalH, elapsed, cfg.sheenEnabled, 0);

    // Optional circular cover emblem in left glass bay (totalW * 0.11 width)
    if (hasExplicitLogo) {
      const emSz = Math.min(totalW * 0.088, (totalH - botStripH) * 0.76);
      drawLogoOrMonogram(ctx, baseX + totalW * 0.055, topY + (totalH - botStripH) * 0.5, emSz, explicitIntroLogo, badgeTitle, cfg.accentColor, cfg.accentColor, uiFontStack);
    }

    // Metallic badge title in top-right stepped pocket
    if (badgeTitle) {
      ctx.save();
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const dispBadge = fmtSub(badgeTitle.toUpperCase());
      const badgeMaxW = baseX + totalW - stepX - 18 * u;
      const fBg = fitSubFont(ctx, dispBadge, 800, false, 15 * u, 9 * u, badgeMaxW, false);
      ctx.shadowColor = "rgba(0,0,0,0.75)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.accentColor;
      drawFittedFill(ctx, dispBadge, baseX + totalW - 14 * u, (topY + stepTopY) * 0.5, fBg);
      ctx.restore();
    }

    const textLeft = baseX + totalW * 0.125;
    const textMaxW = totalW * 0.76;

    // Line 1: Tall bold 3D Ruby-Red Title with customizable stroke + bevel depth
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const dispTitle = fmtTitle(titleText, true);
    const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 50 * u, 18 * u, textMaxW * 0.86);
    const g3StrokeW = Math.max(3, 7 * u);
    const g3Placed = placeTitleVertically(
      ctx,
      dispTitle,
      topY + Math.max(36 * u, 46 * u + sizeExtraTitleH * 0.35),
      fTitle,
      g3StrokeW,
      topY + 13 * u,
      midY - (subText ? 39 * u : 11 * u)
    );
    const l1Y = g3Placed.y;
    drawTitleWithStroke(
      ctx,
      dispTitle,
      textLeft,
      l1Y,
      fTitle,
      g3StrokeW,
      (dx, dy, px) => {
        const rubyGrad = ctx.createLinearGradient(dx, dy - px * 0.5, dx, dy + px * 0.5);
        rubyGrad.addColorStop(0, shadeHex(cfg.titleColor, 55));
        rubyGrad.addColorStop(0.45, cfg.titleColor);
        rubyGrad.addColorStop(1, shadeHex(cfg.titleColor, -55));
        return rubyGrad;
      },
      {
        shadowColor: "rgba(0,0,0,0.65)",
        shadowBlur: 7 * u,
        shadowOffsetY: 3 * u
      }
    );

    // Line 2: Bold Cobalt-Blue Artist with crisp white outline
    const pLine2 = getTierProgress(phaseInfo, 0.14);
    if (subText) {
      ctx.save();
      ctx.globalAlpha *= easeOutCubic(pLine2);
      const dispSub = fmtSub(subText);
      const fSub = fitSubFont(ctx, dispSub, 900, false, 28 * u, 12 * u, textMaxW);
      const l2Y = Math.min(midY - 16 * u, Math.max(g3Placed.bottom + 18 * u, topY + 98 * u + sizeExtraH * 0.48 + signedGapH * 0.65));
      withScaleX(ctx, textLeft, l2Y, fSub.scaleX, (dx, dy) => {
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(2.5, 5.0 * u);
        ctx.strokeStyle = "#FFFFFF";
        ctx.shadowColor = "rgba(0,0,0,0.55)";
        ctx.shadowBlur = 4 * u;
        ctx.strokeText(dispSub, dx, dy);
        ctx.shadowBlur = 0;
        ctx.fillStyle = cfg.subColor;
        ctx.fillText(dispSub, dx, dy);
      });
      ctx.restore();
    }

    // Line 3: Bold White Author & Channel with crisp black outline inside the bottom glass strip
    const botLine = [authorText, channelText].filter(Boolean).join("  ·  ");
    const pLine3 = getTierProgress(phaseInfo, 0.24);
    if (botLine) {
      ctx.save();
      ctx.globalAlpha *= easeOutCubic(pLine3);
      const dispBot = fmtSub(botLine);
      const fBot = fitSubFont(ctx, dispBot, 800, false, 23 * u, 11 * u, textMaxW);
      const l3Y = topY + totalH - botStripH * 0.48;
      withScaleX(ctx, textLeft, l3Y, fBot.scaleX, (dx, dy) => {
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(2.2, 4.4 * u);
        ctx.strokeStyle = "#000000";
        ctx.shadowColor = "rgba(0,0,0,0.55)";
        ctx.shadowBlur = 4 * u;
        ctx.strokeText(dispBot, dx, dy);
        ctx.shadowBlur = 0;
        ctx.fillStyle = cfg.channelColor;
        ctx.fillText(dispBot, dx, dy);
      });
      ctx.restore();
    }
    ctx.restore();
    ctx.restore();
  }

  // =========================================================================
  // TEMPLATE 7: MODERN-GLASS ("Hiện Đại Tối Giản" — Sleek Apple/VEVO Frosted MV Lower-Third)
  // =========================================================================
  else if (tplId === "modern-glass") {
    const totalW = Math.min(width * 0.92, 860 * u);
    const totalH = Math.max(114 * u, 138 * u + sizeExtraH + signedGapH * 0.75);
    const baseX = Math.max(width * 0.04, (width - totalW) * 0.34);
    const topY = anchorY - totalH * 0.5;
    const p1 = getTierProgress(phaseInfo, 0);
    const p2 = getTierProgress(phaseInfo, 0.14);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);

    ctx.save();
    applyTierTransform(ctx, baseX + totalW * 0.5, anchorY, env1);

    // Animated left glowing accent pillar (draws vertically first)
    const barW = 7 * u;
    const barScaleY = isIn ? easeOutCubic(clamp(p1 * 1.45, 0, 1)) : isOut ? easeInOutQuad(p1) : 1;
    ctx.save();
    ctx.translate(baseX + barW * 0.5, topY + totalH * 0.5);
    ctx.scale(1, barScaleY);
    ctx.translate(-(baseX + barW * 0.5), -(topY + totalH * 0.5));
    const barGrad = ctx.createLinearGradient(baseX, topY, baseX, topY + totalH);
    barGrad.addColorStop(0, cfg.accentColor);
    barGrad.addColorStop(1, cfg.accentColor2);
    ctx.shadowColor = cfg.accentColor;
    ctx.shadowBlur = 14 * u;
    roundedRectPath(ctx, baseX, topY + 6 * u, barW, totalH - 12 * u, 4 * u);
    ctx.fillStyle = barGrad;
    ctx.fill();
    ctx.restore();

    // Main frosted obsidian glass card sliding/wiping right from the accent bar
    const cardX = baseX + barW + 10 * u;
    const cardW = totalW - barW - 10 * u;
    ctx.save();
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(cardX - 4 * u, topY - 12 * u, (cardW + 20 * u) * env1.clipPct, totalH + 24 * u);
      ctx.clip();
    }
    ctx.shadowColor = "rgba(0,0,0,0.52)";
    ctx.shadowBlur = 22 * u;
    ctx.shadowOffsetY = 8 * u;
    roundedRectPath(ctx, cardX, topY, cardW, totalH, 14 * u);
    const cardGrad = ctx.createLinearGradient(cardX, topY, cardX + cardW, topY + totalH);
    cardGrad.addColorStop(0, hexToRgba(cfg.primaryColor, bgAlpha * 0.94));
    cardGrad.addColorStop(0.55, hexToRgba(cfg.secondaryColor, bgAlpha * 0.88));
    cardGrad.addColorStop(1, hexToRgba(cfg.primaryColor, bgAlpha * 0.82));
    ctx.fillStyle = cardGrad;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Hairline glass specular rim + subtle inner gradient wash
    ctx.save();
    roundedRectPath(ctx, cardX, topY, cardW, totalH, 14 * u);
    ctx.clip();
    const topGlow = ctx.createLinearGradient(cardX, topY, cardX + cardW * 0.6, topY + totalH * 0.7);
    topGlow.addColorStop(0, hexToRgba(cfg.accentColor, 0.16));
    topGlow.addColorStop(0.5, hexToRgba(cfg.accentColor2, 0.08));
    topGlow.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = topGlow;
    ctx.fillRect(cardX, topY, cardW, totalH);
    drawSheenOverlay(ctx, cardX, topY, cardW, totalH, elapsed, cfg.sheenEnabled, 0);
    ctx.restore();

    roundedRectPath(ctx, cardX, topY, cardW, totalH, 14 * u);
    ctx.strokeStyle = "rgba(255,255,255,0.20)";
    ctx.lineWidth = Math.max(1, 1.3 * u);
    ctx.stroke();

    // Left glass emblem circle (custom PNG Logo or live animated 4-bar modern audio wave)
    const badgeR = 32 * u;
    const badgeCx = cardX + 24 * u + badgeR;
    const badgeCy = topY + totalH * 0.5;
    if (logoImg && (logoImg.width > 0 || logoImg.naturalWidth > 0)) {
      drawLogoOrMonogram(ctx, badgeCx, badgeCy, badgeR * 2.05, logoImg, badgeTitle, cfg.accentColor, cfg.titleColor, uiFontStack);
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.arc(badgeCx, badgeCy, badgeR, 0, Math.PI * 2);
      const discG = ctx.createLinearGradient(badgeCx - badgeR, badgeCy - badgeR, badgeCx + badgeR, badgeCy + badgeR);
      discG.addColorStop(0, hexToRgba(cfg.accentColor, 0.28));
      discG.addColorStop(1, hexToRgba(cfg.accentColor2, 0.28));
      ctx.fillStyle = discG;
      ctx.fill();
      ctx.strokeStyle = hexToRgba(cfg.accentColor, 0.75);
      ctx.lineWidth = Math.max(1.5, 2 * u);
      ctx.stroke();
      // 4 animated minimal equalizer bars
      const eqW = 5 * u;
      const eqGap = 4.5 * u;
      const eqStartX = badgeCx - (4 * eqW + 3 * eqGap) * 0.5;
      for (let i = 0; i < 4; i++) {
        const wave = 0.34 + 0.66 * Math.abs(Math.sin(elapsed * 5.2 + i * 1.15));
        const bh = Math.max(8 * u, badgeR * 1.05 * wave);
        roundedRectPath(ctx, eqStartX + i * (eqW + eqGap), badgeCy - bh * 0.5, eqW, bh, 2.5 * u);
        ctx.fillStyle = i % 2 === 0 ? cfg.accentColor : cfg.accentColor2;
        ctx.fill();
      }
      ctx.restore();
    }

    // Content column
    const textX = badgeCx + badgeR + 22 * u;
    const textMaxW = cardX + cardW - textX - 24 * u;
    ctx.save();
    ctx.globalAlpha *= easeOutCubic(p2);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    // Top micro-pill kicker + channel badge
    const kickerText = fmtSub(([badgeTitle || "NOW PLAYING", badgeSub].filter(Boolean).join(" · ")).toUpperCase());
    const fK = fitSubFont(ctx, kickerText, 700, false, 12.5 * u, 9 * u, textMaxW * 0.52);
    const kw = Math.min(textMaxW * 0.56, fK.tw * fK.scaleX + 18 * u);
    const kh = 21 * u;
    const ky = topY + 23 * u;
    roundedRectPath(ctx, textX, ky - kh * 0.5, kw, kh, kh * 0.5);
    ctx.fillStyle = hexToRgba(cfg.accentColor, 0.22);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(cfg.accentColor, 0.55);
    ctx.lineWidth = Math.max(1, 1.1 * u);
    ctx.stroke();
    ctx.fillStyle = cfg.accentColor;
    drawFittedFill(ctx, kickerText, textX + 9 * u, ky + 0.5 * u, fK);

    if (channelText) {
      const chX = textX + kw + 12 * u;
      const chMaxW = Math.max(40 * u, textX + textMaxW - chX);
      const dispCh = fmtSub(channelText);
      const fCh = fitSubFont(ctx, dispCh, 600, false, 13.5 * u, 9 * u, chMaxW);
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, dispCh, chX, ky + 0.5 * u, fCh);
    }

    // Main Song Title
    const secondLine = [subText, authorText].filter(Boolean).join("  ·  ");
    const dispTitle = fmtTitle(titleText, false);
    const fTitle = fitTitleFont(ctx, dispTitle, 800, false, 37 * u, 15 * u, textMaxW);
    const mgStrokeW = Math.max(1, 2.2 * u);
    const mgPlaced = placeTitleVertically(
      ctx,
      dispTitle,
      secondLine ? topY + 69 * u + sizeExtraTitleH * 0.35 : topY + totalH * 0.60,
      fTitle,
      mgStrokeW,
      topY + 41 * u,
      topY + totalH - (secondLine ? 30 * u : 10 * u)
    );
    const tY = mgPlaced.y;
    drawTitleWithStroke(ctx, dispTitle, textX, tY, fTitle, mgStrokeW, cfg.titleColor, {
      shadowColor: "rgba(0,0,0,0.65)",
      shadowBlur: 8 * u,
      shadowOffsetY: 2 * u
    });

    // Subtitle & Author
    if (secondLine) {
      const dispSub = fmtSub(secondLine);
      const fSub = fitSubFont(ctx, dispSub, 500, false, 18.5 * u, 10 * u, textMaxW);
      ctx.shadowColor = "rgba(0,0,0,0.65)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.subColor;
      const subY = Math.min(topY + totalH - 14 * u, Math.max(mgPlaced.bottom + 13 * u, topY + 109 * u + sizeExtraH * 0.65 + signedGapH * 0.75));
      drawFittedFill(ctx, dispSub, textX, subY, fSub);
    }
    ctx.restore();
    ctx.restore();
    ctx.restore();
  }

  // =========================================================================
  // TEMPLATE 8: BASIC-MINIMAL ("Basic Tinh Gọn" — Editorial Acoustic / Clean MV Lower-Third)
  // =========================================================================
  else if (tplId === "basic-minimal") {
    const totalW = Math.min(width * 0.92, 880 * u);
    const totalH = Math.max(112 * u, 136 * u + sizeExtraH + signedGapH * 0.75);
    const baseX = Math.max(width * 0.05, (width - totalW) * 0.25);
    const topY = anchorY - totalH * 0.5;
    const p1 = getTierProgress(phaseInfo, 0);
    const p2 = getTierProgress(phaseInfo, 0.16);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);

    ctx.save();
    applyTierTransform(ctx, baseX + totalW * 0.5, anchorY, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 36 * u, topY - 16 * u, (totalW + 100 * u) * env1.clipPct, totalH + 32 * u);
      ctx.clip();
    }

    // Soft feathered cinema gradient scrim (primaryColor -> secondaryColor)
    if (bgAlpha > 0.02) {
      const scrimW = totalW + 60 * u;
      const scGrad = ctx.createLinearGradient(baseX - 24 * u, topY, baseX + scrimW, topY);
      scGrad.addColorStop(0, hexToRgba(cfg.primaryColor, bgAlpha * 0.84));
      scGrad.addColorStop(0.55, hexToRgba(cfg.secondaryColor, bgAlpha * 0.54));
      scGrad.addColorStop(1, hexToRgba(cfg.secondaryColor, 0));
      roundedRectPath(ctx, baseX - 24 * u, topY - 10 * u, scrimW, totalH + 20 * u, 10 * u);
      ctx.fillStyle = scGrad;
      ctx.fill();
    }

    // Glossy sheen sweep across the minimal banner
    drawSheenOverlay(ctx, baseX - 14 * u, topY - 6 * u, totalW + 24 * u, totalH + 12 * u, elapsed, cfg.sheenEnabled, 0);

    // Optional explicit circular logo emblem
    let contentBaseX = baseX;
    if (hasExplicitLogo) {
      const emSz = Math.min(totalH * 0.62, 62 * u);
      drawLogoOrMonogram(ctx, baseX + emSz * 0.5, topY + totalH * 0.5, emSz, explicitIntroLogo, badgeTitle, cfg.accentColor, cfg.titleColor, uiFontStack);
      contentBaseX = baseX + emSz + 14 * u;
    }

    // Crisp vertical architectural accent line
    const vBarW = 4.5 * u;
    const vScaleY = isIn ? easeOutCubic(clamp(p1 * 1.4, 0, 1)) : isOut ? easeInOutQuad(p1) : 1;
    ctx.save();
    ctx.translate(contentBaseX + vBarW * 0.5, topY + totalH * 0.5);
    ctx.scale(1, vScaleY);
    ctx.translate(-(contentBaseX + vBarW * 0.5), -(topY + totalH * 0.5));
    ctx.shadowColor = "rgba(0,0,0,0.65)";
    ctx.shadowBlur = 6 * u;
    ctx.fillStyle = cfg.accentColor;
    ctx.fillRect(contentBaseX, topY + 6 * u, vBarW, totalH - 12 * u);
    ctx.restore();

    const textX = contentBaseX + vBarW + 20 * u;
    const textMaxW = Math.max(120 * u, baseX + totalW - textX - 8 * u);
    const metaTop = [badgeTitle, channelText].filter(Boolean).join("   ·   ").toUpperCase();
    const metaBot = [subText, authorText].filter(Boolean).join("   |   ");

    ctx.save();
    ctx.globalAlpha *= easeOutCubic(p2);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    // Clean tracked micro-kicker above title
    const kickerY = topY + Math.max(13 * u, 18 * u - signedGapH * 0.15);
    if (metaTop) {
      const dispTop = fmtSub(metaTop);
      const fTop = fitSubFont(ctx, dispTop, 600, false, 13.5 * u, 9 * u, textMaxW);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 6 * u;
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, dispTop, textX, kickerY, fTop);
    }

    // Ultra-crisp Main Title
    const dispTitle = fmtTitle(titleText, false);
    const fTitle = fitTitleFont(ctx, dispTitle, 700, false, 44 * u, 16 * u, textMaxW);
    const bmMinStrokeW = Math.max(0.8, 1.8 * u);
    const bmMinPlaced = placeTitleVertically(
      ctx,
      dispTitle,
      topY + 63 * u + sizeExtraTitleH * 0.35,
      fTitle,
      bmMinStrokeW,
      metaTop ? kickerY + 14 * u : topY + 10 * u,
      topY + totalH - (metaBot ? 42 * u : 16 * u)
    );
    const tY = bmMinPlaced.y;
    drawTitleWithStroke(ctx, dispTitle, textX, tY, fTitle, bmMinStrokeW, cfg.titleColor, {
      shadowColor: "rgba(0,0,0,0.82)",
      shadowBlur: 10 * u,
      shadowOffsetY: 2.5 * u
    });

    // Expanding horizontal hairline rule under title
    const ruleProg = isIn ? easeOutCubic(clamp((p1 - 0.12) / 0.88, 0, 1)) : isOut ? easeInOutQuad(p1) : 1;
    const ruleW = Math.min(textMaxW * 0.72, 420 * u) * ruleProg;
    const ruleY = Math.max(bmMinPlaced.bottom + 9 * u, topY + 95 * u + sizeExtraH * 0.48 + signedGapH * 0.55);
    if (ruleW > 4) {
      const rGrad = ctx.createLinearGradient(textX, ruleY, textX + ruleW, ruleY);
      rGrad.addColorStop(0, cfg.accentColor2);
      rGrad.addColorStop(0.75, hexToRgba(cfg.accentColor2, 0.55));
      rGrad.addColorStop(1, hexToRgba(cfg.accentColor2, 0));
      ctx.shadowBlur = 0;
      ctx.fillStyle = rGrad;
      ctx.fillRect(textX, ruleY, ruleW, Math.max(1.5, 2.2 * u));
    }

    // Refined Subtitle / Author below rule
    if (metaBot) {
      const dispBot = fmtSub(metaBot);
      const fBot = fitSubFont(ctx, dispBot, 500, false, 19 * u, 10 * u, textMaxW);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 6 * u;
      ctx.fillStyle = cfg.subColor;
      drawFittedFill(ctx, dispBot, textX, Math.max(ruleY + 14 * u, topY + 107 * u + sizeExtraH * 0.68 + signedGapH * 0.85), fBot);
    }
    ctx.restore();
    ctx.restore();
  }

  // =========================================================================
  // TEMPLATE 9: BOLERO-GOLD-SERIF ("Bolero Hoàng Gia" — Royal Velvet & 24K Gold Filigree)
  // =========================================================================
  else if (tplId === "bolero-gold-serif") {
    const totalW = Math.min(width * 0.94, 920 * u);
    const totalH = Math.max(134 * u, 160 * u + sizeExtraH + signedGapH * 0.95);
    const baseX = (width - totalW) * 0.5;
    const topY = anchorY - totalH * 0.5;
    const cx = width * 0.5;
    const p1 = getTierProgress(phaseInfo, 0);
    const p2 = getTierProgress(phaseInfo, 0.18);
    const env1 = computeMotionEnvelope(activeAnim, p1, 0, width, height, isOut);

    ctx.save();
    applyTierTransform(ctx, cx, anchorY, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 18 * u, topY - 18 * u, (totalW + 36 * u) * env1.clipPct, totalH + 36 * u);
      ctx.clip();
    }

    // Rich royal maroon velvet card
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.68)";
    ctx.shadowBlur = 24 * u;
    ctx.shadowOffsetY = 7 * u;
    const vGrad = ctx.createRadialGradient(cx, anchorY, totalW * 0.05, cx, anchorY, totalW * 0.62);
    vGrad.addColorStop(0, hexToRgba(shadeHex(cfg.primaryColor, 20), bgAlpha));
    vGrad.addColorStop(0.65, hexToRgba(cfg.primaryColor, bgAlpha * 0.96));
    vGrad.addColorStop(1, hexToRgba(cfg.secondaryColor, bgAlpha * 0.92));
    roundedRectPath(ctx, baseX, topY, totalW, totalH, 6 * u);
    ctx.fillStyle = vGrad;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Warm golden outer & inner hairline filigree frame
    const gBorder = ctx.createLinearGradient(baseX, topY, baseX + totalW, topY + totalH);
    gBorder.addColorStop(0, shadeHex(cfg.accentColor, 38));
    gBorder.addColorStop(0.35, cfg.accentColor);
    gBorder.addColorStop(0.65, cfg.accentColor2);
    gBorder.addColorStop(1, shadeHex(cfg.accentColor, 32));
    roundedRectPath(ctx, baseX, topY, totalW, totalH, 6 * u);
    ctx.strokeStyle = gBorder;
    ctx.lineWidth = Math.max(1.8, 2.6 * u);
    ctx.stroke();

    const inset = 7 * u;
    roundedRectPath(ctx, baseX + inset, topY + inset, totalW - inset * 2, totalH - inset * 2, 3 * u);
    ctx.strokeStyle = hexToRgba(cfg.accentColor, 0.45);
    ctx.lineWidth = Math.max(0.8, 1.1 * u);
    ctx.stroke();

    // 4 ornate corner gold L-flourishes + diamond studs
    const cLen = 18 * u;
    const drawCorner = (x0, y0, dx, dy) => {
      ctx.beginPath();
      ctx.moveTo(x0, y0 + dy * cLen);
      ctx.lineTo(x0, y0);
      ctx.lineTo(x0 + dx * cLen, y0);
      ctx.strokeStyle = cfg.accentColor;
      ctx.lineWidth = Math.max(1.8, 2.8 * u);
      ctx.stroke();
      ctx.save();
      ctx.translate(x0 + dx * 6 * u, y0 + dy * 6 * u);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = shadeHex(cfg.accentColor, 30);
      ctx.fillRect(-2.4 * u, -2.4 * u, 4.8 * u, 4.8 * u);
      ctx.restore();
    };
    drawCorner(baseX + inset, topY + inset, 1, 1);
    drawCorner(baseX + totalW - inset, topY + inset, -1, 1);
    drawCorner(baseX + inset, topY + totalH - inset, 1, -1);
    drawCorner(baseX + totalW - inset, topY + totalH - inset, -1, -1);

    drawSheenOverlay(ctx, baseX, topY, totalW, totalH, elapsed, cfg.sheenEnabled, 0);
    ctx.restore();

    // Optional explicit circular gold-ringed logo on the left wing
    let contentCx = cx;
    let maxW = totalW - 88 * u;
    if (hasExplicitLogo) {
      const emSz = Math.min(totalH * 0.56, 76 * u);
      drawLogoOrMonogram(ctx, baseX + 26 * u + emSz * 0.5, topY + totalH * 0.5, emSz, explicitIntroLogo, badgeTitle, cfg.accentColor, cfg.titleColor, uiFontStack);
      contentCx = cx + emSz * 0.36;
      maxW = totalW - emSz - 108 * u;
    }

    // Typography inside the royal velvet card
    ctx.save();
    ctx.globalAlpha *= easeOutCubic(p2);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Top crest badge (e.g. ✦ KARAOKE BOLERO ✦)
    const crestText = fmtSub(`✦  ${(badgeTitle || "BOLERO TRỮ TÌNH").toUpperCase()}  ✦`);
    const fCrest = fitSubFont(ctx, crestText, 700, false, 14.5 * u, 9 * u, maxW * 0.75);
    ctx.fillStyle = cfg.accentColor;
    ctx.shadowColor = "rgba(0,0,0,0.8)";
    ctx.shadowBlur = 4 * u;
    drawFittedFill(ctx, crestText, contentCx, topY + 24 * u, fCrest);

    // 24K Gold Foil Serif Title
    const dispTitle = fmtTitle(titleText, false);
    const fTitle = fitTitleFont(ctx, dispTitle, 800, false, 44 * u, 16 * u, maxW);
    const tY = topY + 64 * u + sizeExtraTitleH * 0.32;
    drawTitleWithStroke(
      ctx,
      dispTitle,
      contentCx,
      tY,
      fTitle,
      Math.max(2, 4.8 * u),
      (dx, dy, px) => {
        const goldTitleGrad = ctx.createLinearGradient(dx, dy - px * 0.55, dx, dy + px * 0.55);
        goldTitleGrad.addColorStop(0, shadeHex(cfg.titleColor, 40));
        goldTitleGrad.addColorStop(0.48, cfg.titleColor);
        goldTitleGrad.addColorStop(1, shadeHex(cfg.titleColor, -42));
        return goldTitleGrad;
      },
      {
        shadowColor: "rgba(0,0,0,0.85)",
        shadowBlur: 10 * u,
        shadowOffsetY: 3 * u,
        fillGlowColor: hexToRgba(cfg.accentColor, 0.48),
        fillGlowBlur: 12 * u
      }
    );

    // Ornamental hairline + central gold diamond divider
    const divY = Math.max(tY + 20 * u, topY + 97 * u + sizeExtraH * 0.48 + signedGapH * 0.45);
    const divHalf = Math.min(maxW * 0.42, 260 * u);
    const dG = ctx.createLinearGradient(contentCx - divHalf, divY, contentCx + divHalf, divY);
    dG.addColorStop(0, hexToRgba(cfg.accentColor, 0));
    dG.addColorStop(0.35, hexToRgba(cfg.accentColor, 0.85));
    dG.addColorStop(0.65, hexToRgba(cfg.accentColor, 0.85));
    dG.addColorStop(1, hexToRgba(cfg.accentColor, 0));
    ctx.shadowBlur = 0;
    ctx.fillStyle = dG;
    ctx.fillRect(contentCx - divHalf, divY - 0.8 * u, divHalf * 2, 1.6 * u);
    ctx.save();
    ctx.translate(contentCx, divY);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = cfg.accentColor;
    ctx.fillRect(-4 * u, -4 * u, 8 * u, 8 * u);
    ctx.restore();

    // Subtitle / Author + Channel line
    const infoLine = [subText, authorText].filter(Boolean).join("   ·   ");
    const infoY = Math.max(divY + 14 * u, divY + 19 * u + sizeExtraSubH * 0.25 + signedGapH * 0.2);
    const chanStep = Math.max(16 * u, 21 * u + sizeExtraSubH * 0.45 + signedGapH * 0.25);
    if (infoLine) {
      const dispInfo = fmtSub(infoLine);
      const fInfo = fitSubFont(ctx, dispInfo, 600, true, 19 * u, 10 * u, maxW);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.subColor;
      drawFittedFill(ctx, dispInfo, contentCx, channelText ? infoY : Math.min(topY + totalH - 18 * u, infoY + 8 * u), fInfo);
    }
    if (channelText) {
      const dispCh = fmtSub(channelText);
      const fCh = fitSubFont(ctx, dispCh, 600, false, 14 * u, 9 * u, maxW);
      ctx.shadowColor = "rgba(0,0,0,0.85)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.channelColor;
      const chY = infoLine ? Math.min(topY + totalH - 14 * u, infoY + chanStep) : infoY + 6 * u;
      drawFittedFill(ctx, dispCh, contentCx, chY, fCh);
    }
    ctx.restore();
    ctx.restore();
  }

  // =========================================================================
  // TEMPLATE 10: LIVE-STAGE-LED ("Nhạc Sống Sân Khấu" — Chamfered Stage LED & Equalizer)
  // =========================================================================
  else if (tplId === "live-stage-led") {
    const totalW = Math.min(width * 0.95, 1020 * u);
    const baseX = (width - totalW) * 0.5;
    const topH = Math.max(82 * u, 104 * u + sizeExtraH + signedGapH * 0.65);
    const botH = Math.max(32 * u, 38 * u + sizeExtraSubH * 0.35);
    const gapY = Math.max(2 * u, 8 * u + signedGapH * 0.35);
    const topY = anchorY - (topH + gapY + botH) * 0.5;
    const botY = topY + topH + gapY;
    const cut = 18 * u;

    // Tier 1: Chamfered Midnight-Navy Stage LED Plate
    const p1 = getTierProgress(phaseInfo, 0);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);
    ctx.save();
    applyTierTransform(ctx, width * 0.5, topY + topH * 0.5, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 20 * u, topY - 12 * u, (totalW + 40 * u) * env1.clipPct, topH + 24 * u);
      ctx.clip();
    }

    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.68)";
    ctx.shadowBlur = 18 * u;
    ctx.shadowOffsetY = 6 * u;
    chamferRectPath(ctx, baseX, topY, totalW, topH, cut, cut, cut, cut);
    const stGrad = ctx.createLinearGradient(baseX, topY, baseX + totalW, topY + topH);
    stGrad.addColorStop(0, hexToRgba(cfg.secondaryColor, bgAlpha));
    stGrad.addColorStop(0.5, hexToRgba(cfg.primaryColor, bgAlpha));
    stGrad.addColorStop(1, hexToRgba(cfg.secondaryColor, bgAlpha));
    ctx.fillStyle = stGrad;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Subtle concert stage spotlight washes clipped inside plate
    ctx.save();
    chamferRectPath(ctx, baseX, topY, totalW, topH, cut, cut, cut, cut);
    ctx.clip();
    const spot1 = ctx.createRadialGradient(baseX + totalW * 0.25, topY, 6 * u, baseX + totalW * 0.25, topY + topH * 0.5, totalW * 0.35);
    spot1.addColorStop(0, hexToRgba(cfg.accentColor, 0.22));
    spot1.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = spot1;
    ctx.fillRect(baseX, topY, totalW, topH);
    const spot2 = ctx.createRadialGradient(baseX + totalW * 0.82, topY, 6 * u, baseX + totalW * 0.82, topY + topH * 0.5, totalW * 0.35);
    spot2.addColorStop(0, hexToRgba(cfg.accentColor2, 0.22));
    spot2.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = spot2;
    ctx.fillRect(baseX, topY, totalW, topH);
    drawSheenOverlay(ctx, baseX, topY, totalW, topH, elapsed, cfg.sheenEnabled, 0);
    ctx.restore();

    // Glowing Gold -> Cyan Dual LED Neon Border along top & bottom edges
    const ledGrad = ctx.createLinearGradient(baseX, topY, baseX + totalW, topY);
    ledGrad.addColorStop(0, cfg.accentColor);
    ledGrad.addColorStop(0.45, shadeHex(cfg.accentColor, 28));
    ledGrad.addColorStop(0.55, cfg.accentColor2);
    ledGrad.addColorStop(1, shadeHex(cfg.accentColor2, -10));
    chamferRectPath(ctx, baseX, topY, totalW, topH, cut, cut, cut, cut);
    ctx.shadowColor = cfg.accentColor2;
    ctx.shadowBlur = 10 * u;
    ctx.strokeStyle = ledGrad;
    ctx.lineWidth = Math.max(2, 3 * u);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Left Stage Badge Panel (Live 7-bar LED spectrum + LIVE badge)
    const leftW = 216 * u;
    ctx.beginPath();
    ctx.moveTo(baseX + leftW, topY + 10 * u);
    ctx.lineTo(baseX + leftW - 10 * u, topY + topH - 10 * u);
    ctx.strokeStyle = hexToRgba(cfg.accentColor, 0.72);
    ctx.lineWidth = Math.max(1.8, 2.4 * u);
    ctx.stroke();

    if (logoImg && (logoImg.width > 0 || logoImg.naturalWidth > 0)) {
      drawLogoOrMonogram(ctx, baseX + leftW * 0.5, topY + topH * 0.5, topH * 0.76, logoImg, badgeTitle, cfg.accentColor, cfg.accentColor, uiFontStack);
    } else {
      // Top LIVE badge with pulsing red dot
      const badgeCx = baseX + leftW * 0.48;
      const livePulse = 0.55 + 0.45 * Math.sin(elapsed * 7.5);
      ctx.save();
      ctx.beginPath();
      ctx.arc(baseX + 32 * u, topY + 27 * u, 5 * u, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(239, 68, 68, ${livePulse.toFixed(2)})`;
      ctx.shadowColor = "#EF4444";
      ctx.shadowBlur = 8 * u;
      ctx.shadowOffsetY = 0;
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const dispBadge = fmtSub((badgeTitle || "NHẠC SỐNG").toUpperCase());
      const fBg = fitSubFont(ctx, dispBadge, 900, true, 20 * u, 11 * u, leftW - 54 * u, false);
      ctx.fillStyle = cfg.accentColor;
      drawFittedFill(ctx, dispBadge, baseX + 43 * u, topY + (badgeSub ? 23 * u : 28 * u), fBg);
      if (badgeSub) {
        const dispBSub = fmtSub(badgeSub.toUpperCase());
        const fBs = fitSubFont(ctx, dispBSub, 600, true, 9.5 * u, 7.5 * u, leftW - 54 * u, false);
        ctx.fillStyle = hexToRgba(cfg.accentColor2, 0.92);
        drawFittedFill(ctx, dispBSub, baseX + 43 * u, topY + 37 * u, fBs);
      }

      // 7-bar animated LED stage spectrum equalizer underneath
      const eqCount = 7;
      const eqBarW = 14 * u;
      const eqGap = 5 * u;
      const eqTotalW = eqCount * eqBarW + (eqCount - 1) * eqGap;
      const eqStartX = badgeCx - eqTotalW * 0.5;
      const eqBaseY = topY + topH - 13 * u;
      const eqMaxH = Math.max(18 * u, topH - (badgeSub ? 56 * u : 48 * u));
      for (let i = 0; i < eqCount; i++) {
        const amp = 0.25 + 0.75 * Math.abs(Math.sin(elapsed * 6.8 + i * 0.95) * Math.cos(elapsed * 3.1 + i * 0.4));
        const bh = Math.max(5 * u, eqMaxH * amp);
        const bg = ctx.createLinearGradient(0, eqBaseY - bh, 0, eqBaseY);
        bg.addColorStop(0, cfg.accentColor2);
        bg.addColorStop(1, cfg.accentColor);
        roundedRectPath(ctx, eqStartX + i * (eqBarW + eqGap), eqBaseY - bh, eqBarW, bh, 2 * u);
        ctx.fillStyle = bg;
        ctx.fill();
      }
      ctx.restore();
    }

    // Right Stage Song Title + Sub/Author
    const rLeft = baseX + leftW + 18 * u;
    const rMaxW = totalW - leftW - 40 * u;
    const secondLine = [subText, authorText].filter(Boolean).join("  ·  ");
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const dispTitle = fmtTitle(titleText, true);
    const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 37 * u, 15 * u, rMaxW);
    const lsMidY = topY + topH * 0.52;
    const lsHalfSep = Math.max(12 * u, (17.5 * u + sizeExtraH * 0.38) + signedGapH * 0.45);
    const lsStrokeW = Math.max(1.8, 3.8 * u);
    const lsPlaced = placeTitleVertically(
      ctx,
      dispTitle,
      secondLine ? lsMidY - lsHalfSep : lsMidY,
      fTitle,
      lsStrokeW,
      topY + 11 * u,
      secondLine ? topY + topH - 30 * u : topY + topH - 10 * u
    );
    drawTitleWithStroke(ctx, dispTitle, rLeft, lsPlaced.y, fTitle, lsStrokeW, cfg.titleColor, {
      shadowColor: "rgba(0,0,0,0.88)",
      shadowBlur: 7 * u,
      shadowOffsetY: 2.5 * u
    });

    if (secondLine) {
      const dispSub = fmtSub(secondLine);
      const fSub = fitSubFont(ctx, dispSub, 700, false, 18.5 * u, 10 * u, rMaxW);
      ctx.shadowColor = "rgba(0,0,0,0.88)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.subColor;
      const lsSubY = Math.min(topY + topH - 14 * u, Math.max(lsMidY + lsHalfSep, lsPlaced.bottom + 12 * u));
      drawFittedFill(ctx, dispSub, rLeft, lsSubY, fSub);
    }
    ctx.restore();
    ctx.restore();
    ctx.restore();

    // Tier 2: Chamfered Bottom LED Stage Ticker Bar
    if (channelText) {
      const p2 = getTierProgress(phaseInfo, 0.22);
      const env2 = computeMotionEnvelope(activeAnim, p2, 1, width, height, isOut);
      ctx.save();
      applyTierTransform(ctx, width * 0.5, botY + botH * 0.5, env2);
      const bW = totalW * 0.78;
      const bX = baseX + (totalW - bW) * 0.5;
      if (env2.clipPct < 0.999) {
        ctx.beginPath();
        ctx.rect(bX - 10 * u, botY - 8 * u, (bW + 20 * u) * env2.clipPct, botH + 16 * u);
        ctx.clip();
      }
      const bCut = 12 * u;
      chamferRectPath(ctx, bX, botY, bW, botH, bCut, bCut, bCut, bCut);
      ctx.fillStyle = hexToRgba(cfg.secondaryColor, bgAlpha * 0.96);
      ctx.shadowColor = "rgba(0,0,0,0.58)";
      ctx.shadowBlur = 12 * u;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = hexToRgba(cfg.accentColor2, 0.75);
      ctx.lineWidth = Math.max(1.2, 1.8 * u);
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const chUpper = fmtSub(channelText.toUpperCase());
      const fCh = fitSubFont(ctx, chUpper, 800, false, 19.5 * u, 10 * u, bW - 32 * u);
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, chUpper, bX + bW * 0.5, botY + botH * 0.53, fCh);
      ctx.restore();
    }
  }

  // =========================================================================
  // TEMPLATE 11: REMIX-CYBER-NEON ("Remix Neon Bass" — Vinahouse / EDM Cyber HUD)
  // =========================================================================
  else if (tplId === "remix-cyber-neon") {
    const totalW = Math.min(width * 0.95, 980 * u);
    const totalH = Math.max(124 * u, 148 * u + sizeExtraH + signedGapH * 0.85);
    const baseX = (width - totalW) * 0.5;
    const topY = anchorY - totalH * 0.5;
    const cut = 24 * u;
    const p1 = getTierProgress(phaseInfo, 0);
    const p2 = getTierProgress(phaseInfo, 0.16);
    const env1 = computeMotionEnvelope(activeAnim, p1, -1, width, height, isOut);
    // 132 BPM club bass pulse
    const bassPulse = Math.pow(Math.abs(Math.sin(elapsed * Math.PI * 2.2)), 3);

    ctx.save();
    applyTierTransform(ctx, width * 0.5, anchorY, env1);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(baseX - 30 * u, topY - 20 * u, (totalW + 60 * u) * env1.clipPct, totalH + 40 * u);
      ctx.clip();
    }

    // Main double-chamfered pitch-black cyber HUD panel
    ctx.save();
    ctx.shadowColor = hexToRgba(cfg.accentColor, 0.42 + bassPulse * 0.25);
    ctx.shadowBlur = (16 + bassPulse * 10) * u;
    chamferRectPath(ctx, baseX, topY, totalW, totalH, cut, 6 * u, cut, 6 * u);
    const hudGrad = ctx.createLinearGradient(baseX, topY, baseX + totalW, topY + totalH);
    hudGrad.addColorStop(0, hexToRgba(cfg.primaryColor, bgAlpha));
    hudGrad.addColorStop(0.52, hexToRgba(cfg.secondaryColor, bgAlpha * 0.95));
    hudGrad.addColorStop(1, hexToRgba(cfg.primaryColor, bgAlpha));
    ctx.fillStyle = hudGrad;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Subtle cyberpunk diagonal grid & neon glow washes clipped inside HUD
    ctx.save();
    chamferRectPath(ctx, baseX, topY, totalW, totalH, cut, 6 * u, cut, 6 * u);
    ctx.clip();
    const leftNeon = ctx.createRadialGradient(baseX + 90 * u, topY + totalH * 0.5, 10 * u, baseX + 90 * u, topY + totalH * 0.5, 240 * u);
    leftNeon.addColorStop(0, hexToRgba(cfg.accentColor, 0.26 + bassPulse * 0.14));
    leftNeon.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = leftNeon;
    ctx.fillRect(baseX, topY, totalW, totalH);
    const rightNeon = ctx.createRadialGradient(baseX + totalW - 70 * u, topY + totalH * 0.5, 10 * u, baseX + totalW - 70 * u, topY + totalH * 0.5, 260 * u);
    rightNeon.addColorStop(0, hexToRgba(cfg.accentColor2, 0.22 + bassPulse * 0.12));
    rightNeon.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = rightNeon;
    ctx.fillRect(baseX, topY, totalW, totalH);
    // Faint horizontal CRT scanlines
    ctx.fillStyle = "rgba(255,255,255,0.03)";
    for (let sy = topY; sy < topY + totalH; sy += 6 * u) {
      ctx.fillRect(baseX, sy, totalW, 1.5 * u);
    }
    drawSheenOverlay(ctx, baseX, topY, totalW, totalH, elapsed, cfg.sheenEnabled, 18 * u);
    ctx.restore();

    // Dual-tone glowing Cyber Magenta -> Cyan HUD border
    const neonStroke = ctx.createLinearGradient(baseX, topY, baseX + totalW, topY + totalH);
    neonStroke.addColorStop(0, cfg.accentColor);
    neonStroke.addColorStop(0.5, shadeHex(cfg.accentColor, 30));
    neonStroke.addColorStop(1, cfg.accentColor2);
    chamferRectPath(ctx, baseX, topY, totalW, totalH, cut, 6 * u, cut, 6 * u);
    ctx.strokeStyle = neonStroke;
    ctx.lineWidth = Math.max(2, 2.8 * u);
    ctx.stroke();

    // 3 angled neon hazard speed-chevrons on far right flank
    const chevX = baseX + totalW - 64 * u;
    for (let k = 0; k < 3; k++) {
      slantRectPath(ctx, chevX + k * 14 * u, topY + 14 * u, 8 * u, totalH - 28 * u, 14 * u);
      ctx.fillStyle = k === 0 ? hexToRgba(cfg.accentColor, 0.85) : hexToRgba(cfg.accentColor2, 0.78 - k * 0.18);
      ctx.fill();
    }

    // Left Pulsing Bass Ring / Turntable Disc (or PNG Logo)
    const ringR = 42 * u;
    const ringCx = baseX + 74 * u;
    const ringCy = topY + totalH * 0.5;
    if (logoImg && (logoImg.width > 0 || logoImg.naturalWidth > 0)) {
      drawLogoOrMonogram(ctx, ringCx, ringCy, ringR * 1.9, logoImg, badgeTitle, cfg.accentColor, cfg.accentColor2, uiFontStack);
    } else {
      ctx.save();
      // Outer bass-reactive pulse halo
      ctx.beginPath();
      ctx.arc(ringCx, ringCy, ringR + bassPulse * 5 * u, 0, Math.PI * 2);
      ctx.strokeStyle = hexToRgba(cfg.accentColor, 0.55 + bassPulse * 0.4);
      ctx.lineWidth = Math.max(2, 3 * u);
      ctx.shadowColor = cfg.accentColor;
      ctx.shadowBlur = 12 * u;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Inner spinning cyber arc
      const spin = elapsed * 2.8;
      ctx.beginPath();
      ctx.arc(ringCx, ringCy, ringR * 0.78, spin, spin + Math.PI * 1.35);
      ctx.strokeStyle = cfg.accentColor2;
      ctx.lineWidth = Math.max(2, 3.2 * u);
      ctx.stroke();

      // Center REMIX monogram
      ctx.fillStyle = "rgba(8,4,18,0.82)";
      ctx.beginPath();
      ctx.arc(ringCx, ringCy, ringR * 0.66, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const rBadge = fmtSub((badgeTitle || "REMIX").slice(0, 8).toUpperCase());
      const fRb = fitSubFont(ctx, rBadge, 900, true, 15 * u, 8.5 * u, ringR * 1.15, false);
      ctx.fillStyle = "#FFFFFF";
      drawFittedFill(ctx, rBadge, ringCx, badgeSub ? ringCy - 5.5 * u : ringCy, fRb);
      if (badgeSub) {
        const rBSub = fmtSub(badgeSub.slice(0, 10).toUpperCase());
        const fRbs = fitSubFont(ctx, rBSub, 700, false, 8 * u, 6.5 * u, ringR * 1.1, false);
        ctx.fillStyle = cfg.accentColor2;
        drawFittedFill(ctx, rBSub, ringCx, ringCy + 8.5 * u, fRbs);
      }
      ctx.restore();
    }

    // Center-left Cyber Title with subtle RGB Chromatic Glitch Split!
    const textX = ringCx + ringR + 26 * u;
    const textMaxW = chevX - textX - 20 * u;
    const subRow = [subText, authorText].filter(Boolean).join("  //  ");

    ctx.save();
    ctx.globalAlpha *= easeOutCubic(p2);
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    const dispTitle = fmtTitle(titleText, true);
    const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 44 * u, 16 * u, textMaxW);
    const rcStrokeW = Math.max(1.5, 3.6 * u);
    const rcPlaced = placeTitleVertically(
      ctx,
      dispTitle,
      subRow ? topY + 48 * u + sizeExtraTitleH * 0.32 : topY + totalH * 0.48,
      fTitle,
      rcStrokeW,
      topY + 11 * u,
      topY + totalH - (subRow ? (channelText ? 66 * u : 46 * u) : 16 * u)
    );
    const tY = rcPlaced.y;
    const glitchDx = ((isIn || isOut) ? (1 - (isIn ? pIn : pOut)) * 12 + 2.5 : 2.2 + bassPulse * 1.6) * u;

    // Chromatic magenta + cyan echo layers (aligned 1:1 with condensed scaleX!)
    ctx.save();
    ctx.globalAlpha *= 0.68;
    ctx.fillStyle = cfg.accentColor;
    drawFittedFill(ctx, dispTitle, textX - glitchDx, tY, fTitle);
    ctx.fillStyle = cfg.accentColor2;
    drawFittedFill(ctx, dispTitle, textX + glitchDx, tY, fTitle);
    ctx.restore();

    // Main razor-sharp title fill + customizable stroke
    drawTitleWithStroke(ctx, dispTitle, textX, tY, fTitle, Math.max(1.5, 3.6 * u), cfg.titleColor, {
      shadowColor: hexToRgba(cfg.accentColor2, 0.55),
      shadowBlur: 10 * u,
      shadowOffsetY: 0
    });

    // Neon subtitle pill
    if (subRow) {
      const subY = Math.min(topY + totalH - (channelText ? 34 * u : 20 * u), Math.max(rcPlaced.bottom + 20 * u, topY + 96 * u + sizeExtraH * 0.58 + signedGapH * 0.72));
      const dispSubRow = fmtSub(subRow.toUpperCase());
      const fSub = fitSubFont(ctx, dispSubRow, 800, true, 17.5 * u, 10 * u, textMaxW - 18 * u);
      const pillW = Math.min(textMaxW, fSub.tw * fSub.scaleX + 24 * u);
      const pillH = Math.max(24 * u, 26 * u + sizeExtraSubH * 0.35);
      slantRectPath(ctx, textX, subY - pillH * 0.5, pillW, pillH, 8 * u);
      ctx.fillStyle = hexToRgba(cfg.accentColor, 0.25);
      ctx.fill();
      ctx.strokeStyle = hexToRgba(cfg.accentColor2, 0.72);
      ctx.lineWidth = Math.max(1, 1.3 * u);
      ctx.stroke();
      ctx.shadowColor = "rgba(0,0,0,0.7)";
      ctx.shadowBlur = 4 * u;
      ctx.fillStyle = cfg.subColor;
      drawFittedFill(ctx, dispSubRow, textX + 14 * u, subY + 0.5 * u, fSub);
    }

    // Bottom cyber footer channel text
    if (channelText) {
      const dispCh = fmtSub(channelText.toUpperCase());
      const fCh = fitSubFont(ctx, dispCh, 700, false, 13.5 * u, 9 * u, textMaxW);
      ctx.shadowBlur = 0;
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, dispCh, textX + 4 * u, topY + totalH - 14 * u, fCh);
    }
    ctx.restore();
    ctx.restore();
    ctx.restore();
  }

  // =========================================================================
  // TEMPLATE 12: CLASSIC-CENTER ("Cổ điển Giữa khung" — Upgraded classic centered intro)
  // =========================================================================
  else {
    const p1 = getTierProgress(phaseInfo, 0);
    const env1 = computeMotionEnvelope(activeAnim, p1, 0, width, height, isOut);
    const cardW = Math.min(width * 0.92, 880 * u);
    const cardH = Math.max(134 * u, 162 * u + sizeExtraH + signedGapH * 0.95);
    ctx.save();
    applyTierTransform(ctx, width * 0.5, anchorY, env1);
    const cx = width * 0.5;
    const maxW = Math.min(width * 0.9, cardW - 44 * u);
    if (env1.clipPct < 0.999) {
      ctx.beginPath();
      ctx.rect(cx - cardW * 0.54, anchorY - cardH * 0.68, cardW * 1.08 * env1.clipPct, cardH * 1.36);
      ctx.clip();
    }

    if (bgAlpha > 0.02) {
      const bgGrad = ctx.createLinearGradient(cx - cardW * 0.5, anchorY - cardH * 0.5, cx + cardW * 0.5, anchorY + cardH * 0.5);
      bgGrad.addColorStop(0, hexToRgba(cfg.primaryColor, bgAlpha * 0.82));
      bgGrad.addColorStop(0.55, hexToRgba(cfg.secondaryColor, bgAlpha * 0.78));
      bgGrad.addColorStop(1, hexToRgba(cfg.primaryColor, bgAlpha * 0.82));
      roundedRectPath(ctx, cx - cardW * 0.5, anchorY - cardH * 0.5, cardW, cardH, 12 * u);
      ctx.fillStyle = bgGrad;
      ctx.fill();
      const rimGrad = ctx.createLinearGradient(cx - cardW * 0.5, anchorY, cx + cardW * 0.5, anchorY);
      rimGrad.addColorStop(0, hexToRgba(cfg.accentColor, 0.78));
      rimGrad.addColorStop(1, hexToRgba(cfg.accentColor2, 0.78));
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = Math.max(1.2, 2 * u);
      ctx.stroke();
    }

    // Glossy sheen sweep across classic banner
    drawSheenOverlay(ctx, cx - cardW * 0.5, anchorY - cardH * 0.5, cardW, cardH, elapsed, cfg.sheenEnabled, 0);

    // Optional explicit circular crest logo above kicker
    if (hasExplicitLogo) {
      const emSz = Math.min(54 * u, cardH * 0.38);
      drawLogoOrMonogram(ctx, cx, anchorY - cardH * 0.5 - emSz * 0.15, emSz, explicitIntroLogo, badgeTitle, cfg.accentColor, cfg.titleColor, uiFontStack);
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";

    // Top badge kicker
    const kicker = fmtSub(`✦  ${(badgeTitle || "KARAOKE STUDIO").toUpperCase()}  ✦`);
    const fKicker = fitSubFont(ctx, kicker, 700, false, 20 * u, 10 * u, maxW);
    const ccKickerY = anchorY - Math.max(32 * u, 46 * u + signedGapH * 0.38 + sizeExtraTitleH * 0.25);
    ctx.shadowColor = "rgba(0,0,0,0.9)";
    ctx.shadowBlur = 8 * u;
    ctx.fillStyle = cfg.subColor;
    drawFittedFill(ctx, kicker, cx, ccKickerY, fKicker);

    // Main Title
    const dispTitle = fmtTitle(titleText, true);
    const fTitle = fitTitleFont(ctx, dispTitle, 900, false, 48 * u, 16 * u, maxW);
    const ccStrokeW = Math.max(2, 5 * u);
    const ccPlaced = placeTitleVertically(ctx, dispTitle, anchorY + 4 * u, fTitle, ccStrokeW, ccKickerY + 15 * u);
    const tY = ccPlaced.y;
    drawTitleWithStroke(ctx, dispTitle, cx, tY, fTitle, ccStrokeW, cfg.titleColor, {
      shadowColor: cfg.accentColor,
      shadowBlur: 14 * u,
      shadowOffsetY: 0,
      fillGlowColor: hexToRgba(cfg.accentColor, 0.45),
      fillGlowBlur: 10 * u
    });

    // Dual-tone accent ornamental hairline under title (accentColor -> accentColor2)
    const divY = Math.max(ccPlaced.bottom + 10 * u, anchorY + Math.max(24 * u, 34 * u + sizeExtraTitleH * 0.42 + signedGapH * 0.45));
    const divW = Math.min(maxW * 0.55, 360 * u);
    const dGrad = ctx.createLinearGradient(cx - divW * 0.5, divY, cx + divW * 0.5, divY);
    dGrad.addColorStop(0, hexToRgba(cfg.accentColor, 0));
    dGrad.addColorStop(0.28, hexToRgba(cfg.accentColor, 0.88));
    dGrad.addColorStop(0.72, hexToRgba(cfg.accentColor2, 0.88));
    dGrad.addColorStop(1, hexToRgba(cfg.accentColor2, 0));
    ctx.shadowBlur = 0;
    ctx.fillStyle = dGrad;
    ctx.fillRect(cx - divW * 0.5, divY - 1 * u, divW, Math.max(1.5, 2 * u));

    // Subtitle / Author / Channel below
    const metaLine = [subText, authorText, channelText].filter(Boolean).join("  ·  ");
    if (metaLine) {
      const dispMeta = fmtSub(metaLine);
      const fMeta = fitSubFont(ctx, dispMeta, 700, false, 20 * u, 10 * u, maxW);
      ctx.shadowColor = "rgba(0,0,0,0.9)";
      ctx.shadowBlur = 6 * u;
      ctx.fillStyle = cfg.channelColor;
      drawFittedFill(ctx, dispMeta, cx, Math.max(divY + 15 * u, anchorY + 52 * u + sizeExtraH * 0.5 + signedGapH * 0.9), fMeta);
    }
    ctx.restore();
  }

  ctx.restore();
  return true;
}
