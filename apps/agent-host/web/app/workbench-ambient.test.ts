import { describe, expect, it } from 'vitest';
import { TurnStatus } from '../../src/ui-contract.js';
import {
  WorkbenchAmbientState,
  deriveWorkbenchAmbientState,
} from './workbench-ambient.js';

describe('deriveWorkbenchAmbientState', () => {
  it('prioritizes connection errors over active turn status', () => {
    expect(
      deriveWorkbenchAmbientState({
        hasConnectionError: true,
        hasActiveConversation: true,
        streamConnected: false,
        activeTurnStatus: TurnStatus.RUNNING,
      }),
    ).toBe(WorkbenchAmbientState.ERROR);
  });

  it('reports reconnecting when an active conversation stream is disconnected', () => {
    expect(
      deriveWorkbenchAmbientState({
        hasConnectionError: false,
        hasActiveConversation: true,
        streamConnected: false,
        activeTurnStatus: TurnStatus.RUNNING,
      }),
    ).toBe(WorkbenchAmbientState.RECONNECTING);
  });

  it('maps waiting authorization and running turns to distinct ambient states', () => {
    expect(
      deriveWorkbenchAmbientState({
        hasConnectionError: false,
        hasActiveConversation: true,
        streamConnected: true,
        activeTurnStatus: TurnStatus.WAITING_AUTHORIZATION,
      }),
    ).toBe(WorkbenchAmbientState.WAITING_AUTH);

    expect(
      deriveWorkbenchAmbientState({
        hasConnectionError: false,
        hasActiveConversation: true,
        streamConnected: true,
        activeTurnStatus: TurnStatus.RUNNING,
      }),
    ).toBe(WorkbenchAmbientState.RUNNING);
  });

  it('returns idle when no conversation or no active turn is running', () => {
    expect(
      deriveWorkbenchAmbientState({
        hasConnectionError: false,
        hasActiveConversation: false,
        streamConnected: false,
        activeTurnStatus: null,
      }),
    ).toBe(WorkbenchAmbientState.IDLE);

    expect(
      deriveWorkbenchAmbientState({
        hasConnectionError: false,
        hasActiveConversation: true,
        streamConnected: true,
        activeTurnStatus: TurnStatus.COMPLETED,
      }),
    ).toBe(WorkbenchAmbientState.IDLE);
  });
});
