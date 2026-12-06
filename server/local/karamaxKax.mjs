import { computeEffectiveBeatSignals } from "../../shared/beatSignalRules.mjs";
import { resolveEffectiveKaramaxStyle } from "../../shared/karamaxStyleResolver.mjs";
import { hasCjkText, normalizeLyricsTimestamps } from "./subtitles.mjs";
import { execFile } from "child_process";
import fs15 from "fs";
import os4 from "os";
import path16 from "path";
import { promisify } from "util";

var execFileAsync = promisify(execFile);
var KARAMAX_RUNNING_COLOR_GUID = "4DF19916-12CA-4d76-869B-D623F2F47D28";
var KARAMAX_SIGNALS_LITS_GUID = "6B3FB3FE-0930-477d-9D69-97AA5F98258D";
var KARAMAX_TRANS_CROSSFADE_GUID = "DF05E056-A1FE-43a4-8C8A-5E6B5395DF0D";
function compareVersionDesc(a, b) {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}
function findKaramaxInstallation(customDir) {
  const candidates = [];
  if (customDir && customDir.trim()) {
    candidates.push(customDir.trim());
  }
  if (process.env.KARAMAX_DIR && process.env.KARAMAX_DIR.trim()) {
    candidates.push(process.env.KARAMAX_DIR.trim());
  }
  const baseDirs = [
    "C:\\Program Files\\Karamax Software\\SubtitleMaker2",
    "C:\\Program Files (x86)\\Karamax Software\\SubtitleMaker2"
  ];
  for (const base of baseDirs) {
    try {
      if (!fs15.existsSync(base)) continue;
      if (fs15.existsSync(path16.join(base, "Karamaxl.exe"))) {
        candidates.push(base);
      }
      const subdirs = fs15.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(compareVersionDesc);
      for (const sub of subdirs) {
        candidates.push(path16.join(base, sub));
      }
    } catch {
    }
  }
  for (const dir of candidates) {
    const toolPath = path16.join(dir, "Karamaxl.exe");
    if (fs15.existsSync(toolPath)) {
      const subPath = path16.join(dir, "SayaSub2.exe");
      return {
        installDir: dir,
        karamaxlPath: toolPath,
        sayaSubPath: fs15.existsSync(subPath) ? subPath : null,
        version: path16.basename(dir)
      };
    }
  }
  return null;
}
function hexToKaramaxArgb(hex, fallbackHex = "#FFFFFF", alphaOverride) {
  const parseHex = (input) => {
    if (!input || typeof input !== "string") return null;
    const clean = input.trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{3}$/.test(clean)) {
      const r2 = parseInt(clean[0] + clean[0], 16);
      const g2 = parseInt(clean[1] + clean[1], 16);
      const b2 = parseInt(clean[2] + clean[2], 16);
      return [255, r2, g2, b2];
    }
    if (/^[0-9a-fA-F]{6}$/.test(clean)) {
      const r2 = parseInt(clean.slice(0, 2), 16);
      const g2 = parseInt(clean.slice(2, 4), 16);
      const b2 = parseInt(clean.slice(4, 6), 16);
      return [255, r2, g2, b2];
    }
    if (/^[0-9a-fA-F]{8}$/.test(clean)) {
      const r2 = parseInt(clean.slice(0, 2), 16);
      const g2 = parseInt(clean.slice(2, 4), 16);
      const b2 = parseInt(clean.slice(4, 6), 16);
      const a2 = parseInt(clean.slice(6, 8), 16);
      return [a2, r2, g2, b2];
    }
    return null;
  };
  const parsed = parseHex(hex) || parseHex(fallbackHex) || [255, 255, 255, 255];
  const a = alphaOverride !== void 0 ? Math.max(0, Math.min(255, Math.round(alphaOverride))) : parsed[0];
  const [, r, g, b] = parsed;
  return ((a & 255) << 24 | (r & 255) << 16 | (g & 255) << 8 | b & 255) >>> 0;
}
function mapKaramaxAlign(align, fallback = 1) {
  if (align === "left") return 0;
  if (align === "center") return 1;
  if (align === "right") return 2;
  return fallback;
}
function resolveFontStyleString(isBold, isItalic) {
  if (isBold && isItalic) return "Bold Italic";
  if (isBold) return "Bold";
  if (isItalic) return "Italic";
  return "Regular";
}
function generateKaramaxKasContent(lines, styleConfig = {}, opts = {}) {
  const normalized = normalizeLyricsTimestamps(lines);
  const effectiveSignals = computeEffectiveBeatSignals(normalized);
  const resolved = resolveEffectiveKaramaxStyle(styleConfig);
  const basic = resolved.basic;
  const sub = resolved.subtitle;
  const eff = resolved.effects;
  const decor = resolved.decoration;
  const fontFamily = (styleConfig.font || resolved.font || "UVN Hong Ha").trim();
  const isBold = styleConfig.isBold !== false;
  const isItalic = Boolean(styleConfig.isItalic);
  const userScale = Math.max(0.4, (Number(styleConfig.fontSize) || 24) / 24);
  const vpScale = Math.max(0.4, (basic.viewportScalePct || 100) / 100);
  const karamaxFontSize = Math.max(24, Math.min(220, Math.round(78 * userScale * vpScale)));
  const rawStroke = styleConfig.strokeWidth !== void 0 ? Number(styleConfig.strokeWidth) : sub.stroke1.width;
  const strokeWidth = sub.stroke1.enabled ? Math.max(0.5, Number(((Number.isFinite(rawStroke) ? rawStroke : 3.5) * 1.9).toFixed(2))) : 0;
  const normalArgb = hexToKaramaxArgb(sub.fill.color || styleConfig.normalColor, "#FFFFFF");
  const normalArgb2 = sub.fill.mode !== "solid" && sub.fill.color2 ? hexToKaramaxArgb(sub.fill.color2, "#FFFFFF") : normalArgb;
  const strokeArgb = hexToKaramaxArgb(sub.stroke1.color || styleConfig.strokeColor, "#000000");
  const shadowArgb = hexToKaramaxArgb(sub.shadow.color || styleConfig.shadowColor, "#000000");
  const activeMaleHex = eff.fill.color || styleConfig.activeColor || "#06B6D4";
  const activeFemaleHex = styleConfig.activeColorFemale || "#EC4899";
  const activeDuetHex = styleConfig.activeColorDuet || "#F59E0B";
  const activeStrokeHex = (styleConfig.activeStrokeColor || eff.stroke1.color || styleConfig.strokeColor || "#000000").trim();
  const buildRunningColorEffect = (fillHex, strokeHex = activeStrokeHex, fillHex2) => {
    const c1 = hexToKaramaxArgb(fillHex, "#06B6D4");
    const c2 = fillHex2 ? hexToKaramaxArgb(fillHex2, fillHex) : c1;
    const sc = hexToKaramaxArgb(strokeHex, "#000000");
    return {
      enabled: true,
      guid: KARAMAX_RUNNING_COLOR_GUID,
      index: 0,
      "font.fill": true,
      "font.fill.color": [
        { color: c1, pos: 0.2 },
        { color: c2, pos: 0.8 }
      ],
      "font.stroke": eff.stroke1.enabled !== false && strokeWidth > 0,
      "font.stroke.color": [{ color: sc, pos: 0 }],
      "font.stroke.width": strokeWidth,
      "trans-in.enable_overlap": true,
      "trans-out.enable_overlap": true,
      "viewport.align": 1,
      "viewport.scale": 1
    };
  };
  const isSingleRow = styleConfig.layout === "center" || basic.layoutMode === "one-row";
  const layoutMode = isSingleRow ? 0 : basic.layoutMode === "scroll" ? 3 : 1;
  const rawVMargin = basic.viewportOffsetY !== void 0 ? Number(basic.viewportOffsetY) : styleConfig.verticalMargin !== void 0 ? Number(styleConfig.verticalMargin) : 45;
  const bottomY = Math.max(400, Math.min(1030, Math.round(1080 - Math.max(40, rawVMargin * 2.4))));
  const rowGapPx = Math.max(80, Math.round(karamaxFontSize * Math.max(1.15, Math.min(2.2, basic.lineSpacing || 1.45))));
  const topY = Math.max(200, bottomY - rowGapPx);
  const countdownMs = Math.max(1e3, Math.round((Number(styleConfig.countdownLeadTime) || 3.5) * 1e3));
  const signalsEnabled = decor.signalsEnabled && styleConfig.countdownType !== "none";
  const actorDefs = [
    { id: 1, name: "Nam", color: activeMaleHex, stroke: activeStrokeHex },
    { id: 2, name: "N\u1EEF", color: activeFemaleHex, stroke: activeStrokeHex },
    { id: 3, name: "Song ca", color: activeDuetHex, stroke: activeStrokeHex }
  ];
  const actorIdByName = /* @__PURE__ */ new Map([
    ["Nam", 1],
    ["N\u1EEF", 2],
    ["Song ca", 3]
  ]);
  const customNames = new Set(styleConfig.customActors || []);
  for (const line of normalized) {
    if (line.actorName && !actorIdByName.has(line.actorName)) {
      customNames.add(line.actorName);
    }
  }
  for (const customName of customNames) {
    if (!actorIdByName.has(customName)) {
      const nextId = actorDefs.length + 1;
      const actorOvr = styleConfig.actorStyles?.[customName];
      const col = actorOvr?.karamax?.effects?.fill?.color || actorOvr?.activeColor || activeMaleHex;
      const strk = actorOvr?.karamax?.effects?.stroke1?.color || actorOvr?.activeStrokeColor || activeStrokeHex;
      actorDefs.push({ id: nextId, name: customName, color: col, stroke: strk });
      actorIdByName.set(customName, nextId);
    }
  }
  const actors = actorDefs.map((def) => {
    const ovr = styleConfig.actorStyles?.[def.name];
    const fillHex = ovr?.karamax?.effects?.fill?.color || ovr?.activeColor || def.color;
    const strokeHex = ovr?.karamax?.effects?.stroke1?.color || ovr?.activeStrokeColor || def.stroke || activeStrokeHex;
    const actorStyle = {
      "effects.instance": [buildRunningColorEffect(fillHex, strokeHex)]
    };
    if (ovr?.font) actorStyle["font.family"] = ovr.font;
    if (ovr?.normalColor) {
      const nc = hexToKaramaxArgb(ovr.normalColor, "#FFFFFF");
      actorStyle["font.fill.color"] = [
        { color: nc, pos: 0.2 },
        { color: nc, pos: 0.8 }
      ];
    }
    return {
      id: def.id,
      name: def.name,
      element: { element: [] },
      style: actorStyle,
      modules: []
    };
  });
  const rows = normalized.map((line, idx) => {
    const startMs = Math.max(0, Math.round(line.startTime * 1e3));
    const lineIsCjk = hasCjkText(line.text);
    const elements = [];
    const sylls = line.syllables && line.syllables.length > 0 ? line.syllables : [
      {
        text: line.text,
        startTime: line.startTime,
        endTime: Math.max(line.startTime + 0.5, line.endTime),
        durationCs: Math.max(50, Math.round((line.endTime - line.startTime) * 100))
      }
    ];
    sylls.forEach((sy, sIdx) => {
      if (sIdx > 0 && !lineIsCjk) {
        elements.push({ string: " ", element: [] });
      }
      const wStartMs = Math.max(startMs, Math.round(sy.startTime * 1e3));
      const offsetMs = Math.max(0, wStartMs - startMs);
      const durMs = Math.max(50, Math.round(Math.max(0.05, sy.endTime - sy.startTime) * 1e3));
      const wordEl = {
        ...offsetMs > 0 ? { offset_time: offsetMs } : {},
        duration: durMs,
        words: sy.text,
        element: []
      };
      if (sy.phoneticText) {
        wordEl.phonetic = sy.phoneticText;
      }
      elements.push(wordEl);
    });
    const actorKey = line.actorName && actorIdByName.has(line.actorName) ? line.actorName : line.role;
    const actorId = actorIdByName.get(actorKey) ?? 1;
    return {
      flag: effectiveSignals[idx] ? 1 : 0,
      actor: actorId,
      start_time: startMs,
      lyric: {
        element: elements
      }
    };
  });
  const lastEndSec = normalized.reduce((acc, l) => Math.max(acc, l.endTime || 0), 0);
  const totalDurationMs = Math.max(
    1e3,
    Math.round(Math.max(Number(opts.durationSec || 0), lastEndSec + 3) * 1e3)
  );
  const mediaScriptObj = {
    playlists: [
      {
        id: 0,
        audio_only: false,
        mute: false,
        hide_video: false,
        producers: opts.mediaFilePath ? [
          {
            id: 1,
            filename: opts.mediaFilePath,
            duration: totalDurationMs
          }
        ] : []
      },
      {
        id: 1,
        audio_only: true,
        mute: false,
        hide_video: false,
        producers: []
      }
    ]
  };
  const kasDocument = {
    lyrics: [
      {
        style: {
          background: true,
          effects: true,
          "effects.instance": [buildRunningColorEffect(activeMaleHex, activeStrokeHex, eff.fill.mode !== "solid" ? eff.fill.color2 : void 0)],
          "font.aspect": Math.max(0.5, Math.min(2, (sub.aspectPct || 100) / 100)),
          "font.family": fontFamily,
          "font.fill": sub.fill.enabled !== false,
          "font.fill.color": [
            { color: normalArgb, pos: 0.2 },
            { color: normalArgb2, pos: 0.8 }
          ],
          "font.shadow": sub.shadow.enabled !== false,
          "font.shadow.angle": sub.shadow.angle ?? 45,
          "font.shadow.color": [{ color: shadowArgb, pos: 0 }],
          "font.shadow.distance": Math.max(0, Math.round(sub.shadow.distance ?? 4)),
          "font.size": karamaxFontSize,
          "font.specific.family": "Arial",
          "font.specific.style": "Regular",
          "font.specific.unicode_range.lower": 0,
          "font.specific.unicode_range.upper": 1023,
          "font.stroke": sub.stroke1.enabled !== false && strokeWidth > 0,
          "font.stroke.color": [{ color: strokeArgb, pos: 0 }],
          "font.stroke.mode": 0,
          "font.stroke.multi": [
            {
              index: 0,
              stroke: Boolean(sub.stroke2.enabled),
              "stroke.color": [{ color: hexToKaramaxArgb(sub.stroke2.color, "#00FFFF"), pos: 0 }],
              "stroke.width": Math.max(1, sub.stroke2.width || 2),
              "trans-in.enable_overlap": true,
              "trans-out.enable_overlap": true,
              "viewport.align": 1,
              "viewport.scale": 1
            },
            {
              index: 1,
              stroke: Boolean(sub.stroke3.enabled),
              "stroke.color": [{ color: hexToKaramaxArgb(sub.stroke3.color, "#7FFF00"), pos: 0 }],
              "stroke.width": Math.max(1, sub.stroke3.width || 2),
              "trans-in.enable_overlap": true,
              "trans-out.enable_overlap": true,
              "viewport.align": 1,
              "viewport.scale": 1
            }
          ],
          "font.stroke.soften": sub.stroke1.soften || 0,
          "font.stroke.width": strokeWidth,
          "font.style": resolveFontStyleString(isBold, isItalic),
          foreground: true,
          "layout.merged_rows_spacing": 0,
          "layout.mode": layoutMode,
          "layout.right_to_left": false,
          "layout.row.align": 1,
          "layout.row.multi.align": 1,
          "layout.row.multi.group": 2,
          "layout.row.multi.group_spacing": 64,
          "layout.row.multi.line_spacing": 16,
          "layout.row.multi.number": 4,
          "layout.row.multi.offset.y": 556,
          "layout.row.offset.y": bottomY,
          "layout.row.scroll.align": 1,
          "layout.row.scroll.initial_line": 1,
          "layout.row.scroll.line_spacing": 16,
          "layout.row.scroll.number": 4,
          "layout.row.scroll.offset.y": 556,
          "layout.row.scroll.scroll_start_line": 1,
          "layout.row1.align": mapKaramaxAlign(basic.row1Align, 0),
          "layout.row1.offset.x": 192,
          "layout.row1.offset.y": topY,
          "layout.row2.align": mapKaramaxAlign(basic.row2Align, 2),
          "layout.row2.offset.x": -192,
          "layout.row2.offset.y": bottomY,
          "layout.scale": 1,
          "layout.section_ending_mode": 0,
          signals: signalsEnabled,
          "signals.duration": countdownMs,
          "signals.instance": [
            {
              enabled: signalsEnabled,
              guid: KARAMAX_SIGNALS_LITS_GUID,
              index: 0,
              "trans-in.enable_overlap": true,
              "trans-out.enable_overlap": true,
              "viewport.align": 1,
              "viewport.scale": 1
            }
          ],
          "time.step_in": Math.max(300, Math.round(basic.stepInMs || 2e3)),
          "time.step_out": Math.max(300, Math.round(basic.stepOutMs || 2e3)),
          "trans-in": eff.transitionEnabled && eff.transitionInType !== "none",
          "trans-in.duration": Math.max(100, Math.round(eff.transitionInDurationMs || 500)),
          "trans-in.enable_overlap": true,
          "trans-in.instance": [
            {
              enabled: eff.transitionEnabled && eff.transitionInType !== "none",
              guid: KARAMAX_TRANS_CROSSFADE_GUID,
              index: 0,
              "trans-in.enable_overlap": true,
              "trans-out.enable_overlap": true,
              "viewport.align": 1,
              "viewport.scale": 1
            }
          ],
          "trans-out": eff.transitionEnabled && eff.transitionOutType !== "none",
          "trans-out.duration": Math.max(100, Math.round(eff.transitionOutDurationMs || 500)),
          "trans-out.enable_overlap": true,
          "trans-out.instance": [
            {
              enabled: eff.transitionEnabled && eff.transitionOutType !== "none",
              guid: "@",
              index: 0,
              "trans-in.enable_overlap": true,
              "trans-out.enable_overlap": true,
              "viewport.align": 1,
              "viewport.scale": 1
            }
          ],
          transition: eff.transitionEnabled !== false,
          "viewport.align": 1,
          "viewport.scale": 1
        },
        modules: [],
        actors,
        rows
      }
    ],
    project_setting: {
      duration: totalDurationMs,
      media_script: JSON.stringify(mediaScriptObj)
    }
  };
  return "\uFEFF" + JSON.stringify(kasDocument);
}
function mapActorNameToRole(actorName) {
  const norm = (actorName || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
  if (norm === "nu" || norm === "female") return "N\u1EEF";
  if (norm === "song ca" || norm === "sc" || norm === "duet") return "Song ca";
  return "Nam";
}
function parseKaramaxKasContent(rawContent) {
  const cleaned = String(rawContent || "").replace(/^\uFEFF/, "").trim();
  if (!cleaned) return [];
  const doc = JSON.parse(cleaned);
  const track = Array.isArray(doc?.lyrics) ? doc.lyrics[0] : null;
  if (!track || !Array.isArray(track.rows)) return [];
  const actorMap = /* @__PURE__ */ new Map();
  for (const a of track.actors || []) {
    if (typeof a.id === "number" && typeof a.name === "string") {
      actorMap.set(a.id, a.name);
    }
  }
  const parsed = [];
  for (const row of track.rows) {
    const startMs = Math.max(0, Number(row.start_time) || 0);
    const elements = Array.isArray(row.lyric?.element) ? row.lyric.element : [];
    const syllables = [];
    let cursorMs = startMs;
    let rawPieces = "";
    for (const el of elements) {
      if (typeof el.words === "string" && el.words.trim()) {
        const wStartMs = typeof el.offset_time === "number" ? startMs + el.offset_time : cursorMs;
        const durMs = Math.max(50, Number(el.duration) || 250);
        const wEndMs = wStartMs + durMs;
        cursorMs = wEndMs;
        syllables.push({
          text: el.words.trim(),
          startTime: Number((wStartMs / 1e3).toFixed(3)),
          endTime: Number((wEndMs / 1e3).toFixed(3)),
          durationCs: Math.max(5, Math.round(durMs / 10)),
          ...typeof el.phonetic === "string" && el.phonetic.trim() ? { phoneticText: el.phonetic.trim() } : {}
        });
        rawPieces += el.words;
      } else if (typeof el.string === "string") {
        rawPieces += el.string;
      }
    }
    const text = rawPieces.replace(/\s+/g, " ").trim() || syllables.map((s) => s.text).join(" ").trim();
    if (!text) continue;
    const actorName = typeof row.actor === "number" ? actorMap.get(row.actor) : void 0;
    const role = mapActorNameToRole(actorName);
    const isStandardRole = !actorName || actorName === "Nam" || actorName === "N\u1EEF" || actorName === "Song ca";
    parsed.push({
      role,
      ...!isStandardRole && actorName ? { actorName } : {},
      ...row.flag === 1 ? { forceSignal: true } : {},
      text,
      startTime: Number((startMs / 1e3).toFixed(3)),
      endTime: syllables.length > 0 ? syllables[syllables.length - 1].endTime : Number(((startMs + 2500) / 1e3).toFixed(3)),
      syllables
    });
  }
  return normalizeLyricsTimestamps(parsed);
}
async function convertKasToKaxWithKaramaxl(kasFilePath, outputKaxPath, lineCount, customKaramaxDir) {
  const install = findKaramaxInstallation(customKaramaxDir);
  if (!install) {
    throw new Error(
      "Kh\xF4ng t\xECm th\u1EA5y Karamax SubtitleMaker (Karamaxl.exe) tr\xEAn m\xE1y. Vui l\xF2ng c\xE0i \u0111\u1EB7t c\xF4ng c\u1EE5 h\u1ED7 tr\u1EE3 ho\u1EB7c xu\u1EA5t \u0111\u1ECBnh d\u1EA1ng .KAS \u0111\u1EC3 m\u1EDF b\u1EB1ng Karamax."
    );
  }
  fs15.mkdirSync(path16.dirname(outputKaxPath), { recursive: true });
  await execFileAsync(
    install.karamaxlPath,
    ["-i", kasFilePath, "-o", outputKaxPath, "-t", "kax"],
    {
      cwd: install.installDir,
      timeout: 3e4,
      windowsHide: true
    }
  );
  if (!fs15.existsSync(outputKaxPath)) {
    throw new Error("Karamaxl.exe kh\xF4ng t\u1EA1o \u0111\u01B0\u1EE3c t\u1EC7p .kax \u0111\u1EA7u ra.");
  }
  const head = fs15.readFileSync(outputKaxPath).subarray(0, 4);
  if (head.toString("ascii") !== "KAX\0") {
    throw new Error("T\u1EC7p .kax \u0111\u1EA7u ra kh\xF4ng \u0111\xFAng \u0111\u1ECBnh d\u1EA1ng KAX.");
  }
  const warning = lineCount > 5 ? "L\u01B0u \xFD: Karamaxl.exe xu\u1EA5t .kax kh\xF4ng k\xE8m ch\u1EEF k\xFD giao di\u1EC7n n\xEAn plugin Premiere (im-kax2) c\xF3 th\u1EC3 gi\u1EDBi h\u1EA1n 5 c\xE2u. N\u1EBFu c\u1EA7n \u0111\u1EE7 to\xE0n b\xE0i trong Premiere, h\xE3y m\u1EDF file .kas (ho\u1EB7c m\u1EDF trong Karamax) v\xE0 nh\u1EA5n Ctrl+S m\u1ED9t l\u1EA7n." : void 0;
  return {
    kaxPath: outputKaxPath,
    karamaxlPath: install.karamaxlPath,
    sayaSubPath: install.sayaSubPath,
    karamaxVersion: install.version,
    lineCount,
    warning
  };
}
async function exportKaxFile(outputKaxPath, lines, styleConfig = {}, opts = {}, customKaramaxDir) {
  const kasContent = generateKaramaxKasContent(lines, styleConfig, opts);
  const tmpDir = fs15.mkdtempSync(path16.join(os4.tmpdir(), "karastudio-kax-"));
  const tmpKas = path16.join(tmpDir, "export.kas");
  try {
    fs15.writeFileSync(tmpKas, kasContent, "utf8");
    return await convertKasToKaxWithKaramaxl(tmpKas, outputKaxPath, lines.length, customKaramaxDir);
  } finally {
    try {
      fs15.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
    }
  }
}
async function importKaxFile(kaxFilePath, customKaramaxDir) {
  if (!fs15.existsSync(kaxFilePath)) {
    throw new Error("Kh\xF4ng t\xECm th\u1EA5y t\u1EC7p .kax.");
  }
  const install = findKaramaxInstallation(customKaramaxDir);
  if (!install) {
    throw new Error(
      "Kh\xF4ng t\xECm th\u1EA5y Karamaxl.exe \u0111\u1EC3 \u0111\u1ECDc t\u1EC7p .kax."
    );
  }
  const tmpDir = fs15.mkdtempSync(path16.join(os4.tmpdir(), "karastudio-kax-in-"));
  const tmpKas = path16.join(tmpDir, "imported.kas");
  try {
    await execFileAsync(
      install.karamaxlPath,
      ["-i", kaxFilePath, "-o", tmpKas, "-t", "kas"],
      {
        cwd: install.installDir,
        timeout: 3e4,
        windowsHide: true
      }
    );
    if (!fs15.existsSync(tmpKas)) {
      throw new Error("Karamaxl.exe kh\xF4ng \u0111\u1ECDc \u0111\u01B0\u1EE3c t\u1EC7p .kax n\xE0y.");
    }
    const raw = fs15.readFileSync(tmpKas, "utf8");
    return parseKaramaxKasContent(raw);
  } finally {
    try {
      fs15.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
    }
  }
}

export {
  exportKaxFile,
  findKaramaxInstallation,
  generateKaramaxKasContent,
  importKaxFile,
  parseKaramaxKasContent
};
