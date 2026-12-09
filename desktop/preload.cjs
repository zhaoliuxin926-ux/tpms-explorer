/**
 * preload.cjs — Electron 预加载（安全红线 · CommonJS，sandbox 可用）
 * contextIsolation + sandbox 下仅通过 contextBridge 暴露白名单 IPC。
 * 禁止暴露任意 fs/child_process；所有路径与参数在 main.mjs 再校验一次。
 */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const api = {
  isDesktop: true,
  platform: process.platform,

  getVersion: () => ipcRenderer.invoke('tpms:getVersion'),

  saveProject: (opts) => ipcRenderer.invoke('tpms:saveProject', opts),
  openProject: () => ipcRenderer.invoke('tpms:openProject'),
  exportFile: (opts) => ipcRenderer.invoke('tpms:exportFile', opts),

  probeLocalToolchain: () => ipcRenderer.invoke('tpms:probeLocalToolchain'),
  getCaeDaemonBaseUrl: () => ipcRenderer.invoke('tpms:getCaeDaemonBaseUrl'),
  startCaeDaemon: () => ipcRenderer.invoke('tpms:startCaeDaemon'),
  stopCaeDaemon: () => ipcRenderer.invoke('tpms:stopCaeDaemon'),

  exportHighResViaCli: (params) => ipcRenderer.invoke('tpms:exportHighResViaCli', params),

  markDirty: (dirty) => ipcRenderer.invoke('tpms:markDirty', { dirty: !!dirty }),
  setProjectLabel: (label) => ipcRenderer.invoke('tpms:setProjectLabel', { label: String(label || '') }),
  showItemInFolder: (p) => ipcRenderer.invoke('tpms:showItemInFolder', { path: String(p || '') }),
  exportScaffoldCase: (opts) => ipcRenderer.invoke('tpms:exportScaffoldCase', opts),
  runGeomCheck: (opts) => ipcRenderer.invoke('tpms:runGeomCheck', opts),

  onNavigate: (handler) => {
    if (typeof handler !== 'function') return;
    ipcRenderer.on('tpms:navigate', (_e, target) => {
      if (target === 'explorer' || target === 'harness') handler(target);
    });
  },

  onMenuSave: (handler) => {
    if (typeof handler !== 'function') return;
    ipcRenderer.on('tpms:menu-save', () => handler('save'));
    ipcRenderer.on('tpms:menu-save-as', () => handler('saveAs'));
  },

  onProjectLoaded: (handler) => {
    if (typeof handler !== 'function') return;
    ipcRenderer.on('tpms:project-loaded', (_e, payload) => handler(payload));
  },
};

contextBridge.exposeInMainWorld('tpmsDesktop', api);
