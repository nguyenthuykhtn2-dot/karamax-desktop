import { ProjectLibraryStore } from "./projectLibrary.mjs";
import { sanitizeHomoglyphsAndUnicode } from "./subtitles.mjs";
import fs9 from "fs";
import path10 from "path";

function fileExistsSafe(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    return fs9.existsSync(filePath) && fs9.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
function resolveStemWithSiblingFallback(stemPath) {
  if (!stemPath || typeof stemPath !== "string") {
    return { resolvedPath: null, ext: "" };
  }
  if (fileExistsSafe(stemPath)) {
    return { resolvedPath: stemPath, ext: path10.extname(stemPath).toLowerCase() };
  }
  const lower = stemPath.toLowerCase();
  if (lower.endsWith(".wav") || lower.endsWith(".flac")) {
    const altExt = lower.endsWith(".wav") ? ".flac" : ".wav";
    const altPath = stemPath.slice(0, lower.endsWith(".wav") ? -4 : -5) + altExt;
    if (fileExistsSafe(altPath)) {
      return { resolvedPath: altPath, ext: altExt };
    }
  }
  return { resolvedPath: null, ext: "" };
}
function syncStemUrlExtension(url, ext) {
  if (typeof url !== "string" || !url || ext !== ".wav" && ext !== ".flac") {
    return url;
  }
  return url.replace(/\.(wav|flac)(\?.*)?$/i, `${ext}$2`);
}
function sanitizeProjectForRestore(project) {
  const clone = { ...project };
  if (clone.currentVideo && typeof clone.currentVideo === "object") {
    const hasMainFile = fileExistsSafe(clone.currentVideo.filePath);
    const hasAudioSrc = fileExistsSafe(clone.currentVideo.audioSourcePath);
    clone.currentVideo = {
      ...clone.currentVideo,
      isMissing: !hasMainFile,
      audioSourcePath: hasAudioSrc ? clone.currentVideo.audioSourcePath : null
    };
  }
  if (clone.backgroundVideo && typeof clone.backgroundVideo === "object") {
    const hasBgFile = fileExistsSafe(clone.backgroundVideo.filePath);
    clone.backgroundVideo = {
      ...clone.backgroundVideo,
      isMissing: !hasBgFile
    };
  }
  if (clone.externalBeatTrack && typeof clone.externalBeatTrack === "object") {
    const hasExtPath = typeof clone.externalBeatTrack.filePath === "string" && clone.externalBeatTrack.filePath.length > 0;
    clone.externalBeatTrack = {
      ...clone.externalBeatTrack,
      isMissing: hasExtPath ? !fileExistsSafe(clone.externalBeatTrack.filePath) : false
    };
  }
  if (Array.isArray(clone.audioTracks)) {
    clone.audioTracks = clone.audioTracks.map((trk) => {
      if (!trk || typeof trk !== "object") return trk;
      const hasTrkPath = typeof trk.filePath === "string" && trk.filePath.length > 0;
      return {
        ...trk,
        isMissing: hasTrkPath ? !fileExistsSafe(trk.filePath) : false
      };
    });
  }
  const inst = resolveStemWithSiblingFallback(clone.instrumentalPath);
  if (!inst.resolvedPath) {
    clone.instrumentalPath = null;
    clone.instrumentalUrl = null;
    clone.instrumentalWaveform = [];
    if (clone.activeAudioTrack === "beat") {
      clone.activeAudioTrack = "original";
    }
  } else {
    clone.instrumentalPath = inst.resolvedPath;
    clone.instrumentalUrl = syncStemUrlExtension(clone.instrumentalUrl, inst.ext);
  }
  const voc = resolveStemWithSiblingFallback(clone.vocalsPath);
  if (!voc.resolvedPath) {
    clone.vocalsPath = null;
    clone.vocalsUrl = null;
    clone.vocalsWaveform = [];
  } else {
    clone.vocalsPath = voc.resolvedPath;
    clone.vocalsUrl = syncStemUrlExtension(clone.vocalsUrl, voc.ext);
  }
  if (typeof clone.vocalsDryPath === "string" && clone.vocalsDryPath) {
    const dry = resolveStemWithSiblingFallback(clone.vocalsDryPath);
    if (!dry.resolvedPath) {
      clone.vocalsDryPath = null;
      clone.vocalsDryUrl = null;
    } else {
      clone.vocalsDryPath = dry.resolvedPath;
      clone.vocalsDryUrl = syncStemUrlExtension(clone.vocalsDryUrl, dry.ext);
    }
  }
  if (typeof clone.customLyricsText === "string" && clone.customLyricsText) {
    clone.customLyricsText = sanitizeHomoglyphsAndUnicode(clone.customLyricsText);
  }
  if (Array.isArray(clone.lyricsLines) && clone.lyricsLines.length > 0) {
    clone.lyricsLines = clone.lyricsLines.map((l2) => {
      if (!l2 || typeof l2 !== "object") return l2;
      const cleanText = typeof l2.text === "string" ? sanitizeHomoglyphsAndUnicode(l2.text) : l2.text;
      const cleanSylls = Array.isArray(l2.syllables) ? l2.syllables.map((sy) => sy && typeof sy.text === "string" ? { ...sy, text: sanitizeHomoglyphsAndUnicode(sy.text) } : sy) : l2.syllables;
      return { ...l2, text: cleanText, syllables: cleanSylls };
    });
  }
  return clone;
}
var ProjectWorkspaceStore = class {
  projectsDir;
  workspaceFile;
  batchDir;
  batchStateFile;
  library;
  constructor(projectRoot) {
    this.projectsDir = path10.join(projectRoot, "projects");
    this.workspaceFile = path10.join(this.projectsDir, "workspace_autosave.json");
    this.batchDir = path10.join(this.projectsDir, "batch");
    this.batchStateFile = path10.join(this.projectsDir, "batch_state.json");
    fs9.mkdirSync(this.projectsDir, { recursive: true });
    fs9.mkdirSync(this.batchDir, { recursive: true });
    this.library = new ProjectLibraryStore(this.projectsDir, sanitizeProjectForRestore);
  }
  getWorkspaceFilePath() {
    return this.workspaceFile;
  }
  getBatchProjectFilePath(projectId) {
    const safeId = String(projectId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 96);
    if (!safeId) throw new Error("Invalid batch projectId");
    return path10.join(this.batchDir, `${safeId}.ksproj`);
  }
  loadBatchState() {
    try {
      if (!fs9.existsSync(this.batchStateFile)) return null;
      const raw = fs9.readFileSync(this.batchStateFile, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const queue = Array.isArray(parsed.batchQueue) ? parsed.batchQueue : [];
      return {
        version: Number(parsed.version) || 2,
        batchQueue: queue,
        batchConfig: parsed.batchConfig && typeof parsed.batchConfig === "object" ? parsed.batchConfig : null,
        savedAt: Number(parsed.savedAt) || Date.now()
      };
    } catch {
      return null;
    }
  }
  saveBatchState(snapshot) {
    const payload = {
      version: 2,
      batchQueue: Array.isArray(snapshot?.batchQueue) ? snapshot.batchQueue : [],
      batchConfig: snapshot?.batchConfig && typeof snapshot.batchConfig === "object" ? snapshot.batchConfig : {},
      savedAt: Date.now()
    };
    fs9.mkdirSync(this.projectsDir, { recursive: true });
    const tmpFile = `${this.batchStateFile}.tmp.${process.pid}.${Date.now()}`;
    fs9.writeFileSync(tmpFile, JSON.stringify(payload), "utf8");
    fs9.renameSync(tmpFile, this.batchStateFile);
    return payload;
  }
  saveBatchProject(projectId, project) {
    fs9.mkdirSync(this.batchDir, { recursive: true });
    const filePath = this.getBatchProjectFilePath(projectId);
    const payload = {
      format: "karastudio-project",
      version: 1,
      origin: "batch",
      savedAt: Date.now(),
      project: { ...project, id: projectId, origin: "batch" }
    };
    const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs9.writeFileSync(tmpFile, JSON.stringify(payload), "utf8");
    fs9.renameSync(tmpFile, filePath);
    return { filePath, savedAt: payload.savedAt };
  }
  loadBatchProject(projectId) {
    const filePath = this.getBatchProjectFilePath(projectId);
    if (!fileExistsSafe(filePath)) return null;
    const raw = fs9.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const project = parsed?.project || (parsed?.id ? parsed : void 0);
    if (!project || typeof project.id !== "string") return null;
    return sanitizeProjectForRestore(project);
  }
  deleteBatchProject(projectId) {
    try {
      const filePath = this.getBatchProjectFilePath(projectId);
      if (fs9.existsSync(filePath)) {
        fs9.unlinkSync(filePath);
        return true;
      }
    } catch {
    }
    return false;
  }
  loadWorkspace() {
    try {
      if (!fs9.existsSync(this.workspaceFile)) return null;
      const raw = fs9.readFileSync(this.workspaceFile, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.projects) || parsed.projects.length === 0) {
        return null;
      }
      const sanitizedProjects = parsed.projects.filter((p) => Boolean(p && typeof p.id === "string")).map((p) => sanitizeProjectForRestore(p));
      if (sanitizedProjects.length === 0) return null;
      const activeExists = sanitizedProjects.some((p) => p.id === parsed.activeProjectId);
      return {
        version: Number(parsed.version) || 1,
        activeProjectId: activeExists ? String(parsed.activeProjectId) : sanitizedProjects[0].id,
        projects: sanitizedProjects,
        savedAt: Number(parsed.savedAt) || Date.now()
      };
    } catch {
      return null;
    }
  }
  saveWorkspace(snapshot, tempDir = "") {
    const projects = Array.isArray(snapshot.projects) ? snapshot.projects : [];
    const activeProjectId = snapshot.activeProjectId && projects.some((p) => p.id === snapshot.activeProjectId) ? snapshot.activeProjectId : projects[0]?.id || "";
    const payload = {
      version: 1,
      activeProjectId,
      projects,
      savedAt: Date.now()
    };
    fs9.mkdirSync(this.projectsDir, { recursive: true });
    const tmpFile = `${this.workspaceFile}.tmp.${process.pid}.${Date.now()}`;
    fs9.writeFileSync(tmpFile, JSON.stringify(payload), "utf8");
    fs9.renameSync(tmpFile, this.workspaceFile);
    try {
      this.library.syncWorkspaceProjects(projects, tempDir);
    } catch {
      // non-fatal mirror into CapCut-style library
    }
    return payload;
  }
  removeProjectFromWorkspaceFile(projectId) {
    try {
      if (!fs9.existsSync(this.workspaceFile)) return false;
      const raw = fs9.readFileSync(this.workspaceFile, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.projects)) return false;
      const next = parsed.projects.filter((p) => p && p.id !== projectId);
      if (next.length === parsed.projects.length) return false;
      const nextActive = next.some((p) => p.id === parsed.activeProjectId) ? parsed.activeProjectId : next[0]?.id || "";
      const tmpFile = `${this.workspaceFile}.tmp.${process.pid}.${Date.now()}`;
      fs9.writeFileSync(tmpFile, JSON.stringify({ ...parsed, activeProjectId: nextActive, projects: next, savedAt: Date.now() }), "utf8");
      fs9.renameSync(tmpFile, this.workspaceFile);
      return true;
    } catch {
      return false;
    }
  }
  saveSingleProjectFile(filePath, project) {
    const dir = path10.dirname(filePath);
    fs9.mkdirSync(dir, { recursive: true });
    const payload = {
      format: "karastudio-project",
      version: 2,
      savedAt: Date.now(),
      project,
      ...(project?.__isolatedSettings ? { isolatedSettings: project.__isolatedSettings } : {})
    };
    const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs9.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), "utf8");
      fs9.renameSync(tmpFile, filePath);
    } catch {
      try {
        if (fs9.existsSync(tmpFile)) fs9.unlinkSync(tmpFile);
      } catch {
      }
      fs9.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
    }
  }
  loadSingleProjectFile(filePath) {
    if (!fileExistsSafe(filePath)) {
      throw new Error("Kh\xF4ng t\xECm th\u1EA5y file d\u1EF1 \xE1n.");
    }
    const raw = fs9.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const project = parsed?.project || (parsed?.id ? parsed : void 0);
    if (!project || typeof project.id !== "string") {
      throw new Error("File d\u1EF1 \xE1n (.ksproj) kh\xF4ng \u0111\xFAng \u0111\u1ECBnh d\u1EA1ng.");
    }
    const sanitized = sanitizeProjectForRestore(project);
    const iso = parsed?.isolatedSettings || project.__isolatedSettings || null;
    if (iso && typeof iso === "object") {
      sanitized.__isolatedSettings = { ...iso, savedFilePath: filePath };
    } else {
      sanitized.__isolatedSettings = { savedFilePath: filePath };
    }
    return sanitized;
  }
};

export {
  ProjectWorkspaceStore
};
