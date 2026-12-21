// The preload entry point for the Electron app.
// The packaged CommonJS bridge lives in desktop-preload.cjs.

import { contextBridge, ipcRenderer } from 'electron';

/**
 * API exposed to the renderer process via `window.agentDesktop`.
 * All methods return a Promise so they can be `await`ed.
 */
export interface AgentDesktop {
  /**
   * Prompt the user to select a workspace directory.
   * Returns the selected path or `null` if the dialog was cancelled.
   */
  selectWorkspace(): Promise<string | null>;

  /**
   * Prompt the user to select a project folder.
   * Returns the selected path or `null` if cancelled.
   */
  selectProjectFolder(): Promise<string | null>;

  /**
   * Send a generic task request to the host.
   * @param path   the API path, e.g. "/tasks"
   * @param method HTTP method, "GET" or "POST"
   * @param body   optional body for POST requests
   */
  request(
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
  ): Promise<unknown>;
}

const agentDesktop: AgentDesktop = {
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

// Expose the API to the renderer under `window.agentDesktop`.
contextBridge.exposeInMainWorld('agentDesktop', agentDesktop);
