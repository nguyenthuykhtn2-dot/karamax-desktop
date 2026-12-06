import {
  u as useStudioStore,
  a as useShallow,
  r as reactExports,
  j as jsxRuntimeExports,
  P as Plus,
  t,
  F as FolderSearch,
  b as Play,
  c as Pause,
  L as Layers,
  C as CircleCheck,
  d as FolderOpen,
  e as CircleX,
  f as LoaderCircle,
  T as Trash2,
  A as API_BASE,
  g as cleanSongTitle,
  K as KARAOKE_PRESETS,
  I as Check,
  Q as TriangleAlert,
  R as RefreshCw,
  X,
  n as RotateCcw,
  q as FileText,
  $ as Settings2,
  v as ClipboardPaste,
  batchOrchestrator,
  Film,
  Music,
  PenLine,
  Clock,
  SlidersHorizontal,
  Square,
  Zap
} from "./index-BMfrwukX.js";

const MEDIA_EXT_RE = /\.(mp4|mkv|mov|avi|webm|flv|ts|m4v|wmv|mp3|wav|flac|m4a|aac|ogg|opus|wma)$/i;
const ACTIVE_STATUS_SET = new Set(["probing", "separating", "aligning", "export_queued", "rendering"]);
const QUEUE_GRID_COLS = "26px 32px minmax(160px, 1fr) 88px 175px 82px 150px 195px";

function formatDurationBadge(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (!s) return "";
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function getLyricBadgeInfo(job) {
  if (job.overrides?.lyricMode === "auto") {
    return { icon: "auto", label: "Tự động", tagCls: "ks-tag", title: "Tự động nhận diện lời từ âm thanh" };
  }
  if (job.overrides?.customLyricsText?.trim()) {
    return { icon: "paste", label: "Lời nhập", tagCls: "ks-tag ks-tag-accent", title: "Sử dụng văn bản lời đã nhập" };
  }
  const lyrPath = job.overrides?.lyricFilePath || job.siblingLyricPath;
  if (lyrPath) {
    const ext = (lyrPath.split(".").pop() || "txt").toLowerCase();
    return { icon: "file", label: `.${ext}`, tagCls: "ks-tag ks-tag-ok", title: lyrPath };
  }
  return { icon: "auto", label: "Tự động", tagCls: "ks-tag", title: "Tự động nhận diện lời từ âm thanh" };
}

function hasJobCustomOverrides(job) {
  const ov = job.overrides;
  if (!ov) return false;
  return Boolean(
    ov.songTitle?.trim() ||
    (ov.lyricMode && ov.lyricMode !== "inherit") ||
    ov.lyricFilePath ||
    ov.customLyricsText?.trim() ||
    ov.backgroundVideoPath ||
    ov.presetId ||
    ov.vocalGuideMode ||
    ov.outputSuffix?.trim() ||
    (ov.pitchShift !== null && ov.pitchShift !== void 0) ||
    (ov.syncOffsetMs !== null && ov.syncOffsetMs !== void 0)
  );
}

function getStatusDisplay(job) {
  if (job.status === "error") {
    return {
      dotCls: "ks-dot ks-dot-err",
      label: job.error || "Lỗi xử lý",
      textColor: "#F49DA2",
      isActive: false
    };
  }
  if (job.status === "done") {
    return {
      dotCls: "ks-dot ks-dot-ok",
      label: job.stageMessage || "Hoàn tất",
      textColor: "var(--ks-text-primary)",
      isActive: false
    };
  }
  if (job.status === "approved") {
    return {
      dotCls: "ks-dot ks-dot-ok",
      label: job.stageMessage || "Đã duyệt",
      textColor: "var(--ks-text-primary)",
      isActive: false
    };
  }
  if (job.status === "ready_to_edit") {
    return {
      dotCls: "ks-dot ks-dot-warn",
      label: job.stageMessage || "Cần duyệt",
      textColor: "var(--ks-text-secondary)",
      isActive: false
    };
  }
  if (job.status === "needs_reexport") {
    return {
      dotCls: "ks-dot ks-dot-warn",
      label: job.stageMessage || "Cần xuất lại",
      textColor: "#EEB55A",
      isActive: false
    };
  }
  if (job.status === "paused") {
    return {
      dotCls: "ks-dot ks-dot-warn",
      label: job.stageMessage || "Tạm dừng",
      textColor: "var(--ks-text-secondary)",
      isActive: false
    };
  }
  if (ACTIVE_STATUS_SET.has(job.status)) {
    const pct = job.progress > 0 ? `${Math.round(job.progress)}% · ` : "";
    const fallback =
      job.status === "probing"
        ? "Đọc tệp nguồn"
        : job.status === "separating"
          ? "Tách nhạc nền"
          : job.status === "aligning"
            ? "Khớp phụ đề"
            : job.status === "export_queued"
              ? "Chờ kết xuất"
              : "Đang xuất MP4";
    return {
      dotCls: "ks-dot ks-dot-active",
      label: `${pct}${job.stageMessage || fallback}`,
      textColor: "var(--ks-accent-bright)",
      isActive: true
    };
  }
  return {
    dotCls: "ks-dot",
    label: job.stageMessage || "Chờ xử lý",
    textColor: "var(--ks-text-muted)",
    isActive: false
  };
}

const DisclosureArrow = ({ open }) => /* @__PURE__ */ jsxRuntimeExports.jsx(
  "svg",
  {
    width: "9",
    height: "9",
    viewBox: "0 0 10 10",
    fill: "none",
    style: {
      transform: open ? "rotate(90deg)" : "rotate(0deg)",
      transition: "transform 100ms ease",
      flexShrink: 0,
      color: "var(--ks-text-secondary)"
    },
    children: /* @__PURE__ */ jsxRuntimeExports.jsx("path", {
      d: "M3 1.75L7.25 5L3 8.25V1.75Z",
      fill: "currentColor"
    })
  }
);

const BatchJobOverrideModal = ({ job, onClose }) => {
  const [songTitle, setSongTitle] = reactExports.useState(job.overrides?.songTitle || "");
  const [lyricMode, setLyricMode] = reactExports.useState(job.overrides?.lyricMode || "inherit");
  const [lyricFilePath, setLyricFilePath] = reactExports.useState(job.overrides?.lyricFilePath || "");
  const [customLyricsText, setCustomLyricsText] = reactExports.useState(job.overrides?.customLyricsText || "");
  const [lyricFileNote, setLyricFileNote] = reactExports.useState("");
  const [backgroundVideoPath, setBackgroundVideoPath] = reactExports.useState(job.overrides?.backgroundVideoPath || "");
  const [presetId, setPresetId] = reactExports.useState(job.overrides?.presetId || "");
  const [pitchShift, setPitchShift] = reactExports.useState(
    job.overrides?.pitchShift !== null && job.overrides?.pitchShift !== void 0 ? String(job.overrides.pitchShift) : ""
  );
  const [vocalGuideMode, setVocalGuideMode] = reactExports.useState(job.overrides?.vocalGuideMode || "");
  const [syncOffsetMs, setSyncOffsetMs] = reactExports.useState(
    job.overrides?.syncOffsetMs !== null && job.overrides?.syncOffsetMs !== void 0 ? String(job.overrides.syncOffsetMs) : ""
  );
  const [outputSuffix, setOutputSuffix] = reactExports.useState(job.overrides?.outputSuffix || "");

  const handlePickLyricFile = async () => {
    const fp = await window.electronAPI?.openSubtitleDialog();
    if (!fp) return;
    setLyricFilePath(fp);
    setLyricFileNote("Đang đọc tệp lời...");
    try {
      const res = await fetch(`${API_BASE}/api/batch/read-lyric-file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: fp })
      });
      const data = await res.json();
      if (res.ok && data?.ok) {
        if (data.hasTiming && Array.isArray(data.lines) && data.lines.length > 0) {
          setLyricFileNote(`Tệp có mốc thời gian (${data.lines.length} câu, định dạng .${data.ext}) — nạp trực tiếp mốc nhịp.`);
          if (lyricMode === "inherit" || lyricMode === "auto") {
            setLyricMode("imported");
          }
          setCustomLyricsText("");
        } else {
          setLyricFileNote(`Tệp văn bản thô (.${data.ext}) — khớp phụ đề CTC ±20ms theo lời chuẩn.`);
          if (data.rawText) {
            setCustomLyricsText(data.rawText);
          }
          if (lyricMode === "inherit" || lyricMode === "auto") {
            setLyricMode("custom");
          }
        }
      } else {
        setLyricFileNote(data?.error || "Không đọc được tệp lời.");
      }
    } catch {
      setLyricFileNote("Lỗi kết nối khi đọc tệp lời.");
    }
  };

  const handlePickBgVideo = async () => {
    const fp = await window.electronAPI?.openVideoDialog();
    if (fp) setBackgroundVideoPath(fp);
  };

  const handleSave = () => {
    const parsedPitch = pitchShift.trim() === "" ? null : Number(pitchShift);
    const parsedOffset = syncOffsetMs.trim() === "" ? null : Number(syncOffsetMs);
    batchOrchestrator.updateJobOverrides(job.id, {
      songTitle: songTitle.trim(),
      lyricMode,
      lyricFilePath: lyricFilePath.trim() || null,
      customLyricsText,
      backgroundVideoPath: backgroundVideoPath.trim() || null,
      presetId: presetId || null,
      pitchShift: parsedPitch !== null && Number.isFinite(parsedPitch) ? parsedPitch : null,
      vocalGuideMode: vocalGuideMode || null,
      syncOffsetMs: parsedOffset !== null && Number.isFinite(parsedOffset) ? parsedOffset : null,
      outputSuffix: outputSuffix.trim()
    });
    batchOrchestrator.schedulePersistState(100);
    onClose();
  };

  const labelStyle = {
    color: "var(--ks-text-secondary)",
    fontSize: "11px",
    fontWeight: 500,
    userSelect: "none"
  };

  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      "aria-modal": "true",
      role: "dialog",
      className: "ks-modal-backdrop",
      onClick: onClose,
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "div",
        {
          className: "ks-modal",
          style: { width: "100%", maxWidth: "600px", maxHeight: "88vh" },
          onClick: (e) => e.stopPropagation(),
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
              className: "ks-modal-head",
              children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                  className: "min-w-0 flex items-center",
                  style: { gap: "8px" },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(Settings2, {
                      className: "w-3.5 h-3.5 shrink-0",
                      style: { color: "var(--ks-text-secondary)" }
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                      className: "min-w-0",
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                          style: { fontSize: "12px", fontWeight: 600, color: "var(--ks-text-primary)" },
                          children: "Thiết lập riêng mục hàng đợi"
                        }),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                          className: "truncate ks-mono",
                          style: { fontSize: "10.5px", color: "var(--ks-text-muted)", marginTop: "1px" },
                          title: job.filePath,
                          children: job.fileName
                        })
                      ]
                    })
                  ]
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                  type: "button",
                  onClick: onClose,
                  className: "ks-btn ks-btn-icon ks-btn-ghost",
                  title: "Đóng",
                  children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-3.5 h-3.5" })
                })
              ]
            }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
              className: "overflow-y-auto",
              style: {
                padding: "12px 14px",
                display: "grid",
                gridTemplateColumns: "156px minmax(0, 1fr)",
                rowGap: "8px",
                columnGap: "10px",
                alignItems: "center",
                fontSize: "11px"
              },
              children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Tên bài hát:"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                  type: "text",
                  value: songTitle,
                  onChange: (e) => setSongTitle(e.target.value),
                  placeholder: cleanSongTitle(job.fileName),
                  className: "ks-input w-full"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Hậu tố tệp xuất:"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                  type: "text",
                  value: outputSuffix,
                  onChange: (e) => setOutputSuffix(e.target.value),
                  placeholder: "Kế thừa thiết lập chung (vd: _Karaoke)",
                  className: "ks-input w-full"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                  style: {
                    gridColumn: "1 / -1",
                    borderTop: "1px solid var(--ks-border-subtle)",
                    margin: "2px 0"
                  }
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Chế độ nguồn lời:"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("select", {
                  value: lyricMode,
                  onChange: (e) => setLyricMode(e.target.value),
                  className: "ks-select w-full",
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "inherit", children: "Tự động theo lời nhập / tệp đi kèm" }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "custom", children: "Khớp nhịp theo lời nhập / tệp thô" }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "imported", children: "Nạp mốc thời gian từ tệp (.lrc/.srt/.ass/.kmx)" }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "auto", children: "Bỏ qua tệp kèm — Tự động nhận diện" })
                  ]
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Tệp lời phụ đề:"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                  className: "flex items-center min-w-0",
                  style: { gap: "5px" },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                      type: "text",
                      readOnly: true,
                      value: lyricFilePath,
                      placeholder: "Chưa chọn tệp (.txt / .lrc / .srt / .ass / .kmx)",
                      className: "ks-input flex-1 min-w-0 truncate"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                      type: "button",
                      onClick: handlePickLyricFile,
                      className: "ks-btn shrink-0",
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(FileText, { className: "w-3 h-3" }),
                        "Chọn tệp..."
                      ]
                    }),
                    lyricFilePath && /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                      type: "button",
                      onClick: () => {
                        setLyricFilePath("");
                        setLyricFileNote("");
                      },
                      className: "ks-btn ks-btn-icon shrink-0",
                      title: "Gỡ tệp lời",
                      children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-3 h-3" })
                    })
                  ]
                }),
                lyricFileNote && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                  style: {
                    gridColumn: "2 / 3",
                    fontSize: "10.5px",
                    color: "var(--ks-accent-bright)",
                    lineHeight: 1.35
                  },
                  children: lyricFileNote
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: { ...labelStyle, alignSelf: "start", paddingTop: "5px" },
                  children: "Lời bài hát chuẩn:"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("textarea", {
                  rows: 4,
                  value: customLyricsText,
                  onChange: (e) => setCustomLyricsText(e.target.value),
                  placeholder: "Nhập lời bài hát từng dòng (hỗ trợ tiền tố Nam: / Nữ: / Song ca: ở đầu dòng)...",
                  className: "ks-textarea w-full"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                  style: {
                    gridColumn: "1 / -1",
                    borderTop: "1px solid var(--ks-border-subtle)",
                    margin: "2px 0"
                  }
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Video nền riêng:"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                  className: "flex items-center min-w-0",
                  style: { gap: "5px" },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                      type: "text",
                      readOnly: true,
                      value: backgroundVideoPath,
                      placeholder: "Mặc định theo video gốc hoặc kho video nền",
                      className: "ks-input flex-1 min-w-0 truncate"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                      type: "button",
                      onClick: handlePickBgVideo,
                      className: "ks-btn shrink-0",
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(Film, { className: "w-3 h-3" }),
                        "Chọn video..."
                      ]
                    }),
                    backgroundVideoPath && /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                      type: "button",
                      onClick: () => setBackgroundVideoPath(""),
                      className: "ks-btn ks-btn-icon shrink-0",
                      title: "Gỡ video nền riêng",
                      children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-3 h-3" })
                    })
                  ]
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Mẫu hiển thị (Preset):"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("select", {
                  value: presetId,
                  onChange: (e) => setPresetId(e.target.value),
                  className: "ks-select w-full",
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "", children: "Kế thừa Studio / Mẫu mặc định" }),
                    KARAOKE_PRESETS.map((p) => /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: p.id, children: p.name }, p.id))
                  ]
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Chế độ giọng dẫn:"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("select", {
                  value: vocalGuideMode,
                  onChange: (e) => setVocalGuideMode(e.target.value),
                  className: "ks-select w-full",
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "", children: "Kế thừa thiết lập chung" }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "pure-beat", children: "Nhạc nền thuần (100% Beat)" }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "soft-guide", children: "Giọng dẫn nhẹ (-10 dB)" }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "full-guide", children: "Giữ nguyên Vocal + Beat" })
                  ]
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("label", {
                  style: labelStyle,
                  children: "Đổi tông (-6..+6):"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                  style: {
                    display: "grid",
                    gridTemplateColumns: "1fr auto 1fr",
                    columnGap: "8px",
                    alignItems: "center"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                      type: "number",
                      min: -6,
                      max: 6,
                      step: 1,
                      value: pitchShift,
                      onChange: (e) => setPitchShift(e.target.value),
                      placeholder: "Theo thiết lập chung",
                      className: "ks-input ks-mono w-full"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                      style: labelStyle,
                      children: "Bù trễ (ms):"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                      type: "number",
                      min: -2000,
                      max: 2000,
                      step: 10,
                      value: syncOffsetMs,
                      onChange: (e) => setSyncOffsetMs(e.target.value),
                      placeholder: "0 ms",
                      className: "ks-input ks-mono w-full"
                    })
                  ]
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                  className: "ks-well",
                  style: {
                    gridColumn: "1 / -1",
                    marginTop: "2px",
                    padding: "6px 8px",
                    border: "1px solid var(--ks-border-subtle)",
                    borderRadius: "3px",
                    fontSize: "10.5px",
                    color: "var(--ks-text-secondary)",
                    lineHeight: 1.4
                  },
                  children: "Lưu ý: Nếu mục này đã xử lý trước đó, hãy dùng chức năng Khớp lại phụ đề hoặc Mở trong Studio để áp dụng thay đổi mà không cần tách lại nhạc nền."
                })
              ]
            }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
              className: "ks-modal-foot",
              children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                  type: "button",
                  onClick: onClose,
                  className: "ks-btn",
                  children: "Hủy"
                }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                  type: "button",
                  onClick: handleSave,
                  className: "ks-btn ks-btn-primary",
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(Check, { className: "w-3.5 h-3.5" }),
                    "Lưu thiết lập"
                  ]
                })
              ]
            })
          ]
        }
      )
    }
  );
};

const BatchAutoPilotView = () => {
  const {
    language,
    batchQueue,
    batchConfig,
    isBatchRunning,
    isBatchExporting,
    editingBatchJobId,
    hardwareProfile,
    exportDir,
    whisperModel,
    ctcEngine,
    vocalEngine,
    enableDryVocal,
    useGeminiAudio,
    geminiMode,
    useElevenLabsScribe,
    defaultTemplate,
    updateBatchConfig,
    toggleBatchJobSelected,
    selectAllBatchJobs,
    setExportDir
  } = useStudioStore(
    useShallow((s) => ({
      language: s.language,
      batchQueue: s.batchQueue,
      batchConfig: s.batchConfig,
      isBatchRunning: s.isBatchRunning,
      isBatchExporting: s.isBatchExporting,
      editingBatchJobId: s.editingBatchJobId,
      hardwareProfile: s.hardwareProfile,
      exportDir: s.exportDir,
      whisperModel: s.whisperModel,
      ctcEngine: s.ctcEngine,
      vocalEngine: s.vocalEngine,
      enableDryVocal: s.enableDryVocal,
      useGeminiAudio: s.useGeminiAudio,
      geminiMode: s.geminiMode,
      useElevenLabsScribe: s.useElevenLabsScribe,
      defaultTemplate: s.defaultTemplate,
      updateBatchConfig: s.updateBatchConfig,
      toggleBatchJobSelected: s.toggleBatchJobSelected,
      selectAllBatchJobs: s.selectAllBatchJobs,
      setExportDir: s.setExportDir
    }))
  );

  const [statusFilter, setStatusFilter] = reactExports.useState("all");
  const [isDragOver, setIsDragOver] = reactExports.useState(false);
  const [overrideModalJobId, setOverrideModalJobId] = reactExports.useState(null);
  const [openGroups, setOpenGroups] = reactExports.useState({
    control: true,
    pipeline: true,
    audio: true,
    output: true
  });

  const toggleGroup = (key) => {
    setOpenGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleUpdateConfig = (patch) => {
    updateBatchConfig(patch);
    batchOrchestrator.schedulePersistState(200);
  };

  const handleAddFiles = async () => {
    const paths = await window.electronAPI?.openMultipleVideosDialog();
    if (!paths || paths.length === 0) return;
    await batchOrchestrator.addFilesFromPaths(paths);
  };

  const handleScanFolder = async () => {
    const res = await window.electronAPI?.scanVideoFolder();
    if (res && !res.canceled && Array.isArray(res.files) && res.files.length > 0) {
      batchOrchestrator.addScannedFiles(res.files);
    }
  };

  const handlePickBgPool = async () => {
    const res = await window.electronAPI?.openVideoPoolFilesOrFolder();
    if (res && !res.canceled && res.files.length > 0) {
      handleUpdateConfig({
        replacementFolderPath: res.folderPath || "",
        replacementPoolFiles: res.files,
        backgroundMode: batchConfig.backgroundMode === "keep-original" ? "pool-sequential" : batchConfig.backgroundMode
      });
    }
  };

  const handlePickExportDir = async () => {
    const folder = await window.electronAPI?.openFolderDialog();
    if (folder) setExportDir(folder);
  };

  const handleDropFiles = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;
    const paths = [];
    for (const f of files) {
      const p = window.electronAPI?.getPathForFile ? window.electronAPI.getPathForFile(f) : f.path || "";
      if (p && MEDIA_EXT_RE.test(p)) paths.push(p);
    }
    if (paths.length > 0) {
      await batchOrchestrator.addFilesFromPaths(paths);
    }
  };

  const filterCounts = reactExports.useMemo(() => {
    const counts = {
      all: batchQueue.length,
      queued: 0,
      active: 0,
      review: 0,
      approved: 0,
      needs_reexport: 0,
      done: 0,
      error: 0
    };
    for (const j of batchQueue) {
      if (j.status === "queued" || j.status === "paused") counts.queued++;
      else if (ACTIVE_STATUS_SET.has(j.status)) counts.active++;
      else if (j.status === "ready_to_edit") counts.review++;
      else if (j.status === "approved") counts.approved++;
      else if (j.status === "needs_reexport") counts.needs_reexport++;
      else if (j.status === "done") counts.done++;
      else if (j.status === "error") counts.error++;
    }
    return counts;
  }, [batchQueue]);

  const filteredQueue = reactExports.useMemo(() => {
    if (statusFilter === "all") return batchQueue;
    if (statusFilter === "queued") return batchQueue.filter((j) => j.status === "queued" || j.status === "paused");
    if (statusFilter === "active") return batchQueue.filter((j) => ACTIVE_STATUS_SET.has(j.status));
    if (statusFilter === "review") return batchQueue.filter((j) => j.status === "ready_to_edit");
    if (statusFilter === "approved") return batchQueue.filter((j) => j.status === "approved");
    if (statusFilter === "needs_reexport") return batchQueue.filter((j) => j.status === "needs_reexport");
    if (statusFilter === "done") return batchQueue.filter((j) => j.status === "done");
    if (statusFilter === "error") return batchQueue.filter((j) => j.status === "error");
    return batchQueue;
  }, [batchQueue, statusFilter]);

  const filteredIds = filteredQueue.map((j) => j.id);
  const selectedJobs = batchQueue.filter((j) => j.selected !== false);
  const selectedIds = selectedJobs.map((j) => j.id);
  const allFilteredSelected = filteredQueue.length > 0 && filteredQueue.every((j) => j.selected !== false);

  const prepPendingCount = batchQueue.filter((j) => ["queued", "error", "paused"].includes(j.status)).length;
  const exportReadyCount = batchQueue.filter(
    (j) => ["approved", "needs_reexport", "ready_to_edit"].includes(j.status) && j.selected !== false && j.completedStages?.probe && !j.tempCleaned
  ).length;
  const cleanableDoneCount = batchQueue.filter((j) => j.status === "done" && !j.tempCleaned).length;
  const overrideModalJob = overrideModalJobId ? batchQueue.find((j) => j.id === overrideModalJobId) || null : null;

  const filterTabs = [
    { key: "all", label: "Tất cả", count: filterCounts.all },
    { key: "queued", label: "Chờ xử lý", count: filterCounts.queued },
    { key: "active", label: "Đang xử lý", count: filterCounts.active },
    { key: "review", label: "Cần duyệt", count: filterCounts.review },
    { key: "approved", label: "Đã duyệt", count: filterCounts.approved },
    { key: "needs_reexport", label: "Cần xuất lại", count: filterCounts.needs_reexport },
    { key: "done", label: "Hoàn tất", count: filterCounts.done },
    { key: "error", label: "Lỗi", count: filterCounts.error }
  ];

  const aiEngineSummary = [
    vocalEngine === "mdx" ? "MDX-NET" : "Mel-Band RoFormer",
    enableDryVocal ? "Dry-Vocal" : null,
    useElevenLabsScribe ? "ElevenLabs Scribe" : useGeminiAudio ? `Gemini (${geminiMode})` : `Whisper ${whisperModel}`,
    `CTC ${ctcEngine === "mms_fa" ? "MMS_FA" : "Wav2Vec2-VN"} ±20ms`
  ].filter(Boolean).join(" · ");

  void t;
  void language;
  void CircleCheck;
  void CircleX;
  void Clock;

  return /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
    className: "flex-1 min-h-0 flex overflow-hidden",
    style: { backgroundColor: "var(--ks-gutter)", gap: "2px" },
    children: [
      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
        onDragOver: (e) => {
          e.preventDefault();
          if (!isDragOver) setIsDragOver(true);
        },
        onDragLeave: (e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setIsDragOver(false);
        },
        onDrop: (e) => void handleDropFiles(e),
        className: "flex-1 min-w-0 flex flex-col ks-panel overflow-hidden",
        style: isDragOver ? { outline: "2px solid var(--ks-accent-bright)", outlineOffset: "-2px" } : void 0,
        children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
            className: "ks-toolbar flex items-center justify-between shrink-0",
            style: { height: "34px", padding: "0 10px", gap: "8px" },
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "flex items-center min-w-0",
                style: { gap: "8px" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(Layers, {
                    className: "w-3.5 h-3.5 shrink-0",
                    style: { color: "var(--ks-text-secondary)" }
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("h2", {
                    style: { fontSize: "12px", fontWeight: 600, color: "var(--ks-text-primary)", whiteSpace: "nowrap" },
                    children: "Hàng đợi xử lý"
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                    className: "ks-tag ks-mono",
                    children: [batchQueue.length, " mục"]
                  }),
                  (isBatchRunning || isBatchExporting) && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                    className: "ks-tag ks-tag-accent",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-dot ks-dot-active" }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { className: "w-3 h-3 animate-spin" }),
                      isBatchExporting ? "Đang xuất hàng loạt" : "Đang chuẩn bị nền"
                    ]
                  })
                ]
              }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "flex items-center shrink-0",
                style: { gap: "5px" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    onClick: () => void handleAddFiles(),
                    className: "ks-btn",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(Plus, { className: "w-3.5 h-3.5" }),
                      "Thêm tệp"
                    ]
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    onClick: () => void handleScanFolder(),
                    className: "ks-btn",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(FolderSearch, { className: "w-3.5 h-3.5" }),
                      "Quét thư mục"
                    ]
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "ks-divider-v" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    disabled: cleanableDoneCount === 0,
                    onClick: () => void batchOrchestrator.cleanupCompletedTemps(),
                    title: "Xóa các tệp trung gian (Beat/Vocal) của mục đã xuất xong để giải phóng dung lượng",
                    className: "ks-btn",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(Trash2, { className: "w-3 h-3" }),
                      "Dọn tệp tạm",
                      cleanableDoneCount > 0 ? ` (${cleanableDoneCount})` : ""
                    ]
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    disabled: filterCounts.done === 0,
                    onClick: () => void batchOrchestrator.clearCompletedJobs(),
                    title: "Gỡ các mục đã hoàn tất khỏi danh sách hàng đợi",
                    className: "ks-btn",
                    children: [
                      "Xóa mục hoàn tất",
                      filterCounts.done > 0 ? ` (${filterCounts.done})` : ""
                    ]
                  })
                ]
              })
            ]
          }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
            className: "ks-tabs shrink-0",
            style: { overflowX: "auto" },
            children: filterTabs.map((tab) => {
              const active = statusFilter === tab.key;
              return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "button",
                {
                  type: "button",
                  onClick: () => setStatusFilter(tab.key),
                  className: `ks-tab ${active ? "is-active" : ""}`,
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: tab.label }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                      className: "ks-mono",
                      style: {
                        fontSize: "10px",
                        color: active ? "var(--ks-accent-bright)" : "var(--ks-text-muted)"
                      },
                      children: tab.count
                    })
                  ]
                },
                tab.key
              );
            })
          }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
            className: "ks-panel-alt flex items-center justify-between shrink-0",
            style: {
              height: "28px",
              padding: "0 10px",
              borderBottom: "1px solid var(--ks-border)",
              fontSize: "11px",
              gap: "8px"
            },
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("label", {
                className: "flex items-center cursor-pointer select-none",
                style: { gap: "6px", color: "var(--ks-text-secondary)" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                    type: "checkbox",
                    checked: allFilteredSelected,
                    disabled: filteredQueue.length === 0,
                    onChange: (e) => selectAllBatchJobs(e.target.checked, filteredIds)
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Chọn bộ lọc" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-divider-v" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                    className: "ks-tabular",
                    children: [
                      "Đã chọn ",
                      /* @__PURE__ */ jsxRuntimeExports.jsx("strong", {
                        className: "ks-mono",
                        style: { color: "var(--ks-text-primary)", fontWeight: 600 },
                        children: selectedIds.length
                      }),
                      " / ",
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono", children: batchQueue.length }),
                      " mục"
                    ]
                  })
                ]
              }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "flex items-center",
                style: { gap: "4px" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    disabled: selectedIds.length === 0,
                    onClick: () => void batchOrchestrator.applyBulkStyleFromStudio(selectedIds),
                    title: "Ghi đè kiểu chữ, màu sắc và hiệu ứng đang dùng ở Studio vào các mục đã chọn",
                    className: "ks-btn ks-btn-sm",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(SlidersHorizontal, { className: "w-3 h-3" }),
                      "Áp dụng kiểu Studio"
                    ]
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    disabled: selectedIds.length === 0 || isBatchRunning,
                    onClick: () => void batchOrchestrator.startPrep(selectedIds, { forceAlign: true, autoChainExport: false }),
                    title: "Chạy lại riêng bước khớp phụ đề cho các mục đã chọn (giữ nguyên nhạc nền đã tách)",
                    className: "ks-btn ks-btn-sm",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(RefreshCw, { className: "w-3 h-3" }),
                      "Khớp lại phụ đề"
                    ]
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    disabled: selectedIds.length === 0,
                    onClick: () => {
                      for (const id of selectedIds) {
                        batchOrchestrator.approveJob(id, true);
                      }
                      batchOrchestrator.schedulePersistState(100);
                    },
                    className: "ks-btn ks-btn-sm",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(Check, { className: "w-3 h-3" }),
                      "Duyệt hàng loạt"
                    ]
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    disabled: selectedIds.length === 0,
                    onClick: () => batchOrchestrator.startExport(selectedIds),
                    className: "ks-btn ks-btn-sm ks-btn-active",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(Film, { className: "w-3 h-3" }),
                      "Xuất hàng loạt"
                    ]
                  })
                ]
              })
            ]
          }),
          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
            className: "flex-1 min-h-0 ks-well",
            style: { overflow: "auto" },
            children: /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
              style: { minWidth: "908px", minHeight: "100%", display: "flex", flexDirection: "column" },
              children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                  className: "ks-grid-head",
                  style: {
                    display: "grid",
                    gridTemplateColumns: QUEUE_GRID_COLS,
                    alignItems: "center",
                    height: "25px",
                    position: "sticky",
                    top: 0,
                    zIndex: 10
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      className: "flex items-center justify-center",
                      children: /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                        type: "checkbox",
                        checked: allFilteredSelected,
                        disabled: filteredQueue.length === 0,
                        onChange: (e) => selectAllBatchJobs(e.target.checked, filteredIds),
                        title: "Chọn tất cả trong bộ lọc hiện tại"
                      })
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      className: "ks-mono",
                      style: { textAlign: "right", paddingRight: "6px" },
                      children: "#"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { padding: "0 8px" },
                      children: "Tên mục & Tệp nguồn"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { padding: "0 6px" },
                      children: "Nguồn lời"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { padding: "0 6px" },
                      children: "Nhạc nền · Phụ đề · Xuất"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { padding: "0 6px" },
                      children: "Độ khớp"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { padding: "0 6px" },
                      children: "Trạng thái"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { padding: "0 6px", textAlign: "right" },
                      children: "Thao tác"
                    })
                  ]
                }),
                batchQueue.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                  className: "flex-1 flex flex-col items-center justify-center select-none",
                  style: { padding: "40px 24px", gap: "8px", color: "var(--ks-text-secondary)" },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(Layers, {
                      className: "w-6 h-6",
                      style: { color: "var(--ks-text-muted)" }
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { fontSize: "12px", fontWeight: 600, color: "var(--ks-text-primary)" },
                      children: "Hàng đợi trống — Kéo thả tệp Video / Âm thanh vào đây"
                    }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                      style: { fontSize: "11px", color: "var(--ks-text-muted)", maxWidth: "460px", textAlign: "center", lineHeight: 1.45 },
                      children: "Sử dụng nút Thêm tệp hoặc Quét thư mục trên thanh công cụ. Hệ thống tự động nhận tệp lời đi kèm (.txt, .lrc, .srt, .ass, .kmx) cùng tên."
                    })
                  ]
                }) : filteredQueue.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                  className: "flex-1 flex items-center justify-center select-none",
                  style: { padding: "36px 16px", fontSize: "11px", color: "var(--ks-text-muted)" },
                  children: "Không có mục nào khớp với bộ lọc hiện tại."
                }) : /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                  children: filteredQueue.map((job) => {
                    const globalIdx = batchQueue.findIndex((x) => x.id === job.id);
                    const isActiveJob = ACTIVE_STATUS_SET.has(job.status);
                    const isPrepActive = job.status === "probing" || job.status === "separating" || job.status === "aligning";
                    const isEditingHere = editingBatchJobId === job.id;
                    const lyricBadge = getLyricBadgeInfo(job);
                    const songTitle = (job.overrides?.songTitle || "").trim() || cleanSongTitle(job.fileName);
                    const audit = job.qualityAudit;
                    const auditTagCls = !audit
                      ? ""
                      : audit.level === "good"
                        ? "ks-tag ks-tag-ok ks-mono"
                        : audit.level === "warn"
                          ? "ks-tag ks-tag-warn ks-mono"
                          : "ks-tag ks-tag-err ks-mono";
                    const canOpenStudio = !isPrepActive && !job.tempCleaned;
                    const canExportOne = !isActiveJob && Boolean(job.completedStages?.probe) && !job.tempCleaned;
                    const canToggleApprove = job.status === "ready_to_edit" || job.status === "approved";
                    const hasOverrides = hasJobCustomOverrides(job);
                    const statusInfo = getStatusDisplay(job);
                    const durationStr = formatDurationBadge(job.duration);
                    const showProgressBar =
                      job.progress > 0 &&
                      job.status !== "done" &&
                      job.status !== "ready_to_edit" &&
                      job.status !== "approved";

                    const sepTagCls = job.completedStages?.separate
                      ? "ks-tag ks-tag-ok"
                      : job.status === "separating"
                        ? "ks-tag ks-tag-accent"
                        : "ks-tag";
                    const subTagCls = job.completedStages?.align
                      ? "ks-tag ks-tag-ok"
                      : job.status === "aligning"
                        ? "ks-tag ks-tag-accent"
                        : "ks-tag";
                    const outTagCls =
                      job.status === "done" || job.status === "approved"
                        ? "ks-tag ks-tag-ok"
                        : job.status === "needs_reexport"
                          ? "ks-tag ks-tag-warn"
                          : job.status === "rendering" || job.status === "export_queued"
                            ? "ks-tag ks-tag-accent"
                            : "ks-tag";

                    return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "div",
                      {
                        className: `ks-grid-row ${isEditingHere ? "is-selected is-playing" : ""}`,
                        style: {
                          display: "grid",
                          gridTemplateColumns: QUEUE_GRID_COLS,
                          alignItems: "center",
                          minHeight: "36px",
                          padding: "4px 0"
                        },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                            className: "flex items-center justify-center",
                            children: /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                              type: "checkbox",
                              checked: job.selected !== false,
                              onChange: () => toggleBatchJobSelected(job.id)
                            })
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                            className: "ks-mono",
                            style: {
                              textAlign: "right",
                              paddingRight: "6px",
                              fontSize: "10.5px",
                              color: "var(--ks-text-muted)"
                            },
                            children: String(globalIdx + 1).padStart(2, "0")
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "min-w-0 flex items-center",
                            style: { padding: "0 8px", gap: "6px" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                                className: "ks-tag ks-mono shrink-0",
                                title: job.isAudioOnly ? "Tệp âm thanh" : "Tệp video",
                                children: [
                                  job.isAudioOnly
                                    ? /* @__PURE__ */ jsxRuntimeExports.jsx(Music, { className: "w-2.5 h-2.5" })
                                    : /* @__PURE__ */ jsxRuntimeExports.jsx(Film, { className: "w-2.5 h-2.5" }),
                                  job.isAudioOnly ? "AUD" : "VID"
                                ]
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                className: "truncate",
                                style: {
                                  fontWeight: 500,
                                  color: "var(--ks-text-primary)",
                                  fontSize: "11px"
                                },
                                title: `${job.fileName}\n${job.filePath}`,
                                children: songTitle
                              }),
                              durationStr && /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                className: "ks-mono shrink-0",
                                style: { fontSize: "10px", color: "var(--ks-text-muted)" },
                                children: durationStr
                              }),
                              isEditingHere && /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                className: "ks-tag ks-tag-accent shrink-0",
                                children: "Studio"
                              }),
                              job.tempCleaned && /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                className: "ks-tag shrink-0",
                                title: "Đã dọn tệp tạm của mục này",
                                children: "Đã dọn tạm"
                              })
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                            className: "min-w-0 flex items-center",
                            style: { padding: "0 6px" },
                            children: /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                              className: `${lyricBadge.tagCls} truncate`,
                              style: { maxWidth: "100%" },
                              title: lyricBadge.title || "",
                              children: [
                                lyricBadge.icon === "paste"
                                  ? /* @__PURE__ */ jsxRuntimeExports.jsx(ClipboardPaste, { className: "w-2.5 h-2.5 shrink-0" })
                                  : lyricBadge.icon === "file"
                                    ? /* @__PURE__ */ jsxRuntimeExports.jsx(FileText, { className: "w-2.5 h-2.5 shrink-0" })
                                    : null,
                                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "truncate", children: lyricBadge.label })
                              ]
                            })
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "min-w-0 flex flex-col justify-center",
                            style: { padding: "0 6px", gap: "3px" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                                style: { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "3px" },
                                children: [
                                  /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                                    className: sepTagCls,
                                    style: {
                                      justifyContent: "center",
                                      padding: "0 3px",
                                      opacity: !batchConfig.autoSeparateBeat && !job.completedStages?.separate ? 0.5 : 1
                                    },
                                    title: job.completedStages?.separate
                                      ? "Nhạc nền: Đã tách xong"
                                      : job.status === "separating"
                                        ? "Nhạc nền: Đang tách"
                                        : !batchConfig.autoSeparateBeat
                                          ? "Nhạc nền: Bỏ qua"
                                          : "Nhạc nền: Chờ xử lý",
                                    children: [
                                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                        className: `ks-dot ${job.completedStages?.separate ? "ks-dot-ok" : job.status === "separating" ? "ks-dot-active" : ""}`
                                      }),
                                      "Nhạc"
                                    ]
                                  }),
                                  /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                                    className: subTagCls,
                                    style: { justifyContent: "center", padding: "0 3px" },
                                    title: job.completedStages?.align
                                      ? "Phụ đề: Đã khớp xong"
                                      : job.status === "aligning"
                                        ? "Phụ đề: Đang khớp nhịp"
                                        : "Phụ đề: Chờ xử lý",
                                    children: [
                                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                        className: `ks-dot ${job.completedStages?.align ? "ks-dot-ok" : job.status === "aligning" ? "ks-dot-active" : ""}`
                                      }),
                                      "Phụ đề"
                                    ]
                                  }),
                                  /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                                    className: outTagCls,
                                    style: { justifyContent: "center", padding: "0 3px" },
                                    title: job.status === "done"
                                      ? "Xuất video: Hoàn tất"
                                      : job.status === "needs_reexport"
                                        ? "Xuất video: Cần xuất lại"
                                        : job.status === "rendering" || job.status === "export_queued"
                                          ? "Xuất video: Đang xử lý"
                                          : job.status === "approved"
                                            ? "Xuất video: Đã duyệt chờ xuất"
                                            : "Xuất video: Chờ xử lý",
                                    children: [
                                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                        className: `ks-dot ${job.status === "done" || job.status === "approved" ? "ks-dot-ok" : job.status === "needs_reexport" ? "ks-dot-warn" : job.status === "rendering" || job.status === "export_queued" ? "ks-dot-active" : ""}`
                                      }),
                                      "Xuất"
                                    ]
                                  })
                                ]
                              }),
                              showProgressBar && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                                className: "ks-progress",
                                children: /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                                  className: "ks-progress-bar",
                                  style: { width: `${Math.min(100, Math.max(0, job.progress || 0))}%` }
                                })
                              })
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                            className: "min-w-0 flex items-center",
                            style: { padding: "0 6px" },
                            children: audit ? /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                              className: auditTagCls,
                              title: (audit.warnings || []).join(" | ") || `Chất lượng đạt chuẩn (${audit.lineCount} câu)`,
                              children: [
                                audit.level !== "good" && /* @__PURE__ */ jsxRuntimeExports.jsx(TriangleAlert, { className: "w-2.5 h-2.5 shrink-0" }),
                                `${audit.score}% · ${audit.lineCount}c`
                              ]
                            }) : /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                              className: "ks-mono",
                              style: { color: "var(--ks-text-muted)", fontSize: "10.5px" },
                              children: "—"
                            })
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "min-w-0 flex items-center",
                            style: { padding: "0 6px", gap: "5px" },
                            title: job.error || job.stageMessage || statusInfo.label,
                            children: [
                              statusInfo.isActive
                                ? /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, {
                                    className: "w-3 h-3 animate-spin shrink-0",
                                    style: { color: "var(--ks-accent-bright)" }
                                  })
                                : /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: statusInfo.dotCls }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                className: "truncate ks-tabular",
                                style: { fontSize: "10.5px", color: statusInfo.textColor },
                                children: statusInfo.label
                              })
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "flex items-center justify-end",
                            style: { padding: "0 4px", gap: "3px" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                                type: "button",
                                disabled: !canOpenStudio,
                                onClick: () => void batchOrchestrator.openJobInStudio(job.id),
                                title: job.tempCleaned
                                  ? "Tệp tạm đã dọn — chạy lại chuẩn bị để chỉnh sửa"
                                  : isPrepActive
                                    ? "Chờ bước chuẩn bị hoàn tất..."
                                    : "Mở trong Studio",
                                className: `ks-btn ks-btn-sm ${isEditingHere || job.completedStages?.align ? "ks-btn-active" : ""}`,
                                style: { padding: "0 5px" },
                                children: [
                                  /* @__PURE__ */ jsxRuntimeExports.jsx(PenLine, { className: "w-3 h-3" }),
                                  "Studio"
                                ]
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                                type: "button",
                                onClick: () => setOverrideModalJobId(job.id),
                                title: "Thiết lập riêng mục này (Lời, video nền, mẫu, tông, bù trễ)",
                                className: `ks-btn ks-btn-icon-sm ${hasOverrides ? "ks-btn-active" : ""}`,
                                children: /* @__PURE__ */ jsxRuntimeExports.jsx(Settings2, { className: "w-3 h-3" })
                              }),
                              canToggleApprove && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                                type: "button",
                                onClick: () => {
                                  batchOrchestrator.approveJob(job.id, job.status !== "approved");
                                  batchOrchestrator.schedulePersistState(100);
                                },
                                title: job.status === "approved" ? "Đã duyệt (Bấm để hủy duyệt)" : "Duyệt mục này",
                                className: `ks-btn ${job.outputPath ? "ks-btn-icon-sm" : "ks-btn-sm"} ${job.status === "approved" ? "ks-btn-active" : ""}`,
                                style: job.outputPath ? void 0 : { padding: "0 5px" },
                                children: [
                                  /* @__PURE__ */ jsxRuntimeExports.jsx(Check, { className: "w-3 h-3" }),
                                  !job.outputPath && "Duyệt"
                                ]
                              }),
                              canExportOne && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                                type: "button",
                                onClick: () => batchOrchestrator.startExport([job.id]),
                                title: job.status === "done" || job.status === "needs_reexport" ? "Xuất lại video từ dự án hiện tại" : "Xuất video mục này ngay",
                                className: "ks-btn ks-btn-sm",
                                style: { padding: "0 5px" },
                                children: [
                                  job.status === "done" || job.status === "needs_reexport"
                                    ? /* @__PURE__ */ jsxRuntimeExports.jsx(RotateCcw, { className: "w-3 h-3" })
                                    : /* @__PURE__ */ jsxRuntimeExports.jsx(Play, { className: "w-3 h-3" }),
                                  job.status === "done" || job.status === "needs_reexport" ? "Xuất lại" : "Xuất"
                                ]
                              }),
                              job.outputPath && /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                                type: "button",
                                onClick: () => window.electronAPI?.openExplorer(job.outputPath),
                                title: `Mở tệp đã xuất: ${job.outputPath}`,
                                className: "ks-btn ks-btn-icon-sm",
                                children: /* @__PURE__ */ jsxRuntimeExports.jsx(FolderOpen, { className: "w-3 h-3" })
                              }),
                              isActiveJob && /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                                type: "button",
                                onClick: () => void batchOrchestrator.cancelJob(job.id),
                                title: "Hủy tác vụ của mục này",
                                className: "ks-btn ks-btn-sm ks-btn-danger",
                                style: { padding: "0 5px" },
                                children: [
                                  /* @__PURE__ */ jsxRuntimeExports.jsx(Square, { className: "w-2.5 h-2.5" }),
                                  "Hủy"
                                ]
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                                type: "button",
                                onClick: () => void batchOrchestrator.removeJob(job.id),
                                title: "Xóa mục khỏi hàng đợi",
                                className: "ks-btn ks-btn-icon-sm ks-btn-ghost",
                                children: /* @__PURE__ */ jsxRuntimeExports.jsx(Trash2, { className: "w-3 h-3" })
                              })
                            ]
                          })
                        ]
                      },
                      job.id
                    );
                  })
                })
              ]
            })
          })
        ]
      }),
      /* @__PURE__ */ jsxRuntimeExports.jsxs("aside", {
        className: "ks-panel flex flex-col shrink-0 overflow-hidden",
        style: { width: "340px" },
        children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
            className: "ks-toolbar flex items-center justify-between shrink-0",
            style: { height: "34px", padding: "0 10px" },
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "flex items-center",
                style: { gap: "6px" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(SlidersHorizontal, {
                    className: "w-3.5 h-3.5",
                    style: { color: "var(--ks-text-secondary)" }
                  }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                    style: { fontSize: "11.5px", fontWeight: 600, color: "var(--ks-text-primary)" },
                    children: "Thiết lập hàng loạt"
                  })
                ]
              }),
              hardwareProfile?.hasNvenc && /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                className: "ks-tag ks-tag-ok ks-mono",
                title: hardwareProfile.recommendationReason || "",
                children: "NVENC"
              })
            ]
          }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
            className: "flex-1 min-h-0 overflow-y-auto",
            children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "ks-group",
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                    type: "button",
                    onClick: () => toggleGroup("control"),
                    className: "ks-group-head",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                        className: "flex items-center",
                        style: { gap: "6px" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(DisclosureArrow, { open: openGroups.control }),
                          "Điều khiển hàng đợi"
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                        className: "ks-mono",
                        style: { fontSize: "10px", color: "var(--ks-text-muted)", fontWeight: 400 },
                        children: batchConfig.runMode === "full-autopilot-editable" ? "Tự động" : "2 bước"
                      })
                    ]
                  }),
                  openGroups.control && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                    className: "ks-group-body",
                    style: { display: "flex", flexDirection: "column", gap: "8px" },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        className: "ks-seg",
                        style: { display: "flex", width: "100%" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                            type: "button",
                            onClick: () => handleUpdateConfig({ runMode: "prep-then-review" }),
                            className: `ks-seg-item ${batchConfig.runMode !== "full-autopilot-editable" ? "is-active" : ""}`,
                            style: { flex: 1, justifyContent: "center" },
                            children: "Chuẩn bị & Duyệt"
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                            type: "button",
                            onClick: () => handleUpdateConfig({ runMode: "full-autopilot-editable" }),
                            className: `ks-seg-item ${batchConfig.runMode === "full-autopilot-editable" ? "is-active" : ""}`,
                            style: { flex: 1, justifyContent: "center" },
                            children: "Tự động xuất ngay"
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                        style: { fontSize: "10.5px", color: "var(--ks-text-secondary)", lineHeight: 1.4 },
                        children: batchConfig.runMode !== "full-autopilot-editable"
                          ? "Tách nhạc nền, khớp phụ đề và lưu dự án .ksproj để kiểm duyệt trong Studio trước khi xuất MP4."
                          : "Tự động kết xuất MP4 ngay sau bước chuẩn bị, đồng thời lưu dự án .ksproj để chỉnh sửa lại khi cần."
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        style: { display: "flex", flexDirection: "column", gap: "5px" },
                        children: [
                          isBatchRunning ? /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                            type: "button",
                            onClick: () => void batchOrchestrator.pauseAll(),
                            className: "ks-btn ks-btn-danger ks-btn-lg w-full",
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx(Pause, { className: "w-3.5 h-3.5" }),
                              "Tạm dừng chuẩn bị"
                            ]
                          }) : /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                            type: "button",
                            disabled: prepPendingCount === 0,
                            onClick: () => void batchOrchestrator.startPrep(),
                            className: "ks-btn ks-btn-primary ks-btn-lg w-full",
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx(Zap, { className: "w-3.5 h-3.5" }),
                              `Bắt đầu chuẩn bị (${prepPendingCount})`
                            ]
                          }),
                          isBatchExporting ? /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                            type: "button",
                            onClick: () => void batchOrchestrator.pauseAll(),
                            className: "ks-btn ks-btn-danger ks-btn-lg w-full",
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx(Pause, { className: "w-3.5 h-3.5" }),
                              "Dừng xuất hàng loạt"
                            ]
                          }) : /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                            type: "button",
                            disabled: exportReadyCount === 0,
                            onClick: () => batchOrchestrator.startExport(),
                            className: `ks-btn ks-btn-lg w-full ${exportReadyCount > 0 ? "ks-btn-active" : ""}`,
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx(Play, { className: "w-3.5 h-3.5" }),
                              `Xuất hàng loạt (${exportReadyCount})`
                            ]
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        className: "ks-well",
                        style: {
                          padding: "6px 8px",
                          border: "1px solid var(--ks-border-subtle)",
                          borderRadius: "3px",
                          fontSize: "10px",
                          color: "var(--ks-text-secondary)",
                          lineHeight: 1.4
                        },
                        children: [
                          hardwareProfile && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            style: { marginBottom: "3px" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                                style: { fontWeight: 600, color: "var(--ks-text-primary)" },
                                children: hardwareProfile.tierLabel
                              }),
                              hardwareProfile.recommendationReason && /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                                style: { color: "var(--ks-text-muted)" },
                                children: hardwareProfile.recommendationReason
                              })
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "truncate ks-mono",
                            style: { color: "var(--ks-text-secondary)" },
                            title: aiEngineSummary,
                            children: ["Engine: ", aiEngineSummary]
                          })
                        ]
                      })
                    ]
                  })
                ]
              }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "ks-group",
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                    type: "button",
                    onClick: () => toggleGroup("pipeline"),
                    className: "ks-group-head",
                    children: /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                      className: "flex items-center",
                      style: { gap: "6px" },
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(DisclosureArrow, { open: openGroups.pipeline }),
                        "Quy trình & Engine xuất"
                      ]
                    })
                  }),
                  openGroups.pipeline && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                    className: "ks-group-body",
                    style: { display: "flex", flexDirection: "column", gap: "7px", fontSize: "11px" },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("label", {
                        className: "flex items-start cursor-pointer select-none",
                        style: { gap: "7px" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                            type: "checkbox",
                            checked: batchConfig.useDefaultTemplate !== false,
                            onChange: (e) => handleUpdateConfig({ useDefaultTemplate: e.target.checked }),
                            style: { marginTop: "2px" }
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "min-w-0",
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                                style: { color: "var(--ks-text-primary)", fontWeight: 500 },
                                children: "Áp dụng mẫu mặc định"
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                                className: "truncate",
                                style: { fontSize: "10px", color: "var(--ks-text-muted)" },
                                children: defaultTemplate?.name ? `Mẫu: ${defaultTemplate.name}` : "Chưa đặt mẫu — theo cấu hình Studio hiện tại"
                              })
                            ]
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("label", {
                        className: "flex items-center justify-between cursor-pointer select-none",
                        style: { gap: "7px" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                            className: "flex items-center",
                            style: { gap: "7px", color: "var(--ks-text-primary)" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                                type: "checkbox",
                                checked: batchConfig.autoSeparateBeat,
                                onChange: (e) => handleUpdateConfig({ autoSeparateBeat: e.target.checked })
                              }),
                              "Tách nhạc nền"
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                            className: "ks-mono",
                            style: { fontSize: "10px", color: "var(--ks-text-muted)" },
                            children: vocalEngine === "mdx" ? "MDX-NET" : "RoFormer"
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("label", {
                        className: "flex items-center justify-between cursor-pointer select-none",
                        style: { gap: "7px" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                            className: "flex items-center",
                            style: { gap: "7px", color: "var(--ks-text-primary)" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                                type: "checkbox",
                                checked: batchConfig.autoGenerateLyrics,
                                onChange: (e) => handleUpdateConfig({ autoGenerateLyrics: e.target.checked })
                              }),
                              "Tự động khớp phụ đề"
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                            className: "ks-mono",
                            style: { fontSize: "10px", color: "var(--ks-text-muted)" },
                            children: "CTC ±20ms"
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("label", {
                        className: "flex items-center cursor-pointer select-none",
                        style: { gap: "7px", color: "var(--ks-text-primary)" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                            type: "checkbox",
                            checked: batchConfig.randomPresetMode,
                            onChange: (e) => handleUpdateConfig({ randomPresetMode: e.target.checked })
                          }),
                          "Xoay vòng mẫu Preset"
                        ]
                      })
                    ]
                  })
                ]
              }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "ks-group",
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                    type: "button",
                    onClick: () => toggleGroup("audio"),
                    className: "ks-group-head",
                    children: /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                      className: "flex items-center",
                      style: { gap: "6px" },
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(DisclosureArrow, { open: openGroups.audio }),
                        "Âm thanh, Tông & Đa luồng"
                      ]
                    })
                  }),
                  openGroups.audio && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                    className: "ks-group-body",
                    style: { display: "flex", flexDirection: "column", gap: "8px", fontSize: "11px" },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                            style: { fontSize: "10.5px", color: "var(--ks-text-secondary)", marginBottom: "4px" },
                            children: "Chế độ giọng dẫn"
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("select", {
                            value: batchConfig.vocalGuideMode,
                            onChange: (e) => handleUpdateConfig({ vocalGuideMode: e.target.value }),
                            className: "ks-select w-full",
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "pure-beat", children: "Nhạc nền thuần (100% Beat)" }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "soft-guide", children: "Giọng dẫn nhẹ (-10 dB)" }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "full-guide", children: "Giữ nguyên Vocal + Beat" })
                            ]
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        className: "flex items-center justify-between",
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                            style: { fontSize: "10.5px", color: "var(--ks-text-secondary)" },
                            children: "Đổi tông"
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "flex items-center",
                            style: { gap: "4px" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                                type: "button",
                                onClick: () => handleUpdateConfig({ pitchShift: Math.max(-6, (Number(batchConfig.pitchShift) || 0) - 1) }),
                                className: "ks-btn ks-btn-icon-sm ks-mono",
                                children: "-"
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                                className: "ks-mono",
                                style: {
                                  width: "44px",
                                  textAlign: "center",
                                  fontSize: "11px",
                                  fontWeight: 600,
                                  color: Number(batchConfig.pitchShift) ? "var(--ks-accent-bright)" : "var(--ks-text-primary)"
                                },
                                children: [
                                  batchConfig.pitchShift > 0 ? `+${batchConfig.pitchShift}` : batchConfig.pitchShift || 0,
                                  " st"
                                ]
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                                type: "button",
                                onClick: () => handleUpdateConfig({ pitchShift: Math.min(6, (Number(batchConfig.pitchShift) || 0) + 1) }),
                                className: "ks-btn ks-btn-icon-sm ks-mono",
                                children: "+"
                              })
                            ]
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "flex items-center justify-between",
                            style: { marginBottom: "4px", fontSize: "10.5px" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("span", {
                                style: { color: "var(--ks-text-secondary)" },
                                children: "Số luồng song song"
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                                className: "ks-mono",
                                style: { color: "var(--ks-accent-bright)", fontWeight: 600 },
                                children: [batchConfig.maxConcurrentJobs, " luồng"]
                              })
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                            type: "range",
                            min: 1,
                            max: 4,
                            value: batchConfig.maxConcurrentJobs,
                            onChange: (e) => handleUpdateConfig({
                              concurrencyMode: "manual",
                              maxConcurrentJobs: parseInt(e.target.value, 10)
                            }),
                            className: "w-full",
                            style: { height: "4px" }
                          })
                        ]
                      })
                    ]
                  })
                ]
              }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                className: "ks-group",
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                    type: "button",
                    onClick: () => toggleGroup("output"),
                    className: "ks-group-head",
                    children: /* @__PURE__ */ jsxRuntimeExports.jsxs("span", {
                      className: "flex items-center",
                      style: { gap: "6px" },
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(DisclosureArrow, { open: openGroups.output }),
                        "Video nền & Đầu ra"
                      ]
                    })
                  }),
                  openGroups.output && /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                    className: "ks-group-body",
                    style: { display: "flex", flexDirection: "column", gap: "8px", fontSize: "11px" },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        style: { display: "flex", flexDirection: "column", gap: "5px" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                            style: { fontSize: "10.5px", color: "var(--ks-text-secondary)" },
                            children: "Kho video nền"
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("select", {
                            value: batchConfig.backgroundMode,
                            onChange: (e) => handleUpdateConfig({ backgroundMode: e.target.value }),
                            className: "ks-select w-full",
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "keep-original", children: "Giữ video gốc (Audio lấy từ kho nền)" }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "pool-sequential", children: "Thay video nền tuần tự" }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("option", { value: "pool-random", children: "Thay video nền ngẫu nhiên" })
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("button", {
                            type: "button",
                            onClick: () => void handlePickBgPool(),
                            title: batchConfig.replacementFolderPath || "Chọn tệp hoặc thư mục video nền",
                            className: "ks-btn w-full",
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx(FolderOpen, { className: "w-3 h-3" }),
                              `Chọn kho video nền (${batchConfig.replacementPoolFiles.length} tệp)`
                            ]
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        style: { display: "grid", gridTemplateColumns: "1fr auto", gap: "8px", alignItems: "end" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                                style: { fontSize: "10.5px", color: "var(--ks-text-secondary)", marginBottom: "4px" },
                                children: "Hậu tố tệp"
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                                type: "text",
                                value: batchConfig.outputSuffix,
                                onChange: (e) => handleUpdateConfig({ outputSuffix: e.target.value }),
                                className: "ks-input ks-mono w-full"
                              })
                            ]
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("label", {
                            className: "flex items-center cursor-pointer select-none",
                            style: { height: "24px", gap: "5px", color: "var(--ks-text-primary)" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                                type: "checkbox",
                                checked: batchConfig.cleanFileName !== false,
                                onChange: (e) => handleUpdateConfig({ cleanFileName: e.target.checked })
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Làm sạch tên" })
                            ]
                          })
                        ]
                      }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx("div", {
                            style: { fontSize: "10.5px", color: "var(--ks-text-secondary)", marginBottom: "4px" },
                            children: "Thư mục xuất"
                          }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", {
                            className: "flex items-center min-w-0",
                            style: { gap: "5px" },
                            children: [
                              /* @__PURE__ */ jsxRuntimeExports.jsx("input", {
                                type: "text",
                                readOnly: true,
                                value: exportDir,
                                placeholder: "Lưu cùng thư mục tệp gốc",
                                className: "ks-input flex-1 min-w-0 truncate"
                              }),
                              /* @__PURE__ */ jsxRuntimeExports.jsx("button", {
                                type: "button",
                                onClick: () => void handlePickExportDir(),
                                className: "ks-btn shrink-0",
                                children: "Thư mục xuất"
                              })
                            ]
                          })
                        ]
                      })
                    ]
                  })
                ]
              })
            ]
          })
        ]
      }),
      overrideModalJob && /* @__PURE__ */ jsxRuntimeExports.jsx(
        BatchJobOverrideModal,
        {
          job: overrideModalJob,
          onClose: () => setOverrideModalJobId(null)
        }
      )
    ]
  });
};

export {
  BatchAutoPilotView
};
