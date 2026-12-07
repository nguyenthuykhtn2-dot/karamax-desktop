// Karamax Progress Motion Addon
// Keeps the frozen renderer bundle untouched while guaranteeing that active
// percentage readouts (Tách nhạc nền, Khớp phụ đề, Xuất video) never appear
// frozen during quiet backend stages — with ZERO overhead during 60fps playback.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const STAGES = [
  { key: "separate", flag: "isSeparating", field: "separationProgress", softCap: 94, hardCap: 96, isAi: true },
  { key: "lyrics", flag: "isGeneratingLyrics", field: "lyricsProgress", softCap: 94, hardCap: 97, isAi: true },
  { key: "render", flag: "isRendering", field: "renderProgress", softCap: 96, hardCap: 98, isAi: false }
];

const TICK_INTERVAL_MS = 750;
const FRESH_RESET_THRESHOLD = 5;

function getCreepSpacingMs(pct, softCap) {
  if (pct < 45) return 1300;
  if (pct < 72) return 1800;
  if (pct < 86) return 2800;
  if (pct < softCap) return 4400;
  return 7200;
}

function initProgressMotionAddon() {
  const tracked = new Map();
  let isSelfUpdating = false;
  let tickTimer = null;
  let jobActiveFlag = false;
  let aiActiveFlag = false;

  const syncRootClasses = () => {
    let anyActive = false;
    let anyAi = false;
    for (const meta of tracked.values()) {
      anyActive = true;
      if (meta.stage.isAi) anyAi = true;
    }
    const rootEl = document.documentElement;
    if (anyActive !== jobActiveFlag) {
      jobActiveFlag = anyActive;
      rootEl.classList.toggle("kmx-job-active", anyActive);
    }
    if (anyAi !== aiActiveFlag) {
      aiActiveFlag = anyAi;
      rootEl.classList.toggle("kmx-ai-active", anyAi);
    }
  };

  const stopTimerIfIdle = () => {
    syncRootClasses();
    if (tracked.size === 0 && tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const ensureTimerRunning = () => {
    syncRootClasses();
    if (tickTimer !== null || tracked.size === 0) return;
    tickTimer = window.setInterval(() => {
      const state = useStudioStore.getState();
      if (!state || typeof state.setProjectRuntime !== "function") return;
      const now = Date.now();
      const runtimes = state.projectRuntimes || {};

      for (const [entryKey, meta] of tracked.entries()) {
        const rt = runtimes[meta.projectId];
        if (!rt || !rt[meta.stage.flag]) {
          tracked.delete(entryKey);
          continue;
        }
        const curPct = Math.max(0, Math.min(100, Math.round(Number(rt[meta.stage.field]) || 0)));
        if (curPct >= meta.stage.hardCap) continue;

        const spacingMs = getCreepSpacingMs(curPct, meta.stage.softCap);
        const lastActivityAt = Math.max(meta.lastRealAt, meta.lastCreepAt);
        if (now - lastActivityAt < spacingMs) continue;

        const nextPct = Math.min(meta.stage.hardCap, Math.max(curPct + 1, meta.displayedPct + 1));
        if (nextPct <= curPct) continue;

        meta.lastCreepAt = now;
        meta.displayedPct = nextPct;
        isSelfUpdating = true;
        try {
          state.setProjectRuntime(meta.projectId, { [meta.stage.field]: nextPct });
        } finally {
          isSelfUpdating = false;
        }
      }

      stopTimerIfIdle();
    }, TICK_INTERVAL_MS);
  };

  const syncState = (state) => {
    if (!state || isSelfUpdating) return;
    const runtimes = state.projectRuntimes || {};
    const now = Date.now();
    const seenKeys = new Set();

    for (const [projectId, rt] of Object.entries(runtimes)) {
      if (!rt || typeof rt !== "object") continue;
      for (const stage of STAGES) {
        const entryKey = `${projectId}:${stage.key}`;
        if (!rt[stage.flag]) {
          tracked.delete(entryKey);
          continue;
        }
        seenKeys.add(entryKey);
        const rawPct = Math.max(0, Math.min(100, Math.round(Number(rt[stage.field]) || 0)));
        const existing = tracked.get(entryKey);

        if (!existing) {
          tracked.set(entryKey, {
            projectId,
            stage,
            lastRealPct: rawPct,
            displayedPct: rawPct,
            lastRealAt: now,
            lastCreepAt: now
          });
          continue;
        }

        if (rawPct !== existing.displayedPct) {
          if (rawPct < existing.displayedPct && rawPct > FRESH_RESET_THRESHOLD && rawPct < 100) {
            existing.lastRealPct = Math.max(existing.lastRealPct, rawPct);
            existing.lastRealAt = now;
            const clampPct = existing.displayedPct;
            queueMicrotask(() => {
              const latest = useStudioStore.getState();
              const latestRt = latest?.projectRuntimes?.[projectId];
              if (!latestRt || !latestRt[stage.flag]) return;
              const cur = Math.round(Number(latestRt[stage.field]) || 0);
              if (cur < clampPct && cur > FRESH_RESET_THRESHOLD && cur < 100) {
                isSelfUpdating = true;
                try {
                  latest.setProjectRuntime(projectId, { [stage.field]: clampPct });
                } finally {
                  isSelfUpdating = false;
                }
              }
            });
          } else {
            existing.lastRealPct = rawPct;
            existing.displayedPct = rawPct;
            existing.lastRealAt = now;
            existing.lastCreepAt = now;
          }
        }
      }
    }

    for (const key of Array.from(tracked.keys())) {
      if (!seenKeys.has(key)) tracked.delete(key);
    }

    if (tracked.size > 0) ensureTimerRunning();
    else stopTimerIfIdle();
  };

  syncState(useStudioStore.getState());
  useStudioStore.subscribe((state, prevState) => {
    // O(1) bailout on every 60fps playback tick when no project runtime status changed
    if (prevState && state.projectRuntimes === prevState.projectRuntimes) return;
    syncState(state);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initProgressMotionAddon, { once: true });
} else {
  initProgressMotionAddon();
}
