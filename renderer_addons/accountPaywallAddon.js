// Karamax Phase 4 Account Bar, Web/Google Auth Handoff & CapCut-Style 5-Gate Paywall Addon
// Keeps frozen bundle index-BMfrwukX.js 100% untouched while wiring:
//  1) Flat --ks-* Account/Plan control aligned in the top titlebar (zero #root mutation)
//  2) 1-Click Web / Google OAuth browser handoff + Email Login/Register + Device management
//  3) Dual-layer CapCut-style 5-Gate Paywall (pre-flight click guard + HTTP 402 fetch interceptor)
//  4) Seamless "Gỡ tính năng Pro & Xuất MP4 cơ bản (1080p · 30fps · có hình mờ)" export flow

import { u as useStudioStore } from "../index-BMfrwukX.js";
import { detectUsedProFeatures, getGateDisplayLabel } from "./entitlementPolicy.mjs";
import { createTitlebarAccountButton, renderAccountModal, renderAuthModal, renderDeviceLimitModal } from "./accountPaywallUi.js";
import { renderPaywallModal, runStrippedFreeVideoExport } from "./accountPaywallModal.js";

const API_BASE = "http://127.0.0.1:3008";
const AI_SYNC_STORAGE_KEY = "karamax_ai_synced_projects_v1";

let accountStatus = {
  ok: true,
  cloudApiUrl: "http://127.0.0.1:4000",
  cloudReachable: false,
  authenticated: false,
  isPro: false,
  plan: "free",
  user: null,
  devices: [],
  plans: []
};

let activeModalHandle = null;
let titlebarWidget = null;
let origFetchRef = null;

// ---------------------------------------------------------------------------
// AI Sync Project Usage Tracker (mirrors backend accountStore.aiReceipts)
// ---------------------------------------------------------------------------
function loadAiSyncedMap() {
  try {
    const raw = window.localStorage.getItem(AI_SYNC_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveAiSyncedMap(map) {
  try {
    const entries = Object.entries(map || {}).slice(-80);
    window.localStorage.setItem(AI_SYNC_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage quota errors
  }
}

function markActiveProjectAiSynced(aiReceipt = "") {
  try {
    const st = useStudioStore.getState();
    const pid = st?.activeProjectId;
    if (!pid) return;
    const map = loadAiSyncedMap();
    map[pid] = { usedAiSync: true, aiReceipt: String(aiReceipt || ""), at: Date.now() };
    saveAiSyncedMap(map);
  } catch {
    // non-fatal
  }
}

function isProjectMarkedAiSynced(projectId) {
  if (!projectId) return false;
  const map = loadAiSyncedMap();
  return Boolean(map[projectId]?.usedAiSync);
}

// ---------------------------------------------------------------------------
// Backend API Helpers (use raw fetch to avoid recursive interceptor loops)
// ---------------------------------------------------------------------------
async function apiJson(endpoint, opts = {}) {
  const fetcher = origFetchRef || window.fetch.bind(window);
  const res = await fetcher(`${API_BASE}${endpoint}`, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {})
  });
  const data = await res.json().catch(() => ({ ok: false, message: `HTTP ${res.status}` }));
  return { ok: res.ok && data?.ok !== false, status: res.status, data };
}

function setBanner(msg) {
  try {
    const st = useStudioStore.getState();
    if (typeof st?.setStatusBanner === "function") st.setStatusBanner(msg);
  } catch {
    // non-fatal
  }
}

async function syncAccountStatus(probe = true) {
  try {
    const res = await apiJson(`/api/account/status?probe=${probe ? "1" : "0"}`);
    if (res.ok && res.data) {
      accountStatus = res.data;
      titlebarWidget?.update(accountStatus);
    }
  } catch {
    // keep cached state
  }
  return accountStatus;
}

// ---------------------------------------------------------------------------
// Post-QR Background Upgrade Watcher (auto-activates Pro even if modal closed)
// ---------------------------------------------------------------------------
let postQrTimer = null;
let postQrInFlight = false;
let postQrFocusHandler = null;

function stopPostQrUpgradeWatcher() {
  if (postQrTimer) {
    clearInterval(postQrTimer);
    postQrTimer = null;
  }
  if (postQrFocusHandler) {
    window.removeEventListener("focus", postQrFocusHandler);
    postQrFocusHandler = null;
  }
  postQrInFlight = false;
}

function getPlanExpiryIso(st) {
  return String(st?.user?.planExpiresAt || st?.user?.plan_expires_at || st?.license?.planExpiresAt || "");
}

function startPostQrUpgradeWatcher(baselineIsPro = Boolean(accountStatus?.isPro), baselineExp = getPlanExpiryIso(accountStatus)) {
  stopPostQrUpgradeWatcher();
  if (!accountStatus?.authenticated) return;
  const startedAt = Date.now();
  const MAX_WATCH_MS = 3 * 60 * 1000;

  const isCompleted = (st) => {
    if (!st?.isPro) return false;
    if (!baselineIsPro) return true;
    const nextExp = getPlanExpiryIso(st);
    return Boolean(nextExp && nextExp !== baselineExp);
  };

  const tick = async () => {
    if (postQrInFlight) return;
    if (!accountStatus?.authenticated || isCompleted(accountStatus) || Date.now() - startedAt > MAX_WATCH_MS) {
      stopPostQrUpgradeWatcher();
      return;
    }
    postQrInFlight = true;
    try {
      const r = await accountActions.refreshAccount({ silent: true });
      if (isCompleted(r)) {
        stopPostQrUpgradeWatcher();
      }
    } catch {
      // ignore transient network glitches
    } finally {
      postQrInFlight = false;
    }
  };

  postQrFocusHandler = () => {
    void tick();
  };
  window.addEventListener("focus", postQrFocusHandler);
  postQrTimer = window.setInterval(() => {
    void tick();
  }, 4500);
}

// ---------------------------------------------------------------------------
// Modal Lifecycle (strictly detached when closed so Space & shortcuts work)
// ---------------------------------------------------------------------------
function closeActiveModal() {
  if (!activeModalHandle) return;
  const h = activeModalHandle;
  activeModalHandle = null;
  try {
    if (typeof h.onCleanup === "function") h.onCleanup();
  } catch {
    // ignore
  }
  try {
    if (h.backdrop) {
      h.backdrop.removeAttribute("aria-modal");
      const m = h.backdrop.querySelector(".ks-modal");
      if (m) m.classList.remove("ks-modal");
      h.backdrop.remove();
    }
  } catch {
    // ignore
  }
  if (h.watchPostQrOnClose && accountStatus?.authenticated) {
    startPostQrUpgradeWatcher(Boolean(h.watchBaselineIsPro), String(h.watchBaselineExp || ""));
  }
}

function mountModal(handle) {
  closeActiveModal();
  activeModalHandle = handle;
  if (handle?.backdrop) {
    document.body.appendChild(handle.backdrop);
  }
}

// ---------------------------------------------------------------------------
// Account Actions
// ---------------------------------------------------------------------------
const accountActions = {
  async startBrowserLogin({ onWaiting, onSuccess, onError }) {
    const startRes = await apiJson("/api/account/desktop-start", { method: "POST", body: {} });
    if (!startRes.ok || !startRes.data?.state || !startRes.data?.loginUrl) {
      onError?.(startRes.data?.message || "Không thể kết nối máy chủ Karamax để mở đăng nhập trình duyệt.");
      return { ok: false };
    }
    const { state, loginUrl } = startRes.data;
    if (window.electronAPI?.openExternal) {
      await window.electronAPI.openExternal(loginUrl);
    } else {
      window.open(loginUrl, "_blank", "noopener");
    }

    let stopped = false;
    let pollTimer = null;
    const stop = () => {
      stopped = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
    onWaiting?.(stop);

    const startedAt = Date.now();
    pollTimer = setInterval(async () => {
      if (stopped) return;
      if (Date.now() - startedAt > 5 * 60 * 1000) {
        stop();
        onError?.("Phiên đăng nhập trình duyệt đã hết hạn (5 phút). Vui lòng thử lại.");
        return;
      }
      const pollRes = await apiJson(`/api/account/desktop-poll?state=${encodeURIComponent(state)}`);
      if (stopped) return;
      if (pollRes.ok && pollRes.data?.status === "authenticated") {
        stop();
        await syncAccountStatus(false);
        const limitErr = pollRes.data.activated === false && pollRes.data.activationError?.code === "DEVICE_LIMIT_REACHED"
          ? pollRes.data.activationError
          : null;
        onSuccess?.();
        if (limitErr) {
          setBanner(`Tài khoản đã đạt giới hạn ${limitErr.maxDevices || 2} thiết bị — vui lòng đăng xuất bớt 1 máy.`);
          accountActions.openDeviceLimitModal(limitErr, pollRes.data.devices);
        } else {
          setBanner(`Đã đăng nhập Karamax (${accountStatus.user?.email || ""})`);
        }
      } else if (pollRes.status === 410 || pollRes.status === 403) {
        stop();
        onError?.(pollRes.data?.message || "Phiên đăng nhập đã đóng hoặc bị từ chối.");
      }
    }, 1500);
    return { ok: true };
  },

  async submitEmailAuth(mode, { email, password, displayName }) {
    const ep = mode === "register" ? "/api/account/register" : "/api/account/login";
    const res = await apiJson(ep, { method: "POST", body: { email, password, displayName } });
    if (res.ok) {
      await syncAccountStatus(false);
      const limitErr = res.data?.activated === false && res.data?.activationError?.code === "DEVICE_LIMIT_REACHED"
        ? res.data.activationError
        : null;
      if (limitErr) {
        setBanner(`Tài khoản đã đạt giới hạn ${limitErr.maxDevices || 2} thiết bị — vui lòng đăng xuất bớt 1 máy.`);
        return { ok: true, deviceLimitInfo: limitErr, devices: res.data.devices };
      }
      setBanner(`Đã đăng nhập Karamax (${accountStatus.user?.email || email})`);
      return { ok: true };
    }
    return { ok: false, message: res.data?.message || res.data?.error || "Xác thực thất bại." };
  },

  async saveCloudConfig(patch) {
    const res = await apiJson("/api/account/config", { method: "POST", body: patch });
    if (res.ok && res.data) {
      accountStatus = res.data;
      titlebarWidget?.update(accountStatus);
      return res.data;
    }
    return accountStatus;
  },

  async refreshAccount({ silent = false, quietBanner = false } = {}) {
    const wasPro = Boolean(accountStatus?.isPro);
    const prevExpiresAt = getPlanExpiryIso(accountStatus);
    const res = await apiJson("/api/account/refresh", { method: "POST", body: { silent: Boolean(silent) } });
    if (res.ok && res.data) {
      accountStatus = res.data;
      titlebarWidget?.update(accountStatus);
      const limitErr = res.data.activated === false && res.data.activationError?.code === "DEVICE_LIMIT_REACHED"
        ? res.data.activationError
        : null;
      if (limitErr) {
        if (!silent) {
          setBanner(`Tài khoản đã đạt giới hạn ${limitErr.maxDevices || 2} thiết bị — vui lòng đăng xuất bớt 1 máy.`);
          accountActions.openDeviceLimitModal(limitErr, res.data.devices);
        }
        return accountStatus;
      }
      const nowPro = Boolean(accountStatus.isPro);
      const nextExpiresAt = getPlanExpiryIso(accountStatus);
      const justUpgraded = !wasPro && nowPro;
      const justRenewed = wasPro && nowPro && nextExpiresAt && prevExpiresAt && nextExpiresAt !== prevExpiresAt;
      if (justUpgraded) {
        stopPostQrUpgradeWatcher();
        setBanner("🎉 Đã nhận chuyển khoản VietQR — Tự động nâng cấp Karamax Pro thành công!");
      } else if (justRenewed) {
        stopPostQrUpgradeWatcher();
        setBanner("🎉 Đã nhận chuyển khoản VietQR — Gia hạn Karamax Pro thành công!");
      } else if (!silent && !quietBanner) {
        setBanner(nowPro ? "Đã kích hoạt gói Karamax Pro!" : "Đã cập nhật trạng thái tài khoản.");
      }
      return accountStatus;
    }
    return { ok: false, isPro: Boolean(accountStatus?.isPro), message: res.data?.message || "Không thể làm mới gói." };
  },

  async resetDevice(deviceHash) {
    const res = await apiJson("/api/account/reset-device", { method: "POST", body: { deviceHash } });
    if (res.ok && res.data?.status) {
      accountStatus = res.data.status;
      titlebarWidget?.update(accountStatus);
    }
    return res.data || { ok: false };
  },

  async swapDevice(deviceHash, deviceLabel = "") {
    const res = await apiJson("/api/account/reset-device", {
      method: "POST",
      body: { deviceHash, activateCurrent: true }
    });
    if (res.data?.status) {
      accountStatus = res.data.status;
      titlebarWidget?.update(accountStatus);
    }
    if (res.ok && res.data?.activated) {
      const label = deviceLabel ? ` "${deviceLabel}"` : "";
      setBanner(`Đã đăng xuất thiết bị${label} và kích hoạt máy này thành công!`);
    }
    return res.data || { ok: false, message: "Không thể chuyển đổi thiết bị." };
  },

  openDeviceLimitModal(limitInfo = null, devicesOverride = null) {
    if (!accountStatus?.authenticated) return;
    if (activeModalHandle?.isDeviceLimitModal && !devicesOverride) return;
    const handle = renderDeviceLimitModal({
      status: accountStatus,
      limitInfo: limitInfo || accountStatus.activationError || { maxDevices: accountStatus.maxDevices || 2 },
      devicesOverride,
      onClose: closeActiveModal,
      actions: accountActions
    });
    mountModal(handle);
  },

  async logout() {
    stopPostQrUpgradeWatcher();
    const res = await apiJson("/api/account/logout", { method: "POST", body: {} });
    if (res.ok && res.data) {
      accountStatus = res.data;
      titlebarWidget?.update(accountStatus);
      setBanner("Đã đăng xuất tài khoản Karamax.");
    }
  },

  openAuthModal(reasonMsg = "") {
    const handle = renderAuthModal({
      status: accountStatus,
      reasonMsg,
      onClose: closeActiveModal,
      actions: accountActions
    });
    mountModal(handle);
  },

  openAccountModal() {
    if (!accountStatus.authenticated) {
      accountActions.openAuthModal();
      return;
    }
    const handle = renderAccountModal({
      status: accountStatus,
      onClose: closeActiveModal,
      actions: accountActions
    });
    mountModal(handle);
  },

  openUpgradeModal() {
    stopPostQrUpgradeWatcher();
    const isCurrentPro = Boolean(accountStatus?.isPro);
    const curExpIso = getPlanExpiryIso(accountStatus);
    const curExpMs = curExpIso ? new Date(curExpIso).getTime() : 0;
    const daysLeft = curExpMs > Date.now() ? Math.ceil((curExpMs - Date.now()) / 86400000) : 0;
    const expLabel = curExpMs > Date.now() ? new Date(curExpMs).toLocaleDateString("vi-VN") : "";
    const isShortTier = daysLeft <= 120;
    const defaultPlanId = !isCurrentPro ? "year" : daysLeft <= 45 ? "quarter" : "year";
    const handle = renderPaywallModal({
      status: accountStatus,
      gateInfo: {
        action: "export_video",
        gateLabel: "Karamax Pro",
        modalTitle: !isCurrentPro
          ? "Mở khóa Karamax Pro"
          : isShortTier
            ? "Nâng cấp gói Karamax Pro"
            : "Gia hạn gói Karamax Pro",
        defaultPlanId,
        features: [],
        canStripToFreeExport: false,
        customMessage: isCurrentPro
          ? `Bạn đang dùng Karamax Pro${expLabel ? ` (hạn đến ${expLabel}, còn ${daysLeft} ngày)` : ""}. Chọn gói bên dưới — số ngày mới sẽ được cộng dồn trực tiếp vào hạn hiện tại, không mất ngày cũ.`
          : "Nâng cấp Karamax Pro để mở khóa xuất 4K 60fps sạch, xuất Adobe Premiere / CapCut PC và lưu dự án .ksproj không giới hạn."
      },
      onClose: closeActiveModal,
      onStripFreeExport: null,
      actions: accountActions
    });
    handle.watchPostQrOnClose = true;
    handle.watchBaselineIsPro = isCurrentPro;
    handle.watchBaselineExp = curExpIso;
    mountModal(handle);
  }
};

function openPaywallForGate(gateInfo) {
  stopPostQrUpgradeWatcher();
  const canStrip = Boolean(gateInfo?.canStripToFreeExport && gateInfo?.action === "export_video");
  const usedToday = Number(gateInfo?.freeExportsUsedToday ?? accountStatus?.freeExportsUsedToday ?? accountStatus?.user?.freeExportsUsedToday ?? 0) || 0;
  const cleanLimit = Number(gateInfo?.freeCleanExportDailyLimit ?? accountStatus?.freeCleanExportDailyLimit ?? accountStatus?.user?.freeCleanExportDailyLimit ?? 5);
  const needsWatermark = Boolean(gateInfo?.watermarkRequired || usedToday >= cleanLimit);
  const handle = renderPaywallModal({
    status: accountStatus,
    gateInfo: {
      ...gateInfo,
      freeExportsUsedToday: usedToday,
      freeCleanExportDailyLimit: cleanLimit,
      freeHardExportDailyLimit: Number(gateInfo?.freeHardExportDailyLimit ?? accountStatus?.freeHardExportDailyLimit ?? accountStatus?.user?.freeHardExportDailyLimit ?? 7),
      watermarkRequired: needsWatermark,
      gateLabel: gateInfo?.gateLabel || getGateDisplayLabel(gateInfo?.action)
    },
    onClose: closeActiveModal,
    onStripFreeExport: canStrip
      ? () => void runStrippedFreeVideoExport({
          useStudioStore,
          apiJson,
          setBanner,
          openPaywallForGate,
          forceWatermark: needsWatermark,
          onDone: () => void syncAccountStatus(false)
        })
      : null,
    actions: accountActions
  });
  handle.watchPostQrOnClose = true;
  mountModal(handle);
}

// ---------------------------------------------------------------------------
// Local Store Pre-Flight Gate Evaluation + Dual-Layer Interception
// ---------------------------------------------------------------------------
function evaluateLocalStoreGate(action) {
  if (accountStatus?.isPro) return { requiresPro: false };
  const trialExpired = Boolean(accountStatus?.license?.freeTrialExpired || accountStatus?.user?.freeTrialExpired);
  if (trialExpired) {
    const trialDays = Number(accountStatus?.user?.freeTrialDays ?? accountStatus?.license?.freeTrialDays ?? 3) || 3;
    return {
      action,
      requiresPro: true,
      canStripToFreeExport: false,
      freeTrialExpired: true,
      gateLabel: `Hết hạn dùng thử ${trialDays} ngày`,
      features: [{ id: "free_trial_expired", label: `Đã hết hạn dùng thử miễn phí ${trialDays} ngày`, removableForFreeExport: false }],
      customMessage: `Tài khoản Miễn phí đã hết hạn dùng thử ${trialDays} ngày. Vui lòng nâng cấp Karamax Pro để tiếp tục sử dụng.`
    };
  }
  const st = useStudioStore.getState();
  const pid = st?.activeProjectId || "";
  const usedAiSync = isProjectMarkedAiSynced(pid);
  const freeExportsUsedToday = Number(accountStatus?.freeExportsUsedToday ?? accountStatus?.user?.freeExportsUsedToday ?? 0) || 0;
  const freeCleanLimit = Number(accountStatus?.freeCleanExportDailyLimit ?? accountStatus?.user?.freeCleanExportDailyLimit ?? 5);
  const freeHardLimit = Number(accountStatus?.freeHardExportDailyLimit ?? accountStatus?.user?.freeHardExportDailyLimit ?? 7);
  const report = detectUsedProFeatures({
    project: {
      id: pid,
      proMeta: usedAiSync ? { usedAiSync: true } : {}
    },
    subtitleStyle: st?.subtitleStyle || {},
    exportConfig: st?.exportConfig || {},
    action,
    allowFreeWatermark: false,
    freeExportsUsedToday,
    freeCleanLimit,
    freeHardLimit
  });
  return {
    ...report,
    gateLabel: report.hardDailyLimitReached
      ? `Giới hạn cứng ${freeHardLimit} bài/ngày (Bản Miễn phí)`
      : getGateDisplayLabel(action),
    ...(report.hardDailyLimitReached
      ? {
          customMessage: `Tài khoản Miễn phí đã đạt giới hạn cứng ${freeHardLimit} bài/ngày (${freeCleanLimit} bài không hình mờ + ${Math.max(0, freeHardLimit - freeCleanLimit)} bài có hình mờ). Vui lòng quay lại ngày mai hoặc nâng cấp Karamax Pro không giới hạn.`
        }
      : {})
  };
}

function installNetworkPaywallInterceptor() {
  if (typeof window.fetch !== "function" || window.__karamaxPaywallFetchHooked) return;
  window.__karamaxPaywallFetchHooked = true;
  origFetchRef = window.fetch.bind(window);

  window.fetch = async function paywallHookedFetch(input, init) {
    const url = typeof input === "string" ? input : input && typeof input.url === "string" ? input.url : "";
    const res = await origFetchRef(input, init);

    // Track AI Sync usage on active project & refresh daily usage counter
    if (res.ok && /\/api\/ai\/(lyrics-align|gemini-lyrics|realign-region|transcribe-region|forced-align)(?:\?|$)/i.test(url)) {
      res.clone().json().then((d) => {
        if (d && d.ok !== false && d.success !== false) {
          markActiveProjectAiSynced(d.aiReceipt || "");
        }
      }).catch(() => {});
    }
    // Sync daily Free export counter immediately after any video export completes
    if (res.ok && /\/api\/export\/(render|stream\/finish)(?:\?|$)/i.test(url) && !accountStatus?.isPro) {
      void syncAccountStatus(false);
    }

    // Intercept Backend 402 PRO_REQUIRED / FREE_TRIAL_EXPIRED, 401 CLOUD_AUTH_REQUIRED, 429 FREE_DAILY_LIMIT_REACHED
    if (!res.ok && /\/api\//i.test(url) && !/\/api\/account\//i.test(url)) {
      if (res.status === 402 || res.status === 401 || res.status === 429 || res.status === 403) {
        res.clone().json().then((d) => {
          if (res.status === 403 && (d?.code === "DEVICE_LIMIT_REACHED" || d?.code === "DEVICE_LIMIT_EXCEEDED" || d?.code === "DEVICE_REVOKED")) {
            void accountActions.refreshAccount({ silent: false, quietBanner: true }).then((st) => {
              if (!activeModalHandle?.isDeviceLimitModal && d?.code !== "DEVICE_REVOKED") {
                accountActions.openDeviceLimitModal(d, d.activeDevices || st?.devices);
              }
            });
          } else if (res.status === 402 && d?.code === "PRO_REQUIRED") {
            void syncAccountStatus(false);
            openPaywallForGate(d);
          } else if (res.status === 402 && d?.code === "FREE_TRIAL_EXPIRED") {
            const trialDays = Number(d?.freeTrialDays || 3) || 3;
            openPaywallForGate({
              action: "export_video",
              gateLabel: `Hết hạn dùng thử ${trialDays} ngày`,
              features: [{ id: "free_trial_expired", label: `Đã hết hạn dùng thử miễn phí ${trialDays} ngày`, removableForFreeExport: false }],
              canStripToFreeExport: false,
              customMessage: d.message || `Tài khoản Miễn phí đã hết hạn dùng thử ${trialDays} ngày. Vui lòng nâng cấp Karamax Pro để tiếp tục sử dụng.`
            });
          } else if (res.status === 401 && d?.code === "CLOUD_AUTH_REQUIRED") {
            accountActions.openAuthModal(d.message || "Vui lòng đăng nhập tài khoản Karamax để dùng AI Đồng bộ.");
          } else if (res.status === 429 && (d?.code === "FREE_DAILY_LIMIT_REACHED" || d?.code === "FREE_DAILY_EXPORT_LIMIT_REACHED")) {
            void syncAccountStatus(false);
            const hardLim = Number(d?.freeHardExportDailyLimit || d?.limit || 7) || 7;
            openPaywallForGate({
              action: "export_video",
              gateLabel: `Giới hạn cứng ${hardLim} bài/ngày (Bản Miễn phí)`,
              features: Array.isArray(d?.features) && d.features.length > 0
                ? d.features
                : [{ id: "free_daily_limit", label: `Đã đạt giới hạn cứng ${hardLim} bài/ngày (Gói Miễn phí)`, removableForFreeExport: false }],
              canStripToFreeExport: false,
              hardDailyLimitReached: true,
              customMessage: d.message || `Tài khoản Miễn phí đã đạt giới hạn cứng ${hardLim} bài/ngày. Vui lòng quay lại ngày mai hoặc nâng cấp Karamax Pro để dùng không giới hạn.`
            });
          }
        }).catch(() => {});
      }
    }
    return res;
  };
}

function installPreFlightClickGuard() {
  document.addEventListener(
    "click",
    (ev) => {
      if (accountStatus?.isPro) return;
      const target = ev.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".kmx-ap-backdrop") || target.closest("#kmx-account-bar-host")) return;

      const btn = target.closest("button");
      if (!btn || btn.disabled) return;
      const txt = (btn.textContent || "").replace(/\s+/g, " ").trim();
      const title = (btn.getAttribute("title") || "").trim();

      let action = null;
      if (btn.getAttribute("data-export-submit-btn") === "true" || /^Xuất\s+(MP4|MOV|Video)\b/i.test(txt)) {
        action = "export_video";
      } else if (
        btn.getAttribute("data-menu-export-capcut") === "true" ||
        /Đẩy sang CapCut PC|Xuất sang CapCut|Dự án CapCut PC/i.test(txt)
      ) {
        action = "export_capcut";
      } else if (/^Xuất hàng loạt$/i.test(txt)) {
        action = "export_batch";
      } else if (
        /Xuất phụ đề|Xuất sang Adobe/i.test(txt) ||
        /Xuất phụ đề|\(\.kmx\)/i.test(title) ||
        (/Tệp phụ đề/i.test(txt) && /Ctrl\+Shift\+S/i.test(txt))
      ) {
        action = "export_adobe";
      } else if (/Lưu dự án thành|Lưu dự án.*\.ksproj|Lưu tệp dự án|Xuất dự án.*\.ksproj/i.test(txt)) {
        action = "save_project";
      }

      if (!action) return;
      const gate = evaluateLocalStoreGate(action);
      if (!gate.requiresPro) return;

      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      openPaywallForGate(gate);
    },
    true
  );
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
function initAccountPaywallAddon() {
  installNetworkPaywallInterceptor();
  installPreFlightClickGuard();

  titlebarWidget = createTitlebarAccountButton(() => {
    void syncAccountStatus(true).then(() => {
      accountActions.openAccountModal();
    });
  });
  document.body.appendChild(titlebarWidget.host);
  titlebarWidget.alignToHeader();

  window.addEventListener("resize", () => titlebarWidget?.alignToHeader());
  let resizeObservedEl = null;
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => titlebarWidget?.alignToHeader()) : null;
  const attachHeaderResizeObserver = () => {
    titlebarWidget?.alignToHeader();
    if (!ro) return;
    const minBtn = document.querySelector('button[title="Thu nhỏ"]');
    const anchorGroup = minBtn ? minBtn.closest(".app-no-drag") : null;
    if (anchorGroup && anchorGroup !== resizeObservedEl) {
      if (resizeObservedEl) ro.unobserve(resizeObservedEl);
      resizeObservedEl = anchorGroup;
      ro.observe(anchorGroup);
    }
  };
  attachHeaderResizeObserver();
  const root = document.getElementById("root");
  if (root) {
    const mo = new MutationObserver(() => attachHeaderResizeObserver());
    mo.observe(root, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), 12000);
  }

  window.addEventListener("keydown", (ev) => {
    if (ev.code === "Escape" && activeModalHandle) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof activeModalHandle.cleanup === "function") activeModalHandle.cleanup();
      else closeActiveModal();
    }
  }, true);

  window.__karamaxAccount = {
    getStatus: () => accountStatus,
    refresh: () => syncAccountStatus(true),
    openAuth: (msg) => accountActions.openAuthModal(msg),
    openAccount: () => accountActions.openAccountModal(),
    openDeviceLimit: (info, devs) => accountActions.openDeviceLimitModal(info, devs),
    openPaywall: (gate) => openPaywallForGate(gate)
  };

  void syncAccountStatus(true).then((st) => {
    if (st?.authenticated && st?.cloudReachable) {
      void accountActions.refreshAccount({ silent: false, quietBanner: true });
    }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initAccountPaywallAddon, { once: true });
} else {
  initAccountPaywallAddon();
}
