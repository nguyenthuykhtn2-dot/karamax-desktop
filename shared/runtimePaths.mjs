import fs from "fs";
import path from "path";

export function resolveUnpackedRoot(projectRoot) {
  const envUnpacked = String(process.env.KARASTUDIO_UNPACKED_ROOT || "").trim();
  if (envUnpacked && fs.existsSync(envUnpacked)) {
    return envUnpacked;
  }
  const raw = String(projectRoot || "").trim();
  if (/\.asar$/i.test(raw)) {
    const candidate = raw.replace(/\.asar$/i, ".asar.unpacked");
    if (fs.existsSync(candidate)) return candidate;
    return path.dirname(raw);
  }
  return raw;
}

export function resolveSafeCwd(projectRoot) {
  const unpacked = resolveUnpackedRoot(projectRoot);
  if (unpacked && fs.existsSync(unpacked)) {
    try {
      if (fs.statSync(unpacked).isDirectory()) return unpacked;
    } catch {
      // fall through
    }
  }
  const raw = String(projectRoot || "").trim();
  if (raw) {
    const parent = path.dirname(raw);
    if (fs.existsSync(parent)) return parent;
  }
  return process.cwd();
}
