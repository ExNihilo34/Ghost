const { contextBridge, ipcRenderer } = require('electron');

// Only the NeonJump page served by this app is ever loaded in the window
// (see will-navigate in main.js), so these helpers stay private to it.
contextBridge.exposeInMainWorld('neonHost', {
  isElectron: true,
  platform: process.platform,
  getHostInfo: () => ipcRenderer.invoke('get-host-info'),
  saveSettings: (patch) => ipcRenderer.invoke('save-settings', patch),
  setHosting: (on) => ipcRenderer.send('hosting-state', !!on),
  getDisplays: () => ipcRenderer.invoke('get-displays'),
  selectDisplay: (displayId) => ipcRenderer.invoke('select-display', displayId),
  sendInput: (evt) => ipcRenderer.send('remote-input', evt),
  setClipboard: (text) => ipcRenderer.send('set-clipboard', text),
  onHostClipboard: (cb) => ipcRenderer.on('host-clipboard', (_, text) => cb(text))
});
