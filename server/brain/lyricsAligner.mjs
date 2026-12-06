import { stripChordNotationFromLine } from "../../shared/chordCleaner.mjs";
import { VOCALIZATION_FILLER_EXACT, exactLowerToken, isWhisperHyphenOrVocalizationGibberish } from "../../shared/textGuards.mjs";
import { capitalizeFirstChar, tokenizeLyricWords } from "../local/subtitles.mjs";
import { WHISPER_HALLUCINATION_RE, alignOfficialSliceToAcoustic, buildAcousticSyllableLine, buildTitlePrefixQueries, extractSongMetadata, findBestRepeatedOfficialBlock, findNearestBoundingLines, flattenOfficialLinesToWords, flattenWhisperToAcousticWords, hasConsecutiveWordStutter, hasDjTailEcho, isIsolatedShortVocalChop, isLrclibCandidateValid, isMetadataCreditLine, isStrongTitleMatch, isTrailingCustomOutroVocalization, normalizeVi, parseLrcLines, pickBestCandidate, splitAcousticRunIntoSubLines, splitPlainOfficialLines, wordSimilarity } from "./alignerCommon.mjs";
import { BROWSER_UA, DEFAULT_LYRICS_CACHE_TTL_MS, LrclibCache, decodeHtmlEntities, fetchJsonWithStatus, fetchLrclibSearchJsonCached, fetchTextWithTimeout, hashLyricsCacheKey, isTransientHttpStatus, loadSharedDiskCache, saveSharedDiskCache } from "./lyricsCache.mjs";
import path4 from "path";

function splitLongPlainLyricLine(line) {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length < 12) return [line];
  const parts = line.split(/(?<=[,;?!])\s+/).map((p) => p.replace(/[,;]$/, "").trim()).filter(Boolean);
  if (parts.length < 2) return [line];
  const merged = [];
  for (const part of parts) {
    if (merged.length > 0 && part.split(/\s+/).length < 3) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}, ${part}`;
    } else if (merged.length > 0 && merged[merged.length - 1].split(/\s+/).length < 3) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}, ${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged.length > 0 ? merged : [line];
}
function sanitizeOnlineLyricLine(rawLine) {
  let s = String(rawLine || "").trim();
  if (!s) return "";
  // Strip parenthetical vocalization/repeat markers from web lyric sites: (ư...), (ơ), (x2), (2 lần), (a...)
  s = s.replace(/\s*[\[(]\s*(?:[ưứừửữựơớờởỡợaáàảãạôốồổỗộoóòỏõọuúùủũụiíìỉĩịeéèẻẽẹêếềểễệh]{1,4}(?:\s*[ưứừửữựơớờởỡợaáàảãạôốồổỗộoóòỏõọuúùủũụiíìỉĩịeéèẻẽẹêếềểễệh]{1,4})*[\s.…~-]*|x\s*\d+|\d+\s*x|\d+\s*lần)\s*[\])][,.;!?]*/gi, " ");
  // Separate glued ellipsis before a real word (e.g. "ư...cho ai" -> "ư... cho ai")
  s = s.replace(/(\.{2,}|…)(?=\p{L})/gu, "$1 ");
  // Collapse leading 4+ repeated single-vowel vocalization chains before actual lyrics (e.g. "Ư ư ư ư ư ư... cho ai" -> "Cho ai")
  const leadVocM = s.match(/^(?:(?:[ưứừửữựơớờởỡợaáàảãạôốồổỗộoóòỏõọh]{1,3}[\s.,…~-]*){4,})(\p{L}.*)$/iu);
  if (leadVocM && leadVocM[1]) {
    const rest = leadVocM[1].trim();
    if (tokenizeLyricWords(rest).length >= 2) {
      s = capitalizeFirstChar(rest);
    }
  }
  s = s.replace(/\s{2,}/g, " ").replace(/^[,;.\-–—…\s]+/, "").trim();
  return s;
}
function cleanLyricsVnText(rawText) {
  const cleanedLines = [];
  const normalized = decodeHtmlEntities(rawText || "").replace(/\r\n?/g, "\n");
  for (const rawLine of normalized.split("\n")) {
    const line = sanitizeOnlineLyricLine(stripChordNotationFromLine(rawLine));
    if (!line) continue;
    if (isMetadataCreditLine(line)) continue;
    if (/^[-_=*~•·.…]{3,}$/.test(line)) continue;
    for (const seg of splitLongPlainLyricLine(line)) {
      const finalSeg = sanitizeOnlineLyricLine(seg.replace(/[.]+$/, "").trim());
      if (finalSeg && !isMetadataCreditLine(finalSeg)) {
        cleanedLines.push(finalSeg);
      }
    }
  }
  return cleanedLines.join("\n");
}
function parseLyricsVnSearchHtml(html) {
  if (!html) return [];
  const urls = [];
  const seen = /* @__PURE__ */ new Set();
  const re = /href="((?:https?:\/\/lyrics\.vn)?\/lyrics\/[a-z0-9-]+\.html)"/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rawUrl = m[1].startsWith("http") ? m[1] : `https://lyrics.vn${m[1]}`;
    if (!seen.has(rawUrl)) {
      seen.add(rawUrl);
      urls.push(rawUrl);
    }
  }
  return urls;
}
function extractLyricsVnSongFromHtml(html, url) {
  if (!html) return null;
  let trackName = "";
  let artistName = "";
  const ldRegex = /<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(ldMatch[1]);
      const graph = Array.isArray(parsed?.["@graph"]) ? parsed["@graph"] : [parsed];
      const comp = graph.find((node) => node?.["@type"] === "MusicComposition");
      if (comp) {
        if (typeof comp.name === "string") trackName = comp.name.trim();
        const personMap = /* @__PURE__ */ new Map();
        for (const node of graph) {
          if ((node?.["@type"] === "Person" || node?.["@type"] === "MusicGroup") && typeof node["@id"] === "string" && typeof node.name === "string") {
            personMap.set(node["@id"], node.name.trim());
          }
        }
        const resolveRef = (ref) => {
          if (!ref) return "";
          const first = Array.isArray(ref) ? ref[0] : ref;
          if (typeof first === "string") return personMap.get(first) || first;
          if (typeof first === "object" && first !== null) {
            const obj = first;
            if (typeof obj.name === "string") return obj.name.trim();
            if (typeof obj["@id"] === "string") return personMap.get(obj["@id"]) || "";
          }
          return "";
        };
        artistName = resolveRef(comp.byArtist) || resolveRef(comp.composer);
        break;
      }
    } catch {
    }
  }
  if (!trackName) {
    const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1M) {
      trackName = decodeHtmlEntities(h1M[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    }
  }
  let rawLyrics = "";
  const artSnapM = html.match(/<article[^>]*wire:snapshot="([^"]+)"/i);
  if (artSnapM) {
    try {
      const snap = JSON.parse(decodeHtmlEntities(artSnapM[1]));
      if (typeof snap?.data?.displayContent === "string" && snap.data.displayContent.trim().length > 20) {
        rawLyrics = snap.data.displayContent;
      }
    } catch {
    }
  }
  if (!rawLyrics) {
    const dtlIdx = html.indexOf('id="lyr-dtl"');
    if (dtlIdx >= 0) {
      const openEnd = html.indexOf(">", dtlIdx);
      const closeSection = html.indexOf("</section>", openEnd);
      if (openEnd > 0 && closeSection > openEnd) {
        const snippet = html.slice(openEnd + 1, closeSection);
        const divEnd = snippet.lastIndexOf("</div>");
        const inner = divEnd > 0 ? snippet.slice(0, divEnd) : snippet;
        rawLyrics = inner.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li)>/gi, "\n").replace(/<[^>]+>/g, "");
      }
    }
  }
  const plainLyrics = cleanLyricsVnText(rawLyrics);
  if (plainLyrics.length <= 40) return null;
  return {
    trackName: trackName || void 0,
    artistName: artistName || void 0,
    plainLyrics,
    source: "lyrics.vn",
    sourceUrl: url
  };
}
function isLyricsVnScraperBlocked() {
  return process.env.KARASTUDIO_COMMERCIAL_MODE === "1" && process.env.KARASTUDIO_ALLOW_HTML_SCRAPERS !== "1";
}
async function searchLyricsVnUrlsInternal(query, timeoutMs = 5500, tempDir, cacheOptions) {
  if (isLyricsVnScraperBlocked()) return { urls: [], transientError: false };
  const q = (query || "").trim();
  if (!q) return { urls: [], transientError: false };
  const nowMs = cacheOptions?.now ? cacheOptions.now() : Date.now();
  const ttlMs = cacheOptions?.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
  const cacheFile = tempDir ? path4.join(tempDir, "lyricsvn_cache.json") : "";
  const normQ = normalizeVi(q) || q.toLowerCase();
  const cacheKey = hashLyricsCacheKey("lvn:search", normQ);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    const hit = entries.get(cacheKey);
    if (hit && hit.kind === "search" && nowMs < hit.expiresAt) {
      return {
        urls: Array.isArray(hit.urls) ? [...hit.urls] : [],
        transientError: false
      };
    }
  }
  const writeSearchCache = (urls, isNegative) => {
    if (!cacheFile) return;
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    entries.set(cacheKey, {
      kind: "search",
      cachedAt: nowMs,
      expiresAt: nowMs + ttlMs,
      negative: isNegative,
      urls: isNegative ? [] : [...urls]
    });
    saveSharedDiskCache(cacheFile, entries, nowMs);
  };
  const searchUrl = `https://lyrics.vn/lyrics/search?q=${encodeURIComponent(q)}`;
  const initial = await fetchTextWithTimeout(searchUrl, timeoutMs);
  if (!initial.ok || !initial.text) {
    const transient = isTransientHttpStatus(initial.status, initial.networkError);
    if (!transient) writeSearchCache([], true);
    return { urls: [], transientError: transient };
  }
  const mainHtml = initial.text.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] || "";
  const ssrLinks = parseLyricsVnSearchHtml(mainHtml);
  if (ssrLinks.length > 0) {
    writeSearchCache(ssrLinks, false);
    return { urls: ssrLinks, transientError: false };
  }
  const csrf = initial.text.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i)?.[1];
  const lwUriRaw = initial.text.match(/data-update-uri="([^"]+)"/i)?.[1] || "https://lyrics.vn/livewire/update";
  const listTag = initial.text.match(/<div\b[^>]*wire:name="lyric-list"[^>]*>/i)?.[0] || "";
  const snapRaw = listTag.match(/wire:snapshot="([^"]+)"/i)?.[1];
  const lazyParamRaw = listTag.match(/__lazyLoad\((?:&#0*39;|')([^'&]+)(?:&#0*39;|')\)/i)?.[1];
  if (!csrf || !snapRaw || !lazyParamRaw) {
    writeSearchCache([], true);
    return { urls: [], transientError: false };
  }
  const updateUri = lwUriRaw.startsWith("http") ? lwUriRaw : `https://lyrics.vn${lwUriRaw}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(updateUri, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8",
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Livewire": "1",
        "X-CSRF-TOKEN": csrf,
        Cookie: initial.cookies,
        Referer: searchUrl,
        Origin: "https://lyrics.vn"
      },
      body: JSON.stringify({
        _token: csrf,
        components: [
          {
            snapshot: decodeHtmlEntities(snapRaw),
            updates: {},
            calls: [{ path: "", method: "__lazyLoad", params: [decodeHtmlEntities(lazyParamRaw)] }]
          }
        ]
      })
    });
    if (!res.ok) {
      const transient = isTransientHttpStatus(res.status, false);
      if (!transient) writeSearchCache([], true);
      return { urls: [], transientError: transient };
    }
    const payload = await res.json();
    const renderedHtml = payload?.components?.[0]?.effects?.html || "";
    const urls = parseLyricsVnSearchHtml(renderedHtml);
    writeSearchCache(urls, urls.length === 0);
    return { urls, transientError: false };
  } catch {
    return { urls: [], transientError: true };
  } finally {
    clearTimeout(timer);
  }
}
async function searchLyricsVnUrls(query, timeoutMs = 5500, tempDir, cacheOptions) {
  const res = await searchLyricsVnUrlsInternal(query, timeoutMs, tempDir, cacheOptions);
  return res.urls;
}
async function fetchLyricsVnSongPageInternal(songUrl, tempDir, timeoutMs = 4500, cacheOptions) {
  const cleanUrl = (songUrl || "").trim();
  if (!cleanUrl) return { candidate: null, transientError: false };
  const nowMs = cacheOptions?.now ? cacheOptions.now() : Date.now();
  const ttlMs = cacheOptions?.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
  const cacheFile = tempDir ? path4.join(tempDir, "lyricsvn_cache.json") : "";
  const cacheKey = hashLyricsCacheKey("lvn:page", cleanUrl);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    const hit = entries.get(cacheKey);
    if (hit && hit.kind === "page" && nowMs < hit.expiresAt) {
      return {
        candidate: hit.negative ? null : hit.candidate || null,
        transientError: false
      };
    }
  }
  const page = await fetchTextWithTimeout(cleanUrl, timeoutMs);
  if (!page.ok) {
    const transient = isTransientHttpStatus(page.status, page.networkError);
    if (!transient && cacheFile) {
      const entries = loadSharedDiskCache(cacheFile, nowMs);
      entries.set(cacheKey, {
        kind: "page",
        cachedAt: nowMs,
        expiresAt: nowMs + ttlMs,
        negative: true,
        candidate: null
      });
      saveSharedDiskCache(cacheFile, entries, nowMs);
    }
    return { candidate: null, transientError: transient };
  }
  const cand = extractLyricsVnSongFromHtml(page.text, cleanUrl);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    entries.set(cacheKey, {
      kind: "page",
      cachedAt: nowMs,
      expiresAt: nowMs + ttlMs,
      negative: !cand,
      candidate: cand
    });
    saveSharedDiskCache(cacheFile, entries, nowMs);
  }
  return { candidate: cand, transientError: false };
}
async function fetchLyricsVnSongPageCached(songUrl, tempDir, timeoutMs = 4500, cacheOptions) {
  const res = await fetchLyricsVnSongPageInternal(songUrl, tempDir, timeoutMs, cacheOptions);
  return res.candidate;
}
function pickDiverseWhisperPhrases(whisperLines, maxCount = 4) {
  const clean = whisperLines.map((l) => l.text.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim()).filter((t) => {
    const wc = t.split(/\s+/).length;
    return wc >= 4 && wc <= 8;
  });
  if (clean.length <= maxCount) return clean;
  const picked = [];
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.min(clean.length - 1, Math.floor(i * clean.length / maxCount));
    if (!picked.includes(clean[idx])) picked.push(clean[idx]);
  }
  return picked;
}
async function fetchLyricsVn(songHint, tempDir, whisperLines = [], options = {}) {
  if (isLyricsVnScraperBlocked()) return null;
  if (!songHint && whisperLines.length === 0) return null;
  const { title, rawParts } = extractSongMetadata(songHint);
  const queries = [];
  if (!options.acousticOnly && title) {
    for (const prefix of buildTitlePrefixQueries(title).slice(0, 3)) {
      queries.push({ q: prefix, timeoutMs: 4500 });
    }
    if (rawParts.length >= 2 && rawParts[1] && rawParts[1] !== title) {
      queries.push({ q: rawParts[1], timeoutMs: 4500 });
    }
  }
  if (whisperLines.length > 0) {
    for (const phrase of pickDiverseWhisperPhrases(whisperLines, 4)) {
      queries.push({ q: phrase, timeoutMs: 6e3 });
    }
  }
  const seenUrls = /* @__PURE__ */ new Set();
  const candidates = [];
  for (const { q, timeoutMs } of queries) {
    const foundUrls = await searchLyricsVnUrls(q, timeoutMs, tempDir);
    const toFetch = foundUrls.filter((u) => !seenUrls.has(u)).slice(0, 3);
    for (const u of toFetch) seenUrls.add(u);
    if (toFetch.length === 0) continue;
    const pages = await Promise.all(
      toFetch.map((songUrl) => fetchLyricsVnSongPageCached(songUrl, tempDir, 4500))
    );
    for (const cand of pages) {
      if (cand) candidates.push(cand);
    }
    const picked = pickBestCandidate(candidates, whisperLines, songHint);
    if (picked) {
      if (picked.trackName) {
        const lrcData = await fetchLrclibSearchJsonCached(picked.trackName, tempDir, 3500);
        if (Array.isArray(lrcData)) {
          for (const item of lrcData.slice(0, 8)) {
            if ((item.syncedLyrics?.length || 0) > 40 || (item.plainLyrics?.length || 0) > 40) {
              candidates.push({ ...item, source: "lrclib" });
            }
          }
          const upgraded = pickBestCandidate(candidates, whisperLines, picked.trackName);
          if (upgraded) return upgraded;
        }
      }
      return picked;
    }
  }
  return null;
}
async function fetchLRCLIB(songHint, tempDir, whisperLines = [], options = {}) {
  if (!songHint && whisperLines.length === 0) return null;
  const cache = new LrclibCache(tempDir);
  if (!options.acousticOnly && songHint) {
    const cached = cache.get(songHint);
    if (cached && isLrclibCandidateValid(cached, whisperLines, songHint)) {
      return cached;
    }
  }
  const { title, artist, rawParts } = extractSongMetadata(songHint);
  const urls = [];
  if (!options.acousticOnly) {
    if (title) {
      for (const prefix of buildTitlePrefixQueries(title)) {
        urls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(prefix)}`);
      }
    }
    if (title && artist) {
      urls.push(
        `https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`
      );
    }
    if (rawParts.length >= 2 && rawParts[1] && rawParts[1] !== title) {
      urls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(rawParts[1])}`);
    }
  }
  const candidates = [];
  for (const url of [...new Set(urls)].slice(0, 5)) {
    const cachedJson = cache.getSearchJson(url);
    let data = cachedJson ? cachedJson.data : null;
    if (!cachedJson) {
      const res = await fetchJsonWithStatus(url, 3500);
      if (res.ok) {
        data = res.data;
        cache.setSearchJson(url, res.data, Array.isArray(res.data) && res.data.length === 0);
      } else if (!isTransientHttpStatus(res.status, res.networkError)) {
        cache.setSearchJson(url, [], true);
      }
    }
    if (Array.isArray(data)) {
      for (const item of data) {
        if ((item.syncedLyrics?.length || 0) > 40 || (item.plainLyrics?.length || 0) > 40) {
          candidates.push({ ...item, source: "lrclib" });
        }
      }
      const picked = pickBestCandidate(candidates, whisperLines, songHint);
      if (picked) {
        return picked;
      }
    }
  }
  if (!options.skipLyricsVnFallback) {
    const lyricsVnMatch = await fetchLyricsVn(songHint, tempDir, whisperLines, {
      acousticOnly: options.acousticOnly
    });
    if (lyricsVnMatch) {
      return lyricsVnMatch;
    }
  }
  return null;
}
async function fetchLyricsCandidatePool(songHint, tempDir, options = {}) {
  if (!songHint) return [];
  const pool = [];
  const seenKeys = /* @__PURE__ */ new Set();
  const addCandidate = (cand) => {
    const txt = (cand.syncedLyrics || cand.plainLyrics || "").trim();
    if (txt.length <= 40) return;
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}:${txt.slice(0, 80)}`;
    if (seenKeys.has(sig)) return;
    seenKeys.add(sig);
    pool.push(cand);
  };
  const cache = new LrclibCache(tempDir, {
    ttlMs: options.cacheTtlMs,
    now: options.now
  });
  const cached = cache.get(songHint);
  if (cached) addCandidate(cached);
  const poolScope = options.skipPrefixFallback ? "exact" : "full";
  const cachedPool = cache.getPool(songHint, poolScope);
  if (cachedPool) {
    if (!cachedPool.negative) {
      for (const cand of cachedPool.candidates) {
        addCandidate(cand);
      }
    }
    return pool;
  }
  const { title, artist, rawParts } = extractSongMetadata(songHint);
  const primaryUrls = [];
  if (title) {
    primaryUrls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(title)}`);
  }
  if (title && artist) {
    primaryUrls.push(
      `https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`
    );
  }
  let hadTransientError = false;
  const lrcResults = await Promise.all(
    [...new Set(primaryUrls)].slice(0, 2).map((u) => fetchJsonWithStatus(u, 3500))
  );
  for (const res of lrcResults) {
    if (!res.ok) {
      if (isTransientHttpStatus(res.status, res.networkError)) hadTransientError = true;
      continue;
    }
    if (!Array.isArray(res.data)) continue;
    for (const item of res.data.slice(0, 12)) {
      addCandidate({ ...item, source: "lrclib" });
    }
  }
  const hasExactLrc = Boolean(title && pool.some((c) => isStrongTitleMatch(c.trackName, title)));
  if (title && (!hasExactLrc || pool.length < 2)) {
    const lvnSearch = await searchLyricsVnUrlsInternal(title, 4500, tempDir, {
      ttlMs: options.cacheTtlMs,
      now: options.now
    });
    if (lvnSearch.transientError) hadTransientError = true;
    const lvnUrls = lvnSearch.urls.slice(0, 4);
    if (lvnUrls.length > 0) {
      const pages = await Promise.all(
        lvnUrls.map(
          (songUrl) => fetchLyricsVnSongPageInternal(songUrl, tempDir, 4500, {
            ttlMs: options.cacheTtlMs,
            now: options.now
          })
        )
      );
      for (const pageRes of pages) {
        if (pageRes.transientError) hadTransientError = true;
        if (pageRes.candidate) addCandidate(pageRes.candidate);
      }
    }
  }
  const hasExactAny = Boolean(title && pool.some((c) => isStrongTitleMatch(c.trackName, title)));
  const titleWords = title ? title.split(/\s+/).filter(Boolean) : [];
  const hasTrailingSequelNum = /\b\d{1,2}$/.test(title || "");
  if (!options.skipPrefixFallback && !hasExactAny && pool.length < 2) {
    const fallbackTerms = [];
    if (titleWords.length >= 5 && !hasTrailingSequelNum) {
      fallbackTerms.push(...buildTitlePrefixQueries(title).slice(1));
    }
    if (rawParts.length >= 2 && rawParts[1] && rawParts[1] !== title) {
      fallbackTerms.push(rawParts[1]);
    }
    if (fallbackTerms.length > 0) {
      const fbResults = await Promise.all(
        [...new Set(fallbackTerms)].slice(0, 3).map((term) => fetchJsonWithStatus(`https://lrclib.net/api/search?q=${encodeURIComponent(term)}`, 3500))
      );
      for (const res of fbResults) {
        if (!res.ok) {
          if (isTransientHttpStatus(res.status, res.networkError)) hadTransientError = true;
          continue;
        }
        if (!Array.isArray(res.data)) continue;
        for (const item of res.data.slice(0, 10)) {
          addCandidate({ ...item, source: "lrclib" });
        }
      }
    }
  }
  if (pool.length > 0) {
    cache.setPool(songHint, pool, { scope: poolScope, isNegative: false });
  } else if (!hadTransientError) {
    cache.setPool(songHint, [], { scope: poolScope, isNegative: true });
  }
  return pool;
}
function alignLrclibWithWhisper(lrclibData, whisperLines, defaultRole = "Nam", options = {}) {
  const sourceText = lrclibData.syncedLyrics || lrclibData.plainLyrics || "";
  const isCustomLyrics = Boolean(options.isCustomLyrics || lrclibData.source === "custom");
  const rawOfficialLines = parseLrcLines(sourceText);
  const cleanedOfficialLines = isCustomLyrics ? rawOfficialLines : rawOfficialLines.map((ol) => ({ ...ol, text: sanitizeOnlineLyricLine(ol.text) })).filter((ol) => ol.text.length > 0);
  const officialLines = splitPlainOfficialLines(cleanedOfficialLines, 9, 11);
  if (officialLines.length === 0 || whisperLines.length === 0) {
    return whisperLines;
  }
  const vocalActivity = options.vocalActivity || null;
  const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole, {
    stripOutroHallucinations: false
  });
  const N = acousticWords.length;
  if (N === 0) return whisperLines;
  const fullOfficialWords = flattenOfficialLinesToWords(officialLines);
  if (fullOfficialWords.length === 0) return whisperLines;
  const pass1 = alignOfficialSliceToAcoustic(officialLines, acousticWords, defaultRole, {
    vocalActivity
  });
  if (!pass1 || pass1.lines.length === 0) {
    return whisperLines;
  }
  const acousticConsumed = new Uint8Array(N);
  const markLinesConsumed = (indices, linesToMark) => {
    for (const gIdx of indices) {
      if (gIdx >= 0 && gIdx < N) acousticConsumed[gIdx] = 1;
    }
    for (const bl of linesToMark) {
      const wc = Array.isArray(bl.syllables) ? bl.syllables.length : tokenizeLyricWords(bl.text || "").length;
      const lineDur = bl.endTime - bl.startTime;
      if (lineDur > Math.max(9, wc * 1.25) && Array.isArray(bl.syllables) && bl.syllables.length > 0) {
        for (const sy of bl.syllables) {
          const slo = sy.startTime - 0.08;
          const shi = sy.endTime + 0.08;
          for (let a = 0; a < N; a++) {
            if (acousticConsumed[a]) continue;
            const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
            if (mid >= slo && mid <= shi) acousticConsumed[a] = 1;
          }
        }
        continue;
      }
      const lo = bl.startTime - 0.08;
      const hi = bl.endTime + 0.08;
      for (let a = 0; a < N; a++) {
        if (acousticConsumed[a]) continue;
        const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
        if (mid >= lo && mid <= hi) {
          acousticConsumed[a] = 1;
        }
      }
    }
  };
  markLinesConsumed(pass1.consumedGlobalIndices, pass1.lines);
  const alignedLines = [...pass1.lines];
  let globalGenderSwapped = pass1.isGenderSwappedCover;
  const globalConfirmedNorms = new Set(pass1.confirmedWordNorms);
  let firstSongAcousticIdx = pass1.firstGlobalIdx;
  let lastSongAcousticIdx = pass1.lastGlobalIdx;
  // Always scan from 0 so repeated full passes or chorus intros sung BEFORE pass1's lock
  // (e.g. a duet singing Pass 1 at 0:35-2:00 and Pass 2 + coda at 2:13-4:28) are never skipped.
  // Short DJ intro chops are already rejected by findBestRepeatedOfficialBlock + >=2 lines & >=6 words.
  const repeatScanStart = 0;
  const blockedRepeat = new Uint8Array(N);
  const MAX_REPEAT_PASSES = 12;
  for (let pass = 0; pass < MAX_REPEAT_PASSES; pass++) {
    const runs = [];
    let rs = -1;
    for (let a = repeatScanStart; a < N; a++) {
      if (!acousticConsumed[a] && !blockedRepeat[a]) {
        if (rs === -1) rs = a;
      } else if (rs !== -1) {
        if (a - rs >= 5 && acousticWords[a - 1].endTime - acousticWords[rs].startTime >= 1.2) {
          runs.push({ start: rs, end: a - 1 });
        }
        rs = -1;
      }
    }
    if (rs !== -1 && N - rs >= 5 && acousticWords[N - 1].endTime - acousticWords[rs].startTime >= 1.2) {
      runs.push({ start: rs, end: N - 1 });
    }
    if (runs.length === 0) break;
    let bestHit = null;
    for (const run of runs) {
      const seg = acousticWords.slice(run.start, run.end + 1);
      const match2 = findBestRepeatedOfficialBlock(
        fullOfficialWords,
        seg,
        isCustomLyrics ? {
          minStrongWords: 5,
          minStrongRatio: 0.35,
          minMatchRatio: 0.42,
          minConsecutivePairs: 2,
          minDur: 1.3,
          strictBoundaries: seg.length >= 30
        } : {
          strictBoundaries: seg.length >= 25
        }
      );
      if (match2 && (!bestHit || match2.score > bestHit.match.score)) {
        bestHit = { runStart: run.start, runEnd: run.end, match: match2 };
      }
    }
    if (!bestHit) break;
    const { runStart, runEnd, match } = bestHit;
    const matchGlobalStart = runStart + match.segStart;
    const matchGlobalEnd = runStart + match.segEnd;
    const startLineWords = tokenizeLyricWords(officialLines[match.startLine]?.text || "");
    const prevLineWords = match.startLine > 0 ? tokenizeLyricWords(officialLines[match.startLine - 1]?.text || "") : [];
    const leadRefWords = [...prevLineWords.slice(-3), ...startLineWords.slice(0, 3)];
    let padStart = matchGlobalStart;
    for (let step = 0; step < 4 && padStart > runStart; step++) {
      const prev = padStart - 1;
      if (acousticConsumed[prev] || blockedRepeat[prev]) break;
      const pauseGap = acousticWords[padStart].startTime - acousticWords[prev].endTime;
      if (pauseGap > 4) break;
      if (pauseGap > 0.35) {
        const prevTxt = acousticWords[prev].text;
        const strongLeadMatch = leadRefWords.some((rw) => wordSimilarity(rw, prevTxt) >= 0.72);
        if (!strongLeadMatch) break;
      }
      padStart = prev;
    }
    const endLineWords = tokenizeLyricWords(officialLines[match.endLine]?.text || "");
    const nextLineWords = match.endLine + 1 < officialLines.length ? tokenizeLyricWords(officialLines[match.endLine + 1]?.text || "") : [];
    const tailRefWords = [...endLineWords.slice(-3), ...nextLineWords.slice(0, 3)];
    let padEnd = matchGlobalEnd;
    for (let step = 0; step < 4 && padEnd < runEnd; step++) {
      const next = padEnd + 1;
      if (acousticConsumed[next] || blockedRepeat[next]) break;
      const pauseGap = acousticWords[next].startTime - acousticWords[padEnd].endTime;
      if (pauseGap > 4) break;
      if (pauseGap > 0.35) {
        const nextTxt = acousticWords[next].text;
        const strongTailMatch = tailRefWords.some((rw) => wordSimilarity(rw, nextTxt) >= 0.72);
        if (!strongTailMatch) break;
      }
      padEnd = next;
    }
    const sliceStartLine = padStart < matchGlobalStart ? Math.max(0, match.startLine - 1) : match.startLine;
    const sliceEndLine = padEnd > matchGlobalEnd ? Math.min(officialLines.length - 1, match.endLine + 1) : match.endLine;
    const subOfficial = officialLines.slice(sliceStartLine, sliceEndLine + 1);
    const subAcoustic = acousticWords.slice(padStart, padEnd + 1);
    const subResult = alignOfficialSliceToAcoustic(subOfficial, subAcoustic, defaultRole, {
      inheritedGenderSwap: globalGenderSwapped,
      inheritedConfirmedNorms: globalConfirmedNorms,
      minMatchRatio: 0.3,
      vocalActivity,
      isLocalSlice: true,
      allowPhoneticBoundary: isCustomLyrics && subOfficial.length >= 6
    });
    const newlyAdded = [];
    const subLine0 = subResult?.lines?.[0];
    const isStrongSingleRepeat = Boolean(
      subResult &&
      subResult.lines.length === 1 &&
      subResult.consumedGlobalIndices.length >= 7 &&
      subLine0 &&
      subLine0.endTime - subLine0.startTime >= 2.2
    );
    if (subResult && ((subResult.lines.length >= 2 && subResult.consumedGlobalIndices.length >= 6) || isStrongSingleRepeat)) {
      for (const line of subResult.lines) {
        const overlapsExisting = alignedLines.some(
          (al) => Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime) > 0.35
        );
        if (!overlapsExisting) {
          alignedLines.push(line);
          newlyAdded.push(line);
        }
      }
      if (newlyAdded.length > 0) {
        const minC = Math.min(...subResult.consumedGlobalIndices);
        const maxC = Math.max(...subResult.consumedGlobalIndices);
        markLinesConsumed(subResult.consumedGlobalIndices, newlyAdded);
        if (minC < firstSongAcousticIdx) firstSongAcousticIdx = minC;
        if (maxC > lastSongAcousticIdx) lastSongAcousticIdx = maxC;
        if (subResult.isGenderSwappedCover) globalGenderSwapped = true;
        for (const norm of subResult.confirmedWordNorms) globalConfirmedNorms.add(norm);
        continue;
      }
    }
    for (let g = matchGlobalStart; g <= matchGlobalEnd; g++) {
      blockedRepeat[g] = 1;
    }
  }
  if (firstSongAcousticIdx <= lastSongAcousticIdx && lastSongAcousticIdx >= 0) {
    const officialAlignedSnapshot = [...alignedLines].sort((a, b) => a.startTime - b.startTime);
    const isDjStutterOrDropChop = (sub, survivingRunWords, droppedGibberishInRun) => {
      const norms = sub.map((w) => normalizeVi(w.text)).filter(Boolean);
      if (norms.length === 0) return true;
      if (hasConsecutiveWordStutter(norms)) {
        return true;
      }
      const uniq = new Set(norms);
      if (norms.length <= 7 && uniq.size / norms.length <= 0.55) {
        return true;
      }
      const st = sub[0].startTime;
      const et = sub[sub.length - 1].endTime;
      const dur = Math.max(0.2, et - st);
      const { prevLine, nextLine } = findNearestBoundingLines(officialAlignedSnapshot, st, et);
      if (hasDjTailEcho(uniq, prevLine, st, norms.length)) {
        return true;
      }
      const prevGap = prevLine ? st - prevLine.endTime : 999;
      const nextGap = nextLine ? nextLine.startTime - et : 999;
      if (isIsolatedShortVocalChop(norms.length, survivingRunWords, prevLine, nextLine, st, et, true)) {
        return true;
      }
      if (droppedGibberishInRun >= 1 && survivingRunWords <= 10 && (prevGap >= 1.2 || nextGap >= 4)) {
        const wps = sub.length / dur;
        const hasVocalizationWord = sub.some((w) => VOCALIZATION_FILLER_EXACT.has(exactLowerToken(w.text)));
        if (wps < 1.85 || hasVocalizationWord) {
          return true;
        }
      }
      return false;
    };
    const flushExtraRun = (startIdx, endIdx, edgeMode) => {
      const isTrailing = edgeMode === true || edgeMode === "trailing";
      const isLeading = edgeMode === "leading";
      const slice = acousticWords.slice(startIdx, endIdx + 1);
      const minWords = isLeading ? (isCustomLyrics ? 10 : 8) : isCustomLyrics ? 8 : isTrailing ? 4 : 3;
      const minDur = isLeading ? (isCustomLyrics ? 3.0 : 2.2) : isCustomLyrics ? 2.4 : isTrailing ? 1.5 : 0.8;
      if (slice.length < minWords) return;
      const runDur = slice[slice.length - 1].endTime - slice[0].startTime;
      if (runDur < minDur) return;
      const joinedText = slice.map((w) => w.text).join(" ");
      if (WHISPER_HALLUCINATION_RE.test(joinedText)) return;
      if (isTrailing) {
        const lastAlignedEnd = alignedLines.reduce((mx, l) => Math.max(mx, l.endTime), 0);
        if (slice[0].startTime - lastAlignedEnd > 40) return;
      }
      const subLines = splitAcousticRunIntoSubLines(slice, 0.85, 7);
      const candidateSubs = [];
      let droppedGibberishInRun = 0;
      const minActiveForMode = isLeading ? 0.42 : 0.25;
      for (const sub of subLines) {
        if (sub.length < 2) continue;
        const subText = sub.map((w) => w.text).join(" ");
        if (WHISPER_HALLUCINATION_RE.test(subText) || isWhisperHyphenOrVocalizationGibberish(sub)) {
          droppedGibberishInRun++;
          continue;
        }
        const st = sub[0].startTime;
        const et = sub[sub.length - 1].endTime;
        if (vocalActivity && et - st >= 0.25 && vocalActivity.getActiveRatio(st, et) < minActiveForMode) {
          droppedGibberishInRun++;
          continue;
        }
        candidateSubs.push(sub);
      }
      const survivingRunWords = candidateSubs.reduce((acc, s) => acc + s.length, 0);
      if (survivingRunWords < minWords) return;
      if (isCustomLyrics && (isTrailing || isLeading) && isTrailingCustomOutroVocalization(slice, survivingRunWords, droppedGibberishInRun)) {
        return;
      }
      for (const sub of candidateSubs) {
        if (isDjStutterOrDropChop(sub, survivingRunWords, droppedGibberishInRun)) continue;
        const st = sub[0].startTime;
        const et = sub[sub.length - 1].endTime;
        const overlapsExisting = alignedLines.some(
          (al) => Math.min(al.endTime, et) - Math.max(al.startTime, st) > 0.35
        );
        if (overlapsExisting) continue;
        const builtExtra = buildAcousticSyllableLine(sub, defaultRole, alignedLines.length + 1);
        builtExtra._isWhisperFallback = true;
        alignedLines.push(builtExtra);
      }
    };
    let runStart = -1;
    for (let a = 0; a < firstSongAcousticIdx; a++) {
      if (!acousticConsumed[a]) {
        if (runStart !== -1 && acousticWords[a].startTime - acousticWords[a - 1].endTime >= 2) {
          flushExtraRun(runStart, a - 1, "leading");
          runStart = a;
        } else if (runStart === -1) {
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1, "leading");
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, firstSongAcousticIdx - 1, "leading");
    }
    runStart = -1;
    for (let a = firstSongAcousticIdx; a <= lastSongAcousticIdx; a++) {
      if (!acousticConsumed[a]) {
        if (runStart !== -1 && acousticWords[a].startTime - acousticWords[a - 1].endTime >= 2) {
          flushExtraRun(runStart, a - 1, false);
          runStart = a;
        } else if (runStart === -1) {
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1, false);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, lastSongAcousticIdx, false);
    }
    runStart = -1;
    for (let a = lastSongAcousticIdx + 1; a < N; a++) {
      if (!acousticConsumed[a]) {
        if (runStart !== -1 && acousticWords[a].startTime - acousticWords[a - 1].endTime >= 2) {
          flushExtraRun(runStart, a - 1, true);
          runStart = a;
        } else if (runStart === -1) {
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1, true);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, N - 1, true);
    }
  }
  alignedLines.sort((a, b) => a.startTime - b.startTime);
  alignedLines.forEach((l, idx) => {
    l.lineIndex = idx + 1;
  });
  return alignedLines;
}

export {
  alignLrclibWithWhisper,
  cleanLyricsVnText,
  fetchLRCLIB,
  fetchLyricsCandidatePool,
  fetchLyricsVn,
  fetchLyricsVnSongPageCached,
  sanitizeOnlineLyricLine,
  searchLyricsVnUrls
};
