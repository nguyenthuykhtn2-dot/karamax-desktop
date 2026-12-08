// Karamax Video Transform (Scale) Addon
// Adds CapCut-style "Biến đổi -> Tỷ lệ" slider under "Thuộc tính -> Bố cục -> Màn hình (Screen) -> Chiều cao"
// and applies 1:1 WYSIWYG centered scale transform to the live preview video inside the clipped canvas frame.
// Persisted per project at `subtitleStyle.karamax.basic.videoScalePct` (default 100%).

import { u as useStudioStore } from "../index-BMfrwukX.js";

const DEFAULT_ACTOR_KEY = "[Default]";
const MIN_SCALE_PCT = 10;
const MAX_SLIDER_PCT = 350;
const MAX_INPUT_PCT = 400;
const DEFAULT_SCALE_PCT = 100;

function clampScalePct(raw, maxCap = MAX_INPUT_PCT) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SCALE_PCT;
  return Math.max(MIN_SCALE_PCT, Math.min(maxCap, Math.round(n)));
}

function readVideoScalePct(state) {
  const raw = state?.subtitleStyle?.karamax?.basic?.videoScalePct;
  if (raw === undefined || raw === null || raw === "") return DEFAULT_SCALE_PCT;
  return clampScalePct(raw, MAX_INPUT_PCT);
}

function writeVideoScalePct(nextPct) {
  const pct = clampScalePct(nextPct, MAX_INPUT_PCT);
  const st = useStudioStore.getState();
  if (!st) return pct;
  const cur = readVideoScalePct(st);
  if (cur === pct && st.subtitleStyle?.karamax?.basic?.videoScalePct === pct) {
    applyPreviewVideoTransform(pct);
    return pct;
  }
  if (typeof st.setKaramaxProperty === "function") {
    st.setKaramaxProperty(DEFAULT_ACTOR_KEY, "basic.videoScalePct", pct);
  } else {
    const prevStyle = st.subtitleStyle && typeof st.subtitleStyle === "object" ? st.subtitleStyle : {};
    const prevKaramax = prevStyle.karamax && typeof prevStyle.karamax === "object" ? prevStyle.karamax : {};
    const prevBasic = prevKaramax.basic && typeof prevKaramax.basic === "object" ? prevKaramax.basic : {};
    useStudioStore.setState({
      subtitleStyle: {
        ...prevStyle,
        karamax: {
          ...prevKaramax,
          basic: {
            ...prevBasic,
            videoScalePct: pct
          }
        }
      }
    });
  }
  applyPreviewVideoTransform(pct);
  return pct;
}

function applyPreviewVideoTransform(pct) {
  const scalePct = clampScalePct(pct, MAX_INPUT_PCT);
  const factor = scalePct / 100;
  const isIdentity = Math.abs(factor - 1) < 0.0005;
  const transformVal = isIdentity ? "translateZ(0)" : `scale(${factor.toFixed(4)}) translateZ(0)`;

  const stageFrames = document.querySelectorAll('[data-preview-canvas-frame="true"]');
  if (stageFrames.length > 0) {
    for (const frame of stageFrames) {
      if (isIdentity) {
        frame.removeAttribute("data-kmx-video-scaled");
        frame.style.removeProperty("--kmx-video-scale");
      } else {
        frame.setAttribute("data-kmx-video-scaled", "true");
        frame.style.setProperty("--kmx-video-scale", factor.toFixed(4));
      }
      const vids = frame.querySelectorAll("video");
      for (const vid of vids) {
        if (vid.style.transformOrigin !== "center center") {
          vid.style.transformOrigin = "center center";
        }
        if (vid.style.transform !== transformVal) {
          vid.style.transform = transformVal;
        }
        vid.dataset.kmxVideoScalePct = String(scalePct);
      }
    }
    return;
  }

  const mainVideo = document.querySelector('video[data-main-video="true"]');
  if (mainVideo) {
    mainVideo.style.transformOrigin = "center center";
    mainVideo.style.transform = transformVal;
    mainVideo.dataset.kmxVideoScalePct = String(scalePct);
  }
}

function buildResetSvg() {
  return (
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/>' +
    '<path d="M3 3v5h5"/>' +
    "</svg>"
  );
}

function buildChevronSvg(up) {
  const pts = up ? "18 15 12 9 6 15" : "6 9 12 15 18 9";
  return (
    '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    `<polyline points="${pts}"/>` +
    "</svg>"
  );
}

function findScreenHeightRow() {
  const presetEl = document.querySelector('[data-basic-screen-preset="true"]');
  if (!presetEl) return null;
  // Walk up to the KaramaxTreeGroup body (div containing the property rows)
  let container = presetEl.parentElement;
  for (let depth = 0; depth < 6 && container; depth++) {
    const directChildren = Array.from(container.children || []);
    const heightRow = directChildren.find((child) => {
      if (child.getAttribute?.("data-kmx-vt-root") === "true") return false;
      const firstSpan = child.firstElementChild;
      const txt = String(firstSpan?.textContent || "").trim();
      return /^Chiều cao$/i.test(txt);
    });
    if (heightRow) {
      return { container, heightRow };
    }
    container = container.parentElement;
  }
  return null;
}

function initVideoTransformAddon() {
  if (window.__karamaxVideoTransformInstalled) return;
  window.__karamaxVideoTransformInstalled = true;

  let collapsed = false;
  let mountedRoot = null;
  let sliderEl = null;
  let inputEl = null;
  let resetBtnEl = null;
  let hintEl = null;
  let isEditingInput = false;

  function syncUiFromStore() {
    const pct = readVideoScalePct(useStudioStore.getState());
    applyPreviewVideoTransform(pct);
    if (!mountedRoot || !mountedRoot.isConnected) return;

    const sliderVal = Math.min(MAX_SLIDER_PCT, Math.max(MIN_SCALE_PCT, pct));
    const fillPct = ((sliderVal - MIN_SCALE_PCT) / (MAX_SLIDER_PCT - MIN_SCALE_PCT)) * 100;
    if (sliderEl) {
      sliderEl.value = String(sliderVal);
      sliderEl.style.setProperty("--kmx-vt-pct", `${fillPct.toFixed(2)}%`);
    }
    if (inputEl && !isEditingInput) {
      inputEl.value = String(pct);
    }
    if (resetBtnEl) {
      resetBtnEl.disabled = pct === DEFAULT_SCALE_PCT;
    }
    if (hintEl) {
      hintEl.textContent = pct === 100 ? "Mặc định" : pct > 100 ? `Phóng to ${pct}%` : `Thu nhỏ ${pct}%`;
    }
  }

  function createTransformSection() {
    const root = document.createElement("div");
    root.className = `kmx-vt-section${collapsed ? " is-collapsed" : ""}`;
    root.setAttribute("data-kmx-vt-root", "true");

    // Header: "Biến đổi ▾" + Reset icon "↺"
    const header = document.createElement("div");
    header.className = "kmx-vt-header";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "kmx-vt-toggle";
    toggleBtn.innerHTML = '<span>Biến đổi</span><span class="kmx-vt-caret">▾</span>';
    toggleBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      collapsed = !collapsed;
      root.classList.toggle("is-collapsed", collapsed);
    });

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "kmx-vt-reset";
    resetBtn.title = "Đặt lại tỷ lệ video về 100%";
    resetBtn.innerHTML = buildResetSvg();
    resetBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      isEditingInput = false;
      writeVideoScalePct(DEFAULT_SCALE_PCT);
      syncUiFromStore();
    });

    header.appendChild(toggleBtn);
    header.appendChild(resetBtn);
    root.appendChild(header);

    // Body: Label row + Slider + Numeric % box with up/down stepper
    const body = document.createElement("div");
    body.className = "kmx-vt-body";

    const labelRow = document.createElement("div");
    labelRow.className = "kmx-vt-label-row";

    const lbl = document.createElement("span");
    lbl.className = "kmx-vt-label";
    lbl.textContent = "Tỷ lệ";
    lbl.title = "Nhấp đúp để đặt lại về 100%";
    lbl.addEventListener("dblclick", () => {
      writeVideoScalePct(DEFAULT_SCALE_PCT);
      syncUiFromStore();
    });

    const hint = document.createElement("span");
    hint.className = "kmx-vt-hint";
    hint.textContent = "Mặc định";

    labelRow.appendChild(lbl);
    labelRow.appendChild(hint);
    body.appendChild(labelRow);

    const controlRow = document.createElement("div");
    controlRow.className = "kmx-vt-control-row";

    const sliderWrap = document.createElement("div");
    sliderWrap.className = "kmx-vt-slider-wrap";

    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "kmx-vt-slider";
    slider.min = String(MIN_SCALE_PCT);
    slider.max = String(MAX_SLIDER_PCT);
    slider.step = "1";
    slider.setAttribute("aria-label", "Tỷ lệ biến đổi video (%)");
    slider.addEventListener("input", () => {
      const v = clampScalePct(slider.value, MAX_SLIDER_PCT);
      writeVideoScalePct(v);
      syncUiFromStore();
    });
    slider.addEventListener("dblclick", () => {
      writeVideoScalePct(DEFAULT_SCALE_PCT);
      syncUiFromStore();
    });
    slider.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
    });

    sliderWrap.appendChild(slider);
    controlRow.appendChild(sliderWrap);

    const numBox = document.createElement("div");
    numBox.className = "kmx-vt-numbox";

    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "numeric";
    input.className = "kmx-vt-input";
    input.setAttribute("aria-label", "Phần trăm tỷ lệ video");

    const commitInput = () => {
      isEditingInput = false;
      const cleaned = String(input.value || "").replace(/[^\d.]/g, "");
      if (!cleaned) {
        syncUiFromStore();
        return;
      }
      const next = clampScalePct(parseFloat(cleaned), MAX_INPUT_PCT);
      writeVideoScalePct(next);
      syncUiFromStore();
    };

    input.addEventListener("focus", () => {
      isEditingInput = true;
      window.setTimeout(() => {
        try {
          input.select();
        } catch {
          // ignore
        }
      }, 0);
    });
    input.addEventListener("blur", commitInput);
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitInput();
        input.blur();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        isEditingInput = false;
        syncUiFromStore();
        input.blur();
      } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
        ev.preventDefault();
        const delta = (ev.key === "ArrowUp" ? 1 : -1) * (ev.shiftKey ? 10 : 1);
        const cur = readVideoScalePct(useStudioStore.getState());
        const next = clampScalePct(cur + delta, MAX_INPUT_PCT);
        writeVideoScalePct(next);
        input.value = String(next);
        syncUiFromStore();
      }
    });

    const unit = document.createElement("span");
    unit.className = "kmx-vt-unit";
    unit.textContent = "%";

    const stepper = document.createElement("div");
    stepper.className = "kmx-vt-stepper";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "kmx-vt-step-btn";
    upBtn.tabIndex = -1;
    upBtn.title = "Tăng 1% (giữ Shift để tăng 10%)";
    upBtn.innerHTML = buildChevronSvg(true);
    upBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const cur = readVideoScalePct(useStudioStore.getState());
      writeVideoScalePct(cur + (ev.shiftKey ? 10 : 1));
      syncUiFromStore();
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "kmx-vt-step-btn";
    downBtn.tabIndex = -1;
    downBtn.title = "Giảm 1% (giữ Shift để giảm 10%)";
    downBtn.innerHTML = buildChevronSvg(false);
    downBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const cur = readVideoScalePct(useStudioStore.getState());
      writeVideoScalePct(cur - (ev.shiftKey ? 10 : 1));
      syncUiFromStore();
    });

    stepper.appendChild(upBtn);
    stepper.appendChild(downBtn);

    numBox.appendChild(input);
    numBox.appendChild(unit);
    numBox.appendChild(stepper);
    controlRow.appendChild(numBox);

    body.appendChild(controlRow);
    root.appendChild(body);

    mountedRoot = root;
    sliderEl = slider;
    inputEl = input;
    resetBtnEl = resetBtn;
    hintEl = hint;

    return root;
  }

  function ensureMounted() {
    const pct = readVideoScalePct(useStudioStore.getState());
    applyPreviewVideoTransform(pct);

    const found = findScreenHeightRow();
    if (!found) return;

    const existing = found.container.querySelector('[data-kmx-vt-root="true"]');
    if (existing) {
      mountedRoot = existing;
      syncUiFromStore();
      return;
    }

    const section = createTransformSection();
    if (found.heightRow.nextSibling) {
      found.container.insertBefore(section, found.heightRow.nextSibling);
    } else {
      found.container.appendChild(section);
    }
    syncUiFromStore();
  }

  let rafPending = false;
  function scheduleEnsure() {
    if (rafPending) return;
    rafPending = true;
    window.requestAnimationFrame(() => {
      rafPending = false;
      ensureMounted();
    });
  }

  // React to store changes (project switch, undo/redo, template/preset change, scale edit)
  useStudioStore.subscribe((state, prev) => {
    const nextPct = readVideoScalePct(state);
    const prevPct = readVideoScalePct(prev);
    if (
      nextPct !== prevPct ||
      state?.activeProjectId !== prev?.activeProjectId ||
      state?.currentVideo?.videoUrl !== prev?.currentVideo?.videoUrl ||
      state?.backgroundVideo?.videoUrl !== prev?.backgroundVideo?.videoUrl ||
      state?.useBackgroundVideo !== prev?.useBackgroundVideo
    ) {
      scheduleEnsure();
    }
  });

  // React to DOM mounts when user switches to Thuộc tính -> Bố cục or video element re-mounts
  const observer = new MutationObserver(() => {
    scheduleEnsure();
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    window.addEventListener("DOMContentLoaded", () => {
      observer.observe(document.body, { childList: true, subtree: true });
      scheduleEnsure();
    });
  }

  // Initial sync
  scheduleEnsure();
  window.setTimeout(scheduleEnsure, 400);
}

initVideoTransformAddon();
