import { TurnStatus } from '../../src/ui-contract.js';

export enum WorkbenchAmbientState {
  IDLE = 'idle',
  RUNNING = 'running',
  WAITING_AUTH = 'waiting_auth',
  RECONNECTING = 'reconnecting',
  ERROR = 'error',
}

export interface AmbientStateInput {
  hasConnectionError: boolean;
  hasActiveConversation: boolean;
  streamConnected: boolean;
  activeTurnStatus: TurnStatus | null;
}

export function deriveWorkbenchAmbientState(
  input: AmbientStateInput,
): WorkbenchAmbientState {
  if (input.hasConnectionError) {
    return WorkbenchAmbientState.ERROR;
  }
  if (input.hasActiveConversation && !input.streamConnected) {
    return WorkbenchAmbientState.RECONNECTING;
  }
  if (input.activeTurnStatus === TurnStatus.WAITING_AUTHORIZATION) {
    return WorkbenchAmbientState.WAITING_AUTH;
  }
  if (input.activeTurnStatus === TurnStatus.RUNNING) {
    return WorkbenchAmbientState.RUNNING;
  }
  return WorkbenchAmbientState.IDLE;
}
