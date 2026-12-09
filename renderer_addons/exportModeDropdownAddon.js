// Karamax Export Tab Dropdown Mode Selector & Pixel Aspect Ratio Relocator Addon
// 1) Converts ALL stacked vertical sections in "Xuất tệp" (Thiết lập Xuất Video,
//    Xuất sang CapCut, Xuất Âm thanh rời) into a clean flat-dark dropdown selector.
// 2) Moves "Tỷ lệ điểm ảnh" (Pixel Aspect Ratio) out of "Màn hình (Screen)" and into
//    "Xuất Video" right above the Export button, synced 1:1 with Zustand store per project.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const STORAGE_KEY = "karamax_export_mode_v1";
const DEFAULT_ACTOR_KEY = "[Default]";

const PIXEL_ASPECT_RATIOS = [
  { value: "square", label: "Square Pixel (1.0)" },
  { value: "dv-pal", label: "D1/DV PAL (1.094)" },
  { value: "dv-ntsc", label: "D1/DV NTSC (0.909)" },
  { value: "hdv-1080", label: "HDV 1080 (1.333)" },
  { value: "anamorphic", label: "Anamorphic 2:1 (2.0)" }
];

function readPixelAspectRatio(state) {
  const v = state?.subtitleStyle?.karamax?.basic?.pixelAspectRatio;
  return PIXEL_ASPECT_RATIOS.some((o) => o.value === v) ? v : "square";
}

function writePixelAspectRatio(val) {
  const safe = PIXEL_ASPECT_RATIOS.some((o) => o.value === val) ? val : "square";
  const st = useStudioStore.getState();
  if (!st) return;
  if (typeof st.setKaramaxProperty === "function") {
    st.setKaramaxProperty(DEFAULT_ACTOR_KEY, "basic.pixelAspectRatio", safe);
  } else {
    const prev = st.subtitleStyle && typeof st.subtitleStyle === "object" ? st.subtitleStyle : {};
    const prevK = prev.karamax && typeof prev.karamax === "object" ? prev.karamax : {};
    const prevB = prevK.basic && typeof prevK.basic === "object" ? prevK.basic : {};
    useStudioStore.setState({
      subtitleStyle: {
        ...prev,
        karamax: {
          ...prevK,
          basic: {
            ...prevB,
            pixelAspectRatio: safe
          }
        }
      }
    });
  }
}

function ensureParInExportVideo(videoGroupEl) {
  if (!videoGroupEl) return;
  const submitBtn = videoGroupEl.querySelector('[data-export-submit-btn="true"]');
  if (!submitBtn || !submitBtn.parentElement) return;

  let wrap = videoGroupEl.querySelector('[data-kmx-export-par-wrap="true"]');
  let sel = wrap ? wrap.querySelector("select") : null;
  if (!wrap) {
    wrap = document.createElement("label");
    wrap.className = "block space-y-0.5 min-w-0 kmx-par-export-wrap";
    wrap.setAttribute("data-kmx-export-par-wrap", "true");

    const titleSpan = document.createElement("span");
    titleSpan.className = "block text-[10px] text-[var(--ks-text-secondary)] truncate";
    titleSpan.textContent = "Tỷ lệ điểm ảnh";

    sel = document.createElement("select");
    sel.className = "w-full min-w-0 ks-select";
    sel.setAttribute("data-export-par-select", "true");
    sel.setAttribute("aria-label", "Tỷ lệ điểm ảnh");
    for (const optDef of PIXEL_ASPECT_RATIOS) {
      const opt = document.createElement("option");
      opt.value = optDef.value;
      opt.textContent = optDef.label;
      sel.appendChild(opt);
    }
    sel.addEventListener("change", () => {
      writePixelAspectRatio(sel.value);
    });
    sel.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
    });

    wrap.appendChild(titleSpan);
    wrap.appendChild(sel);
    submitBtn.parentElement.insertBefore(wrap, submitBtn);
  }

  if (sel) {
    const curVal = readPixelAspectRatio(useStudioStore.getState());
    if (sel.value !== curVal) sel.value = curVal;
  }
}

function findSectionGroupInChild(childEl) {
  if (!childEl || childEl.nodeType !== 1) return null;
  if (childEl.getAttribute("data-kmx-export-mode-bar") === "true") return null;
  if (childEl.classList.contains("ks-group")) return childEl;
  return childEl.querySelector(":scope > .ks-group") || childEl.querySelector(".ks-group");
}

function classifyExportSection(wrapperEl, groupEl, index) {
  const headerBtn = groupEl?.firstElementChild;
  const rawTitle = String(headerBtn?.textContent || "").trim();
  if (/Thiết lập Xuất Video/i.test(rawTitle)) {
    return { id: "video", label: "Xuất Video (MP4 / Alpha / Chroma)", title: rawTitle };
  }
  if (wrapperEl?.getAttribute("data-capcut-export-section") === "true" || /Xuất sang CapCut/i.test(rawTitle)) {
    return { id: "capcut", label: "Xuất sang CapCut", title: rawTitle };
  }
  if (/Xuất Âm thanh/i.test(rawTitle)) {
    return { id: "audio", label: "Xuất Âm thanh rời (Beat / Vocal / Bản trộn)", title: rawTitle };
  }
  return { id: `section_${index}`, label: rawTitle || `Chức năng xuất #${index + 1}`, title: rawTitle };
}

function normalizeCapCutButtonLabel(groupEl) {
  if (!groupEl) return;
  const btns = groupEl.querySelectorAll("button");
  for (const btn of btns) {
    const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue && /Đẩy sang CapCut PC/i.test(node.nodeValue)) {
        node.nodeValue = node.nodeValue.replace(/Đẩy sang CapCut PC/gi, "Xuất sang CapCut");
      }
    }
  }
}

function loadSavedMode() {
  try {
    const v = window.localStorage.getItem(STORAGE_KEY);
    return v && typeof v === "string" ? v : "video";
  } catch {
    return "video";
  }
}

function saveMode(mode) {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

function findExportTabContainer() {
  const groups = document.querySelectorAll(".ks-group");
  for (const g of groups) {
    const btn = g.firstElementChild;
    if (btn && btn.tagName === "BUTTON" && /Thiết lập Xuất Video/i.test(btn.textContent || "")) {
      return g.parentElement || null;
    }
  }
  return null;
}

function ensureGroupExpanded(groupEl) {
  if (!groupEl) return;
  // SectionGroup renders: <div class="ks-group"><button>header</button>{open && <div>body</div>}</div>
  if (groupEl.children.length < 2) {
    const now = Date.now();
    const lastReq = Number(groupEl.dataset.kmxExpandReqAt || 0);
    if (now - lastReq < 300) return;
    groupEl.dataset.kmxExpandReqAt = String(now);
    const headerBtn = groupEl.firstElementChild;
    if (headerBtn && headerBtn.tagName === "BUTTON") {
      try {
        headerBtn.click();
      } catch {
        // ignore
      }
    }
  } else if (groupEl.dataset.kmxExpandReqAt) {
    delete groupEl.dataset.kmxExpandReqAt;
  }
}

function initExportModeDropdown() {
  if (window.__karamaxExportModeDropdownInstalled) return;
  window.__karamaxExportModeDropdownInstalled = true;

  let activeMode = loadSavedMode();
  let lastContainer = null;

  function applyExportMode(container, forcedMode = null) {
    if (!container || !container.isConnected) return;

    const descriptors = [];
    let idx = 0;
    for (const child of Array.from(container.children)) {
      const groupEl = findSectionGroupInChild(child);
      if (!groupEl) continue;
      descriptors.push({
        wrapperEl: child,
        groupEl,
        ...classifyExportSection(child, groupEl, idx++)
      });
    }
    if (descriptors.length === 0) return;

    if (forcedMode && descriptors.some((d) => d.id === forcedMode)) {
      activeMode = forcedMode;
      saveMode(activeMode);
    } else if (!descriptors.some((d) => d.id === activeMode)) {
      activeMode = descriptors[0].id;
    }

    // Ensure top dropdown bar is mounted & options are in sync
    let bar = container.querySelector('[data-kmx-export-mode-bar="true"]');
    let selectEl = bar ? bar.querySelector("select.kmx-expmode-select") : null;
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "kmx-expmode-bar";
      bar.setAttribute("data-kmx-export-mode-bar", "true");

      const lbl = document.createElement("label");
      lbl.className = "kmx-expmode-label";
      lbl.htmlFor = "kmx-export-mode-select";
      lbl.textContent = "Chức năng xuất";

      selectEl = document.createElement("select");
      selectEl.id = "kmx-export-mode-select";
      selectEl.className = "ks-select kmx-expmode-select";
      selectEl.setAttribute("aria-label", "Chọn chức năng xuất tệp");
      selectEl.addEventListener("change", () => {
        activeMode = selectEl.value;
        saveMode(activeMode);
        applyExportMode(container, activeMode);
        const scrollParent = container.closest(".overflow-y-auto");
        if (scrollParent) scrollParent.scrollTop = 0;
      });
      selectEl.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
      });

      bar.appendChild(lbl);
      bar.appendChild(selectEl);
      container.insertBefore(bar, container.firstChild);
    }

    const sig = descriptors.map((d) => `${d.id}:${d.label}`).join("|");
    if (selectEl && selectEl.dataset.kmxOptSig !== sig) {
      selectEl.innerHTML = "";
      for (const d of descriptors) {
        const opt = document.createElement("option");
        opt.value = d.id;
        opt.textContent = d.label;
        selectEl.appendChild(opt);
      }
      selectEl.dataset.kmxOptSig = sig;
    }
    if (selectEl && selectEl.value !== activeMode) {
      selectEl.value = activeMode;
    }

    for (const d of descriptors) {
      const isActive = d.id === activeMode;
      d.wrapperEl.classList.toggle("kmx-expmode-hidden", !isActive);
      d.groupEl.classList.toggle("kmx-expmode-active", isActive);
      if (d.id === "video") {
        ensureParInExportVideo(d.groupEl);
      } else if (d.id === "capcut") {
        normalizeCapCutButtonLabel(d.groupEl);
      }
      if (isActive) {
        ensureGroupExpanded(d.groupEl);
      }
    }
  }

  function syncExportTab(forcedMode = null) {
    const container = findExportTabContainer();
    if (!container) {
      lastContainer = null;
      return;
    }
    lastContainer = container;
    applyExportMode(container, forcedMode);
  }

  function setModeAndSync(mode) {
    if (!mode) return;
    activeMode = mode;
    saveMode(activeMode);
    syncExportTab(mode);
    window.setTimeout(() => syncExportTab(mode), 60);
    window.setTimeout(() => syncExportTab(mode), 180);
  }

  window.__karamaxSetExportMode = setModeAndSync;
  window.addEventListener("karastudio:focusVideoExport", () => setModeAndSync("video"));
  window.addEventListener("karastudio:focusCapCutExport", () => setModeAndSync("capcut"));
  window.addEventListener("karastudio:focusAudioExport", () => setModeAndSync("audio"));

  let rafPending = false;
  function scheduleSync() {
    if (rafPending) return;
    rafPending = true;
    window.requestAnimationFrame(() => {
      rafPending = false;
      syncExportTab(null);
    });
  }

  useStudioStore.subscribe((state, prev) => {
    if (
      state?.activeProjectId !== prev?.activeProjectId ||
      readPixelAspectRatio(state) !== readPixelAspectRatio(prev)
    ) {
      scheduleSync();
    }
  });

  const observer = new MutationObserver((muts) => {
    if (lastContainer && !lastContainer.isConnected) {
      lastContainer = null;
    }
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    if (lastContainer && lastContainer.isConnected) return;
    scheduleSync();
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    window.addEventListener("DOMContentLoaded", () => {
      observer.observe(document.body, { childList: true, subtree: true });
      scheduleSync();
    });
  }

  scheduleSync();
}

initExportModeDropdown();
