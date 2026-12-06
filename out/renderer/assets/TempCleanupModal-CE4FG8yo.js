import { i as createLucideIcon, u as useStudioStore, a as useShallow, r as reactExports, A as API_BASE, j as jsxRuntimeExports, R as RefreshCw, X, Q as TriangleAlert, C as CircleCheck, T as Trash2 } from "./index-BMfrwukX.js";
/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */
const HardDrive = createLucideIcon("HardDrive", [
  ["line", { x1: "22", x2: "2", y1: "12", y2: "12", key: "1y58io" }],
  [
    "path",
    {
      d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
      key: "oot6mr"
    }
  ],
  ["line", { x1: "6", x2: "6.01", y1: "16", y2: "16", key: "sgf278" }],
  ["line", { x1: "10", x2: "10.01", y1: "16", y2: "16", key: "1l4acy" }]
]);
/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */
const ShieldCheck = createLucideIcon("ShieldCheck", [
  [
    "path",
    {
      d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
      key: "oel41y"
    }
  ],
  ["path", { d: "m9 12 2 2 4-4", key: "dzmm74" }]
]);
function formatBytes(bytes) {
  const safe = Math.max(0, Number(bytes) || 0);
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 ** 2) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 ** 3) return `${(safe / 1024 ** 2).toFixed(1)} MB`;
  return `${(safe / 1024 ** 3).toFixed(2)} GB`;
}
function formatAgeDays(days) {
  const safe = Math.max(0, Number(days) || 0);
  if (safe < 1) return "<1 ngày";
  return `${safe.toFixed(1)} ngày`;
}
function formatProtectionReason(reason) {
  if (reason === "active_job") return "Đang xử lý";
  if (reason === "workspace_autosave") return "Workspace đang lưu";
  if (reason === "ksproj") return "Tệp dự án .ksproj";
  return reason ? reason : "Đang sử dụng";
}
const TempCleanupModal = ({ open, onClose }) => {
  const { setStatusBanner, addToast } = useStudioStore(
    useShallow((s) => ({
      setStatusBanner: s.setStatusBanner,
      addToast: s.addToast
    }))
  );
  const [stats, setStats] = reactExports.useState(null);
  const [loading, setLoading] = reactExports.useState(false);
  const [cleaning, setCleaning] = reactExports.useState(false);
  const [includeRecentOrphans, setIncludeRecentOrphans] = reactExports.useState(false);
  const [errorMsg, setErrorMsg] = reactExports.useState(null);
  const [abortedReason, setAbortedReason] = reactExports.useState(null);
  const [cleanResultMsg, setCleanResultMsg] = reactExports.useState(null);
  const fetchStats = reactExports.useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`${API_BASE}/api/system/temp-stats`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Không thể tải thống kê bộ nhớ tạm");
      }
      setStats(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);
  reactExports.useEffect(() => {
    if (!open) return;
    setCleanResultMsg(null);
    setAbortedReason(null);
    setIncludeRecentOrphans(false);
    void fetchStats();
  }, [open, fetchStats]);
  reactExports.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);
  if (!open) return null;
  const recentOrphanCount = stats ? Math.max(0, stats.orphanSessions - stats.orphanOver7DaysCount) : 0;
  const recentOrphanBytes = stats ? Math.max(0, stats.reclaimableBytes - stats.cleanableBytes) : 0;
  const targetBytes = stats ? includeRecentOrphans ? stats.reclaimableBytes : stats.cleanableBytes : 0;
  const handleClean = async () => {
    if (cleaning) return;
    setCleaning(true);
    setErrorMsg(null);
    setAbortedReason(null);
    setCleanResultMsg(null);
    try {
      const res = await fetch(`${API_BASE}/api/system/clean-temp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includeRecentOrphans })
      });
      const data = await res.json();
      if (res.status === 409) {
        const reason = data.abortedReason || data.error || "Dọn bộ nhớ tạm bị hoãn để bảo toàn dự án.";
        setAbortedReason(reason);
        addToast("error", reason);
        return;
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Dọn bộ nhớ tạm thất bại");
      }
      const lockedNote = data.skippedLockedCount && data.skippedLockedCount > 0 ? ` (${data.skippedLockedCount} tệp đang bị khóa bởi tiến trình khác nên được bỏ qua).` : "";
      const summary = `Đã dọn ${data.deletedSessions.length} phiên (${data.deletedFiles} tệp), giải phóng ${formatBytes(
        data.freedBytes
      )}. Bảo toàn ${data.protectedCount} phiên.${lockedNote}`;
      setCleanResultMsg(summary);
      setStatusBanner(summary);
      await fetchStats();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      addToast("error", `Lỗi dọn bộ nhớ tạm: ${msg}`);
    } finally {
      setCleaning(false);
    }
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Dọn bộ nhớ tạm (Temp)",
      className: "ks-modal-backdrop fixed inset-0 flex items-center justify-center p-4",
      style: { zIndex: 105 },
      onClick: onClose,
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs(
        "div",
        {
          onClick: (e) => e.stopPropagation(),
          className: "ks-modal w-full flex flex-col overflow-hidden",
          style: { maxWidth: "660px", maxHeight: "86vh" },
          children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head px-4 py-3 flex items-center justify-between gap-3 shrink-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2.5 min-w-0", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(HardDrive, { className: "w-4 h-4 shrink-0", style: { color: "var(--ks-text-secondary)" } }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("h3", { className: "text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: "Quản lý bộ nhớ tạm (Temp Storage)" }),
                  stats?.tempDir && /* @__PURE__ */ jsxRuntimeExports.jsx("p", { className: "text-[10.5px] ks-mono truncate mt-0.5", style: { color: "var(--ks-text-muted)" }, title: stats.tempDir, children: stats.tempDir })
                ] })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1.5 shrink-0", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "button",
                  {
                    type: "button",
                    onClick: () => void fetchStats(),
                    disabled: loading || cleaning,
                    className: "ks-btn ks-btn-sm disabled:opacity-40",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(RefreshCw, { className: `w-3 h-3 ${loading ? "animate-spin" : ""}` }),
                      "Làm mới"
                    ]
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
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex-1 overflow-y-auto p-4 space-y-3", children: [
              errorMsg && /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "div",
                {
                  className: "p-2.5 rounded text-[11px] flex items-start gap-2",
                  style: {
                    background: "var(--ks-bg-well)",
                    border: "1px solid var(--ks-border)",
                    borderLeft: "3px solid var(--ks-status-err)",
                    color: "var(--ks-text-primary)"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(TriangleAlert, { className: "w-4 h-4 shrink-0 mt-0.5", style: { color: "var(--ks-status-err)" } }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: errorMsg })
                  ]
                }
              ),
              abortedReason && /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "div",
                {
                  className: "p-2.5 rounded text-[11px] flex items-start gap-2",
                  style: {
                    background: "var(--ks-bg-well)",
                    border: "1px solid var(--ks-border)",
                    borderLeft: "3px solid var(--ks-status-err)",
                    color: "var(--ks-text-primary)"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(TriangleAlert, { className: "w-4 h-4 shrink-0 mt-0.5", style: { color: "var(--ks-status-err)" } }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "font-semibold", children: "Đã tạm hoãn dọn bộ nhớ tạm để bảo toàn dự án (HTTP 409)" }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "mt-0.5", style: { color: "var(--ks-text-secondary)" }, children: abortedReason })
                    ] })
                  ]
                }
              ),
              cleanResultMsg && /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "div",
                {
                  className: "p-2.5 rounded text-[11px] flex items-start gap-2",
                  style: {
                    background: "var(--ks-bg-well)",
                    border: "1px solid var(--ks-border)",
                    borderLeft: "3px solid var(--ks-status-ok)",
                    color: "var(--ks-text-primary)"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(CircleCheck, { className: "w-4 h-4 shrink-0 mt-0.5", style: { color: "var(--ks-status-ok)" } }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: cleanResultMsg })
                  ]
                }
              ),
              stats?.warnings && stats.warnings.length > 0 && /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "div",
                {
                  className: "p-2.5 rounded text-[11px] space-y-1",
                  style: {
                    background: "var(--ks-bg-well)",
                    border: "1px solid var(--ks-border)",
                    borderLeft: "3px solid var(--ks-status-warn)",
                    color: "var(--ks-text-secondary)"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "font-semibold flex items-center gap-1.5", style: { color: "var(--ks-text-primary)" }, children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(TriangleAlert, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-status-warn)" } }),
                      "Cảnh báo quét dự án:"
                    ] }),
                    stats.warnings.map((w, idx) => /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[10.5px] leading-snug", children: [
                      "• ",
                      w
                    ] }, idx))
                  ]
                }
              ),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "grid grid-cols-2 gap-2.5", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-well p-2.5 rounded", style: { border: "1px solid var(--ks-border)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px]", style: { color: "var(--ks-text-muted)" }, children: "Tổng dung lượng tạm" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-sm font-semibold mt-0.5 ks-mono ks-tabular", style: { color: "var(--ks-text-primary)" }, children: stats ? formatBytes(stats.totalBytes) : "—" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] mt-0.5 ks-tabular", style: { color: "var(--ks-text-muted)" }, children: stats ? `${stats.totalFiles} tệp · ${stats.totalSessions} phiên` : "Đang tải..." })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-well p-2.5 rounded", style: { border: "1px solid var(--ks-border)", borderLeft: "3px solid var(--ks-status-ok)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[10.5px] flex items-center gap-1.5", style: { color: "var(--ks-text-secondary)" }, children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx(ShieldCheck, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-status-ok)" } }),
                    "Phiên được bảo toàn"
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-sm font-semibold mt-0.5 ks-mono ks-tabular", style: { color: "var(--ks-text-primary)" }, children: stats ? `${stats.protectedSessions} phiên` : "—" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] mt-0.5", style: { color: "var(--ks-text-muted)" }, children: "Đang mở / thuộc .ksproj / đang xử lý — không xóa" })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-well p-2.5 rounded", style: { border: "1px solid var(--ks-border)", borderLeft: "3px solid var(--ks-status-warn)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[10.5px] flex items-center gap-1.5", style: { color: "var(--ks-text-secondary)" }, children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-dot ks-dot-warn" }),
                    "Phiên mồ côi > 7 ngày (An toàn dọn)"
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-sm font-semibold mt-0.5 ks-mono ks-tabular", style: { color: "var(--ks-text-primary)" }, children: stats ? formatBytes(stats.cleanableBytes) : "—" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] mt-0.5 ks-tabular", style: { color: "var(--ks-text-muted)" }, children: stats ? `${stats.orphanOver7DaysCount} phiên quá 7 ngày` : "—" })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-well p-2.5 rounded", style: { border: "1px solid var(--ks-border)", borderLeft: "3px solid var(--ks-accent)" }, children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[10.5px] flex items-center gap-1.5", style: { color: "var(--ks-text-secondary)" }, children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-dot ks-dot-active" }),
                    "Phiên mồ côi gần đây (≤ 7 ngày)"
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-sm font-semibold mt-0.5 ks-mono ks-tabular", style: { color: "var(--ks-text-primary)" }, children: stats ? formatBytes(recentOrphanBytes) : "—" }),
                  /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] mt-0.5 ks-tabular", style: { color: "var(--ks-text-muted)" }, children: stats ? `${recentOrphanCount} phiên · gồm cả tệp tạm gốc nếu có` : "—" })
                ] })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-well rounded overflow-hidden", style: { border: "1px solid var(--ks-border)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "div",
                  {
                    className: "px-3 py-1.5 flex items-center justify-between text-[10.5px] font-semibold",
                    style: { background: "var(--ks-bg-header)", borderBottom: "1px solid var(--ks-border)", color: "var(--ks-text-secondary)" },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tabular", children: [
                        "Danh sách phiên trong thư mục Temp (",
                        stats?.sessions.length ?? 0,
                        ")"
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "font-normal", style: { color: "var(--ks-text-muted)" }, children: "Dung lượng · Độ tuổi" })
                    ]
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "max-h-48 overflow-y-auto", children: !stats || stats.sessions.length === 0 ? /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "p-3 text-center text-[11px]", style: { color: "var(--ks-text-muted)" }, children: loading ? "Đang quét thư mục tạm..." : "Không có phiên session_* nào trong bộ nhớ tạm." }) : stats.sessions.map((sess, idx) => /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "div",
                  {
                    className: "px-3 py-1.5 flex items-center justify-between gap-2 text-[10.5px]",
                    style: {
                      borderBottom: idx < stats.sessions.length - 1 ? "1px solid var(--ks-border-subtle)" : "none"
                    },
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0 flex items-center gap-2", children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono truncate", style: { color: "var(--ks-text-primary)" }, title: sess.name, children: sess.name }),
                        sess.protected ? /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tag ks-tag-ok shrink-0", children: [
                          "Bảo toàn · ",
                          formatProtectionReason(sess.reason)
                        ] }) : sess.ageDays > 7 ? /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-tag ks-tag-warn shrink-0", children: "Mồ côi > 7 ngày" }) : /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-tag shrink-0", children: "Mồ côi ≤ 7 ngày" })
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-mono ks-tabular shrink-0", style: { color: "var(--ks-text-secondary)" }, children: [
                        formatBytes(sess.bytes),
                        " · ",
                        sess.fileCount,
                        " tệp · ",
                        formatAgeDays(sess.ageDays)
                      ] })
                    ]
                  },
                  sess.name
                )) })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("label", { className: "flex items-start gap-2 text-[11px] cursor-pointer select-none", style: { color: "var(--ks-text-secondary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "input",
                  {
                    type: "checkbox",
                    checked: includeRecentOrphans,
                    onChange: (e) => setIncludeRecentOrphans(e.target.checked),
                    className: "mt-0.5",
                    style: { accentColor: "var(--ks-accent)" }
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { children: "Bao gồm cả phiên mồ côi gần đây (≤ 7 ngày) — các dự án đã lưu vẫn được bảo toàn" })
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-foot px-4 py-3 flex items-center justify-between gap-3 shrink-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[11px] ks-tabular", style: { color: "var(--ks-text-muted)" }, children: [
                "Dự kiến giải phóng: ",
                /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono font-semibold", style: { color: "var(--ks-text-primary)" }, children: formatBytes(targetBytes) })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: onClose,
                    className: "ks-btn",
                    children: "Đóng"
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsxs(
                  "button",
                  {
                    type: "button",
                    disabled: cleaning || loading || targetBytes === 0,
                    onClick: () => void handleClean(),
                    className: "ks-btn ks-btn-primary disabled:opacity-40",
                    children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(Trash2, { className: "w-3.5 h-3.5" }),
                      cleaning ? "Đang dọn..." : includeRecentOrphans ? "Dọn toàn bộ mồ côi" : "Dọn phiên > 7 ngày"
                    ]
                  }
                )
              ] })
            ] })
          ]
        }
      )
    }
  );
};
export {
  TempCleanupModal
};
