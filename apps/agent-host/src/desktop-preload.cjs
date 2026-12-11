import { contextBridge, ipcRenderer } from 'electron';

export interface AgentDesktop {
  selectWorkspace(): Promise<string | null>;
  selectProjectFolder(): Promise<string | null>;
  request(path: string, method: 'GET' | 'POST', body?: any): Promise<any>;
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

contextBridge.exposeInMainWorld('agentDesktop', agentDesktop);
