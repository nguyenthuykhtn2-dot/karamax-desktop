// Karamax Pro Help Modals Redesign (Phím tắt nhanh & Giới thiệu Karamax)
// Upgrades both Help dialogs into structured, searchable, flat-dark workstation modals
// without mutating or breaking React's modal unmount lifecycle.

const API_BASE = "http://127.0.0.1:3008";
const FALLBACK_VERSION = "1.5.11";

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

function normalizeVi(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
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

function renderKeySequence(keysSpec) {
  const wrap = el("div", "kmx-hm-keys");
  // Split alternatives by " / " and combinations by " + "
  const alts = String(keysSpec).split(/\s+\/\s+/);
  alts.forEach((alt, altIdx) => {
    if (altIdx > 0) wrap.appendChild(el("span", "kmx-hm-ksep", "/"));
    const parts = alt.split(/\s+\+\s+/);
    parts.forEach((part, pIdx) => {
      if (pIdx > 0) wrap.appendChild(el("span", "kmx-hm-ksep", "+"));
      wrap.appendChild(el("kbd", "kmx-hm-kbd", part.trim()));
    });
  });
  return wrap;
}

const SHORTCUT_CATEGORIES = [
  {
    id: "project",
    col: 0,
    title: "Dự án & Tệp",
    items: [
      { keys: "Ctrl + N", desc: "Tạo dự án mới" },
      { keys: "Ctrl + W", desc: "Đóng tab dự án hiện tại" },
      { keys: "Ctrl + O", desc: "Nhập Video / Tệp nhạc vào dự án" },
      { keys: "Ctrl + T", desc: "Tải tệp mẫu cấu hình (.kstpl)" },
      { keys: "Ctrl + S", desc: "Lưu dự án ngay", hint: "Hệ thống vẫn tự động lưu ngầm liên tục" },
      { keys: "Ctrl + Shift + S", desc: "Xuất nhanh tệp Karamax (.kmx)", hint: "Kéo thả trực tiếp vào Premiere Pro / After Effects" }
    ]
  },
  {
    id: "playback",
    col: 0,
    title: "Phát nhạc & Kiểm âm",
    items: [
      { keys: "Space", desc: "Phát / Tạm dừng" },
      { keys: "J / K / L", desc: "Tua lùi / Dừng / Tua đi nhanh", hint: "Nhấn nhiều lần J hoặc L để tăng tốc độ tua" },
      { keys: "← / →", desc: "Tua lùi / tới ±0.25s", hint: "Giữ thêm Shift để tua ±1 giây" },
      { keys: "Home / End", desc: "Nhảy đầu đọc về đầu bài / cuối bài" },
      { keys: "1 / 2 / 3", desc: "Đổi kênh nghe: Nhạc nền / Gốc / Giọng hát" },
      { keys: "M", desc: "Tắt / Bật tiếng loa nghe thử" },
      { keys: "R", desc: "Bắt đầu Ghi nhịp thủ công (Karamax Record)" }
    ]
  },
  {
    id: "view",
    col: 0,
    title: "Khung nhìn, Màn hình & Timeline",
    items: [
      { keys: "Kéo chuột trái", desc: "Di chuyển vị trí video trên màn hình", hint: "Giữ Shift khóa trục · giữ Alt tắt hít tâm" },
      { keys: "Ctrl + + / -", desc: "Phóng to / Thu nhỏ Timeline nhanh" },
      { keys: "Ctrl + = / - / 0", desc: "Phóng to / Thu nhỏ / Vừa khung 100%" },
      { keys: "Ctrl / Alt + Cuộn", desc: "Phóng to Timeline / Cuộn ngang mượt" },
      { keys: "Shift / Alt + Kéo", desc: "Dời dây chuyền / Nhân bản câu trên Timeline" },
      { keys: "F4 / Ctrl + Shift + F", desc: "Mở Thuộc tính / Phóng to màn hình xem trước" },
      { keys: "Esc", desc: "Bỏ chọn / Hủy vùng quét / Đóng hộp thoại" }
    ]
  },
  {
    id: "edit",
    col: 1,
    title: "Biên tập Lời & Nhịp",
    items: [
      { keys: "F2 / Double-click", desc: "Sửa nhanh chữ câu / từ đang chọn" },
      { keys: "Ctrl + F", desc: "Tìm kiếm & lọc câu lời theo vai hát" },
      { keys: "Ctrl + Z / Ctrl + Y", desc: "Hoàn tác / Làm lại" },
      { keys: "Ctrl + A / C / X / V", desc: "Chọn hết / Sao chép / Cắt / Dán câu lời" },
      { keys: "Ctrl + D / Del", desc: "Nhân bản câu / Xóa mục đang chọn" },
      { keys: "Ctrl + Enter", desc: "Thêm câu mới tại đầu đọc", hint: "Hoặc giữ Ctrl + Click vào vùng trống" },
      { keys: "Ctrl + B / Ctrl + G", desc: "Tách câu tại đầu đọc / Gộp câu" },
      { keys: "Q / W", desc: "Xóa bên trái / Xóa bên phải tại đầu phát" },
      { keys: "B / V", desc: "Dao cắt chữ trên Timeline / Con trỏ chọn" },
      { keys: "Alt + ↑ / ↓", desc: "Di chuyển thứ tự câu lên / xuống" },
      { keys: "S", desc: "Bật / Tắt đèn báo vào nhịp (Signal)" },
      { keys: "I / O", desc: "Đặt điểm Bắt đầu / Kết thúc câu tại đầu đọc" },
      { keys: "[ / ]", desc: "Giảm / Tăng thời lượng câu (±0.25s)" },
      { keys: "Alt + ← / →", desc: "Dịch nhịp câu / chữ ±50ms", hint: "Giữ thêm Shift để dịch ±250ms" },
      { keys: "Ctrl + L / Ctrl + E", desc: "Lấp khe chữ / Chia đều nhịp chữ", hint: "Giữ thêm Shift để áp dụng cho toàn bài" }
    ]
  }
];

function makeKeyboardSvg() {
  const span = el("span", "kmx-hm-icon-badge");
  span.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="2" y="5" width="20" height="14" rx="2"/>' +
    '<path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8"/>' +
    "</svg>";
  return span;
}

function makeSearchSvg() {
  const span = el("span", "kmx-hm-search-ico");
  span.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>' +
    "</svg>";
  return span;
}

function buildShortcutsShell(modal) {
  const totalCount = SHORTCUT_CATEGORIES.reduce((sum, c) => sum + c.items.length, 0);
  const shell = el("div", "kmx-hm-shell");

  // Header
  const head = el("div", "kmx-hm-head");
  const headLeft = el("div", "kmx-hm-head-left");
  headLeft.appendChild(makeKeyboardSvg());
  headLeft.appendChild(el("span", "kmx-hm-title", "Bảng phím tắt nhanh — Karamax"));
  const countBadge = el("span", "kmx-hm-count", `${totalCount} phím tắt`);
  headLeft.appendChild(countBadge);
  const closeBtn = el("button", "kmx-hm-close", "×");
  closeBtn.type = "button";
  closeBtn.title = "Đóng (Esc)";
  closeBtn.addEventListener("click", () => closeNativeHelpModal(modal));
  head.appendChild(headLeft);
  head.appendChild(closeBtn);
  shell.appendChild(head);

  // Toolbar: Search + Category Filter Pills
  const toolbar = el("div", "kmx-hm-toolbar");
  const searchWrap = el("div", "kmx-hm-search-wrap");
  searchWrap.appendChild(makeSearchSvg());
  const searchInput = el("input", "kmx-hm-search");
  searchInput.type = "text";
  searchInput.placeholder = "Tìm phím tắt hoặc thao tác (VD: tách câu, tua, Ctrl+S)...";
  const clearBtn = el("button", "kmx-hm-search-clear", "×");
  clearBtn.type = "button";
  clearBtn.title = "Xóa từ khóa tìm kiếm";
  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(clearBtn);
  toolbar.appendChild(searchWrap);

  const pillsWrap = el("div", "kmx-hm-pills");
  const filters = [
    { id: "all", label: "Tất cả" },
    { id: "project", label: "Dự án & Tệp" },
    { id: "playback", label: "Phát & Kiểm âm" },
    { id: "edit", label: "Lời & Nhịp" },
    { id: "view", label: "Khung nhìn" }
  ];
  let activeCat = "all";
  const pillButtons = [];

  const body = el("div", "kmx-hm-sc-body");

  const renderBody = () => {
    const q = normalizeVi(searchInput.value.trim());
    clearBtn.classList.toggle("is-visible", q.length > 0);
    body.innerHTML = "";

    const matchedCats = [];
    let visibleCount = 0;
    for (const cat of SHORTCUT_CATEGORIES) {
      if (activeCat !== "all" && cat.id !== activeCat) continue;
      const items = q
        ? cat.items.filter((it) => {
            const hay = normalizeVi(`${it.keys} ${it.desc} ${it.hint || ""} ${cat.title}`);
            return hay.includes(q);
          })
        : cat.items;
      if (items.length > 0) {
        visibleCount += items.length;
        matchedCats.push({ ...cat, items });
      }
    }

    countBadge.textContent = q || activeCat !== "all" ? `${visibleCount} / ${totalCount}` : `${totalCount} phím tắt`;

    if (matchedCats.length === 0) {
      body.appendChild(el("div", "kmx-hm-empty", `Không tìm thấy phím tắt nào phù hợp với "${searchInput.value.trim()}".`));
      return;
    }

    const buildCard = (cat) => {
      const card = el("section", "kmx-hm-card");
      const cHead = el("div", "kmx-hm-card-head");
      cHead.appendChild(el("span", "kmx-hm-card-title", cat.title));
      cHead.appendChild(el("span", "kmx-hm-card-count", String(cat.items.length)));
      card.appendChild(cHead);

      const rows = el("div", "kmx-hm-rows");
      for (const it of cat.items) {
        const row = el("div", "kmx-hm-row");
        const descWrap = el("div", "kmx-hm-desc-wrap");
        descWrap.appendChild(el("span", "kmx-hm-desc", it.desc));
        if (it.hint) descWrap.appendChild(el("span", "kmx-hm-hint", it.hint));
        row.appendChild(descWrap);
        row.appendChild(renderKeySequence(it.keys));
        rows.appendChild(row);
      }
      card.appendChild(rows);
      return card;
    };

    if (matchedCats.length === 1) {
      body.appendChild(buildCard(matchedCats[0]));
      return;
    }

    const grid = el("div", "kmx-hm-sc-grid");
    const leftCol = el("div", "kmx-hm-sc-col");
    const rightCol = el("div", "kmx-hm-sc-col");
    for (const cat of matchedCats) {
      if (cat.col === 1) rightCol.appendChild(buildCard(cat));
      else leftCol.appendChild(buildCard(cat));
    }
    if (leftCol.childNodes.length === 0) {
      body.appendChild(rightCol);
    } else if (rightCol.childNodes.length === 0) {
      body.appendChild(leftCol);
    } else {
      grid.appendChild(leftCol);
      grid.appendChild(rightCol);
      body.appendChild(grid);
    }
  };

  for (const f of filters) {
    const btn = el("button", `kmx-hm-pill${f.id === activeCat ? " is-active" : ""}`, f.label);
    btn.type = "button";
    btn.addEventListener("click", () => {
      activeCat = f.id;
      for (const p of pillButtons) p.btn.classList.toggle("is-active", p.id === activeCat);
      renderBody();
    });
    pillButtons.push({ id: f.id, btn });
    pillsWrap.appendChild(btn);
  }
  toolbar.appendChild(pillsWrap);
  shell.appendChild(toolbar);

  // Stop global hotkeys while typing in search
  searchInput.addEventListener("input", renderBody);
  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (searchInput.value) {
        ev.preventDefault();
        ev.stopPropagation();
        searchInput.value = "";
        renderBody();
      }
      return;
    }
    ev.stopPropagation();
  });
  searchInput.addEventListener("keyup", (ev) => ev.stopPropagation());
  searchInput.addEventListener("keypress", (ev) => ev.stopPropagation());

  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    searchInput.focus();
    renderBody();
  });

  shell.appendChild(body);
  renderBody();

  // Footer
  const foot = el("div", "kmx-hm-foot");
  foot.appendChild(el("span", "kmx-hm-foot-note", "Mẹo: Nhấn Esc để đóng hộp thoại bất cứ lúc nào"));
  const footActions = el("div", "kmx-hm-foot-actions");
  const doneBtn = el("button", "kmx-hm-btn kmx-hm-btn-primary", "Đóng");
  doneBtn.type = "button";
  doneBtn.addEventListener("click", () => closeNativeHelpModal(modal));
  footActions.appendChild(doneBtn);
  foot.appendChild(footActions);
  shell.appendChild(foot);

  return shell;
}

function buildAboutShell(modal) {
  const shell = el("div", "kmx-hm-shell");

  // Header
  const head = el("div", "kmx-hm-head");
  const headLeft = el("div", "kmx-hm-head-left");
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

  // Hero
  const hero = el("div", "kmx-hm-hero");
  hero.appendChild(el("div", "kmx-hm-logo", "K"));
  const heroMeta = el("div", "kmx-hm-hero-meta");
  const brandRow = el("div", "kmx-hm-brand-row");
  brandRow.appendChild(el("span", "kmx-hm-brand-name", "Karamax"));
  const verPill = el("span", "kmx-hm-ver-pill", `v${cachedAppVersion || FALLBACK_VERSION}`);
  brandRow.appendChild(verPill);
  heroMeta.appendChild(brandRow);
  heroMeta.appendChild(
    el("div", "kmx-hm-tagline", "AI Karaoke Video Workstation — Trạm biên tập, canh nhịp & xuất video Karaoke chuyên nghiệp.")
  );
  hero.appendChild(heroMeta);
  body.appendChild(hero);

  // 2x2 Capabilities Grid
  const featGrid = el("div", "kmx-hm-feat-grid");
  const feats = [
    {
      title: "Karamax Stem HD / Lite",
      sub: "Tách nhạc nền & giọng hát sạch bằng GPU/CPU ngay trên máy tính."
    },
    {
      title: "Karamax Sync Pro (±14ms)",
      sub: "Canh nhịp từng âm tiết tự động chuẩn xác, hỗ trợ Liên khúc & Mashup."
    },
    {
      title: "Premiere .KMX & CapCut",
      sub: "Xuất phụ đề alpha nguyên bản kéo-thả trực tiếp vào Premiere Pro & CapCut PC."
    },
    {
      title: "Render 4K 60fps NVENC",
      sub: "Tăng tốc phần cứng, xem trước 1:1 WYSIWYG, đầy đủ font UVN / UTM / VNI."
    }
  ];
  for (const f of feats) {
    const card = el("div", "kmx-hm-feat-card");
    card.appendChild(el("div", "kmx-hm-feat-title", f.title));
    card.appendChild(el("div", "kmx-hm-feat-sub", f.sub));
    featGrid.appendChild(card);
  }
  body.appendChild(featGrid);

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
      modal.appendChild(buildShortcutsShell(modal));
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
  const observer = new MutationObserver(() => {
    upgradeHelpModals();
  });
  observer.observe(root, { subtree: true, childList: true });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initHelpModalsAddon, { once: true });
} else {
  initHelpModalsAddon();
}
