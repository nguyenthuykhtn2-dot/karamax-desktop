/**
 * Karamax Studio — Native CapCut Desktop PC (v9.5–9.9+) Exporter
 *
 * Builds self-contained CapCut PC projects directly in `%LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft\`:
 * - `smart_alpha_qtrle`: Sparse-segment 100% Lossless QuickTime Animation ARGB (`qtrle`) at 1080p / 2K / 4K
 * - `smart_alpha_prores`: Sparse-segment Apple ProRes 4444 (`yuva444p10le`, BT.709 TV) at 1080p / 2K / 4K
 * - `native_text`: Instant (<0.5s) native editable CapCut text tracks (2 alternating karaoke rows + word timings)
 *
 * Features:
 * - Sparse active-segment detection: skips empty intro / instrumental drops / outro gaps (>= 2.0s)
 * - Frame-exact timestamp alignment (0.000ms drift) on Track V2 over original/background video V1 & Beat A1
 * - Always resets CapCut preview `zoom_info_params` to `1.0` (fit-to-screen)
 * - Safe atomic registration into `root_meta_info.json` with automatic `.bak` backup (never overwrites existing drafts)
 */

import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync } from "child_process";
import { Worker } from "worker_threads";
import { fileURLToPath } from "url";
import { buildProAudioGraph, measureAudioLead } from "../proExporter.mjs";
import { computeSafeVerticalBand, getSkiaRuntime } from "../skiaVideoRenderer.mjs";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.resolve(MODULE_DIR, "..");
const APP_ROOT_FALLBACK = path.resolve(SERVER_DIR, "..", "..");
const WORKER_SCRIPT = path.join(SERVER_DIR, "skiaRenderWorker.mjs");

const uuidUpper = () => crypto.randomUUID().toUpperCase();
const uuidLower = () => crypto.randomUUID().toLowerCase();
const toSlash = (p) => String(p || "").replace(/\\/g, "/");
const secToUs = (s) => Math.max(0, Math.round(Number(s || 0) * 1_000_000));
const deepClone = (obj) => JSON.parse(JSON.stringify(obj));

function writeJsonAtomic(filePath, data) {
  const json = JSON.stringify(data);
  const tmp = `${filePath}.tmp_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
  try {
    fs.writeFileSync(tmp, json, "utf8");
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {}
      fs.writeFileSync(filePath, json, "utf8");
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

function fmtMmSs(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}m${String(r).padStart(2, "0")}s`;
}

function sanitizeDraftFolderName(rawName, fallback = "KaraStudio_CapCut") {
  const cleaned = String(rawName || "")
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80);
  return cleaned || fallback;
}

function resolveUniqueDraftName(draftRoot, desiredName) {
  const base = sanitizeDraftFolderName(desiredName);
  if (!fs.existsSync(path.join(draftRoot, base))) return base;
  for (let i = 2; i <= 999; i++) {
    const cand = `${base} (${i})`;
    if (!fs.existsSync(path.join(draftRoot, cand))) return cand;
  }
  return `${base}_${Date.now()}`;
}

function readCapCutRegistryValue(valueName) {
  if (process.platform !== "win32") return "";
  for (const key of ["HKCU\\Software\\Bytedance\\CapCut", "HKCU\\Software\\CapCut"]) {
    try {
      const res = spawnSync("reg", ["query", key, "/v", valueName], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 2000
      });
      if (res.status !== 0) continue;
      const re = new RegExp(`^\\s*${valueName}\\s+REG_\\w+\\s+(.+)$`, "mi");
      const m = String(res.stdout || "").match(re);
      if (m && m[1]) {
        const cleaned = m[1].trim().replace(/^"(.*)"$/, "$1");
        if (cleaned) return cleaned;
      }
    } catch {
      // ignore registry access errors
    }
  }
  return "";
}

function readCapCutGlobalSettingPath(localAppData) {
  const candidates = [
    path.join(localAppData, "CapCut", "User Data", "Config", "globalSetting"),
    path.join(localAppData, "CapCut", "User Data", "Config", "globalSettings")
  ];
  for (const cfgPath of candidates) {
    if (!fs.existsSync(cfgPath)) continue;
    try {
      const raw = fs.readFileSync(cfgPath, "utf8");
      const m = raw.match(/^\s*currentCustomDraftPath\s*=\s*(.+)$/m);
      if (m && m[1]) {
        const unescaped = m[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\\\/g, "\\");
        if (unescaped && path.isAbsolute(unescaped)) return path.normalize(unescaped);
      }
    } catch {
      // ignore malformed settings file
    }
  }
  return "";
}

export function getCapCutDraftRoot() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const fromConfig = readCapCutGlobalSettingPath(localAppData);
  if (fromConfig) {
    const parent = path.dirname(fromConfig);
    if (fs.existsSync(fromConfig) || fs.existsSync(parent)) return fromConfig;
  }
  const fromReg = readCapCutRegistryValue("currentCustomDraftPath");
  if (fromReg && path.isAbsolute(fromReg)) {
    const norm = path.normalize(fromReg);
    if (fs.existsSync(norm) || fs.existsSync(path.dirname(norm))) return norm;
  }
  return path.join(localAppData, "CapCut", "User Data", "Projects", "com.lveditor.draft");
}

function getCapCutAppsDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const regDir = readCapCutRegistryValue("installDir");
  if (regDir && fs.existsSync(regDir)) return path.normalize(regDir);
  return path.join(localAppData, "CapCut", "Apps");
}

function listCapCutVersionDirs(appsDir) {
  if (!appsDir || !fs.existsSync(appsDir)) return [];
  try {
    return fs
      .readdirSync(appsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d+(\.\d+)+$/.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => {
        const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
        const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
          if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
        }
        return 0;
      });
  } catch {
    return [];
  }
}

function findCapCutExe() {
  const appsDir = getCapCutAppsDir();
  const direct = path.join(appsDir, "CapCut.exe");
  if (fs.existsSync(direct)) return direct;
  for (const ver of listCapCutVersionDirs(appsDir)) {
    const cand = path.join(appsDir, ver, "CapCut.exe");
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

function isCapCutProcessRunning() {
  try {
    const res = spawnSync("tasklist", ["/FI", "IMAGENAME eq CapCut.exe", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000
    });
    return Boolean(res.status === 0 && /CapCut\.exe/i.test(res.stdout || ""));
  } catch {
    return false;
  }
}

export function getCapCutStatus() {
  const draftRoot = getCapCutDraftRoot();
  const draftRootExists = fs.existsSync(draftRoot);
  const exePath = findCapCutExe();
  const isRunning = isCapCutProcessRunning();
  return {
    ok: true,
    installed: Boolean(exePath || draftRootExists),
    draftRoot,
    draftRootExists,
    exePath,
    isRunning
  };
}

export function openCapCutDesktop() {
  const exePath = findCapCutExe();
  if (!exePath) {
    throw new Error("Không tìm thấy CapCut.exe trên máy. Hãy cài đặt CapCut Desktop PC trước.");
  }
  const child = spawn(exePath, [], {
    detached: true,
    stdio: "ignore",
    windowsHide: false
  });
  child.unref();
  return { success: true, exePath };
}

function probeMediaQuick(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { width: 0, height: 0, duration: 0, fps: 30, hasVideo: false, hasAudio: false };
  }
  try {
    const res = spawnSync(
      "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration:stream=codec_type,width,height,r_frame_rate",
        "-of", "json",
        filePath
      ],
      { encoding: "utf8", windowsHide: true, timeout: 10000 }
    );
    if (res.status !== 0 || !res.stdout) return { width: 0, height: 0, duration: 0, fps: 30, hasVideo: false, hasAudio: false };
    const info = JSON.parse(res.stdout);
    const streams = Array.isArray(info.streams) ? info.streams : [];
    const vs = streams.find((s) => s.codec_type === "video" && Number(s.width) > 0 && Number(s.height) > 0);
    const as = streams.find((s) => s.codec_type === "audio");
    let fps = 30;
    if (vs?.r_frame_rate && vs.r_frame_rate.includes("/")) {
      const [n, d] = vs.r_frame_rate.split("/").map(Number);
      if (n > 0 && d > 0) fps = Math.max(1, Math.min(120, n / d));
    }
    return {
      width: Number(vs?.width) || 0,
      height: Number(vs?.height) || 0,
      duration: Number(info.format?.duration) || 0,
      fps,
      hasVideo: Boolean(vs),
      hasAudio: Boolean(as)
    };
  } catch {
    return { width: 0, height: 0, duration: 0, fps: 30, hasVideo: false, hasAudio: false };
  }
}

// Built-in minimal CapCut 9.9.0 JSON blueprints (works even with 0 existing CapCut drafts!)
function detectLocalCapCutVersion(draftRoot) {
  let appVersion = "9.9.0";
  let version = 360000;
  let newVersion = "145.0.0";
  const installedVers = listCapCutVersionDirs(getCapCutAppsDir());
  if (installedVers.length > 0) {
    appVersion = installedVers[0].split(".").slice(0, 3).join(".");
  }
  if (!fs.existsSync(draftRoot)) return { appVersion, version, newVersion };
  try {
    const dirs = fs
      .readdirSync(draftRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(draftRoot, d.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 6);
    for (const d of dirs) {
      const fp = path.join(draftRoot, d.name, "draft_content.json");
      if (!fs.existsSync(fp)) continue;
      const st = fs.statSync(fp);
      if (st.size > 5 * 1024 * 1024) continue;
      try {
        const j = JSON.parse(fs.readFileSync(fp, "utf8"));
        if (j?.platform?.app_version) appVersion = j.platform.app_version;
        if (j?.version) version = j.version;
        if (j?.new_version) newVersion = j.new_version;
        break;
      } catch {
        // skip
      }
    }
  } catch {
    // ignore
  }
  return { appVersion, version, newVersion };
}

function createDraftContentBlueprint({ draftName, width, height, fps, durationUs, ratioStr, versionInfo }) {
  const nowSec = Math.floor(Date.now() / 1000);
  const plat = {
    app_id: 359289,
    app_source: "cc",
    app_version: versionInfo.appVersion || "9.9.0",
    device_id: "",
    hard_disk_id: "",
    mac_address: "",
    os: "windows",
    os_version: "10.0.22631"
  };
  return {
    id: uuidUpper(),
    version: versionInfo.version || 360000,
    new_version: versionInfo.newVersion || "145.0.0",
    name: draftName,
    duration: durationUs,
    create_time: nowSec,
    update_time: nowSec,
    fps,
    is_drop_frame_timecode: false,
    color_space: 0,
    config: {
      video_mute: false,
      record_audio_last_index: 1,
      extract_audio_last_index: 1,
      original_sound_last_index: 1,
      subtitle_recognition_id: "",
      subtitle_taskinfo: [],
      lyrics_recognition_id: "",
      lyrics_taskinfo: [],
      subtitle_sync: true,
      lyrics_sync: true,
      voice_change_sync: false,
      sticker_max_index: 1,
      adjust_max_index: 1,
      material_save_mode: 0,
      export_range: null,
      maintrack_adsorb: true,
      combination_max_index: 1,
      attachment_info: [],
      zoom_info_params: { zoom_ratio: 1, offset_x: 0, offset_y: 0 },
      system_font_list: [],
      multi_language_mode: "none",
      multi_language_main: "none",
      multi_language_current: "none",
      multi_language_list: [],
      subtitle_keywords_config: null,
      use_float_render: false,
      hdr_vivid: false
    },
    canvas_config: {
      ratio: ratioStr || "16:9",
      width,
      height,
      background: null
    },
    tracks: [],
    group_container: null,
    materials: {
      ai_translates: [],
      audio_balances: [],
      audio_effects: [],
      audio_fades: [],
      audio_track_indexes: [],
      audios: [],
      beats: [],
      canvases: [],
      chromas: [],
      color_curves: [],
      common_mask: [],
      digital_human_model_dressing: [],
      digital_humans: [],
      drafts: [],
      effects: [],
      flowers: [],
      green_screens: [],
      handwrites: [],
      hsl: [],
      hsl_curves: [],
      images: [],
      log_color_wheels: [],
      loudnesses: [],
      manual_beautys: [],
      manual_deformations: [],
      material_animations: [],
      material_colors: [],
      multi_language_refs: [],
      placeholder_infos: [],
      placeholders: [],
      plugin_effects: [],
      primary_color_wheels: [],
      realtime_denoises: [],
      shapes: [],
      smart_crops: [],
      smart_relights: [],
      sound_channel_mappings: [],
      speeds: [],
      stickers: [],
      tail_leaders: [],
      text_templates: [],
      texts: [],
      time_marks: [],
      transitions: [],
      video_effects: [],
      video_trackings: [],
      videos: [],
      vocal_beautifys: [],
      vocal_separations: []
    },
    keyframes: {
      adjusts: [],
      audios: [],
      effects: [],
      filters: [],
      handwrites: [],
      stickers: [],
      texts: [],
      videos: []
    },
    keyframe_graph_list: [],
    platform: plat,
    last_modified_platform: plat,
    mutable_config: null,
    cover: null,
    retouch_cover: null,
    extra_info: null,
    relationships: [],
    mixed_track_mode_on: false,
    render_index_track_mode_on: false,
    free_render_index_mode_on: false,
    static_cover_image_path: "",
    source: "default",
    time_marks: null,
    path: "",
    lyrics_effects: [],
    uneven_animation_template_info: {
      composition: "",
      content: "",
      order: "",
      sub_template_info_list: []
    },
    draft_type: "video",
    smart_ads_info: { draft_url: "", page_from: "", routine: "" },
    function_assistant_info: {
      audio_noise_segid_list: [],
      auto_adjust: false,
      auto_adjust_fixed: false,
      auto_adjust_segid_list: [],
      auto_caption: false,
      auto_caption_segid_list: [],
      auto_caption_template_id: "",
      caption_opt: false,
      caption_opt_segid_list: [],
      color_correction: false,
      color_correction_fixed: false,
      color_correction_segid_list: [],
      deflicker_segid_list: [],
      enhance_quality: false,
      enhance_quality_fixed: false,
      enhance_voice_segid_list: [],
      enlarge_segid_list: [],
      eye_correction: false,
      eye_correction_segid_list: [],
      fixed_rec_applied: false,
      fps: { den: 1, num: 0 },
      normalize_loudness: false,
      normalize_loudness_audio_denoise_segid_list: [],
      normalize_loudness_fixed: false,
      normalize_loudness_segid_list: [],
      retouch: false,
      retouch_fixed: false,
      retouch_segid_list: [],
      smart_rec_applied: false,
      smart_segid_list: [],
      smooth_slow_motion: false,
      smooth_slow_motion_fixed: false,
      video_noise_segid_list: []
    }
  };
}

function makeVideoMaterialAndSegment(dc, {
  filePath,
  fileName,
  width,
  height,
  sourceDurUs,
  targetStartUs = 0,
  targetDurUs,
  volume = 1,
  hasAudio = true,
  renderIndex = 0,
  trackRenderIndex = 0,
  transformY = 0
}) {
  const matId = uuidUpper();
  const speedId = uuidUpper();
  const phId = uuidUpper();
  const canvasId = uuidUpper();
  const scmId = uuidUpper();
  const colorId = uuidUpper();
  const vsId = uuidUpper();

  dc.materials.videos.push({
    id: matId,
    unique_id: uuidLower().replace(/-/g, ""),
    type: "video",
    duration: sourceDurUs,
    path: toSlash(filePath),
    media_path: "",
    local_id: "",
    has_audio: hasAudio,
    reverse_path: "",
    intensifies_path: "",
    reverse_intensifies_path: "",
    intensifies_audio_path: "",
    cartoon_path: "",
    width,
    height,
    category_id: "",
    category_name: "local",
    material_id: "",
    material_name: fileName,
    material_url: "",
    crop: {
      upper_left_x: 0, upper_left_y: 0,
      upper_right_x: 1, upper_right_y: 0,
      lower_left_x: 0, lower_left_y: 1,
      lower_right_x: 1, lower_right_y: 1
    },
    crop_ratio: "free",
    audio_fade: null,
    crop_scale: 1,
    extra_type_option: 1,
    stable: { stable_level: 0, matrix_path: "", time_range: { start: 0, duration: 0 } },
    matting: {
      flag: 0, path: "", interactiveTime: [], has_use_quick_brush: false, strokes: [],
      has_use_quick_eraser: false, expansion: 0, feather: 0, reverse: false,
      custom_matting_id: "", enable_matting_stroke: false, is_clould: false,
      mask_video_path: "", cloud_product_fps: 0, usage: ""
    },
    source: 0,
    source_platform: 0,
    check_flag: 63487,
    local_material_id: "",
    team_id: ""
  });

  dc.materials.speeds.push({ id: speedId, type: "speed", mode: 0, speed: 1, curve_speed: null });
  dc.materials.placeholder_infos.push({ id: phId, type: "placeholder_info", meta_type: "none", res_path: "", res_text: "", error_path: "", error_text: "" });
  dc.materials.canvases.push({ id: canvasId, type: "canvas_color", color: "", blur: 0, image: "", album_image: "", image_id: "", image_name: "", source_platform: 0, team_id: "" });
  dc.materials.sound_channel_mappings.push({ id: scmId, type: "", audio_channel_mapping: 0, is_config_open: false });
  dc.materials.material_colors.push({ id: colorId, is_color_clip: false, is_gradient: false, solid_color: "", gradient_colors: [], gradient_percents: [], gradient_angle: 90, width: 0, height: 0 });
  dc.materials.vocal_separations.push({ id: vsId, type: "vocal_separation", choice: 0, removed_sounds: [], time_range: null, production_path: "", final_algorithm: "", enter_from: "" });

  return {
    id: uuidUpper(),
    source_timerange: { start: 0, duration: targetDurUs },
    target_timerange: { start: targetStartUs, duration: targetDurUs },
    render_timerange: { start: 0, duration: 0 },
    desc: "",
    state: 0,
    speed: 1,
    is_loop: false,
    is_tone_modify: false,
    reverse: false,
    intensifies_audio: false,
    cartoon: false,
    volume,
    last_nonzero_volume: 1,
    clip: {
      scale: { x: 1, y: 1 },
      rotation: 0,
      rotation3d: [],
      transform: { x: 0, y: Number.isFinite(Number(transformY)) ? Number(transformY) : 0 },
      flip: { vertical: false, horizontal: false },
      alpha: 1
    },
    uniform_scale: { on: true, value: 1 },
    material_id: matId,
    extra_material_refs: [speedId, phId, canvasId, scmId, colorId, vsId],
    render_index: renderIndex,
    keyframe_refs: [],
    enable_lut: true,
    enable_adjust: true,
    enable_hsl: false,
    visible: true,
    group_id: "",
    enable_color_curves: true,
    enable_hsl_curves: true,
    track_render_index: trackRenderIndex,
    hdr_settings: { mode: 1, intensity: 1, nits: 1000 },
    hdr_vivid_settings: null,
    enable_color_wheels: true,
    track_attribute: 0,
    is_placeholder: false,
    template_id: "",
    enable_smart_color_adjust: false,
    template_scene: "default",
    common_keyframes: [],
    caption_info: null,
    responsive_layout: { enable: false, target_follow: "", size_layout: 0, horizontal_pos_layout: 0, vertical_pos_layout: 0 },
    enable_color_match_adjust: false,
    enable_color_correct_adjust: false,
    enable_adjust_mask: false,
    raw_segment_id: "",
    lyric_keyframes: null,
    enable_video_mask: true,
    digital_human_template_group_id: "",
    color_correct_alg_result: "",
    source: "segmentsourcenormal",
    enable_mask_stroke: false,
    enable_mask_shadow: false,
    enable_color_adjust_pro: false,
    segment_color_tag: "",
    lumi_occlusion: null
  };
}

function addAudioTrack(dc, { filePath, fileName, durUs, volume = 1 }) {
  const matId = uuidUpper();
  const speedId = uuidUpper();
  const phId = uuidUpper();
  const beatId = uuidUpper();
  const scmId = uuidUpper();
  const vsId = uuidUpper();

  dc.materials.audios.push({
    id: matId,
    unique_id: "",
    type: "extract_music",
    name: fileName,
    duration: durUs,
    path: toSlash(filePath),
    category_name: "",
    wave_points: [],
    music_id: "",
    app_id: 0,
    text_id: "",
    tone_type: "",
    source_platform: 0,
    video_id: "",
    effect_id: "",
    resource_id: "",
    third_resource_id: "",
    category_id: "",
    intensifies_path: "",
    formula_id: "",
    check_flag: 1,
    team_id: "",
    local_material_id: "",
    tone_speaker: "",
    mock_tone_speaker: "",
    tone_effect_id: "",
    tone_effect_name: "",
    tone_platform: "",
    cloned_model_type: "",
    tone_category_id: "",
    tone_category_name: "",
    tone_second_category_id: "",
    tone_second_category_name: ""
  });
  dc.materials.speeds.push({ id: speedId, type: "speed", mode: 0, speed: 1, curve_speed: null });
  dc.materials.placeholder_infos.push({ id: phId, type: "placeholder_info", meta_type: "none", res_path: "", res_text: "", error_path: "", error_text: "" });
  dc.materials.beats.push({
    id: beatId, type: "beats", enable_ai_beats: false, gear: 404, gear_count: 0, mode: 404,
    user_beats: [], user_delete_ai_beats: null,
    ai_beats: { melody_url: "", melody_path: "", beats_url: "", beats_path: "", melody_percents: [0.6], beat_speed_infos: [] }
  });
  dc.materials.sound_channel_mappings.push({ id: scmId, type: "", audio_channel_mapping: 0, is_config_open: false });
  dc.materials.vocal_separations.push({ id: vsId, type: "vocal_separation", choice: 0, removed_sounds: [], time_range: null, production_path: "", final_algorithm: "", enter_from: "" });

  dc.tracks.push({
    id: uuidUpper(),
    type: "audio",
    segments: [
      {
        id: uuidUpper(),
        source_timerange: { start: 0, duration: durUs },
        target_timerange: { start: 0, duration: durUs },
        render_timerange: { start: 0, duration: 0 },
        desc: "",
        state: 0,
        speed: 1,
        is_loop: false,
        is_tone_modify: false,
        reverse: false,
        intensifies_audio: false,
        cartoon: false,
        volume,
        last_nonzero_volume: 1,
        clip: null,
        uniform_scale: null,
        material_id: matId,
        extra_material_refs: [speedId, phId, beatId, scmId, vsId],
        render_index: 0,
        keyframe_refs: [],
        enable_lut: false,
        enable_adjust: false,
        enable_hsl: false,
        visible: true,
        group_id: "",
        enable_color_curves: true,
        enable_hsl_curves: true,
        track_render_index: 0,
        hdr_settings: null,
        hdr_vivid_settings: null,
        enable_color_wheels: true,
        track_attribute: 0,
        is_placeholder: false,
        template_id: "",
        enable_smart_color_adjust: false,
        template_scene: "default",
        common_keyframes: [],
        caption_info: null,
        responsive_layout: { enable: false, target_follow: "", size_layout: 0, horizontal_pos_layout: 0, vertical_pos_layout: 0 },
        enable_color_match_adjust: false,
        enable_color_correct_adjust: false,
        enable_adjust_mask: false,
        raw_segment_id: "",
        lyric_keyframes: null,
        enable_video_mask: true,
        digital_human_template_group_id: "",
        color_correct_alg_result: "",
        source: "segmentsourcenormal",
        enable_mask_stroke: false,
        enable_mask_shadow: false,
        enable_color_adjust_pro: false,
        segment_color_tag: "",
        lumi_occlusion: null
      }
    ],
    flag: 0,
    attribute: 0,
    name: "",
    is_default_name: true
  });
}

function addNativeTextTracks(dc, timedLyrics, maxDurationSec) {
  const fontCandidates = [
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
    "C:/Windows/Fonts/tahomabd.ttf",
    "C:/Windows/Fonts/arial.ttf"
  ];
  const nativeFontPath = fontCandidates.find((f) => fs.existsSync(f)) || "";

  const lanes = [
    { y: -0.58, renderIndex: 14000, trackRenderIndex: 2, segs: [], lastEndUs: 0 },
    { y: -0.78, renderIndex: 14001, trackRenderIndex: 3, segs: [], lastEndUs: 0 }
  ];
  const filtered = timedLyrics.filter((l) => Number(l.startTime) < maxDurationSec);

  for (let i = 0; i < filtered.length; i++) {
    const ln = filtered[i];
    const text = String(ln.text || "").trim();
    if (!text) continue;
    const lane = lanes[i % 2];
    const rawStartSec = Math.max(0, Number(ln.startTime) || 0);
    const rawEndSec = Math.min(maxDurationSec, Math.max(rawStartSec + 0.3, Number(ln.endTime) || rawStartSec + 2));
    const leadStartUs = Math.max(lane.lastEndUs + 50_000, secToUs(Math.max(0, rawStartSec - 0.7)));
    const startUs = Math.min(secToUs(rawStartSec), leadStartUs);
    let endUs = secToUs(Math.min(maxDurationSec, rawEndSec + 0.2));
    const nextSameLane = filtered[i + 2];
    if (nextSameLane) {
      const nextStartUs = secToUs(Math.max(0, Number(nextSameLane.startTime) - 0.1));
      if (endUs > nextStartUs) endUs = Math.max(startUs + 200_000, nextStartUs);
    }
    const durUs = Math.max(200_000, endUs - startUs);
    lane.lastEndUs = startUs + durUs;

    const rawWords = Array.isArray(ln.syllables) && ln.syllables.length > 0
      ? ln.syllables
      : Array.isArray(ln.words) && ln.words.length > 0
        ? ln.words
        : [];
    const wordStarts = [];
    const wordEnds = [];
    const wordTexts = [];
    for (const w of rawWords) {
      const wt = String(w?.text || "").trim();
      if (!wt) continue;
      const wsMs = Math.max(0, Math.round(Number(w.startTime || rawStartSec) * 1000 - startUs / 1000));
      const weMs = Math.max(wsMs + 40, Math.round(Number(w.endTime || rawEndSec) * 1000 - startUs / 1000));
      wordStarts.push(wsMs);
      wordEnds.push(weMs);
      wordTexts.push(wt);
    }

    const matId = uuidUpper();
    const animId = uuidUpper();
    const isFemale = String(ln.role || ln.voice || "").toLowerCase().includes("nữ") || String(ln.voice || "").toLowerCase() === "nu";
    const fillRgb = isFemale ? [1, 0.92, 0.96] : [1, 1, 1];
    const strokeRgb = isFemale ? [0.75, 0.08, 0.38] : [0.0, 0.18, 0.65];

    dc.materials.texts.push({
      recognize_task_id: "",
      id: matId,
      name: "",
      recognize_text: "",
      recognize_model: "",
      punc_model: "",
      type: "text",
      content: JSON.stringify({
        text,
        styles: [
          {
            fill: { content: { render_type: "solid", solid: { color: fillRgb } } },
            strokes: [{ content: { solid: { color: strokeRgb } }, width: 0.08 }],
            font: { path: nativeFontPath, id: "" },
            size: 11,
            bold: true,
            useLetterColor: true,
            range: [0, text.length]
          }
        ]
      }),
      base_content: "",
      words: { start_time: wordStarts, end_time: wordEnds, text: wordTexts },
      current_words: { start_time: wordStarts, end_time: wordEnds, text: wordTexts },
      global_alpha: 1,
      combo_info: { text_templates: [] },
      caption_template_info: {
        resource_id: "", third_resource_id: "", resource_name: "", category_id: "",
        category_name: "", effect_id: "", request_id: "", path: "", is_new: false, source_platform: 0
      },
      layer_weight: 1,
      letter_spacing: 0,
      text_curve: null,
      text_loop_on_path: false,
      offset_on_path: 0,
      enable_path_typesetting: false,
      text_exceeds_path_process_type: 0,
      text_typesetting_paths: null,
      text_typesetting_paths_file: "",
      text_typesetting_path_index: 0,
      line_spacing: 0.02,
      has_shadow: true,
      shadow_color: "#000000",
      shadow_alpha: 0.85,
      shadow_smoothing: 0.45,
      shadow_distance: 5,
      shadow_point: { x: 0.6363961030678928, y: -0.6363961030678928 },
      shadow_angle: -45,
      shadow_thickness_projection_enable: false,
      shadow_thickness_projection_angle: 0,
      shadow_thickness_projection_distance: 0,
      border_alpha: 1,
      border_color: isFemale ? "#BF1461" : "#002EA6",
      border_width: 0.08,
      border_mode: 0,
      style_name: "",
      text_color: "#FFFFFF",
      text_alpha: 1,
      font_name: "",
      font_title: "none",
      font_size: 11,
      font_path: nativeFontPath,
      font_id: "",
      font_resource_id: "",
      initial_scale: 1,
      font_url: "",
      typesetting: 0,
      alignment: 1,
      line_feed: 1,
      use_effect_default_color: true,
      is_rich_text: false,
      shape_clip_x: false,
      shape_clip_y: false,
      ktv_color: "",
      text_to_audio_ids: [],
      bold_width: 0,
      italic_degree: 0,
      underline: false,
      underline_width: 0.05,
      underline_offset: 0.22,
      sub_type: 0,
      check_flag: 15,
      text_size: 30,
      font_category_name: "",
      font_source_platform: 0,
      font_third_resource_id: "",
      font_category_id: "",
      add_type: 0,
      operation_type: 0,
      recognize_type: 0,
      fonts: [],
      background_color: "",
      background_alpha: 0,
      background_style: 1,
      background_round_radius: 0.4,
      background_width: 0.28,
      background_height: 0.28,
      background_vertical_offset: 0,
      background_horizontal_offset: 0,
      background_fill: "",
      single_char_bg_enable: false,
      single_char_bg_color: "",
      single_char_bg_alpha: 1,
      single_char_bg_round_radius: 0.3,
      single_char_bg_width: 0,
      single_char_bg_height: 0,
      single_char_bg_vertical_offset: 0,
      single_char_bg_horizontal_offset: 0,
      font_team_id: "",
      tts_auto_update: false,
      text_preset_resource_id: "",
      group_id: "",
      preset_id: "",
      preset_name: "",
      preset_category: "",
      preset_category_id: "",
      preset_index: 0,
      preset_has_set_alignment: false,
      force_apply_line_max_width: false,
      language: "",
      relevance_segment: [],
      original_size: [],
      fixed_width: -1,
      fixed_height: -1,
      autoAdaptCanvasEnabled: false,
      line_max_width: 0.82,
      oneline_cutoff: false,
      cutoff_postfix: "",
      subtitle_template_original_fontsize: 0,
      subtitle_keywords: null,
      inner_padding: -1,
      multi_language_current: "none",
      source_from: "",
      is_lyric_effect: false,
      lyric_group_id: "",
      lyrics_template: { resource_id: "", resource_name: "", panel: "", effect_id: "", path: "", category_id: "", category_name: "", request_id: "" },
      is_batch_replace: false,
      is_words_linear: false,
      ssml_content: "",
      subtitle_keywords_config: null,
      sub_template_id: -1,
      translate_original_text: "",
      adjust_params: []
    });

    dc.materials.material_animations.push({
      id: animId,
      type: "sticker_animation",
      animations: [],
      multi_language_current: "none"
    });

    lane.segs.push({
      id: uuidUpper(),
      source_timerange: null,
      target_timerange: { start: startUs, duration: durUs },
      render_timerange: { start: 0, duration: 0 },
      desc: "",
      state: 0,
      speed: 1,
      is_loop: false,
      is_tone_modify: false,
      reverse: false,
      intensifies_audio: false,
      cartoon: false,
      volume: 1,
      last_nonzero_volume: 1,
      clip: {
        scale: { x: 1, y: 1 },
        rotation: 0,
        rotation3d: [],
        transform: { x: 0, y: lane.y },
        flip: { vertical: false, horizontal: false },
        alpha: 1
      },
      uniform_scale: { on: true, value: 1 },
      material_id: matId,
      extra_material_refs: [animId],
      render_index: lane.renderIndex,
      keyframe_refs: [],
      enable_lut: false,
      enable_adjust: false,
      enable_hsl: false,
      visible: true,
      group_id: "",
      enable_color_curves: true,
      enable_hsl_curves: true,
      track_render_index: lane.trackRenderIndex,
      hdr_settings: null,
      hdr_vivid_settings: null,
      enable_color_wheels: true,
      track_attribute: 0,
      is_placeholder: false,
      template_id: "",
      enable_smart_color_adjust: false,
      template_scene: "default",
      common_keyframes: [],
      caption_info: null,
      responsive_layout: { enable: false, target_follow: "", size_layout: 0, horizontal_pos_layout: 0, vertical_pos_layout: 0 },
      enable_color_match_adjust: false,
      enable_color_correct_adjust: false,
      enable_adjust_mask: false,
      raw_segment_id: "",
      lyric_keyframes: null,
      enable_video_mask: true,
      digital_human_template_group_id: "",
      color_correct_alg_result: "",
      source: "segmentsourcenormal",
      enable_mask_stroke: false,
      enable_mask_shadow: false,
      enable_color_adjust_pro: false,
      segment_color_tag: "",
      lumi_occlusion: null
    });
  }

  for (const lane of lanes) {
    if (lane.segs.length > 0) {
      dc.tracks.push({
        id: uuidUpper(),
        type: "text",
        segments: lane.segs,
        flag: 0,
        attribute: 0,
        name: "",
        is_default_name: true
      });
    }
  }
}

function normalizeLyricsWithOffset(lines, offsetSec) {
  const off = Number(offsetSec) || 0;
  const out = [];
  for (const l of Array.isArray(lines) ? lines : []) {
    if (!l || l.hasTiming === false) continue;
    const st = Math.max(0, (Number(l.startTime) || 0) + off);
    const et = Math.max(st + 0.1, (Number(l.endTime) || st + 1.5) + off);
    const copy = { ...l, startTime: st, endTime: et };
    if (Array.isArray(l.syllables)) {
      copy.syllables = l.syllables.map((s) => ({
        ...s,
        startTime: Math.max(0, (Number(s.startTime) || st) + off),
        endTime: Math.max(0.05, (Number(s.endTime) || et) + off)
      }));
    }
    if (Array.isArray(l.words)) {
      copy.words = l.words.map((w) => ({
        ...w,
        startTime: Math.max(0, (Number(w.startTime) || st) + off),
        endTime: Math.max(0.05, (Number(w.endTime) || et) + off)
      }));
    }
    out.push(copy);
  }
  return out;
}

function computeSparseSegments(timedLyrics, style, fullDurSec, fps) {
  const basic = style?.karamax?.basic || {};
  const decor = style?.karamax?.decoration || style?.decoration || {};
  const hasAlwaysOn = Boolean(
    (style?.watermarkPosition && style.watermarkPosition !== "none" && String(style.watermarkText || "").trim()) ||
      decor.progressBarEnabled ||
      decor.timecodeEnabled
  );
  if (hasAlwaysOn) {
    const totalFrames = Math.max(1, Math.round(fullDurSec * fps));
    return [{ index: 1, startSec: 0, endSec: totalFrames / fps, durSec: totalFrames / fps, totalFrames }];
  }

  const leadSec =
    Math.max(1.5, Number(style?.countdownLeadTime) || 3.5, (Number(basic.stepInMs) || 3600) / 1000) + 0.5;
  const holdSec = 1.0;

  const raw = [];
  if (style?.showIntroCard) {
    const icCfg = style?.karamax?.decoration?.introCard || {};
    const firstLyricStart = timedLyrics.length > 0 ? Number(timedLyrics[0].startTime) || 10 : 10;
    if (icCfg.timingMode === "custom") {
      const st = Math.max(0, Number.isFinite(Number(icCfg.startSec)) ? Number(icCfg.startSec) : 0.5);
      const dur = Math.max(0.5, Number(icCfg.durationSec) || 6.5);
      raw.push([Math.max(0, st - 0.2), Math.min(fullDurSec, st + dur + 0.6)]);
    } else {
      const introDur = Math.max(3, Math.min(12, Number(icCfg.durationSec || style.introCardDuration) || 6));
      const introStart = Math.max(0, Number(icCfg.startSec ?? style.introCardStartSec) || 0.5);
      raw.push([0, Math.min(fullDurSec, Math.max(introStart + introDur + 0.6, Math.min(firstLyricStart, 10)))]);
    }
  }
  for (const ln of timedLyrics) {
    raw.push([
      Math.max(0, Number(ln.startTime) - leadSec),
      Math.min(fullDurSec, Number(ln.endTime) + holdSec)
    ]);
  }
  if (raw.length === 0) {
    const d = Math.min(fullDurSec, 10);
    const totalFrames = Math.max(1, Math.round(d * fps));
    return [{ index: 1, startSec: 0, endSec: totalFrames / fps, durSec: totalFrames / fps, totalFrames }];
  }
  raw.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [a, b] of raw) {
    if (!merged.length || a > merged[merged.length - 1].endSec + 2.0) {
      merged.push({ startSec: a, endSec: b });
    } else {
      merged[merged.length - 1].endSec = Math.max(merged[merged.length - 1].endSec, b);
    }
  }
  for (let i = 0; i < merged.length; i++) {
    const s = merged[i];
    s.index = i + 1;
    s.startSec = Math.floor(s.startSec * fps) / fps;
    s.endSec = Math.min(fullDurSec, Math.ceil(s.endSec * fps) / fps);
    s.totalFrames = Math.max(1, Math.round((s.endSec - s.startSec) * fps));
    s.durSec = s.totalFrames / fps;
    s.endSec = s.startSec + s.durSec;
  }
  return merged;
}

function shiftLyricsForSegment(lines, segStart, segEnd, leadPad) {
  const out = [];
  for (const ln of lines) {
    if (Number(ln.endTime) < segStart - leadPad || Number(ln.startTime) > segEnd + leadPad) continue;
    const copy = deepClone(ln);
    copy.startTime = Number(ln.startTime) - segStart;
    copy.endTime = Number(ln.endTime) - segStart;
    if (Array.isArray(copy.syllables)) {
      for (const sy of copy.syllables) {
        sy.startTime = Number(sy.startTime) - segStart;
        sy.endTime = Number(sy.endTime) - segStart;
      }
    }
    if (Array.isArray(copy.words)) {
      for (const wd of copy.words) {
        wd.startTime = Number(wd.startTime) - segStart;
        wd.endTime = Number(wd.endTime) - segStart;
      }
    }
    out.push(copy);
  }
  return out;
}

function computeCapCutBandSize(width, height) {
  const w = Math.max(2, Math.floor(Number(width) / 2) * 2);
  const h = Math.max(2, Math.floor(Number(height) / 2) * 2);
  return { w, h };
}

function resolveCapCutBandGeometry({
  runtime,
  width,
  height,
  isVertical,
  skiaStyle,
  resolvedStyle,
  timedLines,
  durationSec,
  hasWatermarkImg
}) {
  const { w, h } = computeCapCutBandSize(width, height);
  if (!runtime || !Array.isArray(timedLines) || timedLines.length === 0) {
    return { bandY: 0, bandW: w, bandH: h, transformY: 0 };
  }
  try {
    const slotSchedule = runtime.scheduleCanvasSlots(timedLines, skiaStyle);
    const { bandY, bandH } = computeSafeVerticalBand({
      runtime,
      width: w,
      height: h,
      isVertical,
      // Pass isAlpha:false so the tight vertical subtitle strip heuristic applies safely to CapCut alpha segments
      // (still returns full frame automatically for Intro Card, watermarks, kinetic/top/rotated/curved text).
      isAlpha: false,
      style: skiaStyle,
      resolvedStyle,
      timedLines,
      slotSchedule,
      durationSec,
      hasWatermarkImg,
      skiaSpectrumEnabled: false
    });
    const safeY = Math.max(0, Math.min(h - 2, Math.floor(bandY / 2) * 2));
    const safeH = Math.max(2, Math.min(h - safeY, Math.floor(bandH / 2) * 2));
    if (safeH >= Math.round(h * 0.9)) {
      return { bandY: 0, bandW: w, bandH: h, transformY: 0 };
    }
    const transformY = Number(((h - 2 * safeY - safeH) / h).toFixed(6));
    return { bandY: safeY, bandW: w, bandH: safeH, transformY };
  } catch {
    return { bandY: 0, bandW: w, bandH: h, transformY: 0 };
  }
}

async function createCapCutWorkerPool({ key, initPayload, numWorkers, slotBytes, slotCount, ringSab }) {
  const slotBuffers = Array.from({ length: slotCount }, (_, idx) =>
    Buffer.from(ringSab, idx * slotBytes, slotBytes)
  );
  const workers = [];
  let activeHandlers = null;
  let closed = false;

  await Promise.all(
    Array.from({ length: numWorkers }, () =>
      new Promise((resolve, reject) => {
        const w = new Worker(WORKER_SCRIPT, { workerData: initPayload });
        workers.push(w);
        let ready = false;
        w.on("message", (msg) => {
          if (!msg) return;
          if (!ready && msg.type === "ready") {
            ready = true;
            resolve();
            return;
          }
          if (!ready && msg.type === "init_error") {
            reject(new Error(msg.error || "Skia worker init failed"));
            return;
          }
          activeHandlers?.onMessage(w, msg);
        });
        w.on("error", (e) => {
          if (!ready) reject(e);
          else activeHandlers?.onError(e);
        });
        w.on("exit", (code) => {
          if (!ready && code !== 0) {
            reject(new Error(`Skia worker exited early with code ${code}`));
          } else if (code !== 0 && !closed) {
            activeHandlers?.onError(new Error(`Skia worker crashed (code ${code})`));
          }
        });
      })
    )
  );

  return {
    key,
    workers,
    slotBuffers,
    slotCount,
    setHandlers(handlers) {
      activeHandlers = handlers;
    },
    reconfigure({ timedLines, skiaStyle, durationSec }) {
      return new Promise((resolve, reject) => {
        let remaining = workers.length;
        if (remaining === 0) return resolve();
        activeHandlers = {
          onMessage(_w, msg) {
            if (msg.type === "reconfigured") {
              remaining -= 1;
              if (remaining <= 0) {
                activeHandlers = null;
                resolve();
              }
            } else if (msg.type === "error") {
              activeHandlers = null;
              reject(new Error(msg.error || "Skia worker reconfigure failed"));
            }
          },
          onError(err) {
            activeHandlers = null;
            reject(err);
          }
        };
        for (const w of workers) {
          w.postMessage({ type: "reconfigure", timedLines, skiaStyle, durationSec });
        }
      });
    },
    close() {
      if (closed) return;
      closed = true;
      activeHandlers = null;
      for (const w of workers) {
        try { w.postMessage({ type: "stop" }); } catch {}
        try { w.terminate().catch(() => {}); } catch {}
      }
    }
  };
}

function buildCapCutSkiaStyle(style, segIndex, cleanTitle) {
  const skiaStyle = {
    ...(style || {}),
    showIntroCard: segIndex === 1 ? Boolean(style?.showIntroCard) : false,
    ...(style?.showIntroCard && !String(style.introCardTitle || "").trim() && cleanTitle ? { introCardTitle: cleanTitle } : {})
  };
  if (skiaStyle.decoration && typeof skiaStyle.decoration === "object") {
    skiaStyle.decoration = { ...skiaStyle.decoration, spectrumEnabled: false };
  }
  if (skiaStyle.karamax && typeof skiaStyle.karamax === "object") {
    skiaStyle.karamax = { ...skiaStyle.karamax, decoration: { ...(skiaStyle.karamax.decoration || {}), spectrumEnabled: false } };
  }
  return skiaStyle;
}

async function renderSparseAlphaSegment({
  projectRoot,
  extraFontFiles,
  seg,
  segLines,
  skiaStyle,
  width,
  height,
  bandY = 0,
  bandH = height,
  fps,
  isVertical,
  codecMode, // "qtrle" | "prores"
  outMovPath,
  watermarkImagePath,
  introLogoImagePath,
  signalCustomImagePath,
  poolState,
  registerProcess,
  jobId,
  onSegProgress
}) {
  const totalFrames = seg.totalFrames;
  const outputFormat = codecMode === "qtrle" ? "argb_premul" : "rgba_premul";
  const pipePixFmt = codecMode === "qtrle" ? "argb" : "rgba";
  const slotBytes = width * bandH * 4;
  const poolKey = `${width}x${bandH}@${bandY}:${outputFormat}`;

  let pool = poolState?.current || null;
  if (!pool || pool.key !== poolKey) {
    if (pool) {
      pool.close();
      if (poolState) poolState.current = null;
    }
    const cpuCount = os.cpus()?.length || 8;
    const maxRingBytes = 512 * 1024 * 1024;
    const numWorkersByCpu = Math.min(10, Math.max(2, Math.floor(cpuCount * 0.55)));
    const maxWorkersByRam = Math.max(2, Math.floor((maxRingBytes / Math.max(1, slotBytes) - 2) / 2));
    const numWorkers = Math.min(numWorkersByCpu, maxWorkersByRam);
    const slotCount = numWorkers * 2 + 2;
    const ringSab = new SharedArrayBuffer(slotCount * slotBytes);
    // CapCut composites alpha overlays as PREMULTIPLIED RGB (`argb_premul` bypasses FFmpeg format=argb for QTRLE)
    const initPayload = {
      projectRoot: projectRoot || APP_ROOT_FALLBACK,
      extraFontFiles: Array.isArray(extraFontFiles) ? extraFontFiles : [],
      width,
      height,
      bandY,
      bandH,
      fps,
      durationSec: seg.durSec,
      isVertical,
      outputFormat,
      timedLines: segLines,
      skiaStyle,
      watermarkImagePath: watermarkImagePath || null,
      introLogoImagePath: introLogoImagePath || null,
      signalCustomImagePath: signalCustomImagePath || null,
      ringSab,
      slotBytes
    };
    pool = await createCapCutWorkerPool({ key: poolKey, initPayload, numWorkers, slotBytes, slotCount, ringSab });
    if (poolState) poolState.current = pool;
  } else {
    await pool.reconfigure({ timedLines: segLines, skiaStyle, durationSec: seg.durSec });
  }

  const slotBuffers = pool.slotBuffers;
  const slotCount = pool.slotCount;
  const freeSlots = Array.from({ length: slotCount }, (_, idx) => slotCount - 1 - idx);
  const idleWorkers = [...pool.workers];

  // Omit `-movflags +faststart` for local CapCut `.mov` assets to avoid rewriting multi-GB files twice per segment
  const codecArgs =
    codecMode === "prores"
      ? [
          "-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=fast_bilinear,format=yuva444p10le",
          "-c:v", "prores_ks",
          "-profile:v", "4",
          "-qscale:v", "11",
          "-alpha_bits", "8",
          "-mbs_per_slice", "4",
          "-threads", "0",
          "-vendor", "apl0",
          "-colorspace", "bt709",
          "-color_primaries", "bt709",
          "-color_trc", "bt709",
          "-color_range", "tv"
        ]
      : ["-c:v", "qtrle", "-pix_fmt", "argb"];

  const ffmpegArgs = [
    "-y", "-hide_banner", "-v", "error",
    "-f", "rawvideo", "-pix_fmt", pipePixFmt, "-s", `${width}x${bandH}`, "-r", String(fps), "-i", "pipe:0",
    ...codecArgs,
    "-r", String(fps),
    outMovPath
  ];

  const safeCwd = /\.asar$/i.test(String(projectRoot || "")) ? String(projectRoot).replace(/\.asar$/i, ".asar.unpacked") : projectRoot;
  const rawProc = spawn("ffmpeg", ffmpegArgs, { cwd: safeCwd, stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  const proc = typeof registerProcess === "function" ? registerProcess(rawProc, jobId) || rawProc : rawProc;
  let errTail = "";
  let exited = false;
  proc.stdin?.on("error", () => { exited = true; });
  proc.stderr?.on("data", (d) => { errTail = (errTail + d.toString()).slice(-1500); });
  const exitPromise = new Promise((resolve, reject) => {
    proc.on("error", (e) => { exited = true; reject(e); });
    proc.on("close", (code, sig) => {
      exited = true;
      if (code === 0) resolve();
      else reject(new Error(sig ? `Export CapCut đã bị hủy (${sig})` : `FFmpeg alpha lỗi (${code}): ${errTail.slice(-300)}`));
    });
  });
  exitPromise.catch(() => {});

  const completed = new Map();
  let nextDispatch = 0;
  let nextWrite = 0;
  let workerError = null;
  let wakeMain = null;
  let finishedCleanly = false;
  const notifyMain = () => { const fn = wakeMain; wakeMain = null; if (fn) fn(); };
  const waitMain = () => new Promise((r) => { wakeMain = r; });

  proc.once("close", notifyMain);
  proc.stdin?.once("close", notifyMain);

  pool.setHandlers({
    onMessage(w, msg) {
      if (msg.type === "frame") {
        completed.set(msg.frameIdx, msg.slotIdx);
        idleWorkers.push(w);
        notifyMain();
      } else if (msg.type === "error") {
        workerError = new Error(msg.error || "Skia worker error");
        notifyMain();
      }
    },
    onError(err) {
      workerError = err;
      notifyMain();
    }
  });

  let lastReport = 0;
  try {
    const dispatch = () => {
      while (!exited && !workerError && nextDispatch < totalFrames && nextDispatch - nextWrite < slotCount + 2) {
        if (idleWorkers.length === 0 || freeSlots.length === 0) break;
        const w = idleWorkers.pop();
        const slotIdx = freeSlots.pop();
        const fIdx = nextDispatch++;
        w.postMessage({ type: "render", frameIdx: fIdx, tSec: fIdx / fps, slotIdx });
      }
    };

    while (nextWrite < totalFrames) {
      if (workerError) throw workerError;
      if (exited || !proc.stdin || proc.stdin.destroyed) break;
      dispatch();
      if (!completed.has(nextWrite)) {
        await waitMain();
        continue;
      }
      while (completed.has(nextWrite)) {
        if (exited || !proc.stdin || proc.stdin.destroyed) break;
        const sIdx = completed.get(nextWrite);
        completed.delete(nextWrite);
        nextWrite++;
        const ok = proc.stdin.write(slotBuffers[sIdx], () => {
          freeSlots.push(sIdx);
          dispatch();
          notifyMain();
        });
        dispatch();
        if (!ok) {
          await new Promise((r) => {
            const done = () => { proc.stdin?.off("drain", done); proc.off("close", done); r(); };
            proc.stdin?.once("drain", done);
            proc.once("close", done);
          });
        }
        const now = Date.now();
        if (now - lastReport >= 250 || nextWrite >= totalFrames) {
          lastReport = now;
          onSegProgress?.(nextWrite / totalFrames);
        }
      }
    }
    finishedCleanly = !workerError && nextWrite >= totalFrames;
  } finally {
    pool.setHandlers(null);
    try { if (proc.stdin && !proc.stdin.destroyed && !proc.stdin.writableEnded) proc.stdin.end(); } catch {}
    if (!finishedCleanly || !poolState) {
      pool.close();
      if (poolState && poolState.current === pool) poolState.current = null;
    }
  }

  await exitPromise;
  return fs.statSync(outMovPath).size;
}

async function renderMixAudioForCapCut(req, ctx, { totalDuration, videoHasAudio, outAudioPath }) {
  const hasInst = Boolean(req.instrumentalPath && fs.existsSync(req.instrumentalPath));
  const hasVocal = Boolean(req.vocalsPath && fs.existsSync(req.vocalsPath));
  const extBeat = req.externalBeat?.enabled && req.externalBeat?.filePath && fs.existsSync(req.externalBeat.filePath)
    ? req.externalBeat
    : null;
  const mainAudioMuted = Boolean(req.mainAudioMuted);
  const activeAudioTrack = req.activeAudioTrack === "original" ? "original" : "beat";
  const isBeatMuted = Boolean(req.isBeatMuted);
  const beatGain = Number(Math.pow(10, (isBeatMuted ? -100 : req.beatVolumeDb ?? 0) / 20).toFixed(4));
  const vocalGain = Number(Math.pow(10, (req.isVocalMuted ? -100 : req.vocalVolumeDb ?? -60) / 20).toFixed(4));
  const validExtraAudioTracks = Array.isArray(req.extraAudioTracks)
    ? req.extraAudioTracks.filter((t) => t && !t.muted && (t.filePath || t.path) && fs.existsSync(t.filePath || t.path))
    : [];
  const useSeparatedAudio = activeAudioTrack !== "original" && (Boolean(extBeat) || hasInst);

  const pitch = Number(req.pitchShift) || 0;
  const pitchFactor = Math.pow(2, pitch / 12);
  const invTempo = Math.max(0.5, Math.min(2, 1 / pitchFactor));
  const pitchFilter = Math.abs(pitch) >= 0.05
    ? ctx.hwProfile?.hasRubberband
      ? `rubberband=pitch=${pitchFactor.toFixed(5)}`
      : `asetrate=${Math.round(48e3 * pitchFactor)},aresample=48000,atempo=${invTempo.toFixed(5)}`
    : "";

  const [beatLeadSec, vocalLeadSec, srcLeadSec, extraTracksWithLead] = await Promise.all([
    !mainAudioMuted && useSeparatedAudio && !isBeatMuted && extBeat
      ? measureAudioLead(extBeat.filePath)
      : !mainAudioMuted && useSeparatedAudio && !isBeatMuted && hasInst
        ? measureAudioLead(req.instrumentalPath)
        : Promise.resolve(0),
    !mainAudioMuted && useSeparatedAudio && hasVocal && !req.isVocalMuted && vocalGain > 1e-3
      ? measureAudioLead(req.vocalsPath)
      : Promise.resolve(0),
    !mainAudioMuted && !useSeparatedAudio && videoHasAudio
      ? measureAudioLead(req.videoPath)
      : Promise.resolve(0),
    validExtraAudioTracks.length > 0
      ? Promise.all(validExtraAudioTracks.map(async (t) => ({ ...t, leadSec: await measureAudioLead(t.filePath || t.path) })))
      : Promise.resolve([])
  ]);

  const audioGraph = buildProAudioGraph({
    inputs: {
      instrumentalPath: hasInst ? req.instrumentalPath : null,
      vocalsPath: hasVocal ? req.vocalsPath : null,
      videoAudioPath: videoHasAudio ? req.videoPath : null,
      isBeatMuted,
      isVocalMuted: Boolean(req.isVocalMuted),
      useBg: true, // always open own audio inputs cleanly (video is separate track in CapCut)
      useSourceAudio0: false
    },
    pitchFilter,
    beatGain,
    vocalGain,
    durationSec: totalDuration,
    externalBeat: extBeat,
    extraAudioTracks: extraTracksWithLead,
    activeAudioTrack,
    mainAudioMuted,
    beatLeadSec,
    vocalLeadSec,
    srcLeadSec,
    startInputIdx: 0
  });

  if (!audioGraph.audioOutLabel || audioGraph.audioInputArgs.length === 0) {
    return null;
  }

  const filterGraph = audioGraph.audioFilterGraph
    ? `${audioGraph.audioFilterGraph};${audioGraph.audioOutLabel}aresample=48000,aformat=channel_layouts=stereo[aout]`
    : `${audioGraph.audioOutLabel}aresample=48000,aformat=channel_layouts=stereo[aout]`;

  const args = [
    "-y", "-hide_banner", "-v", "error",
    ...audioGraph.audioInputArgs,
    "-filter_complex", filterGraph,
    "-map", "[aout]",
    "-vn",
    "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2",
    "-t", totalDuration.toFixed(3),
    outAudioPath
  ];

  await new Promise((resolve, reject) => {
    const rawProc = spawn("ffmpeg", args, { cwd: ctx.safeCwd || ctx.unpackedRoot || ctx.projectRoot, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    const proc = typeof ctx.registerProcess === "function" ? ctx.registerProcess(rawProc, req.jobId) || rawProc : rawProc;
    let err = "";
    proc.stderr?.on("data", (d) => { err = (err + d.toString()).slice(-1000); });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg audio mix failed (${code}): ${err}`));
    });
  });

  return outAudioPath;
}

/**
 * Main entry point: export current KaraStudio project into a self-contained CapCut PC draft.
 */
export async function exportProjectToCapCut(req = {}, ctx = {}) {
  const tStart = Date.now();
  const status = getCapCutStatus();
  const draftRoot = String(req.customCapCutRoot || "").trim() || status.draftRoot;
  fs.mkdirSync(draftRoot, { recursive: true });

  const modeRaw = String(req.capcutMode || "smart_alpha_qtrle").trim().toLowerCase();
  const mode =
    modeRaw === "native_text"
      ? "native_text"
      : modeRaw === "smart_alpha_prores" || modeRaw === "prores"
        ? "smart_alpha_prores"
        : "smart_alpha_qtrle";

  const mainVideoPath = req.videoPath && fs.existsSync(req.videoPath) ? req.videoPath : "";
  const useBg = Boolean(req.useBackgroundVideo && req.backgroundVideoPath && fs.existsSync(req.backgroundVideoPath));
  const bgVideoPath = useBg ? req.backgroundVideoPath : "";
  const mainMeta = probeMediaQuick(mainVideoPath);
  const bgMeta = useBg ? probeMediaQuick(bgVideoPath) : null;

  // Check if any visible extra video track (V1/V2...) is active
  const visibleExtraVideo = Array.isArray(req.extraAudioTracks)
    ? [...req.extraAudioTracks]
        .reverse()
        .find((t) => t && !t.videoHidden && !t.isMissing && (t.filePath || t.path) && fs.existsSync(t.filePath || t.path) && /\.(mp4|mov|mkv|webm|avi|m4v|ts|flv|wmv)$/i.test(String(t.filePath || t.path)))
    : null;
  const extraVidPath = visibleExtraVideo ? (visibleExtraVideo.filePath || visibleExtraVideo.path) : "";
  const extraVidMeta = extraVidPath ? probeMediaQuick(extraVidPath) : null;

  const visualSourcePath = useBg
    ? bgVideoPath
    : extraVidMeta?.hasVideo
      ? extraVidPath
      : !req.mainVideoHidden && mainMeta.hasVideo
        ? mainVideoPath
        : "";
  const visualMeta = visualSourcePath === bgVideoPath ? bgMeta : visualSourcePath === extraVidPath ? extraVidMeta : mainMeta;

  const offsetSec = (Number(req.syncOffsetMs) || 0) / 1000;
  const timedLyrics = normalizeLyricsWithOffset(req.lyricsLines || [], offsetSec);
  const maxLyricEnd = timedLyrics.length > 0 ? Math.max(...timedLyrics.map((l) => l.endTime)) + 2 : 0;
  const totalDuration = Math.max(
    1,
    Number(req.durationSec) || mainMeta.duration || visualMeta?.duration || maxLyricEnd || 180
  );

  // Target resolution (independent of background video resolution so text stays razor-sharp at 2K/4K!)
  const rawCustomW = Number(req.customWidth || req.subtitleStyle?.karamax?.basic?.screenWidth) || 0;
  const rawCustomH = Number(req.customHeight || req.subtitleStyle?.karamax?.basic?.screenHeight) || 0;
  const hasCustomScreen = rawCustomW >= 320 && rawCustomH >= 240;
  const isVertical = hasCustomScreen
    ? rawCustomH > rawCustomW
    : Boolean(req.isVertical !== undefined ? req.isVertical : visualMeta?.height > visualMeta?.width);

  let targetW = isVertical ? 1080 : 1920;
  let targetH = isVertical ? 1920 : 1080;
  const resStr = String(req.resolution || "2K").toUpperCase();
  if (resStr.includes("4K") || resStr.includes("2160")) {
    targetW = isVertical ? 2160 : 3840;
    targetH = isVertical ? 3840 : 2160;
  } else if (resStr.includes("2K") || resStr.includes("1440")) {
    targetW = isVertical ? 1440 : 2560;
    targetH = isVertical ? 2560 : 1440;
  } else if (resStr.includes("720")) {
    targetW = isVertical ? 720 : 1280;
    targetH = isVertical ? 1280 : 720;
  }
  if (hasCustomScreen && rawCustomW > 0 && rawCustomH > 0) {
    const aspect = rawCustomW / rawCustomH;
    const shortEdge = Math.min(targetW, targetH);
    if (aspect >= 1) {
      targetH = Math.round(shortEdge / 2) * 2;
      targetW = Math.round((shortEdge * aspect) / 2) * 2;
    } else {
      targetW = Math.round(shortEdge / 2) * 2;
      targetH = Math.round((shortEdge / aspect) / 2) * 2;
    }
  }

  const fps = Math.max(24, Math.min(60, Math.round(Number(req.fps) || 30)));
  const ratioStr =
    Math.abs(targetW / targetH - 16 / 9) < 0.03
      ? "16:9"
      : Math.abs(targetW / targetH - 9 / 16) < 0.03
        ? "9:16"
        : Math.abs(targetW / targetH - 1) < 0.03
          ? "1:1"
          : "original";

  const baseTitle = String(req.draftName || req.outputFileName || req.songTitle || (mainVideoPath ? path.basename(mainVideoPath, path.extname(mainVideoPath)) : "KaraStudio_CapCut"))
    .replace(/^\d+[\s._-]+/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const draftName = resolveUniqueDraftName(draftRoot, baseTitle);
  const draftDir = path.join(draftRoot, draftName);
  const resDir = path.join(draftDir, "Resources");

  ctx.onProgress?.(4, `Đang khởi tạo dự án CapCut "${draftName}"...`);
  for (const sub of ["Resources", "Timelines", "common_attachment", "matting", "adjust_mask", "qr_upload", "smart_crop", "subdraft"]) {
    fs.mkdirSync(path.join(draftDir, sub), { recursive: true });
  }

  let completedOk = false;
  try {
    // Resolve project fonts
    const extraFontFiles = [];
    if (typeof ctx.resolveFontFiles === "function") {
      const wanted = new Set();
      if (req.subtitleStyle?.font) wanted.add(String(req.subtitleStyle.font));
      if (req.subtitleStyle?.karamax?.subtitle?.phonetic?.fontFamily) {
        wanted.add(String(req.subtitleStyle.karamax.subtitle.phonetic.fontFamily));
      }
      for (const fam of wanted) {
        for (const fp of ctx.resolveFontFiles(fam) || []) {
          if (!extraFontFiles.includes(fp)) extraFontFiles.push(fp);
        }
      }
    }

    // 1. Render self-contained audio mix (Beat / Original / Extra tracks) into Resources/
    ctx.onProgress?.(8, "Đang đóng gói âm thanh Beat / Bản trộn cho CapCut...");
    const outAudioPath = path.join(resDir, "audio_mix.m4a");
    const audioResult = await renderMixAudioForCapCut(req, ctx, {
      totalDuration,
      videoHasAudio: mainMeta.hasAudio,
      outAudioPath
    });

    // 2. Render Sparse Alpha segments (if smart_alpha_qtrle or smart_alpha_prores)
    const renderedSegs = [];
    let activeSecTotal = 0;
    let skippedSecTotal = 0;
    if (mode !== "native_text") {
      const style = req.subtitleStyle || {};
      const sparseSegs = computeSparseSegments(timedLyrics, style, totalDuration, fps);
      activeSecTotal = sparseSegs.reduce((acc, s) => acc + s.durSec, 0);
      skippedSecTotal = Math.max(0, totalDuration - activeSecTotal);
      const leadPad = Math.max(4, Number(style.countdownLeadTime) || 3.5) + 2.5;
      const codecMode = mode === "smart_alpha_prores" ? "prores" : "qtrle";
      const wmImg = style?.karamax?.decoration?.watermarkImagePath || style?.watermarkImagePath || null;
      const introLogoImg = style?.karamax?.decoration?.introCard?.logoImagePath || wmImg;
      const sigImg = style?.karamax?.signal?.customImagePath || style?.signalCustomImagePath || null;

      let doneFramesAcc = 0;
      const allActiveFrames = Math.max(1, sparseSegs.reduce((acc, s) => acc + s.totalFrames, 0));
      const effectiveWmPath = wmImg && fs.existsSync(wmImg) && style?.watermarkPosition !== "none" ? wmImg : null;
      const effectiveIntroLogoPath = introLogoImg && fs.existsSync(introLogoImg) ? introLogoImg : null;
      const effectiveSigImgPath = sigImg && fs.existsSync(sigImg) ? sigImg : null;
      const resolvedStyle = req.resolvedStyle || {
        basic: style?.karamax?.basic || {},
        decoration: style?.karamax?.decoration || style?.decoration || {},
        subtitle: style?.karamax?.subtitle || {},
        effects: style?.karamax?.effects || {}
      };
      const skiaRuntime = await getSkiaRuntime(ctx.projectRoot || APP_ROOT_FALLBACK);
      const sharedLyricBand = resolveCapCutBandGeometry({
        runtime: skiaRuntime,
        width: targetW,
        height: targetH,
        isVertical,
        skiaStyle: buildCapCutSkiaStyle(style, 2, baseTitle),
        resolvedStyle,
        timedLines: timedLyrics,
        durationSec: totalDuration,
        hasWatermarkImg: Boolean(effectiveWmPath)
      });
      const poolState = { current: null };

      try {
        for (const seg of sparseSegs) {
          if (ctx.isJobCancelled?.()) {
            const cErr = new Error("Export CapCut đã bị hủy.");
            cErr.code = "EXPORT_CANCELLED";
            throw cErr;
          }
          const fname = `karaoke_seg${String(seg.index).padStart(2, "0")}_${fmtMmSs(seg.startSec)}_${fmtMmSs(seg.endSec)}.mov`;
          const outMov = path.join(resDir, fname);
          const segLines = shiftLyricsForSegment(timedLyrics, seg.startSec, seg.endSec, leadPad);
          const skiaStyle = buildCapCutSkiaStyle(style, seg.index, baseTitle);
          // Always keep segment 1 full-frame when Intro Card is toggled on so shifted intro timing can never clip;
          // segments 2..N drop straight to the shared tight subtitle band and reuse one worker pool.
          const segBand = seg.index === 1 && skiaStyle.showIntroCard
            ? { bandY: 0, bandW: targetW, bandH: targetH, transformY: 0 }
            : sharedLyricBand;
          const segSize = await renderSparseAlphaSegment({
            projectRoot: ctx.projectRoot || APP_ROOT_FALLBACK,
            extraFontFiles,
            seg,
            segLines,
            skiaStyle,
            width: segBand.bandW,
            height: targetH,
            bandY: segBand.bandY,
            bandH: segBand.bandH,
            fps,
            isVertical,
            codecMode,
            outMovPath: outMov,
            watermarkImagePath: effectiveWmPath,
            introLogoImagePath: effectiveIntroLogoPath,
            signalCustomImagePath: effectiveSigImgPath,
            poolState,
            registerProcess: ctx.registerProcess,
            jobId: req.jobId,
            onSegProgress: (frac) => {
              const overall = (doneFramesAcc + frac * seg.totalFrames) / allActiveFrames;
              const pct = Math.min(93, Math.max(12, Math.round(12 + overall * 80)));
              ctx.onProgress?.(
                pct,
                `Đang xuất Alpha ${targetW >= 3800 ? "4K" : targetW >= 2500 ? "2K" : "1080p"} (đoạn ${seg.index}/${sparseSegs.length} · ${pct}%)...`
              );
            }
          });
          doneFramesAcc += seg.totalFrames;
          renderedSegs.push({
            ...seg,
            fileName: fname,
            filePath: outMov,
            sizeBytes: segSize,
            bandW: segBand.bandW,
            bandY: segBand.bandY,
            bandH: segBand.bandH,
            transformY: segBand.transformY
          });
        }
      } finally {
        poolState.current?.close();
        poolState.current = null;
      }
    }

    // 3. Build CapCut 9.9.0 draft JSON files
    ctx.onProgress?.(95, "Đang tạo cấu trúc Timeline CapCut...");
    const versionInfo = detectLocalCapCutVersion(draftRoot);
    const fullDurUs = secToUs(totalDuration);
    const dc = createDraftContentBlueprint({
      draftName,
      width: targetW,
      height: targetH,
      fps,
      durationUs: fullDurUs,
      ratioStr,
      versionInfo
    });

    const metaMaterials = [];
    const hasVisualTrack = Boolean(visualSourcePath && visualMeta?.hasVideo);
    if (hasVisualTrack) {
      const vSrcDurUs = secToUs(visualMeta.duration || totalDuration);
      const vTargetDurUs = Math.min(fullDurUs, vSrcDurUs || fullDurUs);
      const v1Seg = makeVideoMaterialAndSegment(dc, {
        filePath: visualSourcePath,
        fileName: path.basename(visualSourcePath),
        width: visualMeta.width || 1920,
        height: visualMeta.height || 1080,
        sourceDurUs: vSrcDurUs || fullDurUs,
        targetStartUs: 0,
        targetDurUs: vTargetDurUs,
        volume: audioResult ? 0 : 1,
        hasAudio: Boolean(visualMeta.hasAudio),
        renderIndex: 0,
        trackRenderIndex: 0
      });
      dc.tracks.push({ id: uuidUpper(), type: "video", segments: [v1Seg], flag: 0, attribute: 0, name: "", is_default_name: true });
      metaMaterials.push({
        filePath: visualSourcePath,
        fileName: path.basename(visualSourcePath),
        durUs: vSrcDurUs || fullDurUs,
        width: visualMeta.width || 1920,
        height: visualMeta.height || 1080,
        metetype: "video"
      });
    }

    if (mode !== "native_text" && renderedSegs.length > 0) {
      const isOverlay = hasVisualTrack;
      const v2Segs = renderedSegs.map((s) =>
        makeVideoMaterialAndSegment(dc, {
          filePath: s.filePath,
          fileName: s.fileName,
          width: s.bandW || targetW,
          height: s.bandH || targetH,
          sourceDurUs: secToUs(s.durSec),
          targetStartUs: secToUs(s.startSec),
          targetDurUs: secToUs(s.durSec),
          volume: 0,
          hasAudio: false,
          renderIndex: isOverlay ? 1 : 0,
          trackRenderIndex: isOverlay ? 1 : 0,
          transformY: s.transformY || 0
        })
      );
      dc.tracks.push({
        id: uuidUpper(),
        type: "video",
        segments: v2Segs,
        flag: isOverlay ? 2 : 0,
        attribute: 0,
        name: "",
        is_default_name: true
      });
      for (const s of renderedSegs) {
        metaMaterials.push({
          filePath: s.filePath,
          fileName: s.fileName,
          durUs: secToUs(s.durSec),
          width: s.bandW || targetW,
          height: s.bandH || targetH,
          metetype: "video"
        });
      }
    }

    if (audioResult && fs.existsSync(audioResult)) {
      const audioLabel = req.activeAudioTrack === "original" ? "Âm thanh gốc" : "Nhạc nền Beat Karaoke";
      addAudioTrack(dc, { filePath: audioResult, fileName: audioLabel, durUs: fullDurUs, volume: 1 });
      metaMaterials.push({
        filePath: audioResult,
        fileName: audioLabel,
        durUs: fullDurUs,
        width: 0,
        height: 0,
        metetype: "music"
      });
    }

    if (mode === "native_text") {
      addNativeTextTracks(dc, timedLyrics, totalDuration);
    }

    // Generate draft_cover.jpg (real frame with karaoke overlay if available!)
    const coverPath = path.join(draftDir, "draft_cover.jpg");
    try {
      const sampleTimeSec = timedLyrics.length > 0
        ? Math.min(totalDuration - 0.5, Math.max(0.5, (Number(timedLyrics[0].startTime) + Number(timedLyrics[0].endTime)) * 0.5))
        : Math.min(5, totalDuration * 0.3);
      if (hasVisualTrack && renderedSegs.length > 0 && sampleTimeSec >= renderedSegs[0].startSec && sampleTimeSec <= renderedSegs[0].endSec) {
        const seg0 = renderedSegs[0];
        const ovOff = Math.max(0, sampleTimeSec - seg0.startSec);
        const fitScale = Math.min(1280 / targetW, 720 / targetH);
        const canvasDrawW = Math.max(2, Math.round((targetW * fitScale) / 2) * 2);
        const canvasDrawH = Math.max(2, Math.round((targetH * fitScale) / 2) * 2);
        const canvasOffX = Math.round((1280 - canvasDrawW) / 2);
        const canvasOffY = Math.round((720 - canvasDrawH) / 2);
        const bandDrawH = Math.max(2, Math.round(((seg0.bandH || targetH) * fitScale) / 2) * 2);
        const bandDrawY = canvasOffY + Math.round((seg0.bandY || 0) * fitScale);
        spawnSync("ffmpeg", [
          "-y", "-hide_banner", "-v", "error",
          "-ss", sampleTimeSec.toFixed(3), "-i", visualSourcePath,
          "-ss", ovOff.toFixed(3), "-i", seg0.filePath,
          "-filter_complex", `[0:v]scale=${canvasDrawW}:${canvasDrawH}:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2[bg];[1:v]scale=${canvasDrawW}:${bandDrawH}:flags=fast_bilinear[ov];[bg][ov]overlay=${canvasOffX}:${bandDrawY}:shortest=1[v]`,
          "-map", "[v]", "-frames:v", "1", "-q:v", "3",
          coverPath
        ], { windowsHide: true, timeout: 10000 });
      } else if (hasVisualTrack) {
        spawnSync("ffmpeg", [
          "-y", "-hide_banner", "-v", "error",
          "-ss", sampleTimeSec.toFixed(3), "-i", visualSourcePath,
          "-vf", "scale=1280:720:force_original_aspect_ratio=decrease",
          "-frames:v", "1", "-q:v", "3",
          coverPath
        ], { windowsHide: true, timeout: 8000 });
      } else if (renderedSegs.length > 0) {
        const ovOff = Math.max(0, Math.min(renderedSegs[0].durSec * 0.5, sampleTimeSec - renderedSegs[0].startSec));
        spawnSync("ffmpeg", [
          "-y", "-hide_banner", "-v", "error",
          "-ss", ovOff.toFixed(3), "-i", renderedSegs[0].filePath,
          "-vf", "scale=1280:720:force_original_aspect_ratio=decrease",
          "-frames:v", "1", "-q:v", "3",
          coverPath
        ], { windowsHide: true, timeout: 8000 });
      }
    } catch {
      // cover optional
    }

    // Write draft_content.json (+ Timelines/project.json + Timelines/<id>/draft_content.json)
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const nowUs = nowMs * 1000;
    const tlSubDir = path.join(draftDir, "Timelines", dc.id);
    fs.mkdirSync(path.join(tlSubDir, "attachment"), { recursive: true });
    fs.mkdirSync(path.join(tlSubDir, "common_attachment"), { recursive: true });

    writeJsonAtomic(path.join(draftDir, "draft_content.json"), dc);
    writeJsonAtomic(path.join(draftDir, "draft_content.json.bak"), dc);
    writeJsonAtomic(path.join(tlSubDir, "draft_content.json"), dc);
    writeJsonAtomic(path.join(tlSubDir, "draft_content.json.bak"), dc);

    const tlProject = {
      config: { color_space: -1, hdr_vivid: false, mixed_track_mode_on: false, render_index_track_mode_on: false, use_float_render: false },
      create_time: nowUs,
      id: uuidUpper(),
      main_timeline_id: dc.id,
      timelines: [{ create_time: nowUs, id: dc.id, is_marked_delete: false, name: "Dòng thời gian 01", update_time: nowUs }],
      update_time: nowUs,
      version: 0
    };
    writeJsonAtomic(path.join(draftDir, "Timelines", "project.json"), tlProject);
    writeJsonAtomic(path.join(draftDir, "Timelines", "project.json.bak"), tlProject);
    writeJsonAtomic(path.join(draftDir, "timeline_layout.json"), {
      dockItems: [{ dockIndex: 0, ratio: 1, timelineIds: [dc.id], timelineNames: ["Dòng thời gian 01"] }],
      layoutOrientation: 1
    });
    writeJsonAtomic(path.join(draftDir, "draft_agency_config.json"), {
      is_auto_agency_enabled: false,
      is_auto_agency_popup: false,
      is_single_agency_mode: false,
      marterials: null,
      use_converter: false,
      video_resolution: 720
    });
    fs.writeFileSync(path.join(draftDir, "draft_biz_config.json"), "", "utf8");
    fs.writeFileSync(
      path.join(draftDir, "draft_settings"),
      `[General]\r\ndraft_create_time=${nowSec}\r\ndraft_last_edit_time=${nowSec}\r\nreal_edit_seconds=10\r\nreal_edit_keys=1\r\n`,
      "utf8"
    );

    const draftMetaId = uuidUpper();
    const foldPathSlash = toSlash(draftDir);
    let totalSizeBytes = 0;
    const matEntries = [];
    const virtualLinks = [];
    for (const m of metaMaterials) {
      const mid = uuidLower();
      try { totalSizeBytes += fs.statSync(m.filePath).size; } catch {}
      matEntries.push({
        ai_group_type: "",
        create_time: nowSec,
        duration: m.durUs,
        enter_from: 0,
        extra_info: m.fileName,
        file_Path: toSlash(m.filePath),
        height: m.height || 0,
        id: mid,
        import_time: nowSec,
        import_time_ms: nowUs,
        item_source: 1,
        material_color_tag: "",
        md5: "",
        metetype: m.metetype,
        roughcut_time_range: { duration: m.durUs, start: 0 },
        sub_time_range: { duration: -1, start: -1 },
        type: 0,
        width: m.width || 0
      });
      virtualLinks.push({ child_id: mid, parent_id: "" });
    }

    writeJsonAtomic(path.join(draftDir, "draft_meta_info.json"), {
      cloud_draft_cover: false,
      cloud_draft_sync: false,
      cloud_package_completed_time: "",
      draft_cloud_capcut_purchase_info: "",
      draft_cloud_last_action_download: false,
      draft_cloud_package_type: "",
      draft_cloud_purchase_info: "",
      draft_cloud_template_id: "",
      draft_cloud_tutorial_info: "",
      draft_cloud_videocut_purchase_info: "",
      draft_cover: "draft_cover.jpg",
      draft_deeplink_url: "",
      draft_enterprise_info: { draft_enterprise_extra: "", draft_enterprise_id: "", draft_enterprise_name: "", enterprise_material: [] },
      draft_fold_path: foldPathSlash,
      draft_has_unfinished_aigc_video_effect: false,
      draft_id: draftMetaId,
      draft_is_ae_produce: false,
      draft_is_ai_packaging_used: false,
      draft_is_ai_shorts: false,
      draft_is_ai_translate: false,
      draft_is_article_video_draft: false,
      draft_is_cloud_temp_draft: false,
      draft_is_from_deeplink: "false",
      draft_is_infinite_canvas_draft: false,
      draft_is_invisible: false,
      draft_is_pippit_draft: false,
      draft_is_web_article_video: false,
      draft_materials: [
        { type: 0, value: matEntries },
        { type: 1, value: [] },
        { type: 2, value: [] },
        { type: 3, value: [] },
        { type: 6, value: [] },
        { type: 7, value: [] }
      ],
      draft_materials_copied_info: [],
      draft_name: draftName,
      draft_need_rename_folder: false,
      draft_new_version: "",
      draft_removable_storage_device: "",
      draft_root_path: draftRoot,
      draft_segment_extra_info: [],
      draft_timeline_materials_size_: totalSizeBytes,
      draft_type: "",
      draft_web_article_video_enter_from: "",
      pippit_avatar_url: "",
      pippit_extra_info: "",
      pippit_id: "",
      pippit_user_name: "",
      tm_draft_cloud_completed: "",
      tm_draft_cloud_entry_id: -1,
      tm_draft_cloud_modified: 0,
      tm_draft_cloud_parent_entry_id: -1,
      tm_draft_cloud_space_id: -1,
      tm_draft_cloud_user_id: -1,
      tm_draft_create: nowUs,
      tm_draft_modified: nowUs,
      tm_draft_removed: 0,
      tm_duration: fullDurUs
    });

    writeJsonAtomic(path.join(draftDir, "draft_virtual_store.json"), {
      draft_materials: [],
      draft_virtual_store: [
        { type: 0, value: [{ creation_time: 0, display_name: "", filter_type: 0, id: "", import_time: 0, import_time_us: 0, material_color_tag: "", sort_sub_type: 0, sort_type: 0, subdraft_filter_type: 0 }] },
        { type: 1, value: virtualLinks },
        { type: 2, value: [] }
      ]
    });

    // 4. Safely register in root_meta_info.json (with rolling backup!)
    const rootMetaPath = path.join(draftRoot, "root_meta_info.json");
    let rootMeta = { all_draft_store: [], draft_ids: 0, root_path: toSlash(draftRoot) };
    if (fs.existsSync(rootMetaPath)) {
      try {
        fs.copyFileSync(rootMetaPath, `${rootMetaPath}.karastudio.bak`);
        rootMeta = JSON.parse(fs.readFileSync(rootMetaPath, "utf8"));
      } catch {
        // fallback cleanly
      }
    }
    if (!Array.isArray(rootMeta.all_draft_store)) rootMeta.all_draft_store = [];
    const normSlashLower = (p) => toSlash(p).replace(/\/+$/, "").toLowerCase();
    const buildRootStoreEntry = ({ foldSlash, metaId, name, sizeBytes, createUs, modUs, durUs }) => ({
      cloud_draft_cover: false,
      cloud_draft_sync: false,
      draft_cloud_last_action_download: false,
      draft_cloud_purchase_info: "",
      draft_cloud_template_id: "",
      draft_cloud_tutorial_info: "",
      draft_cloud_videocut_purchase_info: "",
      draft_cover: `${foldSlash}\\draft_cover.jpg`,
      draft_fold_path: foldSlash,
      draft_id: metaId,
      draft_is_ai_shorts: false,
      draft_is_cloud_temp_draft: false,
      draft_is_infinite_canvas_draft: false,
      draft_is_invisible: false,
      draft_is_pippit_draft: false,
      draft_is_web_article_video: false,
      draft_json_file: `${foldSlash}\\draft_content.json`,
      draft_name: name,
      draft_new_version: "",
      draft_root_path: toSlash(draftRoot),
      draft_timeline_materials_size: sizeBytes,
      draft_type: "",
      draft_web_article_video_enter_from: "",
      pippit_avatar_url: "",
      pippit_extra_info: "",
      pippit_id: "",
      pippit_user_name: "",
      streaming_edit_draft_ready: true,
      tm_draft_cloud_completed: "",
      tm_draft_cloud_entry_id: -1,
      tm_draft_cloud_modified: 0,
      tm_draft_cloud_parent_entry_id: -1,
      tm_draft_cloud_space_id: -1,
      tm_draft_cloud_user_id: -1,
      tm_draft_create: createUs,
      tm_draft_modified: modUs,
      tm_draft_removed: 0,
      tm_duration: durUs
    });
    const curFoldKey = normSlashLower(foldPathSlash);
    rootMeta.all_draft_store = rootMeta.all_draft_store.filter(
      (item) => item && normSlashLower(item.draft_fold_path) !== curFoldKey
    );
    rootMeta.all_draft_store.unshift(
      buildRootStoreEntry({
        foldSlash: foldPathSlash,
        metaId: draftMetaId,
        name: draftName,
        sizeBytes: totalSizeBytes,
        createUs: nowUs,
        modUs: nowUs,
        durUs: fullDurUs
      })
    );
    // Re-register any orphaned draft folders (e.g. exported before CapCut's first-run reset of root_meta_info.json)
    try {
      const knownPaths = new Set(rootMeta.all_draft_store.map((item) => normSlashLower(item?.draft_fold_path)));
      for (const ent of fs.readdirSync(draftRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const sibDir = path.join(draftRoot, ent.name);
        const sibKey = normSlashLower(sibDir);
        if (knownPaths.has(sibKey)) continue;
        const sibContent = path.join(sibDir, "draft_content.json");
        const sibMeta = path.join(sibDir, "draft_meta_info.json");
        if (!fs.existsSync(sibContent) || !fs.existsSync(sibMeta)) continue;
        try {
          const m = JSON.parse(fs.readFileSync(sibMeta, "utf8"));
          const st = fs.statSync(sibMeta);
          const fallbackUs = Math.round(st.mtimeMs * 1000);
          rootMeta.all_draft_store.push(
            buildRootStoreEntry({
              foldSlash: toSlash(sibDir),
              metaId: String(m?.draft_id || uuidUpper()),
              name: String(m?.draft_name || ent.name),
              sizeBytes: Number(m?.draft_timeline_materials_size) || 0,
              createUs: Number(m?.tm_draft_create) || fallbackUs,
              modUs: Number(m?.tm_draft_modified) || fallbackUs,
              durUs: Number(m?.tm_duration) || 0
            })
          );
          knownPaths.add(sibKey);
        } catch {
          // skip unreadable orphan draft
        }
      }
    } catch {
      // non-fatal scan failure
    }
    rootMeta.root_path = toSlash(draftRoot);
    rootMeta.draft_ids = Math.max(Number(rootMeta.draft_ids) || 0, rootMeta.all_draft_store.length - 1) + 1;
    writeJsonAtomic(rootMetaPath, rootMeta);

    completedOk = true;
    const elapsedSec = Number(((Date.now() - tStart) / 1000).toFixed(1));
    const alphaBytes = renderedSegs.reduce((a, s) => a + (s.sizeBytes || 0), 0);
    const totalSizeMB = Number((alphaBytes / (1024 * 1024)).toFixed(1));
    const capcutRunning = isCapCutProcessRunning();
    ctx.onProgress?.(
      100,
      capcutRunning
        ? `Đã xuất sang CapCut: "${draftName}"! Nếu chưa thấy bản nháp, hãy tắt hẳn CapCut PC rồi mở lại.`
        : `Đã xuất sang CapCut: "${draftName}"!`
    );
    return {
      success: true,
      draftName,
      draftDir,
      draftRoot,
      mode,
      width: targetW,
      height: targetH,
      fps,
      segmentsCount: mode === "native_text" ? timedLyrics.length : renderedSegs.length,
      activeSec: Number(activeSecTotal.toFixed(1)),
      skippedSec: Number(skippedSecTotal.toFixed(1)),
      totalSizeMB,
      elapsedSec,
      capcutRunning
    };
  } finally {
    if (!completedOk) {
      try {
        fs.rmSync(draftDir, { recursive: true, force: true });
      } catch {
        // ignore partial cleanup failure
      }
    }
  }
}
