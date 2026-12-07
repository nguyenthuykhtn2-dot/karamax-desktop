import { stripChordNotationFromText } from "../../../shared/chordCleaner.mjs";
import { isWhisperHyphenOrVocalizationGibberish } from "../../../shared/textGuards.mjs";
import { alignVocalsWithGeminiAudio, rescueVocalHolesWithGemini, resolveActiveGeminiModel } from "../../local/geminiAudioAligner.mjs";
import { extractVocalActivityMap } from "../../local/media.mjs";
import { normalizeLyricsTimestamps, parseImportedSubtitleContent, sanitizeHomoglyphsAndUnicode, splitLongLyricLines, tokenizeLyricWords } from "../../local/subtitles.mjs";
import { WHISPER_HALLUCINATION_RE, buildAcousticSyllableLine, computeLyricMatchMetrics, extractSongMetadata, flattenWhisperToAcousticWords, isMetadataCreditLine, isStrongTitleMatch, looksLikePureDjStutter, normalizeVi, parseLrcLines, pickBestCandidate, splitAcousticRunIntoSubLines, stripLrcTimestamps } from "../alignerCommon.mjs";
import { fetchLoiNhacSong, fetchSingleSongCandidatePool } from "../loiNhacSong.mjs";
import { alignLrclibWithWhisper, fetchLRCLIB, fetchLyricsVn } from "../lyricsAligner.mjs";
import { LrclibCache } from "../lyricsCache.mjs";
import { alignMashupWithWhisper, discoverSongsForUnmatchedSegments, segmentUnmatchedVocalRuns } from "../mashup/segmentMatcher.mjs";
import { buildWhisperHotwordsFromCandidates, buildWhisperHotwordsFromText, fetchMultiSongCandidatePool, parseCustomMultiSongText, parseMashupTitles } from "../mashup/textNorm.mjs";
import { buildHoleRecoverySpecs, findUncoveredVocalHoles, fuseAlignedLinesWithAsrEvidence, mergeHoleWordsIntoWhisperLines, stripDjStutterFromAcousticSpan } from "../mashup/timelineMerger.mjs";
import { buildPhraseSpotterCandidates, matchRegionWordsToOfficialPool, mergeRecoveredLinesIntoTimeline } from "../sectionMapParser.mjs";
import { buildLearningPriors, learnFromCloudTeacherRun, runPass2SelfCorrection } from "#runtime/aiSelfLearning.mjs";
import { inferCloudAsrLanguageCode, resolveElevenLabsModel, transcribeWithElevenLabsScribe } from "#runtime/parallelPipeline.mjs";
import fs7 from "fs";
import path8 from "path";

export function registerAiLyricsRoute(router, ctx, runners) {
  const { formatOfflineAsrLabel, runWhisperAligner, runTargetedHoleWhisper, ensureDryVocalsForAi, runCtcPhraseSpotter, runAcousticRepeatMatcher, runCtcForcedAligner, resolveBeatAudioPath } = runners;
  router.post(["/api/ai/lyrics-align", "/api/ai/gemini-lyrics"], async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const {
      vocalsPath,
      videoTitle,
      fileName,
      songTitle,
      whisperModel,
      lyricSource = "auto",
      customLyricsText: rawCustomLyricsText = "",
      mashupTitlesText = "",
      enableForcedAlign = true,
      ktvLeadMs,
      ctcEngine,
      vocalEngine,
      enableDryVocal,
      enableCtcPhraseSpotter,
      useGeminiAudio,
      geminiMode,
      geminiApiKey,
      geminiModel,
      useElevenLabsScribe,
      elevenLabsApiKey,
      elevenLabsModel,
      cloudFastSkipCtc,
      smartFuseCustomLyrics,
      enableSelfCorrection,
      enableSelfLearning,
      enableCloudDistillation,
      prefetchId,
      jobId,
      isBatch = false
    } = req.body || {};
    const customLyricsText = sanitizeHomoglyphsAndUnicode(String(rawCustomLyricsText || ""));
    const effectiveIsBatch = Boolean(isBatch);
    const targetAudio = String(vocalsPath || "");
    if (!targetAudio || !fs7.existsSync(targetAudio)) {
      return res.status(400).json({ success: false, error: `Vocals audio not found: ${targetAudio}` });
    }
    const cfg = ctx.loadConfig();
    const selectedModel = String(whisperModel || cfg.whisperModel || "medium");
    const effectiveCtcEngine = ctcEngine || cfg.ctcEngine || "auto";
    const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
    const effectiveKtvLeadMs = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
    const effectiveEnableDryVocal = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
    const effectiveEnableCtcSpotter = enableCtcPhraseSpotter !== void 0 ? Boolean(enableCtcPhraseSpotter) : cfg.enableCtcPhraseSpotter !== false;
    const rawUseGemini = useGeminiAudio !== void 0 ? Boolean(useGeminiAudio) : Boolean(cfg.useGeminiAudio);
    const effectiveGeminiMode = geminiMode || cfg.geminiMode || "rescue";
    const effectiveGeminiKey = ctx.resolveEffectiveGeminiKey(geminiApiKey, cfg.geminiApiKey);
    const effectiveGeminiModel = resolveActiveGeminiModel(
      String(geminiModel || cfg.geminiModel || "gemini-flash-latest")
    );
    const rawUseEleven = useElevenLabsScribe !== void 0 ? Boolean(useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
    const effectiveUseEleven = rawUseEleven;
    const effectiveUseGemini = effectiveUseEleven ? false : rawUseGemini;
    const effectiveElevenKey = ctx.resolveEffectiveElevenLabsKey(elevenLabsApiKey, cfg.elevenLabsApiKey);
    const effectiveElevenModel = resolveElevenLabsModel(elevenLabsModel || cfg.elevenLabsModel || "scribe_v2");
    const effectiveCloudFastSkipCtc = cloudFastSkipCtc !== void 0 ? Boolean(cloudFastSkipCtc) : Boolean(cfg.cloudFastSkipCtc);
    const effectiveSmartFuseCustom = smartFuseCustomLyrics !== void 0 ? Boolean(smartFuseCustomLyrics) : cfg.smartFuseCustomLyrics !== false;
    const effectiveEnableSelfCorrection = enableSelfCorrection !== void 0 ? Boolean(enableSelfCorrection) : cfg.enableSelfCorrection !== false;
    const effectiveEnableSelfLearning = enableSelfLearning !== void 0 ? Boolean(enableSelfLearning) : cfg.enableSelfLearning !== false;
    const effectiveEnableCloudDistillation = enableCloudDistillation !== void 0 ? Boolean(enableCloudDistillation) : cfg.enableCloudDistillation !== false;
    const songHint = String(videoTitle || fileName || songTitle || path8.basename(targetAudio)).normalize("NFC").replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "").trim();
    const mashupInfo = lyricSource === "mashup-titles" ? parseMashupTitles(songHint, String(mashupTitlesText || "")) : lyricSource === "auto" ? parseMashupTitles(songHint) : { isMashup: false, hasMashupKeyword: false, titles: [] };
    const tStart = Date.now();
    const lrcCache = new LrclibCache(ctx.tempDir);
    const cachedLrc = lyricSource === "auto" && !mashupInfo.isMashup ? lrcCache.get(songHint) : null;
    let hintJsonPath = null;
    if (cachedLrc && (cachedLrc.syncedLyrics || cachedLrc.plainLyrics)) {
      const hintTitle = normalizeVi(extractSongMetadata(songHint).title);
      const cachedTitle = normalizeVi(cachedLrc.trackName || "");
      const hintWords = new Set(hintTitle.split(/\s+/).filter(Boolean));
      const cachedWords = new Set(cachedTitle.split(/\s+/).filter(Boolean));
      let shared = 0;
      for (const w of cachedWords) {
        if (hintWords.has(w)) shared++;
      }
      const titleMatchesHint = cachedWords.size === 0 || hintWords.size === 0 || shared / Math.max(1, Math.min(hintWords.size, cachedWords.size)) >= 0.5;
      if (titleMatchesHint) {
        hintJsonPath = path8.join(ctx.tempDir, `lrc_hint_${Date.now()}.json`);
        fs7.writeFileSync(hintJsonPath, JSON.stringify(cachedLrc), "utf8");
      }
    }
    const lyricsSessionRef = ctx.acquireActiveSession(targetAudio);
    const reqSecrets = [effectiveGeminiKey, effectiveElevenKey].filter(Boolean);
    ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
    try {
      const prefetched = prefetchId ? await ctx.prefetchManager.consume(prefetchId) : null;
      const prefetchedWordCount = Array.isArray(prefetched?.cloudOutcome?.data?.lines) ? prefetched.cloudOutcome.data.lines.reduce((acc, ln) => acc + (Array.isArray(ln?.syllables) && ln.syllables.length > 0 ? ln.syllables.length : tokenizeLyricWords(ln?.text || "").length), 0) : 0;
      const prefetchedHasCloudLines = Boolean(
        prefetched?.cloudOutcome?.ok && Array.isArray(prefetched.cloudOutcome.data?.lines) && prefetched.cloudOutcome.data.lines.length > 0 && prefetchedWordCount >= 8
      );
      const skipDryForFastCloud = Boolean(prefetchedHasCloudLines && effectiveCloudFastSkipCtc);
      const aiAudioPath = skipDryForFastCloud ? targetAudio : await ensureDryVocalsForAi(targetAudio, effectiveEnableDryVocal, jobId, effectiveVocalEngine, effectiveIsBatch ? -6 : 8);
      const candidateFetchPromise = prefetched && Array.isArray(prefetched.candidatePool) && prefetched.candidatePool.length > 0 ? Promise.resolve(prefetched.candidatePool) : lyricSource === "mashup-titles" || lyricSource === "auto" && mashupInfo.isMashup ? mashupInfo.titles.length > 0 ? fetchMultiSongCandidatePool(mashupInfo.titles, ctx.tempDir).catch(() => []) : Promise.resolve([]) : lyricSource === "auto" ? fetchSingleSongCandidatePool(songHint, ctx.tempDir).catch(() => cachedLrc ? [cachedLrc] : []) : Promise.resolve([]);
      let geminiFallbackNotice = "";
      let usedGeminiAsr = false;
      let asrEngineLabel = formatOfflineAsrLabel(selectedModel);
      let candidatePool = [];
      let whisperLines = null;
      let cloudTeacherRun = null;
      let cloudRescueRun = null;
      if (prefetchedHasCloudLines) {
        candidatePool = await candidateFetchPromise;
        whisperLines = prefetched.cloudOutcome.data.lines;
        usedGeminiAsr = true;
        const pModel = prefetched.cloudOutcome.data.modelUsed || "";
        asrEngineLabel = prefetched.cloudProvider === "elevenlabs" ? `ElevenLabs Scribe (${pModel} · song song)` : `Gemini Audio (${pModel} · song song nhạc gốc)`;
        cloudTeacherRun = {
          provider: prefetched.cloudProvider === "elevenlabs" ? "elevenlabs" : "gemini",
          modelUsed: pModel,
          mode: "parallel",
          lines: prefetched.cloudOutcome.data.lines
        };
      } else if (prefetched?.cloudOutcome?.error && prefetched.cloudProvider !== "none") {
        const reason = ctx.redactSecretText(String(prefetched.cloudOutcome.error), reqSecrets);
        geminiFallbackNotice = ` [${prefetched.cloudProvider === "elevenlabs" ? "ElevenLabs" : "Gemini"} fallback: ${reason.slice(0, 90)}]`;
        ctx.updateJobProgress(jobId, {
          lyricsProgress: 22,
          lyricsMsg: `Cloud AI song song lỗi (${reason.slice(0, 65)}) — tự chuyển sang AI Offline (${selectedModel})...`
        });
      }
      if (!usedGeminiAsr && effectiveUseEleven && effectiveElevenKey) {
        try {
          const inferredLang = inferCloudAsrLanguageCode(songHint, `${customLyricsText || ""} ${mashupTitlesText || ""}`);
          const [poolRes, elRes] = await Promise.all([
            candidateFetchPromise,
            transcribeWithElevenLabsScribe({
              audioPath: aiAudioPath,
              apiKey: effectiveElevenKey,
              model: effectiveElevenModel,
              languageCode: inferredLang,
              diarize: true,
              tempDir: ctx.tempDir,
              onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
            })
          ]);
          candidatePool = poolRes;
          if (elRes?.lines && elRes.lines.length > 0) {
            whisperLines = elRes.lines;
            usedGeminiAsr = true;
            asrEngineLabel = `ElevenLabs Scribe (${elRes.modelUsed})`;
            cloudTeacherRun = {
              provider: "elevenlabs",
              modelUsed: elRes.modelUsed || effectiveElevenModel,
              mode: "full",
              lines: elRes.lines
            };
          }
        } catch (elErr) {
          const reason = ctx.redactSecretText(
            elErr instanceof Error ? elErr.message : String(elErr),
            effectiveElevenKey
          );
          geminiFallbackNotice = ` [ElevenLabs fallback: ${reason.slice(0, 90)}]`;
          ctx.updateJobProgress(jobId, {
            lyricsProgress: 22,
            lyricsMsg: `ElevenLabs API lỗi (${reason.slice(0, 65)}) — chuyển sang AI dự phòng...`
          });
        }
      }
      if (!usedGeminiAsr && effectiveUseGemini && effectiveGeminiKey && effectiveGeminiMode === "full") {
        try {
          let fullGemRef = (lyricSource === "custom-paste" || lyricSource === "custom") && String(customLyricsText).trim()
            ? stripChordNotationFromText(String(customLyricsText)) || String(customLyricsText).trim()
            : void 0;
          if (!fullGemRef && lyricSource !== "whisper-only") {
            const fastPoolGem = await Promise.race([
              candidateFetchPromise,
              new Promise((resolve) => setTimeout(() => resolve(null), 2200))
            ]);
            if (Array.isArray(fastPoolGem) && fastPoolGem.length > 0) {
              fullGemRef = fastPoolGem
                .slice(0, 4)
                .map((c) => stripLrcTimestamps(c.plainLyrics || c.syncedLyrics || ""))
                .filter(Boolean)
                .join("\n---\n")
                .slice(0, 14e3);
            }
          }
          const [poolRes, gemRes] = await Promise.all([
            candidateFetchPromise,
            alignVocalsWithGeminiAudio({
              vocalsPath: aiAudioPath,
              apiKey: effectiveGeminiKey,
              model: effectiveGeminiModel,
              referenceLyrics: fullGemRef,
              pureAcoustic: !fullGemRef,
              songHint,
              tempDir: ctx.tempDir,
              onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
            })
          ]);
          candidatePool = poolRes;
          whisperLines = gemRes.lines;
          usedGeminiAsr = true;
          asrEngineLabel = `Gemini Audio (${gemRes.modelUsed})`;
          cloudTeacherRun = {
            provider: "gemini",
            modelUsed: gemRes.modelUsed || effectiveGeminiModel,
            mode: "full",
            lines: gemRes.lines
          };
        } catch (gemErr) {
          const reason = ctx.redactSecretText(
            gemErr instanceof Error ? gemErr.message : String(gemErr),
            effectiveGeminiKey
          );
          geminiFallbackNotice = ` [Gemini fallback: ${reason.slice(0, 90)}]`;
          ctx.updateJobProgress(jobId, {
            lyricsProgress: 22,
            lyricsMsg: `Gemini API l\u1ED7i (${reason.slice(0, 70)}) \u2014 \u0111ang t\u1EF1 \u0111\u1ED9ng chuy\u1EC3n sang AI Offline (${selectedModel})...`
          });
        }
      }
      if (!usedGeminiAsr) {
        let initialHotwords = "";
        if ((lyricSource === "custom-paste" || lyricSource === "custom") && String(customLyricsText).trim()) {
          initialHotwords = buildWhisperHotwordsFromText(String(customLyricsText), 380);
        } else if (lyricSource === "mashup-titles" || lyricSource === "auto") {
          const fastPool = await Promise.race([
            candidateFetchPromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 2500))
          ]);
          if (fastPool && fastPool.length > 0) {
            if (lyricSource === "auto" && !mashupInfo.isMashup) {
              const titleHint = extractSongMetadata(songHint).title;
              const exactFast = titleHint ? fastPool.filter((c) => isStrongTitleMatch(c.trackName, titleHint)) : [];
              initialHotwords = buildWhisperHotwordsFromCandidates(
                exactFast.length > 0 ? exactFast : fastPool,
                380
              );
            } else {
              initialHotwords = buildWhisperHotwordsFromCandidates(fastPool, 380);
            }
          } else if (hintJsonPath && cachedLrc) {
            initialHotwords = buildWhisperHotwordsFromCandidates([cachedLrc], 380);
          }
        }
        if (effectiveEnableSelfLearning) {
          try {
            const learnedPriors = buildLearningPriors();
            if (learnedPriors.hotwordsText) {
              initialHotwords = initialHotwords
                ? `${initialHotwords} ${learnedPriors.hotwordsText}`.slice(0, 2600)
                : learnedPriors.hotwordsText;
            }
          } catch {
          }
        }
        const effectiveWhisperModel = selectedModel === "sherpa-vi-30m" ? "large-v3-turbo" : selectedModel;
        const asrPriority = effectiveIsBatch ? -5 : 10;
        const asrPromise = runWhisperAligner(aiAudioPath, hintJsonPath, songHint, effectiveWhisperModel, jobId, initialHotwords || void 0, asrPriority, effectiveCtcEngine);
        const [poolRes, asrRes] = await Promise.all([
          candidateFetchPromise,
          asrPromise
        ]);
        candidatePool = poolRes;
        whisperLines = asrRes;
      }
      const vocalActivity = extractVocalActivityMap(aiAudioPath);
      let finalLines = [];
      let officialMatchedLines = [];
      let methodUsed = asrEngineLabel;
      let mashupSegments = [];
      let isPlainFallback = false;
      let activeCandidatePool = [];
      let activePoolIsMashup = false;
      let activePoolIsCustom = false;
      let singleCustomRawLines = null;
      let usedGlobalMonotonicCtc = false;
      const formatMashupMethod = (segs, prefix = "Mashup") => {
        const names = [...new Set(segs.map((s) => s.trackName))];
        const summary = names.slice(0, 4).join(" \xB7 ") + (names.length > 4 ? ` +${names.length - 4}` : "");
        return `${prefix} (${names.length} b\xE0i: ${summary}) + ${asrEngineLabel}`;
      };
      if ((lyricSource === "custom-paste" || lyricSource === "custom") && String(customLyricsText).trim()) {
        const multiCustom = parseCustomMultiSongText(String(customLyricsText));
        if (multiCustom && whisperLines && whisperLines.length > 0) {
          activeCandidatePool = multiCustom;
          activePoolIsMashup = true;
          activePoolIsCustom = true;
          const mRes = alignMashupWithWhisper(
            multiCustom,
            whisperLines,
            whisperLines[0]?.role || "Nam",
            {
              vocalActivity,
              isCustomLyricsPool: true,
              isCloudAsr: usedGeminiAsr,
              includeUnmatchedFallback: effectiveSmartFuseCustom
            }
          );
          if (mRes.segments.length > 0) {
            finalLines = mRes.lines;
            officialMatchedLines = mRes.matchedLines;
            mashupSegments = mRes.segments;
            methodUsed = formatMashupMethod(mRes.segments, "Mashup D\xE1n L\u1EDDi");
          } else {
            finalLines = whisperLines;
            methodUsed = `Custom Multi-Song Fallback + ${formatOfflineAsrLabel(selectedModel)}`;
          }
        } else {
          const cleanedPaste = stripChordNotationFromText(String(customLyricsText)) || String(customLyricsText).trim();
          const pasteMashupHintSingle = parseMashupTitles(songHint);
          if (!pasteMashupHintSingle.isMashup) {
            const parsedSingleRaw = parseLrcLines(cleanedPaste)
              .map((item) => String(item.text || "").trim())
              .filter((t) => t.length > 0 && !isMetadataCreditLine(t));
            if (parsedSingleRaw.length >= 6) {
              singleCustomRawLines = parsedSingleRaw;
            }
          }
          const customCandidate = {
            trackName: songHint,
            plainLyrics: cleanedPaste,
            source: "custom"
          };
          activeCandidatePool = [customCandidate];
          activePoolIsMashup = false;
          activePoolIsCustom = true;
          if (whisperLines && whisperLines.length > 0) {
            const defaultRole = whisperLines[0]?.role || "Nam";
            const pasteMashupHint = parseMashupTitles(songHint);
            const probeMashup = alignMashupWithWhisper([customCandidate], whisperLines, defaultRole, {
              vocalActivity,
              isCustomLyricsPool: false,
              isCloudAsr: usedGeminiAsr,
              includeUnmatchedFallback: effectiveSmartFuseCustom
            });
            const unconsumedWords = probeMashup.totalWordCount - probeMashup.consumedWordCount;
            const unconsumedRatio = unconsumedWords / Math.max(1, probeMashup.totalWordCount);
            const useMashupSafeCustom = probeMashup.segments.length > 0 && (pasteMashupHint.isMashup || unconsumedWords >= 22 && unconsumedRatio >= 0.22);
            if (useMashupSafeCustom) {
              let workingCustomPool = [customCandidate];
              let mRes = probeMashup;
              const customAcousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
              const hasSubstantialUnmatched = unconsumedWords >= 22 && unconsumedRatio >= 0.22 && segmentUnmatchedVocalRuns(customAcousticWords, probeMashup.consumedMask, {
                minWords: 12,
                minDurationSec: 4
              }).length > 0;
              if (hasSubstantialUnmatched) {
                ctx.updateJobProgress(jobId, {
                  lyricsProgress: 64,
                  lyricsMsg: "Ph\xE1t hi\u1EC7n th\xEAm b\xE0i h\xE1t kh\xE1c trong Mashup \u2014 \u0111ang t\u1EF1 d\xF2 l\u1EDDi b\xE0i h\xE1t c\xF2n l\u1EA1i..."
                });
                const discovered = await discoverSongsForUnmatchedSegments(
                  customAcousticWords,
                  probeMashup.consumedMask,
                  workingCustomPool,
                  { tempDir: ctx.tempDir }
                ).catch(() => []);
                if (discovered.length > 0) {
                  workingCustomPool = [customCandidate, ...discovered];
                  const mergedRes = alignMashupWithWhisper(workingCustomPool, whisperLines, defaultRole, {
                    vocalActivity,
                    isCustomLyricsPool: true,
                    isCloudAsr: usedGeminiAsr,
                    includeUnmatchedFallback: effectiveSmartFuseCustom
                  });
                  if (mergedRes.segments.length > 0 && mergedRes.consumedWordCount > probeMashup.consumedWordCount + 10) {
                    mRes = mergedRes;
                  }
                }
              }
              finalLines = mRes.lines;
              officialMatchedLines = mRes.matchedLines;
              mashupSegments = mRes.segments;
              activeCandidatePool = workingCustomPool;
              activePoolIsMashup = true;
              activePoolIsCustom = workingCustomPool.length === 1;
              methodUsed = formatMashupMethod(
                mRes.segments,
                workingCustomPool.length > 1 ? "Mashup D\xE1n L\u1EDDi + T\u1EF1 D\xF2" : "Mashup D\xE1n L\u1EDDi"
              );
            } else {
              finalLines = alignLrclibWithWhisper(customCandidate, whisperLines, defaultRole, {
                vocalActivity,
                isCustomLyrics: true
              });
              methodUsed = `Custom Lyrics + ${asrEngineLabel}`;
            }
          } else {
            finalLines = parseImportedSubtitleContent(cleanedPaste, ".txt");
            methodUsed = "Custom Lyrics";
            isPlainFallback = true;
          }
        }
      } else if (lyricSource === "whisper-only") {
        if (!whisperLines || whisperLines.length === 0) {
          return res.status(422).json({
            success: false,
            error: "Faster-Whisper did not detect vocals in this track."
          });
        }
            finalLines = whisperLines;
            methodUsed = usedGeminiAsr ? asrEngineLabel : `${formatOfflineAsrLabel(selectedModel)} (Chỉ nghe giọng hát)`;
      } else if (lyricSource === "mashup-titles" || lyricSource === "auto" && mashupInfo.isMashup) {
        if (!whisperLines || whisperLines.length === 0) {
          return res.status(422).json({
            success: false,
            error: "Faster-Whisper did not detect vocals in this Mashup track."
          });
        }
        const defaultRole = whisperLines[0]?.role || "Nam";
        const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
        let workingPool = [...candidatePool];
        let mRes = workingPool.length > 0 ? alignMashupWithWhisper(workingPool, whisperLines, defaultRole, { vocalActivity }) : {
          lines: whisperLines,
          matchedLines: [],
          segments: [],
          consumedWordCount: 0,
          totalWordCount: acousticWords.length,
          consumedMask: new Uint8Array(acousticWords.length)
        };
        const hasExplicitSeeds = lyricSource === "mashup-titles" && mRes.segments.length > 0;
        const unconsumedCount = mRes.totalWordCount - mRes.consumedWordCount;
        const unconsumedRatio = unconsumedCount / Math.max(1, mRes.totalWordCount);
        const minGapWords = hasExplicitSeeds ? 30 : 22;
        const minGapRatio = hasExplicitSeeds ? 0.3 : 0.25;
        const hasSubstantialUnmatchedRun = !hasExplicitSeeds || segmentUnmatchedVocalRuns(acousticWords, mRes.consumedMask, {
          minWords: 14,
          minDurationSec: 4.5
        }).length > 0;
        if (unconsumedCount >= minGapWords && unconsumedRatio >= minGapRatio && hasSubstantialUnmatchedRun) {
          ctx.updateJobProgress(jobId, {
            lyricsProgress: 64,
            lyricsMsg: "\u0110ang t\u1EF1 d\xF2 th\xEAm c\xE1c b\xE0i h\xE1t \u1EA9n trong Mashup (Lyrics.vn + LoiNhacSong + LRCLIB)..."
          });
          const discovered = await discoverSongsForUnmatchedSegments(
            acousticWords,
            mRes.consumedMask,
            workingPool,
            { tempDir: ctx.tempDir }
          ).catch(() => []);
          if (discovered.length > 0) {
            workingPool = [...workingPool, ...discovered];
            if (hasExplicitSeeds) {
              mRes = alignMashupWithWhisper(discovered, whisperLines, defaultRole, {
                vocalActivity,
                initialConsumedMask: mRes.consumedMask,
                existingLines: mRes.matchedLines,
                existingSegments: mRes.segments
              });
            } else {
              mRes = alignMashupWithWhisper(workingPool, whisperLines, defaultRole, { vocalActivity });
            }
          }
        }
        if (mRes.segments.length > 0) {
          finalLines = mRes.lines;
          officialMatchedLines = mRes.matchedLines;
          mashupSegments = mRes.segments;
          activeCandidatePool = workingPool;
          activePoolIsMashup = true;
          methodUsed = formatMashupMethod(mRes.segments, "Mashup");
        } else {
          finalLines = whisperLines;
          methodUsed = formatOfflineAsrLabel(selectedModel);
        }
      } else {
        let lrclibData = pickBestCandidate(candidatePool, whisperLines || [], songHint);
        if (!lrclibData && whisperLines && whisperLines.length > 0) {
          lrclibData = await fetchLRCLIB(songHint, ctx.tempDir, whisperLines, { acousticOnly: true }).catch(() => null);
          if (!lrclibData) {
            lrclibData = await fetchLyricsVn(songHint, ctx.tempDir, whisperLines).catch(() => null);
          }
          if (!lrclibData) {
            lrclibData = await fetchLoiNhacSong(songHint, ctx.tempDir, whisperLines).catch(() => null);
          }
        }
        const formatSourceLabel = (src) => src === "loinhacsong.pro" ? "LoiNhacSong.pro" : src === "lyrics.vn" ? "Lyrics.vn" : "LRCLIB";
        if (whisperLines && whisperLines.length > 0) {
          const defaultRole = whisperLines[0]?.role || "Nam";
          let aligned = null;
          let matchedCand = null;
          if (lrclibData) {
            const attempt = alignLrclibWithWhisper(lrclibData, whisperLines, defaultRole, { vocalActivity });
            if (attempt !== whisperLines && attempt.length > 0) {
              aligned = attempt;
              matchedCand = lrclibData;
            }
          }
          if (!aligned && candidatePool.length > 1) {
            const remaining = candidatePool.filter((c) => c !== lrclibData);
            const fallbackCand = pickBestCandidate(remaining, whisperLines, songHint);
            if (fallbackCand) {
              const retryAttempt = alignLrclibWithWhisper(fallbackCand, whisperLines, defaultRole, {
                vocalActivity
              });
              if (retryAttempt !== whisperLines && retryAttempt.length > 0) {
                aligned = retryAttempt;
                matchedCand = fallbackCand;
              }
            }
          }
          if (aligned && matchedCand) {
            finalLines = aligned;
            activeCandidatePool = [matchedCand];
            activePoolIsMashup = false;
            const sourceLabel = formatSourceLabel(matchedCand.source);
            methodUsed = `${sourceLabel} (${matchedCand.trackName || songHint}) + ${asrEngineLabel}`;
            if (songHint) {
              lrcCache.set(songHint, matchedCand);
            }
            const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
            if (acousticWords.length >= 90) {
              const wFullText = acousticWords.map((w) => w.text).join(" ");
              const cleanCandText = stripLrcTimestamps(matchedCand.syncedLyrics || matchedCand.plainLyrics || "");
              const metrics = computeLyricMatchMetrics(wFullText.slice(0, 5e3), cleanCandText.slice(0, 5e3));
              if (metrics.whisperBigramRecall < 0.28) {
                const seedRes = alignMashupWithWhisper([matchedCand], whisperLines, defaultRole, { vocalActivity });
                const unconsumedCount = seedRes.totalWordCount - seedRes.consumedWordCount;
                if (unconsumedCount >= 28 && unconsumedCount / Math.max(1, seedRes.totalWordCount) >= 0.32) {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: 64,
                    lyricsMsg: "Ph\xE1t hi\u1EC7n th\xEAm b\xE0i h\xE1t kh\xE1c trong audio \u2014 \u0111ang t\u1EF1 d\xF2 Mashup..."
                  });
                  const extraSongs = await discoverSongsForUnmatchedSegments(
                    acousticWords,
                    seedRes.consumedMask,
                    [matchedCand],
                    { tempDir: ctx.tempDir }
                  ).catch(() => []);
                  if (extraSongs.length > 0) {
                    const upgradedPool = [matchedCand, ...extraSongs];
                    const upgraded = alignMashupWithWhisper(
                      upgradedPool,
                      whisperLines,
                      defaultRole,
                      { vocalActivity }
                    );
                    const uniqueSongs = new Set(upgraded.segments.map((s) => normalizeVi(s.trackName)));
                    if (uniqueSongs.size >= 2 && upgraded.consumedWordCount > seedRes.consumedWordCount + 12) {
                      finalLines = upgraded.lines;
                      officialMatchedLines = upgraded.matchedLines;
                      mashupSegments = upgraded.segments;
                      activeCandidatePool = upgradedPool;
                      activePoolIsMashup = true;
                      methodUsed = formatMashupMethod(upgraded.segments, "Auto-Mashup");
                    }
                  }
                }
              }
            }
          } else {
            const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
            if (acousticWords.length >= 45) {
              ctx.updateJobProgress(jobId, {
                lyricsProgress: 64,
                lyricsMsg: "\u0110ang t\u1EF1 d\xF2 l\u1EDDi theo t\u1EEBng ph\xE2n \u0111o\u1EA1n h\xE1t (Lyrics.vn + LoiNhacSong + LRCLIB)..."
              });
              const discovered = await discoverSongsForUnmatchedSegments(
                acousticWords,
                new Uint8Array(acousticWords.length),
                candidatePool,
                { tempDir: ctx.tempDir }
              ).catch(() => []);
              if (discovered.length > 0) {
                const mRes = alignMashupWithWhisper(discovered, whisperLines, defaultRole, { vocalActivity });
                if (mRes.segments.length > 0) {
                  const uniqueSongNames = new Set(mRes.segments.map((s) => normalizeVi(s.trackName)));
                  if (uniqueSongNames.size === 1) {
                    const matchedTrackNorm = [...uniqueSongNames][0];
                    const singleCand = discovered.find((c) => normalizeVi(c.trackName || "") === matchedTrackNorm) || discovered[0];
                    const singleAligned = alignLrclibWithWhisper(singleCand, whisperLines, defaultRole, {
                      vocalActivity
                    });
                    if (singleAligned !== whisperLines && singleAligned.length > 0) {
                      finalLines = singleAligned;
                      activeCandidatePool = [singleCand];
                      activePoolIsMashup = false;
                      const sourceLabel = formatSourceLabel(singleCand.source);
                      methodUsed = `${sourceLabel} (${singleCand.trackName || songHint}) + ${formatOfflineAsrLabel(selectedModel)}`;
                    } else {
                      finalLines = mRes.lines;
                      officialMatchedLines = mRes.matchedLines;
                      mashupSegments = mRes.segments;
                      activeCandidatePool = discovered;
                      activePoolIsMashup = false;
                      methodUsed = formatMashupMethod(mRes.segments, "Auto-Matched");
                    }
                  } else {
                    finalLines = mRes.lines;
                    officialMatchedLines = mRes.matchedLines;
                    mashupSegments = mRes.segments;
                    activeCandidatePool = discovered;
                    activePoolIsMashup = true;
                    methodUsed = formatMashupMethod(mRes.segments, "Auto-Mashup");
                  }
                } else {
                  finalLines = whisperLines;
                  methodUsed = formatOfflineAsrLabel(selectedModel);
                }
              } else {
                finalLines = whisperLines;
                methodUsed = formatOfflineAsrLabel(selectedModel);
              }
            } else {
              finalLines = whisperLines;
              methodUsed = formatOfflineAsrLabel(selectedModel);
            }
          }
        } else if (lrclibData?.syncedLyrics) {
          const sourceLabel = formatSourceLabel(lrclibData.source);
          finalLines = parseImportedSubtitleContent(lrclibData.syncedLyrics, ".lrc");
          methodUsed = `${sourceLabel} Fallback (${lrclibData.trackName || songHint})`;
        } else if (lrclibData?.plainLyrics) {
          const sourceLabel = formatSourceLabel(lrclibData.source);
          finalLines = parseImportedSubtitleContent(lrclibData.plainLyrics, ".txt");
          methodUsed = `${sourceLabel} Plain Fallback (${lrclibData.trackName || songHint})`;
          isPlainFallback = true;
        } else {
          return res.status(422).json({
            success: false,
            error: "Could not transcribe vocals or locate synced lyrics for this track."
          });
        }
      }
      const hasOfflineFallbackLines = Boolean(
        !usedGeminiAsr && activeCandidatePool.length > 0 && finalLines.some((l) => l._isWhisperFallback)
      );
      const useMashupCtcSpotter = Boolean(
        effectiveEnableCtcSpotter && (activePoolIsMashup || activePoolIsCustom || hasOfflineFallbackLines)
      );
      if ((activePoolIsCustom || hasOfflineFallbackLines) && !activePoolIsMashup && officialMatchedLines.length === 0 && finalLines.length > 0) {
        officialMatchedLines = finalLines.filter((l) => !l._isWhisperFallback);
      }
      if (!useMashupCtcSpotter && !usedGeminiAsr && vocalActivity && whisperLines && whisperLines.length > 0 && activeCandidatePool.length > 0 && !isPlainFallback && finalLines.length > 0) {
        const defaultRole = finalLines[0]?.role || whisperLines[0]?.role || "Nam";
        const coverageRefLines = activePoolIsMashup && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
        const holes3A = findUncoveredVocalHoles(vocalActivity, coverageRefLines, {
          minHoleSec: 1.35,
          minActiveSec: 1,
          minActiveRatio: 0.55
        });
        if (holes3A.length > 0 && holes3A.length <= 8) {
          const holeSpecs3A = buildHoleRecoverySpecs(holes3A, coverageRefLines, activeCandidatePool, defaultRole);
          const targetedRes = await runTargetedHoleWhisper(
            aiAudioPath,
            holeSpecs3A,
            selectedModel,
            songHint,
            jobId,
            effectiveIsBatch ? -4 : 11
          ).catch(() => []);
          const enrichedWhisper = mergeHoleWordsIntoWhisperLines(whisperLines, targetedRes, defaultRole);
          if (enrichedWhisper !== whisperLines) {
            if (activePoolIsMashup) {
              const reAligned = alignMashupWithWhisper(activeCandidatePool, enrichedWhisper, defaultRole, {
                vocalActivity,
                isCustomLyricsPool: activePoolIsCustom,
                includeUnmatchedFallback: !activePoolIsCustom || effectiveSmartFuseCustom
              });
              if (reAligned.segments.length > 0 && (reAligned.matchedLines.length > officialMatchedLines.length || reAligned.matchedLines.length === officialMatchedLines.length && reAligned.consumedWordCount >= reAligned.lines.length)) {
                finalLines = reAligned.lines;
                officialMatchedLines = reAligned.matchedLines;
                mashupSegments = reAligned.segments;
              }
            } else if (activeCandidatePool[0]) {
              const reAligned = alignLrclibWithWhisper(activeCandidatePool[0], enrichedWhisper, defaultRole, {
                vocalActivity,
                isCustomLyrics: activePoolIsCustom
              });
              if (reAligned.length >= finalLines.length) {
                finalLines = reAligned;
              }
            }
          }
        }
      }
      if (!isPlainFallback && finalLines.length >= 6) {
        let dtwInput = finalLines;
        const officialKeys = activePoolIsMashup && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length ? new Set(officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)) : null;
        if (officialKeys || activePoolIsMashup && mashupSegments.length > 0) {
          dtwInput = finalLines.map((l) => {
            const tagged = { ...l };
            if (officialKeys && !officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)) {
              tagged._isWhisperFallback = true;
            }
            if (activePoolIsMashup && mashupSegments.length > 0) {
              const mid = 0.5 * (l.startTime + l.endTime);
              const seg = mashupSegments.find((s) => mid >= s.startTime - 0.15 && mid <= s.endTime + 0.15);
              if (seg) tagged._songTag = seg.trackName;
            }
            return tagged;
          });
        }
        const dtwRes = await runAcousticRepeatMatcher(aiAudioPath, dtwInput, jobId);
        if (dtwRes.repairedEvents.length > 0 && dtwRes.lines.length > 0) {
          finalLines = dtwRes.lines.map((l) => {
            const cleaned = { ...l };
            delete cleaned._songTag;
            return cleaned;
          });
          if (activePoolIsMashup || activePoolIsCustom || hasOfflineFallbackLines) {
            officialMatchedLines = finalLines.filter((l) => !l._isWhisperFallback);
          }
          methodUsed += ` + Acoustic DTW (${dtwRes.repairedEvents.length} \u0111o\u1EA1n l\u1EB7p)`;
        }
      }
      if (useMashupCtcSpotter && !isPlainFallback && vocalActivity && activeCandidatePool.length > 0 && finalLines.length > 0) {
        const hasFallbackAuditScope = activePoolIsMashup || activePoolIsCustom || hasOfflineFallbackLines;
        const coverageRef = hasFallbackAuditScope && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
        const spotHoles = findUncoveredVocalHoles(vocalActivity, coverageRef, {
          minHoleSec: 1.25,
          minActiveSec: 0.9,
          minActiveRatio: 0.5
        });
        const shouldAuditBoundaries = activeCandidatePool.length >= 1 && finalLines.length >= 3;
        if (spotHoles.length > 0 && spotHoles.length <= 12 || shouldAuditBoundaries) {
          const spotCandidates = buildPhraseSpotterCandidates(activeCandidatePool);
          if (spotCandidates.length > 0) {
            const holesWithContext = (spotHoles.length <= 12 ? spotHoles : []).map((h) => {
              let prevText = "";
              let nextText = "";
              for (const ln of coverageRef) {
                if (ln.endTime <= h.start + 0.35) prevText = ln.text;
                else if (!nextText && ln.startTime >= h.end - 0.35) nextText = ln.text;
              }
              return { startTime: h.start, endTime: h.end, prevText, nextText };
            });
            let auditLines = finalLines;
            if (hasFallbackAuditScope && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
              const officialKeys = new Set(
                officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
              );
              auditLines = finalLines.map(
                (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
              );
            }
            const spotRes = await runCtcPhraseSpotter(
              aiAudioPath,
              "spot-holes",
              {
                holes: holesWithContext,
                existingLines: shouldAuditBoundaries ? auditLines : [],
                candidates: spotCandidates,
                isCustomPool: activePoolIsCustom,
                isCloudAsr: usedGeminiAsr,
                defaultRole: finalLines[0]?.role || "Nam"
              },
              effectiveCtcEngine,
              jobId,
              effectiveIsBatch ? -4 : 11
            );
            let boundaryFixed = 0;
            let ghostsPurged = 0;
            const ghostSet = new Set(
              Array.isArray(spotRes?.ghostDeleteIndices) ? spotRes.ghostDeleteIndices.filter((n) => Number.isInteger(n) && n >= 0 && n < finalLines.length) : []
            );
            if (spotRes?.boundaryRepairs && spotRes.boundaryRepairs.length > 0 || ghostSet.size > 0) {
              const updated = auditLines.map((l) => ({ ...l }));
              for (const rep of spotRes?.boundaryRepairs || []) {
                const idx = Number(rep?.replaceIndex);
                if (!Number.isInteger(idx) || idx < 0 || idx >= updated.length || ghostSet.has(idx) || !rep.line?.text) {
                  continue;
                }
                updated[idx] = { ...rep.line, lineIndex: idx + 1, _isWhisperFallback: false };
                let prevKeepIdx = idx - 1;
                while (prevKeepIdx >= 0 && ghostSet.has(prevKeepIdx)) prevKeepIdx--;
                if (prevKeepIdx >= 0 && updated[prevKeepIdx].endTime > updated[idx].startTime - 0.04) {
                  const prevLine = updated[prevKeepIdx];
                  const oldStart = prevLine.startTime;
                  const oldEnd = prevLine.endTime;
                  const newEnd = Number(Math.max(oldStart + 0.35, updated[idx].startTime - 0.05).toFixed(3));
                  prevLine.endTime = newEnd;
                  if (prevLine.syllables && prevLine.syllables.length > 0) {
                    const oldSpan = Math.max(0.1, oldEnd - oldStart);
                    const newSpan = Math.max(0.1, newEnd - oldStart);
                    const needsRescale = prevLine.syllables.some((s) => s.endTime > newEnd + 0.02);
                    if (needsRescale) {
                      const scale = newSpan / oldSpan;
                      prevLine.syllables = prevLine.syllables.map((s) => {
                        const sSt = Number((oldStart + (s.startTime - oldStart) * scale).toFixed(3));
                        const sEt = Number(Math.max(sSt + 0.05, oldStart + (s.endTime - oldStart) * scale).toFixed(3));
                        return { ...s, startTime: sSt, endTime: sEt, durationCs: Math.max(5, Math.round((sEt - sSt) * 100)) };
                      });
                    }
                  }
                }
                let nextKeepIdx = idx + 1;
                while (nextKeepIdx < updated.length && ghostSet.has(nextKeepIdx)) nextKeepIdx++;
                if (nextKeepIdx < updated.length && updated[nextKeepIdx].startTime < updated[idx].endTime + 0.04) {
                  const nextLine = updated[nextKeepIdx];
                  const oldStart = nextLine.startTime;
                  const oldEnd = nextLine.endTime;
                  const newStart = Number(Math.min(oldEnd - 0.35, updated[idx].endTime + 0.05).toFixed(3));
                  if (newStart > oldStart) {
                    nextLine.startTime = newStart;
                    if (nextLine.syllables && nextLine.syllables.length > 0) {
                      const oldSpan = Math.max(0.1, oldEnd - oldStart);
                      const newSpan = Math.max(0.1, oldEnd - newStart);
                      const needsRescale = nextLine.syllables.some((s) => s.startTime < newStart - 0.02);
                      if (needsRescale) {
                        const scale = newSpan / oldSpan;
                        nextLine.syllables = nextLine.syllables.map((s) => {
                          const sSt = Number((newStart + (s.startTime - oldStart) * scale).toFixed(3));
                          const sEt = Number(Math.max(sSt + 0.05, newStart + (s.endTime - oldStart) * scale).toFixed(3));
                          return { ...s, startTime: sSt, endTime: sEt, durationCs: Math.max(5, Math.round((sEt - sSt) * 100)) };
                        });
                      }
                    }
                  }
                }
                boundaryFixed++;
              }
              const filtered = ghostSet.size > 0 ? updated.filter((_, idx) => !ghostSet.has(idx)).map((l, k) => ({ ...l, lineIndex: k + 1 })) : updated;
              ghostsPurged = updated.length - filtered.length;
              if (boundaryFixed > 0 || ghostsPurged > 0) {
                finalLines = filtered;
                if (hasFallbackAuditScope) {
                  officialMatchedLines = finalLines.filter(
                    (l) => !l._isWhisperFallback
                  );
                }
              }
            }
            const auditTagParts = [];
            if (boundaryFixed > 0) auditTagParts.push(`s\u1EEDa ${boundaryFixed} bi\xEAn`);
            if (ghostsPurged > 0) auditTagParts.push(`l\u1ECDc ${ghostsPurged} nhi\u1EC5u`);
            const auditSuffix = auditTagParts.length > 0 ? `, ${auditTagParts.join(", ")}` : "";
            if (spotRes?.spottedLines && spotRes.spottedLines.length > 0) {
              let mergeBase = finalLines;
              if (hasFallbackAuditScope && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
                const officialKeys = new Set(
                  officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
                );
                mergeBase = finalLines.map(
                  (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
                );
              }
              const merged = mergeRecoveredLinesIntoTimeline(mergeBase, spotRes.spottedLines);
              if (merged.addedCount > 0) {
                finalLines = merged.lines;
                if (hasFallbackAuditScope) {
                  officialMatchedLines = finalLines.filter(
                    (l) => !l._isWhisperFallback
                  );
                }
                methodUsed += ` + CTC Phrase-Spotter (+${merged.addedCount} c\xE2u${auditSuffix})`;
              } else if (auditTagParts.length > 0) {
                methodUsed += ` + CTC Audit (${auditTagParts.join(", ")})`;
              }
            } else if (auditTagParts.length > 0) {
              methodUsed += ` + CTC Audit (${auditTagParts.join(", ")})`;
            }
          }
        }
      }
      // Layer 3: Auto-Gated Global Monotonic CTC Forced Alignment (exact 100% single-song A->Z pasted lyrics,
      // e.g. ultra-fast Rap / spoken intros where Whisper misses 15-30% of bars!).
      // Protected by 4 strict acoustic/coverage gates inside ctc_phrase_spotter.py so partial copies
      // (half-song pastes, missing choruses) and cut/reordered remixes are ALWAYS rejected cleanly!
      if (
        singleCustomRawLines &&
        activePoolIsCustom &&
        activeCandidatePool.length === 1 &&
        !usedGeminiAsr &&
        !isPlainFallback &&
        enableForcedAlign !== false &&
        finalLines.length > 0
      ) {
        const pastedWordsCount = singleCustomRawLines.reduce((acc, ln) => acc + tokenizeLyricWords(ln).length, 0);
        const officialForCount = officialMatchedLines.length > 0 ? officialMatchedLines : finalLines.filter((l) => !l._isWhisperFallback);
        const matchedWordsCount = officialForCount.reduce((acc, ln) => acc + tokenizeLyricWords(ln.text || "").length, 0);
        const totalCurrentWords = finalLines.reduce((acc, ln) => acc + tokenizeLyricWords(ln.text || "").length, 0);
        const needsGlobalRescue = pastedWordsCount >= 40 && (matchedWordsCount < pastedWordsCount * 0.94 || totalCurrentWords < pastedWordsCount * 0.94);
        if (needsGlobalRescue) {
          try {
            const gmRes = await runCtcPhraseSpotter(
              aiAudioPath,
              "global-monotonic",
              {
                rawLines: singleCustomRawLines,
                defaultRole: finalLines[0]?.role || "Nam",
                ktvLeadMs: effectiveKtvLeadMs
              },
              effectiveCtcEngine,
              jobId,
              effectiveIsBatch ? -4 : 11
            );
            const gmWords = Number(gmRes?.metrics?.wordCount || 0);
            if (
              gmRes?.accepted &&
              Array.isArray(gmRes.lines) &&
              gmRes.lines.length >= 6 &&
              gmWords >= Math.max(matchedWordsCount + 10, Math.round(matchedWordsCount * 1.06))
            ) {
              finalLines = gmRes.lines;
              officialMatchedLines = gmRes.lines;
              usedGlobalMonotonicCtc = true;
              methodUsed = `Khớp thẳng CTC toàn bài (${gmWords} từ · ±20ms)`;
            }
          } catch {
          }
        }
      }
      if (effectiveUseGemini && effectiveGeminiKey && effectiveGeminiMode === "rescue" && !usedGeminiAsr && !usedGlobalMonotonicCtc && !isPlainFallback && vocalActivity && finalLines.length > 0) {
        const coverageRef = activePoolIsMashup && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
        const rescueHoles = findUncoveredVocalHoles(vocalActivity, coverageRef, {
          minHoleSec: 1.4,
          minActiveSec: 1,
          minActiveRatio: 0.55
        });
        if (rescueHoles.length > 0) {
          try {
            const holesWithCtx = rescueHoles.map((h) => {
              let prevText = "";
              let nextText = "";
              for (const ln of coverageRef) {
                if (ln.endTime <= h.start + 0.35) prevText = ln.text;
                else if (!nextText && ln.startTime >= h.end - 0.35) nextText = ln.text;
              }
              return { startTime: h.start, endTime: h.end, prevText, nextText };
            });
            const rescueRefLyrics = activeCandidatePool.length > 0
              ? activeCandidatePool
                  .map((c) => stripLrcTimestamps(c.plainLyrics || c.syncedLyrics || ""))
                  .filter(Boolean)
                  .join("\n---\n")
                  .slice(0, 14e3)
              : void 0;
            const rescueRes = await rescueVocalHolesWithGemini({
              vocalsPath: aiAudioPath,
              holes: holesWithCtx,
              apiKey: effectiveGeminiKey,
              model: effectiveGeminiModel,
              referenceLyrics: rescueRefLyrics,
              songHint,
              tempDir: ctx.tempDir,
              onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
            });
            if (rescueRes.lines.length > 0) {
              cloudRescueRun = {
                provider: "gemini",
                modelUsed: effectiveGeminiModel,
                mode: "rescue",
                lines: rescueRes.lines,
                studentWhisperLines: Array.isArray(whisperLines) ? whisperLines : []
              };
              let rescuedOfficial = activeCandidatePool.length > 0 ? [] : rescueRes.lines;
              if (activeCandidatePool.length > 0) {
                const defaultRole = finalLines[0]?.role || "Nam";
                const perClips = Array.isArray(rescueRes.clips) && rescueRes.clips.length > 0
                  ? rescueRes.clips
                  : [{ clip: { prevText: "", nextText: "" }, lines: rescueRes.lines }];
                for (const pc of perClips) {
                  const clipAsrWords = flattenWhisperToAcousticWords(pc.lines, defaultRole);
                  const regMatch = matchRegionWordsToOfficialPool(clipAsrWords, activeCandidatePool, {
                    prevLineText: pc.clip?.prevText || "",
                    nextLineText: pc.clip?.nextText || "",
                    defaultRole,
                    usedCloudAsr: true
                  });
                  if (regMatch.matchedLines.length > 0) {
                    rescuedOfficial.push(...regMatch.matchedLines);
                  } else {
                    const alignedRescue = alignMashupWithWhisper(
                      activeCandidatePool,
                      pc.lines,
                      defaultRole,
                      { vocalActivity, isCustomLyricsPool: activePoolIsCustom }
                    );
                    if (alignedRescue.matchedLines.length > 0) {
                      rescuedOfficial.push(...alignedRescue.matchedLines);
                    }
                  }
                }
              }
              if (rescuedOfficial.length > 0) {
                const taggedRescue = rescuedOfficial.map(
                  (l) => ({ ...l, _fromHoleRecovery: true, _isWhisperFallback: false })
                );
                let mergeBase = finalLines;
                if (activePoolIsMashup && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
                  const officialKeys = new Set(
                    officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
                  );
                  mergeBase = finalLines.map(
                    (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
                  );
                }
                const merged = mergeRecoveredLinesIntoTimeline(mergeBase, taggedRescue);
                if (merged.addedCount > 0) {
                  finalLines = merged.lines;
                  if (activePoolIsMashup) {
                    officialMatchedLines = finalLines.filter(
                      (l) => !l._isWhisperFallback
                    );
                  }
                  methodUsed += ` + Gemini Rescue (${rescueRes.rescuedClips} \u0111o\u1EA1n, +${merged.addedCount} c\xE2u)`;
                }
              }
            }
          } catch (rescueErr) {
            const reason = ctx.redactSecretText(
              rescueErr instanceof Error ? rescueErr.message : String(rescueErr),
              effectiveGeminiKey
            );
            geminiFallbackNotice = ` [Gemini Rescue skipped: ${reason.slice(0, 70)}]`;
          }
        }
      }
      const skipCtcFastCloud = Boolean(effectiveCloudFastSkipCtc && usedGeminiAsr && !isPlainFallback);
      let cloudGapRecoveredCount = 0;
      let directAsrFusedCount = 0;
      if (!usedGlobalMonotonicCtc && !isPlainFallback && (!activePoolIsCustom || effectiveSmartFuseCustom) && activeCandidatePool.length > 0 && whisperLines && whisperLines.length > 0 && finalLines.length > 0) {
        const fusionAsrWords = flattenWhisperToAcousticWords(whisperLines, finalLines[0]?.role || "Nam");
        const fusedRes = fuseAlignedLinesWithAsrEvidence(finalLines, fusionAsrWords, {
          isCloudAsr: usedGeminiAsr,
          isCustomLyrics: activePoolIsCustom,
          smartFuseCustomLyrics: activePoolIsCustom && effectiveSmartFuseCustom,
          vocalActivity,
          applyDirectlyWithoutCtc: skipCtcFastCloud || enableForcedAlign === false
        });
        finalLines = fusedRes.lines;
        cloudGapRecoveredCount = fusedRes.gapRecoveredCount;
        directAsrFusedCount = fusedRes.directAppliedCount;
      }
      let ctcAsrFusedCount = 0;
      let ctcPass1Snapshot = null;
      if (!usedGlobalMonotonicCtc && enableForcedAlign !== false && !skipCtcFastCloud && finalLines.length > 0) {
        const ctcMode = isPlainFallback ? "plain" : "anchored";
        let ctcHoleSpecs;
        let ctcInputLines = finalLines;
        if (!useMashupCtcSpotter && ctcMode === "anchored" && vocalActivity && activeCandidatePool.length > 0) {
          const coverageRefLines = activePoolIsMashup && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
          const remainingHoles = findUncoveredVocalHoles(vocalActivity, coverageRefLines, {
            minHoleSec: 1.3,
            minActiveSec: 0.95,
            minActiveRatio: 0.55
          });
          if (remainingHoles.length > 0 && remainingHoles.length <= 8) {
            const defaultRole = finalLines[0]?.role || "Nam";
            const built = buildHoleRecoverySpecs(
              remainingHoles,
              coverageRefLines,
              activeCandidatePool,
              defaultRole
            ).filter((s) => s.candidates.length > 0);
            if (built.length > 0) {
              ctcHoleSpecs = built;
              if (activePoolIsMashup && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
                const officialKeys = new Set(
                  officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
                );
                ctcInputLines = finalLines.map(
                  (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
                );
              }
            }
          }
        }
        const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
        const ctcLines = await runCtcForcedAligner(
          aiAudioPath,
          ctcInputLines,
          ctcMode,
          effectiveKtvLeadMs,
          jobId,
          ctcHoleSpecs,
          {
            ctcEngine: effectiveCtcEngine,
            beatAudioPath,
            disableBeatSnap: Boolean(req.body?.disableBeatSnap),
            disableAcousticOnset: Boolean(req.body?.disableAcousticOnset),
            priority: effectiveIsBatch ? -3 : 12
          }
        );
        if (ctcLines && ctcLines.length > 0) {
          ctcPass1Snapshot = ctcLines;
          finalLines = [...ctcLines];
          // Post-CTC Cloud ASR Gap Rescue:
          // When CTC shrinks a bloated pre-CTC anchor back to its true sung end (e.g. "Sắc son câu thề, mà người xưa bỏ"
          // ending at 1:31.41), a clean sung phrase already heard by ElevenLabs Scribe / Gemini Audio right after it
          // (e.g. "Bến theo chồng" at 1:31.50->1:35.46, conf 0.99) can become newly uncovered. Recover it cleanly!
          if (usedGeminiAsr && (!activePoolIsCustom || effectiveSmartFuseCustom) && Array.isArray(whisperLines) && whisperLines.length > 0 && finalLines.length > 0) {
            const postAsrWords = flattenWhisperToAcousticWords(whisperLines, finalLines[0]?.role || "Nam");
            const sortedPost = [...finalLines].sort((a, b) => a.startTime - b.startTime);
            const isCoveredPost = (w) => {
              const mid = 0.5 * (w.startTime + w.endTime);
              return sortedPost.some((ln) => mid >= ln.startTime - 0.14 && mid <= ln.endTime + 0.14);
            };
            const postRuns = [];
            let curPost = [];
            for (const w of postAsrWords) {
              if (isCoveredPost(w)) {
                if (curPost.length >= 2) postRuns.push(curPost);
                curPost = [];
                continue;
              }
              if (curPost.length > 0 && w.startTime - curPost[curPost.length - 1].endTime >= 1.1) {
                if (curPost.length >= 2) postRuns.push(curPost);
                curPost = [];
              }
              curPost.push(w);
            }
            if (curPost.length >= 2) postRuns.push(curPost);

            const postGapRecovered = [];
            // Restrict Post-CTC Cloud ASR Gap Rescue strictly to internal gaps between aligned lyrics
            // (never pulling in spoken intro/outro MC banter like "Xin cảm ơn quý vị" 7s after the final note).
            const songMinSt = Math.max(0, sortedPost[0].startTime - 1.5);
            const songMaxEt = sortedPost[sortedPost.length - 1].endTime + 1.5;
            const normWordTok = (w) => normalizeVi(String(w || "")).replace(/\s+/g, "").trim();
            for (const run of postRuns) {
              const { words: cleanRun } = stripDjStutterFromAcousticSpan(run);
              if (cleanRun.length < 2) continue;
              const subLines = splitAcousticRunIntoSubLines(cleanRun, 0.85, 7);
              for (const rawSub of subLines) {
                if (rawSub.length < 2) continue;
                // Trim 1-2 boundary words that duplicate the adjacent existing CTC line's edge
                // (e.g. orphan "Đò" at 95.52s when the very next line already starts with "Đò ơi! ...").
                let sub = [...rawSub];
                const rawSt = sub[0].startTime;
                const rawEt = sub[sub.length - 1].endTime;
                const prevAdj = sortedPost.filter((l) => l.endTime <= rawSt + 0.35).pop();
                const nextAdj = sortedPost.find((l) => l.startTime >= rawSt + 0.25 && l.startTime <= rawEt + 2.5);
                if (prevAdj && sub.length >= 3) {
                  const prevEndToks = tokenizeLyricWords(prevAdj.text || "").map(normWordTok).filter(Boolean);
                  for (let k = Math.min(2, prevEndToks.length, sub.length - 2); k >= 1; k--) {
                    const tail = prevEndToks.slice(-k);
                    const head = sub.slice(0, k).map((w) => normWordTok(w.text));
                    if (tail.every((t, idx) => t && t === head[idx])) {
                      sub = sub.slice(k);
                      break;
                    }
                  }
                }
                if (nextAdj && sub.length >= 3) {
                  const nextStartToks = tokenizeLyricWords(nextAdj.text || "").map(normWordTok).filter(Boolean);
                  for (let k = Math.min(2, nextStartToks.length, sub.length - 2); k >= 1; k--) {
                    const head = nextStartToks.slice(0, k);
                    const tail = sub.slice(-k).map((w) => normWordTok(w.text));
                    if (head.every((t, idx) => t && t === tail[idx])) {
                      sub = sub.slice(0, -k);
                      break;
                    }
                  }
                }
                if (sub.length < 2) continue;
                if (looksLikePureDjStutter(sub) || isWhisperHyphenOrVocalizationGibberish(sub)) continue;
                const txt = sub.map((w) => w.text).join(" ");
                if (WHISPER_HALLUCINATION_RE.test(txt)) continue;
                const st = sub[0].startTime;
                const et = sub[sub.length - 1].endTime;
                if (et < songMinSt || st > songMaxEt || et - st < 0.45) continue;
                const confs = sub.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
                const avgC = confs.length > 0 ? confs.reduce((a, b) => a + b, 0) / confs.length : 0.78;
                if (avgC < 0.72) continue;
                if (vocalActivity) {
                  const actSec = vocalActivity.getActiveSeconds(st, et);
                  const actRatio = vocalActivity.getActiveRatio(st, et);
                  if (actSec < 0.45 || (actRatio < 0.35 && actSec < 1.0)) continue;
                }
                const overlapsAny = sortedPost.some((ln) => Math.min(ln.endTime, et) - Math.max(ln.startTime, st) > 0.18);
                if (overlapsAny) continue;
                const built = buildAcousticSyllableLine(sub, finalLines[0]?.role || "Nam", finalLines.length + postGapRecovered.length + 1);
                built._fromCloudAsrGap = true;
                postGapRecovered.push(built);
              }
            }
            if (postGapRecovered.length > 0) {
              // Run fast CTC alignment on each newly recovered Cloud ASR gap line so its syllable timestamps lock ±20ms!
              postGapRecovered.sort((a, b) => a.startTime - b.startTime);
              let lastPlacedEnd = -1;
              for (let gIdx = 0; gIdx < postGapRecovered.length; gIdx++) {
                const gLine = postGapRecovered[gIdx];
                const prevNeighbor = sortedPost.filter((l) => l.endTime <= gLine.startTime + 0.15).pop();
                const nextNeighbor = sortedPost.find((l) => l.startTime >= gLine.startTime + 0.25);
                const nextGapLine = postGapRecovered[gIdx + 1];
                const lowerBound = Math.max(
                  prevNeighbor ? prevNeighbor.endTime + 0.02 : 0,
                  lastPlacedEnd >= 0 ? lastPlacedEnd + 0.02 : 0
                );
                const upperBound = Math.min(
                  nextNeighbor ? nextNeighbor.startTime - 0.02 : gLine.endTime + 0.5,
                  nextGapLine ? nextGapLine.startTime - 0.02 : gLine.endTime + 0.5
                );
                const rLo = Math.max(lowerBound, gLine.startTime - 0.25);
                const rHi = Math.min(upperBound, gLine.endTime + 0.35);
                let placed = gLine;
                if (rHi > rLo + 0.35) {
                  const regAligned = await runCtcForcedAligner(aiAudioPath, [gLine], "region", effectiveKtvLeadMs, jobId, void 0, {
                    ctcEngine: effectiveCtcEngine,
                    regionStart: rLo,
                    regionEnd: rHi,
                    beatAudioPath,
                    disableBeatSnap: Boolean(req.body?.disableBeatSnap),
                    disableAcousticOnset: Boolean(req.body?.disableAcousticOnset),
                    priority: effectiveIsBatch ? -3 : 12
                  }).catch(() => null);
                  if (regAligned && regAligned.length > 0 && regAligned[0].syllables?.length) {
                    placed = { ...regAligned[0], _fromCloudAsrGap: true };
                  }
                }
                lastPlacedEnd = Math.max(lastPlacedEnd, placed.endTime || gLine.endTime);
                finalLines.push(placed);
                cloudGapRecoveredCount++;
              }
              finalLines.sort((a, b) => a.startTime - b.startTime);
              finalLines.forEach((l, idx) => { l.lineIndex = idx + 1; });
            }
          }
          ctcAsrFusedCount = ctcLines.filter((l) => l._asrFusedApplied).length;
          const fusionNotes = [];
          if (ctcAsrFusedCount > 0) fusionNotes.push(`s\u1EEDa ${ctcAsrFusedCount} c\xE2u theo gi\u1ECDng h\xE1t`);
          if (cloudGapRecoveredCount > 0) fusionNotes.push(`+${cloudGapRecoveredCount} c\xE2u t\u1EEB Cloud ASR`);
          const fusionLabel = asrEngineLabel.includes("ElevenLabs") ? "H\u1EE3p nh\u1EA5t Scribe" : asrEngineLabel.includes("Gemini") ? "H\u1EE3p nh\u1EA5t Gemini" : "H\u1EE3p nh\u1EA5t gi\u1ECDng h\xE1t";
          const fusionSuffix = fusionNotes.length > 0 ? ` \xB7 ${fusionLabel} (${fusionNotes.join(", ")})` : "";
          methodUsed += ` + ${effectiveCtcEngine === "wav2vec2_en" ? "Karamax Sync Global" : "Karamax Sync Pro"} (±14ms${fusionSuffix})`;
        }
      } else if (skipCtcFastCloud) {
        const fastFusionNotes = [];
        if (directAsrFusedCount > 0) fastFusionNotes.push(`s\u1EEDa ${directAsrFusedCount} c\xE2u theo gi\u1ECDng h\xE1t`);
        if (cloudGapRecoveredCount > 0) fastFusionNotes.push(`+${cloudGapRecoveredCount} c\xE2u`);
        methodUsed += fastFusionNotes.length > 0 ? ` (Ch\u1EBF \u0111\u1ED9 Nhanh \xB7 H\u1EE3p nh\u1EA5t ${fastFusionNotes.join(", ")})` : " (Ch\u1EBF \u0111\u1ED9 Nhanh)";
      }
      finalLines = finalLines.map((l) => {
        const clean = { ...l };
        delete clean._isWhisperFallback;
        delete clean._transferredByAcousticDtw;
        delete clean._fromHoleRecovery;
        delete clean._asrAltText;
        delete clean._asrAltRole;
        delete clean._asrAltConfidence;
        delete clean._asrIsCloud;
        delete clean._asrIsCustom;
        delete clean._asrAltIsPureReplace;
        delete clean._asrFusedApplied;
        delete clean._fromCloudAsrGap;
        delete clean._fromCloudAsr;
        return clean;
      });
      let splitMaxWords = 7;
      if (usedGlobalMonotonicCtc && finalLines.length >= 6) {
        let totalW = 0;
        let totalD = 0;
        for (const ln of finalLines) {
          const d = Math.max(0.1, Number(ln.endTime || 0) - Number(ln.startTime || 0));
          const w = Array.isArray(ln.syllables) ? ln.syllables.length : tokenizeLyricWords(ln.text || "").length;
          if (d <= 6.0 && w >= 2) {
            totalW += w;
            totalD += d;
          }
        }
        if (totalD > 5 && totalW / totalD >= 4.2) {
          splitMaxWords = 10;
        }
      }
      finalLines = normalizeLyricsTimestamps(splitLongLyricLines(finalLines, splitMaxWords));
      let selfCorrectionReport = null;
      if ((effectiveEnableSelfCorrection || effectiveEnableSelfLearning) && !isPlainFallback && finalLines.length > 0) {
        try {
          const beatPathForPass2 = resolveBeatAudioPath(req.body, targetAudio);
          const scRes = await runPass2SelfCorrection({
            vocalsPath: aiAudioPath,
            lines: finalLines,
            vocalActivity,
            primaryCtcEngine: effectiveCtcEngine,
            ktvLeadMs: effectiveKtvLeadMs,
            beatAudioPath: beatPathForPass2,
            jobId,
            allowTextFixes: lyricSource !== "custom-paste" && lyricSource !== "custom",
            enableSelfCorrection: effectiveEnableSelfCorrection && enableForcedAlign !== false && !skipCtcFastCloud,
            enableSelfLearning: effectiveEnableSelfLearning,
            onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg }),
            runRegionAligner: async ({ vocalsPath: vp, lines: sliceLines, regionStart, regionEnd, ctcEngine: eng, ktvLeadMs: lead, beatAudioPath: bp, jobId: jid }) => {
              return runCtcForcedAligner(vp, sliceLines, "region", lead, jid, void 0, {
                ctcEngine: eng,
                regionStart,
                regionEnd,
                beatAudioPath: bp,
                priority: effectiveIsBatch ? -2 : 13
              });
            }
          });
          if (scRes?.lines && scRes.lines.length > 0) {
            finalLines = normalizeLyricsTimestamps(scRes.lines);
            selfCorrectionReport = scRes.report;
            const scParts = [];
            if (scRes.report.repairedLines > 0) scParts.push(`sửa ${scRes.report.repairedLines} câu`);
            if (scRes.report.tailsExtended > 0) scParts.push(`kéo ${scRes.report.tailsExtended} chữ ngân`);
            if (scRes.report.lexiconFixedCount > 0) scParts.push(`sửa ${scRes.report.lexiconFixedCount} từ`);
            if (Math.abs(scRes.report.appliedStartBiasMs) >= 5) {
              scParts.push(`học nhịp ${scRes.report.appliedStartBiasMs > 0 ? "+" : ""}${scRes.report.appliedStartBiasMs}ms`);
            }
            if (scParts.length > 0) {
              methodUsed += ` + Tự tối ưu Lượt 2 (${scParts.join(" · ")})`;
            }
          }
        } catch {
        }
      }
      let cloudDistillationReport = null;
      if (effectiveEnableSelfLearning && effectiveEnableCloudDistillation && (cloudTeacherRun || cloudRescueRun)) {
        try {
          const activeCloud = cloudTeacherRun || cloudRescueRun;
          const distRes = learnFromCloudTeacherRun({
            provider: activeCloud.provider,
            modelUsed: activeCloud.modelUsed,
            mode: activeCloud.mode,
            songTitle: songHint,
            vocalsPath: aiAudioPath,
            audioSourcePath: String(req.body?.audioPath || ""),
            teacherLines: activeCloud.lines,
            studentWhisperLines: activeCloud.studentWhisperLines || [],
            ctcAlignedLines: ctcPass1Snapshot || [],
            officialLines: finalLines,
            ktvLeadMs: effectiveKtvLeadMs
          });
          if (distRes?.ok) {
            cloudDistillationReport = {
              provider: distRes.provider,
              mode: distRes.mode,
              wordDurSamples: distRes.wordDurSamples,
              phoneticAliasesLearned: distRes.phoneticAliasesLearned,
              hotwordsLearned: distRes.hotwordsLearned,
              teacherTimingDeltas: distRes.teacherTimingDeltas,
              meanTeacherDeltaMs: distRes.meanTeacherDeltaMs
            };
            const dParts = [];
            if (distRes.wordDurSamples > 0) dParts.push(`+${distRes.wordDurSamples} mẫu tách từ`);
            if (distRes.phoneticAliasesLearned > 0) dParts.push(`+${distRes.phoneticAliasesLearned} dò âm`);
            if (distRes.hotwordsLearned > 0) dParts.push(`+${distRes.hotwordsLearned} từ khóa`);
            if (dParts.length > 0) {
              const pName = distRes.provider === "elevenlabs" ? "ElevenLabs" : "Gemini";
              methodUsed += ` + Tự học từ ${pName} (${dParts.join(" · ")})`;
            }
          }
        } catch {
        }
      }
      ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Lyrics alignment complete!" });
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        modelUsed: `${methodUsed}${geminiFallbackNotice}${req.body?._smartLyricNote ? ` · ${req.body._smartLyricNote}` : ""}`,
        mashupSegments,
        selfCorrectionReport,
        cloudDistillationReport,
        lines: finalLines
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: ctx.redactSecretText(err instanceof Error ? err.message : String(err), effectiveGeminiKey)
      });
    } finally {
      ctx.releaseExtraSecrets(reqSecrets);
      ctx.releaseActiveSession(lyricsSessionRef);
      if (hintJsonPath && fs7.existsSync(hintJsonPath)) {
        try {
          fs7.unlinkSync(hintJsonPath);
        } catch {
        }
      }
    }
  });
}
