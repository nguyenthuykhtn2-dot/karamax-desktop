/**
 * Karamax Project Tabs Overflow Dropdown Addon
 *
 * Automatically shows a workstation-flat chevron dropdown button (`v`) at the right edge
 * of `[data-center-project-tabs="true"]` whenever open project tabs overflow horizontally.
 * - Zero edits to frozen React bundle (`index-BMfrwukX.js`)
 * - Strictly uses `--ks-*` flat dark tokens (compatible with default / darkest / medium themes)
 * - Popover mounts on `document.body` ONLY while open and detaches cleanly on close (Space-safe)
 */

const MENU_ID = "kmx-tabs-overflow-menu";
const BTN_ATTR = "data-kmx-tabs-overflow-btn";
const SOURCE_TAG = "project-tabs-overflow";
const SEARCH_MIN_TABS = 6;

const CHEVRON_SVG =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';

const CLOSE_SVG =
  '<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg>';

let activeBarEl = null;
let activeScrollEl = null;
let triggerBtnEl = null;
let menuEl = null;
let isOpen = false;
let searchQuery = "";
let focusedIdx = -1;
let resizeObs = null;
let scrollMutObs = null;
let refreshRaf = 0;

function foldVi(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0111/g, "d")
    .trim();
}

function getTabBarAndScroll() {
  const bar = document.querySelector('[data-center-project-tabs="true"]');
  if (!bar) return { bar: null, scroll: null, newBtn: null };
  const scroll = bar.querySelector("div.overflow-x-auto");
  const newBtn = bar.querySelector('button[title*="Tạo dự án mới"], button[title*="Ctrl+N"]');
  return { bar, scroll, newBtn };
}

function readTabsFromDom(scrollEl) {
  if (!scrollEl) return [];
  const nodes = Array.from(scrollEl.querySelectorAll("[data-project-tab-id]"));
  return nodes.map((el, idx) => {
    const id = el.getAttribute("data-project-tab-id") || `tab_${idx}`;
    const nameSpan = el.querySelector("span.truncate");
    const renameInput = el.querySelector("input");
    const rawTitle = el.getAttribute("title") || "";
    const fallbackTitle = rawTitle.split(" \u2022 ")[0].trim();
    const name = (renameInput?.value || nameSpan?.textContent || fallbackTitle || `Dự án ${idx + 1}`).trim();
    const cls = el.className || "";
    const isActive = cls.includes("font-semibold") || cls.includes("bg-[var(--ks-bg-panel)]");
    const isMissing = el.getAttribute("data-tab-missing-media") === "true";
    const isBusy = Boolean(el.querySelector(".animate-spin"));
    const hasMedia = Boolean(el.querySelector(".ks-dot-active"));
    const closeBtn = el.querySelector("button");
    return { id, idx, name, isActive, isMissing, isBusy, hasMedia, el, closeBtn };
  });
}

function isScrollOverflowing(scrollEl, tabCount, btnEl) {
  if (!scrollEl || tabCount <= 1) return false;
  const currentlyVisible = Boolean(btnEl && !btnEl.classList.contains("is-hidden"));
  const extraSpaceIfHidden = currentlyVisible ? Math.ceil(btnEl.getBoundingClientRect().width || 38) + 4 : 0;
  return scrollEl.scrollWidth > scrollEl.clientWidth + extraSpaceIfHidden + 2;
}

function positionMenu() {
  if (!menuEl || !triggerBtnEl) return;
  const rect = triggerBtnEl.getBoundingClientRect();
  const menuWidth = Math.min(300, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
  const top = Math.min(rect.bottom + 4, window.innerHeight - 160);
  menuEl.style.left = `${Math.round(left)}px`;
  menuEl.style.top = `${Math.round(top)}px`;
  menuEl.style.width = `${Math.round(menuWidth)}px`;
}

function closeMenu() {
  if (!isOpen && !menuEl) return;
  isOpen = false;
  searchQuery = "";
  focusedIdx = -1;
  if (menuEl && menuEl.parentNode) {
    menuEl.parentNode.removeChild(menuEl);
  }
  menuEl = null;
  if (triggerBtnEl) {
    triggerBtnEl.classList.remove("is-open");
    triggerBtnEl.setAttribute("aria-expanded", "false");
  }
  scheduleRefreshButton();
}

function activateTab(tab) {
  if (!tab || !tab.el) return;
  closeMenu();
  tab.el.click();
  requestAnimationFrame(() => {
    try {
      tab.el.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    } catch {
      tab.el.scrollIntoView();
    }
  });
}

function renderMenuList() {
  if (!menuEl || !activeScrollEl) return;
  const listEl = menuEl.querySelector(".kmx-tabs-dd-list");
  const countEl = menuEl.querySelector(".kmx-tabs-dd-footer-count");
  if (!listEl) return;

  const allTabs = readTabsFromDom(activeScrollEl);
  const q = foldVi(searchQuery);
  const filtered = q ? allTabs.filter((t) => foldVi(t.name).includes(q)) : allTabs;

  if (countEl) {
    countEl.textContent = q
      ? `${filtered.length}/${allTabs.length} dự án`
      : `${allTabs.length} dự án đang mở`;
  }

  listEl.innerHTML = "";
  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "kmx-tabs-dd-empty";
    empty.textContent = "Không tìm thấy dự án phù hợp";
    listEl.appendChild(empty);
    focusedIdx = -1;
    return;
  }

  if (focusedIdx >= filtered.length) focusedIdx = filtered.length - 1;

  filtered.forEach((tab, renderPos) => {
    const row = document.createElement("div");
    row.className = `kmx-tabs-dd-item${tab.isActive ? " is-active" : ""}${renderPos === focusedIdx ? " is-focused" : ""}`;
    row.setAttribute("role", "menuitem");
    row.setAttribute("data-dd-tab-id", tab.id);
    row.title = tab.name;

    const idxSpan = document.createElement("span");
    idxSpan.className = "kmx-tabs-dd-idx";
    idxSpan.textContent = String(tab.idx + 1);

    const dot = document.createElement("span");
    dot.className = `kmx-tabs-dd-dot${
      tab.isBusy ? " is-busy" : tab.isMissing ? " is-missing" : tab.hasMedia ? " is-media" : ""
    }`;

    const nameSpan = document.createElement("span");
    nameSpan.className = "kmx-tabs-dd-name";
    nameSpan.textContent = tab.name;

    row.appendChild(idxSpan);
    row.appendChild(dot);
    row.appendChild(nameSpan);

    if (tab.closeBtn) {
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "kmx-tabs-dd-close";
      closeBtn.title = `Đóng dự án "${tab.name}"`;
      closeBtn.innerHTML = CLOSE_SVG;
      closeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        tab.closeBtn.click();
      });
      row.appendChild(closeBtn);
    }

    row.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      activateTab(tab);
    });

    listEl.appendChild(row);
  });

  if (focusedIdx < 0) {
    const activeRow = listEl.querySelector(".kmx-tabs-dd-item.is-active");
    if (activeRow) {
      activeRow.scrollIntoView({ block: "nearest" });
    }
  }
}

function openMenu() {
  if (!activeScrollEl || !triggerBtnEl) return;
  closeMenu();

  window.dispatchEvent(new CustomEvent("karastudio:contextMenuOpen", { detail: { source: SOURCE_TAG } }));

  const allTabs = readTabsFromDom(activeScrollEl);
  if (allTabs.length === 0) return;

  isOpen = true;
  searchQuery = "";
  focusedIdx = -1;
  triggerBtnEl.classList.add("is-open");
  triggerBtnEl.setAttribute("aria-expanded", "true");

  const menu = document.createElement("div");
  menu.id = MENU_ID;
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Danh sách dự án đang mở");

  if (allTabs.length >= SEARCH_MIN_TABS) {
    const searchWrap = document.createElement("div");
    searchWrap.className = "kmx-tabs-dd-search-wrap";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "kmx-tabs-dd-search";
    input.placeholder = "Tìm nhanh tên bài hát...";
    input.addEventListener("input", () => {
      searchQuery = input.value;
      focusedIdx = searchQuery.trim() ? 0 : -1;
      renderMenuList();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === "Escape") {
        handleMenuKeydown(e);
      }
    });
    searchWrap.appendChild(input);
    menu.appendChild(searchWrap);
  }

  const list = document.createElement("div");
  list.className = "kmx-tabs-dd-list";
  menu.appendChild(list);

  const footer = document.createElement("div");
  footer.className = "kmx-tabs-dd-footer";
  const countSpan = document.createElement("span");
  countSpan.className = "kmx-tabs-dd-footer-count";
  footer.appendChild(countSpan);

  const newBtn = document.createElement("button");
  newBtn.type = "button";
  newBtn.className = "kmx-tabs-dd-new-btn";
  newBtn.textContent = "+ Dự án mới";
  newBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const { newBtn: realNewBtn } = getTabBarAndScroll();
    closeMenu();
    realNewBtn?.click();
  });
  footer.appendChild(newBtn);
  menu.appendChild(footer);

  document.body.appendChild(menu);
  menuEl = menu;
  renderMenuList();
  positionMenu();

  const searchInput = menu.querySelector(".kmx-tabs-dd-search");
  if (searchInput) {
    requestAnimationFrame(() => searchInput.focus());
  }
}

function handleMenuKeydown(e) {
  if (!isOpen || !menuEl || !activeScrollEl) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
    return;
  }
  const allTabs = readTabsFromDom(activeScrollEl);
  const q = foldVi(searchQuery);
  const filtered = q ? allTabs.filter((t) => foldVi(t.name).includes(q)) : allTabs;
  if (filtered.length === 0) return;

  if (e.key === "ArrowDown") {
    e.preventDefault();
    e.stopPropagation();
    focusedIdx = (focusedIdx + 1) % filtered.length;
    renderMenuList();
    const focused = menuEl.querySelector(".kmx-tabs-dd-item.is-focused");
    focused?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    focusedIdx = focusedIdx <= 0 ? filtered.length - 1 : focusedIdx - 1;
    renderMenuList();
    const focused = menuEl.querySelector(".kmx-tabs-dd-item.is-focused");
    focused?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter" && focusedIdx >= 0 && focusedIdx < filtered.length) {
    e.preventDefault();
    e.stopPropagation();
    activateTab(filtered[focusedIdx]);
  }
}

function refreshButtonState() {
  refreshRaf = 0;
  if (!activeScrollEl || !triggerBtnEl) return;
  const tabs = readTabsFromDom(activeScrollEl);
  const overflowing = isScrollOverflowing(activeScrollEl, tabs.length, triggerBtnEl);
  const shouldShow = overflowing || isOpen;

  triggerBtnEl.classList.toggle("is-hidden", !shouldShow);
  const countEl = triggerBtnEl.querySelector(".kmx-tabs-dd-count");
  if (countEl) {
    countEl.textContent = String(tabs.length);
  }
  triggerBtnEl.title = `Danh sách dự án đang mở (${tabs.length} bài)`;

  if (isOpen) {
    renderMenuList();
    positionMenu();
  }
}

function scheduleRefreshButton() {
  if (refreshRaf) return;
  refreshRaf = requestAnimationFrame(refreshButtonState);
}

function attachToTabBar() {
  const { bar, scroll } = getTabBarAndScroll();
  if (!bar || !scroll) {
    if (isOpen) closeMenu();
    return;
  }
  if (bar === activeBarEl && triggerBtnEl && bar.contains(triggerBtnEl)) {
    scheduleRefreshButton();
    return;
  }

  if (resizeObs) resizeObs.disconnect();
  if (scrollMutObs) scrollMutObs.disconnect();

  activeBarEl = bar;
  activeScrollEl = scroll;

  let btn = bar.querySelector(`[${BTN_ATTR}="true"]`);
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute(BTN_ATTR, "true");
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-expanded", "false");
    btn.className = "kmx-tabs-dd-btn is-hidden";
    btn.innerHTML = `<span class="kmx-tabs-dd-count"></span>${CHEVRON_SVG}`;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isOpen) closeMenu();
      else openMenu();
    });
    bar.appendChild(btn);
  }
  triggerBtnEl = btn;

  resizeObs = new ResizeObserver(() => scheduleRefreshButton());
  resizeObs.observe(bar);
  resizeObs.observe(scroll);

  scrollMutObs = new MutationObserver(() => scheduleRefreshButton());
  scrollMutObs.observe(scroll, { childList: true, subtree: true, attributes: true, characterData: true });

  scheduleRefreshButton();
}

function initProjectTabsDropdownAddon() {
  if (window.__kmxProjectTabsDropdownInit) return;
  window.__kmxProjectTabsDropdownInit = true;

  let rootRaf = 0;
  const rootObs = new MutationObserver((muts) => {
    if (activeBarEl && document.contains(activeBarEl) && triggerBtnEl && activeBarEl.contains(triggerBtnEl)) return;
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    if (rootRaf) return;
    rootRaf = requestAnimationFrame(() => {
      rootRaf = 0;
      if (!activeBarEl || !document.contains(activeBarEl) || !triggerBtnEl || !activeBarEl.contains(triggerBtnEl)) {
        attachToTabBar();
      }
    });
  });
  rootObs.observe(document.body, { childList: true, subtree: true });

  window.addEventListener(
    "pointerdown",
    (e) => {
      if (!isOpen) return;
      const target = e.target;
      if (target instanceof Node) {
        if (menuEl?.contains(target) || triggerBtnEl?.contains(target)) return;
      }
      closeMenu();
    },
    true
  );

  window.addEventListener("keydown", (e) => {
    if (!isOpen) return;
    if (document.activeElement?.classList?.contains("kmx-tabs-dd-search")) return;
    handleMenuKeydown(e);
  }, true);

  window.addEventListener("karastudio:contextMenuOpen", (e) => {
    if (isOpen && e?.detail?.source !== SOURCE_TAG) {
      closeMenu();
    }
  });

  window.addEventListener("resize", () => {
    if (isOpen) positionMenu();
    scheduleRefreshButton();
  });

  window.addEventListener("blur", () => {
    if (isOpen) closeMenu();
  });

  attachToTabBar();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initProjectTabsDropdownAddon, { once: true });
} else {
  initProjectTabsDropdownAddon();
}
