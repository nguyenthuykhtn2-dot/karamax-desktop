// Karamax Live Preview Effects, Blend Mode & Transitions Fix Addon
// Fixes Live Preview parity without modifying the frozen UI bundle:
// 1. Unblocks CSS mix-blend-mode ("Hòa trộn": effects.blendMode & subtitle.blendMode)
//    so lyrics genuinely blend with the <video> layer instead of being trapped by
//    identity transforms / will-change stacking contexts.
// 2. Preserves base letter fill when overlayScope === "stroke-only" ("Chỉ viền chữ").
// 3. Implements effects.showingScope ("all-rows" | "current-rows" | "actor-rows").
// 4. Applies live brightness feedback for gradientOverlayLightenPct ("Tăng sáng").
// 5. Fixes transition In/Out timing (including exit transitions when postRollSpan < 40ms)
//    during playback AND plays an instant 1-shot preview animation when editing
//    transition settings while paused.

import { u as useStudioStore } from "../index-BMfrwukX.js";
import { scheduleCanvasSlots } from "../karaokeCanvasEngine.js";

const DEFAULT_EFF = {
  gradientOverlayEnabled: true,
  gradientOverlayLightenPct: 0,
  overlayScope: "default",
  showingScope: "all-rows",
  blendMode: "normal",
  transitionEnabled: false,
  transitionScope: "every-row",
  transitionInType: "crossfade",
  transitionInDurationMs: 220,
  transitionInAmount: 24,
  transitionInCurve: "ease-out",
  transitionOutSameAsIn: true,
  transitionOutType: "crossfade",
  transitionOutDurationMs: 220
};

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function evalCurve(tRaw, curve) {
  const t = clamp01(tRaw);
  if (curve === "linear") return t;
  if (curve === "ease-in") return t * t;
  if (curve === "ease-inout") return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  if (curve === "spring") {
    if (t === 0 || t === 1) return t;
    return 1 + Math.pow(2, -8 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) * 0.45;
  }
  return 1 - Math.pow(1 - t, 3);
}

function resolvePreviewStyleInfo(style) {
  const kmx = style?.karamax || {};
  const basic = kmx.basic || {};
  const sub = kmx.subtitle || {};
  const eff = { ...DEFAULT_EFF, ...(kmx.effects || {}) };
  return {
    basic,
    subBlend: String(sub.blendMode || "normal").toLowerCase(),
    effBlend: String(eff.blendMode || "normal").toLowerCase(),
    eff
  };
}

function findStageNodes() {
  const introCanvas = document.querySelector('canvas[data-intro-card-canvas="true"]');
  if (!introCanvas || !introCanvas.parentElement) return null;
  const overlayRoot = introCanvas.parentElement;
  const lyricsCanvas =
    introCanvas.previousElementSibling && introCanvas.previousElementSibling.tagName === "CANVAS"
      ? introCanvas.previousElementSibling
      : null;
  const lyricsContainer =
    introCanvas.nextElementSibling && introCanvas.nextElementSibling.tagName === "DIV"
      ? introCanvas.nextElementSibling
      : null;
  return { overlayRoot, introCanvas, lyricsCanvas, lyricsContainer };
}

function getRowNodes(lyricsContainer) {
  if (!lyricsContainer) return [];
  return Array.from(lyricsContainer.querySelectorAll(":scope > div[data-font-tick]"));
}

function getLiveSec(st) {
  if (st?.isPlaying) {
    const vid = document.querySelector("video");
    if (vid && Number.isFinite(vid.currentTime) && vid.readyState >= 1) {
      return Math.max(0, vid.currentTime - (Number(st.syncOffsetMs) || 0) / 1000);
    }
    const aud = document.querySelector("audio");
    if (aud && Number.isFinite(aud.currentTime) && aud.readyState >= 1) {
      return Math.max(0, aud.currentTime - (Number(st.syncOffsetMs) || 0) / 1000);
    }
  }
  return Math.max(0, (Number(st?.currentTime) || 0) - (Number(st?.syncOffsetMs) || 0) / 1000);
}

function computeTransitionCss(type, p, amtPx, isExit) {
  const dir = isExit ? 1 : -1;
  const op = clamp01(p);
  let tf = "";
  if (type === "falling") tf = `translateY(${((1 - p) * amtPx * dir).toFixed(1)}px)`;
  else if (type === "roll") tf = `translateX(${((1 - p) * amtPx * 1.4 * dir).toFixed(1)}px)`;
  else if (type === "zoom") tf = `scale(${((isExit ? 0.75 : 0.72) + (isExit ? 0.25 : 0.28) * p).toFixed(3)})`;
  else if (type === "twist") tf = `rotate(${((1 - p) * 14 * dir).toFixed(1)}deg)`;
  return { opacity: op, transform: tf };
}

function findActiveSlotItem(items, t) {
  if (!Array.isArray(items)) return null;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const s = Number.isFinite(it.displayStart) ? it.displayStart : it.slotStart;
    const e = Number.isFinite(it.displayEnd) ? it.displayEnd : it.slotEnd;
    if (t >= s && t <= e) {
      return { ...it, slotStart: s, slotEnd: e, isPreRoll: t < (it.singStart ?? it.line?.startTime ?? 0) };
    }
  }
  return null;
}

function buildTransitionKey(eff) {
  return [
    eff.transitionEnabled ? 1 : 0,
    eff.transitionScope,
    eff.transitionInType,
    eff.transitionInDurationMs,
    eff.transitionInAmount,
    eff.transitionInCurve,
    eff.transitionOutSameAsIn ? 1 : 0,
    eff.transitionOutType,
    eff.transitionOutDurationMs
  ].join("|");
}

function initEffectsBlendFixAddon() {
  let demoAnim = null; // { startMs, inDurMs, holdMs, outDurMs, inType, outType, amtPx, curve, onlyOut }
  let lastTransKey = "";
  let cachedSchedule = null;
  let cachedSchedSig = "";
  let rafId = 0;

  const getSchedule = (st) => {
    const lines = Array.isArray(st?.lyricsLines) ? st.lyricsLines : [];
    const timed = lines.filter((l) => l && l.hasTiming !== false);
    const sig = `${st?.activeProjectId}|${timed.length}|${st?.subtitleStyle?.karamax?.basic?.showRows}|${st?.subtitleStyle?.karamax?.basic?.stepInMs}`;
    if (cachedSchedule && cachedSchedSig === sig) return cachedSchedule;
    cachedSchedSig = sig;
    cachedSchedule = scheduleCanvasSlots(timed, st?.subtitleStyle || {});
    return cachedSchedule;
  };

  const applyBlendModes = (nodes, info) => {
    const { subBlend, effBlend } = info;
    const activeBlend = effBlend !== "normal" ? effBlend : subBlend;

    if (nodes.lyricsCanvas) {
      nodes.lyricsCanvas.style.mixBlendMode = activeBlend !== "normal" ? activeBlend : "";
    }
    const lc = nodes.lyricsContainer;
    if (!lc) return;

    const rows = getRowNodes(lc);
    if (activeBlend === "normal") {
      if (lc.dataset.kmxBlendApplied) {
        lc.style.mixBlendMode = "";
        delete lc.dataset.kmxBlendApplied;
      }
      return;
    }

    // Apply blend mode directly on lyricsContainer (sibling of <video>, zero stacking barrier)
    // so all 12 modes (Soft Light, Screen, Multiply, Overlay, Difference, ...) blend straight
    // against the video pixels AND match Skia/FFmpeg export 1:1 (avoiding white-base cancellation).
    lc.style.mixBlendMode = activeBlend;
    lc.dataset.kmxBlendApplied = activeBlend;
    for (const row of rows) {
      const inner = row.firstElementChild;
      if (inner && inner.style.mixBlendMode) inner.style.mixBlendMode = "";
      for (const ov of row.querySelectorAll('span[aria-hidden="true"]')) {
        if (ov.style.mixBlendMode) ov.style.mixBlendMode = "";
      }
    }
  };

  const applyStrokeOnlyAndLighten = (lc, eff) => {
    if (!lc) return;
    const isStrokeOnly = eff.overlayScope === "stroke-only";
    const lightenPct = eff.gradientOverlayEnabled ? Math.max(0, Math.min(100, Number(eff.gradientOverlayLightenPct) || 0)) : 0;
    const rows = getRowNodes(lc);

    for (const row of rows) {
      const wrappers = row.querySelectorAll("span.relative.inline-flex");
      for (const w of wrappers) {
        const spans = Array.from(w.children).filter((c) => c.tagName === "SPAN" && !c.classList.contains("invisible"));
        // Locate base span (non-aria-hidden) and overlay span (aria-hidden="true")
        const baseSpan = spans.find((s) => s.getAttribute("aria-hidden") !== "true" && s.style.position === "absolute");
        const overlaySpan = spans.find((s) => s.getAttribute("aria-hidden") === "true" && s.style.position === "absolute");

        if (isStrokeOnly && baseSpan) {
          if (baseSpan.style.visibility === "hidden") baseSpan.style.visibility = "visible";
          if (baseSpan.style.maskImage) baseSpan.style.maskImage = "";
          if (baseSpan.style.webkitMaskImage) baseSpan.style.webkitMaskImage = "";
          if (baseSpan.style.clipPath) baseSpan.style.clipPath = "";
        }

        if (overlaySpan && lightenPct > 0 && overlaySpan.style.opacity !== "0") {
          const brightToken = `brightness(${(1 + lightenPct / 100).toFixed(2)})`;
          const curF = overlaySpan.style.filter || "";
          if (!curF.includes("brightness(")) {
            overlaySpan.style.filter = curF ? `${curF} ${brightToken}` : brightToken;
            overlaySpan.dataset.kmxLighten = "1";
          }
        } else if (overlaySpan && overlaySpan.dataset.kmxLighten && lightenPct === 0) {
          overlaySpan.style.filter = (overlaySpan.style.filter || "").replace(/\bbrightness\([^)]*\)/g, "").trim();
          delete overlaySpan.dataset.kmxLighten;
        }
      }
    }
  };

  const applyShowingScope = (lc, st, eff) => {
    if (!lc) return;
    const rows = getRowNodes(lc);
    if (rows.length < 2) {
      if (rows[0] && rows[0].dataset.kmxScopeHidden) {
        rows[0].style.visibility = "";
        delete rows[0].dataset.kmxScopeHidden;
      }
      return;
    }

    const scope = eff.showingScope || "all-rows";
    const setHidden = (el, hide) => {
      if (hide) {
        el.style.visibility = "hidden";
        el.dataset.kmxScopeHidden = "1";
      } else if (el.dataset.kmxScopeHidden) {
        el.style.visibility = "";
        delete el.dataset.kmxScopeHidden;
      }
    };

    if (scope === "all-rows") {
      setHidden(rows[0], false);
      setHidden(rows[1], false);
      return;
    }

    const sched = getSchedule(st);
    const t = getLiveSec(st);
    const topSlot = st?.isPlaying ? findActiveSlotItem(sched.topItems, t) : null;
    const botSlot = st?.isPlaying ? findActiveSlotItem(sched.bottomItems, t) : null;

    if (scope === "current-rows") {
      if (!st?.isPlaying) {
        // When paused, row 0 is active selected line (demoWipe 58%) and row 1 is waiting next line
        setHidden(rows[0], false);
        setHidden(rows[1], true);
        return;
      }
      const topAct = Boolean(topSlot && !topSlot.isPreRoll && t >= (topSlot.singStart ?? topSlot.line?.startTime ?? 0) - 0.02);
      const botAct = Boolean(botSlot && !botSlot.isPreRoll && t >= (botSlot.singStart ?? botSlot.line?.startTime ?? 0) - 0.02);
      if (topAct && !botAct) {
        setHidden(rows[0], false);
        setHidden(rows[1], true);
      } else if (botAct && !topAct) {
        setHidden(rows[0], true);
        setHidden(rows[1], false);
      } else {
        setHidden(rows[0], false);
        setHidden(rows[1], false);
      }
      return;
    }

    if (scope === "actor-rows") {
      let actor0 = "";
      let actor1 = "";
      let activeIdx = 0;
      if (st?.isPlaying && topSlot && botSlot) {
        actor0 = String(topSlot.line?.actorName || topSlot.line?.role || "").trim().toLowerCase();
        actor1 = String(botSlot.line?.actorName || botSlot.line?.role || "").trim().toLowerCase();
        const botAct = !botSlot.isPreRoll && t >= (botSlot.singStart ?? botSlot.line?.startTime ?? 0) - 0.02;
        const topAct = !topSlot.isPreRoll && t >= (topSlot.singStart ?? topSlot.line?.startTime ?? 0) - 0.02;
        activeIdx = botAct && !topAct ? 1 : 0;
      } else {
        const lines = st?.lyricsLines || [];
        const selIdx = Number.isFinite(st?.selectedLineIndex) ? st.selectedLineIndex : 0;
        actor0 = String(lines[selIdx]?.actorName || lines[selIdx]?.role || "").trim().toLowerCase();
        actor1 = String(lines[selIdx + 1]?.actorName || lines[selIdx + 1]?.role || "").trim().toLowerCase();
        activeIdx = 0;
      }
      const refActor = activeIdx === 0 ? actor0 : actor1;
      setHidden(rows[0], actor0 !== refActor);
      setHidden(rows[1], actor1 !== refActor);
    }
  };

  const applyLiveOrDemoTransitions = (lc, st, eff) => {
    if (!lc) return;
    const rows = getRowNodes(lc);
    const clearRowOverride = (row) => {
      if (row.dataset.kmxTransApplied) {
        row.style.opacity = "";
        row.style.transform = "";
        delete row.dataset.kmxTransApplied;
      }
    };

    // 1. Paused 1-shot preview animation when editing transition controls
    if (demoAnim && !st?.isPlaying) {
      const elapsed = performance.now() - demoAnim.startMs;
      const tInEnd = demoAnim.onlyOut ? 0 : demoAnim.inDurMs;
      const tHoldEnd = tInEnd + (demoAnim.onlyOut ? 120 : demoAnim.holdMs);
      const tOutEnd = tHoldEnd + demoAnim.outDurMs;
      const tSettleEnd = tOutEnd + 180;

      if (elapsed >= tSettleEnd) {
        demoAnim = null;
        rows.forEach(clearRowOverride);
        return;
      }

      let css = { opacity: 1, transform: "" };
      if (!demoAnim.onlyOut && elapsed < tInEnd && demoAnim.inType !== "none") {
        const p = evalCurve(elapsed / Math.max(1, demoAnim.inDurMs), demoAnim.curve);
        css = computeTransitionCss(demoAnim.inType, p, demoAnim.amtPx, false);
      } else if (elapsed >= tHoldEnd && elapsed < tOutEnd && demoAnim.outType !== "none") {
        const p = evalCurve(1 - (elapsed - tHoldEnd) / Math.max(1, demoAnim.outDurMs), demoAnim.curve);
        css = computeTransitionCss(demoAnim.outType, p, demoAnim.amtPx, true);
      } else if (elapsed >= tOutEnd) {
        css = { opacity: clamp01((elapsed - tOutEnd) / 180), transform: "" };
      }

      for (const row of rows) {
        row.style.opacity = css.opacity.toFixed(3);
        row.style.transform = css.transform || "";
        row.dataset.kmxTransApplied = "demo";
      }
      return;
    }

    // 2. Active playback: fix clipped inDur & zeroed outDur on exit transitions!
    if (!eff.transitionEnabled || !st?.isPlaying) {
      rows.forEach(clearRowOverride);
      return;
    }

    const sched = getSchedule(st);
    const t = getLiveSec(st);
    const slots = [findActiveSlotItem(sched.topItems, t), findActiveSlotItem(sched.bottomItems, t)];
    const rawInDur = Math.max(0.05, (Number(eff.transitionInDurationMs) || 220) / 1000);
    const outType = eff.transitionOutSameAsIn ? eff.transitionInType : eff.transitionOutType;
    const rawOutDur = Math.max(
      0.05,
      ((eff.transitionOutSameAsIn ? eff.transitionInDurationMs : eff.transitionOutDurationMs) || 220) / 1000
    );
    const scaleRatio = Math.max(0.35, (lc.parentElement?.clientHeight || 540) / 540);
    const amtPx = (Number(eff.transitionInAmount) || 24) * scaleRatio;

    for (let i = 0; i < rows.length; i++) {
      const slot = slots[i];
      const row = rows[i];
      if (!slot) {
        clearRowOverride(row);
        continue;
      }
      const slotSpan = Math.max(0.1, slot.slotEnd - slot.slotStart);
      const preRoll = Math.max(0, (slot.singStart ?? slot.line.startTime) - slot.slotStart);
      const postRoll = Math.max(0, slot.slotEnd - (slot.singEnd ?? slot.line.endTime));
      const inDur = preRoll >= rawInDur ? rawInDur : Math.min(rawInDur, slotSpan * 0.48);
      const outDur = postRoll >= rawOutDur ? rawOutDur : Math.min(rawOutDur, slotSpan * 0.48);
      const applyIn = eff.transitionScope === "every-row" || Boolean(slot.isSectionStart);
      const applyOut = eff.transitionScope === "every-row" || Boolean(slot.isSectionEnd);

      // Apply exit transition when native renderer skipped it (postRoll < 0.04s)
      if (applyOut && outType !== "none" && postRoll < 0.04 && outDur > 0 && slot.slotEnd - t < outDur) {
        const p = evalCurve((slot.slotEnd - t) / outDur, eff.transitionInCurve);
        const css = computeTransitionCss(outType, p, amtPx, true);
        row.style.opacity = css.opacity.toFixed(3);
        row.style.transform = css.transform || "";
        row.dataset.kmxTransApplied = "out";
      } else if (applyIn && eff.transitionInType !== "none" && preRoll < 0.04 && inDur > 0.12 && t - slot.slotStart >= 0.12 && t - slot.slotStart < inDur) {
        const p = evalCurve((t - slot.slotStart) / inDur, eff.transitionInCurve);
        const css = computeTransitionCss(eff.transitionInType, p, amtPx, false);
        row.style.opacity = css.opacity.toFixed(3);
        row.style.transform = css.transform || "";
        row.dataset.kmxTransApplied = "in";
      } else {
        clearRowOverride(row);
      }
    }
  };

  let hadActiveEffects = false;

  const hasAnyActiveEffect = (info) =>
    Boolean(
      info.eff.transitionEnabled ||
        info.eff.overlayScope === "stroke-only" ||
        info.eff.showingScope !== "all-rows" ||
        info.effBlend !== "normal" ||
        info.subBlend !== "normal" ||
        (info.eff.gradientOverlayEnabled && Number(info.eff.gradientOverlayLightenPct) > 0)
    );

  const syncOnce = () => {
    const st = useStudioStore.getState();
    const info = resolvePreviewStyleInfo(st?.subtitleStyle);
    const activeNow = hasAnyActiveEffect(info) || Boolean(demoAnim);
    if (!activeNow && !hadActiveEffects) return;
    const nodes = findStageNodes();
    if (!nodes) return;
    hadActiveEffects = activeNow;
    applyBlendModes(nodes, info);
    applyStrokeOnlyAndLighten(nodes.lyricsContainer, info.eff);
    applyShowingScope(nodes.lyricsContainer, st, info.eff);
    applyLiveOrDemoTransitions(nodes.lyricsContainer, st, info.eff);
  };

  const needsContinuousLoop = () => {
    const st = useStudioStore.getState();
    const info = resolvePreviewStyleInfo(st?.subtitleStyle);
    if (demoAnim) return true;
    if (!st?.isPlaying) return false;
    return hasAnyActiveEffect(info);
  };

  const ensureLoop = () => {
    if (rafId) return;
    const tick = () => {
      syncOnce();
      if (needsContinuousLoop()) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };
    rafId = window.requestAnimationFrame(tick);
  };

  useStudioStore.subscribe((st, prev) => {
    if (!st || !prev) return;
    const styleChanged = st.subtitleStyle !== prev.subtitleStyle;
    const playChanged = st.isPlaying !== prev.isPlaying;
    const projChanged = st.activeProjectId !== prev.activeProjectId || st.selectedLineIndex !== prev.selectedLineIndex;
    if (!styleChanged && !playChanged && !projChanged) return;

    const info = resolvePreviewStyleInfo(st.subtitleStyle);
    if (styleChanged) {
      const prevInfo = resolvePreviewStyleInfo(prev.subtitleStyle);
      const nextKey = buildTransitionKey(info.eff);
      if (lastTransKey && nextKey !== lastTransKey && info.eff.transitionEnabled && !st.isPlaying) {
        const outChangedOnly =
          prevInfo.eff.transitionEnabled &&
          info.eff.transitionInType === prevInfo.eff.transitionInType &&
          info.eff.transitionInDurationMs === prevInfo.eff.transitionInDurationMs &&
          info.eff.transitionInAmount === prevInfo.eff.transitionInAmount &&
          info.eff.transitionInCurve === prevInfo.eff.transitionInCurve &&
          (info.eff.transitionOutType !== prevInfo.eff.transitionOutType ||
            info.eff.transitionOutDurationMs !== prevInfo.eff.transitionOutDurationMs ||
            info.eff.transitionOutSameAsIn !== prevInfo.eff.transitionOutSameAsIn);
        const outType = info.eff.transitionOutSameAsIn ? info.eff.transitionInType : info.eff.transitionOutType;
        const outDurMs = info.eff.transitionOutSameAsIn
          ? Number(info.eff.transitionInDurationMs) || 220
          : Number(info.eff.transitionOutDurationMs) || 220;
        const nodes = findStageNodes();
        const scaleRatio = Math.max(0.35, (nodes?.overlayRoot?.clientHeight || 540) / 540);
        demoAnim = {
          startMs: performance.now(),
          inDurMs: Math.max(120, Number(info.eff.transitionInDurationMs) || 220),
          holdMs: 360,
          outDurMs: outType !== "none" ? Math.max(120, outDurMs) : 0,
          inType: info.eff.transitionInType,
          outType,
          amtPx: (Number(info.eff.transitionInAmount) || 24) * scaleRatio,
          curve: info.eff.transitionInCurve,
          onlyOut: outChangedOnly
        };
      }
      lastTransKey = nextKey;
    }
    if (hasAnyActiveEffect(info) || hadActiveEffects || demoAnim) {
      ensureLoop();
    }
  });

  new MutationObserver((muts) => {
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    const info = resolvePreviewStyleInfo(useStudioStore.getState()?.subtitleStyle);
    if (hasAnyActiveEffect(info) || hadActiveEffects || demoAnim) {
      ensureLoop();
    }
  }).observe(document.body, { childList: true, subtree: true });
  lastTransKey = buildTransitionKey(resolvePreviewStyleInfo(useStudioStore.getState()?.subtitleStyle).eff);
  ensureLoop();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initEffectsBlendFixAddon, { once: true });
} else {
  initEffectsBlendFixAddon();
}
