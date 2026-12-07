import { isWhisperHyphenOrVocalizationGibberish } from "../../../shared/textGuards.mjs";
import { computeSemanticSplitRanges } from "../../../shared/vietnameseLyricSplitter.mjs";
import { tokenizeLyricWords } from "../../local/subtitles.mjs";
import { WHISPER_HALLUCINATION_RE, alignOfficialSliceToAcoustic, buildAcousticSyllableLine, cleanAcousticToken, computeLyricMatchMetrics, extractSongMetadata, findBestRepeatedOfficialBlock, findNearestBoundingLines, flattenOfficialLinesToWords, flattenWhisperToAcousticWords, hasConsecutiveWordStutter, hasDjTailEcho, isIsolatedShortVocalChop, isVietnameseText, looksLikePureDjStutter, normalizeVi, parseLrcLines, scoreLyricStructureQuality, splitAcousticRunIntoSubLines, splitPlainOfficialLines, stripLrcTimestamps, viSyllableSim } from "../alignerCommon.mjs";
import { searchLoiNhacSongCandidates } from "../loiNhacSong.mjs";
import { fetchLyricsVnSongPageCached, sanitizeOnlineLyricLine, searchLyricsVnUrls } from "../lyricsAligner.mjs";
import { fetchLrclibSearchJsonCached } from "../lyricsCache.mjs";

function segmentUnmatchedVocalRuns(acousticWords, consumedMask, options = {}) {
  const pauseSplitSec = options.pauseSplitSec ?? 2.4;
  const minWords = options.minWords ?? 10;
  const minDurationSec = options.minDurationSec ?? 3.5;
  const maxWindowWords = options.maxWindowWords ?? 45;
  const maxWindowSec = options.maxWindowSec ?? 28;
  const segments = [];
  let curStart = -1;
  let curWords = [];
  const flush = () => {
    if (curWords.length >= minWords) {
      const st = curWords[0].startTime;
      const et = curWords[curWords.length - 1].endTime;
      const text = curWords.map((w) => w.text).join(" ").trim();
      if (et - st >= minDurationSec && !WHISPER_HALLUCINATION_RE.test(text) && !looksLikePureDjStutter(curWords)) {
        segments.push({
          startIdx: curStart,
          endIdx: curStart + curWords.length - 1,
          startTime: st,
          endTime: et,
          words: [...curWords],
          text
        });
      }
    }
    curStart = -1;
    curWords = [];
  };
  for (let i = 0; i < acousticWords.length; i++) {
    if (consumedMask[i]) {
      flush();
      continue;
    }
    const w = acousticWords[i];
    if (curWords.length === 0) {
      curStart = i;
      curWords.push(w);
      continue;
    }
    const prev = curWords[curWords.length - 1];
    const gap = w.startTime - prev.endTime;
    const spanSec = w.endTime - curWords[0].startTime;
    if (gap >= pauseSplitSec || curWords.length >= maxWindowWords || spanSec >= maxWindowSec) {
      flush();
      curStart = i;
      curWords.push(w);
    } else {
      curWords.push(w);
    }
  }
  flush();
  return segments;
}
function extractInteriorPhrasesFromSegment(seg, maxPhrases = 3) {
  const toks = seg.words.map((w) => cleanAcousticToken(w.text)).filter((t) => t.length >= 1 && /^[\p{L}\p{N}'-]+$/u.test(t));
  if (toks.length < 5) return [];
  const winSize = Math.min(6, Math.max(4, Math.floor(toks.length / 3)));
  const positions = [
    Math.min(Math.max(0, Math.floor(toks.length * 0.16)), Math.max(0, toks.length - winSize)),
    Math.min(Math.max(0, Math.floor(toks.length * 0.48)), Math.max(0, toks.length - winSize)),
    Math.min(Math.max(0, Math.floor(toks.length * 0.74)), Math.max(0, toks.length - winSize))
  ];
  const phrases = [];
  for (const pos of positions) {
    const slice = toks.slice(pos, pos + winSize);
    const uniq = new Set(slice.map((w) => normalizeVi(w)));
    if (slice.length >= 4 && uniq.size >= 3) {
      const phrase = slice.join(" ");
      if (!phrases.includes(phrase)) phrases.push(phrase);
    }
    if (phrases.length >= maxPhrases) break;
  }
  return phrases;
}
const YT_DISCOVERY_NOISE_TITLE_RE = /^(?:official(?:\s+(?:mv|music\s*video|lyrics?|audio|video))?|lyrics?(?:\s+video)?|lofi(?:\s+lyrics?)?|remix|cover|live(?:\s+performance)?|mashup|hot\s*trend|nh[ạa]c\s+chill.*|nh[ạa]c\s+tr[ẻe].*|b[ảa]n\s+cover.*)$/i;
function extractSongTitlesFromYouTubeResults(ytTitles, maxTitles = 4) {
  const counts = /* @__PURE__ */ new Map();
  for (let idx = 0; idx < ytTitles.length; idx++) {
    const cleanedLine = String(ytTitles[idx] || "").replace(/^[\s♬♪🎵🎶🔥✨💔❤️⭐•·\-–—|[\]()]+/gu, "").replace(/\s+/g, " ").trim();
    if (!cleanedLine) continue;
    const pipeParts = cleanedLine.split(/\s*[|｜/]\s*/).filter(Boolean);
    const seenInThisVideo = /* @__PURE__ */ new Set();
    for (let pIdx = 0; pIdx < Math.min(2, pipeParts.length); pIdx++) {
      const part = pipeParts[pIdx];
      const dashParts = part.split(/\s+[-–—]\s+/).filter(Boolean);
      const candidatesForPart = [];
      if (dashParts.length >= 1) candidatesForPart.push(dashParts[0]);
      if (dashParts.length >= 2) candidatesForPart.push(dashParts[1]);
      for (let dIdx = 0; dIdx < candidatesForPart.length; dIdx++) {
        const metaTitle = extractSongMetadata(candidatesForPart[dIdx]).title.replace(/^[\s♬♪🎵🎶•·\-–—*]+/gu, "").replace(/\s+(?:x|ft\.?|feat\.?)\s+.*$/i, "").replace(/\s{2,}/g, " ").trim();
        if (!metaTitle || metaTitle.length < 3 || metaTitle.length > 60) continue;
        const wc = metaTitle.split(/\s+/).filter(Boolean).length;
        if (wc < 2 || wc > 9) continue;
        if (YT_DISCOVERY_NOISE_TITLE_RE.test(metaTitle)) continue;
        const key = normalizeVi(metaTitle);
        if (!key || seenInThisVideo.has(key)) continue;
        seenInThisVideo.add(key);
        const weight = (idx < 3 ? 2.2 : 1.2) + (pIdx === 0 && dIdx === 0 ? 1 : 0.3);
        const prev = counts.get(key);
        if (prev) prev.score += weight;
        else counts.set(key, { raw: metaTitle, score: weight });
      }
    }
  }
  return [...counts.values()].sort((a, b) => b.score - a.score).slice(0, maxTitles).map((x) => x.raw);
}
async function searchYouTubeTitlesByLyricPhrase(phrase, timeoutMs = 4500) {
  const q = (phrase || "").trim();
  if (!q) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(`${q} lyrics`)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8"
      }
    });
    if (!res.ok) return [];
    const html = await res.text();
    const titles = [];
    const seenIds = /* @__PURE__ */ new Set();
    const re = /"videoId":"([a-zA-Z0-9_-]{11})".{0,420}?"title":\{"runs":\[\{"text":"((?:\\.|[^"\\])*)"/g;
    let m;
    while ((m = re.exec(html)) !== null && titles.length < 8) {
      const vid = m[1];
      if (seenIds.has(vid)) continue;
      seenIds.add(vid);
      try {
        const decoded = JSON.parse(`"${m[2]}"`);
        if (typeof decoded === "string" && decoded.trim()) titles.push(decoded.trim());
      } catch {
      }
    }
    return extractSongTitlesFromYouTubeResults(titles, 4);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
function isCandidateValidForLocalSegment(cand, segmentText) {
  const cleanLyrics = stripLrcTimestamps(cand.syncedLyrics || cand.plainLyrics || "");
  if (cleanLyrics.trim().length < 40) return false;
  const segTokCount = tokenizeLyricWords(normalizeVi(segmentText)).length;
  const metrics = computeLyricMatchMetrics(segmentText, cleanLyrics.slice(0, 4200));
  const minBigrams = segTokCount >= 16 ? 4 : 3;
  const minBiRecall = segTokCount >= 16 ? 0.18 : 0.24;
  return metrics.sharedBigramCount >= minBigrams && metrics.whisperBigramRecall >= minBiRecall && metrics.unigramMinOverlap >= 0.42;
}
async function discoverSongsForUnmatchedSegments(acousticWords, consumedMask, existingPool = [], options = {}) {
  if (process.env.KARASTUDIO_COMMERCIAL_MODE === "1") return [];
  const maxSegments = options.maxSegments ?? 6;
  const concurrency = options.concurrency ?? 2;
  const segments = segmentUnmatchedVocalRuns(acousticWords, consumedMask).sort((a, b) => b.words.length - a.words.length).slice(0, maxSegments);
  if (segments.length === 0) return [];
  const discovered = [];
  const seenSigs = new Set(
    existingPool.map(
      (c) => `${c.source || "lrclib"}:${normalizeVi(c.trackName || "")}:${normalizeVi(c.artistName || "")}:${Boolean(c.syncedLyrics)}`
    )
  );
  const seenUrls = /* @__PURE__ */ new Set();
  const crossPollinatedTitles = /* @__PURE__ */ new Set();
  const addIfNew = (cand) => {
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}`;
    if (seenSigs.has(sig)) return;
    seenSigs.add(sig);
    discovered.push(cand);
  };
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, segments.length) }, async () => {
    while (cursor < segments.length) {
      const seg = segments[cursor++];
      if (discovered.some((cand) => isCandidateValidForLocalSegment(cand, seg.text))) continue;
      const phrases = extractInteriorPhrasesFromSegment(seg, 3);
      let foundForSeg = false;
      for (const phrase of phrases) {
        if (foundForSeg || discovered.some((cand) => isCandidateValidForLocalSegment(cand, seg.text))) break;
        const urls = (await searchLyricsVnUrls(phrase, 4500, options.tempDir)).filter((u) => !seenUrls.has(u)).slice(0, 3);
        for (const u of urls) seenUrls.add(u);
        if (urls.length > 0) {
          const pages = await Promise.all(
            urls.map((songUrl) => fetchLyricsVnSongPageCached(songUrl, options.tempDir, 4500))
          );
          for (const cand of pages) {
            if (!cand || !isCandidateValidForLocalSegment(cand, seg.text)) continue;
            addIfNew(cand);
            foundForSeg = true;
            const titleKey = normalizeVi(cand.trackName || "");
            if (cand.trackName && titleKey && !crossPollinatedTitles.has(titleKey)) {
              crossPollinatedTitles.add(titleKey);
              const lrcData = await fetchLrclibSearchJsonCached(cand.trackName, options.tempDir, 3500);
              if (Array.isArray(lrcData)) {
                for (const item of lrcData.slice(0, 8)) {
                  const lrcCand = { ...item, source: "lrclib" };
                  if (isCandidateValidForLocalSegment(lrcCand, seg.text)) {
                    addIfNew(lrcCand);
                  }
                }
              }
            }
          }
        }
        if (foundForSeg) break;
        const lnsPages = await searchLoiNhacSongCandidates(phrase, options.tempDir, {
          mode: "lyric",
          maxFetch: 3
        }).catch(() => []);
        for (const cand of lnsPages) {
          if (!isCandidateValidForLocalSegment(cand, seg.text)) continue;
          addIfNew(cand);
          foundForSeg = true;
          const titleKey = normalizeVi(cand.trackName || "");
          if (cand.trackName && titleKey && !crossPollinatedTitles.has(titleKey)) {
            crossPollinatedTitles.add(titleKey);
            const lrcData = await fetchLrclibSearchJsonCached(cand.trackName, options.tempDir, 3500);
            if (Array.isArray(lrcData)) {
              for (const item of lrcData.slice(0, 8)) {
                const lrcCand = { ...item, source: "lrclib" };
                if (isCandidateValidForLocalSegment(lrcCand, seg.text)) {
                  addIfNew(lrcCand);
                }
              }
            }
          }
        }
        if (foundForSeg) break;
        const ytTitles = await searchYouTubeTitlesByLyricPhrase(phrase, 4500).catch(() => []);
        for (const ytTitle of ytTitles.slice(0, 3)) {
          if (foundForSeg) break;
          const titleKey = normalizeVi(ytTitle);
          if (!titleKey || crossPollinatedTitles.has(titleKey)) continue;
          crossPollinatedTitles.add(titleKey);
          const lrcData = await fetchLrclibSearchJsonCached(ytTitle, options.tempDir, 4000).catch(() => null);
          if (Array.isArray(lrcData)) {
            for (const item of lrcData.slice(0, 8)) {
              const lrcCand = { ...item, source: "lrclib" };
              if (isCandidateValidForLocalSegment(lrcCand, seg.text)) {
                addIfNew(lrcCand);
                foundForSeg = true;
              }
            }
          }
          if (!foundForSeg) {
            const titleLns = await searchLoiNhacSongCandidates(ytTitle, options.tempDir, {
              mode: "title",
              maxFetch: 2
            }).catch(() => []);
            for (const cand of titleLns) {
              if (isCandidateValidForLocalSegment(cand, seg.text)) {
                addIfNew(cand);
                foundForSeg = true;
              }
            }
          }
        }
      }
    }
  });
  await Promise.all(workers);
  return discovered;
}
function prepareUniqueSongCatalog(candidates) {
  const byTrack = /* @__PURE__ */ new Map();
  for (let idx = 0; idx < candidates.length; idx++) {
    const cand = candidates[idx];
    const rawText = cand.syncedLyrics || cand.plainLyrics || "";
    const parsedLines = parseLrcLines(rawText);
    const cleanedLines = cand.source === "custom" ? parsedLines.map((ol) => ({ ...ol, text: ol.text.replace(/([^.])\.$/, "$1").trim() })).filter((ol) => ol.text.length > 0) : parsedLines.map((ol) => ({ ...ol, text: sanitizeOnlineLyricLine(ol.text).replace(/([^.])\.$/, "$1").trim() })).filter((ol) => ol.text.length > 0);
    const officialLines = splitPlainOfficialLines(cleanedLines, 9, 11);
    if (officialLines.length < 2) continue;
    const officialWords = flattenOfficialLinesToWords(officialLines).map(({ text, lineIdx }) => ({
      text,
      lineIdx
    }));
    if (officialWords.length < 8) continue;
    const syncedLineCount = cand.syncedLyrics ? officialLines.filter((l) => l.startTime !== null).length : 0;
    const normalizedBodyText = officialLines.map((l) => l.text).join("\n");
    const qualityBonus = (syncedLineCount >= 8 ? 2 : syncedLineCount >= 3 ? 1 : 0) + scoreLyricStructureQuality(normalizedBodyText) + (isVietnameseText(normalizedBodyText) ? 0.4 : 0);
    const trackName = (cand.trackName || `B\xE0i ${idx + 1}`).trim();
    const trackKey = normalizeVi(trackName) || `song_${idx}`;
    const entry = {
      key: `${trackKey}:${cand.source || "lrclib"}:${syncedLineCount > 0 ? "sync" : "plain"}:${officialWords.length}:${idx}`,
      trackName,
      artistName: cand.artistName,
      source: cand.source || "lrclib",
      qualityBonus,
      officialLines,
      officialWords
    };
    const list = byTrack.get(trackKey) || [];
    const entryText = officialWords.map((w) => w.text).join(" ");
    const dupIdx = list.findIndex((existing) => {
      const lenDiff = Math.abs(existing.officialWords.length - officialWords.length);
      const maxAllowDiff = Math.max(8, Math.round(Math.min(existing.officialWords.length, officialWords.length) * 0.16));
      if (lenDiff > maxAllowDiff) return false;
      const exText = existing.officialWords.map((w) => w.text).join(" ");
      const m = computeLyricMatchMetrics(entryText.slice(0, 1200), exText.slice(0, 1200));
      return m.unigramF1 >= 0.9 && m.bigramF1 >= 0.84;
    });
    if (dupIdx >= 0) {
      if (entry.qualityBonus > list[dupIdx].qualityBonus) {
        list[dupIdx] = entry;
      }
    } else {
      list.push(entry);
    }
    byTrack.set(trackKey, list);
  }
  const catalog = [];
  for (const versions of byTrack.values()) {
    versions.sort((a, b) => b.qualityBonus - a.qualityBonus);
    catalog.push(...versions.slice(0, 4));
  }
  return catalog;
}
function alignMashupWithWhisper(candidatePool, whisperLines, defaultRole = "Nam", options = {}) {
  const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
  const N = acousticWords.length;
  const consumedMask = options.initialConsumedMask && options.initialConsumedMask.length === N ? new Uint8Array(options.initialConsumedMask) : new Uint8Array(N);
  const seedLines = Array.isArray(options.existingLines) ? options.existingLines.map((l) => ({ ...l, syllables: l.syllables.map((s) => ({ ...s })) })) : [];
  const seedSegments = Array.isArray(options.existingSegments) ? options.existingSegments.map((s) => ({ ...s })) : [];
  if (N === 0 || candidatePool.length === 0) {
    let seedConsumed = 0;
    for (let a = 0; a < N; a++) if (consumedMask[a]) seedConsumed++;
    return {
      lines: seedLines.length > 0 ? seedLines : whisperLines,
      matchedLines: seedLines,
      segments: seedSegments,
      consumedWordCount: seedConsumed,
      totalWordCount: N,
      consumedMask
    };
  }
  const catalog = prepareUniqueSongCatalog(candidatePool);
  if (catalog.length === 0) {
    let seedConsumed = 0;
    for (let a = 0; a < N; a++) if (consumedMask[a]) seedConsumed++;
    return {
      lines: seedLines.length > 0 ? seedLines : whisperLines,
      matchedLines: seedLines,
      segments: seedSegments,
      consumedWordCount: seedConsumed,
      totalWordCount: N,
      consumedMask
    };
  }
  const vocalActivity = options.vocalActivity || null;
  const maxBlocks = options.maxBlocks ?? 32;
  const markSongStartSignal = options.markSongStartSignal !== false;
  const isCustomLyricsPool = Boolean(options.isCustomLyricsPool) || candidatePool.length > 0 && candidatePool.every((c) => c.source === "custom");
  const isMultiSongCustom = isCustomLyricsPool && catalog.length >= 2;
  const isCloudAsr = Boolean(options.isCloudAsr);
  const includeUnmatchedFallback = options.includeUnmatchedFallback !== void 0 ? Boolean(options.includeUnmatchedFallback) : true;
  const alignedLines = [...seedLines];
  const rawSegments = [...seedSegments];
  const committedBlocks = [];
  const failedMaskBySong = /* @__PURE__ */ new Map();
  const appendLineWithEdgeClamp = (rawLine, targetAdded) => {
    const line = {
      ...rawLine,
      syllables: rawLine.syllables.map((s) => ({ ...s }))
    };
    const lineDur = Math.max(0.1, line.endTime - line.startTime);
    let severeOverlap = false;
    for (const al of alignedLines) {
      const ov = Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime);
      if (ov <= 0) continue;
      const alDur = Math.max(0.1, al.endTime - al.startTime);
      if (ov > 0.55 || ov / Math.min(alDur, lineDur) > 0.25) {
        severeOverlap = true;
        break;
      }
      if (line.startTime < al.startTime && line.endTime > al.startTime) {
        const newEnd = Number(Math.max(line.startTime + 0.15, al.startTime - 0.03).toFixed(3));
        line.endTime = newEnd;
        for (const s of line.syllables) {
          if (s.endTime > newEnd) s.endTime = newEnd;
          if (s.startTime >= s.endTime) s.startTime = Number(Math.max(line.startTime, s.endTime - 0.05).toFixed(3));
          s.durationCs = Math.max(5, Math.round((s.endTime - s.startTime) * 100));
        }
      } else if (line.endTime > al.endTime && line.startTime < al.endTime) {
        const newStart = Number(Math.min(line.endTime - 0.15, al.endTime + 0.03).toFixed(3));
        line.startTime = newStart;
        for (const s of line.syllables) {
          if (s.startTime < newStart) s.startTime = newStart;
          if (s.endTime <= s.startTime) s.endTime = Number(Math.min(line.endTime, s.startTime + 0.05).toFixed(3));
          s.durationCs = Math.max(5, Math.round((s.endTime - s.startTime) * 100));
        }
      }
    }
    if (!severeOverlap) {
      alignedLines.push(line);
      targetAdded.push(line);
    }
  };
  const getSongFailedMask = (songKey) => {
    let m = failedMaskBySong.get(songKey);
    if (!m) {
      m = new Uint8Array(N);
      failedMaskBySong.set(songKey, m);
    }
    return m;
  };
  const buildUnconsumedRuns = (songFailed, pauseSplitSec, minWords, minDur, maxRunWords = 260) => {
    const rawRuns = [];
    let rs = -1;
    const flushRaw = (endIdx) => {
      if (rs !== -1 && endIdx - rs + 1 >= minWords && acousticWords[endIdx].endTime - acousticWords[rs].startTime >= minDur) {
        rawRuns.push({ start: rs, end: endIdx });
      }
      rs = -1;
    };
    for (let a = 0; a < N; a++) {
      if (consumedMask[a] || songFailed && songFailed[a]) {
        flushRaw(a - 1);
        continue;
      }
      if (rs === -1) {
        rs = a;
      } else if (acousticWords[a].startTime - acousticWords[a - 1].endTime >= pauseSplitSec) {
        flushRaw(a - 1);
        rs = a;
      }
    }
    flushRaw(N - 1);
    const out = [];
    for (const r of rawRuns) {
      const len = r.end - r.start + 1;
      if (len <= maxRunWords) {
        out.push(r);
        continue;
      }
      let cur = r.start;
      while (cur <= r.end) {
        if (r.end - cur + 1 <= maxRunWords) {
          out.push({ start: cur, end: r.end });
          break;
        }
        const winEnd = cur + maxRunWords - 1;
        let bestSplit = -1;
        let bestGap = 1.6;
        for (let idx = cur + Math.floor(maxRunWords * 0.6); idx <= winEnd; idx++) {
          const gap = acousticWords[idx].startTime - acousticWords[idx - 1].endTime;
          if (gap >= bestGap) {
            bestGap = gap;
            bestSplit = idx;
          }
        }
        if (bestSplit > cur) {
          out.push({ start: cur, end: bestSplit - 1 });
          cur = bestSplit;
        } else {
          out.push({ start: cur, end: winEnd });
          cur = Math.max(cur + 1, winEnd - 59);
        }
      }
    }
    return out;
  };
  const markBlockConsumed = (consumedIndices, addedLines) => {
    const sortedC = [...new Set(consumedIndices)].sort((a, b) => a - b);
    for (let ci = 0; ci < sortedC.length; ci++) {
      const curG = sortedC[ci];
      if (curG >= 0 && curG < N) consumedMask[curG] = 1;
      if (ci + 1 < sortedC.length) {
        const nextG = sortedC[ci + 1];
        const wordGap = nextG - curG - 1;
        const timeGap = acousticWords[nextG].startTime - acousticWords[curG].endTime;
        if (wordGap > 0 && wordGap <= 4 && timeGap < 2) {
          for (let g = curG + 1; g < nextG; g++) {
            consumedMask[g] = 1;
          }
        }
      }
    }
    for (const bl of addedLines) {
      const wc = Array.isArray(bl.syllables) ? bl.syllables.length : tokenizeLyricWords(bl.text || "").length;
      const lineDur = bl.endTime - bl.startTime;
      if (lineDur > Math.max(9, wc * 1.25) && Array.isArray(bl.syllables) && bl.syllables.length > 0) {
        for (const sy of bl.syllables) {
          const slo = sy.startTime - 0.08;
          const shi = sy.endTime + 0.08;
          for (let a = 0; a < N; a++) {
            if (consumedMask[a]) continue;
            const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
            if (mid >= slo && mid <= shi) consumedMask[a] = 1;
          }
        }
        continue;
      }
      const lo = bl.startTime - 0.08;
      const hi = bl.endTime + 0.08;
      for (let a = 0; a < N; a++) {
        if (consumedMask[a]) continue;
        const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
        if (mid >= lo && mid <= hi) {
          consumedMask[a] = 1;
        }
      }
    }
  };
  for (let iter = 0; iter < maxBlocks; iter++) {
    let bestHit = null;
    const defaultRuns = buildUnconsumedRuns(null, 5.5, 6, 1.4, 260);
    if (defaultRuns.length === 0) break;
    for (const song2 of catalog) {
      const songFailed2 = failedMaskBySong.get(song2.key) || null;
      const songRuns = songFailed2 ? buildUnconsumedRuns(songFailed2, 5.5, 6, 1.4, 260) : defaultRuns;
      for (const run of songRuns) {
        const seg = acousticWords.slice(run.start, run.end + 1);
        const match2 = findBestRepeatedOfficialBlock(song2.officialWords, seg, {
          minStrongWords: 6,
          minStrongRatio: 0.42,
          minMatchRatio: 0.48,
          minDur: 1.4,
          strictBoundaries: true
        });
        if (!match2) continue;
        const tieBreaker = Math.min(1.2, Math.max(0, song2.qualityBonus) * 0.25);
        const weightedScore = match2.score + tieBreaker;
        if (!bestHit || weightedScore > bestHit.weightedScore) {
          bestHit = { runStart: run.start, runEnd: run.end, song: song2, match: match2, weightedScore };
        }
      }
    }
    if (!bestHit) break;
    const { runStart: runStart2, runEnd, song, match } = bestHit;
    const songFailed = failedMaskBySong.get(song.key) || null;
    const matchGlobalStart = runStart2 + match.segStart;
    const matchGlobalEnd = runStart2 + match.segEnd;
    let padStart = matchGlobalStart;
    for (let step = 0; step < 3 && padStart > runStart2; step++) {
      const prev = padStart - 1;
      if (consumedMask[prev] || songFailed && songFailed[prev]) break;
      if (acousticWords[padStart].startTime - acousticWords[prev].endTime > 2) break;
      padStart = prev;
    }
    let padEnd = matchGlobalEnd;
    for (let step = 0; step < 3 && padEnd < runEnd; step++) {
      const next = padEnd + 1;
      if (consumedMask[next] || songFailed && songFailed[next]) break;
      if (acousticWords[next].startTime - acousticWords[padEnd].endTime > 2) break;
      padEnd = next;
    }
    const sliceStartLine = Math.max(0, match.startLine - 1);
    const sliceEndLine = Math.min(song.officialLines.length - 1, match.endLine + 1);
    const subOfficial = song.officialLines.slice(sliceStartLine, sliceEndLine + 1);
    const subAcoustic = acousticWords.slice(padStart, padEnd + 1);
    const subResult = alignOfficialSliceToAcoustic(subOfficial, subAcoustic, defaultRole, {
      minMatchRatio: 0.28,
      vocalActivity,
      isLocalSlice: true,
      isCustomLyrics: isCustomLyricsPool,
      isCloudAsr
    });
    let passesBigramCheck = false;
    if (subResult && subResult.lines.length > 0 && subResult.consumedGlobalIndices.length > 0) {
      const spanLo = Math.max(padStart, subResult.firstGlobalIdx);
      const spanHi = Math.min(padEnd, subResult.lastGlobalIdx);
      const spannedAcText = acousticWords.slice(spanLo, spanHi + 1).map((w) => w.text).join(" ");
      const subResultText = subResult.lines.map((l) => l.text).join(" ");
      const subResultWordCount = subResult.lines.reduce((acc, l) => acc + l.syllables.length, 0);
      const blockMetrics = computeLyricMatchMetrics(spannedAcText, subResultText);
      const minRequiredBigrams = subResult.lines.length >= 3 ? 3 : 2;
      const phoneticCoverage = subResult.matchedCount / Math.max(1, subResultWordCount);
      passesBigramCheck = blockMetrics.sharedBigramCount >= minRequiredBigrams && blockMetrics.unigramF1 >= 0.24 || blockMetrics.sharedBigramCount >= Math.max(1, minRequiredBigrams - 1) && blockMetrics.unigramF1 >= 0.32 && phoneticCoverage >= 0.62;
    }
    const addedBlockLines = [];
    if (subResult && passesBigramCheck && (subResult.lines.length >= 2 || subResult.consumedGlobalIndices.length >= 9) && subResult.consumedGlobalIndices.length >= 6) {
      for (const rawLine of subResult.lines) {
        appendLineWithEdgeClamp(rawLine, addedBlockLines);
      }
      if (addedBlockLines.length > 0) {
        const splitSegs = [];
        let curSeg = [];
        for (const bl of addedBlockLines) {
          if (curSeg.length > 0 && bl.startTime - curSeg[curSeg.length - 1].endTime >= 4.5) {
            splitSegs.push(curSeg);
            curSeg = [];
          }
          curSeg.push(bl);
        }
        if (curSeg.length > 0) splitSegs.push(curSeg);
        const keptIndices = subResult.consumedGlobalIndices.filter((g) => {
          const w = acousticWords[g];
          if (!w) return false;
          const mid = (w.startTime + w.endTime) * 0.5;
          return splitSegs.some(
            (seg) => mid >= seg[0].startTime - 0.12 && mid <= seg[seg.length - 1].endTime + 0.12
          );
        });
        markBlockConsumed(keptIndices, addedBlockLines);
        const absStartLine = subResult.firstKeptOfficialLineIdx < Number.MAX_SAFE_INTEGER ? sliceStartLine + subResult.firstKeptOfficialLineIdx : match.startLine;
        const absEndLine = subResult.lastKeptOfficialLineIdx >= 0 ? sliceStartLine + subResult.lastKeptOfficialLineIdx : match.endLine;
        for (let sIdx = 0; sIdx < splitSegs.length; sIdx++) {
          const segLines = splitSegs[sIdx];
          const segStartLine = sIdx === 0 ? absStartLine : Math.max(absStartLine, absEndLine - segLines.length + 1);
          const segEndLine = sIdx === splitSegs.length - 1 ? absEndLine : Math.min(absEndLine, absStartLine + segLines.length - 1);
          committedBlocks.push({
            song,
            absStartLine: segStartLine,
            absEndLine: segEndLine,
            startTime: segLines[0].startTime,
            endTime: segLines[segLines.length - 1].endTime,
            isGenderSwapped: subResult.isGenderSwappedCover
          });
          rawSegments.push({
            trackName: song.trackName,
            artistName: song.artistName,
            source: song.source,
            startTime: segLines[0].startTime,
            endTime: segLines[segLines.length - 1].endTime,
            lineCount: segLines.length,
            isGenderSwapped: subResult.isGenderSwappedCover
          });
        }
        continue;
      }
    }
    const failMask = getSongFailedMask(song.key);
    for (let g = matchGlobalStart; g <= matchGlobalEnd; g++) {
      failMask[g] = 1;
    }
  }
  const recoverySongs = isCustomLyricsPool ? catalog : [...new Map(committedBlocks.map((b) => [b.song.key, b.song])).values()];
  if (recoverySongs.length > 0) {
    const recoveryFailedBySong = /* @__PURE__ */ new Map();
    const getRecFailMask = (key) => {
      let m = recoveryFailedBySong.get(key);
      if (!m) {
        m = new Uint8Array(N);
        recoveryFailedBySong.set(key, m);
      }
      return m;
    };
    for (let recIter = 0; recIter < Math.min(16, maxBlocks); recIter++) {
      let bestRec = null;
      const defaultRecRuns = buildUnconsumedRuns(null, 4.5, 5, 1.2, 220);
      if (defaultRecRuns.length === 0) break;
      for (const song2 of recoverySongs) {
        const songRecFail2 = recoveryFailedBySong.get(song2.key) || null;
        const songRuns = songRecFail2 ? buildUnconsumedRuns(songRecFail2, 4.5, 5, 1.2, 220) : defaultRecRuns;
        for (const run of songRuns) {
          const seg = acousticWords.slice(run.start, run.end + 1);
          const match2 = findBestRepeatedOfficialBlock(song2.officialWords, seg, {
            minStrongWords: 4,
            minStrongRatio: 0.3,
            minMatchRatio: 0.42,
            minDur: 1.2,
            minConsecutivePairs: 1,
            strictBoundaries: false,
            allowSingleLine: false
          });
          if (!match2) continue;
          const tieBreaker = Math.min(1, Math.max(0, song2.qualityBonus) * 0.2);
          const weightedScore = match2.score + tieBreaker;
          if (!bestRec || weightedScore > bestRec.weightedScore) {
            bestRec = { runStart: run.start, runEnd: run.end, song: song2, match: match2, weightedScore };
          }
        }
      }
      if (!bestRec) break;
      const { runStart: runStart2, runEnd, song, match } = bestRec;
      const songRecFail = recoveryFailedBySong.get(song.key) || null;
      const matchGlobalStart = runStart2 + match.segStart;
      const matchGlobalEnd = runStart2 + match.segEnd;
      let padStart = matchGlobalStart;
      for (let step = 0; step < 3 && padStart > runStart2; step++) {
        const prev = padStart - 1;
        if (consumedMask[prev] || songRecFail && songRecFail[prev]) break;
        if (acousticWords[padStart].startTime - acousticWords[prev].endTime > 2) break;
        padStart = prev;
      }
      let padEnd = matchGlobalEnd;
      for (let step = 0; step < 3 && padEnd < runEnd; step++) {
        const next = padEnd + 1;
        if (consumedMask[next] || songRecFail && songRecFail[next]) break;
        if (acousticWords[next].startTime - acousticWords[padEnd].endTime > 2) break;
        padEnd = next;
      }
      const sliceStartLine = Math.max(0, match.startLine - 1);
      const sliceEndLine = Math.min(song.officialLines.length - 1, match.endLine + 1);
      const subOfficial = song.officialLines.slice(sliceStartLine, sliceEndLine + 1);
      const subAcoustic = acousticWords.slice(padStart, padEnd + 1);
      const subResult = alignOfficialSliceToAcoustic(subOfficial, subAcoustic, defaultRole, {
        minMatchRatio: isMultiSongCustom || isCloudAsr ? 0.28 : 0.24,
        vocalActivity,
        isLocalSlice: true,
        isCustomLyrics: isCustomLyricsPool,
        isCloudAsr,
        allowPhoneticBoundary: !isMultiSongCustom && !isCloudAsr
      });
      let passesPhoneticGate = false;
      if (subResult && subResult.lines.length > 0 && subResult.consumedGlobalIndices.length >= 5) {
        const spanLo = Math.max(padStart, subResult.firstGlobalIdx);
        const spanHi = Math.min(padEnd, subResult.lastGlobalIdx);
        const spannedAcCount = Math.max(1, spanHi - spanLo + 1);
        const spannedAcText = acousticWords.slice(spanLo, spanHi + 1).map((w) => w.text).join(" ");
        const subResultText = subResult.lines.map((l) => l.text).join(" ");
        const subResultWordCount = subResult.lines.reduce((acc, l) => acc + l.syllables.length, 0);
        const blockMetrics = computeLyricMatchMetrics(spannedAcText, subResultText);
        const phoneticCoverage = subResult.matchedCount / Math.max(1, subResultWordCount);
        const acCoverage = subResult.consumedGlobalIndices.length / spannedAcCount;
        if (isMultiSongCustom || isCloudAsr) {
          passesPhoneticGate = subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 2 && blockMetrics.unigramF1 >= 0.26 && phoneticCoverage >= 0.42 || subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 1 && blockMetrics.unigramF1 >= 0.34 && phoneticCoverage >= 0.52 && acCoverage >= 0.45 || subResult.lines.length === 1 && blockMetrics.sharedBigramCount >= 2 && blockMetrics.unigramF1 >= 0.45 && phoneticCoverage >= 0.65;
        } else {
          passesPhoneticGate = subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 2 && phoneticCoverage >= 0.38 || subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 1 && blockMetrics.unigramF1 >= 0.3 && phoneticCoverage >= 0.48 || subResult.lines.length === 1 && blockMetrics.sharedBigramCount >= 2 && blockMetrics.unigramF1 >= 0.45 && phoneticCoverage >= 0.65 || isCustomLyricsPool && subResult.lines.length >= 2 && subResult.matchedCount >= 6 && blockMetrics.unigramF1 >= 0.32 && phoneticCoverage >= 0.56 && acCoverage >= 0.5;
        }
      }
      const addedRecLines = [];
      if (subResult && passesPhoneticGate && (subResult.lines.length >= 2 || subResult.consumedGlobalIndices.length >= 6)) {
        for (const rawLine of subResult.lines) {
          appendLineWithEdgeClamp(rawLine, addedRecLines);
        }
        if (addedRecLines.length > 0) {
          const splitSegs = [];
          let curSeg = [];
          for (const bl of addedRecLines) {
            if (curSeg.length > 0 && bl.startTime - curSeg[curSeg.length - 1].endTime >= 4.5) {
              splitSegs.push(curSeg);
              curSeg = [];
            }
            curSeg.push(bl);
          }
          if (curSeg.length > 0) splitSegs.push(curSeg);
          const keptIndices = subResult.consumedGlobalIndices.filter((g) => {
            const w = acousticWords[g];
            if (!w) return false;
            const mid = (w.startTime + w.endTime) * 0.5;
            return splitSegs.some(
              (seg) => mid >= seg[0].startTime - 0.12 && mid <= seg[seg.length - 1].endTime + 0.12
            );
          });
          markBlockConsumed(keptIndices, addedRecLines);
          const absStartLine = subResult.firstKeptOfficialLineIdx < Number.MAX_SAFE_INTEGER ? sliceStartLine + subResult.firstKeptOfficialLineIdx : match.startLine;
          const absEndLine = subResult.lastKeptOfficialLineIdx >= 0 ? sliceStartLine + subResult.lastKeptOfficialLineIdx : match.endLine;
          for (let sIdx = 0; sIdx < splitSegs.length; sIdx++) {
            const segLines = splitSegs[sIdx];
            const segStartLine = sIdx === 0 ? absStartLine : Math.max(absStartLine, absEndLine - segLines.length + 1);
            const segEndLine = sIdx === splitSegs.length - 1 ? absEndLine : Math.min(absEndLine, absStartLine + segLines.length - 1);
            committedBlocks.push({
              song,
              absStartLine: segStartLine,
              absEndLine: segEndLine,
              startTime: segLines[0].startTime,
              endTime: segLines[segLines.length - 1].endTime,
              isGenderSwapped: subResult.isGenderSwappedCover
            });
            rawSegments.push({
              trackName: song.trackName,
              artistName: song.artistName,
              source: song.source,
              startTime: segLines[0].startTime,
              endTime: segLines[segLines.length - 1].endTime,
              lineCount: segLines.length,
              isGenderSwapped: subResult.isGenderSwappedCover
            });
          }
          continue;
        }
      }
      const failMask = getRecFailMask(song.key);
      for (let g = matchGlobalStart; g <= matchGlobalEnd; g++) {
        failMask[g] = 1;
      }
    }
  }
  if (committedBlocks.length > 0) {
    for (let extIter = 0; extIter < 12; extIter++) {
      let extendedAny = false;
      committedBlocks.sort((a, b) => a.startTime - b.startTime);
      const shortRuns = buildUnconsumedRuns(null, 3, 3, 0.8, 30);
      if (shortRuns.length === 0) break;
      for (const run of shortRuns) {
        const runLen = run.end - run.start + 1;
        if (runLen > 24) continue;
        const runSt = acousticWords[run.start].startTime;
        const runEt = acousticWords[run.end].endTime;
        const runWords = acousticWords.slice(run.start, run.end + 1);
        const runText = runWords.map((w) => w.text).join(" ");
        let prevBlk = null;
        let nextBlk = null;
        for (const blk of committedBlocks) {
          if (blk.endTime <= runSt + 0.35) prevBlk = blk;
          else if (!nextBlk && blk.startTime >= runEt - 0.35) nextBlk = blk;
        }
        const candidateAnchors = [];
        if (prevBlk && runSt - prevBlk.endTime <= 9 && prevBlk.absEndLine + 1 < prevBlk.song.officialLines.length) {
          candidateAnchors.push({
            blk: prevBlk,
            candStart: prevBlk.absEndLine + 1,
            candEnd: Math.min(prevBlk.song.officialLines.length - 1, prevBlk.absEndLine + 4),
            direction: "after"
          });
        }
        if (nextBlk && nextBlk.startTime - runEt <= 9 && nextBlk.absStartLine > 0) {
          candidateAnchors.push({
            blk: nextBlk,
            candStart: Math.max(0, nextBlk.absStartLine - 4),
            candEnd: nextBlk.absStartLine - 1,
            direction: "before"
          });
        }
        let bestAnchorPick = null;
        for (const anchor of candidateAnchors) {
          const sliceLines = anchor.blk.song.officialLines.slice(anchor.candStart, anchor.candEnd + 1);
          if (sliceLines.length === 0) continue;
          const subRes = alignOfficialSliceToAcoustic(sliceLines, runWords, defaultRole, {
            minMatchRatio: isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr ? 0.3 : 0.45,
            inheritedGenderSwap: anchor.blk.isGenderSwapped,
            vocalActivity,
            isLocalSlice: true,
            isCustomLyrics: isCustomLyricsPool,
            isCloudAsr,
            allowPhoneticBoundary: isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr
          });
          let acceptedLines = [];
          let acceptedIndices = [];
          let acceptedFirstLine = 0;
          let acceptedLastLine = 0;
          let anchorScore = 0;
          if (subRes && subRes.lines.length > 0) {
            const subText = subRes.lines.map((l) => l.text).join(" ");
            const subWordCount = subRes.lines.reduce((acc, l) => acc + l.syllables.length, 0);
            const metrics = computeLyricMatchMetrics(runText, subText);
            const phoneticRatio = subRes.matchedCount / Math.max(1, Math.min(runLen, subWordCount));
            const passesContinuity = isMultiSongCustom || isCloudAsr
              ? subRes.matchedCount >= Math.min(3, runLen) && metrics.unigramMinOverlap >= 0.48 && (metrics.sharedBigramCount >= 1 || phoneticRatio >= 0.72 && metrics.unigramMinOverlap >= 0.55)
              : subRes.matchedCount >= Math.min(3, runLen) && metrics.unigramMinOverlap >= 0.45 && (metrics.sharedBigramCount >= 1 || phoneticRatio >= 0.65) || isCustomLyricsPool && !looksLikePureDjStutter(runWords) && subRes.matchedCount >= Math.min(3, runLen) && phoneticRatio >= 0.5 && (metrics.sharedBigramCount >= 1 || metrics.unigramMinOverlap >= 0.42);
            if (passesContinuity) {
              acceptedLines = subRes.lines;
              acceptedIndices = subRes.consumedGlobalIndices;
              acceptedFirstLine = subRes.firstKeptOfficialLineIdx < Number.MAX_SAFE_INTEGER ? subRes.firstKeptOfficialLineIdx : 0;
              acceptedLastLine = Math.max(0, subRes.lastKeptOfficialLineIdx);
              anchorScore = 10 + metrics.sharedBigramCount * 3 + phoneticRatio * 4 + metrics.unigramMinOverlap * 2;
            }
          }
          if (acceptedLines.length === 0 && isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr && !looksLikePureDjStutter(runWords)) {
            const gapToBlk = anchor.direction === "after" ? runSt - anchor.blk.endTime : anchor.blk.startTime - runEt;
            const runDur = runEt - runSt;
            const adjLineIdx = anchor.direction === "after" ? anchor.candStart : anchor.candEnd;
            const adjLine = anchor.blk.song.officialLines[adjLineIdx];
            const adjToks = adjLine ? tokenizeLyricWords(adjLine.text) : [];
            const runNorms = runWords.map((w) => normalizeVi(w.text)).filter(Boolean);
            const uniqRatio = new Set(runNorms).size / Math.max(1, runNorms.length);
            const activeRatio = vocalActivity ? vocalActivity.getActiveRatio(runSt, runEt) : 1;
            if (adjLine && adjToks.length >= 3 && gapToBlk <= 2.2 && uniqRatio >= 0.65 && activeRatio >= 0.45 && runDur >= Math.max(0.85, adjToks.length * 0.16) && Math.abs(adjToks.length - runLen) <= 3) {
              let phoneticHits = 0;
              let strongHits = 0;
              let sumBestSim = 0;
              for (const ot of adjToks) {
                let bestS = 0;
                for (const rw of runWords) {
                  const s = viSyllableSim(ot, rw.text);
                  if (s > bestS) bestS = s;
                }
                sumBestSim += bestS;
                if (bestS >= 0.55) phoneticHits++;
                if (bestS >= 0.72) strongHits++;
              }
              if (strongHits >= Math.max(2, Math.ceil(adjToks.length * 0.45)) && phoneticHits >= Math.ceil(adjToks.length * 0.6) && sumBestSim / adjToks.length >= 0.62) {
                const spanStart = Math.max(
                  anchor.direction === "after" ? anchor.blk.endTime + 0.04 : 0,
                  runSt
                );
                const spanEnd = Math.min(
                  anchor.direction === "before" ? anchor.blk.startTime - 0.04 : runEt,
                  runEt
                );
                if (spanEnd - spanStart >= 0.8) {
                  const step = (spanEnd - spanStart) / adjToks.length;
                  const sylls = adjToks.map((tok, idx) => {
                    const st = Number((spanStart + idx * step).toFixed(3));
                    const et = Number(Math.max(st + 0.06, spanStart + (idx + 1) * step).toFixed(3));
                    return {
                      text: tok,
                      startTime: st,
                      endTime: et,
                      durationCs: Math.max(6, Math.round((et - st) * 100))
                    };
                  });
                  acceptedLines = [
                    {
                      lineIndex: alignedLines.length + 1,
                      role: runWords[0]?.role || defaultRole,
                      text: sylls.map((s) => s.text).join(" "),
                      startTime: sylls[0].startTime,
                      endTime: sylls[sylls.length - 1].endTime,
                      syllables: sylls
                    }
                  ];
                  acceptedIndices = runWords.map((w) => w.globalIdx);
                  acceptedFirstLine = adjLineIdx - anchor.candStart;
                  acceptedLastLine = adjLineIdx - anchor.candStart;
                  anchorScore = sumBestSim / adjToks.length * 4 + strongHits * 1.5 + phoneticHits * 0.5;
                }
              }
            }
          }
          if (acceptedLines.length > 0 && (!bestAnchorPick || anchorScore > bestAnchorPick.score)) {
            bestAnchorPick = {
              anchor,
              lines: acceptedLines,
              indices: acceptedIndices,
              firstLine: acceptedFirstLine,
              lastLine: acceptedLastLine,
              score: anchorScore
            };
          }
        }
        if (bestAnchorPick) {
          const { anchor, lines: acceptedLines, indices: acceptedIndices, firstLine: acceptedFirstLine, lastLine: acceptedLastLine } = bestAnchorPick;
          const added = [];
          for (const line of acceptedLines) {
            const overlaps = alignedLines.some(
              (al) => Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime) > 0.2
            );
            if (!overlaps) {
              alignedLines.push(line);
              added.push(line);
            }
          }
          if (added.length > 0) {
            markBlockConsumed(acceptedIndices, added);
            if (anchor.direction === "after") {
              anchor.blk.absEndLine = Math.max(anchor.blk.absEndLine, anchor.candStart + acceptedLastLine);
              anchor.blk.endTime = Math.max(anchor.blk.endTime, added[added.length - 1].endTime);
            } else {
              anchor.blk.absStartLine = Math.min(anchor.blk.absStartLine, anchor.candStart + acceptedFirstLine);
              anchor.blk.startTime = Math.min(anchor.blk.startTime, added[0].startTime);
            }
            rawSegments.push({
              trackName: anchor.blk.song.trackName,
              artistName: anchor.blk.song.artistName,
              source: anchor.blk.song.source,
              startTime: added[0].startTime,
              endTime: added[added.length - 1].endTime,
              lineCount: added.length,
              isGenderSwapped: anchor.blk.isGenderSwapped
            });
            extendedAny = true;
          }
        }
        if (extendedAny) break;
      }
      if (!extendedAny) break;
    }
  }
  if (committedBlocks.length > 0) {
    const matchedSongMap = /* @__PURE__ */ new Map();
    for (const blk of committedBlocks) {
      const prev = matchedSongMap.get(blk.song.key);
      if (!prev) {
        matchedSongMap.set(blk.song.key, { song: blk.song, isGenderSwapped: blk.isGenderSwapped });
      } else {
        prev.isGenderSwapped = prev.isGenderSwapped || blk.isGenderSwapped;
      }
    }
    const hookRuns = buildUnconsumedRuns(null, 2.2, 4, 0.9, 14);
    for (const run of hookRuns) {
      const runLen = run.end - run.start + 1;
      if (runLen < 4 || runLen > 12) continue;
      const runWords = acousticWords.slice(run.start, run.end + 1);
      const runText = runWords.map((w) => w.text).join(" ");
      let bestHook = null;
      for (const { song, isGenderSwapped } of matchedSongMap.values()) {
        for (const ol of song.officialLines) {
          const fullWords = tokenizeLyricWords(ol.text);
          if (fullWords.length < 4) continue;
          const candVariants = [];
          const pushVar = (txt) => {
            const clean = String(txt || "").replace(/[,;]+$/, "").trim();
            if (clean && !candVariants.includes(clean)) candVariants.push(clean);
          };
          if (fullWords.length <= 12 && Math.abs(fullWords.length - runLen) <= 2) {
            pushVar(ol.text);
          } else if (fullWords.length > runLen + 1 && runLen >= 4 && runLen <= 8) {
            pushVar(fullWords.slice(0, runLen).join(" "));
          }
          if (fullWords.length > 7) {
            const splitRanges = computeSemanticSplitRanges(fullWords.map((w) => ({ text: w })), 7);
            for (const [a, b] of splitRanges) {
              if (b - a >= 3 && Math.abs((b - a) - runLen) <= 2) {
                pushVar(fullWords.slice(a, b).join(" "));
              }
            }
          }
          for (const candText of candVariants) {
            const candWords = tokenizeLyricWords(candText);
            const quickMetrics = computeLyricMatchMetrics(runText, candText);
            const minUniF1 = isCustomLyricsPool && !isCloudAsr ? 0.48 : 0.55;
            if (quickMetrics.sharedBigramCount < 2 || quickMetrics.unigramF1 < minUniF1) continue;
            const subRes = alignOfficialSliceToAcoustic(
              [{ startTime: null, text: candText }],
              runWords,
              defaultRole,
              {
                minMatchRatio: isCustomLyricsPool && !isCloudAsr ? 0.52 : 0.65,
                inheritedGenderSwap: isGenderSwapped,
                isLocalSlice: true
              }
            );
            if (!subRes || subRes.lines.length !== 1) continue;
            const cov = subRes.matchedCount / Math.max(candWords.length, runLen);
            const minCov = isCustomLyricsPool && !isCloudAsr ? 0.54 : 0.75;
            if (cov < minCov) continue;
            const score = quickMetrics.bigramF1 * 2 + quickMetrics.unigramF1 + cov;
            if (!bestHook || score > bestHook.score) {
              bestHook = {
                song,
                isGenderSwapped,
                lines: subRes.lines,
                consumedGlobalIndices: subRes.consumedGlobalIndices,
                score
              };
            }
          }
        }
      }
      if (bestHook) {
        const line = bestHook.lines[0];
        const overlaps = alignedLines.some(
          (al) => Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime) > 0.2
        );
        if (!overlaps) {
          alignedLines.push(line);
          markBlockConsumed(bestHook.consumedGlobalIndices, [line]);
          if (bestHook.song) {
            rawSegments.push({
              trackName: bestHook.song.trackName,
              artistName: bestHook.song.artistName,
              source: bestHook.song.source,
              startTime: line.startTime,
              endTime: line.endTime,
              lineCount: 1,
              isGenderSwapped: bestHook.isGenderSwapped
            });
          }
        }
      }
    }
  }
  let consumedWordCount = 0;
  for (let a = 0; a < N; a++) {
    if (consumedMask[a]) consumedWordCount++;
  }
  if (alignedLines.length === 0) {
    return {
      lines: whisperLines,
      matchedLines: [],
      segments: [],
      consumedWordCount: 0,
      totalWordCount: N,
      consumedMask
    };
  }
  rawSegments.sort((a, b) => a.startTime - b.startTime);
  const mergedSegments = [];
  for (const seg of rawSegments) {
    const prev = mergedSegments[mergedSegments.length - 1];
    if (prev && normalizeVi(prev.trackName) === normalizeVi(seg.trackName) && seg.startTime - prev.endTime <= 10) {
      prev.endTime = Math.max(prev.endTime, seg.endTime);
      prev.lineCount += seg.lineCount;
      prev.isGenderSwapped = prev.isGenderSwapped || seg.isGenderSwapped;
    } else {
      mergedSegments.push({ ...seg });
    }
  }
  if (markSongStartSignal && mergedSegments.length > 0) {
    const chronoOfficial = [...alignedLines].sort((a, b) => a.startTime - b.startTime);
    for (const seg of mergedSegments) {
      if (seg.lineCount < 2) continue;
      const openIdx = chronoOfficial.findIndex((l) => Math.abs(l.startTime - seg.startTime) < 0.05);
      if (openIdx < 0) continue;
      const opening = chronoOfficial[openIdx];
      const prevLine = openIdx > 0 ? chronoOfficial[openIdx - 1] : null;
      const hasRealIntro = prevLine === null && opening.startTime >= 3;
      const hasRealBreak = prevLine !== null && opening.startTime - prevLine.endTime >= 5.5;
      if (hasRealIntro || hasRealBreak) {
        opening.forceSignal = true;
      }
    }
  }
  const officialSnapshot = [...alignedLines].sort((a, b) => a.startTime - b.startTime).map((l, idx) => ({ ...l, lineIndex: idx + 1, syllables: l.syllables.map((s) => ({ ...s })) }));
  const matchedRangeStart = officialSnapshot.reduce((mn, l) => Math.min(mn, l.startTime), Infinity);
  const matchedRangeEnd = officialSnapshot.reduce((mx, l) => Math.max(mx, l.endTime), 0);
  const isMashupDjStutterOrDropChop = (sub, runTotalWords) => {
    const norms = sub.map((w) => normalizeVi(w.text)).filter(Boolean);
    if (norms.length === 0) return true;
    if (hasConsecutiveWordStutter(norms)) return true;
    const uniq = new Set(norms);
    if (norms.length <= 7 && uniq.size / norms.length <= 0.58) return true;
    if (norms.length >= 4 && norms.length <= 9) {
      const seenBigrams = /* @__PURE__ */ new Set();
      for (let k = 1; k < norms.length; k++) {
        const bg = `${norms[k - 1]} ${norms[k]}`;
        if (seenBigrams.has(bg)) return true;
        seenBigrams.add(bg);
      }
    }
    const st = sub[0].startTime;
    const et = sub[sub.length - 1].endTime;
    const { prevLine, nextLine } = findNearestBoundingLines(officialSnapshot, st, et);
    if (hasDjTailEcho(uniq, prevLine, st, norms.length)) return true;
    if (nextLine && norms.length <= 8 && nextLine.startTime - et <= 3) {
      const nextHead = tokenizeLyricWords(nextLine.text).slice(0, 5);
      let leadHits = 0;
      for (const u of uniq) {
        if (nextHead.some((nh) => viSyllableSim(u, nh) >= 0.68)) {
          leadHits++;
        }
      }
      if (leadHits / Math.max(1, uniq.size) >= 0.5) return true;
    }
    if (isIsolatedShortVocalChop(norms.length, runTotalWords, prevLine, nextLine, st, et, false)) {
      return true;
    }
    return false;
  };
  const catalogIsPredominantlyVi = catalog.length > 0 && catalog.every((c) => isVietnameseText(c.officialLines.map((l) => l.text).join(" ")));
  const catalogAsciiTokens = /* @__PURE__ */ new Set();
  if (catalogIsPredominantlyVi) {
    for (const c of catalog) {
      for (const ln of c.officialLines || []) {
        const ms = String(ln.text || "").toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g);
        if (ms) {
          for (const tk of ms) catalogAsciiTokens.add(tk);
        }
      }
    }
  }
  const EN_HALLUCINATION_WORDS = /* @__PURE__ */ new Set([
    "you", "can", "have", "i'm", "im", "don't", "dont", "it's", "its", "thank", "thanks",
    "okay", "ok", "sorry", "good", "funny", "the", "and", "for", "with", "this", "that",
    "are", "was", "were", "all", "night", "like", "what", "just", "know", "please",
    "subscribe", "watching", "think", "feel", "want", "need", "your", "here", "there",
    "we're", "you're", "can't", "won't", "really", "case", "bad", "if", "not", "been",
    "because", "something", "nothing", "very", "much", "about", "would", "could", "should",
    "they", "them", "their", "when", "where", "from", "into", "going", "actually", "alright"
  ]);
  const VI_DIAC_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
  const EN_PHONOTACTICS_RE = /[fjzw]|['’][a-z]+|(?:ll|ss|tt|rr|ck|sh|wh)/i;
  const isEnglishHallucinationOnViPool = (text) => {
    if (!catalogIsPredominantlyVi || isCloudAsr) return false;
    const t = String(text || "").trim();
    if (!t) return false;
    const rawToks = t.split(/\s+/).map((w) => w.replace(/^[^a-zA-Z\u00C0-\u1EF9']+|[^a-zA-Z\u00C0-\u1EF9']+$/g, "")).filter(Boolean);
    if (rawToks.length < 2) return false;
    let enHits = 0;
    let hasContraction = false;
    for (const w of rawToks) {
      if (VI_DIAC_RE.test(w)) continue;
      const low = w.toLowerCase().replace(/’/g, "'");
      if (catalogAsciiTokens.has(low)) continue;
      if (EN_HALLUCINATION_WORDS.has(low) || (low.length >= 3 && EN_PHONOTACTICS_RE.test(low))) {
        enHits++;
        if (low.includes("'")) hasContraction = true;
      }
    }
    return enHits >= 3 || (enHits >= 2 && (hasContraction || enHits / rawToks.length >= 0.35));
  };
  const flushExtraRun = (startIdx, endIdx) => {
    const slice = acousticWords.slice(startIdx, endIdx + 1);
    const strictSingleCustom = isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr;
    const minExtraWords = strictSingleCustom ? 10 : 4;
    const minExtraDur = strictSingleCustom ? 3.2 : 1.05;
    if (slice.length < minExtraWords) return;
    const runDur = slice[slice.length - 1].endTime - slice[0].startTime;
    if (runDur < minExtraDur) return;
    if (looksLikePureDjStutter(slice)) return;
    if (isCustomLyricsPool) {
      const allNorms = slice.map((w) => normalizeVi(w.text)).filter(Boolean);
      const uniqRatio = new Set(allNorms).size / Math.max(1, allNorms.length);
      if (uniqRatio < (isCloudAsr ? 0.52 : 0.62)) return;
    }
    const joined = slice.map((w) => w.text).join(" ");
    if (WHISPER_HALLUCINATION_RE.test(joined)) return;
    if (isEnglishHallucinationOnViPool(joined)) return;
    if (slice[slice.length - 1].endTime < matchedRangeStart - 25) return;
    if (slice[0].startTime > matchedRangeEnd + 35) return;
    if (slice.length <= 14) {
      const runSt = slice[0].startTime;
      const runEt = slice[slice.length - 1].endTime;
      const { prevLine, nextLine } = findNearestBoundingLines(officialSnapshot, runSt, runEt);
      const prevGap = prevLine ? runSt - prevLine.endTime : 999;
      const nextGap = nextLine ? nextLine.startTime - runEt : 999;
      if (prevGap >= 6 && nextGap >= 6) {
        const norms = slice.map((w) => normalizeVi(w.text)).filter(Boolean);
        const wordFreq = /* @__PURE__ */ new Map();
        const bigramFreq = /* @__PURE__ */ new Map();
        let maxWordFreq = 0;
        let maxBigramFreq = 0;
        for (let k = 0; k < norms.length; k++) {
          const c = (wordFreq.get(norms[k]) || 0) + 1;
          wordFreq.set(norms[k], c);
          if (c > maxWordFreq) maxWordFreq = c;
          if (k > 0) {
            const bg = `${norms[k - 1]} ${norms[k]}`;
            const bc = (bigramFreq.get(bg) || 0) + 1;
            bigramFreq.set(bg, bc);
            if (bc > maxBigramFreq) maxBigramFreq = bc;
          }
        }
        const uniqRatio = wordFreq.size / Math.max(1, norms.length);
        if (uniqRatio <= 0.62 || maxWordFreq >= 3 || maxBigramFreq >= 2) {
          return;
        }
      }
    }
    const subLines = splitAcousticRunIntoSubLines(slice, 0.85, 7);
    for (const sub of subLines) {
      if (sub.length < 2 || looksLikePureDjStutter(sub)) continue;
      if (isWhisperHyphenOrVocalizationGibberish(sub)) continue;
      if (isEnglishHallucinationOnViPool(sub.map((w) => w.text).join(" "))) continue;
      if (isMashupDjStutterOrDropChop(sub, slice.length)) continue;
      const st = sub[0].startTime;
      const et = sub[sub.length - 1].endTime;
      const subDur = Math.max(0.1, et - st);
      const overlaps = alignedLines.some((al) => {
        const ov = Math.min(al.endTime, et) - Math.max(al.startTime, st);
        return ov > 0.15 || ov / subDur > 0.25;
      });
      if (overlaps) continue;
      const extraBuilt = buildAcousticSyllableLine(sub, defaultRole, alignedLines.length + 1);
      if (extraBuilt.syllables.length >= 2) {
        extraBuilt._isWhisperFallback = true;
        if (isCloudAsr) extraBuilt._fromCloudAsr = true;
        alignedLines.push(extraBuilt);
      }
    }
  };
  let runStart = -1;
  if (includeUnmatchedFallback) {
    for (let a = 0; a < N; a++) {
      if (!consumedMask[a]) {
        if (runStart === -1) {
          runStart = a;
        } else if (acousticWords[a].startTime - acousticWords[a - 1].endTime >= 3) {
          flushExtraRun(runStart, a - 1);
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, N - 1);
    }
  }
  alignedLines.sort((a, b) => a.startTime - b.startTime);
  alignedLines.forEach((l, idx) => {
    l.lineIndex = idx + 1;
  });
  return {
    lines: alignedLines,
    matchedLines: officialSnapshot,
    segments: mergedSegments,
    consumedWordCount,
    totalWordCount: N,
    consumedMask
  };
}

export {
  YT_DISCOVERY_NOISE_TITLE_RE,
  alignMashupWithWhisper,
  discoverSongsForUnmatchedSegments,
  extractInteriorPhrasesFromSegment,
  extractSongTitlesFromYouTubeResults,
  isCandidateValidForLocalSegment,
  prepareUniqueSongCatalog,
  searchYouTubeTitlesByLyricPhrase,
  segmentUnmatchedVocalRuns
};
