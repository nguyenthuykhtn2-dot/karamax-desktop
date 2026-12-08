// Karamax CapCut-Style Per-Project State & Template Isolation Addon
// Seals every cross-project leak in the frozen React bundle (index-BMfrwukX.js) without hand-editing it:
//   1) Isolates exportConfig, AI/separation settings, recordSettings, and karamaxActiveActor per projectId.
//   2) Deep-clones subtitleStyle on every switch/create/template apply so nested karamax/actorStyles never share refs.
//   3) Prevents .kstpl templates from overwriting the active song's introCardTitle with another song's name,
//      and ensures applying a template in Song A NEVER changes export/AI settings in Song B.
//   4) Persists per-project isolated settings to localStorage + backend /api/projects/isolation-state & .ksproj files.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const STORAGE_KEY = "karamax_project_isolation_v1";
const API_BASE = "http://127.0.0.1:3008";

const EXPORT_ISOLATED_KEYS = [
  "resolution",
  "fps",
  "format",
  "formatMode",
  "bitratePreset",
  "chromaKeyHex",
  "loudnessPreset",
  "loudnessI",
  "loudnessTP",
  "useCanvasEngine",
  "codec",
  "outputSuffix",
  "cleanFileName"
];

const AI_ISOLATED_KEYS = [
  "whisperModel",
  "enableForcedAlign",
  "ctcEngine",
  "vocalEngine",
  "ktvLeadMs",
  "enableDryVocal",
  "stemFormat",
  "enableCtcPhraseSpotter",
  "useGeminiAudio",
  "geminiMode",
  "useElevenLabsScribe",
  "parallelPipelineEnabled",
  "cloudFastSkipCtc",
  "smartFuseCustomLyrics",
  "enableSelfCorrection"
];

function deepClone(val) {
  if (val === null || val === undefined || typeof val !== "object") return val;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return Array.isArray(val) ? val.slice() : { ...val };
  }
}

function pickExportConfig(cfg) {
  const src = cfg && typeof cfg === "object" ? cfg : {};
  const out = {};
  for (const k of EXPORT_ISOLATED_KEYS) {
    if (src[k] !== undefined) out[k] = deepClone(src[k]);
  }
  return out;
}

function pickAiConfig(state) {
  const out = {};
  for (const k of AI_ISOLATED_KEYS) {
    if (state && state[k] !== undefined) out[k] = deepClone(state[k]);
  }
  return out;
}

function snapshotFromLiveState(state, existingEntry = null) {
  return {
    exportConfig: pickExportConfig(state?.exportConfig),
    aiConfig: pickAiConfig(state),
    recordSettings: state?.recordSettings ? deepClone(state.recordSettings) : null,
    karamaxActiveActor: state?.karamaxActiveActor || "[Default]",
    savedFilePath: existingEntry?.savedFilePath || null,
    updatedAt: Date.now()
  };
}

function stripSongTitleFromTemplate(template) {
  if (!template || typeof template !== "object") return template;
  const cloned = deepClone(template);
  const ss = cloned?.settings?.subtitleStyle;
  if (ss && typeof ss === "object") {
    ss.introCardTitle = "";
    if (ss.karamax && ss.karamax.decoration && ss.karamax.decoration.introCard) {
      if (typeof ss.karamax.decoration.introCard.title === "string") {
        ss.karamax.decoration.introCard.title = "";
      }
    }
  }
  return cloned;
}

function resolveSongFallbackTitle(state) {
  const activeProj = Array.isArray(state?.projects)
    ? state.projects.find((p) => p && p.id === state.activeProjectId)
    : null;
  const fileName = state?.currentVideo?.fileName || activeProj?.currentVideo?.fileName || "";
  if (fileName) return fileName.replace(/\.[^.]+$/, "").trim();
  const projName = String(activeProj?.name || "").trim();
  if (projName && !/^Dự án \d+$/i.test(projName)) return projName;
  return "";
}

function loadLocalMap() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalMap(map) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function initProjectIsolation() {
  if (window.__karamaxIsolationInstalled) return;
  window.__karamaxIsolationInstalled = true;

  const initSt = useStudioStore.getState();
  const baselineDefaults = snapshotFromLiveState(initSt, null);
  const byProject = loadLocalMap();

  let isRestoring = false;
  let persistTimer = null;
  let backendHydrated = false;
  const rawFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  function schedulePersist() {
    saveLocalMap(byProject);
    if (persistTimer) window.clearTimeout(persistTimer);
    persistTimer = window.setTimeout(() => {
      persistTimer = null;
      if (!rawFetch) return;
      void rawFetch(`${API_BASE}/api/projects/isolation-state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ byProject })
      }).catch(() => {});
    }, 650);
  }

  function ensureBaselineForAllOtherProjects(state, excludeId) {
    if (!state || !Array.isArray(state.projects)) return;
    const preSnap = snapshotFromLiveState(state, null);
    let dirty = false;
    for (const p of state.projects) {
      if (!p || !p.id || p.id === excludeId) continue;
      if (!byProject[p.id]) {
        byProject[p.id] = deepClone(preSnap);
        byProject[p.id].savedFilePath = null;
        dirty = true;
      }
    }
    if (dirty) schedulePersist();
  }

  function saveActiveSnapshot(state, targetId = null) {
    const pid = targetId || state?.activeProjectId;
    if (!pid || !state) return;
    byProject[pid] = snapshotFromLiveState(state, byProject[pid]);
    schedulePersist();
  }

  function applyIsolatedSnapshotToLive(projectId, entryOverride = null) {
    if (!projectId) return;
    const entry = entryOverride || byProject[projectId] || baselineDefaults;
    const cur = useStudioStore.getState();
    const patch = {};

    if (entry.exportConfig && typeof entry.exportConfig === "object") {
      const preservedOutputNames = cur.exportConfig?.outputNamesByProject
        ? deepClone(cur.exportConfig.outputNamesByProject)
        : {};
      patch.exportConfig = {
        ...cur.exportConfig,
        ...deepClone(entry.exportConfig),
        outputNamesByProject: preservedOutputNames
      };
    }

    if (entry.aiConfig && typeof entry.aiConfig === "object") {
      for (const k of AI_ISOLATED_KEYS) {
        if (entry.aiConfig[k] !== undefined) {
          patch[k] = deepClone(entry.aiConfig[k]);
        }
      }
    }

    if (entry.recordSettings && typeof entry.recordSettings === "object") {
      patch.recordSettings = {
        ...cur.recordSettings,
        ...deepClone(entry.recordSettings)
      };
    }

    if (typeof entry.karamaxActiveActor === "string" && entry.karamaxActiveActor) {
      patch.karamaxActiveActor = entry.karamaxActiveActor;
    }

    // Always deep-clone live subtitleStyle & active project's stored subtitleStyle to break shared refs
    if (cur.subtitleStyle && typeof cur.subtitleStyle === "object") {
      const clonedLiveStyle = deepClone(cur.subtitleStyle);
      patch.subtitleStyle = clonedLiveStyle;
      if (Array.isArray(cur.projects)) {
        patch.projects = cur.projects.map((p) =>
          p && p.id === projectId
            ? { ...p, subtitleStyle: deepClone(clonedLiveStyle) }
            : p
        );
      }
    }

    isRestoring = true;
    try {
      useStudioStore.setState(patch);
    } finally {
      isRestoring = false;
    }
  }

  function deepCloneActiveSubtitleStyleInStore(extraStylePatch = null) {
    const cur = useStudioStore.getState();
    if (!cur || !cur.activeProjectId || !cur.subtitleStyle) return;
    const cloned = deepClone(cur.subtitleStyle);
    if (extraStylePatch && typeof extraStylePatch === "object") {
      Object.assign(cloned, extraStylePatch);
    }
    const pid = cur.activeProjectId;
    isRestoring = true;
    try {
      useStudioStore.setState({
        subtitleStyle: cloned,
        projects: Array.isArray(cur.projects)
          ? cur.projects.map((p) => (p && p.id === pid ? { ...p, subtitleStyle: deepClone(cloned) } : p))
          : cur.projects
      });
    } finally {
      isRestoring = false;
    }
  }

  // Wrap Zustand store actions so isolation is synchronous & 100% leak-proof
  const orig = {
    switchProject: initSt.switchProject,
    createNewProject: initSt.createNewProject,
    applyProjectTemplate: initSt.applyProjectTemplate,
    applyPreset: initSt.applyPreset,
    loadEmptyTemplate: initSt.loadEmptyTemplate,
    importProjectData: initSt.importProjectData
  };

  const wrappedActions = {};

  if (typeof orig.switchProject === "function") {
    wrappedActions.switchProject = (projectId) => {
      const before = useStudioStore.getState();
      if (projectId === before.activeProjectId) return;
      ensureBaselineForAllOtherProjects(before, null);
      saveActiveSnapshot(before, before.activeProjectId);
      deepCloneActiveSubtitleStyleInStore();
      isRestoring = true;
      try {
        orig.switchProject(projectId);
      } finally {
        isRestoring = false;
      }
      const after = useStudioStore.getState();
      if (after.activeProjectId) {
        if (!byProject[after.activeProjectId]) {
          byProject[after.activeProjectId] = deepClone(baselineDefaults);
          schedulePersist();
        }
        applyIsolatedSnapshotToLive(after.activeProjectId);
      }
    };
  }

  if (typeof orig.createNewProject === "function") {
    wrappedActions.createNewProject = (...args) => {
      const before = useStudioStore.getState();
      ensureBaselineForAllOtherProjects(before, null);
      saveActiveSnapshot(before, before.activeProjectId);
      deepCloneActiveSubtitleStyleInStore();
      const hadDefaultTpl = Boolean(before.defaultTemplate);
      isRestoring = true;
      try {
        orig.createNewProject(...args);
      } finally {
        isRestoring = false;
      }
      const after = useStudioStore.getState();
      const newId = after.activeProjectId;
      if (newId) {
        if (hadDefaultTpl) {
          // Capture the defaultTemplate's settings ONLY for this newly created project
          byProject[newId] = snapshotFromLiveState(after, null);
          byProject[newId].savedFilePath = null;
          // Clear any old song title that may have been carried by defaultTemplate
          deepCloneActiveSubtitleStyleInStore({ introCardTitle: "" });
          schedulePersist();
        } else {
          // Brand-new project starts from clean defaults — never inherits Song A's custom 4K/AI tweaks
          byProject[newId] = deepClone(baselineDefaults);
          byProject[newId].savedFilePath = null;
          applyIsolatedSnapshotToLive(newId, byProject[newId]);
          schedulePersist();
        }
      }
    };
  }

  if (typeof orig.applyProjectTemplate === "function") {
    wrappedActions.applyProjectTemplate = (template, sourceLabel, sourceFilePath = null) => {
      const before = useStudioStore.getState();
      const pid = before.activeProjectId;
      // Lock every OTHER open tab's current settings before this template touches live state
      ensureBaselineForAllOtherProjects(before, pid);
      const preservedTitle = String(before.subtitleStyle?.introCardTitle || "").trim() || resolveSongFallbackTitle(before);
      const cleanTemplate = stripSongTitleFromTemplate(template);
      isRestoring = true;
      try {
        orig.applyProjectTemplate(cleanTemplate, sourceLabel, sourceFilePath);
      } finally {
        isRestoring = false;
      }
      const after = useStudioStore.getState();
      deepCloneActiveSubtitleStyleInStore({ introCardTitle: preservedTitle });
      saveActiveSnapshot(useStudioStore.getState(), after.activeProjectId);
    };
  }

  if (typeof orig.applyPreset === "function") {
    wrappedActions.applyPreset = (presetId) => {
      const before = useStudioStore.getState();
      ensureBaselineForAllOtherProjects(before, before.activeProjectId);
      orig.applyPreset(presetId);
      deepCloneActiveSubtitleStyleInStore();
    };
  }

  if (typeof orig.loadEmptyTemplate === "function") {
    wrappedActions.loadEmptyTemplate = () => {
      const before = useStudioStore.getState();
      ensureBaselineForAllOtherProjects(before, before.activeProjectId);
      const preservedTitle = String(before.subtitleStyle?.introCardTitle || "").trim() || resolveSongFallbackTitle(before);
      orig.loadEmptyTemplate();
      deepCloneActiveSubtitleStyleInStore({ introCardTitle: preservedTitle });
      saveActiveSnapshot(useStudioStore.getState(), useStudioStore.getState().activeProjectId);
    };
  }

  if (typeof orig.importProjectData === "function") {
    wrappedActions.importProjectData = (project) => {
      const before = useStudioStore.getState();
      ensureBaselineForAllOtherProjects(before, null);
      saveActiveSnapshot(before, before.activeProjectId);
      const incomingIso = project && typeof project.__isolatedSettings === "object" ? deepClone(project.__isolatedSettings) : null;
      isRestoring = true;
      try {
        orig.importProjectData(project);
      } finally {
        isRestoring = false;
      }
      const after = useStudioStore.getState();
      const newId = after.activeProjectId;
      if (newId) {
        const entry = incomingIso
          ? {
              ...deepClone(baselineDefaults),
              ...incomingIso,
              exportConfig: { ...deepClone(baselineDefaults.exportConfig), ...(incomingIso.exportConfig || {}) },
              aiConfig: { ...deepClone(baselineDefaults.aiConfig), ...(incomingIso.aiConfig || {}) },
              updatedAt: Date.now()
            }
          : byProject[newId] || deepClone(baselineDefaults);
        byProject[newId] = entry;
        applyIsolatedSnapshotToLive(newId, entry);
        schedulePersist();
      }
    };
  }

  if (Object.keys(wrappedActions).length > 0) {
    useStudioStore.setState(wrappedActions);
  }

  // Track changes to isolated settings on the active project + handle un-wrapped project switches (hydration/delete/batch)
  useStudioStore.subscribe((state, prevState) => {
    if (!state || !prevState || isRestoring) return;

    if (state.activeProjectId !== prevState.activeProjectId) {
      if (prevState.activeProjectId) {
        byProject[prevState.activeProjectId] = snapshotFromLiveState(prevState, byProject[prevState.activeProjectId]);
      }
      if (state.activeProjectId) {
        if (!byProject[state.activeProjectId]) {
          byProject[state.activeProjectId] = snapshotFromLiveState(state, null);
        }
        applyIsolatedSnapshotToLive(state.activeProjectId);
      }
      schedulePersist();
      return;
    }

    if (state.workspaceHydrated && !prevState.workspaceHydrated && state.activeProjectId) {
      if (byProject[state.activeProjectId]) {
        applyIsolatedSnapshotToLive(state.activeProjectId);
      } else {
        saveActiveSnapshot(state, state.activeProjectId);
      }
      return;
    }

    let isolatedChanged =
      state.exportConfig !== prevState.exportConfig ||
      state.recordSettings !== prevState.recordSettings ||
      state.karamaxActiveActor !== prevState.karamaxActiveActor;
    if (!isolatedChanged) {
      for (const k of AI_ISOLATED_KEYS) {
        if (state[k] !== prevState[k]) {
          isolatedChanged = true;
          break;
        }
      }
    }
    if (isolatedChanged && state.activeProjectId) {
      saveActiveSnapshot(state, state.activeProjectId);
    }
  });

  // Hydrate persisted isolation map from backend once backend is reachable
  async function hydrateFromBackend() {
    if (backendHydrated || !rawFetch) return;
    try {
      const res = await rawFetch(`${API_BASE}/api/projects/isolation-state`);
      if (!res.ok) return;
      const data = await res.json();
      if (!data?.ok || !data.byProject || typeof data.byProject !== "object") return;
      backendHydrated = true;
      let merged = false;
      for (const [pid, remoteEntry] of Object.entries(data.byProject)) {
        if (!remoteEntry || typeof remoteEntry !== "object") continue;
        const localEntry = byProject[pid];
        if (!localEntry || (Number(remoteEntry.updatedAt) || 0) > (Number(localEntry.updatedAt) || 0)) {
          byProject[pid] = deepClone(remoteEntry);
          merged = true;
        }
      }
      if (merged) {
        saveLocalMap(byProject);
        const cur = useStudioStore.getState();
        if (cur?.activeProjectId && byProject[cur.activeProjectId]) {
          applyIsolatedSnapshotToLive(cur.activeProjectId);
        }
      }
    } catch {
      // retry once shortly after backend boots
      window.setTimeout(() => {
        if (!backendHydrated) void hydrateFromBackend();
      }, 2500);
    }
  }
  void hydrateFromBackend();

  // Inject __isolatedSettings when saving .ksproj files & track savedFilePath per project
  if (typeof window.fetch === "function" && !window.__karamaxIsolationFetchHooked) {
    window.__karamaxIsolationFetchHooked = true;
    const prevFetch = window.fetch.bind(window);
    window.fetch = function isolationFetch(input, init) {
      const url = typeof input === "string" ? input : input && typeof input.url === "string" ? input.url : "";
      if (/\/api\/projects\/save-file(?:\?|$)/i.test(url) && init && typeof init.body === "string") {
        try {
          const body = JSON.parse(init.body);
          if (body && body.project && typeof body.project === "object") {
            const pid = body.project.id || useStudioStore.getState()?.activeProjectId;
            const iso = pid ? { ...(byProject[pid] || snapshotFromLiveState(useStudioStore.getState(), null)) } : null;
            if (iso && typeof body.filePath === "string" && body.filePath.trim()) {
              iso.savedFilePath = body.filePath.trim();
              if (pid) {
                byProject[pid] = iso;
                schedulePersist();
              }
            }
            if (iso) {
              body.project = { ...body.project, __isolatedSettings: iso };
              const nextInit = { ...init, body: JSON.stringify(body) };
              return prevFetch(input, nextInit);
            }
          }
        } catch {
          // fall through
        }
      }
      return prevFetch(input, init);
    };
  }

  window.__karamaxIsolation = {
    getSnapshot(projectId) {
      const st = useStudioStore.getState();
      const pid = projectId || st?.activeProjectId;
      if (!pid) return deepClone(baselineDefaults);
      if (pid === st?.activeProjectId) {
        byProject[pid] = snapshotFromLiveState(st, byProject[pid]);
      }
      return deepClone(byProject[pid] || baselineDefaults);
    },
    setSavedFilePath(projectId, filePath) {
      const pid = projectId || useStudioStore.getState()?.activeProjectId;
      if (!pid) return;
      const cur = byProject[pid] || snapshotFromLiveState(useStudioStore.getState(), null);
      cur.savedFilePath = filePath || null;
      cur.updatedAt = Date.now();
      byProject[pid] = cur;
      schedulePersist();
    },
    getSavedFilePath(projectId) {
      const pid = projectId || useStudioStore.getState()?.activeProjectId;
      return pid ? byProject[pid]?.savedFilePath || null : null;
    },
    applyForProject(projectId, isoSettings) {
      if (!projectId || !isoSettings) return;
      byProject[projectId] = {
        ...deepClone(baselineDefaults),
        ...deepClone(isoSettings),
        updatedAt: Date.now()
      };
      if (useStudioStore.getState()?.activeProjectId === projectId) {
        applyIsolatedSnapshotToLive(projectId, byProject[projectId]);
      }
      schedulePersist();
    },
    removeProject(projectId) {
      if (!projectId || !byProject[projectId]) return;
      delete byProject[projectId];
      schedulePersist();
    }
  };
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initProjectIsolation, { once: true });
} else {
  initProjectIsolation();
}
