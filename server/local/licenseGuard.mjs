// Karamax Offline-Capable Ed25519 License Guard & 5-Gate Entitlement Enforcer
// Verifies LicenseToken signed by Karamax_CloudServer (Ed25519), binds to local deviceHash,
// guards against system clock rollback for 7-day offline grace, and enforces HTTP 402 PRO_REQUIRED
// across all 5 commercial output gates.

import crypto from "crypto";
import {
  detectUsedProFeatures,
  getGateDisplayLabel,
  isProPlanActive
} from "../../shared/entitlementPolicy.mjs";

function b64uDecode(str) {
  const s = String(str || "");
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return Buffer.from(b64, "base64");
}

export function verifyEd25519SignedToken(token, publicKeyPem) {
  if (!token || typeof token !== "string") {
    return { valid: false, reason: "NO_TOKEN" };
  }
  if (!publicKeyPem || typeof publicKeyPem !== "string") {
    return { valid: false, reason: "NO_PUBLIC_KEY" };
  }
  try {
    const parts = token.trim().split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { valid: false, reason: "MALFORMED_TOKEN" };
    }
    const [encoded, sigB64] = parts;
    const pubKey = crypto.createPublicKey(publicKeyPem);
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

export function createLicenseGuard({ accountStore }) {
  function isDevBypassEnabled() {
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

    const token = accountStore.getLicenseToken();
    const pubKeyPem = accountStore.getEd25519PublicKeyPem();
    if (!token) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "NO_LICENSE_TOKEN",
        clockTampered: false,
        offlineDaysLeft: 0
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
    if (p.ver !== 1 || p.typ !== "kmx_license") {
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

    const nowSec = Math.floor(nowMs / 1000);
    const offlineValidUntil = Number(p.offlineValidUntil || 0);
    if (!Number.isFinite(offlineValidUntil) || nowSec > offlineValidUntil) {
      return {
        valid: false,
        isPro: false,
        plan: "free",
        reason: "OFFLINE_GRACE_EXPIRED",
        email: p.email || null,
        planExpiresAt: p.planExpiresAt || null,
        offlineValidUntil,
        clockTampered: false,
        offlineDaysLeft: 0
      };
    }

    const proActive = isProPlanActive(p.plan, p.planExpiresAt, nowMs);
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
      reason: proActive ? "OK" : "FREE_PLAN",
      clockTampered: false
    };
  }

  function verifyAiReceipt(receiptToken) {
    const pubKeyPem = accountStore.getEd25519PublicKeyPem();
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

    // Merge recorded backend AI Sync usage so frozen renderer payloads still detect AI Sync accurately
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

    const report = detectUsedProFeatures({
      project: effectiveProject,
      subtitleStyle,
      exportConfig,
      action,
      allowFreeWatermark
    });

    const allowed = !report.requiresPro;
    return {
      allowed,
      isPro: false,
      plan: "free",
      action,
      gateLabel: getGateDisplayLabel(action),
      requiresPro: report.requiresPro,
      canStripToFreeExport: report.canStripToFreeExport,
      forceWatermark: action === "export_video" && allowed,
      features: report.features,
      statusCode: allowed ? 200 : 402,
      code: allowed ? "OK" : "PRO_REQUIRED",
      license
    };
  }

  function enforceOutputGate(res, evaluation) {
    if (evaluation.allowed) return true;
    const names = (evaluation.features || []).map((f) => f.label).join(", ");
    const msg = evaluation.license?.clockTampered
      ? "Phát hiện đồng hồ hệ thống bị chỉnh lùi. Vui lòng đồng bộ lại giờ Windows và làm mới bản quyền."
      : `Tính năng yêu cầu gói Karamax Pro (${evaluation.gateLabel}): ${names || "Gói Pro"}.`;
    res.status(402).json({
      ok: false,
      success: false,
      code: "PRO_REQUIRED",
      action: evaluation.action,
      gateLabel: evaluation.gateLabel,
      requiresPro: true,
      canStripToFreeExport: Boolean(evaluation.canStripToFreeExport),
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
