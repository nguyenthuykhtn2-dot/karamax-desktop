// Karamax Export Tab Dropdown Mode Selector Addon
// Converts the stacked vertical sections in "Xuất tệp" (Thiết lập Xuất Video,
// Xuất sang CapCut PC, Xuất Âm thanh rời) into a clean flat-dark dropdown selector
// so the user picks the export function they need with zero scrolling clutter.

const STORAGE_KEY = "karamax_export_mode_v1";

function classifySectionGroup(groupEl, index) {
  const headerBtn = groupEl?.firstElementChild;
  const rawTitle = String(headerBtn?.textContent || "").trim();
  if (/Thiết lập Xuất Video/i.test(rawTitle)) {
    return { id: "video", label: "Xuất Video (MP4 / Alpha / Chroma)", title: rawTitle };
  }
  if (/Xuất sang CapCut/i.test(rawTitle)) {
    return { id: "capcut", label: "Xuất sang CapCut PC", title: rawTitle };
  }
  if (/Xuất Âm thanh/i.test(rawTitle)) {
    return { id: "audio", label: "Xuất Âm thanh rời (Beat / Vocal / Bản trộn)", title: rawTitle };
  }
  return { id: `section_${index}`, label: rawTitle || `Chức năng xuất #${index + 1}`, title: rawTitle };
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

    const groups = Array.from(container.children).filter(
      (el) => el && el.classList && el.classList.contains("ks-group")
    );
    if (groups.length === 0) return;

    const descriptors = groups.map((el, idx) => ({
      el,
      ...classifySectionGroup(el, idx)
    }));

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
      d.el.classList.toggle("kmx-expmode-hidden", !isActive);
      d.el.classList.toggle("kmx-expmode-active", isActive);
      if (isActive) {
        ensureGroupExpanded(d.el);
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

  const observer = new MutationObserver(() => {
    if (lastContainer && !lastContainer.isConnected) {
      lastContainer = null;
    }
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
