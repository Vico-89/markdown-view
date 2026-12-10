'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openFileDialog: () => ipcRenderer.invoke('dialog:open-file'),
  openFolderDialog: () => ipcRenderer.invoke('dialog:open-folder'),
  saveDialog: (defaultPath) => ipcRenderer.invoke('dialog:save', defaultPath),
  confirmDiscard: (name) => ipcRenderer.invoke('dialog:confirm-discard', name),

  readDir: (dir) => ipcRenderer.invoke('fs:read-dir', dir),
  readFile: (file) => ipcRenderer.invoke('fs:read-file', file),
  writeFile: (file, content) => ipcRenderer.invoke('fs:write-file', file, content),
  exists: (file) => ipcRenderer.invoke('fs:exists', file),
  isDir: (p) => ipcRenderer.invoke('fs:is-dir', p),
  watch: (roots) => ipcRenderer.invoke('fs:watch', roots),

  setDirty: (dirty) => ipcRenderer.send('app:set-dirty', dirty),
  closeNow: () => ipcRenderer.send('app:close-now'),
  quit: () => ipcRenderer.send('app:quit'),
  takePendingFile: () => ipcRenderer.invoke('app:take-pending-file'),
  edit: (action) => ipcRenderer.send('app:edit', action),
  toggleDevTools: () => ipcRenderer.send('app:toggle-devtools'),
  toggleFullScreen: () => ipcRenderer.send('app:toggle-fullscreen'),
  about: () => ipcRenderer.send('app:about'),
  copyText: (text) => ipcRenderer.send('clipboard:write', text),
  openExternal: (url) => ipcRenderer.send('shell:open-external', url),
  showItemInFolder: (p) => ipcRenderer.send('shell:show-item', p),
  getPathForFile: (file) => webUtils.getPathForFile(file),

  on: (channel, listener) => {
    const allowed = ['fs:changed', 'open-path', 'app:save-and-close', 'app:fullscreen'];
    if (!allowed.includes(channel)) return () => {};
    const wrapped = (_e, ...args) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});
