// Karamax Commercial Cloud Alignment Client (#3 Brain + #5 GPU Worker + #2 BYOK -> #3 Postprocess)
// Mounted exclusively in `--target=client-commercial` (zero server/brain imports!)
// and optionally activated at runtime in `--target=dev` when `useCloudAlign` is enabled.

import { spawn } from "child_process";
import crypto from "crypto";
import { Router } from "express";
import fs from "fs";
import path from "path";
import { alignVocalsWithGeminiAudio, resolveActiveGeminiModel } from "./geminiAudioAligner.mjs";
import { ensureFfmpegPath } from "./media.mjs";
import { normalizeLyricsTimestamps, sanitizeHomoglyphsAndUnicode, splitLongLyricLines } from "./subtitles.mjs";
import { inferCloudAsrLanguageCode, resolveElevenLabsModel, transcribeWithElevenLabsScribe } from "#runtime/parallelPipeline.mjs";

const MAX_CLOUD_AUDIO_BYTES = 11 * 1024 * 1024;

function compressAudioToMp3Base64(audioPath, tempDir, { startTime = null, endTime = null, registerProcess = null, jobId = null } = {}) {
  return new Promise((resolve, reject) => {
    if (!audioPath || !fs.existsSync(audioPath)) {
      return reject(new Error(`Không tìm thấy tệp âm thanh vocal: ${audioPath || "(trống)"}`));
    }
    const ffmpegBin = ensureFfmpegPath() || "ffmpeg";
    const outPath = path.join(tempDir, `cloud_vocal_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.mp3`);
    const args = ["-y", "-hide_banner", "-loglevel", "error"];
    const hasWindow = Number.isFinite(Number(startTime)) && Number.isFinite(Number(endTime)) && Number(endTime) > Number(startTime) + 0.1;
    if (hasWindow) {
      const clipStart = Math.max(0, Number(startTime) - 0.5);
      const clipDur = Math.max(0.5, Number(endTime) - clipStart + 0.5);
      args.push("-ss", clipStart.toFixed(3), "-t", clipDur.toFixed(3));
    }
    args.push("-i", audioPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", "-f", "mp3", outPath);

    let errTail = "";
    const child = spawn(ffmpegBin, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const proc = typeof registerProcess === "function" ? registerProcess(child, jobId) : child;
    proc.stderr?.on("data", (chunk) => {
      errTail = (errTail + chunk.toString("utf8")).slice(-800);
    });
    proc.on("error", (err) => {
      try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch {}
      reject(err);
    });
    proc.on("close", (code) => {
      try {
        if (code !== 0 || !fs.existsSync(outPath)) {
          throw new Error(`Nén vocal MP3 thất bại (FFmpeg exit ${code}): ${errTail.slice(-260)}`);
        }
        const buf = fs.readFileSync(outPath);
        if (buf.length === 0) {
          throw new Error("Tệp vocal nén MP3 rỗng.");
        }
        if (buf.length > MAX_CLOUD_AUDIO_BYTES) {
          throw new Error(`Tệp vocal nén (${(buf.length / 1048576).toFixed(1)} MB) vượt quá giới hạn 11 MB.`);
        }
        resolve({
          audioBase64: buf.toString("base64"),
          audioFileName: "vocals.mp3",
          sizeBytes: buf.length
        });
      } catch (err) {
        reject(err);
      } finally {
        try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch {}
      }
    });
  });
}

async function callCloudJson(ctx, endpoint, payload, { timeoutMs = 420_000 } = {}) {
  const accountStore = ctx?.accountStore;
  const baseUrl = accountStore
    ? accountStore.getCloudApiUrl()
    : String(process.env.KARASTUDIO_CLOUD_API_URL || ctx?.loadConfig?.()?.cloudApiUrl || "").trim().replace(/\/+$/, "");
  const accessToken = accountStore ? accountStore.getAccessToken() : "";

  if (!baseUrl) {
    return {
      ok: false,
      status: 503,
      data: {
        ok: false,
        success: false,
        code: "CLOUD_ALIGN_NOT_CONFIGURED",
        error: "Chưa cấu hình địa chỉ máy chủ Karamax Cloud.",
        message: "Chưa cấu hình địa chỉ máy chủ Karamax Cloud."
      }
    };
  }
  if (!accessToken) {
    return {
      ok: false,
      status: 401,
      data: {
        ok: false,
        success: false,
        code: "CLOUD_AUTH_REQUIRED",
        error: "Vui lòng đăng nhập tài khoản Karamax (Miễn phí hoặc Pro) để sử dụng AI Đồng bộ.",
        message: "Vui lòng đăng nhập tài khoản Karamax (Miễn phí hoặc Pro) để sử dụng AI Đồng bộ."
      }
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        "X-Karamax-Version": ctx?.appVersion || "1.4.0"
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({ ok: false, message: `Cloud HTTP ${res.status}` }));
    if (!res.ok) {
      const code = res.status === 401 ? "CLOUD_AUTH_REQUIRED" : data?.code || `CLOUD_HTTP_${res.status}`;
      const msg = data?.message || data?.error || `Máy chủ Karamax trả lỗi HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        data: { ...data, ok: false, success: false, code, error: msg, message: msg }
      };
    }
    return { ok: true, status: res.status, data };
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    const msg = isAbort
      ? "Quá thời gian chờ xử lý AI trên máy chủ Karamax."
      : `Không kết nối được máy chủ Karamax Cloud (${baseUrl}): ${err?.message || err}`;
    return {
      ok: false,
      status: 503,
      data: {
        ok: false,
        success: false,
        code: isAbort ? "CLOUD_TIMEOUT" : "CLOUD_UNREACHABLE",
        error: msg,
        message: msg
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createCloudAlignRouter(ctx) {
  const router = Router();

  router.post("/api/ai/prefetch-start", (_req, res) => {
    return res.json({ success: true, prefetchId: null, cloudMode: true });
  });

  // Main Full-Track AI Alignment (Karamax Cloud #3+#5 OR BYOK #2 -> Cloud #3 Postprocess)
  router.post(["/api/ai/lyrics-align", "/api/ai/gemini-lyrics"], async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const body = req.body || {};
    const jobId = body.jobId ? String(body.jobId) : void 0;
    const targetAudio = String(body.vocalsPath || body.audioPath || "").trim();
    if (!targetAudio || !fs.existsSync(targetAudio)) {
      return res.status(400).json({ success: false, error: `Không tìm thấy file vocal: ${targetAudio}` });
    }

    const cfg = ctx.loadConfig();
    const customLyricsText = sanitizeHomoglyphsAndUnicode(String(body.customLyricsText || ""));
    const songHint = String(body.videoTitle || body.fileName || body.songTitle || path.basename(targetAudio))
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
    const reqSecrets = [elevenKey, geminiKey].filter(Boolean);
    const sessionRef = ctx.acquireActiveSession(targetAudio);
    ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
    const t0 = Date.now();

    try {
      // Branch A: Customer BYOK (#2) -> Local Provider API + Cloud #3 Postprocess (zero GPU cost)
      let byokLines = null;
      let byokLabel = "";
      if (useEleven && elevenKey) {
        ctx.updateJobProgress(jobId, { lyricsProgress: 18, lyricsMsg: "BYOK: Đang chạy ElevenLabs Scribe bằng khóa của bạn..." });
        const inferredLang = inferCloudAsrLanguageCode(songHint, `${customLyricsText} ${body.mashupTitlesText || ""}`);
        const elRes = await transcribeWithElevenLabsScribe({
          audioPath: targetAudio,
          apiKey: elevenKey,
          model: resolveElevenLabsModel(body.elevenLabsModel || cfg.elevenLabsModel || "scribe_v2"),
          languageCode: inferredLang,
          diarize: true,
          tempDir: ctx.tempDir,
          onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
        });
        if (Array.isArray(elRes?.lines) && elRes.lines.length > 0) {
          byokLines = elRes.lines;
          byokLabel = `BYOK ElevenLabs (${elRes.modelUsed || "scribe_v2"}) + Karamax #3`;
        }
      } else if (useGemini && geminiKey && geminiMode === "full") {
        ctx.updateJobProgress(jobId, { lyricsProgress: 18, lyricsMsg: "BYOK: Đang chạy Gemini Audio bằng khóa của bạn..." });
        const gemRes = await alignVocalsWithGeminiAudio({
          vocalsPath: targetAudio,
          apiKey: geminiKey,
          model: resolveActiveGeminiModel(String(body.geminiModel || cfg.geminiModel || "gemini-flash-latest")),
          referenceLyrics: customLyricsText.trim() || void 0,
          pureAcoustic: !customLyricsText.trim(),
          songHint,
          tempDir: ctx.tempDir,
          onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
        });
        if (Array.isArray(gemRes?.lines) && gemRes.lines.length > 0) {
          byokLines = gemRes.lines;
          byokLabel = `BYOK Gemini (${gemRes.modelUsed || "gemini"}) + Karamax #3`;
        }
      }

      if (byokLines) {
        ctx.updateJobProgress(jobId, { lyricsProgress: 84, lyricsMsg: "Đang chuẩn hóa nhịp từ qua Karamax Cloud (#3)..." });
        const ppRes = await callCloudJson(ctx, "/v1/align/postprocess", {
          lines: byokLines,
          customLyricsText,
          ktvLeadMs: effectiveKtvLeadMs,
          songTitle: songHint
        }, { timeoutMs: 60_000 });
        const finalLines = ppRes.ok && Array.isArray(ppRes.data?.lyricsLines) && ppRes.data.lyricsLines.length > 0
          ? ppRes.data.lyricsLines
          : normalizeLyricsTimestamps(splitLongLyricLines(byokLines, 7));
        ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Hoàn tất canh lời BYOK + Karamax Cloud!" });
        return res.json({
          success: true,
          ok: true,
          cloudMode: true,
          byok: true,
          engine: byokLabel,
          lines: finalLines,
          lyricsLines: finalLines,
          elapsedSeconds: ((Date.now() - t0) / 1000).toFixed(1)
        });
      }

      // Branch B: Standard Karamax Cloud AI Sync (#3 Brain + #5 GPU Worker)
      ctx.updateJobProgress(jobId, { lyricsProgress: 12, lyricsMsg: "Đang nén vocal chuẩn 16kHz MP3 gửi Karamax Cloud..." });
      const compressed = await compressAudioToMp3Base64(targetAudio, ctx.tempDir, {
        registerProcess: ctx.registerSubprocess,
        jobId
      });

      const kbLabel = Math.max(1, Math.round(compressed.sizeBytes / 1024));
      ctx.updateJobProgress(jobId, {
        lyricsProgress: 28,
        lyricsMsg: `Đang đồng bộ AI trên Karamax Cloud GPU (${kbLabel} KB)...`
      });

      const cloudRes = await callCloudJson(ctx, "/v1/align/submit", {
        audioBase64: compressed.audioBase64,
        audioFileName: compressed.audioFileName,
        customLyricsText,
        options: {
          songTitle: songHint,
          videoTitle: body.videoTitle || songHint,
          fileName: body.fileName || path.basename(targetAudio),
          lyricSource: body.lyricSource || (customLyricsText ? "custom" : "auto"),
          mashupTitlesText: String(body.mashupTitlesText || ""),
          enableForcedAlign: body.enableForcedAlign !== false,
          ktvLeadMs: effectiveKtvLeadMs,
          ctcEngine: body.ctcEngine || cfg.ctcEngine || "auto",
          whisperModel: body.whisperModel || cfg.whisperModel || "large-v3-turbo",
          smartFuseCustomLyrics: body.smartFuseCustomLyrics !== void 0 ? Boolean(body.smartFuseCustomLyrics) : cfg.smartFuseCustomLyrics !== false,
          language: body.language || "auto"
        }
      });

      if (!cloudRes.ok) {
        return res.status(cloudRes.status).json(cloudRes.data);
      }

      const d = cloudRes.data || {};
      const lines = Array.isArray(d.lyricsLines) ? d.lyricsLines : Array.isArray(d.lines) ? d.lines : [];
      if (ctx.accountStore && lines.length > 0) {
        ctx.accountStore.recordAiUsage({
          projectId: body.projectId || "",
          vocalsPath: targetAudio,
          videoPath: body.videoPath || "",
          songTitle: songHint,
          aiReceipt: d.aiReceipt || "",
          source: "karamax_cloud_ai"
        });
      }
      ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Hoàn tất đồng bộ AI từ Karamax Cloud!" });
      return res.json({
        success: true,
        ok: true,
        cloudMode: true,
        jobId: d.jobId || jobId,
        lines,
        lyricsLines: lines,
        sectionMap: d.sectionMap || null,
        jointMeta: d.jointMeta || null,
        aiReceipt: d.aiReceipt || "",
        isPro: Boolean(d.isPro),
        creditsRemaining: d.creditsRemaining,
        elapsedSeconds: ((Date.now() - t0) / 1000).toFixed(1)
      });
    } catch (err) {
      const safeErr = ctx.redactSecretText(err instanceof Error ? err.message : String(err), reqSecrets);
      return res.status(500).json({ success: false, ok: false, error: safeErr, message: safeErr });
    } finally {
      ctx.releaseExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
      ctx.releaseActiveSession(sessionRef);
    }
  });

  // Region & Section-Map Cloud Alignment Proxy
  const registerRegionProxy = (routePath, actionName, cloudEndpoint = "/v1/align/region") => {
    router.post(routePath, async (req, res) => {
      req.setTimeout(3e5);
      res.setTimeout(3e5);
      const body = req.body || {};
      const targetAudio = String(body.vocalsPath || body.audioPath || "").trim();
      const sessionRef = targetAudio ? ctx.acquireActiveSession(targetAudio) : null;
      const t0 = Date.now();
      try {
        let compressed = { audioBase64: "", audioFileName: "vocals.mp3" };
        if (targetAudio && fs.existsSync(targetAudio)) {
          compressed = await compressAudioToMp3Base64(targetAudio, ctx.tempDir, {
            registerProcess: ctx.registerSubprocess,
            jobId: body.jobId || null
          });
        }
        const safeOpts = { ...body, action: actionName };
        delete safeOpts.vocalsPath;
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
        const msg = err instanceof Error ? err.message : String(err);
        return res.status(500).json({ success: false, ok: false, error: msg, message: msg });
      } finally {
        ctx.releaseActiveSession(sessionRef);
      }
    });
  };

  registerRegionProxy("/api/ai/realign-region", "realign-region");
  registerRegionProxy("/api/ai/transcribe-region", "transcribe-region");
  registerRegionProxy("/api/ai/align-stanza-anchors", "align-stanza-anchors");
  registerRegionProxy("/api/ai/forced-align", "forced-align");
  registerRegionProxy("/api/ai/detect-section-map", "detect-section-map", "/v1/align/section-map");

  router.get("/api/ai/learning/status", (_req, res) => {
    return res.json({ ok: true, cloudManaged: true, songsLearned: 0 });
  });
  router.post("/api/ai/learning/record", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/distill-cloud", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/lexicon", (_req, res) => res.json({ ok: true, cloudManaged: true }));
  router.post("/api/ai/learning/reset", (_req, res) => res.json({ ok: true, cloudManaged: true }));

  return router;
}
