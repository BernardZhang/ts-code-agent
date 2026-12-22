import { createStore, type StoreApi } from 'zustand/vanilla';

export enum ScopeKind {
  DRAFT = 'draft',
  TASK = 'task',
}

export type ScopeLocation =
  | { kind: ScopeKind.DRAFT; projectId: string | null; draftId: string }
  | { kind: ScopeKind.TASK; projectId: string | null; taskId: string };

export interface DraftEntry {
  id: string;
  projectId: string | null;
}

export function scopeKey(location: ScopeLocation): string {
  return location.kind === ScopeKind.TASK
    ? `task:${location.taskId}`
    : `draft:${location.draftId}`;
}

export interface NavigationState {
  location: ScopeLocation;
  drafts: readonly DraftEntry[];
  openDraft(projectId?: string | null, draftId?: string): ScopeLocation;
  openTask(taskId: string, projectId?: string | null): ScopeLocation;
  promoteDraft(
    draftId: string,
    taskId: string,
    projectId?: string | null,
  ): boolean;
}

export type NavigationStore = StoreApi<NavigationState>;

export function createNavigationStore(
  initialDraftId = 'draft-1',
  nextDraftId?: () => string,
): NavigationStore {
  let counter = 1;
  const allocateDraftId =
    nextDraftId ??
    (() => {
      counter += 1;
      return `draft-${counter}`;
    });

  const initialLocation: ScopeLocation = {
    kind: ScopeKind.DRAFT,
    projectId: null,
    draftId: initialDraftId,
  };

  return createStore<NavigationState>((set, get) => ({
    location: initialLocation,
    drafts: [{ id: initialDraftId, projectId: null }],

    openDraft(projectId = null, draftId) {
      const normalizedProject = projectId ?? null;
      const state = get();
      if (draftId) {
        const existing = state.drafts.find((item) => item.id === draftId);
        const resolvedProject = existing
          ? existing.projectId
          : normalizedProject;
        const nextLocation: ScopeLocation = {
          kind: ScopeKind.DRAFT,
          projectId: resolvedProject,
          draftId,
        };
        set({
          location: nextLocation,
          drafts: existing
            ? state.drafts
            : [...state.drafts, { id: draftId, projectId: resolvedProject }],
        });
        return nextLocation;
      }
      const createdId = allocateDraftId();
      const nextLocation: ScopeLocation = {
        kind: ScopeKind.DRAFT,
        projectId: normalizedProject,
        draftId: createdId,
      };
      set({
        location: nextLocation,
        drafts: [
          ...state.drafts,
          { id: createdId, projectId: normalizedProject },
        ],
      });
      return nextLocation;
    },

    openTask(taskId, projectId = null) {
      const nextLocation: ScopeLocation = {
        kind: ScopeKind.TASK,
        projectId: projectId ?? null,
        taskId,
      };
      set({ location: nextLocation });
      return nextLocation;
    },

    promoteDraft(draftId, taskId, projectId) {
      const state = get();
      const matchedDraft = state.drafts.find((item) => item.id === draftId);
      const remainingDrafts = state.drafts.filter(
        (item) => item.id !== draftId,
      );
      const isFocusedOnDraft =
        state.location.kind === ScopeKind.DRAFT &&
        state.location.draftId === draftId;

      if (!isFocusedOnDraft) {
        set({ drafts: remainingDrafts });
        return false;
      }

      const resolvedProject =
        projectId !== undefined
          ? projectId
          : (matchedDraft?.projectId ?? state.location.projectId);
      set({
        drafts: remainingDrafts,
        location: {
          kind: ScopeKind.TASK,
          projectId: resolvedProject,
          taskId,
        },
      });
      return true;
    },
  }));
}
