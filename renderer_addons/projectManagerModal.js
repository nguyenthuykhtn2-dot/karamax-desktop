// Karamax CapCut-Style Project Manager Modal & Tab Bar Trigger
// Lets users browse, search, open, create, rename, duplicate, and permanently delete
// isolated per-project folders (with optional instant Beat/Vocal temp purge).
// Strictly mounts to document.body ONLY while open and detaches cleanly on close (Space-safe).

import { u as useStudioStore } from "../index-BMfrwukX.js";

const API_BASE = "http://127.0.0.1:3008";
const TRIGGER_ATTR = "data-kmx-project-manager-btn";

const GRID_SVG =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg>';

let activeBackdrop = null;
let cachedProjects = [];
let totalTempBytes = 0;
let searchQuery = "";
let editingRenameId = null;
let confirmingDeleteId = null;
let statusMessage = "";

function el(tag, className = "", text = "") {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}

function foldVi(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0111/g, "d")
    .trim();
}

function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return "0 MB";
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return "—";
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function fmtTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function closeModal() {
  if (!activeBackdrop) return;
  const node = activeBackdrop;
  activeBackdrop = null;
  editingRenameId = null;
  confirmingDeleteId = null;
  statusMessage = "";
  try {
    node.removeAttribute("aria-modal");
    const m = node.querySelector(".ks-modal");
    if (m) m.classList.remove("ks-modal");
    node.remove();
  } catch {
    // ignore
  }
}

async function syncCurrentWorkspaceFirst() {
  try {
    const st = useStudioStore.getState();
    if (!st || typeof st.getWorkspaceSnapshot !== "function" || !st.workspaceHydrated) return;
    const snap = st.getWorkspaceSnapshot();
    await fetch(`${API_BASE}/api/projects/workspace`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snap)
    });
  } catch {
    // non-fatal
  }
}

async function fetchLibrary() {
  const st = useStudioStore.getState();
  const openIds = Array.isArray(st?.projects)
    ? st.projects.filter((p) => p && p.origin !== "batch").map((p) => p.id)
    : [];
  const qs = openIds.length > 0 ? `?openIds=${encodeURIComponent(openIds.join(","))}` : "";
  const res = await fetch(`${API_BASE}/api/projects/library${qs}`);
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || "Không tải được danh sách dự án.");
  cachedProjects = Array.isArray(data.projects) ? data.projects : [];
  totalTempBytes = Number(data.totalTempBytes) || 0;
}

async function openProjectFromLibrary(item) {
  const st = useStudioStore.getState();
  const openTab = Array.isArray(st?.projects)
    ? st.projects.find((p) => p && p.origin !== "batch" && p.id === item.id)
    : null;
  if (openTab) {
    closeModal();
    if (st.studioMode !== "single" && typeof st.setStudioMode === "function") st.setStudioMode("single");
    st.switchProject?.(openTab.id);
    st.setStatusBanner?.(`Đã chuyển sang dự án "${openTab.name}"`);
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/projects/library/${encodeURIComponent(item.id)}`);
    const data = await res.json();
    if (!res.ok || !data.ok || !data.project) {
      throw new Error(data.error || "Không tìm thấy tệp dự án.");
    }
    const proj = data.project;
    if (data.isolatedSettings) {
      proj.__isolatedSettings = data.isolatedSettings;
    }
    closeModal();
    window.dispatchEvent(new CustomEvent("karastudio:pause"));
    if (st.studioMode !== "single" && typeof st.setStudioMode === "function") st.setStudioMode("single");
    st.importProjectData?.(proj);
    st.setStatusBanner?.(`Đã mở dự án "${proj.name}" từ thư viện.`);
  } catch (err) {
    statusMessage = `Lỗi mở dự án: ${err instanceof Error ? err.message : String(err)}`;
    renderBodyAndFooter();
  }
}

async function renameProjectInLibrary(item, nextName) {
  const clean = String(nextName || "").trim();
  if (!clean) return;
  try {
    const res = await fetch(`${API_BASE}/api/projects/library/${encodeURIComponent(item.id)}/rename`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: clean })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Đổi tên thất bại.");
    const st = useStudioStore.getState();
    if (Array.isArray(st?.projects) && st.projects.some((p) => p && p.id === item.id)) {
      st.renameProject?.(item.id, clean);
    }
    editingRenameId = null;
    statusMessage = `Đã đổi tên dự án thành "${clean}".`;
    await fetchLibrary();
    renderBodyAndFooter();
  } catch (err) {
    statusMessage = `Lỗi đổi tên: ${err instanceof Error ? err.message : String(err)}`;
    renderBodyAndFooter();
  }
}

async function duplicateProjectInLibrary(item) {
  try {
    const res = await fetch(`${API_BASE}/api/projects/library/${encodeURIComponent(item.id)}/duplicate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.project) throw new Error(data.error || "Nhân bản thất bại.");
    statusMessage = `Đã nhân bản thành "${data.project.name}".`;
    await fetchLibrary();
    renderBodyAndFooter();
  } catch (err) {
    statusMessage = `Lỗi nhân bản: ${err instanceof Error ? err.message : String(err)}`;
    renderBodyAndFooter();
  }
}

async function deleteProjectInLibrary(item, purgeTemp) {
  try {
    const st = useStudioStore.getState();
    if (Array.isArray(st?.projects) && st.projects.some((p) => p && p.id === item.id)) {
      st.deleteProject?.(item.id);
      await syncCurrentWorkspaceFirst();
    }
    const res = await fetch(
      `${API_BASE}/api/projects/library/${encodeURIComponent(item.id)}?purgeTemp=${purgeTemp ? "1" : "0"}&removeFromWorkspace=1`,
      { method: "DELETE" }
    );
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Xóa dự án thất bại.");
    window.__karamaxIsolation?.removeProject?.(item.id);
    confirmingDeleteId = null;
    const freed = Number(data.freedBytes) || 0;
    statusMessage = freed > 0
      ? `Đã xóa "${item.name}" và giải phóng ${fmtBytes(freed)} dung lượng tạm.`
      : `Đã xóa dự án "${item.name}".`;
    await fetchLibrary();
    renderBodyAndFooter();
  } catch (err) {
    statusMessage = `Lỗi xóa dự án: ${err instanceof Error ? err.message : String(err)}`;
    renderBodyAndFooter();
  }
}

function renderCard(item) {
  const card = el("div", `kmx-pm-card${item.isOpen ? " is-open" : ""}`);

  const top = el("div", "kmx-pm-card-top");
  top.appendChild(el("div", "kmx-pm-card-name", item.name));
  if (item.mediaMissing) {
    top.appendChild(el("span", "kmx-pm-pill is-warn", "Thiếu media"));
  } else if (item.isOpen) {
    top.appendChild(el("span", "kmx-pm-pill is-open", "Đang mở"));
  } else {
    top.appendChild(el("span", "kmx-pm-pill", "Đã lưu"));
  }
  card.appendChild(top);

  const meta = el("div", "kmx-pm-meta");
  meta.appendChild(el("span", "", `Thời lượng: ${fmtDur(item.duration)}`));
  meta.appendChild(el("span", "", `${item.timedLyricsCount || item.lyricsCount || 0} câu`));
  meta.appendChild(el("span", "", `Tạm: ${fmtBytes(item.tempBytes)}`));
  meta.appendChild(el("span", "", fmtTime(item.updatedAt)));
  card.appendChild(meta);

  const chips = el("div", "kmx-pm-chips");
  if (item.hasBeat) chips.appendChild(el("span", "kmx-pm-chip is-ok", "Beat ✓"));
  if (item.hasVocals) chips.appendChild(el("span", "kmx-pm-chip is-ok", "Vocal ✓"));
  if (item.activeTemplateName) {
    chips.appendChild(el("span", "kmx-pm-chip", `Mẫu: ${item.activeTemplateName}`));
  } else if (item.selectedPreset) {
    chips.appendChild(el("span", "kmx-pm-chip", item.selectedPreset));
  }
  if (chips.childElementCount > 0) card.appendChild(chips);

  if (editingRenameId === item.id) {
    const box = el("div", "kmx-pm-inline-box");
    const inp = el("input", "kmx-pm-search");
    inp.style.minWidth = "0";
    inp.value = item.name;
    inp.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") void renameProjectInLibrary(item, inp.value);
      if (ev.key === "Escape") {
        editingRenameId = null;
        renderBodyAndFooter();
      }
    });
    const row = el("div", "kmx-pm-inline-row");
    const okBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs is-primary", "Lưu tên");
    okBtn.type = "button";
    okBtn.addEventListener("click", () => void renameProjectInLibrary(item, inp.value));
    const cancelBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs", "Hủy");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      editingRenameId = null;
      renderBodyAndFooter();
    });
    row.appendChild(okBtn);
    row.appendChild(cancelBtn);
    box.appendChild(inp);
    box.appendChild(row);
    card.appendChild(box);
    window.requestAnimationFrame(() => {
      inp.focus();
      inp.select();
    });
  } else if (confirmingDeleteId === item.id) {
    const box = el("div", "kmx-pm-inline-box");
    const chkRow = el("label", "kmx-pm-inline-row");
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = true;
    chkRow.appendChild(chk);
    chkRow.appendChild(el("span", "", `Xóa kèm Beat/Vocal tạm (${fmtBytes(item.tempBytes)})`));
    box.appendChild(chkRow);
    const btnRow = el("div", "kmx-pm-inline-row");
    const delBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs is-danger", "Xác nhận xóa");
    delBtn.type = "button";
    delBtn.addEventListener("click", () => void deleteProjectInLibrary(item, chk.checked));
    const cancelBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs", "Hủy");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      confirmingDeleteId = null;
      renderBodyAndFooter();
    });
    btnRow.appendChild(delBtn);
    btnRow.appendChild(cancelBtn);
    box.appendChild(btnRow);
    card.appendChild(box);
  }

  const foot = el("div", "kmx-pm-card-foot");
  const openBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs is-primary", item.isOpen ? "Chuyển tới" : "Mở");
  openBtn.type = "button";
  openBtn.addEventListener("click", () => void openProjectFromLibrary(item));
  const renBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs", "Đổi tên");
  renBtn.type = "button";
  renBtn.addEventListener("click", () => {
    confirmingDeleteId = null;
    editingRenameId = item.id;
    renderBodyAndFooter();
  });
  const dupBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs", "Nhân bản");
  dupBtn.type = "button";
  dupBtn.addEventListener("click", () => void duplicateProjectInLibrary(item));
  const rmBtn = el("button", "kmx-pm-btn kmx-pm-btn-xs is-danger", "Xóa");
  rmBtn.type = "button";
  rmBtn.style.marginLeft = "auto";
  rmBtn.addEventListener("click", () => {
    editingRenameId = null;
    confirmingDeleteId = item.id;
    renderBodyAndFooter();
  });
  foot.appendChild(openBtn);
  foot.appendChild(renBtn);
  foot.appendChild(dupBtn);
  foot.appendChild(rmBtn);
  card.appendChild(foot);

  return card;
}

function renderBodyAndFooter() {
  if (!activeBackdrop) return;
  const body = activeBackdrop.querySelector(".kmx-pm-body");
  const footLeft = activeBackdrop.querySelector(".kmx-pm-foot-left");
  const footRight = activeBackdrop.querySelector(".kmx-pm-foot-right");
  if (!body) return;

  const q = foldVi(searchQuery);
  const filtered = q
    ? cachedProjects.filter((p) => foldVi(`${p.name} ${p.mediaFileName} ${p.activeTemplateName || ""}`).includes(q))
    : cachedProjects;

  body.innerHTML = "";
  if (filtered.length === 0) {
    body.appendChild(
      el("div", "kmx-pm-empty", q ? "Không tìm thấy dự án nào khớp từ khóa." : "Chưa có dự án nào trong thư viện. Bấm '+ Dự án mới' để bắt đầu.")
    );
  } else {
    const grid = el("div", "kmx-pm-grid");
    for (const item of filtered) grid.appendChild(renderCard(item));
    body.appendChild(grid);
  }

  if (footLeft) {
    footLeft.textContent = statusMessage || `${filtered.length}/${cachedProjects.length} dự án độc lập · Mỗi dự án lưu riêng mẫu, độ phân giải & cấu hình AI.`;
  }
  if (footRight) {
    footRight.textContent = `Dung lượng tạm: ${fmtBytes(totalTempBytes)}`;
  }
}

async function openProjectManagerModal() {
  closeModal();
  searchQuery = "";
  editingRenameId = null;
  confirmingDeleteId = null;
  statusMessage = "Đang đồng bộ thư viện dự án...";

  const backdrop = el("div", "kmx-pm-backdrop");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.addEventListener("mousedown", (ev) => {
    if (ev.target === backdrop) closeModal();
  });

  const modal = el("div", "kmx-pm-modal ks-modal");
  const head = el("div", "kmx-pm-head");
  const titleWrap = el("div", "kmx-pm-title-wrap");
  titleWrap.appendChild(el("span", "kmx-pm-title", "Quản lý dự án Karamax"));
  titleWrap.appendChild(el("span", "kmx-pm-badge", "Tách biệt 100%"));
  const closeBtn = el("button", "kmx-pm-close", "×");
  closeBtn.type = "button";
  closeBtn.title = "Đóng (Esc)";
  closeBtn.addEventListener("click", closeModal);
  head.appendChild(titleWrap);
  head.appendChild(closeBtn);

  const toolbar = el("div", "kmx-pm-toolbar");
  const searchInput = el("input", "kmx-pm-search");
  searchInput.type = "text";
  searchInput.placeholder = "Tìm kiếm theo tên bài hát, tệp nhạc hoặc mẫu...";
  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    renderBodyAndFooter();
  });
  searchInput.addEventListener("keydown", (ev) => ev.stopPropagation());

  const actions = el("div", "kmx-pm-actions");
  const newBtn = el("button", "kmx-pm-btn is-primary", "+ Dự án mới");
  newBtn.type = "button";
  newBtn.addEventListener("click", () => {
    closeModal();
    const st = useStudioStore.getState();
    if (st.studioMode !== "single" && typeof st.setStudioMode === "function") st.setStudioMode("single");
    st.createNewProject?.();
  });
  const openKsBtn = el("button", "kmx-pm-btn", "Mở tệp .ksproj...");
  openKsBtn.type = "button";
  openKsBtn.addEventListener("click", async () => {
    if (!window.electronAPI?.openProjectDialog) return;
    const fp = await window.electronAPI.openProjectDialog();
    if (!fp) return;
    try {
      const res = await fetch(`${API_BASE}/api/projects/load-file`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: fp })
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.project) throw new Error(data.error || "Tệp .ksproj không hợp lệ");
      closeModal();
      const st = useStudioStore.getState();
      if (st.studioMode !== "single" && typeof st.setStudioMode === "function") st.setStudioMode("single");
      st.importProjectData?.(data.project);
    } catch (err) {
      statusMessage = `Lỗi mở .ksproj: ${err instanceof Error ? err.message : String(err)}`;
      renderBodyAndFooter();
    }
  });
  const refreshBtn = el("button", "kmx-pm-btn", "Làm mới");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", async () => {
    statusMessage = "Đang làm mới...";
    renderBodyAndFooter();
    try {
      await syncCurrentWorkspaceFirst();
      await fetchLibrary();
      statusMessage = "";
    } catch (err) {
      statusMessage = err instanceof Error ? err.message : String(err);
    }
    renderBodyAndFooter();
  });
  actions.appendChild(newBtn);
  actions.appendChild(openKsBtn);
  actions.appendChild(refreshBtn);
  toolbar.appendChild(searchInput);
  toolbar.appendChild(actions);

  const body = el("div", "kmx-pm-body");
  const foot = el("div", "kmx-pm-foot");
  foot.appendChild(el("span", "kmx-pm-foot-left", statusMessage));
  foot.appendChild(el("span", "kmx-pm-foot-right", ""));

  modal.appendChild(head);
  modal.appendChild(toolbar);
  modal.appendChild(body);
  modal.appendChild(foot);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  activeBackdrop = backdrop;

  renderBodyAndFooter();
  try {
    await syncCurrentWorkspaceFirst();
    await fetchLibrary();
    statusMessage = "";
  } catch (err) {
    statusMessage = err instanceof Error ? err.message : String(err);
  }
  renderBodyAndFooter();
}

function mountTabBarTrigger() {
  const bar = document.querySelector('[data-center-project-tabs="true"]');
  if (!bar || bar.querySelector(`[${TRIGGER_ATTR}="true"]`)) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "kmx-pm-trigger";
  btn.setAttribute(TRIGGER_ATTR, "true");
  btn.title = "Quản lý toàn bộ dự án (Ctrl+Shift+O)";
  btn.innerHTML = `${GRID_SVG}<span>Dự án</span>`;
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    void openProjectManagerModal();
  });
  bar.insertBefore(btn, bar.firstChild);
}

function initProjectManagerAddon() {
  mountTabBarTrigger();
  window.addEventListener("karamax:openProjectManager", () => void openProjectManagerModal());
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && activeBackdrop) {
      ev.preventDefault();
      ev.stopPropagation();
      closeModal();
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.code === "KeyO") {
      ev.preventDefault();
      ev.stopPropagation();
      void openProjectManagerModal();
    }
  }, true);

  const root = document.getElementById("root") || document.body;
  if (root) {
    const mo = new MutationObserver(() => mountTabBarTrigger());
    mo.observe(root, { childList: true, subtree: true });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initProjectManagerAddon, { once: true });
} else {
  initProjectManagerAddon();
}
