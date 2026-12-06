// Karamax SemVer & Ed25519 Signed Release Manifest Verification Helpers (Phase 7)
// Routes Ed25519 verification through licenseGuard.mjs (compiled into V8 bytecode in release).

import fs from "fs";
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

export async function downloadResumableToPart({ url, partPath, fallbackSize = 0, userAgent = "KaramaxDesktop/1.4", signal, onProgress }) {
  const existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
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

  const out = fs.createWriteStream(partPath, { flags: isPartial ? "a" : "w" });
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
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (streamErr) {
    try { await reader.cancel(); } catch {}
    await new Promise((resolve) => out.end(() => resolve()));
    throw streamErr;
  }

  return { bytes: written, totalBytes };
}
