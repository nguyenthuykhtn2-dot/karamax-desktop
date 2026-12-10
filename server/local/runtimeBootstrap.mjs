// Karamax Local Runtime Resumable Downloader Manager (Phase 6)
// Supports HTTP Range pause/resume, mandatory SHA-256 verification, atomic ZIP extraction,
// and hot-refreshing hardware/PATH detection without restarting Karamax.

import fs from "fs";
import path from "path";
import {
  bootstrapBinPaths,
  detectHardwareProfile,
  getSharedModelsRoot,
  invalidateHardwareCache
} from "./hardware.mjs";
import {
  computeFileSha256,
  copyTreeMerge,
  extractZipArchive,
  fileExistsWithMinSize,
  getFallbackRuntimeManifest,
  moveFileReplacing,
  probeInstalledRuntime,
  safeResolveUnder
} from "./runtimeProbe.mjs";
import { downloadResumableToPart } from "./updateManifest.mjs";

export { checkVcRuntimeInstalled, computeFileSha256, getFallbackRuntimeManifest, probeInstalledRuntime } from "./runtimeProbe.mjs";

export function createRuntimeBootstrapManager(ctx) {
  let activeController = null;
  let activeRunPromise = null;
  let stopIntent = null; // "pause" | "cancel" | null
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
    if (!force && cachedManifest && now - cachedManifestAt < 60_000) {
      return cachedManifest;
    }
    const baseUrl = ctx.accountStore?.getCloudApiUrl?.() || "";
    if (baseUrl) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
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
        // fall back cleanly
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
    const seen = new Set();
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
    const partPath = path.join(downloadsDir, `${file.id}.part`);
    fs.mkdirSync(downloadsDir, { recursive: true });

    const result = await downloadResumableToPart({
      url: file.url,
      partPath,
      fallbackSize: Number(file.sizeBytes) || 0,
      label: file.label,
      userAgent: `KaramaxDesktop/${ctx.appVersion || "1.5"}`,
      signal,
      onProgress: (p) => {
        const fileTotal = p.totalBytes || Number(file.sizeBytes) || 0;
        const effectivePackTotal = Math.max(totalPackBytes, baseDoneBytes + fileTotal);
        const totalDone = baseDoneBytes + p.downloadedBytes;
        const remaining = Math.max(0, effectivePackTotal - totalDone);
        const pct = effectivePackTotal > 0 ? Math.min(99, Math.round((totalDone / effectivePackTotal) * 100)) : p.percent;
        patchState({
          downloadedBytes: totalDone,
          totalBytes: effectivePackTotal,
          currentFileDownloaded: p.downloadedBytes,
          currentFileTotal: fileTotal,
          percent: pct,
          speedBytesPerSec: p.speedBytesPerSec,
          etaSec: p.speedBytesPerSec > 1024 ? Math.ceil(remaining / p.speedBytesPerSec) : null,
          message: `Đang tải ${file.label}...`
        });
      },
      onRetry: (info) => {
        const savedMb = (info.downloadedBytes / 1048576).toFixed(1);
        patchState({
          speedBytesPerSec: 0,
          etaSec: null,
          message: `Kết nối mạng chập chờn — tự động nối tiếp ${file.label} từ ${savedMb} MB (IPv4, lần ${info.attempt})...`
        });
      }
    });

    const fileTotal = result.totalBytes || Number(file.sizeBytes) || result.bytes;
    const effectivePackTotal = Math.max(totalPackBytes, baseDoneBytes + fileTotal);
    const finalDone = baseDoneBytes + result.bytes;
    patchState({
      downloadedBytes: finalDone,
      totalBytes: effectivePackTotal,
      currentFileDownloaded: result.bytes,
      currentFileTotal: fileTotal,
      percent: effectivePackTotal > 0 ? Math.min(99, Math.round((finalDone / effectivePackTotal) * 100)) : 99
    });
    return partPath;
  }

  async function installVerifiedFile(modelsRoot, file, partPath) {
    const stat = fs.statSync(partPath);
    const minBytes = Number(file.minBytes) || 1;
    if (stat.size < minBytes) {
      fs.unlinkSync(partPath);
      throw new Error(`Tệp ${file.label} quá nhỏ (${stat.size} bytes < ${minBytes} bytes). Đã xóa bản lỗi.`);
    }

    if (file.sha256) {
      patchState({ state: "verifying", message: `Đang kiểm tra mã SHA-256 cho ${file.label}...` });
      const actualHash = (await computeFileSha256(partPath)).toLowerCase();
      const expectedHash = String(file.sha256).trim().toLowerCase();
      if (actualHash !== expectedHash) {
        fs.unlinkSync(partPath);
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
      const stageDir = path.join(modelsRoot, `_extract_${file.id}_${Date.now()}`);
      try {
        await extractZipArchive(partPath, stageDir);
        copyTreeMerge(stageDir, targetDir);
      } finally {
        fs.rmSync(stageDir, { recursive: true, force: true });
      }
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } else {
      const targetPath = safeResolveUnder(modelsRoot, file.targetRelPath || file.checkRelPath);
      moveFileReplacing(partPath, targetPath);
    }
  }

  async function startPackDownload(packId = "default_cpu", { manifestOverride = null, modelsRootOverride = "" } = {}) {
    if (activeRunPromise && ["downloading", "verifying", "extracting"].includes(downloadState.state)) {
      return { ok: true, alreadyRunning: true, download: { ...downloadState } };
    }

    const modelsRoot = modelsRootOverride ? path.resolve(modelsRootOverride) : getSharedModelsRoot();
    fs.mkdirSync(modelsRoot, { recursive: true });
    const downloadsDir = path.join(modelsRoot, "_downloads");
    const manifest = await fetchManifest({ force: !manifestOverride, manifestOverride });
    const { files } = resolvePackFiles(manifest, packId);

    const pendingFiles = files.filter((f) => !isFileAlreadyInstalled(modelsRoot, f));
    if (pendingFiles.length === 0) {
      if (typeof ctx.refreshHardwareProfile === "function") {
        ctx.refreshHardwareProfile(true);
      } else {
        bootstrapBinPaths();
        invalidateHardwareCache(ctx.tempDir);
        const fresh = detectHardwareProfile(ctx.projectRoot, ctx.tempDir, true);
        if (ctx.hwProfile && typeof ctx.hwProfile === "object") Object.assign(ctx.hwProfile, fresh);
      }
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

          let shaRetries = 0;
          while (true) {
            const partPath = await downloadSingleFileResumable({
              file,
              downloadsDir,
              baseDoneBytes: completedBytes,
              totalPackBytes,
              signal: activeController.signal
            });
            try {
              await installVerifiedFile(modelsRoot, file, partPath);
              break;
            } catch (verErr) {
              if (verErr?.code === "SHA256_MISMATCH" && shaRetries < 1 && !stopIntent) {
                shaRetries++;
                patchState({
                  state: "downloading",
                  speedBytesPerSec: 0,
                  etaSec: null,
                  message: `Tệp ${file.label} bị lỗi đường truyền — đang tự tải lại sạch từ đầu...`
                });
                continue;
              }
              throw verErr;
            }
          }
          completedBytes += Number(file.sizeBytes) || 0;
        }

        bootstrapBinPaths();
        if (typeof ctx.refreshHardwareProfile === "function") {
          ctx.refreshHardwareProfile(true);
        } else {
          invalidateHardwareCache(ctx.tempDir);
          const fresh = detectHardwareProfile(ctx.projectRoot, ctx.tempDir, true);
          if (ctx.hwProfile && typeof ctx.hwProfile === "object") Object.assign(ctx.hwProfile, fresh);
        }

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
            fs.rmSync(downloadsDir, { recursive: true, force: true });
          } catch {
            // ignore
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
    const modelsRoot = modelsRootOverride ? path.resolve(modelsRootOverride) : getSharedModelsRoot();
    const downloadsDir = path.join(modelsRoot, "_downloads");
    stopIntent = "cancel";
    if (activeController) {
      activeController.abort();
    } else {
      try {
        fs.rmSync(downloadsDir, { recursive: true, force: true });
      } catch {
        // ignore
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
