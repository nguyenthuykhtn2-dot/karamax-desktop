// Karamax Account, Web/Google Login & CapCut-Style 5-Gate Paywall DOM Views
// Pure DOM builders — ZERO React tree mutations inside #root.
// CRITICAL: Modals are mounted to document.body ONLY when open and completely
// detached (plus aria-modal stripped) on close so Space/keyboard shortcuts always work.

import { makeModalBackdrop } from "./accountPaywallModal.js";

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function formatDateVi(iso) {
  if (!iso) return "Không giới hạn";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleDateString("vi-VN");
}

export function createTitlebarAccountButton(onClick) {
  const host = el("div");
  host.id = "kmx-account-bar-host";

  const btn = el("button", "kmx-acc-trigger");
  btn.type = "button";
  btn.setAttribute("data-karamax-account-btn", "true");

  const dot = el("span", "kmx-acc-dot");
  const nameEl = el("span", "kmx-acc-name", "Đăng nhập");
  const planEl = el("span", "kmx-acc-plan", "FREE");

  btn.appendChild(dot);
  btn.appendChild(nameEl);
  btn.appendChild(planEl);
  btn.addEventListener("click", onClick);
  host.appendChild(btn);

  function update(status) {
    const authed = Boolean(status?.authenticated && status?.user);
    const isPro = Boolean(status?.isPro);
    dot.className = `kmx-acc-dot ${authed ? "is-ok" : status?.cloudReachable ? "is-warn" : ""}`;
    if (authed) {
      const u = status.user;
      nameEl.textContent = u.displayName || u.email || "Tài khoản";
      planEl.textContent = isPro ? String(status.plan || "PRO").toUpperCase() : "FREE";
      planEl.className = `kmx-acc-plan ${isPro ? "is-pro" : ""}`;
      btn.title = `${u.email} · Gói: ${isPro ? "Karamax Pro" : "Miễn phí"} · Bấm để quản lý tài khoản`;
    } else {
      nameEl.textContent = "Đăng nhập";
      planEl.textContent = "FREE";
      planEl.className = "kmx-acc-plan";
      btn.title = "Đăng nhập Karamax bằng Google, Web hoặc Email";
    }
  }

  function alignToHeader() {
    const minBtn = document.querySelector('button[title="Thu nhỏ"]');
    const anchorGroup = minBtn ? minBtn.closest(".app-no-drag") : null;
    if (anchorGroup) {
      const rect = anchorGroup.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const top = Math.max(4, Math.round(rect.top + (rect.height - 22) / 2));
        const right = Math.max(120, Math.round(window.innerWidth - rect.left + 8));
        host.style.top = `${top}px`;
        host.style.right = `${right}px`;
        host.style.display = "inline-flex";
        return;
      }
    }
    host.style.top = "5px";
    host.style.right = "108px";
    host.style.display = "inline-flex";
  }

  return { host, update, alignToHeader };
}

export function renderAuthModal({ status, reasonMsg = "", onClose, actions }) {
  const { backdrop, modal, body } = makeModalBackdrop("Đăng nhập tài khoản Karamax", "", onClose, false);
  let activeTab = "login";
  let stopPollFn = null;

  const cleanupClose = () => {
    if (typeof stopPollFn === "function") {
      stopPollFn();
      stopPollFn = null;
    }
    onClose();
  };
  modal.querySelector(".kmx-ap-close").onclick = cleanupClose;

  if (reasonMsg) {
    body.appendChild(el("div", "kmx-ap-alert is-info", reasonMsg));
  }

  const feedbackEl = el("div", "kmx-ap-alert");
  feedbackEl.style.display = "none";
  const showFeedback = (text, kind = "") => {
    feedbackEl.textContent = text;
    feedbackEl.className = `kmx-ap-alert ${kind ? `is-${kind}` : ""}`;
    feedbackEl.style.display = text ? "block" : "none";
  };

  // Primary 1-Click Browser / Google Login Handoff
  const browserBtn = el("button", "kmx-ap-btn kmx-ap-btn-primary kmx-ap-btn-lg", "Tiếp tục với Google / Trình duyệt Web");
  browserBtn.type = "button";
  const browserHint = el(
    "p",
    "kmx-ap-sub",
    "Mở trang đăng nhập Karamax trên trình duyệt máy bạn (hỗ trợ Google & tạo tài khoản mới) rồi tự đồng bộ lại vào ứng dụng."
  );

  browserBtn.addEventListener("click", async () => {
    if (typeof stopPollFn === "function") {
      stopPollFn();
      stopPollFn = null;
      browserBtn.textContent = "Tiếp tục với Google / Trình duyệt Web";
      showFeedback("Đã hủy phiên chờ trình duyệt.", "");
      return;
    }
    browserBtn.disabled = true;
    showFeedback("Đang khởi tạo phiên đăng nhập trình duyệt...", "info");
    const res = await actions.startBrowserLogin({
      onWaiting: (stopFn) => {
        stopPollFn = stopFn;
        browserBtn.disabled = false;
        browserBtn.textContent = "Đang chờ xác nhận trên trình duyệt... (Bấm để hủy)";
        showFeedback("Đã mở trình duyệt. Hãy hoàn tất đăng nhập bằng Google hoặc Email trên web — ứng dụng sẽ tự nhận ngay!", "info");
      },
      onSuccess: () => {
        stopPollFn = null;
        cleanupClose();
      },
      onError: (msg) => {
        stopPollFn = null;
        browserBtn.disabled = false;
        browserBtn.textContent = "Tiếp tục với Google / Trình duyệt Web";
        showFeedback(msg, "err");
      }
    });
    if (!res?.ok && !stopPollFn) {
      browserBtn.disabled = false;
    }
  });

  body.appendChild(browserBtn);
  body.appendChild(browserHint);
  body.appendChild(el("div", "kmx-ap-divider", "hoặc đăng nhập trực tiếp bằng Email"));

  // Inline Email Login / Register Tabs
  const tabs = el("div", "kmx-ap-tabs");
  const loginTab = el("button", "kmx-ap-tab is-active", "Đăng nhập");
  const regTab = el("button", "kmx-ap-tab", "Đăng ký mới");
  loginTab.type = "button";
  regTab.type = "button";
  tabs.appendChild(loginTab);
  tabs.appendChild(regTab);
  body.appendChild(tabs);

  const form = el("form");
  form.style.display = "flex";
  form.style.flexDirection = "column";
  form.style.gap = "8px";

  const nameField = el("div", "kmx-ap-field");
  nameField.style.display = "none";
  nameField.appendChild(el("label", "kmx-ap-label", "Tên hiển thị (tùy chọn)"));
  const nameInput = el("input", "kmx-ap-input");
  nameInput.type = "text";
  nameInput.placeholder = "VD: Studio Nguyễn";
  nameField.appendChild(nameInput);

  const emailField = el("div", "kmx-ap-field");
  emailField.appendChild(el("label", "kmx-ap-label", "Email"));
  const emailInput = el("input", "kmx-ap-input");
  emailInput.type = "email";
  emailInput.required = true;
  emailInput.placeholder = "ban@example.com";
  emailField.appendChild(emailInput);

  const passField = el("div", "kmx-ap-field");
  passField.appendChild(el("label", "kmx-ap-label", "Mật khẩu (tối thiểu 6 ký tự)"));
  const passInput = el("input", "kmx-ap-input");
  passInput.type = "password";
  passInput.required = true;
  passInput.minLength = 6;
  passInput.placeholder = "••••••";
  passField.appendChild(passInput);

  const submitBtn = el("button", "kmx-ap-btn kmx-ap-btn-lg", "Đăng nhập bằng Email");
  submitBtn.type = "submit";

  const syncTabs = () => {
    loginTab.className = `kmx-ap-tab ${activeTab === "login" ? "is-active" : ""}`;
    regTab.className = `kmx-ap-tab ${activeTab === "register" ? "is-active" : ""}`;
    nameField.style.display = activeTab === "register" ? "flex" : "none";
    submitBtn.textContent = activeTab === "register" ? "Tạo tài khoản miễn phí" : "Đăng nhập bằng Email";
  };
  loginTab.addEventListener("click", () => { activeTab = "login"; syncTabs(); });
  regTab.addEventListener("click", () => { activeTab = "register"; syncTabs(); });

  form.appendChild(nameField);
  form.appendChild(emailField);
  form.appendChild(passField);
  form.appendChild(submitBtn);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    submitBtn.disabled = true;
    showFeedback(activeTab === "register" ? "Đang tạo tài khoản..." : "Đang xác thực...", "info");
    const out = await actions.submitEmailAuth(activeTab, {
      email: emailInput.value.trim(),
      password: passInput.value,
      displayName: nameInput.value.trim()
    });
    submitBtn.disabled = false;
    if (out?.ok) {
      cleanupClose();
    } else {
      showFeedback(out?.message || out?.error || "Đăng nhập thất bại.", "err");
    }
  });

  body.appendChild(form);
  body.appendChild(feedbackEl);

  // Collapsible Cloud Server Endpoint Config (for Local RTX 3060 Beta vs Production Cloud)
  const details = el("details", "kmx-ap-details");
  details.appendChild(el("summary", "", `Máy chủ kết nối: ${status?.cloudApiUrl || "http://127.0.0.1:4000"} (${status?.cloudReachable ? "Sẵn sàng" : "Chưa kết nối"})`));
  const srvBox = el("div", "kmx-ap-section");
  const urlRow = el("div", "kmx-ap-row");
  const urlInput = el("input", "kmx-ap-input is-mono");
  urlInput.style.flex = "1";
  urlInput.value = status?.cloudApiUrl || "http://127.0.0.1:4000";
  const saveUrlBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm", "Lưu URL");
  saveUrlBtn.type = "button";
  saveUrlBtn.addEventListener("click", async () => {
    saveUrlBtn.disabled = true;
    const out = await actions.saveCloudConfig({ cloudApiUrl: urlInput.value.trim() });
    saveUrlBtn.disabled = false;
    showFeedback(out?.cloudReachable ? "Đã kết nối máy chủ Karamax thành công." : "Đã lưu URL (máy chủ chưa phản hồi).", out?.cloudReachable ? "ok" : "err");
  });
  urlRow.appendChild(urlInput);
  urlRow.appendChild(saveUrlBtn);
  srvBox.appendChild(urlRow);
  details.appendChild(srvBox);
  body.appendChild(details);

  const rtWrap = el("div", "kmx-ap-row");
  rtWrap.appendChild(el("span", "kmx-ap-sub", "Tách nhạc nền chạy miễn phí trên máy tính của bạn:"));
  const openRtBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm", "Gói tách nhạc Local");
  openRtBtn.type = "button";
  openRtBtn.addEventListener("click", () => {
    cleanupClose();
    window.dispatchEvent(new CustomEvent("karamax:openSetupWizard"));
  });
  const openUpdBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm", "Cập nhật");
  openUpdBtn.type = "button";
  openUpdBtn.addEventListener("click", () => {
    cleanupClose();
    window.dispatchEvent(new CustomEvent("karamax:openUpdateModal"));
  });
  rtWrap.appendChild(openRtBtn);
  rtWrap.appendChild(openUpdBtn);
  body.appendChild(rtWrap);

  return { backdrop, cleanup: cleanupClose };
}

export function renderAccountModal({ status, onClose, actions }) {
  const user = status?.user || {};
  const isPro = Boolean(status?.isPro);
  const { backdrop, modal, body } = makeModalBackdrop(
    "Tài khoản & Bản quyền Karamax",
    isPro ? String(status.plan || "PRO").toUpperCase() : "FREE",
    onClose,
    true
  );

  const feedbackEl = el("div", "kmx-ap-alert");
  feedbackEl.style.display = "none";
  const showMsg = (txt, kind = "") => {
    feedbackEl.textContent = txt;
    feedbackEl.className = `kmx-ap-alert ${kind ? `is-${kind}` : ""}`;
    feedbackEl.style.display = txt ? "block" : "none";
  };

  // Profile summary
  const profSec = el("div", "kmx-ap-section");
  const row1 = el("div", "kmx-ap-row");
  row1.appendChild(el("strong", "", user.displayName || user.email || "Người dùng Karamax"));
  row1.appendChild(el("span", `kmx-acc-plan ${isPro ? "is-pro" : ""}`, isPro ? "KARAMAX PRO" : "MIỄN PHÍ"));
  profSec.appendChild(row1);
  profSec.appendChild(el("div", "kmx-ap-sub", `${user.email || ""} · Mã gói: ${user.shortOrderCode || "—"}`));

  const metaRow = el("div", "kmx-ap-row");
  const expiryText = isPro
    ? `Hạn gói: ${formatDateVi(status?.license?.planExpiresAt || user.planExpiresAt)} · Offline: còn ${status?.license?.offlineDaysLeft ?? 0} ngày`
    : `AI Đồng bộ hôm nay: ${Number(user.aiUsedToday || 0)} / ${user.freeAiDailyLimit || 20} bài dùng thử`;
  metaRow.appendChild(el("span", "kmx-ap-sub kmx-ap-mono", expiryText));
  profSec.appendChild(metaRow);
  body.appendChild(profSec);

  // Cloud AI Sync Mode toggle (for hybrid Local RTX vs Cloud testing)
  const modeSec = el("div", "kmx-ap-section");
  modeSec.appendChild(el("div", "kmx-ap-section-title", "Kết nối máy chủ AI & Bản quyền"));
  const modeRow = el("div", "kmx-ap-row");
  modeRow.appendChild(el("span", "", "Chạy AI Đồng bộ qua Karamax Cloud Server"));
  const cloudToggle = document.createElement("input");
  cloudToggle.type = "checkbox";
  cloudToggle.checked = Boolean(status?.useCloudAlign);
  cloudToggle.addEventListener("change", async () => {
    await actions.saveCloudConfig({ useCloudAlign: cloudToggle.checked });
    showMsg(cloudToggle.checked ? "Đã bật chế độ AI Đồng bộ qua Cloud Server." : "Đã chuyển về chế độ AI cục bộ (Dev).", "ok");
  });
  modeRow.appendChild(cloudToggle);
  modeSec.appendChild(modeRow);

  const urlRow = el("div", "kmx-ap-row");
  const urlInput = el("input", "kmx-ap-input is-mono");
  urlInput.style.flex = "1";
  urlInput.value = status?.cloudApiUrl || "http://127.0.0.1:4000";
  const saveUrlBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm", "Lưu URL");
  saveUrlBtn.type = "button";
  saveUrlBtn.addEventListener("click", async () => {
    const out = await actions.saveCloudConfig({ cloudApiUrl: urlInput.value.trim() });
    showMsg(out?.cloudReachable ? "Máy chủ sẵn sàng." : "Đã lưu URL nhưng chưa kết nối được máy chủ.", out?.cloudReachable ? "ok" : "err");
  });
  urlRow.appendChild(urlInput);
  urlRow.appendChild(saveUrlBtn);
  modeSec.appendChild(urlRow);
  body.appendChild(modeSec);

  // Active Devices
  const devSec = el("div", "kmx-ap-section");
  devSec.appendChild(el("div", "kmx-ap-section-title", `Thiết bị đang kích hoạt (${(status?.devices || []).length})`));
  const devs = Array.isArray(status?.devices) ? status.devices : [];
  if (devs.length === 0) {
    devSec.appendChild(el("div", "kmx-ap-sub", "Chưa có thiết bị nào được đồng bộ."));
  } else {
    for (const d of devs) {
      const dRow = el("div", "kmx-ap-row");
      const isCur = d.device_hash === status?.deviceHash;
      dRow.appendChild(el("span", "kmx-ap-mono", `${d.device_name || "Windows PC"}${isCur ? " (Máy này)" : ""}`));
      const revBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm", "Gỡ máy");
      revBtn.type = "button";
      revBtn.addEventListener("click", async () => {
        revBtn.disabled = true;
        const r = await actions.resetDevice(d.device_hash);
        if (r?.ok) {
          onClose();
          actions.openAccountModal();
        } else {
          revBtn.disabled = false;
          showMsg(r?.message || "Không thể gỡ thiết bị.", "err");
        }
      });
      dRow.appendChild(revBtn);
      devSec.appendChild(dRow);
    }
  }
  body.appendChild(devSec);
  body.appendChild(feedbackEl);

  const foot = el("div", "kmx-ap-foot");
  const footRow = el("div", "kmx-ap-foot-row");
  if (!isPro) {
    const upBtn = el("button", "kmx-ap-btn kmx-ap-btn-primary", "Nâng cấp Karamax Pro");
    upBtn.type = "button";
    upBtn.addEventListener("click", () => {
      onClose();
      actions.openUpgradeModal();
    });
    footRow.appendChild(upBtn);
  }
  const rtBtn = el("button", "kmx-ap-btn", "Gói tách nhạc Local");
  rtBtn.type = "button";
  rtBtn.addEventListener("click", () => {
    onClose();
    window.dispatchEvent(new CustomEvent("karamax:openSetupWizard"));
  });
  const updBtn = el("button", "kmx-ap-btn", "Cập nhật");
  updBtn.type = "button";
  updBtn.addEventListener("click", () => {
    onClose();
    window.dispatchEvent(new CustomEvent("karamax:openUpdateModal"));
  });
  const refBtn = el("button", "kmx-ap-btn", "Làm mới gói");
  refBtn.type = "button";
  refBtn.addEventListener("click", async () => {
    refBtn.disabled = true;
    const r = await actions.refreshAccount();
    refBtn.disabled = false;
    if (r?.ok) {
      onClose();
      actions.openAccountModal();
    } else {
      showMsg(r?.message || "Không thể làm mới gói.", "err");
    }
  });
  const outBtn = el("button", "kmx-ap-btn kmx-ap-btn-danger", "Đăng xuất");
  outBtn.type = "button";
  outBtn.addEventListener("click", async () => {
    await actions.logout();
    onClose();
  });
  footRow.appendChild(rtBtn);
  footRow.appendChild(updBtn);
  footRow.appendChild(refBtn);
  footRow.appendChild(outBtn);
  foot.appendChild(footRow);
  modal.appendChild(foot);

  return { backdrop, cleanup: onClose };
}
