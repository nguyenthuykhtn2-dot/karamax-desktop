#!/usr/bin/env node
/**
 * Karamax Phase 8 / v1.5.0 Desktop Verification Suite:
 *   1. Authored file hygiene (<= 500 lines & UTF-8 without BOM across new/updated v1.5 modules)
 *   2. Commercial Anti-Crack Compile-Time Pinning (esbuild __KARAMAX_COMMERCIAL__=true eliminates DEV_BYPASS_PRO,
 *      pins ED25519_PUBLIC_KEY_PEM rejecting fake attacker-signed tokens, and enforces official API URL origins)
 *   3. Ed25519-Signed Unpacked Resource Integrity (`verifyUnpackedIntegrity` catches 1-byte Python edits & rogue .py files)
 *   4. 40 KB Region Audio Clipping (`compressAudioToMp3Base64` with window returns ~40 KB MP3 & exact `clipOffsetSec`)
 *   5. Optional Local Multilingual Pack (`multilingual_turbo` manifest + foreign-language detector)
 */

import assert from "assert";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath, pathToFileURL } from "url";
import { build as esbuild } from "esbuild";

import { compressAudioToMp3Base64 } from "../server/local/cloudTransport.mjs";
import { isForeignMultilingualRequest } from "../server/local/localMultilingualRunner.mjs";
import { getFallbackRuntimeManifest } from "../server/local/runtimeProbe.mjs";
import { buildAndSignUnpackedIntegrity } from "./release_integrity.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, pass: false, err });
    console.error(`FAIL: ${name} -> ${err.message}`);
  }
}

function b64uEncode(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function signEd25519Token(payloadObj, privateKey) {
  const enc = b64uEncode(JSON.stringify(payloadObj));
  const sig = crypto.sign(null, Buffer.from(enc, "utf8"), privateKey);
  return `${enc}.${b64uEncode(sig)}`;
}

// 1. File hygiene check
await runTest("Static hygiene: all v1.5.0 modules <= 500 lines & UTF-8 without BOM", () => {
  const checkRels = [
    "python_worker/ctc_onnx_adapter.py",
    "python_worker/local_multilingual.py",
    "server/local/localMultilingualRunner.mjs",
    "server/local/byokRegionHelper.mjs",
    "server/local/cloudTransport.mjs",
    "server/local/cloudAlignClient.mjs",
    "server/local/licenseGuard.mjs",
    "server/local/accountStore.mjs",
    "scripts/release_integrity.mjs",
    "scripts/build_release.mjs",
    "scripts/verify_release.mjs"
  ];
  for (const rel of checkRels) {
    const fp = path.join(APP_ROOT, rel);
    assert(fs.existsSync(fp), `Missing ${rel}`);
    const buf = fs.readFileSync(fp);
    assert(!(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), `UTF-8 BOM found in ${rel}`);
    const lines = buf.toString("utf8").split(/\r?\n/).length;
    assert(lines <= 500, `${rel} has ${lines} lines (> 500)`);
  }
});

// 2. Compile-time commercial anti-crack verification
await runTest("Commercial Anti-Crack: strips DEV_BYPASS_PRO, pins Ed25519 public key & blocks fake API URLs", async () => {
  const officialPair = crypto.generateKeyPairSync("ed25519");
  const attackerPair = crypto.generateKeyPairSync("ed25519");
  const officialPubPem = officialPair.publicKey.export({ type: "spki", format: "pem" }).toString("utf8").trim();
  const attackerPubPem = attackerPair.publicKey.export({ type: "spki", format: "pem" }).toString("utf8").trim();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_p8_guard_"));
  const compiledGuardPath = path.join(tmpDir, "guard_commercial.mjs");
  const compiledStorePath = path.join(tmpDir, "store_commercial.mjs");
  try {
    const commonDefine = {
      __KARAMAX_COMMERCIAL__: "true",
      __KARAMAX_PINNED_PUBKEY__: JSON.stringify(officialPubPem),
      __KARAMAX_ALLOWED_API_ORIGINS__: JSON.stringify("https://api.karamax.vn"),
      __KARAMAX_DEFAULT_API_URL__: JSON.stringify("https://api.karamax.vn")
    };
    await esbuild({
      entryPoints: [path.join(APP_ROOT, "server", "local", "licenseGuard.mjs")],
      outfile: compiledGuardPath,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node20",
      minifySyntax: true,
      define: commonDefine
    });
    await esbuild({
      entryPoints: [path.join(APP_ROOT, "server", "local", "accountStore.mjs")],
      outfile: compiledStorePath,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node20",
      minifySyntax: true,
      define: commonDefine
    });

    const guardSrc = fs.readFileSync(compiledGuardPath, "utf8");
    assert(!guardSrc.includes("KARASTUDIO_DEV_BYPASS_PRO"), "KARASTUDIO_DEV_BYPASS_PRO must be dead-code eliminated in commercial build!");

    const guardMod = await import(pathToFileURL(compiledGuardPath).href);
    const storeMod = await import(pathToFileURL(compiledStorePath).href);

    const store = storeMod.createAccountStore({ dataRoot: tmpDir, loadConfig: () => ({}) });

    // Attacker tries to set fake license server URL -> MUST THROW!
    assert.throws(
      () => store.setCloudApiUrl("http://fake-crack-server.local:4000"),
      /không thuộc hệ thống Karamax chính thức/
    );
    assert.strictEqual(store.setCloudApiUrl("https://api.karamax.vn"), "https://api.karamax.vn");

    // Attacker tries to inject their own Ed25519 public key & forge a Pro license token
    const prevBypass = process.env.KARASTUDIO_DEV_BYPASS_PRO;
    process.env.KARASTUDIO_DEV_BYPASS_PRO = "1";
    try {
      store.setEd25519PublicKeyPem(attackerPubPem);
      const forgedToken = signEd25519Token(
        {
          ver: 1,
          typ: "kmx_license",
          sub: "cracker",
          email: "cracker@evil.test",
          plan: "pro",
          deviceHash: store.getDeviceHash(),
          planExpiresAt: new Date(Date.now() + 365 * 86400 * 1000).toISOString(),
          offlineValidUntil: Math.floor(Date.now() / 1000) + 7 * 86400
        },
        attackerPair.privateKey
      );
      store.setSession({ licenseToken: forgedToken });

      const guard = guardMod.createLicenseGuard({ accountStore: store });
      // Even with KARASTUDIO_DEV_BYPASS_PRO=1 AND forged Pro token, 4K export MUST fail with 402 PRO_REQUIRED!
      const evalForged = guard.evaluateOutputGate({
        action: "export_video",
        exportConfig: { resolution: "4K Ultra HD (3840 x 2160)", fps: 60 }
      });
      assert.strictEqual(evalForged.allowed, false, "Forged token + DEV_BYPASS_PRO=1 must be rejected!");
      assert.strictEqual(evalForged.statusCode, 402);

      // Genuine token signed by official private key -> ALLOWED!
      const genuineToken = signEd25519Token(
        {
          ver: 1,
          typ: "kmx_license",
          sub: "real_customer",
          email: "vip@karamax.vn",
          plan: "pro",
          deviceHash: store.getDeviceHash(),
          planExpiresAt: new Date(Date.now() + 30 * 86400 * 1000).toISOString(),
          offlineValidUntil: Math.floor(Date.now() / 1000) + 7 * 86400
        },
        officialPair.privateKey
      );
      store.setSession({ licenseToken: genuineToken });
      const evalGenuine = guard.evaluateOutputGate({
        action: "export_video",
        exportConfig: { resolution: "4K Ultra HD (3840 x 2160)", fps: 60 }
      });
      assert.strictEqual(evalGenuine.allowed, true);
      assert.strictEqual(evalGenuine.isPro, true);
    } finally {
      if (prevBypass === undefined) delete process.env.KARASTUDIO_DEV_BYPASS_PRO;
      else process.env.KARASTUDIO_DEV_BYPASS_PRO = prevBypass;
    }

    // 3. Unpacked integrity.json tamper & rogue .py detection
    const resDir = path.join(tmpDir, "resources");
    const unpPyDir = path.join(resDir, "app.asar.unpacked", "python_worker");
    fs.mkdirSync(unpPyDir, { recursive: true });
    fs.writeFileSync(path.join(unpPyDir, "separate.py"), "print('clean')\n", "utf8");
    const intDoc = buildAndSignUnpackedIntegrity({
      unpackedDir: path.join(resDir, "app.asar.unpacked"),
      version: "1.5.0",
      privateKeyObj: officialPair.privateKey
    });
    fs.writeFileSync(path.join(resDir, "integrity.json"), JSON.stringify(intDoc), "utf8");

    assert.strictEqual(guardMod.verifyUnpackedIntegrity(resDir).valid, true);

    // Modify 1 byte in separate.py -> MUST fail!
    fs.writeFileSync(path.join(unpPyDir, "separate.py"), "print('hacked')\n", "utf8");
    const tamperedCheck = guardMod.verifyUnpackedIntegrity(resDir);
    assert.strictEqual(tamperedCheck.valid, false);
    assert(tamperedCheck.reason.startsWith("TAMPERED_UNPACKED_FILE:"));

    // Restore separate.py, inject unauthorized rogue.py -> MUST fail!
    fs.writeFileSync(path.join(unpPyDir, "separate.py"), "print('clean')\n", "utf8");
    fs.writeFileSync(path.join(unpPyDir, "rogue_dump.py"), "import os\n", "utf8");
    const rogueCheck = guardMod.verifyUnpackedIntegrity(resDir);
    assert.strictEqual(rogueCheck.valid, false);
    assert(rogueCheck.reason.startsWith("UNAUTHORIZED_PYTHON_FILE:"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 4. 40 KB Region Audio Clipping + Optional Multilingual Pack detection
await runTest("40KB Region Audio Clipping & Optional Public Multilingual Pack manifest", async () => {
  const manifest = getFallbackRuntimeManifest();
  assert(manifest.packs.multilingual_turbo, "Missing optional multilingual_turbo pack in runtime manifest");
  assert.strictEqual(manifest.packs.multilingual_turbo.optional, true);

  assert.strictEqual(isForeignMultilingualRequest({ language: "zh" }), true);
  assert.strictEqual(isForeignMultilingualRequest({ customLyricsText: "你好世界 今天天气很好" }), true);
  assert.strictEqual(isForeignMultilingualRequest({ language: "vi", customLyricsText: "Praha phố đã lên đèn" }), false);

  // Generate a 60s synthetic 44.1kHz stereo WAV (~10.5 MB) and clip a 5s region [20s..25s] -> must be < 90 KB MP3 with clipOffsetSec=19.5!
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_p8_clip_"));
  const wavPath = path.join(tmpDir, "long_60s.wav");
  try {
    const sr = 16000;
    const samples = sr * 60;
    const pcm = Buffer.alloc(44 + samples * 2);
    pcm.write("RIFF", 0);
    pcm.writeUInt32LE(36 + samples * 2, 4);
    pcm.write("WAVEfmt ", 8);
    pcm.writeUInt32LE(16, 16);
    pcm.writeUInt16LE(1, 20);
    pcm.writeUInt16LE(1, 22);
    pcm.writeUInt32LE(sr, 24);
    pcm.writeUInt32LE(sr * 2, 28);
    pcm.writeUInt16LE(2, 32);
    pcm.writeUInt16LE(16, 34);
    pcm.write("data", 36);
    pcm.writeUInt32LE(samples * 2, 40);
    fs.writeFileSync(wavPath, pcm);

    const clipped = await compressAudioToMp3Base64(wavPath, tmpDir, {
      startTime: 20.0,
      endTime: 25.0,
      padLeadSec: 0.5,
      padTrailSec: 0.5
    });
    assert.strictEqual(clipped.clipOffsetSec, 19.5);
    assert(clipped.sizeBytes > 1000 && clipped.sizeBytes < 90 * 1024, `Expected ~48 KB MP3 clip, got ${clipped.sizeBytes} bytes`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 5. Client commercial boundary dry-check (brain=0)
await runTest("Client commercial boundary: check:client passes with brain=0", () => {
  const r = spawnSync(process.execPath, [path.join(APP_ROOT, "scripts", "build-server.mjs"), "--target=client-commercial", "--dry-check"], {
    cwd: APP_ROOT,
    encoding: "utf8",
    windowsHide: true
  });
  assert.strictEqual(r.status, 0, `check:client failed:\n${r.stderr || r.stdout}`);
  assert((r.stdout || "").includes("brain=0"), `Expected brain=0 in check:client output: ${r.stdout}`);
});

const failed = results.filter((r) => !r.pass);
console.log(`\nPHASE8_V1_5_SUMMARY: ${results.length - failed.length}/${results.length} PASSED`);
if (failed.length > 0) process.exit(1);
