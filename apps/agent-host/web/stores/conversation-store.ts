import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  CandidateCommandKind,
  type CandidateCommandResult,
  type HostErrorCode,
} from '../../src/ui-contract.js';

export interface ReplyTurn {
  prompt: string;
  reply: string;
  inputTokens?: readonly (number | null)[];
}

export interface PendingSend {
  requestId: string;
  text: string;
  model: string | null;
  startedAt: number;
}

export interface ConversationError {
  code: HostErrorCode;
  rawCode?: string | undefined;
  detail?: string | undefined;
  inputTokens?: readonly (number | null)[] | undefined;
}

export interface ScopeConversationState {
  input: string;
  activeRequestId: string | null;
  sending: PendingSend | null;
  replies: readonly ReplyTurn[];
  error: ConversationError | null;
}

export const EMPTY_SCOPE_CONVERSATION: ScopeConversationState = Object.freeze({
  input: '',
  activeRequestId: null,
  sending: null,
  replies: [],
  error: null,
});

export interface ConversationStoreState {
  byScope: Readonly<Record<string, ScopeConversationState>>;
  editInput(scope: string, text: string): void;
  beginSend(
    scope: string,
    requestId: string,
    text: string,
    model: string | null,
    at: number,
  ): boolean;
  completeSend(
    scope: string,
    requestId: string,
    result: CandidateCommandResult,
  ): void;
  failSend(scope: string, requestId: string, error: ConversationError): void;
  settleSend(scope: string, requestId: string): void;
  clearScope(scope: string): void;
}

export type ConversationStore = StoreApi<ConversationStoreState>;

export function selectScopeConversation(
  state: ConversationStoreState,
  scope: string,
): ScopeConversationState {
  return state.byScope[scope] ?? EMPTY_SCOPE_CONVERSATION;
}

export function createConversationStore(): ConversationStore {
  return createStore<ConversationStoreState>((set, get) => ({
    byScope: {},

    editInput(scope, text) {
      set((state) => {
        const previous = state.byScope[scope] ?? EMPTY_SCOPE_CONVERSATION;
        return {
          byScope: {
            ...state.byScope,
            [scope]: {
              ...previous,
              input: text,
            },
          },
        };
      });
    },

    beginSend(scope, requestId, text, model, at) {
      const previous = get().byScope[scope] ?? EMPTY_SCOPE_CONVERSATION;
      if (previous.activeRequestId !== null) {
        return false;
      }
      set((state) => ({
        byScope: {
          ...state.byScope,
          [scope]: {
            ...previous,
            input: '',
            activeRequestId: requestId,
            sending: { requestId, text, model, startedAt: at },
            error: null,
          },
        },
      }));
      return true;
    },

    completeSend(scope, requestId, result) {
      set((state) => {
        const previous = state.byScope[scope];
        if (!previous || previous.activeRequestId !== requestId) {
          return state;
        }
        const sentText = previous.sending?.text ?? '';
        const nextReplies =
          result.kind === CandidateCommandKind.REPLY
            ? [
                ...previous.replies,
                {
                  prompt: sentText,
                  reply: result.reply,
                  ...(result.inputTokens
                    ? { inputTokens: result.inputTokens }
                    : {}),
                },
              ]
            : previous.replies;
        return {
          byScope: {
            ...state.byScope,
            [scope]: {
              ...previous,
              activeRequestId: null,
              sending: null,
              replies: nextReplies,
              error: null,
            },
          },
        };
      });
    },

    failSend(scope, requestId, error) {
      set((state) => {
        const previous = state.byScope[scope];
        if (!previous || previous.activeRequestId !== requestId) {
          return state;
        }
        const restoredInput =
          previous.input.length > 0
            ? previous.input
            : (previous.sending?.text ?? '');
        return {
          byScope: {
            ...state.byScope,
            [scope]: {
              ...previous,
              input: restoredInput,
              activeRequestId: null,
              sending: null,
              error,
            },
          },
        };
      });
    },

    settleSend(scope, requestId) {
      set((state) => {
        const previous = state.byScope[scope];
        if (!previous || previous.activeRequestId !== requestId) {
          return state;
        }
        const restoredInput =
          previous.input.length > 0
            ? previous.input
            : (previous.sending?.text ?? '');
        return {
          byScope: {
            ...state.byScope,
            [scope]: {
              ...previous,
              input: restoredInput,
              activeRequestId: null,
              sending: null,
            },
          },
        };
      });
    },

    clearScope(scope) {
      set((state) => {
        if (!(scope in state.byScope)) {
          return state;
        }
        const next = { ...state.byScope };
        delete next[scope];
        return { byScope: next };
      });
    },
  }));
}
