// Karamax Customizable Keymap Engine & Profile Manager
// Stores built-in + unlimited user custom shortcut profiles in localStorage,
// detects conflicts (Swap / Overwrite), supports JSON export/import, and
// remaps physical KeyboardEvents at capture phase before app/addon listeners.

const STORAGE_KEY = "karamax_keymap_profiles_v1";
const SYNTHETIC_EVENTS = new WeakSet();

const SPECIAL_KEY_LABELS = {
  Space: "Space",
  Enter: "Enter",
  Escape: "Esc",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Del",
  Insert: "Ins",
  Home: "Home",
  End: "End",
  PageUp: "PgUp",
  PageDown: "PgDn",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Equal: "+",
  Minus: "-",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`"
};

const MODIFIER_CODES = new Set([
  "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight",
  "AltLeft", "AltRight", "MetaLeft", "MetaRight"
]);

export const KEYMAP_CATEGORIES = [
  { id: "project", col: 0, title: "Dự án & Tệp" },
  { id: "playback", col: 0, title: "Phát nhạc & Kiểm âm" },
  { id: "view", col: 0, title: "Khung nhìn, Màn hình & Timeline" },
  { id: "edit", col: 1, title: "Biên tập Lời & Nhịp" }
];

// Each editable action carries the exact canonical KeyboardEvent payload expected
// by Karamax core (index-BMfrwukX.js), shortcutsAddon.js, and razorToolAddon.js.
export const KEYMAP_ACTIONS = [
  // Dự án & Tệp
  { id: "project.new", cat: "project", desc: "Tạo dự án mới", defaultCombo: "Ctrl+KeyN", defaultEvent: { key: "n", code: "KeyN", ctrlKey: true }, allowInModal: false },
  { id: "project.close", cat: "project", desc: "Đóng tab dự án hiện tại", defaultCombo: "Ctrl+KeyW", defaultEvent: { key: "w", code: "KeyW", ctrlKey: true }, allowInModal: false },
  { id: "project.open", cat: "project", desc: "Nhập Video / Tệp nhạc vào dự án", defaultCombo: "Ctrl+KeyO", defaultEvent: { key: "o", code: "KeyO", ctrlKey: true }, allowInModal: false },
  { id: "project.loadTemplate", cat: "project", desc: "Tải tệp mẫu cấu hình (.kstpl)", defaultCombo: "Ctrl+KeyT", defaultEvent: { key: "t", code: "KeyT", ctrlKey: true }, allowInModal: false },
  { id: "project.save", cat: "project", desc: "Lưu dự án ngay", hint: "Hệ thống vẫn tự động lưu ngầm liên tục", defaultCombo: "Ctrl+KeyS", defaultEvent: { key: "s", code: "KeyS", ctrlKey: true }, allowInModal: false },
  { id: "project.exportKmx", cat: "project", desc: "Xuất nhanh tệp Karamax (.kmx)", hint: "Kéo thả trực tiếp vào Premiere Pro / After Effects", defaultCombo: "Ctrl+Shift+KeyS", defaultEvent: { key: "s", code: "KeyS", ctrlKey: true, shiftKey: true }, allowInModal: false },

  // Phát nhạc & Kiểm âm
  { id: "play.toggle", cat: "playback", desc: "Phát / Tạm dừng", defaultCombo: "Space", defaultEvent: { key: " ", code: "Space" } },
  { id: "play.shuttleRev", cat: "playback", desc: "Tua lùi nhanh", hint: "Nhấn nhiều lần để tăng tốc (-2x / -4x / -8x)", defaultCombo: "KeyJ", defaultEvent: { key: "j", code: "KeyJ" } },
  { id: "play.shuttleStop", cat: "playback", desc: "Dừng tua nhanh & về tốc độ 1.0x", defaultCombo: "KeyK", defaultEvent: { key: "k", code: "KeyK" } },
  { id: "play.shuttleFwd", cat: "playback", desc: "Tua đi nhanh", hint: "Nhấn nhiều lần để tăng tốc (2x / 3x)", defaultCombo: "KeyL", defaultEvent: { key: "l", code: "KeyL" } },
  { id: "play.stepBack", cat: "playback", desc: "Tua lùi -0.25s", hint: "Giữ thêm Shift để tua -1 giây", defaultCombo: "ArrowLeft", defaultEvent: { key: "ArrowLeft", code: "ArrowLeft" }, passShiftVariant: true },
  { id: "play.stepFwd", cat: "playback", desc: "Tua tới +0.25s", hint: "Giữ thêm Shift để tua +1 giây", defaultCombo: "ArrowRight", defaultEvent: { key: "ArrowRight", code: "ArrowRight" }, passShiftVariant: true },
  { id: "play.home", cat: "playback", desc: "Nhảy đầu đọc về đầu bài", defaultCombo: "Home", defaultEvent: { key: "Home", code: "Home" } },
  { id: "play.end", cat: "playback", desc: "Nhảy đầu đọc về cuối bài", defaultCombo: "End", defaultEvent: { key: "End", code: "End" } },
  { id: "play.trackBeat", cat: "playback", desc: "Đổi kênh nghe: Nhạc nền (Beat)", defaultCombo: "Digit1", defaultEvent: { key: "1", code: "Digit1" } },
  { id: "play.trackOrig", cat: "playback", desc: "Đổi kênh nghe: Nhạc gốc", defaultCombo: "Digit2", defaultEvent: { key: "2", code: "Digit2" } },
  { id: "play.trackVocal", cat: "playback", desc: "Đổi kênh nghe: Giọng hát (Vocal)", defaultCombo: "Digit3", defaultEvent: { key: "3", code: "Digit3" } },
  { id: "play.mute", cat: "playback", desc: "Tắt / Bật tiếng loa nghe thử", defaultCombo: "KeyM", defaultEvent: { key: "m", code: "KeyM" } },
  { id: "play.record", cat: "playback", desc: "Bắt đầu Ghi nhịp thủ công (Karamax Record)", defaultCombo: "KeyR", defaultEvent: { key: "r", code: "KeyR" } },

  // Khung nhìn, Màn hình & Timeline
  { id: "view.zoomIn", cat: "view", desc: "Phóng to Timeline nhanh", defaultCombo: "Ctrl+Equal", defaultEvent: { key: "=", code: "Equal", ctrlKey: true } },
  { id: "view.zoomOut", cat: "view", desc: "Thu nhỏ Timeline nhanh", defaultCombo: "Ctrl+Minus", defaultEvent: { key: "-", code: "Minus", ctrlKey: true } },
  { id: "view.zoomFit", cat: "view", desc: "Khung xem trước vừa 100%", defaultCombo: "Ctrl+Digit0", defaultEvent: { key: "0", code: "Digit0", ctrlKey: true } },
  { id: "view.props", cat: "view", desc: "Mở nhanh bảng Thuộc tính", defaultCombo: "F4", defaultEvent: { key: "F4", code: "F4" } },
  { id: "view.fullscreen", cat: "view", desc: "Phóng to màn hình xem trước", defaultCombo: "Ctrl+Shift+KeyF", defaultEvent: { key: "f", code: "KeyF", ctrlKey: true, shiftKey: true } },
  { id: "ref.dragVideo", cat: "view", desc: "Di chuyển vị trí video trên màn hình", hint: "Giữ Shift khóa trục · giữ Alt tắt hít tâm", editable: false, staticKeys: "Kéo chuột trái" },
  { id: "ref.wheelZoom", cat: "view", desc: "Phóng to Timeline / Cuộn ngang mượt", editable: false, staticKeys: "Ctrl / Alt + Cuộn" },
  { id: "ref.dragTimeline", cat: "view", desc: "Dời dây chuyền / Nhân bản câu trên Timeline", editable: false, staticKeys: "Shift / Alt + Kéo" },
  { id: "ref.esc", cat: "view", desc: "Bỏ chọn / Hủy vùng quét / Đóng hộp thoại", editable: false, staticKeys: "Esc" },

  // Biên tập Lời & Nhịp
  { id: "edit.rename", cat: "edit", desc: "Sửa nhanh chữ câu / từ đang chọn", hint: "Hoặc nhấp đúp trực tiếp lên câu / từ", defaultCombo: "F2", defaultEvent: { key: "F2", code: "F2" } },
  { id: "edit.find", cat: "edit", desc: "Tìm kiếm & lọc câu lời theo vai hát", defaultCombo: "Ctrl+KeyF", defaultEvent: { key: "f", code: "KeyF", ctrlKey: true } },
  { id: "edit.undo", cat: "edit", desc: "Hoàn tác (Undo)", defaultCombo: "Ctrl+KeyZ", defaultEvent: { key: "z", code: "KeyZ", ctrlKey: true } },
  { id: "edit.redo", cat: "edit", desc: "Làm lại (Redo)", defaultCombo: "Ctrl+KeyY", defaultEvent: { key: "y", code: "KeyY", ctrlKey: true } },
  { id: "edit.selectAll", cat: "edit", desc: "Chọn toàn bộ câu lời", defaultCombo: "Ctrl+KeyA", defaultEvent: { key: "a", code: "KeyA", ctrlKey: true } },
  { id: "edit.copy", cat: "edit", desc: "Sao chép câu lời đang chọn", defaultCombo: "Ctrl+KeyC", defaultEvent: { key: "c", code: "KeyC", ctrlKey: true } },
  { id: "edit.cut", cat: "edit", desc: "Cắt câu lời đang chọn", defaultCombo: "Ctrl+KeyX", defaultEvent: { key: "x", code: "KeyX", ctrlKey: true } },
  { id: "edit.paste", cat: "edit", desc: "Dán câu lời", defaultCombo: "Ctrl+KeyV", defaultEvent: { key: "v", code: "KeyV", ctrlKey: true } },
  { id: "edit.duplicate", cat: "edit", desc: "Nhân bản câu đang chọn", defaultCombo: "Ctrl+KeyD", defaultEvent: { key: "d", code: "KeyD", ctrlKey: true } },
  { id: "edit.delete", cat: "edit", desc: "Xóa câu / từ đang chọn", defaultCombo: "Delete", defaultEvent: { key: "Delete", code: "Delete" } },
  { id: "edit.addLine", cat: "edit", desc: "Thêm câu mới tại đầu đọc", hint: "Hoặc giữ Ctrl + Click vào vùng trống", defaultCombo: "Ctrl+Enter", defaultEvent: { key: "Enter", code: "Enter", ctrlKey: true } },
  { id: "edit.splitLine", cat: "edit", desc: "Tách câu tại đầu đọc", defaultCombo: "Ctrl+KeyB", defaultEvent: { key: "b", code: "KeyB", ctrlKey: true } },
  { id: "edit.mergeLine", cat: "edit", desc: "Gộp câu đang chọn", defaultCombo: "Ctrl+KeyG", defaultEvent: { key: "g", code: "KeyG", ctrlKey: true } },
  { id: "edit.trimLeft", cat: "edit", desc: "Xóa bên trái tại đầu phát", defaultCombo: "KeyQ", defaultEvent: { key: "q", code: "KeyQ" } },
  { id: "edit.trimRight", cat: "edit", desc: "Xóa bên phải tại đầu phát", defaultCombo: "KeyW", defaultEvent: { key: "w", code: "KeyW" } },
  { id: "edit.razor", cat: "edit", desc: "Dao cắt chữ trên Timeline", defaultCombo: "KeyB", defaultEvent: { key: "b", code: "KeyB" } },
  { id: "edit.selectTool", cat: "edit", desc: "Con trỏ chọn trên Timeline", defaultCombo: "KeyV", defaultEvent: { key: "v", code: "KeyV" } },
  { id: "edit.moveUp", cat: "edit", desc: "Di chuyển thứ tự câu lên", defaultCombo: "Alt+ArrowUp", defaultEvent: { key: "ArrowUp", code: "ArrowUp", altKey: true } },
  { id: "edit.moveDown", cat: "edit", desc: "Di chuyển thứ tự câu xuống", defaultCombo: "Alt+ArrowDown", defaultEvent: { key: "ArrowDown", code: "ArrowDown", altKey: true } },
  { id: "edit.signal", cat: "edit", desc: "Bật / Tắt đèn báo vào nhịp (Signal)", defaultCombo: "KeyS", defaultEvent: { key: "s", code: "KeyS" } },
  { id: "edit.setStart", cat: "edit", desc: "Đặt điểm Bắt đầu câu tại đầu đọc", defaultCombo: "KeyI", defaultEvent: { key: "i", code: "KeyI" } },
  { id: "edit.setEnd", cat: "edit", desc: "Đặt điểm Kết thúc câu tại đầu đọc", defaultCombo: "KeyO", defaultEvent: { key: "o", code: "KeyO" } },
  { id: "edit.durShrink", cat: "edit", desc: "Giảm thời lượng câu (-0.25s)", defaultCombo: "BracketLeft", defaultEvent: { key: "[", code: "BracketLeft" } },
  { id: "edit.durExtend", cat: "edit", desc: "Tăng thời lượng câu (+0.25s)", defaultCombo: "BracketRight", defaultEvent: { key: "]", code: "BracketRight" } },
  { id: "edit.nudgeLeft", cat: "edit", desc: "Dịch nhịp câu / chữ sang trái (-50ms)", hint: "Giữ thêm Shift để dịch -250ms", defaultCombo: "Alt+ArrowLeft", defaultEvent: { key: "ArrowLeft", code: "ArrowLeft", altKey: true }, passShiftVariant: true },
  { id: "edit.nudgeRight", cat: "edit", desc: "Dịch nhịp câu / chữ sang phải (+50ms)", hint: "Giữ thêm Shift để dịch +250ms", defaultCombo: "Alt+ArrowRight", defaultEvent: { key: "ArrowRight", code: "ArrowRight", altKey: true }, passShiftVariant: true },
  { id: "edit.fillGaps", cat: "edit", desc: "Lấp khe chữ", hint: "Giữ thêm Shift để áp dụng cho toàn bài", defaultCombo: "Ctrl+KeyL", defaultEvent: { key: "l", code: "KeyL", ctrlKey: true }, passShiftVariant: true },
  { id: "edit.distribute", cat: "edit", desc: "Chia đều nhịp chữ", hint: "Giữ thêm Shift để áp dụng cho toàn bài", defaultCombo: "Ctrl+KeyE", defaultEvent: { key: "e", code: "KeyE", ctrlKey: true }, passShiftVariant: true }
];

const ACTION_BY_ID = new Map(KEYMAP_ACTIONS.map((a) => [a.id, a]));

export const BUILTIN_PROFILES = [
  {
    id: "builtin_karamax",
    name: "Karamax Mặc định",
    builtin: true,
    bindings: {}
  },
  {
    id: "builtin_premiere",
    name: "Premiere / CapCut Pro",
    builtin: true,
    bindings: {
      "edit.razor": "KeyC",
      "edit.splitLine": "Ctrl+KeyK",
      "edit.redo": "Ctrl+Shift+KeyZ"
    }
  }
];

function normalizeCodeToken(code, key) {
  if (code) {
    if (code === "NumpadAdd") return "Equal";
    if (code === "NumpadSubtract") return "Minus";
    if (code === "NumpadEnter") return "Enter";
    if (/^Numpad(\d)$/.test(code)) return `Digit${code.slice(6)}`;
    if (/^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2]))$/.test(code)) return code;
    if (Object.prototype.hasOwnProperty.call(SPECIAL_KEY_LABELS, code)) return code;
  }
  const k = String(key || "");
  if (/^[a-zA-Z]$/.test(k)) return `Key${k.toUpperCase()}`;
  if (/^[0-9]$/.test(k)) return `Digit${k}`;
  if (/^F([1-9]|1[0-2])$/.test(k)) return k;
  if (k === " ") return "Space";
  if (k === "+" || k === "=") return "Equal";
  if (k === "-" || k === "_") return "Minus";
  if (k === "[") return "BracketLeft";
  if (k === "]") return "BracketRight";
  if (Object.prototype.hasOwnProperty.call(SPECIAL_KEY_LABELS, k)) return k;
  return "";
}

export function eventToCombo(ev) {
  if (!ev || MODIFIER_CODES.has(ev.code)) return "";
  const token = normalizeCodeToken(ev.code, ev.key);
  if (!token) return "";
  const parts = [];
  if (ev.ctrlKey || ev.metaKey) parts.push("Ctrl");
  if (ev.altKey) parts.push("Alt");
  if (ev.shiftKey) parts.push("Shift");
  parts.push(token);
  return parts.join("+");
}

export function formatComboParts(combo) {
  if (!combo) return [];
  return String(combo)
    .split("+")
    .filter(Boolean)
    .map((tok) => {
      if (tok === "Ctrl" || tok === "Alt" || tok === "Shift") return tok;
      if (tok.startsWith("Key") && tok.length === 4) return tok.slice(3);
      if (tok.startsWith("Digit") && tok.length === 6) return tok.slice(5);
      return SPECIAL_KEY_LABELS[tok] || tok;
    });
}

export function formatComboDisplay(combo) {
  const parts = formatComboParts(combo);
  return parts.length > 0 ? parts.join(" + ") : "Chưa gán";
}

function sanitizeBindings(raw) {
  const clean = {};
  if (!raw || typeof raw !== "object") return clean;
  for (const [id, val] of Object.entries(raw)) {
    const act = ACTION_BY_ID.get(id);
    if (!act || act.editable === false) continue;
    const str = val === null ? "" : String(val).trim();
    if (str === act.defaultCombo) continue;
    clean[id] = str;
  }
  return clean;
}

class KaramaxKeymapManager {
  constructor() {
    this.activeProfileId = "builtin_karamax";
    this.customProfiles = [];
    this.listeners = new Set();
    this.isRecording = false;
    this.compiled = { activeByCombo: new Map(), blockedDefaults: new Set() };
    this.load();
  }

  load() {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.customProfiles)) {
          this.customProfiles = parsed.customProfiles
            .filter((p) => p && typeof p.id === "string" && typeof p.name === "string")
            .map((p) => ({
              id: p.id.slice(0, 64),
              name: p.name.trim().slice(0, 48) || "Bộ phím tùy chỉnh",
              builtin: false,
              bindings: sanitizeBindings(p.bindings)
            }));
        }
        const candidateId = String(parsed?.activeProfileId || "builtin_karamax");
        if (this.getAllProfiles().some((p) => p.id === candidateId)) {
          this.activeProfileId = candidateId;
        }
      }
    } catch {
      this.customProfiles = [];
      this.activeProfileId = "builtin_karamax";
    }
    this.rebuildIndex();
  }

  save() {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            version: 1,
            activeProfileId: this.activeProfileId,
            customProfiles: this.customProfiles.map((p) => ({
              id: p.id,
              name: p.name,
              bindings: p.bindings
            }))
          })
        );
      }
    } catch {
      // ignore storage quota errors
    }
    this.rebuildIndex();
    for (const fn of this.listeners) {
      try { fn(this.getSnapshot()); } catch {}
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getAllProfiles() {
    return [...BUILTIN_PROFILES, ...this.customProfiles];
  }

  getActiveProfile() {
    return this.getAllProfiles().find((p) => p.id === this.activeProfileId) || BUILTIN_PROFILES[0];
  }

  getSnapshot() {
    return {
      activeProfileId: this.activeProfileId,
      activeProfile: this.getActiveProfile(),
      profiles: this.getAllProfiles()
    };
  }

  getEffectiveCombo(actionId, profile = this.getActiveProfile()) {
    const act = ACTION_BY_ID.get(actionId);
    if (!act || act.editable === false) return "";
    if (profile && Object.prototype.hasOwnProperty.call(profile.bindings, actionId)) {
      return profile.bindings[actionId];
    }
    return act.defaultCombo;
  }

  isCustomized(actionId, profile = this.getActiveProfile()) {
    const act = ACTION_BY_ID.get(actionId);
    if (!act || act.editable === false) return false;
    return this.getEffectiveCombo(actionId, profile) !== act.defaultCombo;
  }

  countCustomized(profile = this.getActiveProfile()) {
    let n = 0;
    for (const act of KEYMAP_ACTIONS) {
      if (act.editable !== false && this.isCustomized(act.id, profile)) n++;
    }
    return n;
  }

  findConflict(combo, excludeActionId, profile = this.getActiveProfile()) {
    if (!combo) return null;
    for (const act of KEYMAP_ACTIONS) {
      if (act.editable === false || act.id === excludeActionId) continue;
      if (this.getEffectiveCombo(act.id, profile) === combo) {
        return act;
      }
    }
    return null;
  }

  selectProfile(profileId) {
    if (!this.getAllProfiles().some((p) => p.id === profileId)) return false;
    this.activeProfileId = profileId;
    this.save();
    return true;
  }

  createProfile(name, { cloneFromId = null } = {}) {
    const cleanName = String(name || "").trim().slice(0, 48) || `Bộ phím tắt #${this.customProfiles.length + 1}`;
    const source = cloneFromId
      ? this.getAllProfiles().find((p) => p.id === cloneFromId)
      : null;
    const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const profile = {
      id,
      name: cleanName,
      builtin: false,
      bindings: source ? { ...source.bindings } : {}
    };
    this.customProfiles.push(profile);
    this.activeProfileId = id;
    this.save();
    return profile;
  }

  renameProfile(profileId, nextName) {
    const target = this.customProfiles.find((p) => p.id === profileId);
    const clean = String(nextName || "").trim().slice(0, 48);
    if (!target || !clean) return false;
    target.name = clean;
    this.save();
    return true;
  }

  deleteProfile(profileId) {
    const idx = this.customProfiles.findIndex((p) => p.id === profileId);
    if (idx < 0) return false;
    this.customProfiles.splice(idx, 1);
    if (this.activeProfileId === profileId) {
      this.activeProfileId = "builtin_karamax";
    }
    this.save();
    return true;
  }

  ensureEditableActiveProfile() {
    const cur = this.getActiveProfile();
    if (!cur.builtin) return { profile: cur, autoForked: false };
    const baseName = `${cur.name} (Tùy chỉnh)`;
    let candidate = baseName;
    let suffix = 2;
    while (this.getAllProfiles().some((p) => p.name.toLowerCase() === candidate.toLowerCase())) {
      candidate = `${baseName} ${suffix++}`;
    }
    const forked = this.createProfile(candidate, { cloneFromId: cur.id });
    return { profile: forked, autoForked: true };
  }

  setBinding(actionId, newCombo, { mode = "overwrite", conflictActionId = null } = {}) {
    const act = ACTION_BY_ID.get(actionId);
    if (!act || act.editable === false) return { ok: false };
    const { profile, autoForked } = this.ensureEditableActiveProfile();
    const prevCombo = this.getEffectiveCombo(actionId, profile);
    const targetConflict = conflictActionId
      ? ACTION_BY_ID.get(conflictActionId)
      : this.findConflict(newCombo, actionId, profile);

    if (targetConflict && newCombo) {
      if (mode === "swap") {
        if (prevCombo === targetConflict.defaultCombo) delete profile.bindings[targetConflict.id];
        else profile.bindings[targetConflict.id] = prevCombo;
      } else {
        profile.bindings[targetConflict.id] = "";
      }
    }

    if (newCombo === act.defaultCombo) delete profile.bindings[actionId];
    else profile.bindings[actionId] = newCombo;

    this.save();
    return { ok: true, autoForked, profile };
  }

  resetAction(actionId) {
    const cur = this.getActiveProfile();
    if (cur.builtin) return false;
    delete cur.bindings[actionId];
    this.save();
    return true;
  }

  resetActiveProfile() {
    const cur = this.getActiveProfile();
    if (cur.builtin) {
      this.activeProfileId = "builtin_karamax";
    } else {
      cur.bindings = {};
    }
    this.save();
    return true;
  }

  exportProfileJson(profileId = this.activeProfileId) {
    const prof = this.getAllProfiles().find((p) => p.id === profileId) || this.getActiveProfile();
    return JSON.stringify(
      {
        format: "karamax_keymap_profile",
        version: 1,
        name: prof.name,
        exportedAt: new Date().toISOString(),
        bindings: prof.bindings
      },
      null,
      2
    );
  }

  importProfileJson(rawJson) {
    const parsed = JSON.parse(String(rawJson || ""));
    if (!parsed || typeof parsed !== "object" || typeof parsed.bindings !== "object") {
      throw new Error("Tệp JSON không đúng định dạng bộ phím tắt Karamax.");
    }
    const baseName = String(parsed.name || "Bộ phím đã nhập").trim().slice(0, 44) || "Bộ phím đã nhập";
    let name = baseName;
    let i = 2;
    while (this.getAllProfiles().some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      name = `${baseName} (${i++})`;
    }
    const prof = this.createProfile(name);
    prof.bindings = sanitizeBindings(parsed.bindings);
    this.save();
    return prof;
  }

  rebuildIndex() {
    const profile = this.getActiveProfile();
    const activeByCombo = new Map();
    const blockedDefaults = new Set();

    for (const act of KEYMAP_ACTIONS) {
      if (act.editable === false) continue;
      const eff = this.getEffectiveCombo(act.id, profile);
      if (eff && eff !== act.defaultCombo) {
        activeByCombo.set(eff, act);
      }
      if (eff !== act.defaultCombo) {
        blockedDefaults.add(act.defaultCombo);
      }
    }
    // If another action now legitimately uses an old default combo, do not block it
    for (const combo of activeByCombo.keys()) {
      blockedDefaults.delete(combo);
    }
    // Also keep any unchanged default action unblocked
    for (const act of KEYMAP_ACTIONS) {
      if (act.editable === false) continue;
      if (this.getEffectiveCombo(act.id, profile) === act.defaultCombo) {
        blockedDefaults.delete(act.defaultCombo);
      }
    }
    this.compiled = { activeByCombo, blockedDefaults };
  }

  handleCaptureKeydown(ev) {
    if (!ev || SYNTHETIC_EVENTS.has(ev) || this.isRecording) return;
    if (this.compiled.activeByCombo.size === 0 && this.compiled.blockedDefaults.size === 0) return;

    const target = ev.target;
    if (target && typeof target === "object") {
      const tag = String(target.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
    }
    // Never interfere with modals or active Tap Record sessions
    if (typeof window !== "undefined" && typeof window.__kmxIsRecordActive === "function" && window.__kmxIsRecordActive()) {
      return;
    }
    if (typeof document !== "undefined" && document.querySelector('[aria-modal="true"], .ks-modal, .kmx-ap-backdrop')) {
      return;
    }
    const combo = eventToCombo(ev);
    if (!combo) return;

    let mappedAction = this.compiled.activeByCombo.get(combo);
    let preserveExtraShift = false;
    if (!mappedAction && ev.shiftKey) {
      const withoutShift = combo.replace(/(^|\+)Shift\+/, "$1");
      const cand = this.compiled.activeByCombo.get(withoutShift);
      if (cand?.passShiftVariant) {
        mappedAction = cand;
        preserveExtraShift = true;
      }
    }

    if (mappedAction) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const def = mappedAction.defaultEvent;
      const synth = new KeyboardEvent("keydown", {
        key: def.key,
        code: def.code,
        ctrlKey: Boolean(def.ctrlKey),
        shiftKey: Boolean(def.shiftKey || preserveExtraShift),
        altKey: Boolean(def.altKey),
        metaKey: false,
        repeat: Boolean(ev.repeat),
        bubbles: true,
        cancelable: true
      });
      SYNTHETIC_EVENTS.add(synth);
      (target && typeof target.dispatchEvent === "function" ? target : window).dispatchEvent(synth);
      return;
    }

    if (this.compiled.blockedDefaults.has(combo)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  }
}

export const keymapManager = new KaramaxKeymapManager();

if (typeof window !== "undefined") {
  window.__kmxKeymapManager = keymapManager;
  window.__kmxHandleKeymapEvent = (ev) => keymapManager.handleCaptureKeydown(ev);
}
