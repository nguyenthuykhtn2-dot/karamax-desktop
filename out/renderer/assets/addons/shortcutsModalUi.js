// Karamax Interactive Shortcut Customizer & Custom Profile Manager UI
// Mounted inside "Bảng phím tắt nhanh — Karamax" by helpModalsAddon.js.
// Supports built-in & unlimited user custom profiles, inline create/rename/duplicate/delete,
// click-to-record keycaps, Swap/Overwrite conflict resolution, and JSON export/import.

import {
  KEYMAP_ACTIONS,
  KEYMAP_CATEGORIES,
  eventToCombo,
  formatComboDisplay,
  formatComboParts,
  keymapManager
} from "./keymapEngine.js";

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

function renderStaticKeySequence(keysSpec) {
  const wrap = el("div", "kmx-hm-keys is-static");
  const alts = String(keysSpec || "").split(/\s+\/\s+/);
  alts.forEach((alt, altIdx) => {
    if (altIdx > 0) wrap.appendChild(el("span", "kmx-hm-ksep", "/"));
    const parts = alt.split(/\s+\+\s+/);
    parts.forEach((part, pIdx) => {
      if (pIdx > 0) wrap.appendChild(el("span", "kmx-hm-ksep", "+"));
      wrap.appendChild(el("kbd", "kmx-hm-kbd is-static", part.trim()));
    });
  });
  return wrap;
}

function fillComboKeycaps(container, combo) {
  container.innerHTML = "";
  const parts = formatComboParts(combo);
  if (parts.length === 0) {
    container.appendChild(el("span", "kmx-hm-unassigned", "Chưa gán"));
    return;
  }
  parts.forEach((part, idx) => {
    if (idx > 0) container.appendChild(el("span", "kmx-hm-ksep", "+"));
    container.appendChild(el("kbd", "kmx-hm-kbd", part));
  });
}

export function buildShortcutsShell(modal, closeModal) {
  const totalCount = KEYMAP_ACTIONS.length;
  const shell = el("div", "kmx-hm-shell");

  let activeCat = "all";
  let recordingActionId = null;
  let pendingConflict = null; // { actionId, combo, conflictAction }
  let inlineFormMode = null; // null | "create" | "rename"
  let confirmDeleteArmed = false;
  let confirmResetArmed = false;
  let confirmTimer = null;
  let noticeTimer = null;

  const disarmConfirms = () => {
    confirmDeleteArmed = false;
    confirmResetArmed = false;
    if (confirmTimer) {
      clearTimeout(confirmTimer);
      confirmTimer = null;
    }
  };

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
  closeBtn.addEventListener("click", () => {
    stopRecording();
    closeModal(modal);
  });
  head.appendChild(headLeft);
  head.appendChild(closeBtn);
  shell.appendChild(head);

  // Profile / Preset Bar
  const profileBar = el("div", "kmx-hm-profile-bar");
  const profLeft = el("div", "kmx-hm-prof-left");
  profLeft.appendChild(el("span", "kmx-hm-prof-label", "Bộ phím tắt:"));
  const profSelect = el("select", "kmx-hm-select");
  profSelect.setAttribute("aria-label", "Chọn bộ phím tắt");
  profLeft.appendChild(profSelect);
  const profBadge = el("span", "kmx-hm-prof-badge", "");
  profLeft.appendChild(profBadge);
  profileBar.appendChild(profLeft);

  const profActions = el("div", "kmx-hm-prof-actions");
  const createBtn = el("button", "kmx-hm-pbtn is-accent", "+ Tạo bộ mới");
  createBtn.type = "button";
  const dupBtn = el("button", "kmx-hm-pbtn", "Nhân bản");
  dupBtn.type = "button";
  const renameBtn = el("button", "kmx-hm-pbtn", "Đổi tên");
  renameBtn.type = "button";
  const delBtn = el("button", "kmx-hm-pbtn is-danger", "Xóa");
  delBtn.type = "button";
  const resetBtn = el("button", "kmx-hm-pbtn", "Đặt lại");
  resetBtn.type = "button";
  const exportBtn = el("button", "kmx-hm-pbtn", "Xuất JSON");
  exportBtn.type = "button";
  const importBtn = el("button", "kmx-hm-pbtn", "Nhập JSON");
  importBtn.type = "button";
  const importInput = document.createElement("input");
  importInput.type = "file";
  importInput.accept = ".json,application/json";
  importInput.style.display = "none";

  profActions.append(createBtn, dupBtn, renameBtn, delBtn, resetBtn, exportBtn, importBtn, importInput);
  profileBar.appendChild(profActions);
  shell.appendChild(profileBar);

  // Inline Create / Rename Bar (replaces native prompt)
  const formBar = el("div", "kmx-hm-inline-form");
  formBar.style.display = "none";
  const formLabel = el("span", "kmx-hm-form-label", "");
  const formInput = el("input", "kmx-hm-form-input");
  formInput.type = "text";
  formInput.maxLength = 48;
  const formCloneWrap = el("label", "kmx-hm-form-check");
  const formCloneCb = document.createElement("input");
  formCloneCb.type = "checkbox";
  formCloneCb.checked = true;
  formCloneWrap.append(formCloneCb, el("span", "", "Kế thừa bộ đang chọn"));
  const formSaveBtn = el("button", "kmx-hm-pbtn is-accent", "Lưu");
  formSaveBtn.type = "button";
  const formCancelBtn = el("button", "kmx-hm-pbtn", "Hủy");
  formCancelBtn.type = "button";
  formBar.append(formLabel, formInput, formCloneWrap, formSaveBtn, formCancelBtn);
  shell.appendChild(formBar);

  // Conflict Resolution Banner
  const conflictBar = el("div", "kmx-hm-banner is-warn");
  conflictBar.style.display = "none";
  shell.appendChild(conflictBar);

  // Info / Feedback Notice Banner
  const noticeBar = el("div", "kmx-hm-banner is-info");
  noticeBar.style.display = "none";
  shell.appendChild(noticeBar);

  const showNotice = (msg, kind = "info") => {
    if (noticeTimer) clearTimeout(noticeTimer);
    if (!msg) {
      noticeBar.style.display = "none";
      return;
    }
    noticeBar.className = `kmx-hm-banner is-${kind}`;
    noticeBar.textContent = msg;
    noticeBar.style.display = "flex";
    noticeTimer = setTimeout(() => {
      noticeBar.style.display = "none";
    }, 3800);
  };

  // Search + Category Filter Toolbar
  const toolbar = el("div", "kmx-hm-toolbar");
  const searchWrap = el("div", "kmx-hm-search-wrap");
  searchWrap.appendChild(makeSearchSvg());
  const searchInput = el("input", "kmx-hm-search");
  searchInput.type = "text";
  searchInput.placeholder = "Tìm phím tắt hoặc thao tác (VD: tách câu, tua, Ctrl+S)...";
  const clearBtn = el("button", "kmx-hm-search-clear", "×");
  clearBtn.type = "button";
  clearBtn.title = "Xóa từ khóa tìm kiếm";
  searchWrap.append(searchInput, clearBtn);
  toolbar.appendChild(searchWrap);

  const pillsWrap = el("div", "kmx-hm-pills");
  const filters = [
    { id: "all", label: "Tất cả" },
    { id: "project", label: "Dự án & Tệp" },
    { id: "playback", label: "Phát & Kiểm âm" },
    { id: "edit", label: "Lời & Nhịp" },
    { id: "view", label: "Khung nhìn" },
    { id: "custom", label: "Đã sửa" }
  ];
  const pillButtons = [];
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

  const body = el("div", "kmx-hm-sc-body");
  shell.appendChild(body);

  // Recording state management
  function stopRecording() {
    recordingActionId = null;
    keymapManager.isRecording = false;
  }

  function startRecording(actionId) {
    pendingConflict = null;
    closeInlineForm();
    disarmConfirms();
    recordingActionId = actionId;
    keymapManager.isRecording = true;
    renderConflict();
    renderBody();
  }

  function openInlineForm(mode) {
    stopRecording();
    pendingConflict = null;
    disarmConfirms();
    inlineFormMode = mode;
    const active = keymapManager.getActiveProfile();
    if (mode === "create") {
      formLabel.textContent = "Tên bộ phím mới:";
      formInput.placeholder = "VD: Bộ Karaoke nhanh của tôi...";
      formInput.value = "";
      formCloneWrap.style.display = "inline-flex";
      formCloneCb.checked = true;
      formSaveBtn.textContent = "Tạo & áp dụng";
    } else {
      formLabel.textContent = "Đổi tên bộ phím:";
      formInput.placeholder = "Nhập tên mới...";
      formInput.value = active.name;
      formCloneWrap.style.display = "none";
      formSaveBtn.textContent = "Lưu tên";
    }
    formBar.style.display = "flex";
    renderConflict();
    renderBody();
    setTimeout(() => {
      formInput.focus();
      formInput.select();
    }, 10);
  }

  function closeInlineForm() {
    inlineFormMode = null;
    formBar.style.display = "none";
  }

  function submitInlineForm() {
    const val = formInput.value.trim();
    if (!val) {
      formInput.focus();
      return;
    }
    if (inlineFormMode === "create") {
      const cur = keymapManager.getActiveProfile();
      const created = keymapManager.createProfile(val, { cloneFromId: formCloneCb.checked ? cur.id : null });
      closeInlineForm();
      showNotice(`Đã tạo và áp dụng bộ phím tắt "${created.name}".`, "ok");
    } else if (inlineFormMode === "rename") {
      const cur = keymapManager.getActiveProfile();
      if (keymapManager.renameProfile(cur.id, val)) {
        closeInlineForm();
        showNotice(`Đã đổi tên bộ phím thành "${val}".`, "ok");
      }
    }
    renderAll();
  }

  function applyBindingResult(actionId, combo, opts = {}) {
    const res = keymapManager.setBinding(actionId, combo, opts);
    pendingConflict = null;
    stopRecording();
    if (res.autoForked) {
      showNotice(`Đã tự tạo bộ tùy chỉnh "${res.profile.name}" và lưu phím mới.`, "ok");
    } else if (combo) {
      showNotice(`Đã gán phím ${formatComboDisplay(combo)}.`, "ok");
    } else {
      showNotice("Đã gỡ phím tắt khỏi thao tác này.", "info");
    }
    renderAll();
  }

  function renderConflict() {
    if (!pendingConflict) {
      conflictBar.style.display = "none";
      conflictBar.innerHTML = "";
      return;
    }
    const { actionId, combo, conflictAction } = pendingConflict;
    conflictBar.innerHTML = "";
    const msg = el("span", "kmx-hm-banner-text");
    msg.innerHTML = `Phím <strong>${formatComboDisplay(combo)}</strong> đang dùng cho "<strong>${conflictAction.desc}</strong>".`;
    const acts = el("div", "kmx-hm-banner-acts");
    const swapBtn = el("button", "kmx-hm-pbtn is-accent", "Hoán đổi 2 phím");
    swapBtn.type = "button";
    swapBtn.addEventListener("click", () => {
      applyBindingResult(actionId, combo, { mode: "swap", conflictActionId: conflictAction.id });
    });
    const overBtn = el("button", "kmx-hm-pbtn is-danger", "Ghi đè (gỡ phím cũ)");
    overBtn.type = "button";
    overBtn.addEventListener("click", () => {
      applyBindingResult(actionId, combo, { mode: "overwrite", conflictActionId: conflictAction.id });
    });
    const cancelBtn = el("button", "kmx-hm-pbtn", "Hủy");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      pendingConflict = null;
      renderConflict();
    });
    acts.append(swapBtn, overBtn, cancelBtn);
    conflictBar.append(msg, acts);
    conflictBar.style.display = "flex";
  }

  function renderProfileBar() {
    const snap = keymapManager.getSnapshot();
    const active = snap.activeProfile;
    const customCount = keymapManager.countCustomized(active);

    profSelect.innerHTML = "";
    const builtGroup = document.createElement("optgroup");
    builtGroup.label = "Bộ có sẵn";
    const custGroup = document.createElement("optgroup");
    custGroup.label = "Bộ tùy chỉnh của bạn";

    for (const p of snap.profiles) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      if (p.id === active.id) opt.selected = true;
      if (p.builtin) builtGroup.appendChild(opt);
      else custGroup.appendChild(opt);
    }
    profSelect.appendChild(builtGroup);
    if (custGroup.children.length > 0) profSelect.appendChild(custGroup);

    if (active.builtin) {
      profBadge.textContent = customCount > 0 ? `Có sẵn · ${customCount} khác mặc định` : "Có sẵn";
      profBadge.className = "kmx-hm-prof-badge";
    } else {
      profBadge.textContent = customCount > 0 ? `Tùy chỉnh · ${customCount} phím đã sửa` : "Tùy chỉnh";
      profBadge.className = "kmx-hm-prof-badge is-custom";
    }

    renameBtn.style.display = active.builtin ? "none" : "inline-flex";
    delBtn.style.display = active.builtin ? "none" : "inline-flex";
    delBtn.textContent = confirmDeleteArmed ? "Nhấn lại để xóa?" : "Xóa";
    resetBtn.style.display = !active.builtin && customCount > 0 ? "inline-flex" : "none";
    resetBtn.textContent = confirmResetArmed ? "Xác nhận đặt lại?" : "Đặt lại";

    const customPill = pillButtons.find((p) => p.id === "custom");
    if (customPill) {
      customPill.btn.textContent = customCount > 0 ? `Đã sửa (${customCount})` : "Đã sửa";
    }
  }

  function renderBody() {
    const active = keymapManager.getActiveProfile();
    const q = normalizeVi(searchInput.value.trim());
    clearBtn.classList.toggle("is-visible", q.length > 0);
    body.innerHTML = "";

    const matchedCats = [];
    let visibleCount = 0;

    for (const cat of KEYMAP_CATEGORIES) {
      if (activeCat !== "all" && activeCat !== "custom" && cat.id !== activeCat) continue;
      const catActions = KEYMAP_ACTIONS.filter((a) => a.cat === cat.id);
      const filtered = catActions.filter((act) => {
        const isCust = act.editable !== false && keymapManager.isCustomized(act.id, active);
        if (activeCat === "custom" && !isCust) return false;
        if (!q) return true;
        const keyStr = act.editable === false ? act.staticKeys : formatComboDisplay(keymapManager.getEffectiveCombo(act.id, active));
        const hay = normalizeVi(`${keyStr} ${act.desc} ${act.hint || ""} ${cat.title}`);
        return hay.includes(q);
      });
      if (filtered.length > 0) {
        visibleCount += filtered.length;
        matchedCats.push({ ...cat, items: filtered });
      }
    }

    const customTotal = keymapManager.countCustomized(active);
    countBadge.textContent =
      q || activeCat !== "all"
        ? `${visibleCount} / ${totalCount}`
        : customTotal > 0
          ? `${totalCount} phím · ${customTotal} đã sửa`
          : `${totalCount} phím tắt`;

    if (matchedCats.length === 0) {
      const emptyMsg =
        activeCat === "custom" && !q
          ? "Chưa có phím tắt nào được tùy chỉnh trong bộ này. Bấm trực tiếp vào ô phím tắt bất kỳ để đổi."
          : `Không tìm thấy phím tắt nào phù hợp với "${searchInput.value.trim()}".`;
      body.appendChild(el("div", "kmx-hm-empty", emptyMsg));
      return;
    }

    const buildCard = (cat) => {
      const card = el("section", "kmx-hm-card");
      const cHead = el("div", "kmx-hm-card-head");
      cHead.appendChild(el("span", "kmx-hm-card-title", cat.title));
      cHead.appendChild(el("span", "kmx-hm-card-count", String(cat.items.length)));
      card.appendChild(cHead);

      const rows = el("div", "kmx-hm-rows");
      for (const act of cat.items) {
        const isRec = recordingActionId === act.id;
        const isCust = act.editable !== false && keymapManager.isCustomized(act.id, active);
        const row = el("div", `kmx-hm-row${isRec ? " is-recording" : ""}${isCust ? " is-custom" : ""}`);

        const descWrap = el("div", "kmx-hm-desc-wrap");
        const descLine = el("div", "kmx-hm-desc-line");
        if (isCust) descLine.appendChild(el("span", "kmx-hm-custom-dot"));
        descLine.appendChild(el("span", "kmx-hm-desc", act.desc));
        descWrap.appendChild(descLine);
        if (act.hint) descWrap.appendChild(el("span", "kmx-hm-hint", act.hint));
        row.appendChild(descWrap);

        if (act.editable === false) {
          const stWrap = renderStaticKeySequence(act.staticKeys);
          stWrap.title = "Thao tác chuột / hệ thống cố định";
          row.appendChild(stWrap);
        } else {
          const rightCtrl = el("div", "kmx-hm-key-ctrl");
          const effCombo = keymapManager.getEffectiveCombo(act.id, active);
          const keyBtn = el(
            "button",
            `kmx-hm-key-btn${isRec ? " is-recording" : ""}${isCust ? " is-custom" : ""}${!effCombo ? " is-empty" : ""}`
          );
          keyBtn.type = "button";
          keyBtn.dataset.actionId = act.id;
          keyBtn.title = isRec
            ? "Nhấn tổ hợp phím mới · Backspace để gỡ · Esc để hủy"
            : `Bấm để đổi phím tắt (Mặc định: ${formatComboDisplay(act.defaultCombo)})`;

          if (isRec) {
            keyBtn.appendChild(el("span", "kmx-hm-rec-text", "Nhấn phím..."));
          } else {
            fillComboKeycaps(keyBtn, effCombo);
          }

          keyBtn.addEventListener("click", () => {
            if (recordingActionId === act.id) {
              stopRecording();
              renderBody();
            } else {
              startRecording(act.id);
            }
          });
          rightCtrl.appendChild(keyBtn);

          if (isCust && !active.builtin) {
            const rst = el("button", "kmx-hm-row-reset", "↺");
            rst.type = "button";
            rst.title = `Khôi phục về mặc định (${formatComboDisplay(act.defaultCombo)})`;
            rst.addEventListener("click", (ev) => {
              ev.stopPropagation();
              keymapManager.resetAction(act.id);
              renderAll();
            });
            rightCtrl.appendChild(rst);
          }
          row.appendChild(rightCtrl);
        }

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
    if (leftCol.childNodes.length === 0) body.appendChild(rightCol);
    else if (rightCol.childNodes.length === 0) body.appendChild(leftCol);
    else {
      grid.append(leftCol, rightCol);
      body.appendChild(grid);
    }
  }

  function renderAll() {
    renderProfileBar();
    renderConflict();
    renderBody();
  }

  // Profile Bar Event Handlers
  profSelect.addEventListener("change", () => {
    stopRecording();
    pendingConflict = null;
    closeInlineForm();
    disarmConfirms();
    keymapManager.selectProfile(profSelect.value);
    showNotice(`Đang áp dụng bộ phím tắt "${keymapManager.getActiveProfile().name}".`, "info");
    renderAll();
  });

  createBtn.addEventListener("click", () => openInlineForm("create"));
  renameBtn.addEventListener("click", () => openInlineForm("rename"));

  dupBtn.addEventListener("click", () => {
    stopRecording();
    pendingConflict = null;
    closeInlineForm();
    disarmConfirms();
    const cur = keymapManager.getActiveProfile();
    const copy = keymapManager.createProfile(`${cur.name} (Bản sao)`, { cloneFromId: cur.id });
    showNotice(`Đã nhân bản thành bộ "${copy.name}".`, "ok");
    renderAll();
  });

  delBtn.addEventListener("click", () => {
    const cur = keymapManager.getActiveProfile();
    if (cur.builtin) return;
    if (!confirmDeleteArmed) {
      disarmConfirms();
      confirmDeleteArmed = true;
      renderProfileBar();
      confirmTimer = setTimeout(() => {
        confirmDeleteArmed = false;
        renderProfileBar();
      }, 3500);
      return;
    }
    const deletedName = cur.name;
    disarmConfirms();
    keymapManager.deleteProfile(cur.id);
    showNotice(`Đã xóa bộ phím "${deletedName}" và quay về Karamax Mặc định.`, "info");
    renderAll();
  });

  resetBtn.addEventListener("click", () => {
    const cur = keymapManager.getActiveProfile();
    if (cur.builtin) return;
    if (!confirmResetArmed) {
      disarmConfirms();
      confirmResetArmed = true;
      renderProfileBar();
      confirmTimer = setTimeout(() => {
        confirmResetArmed = false;
        renderProfileBar();
      }, 3500);
      return;
    }
    disarmConfirms();
    keymapManager.resetActiveProfile();
    showNotice(`Đã đặt lại toàn bộ phím tắt trong "${cur.name}" về mặc định.`, "info");
    renderAll();
  });

  exportBtn.addEventListener("click", () => {
    const cur = keymapManager.getActiveProfile();
    const json = keymapManager.exportProfileJson(cur.id);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = normalizeVi(cur.name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "karamax-keymap";
    a.href = url;
    a.download = `${slug}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showNotice(`Đã xuất bộ phím "${cur.name}" thành tệp JSON.`, "ok");
  });

  importBtn.addEventListener("click", () => importInput.click());
  importInput.addEventListener("change", async () => {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const imported = keymapManager.importProfileJson(text);
      showNotice(`Đã nhập và áp dụng bộ phím "${imported.name}".`, "ok");
      renderAll();
    } catch (err) {
      showNotice(err?.message || "Không đọc được tệp bộ phím tắt JSON.", "err");
    }
  });

  formSaveBtn.addEventListener("click", submitInlineForm);
  formCancelBtn.addEventListener("click", closeInlineForm);
  formInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      ev.stopPropagation();
      submitInlineForm();
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeInlineForm();
    } else {
      ev.stopPropagation();
    }
  });

  // Search box events
  searchInput.addEventListener("input", renderBody);
  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && searchInput.value) {
      ev.preventDefault();
      ev.stopPropagation();
      searchInput.value = "";
      renderBody();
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

  // Global capture listener while modal is mounted for recording shortcuts & Esc handling
  const onWindowKeydown = (ev) => {
    if (!shell.isConnected) {
      stopRecording();
      window.removeEventListener("keydown", onWindowKeydown, true);
      return;
    }
    if (recordingActionId) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (ev.key === "Escape") {
        stopRecording();
        renderBody();
        return;
      }
      if (ev.key === "Backspace" && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
        applyBindingResult(recordingActionId, "");
        return;
      }
      const combo = eventToCombo(ev);
      if (!combo) return; // modifier-only keypress (Ctrl/Shift/Alt alone)
      const conflict = keymapManager.findConflict(combo, recordingActionId);
      if (conflict) {
        const targetId = recordingActionId;
        stopRecording();
        pendingConflict = { actionId: targetId, combo, conflictAction: conflict };
        renderConflict();
        renderBody();
        return;
      }
      applyBindingResult(recordingActionId, combo);
      return;
    }
    if (ev.key === "Escape" && (inlineFormMode || pendingConflict)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (inlineFormMode) closeInlineForm();
      if (pendingConflict) {
        pendingConflict = null;
        renderConflict();
      }
    }
  };
  window.addEventListener("keydown", onWindowKeydown, true);

  // Footer
  const foot = el("div", "kmx-hm-foot");
  foot.appendChild(
    el("span", "kmx-hm-foot-note", "Mẹo: Bấm vào ô phím để gán phím mới · Backspace để gỡ phím · Tự động lưu ngay")
  );
  const footActions = el("div", "kmx-hm-foot-actions");
  const doneBtn = el("button", "kmx-hm-btn kmx-hm-btn-primary", "Đóng");
  doneBtn.type = "button";
  doneBtn.addEventListener("click", () => {
    stopRecording();
    closeModal(modal);
  });
  footActions.appendChild(doneBtn);
  foot.appendChild(footActions);
  shell.appendChild(foot);

  renderAll();
  return shell;
}
