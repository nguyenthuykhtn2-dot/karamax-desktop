#!/usr/bin/env node
/**
 * Karamax Phase 7 End-to-End Verification Suite
 *
 * Verifies all 5 Phase 7 Auto-Updater & Release Operations guarantees:
 *   1. Live CloudServer GET /v1/updates/latest (Ed25519 signed) + HTTP 426 CLIENT_UPGRADE_REQUIRED
 *   2. Tampered / Wrong-Key Ed25519 Release Manifest strict rejection (MANIFEST_SIGNATURE_INVALID)
 *   3. Tampered Installer Binary SHA-256 strict rejection + automatic .part deletion
 *   4. Resumable HTTP 206 Pause/Resume + Ed25519 + SHA-256 + TOCTOU disk-swap protection on applyUpdate
 *   5. release_pipeline.mjs Ed25519 signing + pack_runtime_zips.mjs --dry-run verification
 */

import assert from "assert";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";
import {
  compareSemver,
  createAutoUpdater,
  verifySignedReleaseManifest
} from "../server/local/autoUpdater.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const SHELL_ROOT = path.resolve(APP_ROOT, "..", "..");
const CLOUD_APP_MJS = path.resolve(SHELL_ROOT, "..", "..", "Karamax_CloudServer", "control_api", "src", "app.mjs");

function sha256Buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function startRangeFileServer(payloadBuf) {
  const rangeRequests = [];
  let throttleMs = 0;

  const server = http.createServer((req, res) => {
    if (!req.url || !req.url.endsWith(".exe")) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    let start = 0;
    let code = 200;
    const headers = { "Accept-Ranges": "bytes", "Content-Type": "application/octet-stream" };
    const rh = String(req.headers.range || "");
    if (rh.startsWith("bytes=")) {
      const m = rh.match(/bytes=(\d+)-/);
      if (m) {
        start = Number(m[1]);
        rangeRequests.push(start);
        if (start >= payloadBuf.length) {
          res.writeHead(416, { "Content-Range": `bytes */${payloadBuf.length}` });
          res.end();
          return;
        }
        code = 206;
        headers["Content-Range"] = `bytes ${start}-${payloadBuf.length - 1}/${payloadBuf.length}`;
      }
    }
    const slice = payloadBuf.subarray(start);
    headers["Content-Length"] = String(slice.length);
    res.writeHead(code, headers);

    const chunkSize = 32 * 1024;
    let off = 0;
    let closed = false;
    req.on("close", () => { closed = true; });
    const pump = () => {
      if (closed || res.destroyed) return;
      if (off >= slice.length) { res.end(); return; }
      const end = Math.min(off + chunkSize, slice.length);
      res.write(slice.subarray(off, end));
      off = end;
      if (throttleMs > 0) setTimeout(pump, throttleMs);
      else setImmediate(pump);
    };
    pump();
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    rangeRequests,
    setThrottle: (ms) => { throttleMs = ms; },
    close: () => new Promise((r) => server.close(r))
  };
}

async function run() {
  console.log("=== Karamax Phase 7 Auto-Updater & Release Operations Verification ===\n");
  assert.strictEqual(compareSemver("1.4.0", "1.3.0"), 1);
  assert.strictEqual(compareSemver("1.2.9", "1.3.0"), -1);
  assert.strictEqual(compareSemver("1.4.0", "v1.4.0"), 0);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_p7_"));
  const updatesDir = path.join(tmpRoot, "updates");
  const fakeInstallerBuf = Buffer.concat([Buffer.from("MZ_KARAMAX_FAKE_SETUP_150"), crypto.randomBytes(384 * 1024)]);
  const realInstallerSha = sha256Buf(fakeInstallerBuf);

  const kp = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const wrongKp = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });

  const fileSrv = await startRangeFileServer(fakeInstallerBuf);
  const { buildControlApiApp } = await import(pathToFileURL(CLOUD_APP_MJS).href);
  const { app: cloudApp } = await buildControlApiApp({
    logger: false,
    configOverrides: {
      jwtSecret: "p7-test-secret",
      ed25519PrivateKeyPem: kp.privateKey,
      ed25519PublicKeyPem: kp.publicKey,
      minClientVersion: "1.3.0",
      releaseManifestFile: "",
      releaseUseR2Presign: false,
      releaseLatestVersion: "1.5.0",
      releaseCdnBaseUrl: fileSrv.baseUrl,
      releaseInstallerSizeBytes: fakeInstallerBuf.length,
      releaseInstallerSha256: realInstallerSha
    }
  });
  const cloudAddr = await cloudApp.listen({ port: 0, host: "127.0.0.1" });

  try {
    // 1. Live CloudServer GET /v1/updates/latest + 426 CLIENT_UPGRADE_REQUIRED
    const oldReq = await fetch(`${cloudAddr}/v1/license/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Karamax-Version": "1.2.0" },
      body: "{}"
    });
    assert.strictEqual(oldReq.status, 426, `Expected 426 for v1.2.0 < min v1.3.0, got ${oldReq.status}`);
    const oldBody = await oldReq.json();
    assert.strictEqual(oldBody.code, "CLIENT_UPGRADE_REQUIRED");

    const okReq = await fetch(`${cloudAddr}/v1/license/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Karamax-Version": "1.4.0" },
      body: "{}"
    });
    assert.notStrictEqual(okReq.status, 426, "v1.4.0 must not be blocked with 426");

    const latestRes = await (await fetch(`${cloudAddr}/v1/updates/latest`)).json();
    assert(latestRes.ok && latestRes.signedManifest, "CloudServer /v1/updates/latest missing signedManifest");
    console.log("[1/5 PASS] CloudServer GET /v1/updates/latest (Ed25519 signed) & HTTP 426 minClientVersion gate verified.");

    // 2. Tampered / Wrong-Key Ed25519 Manifest Rejection
    const validVerify = verifySignedReleaseManifest(latestRes.signedManifest, kp.publicKey);
    assert.strictEqual(validVerify.valid, true, "Valid signedManifest failed verification");

    const [pPart, sPart] = latestRes.signedManifest.split(".");
    const tamperedSig = `${pPart}.${sPart.slice(0, -2)}${sPart.endsWith("AA") ? "BB" : "AA"}`;
    assert.strictEqual(verifySignedReleaseManifest(tamperedSig, kp.publicKey).code, "MANIFEST_SIGNATURE_INVALID");
    assert.strictEqual(verifySignedReleaseManifest(latestRes.signedManifest, wrongKp.publicKey).code, "MANIFEST_SIGNATURE_INVALID");
    assert.strictEqual(verifySignedReleaseManifest("", kp.publicKey).code, "MANIFEST_UNSIGNED");
    console.log("[2/5 PASS] Ed25519 Manifest Verification rejects 1-byte tamper, wrong key & unsigned payloads.");

    // 3. Installer SHA-256 Tamper Rejection
    const { app: badCloud } = await buildControlApiApp({
      logger: false,
      configOverrides: {
        jwtSecret: "p7-bad-sha",
        ed25519PrivateKeyPem: kp.privateKey,
        ed25519PublicKeyPem: kp.publicKey,
        minClientVersion: "1.3.0",
        releaseManifestFile: "",
        releaseUseR2Presign: false,
        releaseLatestVersion: "1.5.0",
        releaseCdnBaseUrl: fileSrv.baseUrl,
        releaseInstallerSizeBytes: fakeInstallerBuf.length,
        releaseInstallerSha256: "f".repeat(64)
      }
    });
    const badCloudAddr = await badCloud.listen({ port: 0, host: "127.0.0.1" });
    try {
      const badUpdater = createAutoUpdater({ dataRoot: tmpRoot, appVersion: "1.4.0" });
      const chkBad = await badUpdater.checkForUpdates({
        cloudBaseUrlOverride: badCloudAddr,
        publicKeyOverride: kp.publicKey,
        updatesDirOverride: updatesDir
      });
      assert.strictEqual(chkBad.ok, true);
      const dlBad = await badUpdater.startDownload({ updatesDirOverride: updatesDir });
      await dlBad.promise;
      const stBad = badUpdater.getStatusSnapshot().download;
      assert.strictEqual(stBad.state, "error");
      assert.strictEqual(stBad.code, "INSTALLER_SHA256_MISMATCH");
      assert(!fs.existsSync(path.join(updatesDir, "Karamax_Setup_1.5.0.exe.part")), "Corrupt .part must be deleted");
      assert(!fs.existsSync(path.join(updatesDir, "Karamax_Setup_1.5.0.exe")), "Corrupt .exe must never be installed");
    } finally {
      await badCloud.close();
    }
    console.log("[3/5 PASS] Installer SHA-256 mismatch rejected (INSTALLER_SHA256_MISMATCH) & corrupt .part deleted.");

    // 4. Resumable HTTP 206 Pause/Resume + Mandatory Upgrade Flag + TOCTOU Guard
    const updater = createAutoUpdater({ dataRoot: tmpRoot, appVersion: "1.2.0" });
    const chk = await updater.checkForUpdates({
      cloudBaseUrlOverride: cloudAddr,
      publicKeyOverride: kp.publicKey,
      currentVersionOverride: "1.2.0",
      updatesDirOverride: updatesDir
    });
    assert.strictEqual(chk.ok, true);
    assert.strictEqual(chk.check.signatureVerified, true);
    assert.strictEqual(chk.check.updateAvailable, true);
    assert.strictEqual(chk.check.updateRequired, true, "v1.2.0 < min v1.3.0 must trigger updateRequired=true");

    fileSrv.setThrottle(40);
    const run1 = await updater.startDownload({ updatesDirOverride: updatesDir });
    const partPath = path.join(updatesDir, "Karamax_Setup_1.5.0.exe.part");
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (fs.existsSync(partPath) && fs.statSync(partPath).size >= 32 * 1024) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    updater.pauseDownload();
    await run1.promise;
    assert.strictEqual(updater.getStatusSnapshot().download.state, "paused");
    const partialBytes = fs.statSync(partPath).size;
    assert(partialBytes > 0 && partialBytes < fakeInstallerBuf.length, `Unexpected partial size: ${partialBytes}`);

    fileSrv.setThrottle(0);
    const run2 = await updater.startDownload({ updatesDirOverride: updatesDir });
    await run2.promise;
    const readySnap = updater.getStatusSnapshot().download;
    assert.strictEqual(readySnap.state, "ready", `Expected ready after resume, got ${readySnap.state}: ${readySnap.error}`);
    assert.strictEqual(readySnap.verifiedSha256, realInstallerSha);
    assert(fileSrv.rangeRequests.includes(partialBytes), `Expected HTTP 206 resume from byte ${partialBytes}`);

    // Valid dry-run apply
    const applyOk = await updater.applyUpdate({ dryRun: true });
    assert.strictEqual(applyOk.ok, true);
    assert.strictEqual(applyOk.verifiedSha256, realInstallerSha);

    // TOCTOU tamper test: flip 1 byte in downloaded verified .exe right before apply
    const swapped = fs.readFileSync(readySnap.filePath);
    swapped[100] ^= 0xff;
    fs.writeFileSync(readySnap.filePath, swapped);
    const applyTampered = await updater.applyUpdate({ dryRun: true });
    assert.strictEqual(applyTampered.ok, false);
    assert.strictEqual(applyTampered.code, "INSTALLER_TOCTOU_SHA256_MISMATCH");
    assert(!fs.existsSync(readySnap.filePath), "TOCTOU-tampered installer must be deleted immediately!");
    console.log(
      `[4/5 PASS] Resumable Auto-Updater: paused @ ${(partialBytes / 1024).toFixed(0)} KB -> HTTP 206 resumed -> Ed25519+SHA256 OK -> TOCTOU swap blocked!`
    );

    // 5. release_pipeline.mjs Ed25519 signing + pack_runtime_zips.mjs --dry-run
    const pipeOut = path.join(tmpRoot, "pipe_out");
    fs.mkdirSync(pipeOut, { recursive: true });
    const fakeExePath = path.join(pipeOut, "Karamax_Setup_1.4.0.exe");
    fs.writeFileSync(fakeExePath, fakeInstallerBuf);
    fs.writeFileSync(
      path.join(pipeOut, "installer_manifest.json"),
      JSON.stringify({
        productName: "Karamax",
        version: "1.4.0",
        fileName: "Karamax_Setup_1.4.0.exe",
        filePath: fakeExePath,
        sizeBytes: fakeInstallerBuf.length,
        sizeMb: 0.37,
        sha256: realInstallerSha
      }),
      "utf8"
    );
    const privPath = path.join(tmpRoot, "ed25519_priv.pem");
    fs.writeFileSync(privPath, kp.privateKey, "utf8");

    const pipeRes = spawnSync(
      process.execPath,
      [
        path.join(APP_ROOT, "scripts", "release_pipeline.mjs"),
        "--skip-build",
        "--version=1.4.0",
        `--out-dir=${pipeOut}`,
        `--ed25519-key=${privPath}`
      ],
      { cwd: APP_ROOT, encoding: "utf8", windowsHide: true, timeout: 20000 }
    );
    assert.strictEqual(pipeRes.status, 0, `release_pipeline.mjs failed:\n${pipeRes.stdout}\n${pipeRes.stderr}`);
    const emitted = JSON.parse(fs.readFileSync(path.join(pipeOut, "release_manifest.json"), "utf8"));
    const verifyPipe = verifySignedReleaseManifest(emitted.signedManifest, kp.publicKey);
    assert.strictEqual(verifyPipe.valid, true, "Emitted release_manifest.json failed Ed25519 verification");
    assert.strictEqual(verifyPipe.manifest.installer.sha256, realInstallerSha);

    const packRes = spawnSync(
      process.execPath,
      [path.join(APP_ROOT, "scripts", "pack_runtime_zips.mjs"), "--dry-run"],
      { cwd: APP_ROOT, encoding: "utf8", windowsHide: true, timeout: 30000 }
    );
    assert.strictEqual(packRes.status, 0, `pack_runtime_zips.mjs --dry-run failed:\n${packRes.stdout}\n${packRes.stderr}`);
    console.log("[5/5 PASS] release_pipeline.mjs (Ed25519 manifest signing) & pack_runtime_zips.mjs (--dry-run) verified.");

    console.log("\n=== ALL 5/5 PHASE 7 AUTO-UPDATER & RELEASE CHECKS PASSED ===");
  } finally {
    await cloudApp.close();
    await fileSrv.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("[test_phase7] FAILED:", err);
  process.exit(1);
});
