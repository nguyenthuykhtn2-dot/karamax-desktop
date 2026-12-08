#!/usr/bin/env node
/**
 * Karamax Phase 5 Release Security & Anti-Tamper Verification Suite
 *
 * Verifies 7 mandatory hardening guarantees on the staged release directory:
 *   1. Zero-Leak Filesystem & ASAR Audit (0 brain/#3/#5/[NT 30K]/.cpp/.bak/config/react files)
 *   2. V8 Bytecode Guard Audit (licenseGuard.jsc valid binary, zero plaintext Ed25519 source in index.mjs)
 *   3. Electron Fuses & Windows PE INTEGRITY/ELECTRONASAR Hash Verification
 *   4. RunAsNode=false Runtime Block Verification
 *   5. Live Packaged Boot via utilityProcess.fork() + X-App-Token (401/200) + 402 PRO_REQUIRED from .jsc
 *   6. 1-Byte ASAR Header Tamper Rejection Test (EnableEmbeddedAsarIntegrityValidation=true)
 *   7. OnlyLoadAppFromAsar=true Enforcement Test (decoy resources/app/ folder ignored)
 */

import assert from "assert";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import * as asar from "@electron/asar";
import { FuseState, FuseV1Options, getCurrentFuseWire } from "@electron/fuses";
import { NtExecutable, NtExecutableResource, Resource } from "resedit";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const SHELL_ROOT = path.resolve(APP_ROOT, "..", "..");

const args = process.argv.slice(2);
const dirArg = args.find((a) => a.startsWith("--dir="));
const RELEASE_DIR = dirArg
  ? path.resolve(dirArg.slice("--dir=".length))
  : path.resolve(SHELL_ROOT, "..", "..", "Karamax_Release_Staging");

const STAGED_EXE = path.join(RELEASE_DIR, "Karamax.exe");
const ASAR_PATH = path.join(RELEASE_DIR, "resources", "app.asar");
const UNPACKED_DIR = path.join(RELEASE_DIR, "resources", "app.asar.unpacked");

const FORBIDDEN_PATTERNS = [
  /NT_whisper/i,
  /NT_wav2vec2/i,
  /server[\\/]brain/i,
  /karamaxKax/i,
  /aiSelfLearning\.mjs$/i,
  /vocal_transcribe_align/i,
  /(?:^|[\\/])ctc_[^\\/]+\.py$/i,
  /joint_scorer/i,
  /joint_weights/i,
  /acoustic_onsets/i,
  /acoustic_repeat_match/i,
  /beat_grid\.py$/i,
  /ai_daemon\.py$/i,
  /qwen3/i,
  /train_joint_scorer/i,
  /benchmark_regression/i,
  /custom_trained_models\.json$/i,
  /\.cpp$/i,
  /\.rc$/i,
  /\.ps1$/i,
  /\.obj$/i,
  /\.lib$/i,
  /\.exp$/i,
  /\.res$/i,
  /\.bak(?:_|$|\.)/i,
  /(?:^|[\\/])config\.json$/i,
  /node_modules[\\/](?:react|react-dom|lucide-react|zustand|esbuild|resedit|@electron)[\\/]/i
];

function walkFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, base, out);
    else if (ent.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

function runSmokeLaunch(exePath, label, extraEnv = {}) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), `kmx_p5_${label}_`));
  const userDataDir = path.join(tmpBase, "userData");
  const outJson = path.join(tmpBase, "smoke.json");
  try {
    const run = spawnSync(exePath, [], {
      cwd: path.dirname(exePath),
      env: {
        ...process.env,
        KARASTUDIO_USER_DATA: userDataDir,
        KARASTUDIO_HEADLESS_SMOKE: "1",
        KARASTUDIO_SMOKE_OUT: outJson,
        PORT: String(3400 + Math.floor(Math.random() * 400)),
        ...extraEnv
      },
      encoding: "utf8",
      windowsHide: true,
      timeout: 25000
    });
    const report = fs.existsSync(outJson) ? JSON.parse(fs.readFileSync(outJson, "utf8")) : null;
    const logPath = path.join(userDataDir, "logs", "backend.log");
    const backendLog = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8").slice(-1500) : "";
    return { status: run.status, signal: run.signal, stdout: run.stdout || "", stderr: run.stderr || "", report, backendLog };
  } finally {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // ignore locked temp file
    }
  }
}

async function run() {
  console.log(`[verify_release] Auditing ${RELEASE_DIR}`);
  assert(fs.existsSync(STAGED_EXE), `Missing ${STAGED_EXE}`);
  assert(fs.existsSync(ASAR_PATH), `Missing ${ASAR_PATH}`);

  // 1. Zero-Leak Filesystem & ASAR Audit
  const diskFiles = walkFiles(RELEASE_DIR);
  const asarEntries = asar.listPackage(ASAR_PATH).map((e) => e.replace(/^[/\\]+/, ""));
  const allPaths = [...diskFiles.map((f) => `disk:${f}`), ...asarEntries.map((f) => `asar:${f}`)];
  const leaks = [];
  for (const item of allPaths) {
    const raw = item.slice(5);
    for (const rx of FORBIDDEN_PATTERNS) {
      if (rx.test(raw)) {
        leaks.push(`${item} (matched ${rx})`);
        break;
      }
    }
  }
  assert.strictEqual(leaks.length, 0, `Forbidden files leaked:\n  ${leaks.join("\n  ")}`);
  assert(!fs.existsSync(path.join(RELEASE_DIR, "runtime")), "runtime/ folder must NOT exist in release");
  const locales = fs.readdirSync(path.join(RELEASE_DIR, "locales")).sort();
  assert.deepStrictEqual(locales, ["en-US.pak", "vi.pak"], `Unexpected locales: ${locales.join(", ")}`);
  const pyFiles = fs.readdirSync(path.join(UNPACKED_DIR, "python_worker")).sort();
  assert.deepStrictEqual(
    pyFiles,
    ["local_multilingual.py", "local_runtime_utils.py", "mel_band_roformer.py", "onnx_patcher.py", "separate.py"],
    `Unexpected python_worker files: ${pyFiles.join(", ")}`
  );
  const integrityFile = path.join(RELEASE_DIR, "resources", "integrity.json");
  assert(fs.existsSync(integrityFile), "Missing Ed25519-signed resources/integrity.json");
  const intDoc = JSON.parse(fs.readFileSync(integrityFile, "utf8"));
  assert(typeof intDoc.signedIntegrity === "string" && intDoc.signedIntegrity.split(".").length === 2, "Malformed signedIntegrity token");
  console.log(`[1/8 PASS] Zero-Leak Audit: ${diskFiles.length} disk files, ${asarEntries.length} ASAR entries, 0 leaks, 2 locales, 5 local Python files, signed integrity.json (${intDoc.fileCount} unpacked files).`);

  // 2. V8 Bytecode Guard & Plaintext Brain Absence Audit
  const jscBuf = asar.extractFile(ASAR_PATH, path.join("out", "server", "licenseGuard.jsc"));
  assert(jscBuf.length > 512, "licenseGuard.jsc too small");
  assert.strictEqual(jscBuf.subarray(0, 4).toString("ascii"), "KMXB", "licenseGuard.jsc missing KMXB header");
  const indexText = asar.extractFile(ASAR_PATH, path.join("out", "server", "index.mjs")).toString("utf8");
  const mainText = asar.extractFile(ASAR_PATH, path.join("out", "main", "index.js")).toString("utf8");
  assert(!indexText.includes("alignLrclibWithWhisper"), "index.mjs leaked brain symbol alignLrclibWithWhisper");
  assert(!indexText.includes("NT_whisper_singing_30k_ct2"), "index.mjs leaked NT_whisper_singing_30k_ct2");
  assert(!indexText.includes("createPublicKey(publicKeyPem)"), "index.mjs leaked plaintext Ed25519 verifyEd25519SignedToken body");
  assert(indexText.includes("licenseGuard.jsc"), "index.mjs missing bytecode loader reference");
  for (const deadToken of ["SayaSub2", "Karamaxl.exe", "im-kax2", "SubtitleMaker2", "sayatoo-"]) {
    assert(!indexText.includes(deadToken), `index.mjs leaked legacy dead token: ${deadToken}`);
    assert(!mainText.includes(deadToken), `main/index.js leaked legacy dead token: ${deadToken}`);
  }
  assert(!mainText.includes("Aegisub"), "main/index.js leaked Aegisub string");
  assert(mainText.includes("app.karamax.vn"), "main/index.js missing app.karamax.vn AppUserModelId");
  console.log(`[2/8 PASS] V8 Bytecode Guard & Brand Hygiene: licenseGuard.jsc (${(jscBuf.length / 1024).toFixed(1)} KB KMXB binary), 0 plaintext guard/brain/legacy dead code.`);

  // 3. Electron Fuses & PE INTEGRITY/ELECTRONASAR Hash Verification
  const wire = await getCurrentFuseWire(STAGED_EXE);
  assert.strictEqual(wire[FuseV1Options.RunAsNode], FuseState.DISABLE, "RunAsNode must be DISABLE");
  assert.strictEqual(wire[FuseV1Options.EnableCookieEncryption], FuseState.ENABLE, "EnableCookieEncryption must be ENABLE");
  assert.strictEqual(wire[FuseV1Options.EnableNodeOptionsEnvironmentVariable], FuseState.DISABLE, "EnableNodeOptionsEnvironmentVariable must be DISABLE");
  assert.strictEqual(wire[FuseV1Options.EnableNodeCliInspectArguments], FuseState.DISABLE, "EnableNodeCliInspectArguments must be DISABLE");
  assert.strictEqual(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], FuseState.ENABLE, "EnableEmbeddedAsarIntegrityValidation must be ENABLE");
  assert.strictEqual(wire[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE, "OnlyLoadAppFromAsar must be ENABLE");

  const expectedHeaderHash = crypto.createHash("sha256").update(asar.getRawHeader(ASAR_PATH).headerString).digest("hex");
  const exe = NtExecutable.from(fs.readFileSync(STAGED_EXE), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);
  const entry = res.entries.find(
    (e) => String(e.type).toUpperCase() === "INTEGRITY" && String(e.id).toUpperCase() === "ELECTRONASAR"
  );
  assert(entry, "Missing INTEGRITY/ELECTRONASAR PE resource in Karamax.exe");
  const parsedInt = JSON.parse(Buffer.from(entry.bin).toString("utf8"));
  assert.strictEqual(parsedInt[0]?.value, expectedHeaderHash, "PE INTEGRITY hash mismatch with app.asar header");
  const pkgInAsar = JSON.parse(asar.extractFile(ASAR_PATH, "package.json").toString("utf8"));
  const expectedVer4 = `${pkgInAsar.version}.0`;
  const vis = Resource.VersionInfo.fromEntries(res.entries);
  assert(vis.length >= 1, "Missing PE VersionInfo resource in Karamax.exe");
  const peStrings = vis[0].getStringValues({ lang: 1033, codepage: 1200 });
  assert.strictEqual(peStrings.FileVersion, expectedVer4, `PE FileVersion mismatch: got ${peStrings.FileVersion}, expected ${expectedVer4}`);
  assert.strictEqual(peStrings.ProductVersion, expectedVer4, `PE ProductVersion mismatch: got ${peStrings.ProductVersion}, expected ${expectedVer4}`);
  assert.strictEqual(peStrings.LegalCopyright, "Copyright © 2026 Karamax", `PE LegalCopyright mismatch: ${peStrings.LegalCopyright}`);
  assert.strictEqual(peStrings.CompanyName, "Karamax", `PE CompanyName mismatch: ${peStrings.CompanyName}`);
  assert.strictEqual(peStrings.ProductName, "Karamax", `PE ProductName mismatch: ${peStrings.ProductName}`);
  console.log(`[3/8 PASS] Electron Fuses locked, PE INTEGRITY verified (${expectedHeaderHash.slice(0, 16)}...) & PE VersionInfo (${peStrings.FileVersion} / ${peStrings.LegalCopyright}).`);

  // 4. RunAsNode=false Enforcement Test
  const nodeAttempt = spawnSync(STAGED_EXE, ["-e", "process.stdout.write('NODE_BREACH_OK')"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", KARASTUDIO_HEADLESS_SMOKE: "1", KARASTUDIO_USER_DATA: path.join(os.tmpdir(), `kmx_ran_${Date.now()}`) },
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000
  });
  assert(!(nodeAttempt.stdout || "").includes("NODE_BREACH_OK"), "SECURITY BREACH: ELECTRON_RUN_AS_NODE=1 executed arbitrary JS!");
  console.log("[4/7 PASS] RunAsNode=false enforced: ELECTRON_RUN_AS_NODE=1 refused to execute JS.");

  // 5. Live Packaged Boot + Dev-Bypass Elimination Verification (KARASTUDIO_DEV_BYPASS_PRO=1 & KARASTUDIO_DEV_NO_AUTH=1 MUST BE IGNORED!)
  const smoke = runSmokeLaunch(STAGED_EXE, "live", {
    KARASTUDIO_DEV_BYPASS_PRO: "1",
    KARASTUDIO_DEV_NO_AUTH: "1"
  });
  assert(
    smoke.report && smoke.report.ok,
    `Live packaged smoke failed (status=${smoke.status}): report=${JSON.stringify(smoke.report)}\nstderr=${smoke.stderr}\nlog=${smoke.backendLog}`
  );
  assert.strictEqual(smoke.report.asar, true, "App did not boot from app.asar");
  assert(smoke.report.utilityPid > 0, "Backend utilityProcess PID missing");
  assert.strictEqual(smoke.report.healthNoAuth, 401, "SECURITY BREACH: KARASTUDIO_DEV_NO_AUTH=1 bypassed X-App-Token in commercial build!");
  assert.strictEqual(smoke.report.proGate4kStatus, 402, "SECURITY BREACH: KARASTUDIO_DEV_BYPASS_PRO=1 bypassed Pro 4K gate in commercial build!");
  assert.strictEqual(smoke.report.isCommercialBuild, true, "Commercial build flag isCommercialBuild must be true!");
  assert(
    typeof smoke.report.cloudApiUrl === "string" &&
      smoke.report.cloudApiUrl.startsWith("https://") &&
      !/127\.0\.0\.1|localhost/i.test(smoke.report.cloudApiUrl),
    `RELEASE BLOCKER: Commercial build pointed to non-HTTPS or loopback Cloud URL: ${smoke.report.cloudApiUrl}`
  );
  console.log(
    `[5/8 PASS] Live Packaged Boot & Anti-Bypass: asar=true, utilityPid=${smoke.report.utilityPid}, cloud=${smoke.report.cloudApiUrl} (reachable=${smoke.report.cloudReachable}), noAuth=${smoke.report.healthNoAuth}, 4K_gate=${smoke.report.proGate4kStatus}/${smoke.report.proGate4kCode}.`
  );

  // 6. 1-Byte ASAR Header Tamper Rejection Test
  const origAsar = fs.readFileSync(ASAR_PATH);
  const tamperedAsar = Buffer.from(origAsar);
  // Flip 1 character inside the ASAR header JSON string (offset 20 is safely inside '{"files":...')
  tamperedAsar[20] = tamperedAsar[20] === 0x66 ? 0x78 : 0x66;
  let tamperRes;
  try {
    fs.writeFileSync(ASAR_PATH, tamperedAsar);
    tamperRes = runSmokeLaunch(STAGED_EXE, "tamper");
  } finally {
    fs.writeFileSync(ASAR_PATH, origAsar);
  }
  assert(
    tamperRes.status !== 0 && !tamperRes.report,
    `SECURITY BREACH: Tampered app.asar booted! status=${tamperRes.status}, report=${JSON.stringify(tamperRes.report)}`
  );
  console.log(`[6/7 PASS] ASAR Integrity Fuse enforced: 1-byte tampered app.asar terminated immediately (exit=${tamperRes.status}, report=null).`);

  // 7. OnlyLoadAppFromAsar=true Enforcement Test
  const decoyAppDir = path.join(RELEASE_DIR, "resources", "app");
  let decoyRes;
  try {
    fs.mkdirSync(decoyAppDir, { recursive: true });
    fs.writeFileSync(path.join(decoyAppDir, "package.json"), JSON.stringify({ name: "decoy", main: "evil.js" }), "utf8");
    fs.writeFileSync(path.join(decoyAppDir, "evil.js"), "console.log('DECOY_APP_BREACH'); process.exit(99);", "utf8");
    decoyRes = runSmokeLaunch(STAGED_EXE, "decoy");
  } finally {
    fs.rmSync(decoyAppDir, { recursive: true, force: true });
  }
  assert(!(decoyRes.stdout || "").includes("DECOY_APP_BREACH"), "SECURITY BREACH: Decoy resources/app folder was executed!");
  assert(decoyRes.report && decoyRes.report.ok && decoyRes.report.asar === true, "App failed to boot from app.asar when decoy resources/app existed");
  console.log("[7/8 PASS] OnlyLoadAppFromAsar=true enforced: decoy resources/app/ completely ignored.");

  // 8. Unpacked Python Tamper Rejection Test (Ed25519 resources/integrity.json enforced by licenseGuard.jsc!)
  const unpackedPy = path.join(UNPACKED_DIR, "python_worker", "separate.py");
  const origPy = fs.readFileSync(unpackedPy);
  let pyTamperRes;
  try {
    fs.writeFileSync(unpackedPy, Buffer.concat([origPy, Buffer.from("\n# tampered\n", "utf8")]));
    pyTamperRes = runSmokeLaunch(STAGED_EXE, "py_tamper");
  } finally {
    fs.writeFileSync(unpackedPy, origPy);
  }
  assert(
    !pyTamperRes.report || !pyTamperRes.report.ok,
    `SECURITY BREACH: Tampered unpacked separate.py booted cleanly! report=${JSON.stringify(pyTamperRes.report)}`
  );
  console.log("[8/8 PASS] Ed25519 Unpacked Integrity enforced: 1-line tampered separate.py blocked at startup.");

  console.log("\n=== ALL 8/8 COMMERCIAL SECURITY & RELEASE CHECKS PASSED ===");
}

run().catch((err) => {
  console.error("[verify_release] FAILED:", err);
  process.exit(1);
});
