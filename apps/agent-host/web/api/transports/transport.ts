import type { ActivitySnapshot } from '../../../src/ui-contract.js';

export type TransportMethod = 'GET' | 'POST';

export interface TransportRequestOptions {
  method?: TransportMethod;
  body?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface TransportResponse {
  status: number;
  body: string;
}

export interface HostTransport {
  observeConversation?: import('../../../src/ui-contract.js').AgentDesktop['observeConversation'];
  request(
    path: string,
    options?: TransportRequestOptions,
  ): Promise<TransportResponse>;
  ensureSession?(signal?: AbortSignal): Promise<void>;
  selectWorkspace?(): Promise<string | null>;
  selectProjectFolder?(): Promise<string | null>;
}

export interface ActivityObserver {
  onSnapshot(snapshot: ActivitySnapshot): void;
  onDisconnect(error: unknown): void;
}

export interface ActivityTransport {
  subscribe(observer: ActivityObserver, signal: AbortSignal): () => void;
}
