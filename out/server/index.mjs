// server/index.mjs
import cors from "cors";
import crypto8 from "crypto";
import express from "express";
import fs20 from "fs";
import path23 from "path";
import { fileURLToPath as fileURLToPath2 } from "url";
import { createStreamExportRouter } from "./webcodecsMuxer.mjs";

// server/local/accountStore.mjs
import crypto2 from "crypto";
import fs2 from "fs";
import os from "os";
import path2 from "path";

// server/local/secretStore.mjs
import crypto from "crypto";
import fs from "fs";
import path from "path";
var ENC_PREFIX = "enc:v1:";
function getMasterKeyBuffer() {
  const raw = String(process.env.KARASTUDIO_SECRET_KEY || "").trim();
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}
function hasMasterSecretKey() {
  return getMasterKeyBuffer() !== null;
}
function isEncryptedSecret(value) {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}
function encryptSecretValue(plaintext) {
  const str = typeof plaintext === "string" ? plaintext.trim() : "";
  if (!str) return "";
  if (isEncryptedSecret(str)) return str;
  const key = getMasterKeyBuffer();
  if (!key) return str;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(str, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}
function decryptSecretValue(stored) {
  const str = typeof stored === "string" ? stored.trim() : "";
  if (!str) return "";
  if (!isEncryptedSecret(str)) return str;
  const key = getMasterKeyBuffer();
  if (!key) return "";
  try {
    const parts = str.slice(ENC_PREFIX.length).split(":");
    if (parts.length !== 3) return "";
    const iv = Buffer.from(parts[0], "base64");
    const tag = Buffer.from(parts[1], "base64");
    const ciphertext = Buffer.from(parts[2], "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}
function writeFileAtomicUtf8(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const clean = typeof content === "string" && content.charCodeAt(0) === 65279 ? content.slice(1) : content;
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  fs.writeFileSync(tmpPath, clean, "utf8");
  fs.renameSync(tmpPath, targetPath);
}

// server/local/accountStore.mjs
var MAX_CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1e3;
var CLOCK_PERSIST_INTERVAL_MS = 15 * 1e3;
var MAX_AI_RECEIPT_ENTRIES = 80;
function normalizeMediaKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/[\\/]/.test(s)) {
    return path2.basename(s).toLowerCase().replace(/\.(mp4|mov|mkv|webm|wav|flac|mp3|m4a|aac|ogg)$/i, "").trim();
  }
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}
function readOrCreateDeviceSalt(dataRoot) {
  const saltPath = path2.join(dataRoot, ".device_id");
  try {
    if (fs2.existsSync(saltPath)) {
      const existing = fs2.readFileSync(saltPath, "utf8").trim();
      if (/^[a-f0-9]{32,64}$/i.test(existing)) return existing;
    }
  } catch {
  }
  const fresh = crypto2.randomBytes(24).toString("hex");
  try {
    writeFileAtomicUtf8(saltPath, fresh);
  } catch {
  }
  return fresh;
}
function computeDeviceHash(dataRoot) {
  const salt = readOrCreateDeviceSalt(dataRoot);
  const cpus = os.cpus() || [];
  const cpuModel = cpus[0]?.model || "unknown-cpu";
  const gpuFp = String(process.env.KARASTUDIO_GPU_FINGERPRINT || "").trim();
  const raw = [
    os.hostname(),
    os.platform(),
    os.arch(),
    cpuModel,
    gpuFp,
    salt
  ].join("|");
  return crypto2.createHash("sha256").update(raw, "utf8").digest("hex");
}
function createAccountStore({ dataRoot, loadConfig }) {
  const accountPath = path2.join(dataRoot, "account.json");
  const deviceHash = computeDeviceHash(dataRoot);
  const deviceName = `${os.hostname() || "Windows PC"} (${os.platform()})`.slice(0, 80);
  let state = {
    cloudApiUrl: "",
    accessToken: "",
    licenseToken: "",
    ed25519PublicKeyPem: "",
    user: null,
    devices: [],
    maxSeenUtcMs: 0,
    lastSyncAt: 0,
    aiReceipts: {}
  };
  function loadFromDisk() {
    try {
      if (!fs2.existsSync(accountPath)) return;
      const disk = JSON.parse(fs2.readFileSync(accountPath, "utf8"));
      if (!disk || typeof disk !== "object") return;
      const decryptedAccess = decryptSecretValue(String(disk.accessToken || ""));
      const decryptedClockStr = decryptSecretValue(String(disk.maxSeenUtcEnc || ""));
      const parsedClock = Number(decryptedClockStr || disk.maxSeenUtcMs || 0);
      state = {
        cloudApiUrl: String(disk.cloudApiUrl || "").trim(),
        accessToken: decryptedAccess,
        licenseToken: String(disk.licenseToken || "").trim(),
        ed25519PublicKeyPem: String(disk.ed25519PublicKeyPem || "").trim(),
        user: disk.user && typeof disk.user === "object" ? disk.user : null,
        devices: Array.isArray(disk.devices) ? disk.devices : [],
        maxSeenUtcMs: Number.isFinite(parsedClock) && parsedClock > 0 ? parsedClock : 0,
        lastSyncAt: Number(disk.lastSyncAt) || 0,
        aiReceipts: disk.aiReceipts && typeof disk.aiReceipts === "object" ? disk.aiReceipts : {}
      };
    } catch {
    }
  }
  function saveToDisk() {
    const receiptEntries = Object.entries(state.aiReceipts || {});
    if (receiptEntries.length > MAX_AI_RECEIPT_ENTRIES) {
      receiptEntries.sort((a, b) => (Number(b[1]?.recordedAt) || 0) - (Number(a[1]?.recordedAt) || 0));
      state.aiReceipts = Object.fromEntries(receiptEntries.slice(0, MAX_AI_RECEIPT_ENTRIES));
    }
    const payload = {
      version: 1,
      cloudApiUrl: state.cloudApiUrl || "",
      accessToken: state.accessToken ? encryptSecretValue(state.accessToken) : "",
      licenseToken: state.licenseToken || "",
      ed25519PublicKeyPem: state.ed25519PublicKeyPem || "",
      user: state.user || null,
      devices: Array.isArray(state.devices) ? state.devices : [],
      maxSeenUtcEnc: state.maxSeenUtcMs > 0 ? encryptSecretValue(String(state.maxSeenUtcMs)) : "",
      lastSyncAt: state.lastSyncAt || 0,
      aiReceipts: state.aiReceipts || {}
    };
    writeFileAtomicUtf8(accountPath, JSON.stringify(payload, null, 2));
  }
  loadFromDisk();
  function getCloudApiUrl() {
    const envUrl = String(process.env.KARASTUDIO_CLOUD_API_URL || "").trim();
    if (envUrl) return envUrl.replace(/\/+$/, "");
    if (state.cloudApiUrl) return state.cloudApiUrl.replace(/\/+$/, "");
    const cfg = typeof loadConfig === "function" ? loadConfig() : {};
    const cfgUrl = String(cfg?.cloudApiUrl || "").trim();
    if (cfgUrl) return cfgUrl.replace(/\/+$/, "");
    return "http://127.0.0.1:4000";
  }
  function setCloudApiUrl(url) {
    const clean = String(url || "").trim().replace(/\/+$/, "");
    if (clean && !/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(clean)) {
      throw new Error("URL máy chủ không hợp lệ (cần bắt đầu bằng http:// hoặc https://).");
    }
    state.cloudApiUrl = clean;
    saveToDisk();
    return getCloudApiUrl();
  }
  function getEd25519PublicKeyPem() {
    const envPem = String(process.env.KARASTUDIO_LICENSE_PUBLIC_KEY_PEM || "").replace(/\\n/g, "\n").trim();
    if (envPem) return envPem;
    return String(state.ed25519PublicKeyPem || "").trim();
  }
  function setEd25519PublicKeyPem(pem) {
    const clean = String(pem || "").replace(/\\n/g, "\n").trim();
    if (clean && clean !== state.ed25519PublicKeyPem) {
      state.ed25519PublicKeyPem = clean;
      saveToDisk();
    }
  }
  function checkAndAdvanceClock(nowMs = Date.now()) {
    const prev = Number(state.maxSeenUtcMs) || 0;
    if (prev > 0 && nowMs + MAX_CLOCK_ROLLBACK_TOLERANCE_MS < prev) {
      return {
        tampered: true,
        driftMs: prev - nowMs,
        maxSeenUtcMs: prev
      };
    }
    if (nowMs > prev + CLOCK_PERSIST_INTERVAL_MS || prev === 0) {
      state.maxSeenUtcMs = Math.max(prev, nowMs);
      try {
        saveToDisk();
      } catch {
      }
    }
    return {
      tampered: false,
      driftMs: 0,
      maxSeenUtcMs: state.maxSeenUtcMs
    };
  }
  function setSession({ accessToken, user, devices, licenseToken, ed25519PublicKeyPem } = {}) {
    if (typeof accessToken === "string") state.accessToken = accessToken.trim();
    if (user !== void 0) state.user = user;
    if (Array.isArray(devices)) state.devices = devices;
    if (typeof licenseToken === "string") state.licenseToken = licenseToken.trim();
    if (typeof ed25519PublicKeyPem === "string" && ed25519PublicKeyPem.trim()) {
      state.ed25519PublicKeyPem = ed25519PublicKeyPem.replace(/\\n/g, "\n").trim();
    }
    state.lastSyncAt = Date.now();
    if (state.lastSyncAt > state.maxSeenUtcMs) {
      state.maxSeenUtcMs = state.lastSyncAt;
    }
    saveToDisk();
  }
  function clearSession() {
    state.accessToken = "";
    state.licenseToken = "";
    state.user = null;
    state.devices = [];
    state.lastSyncAt = Date.now();
    saveToDisk();
  }
  function recordAiUsage({ vocalsPath = "", videoPath = "", songTitle = "", projectId = "", aiReceipt = "", source = "karamax_ai" } = {}) {
    const keys = [
      projectId ? `proj:${String(projectId).trim()}` : "",
      normalizeMediaKey(vocalsPath) ? `media:${normalizeMediaKey(vocalsPath)}` : "",
      normalizeMediaKey(videoPath) ? `media:${normalizeMediaKey(videoPath)}` : "",
      normalizeMediaKey(songTitle) ? `title:${normalizeMediaKey(songTitle)}` : ""
    ].filter(Boolean);
    if (keys.length === 0) return;
    const entry = {
      usedAiSync: true,
      aiReceipt: String(aiReceipt || ""),
      source: String(source || "karamax_ai"),
      recordedAt: Date.now()
    };
    for (const k of keys) {
      state.aiReceipts[k] = entry;
    }
    try {
      saveToDisk();
    } catch {
    }
  }
  function findAiUsage({ vocalsPath = "", videoPath = "", songTitle = "", projectId = "" } = {}) {
    const keys = [
      projectId ? `proj:${String(projectId).trim()}` : "",
      normalizeMediaKey(vocalsPath) ? `media:${normalizeMediaKey(vocalsPath)}` : "",
      normalizeMediaKey(videoPath) ? `media:${normalizeMediaKey(videoPath)}` : "",
      normalizeMediaKey(songTitle) ? `title:${normalizeMediaKey(songTitle)}` : ""
    ].filter(Boolean);
    for (const k of keys) {
      if (state.aiReceipts && state.aiReceipts[k]) {
        return state.aiReceipts[k];
      }
    }
    return null;
  }
  function clearAiUsage(projectId = "") {
    if (!projectId) return;
    const key = `proj:${String(projectId).trim()}`;
    if (state.aiReceipts && state.aiReceipts[key]) {
      delete state.aiReceipts[key];
      saveToDisk();
    }
  }
  return {
    accountPath,
    getDeviceHash: () => deviceHash,
    getDeviceName: () => deviceName,
    getCloudApiUrl,
    setCloudApiUrl,
    getAccessToken: () => state.accessToken || "",
    getLicenseToken: () => state.licenseToken || "",
    getEd25519PublicKeyPem,
    setEd25519PublicKeyPem,
    getUser: () => state.user || null,
    getDevices: () => Array.isArray(state.devices) ? state.devices : [],
    getLastSyncAt: () => state.lastSyncAt || 0,
    setSession,
    clearSession,
    checkAndAdvanceClock,
    recordAiUsage,
    findAiUsage,
    clearAiUsage,
    setMaxSeenUtcMsForTest: (ms) => {
      state.maxSeenUtcMs = Number(ms) || 0;
      saveToDisk();
    }
  };
}

// shared/vietnameseLyricSplitter.mjs
function exactVietnameseToken(word) {
  return (word || "").toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]/gu, "");
}
function normalizeVietnameseToken(word) {
  return exactVietnameseToken(word).normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/đ/g, "d");
}
var VI_STRONG_CLAUSE_STARTERS = /* @__PURE__ */ new Set([
  "nhưng",
  "mà",
  "nên",
  "vì",
  "khi",
  "nếu",
  "để",
  "rồi",
  "nay",
  "bởi",
  "dù",
  "tuy",
  "hay",
  "hoặc",
  "cùng",
  "giống",
  "như",
  "với",
  "từ",
  "rằng",
  "tại",
  "chỉ",
  "vẫn",
  "còn",
  "chẳng",
  "chả",
  "đừng",
  "hãy",
  "chắc",
  "có",
  "đánh",
  "bận",
  "hy"
]);
var VI_SOFT_STARTERS = /* @__PURE__ */ new Set([
  "và",
  "là",
  "sẽ",
  "đã",
  "đang",
  "trên",
  "dưới",
  "trong",
  "ngoài",
  "giữa",
  "bên",
  "qua",
  "theo",
  "bằng",
  "thật",
  "rất",
  "cứ",
  "mới",
  "vừa",
  "không",
  "chưa",
  "cũng",
  "bao",
  "làm",
  "biết",
  "buông",
  "quay",
  "bước",
  "ôm",
  "giữ",
  "xóa",
  "quên",
  "vết"
]);
var VI_HARD_NO_END = /* @__PURE__ */ new Set([
  // Conjunctions / subordinators
  "và",
  "nhưng",
  "mà",
  "nên",
  "vì",
  "bởi",
  "khi",
  "nếu",
  "để",
  "dù",
  "tuy",
  "hoặc",
  "rằng",
  "hay",
  "thì",
  "dành",
  "sao",
  // Prepositions / relational heads
  "của",
  "cho",
  "với",
  "cùng",
  "từ",
  "trong",
  "trên",
  "dưới",
  "ngoài",
  "giữa",
  "bằng",
  "như",
  "giống",
  "theo",
  "tại",
  "bên",
  "đến",
  "tới",
  "bởi",
  "qua",
  // Quantifiers / determiners / classifiers
  "một",
  "hai",
  "ba",
  "bốn",
  "vài",
  "mấy",
  "những",
  "các",
  "mọi",
  "mỗi",
  "từng",
  "cả",
  "chiếc",
  "cái",
  "nỗi",
  "vết",
  "nhành",
  "giọt",
  "cơn",
  "ánh",
  "bóng",
  "niềm",
  "nét",
  "chút",
  "kẻ",
  "đóa",
  "cánh",
  "tia",
  "ngọn",
  "mảnh",
  "khúc",
  "bản",
  "chuyện",
  "lời",
  // Auxiliaries / adverbs / modals / copulas / verbs that require an immediate object
  "đã",
  "đang",
  "sẽ",
  "vẫn",
  "chỉ",
  "cũng",
  "đều",
  "chẳng",
  "chả",
  "đừng",
  "hãy",
  "phải",
  "cần",
  "muốn",
  "định",
  "bị",
  "được",
  "rất",
  "quá",
  "thật",
  "cứ",
  "vừa",
  "luôn",
  "có",
  "là",
  "đánh",
  "bỏ",
  "trở",
  "buông",
  "cướp",
  "thua",
  "hơn",
  "rồi"
]);
var VI_SOFT_NO_END = /* @__PURE__ */ new Set(["không", "chưa", "còn", "mới", "lại"]);
var NAY_COMPOUND_PREVS = /* @__PURE__ */ new Set(["hôm", "lâu", "đến", "từ", "bấy", "xưa", "trưa", "chiều", "tối", "đêm", "sáng"]);
var VI_SENTENCE_FINALS = /* @__PURE__ */ new Set([
  "à",
  "ơi",
  "thôi",
  "nhé",
  "nhỉ",
  "đâu",
  "đấy",
  "đó",
  "chứ",
  "nữa",
  "nha",
  "ha",
  "hả",
  "vậy",
  "rồi",
  "nào",
  "chăng",
  "sao",
  "nhỉ"
]);
var VI_SUBJECT_PRONOUNS = /* @__PURE__ */ new Set([
  "anh",
  "em",
  "tôi",
  "ta",
  "mình",
  "người",
  "cô",
  "chàng",
  "nàng",
  "họ",
  "chúng"
]);
var VI_PREDICATE_AUX = /* @__PURE__ */ new Set([
  "còn",
  "vẫn",
  "đã",
  "đang",
  "sẽ",
  "cũng",
  "chỉ",
  "phải",
  "muốn",
  "không",
  "chưa",
  "chẳng",
  "chả",
  "cứ",
  "đều",
  "lại",
  "từng",
  "bị",
  "được",
  "nỡ",
  "chắc",
  "nào"
]);
var VI_INSEPARABLE_BIGRAMS = /* @__PURE__ */ new Set([
  "co ay",
  "co ta",
  "anh ay",
  "em ay",
  "nguoi ta",
  "nguoi ay",
  "chung ta",
  "chung minh",
  "doi ta",
  "doi minh",
  "tat ca",
  "moi thu",
  "thu ba",
  "ke toi",
  "nguoi thu",
  "tinh yeu",
  "trai tim",
  "con tim",
  "vet son",
  "vanh moi",
  "doi moi",
  "bo moi",
  "khoe moi",
  "doi mat",
  "anh mat",
  "nuoc mat",
  "giot le",
  "le nhoa",
  "noi dau",
  "noi buon",
  "noi nho",
  "xot xa",
  "dau thuong",
  "thuong dau",
  "ton thuong",
  "vet thuong",
  "ky niem",
  "ky uc",
  "thanh xuan",
  "tuoi tre",
  "hanh phuc",
  "binh yen",
  "co don",
  "le loi",
  "lanh leo",
  "mong mo",
  "giac mo",
  "chiem bao",
  "the gian",
  "nhan gian",
  "cuoc doi",
  "doi nguoi",
  "thoi gian",
  "ngay thang",
  "nam thang",
  "thang nam",
  "hom qua",
  "hom nay",
  "ngay mai",
  "tuong lai",
  "qua khu",
  "bay gio",
  "luc nay",
  "gio day",
  "noi day",
  "noi nay",
  "noi dau",
  "phuong troi",
  "chan troi",
  "bau troi",
  "may troi",
  "anh trang",
  "anh sao",
  "mua roi",
  "gio bay",
  "nhanh hoa",
  "doa hoa",
  "canh hoa",
  "mua thu",
  "mua dong",
  "mua xuan",
  "mua ha",
  "con duong",
  "loi ve",
  "ngo vang",
  "pho cu",
  "ky vat",
  "thiep hong",
  "ao cuoi",
  "nhan cuoi",
  "le duong",
  "loi hua",
  "loi the",
  "loi noi",
  "noi doi",
  "co hoi",
  "ly do",
  "loi lam",
  "sai lam",
  "su that",
  "doi gian",
  "gian doi",
  "doi thay",
  "thay doi",
  "phan boi",
  "bac tinh",
  "vo tinh",
  "chung tinh",
  "si tinh",
  "tinh duyen",
  "duyen phan",
  "so phan",
  "dinh menh",
  "kiep nay",
  "kiep sau",
  "nghin trung",
  "ngan nam",
  "ngan lan",
  "van lan",
  "tram nam",
  "mot doi",
  "ca doi",
  "suot doi",
  "nhan duyen",
  "to duyen",
  "lan hon",
  "man nong",
  "nong nan",
  "diu dang",
  "ngot ngao",
  "dang cay",
  "cay dang",
  "nghen ngao",
  "rung rung",
  "long lanh",
  "lung linh",
  "menh mong",
  "menh mang",
  "mo nhat",
  "phai nhat",
  "nhat nhoa",
  "tan phai",
  "vo tan",
  "tan vo",
  "nat tan",
  "vo nat",
  "ran nut",
  "lac loi",
  "lac buoc",
  "bo vo",
  "choi voi",
  "chenh venh",
  "lenh denh",
  "boi roi",
  "thanh thoi",
  "voi vang",
  "voi va",
  "am tham",
  "lang tham",
  "lang le",
  "lang im",
  "im lang",
  "ngam ngui",
  "boi hoi",
  "xuyen xao",
  "xao xuyen",
  "van vuong",
  "luu luyen",
  "nho nhung",
  "mong nho",
  "nho thuong",
  "thuong nho",
  "yeu thuong",
  "thuong yeu",
  "nuong chieu",
  "chieu chuong",
  "hy sinh",
  "chan thanh",
  "ngay tho",
  "kho dai",
  "dai kho",
  "mu quang",
  "dau don",
  "don dau",
  "dau kho",
  "kho dau",
  "tuyet vong",
  "hy vong",
  "mong cho",
  "cho doi",
  "doi cho",
  "ngong trong",
  "trong ngong",
  "ban tam",
  "quan tam",
  "lo lang",
  "so hai",
  "bang hoang",
  "ngo ngang",
  "lanh lung",
  "hung ho",
  "tho o",
  "vo tam",
  "nhan tam",
  "tan nhan",
  "ngang trai",
  "tro treu",
  "e che",
  "phu phang",
  "be bang",
  "do dang",
  "muon mang",
  "voi the",
  "treu dua",
  "dua gion",
  "chon giau",
  "che giau",
  "bat khoc",
  "cuon trao",
  "tuon trao",
  "bua vay",
  "nhan chim",
  "nang ne",
  "giong bao",
  "nhuong nao",
  "sau cung",
  "khong sao",
  "nhe bang",
  "huyen nao",
  "dien dao",
  "som toi",
  "trang loi",
  "chim dam",
  "dong thuyen",
  "tan the",
  "vet xuoc",
  "chap va",
  "than ngan",
  "tho dai",
  "duyen no",
  "bo lo",
  "cuoi cot",
  "say tinh",
  "nguoi dung",
  "dan vat",
  "ban than",
  "hao gay",
  "chia tay",
  "ky uc",
  "ua ve",
  "ngay do",
  "hon doi",
  "lam loi",
  "thoi gian",
  "han gan",
  "chua lanh",
  "trat nhip",
  "khu hoi",
  "nhoi long",
  "chu re",
  "nua voi",
  "lam dau",
  "be dau",
  "dam sau",
  "vung ve",
  "bao giong",
  "heo may",
  "vut qua",
  "man mua",
  "nu cuoi",
  "tiec nuoi",
  "an tinh",
  "so day",
  "vu quy",
  "sang giau",
  "ke toi",
  "co loi",
  "quay buoc",
  "nhe nhang",
  "con gio",
  "troi xa",
  "ngung nho",
  "phep mau",
  "yen binh",
  "nep minh",
  "sai ten",
  "to hong",
  "sai loi",
  "lech phim",
  "ngoi dan",
  "nguyen uoc",
  "khi xua",
  "ngay xua",
  "hoang phi",
  "viet nhac",
  "lam tho",
  "dung xay",
  "xay dung",
  "ket thuc",
  "bat dau",
  "co gang",
  "xung dang",
  "vo nghia",
  "quay ve",
  "tro ve",
  "quay lai",
  "tro lai",
  "buoc qua",
  "di qua",
  "vuot qua",
  "di mat",
  "danh mat",
  "danh roi",
  "bo roi",
  "bo mac",
  "bo di",
  "ra di",
  "roi di",
  "roi xa",
  "cach xa",
  "chia xa",
  "chia ly",
  "chia tay",
  "buong tay",
  "nam tay",
  "om lay",
  "giu lay",
  "de lai",
  "o lai",
  "dung lai",
  "nhin lai",
  "ngoanh lai",
  "lau di",
  "xoa di",
  "quen di",
  "tan di",
  "bay di",
  "troi di",
  "qua di",
  "cuop di",
  "mang di",
  "di roi",
  "mat roi",
  "ve dau",
  "den dau",
  "o dau",
  "ra sao",
  "the nao",
  "tai sao",
  "vi sao",
  "lam sao",
  "bao lau",
  "bao nhieu",
  "biet bao",
  "nhu vay",
  "nhu the",
  "giong nhu",
  "duong nhu",
  "hinh nhu",
  "tua nhu",
  "khong the",
  "chang the",
  "khong con",
  "chang con",
  "chua tung",
  "chua bao",
  "khong bao",
  "khong nen",
  "nen loi",
  "qua doi",
  "mai mai",
  "mot minh",
  "rieng minh",
  "chinh minh",
  "ben nhau",
  "xa nhau",
  "mat nhau",
  "thuong nhau",
  "yeu nhau",
  "quen nhau",
  "gap nhau",
  "doi nhau",
  "tot hon",
  "nhieu hon",
  "dau hon",
  "buon hon",
  "khoc cuoi",
  "vay thoi",
  "the thoi",
  "the nay",
  "the kia",
  "luc nao",
  "khi nao",
  "noi nao",
  "cung thuong",
  "van thuong",
  "con thuong",
  "chua tin",
  "khong tin",
  "phai thua",
  "phai dau",
  "cuop anh",
  "thua mot",
  "mot nguoi",
  "mot tinh",
  "mot ke",
  "mot nhanh",
  "nhung loi",
  "nhung noi",
  "co hoa",
  "co qua",
  "hoa qua",
  "son tren",
  "loi em",
  "em ve",
  "hom nay",
  "dem nay",
  "toi nay",
  "chieu nay",
  "sang nay",
  "ngay nay",
  "lau nay",
  "den nay",
  "tu nay",
  "bay nay",
  "la ngoc",
  "canh vang",
  "co cay",
  "suy nghi",
  "nong can",
  "thieu nu",
  "luc binh",
  "an phan",
  "co chap",
  "mo loi",
  "ay nay",
  "hen the",
  "khe uoc",
  "hoang phi",
  "bi hai",
  "tha huong",
  "tay trang",
  "duyen kiep",
  "chuyen do",
  "trach than",
  "hong nhan",
  "phan bac",
  "bac nhu",
  "nhu voi",
  "ngan loi",
  "mo rong",
  "so phan",
  "kien chung",
  "cung chung",
  "chan tinh",
  "luyen luu",
  "nu cuoi",
  "nu hon",
  "long em",
  "long anh",
  "qua chung",
  "tam tri",
  "tung tung",
  "thoang say",
  "dua vui",
  "tu minh",
  "nguoi thuong",
  "ong troi",
  "sau nay",
  "nam ay",
  "may den",
  "hoa may",
  "mua giong",
  "uyen uong",
  "le bong",
  "that long",
  "thay long",
  "le rung",
  "hang le",
  "phuong nam",
  "phuong bac",
  "phuong dong",
  "phuong tay",
  "mien nam",
  "mien bac",
  "mien trung",
  "mien tay",
  "viet nam",
  "sai gon",
  "ha noi",
  "cuu long",
  "tay nguyen",
  "que huong",
  "dat nuoc",
  "dong song",
  "nuoc chay",
  "ben song",
  "vo ngua",
  "ngua o",
  "hong hoang",
  "bao giong",
  "ngo dong",
  "ca dao",
  "mai cheo",
  "kieu vang",
  "dong den",
  "day cuong",
  "ngan nam",
  "thuong nho",
  "vang mai",
  "nam nghe",
  "lang nghe"
]);
var VI_ONSETS = [
  "ngh",
  "ng",
  "nh",
  "ch",
  "tr",
  "th",
  "ph",
  "kh",
  "gh",
  "gi",
  "qu",
  "b",
  "c",
  "d",
  "g",
  "h",
  "k",
  "l",
  "m",
  "n",
  "p",
  "r",
  "s",
  "t",
  "v",
  "x"
];
function splitOnsetRhyme(norm) {
  for (const on of VI_ONSETS) {
    if (norm.startsWith(on) && norm.length > on.length) {
      return { onset: on, rhyme: norm.slice(on.length) };
    }
  }
  return { onset: "", rhyme: norm };
}
function looksLikeVietnameseReduplicative(aExact, bExact, aNorm, bNorm) {
  if (!aNorm || !bNorm || aNorm.length < 2 || bNorm.length < 2) return false;
  if (VI_SUBJECT_PRONOUNS.has(aExact) && aExact === bExact) return false;
  if (aExact === bExact) return true;
  const pa = splitOnsetRhyme(aNorm);
  const pb = splitOnsetRhyme(bNorm);
  if (pa.rhyme.length >= 2 && pa.rhyme === pb.rhyme) return true;
  if (pa.onset.length >= 2 && pa.onset === pb.onset) return true;
  return false;
}
function scoreVietnameseBreakBoundary(tokens, cut) {
  if (cut <= 0 || cut >= tokens.length) return -100;
  const prevRaw = tokens[cut - 1].text.trim();
  const nextRaw = tokens[cut].text.trim();
  const prevExact = exactVietnameseToken(prevRaw);
  const nextExact = exactVietnameseToken(nextRaw);
  const prev2Exact = cut >= 2 ? exactVietnameseToken(tokens[cut - 2].text) : "";
  const next2Exact = cut + 1 < tokens.length ? exactVietnameseToken(tokens[cut + 1].text) : "";
  const prevNorm = normalizeVietnameseToken(prevRaw);
  const nextNorm = normalizeVietnameseToken(nextRaw);
  const prev2Norm = cut >= 2 ? normalizeVietnameseToken(tokens[cut - 2].text) : "";
  const next2Norm = cut + 1 < tokens.length ? normalizeVietnameseToken(tokens[cut + 1].text) : "";
  let score = 0;
  const prevEnd = tokens[cut - 1].endTime;
  const nextStart = tokens[cut].startTime;
  if (typeof prevEnd === "number" && typeof nextStart === "number" && prevEnd > 0 && nextStart > prevEnd) {
    const gapSec = nextStart - prevEnd;
    if (gapSec >= 0.06) {
      score += Math.min(9.5, gapSec * 10);
    }
  }
  const isTrailingParentheticalAdlib = nextRaw.startsWith("(") && tokens.length - cut <= 3 && tokens[tokens.length - 1].text.endsWith(")");
  if (isTrailingParentheticalAdlib) {
    score -= 12;
  } else if (/[,;.?!…—–]$/.test(prevRaw)) {
    score += 7.5;
  }
  const nextFirstChar = nextRaw.replace(/^[^\p{L}]+/u, "").charAt(0);
  const nextIsTitleCase = Boolean(nextFirstChar) && nextFirstChar === nextFirstChar.toLocaleUpperCase("vi-VN") && nextFirstChar !== nextFirstChar.toLocaleLowerCase("vi-VN") && nextRaw !== nextRaw.toLocaleUpperCase("vi-VN");
  const prevFirstChar = prevRaw.replace(/^[^\p{L}]+/u, "").charAt(0);
  const prevIsLower = Boolean(prevFirstChar) && prevFirstChar === prevFirstChar.toLocaleLowerCase("vi-VN");
  const bigram = `${prevNorm} ${nextNorm}`;
  const isProperNounModifier = prevNorm === "phuong" || prevNorm === "mien" || prevNorm === "xu" || prevNorm === "dat" || prevNorm === "troi" || prevNorm === "song" || prevNorm === "bien" || prevNorm === "nui" || prevNorm === "pho" || prevNorm === "thanh" || prevNorm === "tinh" || prevNorm === "lang" || prevNorm === "ben" || prevNorm === "cau";
  if (nextIsTitleCase && prevIsLower && cut >= 3 && !VI_INSEPARABLE_BIGRAMS.has(bigram) && !isProperNounModifier) {
    score += 9;
  }
  if (prevExact === nextExact && VI_SUBJECT_PRONOUNS.has(prevExact)) {
    score += 6.5;
  }
  if (VI_SENTENCE_FINALS.has(prevExact)) {
    score += prevExact === "rồi" && cut === 1 ? -4 : 5.5;
  }
  if (VI_SENTENCE_FINALS.has(nextExact) && nextExact !== "rồi" && nextExact !== "sao") {
    score -= 6.5;
  }
  if (VI_INSEPARABLE_BIGRAMS.has(bigram)) {
    score -= 8;
  }
  if (prev2Norm === "nguoi" && prevNorm === "thu" && nextNorm === "ba" || prevNorm === "nguoi" && nextNorm === "thu" && next2Norm === "ba" || prev2Norm === "khong" && prevNorm === "nen" && nextNorm === "loi" || prevNorm === "khong" && nextNorm === "nen" && next2Norm === "loi" || prev2Norm === "khong" && prevNorm === "bao" && nextNorm === "gio" || prevNorm === "khong" && nextNorm === "bao" && next2Norm === "gio" || prev2Norm === "chua" && prevNorm === "bao" && nextNorm === "gio" || prevNorm === "chua" && nextNorm === "bao" && next2Norm === "gio" || prev2Norm === "la" && prevNorm === "ngoc" && nextNorm === "canh" || prevNorm === "ngoc" && nextNorm === "canh" && next2Norm === "vang" || prev2Norm === "phan" && prevNorm === "bac" && nextNorm === "nhu" || prevNorm === "bac" && nextNorm === "nhu" && next2Norm === "voi" || prev2Norm === "lo" && prevNorm === "mot" && nextNorm === "chuyen" || prevNorm === "mot" && nextNorm === "chuyen" && next2Norm === "do" || prev2Norm === "suy" && prevNorm === "nghi" && nextNorm === "nong" || prevNorm === "nghi" && nextNorm === "nong" && next2Norm === "can") {
    score -= 8.5;
  }
  if (looksLikeVietnameseReduplicative(prevExact, nextExact, prevNorm, nextNorm)) {
    score -= 4.5;
  }
  if (prev2Exact && prev2Exact === nextExact && (prev2Exact === "có" || prev2Exact === "đã" || prev2Exact === "chữ" || prev2Exact === "không" || prev2Exact === "tự")) {
    score -= 8;
  }
  const isCompletedTung = prevExact === "từng" && (prev2Exact === "chưa" || prev2Exact === "đã");
  if (prevExact === "nay" && !NAY_COMPOUND_PREVS.has(prev2Exact)) {
    score -= 6.5;
  } else if (isCompletedTung) {
    score += 2.5;
  } else if (VI_HARD_NO_END.has(prevExact) && !(prevExact === "rồi" && cut >= 3)) {
    score -= 6.5;
  } else if (VI_SOFT_NO_END.has(prevExact)) {
    score -= 3;
  }
  if (VI_SUBJECT_PRONOUNS.has(prevExact) && VI_PREDICATE_AUX.has(nextExact)) {
    score -= 4;
  }
  if (nextExact === "nay" && !NAY_COMPOUND_PREVS.has(prevExact)) {
    score += 4.5;
  } else if (VI_STRONG_CLAUSE_STARTERS.has(nextExact)) {
    score += 3.8;
  } else if (VI_SOFT_STARTERS.has(nextExact)) {
    score += 1.6;
  }
  if (nextExact === "cô" && (next2Exact === "ấy" || next2Exact === "ta") || nextExact === "anh" && next2Exact === "ấy" || nextExact === "người" && (next2Exact === "ấy" || next2Exact === "ta") || nextExact === "chúng" && (next2Exact === "ta" || next2Exact === "mình")) {
    if (!VI_HARD_NO_END.has(prevExact)) {
      score += 4.2;
    }
  } else if (VI_SUBJECT_PRONOUNS.has(nextExact) && !VI_HARD_NO_END.has(prevExact)) {
    if (prevExact === "từng" || prevExact === "rồi" || prevExact === "xong" || prevExact === "hết" || prevExact === "xây" || prevExact === "về" || prevExact === "đi" || prevExact === "nói" || prevExact === "rơi") {
      score += 3.4;
    }
  }
  if ((prevExact === "đi" || prevExact === "lại" || prevExact === "về") && !VI_INSEPARABLE_BIGRAMS.has(bigram)) {
    score += 2.2;
  }
  return score;
}
function computeSemanticSplitRanges(tokens, maxWords = 7) {
  const n = tokens.length;
  const limit = Math.max(3, Math.floor(maxWords));
  if (n === 0) return [];
  if (n <= limit) return [[0, n]];
  const minLines = Math.ceil(n / limit);
  const idealLen = n / minLines;
  const boundaryScore = new Array(n).fill(0);
  for (let cut = 1; cut < n; cut++) {
    boundaryScore[cut] = scoreVietnameseBreakBoundary(tokens, cut);
  }
  const solveForLineCount = (numLines) => {
    const NEG_INF = -1e9;
    const dp = Array.from(
      { length: numLines + 1 },
      () => new Array(n + 1).fill(NEG_INF)
    );
    const parent = Array.from(
      { length: numLines + 1 },
      () => new Array(n + 1).fill(-1)
    );
    dp[0][0] = 0;
    const targetLen = n / numLines;
    for (let k = 1; k <= numLines; k++) {
      const minPos = k;
      const maxPos = Math.min(n, k * limit);
      for (let end = minPos; end <= maxPos; end++) {
        const startMin = Math.max(k - 1, end - limit);
        const startMax = end - 1;
        for (let start = startMin; start <= startMax; start++) {
          if (dp[k - 1][start] <= NEG_INF / 2) continue;
          const chunkLen = end - start;
          let chunkScore = chunkLen === 1 ? -9 : chunkLen === 2 ? -1.4 : 0;
          chunkScore -= 0.35 * Math.abs(chunkLen - targetLen);
          const bScore = start > 0 ? boundaryScore[start] : 0;
          const cand = dp[k - 1][start] + chunkScore + bScore;
          if (cand > dp[k][end]) {
            dp[k][end] = cand;
            parent[k][end] = start;
          }
        }
      }
    }
    if (dp[numLines][n] <= NEG_INF / 2) return null;
    const ranges = [];
    let cur = n;
    let worstBoundary = Infinity;
    for (let k = numLines; k >= 1; k--) {
      const prev = parent[k][cur];
      ranges.push([prev, cur]);
      if (prev > 0) {
        worstBoundary = Math.min(worstBoundary, boundaryScore[prev]);
      }
      cur = prev;
    }
    ranges.reverse();
    return { ranges, totalScore: dp[numLines][n], worstBoundary };
  };
  const bestMin = solveForLineCount(minLines);
  if (!bestMin) {
    const fallback = [];
    for (let i = 0; i < n; i += limit) fallback.push([i, Math.min(n, i + limit)]);
    return fallback;
  }
  if (bestMin.worstBoundary <= -4.5 && n >= limit + 2) {
    const alt = solveForLineCount(minLines + 1);
    if (alt && alt.worstBoundary >= -1 && alt.ranges.every(([a, b]) => b - a >= 2)) {
      if (idealLen >= 4.5 || alt.totalScore > bestMin.totalScore + 3) {
        return alt.ranges;
      }
    }
  }
  return bestMin.ranges;
}

// server/local/subtitles.mjs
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
  "а": "a",
  "е": "e",
  "о": "o",
  "р": "p",
  "с": "c",
  "у": "y",
  "х": "x",
  "і": "i",
  "ј": "j",
  "ѕ": "s",
  "ԁ": "d",
  "һ": "h",
  "ѵ": "v",
  "ԝ": "w",
  "є": "e",
  "А": "A",
  "В": "B",
  "Е": "E",
  "К": "K",
  "М": "M",
  "Н": "H",
  "О": "O",
  "Р": "P",
  "С": "C",
  "Т": "T",
  "Х": "X",
  "І": "I",
  "Ј": "J",
  "Ѕ": "S",
  "Ү": "Y",
  "У": "Y",
  "α": "a",
  "ε": "e",
  "ο": "o",
  "ρ": "p",
  "ν": "v",
  "ι": "i",
  "κ": "k",
  "τ": "t",
  "υ": "u",
  "χ": "x",
  "Α": "A",
  "Β": "B",
  "Ε": "E",
  "Ζ": "Z",
  "Η": "H",
  "Ι": "I",
  "Κ": "K",
  "Μ": "M",
  "Ν": "N",
  "Ο": "O",
  "Ρ": "P",
  "Τ": "T",
  "Υ": "Y",
  "Χ": "X"
};
var NON_HOMOGLYPH_CYRILLIC_RE = /[\u0411\u0413\u0414\u0416\u0417\u0418\u0419\u041B\u041F\u0424\u0426\u0427\u0428\u0429\u042A\u042B\u042C\u042D\u042E\u042F\u0431\u0432\u0433\u0434\u0436\u0437\u0438\u0439\u043A\u043B\u043C\u043D\u043F\u0442\u0444\u0446\u0447\u0448\u0449\u044A\u044B\u044C\u044D\u044E\u044F\u0401\u0451]/g;
function sanitizeHomoglyphsAndUnicode(text) {
  if (typeof text !== "string" || !text) return text;
  const cleaned = text.replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD]/g, "").replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ").normalize("NFC");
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
    const isStdRole = rawRole === "Nữ" || rawRole === "Song ca" || rawRole === "Nam";
    const resolvedActorName = typeof line.actorName === "string" && line.actorName.trim() ? line.actorName.trim() : !isStdRole && rawRole && rawRole !== "[Default]" ? rawRole : void 0;
    const role = isStdRole ? rawRole : resolvedActorName || "Nam";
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
    const NON_LYRIC_ASS_STYLES = /* @__PURE__ */ new Set([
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

// shared/vniEncoder.mjs
var UNICODE_TO_VNI_MAP = {
  // Lowercase a / ă / â
  "á": "aù",
  "à": "aø",
  "ả": "aû",
  "ã": "aõ",
  "ạ": "aï",
  "ă": "aê",
  "ắ": "aé",
  "ằ": "aè",
  "ẳ": "aú",
  "ẵ": "aü",
  "ặ": "aë",
  "â": "aâ",
  "ấ": "aá",
  "ầ": "aà",
  "ẩ": "aå",
  "ẫ": "aã",
  "ậ": "aä",
  // Uppercase A / Ă / Â
  "Á": "AÙ",
  "À": "AØ",
  "Ả": "AÛ",
  "Ã": "AÕ",
  "Ạ": "AÏ",
  "Ă": "AÊ",
  "Ắ": "AÉ",
  "Ằ": "AÈ",
  "Ẳ": "AÚ",
  "Ẵ": "AÜ",
  "Ặ": "AË",
  "Â": "AÂ",
  "Ấ": "AÁ",
  "Ầ": "AÀ",
  "Ẩ": "AÅ",
  "Ẫ": "AÃ",
  "Ậ": "AÄ",
  // đ / Đ
  "đ": "ñ",
  "Đ": "Ñ",
  // Lowercase e / ê
  "é": "eù",
  "è": "eø",
  "ẻ": "eû",
  "ẽ": "eõ",
  "ẹ": "eï",
  "ê": "eâ",
  "ế": "eá",
  "ề": "eà",
  "ể": "eå",
  "ễ": "eã",
  "ệ": "eä",
  // Uppercase E / Ê
  "É": "EÙ",
  "È": "EØ",
  "Ẻ": "EÛ",
  "Ẽ": "EÕ",
  "Ẹ": "EÏ",
  "Ê": "EÂ",
  "Ế": "EÁ",
  "Ề": "EÀ",
  "Ể": "EÅ",
  "Ễ": "EÃ",
  "Ệ": "EÄ",
  // Lowercase i & Uppercase I
  "í": "í",
  "ì": "ì",
  "ỉ": "æ",
  "ĩ": "ó",
  "ị": "ò",
  "Í": "Í",
  "Ì": "Ì",
  "Ỉ": "Æ",
  "Ĩ": "Ó",
  "Ị": "Ò",
  // Lowercase o / ô / ơ
  "ó": "où",
  "ò": "oø",
  "ỏ": "oû",
  "õ": "oõ",
  "ọ": "oï",
  "ô": "oâ",
  "ố": "oá",
  "ồ": "oà",
  "ổ": "oå",
  "ỗ": "oã",
  "ộ": "oä",
  "ơ": "ô",
  "ớ": "ôù",
  "ờ": "ôø",
  "ở": "ôû",
  "ỡ": "ôõ",
  "ợ": "ôï",
  // Uppercase O / Ô / Ơ
  "Ó": "OÙ",
  "Ò": "OØ",
  "Ỏ": "OÛ",
  "Õ": "OÕ",
  "Ọ": "OÏ",
  "Ô": "OÂ",
  "Ố": "OÁ",
  "Ồ": "OÀ",
  "Ổ": "OÅ",
  "Ỗ": "OÃ",
  "Ộ": "OÄ",
  "Ơ": "Ô",
  "Ớ": "ÔÙ",
  "Ờ": "ÔØ",
  "Ở": "ÔÛ",
  "Ỡ": "ÔÕ",
  "Ợ": "ÔÏ",
  // Lowercase u / ư
  "ú": "uù",
  "ù": "uø",
  "ủ": "uû",
  "ũ": "uõ",
  "ụ": "uï",
  "ư": "ö",
  "ứ": "öù",
  "ừ": "öø",
  "ử": "öû",
  "ữ": "öõ",
  "ự": "öï",
  // Uppercase U / Ư
  "Ú": "UÙ",
  "Ù": "UØ",
  "Ủ": "UÛ",
  "Ũ": "UÕ",
  "Ụ": "UÏ",
  "Ư": "Ö",
  "Ứ": "ÖÙ",
  "Ừ": "ÖØ",
  "Ử": "ÖÛ",
  "Ữ": "ÖÕ",
  "Ự": "ÖÏ",
  // Lowercase y & Uppercase Y
  "ý": "yù",
  "ỳ": "yø",
  "ỷ": "yû",
  "ỹ": "yõ",
  "ỵ": "î",
  "Ý": "YÙ",
  "Ỳ": "YØ",
  "Ỷ": "YÛ",
  "Ỹ": "YÕ",
  "Ỵ": "Î"
};
function isVniFont(fontName) {
  if (!fontName) return false;
  return /^vni[\s\-_]/i.test(fontName.trim());
}
function unicodeToVniWindows(text) {
  if (!text) return text;
  const nfc = sanitizeHomoglyphsAndUnicode(String(text));
  let out = "";
  for (let i = 0; i < nfc.length; i++) {
    const ch = nfc[i];
    out += UNICODE_TO_VNI_MAP[ch] ?? ch;
  }
  return out;
}
function formatTextForFont(text, fontName) {
  if (!text) return text;
  const safe = sanitizeHomoglyphsAndUnicode(String(text));
  return isVniFont(fontName) ? unicodeToVniWindows(safe) : safe;
}

// server/local/fonts.mjs
import crypto3 from "crypto";
import fs8 from "fs";
import os2 from "os";
import path9 from "path";
var BUNDLED_FAVORITE_FILENAMES = [
  "UVNHongHa_B.ttf",
  "UVN_HongHaHep.ttf",
  "UTM_HelvetIns.ttf",
  "UTM_Alexander_Icon_Pro.ttf",
  "VNI-Meli-Icon.ttf",
  "VNI-Franko-Icon.ttf"
];
var BUNDLED_FAVORITE_SET = new Set(BUNDLED_FAVORITE_FILENAMES.map((f) => f.toLowerCase()));
var FONT_EXT_RE = /\.(ttf|otf|ttc)$/i;
function decodeNameRecord(buf, platformId) {
  if (platformId === 0 || platformId === 3) {
    let out = "";
    for (let i = 0; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode(buf.readUInt16BE(i));
    }
    return out;
  }
  return buf.toString("latin1");
}
function parseSfntAtOffset(fd, fileSize, sfntOffset) {
  if (sfntOffset + 12 > fileSize) return null;
  const header = Buffer.alloc(12);
  fs8.readSync(fd, header, 0, 12, sfntOffset);
  const numTables = header.readUInt16BE(4);
  if (numTables === 0 || numTables > 128) return null;
  const dirBytes = numTables * 16;
  if (sfntOffset + 12 + dirBytes > fileSize) return null;
  const dirBuf = Buffer.alloc(dirBytes);
  fs8.readSync(fd, dirBuf, 0, dirBytes, sfntOffset + 12);
  let nameOffset = 0;
  let nameLength = 0;
  for (let i = 0; i < numTables; i++) {
    const off = i * 16;
    const tag = dirBuf.toString("latin1", off, off + 4);
    if (tag === "name") {
      nameOffset = dirBuf.readUInt32BE(off + 8);
      nameLength = dirBuf.readUInt32BE(off + 12);
      break;
    }
  }
  if (!nameOffset || nameLength < 6 || nameOffset + 6 > fileSize) return null;
  const readLen = Math.min(nameLength, 65536, fileSize - nameOffset);
  const nameBuf = Buffer.alloc(readLen);
  fs8.readSync(fd, nameBuf, 0, readLen, nameOffset);
  const count = nameBuf.readUInt16BE(2);
  const stringStorageOffset = nameBuf.readUInt16BE(4);
  const names = /* @__PURE__ */ new Map();
  for (let i = 0; i < count; i++) {
    const rec = 6 + i * 12;
    if (rec + 12 > readLen) break;
    const platformId = nameBuf.readUInt16BE(rec);
    const langId = nameBuf.readUInt16BE(rec + 4);
    const nameId = nameBuf.readUInt16BE(rec + 6);
    if (nameId !== 1 && nameId !== 2 && nameId !== 16) continue;
    const len = nameBuf.readUInt16BE(rec + 8);
    const strOff = nameBuf.readUInt16BE(rec + 10);
    const absOff = stringStorageOffset + strOff;
    if (len === 0 || absOff + len > readLen) continue;
    const raw = decodeNameRecord(nameBuf.subarray(absOff, absOff + len), platformId).replace(/\0/g, "").trim();
    if (!raw) continue;
    const prio = platformId === 3 && langId === 1033 ? 4 : platformId === 3 ? 3 : platformId === 0 ? 2 : 1;
    const existing = names.get(nameId);
    if (!existing || prio > existing.prio) {
      names.set(nameId, { value: raw, prio });
    }
  }
  const family = (names.get(1)?.value || names.get(16)?.value || "").replace(/\s+/g, " ").trim();
  const subfamily = (names.get(2)?.value || "Regular").replace(/\s+/g, " ").trim();
  if (!family) return null;
  return { family, subfamily };
}
function readFontMetadata(filePath) {
  let fd = null;
  try {
    const stat = fs8.statSync(filePath);
    if (!stat.isFile() || stat.size < 32) return [];
    fd = fs8.openSync(filePath, "r");
    const magicBuf = Buffer.alloc(12);
    fs8.readSync(fd, magicBuf, 0, 12, 0);
    const magic = magicBuf.toString("latin1", 0, 4);
    if (magic === "ttcf") {
      const numFonts = Math.min(8, magicBuf.readUInt32BE(8));
      if (numFonts <= 0 || 12 + numFonts * 4 > stat.size) return [];
      const offsetsBuf = Buffer.alloc(numFonts * 4);
      fs8.readSync(fd, offsetsBuf, 0, numFonts * 4, 12);
      const out = [];
      for (let i = 0; i < numFonts; i++) {
        const subOff = offsetsBuf.readUInt32BE(i * 4);
        const parsed2 = parseSfntAtOffset(fd, stat.size, subOff);
        if (parsed2) out.push(parsed2);
      }
      return out;
    }
    const parsed = parseSfntAtOffset(fd, stat.size, 0);
    return parsed ? [parsed] : [];
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs8.closeSync(fd);
      } catch {
      }
    }
  }
}
function makeFontId(absPath) {
  return crypto3.createHash("sha1").update(absPath.toLowerCase()).digest("hex").slice(0, 14);
}
function getSystemFontDirs() {
  if (process.platform === "win32") {
    const dirs = [];
    const winDir = process.env.WINDIR || "C:\\Windows";
    dirs.push(path9.join(winDir, "Fonts"));
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      dirs.push(path9.join(localAppData, "Microsoft", "Windows", "Fonts"));
    }
    return dirs;
  }
  if (process.platform === "darwin") {
    return ["/System/Library/Fonts", "/Library/Fonts", path9.join(os2.homedir(), "Library", "Fonts")];
  }
  return ["/usr/share/fonts", "/usr/local/share/fonts", path9.join(os2.homedir(), ".local", "share", "fonts")];
}
function scoreVariantForPreview(subfamily) {
  const s = subfamily.toLowerCase();
  if (s === "regular" || s === "normal" || s === "book") return 5;
  if (s === "bold") return 4;
  if (s.includes("medium") || s.includes("semibold")) return 3;
  if (s.includes("bold") && s.includes("italic")) return 2;
  return 1;
}
var FontLibraryManager = class {
  projectRoot;
  publicFontsDir;
  cache = null;
  idToPath = /* @__PURE__ */ new Map();
  familyToPaths = /* @__PURE__ */ new Map();
  constructor(projectRoot, userFontsDir) {
    this.projectRoot = projectRoot;
    this.publicFontsDir = path9.join(projectRoot, "public", "fonts");
    this.userFontsDir = userFontsDir || this.publicFontsDir;
    fs8.mkdirSync(this.publicFontsDir, { recursive: true });
    if (this.userFontsDir !== this.publicFontsDir) {
      fs8.mkdirSync(this.userFontsDir, { recursive: true });
    }
  }
  getPublicFontsDir() {
    return this.publicFontsDir;
  }
  invalidate() {
    this.cache = null;
  }
  registerFamilyPath(family, absPath) {
    const key = family.toLowerCase();
    const list = this.familyToPaths.get(key) || [];
    if (!list.includes(absPath)) {
      list.push(absPath);
      this.familyToPaths.set(key, list);
    }
  }
  buildItem(absPath, meta, source) {
    const id = makeFontId(absPath);
    const fileName = path9.basename(absPath);
    const ext = path9.extname(fileName).toLowerCase();
    const subLower = meta.subfamily.toLowerCase();
    this.idToPath.set(id, absPath);
    this.registerFamilyPath(meta.family, absPath);
    return {
      id,
      family: meta.family,
      subfamily: meta.subfamily,
      fileName,
      url: `/api/fonts/file/${id}`,
      loadViaUrl: ext === ".ttf" || ext === ".otf",
      source,
      encoding: isVniFont(meta.family) ? "vni" : "unicode",
      isBold: subLower.includes("bold") || subLower.includes("black") || subLower.includes("heavy"),
      isItalic: subLower.includes("italic") || subLower.includes("oblique")
    };
  }
  getCatalog(forceRefresh = false) {
    if (this.cache && !forceRefresh) return this.cache;
    this.idToPath.clear();
    this.familyToPaths.clear();
    const favoriteFonts = [];
    const customFonts = [];
    const seenFamily = /* @__PURE__ */ new Set();
    for (const favName of BUNDLED_FAVORITE_FILENAMES) {
      const fullPath = path9.join(this.publicFontsDir, favName);
      if (!fs8.existsSync(fullPath)) continue;
      const metas = readFontMetadata(fullPath);
      const primary = metas[0];
      if (!primary) continue;
      const item = this.buildItem(fullPath, primary, "favorite");
      favoriteFonts.push(item);
      seenFamily.add(primary.family.toLowerCase());
    }
    const customDirs = this.userFontsDir && this.userFontsDir !== this.publicFontsDir ? [this.publicFontsDir, this.userFontsDir] : [this.publicFontsDir];
    for (const cDir of customDirs) {
      try {
        const entries = fs8.readdirSync(cDir);
        for (const fileName of entries) {
          if (!FONT_EXT_RE.test(fileName)) continue;
          if (cDir === this.publicFontsDir && BUNDLED_FAVORITE_SET.has(fileName.toLowerCase())) continue;
          const fullPath = path9.join(cDir, fileName);
          const metas = readFontMetadata(fullPath);
          const primary = metas[0];
          if (!primary) continue;
          const item = this.buildItem(fullPath, primary, "custom");
          if (!seenFamily.has(primary.family.toLowerCase())) {
            customFonts.push(item);
            seenFamily.add(primary.family.toLowerCase());
          }
        }
      } catch {
      }
    }
    customFonts.sort((a, b) => a.family.localeCompare(b.family, "vi", { sensitivity: "base" }));
    const systemMap = /* @__PURE__ */ new Map();
    for (const dir of getSystemFontDirs()) {
      if (!fs8.existsSync(dir)) continue;
      let files;
      try {
        files = fs8.readdirSync(dir);
      } catch {
        continue;
      }
      for (const fileName of files) {
        if (!FONT_EXT_RE.test(fileName)) continue;
        const fullPath = path9.join(dir, fileName);
        const metas = readFontMetadata(fullPath);
        for (const meta of metas) {
          const key = meta.family.toLowerCase();
          if (!meta.family || meta.family.startsWith("@")) continue;
          this.registerFamilyPath(meta.family, fullPath);
          if (seenFamily.has(key)) continue;
          const score = scoreVariantForPreview(meta.subfamily) + (fileName.toLowerCase().endsWith(".ttc") ? -2 : 0);
          const existing = systemMap.get(key);
          if (!existing || score > existing.score) {
            systemMap.set(key, { item: this.buildItem(fullPath, meta, "system"), score });
          }
        }
      }
    }
    const systemFonts = Array.from(systemMap.values()).map((entry) => entry.item).sort((a, b) => a.family.localeCompare(b.family, "vi", { sensitivity: "base" }));
    this.cache = {
      favoriteFonts,
      customFonts,
      systemFonts,
      totalCount: favoriteFonts.length + customFonts.length + systemFonts.length
    };
    return this.cache;
  }
  getFontFilePathById(id) {
    if (!this.cache) this.getCatalog();
    return this.idToPath.get(id) || null;
  }
  resolveFontFilesForFamily(family) {
    if (!this.cache) this.getCatalog();
    return this.familyToPaths.get(family.trim().toLowerCase()) || [];
  }
  /**
   * Imports a .ttf / .otf file chosen by the user into public/fonts/ so BOTH live preview
   * and FFmpeg libass (`fontsdir`) can use it permanently.
   */
  importFontFile(sourcePath) {
    if (!sourcePath || !fs8.existsSync(sourcePath)) {
      throw new Error("Không tìm thấy file font đã chọn.");
    }
    const ext = path9.extname(sourcePath).toLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") {
      throw new Error("Chỉ hỗ trợ file font định dạng .ttf hoặc .otf.");
    }
    const metas = readFontMetadata(sourcePath);
    if (metas.length === 0) {
      throw new Error("File font không hợp lệ hoặc không đọc được tên font.");
    }
    const safeBase = path9.basename(sourcePath).replace(/[^a-zA-Z0-9._-]/g, "_");
    const targetFontDir = this.userFontsDir || this.publicFontsDir;
    fs8.mkdirSync(targetFontDir, { recursive: true });
    const destPath = path9.join(targetFontDir, safeBase);
    if (path9.resolve(sourcePath).toLowerCase() !== path9.resolve(destPath).toLowerCase()) {
      fs8.copyFileSync(sourcePath, destPath);
    }
    this.invalidate();
    const catalog = this.getCatalog(true);
    const targetFamily = metas[0].family.toLowerCase();
    const found = catalog.favoriteFonts.find((f) => f.family.toLowerCase() === targetFamily) || catalog.customFonts.find((f) => f.family.toLowerCase() === targetFamily) || this.buildItem(destPath, metas[0], "custom");
    return found;
  }
};

// shared/textGuards.mjs
var VOCALIZATION_FILLER_EXACT = /* @__PURE__ */ new Set([
  "a",
  "à",
  "á",
  "ả",
  "ã",
  "ạ",
  "ah",
  "ha",
  "há",
  "hà",
  "hả",
  "hạ",
  "aha",
  "haha",
  "ơ",
  "ờ",
  "ớ",
  "ở",
  "ỡ",
  "ự",
  "ư",
  "ừ",
  "ứ",
  "ử",
  "ữ",
  "uh",
  "uhh",
  "uhm",
  "um",
  "hm",
  "hmm",
  "hừ",
  "hử",
  "hừm",
  "ô",
  "ồ",
  "ố",
  "ổ",
  "ỗ",
  "ộ",
  "oh",
  "ohh",
  "hô",
  "hồ",
  "hố",
  "hò",
  "o",
  "ò",
  "ó",
  "u",
  "ù",
  "ú",
  "hu",
  "hù",
  "hú",
  "ê",
  "ề",
  "ế",
  "eh",
  "he",
  "hê",
  "i",
  "ì",
  "í",
  "hi",
  "na",
  "nana",
  "nanana",
  "la",
  "lala",
  "lalala",
  "da",
  "dada",
  "ya",
  "yah",
  "yuh",
  "yeah",
  "yo",
  "woah",
  "whoa",
  "ou"
]);
var NON_VI_LATIN_EXT_B_IPA_RE = /[\u0180-\u019F\u01A2-\u01AE\u01B1-\u02AF\u1D00-\u1DBF]/;
var ELONGATED_CHAR_LOOP_RE = /([\p{L}])\1{4,}/iu;
function isGarbledWhisperToken(text) {
  const nfc = (text || "").trim().normalize("NFC");
  if (!nfc) return false;
  return NON_VI_LATIN_EXT_B_IPA_RE.test(nfc) || ELONGATED_CHAR_LOOP_RE.test(nfc);
}
function exactLowerToken(raw) {
  return (raw || "").trim().replace(/^-+/, "").toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]/gu, "");
}
function isWhisperHyphenOrVocalizationGibberish(sub) {
  if (sub.length === 0) return true;
  let hyphenCount = 0;
  let fillerCount = 0;
  let garbledTokenCount = 0;
  for (const w of sub) {
    const trimmed = (w.text || "").trim();
    if (/^-\S/.test(trimmed)) hyphenCount++;
    if (isGarbledWhisperToken(trimmed)) {
      garbledTokenCount++;
      fillerCount++;
      continue;
    }
    const ex = exactLowerToken(trimmed);
    if (!ex || VOCALIZATION_FILLER_EXACT.has(ex)) fillerCount++;
  }
  if (garbledTokenCount >= 1) {
    return true;
  }
  if (hyphenCount >= 2 || hyphenCount >= 1 && sub.length <= 3) {
    return true;
  }
  if (fillerCount / sub.length >= 0.6) {
    return true;
  }
  return false;
}

// server/local/geminiAudioAligner.mjs
import { execFileSync, spawn } from "child_process";
import fs3 from "fs";
import path3 from "path";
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
  if (s.includes("nữ") || s.includes("nu") || s === "female") return "Nữ";
  if (s.includes("song") || s.includes("duet") || s.includes("cả")) return "Song ca";
  return "Nam";
}
function tokenizeWords(text) {
  const spaced = (text || "").replace(/([\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF])/g, " $1 ").trim();
  return spaced.split(/\s+/).filter(Boolean);
}
function readAudioDurationSec(audioPath) {
  try {
    const fd = fs3.openSync(audioPath, "r");
    const hdr = Buffer.alloc(64);
    const bytesRead = fs3.readSync(fd, hdr, 0, 64, 0);
    fs3.closeSync(fd);
    if (bytesRead >= 44 && hdr.toString("ascii", 0, 4) === "RIFF" && hdr.toString("ascii", 8, 12) === "WAVE") {
      const byteRate = hdr.readUInt32LE(28);
      if (byteRate >= 1e3) {
        const totalSize = fs3.statSync(audioPath).size;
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
    proc.on("close", (code) => resolve(code === 0 && fs3.existsSync(outputMp3Path)));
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
1. Transcribe ONLY the exact sung phrases you genuinely HEAR in THIS clip in chronological order — NEVER copy or dump unsung lines from Reference Lyrics that do not occur in this audio!
2. Whenever a sung phrase matches a line in Reference Lyrics (even under heavy remix beat, echo/reverb, or slightly slurred singing), you MUST copy the EXACT Vietnamese/original spelling and diacritics from Reference Lyrics verbatim — NEVER misspell or invent garbled Vietnamese nonsense!
3. Keep each output line short and natural for karaoke (4 to 7 words per line — split long sentences at singing pauses).
4. In a Mashup or remix, if the singer genuinely sings a different song or phrase NOT in Reference Lyrics, NEVER force-fit a wrong line from Reference Lyrics — transcribe the exact words you hear cleanly and meaningfully in the original language.
5. Ignore pure instrumental sections, DJ stutter chops (< 2 syllables), or non-lyric noises.
6. Set "startSec" to the exact second in THIS clip when the first syllable starts, and "endSec" when the last syllable ends (trim reverb tails).
7. Set "role" to "Nam" (male), "Nữ" (female), or "Song ca" (duet).

Return ONLY JSON: {"lines": [{"startSec": 1.25, "endSec": 3.40, "role": "Nam", "text": "..."}]}

REFERENCE LYRICS (use ONLY as spelling/lyric reference for phrases you genuinely HEAR sung in THIS clip):
${referenceLyrics.trim().slice(0, 14e3)}`;
  }
  return `${titleClause}${durClause}${ctxClause}You are an ultra-accurate Vietnamese & multilingual singing-voice phonetic transcriber for karaoke (including EDM/Vinahouse remixes, heavy reverb, and multi-song Mashups).
Listen ONLY to the actual singing voice in THIS audio clip from 0.00s to the end. If there is NO intelligible lyric singing (pure instrumental, silence, or wordless vocalizations/humming/ad-libs like "ah", "oh", "ơ", "ư", "hmm"), return {"lines": []}.

STRICT RULES:
1. Transcribe STRICTLY the exact words you genuinely HEAR sung in chronological order — NEVER invent, guess, or copy lines from other parts of the song that are not actually sung here!
2. Ignore wordless vowel vocalizations, humming, sighs, and non-lexical ad-libs ("ah", "oh", "ơ", "ư", "hmm", "la la", "na na") — return {"lines": []} if there are no real lyric words.
3. NEVER repeat the same line 3 times on short DJ vocal chops or echo tails — transcribe each genuinely sung phrase ONCE when it occurs.
4. Keep each line concise (4 to 7 words, natural singing phrase).
5. Set "startSec" to the exact second in THIS clip when the first syllable starts, and "endSec" when the last syllable finishes (trim reverb tails).
6. Set "role" to "Nam" (male), "Nữ" (female), or "Song ca" (duet).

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
                role: { type: "STRING", enum: ["Nam", "Nữ", "Song ca"] },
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
  let lastError = "Gemini API không phản hồi.";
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
      lastError = redactSecret(`Lỗi mạng khi gọi ${candidateModel}: ${netErr.message}`, apiKey);
      break;
    } finally {
      clearTimeout(timeoutId);
    }
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => "");
      let errMsg = `Gemini API lỗi HTTP ${resp.status}`;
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
            `Lỗi mạng khi gọi ${candidateModel}: ${retryErr.message}`,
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
          let retryErrMsg = `Gemini API lỗi HTTP ${retryResp.status}`;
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
    throw new Error("Chưa nhập Gemini API Key trong cấu hình AI & Beat.");
  }
  if (!vocalsPath || !fs3.existsSync(vocalsPath)) {
    throw new Error("Không tìm thấy file giọng hát (vocals) để gửi lên Gemini Audio.");
  }
  const totalDur = readAudioDurationSec(vocalsPath);
  const modelChain = buildGeminiFallbackChain(model);
  const tmpFiles = [];
  try {
    if (totalDur <= 55) {
      const mp3Path = path3.join(tempDir, `gemini_vocals_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp3`);
      tmpFiles.push(mp3Path);
      onProgress?.(22, "Đang nén nhẹ giọng hát (48kbps MP3) cho Gemini Audio...");
      const ok = await sliceCompressAudioForGemini(vocalsPath, mp3Path, void 0, void 0, ffmpegBin);
      const uploadPath = ok ? mp3Path : vocalsPath;
      const ext = path3.extname(vocalsPath).toLowerCase();
      const rawMime = ext === ".flac" ? "audio/flac" : ext === ".mp3" ? "audio/mp3" : ext === ".ogg" ? "audio/ogg" : ext === ".m4a" ? "audio/mp4" : "audio/wav";
      const mimeType = ok ? "audio/mp3" : rawMime;
      const audioBuf = fs3.readFileSync(uploadPath);
      onProgress?.(40, `Đang gửi giọng hát lên ${modelChain[0]} nghe...`);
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
        throw new Error(`${res.modelUsed} không phát hiện câu hát nào trong file âm thanh.`);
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
    onProgress?.(22, `Đang chia giọng hát thành ${chunks.length} đoạn 45s nối gối (chống đứt câu & lệch mốc)...`);
    const chunkBuffers = [];
    for (const c of chunks) {
      const mp3Path = path3.join(
        tempDir,
        `gemini_chunk_${Date.now()}_${c.idx}_${Math.random().toString(36).slice(2, 5)}.mp3`
      );
      tmpFiles.push(mp3Path);
      const ok = await sliceCompressAudioForGemini(vocalsPath, mp3Path, c.startSec, c.durSec, ffmpegBin);
      if (ok && fs3.existsSync(mp3Path)) {
        chunkBuffers.push({
          startSec: c.startSec,
          durSec: c.durSec,
          keepMin: c.keepMin,
          keepMax: c.keepMax,
          buf: fs3.readFileSync(mp3Path),
          mimeType: "audio/mp3"
        });
      }
    }
    if (chunkBuffers.length === 0) {
      throw new Error("Không thể nén giọng hát bằng FFmpeg cho Gemini Audio.");
    }
    const allRawLines = [];
    let resolvedModel = modelChain[0];
    let completed = 0;
    const concurrency = 3;
    for (let i = 0; i < chunkBuffers.length; i += concurrency) {
      const batch = chunkBuffers.slice(i, i + concurrency);
      onProgress?.(
        28 + Math.round(completed / chunkBuffers.length * 34),
        `Gemini (${resolvedModel}) đang nghe song song đoạn ${i + 1}–${Math.min(chunkBuffers.length, i + concurrency)}/${chunkBuffers.length}...`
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
    onProgress?.(64, `Đã nghe xong bằng ${resolvedModel} (${allRawLines.length} câu) — đang đối chiếu lời chuẩn...`);
    const merged = parseGeminiAlignedResponse(JSON.stringify({ lines: allRawLines }), totalDur);
    if (merged.length === 0) {
      throw new Error(`${resolvedModel} không trả về câu hát hợp lệ nào.`);
    }
    return { lines: merged, modelUsed: resolvedModel };
  } finally {
    for (const fp of tmpFiles) {
      try {
        if (fs3.existsSync(fp)) fs3.unlinkSync(fp);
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
  if (!trimmedKey || !vocalsPath || !fs3.existsSync(vocalsPath) || !Array.isArray(holes) || holes.length === 0) {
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
    onProgress?.(72, `Gemini cứu viện ${selectedClips.length} đoạn giọng hát bị mờ...`);
    const clipTasks = selectedClips.map(async (clip, idx) => {
      const durSec = Math.max(1, clip.endSec - clip.startSec);
      const mp3Path = path3.join(
        tempDir,
        `gemini_rescue_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}.mp3`
      );
      tmpFiles.push(mp3Path);
      const ok = await sliceCompressAudioForGemini(vocalsPath, mp3Path, clip.startSec, durSec, ffmpegBin);
      if (!ok || !fs3.existsSync(mp3Path)) return { clip, rawLines: [] };
      const buf = fs3.readFileSync(mp3Path);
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
        if (fs3.existsSync(fp)) fs3.unlinkSync(fp);
      } catch {
      }
    }
  }
}
async function verifyGeminiApiKey(apiKey, model = "gemini-flash-latest") {
  const key = (apiKey || "").trim();
  if (!key) return { ok: false, message: "Vui lòng nhập Gemini API Key." };
  const chain = buildGeminiFallbackChain(model);
  let lastMsg = "Không thể kết nối Gemini API.";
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
          message: `Kết nối thành công tới ${cand}!`
        };
      }
      const errTxt = await resp.text().catch(() => "");
      let msg = `API Key / Model lỗi (HTTP ${resp.status})`;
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
        message: redactSecret(`Không thể kết nối Google Gemini API: ${err.message}`, key)
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }
  return { ok: false, message: redactSecret(lastMsg, key) };
}

// server/local/hardware.mjs
import { probeHevcEncoders } from "./proExporter.mjs";
import { execSync } from "child_process";
import fs22 from "fs";
import os3 from "os";
import path22 from "path";
var cachedProfile = null;
function getSharedModelsRoot() {
  const localAppData = process.env.LOCALAPPDATA || path22.join(os3.homedir(), "AppData", "Local");
  if (process.env.KARASTUDIO_MODELS_DIR) {
    return process.env.KARASTUDIO_MODELS_DIR;
  }
  const existingShared = path22.join(localAppData, "aitudonghoa", "shared_models");
  if (fs22.existsSync(existingShared)) {
    return existingShared;
  }
  return path22.join(localAppData, "KaraStudioAI", "models");
}
function bootstrapBinPaths() {
  const sharedRoot = getSharedModelsRoot();
  const pyOrtCapi = path22.join(sharedRoot, "python_runtime", "site_packages", "onnxruntime", "capi");
  const vieneuOrtCapi = path22.join(sharedRoot, "VieNeu", "site_packages", "onnxruntime", "capi");
  const candidateDirs = [
    path22.join(sharedRoot, "ffmpeg-btb", "bin"),
    path22.join(sharedRoot, "ffmpeg-btb"),
    path22.join(sharedRoot, "bin"),
    path22.join(sharedRoot, "omnivoice", "torch", "lib"),
    path22.join(sharedRoot, "omnivoice", "torch", "bin"),
    fs22.existsSync(pyOrtCapi) ? pyOrtCapi : vieneuOrtCapi
  ];
  const existing = candidateDirs.filter((dir) => {
    try {
      return fs22.existsSync(dir);
    } catch {
      return false;
    }
  });
  if (existing.length > 0) {
    const currentPath = process.env.PATH || "";
    const toPrepend = existing.filter((d) => !currentPath.includes(d));
    if (toPrepend.length > 0) {
      process.env.PATH = toPrepend.join(path22.delimiter) + path22.delimiter + currentPath;
    }
  }
}
function resolvePythonBinary(projectRoot, override) {
  if (override && fs22.existsSync(override)) {
    return override;
  }
  const venvWin = path22.join(projectRoot, ".venv", "Scripts", "python.exe");
  const venvPosix = path22.join(projectRoot, ".venv", "bin", "python");
  if (fs22.existsSync(venvWin)) return venvWin;
  if (fs22.existsSync(venvPosix)) return venvPosix;
  const sharedRoot = getSharedModelsRoot();
  const sharedPy = path22.join(sharedRoot, "python_runtime", "python.exe");
  if (fs22.existsSync(sharedPy)) {
    return sharedPy;
  }
  return process.platform === "win32" ? "python" : "python3";
}
function buildPythonWorkerEnv(projectRoot) {
  const sharedRoot = getSharedModelsRoot();
  const extraSitePackages = [
    path22.join(sharedRoot, "python_runtime", "site_packages"),
    path22.join(sharedRoot, "omnivoice"),
    path22.join(sharedRoot, "omnivoice", "omnivoice_site_packages"),
    path22.join(sharedRoot, "VieNeu", "site_packages")
  ].filter((p) => {
    try {
      return fs22.existsSync(p);
    } catch {
      return false;
    }
  });
  return {
    ...process.env,
    KARASTUDIO_MODELS_DIR: sharedRoot,
    KARASTUDIO_PROJECT_ROOT: projectRoot,
    KARASTUDIO_EXTRA_SITE_PACKAGES: extraSitePackages.join(path22.delimiter),
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1"
  };
}
function detectHardwareProfile(projectRoot, tempDir, forceRefresh = false) {
  if (cachedProfile && !forceRefresh) {
    return cachedProfile;
  }
  bootstrapBinPaths();
  const cachePath = path22.join(tempDir, "hw_profile_cache.json");
  const cpus = os3.cpus() || [];
  const cpuModel = (cpus[0]?.model || "Multi-Core Processor").replace(/\s+/g, " ").trim();
  const cpuCores = Math.max(1, cpus.length);
  const ramGb = Math.round(os3.totalmem() / 1024 ** 3 * 10) / 10;
  const pythonBin = resolvePythonBinary(projectRoot);
  if (!forceRefresh && fs22.existsSync(cachePath)) {
    try {
      const saved = JSON.parse(fs22.readFileSync(cachePath, "utf8"));
      if (saved && saved.schemaVersion === 2 && saved.cpuModel === cpuModel && saved.cpuCores === cpuCores && saved.ramGb === ramGb && saved.pythonBin === pythonBin && typeof saved.hasHevcNvenc === "boolean") {
        cachedProfile = saved;
        return saved;
      }
    } catch {
    }
  }
  let hasNvidiaGpu = false;
  let gpuName = "CPU Multi-Core (Integrated)";
  let vramMb = 0;
  let vramGb = 0;
  try {
    const smi = execSync("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits", {
      encoding: "utf8",
      timeout: 3e3,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    if (smi) {
      const [name, mem] = smi.split(/\r?\n/)[0].split(",").map((s) => s.trim());
      if (name) {
        hasNvidiaGpu = true;
        gpuName = name;
        vramMb = parseInt(mem || "0", 10) || 0;
        vramGb = Math.round(vramMb / 1024 * 10) / 10;
      }
    }
  } catch {
  }
  let ffmpegAvailable = false;
  let hasNvenc = false;
  let hasQsv = false;
  let hasAmf = false;
  let hasHevcNvenc = false;
  let hasHevcQsv = false;
  let hasHevcAmf = false;
  let hasRubberband = false;
  try {
    const encoders = execSync("ffmpeg -hide_banner -encoders", {
      encoding: "utf8",
      timeout: 3e3,
      stdio: ["ignore", "pipe", "ignore"]
    });
    ffmpegAvailable = true;
    hasNvenc = encoders.includes("h264_nvenc");
    hasQsv = encoders.includes("h264_qsv");
    hasAmf = encoders.includes("h264_amf");
    const hevc = probeHevcEncoders("ffmpeg");
    hasHevcNvenc = Boolean(hevc.hasHevcNvenc);
    hasHevcQsv = Boolean(hevc.hasHevcQsv);
    hasHevcAmf = Boolean(hevc.hasHevcAmf);
  } catch {
    ffmpegAvailable = false;
  }
  if (ffmpegAvailable) {
    try {
      const filters = execSync("ffmpeg -hide_banner -filters", {
        encoding: "utf8",
        timeout: 3e3,
        stdio: ["ignore", "pipe", "ignore"]
      });
      hasRubberband = filters.includes("rubberband");
    } catch {
      hasRubberband = false;
    }
  }
  let recommendedConcurrency = 1;
  let maxSafeConcurrency = 2;
  let aiConcurrency = 1;
  let renderConcurrency = 1;
  let tier = "STANDARD_CPU";
  let tierLabel = "Standard CPU (1 Sequential Pipeline)";
  let recommendationReason = "";
  if (hasNvidiaGpu && vramGb >= 11.5 && cpuCores >= 12 && ramGb >= 24) {
    recommendedConcurrency = 3;
    maxSafeConcurrency = 4;
    aiConcurrency = 1;
    renderConcurrency = 2;
    tier = "ULTIMATE_WORKSTATION";
    tierLabel = "Ultimate Workstation (3 Pipelined Jobs)";
    recommendationReason = `${gpuName} (${vramGb}GB VRAM) + ${cpuCores} CPU threads + ${ramGb}GB RAM: 1 CUDA AI stream + 2 parallel NVENC render streams.`;
  } else if (hasNvidiaGpu && vramGb >= 7.5 && cpuCores >= 8 && ramGb >= 15) {
    recommendedConcurrency = 3;
    maxSafeConcurrency = 4;
    aiConcurrency = 1;
    renderConcurrency = 2;
    tier = "HIGH_PERFORMANCE";
    tierLabel = "High-Performance GPU 8GB+ (3 Pipelined Jobs)";
    recommendationReason = `${gpuName} (${vramGb}GB VRAM) + ${cpuCores} CPU threads + ${ramGb}GB RAM: 1 CUDA AI stream + 2 parallel NVENC renders.`;
  } else if (hasNvidiaGpu && vramGb >= 3.8 && cpuCores >= 4 && ramGb >= 11) {
    recommendedConcurrency = 2;
    maxSafeConcurrency = 3;
    aiConcurrency = 1;
    renderConcurrency = cpuCores >= 8 ? 2 : 1;
    tier = "BALANCED_GPU";
    tierLabel = "Balanced Dedicated GPU (2 Pipelined Jobs)";
    recommendationReason = `${gpuName} (${vramGb}GB VRAM) + ${cpuCores} threads: overlap CUDA AI separation/alignment with hardware NVENC encoding.`;
  } else if (cpuCores >= 8 && ramGb >= 15) {
    recommendedConcurrency = 2;
    maxSafeConcurrency = 3;
    aiConcurrency = 1;
    renderConcurrency = 1;
    tier = "MULTI_CORE_CPU";
    tierLabel = "Multi-Core CPU (2 Pipelined Jobs)";
    recommendationReason = `${cpuModel} (${cpuCores} threads) + ${ramGb}GB RAM: overlap AI worker with FFmpeg rendering.`;
  } else {
    recommendedConcurrency = 1;
    maxSafeConcurrency = 2;
    aiConcurrency = 1;
    renderConcurrency = 1;
    tier = "STANDARD_CPU";
    tierLabel = "Standard CPU (1 Safe Stream)";
    recommendationReason = `${cpuModel} (${cpuCores} threads) + ${ramGb}GB RAM: dedicated single-stream execution for stability.`;
  }
  const cpuThreadsPerWorker = Math.max(2, Math.floor(cpuCores / Math.max(1, recommendedConcurrency)));
  const profile = {
    schemaVersion: 2,
    cpuModel,
    cpuCores,
    ramGb,
    hasNvidiaGpu,
    hasCuda: hasNvidiaGpu,
    gpuName,
    vramMb,
    vramGb,
    hasNvenc,
    hasQsv,
    hasAmf,
    hasHevcNvenc,
    hasHevcQsv,
    hasHevcAmf,
    hasRubberband,
    tier,
    tierLabel,
    recommendedConcurrency,
    maxSafeConcurrency,
    aiConcurrency,
    renderConcurrency,
    cpuThreadsPerWorker,
    recommendationReason,
    pythonBin,
    ffmpegAvailable
  };
  cachedProfile = profile;
  try {
    fs22.mkdirSync(tempDir, { recursive: true });
    fs22.writeFileSync(cachePath, JSON.stringify(profile, null, 2), "utf8");
  } catch {
  }
  return profile;
}
function invalidateHardwareCache(tempDir = "") {
  cachedProfile = null;
  if (tempDir) {
    try {
      const cachePath = path22.join(tempDir, "hw_profile_cache.json");
      if (fs22.existsSync(cachePath)) fs22.unlinkSync(cachePath);
    } catch {
    }
  }
}

// server/local/licenseGuard.mjs
import crypto4 from "crypto";

// shared/entitlementPolicy.mjs
var PRO_FEATURES = Object.freeze({
  ai_sync_pro: Object.freeze({
    id: "ai_sync_pro",
    label: "Canh lời AI tự động (Karamax Sync)",
    category: "ai",
    removableForFreeExport: false
  }),
  export_4k_2k: Object.freeze({
    id: "export_4k_2k",
    label: "Xuất video độ phân giải cao (2K / 4K)",
    category: "export",
    removableForFreeExport: true
  }),
  export_60fps: Object.freeze({
    id: "export_60fps",
    label: "Xuất video siêu mượt 60fps",
    category: "export",
    removableForFreeExport: true
  }),
  export_alpha_mov: Object.freeze({
    id: "export_alpha_mov",
    label: "Xuất video nền trong suốt (Alpha ProRes / QTRLE)",
    category: "export",
    removableForFreeExport: true
  }),
  no_watermark: Object.freeze({
    id: "no_watermark",
    label: "Xuất video sạch không hình mờ Karamax",
    category: "export",
    removableForFreeExport: true
  }),
  export_adobe_nle: Object.freeze({
    id: "export_adobe_nle",
    label: "Xuất phụ đề / sang Adobe Premiere & AE (.KMX / .KAX / .ASS)",
    category: "nle",
    removableForFreeExport: false
  }),
  export_capcut: Object.freeze({
    id: "export_capcut",
    label: "Xuất dự án sang CapCut PC",
    category: "nle",
    removableForFreeExport: false
  }),
  export_batch: Object.freeze({
    id: "export_batch",
    label: "Sản xuất hàng loạt (Batch Auto-Pilot)",
    category: "export",
    removableForFreeExport: false
  }),
  pro_intro_card: Object.freeze({
    id: "pro_intro_card",
    label: "Thẻ tiêu đề / Bìa giới thiệu chuyên nghiệp",
    category: "style",
    removableForFreeExport: true
  }),
  pro_blend_effects: Object.freeze({
    id: "pro_blend_effects",
    label: "Hòa trộn màu & Hiệu ứng chuyển cảnh nâng cao",
    category: "style",
    removableForFreeExport: true
  }),
  pro_decorations: Object.freeze({
    id: "pro_decorations",
    label: "Phổ sóng nhạc / Thanh tiến trình / Đồng hồ chạy",
    category: "style",
    removableForFreeExport: true
  }),
  pro_vip_template: Object.freeze({
    id: "pro_vip_template",
    label: "Mẫu Karaoke VIP (Template Pro)",
    category: "template",
    removableForFreeExport: true
  }),
  save_ksproj_pro: Object.freeze({
    id: "save_ksproj_pro",
    label: "Lưu tệp dự án .ksproj chứa tính năng Pro",
    category: "project",
    removableForFreeExport: false
  })
});
var FREE_EXPORT_LIMITS = Object.freeze({
  maxResolution: "1080p",
  maxFps: 30,
  allowedFormats: Object.freeze(["mp4_h264", "mp4_hevc"]),
  requireKaramaxWatermark: true
});
function isProPlanActive(plan, planExpiresAt = null, nowMs = Date.now()) {
  const p = String(plan || "free").toLowerCase();
  if (p !== "pro" && p !== "studio") return false;
  if (!planExpiresAt) return true;
  const expMs = typeof planExpiresAt === "number" ? planExpiresAt : new Date(planExpiresAt).getTime();
  return Number.isFinite(expMs) && expMs > nowMs;
}
function isHighRes(exportConfig = {}) {
  const r = String(exportConfig.resolution || "").toLowerCase();
  if (r.includes("4k") || r.includes("2160") || r.includes("2k") || r.includes("1440")) return true;
  const w = Number(exportConfig.customWidth || exportConfig.width || 0);
  const h = Number(exportConfig.customHeight || exportConfig.height || 0);
  if (w > 0 && h > 0) {
    const longSide = Math.max(w, h);
    const shortSide = Math.min(w, h);
    if (longSide > 1920 || shortSide > 1080) return true;
  }
  return false;
}
function isAlphaFormat(exportConfig = {}) {
  if (exportConfig.alphaMode === true) return true;
  const fm = String(exportConfig.formatMode || exportConfig.alphaCodec || exportConfig.format || "mp4_h264").toLowerCase();
  return fm.includes("alpha") || fm.includes("prores") || fm.includes("qtrle");
}
function detectUsedProFeatures({
  project = {},
  subtitleStyle = null,
  exportConfig = {},
  action = "export_video",
  allowFreeWatermark = false
} = {}) {
  const style = subtitleStyle || project.subtitleStyle || {};
  const kmx = style?.karamax || {};
  const decor = kmx.decoration || {};
  const eff = kmx.effects || {};
  const sub = kmx.subtitle || {};
  const proMeta = project.proMeta || style.proMeta || {};
  const foundIds = /* @__PURE__ */ new Set();
  if (proMeta.usedAiSync || Boolean(proMeta.aiReceipt)) {
    foundIds.add("ai_sync_pro");
  }
  if (style.showIntroCard) {
    foundIds.add("pro_intro_card");
  }
  if (eff.blendMode && String(eff.blendMode).toLowerCase() !== "normal" || sub.blendMode && String(sub.blendMode).toLowerCase() !== "normal" || Boolean(eff.transitionEnabled) || Boolean(eff.transformEnabled)) {
    foundIds.add("pro_blend_effects");
  }
  if (Boolean(decor.spectrumEnabled) || Boolean(decor.progressBarEnabled) || Boolean(decor.timecodeEnabled)) {
    foundIds.add("pro_decorations");
  }
  if (proMeta.templateTier === "pro" || proMeta.templateTier === "studio") {
    foundIds.add("pro_vip_template");
  }
  if (action === "export_video") {
    if (isHighRes(exportConfig)) foundIds.add("export_4k_2k");
    if (Number(exportConfig.fps) > FREE_EXPORT_LIMITS.maxFps) foundIds.add("export_60fps");
    if (isAlphaFormat(exportConfig)) foundIds.add("export_alpha_mov");
    if (!allowFreeWatermark && !exportConfig.forceKaramaxFreeWatermark) {
      foundIds.add("no_watermark");
    }
  } else if (action === "export_adobe") {
    foundIds.add("export_adobe_nle");
  } else if (action === "export_capcut") {
    foundIds.add("export_capcut");
  } else if (action === "export_batch") {
    foundIds.add("export_batch");
  } else if (action === "save_project") {
    if (foundIds.size > 0) {
      foundIds.add("save_ksproj_pro");
    }
  }
  const features = [...foundIds].map((id) => PRO_FEATURES[id]).filter(Boolean);
  const canStripToFreeExport = action === "export_video" && features.length > 0 && features.every((f) => f.removableForFreeExport);
  return {
    action,
    requiresPro: features.length > 0,
    canStripToFreeExport,
    features
  };
}
function getGateDisplayLabel(action) {
  switch (action) {
    case "export_video":
      return "Xuất Video";
    case "save_project":
      return "Lưu dự án (.ksproj)";
    case "export_adobe":
      return "Xuất phụ đề / Adobe Premiere & AE";
    case "export_capcut":
      return "Xuất sang CapCut PC";
    case "export_batch":
      return "Xuất hàng loạt (Batch Auto-Pilot)";
    default:
      return "Tính năng Karamax Pro";
  }
}

// server/local/licenseGuard.mjs
function b64uDecode(str) {
  const s = String(str || "");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - s.length % 4);
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b64, "base64");
}
function verifyEd25519SignedToken(token, publicKeyPem) {
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "NO_TOKEN" };
  }
  if (!publicKeyPem || typeof publicKeyPem !== "string") {
    return { valid: false, reason: "NO_PUBLIC_KEY" };
  }
  try {
    const parts = token.trim().split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { valid: false, reason: "MALFORMED_TOKEN" };
    }
    const [encoded, sigB64] = parts;
    const pubKey = crypto4.createPublicKey(publicKeyPem);
    const sigBuf = b64uDecode(sigB64);
    const canonicalSig = sigBuf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    if (sigBuf.length !== 64 || canonicalSig !== sigB64) {
      return { valid: false, reason: "INVALID_SIGNATURE" };
    }
    const ok = crypto4.verify(null, Buffer.from(encoded, "utf8"), pubKey, sigBuf);
    if (!ok) {
      return { valid: false, reason: "INVALID_SIGNATURE" };
    }
    const payload = JSON.parse(b64uDecode(encoded).toString("utf8"));
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: "VERIFY_ERROR" };
  }
}
function createLicenseGuard({ accountStore }) {
  function isDevBypassEnabled() {
    return process.env.KARASTUDIO_DEV_BYPASS_PRO === "1";
  }
  function verifyLocalLicense(nowMs = Date.now()) {
    const clock = accountStore.checkAndAdvanceClock(nowMs);
    if (clock.tampered) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "CLOCK_ROLLBACK_DETECTED",
        clockTampered: true,
        driftMs: clock.driftMs,
        offlineDaysLeft: 0
      };
    }
    const token = accountStore.getLicenseToken();
    const pubKeyPem = accountStore.getEd25519PublicKeyPem();
    if (!token) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "NO_LICENSE_TOKEN",
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }
    const res = verifyEd25519SignedToken(token, pubKeyPem);
    if (!res.valid || !res.payload) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: res.reason || "INVALID_SIGNATURE",
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }
    const p = res.payload;
    if (p.ver !== 1 || p.typ !== "kmx_license") {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "INVALID_TOKEN_TYPE",
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }
    const expectedDevice = accountStore.getDeviceHash();
    if (!p.deviceHash || String(p.deviceHash) !== String(expectedDevice)) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "DEVICE_MISMATCH",
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }
    const nowSec = Math.floor(nowMs / 1e3);
    const offlineValidUntil = Number(p.offlineValidUntil || 0);
    if (!Number.isFinite(offlineValidUntil) || nowSec > offlineValidUntil) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "OFFLINE_GRACE_EXPIRED",
        email: p.email || null,
        planExpiresAt: p.planExpiresAt || null,
        offlineValidUntil,
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }
    const proActive = isProPlanActive(p.plan, p.planExpiresAt, nowMs);
    const offlineDaysLeft = Math.max(0, Number(((offlineValidUntil - nowSec) / 86400).toFixed(1)));
    return {
      valid: true,
      isPro: proActive,
      plan: proActive ? String(p.plan).toLowerCase() : "free",
      email: p.email || null,
      sub: p.sub || null,
      planExpiresAt: p.planExpiresAt || null,
      offlineValidUntil,
      offlineDaysLeft,
      reason: proActive ? "OK" : "FREE_PLAN",
      clockTampered: false
    };
  }
  function verifyAiReceipt(receiptToken) {
    const pubKeyPem = accountStore.getEd25519PublicKeyPem();
    const res = verifyEd25519SignedToken(receiptToken, pubKeyPem);
    if (!res.valid || res.payload?.typ !== "kmx_ai_receipt") {
      return { valid: false, reason: res.reason || "INVALID_AI_RECEIPT" };
    }
    return { valid: true, payload: res.payload };
  }
  function evaluateOutputGate({
    action = "export_video",
    project = {},
    subtitleStyle = null,
    exportConfig = {},
    allowFreeWatermark = false,
    mediaKeys = null,
    nowMs = Date.now()
  } = {}) {
    if (isDevBypassEnabled()) {
      return {
        allowed: true,
        isPro: true,
        plan: "pro",
        action,
        gateLabel: getGateDisplayLabel(action),
        requiresPro: false,
        canStripToFreeExport: false,
        forceWatermark: false,
        features: [],
        statusCode: 200,
        code: "OK",
        license: { valid: true, isPro: true, plan: "pro", reason: "DEV_BYPASS" }
      };
    }
    const license = verifyLocalLicense(nowMs);
    if (license.isPro) {
      return {
        allowed: true,
        isPro: true,
        plan: license.plan,
        action,
        gateLabel: getGateDisplayLabel(action),
        requiresPro: false,
        canStripToFreeExport: false,
        forceWatermark: false,
        features: [],
        statusCode: 200,
        code: "OK",
        license
      };
    }
    const lookupKeys = mediaKeys || {
      projectId: project?.id || "",
      vocalsPath: project?.vocalsPath || project?.currentVideo?.vocalsPath || "",
      videoPath: project?.videoPath || project?.currentVideo?.filePath || "",
      songTitle: project?.songTitle || project?.name || ""
    };
    const recordedAi = accountStore.findAiUsage(lookupKeys);
    const mergedProMeta = {
      ...project?.proMeta || {},
      ...recordedAi ? { usedAiSync: true, aiReceipt: recordedAi.aiReceipt || project?.proMeta?.aiReceipt || "local_ai" } : {}
    };
    const effectiveProject = {
      ...project || {},
      proMeta: mergedProMeta
    };
    const report = detectUsedProFeatures({
      project: effectiveProject,
      subtitleStyle,
      exportConfig,
      action,
      allowFreeWatermark
    });
    const allowed = !report.requiresPro;
    return {
      allowed,
      isPro: false,
      plan: "free",
      action,
      gateLabel: getGateDisplayLabel(action),
      requiresPro: report.requiresPro,
      canStripToFreeExport: report.canStripToFreeExport,
      forceWatermark: action === "export_video" && allowed,
      features: report.features,
      statusCode: allowed ? 200 : 402,
      code: allowed ? "OK" : "PRO_REQUIRED",
      license
    };
  }
  function enforceOutputGate(res, evaluation) {
    if (evaluation.allowed) return true;
    const names = (evaluation.features || []).map((f) => f.label).join(", ");
    const msg = evaluation.license?.clockTampered ? "Phát hiện đồng hồ hệ thống bị chỉnh lùi. Vui lòng đồng bộ lại giờ Windows và làm mới bản quyền." : `Tính năng yêu cầu gói Karamax Pro (${evaluation.gateLabel}): ${names || "Gói Pro"}.`;
    res.status(402).json({
      ok: false,
      success: false,
      code: "PRO_REQUIRED",
      action: evaluation.action,
      gateLabel: evaluation.gateLabel,
      requiresPro: true,
      canStripToFreeExport: Boolean(evaluation.canStripToFreeExport),
      features: evaluation.features || [],
      licenseReason: evaluation.license?.reason || "FREE_PLAN",
      clockTampered: Boolean(evaluation.license?.clockTampered),
      error: msg,
      message: msg
    });
    return false;
  }
  return {
    verifyLocalLicense,
    verifyAiReceipt,
    evaluateOutputGate,
    enforceOutputGate
  };
}

// shared/runtimePaths.mjs
import fs4 from "fs";
import path4 from "path";
function resolveUnpackedRoot(projectRoot) {
  const envUnpacked = String(process.env.KARASTUDIO_UNPACKED_ROOT || "").trim();
  if (envUnpacked && fs4.existsSync(envUnpacked)) {
    return envUnpacked;
  }
  const raw = String(projectRoot || "").trim();
  if (/\.asar$/i.test(raw)) {
    const candidate = raw.replace(/\.asar$/i, ".asar.unpacked");
    if (fs4.existsSync(candidate)) return candidate;
    return path4.dirname(raw);
  }
  return raw;
}
function resolveSafeCwd(projectRoot) {
  const unpacked = resolveUnpackedRoot(projectRoot);
  if (unpacked && fs4.existsSync(unpacked)) {
    try {
      if (fs4.statSync(unpacked).isDirectory()) return unpacked;
    } catch {
    }
  }
  const raw = String(projectRoot || "").trim();
  if (raw) {
    const parent = path4.dirname(raw);
    if (fs4.existsSync(parent)) return parent;
  }
  return process.cwd();
}

// server/local/projects.mjs
import fs9 from "fs";
import path10 from "path";
function fileExistsSafe(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    return fs9.existsSync(filePath) && fs9.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
function resolveStemWithSiblingFallback(stemPath) {
  if (!stemPath || typeof stemPath !== "string") {
    return { resolvedPath: null, ext: "" };
  }
  if (fileExistsSafe(stemPath)) {
    return { resolvedPath: stemPath, ext: path10.extname(stemPath).toLowerCase() };
  }
  const lower = stemPath.toLowerCase();
  if (lower.endsWith(".wav") || lower.endsWith(".flac")) {
    const altExt = lower.endsWith(".wav") ? ".flac" : ".wav";
    const altPath = stemPath.slice(0, lower.endsWith(".wav") ? -4 : -5) + altExt;
    if (fileExistsSafe(altPath)) {
      return { resolvedPath: altPath, ext: altExt };
    }
  }
  return { resolvedPath: null, ext: "" };
}
function syncStemUrlExtension(url, ext) {
  if (typeof url !== "string" || !url || ext !== ".wav" && ext !== ".flac") {
    return url;
  }
  return url.replace(/\.(wav|flac)(\?.*)?$/i, `${ext}$2`);
}
function sanitizeProjectForRestore(project) {
  const clone = { ...project };
  if (clone.currentVideo && typeof clone.currentVideo === "object") {
    const hasMainFile = fileExistsSafe(clone.currentVideo.filePath);
    const hasAudioSrc = fileExistsSafe(clone.currentVideo.audioSourcePath);
    clone.currentVideo = {
      ...clone.currentVideo,
      isMissing: !hasMainFile,
      audioSourcePath: hasAudioSrc ? clone.currentVideo.audioSourcePath : null
    };
  }
  if (clone.backgroundVideo && typeof clone.backgroundVideo === "object") {
    const hasBgFile = fileExistsSafe(clone.backgroundVideo.filePath);
    clone.backgroundVideo = {
      ...clone.backgroundVideo,
      isMissing: !hasBgFile
    };
  }
  if (clone.externalBeatTrack && typeof clone.externalBeatTrack === "object") {
    const hasExtPath = typeof clone.externalBeatTrack.filePath === "string" && clone.externalBeatTrack.filePath.length > 0;
    clone.externalBeatTrack = {
      ...clone.externalBeatTrack,
      isMissing: hasExtPath ? !fileExistsSafe(clone.externalBeatTrack.filePath) : false
    };
  }
  if (Array.isArray(clone.audioTracks)) {
    clone.audioTracks = clone.audioTracks.map((trk) => {
      if (!trk || typeof trk !== "object") return trk;
      const hasTrkPath = typeof trk.filePath === "string" && trk.filePath.length > 0;
      return {
        ...trk,
        isMissing: hasTrkPath ? !fileExistsSafe(trk.filePath) : false
      };
    });
  }
  const inst = resolveStemWithSiblingFallback(clone.instrumentalPath);
  if (!inst.resolvedPath) {
    clone.instrumentalPath = null;
    clone.instrumentalUrl = null;
    clone.instrumentalWaveform = [];
    if (clone.activeAudioTrack === "beat") {
      clone.activeAudioTrack = "original";
    }
  } else {
    clone.instrumentalPath = inst.resolvedPath;
    clone.instrumentalUrl = syncStemUrlExtension(clone.instrumentalUrl, inst.ext);
  }
  const voc = resolveStemWithSiblingFallback(clone.vocalsPath);
  if (!voc.resolvedPath) {
    clone.vocalsPath = null;
    clone.vocalsUrl = null;
    clone.vocalsWaveform = [];
  } else {
    clone.vocalsPath = voc.resolvedPath;
    clone.vocalsUrl = syncStemUrlExtension(clone.vocalsUrl, voc.ext);
  }
  if (typeof clone.vocalsDryPath === "string" && clone.vocalsDryPath) {
    const dry = resolveStemWithSiblingFallback(clone.vocalsDryPath);
    if (!dry.resolvedPath) {
      clone.vocalsDryPath = null;
      clone.vocalsDryUrl = null;
    } else {
      clone.vocalsDryPath = dry.resolvedPath;
      clone.vocalsDryUrl = syncStemUrlExtension(clone.vocalsDryUrl, dry.ext);
    }
  }
  if (typeof clone.customLyricsText === "string" && clone.customLyricsText) {
    clone.customLyricsText = sanitizeHomoglyphsAndUnicode(clone.customLyricsText);
  }
  if (Array.isArray(clone.lyricsLines) && clone.lyricsLines.length > 0) {
    clone.lyricsLines = clone.lyricsLines.map((l2) => {
      if (!l2 || typeof l2 !== "object") return l2;
      const cleanText = typeof l2.text === "string" ? sanitizeHomoglyphsAndUnicode(l2.text) : l2.text;
      const cleanSylls = Array.isArray(l2.syllables) ? l2.syllables.map((sy) => sy && typeof sy.text === "string" ? { ...sy, text: sanitizeHomoglyphsAndUnicode(sy.text) } : sy) : l2.syllables;
      return { ...l2, text: cleanText, syllables: cleanSylls };
    });
  }
  return clone;
}
var ProjectWorkspaceStore = class {
  projectsDir;
  workspaceFile;
  batchDir;
  batchStateFile;
  constructor(projectRoot) {
    this.projectsDir = path10.join(projectRoot, "projects");
    this.workspaceFile = path10.join(this.projectsDir, "workspace_autosave.json");
    this.batchDir = path10.join(this.projectsDir, "batch");
    this.batchStateFile = path10.join(this.projectsDir, "batch_state.json");
    fs9.mkdirSync(this.projectsDir, { recursive: true });
    fs9.mkdirSync(this.batchDir, { recursive: true });
  }
  getWorkspaceFilePath() {
    return this.workspaceFile;
  }
  getBatchProjectFilePath(projectId) {
    const safeId = String(projectId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 96);
    if (!safeId) throw new Error("Invalid batch projectId");
    return path10.join(this.batchDir, `${safeId}.ksproj`);
  }
  loadBatchState() {
    try {
      if (!fs9.existsSync(this.batchStateFile)) return null;
      const raw = fs9.readFileSync(this.batchStateFile, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const queue = Array.isArray(parsed.batchQueue) ? parsed.batchQueue : [];
      return {
        version: Number(parsed.version) || 2,
        batchQueue: queue,
        batchConfig: parsed.batchConfig && typeof parsed.batchConfig === "object" ? parsed.batchConfig : null,
        savedAt: Number(parsed.savedAt) || Date.now()
      };
    } catch {
      return null;
    }
  }
  saveBatchState(snapshot) {
    const payload = {
      version: 2,
      batchQueue: Array.isArray(snapshot?.batchQueue) ? snapshot.batchQueue : [],
      batchConfig: snapshot?.batchConfig && typeof snapshot.batchConfig === "object" ? snapshot.batchConfig : {},
      savedAt: Date.now()
    };
    fs9.mkdirSync(this.projectsDir, { recursive: true });
    const tmpFile = `${this.batchStateFile}.tmp.${process.pid}.${Date.now()}`;
    fs9.writeFileSync(tmpFile, JSON.stringify(payload), "utf8");
    fs9.renameSync(tmpFile, this.batchStateFile);
    return payload;
  }
  saveBatchProject(projectId, project) {
    fs9.mkdirSync(this.batchDir, { recursive: true });
    const filePath = this.getBatchProjectFilePath(projectId);
    const payload = {
      format: "karastudio-project",
      version: 1,
      origin: "batch",
      savedAt: Date.now(),
      project: { ...project, id: projectId, origin: "batch" }
    };
    const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs9.writeFileSync(tmpFile, JSON.stringify(payload), "utf8");
    fs9.renameSync(tmpFile, filePath);
    return { filePath, savedAt: payload.savedAt };
  }
  loadBatchProject(projectId) {
    const filePath = this.getBatchProjectFilePath(projectId);
    if (!fileExistsSafe(filePath)) return null;
    const raw = fs9.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const project = parsed?.project || (parsed?.id ? parsed : void 0);
    if (!project || typeof project.id !== "string") return null;
    return sanitizeProjectForRestore(project);
  }
  deleteBatchProject(projectId) {
    try {
      const filePath = this.getBatchProjectFilePath(projectId);
      if (fs9.existsSync(filePath)) {
        fs9.unlinkSync(filePath);
        return true;
      }
    } catch {
    }
    return false;
  }
  loadWorkspace() {
    try {
      if (!fs9.existsSync(this.workspaceFile)) return null;
      const raw = fs9.readFileSync(this.workspaceFile, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.projects) || parsed.projects.length === 0) {
        return null;
      }
      const sanitizedProjects = parsed.projects.filter((p) => Boolean(p && typeof p.id === "string")).map((p) => sanitizeProjectForRestore(p));
      if (sanitizedProjects.length === 0) return null;
      const activeExists = sanitizedProjects.some((p) => p.id === parsed.activeProjectId);
      return {
        version: Number(parsed.version) || 1,
        activeProjectId: activeExists ? String(parsed.activeProjectId) : sanitizedProjects[0].id,
        projects: sanitizedProjects,
        savedAt: Number(parsed.savedAt) || Date.now()
      };
    } catch {
      return null;
    }
  }
  saveWorkspace(snapshot) {
    const projects = Array.isArray(snapshot.projects) ? snapshot.projects : [];
    const activeProjectId = snapshot.activeProjectId && projects.some((p) => p.id === snapshot.activeProjectId) ? snapshot.activeProjectId : projects[0]?.id || "";
    const payload = {
      version: 1,
      activeProjectId,
      projects,
      savedAt: Date.now()
    };
    fs9.mkdirSync(this.projectsDir, { recursive: true });
    const tmpFile = `${this.workspaceFile}.tmp.${process.pid}.${Date.now()}`;
    fs9.writeFileSync(tmpFile, JSON.stringify(payload), "utf8");
    fs9.renameSync(tmpFile, this.workspaceFile);
    return payload;
  }
  saveSingleProjectFile(filePath, project) {
    const dir = path10.dirname(filePath);
    fs9.mkdirSync(dir, { recursive: true });
    const payload = {
      format: "karastudio-project",
      version: 1,
      savedAt: Date.now(),
      project
    };
    fs9.writeFileSync(filePath, JSON.stringify(payload, null, 2), "utf8");
  }
  loadSingleProjectFile(filePath) {
    if (!fileExistsSafe(filePath)) {
      throw new Error("Không tìm thấy file dự án.");
    }
    const raw = fs9.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const project = parsed?.project || (parsed?.id ? parsed : void 0);
    if (!project || typeof project.id !== "string") {
      throw new Error("File dự án (.ksproj) không đúng định dạng.");
    }
    return sanitizeProjectForRestore(project);
  }
};

// server/local/pythonDaemon.mjs
import { execSync as execSync2, spawn as spawn3 } from "child_process";
import fs6 from "fs";
import path7 from "path";
import { StringDecoder } from "string_decoder";
var DaemonCancelledError = class extends Error {
  constructor(message = "Python daemon job was cancelled by user") {
    super(message);
    this.name = "DaemonCancelledError";
  }
};
var DaemonTransportError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "DaemonTransportError";
  }
};
var DaemonTimeoutError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "DaemonTimeoutError";
  }
};
var DaemonRpcError = class extends Error {
  code;
  data;
  constructor(message, code = -32e3, data) {
    super(message);
    this.name = "DaemonRpcError";
    this.code = code;
    this.data = data;
  }
};
var MAX_STDERR_TAIL_CHARS = 4096;
var MAX_CANCELLED_JOBS = 500;
function killChildProcessSync(proc) {
  if (!proc || proc.killed || !proc.pid) return;
  try {
    if (process.platform === "win32") {
      execSync2(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore", timeout: 2e3 });
    } else {
      proc.kill("SIGKILL");
    }
  } catch {
    try {
      proc.kill();
    } catch {
    }
  }
}
var PythonDaemonManager = class {
  projectRoot;
  scriptPath;
  resolvePythonBin;
  buildEnv;
  redactSecret;
  idleTimeoutSec;
  onLog;
  proc = null;
  activePyBin = null;
  stdoutDecoder = new StringDecoder("utf8");
  stderrDecoder = new StringDecoder("utf8");
  stdoutCarry = "";
  stderrTail = "";
  stderrCarry = "";
  seq = 0;
  queueTail = Promise.resolve();
  inFlight = /* @__PURE__ */ new Map();
  cancelledJobs = /* @__PURE__ */ new Set();
  constructor(options) {
    this.projectRoot = options.projectRoot;
    this.scriptPath = options.scriptPath || path7.join(options.projectRoot, "python_worker", "ai_daemon.py");
    this.resolvePythonBin = options.resolvePythonBin;
    this.buildEnv = options.buildEnv;
    this.redactSecret = options.redactSecret || ((text) => text);
    this.idleTimeoutSec = options.idleTimeoutSec;
    this.onLog = options.onLog;
  }
  getScriptPath() {
    return this.scriptPath;
  }
  getPid() {
    return this.proc && !this.proc.killed && this.proc.pid ? this.proc.pid : null;
  }
  isRunning() {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null && this.proc.stdin?.writable);
  }
  isJobCancelled(jobId) {
    return Boolean(jobId && this.cancelledJobs.has(jobId));
  }
  markJobCancelled(jobId) {
    if (this.cancelledJobs.has(jobId)) return;
    if (this.cancelledJobs.size >= MAX_CANCELLED_JOBS) {
      const oldest = this.cancelledJobs.values().next().value;
      if (oldest) this.cancelledJobs.delete(oldest);
    }
    this.cancelledJobs.add(jobId);
  }
  safeRedact(text) {
    try {
      return this.redactSecret(text);
    } catch {
      return text;
    }
  }
  rejectAllInFlight(makeError) {
    for (const entry of [...this.inFlight.values()]) {
      if (entry.settled) continue;
      entry.settled = true;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      this.inFlight.delete(entry.id);
      entry.reject(makeError(entry));
    }
  }
  resetProcess(reason) {
    const procToKill = this.proc;
    this.proc = null;
    this.activePyBin = null;
    this.stdoutDecoder = new StringDecoder("utf8");
    this.stderrDecoder = new StringDecoder("utf8");
    this.stdoutCarry = "";
    this.stderrCarry = "";
    if (procToKill) {
      killChildProcessSync(procToKill);
    }
    if (reason) {
      const safeReason = this.safeRedact(reason);
      this.rejectAllInFlight(
        (entry) => entry.cancelled ? new DaemonCancelledError() : new DaemonTransportError(safeReason)
      );
    }
  }
  handleStdoutChunk(chunk) {
    this.stdoutCarry += typeof chunk === "string" ? chunk : this.stdoutDecoder.write(chunk);
    const lines = this.stdoutCarry.split(/\r?\n/);
    this.stdoutCarry = lines.pop() || "";
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      let msg;
      try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("JSON message is not an object");
        }
        msg = parsed;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.resetProcess(`Daemon malformed stdout JSON: ${errMsg}`);
        return;
      }
      if (msg.method === "progress" && msg.params && typeof msg.params === "object") {
        const p = msg.params;
        const targetId = p.id !== void 0 && p.id !== null ? String(p.id) : "";
        const entry = targetId ? this.inFlight.get(targetId) : void 0;
        if (entry && !entry.settled && !entry.cancelled) {
          const pct = Number(p.progress);
          const message = this.safeRedact(String(p.message ?? ""));
          try {
            entry.onProgress?.(Number.isFinite(pct) ? pct : 0, message);
          } catch {
          }
        }
        continue;
      }
      if (msg.id !== void 0 && msg.id !== null) {
        const reqId = String(msg.id);
        const entry = this.inFlight.get(reqId);
        if (!entry || entry.settled) continue;
        entry.settled = true;
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        this.inFlight.delete(reqId);
        if (entry.cancelled) {
          entry.reject(new DaemonCancelledError());
          continue;
        }
        if (msg.error && typeof msg.error === "object") {
          const rpcErr = msg.error;
          const errMessage = this.safeRedact(String(rpcErr.message || "Unknown Python daemon RPC error"));
          const code = typeof rpcErr.code === "number" ? rpcErr.code : -32e3;
          entry.reject(new DaemonRpcError(errMessage, code, rpcErr.data));
        } else {
          const resultObj = msg.result && typeof msg.result === "object" && !Array.isArray(msg.result) ? msg.result : {};
          entry.resolve(resultObj);
        }
      }
    }
  }
  handleStderrChunk(chunk) {
    const raw = typeof chunk === "string" ? chunk : this.stderrDecoder.write(chunk);
    const redacted = this.safeRedact(raw);
    this.stderrTail = (this.stderrTail + redacted).slice(-MAX_STDERR_TAIL_CHARS);
    if (this.onLog) {
      this.stderrCarry += redacted;
      const lines = this.stderrCarry.split(/\r?\n/);
      this.stderrCarry = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) {
          try {
            this.onLog(trimmed);
          } catch {
          }
        }
      }
    }
  }
  ensureStarted() {
    if (!fs6.existsSync(this.scriptPath)) {
      throw new DaemonTransportError(`Daemon script not found: ${this.scriptPath}`);
    }
    const pyBin = this.resolvePythonBin();
    if (this.isRunning() && this.activePyBin === pyBin && this.proc) {
      return this.proc;
    }
    if (this.proc) {
      this.resetProcess("Restarting daemon due to Python binary change or dead pipe");
    }
    const args = [this.scriptPath];
    if (typeof this.idleTimeoutSec === "number" && Number.isFinite(this.idleTimeoutSec) && this.idleTimeoutSec > 0) {
      args.push("--idle-timeout", String(this.idleTimeoutSec));
    }
    this.stderrTail = "";
    this.stderrCarry = "";
    this.stdoutCarry = "";
    const proc = spawn3(pyBin, args, {
      cwd: this.projectRoot,
      env: this.buildEnv(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.proc = proc;
    this.activePyBin = pyBin;
    proc.stderr?.on("data", (chunk) => {
      this.handleStderrChunk(chunk);
    });
    proc.stdout?.on("data", (chunk) => {
      if (this.proc !== proc) return;
      this.handleStdoutChunk(chunk);
    });
    proc.stdin?.on("error", (err) => {
      if (this.proc !== proc) return;
      this.resetProcess(`Daemon stdin pipe error: ${err instanceof Error ? err.message : String(err)}`);
    });
    proc.once("error", (err) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.activePyBin = null;
      const detail = this.safeRedact(err instanceof Error ? err.message : String(err));
      this.rejectAllInFlight(
        (entry) => entry.cancelled ? new DaemonCancelledError() : new DaemonTransportError(`Daemon spawn error: ${detail}`)
      );
    });
    proc.once("close", (code, signal) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.activePyBin = null;
      const tail = this.stderrTail.slice(-400).trim();
      const detail = tail ? ` (stderr: ${tail})` : "";
      this.rejectAllInFlight(
        (entry) => entry.cancelled ? new DaemonCancelledError() : new DaemonTransportError(
          `Daemon exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${detail}`
        )
      );
    });
    return proc;
  }
  call(method, params = {}, options = {}) {
    if (this.isJobCancelled(options.jobId)) {
      return Promise.reject(new DaemonCancelledError());
    }
    const run = async () => {
      if (this.isJobCancelled(options.jobId)) {
        throw new DaemonCancelledError();
      }
      const proc = this.ensureStarted();
      if (!proc.stdin || !proc.stdin.writable) {
        this.resetProcess("Daemon stdin is not writable");
        throw new DaemonTransportError("Daemon stdin is not writable");
      }
      const reqId = `req_${++this.seq}_${Date.now()}`;
      const defaultTimeout = method === "ping" || method === "health" || method === "unload" || method === "shutdown" ? 15e3 : 6e5;
      const timeoutMs = typeof options.timeoutMs === "number" && options.timeoutMs > 0 ? options.timeoutMs : defaultTimeout;
      return await new Promise((resolve, reject) => {
        const entry = {
          id: reqId,
          jobId: options.jobId,
          onProgress: options.onProgress,
          resolve,
          reject,
          timer: null,
          cancelled: false,
          settled: false
        };
        entry.timer = setTimeout(() => {
          if (entry.settled) return;
          entry.settled = true;
          this.inFlight.delete(reqId);
          const tail = this.safeRedact(this.stderrTail.slice(-300).trim());
          this.resetProcess();
          reject(
            new DaemonTimeoutError(
              `Daemon call '${method}' timed out after ${timeoutMs}ms${tail ? ` (${tail})` : ""}`
            )
          );
        }, timeoutMs);
        entry.timer.unref?.();
        this.inFlight.set(reqId, entry);
        const payload = JSON.stringify({
          jsonrpc: "2.0",
          id: reqId,
          method,
          params
        });
        try {
          proc.stdin.write(`${payload}
`, "utf8", (writeErr) => {
            if (writeErr && !entry.settled) {
              entry.settled = true;
              if (entry.timer) {
                clearTimeout(entry.timer);
                entry.timer = null;
              }
              this.inFlight.delete(reqId);
              this.resetProcess(`Daemon stdin write error: ${writeErr.message}`);
              reject(new DaemonTransportError(this.safeRedact(writeErr.message)));
            }
          });
        } catch (err) {
          if (!entry.settled) {
            entry.settled = true;
            if (entry.timer) {
              clearTimeout(entry.timer);
              entry.timer = null;
            }
            this.inFlight.delete(reqId);
            const msg = this.safeRedact(err instanceof Error ? err.message : String(err));
            this.resetProcess(`Daemon stdin write failed: ${msg}`);
            reject(new DaemonTransportError(msg));
          }
        }
      });
    };
    const resultPromise = this.queueTail.then(run, run);
    this.queueTail = resultPromise.then(
      () => void 0,
      () => void 0
    );
    return resultPromise;
  }
  cancelJob(jobId) {
    if (jobId) {
      this.markJobCancelled(jobId);
    }
    let killedTarget = false;
    for (const entry of [...this.inFlight.values()]) {
      if (!jobId || entry.jobId === jobId) {
        entry.cancelled = true;
        killedTarget = true;
        if (!entry.settled) {
          entry.settled = true;
          if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
          }
          this.inFlight.delete(entry.id);
          entry.reject(new DaemonCancelledError());
        }
      }
    }
    if (killedTarget || !jobId) {
      this.resetProcess();
    }
  }
  terminate() {
    for (const entry of [...this.inFlight.values()]) {
      entry.cancelled = true;
      if (!entry.settled) {
        entry.settled = true;
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        this.inFlight.delete(entry.id);
        entry.reject(new DaemonCancelledError("Python daemon terminated"));
      }
    }
    this.resetProcess();
  }
};

// server/local/semaphore.mjs
var AsyncSemaphore = class {
  maxConcurrency;
  activeCount = 0;
  queue = [];
  reservedSlots = /* @__PURE__ */ new Map();
  constructor(maxConcurrency = 1) {
    this.maxConcurrency = Math.max(1, Math.floor(maxConcurrency));
  }
  get max() {
    return this.maxConcurrency;
  }
  get active() {
    return this.activeCount;
  }
  get pending() {
    return this.queue.length;
  }
  get reservedCount() {
    return this.reservedSlots.size;
  }
  setMaxConcurrency(n) {
    this.maxConcurrency = Math.max(1, Math.floor(n));
    this.drain();
  }
  acquire(jobId = null, priority = 0) {
    if (jobId && this.reservedSlots.has(jobId)) {
      const timer = this.reservedSlots.get(jobId);
      clearTimeout(timer);
      this.reservedSlots.delete(jobId);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push({ resolve, jobId, priority: Number(priority) || 0 });
      if (this.queue.length > 1) {
        this.queue.sort((a, b) => b.priority - a.priority);
      }
      this.drain();
    });
  }
  releaseWithHandoff(jobId, ttlMs = 5e3) {
    if (!jobId) {
      this.release();
      return;
    }
    const existingIdx = this.queue.findIndex((item) => item.jobId === jobId);
    if (existingIdx !== -1) {
      const [nextItem] = this.queue.splice(existingIdx, 1);
      nextItem.resolve();
      return;
    }
    const prevTimer = this.reservedSlots.get(jobId);
    if (prevTimer) {
      clearTimeout(prevTimer);
    }
    const timer = setTimeout(() => {
      if (this.reservedSlots.has(jobId)) {
        this.reservedSlots.delete(jobId);
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.drain();
      }
    }, Math.max(50, ttlMs));
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    this.reservedSlots.set(jobId, timer);
  }
  release() {
    this.activeCount = Math.max(0, this.activeCount - 1);
    this.drain();
  }
  clearReservations() {
    for (const timer of this.reservedSlots.values()) {
      clearTimeout(timer);
    }
    const released = this.reservedSlots.size;
    this.reservedSlots.clear();
    this.activeCount = Math.max(0, this.activeCount - released);
    this.drain();
  }
  drain() {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      this.activeCount++;
      const next = this.queue.shift();
      next.resolve();
    }
  }
};

// server/local/tempGc.mjs
import fs10 from "fs";
import path11 from "path";
var DEFAULT_MAX_AGE_DAYS = 7;
var MS_PER_DAY = 864e5;
var PROTECTED_SYSTEM_CACHE_NAMES = /* @__PURE__ */ new Set([
  "thumbs_cache",
  "hw_profile_cache.json",
  "loinhacsong_index.json",
  "loinhacsong_pages_cache.json",
  "lyricsvn_cache.json",
  "lrclib_cache.json",
  "lyrics_online_cache.json",
  "lyrics_pool_cache.json",
  "lyrics_cache"
]);
var ORPHAN_ROOT_FILE_PREFIXES = [
  "audio_source_",
  "thumb_",
  "karaoke_",
  "whisper_",
  "spotter_",
  "dtw_",
  "ctc_",
  "lrc_hint_",
  "gemini_"
];
var ORPHAN_ROOT_DIR_PREFIXES = ["fonts_", "proxy_cache"];
function isProtectedSystemCacheEntry(name) {
  const lower = name.toLowerCase();
  if (PROTECTED_SYSTEM_CACHE_NAMES.has(lower)) return true;
  if (lower.endsWith("_cache.json") || lower.endsWith("_index.json")) return true;
  return false;
}
function isTargetOrphanRootEntry(name, isDir) {
  if (isProtectedSystemCacheEntry(name)) return false;
  const lower = name.toLowerCase();
  if (isDir) {
    return ORPHAN_ROOT_DIR_PREFIXES.some((p) => lower.startsWith(p));
  }
  return ORPHAN_ROOT_FILE_PREFIXES.some((p) => lower.startsWith(p));
}
function safeDecodeUriComponent(val) {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}
function extractTempReferencesFromString(raw, normalizedTempDir, outSessions, outRootFiles) {
  if (!raw || typeof raw !== "string") return;
  const variants = [raw.replace(/\\/g, "/")];
  let cur = variants[0];
  for (let i = 0; i < 3; i++) {
    const decoded = safeDecodeUriComponent(cur).replace(/\\/g, "/");
    if (decoded === cur) break;
    variants.push(decoded);
    cur = decoded;
  }
  for (const s of variants) {
    if (normalizedTempDir) {
      const lowerS = s.toLowerCase();
      const lowerTemp = normalizedTempDir.toLowerCase();
      const idx = lowerS.indexOf(lowerTemp);
      if (idx >= 0) {
        const after = s.slice(idx + normalizedTempDir.length).replace(/^\/+/, "");
        const seg = after.split(/[/?#&]/)[0].trim();
        if (seg) {
          if (seg.startsWith("session_")) outSessions.add(seg);
          else if (seg.startsWith("audio_source_") || seg.startsWith("thumb_")) outRootFiles.add(seg);
        }
      }
    }
    const tempSessRe = /(?:^|\/)temp\/(session_[^/?#&"']+?)(?=\/|$|\?|#|&|"|')/gi;
    let m;
    while ((m = tempSessRe.exec(s)) !== null) {
      const candidate = (m[1] || "").trim();
      if (candidate) outSessions.add(candidate);
    }
    const standaloneSessRe = /(?:^|\/)(session_[a-z0-9_ -]+?)(?=\/|$|\?|#|&)/gi;
    while ((m = standaloneSessRe.exec(s)) !== null) {
      const candidate = (m[1] || "").trim();
      if (candidate) outSessions.add(candidate);
    }
    const tempRootRe = /(?:^|\/)temp\/((?:audio_source_|thumb_)[^/?#&\s"']+)/gi;
    while ((m = tempRootRe.exec(s)) !== null) {
      if (m[1]) outRootFiles.add(m[1]);
    }
    const tailRootRe = /(?:^|\/)((?:audio_source_|thumb_)[a-zA-Z0-9_.-]+)$/;
    const tm = tailRootRe.exec(s);
    if (tm?.[1]) outRootFiles.add(tm[1]);
  }
}
function collectRefsFromProjectObject(obj, reason, normalizedTempDir, protectedSessions, protectedRootFiles, depth = 0) {
  if (depth > 16 || obj === null || obj === void 0) return;
  if (typeof obj === "string") {
    const sess = /* @__PURE__ */ new Set();
    const roots = /* @__PURE__ */ new Set();
    extractTempReferencesFromString(obj, normalizedTempDir, sess, roots);
    for (const s of sess) {
      if (!protectedSessions.has(s)) protectedSessions.set(s, reason);
    }
    for (const r of roots) {
      if (!protectedRootFiles.has(r)) protectedRootFiles.set(r, reason);
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      collectRefsFromProjectObject(item, reason, normalizedTempDir, protectedSessions, protectedRootFiles, depth + 1);
    }
    return;
  }
  if (typeof obj === "object") {
    for (const val of Object.values(obj)) {
      collectRefsFromProjectObject(val, reason, normalizedTempDir, protectedSessions, protectedRootFiles, depth + 1);
    }
  }
}
function collectKsprojFiles(dir, depth = 0, out = []) {
  if (depth > 12) return out;
  const entries = fs10.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path11.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
        collectKsprojFiles(fullPath, depth + 1, out);
      }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".ksproj")) {
      out.push(fullPath);
    }
  }
  return out;
}
function collectProtectedReferences(options) {
  const protectedSessions = /* @__PURE__ */ new Map();
  const protectedRootFiles = /* @__PURE__ */ new Map();
  const normalizedTempDir = path11.resolve(options.tempDir).replace(/\\/g, "/").replace(/\/+$/, "");
  if (options.activeSessionIds) {
    for (const raw of options.activeSessionIds) {
      const s = String(raw || "").trim();
      if (s) protectedSessions.set(s, "active_job");
    }
  }
  if (options.activeRootFiles) {
    for (const raw of options.activeRootFiles) {
      const r = String(raw || "").trim();
      if (r) protectedRootFiles.set(r, "active_job");
    }
  }
  const projectsDir = options.projectsDir;
  if (!projectsDir || !fs10.existsSync(projectsDir)) {
    return { protectedSessions, protectedRootFiles };
  }
  const autosavePath = path11.join(projectsDir, "workspace_autosave.json");
  if (fs10.existsSync(autosavePath)) {
    try {
      const raw = fs10.readFileSync(autosavePath, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.projects)) {
        return {
          protectedSessions,
          protectedRootFiles,
          abortedReason: "workspace_autosave.json không đúng cấu trúc hợp lệ (thiếu mảng projects)."
        };
      }
      for (const proj of parsed.projects) {
        collectRefsFromProjectObject(
          proj,
          "workspace_autosave",
          normalizedTempDir,
          protectedSessions,
          protectedRootFiles
        );
      }
    } catch (err) {
      return {
        protectedSessions,
        protectedRootFiles,
        abortedReason: `Không thể đọc/phân tích workspace_autosave.json: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }
  let ksprojFiles;
  try {
    ksprojFiles = collectKsprojFiles(projectsDir);
  } catch (err) {
    return {
      protectedSessions,
      protectedRootFiles,
      abortedReason: `Không thể quét thư mục dự án: ${err instanceof Error ? err.message : String(err)}`
    };
  }
  for (const ksFile of ksprojFiles) {
    try {
      const raw = fs10.readFileSync(ksFile, "utf8");
      const parsed = JSON.parse(raw);
      const projectObj = parsed && typeof parsed === "object" && parsed.project && typeof parsed.project === "object" ? parsed.project : parsed && typeof parsed === "object" && typeof parsed.id === "string" ? parsed : null;
      if (!projectObj) {
        return {
          protectedSessions,
          protectedRootFiles,
          abortedReason: `Tệp dự án ${path11.basename(ksFile)} không đúng định dạng hợp lệ.`
        };
      }
      collectRefsFromProjectObject(
        projectObj,
        "ksproj",
        normalizedTempDir,
        protectedSessions,
        protectedRootFiles
      );
    } catch (err) {
      return {
        protectedSessions,
        protectedRootFiles,
        abortedReason: `Không thể đọc/phân tích ${path11.basename(ksFile)}: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }
  return { protectedSessions, protectedRootFiles };
}
function measureEntrySafe(targetPath) {
  let bytes = 0;
  let fileCount = 0;
  try {
    const stat = fs10.lstatSync(targetPath);
    if (stat.isSymbolicLink()) return { bytes: 0, fileCount: 0 };
    if (stat.isFile()) return { bytes: stat.size, fileCount: 1 };
    if (!stat.isDirectory()) return { bytes: 0, fileCount: 0 };
    const entries = fs10.readdirSync(targetPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path11.join(targetPath, entry.name);
      if (entry.isFile()) {
        try {
          bytes += fs10.lstatSync(fullPath).size;
          fileCount += 1;
        } catch {
        }
      } else if (entry.isDirectory()) {
        const sub = measureEntrySafe(fullPath);
        bytes += sub.bytes;
        fileCount += sub.fileCount;
      }
    }
  } catch {
  }
  return { bytes, fileCount };
}
function getLatestMtimeMsSafe(targetPath, fallbackNowMs) {
  let latest = 0;
  try {
    const rootStat = fs10.lstatSync(targetPath);
    if (rootStat.isSymbolicLink()) return fallbackNowMs;
    latest = rootStat.mtimeMs;
    if (!rootStat.isDirectory()) return latest;
  } catch {
    return fallbackNowMs;
  }
  const walk = (dir, depth) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs10.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path11.join(dir, entry.name);
      try {
        const st = fs10.lstatSync(fullPath);
        if (st.isSymbolicLink()) continue;
        if (st.mtimeMs > latest) latest = st.mtimeMs;
        if (st.isDirectory()) {
          walk(fullPath, depth + 1);
        }
      } catch {
      }
    }
  };
  walk(targetPath, 0);
  return latest || fallbackNowMs;
}
function computeAgeDays(mtimeMs, nowMs) {
  const raw = Math.max(0, (nowMs - mtimeMs) / MS_PER_DAY);
  return Number(raw.toFixed(4));
}
function deleteDirContentsSafely(dirPath) {
  let deletedFiles = 0;
  let freedBytes = 0;
  let skippedLockedCount = 0;
  let entries;
  try {
    entries = fs10.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    const code = err?.code;
    if (code === "ENOENT") {
      return { deletedFiles: 0, freedBytes: 0, skippedLockedCount: 0, removedDir: true };
    }
    return { deletedFiles: 0, freedBytes: 0, skippedLockedCount: 1, removedDir: false };
  }
  for (const entry of entries) {
    const fullPath = path11.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        fs10.unlinkSync(fullPath);
      } catch {
        try {
          fs10.rmdirSync(fullPath);
        } catch {
        }
      }
      continue;
    }
    if (entry.isDirectory()) {
      const sub = deleteDirContentsSafely(fullPath);
      deletedFiles += sub.deletedFiles;
      freedBytes += sub.freedBytes;
      skippedLockedCount += sub.skippedLockedCount;
    } else if (entry.isFile()) {
      let fileSize = 0;
      try {
        fileSize = fs10.lstatSync(fullPath).size;
      } catch {
        fileSize = 0;
      }
      try {
        fs10.unlinkSync(fullPath);
        deletedFiles += 1;
        freedBytes += fileSize;
      } catch (err) {
        const code = err?.code;
        if (code !== "ENOENT") {
          skippedLockedCount += 1;
        }
      }
    }
  }
  let removedDir = false;
  try {
    fs10.rmdirSync(dirPath);
    removedDir = true;
  } catch (err) {
    const code = err?.code;
    if (code === "ENOENT") {
      removedDir = true;
    } else {
      skippedLockedCount += 1;
    }
  }
  return { deletedFiles, freedBytes, skippedLockedCount, removedDir };
}
function getTempStats(options) {
  const { tempDir, projectsDir, maxAgeDays = DEFAULT_MAX_AGE_DAYS } = options;
  const nowMs = options.nowMs ?? Date.now();
  const warnings = [];
  const protection = collectProtectedReferences({
    tempDir,
    projectsDir,
    activeSessionIds: options.activeSessionIds,
    activeRootFiles: options.activeRootFiles
  });
  if (protection.abortedReason) {
    warnings.push(protection.abortedReason);
  }
  let totalBytes = 0;
  let totalFiles = 0;
  let protectedSessions = 0;
  let orphanSessions = 0;
  let orphanOver7DaysCount = 0;
  let reclaimableBytes = 0;
  let cleanableBytes = 0;
  const sessions = [];
  if (!tempDir || !fs10.existsSync(tempDir)) {
    return {
      ok: true,
      tempDir,
      totalBytes: 0,
      totalFiles: 0,
      totalSessions: 0,
      protectedSessions: 0,
      orphanSessions: 0,
      orphanOver7DaysCount: 0,
      reclaimableBytes: 0,
      cleanableBytes: 0,
      sessions: [],
      ...warnings.length > 0 ? { warnings } : {}
    };
  }
  let rootEntries = [];
  try {
    rootEntries = fs10.readdirSync(tempDir, { withFileTypes: true });
  } catch (err) {
    warnings.push(`Không thể đọc thư mục temp: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const entry of rootEntries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path11.join(tempDir, entry.name);
    const { bytes, fileCount } = measureEntrySafe(fullPath);
    totalBytes += bytes;
    totalFiles += fileCount;
    if (entry.isDirectory() && entry.name.startsWith("session_")) {
      const mtimeMs = getLatestMtimeMsSafe(fullPath, nowMs);
      const ageDays = computeAgeDays(mtimeMs, nowMs);
      const reason = protection.protectedSessions.get(entry.name);
      const isProtected = Boolean(reason);
      if (isProtected) {
        protectedSessions += 1;
      } else {
        orphanSessions += 1;
        reclaimableBytes += bytes;
        if (ageDays > maxAgeDays) {
          orphanOver7DaysCount += 1;
          cleanableBytes += bytes;
        }
      }
      sessions.push({
        name: entry.name,
        bytes,
        fileCount,
        ageDays: Number(ageDays.toFixed(2)),
        protected: isProtected,
        ...reason ? { reason } : {}
      });
    } else if (isTargetOrphanRootEntry(entry.name, entry.isDirectory())) {
      const isProtected = protection.protectedRootFiles.has(entry.name);
      if (!isProtected) {
        let mtimeMs = nowMs;
        try {
          mtimeMs = fs10.lstatSync(fullPath).mtimeMs;
        } catch {
        }
        const ageDays = computeAgeDays(mtimeMs, nowMs);
        reclaimableBytes += bytes;
        if (ageDays > maxAgeDays) {
          cleanableBytes += bytes;
        }
      }
    }
  }
  sessions.sort((a, b) => b.ageDays - a.ageDays);
  const extraDirs = [
    options.uploadsDir,
    options.proxyCacheDir || (tempDir ? path11.join(tempDir, "proxy_cache") : "")
  ].filter((d, idx, arr) => d && arr.indexOf(d) === idx && fs10.existsSync(d));
  for (const dir of extraDirs) {
    if (path11.resolve(dir) === path11.resolve(tempDir || "")) continue;
    if (tempDir && path11.dirname(path11.resolve(dir)) === path11.resolve(tempDir)) continue;
    try {
      for (const entry of fs10.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const fp = path11.join(dir, entry.name);
        const { bytes, fileCount } = measureEntrySafe(fp);
        totalBytes += bytes;
        totalFiles += fileCount;
        let mtimeMs = nowMs;
        try {
          mtimeMs = fs10.lstatSync(fp).mtimeMs;
        } catch {
        }
        const ageDays = computeAgeDays(mtimeMs, nowMs);
        reclaimableBytes += bytes;
        if (ageDays > maxAgeDays) cleanableBytes += bytes;
      }
    } catch {
    }
  }
  return {
    ok: true,
    tempDir,
    totalBytes,
    totalFiles,
    totalSessions: sessions.length,
    protectedSessions,
    orphanSessions,
    orphanOver7DaysCount,
    reclaimableBytes,
    cleanableBytes,
    sessions,
    ...warnings.length > 0 ? { warnings } : {}
  };
}
function cleanTemp(options) {
  const {
    tempDir,
    projectsDir,
    includeRecentOrphans = false,
    maxAgeDays = DEFAULT_MAX_AGE_DAYS
  } = options;
  const nowMs = options.nowMs ?? Date.now();
  const protection = collectProtectedReferences({
    tempDir,
    projectsDir,
    activeSessionIds: options.activeSessionIds,
    activeRootFiles: options.activeRootFiles
  });
  if (protection.abortedReason) {
    return {
      ok: false,
      deletedSessions: [],
      deletedFiles: 0,
      freedBytes: 0,
      protectedCount: protection.protectedSessions.size,
      abortedReason: protection.abortedReason
    };
  }
  if (!tempDir || !fs10.existsSync(tempDir)) {
    return {
      ok: true,
      deletedSessions: [],
      deletedFiles: 0,
      freedBytes: 0,
      protectedCount: 0
    };
  }
  let rootEntries;
  try {
    rootEntries = fs10.readdirSync(tempDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      deletedSessions: [],
      deletedFiles: 0,
      freedBytes: 0,
      protectedCount: 0,
      abortedReason: `Không thể đọc thư mục temp: ${err instanceof Error ? err.message : String(err)}`
    };
  }
  const deletedSessions = [];
  let deletedFiles = 0;
  let freedBytes = 0;
  let protectedCount = 0;
  let skippedLockedCount = 0;
  for (const entry of rootEntries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path11.join(tempDir, entry.name);
    if (entry.isDirectory() && entry.name.startsWith("session_")) {
      if (protection.protectedSessions.has(entry.name)) {
        protectedCount += 1;
        continue;
      }
      if (!fs10.existsSync(fullPath)) continue;
      const mtimeMs = getLatestMtimeMsSafe(fullPath, nowMs);
      const ageDays = computeAgeDays(mtimeMs, nowMs);
      if (!includeRecentOrphans && !(ageDays > maxAgeDays)) {
        continue;
      }
      const res = deleteDirContentsSafely(fullPath);
      deletedFiles += res.deletedFiles;
      freedBytes += res.freedBytes;
      skippedLockedCount += res.skippedLockedCount;
      if (res.removedDir || !fs10.existsSync(fullPath)) {
        deletedSessions.push(entry.name);
      }
      continue;
    }
    if (isTargetOrphanRootEntry(entry.name, entry.isDirectory())) {
      if (protection.protectedRootFiles.has(entry.name)) {
        continue;
      }
      let mtimeMs = nowMs;
      let fileSize = 0;
      try {
        const st = fs10.lstatSync(fullPath);
        mtimeMs = st.mtimeMs;
        fileSize = st.size;
      } catch {
        continue;
      }
      const ageDays = computeAgeDays(mtimeMs, nowMs);
      if (!includeRecentOrphans && !(ageDays > maxAgeDays)) {
        continue;
      }
      if (entry.isDirectory()) {
        const res = deleteDirContentsSafely(fullPath);
        deletedFiles += res.deletedFiles;
        freedBytes += res.freedBytes;
        skippedLockedCount += res.skippedLockedCount;
      } else if (entry.isFile()) {
        try {
          fs10.unlinkSync(fullPath);
          deletedFiles += 1;
          freedBytes += fileSize;
        } catch (err) {
          const code = err?.code;
          if (code !== "ENOENT") {
            skippedLockedCount += 1;
          }
        }
      }
    }
  }
  const extraCleanDirs = [options.uploadsDir].filter((d) => d && fs10.existsSync(d) && path11.resolve(d) !== path11.resolve(tempDir || ""));
  for (const dir of extraCleanDirs) {
    try {
      for (const entry of fs10.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const fp = path11.join(dir, entry.name);
        let mtimeMs = nowMs;
        let fileSize = 0;
        try {
          const st = fs10.lstatSync(fp);
          mtimeMs = st.mtimeMs;
          fileSize = st.size;
        } catch {
          continue;
        }
        const ageDays = computeAgeDays(mtimeMs, nowMs);
        if (!includeRecentOrphans && !(ageDays > maxAgeDays)) continue;
        if (entry.isDirectory()) {
          const res = deleteDirContentsSafely(fp);
          deletedFiles += res.deletedFiles;
          freedBytes += res.freedBytes;
          skippedLockedCount += res.skippedLockedCount;
        } else if (entry.isFile()) {
          try {
            fs10.unlinkSync(fp);
            deletedFiles += 1;
            freedBytes += fileSize;
          } catch (err) {
            if (err?.code !== "ENOENT") skippedLockedCount += 1;
          }
        }
      }
    } catch {
    }
  }
  return {
    ok: true,
    deletedSessions,
    deletedFiles,
    freedBytes,
    protectedCount,
    ...skippedLockedCount > 0 ? { skippedLockedCount } : {}
  };
}

// server/local/templates.mjs
import fs11 from "fs";
import path12 from "path";
var TEMPLATE_EXTS = /* @__PURE__ */ new Set([".kstpl", ".json"]);
var MAX_RECENT_TEMPLATES = 12;
function isRecord(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}
function fileExistsSafe2(filePath) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    return fs11.existsSync(filePath) && fs11.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
function normalizePathKey(p) {
  const norm = path12.normalize(p);
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}
function sanitizeFileName(name) {
  const cleaned = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").slice(0, 80).trim();
  return cleaned || "Mau_Karaoke";
}
function writeJsonAtomic2(filePath, data) {
  const dir = path12.dirname(filePath);
  fs11.mkdirSync(dir, { recursive: true });
  const content = JSON.stringify(data, null, 2);
  const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs11.writeFileSync(tmpFile, content, "utf8");
    fs11.renameSync(tmpFile, filePath);
  } catch {
    try {
      if (fs11.existsSync(tmpFile)) fs11.unlinkSync(tmpFile);
    } catch {
    }
    fs11.writeFileSync(filePath, content, "utf8");
  }
}
function normalizeTemplatePayload(raw, fallbackName = "Mẫu cấu hình") {
  if (!isRecord(raw)) {
    throw new Error("Dữ liệu mẫu cấu hình không hợp lệ.");
  }
  const now = Date.now();
  if (isRecord(raw.settings) && isRecord(raw.settings.subtitleStyle)) {
    const settings = raw.settings;
    return {
      format: "karastudio-template",
      version: Number(raw.version) || 1,
      name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : fallbackName,
      description: typeof raw.description === "string" ? raw.description.trim() : "",
      createdAt: Number(raw.createdAt) || now,
      updatedAt: Number(raw.updatedAt) || now,
      settings: {
        ...settings,
        selectedPreset: typeof settings.selectedPreset === "string" && settings.selectedPreset.trim() ? settings.selectedPreset.trim() : "custom",
        subtitleStyle: { ...settings.subtitleStyle }
      }
    };
  }
  const projCandidate = isRecord(raw.project) ? raw.project : raw;
  if (isRecord(projCandidate.subtitleStyle)) {
    const nameFromProj = typeof projCandidate.name === "string" && projCandidate.name.trim() ? projCandidate.name.trim() : fallbackName;
    const settings = {
      selectedPreset: typeof projCandidate.selectedPreset === "string" && projCandidate.selectedPreset.trim() ? projCandidate.selectedPreset.trim() : "custom",
      subtitleStyle: { ...projCandidate.subtitleStyle }
    };
    if (typeof projCandidate.beatVolumeDb === "number") settings.beatVolumeDb = projCandidate.beatVolumeDb;
    if (typeof projCandidate.vocalVolumeDb === "number") settings.vocalVolumeDb = projCandidate.vocalVolumeDb;
    if (typeof projCandidate.isBeatMuted === "boolean") settings.isBeatMuted = projCandidate.isBeatMuted;
    if (typeof projCandidate.isVocalMuted === "boolean") settings.isVocalMuted = projCandidate.isVocalMuted;
    if (typeof projCandidate.pitchShift === "number") settings.pitchShift = projCandidate.pitchShift;
    if (typeof projCandidate.syncOffsetMs === "number") settings.syncOffsetMs = projCandidate.syncOffsetMs;
    if (typeof projCandidate.playbackRate === "number") settings.playbackRate = projCandidate.playbackRate;
    if (typeof projCandidate.lyricSource === "string") settings.lyricSource = projCandidate.lyricSource;
    return {
      format: "karastudio-template",
      version: 1,
      name: nameFromProj,
      description: "Nhập từ tệp dự án (.ksproj)",
      createdAt: Number(projCandidate.createdAt) || now,
      updatedAt: Number(projCandidate.updatedAt) || now,
      settings
    };
  }
  throw new Error("File không chứa cấu hình mẫu hợp lệ (thiếu subtitleStyle).");
}
function summarizeTemplate(filePath, rootDir, template, statMtimeMs) {
  const style = template.settings.subtitleStyle || {};
  const relDir = path12.relative(rootDir, path12.dirname(filePath));
  return {
    filePath,
    fileName: path12.basename(filePath),
    relativeFolder: relDir && relDir !== "." ? relDir : "",
    name: template.name || path12.basename(filePath, path12.extname(filePath)),
    description: template.description || "",
    updatedAt: template.updatedAt || Math.round(statMtimeMs),
    presetId: template.settings.selectedPreset,
    font: typeof style.font === "string" ? style.font : void 0,
    fontSize: typeof style.fontSize === "number" ? style.fontSize : void 0,
    layout: typeof style.layout === "string" ? style.layout : void 0,
    normalColor: typeof style.normalColor === "string" ? style.normalColor : void 0,
    activeColor: typeof style.activeColor === "string" ? style.activeColor : void 0,
    strokeColor: typeof style.strokeColor === "string" ? style.strokeColor : void 0,
    activeStrokeColor: typeof style.activeStrokeColor === "string" ? style.activeStrokeColor : void 0
  };
}
var TemplateStore = class {
  defaultTemplatesDir;
  configFile;
  defaultTemplateFile;
  constructor(projectRoot) {
    this.defaultTemplatesDir = path12.join(projectRoot, "templates");
    const projectsDir = path12.join(projectRoot, "projects");
    this.configFile = path12.join(projectsDir, "template_config.json");
    this.defaultTemplateFile = path12.join(projectsDir, "default_template.kstpl");
    fs11.mkdirSync(this.defaultTemplatesDir, { recursive: true });
    fs11.mkdirSync(projectsDir, { recursive: true });
  }
  readMeta() {
    try {
      if (fileExistsSafe2(this.configFile)) {
        const parsed = JSON.parse(fs11.readFileSync(this.configFile, "utf8"));
        return {
          version: Number(parsed.version) || 1,
          templatesDir: typeof parsed.templatesDir === "string" ? parsed.templatesDir : void 0,
          recentTemplates: Array.isArray(parsed.recentTemplates) ? parsed.recentTemplates.filter(
            (r) => Boolean(r && typeof r.filePath === "string" && typeof r.name === "string")
          ) : []
        };
      }
    } catch {
    }
    return { version: 1, recentTemplates: [] };
  }
  writeMeta(meta) {
    writeJsonAtomic2(this.configFile, {
      version: 1,
      templatesDir: meta.templatesDir,
      recentTemplates: (meta.recentTemplates || []).slice(0, MAX_RECENT_TEMPLATES)
    });
  }
  recordRecent(filePath, name) {
    const meta = this.readMeta();
    const key = normalizePathKey(filePath);
    const filtered = (meta.recentTemplates || []).filter((item) => normalizePathKey(item.filePath) !== key);
    const next = [
      { filePath: path12.normalize(filePath), name, usedAt: Date.now() },
      ...filtered
    ].slice(0, MAX_RECENT_TEMPLATES);
    this.writeMeta({ ...meta, recentTemplates: next });
  }
  removeRecent(filePath) {
    const meta = this.readMeta();
    const key = normalizePathKey(filePath);
    const filtered = (meta.recentTemplates || []).filter((item) => normalizePathKey(item.filePath) !== key);
    this.writeMeta({ ...meta, recentTemplates: filtered });
  }
  getTemplatesDir() {
    const meta = this.readMeta();
    const configured = meta.templatesDir?.trim();
    if (configured) {
      try {
        fs11.mkdirSync(configured, { recursive: true });
        return configured;
      } catch {
      }
    }
    fs11.mkdirSync(this.defaultTemplatesDir, { recursive: true });
    return this.defaultTemplatesDir;
  }
  loadDefaultTemplate() {
    if (!fileExistsSafe2(this.defaultTemplateFile)) return null;
    try {
      const raw = JSON.parse(fs11.readFileSync(this.defaultTemplateFile, "utf8"));
      return normalizeTemplatePayload(raw, "Mẫu mặc định");
    } catch {
      return null;
    }
  }
  getConfig() {
    const meta = this.readMeta();
    const templatesDir = this.getTemplatesDir();
    const defaultTemplate = this.loadDefaultTemplate();
    const validRecent = (meta.recentTemplates || []).filter((r) => fileExistsSafe2(r.filePath));
    if (validRecent.length !== (meta.recentTemplates || []).length) {
      this.writeMeta({ ...meta, recentTemplates: validRecent });
    }
    return {
      templatesDir,
      hasDefaultTemplate: Boolean(defaultTemplate),
      defaultTemplateName: defaultTemplate?.name || null,
      defaultTemplate,
      recentTemplates: validRecent
    };
  }
  setTemplatesDir(dirPath) {
    const trimmed = String(dirPath || "").trim();
    if (!trimmed) {
      throw new Error("Đường dẫn thư mục mẫu không được để trống.");
    }
    const normalized = path12.normalize(trimmed);
    fs11.mkdirSync(normalized, { recursive: true });
    const meta = this.readMeta();
    this.writeMeta({ ...meta, templatesDir: normalized });
    return this.getConfig();
  }
  saveTemplateFile(filePath, rawTemplate) {
    const trimmed = String(filePath || "").trim();
    if (!trimmed) {
      throw new Error("Thiếu đường dẫn lưu file mẫu.");
    }
    const normalizedPath = path12.normalize(trimmed);
    const fallbackName = path12.basename(normalizedPath, path12.extname(normalizedPath)) || "Mẫu cấu hình";
    const template = normalizeTemplatePayload(rawTemplate, fallbackName);
    template.updatedAt = Date.now();
    writeJsonAtomic2(normalizedPath, template);
    this.recordRecent(normalizedPath, template.name);
    return { filePath: normalizedPath, template };
  }
  saveTemplateToLibrary(name, rawTemplate, targetDir) {
    const dir = targetDir?.trim() ? path12.normalize(targetDir.trim()) : this.getTemplatesDir();
    fs11.mkdirSync(dir, { recursive: true });
    const safeBase = sanitizeFileName(name);
    const filePath = path12.join(dir, `${safeBase}.kstpl`);
    const baseObj = isRecord(rawTemplate) ? { ...rawTemplate, name: name.trim() || safeBase } : rawTemplate;
    return this.saveTemplateFile(filePath, baseObj);
  }
  loadTemplateFile(filePath) {
    const trimmed = String(filePath || "").trim();
    if (!fileExistsSafe2(trimmed)) {
      throw new Error("Không tìm thấy tệp mẫu cấu hình.");
    }
    const normalizedPath = path12.normalize(trimmed);
    const raw = JSON.parse(fs11.readFileSync(normalizedPath, "utf8"));
    const fallbackName = path12.basename(normalizedPath, path12.extname(normalizedPath));
    const template = normalizeTemplatePayload(raw, fallbackName);
    this.recordRecent(normalizedPath, template.name);
    return { filePath: normalizedPath, template };
  }
  deleteTemplateFile(filePath) {
    const trimmed = String(filePath || "").trim();
    if (!trimmed) throw new Error("Thiếu đường dẫn file mẫu cần xóa.");
    const normalizedPath = path12.resolve(trimmed);
    const ext = path12.extname(normalizedPath).toLowerCase();
    if (!TEMPLATE_EXTS.has(ext)) {
      throw new Error("Chỉ cho phép xóa tệp mẫu (.kstpl / .json).");
    }
    const allowedRoots = [this.getTemplatesDir(), this.defaultTemplatesDir].filter(Boolean).map((dir) => {
      const resolved = path12.resolve(dir);
      try {
        return fs11.existsSync(resolved) ? fs11.realpathSync(resolved) : resolved;
      } catch {
        return resolved;
      }
    });
    let effectiveTarget = normalizedPath;
    try {
      if (fs11.existsSync(normalizedPath)) {
        effectiveTarget = fs11.realpathSync(normalizedPath);
      }
    } catch {
      effectiveTarget = normalizedPath;
    }
    const normCmp = (p) => process.platform === "win32" ? p.toLowerCase() : p;
    const targetCmp = normCmp(effectiveTarget);
    const isContained = allowedRoots.some((root) => {
      const rootCmp = normCmp(root);
      const prefix = rootCmp.endsWith(path12.sep) ? rootCmp : rootCmp + path12.sep;
      return targetCmp.startsWith(prefix);
    });
    if (!isContained) {
      const forbiddenErr = new Error("Từ chối xóa: tệp nằm ngoài thư mục mẫu cho phép (templatesDir).");
      forbiddenErr.statusCode = 403;
      throw forbiddenErr;
    }
    if (fileExistsSafe2(effectiveTarget)) {
      fs11.unlinkSync(effectiveTarget);
    }
    this.removeRecent(normalizedPath);
  }
  saveDefaultTemplate(rawTemplate) {
    const template = normalizeTemplatePayload(rawTemplate, "Mẫu mặc định");
    template.updatedAt = Date.now();
    writeJsonAtomic2(this.defaultTemplateFile, template);
    return this.getConfig();
  }
  resetDefaultTemplate() {
    if (fileExistsSafe2(this.defaultTemplateFile)) {
      fs11.unlinkSync(this.defaultTemplateFile);
    }
    return this.getConfig();
  }
  clearRecentTemplates() {
    const meta = this.readMeta();
    this.writeMeta({ ...meta, recentTemplates: [] });
    return this.getConfig();
  }
  listTemplates(dirPath, maxDepth = 2) {
    const rootDir = dirPath?.trim() ? path12.normalize(dirPath.trim()) : this.getTemplatesDir();
    if (!fs11.existsSync(rootDir)) return [];
    const results = [];
    const walk = (dir, depth) => {
      if (depth > maxDepth) return;
      let entries;
      try {
        entries = fs11.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path12.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
            walk(fullPath, depth + 1);
          }
        } else if (entry.isFile() && TEMPLATE_EXTS.has(path12.extname(entry.name).toLowerCase())) {
          try {
            const raw = JSON.parse(fs11.readFileSync(fullPath, "utf8"));
            if (!isRecord(raw)) continue;
            if (raw.format !== "karastudio-template" && !(isRecord(raw.settings) && isRecord(raw.settings.subtitleStyle))) {
              continue;
            }
            const fallbackName = path12.basename(fullPath, path12.extname(fullPath));
            const tpl = normalizeTemplatePayload(raw, fallbackName);
            const stat = fs11.statSync(fullPath);
            results.push(summarizeTemplate(fullPath, rootDir, tpl, stat.mtimeMs));
          } catch {
          }
        }
      }
    };
    walk(rootDir, 0);
    results.sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));
    return results;
  }
};

// server/local/routes/context.mjs
import { ParallelPrefetchManager, resolveElevenLabsModel } from "./parallelPipeline.mjs";
import { enforceTempMaxSize, initUserDataLayout, migrateLegacyUserData } from "./userDataPaths.mjs";
import { execSync as execSync3 } from "child_process";
import fs12 from "fs";
import os32 from "os";
import path13 from "path";
function createServerContext(options) {
  const projectRoot = options.projectRoot;
  const unpackedRoot = resolveUnpackedRoot(projectRoot);
  const safeCwd = resolveSafeCwd(projectRoot);
  let appVersion = "1.4.0";
  try {
    const pkgPath = path13.join(projectRoot, "package.json");
    if (fs12.existsSync(pkgPath)) {
      const parsedPkg = JSON.parse(fs12.readFileSync(pkgPath, "utf8"));
      if (parsedPkg?.version) appVersion = String(parsedPkg.version);
    }
  } catch {
  }
  const sayaSubNotFoundError = options.sayaSubNotFoundError || "Không tìm thấy trình mở tệp (SayaSub2.exe) trên máy.";
  const udLayout = initUserDataLayout(unpackedRoot);
  migrateLegacyUserData(unpackedRoot, udLayout);
  const dataRoot = udLayout.dataRoot;
  const tempDir = udLayout.tempDir;
  const outputDir = udLayout.outputDir;
  const uploadsDir = udLayout.uploadsDir;
  const thumbsCacheDir = udLayout.thumbsCacheDir;
  const configPath = udLayout.configPath;
  const defaultExportDir = path13.join(os32.homedir(), "Videos", "KaraStudio_Output");
  const projectsDir = udLayout.projectsDir;
  if (!process.env.KARASTUDIO_USER_DATA) {
    process.env.KARASTUDIO_USER_DATA = dataRoot;
  }
  function normalizeStemFormat(raw) {
    return String(raw || "").trim().toLowerCase() === "flac" ? "flac" : "wav";
  }
  function normalizeCommercialCtcEngine(raw) {
    const v = String(raw || "auto").trim().toLowerCase();
    if (v === "wav2vec2_vi" || v === "wav2vec2_en" || v === "qwen3_global" || v === "auto") return v;
    return "auto";
  }
  function normalizeCommercialWhisperModel(raw) {
    const v = String(raw || "large-v3-turbo").trim().toLowerCase();
    if (v === "large-v3") return "large-v3";
    return "large-v3-turbo";
  }
  function isMaskedOrEmptyApiKey(value) {
    if (typeof value !== "string") return true;
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (trimmed.toUpperCase() === "[REDACTED]") return true;
    if (/^[•*·\s]+$/.test(trimmed)) return true;
    if (trimmed.includes("••••") || trimmed.includes("***")) return true;
    return false;
  }
  function sanitizeConfigForResponse(cfg) {
    const hasKey = Boolean((cfg.geminiApiKey || "").trim());
    const hasElevenKey = Boolean((cfg.elevenLabsApiKey || "").trim());
    return {
      ...cfg,
      stemFormat: normalizeStemFormat(cfg.stemFormat),
      geminiApiKey: "",
      hasGeminiApiKey: hasKey,
      elevenLabsApiKey: "",
      hasElevenLabsApiKey: hasElevenKey
    };
  }
  function resolveEffectiveGeminiKey(incoming, savedKey) {
    if (typeof incoming === "string" && !isMaskedOrEmptyApiKey(incoming)) {
      return incoming.trim();
    }
    return String(savedKey || "").trim();
  }
  function resolveEffectiveElevenLabsKey(incoming, savedKey) {
    if (typeof incoming === "string" && !isMaskedOrEmptyApiKey(incoming)) {
      return incoming.trim();
    }
    return String(savedKey || "").trim();
  }
  let cachedGeminiApiKey = "";
  let cachedElevenLabsApiKey = "";
  const activeExtraSecrets = /* @__PURE__ */ new Map();
  function acquireExtraSecrets(secrets) {
    if (!secrets || secrets.length === 0) return;
    for (const raw of secrets) {
      const s = typeof raw === "string" ? raw.trim() : "";
      if (s.length >= 4) {
        activeExtraSecrets.set(s, (activeExtraSecrets.get(s) || 0) + 1);
      }
    }
  }
  function releaseExtraSecrets(secrets) {
    if (!secrets || secrets.length === 0) return;
    for (const raw of secrets) {
      const s = typeof raw === "string" ? raw.trim() : "";
      if (s.length < 4) continue;
      const prev = activeExtraSecrets.get(s) || 0;
      if (prev <= 1) activeExtraSecrets.delete(s);
      else activeExtraSecrets.set(s, prev - 1);
    }
  }
  function redactSecretText(msg, secret) {
    if (!msg) return msg;
    const allSecrets = /* @__PURE__ */ new Set();
    if (cachedGeminiApiKey && cachedGeminiApiKey.trim().length >= 4) {
      allSecrets.add(cachedGeminiApiKey.trim());
    }
    if (cachedElevenLabsApiKey && cachedElevenLabsApiKey.trim().length >= 4) {
      allSecrets.add(cachedElevenLabsApiKey.trim());
    }
    for (const s of activeExtraSecrets.keys()) {
      allSecrets.add(s);
    }
    if (Array.isArray(secret)) {
      for (const item of secret) {
        if (typeof item === "string" && item.trim().length >= 4) allSecrets.add(item.trim());
      }
    } else if (typeof secret === "string" && secret.trim().length >= 4) {
      allSecrets.add(secret.trim());
    }
    let out = msg;
    for (const s of allSecrets) {
      out = redactSecret(out, s);
    }
    return out;
  }
  const ALLOWED_CONFIG_KEYS = /* @__PURE__ */ new Set([
    "exportDir",
    "whisperModel",
    "ctcEngine",
    "vocalEngine",
    "ktvLeadMs",
    "enableDryVocal",
    "stemFormat",
    "enableCtcPhraseSpotter",
    "useGeminiAudio",
    "geminiMode",
    "geminiApiKey",
    "geminiModel",
    "useElevenLabsScribe",
    "elevenLabsApiKey",
    "elevenLabsModel",
    "parallelPipelineEnabled",
    "cloudFastSkipCtc",
    "smartFuseCustomLyrics",
    "enableSelfCorrection",
    "enableSelfLearning",
    "enableCloudDistillation",
    "savedGlobalActors",
    "cloudApiUrl",
    "useCloudAlign"
  ]);
  function writeConfigAtomicEncrypted(cfgObj) {
    const toDisk = {
      ...cfgObj,
      geminiApiKey: cfgObj.geminiApiKey ? encryptSecretValue(cfgObj.geminiApiKey) : "",
      elevenLabsApiKey: cfgObj.elevenLabsApiKey ? encryptSecretValue(cfgObj.elevenLabsApiKey) : ""
    };
    writeFileAtomicUtf8(configPath, JSON.stringify(toDisk, null, 2));
  }
  function loadConfig() {
    const defaults = {
      exportDir: defaultExportDir,
      whisperModel: "large-v3-turbo",
      ctcEngine: "auto",
      vocalEngine: "auto",
      ktvLeadMs: 15,
      enableDryVocal: true,
      stemFormat: "wav",
      enableCtcPhraseSpotter: true,
      useGeminiAudio: false,
      geminiMode: "rescue",
      geminiApiKey: "",
      geminiModel: "gemini-flash-latest",
      useElevenLabsScribe: false,
      elevenLabsApiKey: "",
      elevenLabsModel: "scribe_v2",
      parallelPipelineEnabled: true,
      cloudFastSkipCtc: false,
      smartFuseCustomLyrics: true,
      enableSelfCorrection: true,
      enableSelfLearning: true,
      enableCloudDistillation: true
    };
    try {
      if (fs12.existsSync(configPath)) {
        const rawDisk = JSON.parse(fs12.readFileSync(configPath, "utf8"));
        const rawGemini = String(rawDisk?.geminiApiKey || "");
        const rawEleven = String(rawDisk?.elevenLabsApiKey || "");
        const merged = { ...defaults, ...rawDisk };
        merged.geminiApiKey = decryptSecretValue(rawGemini);
        merged.elevenLabsApiKey = decryptSecretValue(rawEleven);
        merged.geminiModel = resolveActiveGeminiModel(merged.geminiModel);
        merged.elevenLabsModel = resolveElevenLabsModel(merged.elevenLabsModel);
        merged.stemFormat = normalizeStemFormat(merged.stemFormat);
        merged.ctcEngine = normalizeCommercialCtcEngine(merged.ctcEngine);
        merged.whisperModel = normalizeCommercialWhisperModel(merged.whisperModel);
        if (merged.useGeminiAudio && merged.useElevenLabsScribe) {
          merged.useElevenLabsScribe = false;
        }
        if (hasMasterSecretKey()) {
          const needsMigrate = rawGemini.trim() && !isEncryptedSecret(rawGemini) || rawEleven.trim() && !isEncryptedSecret(rawEleven);
          if (needsMigrate) {
            try {
              writeConfigAtomicEncrypted(merged);
            } catch {
            }
          }
        }
        cachedGeminiApiKey = String(merged.geminiApiKey || "");
        cachedElevenLabsApiKey = String(merged.elevenLabsApiKey || "");
        return merged;
      }
    } catch {
    }
    cachedGeminiApiKey = "";
    cachedElevenLabsApiKey = "";
    return defaults;
  }
  function saveConfig(patch) {
    const current = loadConfig();
    const safePatchObj = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const { clearGeminiApiKey, clearElevenLabsApiKey } = safePatchObj;
    const cleanPatch = {};
    for (const [key, val] of Object.entries(safePatchObj)) {
      if (ALLOWED_CONFIG_KEYS.has(key)) {
        cleanPatch[key] = val;
      }
    }
    let nextGeminiKey = current.geminiApiKey || "";
    if (clearGeminiApiKey === true) {
      nextGeminiKey = "";
    } else if ("geminiApiKey" in cleanPatch) {
      if (!isMaskedOrEmptyApiKey(cleanPatch.geminiApiKey)) {
        nextGeminiKey = String(cleanPatch.geminiApiKey).trim();
      }
    }
    let nextElevenKey = current.elevenLabsApiKey || "";
    if (clearElevenLabsApiKey === true) {
      nextElevenKey = "";
    } else if ("elevenLabsApiKey" in cleanPatch) {
      if (!isMaskedOrEmptyApiKey(cleanPatch.elevenLabsApiKey)) {
        nextElevenKey = String(cleanPatch.elevenLabsApiKey).trim();
      }
    }
    const merged = {
      ...current,
      ...cleanPatch,
      geminiApiKey: nextGeminiKey,
      elevenLabsApiKey: nextElevenKey
    };
    if (cleanPatch.useGeminiAudio === true && cleanPatch.useElevenLabsScribe !== true) {
      merged.useElevenLabsScribe = false;
    } else if (cleanPatch.useElevenLabsScribe === true && cleanPatch.useGeminiAudio !== true) {
      merged.useGeminiAudio = false;
    } else if (merged.useGeminiAudio && merged.useElevenLabsScribe) {
      merged.useElevenLabsScribe = false;
    }
    merged.geminiModel = resolveActiveGeminiModel(merged.geminiModel);
    merged.elevenLabsModel = resolveElevenLabsModel(merged.elevenLabsModel);
    merged.stemFormat = normalizeStemFormat(merged.stemFormat);
    merged.ctcEngine = normalizeCommercialCtcEngine(merged.ctcEngine);
    merged.whisperModel = normalizeCommercialWhisperModel(merged.whisperModel);
    cachedGeminiApiKey = String(merged.geminiApiKey || "");
    cachedElevenLabsApiKey = String(merged.elevenLabsApiKey || "");
    writeConfigAtomicEncrypted(merged);
    return merged;
  }
  const prefetchManager = new ParallelPrefetchManager();
  const hwProfile = detectHardwareProfile(unpackedRoot, tempDir);
  const fontLibrary = new FontLibraryManager(unpackedRoot, udLayout.fontsDir);
  const projectStore = new ProjectWorkspaceStore(dataRoot);
  const templateStore = new TemplateStore(dataRoot);
  const accountStore = createAccountStore({ dataRoot, loadConfig });
  const licenseGuard = createLicenseGuard({ accountStore });
  const aiSemaphore = new AsyncSemaphore(hwProfile.aiConcurrency);
  const renderSemaphore = new AsyncSemaphore(hwProfile.renderConcurrency);
  const jobProgressMap = /* @__PURE__ */ new Map();
  let globalSeparate = { progress: 0, message: "" };
  let globalLyrics = { progress: 0, message: "" };
  let globalRender = { progress: 0, message: "" };
  const sseClients = /* @__PURE__ */ new Set();
  const sseTimers = /* @__PURE__ */ new Set();
  function deriveJobStage(patch, explicitStage) {
    if (explicitStage) return explicitStage;
    if (patch.separateProgress !== void 0 || patch.separateMsg !== void 0) return "separate";
    if (patch.lyricsProgress !== void 0 || patch.lyricsMsg !== void 0) return "lyrics";
    if (patch.renderProgress !== void 0 || patch.renderMsg !== void 0) return "export";
    return "batch";
  }
  const MAX_SSE_BUFFER_BYTES = 64 * 1024;
  function broadcastJobProgressEvent(event) {
    if (sseClients.size === 0) return;
    const payload = `event: job-progress
data: ${JSON.stringify(event)}

`;
    for (const client of [...sseClients]) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      if (client.writableLength > MAX_SSE_BUFFER_BYTES) {
        sseClients.delete(client);
        try {
          client.end();
        } catch {
        }
        continue;
      }
      if (client.writableNeedDrain) {
        continue;
      }
      try {
        const ok = client.write(payload);
        if (!ok && client.writableLength > MAX_SSE_BUFFER_BYTES) {
          sseClients.delete(client);
          try {
            client.end();
          } catch {
          }
        }
      } catch {
        sseClients.delete(client);
      }
    }
  }
  function updateJobProgress(jobId, patch, explicitStage) {
    const safePatch = { ...patch };
    if (typeof safePatch.separateMsg === "string") {
      safePatch.separateMsg = redactSecretText(safePatch.separateMsg);
    }
    if (typeof safePatch.lyricsMsg === "string") {
      safePatch.lyricsMsg = redactSecretText(safePatch.lyricsMsg);
    }
    if (typeof safePatch.renderMsg === "string") {
      safePatch.renderMsg = redactSecretText(safePatch.renderMsg);
    }
    if (safePatch.separateProgress !== void 0) {
      globalSeparate = {
        progress: safePatch.separateProgress,
        message: safePatch.separateMsg ?? globalSeparate.message
      };
    }
    if (safePatch.lyricsProgress !== void 0) {
      globalLyrics = {
        progress: safePatch.lyricsProgress,
        message: safePatch.lyricsMsg ?? globalLyrics.message
      };
    }
    if (safePatch.renderProgress !== void 0) {
      globalRender = {
        progress: safePatch.renderProgress,
        message: safePatch.renderMsg ?? globalRender.message
      };
    }
    const now = Date.now();
    let nextState;
    if (jobId) {
      const prev = jobProgressMap.get(jobId) || {
        jobId,
        separateProgress: 0,
        separateMsg: "",
        lyricsProgress: 0,
        lyricsMsg: "",
        renderProgress: 0,
        renderMsg: "",
        updatedAt: now
      };
      nextState = { ...prev, ...safePatch, updatedAt: now };
      if (jobProgressMap.has(jobId)) {
        jobProgressMap.delete(jobId);
      }
      jobProgressMap.set(jobId, nextState);
      while (jobProgressMap.size > 100) {
        const oldestKey = jobProgressMap.keys().next().value;
        if (oldestKey === void 0) break;
        jobProgressMap.delete(oldestKey);
      }
    } else {
      nextState = {
        jobId: "",
        separateProgress: globalSeparate.progress,
        separateMsg: globalSeparate.message,
        lyricsProgress: globalLyrics.progress,
        lyricsMsg: globalLyrics.message,
        renderProgress: globalRender.progress,
        renderMsg: globalRender.message,
        ...safePatch,
        updatedAt: now
      };
    }
    broadcastJobProgressEvent({
      type: "job-progress",
      stage: deriveJobStage(safePatch, explicitStage),
      jobId: nextState.jobId,
      progress: nextState
    });
  }
  const activeProcs = /* @__PURE__ */ new Set();
  const activeDaemonArgs = /* @__PURE__ */ new Set();
  const activeSessionRefs = /* @__PURE__ */ new Map();
  const pythonDaemon = new PythonDaemonManager({
    projectRoot: unpackedRoot,
    resolvePythonBin: () => resolvePythonBinary(unpackedRoot, loadConfig().pythonBinOverride),
    buildEnv: () => buildPythonWorkerEnv(unpackedRoot),
    redactSecret: (text) => redactSecretText(text)
  });
  function extractSessionIdFromPath(targetPath) {
    if (!targetPath || typeof targetPath !== "string") return null;
    const norm = targetPath.replace(/\\/g, "/");
    const m = norm.match(/(?:^|\/)(session_[^/?#\s]+)(?:\/|$)/i);
    return m?.[1] || null;
  }
  function acquireActiveSession(sessionOrPath) {
    if (!sessionOrPath || typeof sessionOrPath !== "string") return null;
    const sessionId = sessionOrPath.startsWith("session_") ? sessionOrPath : extractSessionIdFromPath(sessionOrPath);
    if (!sessionId) return null;
    activeSessionRefs.set(sessionId, (activeSessionRefs.get(sessionId) || 0) + 1);
    return sessionId;
  }
  function releaseActiveSession(sessionId) {
    if (!sessionId) return;
    const prev = activeSessionRefs.get(sessionId) || 0;
    if (prev <= 1) {
      activeSessionRefs.delete(sessionId);
    } else {
      activeSessionRefs.set(sessionId, prev - 1);
    }
  }
  function collectActiveSessionIds() {
    const ids = new Set(activeSessionRefs.keys());
    for (const entry of activeProcs) {
      const args = entry.proc?.spawnargs || [];
      for (const arg of args) {
        const sid = extractSessionIdFromPath(String(arg || ""));
        if (sid) ids.add(sid);
      }
    }
    for (const args of activeDaemonArgs) {
      for (const arg of args) {
        const sid = extractSessionIdFromPath(String(arg || ""));
        if (sid) ids.add(sid);
      }
    }
    return ids;
  }
  function collectActiveRootFiles() {
    const files = /* @__PURE__ */ new Set();
    const scanArgs = (args) => {
      for (const arg of args) {
        const norm = String(arg || "").replace(/\\/g, "/");
        const m = norm.match(/(?:^|\/)((?:audio_source_|thumb_|karaoke_|whisper_|spotter_|dtw_|ctc_|lrc_hint_|gemini_)[^/?#\s]+)$/);
        if (m?.[1]) files.add(m[1]);
      }
    };
    for (const entry of activeProcs) {
      scanArgs(entry.proc?.spawnargs || []);
    }
    for (const args of activeDaemonArgs) {
      scanArgs(args);
    }
    return files;
  }
  const gcTimer = setTimeout(() => {
    try {
      const activeIds = collectActiveSessionIds();
      cleanTemp({
        tempDir,
        projectsDir,
        includeRecentOrphans: false,
        maxAgeDays: 3,
        activeSessionIds: activeIds,
        activeRootFiles: collectActiveRootFiles()
      });
      enforceTempMaxSize(tempDir, activeIds, 4 * 1024 * 1024 * 1024);
    } catch {
    }
  }, 1500);
  gcTimer.unref?.();
  function killProcess(proc) {
    if (!proc || proc.killed || !proc.pid) return;
    try {
      if (process.platform === "win32") {
        execSync3(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore", timeout: 2e3 });
      } else {
        proc.kill("SIGKILL");
      }
    } catch {
      try {
        proc.kill();
      } catch {
      }
    }
  }
  function registerSubprocess(proc, jobId) {
    const entry = { proc, jobId };
    activeProcs.add(entry);
    const cleanup = () => activeProcs.delete(entry);
    proc.once("exit", cleanup);
    proc.once("error", cleanup);
    return proc;
  }
  function terminateJobSubprocesses(jobId) {
    pythonDaemon.cancelJob(jobId);
    for (const entry of [...activeProcs]) {
      if (!jobId || entry.jobId === jobId) {
        killProcess(entry.proc);
        activeProcs.delete(entry);
      }
    }
  }
  function terminateAllSubprocesses() {
    clearTimeout(gcTimer);
    pythonDaemon.terminate();
    for (const timer of [...sseTimers]) {
      clearInterval(timer);
    }
    sseTimers.clear();
    for (const client of [...sseClients]) {
      try {
        client.end();
      } catch {
      }
    }
    sseClients.clear();
    aiSemaphore.clearReservations();
    renderSemaphore.clearReservations();
    for (const entry of [...activeProcs]) {
      killProcess(entry.proc);
    }
    activeProcs.clear();
  }
  async function runPythonStageWithFallback(opts) {
    if (pythonDaemon.isJobCancelled(opts.jobId)) {
      throw new DaemonCancelledError();
    }
    activeDaemonArgs.add(opts.cliArgs);
    acquireExtraSecrets(opts.extraSecrets);
    try {
      const useDaemon = process.env.KARASTUDIO_DISABLE_DAEMON !== "1" && fs12.existsSync(pythonDaemon.getScriptPath());
      if (useDaemon) {
        try {
          const envTimeout = Number(process.env.KARASTUDIO_DAEMON_CALL_TIMEOUT_MS || "");
          const effectiveTimeout = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : opts.timeoutMs;
          const rpcRes = await pythonDaemon.call(
            opts.method,
            { args: opts.cliArgs },
            {
              jobId: opts.jobId,
              timeoutMs: effectiveTimeout,
              onProgress: opts.onProgress
            }
          );
          return opts.mapDaemonResult(rpcRes);
        } catch (err) {
          if (err instanceof DaemonCancelledError || pythonDaemon.isJobCancelled(opts.jobId)) {
            throw err instanceof DaemonCancelledError ? err : new DaemonCancelledError();
          }
          const safeErr = redactSecretText(
            err instanceof Error ? err.message : String(err),
            opts.extraSecrets
          );
          console.warn(`[ai_daemon] ${opts.method} failed (${safeErr}); falling back to spawn().`);
        }
      }
      if (pythonDaemon.isJobCancelled(opts.jobId)) {
        throw new DaemonCancelledError();
      }
      return await opts.fallbackSpawn();
    } finally {
      releaseExtraSecrets(opts.extraSecrets);
      activeDaemonArgs.delete(opts.cliArgs);
    }
  }
  return {
    projectRoot,
    unpackedRoot,
    safeCwd,
    appVersion,
    dataRoot,
    udLayout,
    tempDir,
    outputDir,
    uploadsDir,
    thumbsCacheDir,
    configPath,
    defaultExportDir,
    projectsDir,
    sayaSubNotFoundError,
    normalizeStemFormat,
    isMaskedOrEmptyApiKey,
    sanitizeConfigForResponse,
    resolveEffectiveGeminiKey,
    resolveEffectiveElevenLabsKey,
    prefetchManager,
    redactSecretText,
    acquireExtraSecrets,
    releaseExtraSecrets,
    getCachedGeminiApiKey: () => cachedGeminiApiKey,
    loadConfig,
    saveConfig,
    hwProfile,
    fontLibrary,
    projectStore,
    templateStore,
    accountStore,
    licenseGuard,
    aiSemaphore,
    renderSemaphore,
    jobProgressMap,
    getGlobalSeparate: () => globalSeparate,
    getGlobalLyrics: () => globalLyrics,
    getGlobalRender: () => globalRender,
    sseClients,
    sseTimers,
    updateJobProgress,
    activeProcs,
    pythonDaemon,
    acquireActiveSession,
    releaseActiveSession,
    collectActiveSessionIds,
    collectActiveRootFiles,
    registerSubprocess,
    terminateJobSubprocesses,
    terminateAllSubprocesses,
    runPythonStageWithFallback
  };
}

// server/local/media.mjs
import { execFileSync as execFileSync2, spawn as spawn2, spawnSync } from "child_process";
import crypto22 from "crypto";
import fs5 from "fs";
import path6 from "path";
var ffmpegBootstrapped = false;
function ensureFfmpegPath() {
  if (!ffmpegBootstrapped) {
    ffmpegBootstrapped = true;
    try {
      bootstrapBinPaths();
    } catch {
    }
  }
}
var VIDEO_EXTENSIONS = /* @__PURE__ */ new Set([
  ".mp4",
  ".mkv",
  ".avi",
  ".mov",
  ".webm",
  ".ts",
  ".m4v",
  ".flv",
  ".wmv",
  ".mpg",
  ".mpeg"
]);
var AUDIO_EXTENSIONS_BATCH = /* @__PURE__ */ new Set([
  ".wav",
  ".mp3",
  ".flac",
  ".m4a",
  ".aac",
  ".ogg",
  ".opus",
  ".wma"
]);
var LYRIC_SIBLING_PRIORITY_SERVER = [".kmx", ".kax", ".kas", ".ass", ".lrc", ".srt", ".txt"];
var quickMetaCache = /* @__PURE__ */ new Map();
function hashFilePath(fp) {
  return crypto22.createHash("md5").update(fp.toLowerCase()).digest("hex").slice(0, 10);
}
function findSiblingLyricFileServer(mediaFilePath, dirFilesCache) {
  try {
    const dir = path6.dirname(mediaFilePath);
    const ext = path6.extname(mediaFilePath);
    const stemLow = path6.basename(mediaFilePath, ext).toLowerCase();
    let entries = dirFilesCache?.get(dir);
    if (!entries) {
      entries = fs5.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      if (dirFilesCache) dirFilesCache.set(dir, entries);
    }
    const found = /* @__PURE__ */ new Map();
    for (const name of entries) {
      const eExt = path6.extname(name).toLowerCase();
      if (!LYRIC_SIBLING_PRIORITY_SERVER.includes(eExt)) continue;
      const eStem = path6.basename(name, path6.extname(name)).toLowerCase();
      if (eStem === stemLow && !found.has(eExt)) {
        found.set(eExt, path6.join(dir, name));
      }
    }
    for (const pExt of LYRIC_SIBLING_PRIORITY_SERVER) {
      if (found.has(pExt)) return found.get(pExt);
    }
  } catch {
  }
  return null;
}
function inspectBatchMediaFiles(filePaths) {
  const dirCache = /* @__PURE__ */ new Map();
  const out = [];
  for (const rawPath of Array.isArray(filePaths) ? filePaths : []) {
    const fp = String(rawPath || "").trim();
    if (!fp) continue;
    const ext = path6.extname(fp).toLowerCase();
    const isVideo = VIDEO_EXTENSIONS.has(ext);
    const isAudio = AUDIO_EXTENSIONS_BATCH.has(ext);
    const siblingLyricPath = fs5.existsSync(fp) ? findSiblingLyricFileServer(fp, dirCache) : null;
    out.push({
      filePath: fp,
      fileName: path6.basename(fp) || fp,
      isAudioOnly: !isVideo && isAudio,
      ...siblingLyricPath ? { siblingLyricPath } : {}
    });
  }
  return out;
}
function scanVideoFilesRecursive(rootFolder, maxDepth = 3, includeAudio = false) {
  const results = [];
  const dirCache = /* @__PURE__ */ new Map();
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs5.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirCache.set(dir, entries.filter((e) => e.isFile()).map((e) => e.name));
    for (const entry of entries) {
      const fullPath = path6.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
          walk(fullPath, depth + 1);
        }
      } else if (entry.isFile()) {
        const ext = path6.extname(entry.name).toLowerCase();
        const isVideo = VIDEO_EXTENSIONS.has(ext);
        const isAudio = includeAudio && AUDIO_EXTENSIONS_BATCH.has(ext);
        if (isVideo || isAudio) {
          const siblingLyricPath = includeAudio ? findSiblingLyricFileServer(fullPath, dirCache) : null;
          results.push({
            fileName: entry.name,
            filePath: fullPath,
            isAudioOnly: !isVideo && isAudio,
            ...siblingLyricPath ? { siblingLyricPath } : {}
          });
        }
      }
    }
  }
  walk(rootFolder, 0);
  results.sort(
    (a, b) => a.fileName.localeCompare(b.fileName, void 0, { numeric: true, sensitivity: "base" })
  );
  return results;
}
function probeMediaMeta(filePath) {
  let duration = 0;
  let width = 1920;
  let height = 1080;
  let fps = 30;
  let hasAudio = true;
  let hasVideo = false;
  let fileSize = 0;
  let mtimeMs = -1;
  let probeOk = false;
  const cacheKey = (() => {
    try {
      const resolved = path6.resolve(filePath);
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    } catch {
      return String(filePath || "");
    }
  })();
  try {
    const st = fs5.statSync(filePath);
    fileSize = st.size;
    mtimeMs = st.mtimeMs;
  } catch {
    fileSize = 0;
    mtimeMs = -1;
  }
  const cached = quickMetaCache.get(cacheKey);
  if (cached && cached.meta?.probeOk === true && cached.size === fileSize && cached.mtimeMs === mtimeMs && mtimeMs >= 0) {
    return cached.meta;
  }
  ensureFfmpegPath();
  const runProbeOnce = (timeoutMs) => {
    const out = execFileSync2(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
    );
    const parsed = JSON.parse(out);
    duration = parseFloat(parsed?.format?.duration || "0") || 0;
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === "video" && !(s.disposition && Number(s.disposition.attached_pic) === 1));
    const aStream = streams.find((s) => s.codec_type === "audio");
    hasAudio = Boolean(aStream);
    hasVideo = Boolean(vStream && parseInt(vStream.width, 10) > 0 && parseInt(vStream.height, 10) > 0);
    if (vStream) {
      let rawW = parseInt(vStream.width, 10) || 1920;
      let rawH = parseInt(vStream.height, 10) || 1080;
      const sarMatch = String(vStream.sample_aspect_ratio || "").match(/^(\d+):(\d+)$/);
      if (sarMatch && Number(sarMatch[1]) > 0 && Number(sarMatch[2]) > 0) {
        const sarNum = Number(sarMatch[1]);
        const sarDen = Number(sarMatch[2]);
        if (Math.abs(sarNum / sarDen - 1) > 0.02) {
          rawW = Math.max(2, Math.round(rawW * sarNum / sarDen / 2) * 2);
        }
      }
      width = rawW;
      height = rawH;
      const rateStr = String(vStream.avg_frame_rate || vStream.r_frame_rate || "");
      const rm = rateStr.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
      if (rm && Number(rm[2]) > 0) {
        const parsedFps = Number(rm[1]) / Number(rm[2]);
        if (Number.isFinite(parsedFps) && parsedFps >= 1 && parsedFps <= 240) {
          fps = Number(parsedFps.toFixed(2));
        }
      }
    }
    probeOk = Boolean(duration > 0 || hasVideo || hasAudio);
  };
  try {
    runProbeOnce(1e4);
  } catch {
    try {
      runProbeOnce(15e3);
    } catch {
      probeOk = false;
    }
  }
  if (!probeOk) {
    const extLow = path6.extname(String(filePath || "")).toLowerCase();
    hasVideo = VIDEO_EXTENSIONS.has(extLow);
  }
  const meta = {
    filePath,
    fileName: path6.basename(filePath),
    duration,
    width,
    height,
    fps,
    hasAudio,
    hasVideo,
    isAudioOnly: Boolean(!hasVideo && hasAudio),
    isVertical: height > width,
    fileSize,
    probeOk
  };
  if (probeOk && mtimeMs >= 0) {
    quickMetaCache.set(cacheKey, { size: fileSize, mtimeMs, meta });
  }
  return meta;
}
function hasRiffWaveHeader(filePath) {
  let fd = null;
  try {
    fd = fs5.openSync(filePath, "r");
    const header = Buffer.allocUnsafe(12);
    const bytesRead = fs5.readSync(fd, header, 0, 12, 0);
    if (bytesRead < 12) return false;
    return header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WAVE";
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs5.closeSync(fd);
      } catch {
      }
    }
  }
}
function parseRiffWave(buf) {
  if (buf.length < 44) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let audioFormat = 1;
  let numChannels = 2;
  let sampleRate = 44100;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === "fmt " && offset + 24 <= buf.length) {
      audioFormat = buf.readUInt16LE(offset + 8);
      numChannels = Math.max(1, buf.readUInt16LE(offset + 10));
      sampleRate = Math.max(8e3, buf.readUInt32LE(offset + 12));
      bitsPerSample = buf.readUInt16LE(offset + 22);
    } else if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buf.length - dataOffset);
      break;
    }
    offset += 8 + chunkSize + chunkSize % 2;
  }
  if (dataOffset < 0 || dataSize <= 0) return null;
  return { audioFormat, numChannels, sampleRate, bitsPerSample, dataOffset, dataSize };
}
function tryReadValidPeaksCache(cachePath) {
  try {
    if (!fs5.existsSync(cachePath)) return { version: 1, entries: {} };
    const parsed = JSON.parse(fs5.readFileSync(cachePath, "utf8"));
    if (!parsed || parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) {
      return { version: 1, entries: {} };
    }
    return { version: 1, entries: { ...parsed.entries } };
  } catch {
    return { version: 1, entries: {} };
  }
}
function writePeaksCacheAtomic(cachePath, cache) {
  const dir = path6.dirname(cachePath);
  const tmpPath = path6.join(
    dir,
    `.waveform.peaks.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`
  );
  const json = JSON.stringify(cache);
  try {
    fs5.writeFileSync(tmpPath, json, "utf8");
    try {
      fs5.renameSync(tmpPath, cachePath);
    } catch {
      fs5.writeFileSync(cachePath, json, "utf8");
    }
  } finally {
    try {
      if (fs5.existsSync(tmpPath)) fs5.unlinkSync(tmpPath);
    } catch {
    }
  }
}
function computePeaksFromPcmBuffer(buf, dataOffset, dataSize, audioFormat, bitsPerSample, numPeaks) {
  const bytesPerSample = bitsPerSample / 8;
  if (bytesPerSample !== 2 && bytesPerSample !== 3 && bytesPerSample !== 4) return [];
  const sampleCount = Math.floor(dataSize / bytesPerSample);
  if (sampleCount <= 0) return [];
  const blockSize = Math.max(1, Math.floor(sampleCount / numPeaks));
  const stride = Math.max(1, Math.floor(blockSize / 64));
  const peaks = [];
  let globalMax = audioFormat === 3 && bytesPerSample === 4 ? 1e-6 : 1;
  for (let i = 0; i < numPeaks; i++) {
    const startSample = i * blockSize;
    const endSample = Math.min(sampleCount, startSample + blockSize);
    let maxVal = 0;
    for (let s = startSample; s < endSample; s += stride) {
      const bytePos = dataOffset + s * bytesPerSample;
      if (bytePos + bytesPerSample > buf.length) break;
      let v = 0;
      if (audioFormat === 3 && bytesPerSample === 4) {
        v = Math.abs(buf.readFloatLE(bytePos));
      } else if (bytesPerSample === 2) {
        v = Math.abs(buf.readInt16LE(bytePos));
      } else if (bytesPerSample === 3) {
        const b0 = buf[bytePos];
        const b1 = buf[bytePos + 1];
        const b2 = buf[bytePos + 2];
        const raw = b0 | b1 << 8 | b2 << 16;
        const signed = raw & 8388608 ? raw | ~16777215 : raw;
        v = Math.abs(signed / 256);
      } else {
        v = Math.abs(buf.readInt32LE(bytePos) / 65536);
      }
      if (v > maxVal) maxVal = v;
    }
    if (maxVal > globalMax) globalMax = maxVal;
    peaks.push(maxVal);
  }
  return peaks.map((p) => Number((p / globalMax).toFixed(3)));
}
function decodeAudioToMonoPcm16(filePath, sampleRate) {
  ensureFfmpegPath();
  const res = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", filePath, "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "pipe:1"],
    { maxBuffer: 128 * 1024 * 1024, windowsHide: true }
  );
  if (res.error || res.status !== 0 || !res.stdout || res.stdout.length < 2) {
    return null;
  }
  return res.stdout;
}
function extractWavPeaks(filePath, numPeaks = 300, cacheTempDir = null) {
  try {
    if (!filePath || !fs5.existsSync(filePath)) return [];
    const stat = fs5.statSync(filePath);
    if (!stat.isFile()) return [];
    const safeNumPeaks = Math.max(1, Math.min(1e4, Math.floor(Number(numPeaks) || 300)));
    const resolvedFile = path6.resolve(filePath);
    const fallbackTempDir = cacheTempDir || (process.env.KARASTUDIO_USER_DATA ? path6.join(process.env.KARASTUDIO_USER_DATA, "temp") : null);
    let cachePath = path6.join(path6.dirname(filePath), "waveform.peaks.json");
    if (fallbackTempDir) {
      const resolvedTemp = path6.resolve(fallbackTempDir).toLowerCase();
      const isInsideTemp = resolvedFile.toLowerCase().startsWith(resolvedTemp + path6.sep) || resolvedFile.toLowerCase().startsWith(resolvedTemp + "/");
      if (!isInsideTemp) {
        fs5.mkdirSync(fallbackTempDir, { recursive: true });
        const extHash = crypto22.createHash("sha1").update(resolvedFile).digest("hex").slice(0, 16);
        cachePath = path6.join(fallbackTempDir, `ext_peaks_${extHash}.json`);
      }
    }
    const entryKey = path6.basename(filePath);
    const existingCache = tryReadValidPeaksCache(cachePath);
    const cachedEntry = existingCache.entries[entryKey];
    if (cachedEntry && typeof cachedEntry === "object" && cachedEntry.size === stat.size && cachedEntry.mtimeMs === stat.mtimeMs && cachedEntry.numPeaks === safeNumPeaks && Array.isArray(cachedEntry.peaks) && cachedEntry.peaks.length === safeNumPeaks && cachedEntry.peaks.every((v) => typeof v === "number" && Number.isFinite(v))) {
      return [...cachedEntry.peaks];
    }
    let peaks = [];
    let riff = null;
    let wavBuf = null;
    if (hasRiffWaveHeader(filePath)) {
      wavBuf = fs5.readFileSync(filePath);
      riff = parseRiffWave(wavBuf);
    }
    if (riff && wavBuf && riff.audioFormat !== 65534) {
      peaks = computePeaksFromPcmBuffer(
        wavBuf,
        riff.dataOffset,
        riff.dataSize,
        riff.audioFormat,
        riff.bitsPerSample,
        safeNumPeaks
      );
    }
    if (peaks.length === 0) {
      const pcm = decodeAudioToMonoPcm16(filePath, 8e3);
      if (pcm) {
        peaks = computePeaksFromPcmBuffer(pcm, 0, pcm.length, 1, 16, safeNumPeaks);
      }
    }
    if (peaks.length > 0) {
      try {
        const latestCache = tryReadValidPeaksCache(cachePath);
        latestCache.entries[entryKey] = {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          numPeaks: safeNumPeaks,
          peaks
        };
        writePeaksCacheAtomic(cachePath, latestCache);
      } catch {
      }
    }
    return peaks;
  } catch {
    return [];
  }
}
function computeVocalActivityFromPcm(buf, audioFormat, numChannels, sampleRate, bitsPerSample, dataOffset, dataSize, frameSec, opts = {}) {
  const bytesPerSample = bitsPerSample / 8;
  if (bytesPerSample !== 2 && bytesPerSample !== 4) return null;
  const bytesPerFrame = bytesPerSample * numChannels;
  const totalFrames = Math.floor(dataSize / bytesPerFrame);
  if (totalFrames <= 0) return null;
  const samplesPerHop = Math.max(1, Math.round(sampleRate * frameSec));
  const numHops = Math.ceil(totalFrames / samplesPerHop);
  const rmsArr = new Float32Array(numHops);
  const stride = Math.max(1, Math.floor(samplesPerHop / 80));
  for (let h = 0; h < numHops; h++) {
    const fStart = h * samplesPerHop;
    const fEnd = Math.min(totalFrames, fStart + samplesPerHop);
    let sumSq = 0;
    let cnt = 0;
    for (let f = fStart; f < fEnd; f += stride) {
      const bytePos = dataOffset + f * bytesPerFrame;
      if (bytePos + bytesPerFrame > buf.length) break;
      let mono = 0;
      if (audioFormat === 3 && bytesPerSample === 4) {
        for (let ch = 0; ch < numChannels; ch++) {
          mono += buf.readFloatLE(bytePos + ch * 4);
        }
        mono /= numChannels;
      } else if (bytesPerSample === 2) {
        for (let ch = 0; ch < numChannels; ch++) {
          mono += buf.readInt16LE(bytePos + ch * 2) / 32768;
        }
        mono /= numChannels;
      } else {
        for (let ch = 0; ch < numChannels; ch++) {
          mono += buf.readInt32LE(bytePos + ch * 4) / 2147483648;
        }
        mono /= numChannels;
      }
      sumSq += mono * mono;
      cnt++;
    }
    rmsArr[h] = cnt > 0 ? Math.sqrt(sumSq / cnt) : 0;
  }
  const sorted = Float32Array.from(rmsArr).sort();
  const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] || 0.05;
  const p20 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.2))] || 0;
  const threshold = opts.localClipMode ? p90 < 0.018 ? 1 : Math.max(0.015, Math.min(0.032, p90 * 0.18)) : Math.max(0.02, p20 * 2.5, p90 * 0.24);
  const activeFlags = new Uint8Array(numHops);
  for (let h = 0; h < numHops; h++) {
    if (rmsArr[h] >= threshold) activeFlags[h] = 1;
  }
  for (let h = 1; h < numHops - 1; h++) {
    if (!activeFlags[h] && activeFlags[h - 1] && activeFlags[h + 1]) {
      activeFlags[h] = 1;
    }
  }
  const durationSec = totalFrames / sampleRate;
  const getActiveSeconds = (startSec, endSec) => {
    if (endSec <= startSec) return 0;
    const i0 = Math.max(0, Math.floor(startSec / frameSec));
    const i1 = Math.min(numHops, Math.ceil(endSec / frameSec));
    let activeCount = 0;
    for (let i = i0; i < i1; i++) {
      if (activeFlags[i]) activeCount++;
    }
    return Number((activeCount * frameSec).toFixed(3));
  };
  const getActiveRatio = (startSec, endSec) => {
    const span = endSec - startSec;
    if (span <= 0.01) return 0;
    return Math.min(1, getActiveSeconds(startSec, endSec) / span);
  };
  const getMeanRms = (startSec, endSec) => {
    if (endSec <= startSec) return 0;
    const i0 = Math.max(0, Math.floor(startSec / frameSec));
    const i1 = Math.min(numHops, Math.ceil(endSec / frameSec));
    if (i1 <= i0) return 0;
    let sum = 0;
    for (let i = i0; i < i1; i++) sum += rmsArr[i];
    return sum / (i1 - i0);
  };
  return {
    frameSec,
    durationSec,
    p90,
    activeFlags,
    getActiveSeconds,
    getActiveRatio,
    getMeanRms
  };
}
function extractSingleVocalActivityMap(filePath, frameSec = 0.05, opts = {}) {
  if (!filePath || !fs5.existsSync(filePath)) return null;
  if (hasRiffWaveHeader(filePath)) {
    const buf = fs5.readFileSync(filePath);
    const riff = parseRiffWave(buf);
    if (riff) {
      return computeVocalActivityFromPcm(
        buf,
        riff.audioFormat,
        riff.numChannels,
        riff.sampleRate,
        riff.bitsPerSample,
        riff.dataOffset,
        riff.dataSize,
        frameSec,
        opts
      );
    }
  }
  const pcm = decodeAudioToMonoPcm16(filePath, 16e3);
  if (!pcm) return null;
  return computeVocalActivityFromPcm(pcm, 1, 1, 16e3, 16, 0, pcm.length, frameSec, opts);
}
function extractVocalActivityMap(filePath, frameSec = 0.05) {
  try {
    const primary = extractSingleVocalActivityMap(filePath, frameSec);
    if (!primary) return null;
    const baseName = path6.basename(filePath || "").toLowerCase();
    if (baseName.startsWith("vocals_dry.")) {
      const dir = path6.dirname(filePath);
      const ext = path6.extname(filePath);
      for (const candExt of [ext, ".wav", ".flac"]) {
        const sibPath = path6.join(dir, `vocals${candExt}`);
        if (sibPath !== filePath && fs5.existsSync(sibPath)) {
          const wetMap = extractSingleVocalActivityMap(sibPath, frameSec);
          if (wetMap && wetMap.activeFlags.length > 0) {
            const len = Math.min(primary.activeFlags.length, wetMap.activeFlags.length);
            const minRunFrames = Math.max(4, Math.round(0.2 / frameSec));
            let runSt = -1;
            for (let i = 0; i <= len; i++) {
              const wetOnly = i < len && wetMap.activeFlags[i] === 1 && primary.activeFlags[i] === 0;
              if (wetOnly && runSt < 0) {
                runSt = i;
              } else if (!wetOnly && runSt >= 0) {
                if (i - runSt >= minRunFrames) {
                  for (let k = runSt; k < i; k++) primary.activeFlags[k] = 1;
                }
                runSt = -1;
              }
            }
          }
          break;
        }
      }
    }
    return primary;
  } catch {
    return null;
  }
}
function extractAudioWav(videoPath, outWavPath) {
  return new Promise((resolve, reject) => {
    const proc = spawn2(
      "ffmpeg",
      ["-y", "-threads", "0", "-i", videoPath, "-vn", "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", outWavPath],
      { windowsHide: true }
    );
    let errBuf = "";
    proc.stderr?.on("data", (d) => {
      errBuf += d.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0 && fs5.existsSync(outWavPath)) {
        resolve(outWavPath);
      } else {
        reject(new Error(`FFmpeg audio extract failed (${code}): ${errBuf.slice(-300)}`));
      }
    });
  });
}
function generateVideoThumb(videoPath, outJpgPath) {
  return new Promise((resolve) => {
    if (fs5.existsSync(outJpgPath)) return resolve(outJpgPath);
    const proc = spawn2(
      "ffmpeg",
      ["-y", "-ss", "00:00:02", "-i", videoPath, "-frames:v", "1", "-vf", "scale=480:-1", "-q:v", "4", outJpgPath],
      { windowsHide: true }
    );
    proc.on("error", () => resolve(null));
    proc.on("close", () => resolve(fs5.existsSync(outJpgPath) ? outJpgPath : null));
  });
}
var MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".ts": "video/mp2t",
  ".flv": "video/x-flv",
  ".wmv": "video/x-ms-wmv",
  ".mpg": "video/mpeg",
  ".mpeg": "video/mpeg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".mp3": "audio/mpeg",
  ".mp2": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".m4b": "audio/mp4",
  ".m4r": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/opus",
  ".weba": "audio/webm",
  ".wma": "audio/x-ms-wma",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
  ".aifc": "audio/aiff",
  ".mka": "audio/x-matroska",
  ".ac3": "audio/ac3",
  ".amr": "audio/amr",
  ".caf": "audio/x-caf",
  ".au": "audio/basic",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp"
};
function streamLocalMedia(req, res) {
  const filePath = String(req.query.path || "");
  if (!filePath || !fs5.existsSync(filePath)) {
    res.status(404).json({ error: "Media file not found" });
    return;
  }
  const stat = fs5.statSync(filePath);
  if (!stat.isFile()) {
    res.status(404).json({ error: "Media file not found" });
    return;
  }
  const fileSize = stat.size;
  const ext = path6.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] || "application/octet-stream";
  const isAudioFile = ext === ".wav" || ext === ".mp3" || ext === ".flac" || ext === ".ogg" || ext === ".m4a" || ext === ".aac" || ext === ".opus";
  const isImageFile = ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp" || ext === ".gif" || ext === ".svg";
  const etag = `"${fileSize}-${Math.trunc(stat.mtimeMs)}"`;
  const reqOrigin = typeof req.headers.origin === "string" ? req.headers.origin : "";
  const isLocalOrigin = reqOrigin === "null" || reqOrigin.startsWith("file://") || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(reqOrigin);
  const cacheHeaders = {
    ...isLocalOrigin ? { "Access-Control-Allow-Origin": reqOrigin, "Vary": "Origin" } : {},
    "Accept-Ranges": "bytes",
    "Cache-Control": isImageFile ? "private, max-age=3600" : "no-store",
    "ETag": etag
  };
  const rawRange = req.headers.range;
  const range = Array.isArray(rawRange) ? rawRange[0] : rawRange;
  if (range !== void 0) {
    if (fileSize === 0) {
      res.writeHead(416, {
        "Content-Range": "bytes */0",
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    const match = /^bytes=(\d*)-(\d*)$/i.exec(String(range).trim());
    if (!match) {
      res.writeHead(416, {
        "Content-Range": `bytes */${fileSize}`,
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    const [, startStr, endStr] = match;
    let start;
    let end;
    if (startStr === "" && endStr !== "") {
      const suffixLen = parseInt(endStr, 10);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.writeHead(416, {
          "Content-Range": `bytes */${fileSize}`,
          "Accept-Ranges": "bytes"
        });
        res.end();
        return;
      }
      start = Math.max(0, fileSize - suffixLen);
      end = fileSize - 1;
    } else if (startStr !== "") {
      start = parseInt(startStr, 10);
      const defaultSpan = Math.min(start + 2 * 1024 * 1024 - 1, fileSize - 1);
      const rawEnd = endStr !== "" ? parseInt(endStr, 10) : defaultSpan;
      end = Math.min(rawEnd, fileSize - 1);
    } else {
      res.writeHead(416, {
        "Content-Range": `bytes */${fileSize}`,
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || start > end) {
      res.writeHead(416, {
        "Content-Range": `bytes */${fileSize}`,
        "Accept-Ranges": "bytes"
      });
      res.end();
      return;
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      ...cacheHeaders,
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Content-Length": chunkSize,
      "Content-Type": contentType
    });
    const stream = fs5.createReadStream(filePath, { start, end, highWaterMark: 256 * 1024 });
    res.on("close", () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on("error", () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  } else {
    res.writeHead(200, {
      ...cacheHeaders,
      "Content-Length": fileSize,
      "Content-Type": contentType
    });
    if (fileSize === 0) {
      res.end();
      return;
    }
    const stream = fs5.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    res.on("close", () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.on("error", () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
  }
}

// server/local/routes/system.mjs
import { Router as Router5 } from "express";
import fs18 from "fs";
import path19 from "path";
function createSystemRouter(ctx) {
  const router = Router5();
  router.get("/api/system/health", (_req, res) => {
    res.json({
      ok: true,
      app: "Karamax",
      version: ctx.appVersion || "1.4.0",
      uptimeSec: Math.round(process.uptime()),
      activeSubprocesses: ctx.activeProcs.size
    });
  });
  router.get("/api/system/status", (_req, res) => {
    const cfg = ctx.loadConfig();
    res.json({
      ok: true,
      hardware: ctx.hwProfile,
      config: ctx.sanitizeConfigForResponse(cfg),
      semaphores: {
        ai: { active: ctx.aiSemaphore.active, max: ctx.aiSemaphore.max, pending: ctx.aiSemaphore.pending },
        render: { active: ctx.renderSemaphore.active, max: ctx.renderSemaphore.max, pending: ctx.renderSemaphore.pending }
      }
    });
  });
  router.get(["/api/system/hardware-profile", "/api/system/hardware"], (_req, res) => {
    res.json(ctx.hwProfile);
  });
  router.post("/api/system/concurrency", (req, res) => {
    const aiMax = Number(req.body?.aiConcurrency);
    const renderMax = Number(req.body?.renderConcurrency);
    if (Number.isFinite(aiMax) && aiMax >= 1) ctx.aiSemaphore.setMaxConcurrency(Math.min(2, aiMax));
    if (Number.isFinite(renderMax) && renderMax >= 1) ctx.renderSemaphore.setMaxConcurrency(Math.min(4, renderMax));
    res.json({
      ok: true,
      aiConcurrency: ctx.aiSemaphore.max,
      renderConcurrency: ctx.renderSemaphore.max
    });
  });
  router.get("/api/config", (_req, res) => {
    res.json(ctx.sanitizeConfigForResponse(ctx.loadConfig()));
  });
  router.post("/api/config", (req, res) => {
    let payload = req.body;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        return res.status(400).json({ ok: false, error: "Config payload phải là JSON hợp lệ." });
      }
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return res.status(400).json({ ok: false, error: "Config payload phải là một đối tượng JSON." });
    }
    const updated = ctx.saveConfig(payload);
    return res.json({ ok: true, config: ctx.sanitizeConfigForResponse(updated) });
  });
  router.get("/api/system/temp-stats", (_req, res) => {
    try {
      const stats = getTempStats({
        tempDir: ctx.tempDir,
        uploadsDir: ctx.uploadsDir,
        projectsDir: ctx.projectsDir,
        activeSessionIds: ctx.collectActiveSessionIds(),
        activeRootFiles: ctx.collectActiveRootFiles()
      });
      res.json(stats);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/system/clean-temp", (req, res) => {
    try {
      const includeRecentOrphans = Boolean(req.body?.includeRecentOrphans);
      const maxAgeDays = typeof req.body?.maxAgeDays === "number" && Number.isFinite(req.body.maxAgeDays) && req.body.maxAgeDays >= 0 ? req.body.maxAgeDays : 7;
      const result = cleanTemp({
        tempDir: ctx.tempDir,
        uploadsDir: ctx.uploadsDir,
        projectsDir: ctx.projectsDir,
        includeRecentOrphans,
        maxAgeDays,
        activeSessionIds: ctx.collectActiveSessionIds(),
        activeRootFiles: ctx.collectActiveRootFiles()
      });
      if (result.abortedReason) {
        return res.status(409).json({
          ok: false,
          error: result.abortedReason,
          deletedSessions: [],
          deletedFiles: 0,
          freedBytes: 0,
          protectedCount: result.protectedCount,
          abortedReason: result.abortedReason
        });
      }
      return res.json({
        ok: true,
        deletedSessions: result.deletedSessions,
        deletedFiles: result.deletedFiles,
        freedBytes: result.freedBytes,
        protectedCount: result.protectedCount,
        ...result.skippedLockedCount ? { skippedLockedCount: result.skippedLockedCount } : {}
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/fonts", (req, res) => {
    try {
      const refresh = String(req.query.refresh || "") === "1";
      const catalog = ctx.fontLibrary.getCatalog(refresh);
      res.json({ ok: true, ...catalog });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/fonts/file/:id", (req, res) => {
    const id = String(req.params.id || "").replace(/[^a-fA-F0-9]/g, "");
    const fontPath = ctx.fontLibrary.getFontFilePathById(id);
    if (!fontPath || !fs18.existsSync(fontPath)) {
      return res.status(404).end("Font not found");
    }
    const ext = path19.extname(fontPath).toLowerCase();
    const mime = ext === ".otf" ? "font/otf" : ext === ".ttc" ? "font/collection" : "font/ttf";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.sendFile(fontPath);
  });
  router.post("/api/fonts/import", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const imported = ctx.fontLibrary.importFontFile(filePath);
      const catalog = ctx.fontLibrary.getCatalog();
      return res.json({ ok: true, font: imported, catalog });
    } catch (err) {
      return res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
  router.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    req.socket?.setTimeout?.(0);
    ctx.sseClients.add(res);
    try {
      res.write(": connected\n\n");
    } catch {
      ctx.sseClients.delete(res);
      return;
    }
    const heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      try {
        res.write(": ping\n\n");
      } catch {
        cleanup();
      }
    }, 2e4);
    heartbeat.unref?.();
    ctx.sseTimers.add(heartbeat);
    let cleaned = false;
    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      ctx.sseTimers.delete(heartbeat);
      ctx.sseClients.delete(res);
    }
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  });
  router.get("/api/batch/job-progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId) {
      return res.json(ctx.jobProgressMap.get(jobId) || null);
    }
    return res.json(Object.fromEntries(ctx.jobProgressMap.entries()));
  });
  router.post(["/api/jobs/cancel", "/api/export/cancel"], (req, res) => {
    const jobId = req.body?.jobId ? String(req.body.jobId) : void 0;
    ctx.terminateJobSubprocesses(jobId);
    res.json({ ok: true, cancelledJobId: jobId || "all" });
  });
  router.post("/api/system/shutdown", (_req, res) => {
    ctx.terminateAllSubprocesses();
    res.json({ ok: true });
  });
  return router;
}

// server/local/routes/accountRoutes.mjs
import { Router } from "express";
async function fetchCloudJson(baseUrl, endpoint, { method = "GET", token = "", body = null, timeoutMs = 15e3, appVersion = "" } = {}) {
  const url = `${String(baseUrl || "").replace(/\/+$/, "")}${endpoint}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (appVersion) headers["X-Karamax-Version"] = appVersion;
    const init = { method, headers, signal: controller.signal };
    if (body !== null && method !== "GET" && method !== "HEAD") {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(url, init);
    const data = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }));
    return { status: res.status, ok: res.ok, data };
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    return {
      status: 503,
      ok: false,
      networkError: true,
      data: {
        ok: false,
        code: isAbort ? "CLOUD_TIMEOUT" : "CLOUD_UNREACHABLE",
        message: isAbort ? "Kết nối máy chủ Karamax quá thời gian chờ." : `Không kết nối được máy chủ Karamax (${baseUrl}).`
      }
    };
  } finally {
    clearTimeout(timer);
  }
}
function createAccountRouter(ctx) {
  const router = Router();
  const { accountStore, licenseGuard } = ctx;
  let cachedMeta = null;
  let cachedMetaAt = 0;
  async function syncCloudMeta(force = false) {
    const now = Date.now();
    if (!force && cachedMeta && now - cachedMetaAt < 6e4) {
      return { reachable: true, meta: cachedMeta };
    }
    const baseUrl = accountStore.getCloudApiUrl();
    const res = await fetchCloudJson(baseUrl, "/v1/meta", { timeoutMs: 3500 });
    if (res.ok && res.data?.ok) {
      cachedMeta = res.data;
      cachedMetaAt = now;
      if (res.data.ed25519PublicKeyPem) {
        accountStore.setEd25519PublicKeyPem(res.data.ed25519PublicKeyPem);
      }
      return { reachable: true, meta: res.data };
    }
    return { reachable: false, meta: cachedMeta };
  }
  async function activateAndPersistSession({ accessToken, user }) {
    const baseUrl = accountStore.getCloudApiUrl();
    await syncCloudMeta(false);
    const meRes = await fetchCloudJson(baseUrl, "/v1/auth/me", { token: accessToken, timeoutMs: 8e3 });
    const latestUser = meRes.ok && meRes.data?.user ? meRes.data.user : user || null;
    const devices = meRes.ok && Array.isArray(meRes.data?.devices) ? meRes.data.devices : [];
    const actRes = await fetchCloudJson(baseUrl, "/v1/license/activate", {
      method: "POST",
      token: accessToken,
      body: {
        deviceHash: accountStore.getDeviceHash(),
        deviceName: accountStore.getDeviceName()
      },
      timeoutMs: 8e3
    });
    if (actRes.ok && actRes.data?.licenseToken) {
      accountStore.setSession({
        accessToken,
        user: latestUser,
        devices,
        licenseToken: actRes.data.licenseToken
      });
      return {
        ok: true,
        activated: true,
        user: latestUser,
        devices,
        license: licenseGuard.verifyLocalLicense()
      };
    }
    accountStore.setSession({
      accessToken,
      user: latestUser,
      devices: Array.isArray(actRes.data?.activeDevices) ? actRes.data.activeDevices : devices,
      licenseToken: ""
    });
    return {
      ok: true,
      activated: false,
      activationError: actRes.data || { code: "ACTIVATE_FAILED", message: "Không thể kích hoạt thiết bị." },
      user: latestUser,
      devices: accountStore.getDevices(),
      license: licenseGuard.verifyLocalLicense()
    };
  }
  function buildStatusResponse({ cloudReachable, meta }) {
    const license = licenseGuard.verifyLocalLicense();
    const user = accountStore.getUser();
    const authenticated = Boolean(accountStore.getAccessToken() && user);
    const cfg = ctx.loadConfig();
    return {
      ok: true,
      cloudApiUrl: accountStore.getCloudApiUrl(),
      useCloudAlign: Boolean(cfg.useCloudAlign || process.env.KARASTUDIO_USE_CLOUD_ALIGN === "1"),
      cloudReachable: Boolean(cloudReachable),
      authenticated,
      user,
      devices: accountStore.getDevices(),
      deviceHash: accountStore.getDeviceHash(),
      deviceName: accountStore.getDeviceName(),
      license,
      isPro: Boolean(license.isPro),
      plan: license.isPro ? license.plan : "free",
      lastSyncAt: accountStore.getLastSyncAt(),
      authProviders: meta?.authProviders || { email: true, google: false },
      plans: Array.isArray(meta?.plans) ? meta.plans : [
        { id: "free", name: "Miễn phí", maxDevices: 1, priceMonthVnd: 0 },
        { id: "pro", name: "Karamax Pro", maxDevices: 2, priceMonthVnd: 199e3, priceYearVnd: 169e4 }
      ]
    };
  }
  router.get("/api/account/status", async (req, res) => {
    const probe = String(req.query?.probe || "1") !== "0";
    const metaInfo = probe ? await syncCloudMeta(false) : { reachable: Boolean(cachedMeta), meta: cachedMeta };
    return res.json(buildStatusResponse({ cloudReachable: metaInfo.reachable, meta: metaInfo.meta }));
  });
  router.post("/api/account/config", async (req, res) => {
    try {
      const { cloudApiUrl, useCloudAlign, ed25519PublicKeyPem } = req.body || {};
      if (typeof cloudApiUrl === "string") {
        accountStore.setCloudApiUrl(cloudApiUrl);
        ctx.saveConfig({ cloudApiUrl: cloudApiUrl.trim().replace(/\/+$/, "") });
        cachedMeta = null;
      }
      if (typeof useCloudAlign === "boolean") {
        ctx.saveConfig({ useCloudAlign });
      }
      if (typeof ed25519PublicKeyPem === "string" && ed25519PublicKeyPem.trim()) {
        accountStore.setEd25519PublicKeyPem(ed25519PublicKeyPem);
      }
      const metaInfo = await syncCloudMeta(true);
      return res.json(buildStatusResponse({ cloudReachable: metaInfo.reachable, meta: metaInfo.meta }));
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/account/desktop-start", async (_req, res) => {
    await syncCloudMeta(false);
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/auth/desktop-start", { method: "POST", body: {}, timeoutMs: 8e3 });
    if (!out.ok) {
      return res.status(out.status).json(out.data);
    }
    return res.json(out.data);
  });
  router.get("/api/account/desktop-poll", async (req, res) => {
    const state = String(req.query?.state || "").trim();
    if (!state) {
      return res.status(400).json({ ok: false, code: "MISSING_STATE", message: "Thiếu mã phiên đăng nhập." });
    }
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, `/v1/auth/desktop-poll?state=${encodeURIComponent(state)}`, { timeoutMs: 8e3 });
    if (!out.ok) {
      return res.status(out.status).json(out.data);
    }
    if (out.data?.status === "authenticated" && out.data?.accessToken) {
      const synced = await activateAndPersistSession({
        accessToken: out.data.accessToken,
        user: out.data.user
      });
      return res.json({
        ok: true,
        status: "authenticated",
        ...synced
      });
    }
    return res.json(out.data);
  });
  router.post("/api/account/login", async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/auth/login", {
      method: "POST",
      body: { email, password },
      timeoutMs: 1e4
    });
    if (!out.ok || !out.data?.accessToken) {
      return res.status(out.status).json(out.data);
    }
    const synced = await activateAndPersistSession({
      accessToken: out.data.accessToken,
      user: out.data.user
    });
    return res.json(synced);
  });
  router.post("/api/account/register", async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const displayName = req.body?.displayName ? String(req.body.displayName).trim() : void 0;
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/auth/register", {
      method: "POST",
      body: { email, password, ...displayName ? { displayName } : {} },
      timeoutMs: 1e4
    });
    if (!out.ok || !out.data?.accessToken) {
      return res.status(out.status).json(out.data);
    }
    const synced = await activateAndPersistSession({
      accessToken: out.data.accessToken,
      user: out.data.user
    });
    return res.status(201).json(synced);
  });
  router.post("/api/account/refresh", async (_req, res) => {
    const token = accountStore.getAccessToken();
    if (!token) {
      return res.status(401).json({ ok: false, code: "NOT_AUTHENTICATED", message: "Bạn chưa đăng nhập tài khoản Karamax." });
    }
    const baseUrl = accountStore.getCloudApiUrl();
    await syncCloudMeta(true);
    const meRes = await fetchCloudJson(baseUrl, "/v1/auth/me", { token, timeoutMs: 8e3 });
    if (!meRes.ok) {
      if (meRes.status === 401) accountStore.clearSession();
      return res.status(meRes.status).json(meRes.data);
    }
    const refRes = await fetchCloudJson(baseUrl, "/v1/license/refresh", {
      method: "POST",
      token,
      body: { deviceHash: accountStore.getDeviceHash() },
      timeoutMs: 8e3
    });
    if (refRes.ok && refRes.data?.licenseToken) {
      accountStore.setSession({
        user: meRes.data.user,
        devices: meRes.data.devices || [],
        licenseToken: refRes.data.licenseToken
      });
      return res.json(buildStatusResponse({ cloudReachable: true, meta: cachedMeta }));
    }
    if (refRes.status === 403 && refRes.data?.code === "DEVICE_NOT_ACTIVE") {
      const synced = await activateAndPersistSession({ accessToken: token, user: meRes.data.user });
      return res.json({ ...buildStatusResponse({ cloudReachable: true, meta: cachedMeta }), ...synced });
    }
    return res.status(refRes.status).json(refRes.data);
  });
  router.post("/api/account/reset-device", async (req, res) => {
    const token = accountStore.getAccessToken();
    if (!token) {
      return res.status(401).json({ ok: false, code: "NOT_AUTHENTICATED", message: "Chưa đăng nhập." });
    }
    const targetHash = String(req.body?.deviceHash || accountStore.getDeviceHash()).trim();
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/license/reset-device", {
      method: "POST",
      token,
      body: { deviceHash: targetHash },
      timeoutMs: 8e3
    });
    if (!out.ok) {
      return res.status(out.status).json(out.data);
    }
    if (targetHash === accountStore.getDeviceHash()) {
      accountStore.setSession({ licenseToken: "" });
    }
    const meRes = await fetchCloudJson(baseUrl, "/v1/auth/me", { token, timeoutMs: 8e3 });
    if (meRes.ok && meRes.data?.user) {
      accountStore.setSession({ user: meRes.data.user, devices: meRes.data.devices || [] });
    }
    return res.json({
      ok: true,
      revokedDeviceHash: targetHash,
      status: buildStatusResponse({ cloudReachable: true, meta: cachedMeta })
    });
  });
  router.post("/api/account/logout", (_req, res) => {
    accountStore.clearSession();
    return res.json(buildStatusResponse({ cloudReachable: Boolean(cachedMeta), meta: cachedMeta }));
  });
  router.post("/api/account/check-gate", (req, res) => {
    const b = req.body || {};
    const evaluation = licenseGuard.evaluateOutputGate({
      action: String(b.action || "export_video"),
      project: b.project || {},
      subtitleStyle: b.subtitleStyle || null,
      exportConfig: b.exportConfig || {},
      allowFreeWatermark: Boolean(b.allowFreeWatermark),
      mediaKeys: b.mediaKeys || null
    });
    return res.json({ ok: true, ...evaluation });
  });
  router.post("/api/account/record-ai-usage", (req, res) => {
    const b = req.body || {};
    accountStore.recordAiUsage({
      projectId: b.projectId || "",
      vocalsPath: b.vocalsPath || "",
      videoPath: b.videoPath || "",
      songTitle: b.songTitle || "",
      aiReceipt: b.aiReceipt || "",
      source: b.source || "karamax_ai"
    });
    return res.json({ ok: true });
  });
  router.get("/api/account/templates", async (_req, res) => {
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/templates/catalog", {
      token: accountStore.getAccessToken(),
      timeoutMs: 8e3
    });
    return res.status(out.status).json(out.data);
  });
  router.get("/api/account/templates/:id/download-url", async (req, res) => {
    const token = accountStore.getAccessToken();
    if (!token) {
      return res.status(401).json({ ok: false, code: "NOT_AUTHENTICATED", message: "Vui lòng đăng nhập để tải Mẫu VIP." });
    }
    const id = encodeURIComponent(String(req.params.id || "").trim());
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, `/v1/templates/${id}/download-url`, {
      token,
      timeoutMs: 8e3
    });
    return res.status(out.status).json(out.data);
  });
  return router;
}

// server/local/routes/runtimeRoutes.mjs
import { Router as Router2 } from "express";

// server/local/runtimeBootstrap.mjs
import fs13 from "fs";
import path8 from "path";

// server/local/runtimeProbe.mjs
import crypto5 from "crypto";
import fs7 from "fs";
import path5 from "path";
import { spawn as spawn4, spawnSync as spawnSync2 } from "child_process";
var VC_REDIST_URL = "https://aka.ms/vs/17/release/vc_redist.x64.exe";
var DEFAULT_CDN_BASE = "https://cdn.karamax.vn/runtime/v1";
function getFallbackRuntimeManifest() {
  return {
    schemaVersion: 1,
    manifestVersion: "1.3.0-r1",
    source: "fallback",
    vcRedistUrl: VC_REDIST_URL,
    packs: {
      default_cpu: {
        id: "default_cpu",
        title: "Gói Mặc định (CPU / DirectML — Mọi máy tính)",
        subtitle: "Gồm FFmpeg, Python 3.11 ONNX Runtime và 3 model tách nhạc UVR-MDX-NET",
        recommendedFor: "all",
        totalSizeMb: 480,
        requiresNvidia: false,
        files: [
          {
            id: "ffmpeg_win64",
            label: "FFmpeg 7.x Static (Win64)",
            kind: "zip",
            targetSubdir: "ffmpeg-btb",
            checkRelPath: "ffmpeg-btb/bin/ffmpeg.exe",
            url: `${DEFAULT_CDN_BASE}/ffmpeg-btb-win64.zip`,
            sizeBytes: 146800640,
            minBytes: 1e7,
            sha256: null
          },
          {
            id: "python_runtime_cpu",
            label: "Python 3.11 Embedded + ONNX Runtime + SciPy",
            kind: "zip",
            targetSubdir: "python_runtime",
            checkRelPath: "python_runtime/python.exe",
            url: `${DEFAULT_CDN_BASE}/python-runtime-cpu-win64.zip`,
            sizeBytes: 178257920,
            minBytes: 2e7,
            sha256: null
          },
          {
            id: "uvr_inst_hq_3",
            label: "UVR-MDX-NET Inst HQ 3 (Tách nhạc nền)",
            kind: "file",
            targetRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
            checkRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
            url: "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
            sizeBytes: 66759214,
            minBytes: 5e7,
            sha256: "317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc"
          },
          {
            id: "uvr_voc_ft",
            label: "UVR-MDX-NET Voc FT (Tách giọng hát)",
            kind: "file",
            targetRelPath: "uvr_models/UVR-MDX-NET-Voc_FT.onnx",
            checkRelPath: "uvr_models/UVR-MDX-NET-Voc_FT.onnx",
            url: "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx",
            sizeBytes: 66762490,
            minBytes: 5e7,
            sha256: "534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111"
          },
          {
            id: "uvr_reverb_hq",
            label: "Reverb HQ By FoxJoy (Khử vang phòng)",
            kind: "file",
            targetRelPath: "uvr_models/Reverb_HQ_By_FoxJoy.onnx",
            checkRelPath: "uvr_models/Reverb_HQ_By_FoxJoy.onnx",
            url: "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/Reverb_HQ_By_FoxJoy.onnx",
            sizeBytes: 66780123,
            minBytes: 5e7,
            sha256: "233bb5c6aaa365e568659a0a81211746fa881f8f47f82d9e864fce1f7692db80"
          }
        ]
      },
      rtx_roformer: {
        id: "rtx_roformer",
        title: "Gói Nâng cao GPU NVIDIA RTX (Studio SOTA)",
        subtitle: "Bổ sung PyTorch CUDA + Mel-Band RoFormer 11.43 dB (tách vocal siêu sạch cho RTX >= 6GB)",
        recommendedFor: "nvidia_rtx",
        includesPack: "default_cpu",
        totalSizeMb: 3500,
        requiresNvidia: true,
        minVramGb: 6,
        files: [
          {
            id: "pytorch_cuda_runtime",
            label: "PyTorch CUDA 12.x Runtime (NVIDIA GPU)",
            kind: "zip",
            targetSubdir: "omnivoice",
            checkRelPath: "omnivoice/torch/__init__.py",
            url: `${DEFAULT_CDN_BASE}/pytorch-cuda-win64.zip`,
            sizeBytes: 265e7,
            minBytes: 5e8,
            sha256: null
          },
          {
            id: "mel_band_roformer_1143",
            label: "Mel-Band RoFormer Vocal SOTA (11.43 dB)",
            kind: "file",
            targetRelPath: "uvr_models/model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
            checkRelPath: "uvr_models/model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
            url: "https://huggingface.co/Eddycrack864/Music-Source-Separation-Training/resolve/main/model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
            sizeBytes: 1007816988,
            minBytes: 8e8,
            sha256: "21b9d0958e35b8ebfbe2afe69bbd5444e5ffe2f5d80ae0d583b833d2f3c0d139"
          }
        ]
      }
    }
  };
}
function safeResolveUnder(rootDir, relPath) {
  const base = path5.resolve(rootDir);
  const rel = String(relPath || "").replace(/^[/\\]+/, "");
  const full = path5.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path5.sep)) {
    throw new Error(`Unsafe target path outside runtime directory: ${relPath}`);
  }
  return full;
}
function fileExistsWithMinSize(filePath, minBytes = 1) {
  try {
    const st = fs7.statSync(filePath);
    return st.isFile() && st.size >= minBytes;
  } catch {
    return false;
  }
}
function checkVcRuntimeInstalled() {
  if (process.platform !== "win32") {
    return { installed: true, missingDlls: [], downloadUrl: VC_REDIST_URL };
  }
  const sys32 = path5.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const required = ["vcruntime140.dll", "vcruntime140_1.dll"];
  const missingDlls = required.filter((dll) => !fs7.existsSync(path5.join(sys32, dll)));
  return { installed: missingDlls.length === 0, missingDlls, downloadUrl: VC_REDIST_URL };
}
function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto5.createHash("sha256");
    const stream = fs7.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}
function fallbackExpandArchive(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    const escapedZip = zipPath.replace(/'/g, "''");
    const escapedDst = destDir.replace(/'/g, "''");
    const ps = spawn4(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDst}' -Force`
      ],
      { windowsHide: true }
    );
    let errText = "";
    ps.stderr?.on("data", (d) => {
      errText += String(d);
    });
    ps.on("error", reject);
    ps.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(errText.trim() || `Expand-Archive exited ${code}`));
    });
  });
}
function extractZipArchive(zipPath, destDir) {
  fs7.mkdirSync(destDir, { recursive: true });
  return new Promise((resolve, reject) => {
    const tar = spawn4("tar", ["-xf", zipPath, "-C", destDir], { windowsHide: true });
    let tarErr = "";
    tar.stderr?.on("data", (d) => {
      tarErr += String(d);
    });
    tar.on("error", () => {
      fallbackExpandArchive(zipPath, destDir).then(resolve, reject);
    });
    tar.on("close", (code) => {
      if (code === 0) return resolve();
      fallbackExpandArchive(zipPath, destDir).then(resolve, (fbErr) => {
        reject(new Error(`ZIP extract failed (tar=${code}: ${tarErr.trim()}; ps=${fbErr.message})`));
      });
    });
  });
}
function moveFileReplacing(src, dst) {
  fs7.mkdirSync(path5.dirname(dst), { recursive: true });
  try {
    if (fs7.existsSync(dst)) fs7.unlinkSync(dst);
    fs7.renameSync(src, dst);
  } catch {
    fs7.copyFileSync(src, dst);
    fs7.unlinkSync(src);
  }
}
function copyTreeMerge(srcDir, dstDir) {
  fs7.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs7.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path5.join(srcDir, ent.name);
    const d = path5.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyTreeMerge(s, d);
    } else if (ent.isFile()) {
      moveFileReplacing(s, d);
    }
  }
}
function probeInstalledRuntime(ctx, { forceRefresh = false, modelsRootOverride = "" } = {}) {
  const modelsRoot = modelsRootOverride ? path5.resolve(modelsRootOverride) : getSharedModelsRoot();
  bootstrapBinPaths();
  if (forceRefresh) {
    invalidateHardwareCache(ctx.tempDir);
  }
  const hw = detectHardwareProfile(ctx.projectRoot, ctx.tempDir, forceRefresh);
  const ffmpegLocalCandidates = [
    path5.join(modelsRoot, "ffmpeg-btb", "bin", "ffmpeg.exe"),
    path5.join(modelsRoot, "ffmpeg-btb", "ffmpeg.exe"),
    path5.join(modelsRoot, "bin", "ffmpeg.exe")
  ];
  const ffmpegLocalPath = ffmpegLocalCandidates.find((p) => fileExistsWithMinSize(p, 1024)) || "";
  const ffmpegReady = Boolean(ffmpegLocalPath || !modelsRootOverride && hw.ffmpegAvailable);
  const pyBin = resolvePythonBinary(ctx.projectRoot);
  const pyLocalPath = path5.join(modelsRoot, "python_runtime", "python.exe");
  let pythonReady = fileExistsWithMinSize(pyLocalPath, 1024);
  if (!pythonReady && !modelsRootOverride && pyBin) {
    try {
      const check = spawnSync2(pyBin, ["--version"], { encoding: "utf8", timeout: 2500, windowsHide: true });
      pythonReady = check.status === 0;
    } catch {
      pythonReady = false;
    }
  }
  const findModel = (filename, minBytes) => {
    const cands = [
      path5.join(modelsRoot, "uvr_models", filename),
      path5.join(modelsRoot, "models", filename)
    ];
    if (!modelsRootOverride) cands.push(path5.join(ctx.projectRoot, "models", filename));
    return cands.find((p) => fileExistsWithMinSize(p, minBytes)) || "";
  };
  const uvrInstPath = findModel("UVR-MDX-NET-Inst_HQ_3.onnx", 1e7);
  const uvrVocPath = findModel("UVR-MDX-NET-Voc_FT.onnx", 1e7);
  const uvrReverbPath = findModel("Reverb_HQ_By_FoxJoy.onnx", 1e7);
  const roformerCkptPath = findModel("model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt", 1e8);
  const torchReady = fs7.existsSync(path5.join(modelsRoot, "omnivoice", "torch", "__init__.py"));
  const vcRedist = checkVcRuntimeInstalled();
  const coreReady = Boolean(ffmpegReady && pythonReady && uvrInstPath);
  const defaultCpuReady = Boolean(coreReady && uvrVocPath && uvrReverbPath);
  const rtxRoformerReady = Boolean(defaultCpuReady && torchReady && roformerCkptPath);
  const recommendedPackId = hw.hasNvidiaGpu && hw.vramGb >= 5.5 ? "rtx_roformer" : "default_cpu";
  return {
    modelsRoot,
    vcRedist,
    hardware: {
      cpuModel: hw.cpuModel,
      cpuCores: hw.cpuCores,
      ramGb: hw.ramGb,
      hasNvidiaGpu: hw.hasNvidiaGpu,
      gpuName: hw.gpuName,
      vramGb: hw.vramGb,
      hasNvenc: hw.hasNvenc,
      tier: hw.tier,
      tierLabel: hw.tierLabel
    },
    components: {
      ffmpeg: { ready: ffmpegReady, path: ffmpegLocalPath || (hw.ffmpegAvailable ? "ffmpeg" : "") },
      python: { ready: pythonReady, path: fileExistsWithMinSize(pyLocalPath, 1024) ? pyLocalPath : pyBin },
      uvrInstHq3: { ready: Boolean(uvrInstPath), path: uvrInstPath },
      uvrVocFt: { ready: Boolean(uvrVocPath), path: uvrVocPath },
      uvrReverbHq: { ready: Boolean(uvrReverbPath), path: uvrReverbPath },
      pytorchCuda: { ready: torchReady },
      roformerCkpt: { ready: Boolean(roformerCkptPath), path: roformerCkptPath }
    },
    coreReady,
    defaultCpuReady,
    rtxRoformerReady,
    recommendedPackId,
    needsFirstRunSetup: !coreReady
  };
}

// server/local/runtimeBootstrap.mjs
function createRuntimeBootstrapManager(ctx) {
  let activeController = null;
  let activeRunPromise = null;
  let stopIntent = null;
  let cachedManifest = null;
  let cachedManifestAt = 0;
  let downloadState = {
    state: "idle",
    packId: "",
    currentFileId: "",
    currentFileLabel: "",
    fileIndex: 0,
    totalFiles: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    currentFileDownloaded: 0,
    currentFileTotal: 0,
    percent: 0,
    speedBytesPerSec: 0,
    etaSec: null,
    message: "",
    error: "",
    updatedAt: Date.now()
  };
  function patchState(patch) {
    downloadState = { ...downloadState, ...patch, updatedAt: Date.now() };
  }
  async function fetchManifest({ force = false, manifestOverride = null } = {}) {
    if (manifestOverride && typeof manifestOverride === "object") {
      return { ...manifestOverride, source: "override" };
    }
    const now = Date.now();
    if (!force && cachedManifest && now - cachedManifestAt < 6e4) {
      return cachedManifest;
    }
    const baseUrl = ctx.accountStore?.getCloudApiUrl?.() || "";
    if (baseUrl) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      try {
        const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/runtime/manifest`, {
          headers: { Accept: "application/json" },
          signal: controller.signal
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.packs) {
            cachedManifest = { ...data, source: "cloud" };
            cachedManifestAt = now;
            return cachedManifest;
          }
        }
      } catch {
      } finally {
        clearTimeout(timer);
      }
    }
    return getFallbackRuntimeManifest();
  }
  function resolvePackFiles(manifest, packId) {
    const pack = manifest?.packs?.[packId];
    if (!pack) throw new Error(`Unknown runtime pack: ${packId}`);
    const list = [];
    const seen = /* @__PURE__ */ new Set();
    const appendFiles = (p) => {
      if (!p) return;
      if (p.includesPack && manifest.packs[p.includesPack]) {
        appendFiles(manifest.packs[p.includesPack]);
      }
      for (const f of p.files || []) {
        if (!seen.has(f.id)) {
          seen.add(f.id);
          list.push(f);
        }
      }
    };
    appendFiles(pack);
    return { pack, files: list };
  }
  function isFileAlreadyInstalled(modelsRoot, file) {
    if (!file.checkRelPath) return false;
    try {
      const checkPath = safeResolveUnder(modelsRoot, file.checkRelPath);
      const minB = file.kind === "file" ? Math.max(1024, Number(file.minBytes) || 1024) : 1;
      return fileExistsWithMinSize(checkPath, minB);
    } catch {
      return false;
    }
  }
  async function downloadSingleFileResumable({ file, downloadsDir, baseDoneBytes, totalPackBytes, signal }) {
    const partPath = path8.join(downloadsDir, `${file.id}.part`);
    fs13.mkdirSync(downloadsDir, { recursive: true });
    let existingBytes = 0;
    if (fs13.existsSync(partPath)) {
      try {
        existingBytes = fs13.statSync(partPath).size;
      } catch {
        existingBytes = 0;
      }
    }
    const headers = { "User-Agent": "KaramaxDesktop/1.3" };
    if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`;
    const res = await fetch(file.url, { headers, signal, redirect: "follow" });
    if (res.status === 416 && existingBytes > 0) return partPath;
    if (!res.ok && res.status !== 206) {
      throw new Error(`HTTP ${res.status} khi tải ${file.label}`);
    }
    const isPartial = res.status === 206 && existingBytes > 0;
    const startOffset = isPartial ? existingBytes : 0;
    const contentLen = Number(res.headers.get("content-length") || "0") || 0;
    const contentRange = String(res.headers.get("content-range") || "");
    const rangeMatch = contentRange.match(/\/(\d+)$/);
    const fileTotal = rangeMatch ? Number(rangeMatch[1]) : contentLen > 0 ? startOffset + contentLen : Number(file.sizeBytes) || 0;
    const effectivePackTotal = Math.max(totalPackBytes, baseDoneBytes + fileTotal);
    const outStream = fs13.createWriteStream(partPath, { flags: isPartial ? "a" : "w" });
    let written = startOffset;
    let speedAnchorTime = Date.now();
    let speedAnchorBytes = written;
    let smoothedSpeed = 0;
    const reader = res.body?.getReader?.();
    if (!reader) {
      outStream.close();
      throw new Error(`Response body stream unavailable for ${file.label}`);
    }
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        if (!outStream.write(buf)) {
          await new Promise((resolve) => outStream.once("drain", resolve));
        }
        written += buf.length;
        const now = Date.now();
        const dt = (now - speedAnchorTime) / 1e3;
        if (dt >= 0.2) {
          const instSpeed = (written - speedAnchorBytes) / dt;
          smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.65 + instSpeed * 0.35 : instSpeed;
          speedAnchorTime = now;
          speedAnchorBytes = written;
          const totalDone = baseDoneBytes + written;
          const remaining = Math.max(0, effectivePackTotal - totalDone);
          const pct = effectivePackTotal > 0 ? Math.min(99, Math.round(totalDone / effectivePackTotal * 100)) : 0;
          patchState({
            downloadedBytes: totalDone,
            totalBytes: effectivePackTotal,
            currentFileDownloaded: written,
            currentFileTotal: fileTotal,
            percent: pct,
            speedBytesPerSec: Math.round(smoothedSpeed),
            etaSec: smoothedSpeed > 1024 ? Math.ceil(remaining / smoothedSpeed) : null,
            message: `Đang tải ${file.label}...`
          });
        }
      }
      await new Promise((resolve, reject) => {
        outStream.end((err) => err ? reject(err) : resolve());
      });
    } catch (err) {
      try {
        await reader.cancel();
      } catch {
      }
      await new Promise((resolve) => outStream.end(() => resolve()));
      throw err;
    }
    const finalDone = baseDoneBytes + written;
    patchState({
      downloadedBytes: finalDone,
      totalBytes: effectivePackTotal,
      currentFileDownloaded: written,
      currentFileTotal: fileTotal || written,
      percent: effectivePackTotal > 0 ? Math.min(99, Math.round(finalDone / effectivePackTotal * 100)) : 99
    });
    return partPath;
  }
  async function installVerifiedFile(modelsRoot, file, partPath) {
    const stat = fs13.statSync(partPath);
    const minBytes = Number(file.minBytes) || 1;
    if (stat.size < minBytes) {
      fs13.unlinkSync(partPath);
      throw new Error(`Tệp ${file.label} quá nhỏ (${stat.size} bytes < ${minBytes} bytes). Đã xóa bản lỗi.`);
    }
    if (file.sha256) {
      patchState({ state: "verifying", message: `Đang kiểm tra mã SHA-256 cho ${file.label}...` });
      const actualHash = (await computeFileSha256(partPath)).toLowerCase();
      const expectedHash = String(file.sha256).trim().toLowerCase();
      if (actualHash !== expectedHash) {
        fs13.unlinkSync(partPath);
        const err = new Error(
          `SHA256_MISMATCH cho ${file.label} (kỳ vọng ${expectedHash.slice(0, 12)}..., nhận được ${actualHash.slice(0, 12)}...).`
        );
        err.code = "SHA256_MISMATCH";
        throw err;
      }
    }
    if (file.kind === "zip") {
      patchState({ state: "extracting", message: `Đang giải nén ${file.label}...` });
      const targetDir = safeResolveUnder(modelsRoot, file.targetSubdir || "");
      const stageDir = path8.join(modelsRoot, `_extract_${file.id}_${Date.now()}`);
      try {
        await extractZipArchive(partPath, stageDir);
        copyTreeMerge(stageDir, targetDir);
      } finally {
        fs13.rmSync(stageDir, { recursive: true, force: true });
      }
      if (fs13.existsSync(partPath)) fs13.unlinkSync(partPath);
    } else {
      const targetPath = safeResolveUnder(modelsRoot, file.targetRelPath || file.checkRelPath);
      moveFileReplacing(partPath, targetPath);
    }
  }
  async function startPackDownload(packId = "default_cpu", { manifestOverride = null, modelsRootOverride = "" } = {}) {
    if (activeRunPromise && ["downloading", "verifying", "extracting"].includes(downloadState.state)) {
      return { ok: true, alreadyRunning: true, download: { ...downloadState } };
    }
    const modelsRoot = modelsRootOverride ? path8.resolve(modelsRootOverride) : getSharedModelsRoot();
    fs13.mkdirSync(modelsRoot, { recursive: true });
    const downloadsDir = path8.join(modelsRoot, "_downloads");
    const manifest = await fetchManifest({ manifestOverride });
    const { files } = resolvePackFiles(manifest, packId);
    const pendingFiles = files.filter((f) => !isFileAlreadyInstalled(modelsRoot, f));
    if (pendingFiles.length === 0) {
      bootstrapBinPaths();
      invalidateHardwareCache(ctx.tempDir);
      detectHardwareProfile(ctx.projectRoot, ctx.tempDir, true);
      patchState({
        state: "completed",
        packId,
        fileIndex: files.length,
        totalFiles: files.length,
        percent: 100,
        speedBytesPerSec: 0,
        etaSec: 0,
        error: "",
        message: "Tất cả gói runtime đã sẵn sàng trên máy!"
      });
      return { ok: true, alreadyInstalled: true, download: { ...downloadState } };
    }
    const totalPackBytes = pendingFiles.reduce((acc, f) => acc + (Number(f.sizeBytes) || 0), 0);
    stopIntent = null;
    activeController = new AbortController();
    patchState({
      state: "downloading",
      packId,
      fileIndex: 0,
      totalFiles: pendingFiles.length,
      downloadedBytes: 0,
      totalBytes: totalPackBytes,
      currentFileId: pendingFiles[0].id,
      currentFileLabel: pendingFiles[0].label,
      currentFileDownloaded: 0,
      currentFileTotal: Number(pendingFiles[0].sizeBytes) || 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSec: null,
      error: "",
      message: `Đang chuẩn bị tải ${pendingFiles.length} thành phần...`
    });
    activeRunPromise = (async () => {
      let completedBytes = 0;
      try {
        for (let idx = 0; idx < pendingFiles.length; idx++) {
          const file = pendingFiles[idx];
          patchState({
            state: "downloading",
            fileIndex: idx + 1,
            currentFileId: file.id,
            currentFileLabel: file.label,
            currentFileDownloaded: 0,
            currentFileTotal: Number(file.sizeBytes) || 0,
            message: `Đang tải (${idx + 1}/${pendingFiles.length}): ${file.label}`
          });
          const partPath = await downloadSingleFileResumable({
            file,
            downloadsDir,
            baseDoneBytes: completedBytes,
            totalPackBytes,
            signal: activeController.signal
          });
          await installVerifiedFile(modelsRoot, file, partPath);
          completedBytes += Number(file.sizeBytes) || 0;
        }
        bootstrapBinPaths();
        invalidateHardwareCache(ctx.tempDir);
        detectHardwareProfile(ctx.projectRoot, ctx.tempDir, true);
        patchState({
          state: "completed",
          percent: 100,
          speedBytesPerSec: 0,
          etaSec: 0,
          error: "",
          message: "Cài đặt gói tách nhạc hoàn tất! Karamax đã sẵn sàng sử dụng."
        });
      } catch (err) {
        if (stopIntent === "pause") {
          patchState({
            state: "paused",
            speedBytesPerSec: 0,
            etaSec: null,
            error: "",
            message: "Đã tạm dừng tải. Nhấn Tiếp tục để tải nốt phần còn lại."
          });
          return;
        }
        if (stopIntent === "cancel") {
          try {
            fs13.rmSync(downloadsDir, { recursive: true, force: true });
          } catch {
          }
          patchState({
            state: "cancelled",
            speedBytesPerSec: 0,
            etaSec: null,
            error: "",
            message: "Đã hủy quá trình tải gói runtime."
          });
          return;
        }
        patchState({
          state: "error",
          speedBytesPerSec: 0,
          etaSec: null,
          error: err?.message || String(err),
          message: `Lỗi tải gói runtime: ${err?.message || String(err)}`
        });
      } finally {
        activeController = null;
        activeRunPromise = null;
        stopIntent = null;
      }
    })();
    return { ok: true, started: true, download: { ...downloadState }, promise: activeRunPromise };
  }
  function pauseDownload() {
    if (!activeController) {
      return { ok: false, message: "Không có tác vụ tải nào đang chạy.", download: { ...downloadState } };
    }
    stopIntent = "pause";
    activeController.abort();
    return { ok: true, download: { ...downloadState } };
  }
  function cancelDownload(modelsRootOverride = "") {
    const modelsRoot = modelsRootOverride ? path8.resolve(modelsRootOverride) : getSharedModelsRoot();
    const downloadsDir = path8.join(modelsRoot, "_downloads");
    stopIntent = "cancel";
    if (activeController) {
      activeController.abort();
    } else {
      try {
        fs13.rmSync(downloadsDir, { recursive: true, force: true });
      } catch {
      }
      patchState({
        state: "cancelled",
        speedBytesPerSec: 0,
        etaSec: null,
        error: "",
        message: "Đã hủy và dọn tệp tải dở."
      });
    }
    return { ok: true, download: { ...downloadState } };
  }
  return {
    fetchManifest,
    getStatus: (opts = {}) => probeInstalledRuntime(ctx, opts),
    getDownloadState: () => ({ ...downloadState }),
    startPackDownload,
    pauseDownload,
    cancelDownload,
    waitActive: () => activeRunPromise
  };
}

// server/local/routes/runtimeRoutes.mjs
function createRuntimeRouter(ctx) {
  const router = Router2();
  const manager = ctx.runtimeBootstrap || createRuntimeBootstrapManager(ctx);
  ctx.runtimeBootstrap = manager;
  router.get("/api/runtime/status", async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const status = manager.getStatus({ forceRefresh });
      const manifest = await manager.fetchManifest({ force: forceRefresh });
      const packsSummary = Object.values(manifest.packs || {}).map((p) => ({
        id: p.id,
        title: p.title,
        subtitle: p.subtitle,
        recommendedFor: p.recommendedFor,
        totalSizeMb: p.totalSizeMb,
        requiresNvidia: Boolean(p.requiresNvidia),
        minVramGb: p.minVramGb || 0,
        includesPack: p.includesPack || null,
        fileCount: (p.files || []).length
      }));
      return res.json({
        ok: true,
        status,
        manifestVersion: manifest.manifestVersion,
        manifestSource: manifest.source || "fallback",
        packs: packsSummary,
        download: manager.getDownloadState()
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });
  router.get("/api/runtime/manifest", async (req, res) => {
    try {
      const force = req.query.refresh === "1" || req.query.refresh === "true";
      const manifest = await manager.fetchManifest({ force });
      return res.json({ ok: true, manifest });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });
  router.post("/api/runtime/download", async (req, res) => {
    try {
      const packId = String(req.body?.packId || "default_cpu").trim();
      if (!["default_cpu", "rtx_roformer"].includes(packId)) {
        return res.status(400).json({ ok: false, error: `Gói runtime không hợp lệ: ${packId}` });
      }
      const result = await manager.startPackDownload(packId);
      return res.status(result.started ? 202 : 200).json({
        ok: true,
        started: Boolean(result.started),
        alreadyRunning: Boolean(result.alreadyRunning),
        alreadyInstalled: Boolean(result.alreadyInstalled),
        download: result.download
      });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err?.message || String(err) });
    }
  });
  router.post("/api/runtime/pause", (_req, res) => {
    const result = manager.pauseDownload();
    return res.json(result);
  });
  router.post("/api/runtime/cancel", (_req, res) => {
    const result = manager.cancelDownload();
    return res.json(result);
  });
  router.post("/api/runtime/verify", (_req, res) => {
    try {
      const status = manager.getStatus({ forceRefresh: true });
      return res.json({ ok: true, status, download: manager.getDownloadState() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });
  return router;
}

// server/local/routes/updateRoutes.mjs
import { Router as Router3 } from "express";

// server/local/autoUpdater.mjs
import fs15 from "fs";
import path15 from "path";
import { spawn as spawn5 } from "child_process";

// server/local/updateManifest.mjs
import fs14 from "fs";
import path14 from "path";
var SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
function parseSemver(raw) {
  const m = String(raw || "").trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}
function sanitizeInstallerFileName(raw, fallback = "Karamax_Setup.exe") {
  const base = path14.basename(String(raw || fallback)).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.toLowerCase().endsWith(".exe") ? base : `${base}.exe`;
}
function verifySignedReleaseManifest(signedManifest, publicKeyPem) {
  if (!signedManifest || typeof signedManifest !== "string") {
    return { valid: false, code: "MANIFEST_UNSIGNED", message: "Release manifest thiếu chữ ký Ed25519." };
  }
  if (!publicKeyPem || typeof publicKeyPem !== "string") {
    return { valid: false, code: "NO_PUBLIC_KEY", message: "Chưa có khóa công khai Ed25519 để xác thực bản cập nhật." };
  }
  const verified = verifyEd25519SignedToken(signedManifest, publicKeyPem);
  if (!verified.valid || !verified.payload) {
    return {
      valid: false,
      code: "MANIFEST_SIGNATURE_INVALID",
      message: `Chữ ký Ed25519 của bản cập nhật không hợp lệ (${verified.reason || "INVALID_SIGNATURE"}).`
    };
  }
  const m = verified.payload;
  if (m.typ !== "kmx_release_manifest" || !parseSemver(m.latestVersion)) {
    return {
      valid: false,
      code: "MANIFEST_MALFORMED",
      message: "Cấu trúc release_manifest không hợp lệ."
    };
  }
  return { valid: true, manifest: m };
}
async function downloadResumableToPart({ url, partPath, fallbackSize = 0, userAgent = "KaramaxDesktop/1.4", signal, onProgress }) {
  const existingBytes = fs14.existsSync(partPath) ? fs14.statSync(partPath).size : 0;
  const headers = { "User-Agent": userAgent };
  if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`;
  const res = await fetch(url, { headers, signal, redirect: "follow" });
  if (res.status === 416 && existingBytes > 0) {
    return { bytes: existingBytes };
  }
  if (!res.ok && res.status !== 206) {
    throw new Error(`HTTP ${res.status} khi tải bộ cài đặt.`);
  }
  const isPartial = res.status === 206 && existingBytes > 0;
  const startOffset = isPartial ? existingBytes : 0;
  const contentLen = Number(res.headers.get("content-length") || "0") || 0;
  const cr = String(res.headers.get("content-range") || "").match(/\/(\d+)$/);
  const totalBytes = cr ? Number(cr[1]) : contentLen > 0 ? startOffset + contentLen : Number(fallbackSize) || 0;
  const out = fs14.createWriteStream(partPath, { flags: isPartial ? "a" : "w" });
  const reader = res.body?.getReader?.();
  if (!reader) {
    out.close();
    throw new Error("Download stream unavailable.");
  }
  let written = startOffset;
  let anchorAt = Date.now();
  let anchorBytes = written;
  let smoothSpeed = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      if (!out.write(buf)) {
        await new Promise((r) => out.once("drain", r));
      }
      written += buf.length;
      const now = Date.now();
      const dt = (now - anchorAt) / 1e3;
      if (dt >= 0.2) {
        const instSpd = (written - anchorBytes) / dt;
        smoothSpeed = smoothSpeed > 0 ? smoothSpeed * 0.65 + instSpd * 0.35 : instSpd;
        anchorAt = now;
        anchorBytes = written;
        const rem = Math.max(0, totalBytes - written);
        const pct = totalBytes > 0 ? Math.min(99, Math.round(written / totalBytes * 100)) : 0;
        onProgress?.({
          downloadedBytes: written,
          totalBytes,
          percent: pct,
          speedBytesPerSec: Math.round(smoothSpeed),
          etaSec: smoothSpeed > 1024 ? Math.ceil(rem / smoothSpeed) : null
        });
      }
    }
    await new Promise((resolve, reject) => out.end((e) => e ? reject(e) : resolve()));
  } catch (streamErr) {
    try {
      await reader.cancel();
    } catch {
    }
    await new Promise((resolve) => out.end(() => resolve()));
    throw streamErr;
  }
  return { bytes: written, totalBytes };
}

// server/local/autoUpdater.mjs
function createAutoUpdater(ctx) {
  const defaultUpdatesDir = path15.join(ctx.dataRoot, "updates");
  let activeController = null;
  let activeDownloadPromise = null;
  let stopIntent = null;
  let lastCheck = {
    checkedAt: 0,
    reachable: false,
    signatureVerified: false,
    currentVersion: ctx.appVersion || "1.4.0",
    latestVersion: ctx.appVersion || "1.4.0",
    minClientVersion: "1.0.1",
    updateAvailable: false,
    updateRequired: false,
    releaseNotes: [],
    publishedAt: "",
    installer: null,
    manifest: null,
    code: "IDLE",
    error: ""
  };
  let downloadState = {
    state: "idle",
    // idle | downloading | paused | verifying | ready | error | cancelled
    targetVersion: "",
    fileName: "",
    filePath: "",
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    speedBytesPerSec: 0,
    etaSec: null,
    verifiedSha256: "",
    code: "",
    message: "",
    error: "",
    updatedAt: Date.now()
  };
  function patchDownload(patch) {
    downloadState = { ...downloadState, ...patch, updatedAt: Date.now() };
  }
  async function resolveTrustedPublicKey(baseUrl, overrideKey = "") {
    if (overrideKey) return overrideKey;
    const envKey = String(process.env.KARAMAX_RELEASE_PUBKEY_PEM || "").trim().replace(/\\n/g, "\n");
    if (envKey) return envKey;
    const cached = ctx.accountStore?.getEd25519PublicKeyPem?.() || "";
    if (cached) return cached;
    if (!baseUrl) return "";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/meta`, {
        headers: { Accept: "application/json" },
        signal: ctrl.signal
      });
      if (res.ok) {
        const meta = await res.json();
        if (meta?.ed25519PublicKeyPem) {
          ctx.accountStore?.setEd25519PublicKeyPem?.(meta.ed25519PublicKeyPem);
          return meta.ed25519PublicKeyPem;
        }
      }
    } catch {
    } finally {
      clearTimeout(timer);
    }
    return "";
  }
  async function checkForUpdates(opts = {}) {
    const currentVersion = String(opts.currentVersionOverride || ctx.appVersion || "1.4.0");
    const baseUrl = String(opts.cloudBaseUrlOverride || ctx.accountStore?.getCloudApiUrl?.() || "").replace(/\/+$/, "");
    const manifestUrl = opts.manifestUrlOverride || (baseUrl ? `${baseUrl}/v1/updates/latest` : "");
    if (!manifestUrl) {
      lastCheck = {
        ...lastCheck,
        checkedAt: Date.now(),
        reachable: false,
        currentVersion,
        code: "CLOUD_NOT_CONFIGURED",
        error: "Chưa cấu hình địa chỉ máy chủ cập nhật Karamax."
      };
      return { ok: false, check: { ...lastCheck }, download: { ...downloadState } };
    }
    const trustedPubKey = await resolveTrustedPublicKey(baseUrl, opts.publicKeyOverride || "");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(opts.timeoutMs) || 5e3);
    try {
      const res = await fetch(manifestUrl, {
        headers: { Accept: "application/json", "X-Karamax-Version": currentVersion },
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} từ máy chủ cập nhật.`);
      const body = await res.json();
      const verified = verifySignedReleaseManifest(body?.signedManifest, trustedPubKey);
      if (!verified.valid) {
        lastCheck = {
          ...lastCheck,
          checkedAt: Date.now(),
          reachable: true,
          signatureVerified: false,
          currentVersion,
          updateAvailable: false,
          updateRequired: false,
          manifest: null,
          installer: null,
          code: verified.code,
          error: verified.message
        };
        return { ok: false, code: verified.code, error: verified.message, check: { ...lastCheck }, download: { ...downloadState } };
      }
      const m = verified.manifest;
      const updateAvailable = compareSemver(m.latestVersion, currentVersion) > 0;
      const updateRequired = Boolean(parseSemver(m.minClientVersion)) && compareSemver(currentVersion, m.minClientVersion) < 0;
      lastCheck = {
        checkedAt: Date.now(),
        reachable: true,
        signatureVerified: true,
        currentVersion,
        latestVersion: m.latestVersion,
        minClientVersion: m.minClientVersion || "1.0.1",
        updateAvailable,
        updateRequired,
        releaseNotes: Array.isArray(m.releaseNotes) ? m.releaseNotes : [],
        publishedAt: m.publishedAt || "",
        installer: m.installer || null,
        manifest: m,
        code: updateRequired ? "UPDATE_REQUIRED" : updateAvailable ? "UPDATE_AVAILABLE" : "UP_TO_DATE",
        error: ""
      };
      const updatesDir = opts.updatesDirOverride ? path15.resolve(opts.updatesDirOverride) : defaultUpdatesDir;
      const expectedSha = String(m.installer?.sha256 || "").toLowerCase();
      if (updateAvailable && m.installer?.fileName && SHA256_HEX_RE.test(expectedSha)) {
        const candidate = path15.join(updatesDir, sanitizeInstallerFileName(m.installer.fileName));
        if (fs15.existsSync(candidate)) {
          try {
            const actualSha = (await computeFileSha256(candidate)).toLowerCase();
            if (actualSha === expectedSha) {
              const sz = fs15.statSync(candidate).size;
              patchDownload({
                state: "ready",
                targetVersion: m.latestVersion,
                fileName: path15.basename(candidate),
                filePath: candidate,
                downloadedBytes: sz,
                totalBytes: sz,
                percent: 100,
                verifiedSha256: actualSha,
                code: "READY_TO_INSTALL",
                message: `Bản cài đặt v${m.latestVersion} đã tải sẵn & xác thực SHA-256.`,
                error: ""
              });
            }
          } catch {
          }
        }
      }
      return { ok: true, check: { ...lastCheck }, download: { ...downloadState } };
    } catch (err) {
      lastCheck = {
        ...lastCheck,
        checkedAt: Date.now(),
        reachable: false,
        currentVersion,
        code: "UPDATE_CHECK_FAILED",
        error: err?.message || String(err)
      };
      return { ok: false, code: "UPDATE_CHECK_FAILED", error: lastCheck.error, check: { ...lastCheck }, download: { ...downloadState } };
    } finally {
      clearTimeout(timer);
    }
  }
  async function startDownload(opts = {}) {
    if (activeDownloadPromise && ["downloading", "verifying"].includes(downloadState.state)) {
      return { ok: true, alreadyRunning: true, download: { ...downloadState } };
    }
    if (!lastCheck.signatureVerified || !lastCheck.manifest?.installer) {
      const recheck = await checkForUpdates(opts);
      if (!recheck.ok || !lastCheck.signatureVerified || !lastCheck.manifest?.installer) {
        return {
          ok: false,
          code: recheck.code || "MANIFEST_SIGNATURE_INVALID",
          error: recheck.error || "Chưa xác thực được bản cập nhật đã ký Ed25519.",
          download: { ...downloadState }
        };
      }
    }
    const inst = lastCheck.manifest.installer;
    const expectedSha = String(inst.sha256 || "").trim().toLowerCase();
    if (!SHA256_HEX_RE.test(expectedSha)) {
      const msg = "Bản cập nhật thiếu mã băm SHA-256 hợp lệ trong release_manifest — từ chối tải để bảo vệ máy tính.";
      patchDownload({ state: "error", code: "MISSING_SHA256", error: msg, message: msg });
      return { ok: false, code: "MISSING_SHA256", error: msg, download: { ...downloadState } };
    }
    if (!inst.url || !/^https?:\/\//i.test(inst.url)) {
      const msg = "URL tải bộ cài đặt không hợp lệ.";
      patchDownload({ state: "error", code: "INVALID_DOWNLOAD_URL", error: msg, message: msg });
      return { ok: false, code: "INVALID_DOWNLOAD_URL", error: msg, download: { ...downloadState } };
    }
    const updatesDir = opts.updatesDirOverride ? path15.resolve(opts.updatesDirOverride) : defaultUpdatesDir;
    fs15.mkdirSync(updatesDir, { recursive: true });
    const fileName = sanitizeInstallerFileName(inst.fileName, `Karamax_Setup_${lastCheck.latestVersion}.exe`);
    const finalPath = path15.join(updatesDir, fileName);
    const partPath = `${finalPath}.part`;
    stopIntent = null;
    activeController = new AbortController();
    patchDownload({
      state: "downloading",
      targetVersion: lastCheck.latestVersion,
      fileName,
      filePath: "",
      downloadedBytes: 0,
      totalBytes: Number(inst.sizeBytes) || 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSec: null,
      verifiedSha256: "",
      code: "",
      error: "",
      message: `Đang tải Karamax v${lastCheck.latestVersion}...`
    });
    activeDownloadPromise = (async () => {
      try {
        await downloadResumableToPart({
          url: inst.url,
          partPath,
          fallbackSize: inst.sizeBytes,
          userAgent: `KaramaxDesktop/${ctx.appVersion || "1.4.0"}`,
          signal: activeController.signal,
          onProgress: (p) => patchDownload({ ...p, message: `Đang tải ${fileName}...` })
        });
        patchDownload({
          state: "verifying",
          percent: 99,
          speedBytesPerSec: 0,
          etaSec: 0,
          message: `Đang xác thực mã SHA-256 cho ${fileName}...`
        });
        const actualSha = (await computeFileSha256(partPath)).toLowerCase();
        if (actualSha !== expectedSha) {
          try {
            fs15.unlinkSync(partPath);
          } catch {
          }
          const err = new Error(
            `INSTALLER_SHA256_MISMATCH: tệp tải về không khớp chữ ký SHA-256 (kỳ vọng ${expectedSha.slice(0, 12)}..., nhận được ${actualSha.slice(0, 12)}...). Đã xóa bản lỗi.`
          );
          err.code = "INSTALLER_SHA256_MISMATCH";
          throw err;
        }
        moveFileReplacing(partPath, finalPath);
        const finalSize = fs15.statSync(finalPath).size;
        patchDownload({
          state: "ready",
          filePath: finalPath,
          downloadedBytes: finalSize,
          totalBytes: finalSize,
          percent: 100,
          speedBytesPerSec: 0,
          etaSec: 0,
          verifiedSha256: actualSha,
          code: "READY_TO_INSTALL",
          error: "",
          message: `Đã tải & xác thực toàn vẹn Karamax v${lastCheck.latestVersion} (Ed25519 + SHA-256).`
        });
      } catch (err) {
        if (stopIntent === "pause") {
          patchDownload({
            state: "paused",
            speedBytesPerSec: 0,
            etaSec: null,
            code: "PAUSED",
            error: "",
            message: "Đã tạm dừng tải bản cập nhật. Nhấn Tiếp tục để tải nốt."
          });
          return;
        }
        if (stopIntent === "cancel") {
          try {
            if (fs15.existsSync(partPath)) fs15.unlinkSync(partPath);
          } catch {
          }
          patchDownload({
            state: "cancelled",
            speedBytesPerSec: 0,
            etaSec: null,
            code: "CANCELLED",
            error: "",
            message: "Đã hủy tải bản cập nhật."
          });
          return;
        }
        patchDownload({
          state: "error",
          speedBytesPerSec: 0,
          etaSec: null,
          code: err?.code || "DOWNLOAD_FAILED",
          error: err?.message || String(err),
          message: err?.message || String(err)
        });
      } finally {
        activeController = null;
        activeDownloadPromise = null;
        stopIntent = null;
      }
    })();
    return { ok: true, started: true, download: { ...downloadState }, promise: activeDownloadPromise };
  }
  function pauseDownload() {
    if (!activeController) {
      return { ok: false, message: "Không có bản cập nhật nào đang tải.", download: { ...downloadState } };
    }
    stopIntent = "pause";
    activeController.abort();
    return { ok: true, download: { ...downloadState } };
  }
  function cancelDownload(opts = {}) {
    const updatesDir = opts.updatesDirOverride ? path15.resolve(opts.updatesDirOverride) : defaultUpdatesDir;
    stopIntent = "cancel";
    if (activeController) {
      activeController.abort();
    } else {
      if (downloadState.fileName) {
        const part = path15.join(updatesDir, `${downloadState.fileName}.part`);
        try {
          if (fs15.existsSync(part)) fs15.unlinkSync(part);
        } catch {
        }
      }
      patchDownload({
        state: "cancelled",
        speedBytesPerSec: 0,
        etaSec: null,
        code: "CANCELLED",
        error: "",
        message: "Đã hủy tải bản cập nhật."
      });
    }
    return { ok: true, download: { ...downloadState } };
  }
  async function applyUpdate({ dryRun = false, silent = false } = {}) {
    if (downloadState.state !== "ready" || !downloadState.filePath || !fs15.existsSync(downloadState.filePath)) {
      return { ok: false, code: "NO_VERIFIED_INSTALLER", error: "Chưa có bộ cài đặt hợp lệ sẵn sàng để chạy." };
    }
    const expectedSha = String(lastCheck.manifest?.installer?.sha256 || downloadState.verifiedSha256 || "").toLowerCase();
    if (!SHA256_HEX_RE.test(expectedSha)) {
      return { ok: false, code: "MISSING_SHA256", error: "Thiếu mã băm SHA-256 xác thực." };
    }
    const liveSha = (await computeFileSha256(downloadState.filePath)).toLowerCase();
    if (liveSha !== expectedSha) {
      try {
        fs15.unlinkSync(downloadState.filePath);
      } catch {
      }
      patchDownload({
        state: "error",
        filePath: "",
        code: "INSTALLER_TOCTOU_SHA256_MISMATCH",
        error: "Phát hiện tệp cài đặt bị thay đổi trên đĩa trước khi chạy — đã xóa để bảo vệ máy tính."
      });
      return { ok: false, code: "INSTALLER_TOCTOU_SHA256_MISMATCH", error: downloadState.error };
    }
    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        installerPath: downloadState.filePath,
        targetVersion: downloadState.targetVersion,
        verifiedSha256: liveSha
      };
    }
    const child = spawn5(downloadState.filePath, silent ? ["/S"] : [], {
      detached: true,
      windowsHide: false,
      stdio: "ignore"
    });
    child.unref();
    setTimeout(() => {
      try {
        ctx.terminateAllSubprocesses?.();
      } catch {
      }
      process.exit(0);
    }, 650).unref();
    return {
      ok: true,
      launching: true,
      installerPath: downloadState.filePath,
      targetVersion: downloadState.targetVersion,
      verifiedSha256: liveSha
    };
  }
  return {
    checkForUpdates,
    startDownload,
    pauseDownload,
    cancelDownload,
    applyUpdate,
    getStatusSnapshot: () => ({
      currentVersion: ctx.appVersion || "1.4.0",
      check: { ...lastCheck, manifest: void 0 },
      download: { ...downloadState }
    }),
    waitActive: () => activeDownloadPromise
  };
}

// server/local/routes/updateRoutes.mjs
function createUpdateRouter(ctx) {
  const router = Router3();
  const updater = ctx.autoUpdater || createAutoUpdater(ctx);
  ctx.autoUpdater = updater;
  router.get("/api/updates/status", async (req, res) => {
    try {
      const shouldCheck = req.query.check === "1" || req.query.check === "true";
      if (shouldCheck) {
        await updater.checkForUpdates();
      }
      return res.json({ ok: true, ...updater.getStatusSnapshot() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });
  router.post("/api/updates/check", async (_req, res) => {
    try {
      const out = await updater.checkForUpdates();
      return res.json({
        ok: out.ok,
        code: out.code || out.check?.code || "OK",
        error: out.error || "",
        ...updater.getStatusSnapshot()
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });
  router.post("/api/updates/download", async (_req, res) => {
    try {
      const out = await updater.startDownload();
      if (!out.ok) {
        return res.status(400).json({
          ok: false,
          code: out.code || "DOWNLOAD_FAILED",
          error: out.error || "Không thể tải bản cập nhật.",
          download: out.download
        });
      }
      return res.status(out.started ? 202 : 200).json({
        ok: true,
        started: Boolean(out.started),
        alreadyRunning: Boolean(out.alreadyRunning),
        download: out.download
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });
  router.post("/api/updates/pause", (_req, res) => {
    return res.json(updater.pauseDownload());
  });
  router.post("/api/updates/cancel", (_req, res) => {
    return res.json(updater.cancelDownload());
  });
  router.post("/api/updates/apply", async (req, res) => {
    try {
      const dryRun = Boolean(req.body?.dryRun);
      const silent = Boolean(req.body?.silent);
      const out = await updater.applyUpdate({ dryRun, silent });
      if (!out.ok) {
        return res.status(400).json(out);
      }
      return res.json(out);
    } catch (err) {
      return res.status(500).json({ ok: false, error: err?.message || String(err) });
    }
  });
  return router;
}

// server/local/routes/projects.mjs
import { Router as Router4 } from "express";
import fs16 from "fs";
import path20 from "path";
function createProjectsRouter(ctx) {
  const router = Router4();
  router.get("/api/batch/state", (_req, res) => {
    try {
      const state = ctx.projectStore.loadBatchState();
      res.json({ ok: true, state });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/state", (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") {
        body = JSON.parse(body);
      }
      const saved = ctx.projectStore.saveBatchState(body || {});
      res.json({ ok: true, savedAt: saved.savedAt, count: saved.batchQueue.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/batch/project/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const project = ctx.projectStore.loadBatchProject(projectId);
      if (!project) {
        return res.status(404).json({ ok: false, error: "Không tìm thấy dự án batch." });
      }
      return res.json({ ok: true, project });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/project/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      let body = req.body;
      if (typeof body === "string") {
        body = JSON.parse(body);
      }
      const project = body?.project || body;
      if (!projectId || !project || typeof project !== "object") {
        return res.status(400).json({ ok: false, error: "Thiếu dữ liệu dự án batch." });
      }
      const saved = ctx.projectStore.saveBatchProject(projectId, project);
      return res.json({ ok: true, filePath: saved.filePath, savedAt: saved.savedAt });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/batch/project/:projectId", (req, res) => {
    try {
      const projectId = String(req.params.projectId || "").trim();
      const removed = ctx.projectStore.deleteBatchProject(projectId);
      return res.json({ ok: true, removed });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/cleanup-temp", (req, res) => {
    try {
      const projectIds = Array.isArray(req.body?.projectIds) ? req.body.projectIds : [];
      let removedProjects = 0;
      for (const pid of projectIds) {
        if (ctx.projectStore.deleteBatchProject(String(pid || "").trim())) {
          removedProjects += 1;
        }
      }
      const gcResult = cleanTemp({
        tempDir: ctx.tempDir,
        projectsDir: ctx.projectStore.projectsDir,
        includeRecentOrphans: true,
        activeSessionIds: ctx.collectActiveSessionIds(),
        activeRootFiles: ctx.collectActiveRootFiles()
      });
      return res.json({
        ok: gcResult.ok !== false,
        removedProjects,
        deletedSessions: gcResult.deletedSessions?.length || 0,
        deletedFiles: gcResult.deletedFiles || 0,
        freedBytes: gcResult.freedBytes || 0,
        abortedReason: gcResult.abortedReason || null
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/projects/workspace", (_req, res) => {
    try {
      const workspace = ctx.projectStore.loadWorkspace();
      res.json({ ok: true, workspace });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/workspace", (req, res) => {
    try {
      let body = req.body;
      if (typeof body === "string") {
        body = JSON.parse(body);
      }
      const saved = ctx.projectStore.saveWorkspace(body || {});
      res.json({ ok: true, savedAt: saved.savedAt, count: saved.projects.length });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/save-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const project = req.body?.project;
      if (!filePath || !project) {
        return res.status(400).json({ ok: false, error: "Thiếu đường dẫn hoặc dữ liệu dự án." });
      }
      if (ctx.licenseGuard) {
        const gate = ctx.licenseGuard.evaluateOutputGate({
          action: "save_project",
          project,
          subtitleStyle: project?.subtitleStyle || null
        });
        if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      }
      ctx.projectStore.saveSingleProjectFile(filePath, project);
      return res.json({ ok: true, filePath });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/projects/load-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const project = ctx.projectStore.loadSingleProjectFile(filePath);
      return res.json({ ok: true, project });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  const introPresetsFile = path20.join(ctx.projectStore.projectsDir, "intro_card_presets.json");
  const readIntroPresetsSafe = () => {
    try {
      if (!fs16.existsSync(introPresetsFile)) return [];
      const parsed = JSON.parse(fs16.readFileSync(introPresetsFile, "utf8"));
      return Array.isArray(parsed) ? parsed : Array.isArray(parsed?.presets) ? parsed.presets : [];
    } catch {
      return [];
    }
  };
  const writeIntroPresetsSafe = (list) => {
    fs16.mkdirSync(path20.dirname(introPresetsFile), { recursive: true });
    const tmpFile = `${introPresetsFile}.tmp.${process.pid}.${Date.now()}`;
    fs16.writeFileSync(tmpFile, JSON.stringify({ version: 1, updatedAt: Date.now(), presets: list }, null, 2), "utf8");
    fs16.renameSync(tmpFile, introPresetsFile);
  };
  router.get("/api/intro-presets", (_req, res) => {
    try {
      return res.json({ ok: true, presets: readIntroPresetsSafe() });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/intro-presets", (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      const config = req.body?.config && typeof req.body.config === "object" ? req.body.config : null;
      if (!name || !config) {
        return res.status(400).json({ ok: false, error: "Thiếu tên hoặc cấu hình mẫu tiêu đề." });
      }
      const id = String(req.body?.id || "").trim() || `intro_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const list = readIntroPresetsSafe();
      const entry = { id, name, savedAt: Date.now(), config };
      const idx = list.findIndex((p) => p && p.id === id);
      if (idx >= 0) list[idx] = entry;
      else list.unshift(entry);
      writeIntroPresetsSafe(list);
      return res.json({ ok: true, preset: entry, presets: list });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/intro-presets/:id", (req, res) => {
    try {
      const id = String(req.params.id || "").trim();
      const list = readIntroPresetsSafe().filter((p) => p && p.id !== id);
      writeIntroPresetsSafe(list);
      return res.json({ ok: true, presets: list });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/templates/config", (_req, res) => {
    try {
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, config, templates });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/templates/list", (req, res) => {
    try {
      const dir = typeof req.query.dir === "string" && req.query.dir.trim() ? req.query.dir.trim() : void 0;
      const templatesDir = dir || ctx.templateStore.getTemplatesDir();
      const templates = ctx.templateStore.listTemplates(templatesDir);
      return res.json({ ok: true, templatesDir, templates });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/set-dir", (req, res) => {
    try {
      const dirPath = String(req.body?.dirPath || "").trim();
      const config = ctx.templateStore.setTemplatesDir(dirPath);
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, config, templates });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/save-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const templatePayload = req.body?.template;
      if (!filePath || !templatePayload) {
        return res.status(400).json({ ok: false, error: "Thiếu đường dẫn hoặc dữ liệu mẫu." });
      }
      const saved = ctx.templateStore.saveTemplateFile(filePath, templatePayload);
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, filePath: saved.filePath, template: saved.template, config, templates });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/save-to-library", (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      const templatePayload = req.body?.template;
      const targetDir = typeof req.body?.dirPath === "string" ? req.body.dirPath : void 0;
      if (!name || !templatePayload) {
        return res.status(400).json({ ok: false, error: "Thiếu tên mẫu hoặc dữ liệu cấu hình." });
      }
      const saved = ctx.templateStore.saveTemplateToLibrary(name, templatePayload, targetDir);
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, filePath: saved.filePath, template: saved.template, config, templates });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/load-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      const loaded = ctx.templateStore.loadTemplateFile(filePath);
      const config = ctx.templateStore.getConfig();
      return res.json({ ok: true, filePath: loaded.filePath, template: loaded.template, config });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/delete-file", (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      ctx.templateStore.deleteTemplateFile(filePath);
      const config = ctx.templateStore.getConfig();
      const templates = ctx.templateStore.listTemplates(config.templatesDir);
      return res.json({ ok: true, config, templates });
    } catch (err) {
      const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
      return res.status(status).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/templates/default", (req, res) => {
    try {
      const templatePayload = req.body?.template;
      if (!templatePayload) {
        return res.status(400).json({ ok: false, error: "Thiếu dữ liệu mẫu mặc định." });
      }
      const config = ctx.templateStore.saveDefaultTemplate(templatePayload);
      return res.json({ ok: true, config });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/templates/default", (_req, res) => {
    try {
      const config = ctx.templateStore.resetDefaultTemplate();
      return res.json({ ok: true, config });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.delete("/api/templates/recent", (_req, res) => {
    try {
      const config = ctx.templateStore.clearRecentTemplates();
      return res.json({ ok: true, config });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  return router;
}

// server/local/routes/media.mjs
import { clearPreviewProxyCache, getPreviewProxyStatus, requestPreviewProxy } from "./previewProxy.mjs";
import { spawn as spawn42 } from "child_process";
import { Router as Router32 } from "express";
import fs17 from "fs";
import multer from "multer";
import path18 from "path";
function createMediaRouter(ctx) {
  const router = Router32();
  const upload = multer({ dest: ctx.uploadsDir });
  router.get("/api/media/stream", streamLocalMedia);
  router.get("/api/media/pcm", (req, res) => {
    const filePath = String(req.query.path || "");
    if (!filePath || !fs17.existsSync(filePath)) {
      return res.status(404).json({ error: "Audio/video file not found" });
    }
    const sr = Math.max(4e3, Math.min(48e3, Math.round(Number(req.query.sr) || 16e3)));
    const maxSec = Math.max(5, Math.min(900, Number(req.query.maxSec) || 420));
    const maxMb = Math.max(1, Math.min(96, Number(req.query.maxMb) || 32));
    const maxBytes = Math.floor(maxMb * 1024 * 1024 / 4) * 4;
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      filePath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(sr),
      "-t",
      String(maxSec),
      "-f",
      "f32le",
      "pipe:1"
    ];
    const proc = spawn42("ffmpeg", args, { windowsHide: true });
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    proc.stdout?.on("data", (buf) => {
      if (totalBytes >= maxBytes) return;
      const remain = maxBytes - totalBytes;
      if (buf.length <= remain) {
        chunks.push(buf);
        totalBytes += buf.length;
      } else {
        chunks.push(buf.subarray(0, remain));
        totalBytes += remain;
        try {
          proc.kill("SIGKILL");
        } catch {
        }
      }
    });
    const finish = (ok, errMsg = "") => {
      if (settled) return;
      settled = true;
      if (!ok || totalBytes < 4) {
        if (!res.headersSent) {
          res.status(500).json({ error: errMsg || "Failed to decode PCM stream" });
        }
        return;
      }
      const alignedBytes = Math.floor(totalBytes / 4) * 4;
      const payload = Buffer.concat(chunks, totalBytes).subarray(0, alignedBytes);
      const samplesCount = alignedBytes / 4;
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("X-Sample-Rate", String(sr));
      res.setHeader("X-Channels", "1");
      res.setHeader("X-Samples-Count", String(samplesCount));
      res.setHeader("Content-Length", String(payload.length));
      res.send(payload);
    };
    proc.on("error", (err) => finish(false, err.message));
    proc.on("close", (code) => finish(code === 0 || totalBytes >= 4, `ffmpeg exited ${code}`));
    req.on("close", () => {
      if (!settled) {
        try {
          proc.kill("SIGKILL");
        } catch {
        }
      }
    });
  });
  router.post("/api/media/check-paths", (req, res) => {
    try {
      const rawPaths = Array.isArray(req.body?.paths) ? req.body.paths : [];
      const seen = /* @__PURE__ */ new Set();
      const exists = {};
      for (const item of rawPaths) {
        if (typeof item !== "string") continue;
        const p = item.trim();
        if (!p || seen.has(p)) continue;
        seen.add(p);
        if (seen.size > 250) break;
        let ok = false;
        try {
          ok = fs17.existsSync(p) && fs17.statSync(p).isFile();
        } catch {
          ok = false;
        }
        exists[p] = ok;
      }
      res.json({ ok: true, exists });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err), exists: {} });
    }
  });
  router.post("/api/media/probe", async (req, res) => {
    try {
      const videoPath = String(req.body?.videoPath || "");
      if (!videoPath || !fs17.existsSync(videoPath)) {
        return res.status(400).json({ error: `Video file not found: ${videoPath}` });
      }
      const meta = probeMediaMeta(videoPath);
      const id = `${Date.now()}_${Math.floor(Math.random() * 9e3 + 1e3)}`;
      const wavPath = path18.join(ctx.tempDir, `audio_source_${id}.wav`);
      const thumbPath = path18.join(ctx.tempDir, `thumb_${id}.jpg`);
      const [extractedWav, thumb] = await Promise.all([
        extractAudioWav(videoPath, wavPath).catch(() => null),
        meta.hasVideo ? generateVideoThumb(videoPath, thumbPath) : Promise.resolve(null)
      ]);
      const waveform = extractedWav ? extractWavPeaks(extractedWav, 300) : [];
      const extLow = path18.extname(videoPath).toLowerCase();
      const browserNativeAudio = /* @__PURE__ */ new Set([".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".weba"]);
      const playableMediaPath = !meta.hasVideo && extractedWav && !browserNativeAudio.has(extLow) ? extractedWav : videoPath;
      return res.json({
        success: true,
        ...meta,
        audioSourcePath: extractedWav,
        thumbnailUrl: thumb ? `/temp/${path18.basename(thumb)}` : null,
        videoUrl: `/api/media/stream?path=${encodeURIComponent(playableMediaPath)}`,
        waveform
      });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/media/upload", upload.single("video"), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No video uploaded" });
    const ext = path18.extname(req.file.originalname) || ".mp4";
    const renamed = `${req.file.path}${ext}`;
    fs17.renameSync(req.file.path, renamed);
    const meta = probeMediaMeta(renamed);
    return res.json({
      success: true,
      ...meta,
      fileName: req.file.originalname,
      videoUrl: `/api/media/stream?path=${encodeURIComponent(renamed)}`
    });
  });
  router.get("/api/media/quick-meta", (req, res) => {
    const fp = String(req.query.path || "");
    if (!fp || !fs17.existsSync(fp)) return res.status(404).json({ error: "File not found" });
    return res.json(probeMediaMeta(fp));
  });
  router.post("/api/media/proxy", (req, res) => {
    try {
      ensureFfmpegPath();
      const fp = String(req.body?.filePath || req.body?.videoPath || "").trim();
      if (!fp || !fs17.existsSync(fp)) {
        return res.status(404).json({ ok: false, status: "error", error: "File not found" });
      }
      const result = requestPreviewProxy(fp, { force: Boolean(req.body?.force), quality: req.body?.quality }, ctx);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ ok: false, status: "error", error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/media/proxy/status", (req, res) => {
    const key = String(req.query.key || "").trim();
    return res.json(getPreviewProxyStatus(key));
  });
  router.post("/api/media/proxy/clear", (_req, res) => {
    return res.json(clearPreviewProxyCache(ctx));
  });
  router.get("/api/media/quick-thumb", async (req, res) => {
    const fp = String(req.query.path || "");
    if (!fp || !fs17.existsSync(fp)) return res.status(404).json({ error: "File not found" });
    const out = path18.join(ctx.thumbsCacheDir, `mini_${hashFilePath(fp)}.jpg`);
    const generated = await generateVideoThumb(fp, out);
    if (!generated) return res.status(500).json({ error: "Failed to generate thumbnail" });
    return res.sendFile(generated);
  });
  router.post("/api/media/waveform", (req, res) => {
    const audioPath = String(req.body?.audioPath || "");
    if (!audioPath || !fs17.existsSync(audioPath)) {
      return res.status(400).json({ error: "Audio file not found" });
    }
    const peaks = extractWavPeaks(audioPath, Number(req.body?.numPeaks) || 300, ctx.tempDir);
    return res.json({ success: true, waveform: peaks });
  });
  router.post("/api/batch/scan-folder", (req, res) => {
    const folderPath = String(req.body?.folderPath || "");
    if (!folderPath || !fs17.existsSync(folderPath)) {
      return res.status(400).json({ error: "Folder not found" });
    }
    const includeAudio = req.body?.includeAudio !== false;
    const files = scanVideoFilesRecursive(folderPath, 3, includeAudio);
    return res.json({ success: true, folderPath, files });
  });
  router.post("/api/batch/inspect-files", (req, res) => {
    const filePaths = Array.isArray(req.body?.filePaths) ? req.body.filePaths : [];
    const files = inspectBatchMediaFiles(filePaths);
    return res.json({ ok: true, files });
  });
  return router;
}

// shared/actorTagIcons.mjs
var ACTOR_TAG_CLASSIC_BLUE = "#0E24DF";
var ACTOR_TAG_CLASSIC_RED = "#FF2B1E";
var ACTOR_TAG_PACKS = [
  {
    id: "pack-classic",
    label: "Bộ Ca sĩ Micro",
    subLabel: "Tự đổi Nam / Nữ / Song ca",
    maleIcon: "singer-classic-male",
    femaleIcon: "singer-classic-female",
    duetIcon: "singer-classic-duet"
  },
  {
    id: "pack-portrait",
    label: "Bộ Chân dung MC",
    subLabel: "Tự đổi Nam / Nữ / Song ca",
    maleIcon: "singer-portrait-male",
    femaleIcon: "singer-portrait-female",
    duetIcon: "singer-portrait-duet"
  },
  {
    id: "pack-rapper",
    label: "Bộ Rapper Hip-Hop",
    subLabel: "Tự đổi dáng Nam / Nữ / Song ca",
    maleIcon: "singer-rapper-1",
    femaleIcon: "singer-rapper-3",
    duetIcon: "singer-rapper-2"
  },
  {
    id: "pack-folk",
    label: "Bộ Bolero / Trữ tình",
    subLabel: "Nam cổ điển · Nữ mũ · Song ca",
    maleIcon: "singer-folk-male",
    femaleIcon: "singer-folk-female",
    duetIcon: "singer-classic-duet"
  }
];
var ACTOR_TAG_SINGLE_ICONS = [
  {
    "id": "singer-classic-male",
    "label": "Ca sĩ Nam (Micro)",
    "shortLabel": "Nam Micro",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 32 7 L 40 7 L 41 9 L 41 12 L 43 16 L 45 17 L 46 20 L 50 24 L 49 26 L 50 29 L 53 37 L 50 40 L 45 40 L 45 45 L 50 48 L 56 47 L 61 48 L 69 54 L 74 60 L 77 60 L 78 59 L 75 42 L 71 38 L 64 36 L 61 32 L 58 32 L 56 31 L 56 28 L 59 25 L 64 27 L 67 25 L 75 27 L 77 29 L 84 29 L 86 31 L 86 32 L 81 32 L 80 35 L 82 37 L 82 41 L 84 44 L 87 55 L 88 58 L 90 65 L 90 73 L 87 77 L 76 75 L 69 71 L 68 71 L 67 74 L 62 73 L 61 74 L 60 78 L 61 93 L 8 92 L 7 88 L 9 82 L 9 79 L 6 77 L 7 67 L 12 55 L 14 51 L 20 46 L 20 44 L 25 38 L 20 31 L 19 27 L 19 23 L 20 18 L 24 13 L 30 10 Z M 89 35 L 90 37 L 90 40 L 88 37 Z M 91 40 L 92 43 L 92 46 L 90 43 Z M 93 48 L 94 48 L 93 50 L 92 50 Z",
    "blueAss": "m 32 7 l 40 7 41 9 41 12 43 16 45 17 46 20 50 24 49 26 50 29 53 37 50 40 45 40 45 45 50 48 56 47 61 48 69 54 74 60 77 60 78 59 75 42 71 38 64 36 61 32 58 32 56 31 56 28 59 25 64 27 67 25 75 27 77 29 84 29 86 31 86 32 81 32 80 35 82 37 82 41 84 44 87 55 88 58 90 65 90 73 87 77 76 75 69 71 68 71 67 74 62 73 61 74 60 78 61 93 8 92 7 88 9 82 9 79 6 77 7 67 12 55 14 51 20 46 20 44 25 38 20 31 19 27 19 23 20 18 24 13 30 10 m 89 35 l 90 37 90 40 88 37 m 91 40 l 92 43 92 46 90 43 m 93 48 l 94 48 93 50 92 50"
  },
  {
    "id": "singer-classic-female",
    "label": "Ca sĩ Nữ (Micro)",
    "shortLabel": "Nữ Micro",
    "defaultRole": "Nữ",
    "accentColor": "#FF2B1E",
    "redSvg": "M 21 7 L 37 7 L 39 8 L 40 12 L 44 17 L 46 29 L 43 31 L 40 32 L 38 34 L 36 39 L 39 43 L 48 50 L 51 47 L 53 43 L 57 34 L 56 28 L 52 27 L 51 21 L 52 20 L 58 19 L 64 19 L 65 20 L 68 21 L 69 23 L 75 23 L 80 27 L 82 27 L 89 34 L 89 37 L 91 38 L 91 41 L 93 44 L 93 60 L 89 70 L 82 76 L 76 78 L 69 77 L 63 73 L 62 76 L 58 78 L 56 86 L 57 89 L 56 90 L 55 91 L 55 85 L 56 83 L 56 80 L 49 79 L 43 84 L 43 93 L 10 93 L 15 82 L 11 81 L 9 78 L 7 77 L 8 71 L 6 71 L 6 69 L 9 66 L 10 59 L 7 53 L 7 44 L 8 40 L 11 35 L 14 17 L 16 15 L 16 11 Z M 72 27 L 68 27 L 66 34 L 64 36 L 62 48 L 60 51 L 60 54 L 57 60 L 55 63 L 45 63 L 45 72 L 46 73 L 51 69 L 53 69 L 54 67 L 59 67 L 64 70 L 67 75 L 76 76 L 82 75 L 88 68 L 91 62 L 92 56 L 92 49 L 91 42 L 87 34 L 83 33 L 82 30 L 78 27 Z",
    "redAss": "m 21 7 l 37 7 39 8 40 12 44 17 46 29 43 31 40 32 38 34 36 39 39 43 48 50 51 47 53 43 57 34 56 28 52 27 51 21 52 20 58 19 64 19 65 20 68 21 69 23 75 23 80 27 82 27 89 34 89 37 91 38 91 41 93 44 93 60 89 70 82 76 76 78 69 77 63 73 62 76 58 78 56 86 57 89 56 90 55 91 55 85 56 83 56 80 49 79 43 84 43 93 10 93 15 82 11 81 9 78 7 77 8 71 6 71 6 69 9 66 10 59 7 53 7 44 8 40 11 35 14 17 16 15 16 11 m 72 27 l 68 27 66 34 64 36 62 48 60 51 60 54 57 60 55 63 45 63 45 72 46 73 51 69 53 69 54 67 59 67 64 70 67 75 76 76 82 75 88 68 91 62 92 56 92 49 91 42 87 34 83 33 82 30 78 27"
  },
  {
    "id": "singer-classic-duet",
    "label": "Song ca (Micro 2 màu)",
    "shortLabel": "Song ca",
    "defaultRole": "Song ca",
    "accentColor": "#0E24DF",
    "redSvg": "M 38 13 L 48 13 L 50 14 L 52 16 L 52 18 L 55 21 L 55 26 L 57 30 L 56 32 L 52 34 L 48 33 L 45 35 L 39 29 L 37 25 L 37 22 L 33 18 L 34 16 Z M 67 23 L 73 24 L 75 26 L 80 27 L 84 29 L 89 34 L 93 39 L 94 43 L 94 56 L 93 59 L 88 66 L 81 70 L 76 69 L 85 66 L 89 63 L 92 56 L 92 42 L 88 34 L 81 29 L 74 29 L 73 34 L 71 37 L 65 35 L 65 31 L 62 30 L 60 27 L 62 24 Z M 44 37 L 49 41 L 52 42 L 57 45 L 57 46 L 60 47 L 62 55 L 61 58 L 59 58 L 54 54 L 48 50 L 40 50 L 41 47 L 45 46 L 46 45 L 45 43 Z M 52 75 L 55 75 L 55 83 L 52 81 Z M 64 76 L 65 77 L 64 81 L 63 80 Z",
    "redAss": "m 38 13 l 48 13 50 14 52 16 52 18 55 21 55 26 57 30 56 32 52 34 48 33 45 35 39 29 37 25 37 22 33 18 34 16 m 67 23 l 73 24 75 26 80 27 84 29 89 34 93 39 94 43 94 56 93 59 88 66 81 70 76 69 85 66 89 63 92 56 92 42 88 34 81 29 74 29 73 34 71 37 65 35 65 31 62 30 60 27 62 24 m 44 37 l 49 41 52 42 57 45 57 46 60 47 62 55 61 58 59 58 54 54 48 50 40 50 41 47 45 46 46 45 45 43 m 52 75 l 55 75 55 83 52 81 m 64 76 l 65 77 64 81 63 80",
    "blueSvg": "M 32 19 L 34 20 L 36 26 L 42 32 L 42 37 L 44 42 L 41 45 L 38 46 L 37 48 L 42 51 L 50 52 L 55 55 L 60 61 L 62 61 L 63 61 L 62 49 L 61 46 L 59 44 L 53 41 L 51 39 L 47 39 L 47 35 L 49 33 L 51 35 L 53 35 L 55 34 L 64 37 L 69 37 L 71 39 L 71 40 L 68 39 L 66 40 L 73 64 L 73 73 L 70 75 L 63 73 L 57 70 L 55 72 L 51 72 L 50 87 L 8 87 L 9 77 L 6 74 L 7 68 L 12 55 L 17 51 L 19 47 L 22 44 L 21 42 L 17 36 L 17 28 L 19 25 L 25 22 L 27 19 Z M 73 44 L 74 45 L 76 53 L 75 52 Z",
    "blueAss": "m 32 19 l 34 20 36 26 42 32 42 37 44 42 41 45 38 46 37 48 42 51 50 52 55 55 60 61 62 61 63 61 62 49 61 46 59 44 53 41 51 39 47 39 47 35 49 33 51 35 53 35 55 34 64 37 69 37 71 39 71 40 68 39 66 40 73 64 73 73 70 75 63 73 57 70 55 72 51 72 50 87 8 87 9 77 6 74 7 68 12 55 17 51 19 47 22 44 21 42 17 36 17 28 19 25 25 22 27 19 m 73 44 l 74 45 76 53 75 52"
  },
  {
    "id": "singer-portrait-male",
    "label": "Chân dung Nam (Vest)",
    "shortLabel": "Nam Vest",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 47 11 L 59 12 L 70 19 L 72 24 L 71 26 L 72 28 L 72 35 L 70 37 L 70 40 L 72 46 L 69 50 L 68 51 L 72 52 L 77 54 L 79 57 L 80 62 L 83 62 L 84 65 L 88 66 L 88 69 L 90 70 L 91 75 L 90 77 L 92 79 L 94 83 L 93 87 L 88 85 L 87 82 L 81 88 L 70 87 L 70 84 L 74 80 L 76 76 L 77 70 L 76 68 L 74 65 L 71 65 L 68 61 L 67 58 L 65 56 L 64 57 L 63 61 L 57 61 L 57 62 L 60 68 L 61 70 L 64 78 L 65 79 L 66 87 L 65 89 L 57 89 L 56 83 L 52 74 L 45 63 L 39 57 L 39 55 L 37 54 L 35 51 L 36 45 L 33 31 L 34 23 L 40 16 Z M 47 35 L 45 38 L 46 42 L 48 44 L 50 41 L 49 37 Z M 66 52 L 65 56 L 67 56 L 68 53 Z M 31 54 L 34 56 L 39 67 L 44 68 L 44 71 L 42 73 L 52 86 L 52 89 L 9 89 L 7 88 L 6 81 L 8 77 L 19 65 Z",
    "blueAss": "m 47 11 l 59 12 70 19 72 24 71 26 72 28 72 35 70 37 70 40 72 46 69 50 68 51 72 52 77 54 79 57 80 62 83 62 84 65 88 66 88 69 90 70 91 75 90 77 92 79 94 83 93 87 88 85 87 82 81 88 70 87 70 84 74 80 76 76 77 70 76 68 74 65 71 65 68 61 67 58 65 56 64 57 63 61 57 61 57 62 60 68 61 70 64 78 65 79 66 87 65 89 57 89 56 83 52 74 45 63 39 57 39 55 37 54 35 51 36 45 33 31 34 23 40 16 m 47 35 l 45 38 46 42 48 44 50 41 49 37 m 66 52 l 65 56 67 56 68 53 m 31 54 l 34 56 39 67 44 68 44 71 42 73 52 86 52 89 9 89 7 88 6 81 8 77 19 65"
  },
  {
    "id": "singer-portrait-female",
    "label": "Chân dung Nữ",
    "shortLabel": "Nữ MC",
    "defaultRole": "Nữ",
    "accentColor": "#FF2B1E",
    "redSvg": "M 57 11 L 69 11 L 71 12 L 76 12 L 83 17 L 88 22 L 88 29 L 85 32 L 82 33 L 79 35 L 80 47 L 78 49 L 75 49 L 74 53 L 73 54 L 72 56 L 74 56 L 75 54 L 81 54 L 83 55 L 84 58 L 86 60 L 86 65 L 90 68 L 94 75 L 94 78 L 93 80 L 94 82 L 93 88 L 90 87 L 89 85 L 88 85 L 87 82 L 83 86 L 78 89 L 70 88 L 70 84 L 72 83 L 75 75 L 76 74 L 77 71 L 78 69 L 78 68 L 72 63 L 72 59 L 70 61 L 67 61 L 63 59 L 58 58 L 51 59 L 46 61 L 45 65 L 50 78 L 52 83 L 51 86 L 52 87 L 45 89 L 42 89 L 9 89 L 7 88 L 6 39 L 8 37 L 11 36 L 16 39 L 28 47 L 36 47 L 41 45 L 42 42 L 41 37 L 34 30 L 32 30 L 32 28 L 29 28 L 26 26 L 26 22 L 29 21 L 33 23 L 38 23 L 44 17 L 47 16 L 48 14 Z M 56 35 L 55 40 L 58 44 L 58 39 L 57 36 Z M 56 46 L 53 49 L 55 50 L 57 48 Z",
    "redAss": "m 57 11 l 69 11 71 12 76 12 83 17 88 22 88 29 85 32 82 33 79 35 80 47 78 49 75 49 74 53 73 54 72 56 74 56 75 54 81 54 83 55 84 58 86 60 86 65 90 68 94 75 94 78 93 80 94 82 93 88 90 87 89 85 88 85 87 82 83 86 78 89 70 88 70 84 72 83 75 75 76 74 77 71 78 69 78 68 72 63 72 59 70 61 67 61 63 59 58 58 51 59 46 61 45 65 50 78 52 83 51 86 52 87 45 89 42 89 9 89 7 88 6 39 8 37 11 36 16 39 28 47 36 47 41 45 42 42 41 37 34 30 32 30 32 28 29 28 26 26 26 22 29 21 33 23 38 23 44 17 47 16 48 14 m 56 35 l 55 40 58 44 58 39 57 36 m 56 46 l 53 49 55 50 57 48"
  },
  {
    "id": "singer-portrait-duet",
    "label": "Chân dung Song ca",
    "shortLabel": "Song ca MC",
    "defaultRole": "Song ca",
    "accentColor": "#FF2B1E",
    "redSvg": "M 57 11 L 70 11 L 76 12 L 83 17 L 88 22 L 88 29 L 85 32 L 82 33 L 79 36 L 80 47 L 78 49 L 75 50 L 74 53 L 72 55 L 71 57 L 72 57 L 74 56 L 75 54 L 80 54 L 85 59 L 86 65 L 90 68 L 94 75 L 94 78 L 93 80 L 94 82 L 93 88 L 91 88 L 88 85 L 87 82 L 85 85 L 82 86 L 78 89 L 70 89 L 70 86 L 74 78 L 77 70 L 79 68 L 78 66 L 75 66 L 72 63 L 71 59 L 70 61 L 67 61 L 63 59 L 55 58 L 46 61 L 44 64 L 48 71 L 51 82 L 51 87 L 49 89 L 33 89 L 32 86 L 26 81 L 25 79 L 21 79 L 21 77 L 19 77 L 19 75 L 17 74 L 17 71 L 15 70 L 14 66 L 12 66 L 11 64 L 8 63 L 6 61 L 7 37 L 12 37 L 21 41 L 24 45 L 28 47 L 36 47 L 38 46 L 40 45 L 41 42 L 41 37 L 34 30 L 26 25 L 26 22 L 28 21 L 31 23 L 36 23 L 40 21 L 48 14 Z M 56 35 L 55 40 L 58 44 L 58 39 L 57 35 Z M 57 45 L 55 46 L 53 49 L 56 50 Z",
    "redAss": "m 57 11 l 70 11 76 12 83 17 88 22 88 29 85 32 82 33 79 36 80 47 78 49 75 50 74 53 72 55 71 57 72 57 74 56 75 54 80 54 85 59 86 65 90 68 94 75 94 78 93 80 94 82 93 88 91 88 88 85 87 82 85 85 82 86 78 89 70 89 70 86 74 78 77 70 79 68 78 66 75 66 72 63 71 59 70 61 67 61 63 59 55 58 46 61 44 64 48 71 51 82 51 87 49 89 33 89 32 86 26 81 25 79 21 79 21 77 19 77 19 75 17 74 17 71 15 70 14 66 12 66 11 64 8 63 6 61 7 37 12 37 21 41 24 45 28 47 36 47 38 46 40 45 41 42 41 37 34 30 26 25 26 22 28 21 31 23 36 23 40 21 48 14 m 56 35 l 55 40 58 44 58 39 57 35 m 57 45 l 55 46 53 49 56 50",
    "blueSvg": "M 7 63 L 10 63 L 14 66 L 15 69 L 17 71 L 17 76 L 21 77 L 22 78 L 25 79 L 26 81 L 28 81 L 28 83 L 30 84 L 30 88 L 9 89 L 7 88 Z",
    "blueAss": "m 7 63 l 10 63 14 66 15 69 17 71 17 76 21 77 22 78 25 79 26 81 28 81 28 83 30 84 30 88 9 89 7 88"
  },
  {
    "id": "singer-rapper-1",
    "label": "Rapper 1 (Chỉ tay)",
    "shortLabel": "Rapper 1",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 40 6 L 49 7 L 51 12 L 50 15 L 54 16 L 64 12 L 74 11 L 77 11 L 82 15 L 79 15 L 78 17 L 75 18 L 71 15 L 55 22 L 56 27 L 55 27 L 52 24 L 50 26 L 48 32 L 46 35 L 43 37 L 40 36 L 37 40 L 36 43 L 38 47 L 45 54 L 46 60 L 47 63 L 47 68 L 43 79 L 44 82 L 48 84 L 49 85 L 46 88 L 33 87 L 37 91 L 37 93 L 29 94 L 23 90 L 20 85 L 26 80 L 31 68 L 25 61 L 23 56 L 19 57 L 17 50 L 18 36 L 24 23 L 28 18 L 33 16 L 34 13 L 37 12 L 38 8 Z M 45 21 L 43 26 L 43 28 L 47 23 L 47 21 Z M 32 53 L 37 61 L 37 63 L 38 63 L 38 62 L 39 63 L 40 59 L 39 57 L 36 57 L 38 55 L 36 53 Z M 41 62 L 41 66 L 40 63 L 38 67 L 38 65 L 37 66 L 36 73 L 38 73 L 38 72 L 37 71 L 38 68 L 38 71 L 39 70 L 40 71 L 42 66 Z",
    "blueAss": "m 40 6 l 49 7 51 12 50 15 54 16 64 12 74 11 77 11 82 15 79 15 78 17 75 18 71 15 55 22 56 27 55 27 52 24 50 26 48 32 46 35 43 37 40 36 37 40 36 43 38 47 45 54 46 60 47 63 47 68 43 79 44 82 48 84 49 85 46 88 33 87 37 91 37 93 29 94 23 90 20 85 26 80 31 68 25 61 23 56 19 57 17 50 18 36 24 23 28 18 33 16 34 13 37 12 38 8 m 45 21 l 43 26 43 28 47 23 47 21 m 32 53 l 37 61 37 63 38 63 38 62 39 63 40 59 39 57 36 57 38 55 36 53 m 41 62 l 41 66 40 63 38 67 38 65 37 66 36 73 38 73 38 72 37 71 38 68 38 71 39 70 40 71 42 66"
  },
  {
    "id": "singer-rapper-2",
    "label": "Rapper 2 (Quỳ hát)",
    "shortLabel": "Rapper 2",
    "defaultRole": "Song ca",
    "accentColor": "#0E24DF",
    "blueSvg": "M 7 6 L 10 7 L 15 10 L 17 6 L 18 6 L 19 8 L 19 13 L 23 17 L 25 18 L 35 24 L 41 24 L 43 23 L 54 22 L 55 15 L 52 14 L 51 11 L 54 11 L 57 12 L 61 9 L 68 9 L 70 11 L 72 14 L 72 21 L 74 19 L 78 19 L 85 24 L 86 26 L 82 27 L 89 42 L 89 47 L 87 48 L 83 49 L 72 47 L 71 47 L 70 51 L 73 53 L 83 57 L 86 60 L 90 62 L 93 65 L 93 75 L 87 83 L 92 90 L 92 92 L 91 94 L 85 94 L 82 92 L 81 90 L 77 87 L 75 84 L 77 82 L 77 75 L 65 69 L 60 69 L 60 72 L 63 76 L 63 81 L 59 83 L 58 86 L 53 91 L 48 92 L 45 91 L 42 83 L 41 80 L 41 71 L 43 68 L 43 58 L 44 51 L 42 34 L 29 31 L 25 28 L 21 23 L 20 21 L 11 16 L 7 12 Z M 70 24 L 69 26 L 76 31 L 77 31 L 76 29 L 72 26 Z",
    "blueAss": "m 7 6 l 10 7 15 10 17 6 18 6 19 8 19 13 23 17 25 18 35 24 41 24 43 23 54 22 55 15 52 14 51 11 54 11 57 12 61 9 68 9 70 11 72 14 72 21 74 19 78 19 85 24 86 26 82 27 89 42 89 47 87 48 83 49 72 47 71 47 70 51 73 53 83 57 86 60 90 62 93 65 93 75 87 83 92 90 92 92 91 94 85 94 82 92 81 90 77 87 75 84 77 82 77 75 65 69 60 69 60 72 63 76 63 81 59 83 58 86 53 91 48 92 45 91 42 83 41 80 41 71 43 68 43 58 44 51 42 34 29 31 25 28 21 23 20 21 11 16 7 12 m 70 24 l 69 26 76 31 77 31 76 29 72 26"
  },
  {
    "id": "singer-rapper-3",
    "label": "Rapper 3 (Nhảy mic)",
    "shortLabel": "Rapper 3",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 37 6 L 44 6 L 46 8 L 46 12 L 44 19 L 54 22 L 70 36 L 77 46 L 80 48 L 84 49 L 83 51 L 84 52 L 84 53 L 82 53 L 80 55 L 77 53 L 75 54 L 73 49 L 66 41 L 64 37 L 58 34 L 58 38 L 60 44 L 61 54 L 58 62 L 58 71 L 73 81 L 75 83 L 77 86 L 77 92 L 75 94 L 69 94 L 69 89 L 67 87 L 61 83 L 54 81 L 48 76 L 43 63 L 39 64 L 34 67 L 38 84 L 30 87 L 23 87 L 23 84 L 27 82 L 28 79 L 26 78 L 26 74 L 23 65 L 23 60 L 30 54 L 36 50 L 39 50 L 42 47 L 40 45 L 38 35 L 35 30 L 32 31 L 30 29 L 18 30 L 16 28 L 16 26 L 19 21 L 24 17 L 27 14 L 24 9 L 26 9 L 28 11 L 30 11 L 33 12 L 34 10 Z M 33 18 L 31 19 L 28 19 L 25 22 L 25 24 L 34 22 Z",
    "blueAss": "m 37 6 l 44 6 46 8 46 12 44 19 54 22 70 36 77 46 80 48 84 49 83 51 84 52 84 53 82 53 80 55 77 53 75 54 73 49 66 41 64 37 58 34 58 38 60 44 61 54 58 62 58 71 73 81 75 83 77 86 77 92 75 94 69 94 69 89 67 87 61 83 54 81 48 76 43 63 39 64 34 67 38 84 30 87 23 87 23 84 27 82 28 79 26 78 26 74 23 65 23 60 30 54 36 50 39 50 42 47 40 45 38 35 35 30 32 31 30 29 18 30 16 28 16 26 19 21 24 17 27 14 24 9 26 9 28 11 30 11 33 12 34 10 m 33 18 l 31 19 28 19 25 22 25 24 34 22"
  },
  {
    "id": "singer-folk-male",
    "label": "Ca sĩ Nam (Cổ điển)",
    "shortLabel": "Nam Cổ",
    "defaultRole": "Nam",
    "accentColor": "#0E24DF",
    "blueSvg": "M 40 11 L 45 11 L 50 13 L 55 18 L 57 22 L 56 24 L 57 26 L 60 24 L 62 22 L 66 24 L 69 23 L 69 21 L 71 20 L 72 19 L 75 18 L 76 19 L 76 22 L 70 28 L 74 31 L 74 34 L 86 44 L 91 51 L 93 53 L 94 57 L 90 61 L 85 63 L 73 63 L 66 61 L 63 61 L 59 64 L 55 62 L 53 63 L 47 74 L 42 89 L 7 89 L 6 52 L 13 46 L 17 44 L 33 39 L 34 36 L 29 26 L 32 17 L 35 14 L 36 13 Z M 58 36 L 57 43 L 55 44 L 53 44 L 53 45 L 59 46 L 72 51 L 75 51 L 75 49 L 73 45 L 71 44 L 69 40 L 62 40 L 60 38 L 59 37 Z",
    "blueAss": "m 40 11 l 45 11 50 13 55 18 57 22 56 24 57 26 60 24 62 22 66 24 69 23 69 21 71 20 72 19 75 18 76 19 76 22 70 28 74 31 74 34 86 44 91 51 93 53 94 57 90 61 85 63 73 63 66 61 63 61 59 64 55 62 53 63 47 74 42 89 7 89 6 52 13 46 17 44 33 39 34 36 29 26 32 17 35 14 36 13 m 58 36 l 57 43 55 44 53 44 53 45 59 46 72 51 75 51 75 49 73 45 71 44 69 40 62 40 60 38 59 37"
  },
  {
    "id": "singer-folk-female",
    "label": "Ca sĩ Nữ (Mũ / Trữ tình)",
    "shortLabel": "Nữ Trữ tình",
    "defaultRole": "Nữ",
    "accentColor": "#FF2B1E",
    "whiteSvg": "M 41 17 L 51 17 L 54 19 L 57 31 L 55 41 L 59 46 L 68 52 L 73 60 L 77 63 L 85 73 L 88 74 L 93 83 L 51 83 L 50 79 L 46 73 L 41 81 L 46 83 L 7 83 L 9 80 L 15 74 L 12 69 L 12 59 L 15 48 L 20 37 L 29 25 L 35 19 Z",
    "whiteAss": "m 41 17 l 51 17 54 19 57 31 55 41 59 46 68 52 73 60 77 63 85 73 88 74 93 83 51 83 50 79 46 73 41 81 46 83 7 83 9 80 15 74 12 69 12 59 15 48 20 37 29 25 35 19",
    "redSvg": "M 41 16 L 51 16 L 54 19 L 56 24 L 57 31 L 55 41 L 59 46 L 65 50 L 68 52 L 73 60 L 77 63 L 81 69 L 85 73 L 88 74 L 94 83 L 94 84 L 51 84 L 49 77 L 45 73 L 41 81 L 46 84 L 6 84 L 9 80 L 15 74 L 13 70 L 12 59 L 15 48 L 20 37 L 29 25 L 35 19 Z M 46 30 L 41 36 L 33 41 L 32 47 L 30 46 L 29 44 L 28 44 L 26 45 L 28 49 L 31 50 L 33 54 L 37 57 L 39 57 L 41 53 L 42 52 L 43 53 L 45 51 L 46 51 L 48 53 L 48 58 L 50 57 L 52 46 L 50 40 L 49 35 Z M 53 37 L 51 38 L 52 42 L 53 39 Z M 54 43 L 58 48 L 58 49 L 63 52 L 63 54 L 55 49 L 53 46 L 52 47 L 57 53 L 56 53 L 52 49 L 52 50 L 54 52 L 53 52 L 52 51 L 52 53 L 57 57 L 61 58 L 68 64 L 73 62 L 73 61 L 70 58 L 67 53 L 63 49 L 58 47 Z M 17 52 L 15 60 L 16 62 L 17 60 L 17 54 Z M 45 52 L 43 55 L 38 65 L 38 64 L 43 55 L 42 54 L 41 54 L 41 56 L 38 59 L 35 67 L 33 67 L 31 63 L 30 63 L 33 73 L 34 73 L 34 77 L 34 79 L 38 82 L 39 82 L 42 78 L 44 72 L 46 61 L 44 65 L 44 63 L 47 54 L 41 65 L 41 64 L 45 54 Z M 31 53 L 29 60 L 34 65 L 38 58 L 33 56 Z M 52 54 L 50 59 L 48 60 L 46 68 L 46 72 L 47 73 L 54 73 L 59 76 L 62 76 L 64 77 L 70 79 L 73 81 L 79 82 L 77 81 L 77 80 L 76 78 L 74 76 L 74 74 L 68 74 L 66 72 L 65 69 L 67 65 L 63 61 L 61 59 L 55 57 Z M 29 64 L 28 67 L 25 70 L 30 73 L 33 76 L 33 73 L 31 71 Z",
    "redAss": "m 41 16 l 51 16 54 19 56 24 57 31 55 41 59 46 65 50 68 52 73 60 77 63 81 69 85 73 88 74 94 83 94 84 51 84 49 77 45 73 41 81 46 84 6 84 9 80 15 74 13 70 12 59 15 48 20 37 29 25 35 19 m 46 30 l 41 36 33 41 32 47 30 46 29 44 28 44 26 45 28 49 31 50 33 54 37 57 39 57 41 53 42 52 43 53 45 51 46 51 48 53 48 58 50 57 52 46 50 40 49 35 m 53 37 l 51 38 52 42 53 39 m 54 43 l 58 48 58 49 63 52 63 54 55 49 53 46 52 47 57 53 56 53 52 49 52 50 54 52 53 52 52 51 52 53 57 57 61 58 68 64 73 62 73 61 70 58 67 53 63 49 58 47 m 17 52 l 15 60 16 62 17 60 17 54 m 45 52 l 43 55 38 65 38 64 43 55 42 54 41 54 41 56 38 59 35 67 33 67 31 63 30 63 33 73 34 73 34 77 34 79 38 82 39 82 42 78 44 72 46 61 44 65 44 63 47 54 41 65 41 64 45 54 m 31 53 l 29 60 34 65 38 58 33 56 m 52 54 l 50 59 48 60 46 68 46 72 47 73 54 73 59 76 62 76 64 77 70 79 73 81 79 82 77 81 77 80 76 78 74 76 74 74 68 74 66 72 65 69 67 65 63 61 61 59 55 57 m 29 64 l 28 67 25 70 30 73 33 76 33 73 31 71"
  }
];
var ACTOR_TAG_PACK_MAP = Object.fromEntries(
  ACTOR_TAG_PACKS.map((p) => [p.id, p])
);
var ACTOR_TAG_SINGLE_MAP = Object.fromEntries(
  ACTOR_TAG_SINGLE_ICONS.map((ic) => [ic.id, ic])
);
function classifyActorRole(roleOrActor) {
  const norm = (roleOrActor || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").trim();
  if (!norm) return "male";
  if (norm.includes("song") || norm.includes("duet") || norm.includes("chung") || norm.includes("ca hai")) {
    return "duet";
  }
  if (norm.includes("nu") || norm.includes("female") || norm.includes("girl") || norm.includes("chi")) {
    return "female";
  }
  return "male";
}
function resolveActorTagIcon(iconId, roleOrActor) {
  const roleKind = classifyActorRole(roleOrActor);
  const pack = iconId ? ACTOR_TAG_PACK_MAP[iconId] : void 0;
  let singleDef;
  if (pack) {
    const pickedId = roleKind === "female" ? pack.femaleIcon : roleKind === "duet" ? pack.duetIcon : pack.maleIcon;
    singleDef = ACTOR_TAG_SINGLE_MAP[pickedId];
  } else if (iconId && ACTOR_TAG_SINGLE_MAP[iconId]) {
    singleDef = ACTOR_TAG_SINGLE_MAP[iconId];
  }
  if (!singleDef) {
    singleDef = ACTOR_TAG_SINGLE_MAP["singer-classic-male"];
  }
  let blueColor = ACTOR_TAG_CLASSIC_BLUE;
  const redColor = ACTOR_TAG_CLASSIC_RED;
  if (pack?.id === "pack-rapper") {
    if (roleKind === "female") blueColor = ACTOR_TAG_CLASSIC_RED;
    else if (roleKind === "duet") blueColor = "#9333EA";
  }
  return {
    id: singleDef.id,
    label: singleDef.label,
    whiteSvg: singleDef.whiteSvg,
    whiteAss: singleDef.whiteAss,
    redSvg: singleDef.redSvg,
    redAss: singleDef.redAss,
    blueSvg: singleDef.blueSvg,
    blueAss: singleDef.blueAss,
    blueColor,
    redColor
  };
}
function normalizeActorTagKey(line) {
  return String(line?.actorName || line?.role || "Nam").trim().toLowerCase();
}
function shouldShowActorTagAtIndex(lines, index, rule = "on-change", effectiveSignals) {
  if (index < 0 || index >= lines.length) return false;
  if (rule === "every-line") return true;
  if (index === 0) return true;
  const curKey = normalizeActorTagKey(lines[index]);
  const prevKey = normalizeActorTagKey(lines[index - 1]);
  if (curKey !== prevKey) return true;
  if (rule !== "on-change-only") {
    if (effectiveSignals && Boolean(effectiveSignals[index])) return true;
    if (lines[index]?.forceSignal === true) return true;
  }
  return false;
}

// shared/beatSignalRules.mjs
function isBeatLineTimed(line) {
  if (!line) return false;
  if (line.hasTiming === false) return false;
  return Number(line.endTime) > Number(line.startTime) || Number(line.startTime) > 0;
}
function countLineWords(line) {
  if (Array.isArray(line.syllables) && line.syllables.length > 0) {
    return line.syllables.length;
  }
  return (line.text || "").trim().split(/\s+/).filter(Boolean).length;
}
function computeEffectiveBeatSignals(lines, options = {}) {
  const leadTime = Math.max(1, Number(options.leadTimeSec) || 3.5);
  const breakThreshold = Math.max(options.minBreakGapSec ?? 5.5, leadTime + 1.5);
  const minIntroSec = options.minIntroSec ?? 3;
  const minAutoCooldown = options.minAutoCooldownSec ?? 10;
  const result = new Array(lines.length).fill(false);
  if (lines.length === 0) return result;
  const timedIndices = [];
  for (let i = 0; i < lines.length; i++) {
    if (isBeatLineTimed(lines[i])) timedIndices.push(i);
  }
  const totalTimed = timedIndices.length;
  const timedPosByIdx = /* @__PURE__ */ new Map();
  timedIndices.forEach((arrIdx, pos) => timedPosByIdx.set(arrIdx, pos));
  const isSubstantialSingingSection = (timedStartPos) => {
    if (totalTimed <= 2) return true;
    let sectionLines = 0;
    let sectionWords = 0;
    const firstLine = lines[timedIndices[timedStartPos]];
    let lastEnd = firstLine.endTime;
    for (let p = timedStartPos; p < totalTimed; p++) {
      const cur = lines[timedIndices[p]];
      if (p > timedStartPos && cur.startTime - lastEnd >= breakThreshold) {
        break;
      }
      sectionLines++;
      sectionWords += countLineWords(cur);
      lastEnd = Math.max(lastEnd, cur.endTime);
      if (sectionLines >= 3) return true;
    }
    const sectionSpan = lastEnd - firstLine.startTime;
    return sectionLines >= 2 && sectionWords >= 12 && sectionSpan >= 5;
  };
  let lastAutoSignalTime = -Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.forceSignal === false) {
      result[i] = false;
      continue;
    }
    if (line.forceSignal === true) {
      result[i] = true;
      continue;
    }
    const tPos = timedPosByIdx.get(i);
    if (tPos === void 0) {
      result[i] = false;
      continue;
    }
    if (tPos === 0) {
      if (line.startTime >= minIntroSec && isSubstantialSingingSection(0)) {
        result[i] = true;
        lastAutoSignalTime = line.startTime;
      }
      continue;
    }
    const prevLine = lines[timedIndices[tPos - 1]];
    const gap = line.startTime - prevLine.endTime;
    if (gap >= breakThreshold && line.startTime - lastAutoSignalTime >= minAutoCooldown && isSubstantialSingingSection(tPos)) {
      result[i] = true;
      lastAutoSignalTime = line.startTime;
    }
  }
  return result;
}

// shared/karamaxSignals.mjs
var KARAMAX_SIGNAL_ICONS = [
  {
    id: "karamax-orb",
    label: "Karamax Bi Tròn 3D",
    subLabel: "4 bi tròn chuẩn Karamax",
    previewBadge: "◉ ◉ ◉ ◉",
    accentColor: "#38BDF8",
    count: 4,
    svgPath: "M 50 8 A 42 42 0 1 0 50 92 A 42 42 0 1 0 50 8 Z",
    svgHighlightPath: "M 36 24 A 14 9 -30 1 0 36 42 A 14 9 -30 1 0 36 24 Z",
    assDrawing: "m 50 8 b 73 8 92 27 92 50 b 92 73 73 92 50 92 b 27 92 8 73 8 50 b 8 27 27 8 50 8"
  },
  {
    id: "karamax-star",
    label: "Karamax Ngôi Sao",
    subLabel: "4 sao 5 cánh cổ điển",
    previewBadge: "★ ★ ★ ★",
    accentColor: "#FBBF24",
    count: 4,
    svgPath: "M 50 6 L 63 35 L 95 38 L 71 59 L 78 91 L 50 74 L 22 91 L 29 59 L 5 38 L 37 35 Z",
    assDrawing: "m 50 6 l 63 35 95 38 71 59 78 91 50 74 22 91 29 59 5 38 37 35"
  },
  {
    id: "karamax-heart",
    label: "Karamax Trái Tim",
    subLabel: "4 trái tim Bolero / Trữ tình",
    previewBadge: "♥ ♥ ♥ ♥",
    accentColor: "#FB7185",
    count: 4,
    svgPath: "M 50 88 C 20 68 6 52 6 33 C 6 17 18 8 31 8 C 40 8 46 13 50 21 C 54 13 60 8 69 8 C 82 8 94 17 94 33 C 94 52 80 68 50 88 Z",
    assDrawing: "m 50 88 b 20 68 6 52 6 33 b 6 17 18 8 31 8 b 40 8 46 13 50 21 b 54 13 60 8 69 8 b 82 8 94 17 94 33 b 94 52 80 68 50 88"
  },
  {
    id: "karamax-note",
    label: "Karamax Nốt Nhạc",
    subLabel: "4 nốt nhạc đôi KTV",
    previewBadge: "♫ ♫ ♫ ♫",
    accentColor: "#EC4899",
    count: 4,
    svgPath: "M 36 18 L 86 8 L 86 68 C 86 78 78 86 67 86 C 57 86 50 80 50 72 C 50 64 57 58 67 58 C 71 58 74 59 77 61 L 77 25 L 45 31 L 45 76 C 45 86 37 94 26 94 C 16 94 9 88 9 80 C 9 72 16 66 26 66 C 30 66 33 67 36 69 Z",
    assDrawing: "m 36 18 l 86 8 86 68 b 86 78 78 86 67 86 b 57 86 50 80 50 72 b 50 64 57 58 67 58 b 71 58 74 59 77 61 l 77 25 45 31 45 76 b 45 86 37 94 26 94 b 16 94 9 88 9 80 b 9 72 16 66 26 66 b 30 66 33 67 36 69"
  },
  {
    id: "karamax-diamond",
    label: "Karamax Kim Cương",
    subLabel: "4 viên kim cương sáng",
    previewBadge: "◆ ◆ ◆ ◆",
    accentColor: "#22D3EE",
    count: 4,
    svgPath: "M 25 14 L 75 14 L 94 40 L 50 92 L 6 40 Z",
    svgHighlightPath: "M 32 22 L 68 22 L 50 40 Z",
    assDrawing: "m 25 14 l 75 14 94 40 50 92 6 40"
  },
  {
    id: "karamax-flower",
    label: "Karamax Hoa 5 Cánh",
    subLabel: "4 bông hoa karaoke Việt",
    previewBadge: "✿ ✿ ✿ ✿",
    accentColor: "#F472B6",
    count: 4,
    svgPath: "M 50 32 C 42 10 58 10 50 32 C 70 16 86 30 66 44 C 92 46 86 68 62 60 C 74 84 52 94 50 68 C 48 94 26 84 38 60 C 14 68 8 46 34 44 C 14 30 30 16 50 32 Z",
    assDrawing: "m 50 8 b 62 8 64 26 56 36 b 70 28 88 32 90 44 b 92 56 76 62 64 58 b 76 70 74 88 62 92 b 50 96 46 80 50 68 b 54 80 50 96 38 92 b 26 88 24 70 36 58 b 24 62 8 56 10 44 b 12 32 30 28 44 36 b 36 26 38 8 50 8"
  },
  {
    id: "karamax-mic",
    label: "Karamax Micro Hát",
    subLabel: "4 micro sân khấu",
    previewBadge: "🎤 🎤 🎤 🎤",
    accentColor: "#A855F7",
    count: 4,
    svgPath: "M 36 24 C 36 14 42 8 50 8 C 58 8 64 14 64 24 L 64 46 C 64 56 58 62 50 62 C 42 62 36 56 36 46 Z M 24 44 L 30 44 C 30 57 39 67 50 67 C 61 67 70 57 70 44 L 76 44 C 76 60 66 72 53 74 L 53 86 L 68 86 L 68 92 L 32 92 L 32 86 L 47 86 L 47 74 C 34 72 24 60 24 44 Z",
    assDrawing: "m 36 24 b 36 14 42 8 50 8 b 58 8 64 14 64 24 l 64 46 b 64 56 58 62 50 62 b 42 62 36 56 36 46 m 24 44 l 30 44 b 30 57 39 67 50 67 b 61 67 70 57 70 44 l 76 44 b 76 60 66 72 53 74 l 53 86 68 86 68 92 32 92 32 86 47 86 47 74 b 34 72 24 60 24 44"
  },
  {
    id: "karamax-butterfly",
    label: "Karamax Cánh Bướm",
    subLabel: "4 cánh bướm trữ tình",
    previewBadge: "🦋 🦋 🦋 🦋",
    accentColor: "#C084FC",
    count: 4,
    svgPath: "M 48 44 C 38 14 8 10 8 34 C 8 50 24 56 42 54 C 24 58 14 70 20 82 C 26 92 42 84 48 64 L 52 64 C 58 84 74 92 80 82 C 86 70 76 58 58 54 C 76 56 92 50 92 34 C 92 10 62 14 52 44 Z",
    assDrawing: "m 48 44 b 38 14 8 10 8 34 b 8 50 24 56 42 54 b 24 58 14 70 20 82 b 26 92 42 84 48 64 l 52 64 b 58 84 74 92 80 82 b 86 70 76 58 58 54 b 76 56 92 50 92 34 b 92 10 62 14 52 44"
  },
  {
    id: "karamax-crown",
    label: "Karamax Vương Miện",
    subLabel: "4 vương miện hoàng kim",
    previewBadge: "♛ ♛ ♛ ♛",
    accentColor: "#F59E0B",
    count: 4,
    svgPath: "M 10 78 L 6 26 L 32 48 L 50 16 L 68 48 L 94 26 L 90 78 Z M 12 84 L 88 84 L 88 92 L 12 92 Z",
    assDrawing: "m 10 78 l 6 26 32 48 50 16 68 48 94 26 90 78 m 12 84 l 88 84 88 92 12 92"
  },
  {
    id: "karamax-ring",
    label: "Karamax Vòng Tròn Kép",
    subLabel: "4 vòng tròn chấm tâm",
    previewBadge: "◎ ◎ ◎ ◎",
    accentColor: "#10B981",
    count: 4,
    svgPath: "M 50 8 A 42 42 0 1 0 50 92 A 42 42 0 1 0 50 8 Z M 50 22 A 28 28 0 1 1 50 78 A 28 28 0 1 1 50 22 Z M 50 36 A 14 14 0 1 0 50 64 A 14 14 0 1 0 50 36 Z",
    assDrawing: "m 50 8 b 73 8 92 27 92 50 b 92 73 73 92 50 92 b 27 92 8 73 8 50 b 8 27 27 8 50 8 m 50 22 b 35 22 22 35 22 50 b 22 65 35 78 50 78 b 65 78 78 65 78 50 b 78 35 65 22 50 22 m 50 36 b 58 36 64 42 64 50 b 64 58 58 64 50 64 b 42 64 36 58 36 50 b 36 42 42 36 50 36"
  }
];
var KARAMAX_SIGNAL_MAP = Object.fromEntries(
  KARAMAX_SIGNAL_ICONS.map((item) => [item.id, item])
);
function normalizeKaramaxSignalId(id) {
  return String(id || "").trim().replace(/^sayatoo-/i, "karamax-");
}
function isKaramaxSignalIcon(id) {
  const norm = normalizeKaramaxSignalId(id);
  return Boolean(norm && norm in KARAMAX_SIGNAL_MAP);
}

// shared/karamaxStyleResolver.mjs
var DEFAULT_ACTOR_KEY = "[Default]";
function createDefaultKaramaxBasic(base) {
  const isCenter = base?.layout === "center" || base?.wipeStyle === "center-zoom";
  return {
    screenPreset: "auto",
    pixelAspectRatio: "square",
    screenWidth: 0,
    screenHeight: 0,
    layoutMode: base?.wipeStyle === "center-zoom" ? "one-row" : isCenter ? "center" : "two-rows",
    row1Align: isCenter ? "center" : "left",
    row1OffsetX: 0,
    row1OffsetY: 0,
    row2Align: isCenter ? "center" : "right",
    row2OffsetX: 0,
    row2OffsetY: 0,
    layoutScalePct: 100,
    verticalText: false,
    pathCurvature: 0,
    lineSpacing: 1.4,
    mergedRowsSpacing: 12,
    rightToLeft: false,
    syncEnding: "section-ending",
    viewportAlign: "bottom",
    viewportOffsetX: 0,
    viewportOffsetY: base?.verticalMargin ?? 45,
    viewportScalePct: 100,
    viewportRotationDeg: 0,
    viewportRotation3dX: 0,
    viewportRotation3dY: 0,
    stepInMs: 3600,
    stepOutMs: 1800,
    showActorLabel: false,
    actorTagMode: "text",
    actorTagVisibilityRule: "on-change",
    actorTagIcon: "pack-classic",
    actorTagIconSizePct: 115,
    actorLabelSpacing: 10,
    actorTagOffsetX: 0,
    actorTagOffsetY: 0
  };
}
function createDefaultKaramaxSubtitle(base) {
  const strokeCol = base?.strokeColor || "#000000";
  const strokeW = base?.strokeWidth ?? 3.5;
  const shadowGlow = base?.shadowGlow ?? 55;
  return {
    aspectPct: 100,
    tracking: 0,
    slantDeg: 0,
    rotationDeg: 0,
    specificScriptsEnabled: false,
    specificFontFamily: "Microsoft YaHei UI",
    specificUnicodeLower: "4E00",
    specificUnicodeUpper: "9FFF",
    fill: {
      enabled: true,
      mode: "solid",
      color: base?.normalColor || "#FFFFFF",
      color2: "#CBD5E1",
      color3: "#E2E8F0",
      color4: "#94A3B8",
      angle: 90,
      overall: false
    },
    stroke1: {
      enabled: strokeW > 0,
      width: strokeW,
      mode: "solid",
      color: strokeCol,
      color2: "#1E293B",
      soften: 0
    },
    stroke2: {
      enabled: false,
      width: 2,
      mode: "solid",
      color: "#FFFF00",
      color2: "#F59E0B",
      soften: 0
    },
    stroke3: {
      enabled: false,
      width: 2,
      mode: "solid",
      color: "#00FF66",
      color2: "#06B6D4",
      soften: 0
    },
    shadow: {
      enabled: true,
      color: base?.shadowColor || "#000000",
      distance: 4,
      angle: 45,
      spread: shadowGlow,
      soften: Math.max(0, Math.round(shadowGlow / 12 * 10) / 10)
    },
    blendMode: "normal",
    phonetic: {
      enabled: false,
      offsetX: 0,
      offsetY: 0,
      scalePct: 50,
      rotationDeg: 0,
      minSpacing: 5,
      restrictBoundary: false,
      enableEffects: true
    }
  };
}
function createDefaultKaramaxEffects(base, actorColor) {
  const activeCol = actorColor || base?.activeColor || "#06B6D4";
  const activeStrokeHex = (base?.activeStrokeColor || "").trim();
  const effectiveStrokeCol = activeStrokeHex || base?.strokeColor || "#000000";
  const hasSwappedWhiteStroke = Boolean(
    activeStrokeHex && activeStrokeHex.toLowerCase() !== (base?.strokeColor || "#000000").toLowerCase()
  );
  const strokeW = base?.strokeWidth ?? 4;
  return {
    enabled: true,
    fill: {
      enabled: true,
      mode: "solid",
      color: activeCol,
      color2: "#FFFFFF",
      color3: activeCol,
      color4: "#F59E0B",
      angle: 90,
      overall: false
    },
    stroke1: {
      enabled: strokeW > 0,
      width: strokeW,
      mode: "solid",
      color: effectiveStrokeCol,
      color2: "#FFFFFF",
      soften: 0
    },
    stroke2: {
      enabled: hasSwappedWhiteStroke,
      width: 2.2,
      mode: "solid",
      color: "#000000",
      color2: "#111827",
      soften: 0.6
    },
    stroke3: {
      enabled: false,
      width: 2,
      mode: "solid",
      color: "#00FF66",
      color2: "#06B6D4",
      soften: 1.5
    },
    gradientOverlayEnabled: false,
    gradientOverlayRegion: 16,
    gradientOverlayLightenPct: 0,
    transformEnabled: false,
    transformZoomPct: 120,
    transformRotationDeg: 0,
    transformDelayMs: 500,
    transformCurve: "ease-out",
    overlayScope: "default",
    showingScope: "all-rows",
    runningColor: base?.wipeStyle !== "discrete",
    blendMode: "normal",
    transitionEnabled: true,
    transitionScope: "every-row",
    transitionInType: "crossfade",
    transitionInDurationMs: 220,
    transitionInAmount: 24,
    transitionInCurve: "ease-out",
    transitionOutSameAsIn: true,
    transitionOutType: "crossfade",
    transitionOutDurationMs: 220
  };
}
function createDefaultKaramaxDecoration(base) {
  const activeCol = base?.activeColor || "#06B6D4";
  return {
    signalsEnabled: base?.countdownType !== "none",
    signalMode: base?.countdownType === "equalizer" ? "volume" : "lits",
    signalCount: 4,
    signalSpacing: 10,
    signalOffsetX: 0,
    signalOffsetY: 0,
    signalForceNewSection: true,
    signalUsePerLitColors: false,
    signalLitColors: ["#F43F5E", "#F59E0B", "#10B981", activeCol],
    signalDimColor: "#64748B",
    signalEdgeBrightness: 35,
    signalStrokeWidth: 6.5,
    signalStrokeColor: "#FFFFFF",
    signalCustomImagePath: "",
    signalTransitionMode: "scale",
    watermarkImagePath: "",
    watermarkScalePct: 100,
    timecodeEnabled: false,
    timecodeFormat: "mm:ss",
    timecodePosition: "top-left",
    timecodeFontSize: 22,
    timecodeColor: "#FFFFFF",
    timecodeSeparatorFlash: false,
    colorBarEnabled: false,
    colorBarColor: "#090D16",
    colorBarOpacityPct: 58,
    colorBarHeightPx: 145,
    colorBarRadiusPx: 14,
    colorBarOffsetY: 0,
    colorBarStrokeWidth: 0,
    colorBarStrokeColor: "#38BDF8",
    progressBarEnabled: false,
    progressBarPosition: "bottom",
    progressBarHeightPx: 5,
    progressBarTrackColor: "#1E293B",
    progressBarFillColor: activeCol,
    progressBarOffsetY: 6,
    spectrumEnabled: false,
    spectrumStyle: "bars",
    spectrumBandCount: 28,
    spectrumColor: activeCol,
    spectrumColor2: "#F59E0B",
    spectrumHeightPx: 72,
    spectrumOpacityPct: 75,
    spectrumOffsetY: 8,
    spectrumSyncBpm: false,
    spectrumBpm: 120
  };
}
function mergeDefined(target, patch) {
  if (!patch) return target;
  const result = { ...target };
  for (const key of Object.keys(patch)) {
    const val = patch[key];
    if (val === void 0) continue;
    const prev = result[key];
    if (val !== null && typeof val === "object" && !Array.isArray(val) && prev !== null && typeof prev === "object" && !Array.isArray(prev)) {
      result[key] = mergeDefined(prev, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}
function getRoleDefaultColor(base, actorName) {
  if (actorName === "Nữ") return base.activeColorFemale || base.activeColor || "#EC4899";
  if (actorName === "Song ca") return base.activeColorDuet || base.activeColor || "#F59E0B";
  if (actorName === "Nam") return base.activeColor || "#06B6D4";
  if (base.activeRole === "Nữ") return base.activeColorFemale || base.activeColor || "#EC4899";
  if (base.activeRole === "Song ca") return base.activeColorDuet || base.activeColor || "#F59E0B";
  return base.activeColor || "#06B6D4";
}
function resolveEffectiveKaramaxStyle(base, actorName) {
  const actorKey = actorName && actorName !== DEFAULT_ACTOR_KEY ? actorName : void 0;
  const actorOverride = actorKey ? base.actorStyles?.[actorKey] : void 0;
  const roleColor = actorOverride?.activeColor || getRoleDefaultColor(base, actorKey);
  const mergedBaseForDefaults = {
    ...base,
    ...actorOverride?.normalColor ? { normalColor: actorOverride.normalColor } : {},
    ...actorOverride?.activeColor ? { activeColor: actorOverride.activeColor } : {},
    ...actorOverride?.strokeColor ? { strokeColor: actorOverride.strokeColor } : {},
    ...actorOverride?.activeStrokeColor !== void 0 ? { activeStrokeColor: actorOverride.activeStrokeColor } : {},
    ...actorOverride?.strokeWidth !== void 0 ? { strokeWidth: actorOverride.strokeWidth } : {},
    ...actorOverride?.shadowGlow !== void 0 ? { shadowGlow: actorOverride.shadowGlow } : {},
    ...actorOverride?.shadowColor ? { shadowColor: actorOverride.shadowColor } : {},
    ...actorOverride?.wipeStyle ? { wipeStyle: actorOverride.wipeStyle } : {}
  };
  let basic = createDefaultKaramaxBasic(mergedBaseForDefaults);
  basic = mergeDefined(basic, base.karamax?.basic);
  basic = mergeDefined(basic, actorOverride?.karamax?.basic);
  if (base.karamax?.basic?.viewportOffsetY === void 0 && actorOverride?.karamax?.basic?.viewportOffsetY === void 0 && base.verticalMargin !== void 0) {
    basic.viewportOffsetY = base.verticalMargin;
  }
  let subtitle = createDefaultKaramaxSubtitle(mergedBaseForDefaults);
  subtitle = mergeDefined(subtitle, base.karamax?.subtitle);
  subtitle = mergeDefined(subtitle, actorOverride?.karamax?.subtitle);
  let effects = createDefaultKaramaxEffects(mergedBaseForDefaults, roleColor);
  effects = mergeDefined(effects, base.karamax?.effects);
  if (actorKey && !actorOverride?.karamax?.effects?.fill?.color) {
    effects.fill.color = roleColor;
  }
  effects = mergeDefined(effects, actorOverride?.karamax?.effects);
  let decoration = createDefaultKaramaxDecoration(mergedBaseForDefaults);
  decoration = mergeDefined(decoration, base.karamax?.decoration);
  decoration = mergeDefined(decoration, actorOverride?.karamax?.decoration);
  const font = actorOverride?.font || base.font || "UVN Hong Ha";
  const fontSize = actorOverride?.fontSize ?? base.fontSize ?? 24;
  const isBold = actorOverride?.isBold ?? base.isBold !== false;
  const isItalic = actorOverride?.isItalic ?? Boolean(base.isItalic);
  const wipeStyle = actorOverride?.wipeStyle || base.wipeStyle || "smooth";
  const ph = subtitle.phonetic;
  const phoneticResolved = {
    fontFamily: ph.fontFamily ?? font,
    isBold: ph.isBold ?? isBold,
    isItalic: ph.isItalic ?? isItalic,
    fontSize: ph.fontSize ?? Math.max(10, Math.round(fontSize * (ph.scalePct / 100))),
    aspectPct: ph.aspectPct ?? subtitle.aspectPct,
    tracking: ph.tracking ?? subtitle.tracking,
    slantDeg: ph.slantDeg ?? subtitle.slantDeg,
    fontRotationDeg: ph.fontRotationDeg ?? subtitle.rotationDeg,
    fillEnabled: ph.fillEnabled ?? subtitle.fill.enabled,
    fillMode: ph.fillMode ?? subtitle.fill.mode,
    fillColor: ph.fillColor ?? subtitle.fill.color,
    stroke1: {
      ...subtitle.stroke1,
      enabled: ph.stroke1Enabled ?? subtitle.stroke1.enabled,
      width: ph.stroke1Width ?? Math.max(1, Number((subtitle.stroke1.width * 0.6).toFixed(1))),
      color: ph.stroke1Color ?? subtitle.stroke1.color,
      soften: ph.stroke1Soften ?? subtitle.stroke1.soften
    },
    stroke2: {
      ...subtitle.stroke2,
      enabled: ph.stroke2Enabled ?? subtitle.stroke2.enabled,
      width: ph.stroke2Width ?? subtitle.stroke2.width,
      color: ph.stroke2Color ?? subtitle.stroke2.color,
      soften: ph.stroke2Soften ?? subtitle.stroke2.soften
    },
    stroke3: {
      ...subtitle.stroke3,
      enabled: ph.stroke3Enabled ?? subtitle.stroke3.enabled,
      width: ph.stroke3Width ?? subtitle.stroke3.width,
      color: ph.stroke3Color ?? subtitle.stroke3.color,
      soften: ph.stroke3Soften ?? subtitle.stroke3.soften
    },
    shadow: {
      ...subtitle.shadow,
      enabled: ph.shadowEnabled ?? subtitle.shadow.enabled,
      color: ph.shadowColor ?? subtitle.shadow.color,
      distance: ph.shadowDistance ?? subtitle.shadow.distance,
      angle: ph.shadowAngle ?? subtitle.shadow.angle,
      spread: ph.shadowSpread ?? subtitle.shadow.spread,
      soften: ph.shadowSoften ?? subtitle.shadow.soften
    }
  };
  return {
    font,
    fontSize,
    isBold,
    isItalic,
    wipeStyle,
    basic,
    subtitle,
    effects,
    decoration,
    phoneticResolved
  };
}

// shared/karaokeSlotScheduler.mjs
var SAME_SECTION_MAX_BRIEF_HOLD_SEC = 0.32;
var SAME_SECTION_HANDOFF_GAP_SEC = 0.03;
var CROSS_SECTION_CLEAR_GAP_SEC = 0.15;
function scheduleKaraokeSlots(lines, options) {
  const isOneRow = Boolean(options.isOneRow);
  const preRollSec = Math.max(0.3, options.preRollSec || 3.6);
  const effectivePreRoll = isOneRow ? Math.min(preRollSec, 2.5) : preRollSec;
  const postRollSec = Math.max(0.15, options.postRollSec || 1.8);
  const countdownLeadTimeSec = Math.max(0, options.countdownLeadTimeSec ?? 0);
  const effectiveSignals = options.effectiveSignals;
  const forceNewSectionOnSignal = options.forceNewSectionOnSignal !== false;
  const syncEnding = options.syncEnding ?? "section-ending";
  const trackAssignment = new Array(lines.length).fill(-1);
  const sectionStarts = /* @__PURE__ */ new Set();
  const sectionEnds = /* @__PURE__ */ new Set();
  if (lines.length === 0) {
    return { topItems: [], bottomItems: [], trackAssignment, sectionStarts, sectionEnds };
  }
  const timedEntries = [];
  let sectionId = -1;
  let posInSection = 0;
  let prevSingEnd = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.hasTiming === false) {
      trackAssignment[i] = -1;
      continue;
    }
    const sylls = line.syllables;
    const hasSylls = Array.isArray(sylls) && sylls.length > 0;
    const singStart = Math.max(0, hasSylls ? sylls[0].startTime : line.startTime);
    const rawSingEnd = hasSylls ? sylls[sylls.length - 1].endTime : line.endTime;
    const singEnd = Math.max(singStart + 0.15, rawSingEnd);
    const startsNew = prevSingEnd === null || forceNewSectionOnSignal && Boolean(effectiveSignals?.[i]) || singStart - prevSingEnd >= 4;
    if (startsNew) {
      if (timedEntries.length > 0) {
        const prevEntry = timedEntries[timedEntries.length - 1];
        prevEntry.isSectionEnd = true;
        sectionEnds.add(prevEntry.line.lineIndex);
      }
      sectionId++;
      posInSection = 0;
      sectionStarts.add(line.lineIndex);
    }
    const row = isOneRow ? 0 : posInSection % 2;
    trackAssignment[i] = row;
    timedEntries.push({
      line,
      sourceIndex: i,
      row,
      sectionId,
      posInSection,
      isSectionStart: posInSection === 0,
      isSectionEnd: false,
      singStart,
      singEnd
    });
    prevSingEnd = singEnd;
    posInSection++;
  }
  if (timedEntries.length > 0) {
    const lastEntry = timedEntries[timedEntries.length - 1];
    lastEntry.isSectionEnd = true;
    sectionEnds.add(lastEntry.line.lineIndex);
  }
  const topRaw = timedEntries.filter((e) => e.row === 0);
  const bottomRaw = isOneRow ? [] : timedEntries.filter((e) => e.row === 1);
  const sectionStartDisplayStart = /* @__PURE__ */ new Map();
  const computeIdealStart = (entry) => {
    if (entry.isSectionStart) {
      const lead = effectiveSignals?.[entry.sourceIndex] ? Math.max(effectivePreRoll, countdownLeadTimeSec) : effectivePreRoll;
      return Math.max(0, entry.singStart - lead);
    }
    const base = Math.max(0, entry.singStart - effectivePreRoll);
    if (!isOneRow && entry.posInSection === 1) {
      const partnerTopStart = sectionStartDisplayStart.get(entry.sectionId);
      if (partnerTopStart !== void 0) {
        return Math.min(base, partnerTopStart);
      }
    }
    return base;
  };
  const computeHandoffDisplayEnd = (cur, next) => {
    if (!next) {
      return cur.singEnd + Math.max(1.2, postRollSec);
    }
    const nextIdealStart = computeIdealStart(next);
    if (next.sectionId !== cur.sectionId) {
      const availBeforeNextPreRoll = nextIdealStart - cur.singEnd;
      if (availBeforeNextPreRoll >= 0.35) {
        return Math.min(cur.singEnd + postRollSec, nextIdealStart - CROSS_SECTION_CLEAR_GAP_SEC);
      }
    }
    const gap = next.singStart - cur.singEnd;
    if (gap <= 0.04) {
      return Math.max(cur.singStart + 0.05, Math.min(cur.singEnd, next.singStart - 0.01));
    }
    const handoffGap = Math.min(SAME_SECTION_HANDOFF_GAP_SEC, gap * 0.18);
    const maxHoldBudget = Math.max(0, gap - handoffGap - 0.04);
    const briefHold = Math.min(
      postRollSec,
      SAME_SECTION_MAX_BRIEF_HOLD_SEC,
      Math.max(0.06, gap * 0.24),
      maxHoldBudget
    );
    const desiredEnd = Math.min(
      cur.singEnd + postRollSec,
      Math.max(cur.singEnd + briefHold, nextIdealStart - handoffGap)
    );
    return Math.min(desiredEnd, next.singStart - handoffGap);
  };
  const scheduleRow = (rawList, recordSectionStart) => {
    const scheduled = [];
    for (let k = 0; k < rawList.length; k++) {
      const cur = rawList[k];
      const next = k + 1 < rawList.length ? rawList[k + 1] : null;
      const idealStart = computeIdealStart(cur);
      let displayStart;
      if (k === 0) {
        displayStart = Math.min(cur.singStart, idealStart);
      } else {
        const prevItem = scheduled[k - 1];
        if (prevItem.displayEnd > cur.singStart) {
          prevItem.displayEnd = Math.max(prevItem.displayStart, cur.singStart - 5e-3);
        }
        const prevEnd = prevItem.displayEnd;
        const spaceToSing = cur.singStart - prevEnd;
        if (spaceToSing <= 0) {
          displayStart = Math.max(prevEnd, cur.singStart);
        } else {
          const handoff = Math.min(SAME_SECTION_HANDOFF_GAP_SEC, spaceToSing * 0.25);
          displayStart = Math.min(cur.singStart, Math.max(prevEnd + handoff, idealStart));
        }
      }
      if (recordSectionStart && cur.isSectionStart) {
        sectionStartDisplayStart.set(cur.sectionId, displayStart);
      }
      const displayEnd = Math.max(cur.singStart + 0.05, computeHandoffDisplayEnd(cur, next));
      scheduled.push({
        line: cur.line,
        sourceIndex: cur.sourceIndex,
        row: cur.row,
        sectionId: cur.sectionId,
        posInSection: cur.posInSection,
        isSectionStart: cur.isSectionStart,
        isSectionEnd: cur.isSectionEnd,
        singStart: cur.singStart,
        singEnd: cur.singEnd,
        displayStart,
        displayEnd
      });
    }
    return scheduled;
  };
  const topItems = scheduleRow(topRaw, true);
  const bottomItems = isOneRow ? [] : scheduleRow(bottomRaw, false);
  if (!isOneRow && (syncEnding === "section-ending" || syncEnding === "sync-all")) {
    const topIdxBySectionPos = /* @__PURE__ */ new Map();
    const bottomIdxBySectionPos = /* @__PURE__ */ new Map();
    topItems.forEach((it, idx) => topIdxBySectionPos.set(`${it.sectionId}:${it.posInSection}`, idx));
    bottomItems.forEach((it, idx) => bottomIdxBySectionPos.set(`${it.sectionId}:${it.posInSection}`, idx));
    const allScheduled = [...topItems, ...bottomItems];
    for (const lastItem of allScheduled) {
      if (!lastItem.isSectionEnd || lastItem.posInSection < 1) continue;
      const partnerKey = `${lastItem.sectionId}:${lastItem.posInSection - 1}`;
      const partnerArr = lastItem.row === 0 ? bottomItems : topItems;
      const partnerIdx = (lastItem.row === 0 ? bottomIdxBySectionPos : topIdxBySectionPos).get(partnerKey);
      if (partnerIdx === void 0) continue;
      const penultItem = partnerArr[partnerIdx];
      const nextOnPartnerRow = partnerIdx + 1 < partnerArr.length ? partnerArr[partnerIdx + 1] : null;
      const maxAllowed = nextOnPartnerRow ? nextOnPartnerRow.displayStart - CROSS_SECTION_CLEAR_GAP_SEC : Number.POSITIVE_INFINITY;
      const syncedEnd = Math.min(lastItem.displayEnd, maxAllowed);
      if (syncedEnd > penultItem.displayEnd) {
        penultItem.displayEnd = syncedEnd;
      }
    }
  }
  return { topItems, bottomItems, trackAssignment, sectionStarts, sectionEnds };
}

// server/local/assGenerator.mjs
import fs72 from "fs";
import { createRequire as createRequireAss } from "module";
import path202 from "path";
import { fileURLToPath } from "url";
function hexToAssColor(hex, defaultAss = "&H00FFFFFF") {
  if (!hex || typeof hex !== "string") return defaultAss;
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return defaultAss;
  const r = clean.slice(0, 2).toUpperCase();
  const g = clean.slice(2, 4).toUpperCase();
  const b = clean.slice(4, 6).toUpperCase();
  return `&H00${b}${g}${r}`;
}
function opacityPctToAssAlphaByte(opacityPct) {
  const clamped = Math.max(0, Math.min(100, opacityPct));
  return Math.round((100 - clamped) / 100 * 255).toString(16).padStart(2, "0").toUpperCase();
}
function formatAssTime(sec) {
  const totalCs = Math.round(Math.max(0, sec) * 100);
  const h = Math.floor(totalCs / 36e4);
  const m = Math.floor(totalCs % 36e4 / 6e3);
  const s = Math.floor(totalCs % 6e3 / 100);
  const cs = totalCs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}
var LATIN_ONLY_FONTS = /* @__PURE__ */ new Set([
  "be vietnam pro",
  "montserrat",
  "nunito",
  "lexend",
  "roboto",
  "inter",
  "tahoma",
  "verdana"
]);
var isZhJaChar = (str) => /^[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]+$/.test(str);
function rowAlignToAss(rowAlign, viewportAlign) {
  const isTop = viewportAlign.startsWith("top");
  const isMid = viewportAlign === "left" || viewportAlign === "center" || viewportAlign === "right";
  const base = isTop ? 7 : isMid ? 4 : 1;
  if (rowAlign === "center") return base + 1;
  if (rowAlign === "right") return base + 2;
  return base;
}
function estimateAssRenderedTextWidthPx(rawText, fontSize, isBold, isItalic, strokeWidth, fontName = "") {
  const clean = (rawText || "").trim();
  if (!clean || fontSize <= 0) return 0;
  let units = 0;
  for (const ch of clean) {
    if (ch === " ") {
      units += 0.28;
    } else if (isZhJaChar(ch)) {
      units += 1;
    } else if (/[iljI1.,;:'"!|]/.test(ch)) {
      units += 0.29;
    } else if (/[frt]/.test(ch)) {
      units += 0.36;
    } else if (/[mwMW]/.test(ch)) {
      units += 0.85;
    } else if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) {
      units += 0.69;
    } else {
      units += 0.57;
    }
  }
  const fLow = fontName.toLowerCase();
  const fontMult = /(montserrat|verdana|tahoma|lexend|be vietnam|nunito|vni-meli)/.test(fLow) ? 1.06 : /(times|georgia|cambria|garamond|condensed|narrow|oswald)/.test(fLow) ? 0.94 : 1;
  const emPx = fontSize * 0.87;
  const styleMult = (isBold ? 1.04 : 0.98) * (isItalic ? 1.01 : 1);
  return units * emPx * styleMult * fontMult + strokeWidth * 1.15;
}
function estimateAssLineWidthPx(rawText, fontSize, isBold, isItalic, strokeWidth) {
  const clean = (rawText || "").trim();
  if (!clean || fontSize <= 0) return 0;
  let units = 0;
  for (const ch of clean) {
    if (ch === " ") {
      units += 0.3;
    } else if (isZhJaChar(ch)) {
      units += 1.02;
    } else if (/[iljtfrI1.,;:'"!|]/.test(ch)) {
      units += 0.34;
    } else if (/[mwMWĐÔƠƯÂĂÊ]/.test(ch)) {
      units += 0.78;
    } else if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) {
      units += 0.66;
    } else {
      units += 0.55;
    }
  }
  const styleMult = (isBold ? 1.09 : 1) * (isItalic ? 1.05 : 1);
  return units * fontSize * styleMult + strokeWidth * 2.5 + fontSize * 0.45;
}
function computeAssLineFitScalePct(rawText, fontSize, isBold, isItalic, strokeWidth, maxSafeWidthPx) {
  const clean = (rawText || "").trim();
  if (!clean || fontSize <= 0 || maxSafeWidthPx <= 0) return 100;
  const estWidth = estimateAssLineWidthPx(clean, fontSize, isBold, isItalic, strokeWidth);
  if (estWidth <= maxSafeWidthPx) return 100;
  return Math.max(55, Math.min(99, Math.floor(maxSafeWidthPx / estWidth * 100)));
}
var _assMeasureCtx = null;
var _assMeasureInitTried = false;
function getAssSkiaMeasureCtx() {
  if (_assMeasureInitTried) return _assMeasureCtx;
  _assMeasureInitTried = true;
  try {
    const serverDir = path202.dirname(fileURLToPath(import.meta.url));
    const appRoot = path202.resolve(serverDir, "..", "..");
    const frameServerPkg = path202.join(appRoot, "nle_bridge", "frame_server", "package.json");
    if (!fs72.existsSync(frameServerPkg)) return null;
    const reqCanvas = createRequireAss(frameServerPkg);
    const { createCanvas, GlobalFonts } = reqCanvas("@napi-rs/canvas");
    const fontDirs = [
      path202.join(appRoot, "out", "public", "fonts"),
      path202.join(appRoot, "public", "fonts"),
      path202.join(process.env.APPDATA || "", "KaraStudioAI_Data", "fonts"),
      path202.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts")
    ];
    for (const dir of fontDirs) {
      if (!dir || !fs72.existsSync(dir)) continue;
      try {
        for (const f of fs72.readdirSync(dir)) {
          if (/\.(ttf|otf|ttc)$/i.test(f)) {
            try {
              GlobalFonts.registerFromPath(path202.join(dir, f));
            } catch {
            }
          }
        }
      } catch {
      }
    }
    const c = createCanvas(32, 32);
    _assMeasureCtx = c.getContext("2d");
  } catch {
    _assMeasureCtx = null;
  }
  return _assMeasureCtx;
}
function measureAssClipWordPositions({
  actorPrefix,
  builtSylls,
  fontName,
  assFontSize,
  isBold,
  isItalic,
  fitScaleX,
  trackingPx,
  strokeWidth
}) {
  const sx = Math.max(0.25, (Number(fitScaleX) || 100) / 100);
  const sp = Number(trackingPx) || 0;
  const mctx = getAssSkiaMeasureCtx();
  if (mctx) {
    const probePx = 200;
    const weight = isBold ? "700" : "400";
    const slant = isItalic ? "italic " : "";
    mctx.font = `${slant}${weight} ${probePx}px "${fontName}", "Segoe UI", Arial, sans-serif`;
    mctx.textBaseline = "alphabetic";
    const mH = mctx.measureText("ÁgH");
    const asc = mH.fontBoundingBoxAscent;
    const desc = mH.fontBoundingBoxDescent;
    const emRatio = Number.isFinite(asc) && Number.isFinite(desc) && asc + desc > 0 ? probePx / (asc + desc) * 1.03 : 0.88;
    const emPx = Math.max(10, assFontSize * emRatio);
    mctx.font = `${slant}${weight} ${emPx.toFixed(2)}px "${fontName}", "Segoe UI", Arial, sans-serif`;
    const measureStr = (str) => {
      if (!str) return 0;
      return mctx.measureText(str).width * sx + Math.max(0, str.length - 1) * sp * sx;
    };
    const prefixW2 = measureStr(actorPrefix || "");
    const spaceW2 = measureStr(" ");
    let prefix = actorPrefix || "";
    const segs2 = [];
    for (let i = 0; i < builtSylls.length; i++) {
      const sy = builtSylls[i];
      const beforeWord = prefix + sy.sep;
      const afterWord = beforeWord + sy.encodedTxt;
      const x0 = measureStr(beforeWord);
      const x1 = measureStr(afterWord);
      segs2.push({ x0, x1 });
      prefix = afterWord;
    }
    const totalW = measureStr(prefix);
    return { prefixW: prefixW2, spaceW: spaceW2, totalW, segs: segs2 };
  }
  const estStr = (str) => str ? estimateAssRenderedTextWidthPx(str, assFontSize, Boolean(isBold), Boolean(isItalic), strokeWidth, fontName) * sx + Math.max(0, str.length - 1) * sp * sx : 0;
  const prefixW = estStr(actorPrefix || "");
  const spaceW = estStr(" ");
  let cursor = prefixW;
  const segs = [];
  for (let i = 0; i < builtSylls.length; i++) {
    const sy = builtSylls[i];
    if (sy.sep) cursor += spaceW;
    const ww = estStr(sy.encodedTxt);
    segs.push({ x0: cursor, x1: cursor + ww });
    cursor += ww;
  }
  return { prefixW, spaceW, totalW: cursor, segs };
}
function generateAssContent(lines, styleConfig = {}) {
  const isVertical = Boolean(styleConfig.isVertical);
  const playResX = isVertical ? 1080 : 1920;
  const playResY = isVertical ? 1920 : 1080;
  const baseResolved = resolveEffectiveKaramaxStyle(styleConfig);
  const basic = baseResolved.basic;
  const baseSub = baseResolved.subtitle;
  const baseEff = baseResolved.effects;
  const decor = baseResolved.decoration;
  let font = (styleConfig.font || baseResolved.font || "UVN Hong Ha").trim();
  let forceBold = styleConfig.isBold !== false;
  const corpus = `${styleConfig.songTitle || ""} ${(lines || []).map((l) => l.text || "").join(" ")}`;
  if (hasCjkText(corpus) && (LATIN_ONLY_FONTS.has(font.toLowerCase()) || isVniFont(font))) {
    const hasHangul = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(corpus);
    font = hasHangul ? "Malgun Gothic" : "Microsoft YaHei UI";
    forceBold = true;
  }
  const encodeForFont = (text, targetFont = font) => formatTextForFont(text, targetFont);
  const wipeStyle = styleConfig.wipeStyle || "smooth";
  const isCenterZoom = wipeStyle === "center-zoom" || basic.layoutMode === "one-row";
  const is3DCinema = wipeStyle === "3d-cinema";
  const isKaramaxClassic = wipeStyle === "karamax-classic";
  const baseRelFont = isVertical ? 0.034 : 0.05;
  const userScale = Math.max(0.4, (Number(styleConfig.fontSize) || 24) / 24);
  const vpScale = Math.max(0.4, (basic.viewportScalePct || 100) / 100);
  const cssFontSizePx = playResY * baseRelFont * userScale * vpScale * (isCenterZoom ? 1.15 : 1);
  const fontSize = Math.max(16, Math.round(cssFontSizePx * 1.18));
  const rawStroke = styleConfig.strokeWidth !== void 0 ? Number(styleConfig.strokeWidth) : baseSub.stroke1.width;
  const strokeScale = Math.max(0.2, (Number.isFinite(rawStroke) ? rawStroke : 3.5) / 3.5);
  const assStrokeMult = isKaramaxClassic ? 0.72 : 0.5;
  const strokeUnitAss = cssFontSizePx * 0.045 / 3.5 * assStrokeMult;
  const strokeWidth = baseSub.stroke1.enabled ? Math.max(0.5, Math.round(cssFontSizePx * 0.045 * strokeScale * assStrokeMult * 10) / 10) : 0;
  const shadow = baseSub.shadow.enabled ? is3DCinema ? Math.max(3, Math.round(cssFontSizePx * 0.065)) : isKaramaxClassic ? Math.max(2.5, Math.round(cssFontSizePx * 0.045 * 10) / 10) : Math.max(0, Math.round(baseSub.shadow.distance * 0.55 * 10) / 10) : 0;
  const isBold = forceBold ? -1 : 0;
  const isItalic = styleConfig.isItalic ? -1 : 0;
  const layout = isVertical || isCenterZoom ? "center" : styleConfig.layout || "ktv-alternate";
  const countdownType = decor.signalsEnabled ? normalizeKaramaxSignalId(styleConfig.countdownType || "karamax-orb") : "none";
  const countdownLeadTime = Math.max(1, Number(styleConfig.countdownLeadTime) || 3.5);
  const countdownScale = Math.max(0.45, Math.min(2.6, (Number(styleConfig.countdownSize) || 32) / 32));
  const unsungCol = hexToAssColor(baseSub.fill.color || styleConfig.normalColor, "&H00FFFFFF");
  const sungColMale = hexToAssColor(baseEff.fill.color || styleConfig.activeColor || "#06B6D4", "&H00D4B606");
  const sungColFemale = hexToAssColor(
    styleConfig.activeColorFemale || styleConfig.activeColor || "#EC4899",
    "&H009948EC"
  );
  const sungColDuet = hexToAssColor(
    styleConfig.activeColorDuet || styleConfig.activeColor || "#F59E0B",
    "&H000B9EF5"
  );
  const outlineHex = (baseSub.stroke1.color || styleConfig.strokeColor || "#000000").trim();
  const outlineCol = hexToAssColor(outlineHex, "&H00000000");
  const activeOutlineHex = (styleConfig.activeStrokeColor || baseEff.stroke1.color || "").trim();
  const hasSwappedStroke = Boolean(
    activeOutlineHex && activeOutlineHex.toLowerCase() !== outlineHex.toLowerCase()
  );
  const activeOutlineCol = hasSwappedStroke ? hexToAssColor(activeOutlineHex, "&H00FFFFFF") : outlineCol;
  const glowAssCol = hexToAssColor(
    styleConfig.shadowColor || baseSub.shadow.color || styleConfig.activeColor || "#06B6D4",
    sungColMale
  );
  const backShadowCol = is3DCinema ? "&H10000000" : isKaramaxClassic ? "&H20000000" : "&H50000000";
  const isAlternate = !isVertical && !isCenterZoom && layout === "ktv-alternate" && basic.layoutMode === "two-rows";
  const alignTop = isAlternate ? rowAlignToAss(basic.row1Align || "left", basic.viewportAlign) : rowAlignToAss(basic.layoutMode === "two-rows" ? basic.row1Align : "center", basic.viewportAlign);
  const alignBottom = isAlternate ? rowAlignToAss(basic.row2Align || "right", basic.viewportAlign) : rowAlignToAss(basic.layoutMode === "two-rows" ? basic.row2Align : "center", basic.viewportAlign);
  const marginL = Math.max(20, Math.round(playResX * 0.06 + (basic.viewportOffsetX || 0)));
  const marginR = Math.max(20, Math.round(playResX * 0.06 - (basic.viewportOffsetX || 0)));
  const baseRelVMargin = isVertical ? 0.08 : 0.045;
  const rawVMargin = basic.viewportOffsetY !== void 0 ? Number(basic.viewportOffsetY) : styleConfig.verticalMargin !== void 0 ? Number(styleConfig.verticalMargin) : 45;
  const vMarginScale = Math.max(0.2, (Number.isFinite(rawVMargin) ? rawVMargin : 45) / 45);
  const marginVBottom = Math.max(15, Math.round(playResY * baseRelVMargin * vMarginScale));
  const rowGapFactor = Math.max(0.95, Math.min(2.3, basic.lineSpacing || (isVertical ? 1.45 : 1.4)));
  const marginVTop = isCenterZoom ? marginVBottom : marginVBottom + Math.round(cssFontSizePx * rowGapFactor);
  const marginVCountdown = marginVTop + Math.round(cssFontSizePx * 1.24);
  const countdownFontSize = Math.max(16, Math.round(playResY * (isVertical ? 0.028 : 0.04) * countdownScale));
  const countdownStroke = Math.max(1.2, Math.round(Math.max(2, strokeWidth) * 0.78 * 10) / 10);
  const baseAspectPct = Math.round(baseSub.aspectPct || 100);
  const baseSpacingPx = Number((baseSub.tracking || 0).toFixed(1));
  const baseAngleDeg = Number((-(baseSub.rotationDeg || 0) - (basic.viewportRotationDeg || 0)).toFixed(1));
  const introFontSize = Math.max(24, Math.round(fontSize * 1.12));
  const introSubFontSize = Math.max(16, Math.round(fontSize * 0.62));
  const watermarkFontSize = Math.max(16, Math.round(playResY * (isVertical ? 0.02 : 0.026)));
  const wmPos = styleConfig.watermarkPosition || "top-right";
  const wmAlign = wmPos === "top-left" ? 7 : wmPos === "bottom-right" ? 3 : 9;
  const wmMarginV = Math.round(playResY * 0.038);
  const wmOpacityPct = Math.max(15, Math.min(100, Number(styleConfig.watermarkOpacity ?? 75)));
  const wmAlphaByte = opacityPctToAssAlphaByte(wmOpacityPct);
  const wmPrimaryCol = `&H${wmAlphaByte}FFFFFF`;
  const wmOutlineCol = `&H${wmAlphaByte}000000`;
  const phRes = baseResolved.phoneticResolved;
  const phFontSize = Math.max(12, Math.round(fontSize * ((baseSub.phonetic.scalePct || 50) / 100)));
  const phFillCol = hexToAssColor(phRes.fillColor, unsungCol);
  const phStrokeCol = hexToAssColor(phRes.stroke1.color, outlineCol);
  const phStrokeW = phRes.stroke1.enabled ? Math.max(0.8, Number((phRes.stroke1.width * 0.7).toFixed(1))) : 0;
  let ass = `[Script Info]
Title: KaraStudio AI Karaoke Master
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709
PlayResX: ${playResX}
PlayResY: ${playResY}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KaraokeTop,${font},${fontSize},${sungColMale},${unsungCol},${outlineCol},${backShadowCol},${isBold},${isItalic},0,0,${baseAspectPct},100,${baseSpacingPx},${baseAngleDeg},1,${strokeWidth},${shadow},${alignTop},${marginL},${marginR},${marginVTop},1
Style: KaraokeBottom,${font},${fontSize},${sungColMale},${unsungCol},${outlineCol},${backShadowCol},${isBold},${isItalic},0,0,${baseAspectPct},100,${baseSpacingPx},${baseAngleDeg},1,${strokeWidth},${shadow},${alignBottom},${marginL},${marginR},${marginVBottom},1
Style: KaraokeCountdown,${font},${countdownFontSize},${sungColMale},${unsungCol},${outlineCol},${backShadowCol},-1,0,0,0,100,100,0,0,1,${countdownStroke},2,${alignTop},${marginL},${marginR},${marginVCountdown},1
Style: KaraokeIntroTitle,${font},${introFontSize},${sungColMale},${unsungCol},${outlineCol},&H60000000,-1,0,0,0,100,100,0.5,0,1,${Math.max(2, strokeWidth)},3,5,${marginL},${marginR},${marginVBottom},1
Style: KaraokeWatermark,${font},${watermarkFontSize},${wmPrimaryCol},${wmPrimaryCol},${wmOutlineCol},&H60000000,-1,0,0,0,100,100,0.5,0,1,2.0,1,${wmAlign},${marginL},${marginR},${wmMarginV},1
Style: KaraokePhonetic,${phRes.fontFamily},${phFontSize},${sungColMale},${phFillCol},${phStrokeCol},${backShadowCol},${phRes.isBold ? -1 : 0},${phRes.isItalic ? -1 : 0},0,0,${Math.round(phRes.aspectPct || 100)},100,${phRes.tracking || 0},0,1,${phStrokeW},1,${alignTop},${marginL},${marginR},${marginVTop + Math.round(fontSize * 0.92)},1
Style: KaraokeDecor,${font},${Math.max(16, Math.round(decor.timecodeFontSize * (playResY / 540)))},${hexToAssColor(decor.timecodeColor, "&H00FFFFFF")},&H00FFFFFF,&H00000000,&H60000000,-1,0,0,0,100,100,0,0,1,2,1,7,32,32,28,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const sorted = normalizeLyricsTimestamps(lines || []);
  const totalVideoSec = Math.max(
    styleConfig.totalDurationSec || 0,
    sorted.length > 0 ? sorted[sorted.length - 1].endTime + 3 : 30
  );
  const getLineColor = (line) => {
    const actor = line?.actorName || line?.role;
    const lineRes = resolveEffectiveKaramaxStyle(styleConfig, actor);
    if (lineRes.effects.fill.color) return hexToAssColor(lineRes.effects.fill.color, sungColMale);
    if (line?.role === "Nữ") return sungColFemale;
    if (line?.role === "Song ca") return sungColDuet;
    if (line?.role === "Nam") return sungColMale;
    if (styleConfig.activeRole === "Nữ") return sungColFemale;
    if (styleConfig.activeRole === "Song ca") return sungColDuet;
    return sungColMale;
  };
  const rawGlow = styleConfig.shadowGlow !== void 0 ? Number(styleConfig.shadowGlow) : 55;
  const glowScale = Math.max(0, (Number.isFinite(rawGlow) ? rawGlow : 55) / 55);
  const glowBlur = Math.max(2, Math.round(cssFontSizePx * 0.14 * glowScale * 10) / 10);
  const events = [];
  const rawWatermark = String(styleConfig.watermarkText || "").trim();
  if (rawWatermark && wmPos !== "none") {
    const safeWm = encodeForFont(rawWatermark.replace(/[{}\\]/g, ""));
    events.push({
      layer: 4,
      start: 0,
      end: 35999,
      style: "KaraokeWatermark",
      text: `{\\fnSegoe UI Symbol\\1c${sungColMale}&}✦ {\\fn${font}\\1c&HFFFFFF&\\1a&H${wmAlphaByte}&}${safeWm}`
    });
  }
  if (decor.colorBarEnabled && sorted.length > 0) {
    const barCol = hexToAssColor(decor.colorBarColor, "&H00160D09");
    const barAlpha = opacityPctToAssAlphaByte(decor.colorBarOpacityPct ?? 58);
    const barH = Math.max(50, Math.round((decor.colorBarHeightPx || 145) * (playResY / 540)));
    const barX0 = Math.round(playResX * 0.04);
    const barX1 = Math.round(playResX * 0.96);
    const barY1 = Math.max(barH + 10, playResY - marginVBottom + 18 - Math.round((decor.colorBarOffsetY || 0) * (playResY / 540)));
    const barY0 = Math.max(0, barY1 - barH);
    const barBorder = decor.colorBarStrokeWidth > 0 ? Math.round(decor.colorBarStrokeWidth * 1.5) : 0;
    const barStrokeCol = hexToAssColor(decor.colorBarStrokeColor, "&H00F8BD38");
    const rectDraw = `m ${barX0} ${barY0} l ${barX1} ${barY0} ${barX1} ${barY1} ${barX0} ${barY1}`;
    const barStart = Math.max(0, sorted[0].startTime - Math.max(0.5, (basic.stepInMs || 3600) / 1e3));
    const barEnd = sorted[sorted.length - 1].endTime + 2.5;
    events.push({
      layer: 0,
      start: barStart,
      end: barEnd,
      style: "KaraokeDecor",
      text: `{\\an7\\pos(0,0)\\1c${barCol}&\\1a&H${barAlpha}&\\3c${barStrokeCol}&\\bord${barBorder}\\shad0\\p1}${rectDraw}{\\p0}`
    });
  }
  if (decor.progressBarEnabled && totalVideoSec > 1) {
    const pbH = Math.max(4, Math.round((decor.progressBarHeightPx || 5) * (playResY / 540)));
    const pbX0 = Math.round(playResX * 0.04);
    const pbX1 = Math.round(playResX * 0.96);
    const pbOff = Math.round((decor.progressBarOffsetY || 6) * (playResY / 540));
    const pbY0 = decor.progressBarPosition === "top" ? pbOff : Math.max(0, playResY - pbOff - pbH);
    const pbY1 = pbY0 + pbH;
    const trackCol = hexToAssColor(decor.progressBarTrackColor, "&H003B291E");
    const fillCol = hexToAssColor(decor.progressBarFillColor, sungColMale);
    const trackRect = `m ${pbX0} ${pbY0} l ${pbX1} ${pbY0} ${pbX1} ${pbY1} ${pbX0} ${pbY1}`;
    events.push({
      layer: 4,
      start: 0,
      end: totalVideoSec,
      style: "KaraokeDecor",
      text: `{\\an7\\pos(0,0)\\1c${trackCol}&\\1a&H30&\\bord0\\shad0\\p1}${trackRect}{\\p0}`
    });
    events.push({
      layer: 4,
      start: 0,
      end: totalVideoSec,
      style: "KaraokeDecor",
      text: `{\\an7\\pos(0,0)\\1c${fillCol}&\\1a&H00&\\bord0\\shad0\\clip(${pbX0},${pbY0},${pbX0},${pbY1})\\t(0,${Math.round(totalVideoSec * 1e3)},\\clip(${pbX0},${pbY0},${pbX1},${pbY1}))\\p1}${trackRect}{\\p0}`
    });
  }
  if (decor.timecodeEnabled && totalVideoSec > 0) {
    const tcAlign = decor.timecodePosition === "top-right" ? 9 : decor.timecodePosition === "bottom-left" ? 1 : decor.timecodePosition === "bottom-right" ? 3 : 7;
    const maxSecs = Math.min(7200, Math.ceil(totalVideoSec));
    for (let s = 0; s < maxSecs; s++) {
      const h = Math.floor(s / 3600);
      const m = Math.floor(s % 3600 / 60);
      const sec = s % 60;
      const label = decor.timecodeFormat === "hh:mm:ss" ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${String(h * 60 + m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
      events.push({
        layer: 4,
        start: s,
        end: s + 1,
        style: "KaraokeDecor",
        text: `{\\an${tcAlign}}${label}`
      });
    }
  }
  const introCfg = decor.introCard || {};
  const rawIntroTitle = String(styleConfig.introCardTitle || styleConfig.songTitle || "").trim();
  const rawIntroSub = [String(introCfg.subtitle || "").trim(), String(introCfg.author || "").trim()].filter(Boolean).join(" · ");
  const rawIntroChannel = String(introCfg.channelLine || "").trim();
  const rawIntroCues = Array.isArray(introCfg.cues) ? introCfg.cues : [];
  if (styleConfig.showIntroCard !== false && (rawIntroTitle || rawIntroSub || rawIntroChannel || introCfg.timingMode === "multi" && rawIntroCues.some((c) => c?.title))) {
    const durDefault = Math.max(0.5, Number(introCfg.durationSec) || 6.5);
    const introWins = [];
    const firstLineSt = sorted.length > 0 ? sorted[0].startTime : 8.5;
    const pushAutoIntro = () => {
      if (firstLineSt < 1.8) return;
      const st = Math.min(0.65, Math.max(0.25, firstLineSt * 0.08));
      const maxEnd = Math.max(st + 1.8, firstLineSt - 0.55);
      const et = Math.min(st + Math.max(3.6, durDefault), maxEnd);
      if (et - st >= 1.2) introWins.push({ start: st, end: et, title: rawIntroTitle, sub: rawIntroSub });
    };
    if (introCfg.timingMode === "custom") {
      const st = Number.isFinite(Number(introCfg.startSec)) ? Math.max(0, Number(introCfg.startSec)) : 0.5;
      introWins.push({ start: st, end: st + durDefault, title: rawIntroTitle, sub: rawIntroSub });
    } else if (introCfg.timingMode === "multi") {
      const src = rawIntroCues.length > 0 ? rawIntroCues : [{ startSec: Number(introCfg.startSec) || 0.5, durationSec: durDefault }];
      for (const c of src) {
        if (!c || !Number.isFinite(Number(c.startSec))) continue;
        const st = Math.max(0, Number(c.startSec));
        const d = Math.max(1.2, Number(c.durationSec) || durDefault);
        introWins.push({
          start: st,
          end: st + d,
          title: String(c.title || "").trim() || rawIntroTitle,
          sub: String(c.subtitle || "").trim() || rawIntroSub
        });
      }
    } else {
      pushAutoIntro();
      if (introCfg.timingMode === "intro-and-interlude") {
        let bestGap = null;
        for (let gi = 0; gi < sorted.length - 1; gi++) {
          const g = sorted[gi + 1].startTime - sorted[gi].endTime;
          if (g >= 5.5 && (!bestGap || g > bestGap.g)) bestGap = { prevEnd: sorted[gi].endTime, nextStart: sorted[gi + 1].startTime, g };
        }
        if (bestGap) {
          const st = bestGap.prevEnd + Math.min(2.2, bestGap.g * 0.18);
          const et = Math.min(st + durDefault, bestGap.nextStart - 0.75);
          if (et - st >= 1.5) introWins.push({ start: st, end: et, title: rawIntroTitle, sub: rawIntroSub });
        }
      } else if (introCfg.timingMode === "intro-and-outro" && sorted.length > 0) {
        const lastEnd = Number(sorted[sorted.length - 1].endTime || sorted[sorted.length - 1].startTime || 0);
        if (lastEnd > 5) introWins.push({ start: lastEnd + 1, end: lastEnd + 1 + durDefault, title: rawIntroTitle, sub: rawIntroSub });
      }
    }
    const mainActiveCol = getLineColor(sorted[0] || null);
    const badgeTxt = String(introCfg.badgeTitle || "KARAOKE STUDIO").replace(/[{}\\]/g, "").toUpperCase();
    const introFontName = String(introCfg.fontFamily || "").trim() || font;
    const safeChannel = rawIntroChannel ? rawIntroChannel.replace(/[{}\\]/g, "") : "";
    for (const w of introWins) {
      const safeTitle = encodeForFont(String(w.title || "").replace(/[{}\\]/g, "").toUpperCase());
      const safeSub = w.sub ? String(w.sub).replace(/[{}\\]/g, "") : "";
      const extraLines = [
        safeSub ? `\\N{\\fnSegoe UI\\fs${Math.round(introSubFontSize * 0.92)}\\1c&H00FFFFFF&}${safeSub}` : "",
        safeChannel ? `\\N{\\fnSegoe UI\\fs${Math.round(introSubFontSize * 0.84)}\\1c&H00CCF5FF&}${safeChannel}` : ""
      ].join("");
      events.push({
        layer: 4,
        start: w.start,
        end: w.end,
        style: "KaraokeIntroTitle",
        text: `{\\fad(350,450)\\fs${introSubFontSize}\\1c${unsungCol}&}{\\fnSegoe UI Symbol}✦ {\\fn${introFontName}}${badgeTxt} {\\fnSegoe UI Symbol}✦\\N{\\fn${introFontName}\\fs${introFontSize}\\1c${mainActiveCol}&}${safeTitle}${extraLines}`
      });
    }
  }
  if (sorted.length === 0) {
    for (const ev of events) {
      ass += `Dialogue: ${ev.layer},${formatAssTime(ev.start)},${formatAssTime(ev.end)},${ev.style},,0,0,0,,${ev.text}
`;
    }
    return ass;
  }
  const effectiveSignals = computeEffectiveBeatSignals(sorted, {
    leadTimeSec: countdownLeadTime
  });
  const preRollSec = Math.max(0.3, (basic.stepInMs || 3600) / 1e3);
  const postRollSec = Math.max(0.15, (basic.stepOutMs || 1800) / 1e3);
  const schedule = scheduleKaraokeSlots(sorted, {
    preRollSec,
    postRollSec,
    isOneRow: isCenterZoom,
    countdownLeadTimeSec: countdownType !== "none" ? countdownLeadTime : 0,
    effectiveSignals,
    forceNewSectionOnSignal: decor.signalForceNewSection,
    syncEnding: basic.syncEnding
  });
  const { sectionStarts, sectionEnds } = schedule;
  const slots = isCenterZoom ? [{ name: "KaraokeTop", items: schedule.topItems }] : [
    { name: "KaraokeTop", items: schedule.topItems },
    { name: "KaraokeBottom", items: schedule.bottomItems }
  ];
  for (const slot of slots) {
    slot.items.forEach((schedItem) => {
      const line = schedItem.line;
      const hasSylls = line.syllables.length > 0;
      const st = schedItem.singStart;
      const et = schedItem.singEnd;
      const pSt = schedItem.displayStart;
      const actEt = schedItem.displayEnd;
      const hasPreRoll = st - pSt >= 0.08;
      const lineActor = line.actorName || line.role;
      const lineRes = resolveEffectiveKaramaxStyle(styleConfig, lineActor);
      const lSub = lineRes.subtitle;
      const lEff = lineRes.effects;
      const lBasic = lineRes.basic;
      const lineFont = lineRes.font && lineRes.font !== font ? lineRes.font : font;
      const lineActiveCol = getLineColor(line);
      const lineUnsungCol = hexToAssColor(lSub.fill.color, unsungCol);
      const lineGlowCol = styleConfig.shadowColor ? glowAssCol : lineActiveCol;
      const lStroke1W = lEff.stroke1.enabled ? Math.max(0.5, Math.round(lEff.stroke1.width * strokeUnitAss * 10) / 10) : 0;
      const lStroke1Col = hexToAssColor(lEff.stroke1.color, activeOutlineCol);
      const lStroke1Blur = lEff.stroke1.soften > 0 ? `\\blur${lEff.stroke1.soften.toFixed(1)}` : "";
      const lSubStroke1Col = hexToAssColor(lSub.stroke1.color, outlineCol);
      const lineHasSwappedStroke = hasSwappedStroke || lStroke1Col.toLowerCase() !== lSubStroke1Col.toLowerCase() || lEff.stroke2.enabled || lEff.stroke3.enabled;
      const extraGeoTags = [];
      if (lineFont !== font) extraGeoTags.push(`\\fn${lineFont}`);
      if (lSub.slantDeg && Math.abs(lSub.slantDeg) >= 0.2) {
        const shear = Math.tan(lSub.slantDeg * Math.PI / 180);
        extraGeoTags.push(`\\fax${shear.toFixed(3)}`);
      }
      if (lSub.tracking && lSub.tracking !== baseSub.tracking) {
        extraGeoTags.push(`\\fsp${lSub.tracking.toFixed(1)}`);
      }
      if (lSub.rotationDeg && lSub.rotationDeg !== baseSub.rotationDeg) {
        extraGeoTags.push(`\\frz${(-lSub.rotationDeg).toFixed(1)}`);
      }
      let preRollTransTags = "";
      let activeTransTags = "";
      let activeInMs = 0;
      let activeOutMs = 0;
      let activeTwistTag = "";
      if (lEff.transitionEnabled) {
        const applyIn = lEff.transitionScope === "every-row" || sectionStarts.has(line.lineIndex);
        const applyOut = lEff.transitionScope === "every-row" || sectionEnds.has(line.lineIndex);
        const rawInMs = applyIn && lEff.transitionInType !== "none" ? Math.round(lEff.transitionInDurationMs || 220) : 0;
        const outType = lEff.transitionOutSameAsIn ? lEff.transitionInType : lEff.transitionOutType;
        const rawOutMs = applyOut && outType !== "none" ? Math.round((lEff.transitionOutSameAsIn ? lEff.transitionInDurationMs : lEff.transitionOutDurationMs) || 220) : 0;
        const preRollSpanMs = Math.max(0, Math.round((st - pSt) * 1e3));
        const postRollSpanMs = Math.max(0, Math.round((actEt - et) * 1e3));
        const inMs = hasPreRoll && rawInMs > 0 ? Math.min(rawInMs, Math.max(40, preRollSpanMs)) : rawInMs;
        const outMs = postRollSpanMs >= 40 && rawOutMs > 0 ? Math.min(rawOutMs, postRollSpanMs) : 0;
        activeOutMs = outMs;
        if (hasPreRoll) {
          if (inMs > 0) preRollTransTags += `\\fad(${inMs},0)`;
          if (applyIn && inMs > 0 && lEff.transitionInType === "twist") {
            preRollTransTags += `\\frz12\\t(0,${inMs},\\frz0)`;
          }
          if (outMs > 0) activeTransTags += `\\fad(0,${outMs})`;
        } else {
          activeInMs = inMs;
          if (inMs > 0 || outMs > 0) {
            activeTransTags += `\\fad(${inMs},${outMs})`;
          }
          if (applyIn && inMs > 0 && lEff.transitionInType === "twist") {
            activeTwistTag = `\\frz12\\t(0,${inMs},\\frz0)`;
            activeTransTags += activeTwistTag;
          }
        }
      }
      const builtSylls = [];
      const lineStartCs = Math.floor(st * 100);
      if (hasSylls) {
        let cursorCs = lineStartCs;
        let prevTxt = "";
        const validRawSylls = line.syllables.filter((s) => s && s.text.trim().replace(/[{}\\]/g, ""));
        for (let si = 0; si < validRawSylls.length; si++) {
          const s = validRawSylls[si];
          const txt = s.text.trim().replace(/[{}\\]/g, "");
          if (!txt) continue;
          const targetStartCs = Math.max(cursorCs, Math.round(s.startTime * 100));
          let targetEndCs = Math.max(targetStartCs + 5, Math.round(s.endTime * 100));
          if (si + 1 < validRawSylls.length) {
            const nextStartCs = Math.round(validRawSylls[si + 1].startTime * 100);
            if (nextStartCs > targetEndCs && nextStartCs - targetEndCs <= 45) {
              targetEndCs = nextStartCs;
            }
          }
          const gapCs = Math.max(0, targetStartCs - cursorCs);
          const durCs = Math.max(5, targetEndCs - targetStartCs);
          cursorCs = targetEndCs;
          const sep = builtSylls.length === 0 ? "" : isZhJaChar(prevTxt) && isZhJaChar(txt) ? "" : " ";
          const relStartMs = Math.max(0, (targetStartCs - lineStartCs) * 10);
          const relEndMs = relStartMs + durCs * 10;
          const relBorderStartMs = relStartMs + Math.round(durCs * 4.2);
          const relBorderEndMs = Math.max(
            relBorderStartMs + 45,
            relStartMs + Math.round(durCs * 7.2)
          );
          builtSylls.push({
            rawTxt: txt,
            encodedTxt: encodeForFont(txt, lineFont),
            phoneticTxt: s.phoneticText?.trim(),
            sep,
            gapCs,
            durCs,
            relStartMs,
            relEndMs,
            relBorderStartMs,
            relBorderEndMs
          });
          prevTxt = txt;
        }
      }
      if (builtSylls.length === 0) {
        const words = tokenizeLyricWords(line.text);
        const totalCs = Math.max(20, Math.round((et - st) * 100));
        const perWord = Math.max(15, Math.floor(totalCs / Math.max(1, words.length)));
        let cursorCs = 0;
        words.forEach((w, wIdx) => {
          const safeW = w.replace(/[{}\\]/g, "");
          if (!safeW) return;
          const sep = builtSylls.length === 0 ? "" : isZhJaChar(words[wIdx - 1]) && isZhJaChar(w) ? "" : " ";
          const relStartMs = cursorCs * 10;
          const relEndMs = relStartMs + perWord * 10;
          const relBorderStartMs = relStartMs + Math.round(perWord * 4.2);
          const relBorderEndMs = Math.max(
            relBorderStartMs + 45,
            relStartMs + Math.round(perWord * 7.2)
          );
          builtSylls.push({
            rawTxt: safeW,
            encodedTxt: encodeForFont(safeW, lineFont),
            sep,
            gapCs: 0,
            durCs: perWord,
            relStartMs,
            relEndMs,
            relBorderStartMs,
            relBorderEndMs
          });
          cursorCs += perWord;
        });
      }
      const actorTagMode = lBasic.actorTagMode || "text";
      const actorTagRule = lBasic.actorTagVisibilityRule || "on-change";
      const lineAllowsActorTag = lBasic.showActorLabel && shouldShowActorTagAtIndex(sorted, schedItem.sourceIndex, actorTagRule, effectiveSignals);
      const showActorText = lineAllowsActorTag && (actorTagMode === "text" || actorTagMode === "icon-text");
      const showActorIcon = lineAllowsActorTag && (actorTagMode === "icon" || actorTagMode === "icon-text");
      const actorPrefix = showActorText ? `${encodeForFont(lineActor, lineFont)}: ` : "";
      const rawActorIconPx = showActorIcon ? Math.max(22, Math.round(cssFontSizePx * 1.15 * ((lBasic.actorTagIconSizePct ?? 115) / 100))) : 0;
      const actorIconGapPx = showActorIcon ? Math.round(Math.max(4, (lBasic.actorLabelSpacing ?? 10) * (playResY / 540))) : 0;
      const maxSafeLineWidth = Math.max(
        200,
        playResX - marginL - marginR - 16 - (showActorIcon ? rawActorIconPx + actorIconGapPx : 0)
      );
      const rawLineForFit = `${showActorText ? `${lineActor}: ` : ""}${builtSylls.map((sy) => `${sy.sep}${sy.rawTxt}`).join("")}`;
      const lineFitPct = computeAssLineFitScalePct(
        rawLineForFit,
        fontSize,
        Boolean(forceBold),
        Boolean(styleConfig.isItalic),
        strokeWidth,
        maxSafeLineWidth
      );
      const slotAlign = slot.name === "KaraokeTop" ? alignTop : alignBottom;
      const slotAlignHoriz = (slotAlign - 1) % 3 + 1;
      const fittedActorIconPx = showActorIcon ? Math.max(18, Math.round(rawActorIconPx * lineFitPct / 100)) : 0;
      const lineEventMarginL = showActorIcon && (slotAlignHoriz === 1 || slotAlignHoriz === 2) ? marginL + fittedActorIconPx + actorIconGapPx : 0;
      const fitScaleX = Math.round(lineFitPct * (lSub.aspectPct || 100) / 100);
      const fitScaleTag = lineFitPct < 100 || lSub.aspectPct && lSub.aspectPct !== 100 ? `\\fscx${fitScaleX}\\fscy${lineFitPct}` : "";
      const basePrefixTags = `${fitScaleTag}${extraGeoTags.join("")}`;
      const commonPrefixTags = `${basePrefixTags}${activeTransTags}`;
      const preRollPrefixTags = `${basePrefixTags}${preRollTransTags}`;
      const kCmd = !lEff.runningColor || wipeStyle === "discrete" ? "k" : "kf";
      const buildTransformTags = (sy) => {
        if (!lEff.transformEnabled) {
          if (wipeStyle === "bounce" || wipeStyle === "apple-sing" || wipeStyle === "float-glide") {
            const zPct = wipeStyle === "bounce" ? 107 : wipeStyle === "apple-sing" ? 104 : 103;
            const zX2 = Math.round(fitScaleX * zPct / 100);
            const zY2 = Math.round(lineFitPct * zPct / 100);
            const t02 = sy.relStartMs;
            const spanMs = Math.max(60, sy.relEndMs - sy.relStartMs);
            const tPeak2 = t02 + Math.round(spanMs * 0.45);
            const tEnd2 = sy.relEndMs + 180;
            return `\\t(${t02},${tPeak2},\\fscx${zX2}\\fscy${zY2})\\t(${tPeak2},${tEnd2},\\fscx${fitScaleX}\\fscy${lineFitPct})`;
          }
          return "";
        }
        const z = Math.max(60, Math.min(180, lEff.transformZoomPct || 120));
        const zX = Math.round(fitScaleX * z / 100);
        const zY = Math.round(lineFitPct * z / 100);
        const rot = Number((-(lEff.transformRotationDeg || 0)).toFixed(1));
        const delayMs = Math.max(40, Math.round(lEff.transformDelayMs || 500));
        const t0 = sy.relStartMs;
        const tPeak = sy.relStartMs + Math.min(220, Math.max(45, Math.round((sy.relEndMs - sy.relStartMs) * 0.45)));
        const tEnd = sy.relEndMs + delayMs;
        if (lEff.transformCurve === "spring") {
          const tOvershoot = Math.round((tPeak + tEnd) * 0.55);
          const settleX = Math.round(fitScaleX * (100 - (z - 100) * 0.15) / 100);
          const settleY = Math.round(lineFitPct * (100 - (z - 100) * 0.15) / 100);
          return `\\t(${t0},${tPeak},\\fscx${zX}\\fscy${zY}\\frz${rot})\\t(${tPeak},${tOvershoot},\\fscx${settleX}\\fscy${settleY}\\frz0)\\t(${tOvershoot},${tEnd},\\fscx${fitScaleX}\\fscy${lineFitPct}\\frz0)`;
        }
        return `\\t(${t0},${tPeak},\\fscx${zX}\\fscy${zY}\\frz${rot})\\t(${tPeak},${tEnd},\\fscx${fitScaleX}\\fscy${lineFitPct}\\frz0)`;
      };
      const joinedKParts = actorPrefix + builtSylls.map((sy) => {
        const xform = buildTransformTags(sy);
        const kPart = `{\\${kCmd}${sy.durCs}${xform}}${sy.encodedTxt}`;
        return sy.gapCs > 0 ? `{\\k${sy.gapCs}}${sy.sep}${kPart}` : `${sy.sep}${kPart}`;
      }).join("");
      if (lineHasSwappedStroke && lEff.enabled) {
        const w1 = lStroke1W > 0 ? lStroke1W : strokeWidth;
        const w2Extra = lEff.stroke2.enabled ? Math.max(0.5, Math.round(lEff.stroke2.width * strokeUnitAss * 10) / 10) : hasSwappedStroke ? 1.4 : 0;
        const w2Total = w2Extra > 0 ? Number((w1 + w2Extra).toFixed(1)) : 0;
        const w3Total = lEff.stroke3.enabled && lEff.stroke3.width > 0 ? Number(((w2Total || w1) + Math.max(0.5, lEff.stroke3.width * strokeUnitAss)).toFixed(1)) : 0;
        const subStrokeW = lSub.stroke1.enabled ? Math.max(0.5, Math.round(lSub.stroke1.width * strokeUnitAss * 10) / 10) : strokeWidth;
        const subBlurTag = lSub.stroke1.soften > 0 ? `\\blur${lSub.stroke1.soften.toFixed(1)}` : "";
        const geom = measureAssClipWordPositions({
          actorPrefix,
          builtSylls,
          fontName: lineFont,
          assFontSize: fontSize,
          isBold: Boolean(forceBold),
          isItalic: Boolean(styleConfig.isItalic),
          fitScaleX,
          trackingPx: lSub.tracking !== void 0 ? lSub.tracking : baseSub.tracking,
          strokeWidth
        });
        const effMarginL = lineEventMarginL > 0 ? lineEventMarginL : marginL;
        const effMarginR = marginR;
        let lineLeftX = effMarginL;
        if (slotAlignHoriz === 3) {
          lineLeftX = playResX - effMarginR - geom.totalW;
        } else if (slotAlignHoriz === 2) {
          lineLeftX = effMarginL + (playResX - effMarginL - effMarginR - geom.totalW) * 0.5;
        }
        const maxBorderPx = Math.max(w3Total, w2Total, w1, subStrokeW);
        const padStart = Math.ceil(maxBorderPx * 2.5 + 24);
        const padEnd = Math.ceil(maxBorderPx * 2.5 + 72);
        const initClipX = Math.max(0, Math.min(playResX, Math.round(lineLeftX + geom.prefixW - (geom.prefixW > 0 ? 4 : padStart))));
        const finalClipX = Math.max(initClipX, Math.min(playResX, Math.round(lineLeftX + geom.totalW + padEnd)));
        const isDiscreteRun = kCmd === "k";
        let iclipAnim = `\\iclip(0,0,${initClipX},${playResY})`;
        let clipAnim = `\\clip(0,0,${initClipX},${playResY})`;
        let prevEndX = initClipX;
        for (let si = 0; si < builtSylls.length; si++) {
          const sy = builtSylls[si];
          const seg = geom.segs[si];
          const isLast = si === builtSylls.length - 1;
          const targetX = isLast ? finalClipX : Math.max(prevEndX, Math.min(finalClipX, Math.round(lineLeftX + (seg ? seg.x1 : 0) + geom.spaceW * 0.5)));
          const t0 = Math.max(0, sy.relStartMs);
          const t1 = isDiscreteRun ? t0 + 1 : Math.max(t0 + 10, sy.relEndMs);
          if (targetX > prevEndX || isLast) {
            iclipAnim += `\\t(${t0},${t1},\\iclip(0,0,${targetX},${playResY}))`;
            clipAnim += `\\t(${t0},${t1},\\clip(0,0,${targetX},${playResY}))`;
            prevEndX = targetX;
          }
        }
        const swappedLineText = actorPrefix + builtSylls.map((sy) => {
          const xform = buildTransformTags(sy);
          return xform ? `${sy.sep}{${xform}}${sy.encodedTxt}` : `${sy.sep}${sy.encodedTxt}`;
        }).join("");
        const activeSpanMs = Math.max(100, Math.round((actEt - st) * 1e3));
        let haloPrefixTags = `${basePrefixTags}${activeTwistTag}`;
        if (activeInMs > 0) haloPrefixTags += `\\fad(${activeInMs},0)`;
        let haloFadeOutTag = "";
        if (activeOutMs > 0) {
          const hf0 = Math.max(0, activeSpanMs - activeOutMs);
          const hf1 = Math.max(hf0 + 25, activeSpanMs - Math.round(activeOutMs * 0.58));
          haloFadeOutTag = `\\t(${hf0},${hf1},\\3a&HFF&\\4a&HFF&)`;
        }
        events.push({
          layer: 0,
          start: st,
          end: actEt,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${commonPrefixTags}${iclipAnim}\\1c${lineUnsungCol}&\\3c${lSubStroke1Col}&\\bord${subStrokeW.toFixed(1)}${subBlurTag}}${swappedLineText}`
        });
        if (w3Total > 0) {
          const col3 = hexToAssColor(lEff.stroke3.color, "&H0066FF00");
          const blur3 = lEff.stroke3.soften > 0 ? lEff.stroke3.soften.toFixed(1) : "0.4";
          events.push({
            layer: 1,
            start: st,
            end: actEt,
            style: slot.name,
            marginL: lineEventMarginL,
            text: `{${haloPrefixTags}${clipAnim}\\1a&HFF&\\2a&HFF&\\3c${col3}&\\4c&H000000&\\4a&H40&\\bord${w3Total.toFixed(1)}\\shad0\\blur${blur3}${haloFadeOutTag}}${swappedLineText}`
          });
        }
        if (w2Total > 0) {
          const col2 = lEff.stroke2.enabled ? hexToAssColor(lEff.stroke2.color, "&H00000000") : "&H00000000";
          const blur2 = lEff.stroke2.enabled && lEff.stroke2.soften > 0 ? lEff.stroke2.soften.toFixed(1) : "0.6";
          events.push({
            layer: 2,
            start: st,
            end: actEt,
            style: slot.name,
            marginL: lineEventMarginL,
            text: `{${haloPrefixTags}${clipAnim}\\1a&HFF&\\2a&HFF&\\3c${col2}&\\4c&H000000&\\4a&H20&\\bord${w2Total.toFixed(1)}\\shad2.5\\blur${blur2}${haloFadeOutTag}}${swappedLineText}`
          });
        }
        events.push({
          layer: 3,
          start: st,
          end: actEt,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${commonPrefixTags}${clipAnim}\\1c${lineActiveCol}&\\3c${lStroke1Col}&\\bord${w1.toFixed(1)}\\shad0${lStroke1Blur}}${swappedLineText}`
        });
      } else {
        if (glowScale > 0.05 && wipeStyle !== "minimal-studio" && lEff.enabled) {
          events.push({
            layer: 1,
            start: st,
            end: actEt,
            style: slot.name,
            marginL: lineEventMarginL,
            text: `{${commonPrefixTags}\\1c${lineGlowCol}&\\2c${lineGlowCol}&\\3c${lineGlowCol}&\\1a&H35&\\2a&HFF&\\3a&HFF&\\4a&HFF&\\bord0\\blur${glowBlur}\\shad0}${joinedKParts}`
          });
        }
        events.push({
          layer: 2,
          start: st,
          end: actEt,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${commonPrefixTags}\\1c${lEff.enabled ? lineActiveCol : lineUnsungCol}&\\2c${lineUnsungCol}&\\3c${lSubStroke1Col}&${lStroke1Blur}}${joinedKParts}`
        });
      }
      if (hasPreRoll) {
        const rawText = `${actorPrefix}${encodeForFont(line.text.trim().replace(/[{}\\]/g, ""), lineFont)}`;
        const appleTag = wipeStyle === "apple-sing" ? "\\alpha&H75&\\blur0.6" : "";
        const preRollBlur = lSub.stroke1.soften > 0 ? `\\blur${lSub.stroke1.soften.toFixed(1)}` : "";
        events.push({
          layer: 0,
          start: pSt,
          end: st,
          style: slot.name,
          marginL: lineEventMarginL,
          text: `{${preRollPrefixTags}\\1c${lineUnsungCol}&\\3c${lSubStroke1Col}&${preRollBlur}${appleTag}}${rawText}`
        });
      }
      if (showActorIcon && fittedActorIconPx > 0) {
        const actorIcon = resolveActorTagIcon(lBasic.actorTagIcon, lineActor);
        const rowMarginV = slot.name === "KaraokeTop" ? marginVTop : marginVBottom;
        const estTextW = Math.round(
          estimateAssRenderedTextWidthPx(
            rawLineForFit,
            fontSize * lineFitPct / 100,
            Boolean(forceBold),
            Boolean(styleConfig.isItalic),
            strokeWidth,
            lineFont
          ) * ((lSub.aspectPct || 100) / 100)
        );
        let iconLeftX = marginL;
        if (slotAlignHoriz === 3) {
          iconLeftX = Math.max(marginL, Math.round(playResX - marginR - estTextW - actorIconGapPx - fittedActorIconPx));
        } else if (slotAlignHoriz === 2) {
          iconLeftX = Math.max(
            marginL,
            Math.round((playResX - (estTextW + actorIconGapPx + fittedActorIconPx)) / 2)
          );
        }
        const actorTagOffX = Math.round((lBasic.actorTagOffsetX ?? 0) * (playResY / 540));
        const actorTagOffY = Math.round((lBasic.actorTagOffsetY ?? 0) * (playResY / 540));
        iconLeftX = Math.max(4, Math.min(playResX - fittedActorIconPx - 4, iconLeftX + actorTagOffX));
        const scaledFontH = fontSize * lineFitPct / 100;
        let iconTopY;
        if (slotAlign >= 7) {
          iconTopY = Math.round(rowMarginV + scaledFontH * 0.5 - fittedActorIconPx * 0.5);
        } else if (slotAlign >= 4) {
          iconTopY = Math.round(playResY / 2 - fittedActorIconPx * 0.5);
        } else {
          iconTopY = Math.round(playResY - rowMarginV - scaledFontH * 0.5 - fittedActorIconPx * 0.5);
        }
        iconTopY = Math.max(8, Math.min(playResY - fittedActorIconPx - 8, iconTopY + actorTagOffY));
        const iconBord = Math.max(1.8, Math.round(fittedActorIconPx * 0.055 * 10) / 10);
        const iconFadeTag = lEff.transitionEnabled ? `\\fad(180,160)` : "";
        const iconStart = hasPreRoll ? pSt : st;
        const blueAssCol = hexToAssColor(actorIcon.blueColor, "&H00DF240E");
        const redAssCol = hexToAssColor(actorIcon.redColor, "&H001E2BFF");
        if (actorIcon.whiteAss) {
          events.push({
            layer: 3,
            start: iconStart,
            end: actEt,
            style: "KaraokeDecor",
            text: `{\\an7\\pos(${iconLeftX},${iconTopY})\\bord${iconBord}\\shad2\\1c&HFFFFFF&\\3c&HFFFFFF&\\4c&H000000&\\4a&H40&${iconFadeTag}\\fscx${fittedActorIconPx}\\fscy${fittedActorIconPx}\\p1}${actorIcon.whiteAss}{\\p0}`
          });
        }
        if (actorIcon.redAss) {
          const rBord = actorIcon.whiteAss ? 0.5 : iconBord;
          const rShad = actorIcon.whiteAss ? 0 : 2;
          events.push({
            layer: 4,
            start: iconStart,
            end: actEt,
            style: "KaraokeDecor",
            text: `{\\an7\\pos(${iconLeftX},${iconTopY})\\bord${rBord}\\shad${rShad}\\1c${redAssCol}&\\3c&HFFFFFF&\\4c&H000000&\\4a&H40&${iconFadeTag}\\fscx${fittedActorIconPx}\\fscy${fittedActorIconPx}\\p1}${actorIcon.redAss}{\\p0}`
          });
        }
        if (actorIcon.blueAss) {
          events.push({
            layer: 5,
            start: iconStart,
            end: actEt,
            style: "KaraokeDecor",
            text: `{\\an7\\pos(${iconLeftX},${iconTopY})\\bord${iconBord}\\shad2\\1c${blueAssCol}&\\3c&HFFFFFF&\\4c&H000000&\\4a&H40&${iconFadeTag}\\fscx${fittedActorIconPx}\\fscy${fittedActorIconPx}\\p1}${actorIcon.blueAss}{\\p0}`
          });
        }
      }
      if (lSub.phonetic.enabled) {
        const phoneticPieces = builtSylls.map((sy) => sy.phoneticTxt || "").filter(Boolean);
        const fullPhonetic = phoneticPieces.length > 0 ? phoneticPieces.join(" ") : (line.phoneticText || "").trim();
        if (fullPhonetic) {
          const safePh = encodeForFont(fullPhonetic.replace(/[{}\\]/g, ""), lineRes.phoneticResolved.fontFamily);
          const phMarginV = Math.max(0, (slot.name === "KaraokeTop" ? marginVTop : marginVBottom) + Math.round(fontSize * 0.96) - Math.round(lSub.phonetic.offsetY || 0));
          events.push({
            layer: 3,
            start: pSt,
            end: actEt,
            style: "KaraokePhonetic",
            marginV: phMarginV,
            text: `{\\an${slot.name === "KaraokeTop" ? alignTop : alignBottom}\\1c${lSub.phonetic.enableEffects ? lineActiveCol : phFillCol}&}${safePh}`
          });
        }
      }
    });
  }
  if (countdownType !== "none") {
    const displayStartByIdx = /* @__PURE__ */ new Map();
    for (const it of schedule.topItems) displayStartByIdx.set(it.sourceIndex, it.displayStart);
    for (const it of schedule.bottomItems) displayStartByIdx.set(it.sourceIndex, it.displayStart);
    const dimCol = hexToAssColor(decor.signalDimColor || "#64748B", "&H008B7464");
    const goldCol = hexToAssColor("#FBBF24", "&H0024BFFB");
    const cyanLaserCol = hexToAssColor("#00F5FF", "&H00FFF500");
    const whiteCol = hexToAssColor(decor.signalStrokeColor || "#FFFFFF", "&H00FFFFFF");
    sorted.forEach((line, idx) => {
      if (!effectiveSignals[idx]) return;
      const st = line.startTime;
      const prevEnd = idx > 0 ? Math.max(0, Number(sorted[idx - 1]?.endTime) || 0) : 0;
      const schedStart = displayStartByIdx.get(idx) ?? 0;
      const leadStart = Math.max(0, st - countdownLeadTime, prevEnd, schedStart);
      const leadEnd = st;
      if (leadEnd - leadStart < 0.65) return;
      const effDur = Math.max(0.5, leadEnd - leadStart);
      const cueCol = getLineColor(line);
      if (isKaramaxSignalIcon(countdownType)) {
        const iconDef = KARAMAX_SIGNAL_MAP[countdownType];
        const iconCount = Math.max(2, Math.min(6, decor.signalCount || iconDef.count || 4));
        const iconPx = Math.max(18, Math.round(playResY * (isVertical ? 0.028 : 0.042) * countdownScale));
        const iconStepX = Math.round(iconPx + Math.max(4, (decor.signalSpacing || 10) * (playResY / 540)));
        const startCenterX = (isAlternate ? marginL + Math.round(iconPx * 0.55) : Math.round(playResX / 2 - (iconCount - 1) * iconStepX / 2)) + Math.round((decor.signalOffsetX || 0) * (playResY / 540));
        const centerY = Math.max(
          Math.round(iconPx * 0.8),
          playResY - marginVCountdown - Math.round(iconPx * 0.42)
        ) + Math.round((decor.signalOffsetY || 0) * (playResY / 540));
        const iconBord = Math.max(1.4, Math.round(iconPx * 0.065 * 10) / 10);
        const stepDur = effDur / iconCount;
        for (let step = 0; step < iconCount; step++) {
          const remaining = iconCount - step;
          const evStart = leadStart + step * stepDur;
          const evEnd = step === iconCount - 1 ? leadEnd : leadStart + (step + 1) * stepDur;
          for (let i = 0; i < iconCount; i++) {
            const isLit = i + 1 <= remaining;
            const isCurrentBeat = i + 1 === remaining;
            const scalePct = isCurrentBeat ? Math.round(iconPx * 1.12) : iconPx;
            const ix = startCenterX + i * iconStepX;
            const perLitCol = decor.signalUsePerLitColors ? hexToAssColor(decor.signalLitColors[i % decor.signalLitColors.length], cueCol) : cueCol;
            const fillCol = isLit ? perLitCol : dimCol;
            const rimCol = isLit ? whiteCol : "&H334155";
            const alphaTag = isLit ? "\\1a&H00&\\3a&H00&" : "\\1a&H95&\\3a&H85&";
            events.push({
              layer: 3,
              start: evStart,
              end: evEnd,
              style: "KaraokeCountdown",
              text: `{\\an5\\pos(${ix},${centerY})\\bord${iconBord}\\shad2\\1c${fillCol}&\\3c${rimCol}&\\4c&H000000&\\4a&H30&${alphaTag}\\fscx${scalePct}\\fscy${scalePct}\\p1}${iconDef.assDrawing}{\\p0}`
            });
          }
        }
      } else if (countdownType === "dots") {
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const dots = [1, 2, 3, 4].map(
            (i) => i <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}●` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}○`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: dots
          });
        }
      } else if (countdownType === "numbers") {
        const stepDur = effDur / 3;
        for (let step = 0; step < 3; step++) {
          const num = 3 - step;
          const numCol = num === 1 ? cueCol : goldCol;
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 2 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: `{\\fn${font}\\1c${numCol}&}${num}`
          });
        }
      } else if (countdownType === "laser-bar") {
        const stepDur = effDur / 6;
        for (let step = 0; step < 6; step++) {
          const activeCount = (6 - step) * 2;
          const inactiveCount = 12 - activeCount;
          const inactiveStr = inactiveCount > 0 ? `{\\1c${dimCol}&}${"▱".repeat(inactiveCount)}` : "";
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 5 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: `{\\fnSegoe UI Symbol\\1c${cyanLaserCol}&}⚡ {\\1c${cueCol}&}${"▰".repeat(activeCount)}${inactiveStr}`
          });
        }
      } else if (countdownType === "golden-stars") {
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const stars = [1, 2, 3, 4].map(
            (i) => i <= remaining ? `{\\fnSegoe UI Symbol\\1c${goldCol}&}★` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}☆`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: stars
          });
        }
      } else if (countdownType === "music-notes") {
        const notes = ["♪", "♫", "♬", "♩"];
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const parts = notes.map(
            (n, nIdx) => nIdx + 1 <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}${n}` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}${n}`
          ).join("  ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: parts
          });
        }
      } else if (countdownType === "neon-arrows") {
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const arrows = [1, 2, 3, 4].map(
            (i) => i <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}»` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}»`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: arrows
          });
        }
      } else if (countdownType === "equalizer") {
        const bars = ["█", "▆", "▄", "▂"];
        const stepDur = effDur / 4;
        for (let step = 0; step < 4; step++) {
          const remaining = 4 - step;
          const barParts = bars.map(
            (b, bIdx) => bIdx + 1 <= remaining ? `{\\fnSegoe UI Symbol\\1c${cueCol}&}${b}` : `{\\fnSegoe UI Symbol\\1c${dimCol}&}${b}`
          ).join(" ");
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 3 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: barParts
          });
        }
      } else if (countdownType === "role-cue") {
        const stepDur = effDur / 3;
        for (let step = 0; step < 3; step++) {
          const num = 3 - step;
          events.push({
            layer: 3,
            start: leadStart + step * stepDur,
            end: step === 2 ? leadEnd : leadStart + (step + 1) * stepDur,
            style: "KaraokeCountdown",
            text: `{\\fnSegoe UI Symbol\\1c${cueCol}&}♦ {\\fn${font}\\1c${whiteCol}&}${num}`
          });
        }
      }
    });
  }
  for (const slotName of ["KaraokeTop", "KaraokeBottom"]) {
    for (const lyr of [0, 1, 2, 3]) {
      const group = events.filter((e) => e.style === slotName && e.layer === lyr).sort((a, b) => a.start - b.start);
      for (let i = 0; i < group.length - 1; i++) {
        if (group[i + 1].start < group[i].end - 0.02) {
          group[i].end = Math.max(group[i].start + 0.15, group[i + 1].start - 0.04);
        }
      }
    }
  }
  events.sort((a, b) => a.start - b.start || a.layer - b.layer);
  for (const ev of events) {
    ass += `Dialogue: ${ev.layer},${formatAssTime(ev.start)},${formatAssTime(ev.end)},${ev.style},,${ev.marginL || 0},${ev.marginR || 0},${ev.marginV || 0},,${ev.text}
`;
  }
  return ass;
}

// server/local/audioExporter.mjs
import { buildProAudioGraph, measureAudioLead } from "./proExporter.mjs";
import { buildSafeOutputFilePath } from "./userDataPaths.mjs";
import { spawn as spawn52 } from "child_process";
import fs132 from "fs";
import path142 from "path";
var VALID_TRACKS = /* @__PURE__ */ new Set(["beat", "vocals", "mix"]);
function sanitizeFileStem(raw) {
  const withoutExt = raw.replace(/\.[^.]+$/, "");
  const cleaned = withoutExt.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim();
  return cleaned || "KaraStudio_Audio";
}
function buildPitchFilterChain(pitchShift, hasRubberband, sampleRate) {
  if (!Number.isFinite(pitchShift) || Math.abs(pitchShift) < 0.05) return "";
  const pitchFactor = Math.pow(2, pitchShift / 12);
  const invTempo = Math.max(0.5, Math.min(2, 1 / pitchFactor));
  if (hasRubberband) {
    return `rubberband=pitch=${pitchFactor.toFixed(5)}`;
  }
  return `aresample=${sampleRate},asetrate=${Math.round(sampleRate * pitchFactor)},aresample=${sampleRate},atempo=${invTempo.toFixed(5)}`;
}
function runFfmpegAudioExport(args, registerProcess, jobId) {
  return new Promise((resolve, reject) => {
    const proc = registerProcess(spawn52("ffmpeg", args, { windowsHide: true }), jobId);
    let errTail = "";
    proc.stderr?.on("data", (chunk) => {
      errTail = (errTail + chunk.toString()).slice(-1200);
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg audio export exited (${code}): ${errTail.slice(-360)}`));
      }
    });
  });
}
async function exportSeparatedAudio(req, ctx) {
  const rawTracks = Array.isArray(req.tracks) ? req.tracks : ["beat"];
  const tracks = [];
  for (const t of rawTracks) {
    if (VALID_TRACKS.has(t) && !tracks.includes(t)) {
      tracks.push(t);
    }
  }
  if (tracks.length === 0) {
    throw new Error("Vui lòng chọn ít nhất 1 nguồn âm thanh cần xuất (Beat hoặc Lời).");
  }
  const customSaveExt = req.customSavePath && tracks.length === 1 ? path142.extname(req.customSavePath).toLowerCase() : "";
  const format = customSaveExt === ".wav" ? "wav" : customSaveExt === ".mp3" ? "mp3" : req.format === "wav" ? "wav" : "mp3";
  const mp3Bitrate = req.mp3Bitrate === 192 || req.mp3Bitrate === 256 || req.mp3Bitrate === 320 ? req.mp3Bitrate : 320;
  const wavBitDepth = req.wavBitDepth === 24 ? 24 : 16;
  const sampleRate = req.sampleRate === 48e3 ? 48e3 : 44100;
  const cleanFileName = req.cleanFileName !== false;
  const hasBeat = Boolean(req.instrumentalPath && fs132.existsSync(req.instrumentalPath));
  const hasVocals = Boolean(req.vocalsPath && fs132.existsSync(req.vocalsPath));
  const extBeatObj = req.externalBeat && req.externalBeat.enabled && req.externalBeat.filePath && fs132.existsSync(req.externalBeat.filePath) ? req.externalBeat : null;
  const validExtraTracks = Array.isArray(req.extraAudioTracks) ? req.extraAudioTracks.filter((t2) => t2 && !t2.muted && (t2.filePath || t2.path) && fs132.existsSync(t2.filePath || t2.path)) : [];
  const hasVideoAudio = Boolean(req.videoPath && fs132.existsSync(req.videoPath) && probeMediaMeta(req.videoPath).hasAudio !== false);
  const activeAudioTrack = req.activeAudioTrack === "original" ? "original" : "beat";
  const mainAudioMuted = Boolean(req.mainAudioMuted);
  const isBeatMuted = Boolean(req.isBeatMuted);
  const isVocalMuted = Boolean(req.isVocalMuted);
  const hasAnyMixSource = Boolean(
    !mainAudioMuted && (hasBeat || hasVocals || extBeatObj || hasVideoAudio) || validExtraTracks.length > 0
  );
  for (const track of tracks) {
    if (track === "beat" && !hasBeat) {
      throw new Error('Chưa có file Nhạc Beat đã tách. Hãy bấm "Tách Beat (UVR)" trước khi xuất!');
    }
    if (track === "vocals" && !hasVocals) {
      throw new Error('Chưa có file Giọng hát (Lời) đã tách. Hãy bấm "Tách Beat (UVR)" trước khi xuất!');
    }
    if (track === "mix" && !hasAnyMixSource) {
      throw new Error("Không có kênh âm thanh nào đang bật để xuất Bản trộn!");
    }
  }
  const exportDir = req.customSavePath ? path142.dirname(req.customSavePath) : req.customExportDir?.trim() || ctx.defaultExportDir;
  fs132.mkdirSync(exportDir, { recursive: true });
  const baseStem = sanitizeFileStem(req.sourceName || "KaraStudio_Track");
  const applyPitch = Boolean(req.applyPitchShift);
  const pitchShift = applyPitch ? Number(req.pitchShift) || 0 : 0;
  const pitchTag = Math.abs(pitchShift) >= 0.05 ? `_${pitchShift > 0 ? "+" : ""}${Number.isInteger(pitchShift) ? pitchShift : pitchShift.toFixed(1)}st` : "";
  const pitchFilter = buildPitchFilterChain(pitchShift, ctx.hwProfile.hasRubberband, sampleRate);
  const beatGain = Math.pow(10, (req.beatVolumeDb ?? 0) / 20).toFixed(4);
  const vocalGain = Math.pow(10, (req.vocalVolumeDb ?? -14) / 20).toFixed(4);
  const codecArgs = format === "mp3" ? ["-vn", "-c:a", "libmp3lame", "-b:a", `${mp3Bitrate}k`, "-ar", String(sampleRate), "-ac", "2", "-id3v2_version", "3"] : ["-vn", "-c:a", wavBitDepth === 24 ? "pcm_s24le" : "pcm_s16le", "-ar", String(sampleRate), "-ac", "2"];
  const exportedFiles = [];
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    const suffix = track === "beat" ? "_Beat" : track === "vocals" ? "_Vocals" : "_Mix";
    const trackLabel = track === "beat" ? "Beat" : track === "vocals" ? "Vocals" : "Mix";
    let targetPath;
    let fileName;
    if (req.customSavePath && tracks.length === 1) {
      const expectedExt = `.${format}`;
      targetPath = req.customSavePath.toLowerCase().endsWith(expectedExt) ? req.customSavePath : `${req.customSavePath}${expectedExt}`;
      fileName = path142.basename(targetPath);
    } else {
      const resolved = buildSafeOutputFilePath(exportDir, baseStem, `${suffix}${pitchTag}`, format, cleanFileName, "KaraStudio_Audio");
      targetPath = resolved.outputPath;
      fileName = resolved.fileName;
    }
    const tmpPath = path142.join(
      path142.dirname(targetPath),
      `.tmp_${process.pid}_${Date.now()}_${i}.${format}`
    );
    const args = ["-y"];
    if (track === "beat") {
      args.push("-i", req.instrumentalPath);
      if (pitchFilter) {
        args.push("-af", pitchFilter);
      }
    } else if (track === "vocals") {
      args.push("-i", req.vocalsPath);
      if (pitchFilter) {
        args.push("-af", pitchFilter);
      }
    } else {
      const mixBeatGain = Number(Math.pow(10, (isBeatMuted ? -100 : req.beatVolumeDb ?? 0) / 20).toFixed(4));
      const mixVocalGain = Number(Math.pow(10, (isVocalMuted ? -100 : req.vocalVolumeDb ?? -14) / 20).toFixed(4));
      const usePreviewMix = Boolean(req.activeAudioTrack || req.videoPath || extBeatObj || validExtraTracks.length > 0 || mainAudioMuted || isBeatMuted || isVocalMuted);
      if (usePreviewMix) {
        const useSepMix = activeAudioTrack !== "original" && (Boolean(extBeatObj) || hasBeat);
        const [bLead, vLead, sLead, extrasLead] = await Promise.all([
          !mainAudioMuted && useSepMix && !isBeatMuted && extBeatObj ? measureAudioLead(extBeatObj.filePath) : !mainAudioMuted && useSepMix && !isBeatMuted && hasBeat ? measureAudioLead(req.instrumentalPath) : Promise.resolve(0),
          !mainAudioMuted && useSepMix && hasVocals && !isVocalMuted && mixVocalGain > 1e-3 ? measureAudioLead(req.vocalsPath) : Promise.resolve(0),
          !mainAudioMuted && !useSepMix && hasVideoAudio ? measureAudioLead(req.videoPath) : Promise.resolve(0),
          validExtraTracks.length > 0 ? Promise.all(validExtraTracks.map(async (t2) => ({ ...t2, leadSec: await measureAudioLead(t2.filePath || t2.path) }))) : Promise.resolve([])
        ]);
        const mixGraph = buildProAudioGraph({
          inputs: {
            instrumentalPath: hasBeat ? req.instrumentalPath : null,
            vocalsPath: hasVocals ? req.vocalsPath : null,
            videoAudioPath: hasVideoAudio ? req.videoPath : null,
            isBeatMuted,
            isVocalMuted,
            forceSeparateVideoAudio: true,
            useSourceAudio0: false
          },
          pitchFilter,
          beatGain: mixBeatGain,
          vocalGain: mixVocalGain,
          durationSec: 0,
          externalBeat: extBeatObj,
          extraAudioTracks: extrasLead,
          activeAudioTrack,
          mainAudioMuted,
          beatLeadSec: bLead,
          vocalLeadSec: vLead,
          srcLeadSec: sLead,
          startInputIdx: 0
        });
        if (!mixGraph.audioOutLabel) {
          throw new Error("Tất cả kênh âm thanh đang bị tắt tiếng (mute) — không thể xuất Bản trộn!");
        }
        args.push(...mixGraph.audioInputArgs, "-filter_complex", mixGraph.audioFilterGraph, "-map", mixGraph.audioOutLabel);
      } else {
        args.push("-i", req.instrumentalPath, "-i", req.vocalsPath);
        const pfx = pitchFilter ? `${pitchFilter},` : "";
        args.push(
          "-filter_complex",
          `[0:a]${pfx}volume=${beatGain}[b];[1:a]${pfx}volume=${vocalGain}[v];[b][v]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.97[aout]`,
          "-map",
          "[aout]"
        );
      }
    }
    if (format === "mp3") {
      args.push("-metadata", `title=${baseStem} (${trackLabel})`);
    }
    args.push(...codecArgs, tmpPath);
    try {
      await runFfmpegAudioExport(args, ctx.registerProcess, req.jobId);
      if (!fs132.existsSync(tmpPath)) {
        throw new Error(`Không tạo được file âm thanh: ${fileName}`);
      }
      if (fs132.existsSync(targetPath)) {
        fs132.unlinkSync(targetPath);
      }
      fs132.renameSync(tmpPath, targetPath);
      const stat = fs132.statSync(targetPath);
      const meta = probeMediaMeta(targetPath);
      exportedFiles.push({
        track,
        format,
        outputPath: targetPath,
        fileName,
        sizeBytes: stat.size,
        durationSec: Number((meta.duration || 0).toFixed(2))
      });
    } finally {
      if (fs132.existsSync(tmpPath)) {
        try {
          fs132.unlinkSync(tmpPath);
        } catch {
        }
      }
    }
  }
  return {
    success: true,
    files: exportedFiles,
    exportDir
  };
}

// server/local/karamaxKax.mjs
import { execFile } from "child_process";
import fs152 from "fs";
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
      if (!fs152.existsSync(base)) continue;
      if (fs152.existsSync(path16.join(base, "Karamaxl.exe"))) {
        candidates.push(base);
      }
      const subdirs = fs152.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(compareVersionDesc);
      for (const sub of subdirs) {
        candidates.push(path16.join(base, sub));
      }
    } catch {
    }
  }
  for (const dir of candidates) {
    const toolPath = path16.join(dir, "Karamaxl.exe");
    if (fs152.existsSync(toolPath)) {
      const subPath = path16.join(dir, "SayaSub2.exe");
      return {
        installDir: dir,
        karamaxlPath: toolPath,
        sayaSubPath: fs152.existsSync(subPath) ? subPath : null,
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
    { id: 2, name: "Nữ", color: activeFemaleHex, stroke: activeStrokeHex },
    { id: 3, name: "Song ca", color: activeDuetHex, stroke: activeStrokeHex }
  ];
  const actorIdByName = /* @__PURE__ */ new Map([
    ["Nam", 1],
    ["Nữ", 2],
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
  if (norm === "nu" || norm === "female") return "Nữ";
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
    const isStandardRole = !actorName || actorName === "Nam" || actorName === "Nữ" || actorName === "Song ca";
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
      "Không tìm thấy Karamax SubtitleMaker (Karamaxl.exe) trên máy. Vui lòng cài đặt công cụ hỗ trợ hoặc xuất định dạng .KAS để mở bằng Karamax."
    );
  }
  fs152.mkdirSync(path16.dirname(outputKaxPath), { recursive: true });
  await execFileAsync(
    install.karamaxlPath,
    ["-i", kasFilePath, "-o", outputKaxPath, "-t", "kax"],
    {
      cwd: install.installDir,
      timeout: 3e4,
      windowsHide: true
    }
  );
  if (!fs152.existsSync(outputKaxPath)) {
    throw new Error("Karamaxl.exe không tạo được tệp .kax đầu ra.");
  }
  const head = fs152.readFileSync(outputKaxPath).subarray(0, 4);
  if (head.toString("ascii") !== "KAX\0") {
    throw new Error("Tệp .kax đầu ra không đúng định dạng KAX.");
  }
  const warning = lineCount > 5 ? "Lưu ý: Karamaxl.exe xuất .kax không kèm chữ ký giao diện nên plugin Premiere (im-kax2) có thể giới hạn 5 câu. Nếu cần đủ toàn bài trong Premiere, hãy mở file .kas (hoặc mở trong Karamax) và nhấn Ctrl+S một lần." : void 0;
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
  const tmpDir = fs152.mkdtempSync(path16.join(os4.tmpdir(), "karastudio-kax-"));
  const tmpKas = path16.join(tmpDir, "export.kas");
  try {
    fs152.writeFileSync(tmpKas, kasContent, "utf8");
    return await convertKasToKaxWithKaramaxl(tmpKas, outputKaxPath, lines.length, customKaramaxDir);
  } finally {
    try {
      fs152.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
    }
  }
}
async function importKaxFile(kaxFilePath, customKaramaxDir) {
  if (!fs152.existsSync(kaxFilePath)) {
    throw new Error("Không tìm thấy tệp .kax.");
  }
  const install = findKaramaxInstallation(customKaramaxDir);
  if (!install) {
    throw new Error(
      "Không tìm thấy Karamaxl.exe để đọc tệp .kax."
    );
  }
  const tmpDir = fs152.mkdtempSync(path16.join(os4.tmpdir(), "karastudio-kax-in-"));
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
    if (!fs152.existsSync(tmpKas)) {
      throw new Error("Karamaxl.exe không đọc được tệp .kax này.");
    }
    const raw = fs152.readFileSync(tmpKas, "utf8");
    return parseKaramaxKasContent(raw);
  } finally {
    try {
      fs152.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
    }
  }
}

// server/local/renderer.mjs
import { appendLoudnormPass2, buildProAudioGraph as buildProAudioGraph2, buildProVideoSpec, measureAudioLead as measureAudioLead2, measureLoudnormPass1, resolveLoudnessSpec } from "./proExporter.mjs";
import { prepareSkiaVideoPlan } from "./skiaVideoRenderer.mjs";
import { buildSafeOutputFilePath as buildSafeOutputFilePath2, escapeFfmpegFilterPath } from "./userDataPaths.mjs";
import { spawn as spawn6 } from "child_process";
import fs142 from "fs";
import path152 from "path";
function parseFfmpegTimeToSec(line) {
  const m = line.match(/time=(\d{2}):(\d{2}):(\d{2}\.\d{2})/);
  if (!m) return null;
  return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
}
function runFfmpegEncode(args, cwd, totalDurationSec, registerProcess, onProgress, jobId) {
  return new Promise((resolve, reject) => {
    const proc = registerProcess(spawn6("ffmpeg", args, { cwd, windowsHide: true }), jobId);
    let errTail = "";
    proc.stderr?.on("data", (chunk) => {
      const str = chunk.toString();
      errTail = (errTail + str).slice(-1200);
      const t = parseFfmpegTimeToSec(str);
      if (t !== null && totalDurationSec > 0) {
        const pct = Math.min(98, Math.max(8, Math.round(t / totalDurationSec * 95)));
        onProgress(pct, `Rendering video (${pct}%)...`);
      }
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg render exited with code ${code}: ${errTail.slice(-400)}`));
      }
    });
  });
}
async function renderKaraokeVideo(req, ctx) {
  const exportDir = req.customExportDir?.trim() || ctx.defaultExportDir;
  fs142.mkdirSync(exportDir, { recursive: true });
  const customOutputName = typeof req.outputFileName === "string" ? req.outputFileName.trim().replace(/\.(mp4|mov|webm|mkv)$/i, "").trim() : "";
  const baseName = customOutputName || (req.videoPath ? path152.basename(req.videoPath, path152.extname(req.videoPath)) : "KaraStudio_Track");
  const suffix = customOutputName ? "" : req.outputSuffix !== void 0 ? String(req.outputSuffix) : "_Karaoke";
  const requestedFormatMode = String(
    req.formatMode || (String(req.format || "").toLowerCase().includes("hevc") ? "mp4_hevc" : "mp4_h264")
  ).trim().toLowerCase();
  const isSyntheticBg = requestedFormatMode === "chroma_mp4" || requestedFormatMode.startsWith("alpha_");
  const useBg = !isSyntheticBg && Boolean(req.useBackgroundVideo && req.backgroundVideoPath && fs142.existsSync(req.backgroundVideoPath));
  const visibleExtraVideoTrack = !isSyntheticBg && !useBg && Array.isArray(req.extraAudioTracks) ? [...req.extraAudioTracks].reverse().find((t2) => {
    if (!t2 || t2.videoHidden) return false;
    const fp = t2.filePath || t2.path;
    if (!fp || !fs142.existsSync(fp)) return false;
    const pm = probeMediaMeta(fp);
    if (pm.hasVideo === true) return true;
    return pm.probeOk === false && (t2.hasVideo === true || VIDEO_EXTENSIONS.has(path152.extname(fp).toLowerCase()));
  }) : null;
  const mainVideoHidden = Boolean(req.mainVideoHidden);
  const visualOffsetSec = visibleExtraVideoTrack ? Number(visibleExtraVideoTrack.offsetSec) || 0 : 0;
  const visualSource = useBg ? req.backgroundVideoPath : visibleExtraVideoTrack ? visibleExtraVideoTrack.filePath || visibleExtraVideoTrack.path : mainVideoHidden ? "" : req.videoPath;
  if (!isSyntheticBg && !mainVideoHidden && !visibleExtraVideoTrack && (!visualSource || !fs142.existsSync(visualSource))) {
    throw new Error(`Source video not found: ${visualSource || "(none)"}`);
  }
  const rawVisualMeta = visualSource && fs142.existsSync(visualSource) ? probeMediaMeta(visualSource) : { width: Number(req.videoWidth) || 1920, height: Number(req.videoHeight) || 1080, duration: 0, isVertical: Boolean(req.isVertical), fps: Number(req.videoFps) || 30, hasVideo: false, probeOk: false };
  const visualMeta = rawVisualMeta.probeOk === false && visualSource ? {
    ...rawVisualMeta,
    width: Number(req.videoWidth) || rawVisualMeta.width || 1920,
    height: Number(req.videoHeight) || rawVisualMeta.height || 1080,
    fps: Number(req.videoFps) || rawVisualMeta.fps || 30,
    duration: Number(req.durationSec) || rawVisualMeta.duration || 0,
    isVertical: req.isVertical !== void 0 ? Boolean(req.isVertical) : (Number(req.videoHeight) || 1080) > (Number(req.videoWidth) || 1920)
  } : rawVisualMeta;
  const hasVisualVideo = !isSyntheticBg && Boolean(visualSource && fs142.existsSync(visualSource) && visualMeta.hasVideo === true);
  const effectiveVisualSource = hasVisualVideo ? visualSource : "";
  const isUsingMainVisual = Boolean(!isSyntheticBg && !useBg && hasVisualVideo && effectiveVisualSource === req.videoPath && Math.abs(visualOffsetSec) < 0.01);
  const audioMeta = req.videoPath && fs142.existsSync(req.videoPath) ? probeMediaMeta(req.videoPath) : visualMeta;
  const maxLyricEnd = Array.isArray(req.lyricsLines) && req.lyricsLines.length > 0 ? Math.max(...req.lyricsLines.map((l) => Number(l?.endTime) || 0)) + 2 : 0;
  const totalDuration = Math.max(0.5, Number(req.durationSec) || audioMeta.duration || visualMeta.duration || maxLyricEnd || 180);
  const rawCustomW = Number(req.customWidth || req.subtitleStyle?.karamax?.basic?.screenWidth) || 0;
  const rawCustomH = Number(req.customHeight || req.subtitleStyle?.karamax?.basic?.screenHeight) || 0;
  const hasCustomScreen = rawCustomW >= 320 && rawCustomH >= 240;
  const isVertical = hasCustomScreen ? rawCustomH > rawCustomW : Boolean(req.isVertical !== void 0 ? req.isVertical : visualMeta.isVertical);
  const cleanTitle = (req.songTitle || baseName).replace(/^\d+[\s._-]+/, "").replace(/\[[^\]]*\]/g, " ").replace(/_/g, " ").replace(/\s{2,}/g, " ").trim();
  const offsetSec = Number(req.syncOffsetMs || 0) / 1e3;
  const normalizedLyrics = normalizeLyricsTimestamps(req.lyricsLines || [], offsetSec);
  let assPath = null;
  let stagedFontsDir = null;
  try {
    let targetW = isVertical ? 1080 : 1920;
    let targetH = isVertical ? 1920 : 1080;
    let targetBv = "8M";
    let targetMaxRate = "12M";
    let targetBufSize = "16M";
    if (hasCustomScreen) {
      targetW = Math.max(320, Math.min(7680, Math.round(rawCustomW / 2) * 2));
      targetH = Math.max(240, Math.min(4320, Math.round(rawCustomH / 2) * 2));
      const pixels = targetW * targetH;
      if (pixels >= 7e6) {
        targetBv = "22M";
        targetMaxRate = "32M";
        targetBufSize = "44M";
      } else if (pixels >= 32e5) {
        targetBv = "14M";
        targetMaxRate = "20M";
        targetBufSize = "28M";
      }
    } else {
      const resStr = req.resolution || "1080p";
      if (resStr.includes("4K")) {
        targetW = isVertical ? 2160 : 3840;
        targetH = isVertical ? 3840 : 2160;
        targetBv = "22M";
        targetMaxRate = "32M";
        targetBufSize = "44M";
      } else if (resStr.includes("2K")) {
        targetW = isVertical ? 1440 : 2560;
        targetH = isVertical ? 2560 : 1440;
        targetBv = "14M";
        targetMaxRate = "20M";
        targetBufSize = "28M";
      } else if (resStr.includes("720")) {
        targetW = isVertical ? 720 : 1280;
        targetH = isVertical ? 1280 : 720;
        targetBv = "5M";
        targetMaxRate = "8M";
        targetBufSize = "12M";
      }
    }
    const needsScale = hasVisualVideo && !(visualMeta.width === targetW && visualMeta.height === targetH);
    const scaleFilter = needsScale ? `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1` : hasVisualVideo ? "setsar=1" : "";
    const outFps = Number(req.fps) > 0 ? Number(req.fps) : Math.round(visualMeta.fps || 30) || 30;
    const runtimeRoot = ctx.unpackedRoot || ctx.projectRoot;
    const safeCwd = ctx.safeCwd || runtimeRoot;
    const publicFontsDir = path152.join(runtimeRoot, "public", "fonts");
    let resolvedFontsDir = fs142.existsSync(publicFontsDir) ? publicFontsDir : "";
    const requestedFonts = /* @__PURE__ */ new Set();
    const pushFont = (f) => {
      const s = String(f || "").trim();
      if (s && s.toLowerCase() !== "auto") requestedFonts.add(s);
    };
    pushFont(req.subtitleStyle?.font);
    pushFont(req.subtitleStyle?.karamax?.subtitle?.phonetic?.fontFamily);
    const actorOverridesObj = req.subtitleStyle?.karamax?.actorStyles || req.subtitleStyle?.actorStyles || {};
    if (actorOverridesObj && typeof actorOverridesObj === "object") {
      for (const ov of Object.values(actorOverridesObj)) {
        pushFont(ov?.font);
        pushFont(ov?.karamax?.subtitle?.phonetic?.fontFamily);
      }
    }
    const matchedFiles = [];
    if (requestedFonts.size > 0 && ctx.resolveFontFiles) {
      for (const fam of requestedFonts) {
        for (const fp of ctx.resolveFontFiles(fam) || []) {
          if (!matchedFiles.includes(fp)) matchedFiles.push(fp);
        }
      }
    }
    const resolvedStyle = resolveEffectiveKaramaxStyle(req.subtitleStyle || {});
    const decor = resolvedStyle.decoration;
    const beatGain = Number(Math.pow(10, (req.isBeatMuted ? -100 : req.beatVolumeDb ?? 0) / 20).toFixed(4));
    const vocalGain = Number(Math.pow(10, (req.isVocalMuted ? -100 : req.vocalVolumeDb ?? -60) / 20).toFixed(4));
    const isAlphaMode = requestedFormatMode.startsWith("alpha_");
    const isChromaMode = requestedFormatMode === "chroma_mp4";
    const extBeat = req.externalBeat && req.externalBeat.enabled && req.externalBeat.filePath && fs142.existsSync(req.externalBeat.filePath) ? req.externalBeat : null;
    const mainAudioMuted = Boolean(req.mainAudioMuted);
    const activeAudioTrack = req.activeAudioTrack === "original" ? "original" : "beat";
    const isBeatMuted = Boolean(req.isBeatMuted);
    const validExtraAudioTracks = Array.isArray(req.extraAudioTracks) ? req.extraAudioTracks.filter((t2) => t2 && !t2.muted && (t2.filePath || t2.path) && fs142.existsSync(t2.filePath || t2.path)) : [];
    const hasInst = Boolean(req.instrumentalPath && fs142.existsSync(req.instrumentalPath));
    const hasVocal = Boolean(req.vocalsPath && fs142.existsSync(req.vocalsPath));
    const videoHasAudio = Boolean(req.videoPath && fs142.existsSync(req.videoPath) && audioMeta.hasAudio !== false);
    const useSeparatedAudio = activeAudioTrack !== "original" && (Boolean(extBeat) || hasInst);
    const shouldIncludeAudioPre = req.includeAudio !== void 0 ? Boolean(req.includeAudio) : !isAlphaMode;
    const hasMainAudioPre = !mainAudioMuted && Boolean(
      useSeparatedAudio ? !isBeatMuted && beatGain > 1e-4 && (Boolean(extBeat) || hasInst) || hasVocal && !req.isVocalMuted && vocalGain > 1e-3 : videoHasAudio
    );
    const willHaveAudio = shouldIncludeAudioPre && Boolean(hasMainAudioPre || validExtraAudioTracks.length > 0);
    const useFfmpegSpectrum = Boolean(decor.spectrumEnabled && !isAlphaMode && willHaveAudio);
    const forceFreeWatermark = Boolean(req.forceKaramaxFreeWatermark && !isAlphaMode);
    const canUseNvencCuda = forceFreeWatermark ? false : requestedFormatMode === "mp4_hevc" || requestedFormatMode === "mov_hevc" ? Boolean(ctx.hwProfile?.hasHevcNvenc) : !isAlphaMode && Boolean(ctx.hwProfile?.hasNvenc);
    const skiaPlan = req.forceAssRenderer === true || Math.abs(visualOffsetSec) >= 0.01 ? null : await prepareSkiaVideoPlan({
      projectRoot: runtimeRoot,
      lyricsLines: normalizedLyrics,
      subtitleStyle: req.subtitleStyle || {},
      resolvedStyle,
      width: targetW,
      height: targetH,
      fps: outFps,
      durationSec: totalDuration,
      isVertical,
      isAlpha: isAlphaMode,
      isChromaKey: isChromaMode,
      chromaKeyHex: req.chromaKeyHex || "#00ff00",
      visualSource: effectiveVisualSource,
      visualWidth: visualMeta.width || targetW,
      visualHeight: visualMeta.height || targetH,
      scaleFilter,
      useBg,
      bgOffset: Number(req.backgroundVideoOffset) || 0,
      useFfmpegSpectrum,
      cleanTitle,
      extraFontFiles: matchedFiles,
      canUseNvencCuda
    });
    let assFilter = "";
    if (!skiaPlan) {
      const assFileName = `karaoke_${Date.now()}_${Math.floor(Math.random() * 1e4)}.ass`;
      assPath = path152.join(ctx.tempDir, assFileName);
      const assContent = generateAssContent(normalizedLyrics, {
        ...req.subtitleStyle || {},
        isVertical,
        totalDurationSec: totalDuration,
        songTitle: cleanTitle
      });
      fs142.writeFileSync(assPath, assContent, "utf8");
      if (matchedFiles.length > 0) {
        const needsStaging = matchedFiles.some((fp) => {
          const low = path152.resolve(fp).toLowerCase();
          const inPublic = low.startsWith(path152.resolve(publicFontsDir).toLowerCase());
          const inWinFonts = low.startsWith("c:\\windows\\fonts\\");
          return !inPublic && !inWinFonts;
        });
        if (needsStaging) {
          const dirName = `fonts_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
          stagedFontsDir = path152.join(ctx.tempDir, dirName);
          fs142.mkdirSync(stagedFontsDir, { recursive: true });
          for (const fp of matchedFiles) {
            try {
              if (fs142.existsSync(fp)) {
                fs142.copyFileSync(fp, path152.join(stagedFontsDir, path152.basename(fp)));
              }
            } catch {
            }
          }
          if (fs142.existsSync(publicFontsDir)) {
            for (const f of fs142.readdirSync(publicFontsDir)) {
              const srcF = path152.join(publicFontsDir, f);
              const dstF = path152.join(stagedFontsDir, f);
              if (!fs142.existsSync(dstF) && fs142.statSync(srcF).isFile()) {
                try {
                  fs142.copyFileSync(srcF, dstF);
                } catch {
                }
              }
            }
          }
          resolvedFontsDir = stagedFontsDir;
        }
      }
      const escAss = escapeFfmpegFilterPath(assPath);
      assFilter = resolvedFontsDir ? `ass='${escAss}':fontsdir='${escapeFfmpegFilterPath(resolvedFontsDir)}'` : `ass='${escAss}'`;
    }
    const videoSpec = buildProVideoSpec({
      formatMode: requestedFormatMode,
      hwProfile: ctx.hwProfile,
      targetW,
      targetH,
      targetBv,
      targetMaxRate,
      targetBufSize,
      bitratePreset: req.bitratePreset || "recommended",
      threads: ctx.hwProfile.cpuThreadsPerWorker || 4,
      fps: outFps,
      forceFps: Number(req.fps) > 0,
      durationSec: totalDuration,
      chromaKeyHex: req.chromaKeyHex || "#00ff00",
      assFilter,
      scaleFilter,
      visualSource: effectiveVisualSource,
      useBg,
      bgOffset: Number(req.backgroundVideoOffset) || 0,
      visualOffsetSec
    });
    const outExt = videoSpec.ext || ".mp4";
    const safeOut = buildSafeOutputFilePath2(exportDir, baseName, suffix, outExt, Boolean(req.cleanFileName), "KaraStudio_Track");
    const fileName = safeOut.fileName;
    const outFilePath = safeOut.outputPath;
    const pitch = Number(req.pitchShift) || 0;
    const pitchFactor = Math.pow(2, pitch / 12);
    const invTempo = Math.max(0.5, Math.min(2, 1 / pitchFactor));
    const pitchFilter = Math.abs(pitch) >= 0.05 ? ctx.hwProfile.hasRubberband ? `rubberband=pitch=${pitchFactor.toFixed(5)}` : `asetrate=${Math.round(48e3 * pitchFactor)},aresample=48000,atempo=${invTempo.toFixed(5)}` : "";
    const shouldIncludeAudio = req.includeAudio !== void 0 ? Boolean(req.includeAudio) : videoSpec.includeAudio;
    const [beatLeadSec, vocalLeadSec, srcLeadSec, extraTracksWithLead] = shouldIncludeAudio ? await Promise.all([
      !mainAudioMuted && useSeparatedAudio && !isBeatMuted && extBeat ? measureAudioLead2(extBeat.filePath) : !mainAudioMuted && useSeparatedAudio && !isBeatMuted && hasInst ? measureAudioLead2(req.instrumentalPath) : Promise.resolve(0),
      !mainAudioMuted && useSeparatedAudio && hasVocal && !req.isVocalMuted && vocalGain > 1e-3 ? measureAudioLead2(req.vocalsPath) : Promise.resolve(0),
      !mainAudioMuted && !useSeparatedAudio && videoHasAudio ? measureAudioLead2(req.videoPath) : Promise.resolve(0),
      validExtraAudioTracks.length > 0 ? Promise.all(
        validExtraAudioTracks.map(async (t2) => ({
          ...t2,
          leadSec: await measureAudioLead2(t2.filePath || t2.path)
        }))
      ) : Promise.resolve([])
    ]) : [0, 0, 0, []];
    let nextInputIdx = skiaPlan ? skiaPlan.nextInputIdx : videoSpec.nextInputIdx;
    const inputArgs = [...skiaPlan ? skiaPlan.videoInputArgs : videoSpec.videoInputArgs];
    let filterComplex = skiaPlan ? skiaPlan.videoFilterBase : videoSpec.videoFilterBase;
    let currentVideoLabel = "[vbase]";
    let audioMap = null;
    if (shouldIncludeAudio) {
      const audioGraph = buildProAudioGraph2({
        inputs: {
          instrumentalPath: hasInst ? req.instrumentalPath : null,
          vocalsPath: hasVocal ? req.vocalsPath : null,
          videoAudioPath: videoHasAudio ? req.videoPath : null,
          isBeatMuted,
          isVocalMuted: Boolean(req.isVocalMuted),
          useBg: Boolean(!isUsingMainVisual),
          useSourceAudio0: isUsingMainVisual && videoHasAudio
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
        startInputIdx: nextInputIdx
      });
      nextInputIdx = audioGraph.nextInputIdx;
      if (audioGraph.audioOutLabel) {
        let finalAudioGraph = audioGraph.audioFilterGraph;
        let finalAudioLabel = audioGraph.audioOutLabel;
        const loudSpec = resolveLoudnessSpec(
          req.loudnessPreset || "off",
          req.loudnessI,
          req.loudnessTP,
          req.loudnessLRA
        );
        if (loudSpec.enabled) {
          ctx.onProgress(4, `Đang đo chuẩn âm lượng EBU R128 (${loudSpec.targetI} LUFS)...`);
          const pass1Inputs = audioGraph.audioInputArgs.length > 0 ? audioGraph.audioInputArgs : hasVisualVideo && visualSource ? ["-i", visualSource] : videoHasAudio && req.videoPath ? ["-i", req.videoPath] : [];
          const stats = await measureLoudnormPass1({
            audioInputArgs: pass1Inputs,
            audioFilterGraph: finalAudioGraph,
            audioOutLabel: finalAudioLabel,
            durationSec: totalDuration,
            targetI: loudSpec.targetI,
            targetTP: loudSpec.targetTP,
            targetLRA: loudSpec.targetLRA,
            registerProcess: ctx.registerProcess,
            jobId: req.jobId,
            cwd: safeCwd
          });
          if (stats) {
            finalAudioGraph = appendLoudnormPass2(
              finalAudioGraph,
              finalAudioLabel,
              stats,
              loudSpec.targetI,
              loudSpec.targetTP,
              loudSpec.targetLRA
            );
            finalAudioLabel = "[aout]";
          }
        }
        inputArgs.push(...audioGraph.audioInputArgs);
        if (finalAudioGraph) {
          filterComplex += `;${finalAudioGraph}`;
        }
        audioMap = finalAudioLabel;
      }
    }
    if (!skiaPlan?.skipFfmpegWatermarkLogo && decor.watermarkImagePath && fs142.existsSync(decor.watermarkImagePath) && req.subtitleStyle?.watermarkPosition !== "none") {
      const logoIdx = nextInputIdx++;
      inputArgs.push("-i", decor.watermarkImagePath);
      const logoH = Math.max(24, Math.round(targetH * 0.065 * ((decor.watermarkScalePct || 100) / 100)));
      const wmAlpha = Math.max(0.1, Math.min(1, (req.subtitleStyle?.watermarkOpacity ?? 75) / 100)).toFixed(2);
      const pos = req.subtitleStyle?.watermarkPosition || "top-right";
      const padX = Math.round(targetW * 0.03);
      const padY = Math.round(targetH * 0.03);
      const ovPos = pos === "top-left" ? `${padX}:${padY}` : pos === "bottom-right" ? `W-w-${padX}:H-h-${padY}` : `W-w-${padX}:${padY}`;
      const ovFormat = videoSpec.isAlpha ? "rgb" : "auto";
      filterComplex += `;[${logoIdx}:v]scale=-1:${logoH},format=rgba,colorchannelmixer=aa=${wmAlpha}[wmlogo];${currentVideoLabel}[wmlogo]overlay=${ovPos}:format=${ovFormat}[vwm]`;
      currentVideoLabel = "[vwm]";
    }
    if (decor.spectrumEnabled && !videoSpec.isAlpha && audioMap) {
      const specW = Math.round(targetW * 0.88);
      const specH = Math.max(36, Math.round((decor.spectrumHeightPx || 72) * (targetH / 540)));
      const specColor = (decor.spectrumColor || "#06B6D4").replace(/^#/, "0x");
      const specOpacity = Math.max(0.1, Math.min(1, (decor.spectrumOpacityPct ?? 75) / 100)).toFixed(2);
      const specX = Math.round(targetW * 0.06);
      const specY = Math.max(0, targetH - specH - Math.round((decor.spectrumOffsetY || 8) * (targetH / 540)));
      filterComplex += `;${audioMap}asplit=2[aout_enc][aout_spec];[aout_spec]showfreqs=s=${specW}x${specH}:mode=bar:fscale=log:colors=${specColor},format=rgba,colorkey=0x000000:0.08:0.08,colorchannelmixer=aa=${specOpacity}[specv];${currentVideoLabel}[specv]overlay=${specX}:${specY}:shortest=1[vspec]`;
      audioMap = "[aout_enc]";
      currentVideoLabel = "[vspec]";
    }
    if (forceFreeWatermark) {
      const wmFontCandidates = [
        path152.join(runtimeRoot, "public", "fonts", "BeVietnamPro-Bold.ttf"),
        path152.join(runtimeRoot, "public", "fonts", "Inter-Bold.ttf"),
        "C:\\Windows\\Fonts\\seguisb.ttf",
        "C:\\Windows\\Fonts\\segoeui.ttf",
        "C:\\Windows\\Fonts\\arial.ttf"
      ];
      const wmFont = wmFontCandidates.find((fp) => fp && fs142.existsSync(fp)) || "";
      const wmSize = Math.max(18, Math.round(targetH * 0.024));
      const padX = Math.max(18, Math.round(targetW * 0.02));
      const padY = Math.max(16, Math.round(targetH * 0.02));
      const fontArg = wmFont ? `fontfile='${escapeFfmpegFilterPath(wmFont)}':` : "";
      filterComplex += `;${currentVideoLabel}drawtext=${fontArg}text='KARAMAX FREE':fontsize=${wmSize}:fontcolor=white@0.82:box=1:boxcolor=black@0.45:boxborderw=8:x=w-tw-${padX}:y=h-th-${padY}[vfreewm]`;
      currentVideoLabel = "[vfreewm]";
    }
    filterComplex += `;${videoSpec.videoFinalizeFilter(currentVideoLabel)}`;
    let encoderUsed = videoSpec.encoderUsed;
    let rendererUsed = skiaPlan ? skiaPlan.cudaEnabled ? "skia_wysiwyg_cuda" : "skia_wysiwyg" : "libass";
    const buildFullArgs = (videoCodecArgs, overrideSpec = null) => {
      const useOverride = Boolean(overrideSpec && skiaPlan);
      const vInputArgs = useOverride ? [...overrideSpec.videoInputArgs, ...inputArgs.slice(skiaPlan.videoInputArgs.length)] : inputArgs;
      const vFilter = useOverride ? `${overrideSpec.videoFilterBase}${filterComplex.slice(skiaPlan.videoFilterBase.length)}` : filterComplex;
      const isCudaAttempt = Boolean(skiaPlan && (overrideSpec ? overrideSpec.useCuda : skiaPlan.primarySpec?.useCuda));
      const effCodecArgs = isCudaAttempt ? skiaPlan.stripPixFmtForCuda(videoCodecArgs) : videoCodecArgs;
      return [
        ...vInputArgs,
        "-filter_complex",
        vFilter,
        "-map",
        "[vout]",
        ...audioMap ? ["-map", audioMap, ...videoSpec.audioCodecArgs] : ["-an"],
        ...effCodecArgs,
        ...skiaPlan || Number(req.fps) > 0 ? ["-r", String(outFps)] : [],
        ...videoSpec.containerArgs,
        ...videoSpec.durationArgs,
        outFilePath
      ];
    };
    const runEncodeAttempt = (videoCodecArgs, overrideSpec = null) => skiaPlan ? skiaPlan.renderToFfmpeg({
      ffmpegArgs: buildFullArgs(videoCodecArgs, overrideSpec),
      cwd: safeCwd,
      registerProcess: ctx.registerProcess,
      onProgress: ctx.onProgress,
      jobId: req.jobId,
      graphSpec: overrideSpec || skiaPlan.primarySpec
    }) : runFfmpegEncode(
      buildFullArgs(videoCodecArgs),
      safeCwd,
      totalDuration,
      ctx.registerProcess,
      ctx.onProgress,
      req.jobId
    );
    ctx.onProgress(8, `Starting ${skiaPlan ? skiaPlan.cudaEnabled ? "WYSIWYG Skia CUDA" : "WYSIWYG Skia" : "FFmpeg"} render (${encoderUsed} · ${videoSpec.formatMode})...`);
    const attempts = [
      {
        codecArgs: videoSpec.preferredArgs,
        spec: skiaPlan?.primarySpec || null,
        encName: videoSpec.encoderUsed,
        rendName: rendererUsed,
        msg: null
      }
    ];
    if (skiaPlan?.cudaEnabled) {
      if (videoSpec.safeHwArgs) {
        attempts.push({
          codecArgs: videoSpec.safeHwArgs,
          spec: skiaPlan.primarySpec,
          encName: videoSpec.encoderUsed,
          rendName: "skia_wysiwyg_cuda",
          msg: `Retrying compatible hardware profile (${videoSpec.encoderUsed} · CUDA)...`
        });
      }
      attempts.push({
        codecArgs: videoSpec.preferredArgs,
        spec: skiaPlan.cpuFallbackSpec,
        encName: videoSpec.encoderUsed,
        rendName: "skia_wysiwyg",
        msg: `CUDA overlay fallback -> ${videoSpec.encoderUsed} CPU overlay...`
      });
      if (videoSpec.safeHwArgs) {
        attempts.push({
          codecArgs: videoSpec.safeHwArgs,
          spec: skiaPlan.cpuFallbackSpec,
          encName: videoSpec.encoderUsed,
          rendName: "skia_wysiwyg",
          msg: `Compatible hardware profile fallback (${videoSpec.encoderUsed})...`
        });
      }
      if (videoSpec.fallbackArgs) {
        const fbName = videoSpec.fallbackEncoder || "libx264";
        attempts.push({
          codecArgs: videoSpec.fallbackArgs,
          spec: skiaPlan.cpuFallbackSpec,
          encName: fbName,
          rendName: "skia_wysiwyg",
          msg: `Hardware encoder failed, falling back to CPU ${fbName}...`
        });
      }
    } else {
      if (videoSpec.safeHwArgs) {
        attempts.push({
          codecArgs: videoSpec.safeHwArgs,
          spec: skiaPlan?.cpuFallbackSpec || null,
          encName: videoSpec.encoderUsed,
          rendName: rendererUsed,
          msg: `Retrying compatible hardware profile (${videoSpec.encoderUsed})...`
        });
      }
      if (videoSpec.fallbackArgs) {
        const fbName = videoSpec.fallbackEncoder || "libx264";
        attempts.push({
          codecArgs: videoSpec.fallbackArgs,
          spec: skiaPlan?.cpuFallbackSpec || null,
          encName: fbName,
          rendName: rendererUsed,
          msg: `Hardware encoder failed, falling back to CPU ${fbName}...`
        });
      }
    }
    let lastEncodeErr = null;
    for (let i = 0; i < attempts.length; i++) {
      const att = attempts[i];
      if (att.msg) ctx.onProgress(10, att.msg);
      encoderUsed = att.encName;
      rendererUsed = att.rendName;
      try {
        await runEncodeAttempt(att.codecArgs, att.spec);
        lastEncodeErr = null;
        break;
      } catch (err) {
        lastEncodeErr = err;
        if (i + 1 < attempts.length) {
          console.warn(`[Export] Attempt ${i + 1} (${att.encName} / ${att.rendName}) failed: ${err?.message || err}`);
        }
      }
    }
    if (lastEncodeErr) throw lastEncodeErr;
    ctx.onProgress(100, "Render complete!");
    return {
      success: true,
      outputPath: outFilePath,
      fileName,
      encoderUsed,
      formatMode: videoSpec.formatMode,
      rendererUsed
    };
  } finally {
    try {
      if (assPath && fs142.existsSync(assPath)) fs142.unlinkSync(assPath);
    } catch {
    }
    if (stagedFontsDir) {
      try {
        fs142.rmSync(stagedFontsDir, { recursive: true, force: true });
      } catch {
      }
    }
  }
}

// server/local/routes/export.mjs
import { getAdobePluginStatus, installAdobePlugin, notifyFrameServerInvalidate } from "./nle/adobeBridge.mjs";
import { exportProjectToCapCut, getCapCutStatus, openCapCutDesktop } from "./nle/capcutExporter.mjs";
import { readKmxFile, writeKmxFile } from "./nle/kmxFormat.mjs";
import { spawn as spawn7 } from "child_process";
import { Router as Router22 } from "express";
import fs162 from "fs";
import path17 from "path";
function createExportRouter(ctx) {
  const router = Router22();
  router.get("/api/subtitles/karamax-status", (_req, res) => {
    const install = findKaramaxInstallation();
    return res.json({
      ok: true,
      installed: Boolean(install),
      version: install?.version || null,
      installDir: install?.installDir || null,
      hasKaramaxl: Boolean(install?.karamaxlPath),
      hasSayaSub: Boolean(install?.sayaSubPath)
    });
  });
  router.post("/api/subtitles/open-in-karamax", (req, res) => {
    try {
      const targetPath = String(req.body?.filePath || "").trim();
      if (!targetPath || !fs162.existsSync(targetPath)) {
        return res.status(400).json({ success: false, error: "Không tìm thấy tệp phụ đề cần mở." });
      }
      const install = findKaramaxInstallation();
      if (!install?.sayaSubPath) {
        return res.status(404).json({
          success: false,
          error: ctx.sayaSubNotFoundError
        });
      }
      const child = spawn7(install.sayaSubPath, [targetPath], {
        cwd: install.installDir,
        detached: true,
        stdio: "ignore"
      });
      child.unref();
      return res.json({ success: true, filePath: targetPath, sayaSubPath: install.sayaSubPath });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/subtitles/import", async (req, res) => {
    try {
      const { filePath, content, ext } = req.body || {};
      let raw = typeof content === "string" ? content : "";
      let resolvedExt = String(ext || (filePath ? path17.extname(String(filePath)) : ".lrc") || ".lrc").toLowerCase();
      if (resolvedExt === ".kmx") {
        if (!filePath || !fs162.existsSync(String(filePath))) {
          return res.status(400).json({ success: false, error: "Không tìm thấy tệp .kmx." });
        }
        const kmxDoc = readKmxFile(String(filePath));
        return res.json({
          success: true,
          lines: kmxDoc.lyricsLines,
          count: kmxDoc.lyricsLines.length,
          style: kmxDoc.style,
          meta: kmxDoc.meta,
          format: "kmx"
        });
      }
      if (resolvedExt === ".kax") {
        if (!filePath || !fs162.existsSync(String(filePath))) {
          return res.status(400).json({ success: false, error: "Không tìm thấy tệp .kax." });
        }
        const lines2 = await importKaxFile(String(filePath));
        return res.json({ success: true, lines: lines2, count: lines2.length, format: "kax" });
      }
      if (!raw && filePath && fs162.existsSync(String(filePath))) {
        raw = fs162.readFileSync(String(filePath), "utf8");
        resolvedExt = (path17.extname(String(filePath)) || ".lrc").toLowerCase();
      }
      if (!raw) {
        return res.status(400).json({ success: false, error: "No subtitle content provided" });
      }
      if (resolvedExt === ".kas") {
        const lines2 = parseKaramaxKasContent(raw);
        return res.json({ success: true, lines: lines2, count: lines2.length, format: "kas" });
      }
      const lines = normalizeLyricsTimestamps(splitLongLyricLines(parseImportedSubtitleContent(raw, resolvedExt), 7));
      return res.json({ success: true, lines, count: lines.length });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/batch/read-lyric-file", async (req, res) => {
    try {
      const filePath = String(req.body?.filePath || "").trim();
      if (!filePath || !fs162.existsSync(filePath)) {
        return res.status(400).json({ ok: false, error: "Không tìm thấy tệp lời." });
      }
      const ext = (path17.extname(filePath) || ".txt").toLowerCase();
      if (ext === ".kmx") {
        const kmxDoc = readKmxFile(filePath);
        const lines2 = Array.isArray(kmxDoc.lyricsLines) ? kmxDoc.lyricsLines : [];
        const rawText2 = lines2.map((l) => l.text || "").filter(Boolean).join("\n");
        return res.json({
          ok: true,
          ext,
          rawText: rawText2,
          hasTiming: lines2.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)),
          lines: lines2,
          style: kmxDoc.style || null
        });
      }
      if (ext === ".kax") {
        const lines2 = await importKaxFile(filePath);
        const rawText2 = lines2.map((l) => l.text || "").filter(Boolean).join("\n");
        return res.json({
          ok: true,
          ext,
          rawText: rawText2,
          hasTiming: lines2.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)),
          lines: lines2,
          style: null
        });
      }
      const raw = fs162.readFileSync(filePath, "utf8");
      if (ext === ".txt") {
        return res.json({ ok: true, ext, rawText: raw, hasTiming: false, lines: [], style: null });
      }
      if (ext === ".kas") {
        const lines2 = parseKaramaxKasContent(raw);
        const rawText2 = lines2.map((l) => l.text || "").filter(Boolean).join("\n");
        return res.json({
          ok: true,
          ext,
          rawText: rawText2,
          hasTiming: lines2.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime)),
          lines: lines2,
          style: null
        });
      }
      const parsed = normalizeLyricsTimestamps(splitLongLyricLines(parseImportedSubtitleContent(raw, ext), 7));
      const hasTiming = parsed.some((l) => l.hasTiming !== false && Number(l.endTime) > Number(l.startTime));
      const rawText = parsed.length > 0 ? parsed.map((l) => l.text || "").filter(Boolean).join("\n") : raw;
      return res.json({ ok: true, ext, rawText, hasTiming, lines: hasTiming ? parsed : [], style: null });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/subtitles/export", async (req, res) => {
    try {
      const {
        filePath,
        savePath,
        format = "ass",
        lines = [],
        subtitleStyle,
        style,
        songTitle = "",
        syncOffsetMs = 0,
        durationSec = 0,
        width = 1920,
        height = 1080,
        fps = 60,
        media = {},
        mediaFilePath = null
      } = req.body || {};
      if (ctx.licenseGuard) {
        const gate = ctx.licenseGuard.evaluateOutputGate({
          action: "export_adobe",
          subtitleStyle: subtitleStyle || style || {},
          mediaKeys: {
            projectId: req.body?.projectId || "",
            vocalsPath: media?.vocalsPath || "",
            videoPath: mediaFilePath || media?.videoPath || "",
            songTitle
          }
        });
        if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      }
      const targetPath = String(filePath || savePath || "").trim();
      const resolvedStyle = subtitleStyle || style || {};
      const shiftedLines = normalizeLyricsTimestamps(lines, Number(syncOffsetMs || 0) / 1e3);
      const extFromPath = targetPath ? path17.extname(targetPath).replace(/^\./, "").toLowerCase() : "";
      const lowerFmt = String(format || extFromPath || "ass").toLowerCase().replace(/^\./, "");
      if (lowerFmt === "kmx") {
        if (!targetPath) {
          return res.status(400).json({ success: false, error: "Thiếu đường dẫn lưu tệp .kmx." });
        }
        const kmxResult = writeKmxFile(targetPath, {
          lines: shiftedLines,
          subtitleStyle: resolvedStyle,
          songTitle,
          width: Number(width) || 1920,
          height: Number(height) || 1080,
          fps: Number(fps) || 60,
          durationSec: Number(durationSec) || 0,
          syncOffsetMs: 0,
          media: {
            ...media && typeof media === "object" ? media : {},
            ...mediaFilePath ? { videoPath: String(mediaFilePath) } : {}
          }
        });
        notifyFrameServerInvalidate(kmxResult.kmxPath);
        return res.json({
          success: true,
          filePath: kmxResult.kmxPath,
          sizeBytes: kmxResult.sizeBytes,
          format: "kmx"
        });
      }
      if (lowerFmt === "kax") {
        if (!targetPath) {
          return res.status(400).json({ success: false, error: "Thiếu đường dẫn lưu tệp .kax." });
        }
        const result = await exportKaxFile(targetPath, shiftedLines, resolvedStyle, {
          durationSec: Number(durationSec) || 0,
          mediaFilePath: mediaFilePath ? String(mediaFilePath) : null,
          songTitle
        });
        return res.json({
          success: true,
          filePath: result.kaxPath,
          format: "kax",
          karamaxVersion: result.karamaxVersion,
          hasSayaSub: Boolean(result.sayaSubPath),
          warning: result.warning || null
        });
      }
      let text = "";
      if (lowerFmt === "kas") {
        text = generateKaramaxKasContent(shiftedLines, resolvedStyle, {
          durationSec: Number(durationSec) || 0,
          mediaFilePath: mediaFilePath ? String(mediaFilePath) : null,
          songTitle
        });
      } else if (lowerFmt === "lrc") {
        text = generateLrcContent(shiftedLines, songTitle);
      } else if (lowerFmt === "srt") {
        text = generateSrtContent(shiftedLines);
      } else {
        text = generateAssContent(shiftedLines, { ...resolvedStyle, songTitle });
      }
      if (targetPath) {
        fs162.mkdirSync(path17.dirname(targetPath), { recursive: true });
        fs162.writeFileSync(targetPath, text, "utf8");
      }
      return res.json({ success: true, filePath: targetPath || null, format: lowerFmt, content: text });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/export/progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId && ctx.jobProgressMap.has(jobId)) {
      const st = ctx.jobProgressMap.get(jobId);
      return res.json({ progress: st.renderProgress, message: st.renderMsg });
    }
    return res.json(ctx.getGlobalRender());
  });
  router.post("/api/export/render", async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const rawBody = req.body || {};
    let renderBody = rawBody;
    if (ctx.licenseGuard) {
      const isBatchExport = Boolean(rawBody.isBatch);
      const gate = ctx.licenseGuard.evaluateOutputGate({
        action: isBatchExport ? "export_batch" : "export_video",
        project: {
          id: rawBody.projectId || "",
          proMeta: rawBody.proMeta || rawBody.subtitleStyle?.proMeta || {}
        },
        subtitleStyle: rawBody.subtitleStyle || {},
        exportConfig: {
          resolution: rawBody.resolution || "1080p",
          customWidth: rawBody.customWidth,
          customHeight: rawBody.customHeight,
          fps: rawBody.fps,
          formatMode: rawBody.formatMode || rawBody.format || "mp4_h264",
          forceKaramaxFreeWatermark: Boolean(rawBody.forceKaramaxFreeWatermark)
        },
        allowFreeWatermark: Boolean(rawBody.forceKaramaxFreeWatermark),
        mediaKeys: {
          projectId: rawBody.projectId || "",
          vocalsPath: rawBody.vocalsPath || "",
          videoPath: rawBody.videoPath || "",
          songTitle: rawBody.songTitle || ""
        }
      });
      if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
      if (gate.forceWatermark) {
        renderBody = {
          ...rawBody,
          resolution: "1080p Full HD (1920 x 1080)",
          customWidth: 0,
          customHeight: 0,
          fps: Math.min(30, Number(rawBody.fps) || 30),
          formatMode: "mp4_h264",
          forceKaramaxFreeWatermark: true
        };
      }
    }
    const jobId = renderBody?.jobId ? String(renderBody.jobId) : void 0;
    ctx.updateJobProgress(jobId, { renderProgress: 3, renderMsg: "Waiting for render slot..." });
    await ctx.renderSemaphore.acquire(jobId || null, 5);
    try {
      const cfg = ctx.loadConfig();
      const result = await renderKaraokeVideo(renderBody, {
        projectRoot: ctx.unpackedRoot || ctx.projectRoot,
        tempDir: ctx.tempDir,
        defaultExportDir: cfg.exportDir || ctx.defaultExportDir,
        hwProfile: ctx.hwProfile,
        resolveFontFiles: (family) => ctx.fontLibrary.resolveFontFilesForFamily(family),
        registerProcess: ctx.registerSubprocess,
        onProgress: (percent, message) => {
          ctx.updateJobProgress(jobId, { renderProgress: percent, renderMsg: message });
        }
      });
      return res.json({
        ...result,
        videoUrl: `/api/media/stream?path=${encodeURIComponent(result.outputPath)}`
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      ctx.renderSemaphore.release();
    }
  });
  router.post("/api/export/audio", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    try {
      const cfg = ctx.loadConfig();
      const result = await exportSeparatedAudio(req.body || {}, {
        defaultExportDir: cfg.exportDir || ctx.defaultExportDir,
        hwProfile: ctx.hwProfile,
        registerProcess: ctx.registerSubprocess
      });
      return res.json(result);
    } catch (err) {
      return res.status(400).json({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
  router.get("/api/nle/adobe-plugin-status", (_req, res) => {
    try {
      return res.json(getAdobePluginStatus(ctx.unpackedRoot || ctx.projectRoot));
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/nle/install-adobe-plugin", (_req, res) => {
    try {
      const result = installAdobePlugin(ctx.unpackedRoot || ctx.projectRoot);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.get("/api/nle/capcut-status", (_req, res) => {
    try {
      return res.json(getCapCutStatus());
    } catch (err) {
      return res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/nle/open-capcut", (_req, res) => {
    try {
      return res.json(openCapCutDesktop());
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/nle/export-capcut", async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    if (ctx.licenseGuard) {
      const b = req.body || {};
      const gate = ctx.licenseGuard.evaluateOutputGate({
        action: "export_capcut",
        subtitleStyle: b.subtitleStyle || {},
        mediaKeys: {
          projectId: b.projectId || "",
          vocalsPath: b.vocalsPath || "",
          videoPath: b.videoPath || "",
          songTitle: b.songTitle || b.projectName || ""
        }
      });
      if (!ctx.licenseGuard.enforceOutputGate(res, gate)) return;
    }
    const jobId = req.body?.jobId ? String(req.body.jobId) : void 0;
    ctx.updateJobProgress(jobId, { renderProgress: 3, renderMsg: "Đang chờ hàng đợi xuất CapCut..." });
    await ctx.renderSemaphore.acquire(jobId || null, 5);
    try {
      const result = await exportProjectToCapCut(req.body || {}, {
        projectRoot: ctx.unpackedRoot || ctx.projectRoot,
        tempDir: ctx.tempDir,
        hwProfile: ctx.hwProfile,
        resolveFontFiles: (family) => ctx.fontLibrary.resolveFontFilesForFamily(family),
        registerProcess: ctx.registerSubprocess,
        onProgress: (percent, message) => {
          ctx.updateJobProgress(jobId, { renderProgress: percent, renderMsg: message });
        }
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      ctx.renderSemaphore.release();
    }
  });
  return router;
}

// server/local/routes/aiLocal.mjs
import { verifyElevenLabsApiKey } from "./parallelPipeline.mjs";
import { spawn as spawn43 } from "child_process";
import { Router as Router6 } from "express";
import fs73 from "fs";
import path82 from "path";
function createAiLocalRouter(ctx) {
  const router = Router6();
  router.get("/api/ai/separate-progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId && ctx.jobProgressMap.has(jobId)) {
      const st = ctx.jobProgressMap.get(jobId);
      return res.json({ progress: st.separateProgress, message: st.separateMsg });
    }
    return res.json(ctx.getGlobalSeparate());
  });
  router.post("/api/ai/separate", async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const { audioPath, videoPath, jobId, chainLyrics = true } = req.body || {};
    let targetAudio = audioPath ? String(audioPath) : "";
    if ((!targetAudio || !fs73.existsSync(targetAudio)) && videoPath && fs73.existsSync(String(videoPath))) {
      const fallbackWav = path82.join(ctx.tempDir, `audio_source_${Date.now()}_${Math.floor(Math.random() * 9999)}.wav`);
      try {
        targetAudio = await extractAudioWav(String(videoPath), fallbackWav);
      } catch (err) {
        return res.status(500).json({ error: `Failed to extract audio: ${err instanceof Error ? err.message : String(err)}` });
      }
    }
    if (!targetAudio || !fs73.existsSync(targetAudio)) {
      return res.status(400).json({ error: `Source audio file not found: ${targetAudio}` });
    }
    ctx.updateJobProgress(jobId, { separateProgress: 3, separateMsg: "Waiting for AI GPU slot..." });
    const sepPriority = req.body?.isBatch ? -5 : 0;
    await ctx.aiSemaphore.acquire(jobId || null, sepPriority);
    let released = false;
    const releaseAi = (handoff) => {
      if (released) return;
      released = true;
      if (handoff && jobId && chainLyrics !== false) {
        ctx.aiSemaphore.releaseWithHandoff(jobId, 6e3);
      } else {
        ctx.aiSemaphore.release();
      }
    };
    const sourceSessionRef = ctx.acquireActiveSession(targetAudio);
    let outputSessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const runtimeRoot = ctx.unpackedRoot || ctx.projectRoot;
      const safeCwd = ctx.safeCwd || runtimeRoot;
      const pyBin = resolvePythonBinary(runtimeRoot, cfg.pythonBinOverride);
      const pyScript = path82.join(runtimeRoot, "python_worker", "separate.py");
      const sessionId = `session_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      outputSessionRef = ctx.acquireActiveSession(sessionId);
      const sessionDir = path82.join(ctx.tempDir, sessionId);
      fs73.mkdirSync(sessionDir, { recursive: true });
      const enableDryVocal = req.body?.enableDryVocal !== void 0 ? Boolean(req.body.enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = req.body?.vocalEngine || cfg.vocalEngine || "auto";
      const effectiveStemFormat = ctx.normalizeStemFormat(req.body?.stemFormat ?? cfg.stemFormat);
      ctx.updateJobProgress(jobId, {
        separateProgress: 6,
        separateMsg: effectiveVocalEngine === "mdx" ? "Initializing UVR-MDX-NET ONNX..." : "Initializing Mel-Band RoFormer / UVR..."
      });
      const sepCliArgs = [targetAudio, sessionDir, "--vocal-engine", effectiveVocalEngine];
      if (!enableDryVocal) sepCliArgs.push("--no-dry-vocal");
      if (effectiveStemFormat === "flac") sepCliArgs.push("--stem-format", "flac");
      const sepArgs = [pyScript, ...sepCliArgs];
      const result = await ctx.runPythonStageWithFallback({
        method: "separate",
        cliArgs: sepCliArgs,
        jobId,
        timeoutMs: 9e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          separateProgress: pct,
          separateMsg: msg || "Separating beat & vocals..."
        }),
        mapDaemonResult: (parsed) => {
          const inst = String(parsed.instrumental || "");
          const voc = String(parsed.vocals || "");
          if (!inst || !fs73.existsSync(inst)) {
            throw new Error("Daemon separation missing instrumental output");
          }
          return {
            instrumental: inst,
            vocals: voc,
            vocalsDry: parsed.vocalsDry ? String(parsed.vocalsDry) : void 0,
            engine: String(parsed.engine || "uvr_mdx_net_inst_hq_3"),
            dryEngine: parsed.dryEngine ? String(parsed.dryEngine) : void 0
          };
        },
        fallbackSpawn: () => new Promise((resolve, reject) => {
          const proc = ctx.registerSubprocess(
            spawn43(pyBin, sepArgs, {
              cwd: safeCwd,
              env: buildPythonWorkerEnv(runtimeRoot),
              windowsHide: true
            }),
            jobId
          );
          let stderrBuf = "";
          let stdoutCarry = "";
          let finalPayload = null;
          proc.stdout?.on("data", (chunk) => {
            stdoutCarry += chunk.toString();
            const lines = stdoutCarry.split(/\r?\n/);
            stdoutCarry = lines.pop() || "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const parsed = JSON.parse(trimmed);
                if (typeof parsed.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    separateProgress: parsed.progress,
                    separateMsg: parsed.message || "Separating beat & vocals..."
                  });
                } else if (parsed.status === "success") {
                  finalPayload = {
                    instrumental: parsed.instrumental,
                    vocals: parsed.vocals,
                    vocalsDry: parsed.vocalsDry,
                    engine: parsed.engine || "uvr_mdx_net_inst_hq_3",
                    dryEngine: parsed.dryEngine
                  };
                } else if (parsed.status === "error") {
                  reject(new Error(parsed.error || "Separation worker failed"));
                }
              } catch {
              }
            }
          });
          proc.stderr?.on("data", (d) => {
            stderrBuf = (stderrBuf + d.toString()).slice(-1500);
          });
          proc.on("error", reject);
          proc.on("close", (code) => {
            if (finalPayload && fs73.existsSync(finalPayload.instrumental)) {
              resolve(finalPayload);
            } else {
              reject(
                new Error(
                  `Separation worker exited (${code}): ${ctx.redactSecretText(stderrBuf, ctx.getCachedGeminiApiKey()).slice(-400)}`
                )
              );
            }
          });
        })
      });
      releaseAi(true);
      if (result.vocalsDry && fs73.existsSync(result.vocalsDry)) {
        try {
          fs73.writeFileSync(
            path82.join(path82.dirname(result.vocalsDry), "vocals_dry.meta.json"),
            JSON.stringify({ engine: result.dryEngine || result.engine || effectiveVocalEngine }),
            "utf8"
          );
        } catch {
        }
      }
      ctx.updateJobProgress(jobId, { separateProgress: 100, separateMsg: "Beat separation complete!" });
      const instPeaks = extractWavPeaks(result.instrumental, 300);
      const vocalPeaks = extractWavPeaks(result.vocals, 300);
      const hasDry = Boolean(result.vocalsDry && fs73.existsSync(result.vocalsDry));
      return res.json({
        success: true,
        instrumentalPath: result.instrumental,
        vocalsPath: result.vocals,
        vocalsDryPath: hasDry ? result.vocalsDry : null,
        instrumentalUrl: `/temp/${sessionId}/${path82.basename(result.instrumental)}`,
        vocalsUrl: `/temp/${sessionId}/${path82.basename(result.vocals)}`,
        vocalsDryUrl: hasDry ? `/temp/${sessionId}/${path82.basename(result.vocalsDry)}` : null,
        instrumentalWaveform: instPeaks,
        vocalsWaveform: vocalPeaks,
        engine: result.engine,
        dryEngine: result.dryEngine || null
      });
    } catch (err) {
      releaseAi(false);
      return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(outputSessionRef);
      ctx.releaseActiveSession(sourceSessionRef);
    }
  });
  router.get("/api/ai/lyrics-progress", (req, res) => {
    const jobId = String(req.query.jobId || "");
    if (jobId && ctx.jobProgressMap.has(jobId)) {
      const st = ctx.jobProgressMap.get(jobId);
      return res.json({ progress: st.lyricsProgress, message: st.lyricsMsg });
    }
    return res.json(ctx.getGlobalLyrics());
  });
  router.post("/api/ai/verify-gemini-key", async (req, res) => {
    const cfg = ctx.loadConfig();
    const apiKey = ctx.resolveEffectiveGeminiKey(req.body?.apiKey, cfg.geminiApiKey);
    try {
      const model = resolveActiveGeminiModel(String(req.body?.model || cfg.geminiModel || "gemini-flash-latest"));
      const result = await verifyGeminiApiKey(apiKey, model);
      return res.json(result);
    } catch (err) {
      return res.status(500).json({
        ok: false,
        message: ctx.redactSecretText(err instanceof Error ? err.message : String(err), apiKey)
      });
    }
  });
  router.post("/api/ai/verify-elevenlabs-key", async (req, res) => {
    const cfg = ctx.loadConfig();
    const apiKey = ctx.resolveEffectiveElevenLabsKey(req.body?.apiKey, cfg.elevenLabsApiKey);
    try {
      const result = await verifyElevenLabsApiKey(apiKey);
      return res.json({
        ...result,
        message: ctx.redactSecretText(result?.message || "", apiKey)
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        message: ctx.redactSecretText(err instanceof Error ? err.message : String(err), apiKey)
      });
    }
  });
  router.post("/api/ai/prefetch-cancel", (req, res) => {
    const id = String(req.body?.prefetchId || "");
    const cancelled = id ? ctx.prefetchManager.cancel(id) : false;
    return res.json({ success: true, cancelled });
  });
  return router;
}

// server/local/cloudAlignClient.mjs
import { spawn as spawn8 } from "child_process";
import crypto6 from "crypto";
import { Router as Router7 } from "express";
import fs19 from "fs";
import path21 from "path";
import { inferCloudAsrLanguageCode, resolveElevenLabsModel as resolveElevenLabsModel2, transcribeWithElevenLabsScribe } from "./parallelPipeline.mjs";
var MAX_CLOUD_AUDIO_BYTES = 11 * 1024 * 1024;
function compressAudioToMp3Base64(audioPath, tempDir, { startTime = null, endTime = null, registerProcess = null, jobId = null } = {}) {
  return new Promise((resolve, reject) => {
    if (!audioPath || !fs19.existsSync(audioPath)) {
      return reject(new Error(`Không tìm thấy tệp âm thanh vocal: ${audioPath || "(trống)"}`));
    }
    const ffmpegBin = ensureFfmpegPath() || "ffmpeg";
    const outPath = path21.join(tempDir, `cloud_vocal_${Date.now()}_${crypto6.randomBytes(4).toString("hex")}.mp3`);
    const args = ["-y", "-hide_banner", "-loglevel", "error"];
    const hasWindow = Number.isFinite(Number(startTime)) && Number.isFinite(Number(endTime)) && Number(endTime) > Number(startTime) + 0.1;
    if (hasWindow) {
      const clipStart = Math.max(0, Number(startTime) - 0.5);
      const clipDur = Math.max(0.5, Number(endTime) - clipStart + 0.5);
      args.push("-ss", clipStart.toFixed(3), "-t", clipDur.toFixed(3));
    }
    args.push("-i", audioPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", "-f", "mp3", outPath);
    let errTail = "";
    const child = spawn8(ffmpegBin, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    const proc = typeof registerProcess === "function" ? registerProcess(child, jobId) : child;
    proc.stderr?.on("data", (chunk) => {
      errTail = (errTail + chunk.toString("utf8")).slice(-800);
    });
    proc.on("error", (err) => {
      try {
        if (fs19.existsSync(outPath)) fs19.unlinkSync(outPath);
      } catch {
      }
      reject(err);
    });
    proc.on("close", (code) => {
      try {
        if (code !== 0 || !fs19.existsSync(outPath)) {
          throw new Error(`Nén vocal MP3 thất bại (FFmpeg exit ${code}): ${errTail.slice(-260)}`);
        }
        const buf = fs19.readFileSync(outPath);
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
        try {
          if (fs19.existsSync(outPath)) fs19.unlinkSync(outPath);
        } catch {
        }
      }
    });
  });
}
async function callCloudJson(ctx, endpoint, payload, { timeoutMs = 42e4 } = {}) {
  const accountStore = ctx?.accountStore;
  const baseUrl = accountStore ? accountStore.getCloudApiUrl() : String(process.env.KARASTUDIO_CLOUD_API_URL || ctx?.loadConfig?.()?.cloudApiUrl || "").trim().replace(/\/+$/, "");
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
    const msg = isAbort ? "Quá thời gian chờ xử lý AI trên máy chủ Karamax." : `Không kết nối được máy chủ Karamax Cloud (${baseUrl}): ${err?.message || err}`;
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
function createCloudAlignRouter(ctx) {
  const router = Router7();
  router.post("/api/ai/prefetch-start", (_req, res) => {
    return res.json({ success: true, prefetchId: null, cloudMode: true });
  });
  router.post(["/api/ai/lyrics-align", "/api/ai/gemini-lyrics"], async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const body = req.body || {};
    const jobId = body.jobId ? String(body.jobId) : void 0;
    const targetAudio = String(body.vocalsPath || body.audioPath || "").trim();
    if (!targetAudio || !fs19.existsSync(targetAudio)) {
      return res.status(400).json({ success: false, error: `Không tìm thấy file vocal: ${targetAudio}` });
    }
    const cfg = ctx.loadConfig();
    const customLyricsText = sanitizeHomoglyphsAndUnicode(String(body.customLyricsText || ""));
    const songHint = String(body.videoTitle || body.fileName || body.songTitle || path21.basename(targetAudio)).normalize("NFC").replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "").trim();
    const effectiveKtvLeadMs = body.ktvLeadMs !== void 0 && Number.isFinite(Number(body.ktvLeadMs)) ? Number(body.ktvLeadMs) : cfg.ktvLeadMs ?? 15;
    const useEleven = body.useElevenLabsScribe !== void 0 ? Boolean(body.useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
    const useGemini = useEleven ? false : body.useGeminiAudio !== void 0 ? Boolean(body.useGeminiAudio) : Boolean(cfg.useGeminiAudio);
    const geminiMode = String(body.geminiMode || cfg.geminiMode || "rescue");
    const elevenKey = ctx.resolveEffectiveElevenLabsKey(body.elevenLabsApiKey, cfg.elevenLabsApiKey);
    const geminiKey = ctx.resolveEffectiveGeminiKey(body.geminiApiKey, cfg.geminiApiKey);
    const reqSecrets = [elevenKey, geminiKey].filter(Boolean);
    const sessionRef = ctx.acquireActiveSession(targetAudio);
    ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
    const t0 = Date.now();
    try {
      let byokLines = null;
      let byokLabel = "";
      if (useEleven && elevenKey) {
        ctx.updateJobProgress(jobId, { lyricsProgress: 18, lyricsMsg: "BYOK: Đang chạy ElevenLabs Scribe bằng khóa của bạn..." });
        const inferredLang = inferCloudAsrLanguageCode(songHint, `${customLyricsText} ${body.mashupTitlesText || ""}`);
        const elRes = await transcribeWithElevenLabsScribe({
          audioPath: targetAudio,
          apiKey: elevenKey,
          model: resolveElevenLabsModel2(body.elevenLabsModel || cfg.elevenLabsModel || "scribe_v2"),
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
        }, { timeoutMs: 6e4 });
        const finalLines = ppRes.ok && Array.isArray(ppRes.data?.lyricsLines) && ppRes.data.lyricsLines.length > 0 ? ppRes.data.lyricsLines : normalizeLyricsTimestamps(splitLongLyricLines(byokLines, 7));
        ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Hoàn tất canh lời BYOK + Karamax Cloud!" });
        return res.json({
          success: true,
          ok: true,
          cloudMode: true,
          byok: true,
          engine: byokLabel,
          lines: finalLines,
          lyricsLines: finalLines,
          elapsedSeconds: ((Date.now() - t0) / 1e3).toFixed(1)
        });
      }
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
          fileName: body.fileName || path21.basename(targetAudio),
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
        elapsedSeconds: ((Date.now() - t0) / 1e3).toFixed(1)
      });
    } catch (err) {
      const safeErr = ctx.redactSecretText(err instanceof Error ? err.message : String(err), reqSecrets);
      return res.status(500).json({ success: false, ok: false, error: safeErr, message: safeErr });
    } finally {
      ctx.releaseExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
      ctx.releaseActiveSession(sessionRef);
    }
  });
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
        if (targetAudio && fs19.existsSync(targetAudio)) {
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
        }, { timeoutMs: 24e4 });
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
          elapsedSeconds: d.elapsedSeconds || ((Date.now() - t0) / 1e3).toFixed(1)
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

// shared/chordCleaner.mjs
var SINGLE_CHORD_BODY = "(?:[A-G](?:[#b♯♭])?(?:maj|min|dim|aug|sus|add|m|M)?(?:\\d{1,2})?(?:(?:[#b♯♭+\\-]\\d{1,2})|(?:sus\\d|add\\d|maj\\d|dim\\d?))*(?:\\s*/\\s*[A-G](?:[#b♯♭])?)?|N\\.?C\\.?)";
var INLINE_CHORD_TAG_RE = new RegExp(`\\[\\s*${SINGLE_CHORD_BODY}\\s*\\]`, "g");
var STANDALONE_CHORD_TOKEN_RE = new RegExp(`^${SINGLE_CHORD_BODY}$`);
var LEADING_SECTION_PREFIX_RE = /^\s*(?:\[\s*)?(?:đk|điệp\s*khúc|chorus|verse\s*\d*|pre[\s-]?chorus|bridge|rap|outro|intro|gian\s*tấu|giang\s*tấu|kết|tăng\s*tone|lên\s*tone)\s*(?:[:：\-]\s*)?(?:\]\s*)?/i;
var SECTION_HEADER_ONLY_RE = /^\s*(?:[\[(]?\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc|đoạn|lời|mở\s*đầu|kết|tăng\s*tone|lên\s*tone|tone\s*up|key\s*change|giang\s*tấu|gian\s*tấu|nhạc\s*dạo|guitar\s*solo|solo|dạo\s*nhạc)(?:\s*\d+)?\s*(?:[:：\-])?\s*[\])]?|\[\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc)(?:\s*\d+)?\s*[:：\-][^\]]+\])\s*$/i;
var GENIUS_RECOMMEND_HEADER_RE = /^\s*you\s+might\s+also\s+like\s*$/i;
var LEADING_VERSE_NUM_RE = /^\s*(?:\d{1,2}\.\s+|(?:\(\*\)|\*+)\s*)/;
var TRAILING_REPEAT_RE = /\s*(?:\(\s*(?:x\s*\d+|\d+\s*x|\d+\s*lần)\s*\)|\bx\s*\d+)\s*$/i;
function isPureChordLine(rawLine) {
  const withoutLabels = (rawLine || "").replace(LEADING_SECTION_PREFIX_RE, "").replace(INLINE_CHORD_TAG_RE, " ").replace(/[|/\-–—•·.,:()[\]]+/g, " ").trim();
  if (!withoutLabels) {
    return INLINE_CHORD_TAG_RE.test(rawLine) || SECTION_HEADER_ONLY_RE.test(rawLine);
  }
  const tokens = withoutLabels.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const allChords = tokens.every((tok) => STANDALONE_CHORD_TOKEN_RE.test(tok));
  if (!allChords) return false;
  if (tokens.length >= 2) return true;
  return /^[A-G][#b♯♭mM\d/]/.test(tokens[0]);
}
function stripChordNotationFromLine(rawLine) {
  if (!rawLine) return "";
  const trimmed = rawLine.replace(/\u00A0/g, " ").replace(/\uFFFD/g, "").trim();
  if (!trimmed) return "";
  if (SECTION_HEADER_ONLY_RE.test(trimmed)) return "";
  if (isPureChordLine(trimmed)) return "";
  let line = trimmed.replace(INLINE_CHORD_TAG_RE, " ").replace(LEADING_VERSE_NUM_RE, "").replace(TRAILING_REPEAT_RE, "");
  if (/^\s*(?:\[\s*)?(?:đk|điệp\s*khúc|chorus|verse\s*\d*|pre[\s-]?chorus|bridge|rap)\s*[:：]\s*(?:\]\s*)?/i.test(
    line
  )) {
    line = line.replace(
      /^\s*(?:\[\s*)?(?:đk|điệp\s*khúc|chorus|verse\s*\d*|pre[\s-]?chorus|bridge|rap)\s*[:：]\s*(?:\]\s*)?/i,
      ""
    );
  }
  line = line.replace(/\s+/g, " ").trim();
  if (!line || SECTION_HEADER_ONLY_RE.test(line) || isPureChordLine(line)) return "";
  return line;
}
function stripChordNotationFromText(rawText) {
  const rawLines = sanitizeHomoglyphsAndUnicode(String(rawText || "")).replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let skipGeniusAds = 0;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (GENIUS_RECOMMEND_HEADER_RE.test(trimmed)) {
      skipGeniusAds = 10;
      continue;
    }
    if (skipGeniusAds > 0) {
      if (!trimmed || SECTION_HEADER_ONLY_RE.test(trimmed)) {
        skipGeniusAds = 0;
        continue;
      }
      skipGeniusAds--;
      continue;
    }
    const cleaned = stripChordNotationFromLine(rawLine);
    if (cleaned) out.push(cleaned);
  }
  return out.join("\n");
}

// server/brain/alignerCommon.mjs
var CJK_SPLIT_RE2 = /([\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF])/g;
function normalizeVi(str) {
  if (!str) return "";
  return str.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/đ/g, "d").replace(CJK_SPLIT_RE2, " $1 ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
var EN_CONTRACTIONS = {
  wanna: "want",
  gonna: "going",
  gotta: "got",
  tryna: "trying",
  lemme: "let",
  gimme: "give",
  kinda: "kind",
  outta: "out",
  cuz: "because",
  cause: "because",
  cos: "because",
  aint: "isnt",
  ya: "you",
  em: "them"
};
function normalizeEnglishSingingToken(w) {
  if (!w) return "";
  const s = w.toLowerCase().replace(/['’]/g, "");
  if (EN_CONTRACTIONS[s]) return EN_CONTRACTIONS[s];
  if (s.length >= 4 && s.endsWith("in")) return `${s}g`;
  return s;
}
function normalizedLevenshteinSim(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  const maxLen = Math.max(m, n);
  if (maxLen === 0) return 1;
  if (Math.abs(m - n) > Math.ceil(maxLen * 0.55)) return 0;
  const dp = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return Math.max(0, 1 - dp[n] / maxLen);
}
var VI_ONSETS2 = [
  "ngh",
  "ng",
  "nh",
  "ch",
  "tr",
  "th",
  "ph",
  "kh",
  "gh",
  "gi",
  "qu",
  "b",
  "c",
  "d",
  "g",
  "h",
  "k",
  "l",
  "m",
  "n",
  "p",
  "r",
  "s",
  "t",
  "v",
  "x"
];
var ONSET_CONFUSABLES = {
  c: "k",
  q: "k",
  gh: "g",
  ngh: "ng",
  d: "z",
  gi: "z",
  r: "z",
  s: "x",
  tr: "ch"
};
function decomposeViSyllable(word) {
  const norm = normalizeVi(word).replace(/\s+/g, "");
  for (const onset of VI_ONSETS2) {
    if (norm.startsWith(onset) && norm.length > onset.length) {
      return { onset, rhyme: norm.slice(onset.length), norm };
    }
  }
  return { onset: "", rhyme: norm, norm };
}
function isViPhoneticCodaConfusion(r1, r2) {
  const splitRhyme = (r) => {
    let coda = "";
    let base = r;
    for (const c of ["ng", "nh", "ch", "m", "n", "p", "t", "c"]) {
      if (base.endsWith(c) && base.length > c.length) {
        coda = c;
        base = base.slice(0, -c.length);
        break;
      }
    }
    const codaClass = coda === "m" || coda === "n" || coda === "ng" || coda === "nh" ? "nasal" : coda === "p" || coda === "t" || coda === "c" || coda === "ch" ? "stop" : "open";
    const v = base[0] || "";
    const nucleus = v === "i" || v === "y" ? "I" : v === "e" ? "E" : v === "a" ? "A" : v === "o" ? "O" : v === "u" ? "U" : v;
    return { nucleus, codaClass };
  };
  const a = splitRhyme(r1);
  const b = splitRhyme(r2);
  return Boolean(a.nucleus && a.nucleus === b.nucleus && a.codaClass !== "open" && a.codaClass === b.codaClass);
}
function viSyllableSim(w1, w2) {
  const p1 = decomposeViSyllable(w1);
  const p2 = decomposeViSyllable(w2);
  if (!p1.norm || !p2.norm) return 0;
  if (p1.norm === p2.norm) return 1;
  const rhymeSim = normalizedLevenshteinSim(p1.rhyme, p2.rhyme);
  const o1 = ONSET_CONFUSABLES[p1.onset] || p1.onset;
  const o2 = ONSET_CONFUSABLES[p2.onset] || p2.onset;
  const onsetSim = p1.onset === p2.onset ? 1 : o1 === o2 ? 0.85 : normalizedLevenshteinSim(o1, o2);
  const codaBonus = isViPhoneticCodaConfusion(p1.rhyme, p2.rhyme) ? 0.18 : 0;
  return Number(Math.min(0.95, rhymeSim * 0.65 + onsetSim * 0.35 + codaBonus).toFixed(3));
}
function wordSimilarity(s1, s2) {
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (hasCjkText(s1) || hasCjkText(s2)) {
    return s1.trim() === s2.trim() ? 1 : 0;
  }
  const n1 = normalizeEnglishSingingToken(normalizeVi(s1));
  const n2 = normalizeEnglishSingingToken(normalizeVi(s2));
  if (!n1 || !n2) return 0;
  if (n1 === n2) return 1;
  const lev = normalizedLevenshteinSim(n1, n2);
  const viSim = viSyllableSim(s1, s2);
  return Math.max(lev, viSim);
}
function isVietnameseText(str) {
  return /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(str);
}
function extractSongMetadata(songHint) {
  const nfc = (songHint || "").normalize("NFC").trim();
  const cleanPromoNoise = (s) => s.replace(
    /\b(?:official\s+music\s+video|official\s+mv|official\s+video|official\s+lyric\s+video|lyric\s+video|mv\s+hd|full\s+hd|4k\s+uhd|1080p|720p|karaoke|remix\s+hot\s+trend|nh[ạa]c\s+tr[ẻe]\s+remix|b[ảa]n\s+hit\s+g[âa]y\s+nghi[ệe]n|nghe\s+l[àa]\s+d[íi]nh|hot\s+tik\s*tok|hot\s+trend|hot\s+hit|viral|vinahouse|nonstop|speed\s*up|slowed|reverb|lofi|dj\s+remix|remix|tiktok|tik\s*tok|master|full\s+beat|beat\s+chu[ẩa]n)\b/gi,
    " "
  ).replace(/\b20[12]\d\b/g, " ").replace(/\(\s*[-–—,.;:/]*\s*\)/g, " ").replace(/\s{2,}/g, " ").trim();
  const cleaned = nfc.replace(/\.(mp4|mkv|avi|mov|webm|mp3|wav|flac|m4a)$/i, "").replace(/^(?:\d{1,3}[._-]+|\d{2,3}\s+[-–—.]\s*|0\d\s+)\s*/, "").replace(/\[[^\]]*\]/g, " ").replace(
    /\((?:official|mv|music\s*video|lyric|lyrics|audio|hd|4k|1080p|karaoke|beat|remix|cover|live|hot(?:\s*(?:tik\s*tok|trend|hit|remix|song))?|viral|trend(?:ing)?|edm|vinahouse|nonstop|speed\s*up|slowed|reverb|lofi|version|ver\.?|prod\.?[^)]*|b[ảa]n\s+[^)]*|nh[ạa]c\s+[^)]*|peak\s+[^)]*|tik\s*tok[^)]*|\d+)[^)]*\)/gi,
    " "
  ).replace(/_1(?=\s*$)/g, "").replace(/_/g, " ").replace(/\s{2,}/g, " ").trim();
  const rawParts = cleaned.split(/\s+[-–—|/]\s+|\s*\|\s*/).map((p) => cleanPromoNoise(p)).filter(Boolean);
  if (rawParts.length >= 2) {
    return {
      title: rawParts[0],
      artist: rawParts[1],
      rawParts,
      nfc: cleanPromoNoise(cleaned)
    };
  }
  const singleTitle = rawParts[0] || cleanPromoNoise(cleaned) || cleaned;
  return {
    title: singleTitle,
    artist: "",
    rawParts: singleTitle ? [singleTitle] : [],
    nfc: singleTitle
  };
}
function buildTitlePrefixQueries(title) {
  const words = (title || "").trim().split(/\s+/).filter(Boolean);
  const queries = [];
  if (words.length === 0) return queries;
  queries.push(words.join(" "));
  if (words.length >= 5) queries.push(words.slice(0, 4).join(" "));
  if (words.length >= 4) queries.push(words.slice(0, 3).join(" "));
  if (words.length >= 3) queries.push(words.slice(0, 2).join(" "));
  return [...new Set(queries)];
}
function stripLrcTimestamps(text) {
  if (!text) return "";
  return text.split(/\r?\n/).map(
    (line) => line.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, " ").replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, " ").replace(/^\[[a-z]+:.*\]$/i, "").trim()
  ).filter((line) => line.length > 0 && !isMetadataCreditLine(line)).join("\n");
}
function normalizeForLyricCompare(str) {
  const cleaned = stripLrcTimestamps(str);
  return tokenizeLyricWords(normalizeVi(cleaned)).map(
    (tok) => tok === "anh" || tok === "em" ? "_p_" : tok
  );
}
function buildBigramSet(tokens) {
  const set = /* @__PURE__ */ new Set();
  for (let i = 0; i < tokens.length - 1; i++) {
    set.add(`${tokens[i]} ${tokens[i + 1]}`);
  }
  return set;
}
function tokenOverlapRatio(a, b) {
  const ta = new Set(tokenizeLyricWords(normalizeVi(stripLrcTimestamps(a))));
  const tb = new Set(tokenizeLyricWords(normalizeVi(stripLrcTimestamps(b))));
  if (ta.size === 0 || tb.size === 0) return 0;
  let overlap = 0;
  for (const tok of ta) {
    if (tb.has(tok)) overlap++;
  }
  return overlap / Math.min(ta.size, tb.size);
}
function computeLyricMatchMetrics(whisperText, candidateText) {
  const wToks = normalizeForLyricCompare(whisperText);
  const cToks = normalizeForLyricCompare(candidateText);
  if (wToks.length === 0 || cToks.length === 0) {
    return {
      unigramF1: 0,
      unigramMinOverlap: 0,
      bigramF1: 0,
      bigramMinOverlap: 0,
      whisperBigramRecall: 0,
      sharedBigramCount: 0
    };
  }
  const wUni = new Set(wToks);
  const cUni = new Set(cToks);
  let uniShared = 0;
  for (const t of wUni) {
    if (cUni.has(t)) uniShared++;
  }
  const unigramF1 = 2 * uniShared / Math.max(1, wUni.size + cUni.size);
  const unigramMinOverlap = uniShared / Math.max(1, Math.min(wUni.size, cUni.size));
  const wBi = buildBigramSet(wToks);
  const cBi = buildBigramSet(cToks);
  let sharedBigramCount = 0;
  for (const bg of wBi) {
    if (cBi.has(bg)) sharedBigramCount++;
  }
  const bigramF1 = wBi.size > 0 && cBi.size > 0 ? 2 * sharedBigramCount / (wBi.size + cBi.size) : 0;
  const bigramMinOverlap = wBi.size > 0 && cBi.size > 0 ? sharedBigramCount / Math.min(wBi.size, cBi.size) : 0;
  const whisperBigramRecall = wBi.size > 0 ? sharedBigramCount / wBi.size : 0;
  return {
    unigramF1,
    unigramMinOverlap,
    bigramF1,
    bigramMinOverlap,
    whisperBigramRecall,
    sharedBigramCount
  };
}
function scoreLyricStructureQuality(lyricsText) {
  const lines = stripLrcTimestamps(lyricsText).split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 4) return -0.8;
  const wordCounts = lines.map((l) => tokenizeLyricWords(l).length).filter((c) => c > 0);
  if (wordCounts.length === 0) return -0.8;
  const sorted = [...wordCounts].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const longProseLines = wordCounts.filter((c) => c >= 16).length;
  const hasSmsSlang = /\b(?:ko|dc|đc|hok|iu|bik)\b/i.test(lyricsText);
  let bonus = 0;
  if (median >= 3 && median <= 11) bonus += 0.6;
  if (lines.length >= 16) bonus += 0.4;
  else if (lines.length <= 10) bonus -= 0.4;
  if (longProseLines >= 2) bonus -= 0.7;
  if (hasSmsSlang) bonus -= 0.6;
  return bonus;
}
function titleOverlapWithSequelGuard(queryTitle, candTitle) {
  if (!queryTitle || !candTitle) return 0;
  const qNorm = normalizeVi(queryTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
  const cNorm = normalizeVi(candTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " "));
  const qNum = qNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  const cNum = cNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  if (qNum && qNum !== cNum) return 0;
  return tokenOverlapRatio(queryTitle, candTitle);
}
function isLrclibCandidateValid(cand, whisperLines = [], songHint = "") {
  if (!cand) return false;
  const rawLyrics = cand.syncedLyrics || cand.plainLyrics || "";
  const cleanLyrics = stripLrcTimestamps(rawLyrics);
  if (cleanLyrics.trim().length < 40) return false;
  const { title } = extractSongMetadata(songHint);
  const titleSim = title && cand.trackName ? titleOverlapWithSequelGuard(title, cand.trackName) : 0;
  if (whisperLines.length > 0) {
    const wText = whisperLines.map((l) => l.text).join(" ");
    const wIsVi = isVietnameseText(wText);
    const cIsVi = isVietnameseText(cleanLyrics);
    if (wIsVi && !cIsVi && titleSim < 0.7) return false;
    const wIsCjk = hasCjkText(wText);
    const cIsCjk = hasCjkText(cleanLyrics);
    if (wIsCjk !== cIsCjk && titleSim < 0.8) return false;
    const metrics = computeLyricMatchMetrics(wText.slice(0, 3200), cleanLyrics.slice(0, 4200));
    if (titleSim >= 0.75) {
      if (metrics.unigramMinOverlap < 0.14) return false;
      if (metrics.sharedBigramCount < 2 && metrics.unigramF1 < 0.14) return false;
    } else {
      if (metrics.sharedBigramCount < 5 || metrics.bigramMinOverlap < 0.08 || metrics.unigramF1 < 0.22) {
        return false;
      }
    }
  }
  return true;
}
function pickBestCandidate(candidates, whisperLines = [], songHint = "") {
  const { title, artist } = extractSongMetadata(songHint);
  const wText = whisperLines.map((l) => l.text).join(" ").slice(0, 3200);
  let best = null;
  let bestScore = -1;
  for (const cand of candidates) {
    if (!isLrclibCandidateValid(cand, whisperLines, songHint)) continue;
    const rawLyric = cand.syncedLyrics || cand.plainLyrics || "";
    const cleanLyric = stripLrcTimestamps(rawLyric);
    const syncedLineCount = cand.syncedLyrics ? parseLrcLines(cand.syncedLyrics).filter((l) => l.startTime !== null).length : 0;
    let score = 0;
    if (syncedLineCount >= 8) score += 2.4;
    else if (syncedLineCount >= 3) score += 1.2;
    if (title && cand.trackName) score += titleOverlapWithSequelGuard(title, cand.trackName) * 2.5;
    if (artist && cand.artistName) score += tokenOverlapRatio(artist, cand.artistName) * 1;
    score += scoreLyricStructureQuality(rawLyric);
    if (isVietnameseText(cleanLyric)) score += 0.4;
    if (wText) {
      const metrics = computeLyricMatchMetrics(wText, cleanLyric.slice(0, 4200));
      score += metrics.bigramF1 * 10;
      score += metrics.unigramF1 * 6;
      score += metrics.whisperBigramRecall * 4;
    }
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}
var METADATA_LINE_RE = /^(?:bài\s*hát|ca\s*s[ĩi]|sáng\s*tác|nhạc\s*s[ĩi]|trình\s*bày|thể\s*hiện|lời\s*(?:bài\s*hát)?|nhạc|lyric(?:s)?|title|artist|album|composer|author|by|made\s+by|karaoke)\s*[:：\-]/i;
var MUSICAL_KEY_META_RE = /^(?:key(?:\s*g[ốo]c)?|tone(?:\s*g[ốo]c)?|t[ôo]ng(?:\s*g[ốo]c)?|tempo|bpm|capo)\b[\s:.\-–—]*[a-g0-9#b\s/mM]{0,16}$/i;
var MASHUP_HEADER_META_RE = /^(?:mash\s*up|li[êe]n\s*kh[úu]c)\s+\d+\s*(?:b[àa]i|ca\s*kh[úu]c)\b/i;
var SECTION_HEADER_RE = /^(?:[\[(]?\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc|đoạn|lời|mở\s*đầu|kết|tăng\s*tone|lên\s*tone|tone\s*up|key\s*change|giang\s*tấu|nhạc\s*dạo|guitar\s*solo|solo)(?:\s*\d+)?\s*(?:[:：\-])?\s*[\])]?|\[\s*(?:(?:pre[\s-]?)?chorus|verse|bridge|intro|outro|hook|rap|interlude|coda|refrain|ending|đk|điệp\s*khúc)(?:\s*\d+)?\s*[:：\-][^\]]+\])$/i;
var REPEAT_MARKER_ONLY_RE = /^[\[(]?\s*(?:x\s*\d+|\d+\s*x|\d+\s*lần)\s*[\])]?$/i;
function isAllCapsSongHeaderLine(text) {
  const t = (text || "").normalize("NFC").trim();
  if (!t || !/[:：]\s*$/.test(t)) return false;
  const body = t.replace(/[:：]\s*$/, "").trim();
  if (!body) return false;
  const words = body.split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 9) return false;
  const letters = body.replace(/[^\p{L}]/gu, "");
  if (letters.length < 2) return false;
  return letters === letters.toLocaleUpperCase("vi-VN") && letters !== letters.toLocaleLowerCase("vi-VN");
}
function isSectionHeaderLine(text) {
  const t = (text || "").trim();
  if (!t) return true;
  return SECTION_HEADER_RE.test(t) || REPEAT_MARKER_ONLY_RE.test(t) || isAllCapsSongHeaderLine(t);
}
function isMetadataCreditLine(text) {
  const t = (text || "").trim();
  if (!t) return true;
  if (METADATA_LINE_RE.test(t)) return true;
  if (MUSICAL_KEY_META_RE.test(t)) return true;
  if (MASHUP_HEADER_META_RE.test(t)) return true;
  if (isSectionHeaderLine(t)) return true;
  if (/https?:\/\/|www\./i.test(t)) return true;
  return false;
}
function parseLrcLines(lrcText) {
  const result = [];
  for (const raw of (lrcText || "").split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/);
    if (m) {
      const txt = m[3].replace(/<[^>]+>/g, "").trim();
      if (txt && !/^\[.*\]$/.test(txt) && !isMetadataCreditLine(txt)) {
        result.push({
          startTime: parseInt(m[1], 10) * 60 + parseFloat(m[2]),
          text: txt
        });
      }
    } else if (!/^\[[a-z]+:.*\]$/i.test(trimmed) && !isMetadataCreditLine(trimmed)) {
      result.push({ startTime: null, text: trimmed });
    }
  }
  return result;
}
function splitPlainOfficialLines(lines, maxWords = 9, splitTriggerWords = 11) {
  const limit = Math.max(4, Math.floor(maxWords));
  const trigger = Math.max(limit, Math.floor(splitTriggerWords));
  const out = [];
  for (const ol of lines) {
    if (ol.startTime !== null) {
      out.push(ol);
      continue;
    }
    const isCjk = hasCjkText(ol.text);
    const effLimit = isCjk ? Math.max(limit, 10) : limit;
    const effTrigger = isCjk ? Math.max(trigger, 12) : trigger;
    const toks = tokenizeLyricWords(ol.text);
    if (!isCjk && toks.length >= 9 && /[,;]/.test(ol.text)) {
      const clauseParts = ol.text.split(/(?<=[,;])\s+/).map((p) => p.replace(/[,;]+$/, "").trim()).filter(Boolean);
      if (clauseParts.length >= 2 && clauseParts.every((p) => tokenizeLyricWords(p).length >= 3)) {
        clauseParts.forEach((part, partIdx) => {
          const chunk = tokenizeLyricWords(part);
          if (chunk.length === 0) return;
          if (partIdx > 0 && chunk[0]) {
            chunk[0] = chunk[0].charAt(0).toUpperCase() + chunk[0].slice(1);
          }
          out.push({ startTime: null, text: chunk.join(" ") });
        });
        continue;
      }
    }
    if (toks.length <= effTrigger) {
      out.push(ol);
      continue;
    }
    const ranges = computeSemanticSplitRanges(
      toks.map((text) => ({ text })),
      effLimit
    );
    ranges.forEach(([st, et], partIdx) => {
      const chunk = toks.slice(st, et);
      if (chunk.length === 0) return;
      if (partIdx < ranges.length - 1) {
        chunk[chunk.length - 1] = chunk[chunk.length - 1].replace(/[,;]+$/, "").trim() || chunk[chunk.length - 1];
      }
      if (partIdx > 0 && !isCjk && chunk[0]) {
        chunk[0] = chunk[0].charAt(0).toUpperCase() + chunk[0].slice(1);
      }
      out.push({
        startTime: null,
        text: chunk.join(isCjk ? "" : " ")
      });
    });
  }
  return out;
}
function isStrongTitleMatch(candidateTitle, queryTitle) {
  if (!candidateTitle || !queryTitle) return false;
  const cleanCand = candidateTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
  const cleanQuery = queryTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").trim();
  const cNorm = normalizeVi(cleanCand);
  const qNorm = normalizeVi(cleanQuery);
  if (!cNorm || !qNorm) return false;
  if (cNorm === qNorm) return true;
  const qNum = qNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  const cNum = cNorm.match(/\b(\d{1,2})$/)?.[1] || "";
  if (qNum !== cNum) return false;
  const qToks = tokenizeLyricWords(qNorm);
  const cToks = tokenizeLyricWords(cNorm);
  if (qToks.length === 0 || cToks.length === 0) return false;
  const qSet = new Set(qToks);
  const cSet = new Set(cToks);
  let shared = 0;
  for (const t of qSet) {
    if (cSet.has(t)) shared++;
  }
  const f1 = 2 * shared / (qSet.size + cSet.size);
  return f1 >= 0.85;
}
function isViGenderPronounPair(a, b) {
  const na = normalizeVi(a);
  const nb = normalizeVi(b);
  return na === "anh" && nb === "em" || na === "em" && nb === "anh";
}
function applyPronounCase(template, replacementLower) {
  const firstChar = template.trim()[0] || "";
  const isUpper = firstChar === firstChar.toUpperCase() && firstChar !== firstChar.toLowerCase();
  const punct = template.replace(/^[\p{L}\p{N}]+/u, "");
  const word = isUpper ? replacementLower[0].toUpperCase() + replacementLower.slice(1) : replacementLower;
  return word + punct;
}
function swapAnhEmWord(token) {
  const norm = normalizeVi(token);
  if (norm === "anh") return applyPronounCase(token, "em");
  if (norm === "em") return applyPronounCase(token, "anh");
  return token;
}
function cleanAcousticToken(raw) {
  return (raw || "").replace(/^[.,!?;:"'()\[\]…]+|[.,!?;:"'()\[\]…]+$/g, "").trim();
}
function matchCapitalization(template, word) {
  const clean = cleanAcousticToken(word);
  if (!clean) return template;
  const firstT = template.trim()[0] || "";
  const isUpper = firstT === firstT.toUpperCase() && firstT !== firstT.toLowerCase();
  if (isUpper) {
    return clean[0].toUpperCase() + clean.slice(1).toLowerCase();
  }
  return clean.toLowerCase();
}
var WHISPER_HALLUCINATION_RE = /(?:subscribe|đăng\s*ký\s*kênh|ghiền\s*mì\s*gõ|la\s*la\s*school|hẹn\s*gặp\s*lại\s*các\s*bạn|tạm\s*biệt\s*(?:tất\s*cả\s*)?(?:mọi\s*người|các\s*bạn)|cảm\s*ơn\s*các\s*bạn\s*đã\s*(?:xem|theo\s*dõi)|like\s*(?:và|and)\s*share|bấm\s*chuông)/i;
var WHISPER_OUTRO_HALLUCINATION_PHRASES = [
  ["tam", "biet", "tat", "ca", "moi", "nguoi"],
  ["tam", "biet", "moi", "nguoi"],
  ["tam", "biet", "cac", "ban"],
  ["hen", "gap", "lai", "cac", "ban"],
  ["cam", "on", "cac", "ban", "da", "xem"],
  ["cam", "on", "cac", "ban", "da", "theo", "doi"],
  ["hay", "dang", "ky", "kenh"],
  ["dang", "ky", "kenh"]
];
var LEADING_FILLER_NORM_SET = /* @__PURE__ */ new Set(["nhung", "va", "ma", "thi", "ai", "roi", "la", "oi", "a"]);
VOCALIZATION_FILLER_EXACT.add("ợ");
function isTrailingCustomOutroVocalization(slice, survivingRunWords, droppedGibberishInRun) {
  if (slice.length === 0) return true;
  if (droppedGibberishInRun >= 1 && survivingRunWords < 12) return true;
  const runDur = Math.max(0.2, slice[slice.length - 1].endTime - slice[0].startTime);
  const wordsPerSec = slice.length / runDur;
  let fillerOrShortCount = 0;
  const norms = [];
  for (const w of slice) {
    const trimmed = (w.text || "").trim();
    const ex = exactLowerToken(trimmed);
    if (isGarbledWhisperToken(trimmed) || !ex || VOCALIZATION_FILLER_EXACT.has(ex) || ex.length <= 1) {
      fillerOrShortCount++;
    }
    const n = normalizeVi(trimmed);
    if (n) norms.push(n);
  }
  const fillerRatio = fillerOrShortCount / slice.length;
  const uniqRatio = norms.length > 0 ? new Set(norms).size / norms.length : 0;
  if (fillerRatio >= 0.45) return true;
  if (uniqRatio < 0.55) return true;
  if (wordsPerSec < 1.35 && fillerRatio >= 0.25) return true;
  return false;
}
function looksLikePureDjStutter(words) {
  const norms = words.map((w) => normalizeVi(w.text)).filter(Boolean);
  if (norms.length === 0) return true;
  const uniq = new Set(norms);
  if (norms.length <= 12 && uniq.size / norms.length <= 0.4) return true;
  return false;
}
function hasConsecutiveWordStutter(norms) {
  for (let k = 2; k < norms.length; k++) {
    if (norms[k] === norms[k - 1] && norms[k] === norms[k - 2]) {
      return true;
    }
  }
  return false;
}
function findNearestBoundingLines(lines, st, et) {
  let prevLine = null;
  let nextLine = null;
  for (const al of lines) {
    if (al.endTime <= st + 0.35) prevLine = al;
    else if (!nextLine && al.startTime >= et - 0.35) nextLine = al;
  }
  return { prevLine, nextLine };
}
function hasDjTailEcho(uniqNorms, prevLine, st, normCount) {
  if (!prevLine || normCount > 6 || st - prevLine.endTime > 3.5) return false;
  const prevTail = tokenizeLyricWords(prevLine.text).slice(-4).map((t) => normalizeVi(t)).filter(Boolean);
  const tailSet = new Set(prevTail);
  let echoHits = 0;
  for (const u of uniqNorms) {
    if (tailSet.has(u)) echoHits++;
  }
  return echoHits / Math.max(1, uniqNorms.size) >= 0.5;
}
function isIsolatedShortVocalChop(normCount, runTotalWords, prevLine, nextLine, st, et, includeLeadingLongGap) {
  if (runTotalWords > 8 || normCount > 6) return false;
  const prevGap = prevLine ? st - prevLine.endTime : 999;
  const nextGap = nextLine ? nextLine.startTime - et : 999;
  return prevGap >= 2.2 && nextGap >= 2.2 || Boolean(prevLine && nextGap >= 8 && prevGap <= 3.5) || Boolean(includeLeadingLongGap && nextLine && prevGap >= 8 && nextGap <= 3.5);
}
var PROPER_NOUN_MODIFIER_NORMS = /* @__PURE__ */ new Set([
  "mien",
  "phuong",
  "xu",
  "dat",
  "troi",
  "song",
  "bien",
  "nui",
  "pho",
  "thanh",
  "tinh",
  "lang",
  "ben",
  "cau",
  "viet",
  "sai",
  "ha"
]);
var CONSECUTIVE_PRONOUN_STUTTERS = /* @__PURE__ */ new Set(["anh", "em", "minh", "ta", "nguoi", "toi"]);
function normalizeMidSentenceCase(word, prevWord = "") {
  const s = (word || "").trim();
  if (!s) return s;
  if (s === "I") return s;
  if (s.length >= 2 && s === s.toUpperCase() && s !== s.toLowerCase()) return s;
  const first = s.charAt(0);
  const rest = s.slice(1);
  const isTitle = first === first.toLocaleUpperCase("vi-VN") && first !== first.toLocaleLowerCase("vi-VN") && rest === rest.toLocaleLowerCase("vi-VN");
  if (!isTitle) return s;
  if (PROPER_NOUN_MODIFIER_NORMS.has(normalizeVi(prevWord))) return s;
  return s.toLocaleLowerCase("vi-VN");
}
function splitAcousticRunIntoSubLines(slice, pauseSec = 0.85, maxWords = 7) {
  if (!Array.isArray(slice) || slice.length === 0) return [];
  const phrases = [];
  let curPhrase = [];
  for (const w of slice) {
    if (curPhrase.length > 0 && w.startTime - curPhrase[curPhrase.length - 1].endTime >= pauseSec) {
      phrases.push(curPhrase);
      curPhrase = [];
    }
    curPhrase.push(w);
  }
  if (curPhrase.length > 0) phrases.push(curPhrase);
  const subLines = [];
  for (const phrase of phrases) {
    if (phrase.length <= maxWords) {
      subLines.push(phrase);
      continue;
    }
    const ranges = computeSemanticSplitRanges(phrase, maxWords);
    for (const [a, b] of ranges) {
      if (b > a) subLines.push(phrase.slice(a, b));
    }
  }
  return subLines;
}
function buildAcousticSyllableLine(sub, defaultRole, lineIndex) {
  const sylls = [];
  for (let idx = 0; idx < sub.length; idx++) {
    const w = sub[idx];
    const clean = cleanAcousticToken(w.text) || w.text;
    if (!clean) continue;
    if (sylls.length > 0) {
      const prevSyll = sylls[sylls.length - 1];
      const curNorm = normalizeVi(clean);
      if (CONSECUTIVE_PRONOUN_STUTTERS.has(curNorm) && curNorm === normalizeVi(prevSyll.text) && w.startTime - prevSyll.endTime < 0.25) {
        prevSyll.endTime = Number(Math.max(prevSyll.endTime, w.endTime).toFixed(3));
        prevSyll.durationCs = Math.max(6, Math.round((prevSyll.endTime - prevSyll.startTime) * 100));
        continue;
      }
    }
    const text = sylls.length === 0 ? clean.charAt(0).toLocaleUpperCase("vi-VN") + clean.slice(1) : normalizeMidSentenceCase(clean, sylls[sylls.length - 1].text);
    sylls.push({
      text,
      startTime: Number(w.startTime.toFixed(3)),
      endTime: Number(Math.max(w.startTime + 0.06, w.endTime).toFixed(3)),
      durationCs: Math.max(6, Math.round((w.endTime - w.startTime) * 100))
    });
  }
  if (sylls.length === 0) {
    return {
      lineIndex,
      role: sub[0]?.role || defaultRole,
      text: "",
      startTime: Number((sub[0]?.startTime || 0).toFixed(3)),
      endTime: Number((sub[0]?.endTime || 0.1).toFixed(3)),
      syllables: []
    };
  }
  return {
    lineIndex,
    role: sub[0].role || defaultRole,
    text: sylls.map((s) => s.text).join(" "),
    startTime: sylls[0].startTime,
    endTime: sylls[sylls.length - 1].endTime,
    syllables: sylls
  };
}
function flattenOfficialLinesToWords(officialLines) {
  const officialWords = [];
  officialLines.forEach((ol, lineIdx) => {
    for (const tok of tokenizeLyricWords(ol.text)) {
      officialWords.push({ text: tok, lineIdx, lrcHintTime: ol.startTime });
    }
  });
  return officialWords;
}
function flattenWhisperToAcousticWords(whisperLines, defaultRole = "Nam", options = {}) {
  const rawWords = [];
  for (const wl of whisperLines) {
    if (wl.syllables.length > 0) {
      for (const s of wl.syllables) {
        rawWords.push({
          text: s.text,
          startTime: s.startTime,
          endTime: s.endTime,
          role: wl.role || defaultRole,
          ...typeof s.confidence === "number" && Number.isFinite(s.confidence) ? { confidence: s.confidence } : {},
          globalIdx: rawWords.length
        });
      }
    } else {
      const toks = tokenizeLyricWords(wl.text);
      const step = Math.max(0.15, (wl.endTime - wl.startTime) / Math.max(1, toks.length));
      toks.forEach((t, idx) => {
        rawWords.push({
          text: t,
          startTime: wl.startTime + idx * step,
          endTime: wl.startTime + (idx + 1) * step,
          role: wl.role || defaultRole,
          ...typeof wl.lineConfidence === "number" && Number.isFinite(wl.lineConfidence) ? { confidence: wl.lineConfidence } : {},
          globalIdx: rawWords.length
        });
      });
    }
  }
  if (options.stripOutroHallucinations === false) {
    return rawWords;
  }
  const norms = rawWords.map((w) => normalizeVi(w.text));
  const drop = new Uint8Array(rawWords.length);
  for (let i = 0; i < norms.length; i++) {
    if (drop[i]) continue;
    for (const phrase of WHISPER_OUTRO_HALLUCINATION_PHRASES) {
      if (i + phrase.length > norms.length) continue;
      let match = true;
      for (let k = 0; k < phrase.length; k++) {
        if (norms[i + k] !== phrase[k]) {
          match = false;
          break;
        }
      }
      if (match) {
        for (let k = 0; k < phrase.length; k++) drop[i + k] = 1;
        break;
      }
    }
  }
  const acousticWords = [];
  for (let i = 0; i < rawWords.length; i++) {
    if (drop[i]) continue;
    acousticWords.push({ ...rawWords[i], globalIdx: acousticWords.length });
  }
  return acousticWords;
}
function alignOfficialSliceToAcoustic(officialLines, acousticWords, defaultRole, options = {}) {
  const officialWords = flattenOfficialLinesToWords(officialLines);
  const M = officialWords.length;
  const N = acousticWords.length;
  if (M === 0 || N === 0) return null;
  const isLocalSlice = Boolean(options.isLocalSlice);
  const useFullMatrix = M * N <= 12e5;
  const band = useFullMatrix ? Math.max(M, N) : Math.max(150, Math.ceil(Math.abs(M - N) + Math.max(M, N) * 0.45));
  const GAP_PENALTY = isLocalSlice ? -0.62 : -0.45;
  const NEG_INF = -1e9;
  const score = Array.from({ length: M + 1 }, () => new Float32Array(N + 1).fill(NEG_INF));
  const back = Array.from({ length: M + 1 }, () => new Uint8Array(N + 1));
  for (let i2 = 0; i2 <= M; i2++) score[i2][0] = isLocalSlice ? 0 : i2 * GAP_PENALTY;
  for (let j2 = 0; j2 <= N; j2++) score[0][j2] = 0;
  for (let i2 = 1; i2 <= M; i2++) {
    const center = Math.round(i2 / M * N);
    const jMin = useFullMatrix ? 1 : Math.max(1, center - band);
    const jMax = useFullMatrix ? N : Math.min(N, center + band);
    for (let j2 = jMin; j2 <= jMax; j2++) {
      const oTxt = officialWords[i2 - 1].text;
      const aTxt = acousticWords[j2 - 1].text;
      const sim = isViGenderPronounPair(oTxt, aTxt) ? 0.72 : wordSimilarity(oTxt, aTxt);
      const matchReward = isLocalSlice ? sim >= 0.65 ? sim * 2.6 : sim >= 0.5 ? 0.35 : -0.95 + sim * 0.45 : sim >= 0.65 ? sim * 2.8 : sim >= 0.5 ? 0.5 : -0.65 + sim * 0.6;
      const diag = score[i2 - 1][j2 - 1] + matchReward;
      const up = score[i2 - 1][j2] + GAP_PENALTY;
      const left = score[i2][j2 - 1] + GAP_PENALTY;
      if (diag >= up && diag >= left) {
        score[i2][j2] = diag;
        back[i2][j2] = 1;
      } else if (up >= left) {
        score[i2][j2] = up;
        back[i2][j2] = 2;
      } else {
        score[i2][j2] = left;
        back[i2][j2] = 3;
      }
    }
  }
  const mappedAcousticIdx = new Int32Array(M).fill(-1);
  const mappedPairSim = new Float32Array(M).fill(0);
  const substitutedAcousticIdx = new Int32Array(M).fill(-1);
  let i = M;
  let j = N;
  let bestEndScore = score[M][N];
  const jEndMin = useFullMatrix ? 1 : Math.max(1, N - band);
  for (let jj = jEndMin; jj <= N; jj++) {
    if (score[M][jj] > bestEndScore) {
      bestEndScore = score[M][jj];
      i = M;
      j = jj;
    }
  }
  const trailingNoiseWindow = Math.max(1, N - 10);
  for (let ii = 1; ii <= M; ii++) {
    for (let jj = trailingNoiseWindow; jj <= N; jj++) {
      if (score[ii][jj] > bestEndScore) {
        bestEndScore = score[ii][jj];
        i = ii;
        j = jj;
      }
    }
  }
  let matchedCount = 0;
  while (i > 0 && j > 0) {
    const dir = back[i][j];
    if (dir === 1) {
      const oTxt = officialWords[i - 1].text;
      const aTxt = acousticWords[j - 1].text;
      const sim = isViGenderPronounPair(oTxt, aTxt) ? 0.72 : wordSimilarity(oTxt, aTxt);
      if (sim >= 0.5) {
        mappedAcousticIdx[i - 1] = j - 1;
        mappedPairSim[i - 1] = sim;
        matchedCount++;
      } else {
        substitutedAcousticIdx[i - 1] = j - 1;
        mappedPairSim[i - 1] = sim;
      }
      i--;
      j--;
    } else if (dir === 2) {
      i--;
    } else if (dir === 3) {
      j--;
    } else {
      i--;
      j--;
    }
  }
  const confirmedOfficialWordNorms = new Set(options.inheritedConfirmedNorms || []);
  for (let k = 0; k < M; k++) {
    if (mappedAcousticIdx[k] >= 0 && mappedPairSim[k] >= 0.62) {
      confirmedOfficialWordNorms.add(normalizeVi(officialWords[k].text));
    }
  }
  const canonicalizeGenderNounParody = (officialWord, acousticWord) => {
    const cleanLower = cleanAcousticToken(officialWord).toLowerCase();
    if (cleanLower === "dâu" && viSyllableSim(acousticWord, "chồng") >= 0.72) {
      return matchCapitalization(officialWord, "chồng");
    }
    if (cleanLower === "vợ" && viSyllableSim(acousticWord, "chồng") >= 0.72) {
      return matchCapitalization(officialWord, "chồng");
    }
    if (cleanLower === "chồng" && viSyllableSim(acousticWord, "dâu") >= 0.72) {
      return matchCapitalization(officialWord, "dâu");
    }
    if (cleanLower === "chồng" && viSyllableSim(acousticWord, "vợ") >= 0.72) {
      return matchCapitalization(officialWord, "vợ");
    }
    if (cleanLower === "chồng" && viSyllableSim(acousticWord, "người") >= 0.75) {
      return matchCapitalization(officialWord, "người");
    }
    if (cleanLower === "chàng" && viSyllableSim(acousticWord, "nàng") >= 0.72) {
      return matchCapitalization(officialWord, "nàng");
    }
    if (cleanLower === "nàng" && viSyllableSim(acousticWord, "chàng") >= 0.72) {
      return matchCapitalization(officialWord, "chàng");
    }
    return null;
  };
  const isTrueParodySubstitution = (officialWord, acousticWord) => {
    return Boolean(canonicalizeGenderNounParody(officialWord, acousticWord));
  };
  const isParodiedWord = new Uint8Array(M);
  for (let k = 0; k < M; k++) {
    const subIdx = substitutedAcousticIdx[k];
    if (subIdx < 0) continue;
    const hasLeftAnchor = k > 0 && mappedAcousticIdx[k - 1] >= 0 || k > 1 && mappedAcousticIdx[k - 2] >= 0;
    const hasRightAnchor = k + 1 < M && mappedAcousticIdx[k + 1] >= 0 || k + 2 < M && mappedAcousticIdx[k + 2] >= 0;
    const cleanA = cleanAcousticToken(acousticWords[subIdx].text);
    const isCleanWord = Boolean(cleanA && /^[\p{L}\p{N}'-]+$/u.test(cleanA));
    if (isCleanWord && (hasLeftAnchor || hasRightAnchor)) {
      mappedAcousticIdx[k] = subIdx;
      isParodiedWord[k] = isTrueParodySubstitution(officialWords[k].text, cleanA) ? 1 : 0;
    }
  }
  const matchedPositions = [];
  for (let k = 0; k < M; k++) {
    if (mappedAcousticIdx[k] >= 0) matchedPositions.push(k);
  }
  for (let idx = 0; idx < matchedPositions.length - 1; idx++) {
    const kCur = matchedPositions[idx];
    const kNext = matchedPositions[idx + 1];
    const dt = acousticWords[mappedAcousticIdx[kNext]].startTime - acousticWords[mappedAcousticIdx[kCur]].endTime;
    const wordGap = kNext - kCur;
    if (idx < 2 && wordGap <= 4 && dt > 12) {
      for (let m = 0; m <= idx; m++) {
        mappedAcousticIdx[matchedPositions[m]] = -1;
        isParodiedWord[matchedPositions[m]] = 0;
        matchedCount = Math.max(0, matchedCount - 1);
      }
    }
  }
  for (let idx = matchedPositions.length - 1; idx > 0; idx--) {
    const kPrev = matchedPositions[idx - 1];
    const kCur = matchedPositions[idx];
    if (mappedAcousticIdx[kPrev] < 0 || mappedAcousticIdx[kCur] < 0) continue;
    const dt = acousticWords[mappedAcousticIdx[kCur]].startTime - acousticWords[mappedAcousticIdx[kPrev]].endTime;
    const wordGap = kCur - kPrev;
    if (matchedPositions.length - 1 - idx < 2 && wordGap <= 4 && dt > 12) {
      for (let m = idx; m < matchedPositions.length; m++) {
        if (mappedAcousticIdx[matchedPositions[m]] >= 0) {
          mappedAcousticIdx[matchedPositions[m]] = -1;
          isParodiedWord[matchedPositions[m]] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
      break;
    }
  }
  const lineWordIndices = /* @__PURE__ */ new Map();
  for (let k = 0; k < M; k++) {
    const li = officialWords[k].lineIdx;
    const arr = lineWordIndices.get(li);
    if (arr) arr.push(k);
    else lineWordIndices.set(li, [k]);
  }
  const lineRoughCenter = /* @__PURE__ */ new Map();
  for (const [li, indices] of lineWordIndices.entries()) {
    const anc = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    if (anc.length > 0) {
      const ts = anc.map((k) => acousticWords[mappedAcousticIdx[k]].startTime).sort((a, b) => a - b);
      lineRoughCenter.set(li, ts[Math.floor(ts.length / 2)]);
    }
  }
  const orderedLineKeys = [...lineWordIndices.keys()].sort((a, b) => a - b);
  for (let lPos = 0; lPos < orderedLineKeys.length; lPos++) {
    const li = orderedLineKeys[lPos];
    const indices = lineWordIndices.get(li);
    const anchored = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    if (anchored.length < 2) continue;
    const clusters = [[anchored[0]]];
    for (let idx = 1; idx < anchored.length; idx++) {
      const prevK = anchored[idx - 1];
      const curK = anchored[idx];
      const wGap = curK - prevK;
      const dtGap = acousticWords[mappedAcousticIdx[curK]].startTime - acousticWords[mappedAcousticIdx[prevK]].endTime;
      const maxAllowGap = Math.min(4.8, Math.max(3.2, wGap * 1.45));
      if (dtGap > maxAllowGap) {
        clusters.push([curK]);
      } else {
        clusters[clusters.length - 1].push(curK);
      }
    }
    if (clusters.length >= 2) {
      let prevNeighborT = null;
      for (let p = lPos - 1; p >= 0; p--) {
        if (lineRoughCenter.has(orderedLineKeys[p])) {
          prevNeighborT = lineRoughCenter.get(orderedLineKeys[p]);
          break;
        }
      }
      let nextNeighborT = null;
      for (let p = lPos + 1; p < orderedLineKeys.length; p++) {
        if (lineRoughCenter.has(orderedLineKeys[p])) {
          nextNeighborT = lineRoughCenter.get(orderedLineKeys[p]);
          break;
        }
      }
      let bestCluster = clusters[0];
      let bestClusterScore = -Infinity;
      for (const cl of clusters) {
        const cStart = acousticWords[mappedAcousticIdx[cl[0]]].startTime;
        const cEnd = acousticWords[mappedAcousticIdx[cl[cl.length - 1]]].endTime;
        let simSum = 0;
        for (const k of cl) simSum += mappedPairSim[k] || 0.5;
        let sc = simSum + cl.length * 0.45;
        if (prevNeighborT !== null) {
          const dPrev = cStart - prevNeighborT;
          if (dPrev >= -0.5 && dPrev <= 6.5) sc += 2.6;
          else if (dPrev > 12) sc -= 3.2;
        }
        if (nextNeighborT !== null) {
          const dNext = nextNeighborT - cEnd;
          if (dNext >= -0.5 && dNext <= 6.5) sc += 2.6;
          else if (dNext > 12) sc -= 3.2;
        }
        if (sc > bestClusterScore) {
          bestClusterScore = sc;
          bestCluster = cl;
        }
      }
      const keepSet = new Set(bestCluster);
      for (const k of anchored) {
        if (!keepSet.has(k)) {
          mappedAcousticIdx[k] = -1;
          isParodiedWord[k] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
    }
    const postCluster = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    if (postCluster.length >= 3) {
      const timesSorted = postCluster.map((k) => acousticWords[mappedAcousticIdx[k]].startTime).sort((a, b) => a - b);
      const medianT = timesSorted[Math.floor(timesSorted.length / 2)];
      const maxHalfSpan = Math.max(4.5, indices.length * 0.65);
      for (const k of postCluster) {
        const t = acousticWords[mappedAcousticIdx[k]].startTime;
        if (Math.abs(t - medianT) > maxHalfSpan) {
          mappedAcousticIdx[k] = -1;
          isParodiedWord[k] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
    }
    let remaining = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    const hardLineSpan = Math.max(7.5, indices.length * 1.05);
    while (remaining.length >= 2) {
      const firstK = remaining[0];
      const lastK = remaining[remaining.length - 1];
      const spanSec = acousticWords[mappedAcousticIdx[lastK]].endTime - acousticWords[mappedAcousticIdx[firstK]].startTime;
      if (spanSec <= hardLineSpan) break;
      const headGap = remaining.length >= 2 ? acousticWords[mappedAcousticIdx[remaining[1]]].startTime - acousticWords[mappedAcousticIdx[firstK]].endTime : 0;
      const tailGap = remaining.length >= 2 ? acousticWords[mappedAcousticIdx[lastK]].startTime - acousticWords[mappedAcousticIdx[remaining[remaining.length - 2]]].endTime : 0;
      const dropK = tailGap >= headGap ? lastK : firstK;
      mappedAcousticIdx[dropK] = -1;
      isParodiedWord[dropK] = 0;
      matchedCount = Math.max(0, matchedCount - 1);
      remaining = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    }
    if (remaining.length >= 3) {
      const lastK = remaining[remaining.length - 1];
      const prevK = remaining[remaining.length - 2];
      const wordStep = lastK - prevK;
      const acStep = mappedAcousticIdx[lastK] - mappedAcousticIdx[prevK];
      const tailDt = acousticWords[mappedAcousticIdx[lastK]].startTime - acousticWords[mappedAcousticIdx[prevK]].endTime;
      if (wordStep === 1 && (acStep >= 4 || tailDt >= 2.8)) {
        const candidateAdj = mappedAcousticIdx[prevK] + 1;
        const alreadyTaken = mappedAcousticIdx.includes(candidateAdj);
        if (candidateAdj < N && !alreadyTaken && acousticWords[candidateAdj].startTime - acousticWords[mappedAcousticIdx[prevK]].endTime < 0.8) {
          mappedAcousticIdx[lastK] = candidateAdj;
          isParodiedWord[lastK] = isTrueParodySubstitution(
            officialWords[lastK].text,
            cleanAcousticToken(acousticWords[candidateAdj].text)
          ) ? 1 : 0;
        } else {
          mappedAcousticIdx[lastK] = -1;
          isParodiedWord[lastK] = 0;
        }
      }
      const firstK = remaining[0];
      const nextK = remaining[1];
      const headWordStep = nextK - firstK;
      const headAcStep = mappedAcousticIdx[nextK] - mappedAcousticIdx[firstK];
      const headDt = acousticWords[mappedAcousticIdx[nextK]].startTime - acousticWords[mappedAcousticIdx[firstK]].endTime;
      if (headWordStep === 1 && (headAcStep >= 3 && headDt >= 0.65 || headDt >= 1.25) && mappedPairSim[firstK] < 0.78) {
        const candidateAdj = mappedAcousticIdx[nextK] - 1;
        const alreadyTaken = mappedAcousticIdx.includes(candidateAdj);
        if (candidateAdj >= 0 && !alreadyTaken && acousticWords[mappedAcousticIdx[nextK]].startTime - acousticWords[candidateAdj].endTime < 0.6 && wordSimilarity(officialWords[firstK].text, acousticWords[candidateAdj].text) >= 0.55) {
          mappedAcousticIdx[firstK] = candidateAdj;
          isParodiedWord[firstK] = isTrueParodySubstitution(
            officialWords[firstK].text,
            cleanAcousticToken(acousticWords[candidateAdj].text)
          ) ? 1 : 0;
        } else {
          mappedAcousticIdx[firstK] = -1;
          isParodiedWord[firstK] = 0;
          matchedCount = Math.max(0, matchedCount - 1);
        }
      }
    }
  }
  const minRatio = options.minMatchRatio ?? 0.22;
  if (matchedCount / Math.max(1, Math.min(M, N)) < minRatio) {
    return null;
  }
  let pronounMatchedTotal = 0;
  let pronounSwappedCount = 0;
  let pronounStrongSwappedCount = 0;
  let firstGlobalIdx = Number.MAX_SAFE_INTEGER;
  let lastGlobalIdx = -1;
  for (let k = 0; k < M; k++) {
    const aIdx = mappedAcousticIdx[k];
    if (aIdx < 0) continue;
    const gIdx = acousticWords[aIdx].globalIdx;
    if (gIdx < firstGlobalIdx) firstGlobalIdx = gIdx;
    if (gIdx > lastGlobalIdx) lastGlobalIdx = gIdx;
    const oNorm = normalizeVi(officialWords[k].text);
    const aNorm = normalizeVi(acousticWords[aIdx].text);
    if ((oNorm === "anh" || oNorm === "em") && (aNorm === "anh" || aNorm === "em")) {
      pronounMatchedTotal++;
      if (oNorm !== aNorm) {
        pronounSwappedCount++;
        const acConf = acousticWords[aIdx].confidence;
        if (acConf === void 0 || !Number.isFinite(acConf) || acConf >= 0.55) {
          pronounStrongSwappedCount++;
        }
      }
    }
  }
  const isGenderSwappedCover = Boolean(
    options.inheritedGenderSwap || pronounSwappedCount >= 3 && pronounSwappedCount / Math.max(1, pronounMatchedTotal) >= 0.65 || !options.isCustomLyrics && pronounStrongSwappedCount >= 2 && pronounMatchedTotal === 2
  );
  const keepOfficialLine = /* @__PURE__ */ new Set();
  const lineBounds = /* @__PURE__ */ new Map();
  for (const [li, indices] of lineWordIndices.entries()) {
    const anchored = indices.filter((k) => mappedAcousticIdx[k] >= 0);
    const directMatches = anchored.filter((k) => mappedPairSim[k] >= 0.5);
    const strongMatches = anchored.filter((k) => mappedPairSim[k] >= 0.65);
    const directCoverage = directMatches.length / Math.max(1, indices.length);
    const refMatches = strongMatches.length >= 2 ? strongMatches : directMatches;
    const acPositions = refMatches.map((k) => mappedAcousticIdx[k]);
    const acSpan = acPositions.length > 0 ? Math.max(...acPositions) - Math.min(...acPositions) + 1 : 999;
    const acDensity = refMatches.length / Math.max(1, acSpan);
    const hasEnoughMatches = isLocalSlice && !options.allowPhoneticBoundary ? strongMatches.length >= 4 && acDensity >= 0.6 || strongMatches.length >= 3 && directCoverage >= 0.36 && acDensity >= 0.45 || strongMatches.length >= 2 && directMatches.length >= 4 && directCoverage >= 0.5 && acDensity >= 0.52 || indices.length <= 5 && strongMatches.length >= 2 && directCoverage >= 0.4 && acDensity >= 0.48 || indices.length <= 4 && directMatches.length >= 2 && directCoverage >= 0.5 && acDensity >= 0.5 || indices.length <= 2 && strongMatches.length >= 1 : strongMatches.length >= 4 && acDensity >= 0.65 || strongMatches.length >= 2 && directCoverage >= 0.34 && acDensity >= 0.42 || directMatches.length >= 2 && indices.length <= 5 && directCoverage >= 0.4 && acDensity >= 0.45 || indices.length <= 2 && directMatches.length >= 1;
    let passesLocalLexicalGuard = true;
    if (hasEnoughMatches && isLocalSlice && options.isCloudAsr && indices.length >= 4 && acPositions.length > 0) {
      const veryStrongMatches = anchored.filter((k) => {
        const oN = normalizeVi(officialWords[k].text);
        const aN = normalizeVi(acousticWords[mappedAcousticIdx[k]].text);
        return mappedPairSim[k] >= 0.85 || oN === aN || oN === "anh" && aN === "em" || oN === "em" && aN === "anh";
      });
      const vsRatio = veryStrongMatches.length / Math.max(1, indices.length);
      const lineAcLo = Math.max(0, Math.min(...acPositions) - 1);
      const lineAcHi = Math.min(N - 1, Math.max(...acPositions) + 1);
      const lineAcText = acousticWords.slice(lineAcLo, lineAcHi + 1).map((w) => w.text).join(" ");
      const lineM = computeLyricMatchMetrics(lineAcText, officialLines[li]?.text || "");
      passesLocalLexicalGuard = lineM.sharedBigramCount >= 1 || veryStrongMatches.length >= 3 && vsRatio >= 0.42;
    }
    if (hasEnoughMatches && passesLocalLexicalGuard) {
      keepOfficialLine.add(li);
      const starts = directMatches.map((k) => acousticWords[mappedAcousticIdx[k]].startTime);
      const ends = directMatches.map((k) => acousticWords[mappedAcousticIdx[k]].endTime);
      lineBounds.set(li, {
        start: Math.min(...starts),
        end: Math.max(...ends),
        count: indices.length
      });
    } else {
      for (const k of indices) {
        mappedAcousticIdx[k] = -1;
        isParodiedWord[k] = 0;
      }
    }
  }
  const vocalActivity = options.vocalActivity || null;
  const rescuedLines = /* @__PURE__ */ new Set();
  const sortedLineIds = [...lineWordIndices.keys()].sort((a, b) => a - b);
  let idxPos = 0;
  while (idxPos < sortedLineIds.length) {
    const li = sortedLineIds[idxPos];
    if (keepOfficialLine.has(li)) {
      idxPos++;
      continue;
    }
    const runStart = idxPos;
    while (idxPos < sortedLineIds.length && !keepOfficialLine.has(sortedLineIds[idxPos])) {
      idxPos++;
    }
    const missingLineIds = sortedLineIds.slice(runStart, idxPos);
    const prevKeptId = runStart > 0 ? sortedLineIds[runStart - 1] : null;
    const nextKeptId = idxPos < sortedLineIds.length ? sortedLineIds[idxPos] : null;
    if (prevKeptId !== null && nextKeptId !== null && missingLineIds.length >= 1) {
      const prevB = lineBounds.get(prevKeptId);
      const nextB = lineBounds.get(nextKeptId);
      if (prevB && nextB) {
        const gapSec = nextB.start - prevB.end;
        const missingWords = missingLineIds.reduce(
          (acc, id) => acc + (lineWordIndices.get(id)?.length || 0),
          0
        );
        const gapAcWords = acousticWords.filter(
          (w) => w.startTime >= prevB.end + 0.05 && w.endTime <= nextB.start - 0.05
        );
        let isDifferentSungSection = false;
        const isTightSingleLineGap = missingLineIds.length === 1 && gapSec <= Math.max(3.2, missingWords * 0.48) && gapAcWords.length <= missingWords + 2;
        const minCheckGapWords = isLocalSlice ? 4 : Math.max(5, Math.floor(missingWords * 0.4));
        if (gapAcWords.length >= 3) {
          const gapText = gapAcWords.map((w) => w.text).join(" ");
          const missingText = missingLineIds.map((id) => officialLines[id]?.text || "").join(" ");
          const gapOverlap = tokenOverlapRatio(gapText, missingText);
          const gapMetrics = computeLyricMatchMetrics(gapText, missingText);
          const gapConfs = gapAcWords.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
          const gapAvgConf = gapConfs.length > 0 ? gapConfs.reduce((a, b) => a + b, 0) / gapConfs.length : 0;
          const strongAsrDisagrees = gapConfs.length >= 3 && gapAvgConf >= 0.72 && !looksLikePureDjStutter(gapAcWords) && gapOverlap < 0.34 && gapMetrics.sharedBigramCount === 0;
          if (strongAsrDisagrees) {
            isDifferentSungSection = true;
          } else if (!isTightSingleLineGap && gapAcWords.length >= minCheckGapWords) {
            if (gapOverlap < (isLocalSlice ? 0.28 : 0.25) || gapAcWords.length >= (isLocalSlice ? 5 : 6) && gapMetrics.sharedBigramCount === 0 && gapMetrics.unigramMinOverlap < 0.36) {
              isDifferentSungSection = true;
            }
          }
        }
        let shouldRescue = false;
        const maxRescueWithVad = isLocalSlice ? 2 : 12;
        const maxRescueNoVad = isLocalSlice ? 1 : 6;
        const maxGapMult = isLocalSlice ? 0.65 : 0.85;
        const maxGapFloor = isLocalSlice ? 5 : 10;
        if (!isDifferentSungSection) {
          if (vocalActivity && missingLineIds.length <= maxRescueWithVad) {
            const activeSec = vocalActivity.getActiveSeconds(prevB.end, nextB.start);
            const activeRatio = vocalActivity.getActiveRatio(prevB.end, nextB.start);
            shouldRescue = activeRatio >= 0.55 && activeSec >= Math.max(0.65, missingWords * 0.14) && gapSec <= Math.max(maxGapFloor, missingWords * maxGapMult);
          } else if (!vocalActivity && missingLineIds.length <= maxRescueNoVad) {
            shouldRescue = gapSec >= Math.max(0.9, missingWords * 0.14) && gapSec <= Math.max(maxGapFloor, missingWords * maxGapMult);
          }
        }
        if (shouldRescue) {
          for (const midId of missingLineIds) {
            keepOfficialLine.add(midId);
            rescuedLines.add(midId);
            for (const k of lineWordIndices.get(midId) || []) {
              mappedAcousticIdx[k] = -1;
              isParodiedWord[k] = 0;
            }
          }
        }
      }
    } else if (!isLocalSlice && vocalActivity && missingLineIds.length === 1) {
      const missingWords = missingLineIds.reduce(
        (acc, id) => acc + (lineWordIndices.get(id)?.length || 0),
        0
      );
      const estDur = Math.max(1.4, missingWords * 0.34);
      if (prevKeptId === null && nextKeptId !== null) {
        const nextB = lineBounds.get(nextKeptId);
        if (nextB && nextB.start >= estDur * 0.7) {
          const winStart = Math.max(0, nextB.start - estDur - 0.3);
          const activeSec = vocalActivity.getActiveSeconds(winStart, nextB.start);
          const activeRatio = vocalActivity.getActiveRatio(winStart, nextB.start);
          if (activeRatio >= 0.72 && activeSec >= Math.max(1, missingWords * 0.2)) {
            for (const midId of missingLineIds) {
              keepOfficialLine.add(midId);
              rescuedLines.add(midId);
              for (const k of lineWordIndices.get(midId) || []) {
                mappedAcousticIdx[k] = -1;
                isParodiedWord[k] = 0;
              }
            }
          }
        }
      }
    }
  }
  if (isLocalSlice && keepOfficialLine.size > 0) {
    const isStrongBoundaryLine = (li, isDisconnected) => {
      if (rescuedLines.has(li)) return false;
      const indices = lineWordIndices.get(li) || [];
      if (indices.length === 0) return false;
      const strongMatches = indices.filter((k) => mappedAcousticIdx[k] >= 0 && mappedPairSim[k] >= 0.65);
      const veryStrongMatches = indices.filter((k) => mappedAcousticIdx[k] >= 0 && mappedPairSim[k] >= 0.78);
      const strongRatio = strongMatches.length / indices.length;
      const acIndices = indices.map((k) => mappedAcousticIdx[k]).filter((a) => a >= 0);
      if (acIndices.length === 0) return false;
      const minA = Math.max(0, Math.min(...acIndices) - 1);
      const maxA = Math.min(N - 1, Math.max(...acIndices) + 1);
      const localAcText = acousticWords.slice(minA, maxA + 1).map((w) => w.text).join(" ");
      const metrics = computeLyricMatchMetrics(localAcText, officialLines[li]?.text || "");
      if (isDisconnected) {
        return metrics.sharedBigramCount >= 2 || metrics.sharedBigramCount >= 1 && veryStrongMatches.length >= 3 && strongRatio >= 0.5 || veryStrongMatches.length >= 4 && strongRatio >= 0.55;
      }
      if (options.allowPhoneticBoundary) {
        if (strongMatches.length >= 3 && strongRatio >= 0.35) return true;
        if (metrics.sharedBigramCount >= 1 && strongMatches.length >= 2) return true;
        return indices.length <= 5 && strongMatches.length >= 2 && strongRatio >= 0.4;
      }
      if (veryStrongMatches.length >= 4 && strongRatio >= 0.5) return true;
      if (metrics.sharedBigramCount >= 1 && (strongMatches.length >= 2 || strongRatio >= 0.45)) {
        return true;
      }
      if (indices.length <= 4 && veryStrongMatches.length >= 2 && strongRatio >= 0.5) {
        return true;
      }
      return veryStrongMatches.length >= 3 && strongRatio >= 0.55;
    };
    const orderedKept = [...keepOfficialLine].sort((a, b) => a - b);
    while (orderedKept.length > 0) {
      const firstLi = orderedKept[0];
      const nextLi = orderedKept.length > 1 ? orderedKept[1] : null;
      const b0 = lineBounds.get(firstLi);
      const b1 = nextLi !== null ? lineBounds.get(nextLi) : void 0;
      const isDisconnected = nextLi !== null && nextLi - firstLi >= 2 && Boolean(b0 && b1 && b1.start - b0.end >= 2.2);
      if (isStrongBoundaryLine(firstLi, isDisconnected)) break;
      const dropLi = orderedKept.shift();
      keepOfficialLine.delete(dropLi);
      for (const k of lineWordIndices.get(dropLi) || []) {
        mappedAcousticIdx[k] = -1;
        isParodiedWord[k] = 0;
      }
    }
    while (orderedKept.length > 0) {
      const lastLi = orderedKept[orderedKept.length - 1];
      const prevLi = orderedKept.length > 1 ? orderedKept[orderedKept.length - 2] : null;
      const bLast = lineBounds.get(lastLi);
      const bPrev = prevLi !== null ? lineBounds.get(prevLi) : void 0;
      const isDisconnected = prevLi !== null && lastLi - prevLi >= 2 && Boolean(bLast && bPrev && bLast.start - bPrev.end >= 2.2);
      if (isStrongBoundaryLine(lastLi, isDisconnected)) break;
      const dropLi = orderedKept.pop();
      keepOfficialLine.delete(dropLi);
      for (const k of lineWordIndices.get(dropLi) || []) {
        mappedAcousticIdx[k] = -1;
        isParodiedWord[k] = 0;
      }
    }
  }
  const wordTimings = new Array(M).fill(null);
  for (let k = 0; k < M; k++) {
    if (!keepOfficialLine.has(officialWords[k].lineIdx)) continue;
    const aIdx = mappedAcousticIdx[k];
    if (aIdx >= 0) {
      wordTimings[k] = {
        startTime: acousticWords[aIdx].startTime,
        endTime: acousticWords[aIdx].endTime,
        role: acousticWords[aIdx].role
      };
    }
  }
  const maxAudioSec = vocalActivity?.durationSec || Number.MAX_SAFE_INTEGER;
  const assignEvenSpan = (indices, tStart, tEnd, role) => {
    if (indices.length === 0) return;
    const safeStart = Math.max(0, tStart);
    const effSpan = Math.max(0.06 * indices.length, tEnd - safeStart);
    const step = effSpan / indices.length;
    for (let idx = 0; idx < indices.length; idx++) {
      const st = safeStart + idx * step;
      const et = safeStart + (idx + 1) * step;
      wordTimings[indices[idx]] = {
        startTime: Number(st.toFixed(3)),
        endTime: Number(Math.max(st + 0.05, et).toFixed(3)),
        role
      };
    }
  };
  for (let k = 0; k < M; k++) {
    if (!keepOfficialLine.has(officialWords[k].lineIdx)) continue;
    if (wordTimings[k]) continue;
    let prev = k - 1;
    while (prev >= 0 && (!keepOfficialLine.has(officialWords[prev].lineIdx) || !wordTimings[prev])) prev--;
    let next = k + 1;
    while (next < M && (!keepOfficialLine.has(officialWords[next].lineIdx) || !wordTimings[next])) next++;
    const gapKept = [];
    for (let u = Math.max(0, prev + 1); u < Math.min(M, next); u++) {
      if (keepOfficialLine.has(officialWords[u].lineIdx) && !wordTimings[u]) {
        gapKept.push(u);
      }
    }
    if (gapKept.length === 0) continue;
    if (prev >= 0 && next < M) {
      const gapCount = gapKept.length;
      const prevLine = officialWords[prev].lineIdx;
      const nextLine = officialWords[next].lineIdx;
      const prevRole = wordTimings[prev].role;
      const nextRole = wordTimings[next].role;
      const spanStart = wordTimings[prev].endTime;
      const spanEnd = wordTimings[next].startTime;
      const availableGap = spanEnd - spanStart;
      if (gapCount === 1) {
        const onlyIdx = gapKept[0];
        const onlyLine = officialWords[onlyIdx].lineIdx;
        const lineFirstWord = (lineWordIndices.get(onlyLine) || [])[0];
        const nextWordDur = wordTimings[next].endTime - wordTimings[next].startTime;
        const prevDirectlyMatched = mappedAcousticIdx[prev] >= 0 && mappedPairSim[prev] >= 0.6;
        if (prevDirectlyMatched && onlyIdx === lineFirstWord && prevLine !== onlyLine && nextLine === onlyLine && !rescuedLines.has(onlyLine) && availableGap < 0.06 && nextWordDur < 0.55 && LEADING_FILLER_NORM_SET.has(normalizeVi(officialWords[onlyIdx].text))) {
          continue;
        }
      }
      const maxNaturalSpan = Math.max(3.5, gapCount * 0.95);
      if (availableGap > maxNaturalSpan) {
        const prevTail = gapKept.filter((u) => officialWords[u].lineIdx === prevLine);
        const nextHead = gapKept.filter((u) => officialWords[u].lineIdx === nextLine && prevLine !== nextLine);
        const middleRescued = gapKept.filter(
          (u) => officialWords[u].lineIdx !== prevLine && officialWords[u].lineIdx !== nextLine
        );
        let midStart = spanStart;
        let midEnd = spanEnd;
        if (prevTail.length > 0) {
          const tailEnd = Math.min(spanEnd - 0.1, spanStart + prevTail.length * 0.28);
          assignEvenSpan(prevTail, spanStart, tailEnd, prevRole);
          midStart = tailEnd + 0.05;
        }
        if (nextHead.length > 0) {
          const headStart = Math.max(midStart + 0.05, spanEnd - nextHead.length * 0.28);
          assignEvenSpan(nextHead, headStart, spanEnd, nextRole);
          midEnd = headStart - 0.05;
        }
        if (middleRescued.length > 0) {
          assignEvenSpan(middleRescued, midStart, Math.max(midStart + 0.1, midEnd), prevRole);
        }
      } else if (availableGap >= 0.05 * gapCount) {
        assignEvenSpan(gapKept, spanStart, spanEnd, prevRole);
      } else {
        const prevStart = wordTimings[prev].startTime;
        const nextEnd = wordTimings[next].endTime;
        const sameLineAll = prevLine === nextLine;
        const allOnPrevLine = gapKept.every((u) => officialWords[u].lineIdx === prevLine);
        const allOnNextLine = gapKept.every((u) => officialWords[u].lineIdx === nextLine);
        if (sameLineAll) {
          const combined = [prev, ...gapKept, next];
          assignEvenSpan(combined, prevStart, nextEnd, prevRole);
        } else if (allOnPrevLine) {
          const combined = [prev, ...gapKept];
          assignEvenSpan(combined, prevStart, Math.max(wordTimings[prev].endTime, spanEnd), prevRole);
        } else if (allOnNextLine) {
          const combined = [...gapKept, next];
          assignEvenSpan(combined, Math.min(spanStart, wordTimings[next].startTime), nextEnd, nextRole);
        } else {
          const combined = [prev, ...gapKept, next];
          assignEvenSpan(combined, prevStart, nextEnd, prevRole);
        }
      }
    } else if (prev >= 0 && next >= M) {
      const spanStart = wordTimings[prev].endTime;
      const targetEnd = Math.min(maxAudioSec, spanStart + gapKept.length * 0.28);
      assignEvenSpan(gapKept, spanStart, Math.max(spanStart + 0.06 * gapKept.length, targetEnd), wordTimings[prev].role);
    } else if (prev < 0 && next < M) {
      const spanEnd = wordTimings[next].startTime;
      const targetStart = Math.max(0, spanEnd - gapKept.length * 0.28);
      assignEvenSpan(gapKept, targetStart, Math.max(targetStart + 0.06 * gapKept.length, spanEnd), wordTimings[next].role);
    }
  }
  const lines = [];
  const consumedGlobalIndices = [];
  let cursor = 0;
  officialLines.forEach((ol, lineIdx) => {
    const toks = tokenizeLyricWords(ol.text);
    const sylls = [];
    let lineRole = defaultRole;
    const lineStartCursor = cursor;
    let lineHasGenderNounParody = false;
    for (let t = 0; t < toks.length; t++) {
      if (isParodiedWord[lineStartCursor + t]) {
        lineHasGenderNounParody = true;
        break;
      }
    }
    const lineNormText = normalizeVi(ol.text);
    const blockEmToAnhSwap = !lineHasGenderNounParody && /\b(?:theo chong|lay chong|nha chong|lam dau|co dau)\b/.test(lineNormText);
    const blockAnhToEmSwap = !lineHasGenderNounParody && /\b(?:cuoi vo|lay vo|chu re|thang toi)\b/.test(lineNormText);
    for (let t = 0; t < toks.length; t++) {
      const wIdx = cursor++;
      if (!keepOfficialLine.has(lineIdx)) continue;
      const wt = wordTimings[wIdx];
      if (!wt) continue;
      if (sylls.length === 0) lineRole = wt.role;
      let displayTok = toks[t];
      const oNorm = normalizeVi(displayTok);
      const aIdx = mappedAcousticIdx[wIdx];
      if (aIdx >= 0) {
        consumedGlobalIndices.push(acousticWords[aIdx].globalIdx);
      }
      if (isParodiedWord[wIdx] && aIdx >= 0) {
        const canonical = canonicalizeGenderNounParody(displayTok, acousticWords[aIdx].text);
        displayTok = canonical || matchCapitalization(displayTok, acousticWords[aIdx].text);
      } else if (oNorm === "anh" || oNorm === "em") {
        if (isGenderSwappedCover && !(oNorm === "em" && blockEmToAnhSwap) && !(oNorm === "anh" && blockAnhToEmSwap)) {
          displayTok = swapAnhEmWord(displayTok);
        }
      }
      sylls.push({
        text: displayTok,
        startTime: Number(wt.startTime.toFixed(3)),
        endTime: Number(Math.max(wt.startTime + 0.05, wt.endTime).toFixed(3)),
        durationCs: Math.max(5, Math.round((wt.endTime - wt.startTime) * 100))
      });
    }
    if (sylls.length > 0) {
      lines.push({
        lineIndex: lines.length + 1,
        role: lineRole,
        text: sylls.map((s) => s.text).join(" "),
        startTime: sylls[0].startTime,
        endTime: sylls[sylls.length - 1].endTime,
        syllables: sylls
      });
    }
  });
  const firstKeptOfficialLineIdx = keepOfficialLine.size > 0 ? Math.min(...keepOfficialLine) : Number.MAX_SAFE_INTEGER;
  const lastKeptOfficialLineIdx = keepOfficialLine.size > 0 ? Math.max(...keepOfficialLine) : -1;
  const keptFirstGlobalIdx = consumedGlobalIndices.length > 0 ? Math.min(...consumedGlobalIndices) : firstGlobalIdx;
  const keptLastGlobalIdx = consumedGlobalIndices.length > 0 ? Math.max(...consumedGlobalIndices) : lastGlobalIdx;
  return {
    lines,
    consumedGlobalIndices,
    firstGlobalIdx: keptFirstGlobalIdx,
    lastGlobalIdx: keptLastGlobalIdx,
    firstKeptOfficialLineIdx,
    lastKeptOfficialLineIdx,
    matchedCount,
    isGenderSwappedCover,
    confirmedWordNorms: confirmedOfficialWordNorms
  };
}
function findBestRepeatedOfficialBlock(officialWords, seg, opts = {}) {
  const M = officialWords.length;
  const K = seg.length;
  if (M < 4 || K < 4) return null;
  if (M * K > 15e5) return null;
  const strict = Boolean(opts.strictBoundaries);
  const GAP = strict ? -1.15 : -0.55;
  const score = Array.from({ length: M + 1 }, () => new Float32Array(K + 1));
  const back = Array.from({ length: M + 1 }, () => new Uint8Array(K + 1));
  const oNorms = officialWords.map((w) => normalizeVi(w.text));
  const aNorms = seg.map((w) => normalizeVi(w.text));
  const simMemo = /* @__PURE__ */ new Map();
  const fastSim = (iIdx, jIdx) => {
    const on = oNorms[iIdx];
    const an = aNorms[jIdx];
    if (!on || !an) return 0;
    if (on === an) return 1;
    if (on === "anh" && an === "em" || on === "em" && an === "anh") return 0.72;
    const key = `${on}|${an}`;
    let cached = simMemo.get(key);
    if (cached === void 0) {
      cached = wordSimilarity(officialWords[iIdx].text, seg[jIdx].text);
      simMemo.set(key, cached);
    }
    return cached;
  };
  let bestScore = 0;
  let bestI = 0;
  let bestJ = 0;
  for (let i2 = 1; i2 <= M; i2++) {
    for (let j2 = 1; j2 <= K; j2++) {
      const sim = fastSim(i2 - 1, j2 - 1);
      const reward = strict ? sim >= 0.8 ? sim * 2.5 : sim >= 0.65 ? sim * 2 : sim >= 0.5 ? 0.15 : -1.55 : sim >= 0.65 ? sim * 2.8 : sim >= 0.5 ? 0.5 : -0.75 + sim * 0.6;
      const diag = score[i2 - 1][j2 - 1] + reward;
      const up = score[i2 - 1][j2] + GAP;
      const left = score[i2][j2 - 1] + GAP;
      let val = 0;
      let dir = 0;
      if (diag > val) {
        val = diag;
        dir = 1;
      }
      if (up > val) {
        val = up;
        dir = 2;
      }
      if (left > val) {
        val = left;
        dir = 3;
      }
      score[i2][j2] = val;
      back[i2][j2] = dir;
      if (val > bestScore) {
        bestScore = val;
        bestI = i2;
        bestJ = j2;
      }
    }
  }
  const minScoreFloor = (opts.minStrongWords ?? 8) <= 5 ? 6.5 : 8.5;
  if (bestScore < minScoreFloor || bestI === 0 || bestJ === 0) return null;
  const traceSteps = [];
  let i = bestI;
  let j = bestJ;
  while (i > 0 && j > 0 && score[i][j] > 0) {
    const dir = back[i][j];
    const stepScore = score[i][j];
    if (dir === 1) {
      const sim = fastSim(i - 1, j - 1);
      traceSteps.push({
        oIdx: i - 1,
        sIdx: j - 1,
        score: stepScore,
        isMatch: sim >= 0.5,
        isStrong: sim >= 0.65,
        dir
      });
      i--;
      j--;
    } else if (dir === 2) {
      traceSteps.push({ oIdx: i - 1, sIdx: -1, score: stepScore, isMatch: false, isStrong: false, dir });
      i--;
    } else if (dir === 3) {
      traceSteps.push({ oIdx: -1, sIdx: j - 1, score: stepScore, isMatch: false, isStrong: false, dir });
      j--;
    } else {
      break;
    }
  }
  if (traceSteps.length === 0) return null;
  traceSteps.reverse();
  let activeSteps = traceSteps;
  let effectiveScore = bestScore;
  if (strict && traceSteps.length >= 16) {
    const subRanges = [];
    let segBegin = 0;
    let peakIdx = 0;
    let peakScore = traceSteps[0].score;
    let troughIdx = 0;
    let troughScore = traceSteps[0].score;
    for (let t = 1; t < traceSteps.length; t++) {
      const sc = traceSteps[t].score;
      if (sc < troughScore) {
        troughScore = sc;
        troughIdx = t;
      } else if (sc >= troughScore + 8 && peakScore - troughScore >= 13) {
        let valleyAcCount = 0;
        let firstValleyAc = -1;
        let lastValleyAc = -1;
        for (let v = peakIdx + 1; v <= troughIdx; v++) {
          const sIdx = traceSteps[v].sIdx;
          if (sIdx >= 0) {
            valleyAcCount++;
            if (firstValleyAc < 0) firstValleyAc = sIdx;
            lastValleyAc = sIdx;
          }
        }
        const valleyDur = firstValleyAc >= 0 && lastValleyAc >= firstValleyAc ? seg[lastValleyAc].endTime - seg[firstValleyAc].startTime : 0;
        if (valleyAcCount >= 10 && valleyDur >= 3) {
          const baseScore = segBegin > 0 ? traceSteps[segBegin - 1].score : 0;
          subRanges.push({ lo: segBegin, hi: peakIdx, gain: peakScore - baseScore });
          segBegin = troughIdx + 1;
          peakIdx = t;
          peakScore = sc;
          troughIdx = t;
          troughScore = sc;
          continue;
        }
      }
      if (sc > peakScore) {
        peakScore = sc;
        peakIdx = t;
        troughScore = sc;
        troughIdx = t;
      }
    }
    if (segBegin < traceSteps.length) {
      const baseScore = segBegin > 0 ? traceSteps[segBegin - 1].score : 0;
      subRanges.push({
        lo: segBegin,
        hi: traceSteps.length - 1,
        gain: traceSteps[traceSteps.length - 1].score - baseScore
      });
    }
    if (subRanges.length > 1) {
      subRanges.sort((a, b) => b.gain - a.gain);
      const bestRange = subRanges[0];
      let lo = bestRange.lo;
      let hi = bestRange.hi;
      while (lo < hi && !traceSteps[lo].isMatch) lo++;
      while (hi > lo && !traceSteps[hi].isMatch) hi--;
      if (hi >= lo && traceSteps[lo].isMatch) {
        activeSteps = traceSteps.slice(lo, hi + 1);
        effectiveScore = Math.max(0, bestRange.gain);
      }
    }
  }
  let matchedWords = 0;
  let strongMatchedWords = 0;
  let consecutiveStrongPairs = 0;
  let prevWasStrongDiag = false;
  let offStart = Number.MAX_SAFE_INTEGER;
  let offEnd = -1;
  let segStart = Number.MAX_SAFE_INTEGER;
  let segEnd = -1;
  for (const st of activeSteps) {
    if (st.oIdx >= 0) {
      if (st.oIdx < offStart) offStart = st.oIdx;
      if (st.oIdx > offEnd) offEnd = st.oIdx;
    }
    if (st.sIdx >= 0) {
      if (st.sIdx < segStart) segStart = st.sIdx;
      if (st.sIdx > segEnd) segEnd = st.sIdx;
    }
    if (st.dir === 1) {
      if (st.isMatch) matchedWords++;
      if (st.isStrong) {
        strongMatchedWords++;
        if (prevWasStrongDiag) consecutiveStrongPairs++;
        prevWasStrongDiag = true;
      } else {
        prevWasStrongDiag = false;
      }
    } else {
      prevWasStrongDiag = false;
    }
  }
  if (offStart > offEnd || segStart > segEnd || effectiveScore < minScoreFloor) return null;
  const dur = seg[segEnd].endTime - seg[segStart].startTime;
  const offSpan = Math.max(1, offEnd - offStart + 1);
  const segSpan = Math.max(1, segEnd - segStart + 1);
  const minSpanLen = Math.min(offSpan, segSpan);
  const maxSpanLen = Math.max(offSpan, segSpan);
  const matchRatio = matchedWords / minSpanLen;
  const strongRatio = strongMatchedWords / minSpanLen;
  const symmetricStrongRatio = strongMatchedWords / maxSpanLen;
  const startLine = officialWords[offStart].lineIdx;
  const endLine = officialWords[offEnd].lineIdx;
  const minStrongWords = opts.minStrongWords ?? 8;
  const minStrongRatio = opts.minStrongRatio ?? 0.45;
  const minMatchRatio = opts.minMatchRatio ?? 0.5;
  const minDur = opts.minDur ?? 1.8;
  const minConsecutivePairs = opts.minConsecutivePairs ?? 3;
  const allowSingleLine = Boolean(opts.allowSingleLine) || strongMatchedWords >= 10;
  if (strongMatchedWords < minStrongWords || strongRatio < minStrongRatio || symmetricStrongRatio < (strict ? 0.34 : 0.28) || consecutiveStrongPairs < minConsecutivePairs || !allowSingleLine && endLine - startLine < 1 || matchRatio < minMatchRatio || dur < minDur) {
    return null;
  }
  return {
    startLine,
    endLine,
    segStart,
    segEnd,
    matchedWords,
    strongMatchedWords,
    matchRatio,
    strongRatio,
    score: effectiveScore
  };
}

// server/brain/lyricsCache.mjs
import crypto7 from "crypto";
import fs32 from "fs";
import path32 from "path";
var DEFAULT_LYRICS_CACHE_TTL_MS = 24 * 60 * 60 * 1e3;
var MAX_LYRICS_CACHE_ENTRIES = 2e3;
var BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
function hashLyricsCacheKey(namespace, normalizedInput) {
  return crypto7.createHash("sha256").update(`${namespace}:${normalizedInput}`).digest("hex").slice(0, 32);
}
function writeJsonAtomic(filePath, payload) {
  const dir = path32.dirname(filePath);
  fs32.mkdirSync(dir, { recursive: true });
  const tmpPath = path32.join(
    dir,
    `.${path32.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`
  );
  const json = typeof payload === "string" ? payload : JSON.stringify(payload);
  try {
    fs32.writeFileSync(tmpPath, json, "utf8");
    try {
      fs32.renameSync(tmpPath, filePath);
    } catch {
      fs32.writeFileSync(filePath, json, "utf8");
    }
  } finally {
    try {
      if (fs32.existsSync(tmpPath)) fs32.unlinkSync(tmpPath);
    } catch {
    }
  }
}
var sharedDiskJsonCaches = /* @__PURE__ */ new Map();
function getDiskStatMeta(filePath) {
  try {
    if (!fs32.existsSync(filePath)) return { mtimeMs: -1, size: -1 };
    const st = fs32.statSync(filePath);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return { mtimeMs: -1, size: -1 };
  }
}
function loadSharedDiskCache(cacheFile, nowMs, parseLegacyEntry) {
  const resolved = path32.resolve(cacheFile);
  const diskMeta = getDiskStatMeta(resolved);
  const mem = sharedDiskJsonCaches.get(resolved);
  if (mem && mem.loadedMtimeMs === diskMeta.mtimeMs && mem.loadedSize === diskMeta.size) {
    const filtered = /* @__PURE__ */ new Map();
    for (const [k, rec] of mem.entries.entries()) {
      if (typeof rec.expiresAt !== "number" || nowMs < rec.expiresAt) {
        filtered.set(k, rec);
      }
    }
    return filtered;
  }
  const entries = /* @__PURE__ */ new Map();
  if (diskMeta.mtimeMs >= 0) {
    try {
      const parsed = JSON.parse(fs32.readFileSync(resolved, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.version === 2 && parsed.entries && typeof parsed.entries === "object" && !Array.isArray(parsed.entries)) {
          for (const [k, rawRec] of Object.entries(parsed.entries)) {
            if (!rawRec || typeof rawRec !== "object") continue;
            const rec = rawRec;
            if (typeof rec.expiresAt !== "number" || nowMs < rec.expiresAt) {
              entries.set(k, rec);
            }
          }
        } else if (parseLegacyEntry) {
          for (const [k, rawVal] of Object.entries(parsed)) {
            const converted = parseLegacyEntry(k, rawVal, nowMs);
            if (converted) {
              entries.set(converted[0], converted[1]);
            }
          }
        }
      }
    } catch {
    }
  }
  sharedDiskJsonCaches.set(resolved, {
    loadedMtimeMs: diskMeta.mtimeMs,
    loadedSize: diskMeta.size,
    entries
  });
  return new Map(entries);
}
function saveSharedDiskCache(cacheFile, entries, nowMs) {
  for (const [k, rec] of entries.entries()) {
    if (typeof rec.expiresAt === "number" && nowMs >= rec.expiresAt) {
      entries.delete(k);
    }
  }
  if (entries.size > MAX_LYRICS_CACHE_ENTRIES) {
    const sorted = [...entries.entries()].sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
    const toRemove = sorted.length - MAX_LYRICS_CACHE_ENTRIES;
    for (let i = 0; i < toRemove; i++) {
      entries.delete(sorted[i][0]);
    }
  }
  const resolved = path32.resolve(cacheFile);
  try {
    writeJsonAtomic(resolved, {
      version: 2,
      entries: Object.fromEntries(entries.entries())
    });
    const diskMeta = getDiskStatMeta(resolved);
    sharedDiskJsonCaches.set(resolved, {
      loadedMtimeMs: diskMeta.mtimeMs,
      loadedSize: diskMeta.size,
      entries
    });
  } catch {
  }
}
function isTransientHttpStatus(status, networkError) {
  if (networkError) return true;
  if (!status || status === 429 || status >= 500) return true;
  return false;
}
async function fetchJsonWithStatus(url, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "KaraStudio-AI/1.0" }
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null, networkError: false };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data, networkError: false };
  } catch {
    return { ok: false, status: 0, data: null, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}
async function fetchTextWithTimeout(url, timeoutMs = 4500, extraHeaders = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8",
        ...extraHeaders
      }
    });
    const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    const cookies = setCookies.map((c) => c.split(";")[0]).join("; ");
    if (!res.ok) return { ok: false, text: "", cookies, status: res.status, networkError: false };
    return { ok: true, text: await res.text(), cookies, status: res.status, networkError: false };
  } catch {
    return { ok: false, text: "", cookies: "", status: 0, networkError: true };
  } finally {
    clearTimeout(timer);
  }
}
function decodeHtmlEntities(str) {
  if (!str) return "";
  return str.replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
    const cp = parseInt(hex, 16);
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
  }).replace(/&#(\d+);/g, (_, dec) => {
    const cp = parseInt(dec, 10);
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
  }).replace(/&amp;/g, "&");
}
var LrclibCache = class {
  cacheFile;
  ttlMs;
  negativeTtlMs;
  now;
  constructor(tempDir, options = {}) {
    this.cacheFile = path32.join(tempDir, "lrclib_cache.json");
    this.ttlMs = options.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
    this.negativeTtlMs = options.negativeTtlMs ?? options.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }
  normalizeHintKey(songHint) {
    const { title, artist, nfc } = extractSongMetadata(songHint);
    return normalizeVi(`${title} ${artist}`).trim() || normalizeVi(nfc).trim();
  }
  getEntries() {
    const nowMs = this.now();
    return loadSharedDiskCache(this.cacheFile, nowMs, (legacyKey, rawVal, ts) => {
      if (!rawVal || typeof rawVal !== "object") return null;
      const cand = rawVal;
      if (typeof cand.plainLyrics !== "string" && typeof cand.syncedLyrics !== "string") return null;
      const hashKey = hashLyricsCacheKey("single", legacyKey);
      return [
        hashKey,
        {
          kind: "single",
          query: legacyKey,
          cachedAt: ts,
          expiresAt: ts + this.ttlMs,
          negative: false,
          candidate: cand
        }
      ];
    });
  }
  get(songHint) {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return null;
    const nowMs = this.now();
    const entries = this.getEntries();
    const rec = entries.get(hashLyricsCacheKey("single", normKey));
    if (!rec || rec.kind !== "single" || rec.negative || nowMs >= rec.expiresAt) {
      return null;
    }
    return rec.candidate || null;
  }
  set(songHint, cand) {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return;
    const nowMs = this.now();
    const entries = this.getEntries();
    entries.set(hashLyricsCacheKey("single", normKey), {
      kind: "single",
      query: normKey,
      cachedAt: nowMs,
      expiresAt: nowMs + this.ttlMs,
      negative: false,
      candidate: cand
    });
    saveSharedDiskCache(this.cacheFile, entries, nowMs);
  }
  getPool(songHint, scope = "full") {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return null;
    const nowMs = this.now();
    const entries = this.getEntries();
    const rec = entries.get(hashLyricsCacheKey("pool", `${scope}:${normKey}`));
    if (!rec || rec.kind !== "pool" || nowMs >= rec.expiresAt) {
      return null;
    }
    return {
      hit: true,
      candidates: Array.isArray(rec.candidates) ? [...rec.candidates] : [],
      negative: Boolean(rec.negative)
    };
  }
  setPool(songHint, candidates, options = {}) {
    const normKey = this.normalizeHintKey(songHint);
    if (!normKey) return;
    const scope = options.scope || "full";
    const isNegative = Boolean(options.isNegative);
    const nowMs = this.now();
    const entries = this.getEntries();
    entries.set(hashLyricsCacheKey("pool", `${scope}:${normKey}`), {
      kind: "pool",
      query: `${scope}:${normKey}`,
      cachedAt: nowMs,
      expiresAt: nowMs + (isNegative ? this.negativeTtlMs : this.ttlMs),
      negative: isNegative,
      candidates: isNegative ? [] : [...candidates]
    });
    saveSharedDiskCache(this.cacheFile, entries, nowMs);
  }
  getSearchJson(url) {
    const cleanUrl = (url || "").trim();
    if (!cleanUrl) return null;
    const nowMs = this.now();
    const entries = this.getEntries();
    const rec = entries.get(hashLyricsCacheKey("search_json", cleanUrl));
    if (!rec || rec.kind !== "search_json" || nowMs >= rec.expiresAt) {
      return null;
    }
    return {
      hit: true,
      data: rec.data,
      negative: Boolean(rec.negative)
    };
  }
  setSearchJson(url, data, isNegative = false) {
    const cleanUrl = (url || "").trim();
    if (!cleanUrl) return;
    const nowMs = this.now();
    const entries = this.getEntries();
    entries.set(hashLyricsCacheKey("search_json", cleanUrl), {
      kind: "search_json",
      query: cleanUrl,
      cachedAt: nowMs,
      expiresAt: nowMs + (isNegative ? this.negativeTtlMs : this.ttlMs),
      negative: isNegative,
      data: isNegative ? [] : data
    });
    saveSharedDiskCache(this.cacheFile, entries, nowMs);
  }
};
async function fetchLrclibSearchJsonCached(trackName, tempDir, timeoutMs = 3500) {
  const q = (trackName || "").trim();
  if (!q) return null;
  const lrcUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`;
  const cache = tempDir ? new LrclibCache(tempDir) : null;
  const cachedJson = cache?.getSearchJson(lrcUrl);
  if (cachedJson) return cachedJson.data;
  const res = await fetchJsonWithStatus(lrcUrl, timeoutMs);
  if (res.ok) {
    cache?.setSearchJson(lrcUrl, res.data, Array.isArray(res.data) && res.data.length === 0);
    return res.data;
  }
  if (!isTransientHttpStatus(res.status, res.networkError)) {
    cache?.setSearchJson(lrcUrl, [], true);
  }
  return null;
}

// server/brain/lyricsAligner.mjs
import path42 from "path";
function splitLongPlainLyricLine(line) {
  const words = line.split(/\s+/).filter(Boolean);
  if (words.length < 12) return [line];
  const parts = line.split(/(?<=[,;?!])\s+/).map((p) => p.replace(/[,;]$/, "").trim()).filter(Boolean);
  if (parts.length < 2) return [line];
  const merged = [];
  for (const part of parts) {
    if (merged.length > 0 && part.split(/\s+/).length < 3) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}, ${part}`;
    } else if (merged.length > 0 && merged[merged.length - 1].split(/\s+/).length < 3) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}, ${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged.length > 0 ? merged : [line];
}
function sanitizeOnlineLyricLine(rawLine) {
  let s = String(rawLine || "").trim();
  if (!s) return "";
  s = s.replace(/\s*[\[(]\s*(?:[ưứừửữựơớờởỡợaáàảãạôốồổỗộoóòỏõọuúùủũụiíìỉĩịeéèẻẽẹêếềểễệh]{1,4}(?:\s*[ưứừửữựơớờởỡợaáàảãạôốồổỗộoóòỏõọuúùủũụiíìỉĩịeéèẻẽẹêếềểễệh]{1,4})*[\s.…~-]*|x\s*\d+|\d+\s*x|\d+\s*lần)\s*[\])][,.;!?]*/gi, " ");
  s = s.replace(new RegExp("(\\.{2,}|…)(?=\\p{L})", "gu"), "$1 ");
  const leadVocM = s.match(new RegExp("^(?:(?:[ưứừửữựơớờởỡợaáàảãạôốồổỗộoóòỏõọh]{1,3}[\\s.,…~-]*){4,})(\\p{L}.*)$", "iu"));
  if (leadVocM && leadVocM[1]) {
    const rest = leadVocM[1].trim();
    if (tokenizeLyricWords(rest).length >= 2) {
      s = capitalizeFirstChar(rest);
    }
  }
  s = s.replace(/\s{2,}/g, " ").replace(/^[,;.\-–—…\s]+/, "").trim();
  return s;
}
function cleanLyricsVnText(rawText) {
  const cleanedLines = [];
  const normalized = decodeHtmlEntities(rawText || "").replace(/\r\n?/g, "\n");
  for (const rawLine of normalized.split("\n")) {
    const line = sanitizeOnlineLyricLine(stripChordNotationFromLine(rawLine));
    if (!line) continue;
    if (isMetadataCreditLine(line)) continue;
    if (/^[-_=*~•·.…]{3,}$/.test(line)) continue;
    for (const seg of splitLongPlainLyricLine(line)) {
      const finalSeg = sanitizeOnlineLyricLine(seg.replace(/[.]+$/, "").trim());
      if (finalSeg && !isMetadataCreditLine(finalSeg)) {
        cleanedLines.push(finalSeg);
      }
    }
  }
  return cleanedLines.join("\n");
}
function parseLyricsVnSearchHtml(html) {
  if (!html) return [];
  const urls = [];
  const seen = /* @__PURE__ */ new Set();
  const re = /href="((?:https?:\/\/lyrics\.vn)?\/lyrics\/[a-z0-9-]+\.html)"/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rawUrl = m[1].startsWith("http") ? m[1] : `https://lyrics.vn${m[1]}`;
    if (!seen.has(rawUrl)) {
      seen.add(rawUrl);
      urls.push(rawUrl);
    }
  }
  return urls;
}
function extractLyricsVnSongFromHtml(html, url) {
  if (!html) return null;
  let trackName = "";
  let artistName = "";
  const ldRegex = /<script\s+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(ldMatch[1]);
      const graph = Array.isArray(parsed?.["@graph"]) ? parsed["@graph"] : [parsed];
      const comp = graph.find((node) => node?.["@type"] === "MusicComposition");
      if (comp) {
        if (typeof comp.name === "string") trackName = comp.name.trim();
        const personMap = /* @__PURE__ */ new Map();
        for (const node of graph) {
          if ((node?.["@type"] === "Person" || node?.["@type"] === "MusicGroup") && typeof node["@id"] === "string" && typeof node.name === "string") {
            personMap.set(node["@id"], node.name.trim());
          }
        }
        const resolveRef = (ref) => {
          if (!ref) return "";
          const first = Array.isArray(ref) ? ref[0] : ref;
          if (typeof first === "string") return personMap.get(first) || first;
          if (typeof first === "object" && first !== null) {
            const obj = first;
            if (typeof obj.name === "string") return obj.name.trim();
            if (typeof obj["@id"] === "string") return personMap.get(obj["@id"]) || "";
          }
          return "";
        };
        artistName = resolveRef(comp.byArtist) || resolveRef(comp.composer);
        break;
      }
    } catch {
    }
  }
  if (!trackName) {
    const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1M) {
      trackName = decodeHtmlEntities(h1M[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    }
  }
  let rawLyrics = "";
  const artSnapM = html.match(/<article[^>]*wire:snapshot="([^"]+)"/i);
  if (artSnapM) {
    try {
      const snap = JSON.parse(decodeHtmlEntities(artSnapM[1]));
      if (typeof snap?.data?.displayContent === "string" && snap.data.displayContent.trim().length > 20) {
        rawLyrics = snap.data.displayContent;
      }
    } catch {
    }
  }
  if (!rawLyrics) {
    const dtlIdx = html.indexOf('id="lyr-dtl"');
    if (dtlIdx >= 0) {
      const openEnd = html.indexOf(">", dtlIdx);
      const closeSection = html.indexOf("</section>", openEnd);
      if (openEnd > 0 && closeSection > openEnd) {
        const snippet = html.slice(openEnd + 1, closeSection);
        const divEnd = snippet.lastIndexOf("</div>");
        const inner = divEnd > 0 ? snippet.slice(0, divEnd) : snippet;
        rawLyrics = inner.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li)>/gi, "\n").replace(/<[^>]+>/g, "");
      }
    }
  }
  const plainLyrics = cleanLyricsVnText(rawLyrics);
  if (plainLyrics.length <= 40) return null;
  return {
    trackName: trackName || void 0,
    artistName: artistName || void 0,
    plainLyrics,
    source: "lyrics.vn",
    sourceUrl: url
  };
}
function isLyricsVnScraperBlocked() {
  return process.env.KARASTUDIO_COMMERCIAL_MODE === "1" && process.env.KARASTUDIO_ALLOW_HTML_SCRAPERS !== "1";
}
async function searchLyricsVnUrlsInternal(query, timeoutMs = 5500, tempDir, cacheOptions) {
  if (isLyricsVnScraperBlocked()) return { urls: [], transientError: false };
  const q = (query || "").trim();
  if (!q) return { urls: [], transientError: false };
  const nowMs = cacheOptions?.now ? cacheOptions.now() : Date.now();
  const ttlMs = cacheOptions?.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
  const cacheFile = tempDir ? path42.join(tempDir, "lyricsvn_cache.json") : "";
  const normQ = normalizeVi(q) || q.toLowerCase();
  const cacheKey = hashLyricsCacheKey("lvn:search", normQ);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    const hit = entries.get(cacheKey);
    if (hit && hit.kind === "search" && nowMs < hit.expiresAt) {
      return {
        urls: Array.isArray(hit.urls) ? [...hit.urls] : [],
        transientError: false
      };
    }
  }
  const writeSearchCache = (urls, isNegative) => {
    if (!cacheFile) return;
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    entries.set(cacheKey, {
      kind: "search",
      cachedAt: nowMs,
      expiresAt: nowMs + ttlMs,
      negative: isNegative,
      urls: isNegative ? [] : [...urls]
    });
    saveSharedDiskCache(cacheFile, entries, nowMs);
  };
  const searchUrl = `https://lyrics.vn/lyrics/search?q=${encodeURIComponent(q)}`;
  const initial = await fetchTextWithTimeout(searchUrl, timeoutMs);
  if (!initial.ok || !initial.text) {
    const transient = isTransientHttpStatus(initial.status, initial.networkError);
    if (!transient) writeSearchCache([], true);
    return { urls: [], transientError: transient };
  }
  const mainHtml = initial.text.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] || "";
  const ssrLinks = parseLyricsVnSearchHtml(mainHtml);
  if (ssrLinks.length > 0) {
    writeSearchCache(ssrLinks, false);
    return { urls: ssrLinks, transientError: false };
  }
  const csrf = initial.text.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i)?.[1];
  const lwUriRaw = initial.text.match(/data-update-uri="([^"]+)"/i)?.[1] || "https://lyrics.vn/livewire/update";
  const listTag = initial.text.match(/<div\b[^>]*wire:name="lyric-list"[^>]*>/i)?.[0] || "";
  const snapRaw = listTag.match(/wire:snapshot="([^"]+)"/i)?.[1];
  const lazyParamRaw = listTag.match(/__lazyLoad\((?:&#0*39;|')([^'&]+)(?:&#0*39;|')\)/i)?.[1];
  if (!csrf || !snapRaw || !lazyParamRaw) {
    writeSearchCache([], true);
    return { urls: [], transientError: false };
  }
  const updateUri = lwUriRaw.startsWith("http") ? lwUriRaw : `https://lyrics.vn${lwUriRaw}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(updateUri, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "User-Agent": BROWSER_UA,
        "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8",
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Livewire": "1",
        "X-CSRF-TOKEN": csrf,
        Cookie: initial.cookies,
        Referer: searchUrl,
        Origin: "https://lyrics.vn"
      },
      body: JSON.stringify({
        _token: csrf,
        components: [
          {
            snapshot: decodeHtmlEntities(snapRaw),
            updates: {},
            calls: [{ path: "", method: "__lazyLoad", params: [decodeHtmlEntities(lazyParamRaw)] }]
          }
        ]
      })
    });
    if (!res.ok) {
      const transient = isTransientHttpStatus(res.status, false);
      if (!transient) writeSearchCache([], true);
      return { urls: [], transientError: transient };
    }
    const payload = await res.json();
    const renderedHtml = payload?.components?.[0]?.effects?.html || "";
    const urls = parseLyricsVnSearchHtml(renderedHtml);
    writeSearchCache(urls, urls.length === 0);
    return { urls, transientError: false };
  } catch {
    return { urls: [], transientError: true };
  } finally {
    clearTimeout(timer);
  }
}
async function searchLyricsVnUrls(query, timeoutMs = 5500, tempDir, cacheOptions) {
  const res = await searchLyricsVnUrlsInternal(query, timeoutMs, tempDir, cacheOptions);
  return res.urls;
}
async function fetchLyricsVnSongPageInternal(songUrl, tempDir, timeoutMs = 4500, cacheOptions) {
  const cleanUrl = (songUrl || "").trim();
  if (!cleanUrl) return { candidate: null, transientError: false };
  const nowMs = cacheOptions?.now ? cacheOptions.now() : Date.now();
  const ttlMs = cacheOptions?.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
  const cacheFile = tempDir ? path42.join(tempDir, "lyricsvn_cache.json") : "";
  const cacheKey = hashLyricsCacheKey("lvn:page", cleanUrl);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    const hit = entries.get(cacheKey);
    if (hit && hit.kind === "page" && nowMs < hit.expiresAt) {
      return {
        candidate: hit.negative ? null : hit.candidate || null,
        transientError: false
      };
    }
  }
  const page = await fetchTextWithTimeout(cleanUrl, timeoutMs);
  if (!page.ok) {
    const transient = isTransientHttpStatus(page.status, page.networkError);
    if (!transient && cacheFile) {
      const entries = loadSharedDiskCache(cacheFile, nowMs);
      entries.set(cacheKey, {
        kind: "page",
        cachedAt: nowMs,
        expiresAt: nowMs + ttlMs,
        negative: true,
        candidate: null
      });
      saveSharedDiskCache(cacheFile, entries, nowMs);
    }
    return { candidate: null, transientError: transient };
  }
  const cand = extractLyricsVnSongFromHtml(page.text, cleanUrl);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    entries.set(cacheKey, {
      kind: "page",
      cachedAt: nowMs,
      expiresAt: nowMs + ttlMs,
      negative: !cand,
      candidate: cand
    });
    saveSharedDiskCache(cacheFile, entries, nowMs);
  }
  return { candidate: cand, transientError: false };
}
async function fetchLyricsVnSongPageCached(songUrl, tempDir, timeoutMs = 4500, cacheOptions) {
  const res = await fetchLyricsVnSongPageInternal(songUrl, tempDir, timeoutMs, cacheOptions);
  return res.candidate;
}
function pickDiverseWhisperPhrases(whisperLines, maxCount = 4) {
  const clean = whisperLines.map((l) => l.text.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim()).filter((t) => {
    const wc = t.split(/\s+/).length;
    return wc >= 4 && wc <= 8;
  });
  if (clean.length <= maxCount) return clean;
  const picked = [];
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.min(clean.length - 1, Math.floor(i * clean.length / maxCount));
    if (!picked.includes(clean[idx])) picked.push(clean[idx]);
  }
  return picked;
}
async function fetchLyricsVn(songHint, tempDir, whisperLines = [], options = {}) {
  if (isLyricsVnScraperBlocked()) return null;
  if (!songHint && whisperLines.length === 0) return null;
  const { title, rawParts } = extractSongMetadata(songHint);
  const queries = [];
  if (!options.acousticOnly && title) {
    for (const prefix of buildTitlePrefixQueries(title).slice(0, 3)) {
      queries.push({ q: prefix, timeoutMs: 4500 });
    }
    if (rawParts.length >= 2 && rawParts[1] && rawParts[1] !== title) {
      queries.push({ q: rawParts[1], timeoutMs: 4500 });
    }
  }
  if (whisperLines.length > 0) {
    for (const phrase of pickDiverseWhisperPhrases(whisperLines, 4)) {
      queries.push({ q: phrase, timeoutMs: 6e3 });
    }
  }
  const seenUrls = /* @__PURE__ */ new Set();
  const candidates = [];
  for (const { q, timeoutMs } of queries) {
    const foundUrls = await searchLyricsVnUrls(q, timeoutMs, tempDir);
    const toFetch = foundUrls.filter((u) => !seenUrls.has(u)).slice(0, 3);
    for (const u of toFetch) seenUrls.add(u);
    if (toFetch.length === 0) continue;
    const pages = await Promise.all(
      toFetch.map((songUrl) => fetchLyricsVnSongPageCached(songUrl, tempDir, 4500))
    );
    for (const cand of pages) {
      if (cand) candidates.push(cand);
    }
    const picked = pickBestCandidate(candidates, whisperLines, songHint);
    if (picked) {
      if (picked.trackName) {
        const lrcData = await fetchLrclibSearchJsonCached(picked.trackName, tempDir, 3500);
        if (Array.isArray(lrcData)) {
          for (const item of lrcData.slice(0, 8)) {
            if ((item.syncedLyrics?.length || 0) > 40 || (item.plainLyrics?.length || 0) > 40) {
              candidates.push({ ...item, source: "lrclib" });
            }
          }
          const upgraded = pickBestCandidate(candidates, whisperLines, picked.trackName);
          if (upgraded) return upgraded;
        }
      }
      return picked;
    }
  }
  return null;
}
async function fetchLRCLIB(songHint, tempDir, whisperLines = [], options = {}) {
  if (!songHint && whisperLines.length === 0) return null;
  const cache = new LrclibCache(tempDir);
  if (!options.acousticOnly && songHint) {
    const cached = cache.get(songHint);
    if (cached && isLrclibCandidateValid(cached, whisperLines, songHint)) {
      return cached;
    }
  }
  const { title, artist, rawParts } = extractSongMetadata(songHint);
  const urls = [];
  if (!options.acousticOnly) {
    if (title) {
      for (const prefix of buildTitlePrefixQueries(title)) {
        urls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(prefix)}`);
      }
    }
    if (title && artist) {
      urls.push(
        `https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`
      );
    }
    if (rawParts.length >= 2 && rawParts[1] && rawParts[1] !== title) {
      urls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(rawParts[1])}`);
    }
  }
  const candidates = [];
  for (const url of [...new Set(urls)].slice(0, 5)) {
    const cachedJson = cache.getSearchJson(url);
    let data = cachedJson ? cachedJson.data : null;
    if (!cachedJson) {
      const res = await fetchJsonWithStatus(url, 3500);
      if (res.ok) {
        data = res.data;
        cache.setSearchJson(url, res.data, Array.isArray(res.data) && res.data.length === 0);
      } else if (!isTransientHttpStatus(res.status, res.networkError)) {
        cache.setSearchJson(url, [], true);
      }
    }
    if (Array.isArray(data)) {
      for (const item of data) {
        if ((item.syncedLyrics?.length || 0) > 40 || (item.plainLyrics?.length || 0) > 40) {
          candidates.push({ ...item, source: "lrclib" });
        }
      }
      const picked = pickBestCandidate(candidates, whisperLines, songHint);
      if (picked) {
        return picked;
      }
    }
  }
  if (!options.skipLyricsVnFallback) {
    const lyricsVnMatch = await fetchLyricsVn(songHint, tempDir, whisperLines, {
      acousticOnly: options.acousticOnly
    });
    if (lyricsVnMatch) {
      return lyricsVnMatch;
    }
  }
  return null;
}
async function fetchLyricsCandidatePool(songHint, tempDir, options = {}) {
  if (!songHint) return [];
  const pool = [];
  const seenKeys = /* @__PURE__ */ new Set();
  const addCandidate = (cand) => {
    const txt = (cand.syncedLyrics || cand.plainLyrics || "").trim();
    if (txt.length <= 40) return;
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}:${txt.slice(0, 80)}`;
    if (seenKeys.has(sig)) return;
    seenKeys.add(sig);
    pool.push(cand);
  };
  const cache = new LrclibCache(tempDir, {
    ttlMs: options.cacheTtlMs,
    now: options.now
  });
  const cached = cache.get(songHint);
  if (cached) addCandidate(cached);
  const poolScope = options.skipPrefixFallback ? "exact" : "full";
  const cachedPool = cache.getPool(songHint, poolScope);
  if (cachedPool) {
    if (!cachedPool.negative) {
      for (const cand of cachedPool.candidates) {
        addCandidate(cand);
      }
    }
    return pool;
  }
  const { title, artist, rawParts } = extractSongMetadata(songHint);
  const primaryUrls = [];
  if (title) {
    primaryUrls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(title)}`);
  }
  if (title && artist) {
    primaryUrls.push(
      `https://lrclib.net/api/search?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`
    );
  }
  let hadTransientError = false;
  const lrcResults = await Promise.all(
    [...new Set(primaryUrls)].slice(0, 2).map((u) => fetchJsonWithStatus(u, 3500))
  );
  for (const res of lrcResults) {
    if (!res.ok) {
      if (isTransientHttpStatus(res.status, res.networkError)) hadTransientError = true;
      continue;
    }
    if (!Array.isArray(res.data)) continue;
    for (const item of res.data.slice(0, 12)) {
      addCandidate({ ...item, source: "lrclib" });
    }
  }
  const hasExactLrc = Boolean(title && pool.some((c) => isStrongTitleMatch(c.trackName, title)));
  if (title && (!hasExactLrc || pool.length < 2)) {
    const lvnSearch = await searchLyricsVnUrlsInternal(title, 4500, tempDir, {
      ttlMs: options.cacheTtlMs,
      now: options.now
    });
    if (lvnSearch.transientError) hadTransientError = true;
    const lvnUrls = lvnSearch.urls.slice(0, 4);
    if (lvnUrls.length > 0) {
      const pages = await Promise.all(
        lvnUrls.map(
          (songUrl) => fetchLyricsVnSongPageInternal(songUrl, tempDir, 4500, {
            ttlMs: options.cacheTtlMs,
            now: options.now
          })
        )
      );
      for (const pageRes of pages) {
        if (pageRes.transientError) hadTransientError = true;
        if (pageRes.candidate) addCandidate(pageRes.candidate);
      }
    }
  }
  const hasExactAny = Boolean(title && pool.some((c) => isStrongTitleMatch(c.trackName, title)));
  const titleWords = title ? title.split(/\s+/).filter(Boolean) : [];
  const hasTrailingSequelNum = /\b\d{1,2}$/.test(title || "");
  if (!options.skipPrefixFallback && !hasExactAny && pool.length < 2) {
    const fallbackTerms = [];
    if (titleWords.length >= 5 && !hasTrailingSequelNum) {
      fallbackTerms.push(...buildTitlePrefixQueries(title).slice(1));
    }
    if (rawParts.length >= 2 && rawParts[1] && rawParts[1] !== title) {
      fallbackTerms.push(rawParts[1]);
    }
    if (fallbackTerms.length > 0) {
      const fbResults = await Promise.all(
        [...new Set(fallbackTerms)].slice(0, 3).map((term) => fetchJsonWithStatus(`https://lrclib.net/api/search?q=${encodeURIComponent(term)}`, 3500))
      );
      for (const res of fbResults) {
        if (!res.ok) {
          if (isTransientHttpStatus(res.status, res.networkError)) hadTransientError = true;
          continue;
        }
        if (!Array.isArray(res.data)) continue;
        for (const item of res.data.slice(0, 10)) {
          addCandidate({ ...item, source: "lrclib" });
        }
      }
    }
  }
  if (pool.length > 0) {
    cache.setPool(songHint, pool, { scope: poolScope, isNegative: false });
  } else if (!hadTransientError) {
    cache.setPool(songHint, [], { scope: poolScope, isNegative: true });
  }
  return pool;
}
function alignLrclibWithWhisper(lrclibData, whisperLines, defaultRole = "Nam", options = {}) {
  const sourceText = lrclibData.syncedLyrics || lrclibData.plainLyrics || "";
  const isCustomLyrics = Boolean(options.isCustomLyrics || lrclibData.source === "custom");
  const rawOfficialLines = parseLrcLines(sourceText);
  const cleanedOfficialLines = isCustomLyrics ? rawOfficialLines : rawOfficialLines.map((ol) => ({ ...ol, text: sanitizeOnlineLyricLine(ol.text) })).filter((ol) => ol.text.length > 0);
  const officialLines = splitPlainOfficialLines(cleanedOfficialLines, 9, 11);
  if (officialLines.length === 0 || whisperLines.length === 0) {
    return whisperLines;
  }
  const vocalActivity = options.vocalActivity || null;
  const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole, {
    stripOutroHallucinations: false
  });
  const N = acousticWords.length;
  if (N === 0) return whisperLines;
  const fullOfficialWords = flattenOfficialLinesToWords(officialLines);
  if (fullOfficialWords.length === 0) return whisperLines;
  const pass1 = alignOfficialSliceToAcoustic(officialLines, acousticWords, defaultRole, {
    vocalActivity
  });
  if (!pass1 || pass1.lines.length === 0) {
    return whisperLines;
  }
  const acousticConsumed = new Uint8Array(N);
  const markLinesConsumed = (indices, linesToMark) => {
    for (const gIdx of indices) {
      if (gIdx >= 0 && gIdx < N) acousticConsumed[gIdx] = 1;
    }
    for (const bl of linesToMark) {
      const wc = Array.isArray(bl.syllables) ? bl.syllables.length : tokenizeLyricWords(bl.text || "").length;
      const lineDur = bl.endTime - bl.startTime;
      if (lineDur > Math.max(9, wc * 1.25) && Array.isArray(bl.syllables) && bl.syllables.length > 0) {
        for (const sy of bl.syllables) {
          const slo = sy.startTime - 0.08;
          const shi = sy.endTime + 0.08;
          for (let a = 0; a < N; a++) {
            if (acousticConsumed[a]) continue;
            const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
            if (mid >= slo && mid <= shi) acousticConsumed[a] = 1;
          }
        }
        continue;
      }
      const lo = bl.startTime - 0.08;
      const hi = bl.endTime + 0.08;
      for (let a = 0; a < N; a++) {
        if (acousticConsumed[a]) continue;
        const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
        if (mid >= lo && mid <= hi) {
          acousticConsumed[a] = 1;
        }
      }
    }
  };
  markLinesConsumed(pass1.consumedGlobalIndices, pass1.lines);
  const alignedLines = [...pass1.lines];
  let globalGenderSwapped = pass1.isGenderSwappedCover;
  const globalConfirmedNorms = new Set(pass1.confirmedWordNorms);
  let firstSongAcousticIdx = pass1.firstGlobalIdx;
  let lastSongAcousticIdx = pass1.lastGlobalIdx;
  const repeatScanStart = 0;
  const blockedRepeat = new Uint8Array(N);
  const MAX_REPEAT_PASSES = 12;
  for (let pass = 0; pass < MAX_REPEAT_PASSES; pass++) {
    const runs = [];
    let rs = -1;
    for (let a = repeatScanStart; a < N; a++) {
      if (!acousticConsumed[a] && !blockedRepeat[a]) {
        if (rs === -1) rs = a;
      } else if (rs !== -1) {
        if (a - rs >= 5 && acousticWords[a - 1].endTime - acousticWords[rs].startTime >= 1.2) {
          runs.push({ start: rs, end: a - 1 });
        }
        rs = -1;
      }
    }
    if (rs !== -1 && N - rs >= 5 && acousticWords[N - 1].endTime - acousticWords[rs].startTime >= 1.2) {
      runs.push({ start: rs, end: N - 1 });
    }
    if (runs.length === 0) break;
    let bestHit = null;
    for (const run of runs) {
      const seg = acousticWords.slice(run.start, run.end + 1);
      const match2 = findBestRepeatedOfficialBlock(
        fullOfficialWords,
        seg,
        isCustomLyrics ? {
          minStrongWords: 5,
          minStrongRatio: 0.35,
          minMatchRatio: 0.42,
          minConsecutivePairs: 2,
          minDur: 1.3,
          strictBoundaries: seg.length >= 30
        } : {
          strictBoundaries: seg.length >= 25
        }
      );
      if (match2 && (!bestHit || match2.score > bestHit.match.score)) {
        bestHit = { runStart: run.start, runEnd: run.end, match: match2 };
      }
    }
    if (!bestHit) break;
    const { runStart, runEnd, match } = bestHit;
    const matchGlobalStart = runStart + match.segStart;
    const matchGlobalEnd = runStart + match.segEnd;
    const startLineWords = tokenizeLyricWords(officialLines[match.startLine]?.text || "");
    const prevLineWords = match.startLine > 0 ? tokenizeLyricWords(officialLines[match.startLine - 1]?.text || "") : [];
    const leadRefWords = [...prevLineWords.slice(-3), ...startLineWords.slice(0, 3)];
    let padStart = matchGlobalStart;
    for (let step = 0; step < 4 && padStart > runStart; step++) {
      const prev = padStart - 1;
      if (acousticConsumed[prev] || blockedRepeat[prev]) break;
      const pauseGap = acousticWords[padStart].startTime - acousticWords[prev].endTime;
      if (pauseGap > 4) break;
      if (pauseGap > 0.35) {
        const prevTxt = acousticWords[prev].text;
        const strongLeadMatch = leadRefWords.some((rw) => wordSimilarity(rw, prevTxt) >= 0.72);
        if (!strongLeadMatch) break;
      }
      padStart = prev;
    }
    const endLineWords = tokenizeLyricWords(officialLines[match.endLine]?.text || "");
    const nextLineWords = match.endLine + 1 < officialLines.length ? tokenizeLyricWords(officialLines[match.endLine + 1]?.text || "") : [];
    const tailRefWords = [...endLineWords.slice(-3), ...nextLineWords.slice(0, 3)];
    let padEnd = matchGlobalEnd;
    for (let step = 0; step < 4 && padEnd < runEnd; step++) {
      const next = padEnd + 1;
      if (acousticConsumed[next] || blockedRepeat[next]) break;
      const pauseGap = acousticWords[next].startTime - acousticWords[padEnd].endTime;
      if (pauseGap > 4) break;
      if (pauseGap > 0.35) {
        const nextTxt = acousticWords[next].text;
        const strongTailMatch = tailRefWords.some((rw) => wordSimilarity(rw, nextTxt) >= 0.72);
        if (!strongTailMatch) break;
      }
      padEnd = next;
    }
    const sliceStartLine = padStart < matchGlobalStart ? Math.max(0, match.startLine - 1) : match.startLine;
    const sliceEndLine = padEnd > matchGlobalEnd ? Math.min(officialLines.length - 1, match.endLine + 1) : match.endLine;
    const subOfficial = officialLines.slice(sliceStartLine, sliceEndLine + 1);
    const subAcoustic = acousticWords.slice(padStart, padEnd + 1);
    const subResult = alignOfficialSliceToAcoustic(subOfficial, subAcoustic, defaultRole, {
      inheritedGenderSwap: globalGenderSwapped,
      inheritedConfirmedNorms: globalConfirmedNorms,
      minMatchRatio: 0.3,
      vocalActivity,
      isLocalSlice: true,
      allowPhoneticBoundary: isCustomLyrics && subOfficial.length >= 6
    });
    const newlyAdded = [];
    const subLine0 = subResult?.lines?.[0];
    const isStrongSingleRepeat = Boolean(
      subResult && subResult.lines.length === 1 && subResult.consumedGlobalIndices.length >= 7 && subLine0 && subLine0.endTime - subLine0.startTime >= 2.2
    );
    if (subResult && (subResult.lines.length >= 2 && subResult.consumedGlobalIndices.length >= 6 || isStrongSingleRepeat)) {
      for (const line of subResult.lines) {
        const overlapsExisting = alignedLines.some(
          (al) => Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime) > 0.35
        );
        if (!overlapsExisting) {
          alignedLines.push(line);
          newlyAdded.push(line);
        }
      }
      if (newlyAdded.length > 0) {
        const minC = Math.min(...subResult.consumedGlobalIndices);
        const maxC = Math.max(...subResult.consumedGlobalIndices);
        markLinesConsumed(subResult.consumedGlobalIndices, newlyAdded);
        if (minC < firstSongAcousticIdx) firstSongAcousticIdx = minC;
        if (maxC > lastSongAcousticIdx) lastSongAcousticIdx = maxC;
        if (subResult.isGenderSwappedCover) globalGenderSwapped = true;
        for (const norm of subResult.confirmedWordNorms) globalConfirmedNorms.add(norm);
        continue;
      }
    }
    for (let g = matchGlobalStart; g <= matchGlobalEnd; g++) {
      blockedRepeat[g] = 1;
    }
  }
  if (firstSongAcousticIdx <= lastSongAcousticIdx && lastSongAcousticIdx >= 0) {
    const officialAlignedSnapshot = [...alignedLines].sort((a, b) => a.startTime - b.startTime);
    const isDjStutterOrDropChop = (sub, survivingRunWords, droppedGibberishInRun) => {
      const norms = sub.map((w) => normalizeVi(w.text)).filter(Boolean);
      if (norms.length === 0) return true;
      if (hasConsecutiveWordStutter(norms)) {
        return true;
      }
      const uniq = new Set(norms);
      if (norms.length <= 7 && uniq.size / norms.length <= 0.55) {
        return true;
      }
      const st = sub[0].startTime;
      const et = sub[sub.length - 1].endTime;
      const dur = Math.max(0.2, et - st);
      const { prevLine, nextLine } = findNearestBoundingLines(officialAlignedSnapshot, st, et);
      if (hasDjTailEcho(uniq, prevLine, st, norms.length)) {
        return true;
      }
      const prevGap = prevLine ? st - prevLine.endTime : 999;
      const nextGap = nextLine ? nextLine.startTime - et : 999;
      if (isIsolatedShortVocalChop(norms.length, survivingRunWords, prevLine, nextLine, st, et, true)) {
        return true;
      }
      if (droppedGibberishInRun >= 1 && survivingRunWords <= 10 && (prevGap >= 1.2 || nextGap >= 4)) {
        const wps = sub.length / dur;
        const hasVocalizationWord = sub.some((w) => VOCALIZATION_FILLER_EXACT.has(exactLowerToken(w.text)));
        if (wps < 1.85 || hasVocalizationWord) {
          return true;
        }
      }
      return false;
    };
    const flushExtraRun = (startIdx, endIdx, edgeMode) => {
      const isTrailing = edgeMode === true || edgeMode === "trailing";
      const isLeading = edgeMode === "leading";
      const slice = acousticWords.slice(startIdx, endIdx + 1);
      const minWords = isLeading ? isCustomLyrics ? 10 : 8 : isCustomLyrics ? 8 : isTrailing ? 4 : 3;
      const minDur = isLeading ? isCustomLyrics ? 3 : 2.2 : isCustomLyrics ? 2.4 : isTrailing ? 1.5 : 0.8;
      if (slice.length < minWords) return;
      const runDur = slice[slice.length - 1].endTime - slice[0].startTime;
      if (runDur < minDur) return;
      const joinedText = slice.map((w) => w.text).join(" ");
      if (WHISPER_HALLUCINATION_RE.test(joinedText)) return;
      if (isTrailing) {
        const lastAlignedEnd = alignedLines.reduce((mx, l) => Math.max(mx, l.endTime), 0);
        if (slice[0].startTime - lastAlignedEnd > 40) return;
      }
      const subLines = splitAcousticRunIntoSubLines(slice, 0.85, 7);
      const candidateSubs = [];
      let droppedGibberishInRun = 0;
      const minActiveForMode = isLeading ? 0.42 : 0.25;
      for (const sub of subLines) {
        if (sub.length < 2) continue;
        const subText = sub.map((w) => w.text).join(" ");
        if (WHISPER_HALLUCINATION_RE.test(subText) || isWhisperHyphenOrVocalizationGibberish(sub)) {
          droppedGibberishInRun++;
          continue;
        }
        const st = sub[0].startTime;
        const et = sub[sub.length - 1].endTime;
        if (vocalActivity && et - st >= 0.25 && vocalActivity.getActiveRatio(st, et) < minActiveForMode) {
          droppedGibberishInRun++;
          continue;
        }
        candidateSubs.push(sub);
      }
      const survivingRunWords = candidateSubs.reduce((acc, s) => acc + s.length, 0);
      if (survivingRunWords < minWords) return;
      if (isCustomLyrics && (isTrailing || isLeading) && isTrailingCustomOutroVocalization(slice, survivingRunWords, droppedGibberishInRun)) {
        return;
      }
      for (const sub of candidateSubs) {
        if (isDjStutterOrDropChop(sub, survivingRunWords, droppedGibberishInRun)) continue;
        const st = sub[0].startTime;
        const et = sub[sub.length - 1].endTime;
        const overlapsExisting = alignedLines.some(
          (al) => Math.min(al.endTime, et) - Math.max(al.startTime, st) > 0.35
        );
        if (overlapsExisting) continue;
        const builtExtra = buildAcousticSyllableLine(sub, defaultRole, alignedLines.length + 1);
        builtExtra._isWhisperFallback = true;
        alignedLines.push(builtExtra);
      }
    };
    let runStart = -1;
    for (let a = 0; a < firstSongAcousticIdx; a++) {
      if (!acousticConsumed[a]) {
        if (runStart !== -1 && acousticWords[a].startTime - acousticWords[a - 1].endTime >= 2) {
          flushExtraRun(runStart, a - 1, "leading");
          runStart = a;
        } else if (runStart === -1) {
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1, "leading");
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, firstSongAcousticIdx - 1, "leading");
    }
    runStart = -1;
    for (let a = firstSongAcousticIdx; a <= lastSongAcousticIdx; a++) {
      if (!acousticConsumed[a]) {
        if (runStart !== -1 && acousticWords[a].startTime - acousticWords[a - 1].endTime >= 2) {
          flushExtraRun(runStart, a - 1, false);
          runStart = a;
        } else if (runStart === -1) {
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1, false);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, lastSongAcousticIdx, false);
    }
    runStart = -1;
    for (let a = lastSongAcousticIdx + 1; a < N; a++) {
      if (!acousticConsumed[a]) {
        if (runStart !== -1 && acousticWords[a].startTime - acousticWords[a - 1].endTime >= 2) {
          flushExtraRun(runStart, a - 1, true);
          runStart = a;
        } else if (runStart === -1) {
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1, true);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, N - 1, true);
    }
  }
  alignedLines.sort((a, b) => a.startTime - b.startTime);
  alignedLines.forEach((l, idx) => {
    l.lineIndex = idx + 1;
  });
  return alignedLines;
}

// server/brain/loiNhacSong.mjs
import fs42 from "fs";
import path52 from "path";
var LNS_INDEX_URL = "https://www.loinhacsong.pro/wp-content/uploads/lnspro-lyrics/lnsplr.json";
var LNS_SONG_BASE = "https://www.loinhacsong.pro/loi-bai-hat/";
var INDEX_TTL_MS = DEFAULT_LYRICS_CACHE_TTL_MS;
var memoryIndexMap = /* @__PURE__ */ new Map();
var inflightIndexLoadMap = /* @__PURE__ */ new Map();
function prepareIndexItems(raw) {
  if (!Array.isArray(raw)) return [];
  const items = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry;
    const slug = typeof obj.slug === "string" ? obj.slug.trim() : "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!slug || !title) continue;
    const titleWithout = typeof obj.title_without === "string" ? obj.title_without.trim() : "";
    const excerpt = typeof obj.excerpt === "string" ? obj.excerpt.trim() : "";
    items.push({
      title,
      title_without: titleWithout,
      title_short: typeof obj.title_short === "string" ? obj.title_short.trim() : "",
      excerpt,
      slug,
      composer: typeof obj.composer === "string" ? obj.composer.trim() : "",
      singers: typeof obj.singers === "string" ? obj.singers.trim() : "",
      _normTitle: normalizeVi(titleWithout || title),
      _normExcerpt: excerpt ? normalizeVi(excerpt) : ""
    });
  }
  return items;
}
async function loadLoiNhacSongIndex(tempDir) {
  const now = Date.now();
  const storeKey = tempDir ? path52.resolve(tempDir) : "__default__";
  const cachePath = tempDir ? path52.join(tempDir, "loinhacsong_index.json") : "";
  let diskMtimeMs = -1;
  if (cachePath && fs42.existsSync(cachePath)) {
    try {
      diskMtimeMs = fs42.statSync(cachePath).mtimeMs;
    } catch {
      diskMtimeMs = -1;
    }
  }
  const mem = memoryIndexMap.get(storeKey);
  if (mem && now - mem.loadedAt < INDEX_TTL_MS && (diskMtimeMs < 0 || mem.diskMtimeMs === diskMtimeMs)) {
    return mem.items;
  }
  if (cachePath && fs42.existsSync(cachePath)) {
    try {
      const stat = fs42.statSync(cachePath);
      if (now - stat.mtimeMs < INDEX_TTL_MS && stat.size > 2) {
        const parsed = JSON.parse(fs42.readFileSync(cachePath, "utf8"));
        const items = prepareIndexItems(parsed);
        if (items.length > 0) {
          memoryIndexMap.set(storeKey, { items, loadedAt: now, diskMtimeMs: stat.mtimeMs });
          return items;
        }
      }
    } catch {
    }
  }
  const existingInflight = inflightIndexLoadMap.get(storeKey);
  if (existingInflight) return existingInflight;
  const inflight = (async () => {
    try {
      const res = await fetchTextWithTimeout(LNS_INDEX_URL, 7e3);
      if (!res.ok || !res.text) return mem?.items || [];
      const parsed = JSON.parse(res.text);
      const items = prepareIndexItems(parsed);
      if (items.length > 0) {
        let savedMtime = -1;
        if (cachePath) {
          try {
            writeJsonAtomic(cachePath, res.text);
            savedMtime = fs42.statSync(cachePath).mtimeMs;
          } catch {
          }
        }
        memoryIndexMap.set(storeKey, { items, loadedAt: Date.now(), diskMtimeMs: savedMtime });
      }
      return items;
    } catch {
      return mem?.items || [];
    } finally {
      inflightIndexLoadMap.delete(storeKey);
    }
  })();
  inflightIndexLoadMap.set(storeKey, inflight);
  return inflight;
}
function searchLoiNhacSongIndex(items, query, mode = "both", limit = 4) {
  const normQ = normalizeVi(query);
  if (!normQ || normQ.length < 2 || items.length === 0) return [];
  const qTokens = tokenizeLyricWords(normQ);
  if (qTokens.length === 0) return [];
  const qSet = new Set(qTokens);
  const qBigrams = [];
  for (let i = 0; i < qTokens.length - 1; i++) {
    qBigrams.push(`${qTokens[i]} ${qTokens[i + 1]}`);
  }
  const scored = [];
  const qSequelNum = normQ.match(/\b(\d{1,2})$/)?.[1] || "";
  for (const item of items) {
    let score = 0;
    const tNorm = item._normTitle ?? normalizeVi(item.title_without || item.title);
    const eNorm = item._normExcerpt ?? (item.excerpt ? normalizeVi(item.excerpt) : "");
    const tSequelNum = tNorm.match(/\b(\d{1,2})$/)?.[1] || "";
    if (mode === "title" || mode === "both") {
      if (tNorm === normQ) {
        score += 12;
      } else if (qSequelNum && tSequelNum !== qSequelNum) {
        score += 0;
      } else if (tNorm.startsWith(normQ) || normQ.startsWith(tNorm)) {
        const lenRatio = Math.min(tNorm.length, normQ.length) / Math.max(1, Math.max(tNorm.length, normQ.length));
        if (lenRatio >= 0.45) score += 6.5 * lenRatio;
      } else if (qTokens.length >= 2) {
        const tToks = tNorm.split(" ").filter(Boolean);
        let shared = 0;
        for (const tok of tToks) {
          if (qSet.has(tok)) shared++;
        }
        const ratio = shared / Math.max(1, Math.min(tToks.length, qTokens.length));
        if (shared >= 2 && ratio >= 0.65) {
          score += 5 * ratio - Math.abs(tToks.length - qTokens.length) * 0.25;
        }
      }
    }
    if ((mode === "lyric" || mode === "both") && eNorm && qTokens.length >= 3) {
      if (eNorm.includes(normQ)) {
        score += 10;
      } else if (qBigrams.length >= 2) {
        let biHits = 0;
        for (const bg of qBigrams) {
          if (eNorm.includes(bg)) biHits++;
        }
        if (biHits >= 2) {
          score += 3 + biHits / qBigrams.length * 6;
        }
      }
    }
    if (score >= 3.2) {
      scored.push({ item, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}
function extractTabBlockInner(html, tabId) {
  const marker = `id="${tabId}"`;
  const idx = html.indexOf(marker);
  if (idx < 0) return "";
  const contentStart = html.indexOf('class="content"', idx);
  if (contentStart < 0 || contentStart - idx > 500) return "";
  const openEnd = html.indexOf(">", contentStart);
  if (openEnd < 0) return "";
  const tail = html.slice(openEnd + 1, openEnd + 24e3);
  const nextTabIdx = tail.search(/<div\s+id="tab_|<\/div>\s*<\/div>\s*<\/div>/i);
  const rawInner = nextTabIdx > 0 ? tail.slice(0, nextTabIdx) : tail;
  return rawInner.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, "");
}
function extractLoiNhacSongFromHtml(html, url, metaHint) {
  if (!html) return null;
  let trackName = metaHint?.title || "";
  if (!trackName) {
    const h1M = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1M) {
      trackName = decodeHtmlEntities(h1M[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    }
  }
  let artistName = "";
  if (metaHint?.singers) {
    artistName = metaHint.singers.split("|")[0].split(":")[0].trim();
  }
  let rawLyrics = extractTabBlockInner(html, "tab_loibaihat");
  if (rawLyrics.trim().length < 40) {
    const chordTab = extractTabBlockInner(html, "tab_hopam");
    if (chordTab.trim().length > rawLyrics.trim().length) {
      rawLyrics = chordTab;
    }
  }
  if (!rawLyrics.trim()) return null;
  const decoded = decodeHtmlEntities(rawLyrics).replace(/\r\n?/g, "\n");
  const keptRawLines = [];
  for (const rawLine of decoded.split("\n")) {
    const t = rawLine.trim();
    if (/^[-_=*~•·]{5,}$/.test(t)) {
      const soFar = keptRawLines.join("\n");
      if (soFar.length >= 60 && isVietnameseText(soFar)) {
        break;
      }
      continue;
    }
    const cleaned = stripChordNotationFromLine(rawLine);
    if (cleaned && !isMetadataCreditLine(cleaned)) {
      keptRawLines.push(cleaned);
    }
  }
  const plainLyrics = cleanLyricsVnText(keptRawLines.join("\n"));
  if (plainLyrics.length <= 40) return null;
  return {
    trackName: trackName || void 0,
    artistName: artistName || void 0,
    plainLyrics,
    source: "loinhacsong.pro",
    sourceUrl: url
  };
}
async function fetchLoiNhacSongPageCached(item, tempDir, timeoutMs = 4500, cacheOptions) {
  const slugKey = (item.slug || "").trim().toLowerCase();
  if (!slugKey) return null;
  const nowMs = cacheOptions?.now ? cacheOptions.now() : Date.now();
  const ttlMs = cacheOptions?.ttlMs ?? DEFAULT_LYRICS_CACHE_TTL_MS;
  const cacheFile = tempDir ? path52.join(tempDir, "loinhacsong_pages_cache.json") : "";
  const cacheKey = hashLyricsCacheKey("lns:page", slugKey);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    const hit = entries.get(cacheKey);
    if (hit && nowMs < hit.expiresAt) {
      return hit.negative ? null : hit.candidate || null;
    }
  }
  const url = `${LNS_SONG_BASE}${encodeURIComponent(item.slug)}/`;
  const page = await fetchTextWithTimeout(url, timeoutMs);
  if (!page.ok) {
    const isTransient = page.networkError || page.status === 429 || page.status >= 500 || page.status === 0;
    if (!isTransient && cacheFile) {
      const entries = loadSharedDiskCache(cacheFile, nowMs);
      entries.set(cacheKey, {
        cachedAt: nowMs,
        expiresAt: nowMs + ttlMs,
        negative: true,
        candidate: null
      });
      saveSharedDiskCache(cacheFile, entries, nowMs);
    }
    return null;
  }
  const cand = extractLoiNhacSongFromHtml(page.text, url, item);
  if (cacheFile) {
    const entries = loadSharedDiskCache(cacheFile, nowMs);
    entries.set(cacheKey, {
      cachedAt: nowMs,
      expiresAt: nowMs + ttlMs,
      negative: !cand,
      candidate: cand
    });
    saveSharedDiskCache(cacheFile, entries, nowMs);
  }
  return cand;
}
function isHtmlScrapersBlocked() {
  return process.env.KARASTUDIO_COMMERCIAL_MODE === "1" && process.env.KARASTUDIO_ALLOW_HTML_SCRAPERS !== "1";
}
async function searchLoiNhacSongCandidates(query, tempDir, options = {}) {
  if (isHtmlScrapersBlocked()) return [];
  const q = (query || "").trim();
  if (!q) return [];
  const items = await loadLoiNhacSongIndex(tempDir);
  if (items.length === 0) return [];
  const hits = searchLoiNhacSongIndex(items, q, options.mode ?? "both", options.maxFetch ?? 3);
  if (hits.length === 0) return [];
  const pages = await Promise.all(
    hits.map(
      (item) => fetchLoiNhacSongPageCached(item, tempDir, 4500, {
        ttlMs: options.cacheTtlMs,
        now: options.now
      })
    )
  );
  return pages.filter((c) => Boolean(c));
}
async function fetchLoiNhacSong(songHint, tempDir, whisperLines = [], options = {}) {
  if (isHtmlScrapersBlocked()) return null;
  if (!songHint && whisperLines.length === 0) return null;
  const items = await loadLoiNhacSongIndex(tempDir);
  if (items.length === 0) return null;
  const { title, rawParts } = extractSongMetadata(songHint);
  const candidateItems = [];
  const seenSlugs = /* @__PURE__ */ new Set();
  const addItems = (list) => {
    for (const it of list) {
      if (seenSlugs.has(it.slug)) continue;
      seenSlugs.add(it.slug);
      candidateItems.push(it);
    }
  };
  if (!options.acousticOnly && title) {
    addItems(searchLoiNhacSongIndex(items, title, "title", 3));
    const words = title.split(/\s+/).filter(Boolean);
    if (candidateItems.length === 0 && words.length >= 4) {
      addItems(searchLoiNhacSongIndex(items, words.slice(0, 3).join(" "), "title", 2));
    }
    if (candidateItems.length === 0 && rawParts.length >= 2 && rawParts[1]) {
      addItems(searchLoiNhacSongIndex(items, rawParts[1], "title", 2));
    }
  }
  if (whisperLines.length > 0 && candidateItems.length < 3) {
    const cleanPhrases = whisperLines.map((l) => l.text.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim()).filter((t) => {
      const wc = t.split(/\s+/).length;
      return wc >= 4 && wc <= 9;
    }).slice(0, 3);
    for (const phrase of cleanPhrases) {
      addItems(searchLoiNhacSongIndex(items, phrase, "lyric", 2));
    }
  }
  const toFetch = candidateItems.slice(0, 4);
  if (toFetch.length === 0) return null;
  const pages = await Promise.all(
    toFetch.map((item) => fetchLoiNhacSongPageCached(item, tempDir, 4500))
  );
  const validCandidates = pages.filter((c) => Boolean(c));
  if (validCandidates.length === 0) return null;
  return pickBestCandidate(validCandidates, whisperLines, songHint);
}
async function fetchSingleSongCandidatePool(songHint, tempDir) {
  if (!songHint) return [];
  const { title } = extractSongMetadata(songHint);
  const [basePool, lnsCandidates] = await Promise.all([
    fetchLyricsCandidatePool(songHint, tempDir).catch(() => []),
    title ? searchLoiNhacSongCandidates(title, tempDir, { mode: "title", maxFetch: 3 }).catch(() => []) : Promise.resolve([])
  ]);
  const merged = [];
  const seen = /* @__PURE__ */ new Set();
  const addUnique = (cand) => {
    const txt = (cand.syncedLyrics || cand.plainLyrics || "").trim();
    if (txt.length <= 40) return;
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}:${txt.slice(0, 80)}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    merged.push(cand);
  };
  for (const c of basePool) {
    if (title && isStrongTitleMatch(c.trackName, title)) addUnique(c);
  }
  for (const c of lnsCandidates) {
    if (title && isStrongTitleMatch(c.trackName, title)) addUnique(c);
  }
  for (const c of basePool) addUnique(c);
  for (const c of lnsCandidates) addUnique(c);
  return merged;
}

// server/brain/mashup/textNorm.mjs
var MASHUP_KEYWORD_RE = /\b(?:mashup|li[êe]n\s*kh[úu]c|lk|medley|nonstop|\d+\s*in\s*1)\b/i;
var MASHUP_PREFIX_RE = /^\s*(?:mashup|li[êe]n\s*kh[úu]c|lk|medley|nonstop|\d+\s*in\s*1)\b[\s:.\-–—|]*/i;
var MULTI_TITLE_CONNECTOR_RE = /\s+[x×+]\s+|\s+&\s+|\s*\/\s*/i;
var STRICT_MASHUP_CONNECTOR_RE = /\s+[x×+]\s+/i;
var PRODUCER_COLLAB_TOKEN_RE = /\b(?:dj|prod\.?|remix|ft\.?|feat\.?|h2o|masew|orinn|freak\s*d|cm1x|acv|drum7|onionn)\b/i;
var GENERIC_NON_TITLE_RE = /^(?:nh[ạa]c\s+tr[ẻe](?:\s+bu[ồo]n)?|nh[ạa]c\s+bu[ồo]n|nh[ạa]c\s+hoa|nh[ạa]c\s+remix|remix|vinahouse|nonstop|hot\s*trend|vol\.?\s*\d+|p\.?\s*\d+|ph[ầa]n\s*\d+|t[ậa]p\s*\d+|top\s*\d+|tuy[ểe]n\s*t[ậa]p|best\s*of|mix)$/i;
function cleanSingleTitlePart(raw) {
  const cleaned = extractSongMetadata(raw).title.replace(MASHUP_PREFIX_RE, "").replace(/^\s*\d+[\s.):\-]+/, "").replace(/^[•·\-–—*]+\s*/, "").replace(/\s+(?:ft\.?|feat\.?)\s+.*$/i, "").replace(/\s{2,}/g, " ").trim();
  if (!cleaned || cleaned.length < 2) return "";
  if (GENERIC_NON_TITLE_RE.test(cleaned)) return "";
  return cleaned;
}
function looksLikePastedLyricsText(rawText) {
  const text = String(rawText || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 3) return false;
  const titleLike = lines.filter((l) => /\s[-–—|]\s|\|/.test(l)).length;
  if (titleLike / lines.length >= 0.5) return false;
  const wordCounts = lines.map((l) => l.split(/\s+/).filter(Boolean).length);
  const total = wordCounts.reduce((a, b) => a + b, 0);
  const avg = total / lines.length;
  const stanzaBreaks = (text.trim().match(/\n\s*\n/g) || []).length;
  return lines.length >= 4 && avg >= 6.5 || lines.length >= 6 && avg >= 5 && stanzaBreaks >= 1 || total >= 60;
}
function normalizeMashupLyricsBody(body) {
  if (!body || typeof body !== "object") return false;
  const src = String(body.lyricSource || "auto");
  if (src === "mashup-titles") {
    const txt = String(body.mashupTitlesText || "");
    if (!looksLikePastedLyricsText(txt)) return false;
    body.lyricSource = "custom-paste";
    body.customLyricsText = txt;
    body.mashupTitlesText = "";
    body._autoConvertedMashupLyrics = true;
    body._smartLyricNote = "Tự nhận: lời bài hát";
    return true;
  }
  if (src !== "auto") return false;
  const unified = String(body.customLyricsText || "").trim();
  if (!unified) return false;
  if (looksLikePastedLyricsText(unified)) {
    body.lyricSource = "custom-paste";
    body._smartLyricNote = "Tự nhận: lời bài hát";
    return true;
  }
  const info = parseMashupTitles("", unified);
  if (info.titles.length >= 2) {
    body.lyricSource = "mashup-titles";
    body.mashupTitlesText = unified;
    body.customLyricsText = "";
    body._smartLyricNote = `Tự nhận: Mashup ${info.titles.length} bài`;
    return true;
  }
  if (info.titles.length === 1) {
    body.lyricSource = "auto";
    body.videoTitle = info.titles[0];
    body.songTitle = info.titles[0];
    body.customLyricsText = "";
    body._smartLyricNote = `Tự nhận: bài đơn "${info.titles[0]}"`;
    return true;
  }
  return false;
}
function parseMashupTitles(songHint, manualTitlesText = "") {
  const manualClean = (manualTitlesText || "").trim();
  if (manualClean) {
    const rawItems = manualClean.split(/\r?\n/).flatMap((line) => {
      const trimmed = line.trim();
      if (!trimmed) return [];
      return MULTI_TITLE_CONNECTOR_RE.test(trimmed) ? trimmed.split(MULTI_TITLE_CONNECTOR_RE) : [trimmed];
    }).map((item) => cleanSingleTitlePart(item)).filter(Boolean);
    const unique = [...new Set(rawItems)];
    return {
      isMashup: unique.length > 0,
      hasMashupKeyword: true,
      titles: unique.slice(0, 12)
    };
  }
  const nfc = (songHint || "").normalize("NFC").trim();
  if (!nfc) return { isMashup: false, hasMashupKeyword: false, titles: [] };
  const strippedExt = nfc.replace(/\.(mp4|mkv|avi|mov|webm|mp3|wav|flac|m4a)$/i, "").replace(/^\d+[\s._-]+/, "").replace(/\[[^\]]*\]/g, " ").replace(/_/g, " ").replace(/\s{2,}/g, " ").trim();
  const hasMashupKeyword = MASHUP_KEYWORD_RE.test(strippedExt);
  const outerParts = strippedExt.split(/\s+[-–—|]\s+|\s*\|\s*/).map((p) => p.trim()).filter(Boolean);
  const connectorPart = hasMashupKeyword ? outerParts.find((p) => MULTI_TITLE_CONNECTOR_RE.test(p)) : outerParts.length === 1 && STRICT_MASHUP_CONNECTOR_RE.test(outerParts[0]) ? outerParts[0] : void 0;
  if (connectorPart) {
    const splitter = hasMashupKeyword ? MULTI_TITLE_CONNECTOR_RE : STRICT_MASHUP_CONNECTOR_RE;
    const rawSubParts = connectorPart.replace(MASHUP_PREFIX_RE, "").split(splitter);
    const looksLikeProducerCollab = !hasMashupKeyword && rawSubParts.some((raw) => {
      const cleaned = cleanSingleTitlePart(raw);
      const wc = cleaned.split(/\s+/).filter(Boolean).length;
      return wc < 2 || PRODUCER_COLLAB_TOKEN_RE.test(raw);
    });
    if (!looksLikeProducerCollab) {
      const subParts = rawSubParts.map((s) => cleanSingleTitlePart(s)).filter(Boolean);
      const unique = [...new Set(subParts)];
      if (unique.length >= 2) {
        return {
          isMashup: true,
          hasMashupKeyword: true,
          titles: unique.slice(0, 10)
        };
      }
    }
  }
  if (hasMashupKeyword) {
    const cleanedParts = outerParts.map((p) => cleanSingleTitlePart(p)).filter(Boolean);
    const expanded = [];
    for (const part of cleanedParts) {
      if (part.includes(",")) {
        for (const sub of part.split(",")) {
          const c = cleanSingleTitlePart(sub);
          if (c) expanded.push(c);
        }
      } else {
        expanded.push(part);
      }
    }
    const unique = [...new Set(expanded)];
    return {
      isMashup: true,
      hasMashupKeyword: true,
      titles: unique.length >= 2 ? unique.slice(0, 10) : []
    };
  }
  return { isMashup: false, hasMashupKeyword: false, titles: [] };
}
function parseCustomMultiSongText(rawText) {
  const normalized = (rawText || "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;
  const dividerRe = /^\s*(?:---+|===+|\*\*\*+)\s*$/;
  const songHeaderRe = /^\s*(?:\[\s*(?:b[àa]i|song|track)\s*\d*[^\]]*\]|(?:b[àa]i|song|track)\s*\d+\s*[:：\-]\s*(.*))$/i;
  const decoratedHeaderRe = /^\s*(?:={3,}|-{3,}|\*{3,}|#{2,})\s*(.*?\S)\s*(?:={3,}|-{3,}|\*{3,}|#{2,})?\s*$/;
  const cleanHeaderTitle = (raw) => String(raw || "").replace(/^\s*(?:b[àa]i|song|track)?\s*\d{1,3}\s*[.):\-]\s*/i, "").split(/\s+[—–-]\s+/)[0].replace(/^[\s"'“”]+|[\s"'“”]+$/g, "").trim();
  const blocks = [];
  let curTitle = "Bài 1";
  let curLines = [];
  const titleCounts = /* @__PURE__ */ new Map();
  const pushBlock = () => {
    const cleanBodyLines = curLines.filter((l) => l.trim() && !isMetadataCreditLine(l));
    const body = cleanBodyLines.join("\n").trim();
    if (body.length >= 20) {
      const baseTitle = (curTitle || `Bài ${blocks.length + 1}`).trim();
      const normKey = normalizeVi(baseTitle) || baseTitle.toLowerCase();
      const prevCount = titleCounts.get(normKey) || 0;
      titleCounts.set(normKey, prevCount + 1);
      const finalTitle = prevCount > 0 ? `${baseTitle} (Phần ${prevCount + 1})` : baseTitle;
      blocks.push({ title: finalTitle, lines: cleanBodyLines });
    }
    curLines = [];
  };
  for (const rawLine of normalized.split("\n")) {
    if (dividerRe.test(rawLine)) {
      pushBlock();
      curTitle = `Bài ${blocks.length + 1}`;
      continue;
    }
    const decoM = rawLine.match(decoratedHeaderRe);
    if (decoM) {
      pushBlock();
      curTitle = cleanHeaderTitle(decoM[1]) || `Bài ${blocks.length + 1}`;
      continue;
    }
    const headerM = rawLine.match(songHeaderRe);
    if (headerM) {
      pushBlock();
      const extracted = (headerM[1] || rawLine.replace(/^\[|\]$/g, "")).trim();
      curTitle = extracted || `Bài ${blocks.length + 1}`;
      continue;
    }
    if (isAllCapsSongHeaderLine(rawLine)) {
      pushBlock();
      const extractedTitle = rawLine.trim().replace(/[:：]\s*$/, "").trim();
      curTitle = extractedTitle || `Bài ${blocks.length + 1}`;
      continue;
    }
    if (isMetadataCreditLine(rawLine)) {
      continue;
    }
    curLines.push(rawLine);
  }
  pushBlock();
  if (blocks.length < 2) return null;
  return blocks.map((b, idx) => ({
    trackName: b.title || `Bài ${idx + 1}`,
    plainLyrics: stripChordNotationFromText(b.lines.join("\n")).trim() || b.lines.join("\n").trim(),
    source: "custom"
  }));
}
async function fetchMultiSongCandidatePool(titles, tempDir, maxConcurrency = 3) {
  const cleanTitles = [...new Set(titles.map((t) => t.trim()).filter(Boolean))].slice(0, 10);
  if (cleanTitles.length === 0) return [];
  const pool = [];
  const seen = /* @__PURE__ */ new Set();
  const addUnique = (cand) => {
    const txt = (cand.syncedLyrics || cand.plainLyrics || "").trim();
    if (txt.length <= 40) return;
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}:${txt.slice(0, 80)}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    pool.push(cand);
  };
  let cursor = 0;
  const workers = Array.from({ length: Math.min(maxConcurrency, cleanTitles.length) }, async () => {
    while (cursor < cleanTitles.length) {
      const title = cleanTitles[cursor++];
      try {
        const list = await fetchLyricsCandidatePool(title, tempDir, { skipPrefixFallback: true });
        let exactMatches = list.filter((item) => isStrongTitleMatch(item.trackName, title));
        let lnsList = [];
        const hasViSiteExact = exactMatches.some(
          (item) => item.source === "lyrics.vn" || item.source === "loinhacsong.pro"
        );
        if (exactMatches.length === 0 || !hasViSiteExact && exactMatches.length < 3) {
          lnsList = await searchLoiNhacSongCandidates(title, tempDir, { mode: "title", maxFetch: 3 });
          exactMatches = [...exactMatches, ...lnsList.filter((item) => isStrongTitleMatch(item.trackName, title))];
        }
        if (exactMatches.length > 0) {
          for (const item of exactMatches) addUnique(item);
        } else {
          for (const item of [...list, ...lnsList]) addUnique(item);
        }
      } catch {
      }
    }
  });
  await Promise.all(workers);
  return pool;
}
function fnv1aHash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function buildWhisperHotwordsFromText(rawText, maxUniqueWords = 380) {
  const cleaned = stripLrcTimestamps(stripChordNotationFromText(rawText || "") || rawText || "");
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^[-_=~*]{3,}$/.test(trimmed) || /^(?:={3,}|-{3,}|\*{3,}|#{2,})\s*.*\S\s*(?:={3,}|-{3,}|\*{3,}|#{2,})?$/.test(trimmed)) continue;
    for (const tok of tokenizeLyricWords(trimmed)) {
      const clean = cleanAcousticToken(tok);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
      if (out.length >= maxUniqueWords) {
        break;
      }
    }
    if (out.length >= maxUniqueWords) break;
  }
  out.sort((a, b) => fnv1aHash32(a) - fnv1aHash32(b));
  return out.join(" ");
}
function buildWhisperHotwordsFromCandidates(candidates, maxUniqueWords = 380) {
  if (!candidates || candidates.length === 0) return "";
  const combined = candidates.map((c) => c.plainLyrics || c.syncedLyrics || "").filter(Boolean).join("\n");
  return buildWhisperHotwordsFromText(combined, maxUniqueWords);
}

// server/brain/routes/aiAlign.mjs
import { Router as Router8 } from "express";

// server/brain/routes/aiWorkerRunners.mjs
import { spawn as spawn44 } from "child_process";
import crypto23 from "crypto";
import fs74 from "fs";
import path83 from "path";
function createAiWorkerRunners(ctx) {
  function formatOfflineAsrLabel(modelName) {
    const key = String(modelName || "large-v3-turbo").trim().toLowerCase();
    if (key === "large-v3") return "Karamax Voice Global (Đa ngôn ngữ)";
    return "Karamax Voice VN Pro";
  }
  async function runWhisperAligner(vocalsPath, lyricsHintJsonPath, promptText, modelName, jobId, hotwordsText, priority = 10, ctcEngineOverride) {
    ctx.updateJobProgress(jobId, { lyricsProgress: 5, lyricsMsg: `Starting ${formatOfflineAsrLabel(modelName)}...` });
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const outJson = path83.join(ctx.tempDir, `whisper_aligned_${suffix}.json`);
    const hotwordsPath = hotwordsText && hotwordsText.trim() ? path83.join(ctx.tempDir, `whisper_hotwords_${suffix}.txt`) : null;
    try {
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path83.join(ctx.projectRoot, "python_worker", "vocal_transcribe_align.py");
      const effectiveCtcForAsr = String(ctcEngineOverride || cfg.ctcEngine || "auto");
      const cliArgs = [
        "--vocals",
        vocalsPath,
        "--output-json",
        outJson,
        "--model",
        modelName,
        "--cpu-threads",
        String(ctx.hwProfile.cpuThreadsPerWorker || 4),
        "--ctc-engine",
        effectiveCtcForAsr
      ];
      if (lyricsHintJsonPath && fs74.existsSync(lyricsHintJsonPath)) {
        cliArgs.push("--lyrics-json", lyricsHintJsonPath);
      }
      if (hotwordsPath && hotwordsText) {
        fs74.writeFileSync(hotwordsPath, hotwordsText, "utf8");
        cliArgs.push("--hotwords-file", hotwordsPath);
      }
      if (promptText) {
        cliArgs.push("--prompt", promptText);
      }
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "transcribe",
        cliArgs,
        jobId,
        timeoutMs: 6e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          lyricsProgress: pct,
          lyricsMsg: msg || "Aligning vocals..."
        }),
        mapDaemonResult: () => {
          if (!fs74.existsSync(outJson)) {
            throw new Error("Daemon transcribe did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn44(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const lines = carry.split(/\r?\n/);
            carry = lines.pop() || "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: p.progress,
                    lyricsMsg: p.message || "Aligning vocals..."
                  });
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs74.existsSync(outJson)) {
        const raw = JSON.parse(fs74.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw) && raw.length > 0) {
          return raw;
        }
      }
      return null;
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [outJson, hotwordsPath]) {
        if (!fp) continue;
        try {
          if (fs74.existsSync(fp)) fs74.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function runTargetedHoleWhisper(vocalsPath, holeSpecs, modelName, promptText, jobId, priority = 11) {
    if (!vocalsPath || !fs74.existsSync(vocalsPath) || holeSpecs.length === 0) return [];
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 68,
      lyricsMsg: `Quét bổ sung ${holeSpecs.length} đoạn giọng hát còn thiếu lời...`
    });
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const holesJson = path83.join(ctx.tempDir, `whisper_holes_in_${suffix}.json`);
    const outJson = path83.join(ctx.tempDir, `whisper_holes_out_${suffix}.json`);
    try {
      fs74.writeFileSync(
        holesJson,
        JSON.stringify(
          holeSpecs.map((h) => ({
            start: h.start,
            end: h.end,
            hotwords: h.hotwords
          }))
        ),
        "utf8"
      );
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path83.join(ctx.projectRoot, "python_worker", "vocal_transcribe_align.py");
      const cliArgs = [
        "--vocals",
        vocalsPath,
        "--holes-json",
        holesJson,
        "--output-json",
        outJson,
        "--model",
        modelName,
        "--cpu-threads",
        String(ctx.hwProfile.cpuThreadsPerWorker || 4)
      ];
      if (promptText) cliArgs.push("--prompt", promptText);
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "transcribe",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        mapDaemonResult: () => {
          if (!fs74.existsSync(outJson)) {
            throw new Error("Daemon targeted hole whisper did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn44(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs74.existsSync(outJson)) {
        const raw = JSON.parse(fs74.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw)) {
          return raw;
        }
      }
      return [];
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [holesJson, outJson]) {
        try {
          if (fs74.existsSync(fp)) fs74.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function ensureDryVocalsForAi(vocalsPath, enableDryVocal, jobId, vocalEngineOverride, priority = 8) {
    if (!enableDryVocal || !vocalsPath || !fs74.existsSync(vocalsPath)) return vocalsPath;
    const baseLower = path83.basename(vocalsPath).toLowerCase();
    if (baseLower === "vocals_dry.wav" || baseLower === "vocals_dry.flac") return vocalsPath;
    const cfg = ctx.loadConfig();
    const effectiveVocalEngine = vocalEngineOverride || cfg.vocalEngine || "auto";
    const wantRoformer = effectiveVocalEngine === "roformer" || effectiveVocalEngine === "auto" && ctx.hwProfile.hasNvidiaGpu;
    const preferredExt = path83.extname(vocalsPath).toLowerCase() === ".flac" || ctx.normalizeStemFormat(cfg.stemFormat) === "flac" ? ".flac" : ".wav";
    const vocalsDir = path83.dirname(vocalsPath);
    const siblingCandidates = [.../* @__PURE__ */ new Set([`vocals_dry${preferredExt}`, "vocals_dry.wav", "vocals_dry.flac"])].map(
      (name) => path83.join(vocalsDir, name)
    );
    const siblingDry = path83.join(vocalsDir, `vocals_dry${preferredExt}`);
    const siblingMeta = path83.join(vocalsDir, "vocals_dry.meta.json");
    try {
      const existingDry = siblingCandidates.find((p) => fs74.existsSync(p) && fs74.statSync(p).size > 16e3);
      if (existingDry) {
        let metaEngine = "";
        if (fs74.existsSync(siblingMeta)) {
          try {
            metaEngine = String(JSON.parse(fs74.readFileSync(siblingMeta, "utf8"))?.engine || "");
          } catch {
            metaEngine = "";
          }
        }
        if (!wantRoformer || metaEngine.includes("roformer")) {
          return existingDry;
        }
      }
    } catch {
    }
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 6,
      lyricsMsg: wantRoformer ? "Đang khử vang/nhại SOTA (Mel-Band RoFormer 19.2dB GPU) tạo giọng khô cho AI..." : "Đang khử vang/nhại (UVR De-Reverb) tạo giọng khô cho AI..."
    });
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    try {
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path83.join(ctx.projectRoot, "python_worker", "separate.py");
      let resolvedDryEngine = wantRoformer ? "roformer_dereverb" : "dereverb_hq";
      const dereverbCliArgs = [
        "--dereverb-only",
        vocalsPath,
        "--output-dry",
        siblingDry,
        "--vocal-engine",
        effectiveVocalEngine
      ];
      if (preferredExt === ".flac") {
        dereverbCliArgs.push("--stem-format", "flac");
      }
      const dereverbArgs = [pyScript, ...dereverbCliArgs];
      await ctx.runPythonStageWithFallback({
        method: "separate",
        cliArgs: dereverbCliArgs,
        jobId,
        timeoutMs: 6e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          lyricsProgress: Math.min(18, 6 + Math.round(pct * 0.12)),
          lyricsMsg: msg || "Đang khử vang giọng hát..."
        }),
        mapDaemonResult: (res) => {
          if (res.engine) {
            resolvedDryEngine = String(res.engine);
          }
          if (!fs74.existsSync(siblingDry)) {
            throw new Error("Daemon dereverb did not produce vocals_dry output");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn44(pyBin, dereverbArgs, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: Math.min(18, 6 + Math.round(p.progress * 0.12)),
                    lyricsMsg: p.message || "Đang khử vang giọng hát..."
                  });
                } else if (p.status === "success" && p.engine) {
                  resolvedDryEngine = String(p.engine);
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (fs74.existsSync(siblingDry) && fs74.statSync(siblingDry).size > 16e3) {
        try {
          fs74.writeFileSync(siblingMeta, JSON.stringify({ engine: resolvedDryEngine }), "utf8");
        } catch {
        }
        return siblingDry;
      }
    } catch (err) {
      if (err instanceof DaemonCancelledError) throw err;
    } finally {
      ctx.aiSemaphore.release();
    }
    return vocalsPath;
  }
  async function runCtcPhraseSpotter(vocalsPath, mode, payload, ctcEngine = "wav2vec2_vi", jobId, priority = 11) {
    if (!vocalsPath || !fs74.existsSync(vocalsPath)) return null;
    await ctx.aiSemaphore.acquire(jobId || null, priority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inJson = path83.join(ctx.tempDir, `spotter_in_${suffix}.json`);
    const outJson = path83.join(ctx.tempDir, `spotter_out_${suffix}.json`);
    try {
      fs74.writeFileSync(inJson, JSON.stringify(payload), "utf8");
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path83.join(ctx.projectRoot, "python_worker", "ctc_phrase_spotter.py");
      const cliArgs = [
        vocalsPath,
        "--mode",
        mode,
        "--input-json",
        inJson,
        "--output-json",
        outJson,
        "--ctc-engine",
        ctcEngine === "wav2vec2_en" || ctcEngine === "qwen3_global" ? "wav2vec2_en" : "wav2vec2_vi"
      ];
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "ctc_spot",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        onProgress: (pct, msg) => {
          if (jobId) {
            ctx.updateJobProgress(jobId, {
              lyricsProgress: Math.min(82, 70 + Math.round(pct * 0.12)),
              lyricsMsg: msg || "Đang dò âm vị CTC Wav2Vec2-VN..."
            });
          }
        },
        mapDaemonResult: () => {
          if (!fs74.existsSync(outJson)) {
            throw new Error("Daemon ctc_spot did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn44(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number" && jobId) {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: Math.min(82, 70 + Math.round(p.progress * 0.12)),
                    lyricsMsg: p.message || "Đang dò âm vị CTC Wav2Vec2-VN..."
                  });
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs74.existsSync(outJson)) {
        return JSON.parse(fs74.readFileSync(outJson, "utf8"));
      }
      return null;
    } catch (err) {
      if (err instanceof DaemonCancelledError) throw err;
      return null;
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [inJson, outJson]) {
        try {
          if (fs74.existsSync(fp)) fs74.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function runAcousticRepeatMatcher(vocalsPath, lines, jobId) {
    if (!vocalsPath || !fs74.existsSync(vocalsPath) || lines.length < 5) {
      return { lines, repairedEvents: [] };
    }
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 70,
      lyricsMsg: "Đang đối chiếu phổ âm thanh (Acoustic DTW) phục hồi điệp khúc lặp..."
    });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inJson = path83.join(ctx.tempDir, `dtw_in_${suffix}.json`);
    const outJson = path83.join(ctx.tempDir, `dtw_out_${suffix}.json`);
    try {
      fs74.writeFileSync(inJson, JSON.stringify(lines), "utf8");
      const cfg = ctx.loadConfig();
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path83.join(ctx.projectRoot, "python_worker", "acoustic_repeat_match.py");
      let repairedEvents = [];
      const cliArgs = ["--vocals", vocalsPath, "--lines-json", inJson, "--output-json", outJson];
      await ctx.runPythonStageWithFallback({
        method: "acoustic_repeat",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        mapDaemonResult: (rpcRes) => {
          if (Array.isArray(rpcRes.repairedEvents)) {
            repairedEvents = rpcRes.repairedEvents;
          }
          if (!fs74.existsSync(outJson)) {
            throw new Error("Daemon acoustic_repeat did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn44(pyBin, [pyScript, ...cliArgs], {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (p.status === "success" && Array.isArray(p.repairedEvents)) {
                  repairedEvents = p.repairedEvents;
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs74.existsSync(outJson)) {
        const raw = JSON.parse(fs74.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw) && raw.length > 0) {
          return { lines: raw, repairedEvents };
        }
      }
      return { lines, repairedEvents: [] };
    } catch (err) {
      if (err instanceof DaemonCancelledError) throw err;
      return { lines, repairedEvents: [] };
    } finally {
      for (const fp of [inJson, outJson]) {
        try {
          if (fs74.existsSync(fp)) fs74.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  async function runCtcForcedAligner(vocalsPath, lines, mode = "anchored", ktvLeadMs = 15, jobId, holeSpecs, options) {
    if (!vocalsPath || !fs74.existsSync(vocalsPath)) return null;
    if (mode !== "stanzas" && lines.length === 0) return null;
    if (mode === "stanzas" && (!options?.stanzas || options.stanzas.length === 0)) return null;
    const cfg = ctx.loadConfig();
    const rawCtcEngine = options?.ctcEngine || cfg.ctcEngine || "auto";
    const ctcEngine = rawCtcEngine === "qwen3_global" ? "qwen3_global" : rawCtcEngine === "wav2vec2_en" ? "wav2vec2_en" : rawCtcEngine === "auto" ? "auto" : "wav2vec2_vi";
    const syncLabel = ctcEngine === "qwen3_global" ? "Karamax Sync Global (11 ngôn ngữ)" : ctcEngine === "wav2vec2_en" ? "Karamax Sync Global" : ctcEngine === "auto" ? "Karamax Sync Auto" : "Karamax Sync VN Pro";
    ctx.updateJobProgress(jobId, {
      lyricsProgress: 72,
      lyricsMsg: `Đang căn chữ ${syncLabel}...`
    });
    const alignPriority = Number.isFinite(Number(options?.priority)) ? Number(options.priority) : 12;
    await ctx.aiSemaphore.acquire(jobId || null, alignPriority);
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inJson = path83.join(ctx.tempDir, `ctc_in_${suffix}.json`);
    const outJson = path83.join(ctx.tempDir, `ctc_out_${suffix}.json`);
    const stanzasJson = mode === "stanzas" && options?.stanzas ? path83.join(ctx.tempDir, `ctc_stanzas_${suffix}.json`) : null;
    const holeCandJson = mode === "anchored" && holeSpecs && holeSpecs.length > 0 ? path83.join(ctx.tempDir, `ctc_holes_${suffix}.json`) : null;
    try {
      fs74.writeFileSync(inJson, JSON.stringify(lines), "utf8");
      const pyBin = resolvePythonBinary(ctx.projectRoot, cfg.pythonBinOverride);
      const pyScript = path83.join(ctx.projectRoot, "python_worker", "ctc_forced_align.py");
      const cliArgs = [
        "--vocals",
        vocalsPath,
        "--lines-json",
        inJson,
        "--output-json",
        outJson,
        "--mode",
        mode,
        "--ctc-engine",
        ctcEngine,
        "--ktv-lead-ms",
        String(Math.max(0, Number.isFinite(ktvLeadMs) ? ktvLeadMs : 15))
      ];
      if (mode === "region" && typeof options?.regionStart === "number" && typeof options?.regionEnd === "number") {
        cliArgs.push("--region-start", String(options.regionStart), "--region-end", String(options.regionEnd));
      }
      if (stanzasJson && options?.stanzas) {
        fs74.writeFileSync(stanzasJson, JSON.stringify(options.stanzas), "utf8");
        cliArgs.push("--stanzas-json", stanzasJson);
      }
      if (holeCandJson && holeSpecs) {
        fs74.writeFileSync(
          holeCandJson,
          JSON.stringify(
            holeSpecs.map((h) => ({
              start: h.start,
              end: h.end,
              role: h.role,
              candidates: h.candidates,
              controls: h.controls
            }))
          ),
          "utf8"
        );
        cliArgs.push("--hole-candidates-json", holeCandJson);
      }
      if (options?.beatAudioPath && fs74.existsSync(options.beatAudioPath)) {
        cliArgs.push("--beat-audio", options.beatAudioPath);
        const beatHash = crypto23.createHash("sha1").update(String(options.beatAudioPath)).digest("hex").slice(0, 12);
        const beatCachePath = options.beatGridJsonPath || path83.join(ctx.tempDir, `beat_grid_${beatHash}.json`);
        cliArgs.push("--beat-grid-json", beatCachePath);
      }
      if (options?.disableBeatSnap) {
        cliArgs.push("--disable-beat-snap");
      }
      if (options?.disableAcousticOnset) {
        cliArgs.push("--disable-acoustic-onset");
      }
      const args = [pyScript, ...cliArgs];
      await ctx.runPythonStageWithFallback({
        method: "ctc_align",
        cliArgs,
        jobId,
        timeoutMs: 3e5,
        onProgress: (pct, msg) => ctx.updateJobProgress(jobId, {
          lyricsProgress: pct,
          lyricsMsg: msg || "CTC Forced Alignment..."
        }),
        mapDaemonResult: () => {
          if (!fs74.existsSync(outJson)) {
            throw new Error("Daemon ctc_align did not write output JSON");
          }
        },
        fallbackSpawn: () => new Promise((resolve) => {
          const proc = ctx.registerSubprocess(
            spawn44(pyBin, args, {
              cwd: ctx.projectRoot,
              env: buildPythonWorkerEnv(ctx.projectRoot),
              windowsHide: true
            }),
            jobId
          );
          let carry = "";
          proc.stdout?.on("data", (chunk) => {
            carry += chunk.toString();
            const rows = carry.split(/\r?\n/);
            carry = rows.pop() || "";
            for (const row of rows) {
              const trimmed = row.trim();
              if (!trimmed.startsWith("{")) continue;
              try {
                const p = JSON.parse(trimmed);
                if (typeof p.progress === "number") {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: p.progress,
                    lyricsMsg: p.message || "CTC Forced Alignment..."
                  });
                }
              } catch {
              }
            }
          });
          proc.on("error", () => resolve());
          proc.on("close", () => resolve());
        })
      });
      if (ctx.pythonDaemon.isJobCancelled(jobId)) {
        throw new DaemonCancelledError();
      }
      if (fs74.existsSync(outJson)) {
        const raw = JSON.parse(fs74.readFileSync(outJson, "utf8"));
        if (Array.isArray(raw) && raw.length > 0) {
          return raw;
        }
      }
      return null;
    } finally {
      ctx.aiSemaphore.release();
      for (const fp of [inJson, outJson, holeCandJson, stanzasJson]) {
        if (!fp) continue;
        try {
          if (fs74.existsSync(fp)) fs74.unlinkSync(fp);
        } catch {
        }
      }
    }
  }
  function resolveBeatAudioPath(reqBody, targetAudio) {
    const candidates = [
      reqBody?.beatAudioPath,
      reqBody?.instrumentalPath,
      reqBody?.audioPath
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.trim() && fs74.existsSync(c)) {
        return c;
      }
    }
    if (targetAudio) {
      const dir = path83.dirname(targetAudio);
      for (const name of ["instrumental.wav", "instrumental.flac", "no_vocals.wav", "no_vocals.flac"]) {
        const sibling = path83.join(dir, name);
        if (fs74.existsSync(sibling)) return sibling;
      }
    }
    return void 0;
  }
  return {
    formatOfflineAsrLabel,
    runWhisperAligner,
    runTargetedHoleWhisper,
    ensureDryVocalsForAi,
    runCtcPhraseSpotter,
    runAcousticRepeatMatcher,
    runCtcForcedAligner,
    resolveBeatAudioPath
  };
}

// server/brain/sectionMapParser.mjs
function parseLyricsToSectionStanzas(rawText, maxLinesPerStanza = 6) {
  const cleaned = (rawText || "").replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  const songChunks = cleaned.split(/\n\s*(?:---+|\={3,}|\*{3,})\s*\n/g).map((s) => s.trim()).filter(Boolean);
  const stanzas = [];
  for (let sIdx = 0; sIdx < songChunks.length; sIdx++) {
    const songNum = sIdx + 1;
    let songBody = songChunks[sIdx];
    let songLabel = songChunks.length > 1 ? `Bài ${songNum}` : "Lời bài hát";
    const firstNl = songBody.indexOf("\n");
    const firstLine = (firstNl >= 0 ? songBody.slice(0, firstNl) : songBody).trim();
    const headerMatch = firstLine.match(/^(?:#+\s*|\[(?:bài|song|track)\s*\d*[:.\-\s]*)(.+?)\]?$/i);
    if (headerMatch && headerMatch[1].trim().length >= 2 && firstNl >= 0) {
      songLabel = headerMatch[1].trim().slice(0, 36);
      songBody = songBody.slice(firstNl + 1).trim();
    }
    const rawBlocks = songBody.split(/\n\s*\n+/).map((blk) => {
      const chordClean = stripChordNotationFromText(blk) || blk;
      return chordClean.split("\n").map((l) => l.replace(/^\[[^\]]+\]\s*/, "").trim()).filter(
        (l) => l && !/^[-=*]{3,}$/.test(l) && !/^(?:verse|chorus|điệp khúc|pre-chorus|bridge|outro|intro|rap)\s*\d*:?$/i.test(l)
      );
    }).filter((lines) => lines.length > 0);
    let localStanzaNum = 0;
    for (const blk of rawBlocks) {
      if (blk.length > maxLinesPerStanza + 2) {
        for (let i = 0; i < blk.length; i += maxLinesPerStanza) {
          const slice = blk.slice(i, i + maxLinesPerStanza);
          if (slice.length === 0) continue;
          localStanzaNum++;
          const preview = slice[0].split(/\s+/).slice(0, 5).join(" ");
          stanzas.push({
            stanzaIndex: stanzas.length,
            songIndex: songNum,
            songLabel,
            label: `${songLabel} · Khổ ${localStanzaNum} (${preview}…)`,
            lines: slice
          });
        }
      } else {
        localStanzaNum++;
        const preview = blk[0].split(/\s+/).slice(0, 5).join(" ");
        stanzas.push({
          stanzaIndex: stanzas.length,
          songIndex: songNum,
          songLabel,
          label: `${songLabel} · Khổ ${localStanzaNum} (${preview}…)`,
          lines: blk
        });
      }
    }
  }
  return stanzas;
}
function buildPhraseSpotterCandidates(pool) {
  const out = [];
  const seenPerSong = /* @__PURE__ */ new Map();
  for (let sIdx = 0; sIdx < pool.length; sIdx++) {
    const cand = pool[sIdx];
    const songId = sIdx + 1;
    const rawText = (cand.plainLyrics || "").trim() || (cand.syncedLyrics || "").trim();
    if (!rawText) continue;
    const rawParsed = parseLrcLines(rawText);
    const parsed = cand.source === "custom" ? rawParsed.map((item) => ({ ...item, text: item.text.replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0) : rawParsed.map((item) => ({ ...item, text: sanitizeOnlineLyricLine(item.text).replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0);
    let lineIdx = 0;
    const pushCand = (txt, ordIdx) => {
      const clean = (txt || "").trim();
      const ws = clean.split(/\s+/).filter(Boolean);
      if (ws.length < 2) return;
      const dedupKey = `${songId}|${normalizeVi(clean)}`;
      const existing = seenPerSong.get(dedupKey);
      if (existing) {
        if (!existing.allLineIndices.includes(ordIdx)) {
          existing.allLineIndices.push(ordIdx);
        }
        return;
      }
      const entry = { songId, lineIdx: ordIdx, allLineIndices: [ordIdx], text: clean };
      seenPerSong.set(dedupKey, entry);
      out.push(entry);
    };
    for (const item of parsed) {
      const txt = (item.text || "").trim();
      const words = txt.split(/\s+/).filter(Boolean);
      if (words.length < 2) continue;
      const baseIdx = lineIdx++;
      pushCand(txt, baseIdx);
      const formatSubClause = (rawSub) => {
        const t = String(rawSub || "").replace(/^[,;.\-–—\s]+|[,;\-–—\s]+$/g, "").trim();
        return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
      };
      if (words.length > 7) {
        const ranges = computeSemanticSplitRanges(
          words.map((w) => ({ text: w })),
          7
        );
        if (ranges.length >= 2) {
          for (const [a, b] of ranges) {
            const sub = formatSubClause(words.slice(a, b).join(" "));
            if (b - a >= 4 && sub) pushCand(sub, baseIdx);
          }
        }
      }
      if (words.length >= 6 && /[,;…]|\.{2,}|\s[—–-]\s/.test(txt)) {
        const clauses = txt.split(/(?:[,;…]|\.{2,}|\s+[—–-]\s+)/).map((c) => formatSubClause(c)).filter(Boolean);
        if (clauses.length >= 2) {
          for (const cl of clauses) {
            const cw = cl.split(/\s+/).filter(Boolean);
            if (cw.length >= 4 && cw.length < words.length) {
              pushCand(cl, baseIdx);
            }
          }
        }
      }
    }
  }
  return out;
}
function mergeRecoveredLinesIntoTimeline(existingLines, recoveredLines) {
  if (!recoveredLines || recoveredLines.length === 0) {
    return { lines: existingLines, addedCount: 0 };
  }
  const base = existingLines.map((l) => ({ ...l }));
  const officialNormsInBase = /* @__PURE__ */ new Set(
    base.filter((ex) => !ex._isWhisperFallback && ex.text).map((ex) => normalizeVi(ex.text)).filter(Boolean)
  );
  const accepted = [];
  for (const rec of recoveredLines) {
    if (!rec || !rec.text || !rec.text.trim()) continue;
    const rSt = Number(rec.startTime);
    const rEt = Number(rec.endTime);
    if (!Number.isFinite(rSt) || !Number.isFinite(rEt) || rEt <= rSt + 0.12) continue;
    const recNorm = normalizeVi(rec.text);
    const recWc = recNorm ? recNorm.split(" ").filter(Boolean).length : 0;
    const recDur = rEt - rSt;
    if (recWc <= 4) {
      const llr = typeof rec.acousticLlr === "number" ? rec.acousticLlr : null;
      const psim = typeof rec.phoneticSim === "number" ? rec.phoneticSim : null;
      const conf = typeof rec.lineConfidence === "number" ? rec.lineConfidence : null;
      if (llr !== null && llr < -0.58 || psim !== null && psim < 0.42 || conf !== null && conf < 0.68) {
        continue;
      }
      if (recNorm && officialNormsInBase.has(recNorm)) {
        let nearestGap = Infinity;
        for (const ex of base) {
          if (ex._isWhisperFallback) continue;
          const gap = Math.max(rSt - ex.endTime, ex.startTime - rEt);
          if (gap < nearestGap) nearestGap = gap;
        }
        if (nearestGap >= 4) continue;
      }
    }
    const conflictsOfficial = base.some((ex) => {
      if (ex._isWhisperFallback) return false;
      const ov = Math.min(rEt, ex.endTime) - Math.max(rSt, ex.startTime);
      if (ov > 0) {
        const minDur = Math.max(0.25, Math.min(recDur, ex.endTime - ex.startTime));
        if (ov / minDur >= 0.35) return true;
      }
      const exNorm = normalizeVi(ex.text);
      if (recNorm && recNorm === exNorm && recWc >= 2) {
        const edgeGap = Math.max(rSt - ex.endTime, ex.startTime - rEt);
        const exDur = ex.endTime - ex.startTime;
        const maxDupGap = recWc <= 4 ? 3 : 0.85;
        if (edgeGap <= maxDupGap && (recDur < 2.2 || exDur < 2.2 || recWc <= 4)) {
          return true;
        }
      }
      return false;
    });
    if (conflictsOfficial) continue;
    const conflictsAccepted = accepted.some((ac) => {
      const ov = Math.min(rEt, ac.endTime) - Math.max(rSt, ac.startTime);
      if (ov > 0.2) return true;
      const acNorm = normalizeVi(ac.text);
      if (recNorm && recNorm === acNorm && recWc >= 2) {
        const edgeGap = Math.max(rSt - ac.endTime, ac.startTime - rEt);
        const maxDupGap = recWc <= 4 ? 3.5 : 0.85;
        if (edgeGap <= maxDupGap && (recDur < 2.2 || ac.endTime - ac.startTime < 2.2 || recWc <= 4)) {
          return true;
        }
      }
      return false;
    });
    if (conflictsAccepted) continue;
    accepted.push({ ...rec, _isWhisperFallback: false });
  }
  if (accepted.length === 0) {
    return { lines: existingLines, addedCount: 0 };
  }
  const keptBase = base.filter((ex) => {
    if (!ex._isWhisperFallback) return true;
    const exDur = Math.max(0.2, ex.endTime - ex.startTime);
    return !accepted.some((ac) => {
      const ov = Math.min(ex.endTime, ac.endTime) - Math.max(ex.startTime, ac.startTime);
      if (!(ov > 0 && ov / exDur >= 0.3)) return false;
      if (ex._fromCloudAsr) {
        const llr = typeof ac.acousticLlr === "number" ? ac.acousticLlr : -9;
        const psim = typeof ac.phoneticSim === "number" ? ac.phoneticSim : 0;
        return llr >= -0.78 && psim >= 0.48;
      }
      return true;
    });
  });
  const merged = [...keptBase, ...accepted].sort((a, b) => a.startTime - b.startTime);
  for (let i = 0; i < merged.length; i++) {
    merged[i].lineIndex = i + 1;
  }
  return { lines: merged, addedCount: accepted.length };
}
function regionWordSim(a, b) {
  const na = normalizeVi(a || "");
  const nb = normalizeVi(b || "");
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na === "anh" && nb === "em" || na === "em" && nb === "anh") return 0.92;
  if (hasCjkText(a) || hasCjkText(b)) return 0;
  const e1 = normalizeEnglishSingingToken(na);
  const e2 = normalizeEnglishSingingToken(nb);
  if (e1 === e2) return 1;
  const lev = normalizedLevenshteinSim(e1, e2);
  const p1 = decomposeViSyllable(a);
  const p2 = decomposeViSyllable(b);
  if (!p1.norm || !p2.norm) return lev;
  const rhymeSim = normalizedLevenshteinSim(p1.rhyme, p2.rhyme);
  const o1 = ONSET_CONFUSABLES[p1.onset] || p1.onset;
  const o2 = ONSET_CONFUSABLES[p2.onset] || p2.onset;
  const NEAR_ONSET_GROUPS = [
    ["b", "v", "ph", "p"],
    ["n", "l"],
    ["t", "z"],
    ["k", "g"]
  ];
  const isNearPlaceOnset = (x, y) => Boolean(x && y && NEAR_ONSET_GROUPS.some((grp) => grp.includes(x) && grp.includes(y)));
  let onsetSim;
  if (!p1.onset && !p2.onset) {
    onsetSim = rhymeSim >= 0.65 ? 0.85 : rhymeSim >= 0.45 ? 0.45 : 0.2;
  } else if (p1.onset === p2.onset) {
    onsetSim = 1;
  } else if (o1 === o2) {
    onsetSim = 0.88;
  } else if (isNearPlaceOnset(o1, o2)) {
    onsetSim = 0.55;
  } else {
    onsetSim = normalizedLevenshteinSim(o1, o2);
  }
  const codaBonus = p1.rhyme !== p2.rhyme && onsetSim >= 0.7 && isViPhoneticCodaConfusion(p1.rhyme, p2.rhyme) ? 0.16 : 0;
  let viSim = Math.min(0.95, rhymeSim * 0.65 + onsetSim * 0.35 + codaBonus);
  const strongConsonantClash = Boolean(p1.onset && p2.onset && onsetSim < 0.25);
  if (strongConsonantClash) {
    viSim = Math.min(viSim, 0.42);
  }
  if (rhymeSim < 0.4) {
    viSim = Math.min(viSim, 0.42);
  }
  if (strongConsonantClash && (e1.length < 6 || e2.length < 6)) {
    return Number(viSim.toFixed(3));
  }
  return Number(Math.max(lev >= 0.72 && !strongConsonantClash ? lev : 0, viSim).toFixed(3));
}
function scoreBoundaryEdgeMatch(edgeWords, targetWords, mode) {
  if (edgeWords.length < 2 || targetWords.length < edgeWords.length + 2) return 0;
  const slice = mode === "prefix" ? targetWords.slice(0, edgeWords.length) : targetWords.slice(targetWords.length - edgeWords.length);
  let sum = 0;
  for (let i = 0; i < edgeWords.length; i++) {
    sum += regionWordSim(edgeWords[i], slice[i]);
  }
  return sum / edgeWords.length;
}
function alignCandWordsToAsrSlice(candWords, asrWords) {
  const M = candWords.length;
  const N = asrWords.length;
  if (M === 0 || N === 0) return null;
  const dp = Array.from({ length: M + 1 }, () => new Float32Array(N + 1));
  const bt = Array.from({ length: M + 1 }, () => new Uint8Array(N + 1));
  for (let i2 = 1; i2 <= M; i2++) {
    dp[i2][0] = i2 * -0.55;
    bt[i2][0] = 2;
  }
  for (let j2 = 0; j2 <= N; j2++) {
    dp[0][j2] = 0;
    bt[0][j2] = 0;
  }
  for (let i2 = 1; i2 <= M; i2++) {
    const cw = candWords[i2 - 1];
    for (let j2 = 1; j2 <= N; j2++) {
      const sim = regionWordSim(cw, asrWords[j2 - 1].text);
      const subScore = sim >= 0.62 ? 0.45 + 1.55 * sim : sim >= 0.46 ? 0.2 : -0.48;
      const d = dp[i2 - 1][j2 - 1] + subScore;
      const u = dp[i2 - 1][j2] - 0.55;
      const l = dp[i2][j2 - 1] - 0.34;
      if (d >= u && d >= l) {
        dp[i2][j2] = d;
        bt[i2][j2] = 1;
      } else if (u >= l) {
        dp[i2][j2] = u;
        bt[i2][j2] = 2;
      } else {
        dp[i2][j2] = l;
        bt[i2][j2] = 3;
      }
    }
  }
  let bestJ = -1;
  let bestScore = -1e9;
  for (let j2 = 1; j2 <= N; j2++) {
    if (dp[M][j2] > bestScore) {
      bestScore = dp[M][j2];
      bestJ = j2;
    }
  }
  if (bestJ <= 0 || bestScore <= 0) return null;
  const wordAsrIdx = new Int32Array(M).fill(-1);
  let i = M;
  let j = bestJ;
  let a0 = bestJ - 1;
  let a1 = -1;
  let matchedSimSum = 0;
  let matchedCount = 0;
  let strongCount = 0;
  let exactCount = 0;
  while (i > 0) {
    const dir = bt[i][j];
    if (j > 0 && dir === 1) {
      const sim = regionWordSim(candWords[i - 1], asrWords[j - 1].text);
      if (sim >= 0.46) {
        wordAsrIdx[i - 1] = j - 1;
        matchedSimSum += sim;
        if (sim >= 0.56) matchedCount++;
        if (sim >= 0.72) strongCount++;
        if (sim >= 0.9) exactCount++;
        if (j - 1 < a0) a0 = j - 1;
        if (j - 1 > a1) a1 = j - 1;
      }
      i--;
      j--;
    } else if (j === 0 || dir === 2) {
      i--;
    } else {
      j--;
    }
  }
  if (a1 < a0 || matchedCount === 0) return null;
  const asrSpanLen = a1 - a0 + 1;
  const candRecall = matchedSimSum / M;
  const localPrecision = matchedSimSum / Math.max(1, asrSpanLen);
  return {
    a0,
    a1,
    asrSpanLen,
    matchedCount,
    strongCount,
    exactCount,
    matchedSimSum,
    candRecall,
    localPrecision,
    dpScore: bestScore,
    wordAsrIdx
  };
}
function buildRegionOfficialCandidates(pool, opts = {}) {
  const prevWords = tokenizeLyricWords(String(opts.prevLineText || ""));
  const nextWords = tokenizeLyricWords(String(opts.nextLineText || ""));
  const out = [];
  const seenPerSong = /* @__PURE__ */ new Map();
  for (let sIdx = 0; sIdx < pool.length; sIdx++) {
    const cand = pool[sIdx];
    const songId = sIdx + 1;
    const rawText = (cand.plainLyrics || "").trim() || (cand.syncedLyrics || "").trim();
    if (!rawText) continue;
    const rawParsed = parseLrcLines(rawText);
    const parsed = cand.source === "custom" ? rawParsed.map((item) => ({ ...item, text: item.text.replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0) : rawParsed.map((item) => ({ ...item, text: sanitizeOnlineLyricLine(item.text).replace(/([^.])\.$/, "$1").trim() })).filter((item) => item.text.length > 0);
    let lineIdx = 0;
    const pushEntry = (txt, ordIdx, flags = {}) => {
      const clean = (txt || "").trim().replace(/^[,;:\-–—\s]+|[,;:\-–—\s]+$/g, "").trim();
      const ws = tokenizeLyricWords(clean);
      if (ws.length < 2) return;
      const dedupKey = `${songId}|${normalizeVi(clean)}`;
      const existing = seenPerSong.get(dedupKey);
      if (existing) {
        if (!existing.allLineIndices.includes(ordIdx)) existing.allLineIndices.push(ordIdx);
        if (!flags.isSubClause) existing.isSubClause = false;
        if (flags.isPrevRemainder) existing.isPrevRemainder = true;
        if (flags.isNextRemainder) existing.isNextRemainder = true;
        return;
      }
      const entry = {
        idx: out.length,
        songId,
        trackName: cand.trackName || "",
        lineIdx: ordIdx,
        allLineIndices: [ordIdx],
        text: capitalizeFirstChar(clean),
        words: ws,
        isSubClause: Boolean(flags.isSubClause),
        isPrevRemainder: Boolean(flags.isPrevRemainder),
        isNextRemainder: Boolean(flags.isNextRemainder)
      };
      seenPerSong.set(dedupKey, entry);
      out.push(entry);
    };
    for (const item of parsed) {
      const txt = (item.text || "").trim();
      const words = tokenizeLyricWords(txt);
      if (words.length < 2) continue;
      const baseIdx = lineIdx++;
      pushEntry(txt, baseIdx, { isSubClause: false });
      const punctParts = txt.split(/[,;]+/).map((p) => p.trim()).filter(Boolean);
      if (punctParts.length >= 2) {
        for (const p of punctParts) {
          if (tokenizeLyricWords(p).length >= 2) {
            pushEntry(p, baseIdx, { isSubClause: true });
          }
        }
      }
      if (words.length > 7) {
        const ranges = computeSemanticSplitRanges(words.map((w) => ({ text: w })), 7);
        if (ranges.length >= 2) {
          for (const [a, b] of ranges) {
            if (b - a >= 3) {
              pushEntry(words.slice(a, b).join(" "), baseIdx, { isSubClause: true });
            }
          }
        }
      }
      if (prevWords.length >= 2 && words.length >= prevWords.length + 2) {
        if (scoreBoundaryEdgeMatch(prevWords, words, "prefix") >= 0.72) {
          pushEntry(words.slice(prevWords.length).join(" "), baseIdx, { isSubClause: true, isPrevRemainder: true });
        }
      }
      if (nextWords.length >= 2 && words.length >= nextWords.length + 2) {
        if (scoreBoundaryEdgeMatch(nextWords, words, "suffix") >= 0.72) {
          pushEntry(words.slice(0, words.length - nextWords.length).join(" "), baseIdx, { isSubClause: true, isNextRemainder: true });
        }
      }
    }
  }
  return out;
}
function matchRegionWordsToOfficialPool(asrWords, pool, opts = {}) {
  const defaultRole = opts.defaultRole || "Nam";
  const candidates = Array.isArray(opts.preBuiltCandidates) ? opts.preBuiltCandidates : buildRegionOfficialCandidates(pool, opts);
  if (!Array.isArray(asrWords) || asrWords.length === 0 || candidates.length === 0) {
    return { matchedLines: [], consumedMask: new Uint8Array(asrWords?.length || 0), consumedWordCount: 0, candidates };
  }
  const isMultiSongPool = Array.isArray(pool) && pool.length >= 2;
  const isCleanCloudAsr = Boolean(opts.usedCloudAsr);
  const findAnchorLineKeys = (primaryText, fallbackText) => {
    const matchSingleAnchor = (rawTxt) => {
      const keys2 = /* @__PURE__ */ new Set();
      const songIds2 = /* @__PURE__ */ new Set();
      const atoks = tokenizeLyricWords(String(rawTxt || ""));
      if (atoks.length < 2) return { keys: keys2, songIds: songIds2, tokLen: atoks.length };
      const anchorAsr = atoks.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 }));
      const scored = [];
      for (const ce of candidates) {
        const fwd = alignCandWordsToAsrSlice(ce.words, anchorAsr);
        const rev = alignCandWordsToAsrSlice(atoks, ce.words.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 })));
        const sim = Math.max(
          fwd && fwd.strongCount >= Math.min(2, atoks.length) ? Math.min(fwd.candRecall, fwd.localPrecision) : 0,
          rev && rev.strongCount >= Math.min(2, atoks.length) ? Math.min(rev.candRecall, rev.localPrecision) : 0
        );
        if (sim >= 0.68) scored.push({ sim, ce });
      }
      scored.sort((a, b) => b.sim - a.sim);
      for (const hit of scored.slice(0, 3)) {
        songIds2.add(hit.ce.songId);
        for (const li of hit.ce.allLineIndices) keys2.add(`${hit.ce.songId}|${li}`);
      }
      return { keys: keys2, songIds: songIds2, tokLen: atoks.length };
    };
    const p1 = matchSingleAnchor(primaryText);
    if (p1.keys.size > 0 || isMultiSongPool && p1.tokLen >= 3) {
      return { keys: p1.keys, songIds: p1.songIds };
    }
    const p2 = matchSingleAnchor(fallbackText);
    return { keys: p2.keys, songIds: p2.songIds };
  };
  const prevAnc = findAnchorLineKeys(opts.prevLineText, opts.prev2LineText);
  const nextAnc = findAnchorLineKeys(opts.nextLineText, opts.next2LineText);
  const prevNbrKeys = /* @__PURE__ */ new Set();
  const nextNbrKeys = /* @__PURE__ */ new Set();
  const prevBySong = /* @__PURE__ */ new Map();
  const nextBySong = /* @__PURE__ */ new Map();
  for (const k of prevAnc.keys) {
    const [sid, liStr] = k.split("|");
    if (!prevBySong.has(sid)) prevBySong.set(sid, []);
    prevBySong.get(sid).push(Number(liStr));
  }
  for (const k of nextAnc.keys) {
    const [sid, liStr] = k.split("|");
    if (!nextBySong.has(sid)) nextBySong.set(sid, []);
    nextBySong.get(sid).push(Number(liStr));
  }
  const sandwichedSongs = /* @__PURE__ */ new Set();
  for (const [sid, pList] of prevBySong.entries()) {
    const nList = nextBySong.get(sid);
    if (!nList || nList.length === 0) continue;
    const tightPairs = [];
    for (const p of pList) {
      for (const n of nList) {
        if (p <= n && n - p <= 5) tightPairs.push([p, n]);
      }
    }
    if (tightPairs.length > 0) {
      sandwichedSongs.add(sid);
      for (const [p, n] of tightPairs) {
        for (let li = p; li <= n; li++) {
          prevNbrKeys.add(`${sid}|${li}`);
          nextNbrKeys.add(`${sid}|${li}`);
        }
      }
    }
  }
  for (const [sid, pList] of prevBySong.entries()) {
    if (sandwichedSongs.has(sid)) continue;
    for (const li of pList) {
      for (const d of [0, 1, 2, 3]) prevNbrKeys.add(`${sid}|${li + d}`);
    }
  }
  for (const [sid, nList] of nextBySong.entries()) {
    if (sandwichedSongs.has(sid)) continue;
    for (const li of nList) {
      for (const d of [0, 1, 2, 3]) {
        if (li - d >= 0) nextNbrKeys.add(`${sid}|${li - d}`);
      }
    }
  }
  const prevExactNorm = normalizeVi(String(opts.prevLineText || ""));
  const nextExactNorm = normalizeVi(String(opts.nextLineText || ""));
  const hasKey = (ce, keySet) => ce.allLineIndices.some((li) => keySet.has(`${ce.songId}|${li}`));
  const consumedMask = new Uint8Array(asrWords.length);
  const matchedLines = [];
  const acceptedIndices = [];
  const usedCandIdx = /* @__PURE__ */ new Set();
  const windows = [{ lo: 0, hi: asrWords.length - 1 }];
  let guardIter = 0;
  while (windows.length > 0 && guardIter < 16) {
    guardIter++;
    const win = windows.shift();
    if (!win || win.hi - win.lo + 1 < 2) continue;
    const slice = asrWords.slice(win.lo, win.hi + 1);
    const sliceLen = slice.length;
    const evals = [];
    for (const ce of candidates) {
      if (usedCandIdx.has(ce.idx)) continue;
      if (ce.words.length > sliceLen + 5) continue;
      const al = alignCandWordsToAsrSlice(ce.words, slice);
      if (!al) continue;
      const ceNorm = normalizeVi(ce.text);
      const isExactEdgeDup = Boolean(prevExactNorm && ceNorm === prevExactNorm || nextExactNorm && ceNorm === nextExactNorm);
      if (isExactEdgeDup && (al.candRecall < 0.78 || al.exactCount < Math.min(3, ce.words.length))) continue;
      const isPrevNbr = !isExactEdgeDup && (hasKey(ce, prevNbrKeys) || ce.isPrevRemainder);
      const isNextNbr = !isExactEdgeDup && (hasKey(ce, nextNbrKeys) || ce.isNextRemainder);
      const isSandwiched = isPrevNbr && isNextNbr || ce.isPrevRemainder || ce.isNextRemainder;
      const rawSeqNbr = acceptedIndices.some((acc) => acc.songId === ce.songId && ce.allLineIndices.some((li) => Math.abs(li - acc.lineIdx) <= 2));
      const isSeqNbr = rawSeqNbr && (!sandwichedSongs.has(String(ce.songId)) || isPrevNbr || isNextNbr);
      const isDynSandwiched = !isSandwiched && isSeqNbr && (isPrevNbr || isNextNbr) && al.exactCount >= 2 && al.strongCount >= 2;
      const hasContextNbr = isPrevNbr || isNextNbr || isSeqNbr;
      const baseNonNbrRecall = isMultiSongPool ? isCleanCloudAsr ? 0.66 : 0.62 : isCleanCloudAsr ? 0.6 : 0.56;
      const baseNonNbrPrec = isMultiSongPool ? isCleanCloudAsr ? 0.64 : 0.6 : isCleanCloudAsr ? 0.58 : 0.54;
      const minRecall = isSandwiched || isDynSandwiched ? 0.4 : hasContextNbr ? 0.48 : ce.words.length <= 3 ? isMultiSongPool ? 0.78 : 0.72 : baseNonNbrRecall;
      const minPrec = isSandwiched || isDynSandwiched ? 0.4 : hasContextNbr ? 0.48 : baseNonNbrPrec;
      if (al.candRecall < minRecall || al.localPrecision < minPrec) continue;
      if (ce.words.length >= 4 && al.matchedCount < 2) continue;
      if (ce.words.length >= 4) {
        if (isSandwiched) {
          if (al.strongCount < 1) continue;
        } else if (hasContextNbr) {
          const minStrong = Math.max(2, Math.ceil(ce.words.length * 0.25));
          if (al.strongCount < minStrong || al.exactCount < 1) continue;
        } else {
          const minStrong = Math.max(2, Math.ceil(ce.words.length * (isMultiSongPool ? 0.4 : 0.32)));
          const minExact = isMultiSongPool ? 2 : 1;
          if (al.strongCount < minStrong || al.exactCount < minExact) continue;
        }
      } else {
        if (!isSandwiched && !hasContextNbr) {
          if (al.strongCount < 2 || al.exactCount < (isMultiSongPool ? 2 : 1)) continue;
        } else if (al.strongCount < 1) {
          continue;
        }
      }
      const f1 = 2 * al.candRecall * al.localPrecision / Math.max(1e-6, al.candRecall + al.localPrecision);
      const winCov = Math.min(1, al.asrSpanLen / Math.max(1, sliceLen));
      const ctxBonus = (isSandwiched ? 0.16 : isPrevNbr || isNextNbr ? 0.09 : 0) + (isSeqNbr ? 0.08 : 0);
      const subPenalty = ce.isSubClause && !ce.isPrevRemainder && !ce.isNextRemainder ? -0.04 : 0;
      const lenBonus = 0.06 * Math.min(10, al.matchedSimSum) / 10;
      const score = f1 + 0.18 * winCov + ctxBonus + lenBonus + subPenalty;
      evals.push({ ce, al, score, f1, isPrevNbr, isNextNbr, isSandwiched });
    }
    if (evals.length === 0) continue;
    evals.sort((a, b) => b.score - a.score);
    let best = evals[0];
    if (best.ce.isSubClause) {
      const fullParent = evals.find(
        (ev) => !ev.ce.isSubClause && ev.ce.songId === best.ce.songId && ev.ce.lineIdx === best.ce.lineIdx && ev.ce.words.length > best.ce.words.length && ev.al.matchedSimSum >= best.al.matchedSimSum + 0.85 && ev.al.strongCount >= best.al.strongCount + 1 && ev.al.candRecall >= (ev.isSandwiched ? 0.42 : 0.48) && ev.al.localPrecision >= (ev.isSandwiched ? 0.42 : 0.48)
      );
      if (fullParent) best = fullParent;
    }
    const gA0 = win.lo + best.al.a0;
    const gA1 = win.lo + best.al.a1;
    for (let k = gA0; k <= gA1; k++) consumedMask[k] = 1;
    usedCandIdx.add(best.ce.idx);
    acceptedIndices.push({ songId: best.ce.songId, lineIdx: best.ce.lineIdx });
    const spanStart = asrWords[gA0].startTime;
    const spanEnd = Math.max(spanStart + 0.25, asrWords[gA1].endTime);
    const words = best.ce.words;
    const sylls = words.map((w, wi) => {
      const relIdx = best.al.wordAsrIdx[wi];
      if (relIdx >= 0 && slice[relIdx]) {
        const aw = slice[relIdx];
        return {
          text: w,
          startTime: Number(aw.startTime.toFixed(3)),
          endTime: Number(Math.max(aw.startTime + 0.05, aw.endTime).toFixed(3)),
          durationCs: Math.max(5, Math.round((Math.max(aw.startTime + 0.05, aw.endTime) - aw.startTime) * 100))
        };
      }
      const frac0 = wi / Math.max(1, words.length);
      const frac1 = (wi + 1) / Math.max(1, words.length);
      const st = Number((spanStart + frac0 * (spanEnd - spanStart)).toFixed(3));
      const et = Number(Math.max(st + 0.05, spanStart + frac1 * (spanEnd - spanStart)).toFixed(3));
      return { text: w, startTime: st, endTime: et, durationCs: Math.max(5, Math.round((et - st) * 100)) };
    });
    for (let wi = 1; wi < sylls.length; wi++) {
      if (sylls[wi].startTime < sylls[wi - 1].startTime) {
        sylls[wi].startTime = Number((sylls[wi - 1].startTime + 0.04).toFixed(3));
      }
      if (sylls[wi].endTime <= sylls[wi].startTime) {
        sylls[wi].endTime = Number((sylls[wi].startTime + 0.06).toFixed(3));
      }
      sylls[wi].durationCs = Math.max(5, Math.round((sylls[wi].endTime - sylls[wi].startTime) * 100));
    }
    const roleCounts = /* @__PURE__ */ new Map();
    for (let k = gA0; k <= gA1; k++) {
      const r = asrWords[k].role;
      if (r === "Nam" || r === "Nữ" || r === "Song ca") roleCounts.set(r, (roleCounts.get(r) || 0) + 1);
    }
    let lineRole = defaultRole;
    let bestRC = 0;
    for (const [r, c] of roleCounts.entries()) {
      if (c > bestRC) {
        bestRC = c;
        lineRole = r;
      }
    }
    matchedLines.push({
      lineIndex: matchedLines.length + 1,
      role: lineRole,
      text: best.ce.text,
      startTime: Number(Math.min(spanStart, sylls[0].startTime).toFixed(3)),
      endTime: Number(Math.max(spanEnd, sylls[sylls.length - 1].endTime).toFixed(3)),
      hasTiming: true,
      syllables: sylls,
      _officialMatched: true,
      _matchScore: Number(best.f1.toFixed(3))
    });
    if (gA0 - win.lo >= 2) windows.push({ lo: win.lo, hi: gA0 - 1 });
    if (win.hi - gA1 >= 2) windows.push({ lo: gA1 + 1, hi: win.hi });
  }
  matchedLines.sort((a, b) => a.startTime - b.startTime);
  matchedLines.forEach((l, i) => {
    l.lineIndex = i + 1;
  });
  let consumedWordCount = 0;
  for (let k = 0; k < consumedMask.length; k++) if (consumedMask[k]) consumedWordCount++;
  return { matchedLines, consumedMask, consumedWordCount, candidates };
}
async function resolveRegionCandidatePool({
  lyricSource,
  customLyricsText,
  mashupTitlesText,
  mashupSegments,
  songHint,
  rStart,
  rEnd,
  surroundingTexts,
  tempDir
}) {
  const src = String(lyricSource || "auto");
  if (src === "whisper-only") {
    return { pool: [], isCustomPool: false, sourceLabel: "" };
  }
  const paste = String(customLyricsText || "").trim();
  if ((src === "custom-paste" || src === "custom") && paste) {
    const multi = parseCustomMultiSongText(paste);
    if (multi && multi.length > 0) {
      return { pool: multi, isCustomPool: true, sourceLabel: "Khớp lời dán (Mashup)" };
    }
    const cleaned = stripChordNotationFromText(paste) || paste;
    return {
      pool: [{ trackName: songHint || "Custom Lyrics", plainLyrics: cleaned, source: "custom" }],
      isCustomPool: true,
      sourceLabel: "Khớp lời dán"
    };
  }
  const withTimeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve([]), ms))]);
  const segTitles = [];
  if (Array.isArray(mashupSegments) && mashupSegments.length > 0) {
    const mid = 0.5 * (rStart + rEnd);
    const rankedSegs = [...mashupSegments].filter((s) => s && String(s.trackName || "").trim()).sort((a, b) => {
      const da = mid >= (a.startTime ?? 0) - 2 && mid <= (a.endTime ?? 0) + 2 ? 0 : Math.min(Math.abs(mid - (a.startTime ?? 0)), Math.abs(mid - (a.endTime ?? 0)));
      const db = mid >= (b.startTime ?? 0) - 2 && mid <= (b.endTime ?? 0) + 2 ? 0 : Math.min(Math.abs(mid - (b.startTime ?? 0)), Math.abs(mid - (b.endTime ?? 0)));
      return da - db;
    });
    for (const s of rankedSegs) {
      const t = String(s.trackName || "").trim();
      if (t && !segTitles.includes(t)) segTitles.push(t);
    }
  }
  const mashupInfo = src === "mashup-titles" ? parseMashupTitles(songHint, String(mashupTitlesText || "")) : parseMashupTitles(songHint);
  if (segTitles.length > 0 || src === "mashup-titles" || mashupInfo.isMashup) {
    const titles = [.../* @__PURE__ */ new Set([...segTitles, ...mashupInfo.titles || []])].slice(0, 8);
    if (titles.length > 0) {
      const pool2 = await withTimeout(fetchMultiSongCandidatePool(titles, tempDir, 3).catch(() => []), 5500);
      if (Array.isArray(pool2) && pool2.length > 0) {
        return { pool: pool2, isCustomPool: false, sourceLabel: "Khớp lời bài hát" };
      }
    }
  }
  const lrcCache = new LrclibCache(tempDir);
  const cached = songHint ? lrcCache.get(songHint) : null;
  let pool = [];
  if (songHint) {
    pool = await withTimeout(fetchSingleSongCandidatePool(songHint, tempDir).catch(() => []), 5e3);
  }
  if ((!Array.isArray(pool) || pool.length === 0) && cached && (cached.plainLyrics || cached.syncedLyrics)) {
    pool = [cached];
  }
  if ((!Array.isArray(pool) || pool.length === 0) && Array.isArray(surroundingTexts) && surroundingTexts.length > 0) {
    const pseudoLines = surroundingTexts.slice(0, 6).map((t, i) => ({
      lineIndex: i + 1,
      role: "Nam",
      text: String(t || "").trim(),
      startTime: i * 2,
      endTime: (i + 1) * 2
    })).filter((l) => l.text.length >= 6);
    if (pseudoLines.length > 0) {
      const probed = await withTimeout(
        Promise.all([
          fetchLRCLIB(songHint, tempDir, pseudoLines, { acousticOnly: true }).catch(() => null),
          fetchLyricsVn(songHint, tempDir, pseudoLines).catch(() => null),
          fetchLoiNhacSong(songHint, tempDir, pseudoLines).catch(() => null)
        ]),
        4500
      );
      pool = (Array.isArray(probed) ? probed : []).filter((c) => c && (c.plainLyrics || c.syncedLyrics));
    }
  }
  if (Array.isArray(pool) && pool.length > 0) {
    return { pool, isCustomPool: false, sourceLabel: "Khớp lời Online" };
  }
  if (paste) {
    const cleaned = stripChordNotationFromText(paste) || paste;
    return {
      pool: [{ trackName: songHint || "Custom Lyrics", plainLyrics: cleaned, source: "custom" }],
      isCustomPool: true,
      sourceLabel: "Khớp lời dán"
    };
  }
  return { pool: [], isCustomPool: false, sourceLabel: "" };
}
function buildScopedRegionHotwords(pool, customLyricsText, opts = {}) {
  const maxScoped = opts.maxScopedWords ?? 96;
  const maxFallback = opts.maxFallbackWords ?? 140;
  const prevText = String(opts.prevLineText || "").trim();
  const nextText = String(opts.nextLineText || "").trim();
  if (Array.isArray(pool) && pool.length > 0 && (prevText || nextText)) {
    const prevToks = tokenizeLyricWords(prevText);
    const nextToks = tokenizeLyricWords(nextText);
    const scopedLines = [];
    for (const cand of pool) {
      const rawText = (cand.plainLyrics || "").trim() || (cand.syncedLyrics || "").trim();
      if (!rawText) continue;
      const lines = parseLrcLines(rawText).map((item) => String(item.text || "").trim()).filter(Boolean);
      if (lines.length === 0) continue;
      const anchorIdxs = [];
      for (let i = 0; i < lines.length; i++) {
        const lToks = tokenizeLyricWords(lines[i]);
        if (lToks.length < 2) continue;
        for (const aToks of [prevToks, nextToks]) {
          if (aToks.length < 2) continue;
          const asrMock = aToks.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 }));
          const fwd = alignCandWordsToAsrSlice(lToks, asrMock);
          const rev = alignCandWordsToAsrSlice(aToks, lToks.map((t, k) => ({ text: t, startTime: k * 0.2, endTime: (k + 1) * 0.2 })));
          const sim = Math.max(
            fwd && fwd.strongCount >= Math.min(2, aToks.length) ? Math.min(fwd.candRecall, fwd.localPrecision) : 0,
            rev && rev.strongCount >= Math.min(2, aToks.length) ? Math.min(rev.candRecall, rev.localPrecision) : 0
          );
          if (sim >= 0.65) {
            anchorIdxs.push(i);
            break;
          }
        }
      }
      if (anchorIdxs.length > 0) {
        const keepSet = /* @__PURE__ */ new Set();
        for (const ai of anchorIdxs) {
          for (let j = Math.max(0, ai - 4); j <= Math.min(lines.length - 1, ai + 6); j++) {
            keepSet.add(j);
          }
        }
        for (const j of [...keepSet].sort((a, b) => a - b)) {
          scopedLines.push(lines[j]);
        }
      }
    }
    if (scopedLines.length > 0) {
      return buildWhisperHotwordsFromText(scopedLines.join("\n"), maxScoped);
    }
  }
  if (String(customLyricsText || "").trim()) {
    return buildWhisperHotwordsFromText(String(customLyricsText), maxFallback);
  }
  if (Array.isArray(pool) && pool.length > 0) {
    return buildWhisperHotwordsFromCandidates(pool, maxFallback);
  }
  return "";
}
function looksLikeForeignOrRapLine(text) {
  const toks = tokenizeLyricWords(String(text || ""));
  if (toks.length === 0) return false;
  const EN_COMMON = /* @__PURE__ */ new Set([
    "you",
    "your",
    "baby",
    "lady",
    "yeah",
    "yuh",
    "yah",
    "my",
    "me",
    "the",
    "and",
    "all",
    "day",
    "love",
    "night",
    "time",
    "like",
    "just",
    "with",
    "call",
    "sorry",
    "lonely",
    "dream",
    "wanna",
    "gonna",
    "never",
    "ever",
    "more",
    "heart",
    "soul",
    "fire",
    "team",
    "hit",
    "flow",
    "beat",
    "drop",
    "check",
    "money",
    "party",
    "pepsi",
    "underdogs",
    "rap",
    "king",
    "boss",
    "real",
    "one"
  ]);
  let nonViCount = 0;
  for (const raw of toks) {
    const low = raw.toLowerCase();
    if (/[fjzw]/.test(low) || /(?:ee|oo|ou|sh|ck|wh|th(?![aàáảãạăằắẳẵặâầấẩẫậeèéẻẽẹêềếểễệiìíỉĩịoòóỏõọôồốổỗộơờớởỡợuùúủũụưừứửữựyỳýỷỹỵ]))/.test(low) || EN_COMMON.has(low)) {
      nonViCount++;
    }
  }
  return nonViCount >= Math.max(1, Math.ceil(toks.length * 0.28));
}
function applyRegionAntiHallucinationAndBoundaryShield(lines, opts = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const {
    rStart = 0,
    rEnd = 0,
    effectiveMinStart = 0,
    effectiveMaxEnd = 1e9,
    prevLineText = "",
    nextLineText = "",
    vocalActivity = null,
    poolSize = 0,
    usedCloudAsr = false,
    ctcRan = false
  } = opts;
  const normToks = (s) => tokenizeLyricWords(String(s || "")).map((w) => normalizeVi(w)).filter(Boolean);
  const edgeOverlapRatio = (aToks, bToks) => {
    if (aToks.length === 0 || bToks.length === 0) return 0;
    const bSet = new Set(bToks);
    let hits = 0;
    for (const t of aToks) if (bSet.has(t)) hits++;
    return hits / aToks.length;
  };
  const prevToks = normToks(prevLineText);
  const nextToks = normToks(nextLineText);
  const filtered = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const txt = String(ln?.text || "").trim();
    if (!txt || WHISPER_HALLUCINATION_RE.test(txt)) continue;
    const syls = Array.isArray(ln?.syllables) ? ln.syllables : [];
    if (syls.length > 0 && isWhisperHyphenOrVocalizationGibberish(syls)) continue;
    const lnToks = normToks(txt);
    if (i === 0 && prevToks.length >= 2 && lnToks.length >= 2 && Number(ln.startTime) <= rStart + 0.85) {
      if (edgeOverlapRatio(lnToks, prevToks) >= 0.78 && lnToks.length <= prevToks.length + 1) {
        continue;
      }
    }
    if (i === lines.length - 1 && nextToks.length >= 2 && lnToks.length >= 2 && Number(ln.endTime) >= rEnd - 0.85) {
      if (edgeOverlapRatio(lnToks, nextToks) >= 0.78 && lnToks.length <= nextToks.length + 1) {
        continue;
      }
    }
    let st = Number(ln.startTime) || 0;
    let et = Math.max(st + 0.08, Number(ln.endTime) || st + 0.2);
    const clampedSylls = syls.map((sy) => {
      const s0 = Number(Math.max(effectiveMinStart, Math.min(effectiveMaxEnd - 0.05, Number(sy.startTime) || st)).toFixed(3));
      const s1 = Number(Math.max(s0 + 0.05, Math.min(effectiveMaxEnd, Number(sy.endTime) || s0 + 0.06)).toFixed(3));
      return { ...sy, startTime: s0, endTime: s1, durationCs: Math.max(5, Math.round((s1 - s0) * 100)) };
    });
    if (clampedSylls.length > 0) {
      st = clampedSylls[0].startTime;
      et = clampedSylls[clampedSylls.length - 1].endTime;
    } else {
      st = Number(Math.max(effectiveMinStart, Math.min(effectiveMaxEnd - 0.08, st)).toFixed(3));
      et = Number(Math.max(st + 0.08, Math.min(effectiveMaxEnd, et)).toFixed(3));
    }
    const actSec = vocalActivity ? vocalActivity.getActiveSeconds(st, et) : et - st;
    const actRatio = vocalActivity ? vocalActivity.getActiveRatio(st, et) : 1;
    if (vocalActivity && actSec < 0.18 && actRatio < 0.18) {
      continue;
    }
    if (ctcRan && clampedSylls.length > 0) {
      let confSum = 0;
      let uncCnt = 0;
      for (const s of clampedSylls) {
        if (typeof s.confidence === "number") confSum += s.confidence;
        if (s.unc) uncCnt++;
      }
      const conf = typeof ln.lineConfidence === "number" ? ln.lineConfidence : confSum / clampedSylls.length;
      const uncRatio = (typeof ln.uncCount === "number" ? ln.uncCount : uncCnt) / clampedSylls.length;
      const isOfficial = Boolean(ln._officialMatched);
      const isForeignOrRap = looksLikeForeignOrRapLine(txt);
      if (isOfficial) {
        if (clampedSylls.length >= 4 && conf < 0.16 && uncRatio >= 0.88 && actRatio < 0.35) {
          continue;
        }
      } else if (!isForeignOrRap) {
        if (poolSize === 1 && !usedCloudAsr) {
          if (clampedSylls.length < 2 || conf < 0.46 || uncRatio >= 0.5 || actRatio < 0.35) {
            continue;
          }
        } else {
          if (conf < 0.34 && uncRatio >= 0.6 || clampedSylls.length === 1 && conf < 0.55) {
            continue;
          }
        }
      }
    }
    filtered.push({
      ...ln,
      startTime: st,
      endTime: et,
      syllables: clampedSylls
    });
  }
  return filtered;
}

// server/brain/routes/aiRegionRoutes.mjs
import { inferCloudAsrLanguageCode as inferCloudAsrLanguageCode2, resolveElevenLabsModel as resolveElevenLabsModel3, transcribeWithElevenLabsScribe as transcribeWithElevenLabsScribe2 } from "./parallelPipeline.mjs";
import { spawn as spawn45 } from "child_process";
import fs75 from "fs";
import path84 from "path";
function registerAiRegionRoutes(router, ctx, runners) {
  const { formatOfflineAsrLabel, runWhisperAligner, runTargetedHoleWhisper, ensureDryVocalsForAi, runCtcPhraseSpotter, runCtcForcedAligner, resolveBeatAudioPath } = runners;
  router.post("/api/ai/prefetch-start", (req, res) => {
    try {
      const body = req.body || {};
      const cfg = ctx.loadConfig();
      const rawAudioPath = String(body.audioPath || body.vocalsPath || "");
      const hasAudio = Boolean(rawAudioPath && fs75.existsSync(rawAudioPath));
      const lyricSource = String(body.lyricSource || "auto");
      const mashupTitlesText = String(body.mashupTitlesText || "");
      const songHint = String(body.videoTitle || body.fileName || body.songTitle || (rawAudioPath ? path84.basename(rawAudioPath) : "")).normalize("NFC").replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "").trim();
      const mashupInfo = lyricSource === "mashup-titles" ? parseMashupTitles(songHint, mashupTitlesText) : lyricSource === "auto" ? parseMashupTitles(songHint) : { isMashup: false, hasMashupKeyword: false, titles: [] };
      const rawUseEleven = body.useElevenLabsScribe !== void 0 ? Boolean(body.useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
      const rawUseGemini = body.useGeminiAudio !== void 0 ? Boolean(body.useGeminiAudio) : Boolean(cfg.useGeminiAudio);
      const effectiveUseEleven = rawUseEleven;
      const effectiveElevenKey = ctx.resolveEffectiveElevenLabsKey(body.elevenLabsApiKey, cfg.elevenLabsApiKey);
      const effectiveElevenModel = resolveElevenLabsModel3(body.elevenLabsModel || cfg.elevenLabsModel || "scribe_v2");
      const effectiveUseGemini = effectiveUseEleven ? false : rawUseGemini;
      const effectiveGeminiMode = String(body.geminiMode || cfg.geminiMode || "rescue");
      const effectiveGeminiKey = ctx.resolveEffectiveGeminiKey(body.geminiApiKey, cfg.geminiApiKey);
      const effectiveGeminiModel = resolveActiveGeminiModel(String(body.geminiModel || cfg.geminiModel || "gemini-flash-latest"));
      const jobId = body.jobId ? String(body.jobId) : void 0;
      const networkPromiseFactory = lyricSource === "mashup-titles" || lyricSource === "auto" && mashupInfo.isMashup ? mashupInfo.titles.length > 0 ? () => fetchMultiSongCandidatePool(mashupInfo.titles, ctx.tempDir).catch(() => []) : null : lyricSource === "auto" && songHint ? () => fetchSingleSongCandidatePool(songHint, ctx.tempDir).catch(() => []) : null;
      let cloudProvider = "none";
      let cloudPromiseFactory = null;
      if (hasAudio && effectiveUseEleven && effectiveElevenKey) {
        cloudProvider = "elevenlabs";
        const inferredLang = inferCloudAsrLanguageCode2(songHint, mashupTitlesText);
        cloudPromiseFactory = (signal) => {
          ctx.acquireExtraSecrets([effectiveElevenKey]);
          return transcribeWithElevenLabsScribe2({
            audioPath: rawAudioPath,
            apiKey: effectiveElevenKey,
            model: effectiveElevenModel,
            languageCode: inferredLang,
            diarize: true,
            tempDir: ctx.tempDir,
            signal,
            onProgress: (pct, msg) => {
              if (jobId) ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg });
            }
          }).finally(() => ctx.releaseExtraSecrets([effectiveElevenKey]));
        };
      } else if (hasAudio && effectiveUseGemini && effectiveGeminiKey && effectiveGeminiMode === "full") {
        cloudProvider = "gemini";
        const prefetchRefLyrics = (lyricSource === "custom-paste" || lyricSource === "custom") && String(body.customLyricsText || "").trim() ? stripChordNotationFromText(String(body.customLyricsText)) || String(body.customLyricsText).trim() : void 0;
        cloudPromiseFactory = () => {
          ctx.acquireExtraSecrets([effectiveGeminiKey]);
          return alignVocalsWithGeminiAudio({
            vocalsPath: rawAudioPath,
            apiKey: effectiveGeminiKey,
            model: effectiveGeminiModel,
            referenceLyrics: prefetchRefLyrics,
            pureAcoustic: !prefetchRefLyrics,
            songHint,
            tempDir: ctx.tempDir,
            onProgress: (pct, msg) => {
              if (jobId) ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg });
            }
          }).finally(() => ctx.releaseExtraSecrets([effectiveGeminiKey]));
        };
      }
      const started = ctx.prefetchManager.start({
        songHint,
        lyricSource,
        networkPromiseFactory,
        cloudPromiseFactory,
        cloudProvider
      });
      return res.json({ success: true, ...started });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: ctx.redactSecretText(err instanceof Error ? err.message : String(err))
      });
    }
  });
  router.post("/api/ai/realign-region", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        audioPath,
        startTime,
        endTime,
        linesText,
        role = "Nam",
        ctcEngine,
        vocalEngine,
        ktvLeadMs,
        enableDryVocal,
        disableBeatSnap,
        disableAcousticOnset,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs75.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Không tìm thấy file âm thanh để ép nhịp: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      const rStart = Number(startTime);
      const rEnd = Number(endTime);
      if (!Number.isFinite(rStart) || !Number.isFinite(rEnd) || rEnd <= rStart + 0.2) {
        return res.status(400).json({ success: false, error: "Khoảng thời gian vùng chọn không hợp lệ." });
      }
      const rawLines = Array.isArray(linesText) ? linesText.map((x) => String(x || "").trim()).filter(Boolean) : String(linesText || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (rawLines.length === 0) {
        return res.status(400).json({ success: false, error: "Chưa có câu lời nào để ép nhịp trong vùng chọn." });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const requestedRole = typeof role === "string" && role.trim() && role.trim() !== "[Default]" ? role.trim() : "Nam";
      const isCustomRegionRole = requestedRole !== "Nam" && requestedRole !== "Nữ" && requestedRole !== "Song ca";
      const inputLines = rawLines.map((text, idx) => ({
        lineIndex: idx + 1,
        role: requestedRole,
        ...isCustomRegionRole ? { actorName: requestedRole } : {},
        text,
        startTime: rStart,
        endTime: rEnd,
        syllables: []
      }));
      const tStart = Date.now();
      const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
      const aligned = await runCtcForcedAligner(aiAudio, inputLines, "region", effectiveLead, jobId, void 0, {
        ctcEngine: effectiveEngine,
        regionStart: rStart,
        regionEnd: rEnd,
        beatAudioPath,
        disableBeatSnap: Boolean(disableBeatSnap),
        disableAcousticOnset: Boolean(disableAcousticOnset)
      });
      if (!aligned || aligned.length === 0) {
        return res.status(500).json({ success: false, error: "Không thể ép nhịp CTC cho vùng chọn này." });
      }
      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(aligned, 7)).map((ln) => isCustomRegionRole ? { ...ln, role: requestedRole, actorName: requestedRole } : ln);
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
  router.post("/api/ai/transcribe-region", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    let sessionRef = null;
    let clipWavPath = null;
    let asrClipWavPath = null;
    let reqSecrets = [];
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        audioPath,
        startTime,
        endTime,
        fileName,
        videoTitle,
        songTitle,
        lyricSource = "auto",
        customLyricsText = "",
        mashupTitlesText = "",
        mashupSegments = [],
        prevLineText = "",
        prev2LineText = "",
        prevLineEndTime,
        nextLineText = "",
        next2LineText = "",
        nextLineStartTime,
        surroundingTexts = [],
        role = "Nam",
        whisperModel,
        ctcEngine,
        vocalEngine,
        ktvLeadMs,
        enableDryVocal,
        enableForcedAlign = true,
        useGeminiAudio,
        geminiApiKey,
        geminiModel,
        useElevenLabsScribe,
        elevenLabsApiKey,
        elevenLabsModel,
        cloudFastSkipCtc,
        disableBeatSnap,
        disableAcousticOnset,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs75.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Không tìm thấy file âm thanh để tạo sub vùng chọn: ${targetAudio}` });
      }
      const rStart = Number(startTime);
      const rEnd = Number(endTime);
      if (!Number.isFinite(rStart) || !Number.isFinite(rEnd) || rEnd <= rStart + 0.25) {
        return res.status(400).json({ success: false, error: "Khoảng thời gian vùng chọn quá ngắn (cần tối thiểu 0.25 giây)." });
      }
      const tStart = Date.now();
      sessionRef = ctx.acquireActiveSession(targetAudio);
      const effectiveGeminiKey = ctx.resolveEffectiveGeminiKey(geminiApiKey, cfg.geminiApiKey);
      const effectiveElevenKey = ctx.resolveEffectiveElevenLabsKey(elevenLabsApiKey, cfg.elevenLabsApiKey);
      reqSecrets = [effectiveGeminiKey, effectiveElevenKey].filter(Boolean);
      ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const selectedModel = String(whisperModel || cfg.whisperModel || "medium");
      const rawUseEleven = useElevenLabsScribe !== void 0 ? Boolean(useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
      const rawUseGemini = useGeminiAudio !== void 0 ? Boolean(useGeminiAudio) : Boolean(cfg.useGeminiAudio);
      const effectiveUseEleven = rawUseEleven;
      const effectiveElevenModel = resolveElevenLabsModel3(elevenLabsModel || cfg.elevenLabsModel || "scribe_v2");
      const effectiveUseGemini = effectiveUseEleven ? false : rawUseGemini;
      const effectiveGeminiModel = resolveActiveGeminiModel(String(geminiModel || cfg.geminiModel || "gemini-flash-latest"));
      const effectiveCloudFastSkipCtc = cloudFastSkipCtc !== void 0 ? Boolean(cloudFastSkipCtc) : Boolean(cfg.cloudFastSkipCtc);
      const songHint = String(videoTitle || fileName || songTitle || path84.basename(targetAudio)).normalize("NFC").replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "").trim();
      const defaultRole = typeof role === "string" && role.trim() && role.trim() !== "[Default]" ? role.trim() : "Nam";
      const regionPoolPromise = resolveRegionCandidatePool({
        lyricSource,
        customLyricsText,
        mashupTitlesText,
        mashupSegments,
        songHint,
        rStart,
        rEnd,
        surroundingTexts,
        tempDir: ctx.tempDir
      }).catch(() => ({ pool: [], isCustomPool: false, sourceLabel: "" }));
      const globalVocalActivity = extractVocalActivityMap(aiAudio, 0.05);
      let regionAsrAudio = aiAudio;
      try {
        const aiBaseLower = path84.basename(aiAudio || "").toLowerCase();
        if (aiBaseLower.startsWith("vocals_dry.")) {
          const aiDir = path84.dirname(aiAudio);
          const aiExt = path84.extname(aiAudio);
          for (const candExt of [aiExt, ".wav", ".flac"]) {
            const sibWet = path84.join(aiDir, `vocals${candExt}`);
            if (sibWet !== aiAudio && fs75.existsSync(sibWet)) {
              const dryOnly = extractSingleVocalActivityMap(aiAudio, 0.05);
              const wetOnly = extractSingleVocalActivityMap(sibWet, 0.05);
              if (dryOnly && wetOnly) {
                const drySec = dryOnly.getActiveSeconds(rStart, rEnd);
                const wetSec = wetOnly.getActiveSeconds(rStart, rEnd);
                const dryRatio = dryOnly.getActiveRatio(rStart, rEnd);
                const wetRatio = wetOnly.getActiveRatio(rStart, rEnd);
                const dryRms = typeof dryOnly.getMeanRms === "function" ? dryOnly.getMeanRms(rStart, rEnd) : 0;
                const wetRms = typeof wetOnly.getMeanRms === "function" ? wetOnly.getMeanRms(rStart, rEnd) : 0;
                const dryErasedByRms = wetRms >= 0.024 && dryRms < wetRms * 0.48;
                const dryErasedByAct = wetSec >= 0.25 && (wetRatio >= 0.14 || wetSec >= 0.7) && (drySec < wetSec * 0.55 || dryRatio < 0.35 && wetRatio >= 0.4);
                if (dryErasedByRms || dryErasedByAct) {
                  regionAsrAudio = sibWet;
                  console.log(
                    `[transcribe-region] Dry vocal erased in ${rStart.toFixed(2)}-${rEnd.toFixed(2)}s (dry=${(dryRatio * 100).toFixed(0)}%/${dryRms.toFixed(3)} vs wet=${(wetRatio * 100).toFixed(0)}%/${wetRms.toFixed(3)}) -> switching region ASR audio to ${path84.basename(sibWet)}`
                  );
                }
              }
              break;
            }
          }
        }
      } catch {
      }
      const isShortRegionClip = rEnd - rStart < 4.5;
      const clipStart = Math.max(0, Number((rStart - (isShortRegionClip ? 2 : 0.18)).toFixed(3)));
      const clipDur = Number(Math.max(0.5, rEnd - clipStart + (isShortRegionClip ? 1.2 : 0.22)).toFixed(3));
      clipWavPath = path84.join(ctx.tempDir, `region_clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);
      ensureFfmpegPath();
      const slicedOk = await new Promise((resolve) => {
        const ffArgs = [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-ss",
          clipStart.toFixed(3),
          "-i",
          regionAsrAudio,
          "-t",
          clipDur.toFixed(3),
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          clipWavPath
        ];
        const proc = spawn45("ffmpeg", ffArgs, { windowsHide: true });
        proc.on("error", () => resolve(false));
        proc.on("close", (code) => resolve(code === 0 && fs75.existsSync(clipWavPath) && fs75.statSync(clipWavPath).size > 512));
      });
      if (!slicedOk) {
        return res.status(500).json({ success: false, error: "Không thể cắt đoạn âm thanh bằng FFmpeg." });
      }
      const clipLocalVa = extractSingleVocalActivityMap(clipWavPath, 0.05, { localClipMode: true });
      const vocalActivity = globalVocalActivity || clipLocalVa ? {
        getActiveSeconds: (a, b) => {
          const gSec = globalVocalActivity ? globalVocalActivity.getActiveSeconds(a, b) : 0;
          const lSec = clipLocalVa ? clipLocalVa.getActiveSeconds(Math.max(0, a - clipStart), Math.max(0, b - clipStart)) : 0;
          return Math.max(gSec, lSec);
        },
        getActiveRatio: (a, b) => {
          const gRat = globalVocalActivity ? globalVocalActivity.getActiveRatio(a, b) : 0;
          const lRat = clipLocalVa ? clipLocalVa.getActiveRatio(Math.max(0, a - clipStart), Math.max(0, b - clipStart)) : 0;
          return Math.max(gRat, lRat);
        }
      } : null;
      let effectiveAsrClipPath = clipWavPath;
      if (clipLocalVa && clipLocalVa.p90 >= 0.018 && clipLocalVa.p90 < 0.14) {
        const condPath = path84.join(ctx.tempDir, `region_asr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.wav`);
        const condOk = await new Promise((resolve) => {
          const proc = spawn45(
            "ffmpeg",
            [
              "-y",
              "-hide_banner",
              "-loglevel",
              "error",
              "-i",
              clipWavPath,
              "-af",
              "highpass=f=85,lowpass=f=9500,dynaudnorm=f=150:g=15:m=8:p=0.9",
              "-ac",
              "1",
              "-ar",
              "16000",
              "-c:a",
              "pcm_s16le",
              condPath
            ],
            { windowsHide: true }
          );
          proc.on("error", () => resolve(false));
          proc.on("close", (code) => resolve(code === 0 && fs75.existsSync(condPath) && fs75.statSync(condPath).size > 512));
        });
        if (condOk) {
          asrClipWavPath = condPath;
          effectiveAsrClipPath = condPath;
        }
      }
      let rawClipLines = null;
      let clipTimeOffset = clipStart;
      let engineUsed = formatOfflineAsrLabel(selectedModel);
      let usedCloudAsr = false;
      const inferredLang = inferCloudAsrLanguageCode2(songHint, `${customLyricsText || ""} ${prevLineText || ""} ${nextLineText || ""}`);
      if (effectiveUseEleven && effectiveElevenKey) {
        try {
          const elRes = await transcribeWithElevenLabsScribe2({
            audioPath: effectiveAsrClipPath,
            apiKey: effectiveElevenKey,
            model: effectiveElevenModel,
            languageCode: inferredLang,
            diarize: true,
            tempDir: ctx.tempDir
          });
          if (elRes?.lines && elRes.lines.length > 0) {
            rawClipLines = elRes.lines;
            clipTimeOffset = clipStart;
            engineUsed = `ElevenLabs Scribe (${elRes.modelUsed})`;
            usedCloudAsr = true;
          }
        } catch (elErr) {
          console.warn("[transcribe-region] ElevenLabs fallback:", ctx.redactSecretText(elErr instanceof Error ? elErr.message : String(elErr), reqSecrets));
        }
      }
      if (!rawClipLines && effectiveUseGemini && effectiveGeminiKey) {
        try {
          const fastPoolForGem = lyricSource !== "whisper-only" ? await Promise.race([
            regionPoolPromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 1200))
          ]) : null;
          const gemRefLyrics = lyricSource === "whisper-only" ? void 0 : String(customLyricsText || "").trim() ? stripChordNotationFromText(String(customLyricsText)) || String(customLyricsText).trim() : fastPoolForGem?.pool?.length > 0 ? fastPoolForGem.pool.map((c) => stripLrcTimestamps(c.plainLyrics || c.syncedLyrics || "")).filter(Boolean).join("\n---\n").slice(0, 14e3) : void 0;
          const gemRes = await alignVocalsWithGeminiAudio({
            vocalsPath: effectiveAsrClipPath,
            apiKey: effectiveGeminiKey,
            model: effectiveGeminiModel,
            referenceLyrics: gemRefLyrics,
            pureAcoustic: !gemRefLyrics,
            songHint,
            contextHint: prevLineText || nextLineText ? { prevText: prevLineText, nextText: nextLineText } : void 0,
            tempDir: ctx.tempDir
          });
          if (gemRes?.lines && gemRes.lines.length > 0) {
            rawClipLines = gemRes.lines;
            clipTimeOffset = clipStart;
            engineUsed = `Gemini Audio (${gemRes.modelUsed})`;
            usedCloudAsr = true;
          }
        } catch (gemErr) {
          console.warn("[transcribe-region] Gemini fallback:", ctx.redactSecretText(gemErr instanceof Error ? gemErr.message : String(gemErr), reqSecrets));
        }
      }
      const countWordsInRegion = (linesArr, offsetSec) => {
        if (!Array.isArray(linesArr) || linesArr.length === 0) return 0;
        let cnt = 0;
        for (const ln of linesArr) {
          const sylls = Array.isArray(ln?.syllables) && ln.syllables.length > 0 ? ln.syllables : null;
          if (sylls) {
            for (const s of sylls) {
              const mid = 0.5 * ((Number(s.startTime) || 0) + (Number(s.endTime) || Number(s.startTime) || 0)) + offsetSec;
              if (mid >= rStart - 0.18 && mid <= rEnd + 0.18) cnt++;
            }
          } else {
            const lSt = (Number(ln?.startTime) || 0) + offsetSec;
            const lEt = Math.max(lSt + 0.1, (Number(ln?.endTime) || lSt + 1) + offsetSec);
            if (lEt >= rStart - 0.18 && lSt <= rEnd + 0.18) {
              cnt += tokenizeLyricWords(String(ln?.text || "")).length;
            }
          }
        }
        return cnt;
      };
      const cloudWordCount = countWordsInRegion(rawClipLines, clipTimeOffset);
      const regionActiveTotalSec = vocalActivity ? vocalActivity.getActiveSeconds(rStart, rEnd) : 0;
      const needOfflineRescue = !rawClipLines || usedCloudAsr && (cloudWordCount === 0 || regionActiveTotalSec >= 2.2 && cloudWordCount < Math.max(2, Math.floor(regionActiveTotalSec * 0.45)));
      if (needOfflineRescue) {
        const fastPoolForHw = await Promise.race([
          regionPoolPromise,
          new Promise((resolve) => setTimeout(() => resolve(null), 800))
        ]);
        const hotwords = buildScopedRegionHotwords(fastPoolForHw?.pool || [], customLyricsText, {
          prevLineText,
          nextLineText,
          maxScopedWords: 96,
          maxFallbackWords: 140
        });
        const wModel = selectedModel === "sherpa-vi-30m" ? "large-v3-turbo" : selectedModel;
        let offlineLines = null;
        let offlineOffset = clipStart;
        let offlineEngine = formatOfflineAsrLabel(wModel);
        if (!offlineLines) {
          offlineEngine = formatOfflineAsrLabel(wModel);
          const holeSpecs = [];
          const chunkSpan = 18;
          const regionContextPrompt = String(prevLineText || "").trim().slice(-120);
          for (let cur = rStart; cur < rEnd - 0.1; cur += chunkSpan) {
            const nextEnd = rEnd - (cur + chunkSpan) < 4.5 ? rEnd : Math.min(rEnd, cur + chunkSpan);
            holeSpecs.push({
              start: Number(cur.toFixed(3)),
              end: Number(nextEnd.toFixed(3)),
              hotwords,
              ...regionContextPrompt ? { prompt: regionContextPrompt } : {}
            });
            if (nextEnd >= rEnd - 0.05) break;
          }
          const promptForLang = inferredLang === "vi" && !isVietnameseText(songHint) ? `${songHint} tiếng việt`.trim() : songHint;
          const targeted = await runTargetedHoleWhisper(regionAsrAudio, holeSpecs, wModel, promptForLang, jobId).catch((wErr) => {
            console.warn("[transcribe-region] targeted whisper error:", wErr instanceof Error ? wErr.message : String(wErr));
            return [];
          });
          const collectedWords = [];
          for (const h of Array.isArray(targeted) ? targeted : []) {
            for (const w of Array.isArray(h?.words) ? h.words : []) {
              if (!w || !String(w.text || "").trim()) continue;
              collectedWords.push({
                text: String(w.text).trim(),
                startTime: Number(w.startTime) || 0,
                endTime: Number(w.endTime) || (Number(w.startTime) || 0) + 0.1,
                role: defaultRole
              });
            }
          }
          if (collectedWords.length > 0) {
            collectedWords.sort((a, b) => a.startTime - b.startTime);
            const subLines = splitAcousticRunIntoSubLines(collectedWords, 0.72, 7);
            offlineLines = subLines.map((sub, idx) => buildAcousticSyllableLine(sub, defaultRole, idx + 1));
            offlineOffset = 0;
          } else {
            offlineLines = await runWhisperAligner(effectiveAsrClipPath, null, promptForLang, wModel, jobId, hotwords || void 0);
            offlineOffset = clipStart;
          }
        }
        const offlineWordCount = countWordsInRegion(offlineLines, offlineOffset);
        if (offlineWordCount > 0 && (!rawClipLines || cloudWordCount === 0 || offlineWordCount > cloudWordCount + 2)) {
          rawClipLines = offlineLines;
          clipTimeOffset = offlineOffset;
          engineUsed = offlineEngine;
          usedCloudAsr = false;
        }
      }
      const prevEndNum = Number(prevLineEndTime);
      const nextStartNum = Number(nextLineStartTime);
      const minBound = Number.isFinite(prevEndNum) && prevEndNum > 0 && prevEndNum <= rStart + 0.45 ? Math.max(0, Math.max(rStart - 0.08, prevEndNum + 0.02)) : Math.max(0, rStart - 0.12);
      const maxBound = Number.isFinite(nextStartNum) && nextStartNum > minBound + 0.25 && nextStartNum >= rEnd - 0.45 ? Math.min(rEnd + 0.08, nextStartNum - 0.02) : rEnd + 0.15;
      const shiftedLines = [];
      const activeAsrWords = [];
      for (const ln of Array.isArray(rawClipLines) ? rawClipLines : []) {
        const txt = String(ln?.text || "").trim();
        if (!txt || WHISPER_HALLUCINATION_RE.test(txt)) continue;
        const rawSylls = Array.isArray(ln.syllables) && ln.syllables.length > 0 ? ln.syllables : tokenizeLyricWords(txt).map((w, idx, arr) => {
          const lSt = Number(ln.startTime) || 0;
          const lEt = Math.max(lSt + 0.2, Number(ln.endTime) || lSt + 1.5);
          const step = (lEt - lSt) / Math.max(1, arr.length);
          return { text: w, startTime: lSt + idx * step, endTime: lSt + (idx + 1) * step };
        });
        const keptSylls = [];
        const rawLnRole = typeof ln.role === "string" ? ln.role.trim() : "";
        const lineRole = rawLnRole && rawLnRole !== "[Default]" ? rawLnRole : defaultRole;
        for (const s of rawSylls) {
          const wText = String(s.text || "").trim();
          if (!wText) continue;
          const sSt = Number((Number(s.startTime || 0) + clipTimeOffset).toFixed(3));
          const sEt = Number(Math.max(sSt + 0.05, Number(s.endTime || s.startTime || 0) + clipTimeOffset).toFixed(3));
          const mid = 0.5 * (sSt + sEt);
          if (mid < minBound - 0.12 || mid > maxBound + 0.12) continue;
          const cSt = Number(Math.max(minBound, Math.min(maxBound - 0.05, sSt)).toFixed(3));
          const cEt = Number(Math.max(cSt + 0.05, Math.min(maxBound, sEt)).toFixed(3));
          if (vocalActivity && vocalActivity.getActiveRatio(Math.max(0, cSt - 0.1), cEt + 0.1) < 0.12) {
            continue;
          }
          const syllObj = {
            ...s,
            text: wText,
            startTime: cSt,
            endTime: cEt,
            durationCs: Math.max(5, Math.round((cEt - cSt) * 100))
          };
          keptSylls.push(syllObj);
          activeAsrWords.push({
            text: wText,
            startTime: cSt,
            endTime: cEt,
            role: lineRole,
            confidence: typeof s.confidence === "number" ? s.confidence : void 0
          });
        }
        if (keptSylls.length === 0) continue;
        const lnSt = keptSylls[0].startTime;
        const lnEt = keptSylls[keptSylls.length - 1].endTime;
        if (vocalActivity && vocalActivity.getActiveRatio(lnSt, lnEt) < 0.22 && vocalActivity.getActiveSeconds(lnSt, lnEt) < 0.15) {
          continue;
        }
        shiftedLines.push({
          lineIndex: shiftedLines.length + 1,
          role: lineRole,
          text: keptSylls.map((s) => s.text).join(" "),
          startTime: lnSt,
          endTime: lnEt,
          hasTiming: true,
          syllables: keptSylls
        });
      }
      activeAsrWords.sort((a, b) => a.startTime - b.startTime);
      const regionPoolInfo = await regionPoolPromise;
      const regionPool = Array.isArray(regionPoolInfo?.pool) ? regionPoolInfo.pool : [];
      let candidateLines = shiftedLines;
      let usedOfficialLyrics = false;
      if (regionPool.length > 0) {
        const regionCands = buildRegionOfficialCandidates(regionPool, { prevLineText, nextLineText });
        const matchRes = activeAsrWords.length > 0 ? matchRegionWordsToOfficialPool(activeAsrWords, regionPool, {
          prevLineText,
          prev2LineText,
          nextLineText,
          next2LineText,
          defaultRole,
          usedCloudAsr,
          preBuiltCandidates: regionCands
        }) : { matchedLines: [], consumedMask: new Uint8Array(0), consumedWordCount: 0, candidates: regionCands };
        let officialLines = [...matchRes.matchedLines];
        const uncoveredActiveHoles = [];
        if (officialLines.length === 0) {
          const activeSecInRegion = vocalActivity ? vocalActivity.getActiveSeconds(rStart, rEnd) : rEnd - rStart;
          if (activeSecInRegion >= 0.35 || activeAsrWords.length > 0) {
            uncoveredActiveHoles.push({
              startTime: rStart,
              endTime: rEnd,
              prevText: prevLineText,
              nextText: nextLineText
            });
          }
        } else if (vocalActivity) {
          const sortedOff = [...officialLines].sort((a, b) => a.startTime - b.startTime);
          const gaps = [];
          if (sortedOff[0].startTime - rStart >= 0.9) {
            gaps.push({ st: rStart, et: sortedOff[0].startTime - 0.04, prevT: prevLineText, nextT: sortedOff[0].text });
          }
          for (let i = 0; i < sortedOff.length - 1; i++) {
            if (sortedOff[i + 1].startTime - sortedOff[i].endTime >= 0.9) {
              gaps.push({
                st: sortedOff[i].endTime + 0.04,
                et: sortedOff[i + 1].startTime - 0.04,
                prevT: sortedOff[i].text,
                nextT: sortedOff[i + 1].text
              });
            }
          }
          if (rEnd - sortedOff[sortedOff.length - 1].endTime >= 0.9) {
            gaps.push({
              st: sortedOff[sortedOff.length - 1].endTime + 0.04,
              et: rEnd,
              prevT: sortedOff[sortedOff.length - 1].text,
              nextT: nextLineText
            });
          }
          for (const g of gaps) {
            const gSec = vocalActivity.getActiveSeconds(g.st, g.et);
            const gRat = vocalActivity.getActiveRatio(g.st, g.et);
            if (gSec >= 0.55 && (gRat >= 0.35 || gSec >= 1.2)) {
              uncoveredActiveHoles.push({ startTime: g.st, endTime: g.et, prevText: g.prevT, nextText: g.nextT });
            }
          }
        }
        let spotterAdded = 0;
        if (uncoveredActiveHoles.length > 0 && regionCands.length > 0) {
          try {
            const spotPayloadCands = regionCands.map((c) => ({
              songId: c.songId,
              lineIdx: c.lineIdx,
              allLineIndices: c.allLineIndices,
              text: c.text,
              isPrevRemainder: Boolean(c.isPrevRemainder),
              isNextRemainder: Boolean(c.isNextRemainder)
            }));
            const spotRes = await runCtcPhraseSpotter(
              regionAsrAudio,
              "spot-holes",
              {
                holes: uncoveredActiveHoles,
                existingLines: [],
                candidates: spotPayloadCands,
                isCustomPool: Boolean(regionPoolInfo.isCustomPool),
                isRegionSpot: true,
                regionWindow: { startTime: rStart, endTime: rEnd },
                defaultRole
              },
              effectiveEngine,
              jobId
            );
            if (Array.isArray(spotRes?.spottedLines) && spotRes.spottedLines.length > 0) {
              for (const sp of spotRes.spottedLines) {
                const spSt = Number(sp.startTime);
                const spEt = Number(sp.endTime);
                if (!sp.text || !Number.isFinite(spSt) || !Number.isFinite(spEt)) continue;
                const conflicts = officialLines.some((ex) => Math.min(ex.endTime, spEt) - Math.max(ex.startTime, spSt) > 0.25);
                if (conflicts) continue;
                officialLines.push({
                  ...sp,
                  startTime: Number(Math.max(minBound, spSt).toFixed(3)),
                  endTime: Number(Math.min(maxBound, spEt).toFixed(3)),
                  hasTiming: true,
                  _officialMatched: true
                });
                spotterAdded++;
              }
            }
          } catch (spotErr) {
            console.warn("[transcribe-region] region CTC spotter fallback:", spotErr instanceof Error ? spotErr.message : String(spotErr));
          }
        }
        if (officialLines.length > 0) {
          officialLines.sort((a, b) => a.startTime - b.startTime);
          let uncoveredAsrAdded = 0;
          if (activeAsrWords.length > 0 && (regionPool.length >= 2 || usedCloudAsr)) {
            const uncoveredWords = activeAsrWords.filter((w) => {
              const wMid = 0.5 * (w.startTime + w.endTime);
              return !officialLines.some((ol) => wMid >= ol.startTime - 0.14 && wMid <= ol.endTime + 0.14);
            });
            if (uncoveredWords.length >= (usedCloudAsr ? 2 : 3)) {
              const subRuns = splitAcousticRunIntoSubLines(uncoveredWords, 0.72, 7);
              const neighborRefTokens = [prevLineText, nextLineText, ...officialLines.map((o) => o.text)].map((t) => new Set(tokenizeLyricWords(String(t || "")).map((x) => normalizeVi(x)).filter(Boolean))).filter((s) => s.size >= 2);
              for (const run of subRuns) {
                if (!run || run.length < (usedCloudAsr ? 2 : 3)) continue;
                const uSt = run[0].startTime;
                const uEt = run[run.length - 1].endTime;
                const uDur = uEt - uSt;
                if (uDur < (usedCloudAsr ? 0.45 : 0.7)) continue;
                if (officialLines.some((ol) => Math.min(ol.endTime, uEt) - Math.max(ol.startTime, uSt) > 0.15)) continue;
                if (vocalActivity) {
                  const actSec = vocalActivity.getActiveSeconds(uSt, uEt);
                  const actRatio = vocalActivity.getActiveRatio(uSt, uEt);
                  if (actSec < (usedCloudAsr ? 0.35 : 0.5) || actRatio < (usedCloudAsr ? 0.4 : 0.48)) continue;
                }
                const runToks = run.map((w) => normalizeVi(w.text)).filter(Boolean);
                const isNeighborEcho = neighborRefTokens.some((refSet) => {
                  let hits = 0;
                  for (const t of runToks) if (refSet.has(t)) hits++;
                  return runToks.length > 0 && hits / runToks.length >= 0.65;
                });
                if (isNeighborEcho) continue;
                const built = buildAcousticSyllableLine(run, defaultRole, officialLines.length + 1);
                officialLines.push({ ...built, hasTiming: true, _officialMatched: false, _isUncoveredAsr: true });
                uncoveredAsrAdded++;
              }
            }
          }
          officialLines.sort((a, b) => a.startTime - b.startTime);
          officialLines.forEach((l, i) => {
            l.lineIndex = i + 1;
          });
          candidateLines = officialLines;
          usedOfficialLyrics = true;
          const srcTag = regionPoolInfo.sourceLabel || "Khớp lời";
          const baseEng = spotterAdded > 0 && matchRes.matchedLines.length === 0 ? `${srcTag} + CTC Spotter` : spotterAdded > 0 ? `${srcTag} + ${engineUsed} + CTC Spotter` : `${srcTag} + ${engineUsed}`;
          engineUsed = uncoveredAsrAdded > 0 ? `${baseEng} (+ ngoài lời)` : baseEng;
        } else {
          candidateLines = shiftedLines.filter((ln) => {
            if (!vocalActivity) return true;
            return vocalActivity.getActiveRatio(ln.startTime, ln.endTime) >= 0.35 && vocalActivity.getActiveSeconds(ln.startTime, ln.endTime) >= 0.25;
          });
          if (candidateLines.length > 0) {
            engineUsed = `${engineUsed} (ngoài lời)`;
          }
        }
      }
      if (candidateLines.length === 0) {
        return res.status(422).json({
          success: false,
          error: "Không nghe thấy giọng hát rõ ràng trong đoạn đã chọn (hãy quét rộng hơn một chút quanh sóng hồng)."
        });
      }
      let finalRegionLines = candidateLines;
      let ctcDidRun = false;
      const skipCtcFast = Boolean(effectiveCloudFastSkipCtc && usedCloudAsr && !usedOfficialLyrics);
      if (enableForcedAlign !== false && !skipCtcFast) {
        try {
          const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
          const matchedMinSt = Math.min(...candidateLines.map((l) => Number(l.startTime) || rStart));
          const matchedMaxEt = Math.max(...candidateLines.map((l) => Number(l.endTime) || rEnd));
          const hasTrailingVocal = vocalActivity && matchedMaxEt < rEnd - 0.25 && vocalActivity.getActiveSeconds(matchedMaxEt, rEnd) >= 0.25;
          const ctcWinStart = Math.max(minBound, Math.max(rStart - 0.14, matchedMinSt - 0.26));
          const ctcWinEnd = Math.min(
            maxBound,
            hasTrailingVocal ? rEnd + 0.18 : Math.min(rEnd + 0.22, Math.max(matchedMaxEt + 0.26, ctcWinStart + 0.45))
          );
          const ctcAligned = await runCtcForcedAligner(regionAsrAudio, candidateLines, "region", effectiveLead, jobId, void 0, {
            ctcEngine: effectiveEngine,
            regionStart: ctcWinStart,
            regionEnd: ctcWinEnd,
            beatAudioPath,
            disableBeatSnap: Boolean(disableBeatSnap),
            disableAcousticOnset: Boolean(disableAcousticOnset)
          });
          if (ctcAligned && ctcAligned.length > 0) {
            ctcDidRun = true;
            finalRegionLines = ctcAligned.map((ln, idx) => ({
              ...ln,
              _officialMatched: Boolean(candidateLines[idx]?._officialMatched)
            }));
            const allowPostCtcDuel = regionPool.length >= 2 || usedCloudAsr;
            if (allowPostCtcDuel && usedOfficialLyrics && activeAsrWords.length > 0 && ctcAligned.length === candidateLines.length) {
              const lineStats = (ln) => {
                const syls = Array.isArray(ln?.syllables) ? ln.syllables : [];
                if (syls.length === 0) return { conf: 1, uncRatio: 0, meanLp: 0, count: 0 };
                let confSum = 0;
                let lpSum = 0;
                let lpCnt = 0;
                let uncCnt = 0;
                for (const s of syls) {
                  if (typeof s.confidence === "number") confSum += s.confidence;
                  if (typeof s.logProb === "number") {
                    lpSum += s.logProb;
                    lpCnt++;
                  }
                  if (s.unc) uncCnt++;
                }
                const conf = typeof ln.lineConfidence === "number" ? ln.lineConfidence : confSum / syls.length;
                const uncRatio = (typeof ln.uncCount === "number" ? ln.uncCount : uncCnt) / syls.length;
                const meanLp = lpCnt > 0 ? lpSum / lpCnt : -2;
                return { conf, uncRatio, meanLp, count: syls.length };
              };
              const isMashupPool = regionPool.length >= 2;
              const weakIndices = [];
              for (let i = 0; i < ctcAligned.length; i++) {
                if (!candidateLines[i]?._officialMatched) continue;
                const st = lineStats(ctcAligned[i]);
                const isWeak = isMashupPool ? st.count >= 3 && (st.conf < 0.56 || st.uncRatio >= 0.45 || st.meanLp < -3.8) : st.count >= 4 && st.conf < 0.45 && st.uncRatio >= 0.5;
                if (isWeak) {
                  weakIndices.push({ idx: i, stats: st, line: ctcAligned[i] });
                }
              }
              if (weakIndices.length > 0) {
                const verifiedLines = [...finalRegionLines];
                let replacedOfficialCount = 0;
                let totalOfficialCount = candidateLines.filter((c) => c?._officialMatched).length;
                const minConfGain = isMashupPool ? usedCloudAsr ? 0.16 : 0.22 : 0.25;
                const minAsrConf = isMashupPool ? usedCloudAsr ? 0.62 : 0.68 : 0.78;
                for (const wk of weakIndices) {
                  const spanWords = activeAsrWords.filter((w) => {
                    const wm = 0.5 * (w.startTime + w.endTime);
                    return wm >= wk.line.startTime - 0.35 && wm <= wk.line.endTime + 0.35;
                  });
                  if (spanWords.length < 2) continue;
                  const asrCandLine = buildAcousticSyllableLine(spanWords, wk.line.role || defaultRole, 1);
                  if (normalizeVi(asrCandLine.text) === normalizeVi(wk.line.text)) continue;
                  const duelWinSt = Math.max(0, Math.min(wk.line.startTime, asrCandLine.startTime) - 0.25);
                  const duelWinEt = Math.min(rEnd + 0.25, Math.max(wk.line.endTime, asrCandLine.endTime) + 0.25);
                  const asrCtc = await runCtcForcedAligner(regionAsrAudio, [asrCandLine], "region", effectiveLead, jobId, void 0, {
                    ctcEngine: effectiveEngine,
                    regionStart: duelWinSt,
                    regionEnd: duelWinEt,
                    beatAudioPath,
                    disableBeatSnap: Boolean(disableBeatSnap),
                    disableAcousticOnset: Boolean(disableAcousticOnset)
                  }).catch(() => null);
                  if (asrCtc && asrCtc.length > 0) {
                    const asrSt = lineStats(asrCtc[0]);
                    if (asrSt.conf >= minAsrConf && (asrSt.conf >= wk.stats.conf + minConfGain || asrSt.meanLp >= wk.stats.meanLp + 1.5)) {
                      verifiedLines[wk.idx] = { ...asrCtc[0], lineIndex: wk.line.lineIndex, _officialMatched: false };
                      replacedOfficialCount++;
                    }
                  }
                }
                if (replacedOfficialCount > 0) {
                  finalRegionLines = verifiedLines;
                  if (replacedOfficialCount >= totalOfficialCount) {
                    usedOfficialLyrics = false;
                    engineUsed = `${engineUsed.replace(/^Khớp lời[^+]*\+\s*/, "")} (ngoài lời)`;
                  }
                }
              }
            }
            engineUsed += ` + CTC ±20ms`;
          }
        } catch {
        }
      }
      finalRegionLines = applyRegionAntiHallucinationAndBoundaryShield(finalRegionLines, {
        rStart,
        rEnd,
        effectiveMinStart: minBound,
        effectiveMaxEnd: maxBound,
        prevLineText,
        nextLineText,
        vocalActivity,
        poolSize: regionPool.length,
        usedCloudAsr,
        ctcRan: ctcDidRun
      });
      if (finalRegionLines.length === 0) {
        return res.status(422).json({
          success: false,
          error: "Không nghe thấy lời hát rõ ràng trong đoạn đã chọn (đoạn này có thể chỉ có nhạc nền/tiếng vang — hãy quét sát sóng hồng hoặc bấm 'Ép lời dán')."
        });
      }
      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(finalRegionLines, 7));
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        engineUsed,
        lyricMatched: usedOfficialLyrics,
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: ctx.redactSecretText(err instanceof Error ? err.message : String(err), reqSecrets)
      });
    } finally {
      ctx.releaseExtraSecrets(reqSecrets);
      ctx.releaseActiveSession(sessionRef);
      for (const tmpClip of [clipWavPath, asrClipWavPath]) {
        if (tmpClip && fs75.existsSync(tmpClip)) {
          try {
            fs75.unlinkSync(tmpClip);
          } catch {
          }
        }
      }
    }
  });
  router.post("/api/ai/detect-section-map", async (req, res) => {
    req.setTimeout(3e5);
    res.setTimeout(3e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        audioPath,
        customLyricsText = "",
        lyricsLines = [],
        ctcEngine,
        enableDryVocal,
        vocalEngine,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs75.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Không tìm thấy file giọng hát: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      const seedText = String(customLyricsText || "").trim() || (Array.isArray(lyricsLines) ? lyricsLines.map((l) => String(l?.text || "").trim()).filter(Boolean).join("\n") : "");
      const stanzas = parseLyricsToSectionStanzas(seedText, 6);
      if (stanzas.length === 0) {
        return res.status(400).json({
          success: false,
          error: "Chưa có lời bài hát để phân tích Bản đồ Khổ. Hãy dán lời trước rồi quét lại."
        });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const tStart = Date.now();
      const mapRes = await runCtcPhraseSpotter(aiAudio, "section-map", { stanzas }, effectiveEngine, jobId);
      if (!mapRes || !Array.isArray(mapRes.blocks)) {
        return res.status(500).json({
          success: false,
          error: "Không thể phân tích Bản đồ Khổ từ file giọng hát này."
        });
      }
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        engine: mapRes.engine || effectiveEngine,
        duration: mapRes.duration || 0,
        stanzas,
        blocks: mapRes.blocks
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
  router.post("/api/ai/align-stanza-anchors", async (req, res) => {
    req.setTimeout(6e5);
    res.setTimeout(6e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const { vocalsPath, audioPath, stanzas, ctcEngine, ktvLeadMs, enableDryVocal, vocalEngine, jobId } = req.body || {};
      const targetAudio = String(vocalsPath || audioPath || "");
      if (!targetAudio || !fs75.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Không tìm thấy file giọng hát: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      if (!Array.isArray(stanzas) || stanzas.length === 0) {
        return res.status(400).json({ success: false, error: "Chưa có mốc khổ nào để ép nhịp." });
      }
      const cleanedStanzas = stanzas.map((s) => {
        const sRole = typeof s?.role === "string" && s.role.trim() && s.role.trim() !== "[Default]" ? s.role.trim() : "Nam";
        return {
          startTime: Number(s?.startTime ?? 0),
          endTime: Number(s?.endTime ?? 0),
          role: sRole,
          lines: Array.isArray(s?.lines) ? s.lines.map((l) => String(l || "").trim()).filter(Boolean) : []
        };
      }).filter((s) => Number.isFinite(s.startTime) && Number.isFinite(s.endTime) && s.endTime > s.startTime + 0.25 && s.lines.length > 0);
      if (cleanedStanzas.length === 0) {
        return res.status(400).json({ success: false, error: "Các mốc khổ chưa có thời gian hoặc lời hợp lệ." });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const tStart = Date.now();
      const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
      const aligned = await runCtcForcedAligner(aiAudio, [], "stanzas", effectiveLead, jobId, void 0, {
        ctcEngine: effectiveEngine,
        stanzas: cleanedStanzas,
        beatAudioPath,
        disableBeatSnap: Boolean(req.body?.disableBeatSnap),
        disableAcousticOnset: Boolean(req.body?.disableAcousticOnset)
      });
      if (!aligned || aligned.length === 0) {
        return res.status(500).json({ success: false, error: "Ép nhịp theo mốc khổ thất bại." });
      }
      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(aligned, 7));
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        modelUsed: `Karamax Stanza Sync (${effectiveEngine === "wav2vec2_en" ? "Karamax Sync Global" : "Karamax Sync Pro"} ±14ms)`,
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
  router.post("/api/ai/forced-align", async (req, res) => {
    req.setTimeout(6e5);
    res.setTimeout(6e5);
    let sessionRef = null;
    try {
      const cfg = ctx.loadConfig();
      const {
        vocalsPath,
        lines,
        plainLyricsText,
        mode = "anchored",
        ktvLeadMs,
        ctcEngine,
        vocalEngine,
        enableDryVocal,
        jobId
      } = req.body || {};
      const targetAudio = String(vocalsPath || "");
      if (!targetAudio || !fs75.existsSync(targetAudio)) {
        return res.status(400).json({ success: false, error: `Vocals audio not found: ${targetAudio}` });
      }
      sessionRef = ctx.acquireActiveSession(targetAudio);
      let inputLines = Array.isArray(lines) ? lines : [];
      let alignMode = mode === "plain" ? "plain" : "anchored";
      if (plainLyricsText && typeof plainLyricsText === "string" && plainLyricsText.trim()) {
        inputLines = parseImportedSubtitleContent(plainLyricsText, ".txt");
        alignMode = "plain";
      }
      if (inputLines.length === 0) {
        return res.status(400).json({ success: false, error: "No lyrics provided for CTC Forced Alignment" });
      }
      const useDry = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
      const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
      const aiAudio = await ensureDryVocalsForAi(targetAudio, useDry, jobId, effectiveVocalEngine);
      const effectiveLead = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
      const effectiveEngine = ctcEngine || cfg.ctcEngine || "auto";
      const tStart = Date.now();
      const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
      const aligned = await runCtcForcedAligner(aiAudio, inputLines, alignMode, effectiveLead, jobId, void 0, {
        ctcEngine: effectiveEngine,
        beatAudioPath,
        disableBeatSnap: Boolean(req.body?.disableBeatSnap),
        disableAcousticOnset: Boolean(req.body?.disableAcousticOnset)
      });
      if (!aligned || aligned.length === 0) {
        return res.status(500).json({ success: false, error: "CTC Forced Alignment failed or returned empty result" });
      }
      const normalized = normalizeLyricsTimestamps(splitLongLyricLines(aligned, 7));
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        modelUsed: `Karamax Sync (${effectiveEngine === "wav2vec2_en" ? "Karamax Sync Global" : "Karamax Sync Pro"} ±14ms, ${alignMode})`,
        lines: normalized
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      ctx.releaseActiveSession(sessionRef);
    }
  });
}

// server/brain/mashup/segmentMatcher.mjs
function segmentUnmatchedVocalRuns(acousticWords, consumedMask, options = {}) {
  const pauseSplitSec = options.pauseSplitSec ?? 2.4;
  const minWords = options.minWords ?? 10;
  const minDurationSec = options.minDurationSec ?? 3.5;
  const maxWindowWords = options.maxWindowWords ?? 45;
  const maxWindowSec = options.maxWindowSec ?? 28;
  const segments = [];
  let curStart = -1;
  let curWords = [];
  const flush = () => {
    if (curWords.length >= minWords) {
      const st = curWords[0].startTime;
      const et = curWords[curWords.length - 1].endTime;
      const text = curWords.map((w) => w.text).join(" ").trim();
      if (et - st >= minDurationSec && !WHISPER_HALLUCINATION_RE.test(text) && !looksLikePureDjStutter(curWords)) {
        segments.push({
          startIdx: curStart,
          endIdx: curStart + curWords.length - 1,
          startTime: st,
          endTime: et,
          words: [...curWords],
          text
        });
      }
    }
    curStart = -1;
    curWords = [];
  };
  for (let i = 0; i < acousticWords.length; i++) {
    if (consumedMask[i]) {
      flush();
      continue;
    }
    const w = acousticWords[i];
    if (curWords.length === 0) {
      curStart = i;
      curWords.push(w);
      continue;
    }
    const prev = curWords[curWords.length - 1];
    const gap = w.startTime - prev.endTime;
    const spanSec = w.endTime - curWords[0].startTime;
    if (gap >= pauseSplitSec || curWords.length >= maxWindowWords || spanSec >= maxWindowSec) {
      flush();
      curStart = i;
      curWords.push(w);
    } else {
      curWords.push(w);
    }
  }
  flush();
  return segments;
}
function extractInteriorPhrasesFromSegment(seg, maxPhrases = 3) {
  const toks = seg.words.map((w) => cleanAcousticToken(w.text)).filter((t) => t.length >= 1 && /^[\p{L}\p{N}'-]+$/u.test(t));
  if (toks.length < 5) return [];
  const winSize = Math.min(6, Math.max(4, Math.floor(toks.length / 3)));
  const positions = [
    Math.min(Math.max(0, Math.floor(toks.length * 0.16)), Math.max(0, toks.length - winSize)),
    Math.min(Math.max(0, Math.floor(toks.length * 0.48)), Math.max(0, toks.length - winSize)),
    Math.min(Math.max(0, Math.floor(toks.length * 0.74)), Math.max(0, toks.length - winSize))
  ];
  const phrases = [];
  for (const pos of positions) {
    const slice = toks.slice(pos, pos + winSize);
    const uniq = new Set(slice.map((w) => normalizeVi(w)));
    if (slice.length >= 4 && uniq.size >= 3) {
      const phrase = slice.join(" ");
      if (!phrases.includes(phrase)) phrases.push(phrase);
    }
    if (phrases.length >= maxPhrases) break;
  }
  return phrases;
}
var YT_DISCOVERY_NOISE_TITLE_RE = /^(?:official(?:\s+(?:mv|music\s*video|lyrics?|audio|video))?|lyrics?(?:\s+video)?|lofi(?:\s+lyrics?)?|remix|cover|live(?:\s+performance)?|mashup|hot\s*trend|nh[ạa]c\s+chill.*|nh[ạa]c\s+tr[ẻe].*|b[ảa]n\s+cover.*)$/i;
function extractSongTitlesFromYouTubeResults(ytTitles, maxTitles = 4) {
  const counts = /* @__PURE__ */ new Map();
  for (let idx = 0; idx < ytTitles.length; idx++) {
    const cleanedLine = String(ytTitles[idx] || "").replace(/^[\s♬♪🎵🎶🔥✨💔❤️⭐•·\-–—|[\]()]+/gu, "").replace(/\s+/g, " ").trim();
    if (!cleanedLine) continue;
    const pipeParts = cleanedLine.split(/\s*[|｜/]\s*/).filter(Boolean);
    const seenInThisVideo = /* @__PURE__ */ new Set();
    for (let pIdx = 0; pIdx < Math.min(2, pipeParts.length); pIdx++) {
      const part = pipeParts[pIdx];
      const dashParts = part.split(/\s+[-–—]\s+/).filter(Boolean);
      const candidatesForPart = [];
      if (dashParts.length >= 1) candidatesForPart.push(dashParts[0]);
      if (dashParts.length >= 2) candidatesForPart.push(dashParts[1]);
      for (let dIdx = 0; dIdx < candidatesForPart.length; dIdx++) {
        const metaTitle = extractSongMetadata(candidatesForPart[dIdx]).title.replace(/^[\s♬♪🎵🎶•·\-–—*]+/gu, "").replace(/\s+(?:x|ft\.?|feat\.?)\s+.*$/i, "").replace(/\s{2,}/g, " ").trim();
        if (!metaTitle || metaTitle.length < 3 || metaTitle.length > 60) continue;
        const wc = metaTitle.split(/\s+/).filter(Boolean).length;
        if (wc < 2 || wc > 9) continue;
        if (YT_DISCOVERY_NOISE_TITLE_RE.test(metaTitle)) continue;
        const key = normalizeVi(metaTitle);
        if (!key || seenInThisVideo.has(key)) continue;
        seenInThisVideo.add(key);
        const weight = (idx < 3 ? 2.2 : 1.2) + (pIdx === 0 && dIdx === 0 ? 1 : 0.3);
        const prev = counts.get(key);
        if (prev) prev.score += weight;
        else counts.set(key, { raw: metaTitle, score: weight });
      }
    }
  }
  return [...counts.values()].sort((a, b) => b.score - a.score).slice(0, maxTitles).map((x) => x.raw);
}
async function searchYouTubeTitlesByLyricPhrase(phrase, timeoutMs = 4500) {
  const q = (phrase || "").trim();
  if (!q) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(`${q} lyrics`)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8"
      }
    });
    if (!res.ok) return [];
    const html = await res.text();
    const titles = [];
    const seenIds = /* @__PURE__ */ new Set();
    const re = /"videoId":"([a-zA-Z0-9_-]{11})".{0,420}?"title":\{"runs":\[\{"text":"((?:\\.|[^"\\])*)"/g;
    let m;
    while ((m = re.exec(html)) !== null && titles.length < 8) {
      const vid = m[1];
      if (seenIds.has(vid)) continue;
      seenIds.add(vid);
      try {
        const decoded = JSON.parse(`"${m[2]}"`);
        if (typeof decoded === "string" && decoded.trim()) titles.push(decoded.trim());
      } catch {
      }
    }
    return extractSongTitlesFromYouTubeResults(titles, 4);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
function isCandidateValidForLocalSegment(cand, segmentText) {
  const cleanLyrics = stripLrcTimestamps(cand.syncedLyrics || cand.plainLyrics || "");
  if (cleanLyrics.trim().length < 40) return false;
  const segTokCount = tokenizeLyricWords(normalizeVi(segmentText)).length;
  const metrics = computeLyricMatchMetrics(segmentText, cleanLyrics.slice(0, 4200));
  const minBigrams = segTokCount >= 16 ? 4 : 3;
  const minBiRecall = segTokCount >= 16 ? 0.18 : 0.24;
  return metrics.sharedBigramCount >= minBigrams && metrics.whisperBigramRecall >= minBiRecall && metrics.unigramMinOverlap >= 0.42;
}
async function discoverSongsForUnmatchedSegments(acousticWords, consumedMask, existingPool = [], options = {}) {
  const maxSegments = options.maxSegments ?? 6;
  const concurrency = options.concurrency ?? 2;
  const segments = segmentUnmatchedVocalRuns(acousticWords, consumedMask).sort((a, b) => b.words.length - a.words.length).slice(0, maxSegments);
  if (segments.length === 0) return [];
  const discovered = [];
  const seenSigs = new Set(
    existingPool.map(
      (c) => `${c.source || "lrclib"}:${normalizeVi(c.trackName || "")}:${normalizeVi(c.artistName || "")}:${Boolean(c.syncedLyrics)}`
    )
  );
  const seenUrls = /* @__PURE__ */ new Set();
  const crossPollinatedTitles = /* @__PURE__ */ new Set();
  const addIfNew = (cand) => {
    const sig = `${cand.source || "lrclib"}:${normalizeVi(cand.trackName || "")}:${normalizeVi(cand.artistName || "")}:${Boolean(cand.syncedLyrics)}`;
    if (seenSigs.has(sig)) return;
    seenSigs.add(sig);
    discovered.push(cand);
  };
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, segments.length) }, async () => {
    while (cursor < segments.length) {
      const seg = segments[cursor++];
      if (discovered.some((cand) => isCandidateValidForLocalSegment(cand, seg.text))) continue;
      const phrases = extractInteriorPhrasesFromSegment(seg, 3);
      let foundForSeg = false;
      for (const phrase of phrases) {
        if (foundForSeg || discovered.some((cand) => isCandidateValidForLocalSegment(cand, seg.text))) break;
        const urls = (await searchLyricsVnUrls(phrase, 4500, options.tempDir)).filter((u) => !seenUrls.has(u)).slice(0, 3);
        for (const u of urls) seenUrls.add(u);
        if (urls.length > 0) {
          const pages = await Promise.all(
            urls.map((songUrl) => fetchLyricsVnSongPageCached(songUrl, options.tempDir, 4500))
          );
          for (const cand of pages) {
            if (!cand || !isCandidateValidForLocalSegment(cand, seg.text)) continue;
            addIfNew(cand);
            foundForSeg = true;
            const titleKey = normalizeVi(cand.trackName || "");
            if (cand.trackName && titleKey && !crossPollinatedTitles.has(titleKey)) {
              crossPollinatedTitles.add(titleKey);
              const lrcData = await fetchLrclibSearchJsonCached(cand.trackName, options.tempDir, 3500);
              if (Array.isArray(lrcData)) {
                for (const item of lrcData.slice(0, 8)) {
                  const lrcCand = { ...item, source: "lrclib" };
                  if (isCandidateValidForLocalSegment(lrcCand, seg.text)) {
                    addIfNew(lrcCand);
                  }
                }
              }
            }
          }
        }
        if (foundForSeg) break;
        const lnsPages = await searchLoiNhacSongCandidates(phrase, options.tempDir, {
          mode: "lyric",
          maxFetch: 3
        }).catch(() => []);
        for (const cand of lnsPages) {
          if (!isCandidateValidForLocalSegment(cand, seg.text)) continue;
          addIfNew(cand);
          foundForSeg = true;
          const titleKey = normalizeVi(cand.trackName || "");
          if (cand.trackName && titleKey && !crossPollinatedTitles.has(titleKey)) {
            crossPollinatedTitles.add(titleKey);
            const lrcData = await fetchLrclibSearchJsonCached(cand.trackName, options.tempDir, 3500);
            if (Array.isArray(lrcData)) {
              for (const item of lrcData.slice(0, 8)) {
                const lrcCand = { ...item, source: "lrclib" };
                if (isCandidateValidForLocalSegment(lrcCand, seg.text)) {
                  addIfNew(lrcCand);
                }
              }
            }
          }
        }
        if (foundForSeg) break;
        const ytTitles = await searchYouTubeTitlesByLyricPhrase(phrase, 4500).catch(() => []);
        for (const ytTitle of ytTitles.slice(0, 3)) {
          if (foundForSeg) break;
          const titleKey = normalizeVi(ytTitle);
          if (!titleKey || crossPollinatedTitles.has(titleKey)) continue;
          crossPollinatedTitles.add(titleKey);
          const lrcData = await fetchLrclibSearchJsonCached(ytTitle, options.tempDir, 4e3).catch(() => null);
          if (Array.isArray(lrcData)) {
            for (const item of lrcData.slice(0, 8)) {
              const lrcCand = { ...item, source: "lrclib" };
              if (isCandidateValidForLocalSegment(lrcCand, seg.text)) {
                addIfNew(lrcCand);
                foundForSeg = true;
              }
            }
          }
          if (!foundForSeg) {
            const titleLns = await searchLoiNhacSongCandidates(ytTitle, options.tempDir, {
              mode: "title",
              maxFetch: 2
            }).catch(() => []);
            for (const cand of titleLns) {
              if (isCandidateValidForLocalSegment(cand, seg.text)) {
                addIfNew(cand);
                foundForSeg = true;
              }
            }
          }
        }
      }
    }
  });
  await Promise.all(workers);
  return discovered;
}
function prepareUniqueSongCatalog(candidates) {
  const byTrack = /* @__PURE__ */ new Map();
  for (let idx = 0; idx < candidates.length; idx++) {
    const cand = candidates[idx];
    const rawText = cand.syncedLyrics || cand.plainLyrics || "";
    const parsedLines = parseLrcLines(rawText);
    const cleanedLines = cand.source === "custom" ? parsedLines.map((ol) => ({ ...ol, text: ol.text.replace(/([^.])\.$/, "$1").trim() })).filter((ol) => ol.text.length > 0) : parsedLines.map((ol) => ({ ...ol, text: sanitizeOnlineLyricLine(ol.text).replace(/([^.])\.$/, "$1").trim() })).filter((ol) => ol.text.length > 0);
    const officialLines = splitPlainOfficialLines(cleanedLines, 9, 11);
    if (officialLines.length < 2) continue;
    const officialWords = flattenOfficialLinesToWords(officialLines).map(({ text, lineIdx }) => ({
      text,
      lineIdx
    }));
    if (officialWords.length < 8) continue;
    const syncedLineCount = cand.syncedLyrics ? officialLines.filter((l) => l.startTime !== null).length : 0;
    const normalizedBodyText = officialLines.map((l) => l.text).join("\n");
    const qualityBonus = (syncedLineCount >= 8 ? 2 : syncedLineCount >= 3 ? 1 : 0) + scoreLyricStructureQuality(normalizedBodyText) + (isVietnameseText(normalizedBodyText) ? 0.4 : 0);
    const trackName = (cand.trackName || `Bài ${idx + 1}`).trim();
    const trackKey = normalizeVi(trackName) || `song_${idx}`;
    const entry = {
      key: `${trackKey}:${cand.source || "lrclib"}:${syncedLineCount > 0 ? "sync" : "plain"}:${officialWords.length}:${idx}`,
      trackName,
      artistName: cand.artistName,
      source: cand.source || "lrclib",
      qualityBonus,
      officialLines,
      officialWords
    };
    const list = byTrack.get(trackKey) || [];
    const entryText = officialWords.map((w) => w.text).join(" ");
    const dupIdx = list.findIndex((existing) => {
      const lenDiff = Math.abs(existing.officialWords.length - officialWords.length);
      const maxAllowDiff = Math.max(8, Math.round(Math.min(existing.officialWords.length, officialWords.length) * 0.16));
      if (lenDiff > maxAllowDiff) return false;
      const exText = existing.officialWords.map((w) => w.text).join(" ");
      const m = computeLyricMatchMetrics(entryText.slice(0, 1200), exText.slice(0, 1200));
      return m.unigramF1 >= 0.9 && m.bigramF1 >= 0.84;
    });
    if (dupIdx >= 0) {
      if (entry.qualityBonus > list[dupIdx].qualityBonus) {
        list[dupIdx] = entry;
      }
    } else {
      list.push(entry);
    }
    byTrack.set(trackKey, list);
  }
  const catalog = [];
  for (const versions of byTrack.values()) {
    versions.sort((a, b) => b.qualityBonus - a.qualityBonus);
    catalog.push(...versions.slice(0, 4));
  }
  return catalog;
}
function alignMashupWithWhisper(candidatePool, whisperLines, defaultRole = "Nam", options = {}) {
  const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
  const N = acousticWords.length;
  const consumedMask = options.initialConsumedMask && options.initialConsumedMask.length === N ? new Uint8Array(options.initialConsumedMask) : new Uint8Array(N);
  const seedLines = Array.isArray(options.existingLines) ? options.existingLines.map((l) => ({ ...l, syllables: l.syllables.map((s) => ({ ...s })) })) : [];
  const seedSegments = Array.isArray(options.existingSegments) ? options.existingSegments.map((s) => ({ ...s })) : [];
  if (N === 0 || candidatePool.length === 0) {
    let seedConsumed = 0;
    for (let a = 0; a < N; a++) if (consumedMask[a]) seedConsumed++;
    return {
      lines: seedLines.length > 0 ? seedLines : whisperLines,
      matchedLines: seedLines,
      segments: seedSegments,
      consumedWordCount: seedConsumed,
      totalWordCount: N,
      consumedMask
    };
  }
  const catalog = prepareUniqueSongCatalog(candidatePool);
  if (catalog.length === 0) {
    let seedConsumed = 0;
    for (let a = 0; a < N; a++) if (consumedMask[a]) seedConsumed++;
    return {
      lines: seedLines.length > 0 ? seedLines : whisperLines,
      matchedLines: seedLines,
      segments: seedSegments,
      consumedWordCount: seedConsumed,
      totalWordCount: N,
      consumedMask
    };
  }
  const vocalActivity = options.vocalActivity || null;
  const maxBlocks = options.maxBlocks ?? 32;
  const markSongStartSignal = options.markSongStartSignal !== false;
  const isCustomLyricsPool = Boolean(options.isCustomLyricsPool) || candidatePool.length > 0 && candidatePool.every((c) => c.source === "custom");
  const isMultiSongCustom = isCustomLyricsPool && catalog.length >= 2;
  const isCloudAsr = Boolean(options.isCloudAsr);
  const includeUnmatchedFallback = options.includeUnmatchedFallback !== void 0 ? Boolean(options.includeUnmatchedFallback) : true;
  const alignedLines = [...seedLines];
  const rawSegments = [...seedSegments];
  const committedBlocks = [];
  const failedMaskBySong = /* @__PURE__ */ new Map();
  const appendLineWithEdgeClamp = (rawLine, targetAdded) => {
    const line = {
      ...rawLine,
      syllables: rawLine.syllables.map((s) => ({ ...s }))
    };
    const lineDur = Math.max(0.1, line.endTime - line.startTime);
    let severeOverlap = false;
    for (const al of alignedLines) {
      const ov = Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime);
      if (ov <= 0) continue;
      const alDur = Math.max(0.1, al.endTime - al.startTime);
      if (ov > 0.55 || ov / Math.min(alDur, lineDur) > 0.25) {
        severeOverlap = true;
        break;
      }
      if (line.startTime < al.startTime && line.endTime > al.startTime) {
        const newEnd = Number(Math.max(line.startTime + 0.15, al.startTime - 0.03).toFixed(3));
        line.endTime = newEnd;
        for (const s of line.syllables) {
          if (s.endTime > newEnd) s.endTime = newEnd;
          if (s.startTime >= s.endTime) s.startTime = Number(Math.max(line.startTime, s.endTime - 0.05).toFixed(3));
          s.durationCs = Math.max(5, Math.round((s.endTime - s.startTime) * 100));
        }
      } else if (line.endTime > al.endTime && line.startTime < al.endTime) {
        const newStart = Number(Math.min(line.endTime - 0.15, al.endTime + 0.03).toFixed(3));
        line.startTime = newStart;
        for (const s of line.syllables) {
          if (s.startTime < newStart) s.startTime = newStart;
          if (s.endTime <= s.startTime) s.endTime = Number(Math.min(line.endTime, s.startTime + 0.05).toFixed(3));
          s.durationCs = Math.max(5, Math.round((s.endTime - s.startTime) * 100));
        }
      }
    }
    if (!severeOverlap) {
      alignedLines.push(line);
      targetAdded.push(line);
    }
  };
  const getSongFailedMask = (songKey) => {
    let m = failedMaskBySong.get(songKey);
    if (!m) {
      m = new Uint8Array(N);
      failedMaskBySong.set(songKey, m);
    }
    return m;
  };
  const buildUnconsumedRuns = (songFailed, pauseSplitSec, minWords, minDur, maxRunWords = 260) => {
    const rawRuns = [];
    let rs = -1;
    const flushRaw = (endIdx) => {
      if (rs !== -1 && endIdx - rs + 1 >= minWords && acousticWords[endIdx].endTime - acousticWords[rs].startTime >= minDur) {
        rawRuns.push({ start: rs, end: endIdx });
      }
      rs = -1;
    };
    for (let a = 0; a < N; a++) {
      if (consumedMask[a] || songFailed && songFailed[a]) {
        flushRaw(a - 1);
        continue;
      }
      if (rs === -1) {
        rs = a;
      } else if (acousticWords[a].startTime - acousticWords[a - 1].endTime >= pauseSplitSec) {
        flushRaw(a - 1);
        rs = a;
      }
    }
    flushRaw(N - 1);
    const out = [];
    for (const r of rawRuns) {
      const len = r.end - r.start + 1;
      if (len <= maxRunWords) {
        out.push(r);
        continue;
      }
      let cur = r.start;
      while (cur <= r.end) {
        if (r.end - cur + 1 <= maxRunWords) {
          out.push({ start: cur, end: r.end });
          break;
        }
        const winEnd = cur + maxRunWords - 1;
        let bestSplit = -1;
        let bestGap = 1.6;
        for (let idx = cur + Math.floor(maxRunWords * 0.6); idx <= winEnd; idx++) {
          const gap = acousticWords[idx].startTime - acousticWords[idx - 1].endTime;
          if (gap >= bestGap) {
            bestGap = gap;
            bestSplit = idx;
          }
        }
        if (bestSplit > cur) {
          out.push({ start: cur, end: bestSplit - 1 });
          cur = bestSplit;
        } else {
          out.push({ start: cur, end: winEnd });
          cur = Math.max(cur + 1, winEnd - 59);
        }
      }
    }
    return out;
  };
  const markBlockConsumed = (consumedIndices, addedLines) => {
    const sortedC = [...new Set(consumedIndices)].sort((a, b) => a - b);
    for (let ci = 0; ci < sortedC.length; ci++) {
      const curG = sortedC[ci];
      if (curG >= 0 && curG < N) consumedMask[curG] = 1;
      if (ci + 1 < sortedC.length) {
        const nextG = sortedC[ci + 1];
        const wordGap = nextG - curG - 1;
        const timeGap = acousticWords[nextG].startTime - acousticWords[curG].endTime;
        if (wordGap > 0 && wordGap <= 4 && timeGap < 2) {
          for (let g = curG + 1; g < nextG; g++) {
            consumedMask[g] = 1;
          }
        }
      }
    }
    for (const bl of addedLines) {
      const wc = Array.isArray(bl.syllables) ? bl.syllables.length : tokenizeLyricWords(bl.text || "").length;
      const lineDur = bl.endTime - bl.startTime;
      if (lineDur > Math.max(9, wc * 1.25) && Array.isArray(bl.syllables) && bl.syllables.length > 0) {
        for (const sy of bl.syllables) {
          const slo = sy.startTime - 0.08;
          const shi = sy.endTime + 0.08;
          for (let a = 0; a < N; a++) {
            if (consumedMask[a]) continue;
            const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
            if (mid >= slo && mid <= shi) consumedMask[a] = 1;
          }
        }
        continue;
      }
      const lo = bl.startTime - 0.08;
      const hi = bl.endTime + 0.08;
      for (let a = 0; a < N; a++) {
        if (consumedMask[a]) continue;
        const mid = (acousticWords[a].startTime + acousticWords[a].endTime) * 0.5;
        if (mid >= lo && mid <= hi) {
          consumedMask[a] = 1;
        }
      }
    }
  };
  for (let iter = 0; iter < maxBlocks; iter++) {
    let bestHit = null;
    const defaultRuns = buildUnconsumedRuns(null, 5.5, 6, 1.4, 260);
    if (defaultRuns.length === 0) break;
    for (const song2 of catalog) {
      const songFailed2 = failedMaskBySong.get(song2.key) || null;
      const songRuns = songFailed2 ? buildUnconsumedRuns(songFailed2, 5.5, 6, 1.4, 260) : defaultRuns;
      for (const run of songRuns) {
        const seg = acousticWords.slice(run.start, run.end + 1);
        const match2 = findBestRepeatedOfficialBlock(song2.officialWords, seg, {
          minStrongWords: 6,
          minStrongRatio: 0.42,
          minMatchRatio: 0.48,
          minDur: 1.4,
          strictBoundaries: true
        });
        if (!match2) continue;
        const tieBreaker = Math.min(1.2, Math.max(0, song2.qualityBonus) * 0.25);
        const weightedScore = match2.score + tieBreaker;
        if (!bestHit || weightedScore > bestHit.weightedScore) {
          bestHit = { runStart: run.start, runEnd: run.end, song: song2, match: match2, weightedScore };
        }
      }
    }
    if (!bestHit) break;
    const { runStart: runStart2, runEnd, song, match } = bestHit;
    const songFailed = failedMaskBySong.get(song.key) || null;
    const matchGlobalStart = runStart2 + match.segStart;
    const matchGlobalEnd = runStart2 + match.segEnd;
    let padStart = matchGlobalStart;
    for (let step = 0; step < 3 && padStart > runStart2; step++) {
      const prev = padStart - 1;
      if (consumedMask[prev] || songFailed && songFailed[prev]) break;
      if (acousticWords[padStart].startTime - acousticWords[prev].endTime > 2) break;
      padStart = prev;
    }
    let padEnd = matchGlobalEnd;
    for (let step = 0; step < 3 && padEnd < runEnd; step++) {
      const next = padEnd + 1;
      if (consumedMask[next] || songFailed && songFailed[next]) break;
      if (acousticWords[next].startTime - acousticWords[padEnd].endTime > 2) break;
      padEnd = next;
    }
    const sliceStartLine = Math.max(0, match.startLine - 1);
    const sliceEndLine = Math.min(song.officialLines.length - 1, match.endLine + 1);
    const subOfficial = song.officialLines.slice(sliceStartLine, sliceEndLine + 1);
    const subAcoustic = acousticWords.slice(padStart, padEnd + 1);
    const subResult = alignOfficialSliceToAcoustic(subOfficial, subAcoustic, defaultRole, {
      minMatchRatio: 0.28,
      vocalActivity,
      isLocalSlice: true,
      isCustomLyrics: isCustomLyricsPool,
      isCloudAsr
    });
    let passesBigramCheck = false;
    if (subResult && subResult.lines.length > 0 && subResult.consumedGlobalIndices.length > 0) {
      const spanLo = Math.max(padStart, subResult.firstGlobalIdx);
      const spanHi = Math.min(padEnd, subResult.lastGlobalIdx);
      const spannedAcText = acousticWords.slice(spanLo, spanHi + 1).map((w) => w.text).join(" ");
      const subResultText = subResult.lines.map((l) => l.text).join(" ");
      const subResultWordCount = subResult.lines.reduce((acc, l) => acc + l.syllables.length, 0);
      const blockMetrics = computeLyricMatchMetrics(spannedAcText, subResultText);
      const minRequiredBigrams = subResult.lines.length >= 3 ? 3 : 2;
      const phoneticCoverage = subResult.matchedCount / Math.max(1, subResultWordCount);
      passesBigramCheck = blockMetrics.sharedBigramCount >= minRequiredBigrams && blockMetrics.unigramF1 >= 0.24 || blockMetrics.sharedBigramCount >= Math.max(1, minRequiredBigrams - 1) && blockMetrics.unigramF1 >= 0.32 && phoneticCoverage >= 0.62;
    }
    const addedBlockLines = [];
    if (subResult && passesBigramCheck && (subResult.lines.length >= 2 || subResult.consumedGlobalIndices.length >= 9) && subResult.consumedGlobalIndices.length >= 6) {
      for (const rawLine of subResult.lines) {
        appendLineWithEdgeClamp(rawLine, addedBlockLines);
      }
      if (addedBlockLines.length > 0) {
        const splitSegs = [];
        let curSeg = [];
        for (const bl of addedBlockLines) {
          if (curSeg.length > 0 && bl.startTime - curSeg[curSeg.length - 1].endTime >= 4.5) {
            splitSegs.push(curSeg);
            curSeg = [];
          }
          curSeg.push(bl);
        }
        if (curSeg.length > 0) splitSegs.push(curSeg);
        const keptIndices = subResult.consumedGlobalIndices.filter((g) => {
          const w = acousticWords[g];
          if (!w) return false;
          const mid = (w.startTime + w.endTime) * 0.5;
          return splitSegs.some(
            (seg) => mid >= seg[0].startTime - 0.12 && mid <= seg[seg.length - 1].endTime + 0.12
          );
        });
        markBlockConsumed(keptIndices, addedBlockLines);
        const absStartLine = subResult.firstKeptOfficialLineIdx < Number.MAX_SAFE_INTEGER ? sliceStartLine + subResult.firstKeptOfficialLineIdx : match.startLine;
        const absEndLine = subResult.lastKeptOfficialLineIdx >= 0 ? sliceStartLine + subResult.lastKeptOfficialLineIdx : match.endLine;
        for (let sIdx = 0; sIdx < splitSegs.length; sIdx++) {
          const segLines = splitSegs[sIdx];
          const segStartLine = sIdx === 0 ? absStartLine : Math.max(absStartLine, absEndLine - segLines.length + 1);
          const segEndLine = sIdx === splitSegs.length - 1 ? absEndLine : Math.min(absEndLine, absStartLine + segLines.length - 1);
          committedBlocks.push({
            song,
            absStartLine: segStartLine,
            absEndLine: segEndLine,
            startTime: segLines[0].startTime,
            endTime: segLines[segLines.length - 1].endTime,
            isGenderSwapped: subResult.isGenderSwappedCover
          });
          rawSegments.push({
            trackName: song.trackName,
            artistName: song.artistName,
            source: song.source,
            startTime: segLines[0].startTime,
            endTime: segLines[segLines.length - 1].endTime,
            lineCount: segLines.length,
            isGenderSwapped: subResult.isGenderSwappedCover
          });
        }
        continue;
      }
    }
    const failMask = getSongFailedMask(song.key);
    for (let g = matchGlobalStart; g <= matchGlobalEnd; g++) {
      failMask[g] = 1;
    }
  }
  const recoverySongs = isCustomLyricsPool ? catalog : [...new Map(committedBlocks.map((b) => [b.song.key, b.song])).values()];
  if (recoverySongs.length > 0) {
    const recoveryFailedBySong = /* @__PURE__ */ new Map();
    const getRecFailMask = (key) => {
      let m = recoveryFailedBySong.get(key);
      if (!m) {
        m = new Uint8Array(N);
        recoveryFailedBySong.set(key, m);
      }
      return m;
    };
    for (let recIter = 0; recIter < Math.min(16, maxBlocks); recIter++) {
      let bestRec = null;
      const defaultRecRuns = buildUnconsumedRuns(null, 4.5, 5, 1.2, 220);
      if (defaultRecRuns.length === 0) break;
      for (const song2 of recoverySongs) {
        const songRecFail2 = recoveryFailedBySong.get(song2.key) || null;
        const songRuns = songRecFail2 ? buildUnconsumedRuns(songRecFail2, 4.5, 5, 1.2, 220) : defaultRecRuns;
        for (const run of songRuns) {
          const seg = acousticWords.slice(run.start, run.end + 1);
          const match2 = findBestRepeatedOfficialBlock(song2.officialWords, seg, {
            minStrongWords: 4,
            minStrongRatio: 0.3,
            minMatchRatio: 0.42,
            minDur: 1.2,
            minConsecutivePairs: 1,
            strictBoundaries: false,
            allowSingleLine: false
          });
          if (!match2) continue;
          const tieBreaker = Math.min(1, Math.max(0, song2.qualityBonus) * 0.2);
          const weightedScore = match2.score + tieBreaker;
          if (!bestRec || weightedScore > bestRec.weightedScore) {
            bestRec = { runStart: run.start, runEnd: run.end, song: song2, match: match2, weightedScore };
          }
        }
      }
      if (!bestRec) break;
      const { runStart: runStart2, runEnd, song, match } = bestRec;
      const songRecFail = recoveryFailedBySong.get(song.key) || null;
      const matchGlobalStart = runStart2 + match.segStart;
      const matchGlobalEnd = runStart2 + match.segEnd;
      let padStart = matchGlobalStart;
      for (let step = 0; step < 3 && padStart > runStart2; step++) {
        const prev = padStart - 1;
        if (consumedMask[prev] || songRecFail && songRecFail[prev]) break;
        if (acousticWords[padStart].startTime - acousticWords[prev].endTime > 2) break;
        padStart = prev;
      }
      let padEnd = matchGlobalEnd;
      for (let step = 0; step < 3 && padEnd < runEnd; step++) {
        const next = padEnd + 1;
        if (consumedMask[next] || songRecFail && songRecFail[next]) break;
        if (acousticWords[next].startTime - acousticWords[padEnd].endTime > 2) break;
        padEnd = next;
      }
      const sliceStartLine = Math.max(0, match.startLine - 1);
      const sliceEndLine = Math.min(song.officialLines.length - 1, match.endLine + 1);
      const subOfficial = song.officialLines.slice(sliceStartLine, sliceEndLine + 1);
      const subAcoustic = acousticWords.slice(padStart, padEnd + 1);
      const subResult = alignOfficialSliceToAcoustic(subOfficial, subAcoustic, defaultRole, {
        minMatchRatio: isMultiSongCustom || isCloudAsr ? 0.28 : 0.24,
        vocalActivity,
        isLocalSlice: true,
        isCustomLyrics: isCustomLyricsPool,
        isCloudAsr,
        allowPhoneticBoundary: !isMultiSongCustom && !isCloudAsr
      });
      let passesPhoneticGate = false;
      if (subResult && subResult.lines.length > 0 && subResult.consumedGlobalIndices.length >= 5) {
        const spanLo = Math.max(padStart, subResult.firstGlobalIdx);
        const spanHi = Math.min(padEnd, subResult.lastGlobalIdx);
        const spannedAcCount = Math.max(1, spanHi - spanLo + 1);
        const spannedAcText = acousticWords.slice(spanLo, spanHi + 1).map((w) => w.text).join(" ");
        const subResultText = subResult.lines.map((l) => l.text).join(" ");
        const subResultWordCount = subResult.lines.reduce((acc, l) => acc + l.syllables.length, 0);
        const blockMetrics = computeLyricMatchMetrics(spannedAcText, subResultText);
        const phoneticCoverage = subResult.matchedCount / Math.max(1, subResultWordCount);
        const acCoverage = subResult.consumedGlobalIndices.length / spannedAcCount;
        if (isMultiSongCustom || isCloudAsr) {
          passesPhoneticGate = subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 2 && blockMetrics.unigramF1 >= 0.26 && phoneticCoverage >= 0.42 || subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 1 && blockMetrics.unigramF1 >= 0.34 && phoneticCoverage >= 0.52 && acCoverage >= 0.45 || subResult.lines.length === 1 && blockMetrics.sharedBigramCount >= 2 && blockMetrics.unigramF1 >= 0.45 && phoneticCoverage >= 0.65;
        } else {
          passesPhoneticGate = subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 2 && phoneticCoverage >= 0.38 || subResult.lines.length >= 2 && blockMetrics.sharedBigramCount >= 1 && blockMetrics.unigramF1 >= 0.3 && phoneticCoverage >= 0.48 || subResult.lines.length === 1 && blockMetrics.sharedBigramCount >= 2 && blockMetrics.unigramF1 >= 0.45 && phoneticCoverage >= 0.65 || isCustomLyricsPool && subResult.lines.length >= 2 && subResult.matchedCount >= 6 && blockMetrics.unigramF1 >= 0.32 && phoneticCoverage >= 0.56 && acCoverage >= 0.5;
        }
      }
      const addedRecLines = [];
      if (subResult && passesPhoneticGate && (subResult.lines.length >= 2 || subResult.consumedGlobalIndices.length >= 6)) {
        for (const rawLine of subResult.lines) {
          appendLineWithEdgeClamp(rawLine, addedRecLines);
        }
        if (addedRecLines.length > 0) {
          const splitSegs = [];
          let curSeg = [];
          for (const bl of addedRecLines) {
            if (curSeg.length > 0 && bl.startTime - curSeg[curSeg.length - 1].endTime >= 4.5) {
              splitSegs.push(curSeg);
              curSeg = [];
            }
            curSeg.push(bl);
          }
          if (curSeg.length > 0) splitSegs.push(curSeg);
          const keptIndices = subResult.consumedGlobalIndices.filter((g) => {
            const w = acousticWords[g];
            if (!w) return false;
            const mid = (w.startTime + w.endTime) * 0.5;
            return splitSegs.some(
              (seg) => mid >= seg[0].startTime - 0.12 && mid <= seg[seg.length - 1].endTime + 0.12
            );
          });
          markBlockConsumed(keptIndices, addedRecLines);
          const absStartLine = subResult.firstKeptOfficialLineIdx < Number.MAX_SAFE_INTEGER ? sliceStartLine + subResult.firstKeptOfficialLineIdx : match.startLine;
          const absEndLine = subResult.lastKeptOfficialLineIdx >= 0 ? sliceStartLine + subResult.lastKeptOfficialLineIdx : match.endLine;
          for (let sIdx = 0; sIdx < splitSegs.length; sIdx++) {
            const segLines = splitSegs[sIdx];
            const segStartLine = sIdx === 0 ? absStartLine : Math.max(absStartLine, absEndLine - segLines.length + 1);
            const segEndLine = sIdx === splitSegs.length - 1 ? absEndLine : Math.min(absEndLine, absStartLine + segLines.length - 1);
            committedBlocks.push({
              song,
              absStartLine: segStartLine,
              absEndLine: segEndLine,
              startTime: segLines[0].startTime,
              endTime: segLines[segLines.length - 1].endTime,
              isGenderSwapped: subResult.isGenderSwappedCover
            });
            rawSegments.push({
              trackName: song.trackName,
              artistName: song.artistName,
              source: song.source,
              startTime: segLines[0].startTime,
              endTime: segLines[segLines.length - 1].endTime,
              lineCount: segLines.length,
              isGenderSwapped: subResult.isGenderSwappedCover
            });
          }
          continue;
        }
      }
      const failMask = getRecFailMask(song.key);
      for (let g = matchGlobalStart; g <= matchGlobalEnd; g++) {
        failMask[g] = 1;
      }
    }
  }
  if (committedBlocks.length > 0) {
    for (let extIter = 0; extIter < 12; extIter++) {
      let extendedAny = false;
      committedBlocks.sort((a, b) => a.startTime - b.startTime);
      const shortRuns = buildUnconsumedRuns(null, 3, 3, 0.8, 30);
      if (shortRuns.length === 0) break;
      for (const run of shortRuns) {
        const runLen = run.end - run.start + 1;
        if (runLen > 24) continue;
        const runSt = acousticWords[run.start].startTime;
        const runEt = acousticWords[run.end].endTime;
        const runWords = acousticWords.slice(run.start, run.end + 1);
        const runText = runWords.map((w) => w.text).join(" ");
        let prevBlk = null;
        let nextBlk = null;
        for (const blk of committedBlocks) {
          if (blk.endTime <= runSt + 0.35) prevBlk = blk;
          else if (!nextBlk && blk.startTime >= runEt - 0.35) nextBlk = blk;
        }
        const candidateAnchors = [];
        if (prevBlk && runSt - prevBlk.endTime <= 9 && prevBlk.absEndLine + 1 < prevBlk.song.officialLines.length) {
          candidateAnchors.push({
            blk: prevBlk,
            candStart: prevBlk.absEndLine + 1,
            candEnd: Math.min(prevBlk.song.officialLines.length - 1, prevBlk.absEndLine + 4),
            direction: "after"
          });
        }
        if (nextBlk && nextBlk.startTime - runEt <= 9 && nextBlk.absStartLine > 0) {
          candidateAnchors.push({
            blk: nextBlk,
            candStart: Math.max(0, nextBlk.absStartLine - 4),
            candEnd: nextBlk.absStartLine - 1,
            direction: "before"
          });
        }
        let bestAnchorPick = null;
        for (const anchor of candidateAnchors) {
          const sliceLines = anchor.blk.song.officialLines.slice(anchor.candStart, anchor.candEnd + 1);
          if (sliceLines.length === 0) continue;
          const subRes = alignOfficialSliceToAcoustic(sliceLines, runWords, defaultRole, {
            minMatchRatio: isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr ? 0.3 : 0.45,
            inheritedGenderSwap: anchor.blk.isGenderSwapped,
            vocalActivity,
            isLocalSlice: true,
            isCustomLyrics: isCustomLyricsPool,
            isCloudAsr,
            allowPhoneticBoundary: isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr
          });
          let acceptedLines = [];
          let acceptedIndices = [];
          let acceptedFirstLine = 0;
          let acceptedLastLine = 0;
          let anchorScore = 0;
          if (subRes && subRes.lines.length > 0) {
            const subText = subRes.lines.map((l) => l.text).join(" ");
            const subWordCount = subRes.lines.reduce((acc, l) => acc + l.syllables.length, 0);
            const metrics = computeLyricMatchMetrics(runText, subText);
            const phoneticRatio = subRes.matchedCount / Math.max(1, Math.min(runLen, subWordCount));
            const passesContinuity = isMultiSongCustom || isCloudAsr ? subRes.matchedCount >= Math.min(3, runLen) && metrics.unigramMinOverlap >= 0.48 && (metrics.sharedBigramCount >= 1 || phoneticRatio >= 0.72 && metrics.unigramMinOverlap >= 0.55) : subRes.matchedCount >= Math.min(3, runLen) && metrics.unigramMinOverlap >= 0.45 && (metrics.sharedBigramCount >= 1 || phoneticRatio >= 0.65) || isCustomLyricsPool && !looksLikePureDjStutter(runWords) && subRes.matchedCount >= Math.min(3, runLen) && phoneticRatio >= 0.5 && (metrics.sharedBigramCount >= 1 || metrics.unigramMinOverlap >= 0.42);
            if (passesContinuity) {
              acceptedLines = subRes.lines;
              acceptedIndices = subRes.consumedGlobalIndices;
              acceptedFirstLine = subRes.firstKeptOfficialLineIdx < Number.MAX_SAFE_INTEGER ? subRes.firstKeptOfficialLineIdx : 0;
              acceptedLastLine = Math.max(0, subRes.lastKeptOfficialLineIdx);
              anchorScore = 10 + metrics.sharedBigramCount * 3 + phoneticRatio * 4 + metrics.unigramMinOverlap * 2;
            }
          }
          if (acceptedLines.length === 0 && isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr && !looksLikePureDjStutter(runWords)) {
            const gapToBlk = anchor.direction === "after" ? runSt - anchor.blk.endTime : anchor.blk.startTime - runEt;
            const runDur = runEt - runSt;
            const adjLineIdx = anchor.direction === "after" ? anchor.candStart : anchor.candEnd;
            const adjLine = anchor.blk.song.officialLines[adjLineIdx];
            const adjToks = adjLine ? tokenizeLyricWords(adjLine.text) : [];
            const runNorms = runWords.map((w) => normalizeVi(w.text)).filter(Boolean);
            const uniqRatio = new Set(runNorms).size / Math.max(1, runNorms.length);
            const activeRatio = vocalActivity ? vocalActivity.getActiveRatio(runSt, runEt) : 1;
            if (adjLine && adjToks.length >= 3 && gapToBlk <= 2.2 && uniqRatio >= 0.65 && activeRatio >= 0.45 && runDur >= Math.max(0.85, adjToks.length * 0.16) && Math.abs(adjToks.length - runLen) <= 3) {
              let phoneticHits = 0;
              let strongHits = 0;
              let sumBestSim = 0;
              for (const ot of adjToks) {
                let bestS = 0;
                for (const rw of runWords) {
                  const s = viSyllableSim(ot, rw.text);
                  if (s > bestS) bestS = s;
                }
                sumBestSim += bestS;
                if (bestS >= 0.55) phoneticHits++;
                if (bestS >= 0.72) strongHits++;
              }
              if (strongHits >= Math.max(2, Math.ceil(adjToks.length * 0.45)) && phoneticHits >= Math.ceil(adjToks.length * 0.6) && sumBestSim / adjToks.length >= 0.62) {
                const spanStart = Math.max(
                  anchor.direction === "after" ? anchor.blk.endTime + 0.04 : 0,
                  runSt
                );
                const spanEnd = Math.min(
                  anchor.direction === "before" ? anchor.blk.startTime - 0.04 : runEt,
                  runEt
                );
                if (spanEnd - spanStart >= 0.8) {
                  const step = (spanEnd - spanStart) / adjToks.length;
                  const sylls = adjToks.map((tok, idx) => {
                    const st = Number((spanStart + idx * step).toFixed(3));
                    const et = Number(Math.max(st + 0.06, spanStart + (idx + 1) * step).toFixed(3));
                    return {
                      text: tok,
                      startTime: st,
                      endTime: et,
                      durationCs: Math.max(6, Math.round((et - st) * 100))
                    };
                  });
                  acceptedLines = [
                    {
                      lineIndex: alignedLines.length + 1,
                      role: runWords[0]?.role || defaultRole,
                      text: sylls.map((s) => s.text).join(" "),
                      startTime: sylls[0].startTime,
                      endTime: sylls[sylls.length - 1].endTime,
                      syllables: sylls
                    }
                  ];
                  acceptedIndices = runWords.map((w) => w.globalIdx);
                  acceptedFirstLine = adjLineIdx - anchor.candStart;
                  acceptedLastLine = adjLineIdx - anchor.candStart;
                  anchorScore = sumBestSim / adjToks.length * 4 + strongHits * 1.5 + phoneticHits * 0.5;
                }
              }
            }
          }
          if (acceptedLines.length > 0 && (!bestAnchorPick || anchorScore > bestAnchorPick.score)) {
            bestAnchorPick = {
              anchor,
              lines: acceptedLines,
              indices: acceptedIndices,
              firstLine: acceptedFirstLine,
              lastLine: acceptedLastLine,
              score: anchorScore
            };
          }
        }
        if (bestAnchorPick) {
          const { anchor, lines: acceptedLines, indices: acceptedIndices, firstLine: acceptedFirstLine, lastLine: acceptedLastLine } = bestAnchorPick;
          const added = [];
          for (const line of acceptedLines) {
            const overlaps = alignedLines.some(
              (al) => Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime) > 0.2
            );
            if (!overlaps) {
              alignedLines.push(line);
              added.push(line);
            }
          }
          if (added.length > 0) {
            markBlockConsumed(acceptedIndices, added);
            if (anchor.direction === "after") {
              anchor.blk.absEndLine = Math.max(anchor.blk.absEndLine, anchor.candStart + acceptedLastLine);
              anchor.blk.endTime = Math.max(anchor.blk.endTime, added[added.length - 1].endTime);
            } else {
              anchor.blk.absStartLine = Math.min(anchor.blk.absStartLine, anchor.candStart + acceptedFirstLine);
              anchor.blk.startTime = Math.min(anchor.blk.startTime, added[0].startTime);
            }
            rawSegments.push({
              trackName: anchor.blk.song.trackName,
              artistName: anchor.blk.song.artistName,
              source: anchor.blk.song.source,
              startTime: added[0].startTime,
              endTime: added[added.length - 1].endTime,
              lineCount: added.length,
              isGenderSwapped: anchor.blk.isGenderSwapped
            });
            extendedAny = true;
          }
        }
        if (extendedAny) break;
      }
      if (!extendedAny) break;
    }
  }
  if (committedBlocks.length > 0) {
    const matchedSongMap = /* @__PURE__ */ new Map();
    for (const blk of committedBlocks) {
      const prev = matchedSongMap.get(blk.song.key);
      if (!prev) {
        matchedSongMap.set(blk.song.key, { song: blk.song, isGenderSwapped: blk.isGenderSwapped });
      } else {
        prev.isGenderSwapped = prev.isGenderSwapped || blk.isGenderSwapped;
      }
    }
    const hookRuns = buildUnconsumedRuns(null, 2.2, 4, 0.9, 14);
    for (const run of hookRuns) {
      const runLen = run.end - run.start + 1;
      if (runLen < 4 || runLen > 12) continue;
      const runWords = acousticWords.slice(run.start, run.end + 1);
      const runText = runWords.map((w) => w.text).join(" ");
      let bestHook = null;
      for (const { song, isGenderSwapped } of matchedSongMap.values()) {
        for (const ol of song.officialLines) {
          const fullWords = tokenizeLyricWords(ol.text);
          if (fullWords.length < 4) continue;
          const candVariants = [];
          const pushVar = (txt) => {
            const clean = String(txt || "").replace(/[,;]+$/, "").trim();
            if (clean && !candVariants.includes(clean)) candVariants.push(clean);
          };
          if (fullWords.length <= 12 && Math.abs(fullWords.length - runLen) <= 2) {
            pushVar(ol.text);
          } else if (fullWords.length > runLen + 1 && runLen >= 4 && runLen <= 8) {
            pushVar(fullWords.slice(0, runLen).join(" "));
          }
          if (fullWords.length > 7) {
            const splitRanges = computeSemanticSplitRanges(fullWords.map((w) => ({ text: w })), 7);
            for (const [a, b] of splitRanges) {
              if (b - a >= 3 && Math.abs(b - a - runLen) <= 2) {
                pushVar(fullWords.slice(a, b).join(" "));
              }
            }
          }
          for (const candText of candVariants) {
            const candWords = tokenizeLyricWords(candText);
            const quickMetrics = computeLyricMatchMetrics(runText, candText);
            const minUniF1 = isCustomLyricsPool && !isCloudAsr ? 0.48 : 0.55;
            if (quickMetrics.sharedBigramCount < 2 || quickMetrics.unigramF1 < minUniF1) continue;
            const subRes = alignOfficialSliceToAcoustic(
              [{ startTime: null, text: candText }],
              runWords,
              defaultRole,
              {
                minMatchRatio: isCustomLyricsPool && !isCloudAsr ? 0.52 : 0.65,
                inheritedGenderSwap: isGenderSwapped,
                isLocalSlice: true
              }
            );
            if (!subRes || subRes.lines.length !== 1) continue;
            const cov = subRes.matchedCount / Math.max(candWords.length, runLen);
            const minCov = isCustomLyricsPool && !isCloudAsr ? 0.54 : 0.75;
            if (cov < minCov) continue;
            const score = quickMetrics.bigramF1 * 2 + quickMetrics.unigramF1 + cov;
            if (!bestHook || score > bestHook.score) {
              bestHook = {
                song,
                isGenderSwapped,
                lines: subRes.lines,
                consumedGlobalIndices: subRes.consumedGlobalIndices,
                score
              };
            }
          }
        }
      }
      if (bestHook) {
        const line = bestHook.lines[0];
        const overlaps = alignedLines.some(
          (al) => Math.min(al.endTime, line.endTime) - Math.max(al.startTime, line.startTime) > 0.2
        );
        if (!overlaps) {
          alignedLines.push(line);
          markBlockConsumed(bestHook.consumedGlobalIndices, [line]);
          if (bestHook.song) {
            rawSegments.push({
              trackName: bestHook.song.trackName,
              artistName: bestHook.song.artistName,
              source: bestHook.song.source,
              startTime: line.startTime,
              endTime: line.endTime,
              lineCount: 1,
              isGenderSwapped: bestHook.isGenderSwapped
            });
          }
        }
      }
    }
  }
  let consumedWordCount = 0;
  for (let a = 0; a < N; a++) {
    if (consumedMask[a]) consumedWordCount++;
  }
  if (alignedLines.length === 0) {
    return {
      lines: whisperLines,
      matchedLines: [],
      segments: [],
      consumedWordCount: 0,
      totalWordCount: N,
      consumedMask
    };
  }
  rawSegments.sort((a, b) => a.startTime - b.startTime);
  const mergedSegments = [];
  for (const seg of rawSegments) {
    const prev = mergedSegments[mergedSegments.length - 1];
    if (prev && normalizeVi(prev.trackName) === normalizeVi(seg.trackName) && seg.startTime - prev.endTime <= 10) {
      prev.endTime = Math.max(prev.endTime, seg.endTime);
      prev.lineCount += seg.lineCount;
      prev.isGenderSwapped = prev.isGenderSwapped || seg.isGenderSwapped;
    } else {
      mergedSegments.push({ ...seg });
    }
  }
  if (markSongStartSignal && mergedSegments.length > 0) {
    const chronoOfficial = [...alignedLines].sort((a, b) => a.startTime - b.startTime);
    for (const seg of mergedSegments) {
      if (seg.lineCount < 2) continue;
      const openIdx = chronoOfficial.findIndex((l) => Math.abs(l.startTime - seg.startTime) < 0.05);
      if (openIdx < 0) continue;
      const opening = chronoOfficial[openIdx];
      const prevLine = openIdx > 0 ? chronoOfficial[openIdx - 1] : null;
      const hasRealIntro = prevLine === null && opening.startTime >= 3;
      const hasRealBreak = prevLine !== null && opening.startTime - prevLine.endTime >= 5.5;
      if (hasRealIntro || hasRealBreak) {
        opening.forceSignal = true;
      }
    }
  }
  const officialSnapshot = [...alignedLines].sort((a, b) => a.startTime - b.startTime).map((l, idx) => ({ ...l, lineIndex: idx + 1, syllables: l.syllables.map((s) => ({ ...s })) }));
  const matchedRangeStart = officialSnapshot.reduce((mn, l) => Math.min(mn, l.startTime), Infinity);
  const matchedRangeEnd = officialSnapshot.reduce((mx, l) => Math.max(mx, l.endTime), 0);
  const isMashupDjStutterOrDropChop = (sub, runTotalWords) => {
    const norms = sub.map((w) => normalizeVi(w.text)).filter(Boolean);
    if (norms.length === 0) return true;
    if (hasConsecutiveWordStutter(norms)) return true;
    const uniq = new Set(norms);
    if (norms.length <= 7 && uniq.size / norms.length <= 0.58) return true;
    if (norms.length >= 4 && norms.length <= 9) {
      const seenBigrams = /* @__PURE__ */ new Set();
      for (let k = 1; k < norms.length; k++) {
        const bg = `${norms[k - 1]} ${norms[k]}`;
        if (seenBigrams.has(bg)) return true;
        seenBigrams.add(bg);
      }
    }
    const st = sub[0].startTime;
    const et = sub[sub.length - 1].endTime;
    const { prevLine, nextLine } = findNearestBoundingLines(officialSnapshot, st, et);
    if (hasDjTailEcho(uniq, prevLine, st, norms.length)) return true;
    if (nextLine && norms.length <= 8 && nextLine.startTime - et <= 3) {
      const nextHead = tokenizeLyricWords(nextLine.text).slice(0, 5);
      let leadHits = 0;
      for (const u of uniq) {
        if (nextHead.some((nh) => viSyllableSim(u, nh) >= 0.68)) {
          leadHits++;
        }
      }
      if (leadHits / Math.max(1, uniq.size) >= 0.5) return true;
    }
    if (isIsolatedShortVocalChop(norms.length, runTotalWords, prevLine, nextLine, st, et, false)) {
      return true;
    }
    return false;
  };
  const flushExtraRun = (startIdx, endIdx) => {
    const slice = acousticWords.slice(startIdx, endIdx + 1);
    const strictSingleCustom = isCustomLyricsPool && !isMultiSongCustom && !isCloudAsr;
    const minExtraWords = strictSingleCustom ? 10 : 4;
    const minExtraDur = strictSingleCustom ? 3.2 : 1.05;
    if (slice.length < minExtraWords) return;
    const runDur = slice[slice.length - 1].endTime - slice[0].startTime;
    if (runDur < minExtraDur) return;
    if (looksLikePureDjStutter(slice)) return;
    if (isCustomLyricsPool) {
      const allNorms = slice.map((w) => normalizeVi(w.text)).filter(Boolean);
      const uniqRatio = new Set(allNorms).size / Math.max(1, allNorms.length);
      if (uniqRatio < (isCloudAsr ? 0.52 : 0.62)) return;
    }
    const joined = slice.map((w) => w.text).join(" ");
    if (WHISPER_HALLUCINATION_RE.test(joined)) return;
    if (slice[slice.length - 1].endTime < matchedRangeStart - 25) return;
    if (slice[0].startTime > matchedRangeEnd + 35) return;
    if (slice.length <= 14) {
      const runSt = slice[0].startTime;
      const runEt = slice[slice.length - 1].endTime;
      const { prevLine, nextLine } = findNearestBoundingLines(officialSnapshot, runSt, runEt);
      const prevGap = prevLine ? runSt - prevLine.endTime : 999;
      const nextGap = nextLine ? nextLine.startTime - runEt : 999;
      if (prevGap >= 6 && nextGap >= 6) {
        const norms = slice.map((w) => normalizeVi(w.text)).filter(Boolean);
        const wordFreq = /* @__PURE__ */ new Map();
        const bigramFreq = /* @__PURE__ */ new Map();
        let maxWordFreq = 0;
        let maxBigramFreq = 0;
        for (let k = 0; k < norms.length; k++) {
          const c = (wordFreq.get(norms[k]) || 0) + 1;
          wordFreq.set(norms[k], c);
          if (c > maxWordFreq) maxWordFreq = c;
          if (k > 0) {
            const bg = `${norms[k - 1]} ${norms[k]}`;
            const bc = (bigramFreq.get(bg) || 0) + 1;
            bigramFreq.set(bg, bc);
            if (bc > maxBigramFreq) maxBigramFreq = bc;
          }
        }
        const uniqRatio = wordFreq.size / Math.max(1, norms.length);
        if (uniqRatio <= 0.62 || maxWordFreq >= 3 || maxBigramFreq >= 2) {
          return;
        }
      }
    }
    const subLines = splitAcousticRunIntoSubLines(slice, 0.85, 7);
    for (const sub of subLines) {
      if (sub.length < 2 || looksLikePureDjStutter(sub)) continue;
      if (isWhisperHyphenOrVocalizationGibberish(sub)) continue;
      if (isMashupDjStutterOrDropChop(sub, slice.length)) continue;
      const st = sub[0].startTime;
      const et = sub[sub.length - 1].endTime;
      const subDur = Math.max(0.1, et - st);
      const overlaps = alignedLines.some((al) => {
        const ov = Math.min(al.endTime, et) - Math.max(al.startTime, st);
        return ov > 0.15 || ov / subDur > 0.25;
      });
      if (overlaps) continue;
      const extraBuilt = buildAcousticSyllableLine(sub, defaultRole, alignedLines.length + 1);
      if (extraBuilt.syllables.length >= 2) {
        extraBuilt._isWhisperFallback = true;
        if (isCloudAsr) extraBuilt._fromCloudAsr = true;
        alignedLines.push(extraBuilt);
      }
    }
  };
  let runStart = -1;
  if (includeUnmatchedFallback) {
    for (let a = 0; a < N; a++) {
      if (!consumedMask[a]) {
        if (runStart === -1) {
          runStart = a;
        } else if (acousticWords[a].startTime - acousticWords[a - 1].endTime >= 3) {
          flushExtraRun(runStart, a - 1);
          runStart = a;
        }
      } else if (runStart !== -1) {
        flushExtraRun(runStart, a - 1);
        runStart = -1;
      }
    }
    if (runStart !== -1) {
      flushExtraRun(runStart, N - 1);
    }
  }
  alignedLines.sort((a, b) => a.startTime - b.startTime);
  alignedLines.forEach((l, idx) => {
    l.lineIndex = idx + 1;
  });
  return {
    lines: alignedLines,
    matchedLines: officialSnapshot,
    segments: mergedSegments,
    consumedWordCount,
    totalWordCount: N,
    consumedMask
  };
}

// server/brain/mashup/timelineMerger.mjs
function stripDjStutterFromAcousticSpan(words) {
  if (!Array.isArray(words) || words.length === 0) return { words: [], hadStutter: false };
  const norms = words.map((w) => normalizeVi(w.text));
  const out = [];
  let hadStutter = false;
  let i = 0;
  while (i < words.length) {
    let j = i + 1;
    while (j < words.length && norms[j] && norms[j] === norms[i]) {
      j++;
    }
    const runLen = j - i;
    if (runLen >= 3) {
      hadStutter = true;
      out.push(words[i]);
      i = j;
    } else {
      out.push(words[i]);
      i++;
    }
  }
  return { words: out, hadStutter };
}
function fuseWordSequenceWithAsr(offWords, asrSpanWords, hadStutter, boundaryCtx = null) {
  const M = offWords.length;
  const K = asrSpanWords.length;
  if (M === 0 || K === 0) return null;
  const dp = Array.from({ length: M + 1 }, () => new Float32Array(K + 1));
  const bt = Array.from({ length: M + 1 }, () => new Uint8Array(K + 1));
  for (let i2 = 1; i2 <= M; i2++) {
    dp[i2][0] = i2 * -0.55;
    bt[i2][0] = 2;
  }
  for (let j2 = 1; j2 <= K; j2++) {
    dp[0][j2] = j2 * -0.55;
    bt[0][j2] = 3;
  }
  for (let i2 = 1; i2 <= M; i2++) {
    for (let j2 = 1; j2 <= K; j2++) {
      const o = offWords[i2 - 1];
      const a = asrSpanWords[j2 - 1].text;
      const sim = wordSimilarity(o, a);
      const subScore = sim >= 0.72 ? sim * 2.2 : sim >= 0.55 ? 0.5 : -0.35;
      const d = dp[i2 - 1][j2 - 1] + subScore;
      const u = dp[i2 - 1][j2] - 0.55;
      const l = dp[i2][j2 - 1] - 0.55;
      if (d >= u && d >= l) {
        dp[i2][j2] = d;
        bt[i2][j2] = 1;
      } else if (u >= l) {
        dp[i2][j2] = u;
        bt[i2][j2] = 2;
      } else {
        dp[i2][j2] = l;
        bt[i2][j2] = 3;
      }
    }
  }
  const ops = [];
  let i = M;
  let j = K;
  while (i > 0 || j > 0) {
    const dir = bt[i][j];
    if (i > 0 && j > 0 && dir === 1) {
      ops.push({ type: "sub", oi: i - 1, aj: j - 1 });
      i--;
      j--;
    } else if (i > 0 && (j === 0 || dir === 2)) {
      ops.push({ type: "delOff", oi: i - 1, aj: -1 });
      i--;
    } else {
      ops.push({ type: "insAsr", oi: -1, aj: j - 1 });
      j--;
    }
  }
  ops.reverse();
  const firstMatchedOpIdx = (() => {
    for (let k = 0; k < ops.length; k++) {
      if (ops[k].type === "sub" && wordSimilarity(offWords[ops[k].oi], asrSpanWords[ops[k].aj].text) >= 0.65) {
        return k;
      }
    }
    return ops.length;
  })();
  const lastMatchedOpIdx = (() => {
    for (let k = ops.length - 1; k >= 0; k--) {
      if (ops[k].type === "sub" && wordSimilarity(offWords[ops[k].oi], asrSpanWords[ops[k].aj].text) >= 0.65) {
        return k;
      }
    }
    return -1;
  })();
  const offFirstNorm = normalizeVi(offWords[0] || "");
  const offLastNorm = normalizeVi(offWords[M - 1] || "");
  const prevLastNorm = boundaryCtx?.prevLastNorm || "";
  const prevEndTime = Number.isFinite(boundaryCtx?.prevEndTime) ? boundaryCtx.prevEndTime : -Infinity;
  const nextFirstNorm = boundaryCtx?.nextFirstNorm || "";
  const nextStartTime = Number.isFinite(boundaryCtx?.nextStartTime) ? boundaryCtx.nextStartTime : Infinity;
  const opMatchedSub = ops.map((op) => {
    if (op.type !== "sub") return false;
    const oTok = offWords[op.oi];
    const aClean = cleanAcousticToken(asrSpanWords[op.aj].text) || asrSpanWords[op.aj].text;
    const oNorm = normalizeVi(oTok);
    const aNorm = normalizeVi(aClean);
    const isPronounOrRoleSwap = oNorm === "anh" && aNorm === "em" || oNorm === "em" && aNorm === "anh" || oNorm === "nang" && aNorm === "chang" || oNorm === "chang" && aNorm === "nang";
    return !isPronounOrRoleSwap && wordSimilarity(oTok, aClean) >= 0.68;
  });
  const offHasConsecutiveDup = (normW) => {
    for (let m = 1; m < M; m++) {
      if (normalizeVi(offWords[m]) === normW && normalizeVi(offWords[m - 1]) === normW) return true;
    }
    return false;
  };
  const fused = [];
  const fusedTimings = [];
  let changedCount = 0;
  let matchedCount = 0;
  for (let opIdx = 0; opIdx < ops.length; opIdx++) {
    const op = ops[opIdx];
    if (op.type === "sub") {
      const oTok = offWords[op.oi];
      const aObj = asrSpanWords[op.aj];
      const aClean = cleanAcousticToken(aObj.text) || aObj.text;
      if (opMatchedSub[opIdx]) {
        fused.push(oTok);
        fusedTimings.push(aObj);
        matchedCount++;
      } else {
        const repRaw = matchCapitalization(oTok, aClean);
        const rep = fused.length === 0 ? repRaw : normalizeMidSentenceCase(repRaw, fused[fused.length - 1]);
        const repNorm = normalizeVi(rep);
        const prevNorm = fused.length > 0 ? normalizeVi(fused[fused.length - 1]) : "";
        if (repNorm && repNorm === prevNorm && CONSECUTIVE_PRONOUN_STUTTERS.has(repNorm) && !offHasConsecutiveDup(repNorm)) {
          changedCount++;
          continue;
        }
        fused.push(rep);
        fusedTimings.push(aObj);
        if (exactLowerToken(rep) !== exactLowerToken(oTok)) changedCount++;
      }
    } else if (op.type === "insAsr") {
      const aObj = asrSpanWords[op.aj];
      const aClean = cleanAcousticToken(aObj.text);
      if (aClean && !isGarbledWhisperToken(aClean) && !VOCALIZATION_FILLER_EXACT.has(exactLowerToken(aClean))) {
        const aNorm = normalizeVi(aClean);
        const isTrailingBleed = opIdx > lastMatchedOpIdx && nextFirstNorm && aNorm === nextFirstNorm && offLastNorm !== nextFirstNorm && nextStartTime - aObj.endTime < 0.55;
        const isLeadingBleed = opIdx < firstMatchedOpIdx && prevLastNorm && aNorm === prevLastNorm && offFirstNorm !== prevLastNorm && aObj.startTime - prevEndTime < 0.55;
        if (isTrailingBleed || isLeadingBleed) {
          continue;
        }
        const prevNorm = fused.length > 0 ? normalizeVi(fused[fused.length - 1]) : "";
        if (aNorm && aNorm === prevNorm && !offHasConsecutiveDup(aNorm)) {
          continue;
        }
        const insTok = fused.length === 0 ? aClean : normalizeMidSentenceCase(aClean, fused[fused.length - 1]);
        fused.push(insTok);
        fusedTimings.push(aObj);
        changedCount++;
      }
    } else if (op.type === "delOff") {
      if (hadStutter && opIdx > lastMatchedOpIdx) {
        changedCount++;
        continue;
      }
      if (K >= 2 && K < M && opIdx > lastMatchedOpIdx && M - K >= 2) {
        changedCount++;
        continue;
      }
      const prevWasMatch = opIdx > 0 && opMatchedSub[opIdx - 1];
      const nextWasMatch = opIdx + 1 < ops.length && opMatchedSub[opIdx + 1];
      if (prevWasMatch && nextWasMatch) {
        fused.push(offWords[op.oi]);
        fusedTimings.push(null);
      } else {
        changedCount++;
      }
    }
  }
  if (fused.length === 0) return null;
  fused[0] = capitalizeFirstChar(fused[0]);
  return {
    words: fused,
    timings: fusedTimings,
    text: fused.join(" "),
    changedCount,
    matchedCount
  };
}
function fuseAlignedLinesWithAsrEvidence(lines, asrWords, options = {}) {
  if (!Array.isArray(lines) || lines.length === 0 || !Array.isArray(asrWords) || asrWords.length === 0) {
    return { lines: lines || [], altCount: 0, directAppliedCount: 0, gapRecoveredCount: 0 };
  }
  const allowCustomFuse = Boolean(options.smartFuseCustomLyrics);
  const isCloudAsr = Boolean(options.isCloudAsr);
  if (options.isCustomLyrics && (!allowCustomFuse || !isCloudAsr)) {
    return { lines, altCount: 0, directAppliedCount: 0, gapRecoveredCount: 0 };
  }
  const applyDirectlyWithoutCtc = Boolean(options.applyDirectlyWithoutCtc);
  const vocalActivity = options.vocalActivity || null;
  const defaultRole = lines[0]?.role || asrWords[0]?.role || "Nam";
  let altCount = 0;
  let directAppliedCount = 0;
  let gapRecoveredCount = 0;
  const sortedLineOrder = lines.map((l, origIdx) => {
    const toks = tokenizeLyricWords(l?.text || "");
    return {
      origIdx,
      startTime: Number(l?.startTime) || 0,
      endTime: Number(l?.endTime) || 0,
      firstNorm: normalizeVi(toks[0] || ""),
      lastNorm: normalizeVi(toks[toks.length - 1] || "")
    };
  }).sort((a, b) => a.startTime - b.startTime || a.origIdx - b.origIdx);
  const neighborCtxByOrigIdx = /* @__PURE__ */ new Map();
  for (let si = 0; si < sortedLineOrder.length; si++) {
    const curMeta = sortedLineOrder[si];
    const prevMeta = si > 0 ? sortedLineOrder[si - 1] : null;
    const nextMeta = si + 1 < sortedLineOrder.length ? sortedLineOrder[si + 1] : null;
    neighborCtxByOrigIdx.set(curMeta.origIdx, {
      prevLastNorm: prevMeta?.lastNorm || "",
      prevEndTime: prevMeta ? prevMeta.endTime : -Infinity,
      nextFirstNorm: nextMeta?.firstNorm || "",
      nextStartTime: nextMeta ? nextMeta.startTime : Infinity
    });
  }
  const assignedAsrByOrigIdx = /* @__PURE__ */ new Map();
  for (const w of asrWords) {
    const mid = 0.5 * (w.startTime + w.endTime);
    const wNorm = normalizeVi(cleanAcousticToken(w.text) || w.text);
    const cands = [];
    for (let si = 0; si < sortedLineOrder.length; si++) {
      const m = sortedLineOrder[si];
      if (mid >= m.startTime - 0.14 && mid <= m.endTime + 0.14) {
        cands.push(si);
      }
    }
    if (cands.length === 0) continue;
    let chosenSi = cands[0];
    if (cands.length > 1) {
      let bestScore = -Infinity;
      for (const si of cands) {
        const m = sortedLineOrder[si];
        const insideDist = mid < m.startTime ? m.startTime - mid : mid > m.endTime ? mid - m.endTime : 0;
        let score = -insideDist * 10;
        if (wNorm) {
          const isNearStart = Math.abs(mid - m.startTime) <= 0.35;
          const isNearEnd = Math.abs(mid - m.endTime) <= 0.35;
          if (isNearStart && m.firstNorm === wNorm) score += 2.5;
          if (isNearEnd && m.lastNorm === wNorm) score += 2.5;
        }
        if (score > bestScore) {
          bestScore = score;
          chosenSi = si;
        }
      }
    }
    const targetOrigIdx = sortedLineOrder[chosenSi].origIdx;
    let bucket = assignedAsrByOrigIdx.get(targetOrigIdx);
    if (!bucket) {
      bucket = [];
      assignedAsrByOrigIdx.set(targetOrigIdx, bucket);
    }
    bucket.push(w);
  }
  const outLines = lines.map((rawLine, origIdx) => {
    const ln = {
      ...rawLine,
      syllables: Array.isArray(rawLine.syllables) ? rawLine.syllables.map((s) => ({ ...s })) : []
    };
    if (ln._isWhisperFallback || ln._fromCloudAsr || ln._fromCloudAsrGap) {
      return ln;
    }
    const rawSpan = assignedAsrByOrigIdx.get(origIdx) || [];
    const cleanRaw = rawSpan.filter((w) => {
      const c = cleanAcousticToken(w.text);
      return Boolean(c && !isGarbledWhisperToken(c));
    });
    if (cleanRaw.length < 2) return ln;
    const roleCounts = /* @__PURE__ */ new Map();
    for (const w of cleanRaw) {
      if (w.role === "Nam" || w.role === "Nữ" || w.role === "Song ca") {
        roleCounts.set(w.role, (roleCounts.get(w.role) || 0) + 1);
      }
    }
    let majorityRole = "";
    let bestRoleCnt = 0;
    for (const [r, cnt] of roleCounts.entries()) {
      if (cnt > bestRoleCnt) {
        bestRoleCnt = cnt;
        majorityRole = r;
      }
    }
    const hasConfidentRole = Boolean(isCloudAsr && majorityRole && bestRoleCnt / cleanRaw.length >= 0.65);
    const { words: dedupSpan, hadStutter } = stripDjStutterFromAcousticSpan(cleanRaw);
    if (dedupSpan.length < 2) return ln;
    if (isWhisperHyphenOrVocalizationGibberish(dedupSpan)) return ln;
    const spanText = dedupSpan.map((w) => w.text).join(" ");
    if (WHISPER_HALLUCINATION_RE.test(spanText)) return ln;
    const confVals = dedupSpan.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
    const avgAsrConf = confVals.length > 0 ? confVals.reduce((a, b) => a + b, 0) / confVals.length : isCloudAsr ? 0.8 : 0.62;
    const offWords = tokenizeLyricWords(ln.text);
    if (offWords.length === 0) return ln;
    const bCtx = neighborCtxByOrigIdx.get(origIdx) || null;
    const fused = fuseWordSequenceWithAsr(offWords, dedupSpan, hadStutter, bCtx);
    if (!fused || fused.words.length < 2 || fused.words.length > Math.max(10, offWords.length + 4)) {
      if (hasConfidentRole) ln.role = majorityRole;
      return ln;
    }
    const offExactStr = offWords.map((w) => exactLowerToken(w)).filter(Boolean).join(" ");
    const fusedExactStr = fused.words.map((w) => exactLowerToken(w)).filter(Boolean).join(" ");
    if (fused.changedCount === 0 || offExactStr === fusedExactStr) {
      if (hasConfidentRole) ln.role = majorityRole;
      return ln;
    }
    const matchRatio = fused.matchedCount / Math.max(1, Math.min(offWords.length, dedupSpan.length));
    const offMatchRatio = fused.matchedCount / Math.max(1, offWords.length);
    const isCoherentSurgicalFuse = matchRatio >= 0.5 && offMatchRatio >= 0.45 && fused.changedCount <= Math.max(2, Math.floor(offWords.length * 0.45));
    let chosenWords = fused.words;
    let chosenTimings = fused.timings;
    let chosenText = fused.text;
    let isPureAsrReplace = false;
    if (!isCoherentSurgicalFuse) {
      if (!isCloudAsr || avgAsrConf < 0.68) {
        if (hasConfidentRole) ln.role = majorityRole;
        return ln;
      }
      const pureWords = [];
      const pureTimings = [];
      for (let wi = 0; wi < dedupSpan.length; wi++) {
        const wObj = dedupSpan[wi];
        const wClean = cleanAcousticToken(wObj.text);
        if (!wClean || VOCALIZATION_FILLER_EXACT.has(exactLowerToken(wClean))) continue;
        const wNorm = normalizeVi(wClean);
        if (wi === 0 && bCtx?.prevLastNorm && wNorm === bCtx.prevLastNorm && wObj.startTime - bCtx.prevEndTime < 0.4) continue;
        if (wi === dedupSpan.length - 1 && bCtx?.nextFirstNorm && wNorm === bCtx.nextFirstNorm && bCtx.nextStartTime - wObj.endTime < 0.4) continue;
        if (pureWords.length > 0 && wNorm === normalizeVi(pureWords[pureWords.length - 1]) && CONSECUTIVE_PRONOUN_STUTTERS.has(wNorm)) continue;
        const disp = pureWords.length === 0 ? capitalizeFirstChar(wClean) : normalizeMidSentenceCase(wClean, pureWords[pureWords.length - 1]);
        pureWords.push(disp);
        pureTimings.push(wObj);
      }
      if (pureWords.length < 2 || pureWords.length > Math.max(10, offWords.length + 4)) {
        if (hasConfidentRole) ln.role = majorityRole;
        return ln;
      }
      chosenWords = pureWords;
      chosenTimings = pureTimings;
      chosenText = pureWords.join(" ");
      isPureAsrReplace = true;
    }
    if (applyDirectlyWithoutCtc && isCloudAsr && (avgAsrConf >= 0.78 || hadStutter) && (!isPureAsrReplace || avgAsrConf >= 0.84)) {
      const spanStart = dedupSpan[0].startTime;
      const spanEnd = Math.max(spanStart + 0.25, dedupSpan[dedupSpan.length - 1].endTime);
      const step = (spanEnd - spanStart) / chosenWords.length;
      const newSylls = chosenWords.map((txt, idx) => {
        const tObj = chosenTimings[idx];
        const st = tObj ? tObj.startTime : spanStart + idx * step;
        const et = tObj ? Math.max(st + 0.05, tObj.endTime) : Math.max(st + 0.05, spanStart + (idx + 1) * step);
        return {
          text: txt,
          startTime: Number(st.toFixed(3)),
          endTime: Number(et.toFixed(3)),
          durationCs: Math.max(5, Math.round((et - st) * 100))
        };
      });
      ln.text = chosenText;
      ln.syllables = newSylls;
      ln.startTime = newSylls[0].startTime;
      ln.endTime = newSylls[newSylls.length - 1].endTime;
      if (hasConfidentRole) ln.role = majorityRole;
      ln._asrFusedApplied = true;
      directAppliedCount++;
      return ln;
    }
    ln._asrAltText = chosenText;
    ln._asrAltConfidence = Number(avgAsrConf.toFixed(3));
    ln._asrIsCloud = isCloudAsr;
    ln._asrIsCustom = Boolean(options.isCustomLyrics);
    if (isPureAsrReplace) {
      ln._asrAltIsPureReplace = true;
    }
    if (hasConfidentRole) {
      ln._asrAltRole = majorityRole;
      ln.role = majorityRole;
    }
    altCount++;
    return ln;
  });
  if (isCloudAsr && outLines.length > 0) {
    const minGapWords = isCloudAsr ? 3 : 4;
    const minGapDur = isCloudAsr ? 0.75 : 0.9;
    const minGapConf = isCloudAsr ? 0.6 : 0.68;
    const minGapActive = isCloudAsr ? 0.4 : 0.48;
    const sortedRef = [...outLines].sort((a, b) => a.startTime - b.startTime);
    const rangeStart = Math.max(0, sortedRef[0].startTime - 15);
    const rangeEnd = sortedRef[sortedRef.length - 1].endTime + 18;
    const isCoveredByLine = (w) => {
      const mid = 0.5 * (w.startTime + w.endTime);
      return sortedRef.some((ln) => mid >= ln.startTime - 0.14 && mid <= ln.endTime + 0.14);
    };
    const uncoveredRuns = [];
    let cur = [];
    const flushRun = () => {
      if (cur.length >= minGapWords) uncoveredRuns.push(cur);
      cur = [];
    };
    for (const w of asrWords) {
      if (isCoveredByLine(w)) {
        flushRun();
        continue;
      }
      if (cur.length > 0 && w.startTime - cur[cur.length - 1].endTime >= 1.15) {
        flushRun();
      }
      cur.push(w);
    }
    flushRun();
    for (const run of uncoveredRuns) {
      const { words: cleanRun } = stripDjStutterFromAcousticSpan(run);
      if (cleanRun.length < minGapWords) continue;
      const runStartT = cleanRun[0].startTime;
      const runEndT = cleanRun[cleanRun.length - 1].endTime;
      const isFarOutsideSong = runEndT < rangeStart || runStartT > rangeEnd;
      if (isFarOutsideSong && (cleanRun.length < 10 || runEndT - runStartT < 3)) {
        continue;
      }
      const subLines = splitAcousticRunIntoSubLines(cleanRun, 0.85, 7);
      const effMinConf = isFarOutsideSong ? Math.max(minGapConf, 0.65) : minGapConf;
      const effMinActive = isFarOutsideSong ? Math.max(minGapActive, 0.45) : minGapActive;
      for (const sub of subLines) {
        if (sub.length < minGapWords) continue;
        if (looksLikePureDjStutter(sub) || isWhisperHyphenOrVocalizationGibberish(sub)) continue;
        const txt = sub.map((w) => w.text).join(" ");
        if (WHISPER_HALLUCINATION_RE.test(txt)) continue;
        const st = sub[0].startTime;
        const et = sub[sub.length - 1].endTime;
        if (et - st < minGapDur) continue;
        const confs = sub.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
        const avgC = confs.length > 0 ? confs.reduce((a, b) => a + b, 0) / confs.length : isCloudAsr ? 0.78 : 0.7;
        if (avgC < effMinConf) continue;
        if (vocalActivity && vocalActivity.getActiveRatio(st, et) < effMinActive) continue;
        const overlapsAny = outLines.some((ln) => Math.min(ln.endTime, et) - Math.max(ln.startTime, st) > 0.15);
        if (overlapsAny) continue;
        const built = buildAcousticSyllableLine(sub, defaultRole, outLines.length + 1);
        built._fromCloudAsrGap = true;
        outLines.push(built);
        gapRecoveredCount++;
      }
    }
  }
  outLines.sort((a, b) => a.startTime - b.startTime);
  outLines.forEach((l, idx) => {
    l.lineIndex = idx + 1;
  });
  return { lines: outLines, altCount, directAppliedCount, gapRecoveredCount };
}
function findUncoveredVocalHoles(vocalActivity, alignedLines, opts = {}) {
  if (!vocalActivity || vocalActivity.activeFlags.length === 0) return [];
  const minHoleSec = opts.minHoleSec ?? 1.25;
  const minActiveSec = opts.minActiveSec ?? 0.95;
  const minActiveRatio = opts.minActiveRatio ?? 0.55;
  const mergeGapSec = opts.mergeGapSec ?? 0.55;
  const { activeFlags, frameSec, durationSec } = vocalActivity;
  const covered = new Uint8Array(activeFlags.length);
  for (const line of alignedLines) {
    const lo = Math.max(0, Math.floor((line.startTime - 0.12) / frameSec));
    const hi = Math.min(activeFlags.length - 1, Math.ceil((line.endTime + 0.12) / frameSec));
    for (let i = lo; i <= hi; i++) covered[i] = 1;
  }
  const rawRuns = [];
  let s = -1;
  for (let i = 0; i < activeFlags.length; i++) {
    const uncoveredActive = activeFlags[i] === 1 && covered[i] === 0;
    if (uncoveredActive && s < 0) {
      s = i;
    } else if (!uncoveredActive && s >= 0) {
      rawRuns.push({ start: s * frameSec, end: i * frameSec });
      s = -1;
    }
  }
  if (s >= 0) {
    rawRuns.push({ start: s * frameSec, end: Math.min(durationSec, activeFlags.length * frameSec) });
  }
  if (rawRuns.length === 0) return [];
  const merged = [];
  for (const r of rawRuns) {
    const prev = merged[merged.length - 1];
    if (prev && r.start - prev.end <= mergeGapSec) {
      const hasLineBetween = alignedLines.some((l) => l.startTime >= prev.end - 0.05 && l.endTime <= r.start + 0.05);
      if (!hasLineBetween) {
        prev.end = r.end;
        continue;
      }
    }
    merged.push({ ...r });
  }
  const matchedStart = alignedLines.length > 0 ? Math.min(...alignedLines.map((l) => l.startTime)) : 0;
  const matchedEnd = alignedLines.length > 0 ? Math.max(...alignedLines.map((l) => l.endTime)) : durationSec;
  const holes = [];
  for (const seg of merged) {
    const dur = seg.end - seg.start;
    if (dur < minHoleSec) continue;
    const activeSec = vocalActivity.getActiveSeconds(seg.start, seg.end);
    const activeRatio = vocalActivity.getActiveRatio(seg.start, seg.end);
    if (activeSec < minActiveSec || activeRatio < minActiveRatio) continue;
    if (alignedLines.length > 0 && dur < 1.8 && (seg.end < matchedStart - 8 || seg.start > matchedEnd + 8)) {
      continue;
    }
    holes.push({
      start: Number(seg.start.toFixed(3)),
      end: Number(seg.end.toFixed(3)),
      duration: Number(dur.toFixed(3)),
      activeSec: Number(activeSec.toFixed(3)),
      activeRatio: Number(activeRatio.toFixed(3))
    });
  }
  return holes;
}
function lineTextMatchRatio(a, b) {
  const ta = tokenizeLyricWords(a).map((w) => normalizeVi(w)).filter(Boolean);
  const tb = tokenizeLyricWords(b).map((w) => normalizeVi(w)).filter(Boolean);
  if (ta.length === 0 || tb.length === 0) return 0;
  const setB = new Set(tb);
  let hits = 0;
  for (const w of ta) if (setB.has(w)) hits++;
  return hits / Math.max(ta.length, tb.length);
}
function buildHoleRecoverySpecs(holes, alignedLines, candidatePool, defaultRole = "Nam") {
  if (holes.length === 0 || candidatePool.length === 0) return [];
  const catalog = prepareUniqueSongCatalog(candidatePool);
  if (catalog.length === 0) return [];
  const sortedAligned = [...alignedLines].sort((a, b) => a.startTime - b.startTime);
  const poolHotwords = buildWhisperHotwordsFromCandidates(candidatePool, 260);
  const specs = [];
  for (const hole of holes) {
    let prevLine = null;
    let nextLine = null;
    for (const al of sortedAligned) {
      if (al.endTime <= hole.start + 0.28) prevLine = al;
      else if (!nextLine && al.startTime >= hole.end - 0.28) nextLine = al;
    }
    const candidates = [];
    const seenCandKeys = /* @__PURE__ */ new Set();
    const usedLineNorms = /* @__PURE__ */ new Set();
    const addCand = (lines, source, trackName) => {
      const clean = lines.map((l) => l.trim()).filter(Boolean);
      if (clean.length === 0) return;
      if (clean.length === 1 && tokenizeLyricWords(clean[0]).length < 4) return;
      const key = clean.map((l) => normalizeVi(l)).join(" || ");
      if (!key || seenCandKeys.has(key)) return;
      seenCandKeys.add(key);
      for (const cl of clean) usedLineNorms.add(normalizeVi(cl));
      candidates.push({ lines: clean, source, trackName });
    };
    const lineMatchesEdge = (alignedText, officialText, side) => {
      if (lineTextMatchRatio(alignedText, officialText) >= 0.72) return true;
      const aNorm = normalizeVi(alignedText);
      const oNorm = normalizeVi(officialText);
      if (!aNorm || !oNorm || aNorm.split(" ").length < 3) return false;
      return side === "end" ? oNorm.endsWith(aNorm) : oNorm.startsWith(aNorm);
    };
    const isConsecutiveOfficialBoundary = Boolean(
      prevLine && nextLine && catalog.some((song) => {
        const ols = song.officialLines;
        for (let idx = 0; idx + 1 < ols.length; idx++) {
          if (lineMatchesEdge(prevLine.text, ols[idx].text, "end") && lineMatchesEdge(nextLine.text, ols[idx + 1].text, "start")) {
            return true;
          }
        }
        return false;
      })
    );
    if (isConsecutiveOfficialBoundary) {
      continue;
    }
    const neighborSongKeys = /* @__PURE__ */ new Set();
    if (nextLine) {
      for (const song of catalog) {
        const ols = song.officialLines;
        for (let idx = 0; idx < ols.length; idx++) {
          if (lineTextMatchRatio(nextLine.text, ols[idx].text) >= 0.72) {
            neighborSongKeys.add(song.key);
            if (idx >= 1) {
              addCand([ols[idx - 1].text], "before_next", song.trackName);
            }
            if (idx >= 2 && hole.duration >= 3.4) {
              addCand([ols[idx - 2].text, ols[idx - 1].text], "before_next", song.trackName);
              addCand([ols[idx - 2].text], "before_next", song.trackName);
            }
            if (idx >= 3 && hole.duration >= 5.2) {
              addCand([ols[idx - 3].text, ols[idx - 2].text, ols[idx - 1].text], "before_next", song.trackName);
            }
          }
        }
      }
    }
    if (prevLine) {
      for (const song of catalog) {
        const ols = song.officialLines;
        for (let idx = 0; idx < ols.length; idx++) {
          if (lineTextMatchRatio(prevLine.text, ols[idx].text) >= 0.72) {
            neighborSongKeys.add(song.key);
            if (idx + 1 < ols.length) {
              addCand([ols[idx + 1].text], "after_prev", song.trackName);
            }
            if (idx + 2 < ols.length && hole.duration >= 3.4) {
              addCand([ols[idx + 1].text, ols[idx + 2].text], "after_prev", song.trackName);
              addCand([ols[idx + 2].text], "after_prev", song.trackName);
            }
            if (idx + 3 < ols.length && hole.duration >= 5.2) {
              addCand([ols[idx + 1].text, ols[idx + 2].text, ols[idx + 3].text], "after_prev", song.trackName);
            }
            if (idx + 4 < ols.length && hole.duration >= 6.8) {
              addCand(
                [ols[idx + 1].text, ols[idx + 2].text, ols[idx + 3].text, ols[idx + 4].text],
                "after_prev",
                song.trackName
              );
            }
          }
        }
      }
    }
    const controls = [];
    const seenCtrl = /* @__PURE__ */ new Set();
    const tryAddControl = (txt) => {
      const n = normalizeVi(txt);
      const wc = tokenizeLyricWords(txt).length;
      if (!n || wc < 5 || wc > 12 || usedLineNorms.has(n) || seenCtrl.has(n)) return;
      seenCtrl.add(n);
      controls.push(txt);
    };
    for (const song of catalog) {
      if (neighborSongKeys.size > 0 && neighborSongKeys.has(song.key) && catalog.length > 1) continue;
      for (const ol of song.officialLines) {
        tryAddControl(ol.text);
        if (controls.length >= 3) break;
      }
      if (controls.length >= 3) break;
    }
    if (controls.length < 2) {
      for (const song of catalog) {
        for (let idx = song.officialLines.length - 1; idx >= 0; idx--) {
          tryAddControl(song.officialLines[idx].text);
          if (controls.length >= 3) break;
        }
        if (controls.length >= 3) break;
      }
    }
    const boundaryText = candidates.flatMap((c) => c.lines).join(" ");
    const holeHotwords = buildWhisperHotwordsFromText(`${boundaryText}
${poolHotwords}`, 300);
    specs.push({
      start: hole.start,
      end: hole.end,
      role: nextLine?.role || prevLine?.role || defaultRole,
      hotwords: holeHotwords,
      candidates: candidates.slice(0, 10),
      controls
    });
  }
  return specs;
}
function mergeHoleWordsIntoWhisperLines(baseWhisperLines, holeResults, defaultRole = "Nam") {
  const validHoles = holeResults.filter((h) => {
    if (!Array.isArray(h.words) || h.words.length < 2) return false;
    const asAcoustic = h.words.map((w, idx) => ({
      text: String(w.text || ""),
      startTime: Number(w.startTime),
      endTime: Number(w.endTime),
      role: defaultRole,
      globalIdx: idx
    }));
    return !isWhisperHyphenOrVocalizationGibberish(asAcoustic);
  });
  if (validHoles.length === 0) return baseWhisperLines;
  const baseWords = flattenWhisperToAcousticWords(baseWhisperLines, defaultRole);
  const kept = baseWords.filter((w) => {
    const mid = (w.startTime + w.endTime) * 0.5;
    return !validHoles.some((h) => mid >= h.start - 0.12 && mid <= h.end + 0.12);
  });
  const merged = kept.map((w) => ({
    text: w.text,
    startTime: w.startTime,
    endTime: w.endTime,
    role: w.role
  }));
  for (const h of validHoles) {
    for (const w of h.words) {
      const txt = String(w.text || "").trim();
      if (!txt) continue;
      merged.push({
        text: txt,
        startTime: Number(w.startTime),
        endTime: Number(Math.max(w.startTime + 0.06, w.endTime)),
        role: defaultRole
      });
    }
  }
  merged.sort((a, b) => a.startTime - b.startTime);
  const deduped = [];
  for (const w of merged) {
    const prev = deduped[deduped.length - 1];
    if (prev) {
      if (w.startTime < prev.startTime + 0.04) continue;
      if (prev.endTime > w.startTime) prev.endTime = w.startTime;
    }
    deduped.push(w);
  }
  const outLines = [];
  let cur = [];
  const flush = () => {
    if (cur.length === 0) return;
    const sylls = cur.map((w) => ({
      text: w.text,
      startTime: Number(w.startTime.toFixed(3)),
      endTime: Number(Math.max(w.startTime + 0.06, w.endTime).toFixed(3)),
      durationCs: Math.max(6, Math.round((Math.max(w.startTime + 0.06, w.endTime) - w.startTime) * 100))
    }));
    outLines.push({
      lineIndex: outLines.length + 1,
      role: cur[0].role || defaultRole,
      text: sylls.map((s) => s.text).join(" "),
      startTime: sylls[0].startTime,
      endTime: sylls[sylls.length - 1].endTime,
      syllables: sylls
    });
    cur = [];
  };
  for (const w of deduped) {
    if (cur.length > 0 && (w.startTime - cur[cur.length - 1].endTime >= 0.85 || cur.length >= 10 || w.endTime - cur[0].startTime >= 4.8)) {
      flush();
    }
    cur.push(w);
  }
  flush();
  return outLines;
}

// server/brain/routes/aiLyricsRoute.mjs
import { buildLearningPriors, learnFromCloudTeacherRun, runPass2SelfCorrection } from "./aiSelfLearning.mjs";
import { inferCloudAsrLanguageCode as inferCloudAsrLanguageCode3, resolveElevenLabsModel as resolveElevenLabsModel4, transcribeWithElevenLabsScribe as transcribeWithElevenLabsScribe3 } from "./parallelPipeline.mjs";
import fs76 from "fs";
import path85 from "path";
function registerAiLyricsRoute(router, ctx, runners) {
  const { formatOfflineAsrLabel, runWhisperAligner, runTargetedHoleWhisper, ensureDryVocalsForAi, runCtcPhraseSpotter, runAcousticRepeatMatcher, runCtcForcedAligner, resolveBeatAudioPath } = runners;
  router.post(["/api/ai/lyrics-align", "/api/ai/gemini-lyrics"], async (req, res) => {
    req.setTimeout(9e5);
    res.setTimeout(9e5);
    const {
      vocalsPath,
      videoTitle,
      fileName,
      songTitle,
      whisperModel,
      lyricSource = "auto",
      customLyricsText: rawCustomLyricsText = "",
      mashupTitlesText = "",
      enableForcedAlign = true,
      ktvLeadMs,
      ctcEngine,
      vocalEngine,
      enableDryVocal,
      enableCtcPhraseSpotter,
      useGeminiAudio,
      geminiMode,
      geminiApiKey,
      geminiModel,
      useElevenLabsScribe,
      elevenLabsApiKey,
      elevenLabsModel,
      cloudFastSkipCtc,
      smartFuseCustomLyrics,
      enableSelfCorrection,
      enableSelfLearning,
      enableCloudDistillation,
      prefetchId,
      jobId,
      isBatch = false
    } = req.body || {};
    const customLyricsText = sanitizeHomoglyphsAndUnicode(String(rawCustomLyricsText || ""));
    const effectiveIsBatch = Boolean(isBatch);
    const targetAudio = String(vocalsPath || "");
    if (!targetAudio || !fs76.existsSync(targetAudio)) {
      return res.status(400).json({ success: false, error: `Vocals audio not found: ${targetAudio}` });
    }
    const cfg = ctx.loadConfig();
    const selectedModel = String(whisperModel || cfg.whisperModel || "medium");
    const effectiveCtcEngine = ctcEngine || cfg.ctcEngine || "auto";
    const effectiveVocalEngine = vocalEngine || cfg.vocalEngine || "auto";
    const effectiveKtvLeadMs = ktvLeadMs !== void 0 && Number.isFinite(Number(ktvLeadMs)) ? Number(ktvLeadMs) : cfg.ktvLeadMs ?? 15;
    const effectiveEnableDryVocal = enableDryVocal !== void 0 ? Boolean(enableDryVocal) : cfg.enableDryVocal !== false;
    const effectiveEnableCtcSpotter = enableCtcPhraseSpotter !== void 0 ? Boolean(enableCtcPhraseSpotter) : cfg.enableCtcPhraseSpotter !== false;
    const rawUseGemini = useGeminiAudio !== void 0 ? Boolean(useGeminiAudio) : Boolean(cfg.useGeminiAudio);
    const effectiveGeminiMode = geminiMode || cfg.geminiMode || "rescue";
    const effectiveGeminiKey = ctx.resolveEffectiveGeminiKey(geminiApiKey, cfg.geminiApiKey);
    const effectiveGeminiModel = resolveActiveGeminiModel(
      String(geminiModel || cfg.geminiModel || "gemini-flash-latest")
    );
    const rawUseEleven = useElevenLabsScribe !== void 0 ? Boolean(useElevenLabsScribe) : Boolean(cfg.useElevenLabsScribe);
    const effectiveUseEleven = rawUseEleven;
    const effectiveUseGemini = effectiveUseEleven ? false : rawUseGemini;
    const effectiveElevenKey = ctx.resolveEffectiveElevenLabsKey(elevenLabsApiKey, cfg.elevenLabsApiKey);
    const effectiveElevenModel = resolveElevenLabsModel4(elevenLabsModel || cfg.elevenLabsModel || "scribe_v2");
    const effectiveCloudFastSkipCtc = cloudFastSkipCtc !== void 0 ? Boolean(cloudFastSkipCtc) : Boolean(cfg.cloudFastSkipCtc);
    const effectiveSmartFuseCustom = smartFuseCustomLyrics !== void 0 ? Boolean(smartFuseCustomLyrics) : cfg.smartFuseCustomLyrics !== false;
    const effectiveEnableSelfCorrection = enableSelfCorrection !== void 0 ? Boolean(enableSelfCorrection) : cfg.enableSelfCorrection !== false;
    const effectiveEnableSelfLearning = enableSelfLearning !== void 0 ? Boolean(enableSelfLearning) : cfg.enableSelfLearning !== false;
    const effectiveEnableCloudDistillation = enableCloudDistillation !== void 0 ? Boolean(enableCloudDistillation) : cfg.enableCloudDistillation !== false;
    const songHint = String(videoTitle || fileName || songTitle || path85.basename(targetAudio)).normalize("NFC").replace(/\.(mp4|wav|flac|mp3|m4a|aac|ogg|mkv|flv|webm)$/i, "").trim();
    const mashupInfo = lyricSource === "mashup-titles" ? parseMashupTitles(songHint, String(mashupTitlesText || "")) : lyricSource === "auto" ? parseMashupTitles(songHint) : { isMashup: false, hasMashupKeyword: false, titles: [] };
    const tStart = Date.now();
    const lrcCache = new LrclibCache(ctx.tempDir);
    const cachedLrc = lyricSource === "auto" && !mashupInfo.isMashup ? lrcCache.get(songHint) : null;
    let hintJsonPath = null;
    if (cachedLrc && (cachedLrc.syncedLyrics || cachedLrc.plainLyrics)) {
      const hintTitle = normalizeVi(extractSongMetadata(songHint).title);
      const cachedTitle = normalizeVi(cachedLrc.trackName || "");
      const hintWords = new Set(hintTitle.split(/\s+/).filter(Boolean));
      const cachedWords = new Set(cachedTitle.split(/\s+/).filter(Boolean));
      let shared = 0;
      for (const w of cachedWords) {
        if (hintWords.has(w)) shared++;
      }
      const titleMatchesHint = cachedWords.size === 0 || hintWords.size === 0 || shared / Math.max(1, Math.min(hintWords.size, cachedWords.size)) >= 0.5;
      if (titleMatchesHint) {
        hintJsonPath = path85.join(ctx.tempDir, `lrc_hint_${Date.now()}.json`);
        fs76.writeFileSync(hintJsonPath, JSON.stringify(cachedLrc), "utf8");
      }
    }
    const lyricsSessionRef = ctx.acquireActiveSession(targetAudio);
    const reqSecrets = [effectiveGeminiKey, effectiveElevenKey].filter(Boolean);
    ctx.acquireExtraSecrets(reqSecrets.length > 0 ? reqSecrets : void 0);
    try {
      const prefetched = prefetchId ? await ctx.prefetchManager.consume(prefetchId) : null;
      const prefetchedWordCount = Array.isArray(prefetched?.cloudOutcome?.data?.lines) ? prefetched.cloudOutcome.data.lines.reduce((acc, ln) => acc + (Array.isArray(ln?.syllables) && ln.syllables.length > 0 ? ln.syllables.length : tokenizeLyricWords(ln?.text || "").length), 0) : 0;
      const prefetchedHasCloudLines = Boolean(
        prefetched?.cloudOutcome?.ok && Array.isArray(prefetched.cloudOutcome.data?.lines) && prefetched.cloudOutcome.data.lines.length > 0 && prefetchedWordCount >= 8
      );
      const skipDryForFastCloud = Boolean(prefetchedHasCloudLines && effectiveCloudFastSkipCtc);
      const aiAudioPath = skipDryForFastCloud ? targetAudio : await ensureDryVocalsForAi(targetAudio, effectiveEnableDryVocal, jobId, effectiveVocalEngine, effectiveIsBatch ? -6 : 8);
      const candidateFetchPromise = prefetched && Array.isArray(prefetched.candidatePool) && prefetched.candidatePool.length > 0 ? Promise.resolve(prefetched.candidatePool) : lyricSource === "mashup-titles" || lyricSource === "auto" && mashupInfo.isMashup ? mashupInfo.titles.length > 0 ? fetchMultiSongCandidatePool(mashupInfo.titles, ctx.tempDir).catch(() => []) : Promise.resolve([]) : lyricSource === "auto" ? fetchSingleSongCandidatePool(songHint, ctx.tempDir).catch(() => cachedLrc ? [cachedLrc] : []) : Promise.resolve([]);
      let geminiFallbackNotice = "";
      let usedGeminiAsr = false;
      let asrEngineLabel = formatOfflineAsrLabel(selectedModel);
      let candidatePool = [];
      let whisperLines = null;
      let cloudTeacherRun = null;
      let cloudRescueRun = null;
      if (prefetchedHasCloudLines) {
        candidatePool = await candidateFetchPromise;
        whisperLines = prefetched.cloudOutcome.data.lines;
        usedGeminiAsr = true;
        const pModel = prefetched.cloudOutcome.data.modelUsed || "";
        asrEngineLabel = prefetched.cloudProvider === "elevenlabs" ? `ElevenLabs Scribe (${pModel} · song song)` : `Gemini Audio (${pModel} · song song nhạc gốc)`;
        cloudTeacherRun = {
          provider: prefetched.cloudProvider === "elevenlabs" ? "elevenlabs" : "gemini",
          modelUsed: pModel,
          mode: "parallel",
          lines: prefetched.cloudOutcome.data.lines
        };
      } else if (prefetched?.cloudOutcome?.error && prefetched.cloudProvider !== "none") {
        const reason = ctx.redactSecretText(String(prefetched.cloudOutcome.error), reqSecrets);
        geminiFallbackNotice = ` [${prefetched.cloudProvider === "elevenlabs" ? "ElevenLabs" : "Gemini"} fallback: ${reason.slice(0, 90)}]`;
        ctx.updateJobProgress(jobId, {
          lyricsProgress: 22,
          lyricsMsg: `Cloud AI song song lỗi (${reason.slice(0, 65)}) — tự chuyển sang AI Offline (${selectedModel})...`
        });
      }
      if (!usedGeminiAsr && effectiveUseEleven && effectiveElevenKey) {
        try {
          const inferredLang = inferCloudAsrLanguageCode3(songHint, `${customLyricsText || ""} ${mashupTitlesText || ""}`);
          const [poolRes, elRes] = await Promise.all([
            candidateFetchPromise,
            transcribeWithElevenLabsScribe3({
              audioPath: aiAudioPath,
              apiKey: effectiveElevenKey,
              model: effectiveElevenModel,
              languageCode: inferredLang,
              diarize: true,
              tempDir: ctx.tempDir,
              onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
            })
          ]);
          candidatePool = poolRes;
          if (elRes?.lines && elRes.lines.length > 0) {
            whisperLines = elRes.lines;
            usedGeminiAsr = true;
            asrEngineLabel = `ElevenLabs Scribe (${elRes.modelUsed})`;
            cloudTeacherRun = {
              provider: "elevenlabs",
              modelUsed: elRes.modelUsed || effectiveElevenModel,
              mode: "full",
              lines: elRes.lines
            };
          }
        } catch (elErr) {
          const reason = ctx.redactSecretText(
            elErr instanceof Error ? elErr.message : String(elErr),
            effectiveElevenKey
          );
          geminiFallbackNotice = ` [ElevenLabs fallback: ${reason.slice(0, 90)}]`;
          ctx.updateJobProgress(jobId, {
            lyricsProgress: 22,
            lyricsMsg: `ElevenLabs API lỗi (${reason.slice(0, 65)}) — chuyển sang AI dự phòng...`
          });
        }
      }
      if (!usedGeminiAsr && effectiveUseGemini && effectiveGeminiKey && effectiveGeminiMode === "full") {
        try {
          let fullGemRef = (lyricSource === "custom-paste" || lyricSource === "custom") && String(customLyricsText).trim() ? stripChordNotationFromText(String(customLyricsText)) || String(customLyricsText).trim() : void 0;
          if (!fullGemRef && lyricSource !== "whisper-only") {
            const fastPoolGem = await Promise.race([
              candidateFetchPromise,
              new Promise((resolve) => setTimeout(() => resolve(null), 2200))
            ]);
            if (Array.isArray(fastPoolGem) && fastPoolGem.length > 0) {
              fullGemRef = fastPoolGem.slice(0, 4).map((c) => stripLrcTimestamps(c.plainLyrics || c.syncedLyrics || "")).filter(Boolean).join("\n---\n").slice(0, 14e3);
            }
          }
          const [poolRes, gemRes] = await Promise.all([
            candidateFetchPromise,
            alignVocalsWithGeminiAudio({
              vocalsPath: aiAudioPath,
              apiKey: effectiveGeminiKey,
              model: effectiveGeminiModel,
              referenceLyrics: fullGemRef,
              pureAcoustic: !fullGemRef,
              songHint,
              tempDir: ctx.tempDir,
              onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
            })
          ]);
          candidatePool = poolRes;
          whisperLines = gemRes.lines;
          usedGeminiAsr = true;
          asrEngineLabel = `Gemini Audio (${gemRes.modelUsed})`;
          cloudTeacherRun = {
            provider: "gemini",
            modelUsed: gemRes.modelUsed || effectiveGeminiModel,
            mode: "full",
            lines: gemRes.lines
          };
        } catch (gemErr) {
          const reason = ctx.redactSecretText(
            gemErr instanceof Error ? gemErr.message : String(gemErr),
            effectiveGeminiKey
          );
          geminiFallbackNotice = ` [Gemini fallback: ${reason.slice(0, 90)}]`;
          ctx.updateJobProgress(jobId, {
            lyricsProgress: 22,
            lyricsMsg: `Gemini API lỗi (${reason.slice(0, 70)}) — đang tự động chuyển sang AI Offline (${selectedModel})...`
          });
        }
      }
      if (!usedGeminiAsr) {
        let initialHotwords = "";
        if ((lyricSource === "custom-paste" || lyricSource === "custom") && String(customLyricsText).trim()) {
          initialHotwords = buildWhisperHotwordsFromText(String(customLyricsText), 380);
        } else if (lyricSource === "mashup-titles" || lyricSource === "auto") {
          const fastPool = await Promise.race([
            candidateFetchPromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 2500))
          ]);
          if (fastPool && fastPool.length > 0) {
            if (lyricSource === "auto" && !mashupInfo.isMashup) {
              const titleHint = extractSongMetadata(songHint).title;
              const exactFast = titleHint ? fastPool.filter((c) => isStrongTitleMatch(c.trackName, titleHint)) : [];
              initialHotwords = buildWhisperHotwordsFromCandidates(
                exactFast.length > 0 ? exactFast : fastPool,
                380
              );
            } else {
              initialHotwords = buildWhisperHotwordsFromCandidates(fastPool, 380);
            }
          } else if (hintJsonPath && cachedLrc) {
            initialHotwords = buildWhisperHotwordsFromCandidates([cachedLrc], 380);
          }
        }
        if (effectiveEnableSelfLearning) {
          try {
            const learnedPriors = buildLearningPriors();
            if (learnedPriors.hotwordsText) {
              initialHotwords = initialHotwords ? `${initialHotwords} ${learnedPriors.hotwordsText}`.slice(0, 2600) : learnedPriors.hotwordsText;
            }
          } catch {
          }
        }
        const effectiveWhisperModel = selectedModel === "sherpa-vi-30m" ? "large-v3-turbo" : selectedModel;
        const asrPriority = effectiveIsBatch ? -5 : 10;
        const asrPromise = runWhisperAligner(aiAudioPath, hintJsonPath, songHint, effectiveWhisperModel, jobId, initialHotwords || void 0, asrPriority, effectiveCtcEngine);
        const [poolRes, asrRes] = await Promise.all([
          candidateFetchPromise,
          asrPromise
        ]);
        candidatePool = poolRes;
        whisperLines = asrRes;
      }
      const vocalActivity = extractVocalActivityMap(aiAudioPath);
      let finalLines = [];
      let officialMatchedLines = [];
      let methodUsed = asrEngineLabel;
      let mashupSegments = [];
      let isPlainFallback = false;
      let activeCandidatePool = [];
      let activePoolIsMashup = false;
      let activePoolIsCustom = false;
      const formatMashupMethod = (segs, prefix = "Mashup") => {
        const names = [...new Set(segs.map((s) => s.trackName))];
        const summary = names.slice(0, 4).join(" · ") + (names.length > 4 ? ` +${names.length - 4}` : "");
        return `${prefix} (${names.length} bài: ${summary}) + ${asrEngineLabel}`;
      };
      if ((lyricSource === "custom-paste" || lyricSource === "custom") && String(customLyricsText).trim()) {
        const multiCustom = parseCustomMultiSongText(String(customLyricsText));
        if (multiCustom && whisperLines && whisperLines.length > 0) {
          activeCandidatePool = multiCustom;
          activePoolIsMashup = true;
          activePoolIsCustom = true;
          const mRes = alignMashupWithWhisper(
            multiCustom,
            whisperLines,
            whisperLines[0]?.role || "Nam",
            {
              vocalActivity,
              isCustomLyricsPool: true,
              isCloudAsr: usedGeminiAsr,
              includeUnmatchedFallback: effectiveSmartFuseCustom
            }
          );
          if (mRes.segments.length > 0) {
            finalLines = mRes.lines;
            officialMatchedLines = mRes.matchedLines;
            mashupSegments = mRes.segments;
            methodUsed = formatMashupMethod(mRes.segments, "Mashup Dán Lời");
          } else {
            finalLines = whisperLines;
            methodUsed = `Custom Multi-Song Fallback + ${formatOfflineAsrLabel(selectedModel)}`;
          }
        } else {
          const cleanedPaste = stripChordNotationFromText(String(customLyricsText)) || String(customLyricsText).trim();
          const customCandidate = {
            trackName: songHint,
            plainLyrics: cleanedPaste,
            source: "custom"
          };
          activeCandidatePool = [customCandidate];
          activePoolIsMashup = false;
          activePoolIsCustom = true;
          if (whisperLines && whisperLines.length > 0) {
            const defaultRole = whisperLines[0]?.role || "Nam";
            const pasteMashupHint = parseMashupTitles(songHint);
            const probeMashup = alignMashupWithWhisper([customCandidate], whisperLines, defaultRole, {
              vocalActivity,
              isCustomLyricsPool: false,
              isCloudAsr: usedGeminiAsr,
              includeUnmatchedFallback: effectiveSmartFuseCustom
            });
            const unconsumedWords = probeMashup.totalWordCount - probeMashup.consumedWordCount;
            const unconsumedRatio = unconsumedWords / Math.max(1, probeMashup.totalWordCount);
            const useMashupSafeCustom = probeMashup.segments.length > 0 && (pasteMashupHint.isMashup || unconsumedWords >= 22 && unconsumedRatio >= 0.22);
            if (useMashupSafeCustom) {
              let workingCustomPool = [customCandidate];
              let mRes = probeMashup;
              const customAcousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
              const hasSubstantialUnmatched = unconsumedWords >= 22 && unconsumedRatio >= 0.22 && segmentUnmatchedVocalRuns(customAcousticWords, probeMashup.consumedMask, {
                minWords: 12,
                minDurationSec: 4
              }).length > 0;
              if (hasSubstantialUnmatched) {
                ctx.updateJobProgress(jobId, {
                  lyricsProgress: 64,
                  lyricsMsg: "Phát hiện thêm bài hát khác trong Mashup — đang tự dò lời bài hát còn lại..."
                });
                const discovered = await discoverSongsForUnmatchedSegments(
                  customAcousticWords,
                  probeMashup.consumedMask,
                  workingCustomPool,
                  { tempDir: ctx.tempDir }
                ).catch(() => []);
                if (discovered.length > 0) {
                  workingCustomPool = [customCandidate, ...discovered];
                  const mergedRes = alignMashupWithWhisper(workingCustomPool, whisperLines, defaultRole, {
                    vocalActivity,
                    isCustomLyricsPool: true,
                    isCloudAsr: usedGeminiAsr,
                    includeUnmatchedFallback: effectiveSmartFuseCustom
                  });
                  if (mergedRes.segments.length > 0 && mergedRes.consumedWordCount > probeMashup.consumedWordCount + 10) {
                    mRes = mergedRes;
                  }
                }
              }
              finalLines = mRes.lines;
              officialMatchedLines = mRes.matchedLines;
              mashupSegments = mRes.segments;
              activeCandidatePool = workingCustomPool;
              activePoolIsMashup = true;
              activePoolIsCustom = workingCustomPool.length === 1;
              methodUsed = formatMashupMethod(
                mRes.segments,
                workingCustomPool.length > 1 ? "Mashup Dán Lời + Tự Dò" : "Mashup Dán Lời"
              );
            } else {
              finalLines = alignLrclibWithWhisper(customCandidate, whisperLines, defaultRole, {
                vocalActivity,
                isCustomLyrics: true
              });
              methodUsed = `Custom Lyrics + ${asrEngineLabel}`;
            }
          } else {
            finalLines = parseImportedSubtitleContent(cleanedPaste, ".txt");
            methodUsed = "Custom Lyrics";
            isPlainFallback = true;
          }
        }
      } else if (lyricSource === "whisper-only") {
        if (!whisperLines || whisperLines.length === 0) {
          return res.status(422).json({
            success: false,
            error: "Faster-Whisper did not detect vocals in this track."
          });
        }
        finalLines = whisperLines;
        methodUsed = usedGeminiAsr ? asrEngineLabel : `${formatOfflineAsrLabel(selectedModel)} (Chỉ nghe giọng hát)`;
      } else if (lyricSource === "mashup-titles" || lyricSource === "auto" && mashupInfo.isMashup) {
        if (!whisperLines || whisperLines.length === 0) {
          return res.status(422).json({
            success: false,
            error: "Faster-Whisper did not detect vocals in this Mashup track."
          });
        }
        const defaultRole = whisperLines[0]?.role || "Nam";
        const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
        let workingPool = [...candidatePool];
        let mRes = workingPool.length > 0 ? alignMashupWithWhisper(workingPool, whisperLines, defaultRole, { vocalActivity }) : {
          lines: whisperLines,
          matchedLines: [],
          segments: [],
          consumedWordCount: 0,
          totalWordCount: acousticWords.length,
          consumedMask: new Uint8Array(acousticWords.length)
        };
        const hasExplicitSeeds = lyricSource === "mashup-titles" && mRes.segments.length > 0;
        const unconsumedCount = mRes.totalWordCount - mRes.consumedWordCount;
        const unconsumedRatio = unconsumedCount / Math.max(1, mRes.totalWordCount);
        const minGapWords = hasExplicitSeeds ? 30 : 22;
        const minGapRatio = hasExplicitSeeds ? 0.3 : 0.25;
        const hasSubstantialUnmatchedRun = !hasExplicitSeeds || segmentUnmatchedVocalRuns(acousticWords, mRes.consumedMask, {
          minWords: 14,
          minDurationSec: 4.5
        }).length > 0;
        if (unconsumedCount >= minGapWords && unconsumedRatio >= minGapRatio && hasSubstantialUnmatchedRun) {
          ctx.updateJobProgress(jobId, {
            lyricsProgress: 64,
            lyricsMsg: "Đang tự dò thêm các bài hát ẩn trong Mashup (Lyrics.vn + LoiNhacSong + LRCLIB)..."
          });
          const discovered = await discoverSongsForUnmatchedSegments(
            acousticWords,
            mRes.consumedMask,
            workingPool,
            { tempDir: ctx.tempDir }
          ).catch(() => []);
          if (discovered.length > 0) {
            workingPool = [...workingPool, ...discovered];
            if (hasExplicitSeeds) {
              mRes = alignMashupWithWhisper(discovered, whisperLines, defaultRole, {
                vocalActivity,
                initialConsumedMask: mRes.consumedMask,
                existingLines: mRes.matchedLines,
                existingSegments: mRes.segments
              });
            } else {
              mRes = alignMashupWithWhisper(workingPool, whisperLines, defaultRole, { vocalActivity });
            }
          }
        }
        if (mRes.segments.length > 0) {
          finalLines = mRes.lines;
          officialMatchedLines = mRes.matchedLines;
          mashupSegments = mRes.segments;
          activeCandidatePool = workingPool;
          activePoolIsMashup = true;
          methodUsed = formatMashupMethod(mRes.segments, "Mashup");
        } else {
          finalLines = whisperLines;
          methodUsed = formatOfflineAsrLabel(selectedModel);
        }
      } else {
        let lrclibData = pickBestCandidate(candidatePool, whisperLines || [], songHint);
        if (!lrclibData && whisperLines && whisperLines.length > 0) {
          lrclibData = await fetchLRCLIB(songHint, ctx.tempDir, whisperLines, { acousticOnly: true }).catch(() => null);
          if (!lrclibData) {
            lrclibData = await fetchLyricsVn(songHint, ctx.tempDir, whisperLines).catch(() => null);
          }
          if (!lrclibData) {
            lrclibData = await fetchLoiNhacSong(songHint, ctx.tempDir, whisperLines).catch(() => null);
          }
        }
        const formatSourceLabel = (src) => src === "loinhacsong.pro" ? "LoiNhacSong.pro" : src === "lyrics.vn" ? "Lyrics.vn" : "LRCLIB";
        if (whisperLines && whisperLines.length > 0) {
          const defaultRole = whisperLines[0]?.role || "Nam";
          let aligned = null;
          let matchedCand = null;
          if (lrclibData) {
            const attempt = alignLrclibWithWhisper(lrclibData, whisperLines, defaultRole, { vocalActivity });
            if (attempt !== whisperLines && attempt.length > 0) {
              aligned = attempt;
              matchedCand = lrclibData;
            }
          }
          if (!aligned && candidatePool.length > 1) {
            const remaining = candidatePool.filter((c) => c !== lrclibData);
            const fallbackCand = pickBestCandidate(remaining, whisperLines, songHint);
            if (fallbackCand) {
              const retryAttempt = alignLrclibWithWhisper(fallbackCand, whisperLines, defaultRole, {
                vocalActivity
              });
              if (retryAttempt !== whisperLines && retryAttempt.length > 0) {
                aligned = retryAttempt;
                matchedCand = fallbackCand;
              }
            }
          }
          if (aligned && matchedCand) {
            finalLines = aligned;
            activeCandidatePool = [matchedCand];
            activePoolIsMashup = false;
            const sourceLabel = formatSourceLabel(matchedCand.source);
            methodUsed = `${sourceLabel} (${matchedCand.trackName || songHint}) + ${asrEngineLabel}`;
            if (songHint) {
              lrcCache.set(songHint, matchedCand);
            }
            const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
            if (acousticWords.length >= 90) {
              const wFullText = acousticWords.map((w) => w.text).join(" ");
              const cleanCandText = stripLrcTimestamps(matchedCand.syncedLyrics || matchedCand.plainLyrics || "");
              const metrics = computeLyricMatchMetrics(wFullText.slice(0, 5e3), cleanCandText.slice(0, 5e3));
              if (metrics.whisperBigramRecall < 0.28) {
                const seedRes = alignMashupWithWhisper([matchedCand], whisperLines, defaultRole, { vocalActivity });
                const unconsumedCount = seedRes.totalWordCount - seedRes.consumedWordCount;
                if (unconsumedCount >= 28 && unconsumedCount / Math.max(1, seedRes.totalWordCount) >= 0.32) {
                  ctx.updateJobProgress(jobId, {
                    lyricsProgress: 64,
                    lyricsMsg: "Phát hiện thêm bài hát khác trong audio — đang tự dò Mashup..."
                  });
                  const extraSongs = await discoverSongsForUnmatchedSegments(
                    acousticWords,
                    seedRes.consumedMask,
                    [matchedCand],
                    { tempDir: ctx.tempDir }
                  ).catch(() => []);
                  if (extraSongs.length > 0) {
                    const upgradedPool = [matchedCand, ...extraSongs];
                    const upgraded = alignMashupWithWhisper(
                      upgradedPool,
                      whisperLines,
                      defaultRole,
                      { vocalActivity }
                    );
                    const uniqueSongs = new Set(upgraded.segments.map((s) => normalizeVi(s.trackName)));
                    if (uniqueSongs.size >= 2 && upgraded.consumedWordCount > seedRes.consumedWordCount + 12) {
                      finalLines = upgraded.lines;
                      officialMatchedLines = upgraded.matchedLines;
                      mashupSegments = upgraded.segments;
                      activeCandidatePool = upgradedPool;
                      activePoolIsMashup = true;
                      methodUsed = formatMashupMethod(upgraded.segments, "Auto-Mashup");
                    }
                  }
                }
              }
            }
          } else {
            const acousticWords = flattenWhisperToAcousticWords(whisperLines, defaultRole);
            if (acousticWords.length >= 45) {
              ctx.updateJobProgress(jobId, {
                lyricsProgress: 64,
                lyricsMsg: "Đang tự dò lời theo từng phân đoạn hát (Lyrics.vn + LoiNhacSong + LRCLIB)..."
              });
              const discovered = await discoverSongsForUnmatchedSegments(
                acousticWords,
                new Uint8Array(acousticWords.length),
                candidatePool,
                { tempDir: ctx.tempDir }
              ).catch(() => []);
              if (discovered.length > 0) {
                const mRes = alignMashupWithWhisper(discovered, whisperLines, defaultRole, { vocalActivity });
                if (mRes.segments.length > 0) {
                  const uniqueSongNames = new Set(mRes.segments.map((s) => normalizeVi(s.trackName)));
                  if (uniqueSongNames.size === 1) {
                    const matchedTrackNorm = [...uniqueSongNames][0];
                    const singleCand = discovered.find((c) => normalizeVi(c.trackName || "") === matchedTrackNorm) || discovered[0];
                    const singleAligned = alignLrclibWithWhisper(singleCand, whisperLines, defaultRole, {
                      vocalActivity
                    });
                    if (singleAligned !== whisperLines && singleAligned.length > 0) {
                      finalLines = singleAligned;
                      activeCandidatePool = [singleCand];
                      activePoolIsMashup = false;
                      const sourceLabel = formatSourceLabel(singleCand.source);
                      methodUsed = `${sourceLabel} (${singleCand.trackName || songHint}) + ${formatOfflineAsrLabel(selectedModel)}`;
                    } else {
                      finalLines = mRes.lines;
                      officialMatchedLines = mRes.matchedLines;
                      mashupSegments = mRes.segments;
                      activeCandidatePool = discovered;
                      activePoolIsMashup = false;
                      methodUsed = formatMashupMethod(mRes.segments, "Auto-Matched");
                    }
                  } else {
                    finalLines = mRes.lines;
                    officialMatchedLines = mRes.matchedLines;
                    mashupSegments = mRes.segments;
                    activeCandidatePool = discovered;
                    activePoolIsMashup = true;
                    methodUsed = formatMashupMethod(mRes.segments, "Auto-Mashup");
                  }
                } else {
                  finalLines = whisperLines;
                  methodUsed = formatOfflineAsrLabel(selectedModel);
                }
              } else {
                finalLines = whisperLines;
                methodUsed = formatOfflineAsrLabel(selectedModel);
              }
            } else {
              finalLines = whisperLines;
              methodUsed = formatOfflineAsrLabel(selectedModel);
            }
          }
        } else if (lrclibData?.syncedLyrics) {
          const sourceLabel = formatSourceLabel(lrclibData.source);
          finalLines = parseImportedSubtitleContent(lrclibData.syncedLyrics, ".lrc");
          methodUsed = `${sourceLabel} Fallback (${lrclibData.trackName || songHint})`;
        } else if (lrclibData?.plainLyrics) {
          const sourceLabel = formatSourceLabel(lrclibData.source);
          finalLines = parseImportedSubtitleContent(lrclibData.plainLyrics, ".txt");
          methodUsed = `${sourceLabel} Plain Fallback (${lrclibData.trackName || songHint})`;
          isPlainFallback = true;
        } else {
          return res.status(422).json({
            success: false,
            error: "Could not transcribe vocals or locate synced lyrics for this track."
          });
        }
      }
      const hasOfflineFallbackLines = Boolean(
        !usedGeminiAsr && activeCandidatePool.length > 0 && finalLines.some((l) => l._isWhisperFallback)
      );
      const useMashupCtcSpotter = Boolean(
        effectiveEnableCtcSpotter && (activePoolIsMashup || activePoolIsCustom || hasOfflineFallbackLines)
      );
      if ((activePoolIsCustom || hasOfflineFallbackLines) && !activePoolIsMashup && officialMatchedLines.length === 0 && finalLines.length > 0) {
        officialMatchedLines = finalLines.filter((l) => !l._isWhisperFallback);
      }
      if (!useMashupCtcSpotter && !usedGeminiAsr && vocalActivity && whisperLines && whisperLines.length > 0 && activeCandidatePool.length > 0 && !isPlainFallback && finalLines.length > 0) {
        const defaultRole = finalLines[0]?.role || whisperLines[0]?.role || "Nam";
        const coverageRefLines = activePoolIsMashup && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
        const holes3A = findUncoveredVocalHoles(vocalActivity, coverageRefLines, {
          minHoleSec: 1.35,
          minActiveSec: 1,
          minActiveRatio: 0.55
        });
        if (holes3A.length > 0 && holes3A.length <= 8) {
          const holeSpecs3A = buildHoleRecoverySpecs(holes3A, coverageRefLines, activeCandidatePool, defaultRole);
          const targetedRes = await runTargetedHoleWhisper(
            aiAudioPath,
            holeSpecs3A,
            selectedModel,
            songHint,
            jobId,
            effectiveIsBatch ? -4 : 11
          ).catch(() => []);
          const enrichedWhisper = mergeHoleWordsIntoWhisperLines(whisperLines, targetedRes, defaultRole);
          if (enrichedWhisper !== whisperLines) {
            if (activePoolIsMashup) {
              const reAligned = alignMashupWithWhisper(activeCandidatePool, enrichedWhisper, defaultRole, {
                vocalActivity,
                isCustomLyricsPool: activePoolIsCustom,
                includeUnmatchedFallback: !activePoolIsCustom || effectiveSmartFuseCustom
              });
              if (reAligned.segments.length > 0 && (reAligned.matchedLines.length > officialMatchedLines.length || reAligned.matchedLines.length === officialMatchedLines.length && reAligned.consumedWordCount >= reAligned.lines.length)) {
                finalLines = reAligned.lines;
                officialMatchedLines = reAligned.matchedLines;
                mashupSegments = reAligned.segments;
              }
            } else if (activeCandidatePool[0]) {
              const reAligned = alignLrclibWithWhisper(activeCandidatePool[0], enrichedWhisper, defaultRole, {
                vocalActivity,
                isCustomLyrics: activePoolIsCustom
              });
              if (reAligned.length >= finalLines.length) {
                finalLines = reAligned;
              }
            }
          }
        }
      }
      if (!isPlainFallback && finalLines.length >= 6) {
        let dtwInput = finalLines;
        const officialKeys = activePoolIsMashup && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length ? new Set(officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)) : null;
        if (officialKeys || activePoolIsMashup && mashupSegments.length > 0) {
          dtwInput = finalLines.map((l) => {
            const tagged = { ...l };
            if (officialKeys && !officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)) {
              tagged._isWhisperFallback = true;
            }
            if (activePoolIsMashup && mashupSegments.length > 0) {
              const mid = 0.5 * (l.startTime + l.endTime);
              const seg = mashupSegments.find((s) => mid >= s.startTime - 0.15 && mid <= s.endTime + 0.15);
              if (seg) tagged._songTag = seg.trackName;
            }
            return tagged;
          });
        }
        const dtwRes = await runAcousticRepeatMatcher(aiAudioPath, dtwInput, jobId);
        if (dtwRes.repairedEvents.length > 0 && dtwRes.lines.length > 0) {
          finalLines = dtwRes.lines.map((l) => {
            const cleaned = { ...l };
            delete cleaned._songTag;
            return cleaned;
          });
          if (activePoolIsMashup || activePoolIsCustom || hasOfflineFallbackLines) {
            officialMatchedLines = finalLines.filter((l) => !l._isWhisperFallback);
          }
          methodUsed += ` + Acoustic DTW (${dtwRes.repairedEvents.length} đoạn lặp)`;
        }
      }
      if (useMashupCtcSpotter && !isPlainFallback && vocalActivity && activeCandidatePool.length > 0 && finalLines.length > 0) {
        const hasFallbackAuditScope = activePoolIsMashup || activePoolIsCustom || hasOfflineFallbackLines;
        const coverageRef = hasFallbackAuditScope && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
        const spotHoles = findUncoveredVocalHoles(vocalActivity, coverageRef, {
          minHoleSec: 1.25,
          minActiveSec: 0.9,
          minActiveRatio: 0.5
        });
        const shouldAuditBoundaries = activeCandidatePool.length >= 1 && finalLines.length >= 3;
        if (spotHoles.length > 0 && spotHoles.length <= 12 || shouldAuditBoundaries) {
          const spotCandidates = buildPhraseSpotterCandidates(activeCandidatePool);
          if (spotCandidates.length > 0) {
            const holesWithContext = (spotHoles.length <= 12 ? spotHoles : []).map((h) => {
              let prevText = "";
              let nextText = "";
              for (const ln of coverageRef) {
                if (ln.endTime <= h.start + 0.35) prevText = ln.text;
                else if (!nextText && ln.startTime >= h.end - 0.35) nextText = ln.text;
              }
              return { startTime: h.start, endTime: h.end, prevText, nextText };
            });
            let auditLines = finalLines;
            if (hasFallbackAuditScope && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
              const officialKeys = new Set(
                officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
              );
              auditLines = finalLines.map(
                (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
              );
            }
            const spotRes = await runCtcPhraseSpotter(
              aiAudioPath,
              "spot-holes",
              {
                holes: holesWithContext,
                existingLines: shouldAuditBoundaries ? auditLines : [],
                candidates: spotCandidates,
                isCustomPool: activePoolIsCustom,
                isCloudAsr: usedGeminiAsr,
                defaultRole: finalLines[0]?.role || "Nam"
              },
              effectiveCtcEngine,
              jobId,
              effectiveIsBatch ? -4 : 11
            );
            let boundaryFixed = 0;
            let ghostsPurged = 0;
            const ghostSet = new Set(
              Array.isArray(spotRes?.ghostDeleteIndices) ? spotRes.ghostDeleteIndices.filter((n) => Number.isInteger(n) && n >= 0 && n < finalLines.length) : []
            );
            if (spotRes?.boundaryRepairs && spotRes.boundaryRepairs.length > 0 || ghostSet.size > 0) {
              const updated = auditLines.map((l) => ({ ...l }));
              for (const rep of spotRes?.boundaryRepairs || []) {
                const idx = Number(rep?.replaceIndex);
                if (!Number.isInteger(idx) || idx < 0 || idx >= updated.length || ghostSet.has(idx) || !rep.line?.text) {
                  continue;
                }
                updated[idx] = { ...rep.line, lineIndex: idx + 1, _isWhisperFallback: false };
                let prevKeepIdx = idx - 1;
                while (prevKeepIdx >= 0 && ghostSet.has(prevKeepIdx)) prevKeepIdx--;
                if (prevKeepIdx >= 0 && updated[prevKeepIdx].endTime > updated[idx].startTime - 0.04) {
                  const prevLine = updated[prevKeepIdx];
                  const oldStart = prevLine.startTime;
                  const oldEnd = prevLine.endTime;
                  const newEnd = Number(Math.max(oldStart + 0.35, updated[idx].startTime - 0.05).toFixed(3));
                  prevLine.endTime = newEnd;
                  if (prevLine.syllables && prevLine.syllables.length > 0) {
                    const oldSpan = Math.max(0.1, oldEnd - oldStart);
                    const newSpan = Math.max(0.1, newEnd - oldStart);
                    const needsRescale = prevLine.syllables.some((s) => s.endTime > newEnd + 0.02);
                    if (needsRescale) {
                      const scale = newSpan / oldSpan;
                      prevLine.syllables = prevLine.syllables.map((s) => {
                        const sSt = Number((oldStart + (s.startTime - oldStart) * scale).toFixed(3));
                        const sEt = Number(Math.max(sSt + 0.05, oldStart + (s.endTime - oldStart) * scale).toFixed(3));
                        return { ...s, startTime: sSt, endTime: sEt, durationCs: Math.max(5, Math.round((sEt - sSt) * 100)) };
                      });
                    }
                  }
                }
                let nextKeepIdx = idx + 1;
                while (nextKeepIdx < updated.length && ghostSet.has(nextKeepIdx)) nextKeepIdx++;
                if (nextKeepIdx < updated.length && updated[nextKeepIdx].startTime < updated[idx].endTime + 0.04) {
                  const nextLine = updated[nextKeepIdx];
                  const oldStart = nextLine.startTime;
                  const oldEnd = nextLine.endTime;
                  const newStart = Number(Math.min(oldEnd - 0.35, updated[idx].endTime + 0.05).toFixed(3));
                  if (newStart > oldStart) {
                    nextLine.startTime = newStart;
                    if (nextLine.syllables && nextLine.syllables.length > 0) {
                      const oldSpan = Math.max(0.1, oldEnd - oldStart);
                      const newSpan = Math.max(0.1, oldEnd - newStart);
                      const needsRescale = nextLine.syllables.some((s) => s.startTime < newStart - 0.02);
                      if (needsRescale) {
                        const scale = newSpan / oldSpan;
                        nextLine.syllables = nextLine.syllables.map((s) => {
                          const sSt = Number((newStart + (s.startTime - oldStart) * scale).toFixed(3));
                          const sEt = Number(Math.max(sSt + 0.05, newStart + (s.endTime - oldStart) * scale).toFixed(3));
                          return { ...s, startTime: sSt, endTime: sEt, durationCs: Math.max(5, Math.round((sEt - sSt) * 100)) };
                        });
                      }
                    }
                  }
                }
                boundaryFixed++;
              }
              const filtered = ghostSet.size > 0 ? updated.filter((_, idx) => !ghostSet.has(idx)).map((l, k) => ({ ...l, lineIndex: k + 1 })) : updated;
              ghostsPurged = updated.length - filtered.length;
              if (boundaryFixed > 0 || ghostsPurged > 0) {
                finalLines = filtered;
                if (hasFallbackAuditScope) {
                  officialMatchedLines = finalLines.filter(
                    (l) => !l._isWhisperFallback
                  );
                }
              }
            }
            const auditTagParts = [];
            if (boundaryFixed > 0) auditTagParts.push(`sửa ${boundaryFixed} biên`);
            if (ghostsPurged > 0) auditTagParts.push(`lọc ${ghostsPurged} nhiễu`);
            const auditSuffix = auditTagParts.length > 0 ? `, ${auditTagParts.join(", ")}` : "";
            if (spotRes?.spottedLines && spotRes.spottedLines.length > 0) {
              let mergeBase = finalLines;
              if (hasFallbackAuditScope && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
                const officialKeys = new Set(
                  officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
                );
                mergeBase = finalLines.map(
                  (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
                );
              }
              const merged = mergeRecoveredLinesIntoTimeline(mergeBase, spotRes.spottedLines);
              if (merged.addedCount > 0) {
                finalLines = merged.lines;
                if (hasFallbackAuditScope) {
                  officialMatchedLines = finalLines.filter(
                    (l) => !l._isWhisperFallback
                  );
                }
                methodUsed += ` + CTC Phrase-Spotter (+${merged.addedCount} câu${auditSuffix})`;
              } else if (auditTagParts.length > 0) {
                methodUsed += ` + CTC Audit (${auditTagParts.join(", ")})`;
              }
            } else if (auditTagParts.length > 0) {
              methodUsed += ` + CTC Audit (${auditTagParts.join(", ")})`;
            }
          }
        }
      }
      if (effectiveUseGemini && effectiveGeminiKey && effectiveGeminiMode === "rescue" && !usedGeminiAsr && !isPlainFallback && vocalActivity && finalLines.length > 0) {
        const coverageRef = activePoolIsMashup && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
        const rescueHoles = findUncoveredVocalHoles(vocalActivity, coverageRef, {
          minHoleSec: 1.4,
          minActiveSec: 1,
          minActiveRatio: 0.55
        });
        if (rescueHoles.length > 0) {
          try {
            const holesWithCtx = rescueHoles.map((h) => {
              let prevText = "";
              let nextText = "";
              for (const ln of coverageRef) {
                if (ln.endTime <= h.start + 0.35) prevText = ln.text;
                else if (!nextText && ln.startTime >= h.end - 0.35) nextText = ln.text;
              }
              return { startTime: h.start, endTime: h.end, prevText, nextText };
            });
            const rescueRefLyrics = activeCandidatePool.length > 0 ? activeCandidatePool.map((c) => stripLrcTimestamps(c.plainLyrics || c.syncedLyrics || "")).filter(Boolean).join("\n---\n").slice(0, 14e3) : void 0;
            const rescueRes = await rescueVocalHolesWithGemini({
              vocalsPath: aiAudioPath,
              holes: holesWithCtx,
              apiKey: effectiveGeminiKey,
              model: effectiveGeminiModel,
              referenceLyrics: rescueRefLyrics,
              songHint,
              tempDir: ctx.tempDir,
              onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg })
            });
            if (rescueRes.lines.length > 0) {
              cloudRescueRun = {
                provider: "gemini",
                modelUsed: effectiveGeminiModel,
                mode: "rescue",
                lines: rescueRes.lines,
                studentWhisperLines: Array.isArray(whisperLines) ? whisperLines : []
              };
              let rescuedOfficial = activeCandidatePool.length > 0 ? [] : rescueRes.lines;
              if (activeCandidatePool.length > 0) {
                const defaultRole = finalLines[0]?.role || "Nam";
                const perClips = Array.isArray(rescueRes.clips) && rescueRes.clips.length > 0 ? rescueRes.clips : [{ clip: { prevText: "", nextText: "" }, lines: rescueRes.lines }];
                for (const pc of perClips) {
                  const clipAsrWords = flattenWhisperToAcousticWords(pc.lines, defaultRole);
                  const regMatch = matchRegionWordsToOfficialPool(clipAsrWords, activeCandidatePool, {
                    prevLineText: pc.clip?.prevText || "",
                    nextLineText: pc.clip?.nextText || "",
                    defaultRole,
                    usedCloudAsr: true
                  });
                  if (regMatch.matchedLines.length > 0) {
                    rescuedOfficial.push(...regMatch.matchedLines);
                  } else {
                    const alignedRescue = alignMashupWithWhisper(
                      activeCandidatePool,
                      pc.lines,
                      defaultRole,
                      { vocalActivity, isCustomLyricsPool: activePoolIsCustom }
                    );
                    if (alignedRescue.matchedLines.length > 0) {
                      rescuedOfficial.push(...alignedRescue.matchedLines);
                    }
                  }
                }
              }
              if (rescuedOfficial.length > 0) {
                const taggedRescue = rescuedOfficial.map(
                  (l) => ({ ...l, _fromHoleRecovery: true, _isWhisperFallback: false })
                );
                let mergeBase = finalLines;
                if (activePoolIsMashup && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
                  const officialKeys = new Set(
                    officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
                  );
                  mergeBase = finalLines.map(
                    (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
                  );
                }
                const merged = mergeRecoveredLinesIntoTimeline(mergeBase, taggedRescue);
                if (merged.addedCount > 0) {
                  finalLines = merged.lines;
                  if (activePoolIsMashup) {
                    officialMatchedLines = finalLines.filter(
                      (l) => !l._isWhisperFallback
                    );
                  }
                  methodUsed += ` + Gemini Rescue (${rescueRes.rescuedClips} đoạn, +${merged.addedCount} câu)`;
                }
              }
            }
          } catch (rescueErr) {
            const reason = ctx.redactSecretText(
              rescueErr instanceof Error ? rescueErr.message : String(rescueErr),
              effectiveGeminiKey
            );
            geminiFallbackNotice = ` [Gemini Rescue skipped: ${reason.slice(0, 70)}]`;
          }
        }
      }
      const skipCtcFastCloud = Boolean(effectiveCloudFastSkipCtc && usedGeminiAsr && !isPlainFallback);
      let cloudGapRecoveredCount = 0;
      let directAsrFusedCount = 0;
      if (!isPlainFallback && (!activePoolIsCustom || effectiveSmartFuseCustom) && activeCandidatePool.length > 0 && whisperLines && whisperLines.length > 0 && finalLines.length > 0) {
        const fusionAsrWords = flattenWhisperToAcousticWords(whisperLines, finalLines[0]?.role || "Nam");
        const fusedRes = fuseAlignedLinesWithAsrEvidence(finalLines, fusionAsrWords, {
          isCloudAsr: usedGeminiAsr,
          isCustomLyrics: activePoolIsCustom,
          smartFuseCustomLyrics: activePoolIsCustom && effectiveSmartFuseCustom,
          vocalActivity,
          applyDirectlyWithoutCtc: skipCtcFastCloud || enableForcedAlign === false
        });
        finalLines = fusedRes.lines;
        cloudGapRecoveredCount = fusedRes.gapRecoveredCount;
        directAsrFusedCount = fusedRes.directAppliedCount;
      }
      let ctcAsrFusedCount = 0;
      let ctcPass1Snapshot = null;
      if (enableForcedAlign !== false && !skipCtcFastCloud && finalLines.length > 0) {
        const ctcMode = isPlainFallback ? "plain" : "anchored";
        let ctcHoleSpecs;
        let ctcInputLines = finalLines;
        if (!useMashupCtcSpotter && ctcMode === "anchored" && vocalActivity && activeCandidatePool.length > 0) {
          const coverageRefLines = activePoolIsMashup && officialMatchedLines.length > 0 ? officialMatchedLines : finalLines;
          const remainingHoles = findUncoveredVocalHoles(vocalActivity, coverageRefLines, {
            minHoleSec: 1.3,
            minActiveSec: 0.95,
            minActiveRatio: 0.55
          });
          if (remainingHoles.length > 0 && remainingHoles.length <= 8) {
            const defaultRole = finalLines[0]?.role || "Nam";
            const built = buildHoleRecoverySpecs(
              remainingHoles,
              coverageRefLines,
              activeCandidatePool,
              defaultRole
            ).filter((s) => s.candidates.length > 0);
            if (built.length > 0) {
              ctcHoleSpecs = built;
              if (activePoolIsMashup && officialMatchedLines.length > 0 && officialMatchedLines.length < finalLines.length) {
                const officialKeys = new Set(
                  officialMatchedLines.map((l) => `${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`)
                );
                ctcInputLines = finalLines.map(
                  (l) => officialKeys.has(`${l.startTime.toFixed(2)}|${normalizeVi(l.text)}`) ? l : { ...l, _isWhisperFallback: true }
                );
              }
            }
          }
        }
        const beatAudioPath = resolveBeatAudioPath(req.body, targetAudio);
        const ctcLines = await runCtcForcedAligner(
          aiAudioPath,
          ctcInputLines,
          ctcMode,
          effectiveKtvLeadMs,
          jobId,
          ctcHoleSpecs,
          {
            ctcEngine: effectiveCtcEngine,
            beatAudioPath,
            disableBeatSnap: Boolean(req.body?.disableBeatSnap),
            disableAcousticOnset: Boolean(req.body?.disableAcousticOnset),
            priority: effectiveIsBatch ? -3 : 12
          }
        );
        if (ctcLines && ctcLines.length > 0) {
          ctcPass1Snapshot = ctcLines;
          finalLines = [...ctcLines];
          if (usedGeminiAsr && (!activePoolIsCustom || effectiveSmartFuseCustom) && Array.isArray(whisperLines) && whisperLines.length > 0 && finalLines.length > 0) {
            const postAsrWords = flattenWhisperToAcousticWords(whisperLines, finalLines[0]?.role || "Nam");
            const sortedPost = [...finalLines].sort((a, b) => a.startTime - b.startTime);
            const isCoveredPost = (w) => {
              const mid = 0.5 * (w.startTime + w.endTime);
              return sortedPost.some((ln) => mid >= ln.startTime - 0.14 && mid <= ln.endTime + 0.14);
            };
            const postRuns = [];
            let curPost = [];
            for (const w of postAsrWords) {
              if (isCoveredPost(w)) {
                if (curPost.length >= 2) postRuns.push(curPost);
                curPost = [];
                continue;
              }
              if (curPost.length > 0 && w.startTime - curPost[curPost.length - 1].endTime >= 1.1) {
                if (curPost.length >= 2) postRuns.push(curPost);
                curPost = [];
              }
              curPost.push(w);
            }
            if (curPost.length >= 2) postRuns.push(curPost);
            const postGapRecovered = [];
            const songMinSt = Math.max(0, sortedPost[0].startTime - 1.5);
            const songMaxEt = sortedPost[sortedPost.length - 1].endTime + 1.5;
            const normWordTok = (w) => normalizeVi(String(w || "")).replace(/\s+/g, "").trim();
            for (const run of postRuns) {
              const { words: cleanRun } = stripDjStutterFromAcousticSpan(run);
              if (cleanRun.length < 2) continue;
              const subLines = splitAcousticRunIntoSubLines(cleanRun, 0.85, 7);
              for (const rawSub of subLines) {
                if (rawSub.length < 2) continue;
                let sub = [...rawSub];
                const rawSt = sub[0].startTime;
                const rawEt = sub[sub.length - 1].endTime;
                const prevAdj = sortedPost.filter((l) => l.endTime <= rawSt + 0.35).pop();
                const nextAdj = sortedPost.find((l) => l.startTime >= rawSt + 0.25 && l.startTime <= rawEt + 2.5);
                if (prevAdj && sub.length >= 3) {
                  const prevEndToks = tokenizeLyricWords(prevAdj.text || "").map(normWordTok).filter(Boolean);
                  for (let k = Math.min(2, prevEndToks.length, sub.length - 2); k >= 1; k--) {
                    const tail = prevEndToks.slice(-k);
                    const head = sub.slice(0, k).map((w) => normWordTok(w.text));
                    if (tail.every((t, idx) => t && t === head[idx])) {
                      sub = sub.slice(k);
                      break;
                    }
                  }
                }
                if (nextAdj && sub.length >= 3) {
                  const nextStartToks = tokenizeLyricWords(nextAdj.text || "").map(normWordTok).filter(Boolean);
                  for (let k = Math.min(2, nextStartToks.length, sub.length - 2); k >= 1; k--) {
                    const head = nextStartToks.slice(0, k);
                    const tail = sub.slice(-k).map((w) => normWordTok(w.text));
                    if (head.every((t, idx) => t && t === tail[idx])) {
                      sub = sub.slice(0, -k);
                      break;
                    }
                  }
                }
                if (sub.length < 2) continue;
                if (looksLikePureDjStutter(sub) || isWhisperHyphenOrVocalizationGibberish(sub)) continue;
                const txt = sub.map((w) => w.text).join(" ");
                if (WHISPER_HALLUCINATION_RE.test(txt)) continue;
                const st = sub[0].startTime;
                const et = sub[sub.length - 1].endTime;
                if (et < songMinSt || st > songMaxEt || et - st < 0.45) continue;
                const confs = sub.map((w) => w.confidence).filter((c) => typeof c === "number" && Number.isFinite(c));
                const avgC = confs.length > 0 ? confs.reduce((a, b) => a + b, 0) / confs.length : 0.78;
                if (avgC < 0.72) continue;
                if (vocalActivity) {
                  const actSec = vocalActivity.getActiveSeconds(st, et);
                  const actRatio = vocalActivity.getActiveRatio(st, et);
                  if (actSec < 0.45 || actRatio < 0.35 && actSec < 1) continue;
                }
                const overlapsAny = sortedPost.some((ln) => Math.min(ln.endTime, et) - Math.max(ln.startTime, st) > 0.18);
                if (overlapsAny) continue;
                const built = buildAcousticSyllableLine(sub, finalLines[0]?.role || "Nam", finalLines.length + postGapRecovered.length + 1);
                built._fromCloudAsrGap = true;
                postGapRecovered.push(built);
              }
            }
            if (postGapRecovered.length > 0) {
              postGapRecovered.sort((a, b) => a.startTime - b.startTime);
              let lastPlacedEnd = -1;
              for (let gIdx = 0; gIdx < postGapRecovered.length; gIdx++) {
                const gLine = postGapRecovered[gIdx];
                const prevNeighbor = sortedPost.filter((l) => l.endTime <= gLine.startTime + 0.15).pop();
                const nextNeighbor = sortedPost.find((l) => l.startTime >= gLine.startTime + 0.25);
                const nextGapLine = postGapRecovered[gIdx + 1];
                const lowerBound = Math.max(
                  prevNeighbor ? prevNeighbor.endTime + 0.02 : 0,
                  lastPlacedEnd >= 0 ? lastPlacedEnd + 0.02 : 0
                );
                const upperBound = Math.min(
                  nextNeighbor ? nextNeighbor.startTime - 0.02 : gLine.endTime + 0.5,
                  nextGapLine ? nextGapLine.startTime - 0.02 : gLine.endTime + 0.5
                );
                const rLo = Math.max(lowerBound, gLine.startTime - 0.25);
                const rHi = Math.min(upperBound, gLine.endTime + 0.35);
                let placed = gLine;
                if (rHi > rLo + 0.35) {
                  const regAligned = await runCtcForcedAligner(aiAudioPath, [gLine], "region", effectiveKtvLeadMs, jobId, void 0, {
                    ctcEngine: effectiveCtcEngine,
                    regionStart: rLo,
                    regionEnd: rHi,
                    beatAudioPath,
                    disableBeatSnap: Boolean(req.body?.disableBeatSnap),
                    disableAcousticOnset: Boolean(req.body?.disableAcousticOnset),
                    priority: effectiveIsBatch ? -3 : 12
                  }).catch(() => null);
                  if (regAligned && regAligned.length > 0 && regAligned[0].syllables?.length) {
                    placed = { ...regAligned[0], _fromCloudAsrGap: true };
                  }
                }
                lastPlacedEnd = Math.max(lastPlacedEnd, placed.endTime || gLine.endTime);
                finalLines.push(placed);
                cloudGapRecoveredCount++;
              }
              finalLines.sort((a, b) => a.startTime - b.startTime);
              finalLines.forEach((l, idx) => {
                l.lineIndex = idx + 1;
              });
            }
          }
          ctcAsrFusedCount = ctcLines.filter((l) => l._asrFusedApplied).length;
          const fusionNotes = [];
          if (ctcAsrFusedCount > 0) fusionNotes.push(`sửa ${ctcAsrFusedCount} câu theo giọng hát`);
          if (cloudGapRecoveredCount > 0) fusionNotes.push(`+${cloudGapRecoveredCount} câu từ Cloud ASR`);
          const fusionLabel = asrEngineLabel.includes("ElevenLabs") ? "Hợp nhất Scribe" : asrEngineLabel.includes("Gemini") ? "Hợp nhất Gemini" : "Hợp nhất giọng hát";
          const fusionSuffix = fusionNotes.length > 0 ? ` · ${fusionLabel} (${fusionNotes.join(", ")})` : "";
          methodUsed += ` + ${effectiveCtcEngine === "wav2vec2_en" ? "Karamax Sync Global" : "Karamax Sync Pro"} (±14ms${fusionSuffix})`;
        }
      } else if (skipCtcFastCloud) {
        const fastFusionNotes = [];
        if (directAsrFusedCount > 0) fastFusionNotes.push(`sửa ${directAsrFusedCount} câu theo giọng hát`);
        if (cloudGapRecoveredCount > 0) fastFusionNotes.push(`+${cloudGapRecoveredCount} câu`);
        methodUsed += fastFusionNotes.length > 0 ? ` (Chế độ Nhanh · Hợp nhất ${fastFusionNotes.join(", ")})` : " (Chế độ Nhanh)";
      }
      finalLines = finalLines.map((l) => {
        const clean = { ...l };
        delete clean._isWhisperFallback;
        delete clean._transferredByAcousticDtw;
        delete clean._fromHoleRecovery;
        delete clean._asrAltText;
        delete clean._asrAltRole;
        delete clean._asrAltConfidence;
        delete clean._asrIsCloud;
        delete clean._asrIsCustom;
        delete clean._asrAltIsPureReplace;
        delete clean._asrFusedApplied;
        delete clean._fromCloudAsrGap;
        delete clean._fromCloudAsr;
        return clean;
      });
      finalLines = normalizeLyricsTimestamps(splitLongLyricLines(finalLines, 7));
      let selfCorrectionReport = null;
      if ((effectiveEnableSelfCorrection || effectiveEnableSelfLearning) && !isPlainFallback && finalLines.length > 0) {
        try {
          const beatPathForPass2 = resolveBeatAudioPath(req.body, targetAudio);
          const scRes = await runPass2SelfCorrection({
            vocalsPath: aiAudioPath,
            lines: finalLines,
            vocalActivity,
            primaryCtcEngine: effectiveCtcEngine,
            ktvLeadMs: effectiveKtvLeadMs,
            beatAudioPath: beatPathForPass2,
            jobId,
            allowTextFixes: lyricSource !== "custom-paste" && lyricSource !== "custom",
            enableSelfCorrection: effectiveEnableSelfCorrection && enableForcedAlign !== false && !skipCtcFastCloud,
            enableSelfLearning: effectiveEnableSelfLearning,
            onProgress: (pct, msg) => ctx.updateJobProgress(jobId, { lyricsProgress: pct, lyricsMsg: msg }),
            runRegionAligner: async ({ vocalsPath: vp, lines: sliceLines, regionStart, regionEnd, ctcEngine: eng, ktvLeadMs: lead, beatAudioPath: bp, jobId: jid }) => {
              return runCtcForcedAligner(vp, sliceLines, "region", lead, jid, void 0, {
                ctcEngine: eng,
                regionStart,
                regionEnd,
                beatAudioPath: bp,
                priority: effectiveIsBatch ? -2 : 13
              });
            }
          });
          if (scRes?.lines && scRes.lines.length > 0) {
            finalLines = normalizeLyricsTimestamps(scRes.lines);
            selfCorrectionReport = scRes.report;
            const scParts = [];
            if (scRes.report.repairedLines > 0) scParts.push(`sửa ${scRes.report.repairedLines} câu`);
            if (scRes.report.tailsExtended > 0) scParts.push(`kéo ${scRes.report.tailsExtended} chữ ngân`);
            if (scRes.report.lexiconFixedCount > 0) scParts.push(`sửa ${scRes.report.lexiconFixedCount} từ`);
            if (Math.abs(scRes.report.appliedStartBiasMs) >= 5) {
              scParts.push(`học nhịp ${scRes.report.appliedStartBiasMs > 0 ? "+" : ""}${scRes.report.appliedStartBiasMs}ms`);
            }
            if (scParts.length > 0) {
              methodUsed += ` + Tự tối ưu Lượt 2 (${scParts.join(" · ")})`;
            }
          }
        } catch {
        }
      }
      let cloudDistillationReport = null;
      if (effectiveEnableSelfLearning && effectiveEnableCloudDistillation && (cloudTeacherRun || cloudRescueRun)) {
        try {
          const activeCloud = cloudTeacherRun || cloudRescueRun;
          const distRes = learnFromCloudTeacherRun({
            provider: activeCloud.provider,
            modelUsed: activeCloud.modelUsed,
            mode: activeCloud.mode,
            songTitle: songHint,
            vocalsPath: aiAudioPath,
            audioSourcePath: String(req.body?.audioPath || ""),
            teacherLines: activeCloud.lines,
            studentWhisperLines: activeCloud.studentWhisperLines || [],
            ctcAlignedLines: ctcPass1Snapshot || [],
            officialLines: finalLines,
            ktvLeadMs: effectiveKtvLeadMs
          });
          if (distRes?.ok) {
            cloudDistillationReport = {
              provider: distRes.provider,
              mode: distRes.mode,
              wordDurSamples: distRes.wordDurSamples,
              phoneticAliasesLearned: distRes.phoneticAliasesLearned,
              hotwordsLearned: distRes.hotwordsLearned,
              teacherTimingDeltas: distRes.teacherTimingDeltas,
              meanTeacherDeltaMs: distRes.meanTeacherDeltaMs
            };
            const dParts = [];
            if (distRes.wordDurSamples > 0) dParts.push(`+${distRes.wordDurSamples} mẫu tách từ`);
            if (distRes.phoneticAliasesLearned > 0) dParts.push(`+${distRes.phoneticAliasesLearned} dò âm`);
            if (distRes.hotwordsLearned > 0) dParts.push(`+${distRes.hotwordsLearned} từ khóa`);
            if (dParts.length > 0) {
              const pName = distRes.provider === "elevenlabs" ? "ElevenLabs" : "Gemini";
              methodUsed += ` + Tự học từ ${pName} (${dParts.join(" · ")})`;
            }
          }
        } catch {
        }
      }
      ctx.updateJobProgress(jobId, { lyricsProgress: 100, lyricsMsg: "Lyrics alignment complete!" });
      return res.json({
        success: true,
        elapsedSeconds: ((Date.now() - tStart) / 1e3).toFixed(1),
        modelUsed: `${methodUsed}${geminiFallbackNotice}${req.body?._smartLyricNote ? ` · ${req.body._smartLyricNote}` : ""}`,
        mashupSegments,
        selfCorrectionReport,
        cloudDistillationReport,
        lines: finalLines
      });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: ctx.redactSecretText(err instanceof Error ? err.message : String(err), effectiveGeminiKey)
      });
    } finally {
      ctx.releaseExtraSecrets(reqSecrets);
      ctx.releaseActiveSession(lyricsSessionRef);
      if (hintJsonPath && fs76.existsSync(hintJsonPath)) {
        try {
          fs76.unlinkSync(hintJsonPath);
        } catch {
        }
      }
    }
  });
}

// server/brain/routes/aiLearningRoutes.mjs
import { addManualLexiconRule, buildLearningSummary, deleteLexiconRule, learnFromCloudTeacherRun as learnFromCloudTeacherRun2, learnFromUserCorrection, resetLearningMemory } from "./aiSelfLearning.mjs";
function registerAiLearningRoutes(router, ctx) {
  router.get("/api/ai/learning/status", (_req, res) => {
    try {
      return res.json({ success: true, summary: buildLearningSummary() });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/record", (req, res) => {
    try {
      const result = learnFromUserCorrection(req.body || {});
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/distill-cloud", (req, res) => {
    try {
      const result = learnFromCloudTeacherRun2(req.body || {});
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/lexicon", (req, res) => {
    try {
      const body = req.body || {};
      const result = body.action === "delete" ? deleteLexiconRule({ type: body.type, key: body.key }) : addManualLexiconRule({ wrong: body.wrong, right: body.right, hotword: body.hotword });
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
  router.post("/api/ai/learning/reset", (req, res) => {
    try {
      const result = resetLearningMemory({ clearDataset: Boolean(req.body?.clearDataset) });
      return res.json({ success: Boolean(result.ok), ...result });
    } catch (err) {
      return res.status(500).json({ success: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

// server/brain/routes/aiAlign.mjs
function createAiAlignRouter(ctx) {
  const router = Router8();
  router.use((req, _res, next) => {
    try {
      if (req.method === "POST" && String(req.path || req.url || "").startsWith("/api/ai/") && req.body && typeof req.body === "object") {
        normalizeMashupLyricsBody(req.body);
      }
    } catch {
    }
    next();
  });
  const runners = createAiWorkerRunners(ctx);
  registerAiRegionRoutes(router, ctx, runners);
  registerAiLyricsRoute(router, ctx, runners);
  registerAiLearningRoutes(router, ctx);
  return router;
}

// server/index.mjs
var SAYASUB_NOT_FOUND_ERROR = "Không tìm thấy trình mở tệp (SayaSub2.exe) trên máy.";
function isAllowedLocalOrigin(origin) {
  if (!origin || origin === "null") return true;
  if (origin.startsWith("file://")) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
}
function createAppTokenAuthMiddleware(expectedToken) {
  const tokenStr = String(expectedToken || "").trim();
  const skipAuth = process.env.KARASTUDIO_DEV_NO_AUTH === "1" || !tokenStr;
  const expectedBuf = tokenStr ? Buffer.from(tokenStr, "utf8") : null;
  return (req, res, next) => {
    if (skipAuth || req.method === "OPTIONS") return next();
    const rawHeader = req.headers["x-app-token"];
    const provided = Array.isArray(rawHeader) ? String(rawHeader[0] || "") : String(rawHeader || "");
    if (!provided || !expectedBuf) {
      return res.status(401).json({ ok: false, error: "Unauthorized: missing X-App-Token" });
    }
    const providedBuf = Buffer.from(provided, "utf8");
    if (providedBuf.length !== expectedBuf.length || !crypto8.timingSafeEqual(providedBuf, expectedBuf)) {
      return res.status(401).json({ ok: false, error: "Unauthorized: invalid X-App-Token" });
    }
    return next();
  };
}
function createServerApp(options) {
  const projectRoot = options?.projectRoot || process.env.KARASTUDIO_PROJECT_ROOT || path23.resolve(path23.dirname(fileURLToPath2(import.meta.url)), "..");
  const apiToken = options?.apiToken !== void 0 ? options.apiToken : process.env.KARASTUDIO_API_TOKEN || "";
  const ctx = createServerContext({
    projectRoot,
    sayaSubNotFoundError: SAYASUB_NOT_FOUND_ERROR
  });
  const app = express();
  app.use(cors({
    origin: (origin, callback) => {
      if (isAllowedLocalOrigin(origin)) return callback(null, true);
      return callback(null, false);
    },
    exposedHeaders: ["Content-Range", "Accept-Ranges", "X-Sample-Rate", "X-Channels", "X-Samples-Count"]
  }));
  const authMiddleware = createAppTokenAuthMiddleware(apiToken);
  app.use(["/api", "/temp", "/output"], authMiddleware);
  app.use(express.json({ limit: "50mb" }));
  app.use(express.text({ limit: "50mb", type: "text/plain" }));
  app.use(express.urlencoded({ extended: true, limit: "50mb" }));
  app.use("/temp", (req, res, next) => {
    if (req.method !== "GET" || !req.headers.range) return next();
    const rel = decodeURIComponent(String(req.path || "").replace(/^\/+/, ""));
    if (!rel || !/\.(wav|mp3|flac|m4a|ogg|aac|opus|mp4|mov|mkv|webm)$/i.test(rel)) return next();
    const roots = [path23.resolve(ctx.tempDir), path23.resolve(path23.join(ctx.projectRoot, "temp"))];
    for (const rootDir of roots) {
      const full = path23.resolve(rootDir, rel);
      if ((full === rootDir || full.startsWith(rootDir + path23.sep)) && fs20.existsSync(full)) {
        req.query = { ...req.query, path: full };
        return streamLocalMedia(req, res);
      }
    }
    return next();
  });
  app.use("/temp", express.static(ctx.tempDir));
  app.use("/temp", express.static(path23.join(ctx.projectRoot, "temp")));
  app.use("/output", express.static(ctx.outputDir));
  app.use(createSystemRouter(ctx));
  app.use(createAccountRouter(ctx));
  app.use(createRuntimeRouter(ctx));
  app.use(createUpdateRouter(ctx));
  app.use(createProjectsRouter(ctx));
  app.use(createMediaRouter(ctx));
  app.use(createAiLocalRouter(ctx));
  app.use((req, res, next) => {
    if (req.method === "POST" && /^\/api\/ai\/(lyrics-align|gemini-lyrics|realign-region|transcribe-region|forced-align)(?:\?|$)/i.test(req.path)) {
      const origJson = res.json.bind(res);
      res.json = (payload) => {
        try {
          const ok = payload && payload.ok !== false && payload.success !== false;
          const lines = Array.isArray(payload?.lines) ? payload.lines : Array.isArray(payload?.lyricsLines) ? payload.lyricsLines : [];
          if (ok && lines.length > 0 && ctx.accountStore) {
            ctx.accountStore.recordAiUsage({
              projectId: req.body?.projectId || "",
              vocalsPath: req.body?.vocalsPath || req.body?.audioPath || "",
              videoPath: req.body?.videoPath || "",
              songTitle: req.body?.songTitle || req.body?.videoTitle || req.body?.fileName || "",
              aiReceipt: payload?.aiReceipt || "",
              source: payload?.cloudMode ? "karamax_cloud_ai" : "karamax_ai"
            });
          }
        } catch {
        }
        return origJson(payload);
      };
    }
    return next();
  });
  const cloudAlignRouter = createCloudAlignRouter(ctx);
  app.use((req, res, next) => {
    const cfg = ctx.loadConfig();
    if (cfg?.useCloudAlign || process.env.KARASTUDIO_USE_CLOUD_ALIGN === "1") {
      return cloudAlignRouter(req, res, next);
    }
    return next();
  });
  app.use(createAiAlignRouter(ctx));
  app.use(createExportRouter(ctx));
  app.use(createStreamExportRouter(ctx));
  app.use((err, _req, res, _next) => {
    const status = Number.isInteger(err?.statusCode) ? err.statusCode : Number.isInteger(err?.status) ? err.status : 500;
    const rawMsg = err instanceof Error ? err.message : String(err || "Internal server error");
    const safeMsg = typeof ctx.redactSecretText === "function" ? ctx.redactSecretText(rawMsg) : rawMsg;
    console.error(`[Karamax Backend Error ${status}]`, safeMsg);
    if (!res.headersSent) {
      res.status(status).json({ ok: false, error: safeMsg });
    }
  });
  return {
    app,
    projectRoot: ctx.projectRoot,
    dataRoot: ctx.dataRoot,
    tempDir: ctx.tempDir,
    outputDir: ctx.outputDir,
    accountStore: ctx.accountStore,
    licenseGuard: ctx.licenseGuard,
    pythonDaemon: ctx.pythonDaemon,
    updateJobProgress: ctx.updateJobProgress,
    terminateAllSubprocesses: ctx.terminateAllSubprocesses
  };
}
var utilityServerStarted = false;
function startBackendServerFromUtility() {
  if (utilityServerStarted) return;
  utilityServerStarted = true;
  process.on("uncaughtException", (err) => {
    console.error("[Karamax Backend] Uncaught exception:", err?.stack || err);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[Karamax Backend] Unhandled rejection:", reason);
  });
  const PORT = parseInt(process.env.PORT || "3008", 10);
  const instance = createServerApp();
  const server = instance.app.listen(PORT, "127.0.0.1", () => {
    console.log(`[Karamax] Backend listening on http://127.0.0.1:${PORT}`);
    try {
      process.parentPort?.postMessage({ type: "ready", port: PORT });
    } catch {
    }
  });
  server.timeout = 0;
  server.keepAliveTimeout = 6e5;
  server.headersTimeout = 605e3;
  const gracefulExit = () => {
    try {
      instance.terminateAllSubprocesses();
    } catch {
    }
    try {
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1200).unref();
  };
  process.on("SIGINT", gracefulExit);
  process.on("SIGTERM", gracefulExit);
  try {
    process.parentPort?.on("message", (event) => {
      if (event?.data?.type === "shutdown") {
        gracefulExit();
      }
    });
  } catch {
  }
  return { server, instance };
}
var isDirectRun = process.argv[1] && path23.resolve(process.argv[1]).toLowerCase() === path23.resolve(fileURLToPath2(import.meta.url)).toLowerCase();
if (isDirectRun) {
  startBackendServerFromUtility();
}
export {
  SAYASUB_NOT_FOUND_ERROR,
  createServerApp,
  isAllowedLocalOrigin,
  startBackendServerFromUtility
};
