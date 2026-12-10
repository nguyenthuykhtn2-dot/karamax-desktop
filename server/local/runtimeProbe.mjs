// Karamax Local Runtime Probe, Fallback Manifest, SHA-256 & Safe ZIP Extractor (Phase 6)

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { spawn, spawnSync } from "child_process";
import {
  bootstrapBinPaths,
  detectHardwareProfile,
  getSharedModelsRoot,
  invalidateHardwareCache,
  resolvePythonBinary
} from "./hardware.mjs";

const VC_REDIST_URL = "https://aka.ms/vs/17/release/vc_redist.x64.exe";
const DEFAULT_CDN_BASE = "https://api.karamax.vn/releases/runtime/v1";

export function getFallbackRuntimeManifest() {
  return {
    schemaVersion: 1,
    manifestVersion: "1.5.21-r1",
    source: "fallback",
    vcRedistUrl: VC_REDIST_URL,
    packs: {
      default_cpu: {
        id: "default_cpu",
        title: "Gói Mặc định (CPU / DirectML — Mọi máy tính)",
        subtitle: "Gồm FFmpeg, Python 3.11 ONNX Runtime và 3 model tách nhạc UVR-MDX-NET",
        recommendedFor: "all",
        totalSizeMb: 440,
        requiresNvidia: false,
        files: [
          {
            id: "ffmpeg_win64",
            label: "FFmpeg Static (Win64)",
            kind: "zip",
            targetSubdir: "ffmpeg-btb",
            checkRelPath: "ffmpeg-btb/bin/ffmpeg.exe",
            url: `${DEFAULT_CDN_BASE}/ffmpeg-btb-win64.zip`,
            sizeBytes: 172892234,
            minBytes: 10000000,
            sha256: "99ec2c9312205e113046284e64ce2c5b89b8fbfec5f0f77d298c7dfd60acda45"
          },
          {
            id: "python_runtime_cpu",
            label: "Python 3.11 Embedded + ONNX Runtime + SciPy",
            kind: "zip",
            targetSubdir: "python_runtime",
            checkRelPath: "python_runtime/python.exe",
            url: `${DEFAULT_CDN_BASE}/python-runtime-cpu-win64.zip`,
            sizeBytes: 85400033,
            minBytes: 20000000,
            sha256: "a2a60faf03923b9404193a5a3c689eb5c7b7b558097dd646574a994c8e96da7e"
          },
          {
            id: "uvr_inst_hq_3",
            label: "UVR-MDX-NET Inst HQ 3 (Tách nhạc nền)",
            kind: "file",
            targetRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
            checkRelPath: "uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
            url: "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
            sizeBytes: 66759214,
            minBytes: 50000000,
            sha256: "317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc"
          },
          {
            id: "uvr_voc_ft",
            label: "UVR-MDX-NET Voc FT (Tách giọng hát)",
            kind: "file",
            targetRelPath: "uvr_models/UVR-MDX-NET-Voc_FT.onnx",
            checkRelPath: "uvr_models/UVR-MDX-NET-Voc_FT.onnx",
            url: "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx",
            sizeBytes: 66762490,
            minBytes: 50000000,
            sha256: "534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111"
          },
          {
            id: "uvr_reverb_hq",
            label: "Reverb HQ By FoxJoy (Khử vang phòng)",
            kind: "file",
            targetRelPath: "uvr_models/Reverb_HQ_By_FoxJoy.onnx",
            checkRelPath: "uvr_models/Reverb_HQ_By_FoxJoy.onnx",
            url: "https://github.com/TRVLVR/model_repo/releases/download/all_public_uvr_models/Reverb_HQ_By_FoxJoy.onnx",
            sizeBytes: 66780123,
            minBytes: 50000000,
            sha256: "233bb5c6aaa365e568659a0a81211746fa881f8f47f82d9e864fce1f7692db80"
          },
          {
            id: "spleeter_2stems_fp16",
            label: "Spleeter 2-stems FP16 (Chế độ Siêu nhanh CPU, MIT)",
            kind: "zip",
            targetSubdir: "spleeter_2stems",
            checkRelPath: "spleeter_2stems/vocals.fp16.onnx",
            url: `${DEFAULT_CDN_BASE}/spleeter-2stems-fp16.zip`,
            sizeBytes: 36366482,
            minBytes: 25000000,
            sha256: "0cda719fa38966e967c214c52f6dd1fb2e48731bc1563074036b398dccb88bc4"
          }
        ]
      },
      rtx_roformer: {
        id: "rtx_roformer",
        title: "Gói Nâng cao GPU NVIDIA RTX (Studio SOTA)",
        subtitle: "Bổ sung PyTorch CUDA + Mel-Band RoFormer 11.43 dB (tách vocal siêu sạch cho RTX >= 6GB)",
        recommendedFor: "nvidia_rtx",
        includesPack: "default_cpu",
        totalSizeMb: 3500,
        requiresNvidia: true,
        minVramGb: 6,
        files: [
          {
            id: "pytorch_cuda_runtime",
            label: "PyTorch CUDA 12.x Runtime (NVIDIA GPU)",
            kind: "zip",
            targetSubdir: "omnivoice",
            checkRelPath: "omnivoice/torch/__init__.py",
            url: `${DEFAULT_CDN_BASE}/pytorch-cuda-win64.zip`,
            sizeBytes: 2650000000,
            minBytes: 500000000,
            sha256: null
          },
          {
            id: "mel_band_roformer_1143",
            label: "Mel-Band RoFormer Vocal SOTA (11.43 dB)",
            kind: "file",
            targetRelPath: "uvr_models/model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
            checkRelPath: "uvr_models/model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
            url: "https://huggingface.co/Eddycrack864/Music-Source-Separation-Training/resolve/main/model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt",
            sizeBytes: 1007816988,
            minBytes: 800000000,
            sha256: "21b9d0958e35b8ebfbe2afe69bbd5444e5ffe2f5d80ae0d583b833d2f3c0d139"
          }
        ]
      },
      multilingual_turbo: {
        id: "multilingual_turbo",
        title: "Gói AI Đa Ngữ Offline (99 Ngôn ngữ — Anh / Trung / Nhật / Hàn / Âu)",
        subtitle: "Tùy chọn: Faster-Whisper Large-v3-Turbo (MIT) chạy trực tiếp trên máy cho nhạc ngoại",
        recommendedFor: "optional_multilingual",
        optional: true,
        totalSizeMb: 1550,
        requiresNvidia: false,
        files: [
          {
            id: "faster_whisper_turbo_ct2",
            label: "Faster-Whisper Large-v3-Turbo CTranslate2 (99 ngôn ngữ)",
            kind: "zip",
            targetSubdir: "multilingual_models/faster-whisper-large-v3-turbo",
            checkRelPath: "multilingual_models/faster-whisper-large-v3-turbo/model.bin",
            url: `${DEFAULT_CDN_BASE}/faster-whisper-large-v3-turbo-ct2.zip`,
            sizeBytes: 1614807040,
            minBytes: 500000000,
            sha256: null
          }
        ]
      }
    }
  };
}

export function safeResolveUnder(rootDir, relPath) {
  const base = path.resolve(rootDir);
  const rel = String(relPath || "").replace(/^[/\\]+/, "");
  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) {
    throw new Error(`Unsafe target path outside runtime directory: ${relPath}`);
  }
  return full;
}

export function fileExistsWithMinSize(filePath, minBytes = 1) {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size >= minBytes;
  } catch {
    return false;
  }
}

export function checkVcRuntimeInstalled() {
  if (process.platform !== "win32") {
    return { installed: true, missingDlls: [], downloadUrl: VC_REDIST_URL };
  }
  const sys32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const required = ["vcruntime140.dll", "vcruntime140_1.dll"];
  const missingDlls = required.filter((dll) => !fs.existsSync(path.join(sys32, dll)));
  return { installed: missingDlls.length === 0, missingDlls, downloadUrl: VC_REDIST_URL };
}

export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function fallbackExpandArchive(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    const escapedZip = zipPath.replace(/'/g, "''");
    const escapedDst = destDir.replace(/'/g, "''");
    const ps = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDst}' -Force`
      ],
      { windowsHide: true }
    );
    let errText = "";
    ps.stderr?.on("data", (d) => {
      errText += String(d);
    });
    ps.on("error", reject);
    ps.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(errText.trim() || `Expand-Archive exited ${code}`));
    });
  });
}

export function extractZipArchive(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  return new Promise((resolve, reject) => {
    const tar = spawn("tar", ["-xf", zipPath, "-C", destDir], { windowsHide: true });
    let tarErr = "";
    tar.stderr?.on("data", (d) => {
      tarErr += String(d);
    });
    tar.on("error", () => {
      fallbackExpandArchive(zipPath, destDir).then(resolve, reject);
    });
    tar.on("close", (code) => {
      if (code === 0) return resolve();
      fallbackExpandArchive(zipPath, destDir).then(resolve, (fbErr) => {
        reject(new Error(`ZIP extract failed (tar=${code}: ${tarErr.trim()}; ps=${fbErr.message})`));
      });
    });
  });
}

export function moveFileReplacing(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    if (fs.existsSync(dst)) fs.unlinkSync(dst);
    fs.renameSync(src, dst);
  } catch {
    fs.copyFileSync(src, dst);
    fs.unlinkSync(src);
  }
}

export function copyTreeMerge(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyTreeMerge(s, d);
    } else if (ent.isFile()) {
      moveFileReplacing(s, d);
    }
  }
}

export function probeInstalledRuntime(ctx, { forceRefresh = false, modelsRootOverride = "" } = {}) {
  const modelsRoot = modelsRootOverride ? path.resolve(modelsRootOverride) : getSharedModelsRoot();
  bootstrapBinPaths();
  const needLiveRefresh = Boolean(forceRefresh || (ctx.hwProfile && !ctx.hwProfile.ffmpegAvailable));
  let hw;
  if (needLiveRefresh && typeof ctx.refreshHardwareProfile === "function") {
    hw = ctx.refreshHardwareProfile(forceRefresh);
  } else {
    if (forceRefresh) {
      invalidateHardwareCache(ctx.tempDir);
    }
    hw = detectHardwareProfile(ctx.projectRoot, ctx.tempDir, forceRefresh);
    if (ctx.hwProfile && typeof ctx.hwProfile === "object" && hw?.ffmpegAvailable && !ctx.hwProfile.ffmpegAvailable) {
      Object.assign(ctx.hwProfile, hw);
    }
  }

  const ffmpegLocalCandidates = [
    path.join(modelsRoot, "ffmpeg-btb", "bin", "ffmpeg.exe"),
    path.join(modelsRoot, "ffmpeg-btb", "ffmpeg.exe"),
    path.join(modelsRoot, "bin", "ffmpeg.exe")
  ];
  const ffmpegLocalPath = ffmpegLocalCandidates.find((p) => fileExistsWithMinSize(p, 1024)) || "";
  const ffmpegReady = Boolean(ffmpegLocalPath || (!modelsRootOverride && hw.ffmpegAvailable));

  const pyBin = resolvePythonBinary(ctx.projectRoot);
  const pyLocalPath = path.join(modelsRoot, "python_runtime", "python.exe");
  let pythonReady = fileExistsWithMinSize(pyLocalPath, 1024);
  if (!pythonReady && !modelsRootOverride && pyBin) {
    try {
      const check = spawnSync(pyBin, ["--version"], { encoding: "utf8", timeout: 2500, windowsHide: true });
      pythonReady = check.status === 0;
    } catch {
      pythonReady = false;
    }
  }

  const findModel = (filename, minBytes) => {
    const cands = [
      path.join(modelsRoot, "uvr_models", filename),
      path.join(modelsRoot, "models", filename)
    ];
    if (!modelsRootOverride) cands.push(path.join(ctx.projectRoot, "models", filename));
    return cands.find((p) => fileExistsWithMinSize(p, minBytes)) || "";
  };

  const uvrInstPath = findModel("UVR-MDX-NET-Inst_HQ_3.onnx", 10_000_000);
  const uvrVocPath = findModel("UVR-MDX-NET-Voc_FT.onnx", 10_000_000);
  const uvrReverbPath = findModel("Reverb_HQ_By_FoxJoy.onnx", 10_000_000);
  const roformerCkptPath = findModel("model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt", 100_000_000);
  const torchReady = fs.existsSync(path.join(modelsRoot, "omnivoice", "torch", "__init__.py"));
  const mlTurboBin = path.join(modelsRoot, "multilingual_models", "faster-whisper-large-v3-turbo", "model.bin");
  const multilingualTurboReady = fileExistsWithMinSize(mlTurboBin, 100_000_000);

  const vcRedist = checkVcRuntimeInstalled();
  const coreReady = Boolean(ffmpegReady && pythonReady && uvrInstPath);
  const defaultCpuReady = Boolean(coreReady && uvrVocPath && uvrReverbPath);
  const rtxRoformerReady = Boolean(defaultCpuReady && torchReady && roformerCkptPath);
  const recommendedPackId = hw.hasNvidiaGpu && hw.vramGb >= 5.5 ? "rtx_roformer" : "default_cpu";

  return {
    modelsRoot,
    vcRedist,
    hardware: {
      cpuModel: hw.cpuModel,
      cpuCores: hw.cpuCores,
      ramGb: hw.ramGb,
      hasNvidiaGpu: hw.hasNvidiaGpu,
      gpuName: hw.gpuName,
      vramGb: hw.vramGb,
      hasNvenc: hw.hasNvenc,
      tier: hw.tier,
      tierLabel: hw.tierLabel
    },
    components: {
      ffmpeg: { ready: ffmpegReady, path: ffmpegLocalPath || (hw.ffmpegAvailable ? "ffmpeg" : "") },
      python: { ready: pythonReady, path: fileExistsWithMinSize(pyLocalPath, 1024) ? pyLocalPath : pyBin },
      uvrInstHq3: { ready: Boolean(uvrInstPath), path: uvrInstPath },
      uvrVocFt: { ready: Boolean(uvrVocPath), path: uvrVocPath },
      uvrReverbHq: { ready: Boolean(uvrReverbPath), path: uvrReverbPath },
      pytorchCuda: { ready: torchReady },
      roformerCkpt: { ready: Boolean(roformerCkptPath), path: roformerCkptPath },
      multilingualTurbo: { ready: multilingualTurboReady, path: multilingualTurboReady ? mlTurboBin : "" }
    },
    coreReady,
    defaultCpuReady,
    rtxRoformerReady,
    multilingualTurboReady,
    recommendedPackId,
    needsFirstRunSetup: !coreReady
  };
}
