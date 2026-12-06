// Karamax Razor Tool (B) Addon
// Pressing B toggles a Premiere/CapCut-style Razor Blade tool on the Timeline:
//  - Displays a custom razor blade cursor over Timeline subtitle blocks
//  - Dynamically simulates the cut as you move the mouse with a vertical blade
//    guide line, a glowing cut underline across the split boundary, and a live
//    "Left | Right" split preview pill
//  - Clicking slices the subtitle line at the exact hovered word boundary via
//    native `splitLineAtWord` (full Ctrl+Z Undo support)
//  - Press B again, V (Select), or Esc to exit Razor mode

import { u as useStudioStore } from "../index-BMfrwukX.js";

function isEditableTarget(target) {
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

function isUiBlocked(st) {
  if (!st || st.studioMode !== "single") return true;
  if (
    st.recordSession?.active || st.isRecordSettingsOpen || st.isRecordShortcutsOpen ||
    st.isSubtitleEditorOpen || st.isRegionRealignOpen || st.isStanzaAnchorOpen ||
    st.isSectionMapOpen || st.isWordTimelineModalOpen
  ) return true;
  return Boolean(typeof document !== "undefined" && document.querySelector('[aria-modal="true"], .ks-modal, .ks-menu'));
}

function summarizeWords(sylls, fromStart) {
  const words = sylls.map((s) => String(s?.text || "").trim()).filter(Boolean);
  if (words.length <= 4) return words.join(" ");
  if (fromStart) return `… ${words.slice(-3).join(" ")}`;
  return `${words.slice(0, 3).join(" ")} …`;
}

// ---------------------------------------------------------------------------
// Cut boundary solver: maps pointer X inside a Timeline line block -> word cut
// ---------------------------------------------------------------------------
function computeRazorCutTarget(lineEl, clientX) {
  const idxRaw = lineEl.getAttribute("data-timeline-line-idx");
  const lineIdx = Number(idxRaw);
  if (!Number.isInteger(lineIdx) || lineIdx < 0) return null;

  const st = useStudioStore.getState();
  const line = st?.lyricsLines?.[lineIdx];
  if (!line || !Array.isArray(line.syllables) || line.syllables.length === 0) return null;

  const lineRect = lineEl.getBoundingClientRect();
  if (lineRect.width < 4 || lineRect.height < 4) return null;

  const sylls = line.syllables;
  if (sylls.length < 2) {
    return {
      lineIdx,
      line,
      lineRect,
      canSplit: false,
      cutWordIdx: -1,
      cutX: Math.max(lineRect.left, Math.min(lineRect.right, clientX)),
      underlineLeft: lineRect.left,
      underlineWidth: lineRect.width
    };
  }

  // Method A: Precise DOM word boxes (when zoomed in so [data-timeline-word-idx] are mounted)
  const wordEls = Array.from(lineEl.querySelectorAll("[data-timeline-word-idx]"));
  if (wordEls.length >= 2) {
    const rectsByIdx = new Map();
    for (const el of wordEls) {
      const wi = Number(el.getAttribute("data-timeline-word-idx"));
      if (Number.isInteger(wi)) {
        rectsByIdx.set(wi, el.getBoundingClientRect());
      }
    }

    let bestCut = -1;
    let bestDist = Infinity;
    let bestX = clientX;
    let bestLeftRect = null;
    let bestRightRect = null;

    for (let wi = 1; wi < sylls.length; wi++) {
      const prevRect = rectsByIdx.get(wi - 1);
      const nextRect = rectsByIdx.get(wi);
      if (!prevRect && !nextRect) continue;
      let seamX;
      if (prevRect && nextRect) {
        seamX = (prevRect.right + nextRect.left) * 0.5;
      } else if (nextRect) {
        seamX = nextRect.left;
      } else {
        seamX = prevRect.right;
      }
      const dist = Math.abs(clientX - seamX);
      if (dist < bestDist) {
        bestDist = dist;
        bestCut = wi;
        bestX = seamX;
        bestLeftRect = prevRect || null;
        bestRightRect = nextRect || null;
      }
    }

    if (bestCut >= 1 && bestCut < sylls.length) {
      const clampedX = Math.max(lineRect.left + 2, Math.min(lineRect.right - 2, bestX));
      const uLeft = bestRightRect ? bestRightRect.left : clampedX;
      const uRight = lineRect.right;
      return {
        lineIdx,
        line,
        lineRect,
        canSplit: true,
        cutWordIdx: bestCut,
        cutX: clampedX,
        underlineLeft: Math.max(lineRect.left, Math.min(clampedX, uLeft)),
        underlineWidth: Math.max(12, uRight - Math.max(lineRect.left, Math.min(clampedX, uLeft))),
        leftWordRect: bestLeftRect,
        rightWordRect: bestRightRect
      };
    }
  }

  // Method B: Compact/zoomed-out fallback using word timestamps proportionally across lineRect
  const startT = Number(line.startTime) || Number(sylls[0].startTime) || 0;
  const endT = Number(line.endTime) || Number(sylls[sylls.length - 1].endTime) || startT + 0.1;
  const dur = Math.max(0.05, endT - startT);
  const ratio = Math.max(0, Math.min(1, (clientX - lineRect.left) / lineRect.width));
  const hoverT = startT + ratio * dur;

  let bestCut = 1;
  let bestDist = Infinity;
  let bestBoundaryT = startT + dur * 0.5;

  for (let wi = 1; wi < sylls.length; wi++) {
    const prevEnd = Number(sylls[wi - 1].endTime) || startT;
    const nextStart = Number(sylls[wi].startTime) || prevEnd;
    const midT = (prevEnd + nextStart) * 0.5;
    const dist = Math.abs(hoverT - midT);
    if (dist < bestDist) {
      bestDist = dist;
      bestCut = wi;
      bestBoundaryT = midT;
    }
  }

  const cutFrac = Math.max(0.02, Math.min(0.98, (bestBoundaryT - startT) / dur));
  const cutX = lineRect.left + cutFrac * lineRect.width;

  return {
    lineIdx,
    line,
    lineRect,
    canSplit: true,
    cutWordIdx: bestCut,
    cutX,
    underlineLeft: cutX,
    underlineWidth: Math.max(10, lineRect.right - cutX)
  };
}

// ---------------------------------------------------------------------------
// Overlay Controller
// ---------------------------------------------------------------------------
function createRazorOverlay() {
  const overlay = document.createElement("div");
  overlay.id = "kmx-razor-overlay";

  const rightTint = document.createElement("div");
  rightTint.id = "kmx-razor-right-tint";

  const guideLine = document.createElement("div");
  guideLine.id = "kmx-razor-guide-line";

  const underline = document.createElement("div");
  underline.id = "kmx-razor-underline";

  const pill = document.createElement("div");
  pill.id = "kmx-razor-preview-pill";

  overlay.appendChild(rightTint);
  overlay.appendChild(underline);
  overlay.appendChild(guideLine);
  overlay.appendChild(pill);
  document.body.appendChild(overlay);

  const badge = document.createElement("button");
  badge.type = "button";
  badge.id = "kmx-razor-mode-badge";
  badge.title = "Nhấn để tắt chế độ Dao cắt (hoặc bấm phím B / V / Esc)";
  badge.innerHTML =
    '<span class="kmx-badge-dot"></span>' +
    "<span>Dao cắt chữ đang bật</span>" +
    "<kbd>B</kbd><kbd>V</kbd><kbd>Esc</kbd>";
  document.body.appendChild(badge);

  const hideGuides = () => {
    guideLine.style.display = "none";
    guideLine.className = "";
    underline.style.display = "none";
    rightTint.style.display = "none";
    pill.style.display = "none";
  };

  const renderTarget = (target) => {
    if (!target) {
      hideGuides();
      return;
    }
    const { lineRect, cutX, canSplit, cutWordIdx, line, underlineLeft, underlineWidth } = target;
    const bodyTop = lineRect.top + Math.min(14, Math.floor(lineRect.height * 0.25));
    const bodyHeight = Math.max(12, lineRect.bottom - bodyTop);

    // Vertical razor cut blade line
    guideLine.className = canSplit ? "" : "is-invalid";
    guideLine.style.display = "block";
    guideLine.style.left = `${Math.round(cutX)}px`;
    guideLine.style.top = `${Math.round(lineRect.top - 4)}px`;
    guideLine.style.height = `${Math.round(lineRect.height + 8)}px`;

    if (canSplit) {
      // Glowing underline simulation under the cut portion
      underline.style.display = "block";
      underline.style.left = `${Math.round(underlineLeft)}px`;
      underline.style.top = `${Math.round(lineRect.bottom - 3)}px`;
      underline.style.width = `${Math.round(underlineWidth)}px`;

      // Highlighted cut-off right segment preview
      rightTint.style.display = "block";
      rightTint.style.left = `${Math.round(cutX)}px`;
      rightTint.style.top = `${Math.round(bodyTop)}px`;
      rightTint.style.width = `${Math.max(4, Math.round(lineRect.right - cutX))}px`;
      rightTint.style.height = `${Math.round(bodyHeight)}px`;

      // Split text preview pill above cursor
      const leftText = summarizeWords(line.syllables.slice(0, cutWordIdx), true);
      const rightText = summarizeWords(line.syllables.slice(cutWordIdx), false);
      pill.textContent = "";

      const leftSpan = document.createElement("span");
      leftSpan.className = "kmx-rp-left";
      leftSpan.textContent = leftText;

      const bladeSpan = document.createElement("span");
      bladeSpan.className = "kmx-rp-blade";
      bladeSpan.textContent = "│";

      const rightSpan = document.createElement("span");
      rightSpan.className = "kmx-rp-right";
      rightSpan.textContent = rightText;

      pill.appendChild(leftSpan);
      pill.appendChild(bladeSpan);
      pill.appendChild(rightSpan);
    } else {
      underline.style.display = "none";
      rightTint.style.display = "none";
      pill.textContent = "";
      const muted = document.createElement("span");
      muted.className = "kmx-rp-muted";
      muted.textContent = "Câu chỉ có 1 từ (không thể cắt)";
      pill.appendChild(muted);
    }

    pill.style.display = "inline-flex";
    const clampedLeft = Math.max(120, Math.min(window.innerWidth - 120, Math.round(cutX)));
    const topY = Math.max(36, Math.round(lineRect.top - 8));
    pill.style.left = `${clampedLeft}px`;
    pill.style.top = `${topY}px`;
  };

  const renderIdleLine = (wellRect, clientX) => {
    underline.style.display = "none";
    rightTint.style.display = "none";
    pill.style.display = "none";
    guideLine.className = "is-idle";
    guideLine.style.display = "block";
    guideLine.style.left = `${Math.round(clientX)}px`;
    guideLine.style.top = `${Math.round(wellRect.top)}px`;
    guideLine.style.height = `${Math.round(wellRect.height)}px`;
  };

  const flashCut = () => {
    guideLine.classList.add("is-flash");
    window.setTimeout(() => {
      guideLine.classList.remove("is-flash");
    }, 150);
  };

  return { badge, hideGuides, renderTarget, renderIdleLine, flashCut };
}

function appendRazorToHelpModal() {
  const modals = document.querySelectorAll(".ks-modal");
  for (const modal of modals) {
    const head = modal.querySelector(".ks-modal-head");
    if (!head || !/Phím tắt nhanh/i.test(head.textContent || "")) continue;
    if (modal.getAttribute("data-karamax-razor-help") === "true") continue;
    modal.setAttribute("data-karamax-razor-help", "true");
    const sections = modal.querySelectorAll(".space-y-1");
    for (const sec of sections) {
      const titleEl = sec.firstElementChild;
      if (!titleEl || !/Biên tập Lời/i.test(titleEl.textContent || "")) continue;
      const grid = titleEl.nextElementSibling;
      if (!grid) continue;
      const kSpan = document.createElement("span");
      kSpan.className = "font-mono text-[var(--ks-accent-bright)]";
      kSpan.textContent = "B / V";
      const dSpan = document.createElement("span");
      dSpan.className = "text-[var(--ks-text-primary)]";
      dSpan.textContent = "Bật Dao cắt chữ trên Timeline (B) / Trở lại con trỏ chọn (V hoặc Esc)";
      grid.appendChild(kSpan);
      grid.appendChild(dSpan);
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Main Razor Tool Controller
// ---------------------------------------------------------------------------
function initRazorTool() {
  const ui = createRazorOverlay();
  let isActive = false;
  let lastPointer = { x: 0, y: 0 };

  const setActive = (next, silent = false) => {
    const clean = Boolean(next);
    if (isActive === clean) return;
    isActive = clean;
    document.body.classList.toggle("kmx-razor-active", isActive);
    if (!isActive) ui.hideGuides();
    if (!silent) {
      const st = useStudioStore.getState();
      if (st && typeof st.setStatusBanner === "function") {
        st.setStatusBanner(
          isActive
            ? "Đã bật Dao cắt chữ (B) — rê chuột trên câu ở Timeline để mô phỏng vị trí cắt, kích chuột để tách · Nhấn B/V/Esc để thoát"
            : "Đã tắt Dao cắt chữ — trở về con trỏ chọn bình thường"
        );
      }
    }
  };

  ui.badge.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    setActive(false);
  });

  const updateHoverAt = (clientX, clientY, targetNode) => {
    if (!isActive) return;
    lastPointer = { x: clientX, y: clientY };
    const el = targetNode && targetNode.nodeType === 1 ? targetNode : document.elementFromPoint(clientX, clientY);
    const lineEl = el && el.closest ? el.closest("[data-timeline-line-idx]") : null;
    if (lineEl) {
      ui.renderTarget(computeRazorCutTarget(lineEl, clientX));
      return;
    }
    const wellEl = el && el.closest ? el.closest(".ks-well") : null;
    if (wellEl && wellEl.querySelector("canvas, [data-timeline-line-idx]")) {
      ui.renderIdleLine(wellEl.getBoundingClientRect(), clientX);
    } else {
      ui.hideGuides();
    }
  };

  document.addEventListener(
    "mousemove",
    (ev) => {
      if (!isActive) return;
      updateHoverAt(ev.clientX, ev.clientY, ev.target);
    },
    true
  );

  // Intercept mouse click on Timeline subtitle blocks in capture phase so native drag never starts
  document.addEventListener(
    "mousedown",
    (ev) => {
      if (!isActive || ev.button !== 0) return;
      const targetEl = ev.target && ev.target.closest ? ev.target.closest("[data-timeline-line-idx]") : null;
      if (!targetEl) return;

      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();

      const cutTarget = computeRazorCutTarget(targetEl, ev.clientX);
      if (!cutTarget) return;

      const st = useStudioStore.getState();
      if (!cutTarget.canSplit || cutTarget.cutWordIdx < 1) {
        if (st && typeof st.setStatusBanner === "function") {
          st.setStatusBanner(`Câu #${cutTarget.lineIdx + 1} chỉ có 1 từ nên không thể tách đôi.`);
        }
        return;
      }

      const leftText = cutTarget.line.syllables.slice(0, cutTarget.cutWordIdx).map((s) => s.text).join(" ");
      const rightText = cutTarget.line.syllables.slice(cutTarget.cutWordIdx).map((s) => s.text).join(" ");

      if (st && typeof st.splitLineAtWord === "function") {
        st.splitLineAtWord(cutTarget.lineIdx, cutTarget.cutWordIdx);
        ui.flashCut();
        if (typeof st.setStatusBanner === "function") {
          st.setStatusBanner(
            `Dao cắt (B): đã tách câu #${cutTarget.lineIdx + 1} → "${leftText}" | "${rightText}" (Ctrl+Z hoàn tác)`
          );
        }
        window.requestAnimationFrame(() => {
          if (isActive) updateHoverAt(lastPointer.x, lastPointer.y, null);
        });
      }
    },
    true
  );

  // Suppress stray click / dblclick on Timeline lines while Razor Tool is active
  for (const evtName of ["click", "dblclick"]) {
    document.addEventListener(
      evtName,
      (ev) => {
        if (!isActive || ev.button !== 0) return;
        if (ev.target && ev.target.closest && ev.target.closest("[data-timeline-line-idx]")) {
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
        }
      },
      true
    );
  }

  // Keyboard toggle: B (toggle Razor), V / Escape (exit Razor)
  window.addEventListener(
    "keydown",
    (e) => {
      if (isEditableTarget(e.target)) return;
      const st = useStudioStore.getState();

      if (isActive && e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setActive(false);
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return;
      if (isUiBlocked(st)) return;

      if (e.code === "KeyB") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setActive(!isActive);
      } else if (isActive && e.code === "KeyV") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setActive(false);
      }
    },
    true
  );

  // Hide hover guide while scrolling or resizing so overlay never goes stale
  window.addEventListener("scroll", () => { if (isActive) ui.hideGuides(); }, true);
  window.addEventListener("resize", () => { if (isActive) ui.hideGuides(); });

  // Auto-disable if user enters Tap Record, switches out of Single mode, or opens modal
  useStudioStore.subscribe((state) => {
    if (isActive && isUiBlocked(state)) {
      setActive(false, true);
    }
  });

  // Enhance Help -> Shortcuts modal when opened
  const root = document.getElementById("root") || document.body;
  appendRazorToHelpModal();
  if (root) {
    const observer = new MutationObserver(() => {
      appendRazorToHelpModal();
    });
    observer.observe(root, { subtree: true, childList: true });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initRazorTool, { once: true });
} else {
  initRazorTool();
}
