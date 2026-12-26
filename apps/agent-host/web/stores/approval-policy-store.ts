import { z } from 'zod';
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  ApprovalMode,
  approvalRuleSchema,
  type ApprovalRule,
} from '../../src/ui-contract.js';
import { PRESET_APPROVAL_RULES } from '../features/conversation/approval-policy.js';

export const APPROVAL_POLICY_STORAGE_KEY = 'agent.approval.policy.v1';

const persistedApprovalPolicySchema = z.strictObject({
  mode: z.enum(ApprovalMode),
  rules: z.array(approvalRuleSchema).max(64),
});

export interface ApprovalPolicyState {
  mode: ApprovalMode;
  rules: ApprovalRule[];
  setMode(mode: ApprovalMode): void;
  addRule(rule: ApprovalRule): void;
  removeRule(ruleId: string): void;
  togglePresetRule(presetId: string): void;
  resetRules(): void;
}

export type ApprovalPolicyStore = StoreApi<ApprovalPolicyState>;

export interface ApprovalPolicyStoreOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  initialMode?: ApprovalMode;
  initialRules?: ApprovalRule[];
}

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function loadPersistedPolicy(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
): { mode: ApprovalMode; rules: ApprovalRule[] } | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(APPROVAL_POLICY_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = persistedApprovalPolicySchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function savePersistedPolicy(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  mode: ApprovalMode,
  rules: ApprovalRule[],
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(
      APPROVAL_POLICY_STORAGE_KEY,
      JSON.stringify({ mode, rules }),
    );
  } catch {
    // Ignore storage quota or restricted context failures.
  }
}

export function createApprovalPolicyStore(
  options: ApprovalPolicyStoreOptions = {},
): ApprovalPolicyStore {
  const storage =
    options.storage !== undefined ? options.storage : defaultStorage();
  const persisted = loadPersistedPolicy(storage);
  const initialMode =
    options.initialMode ?? persisted?.mode ?? ApprovalMode.MANUAL;
  const initialRules =
    options.initialRules ??
    persisted?.rules ??
    PRESET_APPROVAL_RULES.map((rule) => ({ ...rule }));

  return createStore<ApprovalPolicyState>((set, get) => ({
    mode: initialMode,
    rules: initialRules,

    setMode(mode) {
      set({ mode });
      savePersistedPolicy(storage, mode, get().rules);
    },

    addRule(rule) {
      const parsed = approvalRuleSchema.parse(rule);
      const nextRules = [
        ...get().rules.filter((existing) => existing.id !== parsed.id),
        parsed,
      ].slice(0, 64);
      set({ rules: nextRules });
      savePersistedPolicy(storage, get().mode, nextRules);
    },

    removeRule(ruleId) {
      const nextRules = get().rules.filter((rule) => rule.id !== ruleId);
      set({ rules: nextRules });
      savePersistedPolicy(storage, get().mode, nextRules);
    },

    togglePresetRule(presetId) {
      const preset = PRESET_APPROVAL_RULES.find((rule) => rule.id === presetId);
      if (!preset) {
        return;
      }
      const exists = get().rules.some((rule) => rule.id === presetId);
      const nextRules = exists
        ? get().rules.filter((rule) => rule.id !== presetId)
        : [...get().rules, { ...preset }];
      set({ rules: nextRules });
      savePersistedPolicy(storage, get().mode, nextRules);
    },

    resetRules() {
      const nextRules = PRESET_APPROVAL_RULES.map((rule) => ({ ...rule }));
      set({ rules: nextRules });
      savePersistedPolicy(storage, get().mode, nextRules);
    },
  }));
}
