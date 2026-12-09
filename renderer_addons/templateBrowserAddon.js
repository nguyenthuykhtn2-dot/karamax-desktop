// Karamax Template Browser Live Preview & Font-Preservation Addon
// 1. Cleanly hides internal template folder path & redundant "Đổi thư mục" / "Mở Explorer" header buttons.
// 2. Replaces static "Karaoke Karamax" strips on EVERY template card (14 built-in + saved templates)
//    with real WYSIWYG animated karaoke text-sweep canvases driven by Karamax's own karaokeCanvasEngine.
// 3. Previews all built-in presets in the customer's CURRENTLY ACTIVE FONT (auto VNI-Windows encoded
//    for VNI-* fonts) AND preserves the customer's active font when applying a built-in preset.

import { K as KARAOKE_PRESETS, u as useStudioStore } from "../index-BMfrwukX.js";
import { drawKaraokeFrame } from "../karaokeCanvasEngine.js";

const DIALOG_ATTR = "data-kmx-template-browser";
const CANVAS_W = 640;
const CANVAS_H = 140;
const LOOP_DUR_SEC = 3.25;
const TARGET_FPS_MS = 33; // ~30fps smooth preview with minimal CPU overhead

const SAMPLE_LINES = [
  {
    id: "kmx-preview-line",
    text: "Hát cùng Karamax",
    role: "Nam",
    hasTiming: true,
    startTime: 0.2,
    endTime: 2.65,
    words: [
      { text: "Hát", startTime: 0.2, endTime: 0.9 },
      { text: "cùng", startTime: 0.9, endTime: 1.6 },
      { text: "Karamax", startTime: 1.6, endTime: 2.65 }
    ]
  }
];

const PRESET_BY_NAME = new Map(
  (Array.isArray(KARAOKE_PRESETS) ? KARAOKE_PRESETS : []).map((p) => [String(p.shortName || p.id).trim(), p])
);

function getActiveCustomerFont() {
  try {
    const f = String(useStudioStore.getState()?.subtitleStyle?.font || "").trim();
    if (f) return f;
  } catch {
    // ignore
  }
  return "Be Vietnam Pro";
}

function buildPreviewStyle(spec, fontName) {
  const wipeStyle = String(spec?.wipeStyle || "smooth");
  const activeColor = spec?.activeColor || "#4B9CF5";
  const normalColor = spec?.normalColor || "#FFFFFF";
  const strokeColor = spec?.strokeColor || "#000000";
  const activeStrokeColor = spec?.activeStrokeColor ?? "";
  const strokeWidth = Number.isFinite(Number(spec?.strokeWidth)) ? Number(spec.strokeWidth) : 4;
  const shadowGlow = Number.isFinite(Number(spec?.shadowGlow)) ? Number(spec.shadowGlow) : 0;
  const shadowColor = spec?.shadowColor || activeColor;

  return {
    font: fontName,
    fontSize: 128,
    activeColor,
    activeColorFemale: spec?.activeColorFemale || activeColor,
    activeColorDuet: spec?.activeColorDuet || activeColor,
    normalColor,
    strokeColor,
    activeStrokeColor,
    strokeWidth,
    shadowGlow,
    shadowColor,
    wipeStyle,
    layout: wipeStyle === "center-zoom" ? "center" : "ktv-alternate",
    isBold: spec?.isBold !== false,
    isItalic: Boolean(spec?.isItalic),
    countdownType: "none",
    showWatermark: false,
    showIntroCard: false,
    karamax: {
      basic: {
        layoutMode: "one-row",
        row1Align: "center",
        viewportAlign: "center",
        horizontalMargin: 4,
        showActorLabel: false
      },
      effects: {
        transitionEnabled: false,
        wipeBlurEnabled: false
      },
      decoration: {
        signalsEnabled: false,
        spectrumEnabled: false,
        progressBarEnabled: false,
        timecodeEnabled: false
      }
    }
  };
}

// Preserve the customer's currently chosen font whenever applying a built-in preset
function installApplyPresetFontPreserver() {
  try {
    const st = useStudioStore.getState();
    const origApply = st?.applyPreset;
    if (typeof origApply !== "function" || origApply.__kmxPreserveFont) return;

    const wrapped = (presetId) => {
      const prevFont = String(useStudioStore.getState()?.subtitleStyle?.font || "").trim();
      origApply(presetId);
      if (!prevFont) return;
      const after = useStudioStore.getState();
      if (!after?.subtitleStyle || after.subtitleStyle.font === prevFont) return;

      const nextStyle = { ...after.subtitleStyle, font: prevFont };
      const now = Date.now();
      const nextProjects = Array.isArray(after.projects)
        ? after.projects.map((p) =>
            p.id === after.activeProjectId
              ? { ...p, updatedAt: now, subtitleStyle: nextStyle }
              : p
          )
        : after.projects;
      useStudioStore.setState({
        subtitleStyle: nextStyle,
        projects: nextProjects
      });
    };
    wrapped.__kmxPreserveFont = true;
    useStudioStore.setState({ applyPreset: wrapped });
  } catch {
    // ignore
  }
}

// Active live canvas registry (cleaned up automatically when modal closes or filters change)
const activeEntries = new Map(); // canvasEl -> { canvas, ctx, style, phaseSec, visible, fontKey }
let rafId = 0;
let lastFrameMs = 0;
let startEpochMs = 0;
let io = null;
let currentModalEl = null;

function stopAnimationLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (io) {
    try {
      io.disconnect();
    } catch {
      // ignore
    }
    io = null;
  }
  activeEntries.clear();
  currentModalEl = null;
}

function renderEntryFrame(entry, elapsedSec) {
  const t = (elapsedSec + entry.phaseSec) % LOOP_DUR_SEC;
  const ctx = entry.ctx;
  if (!ctx) return;
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  try {
    drawKaraokeFrame(
      ctx,
      {
        lines: SAMPLE_LINES,
        style: entry.style,
        duration: LOOP_DUR_SEC
      },
      t,
      CANVAS_W,
      CANVAS_H,
      {
        noBg: true,
        skipIntroCard: true,
        isVertical: false
      }
    );
  } catch {
    // non-fatal preview render fallback
  }
}

function animationTick(nowMs) {
  if (!currentModalEl || !document.body.contains(currentModalEl)) {
    stopAnimationLoop();
    return;
  }

  // Prune detached canvases (e.g. after switching tab or search filter)
  for (const [canvasEl] of activeEntries) {
    if (!document.body.contains(canvasEl)) {
      if (io) io.unobserve(canvasEl);
      activeEntries.delete(canvasEl);
    }
  }

  if (nowMs - lastFrameMs >= TARGET_FPS_MS) {
    lastFrameMs = nowMs;
    const elapsedSec = (nowMs - startEpochMs) / 1000;
    for (const entry of activeEntries.values()) {
      if (!entry.visible) continue;
      renderEntryFrame(entry, elapsedSec);
    }
  }

  rafId = requestAnimationFrame(animationTick);
}

function ensureAnimationLoop(modalEl) {
  if (currentModalEl !== modalEl) {
    stopAnimationLoop();
    currentModalEl = modalEl;
    startEpochMs = performance.now();
    lastFrameMs = 0;

    const scrollHost = modalEl.querySelector(".overflow-y-auto") || null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (items) => {
          for (const item of items) {
            const entry = activeEntries.get(item.target);
            if (entry) {
              entry.visible = item.isIntersecting;
              if (entry.visible) {
                renderEntryFrame(entry, (performance.now() - startEpochMs) / 1000);
              }
            }
          }
        },
        { root: scrollHost, rootMargin: "80px 0px", threshold: 0.01 }
      );
    }
  }

  if (!rafId) {
    rafId = requestAnimationFrame(animationTick);
  }
}

function getSavedTemplatesMap() {
  const map = new Map();
  try {
    const list = useStudioStore.getState()?.libraryTemplates;
    if (Array.isArray(list)) {
      for (const tpl of list) {
        if (tpl?.name) map.set(String(tpl.name).trim(), tpl);
      }
    }
  } catch {
    // ignore
  }
  return map;
}

function syncCardsInsideModal(dialog) {
  const activeFont = getActiveCustomerFont();
  const savedMap = getSavedTemplatesMap();

  // Warm-load active font into Chromium FontFaceSet if not already ready
  try {
    if (document.fonts?.load) {
      void document.fonts.load(`700 32px "${activeFont}"`);
    }
  } catch {
    // ignore
  }

  const wells = dialog.querySelectorAll(".ks-well");
  let cardIndex = 0;

  for (const well of wells) {
    const card = well.parentElement;
    if (!card) continue;
    const titleEl = card.querySelector("h4");
    if (!titleEl) continue;

    const cardTitle = String(titleEl.textContent || "").trim();
    const builtinPreset = PRESET_BY_NAME.get(cardTitle) || null;
    const savedTpl = !builtinPreset ? savedMap.get(cardTitle) || null : null;
    if (!builtinPreset && !savedTpl) continue;

    const isBuiltin = Boolean(builtinPreset);
    const spec = builtinPreset || savedTpl;
    // Built-in presets ALWAYS preview in the customer's current active font;
    // saved templates preview in their saved font (or fallback to active customer font).
    const previewFont = isBuiltin ? activeFont : (String(savedTpl?.font || "").trim() || activeFont);
    const styleKey = `${cardTitle}::${previewFont}::${spec.wipeStyle || ""}::${spec.activeColor || ""}`;

    card.setAttribute("data-kmx-tb-card", isBuiltin ? "builtin" : "saved");
    well.setAttribute("data-kmx-tb-well", "true");

    // Mount or update our live stage canvas inside .ks-well (without removing React children!)
    let stage = well.querySelector(".kmx-tb-stage");
    let canvas = stage ? stage.querySelector("canvas.kmx-tb-canvas") : null;

    if (!stage) {
      stage = document.createElement("div");
      stage.className = "kmx-tb-stage";
      if (builtinPreset?.bgGradient) {
        stage.style.background = builtinPreset.bgGradient;
      }

      canvas = document.createElement("canvas");
      canvas.className = "kmx-tb-canvas";
      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;
      stage.appendChild(canvas);

      const badgeText = isBuiltin
        ? (builtinPreset.badge || builtinPreset.subLabel || "")
        : (savedTpl?.wipeStyle ? "Mẫu đã lưu" : "");
      if (badgeText) {
        const badge = document.createElement("span");
        badge.className = "kmx-tb-badge";
        badge.textContent = badgeText;
        stage.appendChild(badge);
      }

      well.appendChild(stage);
    }

    // For built-in cards, replace stale hardcoded "Font: VNI-Meli-Icon • Layout: ..." line cleanly
    if (isBuiltin) {
      const infoBlock = titleEl.parentElement?.parentElement;
      if (infoBlock) {
        const nativeMetaP = infoBlock.querySelector("p:not(.kmx-tb-meta)");
        if (nativeMetaP) nativeMetaP.setAttribute("data-kmx-tb-native-meta", "true");

        let customMeta = infoBlock.querySelector("p.kmx-tb-meta");
        if (!customMeta) {
          customMeta = document.createElement("p");
          customMeta.className = "kmx-tb-meta";
          infoBlock.appendChild(customMeta);
        }
        const subDesc = builtinPreset.subLabel || "Hiệu ứng Karamax";
        const expectedMeta = `${subDesc} • Font đang dùng: ${activeFont}`;
        if (customMeta.textContent !== expectedMeta) {
          customMeta.textContent = expectedMeta;
        }
      }
    }

    const existing = activeEntries.get(canvas);
    if (!existing || existing.fontKey !== styleKey) {
      const ctx = canvas.getContext("2d");
      const entry = {
        canvas,
        ctx,
        style: buildPreviewStyle(spec, previewFont),
        phaseSec: (cardIndex * 0.26) % LOOP_DUR_SEC,
        visible: true,
        fontKey: styleKey
      };
      activeEntries.set(canvas, entry);
      if (io) io.observe(canvas);
      renderEntryFrame(entry, (performance.now() - startEpochMs) / 1000);
    }

    cardIndex++;
  }
}

function scanTemplateBrowserModal() {
  const dialogs = document.querySelectorAll('[role="dialog"]');
  let found = null;
  for (const dlg of dialogs) {
    const head = dlg.querySelector(".ks-modal-head");
    if (head && String(head.textContent || "").includes("Thư viện mẫu cấu hình dự án")) {
      found = dlg;
      break;
    }
  }

  if (found) {
    if (found.getAttribute(DIALOG_ATTR) !== "true") {
      found.setAttribute(DIALOG_ATTR, "true");
    }
    ensureAnimationLoop(found);
    syncCardsInsideModal(found);
  } else if (currentModalEl) {
    stopAnimationLoop();
  }
}

function initTemplateBrowserAddon() {
  installApplyPresetFontPreserver();

  // Re-ensure wrapper if store actions ever re-initialize
  try {
    useStudioStore.subscribe((st, prev) => {
      if (st?.applyPreset !== prev?.applyPreset) {
        installApplyPresetFontPreserver();
      }
      if (currentModalEl && st?.subtitleStyle?.font !== prev?.subtitleStyle?.font) {
        syncCardsInsideModal(currentModalEl);
      }
    });
  } catch {
    // ignore
  }

  let scheduled = false;
  const scheduleScan = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scanTemplateBrowserModal();
    });
  };

  const mo = new MutationObserver((muts) => {
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    scheduleScan();
  });
  mo.observe(document.body, { childList: true, subtree: true });
  scanTemplateBrowserModal();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initTemplateBrowserAddon, { once: true });
} else {
  initTemplateBrowserAddon();
}
