import { i as createLucideIcon, u as useStudioStore, a as useShallow, r as reactExports, j as jsxRuntimeExports, V as Circle, X, Y as DEFAULT_PAUSE_SYMBOLS, n as RotateCcw, Z as DEFAULT_RECORD_SETTINGS, _ as formatKeyBindingLabel, $ as Settings2, a0 as isModifierKeyCode } from "./index-BMfrwukX.js";
/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */
const Keyboard = createLucideIcon("Keyboard", [
  ["path", { d: "M10 8h.01", key: "1r9ogq" }],
  ["path", { d: "M12 12h.01", key: "1mp3jc" }],
  ["path", { d: "M14 8h.01", key: "1primd" }],
  ["path", { d: "M16 12h.01", key: "1l6xoz" }],
  ["path", { d: "M18 8h.01", key: "emo2bl" }],
  ["path", { d: "M6 8h.01", key: "x9i8wu" }],
  ["path", { d: "M7 16h10", key: "wp8him" }],
  ["path", { d: "M8 12h.01", key: "czm47f" }],
  ["rect", { width: "20", height: "16", x: "2", y: "4", rx: "2", key: "18n3k1" }]
]);
/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */
const Mouse = createLucideIcon("Mouse", [
  ["rect", { x: "5", y: "2", width: "14", height: "20", rx: "7", key: "11ol66" }],
  ["path", { d: "M12 6v4", key: "16clxf" }]
]);
const SHORTCUT_ROWS = [
  { action: "startPause", label: "Phát / Tạm dừng" },
  { action: "stop", label: "Dừng & Thoát ghi" },
  { action: "quickRecord", label: "Ghi nhanh (Quick Record)" },
  { action: "timingBegin", label: "Bắt đầu nhịp (Timing Begin)", allowAnyKey: true, hasMouse: true },
  { action: "timingEnd", label: "Kết thúc nhịp (Timing End)", allowKeyUp: true, hasMouse: true },
  { action: "backToWord", label: "Quay lại chữ trước", hasMouse: true },
  { action: "backToRow", label: "Quay lại câu trước", hasMouse: true }
];
const MOUSE_OPTIONS = [
  { value: "none", label: "<Không dùng>" },
  { value: "left", label: "Chuột trái" },
  { value: "right", label: "Chuột phải" },
  { value: "middle", label: "Chuột giữa" }
];
const KaramaxRecordModals = ({ onStartRecording }) => {
  const {
    isRecordSettingsOpen,
    isRecordShortcutsOpen,
    recordSettings,
    recordShortcuts,
    selectedLineIndex,
    selectedLineIndices,
    lyricsLines,
    openRecordSettings,
    openRecordShortcuts,
    updateRecordSettings,
    updateRecordShortcuts,
    applyRecordShortcutPreset
  } = useStudioStore(
    useShallow((s) => ({
      isRecordSettingsOpen: s.isRecordSettingsOpen,
      isRecordShortcutsOpen: s.isRecordShortcutsOpen,
      recordSettings: s.recordSettings,
      recordShortcuts: s.recordShortcuts,
      selectedLineIndex: s.selectedLineIndex,
      selectedLineIndices: s.selectedLineIndices,
      lyricsLines: s.lyricsLines,
      openRecordSettings: s.openRecordSettings,
      openRecordShortcuts: s.openRecordShortcuts,
      updateRecordSettings: s.updateRecordSettings,
      updateRecordShortcuts: s.updateRecordShortcuts,
      applyRecordShortcutPreset: s.applyRecordShortcutPreset
    }))
  );
  const [capturingAction, setCapturingAction] = reactExports.useState(null);
  reactExports.useEffect(() => {
    if (!capturingAction || !isRecordShortcutsOpen) return;
    const onKeyDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isModifierKeyCode(e.code)) return;
      const code = e.code === "NumpadEnter" ? "Enter" : e.code;
      updateRecordShortcuts({
        preset: "custom",
        keys: { ...recordShortcuts.keys, [capturingAction]: code }
      });
      setCapturingAction(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [capturingAction, isRecordShortcutsOpen, recordShortcuts.keys, updateRecordShortcuts]);
  reactExports.useEffect(() => {
    if (!isRecordSettingsOpen && !isRecordShortcutsOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape" && !capturingAction) {
        if (isRecordShortcutsOpen) openRecordShortcuts(false);
        else if (isRecordSettingsOpen) openRecordSettings(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isRecordSettingsOpen, isRecordShortcutsOpen, capturingAction, openRecordSettings, openRecordShortcuts]);
  if (!isRecordSettingsOpen && !isRecordShortcutsOpen) return null;
  const sortedSel = Array.from(new Set(selectedLineIndices || [])).filter((i) => i >= 0 && i < lyricsLines.length).sort((a, b) => a - b);
  const hasMultiSel = sortedSel.length >= 2;
  const activeScope = recordSettings.recordScope || (recordSettings.recordOnlyCurrentRow ? "current-row" : "continuous");
  const startRowLabel = activeScope === "selected-range" && hasMultiSel ? `Đoạn #${sortedSel[0] + 1} → #${sortedSel[sortedSel.length - 1] + 1} (${sortedSel.length} câu)` : selectedLineIndex !== null && lyricsLines[selectedLineIndex] ? `#${selectedLineIndex + 1}: "${lyricsLines[selectedLineIndex].text}"` : lyricsLines[0] ? `#1: "${lyricsLines[0].text}"` : "Chưa có lời";
  return /* @__PURE__ */ jsxRuntimeExports.jsxs(jsxRuntimeExports.Fragment, { children: [
    isRecordSettingsOpen && /* @__PURE__ */ jsxRuntimeExports.jsx(
      "div",
      {
        role: "dialog",
        "aria-modal": "true",
        className: "ks-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4",
        onMouseDown: (e) => {
          if (e.target === e.currentTarget) openRecordSettings(false);
        },
        children: /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal w-full overflow-hidden flex flex-col text-xs", style: { maxWidth: "480px" }, children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head h-9 px-3.5 flex items-center justify-between gap-2 shrink-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(Circle, { className: "w-3 h-3 shrink-0", style: { color: "var(--ks-status-err)", fill: "var(--ks-status-err)" } }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Thiết lập ghi nhịp thủ công (Karamax Record)" })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                onClick: () => openRecordSettings(false),
                className: "ks-btn ks-btn-icon ks-btn-ghost",
                title: "Đóng",
                children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-3.5 h-3.5" })
              }
            )
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "p-3.5 space-y-3", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-well px-2.5 py-1.5 rounded flex items-center justify-between gap-2 text-[11px]", style: { border: "1px solid var(--ks-border)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "shrink-0", style: { color: "var(--ks-text-muted)" }, children: "Bắt đầu từ câu:" }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "font-medium truncate", style: { color: "var(--ks-text-primary)" }, children: startRowLabel })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-panel-alt p-2.5 rounded space-y-2", style: { border: "1px solid var(--ks-border)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] font-semibold uppercase tracking-wider", style: { color: "var(--ks-text-muted)" }, children: "Chế độ ghi nhịp" }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "grid grid-cols-2 gap-2", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "label",
                  {
                    className: "flex items-start gap-2 p-2 rounded cursor-pointer",
                    style: {
                      background: recordSettings.mode === "word-by-word" ? "rgba(38, 128, 235, 0.12)" : "var(--ks-bg-well)",
                      border: recordSettings.mode === "word-by-word" ? "1px solid var(--ks-accent)" : "1px solid var(--ks-border)",
                      color: "var(--ks-text-primary)"
                    },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "radio",
                          name: "recordMode",
                          checked: recordSettings.mode === "word-by-word",
                          onChange: () => updateRecordSettings({ mode: "word-by-word" }),
                          className: "mt-0.5",
                          style: { accentColor: "var(--ks-accent)" }
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "font-semibold text-[11.5px]", children: "Từng chữ (Word by word)" }),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10px]", style: { color: "var(--ks-text-muted)" }, children: "Đánh dấu trực tiếp từng chữ / âm tiết" })
                      ] })
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "label",
                  {
                    className: "flex items-start gap-2 p-2 rounded cursor-pointer",
                    style: {
                      background: recordSettings.mode === "row-by-row" ? "rgba(38, 128, 235, 0.12)" : "var(--ks-bg-well)",
                      border: recordSettings.mode === "row-by-row" ? "1px solid var(--ks-accent)" : "1px solid var(--ks-border)",
                      color: "var(--ks-text-primary)"
                    },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "radio",
                          name: "recordMode",
                          checked: recordSettings.mode === "row-by-row",
                          onChange: () => updateRecordSettings({ mode: "row-by-row" }),
                          className: "mt-0.5",
                          style: { accentColor: "var(--ks-accent)" }
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "font-semibold text-[11.5px]", children: "Từng câu (Row by row)" }),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10px]", style: { color: "var(--ks-text-muted)" }, children: "Ghi mốc đầu/cuối câu, tự chia tỷ lệ chữ" })
                      ] })
                    ]
                  }
                )
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "pt-1 space-y-1.5", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "label",
                  {
                    className: `flex items-center gap-2 cursor-pointer ${recordSettings.mode === "row-by-row" ? "opacity-45 pointer-events-none" : ""}`,
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "checkbox",
                          checked: recordSettings.autoFill,
                          onChange: (e) => updateRecordSettings({ autoFill: e.target.checked }),
                          style: { accentColor: "var(--ks-accent)" }
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11.5px]", style: { color: "var(--ks-text-primary)" }, children: "Tự động nối kín khoảng trống giữa các chữ (Auto-fill)" })
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "div",
                  {
                    className: `pl-5 space-y-1.5 ${recordSettings.mode === "row-by-row" || !recordSettings.autoFill ? "opacity-45 pointer-events-none" : ""}`,
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-center gap-2 cursor-pointer", children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(
                          "input",
                          {
                            type: "checkbox",
                            checked: recordSettings.autoFillUsePauseSymbols,
                            onChange: (e) => updateRecordSettings({ autoFillUsePauseSymbols: e.target.checked }),
                            style: { accentColor: "var(--ks-accent)" }
                          }
                        ),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11px]", style: { color: "var(--ks-text-secondary)" }, children: "Ngắt nối tự động tại dấu ngắt nghỉ (nhả phím để nghỉ)" })
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1.5", children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(
                          "input",
                          {
                            type: "text",
                            value: recordSettings.autoFillPauseSymbols,
                            onChange: (e) => updateRecordSettings({ autoFillPauseSymbols: e.target.value }),
                            disabled: !recordSettings.autoFillUsePauseSymbols,
                            placeholder: DEFAULT_PAUSE_SYMBOLS,
                            className: "ks-input ks-mono flex-1 text-[11px]"
                          }
                        ),
                        /* @__PURE__ */ jsxRuntimeExports.jsx(
                          "button",
                          {
                            type: "button",
                            onClick: () => updateRecordSettings({ autoFillPauseSymbols: DEFAULT_PAUSE_SYMBOLS }),
                            title: "Khôi phục bộ dấu ngắt mặc định",
                            className: "ks-btn ks-btn-icon ks-btn-sm",
                            children: /* @__PURE__ */ jsxRuntimeExports.jsx(RotateCcw, { className: "w-3 h-3" })
                          }
                        )
                      ] })
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "pt-2 space-y-1.5", style: { borderTop: "1px solid var(--ks-border-subtle)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] font-semibold uppercase tracking-wider", style: { color: "var(--ks-text-muted)" }, children: "Phạm vi ghi nhịp" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-seg w-full grid grid-cols-3", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "button",
                      {
                        type: "button",
                        onClick: () => updateRecordSettings({ recordScope: "continuous", recordOnlyCurrentRow: false }),
                        className: `ks-seg-item text-center justify-center ${activeScope === "continuous" ? "is-active" : ""}`,
                        children: "Liên tục"
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "button",
                      {
                        type: "button",
                        onClick: () => updateRecordSettings({ recordScope: "current-row", recordOnlyCurrentRow: true }),
                        className: `ks-seg-item text-center justify-center ${activeScope === "current-row" ? "is-active" : ""}`,
                        children: "Chỉ 1 câu này"
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "button",
                      {
                        type: "button",
                        disabled: !hasMultiSel,
                        onClick: () => updateRecordSettings({ recordScope: "selected-range", recordOnlyCurrentRow: false }),
                        title: hasMultiSel ? `Ghi lại đoạn từ câu #${sortedSel[0] + 1} đến #${sortedSel[sortedSel.length - 1] + 1} rồi tự dừng` : "Chọn từ 2 câu trở lên trên Timeline hoặc danh sách lời để bật chế độ thu theo đoạn",
                        className: `ks-seg-item text-center justify-center disabled:opacity-40 ${activeScope === "selected-range" && hasMultiSel ? "is-active" : ""}`,
                        children: hasMultiSel ? `Đoạn (${sortedSel.length} câu)` : "Đoạn đang chọn"
                      }
                    )
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-center gap-2 cursor-pointer pt-0.5", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "input",
                      {
                        type: "checkbox",
                        checked: Boolean(recordSettings.clearTimingBeforeRecord),
                        onChange: (e) => updateRecordSettings({ clearTimingBeforeRecord: e.target.checked }),
                        style: { accentColor: "var(--ks-accent)" }
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11px]", style: { color: "var(--ks-text-secondary)" }, children: "Xóa timing cũ của đoạn trước khi thu lại (Ctrl+Z để hoàn tác)" })
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-center gap-2 cursor-pointer", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "input",
                      {
                        type: "checkbox",
                        checked: recordSettings.guardPlayheadMismatch !== false,
                        onChange: (e) => updateRecordSettings({ guardPlayheadMismatch: e.target.checked }),
                        style: { accentColor: "var(--ks-accent)" }
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11px]", style: { color: "var(--ks-text-secondary)" }, children: "Cảnh báo và chặn ghi đè khi Playhead lệch sang câu khác" })
                  ] })
                ] })
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "grid grid-cols-3 gap-2", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-panel-alt p-2 rounded space-y-1", style: { border: "1px solid var(--ks-border)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", { className: "text-[10.5px] block", style: { color: "var(--ks-text-muted)" }, children: "Lấy đà (Pre-roll, s)" }),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "input",
                  {
                    type: "number",
                    min: 0,
                    max: 3,
                    step: 0.25,
                    value: recordSettings.preRollSec ?? 1,
                    onChange: (e) => updateRecordSettings({
                      preRollSec: Math.max(0, Math.min(3, Number(e.target.value) || 0))
                    }),
                    className: "ks-input ks-mono ks-tabular w-full text-[11px]"
                  }
                )
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-panel-alt p-2 rounded space-y-1", style: { border: "1px solid var(--ks-border)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", { className: "text-[10.5px] block", style: { color: "var(--ks-text-muted)" }, children: "Tua lùi lại (ms)" }),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "input",
                  {
                    type: "number",
                    min: 0,
                    max: 3e3,
                    step: 50,
                    value: recordSettings.rollbackAdvanceMs,
                    onChange: (e) => updateRecordSettings({
                      rollbackAdvanceMs: Math.max(0, Math.min(3e3, Number(e.target.value) || 0))
                    }),
                    className: "ks-input ks-mono ks-tabular w-full text-[11px]"
                  }
                )
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-panel-alt p-2 rounded space-y-1", style: { border: "1px solid var(--ks-border)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", { className: "text-[10.5px] block", style: { color: "var(--ks-text-muted)" }, children: "Bù phản xạ (ms)" }),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "input",
                  {
                    type: "number",
                    min: -250,
                    max: 350,
                    step: 10,
                    value: recordSettings.reactionLatencyMs,
                    onChange: (e) => updateRecordSettings({
                      reactionLatencyMs: Math.max(-250, Math.min(350, Number(e.target.value) || 0)),
                      reactionLatencyCalibrated: true
                    }),
                    className: "ks-input ks-mono ks-tabular w-full text-[11px]"
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "ks-seg w-full grid grid-cols-4 pt-0.5", children: [0, 80, 130, 180].map((ms) => /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => updateRecordSettings({ reactionLatencyMs: ms, reactionLatencyCalibrated: true }),
                    className: `ks-seg-item ks-mono text-center justify-center ${recordSettings.reactionLatencyMs === ms ? "is-active" : ""}`,
                    style: { padding: "1px 2px", fontSize: "9.5px" },
                    children: ms
                  },
                  ms
                )) })
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-panel-alt p-2 rounded flex items-center justify-between gap-2", style: { border: "1px solid var(--ks-border)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11px]", style: { color: "var(--ks-text-muted)" }, children: "Màu viền khi ghi:" }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-3 text-[11px]", style: { color: "var(--ks-text-secondary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-center gap-1 cursor-pointer", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "input",
                    {
                      type: "color",
                      value: recordSettings.colors.stroke,
                      onChange: (e) => updateRecordSettings({
                        colors: { ...recordSettings.colors, stroke: e.target.value }
                      }),
                      className: "w-4 h-4 rounded border-0 bg-transparent cursor-pointer"
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Chưa ghi" })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-center gap-1 cursor-pointer", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "input",
                    {
                      type: "color",
                      value: recordSettings.colors.strokeCurrent,
                      onChange: (e) => updateRecordSettings({
                        colors: { ...recordSettings.colors, strokeCurrent: e.target.value }
                      }),
                      className: "w-4 h-4 rounded border-0 bg-transparent cursor-pointer"
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Đang gõ" })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-center gap-1 cursor-pointer", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "input",
                    {
                      type: "color",
                      value: recordSettings.colors.strokeOverlay,
                      onChange: (e) => updateRecordSettings({
                        colors: { ...recordSettings.colors, strokeOverlay: e.target.value }
                      }),
                      className: "w-4 h-4 rounded border-0 bg-transparent cursor-pointer"
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Đã ghi" })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => updateRecordSettings({ colors: DEFAULT_RECORD_SETTINGS.colors }),
                    title: "Khôi phục màu viền mặc định",
                    className: "ks-btn ks-btn-icon ks-btn-sm",
                    children: /* @__PURE__ */ jsxRuntimeExports.jsx(RotateCcw, { className: "w-3 h-3" })
                  }
                )
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between gap-2 pt-0.5", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "button",
                {
                  type: "button",
                  onClick: () => openRecordShortcuts(true),
                  className: "ks-btn ks-btn-sm",
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(Keyboard, { className: "w-3.5 h-3.5", style: { color: "var(--ks-text-secondary)" } }),
                    "Phím tắt & Chuột (Preset ",
                    recordShortcuts.preset === "custom" ? "Tùy chỉnh" : recordShortcuts.preset,
                    ")"
                  ]
                }
              ),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[10.5px]", style: { color: "var(--ks-text-muted)" }, children: [
                "Ghi nhanh: ",
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "kbd",
                  {
                    className: "ks-mono px-1.5 py-0.5 rounded",
                    style: { background: "var(--ks-bg-well)", border: "1px solid var(--ks-border)", color: "var(--ks-text-primary)" },
                    children: formatKeyBindingLabel(recordShortcuts.keys.quickRecord)
                  }
                )
              ] })
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-foot px-3.5 py-2.5 flex items-center justify-end gap-2 shrink-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                onClick: () => openRecordSettings(false),
                className: "ks-btn",
                children: "Đóng"
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                onClick: onStartRecording,
                disabled: lyricsLines.length === 0,
                className: "ks-btn ks-btn-primary disabled:opacity-40",
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(Circle, { className: "w-2.5 h-2.5", style: { fill: "currentColor" } }),
                  "Bắt đầu ghi nhịp"
                ]
              }
            )
          ] })
        ] })
      }
    ),
    isRecordShortcutsOpen && /* @__PURE__ */ jsxRuntimeExports.jsx(
      "div",
      {
        role: "dialog",
        "aria-modal": "true",
        className: "ks-modal-backdrop fixed inset-0 flex items-center justify-center p-4",
        style: { zIndex: 60 },
        onMouseDown: (e) => {
          if (e.target === e.currentTarget && !capturingAction) openRecordShortcuts(false);
        },
        children: /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal w-full overflow-hidden flex flex-col text-xs", style: { maxWidth: "540px" }, children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head h-9 px-3.5 flex items-center justify-between gap-2 shrink-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(Settings2, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-text-secondary)" } }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Phím tắt & Chuột ghi nhịp (Karamax Shortcuts)" })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                onClick: () => {
                  setCapturingAction(null);
                  openRecordShortcuts(false);
                },
                className: "ks-btn ks-btn-icon ks-btn-ghost",
                title: "Đóng",
                children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-3.5 h-3.5" })
              }
            )
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "p-3.5 space-y-3", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-panel-alt flex items-center justify-between gap-2 p-2 rounded", style: { border: "1px solid var(--ks-border)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11px] font-medium", style: { color: "var(--ks-text-secondary)" }, children: "Bộ phím mẫu (Preset):" }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-seg", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => applyRecordShortcutPreset(1),
                    className: `ks-seg-item ${recordShortcuts.preset === 1 ? "is-active" : ""}`,
                    children: "Preset 1 (Giữ & Nhả)"
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => applyRecordShortcutPreset(2),
                    className: `ks-seg-item ${recordShortcuts.preset === 2 ? "is-active" : ""}`,
                    children: "Preset 2 (Tách phím ↓)"
                  }
                )
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "ks-well text-[10.5px] rounded px-2.5 py-2 leading-relaxed", style: { border: "1px solid var(--ks-border-subtle)", color: "var(--ks-text-muted)" }, children: recordShortcuts.preset === 2 ? /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-primary)" }, children: "Preset 2:" }),
              " Nhấn ",
              /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-secondary)" }, children: "phím bất kỳ / Chuột trái" }),
              " để bắt đầu chữ tiếp theo (tự kết thúc chữ trước); nhấn ",
              /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-secondary)" }, children: "↓ / Chuột phải" }),
              " để kết thúc ngắt nghỉ cuối chữ hoặc câu."
            ] }) : /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-primary)" }, children: "Preset 1 (Tiêu chuẩn Karamax):" }),
              " Nhấn và giữ ",
              /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-secondary)" }, children: "phím bất kỳ / Chuột trái" }),
              " theo nhịp hát, ",
              /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-secondary)" }, children: "nhả phím" }),
              " để kết thúc chữ (khi bật Auto-fill sẽ tự nối liền các chữ trong câu và ngắt ở cuối câu hoặc dấu phẩy). Hỗ trợ gõ luân phiên hai tay."
            ] }) }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "rounded overflow-hidden", style: { border: "1px solid var(--ks-border)" }, children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "grid grid-cols-[1.2fr_1.2fr_0.9fr] text-[10.5px] font-semibold", style: { background: "var(--ks-bg-header)", borderBottom: "1px solid var(--ks-border)", color: "var(--ks-text-secondary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-2.5 py-1.5", children: "Chức năng" }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "px-2.5 py-1.5 flex items-center gap-1", style: { borderLeft: "1px solid var(--ks-border-subtle)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(Keyboard, { className: "w-3 h-3" }),
                  " Bàn phím"
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "px-2.5 py-1.5 flex items-center gap-1", style: { borderLeft: "1px solid var(--ks-border-subtle)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(Mouse, { className: "w-3 h-3" }),
                  " Chuột (trên Video)"
                ] })
              ] }),
              SHORTCUT_ROWS.map((row, idx) => {
                const isCap = capturingAction === row.action;
                const binding = recordShortcuts.keys[row.action];
                const mouseKey = row.action;
                return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "div",
                  {
                    className: "grid grid-cols-[1.2fr_1.2fr_0.9fr] items-center",
                    style: {
                      background: idx % 2 === 0 ? "var(--ks-bg-panel)" : "var(--ks-bg-panel-alt)",
                      borderBottom: idx < SHORTCUT_ROWS.length - 1 ? "1px solid var(--ks-border-subtle)" : "none"
                    },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-2.5 py-1.5 text-[11px]", style: { color: "var(--ks-text-primary)" }, children: row.label }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "px-2 py-1 flex items-center gap-1", style: { borderLeft: "1px solid var(--ks-border-subtle)" }, children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(
                          "button",
                          {
                            type: "button",
                            onClick: () => setCapturingAction(isCap ? null : row.action),
                            className: `ks-btn ks-btn-sm ks-mono flex-1 justify-center ${isCap ? "ks-btn-active" : ""}`,
                            children: isCap ? "[Nhấn phím...]" : formatKeyBindingLabel(binding)
                          }
                        ),
                        row.allowAnyKey && /* @__PURE__ */ jsxRuntimeExports.jsx(
                          "button",
                          {
                            type: "button",
                            onClick: () => updateRecordShortcuts({
                              preset: "custom",
                              keys: { ...recordShortcuts.keys, timingBegin: "ANY_KEY" }
                            }),
                            title: "Dùng bất kỳ phím nào (<Any Key>)",
                            className: `ks-btn ks-btn-sm ${binding === "ANY_KEY" ? "ks-btn-active" : ""}`,
                            children: "Any"
                          }
                        ),
                        row.allowKeyUp && /* @__PURE__ */ jsxRuntimeExports.jsx(
                          "button",
                          {
                            type: "button",
                            onClick: () => updateRecordShortcuts({
                              preset: "custom",
                              keys: { ...recordShortcuts.keys, timingEnd: "KEY_UP" }
                            }),
                            title: "Nhả phím để kết thúc (<Key Up>)",
                            className: `ks-btn ks-btn-sm ${binding === "KEY_UP" ? "ks-btn-active" : ""}`,
                            children: "Up"
                          }
                        )
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "px-2 py-1", style: { borderLeft: "1px solid var(--ks-border-subtle)" }, children: row.hasMouse ? /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "select",
                        {
                          value: recordShortcuts.mouse[mouseKey],
                          onChange: (e) => updateRecordShortcuts({
                            preset: "custom",
                            mouse: {
                              ...recordShortcuts.mouse,
                              [mouseKey]: e.target.value
                            }
                          }),
                          className: "ks-select w-full",
                          style: { height: "24px", fontSize: "10.5px", padding: "0 20px 0 6px" },
                          children: MOUSE_OPTIONS.map((opt) => /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: opt.value, children: opt.label }, opt.value))
                        }
                      ) : /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[10px] px-1", style: { color: "var(--ks-text-muted)" }, children: "—" }) })
                    ]
                  },
                  row.action
                );
              })
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "ks-modal-foot px-3.5 py-2.5 flex items-center justify-end gap-2 shrink-0", children: /* @__PURE__ */ jsxRuntimeExports.jsx(
            "button",
            {
              type: "button",
              onClick: () => {
                setCapturingAction(null);
                openRecordShortcuts(false);
              },
              className: "ks-btn ks-btn-primary",
              children: "Lưu & Đóng"
            }
          ) })
        ] })
      }
    )
  ] });
};
export {
  KaramaxRecordModals
};
