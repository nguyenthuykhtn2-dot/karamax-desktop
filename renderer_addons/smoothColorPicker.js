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
// Smooth Numeric Scrubber (.ks-scrubber-val) Adaptive Store Coalescing
// Prevents 125-1000Hz mousemove dragging on Font Size / Stroke Width / Shadow /
// Position X-Y scrubbers from triggering hundreds of synchronous 6-panel React
// commits & JSON.stringify(lyricsLines) autosave signatures per second.
// ---------------------------------------------------------------------------
export function installSmoothScrubberThrottle(useStudioStore) {
  if (!useStudioStore || typeof useStudioStore.getState !== "function") return null;
  const st0 = useStudioStore.getState();
  if (!st0 || st0.setKaramaxProperty?.__kmxSmoothScrubWrapped) return null;

  const MIN_SCRUB_MS = 45;
  const MAX_SCRUB_MS = 140;

  let isScrubbing = false;
  let activeScrubEl = null;
  let scrubDecimals = 0;

  let pendingKaramax = null; // { actor, dotPath, value }
  let pendingStylePatch = null; // { ... }
  let scrubTimer = null;
  let scrubRaf = 0;
  let lastCommitEnd = 0;
  let adaptiveMs = MIN_SCRUB_MS;

  const origSetKaramax = typeof st0.setKaramaxProperty === "function" ? st0.setKaramaxProperty : null;
  const origUpdateStyle = typeof st0.updateSubtitleStyle === "function" ? st0.updateSubtitleStyle : null;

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
      adaptiveMs = Math.max(MIN_SCRUB_MS, Math.min(MAX_SCRUB_MS, Math.round(dt * 2.2)));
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
      const waitMs = Math.max(16, Math.round(adaptiveMs - elapsed));
      scrubTimer = setTimeout(() => {
        scrubTimer = null;
        scrubRaf = requestAnimationFrame(() => {
          scrubRaf = 0;
          flushPending();
        });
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
    flushPending();
    isScrubbing = false;
    activeScrubEl = null;
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUpOrBlur, true);
    window.addEventListener("blur", onMouseUpOrBlur);
  }

  const patchActions = {};
  if (origSetKaramax) {
    const wrappedSetKaramax = (actor, dotPath, value) => {
      if (!isScrubbing || typeof value !== "number") {
        if (pendingKaramax || pendingStylePatch) flushPending();
        return origSetKaramax(actor, dotPath, value);
      }
      if (pendingKaramax && (pendingKaramax.actor !== actor || pendingKaramax.dotPath !== dotPath)) {
        flushPending();
      }
      updateInstantScrubText(value);
      pendingKaramax = { actor, dotPath, value };
      scheduleScrubFlush();
    };
    wrappedSetKaramax.__kmxSmoothScrubWrapped = true;
    patchActions.setKaramaxProperty = wrappedSetKaramax;
  }

  if (origUpdateStyle) {
    const wrappedUpdateStyle = (patch) => {
      const vals = patch && typeof patch === "object" ? Object.values(patch) : [];
      const allNumeric = vals.length > 0 && vals.every((v) => typeof v === "number");
      if (!isScrubbing || !allNumeric) {
        if (pendingKaramax || pendingStylePatch) flushPending();
        return origUpdateStyle(patch);
      }
      if (vals.length === 1) updateInstantScrubText(vals[0]);
      pendingStylePatch = { ...(pendingStylePatch || {}), ...patch };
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
