/**
 * KaraStudio AI — Parallel 2-Tier AI Pipeline Sidecar
 *
 * Implements Youka-inspired non-VRAM parallel execution:
 *   - Stream 1 (Local GPU): RoFormer / MDX vocal & beat separation
 *   - Stream 2 (Network):   Online lyrics candidate pool prefetch (LRCLIB / Lyrics.vn / LoiNhacSong)
 *   - Stream 3 (Cloud API): ElevenLabs Scribe or Gemini Audio directly on original audio
 *
 * When Stream 1 finishes `vocals.wav`, `/api/ai/lyrics-align` consumes the already-running
 * (or already-finished) Stream 2 + Stream 3 results via `prefetchId`, then either:
 *   - Fast Mode (`cloudFastSkipCtc: true`): emits matched word-level karaoke lines immediately;
 *   - Precision Mode (default): runs Wav2Vec2-VN / MMS_FA CTC + acoustic onsets + beat-grid
 *     on isolated `vocals.wav` (~3-6s) for ±20ms syllable accuracy.
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";

const ELEVENLABS_API_BASE = "https://api.elevenlabs.io/v1";
const PREFETCH_TTL_MS = 10 * 60 * 1000;
const MAX_PREFETCH_ENTRIES = 32;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round3(n) {
  return Number((Number(n) || 0).toFixed(3));
}

export function resolveElevenLabsModel(requested) {
  const raw = String(requested || "").trim().toLowerCase();
  if (raw === "scribe_v1" || raw === "scribe_v1_experimental" || raw === "scribe_v2") {
    return raw;
  }
  return "scribe_v2";
}

const VI_DIACRITIC_RE = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
const VI_ASCII_TITLE_RE = /\b(?:lien\s*khuc|lk|ly\s+ngua|ngua\s+o|tinh\s+(?:phai|nhat|yeu|buon|xa|dau|doi)|nguoi\s+(?:yeu|thuong|ta|ay)|nhac\s+(?:tre|buon|vang|que|song)|que\s+huong|mien\s+tay|thuong\s+nho|ngau\s+hung|duong\s+ngoc|trieu\s+ai|duy\s+manh|quoc\s+thien|le\s+quyen|quang\s+le|dan\s+truong|cam\s+ly|phi\s+nhung|manh\s+quynh|hoai\s+lam|son\s+tung|my\s+tam|hoa\s+minzy|noo\s+phuoc|em\s+oi|anh\s+oi|ve\s+dinh|ben\s+song)\b/i;
const NON_VI_SCRIPT_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\u0E00-\u0E7F\u0400-\u04FF]/;

/**
 * Infer ISO-639 language code (`"vi"`) when title/lyrics clearly indicate a Vietnamese track,
 * preventing Scribe from drifting to foreign tokens over heavy remix beats.
 */
export function inferCloudAsrLanguageCode(songHint = "", extraText = "") {
  const combined = `${String(songHint || "")} ${String(extraText || "")}`.normalize("NFC").trim();
  if (!combined) return "";
  if (NON_VI_SCRIPT_RE.test(combined) && !VI_DIACRITIC_RE.test(combined)) {
    return "";
  }
  if (VI_DIACRITIC_RE.test(combined) || VI_ASCII_TITLE_RE.test(combined)) {
    return "vi";
  }
  return "";
}

/**
 * Compress input audio/video to lightweight mono 64kbps MP3 for fast cloud upload.
 */
export function compressAudioForCloud(inputPath, outputMp3Path, ffmpegBin = "ffmpeg", signal = null) {
  return new Promise((resolve) => {
    if (!inputPath || !fs.existsSync(inputPath)) {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (signal && onAbort) {
        try {
          signal.removeEventListener("abort", onAbort);
        } catch {
          // ignore
        }
      }
      resolve(ok);
    };
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-b:a",
      "64k",
      outputMp3Path
    ];
    let proc;
    try {
      proc = spawn(ffmpegBin || "ffmpeg", args, {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true
      });
    } catch {
      finish(false);
      return;
    }
    const onAbort = () => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish(false);
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    proc.on("error", () => finish(false));
    proc.on("close", (code) => {
      finish(code === 0 && fs.existsSync(outputMp3Path) && fs.statSync(outputMp3Path).size > 256);
    });
  });
}

/**
 * Verify ElevenLabs API Key safely via `GET /v1/user` (never echoes the key).
 */
export async function verifyElevenLabsApiKey(apiKey, fetchImpl = globalThis.fetch) {
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, message: "Vui lòng nhập ElevenLabs API Key." };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, message: "Runtime không hỗ trợ fetch()." };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const resp = await fetchImpl(`${ELEVENLABS_API_BASE}/user`, {
      method: "GET",
      headers: {
        "xi-api-key": key,
        Accept: "application/json"
      },
      signal: ctrl.signal
    });
    if (resp.ok) {
      let data = null;
      try {
        data = await resp.json();
      } catch {
        data = null;
      }
      const tier = data?.subscription?.tier || "active";
      const used = Number(data?.subscription?.character_count);
      const limit = Number(data?.subscription?.character_limit);
      const quotaStr = Number.isFinite(used) && Number.isFinite(limit) && limit > 0
        ? ` · ${Math.max(0, limit - used).toLocaleString("en-US")}/${limit.toLocaleString("en-US")} ký tự còn lại`
        : "";
      return {
        ok: true,
        tier,
        message: `Kết nối ElevenLabs Scribe thành công! (Gói: ${tier}${quotaStr})`
      };
    }
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, message: "ElevenLabs API Key không hợp lệ hoặc không có quyền Speech-to-Text." };
    }
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = errJson?.detail?.message || errJson?.detail || errJson?.message || "";
    } catch {
      detail = "";
    }
    return {
      ok: false,
      message: `ElevenLabs API lỗi HTTP ${resp.status}${detail ? `: ${String(detail).slice(0, 120)}` : ""}`
    };
  } catch (err) {
    const isTimeout = err?.name === "AbortError";
    return {
      ok: false,
      message: isTimeout
        ? "Hết thời gian chờ kết nối tới ElevenLabs API (12s)."
        : `Lỗi kết nối ElevenLabs: ${err instanceof Error ? err.message : String(err)}`
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Convert ElevenLabs Scribe word-level tokens into clean singable KaraStudio lyric lines.
 * Preserves word-level start/end/durationCs/confidence and splits lines naturally on
 * pauses (>= 0.55s), punctuation, speaker changes, or line word cap (<= 8 words).
 */
export function parseElevenLabsScribeWordsToLines(scribeResponse, options = {}) {
  const maxWordsPerLine = Math.max(4, Math.min(12, Number(options.maxWordsPerLine) || 8));
  const pauseSplitSec = Math.max(0.25, Number(options.pauseSplitSec) || 0.55);
  const rawWords = Array.isArray(scribeResponse?.words) ? scribeResponse.words : [];

  const cleanTokens = [];
  for (const w of rawWords) {
    if (!w || typeof w !== "object") continue;
    const kind = String(w.type || "word").toLowerCase();
    if (kind !== "word") continue;
    const rawText = String(w.text || "").trim();
    if (!rawText) continue;
    // Skip bracketed non-speech audio event markers like (music), [applause]
    if (/^[\[(].*[\])]$/.test(rawText)) continue;
    const st = Number(w.start);
    const et = Number(w.end);
    if (!Number.isFinite(st) || st < 0) continue;
    const safeEnd = Number.isFinite(et) && et > st ? et : st + 0.22;
    const logProb = typeof w.logprob === "number" && Number.isFinite(w.logprob) ? w.logprob : null;
    const confidence = logProb !== null
      ? Number(clamp(Math.exp(clamp(logProb, -6, 0)), 0.05, 0.99).toFixed(4))
      : 0.88;
    cleanTokens.push({
      rawText,
      text: rawText.replace(/^[,;:.\-–—!?""''()\[\]]+|[,;:.\-–—!?""''()\[\]]+$/g, "") || rawText,
      endsSentence: /[.!?…]$/.test(rawText),
      endsClause: /[,;:]$/.test(rawText),
      startTime: round3(st),
      endTime: round3(Math.max(st + 0.05, safeEnd)),
      speakerId: w.speaker_id ? String(w.speaker_id) : "",
      confidence,
      logProb
    });
  }

  if (cleanTokens.length === 0) {
    return [];
  }

  // Sort defensively by startTime
  cleanTokens.sort((a, b) => a.startTime - b.startTime);

  // Map distinct speakers to Nam / Nữ if diarization produced 2+ speakers
  const speakerRoles = new Map();
  const rolePalette = ["Nam", "Nữ", "Song ca"];
  for (const tok of cleanTokens) {
    if (tok.speakerId && !speakerRoles.has(tok.speakerId)) {
      speakerRoles.set(tok.speakerId, rolePalette[speakerRoles.size % rolePalette.length]);
    }
  }

  const PROPER_MODIFIERS = new Set(["miền", "phương", "xứ", "đất", "trời", "sông", "biển", "núi", "phố", "thành", "tỉnh", "làng", "bến", "cầu", "việt", "sài", "hà"]);
  const normalizeMidCase = (txt, prevTxt) => {
    const s = String(txt || "").trim();
    if (!s || s.length === 1 && s === "I") return s;
    if (s.length >= 2 && s === s.toUpperCase() && s !== s.toLowerCase()) return s;
    const first = s.charAt(0);
    const rest = s.slice(1);
    const isTitle = first === first.toLocaleUpperCase("vi-VN") && first !== first.toLocaleLowerCase("vi-VN") && rest === rest.toLocaleLowerCase("vi-VN");
    if (!isTitle) return s;
    const prevLow = String(prevTxt || "").trim().toLocaleLowerCase("vi-VN");
    if (PROPER_MODIFIERS.has(prevLow)) return s;
    return s.toLocaleLowerCase("vi-VN");
  };

  const lines = [];
  let bucket = [];
  const flushBucket = () => {
    if (bucket.length === 0) return;
    const syllables = [];
    for (let i = 0; i < bucket.length; i++) {
      const tok = bucket[i];
      let st = tok.startTime;
      let et = Math.max(st + 0.05, tok.endTime);
      if (i > 0 && st < syllables[i - 1].endTime) {
        st = syllables[i - 1].endTime;
        et = Math.max(st + 0.05, et);
      }
      const dispTxt = i === 0
        ? (tok.text.charAt(0).toLocaleUpperCase("vi-VN") + tok.text.slice(1))
        : normalizeMidCase(tok.text, syllables[i - 1]?.text || "");
      syllables.push({
        text: dispTxt,
        startTime: round3(st),
        endTime: round3(et),
        durationCs: Math.max(5, Math.round((et - st) * 100)),
        confidence: tok.confidence,
        ...(tok.logProb !== null ? { logProb: Number(tok.logProb.toFixed(4)) } : {}),
        unc: tok.confidence < 0.48
      });
    }
    const lineStart = syllables[0].startTime;
    const lineEnd = syllables[syllables.length - 1].endTime;
    const avgConf = syllables.reduce((s, sy) => s + (sy.confidence ?? 0.88), 0) / syllables.length;
    const uncCount = syllables.filter((sy) => sy.unc).length;
    const role = bucket[0].speakerId ? speakerRoles.get(bucket[0].speakerId) || "Nam" : "Nam";
    lines.push({
      lineIndex: lines.length + 1,
      role,
      text: syllables.map((s) => s.text).join(" "),
      startTime: lineStart,
      endTime: lineEnd,
      hasTiming: true,
      lineConfidence: Number(avgConf.toFixed(4)),
      uncCount,
      syllables
    });
    bucket = [];
  };

  for (let i = 0; i < cleanTokens.length; i++) {
    const tok = cleanTokens[i];
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1];
      const gap = tok.startTime - prev.endTime;
      const speakerChanged = Boolean(tok.speakerId && prev.speakerId && tok.speakerId !== prev.speakerId);
      const lineDur = tok.endTime - bucket[0].startTime;
      // Avoid creating a 1-word orphan line right before a natural pause/sentence break
      const nextTok = i + 1 < cleanTokens.length ? cleanTokens[i + 1] : null;
      const nextWillBreak = !nextTok || (nextTok.startTime - tok.endTime >= pauseSplitSec) || tok.endsSentence || Boolean(nextTok.speakerId && tok.speakerId && nextTok.speakerId !== tok.speakerId);
      const hitWordCap = bucket.length >= maxWordsPerLine && !(bucket.length === maxWordsPerLine && nextWillBreak && gap < 0.35);
      const shouldBreak =
        speakerChanged ||
        gap >= pauseSplitSec ||
        (prev.endsSentence && bucket.length >= 2) ||
        (prev.endsClause && bucket.length >= 4) ||
        hitWordCap ||
        (lineDur >= 5.2 && bucket.length >= 4 && gap >= 0.18);
      if (shouldBreak) {
        flushBucket();
      }
    }
    bucket.push(tok);
  }
  flushBucket();
  return lines;
}

/**
 * Transcribe audio directly via ElevenLabs Scribe (`POST /v1/speech-to-text`).
 * Works natively on original mixed audio (music + vocals) just like Youka!
 */
export async function transcribeWithElevenLabsScribe({
  audioPath,
  apiKey,
  model = "scribe_v2",
  languageCode = "",
  diarize = true,
  tempDir,
  ffmpegBin = "ffmpeg",
  signal = null,
  onProgress = null,
  fetchImpl = globalThis.fetch
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw new Error("Chưa nhập ElevenLabs API Key trong cấu hình AI & Beat.");
  }
  if (!audioPath || !fs.existsSync(audioPath)) {
    throw new Error(`Không tìm thấy file âm thanh để gửi lên ElevenLabs Scribe: ${audioPath}`);
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Runtime không hỗ trợ fetch().");
  }

  const primaryModel = resolveElevenLabsModel(model);
  const modelChain = primaryModel === "scribe_v2" ? ["scribe_v2", "scribe_v1"] : [primaryModel];
  const scratchDir = tempDir && fs.existsSync(tempDir) ? tempDir : path.dirname(audioPath);
  const mp3Path = path.join(
    scratchDir,
    `el_scribe_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.mp3`
  );

  let uploadPath = audioPath;
  let createdTemp = false;
  try {
    onProgress?.(18, "Đang nén nhẹ âm thanh (64kbps MP3) cho ElevenLabs Scribe...");
    const compressedOk = await compressAudioForCloud(audioPath, mp3Path, ffmpegBin, signal);
    if (compressedOk) {
      uploadPath = mp3Path;
      createdTemp = true;
    }
    if (signal?.aborted) {
      const ab = new Error("ElevenLabs Scribe bị hủy.");
      ab.name = "AbortError";
      throw ab;
    }

    const fileBytes = fs.readFileSync(uploadPath);
    const mime = uploadPath.toLowerCase().endsWith(".mp3") ? "audio/mpeg" : "audio/wav";
    const fileName = path.basename(uploadPath);

    let lastError = "ElevenLabs Scribe không phản hồi.";
    for (const candidateModel of modelChain) {
      if (signal?.aborted) {
        const ab = new Error("ElevenLabs Scribe bị hủy.");
        ab.name = "AbortError";
        throw ab;
      }
      onProgress?.(42, `ElevenLabs Scribe (${candidateModel}) đang nhận diện lời & mốc từng chữ...`);
      const form = new FormData();
      form.append("file", new Blob([fileBytes], { type: mime }), fileName);
      form.append("model_id", candidateModel);
      form.append("timestamps_granularity", "word");
      form.append("tag_audio_events", "false");
      if (diarize !== false) {
        form.append("diarize", "true");
      }
      if (languageCode && /^[a-z]{2,3}$/i.test(String(languageCode).trim())) {
        form.append("language_code", String(languageCode).trim().toLowerCase());
      }

      const resp = await fetchImpl(`${ELEVENLABS_API_BASE}/speech-to-text`, {
        method: "POST",
        headers: {
          "xi-api-key": key,
          Accept: "application/json"
        },
        body: form,
        signal: signal || undefined
      });

      if (resp.ok) {
        const json = await resp.json();
        const lines = parseElevenLabsScribeWordsToLines(json);
        onProgress?.(78, `ElevenLabs Scribe (${candidateModel}) xong ${lines.length} câu!`);
        return {
          lines,
          modelUsed: candidateModel,
          languageCode: json?.language_code || "",
          wordCount: lines.reduce((acc, ln) => acc + (ln.syllables?.length || 0), 0)
        };
      }

      let detail = "";
      try {
        const errJson = await resp.json();
        detail = errJson?.detail?.message || errJson?.detail || errJson?.message || "";
      } catch {
        detail = "";
      }
      lastError = `ElevenLabs Scribe HTTP ${resp.status}${detail ? `: ${String(detail).slice(0, 140)}` : ""}`;
      if (resp.status === 401 || resp.status === 403 || resp.status === 429) {
        break;
      }
    }
    throw new Error(lastError);
  } finally {
    if (createdTemp) {
      try {
        if (fs.existsSync(mp3Path)) fs.unlinkSync(mp3Path);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

/**
 * In-memory TTL manager for Parallel Prefetch sessions (Network lyrics pool + Cloud ASR).
 * Allows Stream 2 (Network) and Stream 3 (Cloud ASR on original audio) to start at t=0
 * alongside Stream 1 (RoFormer GPU separation), then be consumed instantly by `/api/ai/lyrics-align`.
 */
export class ParallelPrefetchManager {
  constructor() {
    this._entries = new Map();
  }

  _prune() {
    const now = Date.now();
    for (const [id, entry] of this._entries.entries()) {
      if (now - entry.createdAt > PREFETCH_TTL_MS) {
        try {
          entry.abortController.abort();
        } catch {
          // ignore
        }
        this._entries.delete(id);
      }
    }
    while (this._entries.size > MAX_PREFETCH_ENTRIES) {
      const oldestKey = this._entries.keys().next().value;
      const oldest = this._entries.get(oldestKey);
      if (oldest) {
        try {
          oldest.abortController.abort();
        } catch {
          // ignore
        }
      }
      this._entries.delete(oldestKey);
    }
  }

  start({
    songHint = "",
    lyricSource = "auto",
    networkPromiseFactory = null,
    cloudPromiseFactory = null,
    cloudProvider = "none"
  } = {}) {
    this._prune();
    const id = `pf_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const abortController = new AbortController();
    const entry = {
      id,
      createdAt: Date.now(),
      songHint,
      lyricSource,
      cloudProvider,
      abortController,
      networkDone: false,
      cloudDone: false,
      networkPromise: null,
      cloudPromise: null
    };

    const runFactory = (fn) => {
      try {
        return Promise.resolve(fn(abortController.signal));
      } catch (err) {
        return Promise.reject(err);
      }
    };

    if (typeof networkPromiseFactory === "function") {
      entry.networkPromise = runFactory(networkPromiseFactory)
        .then((pool) => {
          entry.networkDone = true;
          return Array.isArray(pool) ? pool : [];
        })
        .catch(() => {
          entry.networkDone = true;
          return [];
        });
    } else {
      entry.networkDone = true;
      entry.networkPromise = Promise.resolve([]);
    }

    if (typeof cloudPromiseFactory === "function") {
      entry.cloudPromise = runFactory(cloudPromiseFactory)
        .then((res) => {
          entry.cloudDone = true;
          return { ok: true, data: res, error: null };
        })
        .catch((err) => {
          entry.cloudDone = true;
          return {
            ok: false,
            data: null,
            error: err instanceof Error ? err.message : String(err)
          };
        });
    } else {
      entry.cloudDone = true;
      entry.cloudPromise = Promise.resolve({ ok: false, data: null, error: null });
    }

    this._entries.set(id, entry);
    return {
      prefetchId: id,
      cloudProvider,
      hasNetworkPrefetch: typeof networkPromiseFactory === "function",
      hasCloudPrefetch: typeof cloudPromiseFactory === "function"
    };
  }

  getStatus(prefetchId) {
    const entry = this._entries.get(String(prefetchId || ""));
    if (!entry) return null;
    return {
      prefetchId: entry.id,
      cloudProvider: entry.cloudProvider,
      networkDone: entry.networkDone,
      cloudDone: entry.cloudDone,
      elapsedMs: Date.now() - entry.createdAt
    };
  }

  async consume(prefetchId) {
    const key = String(prefetchId || "");
    const entry = this._entries.get(key);
    if (!entry) return null;
    this._entries.delete(key);
    const [candidatePool, cloudOutcome] = await Promise.all([
      entry.networkPromise,
      entry.cloudPromise
    ]);
    return {
      prefetchId: key,
      cloudProvider: entry.cloudProvider,
      candidatePool: Array.isArray(candidatePool) ? candidatePool : [],
      cloudOutcome: cloudOutcome || { ok: false, data: null, error: null },
      elapsedMs: Date.now() - entry.createdAt
    };
  }

  cancel(prefetchId) {
    const key = String(prefetchId || "");
    const entry = this._entries.get(key);
    if (!entry) return false;
    try {
      entry.abortController.abort();
    } catch {
      // ignore
    }
    this._entries.delete(key);
    return true;
  }

  cancelAll() {
    for (const entry of this._entries.values()) {
      try {
        entry.abortController.abort();
      } catch {
        // ignore
      }
    }
    this._entries.clear();
  }
}
