// Karamax 3-Tier Auto-Updater with Mandatory Ed25519 Manifest + SHA-256 Verification (Phase 7)
// Verifies release_manifest signatures through licenseGuard.mjs (compiled to V8 bytecode in release),
// downloads Windows NSIS updates via resumable HTTP Range, verifies SHA-256 twice (after download
// and right before launching to prevent TOCTOU tampering), and preserves %APPDATA%\KaraStudioAI_Data.

import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { computeFileSha256, moveFileReplacing } from "./runtimeProbe.mjs";
import {
  SHA256_HEX_RE,
  compareSemver,
  downloadResumableToPart,
  parseSemver,
  sanitizeInstallerFileName,
  verifySignedReleaseManifest
} from "./updateManifest.mjs";

export { compareSemver, parseSemver, verifySignedReleaseManifest } from "./updateManifest.mjs";

export function createAutoUpdater(ctx) {
  const defaultUpdatesDir = path.join(ctx.dataRoot, "updates");

  let activeController = null;
  let activeDownloadPromise = null;
  let stopIntent = null; // "pause" | "cancel" | null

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
    state: "idle", // idle | downloading | paused | verifying | ready | error | cancelled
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
    const timer = setTimeout(() => ctrl.abort(), 8000);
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
      // ignore offline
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
    const timer = setTimeout(() => ctrl.abort(), Number(opts.timeoutMs) || 10000);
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

      // Reuse already-downloaded installer if its live SHA-256 still matches manifest
      const updatesDir = opts.updatesDirOverride ? path.resolve(opts.updatesDirOverride) : defaultUpdatesDir;
      const expectedSha = String(m.installer?.sha256 || "").toLowerCase();
      if (updateAvailable && m.installer?.fileName && SHA256_HEX_RE.test(expectedSha)) {
        const candidate = path.join(updatesDir, sanitizeInstallerFileName(m.installer.fileName));
        if (fs.existsSync(candidate)) {
          try {
            const actualSha = (await computeFileSha256(candidate)).toLowerCase();
            if (actualSha === expectedSha) {
              const sz = fs.statSync(candidate).size;
              patchDownload({
                state: "ready",
                targetVersion: m.latestVersion,
                fileName: path.basename(candidate),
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
            // ignore corrupt cached file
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

    const updatesDir = opts.updatesDirOverride ? path.resolve(opts.updatesDirOverride) : defaultUpdatesDir;
    fs.mkdirSync(updatesDir, { recursive: true });
    const fileName = sanitizeInstallerFileName(inst.fileName, `Karamax_Setup_${lastCheck.latestVersion}.exe`);
    const finalPath = path.join(updatesDir, fileName);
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
          label: fileName,
          userAgent: `KaramaxDesktop/${ctx.appVersion || "1.5.0"}`,
          signal: activeController.signal,
          onProgress: (p) => patchDownload({ ...p, message: `Đang tải ${fileName}...` }),
          onRetry: (info) => {
            const savedMb = (info.downloadedBytes / 1048576).toFixed(1);
            patchDownload({
              speedBytesPerSec: 0,
              etaSec: null,
              message: `Mạng chập chờn — tự động nối tiếp ${fileName} từ ${savedMb} MB (IPv4, lần ${info.attempt})...`
            });
          }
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
          try { fs.unlinkSync(partPath); } catch {}
          const err = new Error(
            `INSTALLER_SHA256_MISMATCH: tệp tải về không khớp chữ ký SHA-256 (kỳ vọng ${expectedSha.slice(0, 12)}..., nhận được ${actualSha.slice(0, 12)}...). Đã xóa bản lỗi.`
          );
          err.code = "INSTALLER_SHA256_MISMATCH";
          throw err;
        }

        moveFileReplacing(partPath, finalPath);
        const finalSize = fs.statSync(finalPath).size;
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
          try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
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
    const updatesDir = opts.updatesDirOverride ? path.resolve(opts.updatesDirOverride) : defaultUpdatesDir;
    stopIntent = "cancel";
    if (activeController) {
      activeController.abort();
    } else {
      if (downloadState.fileName) {
        const part = path.join(updatesDir, `${downloadState.fileName}.part`);
        try { if (fs.existsSync(part)) fs.unlinkSync(part); } catch {}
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

  async function applyUpdate({ dryRun = false, silent = false, autoLaunch = false } = {}) {
    if (downloadState.state !== "ready" || !downloadState.filePath || !fs.existsSync(downloadState.filePath)) {
      return { ok: false, code: "NO_VERIFIED_INSTALLER", error: "Chưa có bộ cài đặt hợp lệ sẵn sàng để chạy." };
    }
    const expectedSha = String(lastCheck.manifest?.installer?.sha256 || downloadState.verifiedSha256 || "").toLowerCase();
    if (!SHA256_HEX_RE.test(expectedSha)) {
      return { ok: false, code: "MISSING_SHA256", error: "Thiếu mã băm SHA-256 xác thực." };
    }

    const liveSha = (await computeFileSha256(downloadState.filePath)).toLowerCase();
    if (liveSha !== expectedSha) {
      try { fs.unlinkSync(downloadState.filePath); } catch {}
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

    const spawnArgs = [];
    if (silent) spawnArgs.push("/S");
    if (autoLaunch) spawnArgs.push("/AUTO_RELAUNCH");

    // Auto-detect exact running Karamax install folder (works for custom drives/folders too)
    let detectedInstallDir = String(process.env.KARAMAX_INSTALL_DIR || "").trim();
    if (!detectedInstallDir && typeof ctx?.projectRoot === "string" && /\.asar$/i.test(ctx.projectRoot)) {
      const candidateDir = path.resolve(ctx.projectRoot, "..", "..");
      if (fs.existsSync(path.join(candidateDir, "Karamax.exe"))) {
        detectedInstallDir = candidateDir;
      }
    }
    if (detectedInstallDir && !fs.existsSync(path.join(detectedInstallDir, "Karamax.exe"))) {
      detectedInstallDir = "";
    }

    const child = spawn(downloadState.filePath, spawnArgs, {
      detached: true,
      windowsHide: Boolean(silent),
      stdio: "ignore",
      env: {
        ...process.env,
        ...(detectedInstallDir ? { KARAMAX_INSTALL_DIR: detectedInstallDir } : {})
      }
    });
    child.unref();

    const targetVer = downloadState.targetVersion;
    setTimeout(() => {
      try { ctx.terminateAllSubprocesses?.(); } catch {}
      if (process.parentPort && typeof process.parentPort.postMessage === "function") {
        try {
          process.parentPort.postMessage({ type: "quit-for-update", targetVersion: targetVer });
          return;
        } catch {
          // fall through to process.exit
        }
      }
      process.exit(0);
    }, 350).unref();

    return {
      ok: true,
      launching: true,
      silent: Boolean(silent),
      autoLaunch: Boolean(autoLaunch),
      installerPath: downloadState.filePath,
      targetVersion: targetVer,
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
      check: { ...lastCheck, manifest: undefined },
      download: { ...downloadState }
    }),
    waitActive: () => activeDownloadPromise
  };
}
