// Local Public Multilingual Runner (MIT Faster-Whisper Turbo on Customer PC -> Cloud #3 Postprocess)
// Zero server/brain imports; runs 99 foreign languages locally so Cloud VPS keeps 100% CPU for [NT 30K].

import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { buildPythonWorkerEnv, getSharedModelsRoot, resolvePythonBinary } from "./hardware.mjs";

const VIETNAMESE_DIACRITIC_RE = /[ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/i;
const CJK_OR_FOREIGN_SCRIPT_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\u0400-\u04FF\u0E00-\u0E7F]/;

export function isForeignMultilingualRequest({ language = "auto", whisperModel = "", customLyricsText = "", songHint = "" } = {}) {
  const lang = String(language || "auto").trim().toLowerCase();
  if (lang && lang !== "auto" && lang !== "vi" && lang !== "vie" && lang !== "vietnamese") {
    return true;
  }
  if (String(whisperModel || "").trim().toLowerCase() === "large-v3") {
    return true;
  }
  const probe = `${customLyricsText || ""}\n${songHint || ""}`.trim();
  if (!probe) return false;
  if (CJK_OR_FOREIGN_SCRIPT_RE.test(probe) && !VIETNAMESE_DIACRITIC_RE.test(probe)) {
    return true;
  }
  return false;
}

export function isLocalMultilingualPackInstalled() {
  const sharedRoot = getSharedModelsRoot();
  const directBin = path.join(sharedRoot, "multilingual_models", "faster-whisper-large-v3-turbo", "model.bin");
  if (fs.existsSync(directBin)) return true;
  const home = process.env.USERPROFILE || process.env.HOME || "";
  if (home) {
    for (const repo of [
      "models--mobiuslabsgmbh--faster-whisper-large-v3-turbo",
      "models--deepdml--faster-whisper-large-v3-turbo-ct2"
    ]) {
      const snapDir = path.join(home, ".cache", "huggingface", "hub", repo, "snapshots");
      if (fs.existsSync(snapDir)) {
        try {
          for (const ent of fs.readdirSync(snapDir)) {
            if (fs.existsSync(path.join(snapDir, ent, "model.bin"))) return true;
          }
        } catch {}
      }
    }
  }
  return false;
}

export function runLocalMultilingualScript(ctx, {
  audioPath,
  language = "auto",
  startTime = null,
  endTime = null,
  prompt = "",
  role = "Nam",
  jobId = null,
  onProgress = null
}) {
  return new Promise((resolve, reject) => {
    const cfg = ctx.loadConfig?.() || {};
    const runtimeRoot = ctx.unpackedRoot || ctx.projectRoot;
    const pyBin = resolvePythonBinary(runtimeRoot, cfg.pythonBinOverride);
    const scriptPath = path.join(runtimeRoot, "python_worker", "local_multilingual.py");
    if (!fs.existsSync(scriptPath)) {
      return reject(new Error("Không tìm thấy tệp thực thi local_multilingual.py."));
    }

    const outJson = path.join(ctx.tempDir, `local_ml_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.json`);
    const cliArgs = [scriptPath, "--audio", audioPath, "--language", String(language || "auto"), "--role", String(role || "Nam"), "--output", outJson];
    if (prompt) cliArgs.push("--prompt", String(prompt).slice(0, 220));
    if (Number.isFinite(Number(startTime)) && Number.isFinite(Number(endTime)) && Number(endTime) > Number(startTime) + 0.2) {
      cliArgs.push("--start", Number(startTime).toFixed(3), "--end", Number(endTime).toFixed(3));
    }

    const child = spawn(pyBin, cliArgs, {
      cwd: ctx.safeCwd || runtimeRoot,
      env: buildPythonWorkerEnv(runtimeRoot),
      windowsHide: true
    });
    const proc = typeof ctx.registerSubprocess === "function" ? ctx.registerSubprocess(child, jobId) : child;

    let stdoutCarry = "";
    let stderrTail = "";
    let lastJson = null;

    proc.stdout?.on("data", (chunk) => {
      stdoutCarry += chunk.toString("utf8");
      const lines = stdoutCarry.split(/\r?\n/);
      stdoutCarry = lines.pop() || "";
      for (const ln of lines) {
        const t = ln.trim();
        if (!t.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(t);
          if (typeof parsed.progress === "number" && typeof onProgress === "function") {
            onProgress(parsed.progress, parsed.message || "Đang xử lý AI Đa ngữ Offline...");
          } else if (parsed.status) {
            lastJson = parsed;
          }
        } catch {}
      }
    });
    proc.stderr?.on("data", (d) => {
      stderrTail = (stderrTail + d.toString("utf8")).slice(-800);
    });
    proc.on("error", (err) => {
      try { if (fs.existsSync(outJson)) fs.unlinkSync(outJson); } catch {}
      reject(err);
    });
    proc.on("close", (code) => {
      try {
        if (fs.existsSync(outJson)) {
          lastJson = JSON.parse(fs.readFileSync(outJson, "utf8"));
        }
        if (lastJson?.status === "success" && Array.isArray(lastJson.lines)) {
          return resolve(lastJson);
        }
        const err = new Error(lastJson?.error || `AI Đa ngữ Offline thoát với mã ${code}: ${stderrTail.slice(-240)}`);
        err.code = lastJson?.code || "LOCAL_MULTILINGUAL_FAILED";
        reject(err);
      } catch (e) {
        reject(e);
      } finally {
        try { if (fs.existsSync(outJson)) fs.unlinkSync(outJson); } catch {}
      }
    });
  });
}
