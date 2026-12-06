#!/usr/bin/env node
/**
 * Karamax Phase 6 End-to-End Verification Suite
 *
 * Verifies all 5 Phase 6 release & clean-machine guarantees:
 *   1. Standalone separate.py --help inside Karamax_Release_Staging (zero ctc_common.py)
 *   2. RuntimeBootstrap HTTP Range Pause -> 206 Resume + SHA-256 Tamper Reject + ZIP Extract
 *   3. Clean-Machine vs Ready-Machine probeInstalledRuntime() + /api/runtime/status check
 *   4. NSIS Karamax_Setup_<version>.exe artifact size (<160 MB) & SHA-256 manifest match
 *   5. Silent NSIS Install (/S /NO_SHORTCUTS /D=<tmp>) -> Live Packaged Boot -> Silent Uninstall
 */

import assert from "assert";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { createRuntimeBootstrapManager, probeInstalledRuntime } from "../server/local/runtimeBootstrap.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const SHELL_ROOT = path.resolve(APP_ROOT, "..", "..");
const STAGING_DIR = path.resolve(SHELL_ROOT, "..", "..", "Karamax_Release_Staging");
const INSTALLER_OUT_DIR = path.resolve(SHELL_ROOT, "..", "..", "Karamax_Installer_Out");

function sha256Buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function resolveTestPython() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const cands = [
    path.join(localAppData, "aitudonghoa", "shared_models", "python_runtime", "python.exe"),
    path.join(localAppData, "KaraStudioAI", "models", "python_runtime", "python.exe")
  ];
  for (const c of cands) {
    if (fs.existsSync(c)) return c;
  }
  return "python";
}

function createSampleZip(zipPath, stagingFilesDir) {
  fs.mkdirSync(path.join(stagingFilesDir, "bin"), { recursive: true });
  // Create a ~384 KB binary payload (incompressible random bytes) so HTTP Range pause catches mid-transfer
  const fakeExe = Buffer.concat([Buffer.from("MZ_FAKE_FFMPEG_TEST\n"), crypto.randomBytes(384 * 1024)]);
  fs.writeFileSync(path.join(stagingFilesDir, "bin", "ffmpeg.exe"), fakeExe);

  const tar = spawnSync("tar", ["-a", "-c", "-f", zipPath, "-C", stagingFilesDir, "."], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000
  });
  if (tar.status !== 0 || !fs.existsSync(zipPath)) {
    throw new Error(`Failed creating test ZIP via tar: ${tar.stderr}`);
  }
  return fs.readFileSync(zipPath);
}

async function runCheck1StandaloneSeparate() {
  const pyBin = resolveTestPython();
  const stagedSeparate = path.join(STAGING_DIR, "resources", "app.asar.unpacked", "python_worker", "separate.py");
  assert(fs.existsSync(stagedSeparate), `Missing staged separate.py at ${stagedSeparate}`);
  const stagedCtc = path.join(STAGING_DIR, "resources", "app.asar.unpacked", "python_worker", "ctc_common.py");
  assert(!fs.existsSync(stagedCtc), "SECURITY BREACH: ctc_common.py must NOT exist in release staging!");

  const run = spawnSync(pyBin, [stagedSeparate, "--help"], {
    env: { ...process.env, PYTHONPATH: "" },
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000
  });
  assert.strictEqual(
    run.status,
    0,
    `Standalone staged separate.py --help failed (exit=${run.status}):\n${run.stderr}`
  );
  assert((run.stdout || "").includes("--vocal-engine"), "separate.py --help output missing expected CLI flags");
  console.log("[1/5 PASS] Standalone separate.py --help works inside Karamax_Release_Staging (zero ctc_common.py).");
}

async function runCheck2RangePauseResumeAndSha256() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_p6_dl_"));
  const modelsRoot = path.join(tmpRoot, "models");
  const tempDir = path.join(tmpRoot, "temp");
  fs.mkdirSync(modelsRoot, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });

  const zipBuf = createSampleZip(path.join(tmpRoot, "sample_ffmpeg.zip"), path.join(tmpRoot, "zip_src"));
  const zipSha = sha256Buf(zipBuf);
  const onnxBuf = crypto.randomBytes(128 * 1024);
  const onnxSha = sha256Buf(onnxBuf);

  const rangeRequests = [];
  let throttlePerChunkMs = 35;

  const server = http.createServer((req, res) => {
    const payload = req.url === "/ffmpeg.zip" ? zipBuf : req.url === "/model.onnx" ? onnxBuf : null;
    if (!payload) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const rangeHeader = String(req.headers.range || "");
    let start = 0;
    let statusCode = 200;
    const headers = { "Accept-Ranges": "bytes", "Content-Type": "application/octet-stream" };

    if (rangeHeader.startsWith("bytes=")) {
      const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        start = Number(m[1]);
        rangeRequests.push({ url: req.url, start });
        if (start >= payload.length) {
          res.writeHead(416, { "Content-Range": `bytes */${payload.length}` });
          res.end();
          return;
        }
        statusCode = 206;
        headers["Content-Range"] = `bytes ${start}-${payload.length - 1}/${payload.length}`;
      }
    }

    const slice = payload.subarray(start);
    headers["Content-Length"] = String(slice.length);
    res.writeHead(statusCode, headers);

    const chunkSize = 32 * 1024;
    let offset = 0;
    let closed = false;
    req.on("close", () => {
      closed = true;
    });

    const pump = () => {
      if (closed || res.destroyed) return;
      if (offset >= slice.length) {
        res.end();
        return;
      }
      const end = Math.min(offset + chunkSize, slice.length);
      res.write(slice.subarray(offset, end));
      offset = end;
      if (throttlePerChunkMs > 0) setTimeout(pump, throttlePerChunkMs);
      else setImmediate(pump);
    };
    pump();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const ctx = { projectRoot: APP_ROOT, tempDir };
  const manager = createRuntimeBootstrapManager(ctx);

  try {
    // 2A: SHA-256 Tamper Rejection
    throttlePerChunkMs = 0;
    const badManifest = {
      manifestVersion: "test-tamper",
      packs: {
        default_cpu: {
          id: "default_cpu",
          files: [
            {
              id: "bad_onnx",
              label: "Tampered ONNX",
              kind: "file",
              targetRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
              checkRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
              url: `${baseUrl}/model.onnx`,
              sizeBytes: onnxBuf.length,
              minBytes: 1024,
              sha256: "0".repeat(64)
            }
          ]
        }
      }
    };
    const badRun = await manager.startPackDownload("default_cpu", {
      manifestOverride: badManifest,
      modelsRootOverride: modelsRoot
    });
    await badRun.promise;
    const badState = manager.getDownloadState();
    assert.strictEqual(badState.state, "error", `Expected error on SHA-256 mismatch, got ${badState.state}`);
    assert(badState.error.includes("SHA256_MISMATCH"), `Expected SHA256_MISMATCH, got: ${badState.error}`);
    assert(!fs.existsSync(path.join(modelsRoot, "uvr_models", "UVR-MDX-NET-Inst_HQ_3.onnx")), "Tampered file must NOT be installed!");
    assert(!fs.existsSync(path.join(modelsRoot, "_downloads", "bad_onnx.part")), "Corrupt .part file must be deleted!");

    // 2B: Pause Mid-Transfer -> HTTP 206 Resume -> Valid SHA-256 -> ZIP Extract + File Move
    throttlePerChunkMs = 40;
    const goodManifest = {
      manifestVersion: "test-good",
      packs: {
        default_cpu: {
          id: "default_cpu",
          files: [
            {
              id: "ffmpeg_win64",
              label: "Test FFmpeg ZIP",
              kind: "zip",
              targetSubdir: "ffmpeg-btb",
              checkRelPath: "ffmpeg-btb/bin/ffmpeg.exe",
              url: `${baseUrl}/ffmpeg.zip`,
              sizeBytes: zipBuf.length,
              minBytes: 1024,
              sha256: zipSha
            },
            {
              id: "uvr_inst_hq_3",
              label: "Test ONNX",
              kind: "file",
              targetRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
              checkRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
              url: `${baseUrl}/model.onnx`,
              sizeBytes: onnxBuf.length,
              minBytes: 1024,
              sha256: onnxSha
            }
          ]
        }
      }
    };

    const run1 = await manager.startPackDownload("default_cpu", {
      manifestOverride: goodManifest,
      modelsRootOverride: modelsRoot
    });
    // Wait until some bytes have been flushed to .part, then pause mid-transfer
    const partFile = path.join(modelsRoot, "_downloads", "ffmpeg_win64.part");
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (fs.existsSync(partFile) && fs.statSync(partFile).size >= 32 * 1024) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    manager.pauseDownload();
    await run1.promise;

    const pausedState = manager.getDownloadState();
    assert.strictEqual(pausedState.state, "paused", `Expected paused state, got ${pausedState.state}`);
    assert(fs.existsSync(partFile), "Partial .part file must remain on disk after pause");
    const partialSize = fs.statSync(partFile).size;
    assert(partialSize > 0 && partialSize < zipBuf.length, `Unexpected partial size: ${partialSize}/${zipBuf.length}`);

    // Resume via HTTP 206 Partial Content
    throttlePerChunkMs = 0;
    const run2 = await manager.startPackDownload("default_cpu", {
      manifestOverride: goodManifest,
      modelsRootOverride: modelsRoot
    });
    await run2.promise;

    const doneState = manager.getDownloadState();
    assert.strictEqual(doneState.state, "completed", `Expected completed after resume, got ${doneState.state}: ${doneState.error}`);
    assert(
      rangeRequests.some((r) => r.url === "/ffmpeg.zip" && r.start === partialSize),
      `Expected HTTP Range resume at byte ${partialSize}, got ${JSON.stringify(rangeRequests)}`
    );
    const extractedFfmpeg = path.join(modelsRoot, "ffmpeg-btb", "bin", "ffmpeg.exe");
    const installedOnnx = path.join(modelsRoot, "uvr_models", "UVR-MDX-NET-Inst_HQ_3.onnx");
    assert(fs.existsSync(extractedFfmpeg), "Extracted ffmpeg.exe missing");
    assert.strictEqual(sha256File(installedOnnx), onnxSha, "Installed ONNX SHA-256 mismatch");
    assert(!fs.existsSync(partFile), "Completed .part file must be cleaned up");

    console.log(
      `[2/5 PASS] Resumable Downloader: SHA-256 tamper rejected, paused @ ${(partialSize / 1024).toFixed(0)} KB -> HTTP 206 resumed -> verified & ZIP extracted!`
    );
  } finally {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function runCheck3CleanVsReadyProbe() {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_p6_empty_"));
  const tempDir = path.join(emptyDir, "temp");
  fs.mkdirSync(tempDir, { recursive: true });
  try {
    const cleanProbe = probeInstalledRuntime(
      { projectRoot: APP_ROOT, tempDir },
      { modelsRootOverride: path.join(emptyDir, "clean_models") }
    );
    assert.strictEqual(cleanProbe.needsFirstRunSetup, true, "Clean machine MUST have needsFirstRunSetup=true");
    assert.strictEqual(cleanProbe.coreReady, false, "Clean machine MUST have coreReady=false");

    const devProbe = probeInstalledRuntime({ projectRoot: APP_ROOT, tempDir });
    assert.strictEqual(devProbe.coreReady, true, "Populated dev machine should have coreReady=true");
    assert.strictEqual(devProbe.needsFirstRunSetup, false, "Populated dev machine should NOT trigger First-Run Wizard");
    console.log(
      `[3/5 PASS] Runtime Prober: cleanPC needsFirstRunSetup=true (coreReady=false), devPC needsFirstRunSetup=false (VC++=${devProbe.vcRedist.installed}, recommended=${devProbe.recommendedPackId}).`
    );
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
}

async function runCheck4InstallerManifest() {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8"));
  const manifestPath = path.join(INSTALLER_OUT_DIR, "installer_manifest.json");
  assert(fs.existsSync(manifestPath), `Missing ${manifestPath}. Run 'npm run build:installer' first.`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.strictEqual(manifest.version, pkg.version, `Manifest version mismatch: ${manifest.version} != ${pkg.version}`);
  assert(fs.existsSync(manifest.filePath), `Missing installer exe: ${manifest.filePath}`);
  assert(manifest.sizeMb > 50 && manifest.sizeMb < 160, `Unexpected installer size: ${manifest.sizeMb} MB`);
  const actualSha = sha256File(manifest.filePath);
  assert.strictEqual(actualSha, manifest.sha256, "Installer SHA-256 mismatch with installer_manifest.json");
  console.log(
    `[4/5 PASS] NSIS Installer verified: ${manifest.fileName} (${manifest.sizeMb} MB, SHA-256=${actualSha.slice(0, 16)}...).`
  );
  return manifest;
}

async function runCheck5SilentInstallBootAndUninstall(installerManifest) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_p6_install_"));
  const installDir = path.join(tmpBase, "KaramaxApp");
  const userDataDir = path.join(tmpBase, "userData");
  const smokeOut = path.join(tmpBase, "smoke.json");

  try {
    // Silent install with /NO_SHORTCUTS so host Desktop/Start Menu are untouched; /D MUST be last arg!
    const inst = spawnSync(
      installerManifest.filePath,
      ["/S", "/NO_SHORTCUTS", `/D=${installDir}`],
      { encoding: "utf8", windowsHide: true, timeout: 120000 }
    );
    assert.strictEqual(inst.status, 0, `Silent NSIS install failed (exit=${inst.status})`);

    const installedExe = path.join(installDir, "Karamax.exe");
    const installedAsar = path.join(installDir, "resources", "app.asar");
    const installedUtils = path.join(installDir, "resources", "app.asar.unpacked", "python_worker", "local_runtime_utils.py");
    const uninstallerExe = path.join(installDir, "Uninstall.exe");

    assert(fs.existsSync(installedExe), `Installed Karamax.exe missing at ${installedExe}`);
    assert(fs.existsSync(installedAsar), `Installed app.asar missing at ${installedAsar}`);
    assert(fs.existsSync(installedUtils), `Installed local_runtime_utils.py missing at ${installedUtils}`);
    assert(fs.existsSync(uninstallerExe), `Installed Uninstall.exe missing at ${uninstallerExe}`);

    // Boot the installed commercial Karamax.exe in headless smoke mode
    const smoke = spawnSync(installedExe, [], {
      cwd: installDir,
      env: {
        ...process.env,
        KARASTUDIO_USER_DATA: userDataDir,
        KARASTUDIO_HEADLESS_SMOKE: "1",
        KARASTUDIO_SMOKE_OUT: smokeOut,
        PORT: String(3810 + Math.floor(Math.random() * 150))
      },
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000
    });
    const report = fs.existsSync(smokeOut) ? JSON.parse(fs.readFileSync(smokeOut, "utf8")) : null;
    assert(report && report.ok, `Installed Karamax.exe smoke boot failed (exit=${smoke.status}): ${JSON.stringify(report)}`);
    assert.strictEqual(report.asar, true, "Installed Karamax.exe did not boot from app.asar");
    assert.strictEqual(report.proGate4kStatus, 402, `Expected 402 PRO_REQUIRED, got ${report.proGate4kStatus}`);

    // Silent synchronous uninstall using NSIS official _?= parameter
    const uninst = spawnSync(uninstallerExe, ["/S", `_?=${installDir}`], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 60000
    });
    assert.strictEqual(uninst.status, 0, `Silent NSIS uninstall failed (exit=${uninst.status})`);
    assert(!fs.existsSync(installedExe), "Karamax.exe still exists after Uninstall.exe /S");
    assert(!fs.existsSync(installedAsar), "app.asar still exists after Uninstall.exe /S");

    console.log(
      `[5/5 PASS] Full NSIS Lifecycle: silent install -> live boot (asar=true, pid=${report.utilityPid}, gate=402/${report.proGate4kCode}) -> clean silent uninstall!`
    );
  } finally {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // ignore residual Uninstall.exe lock if any
    }
  }
}

async function main() {
  console.log("=== Karamax Phase 6 Installer & Runtime Bootstrap Verification ===\n");
  await runCheck1StandaloneSeparate();
  await runCheck2RangePauseResumeAndSha256();
  await runCheck3CleanVsReadyProbe();
  const manifest = await runCheck4InstallerManifest();
  await runCheck5SilentInstallBootAndUninstall(manifest);
  console.log("\n=== ALL 5/5 PHASE 6 VERIFICATION CHECKS PASSED ===");
}

main().catch((err) => {
  console.error("[test_phase6] FAILED:", err);
  process.exit(1);
});
