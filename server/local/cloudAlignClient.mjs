// Karamax Commercial Cloud Alignment Client (v1.5.0 — Multi-VPS CPU + 40KB Region Clip + BYOK Self-Verify + Local Multilingual)
// Mounted exclusively in `--target=client-commercial` (zero server/brain imports!)
// and optionally activated at runtime in `--target=dev` when `useCloudAlign` is enabled.

import crypto from "crypto";
import { Router } from "express";
import fs from "fs";
import path from "path";
import { runByokRegionWithSelfVerify, verifyAndRescueFullSongByok } from "./byokRegionHelper.mjs";
import {
  buildAudioStatKey,
  callCloudJson,
  compressAudioToBuffer,
  compressAudioToMp3Base64,
  createSessionLruCache,
  startSmoothProgressTicker,
  submitAlignAsyncMultipart
} from "./cloudTransport.mjs";
import { alignVocalsWithGeminiAudio, resolveActiveGeminiModel } from "./geminiAudioAligner.mjs";
import { isForeignMultilingualRequest, isLocalMultilingualPackInstalled, runLocalMultilingualScript } from "./localMultilingualRunner.mjs";
import { normalizeLyricsTimestamps, sanitizeHomoglyphsAndUnicode, splitLongLyricLines } from "./subtitles.mjs";
import { inferCloudAsrLanguageCode, resolveElevenLabsModel, transcribeWithElevenLabsScribe } from "#runtime/parallelPipeline.mjs";

const MAX_CLOUD_REGION_SEC = 45;
const MIN_DRY_VOCAL_BYTES = 10 * 1024;

export function resolvePreferredAiAudioPath(body = {}, cfg = {}) {
  const rawAudio = String(body.vocalsPath || body.audioPath || "").trim();
  const preferDry =
    body.useRawVocals !== true &&
    (body.enableDryVocal !== void 0 ? Boolean(body.enableDryVocal) : cfg.enableDryVocal !== false);
  if (preferDry) {
    const explicitDry = String(body.vocalsDryPath || "").trim();
    if (explicitDry && fs.existsSync(explicitDry)) {
      try {
        if (fs.statSync(explicitDry).size >= MIN_DRY_VOCAL_BYTES) return explicitDry;
      } catch {}
    }
    if (rawAudio && /^vocals\.(flac|wav|mp3|m4a)$/i.test(path.basename(rawAudio))) {
      const dir = path.dirname(rawAudio);
      for (const name of ["vocals_dry.flac", "vocals_dry.wav"]) {
        const candidate = path.join(dir, name);
        if (fs.existsSync(candidate)) {
          try {
            if (fs.statSync(candidate).size >= MIN_DRY_VOCAL_BYTES) return candidate;
          } catch {}
        }
      }
    }
  }
  return rawAudio;
}

function enforceLocalFreeTrialGuard(ctx, res) {
  const lic = ctx.licenseGuard?.verifyLocalLicense?.();
  if (lic && !lic.isPro && lic.freeTrialExpired) {
    const days = lic.freeTrialDays || 3;
    const msg = `Tài khoản Miễn phí đã hết hạn dùng thử ${days} ngày. Vui lòng nâng cấp Karamax Pro để tiếp tục sử dụng.`;
    res.status(402).json({
      ok: false,
      success: false,
      code: "FREE_TRIAL_EXPIRED",
      freeTrialExpired: true,
      freeTrialDays: days,
      error: msg,
      message: msg
    });
    return true;
  }
  return false;
}

export function createCloudAlignRouter(ctx) {
  const router = Router();
  const sessionCache = createSessionLruCache();

  router.post("/api/ai/prefetch-start", (_req, res) => {
    return res.json({ success: true, prefetchId: null, cloudMode: true });
  });

  // Main Full-Track AI Alignment (BYOK + Self-Verify OR Local Multilingual OR Karamax Cloud [NT 30K] CPU Pool)
  router.post(["/api/ai/lyrics-align", "/api/ai/gemini-lyrics"], async (req, res) => {
    if (enforceLocalFreeTrialGuard(ctx, res)) return;
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const body = req.body || {};
    const jobId = body.jobId ? String(body.jobId) : void 0;
    const cfg = ctx.loadConfig();
    const rawAudio = String(body.vocalsPath || body.audioPath || "").trim();
    const targetAudio = resolvePreferredAiAudioPath(body, cfg);
    if (!targetAudio || !fs.existsSync(targetAudio)) {
      return res.status(400).json({ success: false, error: `Không tìm thấy file vocal: ${targetAudio}` });
    }
    const customLyricsText = sanitizeHomoglyphsAndUnicode(String(body.customLyricsText || ""));
    const normLyricsKey = customLyricsText.toLowerCase().replace(/\s+/g, " ").trim();
    const songHint = String(body.videoTitle || body.fileName || body.songTitle || path.basename(rawAudio || targetAudio))
      .normalize("NFC")
      .replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "")
      .trim();

    const effectiveKtvLeadMs = body.ktvLeadMs !== void 0 && Number.isFinite(Number(body.ktvLeadMs))
      ? Number(body.ktvLeadMs)
      : cfg.ktvLeadMs ?? 15;
    const useEleven = body.useElevenLabsScribe !== void 0 ? Boolean(body.useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
    const useGemini = useEleven ? false : (body.useGeminiAudio !== void 0 ? Boolean(body.useGeminiAudio) : Boolean(cfg.useGeminiAudio));
    const geminiMode = String(body.geminiMode || cfg.geminiMode || "rescue");
    const elevenKey = ctx.resolveEffectiveElevenLabsKey(body.elevenLabsApiKey, cfg.elevenLabsApiKey);
    const geminiKey = ctx.resolveEffectiveGeminiKey(body.geminiApiKey, cfg.geminiApiKey);
    const cacheKey = crypto
      .createHash("sha256")
      .update(`align|${buildAudioStatKey(targetAudio)}|${normLyricsKey}|${effectiveKtvLeadMs}|${useEleven}|${useGemini}|${body.language || "auto"}`)
      .digest("hex");

    const cachedHit = !body.forceRefresh ? sessionCache.get(cacheKey) : null;
    if (cachedHit) {
      ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Đã tải ngay kết quả khớp lời từ bộ nhớ đệm!" });
      return res.json({ ...cachedHit, cached: true, elapsedSeconds: "0.0" });
    }

    const reqSecrets = [elevenKey, geminiKey].filter(Boolean);
    const sessionRef = ctx.acquireActiveSession(targetAudio);
    ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
    const t0 = Date.now();
    let activeTicker = null;
    const stopActiveTicker = () => {
      if (activeTicker) {
        activeTicker.stop();
        activeTicker = null;
      }
    };
    const onResClose = () => {
      if (!res.writableEnded) stopActiveTicker();
    };
    res.on("close", onResClose);

    try {
      let localOrByokLines = null;
      let engineLabel = "";
      let isByokRun = false;

      // Branch A1: Customer BYOK (#2) + Automatic Uncovered-Hole Re-Listen -> Cloud #3 Postprocess ($0 Worker CPU!)
      // Gracefully falls back to Karamax Cloud [NT 30K] if the customer's BYOK key is out of quota / invalid.
      try {
        if (useEleven && elevenKey) {
          ctx.updateJobProgress(jobId, { lyricsProgress: 18, lyricsMsg: "BYOK: Đang chạy ElevenLabs Scribe bằng khóa của bạn..." });
          const inferredLang = inferCloudAsrLanguageCode(songHint, `${customLyricsText} ${body.mashupTitlesText || ""}`);
          const elModel = resolveElevenLabsModel(body.elevenLabsModel || cfg.elevenLabsModel || "scribe_v2");
          const elRes = await transcribeWithElevenLabsScribe({
            audioPath: targetAudio,
            apiKey: elevenKey,
            model: elModel,
            languageCode: inferredLang,
            diarize: true,
            tempDir: ctx.tempDir,
            onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
          });
          if (Array.isArray(elRes?.lines) && elRes.lines.length > 0) {
            const verified = await verifyAndRescueFullSongByok(ctx, {
              audioPath: targetAudio,
              initialLines: elRes.lines,
              customLyricsText,
              songHint,
              useEleven: true,
              elevenKey,
              elevenModel: elModel
            });
            localOrByokLines = verified.lines;
            isByokRun = true;
            engineLabel = `BYOK ElevenLabs (${elRes.modelUsed || "scribe_v2"})${verified.rescuedHoles > 0 ? ` + bù ${verified.rescuedHoles} đoạn` : ""} + Karamax #3`;
          }
        } else if (useGemini && geminiKey && geminiMode === "full") {
          ctx.updateJobProgress(jobId, { lyricsProgress: 18, lyricsMsg: "BYOK: Đang chạy Gemini Audio bằng khóa của bạn..." });
          const gemModel = resolveActiveGeminiModel(String(body.geminiModel || cfg.geminiModel || "gemini-flash-latest"));
          const gemRes = await alignVocalsWithGeminiAudio({
            vocalsPath: targetAudio,
            apiKey: geminiKey,
            model: gemModel,
            referenceLyrics: customLyricsText.trim() || void 0,
            pureAcoustic: !customLyricsText.trim(),
            songHint,
            tempDir: ctx.tempDir,
            onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
          });
          if (Array.isArray(gemRes?.lines) && gemRes.lines.length > 0) {
            const verified = await verifyAndRescueFullSongByok(ctx, {
              audioPath: targetAudio,
              initialLines: gemRes.lines,
              customLyricsText,
              songHint,
              useGemini: true,
              geminiKey,
              geminiModel: gemModel
            });
            localOrByokLines = verified.lines;
            isByokRun = true;
            engineLabel = `BYOK Gemini (${gemRes.modelUsed || "gemini"})${verified.rescuedHoles > 0 ? ` + bù ${verified.rescuedHoles} đoạn` : ""} + Karamax #3`;
          }
        }
      } catch (byokErr) {
        const bMsg = ctx.redactSecretText(byokErr instanceof Error ? byokErr.message : String(byokErr), reqSecrets);
        console.warn(`[cloudAlignClient] BYOK failed (${bMsg}) -> auto-fallback to Karamax Cloud [NT 30K]`);
        ctx.updateJobProgress(jobId, { lyricsProgress: 24, lyricsMsg: "Khóa BYOK hết hạn mức/lỗi — tự động chuyển sang Karamax Cloud [NT 30K]..." });
      }

      // Branch A2: Optional Local Public Multilingual Pack (99 foreign languages on customer PC -> Cloud #3)
      const requestedWhisperModel = body.whisperModel || cfg.whisperModel || "large-v3-turbo";
      const requestedCtcEngine = body.ctcAlignEngine || body.ctcEngine || cfg.ctcAlignEngine || cfg.ctcEngine || "wav2vec2_vi";
      if (
        !localOrByokLines &&
        isForeignMultilingualRequest({
          language: body.language,
          whisperModel: requestedWhisperModel,
          ctcEngine: requestedCtcEngine,
          customLyricsText,
          songHint
        }) &&
        isLocalMultilingualPackInstalled()
      ) {
        const mlRes = await runLocalMultilingualScript(ctx, {
          audioPath: targetAudio,
          language: body.language || "auto",
          model: requestedWhisperModel,
          prompt: songHint,
          jobId,
          onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
        });
        if (Array.isArray(mlRes?.lines) && mlRes.lines.length > 0) {
          localOrByokLines = mlRes.lines;
          engineLabel = `${mlRes.engine} + Karamax #3`;
        }
      }

      if (localOrByokLines) {
        activeTicker = startSmoothProgressTicker(ctx, jobId, {
          startPct: 86,
          softCapPct: 95,
          hardCapPct: 97,
          tauSec: 5,
          intervalMs: 500,
          resolveMessage: () => "Đang chuẩn hóa nhịp từ qua Karamax Cloud..."
        });
        const ppRes = await callCloudJson(ctx, "/v1/align/postprocess", {
          rawLines: localOrByokLines,
          lines: localOrByokLines,
          customLyricsText,
          ktvLeadMs: effectiveKtvLeadMs,
          songTitle: songHint
        }, { timeoutMs: 30_000 });
        stopActiveTicker();
        if (!ppRes.ok && (ppRes.status === 401 || ppRes.status === 402 || ppRes.status === 429)) {
          return res.status(ppRes.status).json(ppRes.data);
        }
        const finalLines = ppRes.ok && Array.isArray(ppRes.data?.lyricsLines) && ppRes.data.lyricsLines.length > 0
          ? ppRes.data.lyricsLines
          : normalizeLyricsTimestamps(splitLongLyricLines(localOrByokLines, 7));
        const aiReceipt = ppRes.data?.aiReceipt || "";
        if (ctx.accountStore && finalLines.length > 0) {
          ctx.accountStore.recordAiUsage({
            projectId: body.projectId || "",
            vocalsPath: targetAudio,
            videoPath: body.videoPath || "",
            songTitle: songHint,
            aiReceipt,
            source: isByokRun ? "karamax_byok_ai" : "karamax_local_multilingual"
          });
        }
        ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Hoàn tất đồng bộ phụ đề!" });
        const outPayload = {
          success: true,
          ok: true,
          cloudMode: true,
          byok: isByokRun,
          engine: engineLabel,
          lines: finalLines,
          lyricsLines: finalLines,
          aiReceipt,
          elapsedSeconds: ((Date.now() - t0) / 1000).toFixed(1)
        };
        sessionCache.set(cacheKey, outPayload);
        return res.json(outPayload);
      }

      // Branch B: Standard Karamax Cloud AI Sync (Binary Multipart + Async Job Polling + Retry Backoff)
      activeTicker = startSmoothProgressTicker(ctx, jobId, {
        startPct: 12,
        softCapPct: 24,
        hardCapPct: 26,
        tauSec: 3,
        intervalMs: 450,
        resolveMessage: () => "Đang nén vocal chuẩn 16kHz Lossless gửi Karamax Cloud..."
      });
      const compressed = await compressAudioToBuffer(targetAudio, ctx.tempDir, {
        registerProcess: ctx.registerSubprocess,
        jobId
      });
      stopActiveTicker();

      const kbLabel = Math.max(1, Math.round(compressed.sizeBytes / 1024));
      const bytesPerSec = String(compressed.audioFileName || "").endsWith(".flac") ? 14000 : 10000;
      const estAudioSec = Math.max(30, compressed.sizeBytes / bytesPerSec);
      const estTauSec = Math.max(12, Math.min(42, estAudioSec * 0.1 + 7));
      activeTicker = startSmoothProgressTicker(ctx, jobId, {
        startPct: 28,
        softCapPct: 93,
        hardCapPct: 97,
        tauSec: estTauSec,
        intervalMs: 650,
        resolveMessage: (pct) => {
          if (pct < 40) return `Đang tải âm thanh vocal nhị phân lên Karamax Cloud (${kbLabel} KB)...`;
          if (pct < 60) return "AI Karamax đang nhận diện giọng hát & lời bài hát...";
          if (pct < 80) return "AI Karamax đang căn khớp từng âm tiết theo nhịp hát...";
          if (pct < 92) return "Đang tinh chỉnh mốc thời gian & kiểm tra câu hát...";
          return "Đang hoàn tất đồng bộ phụ đề từ Karamax Cloud...";
        }
      });

      const idempotencyKey = `kmx_${cacheKey.slice(0, 24)}_${jobId || Date.now()}`;
      const cloudRes = await submitAlignAsyncMultipart(ctx, {
        audioBuffer: compressed.audioBuffer,
        audioFileName: compressed.audioFileName,
        customLyricsText,
        idempotencyKey,
        options: {
          songTitle: songHint,
          videoTitle: body.videoTitle || songHint,
          fileName: body.fileName || path.basename(rawAudio || targetAudio),
          lyricSource: body.lyricSource || (customLyricsText ? "custom" : "auto"),
          mashupTitlesText: String(body.mashupTitlesText || ""),
          enableDryVocal: false,
          enableForcedAlign: body.enableForcedAlign !== false,
          ktvLeadMs: effectiveKtvLeadMs,
          ctcEngine: requestedCtcEngine,
          ctcAlignEngine: requestedCtcEngine,
          whisperModel: requestedWhisperModel,
          smartFuseCustomLyrics: body.smartFuseCustomLyrics !== void 0 ? Boolean(body.smartFuseCustomLyrics) : cfg.smartFuseCustomLyrics !== false,
          language: body.language || "auto"
        }
      });
      stopActiveTicker();

      if (!cloudRes.ok) {
        return res.status(cloudRes.status).json(cloudRes.data);
      }

      const d = cloudRes.data || {};
      const lines = Array.isArray(d.lyricsLines) ? d.lyricsLines : Array.isArray(d.lines) ? d.lines : [];
      if (ctx.accountStore && lines.length > 0) {
        ctx.accountStore.recordAiUsage({
          projectId: body.projectId || "",
          vocalsPath: rawAudio || targetAudio,
          videoPath: body.videoPath || "",
          songTitle: songHint,
          aiReceipt: d.aiReceipt || "",
          source: "karamax_cloud_ai"
        });
      }
      ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Hoàn tất đồng bộ AI từ Karamax Cloud!" });
      const outPayload = {
        success: true,
        ok: true,
        cloudMode: true,
        cached: Boolean(d.cached),
        jobId: d.jobId || jobId,
        lines,
        lyricsLines: lines,
        sectionMap: d.sectionMap || null,
        jointMeta: d.jointMeta || null,
        aiReceipt: d.aiReceipt || "",
        isPro: Boolean(d.isPro),
        creditsRemaining: d.creditsRemaining,
        elapsedSeconds: ((Date.now() - t0) / 1000).toFixed(1)
      };
      sessionCache.set(cacheKey, outPayload);
      return res.json(outPayload);
    } catch (err) {
      const safeErr = ctx.redactSecretText(err instanceof Error ? err.message : String(err), reqSecrets);
      return res.status(500).json({ success: false, ok: false, error: safeErr, message: safeErr });
    } finally {
      stopActiveTicker();
      res.off?.("close", onResClose);
      ctx.releaseExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
      ctx.releaseActiveSession(sessionRef);
    }
  });

  // Region & Section-Map Cloud Alignment Proxy (~40 KB Clipped Audio + BYOK Self-Verify + Fast Region Lane)
  const registerRegionProxy = (routePath, actionName, cloudEndpoint = "/v1/align/region") => {
    router.post(routePath, async (req, res) => {
      if (enforceLocalFreeTrialGuard(ctx, res)) return;
      req.setTimeout(3e5);
      res.setTimeout(3e5);
      const body = req.body || {};
      const cfg = ctx.loadConfig();
      const rawAudio = String(body.vocalsPath || body.audioPath || "").trim();
      const targetAudio = resolvePreferredAiAudioPath(body, cfg);
      const rStart = Number(body.startTime);
      const rEnd = Number(body.endTime);
      const hasBoundedWindow = Number.isFinite(rStart) && Number.isFinite(rEnd) && rEnd > rStart + 0.1;

      const useEleven = body.useElevenLabsScribe !== void 0 ? Boolean(body.useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
      const useGemini = useEleven ? false : (body.useGeminiAudio !== void 0 ? Boolean(body.useGeminiAudio) : Boolean(cfg.useGeminiAudio));
      const elevenKey = ctx.resolveEffectiveElevenLabsKey(body.elevenLabsApiKey, cfg.elevenLabsApiKey);
      const geminiKey = ctx.resolveEffectiveGeminiKey(body.geminiApiKey, cfg.geminiApiKey);
      const hasActiveByok = Boolean((useEleven && elevenKey) || (useGemini && geminiKey));

      if (
        (actionName === "transcribe-region" || actionName === "realign-region") &&
        hasBoundedWindow &&
        (rEnd - rStart) > MAX_CLOUD_REGION_SEC &&
        !hasActiveByok
      ) {
        return res.status(400).json({
          success: false,
          ok: false,
          code: "REGION_TOO_LONG",
          error: `Vùng chọn dài ${(rEnd - rStart).toFixed(1)}s (vượt quá giới hạn ${MAX_CLOUD_REGION_SEC}s cho 1 lần quét đoạn). Vui lòng bấm nút "Tự động khớp phụ đề" nguyên bài hoặc quét đoạn ngắn dưới ${MAX_CLOUD_REGION_SEC} giây.`,
          message: `Vùng chọn vượt quá ${MAX_CLOUD_REGION_SEC} giây. Vui lòng dùng Khớp phụ đề nguyên bài hoặc chọn đoạn ngắn hơn.`
        });
      }

      const reqSecrets = [elevenKey, geminiKey].filter(Boolean);
      const sessionRef = (rawAudio || targetAudio) ? ctx.acquireActiveSession(rawAudio || targetAudio) : null;
      ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
      const t0 = Date.now();

      try {
        // Branch R1: BYOK Self-Verify & Auto-Retry on transcribe-region (+ optional 40KB CTC ±20ms snap!)
        if (actionName === "transcribe-region" && hasBoundedWindow && hasActiveByok && targetAudio && fs.existsSync(targetAudio)) {
          try {
            const songHint = String(body.videoTitle || body.fileName || body.songTitle || path.basename(rawAudio || targetAudio)).replace(/\.[^.]+$/, "");
            const byokOut = await runByokRegionWithSelfVerify(ctx, {
              targetAudio,
              startTime: rStart,
              endTime: rEnd,
              customLyricsText: String(body.customLyricsText || ""),
              songHint,
              prevLineText: String(body.prevLineText || ""),
              nextLineText: String(body.nextLineText || ""),
              prevLineEndTime: body.prevLineEndTime,
              nextLineStartTime: body.nextLineStartTime,
              role: body.role || "Nam",
              useEleven,
              elevenKey,
              elevenModel: body.elevenLabsModel || cfg.elevenLabsModel || "scribe_v2",
              useGemini,
              geminiKey,
              geminiModel: body.geminiModel || cfg.geminiModel || "gemini-flash-latest"
            });

            let finalLines = byokOut.lines || [];
            let engineTag = byokOut.engine;
            const skipCtc = Boolean(body.cloudFastSkipCtc ?? cfg.cloudFastSkipCtc);

            if (finalLines.length > 0 && body.enableForcedAlign !== false && !skipCtc && (rEnd - rStart) <= MAX_CLOUD_REGION_SEC) {
              const clip40k = await compressAudioToMp3Base64(targetAudio, ctx.tempDir, {
                startTime: rStart,
                endTime: rEnd,
                padLeadSec: 0.5,
                padTrailSec: 0.5,
                registerProcess: ctx.registerSubprocess,
                jobId: body.jobId || null
              });
              const ctcRes = await callCloudJson(ctx, "/v1/align/region", {
                audioBase64: clip40k.audioBase64,
                audioFileName: clip40k.audioFileName,
                options: {
                  action: "realign-region",
                  startTime: rStart,
                  endTime: rEnd,
                  clipOffsetSec: clip40k.clipOffsetSec,
                  linesText: finalLines.map((l) => l.text),
                  role: body.role || "Nam",
                  ktvLeadMs: body.ktvLeadMs ?? cfg.ktvLeadMs ?? 15
                }
              }, { timeoutMs: 45_000 });
              const snapped = ctcRes.ok ? (ctcRes.data?.lines || ctcRes.data?.lyricsLines) : null;
              if (Array.isArray(snapped) && snapped.length > 0) {
                finalLines = snapped;
                engineTag = `${engineTag} + CTC ±20ms`;
              }
            }

            return res.json({
              success: true,
              ok: true,
              cloudMode: true,
              byok: true,
              engine: engineTag,
              lines: finalLines,
              lyricsLines: finalLines,
              elapsedSeconds: ((Date.now() - t0) / 1000).toFixed(1)
            });
          } catch (byokRegErr) {
            const bMsg = ctx.redactSecretText(byokRegErr instanceof Error ? byokRegErr.message : String(byokRegErr), reqSecrets);
            console.warn(`[cloudAlignClient] Region BYOK failed (${bMsg}) -> auto-fallback to Cloud [NT 30K]`);
          }
        }

        // Branch R2: Local Public Multilingual Pack on transcribe-region
        const reqRegWhisper = body.whisperModel || cfg.whisperModel || "large-v3-turbo";
        const reqRegCtc = body.ctcAlignEngine || body.ctcEngine || cfg.ctcAlignEngine || cfg.ctcEngine || "wav2vec2_vi";
        if (
          actionName === "transcribe-region" &&
          hasBoundedWindow &&
          targetAudio &&
          fs.existsSync(targetAudio) &&
          isForeignMultilingualRequest({
            language: body.language,
            whisperModel: reqRegWhisper,
            ctcEngine: reqRegCtc,
            customLyricsText: body.customLyricsText,
            songHint: body.songTitle || body.fileName
          }) &&
          isLocalMultilingualPackInstalled()
        ) {
          const mlOut = await runLocalMultilingualScript(ctx, {
            audioPath: targetAudio,
            language: body.language || "auto",
            model: reqRegWhisper,
            startTime: rStart,
            endTime: rEnd,
            prompt: String(body.prevLineText || body.songTitle || ""),
            role: body.role || "Nam",
            jobId: body.jobId || null
          });
          return res.json({
            success: true,
            ok: true,
            cloudMode: true,
            engine: mlOut.engine,
            lines: mlOut.lines || [],
            lyricsLines: mlOut.lines || [],
            elapsedSeconds: ((Date.now() - t0) / 1000).toFixed(1)
          });
        }

        // Branch R3: Clipped Region (~40-120 KB) -> Cloud Multi-VPS Fast Region Lane
        const shouldSliceWindow = hasBoundedWindow && (actionName === "realign-region" || actionName === "transcribe-region");
        const isShortClip = shouldSliceWindow && (rEnd - rStart) < 4.5;
        let compressed = { audioBase64: "", audioFileName: "vocals.mp3", clipOffsetSec: 0 };
        if (targetAudio && fs.existsSync(targetAudio)) {
          compressed = await compressAudioToMp3Base64(targetAudio, ctx.tempDir, {
            ...(shouldSliceWindow
              ? {
                  startTime: rStart,
                  endTime: rEnd,
                  padLeadSec: actionName === "transcribe-region" ? (isShortClip ? 2.0 : 0.45) : 0.5,
                  padTrailSec: actionName === "transcribe-region" ? (isShortClip ? 1.2 : 0.45) : 0.5
                }
              : {}),
            registerProcess: ctx.registerSubprocess,
            jobId: body.jobId || null
          });
        }
        const safeOpts = {
          ...body,
          action: actionName,
          enableDryVocal: false,
          ...(compressed.clipOffsetSec > 0 ? { clipOffsetSec: compressed.clipOffsetSec } : {})
        };
        delete safeOpts.vocalsPath;
        delete safeOpts.vocalsDryPath;
        delete safeOpts.audioPath;
        delete safeOpts.geminiApiKey;
        delete safeOpts.elevenLabsApiKey;

        const cloudRes = await callCloudJson(ctx, cloudEndpoint, {
          audioBase64: compressed.audioBase64,
          audioFileName: compressed.audioFileName,
          options: safeOpts
        }, { timeoutMs: 240_000 });

        if (!cloudRes.ok) {
          return res.status(cloudRes.status).json(cloudRes.data);
        }
        const d = cloudRes.data || {};
        const lines = Array.isArray(d.lines) ? d.lines : Array.isArray(d.lyricsLines) ? d.lyricsLines : [];
        return res.json({
          ...d,
          success: true,
          ok: true,
          cloudMode: true,
          lines,
          lyricsLines: lines,
          elapsedSeconds: d.elapsedSeconds || ((Date.now() - t0) / 1000).toFixed(1)
        });
      } catch (err) {
        const msg = ctx.redactSecretText(err instanceof Error ? err.message : String(err), reqSecrets);
        return res.status(500).json({ success: false, ok: false, error: msg, message: msg });
      } finally {
        ctx.releaseExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
        ctx.releaseActiveSession(sessionRef);
      }
    });
  };

  registerRegionProxy("/api/ai/realign-region", "realign-region");
  registerRegionProxy("/api/ai/transcribe-region", "transcribe-region");
  registerRegionProxy("/api/ai/forced-align", "forced-align");

  router.get("/api/ai/learning/status", (_req, res) => res.json({ ok: true, cloudManaged: true, songsLearned: 0 }));
  router.post("/api/ai/learning/record", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/distill-cloud", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/lexicon", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/reset", (_req, res) => res.json({ ok: true, cloudManaged: true }));

  return router;
}
