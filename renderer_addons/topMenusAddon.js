// Karamax Unified Top Menu Bar Organizer (Sửa · Mẫu · Công cụ · Giao diện · Trợ giúp)
// Reorganizes all top dropdown menus into a logical, duplicate-free, flat-dark workstation hierarchy
// matching fileMenuAddon.js without touching the frozen React bundle.

import { u as useStudioStore } from "../index-BMfrwukX.js";

const API_BASE = "http://127.0.0.1:3008";
const PORTAL_CLASS = "kmx-tm-portal";

const MENU_LABEL_TO_KEY = {
  "Sửa": "edit",
  "Mẫu": "template",
  "Công cụ": "tool",
  "Giao diện": "window",
  "Trợ giúp": "help"
};

function textOf(el) {
  return String(el?.textContent || "").replace(/\s+/g, " ").trim();
}

function closeNativeMenu(nativeMenu) {
  if (!nativeMenu || !nativeMenu.isConnected) return;
  const trigger = nativeMenu.previousElementSibling;
  if (trigger && trigger.tagName === "BUTTON") {
    trigger.click();
  }
}

function getNativeButtons(nativeMenu) {
  return Array.from(nativeMenu.querySelectorAll("button")).filter(
    (b) => !b.closest(`.${PORTAL_CLASS}`)
  );
}

function findBtn(buttons, regex) {
  return buttons.find((b) => regex.test(textOf(b))) || null;
}

function makeHeading(label) {
  const div = document.createElement("div");
  div.className = "kmx-tm-heading";
  div.textContent = label;
  return div;
}

function makeSep() {
  const div = document.createElement("div");
  div.className = "kmx-tm-sep";
  return div;
}

function makeItem({
  label,
  shortcut = "",
  badge = "",
  checked = false,
  accent = false,
  warn = false,
  danger = false,
  disabled = false,
  title = "",
  onClick
}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className =
    "kmx-tm-item" +
    (accent ? " is-accent" : "") +
    (warn ? " is-warn" : "") +
    (danger ? " is-danger" : "");
  btn.disabled = Boolean(disabled);
  if (title) btn.title = title;

  const lbl = document.createElement("span");
  lbl.className = "kmx-tm-trunc";
  lbl.textContent = label;
  btn.appendChild(lbl);

  if (badge) {
    const b = document.createElement("span");
    b.className = "kmx-tm-badge";
    b.textContent = badge;
    btn.appendChild(b);
  } else if (checked) {
    const chk = document.createElement("span");
    chk.className = "kmx-tm-check";
    chk.textContent = "✓";
    btn.appendChild(chk);
  } else if (shortcut) {
    const key = document.createElement("span");
    key.className = "kmx-tm-key";
    key.textContent = shortcut;
    btn.appendChild(key);
  }

  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!btn.disabled && typeof onClick === "function") onClick();
  });
  return btn;
}

function clampSubmenu(subEl) {
  subEl.style.top = "-4px";
  const rect = subEl.getBoundingClientRect();
  const overflowBottom = rect.bottom - (window.innerHeight - 8);
  if (overflowBottom > 0) {
    subEl.style.top = `${Math.round(-4 - overflowBottom)}px`;
  }
}

function makeSubmenuGroup({ label, items, onOpenGroup }) {
  const group = document.createElement("div");
  group.className = "kmx-tm-group";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "kmx-tm-item";

  const lbl = document.createElement("span");
  lbl.className = "kmx-tm-trunc";
  lbl.textContent = label;
  trigger.appendChild(lbl);

  const arrow = document.createElement("span");
  arrow.className = "kmx-tm-arrow";
  arrow.textContent = "▸";
  trigger.appendChild(arrow);

  const sub = document.createElement("div");
  sub.className = "kmx-tm-sub";
  for (const child of items) sub.appendChild(child);

  group.appendChild(trigger);
  group.appendChild(sub);

  const open = () => {
    onOpenGroup(group);
    clampSubmenu(sub);
  };
  group.addEventListener("mouseenter", open);
  trigger.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    open();
  });
  return group;
}

function bindNative(nativeMenu, nativeBtn, fallbackFn = null) {
  return () => {
    if (nativeBtn && !nativeBtn.disabled) {
      nativeBtn.click();
    } else if (typeof fallbackFn === "function") {
      closeNativeMenu(nativeMenu);
      fallbackFn();
    }
  };
}

// ---------------------------------------------------------------------------
// 1) Menu: Sửa (History · Lyrics Editing · Timing · Destructive)
// ---------------------------------------------------------------------------
function buildEditMenu(nativeMenu) {
  const btns = getNativeButtons(nativeMenu);
  const undoBtn = findBtn(btns, /^Hoàn tác/i);
  const redoBtn = findBtn(btns, /^Làm lại/i);
  const editAllBtn = findBtn(btns, /Soạn \/ Sửa toàn bộ lời/i);
  const selectAllBtn = findBtn(btns, /Chọn tất cả/i);
  const splitBtn = findBtn(btns, /Tách câu tại chữ/i);
  const mergeBtn = findBtn(btns, /^Gộp/i);
  const semanticBtn = findBtn(btns, /Tách ngữ nghĩa/i);
  const fillGapsBtn = findBtn(btns, /Lấp khe giữa các chữ/i);
  const distributeBtn = findBtn(btns, /Chia đều thời gian các chữ/i);
  const deleteSelBtn = findBtn(btns, /Xóa các câu đang chọn/i);
  const clearTimingBtn = findBtn(btns, /Xóa toàn bộ thời gian/i);

  const st = useStudioStore.getState();
  const selCount = Array.isArray(st?.selectedLineIndices) ? st.selectedLineIndices.length : 0;

  const portal = document.createElement("div");
  portal.className = PORTAL_CLASS;

  // Block 1: Undo / Redo
  portal.appendChild(makeItem({
    label: "Hoàn tác",
    shortcut: "Ctrl+Z",
    disabled: !undoBtn || undoBtn.disabled,
    onClick: bindNative(nativeMenu, undoBtn)
  }));
  portal.appendChild(makeItem({
    label: "Làm lại",
    shortcut: "Ctrl+Y",
    disabled: !redoBtn || redoBtn.disabled,
    onClick: bindNative(nativeMenu, redoBtn)
  }));
  portal.appendChild(makeSep());

  // Block 2: Lyrics Editing
  portal.appendChild(makeHeading("Biên tập lời"));
  portal.appendChild(makeItem({
    label: "Soạn / Sửa toàn bộ lời bài hát...",
    disabled: !editAllBtn || editAllBtn.disabled,
    onClick: bindNative(nativeMenu, editAllBtn)
  }));
  portal.appendChild(makeItem({
    label: "Chọn tất cả các câu",
    shortcut: "Ctrl+A",
    disabled: !selectAllBtn || selectAllBtn.disabled,
    onClick: bindNative(nativeMenu, selectAllBtn)
  }));
  portal.appendChild(makeItem({
    label: "Tách câu tại chữ / đầu đọc",
    shortcut: "Ctrl+B",
    disabled: !splitBtn || splitBtn.disabled,
    onClick: bindNative(nativeMenu, splitBtn)
  }));
  portal.appendChild(makeItem({
    label: selCount > 1 ? `Gộp ${selCount} câu đang chọn` : "Gộp với câu kế tiếp",
    shortcut: "Ctrl+G",
    disabled: !mergeBtn || mergeBtn.disabled,
    onClick: bindNative(nativeMenu, mergeBtn)
  }));
  portal.appendChild(makeItem({
    label: "Tách ngữ nghĩa ≤7 chữ/hàng",
    disabled: !semanticBtn || semanticBtn.disabled,
    onClick: bindNative(nativeMenu, semanticBtn)
  }));
  portal.appendChild(makeSep());

  // Block 3: Timing
  portal.appendChild(makeHeading("Căn chỉnh nhịp"));
  portal.appendChild(makeItem({
    label: "Lấp khe giữa các chữ (toàn bài)",
    shortcut: "Ctrl+Shift+L",
    disabled: !fillGapsBtn || fillGapsBtn.disabled,
    onClick: bindNative(nativeMenu, fillGapsBtn)
  }));
  portal.appendChild(makeItem({
    label: selCount > 0 ? `Chia đều nhịp các chữ (${selCount} câu)` : "Chia đều nhịp các chữ (toàn bài)",
    shortcut: selCount > 0 ? "Ctrl+E" : "Ctrl+Shift+E",
    disabled: !distributeBtn || distributeBtn.disabled,
    onClick: bindNative(nativeMenu, distributeBtn)
  }));
  portal.appendChild(makeSep());

  // Block 4: Destructive
  portal.appendChild(makeHeading("Xóa & Đặt lại"));
  portal.appendChild(makeItem({
    label: "Xóa các câu đang chọn",
    shortcut: "Del",
    danger: true,
    disabled: !deleteSelBtn || deleteSelBtn.disabled,
    onClick: bindNative(nativeMenu, deleteSelBtn)
  }));
  portal.appendChild(makeItem({
    label: "Xóa toàn bộ thời gian (ghi nhịp lại)",
    warn: true,
    disabled: !clearTimingBtn || clearTimingBtn.disabled,
    onClick: bindNative(nativeMenu, clearTimingBtn)
  }));

  return portal;
}

// ---------------------------------------------------------------------------
// 2) Menu: Mẫu (Apply & Browse · Save & Defaults)
// ---------------------------------------------------------------------------
async function applyRecentTemplateByPath(filePath) {
  const st = useStudioStore.getState();
  try {
    const res = await fetch(`${API_BASE}/api/templates/load-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePath })
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.template) {
      throw new Error(data.error || "Không đọc được tệp mẫu cấu hình");
    }
    if (Array.isArray(data.recentTemplates)) {
      useStudioStore.setState({ recentTemplates: data.recentTemplates });
    }
    if (typeof st.applyProjectTemplate === "function") {
      st.applyProjectTemplate(data.template, undefined, data.filePath || filePath);
    } else {
      const patch = {};
      if (data.template.subtitleStyle) patch.subtitleStyle = data.template.subtitleStyle;
      if (data.template.basicSettings) patch.basicSettings = data.template.basicSettings;
      if (data.template.exportConfig) patch.exportConfig = data.template.exportConfig;
      useStudioStore.setState(patch);
    }
    st.setStatusBanner?.(`Đã tải mẫu "${data.template.name || filePath.split(/[\\/]/).pop()}"`);
  } catch (err) {
    st.setStatusBanner?.(`Lỗi tải mẫu: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function clearRecentTemplatesApi() {
  const st = useStudioStore.getState();
  try {
    const res = await fetch(`${API_BASE}/api/templates/recent`, { method: "DELETE" });
    const data = await res.json();
    if (res.ok && data.ok) {
      if (Array.isArray(data.recentTemplates)) {
        useStudioStore.setState({ recentTemplates: data.recentTemplates });
      } else {
        useStudioStore.setState({ recentTemplates: [] });
      }
      st.setStatusBanner?.("Đã xóa danh sách mẫu dùng gần đây");
    }
  } catch {
    // ignore
  }
}

function buildTemplateMenu(nativeMenu) {
  const btns = getNativeButtons(nativeMenu);
  const loadFileBtn = findBtn(btns, /Tải mẫu từ tệp/i);
  const loadEmptyBtn = findBtn(btns, /Tải mẫu trống/i);
  const browseBtn = findBtn(btns, /Duyệt thư viện mẫu/i);
  const saveBtn = findBtn(btns, /^Lưu mẫu/i);
  const setDefaultBtn = findBtn(btns, /Đặt làm mẫu mặc định/i);
  const resetDefaultBtn = findBtn(btns, /Khôi phục mẫu mặc định gốc/i);
  const chooseDirBtn = findBtn(btns, /Chọn thư mục lưu mẫu/i);

  const st = useStudioStore.getState();
  const hasDefault = Boolean(st?.defaultTemplate);
  const recentTemplates = Array.isArray(st?.recentTemplates) ? st.recentTemplates : [];
  const tplDir = st?.templatesDir || "";

  const portal = document.createElement("div");
  portal.className = PORTAL_CLASS;

  const groups = [];
  const openOnlyGroup = (target) => {
    for (const g of groups) g.classList.toggle("is-open", g === target);
  };
  const closeAllGroups = () => openOnlyGroup(null);
  const addDirect = (opts) => {
    const item = makeItem(opts);
    item.addEventListener("mouseenter", closeAllGroups);
    portal.appendChild(item);
    return item;
  };

  // Block 1: Apply & Browse
  portal.appendChild(makeHeading("Áp dụng mẫu"));
  addDirect({
    label: "Duyệt thư viện mẫu...",
    accent: true,
    disabled: !browseBtn || browseBtn.disabled,
    onClick: bindNative(nativeMenu, browseBtn)
  });
  addDirect({
    label: "Tải mẫu từ tệp (.kstpl)...",
    shortcut: "Ctrl+T",
    disabled: !loadFileBtn || loadFileBtn.disabled,
    onClick: bindNative(nativeMenu, loadFileBtn)
  });

  // Recent Templates Hover Flyout
  const recentChildren = [];
  if (recentTemplates.length === 0) {
    const empty = document.createElement("div");
    empty.className = "kmx-tm-empty";
    empty.textContent = "Chưa có mẫu dùng gần đây";
    recentChildren.push(empty);
  } else {
    const scrollBox = document.createElement("div");
    scrollBox.className = "kmx-tm-sub-scroll";
    for (const rec of recentTemplates) {
      if (!rec?.filePath) continue;
      const fileBase = String(rec.filePath).split(/[\\/]/).pop() || "";
      scrollBox.appendChild(makeItem({
        label: rec.name || fileBase,
        shortcut: fileBase,
        title: rec.filePath,
        onClick: () => {
          closeNativeMenu(nativeMenu);
          void applyRecentTemplateByPath(rec.filePath);
        }
      }));
    }
    recentChildren.push(scrollBox);
    recentChildren.push(makeSep());
    recentChildren.push(makeItem({
      label: "Xóa danh sách gần đây",
      danger: true,
      onClick: () => {
        closeNativeMenu(nativeMenu);
        void clearRecentTemplatesApi();
      }
    }));
  }
  const recentGroup = makeSubmenuGroup({
    label: "Mẫu dùng gần đây",
    items: recentChildren,
    onOpenGroup: openOnlyGroup
  });
  groups.push(recentGroup);
  portal.appendChild(recentGroup);

  addDirect({
    label: "Tải mẫu trống (Gốc)",
    disabled: !loadEmptyBtn || loadEmptyBtn.disabled,
    onClick: bindNative(nativeMenu, loadEmptyBtn)
  });
  portal.appendChild(makeSep());

  // Block 2: Save & Default
  portal.appendChild(makeHeading("Lưu & Mặc định"));
  addDirect({
    label: "Lưu mẫu hiện tại...",
    disabled: !saveBtn || saveBtn.disabled,
    onClick: bindNative(nativeMenu, saveBtn)
  });
  addDirect({
    label: "Đặt làm mẫu mặc định",
    badge: hasDefault ? "Đang bật" : "",
    title: "Tự động áp dụng cài đặt dự án này cho các dự án tạo mới",
    disabled: !setDefaultBtn || setDefaultBtn.disabled,
    onClick: bindNative(nativeMenu, setDefaultBtn)
  });
  addDirect({
    label: "Khôi phục mẫu mặc định gốc",
    disabled: !resetDefaultBtn || resetDefaultBtn.disabled,
    onClick: bindNative(nativeMenu, resetDefaultBtn)
  });
  addDirect({
    label: "Chọn thư mục lưu mẫu...",
    title: tplDir ? `Thư mục hiện tại: ${tplDir}` : "Chọn thư mục chứa tệp mẫu",
    disabled: !chooseDirBtn || chooseDirBtn.disabled,
    onClick: bindNative(nativeMenu, chooseDirBtn)
  });

  return portal;
}

// ---------------------------------------------------------------------------
// 3) Menu: Công cụ (AI · Manual Recording · System & Plugins — zero duplicates)
// ---------------------------------------------------------------------------
async function installAdobePluginDirect() {
  const st = useStudioStore.getState();
  st.setStatusBanner?.("Đang cài plugin KaramaxImporter.prm vào Adobe MediaCore...");
  try {
    const res = await fetch(`${API_BASE}/api/nle/install-adobe-plugin`, { method: "POST" });
    const data = await res.json();
    if (!res.ok || !data.success) throw new Error(data.error || "Không thể cài plugin Adobe.");
    st.setStatusBanner?.(
      "Đã cài KaramaxImporter.prm thành công! Khởi động lại Premiere Pro / After Effects để kéo-thả trực tiếp file .kmx."
    );
  } catch (err) {
    st.setStatusBanner?.(`Lỗi cài Plugin Adobe: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function buildToolMenu(nativeMenu) {
  const btns = getNativeButtons(nativeMenu);
  const autoAllBtn = findBtn(btns, /AI Tách Beat & Tạo Sub/i);
  const sepOnlyBtn = findBtn(btns, /1\. Chỉ Tách Beat/i);
  const subOnlyBtn = findBtn(btns, /2\. Chỉ Tạo Sub/i);
  const realignBtn = findBtn(btns, /Ép nhịp vùng chọn/i);
  const recSettingsBtn = findBtn(btns, /Cài đặt Ghi Nhịp/i);
  const recKeysBtn = findBtn(btns, /Phím tắt Ghi Nhịp/i);
  const tempCleanupBtn = findBtn(btns, /Dọn bộ nhớ tạm|bộ nhớ đệm|Cache/i);

  const portal = document.createElement("div");
  portal.className = PORTAL_CLASS;

  // Block 1: AI Processing
  portal.appendChild(makeHeading("Xử lý AI"));
  portal.appendChild(makeItem({
    label: "AI Tách Beat & Tạo Sub Tự Động",
    accent: true,
    disabled: !autoAllBtn || autoAllBtn.disabled,
    onClick: bindNative(nativeMenu, autoAllBtn)
  }));
  portal.appendChild(makeItem({
    label: "1. Chỉ Tách Beat (Karamax Stem HD / Lite)",
    disabled: !sepOnlyBtn || sepOnlyBtn.disabled,
    onClick: bindNative(nativeMenu, sepOnlyBtn)
  }));
  portal.appendChild(makeItem({
    label: "2. Chỉ Tạo Sub AI + CTC",
    disabled: !subOnlyBtn || subOnlyBtn.disabled,
    onClick: bindNative(nativeMenu, subOnlyBtn)
  }));
  portal.appendChild(makeItem({
    label: "Ép nhịp vùng chọn (Closed-Window CTC)...",
    disabled: !realignBtn || realignBtn.disabled,
    onClick: bindNative(nativeMenu, realignBtn)
  }));
  portal.appendChild(makeSep());

  // Block 2: Manual Beat Recording
  portal.appendChild(makeHeading("Ghi nhịp thủ công"));
  portal.appendChild(makeItem({
    label: "Cài đặt Ghi Nhịp (Karamax Record)...",
    disabled: !recSettingsBtn || recSettingsBtn.disabled,
    onClick: bindNative(nativeMenu, recSettingsBtn)
  }));
  portal.appendChild(makeItem({
    label: "Phím tắt Ghi Nhịp...",
    disabled: !recKeysBtn || recKeysBtn.disabled,
    onClick: bindNative(nativeMenu, recKeysBtn)
  }));
  portal.appendChild(makeSep());

  // Block 3: System & Plugins
  portal.appendChild(makeHeading("Hệ thống & Tiện ích"));
  portal.appendChild(makeItem({
    label: "Cài Plugin Adobe (Premiere / AE)...",
    title: "Cài đặt KaramaxImporter.prm vào Adobe MediaCore để kéo-thả trực tiếp tệp .kmx",
    onClick: () => {
      closeNativeMenu(nativeMenu);
      void installAdobePluginDirect();
    }
  }));
  portal.appendChild(makeItem({
    label: "Gói tách nhạc Local (GPU / CPU)...",
    title: "Quản lý & tải gói tách nhạc nền chạy miễn phí trên máy tính của bạn",
    onClick: () => {
      closeNativeMenu(nativeMenu);
      window.dispatchEvent(new CustomEvent("karamax:openSetupWizard"));
    }
  }));
  portal.appendChild(makeItem({
    label: "Quản lý & Xóa bộ nhớ đệm (Cache)...",
    warn: true,
    disabled: !tempCleanupBtn || tempCleanupBtn.disabled,
    onClick: bindNative(nativeMenu, tempCleanupBtn)
  }));

  return portal;
}

// ---------------------------------------------------------------------------
// 4) Menu: Giao diện (Pure Workspace Layout & UI Brightness Theme)
// ---------------------------------------------------------------------------
function buildWindowMenu(nativeMenu) {
  const btns = getNativeButtons(nativeMenu);
  const resetLayoutBtn = findBtn(btns, /Đặt lại bố cục mặc định/i);
  const darkestBtn = findBtn(btns, /Tối sâu/i);
  const darkBtn = findBtn(btns, /Chuẩn Studio/i);
  const mediumBtn = findBtn(btns, /Xám vừa/i);

  const isThemeChecked = (btn) => Boolean(btn && btn.querySelector("svg"));

  const portal = document.createElement("div");
  portal.className = PORTAL_CLASS;

  portal.appendChild(makeHeading("Bố cục làm việc"));
  portal.appendChild(makeItem({
    label: "Đặt lại bố cục mặc định",
    disabled: !resetLayoutBtn || resetLayoutBtn.disabled,
    onClick: bindNative(nativeMenu, resetLayoutBtn)
  }));
  portal.appendChild(makeSep());

  portal.appendChild(makeHeading("Độ sáng giao diện"));
  portal.appendChild(makeItem({
    label: "Tối sâu (Darkest)",
    checked: isThemeChecked(darkestBtn),
    disabled: !darkestBtn || darkestBtn.disabled,
    onClick: bindNative(nativeMenu, darkestBtn)
  }));
  portal.appendChild(makeItem({
    label: "Chuẩn Studio (Dark)",
    checked: isThemeChecked(darkBtn),
    disabled: !darkBtn || darkBtn.disabled,
    onClick: bindNative(nativeMenu, darkBtn)
  }));
  portal.appendChild(makeItem({
    label: "Xám vừa (Medium)",
    checked: isThemeChecked(mediumBtn),
    disabled: !mediumBtn || mediumBtn.disabled,
    onClick: bindNative(nativeMenu, mediumBtn)
  }));

  return portal;
}

// ---------------------------------------------------------------------------
// 5) Menu: Trợ giúp (Shortcuts · Updates · Account · About)
// ---------------------------------------------------------------------------
function buildHelpMenu(nativeMenu) {
  const btns = getNativeButtons(nativeMenu);
  const shortcutsBtn = findBtn(btns, /phím tắt nhanh/i);
  const aboutBtn = findBtn(btns, /Giới thiệu/i);

  const portal = document.createElement("div");
  portal.className = PORTAL_CLASS;

  portal.appendChild(makeItem({
    label: "Bảng phím tắt nhanh...",
    disabled: !shortcutsBtn || shortcutsBtn.disabled,
    onClick: bindNative(nativeMenu, shortcutsBtn)
  }));
  portal.appendChild(makeItem({
    label: "Kiểm tra cập nhật Karamax...",
    onClick: () => {
      closeNativeMenu(nativeMenu);
      window.dispatchEvent(new CustomEvent("karamax:openUpdateModal"));
    }
  }));
  portal.appendChild(makeSep());
  portal.appendChild(makeItem({
    label: "Tài khoản & Bản quyền...",
    onClick: () => {
      closeNativeMenu(nativeMenu);
      const accBtn = document.querySelector('[data-karamax-account-btn="true"]');
      if (accBtn && typeof accBtn.click === "function") accBtn.click();
    }
  }));
  portal.appendChild(makeItem({
    label: "Giới thiệu Karamax...",
    disabled: !aboutBtn || aboutBtn.disabled,
    onClick: bindNative(nativeMenu, aboutBtn)
  }));

  return portal;
}

// ---------------------------------------------------------------------------
// Mount on any open top-level .ks-menu
// ---------------------------------------------------------------------------
function upgradeOpenMenus() {
  const menus = document.querySelectorAll(".ks-menu");
  for (const menu of menus) {
    if (menu.querySelector(`.${PORTAL_CLASS}`) || menu.querySelector("#karamax-pro-file-menu")) continue;
    const trigger = menu.previousElementSibling;
    if (!trigger || trigger.tagName !== "BUTTON") continue;
    const key = MENU_LABEL_TO_KEY[textOf(trigger)];
    if (!key) continue;

    let portal = null;
    if (key === "edit") portal = buildEditMenu(menu);
    else if (key === "template") portal = buildTemplateMenu(menu);
    else if (key === "tool") portal = buildToolMenu(menu);
    else if (key === "window") portal = buildWindowMenu(menu);
    else if (key === "help") portal = buildHelpMenu(menu);

    if (portal) {
      menu.setAttribute("data-kmx-menu-key", key);
      menu.appendChild(portal);
    }
  }
}

function initTopMenusAddon() {
  upgradeOpenMenus();
  const root = document.getElementById("root") || document.body;
  if (!root) return;
  let pending = false;
  const observer = new MutationObserver((muts) => {
    if (pending) return;
    if (!muts.some((m) => m.addedNodes && m.addedNodes.length > 0)) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      upgradeOpenMenus();
    });
  });
  observer.observe(root, { subtree: true, childList: true });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initTopMenusAddon, { once: true });
} else {
  initTopMenusAddon();
}
