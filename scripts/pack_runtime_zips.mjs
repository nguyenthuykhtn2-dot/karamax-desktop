#!/usr/bin/env node
/**
 * Karamax Local Runtime Pack Builder for Cloudflare R2 (Phase 7 Ops Utility)
 *
 * Packages clean, lean runtime ZIPs from the developer workstation for First-Run Setup Wizard:
 *   1. ffmpeg-btb-win64.zip        (ONLY bin/ffmpeg.exe + bin/ffprobe.exe)
 *   2. python-runtime-cpu-win64.zip (Python 3.11 embedded + ONLY CPU stem-separation deps:
 *                                    numpy, scipy, soundfile, onnxruntime — strips PyTorch/Whisper/CUDA!)
 * Outputs SHA-256 manifest + ready-to-paste Karamax_CloudServer .env snippet.
 * Pass --dry-run to inspect file counts & estimated sizes without compressing.
 */

import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");
const SHELL_ROOT = path.resolve(APP_ROOT, "..", "..");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const readArg = (prefix, fallback = "") => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};

const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
const DEFAULT_MODELS_DIR = process.env.KARASTUDIO_MODELS_DIR
  || (fs.existsSync(path.join(localAppData, "aitudonghoa", "shared_models"))
    ? path.join(localAppData, "aitudonghoa", "shared_models")
    : path.join(localAppData, "KaraStudioAI", "models"));
const MODELS_ROOT = path.resolve(readArg("--models-dir=", DEFAULT_MODELS_DIR));
const OUT_DIR = path.resolve(readArg("--out-dir=", path.resolve(SHELL_ROOT, "..", "..", "Karamax_Runtime_Packs_Out")));

// Minimal site-packages allowlist for CPU UVR-MDX stem separation (strips PyTorch/Whisper/CUDA bloat)
const CPU_SITE_PACKAGES_ALLOWLIST = new Set([
  "numpy", "numpy.libs", "scipy", "scipy.libs", "soundfile.py", "_soundfile.py", "_soundfile_data",
  "cffi", "_cffi_backend.cp311-win_amd64.pyd", "pycparser",
  "onnxruntime", "google", "flatbuffers", "coloredlogs", "humanfriendly",
  "mpmath", "sympy", "packaging", "pyreadline3", "typing_extensions.py",
  "protobuf"
]);

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const s = fs.createReadStream(filePath);
    s.on("data", (c) => h.update(c));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  });
}

function measureTree(rootDir, filterFn = null) {
  let files = 0;
  let bytes = 0;
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === "__pycache__" || ent.name.endsWith(".pyc")) continue;
      const full = path.join(dir, ent.name);
      if (filterFn && !filterFn(full, ent)) continue;
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        files++;
        bytes += fs.statSync(full).size;
      }
    }
  };
  walk(rootDir);
  return { files, bytes };
}

function copyFilteredTree(srcDir, dstDir, filterFn = null) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (ent.name === "__pycache__" || ent.name.endsWith(".pyc")) continue;
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (filterFn && !filterFn(s, ent)) continue;
    if (ent.isDirectory()) copyFilteredTree(s, d, filterFn);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

function zipDir(srcDir, outZipPath) {
  fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
  if (fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
  const res = spawnSync("tar", ["-a", "-c", "-f", outZipPath, "-C", srcDir, "."], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 600000
  });
  if (res.status !== 0 || !fs.existsSync(outZipPath)) {
    throw new Error(`tar zip failed (${res.status}): ${res.stderr}`);
  }
}

function isAllowedSitePkgEntry(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".whl") || lower.endsWith(".pyc") || lower === "__pycache__") return false;
  if (CPU_SITE_PACKAGES_ALLOWLIST.has(name) || CPU_SITE_PACKAGES_ALLOWLIST.has(lower)) return true;
  for (const allowed of CPU_SITE_PACKAGES_ALLOWLIST) {
    if (lower.startsWith(`${allowed.toLowerCase()}-`) && lower.endsWith(".dist-info")) return true;
  }
  return false;
}

/**
 * Resolve clean CPU site-packages sources across shared_models.
 * Priority: VieNeu/site_packages (pure CPU onnxruntime + numpy + scipy + soundfile)
 *        -> omnivoice/omnivoice_site_packages (sympy/mpmath/etc.)
 *        -> python_runtime/Lib/site-packages
 *        -> python_runtime/site_packages (last resort, skips GPU onnxruntime if CPU already chosen).
 */
function resolveCpuSitePkgEntries(modelsRoot, pyDir) {
  const sourceDirs = [
    path.join(modelsRoot, "VieNeu", "site_packages"),
    path.join(modelsRoot, "omnivoice", "omnivoice_site_packages"),
    path.join(pyDir, "Lib", "site-packages"),
    path.join(pyDir, "site_packages")
  ].filter((d) => fs.existsSync(d));

  const chosen = new Map(); // lowerName -> { name, fullPath, isDirectory }
  for (const srcDir of sourceDirs) {
    for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!isAllowedSitePkgEntry(ent.name)) continue;
      const key = ent.name.toLowerCase();
      // Never mix onnxruntime_gpu dist-info if pure CPU onnxruntime is already present
      if (key.startsWith("onnxruntime_gpu-") && chosen.has("onnxruntime")) continue;
      if (chosen.has(key)) continue;
      chosen.set(key, {
        name: ent.name,
        fullPath: path.join(srcDir, ent.name),
        isDirectory: ent.isDirectory()
      });
    }
  }
  return [...chosen.values()];
}

function measureChosenEntries(entries) {
  let files = 0;
  let bytes = 0;
  for (const e of entries) {
    if (e.isDirectory) {
      const st = measureTree(e.fullPath);
      files += st.files;
      bytes += st.bytes;
    } else {
      files += 1;
      bytes += fs.statSync(e.fullPath).size;
    }
  }
  return { files, bytes };
}

function copyChosenEntries(entries, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const e of entries) {
    const dst = path.join(dstDir, e.name);
    if (e.isDirectory) copyFilteredTree(e.fullPath, dst);
    else fs.copyFileSync(e.fullPath, dst);
  }
}

function ensurePthIncludesSitePackages(pyStageDir) {
  const pthFiles = fs.readdirSync(pyStageDir).filter((f) => f.endsWith("._pth"));
  for (const pf of pthFiles) {
    const full = path.join(pyStageDir, pf);
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
    if (!lines.some((l) => l.trim() === "site_packages")) {
      const dotIdx = lines.findIndex((l) => l.trim() === ".");
      if (dotIdx >= 0) lines.splice(dotIdx + 1, 0, "site_packages");
      else lines.unshift("site_packages");
      fs.writeFileSync(full, lines.join("\n"), "utf8");
    }
  }
}

function findFfmpegBinDir(modelsRoot) {
  const directCands = [
    path.join(modelsRoot, "ffmpeg-btb", "bin"),
    path.join(modelsRoot, "ffmpeg-btb"),
    path.join(modelsRoot, "bin")
  ];
  for (const dir of directCands) {
    if (fs.existsSync(path.join(dir, "ffmpeg.exe"))) return dir;
  }
  // Search nested versioned subfolders inside ffmpeg-btb/ (e.g. ffmpeg-master-latest-win64-gpl/bin)
  const btbRoot = path.join(modelsRoot, "ffmpeg-btb");
  if (fs.existsSync(btbRoot)) {
    for (const ent of fs.readdirSync(btbRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const subBin = path.join(btbRoot, ent.name, "bin");
      if (fs.existsSync(path.join(subBin, "ffmpeg.exe"))) return subBin;
      const subDir = path.join(btbRoot, ent.name);
      if (fs.existsSync(path.join(subDir, "ffmpeg.exe"))) return subDir;
    }
  }
  // Fallback to ffmpeg.exe on PATH (resolving WinGet/Chocolatey symlinks)
  const which = spawnSync("where.exe", ["ffmpeg.exe"], { encoding: "utf8", windowsHide: true });
  if (which.status === 0 && which.stdout.trim()) {
    const first = which.stdout.trim().split(/\r?\n/)[0].trim();
    if (fs.existsSync(first)) {
      return path.dirname(fs.realpathSync(first));
    }
  }
  return "";
}

async function run() {
  console.log(`[pack_runtime] Source models root : ${MODELS_ROOT}`);
  console.log(`[pack_runtime] Output directory   : ${OUT_DIR}${dryRun ? " (DRY RUN)" : ""}`);

  const ffmpegBinDir = findFfmpegBinDir(MODELS_ROOT);
  const pyDir = path.join(MODELS_ROOT, "python_runtime");
  if (!ffmpegBinDir || !fs.existsSync(path.join(ffmpegBinDir, "ffmpeg.exe"))) {
    throw new Error(`Missing ffmpeg.exe in ${MODELS_ROOT} or PATH`);
  }
  if (!fs.existsSync(path.join(pyDir, "python.exe"))) {
    throw new Error(`Missing python.exe in ${pyDir}`);
  }

  const ffFiles = ["ffmpeg.exe", "ffprobe.exe"].filter((f) => fs.existsSync(path.join(ffmpegBinDir, f)));
  const ffBytes = ffFiles.reduce((acc, f) => acc + fs.statSync(path.join(ffmpegBinDir, f)).size, 0);

  const pyBaseStats = measureTree(pyDir, (full) => {
    const rel = path.relative(pyDir, full).replace(/\\/g, "/");
    return !rel.startsWith("site_packages") && !rel.startsWith("Lib/site-packages");
  });
  const chosenSitePkgs = resolveCpuSitePkgEntries(MODELS_ROOT, pyDir);
  const pySpStats = measureChosenEntries(chosenSitePkgs);
  const requiredModules = ["numpy", "scipy", "soundfile.py", "onnxruntime"];
  const missingReq = requiredModules.filter((m) => !chosenSitePkgs.some((e) => e.name.toLowerCase() === m));
  if (missingReq.length > 0) {
    throw new Error(`Missing required CPU Python packages in ${MODELS_ROOT}: ${missingReq.join(", ")}`);
  }

  console.log(`  1. ffmpeg-btb-win64.zip        : ${ffFiles.length} files, ${(ffBytes / 1048576).toFixed(1)} MB raw`);
  console.log(
    `  2. python-runtime-cpu-win64.zip: ${pyBaseStats.files + pySpStats.files} files, ${((pyBaseStats.bytes + pySpStats.bytes) / 1048576).toFixed(1)} MB raw (${chosenSitePkgs.length} site-pkg entries)`
  );

  if (dryRun) {
    console.log("[pack_runtime] DRY RUN PASS — omit --dry-run to build Cloudflare R2 ZIP archives.");
    return;
  }

  const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_pack_rt_"));
  try {
    // 1. FFmpeg ZIP
    const ffStage = path.join(tmpStage, "ffmpeg");
    fs.mkdirSync(path.join(ffStage, "bin"), { recursive: true });
    for (const f of ffFiles) {
      fs.copyFileSync(path.join(ffmpegBinDir, f), path.join(ffStage, "bin", f));
    }
    const ffZip = path.join(OUT_DIR, "ffmpeg-btb-win64.zip");
    zipDir(ffStage, ffZip);
    const ffSha = await sha256File(ffZip);

    // 2. Python Runtime CPU ZIP (clean, self-contained CPU runtime)
    const pyStage = path.join(tmpStage, "py");
    copyFilteredTree(pyDir, pyStage, (full) => {
      const rel = path.relative(pyDir, full).replace(/\\/g, "/");
      return !rel.startsWith("site_packages") && !rel.startsWith("Lib/site-packages");
    });
    copyChosenEntries(chosenSitePkgs, path.join(pyStage, "site_packages"));
    ensurePthIncludesSitePackages(pyStage);
    const pyZip = path.join(OUT_DIR, "python-runtime-cpu-win64.zip");
    zipDir(pyStage, pyZip);
    const pySha = await sha256File(pyZip);

    const ffSize = fs.statSync(ffZip).size;
    const pySize = fs.statSync(pyZip).size;
    const summary = {
      builtAt: new Date().toISOString(),
      packs: {
        ffmpeg_win64: {
          fileName: path.basename(ffZip),
          r2Key: "runtime/v1/ffmpeg-btb-win64.zip",
          sizeBytes: ffSize,
          sha256: ffSha
        },
        python_runtime_cpu: {
          fileName: path.basename(pyZip),
          r2Key: "runtime/v1/python-runtime-cpu-win64.zip",
          sizeBytes: pySize,
          sha256: pySha
        }
      }
    };
    fs.writeFileSync(path.join(OUT_DIR, "runtime_packs_manifest.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
    const envSnippet = [
      `RUNTIME_FFMPEG_SHA256=${ffSha}`,
      `RUNTIME_FFMPEG_SIZE_BYTES=${ffSize}`,
      `RUNTIME_PYTHON_CPU_SHA256=${pySha}`,
      `RUNTIME_PYTHON_CPU_SIZE_BYTES=${pySize}`,
      ""
    ].join("\n");
    fs.writeFileSync(path.join(OUT_DIR, ".env.runtime.snippet"), envSnippet, "utf8");

    console.log("\n[pack_runtime] SUCCESS:");
    console.log(`  ${ffZip} (${(summary.packs.ffmpeg_win64.sizeBytes / 1048576).toFixed(1)} MB) SHA256=${ffSha}`);
    console.log(`  ${pyZip} (${(summary.packs.python_runtime_cpu.sizeBytes / 1048576).toFixed(1)} MB) SHA256=${pySha}`);
  } finally {
    fs.rmSync(tmpStage, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("[pack_runtime] FAILED:", err);
  process.exit(1);
});
