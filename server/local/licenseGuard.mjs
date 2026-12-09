// Karamax Offline-Capable Ed25519 License Guard, Pinned Commercial Trust & Unpacked Integrity Verifier (v1.5.0)
// Compiled into V8 bytecode (licenseGuard.jsc) in `--target=client-commercial` with:
//   - __KARAMAX_COMMERCIAL__ = true (dead-code eliminates developer environment bypasses)
//   - __KARAMAX_PINNED_PUBKEY__ = official Ed25519 public key PEM (blocks fake local/hosts license servers)
//   - Signed resources/integrity.json verification for all unpacked files (python_worker, nle_bridge, public).

import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  FREE_AI_DAILY_LIMIT,
  FREE_CLEAN_EXPORT_DAILY_LIMIT,
  FREE_HARD_EXPORT_DAILY_LIMIT,
  FREE_TRIAL_DAYS,
  PRO_FEATURES,
  detectUsedProFeatures,
  getFreeTrialStatus,
  getGateDisplayLabel,
  isProPlanActive
} from "../../shared/entitlementPolicy.mjs";

const IS_COMMERCIAL = typeof __KARAMAX_COMMERCIAL__ !== "undefined" && Boolean(__KARAMAX_COMMERCIAL__);
const PINNED_PUBKEY_PEM = typeof __KARAMAX_PINNED_PUBKEY__ === "string" ? __KARAMAX_PINNED_PUBKEY__.trim() : "";
const PINNED_ALLOWED_ORIGINS = typeof __KARAMAX_ALLOWED_API_ORIGINS__ === "string" && __KARAMAX_ALLOWED_API_ORIGINS__
  ? __KARAMAX_ALLOWED_API_ORIGINS__.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
  : [];

function b64uDecode(str) {
  const s = String(str || "");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b64, "base64");
}

export function isAllowedCommercialApiUrl(rawUrl) {
  const clean = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return false;
  if (!IS_COMMERCIAL) return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(clean);
  try {
    const u = new URL(clean);
    const origin = u.origin.toLowerCase();
    const host = u.hostname.toLowerCase();
    if (PINNED_ALLOWED_ORIGINS.includes(origin)) return true;
    if (u.protocol === "https:" && (host === "karamax.vn" || host.endsWith(".karamax.vn"))) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function verifyEd25519SignedToken(token, publicKeyPem) {
  const effectiveKeyPem = IS_COMMERCIAL && PINNED_PUBKEY_PEM ? PINNED_PUBKEY_PEM : publicKeyPem;
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "NO_TOKEN" };
  }
  if (!effectiveKeyPem || typeof effectiveKeyPem !== "string") {
    return { valid: false, reason: "NO_PUBLIC_KEY" };
  }
  try {
    const parts = token.trim().split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { valid: false, reason: "MALFORMED_TOKEN" };
    }
    const [encoded, sigB64] = parts;
    const pubKey = crypto.createPublicKey(effectiveKeyPem);
    const sigBuf = b64uDecode(sigB64);
    const canonicalSig = sigBuf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    if (sigBuf.length !== 64 || canonicalSig !== sigB64) {
      return { valid: false, reason: "INVALID_SIGNATURE" };
    }
    const ok = crypto.verify(null, Buffer.from(encoded, "utf8"), pubKey, sigBuf);
    if (!ok) {
      return { valid: false, reason: "INVALID_SIGNATURE" };
    }
    const payload = JSON.parse(b64uDecode(encoded).toString("utf8"));
    return { valid: true, payload };
  } catch {
    return { valid: false, reason: "VERIFY_ERROR" };
  }
}

export function verifyUnpackedIntegrity(resourcesDir, publicKeyPem = "") {
  try {
    const intPath = path.join(resourcesDir, "integrity.json");
    const unpackedDir = path.join(resourcesDir, "app.asar.unpacked");
    if (!fs.existsSync(intPath)) {
      return { valid: false, reason: "MISSING_INTEGRITY_FILE" };
    }
    const wrapper = JSON.parse(fs.readFileSync(intPath, "utf8"));
    const verified = verifyEd25519SignedToken(wrapper?.signedIntegrity, publicKeyPem);
    if (!verified.valid || verified.payload?.typ !== "kmx_unpacked_integrity") {
      return { valid: false, reason: verified.reason || "INVALID_INTEGRITY_SIGNATURE" };
    }
    const expectedFiles = verified.payload.files || {};
    for (const [relPosix, expectedSha] of Object.entries(expectedFiles)) {
      const full = path.resolve(unpackedDir, ...relPosix.split("/"));
      if (!full.startsWith(path.resolve(unpackedDir) + path.sep) || !fs.existsSync(full)) {
        return { valid: false, reason: `MISSING_UNPACKED_FILE:${relPosix}` };
      }
      const actualSha = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
      if (actualSha !== expectedSha) {
        return { valid: false, reason: `TAMPERED_UNPACKED_FILE:${relPosix}` };
      }
    }
    const pyDir = path.join(unpackedDir, "python_worker");
    if (fs.existsSync(pyDir)) {
      for (const ent of fs.readdirSync(pyDir, { withFileTypes: true })) {
        if (ent.isFile() && /\.py$/i.test(ent.name)) {
          const key = `python_worker/${ent.name}`;
          if (!Object.prototype.hasOwnProperty.call(expectedFiles, key)) {
            return { valid: false, reason: `UNAUTHORIZED_PYTHON_FILE:${key}` };
          }
        }
      }
    }
    return { valid: true, fileCount: Object.keys(expectedFiles).length };
  } catch {
    return { valid: false, reason: "INTEGRITY_CHECK_ERROR" };
  }
}

export function createLicenseGuard({ accountStore }) {
  function isDevBypassEnabled() {
    if (typeof __KARAMAX_COMMERCIAL__ !== "undefined" && __KARAMAX_COMMERCIAL__) {
      return false;
    }
    return process.env.KARASTUDIO_DEV_BYPASS_PRO === "1";
  }

  function verifyLocalLicense(nowMs = Date.now()) {
    const clock = accountStore.checkAndAdvanceClock(nowMs);
    if (clock.tampered) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "CLOCK_ROLLBACK_DETECTED",
        clockTampered: true,
        driftMs: clock.driftMs,
        offlineDaysLeft: 0
      };
    }

    const storedUser = typeof accountStore.getUser === "function" ? accountStore.getUser() : null;
    const storedTrial = storedUser
      ? getFreeTrialStatus({
          createdAt: storedUser.createdAt || storedUser.created_at || null,
          freeTrialExpiresAt: storedUser.freeTrialExpiresAt || null,
          freeTrialDays: storedUser.freeTrialDays ?? FREE_TRIAL_DAYS,
          nowMs
        })
      : null;

    const token = accountStore.getLicenseToken();
    const pubKeyPem = IS_COMMERCIAL && PINNED_PUBKEY_PEM
      ? PINNED_PUBKEY_PEM
      : accountStore.getEd25519PublicKeyPem();
    if (!token) {
      const trialExpired = Boolean(storedTrial?.freeTrialExpired);
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: trialExpired ? "FREE_TRIAL_EXPIRED" : "NO_LICENSE_TOKEN",
        clockTampered: false,
        offlineDaysLeft: 0,
        freeTrialDays: storedTrial?.freeTrialDays ?? FREE_TRIAL_DAYS,
        freeTrialExpiresAt: storedTrial?.freeTrialExpiresAt ?? null,
        freeTrialDaysLeft: storedTrial?.freeTrialDaysLeft ?? FREE_TRIAL_DAYS,
        freeTrialExpired: trialExpired,
        freeAiDailyLimit: storedUser?.freeAiDailyLimit ?? FREE_AI_DAILY_LIMIT
      };
    }

    const res = verifyEd25519SignedToken(token, pubKeyPem);
    if (!res.valid || !res.payload) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: res.reason || "INVALID_SIGNATURE",
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }

    const p = res.payload;
    if ((p.ver !== 1 && p.ver !== 2) || p.typ !== "kmx_license") {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "INVALID_TOKEN_TYPE",
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }

    const expectedDevice = accountStore.getDeviceHash();
    if (!p.deviceHash || String(p.deviceHash) !== String(expectedDevice)) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "DEVICE_MISMATCH",
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }

    const proActive = isProPlanActive(p.plan, p.planExpiresAt, nowMs);
    const trial = proActive
      ? { freeTrialDays: null, freeTrialExpiresAt: null, freeTrialDaysLeft: null, freeTrialExpired: false }
      : getFreeTrialStatus({
          createdAt: p.createdAt || storedUser?.createdAt || storedUser?.created_at || null,
          freeTrialExpiresAt: p.freeTrialExpiresAt || storedUser?.freeTrialExpiresAt || null,
          freeTrialDays: p.freeTrialDays ?? storedUser?.freeTrialDays ?? FREE_TRIAL_DAYS,
          nowMs
        });
    const effectiveDailyLimit = proActive
      ? null
      : (p.freeAiDailyLimit ?? storedUser?.freeAiDailyLimit ?? FREE_AI_DAILY_LIMIT);

    const nowSec = Math.floor(nowMs / 1000);
    const offlineValidUntil = Number(p.offlineValidUntil || 0);
    if (!Number.isFinite(offlineValidUntil) || nowSec > offlineValidUntil) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: !proActive && trial.freeTrialExpired ? "FREE_TRIAL_EXPIRED" : "OFFLINE_GRACE_EXPIRED",
        email: p.email || null,
        planExpiresAt: p.planExpiresAt || null,
        offlineValidUntil,
        clockTampered: false,
        offlineDaysLeft: 0,
        freeTrialDays: trial.freeTrialDays,
        freeTrialExpiresAt: trial.freeTrialExpiresAt,
        freeTrialDaysLeft: trial.freeTrialDaysLeft,
        freeTrialExpired: trial.freeTrialExpired,
        freeAiDailyLimit: effectiveDailyLimit
      };
    }

    const offlineDaysLeft = Math.max(0, Number(((offlineValidUntil - nowSec) / 86400).toFixed(1)));
    return {
      valid: true,
      isPro: proActive,
      plan: proActive ? String(p.plan).toLowerCase() : "free",
      email: p.email || null,
      sub: p.sub || null,
      planExpiresAt: p.planExpiresAt || null,
      offlineValidUntil,
      offlineDaysLeft,
      freeTrialDays: trial.freeTrialDays,
      freeTrialExpiresAt: trial.freeTrialExpiresAt,
      freeTrialDaysLeft: trial.freeTrialDaysLeft,
      freeTrialExpired: trial.freeTrialExpired,
      freeAiDailyLimit: effectiveDailyLimit,
      reason: proActive ? "OK" : trial.freeTrialExpired ? "FREE_TRIAL_EXPIRED" : "FREE_PLAN",
      clockTampered: false
    };
  }

  function verifyAiReceipt(receiptToken) {
    const pubKeyPem = IS_COMMERCIAL && PINNED_PUBKEY_PEM
      ? PINNED_PUBKEY_PEM
      : accountStore.getEd25519PublicKeyPem();
    const res = verifyEd25519SignedToken(receiptToken, pubKeyPem);
    if (!res.valid || res.payload?.typ !== "kmx_ai_receipt") {
      return { valid: false, reason: res.reason || "INVALID_AI_RECEIPT" };
    }
    return { valid: true, payload: res.payload };
  }

  function evaluateOutputGate({
    action = "export_video",
    project = {},
    subtitleStyle = null,
    exportConfig = {},
    allowFreeWatermark = false,
    mediaKeys = null,
    nowMs = Date.now()
  } = {}) {
    if (isDevBypassEnabled()) {
      return {
        allowed: true,
        isPro: true,
        plan: "pro",
        action,
        gateLabel: getGateDisplayLabel(action),
        requiresPro: false,
        canStripToFreeExport: false,
        forceWatermark: false,
        features: [],
        statusCode: 200,
        code: "OK",
        license: { valid: true, isPro: true, plan: "pro", reason: "DEV_BYPASS" }
      };
    }

    const license = verifyLocalLicense(nowMs);
    if (license.isPro) {
      return {
        allowed: true,
        isPro: true,
        plan: license.plan,
        action,
        gateLabel: getGateDisplayLabel(action),
        requiresPro: false,
        canStripToFreeExport: false,
        forceWatermark: false,
        features: [],
        statusCode: 200,
        code: "OK",
        license
      };
    }

    if (license.freeTrialExpired) {
      return {
        allowed: false,
        isPro: false,
        plan: "free",
        action,
        gateLabel: getGateDisplayLabel(action),
        requiresPro: true,
        canStripToFreeExport: false,
        forceWatermark: false,
        freeTrialExpired: true,
        freeTrialDays: license.freeTrialDays || FREE_TRIAL_DAYS,
        features: [PRO_FEATURES.free_trial_expired],
        statusCode: 402,
        code: "PRO_REQUIRED",
        license
      };
    }

    const lookupKeys = mediaKeys || {
      projectId: project?.id || "",
      vocalsPath: project?.vocalsPath || project?.currentVideo?.vocalsPath || "",
      videoPath: project?.videoPath || project?.currentVideo?.filePath || "",
      songTitle: project?.songTitle || project?.name || ""
    };
    const recordedAi = accountStore.findAiUsage(lookupKeys);
    const mergedProMeta = {
      ...(project?.proMeta || {}),
      ...(recordedAi ? { usedAiSync: true, aiReceipt: recordedAi.aiReceipt || project?.proMeta?.aiReceipt || "local_ai" } : {})
    };
    const effectiveProject = {
      ...(project || {}),
      proMeta: mergedProMeta
    };

    const storedUser = accountStore.getUser() || {};
    const freeExportsUsedToday = typeof accountStore.getFreeExportsUsedToday === "function"
      ? accountStore.getFreeExportsUsedToday(nowMs)
      : Math.max(0, Number(storedUser.freeExportsUsedToday) || 0);
    const freeCleanLimit = Number(storedUser.freeCleanExportDailyLimit ?? FREE_CLEAN_EXPORT_DAILY_LIMIT);
    const freeHardLimit = Number(storedUser.freeHardExportDailyLimit ?? FREE_HARD_EXPORT_DAILY_LIMIT);

    const report = detectUsedProFeatures({
      project: effectiveProject,
      subtitleStyle,
      exportConfig,
      action,
      allowFreeWatermark,
      freeExportsUsedToday,
      freeCleanLimit,
      freeHardLimit
    });

    const allowed = !report.requiresPro;
    const isHardLimit = Boolean(report.hardDailyLimitReached);
    return {
      allowed,
      isPro: false,
      plan: "free",
      action,
      gateLabel: getGateDisplayLabel(action),
      requiresPro: report.requiresPro,
      canStripToFreeExport: report.canStripToFreeExport,
      watermarkRequired: Boolean(report.watermarkRequired),
      hardDailyLimitReached: isHardLimit,
      freeExportsUsedToday,
      freeCleanExportDailyLimit: freeCleanLimit,
      freeHardExportDailyLimit: freeHardLimit,
      forceWatermark: action === "export_video" && allowed && Boolean(report.watermarkRequired || exportConfig?.forceKaramaxFreeWatermark),
      features: report.features,
      statusCode: allowed ? 200 : isHardLimit ? 429 : 402,
      code: allowed ? "OK" : isHardLimit ? "FREE_DAILY_EXPORT_LIMIT_REACHED" : "PRO_REQUIRED",
      license
    };
  }

  function enforceOutputGate(res, evaluation) {
    if (evaluation.allowed) return true;
    const names = (evaluation.features || []).map((f) => f.label).join(", ");
    const trialDays = evaluation.freeTrialDays || evaluation.license?.freeTrialDays || FREE_TRIAL_DAYS;
    const hardLimit = evaluation.freeHardExportDailyLimit ?? FREE_HARD_EXPORT_DAILY_LIMIT;
    const cleanLimit = evaluation.freeCleanExportDailyLimit ?? FREE_CLEAN_EXPORT_DAILY_LIMIT;
    const msg = evaluation.license?.clockTampered
      ? "Phát hiện đồng hồ hệ thống bị chỉnh lùi. Vui lòng đồng bộ lại giờ Windows và làm mới bản quyền."
      : evaluation.freeTrialExpired
        ? `Tài khoản Miễn phí đã hết hạn dùng thử ${trialDays} ngày. Vui lòng nâng cấp Karamax Pro để tiếp tục xuất video và sử dụng đầy đủ tính năng.`
        : evaluation.hardDailyLimitReached
          ? `Tài khoản Miễn phí đã đạt giới hạn cứng ${hardLimit} bài/ngày (${cleanLimit} bài không hình mờ + ${Math.max(0, hardLimit - cleanLimit)} bài có hình mờ). Vui lòng quay lại ngày mai hoặc nâng cấp Karamax Pro không giới hạn.`
          : `Tính năng yêu cầu gói Karamax Pro (${evaluation.gateLabel}): ${names || "Gói Pro"}.`;
    res.status(evaluation.statusCode || 402).json({
      ok: false,
      success: false,
      code: evaluation.code || "PRO_REQUIRED",
      action: evaluation.action,
      gateLabel: evaluation.gateLabel,
      requiresPro: true,
      canStripToFreeExport: Boolean(evaluation.canStripToFreeExport),
      freeTrialExpired: Boolean(evaluation.freeTrialExpired),
      hardDailyLimitReached: Boolean(evaluation.hardDailyLimitReached),
      watermarkRequired: Boolean(evaluation.watermarkRequired),
      freeExportsUsedToday: evaluation.freeExportsUsedToday ?? 0,
      freeCleanExportDailyLimit: cleanLimit,
      freeHardExportDailyLimit: hardLimit,
      features: evaluation.features || [],
      licenseReason: evaluation.license?.reason || "FREE_PLAN",
      clockTampered: Boolean(evaluation.license?.clockTampered),
      error: msg,
      message: msg
    });
    return false;
  }

  return {
    verifyLocalLicense,
    verifyAiReceipt,
    evaluateOutputGate,
    enforceOutputGate
  };
}
