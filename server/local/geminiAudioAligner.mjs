import { isWhisperHyphenOrVocalizationGibberish } from "../../shared/textGuards.mjs";
import { execFileSync, spawn } from "child_process";
import fs from "fs";
import path from "path";

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function hexCaseInsensitive(hex) {
  return hex.replace(/[a-f]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
}
function buildFlexibleSecretPattern(secret) {
  if (!secret) return null;
  let pattern = "";
  for (const ch of secret) {
    if (/^[A-Za-z0-9]$/.test(ch)) {
      pattern += ch;
      continue;
    }
    const alts = [escapeRegExp(ch)];
    try {
      const bytes = Buffer.from(ch, "utf8");
      const pct = Array.from(bytes).map((b) => `%${hexCaseInsensitive(b.toString(16).padStart(2, "0"))}`).join("");
      const dblPct = Array.from(bytes).map((b) => `%25${hexCaseInsensitive(b.toString(16).padStart(2, "0"))}`).join("");
      if (pct) alts.push(pct);
      if (dblPct) alts.push(dblPct);
    } catch {
    }
    let jsonEsc = "";
    let dblJsonEsc = "";
    for (let i = 0; i < ch.length; i++) {
      const hex4 = hexCaseInsensitive(ch.charCodeAt(i).toString(16).padStart(4, "0"));
      jsonEsc += `\\\\u${hex4}`;
      dblJsonEsc += `\\\\\\\\u${hex4}`;
    }
    if (jsonEsc) alts.push(jsonEsc, dblJsonEsc);
    if (ch === " ") alts.push("\\+");
    pattern += `(?:${alts.join("|")})`;
  }
  if (!pattern) return null;
  try {
    return new RegExp(pattern, "g");
  } catch {
    return null;
  }
}
function redactSecret(message, secret) {
  if (!message || !secret) return message;
  const trimmed = secret.trim();
  if (trimmed.length < 4) return message;
  const variants = /* @__PURE__ */ new Set([trimmed]);
  try {
    const encoded = encodeURIComponent(trimmed);
    if (encoded && encoded !== trimmed) {
      variants.add(encoded);
      try {
        const doubleEncoded = encodeURIComponent(encoded);
        if (doubleEncoded && doubleEncoded !== encoded) {
          variants.add(doubleEncoded);
        }
      } catch {
      }
    }
  } catch {
  }
  const rfc3986 = trimmed.replace(
    /[!'()*_.~-]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
  );
  if (rfc3986 !== trimmed) variants.add(rfc3986);
  try {
    const fullRfc3986 = encodeURIComponent(trimmed).replace(
      /[!'()*_.~-]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
    );
    if (fullRfc3986 !== trimmed) variants.add(fullRfc3986);
  } catch {
  }
  let out = message.split(trimmed).join("[REDACTED]");
  const flexRe = buildFlexibleSecretPattern(trimmed);
  if (flexRe) {
    out = out.replace(flexRe, "[REDACTED]");
  }
  const sortedVariants = [...variants].sort((a, b) => b.length - a.length);
  for (const variant of sortedVariants) {
    if (variant === trimmed) {
      out = out.split(trimmed).join("[REDACTED]");
    } else {
      out = out.replace(new RegExp(escapeRegExp(variant), "gi"), "[REDACTED]");
    }
  }
  return out;
}
var GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
var LEGACY_MODEL_UPGRADE = {
  "gemini-2.5-flash": "gemini-flash-latest",
  "gemini-2.5-pro": "gemini-pro-latest",
  "gemini-2.5-flash-lite": "gemini-flash-latest"
};
function resolveActiveGeminiModel(requested) {
  const raw = String(requested || "").trim();
  if (!raw) return "gemini-flash-latest";
  if (raw in LEGACY_MODEL_UPGRADE) return LEGACY_MODEL_UPGRADE[raw];
  if (raw === "gemini-flash-latest" || raw === "gemini-pro-latest" || raw === "gemini-3-flash-preview" || raw === "gemini-3.1-pro-preview") {
    return raw;
  }
  return "gemini-flash-latest";
}
function buildGeminiFallbackChain(requested) {
  const primary = resolveActiveGeminiModel(requested);
  const preferred = primary.includes("pro") ? [primary, "gemini-3.1-pro-preview", "gemini-pro-latest", "gemini-flash-latest", "gemini-3-flash-preview"] : [primary, "gemini-flash-latest", "gemini-3-flash-preview", "gemini-pro-latest", "gemini-3.1-pro-preview"];
  return [...new Set(preferred)];
}
function normalizeRole(raw) {
  const s = (raw || "").trim().toLowerCase();
  if (s.includes("n\u1EEF") || s.includes("nu") || s === "female") return "N\u1EEF";
  if (s.includes("song") || s.includes("duet") || s.includes("c\u1EA3")) return "Song ca";
  return "Nam";
}
function tokenizeWords(text) {
  const spaced = (text || "").replace(/([\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF])/g, " $1 ").trim();
  return spaced.split(/\s+/).filter(Boolean);
}
function readAudioDurationSec(audioPath) {
  try {
    const fd = fs.openSync(audioPath, "r");
    const hdr = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, hdr, 0, 64, 0);
    fs.closeSync(fd);
    if (bytesRead >= 44 && hdr.toString("ascii", 0, 4) === "RIFF" && hdr.toString("ascii", 8, 12) === "WAVE") {
      const byteRate = hdr.readUInt32LE(28);
      if (byteRate >= 1e3) {
        const totalSize = fs.statSync(audioPath).size;
        return Math.max(0, (totalSize - 44) / byteRate);
      }
    }
    if (bytesRead >= 26 && hdr.toString("ascii", 0, 4) === "fLaC" && (hdr[4] & 127) === 0) {
      const sampleRate = hdr[18] << 12 | hdr[19] << 4 | hdr[20] >> 4;
      const totalSamples = (hdr[21] & 15) * 4294967296 + hdr.readUInt32BE(22);
      if (sampleRate > 0 && totalSamples > 0) {
        return totalSamples / sampleRate;
      }
    }
  } catch {
  }
  try {
    const out = execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", audioPath],
      { encoding: "utf8", timeout: 5e3, windowsHide: true }
    );
    const dur = parseFloat(String(out || "").trim());
    return Number.isFinite(dur) && dur > 0 ? dur : 0;
  } catch {
    return 0;
  }
}
async function sliceCompressAudioForGemini(inputPath, outputMp3Path, startSec, durationSec, ffmpegBin = "ffmpeg") {
  const args = ["-y"];
  if (typeof startSec === "number" && startSec > 0) {
    args.push("-ss", startSec.toFixed(3));
  }
  args.push("-i", inputPath);
  if (typeof durationSec === "number" && durationSec > 0) {
    args.push("-t", durationSec.toFixed(3));
  }
  args.push("-ac", "1", "-ar", "22050", "-b:a", "48k", "-f", "mp3", outputMp3Path);
  return new Promise((resolve) => {
    const proc = spawn(ffmpegBin, args, { windowsHide: true });
    proc.on("error", () => resolve(false));
    proc.on("close", (code) => resolve(code === 0 && fs.existsSync(outputMp3Path)));
  });
}
function parseGeminiAlignedResponse(rawText, maxDurationSec) {
  if (!rawText || !rawText.trim()) return [];
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const arrStart = cleaned.indexOf("[");
    const arrEnd = cleaned.lastIndexOf("]");
    if (arrStart >= 0 && arrEnd > arrStart) {
      try {
        parsed = JSON.parse(cleaned.slice(arrStart, arrEnd + 1));
      } catch {
        parsed = null;
      }
    }
    if (!parsed) {
      const salvaged = [];
      const objRe = /\{[^{}]*"text"\s*:\s*"(?:\\.|[^"\\])*"[^{}]*\}/g;
      let m;
      while ((m = objRe.exec(cleaned)) !== null) {
        try {
          const obj = JSON.parse(m[0]);
          if (obj && typeof obj.text === "string" && Number.isFinite(Number(obj.startSec))) {
            salvaged.push(obj);
          }
        } catch {
        }
      }
      if (salvaged.length > 0) {
        parsed = salvaged;
      } else {
        return [];
      }
    }
  }
  let items = [];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === "object" && Array.isArray(parsed.lines)) {
    items = parsed.lines;
  }
  if (items.length === 0) return [];
  const valid = [];
  for (const item of items) {
    const text = String(item?.text || "").replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
    if (!text) continue;
    const st = Number(item?.startSec);
    const et = Number(item?.endSec);
    if (!Number.isFinite(st) || st < 0) continue;
    if (maxDurationSec && st >= maxDurationSec - 0.05) continue;
    const safeEt = Number.isFinite(et) && et > st + 0.12 ? et : st + Math.max(0.8, tokenizeWords(text).length * 0.35);
    const clampedSt = maxDurationSec ? Math.min(maxDurationSec - 0.1, st) : st;
    const clampedEt = maxDurationSec ? Math.min(maxDurationSec, safeEt) : safeEt;
    if (clampedEt <= clampedSt + 0.08) continue;
    valid.push({
      text,
      startTime: Number(clampedSt.toFixed(3)),
      endTime: Number(clampedEt.toFixed(3)),
      role: normalizeRole(item?.role)
    });
  }
  valid.sort((a, b) => a.startTime - b.startTime);
  const lines = [];
  const seenKeys = [];
  const normKey = (t) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  for (const item of valid) {
    const words = tokenizeWords(item.text);
    if (words.length === 0) continue;
    const acousticWordsForCheck = words.map((w, idx) => ({
      text: w,
      startTime: item.startTime + idx * 0.1,
      endTime: item.startTime + (idx + 1) * 0.1,
      role: item.role,
      globalIdx: idx
    }));
    if (isWhisperHyphenOrVocalizationGibberish(acousticWordsForCheck)) continue;
    const curKey = normKey(item.text);
    const nSeen = seenKeys.length;
    let isRapidLoop = false;
    if (curKey && nSeen >= 2) {
      const s1 = seenKeys[nSeen - 1];
      const s2 = seenKeys[nSeen - 2];
      const gap1 = item.startTime - s1.endTime;
      const gap2 = s1.startTime - s2.endTime;
      if (curKey === s1.key && s1.key === s2.key && gap1 <= 1.8 && gap2 <= 1.8) {
        isRapidLoop = true;
      } else if (nSeen >= 4) {
        const s3 = seenKeys[nSeen - 3];
        const s4 = seenKeys[nSeen - 4];
        if (curKey === s2.key && s2.key === s4.key && s1.key === s3.key && gap1 <= 1.6) {
          isRapidLoop = true;
        }
      }
    }
    seenKeys.push({ key: curKey, startTime: item.startTime, endTime: item.endTime });
    if (isRapidLoop) continue;
    let st = item.startTime;
    let et = item.endTime;
    if (lines.length > 0 && st < lines[lines.length - 1].startTime + 0.08) {
      if (normKey(lines[lines.length - 1].text) === curKey) continue;
      st = Number((lines[lines.length - 1].endTime + 0.02).toFixed(3));
    }
    if (lines.length > 0 && lines[lines.length - 1].endTime > st) {
      const prev = lines[lines.length - 1];
      prev.endTime = Number(Math.max(prev.startTime + 0.12, st - 0.02).toFixed(3));
      if (prev.syllables.length > 0) {
        const lastSyll = prev.syllables[prev.syllables.length - 1];
        lastSyll.endTime = Math.max(Number((lastSyll.startTime + 0.06).toFixed(3)), prev.endTime);
        lastSyll.durationCs = Math.max(5, Math.round((lastSyll.endTime - lastSyll.startTime) * 100));
      }
    }
    if (et <= st + 0.12) {
      et = Number((st + Math.max(0.35, words.length * 0.25)).toFixed(3));
    }
    const dur = et - st;
    const weights = words.map((w) => Math.max(1, Math.min(1.9, Math.sqrt(Math.max(1, w.length) / 3))));
    const totalW = weights.reduce((a, b) => a + b, 0) || words.length;
    const syllables = [];
    let cur = st;
    for (let i = 0; i < words.length; i++) {
      const wDur = dur * (weights[i] / totalW);
      const wSt = Number(cur.toFixed(3));
      const wEt = Number(Math.min(et, cur + Math.max(0.06, wDur)).toFixed(3));
      cur = wEt;
      syllables.push({
        text: words[i],
        startTime: wSt,
        endTime: Math.max(Number((wSt + 0.06).toFixed(3)), wEt),
        durationCs: Math.max(5, Math.round((Math.max(wSt + 0.06, wEt) - wSt) * 100))
      });
    }
    lines.push({
      lineIndex: lines.length + 1,
      role: item.role,
      text: words.join(" "),
      startTime: syllables[0].startTime,
      endTime: syllables[syllables.length - 1].endTime,
      syllables
    });
  }
  return lines;
}
function buildGeminiAlignmentPrompt(referenceLyrics, songHint, clipDurationSec, contextHint) {
  const hasRef = Boolean(referenceLyrics && referenceLyrics.trim().length > 10);
  const titleClause = songHint ? `Track / Mashup title hint: "${songHint}".
` : "";
  const durClause = clipDurationSec && clipDurationSec > 1 ? `EXACT AUDIO CLIP DURATION: ${clipDurationSec.toFixed(1)} seconds (all startSec and endSec MUST be relative to 0.00s..${clipDurationSec.toFixed(1)}s of THIS clip!).
` : "";
  const ctxParts = [];
  if (contextHint?.prevText) ctxParts.push(`Line sung RIGHT BEFORE this clip: "${String(contextHint.prevText).trim()}"`);
  if (contextHint?.nextText) ctxParts.push(`Line sung RIGHT AFTER this clip: "${String(contextHint.nextText).trim()}"`);
  const ctxClause = ctxParts.length > 0 ? `${ctxParts.join("\n")}
` : "";
  if (hasRef) {
    return `${titleClause}${durClause}${ctxClause}You are a precision Karaoke lyric time-aligner for Vietnamese and multilingual music (including EDM/Vinahouse remixes, heavy reverb, and multi-song Mashups).
Listen carefully to THIS audio clip from 0.00s to the end. If there is NO intelligible singing in this clip (pure instrumental, silence, or wordless vocalizations like "ah", "oh", "hmm"), return {"lines": []}.

STRICT RULES:
1. Transcribe ONLY the exact sung phrases you genuinely HEAR in THIS clip in chronological order \u2014 NEVER copy or dump unsung lines from Reference Lyrics that do not occur in this audio!
2. Whenever a sung phrase matches a line in Reference Lyrics (even under heavy remix beat, echo/reverb, or slightly slurred singing), you MUST copy the EXACT Vietnamese/original spelling and diacritics from Reference Lyrics verbatim \u2014 NEVER misspell or invent garbled Vietnamese nonsense!
3. Keep each output line short and natural for karaoke (4 to 7 words per line \u2014 split long sentences at singing pauses).
4. In a Mashup or remix, if the singer genuinely sings a different song or phrase NOT in Reference Lyrics, NEVER force-fit a wrong line from Reference Lyrics \u2014 transcribe the exact words you hear cleanly and meaningfully in the original language.
5. Ignore pure instrumental sections, DJ stutter chops (< 2 syllables), or non-lyric noises.
6. Set "startSec" to the exact second in THIS clip when the first syllable starts, and "endSec" when the last syllable ends (trim reverb tails).
7. Set "role" to "Nam" (male), "N\u1EEF" (female), or "Song ca" (duet).

Return ONLY JSON: {"lines": [{"startSec": 1.25, "endSec": 3.40, "role": "Nam", "text": "..."}]}

REFERENCE LYRICS (use ONLY as spelling/lyric reference for phrases you genuinely HEAR sung in THIS clip):
${referenceLyrics.trim().slice(0, 14e3)}`;
  }
  return `${titleClause}${durClause}${ctxClause}You are an ultra-accurate Vietnamese & multilingual singing-voice phonetic transcriber for karaoke (including EDM/Vinahouse remixes, heavy reverb, and multi-song Mashups).
Listen ONLY to the actual singing voice in THIS audio clip from 0.00s to the end. If there is NO intelligible lyric singing (pure instrumental, silence, or wordless vocalizations/humming/ad-libs like "ah", "oh", "\u01A1", "\u01B0", "hmm"), return {"lines": []}.

STRICT RULES:
1. Transcribe STRICTLY the exact words you genuinely HEAR sung in chronological order \u2014 NEVER invent, guess, or copy lines from other parts of the song that are not actually sung here!
2. Ignore wordless vowel vocalizations, humming, sighs, and non-lexical ad-libs ("ah", "oh", "\u01A1", "\u01B0", "hmm", "la la", "na na") \u2014 return {"lines": []} if there are no real lyric words.
3. NEVER repeat the same line 3 times on short DJ vocal chops or echo tails \u2014 transcribe each genuinely sung phrase ONCE when it occurs.
4. Keep each line concise (4 to 7 words, natural singing phrase).
5. Set "startSec" to the exact second in THIS clip when the first syllable starts, and "endSec" when the last syllable finishes (trim reverb tails).
6. Set "role" to "Nam" (male), "N\u1EEF" (female), or "Song ca" (duet).

Return ONLY JSON: {"lines": [{"startSec": 1.25, "endSec": 3.40, "role": "Nam", "text": "..."}]}`;
}
async function callGeminiOnAudioBuffer(params) {
  const { audioBuf, mimeType, apiKey, modelChain, prompt, clipDurationSec } = params;
  const body = {
    contents: [
      {
        role: "user",
        parts: [
          {
            inlineData: {
              mimeType,
              data: audioBuf.toString("base64")
            }
          },
          { text: prompt }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 65536,
      thinkingConfig: { thinkingLevel: "LOW" },
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          lines: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                startSec: { type: "NUMBER" },
                endSec: { type: "NUMBER" },
                role: { type: "STRING", enum: ["Nam", "N\u1EEF", "Song ca"] },
                text: { type: "STRING" }
              },
              required: ["startSec", "endSec", "role", "text"]
            }
          }
        },
        required: ["lines"]
      }
    }
  };
  let lastError = "Gemini API kh\xF4ng ph\u1EA3n h\u1ED3i.";
  for (let idx = 0; idx < modelChain.length; idx++) {
    const candidateModel = modelChain[idx];
    const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(candidateModel)}:generateContent`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12e4);
    let resp;
    try {
      resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (netErr) {
      lastError = redactSecret(`L\u1ED7i m\u1EA1ng khi g\u1ECDi ${candidateModel}: ${netErr.message}`, apiKey);
      break;
    } finally {
      clearTimeout(timeoutId);
    }
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => "");
      let errMsg = `Gemini API l\u1ED7i HTTP ${resp.status}`;
      try {
        const errJson = JSON.parse(errTxt);
        if (errJson?.error?.message) errMsg = `Gemini API (${resp.status}): ${errJson.error.message}`;
      } catch {
        if (errTxt) errMsg += `: ${redactSecret(errTxt, apiKey).slice(0, 200)}`;
      }
      errMsg = redactSecret(errMsg, apiKey);
      if (resp.status === 400 && /thinking/i.test(errMsg)) {
        const bodyNoThink = {
          ...body,
          generationConfig: {
            temperature: body.generationConfig.temperature,
            maxOutputTokens: body.generationConfig.maxOutputTokens,
            responseMimeType: body.generationConfig.responseMimeType,
            responseSchema: body.generationConfig.responseSchema
          }
        };
        const retryController = new AbortController();
        const retryTimeoutId = setTimeout(() => retryController.abort(), 12e4);
        let retryResp;
        try {
          retryResp = await fetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey
            },
            body: JSON.stringify(bodyNoThink),
            signal: retryController.signal
          });
        } catch (retryErr) {
          lastError = redactSecret(
            `L\u1ED7i m\u1EA1ng khi g\u1ECDi ${candidateModel}: ${retryErr.message}`,
            apiKey
          );
          break;
        } finally {
          clearTimeout(retryTimeoutId);
        }
        if (retryResp.ok) {
          resp = retryResp;
        } else {
          const retryErrTxt = await retryResp.text().catch(() => "");
          let retryErrMsg = `Gemini API l\u1ED7i HTTP ${retryResp.status}`;
          try {
            const retryErrJson = JSON.parse(retryErrTxt);
            if (retryErrJson?.error?.message) {
              retryErrMsg = `Gemini API (${retryResp.status}): ${retryErrJson.error.message}`;
            }
          } catch {
            if (retryErrTxt) retryErrMsg += `: ${redactSecret(retryErrTxt, apiKey).slice(0, 200)}`;
          }
          lastError = redactSecret(retryErrMsg, apiKey);
          continue;
        }
      } else {
        lastError = errMsg;
        if (resp.status === 404 || resp.status === 503) {
          continue;
        }
        throw new Error(errMsg);
      }
    }
    const payload = await resp.json();
    const parts = payload?.candidates?.[0]?.content?.parts || [];
    const rawOut = parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text || "").join("\n").trim();
    const lines = parseGeminiAlignedResponse(rawOut, clipDurationSec);
    return { lines, modelUsed: candidateModel };
  }
  throw new Error(redactSecret(lastError, apiKey));
}
async function alignVocalsWithGeminiAudio(options) {
  const {
    vocalsPath,
    apiKey,
    model = "gemini-flash-latest",
    referenceLyrics,
    pureAcoustic = false,
    songHint,
    tempDir,
    ffmpegBin = "ffmpeg",
    onProgress
  } = options;
  const effectiveRef = pureAcoustic ? void 0 : referenceLyrics;
  const trimmedKey = (apiKey || "").trim();
  if (!trimmedKey) {
    throw new Error("Ch\u01B0a nh\u1EADp Gemini API Key trong c\u1EA5u h\xECnh AI & Beat.");
  }
  if (!vocalsPath || !fs.existsSync(vocalsPath)) {
    throw new Error("Kh\xF4ng t\xECm th\u1EA5y file gi\u1ECDng h\xE1t (vocals) \u0111\u1EC3 g\u1EEDi l\xEAn Gemini Audio.");
  }
  const totalDur = readAudioDurationSec(vocalsPath);
  const modelChain = buildGeminiFallbackChain(model);
  const tmpFiles = [];
  try {
    if (totalDur <= 55) {
      const mp3Path = path.join(tempDir, `gemini_vocals_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp3`);
      tmpFiles.push(mp3Path);
      onProgress?.(22, "\u0110ang n\xE9n nh\u1EB9 gi\u1ECDng h\xE1t (48kbps MP3) cho Gemini Audio...");
      const ok = await sliceCompressAudioForGemini(vocalsPath, mp3Path, void 0, void 0, ffmpegBin);
      const uploadPath = ok ? mp3Path : vocalsPath;
      const ext = path.extname(vocalsPath).toLowerCase();
      const rawMime = ext === ".flac" ? "audio/flac" : ext === ".mp3" ? "audio/mp3" : ext === ".ogg" ? "audio/ogg" : ext === ".m4a" ? "audio/mp4" : "audio/wav";
      const mimeType = ok ? "audio/mp3" : rawMime;
      const audioBuf = fs.readFileSync(uploadPath);
      onProgress?.(40, `\u0110ang g\u1EEDi gi\u1ECDng h\xE1t l\xEAn ${modelChain[0]} nghe...`);
      const prompt = buildGeminiAlignmentPrompt(effectiveRef, songHint, totalDur > 0 ? totalDur : void 0);
      const res = await callGeminiOnAudioBuffer({
        audioBuf,
        mimeType,
        apiKey: trimmedKey,
        modelChain,
        prompt,
        clipDurationSec: totalDur > 0 ? totalDur : void 0
      });
      if (res.lines.length === 0) {
        throw new Error(`${res.modelUsed} kh\xF4ng ph\xE1t hi\u1EC7n c\xE2u h\xE1t n\xE0o trong file \xE2m thanh.`);
      }
      return res;
    }
    const chunkDur = 45;
    const overlapSec = 4;
    const strideSec = chunkDur - overlapSec;
    const chunks = [];
    let pos = 0;
    while (pos < totalDur - 1.5) {
      const len = Math.min(chunkDur, totalDur - pos);
      const isFirst = chunks.length === 0;
      const isLast = pos + len >= totalDur - 0.5;
      chunks.push({
        idx: chunks.length,
        startSec: pos,
        durSec: len,
        keepMin: isFirst ? 0 : pos + overlapSec * 0.5,
        keepMax: isLast ? totalDur + 1 : pos + len - overlapSec * 0.5
      });
      if (isLast) break;
      pos += strideSec;
    }
    onProgress?.(22, `\u0110ang chia gi\u1ECDng h\xE1t th\xE0nh ${chunks.length} \u0111o\u1EA1n 45s n\u1ED1i g\u1ED1i (ch\u1ED1ng \u0111\u1EE9t c\xE2u & l\u1EC7ch m\u1ED1c)...`);
    const chunkBuffers = [];
    for (const c of chunks) {
      const mp3Path = path.join(
        tempDir,
        `gemini_chunk_${Date.now()}_${c.idx}_${Math.random().toString(36).slice(2, 5)}.mp3`
      );
      tmpFiles.push(mp3Path);
      const ok = await sliceCompressAudioForGemini(vocalsPath, mp3Path, c.startSec, c.durSec, ffmpegBin);
      if (ok && fs.existsSync(mp3Path)) {
        chunkBuffers.push({
          startSec: c.startSec,
          durSec: c.durSec,
          keepMin: c.keepMin,
          keepMax: c.keepMax,
          buf: fs.readFileSync(mp3Path),
          mimeType: "audio/mp3"
        });
      }
    }
    if (chunkBuffers.length === 0) {
      throw new Error("Kh\xF4ng th\u1EC3 n\xE9n gi\u1ECDng h\xE1t b\u1EB1ng FFmpeg cho Gemini Audio.");
    }
    const allRawLines = [];
    let resolvedModel = modelChain[0];
    let completed = 0;
    const concurrency = 3;
    for (let i = 0; i < chunkBuffers.length; i += concurrency) {
      const batch = chunkBuffers.slice(i, i + concurrency);
      onProgress?.(
        28 + Math.round(completed / chunkBuffers.length * 34),
        `Gemini (${resolvedModel}) \u0111ang nghe song song \u0111o\u1EA1n ${i + 1}\u2013${Math.min(chunkBuffers.length, i + concurrency)}/${chunkBuffers.length}...`
      );
      const batchResults = await Promise.all(
        batch.map(async (cb) => {
          const prompt = buildGeminiAlignmentPrompt(effectiveRef, songHint, cb.durSec);
          const res = await callGeminiOnAudioBuffer({
            audioBuf: cb.buf,
            mimeType: cb.mimeType,
            apiKey: trimmedKey,
            modelChain,
            prompt,
            clipDurationSec: cb.durSec
          });
          resolvedModel = res.modelUsed;
          return { offset: cb.startSec, keepMin: cb.keepMin, keepMax: cb.keepMax, lines: res.lines };
        })
      );
      for (const br of batchResults) {
        for (const l of br.lines) {
          const absSt = Number((br.offset + l.startTime).toFixed(3));
          const absEt = Number((br.offset + l.endTime).toFixed(3));
          const mid = 0.5 * (absSt + absEt);
          if (mid < br.keepMin || mid > br.keepMax) continue;
          allRawLines.push({
            startSec: absSt,
            endSec: absEt,
            role: l.role,
            text: l.text
          });
        }
      }
      completed += batch.length;
    }
    onProgress?.(64, `\u0110\xE3 nghe xong b\u1EB1ng ${resolvedModel} (${allRawLines.length} c\xE2u) \u2014 \u0111ang \u0111\u1ED1i chi\u1EBFu l\u1EDDi chu\u1EA9n...`);
    const merged = parseGeminiAlignedResponse(JSON.stringify({ lines: allRawLines }), totalDur);
    if (merged.length === 0) {
      throw new Error(`${resolvedModel} kh\xF4ng tr\u1EA3 v\u1EC1 c\xE2u h\xE1t h\u1EE3p l\u1EC7 n\xE0o.`);
    }
    return { lines: merged, modelUsed: resolvedModel };
  } finally {
    for (const fp of tmpFiles) {
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
      }
    }
  }
}
async function rescueVocalHolesWithGemini(options) {
  const {
    vocalsPath,
    holes,
    apiKey,
    model = "gemini-flash-latest",
    referenceLyrics,
    songHint,
    tempDir,
    ffmpegBin = "ffmpeg",
    onProgress
  } = options;
  const trimmedKey = (apiKey || "").trim();
  if (!trimmedKey || !vocalsPath || !fs.existsSync(vocalsPath) || !Array.isArray(holes) || holes.length === 0) {
    return { lines: [], clips: [], modelUsed: resolveActiveGeminiModel(model), rescuedClips: 0 };
  }
  const totalDur = readAudioDurationSec(vocalsPath);
  const sorted = holes.map((h) => ({
    startTime: Math.max(0, Number(h.startTime) - 0.35),
    endTime: totalDur > 0 ? Math.min(totalDur, Number(h.endTime) + 0.35) : Number(h.endTime) + 0.35,
    prevText: String(h.prevText || "").trim(),
    nextText: String(h.nextText || "").trim()
  })).filter((h) => h.endTime - h.startTime >= 1.2).sort((a, b) => a.startTime - b.startTime);
  const mergedClips = [];
  for (const h of sorted) {
    const prev = mergedClips[mergedClips.length - 1];
    if (prev && h.startTime - prev.endSec <= 2.2 && h.endTime - prev.startSec <= 22) {
      prev.endSec = Math.max(prev.endSec, h.endTime);
      if (h.nextText) prev.nextText = h.nextText;
    } else {
      mergedClips.push({
        startSec: h.startTime,
        endSec: Math.min(h.startTime + 22, h.endTime),
        prevText: h.prevText,
        nextText: h.nextText
      });
    }
  }
  const selectedClips = mergedClips.slice(0, 8);
  if (selectedClips.length === 0) {
    return { lines: [], clips: [], modelUsed: resolveActiveGeminiModel(model), rescuedClips: 0 };
  }
  const modelChain = buildGeminiFallbackChain(model);
  const tmpFiles = [];
  const allRawLines = [];
  const perClipResults = [];
  let resolvedModel = modelChain[0];
  try {
    onProgress?.(72, `Gemini c\u1EE9u vi\u1EC7n ${selectedClips.length} \u0111o\u1EA1n gi\u1ECDng h\xE1t b\u1ECB m\u1EDD...`);
    const clipTasks = selectedClips.map(async (clip, idx) => {
      const durSec = Math.max(1, clip.endSec - clip.startSec);
      const mp3Path = path.join(
        tempDir,
        `gemini_rescue_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}.mp3`
      );
      tmpFiles.push(mp3Path);
      const ok = await sliceCompressAudioForGemini(vocalsPath, mp3Path, clip.startSec, durSec, ffmpegBin);
      if (!ok || !fs.existsSync(mp3Path)) return { clip, rawLines: [] };
      const buf = fs.readFileSync(mp3Path);
      const prompt = buildGeminiAlignmentPrompt(referenceLyrics, songHint, durSec, {
        prevText: clip.prevText,
        nextText: clip.nextText
      });
      const res = await callGeminiOnAudioBuffer({
        audioBuf: buf,
        mimeType: "audio/mp3",
        apiKey: trimmedKey,
        modelChain,
        prompt,
        clipDurationSec: durSec
      });
      resolvedModel = res.modelUsed;
      const rawLines = res.lines.map((l) => ({
        startSec: Number((clip.startSec + l.startTime).toFixed(3)),
        endSec: Number((clip.startSec + l.endTime).toFixed(3)),
        role: l.role,
        text: l.text
      }));
      return { clip, rawLines };
    });
    const settled = await Promise.allSettled(clipTasks);
    for (const s of settled) {
      if (s.status === "fulfilled" && s.value && Array.isArray(s.value.rawLines) && s.value.rawLines.length > 0) {
        allRawLines.push(...s.value.rawLines);
        const clipLines = parseGeminiAlignedResponse(JSON.stringify({ lines: s.value.rawLines }), totalDur || void 0);
        if (clipLines.length > 0) {
          perClipResults.push({ clip: s.value.clip, lines: clipLines });
        }
      }
    }
    if (allRawLines.length === 0) {
      return { lines: [], clips: [], modelUsed: resolvedModel, rescuedClips: selectedClips.length };
    }
    const merged = parseGeminiAlignedResponse(JSON.stringify({ lines: allRawLines }), totalDur || void 0);
    return { lines: merged, clips: perClipResults, modelUsed: resolvedModel, rescuedClips: selectedClips.length };
  } finally {
    for (const fp of tmpFiles) {
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
      }
    }
  }
}
async function verifyGeminiApiKey(apiKey, model = "gemini-flash-latest") {
  const key = (apiKey || "").trim();
  if (!key) return { ok: false, message: "Vui l\xF2ng nh\u1EADp Gemini API Key." };
  const chain = buildGeminiFallbackChain(model);
  let lastMsg = "Kh\xF4ng th\u1EC3 k\u1EBFt n\u1ED1i Gemini API.";
  for (const cand of chain) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3e4);
    try {
      const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(cand)}:generateContent`;
      const resp = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "ok" }] }],
          generationConfig: { maxOutputTokens: 4 }
        }),
        signal: controller.signal
      });
      if (resp.ok) {
        const resolved = resolveActiveGeminiModel(cand);
        return {
          ok: true,
          resolvedModel: resolved,
          message: `K\u1EBFt n\u1ED1i th\xE0nh c\xF4ng t\u1EDBi ${cand}!`
        };
      }
      const errTxt = await resp.text().catch(() => "");
      let msg = `API Key / Model l\u1ED7i (HTTP ${resp.status})`;
      try {
        const j = JSON.parse(errTxt);
        if (j?.error?.message) msg = j.error.message;
      } catch {
        if (errTxt) {
          const safeTxt = redactSecret(errTxt, key).slice(0, 200);
          if (safeTxt) msg += `: ${safeTxt}`;
        }
      }
      msg = redactSecret(msg, key);
      lastMsg = msg;
      if (resp.status === 404) continue;
      return { ok: false, message: msg };
    } catch (err) {
      return {
        ok: false,
        message: redactSecret(`Kh\xF4ng th\u1EC3 k\u1EBFt n\u1ED1i Google Gemini API: ${err.message}`, key)
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }
  return { ok: false, message: redactSecret(lastMsg, key) };
}

export {
  alignVocalsWithGeminiAudio,
  redactSecret,
  rescueVocalHolesWithGemini,
  resolveActiveGeminiModel,
  verifyGeminiApiKey
};
