// Karamax Video Transform (Scale + Position X/Y + Direct Screen Drag) Addon
// Adds CapCut-style "Biến đổi -> Tỷ lệ & Vị trí (X, Y)" under "Thuộc tính -> Bố cục -> Màn hình (Screen)"
// and supports direct left-mouse dragging right on the preview screen to reposition the video freely.
// Persisted per project at:
//   - subtitleStyle.karamax.basic.videoScalePct    (10..400, default 100)
//   - subtitleStyle.karamax.basic.videoOffsetXPct  (-150..150, default 0, % of canvas width)
//   - subtitleStyle.karamax.basic.videoOffsetYPct  (-150..150, default 0, % of canvas height)

import { u as useStudioStore } from "../index-BMfrwukX.js";

const DEFAULT_ACTOR_KEY = "[Default]";
const MIN_SCALE_PCT = 10;
const MAX_SLIDER_PCT = 350;
const MAX_INPUT_PCT = 400;
const DEFAULT_SCALE_PCT = 100;
const MAX_OFFSET_PCT = 150;
const SNAP_THRESHOLD_PCT = 1.25;

function clampScalePct(raw, maxCap = MAX_INPUT_PCT) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SCALE_PCT;
  return Math.max(MIN_SCALE_PCT, Math.min(maxCap, Math.round(n)));
}

function clampOffsetPct(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.max(-MAX_OFFSET_PCT, Math.min(MAX_OFFSET_PCT, n));
  return Math.abs(clamped) < 0.005 ? 0 : Math.round(clamped * 100) / 100;
}

function readVideoTransform(state) {
  const basic = state?.subtitleStyle?.karamax?.basic || {};
  const scalePct =
    basic.videoScalePct === undefined || basic.videoScalePct === null || basic.videoScalePct === ""
      ? DEFAULT_SCALE_PCT
      : clampScalePct(basic.videoScalePct, MAX_INPUT_PCT);
  const offsetXPct = clampOffsetPct(basic.videoOffsetXPct);
  const offsetYPct = clampOffsetPct(basic.videoOffsetYPct);
  return { scalePct, offsetXPct, offsetYPct };
}

function getEffectiveCanvasDims(state) {
  const basic = state?.subtitleStyle?.karamax?.basic || {};
  const cw = Number(basic.screenWidth) || 0;
  const ch = Number(basic.screenHeight) || 0;
  if (cw >= 320 && ch >= 240) return { w: Math.round(cw), h: Math.round(ch) };
  const vid = state?.useBackgroundVideo && state?.backgroundVideo ? state.backgroundVideo : state?.currentVideo;
  const vw = Number(vid?.width) || 0;
  const vh = Number(vid?.height) || 0;
  if (vw >= 320 && vh >= 240) return { w: Math.round(vw), h: Math.round(vh) };
  return { w: 1920, h: 1080 };
}

function pctToPx(pct, dim) {
  return Math.round((clampOffsetPct(pct) / 100) * Math.max(1, dim));
}

function pxToPct(px, dim) {
  const n = Number(px);
  if (!Number.isFinite(n)) return 0;
  return clampOffsetPct((n / Math.max(1, dim)) * 100);
}

function writeVideoTransformPatch(patch) {
  const st = useStudioStore.getState();
  if (!st) return readVideoTransform(st);
  const cur = readVideoTransform(st);
  const nextScale = patch.scalePct !== undefined ? clampScalePct(patch.scalePct, MAX_INPUT_PCT) : cur.scalePct;
  const nextX = patch.offsetXPct !== undefined ? clampOffsetPct(patch.offsetXPct) : cur.offsetXPct;
  const nextY = patch.offsetYPct !== undefined ? clampOffsetPct(patch.offsetYPct) : cur.offsetYPct;

  const updates = [];
  if (patch.scalePct !== undefined) updates.push(["basic.videoScalePct", nextScale]);
  if (patch.offsetXPct !== undefined) updates.push(["basic.videoOffsetXPct", nextX]);
  if (patch.offsetYPct !== undefined) updates.push(["basic.videoOffsetYPct", nextY]);

  if (typeof st.setKaramaxProperty === "function") {
    for (const [k, v] of updates) {
      st.setKaramaxProperty(DEFAULT_ACTOR_KEY, k, v);
    }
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
            videoScalePct: nextScale,
            videoOffsetXPct: nextX,
            videoOffsetYPct: nextY
          }
        }
      }
    });
  }
  const next = { scalePct: nextScale, offsetXPct: nextX, offsetYPct: nextY };
  applyPreviewVideoTransform(next);
  return next;
}

function applyPreviewVideoTransform(tf) {
  const scalePct = clampScalePct(tf?.scalePct ?? DEFAULT_SCALE_PCT, MAX_INPUT_PCT);
  const offsetXPct = clampOffsetPct(tf?.offsetXPct ?? 0);
  const offsetYPct = clampOffsetPct(tf?.offsetYPct ?? 0);
  const factor = scalePct / 100;
  const isIdentity = Math.abs(factor - 1) < 0.0005 && Math.abs(offsetXPct) < 0.005 && Math.abs(offsetYPct) < 0.005;
  const txStr = `${offsetXPct.toFixed(3)}%`;
  const tyStr = `${offsetYPct.toFixed(3)}%`;
  const transformVal = isIdentity
    ? "translateZ(0)"
    : `translate3d(${txStr}, ${tyStr}, 0) scale(${factor.toFixed(4)})`;

  const stageFrames = document.querySelectorAll('[data-preview-canvas-frame="true"]');
  if (stageFrames.length > 0) {
    for (const frame of stageFrames) {
      if (isIdentity) {
        frame.removeAttribute("data-kmx-video-transformed");
        frame.style.removeProperty("--kmx-video-scale");
        frame.style.removeProperty("--kmx-video-tx");
        frame.style.removeProperty("--kmx-video-ty");
      } else {
        frame.setAttribute("data-kmx-video-transformed", "true");
        frame.style.setProperty("--kmx-video-scale", factor.toFixed(4));
        frame.style.setProperty("--kmx-video-tx", txStr);
        frame.style.setProperty("--kmx-video-ty", tyStr);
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
        vid.dataset.kmxVideoOffsetX = String(offsetXPct);
        vid.dataset.kmxVideoOffsetY = String(offsetYPct);
      }
    }
    return;
  }

  const mainVideo = document.querySelector('video[data-main-video="true"]');
  if (mainVideo) {
    mainVideo.style.transformOrigin = "center center";
    mainVideo.style.transform = transformVal;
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

function ensureFrameGuides(frame) {
  let guideX = frame.querySelector(".kmx-vt-guide-x");
  let guideY = frame.querySelector(".kmx-vt-guide-y");
  let hud = frame.querySelector(".kmx-vt-drag-hud");
  if (!guideX) {
    guideX = document.createElement("div");
    guideX.className = "kmx-vt-guide-x";
    frame.appendChild(guideX);
  }
  if (!guideY) {
    guideY = document.createElement("div");
    guideY.className = "kmx-vt-guide-y";
    frame.appendChild(guideY);
  }
  if (!hud) {
    hud = document.createElement("div");
    hud.className = "kmx-vt-drag-hud";
    frame.appendChild(hud);
  }
  return { guideX, guideY, hud };
}

function initVideoTransformAddon() {
  if (window.__karamaxVideoTransformInstalled) return;
  window.__karamaxVideoTransformInstalled = true;

  let collapsed = false;
  let mountedRoot = null;
  let sliderEl = null;
  let inputEl = null;
  let posXInputEl = null;
  let posYInputEl = null;
  let resetBtnEl = null;
  let centerBtnEl = null;
  let hintEl = null;
  let editingField = null; // null | "scale" | "x" | "y"
  let suppressClickUntil = 0;

  function syncUiFromStore(overrideTf = null) {
    const st = useStudioStore.getState();
    const tf = overrideTf || readVideoTransform(st);
    const dims = getEffectiveCanvasDims(st);
    applyPreviewVideoTransform(tf);
    if (!mountedRoot || !mountedRoot.isConnected) return;

    const sliderVal = Math.min(MAX_SLIDER_PCT, Math.max(MIN_SCALE_PCT, tf.scalePct));
    const fillPct = ((sliderVal - MIN_SCALE_PCT) / (MAX_SLIDER_PCT - MIN_SCALE_PCT)) * 100;
    if (sliderEl) {
      sliderEl.value = String(sliderVal);
      sliderEl.style.setProperty("--kmx-vt-pct", `${fillPct.toFixed(2)}%`);
    }
    if (inputEl && editingField !== "scale") {
      inputEl.value = String(tf.scalePct);
    }
    const pxX = pctToPx(tf.offsetXPct, dims.w);
    const pxY = pctToPx(tf.offsetYPct, dims.h);
    if (posXInputEl && editingField !== "x") {
      posXInputEl.value = String(pxX);
    }
    if (posYInputEl && editingField !== "y") {
      posYInputEl.value = String(pxY);
    }
    const isAllDefault = tf.scalePct === DEFAULT_SCALE_PCT && pxX === 0 && pxY === 0;
    if (resetBtnEl) {
      resetBtnEl.disabled = isAllDefault;
    }
    if (centerBtnEl) {
      centerBtnEl.disabled = pxX === 0 && pxY === 0;
    }
    if (hintEl) {
      hintEl.textContent =
        tf.scalePct === 100 ? "Mặc định" : tf.scalePct > 100 ? `Phóng to ${tf.scalePct}%` : `Thu nhỏ ${tf.scalePct}%`;
    }
  }

  function buildAxisBox(axis) {
    const isX = axis === "x";
    const box = document.createElement("div");
    box.className = "kmx-vt-pos-box";

    const tag = document.createElement("span");
    tag.className = "kmx-vt-axis-tag";
    tag.textContent = isX ? "X" : "Y";
    tag.title = `Kéo ngang để chỉnh vị trí ${isX ? "X" : "Y"} (nhấp đúp để về 0)`;

    tag.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      writeVideoTransformPatch(isX ? { offsetXPct: 0 } : { offsetYPct: 0 });
      syncUiFromStore();
    });

    tag.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const st0 = useStudioStore.getState();
      const dims = getEffectiveCanvasDims(st0);
      const refDim = isX ? dims.w : dims.h;
      const startX = ev.clientX;
      const tf0 = readVideoTransform(st0);
      const startPx = pctToPx(isX ? tf0.offsetXPct : tf0.offsetYPct, refDim);

      let livePct = isX ? tf0.offsetXPct : tf0.offsetYPct;
      let dirty = false;
      const onMove = (mv) => {
        const mult = mv.shiftKey ? 5 : 1;
        const deltaPx = Math.round((mv.clientX - startX) * mult);
        const nextPct = pxToPct(startPx + deltaPx, refDim);
        if (nextPct === livePct) return;
        livePct = nextPct;
        dirty = true;
        // 120fps direct-DOM preview transform (0 React commits during drag)
        syncUiFromStore({
          ...tf0,
          ...(isX ? { offsetXPct: livePct } : { offsetYPct: livePct })
        });
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (dirty) {
          writeVideoTransformPatch(isX ? { offsetXPct: livePct } : { offsetYPct: livePct });
          syncUiFromStore();
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });

    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "numeric";
    input.className = "kmx-vt-pos-input";
    input.setAttribute("aria-label", `Vị trí ${isX ? "X" : "Y"} (px)`);

    const commitPos = () => {
      editingField = null;
      const cleaned = String(input.value || "").replace(/[^\d.-]/g, "");
      if (cleaned === "" || cleaned === "-" || !Number.isFinite(parseFloat(cleaned))) {
        syncUiFromStore();
        return;
      }
      const dims = getEffectiveCanvasDims(useStudioStore.getState());
      const refDim = isX ? dims.w : dims.h;
      const nextPct = pxToPct(parseFloat(cleaned), refDim);
      writeVideoTransformPatch(isX ? { offsetXPct: nextPct } : { offsetYPct: nextPct });
      syncUiFromStore();
    };

    input.addEventListener("focus", () => {
      editingField = axis;
      window.setTimeout(() => {
        try {
          input.select();
        } catch {
          // ignore
        }
      }, 0);
    });
    input.addEventListener("blur", commitPos);
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitPos();
        input.blur();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        editingField = null;
        syncUiFromStore();
        input.blur();
      } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
        ev.preventDefault();
        const st = useStudioStore.getState();
        const dims = getEffectiveCanvasDims(st);
        const refDim = isX ? dims.w : dims.h;
        const tf = readVideoTransform(st);
        const curPx = pctToPx(isX ? tf.offsetXPct : tf.offsetYPct, refDim);
        const delta = (ev.key === "ArrowUp" ? 1 : -1) * (ev.shiftKey ? 10 : 1);
        const nextPct = pxToPct(curPx + delta, refDim);
        writeVideoTransformPatch(isX ? { offsetXPct: nextPct } : { offsetYPct: nextPct });
        input.value = String(pctToPx(nextPct, refDim));
        syncUiFromStore();
      }
    });

    const stepper = document.createElement("div");
    stepper.className = "kmx-vt-stepper";

    const nudge = (dir, big) => {
      const st = useStudioStore.getState();
      const dims = getEffectiveCanvasDims(st);
      const refDim = isX ? dims.w : dims.h;
      const tf = readVideoTransform(st);
      const curPx = pctToPx(isX ? tf.offsetXPct : tf.offsetYPct, refDim);
      const nextPct = pxToPct(curPx + dir * (big ? 10 : 1), refDim);
      writeVideoTransformPatch(isX ? { offsetXPct: nextPct } : { offsetYPct: nextPct });
      syncUiFromStore();
    };

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "kmx-vt-step-btn";
    upBtn.tabIndex = -1;
    upBtn.title = `Tăng ${isX ? "X" : "Y"} (+1 px, giữ Shift +10 px)`;
    upBtn.innerHTML = buildChevronSvg(true);
    upBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      nudge(1, ev.shiftKey);
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "kmx-vt-step-btn";
    downBtn.tabIndex = -1;
    downBtn.title = `Giảm ${isX ? "X" : "Y"} (-1 px, giữ Shift -10 px)`;
    downBtn.innerHTML = buildChevronSvg(false);
    downBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      nudge(-1, ev.shiftKey);
    });

    stepper.appendChild(upBtn);
    stepper.appendChild(downBtn);

    box.appendChild(tag);
    box.appendChild(input);
    box.appendChild(stepper);
    return { box, input };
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
    resetBtn.title = "Đặt lại tỷ lệ (100%) và vị trí (0, 0)";
    resetBtn.innerHTML = buildResetSvg();
    resetBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      editingField = null;
      writeVideoTransformPatch({ scalePct: DEFAULT_SCALE_PCT, offsetXPct: 0, offsetYPct: 0 });
      syncUiFromStore();
    });

    header.appendChild(toggleBtn);
    header.appendChild(resetBtn);
    root.appendChild(header);

    // Body: Scale row + Position X/Y row + Drag hint
    const body = document.createElement("div");
    body.className = "kmx-vt-body";

    // Block 1: Tỷ lệ (Scale)
    const scaleBlock = document.createElement("div");
    const labelRow = document.createElement("div");
    labelRow.className = "kmx-vt-label-row";

    const lbl = document.createElement("span");
    lbl.className = "kmx-vt-label";
    lbl.textContent = "Tỷ lệ";
    lbl.title = "Nhấp đúp để đặt lại về 100%";
    lbl.addEventListener("dblclick", () => {
      writeVideoTransformPatch({ scalePct: DEFAULT_SCALE_PCT });
      syncUiFromStore();
    });

    const hint = document.createElement("span");
    hint.className = "kmx-vt-hint";
    hint.textContent = "Mặc định";

    labelRow.appendChild(lbl);
    labelRow.appendChild(hint);
    scaleBlock.appendChild(labelRow);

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
    let liveSliderScale = null;
    const commitSliderScale = () => {
      if (liveSliderScale === null) return;
      const toCommit = liveSliderScale;
      liveSliderScale = null;
      writeVideoTransformPatch({ scalePct: toCommit });
      syncUiFromStore();
    };
    slider.addEventListener("input", () => {
      const v = clampScalePct(slider.value, MAX_SLIDER_PCT);
      liveSliderScale = v;
      const curTf = readVideoTransform(useStudioStore.getState());
      // 120fps direct-DOM video scale preview; commits cleanly to store on release
      syncUiFromStore({ ...curTf, scalePct: v });
    });
    slider.addEventListener("change", commitSliderScale);
    slider.addEventListener("pointerup", commitSliderScale);
    slider.addEventListener("keyup", commitSliderScale);
    slider.addEventListener("blur", commitSliderScale);
    slider.addEventListener("dblclick", () => {
      liveSliderScale = null;
      writeVideoTransformPatch({ scalePct: DEFAULT_SCALE_PCT });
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

    const commitScale = () => {
      editingField = null;
      const cleaned = String(input.value || "").replace(/[^\d.]/g, "");
      if (!cleaned) {
        syncUiFromStore();
        return;
      }
      const next = clampScalePct(parseFloat(cleaned), MAX_INPUT_PCT);
      writeVideoTransformPatch({ scalePct: next });
      syncUiFromStore();
    };

    input.addEventListener("focus", () => {
      editingField = "scale";
      window.setTimeout(() => {
        try {
          input.select();
        } catch {
          // ignore
        }
      }, 0);
    });
    input.addEventListener("blur", commitScale);
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitScale();
        input.blur();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        editingField = null;
        syncUiFromStore();
        input.blur();
      } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
        ev.preventDefault();
        const delta = (ev.key === "ArrowUp" ? 1 : -1) * (ev.shiftKey ? 10 : 1);
        const cur = readVideoTransform(useStudioStore.getState()).scalePct;
        const next = clampScalePct(cur + delta, MAX_INPUT_PCT);
        writeVideoTransformPatch({ scalePct: next });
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
      const cur = readVideoTransform(useStudioStore.getState()).scalePct;
      writeVideoTransformPatch({ scalePct: cur + (ev.shiftKey ? 10 : 1) });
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
      const cur = readVideoTransform(useStudioStore.getState()).scalePct;
      writeVideoTransformPatch({ scalePct: cur - (ev.shiftKey ? 10 : 1) });
      syncUiFromStore();
    });

    stepper.appendChild(upBtn);
    stepper.appendChild(downBtn);

    numBox.appendChild(input);
    numBox.appendChild(unit);
    numBox.appendChild(stepper);
    controlRow.appendChild(numBox);
    scaleBlock.appendChild(controlRow);
    body.appendChild(scaleBlock);

    // Block 2: Vị trí (X, Y)
    const posRow = document.createElement("div");
    posRow.className = "kmx-vt-pos-row";

    const posLbl = document.createElement("span");
    posLbl.className = "kmx-vt-label";
    posLbl.textContent = "Vị trí";
    posLbl.title = "Nhấp đúp để căn giữa (X=0, Y=0)";
    posLbl.addEventListener("dblclick", () => {
      writeVideoTransformPatch({ offsetXPct: 0, offsetYPct: 0 });
      syncUiFromStore();
    });

    const xCtrl = buildAxisBox("x");
    const yCtrl = buildAxisBox("y");

    posRow.appendChild(posLbl);
    posRow.appendChild(xCtrl.box);
    posRow.appendChild(yCtrl.box);
    body.appendChild(posRow);

    // Subtle tip + quick center button
    const tipRow = document.createElement("div");
    tipRow.className = "kmx-vt-drag-tip";

    const tipTxt = document.createElement("span");
    tipTxt.textContent = "Kéo trực tiếp màn hình để dời video";

    const centerBtn = document.createElement("button");
    centerBtn.type = "button";
    centerBtn.className = "kmx-vt-center-btn";
    centerBtn.textContent = "Căn giữa";
    centerBtn.title = "Đưa video về chính giữa (X=0, Y=0)";
    centerBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      writeVideoTransformPatch({ offsetXPct: 0, offsetYPct: 0 });
      syncUiFromStore();
    });

    tipRow.appendChild(tipTxt);
    tipRow.appendChild(centerBtn);
    body.appendChild(tipRow);

    root.appendChild(body);

    mountedRoot = root;
    sliderEl = slider;
    inputEl = input;
    posXInputEl = xCtrl.input;
    posYInputEl = yCtrl.input;
    resetBtnEl = resetBtn;
    centerBtnEl = centerBtn;
    hintEl = hint;

    return root;
  }

  // Direct Mouse Drag on the Preview Screen to reposition video freely (CapCut-style)
  function installDirectScreenDrag() {
    if (window.__karamaxVideoScreenDragInstalled) return;
    window.__karamaxVideoScreenDragInstalled = true;

    // Swallow trailing click right after finishing a drag so video doesn't play/pause
    document.addEventListener(
      "click",
      (ev) => {
        if (performance.now() < suppressClickUntil) {
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation();
        }
      },
      true
    );

    document.addEventListener(
      "pointerdown",
      (ev) => {
        if (ev.button !== 0) return;
        const target = ev.target;
        if (!(target instanceof Element)) return;
        const frame = target.closest('[data-preview-canvas-frame="true"]');
        if (!frame) return;
        // Ignore clicks on buttons, inputs, missing-media card, or HUD overlays
        if (target.closest("button, input, select, textarea, a, [data-stage-hud], [data-missing-media-stage]")) return;

        // Do not clash with Record mode or manual viewport zoom panning (>100%)
        const st0 = useStudioStore.getState();
        if (st0?.recordSession?.active) return;
        const vpMode = frame.getAttribute("data-viewport-mode") || "fit";
        const vpZoom = Number(frame.getAttribute("data-viewport-zoom") || 100);
        if (vpMode === "manual" && vpZoom > 101 && !ev.altKey) return;

        // Require at least one visible video inside the frame
        const hasVideo = Boolean(frame.querySelector("video"));
        if (!hasVideo) return;

        const rect = frame.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) return;

        const startClientX = ev.clientX;
        const startClientY = ev.clientY;
        const tf0 = readVideoTransform(st0);
        const dims = getEffectiveCanvasDims(st0);
        let moved = false;
        let guides = null;

        let lastDragX = tf0.offsetXPct;
        let lastDragY = tf0.offsetYPct;

        const onMove = (mv) => {
          const dxPxScreen = mv.clientX - startClientX;
          const dyPxScreen = mv.clientY - startClientY;
          if (!moved) {
            if (Math.hypot(dxPxScreen, dyPxScreen) < 4) return;
            moved = true;
            frame.setAttribute("data-kmx-video-dragging", "true");
            guides = ensureFrameGuides(frame);
          }
          mv.preventDefault();

          let effDx = dxPxScreen;
          let effDy = dyPxScreen;
          if (mv.shiftKey) {
            if (Math.abs(effDx) >= Math.abs(effDy)) effDy = 0;
            else effDx = 0;
          }

          let nextX = clampOffsetPct(tf0.offsetXPct + (effDx / rect.width) * 100);
          let nextY = clampOffsetPct(tf0.offsetYPct + (effDy / rect.height) * 100);

          let snapX = false;
          let snapY = false;
          if (!mv.altKey) {
            if (Math.abs(nextX) <= SNAP_THRESHOLD_PCT) {
              nextX = 0;
              snapX = true;
            }
            if (Math.abs(nextY) <= SNAP_THRESHOLD_PCT) {
              nextY = 0;
              snapY = true;
            }
          }

          lastDragX = nextX;
          lastDragY = nextY;
          // 120fps direct-DOM video reposition (zero React store writes mid-drag)
          syncUiFromStore({ ...tf0, offsetXPct: nextX, offsetYPct: nextY });

          if (guides) {
            guides.guideY.classList.toggle("is-visible", snapX);
            guides.guideX.classList.toggle("is-visible", snapY);
            const pxX = pctToPx(nextX, dims.w);
            const pxY = pctToPx(nextY, dims.h);
            const signX = pxX > 0 ? `+${pxX}` : String(pxX);
            const signY = pxY > 0 ? `+${pxY}` : String(pxY);
            guides.hud.textContent = `X: ${signX} px · Y: ${signY} px · ${tf0.scalePct}%`;
            guides.hud.classList.add("is-visible");
          }
        };

        const cleanup = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (moved) {
            frame.removeAttribute("data-kmx-video-dragging");
            if (guides) {
              guides.guideX.classList.remove("is-visible");
              guides.guideY.classList.remove("is-visible");
              guides.hud.classList.remove("is-visible");
            }
            writeVideoTransformPatch({ offsetXPct: lastDragX, offsetYPct: lastDragY });
            syncUiFromStore();
            suppressClickUntil = performance.now() + 260;
          }
        };

        const onUp = () => cleanup();

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      },
      true
    );
  }

  function ensureMounted() {
    const tf = readVideoTransform(useStudioStore.getState());
    applyPreviewVideoTransform(tf);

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

  installDirectScreenDrag();

  useStudioStore.subscribe((state, prev) => {
    const nextTf = readVideoTransform(state);
    const prevTf = readVideoTransform(prev);
    const nextDims = getEffectiveCanvasDims(state);
    const prevDims = getEffectiveCanvasDims(prev);
    if (
      nextTf.scalePct !== prevTf.scalePct ||
      nextTf.offsetXPct !== prevTf.offsetXPct ||
      nextTf.offsetYPct !== prevTf.offsetYPct ||
      nextDims.w !== prevDims.w ||
      nextDims.h !== prevDims.h ||
      state?.activeProjectId !== prev?.activeProjectId ||
      state?.currentVideo?.videoUrl !== prev?.currentVideo?.videoUrl ||
      state?.backgroundVideo?.videoUrl !== prev?.backgroundVideo?.videoUrl ||
      state?.useBackgroundVideo !== prev?.useBackgroundVideo
    ) {
      scheduleEnsure();
    }
  });

  const observer = new MutationObserver((muts) => {
    let addedVideoOrFrame = false;
    let hasAddedEl = false;
    for (const m of muts) {
      if (!m.addedNodes || m.addedNodes.length === 0) continue;
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        hasAddedEl = true;
        if (n.tagName === "VIDEO" || n.getAttribute?.("data-preview-canvas-frame") === "true" || n.querySelector?.("video")) {
          addedVideoOrFrame = true;
          break;
        }
      }
      if (addedVideoOrFrame) break;
    }
    if (!hasAddedEl) return;
    if (mountedRoot && mountedRoot.isConnected && !addedVideoOrFrame) return;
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

  scheduleEnsure();
  window.setTimeout(scheduleEnsure, 400);
}

initVideoTransformAddon();
