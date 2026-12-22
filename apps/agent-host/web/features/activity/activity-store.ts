import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ActiveRun, ActivitySnapshot } from '../../../src/ui-contract.js';

export enum ConnectionStatus {
  CONNECTING = 'connecting',
  CONNECTED = 'connected',
  RECONNECTING = 'reconnecting',
}

export interface ActivityStoreState {
  connectionStatus: ConnectionStatus;
  restarted: boolean;
  snapshot: ActivitySnapshot | null;
  activeByRequestId: Readonly<Record<string, ActiveRun>>;
  lastError: unknown;
  applySnapshot(snapshot: ActivitySnapshot, hostRestarted: boolean): void;
  markDisconnected(error: unknown): void;
}

export type ActivityStore = StoreApi<ActivityStoreState>;

function indexActiveByRequestId(
  active: readonly ActiveRun[],
): Record<string, ActiveRun> {
  const map: Record<string, ActiveRun> = {};
  for (const run of active) {
    if (run.requestId) {
      map[run.requestId] = run;
    }
  }
  return map;
}

export function createActivityStore(): ActivityStore {
  return createStore<ActivityStoreState>((set) => ({
    connectionStatus: ConnectionStatus.CONNECTING,
    restarted: false,
    snapshot: null,
    activeByRequestId: {},
    lastError: null,

    applySnapshot(snapshot, hostRestarted) {
      set((state) => ({
        connectionStatus: ConnectionStatus.CONNECTED,
        restarted: state.restarted || hostRestarted,
        snapshot,
        activeByRequestId: indexActiveByRequestId(snapshot.active),
        lastError: null,
      }));
    },

    markDisconnected(error) {
      set({
        connectionStatus: ConnectionStatus.RECONNECTING,
        lastError: error,
      });
    },
  }));
}
