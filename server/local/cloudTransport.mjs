// Karamax Commercial Cloud HTTP Transport, 40KB Region Audio Clipper & Session Cache (v1.5.0)
// Pure client-local transport helpers (zero server/brain imports!).

import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ensureFfmpegPath } from "./media.mjs";

const MAX_CLOUD_AUDIO_BYTES = 11 * 1024 * 1024;
const MAX_LOSSLESS_FULL_FLAC_BYTES = Math.round(6.5 * 1024 * 1024);
const MAX_LOSSLESS_REGION_FLAC_BYTES = 520 * 1024;
const CLIENT_CACHE_MAX = 64;
const CLIENT_CACHE_TTL_MS = 30 * 60 * 1000;

function runFfmpegAudioEncode(ffmpegBin, args, outPath, { registerProcess = null, jobId = null } = {}) {
  return new Promise((resolve, reject) => {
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
          throw new Error(`FFmpeg exit ${code}: ${errTail.slice(-260)}`);
        }
        const buf = fs.readFileSync(outPath);
        if (buf.length === 0) throw new Error("Tệp vocal nén rỗng.");
        resolve(buf);
      } catch (err) {
        reject(err);
      } finally {
        try { if (fs.existsSync(outPath)) fs.unlinkSync(outPath); } catch {}
      }
    });
  });
}

export function createSessionLruCache() {
  const store = new Map();
  return {
    get(key) {
      const hit = store.get(key);
      if (!hit) return null;
      if (Date.now() - hit.at > CLIENT_CACHE_TTL_MS) {
        store.delete(key);
        return null;
      }
      store.delete(key);
      store.set(key, hit);
      return hit.value;
    },
    set(key, value) {
      if (store.has(key)) store.delete(key);
      store.set(key, { at: Date.now(), value });
      while (store.size > CLIENT_CACHE_MAX) {
        const oldest = store.keys().next().value;
        store.delete(oldest);
      }
    }
  };
}

export function buildAudioStatKey(audioPath) {
  try {
    const st = fs.statSync(audioPath);
    return `${path.resolve(audioPath)}:${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return String(audioPath || "");
  }
}

export async function compressAudioToMp3Base64(audioPath, tempDir, {
  startTime = null,
  endTime = null,
  padLeadSec = 0.5,
  padTrailSec = 0.5,
  registerProcess = null,
  jobId = null
} = {}) {
  if (!audioPath || !fs.existsSync(audioPath)) {
    throw new Error(`Không tìm thấy tệp âm thanh vocal: ${audioPath || "(trống)"}`);
  }
  const ffmpegBin = ensureFfmpegPath() || "ffmpeg";
  const baseArgs = ["-y", "-hide_banner", "-loglevel", "error"];
  const hasWindow = Number.isFinite(Number(startTime)) && Number.isFinite(Number(endTime)) && Number(endTime) > Number(startTime) + 0.1;
  let clipOffsetSec = 0;
  if (hasWindow) {
    clipOffsetSec = Number(Math.max(0, Number(startTime) - Math.max(0, Number(padLeadSec) || 0)).toFixed(3));
    const clipDur = Number(Math.max(0.5, Number(endTime) - clipOffsetSec + Math.max(0, Number(padTrailSec) || 0)).toFixed(3));
    baseArgs.push("-ss", clipOffsetSec.toFixed(3), "-t", clipDur.toFixed(3));
  }
  baseArgs.push("-i", audioPath);

  const flacMaxBytes = hasWindow ? MAX_LOSSLESS_REGION_FLAC_BYTES : MAX_LOSSLESS_FULL_FLAC_BYTES;
  const uid = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const flacOut = path.join(tempDir, `cloud_vocal_${uid}.flac`);
  try {
    const flacBuf = await runFfmpegAudioEncode(
      ffmpegBin,
      [...baseArgs, "-vn", "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", "-compression_level", "6", "-f", "flac", flacOut],
      flacOut,
      { registerProcess, jobId }
    );
    if (flacBuf.length > 0 && flacBuf.length <= flacMaxBytes) {
      return {
        audioBase64: flacBuf.toString("base64"),
        audioFileName: "vocals.flac",
        sizeBytes: flacBuf.length,
        clipOffsetSec
      };
    }
  } catch {
    // Fall back to MP3 encoding cleanly if FLAC encoder is unavailable
  }

  // Fallback for ultra-long (>10 min) mashups or large 45s region clips: 96k -> 64k MP3
  const mp3Bitrates = hasWindow ? ["96k", "64k"] : ["96k", "64k"];
  let lastBuf = null;
  for (const br of mp3Bitrates) {
    const mp3Out = path.join(tempDir, `cloud_vocal_${uid}_${br}.mp3`);
    const buf = await runFfmpegAudioEncode(
      ffmpegBin,
      [...baseArgs, "-vn", "-ac", "1", "-ar", "16000", "-b:a", br, "-f", "mp3", mp3Out],
      mp3Out,
      { registerProcess, jobId }
    );
    lastBuf = buf;
    const cap = hasWindow ? 600 * 1024 : MAX_LOSSLESS_FULL_FLAC_BYTES;
    if (buf.length <= cap) {
      return {
        audioBase64: buf.toString("base64"),
        audioFileName: "vocals.mp3",
        sizeBytes: buf.length,
        clipOffsetSec
      };
    }
  }
  if (!lastBuf || lastBuf.length > MAX_CLOUD_AUDIO_BYTES) {
    throw new Error(`Tệp vocal nén (${((lastBuf?.length || 0) / 1048576).toFixed(1)} MB) vượt quá giới hạn 11 MB.`);
  }
  return {
    audioBase64: lastBuf.toString("base64"),
    audioFileName: "vocals.mp3",
    sizeBytes: lastBuf.length,
    clipOffsetSec
  };
}

export function startSmoothProgressTicker(ctx, jobId, {
  startPct = 28,
  softCapPct = 93,
  hardCapPct = 97,
  tauSec = 22,
  intervalMs = 650,
  stageField = "lyricsProgress",
  msgField = "lyricsMsg",
  resolveMessage = null
} = {}) {
  const t0 = Date.now();
  let lastPct = Math.max(0, Math.min(99, Math.round(startPct)));
  let lastAdvanceAt = t0;
  let lastMsg = "";
  let stopped = false;

  const emit = (pct, msg) => {
    if (stopped || typeof ctx?.updateJobProgress !== "function") return;
    const patch = { [stageField]: pct };
    if (msg) patch[msgField] = msg;
    ctx.updateJobProgress(jobId, patch);
  };

  const initialMsg = typeof resolveMessage === "function" ? resolveMessage(lastPct, 0) : "";
  lastMsg = initialMsg || "";
  emit(lastPct, lastMsg);

  const timer = setInterval(() => {
    if (stopped) return;
    const now = Date.now();
    const elapsedSec = (now - t0) / 1000;
    const span = Math.max(1, softCapPct - startPct);
    const curvePct = startPct + span * (1 - Math.exp(-elapsedSec / Math.max(2, tauSec)));
    let nextPct = Math.min(softCapPct, Math.floor(curvePct));

    // Prevent visual stall while respecting asymptotic cap (never reaches 100% prematurely)
    if (nextPct <= lastPct && lastPct < hardCapPct) {
      const stallLimitMs = lastPct < 75 ? 1800 : lastPct < 88 ? 3200 : lastPct < softCapPct ? 5000 : 8000;
      if (now - lastAdvanceAt >= stallLimitMs) {
        nextPct = lastPct + 1;
      }
    }
    if (nextPct < lastPct) nextPct = lastPct;
    if (nextPct > hardCapPct) nextPct = hardCapPct;

    const nextMsg = typeof resolveMessage === "function" ? resolveMessage(nextPct, elapsedSec) : "";
    if (nextPct !== lastPct || (nextMsg && nextMsg !== lastMsg)) {
      if (nextPct > lastPct) lastAdvanceAt = now;
      lastPct = nextPct;
      if (nextMsg) lastMsg = nextMsg;
      emit(nextPct, nextMsg || lastMsg);
    }
  }, Math.max(250, intervalMs));
  timer.unref?.();

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    }
  };
}

export async function callCloudJson(ctx, endpoint, payload, { timeoutMs = 420_000 } = {}) {
  const accountStore = ctx?.accountStore;
  const baseUrl = accountStore
    ? accountStore.getCloudApiUrl()
    : String(process.env.KARASTUDIO_CLOUD_API_URL || ctx?.loadConfig?.()?.cloudApiUrl || "").trim().replace(/\/+$/, "");
  const accessToken = accountStore ? accountStore.getAccessToken() : "";
  const deviceHash = accountStore?.getDeviceHash?.() || "";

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
        "X-Karamax-Version": ctx?.appVersion || "1.5.0",
        ...(deviceHash ? { "X-Karamax-Device": deviceHash } : {})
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
