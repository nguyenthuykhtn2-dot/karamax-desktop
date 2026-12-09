// Encrypted Local Account, Device Fingerprint, Clock-Guard & AI-Receipt Store
// Persists sensitive tokens (accessToken, maxSeenUtcMs) via secretStore DPAPI AES-256-GCM
// into %APPDATA%\KaraStudioAI_Data\account.json with atomic UTF-8 writes.

import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { isAllowedCommercialApiUrl } from "./licenseGuard.mjs";
import { decryptSecretValue, encryptSecretValue, writeFileAtomicUtf8 } from "./secretStore.mjs";

const IS_COMMERCIAL_STORE = typeof __KARAMAX_COMMERCIAL__ !== "undefined" && Boolean(__KARAMAX_COMMERCIAL__);
const DEFAULT_COMMERCIAL_CLOUD_URL = typeof __KARAMAX_DEFAULT_API_URL__ === "string" && __KARAMAX_DEFAULT_API_URL__
  ? __KARAMAX_DEFAULT_API_URL__
  : "https://api.karamax.vn";

const MAX_CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000;
const CLOCK_PERSIST_INTERVAL_MS = 15 * 1000;
const MAX_AI_RECEIPT_ENTRIES = 80;

export function normalizeMediaKey(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/[\\/]/.test(s)) {
    return path.basename(s).toLowerCase().replace(/\.(mp4|mov|mkv|webm|wav|flac|mp3|m4a|aac|ogg)$/i, "").trim();
  }
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function readOrCreateDeviceSalt(dataRoot) {
  const saltPath = path.join(dataRoot, ".device_id");
  try {
    if (fs.existsSync(saltPath)) {
      const existing = fs.readFileSync(saltPath, "utf8").trim();
      if (/^[a-f0-9]{32,64}$/i.test(existing)) return existing;
    }
  } catch {
    // regenerate below
  }
  const fresh = crypto.randomBytes(24).toString("hex");
  try {
    writeFileAtomicUtf8(saltPath, fresh);
  } catch {
    // fallback in memory
  }
  return fresh;
}

export function computeDeviceHash(dataRoot) {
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
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function createAccountStore({ dataRoot, loadConfig }) {
  const accountPath = path.join(dataRoot, "account.json");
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
    aiReceipts: {},
    dailyFreeExports: { date: "", count: 0 }
  };

  function getUtcDateKey(nowMs = Date.now()) {
    return new Date(nowMs).toISOString().slice(0, 10);
  }

  function loadFromDisk() {
    try {
      if (!fs.existsSync(accountPath)) return;
      const disk = JSON.parse(fs.readFileSync(accountPath, "utf8"));
      if (!disk || typeof disk !== "object") return;
      const decryptedAccess = decryptSecretValue(String(disk.accessToken || ""));
      const decryptedClockStr = decryptSecretValue(String(disk.maxSeenUtcEnc || ""));
      const parsedClock = Number(decryptedClockStr || disk.maxSeenUtcMs || 0);
      let dailyFreeExports = { date: "", count: 0 };
      try {
        const decDaily = decryptSecretValue(String(disk.dailyFreeExportsEnc || ""));
        if (decDaily) {
          const parsedDaily = JSON.parse(decDaily);
          if (parsedDaily && typeof parsedDaily.date === "string" && Number.isFinite(Number(parsedDaily.count))) {
            dailyFreeExports = { date: parsedDaily.date, count: Math.max(0, Math.floor(Number(parsedDaily.count))) };
          }
        }
      } catch {
        // ignore corrupted daily counter
      }
      state = {
        cloudApiUrl: String(disk.cloudApiUrl || "").trim(),
        accessToken: decryptedAccess,
        licenseToken: String(disk.licenseToken || "").trim(),
        ed25519PublicKeyPem: String(disk.ed25519PublicKeyPem || "").trim(),
        user: disk.user && typeof disk.user === "object" ? disk.user : null,
        devices: Array.isArray(disk.devices) ? disk.devices : [],
        maxSeenUtcMs: Number.isFinite(parsedClock) && parsedClock > 0 ? parsedClock : 0,
        lastSyncAt: Number(disk.lastSyncAt) || 0,
        aiReceipts: disk.aiReceipts && typeof disk.aiReceipts === "object" ? disk.aiReceipts : {},
        dailyFreeExports
      };
    } catch {
      // ignore corrupted file; keep clean defaults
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
      dailyFreeExportsEnc: state.dailyFreeExports?.date
        ? encryptSecretValue(JSON.stringify(state.dailyFreeExports))
        : "",
      lastSyncAt: state.lastSyncAt || 0,
      aiReceipts: state.aiReceipts || {}
    };
    writeFileAtomicUtf8(accountPath, JSON.stringify(payload, null, 2));
  }

  loadFromDisk();

  const isLoopbackUrl = (u) => /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(u || "").trim());
  const isLegacySslipUrl = (u) => /^https?:\/\/161-248-146-167\.sslip\.io(?:\/|$)/i.test(String(u || "").trim());

  function getCloudApiUrl() {
    if (IS_COMMERCIAL_STORE) {
      const preferOfficialDomain = !isLegacySslipUrl(DEFAULT_COMMERCIAL_CLOUD_URL);
      if (
        state.cloudApiUrl &&
        !isLoopbackUrl(state.cloudApiUrl) &&
        !(preferOfficialDomain && isLegacySslipUrl(state.cloudApiUrl)) &&
        isAllowedCommercialApiUrl(state.cloudApiUrl)
      ) {
        return state.cloudApiUrl.replace(/\/+$/, "");
      }
      const cfg = typeof loadConfig === "function" ? loadConfig() : {};
      const cfgUrl = String(cfg?.cloudApiUrl || "").trim();
      if (
        cfgUrl &&
        !isLoopbackUrl(cfgUrl) &&
        !(preferOfficialDomain && isLegacySslipUrl(cfgUrl)) &&
        isAllowedCommercialApiUrl(cfgUrl)
      ) {
        return cfgUrl.replace(/\/+$/, "");
      }
      return DEFAULT_COMMERCIAL_CLOUD_URL.replace(/\/+$/, "");
    }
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
    if (IS_COMMERCIAL_STORE && clean && !isAllowedCommercialApiUrl(clean)) {
      throw new Error("Địa chỉ máy chủ không thuộc hệ thống Karamax chính thức.");
    }
    state.cloudApiUrl = clean;
    saveToDisk();
    return getCloudApiUrl();
  }

  function getEd25519PublicKeyPem() {
    if (!IS_COMMERCIAL_STORE) {
      const envPem = String(process.env.KARASTUDIO_LICENSE_PUBLIC_KEY_PEM || "").replace(/\\n/g, "\n").trim();
      if (envPem) return envPem;
    }
    return String(state.ed25519PublicKeyPem || "").trim();
  }

  function setEd25519PublicKeyPem(pem) {
    if (IS_COMMERCIAL_STORE) return;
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
        // non-fatal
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
    if (user !== undefined) state.user = user;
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
      // non-fatal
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

  function getFreeExportsUsedToday(nowMs = Date.now()) {
    const today = getUtcDateKey(nowMs);
    const localCnt = state.dailyFreeExports?.date === today ? Math.max(0, Number(state.dailyFreeExports.count) || 0) : 0;
    const cloudCnt = Math.max(0, Number(state.user?.freeExportsUsedToday) || 0);
    return Math.max(localCnt, cloudCnt);
  }

  function recordFreeExportToday(authoritativeCount = null, nowMs = Date.now()) {
    const today = getUtcDateKey(nowMs);
    const cur = state.dailyFreeExports?.date === today ? Math.max(0, Number(state.dailyFreeExports.count) || 0) : 0;
    const next = Number.isFinite(Number(authoritativeCount)) && authoritativeCount !== null
      ? Math.max(cur, Math.floor(Number(authoritativeCount)))
      : cur + 1;
    state.dailyFreeExports = { date: today, count: next };
    if (state.user && typeof state.user === "object") {
      state.user = { ...state.user, freeExportsUsedToday: next };
    }
    try {
      saveToDisk();
    } catch {
      // non-fatal
    }
    return next;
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
    getDevices: () => (Array.isArray(state.devices) ? state.devices : []),
    getLastSyncAt: () => state.lastSyncAt || 0,
    getFreeExportsUsedToday,
    recordFreeExportToday,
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
