// Ed25519 Commercial Key Pinning & Unpacked Resource Integrity Signer (Phase 8 / v1.5.0)

import crypto from "crypto";
import fs from "fs";
import path from "path";

function b64uEncode(bufOrStr) {
  const buf = Buffer.isBuffer(bufOrStr) ? bufOrStr : Buffer.from(String(bufOrStr), "utf8");
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function walkFilesPosix(rootDir, baseDir = rootDir, out = []) {
  if (!fs.existsSync(rootDir)) return out;
  for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, ent.name);
    if (ent.isDirectory()) walkFilesPosix(full, baseDir, out);
    else if (ent.isFile()) out.push(path.relative(baseDir, full).replace(/\\/g, "/"));
  }
  return out;
}

function readEnvVarFromFile(envPath, keyName) {
  if (!envPath || !fs.existsSync(envPath)) return "";
  const txt = fs.readFileSync(envPath, "utf8");
  const rx = new RegExp(`^${keyName}=(.+)$`, "m");
  const m = txt.match(rx);
  if (!m) return "";
  return m[1].trim().replace(/^["']|["']$/g, "").replace(/\\n/g, "\n").trim();
}

export function resolveCommercialSigningMaterial({ args = [], defaultCloudEnvPath = "" } = {}) {
  const keyArg = args.find((a) => a.startsWith("--ed25519-key="));
  const urlArg = args.find((a) => a.startsWith("--cloud-url="));

  let privateKeyPem = "";
  if (keyArg) {
    const kp = path.resolve(keyArg.slice("--ed25519-key=".length));
    if (fs.existsSync(kp)) privateKeyPem = fs.readFileSync(kp, "utf8").trim();
  }
  if (!privateKeyPem && process.env.ED25519_PRIVATE_KEY_PEM) {
    privateKeyPem = process.env.ED25519_PRIVATE_KEY_PEM.replace(/\\n/g, "\n").trim();
  }
  if (!privateKeyPem && defaultCloudEnvPath) {
    privateKeyPem = readEnvVarFromFile(defaultCloudEnvPath, "ED25519_PRIVATE_KEY_PEM");
  }

  let keySource = "cloud_env";
  let privObj;
  if (privateKeyPem) {
    privObj = crypto.createPrivateKey(privateKeyPem);
  } else {
    keySource = "ephemeral_ci";
    const pair = crypto.generateKeyPairSync("ed25519");
    privObj = pair.privateKey;
    privateKeyPem = privObj.export({ type: "pkcs8", format: "pem" }).toString("utf8");
  }
  const publicKeyPem = crypto.createPublicKey(privObj).export({ type: "spki", format: "pem" }).toString("utf8").trim();

  const PRODUCTION_FALLBACK_URL = "https://api.karamax.vn";
  const LEGACY_VPS_URL = "https://161-248-146-167.sslip.io";
  const isLoopbackUrl = (u) => /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(u || "").trim());

  const envPubUrlRaw = readEnvVarFromFile(defaultCloudEnvPath, "PUBLIC_BASE_URL");
  const safeEnvPubUrl = envPubUrlRaw && !isLoopbackUrl(envPubUrlRaw) ? envPubUrlRaw : "";
  const explicitUrl = urlArg ? urlArg.slice("--cloud-url=".length).trim() : (process.env.KARAMAX_DEFAULT_API_URL || "").trim();
  const defaultApiUrl = (explicitUrl || safeEnvPubUrl || PRODUCTION_FALLBACK_URL).trim().replace(/\/+$/, "");

  const origins = new Set([PRODUCTION_FALLBACK_URL, LEGACY_VPS_URL]);
  try {
    const parsedOrigin = new URL(defaultApiUrl).origin.toLowerCase();
    if (!isLoopbackUrl(parsedOrigin)) {
      origins.add(parsedOrigin);
    }
  } catch {}
  if (process.env.KARAMAX_ALLOWED_API_ORIGINS) {
    for (const o of process.env.KARAMAX_ALLOWED_API_ORIGINS.split(",")) {
      const cleanO = o.trim().toLowerCase();
      if (cleanO && !isLoopbackUrl(cleanO)) origins.add(cleanO);
    }
  }

  return {
    keySource,
    privateKeyObj: privObj,
    privateKeyPem,
    publicKeyPem,
    defaultApiUrl,
    allowedApiOriginsCsv: [...origins].join(",")
  };
}

export function buildAndSignUnpackedIntegrity({ unpackedDir, version, privateKeyObj }) {
  const relFiles = walkFilesPosix(unpackedDir).sort();
  const filesMap = {};
  for (const rel of relFiles) {
    const full = path.join(unpackedDir, ...rel.split("/"));
    filesMap[rel] = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  }
  const payload = {
    ver: 1,
    typ: "kmx_unpacked_integrity",
    version,
    builtAt: new Date().toISOString(),
    files: filesMap
  };
  const encoded = b64uEncode(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(encoded, "utf8"), privateKeyObj);
  const signedIntegrity = `${encoded}.${b64uEncode(sig)}`;
  return {
    product: "Karamax",
    version,
    fileCount: relFiles.length,
    signedIntegrity
  };
}

export function collectRuntimePackages(nodeModulesRoot, rootPkgNames) {
  const collected = new Set();
  const queue = [...rootPkgNames];

  const enqueueDepsFromPkgJson = (pkgJsonPath) => {
    if (!fs.existsSync(pkgJsonPath)) return;
    try {
      const meta = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
      for (const dep of Object.keys(meta.dependencies || {})) {
        if (!collected.has(dep)) queue.push(dep);
      }
      for (const optDep of Object.keys(meta.optionalDependencies || {})) {
        if (!collected.has(optDep)) queue.push(optDep);
      }
    } catch {}
  };

  const scanNestedNodeModules = (pkgDir) => {
    const nestedRoot = path.join(pkgDir, "node_modules");
    if (!fs.existsSync(nestedRoot)) return;
    for (const ent of fs.readdirSync(nestedRoot, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name === ".bin") continue;
      const full = path.join(nestedRoot, ent.name);
      if (ent.name.startsWith("@")) {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const subDir = path.join(full, sub.name);
          enqueueDepsFromPkgJson(path.join(subDir, "package.json"));
          scanNestedNodeModules(subDir);
        }
      } else {
        enqueueDepsFromPkgJson(path.join(full, "package.json"));
        scanNestedNodeModules(full);
      }
    }
  };

  while (queue.length > 0) {
    const name = queue.shift();
    if (!name || collected.has(name)) continue;
    const pkgDir = path.join(nodeModulesRoot, ...name.split("/"));
    const pkgJsonPath = path.join(pkgDir, "package.json");
    if (!fs.existsSync(pkgJsonPath)) continue;
    collected.add(name);
    enqueueDepsFromPkgJson(pkgJsonPath);
    scanNestedNodeModules(pkgDir);
  }
  return [...collected].sort();
}
