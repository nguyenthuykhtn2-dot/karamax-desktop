import { extractSongMetadata, normalizeVi } from "./alignerCommon.mjs";
import crypto from "crypto";
import fs3 from "fs";
import path3 from "path";

var DEFAULT_LYRICS_CACHE_TTL_MS = 24 * 60 * 60 * 1e3;
var MAX_LYRICS_CACHE_ENTRIES = 2e3;
var BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
function hashLyricsCacheKey(namespace, normalizedInput) {
  return crypto.createHash("sha256").update(`${namespace}:${normalizedInput}`).digest("hex").slice(0, 32);
}
function writeJsonAtomic(filePath, payload) {
  const dir = path3.dirname(filePath);
  fs3.mkdirSync(dir, { recursive: true });
  const tmpPath = path3.join(
    dir,
    `.${path3.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`
  );
  const json = typeof payload === "string" ? payload : JSON.stringify(payload);
  try {
    fs3.writeFileSync(tmpPath, json, "utf8");
    try {
      fs3.renameSync(tmpPath, filePath);
    } catch {
      fs3.writeFileSync(filePath, json, "utf8");
    }
  } finally {
    try {
      if (fs3.existsSync(tmpPath)) fs3.unlinkSync(tmpPath);
    } catch {
    }
  }
}
var sharedDiskJsonCaches = /* @__PURE__ */ new Map();
function getDiskStatMeta(filePath) {
  try {
    if (!fs3.existsSync(filePath)) return { mtimeMs: -1, size: -1 };
    const st = fs3.statSync(filePath);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return { mtimeMs: -1, size: -1 };
  }
}
function loadSharedDiskCache(cacheFile, nowMs, parseLegacyEntry) {
  const resolved = path3.resolve(cacheFile);
  const diskMeta = getDiskStatMeta(resolved);
  const mem = sharedDiskJsonCaches.get(resolved);
  if (mem && mem.loadedMtimeMs === diskMeta.mtimeMs && mem.loadedSize === diskMeta.size) {
    const filtered = /* @__PURE__ */ new Map();
    for (const [k, rec] of mem.entries.entries()) {
      if (typeof rec.expiresAt !== "number" || nowMs < rec.expiresAt) {
        filtered.set(k, rec);
      }
    }
    return filtered;
  }
  const entries = /* @__PURE__ */ new Map();
  if (diskMeta.mtimeMs >= 0) {
    try {
      const parsed = JSON.parse(fs3.readFileSync(resolved, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.version === 2 && parsed.entries && typeof parsed.entries === "object" && !Array.isArray(parsed.entries)) {
          for (const [k, rawRec] of Object.entries(parsed.entries)) {
            if (!rawRec || typeof rawRec !== "object") continue;
            const rec = rawRec;
            if (typeof rec.expiresAt !== "number" || nowMs < rec.expiresAt) {
              entries.set(k, rec);
            }
          }
        } else if (parseLegacyEntry) {
          for (const [k, rawVal] of Object.entries(parsed)) {
            const converted = parseLegacyEntry(k, rawVal, nowMs);
            if (converted) {
              entries.set(converted[0], converted[1]);
            }
          }
        }
      }
    } catch {
    }
  }
  sharedDiskJsonCaches.set(resolved, {
    loadedMtimeMs: diskMeta.mtimeMs,
    loadedSize: diskMeta.size,
    entries
  });
  return new Map(entries);
}
function saveSharedDiskCache(cacheFile, entries, nowMs) {
  for (const [k, rec] of entries.entries()) {
    if (typeof rec.expiresAt === "number" && nowMs >= rec.expiresAt) {
      entries.delete(k);
    }
  }
  if (entries.size > MAX_LYRICS_CACHE_ENTRIES) {
    const sorted = [...entries.entries()].sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
    const toRemove = sorted.length - MAX_LYRICS_CACHE_ENTRIES;
    for (let i = 0; i < toRemove; i++) {
      entries.delete(sorted[i][0]);
    }
  }
  const resolved = path3.resolve(cacheFile);
  try {
    writeJsonAtomic(resolved, {
      version: 2,
      entries: Object.fromEntries(entries.entries())
    });
    const diskMeta = getDiskStatMeta(resolved);
    sharedDiskJsonCaches.set(resolved, {
      loadedMtimeMs: diskMeta.mtimeMs,
      loadedSize: diskMeta.size,
      entries
    });
  } catch {
  }
}
function isTransientHttpStatus(status, networkError) {
  if (networkError) return true;
  if (!status || status === 429 || status >= 500) return true;
  return false;
}
async function fetchJsonWithStatus(url, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "KaraStudio-AI/1.0" }
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null, networkError: false };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data, networkError: false };
  } catch {
    return { ok: false, status: 0, data: null, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}
async function fetchTextWithTimeout(url, timeoutMs = 4500, extraHeaders = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8",
        ...extraHeaders
      }
    });
    const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    const cookies = setCookies.map((c) => c.split(";")[0]).join("; ");
    if (!res.ok) return { ok: false, text: "", cookies, status: res.status, networkError: false };
    return { ok: true, text: await res.text(), cookies, status: res.status, networkError: false };
  } catch {
    return { ok: false, text: "", cookies: "", status: 0, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}
function decodeHtmlEntities(str) {
  if (!str) return "";
  return str.replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
    const cp = parseInt(hex, 16);
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
  }).replace(/&#(\d+);/g, (_, dec) => {
    const cp = parseInt(dec, 10);
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
  }).replace(/&amp;/g, "&");
}
var LrclibCache = class {
  cacheFile;
  ttlMs;
  negativeTtlMs;
  now;
  constructor(tempDir, options = {}) {
    this.cacheFile = path3.join(tempDir, "lrclib_cache.json");
    this.ttlMs = options.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
    this.negativeTtlMs = options.negativeTtlMs ?? options.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }
  normalizeHintKey(songHint) {
    const { title, artist, nfc } = extractSongMetadata(songHint);
    return normalizeVi(`${title} ${artist}`).trim() || normalizeVi(nfc).trim();
  }
  getEntries() {
    const nowMs = this.now();
    return loadSharedDiskCache(this.cacheFile, nowMs, (legacyKey, rawVal, ts) => {
      if (!rawVal || typeof rawVal !== "object") return null;
      const cand = rawVal;
      if (typeof cand.plainLyrics !== "string" && typeof cand.syncedLyrics !== "string") return null;
      const hashKey = hashLyricsCacheKey("single", legacyKey);
      return [
        hashKey,
        {
          kind: "single",
          query: legacyKey,
          cachedAt: ts,
          expiresAt: ts + this.ttlMs,
          negative: false,
          candidate: cand
        }
      ];
    });
  }
  get(songHint) {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return null;
    const nowMs = this.now();
    const entries = this.getEntries();
    const rec = entries.get(hashLyricsCacheKey("single", normKey));
    if (!rec || rec.kind !== "single" || rec.negative || nowMs >= rec.expiresAt) {
      return null;
    }
    return rec.candidate || null;
  }
  set(songHint, cand) {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return;
    const nowMs = this.now();
    const entries = this.getEntries();
    entries.set(hashLyricsCacheKey("single", normKey), {
      kind: "single",
      query: normKey,
      cachedAt: nowMs,
      expiresAt: nowMs + this.ttlMs,
      negative: false,
      candidate: cand
    });
    saveSharedDiskCache(this.cacheFile, entries, nowMs);
  }
  getPool(songHint, scope = "full") {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return null;
    const nowMs = this.now();
    const entries = this.getEntries();
    const rec = entries.get(hashLyricsCacheKey("pool", `${scope}:${normKey}`));
    if (!rec || rec.kind !== "pool" || nowMs >= rec.expiresAt) {
      return null;
    }
    return {
      hit: true,
      candidates: Array.isArray(rec.candidates) ? [...rec.candidates] : [],
      negative: Boolean(rec.negative)
    };
  }
  setPool(songHint, candidates, options = {}) {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return;
    const scope = options.scope || "full";
    const isNegative = Boolean(options.isNegative);
    const nowMs = this.now();
    const entries = this.getEntries();
    entries.set(hashLyricsCacheKey("pool", `${scope}:${normKey}`), {
      kind: "pool",
      query: `${scope}:${normKey}`,
      cachedAt: nowMs,
      expiresAt: nowMs + (isNegative ? this.negativeTtlMs : this.ttlMs),
      negative: isNegative,
      candidates: isNegative ? [] : [...candidates]
    });
    saveSharedDiskCache(this.cacheFile, entries, nowMs);
  }
  getSearchJson(url) {
    const cleanUrl = (url || "").trim();
    if (!cleanUrl) return null;
    const nowMs = this.now();
    const entries = this.getEntries();
    const rec = entries.get(hashLyricsCacheKey("search_json", cleanUrl));
    if (!rec || rec.kind !== "search_json" || nowMs >= rec.expiresAt) {
      return null;
    }
    return {
      hit: true,
      data: rec.data,
      negative: Boolean(rec.negative)
    };
  }
  setSearchJson(url, data, isNegative = false) {
    const cleanUrl = (url || "").trim();
    if (!cleanUrl) return;
    const nowMs = this.now();
    const entries = this.getEntries();
    entries.set(hashLyricsCacheKey("search_json", cleanUrl), {
      kind: "search_json",
      query: cleanUrl,
      cachedAt: nowMs,
      expiresAt: nowMs + (isNegative ? this.negativeTtlMs : this.ttlMs),
      negative: isNegative,
      data: isNegative ? [] : data
    });
    saveSharedDiskCache(this.cacheFile, entries, nowMs);
  }
};
async function fetchLrclibSearchJsonCached(trackName, tempDir, timeoutMs = 3500) {
  const q = (trackName || "").trim();
  if (!q) return null;
  const lrcUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`;
  const cache = tempDir ? new LrclibCache(tempDir) : null;
  const cachedJson = cache?.getSearchJson(lrcUrl);
  if (cachedJson) return cachedJson.data;
  const res = await fetchJsonWithStatus(lrcUrl, timeoutMs);
  if (res.ok) {
    cache?.setSearchJson(lrcUrl, res.data, Array.isArray(res.data) && res.data.length === 0);
    return res.data;
  }
  if (!isTransientHttpStatus(res.status, res.networkError)) {
    cache?.setSearchJson(lrcUrl, [], true);
  }
  return null;
}

export {
  BROWSER_UA,
  DEFAULT_LYRICS_CACHE_TTL_MS,
  LrclibCache,
  decodeHtmlEntities,
  fetchJsonWithStatus,
  fetchLrclibSearchJsonCached,
  fetchTextWithTimeout,
  hashLyricsCacheKey,
  isTransientHttpStatus,
  loadSharedDiskCache,
  saveSharedDiskCache,
  writeJsonAtomic
};
