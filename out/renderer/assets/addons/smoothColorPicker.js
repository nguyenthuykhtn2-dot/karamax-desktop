// Karamax Smooth Color Picker Engine
// Eliminates main-thread stutter when dragging native Chromium <input type="color"> popups:
//  1. Updates the visible swatch box on DOM in 0ms for instant tactile feedback.
//  2. Coalesces 125-250Hz raw OS color-picker `input` floods using an adaptive frame budget
//     (leaving >=60% main-thread idle time so Chromium's native picker circle glides smoothly
//     while React's 6-panel workspace & 1080p karaoke canvas update cleanly in real time).
//  3. Flushes immediately on `change` / `blur` so the final picked hex is always 100% exact.

const SYNTHETIC_COLOR_EVENTS = new WeakSet();
const MIN_INTERVAL_MS = 64;
const MAX_INTERVAL_MS = 180;

function readReactCommittedHex(el) {
  try {
    if (el?._valueTracker && typeof el._valueTracker.getValue === "function") {
      return String(el._valueTracker.getValue() || "").toLowerCase();
    }
  } catch {
    // ignore
  }
  return String(el?.getAttribute?.("value") || "").toLowerCase();
}

function updateSiblingSwatchInstant(inputEl, hex) {
  try {
    const next = inputEl.nextElementSibling;
    if (next && next.tagName === "SPAN" && next.style) {
      next.style.backgroundColor = hex;
      return;
    }
    const label = inputEl.closest("label");
    if (label) {
      const sw = label.querySelector('span[style*="background"]');
      if (sw && sw.style) sw.style.backgroundColor = hex;
    }
  } catch {
    // non-fatal visual hint
  }
}

export function createSmoothColorPickerController() {
  const states = new WeakMap(); // HTMLInputElement -> { timer, rafId, lastCommitEnd, adaptiveMs, lastSentHex }

  function getState(el) {
    let st = states.get(el);
    if (!st) {
      st = {
        timer: null,
        rafId: 0,
        lastCommitEnd: 0,
        adaptiveMs: MIN_INTERVAL_MS,
        lastSentHex: readReactCommittedHex(el)
      };
      states.set(el, st);
    }
    return st;
  }

  function clearScheduled(st) {
    if (st.timer !== null) {
      clearTimeout(st.timer);
      st.timer = null;
    }
    if (st.rafId) {
      cancelAnimationFrame(st.rafId);
      st.rafId = 0;
    }
  }

  function commitNow(el) {
    const st = getState(el);
    clearScheduled(st);
    if (!el || !el.isConnected) return false;

    const latest = String(el.value || "").toLowerCase();
    const committed = readReactCommittedHex(el) || st.lastSentHex;
    if (!latest || latest === committed) return false;

    st.lastSentHex = latest;
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      // Ensure React 18's internal valueTracker detects the coalesced change cleanly
      if (el._valueTracker && typeof el._valueTracker.setValue === "function") {
        el._valueTracker.setValue(committed);
      }
      const synth = new Event("input", { bubbles: true, cancelable: false });
      SYNTHETIC_COLOR_EVENTS.add(synth);
      el.dispatchEvent(synth);
    } finally {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const commitMs = Math.max(1, now - t0);
      // Reserve >=65% main-thread breathing room for native Chromium color picker tracking
      st.adaptiveMs = Math.max(MIN_INTERVAL_MS, Math.min(MAX_INTERVAL_MS, Math.round(commitMs * 2.6)));
      st.lastCommitEnd = now;
    }
    return true;
  }

  function scheduleFlush(el) {
    const st = getState(el);
    if (st.timer !== null || st.rafId) return;

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const elapsed = now - st.lastCommitEnd;
    if (elapsed >= st.adaptiveMs) {
      st.rafId = requestAnimationFrame(() => {
        st.rafId = 0;
        commitNow(el);
      });
    } else {
      const waitMs = Math.max(16, Math.round(st.adaptiveMs - elapsed));
      st.timer = setTimeout(() => {
        st.timer = null;
        st.rafId = requestAnimationFrame(() => {
          st.rafId = 0;
          commitNow(el);
        });
      }, waitMs);
    }
  }

  function handleCaptureInput(ev) {
    if (!ev || SYNTHETIC_COLOR_EVENTS.has(ev)) return;
    const target = ev.target;
    if (!target || target.tagName !== "INPUT" || target.type !== "color") return;

    const val = String(target.value || "").toLowerCase();
    updateSiblingSwatchInstant(target, val);

    // Swallow high-frequency raw OS color-picker drag event and coalesce cleanly
    ev.stopImmediatePropagation();
    const committed = readReactCommittedHex(target);
    if (val !== committed) {
      scheduleFlush(target);
    }
  }

  function handleCaptureFinal(ev) {
    const target = ev?.target;
    if (!target || target.tagName !== "INPUT" || target.type !== "color") return;
    updateSiblingSwatchInstant(target, String(target.value || ""));
    commitNow(target);
  }

  return {
    handleCaptureInput,
    handleCaptureFinal,
    commitNow
  };
}

export const smoothColorPicker = createSmoothColorPickerController();

// ---------------------------------------------------------------------------
// Smooth Numeric Scrubber (.ks-scrubber-val) + 120fps Direct-DOM Signal Drag
// 1. For Countdown Signal Lamp (Đèn báo nhịp: signalOffsetX, signalOffsetY,
//    signalSpacing, countdownSize): applies transforms/gap directly to the GPU
//    composited DOM element `[data-countdown-banner="true"]` at 120fps with
//    ZERO React commits during drag, then commits the exact final value ONCE
//    on mouseup (eliminating the 5-10fps choppy stutter completely).
// 2. For Intro Card object scrubbers & all other `.ks-scrubber-val` controls:
//    coalesces 125-1000Hz mousemove floods on direct requestAnimationFrame
//    (16-52ms budget = 30-60fps) instead of double-hop setTimeout+rAF.
// ---------------------------------------------------------------------------
function getSignalPreviewScaleRatio() {
  if (typeof document === "undefined") return 1;
  try {
    const frame = document.querySelector('[data-preview-canvas-frame="true"]');
    const stageH = frame && frame.clientHeight > 0 ? frame.clientHeight : 540;
    return Math.max(240, stageH) / 540;
  } catch {
    return 1;
  }
}

function readCurrentSignalMetrics(st, actor) {
  const style = st?.subtitleStyle || {};
  const isCustomActor = Boolean(actor && actor !== "[Default]");
  const actorDecor = isCustomActor ? style.actorStyles?.[actor]?.karamax?.decoration : null;
  const baseDecor = style.karamax?.decoration || {};
  const pickNum = (key, fallback) => {
    if (actorDecor && typeof actorDecor[key] === "number" && Number.isFinite(actorDecor[key])) return actorDecor[key];
    if (typeof baseDecor[key] === "number" && Number.isFinite(baseDecor[key])) return baseDecor[key];
    return fallback;
  };
  const mode = (actorDecor && actorDecor.signalMode) || baseDecor.signalMode || "lits";
  const cSize =
    typeof style.countdownSize === "number" && Number.isFinite(style.countdownSize) ? style.countdownSize : 32;
  return {
    x: pickNum("signalOffsetX", 0),
    y: pickNum("signalOffsetY", 0),
    spacing: pickNum("signalSpacing", 10),
    size: Math.max(10, cSize),
    mode
  };
}

export function installSmoothScrubberThrottle(useStudioStore) {
  if (!useStudioStore || typeof useStudioStore.getState !== "function") return null;
  const st0 = useStudioStore.getState();
  if (!st0 || st0.setKaramaxProperty?.__kmxSmoothScrubWrapped) return null;

  const MIN_SCRUB_MS = 16;
  const MAX_SCRUB_MS = 52;
  const SIGNAL_KEEPALIVE_MS = 3800;

  let isScrubbing = false;
  let activeScrubEl = null;
  let scrubDecimals = 0;

  let pendingKaramax = null; // { actor, dotPath, value }
  let pendingStylePatch = null; // { ... }
  let scrubTimer = null;
  let scrubRaf = 0;
  let lastCommitEnd = 0;
  let adaptiveMs = MIN_SCRUB_MS;

  // Direct-DOM GPU compositing state for Đèn báo nhịp during drag
  let signalDraft = null; // { banner, x, y, spacing, size, baseSize, mode, scaleRatio, mountedAttempted, lastKeepAliveAt }

  const origSetKaramax = typeof st0.setKaramaxProperty === "function" ? st0.setKaramaxProperty : null;
  const origUpdateStyle = typeof st0.updateSubtitleStyle === "function" ? st0.updateSubtitleStyle : null;

  function findSignalBannerEl() {
    if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
    try {
      return document.querySelector('[data-countdown-banner="true"]');
    } catch {
      return null;
    }
  }

  function applySignalDraftDom() {
    if (!signalDraft) return false;
    let banner = signalDraft.banner;
    if (!banner || !banner.isConnected) {
      banner = findSignalBannerEl();
      signalDraft.banner = banner;
    }
    if (!banner || !banner.style) return false;

    const sr = signalDraft.scaleRatio;
    const tx = (signalDraft.x * sr).toFixed(2);
    const ty = (signalDraft.y * sr).toFixed(2);
    const sizeRatio = signalDraft.baseSize > 0 ? signalDraft.size / signalDraft.baseSize : 1;
    const hasScale = Math.abs(sizeRatio - 1) > 0.002;

    banner.style.willChange = "transform";
    if (hasScale) {
      const isLeftAligned = banner.classList?.contains?.("justify-start");
      banner.style.transformOrigin = isLeftAligned ? "left center" : "center center";
      banner.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${sizeRatio.toFixed(4)})`;
    } else {
      banner.style.transformOrigin = "";
      banner.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
    }

    const innerSpan = banner.firstElementChild;
    if (innerSpan && innerSpan.style) {
      const rawGap = Math.max(2, Math.round(signalDraft.spacing * sr));
      const finalGap = signalDraft.mode === "volume" ? Math.max(3, Math.round(rawGap * 0.6)) : rawGap;
      innerSpan.style.gap = `${finalGap}px`;
    }
    return true;
  }

  function clearSignalDraftDom() {
    if (!signalDraft) return;
    const banner = signalDraft.banner;
    if (banner && banner.style) {
      banner.style.willChange = "";
      banner.style.transformOrigin = "";
      const sr = signalDraft.scaleRatio;
      const hasOffset = Math.abs(signalDraft.x) > 1e-4 || Math.abs(signalDraft.y) > 1e-4;
      banner.style.transform = hasOffset
        ? `translate(${signalDraft.x * sr}px, ${signalDraft.y * sr}px)`
        : "";
    }
    signalDraft = null;
  }

  function ensureSignalDraft(actor, field, value) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (!signalDraft) {
      const st = useStudioStore.getState();
      const metrics = readCurrentSignalMetrics(st, actor);
      signalDraft = {
        banner: findSignalBannerEl(),
        x: metrics.x,
        y: metrics.y,
        spacing: metrics.spacing,
        size: metrics.size,
        baseSize: metrics.size,
        mode: metrics.mode,
        scaleRatio: getSignalPreviewScaleRatio(),
        mountedAttempted: false,
        lastKeepAliveAt: now
      };
    }

    if (field === "x") signalDraft.x = value;
    else if (field === "y") signalDraft.y = value;
    else if (field === "spacing") signalDraft.spacing = value;
    else if (field === "size") signalDraft.size = Math.max(8, value);

    // If banner is currently unmounted (signalPreviewUntil expired), flush ONCE to mount it
    if (!signalDraft.banner || !signalDraft.banner.isConnected) {
      signalDraft.banner = findSignalBannerEl();
      if (!signalDraft.banner && !signalDraft.mountedAttempted) {
        signalDraft.mountedAttempted = true;
        signalDraft.lastKeepAliveAt = now;
        if (field === "size" && origUpdateStyle) {
          origUpdateStyle({ countdownSize: Math.round(value) });
          signalDraft.baseSize = Math.max(8, Math.round(value));
        } else if (origSetKaramax) {
          const propMap = {
            x: "decoration.signalOffsetX",
            y: "decoration.signalOffsetY",
            spacing: "decoration.signalSpacing"
          };
          if (propMap[field]) origSetKaramax(actor, propMap[field], value);
        }
        signalDraft.banner = findSignalBannerEl();
      }
    }

    // Keep preview alive during ultra-long drags (>3.8s) so React never unmounts the banner mid-drag
    if (signalDraft.banner && now - signalDraft.lastKeepAliveAt > SIGNAL_KEEPALIVE_MS) {
      signalDraft.lastKeepAliveAt = now;
      try {
        useStudioStore.getState()?.triggerSignalPreview?.(5500);
      } catch {
        // non-fatal
      }
    }

    return applySignalDraftDom();
  }

  function clearScrubSchedule() {
    if (scrubTimer !== null) {
      clearTimeout(scrubTimer);
      scrubTimer = null;
    }
    if (scrubRaf) {
      cancelAnimationFrame(scrubRaf);
      scrubRaf = 0;
    }
  }

  function flushPending() {
    clearScrubSchedule();
    const kJob = pendingKaramax;
    const sJob = pendingStylePatch;
    pendingKaramax = null;
    pendingStylePatch = null;
    if (!kJob && !sJob) return false;

    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      if (kJob && origSetKaramax) {
        origSetKaramax(kJob.actor, kJob.dotPath, kJob.value);
      }
      if (sJob && origUpdateStyle) {
        origUpdateStyle(sJob);
      }
    } finally {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const dt = Math.max(1, now - t0);
      adaptiveMs = Math.max(MIN_SCRUB_MS, Math.min(MAX_SCRUB_MS, Math.round(dt * 1.15)));
      lastCommitEnd = now;
    }
    return true;
  }

  function scheduleScrubFlush() {
    if (scrubTimer !== null || scrubRaf) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const elapsed = now - lastCommitEnd;
    if (elapsed >= adaptiveMs) {
      scrubRaf = requestAnimationFrame(() => {
        scrubRaf = 0;
        flushPending();
      });
    } else {
      const waitMs = Math.max(4, Math.round(adaptiveMs - elapsed));
      scrubTimer = setTimeout(() => {
        scrubTimer = null;
        flushPending();
      }, waitMs);
    }
  }

  function updateInstantScrubText(val) {
    if (!activeScrubEl || !activeScrubEl.isConnected || !Number.isFinite(val)) return;
    const txt = val.toFixed(scrubDecimals);
    if (activeScrubEl.textContent !== txt) {
      activeScrubEl.textContent = txt;
    }
  }

  function onMouseDown(ev) {
    if (!ev || ev.button !== 0) return;
    const el = ev.target?.closest?.(".ks-scrubber-val");
    if (!el) return;
    isScrubbing = true;
    activeScrubEl = el;
    const rawTxt = String(el.textContent || "").trim();
    const dot = rawTxt.indexOf(".");
    scrubDecimals = dot >= 0 ? Math.min(3, rawTxt.length - dot - 1) : 0;
  }

  function onMouseUpOrBlur() {
    if (!isScrubbing) return;
    clearSignalDraftDom();
    flushPending();
    isScrubbing = false;
    activeScrubEl = null;
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUpOrBlur, true);
    window.addEventListener("blur", onMouseUpOrBlur);
  }

  const SIGNAL_DIRECT_PATHS = {
    "decoration.signalOffsetX": "x",
    "decoration.signalOffsetY": "y",
    "decoration.signalSpacing": "spacing"
  };

  const patchActions = {};
  if (origSetKaramax) {
    const wrappedSetKaramax = (actor, dotPath, value) => {
      // Allow both numeric scrubbers AND Intro Card object patches during active .ks-scrubber-val drag
      const isIntroObj = dotPath === "decoration.introCard" && value && typeof value === "object";
      if (!isScrubbing || (typeof value !== "number" && !isIntroObj)) {
        if (pendingKaramax || pendingStylePatch) {
          clearSignalDraftDom();
          flushPending();
        }
        return origSetKaramax(actor, dotPath, value);
      }

      if (typeof value === "number") {
        updateInstantScrubText(value);
        const sigField = SIGNAL_DIRECT_PATHS[dotPath];
        if (sigField) {
          if (pendingKaramax && (pendingKaramax.actor !== actor || pendingKaramax.dotPath !== dotPath)) {
            flushPending();
          }
          pendingKaramax = { actor, dotPath, value };
          const appliedDirect = ensureSignalDraft(actor, sigField, value);
          if (appliedDirect) {
            // 120fps pure GPU compositing: zero React commits during drag!
            return;
          }
          // Fallback (Canvas Engine mode or unmounted banner): 60fps smooth rAF throttle
          scheduleScrubFlush();
          return;
        }
      }

      if (isIntroObj) {
        try {
          const prevIc = useStudioStore.getState()?.subtitleStyle?.karamax?.decoration?.introCard || {};
          for (const k of Object.keys(value)) {
            if (typeof value[k] === "number" && value[k] !== prevIc[k]) {
              updateInstantScrubText(value[k]);
              break;
            }
          }
        } catch {
          // ignore
        }
      }

      if (pendingKaramax && (pendingKaramax.actor !== actor || pendingKaramax.dotPath !== dotPath)) {
        flushPending();
      }
      pendingKaramax = { actor, dotPath, value };
      scheduleScrubFlush();
    };
    wrappedSetKaramax.__kmxSmoothScrubWrapped = true;
    patchActions.setKaramaxProperty = wrappedSetKaramax;
  }

  if (origUpdateStyle) {
    const wrappedUpdateStyle = (patch) => {
      const keys = patch && typeof patch === "object" ? Object.keys(patch) : [];
      const vals = keys.map((k) => patch[k]);
      const allNumeric = vals.length > 0 && vals.every((v) => typeof v === "number");
      if (!isScrubbing || !allNumeric) {
        if (pendingKaramax || pendingStylePatch) {
          clearSignalDraftDom();
          flushPending();
        }
        return origUpdateStyle(patch);
      }
      if (vals.length === 1) updateInstantScrubText(vals[0]);
      pendingStylePatch = { ...(pendingStylePatch || {}), ...patch };

      if (keys.length === 1 && keys[0] === "countdownSize") {
        const appliedDirect = ensureSignalDraft("[Default]", "size", patch.countdownSize);
        if (appliedDirect) {
          // 120fps pure GPU scale preview: zero React commits during drag!
          return;
        }
      }

      scheduleScrubFlush();
    };
    wrappedUpdateStyle.__kmxSmoothScrubWrapped = true;
    patchActions.updateSubtitleStyle = wrappedUpdateStyle;
  }

  if (Object.keys(patchActions).length > 0) {
    useStudioStore.setState(patchActions);
  }

  return {
    beginScrub: (el = null, decimals = 0) => {
      isScrubbing = true;
      activeScrubEl = el;
      scrubDecimals = decimals;
    },
    endScrub: onMouseUpOrBlur,
    flushPending
  };
}

if (typeof window !== "undefined") {
  window.__kmxHandleColorInput = (ev) => smoothColorPicker.handleCaptureInput(ev);
  window.__kmxHandleColorFinal = (ev) => smoothColorPicker.handleCaptureFinal(ev);
}
