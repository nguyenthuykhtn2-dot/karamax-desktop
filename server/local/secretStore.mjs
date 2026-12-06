import crypto from "crypto";
import fs from "fs";
import path from "path";

const ENC_PREFIX = "enc:v1:";

function getMasterKeyBuffer() {
  const raw = String(process.env.KARASTUDIO_SECRET_KEY || "").trim();
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

export function hasMasterSecretKey() {
  return getMasterKeyBuffer() !== null;
}

export function isEncryptedSecret(value) {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}

export function encryptSecretValue(plaintext) {
  const str = typeof plaintext === "string" ? plaintext.trim() : "";
  if (!str) return "";
  if (isEncryptedSecret(str)) return str;
  const key = getMasterKeyBuffer();
  if (!key) return str;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(str, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptSecretValue(stored) {
  const str = typeof stored === "string" ? stored.trim() : "";
  if (!str) return "";
  if (!isEncryptedSecret(str)) return str;
  const key = getMasterKeyBuffer();
  if (!key) return "";
  try {
    const parts = str.slice(ENC_PREFIX.length).split(":");
    if (parts.length !== 3) return "";
    const iv = Buffer.from(parts[0], "base64");
    const tag = Buffer.from(parts[1], "base64");
    const ciphertext = Buffer.from(parts[2], "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}

export function writeFileAtomicUtf8(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const clean = typeof content === "string" && content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  fs.writeFileSync(tmpPath, clean, "utf8");
  fs.renameSync(tmpPath, targetPath);
}
