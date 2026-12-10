// Karamax UI Brand & Commercial Model Hygiene Addon
// Keeps the frozen renderer bundle untouched while ensuring:
//  1) All visible UI branding reads "Karamax" (preserving filesystem paths & internal keys)
//  2) Removed non-commercial CTC options (Meta MMS_FA, Lyric-Align Large-VI) are hidden
//  3) All AI engine dropdowns display personalized Karamax product names:
//     - Stem:  Karamax Stem Auto / Karamax Stem Studio HD (GPU) / Karamax Stem Lite (CPU)
//     - Voice: Karamax Voice VN Pro (Chuyên Tiếng Việt) / Karamax Voice Global (Đa ngôn ngữ)
//     - Sync:  Karamax Sync Pro — Tự động (±14ms) / Karamax Sync VN Pro (±14ms)
(function initKaramaxUiAddon() {
  "use strict";

  const BRAND_NAME = "Karamax";
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "INPUT", "TEXTAREA", "NOSCRIPT"]);
  const REMOVED_CTC_VALUES = new Set(["mms_fa", "lyric_align_vi", "sherpa-vi-30m"]);
  const REMOVED_ASR_VALUES = new Set([
    "medium",
    "small",
    "qwen3-asr-1.7b-lyrics-vi",
    "phowhisper-medium",
    "phowhisper-large",
    "sherpa-vi-30m"
  ]);

  const STEM_OPTION_LABELS = {
    "auto": "Karamax Stem Auto (Tự chọn GPU/CPU)",
    "roformer": "Karamax Stem Studio HD (GPU)",
    "mdx": "Karamax Stem Lite (GPU / CPU)",
    "spleeter": "Karamax Stem Siêu nhanh (CPU)"
  };
  const ASR_OPTION_LABELS = {
    "large-v3-turbo": "Karamax Voice VN Pro (Chuyên Tiếng Việt)",
    "large-v3": "Karamax Voice Global (Đa ngôn ngữ)"
  };
  const CTC_OPTION_LABELS = {
    "auto": "Karamax Sync Auto (VN + Quốc tế)",
    "wav2vec2_vi": "Karamax Sync VN Pro (Chuyên Tiếng Việt)",
    "qwen3_global": "Karamax Sync Global (11 ngôn ngữ quốc tế)"
  };

  function injectCommercialFilterCss() {
    if (document.getElementById("karamax-ui-hygiene-style")) return;
    const style = document.createElement("style");
    style.id = "karamax-ui-hygiene-style";
    style.textContent = [
      'option[value="mms_fa"],',
      'option[value="lyric_align_vi"],',
      'option[value="sherpa-vi-30m"],',
      'select:has(option[value="large-v3-turbo"]) option[value="medium"],',
      'select:has(option[value="large-v3-turbo"]) option[value="small"],',
      'select:has(option[value="large-v3-turbo"]) option[value="qwen3-asr-1.7b-lyrics-vi"],',
      'select:has(option[value="large-v3-turbo"]) option[value="phowhisper-medium"],',
      'select:has(option[value="large-v3-turbo"]) option[value="phowhisper-large"],',
      'button[title*="(.kax"] {',
      "  display: none !important;",
      "}",
      ".ks-menu {",
      "  min-width: 248px;",
      "}",
      'header.ks-header .w-\\[18px\\].h-\\[18px\\] {',
      "  width: 20px !important;",
      "  height: 20px !important;",
      "  border-radius: 4px !important;",
      "  background-color: transparent !important;",
      '  background-image: url("./assets/karamax-icon.png") !important;',
      "  background-size: cover !important;",
      "  background-position: center !important;",
      "  background-repeat: no-repeat !important;",
      "}",
      'header.ks-header .w-\\[18px\\].h-\\[18px\\] svg {',
      "  display: none !important;",
      "}",
      'div[role="dialog"][aria-label*="bộ nhớ"] .ks-modal-head p.ks-mono,',
      'div[role="dialog"][aria-label*="Temp"] .ks-modal-head p.ks-mono,',
      'div[role="dialog"][aria-label*="Cache"] .ks-modal-head p.ks-mono {',
      "  display: none !important;",
      "}",
      'div.shrink-0.select-none.z-40:has(.ks-modal-backdrop) {',
      "  position: relative !important;",
      "  z-index: 10050 !important;",
      "}",
      ".ks-modal-backdrop {",
      "  z-index: 10050 !important;",
      "}",
      '.ks-modal-backdrop[style*="z-index: 105"],',
      '.ks-modal-backdrop[style*="z-index:105"] {',
      "  z-index: 10060 !important;",
      "}",
      '.ks-modal-backdrop[style*="z-index: 60"],',
      '.ks-modal-backdrop[style*="z-index:60"] {',
      "  z-index: 10080 !important;",
      "}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function rewriteUiText(raw) {
    if (typeof raw !== "string") return raw;
    if (!/karastudio|mms_fa|meta\s+mms|lyric-align|wav2vec2|roformer\s+gpu\s*\/\s*mdx|whisper\s+large-v3|\.KAX|After Effects|file dự án \(\.ksproj\)|Lưu Karamax \(\.kmx|mồ côi|bộ nhớ tạm|Temp Storage|thư mục Temp|Dọn phiên >|Đang dọn\.\.\.|Phiên được bảo toàn|Tổng dung lượng tạm|tệp tạm gốc|thư mục tạm|phiên quá 7 ngày|Bảo toàn · /i.test(raw)) {
      return raw;
    }
    // Never rewrite filesystem paths or internal identifiers (e.g. KaraStudioAI_Data, KaraStudio_Output)
    if (/[\\/]/.test(raw) && !/RoFormer\s+GPU\s*\/\s*MDX|\.KMX\s*\/\s*\.KAX|Premiere\s*\/\s*After Effects|Lưu Karamax \(\.kmx/i.test(raw)) {
      return raw;
    }
    if (/KaraStudio(?:AI_Data|_Output|_Audio|_CapCut)/i.test(raw)) {
      return raw;
    }
    let next = raw;
    next = next.replace(/KaraStudio\s*[—–-]\s*Karamax\s+Workstation/gi, "Karamax — Karaoke Workstation");
    next = next.replace(/\bKaraStudio\s+AI\b/gi, BRAND_NAME);
    next = next.replace(/\bKaraStudio\b/gi, BRAND_NAME);
    next = next.replace(/RoFormer\s+GPU\s*\/\s*MDX/gi, "Karamax Stem HD / Lite");
    next = next.replace(/Whisper\s+Large-v3-Turbo\s*\[NT\]/gi, "Karamax Voice VN Pro");
    next = next.replace(/Whisper\s+Large-v3/gi, "Karamax Voice Global");
    next = next.replace(/Wav2Vec2-VN\s*\[NT(?:\s*30K)?\]/gi, "Karamax Sync Pro");
    next = next.replace(/Meta\s+MMS_FA\s+CTC/gi, "Karamax Sync Pro");
    next = next.replace(/\bMMS_FA\s+CTC\b/gi, "Karamax Sync Pro");
    next = next.replace(/\bMeta\s+MMS_FA\b/gi, "Karamax Sync Pro");
    next = next.replace(/\bMMS_FA\b/gi, "Karamax Sync Pro");
    next = next.replace(/\bWav2Vec2-VN\b/gi, "Karamax Sync Pro");
    // Streamline File menu labels: merge Save/Export Project & unify Subtitle Export (.KMX/.ASS/.LRC/.SRT)
    next = next.replace(/Xuất file dự án \(\.ksproj\)\.\.\./gi, "Lưu dự án (.ksproj)...");
    next = next.replace(/Mở file dự án \(\.ksproj\)\.\.\./gi, "Mở dự án (.ksproj)...");
    next = next.replace(/\(\.KMX\s*\/\s*\.KAX\s*\/\s*\.KAS\s*\/\s*\.ASS\s*\/\s*\.LRC\s*\/\s*\.SRT\)/gi, "(.KMX / .ASS / .LRC / .SRT)");
    next = next.replace(/Lưu Karamax \(\.kmx — Premiere \/ After Effects\)\.\.\./gi, "Xuất phụ đề (.KMX / .ASS / .LRC / .SRT)...");
    next = next.replace(/Cài Plugin Adobe \(Premiere \/ After Effects\)\.\.\./gi, "Cài Plugin Adobe (Premiere / AE)...");
    // Professional Cache Manager wording (replace dev jargon "mồ côi" / "Temp Storage")
    next = next.replace(/Quản lý bộ nhớ tạm \(Temp Storage\)/gi, "Quản lý bộ nhớ đệm (Cache)");
    next = next.replace(/Dọn bộ nhớ tạm \(Temp\)/gi, "Quản lý bộ nhớ đệm (Cache)");
    next = next.replace(/Tổng dung lượng tạm/gi, "Tổng dung lượng bộ nhớ đệm");
    next = next.replace(/Phiên được bảo toàn/gi, "Dự án đang sử dụng");
    next = next.replace(/Phiên mồ côi > 7 ngày \(An toàn dọn\)/gi, "Cache cũ > 7 ngày (An toàn xóa)");
    next = next.replace(/Phiên mồ côi gần đây \(≤ 7 ngày\)/gi, "Cache không còn dùng (≤ 7 ngày)");
    next = next.replace(/Danh sách phiên trong thư mục Temp \(/gi, "Danh sách dữ liệu bộ nhớ đệm (");
    next = next.replace(/Bao gồm cả phiên mồ côi gần đây \(≤ 7 ngày\) — các dự án đã lưu vẫn được bảo toàn/gi, "Bao gồm cả cache gần đây (≤ 7 ngày) — các dự án đang mở và đã lưu vẫn được giữ nguyên");
    next = next.replace(/Dọn toàn bộ mồ côi/gi, "Xóa toàn bộ Cache");
    next = next.replace(/Dọn phiên > 7 ngày/gi, "Xóa Cache > 7 ngày");
    next = next.replace(/Đang dọn\.\.\./gi, "Đang xóa...");
    next = next.replace(/Mồ côi > 7 ngày/gi, "Cache cũ > 7 ngày");
    next = next.replace(/Mồ côi ≤ 7 ngày/gi, "Cache ≤ 7 ngày");
    next = next.replace(/Bảo toàn · /g, "Đang dùng · ");
    next = next.replace(/phiên · gồm cả tệp tạm gốc nếu có/gi, "mục · gồm cả tệp đệm khác nếu có");
    next = next.replace(/phiên quá 7 ngày/gi, "mục quá 7 ngày");
    next = next.replace(/Đang quét thư mục tạm\.\.\./gi, "Đang quét bộ nhớ đệm...");
    next = next.replace(/Không có phiên session_\* nào trong bộ nhớ tạm\./gi, "Bộ nhớ đệm hiện đang trống.");
    next = next.replace(/Đã tạm hoãn dọn bộ nhớ tạm để bảo toàn dự án \(HTTP 409\)/gi, "Đã tạm hoãn xóa bộ nhớ đệm để bảo toàn dự án");
    next = next.replace(/Dọn bộ nhớ tạm bị hoãn để bảo toàn dự án\./gi, "Tạm hoãn xóa bộ nhớ đệm để bảo toàn dự án.");
    next = next.replace(/Không thể tải thống kê bộ nhớ tạm/gi, "Không thể tải thông tin bộ nhớ đệm");
    next = next.replace(/Dọn bộ nhớ tạm thất bại/gi, "Xóa bộ nhớ đệm thất bại");
    next = next.replace(/Lỗi dọn bộ nhớ tạm:/gi, "Lỗi xóa bộ nhớ đệm:");
    return next;
  }

  function hideOption(opt) {
    if (!opt.hidden) opt.hidden = true;
    if (!opt.disabled) opt.disabled = true;
    if (opt.style.display !== "none") opt.style.display = "none";
  }

  function setOptionLabel(opt, label) {
    if (opt.textContent !== label) {
      opt.textContent = label;
    }
  }

  function sanitizeSelectElement(sel) {
    if (!sel || sel.tagName !== "SELECT") return;
    const isStemSelect = Boolean(sel.querySelector('option[value="roformer"]'));
    const isAsrSelect = Boolean(sel.querySelector('option[value="large-v3-turbo"]'));
    const isCtcSelect = Boolean(sel.querySelector('option[value="wav2vec2_vi"]'));
    if (isStemSelect && !sel.querySelector('option[value="spleeter"]')) {
      const fastOpt = document.createElement("option");
      fastOpt.value = "spleeter";
      fastOpt.textContent = STEM_OPTION_LABELS.spleeter;
      sel.appendChild(fastOpt);
      try {
        const rpKey = Object.keys(sel).find((k) => k.startsWith("__reactProps$"));
        if (rpKey && String(sel[rpKey]?.value || "").trim().toLowerCase() === "spleeter") {
          sel.value = "spleeter";
        }
      } catch {
        // ignore
      }
    }
    if (isCtcSelect && !sel.querySelector('option[value="qwen3_global"]')) {
      const globalOpt = document.createElement("option");
      globalOpt.value = "qwen3_global";
      globalOpt.textContent = CTC_OPTION_LABELS.qwen3_global;
      sel.appendChild(globalOpt);
    }
    const options = sel.querySelectorAll("option");

    for (const opt of options) {
      const val = String(opt.getAttribute("value") || opt.value || "").trim().toLowerCase();
      if (REMOVED_CTC_VALUES.has(val)) {
        hideOption(opt);
      } else if (isAsrSelect && REMOVED_ASR_VALUES.has(val)) {
        hideOption(opt);
      } else if (isStemSelect && STEM_OPTION_LABELS[val]) {
        setOptionLabel(opt, STEM_OPTION_LABELS[val]);
      } else if (isAsrSelect && ASR_OPTION_LABELS[val]) {
        setOptionLabel(opt, ASR_OPTION_LABELS[val]);
      } else if (isCtcSelect && CTC_OPTION_LABELS[val]) {
        setOptionLabel(opt, CTC_OPTION_LABELS[val]);
      }
    }

    const curVal = String(sel.value || "").trim().toLowerCase();
    if (isAsrSelect && REMOVED_ASR_VALUES.has(curVal)) {
      const fallback = sel.querySelector('option[value="large-v3-turbo"]');
      if (fallback) {
        sel.value = fallback.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } else if (isCtcSelect && REMOVED_CTC_VALUES.has(curVal)) {
      const fallback = sel.querySelector('option[value="auto"], option[value="wav2vec2_vi"]');
      if (fallback) {
        sel.value = fallback.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  }

  function processTextNode(node) {
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const parent = node.parentElement;
    if (parent && (SKIP_TAGS.has(parent.tagName) || parent.tagName === "OPTION")) return;
    const cur = node.nodeValue;
    if (!cur) return;
    const next = rewriteUiText(cur);
    if (next !== cur) {
      node.nodeValue = next;
    }
  }

  function processElementAttrs(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || SKIP_TAGS.has(el.tagName)) return;
    if (el.tagName === "BUTTON") {
      const btnTxt = String(el.textContent || "").trim();
      if (/Bản đồ Khổ Hát|Chấm Mốc Đầu Khổ/i.test(btnTxt)) {
        if (!el.hidden) el.hidden = true;
        if (!el.disabled) el.disabled = true;
        if (el.style.display !== "none") el.style.display = "none";
        return;
      }
    }
    if (el.tagName === "SELECT") {
      sanitizeSelectElement(el);
      return;
    }
    if (el.tagName === "OPTION") {
      if (el.parentElement && el.parentElement.tagName === "SELECT") {
        sanitizeSelectElement(el.parentElement);
      }
      return;
    }
    for (const attr of ["title", "aria-label", "placeholder"]) {
      const val = el.getAttribute(attr);
      if (val) {
        const next = rewriteUiText(val);
        if (next !== val) el.setAttribute(attr, next);
      }
    }
  }

  function walkSubtree(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      processTextNode(root);
      return;
    }
    if (root.nodeType === Node.ELEMENT_NODE) {
      processElementAttrs(root);
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let current = walker.nextNode();
    while (current) {
      if (current.nodeType === Node.TEXT_NODE) processTextNode(current);
      else if (current.nodeType === Node.ELEMENT_NODE) processElementAttrs(current);
      current = walker.nextNode();
    }
  }

  function syncDocumentTitle() {
    if (document.title && /karastudio/i.test(document.title)) {
      document.title = rewriteUiText(document.title);
    }
  }

  function start() {
    injectCommercialFilterCss();
    syncDocumentTitle();
    const target = document.getElementById("root") || document.body;
    if (!target) return;
    walkSubtree(target);

    const observer = new MutationObserver((mutations) => {
      syncDocumentTitle();
      for (const m of mutations) {
        if (m.type === "characterData") {
          processTextNode(m.target);
        } else if (m.type === "attributes" && m.target) {
          processElementAttrs(m.target);
        } else if (m.type === "childList") {
          for (const added of m.addedNodes) {
            walkSubtree(added);
          }
        }
      }
    });

    observer.observe(target, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["title", "aria-label", "placeholder"]
    });
  }

  injectCommercialFilterCss();
  // Early capture-phase hooks registered BEFORE index-BMfrwukX.js & all addons
  // so custom shortcuts (keymapEngine.js) and smooth color picker throttling always intercept first.
  window.addEventListener(
    "keydown",
    function kmxKeymapEarlyGate(ev) {
      if (typeof window.__kmxHandleKeymapEvent === "function") {
        window.__kmxHandleKeymapEvent(ev);
      }
    },
    true
  );
  window.addEventListener(
    "input",
    function kmxColorInputEarlyGate(ev) {
      if (typeof window.__kmxHandleColorInput === "function") {
        window.__kmxHandleColorInput(ev);
      }
    },
    true
  );
  window.addEventListener(
    "change",
    function kmxColorChangeEarlyGate(ev) {
      if (typeof window.__kmxHandleColorFinal === "function") {
        window.__kmxHandleColorFinal(ev);
      }
    },
    true
  );
  window.addEventListener(
    "blur",
    function kmxColorBlurEarlyGate(ev) {
      if (typeof window.__kmxHandleColorFinal === "function") {
        window.__kmxHandleColorFinal(ev);
      }
    },
    true
  );
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
