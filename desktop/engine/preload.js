// Ghost streaming engine: the only bridge between the hidden engine page and the app.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ghostEngine', {
  hello: () => ipcRenderer.invoke('engine:hello'),
  status: (st) => ipcRenderer.send('engine:status', st),
  input: (evt) => ipcRenderer.send('engine:input', evt),
  getDisplays: () => ipcRenderer.invoke('engine:displays'),
  selectDisplay: (id) => ipcRenderer.invoke('engine:select-display', id),
  file: (op) => ipcRenderer.invoke('engine:file', op),
  pull: (op) => ipcRenderer.invoke('engine:pull', op),
  health: () => ipcRenderer.invoke('engine:health'),
  displayMode: (op) => ipcRenderer.invoke('engine:display-mode', op),
  lock: () => ipcRenderer.invoke('engine:lock'),
  log: (msg) => ipcRenderer.send('engine:log', String(msg)),
  soundTried: (works) => ipcRenderer.send('engine:sound-tried', !!works),
  onTrySound: (cb) => ipcRenderer.on('host:try-sound', () => cb()),
  onConfig: (cb) => ipcRenderer.on('host:config', (_e, cfg) => cb(cfg)),
  onClipboard: (cb) => ipcRenderer.on('host:clipboard', (_e, text) => cb(text)),
  onDisplaysChanged: (cb) => ipcRenderer.on('host:displays-changed', () => cb()),
  onHostState: (cb) => ipcRenderer.on('host:state', (_e, st) => cb(st))
});
