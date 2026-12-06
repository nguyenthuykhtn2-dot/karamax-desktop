import { u as useStudioStore, a as useShallow, r as reactExports, j as jsxRuntimeExports, m as Flag, X, c as Pause, b as Play, n as RotateCcw, C as CircleCheck, f as LoaderCircle, o as React, A as API_BASE } from "./index-BMfrwukX.js";
function fmtClock(sec) {
  if (sec === null || !Number.isFinite(sec)) return "--:--.--";
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}
function parseTextToStanzas(raw, fallbackGroupSize = 4) {
  const cleaned = (raw || "").replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];
  const blocks = cleaned.split(/\n\s*(?:---+)?\s*\n+/).map(
    (b) => b.split("\n").map((l) => l.replace(/^\[[^\]]+\]\s*/, "").trim()).filter((l) => l && !/^---+$/.test(l))
  ).filter((b) => b.length > 0);
  const finalGroups = [];
  if (blocks.length === 1 && blocks[0].length > fallbackGroupSize + 2) {
    const all = blocks[0];
    for (let i = 0; i < all.length; i += fallbackGroupSize) {
      finalGroups.push(all.slice(i, i + fallbackGroupSize));
    }
  } else {
    for (const blk of blocks) {
      if (blk.length > 10) {
        for (let i = 0; i < blk.length; i += fallbackGroupSize) {
          finalGroups.push(blk.slice(i, i + fallbackGroupSize));
        }
      } else {
        finalGroups.push(blk);
      }
    }
  }
  return finalGroups.map((lines, idx) => ({
    id: idx + 1,
    lines,
    role: "Nam",
    startTime: null,
    endTime: null
  }));
}
const StanzaPlaybackClock = React.memo(() => {
  const currentTime = useStudioStore((s) => s.currentTime);
  return /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono ks-tabular text-sm font-semibold px-2", style: { color: "var(--ks-text-primary)" }, children: fmtClock(currentTime) });
});
const StanzaAnchorModal = () => {
  const {
    isStanzaAnchorOpen,
    openStanzaAnchor,
    customLyricsText,
    lyricsLines,
    duration,
    isPlaying,
    playbackRate,
    setPlayback,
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
      isStanzaAnchorOpen: s.isStanzaAnchorOpen,
      openStanzaAnchor: s.openStanzaAnchor,
      customLyricsText: s.customLyricsText,
      lyricsLines: s.lyricsLines,
      duration: s.duration,
      isPlaying: s.isPlaying,
      playbackRate: s.playbackRate,
      setPlayback: s.setPlayback,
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
  const [step, setStep] = reactExports.useState("edit");
  const [rawText, setRawText] = reactExports.useState("");
  const [stanzas, setStanzas] = reactExports.useState([]);
  const [cursorIdx, setCursorIdx] = reactExports.useState(0);
  const [isBusy, setIsBusy] = reactExports.useState(false);
  const [errorMsg, setErrorMsg] = reactExports.useState("");
  reactExports.useEffect(() => {
    if (!isStanzaAnchorOpen) return;
    setErrorMsg("");
    const seed = (customLyricsText || "").trim() || lyricsLines.map((l) => l.text).filter(Boolean).join("\n");
    setRawText(seed);
    const parsed = parseTextToStanzas(seed, 4);
    setStanzas(parsed);
    setCursorIdx(0);
    setStep(parsed.length > 0 ? "tap" : "edit");
  }, [isStanzaAnchorOpen]);
  const stampNextStanza = reactExports.useCallback(() => {
    const nowSec = Number(Math.max(0, useStudioStore.getState().currentTime).toFixed(2));
    setStanzas((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.map((s) => ({ ...s }));
      if (cursorIdx < next.length) {
        next[cursorIdx].startTime = nowSec;
        if (cursorIdx > 0 && next[cursorIdx - 1].startTime !== null) {
          const prevEnd = Math.max(next[cursorIdx - 1].startTime + 0.5, Number((nowSec - 0.05).toFixed(2)));
          next[cursorIdx - 1].endTime = prevEnd;
        }
      } else {
        const last = next[next.length - 1];
        if (last.startTime !== null) {
          last.endTime = Math.max(last.startTime + 0.8, nowSec);
        }
      }
      return next;
    });
    setCursorIdx((c) => Math.min(stanzas.length, c + 1));
  }, [cursorIdx, stanzas.length]);
  const undoLastStamp = reactExports.useCallback(() => {
    if (cursorIdx <= 0) return;
    const targetIdx = cursorIdx - 1;
    setStanzas(
      (prev) => prev.map((s, idx) => {
        if (idx === targetIdx) {
          return { ...s, startTime: null, endTime: null };
        }
        if (idx === targetIdx - 1) {
          return { ...s, endTime: null };
        }
        return s;
      })
    );
    setCursorIdx(targetIdx);
  }, [cursorIdx]);
  reactExports.useEffect(() => {
    if (!isStanzaAnchorOpen || step !== "tap") return;
    const onKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        stampNextStanza();
      } else if (e.code === "Backspace") {
        e.preventDefault();
        e.stopPropagation();
        undoLastStamp();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isStanzaAnchorOpen, step, stampNextStanza, undoLastStamp]);
  if (!isStanzaAnchorOpen) return null;
  const targetAudio = vocalsPath || currentVideo?.audioSourcePath || "";
  const stampedCount = stanzas.filter((s) => s.startTime !== null).length;
  const handleApplyRawText = (groupSize = 4) => {
    const parsed = parseTextToStanzas(rawText, groupSize);
    setStanzas(parsed);
    setCursorIdx(0);
    if (parsed.length > 0) setStep("tap");
  };
  const handleRunStanzaAlign = async () => {
    if (!targetAudio) {
      setErrorMsg("Chưa có file âm thanh / giọng hát để ép nhịp.");
      return;
    }
    const totalDur = duration > 1 ? duration : currentVideo?.duration || 300;
    const readyStanzas = [];
    for (let i = 0; i < stanzas.length; i++) {
      const s = stanzas[i];
      if (s.startTime === null) continue;
      let et = s.endTime;
      if (et === null || et <= s.startTime + 0.3) {
        const nextStamped = stanzas.slice(i + 1).find((x) => x.startTime !== null);
        et = nextStamped?.startTime ? Math.max(s.startTime + 0.5, Number((nextStamped.startTime - 0.05).toFixed(2))) : Math.min(totalDur, Number((s.startTime + Math.max(4, s.lines.length * 3.8)).toFixed(2)));
      }
      readyStanzas.push({
        startTime: s.startTime,
        endTime: et,
        role: s.role,
        lines: s.lines
      });
    }
    if (readyStanzas.length === 0) {
      setErrorMsg("Cần đánh dấu ít nhất 1 mốc đầu khổ (phím Space) trước khi chạy căn chỉnh.");
      return;
    }
    const originProjectId = activeProjectId;
    setIsBusy(true);
    setErrorMsg("");
    window.dispatchEvent(new CustomEvent("karastudio:pause"));
    setStatusBanner(`Đang căn chỉnh CTC theo ${readyStanzas.length} mốc khổ (±20ms)...`);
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
          stanzas: readyStanzas,
          ctcEngine,
          vocalEngine,
          ktvLeadMs,
          enableDryVocal
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success || !Array.isArray(data.lines)) {
        throw new Error(data.error || "Căn chỉnh theo mốc khổ thất bại");
      }
      applyProjectDataPatch(
        originProjectId,
        { lyricsLines: data.lines },
        {
          recordUndoIfActive: true,
          statusBanner: `Đã căn chỉnh CTC ${data.lines.length} câu theo ${readyStanzas.length} mốc khổ (${data.elapsedSeconds}s).`
        }
      );
      openStanzaAnchor(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStatusBanner(`Lỗi căn chỉnh mốc khổ: ${msg}`);
    } finally {
      setIsBusy(false);
    }
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "stanza-anchor-modal-title",
      className: "ks-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 select-none",
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal w-full max-w-3xl overflow-hidden flex flex-col", style: { maxHeight: "88vh" }, children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head px-4 py-2.5 flex items-center justify-between gap-3 shrink-0", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2.5 min-w-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(Flag, { className: "w-4 h-4 shrink-0", style: { color: "var(--ks-accent-bright)" } }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("div", { id: "stanza-anchor-modal-title", className: "text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: "Đánh dấu mốc đầu khổ (Stanza Anchor · CTC ±20ms)" }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[11px] truncate", style: { color: "var(--ks-text-muted)" }, children: [
                "Nhấn phím ",
                /* @__PURE__ */ jsxRuntimeExports.jsx("kbd", { className: "ks-mono px-1 py-0.5 rounded text-[10px]", style: { background: "var(--ks-bg-well)", border: "1px solid var(--ks-border)", color: "var(--ks-text-primary)" }, children: "Space" }),
                " tại đầu mỗi khổ hát để cố định biên thời gian trước khi chạy CTC"
              ] })
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 shrink-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-seg", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx(
                "button",
                {
                  type: "button",
                  onClick: () => setStep("edit"),
                  className: `ks-seg-item ${step === "edit" ? "is-active" : ""}`,
                  children: "1. Chia khổ lời"
                }
              ),
              /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "button",
                {
                  type: "button",
                  onClick: () => {
                    if (stanzas.length === 0) handleApplyRawText(4);
                    else setStep("tap");
                  },
                  className: `ks-seg-item ks-tabular ${step === "tap" ? "is-active" : ""}`,
                  children: [
                    "2. Đánh dấu (",
                    stampedCount,
                    "/",
                    stanzas.length,
                    ")"
                  ]
                }
              )
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                onClick: () => openStanzaAnchor(false),
                disabled: isBusy,
                className: "ks-btn ks-btn-icon ks-btn-ghost",
                title: "Đóng",
                children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-4 h-4" })
              }
            )
          ] })
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex-1 min-h-0 overflow-y-auto p-4 space-y-3", children: [
          step === "edit" ? /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-2.5", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex flex-wrap items-center justify-between gap-2 text-[11px]", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { style: { color: "var(--ks-text-secondary)" }, children: "Nhập toàn bộ lời bài hát (ngăn cách mỗi khổ bằng dòng trống hoặc chia tự động theo số câu):" }),
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1.5", children: [
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => handleApplyRawText(4),
                    className: "ks-btn ks-btn-sm ks-btn-primary",
                    children: "Chia 4 câu/khổ → Đánh dấu"
                  }
                ),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => handleApplyRawText(8),
                    className: "ks-btn ks-btn-sm",
                    children: "Chia 8 câu/khổ → Đánh dấu"
                  }
                )
              ] })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "textarea",
              {
                value: rawText,
                onChange: (e) => setRawText(e.target.value),
                rows: 14,
                placeholder: "Dán lời bài hát chuẩn theo đúng thứ tự hát trong video (nhấn Enter 2 lần để tách khổ)...",
                className: "ks-textarea w-full leading-relaxed select-text"
              }
            )
          ] }) : /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-3", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "div",
              {
                className: "ks-panel-alt p-3 rounded flex flex-wrap items-center justify-between gap-2.5",
                style: { border: "1px solid var(--ks-border)" },
                children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => window.dispatchEvent(new CustomEvent(isPlaying ? "karastudio:pause" : "karastudio:play")),
                        className: `ks-btn ${isPlaying ? "ks-btn-active" : ""}`,
                        children: [
                          isPlaying ? /* @__PURE__ */ jsxRuntimeExports.jsx(Pause, { className: "w-3.5 h-3.5" }) : /* @__PURE__ */ jsxRuntimeExports.jsx(Play, { className: "w-3.5 h-3.5" }),
                          isPlaying ? "Tạm dừng" : "Phát nhạc"
                        ]
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsx(
                      "button",
                      {
                        type: "button",
                        onClick: () => window.dispatchEvent(
                          new CustomEvent("karastudio:seek", {
                            detail: Math.max(0, useStudioStore.getState().currentTime - 3)
                          })
                        ),
                        className: "ks-btn ks-btn-sm ks-mono",
                        title: "Tua lùi 3 giây",
                        children: "-3s"
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "ks-seg", children: [1, 1.25, 1.5].map((spd) => /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: () => setPlayback({ playbackRate: spd }),
                        className: `ks-seg-item ks-mono ${Math.abs(playbackRate - spd) < 0.05 ? "is-active" : ""}`,
                        children: [
                          spd,
                          "x"
                        ]
                      },
                      spd
                    )) }),
                    /* @__PURE__ */ jsxRuntimeExports.jsx(StanzaPlaybackClock, {})
                  ] }),
                  /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        disabled: cursorIdx <= 0,
                        onClick: undoLastStamp,
                        className: "ks-btn ks-btn-sm disabled:opacity-40",
                        title: "Hoàn tác mốc vừa đánh dấu (Backspace)",
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(RotateCcw, { className: "w-3 h-3" }),
                          "Lùi 1 khổ"
                        ]
                      }
                    ),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs(
                      "button",
                      {
                        type: "button",
                        onClick: stampNextStanza,
                        className: "ks-btn ks-btn-primary",
                        children: [
                          /* @__PURE__ */ jsxRuntimeExports.jsx(Flag, { className: "w-3.5 h-3.5" }),
                          cursorIdx < stanzas.length ? `Space · Đánh dấu Khổ #${cursorIdx + 1}` : "Space · Đánh dấu kết thúc"
                        ]
                      }
                    )
                  ] })
                ]
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "space-y-1.5 overflow-y-auto pr-1", style: { maxHeight: "45vh" }, children: stanzas.map((stz, idx) => {
              const isCurrent = idx === cursorIdx;
              const isDone = stz.startTime !== null;
              return /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "div",
                {
                  onClick: () => setCursorIdx(idx),
                  className: "p-2.5 rounded cursor-pointer flex items-start justify-between gap-3",
                  style: {
                    background: isCurrent ? "rgba(38, 128, 235, 0.10)" : isDone ? "var(--ks-bg-panel-alt)" : "var(--ks-bg-well)",
                    border: isCurrent ? "1px solid var(--ks-accent)" : "1px solid var(--ks-border)",
                    borderLeft: isCurrent ? "3px solid var(--ks-accent)" : isDone ? "3px solid var(--ks-status-ok)" : "3px solid var(--ks-border-subtle)"
                  },
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0 flex-1", children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 mb-1", children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsxs(
                          "span",
                          {
                            className: `ks-tag ks-tabular ${isCurrent ? "ks-tag-accent" : isDone ? "ks-tag-ok" : ""}`,
                            children: [
                              "Khổ #",
                              idx + 1,
                              " (",
                              stz.lines.length,
                              " câu)"
                            ]
                          }
                        ),
                        isDone && /* @__PURE__ */ jsxRuntimeExports.jsx(CircleCheck, { className: "w-3.5 h-3.5 shrink-0", style: { color: "var(--ks-status-ok)" } }),
                        /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[11.5px] font-medium truncate", style: { color: "var(--ks-text-primary)" }, children: stz.lines[0] })
                      ] }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[10.5px] line-clamp-2 leading-relaxed", style: { color: "var(--ks-text-muted)" }, children: stz.lines.slice(1).join(" · ") })
                    ] }),
                    /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1.5 shrink-0", onClick: (e) => e.stopPropagation(), children: [
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "number",
                          step: 0.1,
                          min: 0,
                          placeholder: "Start",
                          value: stz.startTime ?? "",
                          onChange: (e) => {
                            const v = e.target.value === "" ? null : Math.max(0, Number(e.target.value));
                            setStanzas(
                              (prev) => prev.map((x, i) => i === idx ? { ...x, startTime: v } : x)
                            );
                          },
                          className: "ks-input ks-mono ks-tabular text-center",
                          style: { width: "68px", padding: "2px 6px", height: "24px", fontSize: "11px" },
                          title: "Mốc bắt đầu khổ (giây)"
                        }
                      ),
                      /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "text-[10px]", style: { color: "var(--ks-text-muted)" }, children: "–" }),
                      /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "input",
                        {
                          type: "number",
                          step: 0.1,
                          min: 0,
                          placeholder: "Tự động",
                          value: stz.endTime ?? "",
                          onChange: (e) => {
                            const v = e.target.value === "" ? null : Math.max(0, Number(e.target.value));
                            setStanzas(
                              (prev) => prev.map((x, i) => i === idx ? { ...x, endTime: v } : x)
                            );
                          },
                          className: "ks-input ks-mono ks-tabular text-center",
                          style: { width: "68px", padding: "2px 6px", height: "24px", fontSize: "11px" },
                          title: "Mốc kết thúc khổ (giây — để trống sẽ tự lấy theo khổ kế tiếp)"
                        }
                      ),
                      stz.startTime !== null && /* @__PURE__ */ jsxRuntimeExports.jsx(
                        "button",
                        {
                          type: "button",
                          onClick: () => window.dispatchEvent(new CustomEvent("karastudio:seek", { detail: stz.startTime })),
                          className: "ks-btn ks-btn-icon ks-btn-sm",
                          title: "Di chuyển Playhead tới mốc khổ này",
                          children: /* @__PURE__ */ jsxRuntimeExports.jsx(Play, { className: "w-3 h-3" })
                        }
                      )
                    ] })
                  ]
                },
                stz.id
              );
            }) })
          ] }),
          errorMsg && /* @__PURE__ */ jsxRuntimeExports.jsx(
            "div",
            {
              className: "px-3 py-2 rounded text-[11px]",
              style: {
                background: "var(--ks-bg-well)",
                border: "1px solid var(--ks-border)",
                borderLeft: "3px solid var(--ks-status-err)",
                color: "var(--ks-text-primary)"
              },
              children: errorMsg
            }
          )
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-foot px-4 py-2.5 flex items-center justify-between gap-3 shrink-0", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "text-[11px] ks-tabular", style: { color: "var(--ks-text-secondary)" }, children: [
            "Đã đánh dấu: ",
            /* @__PURE__ */ jsxRuntimeExports.jsxs("strong", { style: { color: "var(--ks-text-primary)" }, children: [
              stampedCount,
              "/",
              stanzas.length,
              " khổ"
            ] }),
            " · Engine: ",
            /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-primary)" }, children: ctcEngine === "mms_fa" ? "MMS_FA" : "Wav2Vec2-VN [NT 30K]" })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                disabled: isBusy,
                onClick: () => openStanzaAnchor(false),
                className: "ks-btn",
                children: "Đóng"
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                disabled: isBusy || stampedCount === 0 || !targetAudio,
                onClick: handleRunStanzaAlign,
                className: "ks-btn ks-btn-primary disabled:opacity-45",
                children: [
                  isBusy ? /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { className: "w-3.5 h-3.5 animate-spin" }) : /* @__PURE__ */ jsxRuntimeExports.jsx(CircleCheck, { className: "w-3.5 h-3.5" }),
                  isBusy ? "Đang căn chỉnh CTC..." : "Căn chỉnh CTC theo mốc khổ"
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
  StanzaAnchorModal
};
