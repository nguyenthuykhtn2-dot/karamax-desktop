import { isVniFont } from "../../shared/vniEncoder.mjs";
import crypto3 from "crypto";
import fs8 from "fs";
import os2 from "os";
import path9 from "path";

var BUNDLED_FAVORITE_FILENAMES = [
  "UVNHongHa_B.ttf",
  "UVN_HongHaHep.ttf",
  "UTM_HelvetIns.ttf",
  "UTM_Alexander_Icon_Pro.ttf",
  "VNI-Meli-Icon.ttf",
  "VNI-Franko-Icon.ttf"
];
var BUNDLED_FAVORITE_SET = new Set(BUNDLED_FAVORITE_FILENAMES.map((f) => f.toLowerCase()));
var FONT_EXT_RE = /\.(ttf|otf|ttc)$/i;
function decodeNameRecord(buf, platformId) {
  if (platformId === 0 || platformId === 3) {
    let out = "";
    for (let i = 0; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode(buf.readUInt16BE(i));
    }
    return out;
  }
  return buf.toString("latin1");
}
function parseSfntAtOffset(fd, fileSize, sfntOffset) {
  if (sfntOffset + 12 > fileSize) return null;
  const header = Buffer.alloc(12);
  fs8.readSync(fd, header, 0, 12, sfntOffset);
  const numTables = header.readUInt16BE(4);
  if (numTables === 0 || numTables > 128) return null;
  const dirBytes = numTables * 16;
  if (sfntOffset + 12 + dirBytes > fileSize) return null;
  const dirBuf = Buffer.alloc(dirBytes);
  fs8.readSync(fd, dirBuf, 0, dirBytes, sfntOffset + 12);
  let nameOffset = 0;
  let nameLength = 0;
  for (let i = 0; i < numTables; i++) {
    const off = i * 16;
    const tag = dirBuf.toString("latin1", off, off + 4);
    if (tag === "name") {
      nameOffset = dirBuf.readUInt32BE(off + 8);
      nameLength = dirBuf.readUInt32BE(off + 12);
      break;
    }
  }
  if (!nameOffset || nameLength < 6 || nameOffset + 6 > fileSize) return null;
  const readLen = Math.min(nameLength, 65536, fileSize - nameOffset);
  const nameBuf = Buffer.alloc(readLen);
  fs8.readSync(fd, nameBuf, 0, readLen, nameOffset);
  const count = nameBuf.readUInt16BE(2);
  const stringStorageOffset = nameBuf.readUInt16BE(4);
  const names = /* @__PURE__ */ new Map();
  for (let i = 0; i < count; i++) {
    const rec = 6 + i * 12;
    if (rec + 12 > readLen) break;
    const platformId = nameBuf.readUInt16BE(rec);
    const langId = nameBuf.readUInt16BE(rec + 4);
    const nameId = nameBuf.readUInt16BE(rec + 6);
    if (nameId !== 1 && nameId !== 2 && nameId !== 16) continue;
    const len = nameBuf.readUInt16BE(rec + 8);
    const strOff = nameBuf.readUInt16BE(rec + 10);
    const absOff = stringStorageOffset + strOff;
    if (len === 0 || absOff + len > readLen) continue;
    const raw = decodeNameRecord(nameBuf.subarray(absOff, absOff + len), platformId).replace(/\0/g, "").trim();
    if (!raw) continue;
    const prio = platformId === 3 && langId === 1033 ? 4 : platformId === 3 ? 3 : platformId === 0 ? 2 : 1;
    const existing = names.get(nameId);
    if (!existing || prio > existing.prio) {
      names.set(nameId, { value: raw, prio });
    }
  }
  const family = (names.get(1)?.value || names.get(16)?.value || "").replace(/\s+/g, " ").trim();
  const subfamily = (names.get(2)?.value || "Regular").replace(/\s+/g, " ").trim();
  if (!family) return null;
  return { family, subfamily };
}
function readFontMetadata(filePath) {
  let fd = null;
  try {
    const stat = fs8.statSync(filePath);
    if (!stat.isFile() || stat.size < 32) return [];
    fd = fs8.openSync(filePath, "r");
    const magicBuf = Buffer.alloc(12);
    fs8.readSync(fd, magicBuf, 0, 12, 0);
    const magic = magicBuf.toString("latin1", 0, 4);
    if (magic === "ttcf") {
      const numFonts = Math.min(8, magicBuf.readUInt32BE(8));
      if (numFonts <= 0 || 12 + numFonts * 4 > stat.size) return [];
      const offsetsBuf = Buffer.alloc(numFonts * 4);
      fs8.readSync(fd, offsetsBuf, 0, numFonts * 4, 12);
      const out = [];
      for (let i = 0; i < numFonts; i++) {
        const subOff = offsetsBuf.readUInt32BE(i * 4);
        const parsed2 = parseSfntAtOffset(fd, stat.size, subOff);
        if (parsed2) out.push(parsed2);
      }
      return out;
    }
    const parsed = parseSfntAtOffset(fd, stat.size, 0);
    return parsed ? [parsed] : [];
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try {
        fs8.closeSync(fd);
      } catch {
      }
    }
  }
}
function makeFontId(absPath) {
  return crypto3.createHash("sha1").update(absPath.toLowerCase()).digest("hex").slice(0, 14);
}
function getSystemFontDirs() {
  if (process.platform === "win32") {
    const dirs = [];
    const winDir = process.env.WINDIR || "C:\\Windows";
    dirs.push(path9.join(winDir, "Fonts"));
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      dirs.push(path9.join(localAppData, "Microsoft", "Windows", "Fonts"));
    }
    return dirs;
  }
  if (process.platform === "darwin") {
    return ["/System/Library/Fonts", "/Library/Fonts", path9.join(os2.homedir(), "Library", "Fonts")];
  }
  return ["/usr/share/fonts", "/usr/local/share/fonts", path9.join(os2.homedir(), ".local", "share", "fonts")];
}
function scoreVariantForPreview(subfamily) {
  const s = subfamily.toLowerCase();
  if (s === "regular" || s === "normal" || s === "book") return 5;
  if (s === "bold") return 4;
  if (s.includes("medium") || s.includes("semibold")) return 3;
  if (s.includes("bold") && s.includes("italic")) return 2;
  return 1;
}
var FontLibraryManager = class {
  projectRoot;
  publicFontsDir;
  cache = null;
  idToPath = /* @__PURE__ */ new Map();
  familyToPaths = /* @__PURE__ */ new Map();
  constructor(projectRoot, userFontsDir) {
    this.projectRoot = projectRoot;
    this.publicFontsDir = path9.join(projectRoot, "public", "fonts");
    this.userFontsDir = userFontsDir || this.publicFontsDir;
    fs8.mkdirSync(this.publicFontsDir, { recursive: true });
    if (this.userFontsDir !== this.publicFontsDir) {
      fs8.mkdirSync(this.userFontsDir, { recursive: true });
    }
  }
  getPublicFontsDir() {
    return this.publicFontsDir;
  }
  invalidate() {
    this.cache = null;
  }
  registerFamilyPath(family, absPath) {
    const key = family.toLowerCase();
    const list = this.familyToPaths.get(key) || [];
    if (!list.includes(absPath)) {
      list.push(absPath);
      this.familyToPaths.set(key, list);
    }
  }
  buildItem(absPath, meta, source) {
    const id = makeFontId(absPath);
    const fileName = path9.basename(absPath);
    const ext = path9.extname(fileName).toLowerCase();
    const subLower = meta.subfamily.toLowerCase();
    this.idToPath.set(id, absPath);
    this.registerFamilyPath(meta.family, absPath);
    return {
      id,
      family: meta.family,
      subfamily: meta.subfamily,
      fileName,
      url: `/api/fonts/file/${id}`,
      loadViaUrl: ext === ".ttf" || ext === ".otf",
      source,
      encoding: isVniFont(meta.family) ? "vni" : "unicode",
      isBold: subLower.includes("bold") || subLower.includes("black") || subLower.includes("heavy"),
      isItalic: subLower.includes("italic") || subLower.includes("oblique")
    };
  }
  getCatalog(forceRefresh = false) {
    if (this.cache && !forceRefresh) return this.cache;
    this.idToPath.clear();
    this.familyToPaths.clear();
    const favoriteFonts = [];
    const customFonts = [];
    const seenFamily = /* @__PURE__ */ new Set();
    for (const favName of BUNDLED_FAVORITE_FILENAMES) {
      const fullPath = path9.join(this.publicFontsDir, favName);
      if (!fs8.existsSync(fullPath)) continue;
      const metas = readFontMetadata(fullPath);
      const primary = metas[0];
      if (!primary) continue;
      const item = this.buildItem(fullPath, primary, "favorite");
      favoriteFonts.push(item);
      seenFamily.add(primary.family.toLowerCase());
    }
    const customDirs = this.userFontsDir && this.userFontsDir !== this.publicFontsDir ? [this.publicFontsDir, this.userFontsDir] : [this.publicFontsDir];
    for (const cDir of customDirs) {
      try {
        const entries = fs8.readdirSync(cDir);
        for (const fileName of entries) {
          if (!FONT_EXT_RE.test(fileName)) continue;
          if (cDir === this.publicFontsDir && BUNDLED_FAVORITE_SET.has(fileName.toLowerCase())) continue;
          const fullPath = path9.join(cDir, fileName);
          const metas = readFontMetadata(fullPath);
          const primary = metas[0];
          if (!primary) continue;
          const item = this.buildItem(fullPath, primary, "custom");
          if (!seenFamily.has(primary.family.toLowerCase())) {
            customFonts.push(item);
            seenFamily.add(primary.family.toLowerCase());
          }
        }
      } catch {
      }
    }
    customFonts.sort((a, b) => a.family.localeCompare(b.family, "vi", { sensitivity: "base" }));
    const systemMap = /* @__PURE__ */ new Map();
    for (const dir of getSystemFontDirs()) {
      if (!fs8.existsSync(dir)) continue;
      let files;
      try {
        files = fs8.readdirSync(dir);
      } catch {
        continue;
      }
      for (const fileName of files) {
        if (!FONT_EXT_RE.test(fileName)) continue;
        const fullPath = path9.join(dir, fileName);
        const metas = readFontMetadata(fullPath);
        for (const meta of metas) {
          const key = meta.family.toLowerCase();
          if (!meta.family || meta.family.startsWith("@")) continue;
          this.registerFamilyPath(meta.family, fullPath);
          if (seenFamily.has(key)) continue;
          const score = scoreVariantForPreview(meta.subfamily) + (fileName.toLowerCase().endsWith(".ttc") ? -2 : 0);
          const existing = systemMap.get(key);
          if (!existing || score > existing.score) {
            systemMap.set(key, { item: this.buildItem(fullPath, meta, "system"), score });
          }
        }
      }
    }
    const systemFonts = Array.from(systemMap.values()).map((entry) => entry.item).sort((a, b) => a.family.localeCompare(b.family, "vi", { sensitivity: "base" }));
    this.cache = {
      favoriteFonts,
      customFonts,
      systemFonts,
      totalCount: favoriteFonts.length + customFonts.length + systemFonts.length
    };
    return this.cache;
  }
  getFontFilePathById(id) {
    if (!this.cache) this.getCatalog();
    return this.idToPath.get(id) || null;
  }
  resolveFontFilesForFamily(family) {
    if (!this.cache) this.getCatalog();
    return this.familyToPaths.get(family.trim().toLowerCase()) || [];
  }
  /**
   * Imports a .ttf / .otf file chosen by the user into public/fonts/ so BOTH live preview
   * and FFmpeg libass (`fontsdir`) can use it permanently.
   */
  importFontFile(sourcePath) {
    if (!sourcePath || !fs8.existsSync(sourcePath)) {
      throw new Error("Kh\xF4ng t\xECm th\u1EA5y file font \u0111\xE3 ch\u1ECDn.");
    }
    const ext = path9.extname(sourcePath).toLowerCase();
    if (ext !== ".ttf" && ext !== ".otf") {
      throw new Error("Ch\u1EC9 h\u1ED7 tr\u1EE3 file font \u0111\u1ECBnh d\u1EA1ng .ttf ho\u1EB7c .otf.");
    }
    const metas = readFontMetadata(sourcePath);
    if (metas.length === 0) {
      throw new Error("File font kh\xF4ng h\u1EE3p l\u1EC7 ho\u1EB7c kh\xF4ng \u0111\u1ECDc \u0111\u01B0\u1EE3c t\xEAn font.");
    }
    const safeBase = path9.basename(sourcePath).replace(/[^a-zA-Z0-9._-]/g, "_");
    const targetFontDir = this.userFontsDir || this.publicFontsDir;
    fs8.mkdirSync(targetFontDir, { recursive: true });
    const destPath = path9.join(targetFontDir, safeBase);
    if (path9.resolve(sourcePath).toLowerCase() !== path9.resolve(destPath).toLowerCase()) {
      fs8.copyFileSync(sourcePath, destPath);
    }
    this.invalidate();
    const catalog = this.getCatalog(true);
    const targetFamily = metas[0].family.toLowerCase();
    const found = catalog.favoriteFonts.find((f) => f.family.toLowerCase() === targetFamily) || catalog.customFonts.find((f) => f.family.toLowerCase() === targetFamily) || this.buildItem(destPath, metas[0], "custom");
    return found;
  }
};

export {
  FontLibraryManager
};
