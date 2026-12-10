// Karamax CapCut-Style 5-Gate Paywall Modal & Stripped Free MP4 Export Flow
// Extracted cleanly so every renderer addon module stays well under 500 lines.

import { stripRemovableProFeatures } from "./entitlementPolicy.mjs";

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function formatVnd(n) {
  return `${(Number(n) || 0).toLocaleString("vi-VN")} đ`;
}

function buildVietQrUrl(payment, { amount, orderCode }) {
  const bankCode = String(payment?.bankCode || "").trim();
  const bankAccount = String(payment?.bankAccount || "").trim();
  if (!bankCode || !bankAccount) return "";
  const tpl = String(payment?.qrTemplate || "compact2").trim() || "compact2";
  const qs = new URLSearchParams();
  if (Number(amount) > 0) qs.set("amount", String(Math.round(Number(amount))));
  if (orderCode) qs.set("addInfo", String(orderCode));
  if (payment?.accountName) qs.set("accountName", String(payment.accountName).trim());
  return `https://img.vietqr.io/image/${encodeURIComponent(bankCode)}-${encodeURIComponent(bankAccount)}-${encodeURIComponent(tpl)}.png?${qs.toString()}`;
}

function makeCopyBtn(textToCopy, label = "Sao chép") {
  const btn = el("button", "kmx-ap-btn kmx-ap-btn-sm", label);
  btn.type = "button";
  btn.addEventListener("click", () => {
    const val = typeof textToCopy === "function" ? textToCopy() : textToCopy;
    navigator.clipboard?.writeText(String(val || "")).catch(() => {});
    btn.textContent = "Đã chép";
    setTimeout(() => { btn.textContent = label; }, 1400);
  });
  return btn;
}

export function makeModalBackdrop(titleText, badgeText, onClose, wide = false) {
  const backdrop = el("div", "kmx-ap-backdrop");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  const modal = el("div", wide ? "kmx-ap-modal is-wide ks-modal" : "kmx-ap-modal ks-modal");
  const head = el("div", "kmx-ap-head");
  const headLeft = el("div", "kmx-ap-head-left");
  const headLogo = document.createElement("img");
  headLogo.className = "kmx-ap-head-logo";
  headLogo.src = "./assets/karamax-icon.png";
  headLogo.alt = "Karamax";
  headLeft.appendChild(headLogo);
  headLeft.appendChild(el("span", "kmx-ap-title", titleText));
  if (badgeText) {
    headLeft.appendChild(el("span", "kmx-acc-plan is-pro", badgeText));
  }
  const closeBtn = el("button", "kmx-ap-close", "×");
  closeBtn.type = "button";
  closeBtn.title = "Đóng (Esc)";
  closeBtn.addEventListener("click", onClose);
  head.appendChild(headLeft);
  head.appendChild(closeBtn);
  const body = el("div", "kmx-ap-body");
  modal.appendChild(head);
  modal.appendChild(body);
  backdrop.appendChild(modal);
  backdrop.addEventListener("mousedown", (ev) => {
    if (ev.target === backdrop) onClose();
  });
  return { backdrop, modal, body };
}

export function renderPaywallModal({ status, gateInfo, onClose, onStripFreeExport, actions }) {
  const gateLabel = gateInfo?.gateLabel || "Tính năng Karamax Pro";
  const features = Array.isArray(gateInfo?.features) ? gateInfo.features : [];
  const canStrip = Boolean(gateInfo?.canStripToFreeExport && typeof onStripFreeExport === "function");
  const authed = Boolean(status?.authenticated && status?.user);
  const proPlan = (status?.plans || []).find((p) => p.id === "pro") || {
    priceMonthVnd: 99000,
    priceQuarterVnd: 249000,
    priceYearVnd: 790000
  };

  const readExpiryIso = (st) => String(st?.user?.planExpiresAt || st?.user?.plan_expires_at || st?.license?.planExpiresAt || "");
  const isCurrentPro = Boolean(status?.isPro);
  const currentExpIso = readExpiryIso(status);
  const currentExpMs = currentExpIso ? new Date(currentExpIso).getTime() : 0;
  const headerTitle = gateInfo?.modalTitle || `Mở khóa ${gateLabel}`;
  const { backdrop, modal, body } = makeModalBackdrop(headerTitle, "PRO", onClose, true);

  const feedbackEl = el("div", "kmx-ap-alert");
  feedbackEl.style.display = "none";
  const showMsg = (txt, kind = "") => {
    feedbackEl.textContent = txt;
    feedbackEl.className = `kmx-ap-alert ${kind ? `is-${kind}` : ""}`;
    feedbackEl.style.display = txt ? "block" : "none";
  };

  if (gateInfo?.customMessage) {
    body.appendChild(el("div", "kmx-ap-alert is-info", gateInfo.customMessage));
  } else {
    body.appendChild(
      el(
        "p",
        "kmx-ap-sub",
        "Bạn có thể chỉnh sửa và xem trước tự do. Dự án hiện đang sử dụng các tính năng Karamax Pro sau:"
      )
    );
  }

  if (features.length > 0) {
    const featSec = el("div", "kmx-ap-section");
    featSec.appendChild(el("div", "kmx-ap-section-title", `Tính năng Pro đang dùng (${features.length})`));
    const ul = el("ul", "kmx-ap-feat-list");
    for (const f of features) {
      const li = el("li", "kmx-ap-feat-item");
      li.appendChild(el("span", "kmx-ap-feat-label", f.label || f.id));
      li.appendChild(
        el(
          "span",
          `kmx-ap-feat-tag ${f.removableForFreeExport ? "" : "is-lock"}`,
          f.removableForFreeExport ? "Có thể gỡ" : "Yêu cầu Pro"
        )
      );
      ul.appendChild(li);
    }
    featSec.appendChild(ul);
    body.appendChild(featSec);
  }

  const planSec = el("div", "kmx-ap-section");
  planSec.appendChild(el("div", "kmx-ap-section-title", "Chọn gói Karamax Pro — Không giới hạn số bài (Offline 7 ngày)"));

  const planOptions = [
    {
      id: "month",
      title: "1 Tháng",
      days: 30,
      price: Number(proPlan.priceMonthVnd) || 99000,
      sub: "99k / tháng",
      badge: ""
    },
    {
      id: "quarter",
      title: "3 Tháng",
      days: 90,
      price: Number(proPlan.priceQuarterVnd) || 249000,
      sub: "~83k / tháng",
      badge: "-16%"
    },
    {
      id: "year",
      title: "1 Năm",
      days: 365,
      price: Number(proPlan.priceYearVnd) || 790000,
      sub: "~66k / tháng",
      badge: "PHỔ BIẾN"
    }
  ];
  let selectedPlan = planOptions.find((p) => p.id === gateInfo?.defaultPlanId) || planOptions[2];

  const grid = el("div", "kmx-ap-plans is-three");
  const cardNodes = new Map();
  let updatePaymentView = () => {};

  for (const opt of planOptions) {
    const card = el("button", `kmx-ap-plan-card${opt.id === selectedPlan.id ? " is-selected" : ""}`);
    card.type = "button";
    card.dataset.planId = opt.id;
    const topRow = el("div", "kmx-ap-plan-top");
    topRow.appendChild(el("span", "kmx-ap-label", opt.title));
    if (opt.badge) {
      topRow.appendChild(el("span", `kmx-ap-plan-badge${opt.id === "year" ? " is-hot" : ""}`, opt.badge));
    }
    card.appendChild(topRow);
    card.appendChild(el("span", "kmx-ap-price", formatVnd(opt.price)));
    card.appendChild(el("span", "kmx-ap-plan-sub", opt.sub));
    card.addEventListener("click", () => {
      selectedPlan = opt;
      for (const [id, node] of cardNodes.entries()) {
        node.classList.toggle("is-selected", id === opt.id);
      }
      updatePaymentView();
    });
    cardNodes.set(opt.id, card);
    grid.appendChild(card);
  }
  planSec.appendChild(grid);
  planSec.appendChild(
    el("div", "kmx-ap-plan-perks", "Bao gồm: Xuất 4K 60fps sạch không hình mờ · Không giới hạn bài AI · Ưu tiên VIP · Lưu .ksproj & xuất CapCut/NLE")
  );

  const payment = status?.payment || {};
  const orderCode = String(status?.user?.shortOrderCode || "").trim();
  const hasVietQr = Boolean(payment.vietqrEnabled && payment.bankCode && payment.bankAccount);

  if (authed && orderCode) {
    const qrPanel = el("div", hasVietQr ? "kmx-qr-panel" : "kmx-qr-panel is-no-img");
    let qrImg = null;
    let qrStateEl = null;

    if (hasVietQr) {
      const qrBox = el("div", "kmx-qr-box");
      qrImg = document.createElement("img");
      qrImg.className = "kmx-qr-img";
      qrImg.alt = "Mã VietQR nâng cấp Karamax Pro";
      qrImg.decoding = "async";
      qrStateEl = el("div", "kmx-qr-state", "Đang tạo mã VietQR...");
      qrImg.addEventListener("load", () => {
        qrStateEl.style.display = "none";
        qrImg.style.opacity = "1";
      });
      qrImg.addEventListener("error", () => {
        qrStateEl.textContent = "Không tải được ảnh QR. Vui lòng chuyển khoản theo thông tin bên cạnh.";
        qrStateEl.style.display = "flex";
        qrImg.style.opacity = "0";
      });
      qrBox.appendChild(qrImg);
      qrBox.appendChild(qrStateEl);
      qrPanel.appendChild(qrBox);
    }

    const infoCol = el("div", "kmx-qr-info");
    infoCol.appendChild(
      el("div", "kmx-qr-title", hasVietQr ? "Quét mã VietQR — Kích hoạt Pro tự động" : "Chuyển khoản nâng cấp Karamax Pro tự động")
    );

    const makeKv = (k, vNode) => {
      const row = el("div", "kmx-qr-kv");
      row.appendChild(el("span", "kmx-qr-k", k));
      row.appendChild(vNode);
      return row;
    };

    if (hasVietQr) {
      infoCol.appendChild(makeKv("Ngân hàng", el("span", "kmx-qr-v", String(payment.bankCode).toUpperCase())));
      const accWrap = el("div", "kmx-qr-val-row");
      accWrap.appendChild(el("span", "kmx-qr-v kmx-ap-mono", payment.bankAccount));
      accWrap.appendChild(makeCopyBtn(payment.bankAccount, "Chép"));
      infoCol.appendChild(makeKv("Số tài khoản", accWrap));
      if (payment.accountName) {
        infoCol.appendChild(makeKv("Chủ tài khoản", el("span", "kmx-qr-v", payment.accountName)));
      }
    }

    const amountVal = el("span", "kmx-qr-v kmx-qr-amount kmx-ap-mono", "");
    infoCol.appendChild(makeKv("Số tiền", amountVal));

    const nextExpVal = isCurrentPro ? el("span", "kmx-qr-v kmx-ap-mono", "") : null;
    if (nextExpVal) {
      infoCol.appendChild(makeKv("Hạn mới dự kiến", nextExpVal));
    }

    const codeWrap = el("div", "kmx-qr-val-row");
    codeWrap.appendChild(el("span", "kmx-acc-plan is-pro", orderCode));
    codeWrap.appendChild(makeCopyBtn(orderCode, "Sao chép"));
    infoCol.appendChild(makeKv("Nội dung CK", codeWrap));

    infoCol.appendChild(
      el(
        "div",
        "kmx-qr-note",
        hasVietQr
          ? "Mở app Ngân hàng bất kỳ để quét mã. Sau khi chuyển khoản, phần mềm tự động kích hoạt Pro ngay — không cần bấm xác nhận."
          : "Ghi đúng mã nội dung chuyển khoản trên — phần mềm sẽ tự động nâng cấp Karamax Pro ngay khi nhận tiền."
      )
    );

    qrPanel.appendChild(infoCol);
    planSec.appendChild(qrPanel);

    updatePaymentView = () => {
      amountVal.textContent = `${formatVnd(selectedPlan.price)} (${selectedPlan.title})`;
      if (nextExpVal) {
        const baseMs = currentExpMs > Date.now() ? currentExpMs : Date.now();
        const estDate = new Date(baseMs + selectedPlan.days * 86400000).toLocaleDateString("vi-VN");
        nextExpVal.textContent = `${estDate} (+${selectedPlan.days} ngày)`;
      }
      if (qrImg && qrStateEl) {
        const qrUrl = buildVietQrUrl(payment, { amount: selectedPlan.price, orderCode });
        qrStateEl.textContent = "Đang tạo mã VietQR...";
        qrStateEl.style.display = "flex";
        qrImg.style.opacity = "0";
        qrImg.src = qrUrl;
      }
    };
    updatePaymentView();
  } else if (!authed) {
    planSec.appendChild(
      el("div", "kmx-qr-guest-note", "Đăng nhập tài khoản Karamax để nhận mã VietQR & tự động mở khóa Pro ngay sau khi chuyển khoản.")
    );
  }
  body.appendChild(planSec);
  body.appendChild(feedbackEl);

  const foot = el("div", "kmx-ap-foot");
  let stopAutoPoll = () => {};
  let backBtn = null;

  if (authed) {
    const initialIsPro = isCurrentPro;
    const initialExpiresAt = currentExpIso;

    const liveBar = el("div", "kmx-qr-live-bar");
    const liveDot = el("span", "kmx-qr-live-dot");
    const liveText = el(
      "span",
      "kmx-qr-live-text",
      initialIsPro
        ? "Đang lắng nghe giao dịch VietQR — tự động gia hạn ngay khi nhận chuyển khoản..."
        : "Đang chờ thanh toán VietQR — tự động nâng cấp Karamax Pro ngay khi chuyển khoản thành công..."
    );
    liveBar.appendChild(liveDot);
    liveBar.appendChild(liveText);
    foot.appendChild(liveBar);

    let stopped = false;
    let inFlight = false;
    let pollTimer = null;
    let autoCloseTimer = null;

    const handleUpgraded = (nextStatus) => {
      stopAutoPoll();
      liveBar.classList.add("is-success");
      const nextIso = readExpiryIso(nextStatus);
      const expStr = nextIso ? new Date(nextIso).toLocaleDateString("vi-VN") : "";
      liveText.textContent = initialIsPro
        ? `✓ Đã nhận thanh toán VietQR — Gia hạn Karamax Pro thành công${expStr ? ` (đến ${expStr})` : ""}!`
        : `✓ Đã nhận thanh toán VietQR — Kích hoạt Karamax Pro thành công${expStr ? ` (đến ${expStr})` : ""}!`;
      if (backBtn) {
        backBtn.textContent = "Bắt đầu dùng Karamax Pro";
        backBtn.classList.add("kmx-ap-btn-primary");
      }
      autoCloseTimer = window.setTimeout(() => {
        if (backdrop.isConnected) onClose();
      }, 1800);
    };

    const runSilentCheck = async () => {
      if (stopped || inFlight || !backdrop.isConnected) return;
      inFlight = true;
      try {
        const r = await actions.refreshAccount({ silent: true });
        if (stopped || !backdrop.isConnected) return;
        const upgradedFromFree = !initialIsPro && Boolean(r?.isPro);
        const polledExp = readExpiryIso(r);
        const renewedExpiry =
          initialIsPro &&
          Boolean(r?.isPro) &&
          polledExp !== "" &&
          polledExp !== initialExpiresAt;
        if (upgradedFromFree || renewedExpiry) {
          handleUpgraded(r);
        }
      } catch {
        // transient network error; next interval retries automatically
      } finally {
        inFlight = false;
      }
    };

    const onWindowFocus = () => {
      void runSilentCheck();
    };
    window.addEventListener("focus", onWindowFocus);
    pollTimer = window.setInterval(() => {
      void runSilentCheck();
    }, 3000);

    stopAutoPoll = () => {
      stopped = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (autoCloseTimer) {
        clearTimeout(autoCloseTimer);
        autoCloseTimer = null;
      }
      window.removeEventListener("focus", onWindowFocus);
    };
  } else {
    const loginBtn = el("button", "kmx-ap-btn kmx-ap-btn-primary kmx-ap-btn-lg", "Đăng nhập tài khoản để nâng cấp Karamax Pro");
    loginBtn.type = "button";
    loginBtn.addEventListener("click", () => {
      onClose();
      actions.openAuthModal("Đăng nhập để kích hoạt hoặc nâng cấp Karamax Pro.");
    });
    foot.appendChild(loginBtn);
  }

  if (canStrip) {
    const usedToday = Number(gateInfo?.freeExportsUsedToday ?? status?.freeExportsUsedToday ?? status?.user?.freeExportsUsedToday ?? 0) || 0;
    const cleanLim = Number(gateInfo?.freeCleanExportDailyLimit ?? status?.freeCleanExportDailyLimit ?? 5);
    const hardLim = Number(gateInfo?.freeHardExportDailyLimit ?? status?.freeHardExportDailyLimit ?? 7);
    const needsWm = Boolean(gateInfo?.watermarkRequired || usedToday >= cleanLim);
    const onlyWatermark = features.length === 1 && features[0]?.id === "no_watermark";
    const cleanLeft = Math.max(0, cleanLim - usedToday);
    const nextSlot = Math.min(hardLim, usedToday + 1);
    const stripLabel = !needsWm
      ? `Gỡ tính năng Pro & Xuất MP4 1080p không hình mờ (còn ${cleanLeft}/${cleanLim} lượt sạch hôm nay)`
      : onlyWatermark
        ? `Xuất MP4 1080p có hình mờ Karamax (lượt ${nextSlot}/${hardLim} hôm nay)`
        : `Gỡ tính năng Pro & Xuất MP4 1080p có hình mờ (lượt ${nextSlot}/${hardLim} hôm nay)`;
    const stripBtn = el("button", "kmx-ap-btn kmx-ap-btn-lg", stripLabel);
    stripBtn.type = "button";
    stripBtn.addEventListener("click", () => {
      onClose();
      onStripFreeExport();
    });
    foot.appendChild(stripBtn);
  }

  const footRow = el("div", "kmx-ap-foot-row");
  backBtn = el("button", "kmx-ap-btn", "Quay lại chỉnh sửa");
  backBtn.type = "button";
  backBtn.addEventListener("click", onClose);
  footRow.appendChild(backBtn);
  foot.appendChild(footRow);
  modal.appendChild(foot);

  const safeClose = () => {
    stopAutoPoll();
    onClose();
  };

  return { backdrop, cleanup: safeClose, onCleanup: stopAutoPoll };
}

export async function runStrippedFreeVideoExport({
  useStudioStore,
  apiJson,
  setBanner,
  openPaywallForGate,
  forceWatermark = true,
  onDone = null
}) {
  const st = useStudioStore.getState();
  if (!st?.currentVideo) {
    setBanner("Chưa có video/âm thanh nguồn để xuất.");
    return;
  }
  const timedLines = (Array.isArray(st.lyricsLines) ? st.lyricsLines : []).filter((l) => l && l.hasTiming !== false);
  if (timedLines.length === 0) {
    setBanner("Chưa có câu phụ đề nào được gắn nhịp để xuất video.");
    return;
  }

  const stripped = stripRemovableProFeatures({
    subtitleStyle: st.subtitleStyle || {},
    exportConfig: st.exportConfig || {},
    forceWatermark: Boolean(forceWatermark)
  });
  const activeProj = (st.projects || []).find((p) => p && p.id === st.activeProjectId);
  const customOutName = st.exportConfig?.outputNamesByProject?.[st.activeProjectId] || "";
  const jobId = `free_export_${Date.now()}`;

  useStudioStore.setState({ isRendering: true, renderProgress: 4, renderedVideoPath: null });
  setBanner(
    forceWatermark
      ? "Đang xuất MP4 1080p miễn phí (30fps · có hình mờ Karamax)..."
      : "Đang xuất MP4 1080p miễn phí (30fps · không hình mờ)..."
  );

  const pollTimer = setInterval(async () => {
    try {
      const r = await apiJson(`/api/export/progress?jobId=${encodeURIComponent(jobId)}`);
      if (r.ok && Number.isFinite(Number(r.data?.progress))) {
        useStudioStore.setState({ renderProgress: Number(r.data.progress) });
      }
    } catch {
      // ignore poll errors
    }
  }, 600);

  try {
    const payload = {
      jobId,
      projectId: st.activeProjectId || "",
      videoPath: st.currentVideo.filePath,
      videoWidth: st.currentVideo.width,
      videoHeight: st.currentVideo.height,
      videoFps: st.currentVideo.fps,
      durationSec: st.currentVideo.duration,
      isVertical: Boolean(st.currentVideo.isVertical),
      vocalsPath: st.vocalsPath || null,
      instrumentalPath: st.instrumentalPath || null,
      lyricsLines: timedLines,
      subtitleStyle: stripped.subtitleStyle,
      songTitle: activeProj?.name || st.currentVideo.fileName || "Karamax_Track",
      outputFileName: customOutName || undefined,
      customExportDir: st.exportDir || undefined,
      syncOffsetMs: Number(st.syncOffsetMs || 0),
      resolution: stripped.exportConfig.resolution,
      fps: stripped.exportConfig.fps,
      formatMode: stripped.exportConfig.formatMode,
      forceKaramaxFreeWatermark: Boolean(stripped.exportConfig.forceKaramaxFreeWatermark),
      useBackgroundVideo: Boolean(st.useBackgroundVideo),
      backgroundVideoPath: st.backgroundVideoPath || null,
      backgroundVideoOffset: Number(st.backgroundVideoOffset || 0),
      activeAudioTrack: st.activeAudioTrack || "beat",
      beatVolumeDb: st.beatVolumeDb ?? 0,
      vocalVolumeDb: st.vocalVolumeDb ?? -60,
      isBeatMuted: Boolean(st.isBeatMuted),
      isVocalMuted: Boolean(st.isVocalMuted),
      mainAudioMuted: Boolean(st.mainAudioMuted),
      pitchShift: Number(st.pitchShift || 0),
      externalBeat: st.externalBeat || null,
      extraAudioTracks: Array.isArray(st.extraAudioTracks) ? st.extraAudioTracks : []
    };

    const res = await apiJson("/api/export/render", { method: "POST", body: payload });
    if (res.ok && res.data?.outputPath) {
      useStudioStore.setState({
        isRendering: false,
        renderProgress: 100,
        renderedVideoPath: res.data.outputPath
      });
      onDone?.();
      setBanner(
        stripped.exportConfig.forceKaramaxFreeWatermark
          ? `Đã xuất MP4 1080p miễn phí (có hình mờ): ${res.data.fileName || res.data.outputPath}`
          : `Đã xuất MP4 1080p miễn phí (không hình mờ): ${res.data.fileName || res.data.outputPath}`
      );
    } else if ((res.status === 402 && res.data?.code === "PRO_REQUIRED") || res.status === 429) {
      useStudioStore.setState({ isRendering: false, renderProgress: 0 });
      onDone?.();
      openPaywallForGate(res.data);
    } else {
      useStudioStore.setState({ isRendering: false, renderProgress: 0 });
      setBanner(`Xuất video lỗi: ${res.data?.error || res.data?.message || "Không xác định"}`);
    }
  } finally {
    clearInterval(pollTimer);
  }
}
