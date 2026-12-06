import { u as useStudioStore, a as useShallow, r as reactExports, j as jsxRuntimeExports, h as Crosshair, X, b as Play, f as LoaderCircle, A as API_BASE, getAllPlayableRoles, getRoleAccentColor, makeRolePatch } from "./index-BMfrwukX.js";
function formatClock(sec) {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}
const RegionRealignModal = () => {
  const {
    isRegionRealignOpen,
    regionRealignPreset,
    closeRegionRealign,
    duration,
    vocalsPath,
    currentVideo,
    ctcEngine,
    vocalEngine,
    ktvLeadMs,
    enableDryVocal,
    activeProjectId,
    subtitleStyle,
    lyricsLines,
    replaceLyricsInTimeRange,
    setStatusBanner
  } = useStudioStore(
    useShallow((s) => ({
      isRegionRealignOpen: s.isRegionRealignOpen,
      regionRealignPreset: s.regionRealignPreset,
      closeRegionRealign: s.closeRegionRealign,
      duration: s.duration,
      vocalsPath: s.vocalsPath,
      currentVideo: s.currentVideo,
      ctcEngine: s.ctcEngine,
      vocalEngine: s.vocalEngine,
      ktvLeadMs: s.ktvLeadMs,
      enableDryVocal: s.enableDryVocal,
      activeProjectId: s.activeProjectId,
      subtitleStyle: s.subtitleStyle,
      lyricsLines: s.lyricsLines,
      replaceLyricsInTimeRange: s.replaceLyricsInTimeRange,
      setStatusBanner: s.setStatusBanner
    }))
  );
  const allRoles = reactExports.useMemo(
    () => getAllPlayableRoles(subtitleStyle, lyricsLines),
    [subtitleStyle, lyricsLines]
  );
  const [startSec, setStartSec] = reactExports.useState(0);
  const [endSec, setEndSec] = reactExports.useState(15);
  const [linesText, setLinesText] = reactExports.useState("");
  const [role, setRole] = reactExports.useState("Nam");
  const [isBusy, setIsBusy] = reactExports.useState(false);
  const [errorMsg, setErrorMsg] = reactExports.useState("");
  reactExports.useEffect(() => {
    if (!isRegionRealignOpen) return;
    setErrorMsg("");
    if (regionRealignPreset) {
      setStartSec(Number(Math.max(0, regionRealignPreset.startTime).toFixed(2)));
      setEndSec(Number(Math.max(regionRealignPreset.startTime + 0.35, regionRealignPreset.endTime).toFixed(2)));
      setLinesText(regionRealignPreset.linesText || "");
      setRole(regionRealignPreset.role || "Nam");
    } else {
      const nowSec = useStudioStore.getState().currentTime;
      const st = Math.max(0, Number((nowSec - 0.3).toFixed(2)));
      const et = Math.min(duration > 1 ? duration : st + 16, Number((st + 16).toFixed(2)));
      setStartSec(st);
      setEndSec(et);
      setLinesText("");
      setRole("Nam");
    }
  }, [isRegionRealignOpen, regionRealignPreset, duration]);
  reactExports.useEffect(() => {
    if (!isRegionRealignOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape" && !isBusy) {
        e.preventDefault();
        e.stopPropagation();
        closeRegionRealign();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isRegionRealignOpen, isBusy, closeRegionRealign]);
  if (!isRegionRealignOpen) return null;
  const targetAudio = vocalsPath || currentVideo?.audioSourcePath || "";
  const lineList = linesText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const handleRunRegionCtc = async () => {
    if (!targetAudio) {
      setErrorMsg("Chưa có file âm thanh / giọng hát để ép nhịp.");
      return;
    }
    if (endSec <= startSec + 0.3) {
      setErrorMsg("Thời điểm kết thúc phải lớn hơn thời điểm bắt đầu ít nhất 0.3 giây.");
      return;
    }
    if (lineList.length === 0) {
      setErrorMsg("Hãy nhập hoặc dán ít nhất 1 câu lời vào khung bên dưới.");
      return;
    }
    const originProjectId = activeProjectId;
    setIsBusy(true);
    setErrorMsg("");
    setStatusBanner(`Đang ép nhịp CTC vùng ${formatClock(startSec)} → ${formatClock(endSec)} (${lineList.length} câu)...`);
    try {
      const curSt = useStudioStore.getState();
      const beatAudioPath = curSt.externalBeatTrack?.enabled && curSt.externalBeatTrack?.filePath ? curSt.externalBeatTrack.filePath : curSt.instrumentalPath || currentVideo?.audioSourcePath || void 0;
      const res = await fetch(`${API_BASE}/api/ai/realign-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vocalsPath: vocalsPath || void 0,
          audioPath: currentVideo?.audioSourcePath || void 0,
          instrumentalPath: curSt.instrumentalPath || void 0,
          beatAudioPath,
          startTime: startSec,
          endTime: endSec,
          linesText: lineList,
          role,
          ctcEngine,
          vocalEngine,
          ktvLeadMs,
          enableDryVocal
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success || !Array.isArray(data.lines)) {
        throw new Error(data.error || "Ép nhịp vùng chọn thất bại");
      }
      const normalizedRegionLines = data.lines.map((ln) => ({ ...ln, ...makeRolePatch(role) }));
      replaceLyricsInTimeRange(startSec, endSec, normalizedRegionLines, originProjectId, regionRealignPreset?.sourceLineIndices || null);
      setStatusBanner(
        `Đã căn chỉnh CTC ${data.lines.length} câu trong vùng ${formatClock(startSec)} – ${formatClock(endSec)} (${data.elapsedSeconds}s). Nhấn Ctrl+Z để hoàn tác.`
      );
      closeRegionRealign();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStatusBanner(`Lỗi căn chỉnh vùng chọn: ${msg}`);
    } finally {
      setIsBusy(false);
    }
  };
  const handleAutoTranscribeRegion = async () => {
    if (!targetAudio) {
      setErrorMsg("Chưa có tệp âm thanh hoặc giọng hát để nhận diện.");
      return;
    }
    if (endSec <= startSec + 0.25) {
      setErrorMsg("Thời điểm kết thúc phải lớn hơn thời điểm bắt đầu ít nhất 0.25 giây.");
      return;
    }
    const originProjectId = activeProjectId;
    setIsBusy(true);
    setErrorMsg("");
    setStatusBanner(`Đang nhận diện giọng hát và đối chiếu lời vùng ${formatClock(startSec)} – ${formatClock(endSec)}...`);
    try {
      const curSt = useStudioStore.getState();
      const timedLines = (curSt.lyricsLines || []).filter((ln) => ln && ln.hasTiming !== false && String(ln.text || "").trim());
      const linesBefore = timedLines.filter((ln) => 0.5 * (ln.startTime + ln.endTime) < startSec - 0.12 && ln.endTime <= startSec + 0.45);
      const linesAfter = timedLines.filter((ln) => 0.5 * (ln.startTime + ln.endTime) > endSec + 0.12 && ln.startTime >= endSec - 0.45);
      const prevLineText = linesBefore.length > 0 ? String(linesBefore[linesBefore.length - 1].text || "").trim() : "";
      const prev2LineText = linesBefore.length > 1 ? String(linesBefore[linesBefore.length - 2].text || "").trim() : "";
      const prevLineEndTime = linesBefore.length > 0 && Number.isFinite(linesBefore[linesBefore.length - 1].endTime) ? Number(linesBefore[linesBefore.length - 1].endTime) : void 0;
      const nextLineText = linesAfter.length > 0 ? String(linesAfter[0].text || "").trim() : "";
      const next2LineText = linesAfter.length > 1 ? String(linesAfter[1].text || "").trim() : "";
      const nextLineStartTime = linesAfter.length > 0 && Number.isFinite(linesAfter[0].startTime) ? Number(linesAfter[0].startTime) : void 0;
      const surroundingTexts = [
        ...linesBefore.slice(-3).map((ln) => String(ln.text || "").trim()),
        ...linesAfter.slice(0, 3).map((ln) => String(ln.text || "").trim())
      ].filter(Boolean);
      const beatAudioPath = curSt.externalBeatTrack?.enabled && curSt.externalBeatTrack?.filePath ? curSt.externalBeatTrack.filePath : curSt.instrumentalPath || currentVideo?.audioSourcePath || void 0;
      const res = await fetch(`${API_BASE}/api/ai/transcribe-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vocalsPath: vocalsPath || void 0,
          audioPath: currentVideo?.audioSourcePath || void 0,
          instrumentalPath: curSt.instrumentalPath || void 0,
          beatAudioPath,
          startTime: startSec,
          endTime: endSec,
          fileName: currentVideo?.fileName || void 0,
          lyricSource: curSt.lyricSource || "auto",
          customLyricsText: curSt.customLyricsText || void 0,
          mashupTitlesText: curSt.mashupTitlesText || void 0,
          mashupSegments: Array.isArray(curSt.mashupSegments) && curSt.mashupSegments.length > 0 ? curSt.mashupSegments : void 0,
          smartFuseCustomLyrics: curSt.smartFuseCustomLyrics,
          prevLineText: prevLineText || void 0,
          prev2LineText: prev2LineText || void 0,
          prevLineEndTime,
          nextLineText: nextLineText || void 0,
          next2LineText: next2LineText || void 0,
          nextLineStartTime,
          surroundingTexts: surroundingTexts.length > 0 ? surroundingTexts : void 0,
          role,
          whisperModel: curSt.whisperModel,
          ctcEngine,
          vocalEngine,
          ktvLeadMs,
          enableDryVocal,
          enableForcedAlign: curSt.enableForcedAlign,
          useGeminiAudio: curSt.useGeminiAudio,
          geminiApiKey: curSt.geminiApiKey,
          geminiModel: curSt.geminiModel,
          useElevenLabsScribe: curSt.useElevenLabsScribe,
          elevenLabsApiKey: curSt.elevenLabsApiKey,
          elevenLabsModel: curSt.elevenLabsModel,
          cloudFastSkipCtc: curSt.cloudFastSkipCtc
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success || !Array.isArray(data.lines) || data.lines.length === 0) {
        throw new Error(data.error || "AI không nghe thấy giọng hát trong vùng này.");
      }
      const normWords = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
      const genWords = normWords(data.lines.map((l) => l.text).join(" "));
      let replaceStart = startSec;
      let replaceEnd = endSec;
      if (genWords.length >= 2) {
        const afterEdge = linesAfter[0];
        if (afterEdge && afterEdge.startTime <= endSec + 0.3 && afterEdge.endTime - afterEdge.startTime <= 1.8) {
          const aw = normWords(afterEdge.text);
          if (aw.length >= 2 && aw.length <= genWords.length) {
            const tail = genWords.slice(genWords.length - aw.length);
            const hits = aw.filter((w, i) => w === tail[i]).length;
            if (hits / aw.length >= 0.75) replaceEnd = Math.max(replaceEnd, afterEdge.endTime);
          }
        }
        const beforeEdge = linesBefore[linesBefore.length - 1];
        if (beforeEdge && beforeEdge.endTime >= startSec - 0.3 && beforeEdge.endTime - beforeEdge.startTime <= 1.8) {
          const bw = normWords(beforeEdge.text);
          if (bw.length >= 2 && bw.length <= genWords.length) {
            const head = genWords.slice(0, bw.length);
            const hits = bw.filter((w, i) => w === head[i]).length;
            if (hits / bw.length >= 0.75) replaceStart = Math.min(replaceStart, beforeEdge.startTime);
          }
        }
      }
      const normalizedTranscribed = data.lines.map((ln) => ({ ...ln, ...makeRolePatch(ln.actorName || ln.role || role) }));
      replaceLyricsInTimeRange(replaceStart, replaceEnd, normalizedTranscribed, originProjectId);
      setStatusBanner(
        `Đã nhận diện ${data.lines.length} câu trong vùng ${formatClock(startSec)} – ${formatClock(endSec)} (${data.engineUsed || "ASR"} · ${data.elapsedSeconds}s). Nhấn Ctrl+Z để hoàn tác.`
      );
      closeRegionRealign();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStatusBanner(`Lỗi nhận diện vùng chọn: ${msg}`);
    } finally {
      setIsBusy(false);
    }
  };
  return /* @__PURE__ */ jsxRuntimeExports.jsx(
    "div",
    {
      role: "dialog",
      "aria-modal": "true",
      className: "ks-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 select-none",
      children: /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal w-full max-w-xl overflow-hidden flex flex-col", children: [
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-head px-4 py-2.5 flex items-center justify-between gap-3", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2.5 min-w-0", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(Crosshair, { className: "w-4 h-4 shrink-0", style: { color: "var(--ks-accent-bright)" } }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "min-w-0", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-xs font-semibold truncate", style: { color: "var(--ks-text-primary)" }, children: "Căn chỉnh nhịp vùng chọn (Closed-Window CTC)" }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[11px] truncate", style: { color: "var(--ks-text-muted)" }, children: "Giới hạn căn chỉnh âm vị CTC (±20ms) trong phạm vi thời gian chỉ định" })
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsx(
            "button",
            {
              type: "button",
              onClick: closeRegionRealign,
              disabled: isBusy,
              className: "ks-btn ks-btn-icon ks-btn-ghost",
              title: "Đóng",
              children: /* @__PURE__ */ jsxRuntimeExports.jsx(X, { className: "w-4 h-4" })
            }
          )
        ] }),
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "p-4 space-y-3 text-xs", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-well grid grid-cols-2 gap-3 p-3 rounded", style: { border: "1px solid var(--ks-border)" }, children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-1.5", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between gap-1 text-[11px]", style: { color: "var(--ks-text-secondary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tabular", children: [
                  "Bắt đầu · ",
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono", style: { color: "var(--ks-text-primary)" }, children: formatClock(startSec) })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-1", children: [
                  /* @__PURE__ */ jsxRuntimeExports.jsxs(
                    "button",
                    {
                      type: "button",
                      onClick: () => window.dispatchEvent(new CustomEvent("karastudio:seek", { detail: startSec })),
                      className: "ks-btn ks-btn-sm",
                      title: "Di chuyển Playhead tới mốc bắt đầu",
                      children: [
                        /* @__PURE__ */ jsxRuntimeExports.jsx(Play, { className: "w-2.5 h-2.5" }),
                        "Nghe"
                      ]
                    }
                  ),
                  /* @__PURE__ */ jsxRuntimeExports.jsx(
                    "button",
                    {
                      type: "button",
                      onClick: () => setStartSec(Number(Math.max(0, useStudioStore.getState().currentTime).toFixed(2))),
                      className: "ks-btn ks-btn-sm",
                      title: "Gán theo vị trí Playhead hiện tại",
                      children: "Lấy Playhead"
                    }
                  )
                ] })
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsx(
                "input",
                {
                  type: "number",
                  step: 0.1,
                  min: 0,
                  value: startSec,
                  onChange: (e) => setStartSec(Math.max(0, Number(e.target.value) || 0)),
                  className: "ks-input ks-mono ks-tabular w-full"
                }
              )
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-1.5", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between gap-1 text-[11px]", style: { color: "var(--ks-text-secondary)" }, children: [
                /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "ks-tabular", children: [
                  "Kết thúc · ",
                  /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "ks-mono", style: { color: "var(--ks-text-primary)" }, children: formatClock(endSec) })
                ] }),
                /* @__PURE__ */ jsxRuntimeExports.jsx(
                  "button",
                  {
                    type: "button",
                    onClick: () => setEndSec(Number(Math.max(startSec + 0.5, useStudioStore.getState().currentTime).toFixed(2))),
                    className: "ks-btn ks-btn-sm",
                    title: "Gán theo vị trí Playhead hiện tại",
                    children: "Lấy Playhead"
                  }
                )
              ] }),
              /* @__PURE__ */ jsxRuntimeExports.jsx(
                "input",
                {
                  type: "number",
                  step: 0.1,
                  min: 0.5,
                  value: endSec,
                  onChange: (e) => setEndSec(Math.max(0.5, Number(e.target.value) || 0.5)),
                  className: "ks-input ks-mono ks-tabular w-full"
                }
              )
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center justify-between gap-2 flex-wrap text-[11px]", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2 flex-wrap", children: [
              /* @__PURE__ */ jsxRuntimeExports.jsx("span", { style: { color: "var(--ks-text-secondary)" }, children: "Vai hát:" }),
              /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "ks-seg flex-wrap", "data-region-realign-roles": "true", children: allRoles.map((r) => /* @__PURE__ */ jsxRuntimeExports.jsxs(
                "button",
                {
                  type: "button",
                  "data-region-role-btn": r,
                  onClick: () => setRole(r),
                  className: `ks-seg-item inline-flex items-center gap-1 ${role === r ? "is-active" : ""}`,
                  children: [
                    /* @__PURE__ */ jsxRuntimeExports.jsx("span", { className: "w-1.5 h-1.5 rounded-full shrink-0", style: { backgroundColor: getRoleAccentColor(r, subtitleStyle) } }),
                    r
                  ]
                },
                r
              )) })
            ] }),
            /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-mono ks-tabular text-[11px]", style: { color: "var(--ks-text-secondary)" }, children: [
              "Thời lượng: ",
              /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "font-semibold", style: { color: "var(--ks-text-primary)" }, children: [
                Math.max(0, endSec - startSec).toFixed(2),
                "s"
              ] }),
              " · ",
              /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "font-semibold", style: { color: "var(--ks-text-primary)" }, children: [
                lineList.length,
                " câu"
              ] })
            ] })
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "space-y-1.5", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "text-[11px] font-medium", style: { color: "var(--ks-text-secondary)" }, children: "Lời bài hát trong vùng chọn (mỗi câu 1 dòng):" }),
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "textarea",
              {
                value: linesText,
                onChange: (e) => setLinesText(e.target.value),
                rows: 8,
                placeholder: "Đôi ta lựa chọn buông tay\nBuông câu từ không áy náy\nQuên câu hẹn thề năm ấy\nSẽ giữ lấy nhau đến tận sau này...",
                className: "ks-textarea w-full resize-y leading-relaxed select-text"
              }
            )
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
        /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "ks-modal-foot px-4 py-2.5 flex items-center justify-between gap-3", children: [
          /* @__PURE__ */ jsxRuntimeExports.jsxs("span", { className: "text-[11px] ks-tabular", style: { color: "var(--ks-text-muted)" }, children: [
            "Engine: ",
            /* @__PURE__ */ jsxRuntimeExports.jsx("strong", { style: { color: "var(--ks-text-secondary)" }, children: ctcEngine === "mms_fa" ? "MMS_FA" : "Wav2Vec2-VN [NT 30K]" }),
            " · Đón nhịp ",
            ktvLeadMs,
            "ms"
          ] }),
          /* @__PURE__ */ jsxRuntimeExports.jsxs("div", { className: "flex items-center gap-2", children: [
            /* @__PURE__ */ jsxRuntimeExports.jsx(
              "button",
              {
                type: "button",
                disabled: isBusy,
                onClick: closeRegionRealign,
                className: "ks-btn",
                children: "Hủy"
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                disabled: isBusy || !targetAudio,
                onClick: handleAutoTranscribeRegion,
                title: "Tự động nhận diện giọng hát và tạo phụ đề trong phạm vi thời gian đã chọn",
                className: "ks-btn disabled:opacity-45",
                children: [
                  isBusy && /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { className: "w-3.5 h-3.5 animate-spin" }),
                  "Nhận diện tự động"
                ]
              }
            ),
            /* @__PURE__ */ jsxRuntimeExports.jsxs(
              "button",
              {
                type: "button",
                disabled: isBusy || lineList.length === 0 || !targetAudio,
                onClick: handleRunRegionCtc,
                className: "ks-btn ks-btn-primary disabled:opacity-45",
                children: [
                  isBusy ? /* @__PURE__ */ jsxRuntimeExports.jsx(LoaderCircle, { className: "w-3.5 h-3.5 animate-spin" }) : /* @__PURE__ */ jsxRuntimeExports.jsx(Crosshair, { className: "w-3.5 h-3.5" }),
                  isBusy ? "Đang căn chỉnh..." : "Căn chỉnh CTC"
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
  RegionRealignModal
};
