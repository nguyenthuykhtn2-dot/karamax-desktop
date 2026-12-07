import { stripChordNotationFromText } from "../../../shared/chordCleaner.mjs";
import { isWhisperHyphenOrVocalizationGibberish } from "../../../shared/textGuards.mjs";
import { alignVocalsWithGeminiAudio, resolveActiveGeminiModel } from "../../local/geminiAudioAligner.mjs";
import { ensureFfmpegPath, extractSingleVocalActivityMap, extractVocalActivityMap } from "../../local/media.mjs";
import { normalizeLyricsTimestamps, parseImportedSubtitleContent, splitLongLyricLines, tokenizeLyricWords } from "../../local/subtitles.mjs";
import { WHISPER_HALLUCINATION_RE, buildAcousticSyllableLine, isVietnameseText, normalizeVi, splitAcousticRunIntoSubLines, stripLrcTimestamps } from "../alignerCommon.mjs";
import { fetchSingleSongCandidatePool } from "../loiNhacSong.mjs";
import { fetchMultiSongCandidatePool, parseMashupTitles } from "../mashup/textNorm.mjs";
import { applyRegionAntiHallucinationAndBoundaryShield, buildRegionOfficialCandidates, buildScopedRegionHotwords, matchRegionWordsToOfficialPool, parseLyricsToSectionStanzas, resolveRegionCandidatePool } from "../sectionMapParser.mjs";
import { inferCloudAsrLanguageCode, resolveElevenLabsModel, transcribeWithElevenLabsScribe } from "#runtime/parallelPipeline.mjs";
import { spawn as spawn4 } from "child_process";
import fs7 from "fs";
import path8 from "path";

export function registerAiRegionRoutes(router, ctx, runners) {
  const { formatOfflineAsrLabel, runWhisperAligner, runTargetedHoleWhisper, ensureDryVocalsForAi, runCtcPhraseSpotter, runCtcForcedAligner, resolveBeatAudioPath } = runners;
  router.post("/api/ai/prefetch-start", (req, res) => {
    try {
      const body = req.body || {};
      const cfg = ctx.loadConfig();
      const rawAudioPath = String(body.audioPath || body.vocalsPath || "");
      const hasAudio = Boolean(rawAudioPath && fs7.existsSync(rawAudioPath));
      const lyricSource = String(body.lyricSource || "auto");
      const mashupTitlesText = String(body.mashupTitlesText || "");
      const songHint = String(body.videoTitle || body.fileName || body.songTitle || (rawAudioPath ? path8.basename(rawAudioPath) : "")).normalize("NFC").replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "").trim();
      const mashupInfo = lyricSource === "mashup-titles" ? parseMashupTitles(songHint, mashupTitlesText) : lyricSource === "auto" ? parseMashupTitles(songHint) : { isMashup: false, hasMashupKeyword: false, titles: [] };
      const rawUseEleven = body.useElevenLabsScribe !== void 0 ? Boolean(body.useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
      const rawUseGemini = body.useGeminiAudio !== void 0 ? Boolean(body.useGeminiAudio) : Boolean(cfg.useGeminiAudio);
      const effectiveUseEleven = rawUseEleven;
      const effectiveElevenKey = ctx.resolveEffectiveElevenLabsKey(body.elevenLabsApiKey, cfg.elevenLabsApiKey);
      const effectiveElevenModel = resolveElevenLabsModel(body.elevenLabsModel || cfg.elevenLabsModel || "scribe_v2");
      const effectiveUseGemini = effectiveUseEleven ? false : rawUseGemini;
      const effectiveGeminiMode = String(body.geminiMode || cfg.geminiMode || "rescue");
      const effectiveGeminiKey = ctx.resolveEffectiveGeminiKey(body.geminiApiKey, cfg.geminiApiKey);
      const effectiveGeminiModel = resolveActiveGeminiModel(String(body.geminiModel || cfg.geminiModel || "gemini-flash-latest"));
      const jobId = body.jobId ? String(body.jobId) : void 0;
      const networkPromiseFactory = lyricSource === "mashup-titles" || lyricSource === "auto" && mashupInfo.isMashup ? mashupInfo.titles.length > 0 ? () => fetchMultiSongCandidatePool(mashupInfo.titles, ctx.tempDir).catch(() => []) : null : lyricSource === "auto" && songHint ? () => fetchSingleSongCandidatePool(songHint, ctx.tempDir).catch(() => []) : null;
      let cloudProvider = "none";
      let cloudPromiseFactory = null;
      if (hasAudio && effectiveUseEleven && effectiveElevenKey) {
        cloudProvider = "elevenlabs";
        const inferredLang = inferCloudAsrLanguageCode(songHint, mashupTitlesText);
        cloudPromiseFactory = (signal) => {
          ctx.acquireExtraSecrets([effectiveElevenKey]);
          return transcribeWithElevenLabsScribe({
            audioPath: rawAudioPath,
            apiKey: effectiveElevenKey,
            model: effectiveElevenModel,
            languageCode: inferredLang,
            diarize: true,
            tempDir: ctx.tempDir,
            signal,
            onProgress: (pct, msg) => {
              if (jobId) ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg });
            }
          }).finally(() => ctx.releaseExtraSecrets([effectiveElevenKey]));
        };
      } else if (hasAudio && effectiveUseGemini && effectiveGeminiKey && effectiveGeminiMode === "full") {
        cloudProvider = "gemini";
        const prefetchRefLyrics = (lyricSource === "custom-paste" || lyricSource === "custom") && String(body.customLyricsText || "").trim()
          ? stripChordNotationFromText(String(body.customLyricsText)) || String(body.customLyricsText).trim()
          : void 0;
        cloudPromiseFactory = () => {
          ctx.acquireExtraSecrets([effectiveGeminiKey]);
          return alignVocalsWithGeminiAudio({
            vocalsPath: rawAudioPath,
            apiKey: effectiveGeminiKey,
            model: effectiveGeminiModel,
            referenceLyrics: prefetchRefLyrics,
            pureAcoustic: !prefetchRefLyrics,
            songHint,
            tempDir: ctx.tempDir,
            onProgress: (pct, msg) => {
              if (jobId) ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg });
            }
          }).finally(() => ctx.releaseExtraSecrets([effectiveGeminiKey]));
        };
      }
      const started = ctx.prefetchManager.start({
        songHint,
        lyricSource,
        networkPromiseFactory,
        cloudPromiseFactory,
        cloudProvider
      });
      return res.json({ success: true, ...started });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: ctx.redactSecretText(err instanceof Error ? err.message : String(err))
      });
    }
  });
  router.post("/api/ai/realign-region", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        audioPath,
        startTime,
        endTime,
        linesText,
        role = "Nam",
        ctcEngine,
        vocalEngine,
        ktvLeadMs,
        enableDryVocal,
        disableBeatSnap,
        disableAcousticOnset,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs7.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Kh\xF4ng t\xECm th\u1EA5y file \xE2m thanh \u0111\u1EC3 \xE9p nh\u1ECBp: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      const rStart = Number(startTime);
      const rEnd = Number(endTime);
      if (!Number.isFinite(rStart) || !Number.isFinite(rEnd) || rEnd <= rStart + 0.2) {
        return res.status(400).json({ success: false, error: "Kho\u1EA3ng th\u1EDDi gian v\xF9ng ch\u1ECDn kh\xF4ng h\u1EE3p l\u1EC7." });
      }
      const rawLines = Array.isArray(linesText) ? linesText.map((x) => String(x || "").trim()).filter(Boolean) : String(linesText || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (rawLines.length === 0) {
        return res.status(400).json({ success: false, error: "Ch\u01B0a c\xF3 c\xE2u l\u1EDDi n\xE0o \u0111\u1EC3 \xE9p nh\u1ECBp trong v\xF9ng ch\u1ECDn." });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const requestedRole = typeof role === "string" && role.trim() && role.trim() !== "[Default]" ? role.trim() : "Nam";
      const isCustomRegionRole = requestedRole !== "Nam" && requestedRole !== "N\u1EEF" && requestedRole !== "Song ca";
      const inputLines = rawLines.map((text, idx) => ({
        lineIndex: idx + 1,
        role: requestedRole,
        ...isCustomRegionRole ? { actorName: requestedRole } : {},
        text,
        startTime: rStart,
        endTime: rEnd,
        syllables: []
      }));
      const tStart = Date.now();
      const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
      const aligned = await runCtcForcedAligner(aiAudio, inputLines, "region", effectiveLead, jobId, void 0, {
        ctcEngine: effectiveEngine,
        regionStart: rStart,
        regionEnd: rEnd,
        beatAudioPath,
        disableBeatSnap: Boolean(disableBeatSnap),
        disableAcousticOnset: Boolean(disableAcousticOnset)
      });
      if (!aligned || aligned.length === 0) {
        return res.status(500).json({ success: false, error: "Kh\xF4ng th\u1EC3 \xE9p nh\u1ECBp CTC cho v\xF9ng ch\u1ECDn n\xE0y." });
      }
      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(aligned, 7)).map((ln) => isCustomRegionRole ? { ...ln, role: requestedRole, actorName: requestedRole } : ln);
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
  router.post("/api/ai/transcribe-region", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    let sessionRef = null;
    let clipWavPath = null;
    let asrClipWavPath = null;
    let reqSecrets = [];
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        audioPath,
        startTime,
        endTime,
        fileName,
        videoTitle,
        songTitle,
        lyricSource = "auto",
        customLyricsText = "",
        mashupTitlesText = "",
        mashupSegments = [],
        prevLineText = "",
        prev2LineText = "",
        prevLineEndTime,
        nextLineText = "",
        next2LineText = "",
        nextLineStartTime,
        surroundingTexts = [],
        role = "Nam",
        whisperModel,
        ctcEngine,
        vocalEngine,
        ktvLeadMs,
        enableDryVocal,
        enableForcedAlign = true,
        useGeminiAudio,
        geminiApiKey,
        geminiModel,
        useElevenLabsScribe,
        elevenLabsApiKey,
        elevenLabsModel,
        cloudFastSkipCtc,
        disableBeatSnap,
        disableAcousticOnset,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs7.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Kh\xF4ng t\xECm th\u1EA5y file \xE2m thanh \u0111\u1EC3 t\u1EA1o sub v\xF9ng ch\u1ECDn: ${targetAudio}` });
      }
      const rStart = Number(startTime);
      const rEnd = Number(endTime);
      if (!Number.isFinite(rStart) || !Number.isFinite(rEnd) || rEnd <= rStart + 0.25) {
        return res.status(400).json({ success: false, error: "Kho\u1EA3ng th\u1EDDi gian v\xF9ng ch\u1ECDn qu\xE1 ng\u1EAFn (c\u1EA7n t\u1ED1i thi\u1EC3u 0.25 gi\xE2y)." });
      }
      const tStart = Date.now();
      sessionRef = ctx.acquireActiveSession(targetAudio);
      const effectiveGeminiKey = ctx.resolveEffectiveGeminiKey(geminiApiKey, cfg.geminiApiKey);
      const effectiveElevenKey = ctx.resolveEffectiveElevenLabsKey(elevenLabsApiKey, cfg.elevenLabsApiKey);
      reqSecrets = [effectiveGeminiKey, effectiveElevenKey].filter(Boolean);
      ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);

      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const selectedModel = String(whisperModel || cfg.whisperModel || "medium");
      const rawUseEleven = useElevenLabsScribe !== void 0 ? Boolean(useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
      const rawUseGemini = useGeminiAudio !== void 0 ? Boolean(useGeminiAudio) : Boolean(cfg.useGeminiAudio);
      const effectiveUseEleven = rawUseEleven;
      const effectiveElevenModel = resolveElevenLabsModel(elevenLabsModel || cfg.elevenLabsModel || "scribe_v2");
      const effectiveUseGemini = effectiveUseEleven ? false : rawUseGemini;
      const effectiveGeminiModel = resolveActiveGeminiModel(String(geminiModel || cfg.geminiModel || "gemini-flash-latest"));
      const effectiveCloudFastSkipCtc = cloudFastSkipCtc !== void 0 ? Boolean(cloudFastSkipCtc) : Boolean(cfg.cloudFastSkipCtc);
      const songHint = String(videoTitle || fileName || songTitle || path8.basename(targetAudio)).normalize("NFC").replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "").trim();
      const defaultRole = typeof role === "string" && role.trim() && role.trim() !== "[Default]" ? role.trim() : "Nam";

      // Resolve song lyric pool IN PARALLEL with slicing & ASR so online/cached lyrics add ~0ms overhead
      const regionPoolPromise = resolveRegionCandidatePool({
        lyricSource,
        customLyricsText,
        mashupTitlesText,
        mashupSegments,
        songHint,
        rStart,
        rEnd,
        surroundingTexts,
        tempDir: ctx.tempDir
      }).catch(() => ({ pool: [], isCustomPool: false, sourceLabel: "" }));
      const globalVocalActivity = extractVocalActivityMap(aiAudio, 0.05);
      // Wet-vocal clip rescue for transcribe-region:
      // If neural de-reverb (vocals_dry.*) wiped a telephone/radio-filtered or heavy-reverb passage
      // inside [rStart, rEnd], use sibling vocals.* for ASR slicing/spotting/CTC so AI actually hears the voice!
      let regionAsrAudio = aiAudio;
      try {
        const aiBaseLower = path8.basename(aiAudio || "").toLowerCase();
        if (aiBaseLower.startsWith("vocals_dry.")) {
          const aiDir = path8.dirname(aiAudio);
          const aiExt = path8.extname(aiAudio);
          for (const candExt of [aiExt, ".wav", ".flac"]) {
            const sibWet = path8.join(aiDir, `vocals${candExt}`);
            if (sibWet !== aiAudio && fs7.existsSync(sibWet)) {
              const dryOnly = extractSingleVocalActivityMap(aiAudio, 0.05);
              const wetOnly = extractSingleVocalActivityMap(sibWet, 0.05);
              if (dryOnly && wetOnly) {
                const drySec = dryOnly.getActiveSeconds(rStart, rEnd);
                const wetSec = wetOnly.getActiveSeconds(rStart, rEnd);
                const dryRatio = dryOnly.getActiveRatio(rStart, rEnd);
                const wetRatio = wetOnly.getActiveRatio(rStart, rEnd);
                const dryRms = typeof dryOnly.getMeanRms === "function" ? dryOnly.getMeanRms(rStart, rEnd) : 0;
                const wetRms = typeof wetOnly.getMeanRms === "function" ? wetOnly.getMeanRms(rStart, rEnd) : 0;
                const dryErasedByRms = wetRms >= 0.024 && dryRms < wetRms * 0.48;
                const dryErasedByAct = wetSec >= 0.25 && (wetRatio >= 0.14 || wetSec >= 0.7) && (drySec < wetSec * 0.55 || dryRatio < 0.35 && wetRatio >= 0.4);
                if (dryErasedByRms || dryErasedByAct) {
                  regionAsrAudio = sibWet;
                  console.log(
                    `[transcribe-region] Dry vocal erased in ${rStart.toFixed(2)}-${rEnd.toFixed(2)}s (dry=${(dryRatio * 100).toFixed(0)}%/${dryRms.toFixed(3)} vs wet=${(wetRatio * 100).toFixed(0)}%/${wetRms.toFixed(3)}) -> switching region ASR audio to ${path8.basename(sibWet)}`
                  );
                }
              }
              break;
            }
          }
        }
      } catch {
      }

      // Slice [clipStart, clipEnd] into a 16kHz mono WAV clip (~40ms!).
      // For very short mid-sentence selections (< 4.5s, e.g. "bến theo chồng" right after "Mà người xưa bỏ"),
      // include 2.0s of musical lead-in & 1.2s trail-out so ElevenLabs/Gemini/Whisper have natural phrase
      // continuity instead of hallucinating on a 2s audio shard; output words are still strictly clipped to [rStart, rEnd]!
      const isShortRegionClip = (rEnd - rStart) < 4.5;
      const clipStart = Math.max(0, Number((rStart - (isShortRegionClip ? 2.0 : 0.18)).toFixed(3)));
      const clipDur = Number(Math.max(0.5, rEnd - clipStart + (isShortRegionClip ? 1.2 : 0.22)).toFixed(3));
      clipWavPath = path8.join(ctx.tempDir, `region_clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);
      ensureFfmpegPath();
      const slicedOk = await new Promise((resolve) => {
        const ffArgs = [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-ss",
          clipStart.toFixed(3),
          "-i",
          regionAsrAudio,
          "-t",
          clipDur.toFixed(3),
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          clipWavPath
        ];
        const proc = spawn4("ffmpeg", ffArgs, { windowsHide: true });
        proc.on("error", () => resolve(false));
        proc.on("close", (code) => resolve(code === 0 && fs7.existsSync(clipWavPath) && fs7.statSync(clipWavPath).size > 512));
      });
      if (!slicedOk) {
        return res.status(500).json({ success: false, error: "Kh\xF4ng th\u1EC3 c\u1EAFt \u0111o\u1EA1n \xE2m thanh b\u1EB1ng FFmpeg." });
      }
      // Compute region-local vocal activity map on the sliced clip so quiet/filtered breakdown singing
      // is never wrongly discarded by the song-wide loud-chorus RMS threshold!
      const clipLocalVa = extractSingleVocalActivityMap(clipWavPath, 0.05, { localClipMode: true });
      const vocalActivity = (globalVocalActivity || clipLocalVa)
        ? {
            getActiveSeconds: (a, b) => {
              const gSec = globalVocalActivity ? globalVocalActivity.getActiveSeconds(a, b) : 0;
              const lSec = clipLocalVa ? clipLocalVa.getActiveSeconds(Math.max(0, a - clipStart), Math.max(0, b - clipStart)) : 0;
              return Math.max(gSec, lSec);
            },
            getActiveRatio: (a, b) => {
              const gRat = globalVocalActivity ? globalVocalActivity.getActiveRatio(a, b) : 0;
              const lRat = clipLocalVa ? clipLocalVa.getActiveRatio(Math.max(0, a - clipStart), Math.max(0, b - clipStart)) : 0;
              return Math.max(gRat, lRat);
            }
          }
        : null;

      // ASR-Only Audio Conditioning for quiet/filtered/telephone clips (0.018 <= p90 < 0.14):
      // Keeps raw clipWavPath untouched for honest vocalActivity measurement while boosting clarity for ASR!
      let effectiveAsrClipPath = clipWavPath;
      if (clipLocalVa && clipLocalVa.p90 >= 0.018 && clipLocalVa.p90 < 0.14) {
        const condPath = path8.join(ctx.tempDir, `region_asr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);
        const condOk = await new Promise((resolve) => {
          const proc = spawn4(
            "ffmpeg",
            [
              "-y",
              "-hide_banner",
              "-loglevel",
              "error",
              "-i",
              clipWavPath,
              "-af",
              "highpass=f=85,lowpass=f=9500,dynaudnorm=f=150:g=15:m=8:p=0.9",
              "-ac",
              "1",
              "-ar",
              "16000",
              "-c:a",
              "pcm_s16le",
              condPath
            ],
            { windowsHide: true }
          );
          proc.on("error", () => resolve(false));
          proc.on("close", (code) => resolve(code === 0 && fs7.existsSync(condPath) && fs7.statSync(condPath).size > 512));
        });
        if (condOk) {
          asrClipWavPath = condPath;
          effectiveAsrClipPath = condPath;
        }
      }

      let rawClipLines = null;
      let clipTimeOffset = clipStart;
      let engineUsed = formatOfflineAsrLabel(selectedModel);
      let usedCloudAsr = false;
      const inferredLang = inferCloudAsrLanguageCode(songHint, `${customLyricsText || ""} ${prevLineText || ""} ${nextLineText || ""}`);

      // 1. ElevenLabs Scribe (if enabled & key configured)
      if (effectiveUseEleven && effectiveElevenKey) {
        try {
          const elRes = await transcribeWithElevenLabsScribe({
            audioPath: effectiveAsrClipPath,
            apiKey: effectiveElevenKey,
            model: effectiveElevenModel,
            languageCode: inferredLang,
            diarize: true,
            tempDir: ctx.tempDir
          });
          if (elRes?.lines && elRes.lines.length > 0) {
            rawClipLines = elRes.lines;
            clipTimeOffset = clipStart;
            engineUsed = `ElevenLabs Scribe (${elRes.modelUsed})`;
            usedCloudAsr = true;
          }
        } catch (elErr) {
          console.warn("[transcribe-region] ElevenLabs fallback:", ctx.redactSecretText(elErr instanceof Error ? elErr.message : String(elErr), reqSecrets));
        }
      }

      // 2. Gemini Audio (if Scribe unavailable and Gemini enabled)
      if (!rawClipLines && effectiveUseGemini && effectiveGeminiKey) {
        try {
          const fastPoolForGem = lyricSource !== "whisper-only" ? await Promise.race([
            regionPoolPromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 1200))
          ]) : null;
          const gemRefLyrics = lyricSource === "whisper-only"
            ? void 0
            : String(customLyricsText || "").trim()
              ? stripChordNotationFromText(String(customLyricsText)) || String(customLyricsText).trim()
              : fastPoolForGem?.pool?.length > 0
                ? fastPoolForGem.pool.map((c) => stripLrcTimestamps(c.plainLyrics || c.syncedLyrics || "")).filter(Boolean).join("\n---\n").slice(0, 14e3)
                : void 0;
          const gemRes = await alignVocalsWithGeminiAudio({
            vocalsPath: effectiveAsrClipPath,
            apiKey: effectiveGeminiKey,
            model: effectiveGeminiModel,
            referenceLyrics: gemRefLyrics,
            pureAcoustic: !gemRefLyrics,
            songHint,
            contextHint: prevLineText || nextLineText ? { prevText: prevLineText, nextText: nextLineText } : void 0,
            tempDir: ctx.tempDir
          });
          if (gemRes?.lines && gemRes.lines.length > 0) {
            rawClipLines = gemRes.lines;
            clipTimeOffset = clipStart;
            engineUsed = `Gemini Audio (${gemRes.modelUsed})`;
            usedCloudAsr = true;
          }
        } catch (gemErr) {
          console.warn("[transcribe-region] Gemini fallback:", ctx.redactSecretText(gemErr instanceof Error ? gemErr.message : String(gemErr), reqSecrets));
        }
      }

      // 3. Offline ASR fallback (Sherpa-ONNX / Targeted Window Whisper / PhoWhisper)
      // Also run as safety rescue if Cloud ASR returned 0 or suspiciously few words INSIDE [rStart, rEnd]
      // (ignoring words that only landed in the widened lead-in/trail-out context window!).
      const countWordsInRegion = (linesArr, offsetSec) => {
        if (!Array.isArray(linesArr) || linesArr.length === 0) return 0;
        let cnt = 0;
        for (const ln of linesArr) {
          const sylls = Array.isArray(ln?.syllables) && ln.syllables.length > 0 ? ln.syllables : null;
          if (sylls) {
            for (const s of sylls) {
              const mid = 0.5 * ((Number(s.startTime) || 0) + (Number(s.endTime) || Number(s.startTime) || 0)) + offsetSec;
              if (mid >= rStart - 0.18 && mid <= rEnd + 0.18) cnt++;
            }
          } else {
            const lSt = (Number(ln?.startTime) || 0) + offsetSec;
            const lEt = Math.max(lSt + 0.1, (Number(ln?.endTime) || lSt + 1.0) + offsetSec);
            if (lEt >= rStart - 0.18 && lSt <= rEnd + 0.18) {
              cnt += tokenizeLyricWords(String(ln?.text || "")).length;
            }
          }
        }
        return cnt;
      };
      const cloudWordCount = countWordsInRegion(rawClipLines, clipTimeOffset);
      const regionActiveTotalSec = vocalActivity ? vocalActivity.getActiveSeconds(rStart, rEnd) : 0;
      const needOfflineRescue = !rawClipLines || (usedCloudAsr && (cloudWordCount === 0 || (regionActiveTotalSec >= 2.2 && cloudWordCount < Math.max(2, Math.floor(regionActiveTotalSec * 0.45)))));
      if (needOfflineRescue) {
        const fastPoolForHw = await Promise.race([
          regionPoolPromise,
          new Promise((resolve) => setTimeout(() => resolve(null), 800))
        ]);
        const hotwords = buildScopedRegionHotwords(fastPoolForHw?.pool || [], customLyricsText, {
          prevLineText,
          nextLineText,
          maxScopedWords: 96,
          maxFallbackWords: 140
        });
        const wModel = selectedModel === "sherpa-vi-30m" ? "large-v3-turbo" : selectedModel;
        let offlineLines = null;
        let offlineOffset = clipStart;
        let offlineEngine = formatOfflineAsrLabel(wModel);
        if (!offlineLines) {
          offlineEngine = formatOfflineAsrLabel(wModel);
          const holeSpecs = [];
          const chunkSpan = 18;
          const regionContextPrompt = String(prevLineText || "").trim().slice(-120);
          for (let cur = rStart; cur < rEnd - 0.1; cur += chunkSpan) {
            const nextEnd = rEnd - (cur + chunkSpan) < 4.5 ? rEnd : Math.min(rEnd, cur + chunkSpan);
            holeSpecs.push({
              start: Number(cur.toFixed(3)),
              end: Number(nextEnd.toFixed(3)),
              hotwords,
              ...(inferredLang ? { language: inferredLang } : {}),
              ...(regionContextPrompt ? { prompt: regionContextPrompt } : {})
            });
            if (nextEnd >= rEnd - 0.05) break;
          }
          const promptForLang = inferredLang === "vi" && !isVietnameseText(songHint) ? `${songHint} ti\u1EBFng vi\u1EC7t`.trim() : songHint;
          const targeted = await runTargetedHoleWhisper(regionAsrAudio, holeSpecs, wModel, promptForLang, jobId).catch((wErr) => {
            console.warn("[transcribe-region] targeted whisper error:", wErr instanceof Error ? wErr.message : String(wErr));
            return [];
          });
          const collectedWords = [];
          for (const h of Array.isArray(targeted) ? targeted : []) {
            for (const w of Array.isArray(h?.words) ? h.words : []) {
              if (!w || !String(w.text || "").trim()) continue;
              collectedWords.push({
                text: String(w.text).trim(),
                startTime: Number(w.startTime) || 0,
                endTime: Number(w.endTime) || (Number(w.startTime) || 0) + 0.1,
                role: defaultRole
              });
            }
          }
          if (collectedWords.length > 0) {
            collectedWords.sort((a, b) => a.startTime - b.startTime);
            const subLines = splitAcousticRunIntoSubLines(collectedWords, 0.72, 7);
            offlineLines = subLines.map((sub, idx) => buildAcousticSyllableLine(sub, defaultRole, idx + 1));
            offlineOffset = 0;
          } else {
            offlineLines = await runWhisperAligner(effectiveAsrClipPath, null, promptForLang, wModel, jobId, hotwords || void 0);
            offlineOffset = clipStart;
          }
        }
        const offlineWordCount = countWordsInRegion(offlineLines, offlineOffset);
        if (offlineWordCount > 0 && (!rawClipLines || cloudWordCount === 0 || offlineWordCount > cloudWordCount + 2)) {
          rawClipLines = offlineLines;
          clipTimeOffset = offlineOffset;
          engineUsed = offlineEngine;
          usedCloudAsr = false;
        }
      }

      // Shift clip-relative timestamps back by +clipTimeOffset and filter silent-gap hallucinations
      const prevEndNum = Number(prevLineEndTime);
      const nextStartNum = Number(nextLineStartTime);
      const minBound = Number.isFinite(prevEndNum) && prevEndNum > 0 && prevEndNum <= rStart + 0.45
        ? Math.max(0, Math.max(rStart - 0.08, prevEndNum + 0.02))
        : Math.max(0, rStart - 0.12);
      const maxBound = Number.isFinite(nextStartNum) && nextStartNum > minBound + 0.25 && nextStartNum >= rEnd - 0.45
        ? Math.min(rEnd + 0.08, nextStartNum - 0.02)
        : rEnd + 0.15;
      const shiftedLines = [];
      const activeAsrWords = [];
      for (const ln of Array.isArray(rawClipLines) ? rawClipLines : []) {
        const txt = String(ln?.text || "").trim();
        if (!txt || WHISPER_HALLUCINATION_RE.test(txt)) continue;
        const rawSylls = Array.isArray(ln.syllables) && ln.syllables.length > 0 ? ln.syllables : tokenizeLyricWords(txt).map((w, idx, arr) => {
          const lSt = Number(ln.startTime) || 0;
          const lEt = Math.max(lSt + 0.2, Number(ln.endTime) || lSt + 1.5);
          const step = (lEt - lSt) / Math.max(1, arr.length);
          return { text: w, startTime: lSt + idx * step, endTime: lSt + (idx + 1) * step };
        });
        const keptSylls = [];
        const rawLnRole = typeof ln.role === "string" ? ln.role.trim() : "";
        const lineRole = rawLnRole && rawLnRole !== "[Default]" ? rawLnRole : defaultRole;
        for (const s of rawSylls) {
          const wText = String(s.text || "").trim();
          if (!wText) continue;
          const sSt = Number((Number(s.startTime || 0) + clipTimeOffset).toFixed(3));
          const sEt = Number(Math.max(sSt + 0.05, Number(s.endTime || s.startTime || 0) + clipTimeOffset).toFixed(3));
          const mid = 0.5 * (sSt + sEt);
          if (mid < minBound - 0.12 || mid > maxBound + 0.12) continue;
          const cSt = Number(Math.max(minBound, Math.min(maxBound - 0.05, sSt)).toFixed(3));
          const cEt = Number(Math.max(cSt + 0.05, Math.min(maxBound, sEt)).toFixed(3));
          if (vocalActivity && vocalActivity.getActiveRatio(Math.max(0, cSt - 0.1), cEt + 0.1) < 0.12) {
            continue;
          }
          const syllObj = {
            ...s,
            text: wText,
            startTime: cSt,
            endTime: cEt,
            durationCs: Math.max(5, Math.round((cEt - cSt) * 100))
          };
          keptSylls.push(syllObj);
          activeAsrWords.push({
            text: wText,
            startTime: cSt,
            endTime: cEt,
            role: lineRole,
            confidence: typeof s.confidence === "number" ? s.confidence : void 0
          });
        }
        if (keptSylls.length === 0) continue;
        const lnSt = keptSylls[0].startTime;
        const lnEt = keptSylls[keptSylls.length - 1].endTime;
        if (vocalActivity && vocalActivity.getActiveRatio(lnSt, lnEt) < 0.22 && vocalActivity.getActiveSeconds(lnSt, lnEt) < 0.15) {
          continue;
        }
        shiftedLines.push({
          lineIndex: shiftedLines.length + 1,
          role: lineRole,
          text: keptSylls.map((s) => s.text).join(" "),
          startTime: lnSt,
          endTime: lnEt,
          hasTiming: true,
          syllables: keptSylls
        });
      }
      activeAsrWords.sort((a, b) => a.startTime - b.startTime);

      // Anchor region strictly to official song lyrics (custom paste or online pool) to prevent hallucinated words!
      const regionPoolInfo = await regionPoolPromise;
      const regionPool = Array.isArray(regionPoolInfo?.pool) ? regionPoolInfo.pool : [];
      let candidateLines = shiftedLines;
      let usedOfficialLyrics = false;

      if (regionPool.length > 0) {
        const regionCands = buildRegionOfficialCandidates(regionPool, { prevLineText, nextLineText });
        const matchRes = activeAsrWords.length > 0
          ? matchRegionWordsToOfficialPool(activeAsrWords, regionPool, {
              prevLineText,
              prev2LineText,
              nextLineText,
              next2LineText,
              defaultRole,
              usedCloudAsr,
              preBuiltCandidates: regionCands
            })
          : { matchedLines: [], consumedMask: new Uint8Array(0), consumedWordCount: 0, candidates: regionCands };

        let officialLines = [...matchRes.matchedLines];

        // Check if active vocal spans inside [rStart, rEnd] still remain uncovered (e.g. ASR missed words in heavy remix)
        const uncoveredActiveHoles = [];
        if (officialLines.length === 0) {
          const activeSecInRegion = vocalActivity ? vocalActivity.getActiveSeconds(rStart, rEnd) : rEnd - rStart;
          if (activeSecInRegion >= 0.35 || activeAsrWords.length > 0) {
            uncoveredActiveHoles.push({
              startTime: rStart,
              endTime: rEnd,
              prevText: prevLineText,
              nextText: nextLineText
            });
          }
        } else if (vocalActivity) {
          const sortedOff = [...officialLines].sort((a, b) => a.startTime - b.startTime);
          const gaps = [];
          if (sortedOff[0].startTime - rStart >= 0.9) {
            gaps.push({ st: rStart, et: sortedOff[0].startTime - 0.04, prevT: prevLineText, nextT: sortedOff[0].text });
          }
          for (let i = 0; i < sortedOff.length - 1; i++) {
            if (sortedOff[i + 1].startTime - sortedOff[i].endTime >= 0.9) {
              gaps.push({
                st: sortedOff[i].endTime + 0.04,
                et: sortedOff[i + 1].startTime - 0.04,
                prevT: sortedOff[i].text,
                nextT: sortedOff[i + 1].text
              });
            }
          }
          if (rEnd - sortedOff[sortedOff.length - 1].endTime >= 0.9) {
            gaps.push({
              st: sortedOff[sortedOff.length - 1].endTime + 0.04,
              et: rEnd,
              prevT: sortedOff[sortedOff.length - 1].text,
              nextT: nextLineText
            });
          }
          for (const g of gaps) {
            const gSec = vocalActivity.getActiveSeconds(g.st, g.et);
            const gRat = vocalActivity.getActiveRatio(g.st, g.et);
            if (gSec >= 0.55 && (gRat >= 0.35 || gSec >= 1.2)) {
              uncoveredActiveHoles.push({ startTime: g.st, endTime: g.et, prevText: g.prevT, nextText: g.nextT });
            }
          }
        }

        // Signal B: Fast Region-Sliced Wav2Vec2-VN CTC Phrase-Spotter (~0.15s on GPU!)
        let spotterAdded = 0;
        if (uncoveredActiveHoles.length > 0 && regionCands.length > 0) {
          try {
            const spotPayloadCands = regionCands.map((c) => ({
              songId: c.songId,
              lineIdx: c.lineIdx,
              allLineIndices: c.allLineIndices,
              text: c.text,
              isPrevRemainder: Boolean(c.isPrevRemainder),
              isNextRemainder: Boolean(c.isNextRemainder)
            }));
            const spotRes = await runCtcPhraseSpotter(
              regionAsrAudio,
              "spot-holes",
              {
                holes: uncoveredActiveHoles,
                existingLines: [],
                candidates: spotPayloadCands,
                isCustomPool: Boolean(regionPoolInfo.isCustomPool),
                isRegionSpot: true,
                regionWindow: { startTime: rStart, endTime: rEnd },
                defaultRole
              },
              effectiveEngine,
              jobId
            );
            if (Array.isArray(spotRes?.spottedLines) && spotRes.spottedLines.length > 0) {
              for (const sp of spotRes.spottedLines) {
                const spSt = Number(sp.startTime);
                const spEt = Number(sp.endTime);
                if (!sp.text || !Number.isFinite(spSt) || !Number.isFinite(spEt)) continue;
                const conflicts = officialLines.some((ex) => Math.min(ex.endTime, spEt) - Math.max(ex.startTime, spSt) > 0.25);
                if (conflicts) continue;
                officialLines.push({
                  ...sp,
                  startTime: Number(Math.max(minBound, spSt).toFixed(3)),
                  endTime: Number(Math.min(maxBound, spEt).toFixed(3)),
                  hasTiming: true,
                  _officialMatched: true
                });
                spotterAdded++;
              }
            }
          } catch (spotErr) {
            console.warn("[transcribe-region] region CTC spotter fallback:", spotErr instanceof Error ? spotErr.message : String(spotErr));
          }
        }

        if (officialLines.length > 0) {
          officialLines.sort((a, b) => a.startTime - b.startTime);
          // Preserve genuinely active-vocal ASR phrases in uncovered spans for Multi-song Mashups or clean Cloud ASR
          // (avoid injecting noisy Offline Whisper gibberish alongside matched lines on a single-song lyric track!).
          let uncoveredAsrAdded = 0;
          if (activeAsrWords.length > 0 && (regionPool.length >= 2 || usedCloudAsr)) {
            const uncoveredWords = activeAsrWords.filter((w) => {
              const wMid = 0.5 * (w.startTime + w.endTime);
              return !officialLines.some((ol) => wMid >= ol.startTime - 0.14 && wMid <= ol.endTime + 0.14);
            });
            if (uncoveredWords.length >= (usedCloudAsr ? 2 : 3)) {
              const subRuns = splitAcousticRunIntoSubLines(uncoveredWords, 0.72, 7);
              const neighborRefTokens = [prevLineText, nextLineText, ...officialLines.map((o) => o.text)]
                .map((t) => new Set(tokenizeLyricWords(String(t || "")).map((x) => normalizeVi(x)).filter(Boolean)))
                .filter((s) => s.size >= 2);
              for (const run of subRuns) {
                if (!run || run.length < (usedCloudAsr ? 2 : 3)) continue;
                const uSt = run[0].startTime;
                const uEt = run[run.length - 1].endTime;
                const uDur = uEt - uSt;
                if (uDur < (usedCloudAsr ? 0.45 : 0.7)) continue;
                if (officialLines.some((ol) => Math.min(ol.endTime, uEt) - Math.max(ol.startTime, uSt) > 0.15)) continue;
                if (vocalActivity) {
                  const actSec = vocalActivity.getActiveSeconds(uSt, uEt);
                  const actRatio = vocalActivity.getActiveRatio(uSt, uEt);
                  if (actSec < (usedCloudAsr ? 0.35 : 0.5) || actRatio < (usedCloudAsr ? 0.4 : 0.48)) continue;
                }
                const runToks = run.map((w) => normalizeVi(w.text)).filter(Boolean);
                const isNeighborEcho = neighborRefTokens.some((refSet) => {
                  let hits = 0;
                  for (const t of runToks) if (refSet.has(t)) hits++;
                  return runToks.length > 0 && hits / runToks.length >= 0.65;
                });
                if (isNeighborEcho) continue;
                const built = buildAcousticSyllableLine(run, defaultRole, officialLines.length + 1);
                officialLines.push({ ...built, hasTiming: true, _officialMatched: false, _isUncoveredAsr: true });
                uncoveredAsrAdded++;
              }
            }
          }
          officialLines.sort((a, b) => a.startTime - b.startTime);
          officialLines.forEach((l, i) => {
            l.lineIndex = i + 1;
          });
          candidateLines = officialLines;
          usedOfficialLyrics = true;
          const srcTag = regionPoolInfo.sourceLabel || "Kh\u1EDBp l\u1EDDi";
          const baseEng = spotterAdded > 0 && matchRes.matchedLines.length === 0
            ? `${srcTag} + CTC Spotter`
            : spotterAdded > 0
              ? `${srcTag} + ${engineUsed} + CTC Spotter`
              : `${srcTag} + ${engineUsed}`;
          engineUsed = uncoveredAsrAdded > 0 ? `${baseEng} (+ ngo\xE0i l\u1EDDi)` : baseEng;
        } else {
          candidateLines = shiftedLines;
        }
      }

      // Whenever region fell back to unverified raw ASR (either 0 official matches OR no lyric pool):
      // Strictly filter against active vocal spans AND Vietnamese-track English/profanity/loop hallucinations
      // so distorted FX / beat drops never invent fake phrases (e.g. "Fuckin' lit" x4)!
      if (!usedOfficialLyrics && candidateLines.length > 0) {
        const poolIsVi = inferredLang === "vi" || (regionPool.length > 0 && regionPool.every((c) => isVietnameseText(String(c.plainLyrics || c.syncedLyrics || ""))));
        const poolAsciiWords = new Set();
        if (poolIsVi) {
          const refCorpus = [
            songHint,
            customLyricsText,
            ...regionPool.map((c) => `${c.plainLyrics || ""} ${c.syncedLyrics || ""}`)
          ].join(" ");
          for (const m of refCorpus.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) || []) {
            poolAsciiWords.add(m);
          }
        }
        const VI_DIAC_REG_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
        const EN_NON_VI_PHON_RE = /[fjzw]|['’][a-z]*|(?:ck|sh|wh|ll|ss|tt|rr)/i;
        const EN_HALLUC_REG_WORDS = new Set([
          "fuck", "fuckin", "fuckin'", "fucking", "fuckin'd", "fucked", "lit", "shit", "bitch", "damn",
          "you", "can", "have", "i'm", "don't", "we're", "it's", "thank", "thanks", "okay", "sorry",
          "funny", "really", "here", "there", "know", "case", "bad", "good", "this", "that", "in", "out",
          "watching", "subscribe", "please", "what", "just", "with", "from", "all", "night"
        ]);
        const isInventedEnRegionLine = (txt) => {
          if (!poolIsVi || usedCloudAsr) return false;
          const s = String(txt || "").trim();
          if (!s) return true;
          const toks = s.split(/\s+/).map((w) => w.replace(/^[^a-zA-Z\u00C0-\u1EF9'’]+|[^a-zA-Z\u00C0-\u1EF9'’]+$/g, "")).filter(Boolean);
          if (toks.length === 0) return true;
          if (toks.some((t) => VI_DIAC_REG_RE.test(t))) {
            let enStrong = 0;
            for (const t of toks) {
              if (VI_DIAC_REG_RE.test(t)) continue;
              const low = t.toLowerCase().replace(/’/g, "'");
              if (!poolAsciiWords.has(low) && (EN_HALLUC_REG_WORDS.has(low) || EN_NON_VI_PHON_RE.test(low))) enStrong++;
            }
            return enStrong >= 2 && enStrong / toks.length >= 0.4;
          }
          let unseenEn = 0;
          for (const t of toks) {
            const low = t.toLowerCase().replace(/’/g, "'");
            const bare = low.replace(/'[a-z]*$/g, "");
            if (poolAsciiWords.has(low) || (bare && poolAsciiWords.has(bare))) continue;
            if (EN_HALLUC_REG_WORDS.has(low) || EN_HALLUC_REG_WORDS.has(bare) || EN_NON_VI_PHON_RE.test(low)) {
              unseenEn++;
            }
          }
          return unseenEn >= 1 && (unseenEn / toks.length >= 0.5 || unseenEn >= 2);
        };
        const filteredRaw = candidateLines.filter((ln) => {
          if (isInventedEnRegionLine(ln.text)) return false;
          if (isWhisperHyphenOrVocalizationGibberish(ln.syllables || tokenizeLyricWords(ln.text).map((text) => ({ text })))) return false;
          if (!vocalActivity) return true;
          return vocalActivity.getActiveRatio(ln.startTime, ln.endTime) >= 0.35 && vocalActivity.getActiveSeconds(ln.startTime, ln.endTime) >= 0.25;
        });
        if (filteredRaw.length >= 3 && !usedCloudAsr && poolIsVi) {
          const loopCounts = new Map();
          for (const ln of filteredRaw) {
            if (VI_DIAC_REG_RE.test(ln.text || "")) continue;
            const k = normalizeVi(ln.text || "").replace(/[^a-z0-9]+/g, "").slice(0, 12);
            if (k) loopCounts.set(k, (loopCounts.get(k) || 0) + 1);
          }
          candidateLines = filteredRaw.filter((ln) => {
            if (VI_DIAC_REG_RE.test(ln.text || "")) return true;
            const k = normalizeVi(ln.text || "").replace(/[^a-z0-9]+/g, "").slice(0, 12);
            return !k || (loopCounts.get(k) || 0) < 3;
          });
        } else {
          candidateLines = filteredRaw;
        }
        if (candidateLines.length > 0 && regionPool.length > 0) {
          engineUsed = `${engineUsed} (ngo\xE0i l\u1EDDi)`;
        }
      }

      if (candidateLines.length === 0) {
        return res.status(422).json({
          success: false,
          error: "Kh\xF4ng nghe th\u1EA5y gi\u1ECDng h\xE1t r\xF5 r\xE0ng trong \u0111o\u1EA1n \u0111\xE3 ch\u1ECDn (h\xE3y qu\xE9t r\u1ED9ng h\u01A1n m\u1ED9t ch\xFAt quanh s\xF3ng h\u1ED3ng)."
        });
      }

      let finalRegionLines = candidateLines;
      let ctcDidRun = false;
      const skipCtcFast = Boolean(effectiveCloudFastSkipCtc && usedCloudAsr && !usedOfficialLyrics);
      if (enableForcedAlign !== false && !skipCtcFast) {
        try {
          const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
          const matchedMinSt = Math.min(...candidateLines.map((l) => Number(l.startTime) || rStart));
          const matchedMaxEt = Math.max(...candidateLines.map((l) => Number(l.endTime) || rEnd));
          const hasTrailingVocal = vocalActivity && matchedMaxEt < rEnd - 0.25 && vocalActivity.getActiveSeconds(matchedMaxEt, rEnd) >= 0.25;
          const ctcWinStart = Math.max(minBound, Math.max(rStart - 0.14, matchedMinSt - 0.26));
          const ctcWinEnd = Math.min(
            maxBound,
            hasTrailingVocal
              ? rEnd + 0.18
              : Math.min(rEnd + 0.22, Math.max(matchedMaxEt + 0.26, ctcWinStart + 0.45))
          );
          const ctcAligned = await runCtcForcedAligner(regionAsrAudio, candidateLines, "region", effectiveLead, jobId, void 0, {
            ctcEngine: effectiveEngine,
            regionStart: ctcWinStart,
            regionEnd: ctcWinEnd,
            beatAudioPath,
            disableBeatSnap: Boolean(disableBeatSnap),
            disableAcousticOnset: Boolean(disableAcousticOnset)
          });
          if (ctcAligned && ctcAligned.length > 0) {
            ctcDidRun = true;
            finalRegionLines = ctcAligned.map((ln, idx) => ({
              ...ln,
              _officialMatched: Boolean(candidateLines[idx]?._officialMatched)
            }));
            // Post-CTC Acoustic Reality Check on unverified raw offline ASR fallback lines:
            // Drop invented lines whose CTC alignment fails completely on distorted FX / noise!
            if (!usedOfficialLyrics && !usedCloudAsr) {
              const verifiedRaw = finalRegionLines.filter((ln) => {
                const syls = Array.isArray(ln?.syllables) ? ln.syllables : [];
                if (syls.length < 2) return true;
                let lpSum = 0;
                let lpCnt = 0;
                let uncCnt = 0;
                let confSum = 0;
                for (const s of syls) {
                  if (typeof s.logProb === "number") { lpSum += s.logProb; lpCnt++; }
                  if (typeof s.confidence === "number") confSum += s.confidence;
                  if (s.unc) uncCnt++;
                }
                const meanLp = lpCnt > 0 ? lpSum / lpCnt : -2;
                const conf = typeof ln.lineConfidence === "number" ? ln.lineConfidence : confSum / syls.length;
                const uncRatio = (typeof ln.uncCount === "number" ? ln.uncCount : uncCnt) / syls.length;
                return !(meanLp < -4.6 && conf < 0.42 && uncRatio >= 0.7);
              });
              finalRegionLines = verifiedRaw;
            }
            // Post-CTC Acoustic Verification Gate:
            // Only active for Multi-song Mashups (regionPool.length >= 2) or high-accuracy Cloud ASR (Scribe/Gemini).
            // Never let noisy Offline Whisper overwrite an official lyric on a single-song track!
            const allowPostCtcDuel = regionPool.length >= 2 || usedCloudAsr;
            if (allowPostCtcDuel && usedOfficialLyrics && activeAsrWords.length > 0 && ctcAligned.length === candidateLines.length) {
              const lineStats = (ln) => {
                const syls = Array.isArray(ln?.syllables) ? ln.syllables : [];
                if (syls.length === 0) return { conf: 1, uncRatio: 0, meanLp: 0, count: 0 };
                let confSum = 0;
                let lpSum = 0;
                let lpCnt = 0;
                let uncCnt = 0;
                for (const s of syls) {
                  if (typeof s.confidence === "number") confSum += s.confidence;
                  if (typeof s.logProb === "number") {
                    lpSum += s.logProb;
                    lpCnt++;
                  }
                  if (s.unc) uncCnt++;
                }
                const conf = typeof ln.lineConfidence === "number" ? ln.lineConfidence : confSum / syls.length;
                const uncRatio = (typeof ln.uncCount === "number" ? ln.uncCount : uncCnt) / syls.length;
                const meanLp = lpCnt > 0 ? lpSum / lpCnt : -2;
                return { conf, uncRatio, meanLp, count: syls.length };
              };
              const isMashupPool = regionPool.length >= 2;
              const weakIndices = [];
              for (let i = 0; i < ctcAligned.length; i++) {
                if (!candidateLines[i]?._officialMatched) continue;
                const st = lineStats(ctcAligned[i]);
                const isWeak = isMashupPool
                  ? st.count >= 3 && (st.conf < 0.56 || st.uncRatio >= 0.45 || st.meanLp < -3.8)
                  : st.count >= 4 && st.conf < 0.45 && st.uncRatio >= 0.5;
                if (isWeak) {
                  weakIndices.push({ idx: i, stats: st, line: ctcAligned[i] });
                }
              }
              if (weakIndices.length > 0) {
                const verifiedLines = [...finalRegionLines];
                let replacedOfficialCount = 0;
                let totalOfficialCount = candidateLines.filter((c) => c?._officialMatched).length;
                const minConfGain = isMashupPool ? (usedCloudAsr ? 0.16 : 0.22) : 0.25;
                const minAsrConf = isMashupPool ? (usedCloudAsr ? 0.62 : 0.68) : 0.78;
                for (const wk of weakIndices) {
                  const spanWords = activeAsrWords.filter((w) => {
                    const wm = 0.5 * (w.startTime + w.endTime);
                    return wm >= wk.line.startTime - 0.35 && wm <= wk.line.endTime + 0.35;
                  });
                  if (spanWords.length < 2) continue;
                  const asrCandLine = buildAcousticSyllableLine(spanWords, wk.line.role || defaultRole, 1);
                  if (normalizeVi(asrCandLine.text) === normalizeVi(wk.line.text)) continue;
                  const duelWinSt = Math.max(0, Math.min(wk.line.startTime, asrCandLine.startTime) - 0.25);
                  const duelWinEt = Math.min(rEnd + 0.25, Math.max(wk.line.endTime, asrCandLine.endTime) + 0.25);
                  const asrCtc = await runCtcForcedAligner(regionAsrAudio, [asrCandLine], "region", effectiveLead, jobId, void 0, {
                    ctcEngine: effectiveEngine,
                    regionStart: duelWinSt,
                    regionEnd: duelWinEt,
                    beatAudioPath,
                    disableBeatSnap: Boolean(disableBeatSnap),
                    disableAcousticOnset: Boolean(disableAcousticOnset)
                  }).catch(() => null);
                  if (asrCtc && asrCtc.length > 0) {
                    const asrSt = lineStats(asrCtc[0]);
                    if (
                      asrSt.conf >= minAsrConf && (
                        asrSt.conf >= wk.stats.conf + minConfGain ||
                        asrSt.meanLp >= wk.stats.meanLp + 1.5
                      )
                    ) {
                      verifiedLines[wk.idx] = { ...asrCtc[0], lineIndex: wk.line.lineIndex, _officialMatched: false };
                      replacedOfficialCount++;
                    }
                  }
                }
                if (replacedOfficialCount > 0) {
                  finalRegionLines = verifiedLines;
                  if (replacedOfficialCount >= totalOfficialCount) {
                    usedOfficialLyrics = false;
                    engineUsed = `${engineUsed.replace(/^Khớp lời[^+]*\+\s*/, "")} (ngo\xE0i l\u1EDDi)`;
                  }
                }
              }
            }
            engineUsed += ` + CTC \xB120ms`;
          }
        } catch {
          // keep candidateLines if CTC fails on very short clip
        }
      }

      // Final Anti-Hallucination & Neighbor-Boundary Shield (zero fake words, zero bleed into #prev/#next!)
      finalRegionLines = applyRegionAntiHallucinationAndBoundaryShield(finalRegionLines, {
        rStart,
        rEnd,
        effectiveMinStart: minBound,
        effectiveMaxEnd: maxBound,
        prevLineText,
        nextLineText,
        vocalActivity,
        poolSize: regionPool.length,
        usedCloudAsr,
        ctcRan: ctcDidRun
      });
      if (finalRegionLines.length === 0) {
        return res.status(422).json({
          success: false,
          error: "Kh\xF4ng nghe th\u1EA5y l\u1EDDi h\xE1t r\xF5 r\xE0ng trong \u0111o\u1EA1n \u0111\xE3 ch\u1ECDn (\u0111o\u1EA1n n\xE0y c\xF3 th\u1EC3 ch\u1EC9 c\xF3 nh\u1EA1c n\u1EC1n/ti\u1EBFng vang \u2014 h\xE3y qu\xE9t s\xE1t s\xF3ng h\u1ED3ng ho\u1EB7c b\u1EA5m '\xC9p l\u1EDDi d\xE1n')."
        });
      }

      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(finalRegionLines, 7));
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        engineUsed,
        lyricMatched: usedOfficialLyrics,
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: ctx.redactSecretText(err instanceof Error ? err.message : String(err), reqSecrets)
      });
    } finally {
      ctx.releaseExtraSecrets(reqSecrets);
      ctx.releaseActiveSession(sessionRef);
      for (const tmpClip of [clipWavPath, asrClipWavPath]) {
        if (tmpClip && fs7.existsSync(tmpClip)) {
          try {
            fs7.unlinkSync(tmpClip);
          } catch {
          }
        }
      }
    }
  });
  router.post("/api/ai/detect-section-map", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        audioPath,
        customLyricsText = "",
        lyricsLines = [],
        ctcEngine,
        enableDryVocal,
        vocalEngine,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs7.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Kh\xF4ng t\xECm th\u1EA5y file gi\u1ECDng h\xE1t: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      const seedText = String(customLyricsText || "").trim() || (Array.isArray(lyricsLines) ? lyricsLines.map((l) => String(l?.text || "").trim()).filter(Boolean).join("\n") : "");
      const stanzas = parseLyricsToSectionStanzas(seedText, 6);
      if (stanzas.length === 0) {
        return res.status(400).json({
          success: false,
          error: "Ch\u01B0a c\xF3 l\u1EDDi b\xE0i h\xE1t \u0111\u1EC3 ph\xE2n t\xEDch B\u1EA3n \u0111\u1ED3 Kh\u1ED5. H\xE3y d\xE1n l\u1EDDi tr\u01B0\u1EDBc r\u1ED3i qu\xE9t l\u1EA1i."
        });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const tStart = Date.now();
      const mapRes = await runCtcPhraseSpotter(aiAudio, "section-map", { stanzas }, effectiveEngine, jobId);
      if (!mapRes || !Array.isArray(mapRes.blocks)) {
        return res.status(500).json({
          success: false,
          error: "Kh\xF4ng th\u1EC3 ph\xE2n t\xEDch B\u1EA3n \u0111\u1ED3 Kh\u1ED5 t\u1EEB file gi\u1ECDng h\xE1t n\xE0y."
        });
      }
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        engine: mapRes.engine || effectiveEngine,
        duration: mapRes.duration || 0,
        stanzas,
        blocks: mapRes.blocks
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
  router.post("/api/ai/align-stanza-anchors", async (req, res) => {
    req.setTimeout(6e5);
    res.setTimeout(6e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const { vocalsPath, audioPath, stanzas, ctcEngine, ktvLeadMs, enableDryVocal, vocalEngine, jobId } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs7.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Kh\xF4ng t\xECm th\u1EA5y file gi\u1ECDng h\xE1t: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      if (!Array.isArray(stanzas) || stanzas.length === 0) {
        return res.status(400).json({ success: false, error: "Ch\u01B0a c\xF3 m\u1ED1c kh\u1ED5 n\xE0o \u0111\u1EC3 \xE9p nh\u1ECBp." });
      }
      const cleanedStanzas = stanzas.map((s) => {
        const sRole = typeof s?.role === "string" && s.role.trim() && s.role.trim() !== "[Default]" ? s.role.trim() : "Nam";
        return {
          startTime: Number(s?.startTime ?? 0),
          endTime: Number(s?.endTime ?? 0),
          role: sRole,
          lines: Array.isArray(s?.lines) ? s.lines.map((l) => String(l || "").trim()).filter(Boolean) : []
        };
      }).filter((s) => Number.isFinite(s.startTime) && Number.isFinite(s.endTime) && s.endTime > s.startTime + 0.25 && s.lines.length > 0);
      if (cleanedStanzas.length === 0) {
        return res.status(400).json({ success: false, error: "C\xE1c m\u1ED1c kh\u1ED5 ch\u01B0a c\xF3 th\u1EDDi gian ho\u1EB7c l\u1EDDi h\u1EE3p l\u1EC7." });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const tStart = Date.now();
      const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
      const aligned = await runCtcForcedAligner(aiAudio, [], "stanzas", effectiveLead, jobId, void 0, {
        ctcEngine: effectiveEngine,
        stanzas: cleanedStanzas,
        beatAudioPath,
        disableBeatSnap: Boolean(req.body?.disableBeatSnap),
        disableAcousticOnset: Boolean(req.body?.disableAcousticOnset)
      });
      if (!aligned || aligned.length === 0) {
        return res.status(500).json({ success: false, error: "\xC9p nh\u1ECBp theo m\u1ED1c kh\u1ED5 th\u1EA5t b\u1EA1i." });
      }
      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(aligned, 7));
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        modelUsed: `Karamax Stanza Sync (${effectiveEngine === "wav2vec2_en" ? "Karamax Sync Global" : "Karamax Sync Pro"} ±14ms)`,
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
  router.post("/api/ai/forced-align", async (req, res) => {
    req.setTimeout(6e5);
    res.setTimeout(6e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        lines,
        plainLyricsText,
        mode = "anchored",
        ktvLeadMs,
        ctcEngine,
        vocalEngine,
        enableDryVocal,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || "");
      if (!targetAudio || !fs7.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Vocals audio not found: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      let inputLines = Array.isArray(lines) ? lines : [];
      let alignMode = mode === "plain" ? "plain" : "anchored";
      if (plainLyricsText && typeof plainLyricsText === "string" && plainLyricsText.trim()) {
        inputLines = parseImportedSubtitleContent(plainLyricsText, ".txt");
        alignMode = "plain";
      }
      if (inputLines.length === 0) {
        return res.status(400).json({ success: false, error: "No lyrics provided for CTC Forced Alignment" });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const tStart = Date.now();
      const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
      const aligned = await runCtcForcedAligner(aiAudio, inputLines, alignMode, effectiveLead, jobId, void 0, {
        ctcEngine: effectiveEngine,
        beatAudioPath,
        disableBeatSnap: Boolean(req.body?.disableBeatSnap),
        disableAcousticOnset: Boolean(req.body?.disableAcousticOnset)
      });
      if (!aligned || aligned.length === 0) {
        return res.status(500).json({ success: false, error: "CTC Forced Alignment failed or returned empty result" });
      }
      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(aligned, 7));
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        modelUsed: `Karamax Sync (${effectiveEngine === "wav2vec2_en" ? "Karamax Sync Global" : "Karamax Sync Pro"} ±14ms, ${alignMode})`,
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
}
