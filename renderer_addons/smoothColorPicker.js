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

if (typeof window !== "undefined") {
  window.__kmxHandleColorInput = (ev) => smoothColorPicker.handleCaptureInput(ev);
  window.__kmxHandleColorFinal = (ev) => smoothColorPicker.handleCaptureFinal(ev);
}
