// Karamax Local Account, Cloud Auth Proxy & Entitlement Routes
// Connects Desktop UI addons to Karamax_CloudServer (Email, Web Portal, Google OAuth handoff,
// Ed25519 License activation/refresh, device management, and VIP Templates).

import { Router } from "express";

const RETRIABLE_GET_STATUSES = new Set([408, 502, 503, 504, 520, 522, 524]);

async function fetchCloudJson(baseUrl, endpoint, { method = "GET", token = "", body = null, timeoutMs = 15000, appVersion = "", maxRetries = 1 } = {}) {
  const url = `${String(baseUrl || "").replace(/\/+$/, "")}${endpoint}`;
  const isSafeGet = String(method || "GET").toUpperCase() === "GET";
  const attempts = isSafeGet ? Math.max(1, maxRetries + 1) : 1;
  let lastResult = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { Accept: "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (appVersion) headers["X-Karamax-Version"] = appVersion;
      const init = { method, headers, signal: controller.signal };
      if (body !== null && method !== "GET" && method !== "HEAD") {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      const res = await fetch(url, init);
      const data = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }));
      lastResult = { status: res.status, ok: res.ok, data };
      if (isSafeGet && RETRIABLE_GET_STATUSES.has(res.status) && attempt < attempts - 1) {
        await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt) + Math.floor(Math.random() * 200)));
        continue;
      }
      return lastResult;
    } catch (err) {
      const isAbort = err?.name === "AbortError";
      lastResult = {
        status: 503,
        ok: false,
        networkError: true,
        data: {
          ok: false,
          code: isAbort ? "CLOUD_TIMEOUT" : "CLOUD_UNREACHABLE",
          message: isAbort
            ? "Kết nối máy chủ Karamax quá thời gian chờ."
            : `Không kết nối được máy chủ Karamax (${baseUrl}).`
        }
      };
      if (isSafeGet && attempt < attempts - 1) {
        await new Promise((r) => setTimeout(r, 450 * Math.pow(2, attempt) + Math.floor(Math.random() * 200)));
        continue;
      }
      return lastResult;
    } finally {
      clearTimeout(timer);
    }
  }
  return lastResult;
}

export function createAccountRouter(ctx) {
  const router = Router();
  const { accountStore, licenseGuard } = ctx;

  let cachedMeta = null;
  let cachedMetaAt = 0;
  let lastActivationError = null;

  async function syncCloudMeta(force = false) {
    const now = Date.now();
    if (!force && cachedMeta && now - cachedMetaAt < 60_000) {
      return { reachable: true, meta: cachedMeta };
    }
    const baseUrl = accountStore.getCloudApiUrl();
    const res = await fetchCloudJson(baseUrl, "/v1/meta", { timeoutMs: 3500 });
    if (res.ok && res.data?.ok) {
      cachedMeta = res.data;
      cachedMetaAt = now;
      if (res.data.ed25519PublicKeyPem) {
        accountStore.setEd25519PublicKeyPem(res.data.ed25519PublicKeyPem);
      }
      return { reachable: true, meta: res.data };
    }
    return { reachable: false, meta: cachedMeta };
  }

  async function activateAndPersistSession({ accessToken, user }) {
    const baseUrl = accountStore.getCloudApiUrl();
    await syncCloudMeta(false);

    // Fetch /v1/auth/me for full user + devices list
    const meRes = await fetchCloudJson(baseUrl, "/v1/auth/me", { token: accessToken, timeoutMs: 8000 });
    const latestUser = meRes.ok && meRes.data?.user ? meRes.data.user : user || null;
    const devices = meRes.ok && Array.isArray(meRes.data?.devices) ? meRes.data.devices : [];

    // Activate this device to receive Ed25519 signed LicenseToken (7-day offline grace)
    const actRes = await fetchCloudJson(baseUrl, "/v1/license/activate", {
      method: "POST",
      token: accessToken,
      body: {
        deviceHash: accountStore.getDeviceHash(),
        deviceName: accountStore.getDeviceName()
      },
      timeoutMs: 8000
    });

    if (actRes.ok && actRes.data?.licenseToken) {
      lastActivationError = null;
      let syncedDevices = devices;
      const curHash = accountStore.getDeviceHash();
      if (!syncedDevices.some((d) => d.device_hash === curHash && !d.revoked)) {
        const postMe = await fetchCloudJson(baseUrl, "/v1/auth/me", { token: accessToken, timeoutMs: 8000 });
        if (postMe.ok && Array.isArray(postMe.data?.devices)) {
          syncedDevices = postMe.data.devices;
        }
      }
      accountStore.setSession({
        accessToken,
        user: latestUser,
        devices: syncedDevices,
        licenseToken: actRes.data.licenseToken
      });
      return {
        ok: true,
        activated: true,
        activationError: null,
        user: latestUser,
        devices: syncedDevices,
        license: licenseGuard.verifyLocalLicense()
      };
    }

    // Even if device limit reached, save accessToken + user so user can revoke old devices from UI
    const actErr = actRes.data || { code: "ACTIVATE_FAILED", message: "Không thể kích hoạt thiết bị." };
    lastActivationError = actErr;
    accountStore.setSession({
      accessToken,
      user: latestUser,
      devices: Array.isArray(actRes.data?.activeDevices) ? actRes.data.activeDevices : devices,
      licenseToken: ""
    });
    return {
      ok: true,
      activated: false,
      activationError: actErr,
      user: latestUser,
      devices: accountStore.getDevices(),
      license: licenseGuard.verifyLocalLicense()
    };
  }

  function buildStatusResponse({ cloudReachable, meta }) {
    const license = licenseGuard.verifyLocalLicense();
    const user = accountStore.getUser();
    const authenticated = Boolean(accountStore.getAccessToken() && user);
    const cfg = ctx.loadConfig();
    const freeExportsUsedToday = typeof accountStore.getFreeExportsUsedToday === "function"
      ? accountStore.getFreeExportsUsedToday()
      : Math.max(0, Number(user?.freeExportsUsedToday) || 0);
    const freeCleanExportDailyLimit = Number(
      user?.freeCleanExportDailyLimit ?? meta?.featurePolicy?.freeCleanExportDailyLimit ?? 5
    );
    const freeHardExportDailyLimit = Number(
      user?.freeHardExportDailyLimit ?? meta?.featurePolicy?.freeHardExportDailyLimit ?? 7
    );
    const enrichedUser = user
      ? {
          ...user,
          freeExportsUsedToday,
          freeCleanExportDailyLimit: license.isPro ? null : freeCleanExportDailyLimit,
          freeHardExportDailyLimit: license.isPro ? null : freeHardExportDailyLimit
        }
      : null;
    const resolvedPlans = Array.isArray(meta?.plans) ? meta.plans : [
      { id: "free", name: "Miễn phí", maxDevices: 2, freeTrialDays: 3, freeAiDailyLimit: 7, freeCleanExportDailyLimit: 5, freeHardExportDailyLimit: 7, priceMonthVnd: 0 },
      { id: "pro", name: "Karamax Pro", maxDevices: 2, unlimitedSongs: true, priceMonthVnd: 99000, priceQuarterVnd: 249000, priceYearVnd: 790000 }
    ];
    const userPlanKey = String(license.isPro ? license.plan : user?.plan || "free").toLowerCase();
    const matchedPlan = resolvedPlans.find((p) => p.id === userPlanKey) || resolvedPlans[0];
    const maxDevices = Number(lastActivationError?.maxDevices ?? matchedPlan?.maxDevices ?? 2) || 2;
    const activeDevices = accountStore.getDevices().filter((d) => !d.revoked);
    return {
      ok: true,
      isCommercialBuild: typeof __KARAMAX_COMMERCIAL__ !== "undefined" ? Boolean(__KARAMAX_COMMERCIAL__) : false,
      cloudApiUrl: accountStore.getCloudApiUrl(),
      useCloudAlign: Boolean(cfg.useCloudAlign || process.env.KARASTUDIO_USE_CLOUD_ALIGN === "1"),
      cloudReachable: Boolean(cloudReachable),
      authenticated,
      user: enrichedUser,
      devices: activeDevices,
      maxDevices,
      deviceLimitReached: Boolean(authenticated && !license.valid && lastActivationError?.code === "DEVICE_LIMIT_REACHED"),
      activationError: authenticated && !license.valid ? lastActivationError : null,
      deviceHash: accountStore.getDeviceHash(),
      deviceName: accountStore.getDeviceName(),
      license,
      isPro: Boolean(license.isPro),
      plan: license.isPro ? license.plan : "free",
      freeExportsUsedToday,
      freeCleanExportDailyLimit,
      freeHardExportDailyLimit,
      lastSyncAt: accountStore.getLastSyncAt(),
      authProviders: meta?.authProviders || { email: true, google: false },
      payment: meta?.payment || {
        vietqrEnabled: false,
        bankCode: "",
        bankAccount: "",
        accountName: "",
        qrTemplate: "compact2"
      },
      plans: resolvedPlans
    };
  }

  router.get("/api/account/status", async (req, res) => {
    const probe = String(req.query?.probe || "1") !== "0";
    const metaInfo = probe ? await syncCloudMeta(false) : { reachable: Boolean(cachedMeta), meta: cachedMeta };
    return res.json(buildStatusResponse({ cloudReachable: metaInfo.reachable, meta: metaInfo.meta }));
  });

  router.post("/api/account/config", async (req, res) => {
    try {
      const { cloudApiUrl, useCloudAlign, ed25519PublicKeyPem } = req.body || {};
      if (typeof cloudApiUrl === "string") {
        accountStore.setCloudApiUrl(cloudApiUrl);
        ctx.saveConfig({ cloudApiUrl: cloudApiUrl.trim().replace(/\/+$/, "") });
        cachedMeta = null;
      }
      if (typeof useCloudAlign === "boolean") {
        ctx.saveConfig({ useCloudAlign });
      }
      if (typeof ed25519PublicKeyPem === "string" && ed25519PublicKeyPem.trim()) {
        accountStore.setEd25519PublicKeyPem(ed25519PublicKeyPem);
      }
      const metaInfo = await syncCloudMeta(true);
      return res.json(buildStatusResponse({ cloudReachable: metaInfo.reachable, meta: metaInfo.meta }));
    } catch (err) {
      return res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 1-Click Web / Google Browser Login Handoff
  router.post("/api/account/desktop-start", async (_req, res) => {
    await syncCloudMeta(false);
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/auth/desktop-start", { method: "POST", body: {}, timeoutMs: 8000 });
    if (!out.ok) {
      return res.status(out.status).json(out.data);
    }
    return res.json(out.data);
  });

  router.get("/api/account/desktop-poll", async (req, res) => {
    const state = String(req.query?.state || "").trim();
    if (!state) {
      return res.status(400).json({ ok: false, code: "MISSING_STATE", message: "Thiếu mã phiên đăng nhập." });
    }
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, `/v1/auth/desktop-poll?state=${encodeURIComponent(state)}`, { timeoutMs: 8000 });
    if (!out.ok) {
      return res.status(out.status).json(out.data);
    }
    if (out.data?.status === "authenticated" && out.data?.accessToken) {
      const synced = await activateAndPersistSession({
        accessToken: out.data.accessToken,
        user: out.data.user
      });
      return res.json({
        ok: true,
        status: "authenticated",
        ...synced
      });
    }
    return res.json(out.data);
  });

  // Direct Email Login & Register
  router.post("/api/account/login", async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/auth/login", {
      method: "POST",
      body: { email, password },
      timeoutMs: 10000
    });
    if (!out.ok || !out.data?.accessToken) {
      return res.status(out.status).json(out.data);
    }
    const synced = await activateAndPersistSession({
      accessToken: out.data.accessToken,
      user: out.data.user
    });
    return res.json(synced);
  });

  router.post("/api/account/register", async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const displayName = req.body?.displayName ? String(req.body.displayName).trim() : undefined;
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/auth/register", {
      method: "POST",
      body: { email, password, ...(displayName ? { displayName } : {}) },
      timeoutMs: 10000
    });
    if (!out.ok || !out.data?.accessToken) {
      return res.status(out.status).json(out.data);
    }
    const synced = await activateAndPersistSession({
      accessToken: out.data.accessToken,
      user: out.data.user
    });
    return res.status(201).json(synced);
  });

  router.post("/api/account/refresh", async (req, res) => {
    const token = accountStore.getAccessToken();
    if (!token) {
      return res.status(401).json({ ok: false, code: "NOT_AUTHENTICATED", message: "Bạn chưa đăng nhập tài khoản Karamax." });
    }
    const silent = Boolean(req.body?.silent);
    const baseUrl = accountStore.getCloudApiUrl();
    if (!silent) {
      await syncCloudMeta(true);
    } else if (!cachedMeta) {
      await syncCloudMeta(false);
    }
    const meRes = await fetchCloudJson(baseUrl, "/v1/auth/me", { token, timeoutMs: 8000 });
    if (!meRes.ok) {
      if (meRes.status === 401) accountStore.clearSession();
      return res.status(meRes.status).json(meRes.data);
    }

    // In silent auto-polling mode (e.g. waiting for VietQR webhook), avoid unnecessary
    // /v1/license/refresh calls until plan or expiry actually changes on CloudServer.
    if (silent && meRes.data?.user) {
      const prevUser = accountStore.getUser() || {};
      const nextUser = meRes.data.user;
      const currentLic = licenseGuard.verifyLocalLicense();
      const prevPlan = String(prevUser.plan || "free").toLowerCase();
      const nextPlan = String(nextUser.plan || "free").toLowerCase();
      const prevExp = String(prevUser.planExpiresAt || prevUser.plan_expires_at || currentLic.planExpiresAt || "");
      const nextExp = String(nextUser.planExpiresAt || nextUser.plan_expires_at || "");
      const remoteIsPro = nextPlan === "pro" || nextPlan === "studio";
      const planChanged = prevPlan !== nextPlan || prevExp !== nextExp || (remoteIsPro && !currentLic.isPro);
      if (!planChanged) {
        return res.json(buildStatusResponse({ cloudReachable: true, meta: cachedMeta }));
      }
    }

    const refRes = await fetchCloudJson(baseUrl, "/v1/license/refresh", {
      method: "POST",
      token,
      body: { deviceHash: accountStore.getDeviceHash() },
      timeoutMs: 8000
    });
    if (refRes.ok && refRes.data?.licenseToken) {
      lastActivationError = null;
      accountStore.setSession({
        user: meRes.data.user,
        devices: meRes.data.devices || [],
        licenseToken: refRes.data.licenseToken
      });
      return res.json(buildStatusResponse({ cloudReachable: true, meta: cachedMeta }));
    }
    // If device wasn't active yet, attempt activation cleanly
    if (refRes.status === 403 && refRes.data?.code === "DEVICE_NOT_ACTIVE") {
      const synced = await activateAndPersistSession({ accessToken: token, user: meRes.data.user });
      return res.json({ ...buildStatusResponse({ cloudReachable: true, meta: cachedMeta }), ...synced });
    }
    return res.status(refRes.status).json(refRes.data);
  });

  router.post("/api/account/reset-device", async (req, res) => {
    const token = accountStore.getAccessToken();
    if (!token) {
      return res.status(401).json({ ok: false, code: "NOT_AUTHENTICATED", message: "Chưa đăng nhập." });
    }
    const targetHash = String(req.body?.deviceHash || accountStore.getDeviceHash()).trim();
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/license/reset-device", {
      method: "POST",
      token,
      body: { deviceHash: targetHash },
      timeoutMs: 8000
    });
    if (!out.ok) {
      return res.status(out.status).json(out.data);
    }
    const activateCurrent = Boolean(req.body?.activateCurrent);
    if (targetHash === accountStore.getDeviceHash()) {
      accountStore.setSession({ licenseToken: "" });
    } else if (activateCurrent) {
      const synced = await activateAndPersistSession({ accessToken: token, user: accountStore.getUser() });
      return res.json({
        ok: true,
        revokedDeviceHash: targetHash,
        activated: Boolean(synced.activated),
        activationError: synced.activationError || null,
        devices: synced.devices || accountStore.getDevices(),
        status: buildStatusResponse({ cloudReachable: true, meta: cachedMeta })
      });
    }
    const meRes = await fetchCloudJson(baseUrl, "/v1/auth/me", { token, timeoutMs: 8000 });
    if (meRes.ok && meRes.data?.user) {
      accountStore.setSession({ user: meRes.data.user, devices: meRes.data.devices || [] });
    }
    return res.json({
      ok: true,
      revokedDeviceHash: targetHash,
      status: buildStatusResponse({ cloudReachable: true, meta: cachedMeta })
    });
  });

  router.post("/api/account/logout", (_req, res) => {
    lastActivationError = null;
    accountStore.clearSession();
    return res.json(buildStatusResponse({ cloudReachable: Boolean(cachedMeta), meta: cachedMeta }));
  });

  // Pre-flight 5-gate check used by Desktop Paywall Addon (1:1 identical with backend enforcement)
  router.post("/api/account/check-gate", (req, res) => {
    const b = req.body || {};
    const evaluation = licenseGuard.evaluateOutputGate({
      action: String(b.action || "export_video"),
      project: b.project || {},
      subtitleStyle: b.subtitleStyle || null,
      exportConfig: b.exportConfig || {},
      allowFreeWatermark: Boolean(b.allowFreeWatermark),
      mediaKeys: b.mediaKeys || null
    });
    return res.json({ ok: true, ...evaluation });
  });

  router.post("/api/account/record-ai-usage", (req, res) => {
    const b = req.body || {};
    accountStore.recordAiUsage({
      projectId: b.projectId || "",
      vocalsPath: b.vocalsPath || "",
      videoPath: b.videoPath || "",
      songTitle: b.songTitle || "",
      aiReceipt: b.aiReceipt || "",
      source: b.source || "karamax_ai"
    });
    return res.json({ ok: true });
  });

  // VIP Template Catalog & R2 Signed URL Proxy (#4)
  router.get("/api/account/templates", async (_req, res) => {
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, "/v1/templates/catalog", {
      token: accountStore.getAccessToken(),
      timeoutMs: 8000
    });
    return res.status(out.status).json(out.data);
  });

  router.get("/api/account/templates/:id/download-url", async (req, res) => {
    const token = accountStore.getAccessToken();
    if (!token) {
      return res.status(401).json({ ok: false, code: "NOT_AUTHENTICATED", message: "Vui lòng đăng nhập để tải Mẫu VIP." });
    }
    const id = encodeURIComponent(String(req.params.id || "").trim());
    const baseUrl = accountStore.getCloudApiUrl();
    const out = await fetchCloudJson(baseUrl, `/v1/templates/${id}/download-url`, {
      token,
      timeoutMs: 8000
    });
    return res.status(out.status).json(out.data);
  });

  return router;
}
