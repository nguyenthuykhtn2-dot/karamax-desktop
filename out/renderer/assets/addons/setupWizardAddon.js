// Karamax Phase 6 First-Run Setup Wizard & Resumable Runtime Manager Addon
// - Pure DOM outside #root; completely detached when closed so Space playback always works.
// - Auto-opens ONLY on clean machines where /api/runtime/status returns needsFirstRunSetup === true.
// - Can be opened manually anytime via window.__karamaxSetupWizard.open() or Account modal.

const API_BASE = "http://127.0.0.1:3008";
const DISMISS_SESSION_KEY = "kmx_setup_wizard_dismissed_v1";

let activeBackdrop = null;
let pollTimer = null;
let selectedPackId = "default_cpu";
let lastPayload = null;
let uiRefs = null;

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
  if (s >= 60) {
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `còn ~${m}p ${rem}s`;
  }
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
    void refreshAndPaint(false);
  }, 650);
}

function closeWizard({ markDismissed = false } = {}) {
  stopPolling();
  if (markDismissed) {
    try {
      window.sessionStorage.setItem(DISMISS_SESSION_KEY, "1");
    } catch {
      // ignore
    }
  }
  if (activeBackdrop && activeBackdrop.parentNode) {
    activeBackdrop.parentNode.removeChild(activeBackdrop);
  }
  activeBackdrop = null;
  uiRefs = null;
}

function openExternalUrl(url) {
  if (window.electronAPI?.openExternal) {
    window.electronAPI.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function renderStatusIntoModal(payload) {
  if (!uiRefs || !payload) return;
  const st = payload.status || {};
  const hw = st.hardware || {};
  const comps = st.components || {};
  const dl = payload.download || {};
  const packs = Array.isArray(payload.packs) ? payload.packs : [];

  const isBusy = ["downloading", "verifying", "extracting"].includes(dl.state);
  const isPaused = dl.state === "paused";

  // Header badge
  if (st.coreReady) {
    uiRefs.badge.textContent = st.rtxRoformerReady ? "RTX STUDIO SẴN SÀNG" : "SẴN SÀNG";
    uiRefs.badge.className = "kmx-sw-badge is-ok";
  } else {
    uiRefs.badge.textContent = "CHƯA CÀI RUNTIME";
    uiRefs.badge.className = "kmx-sw-badge is-accent";
  }

  // Hardware strip
  const gpuTxt = hw.hasNvidiaGpu ? `${hw.gpuName} (${hw.vramGb} GB VRAM)` : "CPU / GPU tích hợp";
  uiRefs.hwSummary.textContent = `${hw.cpuModel || "PC"} · ${hw.ramGb || 0} GB RAM · ${gpuTxt}`;
  uiRefs.hwPath.textContent = `Thư mục lưu model: ${st.modelsRoot || "%LOCALAPPDATA%\\KaraStudioAI\\models"}`;

  // VC++ Redist alert
  if (st.vcRedist && !st.vcRedist.installed) {
    uiRefs.vcAlert.style.display = "flex";
    uiRefs.vcText.textContent = `Thiếu Microsoft Visual C++ 2015-2022 (${(st.vcRedist.missingDlls || []).join(", ")}). Cần cài trước khi tách nhạc AI.`;
    uiRefs.vcBtn.onclick = () => openExternalUrl(st.vcRedist.downloadUrl);
  } else {
    uiRefs.vcAlert.style.display = "none";
  }

  // Component readiness pills
  uiRefs.pills.innerHTML = "";
  const pillItems = [
    { label: "FFmpeg", ready: Boolean(comps.ffmpeg?.ready) },
    { label: "Python 3.11", ready: Boolean(comps.python?.ready) },
    { label: "UVR-MDX (3 models)", ready: Boolean(comps.uvrInstHq3?.ready && comps.uvrVocFt?.ready && comps.uvrReverbHq?.ready) },
    { label: "RTX RoFormer GPU", ready: Boolean(comps.pytorchCuda?.ready && comps.roformerCkpt?.ready) }
  ];
  for (const item of pillItems) {
    const p = el("span", `kmx-sw-pill ${item.ready ? "is-ready" : ""}`);
    p.appendChild(el("span", "kmx-sw-pill-dot"));
    p.appendChild(el("span", "", item.label));
    uiRefs.pills.appendChild(p);
  }

  // Pack selection cards
  uiRefs.packsWrap.innerHTML = "";
  const fallbackPacks = packs.length > 0 ? packs : [
    {
      id: "default_cpu",
      title: "Gói Mặc định (CPU / DirectML — Mọi máy tính)",
      subtitle: "Gồm FFmpeg, Python 3.11 ONNX Runtime và 3 model tách nhạc UVR-MDX-NET",
      totalSizeMb: 480,
      requiresNvidia: false
    },
    {
      id: "rtx_roformer",
      title: "Gói Nâng cao GPU NVIDIA RTX (Studio SOTA)",
      subtitle: "Bổ sung PyTorch CUDA + Mel-Band RoFormer 11.43 dB (tách vocal siêu sạch cho RTX >= 6GB)",
      totalSizeMb: 3500,
      requiresNvidia: true,
      minVramGb: 6
    }
  ];

  for (const pack of fallbackPacks) {
    const card = el("button", `kmx-sw-pack ${selectedPackId === pack.id ? "is-selected" : ""}`);
    card.type = "button";
    card.disabled = isBusy;
    card.addEventListener("click", () => {
      if (isBusy) return;
      selectedPackId = pack.id;
      renderStatusIntoModal(lastPayload);
    });

    const top = el("div", "kmx-sw-pack-top");
    const nameWrap = el("span", "kmx-sw-pack-name", pack.title);
    if (st.recommendedPackId === pack.id) {
      nameWrap.appendChild(el("span", "kmx-sw-badge is-accent", "KHUYÊN DÙNG"));
    }
    if ((pack.id === "default_cpu" && st.defaultCpuReady) || (pack.id === "rtx_roformer" && st.rtxRoformerReady)) {
      nameWrap.appendChild(el("span", "kmx-sw-badge is-ok", "ĐÃ CÀI"));
    }
    const sizeLabel = pack.totalSizeMb >= 1000
      ? `~${(pack.totalSizeMb / 1000).toFixed(1)} GB`
      : `~${pack.totalSizeMb} MB`;
    top.appendChild(nameWrap);
    top.appendChild(el("span", "kmx-sw-mono", sizeLabel));
    card.appendChild(top);
    card.appendChild(el("div", "kmx-sw-pack-sub", pack.subtitle || ""));

    if (pack.requiresNvidia && !hw.hasNvidiaGpu) {
      card.appendChild(el("div", "kmx-sw-muted", "Lưu ý: Máy hiện không phát hiện card NVIDIA RTX — nên chọn Gói Mặc định CPU."));
    }
    uiRefs.packsWrap.appendChild(card);
  }

  // Progress / feedback box
  const showProgress = isBusy || isPaused || dl.state === "completed" || dl.state === "error";
  uiRefs.progressBox.style.display = showProgress ? "flex" : "none";
  if (showProgress) {
    const pct = Math.max(0, Math.min(100, Number(dl.percent) || 0));
    uiRefs.barFill.style.width = `${pct}%`;
    uiRefs.barFill.className = `kmx-sw-bar-fill ${dl.state === "completed" ? "is-ok" : isPaused ? "is-warn" : ""}`;

    const stepStr = dl.totalFiles > 0 ? `[${dl.fileIndex}/${dl.totalFiles}] ` : "";
    uiRefs.progressTitle.textContent = `${stepStr}${dl.message || dl.currentFileLabel || "Đang xử lý..."}`;
    const speedTxt = dl.speedBytesPerSec > 0 ? `${fmtBytes(dl.speedBytesPerSec)}/s` : "";
    const etaTxt = fmtEta(dl.etaSec);
    const bytesTxt = dl.totalBytes > 0 ? `${fmtBytes(dl.downloadedBytes)} / ${fmtBytes(dl.totalBytes)}` : "";
    uiRefs.progressMeta.textContent = [bytesTxt, `${pct}%`, speedTxt, etaTxt].filter(Boolean).join(" · ");
  }

  if (dl.state === "error" && dl.error) {
    uiRefs.feedback.style.display = "flex";
    uiRefs.feedback.className = "kmx-sw-alert is-err";
    uiRefs.feedback.textContent = dl.error;
  } else if (dl.state === "completed") {
    uiRefs.feedback.style.display = "flex";
    uiRefs.feedback.className = "kmx-sw-alert is-ok";
    uiRefs.feedback.textContent = "Đã cài đặt & kiểm tra toàn vẹn SHA-256 thành công. Bạn có thể tách nhạc ngay bây giờ!";
  } else {
    uiRefs.feedback.style.display = "none";
  }

  // Footer action buttons
  uiRefs.primaryBtn.style.display = isBusy ? "none" : "inline-flex";
  uiRefs.primaryBtn.textContent = isPaused ? "Tiếp tục tải" : (st.coreReady ? "Tải / Bổ sung gói đã chọn" : "Tải & Cài đặt ngay");
  uiRefs.pauseBtn.style.display = isBusy && dl.state === "downloading" ? "inline-flex" : "none";
  uiRefs.cancelBtn.style.display = isBusy || isPaused ? "inline-flex" : "none";
  uiRefs.verifyBtn.disabled = isBusy;
  uiRefs.laterBtn.textContent = st.coreReady ? "Đóng" : "Để sau";

  if (isBusy) startPolling();
  else stopPolling();
}

async function refreshAndPaint(forceRefresh = false) {
  const res = await apiJson(`/api/runtime/status${forceRefresh ? "?refresh=1" : ""}`);
  if (!res.ok) return null;
  lastPayload = res.data;
  if (!selectedPackId && res.data?.status?.recommendedPackId) {
    selectedPackId = res.data.status.recommendedPackId;
  }
  renderStatusIntoModal(lastPayload);
  return lastPayload;
}

async function openWizard() {
  if (activeBackdrop) {
    await refreshAndPaint(true);
    return;
  }

  const backdrop = el("div", "kmx-sw-backdrop");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) closeWizard({ markDismissed: true });
  });

  const modal = el("div", "kmx-sw-modal");
  const head = el("div", "kmx-sw-head");
  const titleWrap = el("div", "kmx-sw-title", "Cài đặt Gói Tách Nhạc Local (First-Run)");
  const badge = el("span", "kmx-sw-badge", "ĐANG KIỂM TRA...");
  titleWrap.appendChild(badge);
  const closeBtn = el("button", "kmx-sw-close", "×");
  closeBtn.type = "button";
  closeBtn.title = "Đóng";
  closeBtn.addEventListener("click", () => closeWizard({ markDismissed: true }));
  head.appendChild(titleWrap);
  head.appendChild(closeBtn);
  modal.appendChild(head);

  const body = el("div", "kmx-sw-body");
  body.appendChild(
    el(
      "p",
      "kmx-sw-intro",
      "Karamax tách nhạc nền ngay trên máy tính của bạn (miễn phí, không giới hạn). Tải gói runtime 1 lần duy nhất — hỗ trợ tạm dừng / tiếp tục và kiểm tra mã SHA-256 tự động."
    )
  );

  const hwBox = el("div", "kmx-sw-hw");
  const hwSummary = el("div", "kmx-sw-mono", "Đang quét cấu hình phần cứng...");
  const hwPath = el("div", "kmx-sw-muted", "");
  hwBox.appendChild(hwSummary);
  hwBox.appendChild(hwPath);
  body.appendChild(hwBox);

  const pills = el("div", "kmx-sw-pills");
  body.appendChild(pills);

  const vcAlert = el("div", "kmx-sw-alert is-warn");
  vcAlert.style.display = "none";
  const vcText = el("span", "", "");
  const vcBtn = el("button", "kmx-sw-btn", "Tải VC++ x64");
  vcBtn.type = "button";
  vcAlert.appendChild(vcText);
  vcAlert.appendChild(vcBtn);
  body.appendChild(vcAlert);

  const packsWrap = el("div", "kmx-sw-packs");
  body.appendChild(packsWrap);

  const progressBox = el("div", "kmx-sw-progress-box");
  progressBox.style.display = "none";
  const progressTitle = el("div", "", "");
  const barTrack = el("div", "kmx-sw-bar-track");
  const barFill = el("div", "kmx-sw-bar-fill");
  barTrack.appendChild(barFill);
  const progressMeta = el("div", "kmx-sw-mono kmx-sw-muted", "");
  progressBox.appendChild(progressTitle);
  progressBox.appendChild(barTrack);
  progressBox.appendChild(progressMeta);
  body.appendChild(progressBox);

  const feedback = el("div", "kmx-sw-alert");
  feedback.style.display = "none";
  body.appendChild(feedback);
  modal.appendChild(body);

  const foot = el("div", "kmx-sw-foot");
  const verifyBtn = el("button", "kmx-sw-btn", "Kiểm tra lại");
  verifyBtn.type = "button";
  verifyBtn.addEventListener("click", async () => {
    verifyBtn.disabled = true;
    await apiJson("/api/runtime/verify", { method: "POST" });
    await refreshAndPaint(true);
    verifyBtn.disabled = false;
  });

  const actions = el("div", "kmx-sw-actions");
  const laterBtn = el("button", "kmx-sw-btn", "Để sau");
  laterBtn.type = "button";
  laterBtn.addEventListener("click", () => closeWizard({ markDismissed: true }));

  const pauseBtn = el("button", "kmx-sw-btn", "Tạm dừng");
  pauseBtn.type = "button";
  pauseBtn.style.display = "none";
  pauseBtn.addEventListener("click", async () => {
    await apiJson("/api/runtime/pause", { method: "POST" });
    await refreshAndPaint(false);
  });

  const cancelBtn = el("button", "kmx-sw-btn kmx-sw-btn-danger", "Hủy tải");
  cancelBtn.type = "button";
  cancelBtn.style.display = "none";
  cancelBtn.addEventListener("click", async () => {
    await apiJson("/api/runtime/cancel", { method: "POST" });
    await refreshAndPaint(false);
  });

  const primaryBtn = el("button", "kmx-sw-btn kmx-sw-btn-primary", "Tải & Cài đặt ngay");
  primaryBtn.type = "button";
  primaryBtn.addEventListener("click", async () => {
    primaryBtn.disabled = true;
    const res = await apiJson("/api/runtime/download", {
      method: "POST",
      body: { packId: selectedPackId || "default_cpu" }
    });
    primaryBtn.disabled = false;
    if (res.ok) {
      startPolling();
      await refreshAndPaint(false);
    } else {
      feedback.style.display = "flex";
      feedback.className = "kmx-sw-alert is-err";
      feedback.textContent = res.data?.error || "Không thể bắt đầu tải gói runtime.";
    }
  });

  actions.appendChild(laterBtn);
  actions.appendChild(cancelBtn);
  actions.appendChild(pauseBtn);
  actions.appendChild(primaryBtn);
  foot.appendChild(verifyBtn);
  foot.appendChild(actions);
  modal.appendChild(foot);

  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  activeBackdrop = backdrop;
  uiRefs = {
    badge,
    hwSummary,
    hwPath,
    pills,
    vcAlert,
    vcText,
    vcBtn,
    packsWrap,
    progressBox,
    progressTitle,
    barFill,
    progressMeta,
    feedback,
    verifyBtn,
    laterBtn,
    pauseBtn,
    cancelBtn,
    primaryBtn
  };

  const payload = await refreshAndPaint(true);
  if (payload?.status?.recommendedPackId) {
    selectedPackId = payload.status.recommendedPackId;
    renderStatusIntoModal(payload);
  }
}

async function checkAutoOpenOnStartup() {
  try {
    if (window.sessionStorage.getItem(DISMISS_SESSION_KEY) === "1") return;
  } catch {
    // ignore
  }
  const res = await apiJson("/api/runtime/status");
  if (!res.ok) return;
  lastPayload = res.data;
  if (res.data?.status?.recommendedPackId) {
    selectedPackId = res.data.status.recommendedPackId;
  }
  if (res.data?.status?.needsFirstRunSetup === true) {
    await openWizard();
  }
}

function initSetupWizardAddon() {
  window.addEventListener("karamax:openSetupWizard", () => {
    void openWizard();
  });
  window.addEventListener(
    "keydown",
    (ev) => {
      if (ev.code === "Escape" && activeBackdrop) {
        ev.preventDefault();
        ev.stopPropagation();
        closeWizard({ markDismissed: true });
      }
    },
    true
  );
  window.__karamaxSetupWizard = {
    open: () => openWizard(),
    close: () => closeWizard({ markDismissed: true }),
    refreshStatus: () => refreshAndPaint(true)
  };

  setTimeout(() => {
    void checkAutoOpenOnStartup();
  }, 900);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initSetupWizardAddon, { once: true });
} else {
  initSetupWizardAddon();
}
