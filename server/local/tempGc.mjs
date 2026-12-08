import fs10 from "fs";
import path11 from "path";

var DEFAULT_MAX_AGE_DAYS = 7;
var MS_PER_DAY = 864e5;
var PROTECTED_SYSTEM_CACHE_NAMES = /* @__PURE__ */ new Set([
  "thumbs_cache",
  "hw_profile_cache.json",
  "loinhacsong_index.json",
  "loinhacsong_pages_cache.json",
  "lyricsvn_cache.json",
  "lrclib_cache.json",
  "lyrics_online_cache.json",
  "lyrics_pool_cache.json",
  "lyrics_cache"
]);
var ORPHAN_ROOT_FILE_PREFIXES = [
  "audio_source_",
  "thumb_",
  "karaoke_",
  "whisper_",
  "spotter_",
  "dtw_",
  "ctc_",
  "lrc_hint_",
  "gemini_"
];
var ORPHAN_ROOT_DIR_PREFIXES = ["fonts_", "proxy_cache"];
function isProtectedSystemCacheEntry(name) {
  const lower = name.toLowerCase();
  if (PROTECTED_SYSTEM_CACHE_NAMES.has(lower)) return true;
  if (lower.endsWith("_cache.json") || lower.endsWith("_index.json")) return true;
  return false;
}
function isTargetOrphanRootEntry(name, isDir) {
  if (isProtectedSystemCacheEntry(name)) return false;
  const lower = name.toLowerCase();
  if (isDir) {
    return ORPHAN_ROOT_DIR_PREFIXES.some((p) => lower.startsWith(p));
  }
  return ORPHAN_ROOT_FILE_PREFIXES.some((p) => lower.startsWith(p));
}
function safeDecodeUriComponent(val) {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}
function extractTempReferencesFromString(raw, normalizedTempDir, outSessions, outRootFiles) {
  if (!raw || typeof raw !== "string") return;
  const variants = [raw.replace(/\\/g, "/")];
  let cur = variants[0];
  for (let i = 0; i < 3; i++) {
    const decoded = safeDecodeUriComponent(cur).replace(/\\/g, "/");
    if (decoded === cur) break;
    variants.push(decoded);
    cur = decoded;
  }
  for (const s of variants) {
    if (normalizedTempDir) {
      const lowerS = s.toLowerCase();
      const lowerTemp = normalizedTempDir.toLowerCase();
      const idx = lowerS.indexOf(lowerTemp);
      if (idx >= 0) {
        const after = s.slice(idx + normalizedTempDir.length).replace(/^\/+/, "");
        const seg = after.split(/[/?#&]/)[0].trim();
        if (seg) {
          if (seg.startsWith("session_")) outSessions.add(seg);
          else if (seg.startsWith("audio_source_") || seg.startsWith("thumb_")) outRootFiles.add(seg);
        }
      }
    }
    const tempSessRe = /(?:^|\/)temp\/(session_[^/?#&"']+?)(?=\/|$|\?|#|&|"|')/gi;
    let m;
    while ((m = tempSessRe.exec(s)) !== null) {
      const candidate = (m[1] || "").trim();
      if (candidate) outSessions.add(candidate);
    }
    const standaloneSessRe = /(?:^|\/)(session_[a-z0-9_ -]+?)(?=\/|$|\?|#|&)/gi;
    while ((m = standaloneSessRe.exec(s)) !== null) {
      const candidate = (m[1] || "").trim();
      if (candidate) outSessions.add(candidate);
    }
    const tempRootRe = /(?:^|\/)temp\/((?:audio_source_|thumb_)[^/?#&\s"']+)/gi;
    while ((m = tempRootRe.exec(s)) !== null) {
      if (m[1]) outRootFiles.add(m[1]);
    }
    const tailRootRe = /(?:^|\/)((?:audio_source_|thumb_)[a-zA-Z0-9_.-]+)$/;
    const tm = tailRootRe.exec(s);
    if (tm?.[1]) outRootFiles.add(tm[1]);
  }
}
function collectRefsFromProjectObject(obj, reason, normalizedTempDir, protectedSessions, protectedRootFiles, depth = 0) {
  if (depth > 16 || obj === null || obj === void 0) return;
  if (typeof obj === "string") {
    const sess = /* @__PURE__ */ new Set();
    const roots = /* @__PURE__ */ new Set();
    extractTempReferencesFromString(obj, normalizedTempDir, sess, roots);
    for (const s of sess) {
      if (!protectedSessions.has(s)) protectedSessions.set(s, reason);
    }
    for (const r of roots) {
      if (!protectedRootFiles.has(r)) protectedRootFiles.set(r, reason);
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      collectRefsFromProjectObject(item, reason, normalizedTempDir, protectedSessions, protectedRootFiles, depth + 1);
    }
    return;
  }
  if (typeof obj === "object") {
    for (const val of Object.values(obj)) {
      collectRefsFromProjectObject(val, reason, normalizedTempDir, protectedSessions, protectedRootFiles, depth + 1);
    }
  }
}
function collectKsprojFiles(dir, depth = 0, out = []) {
  if (depth > 12) return out;
  const entries = fs10.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path11.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
        collectKsprojFiles(fullPath, depth + 1, out);
      }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".ksproj")) {
      out.push(fullPath);
    }
  }
  return out;
}
function collectProtectedReferences(options) {
  const protectedSessions = /* @__PURE__ */ new Map();
  const protectedRootFiles = /* @__PURE__ */ new Map();
  const normalizedTempDir = path11.resolve(options.tempDir).replace(/\\/g, "/").replace(/\/+$/, "");
  if (options.activeSessionIds) {
    for (const raw of options.activeSessionIds) {
      const s = String(raw || "").trim();
      if (s) protectedSessions.set(s, "active_job");
    }
  }
  if (options.activeRootFiles) {
    for (const raw of options.activeRootFiles) {
      const r = String(raw || "").trim();
      if (r) protectedRootFiles.set(r, "active_job");
    }
  }
  const projectsDir = options.projectsDir;
  if (!projectsDir || !fs10.existsSync(projectsDir)) {
    return { protectedSessions, protectedRootFiles };
  }
  const autosavePath = path11.join(projectsDir, "workspace_autosave.json");
  if (fs10.existsSync(autosavePath)) {
    try {
      const raw = fs10.readFileSync(autosavePath, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.projects)) {
        return {
          protectedSessions,
          protectedRootFiles,
          abortedReason: "workspace_autosave.json kh\xF4ng \u0111\xFAng c\u1EA5u tr\xFAc h\u1EE3p l\u1EC7 (thi\u1EBFu m\u1EA3ng projects)."
        };
      }
      for (const proj of parsed.projects) {
        collectRefsFromProjectObject(
          proj,
          "workspace_autosave",
          normalizedTempDir,
          protectedSessions,
          protectedRootFiles
        );
      }
    } catch (err) {
      return {
        protectedSessions,
        protectedRootFiles,
        abortedReason: `Kh\xF4ng th\u1EC3 \u0111\u1ECDc/ph\xE2n t\xEDch workspace_autosave.json: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }
  let ksprojFiles;
  try {
    ksprojFiles = collectKsprojFiles(projectsDir);
  } catch (err) {
    return {
      protectedSessions,
      protectedRootFiles,
      abortedReason: `Kh\xF4ng th\u1EC3 qu\xE9t th\u01B0 m\u1EE5c d\u1EF1 \xE1n: ${err instanceof Error ? err.message : String(err)}`
    };
  }
  for (const ksFile of ksprojFiles) {
    try {
      const raw = fs10.readFileSync(ksFile, "utf8");
      const parsed = JSON.parse(raw);
      const projectObj = parsed && typeof parsed === "object" && parsed.project && typeof parsed.project === "object" ? parsed.project : parsed && typeof parsed === "object" && typeof parsed.id === "string" ? parsed : null;
      if (!projectObj) {
        return {
          protectedSessions,
          protectedRootFiles,
          abortedReason: `T\u1EC7p d\u1EF1 \xE1n ${path11.basename(ksFile)} kh\xF4ng \u0111\xFAng \u0111\u1ECBnh d\u1EA1ng h\u1EE3p l\u1EC7.`
        };
      }
      collectRefsFromProjectObject(
        projectObj,
        "ksproj",
        normalizedTempDir,
        protectedSessions,
        protectedRootFiles
      );
    } catch (err) {
      return {
        protectedSessions,
        protectedRootFiles,
        abortedReason: `Kh\xF4ng th\u1EC3 \u0111\u1ECDc/ph\xE2n t\xEDch ${path11.basename(ksFile)}: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }
  return { protectedSessions, protectedRootFiles };
}
function measureEntrySafe(targetPath) {
  let bytes = 0;
  let fileCount = 0;
  try {
    const stat = fs10.lstatSync(targetPath);
    if (stat.isSymbolicLink()) return { bytes: 0, fileCount: 0 };
    if (stat.isFile()) return { bytes: stat.size, fileCount: 1 };
    if (!stat.isDirectory()) return { bytes: 0, fileCount: 0 };
    const entries = fs10.readdirSync(targetPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path11.join(targetPath, entry.name);
      if (entry.isFile()) {
        try {
          bytes += fs10.lstatSync(fullPath).size;
          fileCount += 1;
        } catch {
        }
      } else if (entry.isDirectory()) {
        const sub = measureEntrySafe(fullPath);
        bytes += sub.bytes;
        fileCount += sub.fileCount;
      }
    }
  } catch {
  }
  return { bytes, fileCount };
}
function getLatestMtimeMsSafe(targetPath, fallbackNowMs) {
  let latest = 0;
  try {
    const rootStat = fs10.lstatSync(targetPath);
    if (rootStat.isSymbolicLink()) return fallbackNowMs;
    latest = rootStat.mtimeMs;
    if (!rootStat.isDirectory()) return latest;
  } catch {
    return fallbackNowMs;
  }
  const walk = (dir, depth) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs10.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path11.join(dir, entry.name);
      try {
        const st = fs10.lstatSync(fullPath);
        if (st.isSymbolicLink()) continue;
        if (st.mtimeMs > latest) latest = st.mtimeMs;
        if (st.isDirectory()) {
          walk(fullPath, depth + 1);
        }
      } catch {
      }
    }
  };
  walk(targetPath, 0);
  return latest || fallbackNowMs;
}
function computeAgeDays(mtimeMs, nowMs) {
  const raw = Math.max(0, (nowMs - mtimeMs) / MS_PER_DAY);
  return Number(raw.toFixed(4));
}
function deleteDirContentsSafely(dirPath) {
  let deletedFiles = 0;
  let freedBytes = 0;
  let skippedLockedCount = 0;
  let entries;
  try {
    entries = fs10.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    const code = err?.code;
    if (code === "ENOENT") {
      return { deletedFiles: 0, freedBytes: 0, skippedLockedCount: 0, removedDir: true };
    }
    return { deletedFiles: 0, freedBytes: 0, skippedLockedCount: 1, removedDir: false };
  }
  for (const entry of entries) {
    const fullPath = path11.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        fs10.unlinkSync(fullPath);
      } catch {
        try {
          fs10.rmdirSync(fullPath);
        } catch {
        }
      }
      continue;
    }
    if (entry.isDirectory()) {
      const sub = deleteDirContentsSafely(fullPath);
      deletedFiles += sub.deletedFiles;
      freedBytes += sub.freedBytes;
      skippedLockedCount += sub.skippedLockedCount;
    } else if (entry.isFile()) {
      let fileSize = 0;
      try {
        fileSize = fs10.lstatSync(fullPath).size;
      } catch {
        fileSize = 0;
      }
      try {
        fs10.unlinkSync(fullPath);
        deletedFiles += 1;
        freedBytes += fileSize;
      } catch (err) {
        const code = err?.code;
        if (code !== "ENOENT") {
          skippedLockedCount += 1;
        }
      }
    }
  }
  let removedDir = false;
  try {
    fs10.rmdirSync(dirPath);
    removedDir = true;
  } catch (err) {
    const code = err?.code;
    if (code === "ENOENT") {
      removedDir = true;
    } else {
      skippedLockedCount += 1;
    }
  }
  return { deletedFiles, freedBytes, skippedLockedCount, removedDir };
}
function getTempStats(options) {
  const { tempDir, projectsDir, maxAgeDays = DEFAULT_MAX_AGE_DAYS } = options;
  const nowMs = options.nowMs ?? Date.now();
  const warnings = [];
  const protection = collectProtectedReferences({
    tempDir,
    projectsDir,
    activeSessionIds: options.activeSessionIds,
    activeRootFiles: options.activeRootFiles
  });
  if (protection.abortedReason) {
    warnings.push(protection.abortedReason);
  }
  let totalBytes = 0;
  let totalFiles = 0;
  let protectedSessions = 0;
  let orphanSessions = 0;
  let orphanOver7DaysCount = 0;
  let reclaimableBytes = 0;
  let cleanableBytes = 0;
  const sessions = [];
  if (!tempDir || !fs10.existsSync(tempDir)) {
    return {
      ok: true,
      tempDir,
      totalBytes: 0,
      totalFiles: 0,
      totalSessions: 0,
      protectedSessions: 0,
      orphanSessions: 0,
      orphanOver7DaysCount: 0,
      reclaimableBytes: 0,
      cleanableBytes: 0,
      sessions: [],
      ...warnings.length > 0 ? { warnings } : {}
    };
  }
  let rootEntries = [];
  try {
    rootEntries = fs10.readdirSync(tempDir, { withFileTypes: true });
  } catch (err) {
    warnings.push(`Kh\xF4ng th\u1EC3 \u0111\u1ECDc th\u01B0 m\u1EE5c temp: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const entry of rootEntries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path11.join(tempDir, entry.name);
    const { bytes, fileCount } = measureEntrySafe(fullPath);
    totalBytes += bytes;
    totalFiles += fileCount;
    if (entry.isDirectory() && entry.name.startsWith("session_")) {
      const mtimeMs = getLatestMtimeMsSafe(fullPath, nowMs);
      const ageDays = computeAgeDays(mtimeMs, nowMs);
      const reason = protection.protectedSessions.get(entry.name);
      const isProtected = Boolean(reason);
      if (isProtected) {
        protectedSessions += 1;
      } else {
        orphanSessions += 1;
        reclaimableBytes += bytes;
        if (ageDays > maxAgeDays) {
          orphanOver7DaysCount += 1;
          cleanableBytes += bytes;
        }
      }
      sessions.push({
        name: entry.name,
        bytes,
        fileCount,
        ageDays: Number(ageDays.toFixed(2)),
        protected: isProtected,
        ...reason ? { reason } : {}
      });
    } else if (isTargetOrphanRootEntry(entry.name, entry.isDirectory())) {
      const isProtected = protection.protectedRootFiles.has(entry.name);
      if (!isProtected) {
        let mtimeMs = nowMs;
        try {
          mtimeMs = fs10.lstatSync(fullPath).mtimeMs;
        } catch {
        }
        const ageDays = computeAgeDays(mtimeMs, nowMs);
        reclaimableBytes += bytes;
        if (ageDays > maxAgeDays) {
          cleanableBytes += bytes;
        }
      }
    }
  }
  sessions.sort((a, b) => b.ageDays - a.ageDays);
  // Also include orphan files inside uploads/ and proxy_cache/
  const extraDirs = [
    options.uploadsDir,
    options.proxyCacheDir || (tempDir ? path11.join(tempDir, "proxy_cache") : "")
  ].filter((d, idx, arr) => d && arr.indexOf(d) === idx && fs10.existsSync(d));
  for (const dir of extraDirs) {
    if (path11.resolve(dir) === path11.resolve(tempDir || "")) continue;
    // Skip proxy_cache if already counted inside tempDir rootEntries loop
    if (tempDir && path11.dirname(path11.resolve(dir)) === path11.resolve(tempDir)) continue;
    try {
      for (const entry of fs10.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const fp = path11.join(dir, entry.name);
        const { bytes, fileCount } = measureEntrySafe(fp);
        totalBytes += bytes;
        totalFiles += fileCount;
        let mtimeMs = nowMs;
        try {
          mtimeMs = fs10.lstatSync(fp).mtimeMs;
        } catch {
        }
        const ageDays = computeAgeDays(mtimeMs, nowMs);
        reclaimableBytes += bytes;
        if (ageDays > maxAgeDays) cleanableBytes += bytes;
      }
    } catch {
    }
  }
  return {
    ok: true,
    tempDir,
    totalBytes,
    totalFiles,
    totalSessions: sessions.length,
    protectedSessions,
    orphanSessions,
    orphanOver7DaysCount,
    reclaimableBytes,
    cleanableBytes,
    sessions,
    ...warnings.length > 0 ? { warnings } : {}
  };
}
function cleanTemp(options) {
  const {
    tempDir,
    projectsDir,
    includeRecentOrphans = false,
    maxAgeDays = DEFAULT_MAX_AGE_DAYS
  } = options;
  const nowMs = options.nowMs ?? Date.now();
  const protection = collectProtectedReferences({
    tempDir,
    projectsDir,
    activeSessionIds: options.activeSessionIds,
    activeRootFiles: options.activeRootFiles
  });
  if (protection.abortedReason) {
    return {
      ok: false,
      deletedSessions: [],
      deletedFiles: 0,
      freedBytes: 0,
      protectedCount: protection.protectedSessions.size,
      abortedReason: protection.abortedReason
    };
  }
  if (!tempDir || !fs10.existsSync(tempDir)) {
    return {
      ok: true,
      deletedSessions: [],
      deletedFiles: 0,
      freedBytes: 0,
      protectedCount: 0
    };
  }
  let rootEntries;
  try {
    rootEntries = fs10.readdirSync(tempDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      deletedSessions: [],
      deletedFiles: 0,
      freedBytes: 0,
      protectedCount: 0,
      abortedReason: `Kh\xF4ng th\u1EC3 \u0111\u1ECDc th\u01B0 m\u1EE5c temp: ${err instanceof Error ? err.message : String(err)}`
    };
  }
  const deletedSessions = [];
  let deletedFiles = 0;
  let freedBytes = 0;
  let protectedCount = 0;
  let skippedLockedCount = 0;
  for (const entry of rootEntries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path11.join(tempDir, entry.name);
    if (entry.isDirectory() && entry.name.startsWith("session_")) {
      if (protection.protectedSessions.has(entry.name)) {
        protectedCount += 1;
        continue;
      }
      if (!fs10.existsSync(fullPath)) continue;
      const mtimeMs = getLatestMtimeMsSafe(fullPath, nowMs);
      const ageDays = computeAgeDays(mtimeMs, nowMs);
      if (!includeRecentOrphans && !(ageDays > maxAgeDays)) {
        continue;
      }
      const res = deleteDirContentsSafely(fullPath);
      deletedFiles += res.deletedFiles;
      freedBytes += res.freedBytes;
      skippedLockedCount += res.skippedLockedCount;
      if (res.removedDir || !fs10.existsSync(fullPath)) {
        deletedSessions.push(entry.name);
      }
      continue;
    }
    if (isTargetOrphanRootEntry(entry.name, entry.isDirectory())) {
      if (protection.protectedRootFiles.has(entry.name)) {
        continue;
      }
      let mtimeMs = nowMs;
      let fileSize = 0;
      try {
        const st = fs10.lstatSync(fullPath);
        mtimeMs = st.mtimeMs;
        fileSize = st.size;
      } catch {
        continue;
      }
      const ageDays = computeAgeDays(mtimeMs, nowMs);
      if (!includeRecentOrphans && !(ageDays > maxAgeDays)) {
        continue;
      }
      if (entry.isDirectory()) {
        const res = deleteDirContentsSafely(fullPath);
        deletedFiles += res.deletedFiles;
        freedBytes += res.freedBytes;
        skippedLockedCount += res.skippedLockedCount;
      } else if (entry.isFile()) {
        try {
          fs10.unlinkSync(fullPath);
          deletedFiles += 1;
          freedBytes += fileSize;
        } catch (err) {
          const code = err?.code;
          if (code !== "ENOENT") {
            skippedLockedCount += 1;
          }
        }
      }
    }
  }
  // Also clean stale orphan files inside uploadsDir (when provided)
  const extraCleanDirs = [options.uploadsDir].filter((d) => d && fs10.existsSync(d) && path11.resolve(d) !== path11.resolve(tempDir || ""));
  for (const dir of extraCleanDirs) {
    try {
      for (const entry of fs10.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const fp = path11.join(dir, entry.name);
        let mtimeMs = nowMs;
        let fileSize = 0;
        try {
          const st = fs10.lstatSync(fp);
          mtimeMs = st.mtimeMs;
          fileSize = st.size;
        } catch {
          continue;
        }
        const ageDays = computeAgeDays(mtimeMs, nowMs);
        if (!includeRecentOrphans && !(ageDays > maxAgeDays)) continue;
        if (entry.isDirectory()) {
          const res = deleteDirContentsSafely(fp);
          deletedFiles += res.deletedFiles;
          freedBytes += res.freedBytes;
          skippedLockedCount += res.skippedLockedCount;
        } else if (entry.isFile()) {
          try {
            fs10.unlinkSync(fp);
            deletedFiles += 1;
            freedBytes += fileSize;
          } catch (err) {
            if (err?.code !== "ENOENT") skippedLockedCount += 1;
          }
        }
      }
    } catch {
    }
  }
  return {
    ok: true,
    deletedSessions,
    deletedFiles,
    freedBytes,
    protectedCount,
    ...skippedLockedCount > 0 ? { skippedLockedCount } : {}
  };
}

export {
  cleanTemp,
  collectProtectedReferences,
  deleteDirContentsSafely,
  extractTempReferencesFromString,
  getTempStats,
  measureEntrySafe
};
