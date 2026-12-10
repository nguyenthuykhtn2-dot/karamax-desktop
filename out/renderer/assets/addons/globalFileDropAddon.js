/**
 * Karamax Global File Drop Addon
 * - Prevents accidental browser navigation when dropping files outside `.ks-stage`.
 * - Forwards trusted media file drops anywhere on the window directly to the
 *   VideoPreviewPlayer React `onDrop` prop so `electron.webUtils.getPathForFile`
 *   preserves the real native path handle.
 */
(function initKaramaxGlobalFileDrop() {
  if (window.__kmxGlobalFileDropInstalled) return;
  window.__kmxGlobalFileDropInstalled = true;

  const MEDIA_EXT_RE = /\.(mp4|mov|mkv|webm|avi|m4v|ts|flv|wmv|mp3|wav|flac|m4a|aac|ogg|opus|wma)$/i;
  let dragDepth = 0;

  function hasExternalFiles(e) {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    const list = Array.from(types);
    if (list.includes("application/x-karastudio-tab")) return false;
    return list.includes("Files");
  }

  function hasBlockingModal() {
    return Boolean(document.querySelector("#kmx-export-modal-backdrop, .kmx-ap-backdrop"));
  }

  function setDropHighlight(on) {
    const root = document.documentElement;
    if (on) {
      root.style.outline = "2px solid #38bdf8";
      root.style.outlineOffset = "-2px";
    } else {
      root.style.outline = "";
      root.style.outlineOffset = "";
    }
  }

  function findReactProps(el) {
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
    return key ? el[key] : null;
  }

  window.addEventListener("dragenter", (e) => {
    if (!hasExternalFiles(e) || hasBlockingModal()) return;
    dragDepth += 1;
    setDropHighlight(true);
  });

  window.addEventListener("dragover", (e) => {
    if (!hasExternalFiles(e)) return;
    if (e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = hasBlockingModal() ? "none" : "copy";
    }
  });

  window.addEventListener("dragleave", (e) => {
    if (!hasExternalFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || !e.relatedTarget) {
      dragDepth = 0;
      setDropHighlight(false);
    }
  });

  window.addEventListener("drop", (e) => {
    dragDepth = 0;
    setDropHighlight(false);
    if (!hasExternalFiles(e)) return;
    if (e.defaultPrevented) return;
    e.preventDefault();
    if (hasBlockingModal()) return;

    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const filePath = window.electronAPI?.getPathForFile?.(file) || file.path || file.name || "";
    if (!MEDIA_EXT_RE.test(filePath)) return;

    const stage = document.querySelector(".ks-stage");
    const props = findReactProps(stage);
    if (props && typeof props.onDrop === "function") {
      props.onDrop(e);
    }
  });
})();
