// Karamax CapCut-Style Per-Project Library & Isolation State Store
// Mirrors CapCut Desktop's isolated draft architecture:
//   - projects/library/projects_index.json            (lightweight catalog, like root_meta_info.json)
//   - projects/library/<projectId>/project.ksproj     (isolated per-project state + settings)
//   - projects/library/<projectId>/project.ksproj.bak (atomic previous-version backup)
//   - projects/isolation_state.json                   (per-project export/AI/record settings map)

import fs from "fs";
import path from "path";
import {
  collectProtectedReferences,
  deleteDirContentsSafely,
  extractTempReferencesFromString,
  measureEntrySafe
} from "./tempGc.mjs";

function safeProjectId(raw) {
  return String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 96);
}

function deepCloneJson(val) {
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return val && typeof val === "object" ? { ...val } : val;
  }
}

function fileExistsSafe(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function writeJsonAtomic(filePath, data, pretty = false) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const text = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    fs.writeFileSync(filePath, text, "utf8");
  }
}

export function hasMeaningfulProjectContent(project) {
  if (!project || typeof project !== "object") return false;
  if (project.currentVideo && project.currentVideo.filePath) return true;
  if (project.backgroundVideo && project.backgroundVideo.filePath) return true;
  if (project.instrumentalPath || project.vocalsPath) return true;
  if (Array.isArray(project.audioTracks) && project.audioTracks.length > 0) return true;
  if (Array.isArray(project.lyricsLines) && project.lyricsLines.length > 0) return true;
  if (typeof project.customLyricsText === "string" && project.customLyricsText.trim().length > 0) return true;
  return false;
}

export function extractProjectSessionIds(project, tempDir = "") {
  const sessions = new Set();
  const roots = new Set();
  const normTemp = tempDir ? path.resolve(tempDir).replace(/\\/g, "/").replace(/\/+$/, "") : "";
  const walk = (val, depth = 0) => {
    if (depth > 10 || val === null || val === undefined) return;
    if (typeof val === "string") {
      extractTempReferencesFromString(val, normTemp, sessions, roots);
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) walk(item, depth + 1);
      return;
    }
    if (typeof val === "object") {
      for (const v of Object.values(val)) walk(v, depth + 1);
    }
  };
  walk(project, 0);
  return { sessionIds: Array.from(sessions), rootFiles: Array.from(roots) };
}

function buildIndexEntry(project, isolatedSettings, folderPath, tempDir = "") {
  const { sessionIds, rootFiles } = extractProjectSessionIds(project, tempDir);
  const lines = Array.isArray(project.lyricsLines) ? project.lyricsLines : [];
  const timedLines = lines.filter((l) => l && l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)).length;
  const mediaPath = String(project.currentVideo?.filePath || "");
  const mediaName = String(project.currentVideo?.fileName || (mediaPath ? path.basename(mediaPath) : ""));
  return {
    id: String(project.id),
    name: String(project.name || "Dự án Karaoke"),
    createdAt: Number(project.createdAt) || Date.now(),
    updatedAt: Number(project.updatedAt) || Date.now(),
    mediaFileName: mediaName,
    mediaFilePath: mediaPath,
    duration: Number(project.duration || project.currentVideo?.duration || 0),
    lyricsCount: lines.length,
    timedLyricsCount: timedLines,
    hasBeat: Boolean(project.instrumentalPath && fileExistsSafe(project.instrumentalPath)),
    hasVocals: Boolean(project.vocalsPath && fileExistsSafe(project.vocalsPath)),
    instrumentalPath: project.instrumentalPath || null,
    vocalsPath: project.vocalsPath || null,
    activeTemplateName: project.activeTemplateName || null,
    selectedPreset: project.selectedPreset || null,
    savedFilePath: isolatedSettings?.savedFilePath || project.__isolatedSettings?.savedFilePath || null,
    sessionIds,
    rootFiles,
    folderPath
  };
}

export class ProjectLibraryStore {
  constructor(projectsDir, sanitizeProjectFn) {
    this.projectsDir = projectsDir;
    this.libraryDir = path.join(projectsDir, "library");
    this.indexFile = path.join(this.libraryDir, "projects_index.json");
    this.isolationStateFile = path.join(projectsDir, "isolation_state.json");
    this.sanitizeProjectFn = typeof sanitizeProjectFn === "function" ? sanitizeProjectFn : (p) => p;
    fs.mkdirSync(this.libraryDir, { recursive: true });
  }

  getProjectDir(projectId) {
    const id = safeProjectId(projectId);
    if (!id) throw new Error("Invalid projectId");
    return path.join(this.libraryDir, id);
  }

  getProjectFilePath(projectId) {
    return path.join(this.getProjectDir(projectId), "project.ksproj");
  }

  loadIsolationState() {
    try {
      if (!fileExistsSafe(this.isolationStateFile)) return { version: 1, byProject: {} };
      const parsed = JSON.parse(fs.readFileSync(this.isolationStateFile, "utf8"));
      const byProject = parsed && typeof parsed.byProject === "object" && !Array.isArray(parsed.byProject)
        ? parsed.byProject
        : {};
      return { version: 1, byProject, updatedAt: Number(parsed?.updatedAt) || Date.now() };
    } catch {
      return { version: 1, byProject: {} };
    }
  }

  saveIsolationState(byProject) {
    const clean = byProject && typeof byProject === "object" && !Array.isArray(byProject) ? byProject : {};
    const payload = { version: 1, updatedAt: Date.now(), byProject: clean };
    writeJsonAtomic(this.isolationStateFile, payload, false);
    return payload;
  }

  readIndex() {
    try {
      if (!fileExistsSafe(this.indexFile)) return { version: 1, projects: {} };
      const parsed = JSON.parse(fs.readFileSync(this.indexFile, "utf8"));
      const projects = parsed && typeof parsed.projects === "object" && !Array.isArray(parsed.projects)
        ? parsed.projects
        : {};
      return { version: 1, projects };
    } catch {
      return { version: 1, projects: {} };
    }
  }

  writeIndex(projectsMap) {
    writeJsonAtomic(this.indexFile, {
      version: 1,
      updatedAt: Date.now(),
      projects: projectsMap
    }, true);
  }

  saveProject(project, isolatedSettings = null, tempDir = "") {
    if (!project || typeof project !== "object" || typeof project.id !== "string") {
      throw new Error("Thiếu dữ liệu dự án hợp lệ.");
    }
    const id = safeProjectId(project.id);
    if (!id) throw new Error("Mã dự án không hợp lệ.");
    const dir = path.join(this.libraryDir, id);
    const filePath = path.join(dir, "project.ksproj");
    const bakPath = `${filePath}.bak`;
    fs.mkdirSync(dir, { recursive: true });

    const isoState = this.loadIsolationState();
    const mergedIso = isolatedSettings && typeof isolatedSettings === "object"
      ? deepCloneJson(isolatedSettings)
      : project.__isolatedSettings && typeof project.__isolatedSettings === "object"
        ? deepCloneJson(project.__isolatedSettings)
        : isoState.byProject[project.id]
          ? deepCloneJson(isoState.byProject[project.id])
          : null;

    const cleanProject = deepCloneJson(project);
    if (mergedIso) {
      cleanProject.__isolatedSettings = mergedIso;
      isoState.byProject[project.id] = mergedIso;
      this.saveIsolationState(isoState.byProject);
    }

    const payload = {
      format: "karamax-project",
      version: 2,
      savedAt: Date.now(),
      project: cleanProject,
      isolatedSettings: mergedIso
    };

    if (fileExistsSafe(filePath)) {
      try {
        fs.copyFileSync(filePath, bakPath);
      } catch {
        // ignore backup copy failure
      }
    }
    writeJsonAtomic(filePath, payload, false);

    const idx = this.readIndex();
    const entry = buildIndexEntry(cleanProject, mergedIso, dir, tempDir);
    idx.projects[id] = entry;
    this.writeIndex(idx.projects);
    return { filePath, entry };
  }

  syncWorkspaceProjects(projects, tempDir = "") {
    if (!Array.isArray(projects) || projects.length === 0) return;
    const idx = this.readIndex();
    const isoState = this.loadIsolationState();
    let indexDirty = false;
    for (const proj of projects) {
      if (!proj || typeof proj.id !== "string" || proj.origin === "batch") continue;
      const id = safeProjectId(proj.id);
      if (!id) continue;
      const alreadyIndexed = Boolean(idx.projects[id]);
      if (!alreadyIndexed && !hasMeaningfulProjectContent(proj)) continue;
      const dir = path.join(this.libraryDir, id);
      const filePath = path.join(dir, "project.ksproj");
      const mergedIso = proj.__isolatedSettings || isoState.byProject[proj.id] || null;
      const cleanProject = deepCloneJson(proj);
      if (mergedIso) cleanProject.__isolatedSettings = deepCloneJson(mergedIso);
      const payload = {
        format: "karamax-project",
        version: 2,
        savedAt: Date.now(),
        project: cleanProject,
        isolatedSettings: mergedIso
      };
      try {
        writeJsonAtomic(filePath, payload, false);
        idx.projects[id] = buildIndexEntry(cleanProject, mergedIso, dir, tempDir);
        indexDirty = true;
      } catch {
        // non-fatal during autosave mirror
      }
    }
    if (indexDirty) {
      this.writeIndex(idx.projects);
    }
  }

  loadProject(projectId) {
    const id = safeProjectId(projectId);
    if (!id) return null;
    const filePath = path.join(this.libraryDir, id, "project.ksproj");
    const bakPath = `${filePath}.bak`;
    const candidates = [filePath, bakPath].filter(fileExistsSafe);
    for (const fp of candidates) {
      try {
        const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
        const rawProj = parsed?.project || (parsed?.id ? parsed : null);
        if (!rawProj || typeof rawProj.id !== "string") continue;
        const sanitized = this.sanitizeProjectFn(rawProj);
        const isoState = this.loadIsolationState();
        const isolatedSettings = parsed?.isolatedSettings || rawProj.__isolatedSettings || isoState.byProject[rawProj.id] || null;
        if (isolatedSettings) {
          sanitized.__isolatedSettings = deepCloneJson(isolatedSettings);
        }
        return { project: sanitized, isolatedSettings };
      } catch {
        // try .bak fallback
      }
    }
    return null;
  }

  listProjects({ tempDir = "", workspaceProjects = [], openProjectIds = [] } = {}) {
    if (Array.isArray(workspaceProjects) && workspaceProjects.length > 0) {
      this.syncWorkspaceProjects(workspaceProjects, tempDir);
    }
    const idx = this.readIndex();
    const openSet = new Set(Array.isArray(openProjectIds) ? openProjectIds : []);
    // Also discover any library folders missing from projects_index.json
    let indexChanged = false;
    try {
      for (const ent of fs.readdirSync(this.libraryDir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const id = safeProjectId(ent.name);
        if (!id || idx.projects[id]) continue;
        const loaded = this.loadProject(id);
        if (loaded?.project) {
          idx.projects[id] = buildIndexEntry(loaded.project, loaded.isolatedSettings, path.join(this.libraryDir, id), tempDir);
          indexChanged = true;
        }
      }
    } catch {
      // ignore
    }
    // Prune index entries whose project.ksproj no longer exists
    for (const id of Object.keys(idx.projects)) {
      const fp = path.join(this.libraryDir, id, "project.ksproj");
      if (!fileExistsSafe(fp) && !fileExistsSafe(`${fp}.bak`)) {
        delete idx.projects[id];
        indexChanged = true;
      }
    }
    if (indexChanged) this.writeIndex(idx.projects);

    const results = [];
    for (const [id, meta] of Object.entries(idx.projects)) {
      let tempBytes = 0;
      const sessionIds = Array.isArray(meta.sessionIds) ? meta.sessionIds : [];
      if (tempDir) {
        for (const sess of sessionIds) {
          const sessPath = path.join(tempDir, sess);
          if (fs.existsSync(sessPath)) {
            tempBytes += measureEntrySafe(sessPath).bytes;
          }
        }
        const rootFiles = Array.isArray(meta.rootFiles) ? meta.rootFiles : [];
        for (const rf of rootFiles) {
          const rfPath = path.join(tempDir, rf);
          if (fileExistsSafe(rfPath)) {
            tempBytes += measureEntrySafe(rfPath).bytes;
          }
        }
      }
      const mediaPath = String(meta.mediaFilePath || "");
      const mediaMissing = Boolean(mediaPath && !fileExistsSafe(mediaPath));
      const hasBeat = Boolean(meta.instrumentalPath && fileExistsSafe(meta.instrumentalPath));
      const hasVocals = Boolean(meta.vocalsPath && fileExistsSafe(meta.vocalsPath));
      results.push({
        id: meta.id || id,
        name: meta.name || "Dự án Karaoke",
        createdAt: Number(meta.createdAt) || 0,
        updatedAt: Number(meta.updatedAt) || 0,
        mediaFileName: meta.mediaFileName || "",
        mediaFilePath: mediaPath,
        mediaMissing,
        duration: Number(meta.duration) || 0,
        lyricsCount: Number(meta.lyricsCount) || 0,
        timedLyricsCount: Number(meta.timedLyricsCount) || 0,
        hasBeat,
        hasVocals,
        activeTemplateName: meta.activeTemplateName || null,
        selectedPreset: meta.selectedPreset || null,
        savedFilePath: meta.savedFilePath || null,
        sessionCount: sessionIds.length,
        tempBytes,
        isOpen: openSet.has(meta.id || id)
      });
    }
    results.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return results;
  }

  renameProject(projectId, newName) {
    const clean = String(newName || "").trim().slice(0, 140);
    if (!clean) throw new Error("Tên dự án không được để trống.");
    const loaded = this.loadProject(projectId);
    if (!loaded?.project) throw new Error("Không tìm thấy dự án trong thư viện.");
    loaded.project.name = clean;
    loaded.project.updatedAt = Date.now();
    return this.saveProject(loaded.project, loaded.isolatedSettings);
  }

  duplicateProject(projectId, customName = "", tempDir = "") {
    const loaded = this.loadProject(projectId);
    if (!loaded?.project) throw new Error("Không tìm thấy dự án cần nhân bản.");
    const now = Date.now();
    const newId = `proj_${now}_${Math.random().toString(36).slice(2, 7)}`;
    const copyProj = deepCloneJson(loaded.project);
    copyProj.id = newId;
    copyProj.name = String(customName || "").trim() || `${copyProj.name || "Dự án"} (Bản sao)`;
    copyProj.createdAt = now;
    copyProj.updatedAt = now;
    const copyIso = loaded.isolatedSettings ? deepCloneJson(loaded.isolatedSettings) : null;
    if (copyIso) {
      copyIso.savedFilePath = null;
      copyProj.__isolatedSettings = copyIso;
    }
    const saved = this.saveProject(copyProj, copyIso, tempDir);
    return { project: copyProj, isolatedSettings: copyIso, entry: saved.entry };
  }

  deleteProject(projectId, { tempDir = "", purgeTemp = false, activeSessionIds = [], activeRootFiles = [] } = {}) {
    const id = safeProjectId(projectId);
    if (!id) throw new Error("Mã dự án không hợp lệ.");
    const idx = this.readIndex();
    const meta = idx.projects[id] || null;
    const loaded = this.loadProject(id);
    const candidateSessions = new Set(Array.isArray(meta?.sessionIds) ? meta.sessionIds : []);
    const candidateRoots = new Set(Array.isArray(meta?.rootFiles) ? meta.rootFiles : []);
    if (loaded?.project) {
      const refs = extractProjectSessionIds(loaded.project, tempDir);
      for (const s of refs.sessionIds) candidateSessions.add(s);
      for (const r of refs.rootFiles) candidateRoots.add(r);
    }

    const dir = path.join(this.libraryDir, id);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (idx.projects[id]) {
      delete idx.projects[id];
      this.writeIndex(idx.projects);
    }
    const isoState = this.loadIsolationState();
    if (isoState.byProject[projectId] || isoState.byProject[id]) {
      delete isoState.byProject[projectId];
      delete isoState.byProject[id];
      this.saveIsolationState(isoState.byProject);
    }

    let freedBytes = 0;
    const deletedSessions = [];
    const keptSharedSessions = [];
    if (purgeTemp && tempDir && (candidateSessions.size > 0 || candidateRoots.size > 0)) {
      // Re-scan remaining workspace + library projects to guarantee zero deletion of shared sessions!
      const protection = collectProtectedReferences({
        tempDir,
        projectsDir: this.projectsDir,
        activeSessionIds,
        activeRootFiles
      });
      if (!protection.abortedReason) {
        for (const sessId of candidateSessions) {
          if (protection.protectedSessions.has(sessId)) {
            keptSharedSessions.push(sessId);
            continue;
          }
          const sessPath = path.join(tempDir, sessId);
          if (fs.existsSync(sessPath)) {
            const res = deleteDirContentsSafely(sessPath);
            freedBytes += res.freedBytes;
            if (res.removedDir || !fs.existsSync(sessPath)) {
              deletedSessions.push(sessId);
            }
          }
        }
        for (const rf of candidateRoots) {
          if (protection.protectedRootFiles.has(rf)) continue;
          const rfPath = path.join(tempDir, rf);
          if (fileExistsSafe(rfPath)) {
            try {
              const sz = fs.lstatSync(rfPath).size;
              fs.unlinkSync(rfPath);
              freedBytes += sz;
            } catch {
              // ignore locked file
            }
          }
        }
      }
    }

    return {
      ok: true,
      deletedId: id,
      freedBytes,
      deletedSessions,
      keptSharedSessions
    };
  }
}
