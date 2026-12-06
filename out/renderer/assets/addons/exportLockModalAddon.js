// Karamax Premiere-Style Export Lock Modal Addon
// - Immediately pauses preview playback & all DOM <video>/<audio> elements when
//   video export starts so GPU/CPU resources focus 100% on encoding.
// - Opens a full-screen blocking modal dialog (following UI_UX_GUIDELINES.md)
//   preventing all clicks & keyboard shortcuts until export completes or cancels.
// - Displays filename, format spec, live progress bar, elapsed time, and ETA,
//   with native "Hủy xuất" delegation and post-export "Mở thư mục tệp" action.

import { u as useStudioStore } from "../index-BMfrwukX.js";

function formatClock(totalSec) {
  if (!Number.isFinite(totalSec) || totalSec < 0) return "--:--";
  const s = Math.floor(totalSec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function forceStopAllPlayback() {
  try { window.dispatchEvent(new CustomEvent("karastudio:pause")); } catch { /* ignore */ }
  try {
    const st = useStudioStore.getState();
    if (st?.isPlaying && typeof st.setPlayback === "function") st.setPlayback({ isPlaying: false });
  } catch { /* ignore */ }
  try {
    for (const el of document.querySelectorAll("video, audio")) {
      if (el && typeof el.pause === "function" && !el.paused) el.pause();
    }
  } catch { /* ignore */ }
}

function resolveExportSpecSummary(st) {
  const cfg = st?.exportConfig || {};
  const fm = String(cfg.formatMode || "mp4_h264").toLowerCase();
  const codec = fm === "alpha_prores4444" ? "ProRes Alpha" : fm === "alpha_qtrle" ? "QTRLE Alpha" : fm.includes("hevc") ? "HEVC" : "H.264";
  const ext = fm === "alpha_prores4444" || fm.startsWith("mov_") || fm === "alpha_qtrle" ? "MOV" : "MP4";
  const fps = Number(cfg.fps) || 60;
  const resRaw = String(cfg.resolution || "1080p").toLowerCase();
  const resLabel = resRaw.includes("4k") ? "4K" : resRaw.includes("2k") ? "2K" : resRaw.includes("720") ? "720P" : "1080P";
  return {
    ext,
    specText: `${resLabel} · ${fps}fps · ${ext} (${codec})`
  };
}

function resolveExportDisplayFileName(st, ext) {
  const pid = st?.activeProjectId;
  const customMap = st?.exportConfig?.outputNamesByProject;
  if (pid && customMap && typeof customMap[pid] === "string" && customMap[pid].trim()) {
    const base = customMap[pid].trim();
    return /\.(mp4|mov)$/i.test(base) ? base : `${base}.${ext.toLowerCase()}`;
  }
  const activeProj = (st?.projects || []).find((p) => p && p.id === pid);
  const rawName = activeProj?.name || st?.currentVideo?.fileName || "Karamax_Video";
  const clean = String(rawName).replace(/\.[^.]+$/, "");
  return `${clean}.${ext.toLowerCase()}`;
}

function triggerNativeCancelRender() {
  const findCancelBtn = () => {
    const dangerBtns = Array.from(document.querySelectorAll("button.ks-btn-danger"));
    return dangerBtns.find((b) => {
      if (b.getAttribute("data-capcut-cancel-btn") === "true") return false;
      const txt = (b.textContent || "").replace(/\s+/g, " ").trim();
      return /^Hủy xuất$/i.test(txt);
    }) || null;
  };

  const btn = findCancelBtn();
  if (btn) {
    btn.click();
    return true;
  }

  // Fallback: switch right sidebar to Export tab and click native cancel
  const exportTab = Array.from(document.querySelectorAll("button.ks-tab")).find((b) =>
    /Xuất tệp/i.test(b.textContent || "")
  );
  if (exportTab) {
    exportTab.click();
    window.requestAnimationFrame(() => {
      const retryBtn = findCancelBtn();
      if (retryBtn) retryBtn.click();
    });
    return true;
  }
  return false;
}

function createExportModalDom() {
  const backdrop = document.createElement("div");
  backdrop.id = "kmx-export-modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-labelledby", "kmx-em-title-id");

  const modal = document.createElement("div");
  modal.id = "kmx-export-modal";

  const head = document.createElement("div");
  head.className = "kmx-em-head";
  const titleWrap = document.createElement("div");
  titleWrap.className = "kmx-em-title-wrap";
  const dot = document.createElement("span");
  dot.className = "kmx-em-dot";
  const titleEl = document.createElement("span");
  titleEl.id = "kmx-em-title-id";
  titleEl.className = "kmx-em-title";
  titleEl.textContent = "Đang xuất Video";
  titleWrap.appendChild(dot);
  titleWrap.appendChild(titleEl);

  const specEl = document.createElement("span");
  specEl.className = "kmx-em-spec";
  head.appendChild(titleWrap);
  head.appendChild(specEl);

  const body = document.createElement("div");
  body.className = "kmx-em-body";

  const fileEl = document.createElement("div");
  fileEl.className = "kmx-em-file";

  const progressRow = document.createElement("div");
  progressRow.className = "kmx-em-progress-row";
  const stageEl = document.createElement("span");
  stageEl.className = "kmx-em-stage";
  const pctEl = document.createElement("span");
  pctEl.className = "kmx-em-pct";
  pctEl.textContent = "0%";
  progressRow.appendChild(stageEl);
  progressRow.appendChild(pctEl);

  const track = document.createElement("div");
  track.className = "kmx-em-track";
  const bar = document.createElement("div");
  bar.className = "kmx-em-bar";
  track.appendChild(bar);

  const stats = document.createElement("div");
  stats.className = "kmx-em-stats";

  const elapsedBox = document.createElement("div");
  elapsedBox.className = "kmx-em-stat-box";
  const elapsedLbl = document.createElement("span");
  elapsedLbl.className = "kmx-em-stat-label";
  elapsedLbl.textContent = "Đã chạy";
  const elapsedVal = document.createElement("span");
  elapsedVal.className = "kmx-em-stat-val";
  elapsedVal.textContent = "00:00";
  elapsedBox.appendChild(elapsedLbl);
  elapsedBox.appendChild(elapsedVal);

  const etaBox = document.createElement("div");
  etaBox.className = "kmx-em-stat-box";
  const etaLbl = document.createElement("span");
  etaLbl.className = "kmx-em-stat-label";
  etaLbl.textContent = "Còn lại";
  const etaVal = document.createElement("span");
  etaVal.className = "kmx-em-stat-val";
  etaVal.textContent = "--:--";
  etaBox.appendChild(etaLbl);
  etaBox.appendChild(etaVal);

  stats.appendChild(elapsedBox);
  stats.appendChild(etaBox);

  const hintEl = document.createElement("div");
  hintEl.className = "kmx-em-hint";
  hintEl.textContent = "Đã dừng phát xem trước và khóa thao tác để tối ưu hiệu năng mã hóa video.";

  body.appendChild(fileEl);
  body.appendChild(progressRow);
  body.appendChild(track);
  body.appendChild(stats);
  body.appendChild(hintEl);

  const foot = document.createElement("div");
  foot.className = "kmx-em-foot";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "ks-btn ks-btn-danger";
  cancelBtn.textContent = "Hủy xuất";

  const openFolderBtn = document.createElement("button");
  openFolderBtn.type = "button";
  openFolderBtn.className = "ks-btn ks-btn-primary";
  openFolderBtn.textContent = "Mở thư mục tệp";
  openFolderBtn.style.display = "none";

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ks-btn";
  closeBtn.textContent = "Đóng";
  closeBtn.style.display = "none";

  foot.appendChild(cancelBtn);
  foot.appendChild(openFolderBtn);
  foot.appendChild(closeBtn);

  modal.appendChild(head);
  modal.appendChild(body);
  modal.appendChild(foot);
  backdrop.appendChild(modal);

  return {
    backdrop,
    modal,
    titleEl,
    specEl,
    fileEl,
    stageEl,
    pctEl,
    bar,
    elapsedVal,
    etaVal,
    hintEl,
    cancelBtn,
    openFolderBtn,
    closeBtn
  };
}

function initExportLockModal() {
  const ui = createExportModalDom();
  let mode = "closed"; // "closed" | "rendering" | "done"
  let startedAtMs = 0;
  let tickTimer = null;
  let lastProgress = 0;
  let finishedOutputPath = null;
  let cancelRequested = false;

  const stopTimer = () => {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const updateClockTelemetry = () => {
    if (mode !== "rendering" || !startedAtMs) return;
    const elapsedSec = Math.max(0, (Date.now() - startedAtMs) / 1000);
    ui.elapsedVal.textContent = formatClock(elapsedSec);
    if (lastProgress >= 8 && lastProgress < 99 && elapsedSec >= 1.5) {
      const rate = lastProgress / elapsedSec;
      const remSec = Math.max(1, (100 - lastProgress) / Math.max(0.05, rate));
      ui.etaVal.textContent = formatClock(remSec);
    } else {
      ui.etaVal.textContent = "--:--";
    }
  };

  const closeModal = () => {
    stopTimer();
    mode = "closed";
    finishedOutputPath = null;
    cancelRequested = false;
    ui.backdrop.classList.remove("is-open");
    ui.backdrop.removeAttribute("aria-modal");
    ui.modal.classList.remove("is-done");
    ui.modal.classList.remove("ks-modal");
    if (ui.backdrop.parentNode) ui.backdrop.parentNode.removeChild(ui.backdrop);
  };

  const openForRender = (st) => {
    forceStopAllPlayback();
    mode = "rendering";
    startedAtMs = Date.now();
    lastProgress = Math.max(0, Math.min(100, Math.round(Number(st?.renderProgress) || 0)));
    finishedOutputPath = null;
    cancelRequested = false;

    const { ext, specText } = resolveExportSpecSummary(st);
    const fileName = resolveExportDisplayFileName(st, ext);

    ui.modal.classList.remove("is-done");
    ui.titleEl.textContent = "Đang xuất Video";
    ui.specEl.textContent = specText;
    ui.fileEl.textContent = fileName;
    ui.fileEl.title = fileName;
    ui.stageEl.textContent = "Đang khởi tạo bộ mã hóa video...";
    ui.pctEl.textContent = `${lastProgress}%`;
    ui.bar.style.width = `${Math.max(2, lastProgress)}%`;
    ui.elapsedVal.textContent = "00:00";
    ui.etaVal.textContent = "--:--";
    ui.hintEl.textContent = "Đã dừng phát xem trước và khóa thao tác để tối ưu hiệu năng mã hóa video.";

    ui.cancelBtn.style.display = "";
    ui.cancelBtn.disabled = false;
    ui.cancelBtn.textContent = "Hủy xuất";
    ui.openFolderBtn.style.display = "none";
    ui.closeBtn.style.display = "none";

    ui.backdrop.setAttribute("aria-modal", "true");
    ui.modal.classList.add("ks-modal");
    if (!ui.backdrop.parentNode) document.body.appendChild(ui.backdrop);
    ui.backdrop.classList.add("is-open");
    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }

    stopTimer();
    tickTimer = window.setInterval(updateClockTelemetry, 1000);
  };

  const updateProgress = (st) => {
    if (mode !== "rendering") return;
    if (st?.isPlaying) forceStopAllPlayback();
    const pct = Math.max(0, Math.min(100, Math.round(Number(st?.renderProgress) || 0)));
    lastProgress = Math.max(lastProgress, pct);
    ui.pctEl.textContent = `${lastProgress}%`;
    ui.bar.style.width = `${Math.max(2, lastProgress)}%`;
    if (st?.statusBanner && !cancelRequested) {
      ui.stageEl.textContent = String(st.statusBanner);
    }
    updateClockTelemetry();
  };

  const transitionToDone = (st) => {
    stopTimer();
    mode = "done";
    finishedOutputPath = st?.renderedVideoPath || null;
    const elapsedSec = startedAtMs ? Math.max(0, (Date.now() - startedAtMs) / 1000) : 0;

    ui.modal.classList.add("is-done");
    ui.titleEl.textContent = "Xuất Video hoàn tất";
    ui.pctEl.textContent = "100%";
    ui.bar.style.width = "100%";
    ui.elapsedVal.textContent = formatClock(elapsedSec);
    ui.etaVal.textContent = "00:00";

    const shortFile = finishedOutputPath ? String(finishedOutputPath).split(/[\\/]/).pop() : ui.fileEl.textContent;
    if (shortFile) {
      ui.fileEl.textContent = shortFile;
      ui.fileEl.title = finishedOutputPath || shortFile;
    }
    const doneBanner =
      st?.statusBanner && /Đã xuất/i.test(String(st.statusBanner))
        ? String(st.statusBanner)
        : "Đã lưu tệp video thành công.";
    ui.stageEl.textContent = doneBanner;
    ui.hintEl.textContent = "Bạn có thể mở ngay thư mục chứa tệp hoặc đóng hộp thoại để tiếp tục biên tập.";

    ui.cancelBtn.style.display = "none";
    ui.openFolderBtn.style.display = finishedOutputPath ? "" : "none";
    ui.closeBtn.style.display = "";
  };

  // Button actions
  ui.cancelBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (mode !== "rendering" || cancelRequested) return;
    cancelRequested = true;
    ui.cancelBtn.disabled = true;
    ui.cancelBtn.textContent = "Đang hủy...";
    ui.stageEl.textContent = "Đang dừng bộ mã hóa và dọn tệp tạm...";
    triggerNativeCancelRender();
  });

  ui.openFolderBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (finishedOutputPath && window.electronAPI && typeof window.electronAPI.openExplorer === "function") {
      void window.electronAPI.openExplorer(finishedOutputPath);
    }
    closeModal();
  });

  ui.closeBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    closeModal();
  });

  ui.backdrop.addEventListener("mousedown", (ev) => {
    if (mode === "rendering") {
      ev.preventDefault();
      ev.stopPropagation();
    } else if (mode === "done" && ev.target === ui.backdrop) {
      closeModal();
    }
  });

  ui.backdrop.addEventListener("contextmenu", (ev) => {
    if (mode !== "closed") {
      ev.preventDefault();
      ev.stopPropagation();
    }
  });

  ui.backdrop.addEventListener(
    "wheel",
    (ev) => {
      if (mode !== "closed") {
        ev.preventDefault();
        ev.stopPropagation();
      }
    },
    { passive: false }
  );

  // Pause immediately on clicking the native "Xuất MP4 / MOV" button (1 frame ahead!)
  document.addEventListener(
    "click",
    (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('[data-export-submit-btn="true"]') : null;
      if (btn && !btn.disabled) {
        forceStopAllPlayback();
      }
    },
    true
  );

  // Strictly block ALL keyboard input while rendering (Premiere-style hard lock)
  window.addEventListener(
    "keydown",
    (ev) => {
      if (mode === "closed") return;
      if (mode === "done") {
        if (ev.key === "Escape" || ev.key === "Enter") {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          closeModal();
        }
        return;
      }
      // During active render, swallow every key so playback/edit/close cannot fire
      ev.preventDefault();
      ev.stopImmediatePropagation();
    },
    true
  );

  // Sync modal lifecycle with Zustand render state
  useStudioStore.subscribe((st, prev) => {
    if (!st || !prev) return;
    if (st.studioMode !== "single" && mode === "closed") return;

    if (st.isRendering && !prev.isRendering) {
      openForRender(st);
      return;
    }

    if (st.isRendering && mode === "rendering") {
      updateProgress(st);
      return;
    }

    if (!st.isRendering && prev.isRendering && mode === "rendering") {
      if (!cancelRequested && st.renderedVideoPath) {
        transitionToDone(st);
      } else {
        closeModal();
      }
      return;
    }

    if (mode === "done" && st.statusBanner && st.statusBanner !== prev.statusBanner) {
      if (/Đã xuất/i.test(String(st.statusBanner))) {
        ui.stageEl.textContent = String(st.statusBanner);
      }
    }
  });

  // Handle reload/hot-attach if already rendering
  const cur0 = useStudioStore.getState();
  if (cur0 && cur0.isRendering && cur0.studioMode === "single") {
    openForRender(cur0);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initExportLockModal, { once: true });
} else {
  initExportLockModal();
}
