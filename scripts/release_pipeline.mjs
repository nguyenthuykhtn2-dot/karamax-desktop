#!/usr/bin/env node
/**
 * Karamax 1-Command Commercial Release Pipeline (Phase 7)
 *
 * Orchestrates the complete Tier-3 Desktop release:
 *   1. build:dev + build:release + verify:release (7/7 Fuse & Zero-Leak audit)
 *   2. build:installer (NSIS LZMA Solid -> Karamax_Setup_<version>.exe)
 *   3. Optional Certum EV Code Signing via Windows signtool.exe (--sign-ev)
 *   4. Emits Ed25519-signed release_manifest.json ready for Cloudflare R2 / CloudServer
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const SHELL_ROOT = path.resolve(APP_ROOT, "..", "..");
const DEFAULT_STAGING = path.resolve(SHELL_ROOT, "..", "..", "Karamax_Release_Staging");
const DEFAULT_OUT_DIR = path.resolve(SHELL_ROOT, "..", "..", "Karamax_Installer_Out");
const DEFAULT_CLOUD_ENV = path.resolve(SHELL_ROOT, "..", "..", "Karamax_CloudServer", ".env");

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const readArg = (prefix, fallback = "") => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};

function b64uEncode(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function runNodeScript(scriptName, extraArgs = []) {
  const scriptPath = path.join(__dirname, scriptName);
  const res = spawnSync(process.execPath, [scriptPath, ...extraArgs], {
    cwd: APP_ROOT,
    stdio: "inherit",
    windowsHide: true
  });
  if (res.status !== 0) {
    throw new Error(`${scriptName} failed (exit=${res.status})`);
  }
}

function extractChangelogBullets(version) {
  const clPath = path.join(APP_ROOT, "CHANGELOG.md");
  if (!fs.existsSync(clPath)) return [];
  const lines = fs.readFileSync(clPath, "utf8").split(/\r?\n/);
  const bullets = [];
  let inSection = false;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      if (inSection) break;
      if (line.includes(`[${version}]`)) inSection = true;
      continue;
    }
    if (inSection && line.trim().startsWith("- ")) {
      bullets.push(line.trim().slice(2).replace(/\*\*/g, "").slice(0, 220));
      if (bullets.length >= 6) break;
    }
  }
  return bullets;
}

function readPrivateKeyFromEnvFile(envFilePath) {
  if (!envFilePath || !fs.existsSync(envFilePath)) return "";
  const content = fs.readFileSync(envFilePath, "utf8");
  const m = content.match(/^ED25519_PRIVATE_KEY_PEM=(.+)$/m);
  if (!m) return "";
  const raw = m[1].trim().replace(/^["']|["']$/g, "");
  return raw.replace(/\\n/g, "\n").trim();
}

function resolveEd25519PrivateKeyPem() {
  const keyFile = readArg("--ed25519-key=");
  if (keyFile && fs.existsSync(keyFile)) {
    return fs.readFileSync(keyFile, "utf8").trim();
  }
  if (process.env.ED25519_PRIVATE_KEY_PEM) {
    return process.env.ED25519_PRIVATE_KEY_PEM.replace(/\\n/g, "\n").trim();
  }
  if (hasFlag("--from-cloud-env")) {
    return readPrivateKeyFromEnvFile(DEFAULT_CLOUD_ENV);
  }
  return "";
}

function signExecutableWithCertumEv(exePath) {
  const signtool = process.env.SIGNTOOL_PATH || "signtool.exe";
  const thumbprint = (process.env.KARAMAX_SIGN_THUMBPRINT || "").trim();
  const subject = (process.env.KARAMAX_SIGN_SUBJECT || "").trim();
  const timestampUrl = (process.env.KARAMAX_TIMESTAMP_URL || "http://time.certum.pl").trim();
  if (!thumbprint && !subject) {
    throw new Error(
      "Certum EV signing requested (--sign-ev) but neither KARAMAX_SIGN_THUMBPRINT nor KARAMAX_SIGN_SUBJECT is set."
    );
  }
  const signArgs = ["sign", "/fd", "SHA256", "/tr", timestampUrl, "/td", "SHA256"];
  if (thumbprint) signArgs.push("/sha1", thumbprint);
  else signArgs.push("/n", subject);
  signArgs.push(exePath);

  console.log(`[release] Signing ${path.basename(exePath)} via Certum EV (${timestampUrl})...`);
  const s = spawnSync(signtool, signArgs, { stdio: "inherit", windowsHide: true });
  if (s.status !== 0) {
    throw new Error(`signtool sign failed (exit=${s.status})`);
  }
  const v = spawnSync(signtool, ["verify", "/pa", "/v", exePath], { stdio: "inherit", windowsHide: true });
  if (v.status !== 0) {
    throw new Error(`signtool verify failed (exit=${v.status})`);
  }
  return true;
}

async function run() {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8"));
  const version = readArg("--version=", pkg.version || "1.4.0");
  const minClientVersion = readArg("--min-version=", process.env.MIN_CLIENT_VERSION || "1.0.1");
  const cdnBase = readArg("--cdn-base=", process.env.RELEASE_CDN_BASE_URL || "https://cdn.karamax.vn/releases").replace(/\/+$/, "");
  const stagingDir = path.resolve(readArg("--staging=", DEFAULT_STAGING));
  const outDir = path.resolve(readArg("--out-dir=", DEFAULT_OUT_DIR));
  const skipBuild = hasFlag("--skip-build");
  const wantEvSign = hasFlag("--sign-ev") || process.env.KARAMAX_SIGN_ENABLED === "1";

  console.log(`\n=== Karamax Commercial Release Pipeline v${version} ===`);

  if (!skipBuild) {
    let cloudUrlArg = readArg("--cloud-url=", "").trim();
    if (!cloudUrlArg) {
      try {
        cloudUrlArg = new URL(cdnBase).origin;
      } catch {
        cloudUrlArg = "https://161-248-146-167.sslip.io";
      }
    }
    runNodeScript("build-server.mjs", ["--target=dev"]);
    runNodeScript("build_release.mjs", [`--out=${stagingDir}`, `--cloud-url=${cloudUrlArg}`]);
    runNodeScript("verify_release.mjs", [`--dir=${stagingDir}`]);
    runNodeScript("build_installer.mjs", [`--staging=${stagingDir}`, `--out-dir=${outDir}`, `--version=${version}`]);
  }

  const installerManifestPath = path.join(outDir, "installer_manifest.json");
  if (!fs.existsSync(installerManifestPath)) {
    throw new Error(`Missing ${installerManifestPath}. Run without --skip-build first.`);
  }
  const instInfo = JSON.parse(fs.readFileSync(installerManifestPath, "utf8"));
  const installerExe = instInfo.filePath;
  if (!fs.existsSync(installerExe)) {
    throw new Error(`Installer executable not found: ${installerExe}`);
  }

  let signedEv = false;
  if (wantEvSign) {
    signedEv = signExecutableWithCertumEv(installerExe);
  } else {
    console.log("[release] Certum EV Code Signing skipped (Beta unsigned mode; pass --sign-ev when ready).");
  }

  const finalStat = fs.statSync(installerExe);
  const finalSha256 = sha256File(installerExe);
  const fileName = path.basename(installerExe);

  // Sync updated hash/signed flag back to installer_manifest.json if EV signed
  if (signedEv) {
    instInfo.sizeBytes = finalStat.size;
    instInfo.sizeMb = Number((finalStat.size / (1024 * 1024)).toFixed(2));
    instInfo.sha256 = finalSha256;
    instInfo.signed = true;
    fs.writeFileSync(installerManifestPath, JSON.stringify(instInfo, null, 2) + "\n", "utf8");
  }

  // Keep customer-facing update manifests concise without exposing internal technical changelogs
  const manifest = {
    typ: "kmx_release_manifest",
    ver: 1,
    productName: "Karamax",
    channel: readArg("--channel=", "stable"),
    latestVersion: version,
    minClientVersion,
    publishedAt: new Date().toISOString(),
    releaseNotes: [],
    installer: {
      fileName,
      r2Key: `releases/v${version}/${fileName}`,
      url: `${cdnBase}/v${version}/${fileName}`,
      sizeBytes: finalStat.size,
      sha256: finalSha256,
      signedEv
    }
  };

  let signedManifest = null;
  let publicKeyPem = null;
  const privPem = resolveEd25519PrivateKeyPem();
  if (privPem) {
    const privKey = crypto.createPrivateKey(privPem);
    const pubKey = crypto.createPublicKey(privKey);
    const encoded = b64uEncode(JSON.stringify(manifest));
    const sig = crypto.sign(null, Buffer.from(encoded, "utf8"), privKey);
    signedManifest = `${encoded}.${b64uEncode(sig)}`;
    publicKeyPem = pubKey.export({ type: "spki", format: "pem" }).toString("utf8").trim();
    console.log("[release] Signed release_manifest.json with Ed25519 Private Key.");
  } else {
    console.log("[release] No Ed25519 private key supplied (CloudServer will sign dynamically on GET /v1/updates/latest).");
  }

  const releaseManifestPath = path.join(outDir, "release_manifest.json");
  const envelope = { manifest, signedManifest, publicKeyPem };
  fs.writeFileSync(releaseManifestPath, JSON.stringify(envelope, null, 2) + "\n", "utf8");

  console.log("\n=== RELEASE ARTIFACTS READY ===");
  console.log(`  Setup EXE        : ${installerExe} (${(finalStat.size / 1048576).toFixed(2)} MB)`);
  console.log(`  SHA-256          : ${finalSha256}`);
  console.log(`  Release Manifest : ${releaseManifestPath}`);
  console.log(`  Ed25519 Signed   : ${Boolean(signedManifest)} | Certum EV Signed: ${signedEv}`);
  console.log(`  R2 Upload Key    : ${manifest.installer.r2Key}`);
}

run().catch((err) => {
  console.error("[release] FAILED:", err);
  process.exit(1);
});
