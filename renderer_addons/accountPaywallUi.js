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

function formatDateTimeVi(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function getInitials(name, email) {
  const src = String(name || "").trim();
  if (src) {
    const words = src.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return (words[0][0] + words[words.length - 1][0]).toUpperCase();
    }
    return src.slice(0, 2).toUpperCase();
  }
  const mail = String(email || "").trim();
  return mail ? mail.slice(0, 2).toUpperCase() : "KM";
}

function formatPlatformLabel(rawPlatform) {
  const p = String(rawPlatform || "").trim().toLowerCase();
  if (p === "win32" || p === "windows") return "Windows";
  if (p === "darwin" || p === "macos") return "macOS";
  if (p === "linux") return "Linux";
  return rawPlatform ? String(rawPlatform) : "Desktop";
}

function parseDeviceInfo(dev) {
  const rawName = String(dev?.device_name || "").trim();
  const match = rawName.match(/\s*\((win32|windows|darwin|macos|linux)\)\s*$/i);
  const cleanName = (match ? rawName.slice(0, match.index).trim() : rawName) || "Máy tính";
  const inferredPlatform = dev?.platform || (match ? match[1] : "");
  return {
    name: cleanName,
    platform: formatPlatformLabel(inferredPlatform)
  };
}

function isolateInputHotkeys(inputEl) {
  if (!inputEl) return;
  for (const evt of ["keydown", "keyup", "keypress"]) {
    inputEl.addEventListener(evt, (ev) => {
      if (evt === "keydown" && ev.key === "Escape") return;
      ev.stopPropagation();
    });
  }
}

function makeInlineSvg(pathsHtml, size = 13) {
  const span = el("span", "kmx-ap-ico");
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${pathsHtml}</svg>`;
  return span;
}

function makeToggleSwitch(checked, onChange) {
  const label = el("label", "kmx-ap-switch");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = Boolean(checked);
  const track = el("span", "kmx-ap-switch-track");
  input.addEventListener("change", () => onChange(input.checked, input));
  label.appendChild(input);
  label.appendChild(track);
  return { label, input };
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
    if (document.querySelector('[data-preview-collapse-hud-btn="true"]') || document.fullscreenElement) {
      return;
    }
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

  // Brand hero banner at top of Login modal
  const authBanner = el("div", "kmx-ap-brand-banner");
  const authBannerImg = document.createElement("img");
  authBannerImg.className = "kmx-ap-brand-banner-img";
  authBannerImg.src = "./assets/karamax-splash.png";
  authBannerImg.alt = "Karamax — AI Karaoke Workstation";
  authBanner.appendChild(authBannerImg);
  body.appendChild(authBanner);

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
  isolateInputHotkeys(nameInput);
  nameField.appendChild(nameInput);

  const emailField = el("div", "kmx-ap-field");
  emailField.appendChild(el("label", "kmx-ap-label", "Email"));
  const emailInput = el("input", "kmx-ap-input");
  emailInput.type = "email";
  emailInput.required = true;
  emailInput.placeholder = "ban@example.com";
  isolateInputHotkeys(emailInput);
  emailField.appendChild(emailInput);

  const passField = el("div", "kmx-ap-field");
  passField.appendChild(el("label", "kmx-ap-label", "Mật khẩu (tối thiểu 6 ký tự)"));
  const passInput = el("input", "kmx-ap-input");
  passInput.type = "password";
  passInput.required = true;
  passInput.minLength = 6;
  passInput.placeholder = "••••••";
  isolateInputHotkeys(passInput);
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
      if (out.deviceLimitInfo) {
        actions.openDeviceLimitModal?.(out.deviceLimitInfo, out.devices);
      }
    } else {
      showFeedback(out?.message || out?.error || "Đăng nhập thất bại.", "err");
    }
  });

  body.appendChild(form);
  body.appendChild(feedbackEl);

  // Collapsible Cloud Server Endpoint Config (dev builds only — hidden on commercial client builds)
  if (!status?.isCommercialBuild) {
    const details = el("details", "kmx-ap-details");
    details.appendChild(el("summary", "", `Máy chủ kết nối: ${status?.cloudApiUrl || "http://127.0.0.1:4000"} (${status?.cloudReachable ? "Sẵn sàng" : "Chưa kết nối"})`));
    const srvBox = el("div", "kmx-ap-section");
    const urlRow = el("div", "kmx-ap-row");
    const urlInput = el("input", "kmx-ap-input is-mono");
    urlInput.style.flex = "1";
    urlInput.value = status?.cloudApiUrl || "http://127.0.0.1:4000";
    isolateInputHotkeys(urlInput);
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
  }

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
  const cloudOk = Boolean(status?.cloudReachable);
  const { backdrop, modal, body } = makeModalBackdrop(
    "Tài khoản & Bản quyền Karamax",
    "",
    onClose,
    true
  );
  modal.classList.add("is-account");

  const feedbackEl = el("div", "kmx-ap-alert");
  feedbackEl.style.display = "none";
  const showMsg = (txt, kind = "") => {
    feedbackEl.textContent = txt;
    feedbackEl.className = `kmx-ap-alert ${kind ? `is-${kind}` : ""}`;
    feedbackEl.style.display = txt ? "block" : "none";
  };

  // 1) Profile & License Hero Card
  const heroCard = el("div", `kmx-acc-hero${isPro ? " is-pro" : ""}`);
  const heroTop = el("div", "kmx-acc-hero-top");

  const avatar = el("div", `kmx-acc-avatar${isPro ? " is-pro" : ""}`, getInitials(user.displayName, user.email));
  const ident = el("div", "kmx-acc-ident");
  ident.appendChild(el("div", "kmx-acc-display", user.displayName || user.email || "Người dùng Karamax"));
  if (user.email) {
    ident.appendChild(el("div", "kmx-acc-email", user.email));
  }

  const heroRight = el("div", "kmx-acc-hero-right");
  heroRight.appendChild(
    el("span", `kmx-acc-plan kmx-acc-plan-lg ${isPro ? "is-pro" : ""}`, isPro ? "KARAMAX PRO" : "MIỄN PHÍ")
  );
  const refreshBtn = el("button", "kmx-ap-icon-btn");
  refreshBtn.type = "button";
  refreshBtn.title = "Làm mới trạng thái gói từ máy chủ";
  refreshBtn.appendChild(
    makeInlineSvg('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>', 12)
  );
  refreshBtn.appendChild(el("span", "", "Làm mới"));
  refreshBtn.addEventListener("click", async () => {
    refreshBtn.disabled = true;
    const r = await actions.refreshAccount();
    refreshBtn.disabled = false;
    if (r?.ok) {
      onClose();
      actions.openAccountModal();
    } else {
      showMsg(r?.message || "Không thể làm mới thông tin bản quyền.", "err");
    }
  });
  heroRight.appendChild(refreshBtn);

  heroTop.appendChild(avatar);
  heroTop.appendChild(ident);
  heroTop.appendChild(heroRight);
  heroCard.appendChild(heroTop);

  // 3-Column License Metrics Strip
  const metrics = el("div", "kmx-acc-metrics");

  const codeCell = el("div", "kmx-acc-metric");
  codeCell.appendChild(el("span", "kmx-acc-metric-k", "Mã gói"));
  const orderCode = String(user.shortOrderCode || "").trim();
  if (orderCode) {
    const codeBtn = el("button", "kmx-acc-code-btn kmx-ap-mono", orderCode);
    codeBtn.type = "button";
    codeBtn.title = "Bấm để sao chép mã gói";
    codeBtn.addEventListener("click", () => {
      navigator.clipboard?.writeText(orderCode).catch(() => {});
      const prev = codeBtn.textContent;
      codeBtn.textContent = "Đã chép ✓";
      setTimeout(() => { codeBtn.textContent = prev; }, 1300);
    });
    codeCell.appendChild(codeBtn);
  } else {
    codeCell.appendChild(el("span", "kmx-acc-metric-v kmx-ap-mono", "—"));
  }

  const expiryCell = el("div", "kmx-acc-metric");
  if (isPro) {
    expiryCell.appendChild(el("span", "kmx-acc-metric-k", "Hạn sử dụng"));
    expiryCell.appendChild(
      el("span", "kmx-acc-metric-v kmx-ap-mono", formatDateVi(status?.license?.planExpiresAt || user.planExpiresAt))
    );
  } else {
    const cleanLimit = Number(user.freeCleanExportDailyLimit ?? status?.freeCleanExportDailyLimit ?? 5);
    const hardLimit = Number(user.freeHardExportDailyLimit ?? status?.freeHardExportDailyLimit ?? 7);
    const exportsUsed = Number(user.freeExportsUsedToday ?? status?.freeExportsUsedToday ?? 0) || 0;
    const cleanUsed = Math.min(cleanLimit, exportsUsed);
    expiryCell.title = `Mỗi ngày gói Miễn phí được xuất ${cleanLimit} bài 1080p không hình mờ, bài ${cleanLimit + 1}–${hardLimit} có hình mờ Karamax (giới hạn cứng ${hardLimit} bài/ngày).`;
    expiryCell.appendChild(el("span", "kmx-acc-metric-k", "Xuất hôm nay"));
    expiryCell.appendChild(
      el("span", "kmx-acc-metric-v kmx-ap-mono", `${exportsUsed}/${hardLimit} (${cleanUsed}/${cleanLimit} sạch)`)
    );
  }

  const trialDays = Number(user.freeTrialDays ?? status?.license?.freeTrialDays ?? 3) || 3;
  const trialExpired = !isPro && Boolean(user.freeTrialExpired || status?.license?.freeTrialExpired);
  const trialDaysLeftRaw = user.freeTrialDaysLeft ?? status?.license?.freeTrialDaysLeft;
  const trialDaysLeft = Number.isFinite(Number(trialDaysLeftRaw)) ? Math.max(0, Number(trialDaysLeftRaw)) : trialDays;

  const offlineCell = el("div", "kmx-acc-metric");
  if (isPro) {
    offlineCell.title = "Khi máy tính mất mạng Internet, bạn vẫn dùng đầy đủ Karamax Pro liên tục tối đa 7 ngày. Mở app khi có mạng sẽ tự gia hạn lại về 7 ngày.";
    offlineCell.appendChild(el("span", "kmx-acc-metric-k", "Dùng ngoại tuyến"));
    const daysLeft = Number(status?.license?.offlineDaysLeft);
    const offlineVal = Number.isFinite(daysLeft) && daysLeft > 0 ? `Tối đa ${daysLeft} ngày` : "Cần đồng bộ";
    offlineCell.appendChild(el("span", "kmx-acc-metric-v kmx-ap-mono", offlineVal));
  } else {
    offlineCell.appendChild(el("span", "kmx-acc-metric-k", "Dùng thử Free"));
    const trialVal = trialExpired ? `Hết hạn ${trialDays} ngày` : `Còn ${trialDaysLeft} / ${trialDays} ngày`;
    const trialValEl = el("span", "kmx-acc-metric-v kmx-ap-mono", trialVal);
    if (trialExpired) trialValEl.style.color = "#f87171";
    offlineCell.appendChild(trialValEl);
  }

  metrics.appendChild(codeCell);
  metrics.appendChild(expiryCell);
  metrics.appendChild(offlineCell);
  heroCard.appendChild(metrics);
  body.appendChild(heroCard);

  if (trialExpired) {
    body.appendChild(
      el(
        "div",
        "kmx-ap-alert is-err",
        `Tài khoản Miễn phí đã hết hạn dùng thử ${trialDays} ngày. Vui lòng nâng cấp Karamax Pro để tiếp tục dùng AI và xuất video không giới hạn.`
      )
    );
  }

  // 2) Active Devices Card
  const devs = Array.isArray(status?.devices) ? status.devices.filter((d) => !d.revoked) : [];
  const maxDevices = Math.max(1, Number(status?.maxDevices) || 2);
  const currentActive = devs.some((d) => d.device_hash === status?.deviceHash);
  const needsSwapToActivate = !currentActive && devs.length >= maxDevices;
  const devSec = el("div", "kmx-ap-section");
  const devHead = el("div", "kmx-acc-sec-head");
  devHead.appendChild(el("span", "kmx-ap-section-title", "Thiết bị đang kích hoạt"));
  devHead.appendChild(el("span", "kmx-acc-count-pill", `${devs.length}/${maxDevices} thiết bị`));
  devSec.appendChild(devHead);

  if (needsSwapToActivate) {
    devSec.appendChild(
      el(
        "div",
        "kmx-ap-alert is-err",
        `Máy này chưa được kích hoạt vì tài khoản đang dùng đủ ${maxDevices}/${maxDevices} thiết bị. Bấm "Đăng xuất máy" ở 1 thiết bị bên dưới để dùng trên máy này.`
      )
    );
  }

  if (devs.length === 0) {
    devSec.appendChild(el("div", "kmx-ap-sub", "Chưa có thiết bị nào được đồng bộ."));
  } else {
    const devList = el("div", "kmx-acc-dev-list");
    for (const d of devs) {
      const isCur = d.device_hash === status?.deviceHash;
      const item = el("div", `kmx-acc-dev-item${isCur ? " is-current" : ""}`);

      const left = el("div", "kmx-acc-dev-left");
      left.appendChild(
        makeInlineSvg('<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>', 14)
      );
      const devInfo = parseDeviceInfo(d);
      const info = el("div", "kmx-acc-dev-info");
      const nameRow = el("div", "kmx-acc-dev-name-row");
      nameRow.appendChild(el("span", "kmx-acc-dev-name", devInfo.name));
      if (isCur) {
        nameRow.appendChild(el("span", "kmx-acc-this-pill", "Máy này"));
      }
      info.appendChild(nameRow);
      const seenLabel = formatDateTimeVi(d.last_seen_at || d.created_at);
      info.appendChild(el("span", "kmx-acc-dev-meta", seenLabel ? `${devInfo.platform} · ${seenLabel}` : devInfo.platform));
      left.appendChild(info);

      const useSwap = needsSwapToActivate && !isCur && typeof actions.swapDevice === "function";
      const revBtn = el(
        "button",
        `kmx-ap-btn kmx-ap-btn-sm ${useSwap ? "kmx-ap-btn-danger" : "kmx-ap-btn-ghost"}`,
        useSwap ? "Đăng xuất máy" : "Gỡ máy"
      );
      revBtn.type = "button";
      revBtn.addEventListener("click", async () => {
        revBtn.disabled = true;
        if (useSwap) revBtn.textContent = "Đang chuyển...";
        const r = useSwap
          ? await actions.swapDevice(d.device_hash, devInfo.name)
          : await actions.resetDevice(d.device_hash);
        if (r?.ok) {
          onClose();
          actions.openAccountModal();
        } else {
          revBtn.disabled = false;
          revBtn.textContent = useSwap ? "Đăng xuất máy" : "Gỡ máy";
          showMsg(r?.message || "Không thể gỡ thiết bị.", "err");
        }
      });

      item.appendChild(left);
      item.appendChild(revBtn);
      devList.appendChild(item);
    }
    devSec.appendChild(devList);
  }
  body.appendChild(devSec);

  // 3) Cloud AI Service Status (dev toggle & custom server URL hidden on commercial builds)
  const modeSec = el("div", "kmx-ap-section");
  const modeHead = el("div", "kmx-acc-sec-head");
  modeHead.appendChild(
    el("span", "kmx-ap-section-title", status?.isCommercialBuild ? "Máy chủ AI Karamax" : "Đồng bộ AI & Máy chủ")
  );
  const statusPill = el("span", `kmx-acc-conn-pill ${cloudOk ? "is-ok" : "is-warn"}`);
  statusPill.appendChild(el("span", `kmx-acc-dot ${cloudOk ? "is-ok" : "is-warn"}`));
  statusPill.appendChild(el("span", "", cloudOk ? "Karamax Cloud sẵn sàng" : "Chưa kết nối Cloud"));
  modeHead.appendChild(statusPill);
  modeSec.appendChild(modeHead);

  if (!status?.isCommercialBuild) {
    const syncRow = el("div", "kmx-acc-toggle-row");
    const syncText = el("div", "kmx-acc-toggle-text");
    syncText.appendChild(el("span", "kmx-acc-toggle-title", "Chạy AI Đồng bộ qua Karamax Cloud Server"));
    syncText.appendChild(el("span", "kmx-acc-toggle-sub", "Tăng tốc canh nhịp lời bài hát trên máy chủ GPU chuyên dụng."));
    const { label: switchEl } = makeToggleSwitch(Boolean(status?.useCloudAlign), async (checked) => {
      await actions.saveCloudConfig({ useCloudAlign: checked });
      showMsg(checked ? "Đã bật chế độ AI Đồng bộ qua Cloud Server." : "Đã chuyển về chế độ AI xử lý cục bộ.", "ok");
    });
    syncRow.appendChild(syncText);
    syncRow.appendChild(switchEl);
    modeSec.appendChild(syncRow);

    // Advanced Server URL tucked cleanly into collapsible details (dev builds only)
    const advDetails = el("details", "kmx-ap-details kmx-acc-adv");
    advDetails.appendChild(el("summary", "", "Cấu hình máy chủ nâng cao"));
    const advInner = el("div", "kmx-acc-adv-body");
    const urlRow = el("div", "kmx-ap-row");
    const urlInput = el("input", "kmx-ap-input is-mono");
    urlInput.style.flex = "1";
    urlInput.value = status?.cloudApiUrl || "http://127.0.0.1:4000";
    urlInput.placeholder = "https://...";
    isolateInputHotkeys(urlInput);
    const saveUrlBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm", "Lưu URL");
    saveUrlBtn.type = "button";
    saveUrlBtn.addEventListener("click", async () => {
      saveUrlBtn.disabled = true;
      const out = await actions.saveCloudConfig({ cloudApiUrl: urlInput.value.trim() });
      saveUrlBtn.disabled = false;
      showMsg(
        out?.cloudReachable ? "Đã lưu và kết nối máy chủ thành công." : "Đã lưu URL nhưng máy chủ chưa phản hồi.",
        out?.cloudReachable ? "ok" : "err"
      );
    });
    urlRow.appendChild(urlInput);
    urlRow.appendChild(saveUrlBtn);
    advInner.appendChild(urlRow);
    advDetails.appendChild(advInner);
    modeSec.appendChild(advDetails);
  }
  body.appendChild(modeSec);

  body.appendChild(feedbackEl);

  // 4) Balanced Footer Bar (Left: System utilities · Right: Upgrade / Logout)
  const foot = el("div", "kmx-ap-foot kmx-acc-foot");
  const footLeft = el("div", "kmx-acc-foot-group");
  const footRight = el("div", "kmx-acc-foot-group");

  const rtBtn = el("button", "kmx-ap-btn kmx-ap-btn-ghost", "Gói tách nhạc Local");
  rtBtn.type = "button";
  rtBtn.addEventListener("click", () => {
    onClose();
    window.dispatchEvent(new CustomEvent("karamax:openSetupWizard"));
  });
  const updBtn = el("button", "kmx-ap-btn kmx-ap-btn-ghost", "Cập nhật");
  updBtn.type = "button";
  updBtn.addEventListener("click", () => {
    onClose();
    window.dispatchEvent(new CustomEvent("karamax:openUpdateModal"));
  });
  footLeft.appendChild(rtBtn);
  footLeft.appendChild(updBtn);

  const expIso = String(status?.license?.planExpiresAt || status?.user?.planExpiresAt || status?.user?.plan_expires_at || "");
  const expMs = expIso ? new Date(expIso).getTime() : 0;
  const daysLeft = expMs > Date.now() ? Math.ceil((expMs - Date.now()) / 86400000) : 0;
  if (!isPro || expMs > 0) {
    const upLabel = !isPro ? "Nâng cấp Pro" : daysLeft <= 120 ? "Nâng cấp gói" : "Gia hạn gói";
    const upBtn = el("button", "kmx-ap-btn kmx-ap-btn-primary", upLabel);
    upBtn.type = "button";
    if (isPro) {
      upBtn.title = "Chọn gói lớn hơn hoặc gia hạn thêm — cộng dồn trực tiếp vào hạn Pro hiện tại";
    }
    upBtn.addEventListener("click", () => {
      onClose();
      actions.openUpgradeModal();
    });
    footRight.appendChild(upBtn);
  }
  const outBtn = el("button", "kmx-ap-btn kmx-ap-btn-danger", "Đăng xuất");
  outBtn.type = "button";
  outBtn.addEventListener("click", async () => {
    await actions.logout();
    onClose();
  });
  footRight.appendChild(outBtn);

  foot.appendChild(footLeft);
  foot.appendChild(footRight);
  modal.appendChild(foot);

  return { backdrop, cleanup: onClose };
}

export function renderDeviceLimitModal({ status, limitInfo, devicesOverride, onClose, actions }) {
  const user = status?.user || {};
  const rawList = Array.isArray(devicesOverride) && devicesOverride.length > 0
    ? devicesOverride
    : Array.isArray(limitInfo?.activeDevices) && limitInfo.activeDevices.length > 0
      ? limitInfo.activeDevices
      : Array.isArray(status?.devices)
        ? status.devices
        : [];
  const activeDevs = rawList.filter((d) => d && !d.revoked && d.device_hash !== status?.deviceHash);
  const maxDevices = Math.max(1, Number(limitInfo?.maxDevices ?? status?.maxDevices) || 2);
  const currentInfo = parseDeviceInfo({ device_name: status?.deviceName || "Máy này" });

  const { backdrop, modal, body } = makeModalBackdrop(
    `Đã đạt giới hạn ${maxDevices} thiết bị`,
    "",
    onClose,
    true
  );
  modal.classList.add("is-account");
  modal.setAttribute("data-karamax-device-limit-modal", "true");

  const feedbackEl = el("div", "kmx-ap-alert");
  feedbackEl.style.display = "none";
  const showMsg = (txt, kind = "") => {
    feedbackEl.textContent = txt;
    feedbackEl.className = `kmx-ap-alert ${kind ? `is-${kind}` : ""}`;
    feedbackEl.style.display = txt ? "block" : "none";
  };

  const who = user.email ? ` (${user.email})` : "";
  body.appendChild(
    el(
      "div",
      "kmx-ap-alert is-err",
      `Tài khoản${who} đang đăng nhập trên ${Math.max(activeDevs.length, maxDevices)}/${maxDevices} thiết bị. Chọn đăng xuất bớt 1 thiết bị bên dưới để tiếp tục sử dụng trên máy này (${currentInfo.name}).`
    )
  );

  const devSec = el("div", "kmx-ap-section");
  const devHead = el("div", "kmx-acc-sec-head");
  devHead.appendChild(el("span", "kmx-ap-section-title", "Chọn thiết bị cần đăng xuất"));
  devHead.appendChild(el("span", "kmx-acc-count-pill", `${activeDevs.length}/${maxDevices} thiết bị`));
  devSec.appendChild(devHead);

  const swapButtons = [];
  if (activeDevs.length === 0) {
    devSec.appendChild(el("div", "kmx-ap-sub", "Không tải được danh sách thiết bị. Vui lòng bấm \"Tải lại\" hoặc thử lại sau."));
  } else {
    const devList = el("div", "kmx-acc-dev-list");
    for (const d of activeDevs) {
      const item = el("div", "kmx-acc-dev-item");
      const left = el("div", "kmx-acc-dev-left");
      left.appendChild(
        makeInlineSvg('<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>', 14)
      );
      const devInfo = parseDeviceInfo(d);
      const info = el("div", "kmx-acc-dev-info");
      const nameRow = el("div", "kmx-acc-dev-name-row");
      nameRow.appendChild(el("span", "kmx-acc-dev-name", devInfo.name));
      info.appendChild(nameRow);
      const seen = formatDateTimeVi(d.last_seen_at || d.created_at);
      info.appendChild(el("span", "kmx-acc-dev-meta", seen ? `${devInfo.platform} · Hoạt động: ${seen}` : devInfo.platform));
      left.appendChild(info);

      const kickBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm kmx-ap-btn-danger", "Đăng xuất máy này");
      kickBtn.type = "button";
      swapButtons.push(kickBtn);
      kickBtn.addEventListener("click", async () => {
        showMsg("", "");
        for (const b of swapButtons) b.disabled = true;
        kickBtn.textContent = "Đang chuyển...";
        const r = await actions.swapDevice(d.device_hash, devInfo.name);
        if (r?.ok && r?.activated) {
          onClose();
          return;
        }
        if (r?.ok && r?.activationError?.code === "DEVICE_LIMIT_REACHED") {
          onClose();
          actions.openDeviceLimitModal?.(r.activationError, r.devices);
          return;
        }
        for (const b of swapButtons) b.disabled = false;
        kickBtn.textContent = "Đăng xuất máy này";
        showMsg(r?.message || r?.activationError?.message || "Không thể đăng xuất thiết bị này.", "err");
      });

      item.appendChild(left);
      item.appendChild(kickBtn);
      devList.appendChild(item);
    }
    devSec.appendChild(devList);
  }

  const maxResets = Number(limitInfo?.maxResets);
  const resets30d = Number(limitInfo?.resets30d ?? 0);
  if (Number.isFinite(maxResets) && maxResets > 0) {
    const leftCount = Math.max(0, maxResets - resets30d);
    devSec.appendChild(
      el("div", "kmx-ap-sub", `Lượt đổi thiết bị trong 30 ngày: ${resets30d}/${maxResets} (còn ${leftCount} lượt).`)
    );
  }
  body.appendChild(devSec);
  body.appendChild(feedbackEl);

  const foot = el("div", "kmx-ap-foot kmx-acc-foot");
  const footLeft = el("div", "kmx-acc-foot-group");
  const footRight = el("div", "kmx-acc-foot-group");

  const signOutBtn = el("button", "kmx-ap-btn kmx-ap-btn-ghost", "Đăng xuất tài khoản");
  signOutBtn.type = "button";
  signOutBtn.addEventListener("click", async () => {
    signOutBtn.disabled = true;
    await actions.logout();
    onClose();
  });
  footLeft.appendChild(signOutBtn);

  if (activeDevs.length === 0) {
    const retryBtn = el("button", "kmx-ap-btn kmx-ap-btn-primary", "Tải lại");
    retryBtn.type = "button";
    retryBtn.addEventListener("click", async () => {
      retryBtn.disabled = true;
      onClose();
      await actions.refreshAccount({ silent: false });
    });
    footRight.appendChild(retryBtn);
  }

  const laterBtn = el("button", "kmx-ap-btn kmx-ap-btn-ghost", "Để sau");
  laterBtn.type = "button";
  laterBtn.addEventListener("click", onClose);
  footRight.appendChild(laterBtn);

  foot.appendChild(footLeft);
  foot.appendChild(footRight);
  modal.appendChild(foot);

  return { backdrop, cleanup: onClose, isDeviceLimitModal: true };
}
