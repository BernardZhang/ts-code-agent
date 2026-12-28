import { createStore, type StoreApi } from 'zustand/vanilla';
import type { ModelCatalog } from '../../src/ui-contract.js';

export interface ModelPreferenceState {
  selectedModel: string | null;
  selectModel(model: string | null): void;
  reconcileWithCatalog(catalog: ModelCatalog): string | null;
}

export type ModelPreferenceStore = StoreApi<ModelPreferenceState>;

export function createModelPreferenceStore(
  initialModel: string | null = null,
): ModelPreferenceStore {
  return createStore<ModelPreferenceState>((set, get) => ({
    selectedModel: initialModel,

    selectModel(model) {
      set({ selectedModel: model });
    },

    reconcileWithCatalog(catalog) {
      const current = get().selectedModel;
      if (current && catalog.models.includes(current)) {
        return current;
      }
      const next =
        catalog.defaultModel && catalog.models.includes(catalog.defaultModel)
          ? catalog.defaultModel
          : (catalog.models[0] ?? null);
      if (next !== current) {
        set({ selectedModel: next });
      }
      return next;
    },
  }));
}
