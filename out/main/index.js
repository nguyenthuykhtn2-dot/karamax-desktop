"use strict";
const electron = require("electron");
const child_process = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const APP_NAME = "Karamax";
const SERVER_PORT = parseInt(process.env.PORT || "3008", 10);
const API_TOKEN = crypto.randomBytes(32).toString("hex");
const BACKEND_LOG_MAX_BYTES = 5 * 1024 * 1024;
const MAX_RESTARTS_PER_MIN = 3;
let activePort = SERVER_PORT;
let securityHooksAttached = false;
let backendRestartTimes = [];
let cachedMasterKeyHex = "";
const VIDEO_EXTENSIONS = ["mp4", "mkv", "avi", "mov", "webm", "ts", "m4v", "flv", "wmv", "mpg", "mpeg"];
const VIDEO_EXT_SET = new Set(VIDEO_EXTENSIONS.map((e) => `.${e}`));
const AUDIO_EXTENSIONS = [
  "mp3", "wav", "flac", "m4a", "aac", "ogg", "oga", "opus", "wma",
  "aiff", "aif", "aifc", "alac", "mka", "ac3", "dts", "amr", "ape",
  "wv", "caf", "mp2", "weba", "m4b", "m4r", "au", "snd", "ra"
];
const AUDIO_EXT_SET = new Set(AUDIO_EXTENSIONS.map((e) => `.${e}`));
const LYRIC_SIBLING_PRIORITY = [".kmx", ".ass", ".lrc", ".srt", ".txt"];
electron.app.setName(APP_NAME);
if (process.platform === "win32") {
  electron.app.setAppUserModelId("app.karamax.vn");
}
const customUserData = (process.env.KARASTUDIO_USER_DATA || "").trim();
const dedicatedUserData = customUserData
  ? path.resolve(customUserData)
  : path.join(electron.app.getPath("appData"), "KaraStudioAI_Data");
const logsDir = path.join(dedicatedUserData, "logs");
const backendLogPath = path.join(logsDir, "backend.log");
const keystorePath = path.join(dedicatedUserData, ".keystore.dpapi");
fs.mkdirSync(dedicatedUserData, { recursive: true });
fs.mkdirSync(logsDir, { recursive: true });
electron.app.setPath("userData", dedicatedUserData);
const gotLock = electron.app.requestSingleInstanceLock();
if (!gotLock) {
  electron.app.quit();
  process.exit(0);
}
electron.app.commandLine.appendSwitch("js-flags", "--max-old-space-size=4096");
electron.app.commandLine.appendSwitch("ignore-gpu-blocklist");
electron.app.commandLine.appendSwitch("enable-accelerated-video-decode");
let mainWindow = null;
let splashWindow = null;
let splashShownAt = 0;
let serverProc = null;
let isTerminating = false;
function getProjectRoot() {
  if (electron.app.isPackaged) {
    return electron.app.getAppPath();
  }
  return path.resolve(__dirname, "..", "..");
}
function getUnpackedRoot(projectRoot) {
  if (/\.asar$/i.test(projectRoot)) {
    const candidate = projectRoot.replace(/\.asar$/i, ".asar.unpacked");
    if (fs.existsSync(candidate)) return candidate;
    return path.dirname(projectRoot);
  }
  return projectRoot;
}
function checkPortOpen(port, timeoutMs = 100) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
    sock.connect(port, "127.0.0.1");
  });
}
function killTree(pid) {
  try {
    if (process.platform === "win32") {
      child_process.execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore", timeout: 2e3 });
    } else {
      process.kill(-pid, "SIGKILL");
    }
  } catch {
  }
}
async function collectGpuFingerprint() {
  try {
    const info = await Promise.race([
      electron.app.getGPUInfo("basic"),
      new Promise((resolve) => setTimeout(() => resolve(null), 3e3))
    ]);
    const devices = Array.isArray(info?.gpuDevice) ? info.gpuDevice : [];
    const filtered = devices.filter((d) => {
      const vid = Number(d?.vendorId || 0);
      return vid !== 0x1414 && vid !== 5140;
    });
    const list = filtered.length > 0 ? filtered : devices;
    if (list.length === 0) return "";
    return list.map((d) => {
      const v = Number(d?.vendorId || 0).toString(16);
      const dev = Number(d?.deviceId || 0).toString(16);
      const drv = String(d?.driverVersion || "").trim();
      return `${v}:${dev}:${drv}`;
    }).sort().join("|");
  } catch {
    return "";
  }
}
function appendBackendLog(source, chunk) {
  try {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk || "");
    if (!text) return;
    if (!electron.app.isPackaged) {
      if (source === "stderr") process.stderr.write(text);
      else process.stdout.write(text);
    }
    fs.mkdirSync(logsDir, { recursive: true });
    try {
      if (fs.existsSync(backendLogPath) && fs.statSync(backendLogPath).size >= BACKEND_LOG_MAX_BYTES) {
        const rotated = `${backendLogPath}.1`;
        try {
          if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        } catch {
        }
        fs.renameSync(backendLogPath, rotated);
      }
    } catch {
    }
    const stamp = new Date().toISOString();
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const formatted = lines
      .map((line, idx) => (idx === lines.length - 1 && line === "" ? "" : `[${stamp}] [${source}] ${line}\n`))
      .join("");
    if (formatted) {
      fs.appendFileSync(backendLogPath, formatted, "utf8");
    }
  } catch {
  }
}
function ensureSecretMasterKey() {
  if (cachedMasterKeyHex) return cachedMasterKeyHex;
  try {
    if (!electron.safeStorage || !electron.safeStorage.isEncryptionAvailable()) {
      appendBackendLog("main", "safeStorage DPAPI unavailable on this system; BYOK keys will not use DPAPI wrapper.");
      return "";
    }
    if (fs.existsSync(keystorePath)) {
      const encBuf = fs.readFileSync(keystorePath);
      const decrypted = electron.safeStorage.decryptString(encBuf).trim();
      if (/^[0-9a-fA-F]{64}$/.test(decrypted)) {
        cachedMasterKeyHex = decrypted;
        return cachedMasterKeyHex;
      }
    }
    const freshHex = crypto.randomBytes(32).toString("hex");
    const encBuf = electron.safeStorage.encryptString(freshHex);
    const tmpPath = `${keystorePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, encBuf);
    fs.renameSync(tmpPath, keystorePath);
    cachedMasterKeyHex = freshHex;
    return cachedMasterKeyHex;
  } catch (err) {
    appendBackendLog("main", `Failed to initialize DPAPI master key: ${err instanceof Error ? err.message : String(err)}`);
    return "";
  }
}
function isPortAvailableToBind(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.unref();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, "127.0.0.1");
  });
}
async function findFreePort(startPort, maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    const candidate = startPort + i;
    if (await isPortAvailableToBind(candidate)) {
      return candidate;
    }
  }
  return startPort;
}
function attachLocalApiSecurityHooks() {
  if (securityHooksAttached) return;
  securityHooksAttached = true;
  if (activePort !== SERVER_PORT) {
    const oldFilter = {
      urls: [`http://127.0.0.1:${SERVER_PORT}/*`, `http://localhost:${SERVER_PORT}/*`]
    };
    electron.session.defaultSession.webRequest.onBeforeRequest(oldFilter, (details, callback) => {
      callback({
        redirectURL: details.url.replace(new RegExp(`:${SERVER_PORT}(?=/|\\?|$)`), `:${activePort}`)
      });
    });
  }
  const activeFilter = {
    urls: [`http://127.0.0.1:${activePort}/*`, `http://localhost:${activePort}/*`]
  };
  electron.session.defaultSession.webRequest.onBeforeSendHeaders(activeFilter, (details, callback) => {
    details.requestHeaders["X-App-Token"] = API_TOKEN;
    callback({ requestHeaders: details.requestHeaders });
  });
}
function probeBackendHealth(port) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/system/health",
        method: "GET",
        headers: { "X-App-Token": API_TOKEN },
        timeout: 800
      },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}
async function waitForBackendHealth(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !isTerminating) {
    if (await probeBackendHealth(port)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
function requestGracefulShutdown(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    try {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/system/shutdown",
          method: "POST",
          headers: {
            "X-App-Token": API_TOKEN,
            "Content-Length": "0"
          },
          timeout: timeoutMs
        },
        (res) => {
          res.resume();
          res.on("end", () => {
            clearTimeout(timer);
            finish();
          });
        }
      );
      req.on("timeout", () => {
        req.destroy();
        clearTimeout(timer);
        finish();
      });
      req.on("error", () => {
        clearTimeout(timer);
        finish();
      });
      req.end();
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
}
async function startBackendServer() {
  if (isTerminating) return;
  if (!securityHooksAttached) {
    activePort = await findFreePort(SERVER_PORT);
    attachLocalApiSecurityHooks();
  }
  const projectRoot = getProjectRoot();
  const unpackedRoot = getUnpackedRoot(projectRoot);
  const safeCwd = fs.existsSync(unpackedRoot) ? unpackedRoot : path.dirname(projectRoot);
  const utilityBootstrap = path.join(projectRoot, "out", "server", "utilityBootstrap.cjs");
  const bundledServer = path.join(projectRoot, "out", "server", "index.mjs");
  const devServer = path.join(projectRoot, "server", "index.mjs");
  const gpuFingerprint = await collectGpuFingerprint();
  const masterKeyHex = ensureSecretMasterKey();
  const env = {
    ...process.env,
    PORT: String(activePort),
    KARASTUDIO_API_TOKEN: API_TOKEN,
    ...masterKeyHex ? { KARASTUDIO_SECRET_KEY: masterKeyHex } : {},
    KARASTUDIO_PROJECT_ROOT: projectRoot,
    KARASTUDIO_UNPACKED_ROOT: unpackedRoot,
    KARASTUDIO_USER_DATA: dedicatedUserData,
    KARASTUDIO_UTILITY_PROCESS: "1",
    ...electron.app.isPackaged ? { KARAMAX_INSTALL_DIR: path.dirname(process.execPath) } : {},
    ...gpuFingerprint ? { KARASTUDIO_GPU_FINGERPRINT: gpuFingerprint } : {}
  };
  delete env.ELECTRON_RUN_AS_NODE;
  appendBackendLog(
    "main",
    `Starting Karamax backend via utilityProcess.fork on 127.0.0.1:${activePort} (packaged=${electron.app.isPackaged}, asar=${/\.asar$/i.test(projectRoot)})`
  );
  const targetScript = fs.existsSync(utilityBootstrap)
    ? utilityBootstrap
    : fs.existsSync(bundledServer)
      ? bundledServer
      : devServer;
  serverProc = electron.utilityProcess.fork(targetScript, [], {
    cwd: safeCwd,
    env,
    stdio: "pipe",
    serviceName: "KaramaxBackend"
  });
  if (serverProc.stdout) {
    serverProc.stdout.on("data", (chunk) => appendBackendLog("stdout", chunk));
  }
  if (serverProc.stderr) {
    serverProc.stderr.on("data", (chunk) => appendBackendLog("stderr", chunk));
  }
  serverProc.on("message", (msg) => {
    if (msg && msg.type === "ready") {
      appendBackendLog("main", `Backend utilityProcess ready on port ${msg.port || activePort} (pid=${serverProc?.pid || 0})`);
    } else if (msg && msg.type === "quit-for-update") {
      appendBackendLog("main", `Graceful quit requested for auto-update (${msg.targetVersion || "new version"})`);
      void cleanQuit();
    }
  });
  serverProc.on("exit", (code) => {
    if (!isTerminating) {
      appendBackendLog("main", `Backend utilityProcess exited unexpectedly (code=${code})`);
      const now = Date.now();
      backendRestartTimes = backendRestartTimes.filter((ts) => now - ts < 60000);
      backendRestartTimes.push(now);
      if (backendRestartTimes.length > MAX_RESTARTS_PER_MIN) {
        appendBackendLog("main", `Restart limit (${MAX_RESTARTS_PER_MIN}/60s) exceeded. Stopping auto-restart.`);
        if (process.env.KARASTUDIO_HEADLESS_SMOKE !== "1") {
          electron.dialog.showErrorBox(
            `${APP_NAME} — Lỗi khởi chạy Backend`,
            `Dịch vụ nền của ${APP_NAME} đã dừng bất thường quá ${MAX_RESTARTS_PER_MIN} lần trong 1 phút.\n\nVui lòng kiểm tra file nhật ký tại:\n${backendLogPath}`
          );
        }
        return;
      }
      setTimeout(() => {
        if (!isTerminating) void startBackendServer();
      }, 1500);
    }
  });
  const healthy = await waitForBackendHealth(activePort, 10000);
  if (!healthy && !isTerminating) {
    appendBackendLog("main", `Warning: backend health check timed out on port ${activePort} after 10s`);
  }
}
async function cleanQuit() {
  if (isTerminating) return;
  isTerminating = true;
  if (splashWindow && !splashWindow.isDestroyed()) {
    try {
      splashWindow.destroy();
    } catch {
      // ignore
    }
    splashWindow = null;
  }
  appendBackendLog("main", "cleanQuit initiated: sending graceful shutdown...");
  await requestGracefulShutdown(activePort, 1500);
  if (serverProc) {
    try {
      serverProc.postMessage({ type: "shutdown" });
    } catch {
      // ignore
    }
    const pid = serverProc.pid;
    try {
      serverProc.kill();
    } catch {
      // ignore
    }
    if (pid) {
      killTree(pid);
    }
    serverProc = null;
  }
  electron.app.exit(0);
}
function findSiblingLyricFile(mediaFilePath, dirFilesCache) {
  try {
    const dir = path.dirname(mediaFilePath);
    const ext = path.extname(mediaFilePath);
    const stemLow = path.basename(mediaFilePath, ext).toLowerCase();
    let entries = dirFilesCache?.get(dir);
    if (!entries) {
      entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      if (dirFilesCache) dirFilesCache.set(dir, entries);
    }
    const candidates = new Map();
    for (const name of entries) {
      const eExt = path.extname(name).toLowerCase();
      if (!LYRIC_SIBLING_PRIORITY.includes(eExt)) continue;
      const eStem = path.basename(name, path.extname(name)).toLowerCase();
      if (eStem === stemLow && !candidates.has(eExt)) {
        candidates.set(eExt, path.join(dir, name));
      }
    }
    for (const pExt of LYRIC_SIBLING_PRIORITY) {
      if (candidates.has(pExt)) return candidates.get(pExt);
    }
  } catch {
  }
  return null;
}
function scanVideosRecursive(rootFolder, maxDepth = 3, includeAudio = false) {
  const results = [];
  const dirFilesCache = /* @__PURE__ */ new Map();
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirFilesCache.set(dir, entries.filter((e) => e.isFile()).map((e) => e.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && entry.name !== "node_modules") {
          walk(fullPath, depth + 1);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        const isVideo = VIDEO_EXT_SET.has(ext);
        const isAudio = includeAudio && AUDIO_EXT_SET.has(ext);
        if (isVideo || isAudio) {
          const siblingLyricPath = includeAudio ? findSiblingLyricFile(fullPath, dirFilesCache) : null;
          results.push({
            fileName: entry.name,
            filePath: fullPath,
            isAudioOnly: !isVideo && isAudio,
            ...siblingLyricPath ? { siblingLyricPath } : {}
          });
        }
      }
    }
  };
  walk(rootFolder, 0);
  results.sort(
    (a, b) => a.fileName.localeCompare(b.fileName, void 0, { numeric: true, sensitivity: "base" })
  );
  return results;
}
function resolveAppIcon() {
  try {
    const iconPath = path.join(__dirname, "..", "renderer", "assets", "karamax-icon.png");
    if (fs.existsSync(iconPath)) {
      const img = electron.nativeImage.createFromPath(iconPath);
      if (img && !img.isEmpty()) return img;
    }
  } catch {
    // ignore
  }
  return void 0;
}
function createSplashWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) return;
  try {
    splashWindow = new electron.BrowserWindow({
      width: 640,
      height: 210,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      focusable: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });
    splashWindow.setIgnoreMouseEvents(true);
    splashWindow.center();
    splashWindow.once("ready-to-show", () => {
      if (splashWindow && !splashWindow.isDestroyed() && !isTerminating) {
        splashShownAt = Date.now();
        splashWindow.showInactive();
      }
    });
    splashWindow.on("closed", () => {
      splashWindow = null;
    });
    void splashWindow.loadFile(path.join(__dirname, "..", "renderer", "splash.html"));
  } catch (err) {
    appendBackendLog("main", `Splash window skipped: ${err instanceof Error ? err.message : String(err)}`);
    splashWindow = null;
  }
}
function dismissSplashAndShowMain() {
  const reveal = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
    if (splashWindow && !splashWindow.isDestroyed()) {
      const sw = splashWindow;
      sw.webContents.executeJavaScript("document.body.classList.add('is-leaving')").catch(() => {
      });
      setTimeout(() => {
        try {
          if (!sw.isDestroyed()) sw.destroy();
        } catch {
        }
      }, 320);
    }
  };
  if (splashWindow && !splashWindow.isDestroyed() && splashShownAt > 0) {
    const minVisibleMs = 1600;
    const elapsed = Date.now() - splashShownAt;
    const waitMs = Math.max(0, minVisibleMs - elapsed);
    if (waitMs > 40) {
      setTimeout(reveal, waitMs);
      return;
    }
  }
  reveal();
}
function createWindow() {
  const appIcon = resolveAppIcon();
  mainWindow = new electron.BrowserWindow({
    title: APP_NAME,
    width: 1600,
    height: 980,
    minWidth: 1280,
    minHeight: 800,
    frame: false,
    show: false,
    backgroundColor: "#141414",
    ...appIcon ? { icon: appIcon } : {},
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;
    let isAllowedDev = false;
    if (rendererUrl) {
      try {
        isAllowedDev = new URL(targetUrl).origin === new URL(rendererUrl).origin;
      } catch {
        isAllowedDev = false;
      }
    }
    const isAllowedLocalFile =
      targetUrl.startsWith("file://") &&
      /\/renderer\/index\.html(?:[?#]|$)/i.test(targetUrl);
    if (!isAllowedDev && !isAllowedLocalFile) {
      event.preventDefault();
    }
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  }
  mainWindow.once("ready-to-show", () => {
    dismissSplashAndShowMain();
  });
  mainWindow.webContents.on("did-finish-load", () => {
    try {
      mainWindow?.webContents.setZoomFactor(1);
      void mainWindow?.webContents.setVisualZoomLevelLimits(1, 1);
    } catch {
    }
  });
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown") {
      if (input.key === "F12" || input.control && input.shift && input.key.toLowerCase() === "i") {
        if (!electron.app.isPackaged || process.env.KARASTUDIO_DEBUG === "1") {
          mainWindow?.webContents.toggleDevTools();
        } else {
          event.preventDefault();
        }
      } else if (!electron.app.isPackaged && (input.key === "F5" || input.control && !input.alt && input.key.toLowerCase() === "r")) {
        if (input.shift) mainWindow?.webContents.reloadIgnoringCache();
        else mainWindow?.webContents.reload();
      } else if ((input.control || input.meta) && !input.alt && !input.shift && (input.key.toLowerCase() === "w" || input.code === "KeyW")) {
        event.preventDefault();
        mainWindow?.webContents.executeJavaScript(
          'window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true }))'
        ).catch(() => {
        });
      }
    }
  });
  mainWindow.on("close", (e) => {
    if (!isTerminating) {
      e.preventDefault();
      void cleanQuit();
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}
electron.ipcMain.handle("window:minimize", () => mainWindow?.minimize());
electron.ipcMain.handle("window:maximize", () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
electron.ipcMain.handle("window:close", () => cleanQuit());
electron.ipcMain.handle("window:moveBy", (_e, payload) => {
  const deltaX = payload?.deltaX;
  const deltaY = payload?.deltaY;
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
  if (mainWindow && !mainWindow.isMaximized()) {
    const [x, y] = mainWindow.getPosition();
    mainWindow.setPosition(Math.round(x + deltaX), Math.round(y + deltaY));
  }
});
electron.ipcMain.handle("dialog:openVideo", async () => {
  if (!mainWindow) return null;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Chọn Video hoặc Âm thanh",
    filters: [
      { name: "Video & Âm thanh (*.mp4, *.mkv, *.mov, *.mp3, *.wav, *.flac, *.m4a, *.aac, *.ogg, *.wma...)", extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS] },
      { name: "Âm thanh (Tất cả định dạng)", extensions: AUDIO_EXTENSIONS },
      { name: "Video Files", extensions: VIDEO_EXTENSIONS },
      { name: "Tất cả tệp (*.*)", extensions: ["*"] }
    ],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:openMultipleVideos", async () => {
  if (!mainWindow) return [];
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Chọn nhiều Video hoặc file Nhạc cho Auto-Pilot",
    filters: [
      { name: "Video & Nhạc (*.mp4, *.mkv, *.mp3, *.wav, *.flac...)", extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS] },
      { name: "Video Files", extensions: VIDEO_EXTENSIONS },
      { name: "Audio Files", extensions: AUDIO_EXTENSIONS }
    ],
    properties: ["openFile", "multiSelections"]
  });
  return res.canceled ? [] : res.filePaths;
});
electron.ipcMain.handle("dialog:openFolder", async () => {
  if (!mainWindow) return null;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Select Folder",
    properties: ["openDirectory", "createDirectory"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:scanVideoFolder", async () => {
  if (!mainWindow) return { canceled: true, folderPath: null, files: [] };
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Quét thư mục Video / Nhạc (tự khớp file lời .txt/.lrc/.srt)",
    properties: ["openDirectory", "createDirectory"]
  });
  if (res.canceled || res.filePaths.length === 0) {
    return { canceled: true, folderPath: null, files: [] };
  }
  const folderPath = res.filePaths[0];
  return { canceled: false, folderPath, files: scanVideosRecursive(folderPath, 3, true) };
});
electron.ipcMain.handle("dialog:openVideoPoolFilesOrFolder", async () => {
  if (!mainWindow) return { canceled: true, folderPath: null, files: [] };
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Select Background Video Pool (1 file loads whole folder, or multi-select)",
    filters: [{ name: "Video Files", extensions: VIDEO_EXTENSIONS }],
    properties: ["openFile", "multiSelections"]
  });
  if (res.canceled || res.filePaths.length === 0) {
    return { canceled: true, folderPath: null, files: [] };
  }
  const parentFolder = path.dirname(res.filePaths[0]);
  if (res.filePaths.length === 1) {
    const allInFolder = scanVideosRecursive(parentFolder, 2);
    return {
      canceled: false,
      folderPath: parentFolder,
      files: allInFolder.length > 0 ? allInFolder : [{ fileName: path.basename(res.filePaths[0]), filePath: res.filePaths[0] }]
    };
  }
  return {
    canceled: false,
    folderPath: parentFolder,
    files: res.filePaths.map((fp) => ({ fileName: path.basename(fp), filePath: fp }))
  };
});
electron.ipcMain.handle("dialog:openImage", async () => {
  if (!mainWindow) return null;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Select Logo Image",
    filters: [{ name: "Image Files", extensions: ["png", "webp", "jpg", "jpeg"] }],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:openFont", async () => {
  if (!mainWindow) return null;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Chọn file font trên máy (.TTF / .OTF)",
    filters: [{ name: "Font Files (*.ttf, *.otf)", extensions: ["ttf", "otf"] }],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:openSubtitle", async () => {
  if (!mainWindow) return null;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Nhập phụ đề Karaoke (.KMX, .ASS, .LRC, .SRT, .TXT)",
    filters: [
      { name: "All Karaoke Subtitles (*.kmx, *.ass, *.lrc, *.srt, *.txt)", extensions: ["kmx", "ass", "lrc", "srt", "txt"] },
      { name: "Karamax Studio Native (*.kmx)", extensions: ["kmx"] },
      { name: "Standard Subtitles (*.ass, *.lrc, *.srt, *.txt)", extensions: ["ass", "lrc", "srt", "txt"] }
    ],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:saveSubtitle", async (_e, defaultName) => {
  if (!mainWindow) return null;
  const targetName = defaultName || "Karaoke_Subtitles.kmx";
  const low = targetName.toLowerCase();
  const kmxFilter = { name: "Karamax Studio Native (.kmx — Premiere Pro / After Effects)", extensions: ["kmx"] };
  const assFilter = { name: "Phụ đề Karaoke (.ass)", extensions: ["ass"] };
  const lrcFilter = { name: "Enhanced LRC (.lrc)", extensions: ["lrc"] };
  const srtFilter = { name: "SubRip (.srt)", extensions: ["srt"] };
  const filters = low.endsWith(".kmx")
    ? [kmxFilter, assFilter, lrcFilter, srtFilter]
    : [assFilter, kmxFilter, lrcFilter, srtFilter];
  const res = await electron.dialog.showSaveDialog(mainWindow, {
    title: "Lưu / Xuất phụ đề Karaoke",
    defaultPath: targetName,
    filters
  });
  return res.canceled ? null : res.filePath || null;
});
electron.ipcMain.handle("dialog:openProject", async () => {
  if (!mainWindow) return null;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Mở dự án Karamax (.ksproj)",
    filters: [{ name: "Karamax Project (*.ksproj, *.json)", extensions: ["ksproj", "json"] }],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:saveProject", async (_e, defaultName) => {
  if (!mainWindow) return null;
  const safeName = (defaultName || "Du_An_Karaoke").replace(/[<>:"/\\|?*]/g, "_");
  const res = await electron.dialog.showSaveDialog(mainWindow, {
    title: "Lưu dự án Karamax (.ksproj)",
    defaultPath: safeName.endsWith(".ksproj") ? safeName : `${safeName}.ksproj`,
    filters: [{ name: "Karamax Project (*.ksproj)", extensions: ["ksproj"] }]
  });
  return res.canceled ? null : res.filePath || null;
});
electron.ipcMain.handle("dialog:openTemplate", async (_e, defaultDir) => {
  if (!mainWindow) return null;
  const startDir = defaultDir && fs.existsSync(defaultDir) && fs.statSync(defaultDir).isDirectory() ? defaultDir : void 0;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Tải mẫu cấu hình dự án (.kstpl, .json, .ksproj)",
    defaultPath: startDir,
    filters: [
      { name: "Karamax Template (*.kstpl, *.json)", extensions: ["kstpl", "json"] },
      { name: "Karamax Project (*.ksproj)", extensions: ["ksproj"] }
    ],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:saveTemplate", async (_e, defaultName, defaultDir) => {
  if (!mainWindow) return null;
  const safeName = (defaultName || "Mau_Karaoke").replace(/[<>:"/\\|?*]/g, "_");
  const fileName = safeName.toLowerCase().endsWith(".kstpl") ? safeName : `${safeName}.kstpl`;
  let defaultPath = fileName;
  if (defaultDir) {
    try {
      fs.mkdirSync(defaultDir, { recursive: true });
      defaultPath = path.join(defaultDir, fileName);
    } catch {
      defaultPath = fileName;
    }
  }
  const res = await electron.dialog.showSaveDialog(mainWindow, {
    title: "Lưu mẫu cấu hình dự án (.kstpl)",
    defaultPath,
    filters: [
      { name: "Karamax Template (*.kstpl)", extensions: ["kstpl"] },
      { name: "JSON Template (*.json)", extensions: ["json"] }
    ]
  });
  return res.canceled ? null : res.filePath || null;
});
electron.ipcMain.handle("dialog:openAudio", async () => {
  if (!mainWindow) return null;
  const res = await electron.dialog.showOpenDialog(mainWindow, {
    title: "Chọn tệp Âm thanh hoặc Video để ghép & Sync (.MP3, .WAV, .MP4, .MOV, .MKV...)",
    filters: [
      { name: "Âm thanh & Video (*.mp3, *.wav, *.flac, *.m4a, *.aac, *.ogg, *.wma, *.mp4, *.mkv, *.mov...)", extensions: [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS] },
      { name: "Audio Files", extensions: AUDIO_EXTENSIONS },
      { name: "Video Files", extensions: VIDEO_EXTENSIONS },
      { name: "Tất cả tệp (*.*)", extensions: ["*"] }
    ],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:saveAudio", async (_e, defaultName, format = "mp3") => {
  if (!mainWindow) return null;
  const ext = format === "wav" ? "wav" : "mp3";
  const safeName = (defaultName || `Karamax_Audio.${ext}`).replace(/[<>:"/\\|?*]/g, "_");
  const finalName = safeName.toLowerCase().endsWith(`.${ext}`) ? safeName : `${safeName}.${ext}`;
  const res = await electron.dialog.showSaveDialog(mainWindow, {
    title: `Xuất file âm thanh (${ext.toUpperCase()})`,
    defaultPath: finalName,
    filters: ext === "wav" ? [
      { name: "WAV Lossless Audio (*.wav)", extensions: ["wav"] },
      { name: "MP3 Audio (*.mp3)", extensions: ["mp3"] }
    ] : [
      { name: "MP3 Audio (*.mp3)", extensions: ["mp3"] },
      { name: "WAV Lossless Audio (*.wav)", extensions: ["wav"] }
    ]
  });
  return res.canceled ? null : res.filePath || null;
});
electron.ipcMain.handle("shell:openExplorer", async (_e, targetPath) => {
  if (typeof targetPath !== "string" || !targetPath.trim()) return;
  const normalized = path.normalize(targetPath);
  if (!fs.existsSync(normalized)) {
    if (!path.extname(normalized)) {
      try {
        fs.mkdirSync(normalized, { recursive: true });
      } catch {
        return;
      }
    } else {
      return;
    }
  }
  const stat = fs.statSync(normalized);
  if (stat.isDirectory()) {
    await electron.shell.openPath(normalized);
  } else {
    electron.shell.showItemInFolder(normalized);
  }
});
electron.ipcMain.handle("shell:openExternal", async (_e, url) => {
  if (/^https?:\/\//i.test(url)) {
    await electron.shell.openExternal(url);
  }
});
electron.ipcMain.handle("shell:openLogsFolder", async () => {
  fs.mkdirSync(logsDir, { recursive: true });
  await electron.shell.openPath(logsDir);
  return logsDir;
});
electron.ipcMain.handle("secrets:encrypt", (_e, plaintext) => {
  if (typeof plaintext !== "string" || !plaintext) return "";
  if (!electron.safeStorage || !electron.safeStorage.isEncryptionAvailable()) {
    throw new Error("DPAPI safeStorage is unavailable on this OS");
  }
  return electron.safeStorage.encryptString(plaintext).toString("base64");
});
electron.ipcMain.handle("secrets:decrypt", (_e, encryptedB64) => {
  if (typeof encryptedB64 !== "string" || !encryptedB64) return "";
  if (!electron.safeStorage || !electron.safeStorage.isEncryptionAvailable()) {
    throw new Error("DPAPI safeStorage is unavailable on this OS");
  }
  return electron.safeStorage.decryptString(Buffer.from(encryptedB64, "base64"));
});
electron.app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});
function httpProbeJson(port, method, reqPath, headers, bodyObj) {
  return new Promise((resolve) => {
    const payload = bodyObj !== void 0 ? JSON.stringify(bodyObj) : "";
    const reqHeaders = { ...headers };
    if (payload) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(Buffer.byteLength(payload));
    }
    const req = http.request(
      { hostname: "127.0.0.1", port, path: reqPath, method, headers: reqHeaders, timeout: 4000 },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            // ignore non-json
          }
          resolve({ status: res.statusCode || 0, json, raw });
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ status: 0, json: null, raw: "timeout" });
    });
    req.on("error", (e) => resolve({ status: 0, json: null, raw: e.message }));
    if (payload) req.write(payload);
    req.end();
  });
}
async function runHeadlessReleaseSmoke() {
  const projectRoot = getProjectRoot();
  const healthNoAuth = await httpProbeJson(activePort, "GET", "/api/system/health", {});
  const healthWithAuth = await httpProbeJson(activePort, "GET", "/api/system/health", { "X-App-Token": API_TOKEN });
  const accountStatus = await httpProbeJson(activePort, "GET", "/api/account/status", { "X-App-Token": API_TOKEN });
  const proGate4k = await httpProbeJson(
    activePort,
    "POST",
    "/api/export/render",
    { "X-App-Token": API_TOKEN },
    { width: 3840, height: 2160, fps: 60, allowFreeWatermark: false }
  );
  const report = {
    ok:
      healthNoAuth.status === 401 &&
      healthWithAuth.status === 200 &&
      accountStatus.status === 200 &&
      proGate4k.status === 402 &&
      proGate4k.json?.code === "PRO_REQUIRED",
    packaged: electron.app.isPackaged,
    asar: /\.asar$/i.test(projectRoot),
    projectRoot,
    unpackedRoot: getUnpackedRoot(projectRoot),
    port: activePort,
    utilityPid: serverProc?.pid || 0,
    healthNoAuth: healthNoAuth.status,
    healthWithAuth: healthWithAuth.status,
    accountStatus: accountStatus.status,
    cloudApiUrl: accountStatus.json?.cloudApiUrl || "",
    cloudReachable: Boolean(accountStatus.json?.cloudReachable),
    isCommercialBuild: Boolean(accountStatus.json?.isCommercialBuild),
    proGate4kStatus: proGate4k.status,
    proGate4kCode: proGate4k.json?.code || ""
  };
  const outPath = (process.env.KARASTUDIO_SMOKE_OUT || "").trim();
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  }
  appendBackendLog("main", `Headless smoke result: ${JSON.stringify(report)}`);
  await cleanQuit();
}
function ensureWindowsFileAssociations() {
  if (process.platform !== "win32" || !electron.app.isPackaged || process.env.KARASTUDIO_HEADLESS_SMOKE === "1") {
    return;
  }
  setTimeout(() => {
    try {
      const exePath = process.execPath;
      const icoCandidate = path.join(path.dirname(exePath), "karamax.ico");
      const iconRef = `${fs.existsSync(icoCandidate) ? icoCandidate : exePath},0`;
      const openCmd = `"${exePath}" "%1"`;
      const regOpts = { windowsHide: true, stdio: "ignore", timeout: 3000 };

      // Fast-path check: skip writes if already registered to this exact installation's icon
      try {
        const curSub = child_process.execFileSync(
          "reg.exe",
          ["query", "HKCU\\Software\\Classes\\Karamax.Subtitle.1\\DefaultIcon", "/ve"],
          { windowsHide: true, encoding: "utf8", timeout: 2000 }
        );
        const curProj = child_process.execFileSync(
          "reg.exe",
          ["query", "HKCU\\Software\\Classes\\Karamax.Project.1\\DefaultIcon", "/ve"],
          { windowsHide: true, encoding: "utf8", timeout: 2000 }
        );
        if (curSub.includes(iconRef) && curProj.includes(iconRef)) return;
      } catch {
        // Missing keys -> register below
      }

      const addVal = (key, valName, data) => {
        const args = valName === ""
          ? ["add", key, "/ve", "/t", "REG_SZ", "/d", data, "/f"]
          : ["add", key, "/v", valName, "/t", "REG_SZ", "/d", data, "/f"];
        child_process.execFileSync("reg.exe", args, regOpts);
      };

      const exeName = path.basename(exePath);
      addVal(`HKCU\\Software\\Classes\\Applications\\${exeName}\\DefaultIcon`, "", iconRef);
      addVal(`HKCU\\Software\\Classes\\Applications\\${exeName}\\shell\\open\\command`, "", openCmd);

      const defs = [
        [".kmx", "Karamax.Subtitle.1", "Tệp phụ đề Karamax (.kmx)", "application/x-karamax-subtitle"],
        [".ksproj", "Karamax.Project.1", "Dự án Karamax (.ksproj)", "application/x-karamax-project"],
        [".kstpl", "Karamax.Template.1", "Mẫu giao diện Karamax (.kstpl)", "application/x-karamax-template"]
      ];
      for (const [ext, progId, desc, mime] of defs) {
        addVal(`HKCU\\Software\\Classes\\${ext}`, "", progId);
        addVal(`HKCU\\Software\\Classes\\${ext}`, "Content Type", mime);
        addVal(`HKCU\\Software\\Classes\\${ext}\\OpenWithProgids`, progId, "");
        addVal(`HKCU\\Software\\Classes\\${progId}`, "", desc);
        addVal(`HKCU\\Software\\Classes\\${progId}\\DefaultIcon`, "", iconRef);
        addVal(`HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`, "", openCmd);
      }

      try {
        child_process.execFileSync("ie4uinit.exe", ["-show"], { windowsHide: true, stdio: "ignore", timeout: 3000 });
      } catch {
        // non-fatal
      }
      appendBackendLog("main", `Registered Windows file associations (.kmx, .ksproj, .kstpl) -> ${iconRef}`);
    } catch (err) {
      appendBackendLog("main", `Windows file association check skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, 2500);
}
electron.app.whenReady().then(async () => {
  try {
    electron.Menu.setApplicationMenu(null);
  } catch {
  }
  if (process.env.KARASTUDIO_HEADLESS_SMOKE !== "1") {
    createSplashWindow();
  }
  await startBackendServer();
  if (process.env.KARASTUDIO_HEADLESS_SMOKE === "1") {
    await runHeadlessReleaseSmoke();
    return;
  }
  createWindow();
  ensureWindowsFileAssociations();
  electron.app.on("activate", () => {
    if (electron.BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
electron.app.on("window-all-closed", () => {
  void cleanQuit();
});
