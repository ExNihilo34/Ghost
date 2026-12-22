// Ghost dashboard: what the PC window is allowed to ask the app to do.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ghost', {
  platform: process.platform,
  state: () => ipcRenderer.invoke('dash:state'),
  onState: (cb) => ipcRenderer.on('state', (_e, st) => cb(st)),
  setPin: (pin) => ipcRenderer.invoke('dash:set-pin', pin),
  save: (patch) => ipcRenderer.invoke('dash:save', patch),
  setSharing: (on) => ipcRenderer.invoke('dash:set-sharing', !!on),
  kick: () => ipcRenderer.invoke('dash:kick'),
  release: () => ipcRenderer.invoke('dash:release'),
  copy: (text) => ipcRenderer.invoke('dash:copy', text),
  qr: (text) => ipcRenderer.invoke('dash:qr', text),
  open: (url) => ipcRenderer.invoke('dash:open', url),
  openLogs: () => ipcRenderer.invoke('dash:open-logs'),
  openDownloads: () => ipcRenderer.invoke('dash:open-downloads'),
  openViewer: () => ipcRenderer.invoke('dash:open-viewer'),
  tailscale: (action) => ipcRenderer.invoke('dash:tailscale', action),
  openPermission: (which) => ipcRenderer.invoke('dash:open-permission', which),
  restart: () => ipcRenderer.invoke('dash:restart'),
  update: (action) => ipcRenderer.invoke('dash:update', action)
});
