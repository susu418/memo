'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('memo', {
  get: (id) => ipcRenderer.invoke('note:get', id),
  update: (id, patch) => ipcRenderer.send('note:update', id, patch),
  addImage: (id, bytes) => ipcRenderer.invoke('image:add', id, bytes),
  removeImage: (id, name) => ipcRenderer.invoke('image:remove', id, name),
  openImage: (name) => ipcRenderer.send('image:open', name),
  create: () => ipcRenderer.send('note:new'),
  open: (id) => ipcRenderer.send('note:open', id),
  close: (id) => ipcRenderer.send('note:close', id),
  done: (id, done) => ipcRenderer.send('note:done', id, done),
  trash: (id) => ipcRenderer.send('note:trash', id),
  trashMany: (ids) => ipcRenderer.invoke('notes:trash', ids),
  restore: (id) => ipcRenderer.send('note:restore', id),
  remove: (id) => ipcRenderer.invoke('trash:remove', id),
  showList: () => ipcRenderer.send('list:show'),
  importNotes: () => ipcRenderer.invoke('notes:import'),
  list: () => ipcRenderer.invoke('list:get'),
  sharpen: (id) => ipcRenderer.send('note:sharp', id),
  setSettings: (patch) => ipcRenderer.send('settings:update', patch),
  onListChanged: (fn) => ipcRenderer.on('list:changed', () => fn()),
  onReopened: (fn) => ipcRenderer.on('note:reopened', () => fn()),
  onProgress: (fn) => ipcRenderer.on('update:progress', (_e, percent) => fn(percent)),
  onSettings: (fn) => ipcRenderer.on('settings:changed', (_e, s) => fn(s)),
});
