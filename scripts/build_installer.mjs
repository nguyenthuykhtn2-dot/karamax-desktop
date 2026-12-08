#!/usr/bin/env node
/**
 * Karamax Commercial NSIS Installer Builder (Phase 6)
 *
 * 1. Validates staged release directory (Karamax_Release_Staging) with app.asar + locked Karamax.exe.
 * 2. Extracts multi-resolution Windows .ico (16/32/48/256px) from Karamax.exe via resedit.
 * 3. Discovers makensis.exe (env MAKENSIS_PATH, Program Files, electron-builder NSIS cache, or PATH).
 * 4. Compiles installer/karamax.nsi with LZMA Solid compression into Karamax_Setup_<version>.exe.
 * 5. Computes SHA-256 checksum & writes installer_manifest.json alongside the Setup .exe.
 */

import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
import { NtExecutable, NtExecutableResource, Resource } from "resedit";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const SHELL_ROOT = path.resolve(APP_ROOT, "..", "..");

const args = process.argv.slice(2);
const readArg = (prefix) => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : "";
};

const STAGING_DIR = readArg("--staging=")
  ? path.resolve(readArg("--staging="))
  : path.resolve(SHELL_ROOT, "..", "..", "Karamax_Release_Staging");

const OUT_DIR = readArg("--out-dir=")
  ? path.resolve(readArg("--out-dir="))
  : path.resolve(SHELL_ROOT, "..", "..", "Karamax_Installer_Out");

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (c) => hash.update(c));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function extractIconFromExe(exePath, outIcoPath) {
  const exe = NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);
  const groups = Resource.IconGroupEntry.fromEntries(res.entries);
  if (!groups.length || !groups[0].icons.length) {
    throw new Error(`No RT_GROUP_ICON found inside ${exePath}`);
  }

  const iconItems = [];
  for (const meta of groups[0].icons) {
    const rawEntry = res.entries.find((e) => e.type === 3 && e.id === meta.iconID);
    if (!rawEntry) continue;
    const bin = Buffer.from(rawEntry.bin);
    iconItems.push({ meta, bin });
  }
  if (!iconItems.length) {
    throw new Error(`No RT_ICON payloads found inside ${exePath}`);
  }

  // Standard ICO binary format: 6-byte header + N*16-byte directory entries + concatenated payloads
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(iconItems.length, 4);

  const dirEntries = [];
  let offset = 6 + iconItems.length * 16;
  for (const { meta, bin } of iconItems) {
    const ent = Buffer.alloc(16);
    ent.writeUInt8(meta.width >= 256 ? 0 : meta.width & 0xff, 0);
    ent.writeUInt8(meta.height >= 256 ? 0 : meta.height & 0xff, 1);
    ent.writeUInt8((meta.colors || 0) & 0xff, 2);
    ent.writeUInt8(0, 3);
    ent.writeUInt16LE(meta.planes || 1, 4);
    ent.writeUInt16LE(meta.bitCount || 32, 6);
    ent.writeUInt32LE(bin.length, 8);
    ent.writeUInt32LE(offset, 12);
    dirEntries.push(ent);
    offset += bin.length;
  }

  const icoBuf = Buffer.concat([header, ...dirEntries, ...iconItems.map((x) => x.bin)]);
  fs.mkdirSync(path.dirname(outIcoPath), { recursive: true });
  fs.writeFileSync(outIcoPath, icoBuf);
  return { count: iconItems.length, bytes: icoBuf.length };
}

function findMakeNsis() {
  const candidates = [];
  if (process.env.MAKENSIS_PATH) candidates.push(process.env.MAKENSIS_PATH);
  candidates.push("C:\\Program Files (x86)\\NSIS\\makensis.exe");
  candidates.push("C:\\Program Files\\NSIS\\makensis.exe");

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const ebCache = path.join(localAppData, "electron-builder", "Cache", "nsis");
  if (fs.existsSync(ebCache)) {
    const dirs = fs
      .readdirSync(ebCache, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^nsis-\d/i.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const d of dirs) {
      candidates.push(path.join(ebCache, d, "makensis.exe"));
    }
  }

  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) return cand;
  }

  const which = spawnSync("where.exe", ["makensis.exe"], { encoding: "utf8", windowsHide: true });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim().split(/\r?\n/)[0].trim();
  }
  throw new Error(
    "Không tìm thấy makensis.exe (NSIS). Hãy cài NSIS 3.x hoặc đặt biến môi trường MAKENSIS_PATH."
  );
}

async function run() {
  const t0 = Date.now();
  const appPkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "package.json"), "utf8"));
  const version = readArg("--version=") || appPkg.version || "1.3.0";

  if (args.includes("--with-release")) {
    console.log("[build_installer] Running build_release.mjs first...");
    const rel = spawnSync(process.execPath, [path.join(__dirname, "build_release.mjs"), `--out=${STAGING_DIR}`], {
      stdio: "inherit",
      windowsHide: true
    });
    if (rel.status !== 0) {
      throw new Error(`build_release.mjs failed (exit=${rel.status})`);
    }
  }

  const stagedExe = path.join(STAGING_DIR, "Karamax.exe");
  const stagedAsar = path.join(STAGING_DIR, "resources", "app.asar");
  if (!fs.existsSync(stagedExe) || !fs.existsSync(stagedAsar)) {
    throw new Error(
      `Release staging incomplete at ${STAGING_DIR}. Run 'npm run build:release' first.`
    );
  }

  const iconPath = path.join(APP_ROOT, "installer", "karamax.ico");
  if (fs.existsSync(iconPath) && fs.statSync(iconPath).size > 1024) {
    console.log(
      `[build_installer] Using master Karamax icon -> ${iconPath} (${(fs.statSync(iconPath).size / 1024).toFixed(1)} KB)`
    );
  } else {
    const iconInfo = extractIconFromExe(stagedExe, iconPath);
    console.log(
      `[build_installer] Extracted icon -> ${iconPath} (${iconInfo.count} sizes, ${(iconInfo.bytes / 1024).toFixed(1)} KB)`
    );
  }

  const welcomeBmp = path.join(APP_ROOT, "installer", "nsis_welcome.bmp");
  const headerBmp = path.join(APP_ROOT, "installer", "nsis_header.bmp");

  const makensis = findMakeNsis();
  console.log(`[build_installer] Using NSIS compiler: ${makensis}`);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `Karamax_Setup_${version}.exe`);
  if (fs.existsSync(outFile)) fs.unlinkSync(outFile);

  const nsiScript = path.join(APP_ROOT, "installer", "karamax.nsi");
  const nsisArgs = [
    "/V3",
    "/INPUTCHARSET",
    "UTF8",
    `/DAPP_VERSION=${version}`,
    `/DSTAGING_DIR=${STAGING_DIR}`,
    `/DICON_PATH=${iconPath}`,
    ...(fs.existsSync(welcomeBmp) ? [`/DWELCOME_BMP=${welcomeBmp}`] : []),
    ...(fs.existsSync(headerBmp) ? [`/DHEADER_BMP=${headerBmp}`] : []),
    `/DOUT_FILE=${outFile}`,
    nsiScript
  ];

  console.log(`[build_installer] Compiling ${path.basename(outFile)} (LZMA Solid)...`);
  const compile = spawnSync(makensis, nsisArgs, {
    cwd: APP_ROOT,
    encoding: "utf8",
    windowsHide: true,
    timeout: 300000
  });
  if (compile.status !== 0 || !fs.existsSync(outFile)) {
    console.error(compile.stdout || "");
    console.error(compile.stderr || "");
    throw new Error(`makensis failed (exit=${compile.status})`);
  }

  const stat = fs.statSync(outFile);
  const sha256 = await sha256File(outFile);
  const sizeMb = Number((stat.size / (1024 * 1024)).toFixed(2));
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);

  const manifest = {
    productName: "Karamax",
    version,
    fileName: path.basename(outFile),
    filePath: outFile,
    sizeBytes: stat.size,
    sizeMb,
    sha256,
    compressor: "LZMA Solid",
    stagingDir: STAGING_DIR,
    signed: false,
    builtAt: new Date().toISOString()
  };

  const manifestPath = path.join(OUT_DIR, "installer_manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  console.log(`\n[build_installer] SUCCESS in ${elapsedSec}s`);
  console.log(`  Installer : ${outFile}`);
  console.log(`  Size      : ${sizeMb} MB (${stat.size.toLocaleString()} bytes)`);
  console.log(`  SHA-256   : ${sha256}`);
  console.log(`  Manifest  : ${manifestPath}`);
}

run().catch((err) => {
  console.error("[build_installer] FAILED:", err);
  process.exit(1);
});
