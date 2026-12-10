#!/usr/bin/env node
/**
 * Karamax Commercial Release Builder (Phase 5 — Anti-Reverse-Engineering & Zero-Leak Client)
 *
 * Builds an isolated commercial client staging package (NEVER mutates dev workspace):
 *   1. Copies clean Electron shell + ONLY vi.pak & en-US.pak locales (strips runtime/[NT 30K]).
 *   2. Builds client-commercial backend (brain=0) + compiles licenseGuard.mjs -> V8 bytecode (.jsc)
 *      using the EXACT unfused Karamax.exe Electron V8 ABI.
 *   3. Keeps ONLY 3 local stem-separation scripts (#6) in python_worker/ and compiled NLE runtime.
 *   4. Strips dev deps (react, react-dom, lucide-react, zustand, esbuild, @electron/*, resedit)
 *      and C++/build artifacts (.cpp, .rc, .ps1, .obj, .lib, .exp, .res).
 *   5. Runs Pre-Pack Zero-Leak Audit, packs resources/app.asar (+ app.asar.unpacked), embeds
 *      Windows PE INTEGRITY/ELECTRONASAR SHA-256 header hash, and flips all Electron Fuses.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { build as esbuild } from "esbuild";
import * as asar from "@electron/asar";
import { flipFuses, FuseVersion, FuseV1Options } from "@electron/fuses";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";
import { buildAndSignUnpackedIntegrity, collectRuntimePackages, resolveCommercialSigningMaterial } from "./release_integrity.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const SHELL_ROOT = path.resolve(APP_ROOT, "..", "..");

const args = process.argv.slice(2);
const outArg = args.find((a) => a.startsWith("--out="));
const RELEASE_DIR = outArg
  ? path.resolve(outArg.slice("--out=".length))
  : path.resolve(SHELL_ROOT, "..", "..", "Karamax_Release_Staging");

const ALLOWED_LOCALES = new Set(["vi.pak", "en-US.pak"]);
const ALLOWED_PYTHON_FILES = new Set([
  "local_runtime_utils.py",
  "local_multilingual.py",
  "separate.py",
  "mel_band_roformer.py",
  "onnx_patcher.py"
]);
const RUNTIME_PROD_DEPS = ["express", "cors", "multer"];
const FORBIDDEN_PATTERNS = [
  /NT_whisper/i,
  /NT_wav2vec2/i,
  /(?:^|[\\/])server[\\/]brain(?:[\\/]|$)/i,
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
  /(?:^|[\\/])config\.json$/i
];

function writeUtf8NoBom(filePath, content) {
  const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, clean, "utf8");
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function copyDirFiltered(srcDir, dstDir, filterFn = null) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (filterFn && !filterFn(srcPath, entry)) continue;
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, dstPath, filterFn);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function walkFiles(rootDir, baseDir = rootDir, out = []) {
  if (!fs.existsSync(rootDir)) return out;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, baseDir, out);
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full));
    }
  }
  return out;
}

function dirSizeBytes(rootDir) {
  let total = 0;
  for (const rel of walkFiles(rootDir)) {
    total += fs.statSync(path.join(rootDir, rel)).size;
  }
  return total;
}

function copyRuntimeNodeModules(srcNodeModules, dstNodeModules, pkgNames) {
  for (const name of pkgNames) {
    const srcPkg = path.join(srcNodeModules, ...name.split("/"));
    const dstPkg = path.join(dstNodeModules, ...name.split("/"));
    copyDirFiltered(srcPkg, dstPkg, (_p, ent) => {
      if (ent.isDirectory() && /^(?:\.bin|test|tests|__tests__|docs|example|examples|\.github)$/i.test(ent.name)) {
        return false;
      }
      if (ent.isFile() && /\.(?:map|ts|md|markdown)$/i.test(ent.name) && !/license/i.test(ent.name)) {
        return false;
      }
      return true;
    });
  }
}

function copyElectronShell(srcShellRoot, dstReleaseRoot) {
  fs.mkdirSync(dstReleaseRoot, { recursive: true });
  for (const entry of fs.readdirSync(srcShellRoot, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === "locales") {
        const dstLoc = path.join(dstReleaseRoot, "locales");
        fs.mkdirSync(dstLoc, { recursive: true });
        for (const locName of ALLOWED_LOCALES) {
          const srcLocFile = path.join(srcShellRoot, "locales", locName);
          if (fs.existsSync(srcLocFile)) {
            fs.copyFileSync(srcLocFile, path.join(dstLoc, locName));
          }
        }
      }
      // Intentionally skip resources/ and runtime/ (contains [NT 30K] 2.7 GB models!)
      continue;
    }
    if (entry.isFile()) {
      fs.copyFileSync(path.join(srcShellRoot, entry.name), path.join(dstReleaseRoot, entry.name));
    }
  }
}

async function compileLicenseGuardBytecode(unfusedExePath, outServerDir, signingMat) {
  const tempCjs = path.join(outServerDir, "_licenseGuard_tmp.cjs");
  const outJsc = path.join(outServerDir, "licenseGuard.jsc");

  await esbuild({
    entryPoints: [path.join(APP_ROOT, "server", "local", "licenseGuard.mjs")],
    outfile: tempCjs,
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "node20",
    charset: "ascii",
    minify: true,
    legalComments: "none",
    define: {
      __KARAMAX_COMMERCIAL__: "true",
      __KARAMAX_PINNED_PUBKEY__: JSON.stringify(signingMat.publicKeyPem),
      __KARAMAX_ALLOWED_API_ORIGINS__: JSON.stringify(signingMat.allowedApiOriginsCsv),
      __KARAMAX_DEFAULT_API_URL__: JSON.stringify(signingMat.defaultApiUrl)
    }
  });

  try {
    const compilerScript = path.join(APP_ROOT, "scripts", "compile_v8_bytecode.cjs");
    const run = spawnSync(unfusedExePath, [compilerScript, tempCjs, outJsc], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000
    });
    if (run.stdout) process.stdout.write(run.stdout);
    if (run.stderr) process.stderr.write(run.stderr);
    if (run.status !== 0 || !fs.existsSync(outJsc)) {
      throw new Error(`V8 bytecode compilation failed (exit=${run.status})`);
    }
  } finally {
    if (fs.existsSync(tempCjs)) fs.unlinkSync(tempCjs);
  }
  return outJsc;
}

function parsePeVersionTuple(versionStr) {
  const parts = String(versionStr || "1.0.0")
    .split(".")
    .map((p) => Number.parseInt(p.replace(/[^\d]/g, ""), 10))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= 65535);
  return [parts[0] || 1, parts[1] || 0, parts[2] || 0, parts[3] || 0];
}

function embedWindowsAsarIntegrity(exePath, headerHashHex, version = "1.0.0") {
  const payloadJson = JSON.stringify([
    {
      file: "resources\\app.asar",
      alg: "SHA256",
      value: headerHashHex
    }
  ]);
  const payloadBuf = Buffer.from(payloadJson, "utf8");
  const payloadAb = payloadBuf.buffer.slice(payloadBuf.byteOffset, payloadBuf.byteOffset + payloadBuf.byteLength);

  const exeData = fs.readFileSync(exePath);
  const exe = NtExecutable.from(exeData, { ignoreCert: true });
  const res = NtExecutableResource.from(exe);

  // Sync PE VersionInfo metadata (FileVersion, ProductVersion, LegalCopyright, CompanyName)
  const [maj, min, pat, rev] = parsePeVersionTuple(version);
  const ver4 = `${maj}.${min}.${pat}.${rev}`;
  const vis = Resource.VersionInfo.fromEntries(res.entries);
  const vi = vis[0] || Resource.VersionInfo.createEmpty();
  vi.setFileVersion(maj, min, pat, rev, 1033);
  vi.setProductVersion(maj, min, pat, rev, 1033);
  vi.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      CompanyName: "Karamax",
      ProductName: "Karamax",
      InternalName: "Karamax",
      OriginalFilename: "Karamax.exe",
      FileDescription: "Karamax — AI Karaoke Video Workstation & Batch Auto-Pilot",
      FileVersion: ver4,
      ProductVersion: ver4,
      LegalCopyright: "Copyright © 2026 Karamax"
    }
  );
  vi.outputToResourceEntries(res.entries);

  // Embed unified Karamax multi-size application icon (installer/karamax.ico) into Karamax.exe PE resources
  const customIcoPath = path.join(APP_ROOT, "installer", "karamax.ico");
  if (fs.existsSync(customIcoPath)) {
    const iconFile = Data.IconFile.from(fs.readFileSync(customIcoPath));
    const existingGroups = Resource.IconGroupEntry.fromEntries(res.entries);
    const groupId = existingGroups.length ? existingGroups[0].id : 1;
    const groupLang = existingGroups.length ? existingGroups[0].lang : 1033;
    Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      groupId,
      groupLang,
      iconFile.icons.map((item) => item.data)
    );
  }

  res.replaceResourceEntry({
    type: "INTEGRITY",
    id: "ELECTRONASAR",
    lang: 1033,
    codepage: 1200,
    bin: payloadAb
  });
  res.outputResource(exe);
  const outBuf = Buffer.from(exe.generate());
  fs.writeFileSync(exePath, outBuf);
  return payloadJson;
}

async function applyElectronFuses(exePath) {
  await flipFuses(exePath, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: true
  });
}

function assertZeroLeaks(stagingAppDir) {
  const files = walkFiles(stagingAppDir);
  const violations = [];
  for (const rel of files) {
    for (const rx of FORBIDDEN_PATTERNS) {
      if (rx.test(rel)) {
        violations.push(`${rel} (matched ${rx})`);
        break;
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(`ZERO-LEAK AUDIT FAILED (${violations.length} forbidden files):\n  - ${violations.join("\n  - ")}`);
  }
  return files.length;
}

async function run() {
  const t0 = Date.now();
  const appPkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8"));
  const version = appPkg.version || "1.0.0";

  console.log(`[build_release] Karamax Commercial Release v${version}`);
  console.log(`[build_release] Source shell: ${SHELL_ROOT}`);
  console.log(`[build_release] Output dir  : ${RELEASE_DIR}`);

  // 0. Ensure fresh staging directory (NEVER touch dev workspace)
  if (fs.existsSync(RELEASE_DIR)) {
    fs.rmSync(RELEASE_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(RELEASE_DIR, { recursive: true });

  // 1. Copy Electron shell + filtered locales (vi.pak, en-US.pak only; zero runtime/)
  console.log("[build_release] 1/7 Copying Electron shell & 2 locales (vi.pak, en-US.pak)...");
  copyElectronShell(SHELL_ROOT, RELEASE_DIR);
  const stagedExe = path.join(RELEASE_DIR, "Karamax.exe");
  if (!fs.existsSync(stagedExe)) {
    throw new Error(`Missing Karamax.exe in ${SHELL_ROOT}`);
  }
  const masterIcoSrc = path.join(APP_ROOT, "installer", "karamax.ico");
  if (fs.existsSync(masterIcoSrc)) {
    fs.copyFileSync(masterIcoSrc, path.join(RELEASE_DIR, "karamax.ico"));
  }

  // 2. Prepare clean _app_staging directory
  const resourcesDir = path.join(RELEASE_DIR, "resources");
  const appStagingDir = path.join(resourcesDir, "_app_staging");
  fs.mkdirSync(appStagingDir, { recursive: true });

  console.log("[build_release] 2/7 Building client-commercial backend (brain=0, bytecode-guard, pinned Ed25519)...");
  const defaultCloudEnvPath = path.resolve(SHELL_ROOT, "..", "..", "Karamax_CloudServer", ".env");
  const signingMat = resolveCommercialSigningMaterial({ args, defaultCloudEnvPath });
  console.log(`[build_release] Pinned Ed25519 Public Key (${signingMat.keySource}) & API Origin (${signingMat.defaultApiUrl})`);
  const stagedServerDir = path.join(appStagingDir, "out", "server");
  const buildRun = spawnSync(
    process.execPath,
    [
      path.join(APP_ROOT, "scripts", "build-server.mjs"),
      "--target=client-commercial",
      "--bytecode-guard",
      `--outdir=${stagedServerDir}`
    ],
    {
      cwd: APP_ROOT,
      env: {
        ...process.env,
        KARAMAX_DEFAULT_API_URL: signingMat.defaultApiUrl,
        KARAMAX_ALLOWED_API_ORIGINS: signingMat.allowedApiOriginsCsv,
        KARAMAX_PINNED_PUBKEY: signingMat.publicKeyPem
      },
      encoding: "utf8",
      windowsHide: true
    }
  );
  if (buildRun.stdout) process.stdout.write(buildRun.stdout);
  if (buildRun.stderr) process.stderr.write(buildRun.stderr);
  if (buildRun.status !== 0) {
    throw new Error(`build-server.mjs --target=client-commercial failed (exit=${buildRun.status})`);
  }

  // Copy companion runtime modules in out/server (STRICTLY excluding aiSelfLearning.mjs & index.mjs)
  copyDirFiltered(path.join(APP_ROOT, "out", "server"), stagedServerDir, (p, ent) => {
    const low = ent.name.toLowerCase();
    if (ent.isFile() && (low === "index.mjs" || low === "aiselflearning.mjs" || low === "utilitybootstrap.cjs")) {
      return false;
    }
    return true;
  });

  // Sync main, preload, renderer (with addons)
  writeUtf8NoBom(
    path.join(appStagingDir, "out", "main", "index.js"),
    fs.readFileSync(path.join(APP_ROOT, "electron", "main.js"), "utf8")
  );
  writeUtf8NoBom(
    path.join(appStagingDir, "out", "preload", "index.cjs"),
    fs.readFileSync(path.join(APP_ROOT, "electron", "preload.cjs"), "utf8")
  );
  copyDirFiltered(
    path.join(APP_ROOT, "out", "renderer"),
    path.join(appStagingDir, "out", "renderer"),
    (_p, ent) => !ent.isFile() || !/\.bak(?:_|$|\.)/i.test(ent.name)
  );

  // Ensure latest renderer_addons & entitlementPolicy.mjs are synced into staged renderer
  const addonsOut = path.join(appStagingDir, "out", "renderer", "assets", "addons");
  fs.mkdirSync(addonsOut, { recursive: true });
  for (const ent of fs.readdirSync(path.join(APP_ROOT, "renderer_addons"), { withFileTypes: true })) {
    if (ent.isFile() && /\.(?:js|mjs|css)$/i.test(ent.name)) {
      writeUtf8NoBom(
        path.join(addonsOut, ent.name),
        fs.readFileSync(path.join(APP_ROOT, "renderer_addons", ent.name), "utf8")
      );
    }
  }
  writeUtf8NoBom(
    path.join(addonsOut, "entitlementPolicy.mjs"),
    fs.readFileSync(path.join(APP_ROOT, "shared", "entitlementPolicy.mjs"), "utf8")
  );

  // 3. Compile licenseGuard.mjs -> Electron-ABI V8 bytecode (.jsc) using UNFUSED Karamax.exe
  console.log("[build_release] 3/7 Compiling licenseGuard.mjs -> V8 bytecode (licenseGuard.jsc)...");
  await compileLicenseGuardBytecode(stagedExe, stagedServerDir, signingMat);

  // 4. Copy ONLY 3 local stem-separation Python scripts (#6), compiled NLE runtime, fonts & prod deps
  console.log("[build_release] 4/7 Copying local-only python_worker (#6), NLE runtime, fonts & prod node_modules...");
  const stagedPyDir = path.join(appStagingDir, "python_worker");
  fs.mkdirSync(stagedPyDir, { recursive: true });
  for (const pyName of ALLOWED_PYTHON_FILES) {
    const srcPy = path.join(APP_ROOT, "python_worker", pyName);
    if (!fs.existsSync(srcPy)) throw new Error(`Missing required local python script: ${pyName}`);
    fs.copyFileSync(srcPy, path.join(stagedPyDir, pyName));
  }

  // NLE bridge: ONLY compiled KaramaxImporter.prm + frame_server runtime (NO .cpp/.rc/.ps1/.obj/.lib/.exp)
  const srcPrm = path.join(APP_ROOT, "nle_bridge", "adobe_prm", "build", "KaramaxImporter.prm");
  if (fs.existsSync(srcPrm)) {
    const dstPrm = path.join(appStagingDir, "nle_bridge", "adobe_prm", "build", "KaramaxImporter.prm");
    fs.mkdirSync(path.dirname(dstPrm), { recursive: true });
    fs.copyFileSync(srcPrm, dstPrm);
  }
  copyDirFiltered(
    path.join(APP_ROOT, "nle_bridge", "frame_server"),
    path.join(appStagingDir, "nle_bridge", "frame_server"),
    (_p, ent) => !ent.isFile() || !/\.(?:d\.ts|map|md)$/i.test(ent.name) || /license/i.test(ent.name)
  );
  // Bundle self-contained ES modules required by unpacked nle_bridge/frame_server/server.mjs
  // so plain node.exe spawned by Adobe Premiere Pro never fails trying to read inside app.asar!
  const frameServerRuntimeDir = path.join(appStagingDir, "nle_bridge", "frame_server", "runtime");
  fs.mkdirSync(frameServerRuntimeDir, { recursive: true });
  for (const [srcRel, dstName] of [
    [["out", "renderer", "assets", "karaokeCanvasEngine.js"], "karaokeCanvasEngine.js"],
    [["out", "renderer", "assets", "actorTagIconsData.js"], "actorTagIconsData.js"],
    [["out", "renderer", "assets", "introCardEngine.js"], "introCardEngine.js"],
    [["out", "server", "nle", "kmxFormat.mjs"], "kmxFormat.mjs"]
  ]) {
    const srcFile = path.join(APP_ROOT, ...srcRel);
    if (!fs.existsSync(srcFile)) throw new Error(`Missing NLE frame_server runtime file: ${srcFile}`);
    writeUtf8NoBom(path.join(frameServerRuntimeDir, dstName), fs.readFileSync(srcFile, "utf8"));
  }
  // Bundle portable standalone node.exe inside unpacked nle_bridge/frame_server so Adobe Premiere Pro /
  // After Effects can auto-spawn server.mjs on clean customer PCs without Node.js installed
  // (Karamax.exe keeps Electron Fuse RunAsNode=false locked; this node.exe is SHA-256 signed in integrity.json).
  const nodeExeCandidates = [
    process.env.KARAMAX_FRAME_NODE_EXE || "",
    process.execPath.toLowerCase().endsWith("node.exe") ? process.execPath : "",
    "C:\\Program Files\\nodejs\\node.exe"
  ].filter(Boolean);
  const srcNodeExe = nodeExeCandidates.find((p) => fs.existsSync(p));
  if (!srcNodeExe) {
    throw new Error(`Missing standalone node.exe required for Adobe NLE frame_server. Checked: ${nodeExeCandidates.join(" ; ")}`);
  }
  const dstNodeExe = path.join(appStagingDir, "nle_bridge", "frame_server", "node.exe");
  fs.copyFileSync(srcNodeExe, dstNodeExe);
  console.log(`[build_release] Bundled standalone NLE node.exe (${(fs.statSync(dstNodeExe).size / (1024 * 1024)).toFixed(1)} MB) from ${srcNodeExe}.`);

  copyDirFiltered(path.join(APP_ROOT, "public", "fonts"), path.join(appStagingDir, "public", "fonts"));
  if (fs.existsSync(path.join(APP_ROOT, "THIRD_PARTY_LICENSES.txt"))) {
    fs.copyFileSync(
      path.join(APP_ROOT, "THIRD_PARTY_LICENSES.txt"),
      path.join(appStagingDir, "THIRD_PARTY_LICENSES.txt")
    );
  }

  // Production-only package.json & trimmed node_modules (zero React/Lucide/Zustand/esbuild/@electron)
  const prodPkg = {
    name: appPkg.name,
    productName: appPkg.productName || "Karamax",
    version,
    description: appPkg.description,
    main: "./out/main/index.js",
    author: appPkg.author || "Karamax",
    imports: { "#runtime/*": "./out/server/*" },
    dependencies: {
      cors: appPkg.dependencies.cors,
      express: appPkg.dependencies.express,
      multer: appPkg.dependencies.multer
    }
  };
  writeUtf8NoBom(path.join(appStagingDir, "package.json"), JSON.stringify(prodPkg, null, 2) + "\n");

  const prodPkgList = collectRuntimePackages(path.join(APP_ROOT, "node_modules"), RUNTIME_PROD_DEPS);
  copyRuntimeNodeModules(
    path.join(APP_ROOT, "node_modules"),
    path.join(appStagingDir, "node_modules"),
    prodPkgList
  );
  console.log(`[build_release] Prod node_modules trimmed to ${prodPkgList.length} packages (dropped React/Lucide/Zustand/esbuild/@electron).`);

  // 5. Pre-Pack Zero-Leak Audit
  console.log("[build_release] 5/7 Running Pre-Pack Zero-Leak Audit...");
  const auditedFileCount = assertZeroLeaks(appStagingDir);
  console.log(`[build_release] Pre-Pack Zero-Leak Audit PASS (${auditedFileCount} files verified clean).`);

  // 6. Pack resources/app.asar (+ app.asar.unpacked for python_worker, nle_bridge, public)
  console.log("[build_release] 6/7 Packing resources/app.asar + app.asar.unpacked...");
  const asarPath = path.join(resourcesDir, "app.asar");
  await asar.createPackageWithOptions(appStagingDir, asarPath, {
    unpackDir: "{python_worker,nle_bridge,public}"
  });
  const rawHeader = asar.getRawHeader(asarPath);
  const asarHeaderSha256 = crypto.createHash("sha256").update(rawHeader.headerString).digest("hex");
  const asarSha256 = sha256File(asarPath);
  fs.rmSync(appStagingDir, { recursive: true, force: true });

  // Sign unpacked resources/integrity.json with Ed25519 so unpacked python_worker tampering is caught at boot
  const integrityDoc = buildAndSignUnpackedIntegrity({
    unpackedDir: path.join(resourcesDir, "app.asar.unpacked"),
    version,
    privateKeyObj: signingMat.privateKeyObj
  });
  writeUtf8NoBom(path.join(resourcesDir, "integrity.json"), JSON.stringify(integrityDoc, null, 2) + "\n");

  // 7. Embed Windows PE VersionInfo + INTEGRITY/ELECTRONASAR hash & flip Electron Fuses
  console.log(`[build_release] 7/7 Patching PE VersionInfo (${version}.0 / Copyright © 2026 Karamax), embedding INTEGRITY/ELECTRONASAR & flipping Electron Fuses...`);
  const integrityJson = embedWindowsAsarIntegrity(stagedExe, asarHeaderSha256, version);
  await applyElectronFuses(stagedExe);
  const exeSha256 = sha256File(stagedExe);

  const totalMb = (dirSizeBytes(RELEASE_DIR) / (1024 * 1024)).toFixed(1);
  const asarMb = (fs.statSync(asarPath).size / (1024 * 1024)).toFixed(2);
  const manifest = {
    product: "Karamax",
    version,
    target: "client-commercial",
    builtAt: new Date().toISOString(),
    electronVersion: "33.4.11",
    totalSizeMb: Number(totalMb),
    asarSizeMb: Number(asarMb),
    asarSha256,
    asarHeaderSha256,
    integrityResource: JSON.parse(integrityJson),
    exeSha256,
    fuses: {
      RunAsNode: false,
      EnableCookieEncryption: true,
      EnableNodeOptionsEnvironmentVariable: false,
      EnableNodeCliInspectArguments: false,
      EnableEmbeddedAsarIntegrityValidation: true,
      OnlyLoadAppFromAsar: true,
      LoadBrowserProcessSpecificV8Snapshot: false,
      GrantFileProtocolExtraPrivileges: true
    }
  };
  writeUtf8NoBom(path.join(RELEASE_DIR, "release_manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[build_release] SUCCESS in ${elapsedSec}s!`);
  console.log(`  Release dir   : ${RELEASE_DIR}`);
  console.log(`  Total size    : ${totalMb} MB (app.asar: ${asarMb} MB)`);
  console.log(`  ASAR Header   : ${asarHeaderSha256}`);
  console.log(`  Karamax.exe   : ${exeSha256}`);
}

run().catch((err) => {
  console.error("[build_release] FAILED:", err);
  process.exit(1);
});
