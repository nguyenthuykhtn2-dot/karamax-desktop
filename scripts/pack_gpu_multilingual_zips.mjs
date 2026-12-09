#!/usr/bin/env node
/**
 * Karamax GPU (PyTorch CUDA + RoFormer deps) & Multilingual Offline Runtime Pack Builder
 *
 * Builds two lean, self-contained Windows runtime ZIPs into Karamax_Runtime_Packs_Out:
 *   1. pytorch-cuda-win64.zip
 *      - Extracts into `omnivoice/`
 *      - Includes PyTorch 2.8.0+cu128 (sm_61..sm_120 incl. GTX 1660 SUPER -> RTX 5090),
 *        stripping build-time static `torch/lib/*.lib` (~2.68 GB) and `torch/include` (~36 MB)
 *      - Includes `omnivoice_site_packages/` with `einops` + `librosa` + all librosa runtime deps
 *        (strips unrelated TTS models/voices & duplicates of numpy/scipy/soundfile/onnxruntime)
 *   2. multilingual-runtime-win64.zip
 *      - Extracts into modelsRoot (`""`)
 *      - Includes `python_runtime/site_packages/` with `faster_whisper`, `ctranslate2`,
 *        `tokenizers`, `huggingface_hub`, `yaml`, `tqdm`, `httpx`, `requests`, etc.
 *      - Includes `multilingual_models/faster-whisper-large-v3-turbo/{config,preprocessor_config,tokenizer,vocabulary}.json`
 *        (the 1.61 GB `model.bin` is downloaded directly from official MIT HuggingFace CDN with SHA-256 check)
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
const onlyMultilingual = args.includes("--only-multilingual");
const onlyGpu = args.includes("--only-gpu");
const readArg = (prefix, fallback = "") => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};

const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
const DEFAULT_MODELS_DIR =
  process.env.KARASTUDIO_MODELS_DIR ||
  (fs.existsSync(path.join(localAppData, "aitudonghoa", "shared_models"))
    ? path.join(localAppData, "aitudonghoa", "shared_models")
    : path.join(localAppData, "KaraStudioAI", "models"));
const MODELS_ROOT = path.resolve(readArg("--models-dir=", DEFAULT_MODELS_DIR));
const OUT_DIR = path.resolve(readArg("--out-dir=", path.resolve(SHELL_ROOT, "..", "..", "Karamax_Runtime_Packs_Out")));

// Top-level entries inside omnivoice/ needed by PyTorch CUDA runtime
const OMNIVOICE_TOP_ALLOWLIST = [
  "torch",
  "torchgen",
  "functorch",
  "filelock",
  "fsspec",
  "jinja2",
  "markupsafe",
  "mpmath",
  "networkx",
  "sympy",
  "typing_extensions.py"
];

// Site-packages needed by Mel-Band RoFormer (einops + librosa + runtime deps) inside omnivoice/omnivoice_site_packages
const ROFORMER_SITE_PKGS_ALLOWLIST = new Set([
  "einops",
  "psutil",
  "colorama",
  "setuptools",
  "pkg_resources",
  "_distutils_hack",
  "librosa",
  "audioread",
  "decorator",
  "joblib",
  "lazy_loader",
  "llvmlite",
  "llvmlite.libs",
  "msgpack",
  "numba",
  "platformdirs",
  "pooch",
  "soxr",
  "threadpoolctl.py",
  "cloudpickle",
  "requests",
  "urllib3",
  "certifi",
  "charset_normalizer",
  "idna"
]);

// Site-packages needed by Faster-Whisper Large-v3-Turbo inside python_runtime/site_packages
const MULTILINGUAL_SITE_PKGS_ALLOWLIST = new Set([
  "ctranslate2",
  "faster_whisper",
  "tokenizers",
  "huggingface_hub",
  "tqdm",
  "yaml",
  "_yaml",
  "httpx",
  "httpcore",
  "h11",
  "anyio",
  "click",
  "typer",
  "annotated_doc",
  "shellingham",
  "hf_xet",
  "filelock",
  "fsspec",
  "certifi",
  "idna",
  "colorama",
  "packaging",
  "typing_extensions.py",
  "requests",
  "urllib3",
  "charset_normalizer"
]);

const HF_TURBO_BASE = "https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/resolve/main";
const HF_TURBO_META_FILES = [
  { name: "config.json", minBytes: 500 },
  { name: "preprocessor_config.json", minBytes: 100 },
  { name: "tokenizer.json", minBytes: 100000 },
  { name: "vocabulary.json", minBytes: 100000 }
];

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const s = fs.createReadStream(filePath);
    s.on("data", (c) => h.update(c));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  });
}

function isAllowedInSet(name, allowSet) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".whl") || lower.endsWith(".pyc") || lower === "__pycache__") return false;
  if (allowSet.has(name) || allowSet.has(lower)) return true;
  if (lower.endsWith(".dist-info")) {
    const base = lower.replace(/\.dist-info$/, "").split("-")[0].replace(/-/g, "_");
    for (const a of allowSet) {
      const norm = a.toLowerCase().replace(/\.py$/, "").replace(/\.libs$/, "").replace(/-/g, "_");
      if (base === norm || (norm === "yaml" && base === "pyyaml")) return true;
    }
  }
  return false;
}

function resolveSitePkgEntries(sourceDirs, allowSet) {
  const chosen = new Map();
  const chosenDistBases = new Set();
  for (const srcDir of sourceDirs) {
    if (!fs.existsSync(srcDir)) continue;
    for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!isAllowedInSet(ent.name, allowSet)) continue;
      const key = ent.name.toLowerCase();
      if (key.endsWith(".dist-info")) {
        const distBase = key.replace(/\.dist-info$/, "").split("-")[0].replace(/-/g, "_");
        if (chosenDistBases.has(distBase)) continue;
        chosenDistBases.add(distBase);
      }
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

function torchFilter(fullPath, ent, torchRoot) {
  const rel = path.relative(torchRoot, fullPath).replace(/\\/g, "/").toLowerCase();
  if (ent.name === "__pycache__" || ent.name.endsWith(".pyc")) return false;
  if (rel === "include" || rel.startsWith("include/")) return false;
  if (rel === "test" || rel.startsWith("test/")) return false;
  if (rel === "share/cmake" || rel.startsWith("share/cmake/")) return false;
  if (rel.startsWith("lib/") && (rel.endsWith(".lib") || rel.endsWith(".pdb") || rel.endsWith(".exp"))) return false;
  return true;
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

function copyEntries(entries, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const e of entries) {
    const dst = path.join(dstDir, e.name);
    if (e.isDirectory) copyFilteredTree(e.fullPath, dst);
    else fs.copyFileSync(e.fullPath, dst);
  }
}

function zipDir(srcDir, outZipPath) {
  fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
  if (fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
  const t0 = Date.now();
  const res = spawnSync("tar", ["-a", "-c", "-f", outZipPath, "-C", srcDir, "."], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 1800000
  });
  if (res.status !== 0 || !fs.existsSync(outZipPath)) {
    throw new Error(`tar zip failed (${res.status}): ${res.stderr}`);
  }
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`  [zip] ${path.basename(outZipPath)} built in ${sec}s (${(fs.statSync(outZipPath).size / 1048576).toFixed(1)} MB)`);
}

async function downloadFile(url, dstPath, minBytes) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "KaramaxPacker/1.0" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < minBytes) throw new Error(`Too small (${buf.length} < ${minBytes}) for ${url}`);
  fs.writeFileSync(dstPath, buf);
  return buf.length;
}

async function run() {
  console.log(`[pack_gpu_ml] Source models root : ${MODELS_ROOT}`);
  console.log(`[pack_gpu_ml] Output directory   : ${OUT_DIR}${dryRun ? " (DRY RUN)" : ""}`);

  const omniRoot = path.join(MODELS_ROOT, "omnivoice");
  const torchRoot = path.join(omniRoot, "torch");
  if (!fs.existsSync(path.join(torchRoot, "__init__.py"))) {
    throw new Error(`Missing torch in ${torchRoot}`);
  }

  const roformerSiteEntries = resolveSitePkgEntries(
    [path.join(omniRoot, "omnivoice_site_packages"), path.join(MODELS_ROOT, "VieNeu", "site_packages")],
    ROFORMER_SITE_PKGS_ALLOWLIST
  );
  const mlSiteEntries = resolveSitePkgEntries(
    [
      path.join(MODELS_ROOT, "python_runtime", "site_packages"),
      path.join(omniRoot, "omnivoice_site_packages"),
      path.join(MODELS_ROOT, "VieNeu", "site_packages")
    ],
    MULTILINGUAL_SITE_PKGS_ALLOWLIST
  );

  // Measure sizes
  const torchSt = measureTree(torchRoot, (f, e) => torchFilter(f, e, torchRoot));
  let omniExtraBytes = 0;
  let omniExtraFiles = 0;
  for (const name of OMNIVOICE_TOP_ALLOWLIST) {
    if (name === "torch") continue;
    const p = path.join(omniRoot, name);
    if (!fs.existsSync(p)) continue;
    if (fs.statSync(p).isDirectory()) {
      const st = measureTree(p);
      omniExtraBytes += st.bytes;
      omniExtraFiles += st.files;
    } else {
      omniExtraBytes += fs.statSync(p).size;
      omniExtraFiles += 1;
    }
  }
  const rfSpBytes = roformerSiteEntries.reduce((acc, e) => acc + (e.isDirectory ? measureTree(e.fullPath).bytes : fs.statSync(e.fullPath).size), 0);
  const mlSpBytes = mlSiteEntries.reduce((acc, e) => acc + (e.isDirectory ? measureTree(e.fullPath).bytes : fs.statSync(e.fullPath).size), 0);

  console.log(
    `  1. pytorch-cuda-win64.zip        : torch ${(torchSt.bytes / 1048576).toFixed(1)} MB (${torchSt.files} files) + deps ${(omniExtraBytes / 1048576).toFixed(1)} MB + roformer_sp ${(rfSpBytes / 1048576).toFixed(1)} MB (${roformerSiteEntries.length} entries)`
  );
  console.log(
    `  2. multilingual-runtime-win64.zip: site_packages ${(mlSpBytes / 1048576).toFixed(1)} MB (${mlSiteEntries.length} entries) + 4 HF turbo metadata JSONs (~3.7 MB)`
  );

  if (dryRun) {
    console.log("  RoFormer site-pkg entries:", roformerSiteEntries.map((e) => e.name).join(", "));
    console.log("  Multilingual site-pkg entries:", mlSiteEntries.map((e) => e.name).join(", "));
    return;
  }

  const manifestPath = path.join(OUT_DIR, "runtime_packs_manifest.json");
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    : { builtAt: new Date().toISOString(), packs: {} };

  const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_pack_gpu_ml_"));
  try {
    if (!onlyGpu) {
      console.log("\n[1/2] Staging multilingual-runtime-win64.zip...");
      const mlStage = path.join(tmpStage, "multilingual");
      copyEntries(mlSiteEntries, path.join(mlStage, "python_runtime", "site_packages"));
      const metaDir = path.join(mlStage, "multilingual_models", "faster-whisper-large-v3-turbo");
      for (const mf of HF_TURBO_META_FILES) {
        const n = await downloadFile(`${HF_TURBO_BASE}/${mf.name}`, path.join(metaDir, mf.name), mf.minBytes);
        console.log(`  [hf-meta] ${mf.name}: ${n} bytes`);
      }
      const mlZip = path.join(OUT_DIR, "multilingual-runtime-win64.zip");
      zipDir(mlStage, mlZip);
      const mlSha = await sha256File(mlZip);
      const mlSize = fs.statSync(mlZip).size;
      manifest.packs.multilingual_runtime = {
        fileName: path.basename(mlZip),
        r2Key: "runtime/v1/multilingual-runtime-win64.zip",
        sizeBytes: mlSize,
        sha256: mlSha
      };
      console.log(`  SHA256=${mlSha} (${mlSize} bytes)`);
    }

    if (!onlyMultilingual) {
      console.log("\n[2/3] Staging onnxruntime-cuda-win64.zip...");
      const ortStage = path.join(tmpStage, "ort_cuda");
      const pySp = path.join(MODELS_ROOT, "python_runtime", "site_packages");
      const ortSrc = path.join(pySp, "onnxruntime");
      if (fs.existsSync(path.join(ortSrc, "capi", "onnxruntime_providers_cuda.dll"))) {
        copyFilteredTree(ortSrc, path.join(ortStage, "onnxruntime"));
        for (const ent of fs.readdirSync(pySp, { withFileTypes: true })) {
          if (ent.isDirectory() && ent.name.toLowerCase().startsWith("onnxruntime_gpu-") && ent.name.toLowerCase().endsWith(".dist-info")) {
            copyFilteredTree(path.join(pySp, ent.name), path.join(ortStage, ent.name));
          }
        }
        const ortZip = path.join(OUT_DIR, "onnxruntime-cuda-win64.zip");
        zipDir(ortStage, ortZip);
        const ortSha = await sha256File(ortZip);
        const ortSize = fs.statSync(ortZip).size;
        manifest.packs.onnxruntime_cuda = {
          fileName: path.basename(ortZip),
          r2Key: "runtime/v1/onnxruntime-cuda-win64.zip",
          sizeBytes: ortSize,
          sha256: ortSha
        };
        console.log(`  SHA256=${ortSha} (${ortSize} bytes)`);
      }

      console.log("\n[3/3] Staging pytorch-cuda-win64.zip...");
      const gpuStage = path.join(tmpStage, "omnivoice");
      copyFilteredTree(torchRoot, path.join(gpuStage, "torch"), (f, e) => torchFilter(f, e, torchRoot));
      for (const name of OMNIVOICE_TOP_ALLOWLIST) {
        if (name === "torch") continue;
        const src = path.join(omniRoot, name);
        if (!fs.existsSync(src)) continue;
        const dst = path.join(gpuStage, name);
        if (fs.statSync(src).isDirectory()) copyFilteredTree(src, dst);
        else fs.copyFileSync(src, dst);
      }
      copyEntries(roformerSiteEntries, path.join(gpuStage, "omnivoice_site_packages"));
      const gpuZip = path.join(OUT_DIR, "pytorch-cuda-win64.zip");
      zipDir(gpuStage, gpuZip);
      const gpuSha = await sha256File(gpuZip);
      const gpuSize = fs.statSync(gpuZip).size;
      manifest.packs.pytorch_cuda_runtime = {
        fileName: path.basename(gpuZip),
        r2Key: "runtime/v1/pytorch-cuda-win64.zip",
        sizeBytes: gpuSize,
        sha256: gpuSha
      };
      console.log(`  SHA256=${gpuSha} (${gpuSize} bytes)`);
    }

    manifest.builtAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    console.log(`\n[pack_gpu_ml] Updated ${manifestPath}`);
  } finally {
    fs.rmSync(tmpStage, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("[pack_gpu_ml] FAILED:", err);
  process.exit(1);
});
