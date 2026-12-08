var DEFAULT_ACTOR_KEY = "[Default]";
function createDefaultKaramaxBasic(base) {
  const isCenter = base?.layout === "center" || base?.wipeStyle === "center-zoom";
  return {
    screenPreset: "auto",
    pixelAspectRatio: "square",
    screenWidth: 0,
    screenHeight: 0,
    videoScalePct: 100,
    videoOffsetXPct: 0,
    videoOffsetYPct: 0,
    layoutMode: base?.wipeStyle === "center-zoom" ? "one-row" : isCenter ? "center" : "two-rows",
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
    viewportOffsetY: base?.verticalMargin ?? 45,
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
    actorTagOffsetY: 0
  };
}
function createDefaultKaramaxSubtitle(base) {
  const strokeCol = base?.strokeColor || "#000000";
  const strokeW = base?.strokeWidth ?? 3.5;
  const shadowGlow = base?.shadowGlow ?? 55;
  return {
    aspectPct: 100,
    tracking: 0,
    slantDeg: 0,
    rotationDeg: 0,
    specificScriptsEnabled: false,
    specificFontFamily: "Microsoft YaHei UI",
    specificUnicodeLower: "4E00",
    specificUnicodeUpper: "9FFF",
    fill: {
      enabled: true,
      mode: "solid",
      color: base?.normalColor || "#FFFFFF",
      color2: "#CBD5E1",
      color3: "#E2E8F0",
      color4: "#94A3B8",
      angle: 90,
      overall: false
    },
    stroke1: {
      enabled: strokeW > 0,
      width: strokeW,
      mode: "solid",
      color: strokeCol,
      color2: "#1E293B",
      soften: 0
    },
    stroke2: {
      enabled: false,
      width: 2,
      mode: "solid",
      color: "#FFFF00",
      color2: "#F59E0B",
      soften: 0
    },
    stroke3: {
      enabled: false,
      width: 2,
      mode: "solid",
      color: "#00FF66",
      color2: "#06B6D4",
      soften: 0
    },
    shadow: {
      enabled: true,
      color: base?.shadowColor || "#000000",
      distance: 4,
      angle: 45,
      spread: shadowGlow,
      soften: Math.max(0, Math.round(shadowGlow / 12 * 10) / 10)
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
}
function createDefaultKaramaxEffects(base, actorColor) {
  const activeCol = actorColor || base?.activeColor || "#06B6D4";
  const activeStrokeHex = (base?.activeStrokeColor || "").trim();
  const effectiveStrokeCol = activeStrokeHex || base?.strokeColor || "#000000";
  const hasSwappedWhiteStroke = Boolean(
    activeStrokeHex && activeStrokeHex.toLowerCase() !== (base?.strokeColor || "#000000").toLowerCase()
  );
  const strokeW = base?.strokeWidth ?? 4;
  return {
    enabled: true,
    fill: {
      enabled: true,
      mode: "solid",
      color: activeCol,
      color2: "#FFFFFF",
      color3: activeCol,
      color4: "#F59E0B",
      angle: 90,
      overall: false
    },
    stroke1: {
      enabled: strokeW > 0,
      width: strokeW,
      mode: "solid",
      color: effectiveStrokeCol,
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
    gradientOverlayEnabled: false,
    gradientOverlayRegion: 16,
    gradientOverlayLightenPct: 0,
    transformEnabled: false,
    transformZoomPct: 120,
    transformRotationDeg: 0,
    transformDelayMs: 500,
    transformCurve: "ease-out",
    overlayScope: "default",
    showingScope: "all-rows",
    runningColor: base?.wipeStyle !== "discrete",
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
}
function createDefaultKaramaxDecoration(base) {
  const activeCol = base?.activeColor || "#06B6D4";
  return {
    signalsEnabled: base?.countdownType !== "none",
    signalMode: base?.countdownType === "equalizer" ? "volume" : "lits",
    signalCount: 4,
    signalSpacing: 10,
    signalOffsetX: 0,
    signalOffsetY: 0,
    signalForceNewSection: true,
    signalUsePerLitColors: false,
    signalLitColors: ["#F43F5E", "#F59E0B", "#10B981", activeCol],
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
    progressBarFillColor: activeCol,
    progressBarOffsetY: 6,
    spectrumEnabled: false,
    spectrumStyle: "bars",
    spectrumBandCount: 28,
    spectrumColor: activeCol,
    spectrumColor2: "#F59E0B",
    spectrumHeightPx: 72,
    spectrumOpacityPct: 75,
    spectrumOffsetY: 8,
    spectrumSyncBpm: false,
    spectrumBpm: 120
  };
}
function mergeDefined(target, patch) {
  if (!patch) return target;
  const result = { ...target };
  for (const key of Object.keys(patch)) {
    const val = patch[key];
    if (val === void 0) continue;
    const prev = result[key];
    if (val !== null && typeof val === "object" && !Array.isArray(val) && prev !== null && typeof prev === "object" && !Array.isArray(prev)) {
      result[key] = mergeDefined(prev, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}
function getRoleDefaultColor(base, actorName) {
  if (actorName === "N\u1EEF") return base.activeColorFemale || base.activeColor || "#EC4899";
  if (actorName === "Song ca") return base.activeColorDuet || base.activeColor || "#F59E0B";
  if (actorName === "Nam") return base.activeColor || "#06B6D4";
  if (base.activeRole === "N\u1EEF") return base.activeColorFemale || base.activeColor || "#EC4899";
  if (base.activeRole === "Song ca") return base.activeColorDuet || base.activeColor || "#F59E0B";
  return base.activeColor || "#06B6D4";
}
function resolveEffectiveKaramaxStyle(base, actorName) {
  const actorKey = actorName && actorName !== DEFAULT_ACTOR_KEY ? actorName : void 0;
  const actorOverride = actorKey ? base.actorStyles?.[actorKey] : void 0;
  const roleColor = actorOverride?.activeColor || getRoleDefaultColor(base, actorKey);
  const mergedBaseForDefaults = {
    ...base,
    ...actorOverride?.normalColor ? { normalColor: actorOverride.normalColor } : {},
    ...actorOverride?.activeColor ? { activeColor: actorOverride.activeColor } : {},
    ...actorOverride?.strokeColor ? { strokeColor: actorOverride.strokeColor } : {},
    ...actorOverride?.activeStrokeColor !== void 0 ? { activeStrokeColor: actorOverride.activeStrokeColor } : {},
    ...actorOverride?.strokeWidth !== void 0 ? { strokeWidth: actorOverride.strokeWidth } : {},
    ...actorOverride?.shadowGlow !== void 0 ? { shadowGlow: actorOverride.shadowGlow } : {},
    ...actorOverride?.shadowColor ? { shadowColor: actorOverride.shadowColor } : {},
    ...actorOverride?.wipeStyle ? { wipeStyle: actorOverride.wipeStyle } : {}
  };
  let basic = createDefaultKaramaxBasic(mergedBaseForDefaults);
  basic = mergeDefined(basic, base.karamax?.basic);
  basic = mergeDefined(basic, actorOverride?.karamax?.basic);
  if (base.karamax?.basic?.viewportOffsetY === void 0 && actorOverride?.karamax?.basic?.viewportOffsetY === void 0 && base.verticalMargin !== void 0) {
    basic.viewportOffsetY = base.verticalMargin;
  }
  let subtitle = createDefaultKaramaxSubtitle(mergedBaseForDefaults);
  subtitle = mergeDefined(subtitle, base.karamax?.subtitle);
  subtitle = mergeDefined(subtitle, actorOverride?.karamax?.subtitle);
  let effects = createDefaultKaramaxEffects(mergedBaseForDefaults, roleColor);
  effects = mergeDefined(effects, base.karamax?.effects);
  if (actorKey && !actorOverride?.karamax?.effects?.fill?.color) {
    effects.fill.color = roleColor;
  }
  effects = mergeDefined(effects, actorOverride?.karamax?.effects);
  let decoration = createDefaultKaramaxDecoration(mergedBaseForDefaults);
  decoration = mergeDefined(decoration, base.karamax?.decoration);
  decoration = mergeDefined(decoration, actorOverride?.karamax?.decoration);
  const font = actorOverride?.font || base.font || "UVN Hong Ha";
  const fontSize = actorOverride?.fontSize ?? base.fontSize ?? 24;
  const isBold = actorOverride?.isBold ?? base.isBold !== false;
  const isItalic = actorOverride?.isItalic ?? Boolean(base.isItalic);
  const wipeStyle = actorOverride?.wipeStyle || base.wipeStyle || "smooth";
  const ph = subtitle.phonetic;
  const phoneticResolved = {
    fontFamily: ph.fontFamily ?? font,
    isBold: ph.isBold ?? isBold,
    isItalic: ph.isItalic ?? isItalic,
    fontSize: ph.fontSize ?? Math.max(10, Math.round(fontSize * (ph.scalePct / 100))),
    aspectPct: ph.aspectPct ?? subtitle.aspectPct,
    tracking: ph.tracking ?? subtitle.tracking,
    slantDeg: ph.slantDeg ?? subtitle.slantDeg,
    fontRotationDeg: ph.fontRotationDeg ?? subtitle.rotationDeg,
    fillEnabled: ph.fillEnabled ?? subtitle.fill.enabled,
    fillMode: ph.fillMode ?? subtitle.fill.mode,
    fillColor: ph.fillColor ?? subtitle.fill.color,
    stroke1: {
      ...subtitle.stroke1,
      enabled: ph.stroke1Enabled ?? subtitle.stroke1.enabled,
      width: ph.stroke1Width ?? Math.max(1, Number((subtitle.stroke1.width * 0.6).toFixed(1))),
      color: ph.stroke1Color ?? subtitle.stroke1.color,
      soften: ph.stroke1Soften ?? subtitle.stroke1.soften
    },
    stroke2: {
      ...subtitle.stroke2,
      enabled: ph.stroke2Enabled ?? subtitle.stroke2.enabled,
      width: ph.stroke2Width ?? subtitle.stroke2.width,
      color: ph.stroke2Color ?? subtitle.stroke2.color,
      soften: ph.stroke2Soften ?? subtitle.stroke2.soften
    },
    stroke3: {
      ...subtitle.stroke3,
      enabled: ph.stroke3Enabled ?? subtitle.stroke3.enabled,
      width: ph.stroke3Width ?? subtitle.stroke3.width,
      color: ph.stroke3Color ?? subtitle.stroke3.color,
      soften: ph.stroke3Soften ?? subtitle.stroke3.soften
    },
    shadow: {
      ...subtitle.shadow,
      enabled: ph.shadowEnabled ?? subtitle.shadow.enabled,
      color: ph.shadowColor ?? subtitle.shadow.color,
      distance: ph.shadowDistance ?? subtitle.shadow.distance,
      angle: ph.shadowAngle ?? subtitle.shadow.angle,
      spread: ph.shadowSpread ?? subtitle.shadow.spread,
      soften: ph.shadowSoften ?? subtitle.shadow.soften
    }
  };
  return {
    font,
    fontSize,
    isBold,
    isItalic,
    wipeStyle,
    basic,
    subtitle,
    effects,
    decoration,
    phoneticResolved
  };
}

export {
  resolveEffectiveKaramaxStyle
};
