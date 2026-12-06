"use strict";
const electron = require("electron");
const child_process = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");
const APP_NAME = "KaraStudio AI";
const SERVER_PORT = parseInt(process.env.PORT || "3008", 10);
const VIDEO_EXTENSIONS = ["mp4", "mkv", "avi", "mov", "webm", "ts", "m4v", "flv", "wmv", "mpg", "mpeg"];
const VIDEO_EXT_SET = new Set(VIDEO_EXTENSIONS.map((e) => `.${e}`));
const AUDIO_EXTENSIONS = [
  "mp3", "wav", "flac", "m4a", "aac", "ogg", "oga", "opus", "wma",
  "aiff", "aif", "aifc", "alac", "mka", "ac3", "dts", "amr", "ape",
  "wv", "caf", "mp2", "weba", "m4b", "m4r", "au", "snd", "ra"
];
const AUDIO_EXT_SET = new Set(AUDIO_EXTENSIONS.map((e) => `.${e}`));
const LYRIC_SIBLING_PRIORITY = [".kmx", ".kax", ".kas", ".ass", ".lrc", ".srt", ".txt"];
electron.app.setName(APP_NAME);
if (process.platform === "win32") {
  electron.app.setAppUserModelId("app.karastudio.ai");
}
const dedicatedUserData = path.join(electron.app.getPath("appData"), "KaraStudioAI_Data");
fs.mkdirSync(dedicatedUserData, { recursive: true });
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
let serverProc = null;
let isTerminating = false;
function getProjectRoot() {
  if (electron.app.isPackaged) {
    return electron.app.getAppPath();
  }
  return path.resolve(__dirname, "..", "..");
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
async function startBackendServer() {
  if (isTerminating) return;
  if (await checkPortOpen(SERVER_PORT)) return;
  const projectRoot = getProjectRoot();
  const bundledServer = path.join(projectRoot, "out", "server", "index.mjs");
  const devServer = path.join(projectRoot, "server", "index.ts");
  const gpuFingerprint = await collectGpuFingerprint();
  const env = {
    ...process.env,
    PORT: String(SERVER_PORT),
    KARASTUDIO_PROJECT_ROOT: projectRoot,
    KARASTUDIO_USER_DATA: dedicatedUserData,
    ...gpuFingerprint ? { KARASTUDIO_GPU_FINGERPRINT: gpuFingerprint } : {},
    ...electron.app.isPackaged ? { ELECTRON_RUN_AS_NODE: "1" } : {}
  };
  if (fs.existsSync(bundledServer)) {
    const nodeBin = electron.app.isPackaged ? process.execPath : "node";
    serverProc = child_process.spawn(nodeBin, [bundledServer], {
      cwd: projectRoot,
      env,
      stdio: electron.app.isPackaged ? "ignore" : "inherit",
      windowsHide: true
    });
  } else {
    const tsxBin = path.join(
      projectRoot,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "tsx.cmd" : "tsx"
    );
    serverProc = child_process.spawn(tsxBin, [devServer], {
      cwd: projectRoot,
      env,
      stdio: "inherit",
      shell: process.platform === "win32",
      windowsHide: true
    });
  }
  serverProc.on("close", (code) => {
    if (!isTerminating) {
      console.warn(`[KaraStudio Main] Backend exited (${code}), restarting in 1.5s...`);
      setTimeout(() => {
        if (!isTerminating) void startBackendServer();
      }, 1500);
    }
  });
}
async function cleanQuit() {
  if (isTerminating) return;
  isTerminating = true;
  try {
    const req = http.request({
      hostname: "127.0.0.1",
      port: SERVER_PORT,
      path: "/api/system/shutdown",
      method: "POST",
      timeout: 300
    });
    req.on("error", () => {
    });
    req.end();
  } catch {
  }
  if (serverProc?.pid) {
    killTree(serverProc.pid);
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
function createWindow() {
  mainWindow = new electron.BrowserWindow({
    title: APP_NAME,
    width: 1600,
    height: 980,
    minWidth: 1280,
    minHeight: 800,
    frame: false,
    show: false,
    backgroundColor: "#141414",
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
    const isAllowedLocalFile = targetUrl.startsWith("file://");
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
    mainWindow?.show();
    mainWindow?.focus();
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
        mainWindow?.webContents.toggleDevTools();
      } else if (!electron.app.isPackaged && (input.key === "F5" || input.control && !input.alt && input.key.toLowerCase() === "r")) {
        if (input.shift) mainWindow?.webContents.reloadIgnoringCache();
        else mainWindow?.webContents.reload();
      } else if ((input.control || input.meta) && !input.alt && !input.shift && (input.key.toLowerCase() === "w" || input.code === "KeyW")) {
        event.preventDefault();
        mainWindow?.webContents.executeJavaScript('window.dispatchEvent(new CustomEvent("karastudio:closeActiveProject"))').catch(() => {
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
    title: "Nhập phụ đề Karaoke (.KMX, .KAX, .KAS, .ASS, .LRC, .SRT, .TXT)",
    filters: [
      { name: "All Karaoke Subtitles (*.kmx, *.kax, *.kas, *.ass, *.lrc, *.srt, *.txt)", extensions: ["kmx", "kax", "kas", "ass", "lrc", "srt", "txt"] },
      { name: "Karamax Studio Native (*.kmx)", extensions: ["kmx"] },
      { name: "Karamax Legacy (*.kax, *.kas)", extensions: ["kax", "kas"] },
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
  const kaxFilter = { name: "Karamax Legacy (.kax)", extensions: ["kax"] };
  const kasFilter = { name: "Karamax Subtitle JSON (.kas — Full Style)", extensions: ["kas"] };
  const assFilter = { name: "Aegisub Karaoke (.ass)", extensions: ["ass"] };
  const lrcFilter = { name: "Enhanced LRC (.lrc)", extensions: ["lrc"] };
  const srtFilter = { name: "SubRip (.srt)", extensions: ["srt"] };
  const filters = low.endsWith(".kmx") ? [kmxFilter, kaxFilter, kasFilter, assFilter, lrcFilter, srtFilter] : low.endsWith(".kax") ? [kaxFilter, kmxFilter, kasFilter, assFilter, lrcFilter, srtFilter] : low.endsWith(".kas") ? [kasFilter, kmxFilter, kaxFilter, assFilter, lrcFilter, srtFilter] : [assFilter, kmxFilter, kaxFilter, kasFilter, lrcFilter, srtFilter];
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
    title: "Mở dự án KaraStudio AI (.ksproj)",
    filters: [{ name: "KaraStudio Project (*.ksproj, *.json)", extensions: ["ksproj", "json"] }],
    properties: ["openFile"]
  });
  return res.canceled ? null : res.filePaths[0] || null;
});
electron.ipcMain.handle("dialog:saveProject", async (_e, defaultName) => {
  if (!mainWindow) return null;
  const safeName = (defaultName || "Du_An_Karaoke").replace(/[<>:"/\\|?*]/g, "_");
  const res = await electron.dialog.showSaveDialog(mainWindow, {
    title: "Lưu dự án KaraStudio AI (.ksproj)",
    defaultPath: safeName.endsWith(".ksproj") ? safeName : `${safeName}.ksproj`,
    filters: [{ name: "KaraStudio Project (*.ksproj)", extensions: ["ksproj"] }]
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
      { name: "KaraStudio Template (*.kstpl, *.json)", extensions: ["kstpl", "json"] },
      { name: "KaraStudio Project (*.ksproj)", extensions: ["ksproj"] }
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
      { name: "KaraStudio Template (*.kstpl)", extensions: ["kstpl"] },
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
  const safeName = (defaultName || `KaraStudio_Audio.${ext}`).replace(/[<>:"/\\|?*]/g, "_");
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
electron.app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});
electron.app.whenReady().then(async () => {
  try {
    electron.Menu.setApplicationMenu(null);
  } catch {
  }
  await startBackendServer();
  createWindow();
  electron.app.on("activate", () => {
    if (electron.BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
electron.app.on("window-all-closed", () => {
  void cleanQuit();
});
