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
  pickFolderImage: () => ipcRenderer.invoke('folder:pickImage')
});
