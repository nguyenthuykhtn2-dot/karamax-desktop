import { i as createLucideIcon, u as useStudioStore, a as useShallow, r as reactExports, s as serializeLinesToSubtitleText, p as parseKaramaxSubtitleText, j as jsxRuntimeExports, q as FileText, X, v as ClipboardPaste } from "./index-BMfrwukX.js";
/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */
const Eraser = createLucideIcon("Eraser", [
  [
    "path",
    {
      d: "m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21",
      key: "182aya"
    }
  ],
  ["path", { d: "M22 21H7", key: "t4ddhn" }],
  ["path", { d: "m5 11 9 9", key: "1mo9qw" }]
]);
const ZOOM_OPTIONS = [80, 100, 120, 150];
const SPLIT_META_KEYS = ["splitGroupId", "splitSourceText", "splitLimit", "splitMode"];
const REFLOW_LONG_GAP_SEC = 3;
function normLineageWords(text) {
  return String(text || "").split(/\s+/).map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
}
function wordsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
function findValidSplitGroups(lineage, currentLines) {
  if (!Array.isArray(lineage) || !Array.isArray(currentLines) || lineage.length !== currentLines.length) {
    return [];
  }
  const groups = [];
  let i = 0;
  while (i < lineage.length) {
    const gid = lineage[i]?.splitGroupId;
    const srcText = lineage[i]?.splitSourceText;
    if (!gid || typeof srcText !== "string" || !srcText.trim()) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < lineage.length && lineage[j]?.splitGroupId === gid && lineage[j]?.splitSourceText === srcText) {
      j++;
    }
    if (j - i >= 2 || srcText.includes("\n")) {
      const combinedWords = [];
      for (let k = i; k < j; k++) {
        combinedWords.push(...normLineageWords(currentLines[k]?.text));
      }
      if (wordsEqual(combinedWords, normLineageWords(srcText))) {
        groups.push({
          start: i,
          end: j,
          splitGroupId: gid,
          splitSourceText: srcText,
          splitLimit: lineage[i]?.splitLimit,
          splitMode: lineage[i]?.splitMode === "exact" ? "exact" : "max"
        });
      }
    }
    i = j;
  }
  return groups;
}
function computeSourceTextFromLineage(lineage, currentLines, withTags) {
  const groups = findValidSplitGroups(lineage, currentLines);
  if (groups.length === 0) return null;
  const merged = [];
  let gIdx = 0;
  let i = 0;
  while (i < currentLines.length) {
    if (gIdx < groups.length && i === groups[gIdx].start) {
      const g = groups[gIdx];
      const srcParts = g.splitSourceText.split("\n").map((s) => s.trim()).filter(Boolean);
      for (const part of srcParts) {
        merged.push({ ...currentLines[i], text: part });
      }
      i = g.end;
      gIdx++;
    } else {
      merged.push(currentLines[i]);
      i++;
    }
  }
  return serializeLinesToSubtitleText(merged, withTags);
}
function lineRoleKey(ln) {
  if (!ln) return "Nam";
  if (ln.customActor && String(ln.customActor).trim()) return `actor:${String(ln.customActor).trim()}`;
  return String(ln.role || "Nam");
}
const KaramaxSubtitleEditorModal = () => {
  const {
    isSubtitleEditorOpen,
    subtitleEditorMode,
    subtitleEditorInsertIndex,
    lyricsLines,
    activeRole,
    customActors,
    closeSubtitleEditor,
    applyBulkSubtitleLines
  } = useStudioStore(
    useShallow((s) => ({
      isSubtitleEditorOpen: s.isSubtitleEditorOpen,
      subtitleEditorMode: s.subtitleEditorMode,
      subtitleEditorInsertIndex: s.subtitleEditorInsertIndex,
      lyricsLines: s.lyricsLines,
      activeRole: s.subtitleStyle.activeRole,
      customActors: s.subtitleStyle?.customActors,
      closeSubtitleEditor: s.closeSubtitleEditor,
      applyBulkSubtitleLines: s.applyBulkSubtitleLines
    }))
  );
  const [rawText, setRawText] = reactExports.useState("");
  const [identifyActors, setIdentifyActors] = reactExports.useState(true);
  const [removeEdgeSpaces, setRemoveEdgeSpaces] = reactExports.useState(true);
  const [removePunctuation, setRemovePunctuation] = reactExports.useState(false);
  const [autoSplitWords, setAutoSplitWords] = reactExports.useState(false);
  const [maxSplitWords, setMaxSplitWords] = reactExports.useState(6);
  const [splitMode, setSplitMode] = reactExports.useState("max");
  const [showTags, setShowTags] = reactExports.useState(false);
  const [zoomPct, setZoomPct] = reactExports.useState(100);
  const textareaRef = reactExports.useRef(null);
  const preSplitTextRef = reactExports.useRef(null);
  const lineageRef = reactExports.useRef(null);
  const parseLines = (text, limit) => parseKaramaxSubtitleText(text, {
    identifyActors,
    removeEdgeSpaces,
    removePunctuation,
    maxWordsPerLine: limit,
    defaultRole: activeRole,
    customActors
  });
  const buildWordTimelineFromLyrics = () => {
    if (subtitleEditorMode !== "edit-all" || !Array.isArray(lyricsLines) || lyricsLines.length === 0) return null;
    const flat = [];
    for (const ln of lyricsLines) {
      if (!ln || ln.hasTiming === false) continue;
      const sylls = Array.isArray(ln.syllables) && ln.syllables.length > 0 ? ln.syllables : null;
      if (sylls) {
        for (const sy of sylls) {
          const nw = normLineageWords(sy?.text)[0];
          if (!nw) continue;
          flat.push({ norm: nw, startTime: Number(sy.startTime) || 0, endTime: Number(sy.endTime) || 0 });
        }
      } else {
        const ws = normLineageWords(ln.text);
        if (ws.length === 0) continue;
        const st = Number(ln.startTime) || 0;
        const et = Number(ln.endTime) || st;
        const step = (et - st) / ws.length;
        ws.forEach((nw, idx) => {
          flat.push({ norm: nw, startTime: st + idx * step, endTime: st + (idx + 1) * step });
        });
      }
    }
    return flat.length > 0 ? flat : null;
  };
  const buildSplitWithLineage = (sourceText, limit, mode = splitMode) => {
    const stamp = Date.now().toString(36);
    if (mode !== "exact") {
      const src = parseLines(sourceText, 0);
      const out = parseLines(sourceText, limit);
      let k = 0;
      for (let si = 0; si < src.length && k < out.length; si++) {
        const n = src[si].syllables.length;
        const startK = k;
        let acc = 0;
        while (k < out.length && acc < n) {
          acc += out[k].syllables.length;
          k++;
        }
        if (k - startK > 1 && acc === n) {
          const gid = `sg_${stamp}_${si}`;
          for (let t = startK; t < k; t++) {
            out[t] = {
              ...out[t],
              splitGroupId: gid,
              splitSourceText: src[si].text,
              splitLimit: limit,
              splitMode: "max"
            };
          }
        }
      }
      return out;
    }
    const normalizedRaw = String(sourceText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const rawLines = normalizedRaw.split("\n");
    const paragraphs = [];
    let curPara = [];
    for (const rl of rawLines) {
      if (!rl.trim()) {
        if (curPara.length > 0) {
          paragraphs.push(curPara.join("\n"));
          curPara = [];
        }
      } else {
        curPara.push(rl);
      }
    }
    if (curPara.length > 0) paragraphs.push(curPara.join("\n"));
    const parsedParas = [];
    let carryRole = activeRole;
    for (const paraText of paragraphs) {
      const pLines = parseKaramaxSubtitleText(paraText, {
        identifyActors,
        removeEdgeSpaces,
        removePunctuation,
        maxWordsPerLine: 0,
        defaultRole: carryRole,
        customActors
      });
      if (pLines.length > 0) {
        const last = pLines[pLines.length - 1];
        carryRole = last.customActor && String(last.customActor).trim() ? String(last.customActor).trim() : last.role || carryRole;
        parsedParas.push(pLines);
      }
    }
    const allSrcLines = parsedParas.flat();
    const allSrcNorms = allSrcLines.flatMap((l) => normLineageWords(l.text));
    const flatTimed = buildWordTimelineFromLyrics();
    const canUseTimingGaps = Boolean(flatTimed && flatTimed.length === allSrcNorms.length && wordsEqual(flatTimed.map((x) => x.norm), allSrcNorms));
    const lineTimingSpans = [];
    if (canUseTimingGaps) {
      let wCursor = 0;
      for (const l of allSrcLines) {
        const wc = normLineageWords(l.text).length;
        const firstT = wc > 0 ? flatTimed[wCursor] : null;
        const lastT = wc > 0 ? flatTimed[wCursor + wc - 1] : null;
        lineTimingSpans.push(firstT && lastT ? { startTime: firstT.startTime, endTime: lastT.endTime } : null);
        wCursor += wc;
      }
    }
    const blocks = [];
    let globalLineIdx = 0;
    for (const pLines of parsedParas) {
      let curBlock = [];
      let prevGlobalIdx = -1;
      for (let pi = 0; pi < pLines.length; pi++) {
        const ln = pLines[pi];
        const myGlobalIdx = globalLineIdx++;
        if (curBlock.length > 0) {
          const prevLn = curBlock[curBlock.length - 1];
          const roleChanged = lineRoleKey(ln) !== lineRoleKey(prevLn);
          let longInstrumentalGap = false;
          if (canUseTimingGaps && prevGlobalIdx >= 0) {
            const prevSpan = lineTimingSpans[prevGlobalIdx];
            const curSpan = lineTimingSpans[myGlobalIdx];
            if (prevSpan && curSpan && curSpan.startTime - prevSpan.endTime >= REFLOW_LONG_GAP_SEC) {
              longInstrumentalGap = true;
            }
          }
          if (roleChanged || longInstrumentalGap) {
            blocks.push(curBlock);
            curBlock = [];
          }
        }
        curBlock.push(ln);
        prevGlobalIdx = myGlobalIdx;
      }
      if (curBlock.length > 0) blocks.push(curBlock);
    }
    const out = [];
    blocks.forEach((blk, bIdx) => {
      const words = [];
      for (const ln of blk) {
        const ws = String(ln.text || "").trim().split(/\s+/).filter(Boolean);
        words.push(...ws);
      }
      if (words.length === 0) return;
      const chunks = [];
      for (let p = 0; p < words.length; p += limit) {
        const chunk = words.slice(p, p + limit);
        if (p > 0 && chunk[0]) {
          chunk[0] = chunk[0].charAt(0).toUpperCase() + chunk[0].slice(1);
        }
        if (p + limit < words.length && chunk.length > 0) {
          chunk[chunk.length - 1] = chunk[chunk.length - 1].replace(/[,;]+$/, "").trim() || chunk[chunk.length - 1];
        }
        chunks.push(chunk);
      }
      const changed = chunks.length !== blk.length || chunks.some((ch, idx) => ch.join(" ") !== blk[idx]?.text);
      const gid = changed ? `rf_${stamp}_${bIdx}` : void 0;
      const srcJoined = blk.map((l) => l.text).join("\n");
      const baseMeta = blk[0];
      for (const chunk of chunks) {
        const item = {
          ...baseMeta,
          lineIndex: out.length + 1,
          text: chunk.join(" "),
          startTime: 0,
          endTime: 0,
          hasTiming: false,
          syllables: chunk.map((w) => ({
            text: w,
            startTime: 0,
            endTime: 0,
            durationCs: 0
          }))
        };
        if (gid) {
          item.splitGroupId = gid;
          item.splitSourceText = srcJoined;
          item.splitLimit = limit;
          item.splitMode = "exact";
        } else {
          for (const mk of SPLIT_META_KEYS) delete item[mk];
        }
        out.push(item);
      }
    });
    return out;
  };
  const computeSourceText = (text) => {
    if (!Array.isArray(lineageRef.current) || lineageRef.current.length === 0) return null;
    const cur = parseLines(text, 0);
    return computeSourceTextFromLineage(lineageRef.current, cur, showTags);
  };
  reactExports.useEffect(() => {
    if (!isSubtitleEditorOpen) return;
    if (subtitleEditorMode === "edit-all") {
      const initialText = serializeLinesToSubtitleText(lyricsLines, showTags);
      setRawText(initialText);
      const initialLineage = lyricsLines.map((l) => ({
        text: l.text,
        splitGroupId: l.splitGroupId,
        splitSourceText: l.splitSourceText,
        splitLimit: l.splitLimit,
        splitMode: l.splitMode
      }));
      lineageRef.current = initialLineage;
      const initialParsed = parseLines(initialText, 0);
      const validGroups = findValidSplitGroups(initialLineage, initialParsed);
      if (validGroups.length > 0) {
        const rawLim = Number(validGroups[0].splitLimit) || 6;
        const detectedLimit = Math.max(3, Math.min(8, rawLim));
        const detectedMode = validGroups[0].splitMode === "exact" ? "exact" : "max";
        preSplitTextRef.current = computeSourceTextFromLineage(initialLineage, initialParsed, showTags);
        setMaxSplitWords(detectedLimit);
        setSplitMode(detectedMode);
        setAutoSplitWords(true);
      } else {
        lineageRef.current = null;
        preSplitTextRef.current = null;
        setAutoSplitWords(false);
      }
    } else {
      lineageRef.current = null;
      preSplitTextRef.current = null;
      setAutoSplitWords(false);
      setRawText("");
    }
    const timer = setTimeout(() => {
      textareaRef.current?.focus();
    }, 30);
    return () => clearTimeout(timer);
  }, [isSubtitleEditorOpen, subtitleEditorMode]);
  const applySplitReflowToTextarea = (sourceText, limit, mode = splitMode) => {
    const splitLines = buildSplitWithLineage(sourceText, limit, mode);
    if (splitLines.length > 0) {
      lineageRef.current = splitLines;
      setRawText(serializeLinesToSubtitleText(splitLines, showTags));
    }
  };
  const handleToggleAutoSplit = (checked) => {
    setAutoSplitWords(checked);
    if (checked) {
      const source = preSplitTextRef.current ?? computeSourceText(rawText) ?? rawText;
      preSplitTextRef.current = source;
      applySplitReflowToTextarea(source, maxSplitWords, splitMode);
    } else {
      const source = preSplitTextRef.current ?? computeSourceText(rawText);
      if (source !== null) {
        setRawText(source);
      }
      preSplitTextRef.current = null;
      lineageRef.current = null;
    }
  };
  const handleChangeMaxSplitWords = (nextLimit) => {
    const safeLimit = Math.max(3, Math.min(10, nextLimit));
    setMaxSplitWords(safeLimit);
    if (autoSplitWords) {
      const baseText = preSplitTextRef.current ?? computeSourceText(rawText) ?? rawText;
      preSplitTextRef.current = baseText;
      applySplitReflowToTextarea(baseText, safeLimit, splitMode);
    }
  };
  const handleChangeSplitMode = (nextMode) => {
    const safeMode = nextMode === "exact" ? "exact" : "max";
    setSplitMode(safeMode);
    if (autoSplitWords || safeMode === "exact") {
      if (!autoSplitWords) setAutoSplitWords(true);
      const baseText = preSplitTextRef.current ?? computeSourceText(rawText) ?? rawText;
      preSplitTextRef.current = baseText;
      applySplitReflowToTextarea(baseText, maxSplitWords, safeMode);
    }
  };
  const handleToggleShowTags = (checked) => {
    setShowTags(checked);
    if (preSplitTextRef.current !== null) {
      const preParsed = parseKaramaxSubtitleText(preSplitTextRef.current, {
        identifyActors: true,
        removeEdgeSpaces: true,
        removePunctuation: false,
        defaultRole: activeRole,
        customActors
      });
      if (preParsed.length > 0) {
        preSplitTextRef.current = serializeLinesToSubtitleText(preParsed, checked);
      }
    }
    if (subtitleEditorMode === "edit-all" && lyricsLines.length > 0) {
      if (checked && rawText.trim() === serializeLinesToSubtitleText(lyricsLines, false).trim()) {
        setRawText(serializeLinesToSubtitleText(lyricsLines, true));
        return;
      }
      const currentParsed = parseKaramaxSubtitleText(rawText, {
        identifyActors: true,
        removeEdgeSpaces: true,
        removePunctuation: false,
        defaultRole: activeRole,
        customActors
      });
      if (currentParsed.length > 0) {
        setRawText(serializeLinesToSubtitleText(currentParsed, checked));
      }
    }
  };
  const parsedPreview = reactExports.useMemo(
    () => parseKaramaxSubtitleText(rawText, {
      identifyActors,
      removeEdgeSpaces,
      removePunctuation,
      maxWordsPerLine: autoSplitWords ? maxSplitWords : 0,
      defaultRole: activeRole,
      customActors
    }),
    [rawText, identifyActors, removeEdgeSpaces, removePunctuation, autoSplitWords, maxSplitWords, activeRole, customActors]
  );
  const totalWords = reactExports.useMemo(
    () => parsedPreview.reduce((acc, l) => acc + l.syllables.length, 0),
    [parsedPreview]
  );
  const handleConfirm = () => {
    const linesToApply = parsedPreview.map((l) => {
      const copy = { ...l };
      for (const k of SPLIT_META_KEYS) delete copy[k];
      return copy;
    });
    if (autoSplitWords && Array.isArray(lineageRef.current) && lineageRef.current.length === linesToApply.length) {
      const validGroups = findValidSplitGroups(lineageRef.current, linesToApply);
      for (const g of validGroups) {
        for (let k = g.start; k < g.end; k++) {
          linesToApply[k].splitGroupId = g.splitGroupId;
          linesToApply[k].splitSourceText = g.splitSourceText;
          linesToApply[k].splitLimit = g.splitLimit;
          linesToApply[k].splitMode = g.splitMode;
        }
      }
    }
    applyBulkSubtitleLines(linesToApply, subtitleEditorMode, subtitleEditorInsertIndex);
  };
  const handleConfirmRef = reactExports.useRef(handleConfirm);
  handleConfirmRef.current = handleConfirm;
  const handlePasteClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) {
        if (autoSplitWords && preSplitTextRef.current !== null) {
          const prevPre = preSplitTextRef.current;
          const nextSrc = prevPre.trim() ? `${prevPre.replace(/\s+$/, "")}
${clip}` : clip;
          preSplitTextRef.current = nextSrc;
          applySplitReflowToTextarea(nextSrc, maxSplitWords, splitMode);
        } else {
          preSplitTextRef.current = null;
          lineageRef.current = null;
          setRawText((prev) => prev.trim() ? `${prev.replace(/\s+$/, "")}
${clip}` : clip);
        }
        textareaRef.current?.focus();
      }
    } catch {
      textareaRef.current?.focus();
    }
  };
  reactExports.useEffect(() => {
    if (!isSubtitleEditorOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSubtitleEditor();
      } else if (e.ctrlKey && e.key === "Enter") {
        e.preventDefault();
        handleConfirmRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isSubtitleEditorOpen, closeSubtitleEditor]);
  if (!isSubtitleEditorOpen) return null;
  const titleLabel = subtitleEditorMode === "edit-all" ? "Biên tập phụ đề — Toàn bộ lời bài hát" : subtitleEditorMode === "insert-after" ? `Biên tập phụ đề — Chèn thêm sau câu #${(subtitleEditorInsertIndex ?? lyricsLines.length - 1) + 1}` : "Biên tập phụ đề — Thêm lời bài hát mới";
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      className: "ks-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4",
      onMouseDown: (e) => {
        if (e.target === e.currentTarget) closeSubtitleEditor();
      },
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "div",
        {
          className: "ks-modal w-full flex flex-col overflow-hidden select-none",
          style: { maxWidth: "740px", height: "510px", maxHeight: "86vh" },
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head h-9 px-3.5 flex items-center justify-between gap-2 shrink-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(FileText, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-text-secondary)" } }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: titleLabel })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsx(
                "button",
                {
                  type: "button",
                  onClick: closeSubtitleEditor,
                  className: "ks-btn ks-btn-icon ks-btn-ghost",
                  title: "Đóng (Esc)",
                  children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-3.5 h-3.5" })
                }
              )
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex-1 min-h-0 flex gap-3 p-3", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(
                "div",
                {
                  className: "ks-well flex-1 min-w-0 flex flex-col rounded overflow-hidden",
                  style: { border: "1px solid var(--ks-border)" },
                  children: /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "textarea",
                    {
                      ref: textareaRef,
                      value: rawText,
                      onChange: (e) => {
                        preSplitTextRef.current = null;
                        setRawText(e.target.value);
                      },
                      spellCheck: false,
                      placeholder: "Dán toàn bộ lời bài hát vào đây (Ctrl+V), mỗi câu 1 dòng...\n\nVí dụ:\nEm thấy anh bên cô ta\nRồi bỏ mặc em cùng những nỗi xót xa\nCô ấy có hoa có quà\nTrên lối em về có cô đơn lệ nhoà\n\nHỗ trợ nhận diện vai hát:\nNam: Em thấy anh bên cô ta\nNữ: Rồi bỏ mặc em cùng những nỗi xót xa",
                      style: {
                        fontSize: `${Math.round(13 * (zoomPct / 100))}px`,
                        color: "var(--ks-text-primary)"
                      },
                      className: "flex-1 w-full p-3 bg-transparent leading-relaxed resize-none outline-none font-sans overflow-y-auto select-text"
                    }
                  )
                }
              ),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "shrink-0 flex flex-col justify-between gap-3", style: { width: "200px" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-2", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "button",
                    {
                      type: "button",
                      onClick: handleConfirm,
                      disabled: subtitleEditorMode !== "edit-all" && parsedPreview.length === 0,
                      className: "ks-btn ks-btn-primary w-full justify-center disabled:opacity-40",
                      title: "Xác nhận và đưa lời vào danh sách (Ctrl+Enter)",
                      children: "Áp dụng (OK)"
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "button",
                    {
                      type: "button",
                      onClick: closeSubtitleEditor,
                      className: "ks-btn w-full justify-center",
                      children: "Hủy"
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "pt-1 flex items-center gap-1.5", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => void handlePasteClipboard(),
                        className: "ks-btn ks-btn-sm flex-1 justify-center",
                        title: "Dán lời từ Clipboard",
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(ClipboardPaste, { className: "w-3 h-3" }),
                          "Dán lời"
                        ]
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => {
                          preSplitTextRef.current = null;
                          lineageRef.current = null;
                          setRawText("");
                        },
                        disabled: !rawText,
                        className: "ks-btn ks-btn-sm disabled:opacity-35",
                        title: "Xóa sạch khung soạn thảo",
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(Eraser, { className: "w-3 h-3" }),
                          "Xóa"
                        ]
                      }
                    )
                  ] })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "div",
                  {
                    className: "ks-well px-2.5 py-2 rounded text-[11px] space-y-1",
                    style: { border: "1px solid var(--ks-border-subtle)" },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between", style: { color: "var(--ks-text-muted)" }, children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Số câu lời:" }),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono ks-tabular font-semibold", style: { color: "var(--ks-text-primary)" }, children: parsedPreview.length })
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between", style: { color: "var(--ks-text-muted)" }, children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Tổng số chữ:" }),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono ks-tabular", style: { color: "var(--ks-text-secondary)" }, children: totalWords })
                      ] })
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-2.5 text-[11px]", style: { color: "var(--ks-text-primary)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-start gap-2 cursor-pointer leading-snug", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "input",
                      {
                        type: "checkbox",
                        checked: identifyActors,
                        onChange: (e) => setIdentifyActors(e.target.checked),
                        className: "mt-0.5",
                        style: { accentColor: "var(--ks-accent)" }
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { children: [
                      "Nhận diện vai hát",
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "block text-[10.5px]", style: { color: "var(--ks-text-muted)" }, children: Array.isArray(customActors) && customActors.length > 0 ? `Tách tiền tố Nam: / Nữ: / SC: / ${customActors.map((a) => `${a}:`).join(" / ")}` : "Tách tiền tố Nam: / Nữ: / SC:" })
                    ] })
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-start gap-2 cursor-pointer leading-snug", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "input",
                      {
                        type: "checkbox",
                        checked: removeEdgeSpaces,
                        onChange: (e) => setRemoveEdgeSpaces(e.target.checked),
                        className: "mt-0.5",
                        style: { accentColor: "var(--ks-accent)" }
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { children: [
                      "Xóa khoảng trắng biên",
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "block text-[10.5px]", style: { color: "var(--ks-text-muted)" }, children: "Cắt khoảng trắng đầu/cuối câu" })
                    ] })
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-start gap-2 cursor-pointer leading-snug", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "input",
                      {
                        type: "checkbox",
                        checked: removePunctuation,
                        onChange: (e) => setRemovePunctuation(e.target.checked),
                        className: "mt-0.5",
                        style: { accentColor: "var(--ks-accent)" }
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { children: [
                      "Lược bỏ dấu câu",
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "block text-[10.5px]", style: { color: "var(--ks-text-muted)" }, children: "Xóa dấu câu (, . ; ! ? ...)" })
                    ] })
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-1.5", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-start gap-2 cursor-pointer leading-snug", children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "checkbox",
                          checked: autoSplitWords,
                          onChange: (e) => handleToggleAutoSplit(e.target.checked),
                          className: "mt-0.5",
                          style: { accentColor: "var(--ks-accent)" }
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex-1", children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-1 flex-wrap", children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: splitMode === "exact" ? "Ngắt đúng =" : "Tự ngắt dòng ≤" }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx(
                            "select",
                            {
                              value: maxSplitWords,
                              onClick: (e) => e.stopPropagation(),
                              onChange: (e) => handleChangeMaxSplitWords(Number(e.target.value)),
                              className: "ks-select ks-mono",
                              style: { width: "auto", height: "20px", padding: "0 18px 0 6px", fontSize: "10.5px" },
                              title: splitMode === "exact" ? "Số chữ mỗi dòng (dồn đều)" : "Số chữ tối đa mỗi dòng",
                              children: [3, 4, 5, 6, 7, 8].map((n) => /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: n, children: n }, n))
                            }
                          ),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "chữ" })
                        ] }),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "block text-[10.5px]", style: { color: "var(--ks-text-muted)" }, children: splitMode === "exact" ? "Bớt chữ dòng dài, gộp bù dòng ngắn & giữ nhịp chữ" : "Tách câu dài và giữ nguyên nhịp chữ" })
                      ] })
                    ] }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "pl-5", children: /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "select",
                      {
                        value: splitMode,
                        onChange: (e) => handleChangeSplitMode(e.target.value),
                        className: "ks-select w-full",
                        style: { height: "22px", padding: "0 20px 0 6px", fontSize: "10.5px" },
                        title: "Chế độ ngắt dòng theo số chữ",
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "max", children: `Tối đa ≤ ${maxSplitWords} chữ (chỉ tách)` }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "exact", children: `Đúng = ${maxSplitWords} chữ (dồn đều)` })
                        ]
                      }
                    ) })
                  ] })
                ] })
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-foot h-9 px-3.5 flex items-center justify-between text-[11px] shrink-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-3", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "select",
                  {
                    value: zoomPct,
                    onChange: (e) => setZoomPct(Number(e.target.value)),
                    className: "ks-select ks-tabular",
                    style: { width: "auto", height: "24px", padding: "0 22px 0 8px", fontSize: "11px" },
                    title: "Tỷ lệ thu phóng cỡ chữ khung soạn lời",
                    children: ZOOM_OPTIONS.map((z) => /* @__PURE__ */ jsxRuntimeExports.jsxs("option", { value: z, children: [
                      z,
                      " %"
                    ] }, z))
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-[10.5px]", style: { color: "var(--ks-text-muted)" }, children: [
                  "Phím tắt: ",
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "kbd",
                    {
                      className: "ks-mono px-1.5 py-0.5 rounded",
                      style: { background: "var(--ks-bg-well)", border: "1px solid var(--ks-border)", color: "var(--ks-text-primary)" },
                      children: "Ctrl+Enter"
                    }
                  ),
                  " để xác nhận"
                ] })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-center gap-1.5 cursor-pointer", style: { color: "var(--ks-text-secondary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "input",
                  {
                    type: "checkbox",
                    checked: showTags,
                    onChange: (e) => handleToggleShowTags(e.target.checked),
                    style: { accentColor: "var(--ks-accent)" }
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Hiển thị nhãn vai hát (Show Tags)" })
              ] })
            ] })
          ]
        }
      )
    }
  );
};
export {
  KaramaxSubtitleEditorModal
};
