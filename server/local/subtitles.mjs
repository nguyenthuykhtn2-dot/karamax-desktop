import { computeSemanticSplitRanges } from "../../shared/vietnameseLyricSplitter.mjs";

var CJK_CHAR_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;
var CJK_SPLIT_RE = /([\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF])/g;
function hasCjkText(str) {
  return Boolean(str && CJK_CHAR_RE.test(str));
}
function tokenizeLyricWords(str) {
  if (!str) return [];
  return str.replace(CJK_SPLIT_RE, " $1 ").trim().split(/\s+/).filter(Boolean);
}
function parseTimestampToSeconds(val, fallback = 0) {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.max(0, val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    const mmss = trimmed.match(/^(\d{1,2}):(\d{2}(?:\.\d{1,3})?)$/);
    if (mmss) {
      return parseInt(mmss[1], 10) * 60 + parseFloat(mmss[2]);
    }
    const hhmmss = trimmed.match(/^(\d{1,2}):(\d{2}):(\d{2}(?:[.,]\d{1,3})?)$/);
    if (hhmmss) {
      return parseInt(hhmmss[1], 10) * 3600 + parseInt(hhmmss[2], 10) * 60 + parseFloat(hhmmss[3].replace(",", "."));
    }
    const num = parseFloat(trimmed);
    if (Number.isFinite(num)) return Math.max(0, num);
  }
  return Math.max(0, fallback);
}
function recomputeLineConfidenceMeta(syllables) {
  if (!Array.isArray(syllables) || syllables.length === 0) return {};
  let uncCount = 0;
  const confs = [];
  for (const s of syllables) {
    if (s && s.unc) uncCount++;
    if (s && typeof s.confidence === "number" && Number.isFinite(s.confidence)) {
      confs.push(s.confidence);
    }
  }
  const out = {};
  if (confs.length > 0) {
    out.lineConfidence = Number((confs.reduce((a, b) => a + b, 0) / confs.length).toFixed(4));
    out.uncCount = uncCount;
  } else if (uncCount > 0) {
    out.uncCount = uncCount;
  }
  return out;
}
function pickSyllableMeta(s) {
  const m = {};
  if (s.phoneticText) m.phoneticText = s.phoneticText;
  if (typeof s.confidence === "number" && Number.isFinite(s.confidence)) m.confidence = Number(s.confidence.toFixed(4));
  if (typeof s.logProb === "number" && Number.isFinite(s.logProb)) m.logProb = Number(s.logProb.toFixed(4));
  if (typeof s.unc === "boolean") m.unc = s.unc;
  if (typeof s.isFallback === "boolean") m.isFallback = s.isFallback;
  if (typeof s.onsetClass === "string" && s.onsetClass) m.onsetClass = s.onsetClass;
  if (typeof s.beatSnapped === "boolean") m.beatSnapped = s.beatSnapped;
  if (typeof s.isRecovered === "boolean") m.isRecovered = s.isRecovered;
  return m;
}
var HOMOGLYPH_TO_LATIN_MAP = {
  "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p", "\u0441": "c",
  "\u0443": "y", "\u0445": "x", "\u0456": "i", "\u0458": "j", "\u0455": "s",
  "\u0501": "d", "\u04BB": "h", "\u0475": "v", "\u051D": "w", "\u0454": "e",
  "\u0410": "A", "\u0412": "B", "\u0415": "E", "\u041A": "K", "\u041C": "M",
  "\u041D": "H", "\u041E": "O", "\u0420": "P", "\u0421": "C", "\u0422": "T",
  "\u0425": "X", "\u0406": "I", "\u0408": "J", "\u0405": "S", "\u04AE": "Y", "\u0423": "Y",
  "\u03B1": "a", "\u03B5": "e", "\u03BF": "o", "\u03C1": "p", "\u03BD": "v", "\u03B9": "i", "\u03BA": "k", "\u03C4": "t", "\u03C5": "u", "\u03C7": "x",
  "\u0391": "A", "\u0392": "B", "\u0395": "E", "\u0396": "Z", "\u0397": "H", "\u0399": "I",
  "\u039A": "K", "\u039C": "M", "\u039D": "N", "\u039F": "O", "\u03A1": "P", "\u03A4": "T", "\u03A5": "Y", "\u03A7": "X"
};
var NON_HOMOGLYPH_CYRILLIC_RE = /[\u0411\u0413\u0414\u0416\u0417\u0418\u0419\u041B\u041F\u0424\u0426\u0427\u0428\u0429\u042A\u042B\u042C\u042D\u042E\u042F\u0431\u0432\u0433\u0434\u0436\u0437\u0438\u0439\u043A\u043B\u043C\u043D\u043F\u0442\u0444\u0446\u0447\u0448\u0449\u044A\u044B\u044C\u044D\u044E\u044F\u0401\u0451]/g;
function sanitizeHomoglyphsAndUnicode(text) {
  if (typeof text !== "string" || !text) return text;
  const cleaned = text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, "")
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ")
    .normalize("NFC");
  if (!/[\u0370-\u052F]/.test(cleaned)) return cleaned;
  const hasLatin = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]/.test(cleaned);
  const cyrUnique = cleaned.match(NON_HOMOGLYPH_CYRILLIC_RE);
  if (!hasLatin && cyrUnique && cyrUnique.length >= 2) return cleaned;
  let out = "";
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    out += HOMOGLYPH_TO_LATIN_MAP[ch] ?? ch;
  }
  return out.normalize("NFC");
}
function normalizeLyricsTimestamps(rawLines, timeOffset = 0) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) return [];
  let prevLineStart = 0;
  const cleaned = rawLines.filter((l) => Boolean(l && (l.text || Array.isArray(l.syllables) && l.syllables.length > 0))).map((line, idx) => {
    const rawSylls = Array.isArray(line.syllables) ? line.syllables : [];
    const fallbackText = rawSylls.map((s) => sanitizeHomoglyphsAndUnicode(s.text || "")).join(" ").trim();
    const text = sanitizeHomoglyphsAndUnicode(line.text || fallbackText).trim();
    let st = parseTimestampToSeconds(
      line.startTime ?? rawSylls[0]?.startTime,
      prevLineStart + 0.5
    ) + timeOffset;
    st = Math.max(0, st);
    let et = parseTimestampToSeconds(
      line.endTime ?? rawSylls[rawSylls.length - 1]?.endTime,
      st + 3
    ) + timeOffset;
    et = Math.max(st + 0.5, et);
    prevLineStart = st;
    let sylCursor = st;
    const syllables = rawSylls.map((s) => {
      const wText = sanitizeHomoglyphsAndUnicode(s.text || "").trim();
      let sSt = parseTimestampToSeconds(s.startTime, sylCursor) + timeOffset;
      sSt = Math.max(st, Math.min(et - 0.05, sSt));
      sSt = Math.max(sylCursor, sSt);
      sylCursor = sSt;
      let sEt = parseTimestampToSeconds(s.endTime, sSt + 0.3) + timeOffset;
      sEt = Math.max(sSt + 0.05, Math.min(et, sEt));
      return {
        text: wText,
        startTime: Number(sSt.toFixed(3)),
        endTime: Number(sEt.toFixed(3)),
        durationCs: Math.max(5, Math.round((sEt - sSt) * 100)),
        ...pickSyllableMeta(s)
      };
    }).filter((s) => Boolean(s.text));
    const rawRole = typeof line.role === "string" ? line.role.trim() : "";
    const isStdRole = rawRole === "N\u1EEF" || rawRole === "Song ca" || rawRole === "Nam";
    const resolvedActorName = typeof line.actorName === "string" && line.actorName.trim() ? line.actorName.trim() : (!isStdRole && rawRole && rawRole !== "[Default]" ? rawRole : void 0);
    const role = isStdRole ? rawRole : (resolvedActorName || "Nam");
    return {
      lineIndex: line.lineIndex || idx + 1,
      role,
      text,
      startTime: Number(st.toFixed(3)),
      endTime: Number(et.toFixed(3)),
      syllables,
      ...typeof line.forceSignal === "boolean" ? { forceSignal: line.forceSignal } : {},
      ...resolvedActorName ? { actorName: resolvedActorName } : {},
      ...line.phoneticText ? { phoneticText: line.phoneticText } : {},
      ...typeof line.beatLockRho === "number" && Number.isFinite(line.beatLockRho) ? { beatLockRho: line.beatLockRho } : {},
      ...recomputeLineConfidenceMeta(syllables)
    };
  });
  cleaned.sort((a, b) => a.startTime - b.startTime);
  for (let i = 0; i < cleaned.length; i++) {
    const cur = cleaned[i];
    cur.lineIndex = i + 1;
    const next = i + 1 < cleaned.length ? cleaned[i + 1] : null;
    const hardLineCeil = next && next.startTime > cur.startTime + 0.35 ? Number((next.startTime - 0.05).toFixed(3)) : 999999;
    const words = tokenizeLyricWords(cur.text);
    const baseSylls = cur.syllables.length > 0 ? cur.syllables : words.map((w, idx) => {
      const step = Math.max(0.18, (cur.endTime - cur.startTime) / Math.max(1, words.length));
      const wSt = cur.startTime + idx * step;
      const wEt = cur.startTime + (idx + 1) * step;
      return {
        text: w,
        startTime: Number(wSt.toFixed(3)),
        endTime: Number(wEt.toFixed(3)),
        durationCs: Math.max(5, Math.round(step * 100))
      };
    });
    const locked = baseSylls.map((s) => ({
      text: s.text.trim(),
      startTime: Number(Number(s.startTime).toFixed(3)),
      endTime: Number(Number(s.endTime).toFixed(3)),
      durationCs: 20,
      ...pickSyllableMeta(s)
    }));
    for (let k = 0; k < locked.length; k++) {
      if (k > 0) {
        if (locked[k].startTime < locked[k - 1].startTime + 0.05) {
          locked[k].startTime = Number((locked[k - 1].startTime + 0.05).toFixed(3));
        }
        if (locked[k - 1].endTime > locked[k].startTime) {
          locked[k - 1].endTime = locked[k].startTime;
        }
        if (locked[k - 1].endTime <= locked[k - 1].startTime) {
          locked[k - 1].endTime = Number((locked[k - 1].startTime + 0.05).toFixed(3));
          if (locked[k].startTime < locked[k - 1].endTime) {
            locked[k].startTime = locked[k - 1].endTime;
          }
        }
        locked[k - 1].durationCs = Math.max(
          5,
          Math.round((locked[k - 1].endTime - locked[k - 1].startTime) * 100)
        );
      }
      if (locked[k].endTime > hardLineCeil && hardLineCeil > locked[k].startTime + 0.05) {
        locked[k].endTime = hardLineCeil;
      }
      if (locked[k].endTime <= locked[k].startTime) {
        locked[k].endTime = Number((locked[k].startTime + 0.1).toFixed(3));
      }
      locked[k].durationCs = Math.max(
        5,
        Math.round((locked[k].endTime - locked[k].startTime) * 100)
      );
    }
    if (locked.length > 0) {
      if (next) {
        const strictCeil = Number((next.startTime - 0.02).toFixed(3));
        const lineStart = locked[0].startTime;
        const oldEnd = locked[locked.length - 1].endTime;
        if (oldEnd > strictCeil && strictCeil > lineStart + 0.05) {
          const lastSyl = locked[locked.length - 1];
          if (lastSyl.startTime <= strictCeil - 0.05) {
            lastSyl.endTime = strictCeil;
            lastSyl.durationCs = Math.max(5, Math.round((lastSyl.endTime - lastSyl.startTime) * 100));
          } else {
            const avail = strictCeil - lineStart;
            const span = Math.max(0.05, oldEnd - lineStart);
            const minWord = Math.min(0.05, avail / locked.length);
            let cursor = lineStart;
            for (let k = 0; k < locked.length; k++) {
              const s = locked[k];
              const remAfter = (locked.length - 1 - k) * minWord;
              const scaledSt = lineStart + (s.startTime - lineStart) / span * avail;
              const scaledEt = lineStart + (s.endTime - lineStart) / span * avail;
              const stClamped = k === 0 ? lineStart : Math.max(cursor, Math.min(strictCeil - remAfter - minWord, scaledSt));
              const etClamped = k === locked.length - 1 ? strictCeil : Math.max(stClamped + minWord, Math.min(strictCeil - remAfter, scaledEt));
              s.startTime = Number(stClamped.toFixed(3));
              s.endTime = Number(etClamped.toFixed(3));
              s.durationCs = Math.max(5, Math.round((s.endTime - s.startTime) * 100));
              cursor = s.endTime;
            }
          }
        }
      }
      cur.syllables = locked;
      cur.startTime = locked[0].startTime;
      cur.endTime = locked[locked.length - 1].endTime;
      Object.assign(cur, recomputeLineConfidenceMeta(locked));
    }
  }
  return cleaned;
}
function capitalizeFirstChar(text) {
  const t = (text || "").trim();
  if (!t) return t;
  return t.charAt(0).toUpperCase() + t.slice(1);
}
function splitLongLyricLines(lines, maxWords = 7) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const limit = Math.max(3, Math.floor(maxWords));
  const output = [];
  for (const line of lines) {
    const lineIsCjk = hasCjkText(line.text || "");
    const effectiveLimit = lineIsCjk ? Math.max(limit, 10) : limit;
    let sylls = Array.isArray(line.syllables) && line.syllables.length > 0 ? line.syllables.map((s) => ({ ...s })) : [];
    if (sylls.length === 0) {
      const toks = tokenizeLyricWords(line.text || "");
      if (toks.length === 0) continue;
      const st = Number(line.startTime) || 0;
      const et = Math.max(st + 0.5, Number(line.endTime) || st + 2.5);
      const step = (et - st) / toks.length;
      sylls = toks.map((w, idx) => ({
        text: w,
        startTime: Number((st + idx * step).toFixed(3)),
        endTime: Number((st + (idx + 1) * step).toFixed(3)),
        durationCs: Math.max(5, Math.round(step * 100))
      }));
    }
    if (sylls.length <= effectiveLimit) {
      output.push({
        ...line,
        lineIndex: output.length + 1,
        syllables: sylls,
        startTime: sylls[0].startTime,
        endTime: sylls[sylls.length - 1].endTime,
        text: sylls.map((s) => s.text).join(lineIsCjk ? "" : " "),
        ...recomputeLineConfidenceMeta(sylls)
      });
      continue;
    }
    const ranges = computeSemanticSplitRanges(sylls, effectiveLimit);
    const parentStart = sylls[0].startTime;
    const parentEnd = Math.max(parentStart + sylls.length * 0.12, sylls[sylls.length - 1].endTime);
    const parentDur = parentEnd - parentStart;
    const hasCrushedChild = ranges.length >= 2 && parentDur >= sylls.length * 0.2 && ranges.some(([sIdx, eIdx]) => {
      const sub = sylls.slice(sIdx, eIdx);
      if (sub.length < 2) return false;
      const subDur = sub[sub.length - 1].endTime - sub[0].startTime;
      return subDur < sub.length * 0.135;
    });
    if (hasCrushedChild) {
      const weights = sylls.map((s) => Math.max(1, Math.min(2.2, Math.sqrt(Math.max(1, s.text.length) / 3))));
      const totalW = weights.reduce((a, b) => a + b, 0) || sylls.length;
      let cursor = parentStart;
      sylls = sylls.map((s, idx) => {
        const wDur = parentDur * weights[idx] / totalW;
        const st = Number(cursor.toFixed(3));
        const et = Number(Math.min(parentEnd, cursor + Math.max(0.08, wDur)).toFixed(3));
        cursor = et;
        return {
          ...s,
          startTime: st,
          endTime: Math.max(Number((st + 0.06).toFixed(3)), et),
          durationCs: Math.max(5, Math.round((Math.max(st + 0.06, et) - st) * 100))
        };
      });
    }
    ranges.forEach(([startIdx, endIdx], partIdx) => {
      const chunk = sylls.slice(startIdx, endIdx).map((s) => ({ ...s }));
      if (chunk.length === 0) return;
      if (partIdx > 0 && !lineIsCjk) {
        chunk[0].text = capitalizeFirstChar(chunk[0].text);
      }
      if (partIdx < ranges.length - 1) {
        chunk[chunk.length - 1].text = chunk[chunk.length - 1].text.replace(/[,;]+$/, "").trim() || chunk[chunk.length - 1].text;
      }
      output.push({
        lineIndex: output.length + 1,
        role: line.role,
        ...partIdx === 0 && typeof line.forceSignal === "boolean" ? { forceSignal: line.forceSignal } : {},
        ...line.actorName ? { actorName: line.actorName } : {},
        ...line.phoneticText ? { phoneticText: line.phoneticText } : {},
        ...typeof line.beatLockRho === "number" && Number.isFinite(line.beatLockRho) ? { beatLockRho: line.beatLockRho } : {},
        text: chunk.map((s) => s.text).join(lineIsCjk ? "" : " "),
        startTime: chunk[0].startTime,
        endTime: chunk[chunk.length - 1].endTime,
        syllables: chunk,
        ...recomputeLineConfidenceMeta(chunk)
      });
    });
  }
  return output;
}
function formatLrcTime(sec) {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.floor(safe % 1 * 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}
function formatSrtTime(sec) {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor(safe % 3600 / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.floor(safe % 1 * 1e3);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}
function generateLrcContent(lines, songTitle = "") {
  const normalized = normalizeLyricsTimestamps(lines);
  const header = [];
  if (songTitle) header.push(`[ti:${songTitle}]`);
  header.push("[by:KaraStudio AI]");
  const body = normalized.map((line) => {
    const lineTag = `[${formatLrcTime(line.startTime)}]`;
    if (line.syllables.length > 0) {
      const enhanced = line.syllables.map((s) => `<${formatLrcTime(s.startTime)}>${s.text}`).join(" ");
      return `${lineTag}${enhanced}`;
    }
    return `${lineTag}${line.text}`;
  });
  return [...header, "", ...body].join("\n");
}
function generateSrtContent(lines) {
  const normalized = normalizeLyricsTimestamps(lines);
  return normalized.map(
    (line, idx) => `${idx + 1}
${formatSrtTime(line.startTime)} --> ${formatSrtTime(line.endTime)}
${line.text}
`
  ).join("\n");
}
function parseImportedSubtitleContent(rawContent, ext = ".lrc") {
  const content = String(rawContent || "").replace(/^\uFEFF/, "");
  const lowerExt = ext.toLowerCase();
  if (lowerExt === ".srt") {
    const blocks = content.split(/\r?\n\r?\n+/);
    const parsed = [];
    for (const block of blocks) {
      const rows2 = block.split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
      const timeIdx = rows2.findIndex((r) => r.includes("-->"));
      if (timeIdx === -1) continue;
      const [startStr, endStr] = rows2[timeIdx].split("-->").map((s) => s.trim());
      const text = rows2.slice(timeIdx + 1).join(" ").replace(/<[^>]+>/g, "").trim();
      if (!text) continue;
      parsed.push({
        text,
        role: "Nam",
        startTime: parseTimestampToSeconds(startStr),
        endTime: parseTimestampToSeconds(endStr),
        syllables: []
      });
    }
    return normalizeLyricsTimestamps(parsed);
  }
  if (lowerExt === ".ass") {
    const NON_LYRIC_ASS_STYLES = new Set([
      "karaokecountdown",
      "karaokewatermark",
      "karaokeintrotitle",
      "karaokedecor",
      "karaokephonetic"
    ]);
    const assRows = [];
    const lines = content.split(/\r?\n/);
    for (const rawLine of lines) {
      const trimmedLine = rawLine.trim();
      if (!/^Dialogue:/i.test(trimmedLine)) continue;
      const payload = trimmedLine.slice("Dialogue:".length).trim();
      const parts = payload.split(",");
      if (parts.length < 10) continue;
      const layer = parseInt(parts[0], 10);
      const style = parts[3].trim();
      if (NON_LYRIC_ASS_STYLES.has(style.toLowerCase())) {
        continue;
      }
      const rawText = parts.slice(9).join(",");
      if (/\{[^}]*\\p[1-9]\d*[^}]*\}/i.test(rawText)) {
        continue;
      }
      assRows.push({
        layer: Number.isFinite(layer) ? layer : 0,
        style,
        startSec: parseTimestampToSeconds(parts[1].trim()),
        endSec: parseTimestampToSeconds(parts[2].trim()),
        rawText
      });
    }
    const hasKaramaxMultiLayer = assRows.some(
      (r) => r.layer >= 2 && (r.style === "KaraokeTop" || r.style === "KaraokeBottom")
    );
    const parsedByKey = /* @__PURE__ */ new Map();
    const parsed = [];
    for (const row of assRows) {
      if (hasKaramaxMultiLayer && (row.style === "KaraokeTop" || row.style === "KaraokeBottom") && (row.layer === 0 || row.layer === 1)) {
        continue;
      }
      const { startSec, endSec, rawText, layer } = row;
      const syllables = [];
      let cursor2 = startSec;
      const kTokenRe = /\{[^}]*\\k[fo]?(\d+)[^}]*\}([^{]*)/gi;
      let match;
      while ((match = kTokenRe.exec(rawText)) !== null) {
        const rawDurSec = parseInt(match[1], 10) / 100;
        const token = match[2].replace(/\\[Nn]/g, " ").replace(/\\h/g, " ").trim();
        const durSec = token ? Math.max(0.05, rawDurSec) : rawDurSec;
        if (token) {
          syllables.push({
            text: token,
            startTime: Number(cursor2.toFixed(3)),
            endTime: Number((cursor2 + durSec).toFixed(3)),
            durationCs: Math.round(durSec * 100)
          });
        }
        cursor2 += durSec;
      }
      const plainText = rawText.replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, " ").replace(/\\h/g, " ").trim();
      if (!plainText) continue;
      const candidate = {
        text: plainText,
        role: "Nam",
        startTime: startSec,
        endTime: syllables.length > 0 ? syllables[syllables.length - 1].endTime : endSec,
        syllables,
        _layer: layer
      };
      const dedupeKey = `${Math.round(startSec * 20)}|${plainText}`;
      const existingIdx = parsedByKey.get(dedupeKey);
      if (existingIdx !== void 0) {
        const prev = parsed[existingIdx];
        const prevScore = (prev.syllables.length > 0 ? 1e3 : 0) + prev._layer;
        const nextScore = (candidate.syllables.length > 0 ? 1e3 : 0) + candidate._layer;
        if (nextScore > prevScore) {
          parsed[existingIdx] = candidate;
        }
        continue;
      }
      parsedByKey.set(dedupeKey, parsed.length);
      parsed.push(candidate);
    }
    return normalizeLyricsTimestamps(parsed.map(({ _layer, ...rest }) => rest));
  }
  const rows = content.split(/\r?\n/);
  const timed = [];
  for (const row of rows) {
    const trimmed = row.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\](.*)$/);
    if (!m) continue;
    const lineStart = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
    const body = m[3].trim();
    if (!body) continue;
    const wordTags = [...body.matchAll(/<(\d{1,2}):(\d{2}(?:\.\d{1,3})?)>([^<]+)/g)];
    if (wordTags.length > 0) {
      const sylls = wordTags.map((wt, idx) => {
        const wSt = parseInt(wt[1], 10) * 60 + parseFloat(wt[2]);
        const nextTag = wordTags[idx + 1];
        const wEt = nextTag ? parseInt(nextTag[1], 10) * 60 + parseFloat(nextTag[2]) : wSt + 0.4;
        return {
          text: wt[3].trim(),
          startTime: Number(wSt.toFixed(3)),
          endTime: Number(Math.max(wSt + 0.08, wEt).toFixed(3))
        };
      }).filter((s) => Boolean(s.text));
      timed.push({
        startTime: lineStart,
        text: sylls.map((s) => s.text).join(" "),
        syllables: sylls
      });
    } else {
      timed.push({ startTime: lineStart, text: body, syllables: [] });
    }
  }
  if (timed.length > 0) {
    const parsed = timed.map((item, idx) => {
      const nextStart = timed[idx + 1]?.startTime ?? item.startTime + 4;
      const endTime = Math.min(item.startTime + 6, Math.max(item.startTime + 1.2, nextStart - 0.15));
      return {
        text: item.text,
        role: "Nam",
        startTime: item.startTime,
        endTime: item.syllables.length > 0 ? item.syllables[item.syllables.length - 1].endTime : endTime,
        syllables: item.syllables
      };
    });
    return normalizeLyricsTimestamps(parsed);
  }
  let cursor = 3;
  const plainParsed = rows.map((r) => r.trim()).filter(Boolean).map((txt) => {
    const words = tokenizeLyricWords(txt);
    const dur = Math.max(2, Math.min(5, words.length * 0.45));
    const st = cursor;
    const et = st + dur;
    cursor = et + 0.5;
    return { text: txt, role: "Nam", startTime: st, endTime: et, syllables: [] };
  });
  return normalizeLyricsTimestamps(plainParsed);
}

export {
  capitalizeFirstChar,
  generateLrcContent,
  generateSrtContent,
  hasCjkText,
  normalizeLyricsTimestamps,
  parseImportedSubtitleContent,
  sanitizeHomoglyphsAndUnicode,
  splitLongLyricLines,
  tokenizeLyricWords
};
