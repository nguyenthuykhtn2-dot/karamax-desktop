import fs11 from "fs";
import path12 from "path";

var TEMPLATE_EXTS = /* @__PURE__ */ new Set([".kstpl", ".json"]);
var MAX_RECENT_TEMPLATES = 12;
function isRecord(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}
function fileExistsSafe2(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    return fs11.existsSync(filePath) && fs11.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
function normalizePathKey(p) {
  const norm = path12.normalize(p);
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}
function sanitizeFileName(name) {
  const cleaned = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").slice(0, 80).trim();
  return cleaned || "Mau_Karaoke";
}
function writeJsonAtomic2(filePath, data) {
  const dir = path12.dirname(filePath);
  fs11.mkdirSync(dir, { recursive: true });
  const content = JSON.stringify(data, null, 2);
  const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs11.writeFileSync(tmpFile, content, "utf8");
    fs11.renameSync(tmpFile, filePath);
  } catch {
    try {
      if (fs11.existsSync(tmpFile)) fs11.unlinkSync(tmpFile);
    } catch {
    }
    fs11.writeFileSync(filePath, content, "utf8");
  }
}
function deepCloneJsonSafe(val) {
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return isRecord(val) ? { ...val } : val;
  }
}
const VALID_STYLE_NESTED_KEYS = new Set(["karamax", "actorStyles", "customActors"]);
const SIGNAL_SUFFIX_RE = /^[a-z]+-(orb|star|heart|note|diamond|flower|mic|butterfly|crown|ring)$/i;

function sanitizeTemplateSubtitleStyle(rawStyle) {
  const style = isRecord(rawStyle) ? deepCloneJsonSafe(rawStyle) : {};
  // Templates must NEVER carry a previous song's title or deprecated third-party sub-blocks.
  style.introCardTitle = "";
  for (const key of Object.keys(style)) {
    if (isRecord(style[key]) && !VALID_STYLE_NESTED_KEYS.has(key)) {
      delete style[key];
    }
  }
  if (typeof style.countdownType === "string") {
    const m = style.countdownType.trim().match(SIGNAL_SUFFIX_RE);
    if (m) style.countdownType = `karamax-${m[1].toLowerCase()}`;
  }
  if (isRecord(style.karamax) && isRecord(style.karamax.decoration) && isRecord(style.karamax.decoration.introCard)) {
    if (typeof style.karamax.decoration.introCard.title === "string") {
      style.karamax.decoration.introCard.title = "";
    }
  }
  return style;
}
function normalizeTemplatePayload(raw, fallbackName = "M\u1EABu c\u1EA5u h\xECnh") {
  if (!isRecord(raw)) {
    throw new Error("D\u1EEF li\u1EC7u m\u1EABu c\u1EA5u h\xECnh kh\xF4ng h\u1EE3p l\u1EC7.");
  }
  const now = Date.now();
  if (isRecord(raw.settings) && isRecord(raw.settings.subtitleStyle)) {
    const settings = deepCloneJsonSafe(raw.settings);
    return {
      format: "karastudio-template",
      version: Number(raw.version) || 1,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : fallbackName,
      description: typeof raw.description === "string" ? raw.description.trim() : "",
      createdAt: Number(raw.createdAt) || now,
      updatedAt: Number(raw.updatedAt) || now,
      settings: {
        ...settings,
        selectedPreset: typeof settings.selectedPreset === "string" && settings.selectedPreset.trim() ? settings.selectedPreset.trim() : "custom",
        subtitleStyle: sanitizeTemplateSubtitleStyle(settings.subtitleStyle)
      }
    };
  }
  const projCandidate = isRecord(raw.project) ? raw.project : raw;
  if (isRecord(projCandidate.subtitleStyle)) {
    const nameFromProj = typeof projCandidate.name === "string" && projCandidate.name.trim() ? projCandidate.name.trim() : fallbackName;
    const settings = {
      selectedPreset: typeof projCandidate.selectedPreset === "string" && projCandidate.selectedPreset.trim() ? projCandidate.selectedPreset.trim() : "custom",
      subtitleStyle: sanitizeTemplateSubtitleStyle(projCandidate.subtitleStyle)
    };
    if (typeof projCandidate.beatVolumeDb === "number") settings.beatVolumeDb = projCandidate.beatVolumeDb;
    if (typeof projCandidate.vocalVolumeDb === "number") settings.vocalVolumeDb = projCandidate.vocalVolumeDb;
    if (typeof projCandidate.isBeatMuted === "boolean") settings.isBeatMuted = projCandidate.isBeatMuted;
    if (typeof projCandidate.isVocalMuted === "boolean") settings.isVocalMuted = projCandidate.isVocalMuted;
    if (typeof projCandidate.pitchShift === "number") settings.pitchShift = projCandidate.pitchShift;
    if (typeof projCandidate.syncOffsetMs === "number") settings.syncOffsetMs = projCandidate.syncOffsetMs;
    if (typeof projCandidate.playbackRate === "number") settings.playbackRate = projCandidate.playbackRate;
    if (typeof projCandidate.lyricSource === "string") settings.lyricSource = projCandidate.lyricSource;
    return {
      format: "karastudio-template",
      version: 1,
      name: nameFromProj,
      description: "Nh\u1EADp t\u1EEB t\u1EC7p d\u1EF1 \xE1n (.ksproj)",
      createdAt: Number(projCandidate.createdAt) || now,
      updatedAt: Number(projCandidate.updatedAt) || now,
      settings
    };
  }
  throw new Error("File kh\xF4ng ch\u1EE9a c\u1EA5u h\xECnh m\u1EABu h\u1EE3p l\u1EC7 (thi\u1EBFu subtitleStyle).");
}
function summarizeTemplate(filePath, rootDir, template, statMtimeMs) {
  const style = template.settings.subtitleStyle || {};
  const relDir = path12.relative(rootDir, path12.dirname(filePath));
  return {
    filePath,
    fileName: path12.basename(filePath),
    relativeFolder: relDir && relDir !== "." ? relDir : "",
    name: template.name || path12.basename(filePath, path12.extname(filePath)),
    description: template.description || "",
    updatedAt: template.updatedAt || Math.round(statMtimeMs),
    presetId: template.settings.selectedPreset,
    font: typeof style.font === "string" ? style.font : void 0,
    fontSize: typeof style.fontSize === "number" ? style.fontSize : void 0,
    layout: typeof style.layout === "string" ? style.layout : void 0,
    normalColor: typeof style.normalColor === "string" ? style.normalColor : void 0,
    activeColor: typeof style.activeColor === "string" ? style.activeColor : void 0,
    strokeColor: typeof style.strokeColor === "string" ? style.strokeColor : void 0,
    activeStrokeColor: typeof style.activeStrokeColor === "string" ? style.activeStrokeColor : void 0,
    wipeStyle: typeof style.wipeStyle === "string" ? style.wipeStyle : void 0,
    strokeWidth: typeof style.strokeWidth === "number" ? style.strokeWidth : void 0,
    shadowGlow: typeof style.shadowGlow === "number" ? style.shadowGlow : void 0,
    shadowColor: typeof style.shadowColor === "string" ? style.shadowColor : void 0,
    isBold: typeof style.isBold === "boolean" ? style.isBold : void 0,
    isItalic: typeof style.isItalic === "boolean" ? style.isItalic : void 0
  };
}
var TemplateStore = class {
  defaultTemplatesDir;
  configFile;
  defaultTemplateFile;
  constructor(projectRoot) {
    this.defaultTemplatesDir = path12.join(projectRoot, "templates");
    const projectsDir = path12.join(projectRoot, "projects");
    this.configFile = path12.join(projectsDir, "template_config.json");
    this.defaultTemplateFile = path12.join(projectsDir, "default_template.kstpl");
    fs11.mkdirSync(this.defaultTemplatesDir, { recursive: true });
    fs11.mkdirSync(projectsDir, { recursive: true });
  }
  readMeta() {
    try {
      if (fileExistsSafe2(this.configFile)) {
        const parsed = JSON.parse(fs11.readFileSync(this.configFile, "utf8"));
        return {
          version: Number(parsed.version) || 1,
          templatesDir: typeof parsed.templatesDir === "string" ? parsed.templatesDir : void 0,
          recentTemplates: Array.isArray(parsed.recentTemplates) ? parsed.recentTemplates.filter(
            (r) => Boolean(r && typeof r.filePath === "string" && typeof r.name === "string")
          ) : []
        };
      }
    } catch {
    }
    return { version: 1, recentTemplates: [] };
  }
  writeMeta(meta) {
    writeJsonAtomic2(this.configFile, {
      version: 1,
      templatesDir: meta.templatesDir,
      recentTemplates: (meta.recentTemplates || []).slice(0, MAX_RECENT_TEMPLATES)
    });
  }
  recordRecent(filePath, name) {
    const meta = this.readMeta();
    const key = normalizePathKey(filePath);
    const filtered = (meta.recentTemplates || []).filter((item) => normalizePathKey(item.filePath) !== key);
    const next = [
      { filePath: path12.normalize(filePath), name, usedAt: Date.now() },
      ...filtered
    ].slice(0, MAX_RECENT_TEMPLATES);
    this.writeMeta({ ...meta, recentTemplates: next });
  }
  removeRecent(filePath) {
    const meta = this.readMeta();
    const key = normalizePathKey(filePath);
    const filtered = (meta.recentTemplates || []).filter((item) => normalizePathKey(item.filePath) !== key);
    this.writeMeta({ ...meta, recentTemplates: filtered });
  }
  getTemplatesDir() {
    const meta = this.readMeta();
    const configured = meta.templatesDir?.trim();
    if (configured) {
      try {
        fs11.mkdirSync(configured, { recursive: true });
        return configured;
      } catch {
      }
    }
    fs11.mkdirSync(this.defaultTemplatesDir, { recursive: true });
    return this.defaultTemplatesDir;
  }
  loadDefaultTemplate() {
    if (!fileExistsSafe2(this.defaultTemplateFile)) return null;
    try {
      const raw = JSON.parse(fs11.readFileSync(this.defaultTemplateFile, "utf8"));
      return normalizeTemplatePayload(raw, "M\u1EABu m\u1EB7c \u0111\u1ECBnh");
    } catch {
      return null;
    }
  }
  getConfig() {
    const meta = this.readMeta();
    const templatesDir = this.getTemplatesDir();
    const defaultTemplate = this.loadDefaultTemplate();
    const validRecent = (meta.recentTemplates || []).filter((r) => fileExistsSafe2(r.filePath));
    if (validRecent.length !== (meta.recentTemplates || []).length) {
      this.writeMeta({ ...meta, recentTemplates: validRecent });
    }
    return {
      templatesDir,
      hasDefaultTemplate: Boolean(defaultTemplate),
      defaultTemplateName: defaultTemplate?.name || null,
      defaultTemplate,
      recentTemplates: validRecent
    };
  }
  setTemplatesDir(dirPath) {
    const trimmed = String(dirPath || "").trim();
    if (!trimmed) {
      throw new Error("\u0110\u01B0\u1EDDng d\u1EABn th\u01B0 m\u1EE5c m\u1EABu kh\xF4ng \u0111\u01B0\u1EE3c \u0111\u1EC3 tr\u1ED1ng.");
    }
    const normalized = path12.normalize(trimmed);
    fs11.mkdirSync(normalized, { recursive: true });
    const meta = this.readMeta();
    this.writeMeta({ ...meta, templatesDir: normalized });
    return this.getConfig();
  }
  saveTemplateFile(filePath, rawTemplate) {
    const trimmed = String(filePath || "").trim();
    if (!trimmed) {
      throw new Error("Thi\u1EBFu \u0111\u01B0\u1EDDng d\u1EABn l\u01B0u file m\u1EABu.");
    }
    const normalizedPath = path12.normalize(trimmed);
    const fallbackName = path12.basename(normalizedPath, path12.extname(normalizedPath)) || "M\u1EABu c\u1EA5u h\xECnh";
    const template = normalizeTemplatePayload(rawTemplate, fallbackName);
    template.updatedAt = Date.now();
    writeJsonAtomic2(normalizedPath, template);
    this.recordRecent(normalizedPath, template.name);
    return { filePath: normalizedPath, template };
  }
  saveTemplateToLibrary(name, rawTemplate, targetDir) {
    const dir = targetDir?.trim() ? path12.normalize(targetDir.trim()) : this.getTemplatesDir();
    fs11.mkdirSync(dir, { recursive: true });
    const safeBase = sanitizeFileName(name);
    const filePath = path12.join(dir, `${safeBase}.kstpl`);
    const baseObj = isRecord(rawTemplate) ? { ...rawTemplate, name: name.trim() || safeBase } : rawTemplate;
    return this.saveTemplateFile(filePath, baseObj);
  }
  loadTemplateFile(filePath) {
    const trimmed = String(filePath || "").trim();
    if (!fileExistsSafe2(trimmed)) {
      throw new Error("Kh\xF4ng t\xECm th\u1EA5y t\u1EC7p m\u1EABu c\u1EA5u h\xECnh.");
    }
    const normalizedPath = path12.normalize(trimmed);
    const raw = JSON.parse(fs11.readFileSync(normalizedPath, "utf8"));
    const fallbackName = path12.basename(normalizedPath, path12.extname(normalizedPath));
    const template = normalizeTemplatePayload(raw, fallbackName);
    this.recordRecent(normalizedPath, template.name);
    return { filePath: normalizedPath, template };
  }
  deleteTemplateFile(filePath) {
    const trimmed = String(filePath || "").trim();
    if (!trimmed) throw new Error("Thi\u1EBFu \u0111\u01B0\u1EDDng d\u1EABn file m\u1EABu c\u1EA7n x\xF3a.");
    const normalizedPath = path12.resolve(trimmed);
    const ext = path12.extname(normalizedPath).toLowerCase();
    if (!TEMPLATE_EXTS.has(ext)) {
      throw new Error("Ch\u1EC9 cho ph\xE9p x\xF3a t\u1EC7p m\u1EABu (.kstpl / .json).");
    }
    const allowedRoots = [this.getTemplatesDir(), this.defaultTemplatesDir]
      .filter(Boolean)
      .map((dir) => {
        const resolved = path12.resolve(dir);
        try {
          return fs11.existsSync(resolved) ? fs11.realpathSync(resolved) : resolved;
        } catch {
          return resolved;
        }
      });
    let effectiveTarget = normalizedPath;
    try {
      if (fs11.existsSync(normalizedPath)) {
        effectiveTarget = fs11.realpathSync(normalizedPath);
      }
    } catch {
      effectiveTarget = normalizedPath;
    }
    const normCmp = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
    const targetCmp = normCmp(effectiveTarget);
    const isContained = allowedRoots.some((root) => {
      const rootCmp = normCmp(root);
      const prefix = rootCmp.endsWith(path12.sep) ? rootCmp : rootCmp + path12.sep;
      return targetCmp.startsWith(prefix);
    });
    if (!isContained) {
      const forbiddenErr = new Error("T\u1EEB ch\u1ED1i x\xF3a: t\u1EC7p n\u1EB1m ngo\xE0i th\u01B0 m\u1EE5c m\u1EABu cho ph\xE9p (templatesDir).");
      forbiddenErr.statusCode = 403;
      throw forbiddenErr;
    }
    if (fileExistsSafe2(effectiveTarget)) {
      fs11.unlinkSync(effectiveTarget);
    }
    this.removeRecent(normalizedPath);
  }
  saveDefaultTemplate(rawTemplate) {
    const template = normalizeTemplatePayload(rawTemplate, "M\u1EABu m\u1EB7c \u0111\u1ECBnh");
    template.updatedAt = Date.now();
    writeJsonAtomic2(this.defaultTemplateFile, template);
    return this.getConfig();
  }
  resetDefaultTemplate() {
    if (fileExistsSafe2(this.defaultTemplateFile)) {
      fs11.unlinkSync(this.defaultTemplateFile);
    }
    return this.getConfig();
  }
  clearRecentTemplates() {
    const meta = this.readMeta();
    this.writeMeta({ ...meta, recentTemplates: [] });
    return this.getConfig();
  }
  listTemplates(dirPath, maxDepth = 2) {
    const rootDir = dirPath?.trim() ? path12.normalize(dirPath.trim()) : this.getTemplatesDir();
    if (!fs11.existsSync(rootDir)) return [];
    const results = [];
    const walk = (dir, depth) => {
      if (depth > maxDepth) return;
      let entries;
      try {
        entries = fs11.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path12.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
            walk(fullPath, depth + 1);
          }
        } else if (entry.isFile() && TEMPLATE_EXTS.has(path12.extname(entry.name).toLowerCase())) {
          try {
            const raw = JSON.parse(fs11.readFileSync(fullPath, "utf8"));
            if (!isRecord(raw)) continue;
            if (raw.format !== "karastudio-template" && !(isRecord(raw.settings) && isRecord(raw.settings.subtitleStyle))) {
              continue;
            }
            const fallbackName = path12.basename(fullPath, path12.extname(fullPath));
            const tpl = normalizeTemplatePayload(raw, fallbackName);
            const stat = fs11.statSync(fullPath);
            results.push(summarizeTemplate(fullPath, rootDir, tpl, stat.mtimeMs));
          } catch {
          }
        }
      }
    };
    walk(rootDir, 0);
    results.sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
    return results;
  }
};

export {
  TemplateStore
};
