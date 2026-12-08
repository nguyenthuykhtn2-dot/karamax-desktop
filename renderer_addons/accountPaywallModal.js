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

  const { backdrop, modal, body } = makeModalBackdrop(`Mở khóa ${gateLabel}`, "PRO", onClose, true);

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
  planSec.appendChild(el("div", "kmx-ap-section-title", "Gói Karamax Pro — Không giới hạn số bài (Offline 7 ngày)"));
  const grid = el("div", "kmx-ap-plans");
  const mCard = el("div", "kmx-ap-plan-card");
  mCard.appendChild(el("span", "kmx-ap-label", "Karamax Pro Tháng"));
  mCard.appendChild(el("span", "kmx-ap-price", `${formatVnd(proPlan.priceMonthVnd || 99000)} / tháng`));
  mCard.appendChild(el("span", "kmx-ap-sub", `Không giới hạn số bài · 3 tháng: ${formatVnd(proPlan.priceQuarterVnd || 249000)}`));
  const yCard = el("div", "kmx-ap-plan-card is-highlight");
  yCard.appendChild(el("span", "kmx-ap-label", "Karamax Pro Năm (Chỉ ~66k/tháng)"));
  yCard.appendChild(el("span", "kmx-ap-price", `${formatVnd(proPlan.priceYearVnd || 790000)} / năm`));
  yCard.appendChild(el("span", "kmx-ap-sub", "Xuất 4K 60fps sạch · Ưu tiên VIP · Canh nhịp CTC ±20ms"));
  grid.appendChild(mCard);
  grid.appendChild(yCard);
  planSec.appendChild(grid);

  if (authed && status.user?.shortOrderCode) {
    const codeRow = el("div", "kmx-ap-row");
    codeRow.appendChild(el("span", "kmx-ap-sub", "Nội dung chuyển khoản VietQR tự động:"));
    const codeRight = el("div", "kmx-ap-row");
    const codeTag = el("span", "kmx-acc-plan is-pro", status.user.shortOrderCode);
    const copyBtn = el("button", "kmx-ap-btn kmx-ap-btn-sm", "Sao chép");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", () => {
      navigator.clipboard?.writeText(status.user.shortOrderCode).catch(() => {});
      copyBtn.textContent = "Đã chép";
      setTimeout(() => { copyBtn.textContent = "Sao chép"; }, 1400);
    });
    codeRight.appendChild(codeTag);
    codeRight.appendChild(copyBtn);
    codeRow.appendChild(codeRight);
    planSec.appendChild(codeRow);
  }
  body.appendChild(planSec);
  body.appendChild(feedbackEl);

  const foot = el("div", "kmx-ap-foot");
  if (authed) {
    const refreshBtn = el("button", "kmx-ap-btn kmx-ap-btn-primary kmx-ap-btn-lg", "Tôi đã nâng cấp — Kiểm tra & Mở khóa Pro");
    refreshBtn.type = "button";
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      showMsg("Đang đồng bộ trạng thái gói Pro từ máy chủ...", "info");
      const r = await actions.refreshAccount();
      refreshBtn.disabled = false;
      if (r?.isPro) {
        onClose();
      } else {
        showMsg("Tài khoản hiện vẫn ở gói Miễn phí. Nếu bạn vừa chuyển khoản VietQR, vui lòng chờ vài giây rồi bấm lại.", "err");
      }
    });
    foot.appendChild(refreshBtn);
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
    const stripBtn = el(
      "button",
      "kmx-ap-btn kmx-ap-btn-lg",
      "Gỡ tính năng Pro & Xuất MP4 cơ bản (1080p · 30fps · có hình mờ)"
    );
    stripBtn.type = "button";
    stripBtn.addEventListener("click", () => {
      onClose();
      onStripFreeExport();
    });
    foot.appendChild(stripBtn);
  }

  const footRow = el("div", "kmx-ap-foot-row");
  const backBtn = el("button", "kmx-ap-btn", "Quay lại chỉnh sửa");
  backBtn.type = "button";
  backBtn.addEventListener("click", onClose);
  footRow.appendChild(backBtn);
  foot.appendChild(footRow);
  modal.appendChild(foot);

  return { backdrop, cleanup: onClose };
}

export async function runStrippedFreeVideoExport({ useStudioStore, apiJson, setBanner, openPaywallForGate }) {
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
    exportConfig: st.exportConfig || {}
  });
  const activeProj = (st.projects || []).find((p) => p && p.id === st.activeProjectId);
  const customOutName = st.exportConfig?.outputNamesByProject?.[st.activeProjectId] || "";
  const jobId = `free_export_${Date.now()}`;

  useStudioStore.setState({ isRendering: true, renderProgress: 4, renderedVideoPath: null });
  setBanner("Đang xuất MP4 cơ bản (1080p · 30fps · có hình mờ Karamax)...");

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
      forceKaramaxFreeWatermark: true,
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
      setBanner(`Đã xuất MP4 cơ bản (có hình mờ): ${res.data.fileName || res.data.outputPath}`);
    } else if (res.status === 402 && res.data?.code === "PRO_REQUIRED") {
      useStudioStore.setState({ isRendering: false, renderProgress: 0 });
      openPaywallForGate(res.data);
    } else {
      useStudioStore.setState({ isRendering: false, renderProgress: 0 });
      setBanner(`Xuất video lỗi: ${res.data?.error || res.data?.message || "Không xác định"}`);
    }
  } finally {
    clearInterval(pollTimer);
  }
}
