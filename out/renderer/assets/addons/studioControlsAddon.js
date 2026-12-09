// Karamax Studio Controls Addon
// Keeps the frozen renderer bundle untouched while adding two UX upgrades:
//  1) Per-video preview background mode (Nền Video / Nền Ca-rô):
//     Scopes `previewBackgroundMode` to each individual project tab instead of
//     applying globally across all open videos, with localStorage persistence.
//  2) Direct click-to-edit Tone indicator:
//     Clicking the Tone value (e.g. "0st") opens an inline numeric editor right
//     over the readout while preserving drag-scrubbing and mouse-wheel nudging.

import { u as useStudioStore } from "../index-BMfrwukX.js";
import { installSmoothScrubberThrottle } from "./smoothColorPicker.js";

const BG_STORAGE_KEY = "karamax_preview_bg_by_project_v1";
const TONE_MIN = -12;
const TONE_MAX = 12;
const DRAG_THRESHOLD_PX = 4;

// ---------------------------------------------------------------------------
// 1) Per-project previewBackgroundMode ("video" | "checkerboard")
// ---------------------------------------------------------------------------
function loadBgModeMap() {
  try {
    const raw = window.localStorage.getItem(BG_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === "string" && k && v === "checkerboard") {
        clean[k] = "checkerboard";
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function saveBgModeMap(map) {
  try {
    window.localStorage.setItem(BG_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

function initPerProjectBackgroundMode() {
  const bgMap = loadBgModeMap();
  let isSyncingBg = false;

  const getProjectBgMode = (projectId) => {
    if (!projectId) return "video";
    return bgMap[projectId] === "checkerboard" ? "checkerboard" : "video";
  };

  const setProjectBgMode = (projectId, mode) => {
    if (!projectId) return;
    if (mode === "checkerboard") {
      if (bgMap[projectId] !== "checkerboard") {
        bgMap[projectId] = "checkerboard";
        saveBgModeMap(bgMap);
      }
    } else if (Object.prototype.hasOwnProperty.call(bgMap, projectId)) {
      delete bgMap[projectId];
      saveBgModeMap(bgMap);
    }
  };

  const pruneDeletedProjects = (state) => {
    if (!state || !state.workspaceHydrated || !Array.isArray(state.projects) || state.projects.length === 0) {
      return;
    }
    const validIds = new Set(state.projects.map((p) => p && p.id).filter(Boolean));
    if (state.activeProjectId) validIds.add(state.activeProjectId);
    let changed = false;
    for (const key of Object.keys(bgMap)) {
      if (!validIds.has(key)) {
        delete bgMap[key];
        changed = true;
      }
    }
    if (changed) saveBgModeMap(bgMap);
  };

  const syncModeForActiveProject = (state) => {
    if (!state) return;
    const desired = getProjectBgMode(state.activeProjectId);
    if (state.previewBackgroundMode !== desired) {
      isSyncingBg = true;
      try {
        useStudioStore.setState({ previewBackgroundMode: desired });
      } finally {
        isSyncingBg = false;
      }
    }
  };

  // Sync initial store state immediately
  syncModeForActiveProject(useStudioStore.getState());

  useStudioStore.subscribe((state, prevState) => {
    if (!state || !prevState) return;

    // Project tab switched, created, deleted, hydrated, or batch mounted/detached
    if (state.activeProjectId !== prevState.activeProjectId) {
      syncModeForActiveProject(state);
      pruneDeletedProjects(state);
      return;
    }

    // Prune map once hydration completes or project list shrinks
    if (
      (state.workspaceHydrated && !prevState.workspaceHydrated) ||
      (state.projects !== prevState.projects && state.projects.length < prevState.projects.length)
    ) {
      pruneDeletedProjects(state);
    }

    // User toggled background mode on the currently active video only
    if (!isSyncingBg && state.previewBackgroundMode !== prevState.previewBackgroundMode) {
      setProjectBgMode(state.activeProjectId, state.previewBackgroundMode);
    }
  });
}

// ---------------------------------------------------------------------------
// 2) Direct click-to-edit Tone indicator
// ---------------------------------------------------------------------------
function normalizeSemitoneValue(rawText) {
  if (typeof rawText !== "string") return null;
  const cleaned = rawText
    .trim()
    .replace(/[\u2212\u2013\u2014]/g, "-") // Unicode minus/dash -> ASCII minus
    .replace(/st$/i, "")
    .replace(",", ".")
    .trim();
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  const clamped = Math.max(TONE_MIN, Math.min(TONE_MAX, parsed));
  const rounded = Math.round(clamped * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatEditableTone(val) {
  const num = Number.isFinite(Number(val)) ? Number(val) : 0;
  const clean = Math.round(num * 10) / 10;
  if (clean === 0) return "0";
  return clean > 0 ? `+${clean}` : `${clean}`;
}

function applyToneShift(nextVal) {
  const st = useStudioStore.getState();
  if (!st || !st.currentVideo) return;
  const clean = Math.max(TONE_MIN, Math.min(TONE_MAX, Math.round(nextVal * 10) / 10));
  const normalized = Object.is(clean, -0) ? 0 : clean;
  if (typeof st.setMixer === "function") {
    st.setMixer({ pitchShift: normalized });
  } else {
    useStudioStore.setState({ pitchShift: normalized });
  }
  if (typeof window !== "undefined" && window.__livePitchEngine && Math.abs(normalized) >= 0.05) {
    try {
      window.__livePitchEngine.resumeIfActive();
    } catch {
      // Ignore AudioContext resume errors outside user gesture
    }
  }
}

function injectControlsCss() {
  if (document.getElementById("karamax-studio-controls-style")) return;
  const style = document.createElement("style");
  style.id = "karamax-studio-controls-style";
  style.textContent = [
    ".ks-scrubber[data-karamax-tone-scrubber='true'] .ks-scrubber-val {",
    "  cursor: text !important;",
    "}",
    ".ks-scrubber[data-karamax-tone-scrubber='true'] .ks-scrubber-label {",
    "  cursor: pointer;",
    "}",
    "#karamax-tone-inline-input {",
    "  position: fixed;",
    "  z-index: 9999;",
    "  box-sizing: border-box;",
    "  padding: 0 4px;",
    "  border-radius: 3px;",
    "  border: 1px solid var(--ks-accent-bright, #4B9CF5);",
    "  background-color: var(--ks-bg-well, #161616);",
    "  color: var(--ks-text-primary, #E6E6E6);",
    '  font-family: "JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, monospace;',
    "  font-variant-numeric: tabular-nums;",
    "  font-size: 10.5px;",
    "  font-weight: 600;",
    "  text-align: right;",
    "  outline: none;",
    "}"
  ].join("\n");
  (document.head || document.documentElement).appendChild(style);
}

function initToneDirectEditor() {
  injectControlsCss();

  let activeInput = null;
  let activeSpan = null;
  let originalValue = 0;
  let originProjectId = null;
  let isClosing = false;

  const isToneValSpan = (el) => {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (!el.classList || !el.classList.contains("ks-scrubber-val")) return false;
    const scrubber = el.closest(".ks-scrubber");
    if (!scrubber) return false;
    const labelEl = scrubber.querySelector(".ks-scrubber-label");
    return Boolean(labelEl && labelEl.textContent && labelEl.textContent.trim() === "Tone");
  };

  const isToneLabelEl = (el) => {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (!el.classList || !el.classList.contains("ks-scrubber-label")) return false;
    return Boolean(el.textContent && el.textContent.trim() === "Tone" && el.closest(".ks-scrubber"));
  };

  const enhanceVisibleControls = () => {
    // Annotate Tone scrubber for cursor styling & clearer tooltip
    const scrubbers = document.querySelectorAll(".ks-scrubber");
    for (const sc of scrubbers) {
      const labelEl = sc.querySelector(".ks-scrubber-label");
      if (labelEl && labelEl.textContent && labelEl.textContent.trim() === "Tone") {
        if (sc.getAttribute("data-karamax-tone-scrubber") !== "true") {
          sc.setAttribute("data-karamax-tone-scrubber", "true");
          sc.setAttribute(
            "title",
            "Nhấn vào chỉ số để nhập Tone trực tiếp (-12st → +12st) · Kéo trái/phải hoặc lăn chuột để chỉnh nhanh · Double-click chữ Tone để về 0st"
          );
        }
      }
    }

    // Clarify background-mode button tooltip so users know it applies per video
    const bgBtn = document.querySelector('[data-stage-hud="true"] button');
    if (bgBtn) {
      const title = bgBtn.getAttribute("title") || "";
      if (title.includes("Đổi nền Video gốc") && !title.includes("video hiện tại")) {
        bgBtn.setAttribute("title", "Đổi nền Video gốc / Nền Ca-rô trong suốt (chỉ áp dụng cho video hiện tại)");
      }
    }
  };

  const positionInputOverSpan = () => {
    if (!activeInput || !activeSpan || !document.contains(activeSpan)) return;
    const rect = activeSpan.getBoundingClientRect();
    const width = Math.max(46, Math.ceil(rect.width) + 10);
    const height = Math.max(20, Math.ceil(rect.height) + 4);
    const left = Math.max(4, Math.round(rect.right - width + 2));
    const top = Math.max(4, Math.round(rect.top + (rect.height - height) / 2));
    activeInput.style.width = `${width}px`;
    activeInput.style.height = `${height}px`;
    activeInput.style.left = `${left}px`;
    activeInput.style.top = `${top}px`;
  };

  const closeEditor = ({ commit = true, restoreOriginal = false } = {}) => {
    if (isClosing || !activeInput) return;
    isClosing = true;
    const inputEl = activeInput;
    const prevProjectId = originProjectId;
    const prevVal = originalValue;
    activeInput = null;
    activeSpan = null;
    originProjectId = null;

    try {
      const st = useStudioStore.getState();
      const sameProject = st && st.activeProjectId === prevProjectId && Boolean(st.currentVideo);
      if (sameProject) {
        if (restoreOriginal) {
          applyToneShift(prevVal);
        } else if (commit) {
          const parsed = normalizeSemitoneValue(inputEl.value);
          if (parsed !== null) {
            applyToneShift(parsed);
          }
        }
      }
    } finally {
      window.removeEventListener("resize", positionInputOverSpan);
      window.removeEventListener("scroll", positionInputOverSpan, true);
      if (inputEl.parentNode) inputEl.parentNode.removeChild(inputEl);
      isClosing = false;
    }
  };

  const openEditor = (spanEl) => {
    const st = useStudioStore.getState();
    if (!st || !st.currentVideo) return;

    if (activeInput) {
      closeEditor({ commit: true });
    }

    activeSpan = spanEl;
    originalValue = Number(st.pitchShift) || 0;
    originProjectId = st.activeProjectId;

    const input = document.createElement("input");
    input.id = "karamax-tone-inline-input";
    input.type = "text";
    input.inputMode = "decimal";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.setAttribute("aria-label", "Nhập chỉ số Tone (semitones)");
    input.value = formatEditableTone(originalValue);

    const stepTone = (delta) => {
      const base = normalizeSemitoneValue(input.value);
      const cur = base !== null ? base : Number(useStudioStore.getState().pitchShift) || 0;
      const next = Math.max(TONE_MIN, Math.min(TONE_MAX, Math.round((cur + delta) * 10) / 10));
      const clean = Object.is(next, -0) ? 0 : next;
      input.value = formatEditableTone(clean);
      input.select();
      applyToneShift(clean);
    };

    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        closeEditor({ commit: true });
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        closeEditor({ commit: false, restoreOriginal: true });
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        stepTone(ev.shiftKey ? 0.5 : 1);
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        stepTone(ev.shiftKey ? -0.5 : -1);
      }
    });

    input.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const dir = ev.deltaY < 0 ? 1 : -1;
      stepTone(ev.shiftKey ? dir * 0.5 : dir);
    }, { passive: false });

    input.addEventListener("blur", () => {
      closeEditor({ commit: true });
    });

    input.addEventListener("mousedown", (ev) => {
      ev.stopPropagation();
    });

    activeInput = input;
    document.body.appendChild(input);
    positionInputOverSpan();

    window.addEventListener("resize", positionInputOverSpan);
    window.addEventListener("scroll", positionInputOverSpan, true);

    input.focus();
    input.select();
  };

  // Detect click (without drag) on Tone readout span
  document.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    const target = ev.target;
    if (!isToneValSpan(target)) return;

    const st = useStudioStore.getState();
    if (!st || !st.currentVideo) return;

    const startX = ev.clientX;
    const startY = ev.clientY;
    let moved = false;

    const onMove = (mv) => {
      if (Math.hypot(mv.clientX - startX, mv.clientY - startY) > DRAG_THRESHOLD_PX) {
        moved = true;
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
      if (!moved) {
        // Defer one microtask so React's mouseup handler finishes clearing cursor/userSelect
        queueMicrotask(() => {
          if (document.contains(target)) {
            openEditor(target);
          }
        });
      }
    };

    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseup", onUp, true);
  }, true);

  // Double-clicking the "Tone" label resets Tone back to 0st
  document.addEventListener("dblclick", (ev) => {
    if (!isToneLabelEl(ev.target)) return;
    const st = useStudioStore.getState();
    if (!st || !st.currentVideo) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (activeInput) closeEditor({ commit: false });
    applyToneShift(0);
  }, true);

  // Cancel editor safely if user switches project tab or removes video
  useStudioStore.subscribe((state, prevState) => {
    if (!activeInput || !state || !prevState) return;
    if (state.activeProjectId !== prevState.activeProjectId || !state.currentVideo) {
      closeEditor({ commit: false, restoreOriginal: false });
    }
  });

  // Keep control attributes/tooltips enhanced across React re-renders
  const root = document.getElementById("root") || document.body;
  enhanceVisibleControls();
  if (root) {
    let timer = null;
    const observer = new MutationObserver((muts) => {
      if (timer !== null) return;
      if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
      timer = setTimeout(() => {
        timer = null;
        window.requestAnimationFrame(enhanceVisibleControls);
      }, 100);
    });
    observer.observe(root, { subtree: true, childList: true });
  }
}

function syncCtcGlobalOptionInDom() {
  const st = useStudioStore.getState();
  const desired = String(st?.ctcEngine || "auto");
  const selects = document.querySelectorAll('select:has(option[value="wav2vec2_vi"])');
  for (const sel of selects) {
    if (!sel.querySelector('option[value="qwen3_global"]')) {
      const opt = document.createElement("option");
      opt.value = "qwen3_global";
      opt.textContent = "Karamax Sync Global (11 ngôn ngữ quốc tế)";
      sel.appendChild(opt);
    }
    if (desired === "qwen3_global" && sel.value !== "qwen3_global") {
      sel.value = "qwen3_global";
    }
  }
}

function initGlobalSyncSelectMirror() {
  syncCtcGlobalOptionInDom();
  useStudioStore.subscribe((st, prev) => {
    if (st?.ctcEngine !== prev?.ctcEngine) syncCtcGlobalOptionInDom();
  });
  const root = document.getElementById("root") || document.body;
  if (root) {
    let timer = null;
    const obs = new MutationObserver((muts) => {
      if (timer !== null) return;
      if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
      timer = setTimeout(() => {
        timer = null;
        window.requestAnimationFrame(syncCtcGlobalOptionInDom);
      }, 120);
    });
    obs.observe(root, { subtree: true, childList: true });
  }
}

function bootstrap() {
  installSmoothScrubberThrottle(useStudioStore);
  initPerProjectBackgroundMode();
  initToneDirectEditor();
  initGlobalSyncSelectMirror();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
} else {
  bootstrap();
}
