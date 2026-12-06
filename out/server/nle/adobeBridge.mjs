import fs from "fs";
import net from "net";
import path from "path";
import { spawnSync } from "child_process";

const MEDIACORE_DIR = "C:\\Program Files\\Adobe\\Common\\Plug-ins\\7.0\\MediaCore";
const PRM_FILENAME = "KaramaxImporter.prm";
const PIPE_NAME = process.env.KARAMAX_FRAME_PIPE || "\\\\.\\pipe\\KaramaxFrameBridge_v1";

function detectAdobeApps() {
  const adobeDir = "C:\\Program Files\\Adobe";
  const apps = { premiere: [], afterEffects: [], mediaEncoder: [] };
  if (!fs.existsSync(adobeDir)) return apps;
  try {
    for (const ent of fs.readdirSync(adobeDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (/^Adobe Premiere Pro/i.test(ent.name)) apps.premiere.push(ent.name);
      else if (/^Adobe After Effects/i.test(ent.name)) apps.afterEffects.push(ent.name);
      else if (/^Adobe Media Encoder/i.test(ent.name)) apps.mediaEncoder.push(ent.name);
    }
  } catch {
    // ignore
  }
  return apps;
}

function readRegistryInstallDir() {
  try {
    const res = spawnSync("reg", ["query", "HKCU\\Software\\KaramaxStudio", "/v", "InstallDir"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000
    });
    if (res.status === 0 && res.stdout) {
      const m = res.stdout.match(/InstallDir\s+REG_SZ\s+(.+)/i);
      if (m) return m[1].trim();
    }
  } catch {
    // ignore
  }
  return null;
}

function resolveBridgeRoot(projectRoot) {
  const raw = String(projectRoot || "").trim();
  if (/\.asar$/i.test(raw)) {
    return raw.replace(/\.asar$/i, ".asar.unpacked");
  }
  return raw;
}

export function getAdobePluginStatus(projectRoot) {
  const root = resolveBridgeRoot(projectRoot);
  const builtPrmPath = path.join(root, "nle_bridge", "adobe_prm", "build", PRM_FILENAME);
  const installedPrmPath = path.join(MEDIACORE_DIR, PRM_FILENAME);
  const frameServerPath = path.join(root, "nle_bridge", "frame_server", "server.mjs");

  const hasBuiltPrm = fs.existsSync(builtPrmPath);
  const isInstalled = fs.existsSync(installedPrmPath);
  let installedSize = 0;
  let builtSize = 0;
  try {
    if (isInstalled) installedSize = fs.statSync(installedPrmPath).size;
    if (hasBuiltPrm) builtSize = fs.statSync(builtPrmPath).size;
  } catch {
    // ignore
  }

  return {
    ok: true,
    hasBuiltPrm,
    builtPrmPath,
    builtSize,
    isInstalled,
    installedPrmPath,
    installedSize,
    hasFrameServer: fs.existsSync(frameServerPath),
    registryInstallDir: readRegistryInstallDir(),
    adobeApps: detectAdobeApps()
  };
}

export function installAdobePlugin(projectRoot) {
  const root = resolveBridgeRoot(projectRoot);
  const builtPrmPath = path.join(root, "nle_bridge", "adobe_prm", "build", PRM_FILENAME);
  if (!fs.existsSync(builtPrmPath)) {
    throw new Error(`Chưa tìm thấy tệp plugin đã biên dịch tại: ${builtPrmPath}`);
  }
  const destPath = path.join(MEDIACORE_DIR, PRM_FILENAME);
  try {
    fs.mkdirSync(MEDIACORE_DIR, { recursive: true });
    fs.copyFileSync(builtPrmPath, destPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/EBUSY|EPERM|EACCES/i.test(msg)) {
      throw new Error(
        "Không thể ghi đè KaramaxImporter.prm (hãy đóng Adobe Premiere Pro / After Effects trước hoặc chạy Karamax Studio với quyền Administrator)."
      );
    }
    throw err;
  }

  // Register InstallDir & NodeExe in HKCU\Software\KaramaxStudio so .prm auto-spawns Frame Server even when Karamax is closed
  const nodeExe = process.execPath.toLowerCase().endsWith("node.exe")
    ? process.execPath
    : fs.existsSync("C:\\Program Files\\nodejs\\node.exe")
      ? "C:\\Program Files\\nodejs\\node.exe"
      : "node.exe";
  spawnSync("reg", ["add", "HKCU\\Software\\KaramaxStudio", "/v", "InstallDir", "/t", "REG_SZ", "/d", root, "/f"], {
    windowsHide: true,
    timeout: 3000
  });
  spawnSync("reg", ["add", "HKCU\\Software\\KaramaxStudio", "/v", "NodeExe", "/t", "REG_SZ", "/d", nodeExe, "/f"], {
    windowsHide: true,
    timeout: 3000
  });

  return {
    success: true,
    installedPrmPath: destPath,
    installDir: root,
    nodeExe,
    adobeApps: detectAdobeApps()
  };
}

/**
 * Best-effort fire-and-forget cache invalidation over the Named Pipe whenever a `.kmx`
 * file is re-saved from Karamax Studio, triggering immediate live refresh in Premiere/AE.
 */
export function notifyFrameServerInvalidate(kmxPath) {
  if (!kmxPath) return;
  try {
    const pathBuf = Buffer.from(String(kmxPath), "utf8");
    const req = Buffer.allocUnsafe(36 + pathBuf.length);
    req.writeUInt32LE(0x51524d4b, 0); // 'KMRQ'
    req.writeUInt32LE(3, 4);          // CMD_INVALIDATE
    req.writeUInt32LE(0, 8);
    req.writeUInt32LE(0, 12);
    req.writeDoubleLE(0, 16);
    req.writeBigUInt64LE(0n, 24);
    req.writeUInt32LE(pathBuf.length, 32);
    pathBuf.copy(req, 36);

    const sock = net.createConnection(PIPE_NAME, () => {
      sock.write(req);
      setTimeout(() => sock.end(), 150);
    });
    sock.setTimeout(600, () => sock.destroy());
    sock.on("error", () => {});
  } catch {
    // Frame server not currently running — harmless
  }
}
