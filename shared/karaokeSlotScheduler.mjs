var SAME_SECTION_MAX_BRIEF_HOLD_SEC = 0.32;
var SAME_SECTION_HANDOFF_GAP_SEC = 0.03;
var CROSS_SECTION_CLEAR_GAP_SEC = 0.15;
function scheduleKaraokeSlots(lines, options) {
  const isOneRow = Boolean(options.isOneRow);
  const preRollSec = Math.max(0.3, options.preRollSec || 3.6);
  const effectivePreRoll = isOneRow ? Math.min(preRollSec, 2.5) : preRollSec;
  const postRollSec = Math.max(0.15, options.postRollSec || 1.8);
  const countdownLeadTimeSec = Math.max(0, options.countdownLeadTimeSec ?? 0);
  const effectiveSignals = options.effectiveSignals;
  const forceNewSectionOnSignal = options.forceNewSectionOnSignal !== false;
  const syncEnding = options.syncEnding ?? "section-ending";
  const trackAssignment = new Array(lines.length).fill(-1);
  const sectionStarts = /* @__PURE__ */ new Set();
  const sectionEnds = /* @__PURE__ */ new Set();
  if (lines.length === 0) {
    return { topItems: [], bottomItems: [], trackAssignment, sectionStarts, sectionEnds };
  }
  const timedEntries = [];
  let sectionId = -1;
  let posInSection = 0;
  let prevSingEnd = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.hasTiming === false) {
      trackAssignment[i] = -1;
      continue;
    }
    const sylls = line.syllables;
    const hasSylls = Array.isArray(sylls) && sylls.length > 0;
    const singStart = Math.max(0, hasSylls ? sylls[0].startTime : line.startTime);
    const rawSingEnd = hasSylls ? sylls[sylls.length - 1].endTime : line.endTime;
    const singEnd = Math.max(singStart + 0.15, rawSingEnd);
    const startsNew = prevSingEnd === null || forceNewSectionOnSignal && Boolean(effectiveSignals?.[i]) || singStart - prevSingEnd >= 4;
    if (startsNew) {
      if (timedEntries.length > 0) {
        const prevEntry = timedEntries[timedEntries.length - 1];
        prevEntry.isSectionEnd = true;
        sectionEnds.add(prevEntry.line.lineIndex);
      }
      sectionId++;
      posInSection = 0;
      sectionStarts.add(line.lineIndex);
    }
    const row = isOneRow ? 0 : posInSection % 2;
    trackAssignment[i] = row;
    timedEntries.push({
      line,
      sourceIndex: i,
      row,
      sectionId,
      posInSection,
      isSectionStart: posInSection === 0,
      isSectionEnd: false,
      singStart,
      singEnd
    });
    prevSingEnd = singEnd;
    posInSection++;
  }
  if (timedEntries.length > 0) {
    const lastEntry = timedEntries[timedEntries.length - 1];
    lastEntry.isSectionEnd = true;
    sectionEnds.add(lastEntry.line.lineIndex);
  }
  const topRaw = timedEntries.filter((e) => e.row === 0);
  const bottomRaw = isOneRow ? [] : timedEntries.filter((e) => e.row === 1);
  const sectionStartDisplayStart = /* @__PURE__ */ new Map();
  const computeIdealStart = (entry) => {
    if (entry.isSectionStart) {
      const lead = effectiveSignals?.[entry.sourceIndex] ? Math.max(effectivePreRoll, countdownLeadTimeSec) : effectivePreRoll;
      return Math.max(0, entry.singStart - lead);
    }
    const base = Math.max(0, entry.singStart - effectivePreRoll);
    if (!isOneRow && entry.posInSection === 1) {
      const partnerTopStart = sectionStartDisplayStart.get(entry.sectionId);
      if (partnerTopStart !== void 0) {
        return Math.min(base, partnerTopStart);
      }
    }
    return base;
  };
  const computeHandoffDisplayEnd = (cur, next) => {
    if (!next) {
      return cur.singEnd + Math.max(1.2, postRollSec);
    }
    const nextIdealStart = computeIdealStart(next);
    if (next.sectionId !== cur.sectionId) {
      const availBeforeNextPreRoll = nextIdealStart - cur.singEnd;
      if (availBeforeNextPreRoll >= 0.35) {
        return Math.min(cur.singEnd + postRollSec, nextIdealStart - CROSS_SECTION_CLEAR_GAP_SEC);
      }
    }
    const gap = next.singStart - cur.singEnd;
    if (gap <= 0.04) {
      return Math.max(cur.singStart + 0.05, Math.min(cur.singEnd, next.singStart - 0.01));
    }
    const handoffGap = Math.min(SAME_SECTION_HANDOFF_GAP_SEC, gap * 0.18);
    const maxHoldBudget = Math.max(0, gap - handoffGap - 0.04);
    const briefHold = Math.min(
      postRollSec,
      SAME_SECTION_MAX_BRIEF_HOLD_SEC,
      Math.max(0.06, gap * 0.24),
      maxHoldBudget
    );
    const desiredEnd = Math.min(
      cur.singEnd + postRollSec,
      Math.max(cur.singEnd + briefHold, nextIdealStart - handoffGap)
    );
    return Math.min(desiredEnd, next.singStart - handoffGap);
  };
  const scheduleRow = (rawList, recordSectionStart) => {
    const scheduled = [];
    for (let k = 0; k < rawList.length; k++) {
      const cur = rawList[k];
      const next = k + 1 < rawList.length ? rawList[k + 1] : null;
      const idealStart = computeIdealStart(cur);
      let displayStart;
      if (k === 0) {
        displayStart = Math.min(cur.singStart, idealStart);
      } else {
        const prevItem = scheduled[k - 1];
        if (prevItem.displayEnd > cur.singStart) {
          prevItem.displayEnd = Math.max(prevItem.displayStart, cur.singStart - 5e-3);
        }
        const prevEnd = prevItem.displayEnd;
        const spaceToSing = cur.singStart - prevEnd;
        if (spaceToSing <= 0) {
          displayStart = Math.max(prevEnd, cur.singStart);
        } else {
          const handoff = Math.min(SAME_SECTION_HANDOFF_GAP_SEC, spaceToSing * 0.25);
          displayStart = Math.min(cur.singStart, Math.max(prevEnd + handoff, idealStart));
        }
      }
      if (recordSectionStart && cur.isSectionStart) {
        sectionStartDisplayStart.set(cur.sectionId, displayStart);
      }
      const displayEnd = Math.max(cur.singStart + 0.05, computeHandoffDisplayEnd(cur, next));
      scheduled.push({
        line: cur.line,
        sourceIndex: cur.sourceIndex,
        row: cur.row,
        sectionId: cur.sectionId,
        posInSection: cur.posInSection,
        isSectionStart: cur.isSectionStart,
        isSectionEnd: cur.isSectionEnd,
        singStart: cur.singStart,
        singEnd: cur.singEnd,
        displayStart,
        displayEnd
      });
    }
    return scheduled;
  };
  const topItems = scheduleRow(topRaw, true);
  const bottomItems = isOneRow ? [] : scheduleRow(bottomRaw, false);
  if (!isOneRow && (syncEnding === "section-ending" || syncEnding === "sync-all")) {
    const topIdxBySectionPos = /* @__PURE__ */ new Map();
    const bottomIdxBySectionPos = /* @__PURE__ */ new Map();
    topItems.forEach((it, idx) => topIdxBySectionPos.set(`${it.sectionId}:${it.posInSection}`, idx));
    bottomItems.forEach((it, idx) => bottomIdxBySectionPos.set(`${it.sectionId}:${it.posInSection}`, idx));
    const allScheduled = [...topItems, ...bottomItems];
    for (const lastItem of allScheduled) {
      if (!lastItem.isSectionEnd || lastItem.posInSection < 1) continue;
      const partnerKey = `${lastItem.sectionId}:${lastItem.posInSection - 1}`;
      const partnerArr = lastItem.row === 0 ? bottomItems : topItems;
      const partnerIdx = (lastItem.row === 0 ? bottomIdxBySectionPos : topIdxBySectionPos).get(partnerKey);
      if (partnerIdx === void 0) continue;
      const penultItem = partnerArr[partnerIdx];
      const nextOnPartnerRow = partnerIdx + 1 < partnerArr.length ? partnerArr[partnerIdx + 1] : null;
      const maxAllowed = nextOnPartnerRow ? nextOnPartnerRow.displayStart - CROSS_SECTION_CLEAR_GAP_SEC : Number.POSITIVE_INFINITY;
      const syncedEnd = Math.min(lastItem.displayEnd, maxAllowed);
      if (syncedEnd > penultItem.displayEnd) {
        penultItem.displayEnd = syncedEnd;
      }
    }
  }
  return { topItems, bottomItems, trackAssignment, sectionStarts, sectionEnds };
}

export {
  scheduleKaraokeSlots
};
