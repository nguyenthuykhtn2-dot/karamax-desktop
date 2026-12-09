// Karamax Pro Editing Shortcuts Addon (CapCut / Premiere Workflow)
// Adds non-intrusive editing shortcuts without modifying the frozen UI bundle:
//  - L        : Tua đi nhanh (2.0x -> 3.0x forward shuttle)
//  - K        : Dừng tua nhanh (pause & reset speed to 1.0x)
//  - J        : Tua lùi nhanh (-2x -> -4x -> -8x reverse shuttle)
//  - Q        : Xóa bên trái (trim / cut left side of subtitle line or word at playhead)
//  - W        : Xóa bên phải (trim / cut right side of subtitle line or word at playhead)
//  - Ctrl + + : Phóng to Timeline
//  - Ctrl + - : Thu nhỏ Timeline
// Also appends these shortcuts into the "Phím tắt nhanh — Karamax" Help modal.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const MIN_WORD_DUR = 0.04;
const EDGE_EPS = 0.03;
const REVERSE_TICK_MS = 65;

function round3(n) {
  return Number(Math.max(0, Number(n) || 0).toFixed(3));
}

function formatSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}

function isEditableTarget(target) {
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

function isUiBlockedForShortcuts(st) {
  if (!st || st.studioMode !== "single") return true;
  if (
    st.recordSession?.active ||
    st.isRecordSettingsOpen ||
    st.isRecordShortcutsOpen ||
    st.isSubtitleEditorOpen ||
    st.isRegionRealignOpen ||
    st.isStanzaAnchorOpen ||
    st.isSectionMapOpen ||
    st.isWordTimelineModalOpen
  ) {
    return true;
  }
  if (typeof document !== "undefined") {
    if (document.querySelector('[aria-modal="true"], .ks-modal, .ks-menu')) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1) J / K / L Shuttle Playback Controller
// ---------------------------------------------------------------------------
function createShuttleController() {
  let reverseTimer = null;
  let reverseSpeed = 0;
  let reverseProjectId = null;
  let lastTickMs = 0;
  let forwardShuttleActive = false;
  let isResettingPlayback = false;

  const stopReverse = () => {
    if (reverseTimer !== null) {
      window.clearInterval(reverseTimer);
      reverseTimer = null;
    }
    reverseSpeed = 0;
    reverseProjectId = null;
    lastTickMs = 0;
  };

  const resetPlaybackRateForTabs = (prevProjectId = null, forceResetCurrent = false) => {
    if (isResettingPlayback) return;
    const st = useStudioStore.getState();
    if (!st) return;

    const curRate = Number(st.playbackRate) || 1;
    const needCurrentReset = forceResetCurrent && Math.abs(curRate - 1) > 0.01;
    let nextProjects = null;
    if (prevProjectId && Array.isArray(st.projects)) {
      const idx = st.projects.findIndex(
        (p) => p && p.id === prevProjectId && Math.abs((Number(p.playbackRate) || 1) - 1) > 0.01
      );
      if (idx >= 0) {
        nextProjects = st.projects.map((p, i) => (i === idx ? { ...p, playbackRate: 1 } : p));
      }
    }

    if (!needCurrentReset && !nextProjects) return;
    isResettingPlayback = true;
    try {
      if (needCurrentReset && typeof st.setPlayback === "function") {
        st.setPlayback({ playbackRate: 1 });
      }
      if (nextProjects) {
        useStudioStore.setState({ projects: nextProjects });
      } else if (needCurrentReset) {
        useStudioStore.setState({ playbackRate: 1 });
      }
    } finally {
      isResettingPlayback = false;
    }
  };

  const stopAllAndReset = ({ pause = true, prevProjectId = null, forceResetRate = true } = {}) => {
    const wasActive = reverseTimer !== null || forwardShuttleActive;
    stopReverse();
    forwardShuttleActive = false;
    if (pause && (wasActive || forceResetRate)) {
      window.dispatchEvent(new CustomEvent("karastudio:pause"));
    }
    if (wasActive || forceResetRate || prevProjectId) {
      resetPlaybackRateForTabs(prevProjectId, wasActive || forceResetRate);
    }
  };

  const triggerForwardFast = () => {
    const st = useStudioStore.getState();
    if (!st || !st.currentVideo) return;
    stopReverse();
    const curRate = Number(st.playbackRate) || 1;
    let nextRate = 2;
    if (st.isPlaying && curRate >= 1.95) {
      nextRate = 3;
    }
    forwardShuttleActive = true;
    if (typeof st.setPlayback === "function") {
      st.setPlayback({ playbackRate: nextRate });
    }
    if (!st.isPlaying) {
      window.dispatchEvent(new CustomEvent("karastudio:play"));
    }
    if (typeof st.setStatusBanner === "function") {
      st.setStatusBanner(`Tua đi nhanh ${nextRate.toFixed(1)}x (L · nhấn K để dừng)`);
    }
  };

  const triggerStopShuttle = () => {
    const st = useStudioStore.getState();
    if (!st || !st.currentVideo) return;
    stopAllAndReset({ pause: true, forceResetRate: true });
    if (typeof st.setStatusBanner === "function") {
      st.setStatusBanner("Đã dừng tua nhanh · tốc độ 1.0x (K)");
    }
  };

  const triggerReverseFast = () => {
    const st = useStudioStore.getState();
    if (!st || !st.currentVideo) return;

    forwardShuttleActive = false;
    if (st.isPlaying) {
      window.dispatchEvent(new CustomEvent("karastudio:pause"));
    }
    if (Math.abs((Number(st.playbackRate) || 1) - 1) > 0.01 && typeof st.setPlayback === "function") {
      st.setPlayback({ playbackRate: 1 });
    }

    reverseSpeed = reverseSpeed === 0 ? 2 : reverseSpeed === 2 ? 4 : 8;
    reverseProjectId = st.activeProjectId || null;
    lastTickMs = performance.now();

    if (reverseTimer === null) {
      reverseTimer = window.setInterval(() => {
        const cur = useStudioStore.getState();
        if (
          !cur ||
          !cur.currentVideo ||
          cur.isPlaying ||
          (reverseProjectId && cur.activeProjectId !== reverseProjectId) ||
          isUiBlockedForShortcuts(cur)
        ) {
          stopReverse();
          return;
        }
        const now = performance.now();
        const dt = Math.min(0.25, Math.max(0.01, (now - lastTickMs) / 1000));
        lastTickMs = now;
        const nextSec = round3(Math.max(0, (Number(cur.currentTime) || 0) - dt * reverseSpeed));
        window.dispatchEvent(new CustomEvent("karastudio:seek", { detail: nextSec }));
        window.dispatchEvent(
          new CustomEvent("karastudio:scrollTimeline", { detail: { sec: nextSec, mode: "ensure-visible" } })
        );
        if (nextSec <= 0.001) {
          stopReverse();
          if (typeof cur.setStatusBanner === "function") {
            cur.setStatusBanner("Đã tua về đầu bài 00:00 (J)");
          }
        }
      }, REVERSE_TICK_MS);
    }

    if (typeof st.setStatusBanner === "function") {
      st.setStatusBanner(`Tua lùi nhanh ${reverseSpeed}x (J · nhấn K để dừng)`);
    }
  };

  // Pre-emptively stop shuttle & reset playback rate BEFORE React captures old tab state on click
  document.addEventListener(
    "pointerdown",
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;
      const inTabs =
        target.closest('[data-center-project-tabs="true"]') ||
        target.closest(".kmx-ptd-menu") ||
        target.closest(".kmx-ptd-item");
      if (!inTabs) return;
      const st = useStudioStore.getState();
      const rateNonDefault = Math.abs((Number(st?.playbackRate) || 1) - 1) > 0.01;
      if (reverseTimer !== null || forwardShuttleActive || rateNonDefault) {
        stopAllAndReset({ pause: true, forceResetRate: true });
      }
    },
    true
  );

  // Auto-stop both forward & reverse shuttle and reset speed to 1.0x on tab switch / mode switch / media unload
  useStudioStore.subscribe((state, prevState) => {
    if (!state || !prevState) return;

    const projectChanged = state.activeProjectId !== prevState.activeProjectId;
    const modeChanged = state.studioMode !== prevState.studioMode;
    const videoUnloaded = !state.currentVideo && Boolean(prevState.currentVideo);

    if (projectChanged || modeChanged || videoUnloaded) {
      stopAllAndReset({
        pause: true,
        prevProjectId: projectChanged ? prevState.activeProjectId : null,
        forceResetRate: true
      });
      return;
    }

    if (reverseTimer !== null && state.isPlaying) {
      stopReverse();
    }

    if (forwardShuttleActive && !state.isPlaying && prevState.isPlaying) {
      forwardShuttleActive = false;
      resetPlaybackRateForTabs(null, true);
    }
  });

  return { triggerForwardFast, triggerStopShuttle, triggerReverseFast, stopReverse, stopAllAndReset };
}

// ---------------------------------------------------------------------------
// 2) Q (Xóa bên trái) / W (Xóa bên phải) Trim & Cut at Playhead
// ---------------------------------------------------------------------------
function cloneSyllables(sylls) {
  return Array.isArray(sylls) ? sylls.map((sy) => ({ ...sy })) : [];
}

function resolveTargetLineIndex(st, playheadT) {
  const lines = Array.isArray(st.lyricsLines) ? st.lyricsLines : [];
  if (lines.length === 0) return -1;

  const isTimed = (ln) => Boolean(ln && ln.hasTiming !== false && Number(ln.endTime) > Number(ln.startTime));
  const coversPlayhead = (ln) =>
    isTimed(ln) && playheadT > Number(ln.startTime) + 0.015 && playheadT < Number(ln.endTime) - 0.015;

  const selIdx = st.selectedLineIndex;
  const selLine = selIdx !== null && selIdx >= 0 && selIdx < lines.length ? lines[selIdx] : null;
  if (selLine && coversPlayhead(selLine)) {
    return selIdx;
  }

  const underPlayhead = lines.findIndex((ln) => coversPlayhead(ln));
  if (underPlayhead >= 0) {
    return underPlayhead;
  }

  if (selLine && isTimed(selLine)) {
    return selIdx;
  }

  return -1;
}

function trimLineAtPlayhead(direction) {
  const st = useStudioStore.getState();
  if (!st || !Array.isArray(st.lyricsLines) || st.lyricsLines.length === 0) return;

  const playheadT = round3(st.currentTime);
  const targetIdx = resolveTargetLineIndex(st, playheadT);
  if (targetIdx < 0) {
    if (typeof st.setStatusBanner === "function") {
      st.setStatusBanner(
        direction === "left"
          ? "Đặt đầu phát vào câu phụ đề cần cắt hoặc chọn 1 câu rồi nhấn Q"
          : "Đặt đầu phát vào câu phụ đề cần cắt hoặc chọn 1 câu rồi nhấn W"
      );
    }
    return;
  }

  const line = st.lyricsLines[targetIdx];
  const origSylls = cloneSyllables(line.syllables);
  if (origSylls.length === 0) return;

  const lineStart = Number(line.startTime) || origSylls[0].startTime || 0;
  const lineEnd = Number(line.endTime) || origSylls[origSylls.length - 1].endTime || 0;

  let nextSylls = null;
  let banner = "";

  // Case A: A single word is explicitly selected and playhead sits strictly inside that word
  const wIdx =
    targetIdx === st.selectedLineIndex &&
    Number.isInteger(st.selectedWordIndex) &&
    st.selectedWordIndex >= 0 &&
    st.selectedWordIndex < origSylls.length
      ? st.selectedWordIndex
      : -1;

  if (wIdx >= 0) {
    const w = origSylls[wIdx];
    const insideSelectedWord = playheadT > w.startTime + EDGE_EPS && playheadT < w.endTime - EDGE_EPS;
    if (insideSelectedWord) {
      nextSylls = origSylls;
      if (direction === "left") {
        nextSylls[wIdx].startTime = Math.min(playheadT, round3(w.endTime - MIN_WORD_DUR));
        banner = `Xóa bên trái (Q): cắt gọn đầu từ "${w.text}" tại ${formatSec(playheadT)} (Ctrl+Z hoàn tác)`;
      } else {
        nextSylls[wIdx].endTime = Math.max(playheadT, round3(w.startTime + MIN_WORD_DUR));
        banner = `Xóa bên phải (W): cắt gọn đuôi từ "${w.text}" tại ${formatSec(playheadT)} (Ctrl+Z hoàn tác)`;
      }
    }
  }

  // Case B: Line-level left/right trim & cut relative to playhead
  if (!nextSylls) {
    if (direction === "left") {
      if (playheadT >= lineEnd - MIN_WORD_DUR) {
        if (typeof st.setStatusBanner === "function") {
          st.setStatusBanner("Đầu phát đang ở cuối câu — dùng Delete để xóa cả câu.");
        }
        return;
      }
      let kept = origSylls.filter((sy) => Number(sy.endTime) > playheadT + EDGE_EPS);
      if (kept.length === 0) kept = [origSylls[origSylls.length - 1]];
      const removedCount = origSylls.length - kept.length;
      const firstEnd = Number(kept[0].endTime) || lineEnd;
      kept[0].startTime = Math.min(playheadT, round3(firstEnd - MIN_WORD_DUR));
      if (removedCount > 0 && kept[0].text) {
        kept[0].text = kept[0].text.charAt(0).toUpperCase() + kept[0].text.slice(1);
      }
      nextSylls = kept;
      banner =
        removedCount > 0
          ? `Xóa bên trái (Q): đã cắt bỏ ${removedCount} từ ở câu #${targetIdx + 1} (Ctrl+Z hoàn tác)`
          : `Xóa bên trái (Q): đã cắt gọn đầu câu #${targetIdx + 1} tại ${formatSec(playheadT)} (Ctrl+Z hoàn tác)`;
    } else {
      if (playheadT <= lineStart + MIN_WORD_DUR) {
        if (typeof st.setStatusBanner === "function") {
          st.setStatusBanner("Đầu phát đang ở đầu câu — dùng Delete để xóa cả câu.");
        }
        return;
      }
      let kept = origSylls.filter((sy) => Number(sy.startTime) < playheadT - EDGE_EPS);
      if (kept.length === 0) kept = [origSylls[0]];
      const removedCount = origSylls.length - kept.length;
      const last = kept[kept.length - 1];
      const lastStart = Number(last.startTime) || lineStart;
      last.endTime = Math.max(playheadT, round3(lastStart + MIN_WORD_DUR));
      nextSylls = kept;
      banner =
        removedCount > 0
          ? `Xóa bên phải (W): đã cắt bỏ ${removedCount} từ ở câu #${targetIdx + 1} (Ctrl+Z hoàn tác)`
          : `Xóa bên phải (W): đã cắt gọn đuôi câu #${targetIdx + 1} tại ${formatSec(playheadT)} (Ctrl+Z hoàn tác)`;
    }
  }

  const nextStart = round3(Math.min(...nextSylls.map((sy) => Number(sy.startTime) || 0)));
  const nextEnd = round3(Math.max(...nextSylls.map((sy) => Number(sy.endTime) || 0)));
  const nextText = nextSylls.map((sy) => sy.text).join(" ");

  const nextLines = st.lyricsLines.map((ln, idx) =>
    idx === targetIdx
      ? {
          ...ln,
          startTime: nextStart,
          endTime: Math.max(nextStart + MIN_WORD_DUR, nextEnd),
          text: nextText,
          hasTiming: true,
          syllables: nextSylls
        }
      : ln
  );

  if (typeof st.applyProjectDataPatch === "function") {
    st.applyProjectDataPatch(
      st.activeProjectId,
      { lyricsLines: nextLines },
      { recordUndoIfActive: true, statusBanner: banner }
    );
  } else {
    useStudioStore.setState({ lyricsLines: nextLines, statusBanner: banner });
  }
}

// ---------------------------------------------------------------------------
// 3) Ctrl + / Ctrl - Timeline Zoom (CapCut PC style)
// ---------------------------------------------------------------------------
function triggerTimelineZoom(direction) {
  const selector = direction > 0 ? '[data-timeline-zoom-in="true"]' : '[data-timeline-zoom-out="true"]';
  const btn = document.querySelector(selector);
  if (!btn || typeof btn.click !== "function") return false;
  btn.click();
  return true;
}

// ---------------------------------------------------------------------------
// 4) Sync Shortcuts Reference Modal ("Phím tắt nhanh — Karamax")
// ---------------------------------------------------------------------------
function enhanceShortcutsHelpModal() {
  const modals = document.querySelectorAll(".ks-modal");
  for (const modal of modals) {
    const head = modal.querySelector(".ks-modal-head");
    if (!head || !/Phím tắt nhanh/i.test(head.textContent || "")) continue;
    if (modal.getAttribute("data-karamax-shortcuts-enhanced") === "true") continue;
    modal.setAttribute("data-karamax-shortcuts-enhanced", "true");

    const addRowToGroup = (groupPattern, keyLabel, descLabel) => {
      const sections = modal.querySelectorAll(".space-y-1");
      for (const sec of sections) {
        const titleEl = sec.firstElementChild;
        if (!titleEl || !groupPattern.test(titleEl.textContent || "")) continue;
        const grid = titleEl.nextElementSibling;
        if (!grid) continue;
        const kSpan = document.createElement("span");
        kSpan.className = "font-mono text-[var(--ks-accent-bright)]";
        kSpan.textContent = keyLabel;
        const dSpan = document.createElement("span");
        dSpan.className = "text-[var(--ks-text-primary)]";
        dSpan.textContent = descLabel;
        grid.appendChild(kSpan);
        grid.appendChild(dSpan);
        break;
      }
    };

    addRowToGroup(/Phát nhạc/i, "J / K / L", "Tua lùi nhanh (J) / Dừng tua nhanh (K) / Tua đi nhanh (L)");
    addRowToGroup(/Biên tập Lời/i, "Q / W", "Xóa bên trái (Q) / Xóa bên phải (W) tại đầu phát");
    addRowToGroup(/Khung nhìn & Timeline/i, "Ctrl + + / -", "Phóng to / Thu nhỏ Timeline nhanh");
  }
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
function initProShortcuts() {
  window.__kmxIsRecordActive = () => Boolean(useStudioStore.getState()?.recordSession?.active);
  const shuttle = createShuttleController();

  // Capture phase so Ctrl + / Ctrl - reliably zooms Timeline (CapCut style)
  // before the preview stage's bubble-phase viewport zoom handler.
  window.addEventListener(
    "keydown",
    (e) => {
      if (isEditableTarget(e.target)) return;
      const st = useStudioStore.getState();
      if (isUiBlockedForShortcuts(st)) return;

      const hasCtrl = (e.ctrlKey || e.metaKey) && !e.altKey;
      if (hasCtrl) {
        const isZoomIn =
          e.code === "Equal" || e.code === "NumpadAdd" || e.key === "+" || e.key === "=";
        if (isZoomIn && triggerTimelineZoom(1)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        const isZoomOut =
          e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-" || e.key === "_";
        if (isZoomOut && triggerTimelineZoom(-1)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        return;
      }

      // Bare editing shortcuts (ignore when Ctrl / Meta / Alt / Shift held)
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;

      // Stop reverse/forward shuttle cleanly if user presses Space
      if (e.code === "Space") {
        shuttle.stopAllAndReset({ pause: false, forceResetRate: false });
        return;
      }

      if (e.repeat) return;

      if (e.code === "KeyL") {
        e.preventDefault();
        e.stopImmediatePropagation();
        shuttle.triggerForwardFast();
      } else if (e.code === "KeyK") {
        e.preventDefault();
        e.stopImmediatePropagation();
        shuttle.triggerStopShuttle();
      } else if (e.code === "KeyJ") {
        e.preventDefault();
        e.stopImmediatePropagation();
        shuttle.triggerReverseFast();
      } else if (e.code === "KeyQ") {
        e.preventDefault();
        e.stopImmediatePropagation();
        trimLineAtPlayhead("left");
      } else if (e.code === "KeyW") {
        e.preventDefault();
        e.stopImmediatePropagation();
        trimLineAtPlayhead("right");
      }
    },
    true
  );

  // Keep the Shortcuts Help modal updated whenever opened
  const root = document.getElementById("root") || document.body;
  enhanceShortcutsHelpModal();
  if (root) {
    let pending = false;
    const observer = new MutationObserver((muts) => {
      if (pending) return;
      if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        enhanceShortcutsHelpModal();
      });
    });
    observer.observe(root, { subtree: true, childList: true });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initProShortcuts, { once: true });
} else {
  initProShortcuts();
}
