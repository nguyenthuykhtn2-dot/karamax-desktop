// Karamax UI Brand Override Addon (keeps frozen renderer bundle untouched)
(function initKaramaxBrandOverride() {
  "use strict";

  const BRAND_NAME = "Karamax";
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "INPUT", "TEXTAREA", "NOSCRIPT"]);

  function rewriteBrandText(raw) {
    if (typeof raw !== "string" || !/karastudio/i.test(raw)) return raw;
    // Never rewrite filesystem paths or internal identifiers (e.g. KaraStudioAI_Data, KaraStudio_Output)
    if (/[\\/]/.test(raw) || /KaraStudio(?:AI_Data|_Output|_Audio|_CapCut)/i.test(raw)) {
      return raw;
    }
    let next = raw;
    next = next.replace(/KaraStudio\s*[—–-]\s*Karamax\s+Workstation/gi, "Karamax — Karaoke Workstation");
    next = next.replace(/\bKaraStudio\s+AI\b/gi, BRAND_NAME);
    next = next.replace(/\bKaraStudio\b/gi, BRAND_NAME);
    return next;
  }

  function processTextNode(node) {
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    const parent = node.parentElement;
    if (parent && SKIP_TAGS.has(parent.tagName)) return;
    const cur = node.nodeValue;
    if (!cur || !/karastudio/i.test(cur)) return;
    const next = rewriteBrandText(cur);
    if (next !== cur) {
      node.nodeValue = next;
    }
  }

  function processElementAttrs(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE || SKIP_TAGS.has(el.tagName)) return;
    for (const attr of ["title", "aria-label", "placeholder"]) {
      const val = el.getAttribute(attr);
      if (val && /karastudio/i.test(val)) {
        const next = rewriteBrandText(val);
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
      document.title = rewriteBrandText(document.title);
    }
  }

  function start() {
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

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
