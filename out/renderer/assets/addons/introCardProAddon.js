// Karamax Intro Card Pro Controls Addon
// 1. Custom timing mode ("Vị trí tùy chỉnh"): dual playhead controls for
//    "Mốc bắt đầu" & "Mốc kết thúc" (scrub/edit seconds + "Lấy kim phát").
// 2. Circular cover emblem logo ("Logo bìa (tròn)"): inline circular preview,
//    image picker, & clear button below "Nhãn / Logo" replacing the "KA" circle.

import { u as useStudioStore } from "../index-BMfrwukX.js";
import {
  DEFAULT_INTRO_CARD_CONFIG,
  normalizeIntroCardConfig,
  getTemplateBaseTitleStrokePx
} from "../introCardEngine.js";

const DEFAULT_ACTOR_KEY = "[Default]";
const API_BASE = "http://127.0.0.1:3008";
const MIN_CUSTOM_DUR = 0.5;
const MAX_CUSTOM_SEC = 3600;

const CLOCK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3 shrink-0"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
const IMAGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3 shrink-0 text-[var(--ks-text-secondary)]"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>';
const CLOSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const RESET_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';
const PIPETTE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>';

const round1 = (v) => Math.round(Number(v) * 10) / 10;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function getLivePlayheadSec() {
  try {
    const st = useStudioStore.getState();
    if (st?.isPlaying) {
      const vid = document.querySelector("video");
      if (vid && Number.isFinite(vid.currentTime) && vid.readyState >= 1) return Math.max(0, vid.currentTime);
      const aud = document.querySelector("audio");
      if (aud && Number.isFinite(aud.currentTime) && aud.readyState >= 1) return Math.max(0, aud.currentTime);
    }
    return Math.max(0, Number(st?.currentTime) || 0);
  } catch {
    return 0;
  }
}

function patchIntroCard(patch, previewMode = "hold") {
  const st = useStudioStore.getState();
  if (!st || typeof st.setKaramaxProperty !== "function") return;
  const prevRaw = st.subtitleStyle?.karamax?.decoration?.introCard || {};
  st.setKaramaxProperty(DEFAULT_ACTOR_KEY, "decoration.introCard", {
    ...DEFAULT_INTRO_CARD_CONFIG,
    ...prevRaw,
    ...patch
  });
  if (!st.subtitleStyle?.showIntroCard && typeof st.updateSubtitleStyle === "function") {
    st.updateSubtitleStyle({ showIntroCard: true });
  }
  if (previewMode) {
    try {
      window.dispatchEvent(new CustomEvent("karastudio:previewIntroCard", { detail: { mode: previewMode } }));
    } catch { /* ignore */ }
  }
}

function getCurrentIntroState() {
  const st = useStudioStore.getState();
  const style = st?.subtitleStyle || {};
  return {
    st,
    ic: normalizeIntroCardConfig(style),
    wmPath: String(style?.karamax?.decoration?.watermarkImagePath || "").trim()
  };
}

function findPropRowAncestor(el) {
  let cur = el;
  while (cur && cur !== document.body) {
    if (cur.tagName === "DIV" && cur.classList?.contains("grid") && cur.children?.length >= 2) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function makePropRow(id, labelText, depth) {
  const padLeft = depth === 0 ? "pl-3" : depth === 1 ? "pl-5" : "pl-8";
  const row = document.createElement("div");
  row.id = id;
  row.className =
    "grid grid-cols-[120px_1fr] items-center min-h-[26px] bg-[var(--ks-bg-panel)] hover:bg-[var(--ks-bg-panel-alt)] border-b border-[var(--ks-border-subtle)] text-[11px] transition-colors";
  const labelCell = document.createElement("div");
  labelCell.className = `${padLeft} pr-2 py-0.5 text-[var(--ks-text-secondary)] truncate border-r border-[var(--ks-border-subtle)] select-none`;
  labelCell.textContent = labelText;
  const ctrlOuter = document.createElement("div");
  ctrlOuter.className = "px-2 py-0.5 flex items-center gap-1.5 min-w-0";
  const ctrlInner = document.createElement("div");
  ctrlInner.className = "flex-1 min-w-0 flex items-center gap-1.5";
  ctrlOuter.appendChild(ctrlInner);
  row.appendChild(labelCell);
  row.appendChild(ctrlOuter);
  return { row, ctrlInner };
}

function createScrubNumberField(opts) {
  const {
    min = 0,
    max = 100,
    step = 1,
    decimals = 0,
    unit = "",
    compact = false,
    title = "Kéo ngang để chỉnh nhanh hoặc bấm trực tiếp để nhập số",
    getVal,
    onCommit
  } = opts;
  const factor = Math.pow(10, decimals);
  const roundTo = (v) => Math.round(Number(v) * factor) / factor;

  const wrap = document.createElement("div");
  wrap.className = compact ? "kmx-ic-num-wrap is-compact" : "kmx-ic-num-wrap";
  wrap.title = title;

  const input = document.createElement("input");
  input.type = "text";
  input.inputMode = "decimal";
  input.className = "kmx-ic-num-input";
  input.readOnly = true;

  const unitEl = document.createElement("span");
  unitEl.className = "kmx-ic-num-unit";
  unitEl.textContent = unit;
  wrap.appendChild(input);
  if (unit) wrap.appendChild(unitEl);

  let editing = false;
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startVal = 0;

  const syncText = (val) => {
    if (!editing && !dragging) {
      const n = Number.isFinite(Number(val)) ? Number(val) : 0;
      input.value = n.toFixed(decimals);
    }
  };

  const enterEdit = () => {
    if (editing) return;
    editing = true;
    wrap.classList.add("is-editing");
    input.readOnly = false;
    input.value = Number(getVal()).toFixed(decimals);
    input.focus();
    input.select();
  };

  const exitEdit = (commit) => {
    if (!editing) return;
    editing = false;
    wrap.classList.remove("is-editing");
    input.readOnly = true;
    if (commit) {
      const parsed = Number(String(input.value || "").replace(",", ".").replace(/[^\d.-]/g, ""));
      if (Number.isFinite(parsed)) onCommit(roundTo(clamp(parsed, min, max)));
    }
    syncText(getVal());
  };

  wrap.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0 || editing) return;
    ev.preventDefault();
    dragging = true;
    moved = false;
    startX = ev.clientX;
    startVal = Number(getVal()) || 0;
    let lastVal = startVal;
    let rafId = 0;
    const flushVal = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      onCommit(lastVal);
    };
    const onMove = (mEv) => {
      if (!dragging) return;
      const dx = mEv.clientX - startX;
      if (!moved && Math.abs(dx) >= 3) moved = true;
      if (moved) {
        const mult = mEv.shiftKey ? 0.25 : mEv.altKey ? 4 : 1;
        const deltaSteps = Math.round(dx / 3);
        const nextVal = roundTo(clamp(startVal + deltaSteps * step * mult, min, max));
        if (nextVal === lastVal) return;
        lastVal = nextVal;
        input.value = nextVal.toFixed(decimals);
        if (!rafId) {
          rafId = window.requestAnimationFrame(() => {
            rafId = 0;
            onCommit(lastVal);
          });
        }
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      const wasMoved = moved;
      dragging = false;
      moved = false;
      if (wasMoved) flushVal();
      else enterEdit();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  input.addEventListener("keydown", (ev) => {
    if (!editing) return;
    ev.stopPropagation();
    if (ev.key === "Enter") {
      ev.preventDefault();
      exitEdit(true);
      input.blur();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      exitEdit(false);
      input.blur();
    }
  });
  input.addEventListener("blur", () => exitEdit(true));

  return { wrap, input, syncText };
}

function createScrubSecondField(getVal, onCommit) {
  return createScrubNumberField({
    min: 0,
    max: MAX_CUSTOM_SEC,
    step: 0.1,
    decimals: 1,
    unit: "s",
    title: "Kéo ngang để chỉnh nhanh hoặc bấm trực tiếp để nhập giây",
    getVal,
    onCommit
  });
}

function createColorSwatchControl({ title, onCommit }) {
  const wrap = document.createElement("div");
  wrap.className = "kmx-ic-swatch-wrap";

  const label = document.createElement("label");
  label.className = "kmx-ic-swatch-label";
  label.title = title || "Chọn màu";

  const input = document.createElement("input");
  input.type = "color";
  input.className = "sr-only";
  input.value = "#FFFFFF";

  const box = document.createElement("span");
  box.className = "kmx-ic-swatch-box";
  box.style.backgroundColor = "#FFFFFF";

  const handleCol = () => {
    const hex = String(input.value || "#FFFFFF").toUpperCase();
    box.style.backgroundColor = hex;
    onCommit(hex);
  };
  input.addEventListener("input", handleCol);
  input.addEventListener("change", handleCol);

  label.appendChild(input);
  label.appendChild(box);
  wrap.appendChild(label);

  if (typeof window !== "undefined" && "EyeDropper" in window) {
    const pipBtn = document.createElement("button");
    pipBtn.type = "button";
    pipBtn.className = "ks-btn ks-btn-icon-sm ks-btn-ghost";
    pipBtn.title = "Hút màu từ màn hình (Eyedropper)";
    pipBtn.innerHTML = PIPETTE_SVG;
    pipBtn.addEventListener("click", async (ev) => {
      ev.preventDefault();
      try {
        const dropper = new window.EyeDropper();
        const res = await dropper.open();
        if (res?.sRGBHex) {
          const hex = String(res.sRGBHex).toUpperCase();
          input.value = hex;
          box.style.backgroundColor = hex;
          onCommit(hex);
        }
      } catch { /* user cancelled */ }
    });
    wrap.appendChild(pipBtn);
  }

  const syncColor = (hex) => {
    const safe = /^#[0-9a-fA-F]{6}$/.test(hex || "") ? hex.toUpperCase() : "#FFFFFF";
    if (document.activeElement !== input) {
      input.value = safe;
    }
    box.style.backgroundColor = safe;
  };

  return { wrap, input, box, syncColor };
}

function applyStartSec(nextStartRaw) {
  const { ic } = getCurrentIntroState();
  const prevStart = Math.max(0, Number(ic.startSec) || 0);
  const prevDur = Math.max(MIN_CUSTOM_DUR, Number(ic.durationSec) || 6.5);
  const prevEnd = round1(prevStart + prevDur);
  const nextStart = round1(clamp(nextStartRaw, 0, MAX_CUSTOM_SEC));
  const nextDur = prevEnd > nextStart + MIN_CUSTOM_DUR ? round1(prevEnd - nextStart) : round1(Math.max(prevDur, 5.0));
  patchIntroCard({ timingMode: "custom", startSec: nextStart, durationSec: nextDur }, "hold");
}

function applyEndSec(nextEndRaw) {
  const { ic } = getCurrentIntroState();
  const curStart = Math.max(0, Number(ic.startSec) || 0);
  const prevDur = Math.max(MIN_CUSTOM_DUR, Number(ic.durationSec) || 6.5);
  const nextEnd = round1(clamp(nextEndRaw, 0, MAX_CUSTOM_SEC));
  if (nextEnd >= curStart + MIN_CUSTOM_DUR) {
    patchIntroCard({ timingMode: "custom", startSec: curStart, durationSec: round1(nextEnd - curStart) }, "hold");
  } else if (nextEnd >= MIN_CUSTOM_DUR) {
    const shiftedStart = Math.max(0, round1(nextEnd - Math.max(prevDur, 5.0)));
    patchIntroCard(
      { timingMode: "custom", startSec: shiftedStart, durationSec: Math.max(MIN_CUSTOM_DUR, round1(nextEnd - shiftedStart)) },
      "hold"
    );
  } else {
    patchIntroCard({ timingMode: "custom", startSec: 0, durationSec: 1.5 }, "hold");
  }
}

function computeMonogram(badgeTitle) {
  const words = String(badgeTitle || "KA").trim().split(/\s+/).filter(Boolean);
  return words.length >= 2 ? (words[0][0] + words[1][0]).toUpperCase() : String(badgeTitle || "KA").slice(0, 2).toUpperCase();
}

function makeSnapBtn(attrName, title, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ks-btn ks-btn-sm shrink-0";
  btn.setAttribute(attrName, "true");
  btn.title = title;
  btn.innerHTML = `${CLOCK_SVG}<span>Lấy kim phát</span>`;
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    onClick();
  });
  return btn;
}

function initIntroCardProAddon() {
  let timingStartField = null;
  let timingEndField = null;
  let logoPreviewBox = null;
  let logoPickLabel = null;
  let logoClearBtn = null;
  let lastPreviewSrc = "";

  const cleanupCustomTimingRows = () => {
    document.getElementById("kmx-intro-custom-start-row")?.remove();
    document.getElementById("kmx-intro-custom-end-row")?.remove();
    timingStartField = null;
    timingEndField = null;
    for (const el of document.querySelectorAll('[data-kmx-intro-hidden="1"]')) {
      el.style.display = "";
      el.removeAttribute("data-kmx-intro-hidden");
    }
  };

  const syncCustomTimingUi = () => {
    const { ic } = getCurrentIntroState();
    const snapBtn = document.querySelector('[data-intro-snap-playhead-btn="true"]');
    if (ic.timingMode !== "custom" || !snapBtn) {
      cleanupCustomTimingRows();
      return;
    }

    const nativeStartRow = findPropRowAncestor(snapBtn);
    if (!nativeStartRow?.parentElement) return;
    const sibling = nativeStartRow.nextElementSibling;
    const nativeDurRow =
      sibling && /Thời lượng hiện/i.test(sibling.firstElementChild?.textContent || "") ? sibling : null;

    for (const r of [nativeStartRow, nativeDurRow]) {
      if (r && r.style.display !== "none") {
        r.style.display = "none";
        r.setAttribute("data-kmx-intro-hidden", "1");
      }
    }

    const parent = nativeStartRow.parentElement;
    let startRow = document.getElementById("kmx-intro-custom-start-row");
    if (!startRow || startRow.parentElement !== parent) {
      startRow?.remove();
      document.getElementById("kmx-intro-custom-end-row")?.remove();

      const builtStart = makePropRow("kmx-intro-custom-start-row", "Mốc bắt đầu", 2);
      timingStartField = createScrubSecondField(() => getCurrentIntroState().ic.startSec, applyStartSec);
      builtStart.ctrlInner.appendChild(timingStartField.wrap);
      builtStart.ctrlInner.appendChild(
        makeSnapBtn("data-kmx-snap-start", "Lấy thời điểm kim phát hiện tại cho Mốc bắt đầu", () =>
          applyStartSec(getLivePlayheadSec())
        )
      );

      const builtEnd = makePropRow("kmx-intro-custom-end-row", "Mốc kết thúc", 2);
      timingEndField = createScrubSecondField(() => {
        const c = getCurrentIntroState().ic;
        return round1(c.startSec + c.durationSec);
      }, applyEndSec);
      builtEnd.ctrlInner.appendChild(timingEndField.wrap);
      builtEnd.ctrlInner.appendChild(
        makeSnapBtn("data-kmx-snap-end", "Lấy thời điểm kim phát hiện tại cho Mốc kết thúc", () =>
          applyEndSec(getLivePlayheadSec())
        )
      );

      const anchor = nativeDurRow || nativeStartRow;
      anchor.insertAdjacentElement("afterend", builtEnd.row);
      anchor.insertAdjacentElement("afterend", builtStart.row);
    }

    timingStartField?.syncText(ic.startSec);
    timingEndField?.syncText(round1(ic.startSec + ic.durationSec));
  };

  const syncLogoPickerUi = () => {
    const badgeInput = document.querySelector('[data-intro-badge-input="true"]');
    if (!badgeInput) return;
    const badgeRow = findPropRowAncestor(badgeInput);
    if (!badgeRow?.parentElement) return;

    const parent = badgeRow.parentElement;
    let logoRow = document.getElementById("kmx-intro-logo-row");
    if (!logoRow || logoRow.parentElement !== parent) {
      logoRow?.remove();

      const built = makePropRow("kmx-intro-logo-row", "Logo bìa (tròn)", 1);
      logoPreviewBox = document.createElement("div");
      logoPreviewBox.className = "kmx-ic-logo-preview";

      const pickBtn = document.createElement("button");
      pickBtn.type = "button";
      pickBtn.className = "ks-btn ks-btn-sm kmx-ic-pick-btn";
      pickBtn.setAttribute("data-kmx-pick-intro-logo", "true");
      pickBtn.title = "Chọn ảnh logo thay chữ KA — tự động cắt tròn theo đúng định dạng bìa";
      pickBtn.innerHTML = `${IMAGE_SVG}<span>Thay logo tròn...</span>`;
      logoPickLabel = pickBtn.querySelector("span");
      pickBtn.addEventListener("click", async (ev) => {
        ev.preventDefault();
        try {
          const fp = await window.electronAPI?.openImageDialog?.();
          if (fp) {
            patchIntroCard({ logoImagePath: String(fp), useWatermarkLogo: true }, "hold");
            useStudioStore.getState().bumpFontReadyTick?.();
          }
        } catch { /* ignore */ }
      });

      logoClearBtn = document.createElement("button");
      logoClearBtn.type = "button";
      logoClearBtn.className = "ks-btn ks-btn-icon-sm ks-btn-danger shrink-0";
      logoClearBtn.setAttribute("data-kmx-clear-intro-logo", "true");
      logoClearBtn.title = "Xóa logo bìa (quay về chữ KA mặc định)";
      logoClearBtn.innerHTML = CLOSE_SVG;
      logoClearBtn.style.display = "none";
      logoClearBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        patchIntroCard({ logoImagePath: "" }, "hold");
        useStudioStore.getState().bumpFontReadyTick?.();
      });

      built.ctrlInner.appendChild(logoPreviewBox);
      built.ctrlInner.appendChild(pickBtn);
      built.ctrlInner.appendChild(logoClearBtn);
      badgeRow.insertAdjacentElement("afterend", built.row);
      logoRow = built.row;
    }

    const maybeCheckboxRow = logoRow.nextElementSibling;
    if (maybeCheckboxRow && /Dùng ảnh Logo/i.test(maybeCheckboxRow.firstElementChild?.textContent || "")) {
      for (const s of maybeCheckboxRow.querySelectorAll("span")) {
        if (/chọn ở mục dưới/i.test(s.textContent || "")) {
          s.textContent = "Hiển thị ảnh logo tròn trên bìa";
          break;
        }
      }
    }

    const { ic, wmPath } = getCurrentIntroState();
    const activePath = ic.useWatermarkLogo ? ic.logoImagePath || wmPath : "";
    const accent = ic.accentColor || "#FACC15";

    if (logoPreviewBox) {
      logoPreviewBox.style.borderColor = accent;
      if (activePath) {
        const nextSrc = `${API_BASE}/api/media/stream?path=${encodeURIComponent(activePath)}`;
        if (lastPreviewSrc !== nextSrc || !logoPreviewBox.querySelector("img")) {
          lastPreviewSrc = nextSrc;
          logoPreviewBox.innerHTML = "";
          const img = document.createElement("img");
          img.alt = "Logo bìa";
          img.src = nextSrc;
          logoPreviewBox.appendChild(img);
        }
      } else {
        lastPreviewSrc = "";
        const mono = computeMonogram(ic.badgeTitle);
        if (!logoPreviewBox.querySelector(".kmx-ic-logo-monogram") || logoPreviewBox.textContent !== mono) {
          logoPreviewBox.innerHTML = "";
          const span = document.createElement("span");
          span.className = "kmx-ic-logo-monogram";
          span.style.color = accent;
          span.textContent = mono;
          logoPreviewBox.appendChild(span);
        }
      }
    }
    if (logoPickLabel) {
      logoPickLabel.textContent = ic.logoImagePath ? ic.logoImagePath.split(/[\\/]/).pop() || "Logo bìa" : "Thay logo tròn...";
    }
    if (logoClearBtn) logoClearBtn.style.display = ic.logoImagePath ? "" : "none";
  };

  // --- Title Stroke (Viền chữ tiêu đề) Pro Controls ---
  let strokeUi = null;

  const getEffectiveTitleStrokePx = (ic) => {
    const basePx = getTemplateBaseTitleStrokePx(ic.templateId);
    if (ic.titleStrokeWidthPx !== null && Number.isFinite(ic.titleStrokeWidthPx)) {
      return round1(ic.titleStrokeWidthPx);
    }
    return round1(basePx * (ic.titleStrokeScalePct / 100));
  };

  const syncTitleStrokeUi = () => {
    const caseSelect = document.querySelector('[data-intro-text-case-select="true"]');
    if (!caseSelect) return;
    const caseRow = findPropRowAncestor(caseSelect);
    if (!caseRow?.parentElement) return;

    const nextSib = caseRow.nextElementSibling;
    const anchorRow =
      nextSib && /Giãn chữ|Viền/i.test(nextSib.firstElementChild?.textContent || "") ? nextSib : caseRow;
    const parent = anchorRow.parentElement;
    if (!parent) return;

    let groupEl = document.getElementById("kmx-intro-stroke-group");
    if (!groupEl || groupEl.parentElement !== parent) {
      groupEl?.remove();
      groupEl = document.createElement("div");
      groupEl.id = "kmx-intro-stroke-group";
      groupEl.className = "kmx-ic-stroke-group";
      groupEl.setAttribute("data-intro-stroke-controls", "true");

      // Header row: Toggle Stroke ON/OFF + effective px badge + Reset button
      const hdr = makePropRow("kmx-intro-stroke-header-row", "Viền tiêu đề", 2);
      hdr.row.classList.add("kmx-ic-stroke-header");

      const toggleLabel = document.createElement("label");
      toggleLabel.className = "kmx-ic-stroke-toggle";
      const toggleChk = document.createElement("input");
      toggleChk.type = "checkbox";
      toggleChk.setAttribute("data-intro-stroke-enabled", "true");
      toggleChk.addEventListener("change", () => {
        const { ic } = getCurrentIntroState();
        if (toggleChk.checked) {
          const eff = getEffectiveTitleStrokePx(ic);
          if (eff <= 0.05) {
            patchIntroCard(
              { titleStrokeEnabled: true, titleStrokeWidthPx: null, titleStrokeScalePct: 100, _strokePxSyncedScale: void 0 },
              "hold"
            );
          } else {
            patchIntroCard({ titleStrokeEnabled: true }, "hold");
          }
        } else {
          patchIntroCard({ titleStrokeEnabled: false }, "hold");
        }
      });
      const toggleText = document.createElement("span");
      toggleText.textContent = "Stroke";
      toggleLabel.appendChild(toggleChk);
      toggleLabel.appendChild(toggleText);

      const badge = document.createElement("span");
      badge.className = "kmx-ic-stroke-badge";

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "ks-btn ks-btn-icon-sm shrink-0 ml-auto";
      resetBtn.setAttribute("data-intro-stroke-reset", "true");
      resetBtn.title = "Khôi phục toàn bộ thông số viền mặc định của mẫu";
      resetBtn.innerHTML = RESET_SVG;
      resetBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        patchIntroCard(
          {
            titleStrokeEnabled: true,
            titleStrokeScalePct: 100,
            titleStrokeWidthPx: null,
            _strokePxSyncedScale: void 0,
            titleStrokeColor: "",
            titleStrokeOpacityPct: 100,
            titleStrokeJoin: "round",
            titleStrokeOuterWidth: 0,
            titleStrokeOuterColor: "#000000",
            titleStrokeShadowBlur: null,
            titleStrokeShadowColor: "",
            titleStrokeShadowOffsetY: null
          },
          "hold"
        );
      });

      hdr.ctrlInner.appendChild(toggleLabel);
      hdr.ctrlInner.appendChild(badge);
      hdr.ctrlInner.appendChild(resetBtn);
      groupEl.appendChild(hdr.row);

      // Detail rows (visible ONLY when title stroke is active)
      const details = document.createElement("div");
      details.id = "kmx-intro-stroke-details";

      // Row 1: Độ dày viền (px) + Kiểu góc viền (round / miter / bevel)
      const rWidth = makePropRow("kmx-intro-stroke-width-row", "Độ dày / Góc", 2);
      const widthField = createScrubNumberField({
        min: 0,
        max: 24,
        step: 0.5,
        decimals: 1,
        unit: "px",
        compact: true,
        title: "Kéo ngang chỉnh độ dày viền chữ tiêu đề (0.0 – 24.0 px)",
        getVal: () => getEffectiveTitleStrokePx(getCurrentIntroState().ic),
        onCommit: (v) => {
          const { ic } = getCurrentIntroState();
          const basePx = Math.max(0.5, getTemplateBaseTitleStrokePx(ic.templateId));
          const syncedPct = Math.round(clamp((v / basePx) * 100, 0, 300));
          patchIntroCard(
            {
              titleStrokeEnabled: v > 0.05,
              titleStrokeWidthPx: round1(v),
              titleStrokeScalePct: syncedPct,
              _strokePxSyncedScale: syncedPct
            },
            "hold"
          );
        }
      });
      const joinSelect = document.createElement("select");
      joinSelect.className = "kmx-ic-stroke-select";
      joinSelect.setAttribute("data-intro-stroke-join", "true");
      joinSelect.title = "Kiểu nối góc của nét viền chữ tiêu đề";
      for (const [val, lbl] of [
        ["round", "Bo tròn (Round)"],
        ["miter", "Góc nhọn (Miter)"],
        ["bevel", "Vát cạnh (Bevel)"]
      ]) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = lbl;
        joinSelect.appendChild(opt);
      }
      joinSelect.addEventListener("change", () => {
        patchIntroCard({ titleStrokeJoin: joinSelect.value }, "hold");
      });
      rWidth.ctrlInner.appendChild(widthField.wrap);
      rWidth.ctrlInner.appendChild(joinSelect);
      details.appendChild(rWidth.row);

      // Row 2: Màu viền + Độ rõ viền (%)
      const rCol = makePropRow("kmx-intro-stroke-color-row", "Màu / Độ rõ", 2);
      const colorSwatch = createColorSwatchControl({
        title: "Màu viền chữ tiêu đề",
        onCommit: (hex) => patchIntroCard({ titleStrokeColor: hex }, "hold")
      });
      const opacityField = createScrubNumberField({
        min: 0,
        max: 100,
        step: 5,
        decimals: 0,
        unit: "%",
        compact: true,
        title: "Độ rõ (Opacity) của viền chữ tiêu đề (0 – 100%)",
        getVal: () => getCurrentIntroState().ic.titleStrokeOpacityPct,
        onCommit: (v) => patchIntroCard({ titleStrokeOpacityPct: Math.round(v) }, "hold")
      });
      rCol.ctrlInner.appendChild(colorSwatch.wrap);
      const sep1 = document.createElement("span");
      sep1.className = "kmx-ic-sub-sep";
      sep1.textContent = "·";
      rCol.ctrlInner.appendChild(sep1);
      rCol.ctrlInner.appendChild(opacityField.wrap);
      details.appendChild(rCol.row);

      // Row 3: Viền kép ngoài (Outer Stroke 2)
      const rOuter = makePropRow("kmx-intro-stroke-outer-row", "Viền kép (2)", 2);
      const outerWidthField = createScrubNumberField({
        min: 0,
        max: 16,
        step: 0.5,
        decimals: 1,
        unit: "px",
        compact: true,
        title: "Độ dày lớp viền ngoài thứ 2 (0 = tắt viền kép)",
        getVal: () => getCurrentIntroState().ic.titleStrokeOuterWidth,
        onCommit: (v) => patchIntroCard({ titleStrokeOuterWidth: round1(v) }, "hold")
      });
      const outerColorSwatch = createColorSwatchControl({
        title: "Màu lớp viền ngoài thứ 2 (Viền kép)",
        onCommit: (hex) => {
          const { ic } = getCurrentIntroState();
          const patch = { titleStrokeOuterColor: hex };
          if (ic.titleStrokeOuterWidth <= 0.05) patch.titleStrokeOuterWidth = 2.0;
          patchIntroCard(patch, "hold");
        }
      });
      rOuter.ctrlInner.appendChild(outerWidthField.wrap);
      rOuter.ctrlInner.appendChild(outerColorSwatch.wrap);
      details.appendChild(rOuter.row);

      // Row 4: Đổ bóng / Phát sáng viền (Shadow Blur + Offset Y + Color)
      const rShadow = makePropRow("kmx-intro-stroke-shadow-row", "Bóng / Sáng", 2);
      const shadowBlurField = createScrubNumberField({
        min: 0,
        max: 32,
        step: 1,
        decimals: 0,
        unit: "px",
        compact: true,
        title: "Độ mờ bóng đổ / phát sáng sau viền tiêu đề (0 – 32 px)",
        getVal: () => {
          const v = getCurrentIntroState().ic.titleStrokeShadowBlur;
          return v !== null ? v : 6;
        },
        onCommit: (v) => patchIntroCard({ titleStrokeShadowBlur: Math.round(v) }, "hold")
      });
      const yTag = document.createElement("span");
      yTag.className = "kmx-ic-sub-tag";
      yTag.textContent = "Y:";
      const shadowOffYField = createScrubNumberField({
        min: -12,
        max: 16,
        step: 1,
        decimals: 0,
        unit: "px",
        compact: true,
        title: "Độ lệch dọc bóng đổ (Offset Y: -12 – 16 px)",
        getVal: () => {
          const v = getCurrentIntroState().ic.titleStrokeShadowOffsetY;
          return v !== null ? v : 2;
        },
        onCommit: (v) => patchIntroCard({ titleStrokeShadowOffsetY: Math.round(v) }, "hold")
      });
      const shadowColorSwatch = createColorSwatchControl({
        title: "Màu bóng đổ / phát sáng viền chữ tiêu đề",
        onCommit: (hex) => {
          const { ic } = getCurrentIntroState();
          const patch = { titleStrokeShadowColor: hex };
          if (ic.titleStrokeShadowBlur === 0) patch.titleStrokeShadowBlur = 8;
          patchIntroCard(patch, "hold");
        }
      });
      rShadow.ctrlInner.appendChild(shadowBlurField.wrap);
      rShadow.ctrlInner.appendChild(yTag);
      rShadow.ctrlInner.appendChild(shadowOffYField.wrap);
      rShadow.ctrlInner.appendChild(shadowColorSwatch.wrap);
      details.appendChild(rShadow.row);

      groupEl.appendChild(details);
      anchorRow.insertAdjacentElement("afterend", groupEl);

      strokeUi = {
        groupEl,
        toggleChk,
        badge,
        resetBtn,
        details,
        widthField,
        joinSelect,
        colorSwatch,
        opacityField,
        outerWidthField,
        outerColorSwatch,
        shadowBlurField,
        shadowOffYField,
        shadowColorSwatch
      };
    }

    if (!strokeUi) return;
    const { st, ic } = getCurrentIntroState();
    const rawIc = st?.subtitleStyle?.karamax?.decoration?.introCard || {};
    const effPx = getEffectiveTitleStrokePx(ic);
    const hasActiveStroke = Boolean(ic.titleStrokeEnabled && effPx > 0.05);

    strokeUi.toggleChk.checked = hasActiveStroke;
    strokeUi.badge.textContent = hasActiveStroke ? `${effPx.toFixed(1)} px` : "Không viền";
    strokeUi.badge.classList.toggle("is-off", !hasActiveStroke);
    strokeUi.details.style.display = hasActiveStroke ? "" : "none";

    const isModified = Boolean(
      !ic.titleStrokeEnabled ||
        ic.titleStrokeWidthPx !== null ||
        ic.titleStrokeScalePct !== 100 ||
        ic.titleStrokeOpacityPct !== 100 ||
        ic.titleStrokeJoin !== "round" ||
        ic.titleStrokeOuterWidth > 0.05 ||
        ic.titleStrokeShadowBlur !== null ||
        Boolean(ic.titleStrokeShadowColor) ||
        ic.titleStrokeShadowOffsetY !== null ||
        Boolean(rawIc.titleStrokeColor)
    );
    strokeUi.resetBtn.style.display = isModified ? "" : "none";

    if (hasActiveStroke) {
      strokeUi.widthField.syncText(effPx);
      if (document.activeElement !== strokeUi.joinSelect) {
        strokeUi.joinSelect.value = ic.titleStrokeJoin || "round";
      }
      strokeUi.colorSwatch.syncColor(ic.titleStrokeColor);
      strokeUi.opacityField.syncText(ic.titleStrokeOpacityPct);
      strokeUi.outerWidthField.syncText(ic.titleStrokeOuterWidth);
      strokeUi.outerColorSwatch.syncColor(ic.titleStrokeOuterColor || "#000000");
      strokeUi.shadowBlurField.syncText(ic.titleStrokeShadowBlur !== null ? ic.titleStrokeShadowBlur : 6);
      strokeUi.shadowOffYField.syncText(ic.titleStrokeShadowOffsetY !== null ? ic.titleStrokeShadowOffsetY : 2);
      strokeUi.shadowColorSwatch.syncColor(ic.titleStrokeShadowColor || "#000000");
    }
  };

  let rafScheduled = false;
  const scheduleSync = () => {
    if (rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(() => {
      rafScheduled = false;
      syncCustomTimingUi();
      syncLogoPickerUi();
      syncTitleStrokeUi();
    });
  };

  new MutationObserver((muts) => {
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    scheduleSync();
  }).observe(document.body, { childList: true, subtree: true });
  useStudioStore.subscribe((st, prev) => {
    if (st && prev && st.subtitleStyle !== prev.subtitleStyle) scheduleSync();
  });
  window.addEventListener("karastudio:introLogoLoaded", () => {
    try {
      useStudioStore.getState().bumpFontReadyTick?.();
      window.dispatchEvent(new CustomEvent("karastudio:previewIntroCard", { detail: { mode: "hold" } }));
    } catch { /* ignore */ }
  });

  scheduleSync();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initIntroCardProAddon, { once: true });
} else {
  initIntroCardProAddon();
}
