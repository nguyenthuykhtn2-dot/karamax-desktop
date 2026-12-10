// Karamax Phase 6 Setup Wizard & Compact Local Runtime Manager Addon
// - Pure DOM outside #root; completely detached when closed so Space playback always works.
// - Auto-opens ONLY on clean machines where /api/runtime/status returns needsFirstRunSetup === true.
// - Supports all 3 packs: default_cpu, rtx_roformer, and multilingual_turbo.

const API_BASE = "http://127.0.0.1:3008";
const DISMISS_SESSION_KEY = "kmx_setup_wizard_dismissed_v1";

const COMPACT_PACK_COPY = {
  default_cpu: {
    title: "Gói Mặc định (CPU / DirectML)",
    subtitle: "FFmpeg, Python 3.11, DirectML (Intel/AMD/NVIDIA), UVR-MDX & Spleeter"
  },
  rtx_roformer: {
    title: "Gói Nâng cao GPU NVIDIA",
    subtitle: "PyTorch + ONNX CUDA & Mel-Band RoFormer 11.43 dB (GPU ≥ 6 GB)"
  },
  multilingual_turbo: {
    title: "Gói AI Đa Ngữ Offline",
    subtitle: "Faster-Whisper Large-v3-Turbo nhận diện 99 ngôn ngữ nhạc ngoại"
  }
};

let activeBackdrop = null;
let pollTimer = null;
let selectedPackId = "default_cpu";
let lastPayload = null;
let uiRefs = null;
let inlineErrorMsg = "";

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

function compactCpuName(raw) {
  return String(raw || "PC")
    .replace(/^\d+th\s+Gen\s+/i, "")
    .replace(/\bIntel\(R\)\s+Core\(TM\)\s+/i, "Intel ")
    .replace(/\bAMD\s+Ryzen\s+/i, "Ryzen ")
    .replace(/\s+\d+-Core\s+Processor$/i, "")
    .replace(/\s+CPU\s+@.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function compactGpuName(raw) {
  return String(raw || "")
    .replace(/^NVIDIA\s+GeForce\s+/i, "NVIDIA ")
    .replace(/^AMD\s+Radeon\(TM\)\s+/i, "AMD ")
    .replace(/\s+/g, " ")
    .trim();
}

function isPackInstalled(packId, st) {
  if (packId === "default_cpu") return Boolean(st.defaultCpuReady);
  if (packId === "rtx_roformer") return Boolean(st.rtxRoformerReady);
  if (packId === "multilingual_turbo") return Boolean(st.multilingualTurboReady);
  return false;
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
  inlineErrorMsg = "";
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
    uiRefs.badge.textContent = st.rtxRoformerReady ? "RTX SẴN SÀNG" : "SẴN SÀNG";
    uiRefs.badge.className = "kmx-sw-badge is-ok";
  } else {
    uiRefs.badge.textContent = "CHƯA CÀI";
    uiRefs.badge.className = "kmx-sw-badge is-accent";
  }

  // Single-line compact hardware strip (raw model path moved to tooltip)
  const gpuTxt = hw.hasNvidiaGpu ? `${compactGpuName(hw.gpuName)} (${hw.vramGb} GB)` : "CPU / GPU tích hợp";
  const ramTxt = hw.ramGb ? `${Math.round(hw.ramGb)} GB RAM` : "";
  uiRefs.hwSummary.textContent = [gpuTxt, ramTxt, compactCpuName(hw.cpuModel)].filter(Boolean).join(" · ");
  uiRefs.hwSummary.title = st.modelsRoot ? `Thư mục lưu runtime: ${st.modelsRoot}` : "";

  // VC++ Redist alert
  if (st.vcRedist && !st.vcRedist.installed) {
    uiRefs.vcAlert.style.display = "flex";
    uiRefs.vcText.textContent = `Thiếu Microsoft Visual C++ 2015–2022 (${(st.vcRedist.missingDlls || []).join(", ")}).`;
    uiRefs.vcBtn.onclick = () => openExternalUrl(st.vcRedist.downloadUrl);
  } else {
    uiRefs.vcAlert.style.display = "none";
  }

  // Compact single-row readiness pills (includes Multilingual!)
  uiRefs.pills.innerHTML = "";
  const pillItems = [
    { label: "FFmpeg", ready: Boolean(comps.ffmpeg?.ready) },
    { label: "Python", ready: Boolean(comps.python?.ready) },
    { label: "UVR-MDX", ready: Boolean(comps.uvrInstHq3?.ready && comps.uvrVocFt?.ready && comps.uvrReverbHq?.ready) },
    { label: "GPU RTX", ready: Boolean(comps.pytorchCuda?.ready && comps.roformerCkpt?.ready) },
    { label: "Đa ngữ", ready: Boolean(comps.multilingualTurbo?.ready || st.multilingualTurboReady) }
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
    { id: "default_cpu", totalSizeMb: 461, requiresNvidia: false },
    { id: "rtx_roformer", totalSizeMb: 4039, requiresNvidia: true, minVramGb: 6 },
    { id: "multilingual_turbo", totalSizeMb: 1573, requiresNvidia: false }
  ];

  for (const pack of fallbackPacks) {
    const copy = COMPACT_PACK_COPY[pack.id] || { title: pack.title || pack.id, subtitle: pack.subtitle || "" };
    const installed = isPackInstalled(pack.id, st);
    const card = el("button", `kmx-sw-pack ${selectedPackId === pack.id ? "is-selected" : ""}`);
    card.type = "button";
    card.disabled = isBusy;
    card.addEventListener("click", () => {
      if (isBusy) return;
      selectedPackId = pack.id;
      inlineErrorMsg = "";
      renderStatusIntoModal(lastPayload);
    });

    const top = el("div", "kmx-sw-pack-top");
    const nameWrap = el("span", "kmx-sw-pack-name", copy.title);
    if (st.recommendedPackId === pack.id && !installed) {
      nameWrap.appendChild(el("span", "kmx-sw-badge is-accent", "KHUYÊN DÙNG"));
    }
    if (installed) {
      nameWrap.appendChild(el("span", "kmx-sw-badge is-ok", "ĐÃ CÀI"));
    }
    const sizeLabel = pack.totalSizeMb >= 1000
      ? `~${(pack.totalSizeMb / 1000).toFixed(1)} GB`
      : `~${pack.totalSizeMb} MB`;
    top.appendChild(nameWrap);
    top.appendChild(el("span", "kmx-sw-mono kmx-sw-size", sizeLabel));
    card.appendChild(top);
    card.appendChild(el("div", "kmx-sw-pack-sub", copy.subtitle));

    if (pack.requiresNvidia && !hw.hasNvidiaGpu) {
      card.appendChild(el("div", "kmx-sw-muted", "Máy không có GPU NVIDIA — nên chọn Gói Mặc định."));
    }
    uiRefs.packsWrap.appendChild(card);
  }

  // Progress bar: show ONLY while actively downloading/paused, or for error on the active pack
  const samePackDl = !dl.packId || dl.packId === selectedPackId;
  const showProgress = isBusy || isPaused || (dl.state === "error" && samePackDl && Number(dl.totalBytes) > 0);
  uiRefs.progressBox.style.display = showProgress ? "flex" : "none";
  if (showProgress) {
    const pct = Math.max(0, Math.min(100, Number(dl.percent) || 0));
    uiRefs.barFill.style.width = `${pct}%`;
    uiRefs.barFill.className = `kmx-sw-bar-fill ${isPaused ? "is-warn" : ""}`;

    const stepStr = dl.totalFiles > 0 ? `[${dl.fileIndex}/${dl.totalFiles}] ` : "";
    uiRefs.progressTitle.textContent = `${stepStr}${dl.message || dl.currentFileLabel || "Đang xử lý..."}`;
    const speedTxt = dl.speedBytesPerSec > 0 ? `${fmtBytes(dl.speedBytesPerSec)}/s` : "";
    const etaTxt = fmtEta(dl.etaSec);
    const bytesTxt = dl.totalBytes > 0 ? `${fmtBytes(dl.downloadedBytes)} / ${fmtBytes(dl.totalBytes)}` : "";
    uiRefs.progressMeta.textContent = [bytesTxt, `${pct}%`, speedTxt, etaTxt].filter(Boolean).join(" · ");
  }

  // Single unified feedback banner (never duplicates the progress box on completion)
  const errToShow = inlineErrorMsg || (dl.state === "error" && samePackDl ? dl.error : "");
  if (errToShow) {
    uiRefs.feedback.style.display = "flex";
    uiRefs.feedback.className = "kmx-sw-alert is-err";
    uiRefs.feedback.textContent = errToShow;
  } else if (dl.state === "completed" && samePackDl && !isBusy) {
    uiRefs.feedback.style.display = "flex";
    uiRefs.feedback.className = "kmx-sw-alert is-ok";
    uiRefs.feedback.textContent = "Đã cài đặt & xác thực SHA-256 hoàn tất. Karamax đã sẵn sàng sử dụng!";
  } else {
    uiRefs.feedback.style.display = "none";
  }

  // Footer action buttons
  const selectedInstalled = isPackInstalled(selectedPackId, st);
  uiRefs.primaryBtn.style.display = isBusy ? "none" : "inline-flex";
  uiRefs.primaryBtn.textContent = isPaused
    ? "Tiếp tục tải"
    : selectedInstalled
      ? "Kiểm tra / Tải bổ sung"
      : "Tải & Cài gói đã chọn";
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

  inlineErrorMsg = "";
  const backdrop = el("div", "kmx-sw-backdrop");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.addEventListener("click", (ev) => {
    if (ev.target === backdrop) closeWizard({ markDismissed: true });
  });

  const modal = el("div", "kmx-sw-modal");
  const head = el("div", "kmx-sw-head");
  const titleWrap = el("div", "kmx-sw-title", "Gói Tách Nhạc & AI Local");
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

  const hwBox = el("div", "kmx-sw-hw");
  const hwSummary = el("div", "kmx-sw-mono kmx-sw-hw-line", "Đang quét phần cứng...");
  hwBox.appendChild(hwSummary);
  const pills = el("div", "kmx-sw-pills");
  hwBox.appendChild(pills);
  body.appendChild(hwBox);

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
  const progressTitle = el("div", "kmx-sw-prog-title", "");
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
    inlineErrorMsg = "";
    await apiJson("/api/runtime/verify", { method: "POST" });
    await refreshAndPaint(true);
    verifyBtn.disabled = false;
  });

  const actions = el("div", "kmx-sw-actions");
  const laterBtn = el("button", "kmx-sw-btn", "Đóng");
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

  const primaryBtn = el("button", "kmx-sw-btn kmx-sw-btn-primary", "Tải & Cài gói đã chọn");
  primaryBtn.type = "button";
  primaryBtn.addEventListener("click", async () => {
    primaryBtn.disabled = true;
    inlineErrorMsg = "";
    const res = await apiJson("/api/runtime/download", {
      method: "POST",
      body: { packId: selectedPackId || "default_cpu" }
    });
    primaryBtn.disabled = false;
    if (res.ok) {
      startPolling();
      await refreshAndPaint(false);
    } else {
      inlineErrorMsg = res.data?.error || "Không thể bắt đầu tải gói runtime.";
      renderStatusIntoModal(lastPayload);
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
