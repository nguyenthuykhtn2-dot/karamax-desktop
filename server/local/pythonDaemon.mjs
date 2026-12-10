import { execSync as execSync2, spawn as spawn3 } from "child_process";
import fs6 from "fs";
import path7 from "path";
import { StringDecoder } from "string_decoder";

var DaemonCancelledError = class extends Error {
  constructor(message = "Python daemon job was cancelled by user") {
    super(message);
    this.name = "DaemonCancelledError";
  }
};
var DaemonTransportError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "DaemonTransportError";
  }
};
var DaemonTimeoutError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "DaemonTimeoutError";
  }
};
var DaemonRpcError = class extends Error {
  code;
  data;
  constructor(message, code = -32e3, data) {
    super(message);
    this.name = "DaemonRpcError";
    this.code = code;
    this.data = data;
  }
};
var MAX_STDERR_TAIL_CHARS = 4096;
var MAX_CANCELLED_JOBS = 500;
function killChildProcessSync(proc) {
  if (!proc || proc.killed || !proc.pid) return;
  try {
    if (process.platform === "win32") {
      execSync2(`taskkill /F /T /PID ${proc.pid}`, { stdio: "ignore", timeout: 2e3 });
    } else {
      proc.kill("SIGKILL");
    }
  } catch {
    try {
      proc.kill();
    } catch {
    }
  }
}
var PythonDaemonManager = class {
  projectRoot;
  scriptPath;
  extraArgs;
  resolvePythonBin;
  buildEnv;
  redactSecret;
  idleTimeoutSec;
  onLog;
  proc = null;
  activePyBin = null;
  stdoutDecoder = new StringDecoder("utf8");
  stderrDecoder = new StringDecoder("utf8");
  stdoutCarry = "";
  stderrTail = "";
  stderrCarry = "";
  seq = 0;
  queueTail = Promise.resolve();
  inFlight = /* @__PURE__ */ new Map();
  cancelledJobs = /* @__PURE__ */ new Set();
  constructor(options) {
    this.projectRoot = options.projectRoot;
    this.scriptPath = options.scriptPath || path7.join(options.projectRoot, "python_worker", "ai_daemon.py");
    this.extraArgs = Array.isArray(options.extraArgs) ? options.extraArgs.map(String) : [];
    this.resolvePythonBin = options.resolvePythonBin;
    this.buildEnv = options.buildEnv;
    this.redactSecret = options.redactSecret || ((text) => text);
    this.idleTimeoutSec = options.idleTimeoutSec;
    this.onLog = options.onLog;
  }
  getScriptPath() {
    return this.scriptPath;
  }
  getPid() {
    return this.proc && !this.proc.killed && this.proc.pid ? this.proc.pid : null;
  }
  isRunning() {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null && this.proc.stdin?.writable);
  }
  isJobCancelled(jobId) {
    return Boolean(jobId && this.cancelledJobs.has(jobId));
  }
  markJobCancelled(jobId) {
    if (this.cancelledJobs.has(jobId)) return;
    if (this.cancelledJobs.size >= MAX_CANCELLED_JOBS) {
      const oldest = this.cancelledJobs.values().next().value;
      if (oldest) this.cancelledJobs.delete(oldest);
    }
    this.cancelledJobs.add(jobId);
  }
  safeRedact(text) {
    try {
      return this.redactSecret(text);
    } catch {
      return text;
    }
  }
  rejectAllInFlight(makeError) {
    for (const entry of [...this.inFlight.values()]) {
      if (entry.settled) continue;
      entry.settled = true;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      this.inFlight.delete(entry.id);
      entry.reject(makeError(entry));
    }
  }
  resetProcess(reason) {
    const procToKill = this.proc;
    this.proc = null;
    this.activePyBin = null;
    this.stdoutDecoder = new StringDecoder("utf8");
    this.stderrDecoder = new StringDecoder("utf8");
    this.stdoutCarry = "";
    this.stderrCarry = "";
    if (procToKill) {
      killChildProcessSync(procToKill);
    }
    if (reason) {
      const safeReason = this.safeRedact(reason);
      this.rejectAllInFlight(
        (entry) => entry.cancelled ? new DaemonCancelledError() : new DaemonTransportError(safeReason)
      );
    }
  }
  handleStdoutChunk(chunk) {
    this.stdoutCarry += typeof chunk === "string" ? chunk : this.stdoutDecoder.write(chunk);
    const lines = this.stdoutCarry.split(/\r?\n/);
    this.stdoutCarry = lines.pop() || "";
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      let msg;
      try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("JSON message is not an object");
        }
        msg = parsed;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.resetProcess(`Daemon malformed stdout JSON: ${errMsg}`);
        return;
      }
      if (msg.method === "progress" && msg.params && typeof msg.params === "object") {
        const p = msg.params;
        const targetId = p.id !== void 0 && p.id !== null ? String(p.id) : "";
        const entry = targetId ? this.inFlight.get(targetId) : void 0;
        if (entry && !entry.settled && !entry.cancelled) {
          const pct = Number(p.progress);
          const message = this.safeRedact(String(p.message ?? ""));
          try {
            entry.onProgress?.(Number.isFinite(pct) ? pct : 0, message);
          } catch {
          }
        }
        continue;
      }
      if (msg.id !== void 0 && msg.id !== null) {
        const reqId = String(msg.id);
        const entry = this.inFlight.get(reqId);
        if (!entry || entry.settled) continue;
        entry.settled = true;
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        this.inFlight.delete(reqId);
        if (entry.cancelled) {
          entry.reject(new DaemonCancelledError());
          continue;
        }
        if (msg.error && typeof msg.error === "object") {
          const rpcErr = msg.error;
          const errMessage = this.safeRedact(String(rpcErr.message || "Unknown Python daemon RPC error"));
          const code = typeof rpcErr.code === "number" ? rpcErr.code : -32e3;
          entry.reject(new DaemonRpcError(errMessage, code, rpcErr.data));
        } else {
          const resultObj = msg.result && typeof msg.result === "object" && !Array.isArray(msg.result) ? msg.result : {};
          entry.resolve(resultObj);
        }
      }
    }
  }
  handleStderrChunk(chunk) {
    const raw = typeof chunk === "string" ? chunk : this.stderrDecoder.write(chunk);
    const redacted = this.safeRedact(raw);
    this.stderrTail = (this.stderrTail + redacted).slice(-MAX_STDERR_TAIL_CHARS);
    if (this.onLog) {
      this.stderrCarry += redacted;
      const lines = this.stderrCarry.split(/\r?\n/);
      this.stderrCarry = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) {
          try {
            this.onLog(trimmed);
          } catch {
          }
        }
      }
    }
  }
  ensureStarted() {
    if (!fs6.existsSync(this.scriptPath)) {
      throw new DaemonTransportError(`Daemon script not found: ${this.scriptPath}`);
    }
    const pyBin = this.resolvePythonBin();
    if (this.isRunning() && this.activePyBin === pyBin && this.proc) {
      return this.proc;
    }
    if (this.proc) {
      this.resetProcess("Restarting daemon due to Python binary change or dead pipe");
    }
    const args = [this.scriptPath, ...this.extraArgs];
    if (typeof this.idleTimeoutSec === "number" && Number.isFinite(this.idleTimeoutSec) && this.idleTimeoutSec > 0) {
      args.push("--idle-timeout", String(this.idleTimeoutSec));
    }
    this.stderrTail = "";
    this.stderrCarry = "";
    this.stdoutCarry = "";
    const proc = spawn3(pyBin, args, {
      cwd: this.projectRoot,
      env: this.buildEnv(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.proc = proc;
    this.activePyBin = pyBin;
    proc.stderr?.on("data", (chunk) => {
      this.handleStderrChunk(chunk);
    });
    proc.stdout?.on("data", (chunk) => {
      if (this.proc !== proc) return;
      this.handleStdoutChunk(chunk);
    });
    proc.stdin?.on("error", (err) => {
      if (this.proc !== proc) return;
      this.resetProcess(`Daemon stdin pipe error: ${err instanceof Error ? err.message : String(err)}`);
    });
    proc.once("error", (err) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.activePyBin = null;
      const detail = this.safeRedact(err instanceof Error ? err.message : String(err));
      this.rejectAllInFlight(
        (entry) => entry.cancelled ? new DaemonCancelledError() : new DaemonTransportError(`Daemon spawn error: ${detail}`)
      );
    });
    proc.once("close", (code, signal) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.activePyBin = null;
      const tail = this.stderrTail.slice(-400).trim();
      const detail = tail ? ` (stderr: ${tail})` : "";
      this.rejectAllInFlight(
        (entry) => entry.cancelled ? new DaemonCancelledError() : new DaemonTransportError(
          `Daemon exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${detail}`
        )
      );
    });
    return proc;
  }
  call(method, params = {}, options = {}) {
    if (this.isJobCancelled(options.jobId)) {
      return Promise.reject(new DaemonCancelledError());
    }
    const run = async () => {
      if (this.isJobCancelled(options.jobId)) {
        throw new DaemonCancelledError();
      }
      const proc = this.ensureStarted();
      if (!proc.stdin || !proc.stdin.writable) {
        this.resetProcess("Daemon stdin is not writable");
        throw new DaemonTransportError("Daemon stdin is not writable");
      }
      const reqId = `req_${++this.seq}_${Date.now()}`;
      const defaultTimeout = method === "ping" || method === "health" || method === "unload" || method === "shutdown" ? 15e3 : 6e5;
      const timeoutMs = typeof options.timeoutMs === "number" && options.timeoutMs > 0 ? options.timeoutMs : defaultTimeout;
      return await new Promise((resolve, reject) => {
        const entry = {
          id: reqId,
          jobId: options.jobId,
          onProgress: options.onProgress,
          resolve,
          reject,
          timer: null,
          cancelled: false,
          settled: false
        };
        entry.timer = setTimeout(() => {
          if (entry.settled) return;
          entry.settled = true;
          this.inFlight.delete(reqId);
          const tail = this.safeRedact(this.stderrTail.slice(-300).trim());
          this.resetProcess();
          reject(
            new DaemonTimeoutError(
              `Daemon call '${method}' timed out after ${timeoutMs}ms${tail ? ` (${tail})` : ""}`
            )
          );
        }, timeoutMs);
        entry.timer.unref?.();
        this.inFlight.set(reqId, entry);
        const payload = JSON.stringify({
          jsonrpc: "2.0",
          id: reqId,
          method,
          params
        });
        try {
          proc.stdin.write(`${payload}
`, "utf8", (writeErr) => {
            if (writeErr && !entry.settled) {
              entry.settled = true;
              if (entry.timer) {
                clearTimeout(entry.timer);
                entry.timer = null;
              }
              this.inFlight.delete(reqId);
              this.resetProcess(`Daemon stdin write error: ${writeErr.message}`);
              reject(new DaemonTransportError(this.safeRedact(writeErr.message)));
            }
          });
        } catch (err) {
          if (!entry.settled) {
            entry.settled = true;
            if (entry.timer) {
              clearTimeout(entry.timer);
              entry.timer = null;
            }
            this.inFlight.delete(reqId);
            const msg = this.safeRedact(err instanceof Error ? err.message : String(err));
            this.resetProcess(`Daemon stdin write failed: ${msg}`);
            reject(new DaemonTransportError(msg));
          }
        }
      });
    };
    const resultPromise = this.queueTail.then(run, run);
    this.queueTail = resultPromise.then(
      () => void 0,
      () => void 0
    );
    return resultPromise;
  }
  cancelJob(jobId) {
    if (jobId) {
      this.markJobCancelled(jobId);
    }
    let killedTarget = false;
    for (const entry of [...this.inFlight.values()]) {
      if (!jobId || entry.jobId === jobId) {
        entry.cancelled = true;
        killedTarget = true;
        if (!entry.settled) {
          entry.settled = true;
          if (entry.timer) {
            clearTimeout(entry.timer);
            entry.timer = null;
          }
          this.inFlight.delete(entry.id);
          entry.reject(new DaemonCancelledError());
        }
      }
    }
    if (killedTarget || !jobId) {
      this.resetProcess();
    }
  }
  terminate() {
    for (const entry of [...this.inFlight.values()]) {
      entry.cancelled = true;
      if (!entry.settled) {
        entry.settled = true;
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        this.inFlight.delete(entry.id);
        entry.reject(new DaemonCancelledError("Python daemon terminated"));
      }
    }
    this.resetProcess();
  }
};

export {
  DaemonCancelledError,
  PythonDaemonManager
};
