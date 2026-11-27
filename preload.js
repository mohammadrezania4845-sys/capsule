'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('native', {
  pathForFile: (file) => webUtils.getPathForFile(file),
  resize: (kind) => ipcRenderer.invoke('win:resize', kind),
  focus: () => ipcRenderer.send('win:focus'),
  readTracks: (paths) => ipcRenderer.invoke('tracks:read', paths),
  loadSaved: () => ipcRenderer.invoke('playlist:load'),
  save: (data) => ipcRenderer.send('playlist:save', data),
  quit: () => ipcRenderer.send('app:quit'),
  onBlur: (cb) => ipcRenderer.on('window-blur', () => cb()),
  onMediaKey: (cb) => ipcRenderer.on('media-key', (_e, k) => cb(k)),
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, p) => cb(p)),
  pickFolderImage: () => ipcRenderer.invoke('folder:pickImage'),
  pickTracks: () => ipcRenderer.invoke('tracks:pick'),
  setIgnoreMouseEvents: (ignore) => ipcRenderer.send('win:ignore-mouse', ignore),
  moveWindowBy: (dx, dy) => ipcRenderer.send('win:move-by', dx, dy),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', key, value),
  resetPosition: () => ipcRenderer.invoke('settings:resetPosition'),
  pickWatchFolder: () => ipcRenderer.invoke('watch:pick'),
  clearWatchFolder: () => ipcRenderer.invoke('watch:clear'),
  onWatchedFile: (cb) => ipcRenderer.on('watched-file', (_e, p) => cb(p))
});
