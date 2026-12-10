import { probeH264Encoders, probeHevcEncoders } from "#runtime/proExporter.mjs";
import { execSync, spawnSync } from "child_process";
import fs2 from "fs";
import os from "os";
import path2 from "path";

var cachedProfile = null;
function getSharedModelsRoot() {
  const localAppData = process.env.LOCALAPPDATA || path2.join(os.homedir(), "AppData", "Local");
  if (process.env.KARASTUDIO_MODELS_DIR) {
    return process.env.KARASTUDIO_MODELS_DIR;
  }
  const existingShared = path2.join(localAppData, "aitudonghoa", "shared_models");
  if (fs2.existsSync(existingShared)) {
    return existingShared;
  }
  return path2.join(localAppData, "KaraStudioAI", "models");
}
function bootstrapBinPaths() {
  const sharedRoot = getSharedModelsRoot();
  const pyOrtCapi = path2.join(sharedRoot, "python_runtime", "site_packages", "onnxruntime", "capi");
  const vieneuOrtCapi = path2.join(sharedRoot, "VieNeu", "site_packages", "onnxruntime", "capi");
  const candidateDirs = [
    path2.join(sharedRoot, "ffmpeg-btb", "bin"),
    path2.join(sharedRoot, "ffmpeg-btb"),
    path2.join(sharedRoot, "ffmpeg-btb", "vendor", "ffmpeg-btb"),
    path2.join(sharedRoot, "bin"),
    path2.join(sharedRoot, "omnivoice", "torch", "lib"),
    path2.join(sharedRoot, "omnivoice", "torch", "bin"),
    fs2.existsSync(pyOrtCapi) ? pyOrtCapi : vieneuOrtCapi
  ];
  const existing = candidateDirs.filter((dir) => {
    try {
      return fs2.existsSync(dir);
    } catch {
      return false;
    }
  });
  if (existing.length > 0) {
    const currentPath = process.env.PATH || "";
    const toPrepend = existing.filter((d) => !currentPath.includes(d));
    if (toPrepend.length > 0) {
      process.env.PATH = toPrepend.join(path2.delimiter) + path2.delimiter + currentPath;
    }
  }
}
function resolvePythonBinary(projectRoot, override) {
  if (override && fs2.existsSync(override)) {
    return override;
  }
  const venvWin = path2.join(projectRoot, ".venv", "Scripts", "python.exe");
  const venvPosix = path2.join(projectRoot, ".venv", "bin", "python");
  if (fs2.existsSync(venvWin)) return venvWin;
  if (fs2.existsSync(venvPosix)) return venvPosix;
  const sharedRoot = getSharedModelsRoot();
  const sharedPy = path2.join(sharedRoot, "python_runtime", "python.exe");
  if (fs2.existsSync(sharedPy)) {
    return sharedPy;
  }
  return process.platform === "win32" ? "python" : "python3";
}
function buildPythonWorkerEnv(projectRoot) {
  const sharedRoot = getSharedModelsRoot();
  const extraSitePackages = [
    path2.join(sharedRoot, "python_runtime", "site_packages"),
    path2.join(sharedRoot, "omnivoice"),
    path2.join(sharedRoot, "omnivoice", "omnivoice_site_packages"),
    path2.join(sharedRoot, "VieNeu", "site_packages")
  ].filter((p) => {
    try {
      return fs2.existsSync(p);
    } catch {
      return false;
    }
  });
  const cleanEnv = { ...process.env };
  delete cleanEnv.PYTHONPATH;
  delete cleanEnv.PYTHONHOME;
  delete cleanEnv.PYTHONSTARTUP;
  return {
    ...cleanEnv,
    KARASTUDIO_MODELS_DIR: sharedRoot,
    KARASTUDIO_PROJECT_ROOT: projectRoot,
    KARASTUDIO_EXTRA_SITE_PACKAGES: extraSitePackages.join(path2.delimiter),
    PYTHONNOUSERSITE: "1",
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1"
  };
}
function resolveFfmpegBinary() {
  const sharedRoot = getSharedModelsRoot();
  const exeName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const localCandidates = [
    path2.join(sharedRoot, "ffmpeg-btb", "bin", exeName),
    path2.join(sharedRoot, "ffmpeg-btb", exeName),
    path2.join(sharedRoot, "ffmpeg-btb", "vendor", "ffmpeg-btb", exeName),
    path2.join(sharedRoot, "bin", exeName)
  ];
  for (const cand of localCandidates) {
    try {
      if (fs2.existsSync(cand) && fs2.statSync(cand).size > 1024) {
        return cand;
      }
    } catch {
    }
  }
  try {
    const cmd = process.platform === "win32" ? "where.exe" : "which";
    const found = spawnSync(cmd, [exeName], {
      encoding: "utf8",
      timeout: 3e3,
      windowsHide: true
    });
    if (found.status === 0) {
      const firstLine = String(found.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (firstLine) return firstLine;
    }
  } catch {
  }
  return "";
}
function detectHardwareProfile(projectRoot, tempDir, forceRefresh = false) {
  if (cachedProfile && cachedProfile.ffmpegAvailable && !forceRefresh) {
    return cachedProfile;
  }
  bootstrapBinPaths();
  const cachePath = path2.join(tempDir, "hw_profile_cache.json");
  const cpus = os.cpus() || [];
  const cpuModel = (cpus[0]?.model || "Multi-Core Processor").replace(/\s+/g, " ").trim();
  const cpuCores = Math.max(1, cpus.length);
  const ramGb = Math.round(os.totalmem() / 1024 ** 3 * 10) / 10;
  const pythonBin = resolvePythonBinary(projectRoot);
  const ffmpegBin = resolveFfmpegBinary();
  let hasNvidiaGpu = false;
  let gpuName = "CPU Multi-Core (Integrated)";
  let vramMb = 0;
  let vramGb = 0;
  try {
    const smi = execSync("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits", {
      encoding: "utf8",
      timeout: 3e3,
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    if (smi) {
      const [name, mem] = smi.split(/\r?\n/)[0].split(",").map((s) => s.trim());
      if (name) {
        hasNvidiaGpu = true;
        gpuName = name;
        vramMb = parseInt(mem || "0", 10) || 0;
        vramGb = Math.round(vramMb / 1024 * 10) / 10;
      }
    }
  } catch {
  }
  if (!forceRefresh && ffmpegBin && fs2.existsSync(cachePath)) {
    try {
      const saved = JSON.parse(fs2.readFileSync(cachePath, "utf8"));
      if (
        saved &&
        saved.schemaVersion === 3 &&
        saved.ffmpegAvailable === true &&
        saved.ffmpegBin === ffmpegBin &&
        saved.gpuName === gpuName &&
        Boolean(saved.hasNvidiaGpu) === hasNvidiaGpu &&
        saved.cpuModel === cpuModel &&
        saved.cpuCores === cpuCores &&
        saved.ramGb === ramGb &&
        saved.pythonBin === pythonBin &&
        typeof saved.hasNvenc === "boolean" &&
        typeof saved.hasHevcNvenc === "boolean" &&
        (!hasNvidiaGpu || saved.hasNvenc === true)
      ) {
        cachedProfile = saved;
        return saved;
      }
    } catch {
    }
  }
  let ffmpegAvailable = false;
  let hasNvenc = false;
  let hasQsv = false;
  let hasAmf = false;
  let hasHevcNvenc = false;
  let hasHevcQsv = false;
  let hasHevcAmf = false;
  let hasRubberband = false;
  const effectiveFfmpeg = ffmpegBin || "ffmpeg";
  try {
    const encRes = spawnSync(effectiveFfmpeg, ["-hide_banner", "-encoders"], {
      encoding: "utf8",
      timeout: 12e3,
      windowsHide: true
    });
    if (encRes.status === 0) {
      const encoders = String(encRes.stdout || "");
      ffmpegAvailable = true;
      const h264 = typeof probeH264Encoders === "function"
        ? probeH264Encoders(effectiveFfmpeg, { hasNvidiaGpu, encoderList: encoders })
        : {
            hasNvenc: hasNvidiaGpu && encoders.includes("h264_nvenc"),
            hasQsv: encoders.includes("h264_qsv"),
            hasAmf: encoders.includes("h264_amf")
          };
      hasNvenc = Boolean(h264.hasNvenc);
      hasQsv = Boolean(h264.hasQsv);
      hasAmf = Boolean(h264.hasAmf);
      const hevc = probeHevcEncoders(effectiveFfmpeg, { hasNvidiaGpu, encoderList: encoders });
      hasHevcNvenc = Boolean(hevc.hasHevcNvenc);
      hasHevcQsv = Boolean(hevc.hasHevcQsv);
      hasHevcAmf = Boolean(hevc.hasHevcAmf);
    }
  } catch {
    ffmpegAvailable = false;
  }
  if (ffmpegAvailable) {
    try {
      const fltRes = spawnSync(effectiveFfmpeg, ["-hide_banner", "-filters"], {
        encoding: "utf8",
        timeout: 8e3,
        windowsHide: true
      });
      hasRubberband = fltRes.status === 0 && String(fltRes.stdout || "").includes("rubberband");
    } catch {
      hasRubberband = false;
    }
  }
  let recommendedConcurrency = 1;
  let maxSafeConcurrency = 2;
  let aiConcurrency = 1;
  let renderConcurrency = 1;
  let tier = "STANDARD_CPU";
  let tierLabel = "Standard CPU (1 Sequential Pipeline)";
  let recommendationReason = "";
  if (hasNvidiaGpu && vramGb >= 11.5 && cpuCores >= 12 && ramGb >= 24) {
    recommendedConcurrency = 3;
    maxSafeConcurrency = 4;
    aiConcurrency = 1;
    renderConcurrency = 2;
    tier = "ULTIMATE_WORKSTATION";
    tierLabel = "Ultimate Workstation (3 Pipelined Jobs)";
    recommendationReason = `${gpuName} (${vramGb}GB VRAM) + ${cpuCores} CPU threads + ${ramGb}GB RAM: 1 CUDA AI stream + 2 parallel NVENC render streams.`;
  } else if (hasNvidiaGpu && vramGb >= 7.5 && cpuCores >= 8 && ramGb >= 15) {
    recommendedConcurrency = 3;
    maxSafeConcurrency = 4;
    aiConcurrency = 1;
    renderConcurrency = 2;
    tier = "HIGH_PERFORMANCE";
    tierLabel = "High-Performance GPU 8GB+ (3 Pipelined Jobs)";
    recommendationReason = `${gpuName} (${vramGb}GB VRAM) + ${cpuCores} CPU threads + ${ramGb}GB RAM: 1 CUDA AI stream + 2 parallel NVENC renders.`;
  } else if (hasNvidiaGpu && vramGb >= 3.8 && cpuCores >= 4 && ramGb >= 11) {
    recommendedConcurrency = 2;
    maxSafeConcurrency = 3;
    aiConcurrency = 1;
    renderConcurrency = cpuCores >= 8 ? 2 : 1;
    tier = "BALANCED_GPU";
    tierLabel = "Balanced Dedicated GPU (2 Pipelined Jobs)";
    recommendationReason = `${gpuName} (${vramGb}GB VRAM) + ${cpuCores} threads: overlap CUDA AI separation/alignment with hardware NVENC encoding.`;
  } else if (cpuCores >= 8 && ramGb >= 15) {
    recommendedConcurrency = 2;
    maxSafeConcurrency = 3;
    aiConcurrency = 1;
    renderConcurrency = 1;
    tier = "MULTI_CORE_CPU";
    tierLabel = "Multi-Core CPU (2 Pipelined Jobs)";
    recommendationReason = `${cpuModel} (${cpuCores} threads) + ${ramGb}GB RAM: overlap AI worker with FFmpeg rendering.`;
  } else {
    recommendedConcurrency = 1;
    maxSafeConcurrency = 2;
    aiConcurrency = 1;
    renderConcurrency = 1;
    tier = "STANDARD_CPU";
    tierLabel = "Standard CPU (1 Safe Stream)";
    recommendationReason = `${cpuModel} (${cpuCores} threads) + ${ramGb}GB RAM: dedicated single-stream execution for stability.`;
  }
  const cpuThreadsPerWorker = Math.max(2, Math.floor(cpuCores / Math.max(1, recommendedConcurrency)));
  const profile = {
    schemaVersion: 3,
    cpuModel,
    cpuCores,
    ramGb,
    hasNvidiaGpu,
    hasCuda: hasNvidiaGpu,
    gpuName,
    vramMb,
    vramGb,
    hasNvenc,
    hasQsv,
    hasAmf,
    hasHevcNvenc,
    hasHevcQsv,
    hasHevcAmf,
    hasRubberband,
    tier,
    tierLabel,
    recommendedConcurrency,
    maxSafeConcurrency,
    aiConcurrency,
    renderConcurrency,
    cpuThreadsPerWorker,
    recommendationReason,
    pythonBin,
    ffmpegBin,
    ffmpegAvailable
  };
  cachedProfile = profile;
  if (ffmpegAvailable) {
    try {
      fs2.mkdirSync(tempDir, { recursive: true });
      fs2.writeFileSync(cachePath, JSON.stringify(profile, null, 2), "utf8");
    } catch {
    }
  }
  return profile;
}

function invalidateHardwareCache(tempDir = "") {
  cachedProfile = null;
  if (tempDir) {
    try {
      const cachePath = path2.join(tempDir, "hw_profile_cache.json");
      if (fs2.existsSync(cachePath)) fs2.unlinkSync(cachePath);
    } catch {
      // non-fatal
    }
  }
}

export {
  bootstrapBinPaths,
  buildPythonWorkerEnv,
  detectHardwareProfile,
  getSharedModelsRoot,
  invalidateHardwareCache,
  resolveFfmpegBinary,
  resolvePythonBinary
};
