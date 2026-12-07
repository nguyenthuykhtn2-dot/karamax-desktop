// Karamax Phase 7 Auto-Update Notification & Mandatory Upgrade UI Addon
// - Pure DOM outside #root; completely detached when closed so Space playback always works.
// - Silently checks /api/updates/status?check=1 on startup; only shows titlebar pill if a newer
//   Ed25519-verified version exists, or opens modal if currentVersion < minClientVersion.

const API_BASE = "http://127.0.0.1:3008";
const DISMISSED_VER_KEY = "karamax_update_dismissed_ver_v1";
const PERIODIC_CHECK_MS = 15 * 60 * 1000;

let activeBackdrop = null;
let uiRefs = null;
let pollTimer = null;
let titlebarPill = null;
let lastSnapshot = null;
let autoInstallOnReady = false;
let applyingUpdate = false;

function getDismissedVersion() {
  try {
    return window.localStorage.getItem(DISMISSED_VER_KEY) || "";
  } catch {
    return "";
  }
}

function setDismissedVersion(ver) {
  try {
    if (ver) window.localStorage.setItem(DISMISSED_VER_KEY, String(ver));
  } catch {
    // ignore storage errors
  }
}

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 ** 3)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 ** 2)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function fmtEta(sec) {
  const s = Number(sec);
  if (!Number.isFinite(s) || s <= 0) return "";
  if (s >= 60) return `còn ~${Math.floor(s / 60)}p ${s % 60}s`;
  return `còn ~${s}s`;
}

async function apiJson(endpoint, opts = {}) {
  const res = await window.fetch(`${API_BASE}${endpoint}`, {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {})
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  return { ok: res.ok && data?.ok !== false, status: res.status, data };
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    void refreshStatus(false);
  }, 600);
}

function closeModal(rememberDismiss = false) {
  stopPolling();
  if (rememberDismiss && lastSnapshot?.check?.updateAvailable && !lastSnapshot?.check?.updateRequired) {
    setDismissedVersion(lastSnapshot.check.latestVersion);
  }
  if (activeBackdrop && activeBackdrop.parentNode) {
    activeBackdrop.parentNode.removeChild(activeBackdrop);
  }
  activeBackdrop = null;
  uiRefs = null;
}

async function triggerApplyUpdate() {
  if (applyingUpdate) return;
  applyingUpdate = true;
  autoInstallOnReady = false;
  if (uiRefs) {
    uiRefs.applyBtn.disabled = true;
    uiRefs.downloadBtn.disabled = true;
    uiRefs.closeFootBtn.disabled = true;
    uiRefs.alert.style.display = "block";
    uiRefs.alert.className = "kmx-upd-alert is-ok";
    uiRefs.alert.textContent = "Đã xác thực xong — đang tự động cài đặt bản mới & mở lại Karamax...";
  }
  const res = await apiJson("/api/updates/apply", {
    method: "POST",
    body: { silent: true, autoLaunch: true }
  });
  if (!res.ok) {
    applyingUpdate = false;
    if (uiRefs) {
      uiRefs.applyBtn.disabled = false;
      uiRefs.closeFootBtn.disabled = false;
      uiRefs.alert.style.display = "block";
      uiRefs.alert.className = "kmx-upd-alert is-err";
      uiRefs.alert.textContent = res.data?.error || "Không thể khởi chạy bộ cài đặt.";
    }
    return;
  }
  // Belt-and-suspenders graceful close if utilityProcess parentPort hasn't closed window yet
  setTimeout(() => {
    try {
      window.electronAPI?.closeWindow?.();
    } catch {
      // ignore
    }
  }, 800);
}

function syncTitlebarPill(snap) {
  const chk = snap?.check || {};
  const show = Boolean(chk.signatureVerified && (chk.updateAvailable || chk.updateRequired));
  if (!show) {
    if (titlebarPill && titlebarPill.parentNode) {
      titlebarPill.parentNode.removeChild(titlebarPill);
    }
    titlebarPill = null;
    return;
  }
  const host = document.getElementById("kmx-account-bar-host");
  if (!host) return;
  if (!titlebarPill) {
    titlebarPill = el("button", "kmx-upd-pill");
    titlebarPill.type = "button";
    titlebarPill.addEventListener("click", () => {
      void openUpdateModal(false);
    });
    host.insertBefore(titlebarPill, host.firstChild);
  }
  titlebarPill.className = `kmx-upd-pill ${chk.updateRequired ? "is-required" : ""}`;
  titlebarPill.textContent = chk.updateRequired
    ? `Cần cập nhật v${chk.latestVersion}`
    : `Bản mới v${chk.latestVersion}`;
  titlebarPill.title = "Bấm để xem chi tiết & cập nhật Karamax (xác thực Ed25519 + SHA-256)";
}

function paintModal(snap) {
  if (!uiRefs || !snap) return;
  const chk = snap.check || {};
  const dl = snap.download || {};
  const curVer = snap.currentVersion || chk.currentVersion || "1.4.0";
  const isBusy = ["downloading", "verifying"].includes(dl.state);
  const isPaused = dl.state === "paused";
  const isReady = dl.state === "ready";

  uiRefs.verText.textContent = `Đang dùng: v${curVer}  →  Mới nhất: v${chk.latestVersion || curVer}`;
  uiRefs.minVerText.textContent = `Tối thiểu: v${chk.minClientVersion || "1.0.1"}`;

  if (chk.updateRequired) {
    uiRefs.badge.textContent = "BẮT BUỘC CẬP NHẬT";
    uiRefs.badge.className = "kmx-upd-badge is-warn";
  } else if (chk.updateAvailable) {
    uiRefs.badge.textContent = "ĐÃ KÝ ED25519";
    uiRefs.badge.className = "kmx-upd-badge is-accent";
  } else if (chk.signatureVerified) {
    uiRefs.badge.textContent = "MỚI NHẤT";
    uiRefs.badge.className = "kmx-upd-badge is-ok";
  } else {
    uiRefs.badge.textContent = chk.reachable ? "CHỮ KÝ LỖI" : "OFFLINE";
    uiRefs.badge.className = "kmx-upd-badge";
  }

  // Release notes
  const notes = Array.isArray(chk.releaseNotes) ? chk.releaseNotes : [];
  if (notes.length > 0 && (chk.updateAvailable || chk.updateRequired)) {
    uiRefs.notesList.style.display = "block";
    uiRefs.notesList.innerHTML = "";
    for (const line of notes) {
      uiRefs.notesList.appendChild(el("li", "", line));
    }
  } else {
    uiRefs.notesList.style.display = "none";
  }

  // Status banner
  if (chk.code === "MANIFEST_SIGNATURE_INVALID" || chk.code === "MANIFEST_UNSIGNED") {
    uiRefs.alert.style.display = "block";
    uiRefs.alert.className = "kmx-upd-alert is-err";
    uiRefs.alert.textContent = chk.error || "Chữ ký Ed25519 của bản cập nhật không hợp lệ — đã chặn để bảo vệ máy tính.";
  } else if (dl.state === "error" && dl.error) {
    uiRefs.alert.style.display = "block";
    uiRefs.alert.className = "kmx-upd-alert is-err";
    uiRefs.alert.textContent = dl.error;
  } else if (chk.updateRequired) {
    uiRefs.alert.style.display = "block";
    uiRefs.alert.className = "kmx-upd-alert is-warn";
    uiRefs.alert.textContent = `Phiên bản hiện tại (v${curVer}) thấp hơn mức tối thiểu (v${chk.minClientVersion}). Vui lòng cập nhật để tiếp tục sử dụng Cloud AI & Bản quyền. Mọi dự án trong %APPDATA%\\KaraStudioAI_Data đều được giữ nguyên.`;
  } else if (isReady) {
    uiRefs.alert.style.display = "block";
    uiRefs.alert.className = "kmx-upd-alert is-ok";
    uiRefs.alert.textContent = applyingUpdate || autoInstallOnReady
      ? `Đã xác thực toàn vẹn Ed25519 + SHA-256 — đang tự động cài đặt & mở lại Karamax v${chk.latestVersion}...`
      : `Đã xác thực toàn vẹn Ed25519 + SHA-256 (${(dl.verifiedSha256 || "").slice(0, 14)}...). Sẵn sàng cài đè mà không mất dữ liệu dự án.`;
  } else if (chk.reachable && chk.signatureVerified && !chk.updateAvailable) {
    uiRefs.alert.style.display = "block";
    uiRefs.alert.className = "kmx-upd-alert is-ok";
    uiRefs.alert.textContent = `Karamax v${curVer} đang là phiên bản mới nhất. AI Cloud & Mẫu VIP luôn tự động cập nhật trực tuyến.`;
  } else if (!chk.reachable && chk.error) {
    uiRefs.alert.style.display = "block";
    uiRefs.alert.className = "kmx-upd-alert";
    uiRefs.alert.textContent = `Không kết nối được máy chủ cập nhật (${chk.error}).`;
  } else {
    uiRefs.alert.style.display = "none";
  }

  // Progress bar
  const showProg = isBusy || isPaused || isReady;
  uiRefs.progressBox.style.display = showProg ? "flex" : "none";
  if (showProg) {
    const pct = Math.max(0, Math.min(100, Number(dl.percent) || 0));
    uiRefs.fill.style.width = `${pct}%`;
    uiRefs.fill.className = `kmx-upd-fill ${isReady ? "is-ok" : isPaused ? "is-warn" : "is-active"}`;
    uiRefs.progressTitle.textContent = dl.message || `Đang tải ${dl.fileName || "bản cập nhật"}...`;
    const meta = [
      dl.totalBytes > 0 ? `${fmtBytes(dl.downloadedBytes)} / ${fmtBytes(dl.totalBytes)}` : "",
      `${pct}%`,
      dl.speedBytesPerSec > 0 ? `${fmtBytes(dl.speedBytesPerSec)}/s` : "",
      fmtEta(dl.etaSec)
    ].filter(Boolean).join(" · ");
    uiRefs.progressMeta.textContent = meta;
  }

  // Buttons
  const canDownload = Boolean(chk.signatureVerified && (chk.updateAvailable || chk.updateRequired) && !isBusy && !isReady);
  uiRefs.downloadBtn.style.display = canDownload ? "inline-flex" : "none";
  uiRefs.downloadBtn.textContent = isPaused ? "Tiếp tục cập nhật" : `OK — Cập nhật v${chk.latestVersion || ""}`;
  uiRefs.pauseBtn.style.display = isBusy && dl.state === "downloading" ? "inline-flex" : "none";
  uiRefs.cancelBtn.style.display = isBusy || isPaused ? "inline-flex" : "none";
  uiRefs.applyBtn.style.display = isReady && !applyingUpdate ? "inline-flex" : "none";
  uiRefs.closeFootBtn.textContent = chk.updateAvailable && !isBusy && !isReady ? "Để sau" : "Đóng";
  uiRefs.checkBtn.disabled = isBusy || applyingUpdate;

  if (isBusy) startPolling();
  else stopPolling();

  if (isReady && autoInstallOnReady && !applyingUpdate) {
    setTimeout(() => {
      void triggerApplyUpdate();
    }, 500);
  }
}

async function refreshStatus(runRemoteCheck = false) {
  const endpoint = runRemoteCheck ? "/api/updates/check" : "/api/updates/status";
  const res = await apiJson(endpoint, { method: runRemoteCheck ? "POST" : "GET" });
  if (!res.data) return null;
  lastSnapshot = res.data;
  syncTitlebarPill(lastSnapshot);
  paintModal(lastSnapshot);
  return lastSnapshot;
}

async function openUpdateModal(runCheck = true) {
  if (activeBackdrop) {
    await refreshStatus(runCheck);
    return;
  }

  const backdrop = el("div", "kmx-upd-backdrop");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) closeModal(true);
  });

  const modal = el("div", "kmx-upd-modal");
  const head = el("div", "kmx-upd-head");
  const title = el("div", "kmx-upd-title", "Cập nhật phần mềm Karamax");
  const badge = el("span", "kmx-upd-badge", "ĐANG KIỂM TRA...");
  title.appendChild(badge);
  const closeBtn = el("button", "kmx-upd-close", "×");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => closeModal(true));
  head.appendChild(title);
  head.appendChild(closeBtn);
  modal.appendChild(head);

  const body = el("div", "kmx-upd-body");
  const verBox = el("div", "kmx-upd-ver-box");
  const verText = el("span", "kmx-upd-mono", "Đang kiểm tra phiên bản...");
  const minVerText = el("span", "kmx-upd-mono kmx-upd-muted", "");
  verBox.appendChild(verText);
  verBox.appendChild(minVerText);
  body.appendChild(verBox);

  body.appendChild(
    el(
      "div",
      "kmx-upd-muted",
      "Cơ chế cập nhật 3 tầng: AI Cloud & Mẫu VIP tự cập nhật trực tuyến; bản cài Desktop luôn được kiểm tra chữ ký Ed25519 và mã băm SHA-256 trước khi chạy."
    )
  );

  const notesList = el("ul", "kmx-upd-notes");
  notesList.style.display = "none";
  body.appendChild(notesList);

  const alert = el("div", "kmx-upd-alert");
  alert.style.display = "none";
  body.appendChild(alert);

  const progressBox = el("div", "kmx-upd-progress");
  progressBox.style.display = "none";
  const progressTitle = el("div", "", "");
  const track = el("div", "kmx-upd-track");
  const fill = el("div", "kmx-upd-fill");
  track.appendChild(fill);
  const progressMeta = el("div", "kmx-upd-mono kmx-upd-muted", "");
  progressBox.appendChild(progressTitle);
  progressBox.appendChild(track);
  progressBox.appendChild(progressMeta);
  body.appendChild(progressBox);
  modal.appendChild(body);

  const foot = el("div", "kmx-upd-foot");
  const checkBtn = el("button", "kmx-upd-btn", "Kiểm tra lại");
  checkBtn.type = "button";
  checkBtn.addEventListener("click", async () => {
    checkBtn.disabled = true;
    await refreshStatus(true);
    checkBtn.disabled = false;
  });

  const actions = el("div", "kmx-upd-actions");
  const closeFootBtn = el("button", "kmx-upd-btn", "Đóng");
  closeFootBtn.type = "button";
  closeFootBtn.addEventListener("click", () => closeModal(true));

  const pauseBtn = el("button", "kmx-upd-btn", "Tạm dừng");
  pauseBtn.type = "button";
  pauseBtn.style.display = "none";
  pauseBtn.addEventListener("click", async () => {
    autoInstallOnReady = false;
    await apiJson("/api/updates/pause", { method: "POST" });
    await refreshStatus(false);
  });

  const cancelBtn = el("button", "kmx-upd-btn kmx-upd-btn-danger", "Hủy");
  cancelBtn.type = "button";
  cancelBtn.style.display = "none";
  cancelBtn.addEventListener("click", async () => {
    autoInstallOnReady = false;
    await apiJson("/api/updates/cancel", { method: "POST" });
    await refreshStatus(false);
  });

  const downloadBtn = el("button", "kmx-upd-btn kmx-upd-btn-primary", "OK — Cập nhật ngay");
  downloadBtn.type = "button";
  downloadBtn.style.display = "none";
  downloadBtn.addEventListener("click", async () => {
    autoInstallOnReady = true;
    downloadBtn.disabled = true;
    const res = await apiJson("/api/updates/download", { method: "POST" });
    downloadBtn.disabled = false;
    if (res.ok) startPolling();
    else autoInstallOnReady = false;
    await refreshStatus(false);
  });

  const applyBtn = el("button", "kmx-upd-btn kmx-upd-btn-primary", "OK — Cài đặt & Mở lại");
  applyBtn.type = "button";
  applyBtn.style.display = "none";
  applyBtn.addEventListener("click", () => {
    void triggerApplyUpdate();
  });

  actions.appendChild(closeFootBtn);
  actions.appendChild(cancelBtn);
  actions.appendChild(pauseBtn);
  actions.appendChild(downloadBtn);
  actions.appendChild(applyBtn);
  foot.appendChild(checkBtn);
  foot.appendChild(actions);
  modal.appendChild(foot);

  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  activeBackdrop = backdrop;
  uiRefs = {
    badge,
    verText,
    minVerText,
    notesList,
    alert,
    progressBox,
    progressTitle,
    fill,
    progressMeta,
    checkBtn,
    closeFootBtn,
    pauseBtn,
    cancelBtn,
    downloadBtn,
    applyBtn
  };

  if (lastSnapshot && !runCheck) paintModal(lastSnapshot);
  else await refreshStatus(true);
}

async function runQuietBackgroundCheck() {
  const snap = await refreshStatus(true);
  const chk = snap?.check;
  if (!chk?.signatureVerified) return;
  if (chk.updateRequired) {
    await openUpdateModal(false);
    return;
  }
  if (chk.updateAvailable && chk.latestVersion && getDismissedVersion() !== String(chk.latestVersion)) {
    await openUpdateModal(false);
  }
}

function initAutoUpdateAddon() {
  window.addEventListener("karamax:openUpdateModal", () => {
    void openUpdateModal(true);
  });
  window.addEventListener(
    "keydown",
    (ev) => {
      if (ev.code === "Escape" && activeBackdrop) {
        ev.preventDefault();
        ev.stopPropagation();
        closeModal(true);
      }
    },
    true
  );

  window.__karamaxAutoUpdate = {
    open: () => openUpdateModal(true),
    close: () => closeModal(true),
    checkNow: () => refreshStatus(true)
  };

  // Auto-notify users inside Karamax on startup and periodically while running
  setTimeout(() => {
    void runQuietBackgroundCheck();
  }, 2400);
  setInterval(() => {
    if (!activeBackdrop && !applyingUpdate) {
      void runQuietBackgroundCheck();
    }
  }, PERIODIC_CHECK_MS);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initAutoUpdateAddon, { once: true });
} else {
  initAutoUpdateAddon();
}
