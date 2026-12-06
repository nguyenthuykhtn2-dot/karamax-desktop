"use strict";
const electron = require("electron");
const electronAPI = {
  minimizeWindow: () => electron.ipcRenderer.invoke("window:minimize"),
  maximizeWindow: () => electron.ipcRenderer.invoke("window:maximize"),
  closeWindow: () => electron.ipcRenderer.invoke("window:close"),
  moveWindowBy: (deltaX, deltaY) => electron.ipcRenderer.invoke("window:moveBy", { deltaX, deltaY }),
  openVideoDialog: () => electron.ipcRenderer.invoke("dialog:openVideo"),
  openMultipleVideosDialog: () => electron.ipcRenderer.invoke("dialog:openMultipleVideos"),
  openFolderDialog: () => electron.ipcRenderer.invoke("dialog:openFolder"),
  scanVideoFolder: () => electron.ipcRenderer.invoke("dialog:scanVideoFolder"),
  openVideoPoolFilesOrFolder: () => electron.ipcRenderer.invoke("dialog:openVideoPoolFilesOrFolder"),
  openImageDialog: () => electron.ipcRenderer.invoke("dialog:openImage"),
  openFontDialog: () => electron.ipcRenderer.invoke("dialog:openFont"),
  openSubtitleDialog: () => electron.ipcRenderer.invoke("dialog:openSubtitle"),
  saveSubtitleDialog: (defaultName) => electron.ipcRenderer.invoke("dialog:saveSubtitle", defaultName),
  openProjectDialog: () => electron.ipcRenderer.invoke("dialog:openProject"),
  saveProjectDialog: (defaultName) => electron.ipcRenderer.invoke("dialog:saveProject", defaultName),
  openTemplateDialog: (defaultDir) => electron.ipcRenderer.invoke("dialog:openTemplate", defaultDir),
  saveTemplateDialog: (defaultName, defaultDir) => electron.ipcRenderer.invoke("dialog:saveTemplate", defaultName, defaultDir),
  openAudioDialog: () => electron.ipcRenderer.invoke("dialog:openAudio"),
  saveAudioDialog: (defaultName, format = "mp3") => electron.ipcRenderer.invoke("dialog:saveAudio", defaultName, format),
  openExplorer: (targetPath) => electron.ipcRenderer.invoke("shell:openExplorer", targetPath),
  openExternal: (url) => electron.ipcRenderer.invoke("shell:openExternal", url),
  openLogsFolder: () => electron.ipcRenderer.invoke("shell:openLogsFolder"),
  encryptSecret: (plaintext) => electron.ipcRenderer.invoke("secrets:encrypt", plaintext),
  decryptSecret: (encryptedB64) => electron.ipcRenderer.invoke("secrets:decrypt", encryptedB64),
  getPathForFile: (file) => {
    try {
      if (electron.webUtils && typeof electron.webUtils.getPathForFile === "function") {
        return electron.webUtils.getPathForFile(file);
      }
    } catch {
    }
    return file.path || "";
  }
};
electron.contextBridge.exposeInMainWorld("electronAPI", electronAPI);
