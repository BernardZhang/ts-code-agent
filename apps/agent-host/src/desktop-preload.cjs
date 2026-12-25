/* global require, crypto */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Electron sandbox preload uses CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

const agentDesktop = {
  observeConversation(cursor, listener) {
    const subscriptionId = crypto.randomUUID();
    let closed = false;
    const receive = (_event, id, frame) => {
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
