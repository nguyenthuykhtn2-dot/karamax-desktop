// Karamax CapCut-Style Freemium & 5-Gate Paywall Entitlement Policy
// Shared 1:1 between CloudServer (Phase 3), Desktop Backend Guard, and Desktop Paywall UI (Phase 4).
//
// Core Product Rule:
// - Editing, live preview 60fps, and Karamax AI Sync on Timeline are FREE to try!
// - Free users can export basic MP4 (<= 1080p, <= 30fps, with Karamax watermark) if no non-removable Pro features are active.
// - Using any Pro feature OR triggering Pro outputs (Save .ksproj with Pro, Export 2K/4K/60fps/Alpha/No-Watermark,
//   Export Adobe .KMX/.ASS, Export CapCut PC, Batch Auto-Pilot) triggers the CapCut-style Pro Upgrade Popup
//   listing every Pro feature used + backend 402 PRO_REQUIRED enforcement.

export const PRO_FEATURES = Object.freeze({
  ai_sync_pro: Object.freeze({
    id: "ai_sync_pro",
    label: "Canh lời AI tự động (Karamax Sync)",
    category: "ai",
    removableForFreeExport: false
  }),
  export_4k_2k: Object.freeze({
    id: "export_4k_2k",
    label: "Xuất video độ phân giải cao (2K / 4K)",
    category: "export",
    removableForFreeExport: true
  }),
  export_60fps: Object.freeze({
    id: "export_60fps",
    label: "Xuất video siêu mượt 60fps",
    category: "export",
    removableForFreeExport: true
  }),
  export_alpha_mov: Object.freeze({
    id: "export_alpha_mov",
    label: "Xuất video nền trong suốt / Phông xanh (Alpha / Chroma)",
    category: "export",
    removableForFreeExport: true
  }),
  no_watermark: Object.freeze({
    id: "no_watermark",
    label: "Xuất video sạch không hình mờ Karamax",
    category: "export",
    removableForFreeExport: true
  }),
  export_adobe_nle: Object.freeze({
    id: "export_adobe_nle",
    label: "Xuất phụ đề / sang Adobe Premiere & AE (.KMX / .ASS)",
    category: "nle",
    removableForFreeExport: false
  }),
  export_capcut: Object.freeze({
    id: "export_capcut",
    label: "Xuất dự án sang CapCut PC",
    category: "nle",
    removableForFreeExport: false
  }),
  export_batch: Object.freeze({
    id: "export_batch",
    label: "Sản xuất hàng loạt (Batch Auto-Pilot)",
    category: "export",
    removableForFreeExport: false
  }),
  pro_intro_card: Object.freeze({
    id: "pro_intro_card",
    label: "Thẻ tiêu đề / Bìa giới thiệu chuyên nghiệp",
    category: "style",
    removableForFreeExport: true
  }),
  pro_blend_effects: Object.freeze({
    id: "pro_blend_effects",
    label: "Hòa trộn màu & Hiệu ứng chuyển cảnh nâng cao",
    category: "style",
    removableForFreeExport: true
  }),
  pro_decorations: Object.freeze({
    id: "pro_decorations",
    label: "Phổ sóng nhạc / Thanh tiến trình / Đồng hồ chạy",
    category: "style",
    removableForFreeExport: true
  }),
  pro_vip_template: Object.freeze({
    id: "pro_vip_template",
    label: "Mẫu Karaoke VIP (Template Pro)",
    category: "template",
    removableForFreeExport: true
  }),
  save_ksproj_pro: Object.freeze({
    id: "save_ksproj_pro",
    label: "Lưu tệp dự án .ksproj",
    category: "project",
    removableForFreeExport: false
  }),
  free_trial_expired: Object.freeze({
    id: "free_trial_expired",
    label: "Đã hết hạn dùng thử miễn phí 3 ngày",
    category: "trial",
    removableForFreeExport: false
  }),
  free_daily_limit: Object.freeze({
    id: "free_daily_limit",
    label: "Đã đạt giới hạn cứng 7 bài/ngày (Gói Miễn phí)",
    category: "limit",
    removableForFreeExport: false
  })
});

export const FREE_TRIAL_DAYS = 3;
export const FREE_AI_DAILY_LIMIT = 7;
export const FREE_CLEAN_EXPORT_DAILY_LIMIT = 5;
export const FREE_HARD_EXPORT_DAILY_LIMIT = 7;

export const FREE_EXPORT_LIMITS = Object.freeze({
  maxResolution: "1080p",
  maxFps: 30,
  allowedFormats: Object.freeze(["mp4_h264", "mp4_hevc"]),
  cleanDailyLimit: FREE_CLEAN_EXPORT_DAILY_LIMIT,
  hardDailyLimit: FREE_HARD_EXPORT_DAILY_LIMIT,
  requireKaramaxWatermarkAfterClean: true
});

export function getFreeTrialStatus({
  createdAt = null,
  freeTrialExpiresAt = null,
  freeTrialDays = FREE_TRIAL_DAYS,
  nowMs = Date.now()
} = {}) {
  const days = Math.max(0, Number(freeTrialDays) || 0);
  if (days === 0 && !freeTrialExpiresAt) {
    return {
      freeTrialDays: 0,
      freeTrialExpiresAt: null,
      freeTrialDaysLeft: null,
      freeTrialExpired: false
    };
  }
  let expMs = freeTrialExpiresAt ? new Date(freeTrialExpiresAt).getTime() : NaN;
  if (!Number.isFinite(expMs) && createdAt) {
    const createdMs = new Date(createdAt).getTime();
    if (Number.isFinite(createdMs)) {
      expMs = createdMs + Math.max(1, days) * 86400_000;
    }
  }
  if (!Number.isFinite(expMs)) {
    return {
      freeTrialDays: days || FREE_TRIAL_DAYS,
      freeTrialExpiresAt: null,
      freeTrialDaysLeft: days || FREE_TRIAL_DAYS,
      freeTrialExpired: false
    };
  }
  const remMs = expMs - nowMs;
  const expired = remMs <= 0;
  const daysLeft = expired ? 0 : Math.max(1, Math.ceil(remMs / 86400_000));
  return {
    freeTrialDays: days || FREE_TRIAL_DAYS,
    freeTrialExpiresAt: new Date(expMs).toISOString(),
    freeTrialDaysLeft: daysLeft,
    freeTrialExpired: expired
  };
}

export function isProPlanActive(plan, planExpiresAt = null, nowMs = Date.now()) {
  const p = String(plan || "free").toLowerCase();
  if (p !== "pro" && p !== "studio") return false;
  if (!planExpiresAt) return true;
  const expMs = typeof planExpiresAt === "number" ? planExpiresAt : new Date(planExpiresAt).getTime();
  return Number.isFinite(expMs) && expMs > nowMs;
}

function isHighRes(exportConfig = {}) {
  const r = String(exportConfig.resolution || "").toLowerCase();
  if (r.includes("4k") || r.includes("2160") || r.includes("2k") || r.includes("1440")) return true;
  const w = Number(exportConfig.customWidth || exportConfig.width || 0);
  const h = Number(exportConfig.customHeight || exportConfig.height || 0);
  if (w > 0 && h > 0) {
    const longSide = Math.max(w, h);
    const shortSide = Math.min(w, h);
    if (longSide > 1920 || shortSide > 1080) return true;
  }
  return false;
}

function isAlphaFormat(exportConfig = {}) {
  if (exportConfig.alphaMode === true) return true;
  const fm = String(exportConfig.formatMode || exportConfig.alphaCodec || exportConfig.format || "mp4_h264").toLowerCase();
  return fm.includes("alpha") || fm.includes("prores") || fm.includes("qtrle") || fm.includes("chroma");
}

/**
 * Scan project state & requested output action for all active Pro features.
 * action: "export_video" | "save_project" | "export_adobe" | "export_capcut" | "export_batch"
 *
 * Commercial rule:
 * - Free users can ALWAYS export basic MP4 (<= 1080p, <= 30fps) WITH Karamax watermark
 *   (even if they used AI Sync on the song), with any Pro visual/export upgrades stripped.
 * - Everything else (clean no-watermark export, 2K/4K, 60fps, Alpha/Chroma, Intro/Blend/Decorations/VIP,
 *   saving .ksproj, Adobe Premiere/AE .kmx/.kax/.ass, CapCut PC, Batch Auto-Pilot) requires Pro.
 */
export function detectUsedProFeatures({
  project = {},
  subtitleStyle = null,
  exportConfig = {},
  action = "export_video",
  allowFreeWatermark = false,
  freeExportsUsedToday = 0,
  freeCleanLimit = FREE_CLEAN_EXPORT_DAILY_LIMIT,
  freeHardLimit = FREE_HARD_EXPORT_DAILY_LIMIT
} = {}) {
  const style = subtitleStyle || project.subtitleStyle || {};
  const kmx = style?.karamax || {};
  const decor = kmx.decoration || {};
  const eff = kmx.effects || {};
  const sub = kmx.subtitle || {};
  const proMeta = project.proMeta || style.proMeta || {};
  const foundIds = new Set();

  const usedCount = Math.max(0, Number(freeExportsUsedToday) || 0);
  const cleanCap = Math.max(0, Number(freeCleanLimit ?? FREE_CLEAN_EXPORT_DAILY_LIMIT));
  const hardCap = Math.max(cleanCap, Number(freeHardLimit ?? FREE_HARD_EXPORT_DAILY_LIMIT));

  // 1. Project-level Pro features (used while editing on Timeline)
  // AI Sync is allowed for Free 1080p MP4 export; still flagged for non-video Pro gates.
  if (action !== "export_video" && (proMeta.usedAiSync || Boolean(proMeta.aiReceipt))) {
    foundIds.add("ai_sync_pro");
  }
  if (style.showIntroCard) {
    foundIds.add("pro_intro_card");
  }
  if (
    (eff.blendMode && String(eff.blendMode).toLowerCase() !== "normal") ||
    (sub.blendMode && String(sub.blendMode).toLowerCase() !== "normal") ||
    Boolean(eff.transitionEnabled) ||
    Boolean(eff.transformEnabled)
  ) {
    foundIds.add("pro_blend_effects");
  }
  if (Boolean(decor.spectrumEnabled) || Boolean(decor.progressBarEnabled) || Boolean(decor.timecodeEnabled)) {
    foundIds.add("pro_decorations");
  }
  if (proMeta.templateTier === "pro" || proMeta.templateTier === "studio") {
    foundIds.add("pro_vip_template");
  }

  // 2. Action-level Pro gates (5 output gates + Free 5-clean / 7-hard daily export quota)
  let watermarkRequired = false;
  let hardDailyLimitReached = false;
  if (action === "export_video") {
    if (hardCap > 0 && usedCount >= hardCap) {
      hardDailyLimitReached = true;
      foundIds.add("free_daily_limit");
    }
    if (isHighRes(exportConfig)) foundIds.add("export_4k_2k");
    if (Number(exportConfig.fps) > FREE_EXPORT_LIMITS.maxFps) foundIds.add("export_60fps");
    if (isAlphaFormat(exportConfig)) foundIds.add("export_alpha_mov");
    if (usedCount >= cleanCap) {
      watermarkRequired = true;
      if (!allowFreeWatermark && !exportConfig.forceKaramaxFreeWatermark) {
        foundIds.add("no_watermark");
      }
    }
  } else if (action === "export_adobe") {
    foundIds.add("export_adobe_nle");
  } else if (action === "export_capcut") {
    foundIds.add("export_capcut");
  } else if (action === "export_batch") {
    foundIds.add("export_batch");
  } else if (action === "save_project") {
    foundIds.add("save_ksproj_pro");
  }

  const features = [...foundIds].map((id) => PRO_FEATURES[id]).filter(Boolean);
  const canStripToFreeExport =
    action === "export_video" &&
    !hardDailyLimitReached &&
    features.length > 0 &&
    features.every((f) => f.removableForFreeExport);

  return {
    action,
    requiresPro: features.length > 0,
    canStripToFreeExport,
    watermarkRequired,
    hardDailyLimitReached,
    freeExportsUsedToday: usedCount,
    freeCleanExportDailyLimit: cleanCap,
    freeHardExportDailyLimit: hardCap,
    features
  };
}

/**
 * Strip removable Pro features so a Free user can export basic 1080p 30fps MP4
 * (clean without watermark for exports 1..5/day; with Karamax watermark for exports 6..7/day).
 */
export function stripRemovableProFeatures({ subtitleStyle = {}, exportConfig = {}, forceWatermark = true } = {}) {
  const nextStyle = JSON.parse(JSON.stringify(subtitleStyle || {}));
  nextStyle.showIntroCard = false;
  if (nextStyle.karamax?.effects) {
    nextStyle.karamax.effects.blendMode = "normal";
    nextStyle.karamax.effects.transitionEnabled = false;
    nextStyle.karamax.effects.transformEnabled = false;
  }
  if (nextStyle.karamax?.subtitle) {
    nextStyle.karamax.subtitle.blendMode = "normal";
  }
  if (nextStyle.karamax?.decoration) {
    nextStyle.karamax.decoration.spectrumEnabled = false;
    nextStyle.karamax.decoration.progressBarEnabled = false;
    nextStyle.karamax.decoration.timecodeEnabled = false;
  }
  if (nextStyle.proMeta) {
    nextStyle.proMeta.templateTier = "free";
  }

  const nextExportConfig = {
    ...(exportConfig || {}),
    resolution: "1080p Full HD (1920 x 1080)",
    fps: 30,
    formatMode: "mp4_h264",
    alphaMode: false,
    forceKaramaxFreeWatermark: Boolean(forceWatermark)
  };
  return { subtitleStyle: nextStyle, exportConfig: nextExportConfig };
}

export function getGateDisplayLabel(action) {
  switch (action) {
    case "export_video":
      return "Xuất Video";
    case "save_project":
      return "Lưu dự án (.ksproj)";
    case "export_adobe":
      return "Xuất phụ đề / Adobe Premiere & AE";
    case "export_capcut":
      return "Xuất sang CapCut PC";
    case "export_batch":
      return "Xuất hàng loạt (Batch Auto-Pilot)";
    default:
      return "Tính năng Karamax Pro";
  }
}
