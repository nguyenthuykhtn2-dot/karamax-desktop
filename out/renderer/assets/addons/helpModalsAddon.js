// Karamax Pro Help Modals Redesign (Phím tắt nhanh tùy chỉnh & Giới thiệu Karamax)
// Upgrades both Help dialogs into structured, searchable, flat-dark workstation modals
// without mutating or breaking React's modal unmount lifecycle.

import { buildShortcutsShell } from "./shortcutsModalUi.js";

const API_BASE = "http://127.0.0.1:3008";
const FALLBACK_VERSION = "1.5.24";

let cachedAppVersion = null;

async function fetchAppVersion() {
  if (cachedAppVersion) return cachedAppVersion;
  try {
    const res = await window.fetch(`${API_BASE}/api/updates/status?check=0`);
    const data = await res.json().catch(() => null);
    if (data?.currentVersion) {
      cachedAppVersion = String(data.currentVersion).trim();
      return cachedAppVersion;
    }
  } catch {
    // fallback below
  }
  return FALLBACK_VERSION;
}

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function closeNativeHelpModal(modal) {
  const nativeCloseBtn = modal.querySelector(":scope > .ks-modal-head button");
  if (nativeCloseBtn && typeof nativeCloseBtn.click === "function") {
    nativeCloseBtn.click();
    return;
  }
  const backdrop = modal.closest(".ks-modal-backdrop");
  if (backdrop && typeof backdrop.click === "function") {
    backdrop.click();
  }
}

function buildAboutShell(modal) {
  const shell = el("div", "kmx-hm-shell");

  // Header
  const head = el("div", "kmx-hm-head");
  const headLeft = el("div", "kmx-hm-head-left");
  const headIco = document.createElement("img");
  headIco.className = "kmx-hm-head-logo";
  headIco.src = "./assets/karamax-icon.png";
  headIco.alt = "Karamax";
  headLeft.appendChild(headIco);
  headLeft.appendChild(el("span", "kmx-hm-title", "Giới thiệu Karamax"));
  const closeBtn = el("button", "kmx-hm-close", "×");
  closeBtn.type = "button";
  closeBtn.title = "Đóng (Esc)";
  closeBtn.addEventListener("click", () => closeNativeHelpModal(modal));
  head.appendChild(headLeft);
  head.appendChild(closeBtn);
  shell.appendChild(head);

  // Body
  const body = el("div", "kmx-hm-about-body");

  // Unified Karamax Brand Hero Banner (replaces legacy K box & redundant 2x2 capability cards)
  const hero = el("div", "kmx-hm-hero is-banner");
  const verPill = el("span", "kmx-hm-ver-pill kmx-hm-hero-ver", `v${cachedAppVersion || FALLBACK_VERSION}`);
  hero.appendChild(verPill);
  const bannerImg = document.createElement("img");
  bannerImg.className = "kmx-hm-banner-img";
  bannerImg.src = "./assets/karamax-splash.png";
  bannerImg.alt = "Karamax — AI Karaoke Workstation";
  hero.appendChild(bannerImg);
  hero.appendChild(
    el("div", "kmx-hm-tagline is-centered", "Trạm biên tập, canh nhịp & xuất video Karaoke chuyên nghiệp.")
  );
  body.appendChild(hero);

  // Meta Strip
  const metaStrip = el("div", "kmx-hm-meta-strip");
  const verVal = el("span", "kmx-hm-meta-v", `v${cachedAppVersion || FALLBACK_VERSION}`);
  const metaItems = [
    { k: "Phiên bản", vEl: verVal },
    { k: "Nền tảng", vEl: el("span", "kmx-hm-meta-v", "Windows x64") },
    { k: "Bản quyền", vEl: el("span", "kmx-hm-meta-v", "© 2026 Karamax") }
  ];
  for (const m of metaItems) {
    const cell = el("div", "kmx-hm-meta-cell");
    cell.appendChild(el("span", "kmx-hm-meta-k", m.k));
    cell.appendChild(m.vEl);
    metaStrip.appendChild(cell);
  }
  body.appendChild(metaStrip);
  shell.appendChild(body);

  // Fetch live running version asynchronously
  void fetchAppVersion().then((v) => {
    verPill.textContent = `v${v}`;
    verVal.textContent = `v${v}`;
  });

  // Footer
  const foot = el("div", "kmx-hm-foot");
  const updateBtn = el("button", "kmx-hm-btn", "Kiểm tra cập nhật");
  updateBtn.type = "button";
  updateBtn.addEventListener("click", () => {
    closeNativeHelpModal(modal);
    window.dispatchEvent(new CustomEvent("karamax:openUpdateModal"));
  });
  const doneBtn = el("button", "kmx-hm-btn kmx-hm-btn-primary", "Đóng");
  doneBtn.type = "button";
  doneBtn.addEventListener("click", () => closeNativeHelpModal(modal));
  foot.appendChild(updateBtn);
  const rightWrap = el("div", "kmx-hm-foot-actions");
  rightWrap.appendChild(doneBtn);
  foot.appendChild(rightWrap);
  shell.appendChild(foot);

  return shell;
}

function upgradeHelpModals() {
  const modals = document.querySelectorAll(".ks-modal");
  for (const modal of modals) {
    if (modal.hasAttribute("data-kmx-help-modal")) continue;
    const head = modal.querySelector(":scope > .ks-modal-head");
    if (!head) continue;
    const title = String(head.textContent || "").replace(/\s+/g, " ").trim();
    if (/Phím tắt nhanh/i.test(title)) {
      modal.setAttribute("data-kmx-help-modal", "shortcuts");
      modal.setAttribute("data-karamax-shortcuts-enhanced", "true");
      modal.appendChild(buildShortcutsShell(modal, closeNativeHelpModal));
    } else if (/^Giới thiệu Karamax$/i.test(title)) {
      modal.setAttribute("data-kmx-help-modal", "about");
      modal.appendChild(buildAboutShell(modal));
    }
  }
}

function initHelpModalsAddon() {
  void fetchAppVersion();
  upgradeHelpModals();
  const root = document.getElementById("root") || document.body;
  if (!root) return;
  let pending = false;
  const observer = new MutationObserver((muts) => {
    if (pending) return;
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      upgradeHelpModals();
    });
  });
  observer.observe(root, { subtree: true, childList: true });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initHelpModalsAddon, { once: true });
} else {
  initHelpModalsAddon();
}
