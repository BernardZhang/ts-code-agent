/* global require */
// Electron sandbox exposes its preload bridge through CommonJS.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'agentDesktop',
  Object.freeze({
    selectWorkspace: () => ipcRenderer.invoke('agent:select-workspace'),
    selectProjectFolder: () =>
      ipcRenderer.invoke('agent:select-workspace', true),
    request: (path, method, body) =>
      ipcRenderer.invoke('agent:task-request', path, method, body),
  }),
);
