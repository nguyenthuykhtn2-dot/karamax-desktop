import { i as createLucideIcon, u as useStudioStore, a as useShallow, r as reactExports, A as API_BASE, j as jsxRuntimeExports, L as Layers, R as RefreshCw, X, C as CircleCheck, f as LoaderCircle, c as Pause, b as Play, k as ArrowUp, l as ArrowDown, P as Plus, getAllPlayableRoles, makeRolePatch } from "./index-BMfrwukX.js";
/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */
const EyeOff = createLucideIcon("EyeOff", [
  [
    "path",
    {
      d: "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49",
      key: "ct8e1f"
    }
  ],
  ["path", { d: "M14.084 14.158a3 3 0 0 1-4.242-4.242", key: "151rxh" }],
  [
    "path",
    {
      d: "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",
      key: "13bj9a"
    }
  ],
  ["path", { d: "m2 2 20 20", key: "1ooewy" }]
]);
function fmtClock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}
const SectionMapModal = () => {
  const {
    isSectionMapOpen,
    openSectionMap,
    customLyricsText,
    setCustomLyricsText,
    lyricsLines,
    subtitleStyle,
    isPlaying,
    vocalsPath,
    currentVideo,
    ctcEngine,
    vocalEngine,
    ktvLeadMs,
    enableDryVocal,
    activeProjectId,
    applyProjectDataPatch,
    setStatusBanner
  } = useStudioStore(
    useShallow((s) => ({
      isSectionMapOpen: s.isSectionMapOpen,
      openSectionMap: s.openSectionMap,
      customLyricsText: s.customLyricsText,
      setCustomLyricsText: s.setCustomLyricsText,
      lyricsLines: s.lyricsLines,
      subtitleStyle: s.subtitleStyle,
      isPlaying: s.isPlaying,
      vocalsPath: s.vocalsPath,
      currentVideo: s.currentVideo,
      ctcEngine: s.ctcEngine,
      vocalEngine: s.vocalEngine,
      ktvLeadMs: s.ktvLeadMs,
      enableDryVocal: s.enableDryVocal,
      activeProjectId: s.activeProjectId,
      applyProjectDataPatch: s.applyProjectDataPatch,
      setStatusBanner: s.setStatusBanner
    }))
  );
  const allRoles = reactExports.useMemo(
    () => getAllPlayableRoles(subtitleStyle, lyricsLines),
    [subtitleStyle, lyricsLines]
  );
  const [lyricsDraft, setLyricsDraft] = reactExports.useState("");
  const [showLyricsEditor, setShowLyricsEditor] = reactExports.useState(false);
  const [stanzas, setStanzas] = reactExports.useState([]);
  const [blocks, setBlocks] = reactExports.useState([]);
  const [previewBlockIdx, setPreviewBlockIdx] = reactExports.useState(null);
  const [isScanning, setIsScanning] = reactExports.useState(false);
  const [isAligning, setIsAligning] = reactExports.useState(false);
  reactExports.useEffect(() => {
    if (!isSectionMapOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape" && !isScanning && !isAligning) {
        e.preventDefault();
        e.stopPropagation();
        openSectionMap(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isSectionMapOpen, isScanning, isAligning, openSectionMap]);
  const [scanMeta, setScanMeta] = reactExports.useState("");
  const [errorMsg, setErrorMsg] = reactExports.useState("");
  const targetAudio = vocalsPath || currentVideo?.audioSourcePath || "";
  const runDetectSectionMap = reactExports.useCallback(
    async (textToScan) => {
      if (!targetAudio) {
        setErrorMsg("Chưa có file giọng hát / âm thanh để phân tích Bản đồ Khổ.");
        return;
      }
      if (!textToScan.trim() && lyricsLines.length === 0) {
        setShowLyricsEditor(true);
        setErrorMsg("Hãy dán lời bài hát (với Mashup ngăn cách bài bằng ---) rồi bấm Quét Bản đồ Khổ.");
        return;
      }
      setIsScanning(true);
      setErrorMsg("");
      setScanMeta("");
      try {
        const res = await fetch(`${API_BASE}/api/ai/detect-section-map`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vocalsPath: vocalsPath || void 0,
            audioPath: currentVideo?.audioSourcePath || void 0,
            customLyricsText: textToScan,
            lyricsLines: textToScan.trim() ? [] : lyricsLines,
            ctcEngine,
            vocalEngine,
            enableDryVocal
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Phân tích Bản đồ Khổ thất bại");
        }
        const detectedStanzas = Array.isArray(data.stanzas) ? data.stanzas : [];
        const detectedBlocks = Array.isArray(data.blocks) ? data.blocks : [];
        setStanzas(detectedStanzas);
        setBlocks(
          detectedBlocks.map((b) => ({
            ...b,
            assignedStanzaIndices: Array.isArray(b.predictedStanzaIndices) ? [...b.predictedStanzaIndices] : [],
            role: "Nam",
            skipped: (b.predictedStanzaIndices || []).length === 0 && b.confidence < 30
          }))
        );
        setScanMeta(
          `Đã quét ${detectedBlocks.length} khối hát & ${detectedStanzas.length} khổ lời trong ${data.elapsedSeconds}s (${data.engine})`
        );
        setShowLyricsEditor(false);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setIsScanning(false);
      }
    },
    [targetAudio, vocalsPath, currentVideo, lyricsLines, ctcEngine, vocalEngine, enableDryVocal]
  );
  reactExports.useEffect(() => {
    if (!isSectionMapOpen) {
      setPreviewBlockIdx(null);
      return;
    }
    const seed = (customLyricsText || "").trim() || lyricsLines.map((l) => l.text).filter(Boolean).join("\n");
    setLyricsDraft(seed);
    setErrorMsg("");
    if (seed.trim()) {
      void runDetectSectionMap(seed);
    } else {
      setShowLyricsEditor(true);
      setBlocks([]);
      setStanzas([]);
    }
  }, [isSectionMapOpen]);
  if (!isSectionMapOpen) return null;
  const stanzaMap = /* @__PURE__ */ new Map();
  for (const s of stanzas) stanzaMap.set(s.stanzaIndex, s);
  const togglePlayBlock = (blk) => {
    if (isPlaying && previewBlockIdx === blk.blockIndex) {
      window.dispatchEvent(new CustomEvent("karastudio:pause"));
      setPreviewBlockIdx(null);
    } else {
      window.dispatchEvent(new CustomEvent("karastudio:seek", { detail: blk.startTime }));
      window.dispatchEvent(
        new CustomEvent("karastudio:scrollTimeline", { detail: { sec: blk.startTime, mode: "center" } })
      );
      window.dispatchEvent(new CustomEvent("karastudio:play"));
      setPreviewBlockIdx(blk.blockIndex);
    }
  };
  const updateBlock = (blockIndex, updater) => {
    setBlocks((prev) => prev.map((b) => b.blockIndex === blockIndex ? updater(b) : b));
  };
  const addStanzaToBlock = (blockIndex, stanzaIdx) => {
    if (!Number.isFinite(stanzaIdx) || stanzaIdx < 0) return;
    updateBlock(blockIndex, (b) => ({
      ...b,
      skipped: false,
      assignedStanzaIndices: [...b.assignedStanzaIndices, stanzaIdx]
    }));
  };
  const removeStanzaFromBlock = (blockIndex, pos) => {
    updateBlock(blockIndex, (b) => ({
      ...b,
      assignedStanzaIndices: b.assignedStanzaIndices.filter((_, i) => i !== pos)
    }));
  };
  const moveStanzaInBlock = (blockIndex, pos, dir) => {
    updateBlock(blockIndex, (b) => {
      const next = [...b.assignedStanzaIndices];
      const target = pos + dir;
      if (target < 0 || target >= next.length) return b;
      [next[pos], next[target]] = [next[target], next[pos]];
      return { ...b, assignedStanzaIndices: next };
    });
  };
  const readyBlocks = blocks.filter((b) => !b.skipped && b.assignedStanzaIndices.length > 0);
  const totalReadyLines = readyBlocks.reduce((acc, b) => {
    return acc + b.assignedStanzaIndices.reduce((sAcc, si) => sAcc + (stanzaMap.get(si)?.lines.length || 0), 0);
  }, 0);
  const handleCommitCtcAlignment = async () => {
    if (!targetAudio) {
      setErrorMsg("Chưa có file âm thanh / giọng hát để ép nhịp.");
      return;
    }
    if (readyBlocks.length === 0) {
      setErrorMsg("Hãy gán lời cho ít nhất 1 khối hát trước khi chốt nhịp CTC.");
      return;
    }
    const payloadStanzas = readyBlocks.map((b) => {
      const lines = b.assignedStanzaIndices.flatMap((si) => stanzaMap.get(si)?.lines || []);
      return {
        startTime: Number(b.startTime),
        endTime: Number(b.endTime),
        role: b.role,
        lines
      };
    }).filter((s) => s.lines.length > 0 && s.endTime > s.startTime + 0.25);
    if (payloadStanzas.length === 0) {
      setErrorMsg("Không có câu lời hợp lệ nào để ép nhịp.");
      return;
    }
    const originProjectId = activeProjectId;
    setIsAligning(true);
    setErrorMsg("");
    window.dispatchEvent(new CustomEvent("karastudio:pause"));
    setStatusBanner(`Đang chốt nhịp CTC ±20ms cho ${payloadStanzas.length} khối (${totalReadyLines} câu)...`);
    try {
      const curSt = useStudioStore.getState();
      const beatAudioPath = curSt.externalBeatTrack?.enabled && curSt.externalBeatTrack?.filePath ? curSt.externalBeatTrack.filePath : curSt.instrumentalPath || currentVideo?.audioSourcePath || void 0;
      const res = await fetch(`${API_BASE}/api/ai/align-stanza-anchors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vocalsPath: vocalsPath || void 0,
          audioPath: currentVideo?.audioSourcePath || void 0,
          instrumentalPath: curSt.instrumentalPath || void 0,
          beatAudioPath,
          stanzas: payloadStanzas,
          ctcEngine,
          vocalEngine,
          ktvLeadMs,
          enableDryVocal
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success || !Array.isArray(data.lines)) {
        throw new Error(data.error || "Chốt nhịp CTC toàn khối thất bại");
      }
      if (lyricsDraft.trim() && lyricsDraft.trim() !== (customLyricsText || "").trim()) {
        setCustomLyricsText(lyricsDraft);
      }
      const normalizedSectionLines = data.lines.map((ln) => ({ ...ln, ...makeRolePatch(ln.actorName || ln.role || "Nam") }));
      applyProjectDataPatch(
        originProjectId,
        { lyricsLines: normalizedSectionLines },
        {
          recordUndoIfActive: true,
          statusBanner: `Đã căn chỉnh CTC ${normalizedSectionLines.length} câu từ ${payloadStanzas.length} khối khổ hát (${data.elapsedSeconds}s).`
        }
      );
      openSectionMap(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStatusBanner(`Lỗi căn chỉnh Bản đồ khổ: ${msg}`);
    } finally {
      setIsAligning(false);
    }
  };
  const CLIP_MARKER_COLORS = ["#2F5D8A", "#3A6B5C", "#7A5C32", "#6E4555"];
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      className: "ks-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4",
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal w-full max-w-4xl flex flex-col overflow-hidden", style: { maxHeight: "88vh" }, children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head px-4 py-3 flex items-center justify-between gap-3 shrink-0", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2.5 min-w-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "div",
              {
                className: "w-7 h-7 rounded flex items-center justify-center shrink-0",
                style: { background: "var(--ks-bg-control)", border: "1px solid var(--ks-border)" },
                children: /* @__PURE__ */ jsxRuntimeExports.jsx(Layers, { className: "w-4 h-4", style: { color: "var(--ks-accent-bright)" } })
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("h2", { className: "text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: "Bản đồ khổ hát (Section Map · CTC ±20ms)" }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-[11px] truncate", style: { color: "var(--ks-text-muted)" }, children: "Phân tách khối giọng hát, đối chiếu khổ lời bài đơn hoặc Mashup trước khi căn chỉnh CTC" })
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 shrink-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                onClick: () => setShowLyricsEditor((v) => !v),
                className: `ks-btn ks-btn-sm ${showLyricsEditor ? "ks-btn-active" : ""}`,
                children: showLyricsEditor ? "Ẩn khung lời" : "Biên tập lời gốc"
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                disabled: isScanning || isAligning,
                onClick: () => void runDetectSectionMap(lyricsDraft),
                className: "ks-btn ks-btn-sm disabled:opacity-45",
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(RefreshCw, { className: `w-3.5 h-3.5 ${isScanning ? "animate-spin" : ""}` }),
                  "Quét lại"
                ]
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                onClick: () => {
                  window.dispatchEvent(new CustomEvent("karastudio:pause"));
                  openSectionMap(false);
                },
                className: "ks-btn ks-btn-icon ks-btn-ghost",
                title: "Đóng",
                children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-4 h-4" })
              }
            )
          ] })
        ] }),
        showLyricsEditor && /* @__PURE__ */ jsxRuntimeExports.jsxs(
          "div",
          {
            className: "px-4 py-3 space-y-2 shrink-0",
            style: { background: "var(--ks-bg-panel-alt)", borderBottom: "1px solid var(--ks-border)" },
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between text-[11px]", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "font-medium", style: { color: "var(--ks-text-secondary)" }, children: "Lời chuẩn (phân khổ bằng dòng trống, phân tách các bài Mashup bằng dòng ---)" }),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    disabled: isScanning || !lyricsDraft.trim(),
                    onClick: () => {
                      setCustomLyricsText(lyricsDraft);
                      void runDetectSectionMap(lyricsDraft);
                    },
                    className: "ks-btn ks-btn-sm ks-btn-primary disabled:opacity-45",
                    children: "Lưu & Quét Bản đồ Khổ"
                  }
                )
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsx(
                "textarea",
                {
                  value: lyricsDraft,
                  onChange: (e) => setLyricsDraft(e.target.value),
                  rows: 6,
                  placeholder: "Dán lời chuẩn vào đây...\n(Ngăn cách các khổ bằng 1 dòng trống; với Mashup nhiều bài ngăn cách bằng dòng ---)",
                  className: "ks-textarea w-full leading-relaxed select-text"
                }
              )
            ]
          }
        ),
        (scanMeta || errorMsg) && /* @__PURE__ */ jsxRuntimeExports.jsxs(
          "div",
          {
            className: "px-4 py-2 flex items-center justify-between gap-3 text-[11px] shrink-0",
            style: { background: "var(--ks-bg-panel)", borderBottom: "1px solid var(--ks-border-subtle)" },
            children: [
              errorMsg ? /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "font-medium", style: { color: "var(--ks-status-err)" }, children: errorMsg }) : /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-1.5", style: { color: "var(--ks-text-secondary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(CircleCheck, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-status-ok)" } }),
                scanMeta
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-3 text-[10.5px] shrink-0", style: { color: "var(--ks-text-muted)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-1.5", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-dot ks-dot-ok" }),
                  "Khớp cao"
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-1.5", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-dot ks-dot-warn" }),
                  "Kiểm tra"
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "flex items-center gap-1.5", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-dot ks-dot-err" }),
                  "Chưa rõ"
                ] })
              ] })
            ]
          }
        ),
        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-1 overflow-y-auto p-4 space-y-2.5", style: { background: "var(--ks-bg-well)" }, children: isScanning ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "py-16 flex flex-col items-center justify-center gap-2.5", style: { color: "var(--ks-text-secondary)" }, children: [
          /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { className: "w-6 h-6 animate-spin", style: { color: "var(--ks-accent)" } }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-xs font-medium", style: { color: "var(--ks-text-primary)" }, children: "Đang phân tích âm vị 20ms và nhận diện từng khối hát..." }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[11px]", style: { color: "var(--ks-text-muted)" }, children: "Tự động tiền xử lý khử vang nếu nguồn giọng chưa tách khô" })
        ] }) : blocks.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "py-12 text-center text-xs", style: { color: "var(--ks-text-muted)" }, children: [
          "Chưa có dữ liệu khối hát. Nhập lời bài hát ở trên và bấm ",
          /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-secondary)" }, children: "Lưu & Quét Bản đồ Khổ" }),
          "."
        ] }) : blocks.map((blk) => {
          const badgeClass = blk.status === "high" ? "ks-tag ks-tag-ok" : blk.status === "medium" ? "ks-tag ks-tag-warn" : "ks-tag ks-tag-err";
          const badgeLabel = blk.status === "high" ? `Khớp cao ${blk.confidence}%` : blk.status === "medium" ? `Kiểm tra ${blk.confidence}%` : `Chưa rõ ${blk.confidence}%`;
          const statusStripe = blk.skipped ? "var(--ks-border)" : blk.status === "high" ? "#3A6B5C" : blk.status === "medium" ? "#7A5C32" : "#6E4555";
          const topIds = new Set(blk.topMatches.map((m) => m.stanzaIndex));
          const otherStanzas = stanzas.filter((s) => !topIds.has(s.stanzaIndex));
          const isPlayingThis = isPlaying && previewBlockIdx === blk.blockIndex;
          return /* @__PURE__ */ jsxRuntimeExports.jsxs(
            "div",
            {
              className: "p-3 rounded",
              style: {
                background: blk.skipped ? "var(--ks-bg-well)" : "var(--ks-bg-panel)",
                border: "1px solid var(--ks-border)",
                borderLeft: `3px solid ${statusStripe}`,
                opacity: blk.skipped ? 0.58 : 1
              },
              children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex flex-wrap items-center justify-between gap-2 mb-2", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex flex-wrap items-center gap-2", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tag ks-mono", children: [
                      "Khối #",
                      blk.blockIndex
                    ] }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => togglePlayBlock(blk),
                        className: `ks-btn ks-btn-sm ${isPlayingThis ? "ks-btn-active" : ""}`,
                        children: [
                          isPlayingThis ? /* @__PURE__ */ jsxRuntimeExports.jsx(Pause, { className: "w-3 h-3" }) : /* @__PURE__ */ jsxRuntimeExports.jsx(Play, { className: "w-3 h-3" }),
                          isPlayingThis ? "Dừng" : "Nghe thử"
                        ]
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1 text-[11px] ks-mono ks-tabular", style: { color: "var(--ks-text-secondary)" }, children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "number",
                          step: "0.2",
                          value: blk.startTime,
                          onChange: (e) => updateBlock(blk.blockIndex, (b) => ({
                            ...b,
                            startTime: Math.max(0, Number(e.target.value) || 0)
                          })),
                          title: "Thời điểm bắt đầu khối (giây)",
                          className: "ks-input ks-mono ks-tabular text-center",
                          style: { width: "68px", padding: "2px 6px", height: "24px", fontSize: "11px" }
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { style: { color: "var(--ks-text-muted)" }, children: [
                        "(",
                        fmtClock(blk.startTime),
                        ") –"
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "number",
                          step: "0.2",
                          value: blk.endTime,
                          onChange: (e) => updateBlock(blk.blockIndex, (b) => ({
                            ...b,
                            endTime: Math.max(b.startTime + 0.5, Number(e.target.value) || b.endTime)
                          })),
                          title: "Thời điểm kết thúc khối (giây)",
                          className: "ks-input ks-mono ks-tabular text-center",
                          style: { width: "68px", padding: "2px 6px", height: "24px", fontSize: "11px" }
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { style: { color: "var(--ks-text-muted)" }, children: [
                        "(",
                        fmtClock(blk.endTime),
                        ")"
                      ] })
                    ] })
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: `${badgeClass} ks-tabular`, children: badgeLabel }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "select",
                      {
                        value: allRoles.includes(blk.role) ? blk.role : "Nam",
                        onChange: (e) => updateBlock(blk.blockIndex, (b) => ({ ...b, role: e.target.value })),
                        className: "ks-select",
                        style: { width: "auto", height: "24px", padding: "0 22px 0 8px", fontSize: "11px" },
                        children: allRoles.map((r) => /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: r, children: r }, r))
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => updateBlock(blk.blockIndex, (b) => ({ ...b, skipped: !b.skipped })),
                        title: "Bỏ qua khối này nếu là nhạc dạo hoặc tiếng đệm",
                        className: `ks-btn ks-btn-sm ${blk.skipped ? "ks-btn-active" : ""}`,
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(EyeOff, { className: "w-3 h-3" }),
                          blk.skipped ? "Đang bỏ qua" : "Bỏ qua"
                        ]
                      }
                    )
                  ] })
                ] }),
                blk.heardPreview && /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "div",
                  {
                    className: "mb-2 px-2.5 py-1 rounded text-[11px] truncate",
                    style: { background: "var(--ks-bg-well)", border: "1px solid var(--ks-border-subtle)", color: "var(--ks-text-muted)" },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "font-medium mr-1.5", style: { color: "var(--ks-text-secondary)" }, children: "Nhận diện sơ bộ:" }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "italic", children: [
                        "“",
                        blk.heardPreview,
                        "”"
                      ] })
                    ]
                  }
                ),
                !blk.skipped && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-1.5", children: [
                  blk.assignedStanzaIndices.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "space-y-1", children: blk.assignedStanzaIndices.map((si, pos) => {
                    const stz = stanzaMap.get(si);
                    if (!stz) return null;
                    const clipColor = CLIP_MARKER_COLORS[si % CLIP_MARKER_COLORS.length];
                    return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "div",
                      {
                        className: "flex items-start justify-between gap-2 px-2.5 py-1.5 rounded",
                        style: {
                          background: "var(--ks-bg-well)",
                          border: "1px solid var(--ks-border-subtle)",
                          borderLeft: `3px solid ${clipColor}`
                        },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
                            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[11px] font-semibold", style: { color: "var(--ks-text-primary)" }, children: [
                              pos + 1,
                              ". ",
                              stz.label,
                              " (",
                              stz.lines.length,
                              " câu)"
                            ] }),
                            /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] line-clamp-2 mt-0.5", style: { color: "var(--ks-text-muted)" }, children: stz.lines.join(" / ") })
                          ] }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1 shrink-0", children: [
                            blk.assignedStanzaIndices.length > 1 && /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx(
                                "button",
                                {
                                  type: "button",
                                  disabled: pos === 0,
                                  onClick: () => moveStanzaInBlock(blk.blockIndex, pos, -1),
                                  className: "ks-btn ks-btn-icon ks-btn-ghost disabled:opacity-30",
                                  title: "Đẩy lên trước",
                                  children: /* @__PURE__ */ jsxRuntimeExports.jsx(ArrowUp, { className: "w-3 h-3" })
                                }
                              ),
                              /* @__PURE__ */ jsxRuntimeExports.jsx(
                                "button",
                                {
                                  type: "button",
                                  disabled: pos === blk.assignedStanzaIndices.length - 1,
                                  onClick: () => moveStanzaInBlock(blk.blockIndex, pos, 1),
                                  className: "ks-btn ks-btn-icon ks-btn-ghost disabled:opacity-30",
                                  title: "Đẩy xuống sau",
                                  children: /* @__PURE__ */ jsxRuntimeExports.jsx(ArrowDown, { className: "w-3 h-3" })
                                }
                              )
                            ] }),
                            /* @__PURE__ */ jsxRuntimeExports.jsx(
                              "button",
                              {
                                type: "button",
                                onClick: () => removeStanzaFromBlock(blk.blockIndex, pos),
                                className: "ks-btn ks-btn-icon ks-btn-ghost",
                                title: "Gỡ khổ này khỏi khối",
                                children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-3.5 h-3.5" })
                              }
                            )
                          ] })
                        ]
                      },
                      `${si}-${pos}`
                    );
                  }) }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(Plus, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-text-muted)" } }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "select",
                      {
                        value: "",
                        onChange: (e) => {
                          const val = Number(e.target.value);
                          if (Number.isFinite(val)) addStanzaToBlock(blk.blockIndex, val);
                        },
                        className: "ks-select flex-1",
                        style: { fontSize: "11px" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "", children: blk.assignedStanzaIndices.length === 0 ? "-- Chọn khổ lời gán cho khối này --" : "-- Ghép thêm khổ kế tiếp (nếu hát liền 2 khổ) --" }),
                          blk.topMatches.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx("optgroup", { label: "Gợi ý độ khớp âm vị cao nhất", children: blk.topMatches.map((tm) => /* @__PURE__ */ jsxRuntimeExports.jsxs("option", { value: tm.stanzaIndex, children: [
                            "[",
                            tm.score,
                            "%] ",
                            tm.label
                          ] }, `top-${tm.stanzaIndex}`)) }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("optgroup", { label: "Toàn bộ các khổ trong lời chuẩn", children: otherStanzas.map((s) => /* @__PURE__ */ jsxRuntimeExports.jsxs("option", { value: s.stanzaIndex, children: [
                            s.label,
                            " (",
                            s.lines.length,
                            " câu)"
                          ] }, `all-${s.stanzaIndex}`)) })
                        ]
                      }
                    ),
                    blk.assignedStanzaIndices.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "button",
                      {
                        type: "button",
                        onClick: () => updateBlock(blk.blockIndex, (b) => ({ ...b, assignedStanzaIndices: [] })),
                        className: "ks-btn ks-btn-sm shrink-0",
                        children: "Xóa gán"
                      }
                    )
                  ] })
                ] })
              ]
            },
            blk.blockIndex
          );
        }) }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-foot px-4 py-3 flex items-center justify-between gap-3 shrink-0", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[11px] ks-tabular", style: { color: "var(--ks-text-secondary)" }, children: [
            "Đã gán ",
            /* @__PURE__ */ jsxRuntimeExports.jsxs("strong", { style: { color: "var(--ks-text-primary)" }, children: [
              readyBlocks.length,
              "/",
              blocks.length
            ] }),
            " khối (",
            /* @__PURE__ */ jsxRuntimeExports.jsxs("strong", { style: { color: "var(--ks-text-primary)" }, children: [
              totalReadyLines,
              " câu"
            ] }),
            ") · Engine: ",
            /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "font-medium", style: { color: "var(--ks-text-primary)" }, children: ctcEngine === "mms_fa" ? "MMS_FA" : "Wav2Vec2-VN [NT 30K] (±20ms)" })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                disabled: isAligning,
                onClick: () => {
                  window.dispatchEvent(new CustomEvent("karastudio:pause"));
                  openSectionMap(false);
                },
                className: "ks-btn",
                children: "Đóng"
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                disabled: isScanning || isAligning || readyBlocks.length === 0,
                onClick: () => void handleCommitCtcAlignment(),
                className: "ks-btn ks-btn-primary disabled:opacity-45",
                children: [
                  isAligning ? /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { className: "w-4 h-4 animate-spin" }) : /* @__PURE__ */ jsxRuntimeExports.jsx(CircleCheck, { className: "w-4 h-4" }),
                  isAligning ? "Đang căn chỉnh CTC..." : "Áp dụng căn chỉnh CTC"
                ]
              }
            )
          ] })
        ] })
      ] })
    }
  );
};
export {
  SectionMapModal
};
