/* global require */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Electron sandbox preload uses CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

const agentDesktop = {
  async selectWorkspace() {
    return await ipcRenderer.invoke('agent:select-workspace');
  },
  async selectProjectFolder() {
    return await ipcRenderer.invoke('agent:select-workspace', true);
  },
  async request(path, method, body) {
    return await ipcRenderer.invoke('agent:task-request', path, method, body);
  },
};

contextBridge.exposeInMainWorld('agentDesktop', agentDesktop);
