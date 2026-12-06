// Karamax UI Brand & Commercial Model Hygiene Addon
// Keeps the frozen renderer bundle untouched while ensuring:
//  1) All visible UI branding reads "Karamax" (preserving filesystem paths & internal keys)
//  2) Removed non-commercial models (Meta MMS_FA, Lyric-Align Large-VI, Sherpa-ONNX) are hidden from dropdowns
(function initKaramaxUiAddon() {
  "use strict";

  const BRAND_NAME = "Karamax";
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "INPUT", "TEXTAREA", "NOSCRIPT"]);
  const REMOVED_OPTION_VALUES = new Set(["mms_fa", "lyric_align_vi", "sherpa-vi-30m"]);

  // Inject CSS immediately so removed <option>s never flash in any <select>
  function injectCommercialFilterCss() {
    if (document.getElementById("karamax-ui-hygiene-style")) return;
    const style = document.createElement("style");
    style.id = "karamax-ui-hygiene-style";
    style.textContent = [
      'option[value="mms_fa"],',
      'option[value="lyric_align_vi"],',
      'option[value="sherpa-vi-30m"] {',
      "  display: none !important;",
      "}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function rewriteUiText(raw) {
    if (typeof raw !== "string") return raw;
    if (!/karastudio|mms_fa|meta\s+mms|lyric-align/i.test(raw)) return raw;
    // Never rewrite filesystem paths or internal identifiers (e.g. KaraStudioAI_Data, KaraStudio_Output)
    if (/[\\/]/.test(raw) || /KaraStudio(?:AI_Data|_Output|_Audio|_CapCut)/i.test(raw)) {
      return raw;
    }
    let next = raw;
    next = next.replace(/KaraStudio\s*[—–-]\s*Karamax\s+Workstation/gi, "Karamax — Karaoke Workstation");
    next = next.replace(/\bKaraStudio\s+AI\b/gi, BRAND_NAME);
    next = next.replace(/\bKaraStudio\b/gi, BRAND_NAME);
    next = next.replace(/Meta\s+MMS_FA\s+CTC/gi, "Wav2Vec2-VN [NT] CTC");
    next = next.replace(/\bMMS_FA\s+CTC\b/gi, "Wav2Vec2-VN [NT] CTC");
    next = next.replace(/\bMeta\s+MMS_FA\b/gi, "Wav2Vec2-VN [NT]");
    next = next.replace(/\bMMS_FA\b/gi, "Wav2Vec2-VN [NT]");
    return next;
  }

  function sanitizeOptionElement(el) {
    if (!el || el.tagName !== "OPTION") return;
    const val = String(el.getAttribute("value") || el.value || "").trim().toLowerCase();
    if (!REMOVED_OPTION_VALUES.has(val)) return;
    if (!el.hidden) el.hidden = true;
    if (!el.disabled) el.disabled = true;
    el.style.display = "none";

    // If parent <select> still holds a removed non-commercial value from legacy storage, switch cleanly to "auto"
    const sel = el.parentElement;
    if (sel && sel.tagName === "SELECT" && REMOVED_OPTION_VALUES.has(String(sel.value || "").trim().toLowerCase())) {
      const fallback = sel.querySelector('option[value="auto"], option[value="wav2vec2_vi"], option[value="large-v3-turbo"]');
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
    if (el.tagName === "OPTION") {
      sanitizeOptionElement(el);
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
      attributeFilter: ["title", "aria-label", "placeholder", "value"]
    });
  }

  injectCommercialFilterCss();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
