import fs from "fs";
import os from "os";
import path from "path";

const SYSTEM_TEMP_CACHE_FILES = [
  "hw_profile_cache.json",
  "loinhacsong_index.json",
  "loinhacsong_pages_cache.json",
  "lyricsvn_cache.json",
  "lrclib_cache.json",
  "lyrics_online_cache.json",
  "lyrics_pool_cache.json"
];

export function resolveUserDataRoot() {
  const envDir = String(process.env.KARASTUDIO_USER_DATA || "").trim();
  if (envDir) return path.resolve(envDir);
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "KaraStudioAI_Data");
}

export function initUserDataLayout(projectRoot) {
  const dataRoot = resolveUserDataRoot();
  const tempDir = path.join(dataRoot, "temp");
  const outputDir = path.join(dataRoot, "output");
  const uploadsDir = path.join(dataRoot, "uploads");
  const thumbsCacheDir = path.join(tempDir, "thumbs_cache");
  const projectsDir = path.join(dataRoot, "projects");
  const templatesDir = path.join(dataRoot, "templates");
  const fontsDir = path.join(dataRoot, "fonts");
  const asrDir = path.join(dataRoot, "asr");
  const accelCacheDir = path.join(dataRoot, "accel_cache");
  const configPath = path.join(dataRoot, "config.json");
  const accelPath = path.join(dataRoot, "accel.json");

  for (const dir of [
    dataRoot,
    tempDir,
    outputDir,
    uploadsDir,
    thumbsCacheDir,
    projectsDir,
    templatesDir,
    fontsDir,
    asrDir,
    accelCacheDir
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    projectRoot,
    dataRoot,
    tempDir,
    outputDir,
    uploadsDir,
    thumbsCacheDir,
    projectsDir,
    templatesDir,
    fontsDir,
    asrDir,
    accelCacheDir,
    configPath,
    accelPath
  };
}

function writeFileAtomic(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmp, content, "utf8");
    fs.renameSync(tmp, targetPath);
  } catch {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
    }
    fs.writeFileSync(targetPath, content, "utf8");
  }
}

function copyIfMissing(src, dst) {
  try {
    if (!fs.existsSync(src) || fs.existsSync(dst)) return false;
    if (!fs.statSync(src).isFile()) return false;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    return true;
  } catch {
    return false;
  }
}

function scrubLegacyConfigSecret(legacyConfigPath, migratedConfigPath) {
  try {
    if (!fs.existsSync(legacyConfigPath) || !fs.existsSync(migratedConfigPath)) return false;
    const raw = JSON.parse(fs.readFileSync(legacyConfigPath, "utf8"));
    if (raw && typeof raw === "object" && typeof raw.geminiApiKey === "string" && raw.geminiApiKey.trim()) {
      const scrubbed = { ...raw, geminiApiKey: "" };
      writeFileAtomic(legacyConfigPath, JSON.stringify(scrubbed, null, 2));
      return true;
    }
  } catch {
  }
  return false;
}

export function migrateLegacyUserData(projectRoot, layout) {
  const markerPath = path.join(layout.dataRoot, ".migrated_v1.json");
  const legacyConfig = path.join(projectRoot, "config.json");
  const migrated = { files: [], scrubbedLegacySecret: false, removedOutTemp: false };

  if (!fs.existsSync(markerPath)) {
    if (copyIfMissing(legacyConfig, layout.configPath)) {
      migrated.files.push("config.json");
    }
    const legacyProjects = path.join(projectRoot, "projects");
    for (const f of ["workspace_autosave.json", "template_config.json", "default_template.kstpl"]) {
      if (copyIfMissing(path.join(legacyProjects, f), path.join(layout.projectsDir, f))) {
        migrated.files.push(`projects/${f}`);
      }
    }
    const legacyTemp = path.join(projectRoot, "temp");
    for (const f of SYSTEM_TEMP_CACHE_FILES) {
      if (copyIfMissing(path.join(legacyTemp, f), path.join(layout.tempDir, f))) {
        migrated.files.push(`temp/${f}`);
      }
    }
    const legacyTemplates = path.join(projectRoot, "templates");
    try {
      if (fs.existsSync(legacyTemplates) && fs.statSync(legacyTemplates).isDirectory()) {
        for (const entry of fs.readdirSync(legacyTemplates, { withFileTypes: true })) {
          if (entry.isFile()) {
            if (copyIfMissing(path.join(legacyTemplates, entry.name), path.join(layout.templatesDir, entry.name))) {
              migrated.files.push(`templates/${entry.name}`);
            }
          }
        }
      }
    } catch {
    }
    try {
      writeFileAtomic(
        markerPath,
        JSON.stringify({ version: 1, migratedAt: Date.now(), source: projectRoot, files: migrated.files }, null, 2)
      );
    } catch {
    }
  }

  migrated.scrubbedLegacySecret = scrubLegacyConfigSecret(legacyConfig, layout.configPath);

  const orphanOutTemp = path.join(projectRoot, "out", "temp");
  try {
    if (fs.existsSync(orphanOutTemp) && fs.statSync(orphanOutTemp).isDirectory()) {
      fs.rmSync(orphanOutTemp, { recursive: true, force: true });
      migrated.removedOutTemp = true;
    }
  } catch {
  }

  return migrated;
}

function measureDirBytes(dirPath) {
  let total = 0;
  let latestMtime = 0;
  try {
    const stack = [dirPath];
    while (stack.length > 0) {
      const cur = stack.pop();
      const entries = fs.readdirSync(cur, { withFileTypes: true });
      for (const e of entries) {
        const full = path.join(cur, e.name);
        try {
          if (e.isDirectory()) {
            stack.push(full);
          } else if (e.isFile()) {
            const st = fs.statSync(full);
            total += st.size;
            if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
          }
        } catch {
        }
      }
    }
  } catch {
  }
  return { bytes: total, latestMtime };
}

export function enforceTempMaxSize(tempDir, protectedSessions = new Set(), maxBytes = 4 * 1024 * 1024 * 1024) {
  let freedBytes = 0;
  let deletedSessions = 0;
  try {
    if (!fs.existsSync(tempDir)) return { freedBytes, deletedSessions };
    const sessions = [];
    let totalBytes = 0;
    for (const entry of fs.readdirSync(tempDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("session_")) continue;
      const full = path.join(tempDir, entry.name);
      const { bytes, latestMtime } = measureDirBytes(full);
      totalBytes += bytes;
      if (!protectedSessions.has(entry.name)) {
        sessions.push({ name: entry.name, full, bytes, latestMtime });
      }
    }
    if (totalBytes <= maxBytes) return { freedBytes, deletedSessions };
    sessions.sort((a, b) => a.latestMtime - b.latestMtime);
    for (const s of sessions) {
      if (totalBytes <= maxBytes) break;
      try {
        fs.rmSync(s.full, { recursive: true, force: true });
        totalBytes -= s.bytes;
        freedBytes += s.bytes;
        deletedSessions++;
      } catch {
      }
    }
  } catch {
  }
  return { freedBytes, deletedSessions };
}

export function escapeFfmpegFilterPath(filePath) {
  return String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'");
}

export function sanitizeExportPart(raw, fallback = "") {
  const cleaned = String(raw ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
  return cleaned || fallback;
}

/**
 * Build a Windows-safe unique output path capped below MAX_PATH (260 chars),
 * sanitizing illegal path characters in both the base filename and user suffix.
 */
export function buildSafeOutputFilePath(
  exportDir,
  rawBase,
  rawSuffix = "",
  ext = ".mp4",
  cleanFileName = true,
  fallbackBase = "KaraStudio_Track"
) {
  const safeDir = path.resolve(String(exportDir || process.cwd()));
  const dotExt = String(ext || ".mp4").startsWith(".") ? String(ext) : `.${ext}`;
  const suffix = sanitizeExportPart(rawSuffix, "").slice(0, 40);
  const fullBase = sanitizeExportPart(rawBase, fallbackBase);

  // Reserve room for path separator, suffix, counter `_(999)` or `_1795739860000`, extension, and safety margin
  const maxFullPathLen = 238;
  const reserveLen = suffix.length + dotExt.length + 18;
  const maxBaseLen = Math.max(16, Math.min(140, maxFullPathLen - safeDir.length - 1 - reserveLen));
  let safeBase = fullBase;
  if (safeBase.length > maxBaseLen) {
    safeBase = safeBase.slice(0, maxBaseLen).replace(/[. _-]+$/g, "").trim() || fallbackBase;
  }

  let fileName = cleanFileName ? `${safeBase}${suffix}${dotExt}` : `${safeBase}${suffix}_${Date.now()}${dotExt}`;
  let outputPath = path.join(safeDir, fileName);
  if (cleanFileName && fs.existsSync(outputPath)) {
    let counter = 1;
    while (fs.existsSync(outputPath) && counter < 999) {
      fileName = `${safeBase}${suffix}_(${counter})${dotExt}`;
      outputPath = path.join(safeDir, fileName);
      counter++;
    }
  }
  return { outputPath, fileName, safeBase, suffix };
}
