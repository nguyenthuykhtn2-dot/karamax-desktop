import fs from "fs";
import { spawn, spawnSync } from "child_process";

/**
 * EBU R128 loudness normalization presets matching KaraStudio Pro Export UI.
 */
export const LOUDNESS_PRESETS = Object.freeze({
  off: Object.freeze({
    id: "off",
    label: "Tắt (Giữ nguyên)",
    enabled: false,
    i: null,
    tp: null,
    lra: 11
  }),
  social: Object.freeze({
    id: "social",
    label: "YouTube / TikTok / Facebook (-14 LUFS)",
    enabled: true,
    i: -14,
    tp: -1,
    lra: 11
  }),
  apple: Object.freeze({
    id: "apple",
    label: "Apple Music / Podcast (-16 LUFS)",
    enabled: true,
    i: -16,
    tp: -1,
    lra: 11
  }),
  strong: Object.freeze({
    id: "strong",
    label: "Mạnh / Sân khấu (-11 LUFS)",
    enabled: true,
    i: -11,
    tp: -1,
    lra: 11
  }),
  tv: Object.freeze({
    id: "tv",
    label: "Truyền hình EBU R128 (-23 LUFS)",
    enabled: true,
    i: -23,
    tp: -1,
    lra: 11
  }),
  tvus: Object.freeze({
    id: "tvus",
    label: "Truyền hình US ATSC (-24 LUFS)",
    enabled: true,
    i: -24,
    tp: -2,
    lra: 11
  }),
  custom: Object.freeze({
    id: "custom",
    label: "Tùy chỉnh",
    enabled: true,
    i: -14,
    tp: -1,
    lra: 11
  })
});

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function makeEven(n, fallback = 2) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return fallback;
  return Math.max(2, Math.round(v / 2) * 2);
}

function cleanFilterFragment(frag) {
  return String(frag || "").trim().replace(/^,+/, "").replace(/,+$/, "");
}

function formatGain(val, fallback = 1) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback.toFixed(4);
  return n.toFixed(4);
}

function dbToLinearGain(db, fallback = 1) {
  const n = Number(db);
  if (!Number.isFinite(n)) return fallback;
  return Math.pow(10, n / 20);
}

function scaleBitrateSpec(bvSpec, factor = 0.7) {
  const raw = String(bvSpec || "8M").trim();
  const m = raw.match(/^([0-9]+(?:\.[0-9]+)?)\s*([kKmM]?)$/);
  if (!m) return raw;
  const num = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  if (!Number.isFinite(num) || num <= 0) return raw;
  if (unit === "m") {
    const kbps = Math.max(500, Math.round(num * 1000 * factor));
    return `${kbps}k`;
  }
  if (unit === "k") {
    const kbps = Math.max(500, Math.round(num * factor));
    return `${kbps}k`;
  }
  return String(Math.max(500000, Math.round(num * factor)));
}

function normalizeLabel(label) {
  const s = String(label || "").trim();
  if (!s) return "[0:a]";
  if (s.startsWith("[") && s.endsWith("]")) return s;
  return `[${s}]`;
}

function sanitizeHexColor(hex, fallback = "00ff00") {
  const cleaned = String(hex || fallback)
    .replace(/[^0-9a-fA-F]/g, "")
    .slice(0, 6);
  if (!cleaned) return fallback;
  return cleaned.padEnd(6, "0").toLowerCase();
}

function ensureAssAlphaOption(assFilter) {
  const cleaned = cleanFilterFragment(assFilter);
  if (!cleaned) return "";
  if (/(?:^|:)alpha\s*=/.test(cleaned)) return cleaned;
  // Append :alpha=1 to the ass=... filter segment (first segment if chained)
  const parts = cleaned.split(",");
  for (let i = 0; i < parts.length; i++) {
    if (/^\s*(?:ass|subtitles)\s*=/.test(parts[i])) {
      parts[i] = `${parts[i]}:alpha=1`;
      break;
    }
  }
  return parts.join(",");
}

export function resolveLoudnessSpec(preset = "off", customI = -14, customTP = -1, customLRA = 11) {
  const key = String(preset || "off").toLowerCase().trim();
  const base = LOUDNESS_PRESETS[key] || LOUDNESS_PRESETS.off;
  if (!base.enabled) {
    return { enabled: false, preset: "off", targetI: null, targetTP: null, targetLRA: 11 };
  }
  if (key === "custom") {
    return {
      enabled: true,
      preset: "custom",
      targetI: clampNum(customI, -36, -5, -14),
      targetTP: clampNum(customTP, -9, 0, -1),
      targetLRA: clampNum(customLRA, 1, 50, 11)
    };
  }
  return {
    enabled: true,
    preset: base.id,
    targetI: base.i,
    targetTP: base.tp,
    targetLRA: clampNum(customLRA, 1, 50, base.lra)
  };
}

/**
 * Measure container/encoder first audio PTS lead (seconds) via FFmpeg `ashowinfo`.
 * Compensates for AAC/MP3/MP4 initial priming delay (typically 20-50 ms).
 * Timeout: 8s, stderr cap: 30KB. Returns `pts` if `0.0005 < pts < 10`, else `0`.
 */
export function measureAudioLead(filePath, ffmpegBin = "ffmpeg") {
  if (!filePath || typeof filePath !== "string" || !fs.existsSync(filePath)) {
    return Promise.resolve(0);
  }
  return new Promise((resolve) => {
    let settled = false;
    let stderrBuf = "";
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    let proc;
    try {
      proc = spawn(
        ffmpegBin || "ffmpeg",
        [
          "-hide_banner",
          "-nostdin",
          "-i",
          filePath,
          "-map",
          "0:a:0",
          "-af",
          "ashowinfo",
          "-frames:a",
          "1",
          "-f",
          "null",
          "-"
        ],
        {
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true
        }
      );
    } catch {
      return finish(0);
    }

    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
      }
      finish(0);
    }, 8000);

    proc.stderr?.on("data", (chunk) => {
      stderrBuf = (stderrBuf + chunk.toString()).slice(-30000);
    });

    proc.on("error", () => finish(0));
    proc.on("close", () => {
      const m = /pts_time:\s*(-?[0-9.]+(?:[eE][+-]?\d+)?)/.exec(stderrBuf);
      const pts = m ? Number(m[1]) : 0;
      finish(Number.isFinite(pts) && pts > 0.0005 && pts < 10 ? pts : 0);
    });
  });
}

function testSingleFrameEncoder(ffmpegBin, encoderName) {
  const runProbe = (sizeSpec) => {
    try {
      return spawnSync(
        ffmpegBin,
        [
          "-hide_banner",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          `color=black:s=${sizeSpec}:d=0.05`,
          "-frames:v",
          "1",
          "-c:v",
          encoderName,
          "-pix_fmt",
          "yuv420p",
          "-f",
          "null",
          "-"
        ],
        {
          encoding: "utf8",
          timeout: 12000,
          windowsHide: true
        }
      );
    } catch {
      return { status: -1, stderr: "" };
    }
  };

  const first = runProbe("64x64");
  if (first && first.status === 0) return true;

  // Some hardware HEVC encoders enforce a minimum frame dimension (> 64x64, e.g. 144x144 on NVENC)
  const errText = String(first?.stderr || "").toLowerCase();
  if (/(?:width|height|size|dimension|minimum|too small|unsupported frame)/.test(errText)) {
    const retry = runProbe("256x256");
    return Boolean(retry && retry.status === 0);
  }
  return false;
}

function readListedEncoders(ffmpegBin, preloadedList = "") {
  if (typeof preloadedList === "string" && preloadedList.length > 0) {
    return preloadedList;
  }
  try {
    const listed = spawnSync(ffmpegBin || "ffmpeg", ["-hide_banner", "-encoders"], {
      encoding: "utf8",
      timeout: 12000,
      windowsHide: true
    });
    if (listed.status !== 0) return "";
    return String(listed.stdout || "");
  } catch {
    return "";
  }
}

/**
 * Probe real hardware H.264 encoders via actual 1-frame FFmpeg encode so listed-but-unusable
 * encoders (e.g. `h264_qsv` / `h264_amf` compiled into FFmpeg without matching GPU) do not
 * report false positives.
 */
export function probeH264Encoders(ffmpegBin = "ffmpeg", { hasNvidiaGpu = true, encoderList: preloaded = "" } = {}) {
  const bin = ffmpegBin || "ffmpeg";
  const encoderList = readListedEncoders(bin, preloaded);
  if (!encoderList) {
    return { hasNvenc: false, hasQsv: false, hasAmf: false };
  }
  const hasNvenc = hasNvidiaGpu && encoderList.includes("h264_nvenc")
    ? testSingleFrameEncoder(bin, "h264_nvenc")
    : false;
  const hasQsv = encoderList.includes("h264_qsv")
    ? testSingleFrameEncoder(bin, "h264_qsv")
    : false;
  const hasAmf = encoderList.includes("h264_amf")
    ? testSingleFrameEncoder(bin, "h264_amf")
    : false;
  return { hasNvenc, hasQsv, hasAmf };
}

/**
 * Probe real hardware HEVC encoders via actual 1-frame FFmpeg encode so listed-but-unusable
 * encoders never produce false positives.
 */
export function probeHevcEncoders(ffmpegBin = "ffmpeg", { hasNvidiaGpu = true, encoderList: preloaded = "" } = {}) {
  const bin = ffmpegBin || "ffmpeg";
  const encoderList = readListedEncoders(bin, preloaded);
  if (!encoderList) {
    return { hasHevcNvenc: false, hasHevcQsv: false, hasHevcAmf: false };
  }

  const hasHevcNvenc = hasNvidiaGpu && encoderList.includes("hevc_nvenc")
    ? testSingleFrameEncoder(bin, "hevc_nvenc")
    : false;
  const hasHevcQsv = encoderList.includes("hevc_qsv")
    ? testSingleFrameEncoder(bin, "hevc_qsv")
    : false;
  const hasHevcAmf = encoderList.includes("hevc_amf")
    ? testSingleFrameEncoder(bin, "hevc_amf")
    : false;

  return { hasHevcNvenc, hasHevcQsv, hasHevcAmf };
}

/**
 * Build the Pro Audio input args & filter_complex chain:
 * - High-precision 48 kHz fltp stereo resampling
 * - Positive PTS lead / offset compensation via `adelay` (`-ss` before `-i` for negative externalBeat offset)
 * - 8ms anti-click fade-in and fade-out
 * - Un-normalized `amix` + `alimiter=limit=0.97`
 * - Optional pre-measured Pass-2 `loudnorm` attachment if `loudnessSpec.measured` is supplied
 */
export function buildProAudioGraph({
  inputs = {},
  pitchFilter = "",
  beatGain = 1,
  vocalGain = 0,
  durationSec = 0,
  externalBeat = null,
  extraAudioTracks = [],
  activeAudioTrack = "beat",
  mainAudioMuted = false,
  beatLeadSec = 0,
  vocalLeadSec = 0,
  srcLeadSec = 0,
  loudnessSpec = null,
  startInputIdx
} = {}) {
  const hygiene =
    "aresample=48000:filter_size=128:phase_shift=10:cutoff=0.98,aformat=sample_fmts=fltp:channel_layouts=stereo";
  const cleanPitch = cleanFilterFragment(pitchFilter);
  const dur = Math.max(0, Number(durationSec) || 0);

  let nextInputIdx =
    typeof startInputIdx === "number"
      ? startInputIdx
      : typeof inputs?.startInputIdx === "number"
        ? inputs.startInputIdx
        : Array.isArray(inputs)
          ? 0
          : 1;

  const audioInputArgs = [];
  const filterParts = [];
  const trackLabels = [];

  const appendTrack = ({
    filePath = null,
    inputIdx = null,
    gain = 1,
    leadSec = 0,
    offsetSec = 0,
    applyPitch = true
  }) => {
    let streamRef;
    const rawOffset = Number(offsetSec) || 0;
    const seekInSec = rawOffset < 0 ? Math.abs(rawOffset) : 0;
    const startDelaySec = rawOffset > 0 ? rawOffset : 0;
    const rawLead = Math.max(0, Number(leadSec) || 0);
    const effectiveDelaySec = startDelaySec + Math.max(0, rawLead - seekInSec);

    if (typeof inputIdx === "number") {
      streamRef = `[${inputIdx}:a]`;
    } else if (filePath) {
      if (seekInSec > 0.0005) {
        audioInputArgs.push("-ss", seekInSec.toFixed(3));
      }
      audioInputArgs.push("-i", filePath);
      streamRef = `[${nextInputIdx}:a]`;
      nextInputIdx += 1;
    } else {
      return;
    }

    const stages = [hygiene];
    if (applyPitch && cleanPitch) {
      stages.push(cleanPitch);
    }
    stages.push(`volume=${formatGain(gain)}:precision=float`);
    stages.push("afade=t=in:d=0.008");

    const fadeOutDur = dur > 0 ? Math.max(0, dur - startDelaySec) : 0;
    if (fadeOutDur > 0.05) {
      stages.push(`afade=t=out:st=${Math.max(0, fadeOutDur - 0.008).toFixed(3)}:d=0.008`);
    }

    const delayMs = Math.round(effectiveDelaySec * 1000);
    if (delayMs > 0) {
      stages.push(`adelay=${delayMs}:all=1`);
    }

    const outTag = `[a${trackLabels.length}]`;
    filterParts.push(`${streamRef}${stages.join(",")}${outTag}`);
    trackLabels.push(outTag);
  };

  if (Array.isArray(inputs)) {
    for (const item of inputs) {
      if (!item || item.muted) continue;
      const role = String(item.role || "beat");
      const defaultGain = role === "vocal" ? vocalGain : beatGain;
      const defaultLead =
        role === "vocal" ? vocalLeadSec : role === "src" ? srcLeadSec : beatLeadSec;
      const g =
        item.gain != null
          ? Number(item.gain)
          : item.volumeDb != null
            ? dbToLinearGain(item.volumeDb, Number(defaultGain))
            : Number(defaultGain);
      if (!Number.isFinite(g) || g <= 1e-5) continue;
      appendTrack({
        filePath: item.path || item.filePath || null,
        inputIdx: typeof item.inputIdx === "number" ? item.inputIdx : item.inputIndex,
        gain: g,
        leadSec: item.leadSec != null ? item.leadSec : defaultLead,
        offsetSec: item.offsetSec != null ? item.offsetSec : 0,
        applyPitch: item.applyPitch !== false
      });
    }
  } else {
    const extPath =
      externalBeat && externalBeat.enabled !== false
        ? externalBeat.path || externalBeat.filePath || null
        : null;
    const hasExtBeat = Boolean(extPath && fs.existsSync(extPath));
    const hasInst = Boolean(inputs.instrumentalPath && fs.existsSync(inputs.instrumentalPath));
    const hasVocal = Boolean(inputs.vocalsPath && fs.existsSync(inputs.vocalsPath));
    const hasVideoAudio = Boolean(inputs.videoAudioPath && fs.existsSync(inputs.videoAudioPath));
    const beatMuted = Boolean(inputs.isBeatMuted || inputs.beatMuted);
    const vocalActive =
      hasVocal &&
      !inputs.isVocalMuted &&
      !inputs.vocalMuted &&
      Number(vocalGain) > 1e-3;
    const useSeparated = activeAudioTrack !== "original" && (hasExtBeat || hasInst);

    if (!mainAudioMuted) {
      if (useSeparated && hasExtBeat) {
        const extGain =
          externalBeat.gain != null
            ? Number(externalBeat.gain)
            : externalBeat.volumeDb != null
              ? dbToLinearGain(externalBeat.volumeDb, Number(beatGain))
              : Number(beatGain);
        const extOffset = Number(externalBeat.offsetSec ?? externalBeat.offset ?? 0) || 0;
        const extLead = Number(externalBeat.leadSec ?? beatLeadSec ?? 0) || 0;
        if (!beatMuted && !externalBeat.muted && Number.isFinite(extGain) && extGain > 1e-4) {
          appendTrack({
            filePath: extPath,
            gain: extGain,
            leadSec: extLead,
            offsetSec: extOffset
          });
        }
        if (vocalActive) {
          appendTrack({
            filePath: inputs.vocalsPath,
            gain: Number(vocalGain),
            leadSec: vocalLeadSec
          });
        }
      } else if (useSeparated && hasInst) {
        if (!beatMuted && Number.isFinite(Number(beatGain)) && Number(beatGain) > 1e-4) {
          appendTrack({
            filePath: inputs.instrumentalPath,
            gain: Number(beatGain),
            leadSec: beatLeadSec
          });
        }
        if (vocalActive) {
          appendTrack({
            filePath: inputs.vocalsPath,
            gain: Number(vocalGain),
            leadSec: vocalLeadSec
          });
        }
      } else if (hasVideoAudio && (inputs.useBg || inputs.forceSeparateVideoAudio)) {
        appendTrack({
          filePath: inputs.videoAudioPath,
          gain: 1,
          leadSec: srcLeadSec
        });
      } else if (inputs.useSourceAudio0 !== false && nextInputIdx > 0) {
        appendTrack({
          inputIdx: 0,
          gain: 1,
          leadSec: srcLeadSec
        });
      } else if (hasVideoAudio) {
        appendTrack({
          filePath: inputs.videoAudioPath,
          gain: 1,
          leadSec: srcLeadSec
        });
      }
    }
    if (Array.isArray(extraAudioTracks) && extraAudioTracks.length > 0) {
      for (const trk of extraAudioTracks) {
        if (!trk || trk.muted) continue;
        const fp = trk.path || trk.filePath || null;
        if (!fp || !fs.existsSync(fp)) continue;
        const trkGain =
          trk.gain != null
            ? Number(trk.gain)
            : trk.volumeDb != null
              ? dbToLinearGain(trk.volumeDb, 1)
              : 1;
        if (!Number.isFinite(trkGain) || trkGain <= 1e-5) continue;
        appendTrack({
          filePath: fp,
          gain: trkGain,
          leadSec: Number(trk.leadSec) || 0,
          offsetSec: Number(trk.offsetSec) || 0,
          applyPitch: trk.applyPitch !== false
        });
      }
    }
  }

  if (trackLabels.length === 0) {
    return {
      audioInputArgs,
      audioFilterGraph: "",
      audioOutLabel: null,
      nextInputIdx
    };
  }

  let audioOutLabel = "[am]";
  if (trackLabels.length > 1) {
    filterParts.push(
      `${trackLabels.join("")}amix=inputs=${trackLabels.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.97[am]`
    );
  } else {
    filterParts.push(`${trackLabels[0]}alimiter=limit=0.97[am]`);
  }

  let audioFilterGraph = filterParts.join(";");

  if (loudnessSpec && loudnessSpec.enabled && loudnessSpec.measured) {
    const targetI = loudnessSpec.targetI ?? loudnessSpec.i ?? -14;
    const targetTP = loudnessSpec.targetTP ?? loudnessSpec.tp ?? -1;
    const targetLRA = loudnessSpec.targetLRA ?? loudnessSpec.lra ?? 11;
    audioFilterGraph = appendLoudnormPass2(
      audioFilterGraph,
      audioOutLabel,
      loudnessSpec.measured,
      targetI,
      targetTP,
      targetLRA
    );
    audioOutLabel = "[aout]";
  }

  return {
    audioInputArgs,
    audioFilterGraph,
    audioOutLabel,
    nextInputIdx
  };
}

function countInputFlags(args) {
  let count = 0;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-i") count += 1;
  }
  return count;
}

function rebaseFilterGraphIndices(filterGraph, numInputs) {
  if (!filterGraph || numInputs <= 0) return filterGraph;
  const indices = [];
  const re = /\[(\d+):a(?::\d+)?\]/g;
  let m;
  while ((m = re.exec(filterGraph)) !== null) {
    indices.push(parseInt(m[1], 10));
  }
  if (!indices.length) return filterGraph;
  const minIdx = Math.min(...indices);
  const maxIdx = Math.max(...indices);
  if (maxIdx < numInputs || minIdx <= 0) return filterGraph;
  if (maxIdx - minIdx >= numInputs) return filterGraph;
  return filterGraph.replace(/\[(\d+)(:a(?::\d+)?)\]/g, (_full, idxStr, suffix) => {
    const shifted = Math.max(0, parseInt(idxStr, 10) - minIdx);
    return `[${shifted}${suffix}]`;
  });
}

function parseLoudnormJson(stderrText) {
  const s = String(stderrText || "");
  const end = s.lastIndexOf("}");
  if (end < 0) return null;
  const start = s.lastIndexOf("{", end);
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(s.slice(start, end + 1));
    const inputI = Number(obj.input_i);
    const inputTP = Number(obj.input_tp);
    const inputLra = Number(obj.input_lra);
    const inputThresh = Number(obj.input_thresh);
    const targetOffset = Number(obj.target_offset);
    if (
      !Number.isFinite(inputI) ||
      !Number.isFinite(inputTP) ||
      !Number.isFinite(inputLra) ||
      !Number.isFinite(inputThresh) ||
      !Number.isFinite(targetOffset)
    ) {
      return null;
    }
    // Treat completely silent tracks (<= -70 LUFS) as unmeasurable so Pass 2 won't boost noise floor
    if (inputI <= -70) return null;
    return obj;
  } catch {
    return null;
  }
}

/**
 * Run audio-only FFmpeg loudnorm Pass 1 (`print_format=json`) and parse measured EBU R128 stats.
 * Returns stats object or `null` on silent audio / error.
 */
export function measureLoudnormPass1({
  ffmpegBin = "ffmpeg",
  audioInputArgs = [],
  audioFilterGraph = "",
  audioOutLabel = "[am]",
  durationSec = 0,
  targetI = -14,
  targetTP = -1,
  targetLRA = 11,
  registerProcess = null,
  jobId = null,
  cwd = undefined
} = {}) {
  const numInputs = countInputFlags(audioInputArgs);
  if (numInputs <= 0) {
    return Promise.resolve(null);
  }

  const I = clampNum(targetI, -36, -5, -14);
  const TP = clampNum(targetTP, -9, 0, -1);
  const LRA = clampNum(targetLRA, 1, 50, 11);

  const rebasedGraph = rebaseFilterGraphIndices(audioFilterGraph, numInputs);
  const inLabel = normalizeLabel(audioOutLabel);
  const loudStage = `${inLabel}loudnorm=I=${I}:TP=${TP}:LRA=${LRA}:print_format=json,aresample=48000,aformat=channel_layouts=stereo[ao]`;
  const fullGraph = rebasedGraph ? `${rebasedGraph};${loudStage}` : loudStage;

  const args = [
    "-hide_banner",
    "-nostdin",
    "-nostats",
    "-loglevel",
    "info",
    ...audioInputArgs,
    "-filter_complex",
    fullGraph,
    "-map",
    "[ao]",
    "-vn"
  ];
  const dur = Number(durationSec);
  if (Number.isFinite(dur) && dur > 0) {
    args.push("-t", Math.max(0.5, dur).toFixed(3));
  }
  args.push("-f", "null", "-");

  return new Promise((resolve) => {
    let settled = false;
    let stderrTail = "";
    const done = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    let proc;
    try {
      const rawProc = spawn(ffmpegBin || "ffmpeg", args, {
        cwd,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true
      });
      proc = typeof registerProcess === "function" ? registerProcess(rawProc, jobId) || rawProc : rawProc;
    } catch {
      return done(null);
    }

    proc.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-65536);
    });

    proc.on("error", () => done(null));
    proc.on("close", (code) => {
      if (code !== 0) {
        return done(null);
      }
      done(parseLoudnormJson(stderrTail));
    });
  });
}

/**
 * Append linear 2-pass loudnorm stage to `audioFilterGraph`, ending with `[aout]`.
 * Falls back cleanly to 48kHz stereo passthrough (`alimiter`-only) if `stats` is null/invalid.
 */
export function appendLoudnormPass2(
  audioFilterGraph,
  audioOutLabel,
  stats,
  targetI = -14,
  targetTP = -1,
  targetLRA = 11
) {
  const I = clampNum(targetI, -36, -5, -14);
  const TP = clampNum(targetTP, -9, 0, -1);
  const LRA = clampNum(targetLRA, 1, 50, 11);
  const inLabel = normalizeLabel(audioOutLabel);
  const prefix = String(audioFilterGraph || "").trim().replace(/;+$/, "");

  const hasValidStats =
    stats &&
    Number.isFinite(Number(stats.input_i)) &&
    Number(stats.input_i) > -70 &&
    Number.isFinite(Number(stats.input_tp)) &&
    Number.isFinite(Number(stats.input_lra)) &&
    Number.isFinite(Number(stats.input_thresh)) &&
    Number.isFinite(Number(stats.target_offset));

  const tail = hasValidStats
    ? `${inLabel}loudnorm=I=${I}:TP=${TP}:LRA=${LRA}:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true,aresample=48000,aformat=channel_layouts=stereo[aout]`
    : `${inLabel}aresample=48000,aformat=channel_layouts=stereo[aout]`;

  return prefix ? `${prefix};${tail}` : tail;
}

function resolveGopFrames(fps = 30) {
  const f = Number(fps) || 30;
  return String(Math.max(24, Math.min(240, Math.round(f * 2))));
}

function resolveCpuEncodeThreads(hwProfile, fallbackThreadsStr) {
  const cores = Number(hwProfile?.cpuCores) || 0;
  if (cores >= 4) {
    return String(Math.max(4, Math.min(16, Math.ceil(cores * 0.85))));
  }
  return fallbackThreadsStr || "4";
}

function buildH264EncoderPlan(
  hwProfile,
  { targetBv, targetMaxRate, targetBufSize, threadsStr, isHighRes = false, cq = 24, fps = 30, presetKey = "recommended" }
) {
  const cqNum = Math.max(14, Math.min(32, Math.round(Number(cq) || 24)));
  const cqStr = String(cqNum);
  const gopStr = resolveGopFrames(fps);
  const effMaxRate = targetMaxRate || scaleBitrateSpec(targetBv, 1.5);
  const effBufSize = targetBufSize || scaleBitrateSpec(effMaxRate, 2.0);
  const isQualityMode = presetKey === "higher";
  const isFastMode = presetKey === "lower";
  const cpuThreads = resolveCpuEncodeThreads(hwProfile, threadsStr);
  const cpuArgs = isQualityMode
    ? [
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-profile:v",
        "high",
        "-crf",
        cqStr,
        "-maxrate",
        effMaxRate,
        "-bufsize",
        effBufSize,
        "-aq-mode",
        "3",
        "-aq-strength",
        "0.9",
        "-rc-lookahead",
        "24",
        "-bf",
        "3",
        "-g",
        gopStr,
        "-pix_fmt",
        "yuv420p",
        "-threads",
        cpuThreads
      ]
    : [
        "-c:v",
        "libx264",
        "-preset",
        isFastMode ? "superfast" : "veryfast",
        "-profile:v",
        "high",
        "-crf",
        cqStr,
        "-maxrate",
        effMaxRate,
        "-bufsize",
        effBufSize,
        "-bf",
        "2",
        "-g",
        gopStr,
        "-pix_fmt",
        "yuv420p",
        "-threads",
        cpuThreads
      ];

  if (hwProfile?.hasNvenc) {
    const nvPreset = isQualityMode ? (isHighRes ? "p4" : "p5") : isFastMode ? "p2" : (isHighRes ? "p3" : "p4");
    const preferredArgs = isQualityMode
      ? [
          "-c:v",
          "h264_nvenc",
          "-preset",
          nvPreset,
          "-tune",
          "hq",
          "-profile:v",
          "high",
          "-rc",
          "vbr",
          "-cq",
          cqStr,
          "-b:v",
          "0",
          "-maxrate",
          effMaxRate,
          "-bufsize",
          effBufSize,
          "-multipass",
          "qres",
          "-spatial-aq",
          "1",
          "-temporal-aq",
          "1",
          "-aq-strength",
          "8",
          "-rc-lookahead",
          "24",
          "-bf",
          "3",
          "-b_ref_mode",
          "middle",
          "-g",
          gopStr,
          "-pix_fmt",
          "yuv420p"
        ]
      : [
          "-c:v",
          "h264_nvenc",
          "-preset",
          nvPreset,
          "-profile:v",
          "high",
          "-rc",
          "vbr",
          "-cq",
          cqStr,
          "-b:v",
          "0",
          "-maxrate",
          effMaxRate,
          "-bufsize",
          effBufSize,
          ...(isFastMode ? [] : ["-spatial-aq", "1"]),
          "-bf",
          "2",
          "-g",
          gopStr,
          "-pix_fmt",
          "yuv420p"
        ];
    return {
      preferredArgs,
      safeHwArgs: [
        "-c:v",
        "h264_nvenc",
        "-preset",
        isHighRes ? "p3" : "p4",
        "-profile:v",
        "high",
        "-rc",
        "vbr",
        "-cq",
        cqStr,
        "-b:v",
        "0",
        "-maxrate",
        effMaxRate,
        "-bufsize",
        effBufSize,
        "-g",
        gopStr,
        "-pix_fmt",
        "yuv420p"
      ],
      fallbackArgs: cpuArgs,
      encoderUsed: "h264_nvenc",
      fallbackEncoder: "libx264"
    };
  }
  if (hwProfile?.hasQsv) {
    return {
      preferredArgs: [
        "-c:v",
        "h264_qsv",
        "-preset",
        "medium",
        "-global_quality",
        cqStr,
        "-look_ahead",
        "1",
        "-bf",
        "3",
        "-g",
        gopStr,
        "-maxrate",
        effMaxRate,
        "-bufsize",
        effBufSize,
        "-pix_fmt",
        "yuv420p"
      ],
      safeHwArgs: [
        "-c:v",
        "h264_qsv",
        "-preset",
        "veryfast",
        "-global_quality",
        cqStr,
        "-b:v",
        targetBv,
        "-g",
        gopStr,
        "-pix_fmt",
        "yuv420p"
      ],
      fallbackArgs: cpuArgs,
      encoderUsed: "h264_qsv",
      fallbackEncoder: "libx264"
    };
  }
  if (hwProfile?.hasAmf) {
    return {
      preferredArgs: [
        "-c:v",
        "h264_amf",
        "-quality",
        "quality",
        "-rc",
        "cqp",
        "-qp_i",
        cqStr,
        "-qp_p",
        cqStr,
        "-qp_b",
        String(Math.min(34, cqNum + 2)),
        "-g",
        gopStr,
        "-pix_fmt",
        "yuv420p"
      ],
      safeHwArgs: [
        "-c:v",
        "h264_amf",
        "-quality",
        "balanced",
        "-b:v",
        targetBv,
        "-g",
        gopStr,
        "-pix_fmt",
        "yuv420p"
      ],
      fallbackArgs: cpuArgs,
      encoderUsed: "h264_amf",
      fallbackEncoder: "libx264"
    };
  }
  return {
    preferredArgs: cpuArgs,
    safeHwArgs: null,
    fallbackArgs: null,
    encoderUsed: "libx264",
    fallbackEncoder: null
  };
}

function buildHevcEncoderPlan(
  hwProfile,
  { targetBv, targetMaxRate, targetBufSize, threadsStr, isHighRes = false, cq = 25, fps = 30, presetKey = "recommended" }
) {
  const hevcBv = scaleBitrateSpec(targetBv, 0.72);
  const hevcMaxRate = scaleBitrateSpec(targetMaxRate || scaleBitrateSpec(targetBv, 1.5), 0.72);
  const hevcBufSize = targetBufSize
    ? scaleBitrateSpec(targetBufSize, 0.72)
    : scaleBitrateSpec(hevcMaxRate, 2.0);
  const cqNum = Math.max(16, Math.min(34, Math.round(Number(cq) || 25)));
  const cqStr = String(cqNum);
  const gopStr = resolveGopFrames(fps);
  const isQualityMode = presetKey === "higher";
  const isFastMode = presetKey === "lower";
  const cpuThreads = resolveCpuEncodeThreads(hwProfile, threadsStr);
  const cpuArgs = [
    "-c:v",
    "libx265",
    "-preset",
    isQualityMode ? "fast" : isFastMode ? "superfast" : "veryfast",
    "-crf",
    String(Math.min(32, cqNum)),
    "-x265-params",
    isQualityMode
      ? `log-level=error:aq-mode=3:rc-lookahead=24:bframes=3:keyint=${gopStr}`
      : `log-level=error:bframes=2:keyint=${gopStr}`,
    "-tag:v",
    "hvc1",
    "-pix_fmt",
    "yuv420p",
    "-threads",
    cpuThreads
  ];

  if (hwProfile?.hasHevcNvenc) {
    const nvPreset = isQualityMode ? (isHighRes ? "p4" : "p5") : isFastMode ? "p2" : (isHighRes ? "p3" : "p4");
    const preferredArgs = isQualityMode
      ? [
          "-c:v",
          "hevc_nvenc",
          "-preset",
          nvPreset,
          "-tune",
          "hq",
          "-rc",
          "vbr",
          "-cq",
          cqStr,
          "-b:v",
          "0",
          "-maxrate",
          hevcMaxRate,
          "-bufsize",
          hevcBufSize,
          "-multipass",
          "qres",
          "-spatial-aq",
          "1",
          "-temporal-aq",
          "1",
          "-aq-strength",
          "8",
          "-rc-lookahead",
          "24",
          "-bf",
          "3",
          "-b_ref_mode",
          "middle",
          "-g",
          gopStr,
          "-tag:v",
          "hvc1",
          "-pix_fmt",
          "yuv420p"
        ]
      : [
          "-c:v",
          "hevc_nvenc",
          "-preset",
          nvPreset,
          "-rc",
          "vbr",
          "-cq",
          cqStr,
          "-b:v",
          "0",
          "-maxrate",
          hevcMaxRate,
          "-bufsize",
          hevcBufSize,
          ...(isFastMode ? [] : ["-spatial-aq", "1"]),
          "-bf",
          "2",
          "-g",
          gopStr,
          "-tag:v",
          "hvc1",
          "-pix_fmt",
          "yuv420p"
        ];
    return {
      preferredArgs,
      safeHwArgs: [
        "-c:v",
        "hevc_nvenc",
        "-preset",
        isHighRes ? "p3" : "p4",
        "-rc",
        "vbr",
        "-cq",
        cqStr,
        "-b:v",
        "0",
        "-maxrate",
        hevcMaxRate,
        "-bufsize",
        hevcBufSize,
        "-g",
        gopStr,
        "-tag:v",
        "hvc1",
        "-pix_fmt",
        "yuv420p"
      ],
      fallbackArgs: cpuArgs,
      encoderUsed: "hevc_nvenc",
      fallbackEncoder: "libx265"
    };
  }
  if (hwProfile?.hasHevcQsv) {
    return {
      preferredArgs: [
        "-c:v",
        "hevc_qsv",
        "-preset",
        "medium",
        "-global_quality",
        cqStr,
        "-g",
        gopStr,
        "-maxrate",
        hevcMaxRate,
        "-bufsize",
        hevcBufSize,
        "-tag:v",
        "hvc1",
        "-pix_fmt",
        "yuv420p"
      ],
      safeHwArgs: [
        "-c:v",
        "hevc_qsv",
        "-b:v",
        hevcBv,
        "-g",
        gopStr,
        "-tag:v",
        "hvc1",
        "-pix_fmt",
        "yuv420p"
      ],
      fallbackArgs: cpuArgs,
      encoderUsed: "hevc_qsv",
      fallbackEncoder: "libx265"
    };
  }
  if (hwProfile?.hasHevcAmf) {
    return {
      preferredArgs: [
        "-c:v",
        "hevc_amf",
        "-quality",
        "quality",
        "-rc",
        "cqp",
        "-qp_i",
        cqStr,
        "-qp_p",
        cqStr,
        "-g",
        gopStr,
        "-tag:v",
        "hvc1",
        "-pix_fmt",
        "yuv420p"
      ],
      safeHwArgs: [
        "-c:v",
        "hevc_amf",
        "-quality",
        "balanced",
        "-b:v",
        hevcBv,
        "-g",
        gopStr,
        "-tag:v",
        "hvc1",
        "-pix_fmt",
        "yuv420p"
      ],
      fallbackArgs: cpuArgs,
      encoderUsed: "hevc_amf",
      fallbackEncoder: "libx265"
    };
  }
  return {
    preferredArgs: cpuArgs,
    safeHwArgs: null,
    fallbackArgs: null,
    encoderUsed: "libx265",
    fallbackEncoder: null
  };
}

/**
 * Build container, input, filtergraph, and codec specifications for all Pro Export video modes:
 * - `mp4_h264`: Standard H.264 `.mp4`
 * - `mp4_hevc`: Hardware/CPU HEVC `.mp4` (`-tag:v hvc1 -pix_fmt yuv420p`)
 * - `chroma_mp4`: Solid chroma-key background + ASS overlay, H.264 `.mp4` (`yuv420p`)
 * - `alpha_qtrle`: Transparent QuickTime Animation `.mov` (`qtrle`, `argb`)
 * - `alpha_prores4444`: Transparent Apple ProRes 4444 `.mov` (`prores_ks`, `yuva444p10le`, BT.709 TV range)
 * - `alpha_vp9`: Transparent WebM VP9 `.webm` (`libvpx-vp9`, `yuva420p`)
 */
export function buildProVideoSpec({
  formatMode = "mp4_h264",
  hwProfile = {},
  targetW = 1920,
  targetH = 1080,
  targetBv = "8M",
  targetMaxRate = "12M",
  targetBufSize = "16M",
  bitratePreset = "recommended",
  threads = 4,
  fps = 30,
  forceFps = false,
  durationSec = 180,
  chromaKeyHex = "#00ff00",
  assFilter = "",
  scaleFilter = "",
  visualSource = "",
  useBg = false,
  bgOffset = 0,
  visualOffsetSec = 0
} = {}) {
  const mode = String(formatMode || "mp4_h264").trim().toLowerCase();
  const w = makeEven(targetW, 1920);
  const h = makeEven(targetH, 1080);
  const fpsNum = Math.max(1, Math.min(120, Math.round(Number(fps) || 30)));
  const durStr = Math.max(0.5, Number(durationSec) || 180).toFixed(3);
  const threadsStr = String(Math.max(1, Number(threads || hwProfile?.cpuThreadsPerWorker || 4)));

  const cleanScale = cleanFilterFragment(scaleFilter);
  const cleanAss = cleanFilterFragment(assFilter);
  const alphaAss = ensureAssAlphaOption(cleanAss);

  // Perceptual rate-control preset mapping (VBR-CQ + 2s VBV ceiling)
  const highFpsScale = fpsNum >= 50 ? 1.15 : 1.0;
  const presetKey = String(bitratePreset || "recommended").trim().toLowerCase();
  const presetScale = presetKey === "higher" ? 1.4 : presetKey === "lower" ? 0.52 : 0.8;
  const h264Cq = presetKey === "higher" ? 21 : presetKey === "lower" ? 28 : 25;
  const hevcCq = presetKey === "higher" ? 22 : presetKey === "lower" ? 30 : 26;
  const audioBitrate = presetKey === "higher" ? "320k" : presetKey === "lower" ? "192k" : "256k";
  const combinedScale = highFpsScale * presetScale;
  const effBv = combinedScale !== 1 ? scaleBitrateSpec(targetBv, combinedScale) : targetBv;
  const effMaxRate = combinedScale !== 1 ? scaleBitrateSpec(targetMaxRate, combinedScale) : targetMaxRate;
  const effBufSize = scaleBitrateSpec(effMaxRate, 2.0);
  const isHighRes = w * h >= 2560 * 1440 * 0.85;

  // 1. Chroma Key MP4 (solid key color base + ASS subtitles, H.264 yuv420p)
  if (mode === "chroma_mp4") {
    const hex = sanitizeHexColor(chromaKeyHex, "00ff00");
    const chain = [`color=c=0x${hex}:s=${w}x${h}:r=${fpsNum}:d=${durStr}`, "setsar=1", "format=rgb24"];
    if (cleanAss) chain.push(cleanAss);
    chain.push("format=yuv420p", "setsar=1");
    const enc = buildH264EncoderPlan(hwProfile, {
      targetBv: effBv,
      targetMaxRate: effMaxRate,
      targetBufSize: effBufSize,
      threadsStr,
      isHighRes,
      cq: h264Cq,
      fps: fpsNum,
      presetKey
    });
    return {
      formatMode: "chroma_mp4",
      ext: ".mp4",
      isAlpha: false,
      isChromaKey: true,
      includeAudio: true,
      videoInputArgs: ["-y"],
      videoFilterBase: `${chain.join(",")}[vbase]`,
      videoFinalizeFilter: (label = "[vbase]") => `${label}null[vout]`,
      finalizeSuffix: "null[vout]",
      nextInputIdx: 0,
      ...enc,
      audioCodecArgs: ["-c:a", "aac", "-b:a", audioBitrate, "-ar", "48000", "-ac", "2"],
      containerArgs: ["-movflags", "+faststart"],
      durationArgs: ["-t", durStr]
    };
  }

  // 2. Transparent Alpha: QuickTime Animation (qtrle, argb)
  if (mode === "alpha_qtrle") {
    const chain = [`color=c=black@0.0:s=${w}x${h}:r=${fpsNum}:d=${durStr}`, "format=rgba"];
    if (alphaAss) chain.push(alphaAss);
    return {
      formatMode: "alpha_qtrle",
      ext: ".mov",
      isAlpha: true,
      isChromaKey: false,
      includeAudio: false,
      videoInputArgs: ["-y"],
      videoFilterBase: `${chain.join(",")}[vbase]`,
      videoFinalizeFilter: (label = "[vbase]") => `${label}format=argb[vout]`,
      finalizeSuffix: "format=argb[vout]",
      nextInputIdx: 0,
      preferredArgs: ["-c:v", "qtrle", "-pix_fmt", "argb"],
      fallbackArgs: null,
      encoderUsed: "qtrle",
      fallbackEncoder: null,
      audioCodecArgs: ["-c:a", "pcm_s24le", "-ar", "48000", "-ac", "2"],
      containerArgs: ["-movflags", "+faststart"],
      durationArgs: ["-t", durStr]
    };
  }

  // 3. Transparent Alpha: Apple ProRes 4444 (yuva444p10le, BT.709 TV range)
  if (mode === "alpha_prores4444") {
    const chain = [`color=c=black@0.0:s=${w}x${h}:r=${fpsNum}:d=${durStr}`, "format=rgba"];
    if (alphaAss) chain.push(alphaAss);
    const finalize =
      "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuva444p10le[vout]";
    return {
      formatMode: "alpha_prores4444",
      ext: ".mov",
      isAlpha: true,
      isChromaKey: false,
      includeAudio: false,
      videoInputArgs: ["-y"],
      videoFilterBase: `${chain.join(",")}[vbase]`,
      videoFinalizeFilter: (label = "[vbase]") => `${label}${finalize}`,
      finalizeSuffix: finalize,
      nextInputIdx: 0,
      preferredArgs: [
        "-c:v",
        "prores_ks",
        "-profile:v",
        "4",
        "-pix_fmt",
        "yuva444p10le",
        "-alpha_bits",
        "16",
        "-vendor",
        "apl0",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-color_range",
        "tv"
      ],
      fallbackArgs: null,
      encoderUsed: "prores_ks",
      fallbackEncoder: null,
      audioCodecArgs: ["-c:a", "pcm_s24le", "-ar", "48000", "-ac", "2"],
      containerArgs: ["-movflags", "+faststart"],
      durationArgs: ["-t", durStr]
    };
  }

  // 4. Transparent Alpha: WebM VP9 (yuva420p)
  if (mode === "alpha_vp9") {
    const chain = [`color=c=black@0.0:s=${w}x${h}:r=${fpsNum}:d=${durStr}`, "format=rgba"];
    if (alphaAss) chain.push(alphaAss);
    return {
      formatMode: "alpha_vp9",
      ext: ".webm",
      isAlpha: true,
      isChromaKey: false,
      includeAudio: false,
      videoInputArgs: ["-y"],
      videoFilterBase: `${chain.join(",")}[vbase]`,
      videoFinalizeFilter: (label = "[vbase]") => `${label}format=yuva420p[vout]`,
      finalizeSuffix: "format=yuva420p[vout]",
      nextInputIdx: 0,
      preferredArgs: [
        "-c:v",
        "libvpx-vp9",
        "-b:v",
        "0",
        "-crf",
        "24",
        "-row-mt",
        "1",
        "-cpu-used",
        "4",
        "-auto-alt-ref",
        "0",
        "-pix_fmt",
        "yuva420p"
      ],
      fallbackArgs: null,
      encoderUsed: "libvpx-vp9",
      fallbackEncoder: null,
      audioCodecArgs: ["-c:a", "libopus", "-b:a", "256k", "-ar", "48000", "-ac", "2"],
      containerArgs: [],
      durationArgs: ["-t", durStr]
    };
  }

  // 5 & 6. Standard Video Inputs (`mp4_hevc` and default `mp4_h264`)
  const hasVisualFile = Boolean(visualSource && fs.existsSync(visualSource));
  const vOffNum = Number(visualOffsetSec) || 0;
  const videoInputArgs = ["-y"];
  if (hasVisualFile) {
    if (useBg) {
      videoInputArgs.push("-stream_loop", "-1");
      if (Number(bgOffset) > 0) {
        videoInputArgs.push("-ss", String(bgOffset));
      }
    } else if (vOffNum < -0.01) {
      videoInputArgs.push("-ss", Math.abs(vOffNum).toFixed(3));
    }
    videoInputArgs.push("-i", visualSource);
  }

  const vfStages = [];
  if (hasVisualFile) {
    if (!useBg && vOffNum > 0.01) {
      vfStages.push(`tpad=start_duration=${vOffNum.toFixed(3)}:start_mode=color:color=black`);
    }
    if (cleanScale) vfStages.push(cleanScale);
    else vfStages.push("setsar=1");
    if (forceFps && fpsNum > 0) vfStages.push(`fps=${fpsNum}`);
    if (cleanAss) vfStages.push(cleanAss);
  } else {
    vfStages.push(`color=c=black:s=${w}x${h}:r=${fpsNum}:d=${durStr}`, "setsar=1", "format=yuv420p");
    if (cleanAss) vfStages.push(cleanAss);
  }
  const vfChain = vfStages.length ? vfStages.join(",") : "null";

  const isHevc = mode === "mp4_hevc" || mode === "mov_hevc";
  const isMov = mode === "mov_h264" || mode === "mov_hevc";
  const enc = isHevc
    ? buildHevcEncoderPlan(hwProfile, {
        targetBv: effBv,
        targetMaxRate: effMaxRate,
        targetBufSize: effBufSize,
        threadsStr,
        isHighRes,
        cq: hevcCq,
        fps: fpsNum,
        presetKey
      })
    : buildH264EncoderPlan(hwProfile, {
        targetBv: effBv,
        targetMaxRate: effMaxRate,
        targetBufSize: effBufSize,
        threadsStr,
        isHighRes,
        cq: h264Cq,
        fps: fpsNum,
        presetKey
      });

  return {
    formatMode: isHevc ? (isMov ? "mov_hevc" : "mp4_hevc") : (isMov ? "mov_h264" : "mp4_h264"),
    ext: isMov ? ".mov" : ".mp4",
    isAlpha: false,
    isChromaKey: false,
    includeAudio: true,
    videoInputArgs,
    videoFilterBase: hasVisualFile ? `[0:v]${vfChain}[vbase]` : `${vfChain}[vbase]`,
    videoFinalizeFilter: (label = "[vbase]") => `${label}null[vout]`,
    finalizeSuffix: "null[vout]",
    nextInputIdx: hasVisualFile ? 1 : 0,
    ...enc,
    audioCodecArgs: ["-c:a", "aac", "-b:a", audioBitrate, "-ar", "48000", "-ac", "2"],
    containerArgs: ["-movflags", "+faststart"],
    durationArgs: useBg || !hasVisualFile ? ["-t", durStr] : ["-shortest"]
  };
}
