// Ghost streaming engine: the only bridge between the hidden engine page and the app.
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ghostEngine', {
  hello: () => ipcRenderer.invoke('engine:hello'),
  status: (st) => ipcRenderer.send('engine:status', st),
  input: (evt) => ipcRenderer.send('engine:input', evt),
  setClipboard: (text) => ipcRenderer.send('engine:clipboard', text),
  getDisplays: () => ipcRenderer.invoke('engine:get-displays'),
  selectDisplay: (id) => ipcRenderer.invoke('engine:select-display', id),
  file: (op) => ipcRenderer.invoke('engine:file', op),
  pull: (op) => ipcRenderer.invoke('engine:pull', op),
  health: () => ipcRenderer.invoke('engine:health'),
  displayMode: (op) => ipcRenderer.invoke('engine:display-mode', op),
  log: (msg) => ipcRenderer.send('engine:log', String(msg)),
  onConfig: (cb) => ipcRenderer.on('host:config', (_e, cfg) => cb(cfg)),
  onClipboard: (cb) => ipcRenderer.on('host:clipboard', (_e, text) => cb(text)),
  onDisplaysChanged: (cb) => ipcRenderer.on('host:displays-changed', () => cb()),
  onHostState: (cb) => ipcRenderer.on('host:state', (_e, st) => cb(st))
});
