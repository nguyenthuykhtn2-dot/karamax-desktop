// Karamax Pro Hierarchical File Menu Addon (v1.5.6 — Complete & Mode-Safe)
// Renders a clean Karamax Workstation / Premiere-style "Tệp" menu with hover flyout submenus
// (Nhập ▸, Xuất ▸, Dự án gần đây ▸), CapCut-style Project Manager trigger, and reliable handlers
// that work across Single mode, Batch mode, and empty-project states without dead buttons.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const RECENT_PROJECTS_KEY = "karamax_recent_projects_v1";
const MAX_RECENT_PROJECTS = 10;
const PORTAL_ID = "karamax-pro-file-menu";
const API_BASE = "http://127.0.0.1:3008";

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
// Native File menu button resolution (handles both raw & brandOverride-rewritten labels)
// ---------------------------------------------------------------------------
function resolveNativeButtons(nativeMenu) {
  const buttons = Array.from(nativeMenu.children).filter(
    (el) => el.tagName === "BUTTON" && el.id !== PORTAL_ID
  );
  const findBy = (pred) => buttons.find(pred) || null;
  const textOf = (b) => (b.textContent || "").replace(/\s+/g, " ").trim();
  const titleOf = (b) => (b.getAttribute("title") || "").trim();

  const exportKmx = findBy(
    (b) => /\bCtrl\+Shift\+S\b/i.test(textOf(b)) || /Premiere Pro & After Effects/i.test(titleOf(b))
  );
  const exportSubAss = findBy(
    (b) =>
      b !== exportKmx &&
      !/\(\.kax/i.test(titleOf(b)) &&
      /Xuất phụ đề/i.test(textOf(b))
  );

  return {
    newProject: findBy((b) => /\bCtrl\+N\b/i.test(textOf(b))),
    openMedia: findBy((b) => /\bCtrl\+O\b/i.test(textOf(b))),
    removeMedia: findBy((b) => /Xóa nhạc/i.test(textOf(b))),
    saveNow: findBy((b) => /\bCtrl\+S\b/i.test(textOf(b)) && !/Shift/i.test(textOf(b))),
    saveProjectAs: findBy((b) => /\.ksproj/i.test(textOf(b)) && /(?:Xuất|Lưu)/i.test(textOf(b))),
    openProject: findBy((b) => /\.ksproj/i.test(textOf(b)) && /Mở/i.test(textOf(b))),
    importSub: findBy((b) => /Nhập phụ đề/i.test(textOf(b))),
    exportKmx,
    exportSubAss,
    exportCapCut: findBy((b) => b.getAttribute("data-menu-export-capcut") === "true"),
    installAdobe: findBy((b) => /KaramaxImporter/i.test(titleOf(b)) || /Plugin Adobe/i.test(textOf(b))),
    closeProject: findBy((b) => /\bCtrl\+W\b/i.test(textOf(b))),
    quitApp: findBy((b) => /\bAlt\+F4\b/i.test(textOf(b)))
  };
}

function closeNativeFileMenu(nativeMenu) {
  if (!nativeMenu || !nativeMenu.isConnected) return;
  const toggleBtn = nativeMenu.previousElementSibling;
  if (toggleBtn && toggleBtn.tagName === "BUTTON") {
    toggleBtn.click();
  }
}

function ensureSingleMode(thenFn) {
  const st = useStudioStore.getState();
  if (st && st.studioMode !== "single" && typeof st.setStudioMode === "function") {
    st.setStudioMode("single");
    window.requestAnimationFrame(() => {
      window.setTimeout(thenFn, 40);
    });
    return;
  }
  thenFn();
}

function getActiveProjectSnapshot() {
  const st = useStudioStore.getState();
  if (!st) return null;
  if (typeof st.getWorkspaceSnapshot === "function") {
    const snap = st.getWorkspaceSnapshot();
    const active = (snap.projects || []).find((p) => p && p.id === snap.activeProjectId) || snap.projects?.[0] || null;
    if (active) {
      const iso = window.__karamaxIsolation?.getSnapshot?.(active.id) || null;
      return { snapshot: snap, activeProject: iso ? { ...active, __isolatedSettings: iso } : active, isolatedSettings: iso };
    }
  }
  return null;
}

async function performSmartSaveProject(nativeMenu) {
  closeNativeFileMenu(nativeMenu);
  const st = useStudioStore.getState();
  const data = getActiveProjectSnapshot();
  if (!data || !data.activeProject) return;

  try {
    if (typeof st.setAutoSaveState === "function") st.setAutoSaveState("saving");
    const wsRes = await fetch(`${API_BASE}/api/projects/workspace`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data.snapshot)
    });
    if (wsRes.ok && typeof st.setAutoSaveState === "function") {
      st.setAutoSaveState("saved", Date.now());
    }

    await fetch(`${API_BASE}/api/projects/library/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project: data.activeProject,
        isolatedSettings: data.isolatedSettings
      })
    });

    const linkedPath = window.__karamaxIsolation?.getSavedFilePath?.(data.activeProject.id) || null;
    if (linkedPath) {
      const sfRes = await fetch(`${API_BASE}/api/projects/save-file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: linkedPath, project: data.activeProject })
      });
      if (sfRes.ok) {
        const base = linkedPath.split(/[\\/]/).pop() || linkedPath;
        st.setStatusBanner?.(`Đã lưu dự án "${data.activeProject.name}" vào thư viện & tệp ${base}`);
        return;
      }
    }
    st.setStatusBanner?.(`Đã lưu dự án "${data.activeProject.name}" vào thư viện dự án Karamax.`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    st.setStatusBanner?.(`Lỗi lưu dự án: ${msg}`);
  }
}

async function performSaveProjectAs(nativeMenu, nativeBtn) {
  const data = getActiveProjectSnapshot();
  if (data?.snapshot) {
    void fetch(`${API_BASE}/api/projects/workspace`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data.snapshot)
    }).catch(() => {});
  }
  if (nativeBtn && !nativeBtn.disabled) {
    nativeBtn.click();
    return;
  }
  closeNativeFileMenu(nativeMenu);
  if (!data?.activeProject || !window.electronAPI?.saveProjectDialog) return;
  const fp = await window.electronAPI.saveProjectDialog(data.activeProject.name);
  if (!fp) return;
  const res = await fetch(`${API_BASE}/api/projects/save-file`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filePath: fp, project: data.activeProject })
  });
  const out = await res.json().catch(() => ({}));
  if (res.ok && out.ok) {
    window.__karamaxIsolation?.setSavedFilePath?.(data.activeProject.id, fp);
    recordRecentProject(fp);
    useStudioStore.getState()?.setStatusBanner?.(`Đã lưu dự án thành: ${fp}`);
  }
}

async function openProjectByPathDedup(nativeMenu, filePath) {
  closeNativeFileMenu(nativeMenu);
  const st = useStudioStore.getState();
  if (!filePath) return;

  // Deduplication: if this .ksproj path is already open in a tab, switch directly to it
  const normTarget = String(filePath).trim().toLowerCase();
  const openProjects = Array.isArray(st?.projects) ? st.projects.filter((p) => p && p.origin !== "batch") : [];
  for (const p of openProjects) {
    const linked = window.__karamaxIsolation?.getSavedFilePath?.(p.id);
    if (linked && linked.trim().toLowerCase() === normTarget) {
      ensureSingleMode(() => {
        st.switchProject?.(p.id);
        st.setStatusBanner?.(`Đã chuyển tới tab dự án đang mở: "${p.name}"`);
      });
      return;
    }
  }

  try {
    const res = await fetch(`${API_BASE}/api/projects/load-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePath })
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.project) {
      throw new Error(data.error || "Không tìm thấy hoặc tệp dự án không hợp lệ");
    }
    // Also check dedup by original project ID
    const matchById = openProjects.find((p) => p.id === data.project.id);
    if (matchById) {
      ensureSingleMode(() => {
        st.switchProject?.(matchById.id);
        st.setStatusBanner?.(`Dự án "${matchById.name}" đang mở sẵn — đã chuyển tới tab.`);
      });
      recordRecentProject(filePath);
      return;
    }
    window.dispatchEvent(new CustomEvent("karastudio:pause"));
    ensureSingleMode(() => {
      st.importProjectData?.(data.project);
      recordRecentProject(filePath);
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    st?.setStatusBanner?.(`Không thể mở dự án: ${msg}`);
  }
}

async function triggerAddAudioTrackReliable(nativeMenu) {
  closeNativeFileMenu(nativeMenu);
  ensureSingleMode(async () => {
    const addLaneBtn = document.querySelector('[data-add-audio-lane-btn="true"]');
    if (addLaneBtn && typeof addLaneBtn.click === "function") {
      addLaneBtn.click();
      return;
    }
    const st = useStudioStore.getState();
    if (!window.electronAPI?.openAudioDialog) {
      st?.setStatusBanner?.("Không mở được hộp thoại chọn tệp âm thanh.");
      return;
    }
    const fp = await window.electronAPI.openAudioDialog();
    if (!fp) return;
    try {
      const res = await fetch(`${API_BASE}/api/media/probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: fp })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Không đọc được tệp âm thanh");
      const name = data.fileName || fp.split(/[\\/]/).pop() || "Audio";
      st.addAudioTrack?.({
        name,
        fileName: name,
        filePath: fp,
        audioUrl: data.videoUrl || `/api/media/stream?path=${encodeURIComponent(fp)}`,
        duration: Number(data.duration) || 0,
        waveform: Array.isArray(data.waveform) ? data.waveform : [],
        offsetSec: 0,
        volumeDb: 0,
        muted: false
      });
      st?.setStatusBanner?.(`Đã thêm tệp âm thanh "${name}" vào Timeline.`);
    } catch (err) {
      st?.setStatusBanner?.(`Lỗi thêm âm thanh: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

function triggerOpenVideoExportPanel(nativeMenu) {
  closeNativeFileMenu(nativeMenu);
  ensureSingleMode(() => {
    const tryOpen = (attempt = 0) => {
      const tabs = Array.from(document.querySelectorAll("button.ks-tab"));
      const exportTab = tabs.find((b) => /Xuất tệp/i.test(b.textContent || ""));
      if (exportTab) {
        exportTab.click();
        window.requestAnimationFrame(() => {
          const submitBtn = document.querySelector('[data-export-submit-btn="true"]');
          const scrollParent = submitBtn && submitBtn.closest(".overflow-y-auto");
          if (scrollParent) scrollParent.scrollTop = 0;
        });
      } else if (attempt < 4) {
        window.setTimeout(() => tryOpen(attempt + 1), 60);
      }
    };
    tryOpen(0);
  });
}

function triggerOpenCapCutExport(nativeMenu) {
  closeNativeFileMenu(nativeMenu);
  ensureSingleMode(() => {
    window.setTimeout(() => {
      const tabs = Array.from(document.querySelectorAll("button.ks-tab"));
      const exportTab = tabs.find((b) => /Xuất tệp/i.test(b.textContent || ""));
      if (exportTab) exportTab.click();
      window.dispatchEvent(new CustomEvent("karastudio:focusCapCutExport"));
    }, 40);
  });
}

// ---------------------------------------------------------------------------
// DOM Builders for the Pro File Menu & Flyouts
// ---------------------------------------------------------------------------
function makeItem({ label, shortcut = "", danger = false, accent = false, disabled = false, title = "", onClick }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `kmx-fm-item${danger ? " is-danger" : ""}${accent ? " is-accent" : ""}`;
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
  const st = useStudioStore.getState();
  const hasMediaLive = Boolean(st?.currentVideo || st?.backgroundVideo || st?.instrumentalUrl || st?.vocalsUrl);
  const hasLyricsLive = Array.isArray(st?.lyricsLines) && st.lyricsLines.length > 0;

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

  const clickNative = (btn, fallbackFn = null) => () => {
    if (btn && !btn.disabled) {
      btn.click();
    } else if (typeof fallbackFn === "function") {
      closeNativeFileMenu(nativeMenu);
      fallbackFn();
    }
  };

  // Block 1: Project Library (CapCut-style) + New / Open
  addDirect({
    label: "Quản lý dự án (Thư viện)...",
    shortcut: "Ctrl+Shift+O",
    accent: true,
    title: "Mở kho dự án độc lập kiểu CapCut (tìm kiếm, mở, nhân bản, xóa sạch file tạm)",
    onClick: () => {
      closeNativeFileMenu(nativeMenu);
      window.dispatchEvent(new CustomEvent("karamax:openProjectManager"));
    }
  });
  addDirect({
    label: "Dự án mới",
    shortcut: "Ctrl+N",
    onClick: clickNative(native.newProject, () => ensureSingleMode(() => useStudioStore.getState()?.createNewProject?.()))
  });
  addDirect({
    label: "Mở tệp dự án (.ksproj)...",
    onClick: async () => {
      if (!window.electronAPI?.openProjectDialog) {
        if (native.openProject) native.openProject.click();
        return;
      }
      closeNativeFileMenu(nativeMenu);
      const fp = await window.electronAPI.openProjectDialog();
      if (fp) void openProjectByPathDedup(nativeMenu, fp);
    }
  });
  root.appendChild(makeSep());

  // Block 2: Save / Save Project As
  addDirect({
    label: "Lưu dự án",
    shortcut: "Ctrl+S",
    title: "Lưu dự án hiện tại vào thư viện dự án & tệp .ksproj đã liên kết",
    onClick: () => void performSmartSaveProject(nativeMenu)
  });
  addDirect({
    label: "Lưu dự án thành (.ksproj)...",
    onClick: () => void performSaveProjectAs(nativeMenu, native.saveProjectAs)
  });
  root.appendChild(makeSep());

  // Block 3: Import ▸ / Export ▸
  const importItems = [
    makeItem({
      label: "Tệp Video / Nhạc...",
      shortcut: "Ctrl+O",
      onClick: () => ensureSingleMode(() => {
        if (native.openMedia && !native.openMedia.disabled) native.openMedia.click();
      })
    }),
    makeItem({
      label: "Tệp phụ đề (.KMX, .ASS, .LRC, .SRT)...",
      onClick: () => ensureSingleMode(() => {
        if (native.importSub && !native.importSub.disabled) native.importSub.click();
      })
    }),
    makeItem({
      label: "Tệp âm thanh (thêm line Timeline)...",
      title: "Chọn file âm thanh và thêm vào Timeline dự án hiện tại",
      onClick: () => void triggerAddAudioTrackReliable(nativeMenu)
    }),
    makeSep(),
    makeItem({
      label: "Xóa nhạc / Video khỏi dự án",
      disabled: !hasMediaLive,
      onClick: clickNative(native.removeMedia, () => useStudioStore.getState()?.removeProjectMedia?.())
    })
  ];
  const importGroup = makeSubmenuGroup({ label: "Nhập", items: importItems, onOpenGroup: openOnlyGroup });
  groups.push(importGroup);
  root.appendChild(importGroup);

  const exportItems = [
    makeItem({
      label: "Phụ đề Karamax (.KMX — Premiere / AE)...",
      shortcut: "Ctrl+Shift+S",
      disabled: !hasLyricsLive,
      title: "Xuất phụ đề (.kmx) kéo thả trực tiếp vào Adobe Premiere Pro & After Effects",
      onClick: clickNative(native.exportKmx)
    }),
    makeItem({
      label: "Phụ đề chuẩn (.ASS / .LRC / .SRT)...",
      disabled: !hasLyricsLive,
      title: "Xuất phụ đề karaoke chuẩn .ASS, .LRC hoặc .SRT",
      onClick: clickNative(native.exportSubAss || native.exportKmx)
    }),
    makeSep(),
    makeItem({
      label: "Video Karaoke (MP4 / MOV Alpha)...",
      title: "Mở bảng Xuất tệp Video (MP4 / MOV / ProRes Alpha)",
      onClick: () => triggerOpenVideoExportPanel(nativeMenu)
    }),
    makeItem({
      label: "Dự án CapCut PC...",
      title: "Mở khu vực xuất trực tiếp sang CapCut Desktop PC",
      onClick: () => triggerOpenCapCutExport(nativeMenu)
    })
  ];
  const exportGroup = makeSubmenuGroup({ label: "Xuất", items: exportItems, onOpenGroup: openOnlyGroup });
  groups.push(exportGroup);
  root.appendChild(exportGroup);
  root.appendChild(makeSep());

  // Block 4: Recent .ksproj Projects ▸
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
        void openProjectByPathDedup(nativeMenu, fp);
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
    const empty = document.createElement("div");
    empty.className = "kmx-fm-empty";
    empty.textContent = "Chưa có tệp .ksproj lưu gần đây";
    recentItems.push(empty);
  }
  recentItems.push(makeSep());
  recentItems.push(
    makeItem({
      label: "Mở Quản lý dự án (Thư viện)...",
      accent: true,
      onClick: () => {
        closeNativeFileMenu(nativeMenu);
        window.dispatchEvent(new CustomEvent("karamax:openProjectManager"));
      }
    })
  );

  const recentGroup = makeSubmenuGroup({
    label: "Dự án gần đây",
    isRecent: true,
    items: recentItems,
    onOpenGroup: openOnlyGroup
  });
  groups.push(recentGroup);
  root.appendChild(recentGroup);
  root.appendChild(makeSep());

  // Block 5: Adobe Plugin + Close Project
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
  addDirect({
    label: "Thoát Karamax",
    shortcut: "Alt+F4",
    onClick: clickNative(native.quitApp, () => void window.electronAPI?.closeWindow?.())
  });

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
