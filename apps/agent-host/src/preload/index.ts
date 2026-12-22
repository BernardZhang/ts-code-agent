// The preload entry point for the Electron app.
// The packaged CommonJS bridge lives in desktop-preload.cjs.

import { contextBridge, ipcRenderer } from 'electron';
import type { AgentDesktop } from '../ui-contract.js';

export type { AgentDesktop };

const agentDesktop: AgentDesktop = {
  async selectWorkspace() {
    return (await ipcRenderer.invoke('agent:select-workspace')) as
      | string
      | null;
  },
  async selectProjectFolder() {
    return (await ipcRenderer.invoke('agent:select-workspace', true)) as
      | string
      | null;
  },
  async request(path, method, body) {
    return (await ipcRenderer.invoke(
      'agent:task-request',
      path,
      method,
      body,
    )) as { status: number; body: string };
  },
};

// Expose the API to the renderer under `window.agentDesktop`.
contextBridge.exposeInMainWorld('agentDesktop', agentDesktop);
