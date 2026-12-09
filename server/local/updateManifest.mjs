// Karamax SemVer & Ed25519 Signed Release Manifest Verification Helpers (Phase 7)
// Routes Ed25519 verification through licenseGuard.mjs (compiled into V8 bytecode in release).
// Provides a resilient native HTTP/HTTPS resumable downloader with auto-retry, IPv4 fallback,
// stall watchdog, and premature-EOF recovery shared by Auto-Updater and Local Runtime Bootstrap.

import fs from "fs";
import http from "http";
import https from "https";
import path from "path";
import { verifyEd25519SignedToken } from "./licenseGuard.mjs";

export const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export function parseSemver(raw) {
  const m = String(raw || "").trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function sanitizeInstallerFileName(raw, fallback = "Karamax_Setup.exe") {
  const base = path.basename(String(raw || fallback)).replace(/[^a-zA-Z0-9._-]/g, "_");
  return base.toLowerCase().endsWith(".exe") ? base : `${base}.exe`;
}

export function verifySignedReleaseManifest(signedManifest, publicKeyPem) {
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

function createAbortError() {
  const err = new Error("Download aborted");
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  return err;
}

function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function openNativeHttpStream(targetUrl, { headers, signal, forceIpv4 = false, timeoutMs = 25000, maxRedirects = 8 }) {
  return new Promise((resolve, reject) => {
    let redirects = 0;

    const requestUrl = (urlStr) => {
      if (signal?.aborted) return reject(createAbortError());
      let parsed;
      try {
        parsed = new URL(urlStr);
      } catch (err) {
        return reject(new Error(`URL không hợp lệ: ${urlStr}`));
      }
      const mod = parsed.protocol === "http:" ? http : https;
      const reqOpts = {
        method: "GET",
        headers: { ...headers, Connection: "close" },
        timeout: timeoutMs
      };
      if (forceIpv4) reqOpts.family = 4;

      const req = mod.request(parsed, reqOpts, (res) => {
        const status = Number(res.statusCode || 0);
        const loc = res.headers?.location;
        if ([301, 302, 303, 307, 308].includes(status) && loc) {
          res.resume();
          cleanupAbort();
          if (redirects >= maxRedirects) {
            return reject(new Error("Quá nhiều chuyển hướng HTTP khi tải tệp."));
          }
          redirects++;
          const nextUrl = new URL(loc, parsed).toString();
          return requestUrl(nextUrl);
        }
        cleanupAbort();
        resolve({ req, res, status });
      });

      const onAbort = () => {
        req.destroy(createAbortError());
      };
      const cleanupAbort = () => {
        signal?.removeEventListener?.("abort", onAbort);
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });

      req.on("timeout", () => {
        const err = new Error("Quá thời gian chờ phản hồi từ máy chủ (timeout)");
        err.code = "ETIMEDOUT";
        req.destroy(err);
      });
      req.on("error", (err) => {
        cleanupAbort();
        reject(err);
      });
      req.end();
    };

    requestUrl(targetUrl);
  });
}

function isRetryableDownloadError(err) {
  if (!err) return false;
  if (err.name === "AbortError" || err.code === "ABORT_ERR") return false;
  if (err.nonRetryable) return false;
  const status = Number(err.httpStatus || 0);
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
  return true;
}

export async function downloadResumableToPart({
  url,
  partPath,
  fallbackSize = 0,
  label = "tệp tải về",
  userAgent = "KaramaxDesktop/1.5",
  signal,
  maxZeroProgressRetries = 10,
  maxTotalAttempts = 40,
  stallTimeoutMs = 25000,
  onProgress,
  onRetry
}) {
  fs.mkdirSync(path.dirname(partPath), { recursive: true });

  let consecutiveZeroProgress = 0;
  let totalAttempts = 0;
  let forceIpv4 = false;
  let knownTotalBytes = Number(fallbackSize) || 0;

  while (true) {
    if (signal?.aborted) throw createAbortError();
    totalAttempts++;

    let existingBytes = 0;
    if (fs.existsSync(partPath)) {
      try {
        existingBytes = fs.statSync(partPath).size;
      } catch {
        existingBytes = 0;
      }
    }

    if (knownTotalBytes > 0 && existingBytes === knownTotalBytes) {
      return { bytes: existingBytes, totalBytes: knownTotalBytes };
    }
    if (knownTotalBytes > 0 && existingBytes > knownTotalBytes) {
      try { fs.unlinkSync(partPath); } catch {}
      existingBytes = 0;
    }

    const headers = { "User-Agent": userAgent };
    if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`;

    let bytesBeforeAttempt = existingBytes;
    try {
      const { req, res, status } = await openNativeHttpStream(url, {
        headers,
        signal,
        forceIpv4,
        timeoutMs: stallTimeoutMs
      });

      if (status === 416 && existingBytes > 0) {
        res.resume();
        if (knownTotalBytes > 0 && existingBytes < knownTotalBytes) {
          try { fs.unlinkSync(partPath); } catch {}
          continue;
        }
        return { bytes: existingBytes, totalBytes: knownTotalBytes || existingBytes };
      }

      if (status < 200 || (status >= 300 && status !== 206)) {
        res.resume();
        const httpErr = new Error(`HTTP ${status} khi tải ${label}`);
        httpErr.httpStatus = status;
        throw httpErr;
      }

      const crHeader = String(res.headers["content-range"] || "");
      const crMatch = crHeader.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
      const crStart = crMatch ? Number(crMatch[1]) : -1;
      const crTotal = crMatch && crMatch[3] !== "*" ? Number(crMatch[3]) : 0;
      const isPartial = status === 206 && existingBytes > 0 && (crStart === existingBytes || !crMatch);
      if (status === 206 && existingBytes > 0 && crMatch && crStart !== existingBytes) {
        // Server returned a mismatched Range start offset — discard stale .part and restart cleanly from 0
        res.resume();
        try { fs.unlinkSync(partPath); } catch {}
        continue;
      }
      const startOffset = isPartial ? existingBytes : 0;
      const contentLen = Number(res.headers["content-length"] || "0") || 0;
      const totalBytes = crTotal > 0
        ? crTotal
        : contentLen > 0
          ? startOffset + contentLen
          : knownTotalBytes;
      if (totalBytes > 0) knownTotalBytes = totalBytes;

      const out = fs.createWriteStream(partPath, {
        flags: isPartial ? "a" : "w",
        highWaterMark: 256 * 1024
      });

      let written = startOffset;
      let anchorAt = Date.now();
      let anchorBytes = written;
      let smoothSpeed = 0;

      await new Promise((resolve, reject) => {
        let settled = false;
        let stallTimer = null;

        const armStallWatchdog = () => {
          if (stallTimer) clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            const stErr = new Error("Đường truyền tạm ngưng quá 25 giây — đang tự nối tiếp...");
            stErr.code = "STALL_TIMEOUT";
            res.destroy(stErr);
            req.destroy(stErr);
          }, stallTimeoutMs);
        };

        const cleanup = () => {
          if (stallTimer) {
            clearTimeout(stallTimer);
            stallTimer = null;
          }
          signal?.removeEventListener?.("abort", onAbort);
        };

        const closeOutThen = (cb) => {
          if (out.closed || out.destroyed) return cb();
          let doneClose = false;
          const finish = () => {
            if (doneClose) return;
            doneClose = true;
            cb();
          };
          out.once("close", finish);
          try {
            out.end();
          } catch {
            finish();
          }
        };

        const finishErr = (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          try { res.destroy(); } catch {}
          try { req.destroy(); } catch {}
          closeOutThen(() => reject(err));
        };

        const finishOk = () => {
          if (settled) return;
          settled = true;
          cleanup();
          closeOutThen(() => resolve());
        };

        const onAbort = () => finishErr(createAbortError());
        signal?.addEventListener?.("abort", onAbort, { once: true });
        armStallWatchdog();

        out.on("error", finishErr);
        res.on("error", finishErr);
        res.on("aborted", () => {
          const e = new Error("Kết nối tải tệp bị ngắt giữa chừng");
          e.code = "ECONNRESET";
          finishErr(e);
        });
        res.on("close", () => {
          if (!settled && !res.complete) {
            const e = new Error("Kết nối tải tệp bị đóng đột ngột");
            e.code = "ECONNRESET";
            finishErr(e);
          }
        });

        res.on("data", (chunk) => {
          if (settled) return;
          armStallWatchdog();
          written += chunk.length;
          if (!out.write(chunk)) {
            res.pause();
            out.once("drain", () => {
              if (!settled) res.resume();
            });
          }
          const now = Date.now();
          const dt = (now - anchorAt) / 1000;
          if (dt >= 0.2) {
            const instSpd = (written - anchorBytes) / dt;
            smoothSpeed = smoothSpeed > 0 ? smoothSpeed * 0.65 + instSpd * 0.35 : instSpd;
            anchorAt = now;
            anchorBytes = written;
            const rem = Math.max(0, totalBytes - written);
            const pct = totalBytes > 0 ? Math.min(99, Math.round((written / totalBytes) * 100)) : 0;
            onProgress?.({
              downloadedBytes: written,
              totalBytes,
              percent: pct,
              speedBytesPerSec: Math.round(smoothSpeed),
              etaSec: smoothSpeed > 1024 ? Math.ceil(rem / smoothSpeed) : null
            });
          }
        });

        res.on("end", () => {
          if (res.complete === false || (totalBytes > 0 && written < totalBytes)) {
            const e = new Error(`Đường truyền dừng sớm ở ${(written / 1048576).toFixed(1)} MB / ${(totalBytes / 1048576).toFixed(1)} MB`);
            e.code = "ERR_PREMATURE_EOF";
            return finishErr(e);
          }
          finishOk();
        });
      });

      const finalOnDisk = fs.existsSync(partPath) ? fs.statSync(partPath).size : written;
      onProgress?.({
        downloadedBytes: finalOnDisk,
        totalBytes: knownTotalBytes || finalOnDisk,
        percent: knownTotalBytes > 0 ? Math.min(99, Math.round((finalOnDisk / knownTotalBytes) * 100)) : 99,
        speedBytesPerSec: Math.round(smoothSpeed),
        etaSec: 0
      });
      return { bytes: finalOnDisk, totalBytes: knownTotalBytes || finalOnDisk };
    } catch (err) {
      if (signal?.aborted || !isRetryableDownloadError(err)) {
        throw err;
      }

      const bytesAfterAttempt = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
      if (bytesAfterAttempt > bytesBeforeAttempt) {
        consecutiveZeroProgress = 0;
      } else {
        consecutiveZeroProgress++;
      }

      // Switch to IPv4 after any socket drop (bypasses unstable ISP IPv6 routing to Cloudflare/HF)
      forceIpv4 = true;

      if (consecutiveZeroProgress > maxZeroProgressRetries || totalAttempts >= maxTotalAttempts) {
        throw new Error(
          `Mất kết nối khi tải ${label} sau ${totalAttempts} lần thử (${err.code || err.message}). Đã lưu ${(bytesAfterAttempt / 1048576).toFixed(1)} MB — nhấn Tải lại để tiếp tục.`
        );
      }

      const delayMs = Math.min(8000, 1200 * Math.max(1, consecutiveZeroProgress || 1));
      onRetry?.({
        attempt: totalAttempts,
        consecutiveZeroProgress,
        downloadedBytes: bytesAfterAttempt,
        totalBytes: knownTotalBytes,
        forceIpv4,
        delayMs,
        reason: err.code || err.message
      });
      await sleepAbortable(delayMs, signal);
    }
  }
}
