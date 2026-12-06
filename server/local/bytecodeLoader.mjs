import fs from "fs";
import path from "path";
import v8 from "v8";
import vm from "vm";
import { createRequire } from "module";
import { fileURLToPath } from "url";

let v8FlagsApplied = false;

function ensureV8BytecodeFlags() {
  if (v8FlagsApplied) return;
  v8FlagsApplied = true;
  try {
    v8.setFlagsFromString("--no-lazy");
    v8.setFlagsFromString("--no-flush-bytecode");
  } catch {
    // ignore if flags already locked
  }
}

function syncV8FlagHash(bytecodeBuf) {
  // V8 cachedData header layout (32-bit LE fields):
  // [0..3] magic, [4..7] version_hash, [8..11] source_hash, [12..15] flag_hash.
  // Electron utilityProcess inherits Chromium js-flags (e.g. --max-old-space-size) that shift
  // flag_hash relative to ELECTRON_RUN_AS_NODE=1 on the exact same V8 binary (same version_hash).
  const probe = new vm.Script('""', { produceCachedData: true }).createCachedData();
  if (probe && probe.length >= 16 && bytecodeBuf.length >= 16) {
    const patched = Buffer.from(bytecodeBuf);
    // Keep magic + version_hash strict (rejects any wrong V8 version!); sync only flag_hash [12..15]
    probe.subarray(12, 16).copy(patched, 12);
    return patched;
  }
  return bytecodeBuf;
}

export function loadBytecodeModule(jscFileName) {
  ensureV8BytecodeFlags();
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  const jscPath = path.isAbsolute(jscFileName) ? jscFileName : path.join(baseDir, jscFileName);
  const raw = fs.readFileSync(jscPath);
  if (raw.length < 40 || raw.subarray(0, 4).toString("ascii") !== "KMXB") {
    throw new Error(`Invalid Karamax bytecode header: ${jscPath}`);
  }
  const sourceLen = raw.readUInt32LE(4);
  const bytecode = syncV8FlagHash(raw.subarray(8));
  const dummySource = " ".repeat(sourceLen);
  const script = new vm.Script(dummySource, {
    filename: path.basename(jscPath),
    cachedData: bytecode
  });
  if (script.cachedDataRejected) {
    throw new Error(`V8 rejected cachedData bytecode for ${path.basename(jscPath)} (V8=${process.versions.v8})`);
  }
  const wrapper = script.runInThisContext();
  if (typeof wrapper !== "function") {
    throw new Error(`Unexpected bytecode wrapper type for ${path.basename(jscPath)}`);
  }
  const mod = { exports: {} };
  const localRequire = createRequire(jscPath);
  wrapper(mod.exports, localRequire, mod, jscPath, path.dirname(jscPath));
  return mod.exports;
}
