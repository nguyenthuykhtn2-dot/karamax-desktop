// BYOK Region & Full-Song Self-Verify + Automatic Hole Re-Listen Helper (v1.5.0)
// Pure client-local module (zero server/brain imports!):
// - Rescues wet vocals when neural de-reverb erases filtered/heavy-reverb passages.
// - Applies dynamic audio conditioning (highpass + lowpass + dynaudnorm) on quiet/missed spans.
// - Verifies word coverage against real vocal activity and retries uncovered holes (max 2 rounds).

import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { alignVocalsWithGeminiAudio, rescueVocalHolesWithGemini, resolveActiveGeminiModel } from "./geminiAudioAligner.mjs";
import { ensureFfmpegPath, extractSingleVocalActivityMap, extractVocalActivityMap } from "./media.mjs";
import { normalizeLyricsTimestamps, splitLongLyricLines, tokenizeLyricWords } from "./subtitles.mjs";
import { inferCloudAsrLanguageCode, resolveElevenLabsModel, transcribeWithElevenLabsScribe } from "#runtime/parallelPipeline.mjs";

function resolveBestVocalForWindow(targetAudio, rStart, rEnd) {
  try {
    const baseLower = path.basename(targetAudio || "").toLowerCase();
    if (!baseLower.startsWith("vocals_dry.")) return targetAudio;
    const dir = path.dirname(targetAudio);
    const ext = path.extname(targetAudio);
    for (const candExt of [ext, ".wav", ".flac"]) {
      const sibWet = path.join(dir, `vocals${candExt}`);
      if (sibWet !== targetAudio && fs.existsSync(sibWet)) {
        const dryVa = extractSingleVocalActivityMap(targetAudio, 0.05);
        const wetVa = extractSingleVocalActivityMap(sibWet, 0.05);
        if (dryVa && wetVa) {
          const drySec = dryVa.getActiveSeconds(rStart, rEnd);
          const wetSec = wetVa.getActiveSeconds(rStart, rEnd);
          const dryRms = typeof dryVa.getMeanRms === "function" ? dryVa.getMeanRms(rStart, rEnd) : 0;
          const wetRms = typeof wetVa.getMeanRms === "function" ? wetVa.getMeanRms(rStart, rEnd) : 0;
          if ((wetRms >= 0.024 && dryRms < wetRms * 0.48) || (wetSec >= 0.3 && drySec < wetSec * 0.55)) {
            return sibWet;
          }
        }
        break;
      }
    }
  } catch {}
  return targetAudio;
}

function sliceWavClip(audioPath, tempDir, clipStart, clipDur, { boostClarity = false } = {}) {
  return new Promise((resolve, reject) => {
    const ffmpegBin = ensureFfmpegPath() || "ffmpeg";
    const outPath = path.join(tempDir, `byok_clip_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.wav`);
    const args = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-ss", Math.max(0, clipStart).toFixed(3),
      "-i", audioPath,
      "-t", Math.max(0.4, clipDur).toFixed(3)
    ];
    if (boostClarity) {
      args.push("-af", "highpass=f=85,lowpass=f=9500,dynaudnorm=f=150:g=15:m=8:p=0.9");
    }
    args.push("-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", outPath);
    const proc = spawn(ffmpegBin, args, { windowsHide: true });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 512) {
        resolve(outPath);
      } else {
        try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch {}
        reject(new Error(`Không thể cắt đoạn âm thanh BYOK (FFmpeg exit ${code}).`));
      }
    });
  });
}

function extractShiftedWords(rawLines, offsetSec, minBound, maxBound, vaCheck, defaultRole) {
  const words = [];
  for (const ln of Array.isArray(rawLines) ? rawLines : []) {
    const txt = String(ln?.text || "").trim();
    if (!txt) continue;
    const role = (typeof ln?.role === "string" && ln.role.trim() && ln.role.trim() !== "[Default]") ? ln.role.trim() : defaultRole;
    const rawSylls = Array.isArray(ln.syllables) && ln.syllables.length > 0
      ? ln.syllables
      : tokenizeLyricWords(txt).map((w, idx, arr) => {
          const lSt = Number(ln.startTime) || 0;
          const lEt = Math.max(lSt + 0.2, Number(ln.endTime) || lSt + 1.2);
          const step = (lEt - lSt) / Math.max(1, arr.length);
          return { text: w, startTime: lSt + idx * step, endTime: lSt + (idx + 1) * step };
        });
    for (const s of rawSylls) {
      const wText = String(s.text || "").trim();
      if (!wText) continue;
      const sSt = Number((Number(s.startTime || 0) + offsetSec).toFixed(3));
      const sEt = Number(Math.max(sSt + 0.05, Number(s.endTime || s.startTime || 0) + offsetSec).toFixed(3));
      const mid = 0.5 * (sSt + sEt);
      if (mid < minBound - 0.12 || mid > maxBound + 0.12) continue;
      const cSt = Number(Math.max(minBound, Math.min(maxBound - 0.05, sSt)).toFixed(3));
      const cEt = Number(Math.max(cSt + 0.05, Math.min(maxBound, sEt)).toFixed(3));
      if (vaCheck && vaCheck(cSt, cEt) < 0.12) continue;
      words.push({ text: wText, startTime: cSt, endTime: cEt, role });
    }
  }
  words.sort((a, b) => a.startTime - b.startTime);
  return words;
}

function findUncoveredVocalSpans(rStart, rEnd, words, getActiveRatio, getActiveSeconds, minHoleSec = 0.55) {
  if (!getActiveRatio || !getActiveSeconds) return [];
  const sorted = [...words].sort((a, b) => a.startTime - b.startTime);
  const gaps = [];
  if (sorted.length === 0) {
    gaps.push([rStart, rEnd]);
  } else {
    if (sorted[0].startTime - rStart >= minHoleSec) gaps.push([rStart, sorted[0].startTime - 0.03]);
    for (let i = 0; i < sorted.length - 1; i++) {
      if (sorted[i + 1].startTime - sorted[i].endTime >= minHoleSec + 0.2) {
        gaps.push([sorted[i].endTime + 0.03, sorted[i + 1].startTime - 0.03]);
      }
    }
    if (rEnd - sorted[sorted.length - 1].endTime >= minHoleSec) {
      gaps.push([sorted[sorted.length - 1].endTime + 0.03, rEnd]);
    }
  }
  const holes = [];
  for (const [gSt, gEt] of gaps) {
    const actSec = getActiveSeconds(gSt, gEt);
    const actRat = getActiveRatio(gSt, gEt);
    if (actSec >= minHoleSec && (actRat >= 0.34 || actSec >= 1.1)) {
      holes.push({ startTime: Number(gSt.toFixed(3)), endTime: Number(gEt.toFixed(3)) });
    }
  }
  return holes;
}

function groupWordsIntoLines(words, defaultRole) {
  if (!words.length) return [];
  const sorted = [...words].sort((a, b) => a.startTime - b.startTime);
  const lines = [];
  let cur = [];
  for (const w of sorted) {
    if (cur.length > 0) {
      const gap = w.startTime - cur[cur.length - 1].endTime;
      if (gap >= 0.75 || cur.length >= 7) {
        lines.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  }
  if (cur.length > 0) lines.push(cur);
  const built = lines.map((grp, idx) => ({
    lineIndex: idx + 1,
    role: grp[0].role || defaultRole,
    text: grp.map((x) => x.text).join(" "),
    startTime: grp[0].startTime,
    endTime: grp[grp.length - 1].endTime,
    hasTiming: true,
    syllables: grp.map((x) => ({
      text: x.text,
      startTime: x.startTime,
      endTime: x.endTime,
      durationCs: Math.max(5, Math.round((x.endTime - x.startTime) * 100))
    }))
  }));
  return normalizeLyricsTimestamps(splitLongLyricLines(built, 7));
}

export async function runByokRegionWithSelfVerify(ctx, {
  targetAudio,
  startTime,
  endTime,
  customLyricsText = "",
  songHint = "",
  prevLineText = "",
  nextLineText = "",
  prevLineEndTime,
  nextLineStartTime,
  role = "Nam",
  useEleven = false,
  elevenKey = "",
  elevenModel = "scribe_v2",
  useGemini = false,
  geminiKey = "",
  geminiModel = "gemini-flash-latest",
  maxRetries = 2
}) {
  const rStart = Number(startTime);
  const rEnd = Number(endTime);
  const defaultRole = (typeof role === "string" && role.trim() && role.trim() !== "[Default]") ? role.trim() : "Nam";
  const bestAudio = resolveBestVocalForWindow(targetAudio, rStart, rEnd);
  const isShort = (rEnd - rStart) < 4.5;
  const clipStart = Math.max(0, Number((rStart - (isShort ? 2.0 : 0.35)).toFixed(3)));
  const clipDur = Number(Math.max(0.6, rEnd - clipStart + (isShort ? 1.2 : 0.35)).toFixed(3));
  const tempFiles = [];

  try {
    const rawClip = await sliceWavClip(bestAudio, ctx.tempDir, clipStart, clipDur, { boostClarity: false });
    tempFiles.push(rawClip);
    const localVa = extractSingleVocalActivityMap(rawClip, 0.05, { localClipMode: true });
    let asrClip = rawClip;
    if (localVa && localVa.p90 >= 0.018 && localVa.p90 < 0.14) {
      asrClip = await sliceWavClip(bestAudio, ctx.tempDir, clipStart, clipDur, { boostClarity: true });
      tempFiles.push(asrClip);
    }

    const getRatio = localVa ? (a, b) => localVa.getActiveRatio(Math.max(0, a - clipStart), Math.max(0, b - clipStart)) : null;
    const getSecs = localVa ? (a, b) => localVa.getActiveSeconds(Math.max(0, a - clipStart), Math.max(0, b - clipStart)) : null;
    const prevEnd = Number(prevLineEndTime);
    const nextStart = Number(nextLineStartTime);
    const minBound = Number.isFinite(prevEnd) && prevEnd > 0 && prevEnd <= rStart + 0.45 ? Math.max(0, Math.max(rStart - 0.08, prevEnd + 0.02)) : Math.max(0, rStart - 0.12);
    const maxBound = Number.isFinite(nextStart) && nextStart > minBound + 0.25 && nextStart >= rEnd - 0.45 ? Math.min(rEnd + 0.08, nextStart - 0.02) : rEnd + 0.15;
    const langCode = inferCloudAsrLanguageCode(songHint, `${customLyricsText} ${prevLineText} ${nextLineText}`);

    const transcribeClip = async (wavPath, ctxPrev, ctxNext) => {
      if (useEleven && elevenKey) {
        const el = await transcribeWithElevenLabsScribe({
          audioPath: wavPath,
          apiKey: elevenKey,
          model: resolveElevenLabsModel(elevenModel),
          languageCode: langCode,
          diarize: true,
          tempDir: ctx.tempDir
        });
        return { lines: el?.lines || [], label: `BYOK ElevenLabs (${el?.modelUsed || "scribe_v2"})` };
      }
      const gem = await alignVocalsWithGeminiAudio({
        vocalsPath: wavPath,
        apiKey: geminiKey,
        model: resolveActiveGeminiModel(String(geminiModel || "gemini-flash-latest")),
        referenceLyrics: String(customLyricsText || "").trim() || void 0,
        pureAcoustic: !String(customLyricsText || "").trim(),
        songHint,
        contextHint: ctxPrev || ctxNext ? { prevText: ctxPrev, nextText: ctxNext } : void 0,
        tempDir: ctx.tempDir
      });
      return { lines: gem?.lines || [], label: `BYOK Gemini (${gem?.modelUsed || "gemini"})` };
    };

    const firstPass = await transcribeClip(asrClip, prevLineText, nextLineText);
    let words = extractShiftedWords(firstPass.lines, clipStart, minBound, maxBound, getRatio, defaultRole);
    let retriesUsed = 0;

    for (let round = 0; round < maxRetries; round++) {
      const holes = findUncoveredVocalSpans(rStart, rEnd, words, getRatio, getSecs, 0.55);
      if (holes.length === 0) break;
      retriesUsed++;
      let addedInRound = 0;
      for (const h of holes.slice(0, 3)) {
        const hClipSt = Math.max(0, Number((h.startTime - 1.2).toFixed(3)));
        const hClipDur = Number(Math.max(0.6, h.endTime - hClipSt + 0.9).toFixed(3));
        // Switch to sibling wet vocal on round 2 if dry vocal was ambiguous
        const srcForRetry = round >= 1 ? resolveBestVocalForWindow(targetAudio, h.startTime, h.endTime) : bestAudio;
        const hWav = await sliceWavClip(srcForRetry, ctx.tempDir, hClipSt, hClipDur, { boostClarity: true });
        tempFiles.push(hWav);
        const retryRes = await transcribeClip(hWav, prevLineText, nextLineText).catch(() => ({ lines: [] }));
        const rescued = extractShiftedWords(
          retryRes.lines,
          hClipSt,
          Math.max(minBound, h.startTime - 0.1),
          Math.min(maxBound, h.endTime + 0.1),
          getRatio,
          defaultRole
        );
        for (const rw of rescued) {
          const overlaps = words.some((ew) => Math.min(ew.endTime, rw.endTime) - Math.max(ew.startTime, rw.startTime) > 0.08);
          if (!overlaps) {
            words.push(rw);
            addedInRound++;
          }
        }
      }
      words.sort((a, b) => a.startTime - b.startTime);
      if (addedInRound === 0) break;
    }

    return {
      lines: groupWordsIntoLines(words, defaultRole),
      engine: retriesUsed > 0 ? `${firstPass.label} (+ tự nghe bù ${retriesUsed} vòng)` : firstPass.label,
      retriesUsed
    };
  } finally {
    for (const f of tempFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
    }
  }
}

export async function verifyAndRescueFullSongByok(ctx, {
  audioPath,
  initialLines = [],
  customLyricsText = "",
  songHint = "",
  useEleven = false,
  elevenKey = "",
  elevenModel = "scribe_v2",
  useGemini = false,
  geminiKey = "",
  geminiModel = "gemini-flash-latest"
}) {
  if (!Array.isArray(initialLines) || initialLines.length === 0) return { lines: initialLines, rescuedHoles: 0 };
  const va = extractVocalActivityMap(audioPath, 0.05);
  if (!va) return { lines: initialLines, rescuedHoles: 0 };

  const sorted = [...initialLines].sort((a, b) => (Number(a.startTime) || 0) - (Number(b.startTime) || 0));
  const maxEnd = Math.max(...sorted.map((l) => Number(l.endTime) || 0), 0);
  const gaps = [];
  if ((Number(sorted[0]?.startTime) || 0) >= 2.0) gaps.push([0, Number(sorted[0].startTime) - 0.1, "", sorted[0].text]);
  for (let i = 0; i < sorted.length - 1; i++) {
    const g = (Number(sorted[i + 1].startTime) || 0) - (Number(sorted[i].endTime) || 0);
    if (g >= 2.2) gaps.push([Number(sorted[i].endTime) + 0.08, Number(sorted[i + 1].startTime) - 0.08, sorted[i].text, sorted[i + 1].text]);
  }
  const activeHoles = gaps
    .filter(([st, et]) => va.getActiveSeconds(st, et) >= 1.5 && va.getActiveRatio(st, et) >= 0.38)
    .slice(0, 4)
    .map(([st, et, prevText, nextText]) => ({ start: st, end: et, startTime: st, endTime: et, prevText, nextText }));

  if (activeHoles.length === 0) return { lines: initialLines, rescuedHoles: 0 };

  let merged = [...sorted];
  let rescuedCount = 0;
  if (useGemini && geminiKey) {
    const gemRescue = await rescueVocalHolesWithGemini({
      vocalsPath: audioPath,
      holes: activeHoles,
      apiKey: geminiKey,
      model: resolveActiveGeminiModel(String(geminiModel || "gemini-flash-latest")),
      referenceLyrics: customLyricsText || void 0,
      songHint,
      tempDir: ctx.tempDir
    }).catch(() => ({ lines: [] }));
    for (const rl of gemRescue?.lines || []) {
      const st = Number(rl.startTime) || 0;
      const et = Number(rl.endTime) || st + 0.5;
      if (!merged.some((ex) => Math.min(Number(ex.endTime) || 0, et) - Math.max(Number(ex.startTime) || 0, st) > 0.25)) {
        merged.push(rl);
        rescuedCount++;
      }
    }
  } else if (useEleven && elevenKey) {
    for (const h of activeHoles.slice(0, 3)) {
      const sub = await runByokRegionWithSelfVerify(ctx, {
        targetAudio: audioPath,
        startTime: h.startTime,
        endTime: h.endTime,
        customLyricsText,
        songHint,
        prevLineText: h.prevText,
        nextLineText: h.nextText,
        useEleven: true,
        elevenKey,
        elevenModel,
        maxRetries: 1
      }).catch(() => ({ lines: [] }));
      for (const rl of sub.lines || []) {
        if (!merged.some((ex) => Math.min(Number(ex.endTime) || 0, rl.endTime) - Math.max(Number(ex.startTime) || 0, rl.startTime) > 0.25)) {
          merged.push(rl);
          rescuedCount++;
        }
      }
    }
  }
  merged.sort((a, b) => (Number(a.startTime) || 0) - (Number(b.startTime) || 0));
  return { lines: merged, rescuedHoles: maxEnd >= 0 ? rescuedCount : 0 };
}
