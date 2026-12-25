// The preload entry point for the Electron app.
// The packaged CommonJS bridge lives in desktop-preload.cjs.

import { contextBridge, ipcRenderer } from 'electron';
import type { AgentDesktop } from '../ui-contract.js';

export type { AgentDesktop };

const agentDesktop: AgentDesktop = {
  observeConversation(cursor, listener) {
    const subscriptionId = crypto.randomUUID();
    let closed = false;
    const receive = (
      _event: Electron.IpcRendererEvent,
      id: string,
      frame: { events?: { seq: number }[] } | null,
    ) => {
      if (closed || id !== subscriptionId) {
        return;
      }
      listener(frame);
      const seq = frame?.events?.at(-1)?.seq;
      if (seq !== undefined) {
        void ipcRenderer
          .invoke('agent:stream', { type: 'ack', subscriptionId, seq })
          .catch(() => listener(null));
      }
    };
    ipcRenderer.on('agent:stream-frame', receive);
    void ipcRenderer
      .invoke('agent:stream', { type: 'subscribe', subscriptionId, cursor })
      .catch(() => listener(null));
    return () => {
      closed = true;
      ipcRenderer.removeListener('agent:stream-frame', receive);
      void ipcRenderer
        .invoke('agent:stream', { type: 'unsubscribe', subscriptionId })
        .catch(() => {});
    };
  },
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
