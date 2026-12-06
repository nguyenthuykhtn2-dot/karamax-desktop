function isBeatLineTimed(line) {
  if (!line) return false;
  if (line.hasTiming === false) return false;
  return Number(line.endTime) > Number(line.startTime) || Number(line.startTime) > 0;
}
function countLineWords(line) {
  if (Array.isArray(line.syllables) && line.syllables.length > 0) {
    return line.syllables.length;
  }
  return (line.text || "").trim().split(/\s+/).filter(Boolean).length;
}
function computeEffectiveBeatSignals(lines, options = {}) {
  const leadTime = Math.max(1, Number(options.leadTimeSec) || 3.5);
  const breakThreshold = Math.max(options.minBreakGapSec ?? 5.5, leadTime + 1.5);
  const minIntroSec = options.minIntroSec ?? 3;
  const minAutoCooldown = options.minAutoCooldownSec ?? 10;
  const result = new Array(lines.length).fill(false);
  if (lines.length === 0) return result;
  const timedIndices = [];
  for (let i = 0; i < lines.length; i++) {
    if (isBeatLineTimed(lines[i])) timedIndices.push(i);
  }
  const totalTimed = timedIndices.length;
  const timedPosByIdx = /* @__PURE__ */ new Map();
  timedIndices.forEach((arrIdx, pos) => timedPosByIdx.set(arrIdx, pos));
  const isSubstantialSingingSection = (timedStartPos) => {
    if (totalTimed <= 2) return true;
    let sectionLines = 0;
    let sectionWords = 0;
    const firstLine = lines[timedIndices[timedStartPos]];
    let lastEnd = firstLine.endTime;
    for (let p = timedStartPos; p < totalTimed; p++) {
      const cur = lines[timedIndices[p]];
      if (p > timedStartPos && cur.startTime - lastEnd >= breakThreshold) {
        break;
      }
      sectionLines++;
      sectionWords += countLineWords(cur);
      lastEnd = Math.max(lastEnd, cur.endTime);
      if (sectionLines >= 3) return true;
    }
    const sectionSpan = lastEnd - firstLine.startTime;
    return sectionLines >= 2 && sectionWords >= 12 && sectionSpan >= 5;
  };
  let lastAutoSignalTime = -Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.forceSignal === false) {
      result[i] = false;
      continue;
    }
    if (line.forceSignal === true) {
      result[i] = true;
      continue;
    }
    const tPos = timedPosByIdx.get(i);
    if (tPos === void 0) {
      result[i] = false;
      continue;
    }
    if (tPos === 0) {
      if (line.startTime >= minIntroSec && isSubstantialSingingSection(0)) {
        result[i] = true;
        lastAutoSignalTime = line.startTime;
      }
      continue;
    }
    const prevLine = lines[timedIndices[tPos - 1]];
    const gap = line.startTime - prevLine.endTime;
    if (gap >= breakThreshold && line.startTime - lastAutoSignalTime >= minAutoCooldown && isSubstantialSingingSection(tPos)) {
      result[i] = true;
      lastAutoSignalTime = line.startTime;
    }
  }
  return result;
}

export {
  computeEffectiveBeatSignals
};
