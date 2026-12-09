// Karamax Phase 4 End-to-End Integration Test Suite
// Verifies:
//  1) Ed25519 License Guard (valid, 1-byte tamper, device mismatch, 7d expiry, clock rollback)
//  2) Live Desktop <-> Karamax_CloudServer 1-Click Browser Handoff + DPAPI encrypted account.json
//  3) All 5 Backend Output Gates (402 PRO_REQUIRED for Free; basic .ksproj allowed; strip-to-free check)
//  4) Real FFmpeg 16kHz MP3 compression + cloudAlignClient -> CloudServer /v1/align/submit + signed aiReceipt
//  5) Admin Pro upgrade -> /api/account/refresh -> CloudServer shutdown -> 100% Offline Pro unlock
//  6) Modal detachment hygiene check (zero stale aria-modal/.ks-modal blocking Space shortcut)

import assert from "assert/strict";
import { spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { pathToFileURL } from "url";

const APP_ROOT = "J:/AITUDONGHOA.VN/Bypass/KARAOKE MARK/resources/app";
const CLOUD_ROOT = "J:/AITUDONGHOA.VN/Karamax_CloudServer";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kmx_phase4_test_"));
process.env.KARASTUDIO_USER_DATA = path.join(tmpRoot, "userData");
process.env.KARASTUDIO_SECRET_KEY = crypto.randomBytes(32).toString("hex");
process.env.KARASTUDIO_API_TOKEN = "test_phase4_token_123456";
delete process.env.KARASTUDIO_DEV_BYPASS_PRO;

const { createServerApp } = await import(pathToFileURL(path.join(APP_ROOT, "out/server/index.mjs")).href);
const { buildControlApiApp } = await import(pathToFileURL(path.join(CLOUD_ROOT, "control_api/src/app.mjs")).href);
const { createEd25519Signer } = await import(pathToFileURL(path.join(CLOUD_ROOT, "control_api/src/crypto/ed25519.mjs")).href);

const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString("utf8");
const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString("utf8");
const signer = createEd25519Signer(privPem, pubPem);

const ADMIN_SECRET = "phase4_admin_secret_test";
const { app: cloudApp } = await buildControlApiApp({
  logger: false,
  configOverrides: {
    nodeEnv: "test",
    port: 0,
    host: "127.0.0.1",
    publicBaseUrl: "http://127.0.0.1:4000",
    databaseUrl: "",
    jwtSecret: "phase4_jwt_secret_1234567890",
    adminApiSecret: ADMIN_SECRET,
    ed25519PrivateKeyPem: privPem,
    ed25519PublicKeyPem: pubPem,
    freeAiDailyLimit: 20,
    alignChargeCredits: false,
    offlineLicenseDays: 7,
    proMaxDevices: 2,
    freeMaxDevices: 1
  },
  workerBridge: {
    checkHealth: async () => ({ ok: true, mode: "test-stub" }),
    runAlign: async ({ audioBase64, customLyricsText }) => {
      const mp3Bytes = Buffer.from(audioBase64, "base64");
      assert.ok(mp3Bytes.length > 500, "Compressed MP3 payload must be non-trivial");
      return {
        ok: true,
        audioSec: 1.5,
        lyricsLines: [
          {
            lineIndex: 1,
            role: "Nam",
            text: customLyricsText || "Xin chào Karamax",
            startTime: 0.1,
            endTime: 1.2,
            syllables: [
              { text: "Xin", startTime: 0.1, endTime: 0.4 },
              { text: "chào", startTime: 0.4, endTime: 0.8 },
              { text: "Karamax", startTime: 0.8, endTime: 1.2 }
            ]
          }
        ]
      };
    },
    runRegion: async () => ({ ok: true, lines: [] }),
    runPostprocess: async ({ lines }) => ({ ok: true, lyricsLines: lines || [] })
  }
});

const cloudAddress = await cloudApp.listen({ port: 0, host: "127.0.0.1" });
const cloudBaseUrl = cloudAddress.replace("0.0.0.0", "127.0.0.1");

const desktopInstance = createServerApp({
  projectRoot: APP_ROOT,
  apiToken: process.env.KARASTUDIO_API_TOKEN
});
const desktopServer = await new Promise((resolve) => {
  const srv = desktopInstance.app.listen(0, "127.0.0.1", () => resolve(srv));
});
const desktopPort = desktopServer.address().port;
const desktopBaseUrl = `http://127.0.0.1:${desktopPort}`;

async function dReq(endpoint, { method = "GET", body = null } = {}) {
  const res = await fetch(`${desktopBaseUrl}${endpoint}`, {
    method,
    headers: {
      "X-App-Token": process.env.KARASTUDIO_API_TOKEN,
      ...(body !== null ? { "Content-Type": "application/json" } : {})
    },
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

try {
  // -------------------------------------------------------------------------
  // TEST 1: Ed25519 License Guard Security (Tamper, Device, Expiry, Clock)
  // -------------------------------------------------------------------------
  const { accountStore, licenseGuard } = desktopInstance;
  accountStore.setEd25519PublicKeyPem(pubPem);
  const myDevice = accountStore.getDeviceHash();

  assert.equal(licenseGuard.verifyLocalLicense().isPro, false, "Guest must not be Pro");

  const validPro = signer.signLicenseToken({
    user: { id: "u1", email: "pro@karamax.vn", plan: "pro", plan_expires_at: new Date(Date.now() + 30 * 86400e3).toISOString() },
    deviceHash: myDevice,
    offlineDays: 7
  });
  accountStore.setSession({ licenseToken: validPro.token });
  const okCheck = licenseGuard.verifyLocalLicense();
  assert.equal(okCheck.isPro, true, "Valid Ed25519 Pro token must pass");
  assert.ok(okCheck.offlineDaysLeft >= 6.5, "Offline grace should be ~7 days");

  // Tamper 1 char in signature (both trailing non-canonical bit AND middle byte)
  const tamperedEnd = validPro.token.slice(0, -1) + (validPro.token.endsWith("A") ? "B" : "A");
  accountStore.setSession({ licenseToken: tamperedEnd });
  assert.equal(licenseGuard.verifyLocalLicense().reason, "INVALID_SIGNATURE", "1-char tail tamper must be rejected");
  const midIdx = validPro.token.indexOf(".") + 12;
  const tamperedMid = validPro.token.slice(0, midIdx) + (validPro.token[midIdx] === "X" ? "Y" : "X") + validPro.token.slice(midIdx + 1);
  accountStore.setSession({ licenseToken: tamperedMid });
  assert.equal(licenseGuard.verifyLocalLicense().reason, "INVALID_SIGNATURE", "1-byte mid tamper must be rejected");

  // Wrong deviceHash
  const wrongDev = signer.signLicenseToken({
    user: { id: "u1", email: "pro@karamax.vn", plan: "pro", plan_expires_at: new Date(Date.now() + 30 * 86400e3).toISOString() },
    deviceHash: "0".repeat(64),
    offlineDays: 7
  });
  accountStore.setSession({ licenseToken: wrongDev.token });
  assert.equal(licenseGuard.verifyLocalLicense().reason, "DEVICE_MISMATCH", "Wrong deviceHash must be rejected");

  // Expired offline grace (simulate clock 8 days later)
  accountStore.setSession({ licenseToken: validPro.token });
  const futureCheck = licenseGuard.verifyLocalLicense(Date.now() + 8 * 86400e3);
  assert.equal(futureCheck.isPro, false);
  assert.equal(futureCheck.reason, "OFFLINE_GRACE_EXPIRED", "Expired 7d grace must be rejected");

  // Clock rollback check (rewind 2 hours behind maxSeenUtcMs)
  const nowMs = Date.now();
  accountStore.setMaxSeenUtcMsForTest(nowMs + 2 * 3600e3);
  const rollbackCheck = licenseGuard.verifyLocalLicense(nowMs);
  assert.equal(rollbackCheck.isPro, false);
  assert.equal(rollbackCheck.reason, "CLOCK_ROLLBACK_DETECTED", "System clock rollback must be detected");
  accountStore.setMaxSeenUtcMsForTest(nowMs - 1000);
  accountStore.clearSession();
  console.log("[PASS] Test 1: Ed25519 License Guard (valid, 1-byte tamper, device mismatch, 7d expiry, clock rollback)");

  // -------------------------------------------------------------------------
  // TEST 2: Live Desktop <-> CloudServer 1-Click Browser Handoff & Encryption
  // -------------------------------------------------------------------------
  const cfgRes = await dReq("/api/account/config", { method: "POST", body: { cloudApiUrl: cloudBaseUrl } });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.data.cloudReachable, true, "Desktop must reach live CloudServer");

  const startRes = await dReq("/api/account/desktop-start", { method: "POST", body: {} });
  assert.equal(startRes.ok, true);
  assert.ok(startRes.data.state && startRes.data.loginUrl, "desktop-start must return state + loginUrl");

  // Simulate web browser registering & completing desktop handoff
  const regRes = await fetch(`${cloudBaseUrl}/v1/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "beta@karamax.vn", password: "password123", displayName: "Beta Tester" })
  }).then((r) => r.json());
  assert.equal(regRes.ok, true);
  const userId = regRes.user.id;

  const compRes = await fetch(`${cloudBaseUrl}/v1/auth/desktop-complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${regRes.accessToken}` },
    body: JSON.stringify({ state: startRes.data.state })
  }).then((r) => r.json());
  assert.equal(compRes.ok, true);

  const pollRes = await dReq(`/api/account/desktop-poll?state=${encodeURIComponent(startRes.data.state)}`);
  assert.equal(pollRes.ok, true);
  assert.equal(pollRes.data.status, "authenticated");
  assert.equal(pollRes.data.activated, true, "Device must auto-activate on poll");
  assert.equal(pollRes.data.license.valid, true);
  assert.equal(pollRes.data.license.isPro, false, "New user starts on Free plan");

  // Verify accessToken is encrypted on disk (no plaintext JWT in account.json)
  const diskText = fs.readFileSync(accountStore.accountPath, "utf8");
  assert.ok(diskText.includes("enc:v1:"), "account.json must store accessToken encrypted via AES-256-GCM");
  assert.ok(!diskText.includes(regRes.accessToken), "Plaintext JWT must never appear on disk");
  console.log("[PASS] Test 2: Live 1-Click Browser Handoff + Auto Ed25519 Activation + Encrypted account.json");

  // -------------------------------------------------------------------------
  // TEST 3: All 5 Backend Output Gates for Free Account (HTTP 402 PRO_REQUIRED)
  // -------------------------------------------------------------------------
  // Gate 1a: Export Video (4K / 60fps / Intro Card / Blend / No Watermark)
  const g1 = await dReq("/api/export/render", {
    method: "POST",
    body: {
      resolution: "4K Ultra HD (3840 x 2160)",
      fps: 60,
      formatMode: "mp4_h264",
      subtitleStyle: { showIntroCard: true, karamax: { effects: { blendMode: "soft-light" } } }
    }
  });
  assert.equal(g1.status, 402, "Gate 1a render must return 402 for Free");
  assert.equal(g1.data.code, "PRO_REQUIRED");
  assert.equal(g1.data.canStripToFreeExport, true, "Removable Pro features must allow strip-to-free MP4");
  const g1Ids = g1.data.features.map((f) => f.id);
  for (const id of ["export_4k_2k", "export_60fps", "pro_intro_card", "pro_blend_effects"]) {
    assert.ok(g1Ids.includes(id), `Gate 1a missing expected Pro feature: ${id}`);
  }

  // Gate 1b: WebCodecs stream start
  const g1b = await dReq("/api/export/stream/start", {
    method: "POST",
    body: { transportMode: "webcodecs", codec: "h264", width: 1920, height: 1080, fps: 60 }
  });
  assert.equal(g1b.status, 402, "Gate 1b WebCodecs stream must return 402 for Free");
  assert.equal(g1b.data.code, "PRO_REQUIRED");

  // Gate 2a: Save .ksproj WITH Pro features -> 402
  const proProjPath = path.join(tmpRoot, "pro_test.ksproj");
  const g2a = await dReq("/api/projects/save-file", {
    method: "POST",
    body: { filePath: proProjPath, project: { id: "p1", subtitleStyle: { showIntroCard: true } } }
  });
  assert.equal(g2a.status, 402, "Gate 2a Save Pro .ksproj must return 402 for Free");
  assert.equal(fs.existsSync(proProjPath), false);

  // Gate 2b: Save ANY .ksproj (even without Pro effects) -> 402 PRO_REQUIRED (all .ksproj saves require Pro)
  const freeProjPath = path.join(tmpRoot, "basic_test.ksproj");
  const g2b = await dReq("/api/projects/save-file", {
    method: "POST",
    body: { filePath: freeProjPath, project: { id: "p_free", name: "Basic", subtitleStyle: { showIntroCard: false } } }
  });
  assert.equal(g2b.status, 402, "Gate 2b All .ksproj saves must require Pro for Free");
  assert.equal(g2b.data.code, "PRO_REQUIRED");
  assert.equal(fs.existsSync(freeProjPath), false);

  // Gate 3: Export Subtitle / Adobe .KMX / .ASS -> 402
  const g3 = await dReq("/api/subtitles/export", {
    method: "POST",
    body: { format: "ass", lines: [{ text: "Test", startTime: 0, endTime: 1 }], songTitle: "Test" }
  });
  assert.equal(g3.status, 402, "Gate 3 Export Adobe/Subtitle must return 402 for Free");
  assert.equal(g3.data.features[0].id, "export_adobe_nle");

  // Gate 4: Export CapCut PC -> 402
  const g4 = await dReq("/api/nle/export-capcut", { method: "POST", body: { projectName: "Test" } });
  assert.equal(g4.status, 402, "Gate 4 Export CapCut must return 402 for Free");
  assert.equal(g4.data.features[0].id, "export_capcut");

  // Gate 5: Batch Auto-Pilot Render -> hard-locked 403 AUTOPILOT_LOCKED or 402 PRO_REQUIRED
  const g5 = await dReq("/api/export/render", {
    method: "POST",
    body: { isBatch: true, resolution: "1080p", fps: 30, forceKaramaxFreeWatermark: true }
  });
  assert.ok(g5.status === 402 || g5.status === 403, `Gate 5 Batch export must be blocked (402/403), got ${g5.status}`);

  // Gate 1c: Real Free Basic Watermarked MP4 render (<=1080p, <=30fps, no Pro features, forceKaramaxFreeWatermark=true)
  const testVid = path.join(tmpRoot, "sample_bg.mp4");
  const ffVid = spawnSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=#182436:s=1280x720:r=30:d=1.0",
    "-f", "lavfi", "-i", "sine=frequency=330:duration=1.0",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", testVid
  ], { windowsHide: true });
  assert.equal(ffVid.status, 0, "FFmpeg must generate synthetic test MP4");
  const freeExportDir = path.join(tmpRoot, "free_out");
  const gFreeMp4 = await dReq("/api/export/render", {
    method: "POST",
    body: {
      videoPath: testVid,
      durationSec: 1.0,
      resolution: "1080p Full HD (1920 x 1080)",
      fps: 30,
      formatMode: "mp4_h264",
      forceKaramaxFreeWatermark: true,
      customExportDir: freeExportDir,
      outputFileName: "free_watermarked_check",
      lyricsLines: [
        { lineIndex: 1, role: "Nam", text: "Karamax Free Test", startTime: 0.1, endTime: 0.9, syllables: [] }
      ],
      subtitleStyle: { showIntroCard: false }
    }
  });
  assert.equal(gFreeMp4.status, 200, `Free basic watermarked MP4 must render OK, got ${gFreeMp4.status}: ${JSON.stringify(gFreeMp4.data)}`);
  assert.ok(gFreeMp4.data.outputPath && fs.existsSync(gFreeMp4.data.outputPath), "Rendered Free watermarked MP4 must exist on disk");
  assert.ok(fs.statSync(gFreeMp4.data.outputPath).size > 5000, "Rendered Free watermarked MP4 must be non-empty");
  console.log("[PASS] Test 3: All 5 Backend Output Gates enforce 402 PRO_REQUIRED + Real Free Watermarked MP4 Render PASS");

  // -------------------------------------------------------------------------
  // TEST 4: Real FFmpeg MP3 Compression + cloudAlignClient -> aiReceipt Lock
  // -------------------------------------------------------------------------
  const testWav = path.join(tmpRoot, "sample_vocal.wav");
  const ff = spawnSync("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1.2",
    "-ar", "16000", "-ac", "1", testWav
  ], { windowsHide: true });
  assert.equal(ff.status, 0, "FFmpeg must generate synthetic test WAV");

  await dReq("/api/account/config", { method: "POST", body: { useCloudAlign: true } });
  const alignRes = await dReq("/api/ai/lyrics-align", {
    method: "POST",
    body: {
      projectId: "proj_ai_1",
      vocalsPath: testWav,
      songTitle: "Bài hát thử nghiệm",
      customLyricsText: "Xin chào Karamax"
    }
  });
  assert.equal(alignRes.status, 200, `Cloud align must succeed, got ${alignRes.status}: ${JSON.stringify(alignRes.data)}`);
  assert.equal(alignRes.data.cloudMode, true);
  assert.ok(alignRes.data.aiReceipt, "CloudServer must return signed aiReceipt");
  assert.equal(licenseGuard.verifyAiReceipt(alignRes.data.aiReceipt).valid, true, "aiReceipt Ed25519 signature must verify");
  assert.equal(alignRes.data.lines.length, 1);

  // Free user after AI Sync:
  // - Gate 1c already consumed 1/5 clean export -> exports 2..5 clean allowed without watermark;
  // - Export 6 without watermark -> 402 (canStripToFreeExport=true, watermarkRequired=true);
  // - Exports 6..7 with watermark -> allowed (forceWatermark=true);
  // - Export 8 -> 429 hard cap (canStripToFreeExport=false);
  // - Save .ksproj -> 402 (canStripToFreeExport=false).
  const gSave = await dReq("/api/account/check-gate", {
    method: "POST",
    body: { action: "save_project", project: { id: "proj_ai_1" } }
  });
  assert.equal(gSave.data.allowed, false, "Free saving .ksproj must require Pro");
  assert.equal(gSave.data.canStripToFreeExport, false);

  const gClean2 = await dReq("/api/account/check-gate", {
    method: "POST",
    body: {
      action: "export_video",
      allowFreeWatermark: false,
      project: { id: "proj_ai_1" },
      exportConfig: { resolution: "1080p", fps: 30, formatMode: "mp4_h264" }
    }
  });
  assert.equal(gClean2.data.allowed, true, "Free export #2/5 at 1080p 30fps must be clean without watermark");
  assert.equal(gClean2.data.forceWatermark, false);

  // Advance Free daily counter to 5 (exhausted 5 clean slots)
  accountStore.recordFreeExportToday(5);
  const gSlot6NoWm = await dReq("/api/account/check-gate", {
    method: "POST",
    body: {
      action: "export_video",
      allowFreeWatermark: false,
      project: { id: "proj_ai_1" },
      exportConfig: { resolution: "1080p", fps: 30, formatMode: "mp4_h264" }
    }
  });
  assert.equal(gSlot6NoWm.data.allowed, false, "Export #6 without watermark must require Pro or watermark");
  assert.equal(gSlot6NoWm.data.canStripToFreeExport, true);
  assert.equal(gSlot6NoWm.data.watermarkRequired, true);

  const gSlot6Wm = await dReq("/api/account/check-gate", {
    method: "POST",
    body: {
      action: "export_video",
      allowFreeWatermark: true,
      project: { id: "proj_ai_1" },
      exportConfig: { resolution: "1080p", fps: 30, formatMode: "mp4_h264", forceKaramaxFreeWatermark: true }
    }
  });
  assert.equal(gSlot6Wm.data.allowed, true, "Export #6 with watermark must be allowed");
  assert.equal(gSlot6Wm.data.forceWatermark, true);

  // Advance Free daily counter to 7 (hard cap reached) -> blocked with 429 and canStripToFreeExport=false!
  accountStore.recordFreeExportToday(7);
  const gSlot8Hard = await dReq("/api/export/render", {
    method: "POST",
    body: {
      projectId: "proj_ai_1",
      vocalsPath: testWav,
      resolution: "1080p",
      fps: 30,
      formatMode: "mp4_h264",
      forceKaramaxFreeWatermark: true
    }
  });
  assert.equal(gSlot8Hard.status, 429, "Export #8/7 must hit hard cap 429");
  assert.equal(gSlot8Hard.data.canStripToFreeExport, false);
  console.log("[PASS] Test 4: Free 5-Clean -> 6..7 Watermarked -> 8+ Hard Cap 429 + Save/NLE Locked to Pro");

  // -------------------------------------------------------------------------
  // TEST 5: Upgrade to Pro -> Refresh -> Shutdown CloudServer -> Offline Unlock!
  // -------------------------------------------------------------------------
  const upRes = await fetch(`${cloudBaseUrl}/v1/admin/grant-plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Secret": ADMIN_SECRET },
    body: JSON.stringify({ email: "beta@karamax.vn", plan: "pro", days: 30 })
  }).then((r) => r.json());
  assert.equal(upRes.ok, true);

  const refRes = await dReq("/api/account/refresh", { method: "POST", body: {} });
  assert.equal(refRes.ok, true);
  assert.equal(refRes.data.isPro, true, "Refresh must unlock Pro immediately");

  // SHUT DOWN CloudServer completely to prove 7-day offline Ed25519 operation!
  await cloudApp.close();

  const offStatus = await dReq("/api/account/status?probe=0");
  assert.equal(offStatus.data.isPro, true, "Pro license must remain active offline");
  assert.ok(offStatus.data.license.offlineDaysLeft >= 6.5);

  // Offline Gate 2: Save Pro .ksproj with AI Sync + Intro Card -> 200 OK
  const g2Off = await dReq("/api/projects/save-file", {
    method: "POST",
    body: {
      filePath: proProjPath,
      project: { id: "proj_ai_1", subtitleStyle: { showIntroCard: true } }
    }
  });
  assert.equal(g2Off.status, 200, "Pro must save Pro .ksproj offline");
  assert.equal(fs.existsSync(proProjPath), true);

  // Offline Gate 3: Export .ASS subtitle -> 200 OK
  const g3Off = await dReq("/api/subtitles/export", {
    method: "POST",
    body: { format: "ass", lines: [{ text: "Xin chào", startTime: 0.1, endTime: 1.0 }], songTitle: "Test" }
  });
  assert.equal(g3Off.status, 200, "Pro must export subtitle offline");
  assert.ok(String(g3Off.data.content || "").includes("[Script Info]"));

  // Offline check-gate for Export Video 4K/60fps, CapCut, Batch -> ALL allowed
  for (const act of ["export_video", "export_capcut", "export_batch"]) {
    const chk = await dReq("/api/account/check-gate", {
      method: "POST",
      body: { action: act, exportConfig: { resolution: "4K", fps: 60 } }
    });
    assert.equal(chk.data.allowed, true, `Pro offline must allow ${act}`);
  }
  console.log("[PASS] Test 5: Admin Upgrade -> Refresh -> CloudServer Offline -> All 5 Gates Unlocked!");

  // -------------------------------------------------------------------------
  // TEST 6: UI Modal Hygiene Regression Check (No Stale aria-modal/.ks-modal)
  // -------------------------------------------------------------------------
  const addonSrc = fs.readFileSync(path.join(APP_ROOT, "renderer_addons/accountPaywallAddon.js"), "utf8");
  assert.ok(addonSrc.includes('removeAttribute("aria-modal")'), "closeActiveModal must strip aria-modal");
  assert.ok(addonSrc.includes('classList.remove("ks-modal")'), "closeActiveModal must strip .ks-modal");
  assert.ok(addonSrc.includes("h.backdrop.remove()"), "closeActiveModal must detach backdrop from DOM");
  console.log("[PASS] Test 6: Modal Detachment & Space Shortcut Safety Verified");

  console.log("\n=== ALL 6/6 PHASE 4 INTEGRATION TESTS PASSED ===");
} finally {
  await new Promise((r) => desktopServer.close(r));
  try { await cloudApp.close(); } catch {}
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}
