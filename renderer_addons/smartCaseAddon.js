// Karamax Smart Case Addon
// Auto-capitalizes line-initial words & lowercases former line-initial words moved
// into non-initial positions across drag-word, push up/down, split, merge, delete,
// auto-rebalance, and Subtitle Editor ("Soạn lời") auto-split reflow.

import { u as useStudioStore } from "../index-BMfrwukX.js";
import {
  isAllCapsLine,
  capitalizeFirstLetter,
  lowercaseFirstLetter,
  applySyllableTextPatch,
  setWordPatch,
  normalizeReflowedLineStrings,
  normalizeBulkSplitGroups
} from "./smartCaseUtils.js";

function installStoreCaseWrappers() {
  const st0 = useStudioStore.getState();
  if (!st0 || st0.__karamaxSmartCaseWrapped) return;

  let inWrappedCall = false;
  const commitSilentCaseFix = (mutations) => {
    const cur = useStudioStore.getState();
    const patched = applySyllableTextPatch(cur.lyricsLines, mutations);
    if (patched) useStudioStore.setState({ lyricsLines: patched });
  };

  const orig = {
    moveOne: st0.moveWordAcrossLines,
    moveMany: st0.moveWordsAcrossLines,
    mergeNext: st0.mergeLineWithNext,
    mergeSel: st0.mergeSelectedLines,
    split: st0.splitLineAtWord,
    delOne: st0.deleteWordFromLine,
    delMany: st0.deleteWordsFromLine,
    rebalance: st0.rebalanceLinesMaxWords,
    applyBulk: st0.applyBulkSubtitleLines
  };

  const wrappedMoveOne = function (fromLineIdx, fromWordIdx, toLineIdx, toInsertIdx, droppedStartSec, droppedEndSec, recordUndo = true) {
    if (inWrappedCall || typeof orig.moveOne !== "function") return orig.moveOne?.apply(this, arguments);
    inWrappedCall = true;
    try {
      const before = useStudioStore.getState().lyricsLines;
      const srcBefore = before[fromLineIdx];
      const dstBefore = before[toLineIdx];
      if (!srcBefore || !dstBefore || !srcBefore.syllables?.[fromWordIdx]) return orig.moveOne.apply(this, arguments);
      const srcAllCaps = isAllCapsLine(srcBefore.syllables);
      const dstAllCaps = isAllCapsLine(dstBefore.syllables);
      const srcHadMultiple = srcBefore.syllables.length > 1;
      const movedWasStart = fromWordIdx === 0;

      const res = orig.moveOne.apply(this, arguments);
      const afterSt = useStudioStore.getState();
      const after = afterSt.lyricsLines;
      const finalToIdx = afterSt.selectedLineIndex;
      const finalInsIdx = afterSt.selectedWordIndex;
      const mutations = new Map();

      if (finalToIdx !== null && after[finalToIdx] && !dstAllCaps && after[finalToIdx].syllables.length > 0) {
        const dstAfter = after[finalToIdx];
        if (finalInsIdx === 0) {
          setWordPatch(mutations, finalToIdx, 0, capitalizeFirstLetter(dstAfter.syllables[0].text));
          if (dstAfter.syllables.length > 1) {
            setWordPatch(mutations, finalToIdx, 1, lowercaseFirstLetter(dstAfter.syllables[1].text));
          }
        } else {
          if (movedWasStart && !srcAllCaps && finalInsIdx !== null && dstAfter.syllables[finalInsIdx]) {
            setWordPatch(mutations, finalToIdx, finalInsIdx, lowercaseFirstLetter(dstAfter.syllables[finalInsIdx].text));
          }
          setWordPatch(mutations, finalToIdx, 0, capitalizeFirstLetter(dstAfter.syllables[0].text));
        }
      }
      if (fromLineIdx !== toLineIdx && srcHadMultiple && movedWasStart && !srcAllCaps && after[fromLineIdx]?.syllables?.length) {
        setWordPatch(mutations, fromLineIdx, 0, capitalizeFirstLetter(after[fromLineIdx].syllables[0].text));
      }
      commitSilentCaseFix(mutations);
      return res;
    } finally {
      inWrappedCall = false;
    }
  };

  const wrappedMoveMany = function (fromLineIdx, wordIndices, toLineIdx, toInsertIdx, droppedStartSec, recordUndo = true) {
    if (inWrappedCall || typeof orig.moveMany !== "function") return orig.moveMany?.apply(this, arguments);
    const before = useStudioStore.getState().lyricsLines;
    const srcBefore = before[fromLineIdx];
    const dstBefore = before[toLineIdx];
    const sortedW = Array.from(
      new Set((wordIndices || []).filter((w) => Number.isInteger(w) && w >= 0 && w < (srcBefore?.syllables?.length || 0)))
    ).sort((a, b) => a - b);

    if (sortedW.length === 1) {
      const w0 = srcBefore.syllables[sortedW[0]];
      const dur0 = w0 && w0.endTime > w0.startTime ? w0.endTime - w0.startTime : 0.25;
      return wrappedMoveOne.call(
        this, fromLineIdx, sortedW[0], toLineIdx, toInsertIdx, droppedStartSec,
        typeof droppedStartSec === "number" ? droppedStartSec + dur0 : void 0, recordUndo
      );
    }

    inWrappedCall = true;
    try {
      if (!srcBefore || !dstBefore || sortedW.length === 0) return orig.moveMany.apply(this, arguments);
      const srcAllCaps = isAllCapsLine(srcBefore.syllables);
      const dstAllCaps = isAllCapsLine(dstBefore.syllables);
      const movedIncludedStart = sortedW[0] === 0;
      const srcWillSurvive = srcBefore.syllables.length > sortedW.length;

      const res = orig.moveMany.apply(this, arguments);
      const afterSt = useStudioStore.getState();
      const after = afterSt.lyricsLines;
      const finalToIdx = afterSt.selectedLineIndex;
      const newIndices = Array.isArray(afterSt.selectedWordIndices) ? afterSt.selectedWordIndices : [];
      const insertAt = newIndices.length > 0 ? newIndices[0] : afterSt.selectedWordIndex;
      const mutations = new Map();

      if (finalToIdx !== null && after[finalToIdx] && !dstAllCaps && after[finalToIdx].syllables.length > 0) {
        const dstAfter = after[finalToIdx];
        if (insertAt === 0) {
          setWordPatch(mutations, finalToIdx, 0, capitalizeFirstLetter(dstAfter.syllables[0].text));
          if (dstAfter.syllables[sortedW.length]) {
            setWordPatch(mutations, finalToIdx, sortedW.length, lowercaseFirstLetter(dstAfter.syllables[sortedW.length].text));
          }
        } else {
          if (movedIncludedStart && !srcAllCaps && insertAt !== null && dstAfter.syllables[insertAt]) {
            setWordPatch(mutations, finalToIdx, insertAt, lowercaseFirstLetter(dstAfter.syllables[insertAt].text));
          }
          setWordPatch(mutations, finalToIdx, 0, capitalizeFirstLetter(dstAfter.syllables[0].text));
        }
      }
      if (fromLineIdx !== toLineIdx && srcWillSurvive && movedIncludedStart && !srcAllCaps && after[fromLineIdx]?.syllables?.length) {
        setWordPatch(mutations, fromLineIdx, 0, capitalizeFirstLetter(after[fromLineIdx].syllables[0].text));
      }
      commitSilentCaseFix(mutations);
      return res;
    } finally {
      inWrappedCall = false;
    }
  };

  const wrappedMergeNext = function (lineIdx) {
    if (inWrappedCall || typeof orig.mergeNext !== "function") return orig.mergeNext?.apply(this, arguments);
    inWrappedCall = true;
    try {
      const before = useStudioStore.getState().lyricsLines;
      const a = before[lineIdx];
      const b = before[lineIdx + 1];
      if (!a || !b) return orig.mergeNext.apply(this, arguments);
      const joinPos = a.syllables.length;
      const mergedAllCaps = isAllCapsLine(a.syllables) && isAllCapsLine(b.syllables);
      const bAllCaps = isAllCapsLine(b.syllables);

      const res = orig.mergeNext.apply(this, arguments);
      const merged = useStudioStore.getState().lyricsLines[lineIdx];
      if (merged && !mergedAllCaps && merged.syllables.length > 0) {
        const mutations = new Map();
        setWordPatch(mutations, lineIdx, 0, capitalizeFirstLetter(merged.syllables[0].text));
        if (joinPos > 0 && !bAllCaps && merged.syllables[joinPos]) {
          setWordPatch(mutations, lineIdx, joinPos, lowercaseFirstLetter(merged.syllables[joinPos].text));
        }
        commitSilentCaseFix(mutations);
      }
      return res;
    } finally {
      inWrappedCall = false;
    }
  };

  const wrappedMergeSel = function () {
    if (inWrappedCall || typeof orig.mergeSel !== "function") return orig.mergeSel?.apply(this, arguments);
    inWrappedCall = true;
    try {
      const s = useStudioStore.getState();
      const targets = Array.from(new Set(s.selectedLineIndices || [])).sort((a, b) => a - b);
      if (targets.length < 2) return orig.mergeSel.apply(this, arguments);
      const joinPositions = [];
      let offset = 0;
      const allCapsFlags = targets.map((idx) => isAllCapsLine(s.lyricsLines[idx]?.syllables));
      targets.forEach((idx, k) => {
        if (k > 0 && !allCapsFlags[k]) joinPositions.push(offset);
        offset += s.lyricsLines[idx]?.syllables?.length || 0;
      });
      const res = orig.mergeSel.apply(this, arguments);
      const mergedIdx = targets[0];
      const merged = useStudioStore.getState().lyricsLines[mergedIdx];
      if (merged && !allCapsFlags.every(Boolean) && merged.syllables.length > 0) {
        const mutations = new Map();
        setWordPatch(mutations, mergedIdx, 0, capitalizeFirstLetter(merged.syllables[0].text));
        for (const pos of joinPositions) {
          if (pos > 0 && merged.syllables[pos]) {
            setWordPatch(mutations, mergedIdx, pos, lowercaseFirstLetter(merged.syllables[pos].text));
          }
        }
        commitSilentCaseFix(mutations);
      }
      return res;
    } finally {
      inWrappedCall = false;
    }
  };

  const wrappedSplit = function (lineIdx, wordIdx) {
    if (inWrappedCall || typeof orig.split !== "function") return orig.split?.apply(this, arguments);
    inWrappedCall = true;
    try {
      const wasAllCaps = isAllCapsLine(useStudioStore.getState().lyricsLines[lineIdx]?.syllables);
      const res = orig.split.apply(this, arguments);
      if (!wasAllCaps) {
        const after = useStudioStore.getState().lyricsLines;
        const mutations = new Map();
        if (after[lineIdx]?.syllables?.length) setWordPatch(mutations, lineIdx, 0, capitalizeFirstLetter(after[lineIdx].syllables[0].text));
        if (after[lineIdx + 1]?.syllables?.length) setWordPatch(mutations, lineIdx + 1, 0, capitalizeFirstLetter(after[lineIdx + 1].syllables[0].text));
        commitSilentCaseFix(mutations);
      }
      return res;
    } finally {
      inWrappedCall = false;
    }
  };

  const wrappedDelete = (origFn, deletedFirstCheck) => function (lineIdx, arg2) {
    if (inWrappedCall || typeof origFn !== "function") return origFn?.apply(this, arguments);
    inWrappedCall = true;
    try {
      const wasAllCaps = isAllCapsLine(useStudioStore.getState().lyricsLines[lineIdx]?.syllables);
      const res = origFn.apply(this, arguments);
      if (deletedFirstCheck(arg2) && !wasAllCaps) {
        const afterLine = useStudioStore.getState().lyricsLines[lineIdx];
        if (afterLine?.syllables?.length) {
          const mutations = new Map();
          setWordPatch(mutations, lineIdx, 0, capitalizeFirstLetter(afterLine.syllables[0].text));
          commitSilentCaseFix(mutations);
        }
      }
      return res;
    } finally {
      inWrappedCall = false;
    }
  };

  const wrappedRebalance = function () {
    if (inWrappedCall || typeof orig.rebalance !== "function") return orig.rebalance?.apply(this, arguments);
    inWrappedCall = true;
    try {
      const before = useStudioStore.getState().lyricsLines.map((ln) => ln?.text || "");
      const res = orig.rebalance.apply(this, arguments);
      const after = useStudioStore.getState().lyricsLines;
      const fixedTexts = normalizeReflowedLineStrings(before, after.map((ln) => ln?.text || ""));
      if (fixedTexts) {
        const mutations = new Map();
        fixedTexts.forEach((txt, li) => {
          const words = txt.trim().split(/\s+/).filter(Boolean);
          if (words.length === (after[li]?.syllables?.length || 0)) {
            words.forEach((w, wi) => setWordPatch(mutations, li, wi, w));
          }
        });
        commitSilentCaseFix(mutations);
      }
      return res;
    } finally {
      inWrappedCall = false;
    }
  };

  const wrappedApplyBulk = function (parsedLines, mode, insertAfterIndex) {
    if (inWrappedCall || typeof orig.applyBulk !== "function") return orig.applyBulk?.apply(this, arguments);
    inWrappedCall = true;
    try {
      const normalized = Array.isArray(parsedLines) ? normalizeBulkSplitGroups(parsedLines) : parsedLines;
      return orig.applyBulk.call(this, normalized, mode, insertAfterIndex);
    } finally {
      inWrappedCall = false;
    }
  };

  useStudioStore.setState({
    __karamaxSmartCaseWrapped: true,
    moveWordAcrossLines: wrappedMoveOne,
    moveWordsAcrossLines: wrappedMoveMany,
    mergeLineWithNext: wrappedMergeNext,
    mergeSelectedLines: wrappedMergeSel,
    splitLineAtWord: wrappedSplit,
    deleteWordFromLine: wrappedDelete(orig.delOne, (wi) => wi === 0),
    deleteWordsFromLine: wrappedDelete(orig.delMany, (wis) => Array.isArray(wis) && wis.includes(0)),
    rebalanceLinesMaxWords: wrappedRebalance,
    applyBulkSubtitleLines: wrappedApplyBulk
  });
}

function installSubtitleModalAutoSplitSync() {
  let lastSnapshotLines = null;

  const findEditorTextarea = () => {
    const modal = document.querySelector(".ks-modal");
    if (!modal || !modal.querySelector('select[title="Chế độ ngắt dòng theo số chữ"]')) return null;
    return modal.querySelector("textarea");
  };

  const setControlledTextareaValue = (ta, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    if (!setter) return;
    setter.call(ta, value);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  };

  document.addEventListener("change", (ev) => {
    const target = ev.target;
    if (!target || !target.closest || target.tagName === "TEXTAREA") return;
    const modal = target.closest(".ks-modal");
    if (!modal || !modal.querySelector('select[title="Chế độ ngắt dòng theo số chữ"]')) return;
    const ta = findEditorTextarea();
    if (!ta) return;
    const beforeLines = lastSnapshotLines || ta.value.split(/\r?\n/);

    window.requestAnimationFrame(() => {
      const liveTa = findEditorTextarea();
      if (!liveTa) return;
      const afterLines = liveTa.value.split(/\r?\n/);
      const fixed = normalizeReflowedLineStrings(beforeLines, afterLines);
      if (fixed) {
        setControlledTextareaValue(liveTa, fixed.join("\n"));
        lastSnapshotLines = fixed;
      } else {
        lastSnapshotLines = afterLines;
      }
    });
  }, true);

  document.addEventListener("input", (ev) => {
    const t = ev.target;
    if (t && t.tagName === "TEXTAREA" && t.closest(".ks-modal")) {
      lastSnapshotLines = t.value.split(/\r?\n/);
    }
  }, true);

  useStudioStore.subscribe((st, prev) => {
    if (st?.isSubtitleEditorOpen && !prev?.isSubtitleEditorOpen) {
      window.requestAnimationFrame(() => {
        const ta = findEditorTextarea();
        lastSnapshotLines = ta ? ta.value.split(/\r?\n/) : null;
      });
    } else if (!st?.isSubtitleEditorOpen && prev?.isSubtitleEditorOpen) {
      lastSnapshotLines = null;
    }
  });
}

function bootstrap() {
  installStoreCaseWrappers();
  installSubtitleModalAutoSplitSync();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
} else {
  bootstrap();
}
