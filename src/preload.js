const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vaultAPI', {
  platform: 'desktop',
  status: () => ipcRenderer.invoke('vault:status'),
  unlock: password => ipcRenderer.invoke('vault:unlock', password),
  create: password => ipcRenderer.invoke('vault:create', password),
  lock: () => ipcRenderer.invoke('vault:lock'),
  list: () => ipcRenderer.invoke('vault:list'),
  search: q => ipcRenderer.invoke('vault:search', q),
  get: id => ipcRenderer.invoke('vault:get', id),
  add: data => ipcRenderer.invoke('vault:add', data),
  update: (id, data) => ipcRenderer.invoke('vault:update', id, data),
  remove: id => ipcRenderer.invoke('vault:delete', id),
  copy: (id, field) => ipcRenderer.invoke('vault:copy', id, field),
  changeMaster: (currentPassword, newPassword) => ipcRenderer.invoke('vault:change-master', currentPassword, newPassword),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: changes => ipcRenderer.invoke('settings:set', changes),
  getSyncConfig: () => ipcRenderer.invoke('sync:get-config'),
  setSyncConfig: cfg => ipcRenderer.invoke('sync:set-config', cfg),
  disableSync: () => ipcRenderer.invoke('sync:disable'),
  testSync: cfg => ipcRenderer.invoke('sync:test', cfg),
  syncNow: password => ipcRenderer.invoke('sync:now', password),
  onSyncStatus: cb => ipcRenderer.on('sync:status', (_, status) => cb(status)),
  openUrl: url => ipcRenderer.invoke('system:open-url', url),
  confirmDelete: title => ipcRenderer.invoke('system:confirm-delete', title)
});
