// Karamax Pro Diamond Badge Addon
// Adds a crisp mini faceted golden-amber diamond icon beside every paid/Pro feature
// across menus, Properties tree groups/rows, Auto AI sync controls, Export Pro options
// (2K/4K, 60fps, ProRes Alpha, CapCut, Adobe .KMX), Timeline CTC button, and Account UI.
// Pure attribute tagging (`data-kmx-pro-badge="true"`) + CSS `::after` SVG — ZERO React VDOM mutation.

const BADGE_ATTR = "data-kmx-pro-badge";
const OPT_TAG_ATTR = "data-kmx-pro-opt";
const PRO_TOOLTIP = "Tính năng Karamax Pro";

// Exact Pro TreeGroup titles in Thuộc tính (matching shared/entitlementPolicy.mjs)
const PRO_TREE_TITLES = new Set([
  "Bộ tiêu đề mở đầu (Intro)",
  "Đồng hồ thời gian",
  "Thanh tiến độ bài hát",
  "Sóng phổ nhạc",
  "Biến đổi nảy chữ",
  "Chuyển cảnh ra / vào"
]);

// Exact Pro PropRow labels in Thuộc tính
const PRO_PROP_LABELS = new Set([
  "Hòa trộn"
]);

// Exact Pro menu items in Tệp & Công cụ portals
const PRO_MENU_PATTERNS = [
  /Xuất phụ đề\s*\(\.KMX/i,
  /Phụ đề Karamax\s*\(\.KMX/i,
  /Phụ đề chuẩn\s*\(\.ASS/i,
  /AI Tách Beat\s*&\s*Tạo Sub/i,
  /2\.\s*Chỉ Tạo Sub AI/i,
  /Ép nhịp vùng chọn/i,
  /Cài Plugin Adobe/i,
  /Xuất sang CapCut/i
];

// Exact Pro action button texts (excluding FREE "1. Tách nhạc nền" / "Xuất Âm thanh")
const PRO_BUTTON_PATTERNS = [
  /^Tự động tách nhạc & khớp phụ đề$/i,
  /^2\.\s*Khớp phụ đề$/i,
  /^Căn (chỉnh|nhịp) vùng$/i,
  /^(Xuất|Đẩy) sang CapCut/i,
  /^Xuất hàng loạt$/i,
  /^Nâng cấp Pro$/i
];

// Pro <option> detection (2K/4K, 60fps, Alpha/ProRes, CapCut mode)
function isProOption(opt, sel) {
  if (!opt) return false;
  const val = String(opt.value || "").toLowerCase();
  const txt = String(opt.textContent || "").trim();
  // Mode switcher dropdown in "Xuất tệp": "Xuất Video (MP4 / Alpha / Chroma)" & "Xuất Âm thanh" have Free tier;
  // ONLY "Xuất sang CapCut" is Pro-only!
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
  // 1) KaramaxTreeGroup headers (div.h-[26px].flex.items-center -> title span)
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

  // 2) KaramaxPropRow label column (div.grid > first child div)
  const propRows = document.querySelectorAll('div[class*="grid-cols-[120px_1fr]"]');
  for (const row of propRows) {
    const labelCell = row.firstElementChild;
    if (!labelCell) continue;
    const txt = String(labelCell.textContent || "").trim();
    if (PRO_PROP_LABELS.has(txt)) {
      setProBadge(labelCell, true);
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

  // Account & Paywall PRO plan badges / tags
  const proTags = document.querySelectorAll(".kmx-acc-plan.is-pro, .kmx-ap-feat-tag.is-lock");
  for (const tag of proTags) {
    setProBadge(tag, true);
  }
}

function syncSelectProIndicator(sel) {
  if (!sel || sel.tagName !== "SELECT") return;
  let hasAnyProOpt = false;
  let selectedIsPro = false;

  for (const opt of sel.options) {
    if (isProOption(opt, sel)) {
      hasAnyProOpt = true;
      if (opt.selected) selectedIsPro = true;
      const cur = String(opt.textContent || "");
      if (!cur.includes("◆")) {
        opt.setAttribute(OPT_TAG_ATTR, "true");
        opt.textContent = `${cur} ◆`;
      }
    }
  }

  if (!hasAnyProOpt) return;

  // Bind change listener once so label diamond updates immediately on selection change
  if (!sel.dataset.kmxProSelectBound) {
    sel.dataset.kmxProSelectBound = "1";
    sel.addEventListener("change", () => syncSelectProIndicator(sel));
  }

  // Locate ONLY the direct field label for this <select> (never an unrelated sibling field!)
  const prevSib = sel.previousElementSibling;
  const labelHost =
    sel.closest("label")?.querySelector(":scope > span:first-child") ||
    (prevSib && (prevSib.tagName === "SPAN" || prevSib.tagName === "LABEL") ? prevSib : null);

  if (labelHost) {
    setProBadge(labelHost, selectedIsPro);
  }
}

function annotateExportSelects() {
  const selects = document.querySelectorAll("select");
  for (const sel of selects) {
    syncSelectProIndicator(sel);
  }
}

function runProBadgeScan() {
  annotateMenus();
  annotatePropertiesTree();
  annotateButtonsAndPills();
  annotateExportSelects();
}

function initProDiamondBadgesAddon() {
  let scheduled = false;
  const scheduleScan = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      runProBadgeScan();
    });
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
