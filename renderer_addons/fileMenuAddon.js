// Karamax Pro Hierarchical File Menu Addon
// Renders a clean Karamax Workstation / Premiere-style "Tệp" menu with hover flyout submenus
// (Nhập ▸, Xuất ▸, Dự án gần đây ▸) and clean labels free of extension clutter,
// while delegating 100% of actions to the mounted native React handlers.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const RECENT_PROJECTS_KEY = "karamax_recent_projects_v1";
const MAX_RECENT_PROJECTS = 10;
const PORTAL_ID = "karamax-pro-file-menu";
const API_FALLBACK_ORIGIN = "http://127.0.0.1:3008";

// ---------------------------------------------------------------------------
// Recent .ksproj tracking (auto-captured via /api/projects/save-file & load-file)
// ---------------------------------------------------------------------------
function loadRecentProjects() {
  try {
    const raw = window.localStorage.getItem(RECENT_PROJECTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((p) => typeof p === "string" && p.trim().length > 0).slice(0, MAX_RECENT_PROJECTS);
  } catch {
    return [];
  }
}

function saveRecentProjects(list) {
  try {
    window.localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(list.slice(0, MAX_RECENT_PROJECTS)));
  } catch {
    // Ignore storage quota errors
  }
}

function recordRecentProject(filePath) {
  if (typeof filePath !== "string") return;
  const clean = filePath.trim();
  if (!clean) return;
  const keyLow = clean.toLowerCase();
  const prev = loadRecentProjects().filter((p) => p.toLowerCase() !== keyLow);
  prev.unshift(clean);
  saveRecentProjects(prev.slice(0, MAX_RECENT_PROJECTS));
}

function installRecentProjectFetchHook() {
  if (typeof window.fetch !== "function" || window.__karamaxRecentFetchHooked) return;
  window.__karamaxRecentFetchHooked = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = function hookedFetch(input, init) {
    const url = typeof input === "string" ? input : input && typeof input.url === "string" ? input.url : "";
    let trackedPath = null;
    if (/\/api\/projects\/(?:save-file|load-file)(?:\?|$)/i.test(url) && init && typeof init.body === "string") {
      try {
        const parsed = JSON.parse(init.body);
        if (parsed && typeof parsed.filePath === "string" && parsed.filePath.trim()) {
          trackedPath = parsed.filePath.trim();
        }
      } catch {
        // Ignore non-JSON body
      }
    }
    const promise = origFetch(input, init);
    if (trackedPath) {
      promise
        .then((res) => {
          if (res && res.ok) recordRecentProject(trackedPath);
        })
        .catch(() => {});
    }
    return promise;
  };
}

// ---------------------------------------------------------------------------
// Native File menu button resolution & helper actions
// ---------------------------------------------------------------------------
function resolveNativeButtons(nativeMenu) {
  const buttons = Array.from(nativeMenu.children).filter(
    (el) => el.tagName === "BUTTON" && el.id !== PORTAL_ID
  );
  const findBy = (pred) => buttons.find(pred) || null;
  const textOf = (b) => (b.textContent || "").replace(/\s+/g, " ").trim();
  const titleOf = (b) => (b.getAttribute("title") || "").trim();

  return {
    newProject: findBy((b) => /\bCtrl\+N\b/i.test(textOf(b))),
    openMedia: findBy((b) => /\bCtrl\+O\b/i.test(textOf(b))),
    removeMedia: findBy((b) => /Xóa nhạc/i.test(textOf(b))),
    saveNow: findBy((b) => /\bCtrl\+S\b/i.test(textOf(b)) && !/Shift/i.test(textOf(b))),
    saveProjectAs: findBy((b) => /\.ksproj/i.test(textOf(b)) && /(?:Xuất|Lưu)/i.test(textOf(b))),
    openProject: findBy((b) => /\.ksproj/i.test(textOf(b)) && /Mở/i.test(textOf(b))),
    importSub: findBy((b) => /Nhập phụ đề/i.test(textOf(b))),
    exportSub: findBy((b) => /\(\.kmx\)/i.test(titleOf(b)) || /Ctrl\+Shift\+S/i.test(textOf(b))),
    exportCapCut: findBy((b) => b.getAttribute("data-menu-export-capcut") === "true"),
    installAdobe: findBy((b) => /KaramaxImporter/i.test(titleOf(b)) || /Plugin Adobe/i.test(textOf(b))),
    closeProject: findBy((b) => /\bCtrl\+W\b/i.test(textOf(b))),
    quitApp: findBy((b) => /\bAlt\+F4\b/i.test(textOf(b)))
  };
}

function closeNativeFileMenu(nativeMenu) {
  const toggleBtn = nativeMenu && nativeMenu.previousElementSibling;
  if (toggleBtn && toggleBtn.tagName === "BUTTON") {
    toggleBtn.click();
  }
}

function flushWorkspaceAutosave() {
  try {
    const st = useStudioStore.getState();
    if (!st || typeof st.getWorkspaceSnapshot !== "function" || !st.workspaceHydrated) return;
    const snapshot = st.getWorkspaceSnapshot();
    void fetch(`${API_FALLBACK_ORIGIN}/api/projects/workspace`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snapshot)
    })
      .then((res) => {
        if (res.ok && typeof st.setAutoSaveState === "function") {
          st.setAutoSaveState("saved", Date.now());
        }
      })
      .catch(() => {});
  } catch {
    // Non-fatal
  }
}

function triggerAddAudioTrack(nativeMenu) {
  closeNativeFileMenu(nativeMenu);
  const addLaneBtn = document.querySelector('[data-add-audio-lane-btn="true"]');
  if (addLaneBtn && typeof addLaneBtn.click === "function") {
    addLaneBtn.click();
    return;
  }
  const st = useStudioStore.getState();
  if (st && typeof st.setStatusBanner === "function") {
    st.setStatusBanner("Hãy mở thanh Timeline để thêm tệp âm thanh.");
  }
}

function triggerOpenVideoExportPanel(nativeMenu) {
  closeNativeFileMenu(nativeMenu);
  const tabs = Array.from(document.querySelectorAll("button.ks-tab"));
  const exportTab = tabs.find((b) => /Xuất tệp/i.test(b.textContent || ""));
  if (exportTab) {
    exportTab.click();
    window.requestAnimationFrame(() => {
      const submitBtn = document.querySelector('[data-export-submit-btn="true"]');
      const scrollParent = submitBtn && submitBtn.closest(".overflow-y-auto");
      if (scrollParent) scrollParent.scrollTop = 0;
    });
  }
}

async function openRecentProjectByPath(nativeMenu, filePath) {
  closeNativeFileMenu(nativeMenu);
  const st = useStudioStore.getState();
  try {
    const res = await fetch(`${API_FALLBACK_ORIGIN}/api/projects/load-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePath })
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.project) {
      throw new Error(data.error || "Không tìm thấy hoặc tệp dự án không hợp lệ");
    }
    window.dispatchEvent(new CustomEvent("karastudio:pause"));
    if (typeof st.importProjectData === "function") {
      st.importProjectData(data.project);
    }
    recordRecentProject(filePath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (st && typeof st.setStatusBanner === "function") {
      st.setStatusBanner(`Không thể mở dự án gần đây: ${msg}`);
    }
  }
}

// ---------------------------------------------------------------------------
// DOM Builders for the Pro File Menu & Flyouts
// ---------------------------------------------------------------------------
function makeItem({ label, shortcut = "", danger = false, disabled = false, title = "", onClick }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `kmx-fm-item${danger ? " is-danger" : ""}`;
  btn.disabled = Boolean(disabled);
  if (title) btn.title = title;

  const lbl = document.createElement("span");
  lbl.textContent = label;
  btn.appendChild(lbl);

  if (shortcut) {
    const key = document.createElement("span");
    key.className = "kmx-fm-key";
    key.textContent = shortcut;
    btn.appendChild(key);
  }

  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!btn.disabled && typeof onClick === "function") onClick();
  });
  return btn;
}

function makeSep() {
  const div = document.createElement("div");
  div.className = "kmx-fm-sep";
  return div;
}

function clampSubmenuIntoViewport(subEl) {
  subEl.style.top = "-4px";
  const rect = subEl.getBoundingClientRect();
  const overflowBottom = rect.bottom - (window.innerHeight - 8);
  if (overflowBottom > 0) {
    subEl.style.top = `${Math.round(-4 - overflowBottom)}px`;
  }
}

function makeSubmenuGroup({ label, isRecent = false, items, onOpenGroup }) {
  const group = document.createElement("div");
  group.className = "kmx-fm-group";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "kmx-fm-item";

  const lbl = document.createElement("span");
  lbl.textContent = label;
  trigger.appendChild(lbl);

  const arrow = document.createElement("span");
  arrow.className = "kmx-fm-arrow";
  arrow.textContent = "▸";
  trigger.appendChild(arrow);

  const sub = document.createElement("div");
  sub.className = `kmx-fm-sub${isRecent ? " is-recent" : ""}`;
  for (const child of items) sub.appendChild(child);

  group.appendChild(trigger);
  group.appendChild(sub);

  group.addEventListener("mouseenter", () => {
    onOpenGroup(group);
    clampSubmenuIntoViewport(sub);
  });
  trigger.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    onOpenGroup(group);
    clampSubmenuIntoViewport(sub);
  });

  return group;
}

function buildProFileMenu(nativeMenu) {
  const native = resolveNativeButtons(nativeMenu);
  const root = document.createElement("div");
  root.id = PORTAL_ID;

  const groups = [];
  const openOnlyGroup = (target) => {
    for (const g of groups) {
      g.classList.toggle("is-open", g === target);
    }
  };
  const closeAllGroups = () => openOnlyGroup(null);

  const addDirect = (opts) => {
    const el = makeItem(opts);
    el.addEventListener("mouseenter", closeAllGroups);
    root.appendChild(el);
    return el;
  };

  const clickNative = (btn) => () => {
    if (btn && !btn.disabled) btn.click();
  };

  // Block 1: New / Open Project
  addDirect({ label: "Dự án mới", shortcut: "Ctrl+N", onClick: clickNative(native.newProject) });
  addDirect({ label: "Mở dự án...", onClick: clickNative(native.openProject) });
  root.appendChild(makeSep());

  // Block 2: Save / Save Project As
  addDirect({ label: "Lưu dự án", shortcut: "Ctrl+S", onClick: clickNative(native.saveNow) });
  addDirect({
    label: "Lưu dự án thành...",
    onClick: () => {
      flushWorkspaceAutosave();
      if (native.saveProjectAs) native.saveProjectAs.click();
    }
  });
  root.appendChild(makeSep());

  // Block 3: Import ▸ / Export ▸
  const importItems = [
    makeItem({
      label: "Tệp phụ đề...",
      title: "Nhập phụ đề (.KMX, .ASS, .LRC, .SRT)",
      onClick: clickNative(native.importSub)
    }),
    makeItem({
      label: "Tệp Video / Nhạc...",
      shortcut: "Ctrl+O",
      onClick: clickNative(native.openMedia)
    }),
    makeItem({
      label: "Tệp âm thanh...",
      title: "Thêm line âm thanh mới trên Timeline",
      onClick: () => triggerAddAudioTrack(nativeMenu)
    }),
    makeSep(),
    makeItem({
      label: "Xóa nhạc / Video khỏi dự án",
      disabled: Boolean(native.removeMedia && native.removeMedia.disabled),
      onClick: clickNative(native.removeMedia)
    })
  ];
  const importGroup = makeSubmenuGroup({ label: "Nhập", items: importItems, onOpenGroup: openOnlyGroup });
  groups.push(importGroup);
  root.appendChild(importGroup);

  const exportItems = [
    makeItem({
      label: "Tệp phụ đề...",
      shortcut: "Ctrl+Shift+S",
      disabled: Boolean(native.exportSub && native.exportSub.disabled),
      title: "Xuất phụ đề (.KMX cho Premiere / AE, .ASS, .LRC, .SRT)",
      onClick: clickNative(native.exportSub)
    }),
    makeItem({
      label: "Tệp Video...",
      title: "Mở bảng Xuất tệp Video (MP4 / MOV / ProRes Alpha)",
      onClick: () => triggerOpenVideoExportPanel(nativeMenu)
    }),
    makeItem({
      label: "Dự án CapCut PC...",
      onClick: clickNative(native.exportCapCut)
    })
  ];
  const exportGroup = makeSubmenuGroup({ label: "Xuất", items: exportItems, onOpenGroup: openOnlyGroup });
  groups.push(exportGroup);
  root.appendChild(exportGroup);
  root.appendChild(makeSep());

  // Block 4: Recent Projects ▸
  const recentPaths = loadRecentProjects();
  const recentItems = [];
  if (recentPaths.length > 0) {
    recentPaths.forEach((fp, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kmx-fm-item";
      btn.title = fp;
      const span = document.createElement("span");
      span.className = "kmx-fm-recent-text";
      span.textContent = `${idx + 1}  ${fp}`;
      btn.appendChild(span);
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void openRecentProjectByPath(nativeMenu, fp);
      });
      recentItems.push(btn);
    });
    recentItems.push(makeSep());
    recentItems.push(
      makeItem({
        label: "Xóa danh sách gần đây",
        onClick: () => {
          saveRecentProjects([]);
          closeNativeFileMenu(nativeMenu);
        }
      })
    );
  } else {
    const st = useStudioStore.getState();
    const tabProjects = Array.isArray(st?.projects)
      ? st.projects
          .filter((p) => p && p.origin !== "batch")
          .slice()
          .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
          .slice(0, MAX_RECENT_PROJECTS)
      : [];
    if (tabProjects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "kmx-fm-empty";
      empty.textContent = "Chưa có dự án gần đây";
      recentItems.push(empty);
    } else {
      tabProjects.forEach((proj, idx) => {
        const displayPath = proj.currentVideo?.filePath || proj.name || `Dự án ${idx + 1}`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "kmx-fm-item";
        btn.title = displayPath;
        const span = document.createElement("span");
        span.className = "kmx-fm-recent-text";
        span.textContent = `${idx + 1}  ${displayPath}`;
        btn.appendChild(span);
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          closeNativeFileMenu(nativeMenu);
          if (typeof st.switchProject === "function") {
            st.switchProject(proj.id);
          }
        });
        recentItems.push(btn);
      });
    }
  }
  const recentGroup = makeSubmenuGroup({
    label: "Dự án gần đây",
    isRecent: true,
    items: recentItems,
    onOpenGroup: openOnlyGroup
  });
  groups.push(recentGroup);
  root.appendChild(recentGroup);
  root.appendChild(makeSep());

  // Block 5: Adobe Plugin (kept as-is) + Close Project
  addDirect({
    label: "Cài Plugin Adobe (Premiere / AE)...",
    onClick: clickNative(native.installAdobe)
  });
  addDirect({
    label: "Đóng / Xóa dự án hiện tại",
    shortcut: "Ctrl+W",
    danger: true,
    onClick: clickNative(native.closeProject)
  });
  root.appendChild(makeSep());

  // Block 6: Quit
  addDirect({ label: "Thoát Karamax", shortcut: "Alt+F4", onClick: clickNative(native.quitApp) });

  return root;
}

function mountIfFileMenuOpen() {
  const capcutMarker = document.querySelector('.ks-menu [data-menu-export-capcut="true"]');
  if (!capcutMarker) return;
  const nativeMenu = capcutMarker.closest(".ks-menu");
  if (!nativeMenu || nativeMenu.querySelector(`#${PORTAL_ID}`)) return;
  nativeMenu.appendChild(buildProFileMenu(nativeMenu));
}

function initProFileMenu() {
  installRecentProjectFetchHook();
  mountIfFileMenuOpen();

  const root = document.getElementById("root") || document.body;
  if (!root) return;
  const observer = new MutationObserver(() => {
    mountIfFileMenuOpen();
  });
  observer.observe(root, { subtree: true, childList: true });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initProFileMenu, { once: true });
} else {
  initProFileMenu();
}
