// Karamax Pro Diamond Badge Addon (Major Sections Only — Minimal & Clean)
// Displays a crisp mini faceted golden-amber diamond icon ONLY on major top-level Pro features
// so the workspace stays calm and uncluttered (full paywall enforcement remains active in entitlementPolicy.mjs).
// Pure attribute tagging (`data-kmx-pro-badge="true"`) + CSS `::after` SVG — ZERO React VDOM mutation.

const BADGE_ATTR = "data-kmx-pro-badge";
const OPT_TAG_ATTR = "data-kmx-pro-opt";
const PRO_TOOLTIP = "Tính năng Karamax Pro";

// Major top-level TreeGroup sections ONLY in Thuộc tính (no micro sub-rows or nested child checkboxes)
const PRO_TREE_TITLES = new Set([
  "Bộ tiêu đề mở đầu (Intro)",
  "Lớp nền & Sóng nhạc",
  "Chuyển cảnh ra / vào"
]);

// Major top-level Pro menu items ONLY in Tệp & Công cụ portals
const PRO_MENU_PATTERNS = [
  /Xuất sang CapCut/i,
  /Phụ đề Karamax\s*\(\.KMX/i,
  /Xuất phụ đề\s*\(\.KMX/i,
  /AI Tách Beat\s*&\s*Tạo Sub/i,
  /Cài Plugin Adobe/i
];

// Major primary Pro CTA buttons ONLY (skip secondary split buttons & timeline utility buttons)
const PRO_BUTTON_PATTERNS = [
  /^Tự động tách nhạc & khớp phụ đề$/i,
  /^(Xuất|Đẩy) sang CapCut/i,
  /^Xuất hàng loạt$/i,
  /^Nâng cấp Pro$/i
];

// Subtle ◆ indicator inside Pro <option> items only (no golden badge added to field labels)
function isProOption(opt, sel) {
  if (!opt) return false;
  const val = String(opt.value || "").toLowerCase();
  const txt = String(opt.textContent || "").trim();
  if (/^Xuất (Video|Âm thanh)\b/i.test(txt)) return false;
  if (sel?.hasAttribute?.("data-kmx-export-mode-select")) {
    return val === "capcut" || /^Xuất sang CapCut/i.test(txt);
  }
  if (val === "capcut" || /^Xuất sang CapCut/i.test(txt)) return true;
  if (val === "60" || /\b60\s*fps\b/i.test(txt)) return true;
  if (val === "prores" || val.includes("alpha") || /\b(prores|alpha|qtrle)\b/i.test(txt)) return true;
  if (
    val.includes("2k") ||
    val.includes("4k") ||
    val.includes("2160") ||
    val.includes("1440") ||
    /\b(2K|4K)\b/i.test(txt)
  ) {
    return true;
  }
  return false;
}

function setProBadge(el, active = true) {
  if (!el || el.nodeType !== 1) return;
  if (active) {
    if (el.getAttribute(BADGE_ATTR) !== "true") {
      el.setAttribute(BADGE_ATTR, "true");
    }
    if (!el.title) {
      el.title = PRO_TOOLTIP;
    }
  } else if (el.getAttribute(BADGE_ATTR) === "true") {
    el.removeAttribute(BADGE_ATTR);
  }
}

function annotateMenus() {
  const menuItems = document.querySelectorAll(".kmx-fm-item, .kmx-tm-item");
  for (const btn of menuItems) {
    const labelSpan = btn.querySelector(":scope > span:first-child") || btn;
    const txt = String(labelSpan.textContent || "").trim();
    if (PRO_MENU_PATTERNS.some((rx) => rx.test(txt))) {
      setProBadge(labelSpan, true);
    }
  }
}

function annotatePropertiesTree() {
  // Major top-level KaramaxTreeGroup headers ONLY
  const treeHeaders = document.querySelectorAll('div[class*="h-[26px]"][class*="cursor-pointer"]');
  for (const hdr of treeHeaders) {
    const spans = hdr.querySelectorAll("span");
    for (const sp of spans) {
      const txt = String(sp.textContent || "").trim();
      if (PRO_TREE_TITLES.has(txt)) {
        setProBadge(sp, true);
      }
    }
  }
}

function annotateButtonsAndPills() {
  const buttons = document.querySelectorAll("button");
  for (const btn of buttons) {
    if (btn.classList.contains("kmx-fm-item") || btn.classList.contains("kmx-tm-item")) continue;
    const txt = String(btn.textContent || "").replace(/\s+/g, " ").trim();
    if (!txt || txt.length > 60) continue;
    if (PRO_BUTTON_PATTERNS.some((rx) => rx.test(txt))) {
      setProBadge(btn, true);
    }
  }

  // Only primary PRO plan pill (skip individual feature lock tags inside paywall list)
  const proTags = document.querySelectorAll(".kmx-acc-plan.is-pro");
  for (const tag of proTags) {
    setProBadge(tag, true);
  }
}

function annotateExportSelects() {
  const selects = document.querySelectorAll("select");
  for (const sel of selects) {
    // CapCut section already carries the Pro diamond on the mode & primary export button — keep its sub-dropdowns clean!
    if (sel.closest('[data-capcut-export-section="true"]')) continue;
    for (const opt of sel.options) {
      if (isProOption(opt, sel)) {
        const cur = String(opt.textContent || "");
        if (!cur.includes("◆")) {
          opt.setAttribute(OPT_TAG_ATTR, "true");
          opt.textContent = `${cur} ◆`;
        }
      }
    }
  }
}

function runProBadgeScan() {
  annotateMenus();
  annotatePropertiesTree();
  annotateButtonsAndPills();
  annotateExportSelects();
}

function initProDiamondBadgesAddon() {
  let timer = null;
  const scheduleScan = (muts) => {
    if (Array.isArray(muts) && !muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      requestAnimationFrame(runProBadgeScan);
    }, 120);
  };

  const mo = new MutationObserver(scheduleScan);
  mo.observe(document.body, { childList: true, subtree: true });
  runProBadgeScan();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initProDiamondBadgesAddon, { once: true });
} else {
  initProDiamondBadgesAddon();
}
