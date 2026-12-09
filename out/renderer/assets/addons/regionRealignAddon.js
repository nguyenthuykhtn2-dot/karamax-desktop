// Karamax Region Realign Modal UX Addon
// Upgrades the "Căn chỉnh nhịp vùng chọn (Closed-Window CTC)" modal without mutating core React VDOM:
// 1. Replaces awkward backdrop-blocked "Lấy Playhead" / seek-only "Nghe" buttons with:
//    - Compact ±0.5s (Shift: ±0.1s) fine-adjustment nudge buttons on Start & End
//    - Full-width "Nghe đoạn chọn" audio preview bar that plays [startSec -> endSec] and auto-stops at endSec
//    - Clickable mini scrub track inside the selected window + live playback clock
// 2. Auto-stops preview playback when the modal closes or AI alignment begins.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const DIALOG_ATTR = "data-kmx-region-realign";
const MIN_GAP_SEC = 0.35;

const PLAY_SVG =
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
const STOP_SVG =
  '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>';

function round2(v) {
  return Math.round(Number(v) * 100) / 100;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function formatClock(sec) {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}

function setReactInputValue(inputEl, nextVal) {
  if (!inputEl) return;
  const str = String(nextVal);
  const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
  if (desc && typeof desc.set === "function") {
    desc.set.call(inputEl, str);
  } else {
    inputEl.value = str;
  }
  inputEl.dispatchEvent(new Event("input", { bubbles: true }));
  inputEl.dispatchEvent(new Event("change", { bubbles: true }));
}

function getLivePlaybackTime() {
  try {
    const st = useStudioStore.getState();
    if (st?.isPlaying) {
      const vid = document.querySelector("video");
      if (vid && !vid.paused && Number.isFinite(vid.currentTime) && vid.readyState >= 1) {
        return Math.max(0, vid.currentTime);
      }
      const auds = document.querySelectorAll("audio");
      for (const aud of auds) {
        if (!aud.paused && Number.isFinite(aud.currentTime) && aud.readyState >= 1) {
          return Math.max(0, aud.currentTime);
        }
      }
    }
    return Math.max(0, Number(st?.currentTime) || 0);
  } catch {
    return 0;
  }
}

function getMaxDurationSec(fallbackEnd) {
  try {
    const d = Number(useStudioStore.getState()?.duration) || 0;
    if (d > 1) return round2(d);
  } catch {
    // ignore
  }
  return Math.max(round2(fallbackEnd) + 60, 3600);
}

// Singleton active preview controller (only one RegionRealignModal can exist at a time)
const previewCtrl = {
  active: false,
  hasSeenPlaying: false,
  startedAt: 0,
  rafId: 0,
  timerId: 0,
  dialog: null,
  startInput: null,
  endInput: null,
  playBtn: null,
  fillEl: null,
  timeEl: null,
  hintEl: null
};

function readBounds() {
  const s = Math.max(0, Number.parseFloat(previewCtrl.startInput?.value) || 0);
  const e = Math.max(s + 0.1, Number.parseFloat(previewCtrl.endInput?.value) || s + 0.5);
  return { startSec: s, endSec: e };
}

function syncPreviewUi(playing, liveTime = null) {
  const { playBtn, fillEl, timeEl, hintEl } = previewCtrl;
  const { startSec, endSec } = readBounds();
  const span = Math.max(0.05, endSec - startSec);

  if (playBtn) {
    playBtn.classList.toggle("is-playing", playing);
    playBtn.innerHTML = playing
      ? `${STOP_SVG}<span>Dừng nghe</span>`
      : `${PLAY_SVG}<span>Nghe đoạn chọn</span>`;
    playBtn.title = playing
      ? "Dừng nghe thử vùng chọn (Space)"
      : "Phát âm thanh từ mốc Bắt đầu đến mốc Kết thúc rồi tự dừng (Space)";
  }

  if (fillEl) {
    if (playing && liveTime !== null) {
      const pct = clamp(((liveTime - startSec) / span) * 100, 0, 100);
      fillEl.style.width = `${pct.toFixed(1)}%`;
    } else {
      fillEl.style.width = "0%";
    }
  }

  if (timeEl) {
    if (playing && liveTime !== null) {
      const clampedT = clamp(liveTime, startSec, endSec);
      timeEl.textContent = `${formatClock(clampedT)} / ${formatClock(endSec)}`;
      timeEl.classList.add("is-live");
    } else {
      timeEl.textContent = `${formatClock(startSec)} → ${formatClock(endSec)}`;
      timeEl.classList.remove("is-live");
    }
  }

  if (hintEl) {
    hintEl.textContent = playing
      ? "Đang phát vùng chọn · tự dừng tại mốc Kết thúc"
      : "Giữ Shift khi bấm ±0.5s để tinh chỉnh ±0.1s";
  }
}

function stopPreview(shouldPauseMedia = false) {
  const wasActive = previewCtrl.active;
  previewCtrl.active = false;
  previewCtrl.hasSeenPlaying = false;
  if (previewCtrl.rafId) {
    cancelAnimationFrame(previewCtrl.rafId);
    previewCtrl.rafId = 0;
  }
  if (previewCtrl.timerId) {
    clearInterval(previewCtrl.timerId);
    previewCtrl.timerId = 0;
  }
  if (shouldPauseMedia && wasActive) {
    try {
      window.dispatchEvent(new CustomEvent("karastudio:pause"));
    } catch {
      // ignore
    }
  }
  syncPreviewUi(false, null);
}

function tickPreview() {
  if (!previewCtrl.active) return;

  // Modal unmounted -> stop immediately
  if (!previewCtrl.dialog || !document.body.contains(previewCtrl.dialog)) {
    stopPreview(true);
    return;
  }

  const st = useStudioStore.getState();
  const { startSec, endSec } = readBounds();

  if (st?.isPlaying) {
    previewCtrl.hasSeenPlaying = true;
  } else if (previewCtrl.hasSeenPlaying || performance.now() - previewCtrl.startedAt > 1800) {
    // External pause or media failed to start
    stopPreview(false);
    return;
  }

  const liveT = getLivePlaybackTime();
  syncPreviewUi(true, liveT);

  if (previewCtrl.hasSeenPlaying && liveT >= endSec - 0.025) {
    stopPreview(true);
    return;
  }

  if (previewCtrl.active) {
    previewCtrl.rafId = requestAnimationFrame(tickPreview);
  }
}

function startPreview(fromSec = null) {
  const st = useStudioStore.getState?.();
  if (!st?.currentVideo && !st?.vocalsPath && !st?.instrumentalPath) return;

  const { startSec, endSec } = readBounds();
  if (endSec <= startSec + 0.05) return;

  const targetStart =
    fromSec !== null && Number.isFinite(fromSec)
      ? clamp(fromSec, startSec, Math.max(startSec, endSec - 0.08))
      : startSec;

  stopPreview(false);
  previewCtrl.active = true;
  previewCtrl.hasSeenPlaying = false;
  previewCtrl.startedAt = performance.now();
  syncPreviewUi(true, targetStart);

  try {
    window.dispatchEvent(new CustomEvent("karastudio:seek", { detail: targetStart }));
    window.dispatchEvent(new CustomEvent("karastudio:play"));
  } catch {
    stopPreview(false);
    return;
  }

  previewCtrl.rafId = requestAnimationFrame(tickPreview);
  // Backup 40ms poll in case tab/window throttles rAF
  previewCtrl.timerId = window.setInterval(() => {
    if (!previewCtrl.active) return;
    if (!previewCtrl.dialog || !document.body.contains(previewCtrl.dialog)) {
      stopPreview(true);
      return;
    }
    const { endSec: curEnd } = readBounds();
    const st = useStudioStore.getState();
    if (st?.isPlaying) previewCtrl.hasSeenPlaying = true;
    const liveT = getLivePlaybackTime();
    if (previewCtrl.hasSeenPlaying && liveT >= curEnd - 0.025) {
      stopPreview(true);
    }
  }, 40);
}

function togglePreview() {
  if (previewCtrl.active) {
    stopPreview(true);
  } else {
    startPreview(null);
  }
}

function makeNudgeGroup(kind, startInput, endInput) {
  const group = document.createElement("div");
  group.className = "kmx-rr-nudge-group";

  const makeBtn = (delta, label) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "kmx-rr-nudge-btn";
    btn.textContent = label;
    btn.title = `${delta < 0 ? "Lùi" : "Tăng"} ${Math.abs(delta)}s (giữ Shift: ±0.1s)`;
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const step = ev.shiftKey ? (delta < 0 ? -0.1 : 0.1) : delta;
      const curStart = Math.max(0, Number.parseFloat(startInput.value) || 0);
      const curEnd = Math.max(curStart + MIN_GAP_SEC, Number.parseFloat(endInput.value) || curStart + 0.5);
      const maxDur = getMaxDurationSec(curEnd);

      if (kind === "start") {
        const next = round2(clamp(curStart + step, 0, Math.max(0, curEnd - MIN_GAP_SEC)));
        setReactInputValue(startInput, next);
      } else {
        const next = round2(clamp(curEnd + step, curStart + MIN_GAP_SEC, maxDur));
        setReactInputValue(endInput, next);
      }
      requestAnimationFrame(() => syncPreviewUi(previewCtrl.active, previewCtrl.active ? getLivePlaybackTime() : null));
    });
    return btn;
  };

  group.appendChild(makeBtn(-0.5, "-0.5s"));
  group.appendChild(makeBtn(0.5, "+0.5s"));
  return group;
}

function enhanceRegionModal(dialog) {
  if (!dialog || dialog.getAttribute(DIALOG_ATTR) === "true") return;
  const well = dialog.querySelector(".ks-well");
  if (!well) return;
  const numInputs = well.querySelectorAll('input[type="number"]');
  if (numInputs.length < 2) return;

  const startInput = numInputs[0];
  const endInput = numInputs[1];
  const startCol = startInput.parentElement;
  const endCol = endInput.parentElement;
  if (!startCol || !endCol) return;

  dialog.setAttribute(DIALOG_ATTR, "true");

  // 1) Append compact ±0.5s (Shift: ±0.1s) nudge pills in Start & End column headers
  const startHead = startCol.firstElementChild;
  const endHead = endCol.firstElementChild;
  if (startHead && !startHead.querySelector(".kmx-rr-nudge-group")) {
    startHead.appendChild(makeNudgeGroup("start", startInput, endInput));
  }
  if (endHead && !endHead.querySelector(".kmx-rr-nudge-group")) {
    endHead.appendChild(makeNudgeGroup("end", startInput, endInput));
  }

  // 2) Append full-width region audio preview bar inside .ks-well
  let bar = well.querySelector(".kmx-rr-preview-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "kmx-rr-preview-bar";

    const topRow = document.createElement("div");
    topRow.className = "kmx-rr-preview-row";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "kmx-rr-play-btn";
    playBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      togglePreview();
    });

    const trackWrap = document.createElement("div");
    trackWrap.className = "kmx-rr-track-wrap";
    trackWrap.title = "Bấm vào thanh để phát thử từ vị trí bất kỳ trong vùng chọn";

    const track = document.createElement("div");
    track.className = "kmx-rr-track";
    const fill = document.createElement("div");
    fill.className = "kmx-rr-track-fill";
    track.appendChild(fill);
    trackWrap.appendChild(track);

    trackWrap.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = clamp((ev.clientX - rect.left) / rect.width, 0, 1);
      const { startSec, endSec } = readBounds();
      startPreview(round2(startSec + frac * (endSec - startSec)));
    });

    const timeEl = document.createElement("span");
    timeEl.className = "kmx-rr-time ks-mono ks-tabular";

    topRow.appendChild(playBtn);
    topRow.appendChild(trackWrap);
    topRow.appendChild(timeEl);

    const hintEl = document.createElement("div");
    hintEl.className = "kmx-rr-hint";

    bar.appendChild(topRow);
    bar.appendChild(hintEl);
    well.appendChild(bar);

    previewCtrl.dialog = dialog;
    previewCtrl.startInput = startInput;
    previewCtrl.endInput = endInput;
    previewCtrl.playBtn = playBtn;
    previewCtrl.fillEl = fill;
    previewCtrl.timeEl = timeEl;
    previewCtrl.hintEl = hintEl;

    // Keep range display synchronized when user types directly OR when React updates preset state via useEffect
    const onInputSync = () => {
      requestAnimationFrame(() =>
        syncPreviewUi(previewCtrl.active, previewCtrl.active ? getLivePlaybackTime() : null)
      );
    };
    startInput.addEventListener("input", onInputSync);
    endInput.addEventListener("input", onInputSync);

    const clockSyncMo = new MutationObserver((muts) => {
      if (previewCtrl.active) return;
      for (const m of muts) {
        const target = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
        if (target && !bar.contains(target)) {
          syncPreviewUi(false, null);
          break;
        }
      }
    });
    clockSyncMo.observe(well, { characterData: true, subtree: true, childList: true });
    requestAnimationFrame(() => syncPreviewUi(false, null));
    setTimeout(() => {
      if (document.body.contains(dialog) && !previewCtrl.active) syncPreviewUi(false, null);
    }, 60);

    // Stop audio preview if user clicks primary AI action buttons or close/cancel
    dialog.addEventListener(
      "click",
      (ev) => {
        const btn = ev.target?.closest?.("button");
        if (!btn) return;
        if (btn.classList.contains("kmx-rr-play-btn") || btn.classList.contains("kmx-rr-nudge-btn")) return;
        const txt = String(btn.textContent || "").trim();
        if (
          btn.title === "Đóng" ||
          txt === "Hủy" ||
          txt.includes("Căn chỉnh CTC") ||
          txt.includes("Nhận diện tự động")
        ) {
          stopPreview(true);
        }
      },
      true
    );

    syncPreviewUi(false, null);
  }
}

function scanForRegionModal() {
  const dialogs = document.querySelectorAll('[role="dialog"]');
  let found = null;
  for (const dlg of dialogs) {
    const head = dlg.querySelector(".ks-modal-head");
    if (head && String(head.textContent || "").includes("Căn chỉnh nhịp vùng chọn")) {
      found = dlg;
      break;
    }
  }
  if (found) {
    enhanceRegionModal(found);
  } else if (previewCtrl.active) {
    stopPreview(true);
    previewCtrl.dialog = null;
  }
}

function initRegionRealignAddon() {
  // Space shortcut inside modal (when not typing in inputs/textarea) triggers bounded region preview
  window.addEventListener(
    "keydown",
    (ev) => {
      if (ev.code !== "Space" || ev.ctrlKey || ev.altKey || ev.metaKey) return;
      const dlg = document.querySelector(`[role="dialog"][${DIALOG_ATTR}="true"]`);
      if (!dlg) return;
      const activeEl = document.activeElement;
      const tag = activeEl?.tagName?.toUpperCase() || "";
      if (tag === "TEXTAREA" || tag === "INPUT" || activeEl?.isContentEditable) return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      togglePreview();
    },
    true
  );

  // Also stop preview immediately if store closes RegionRealignModal
  try {
    useStudioStore.subscribe((st, prev) => {
      if (prev?.isRegionRealignOpen && !st?.isRegionRealignOpen) {
        stopPreview(true);
      }
    });
  } catch {
    // ignore
  }

  let pendingScan = false;
  const mo = new MutationObserver((muts) => {
    if (pendingScan) return;
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    pendingScan = true;
    requestAnimationFrame(() => {
      pendingScan = false;
      scanForRegionModal();
    });
  });
  mo.observe(document.body, { childList: true, subtree: true });
  scanForRegionModal();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initRegionRealignAddon, { once: true });
} else {
  initRegionRealignAddon();
}
