import { u as useStudioStore, a as useShallow, r as reactExports, j as jsxRuntimeExports, b as Play, X } from "./index-BMfrwukX.js";
const WordTimelineModal = () => {
  const {
    isWordTimelineModalOpen,
    selectedWordLineIndex,
    lyricsLines,
    openWordTimeline,
    updateLyricLine
  } = useStudioStore(
    useShallow((s) => ({
      isWordTimelineModalOpen: s.isWordTimelineModalOpen,
      selectedWordLineIndex: s.selectedWordLineIndex,
      lyricsLines: s.lyricsLines,
      openWordTimeline: s.openWordTimeline,
      updateLyricLine: s.updateLyricLine
    }))
  );
  reactExports.useEffect(() => {
    if (!isWordTimelineModalOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        openWordTimeline(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isWordTimelineModalOpen, openWordTimeline]);
  if (!isWordTimelineModalOpen || selectedWordLineIndex === null) return null;
  const line = lyricsLines[selectedWordLineIndex];
  if (!line) return null;
  const updateSyllable = (sIdx, field, value) => {
    const nextSylls = line.syllables.map((s, i) => {
      if (i !== sIdx) return s;
      const updated = { ...s, [field]: value, unc: false, isFallback: false };
      const st = Number(Math.max(0, Number(updated.startTime) || 0).toFixed(3));
      const et = Number(Math.max(st + 0.05, Number(updated.endTime) || st + 0.05).toFixed(3));
      updated.startTime = st;
      updated.endTime = et;
      updated.durationCs = Math.max(5, Math.round((et - st) * 100));
      return updated;
    });
    const startTime = nextSylls[0]?.startTime ?? line.startTime;
    const endTime = nextSylls[nextSylls.length - 1]?.endTime ?? line.endTime;
    const text = nextSylls.map((s) => s.text).join(" ");
    const uncCount = nextSylls.filter((s) => s.unc).length;
    const confs = nextSylls.filter((s) => typeof s.confidence === "number").map((s) => s.confidence);
    updateLyricLine(selectedWordLineIndex, {
      syllables: nextSylls,
      startTime,
      endTime,
      text,
      uncCount,
      ...confs.length > 0 ? { lineConfidence: Number((confs.reduce((a, b) => a + b, 0) / confs.length).toFixed(4)) } : {}
    });
  };
  const splitSyllableIfMultiWord = (sIdx) => {
    const cur = line.syllables[sIdx];
    if (!cur) return;
    const parts = String(cur.text || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length <= 1) return;
    const spanStart = Number(cur.startTime) || 0;
    const spanEnd = Math.max(spanStart + 0.05 * parts.length, Number(cur.endTime) || spanStart + 0.25);
    const totalW = parts.reduce((acc, w) => acc + w.length + 1, 0);
    let cursor = spanStart;
    const expanded = parts.map((w, k) => {
      const s0 = Number(cursor.toFixed(3));
      const dur = (spanEnd - spanStart) * ((w.length + 1) / totalW);
      const s1 = k === parts.length - 1 ? Number(spanEnd.toFixed(3)) : Number(Math.max(s0 + 0.03, cursor + dur).toFixed(3));
      cursor = s1;
      return {
        text: w,
        startTime: s0,
        endTime: Math.max(s0 + 0.03, s1),
        durationCs: Math.max(5, Math.round((Math.max(s0 + 0.03, s1) - s0) * 100)),
        unc: false,
        isFallback: false
      };
    });
    const nextSylls = [
      ...line.syllables.slice(0, sIdx),
      ...expanded,
      ...line.syllables.slice(sIdx + 1)
    ];
    const uncCount = nextSylls.filter((s) => s.unc).length;
    updateLyricLine(selectedWordLineIndex, {
      syllables: nextSylls,
      startTime: nextSylls[0]?.startTime ?? line.startTime,
      endTime: nextSylls[nextSylls.length - 1]?.endTime ?? line.endTime,
      text: nextSylls.map((s) => s.text).join(" "),
      uncCount
    });
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      className: "ks-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-6",
      onMouseDown: (e) => {
        if (e.target === e.currentTarget) openWordTimeline(null);
      },
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "div",
        {
          className: "ks-modal w-full max-w-3xl overflow-hidden flex flex-col",
          style: { maxHeight: "82vh" },
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head px-4 py-3 flex items-center justify-between gap-3 shrink-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("h3", { className: "text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: [
                  "Chi tiết nhịp từng chữ — Câu #",
                  selectedWordLineIndex + 1
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-[11px] truncate mt-0.5", style: { color: "var(--ks-text-muted)" }, children: line.text })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 shrink-0", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "button",
                  {
                    type: "button",
                    onClick: () => window.dispatchEvent(new CustomEvent("karastudio:seek", { detail: line.startTime })),
                    className: "ks-btn ks-btn-sm",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(Play, { className: "w-3.5 h-3.5" }),
                      "Nghe câu này"
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => openWordTimeline(null),
                    className: "ks-btn ks-btn-icon ks-btn-ghost",
                    title: "Đóng",
                    children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-4 h-4" })
                  }
                )
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex-1 p-4 overflow-y-auto space-y-1.5", style: { background: "var(--ks-bg-well)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "grid grid-cols-12 gap-2 text-[11px] font-semibold px-2.5 pb-1", style: { color: "var(--ks-text-muted)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "col-span-5", children: "Từ / Âm tiết" }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "col-span-3", children: "Bắt đầu (s)" }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "col-span-3", children: "Kết thúc (s)" }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "col-span-1 text-right", children: "Độ dài" })
              ] }),
              line.syllables.map((s, idx) => {
                const durMs = Math.max(0, Math.round((s.endTime - s.startTime) * 1e3));
                return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "div",
                  {
                    className: "grid grid-cols-12 gap-2 items-center rounded px-2.5 py-1.5",
                    style: {
                      background: "var(--ks-bg-panel)",
                      border: "1px solid var(--ks-border-subtle)"
                    },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "col-span-5 flex items-center gap-1.5 min-w-0", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "text",
                          value: s.text,
                          onChange: (e) => updateSyllable(idx, "text", e.target.value),
                          onBlur: () => splitSyllableIfMultiWord(idx),
                          onKeyDown: (e) => {
                            if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
                            if (e.key === "Enter") splitSyllableIfMultiWord(idx);
                          },
                          className: "ks-input flex-1 min-w-0 text-xs"
                        }
                      ) }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "number",
                          step: 0.05,
                          value: s.startTime,
                          onChange: (e) => updateSyllable(idx, "startTime", Math.max(0, parseFloat(e.target.value) || 0)),
                          className: "ks-input ks-mono ks-tabular col-span-3 text-xs"
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "number",
                          step: 0.05,
                          value: s.endTime,
                          onChange: (e) => updateSyllable(idx, "endTime", Math.max(s.startTime + 0.05, parseFloat(e.target.value) || 0)),
                          className: "ks-input ks-mono ks-tabular col-span-3 text-xs"
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "col-span-1 text-right text-[11px] ks-mono ks-tabular", style: { color: "var(--ks-text-secondary)" }, children: [
                        durMs,
                        "ms"
                      ] })
                    ]
                  },
                  idx
                );
              })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-foot px-4 py-2.5 flex items-center justify-between gap-3 shrink-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-[11px] ks-tabular", style: { color: "var(--ks-text-muted)" }, children: [
                "Tổng số âm tiết: ",
                /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-primary)" }, children: line.syllables.length }),
                " · Nhập khoảng trắng và nhấn Enter để tách từ"
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsx(
                "button",
                {
                  type: "button",
                  onClick: () => openWordTimeline(null),
                  className: "ks-btn ks-btn-primary",
                  children: "Đóng"
                }
              )
            ] })
          ]
        }
      )
    }
  );
};
export {
  WordTimelineModal
};
