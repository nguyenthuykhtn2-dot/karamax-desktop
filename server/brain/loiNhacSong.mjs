import { stripChordNotationFromLine } from "../../shared/chordCleaner.mjs";
import { tokenizeLyricWords } from "../local/subtitles.mjs";
import { extractSongMetadata, isMetadataCreditLine, isStrongTitleMatch, isVietnameseText, normalizeVi, pickBestCandidate } from "./alignerCommon.mjs";
import { cleanLyricsVnText, fetchLyricsCandidatePool } from "./lyricsAligner.mjs";
import { DEFAULT_LYRICS_CACHE_TTL_MS, decodeHtmlEntities, fetchTextWithTimeout, hashLyricsCacheKey, loadSharedDiskCache, saveSharedDiskCache, writeJsonAtomic } from "./lyricsCache.mjs";
import fs4 from "fs";
import path5 from "path";

var LNS_INDEX_URL = "https://www.loinhacsong.pro/wp-content/uploads/lnspro-lyrics/lnsplr.json";
var LNS_SONG_BASE = "https://www.loinhacsong.pro/loi-bai-hat/";
var INDEX_TTL_MS = DEFAULT_LYRICS_CACHE_TTL_MS;
var memoryIndexMap = /* @__PURE__ */ new Map();
var inflightIndexLoadMap = /* @__PURE__ */ new Map();
function prepareIndexItems(raw) {
  if (!Array.isArray(raw)) return [];
  const items = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry;
    const slug = typeof obj.slug === "string" ? obj.slug.trim() : "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!slug || !title) continue;
    const titleWithout = typeof obj.title_without === "string" ? obj.title_without.trim() : "";
    const excerpt = typeof obj.excerpt === "string" ? obj.excerpt.trim() : "";
    items.push({
      title,
      title_without: titleWithout,
      title_short: typeof obj.title_short === "string" ? obj.title_short.trim() : "",
      excerpt,
      slug,
      composer: typeof obj.composer === "string" ? obj.composer.trim() : "",
      singers: typeof obj.singers === "string" ? obj.singers.trim() : "",
      _normTitle: normalizeVi(titleWithout || title),
      _normExcerpt: excerpt ? normalizeVi(excerpt) : ""
    });
  }
  return items;
}
async function loadLoiNhacSongIndex(tempDir) {
  const now = Date.now();
  const storeKey = tempDir ? path5.resolve(tempDir) : "__default__";
  const cachePath = tempDir ? path5.join(tempDir, "loinhacsong_index.json") : "";
  let diskMtimeMs = -1;
  if (cachePath && fs4.existsSync(cachePath)) {
    try {
      diskMtimeMs = fs4.statSync(cachePath).mtimeMs;
    } catch {
      diskMtimeMs = -1;
    }
  }
  const mem = memoryIndexMap.get(storeKey);
  if (mem && now - mem.loadedAt < INDEX_TTL_MS && (diskMtimeMs < 0 || mem.diskMtimeMs === diskMtimeMs)) {
    return mem.items;
  }
  if (cachePath && fs4.existsSync(cachePath)) {
    try {
      const stat = fs4.statSync(cachePath);
      if (now - stat.mtimeMs < INDEX_TTL_MS && stat.size > 2) {
        const parsed = JSON.parse(fs4.readFileSync(cachePath, "utf8"));
        const items = prepareIndexItems(parsed);
        if (items.length > 0) {
          memoryIndexMap.set(storeKey, { items, loadedAt: now, diskMtimeMs: stat.mtimeMs });
          return items;
        }
      }
    } catch {
    }
  }
  const existingInflight = inflightIndexLoadMap.get(storeKey);
  if (existingInflight) return existingInflight;
  const inflight = (async () => {
    try {
      const res = await fetchTextWithTimeout(LNS_INDEX_URL, 7e3);
      if (!res.ok || !res.text) return mem?.items || [];
      const parsed = JSON.parse(res.text);
      const items = prepareIndexItems(parsed);
      if (items.length > 0) {
        let savedMtime = -1;
        if (cachePath) {
          try {
            writeJsonAtomic(cachePath, res.text);
            savedMtime = fs4.statSync(cachePath).mtimeMs;
          } catch {
          }
        }
        memoryIndexMap.set(storeKey, { items, loadedAt: Date.now(), diskMtimeMs: savedMtime });
      }
      return items;
    } catch {
      return mem?.items || [];
    } finally {
      inflightIndexLoadMap.delete(storeKey);
    }
  })();
  inflightIndexLoadMap.set(storeKey, inflight);
  return inflight;
}
function searchLoiNhacSongIndex(items, query, mode = "both", limit = 4) {
  const normQ = normalizeVi(query);
  if (!normQ || normQ.length < 2 || items.length === 0) return [];
  const qTokens = tokenizeLyricWords(normQ);
  if (qTokens.length === 0) return [];
  const qSet = new Set(qTokens);
  const qBigrams = [];
  for (let i = 0; i < qTokens.length - 1; i++) {
    qBigrams.push(`${qTokens[i]} ${qTokens[i + 1]}`);
  }
  const scored = [];
  const qSequelNum = normQ.match(/\b(\d{1,2})$/)?.[1] || "";
  for (const item of items) {
    let score = 0;
    const tNorm = item._normTitle ?? normalizeVi(item.title_without || item.title);
    const eNorm = item._normExcerpt ?? (item.excerpt ? normalizeVi(item.excerpt) : "");
    const tSequelNum = tNorm.match(/\b(\d{1,2})$/)?.[1] || "";
    if (mode === "title" || mode === "both") {
      if (tNorm === normQ) {
        score += 12;
      } else if (qSequelNum && tSequelNum !== qSequelNum) {
        score += 0;
      } else if (tNorm.startsWith(normQ) || normQ.startsWith(tNorm)) {
        const lenRatio = Math.min(tNorm.length, normQ.length) / Math.max(1, Math.max(tNorm.length, normQ.length));
        if (lenRatio >= 0.45) score += 6.5 * lenRatio;
      } else if (qTokens.length >= 2) {
        const tToks = tNorm.split(" ").filter(Boolean);
        let shared = 0;
        for (const tok of tToks) {
          if (qSet.has(tok)) shared++;
        }
        const ratio = shared / Math.max(1, Math.min(tToks.length, qTokens.length));
        if (shared >= 2 && ratio >= 0.65) {
          score += 5 * ratio - Math.abs(tToks.length - qTokens.length) * 0.25;
        }
      }
    }
    if ((mode === "lyric" || mode === "both") && eNorm && qTokens.length >= 3) {
      if (eNorm.includes(normQ)) {
        score += 10;
      } else if (qBigrams.length >= 2) {
        let biHits = 0;
        for (const bg of qBigrams) {
          if (eNorm.includes(bg)) biHits++;
        }
        if (biHits >= 2) {
          score += 3 + biHits / qBigrams.length * 6;
        }
      }
    }
    if (score >= 3.2) {
      scored.push({ item, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}
function extractTabBlockInner(html, tabId) {
  const marker = `id="${tabId}"`;
  const idx = html.indexOf(marker);
  if (idx < 0) return "";
  const contentStart = html.indexOf('class="content"', idx);
  if (contentStart < 0 || contentStart - idx > 500) return "";
  const openEnd = html.indexOf(">", contentStart);
  if (openEnd < 0) return "";
  const tail = html.slice(openEnd + 1, openEnd + 24e3);
  const nextTabIdx = tail.search(/<div\s+id="tab_|<\/div>\s*<\/div>\s*<\/div>/i);
  const rawInner = nextTabIdx > 0 ? tail.slice(0, nextTabIdx) : tail;
  return rawInner.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, "");
}
function extractLoiNhacSongFromHtml(html, url, metaHint) {
  if (!html) return null;
  let trackName = metaHint?.title || "";
  if (!trackName) {
    const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1M) {
      trackName = decodeHtmlEntities(h1M[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    }
  }
  let artistName = "";
  if (metaHint?.singers) {
    artistName = metaHint.singers.split("|")[0].split(":")[0].trim();
  }
  let rawLyrics = extractTabBlockInner(html, "tab_loibaihat");
  if (rawLyrics.trim().length < 40) {
    const chordTab = extractTabBlockInner(html, "tab_hopam");
    if (chordTab.trim().length > rawLyrics.trim().length) {
      rawLyrics = chordTab;
    }
  }
  if (!rawLyrics.trim()) return null;
  const decoded = decodeHtmlEntities(rawLyrics).replace(/\r\n?/g, "\n");
  const keptRawLines = [];
  for (const rawLine of decoded.split("\n")) {
    const t = rawLine.trim();
    if (/^[-_=*~•·]{5,}$/.test(t)) {
      const soFar = keptRawLines.join("\n");
      if (soFar.length >= 60 && isVietnameseText(soFar)) {
        break;
      }
      continue;
    }
    const cleaned = stripChordNotationFromLine(rawLine);
    if (cleaned && !isMetadataCreditLine(cleaned)) {
      keptRawLines.push(cleaned);
    }
  }
  const plainLyrics = cleanLyricsVnText(keptRawLines.join("\n"));
  if (plainLyrics.length <= 40) return null;
  return {
    trackName: trackName || void 0,
    artistName: artistName || void 0,
    plainLyrics,
    source: "loinhacsong.pro",
    sourceUrl: url
  };
}
async function fetchLoiNhacSongPageCached(item, tempDir, timeoutMs = 4500, cacheOptions) {
  const slugKey = (item.slug || "").trim().toLowerCase();
  if (!slugKey) return null;
  const nowMs = cacheOptions?.now ? cacheOptions.now() : Date.now();
  const ttlMs = cacheOptions?.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
  const cacheFile = tempDir ? path5.join(tempDir, "loinhacsong_pages_cache.json") : "";
  const cacheKey = hashLyricsCacheKey("lns:page", slugKey);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    const hit = entries.get(cacheKey);
    if (hit && nowMs < hit.expiresAt) {
      return hit.negative ? null : hit.candidate || null;
    }
  }
  const url = `${LNS_SONG_BASE}${encodeURIComponent(item.slug)}/`;
  const page = await fetchTextWithTimeout(url, timeoutMs);
  if (!page.ok) {
    const isTransient = page.networkError || page.status === 429 || page.status >= 500 || page.status === 0;
    if (!isTransient && cacheFile) {
      const entries = loadSharedDiskCache(cacheFile, nowMs);
      entries.set(cacheKey, {
        cachedAt: nowMs,
        expiresAt: nowMs + ttlMs,
        negative: true,
        candidate: null
      });
      saveSharedDiskCache(cacheFile, entries, nowMs);
    }
    return null;
  }
  const cand = extractLoiNhacSongFromHtml(page.text, url, item);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    entries.set(cacheKey, {
      cachedAt: nowMs,
      expiresAt: nowMs + ttlMs,
      negative: !cand,
      candidate: cand
    });
    saveSharedDiskCache(cacheFile, entries, nowMs);
  }
  return cand;
}
function isHtmlScrapersBlocked() {
  return process.env.KARASTUDIO_COMMERCIAL_MODE === "1" && process.env.KARASTUDIO_ALLOW_HTML_SCRAPERS !== "1";
}
async function searchLoiNhacSongCandidates(query, tempDir, options = {}) {
  if (isHtmlScrapersBlocked()) return [];
  const q = (query || "").trim();
  if (!q) return [];
  const items = await loadLoiNhacSongIndex(tempDir);
  if (items.length === 0) return [];
  const hits = searchLoiNhacSongIndex(items, q, options.mode ?? "both", options.maxFetch ?? 3);
  if (hits.length === 0) return [];
  const pages = await Promise.all(
    hits.map(
      (item) => fetchLoiNhacSongPageCached(item, tempDir, 4500, {
        ttlMs: options.cacheTtlMs,
        now: options.now
      })
    )
  );
  return pages.filter((c) => Boolean(c));
}
async function fetchLoiNhacSong(songHint, tempDir, whisperLines = [], options = {}) {
  if (isHtmlScrapersBlocked()) return null;
  if (!songHint && whisperLines.length === 0) return null;
  const items = await loadLoiNhacSongIndex(tempDir);
  if (items.length === 0) return null;
  const { title, rawParts } = extractSongMetadata(songHint);
  const candidateItems = [];
  const seenSlugs = /* @__PURE__ */ new Set();
  const addItems = (list) => {
    for (const it of list) {
      if (seenSlugs.has(it.slug)) continue;
      seenSlugs.add(it.slug);
      candidateItems.push(it);
    }
  };
  if (!options.acousticOnly && title) {
    addItems(searchLoiNhacSongIndex(items, title, "title", 3));
    const words = title.split(/\s+/).filter(Boolean);
    if (candidateItems.length === 0 && words.length >= 4) {
      addItems(searchLoiNhacSongIndex(items, words.slice(0, 3).join(" "), "title", 2));
    }
    if (candidateItems.length === 0 && rawParts.length >= 2 && rawParts[1]) {
      addItems(searchLoiNhacSongIndex(items, rawParts[1], "title", 2));
    }
  }
  if (whisperLines.length > 0 && candidateItems.length < 3) {
    const cleanPhrases = whisperLines.map((l) => l.text.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim()).filter((t) => {
      const wc = t.split(/\s+/).length;
      return wc >= 4 && wc <= 9;
    }).slice(0, 3);
    for (const phrase of cleanPhrases) {
      addItems(searchLoiNhacSongIndex(items, phrase, "lyric", 2));
    }
  }
  const toFetch = candidateItems.slice(0, 4);
  if (toFetch.length === 0) return null;
  const pages = await Promise.all(
    toFetch.map((item) => fetchLoiNhacSongPageCached(item, tempDir, 4500))
  );
  const validCandidates = pages.filter((c) => Boolean(c));
  if (validCandidates.length === 0) return null;
  return pickBestCandidate(validCandidates, whisperLines, songHint);
}
async function fetchSingleSongCandidatePool(songHint, tempDir) {
  if (!songHint) return [];
  const { title } = extractSongMetadata(songHint);
  const [basePool, lnsCandidates] = await Promise.all([
    fetchLyricsCandidatePool(songHint, tempDir).catch(() => []),
    title ? searchLoiNhacSongCandidates(title, tempDir, { mode: "title", maxFetch: 3 }).catch(() => []) : Promise.resolve([])
  ]);
  const merged = [];
  const seen = /* @__PURE__ */ new Set();
  const addUnique = (cand) => {
    const txt = (cand.syncedLyrics || cand.plainLyrics || "").trim();
    if (txt.length <= 40) return;
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}:${txt.slice(0, 80)}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    merged.push(cand);
  };
  for (const c of basePool) {
    if (title && isStrongTitleMatch(c.trackName, title)) addUnique(c);
  }
  for (const c of lnsCandidates) {
    if (title && isStrongTitleMatch(c.trackName, title)) addUnique(c);
  }
  for (const c of basePool) addUnique(c);
  for (const c of lnsCandidates) addUnique(c);
  return merged;
}

export {
  fetchLoiNhacSong,
  fetchSingleSongCandidatePool,
  searchLoiNhacSongCandidates
};
