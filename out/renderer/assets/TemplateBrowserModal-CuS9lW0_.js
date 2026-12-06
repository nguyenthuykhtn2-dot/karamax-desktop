import { u as useStudioStore, a as useShallow, r as reactExports, w as refreshTemplateLibrary, K as KARAOKE_PRESETS, j as jsxRuntimeExports, F as FolderSearch, x as chooseTemplatesDirectory, d as FolderOpen, y as openTemplatesFolderInExplorer, U as Upload, z as loadTemplateFromFileDialog, R as RefreshCw, X, B as Save, D as Star, E as saveCurrentAsDefaultTemplate, n as RotateCcw, G as resetDefaultTemplate, H as Search, I as Check, T as Trash2, J as saveCurrentTemplateToLibrary, M as loadTemplateByPath, N as saveLibraryFileAsDefaultTemplate, O as deleteTemplateFromLibrary } from "./index-BMfrwukX.js";
function formatDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
const TemplateBrowserModal = ({ open, onClose }) => {
  const {
    activeProjectName,
    selectedPreset,
    activeTemplateName,
    defaultTemplate,
    templatesDir,
    libraryTemplates,
    applyPreset
  } = useStudioStore(
    useShallow((s) => ({
      activeProjectName: s.projects.find((p) => p.id === s.activeProjectId)?.name ?? "",
      selectedPreset: s.selectedPreset,
      activeTemplateName: s.activeTemplateName,
      defaultTemplate: s.defaultTemplate,
      templatesDir: s.templatesDir,
      libraryTemplates: s.libraryTemplates,
      applyPreset: s.applyPreset
    }))
  );
  const [activeTab, setActiveTab] = reactExports.useState("saved");
  const [search, setSearch] = reactExports.useState("");
  const [newName, setNewName] = reactExports.useState("");
  const [newDesc, setNewDesc] = reactExports.useState("");
  const [busyPath, setBusyPath] = reactExports.useState(null);
  const [isRefreshing, setIsRefreshing] = reactExports.useState(false);
  reactExports.useEffect(() => {
    if (!open) return;
    setNewName(activeProjectName ? `${activeProjectName} - Mẫu` : "Mẫu Karaoke");
    setNewDesc("");
    setIsRefreshing(true);
    void refreshTemplateLibrary().finally(() => setIsRefreshing(false));
  }, [open, activeProjectName]);
  reactExports.useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  const q = search.trim().toLowerCase();
  const filteredSaved = reactExports.useMemo(() => {
    if (!q) return libraryTemplates;
    return libraryTemplates.filter(
      (t) => t.name.toLowerCase().includes(q) || t.fileName.toLowerCase().includes(q) || (t.description || "").toLowerCase().includes(q) || (t.font || "").toLowerCase().includes(q)
    );
  }, [libraryTemplates, q]);
  const filteredBuiltins = reactExports.useMemo(() => {
    if (!q) return KARAOKE_PRESETS;
    return KARAOKE_PRESETS.filter(
      (p) => p.shortName.toLowerCase().includes(q) || p.subLabel.toLowerCase().includes(q) || p.font.toLowerCase().includes(q)
    );
  }, [q]);
  if (!open) return null;
  const handleSaveNew = async (e) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusyPath("__saving__");
    const ok = await saveCurrentTemplateToLibrary(newName, newDesc);
    setBusyPath(null);
    if (ok) {
      setNewDesc("");
      setActiveTab("saved");
    }
  };
  const handleApplySaved = async (filePath) => {
    setBusyPath(filePath);
    const ok = await loadTemplateByPath(filePath);
    setBusyPath(null);
    if (ok) onClose();
  };
  const handleSetDefaultSaved = async (filePath) => {
    setBusyPath(filePath);
    await saveLibraryFileAsDefaultTemplate(filePath);
    setBusyPath(null);
  };
  const handleDeleteSaved = async (filePath) => {
    setBusyPath(filePath);
    await deleteTemplateFromLibrary(filePath);
    setBusyPath(null);
  };
  const handleRefresh = async () => {
    setIsRefreshing(true);
    await refreshTemplateLibrary();
    setIsRefreshing(false);
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      className: "ks-modal-backdrop fixed inset-0 flex items-center justify-center p-4",
      style: { zIndex: 130 },
      onClick: onClose,
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "div",
        {
          className: "ks-modal flex flex-col overflow-hidden",
          style: { width: "820px", maxWidth: "95vw", maxHeight: "86vh" },
          onClick: (e) => e.stopPropagation(),
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head px-4 py-3 flex items-center justify-between gap-3 shrink-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 text-xs font-semibold", style: { color: "var(--ks-text-primary)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx(FolderOpen, { className: "w-4 h-4 shrink-0", style: { color: "var(--ks-text-secondary)" } }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Thư viện mẫu cấu hình dự án (Templates)" })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("p", { className: "text-[11px] truncate mt-0.5", style: { color: "var(--ks-text-muted)" }, title: templatesDir, children: [
                  "Thư mục mẫu: ",
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono", style: { color: "var(--ks-text-secondary)" }, children: templatesDir || "(Mặc định)" })
                ] })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1.5 shrink-0", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "button",
                  {
                    type: "button",
                    onClick: () => void chooseTemplatesDirectory(),
                    className: "ks-btn ks-btn-sm",
                    title: "Chọn thư mục chứa các tệp mẫu (.kstpl)",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(FolderSearch, { className: "w-3.5 h-3.5" }),
                      "Đổi thư mục"
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "button",
                  {
                    type: "button",
                    onClick: () => void openTemplatesFolderInExplorer(),
                    disabled: !templatesDir,
                    className: "ks-btn ks-btn-sm disabled:opacity-40",
                    title: "Mở thư mục mẫu trong Explorer",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(FolderOpen, { className: "w-3.5 h-3.5" }),
                      "Mở Explorer"
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "button",
                  {
                    type: "button",
                    onClick: async () => {
                      const ok = await loadTemplateFromFileDialog();
                      if (ok) onClose();
                    },
                    className: "ks-btn ks-btn-sm",
                    title: "Nhập tệp mẫu (.kstpl / .json / .ksproj) từ vị trí bất kỳ",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(Upload, { className: "w-3.5 h-3.5" }),
                      "Nhập tệp..."
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => void handleRefresh(),
                    className: "ks-btn ks-btn-icon ks-btn-sm",
                    title: "Quét lại thư mục mẫu",
                    children: /* @__PURE__ */ jsxRuntimeExports.jsx(RefreshCw, { className: `w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}` })
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: onClose,
                    className: "ks-btn ks-btn-icon ks-btn-ghost",
                    title: "Đóng",
                    children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-4 h-4" })
                  }
                )
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "form",
              {
                onSubmit: handleSaveNew,
                className: "px-4 py-2.5 flex flex-wrap items-center gap-2 shrink-0",
                style: { background: "var(--ks-bg-panel-alt)", borderBottom: "1px solid var(--ks-border)" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11px] font-medium shrink-0", style: { color: "var(--ks-text-secondary)" }, children: "Lưu cấu hình hiện tại:" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "input",
                    {
                      type: "text",
                      value: newName,
                      onChange: (e) => setNewName(e.target.value),
                      placeholder: "Tên mẫu (vd: Nhạc Trữ Tình Xanh Vàng)",
                      className: "ks-input flex-1 text-xs",
                      style: { minWidth: "180px" }
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "input",
                    {
                      type: "text",
                      value: newDesc,
                      onChange: (e) => setNewDesc(e.target.value),
                      placeholder: "Ghi chú ngắn (tùy chọn)",
                      className: "ks-input text-xs",
                      style: { width: "190px" }
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs(
                    "button",
                    {
                      type: "submit",
                      disabled: !newName.trim() || busyPath === "__saving__",
                      className: "ks-btn ks-btn-primary disabled:opacity-40",
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(Save, { className: "w-3.5 h-3.5" }),
                        "Lưu vào thư viện"
                      ]
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs(
                    "button",
                    {
                      type: "button",
                      onClick: () => void saveCurrentAsDefaultTemplate(),
                      className: "ks-btn",
                      title: "Lưu cấu hình dự án hiện tại làm Mẫu mặc định cho mọi dự án tạo mới",
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(Star, { className: "w-3.5 h-3.5" }),
                        "Đặt làm mặc định"
                      ]
                    }
                  )
                ]
              }
            ),
            defaultTemplate && /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "div",
              {
                className: "px-4 py-1.5 flex items-center justify-between gap-2 text-[11px] shrink-0",
                style: { background: "var(--ks-bg-well)", borderBottom: "1px solid var(--ks-border-subtle)" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 min-w-0", style: { color: "var(--ks-text-secondary)" }, children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(Star, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-accent-bright)", fill: "var(--ks-accent-bright)" } }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "truncate", children: [
                      "Mẫu mặc định cho dự án mới: ",
                      /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-primary)" }, children: defaultTemplate.name }),
                      defaultTemplate.settings?.subtitleStyle?.font ? ` • Font: ${defaultTemplate.settings.subtitleStyle.font}` : ""
                    ] })
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs(
                    "button",
                    {
                      type: "button",
                      onClick: () => void resetDefaultTemplate(),
                      className: "ks-btn ks-btn-sm shrink-0",
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(RotateCcw, { className: "w-3 h-3" }),
                        "Khôi phục mặc định gốc"
                      ]
                    }
                  )
                ]
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "div",
              {
                className: "px-4 py-2 flex items-center justify-between gap-3 shrink-0",
                style: { background: "var(--ks-bg-panel)", borderBottom: "1px solid var(--ks-border)" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-seg", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => setActiveTab("saved"),
                        className: `ks-seg-item ks-tabular ${activeTab === "saved" ? "is-active" : ""}`,
                        children: [
                          "Mẫu đã lưu (",
                          libraryTemplates.length,
                          ")"
                        ]
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => setActiveTab("builtin"),
                        className: `ks-seg-item ks-tabular ${activeTab === "builtin" ? "is-active" : ""}`,
                        children: [
                          "Mẫu Karamax có sẵn (",
                          KARAOKE_PRESETS.length,
                          ")"
                        ]
                      }
                    )
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "relative", style: { width: "240px" }, children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(Search, { className: "w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none", style: { color: "var(--ks-text-muted)" } }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "input",
                      {
                        type: "text",
                        value: search,
                        onChange: (e) => setSearch(e.target.value),
                        placeholder: "Tìm tên mẫu, font...",
                        className: "ks-input w-full text-xs",
                        style: { paddingLeft: "28px" }
                      }
                    )
                  ] })
                ]
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "flex-1 overflow-y-auto p-4", style: { background: "var(--ks-bg-well)" }, children: activeTab === "saved" ? filteredSaved.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "py-12 text-center space-y-2", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-xs font-semibold", style: { color: "var(--ks-text-primary)" }, children: libraryTemplates.length === 0 ? "Chưa có tệp mẫu nào trong thư mục lưu trữ" : "Không tìm thấy mẫu khớp từ khóa" }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("p", { className: "text-xs max-w-md mx-auto leading-relaxed", style: { color: "var(--ks-text-muted)" }, children: [
                "Nhập tên mẫu ở thanh trên và nhấn ",
                /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-secondary)" }, children: "Lưu vào thư viện" }),
                " để lưu cấu hình kiểu chữ, màu sắc, hiệu ứng phụ đề, âm lượng Beat/Guide và thông số xuất video của dự án hiện tại."
              ] })
            ] }) : /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "grid grid-cols-1 md:grid-cols-2 gap-3", children: filteredSaved.map((tpl) => {
              const isBusy = busyPath === tpl.filePath;
              const isActive = activeTemplateName === tpl.name;
              return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "div",
                {
                  className: "rounded p-3 flex flex-col justify-between gap-2.5",
                  style: {
                    background: "var(--ks-bg-panel)",
                    border: isActive ? "1px solid var(--ks-accent)" : "1px solid var(--ks-border)"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "div",
                      {
                        className: "ks-well rounded px-3 py-2 flex items-center justify-between gap-2 overflow-hidden",
                        style: { border: "1px solid var(--ks-border-subtle)" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1.5 text-sm font-bold truncate", children: [
                            /* @__PURE__ */ jsxRuntimeExports.jsx(
                              "span",
                              {
                                style: {
                                  color: tpl.activeColor || "#4B9CF5",
                                  WebkitTextStroke: `0.6px ${tpl.activeStrokeColor || tpl.strokeColor || "#000000"}`
                                },
                                children: "Karaoke"
                              }
                            ),
                            /* @__PURE__ */ jsxRuntimeExports.jsx(
                              "span",
                              {
                                style: {
                                  color: tpl.normalColor || "#FFFFFF",
                                  WebkitTextStroke: `0.6px ${tpl.strokeColor || "#000000"}`
                                },
                                children: "Mẫu chữ"
                              }
                            )
                          ] }),
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1 shrink-0", children: [
                            /* @__PURE__ */ jsxRuntimeExports.jsx(
                              "span",
                              {
                                style: {
                                  width: "12px",
                                  height: "12px",
                                  borderRadius: "2px",
                                  border: "1px solid rgba(255,255,255,0.35)",
                                  backgroundColor: tpl.normalColor || "#FFFFFF"
                                },
                                title: "Màu chữ chưa hát"
                              }
                            ),
                            /* @__PURE__ */ jsxRuntimeExports.jsx(
                              "span",
                              {
                                style: {
                                  width: "12px",
                                  height: "12px",
                                  borderRadius: "2px",
                                  border: "1px solid rgba(255,255,255,0.35)",
                                  backgroundColor: tpl.activeColor || "#4B9CF5"
                                },
                                title: "Màu chữ đang hát"
                              }
                            )
                          ] })
                        ]
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between gap-2", children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("h4", { className: "text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, title: tpl.name, children: tpl.name }),
                        isActive && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tag ks-tag-accent shrink-0", children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(Check, { className: "w-2.5 h-2.5" }),
                          "Đang dùng"
                        ] })
                      ] }),
                      tpl.description && /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-[10.5px] truncate mt-0.5", style: { color: "var(--ks-text-muted)" }, children: tpl.description }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-[10px]", style: { color: "var(--ks-text-muted)" }, children: [
                        tpl.font && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { style: { color: "var(--ks-text-secondary)" }, children: [
                          "Font: ",
                          tpl.font
                        ] }),
                        tpl.fontSize && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { children: [
                          "• ",
                          tpl.fontSize,
                          "px"
                        ] }),
                        tpl.relativeFolder && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-mono", style: { color: "var(--ks-text-secondary)" }, children: [
                          "• /",
                          tpl.relativeFolder
                        ] }),
                        /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tabular", children: [
                          "• ",
                          formatDate(tpl.updatedAt)
                        ] })
                      ] })
                    ] }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between gap-1.5 pt-2", style: { borderTop: "1px solid var(--ks-border-subtle)" }, children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "button",
                        {
                          type: "button",
                          disabled: isBusy,
                          onClick: () => void handleApplySaved(tpl.filePath),
                          className: "ks-btn ks-btn-sm ks-btn-primary flex-1 justify-center disabled:opacity-40",
                          children: "Áp dụng cho dự án này"
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "button",
                        {
                          type: "button",
                          disabled: isBusy,
                          onClick: () => void handleSetDefaultSaved(tpl.filePath),
                          className: "ks-btn ks-btn-icon ks-btn-sm",
                          title: "Đặt mẫu này làm mặc định cho dự án mới",
                          children: /* @__PURE__ */ jsxRuntimeExports.jsx(Star, { className: "w-3.5 h-3.5" })
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "button",
                        {
                          type: "button",
                          disabled: isBusy,
                          onClick: () => void handleDeleteSaved(tpl.filePath),
                          className: "ks-btn ks-btn-icon ks-btn-sm ks-btn-danger",
                          title: "Xóa tệp mẫu khỏi thư mục",
                          children: /* @__PURE__ */ jsxRuntimeExports.jsx(Trash2, { className: "w-3.5 h-3.5" })
                        }
                      )
                    ] })
                  ]
                },
                tpl.filePath
              );
            }) }) : /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "grid grid-cols-1 md:grid-cols-2 gap-3", children: filteredBuiltins.map((preset) => {
              const active = selectedPreset === preset.id;
              return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "div",
                {
                  className: "rounded p-3 flex flex-col justify-between gap-2",
                  style: {
                    background: "var(--ks-bg-panel)",
                    border: active ? "1px solid var(--ks-accent)" : "1px solid var(--ks-border)"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "div",
                      {
                        className: "ks-well rounded px-3 py-2 flex items-center justify-between gap-2",
                        style: { border: "1px solid var(--ks-border-subtle)" },
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1.5 text-sm font-bold truncate", children: [
                            /* @__PURE__ */ jsxRuntimeExports.jsx(
                              "span",
                              {
                                style: {
                                  color: preset.activeColor,
                                  WebkitTextStroke: `0.6px ${preset.activeStrokeColor || preset.strokeColor}`
                                },
                                children: "Karaoke"
                              }
                            ),
                            /* @__PURE__ */ jsxRuntimeExports.jsx(
                              "span",
                              {
                                style: {
                                  color: preset.normalColor,
                                  WebkitTextStroke: `0.6px ${preset.strokeColor}`
                                },
                                children: "Karamax"
                              }
                            )
                          ] }),
                          /* @__PURE__ */ jsxRuntimeExports.jsx(
                            "span",
                            {
                              className: "shrink-0",
                              style: {
                                width: "13px",
                                height: "13px",
                                borderRadius: "2px",
                                backgroundColor: preset.activeColor,
                                border: `1px solid ${preset.activeStrokeColor || "#8A8A8A"}`
                              }
                            }
                          )
                        ]
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between gap-2", children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("h4", { className: "text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: preset.shortName }),
                        active && /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tag ks-tag-accent shrink-0", children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(Check, { className: "w-2.5 h-2.5" }),
                          "Đang chọn"
                        ] })
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("p", { className: "text-[10.5px] mt-0.5 truncate", style: { color: "var(--ks-text-muted)" }, children: [
                        "Font: ",
                        preset.font,
                        " • Layout: ",
                        preset.layout
                      ] })
                    ] }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "button",
                      {
                        type: "button",
                        onClick: () => {
                          applyPreset(preset.id);
                          onClose();
                        },
                        className: `ks-btn ks-btn-sm w-full justify-center ${active ? "ks-btn-primary" : ""}`,
                        children: "Áp dụng mẫu này"
                      }
                    )
                  ]
                },
                preset.id
              );
            }) }) })
          ]
        }
      )
    }
  );
};
export {
  TemplateBrowserModal
};
