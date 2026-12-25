import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import {
  CandidateCommandKind,
  HostErrorCode,
  type TaskDetail,
} from '../../../src/ui-contract.js';
import {
  HostRequestError,
  queryKeys,
  type HostClient,
  type TaskCacheCoordinator,
} from '../../api/index.js';
import {
  ScopeKind,
  scopeKey,
  selectScopeConversation,
  type ConversationStore,
  type ModelPreferenceStore,
  type NavigationStore,
  type ScopeLocation,
} from '../../stores/index.js';

export interface UseTaskCommandsOptions {
  client: HostClient;
  taskCache: TaskCacheCoordinator;
  navigationStore: NavigationStore;
  conversationStore: ConversationStore;
  modelStore: ModelPreferenceStore;
}

export function useTaskCommands({
  client,
  taskCache,
  navigationStore,
  conversationStore,
  modelStore,
}: UseTaskCommandsOptions) {
  const queryClient = useQueryClient();

  const submitPrompt = useCallback(
    async (
      location: ScopeLocation,
      taskDetail?: TaskDetail | null,
    ): Promise<void> => {
      const scope = scopeKey(location);
      const convState = selectScopeConversation(
        conversationStore.getState(),
        scope,
      );
      const text = convState.input.trim();
      if (!text) {
        return;
      }

      const model = modelStore.getState().selectedModel;
      const requestId = crypto.randomUUID();
      const locked = conversationStore
        .getState()
        .beginSend(scope, requestId, text, model, Date.now());
      if (!locked) {
        return;
      }



      try {
        if (location.kind === ScopeKind.DRAFT) {
          const result = await client.createTask({
            goal: text,
            runRequestId: requestId,
            ...(model ? { model } : {}),
            ...(location.projectId ? { projectId: location.projectId } : {}),
            draftId:location.draftId,
          });

          conversationStore.getState().completeSend(scope, requestId, result);
          if (result.kind === CandidateCommandKind.CANDIDATE) {
            navigationStore
              .getState()
              .promoteDraft(
                location.draftId,
                result.taskId,
                location.projectId,
              );
            conversationStore.getState().clearScope(scope);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
              queryClient.invalidateQueries({ queryKey: ['workspaceFiles'] }),
              queryClient.invalidateQueries({ queryKey: ['preview'] }),
              taskCache.refreshTask(queryClient, client, result.taskId),
            ]);
          }
          return;
        }

        const revision = taskDetail?.snapshot.revision;
        if (revision === undefined) {
          conversationStore.getState().failSend(scope, requestId, {
            code: HostErrorCode.INVALID_TASK,
            detail: '任务详情尚未就绪，请稍后重试。',
          });
          return;
        }

        const result = await client.reviseTask(location.taskId, {
          revision,
          feedback: text,
          runRequestId: requestId,
          ...(model ? { model } : {}),

        });

        conversationStore.getState().completeSend(scope, requestId, result);
        if (result.kind === CandidateCommandKind.CANDIDATE) {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
            queryClient.invalidateQueries({ queryKey: ['workspaceFiles'] }),
            queryClient.invalidateQueries({ queryKey: ['preview'] }),
            taskCache.refreshTask(queryClient, client, location.taskId),
            queryClient.invalidateQueries({
              queryKey: queryKeys.history(location.taskId),
            }),
          ]);
        } else { await taskCache.refreshTask(queryClient,client,location.taskId); }
      } catch (error) {
        if (error instanceof HostRequestError) {
          conversationStore.getState().failSend(scope, requestId, {
            code: error.code,
            rawCode: error.rawCode,
            detail: error.detail ?? error.message,
            inputTokens: error.inputTokens,
          });
        } else {
          conversationStore.getState().failSend(scope, requestId, {
            code: HostErrorCode.HOST_ERROR,
            detail: error instanceof Error ? error.message : '请求失败',
          });
        }
      }
    },
    [
      client,
      conversationStore,
      modelStore,
      navigationStore,
      queryClient,
      taskCache,
    ],
  );

  return { submitPrompt };
}
