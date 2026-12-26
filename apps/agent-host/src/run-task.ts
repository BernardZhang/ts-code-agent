import { EAgentEventType, type ModelProvider } from '@ts-code-agent/core';
import { readOllamaSettings } from './model-catalog.js';
import type { TaskReplyContext } from './workspace-contract.js';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { OllamaProvider, openMcpTools } from '@ts-code-agent/adapters';
import {
  generateTaskCandidate,
  CandidateTool,
  CandidateFailureReason,
  CandidateGenerationError,
  resolveRepositoryHead,
  releaseCandidate,
} from '@ts-code-agent/code-agent';
import { z } from 'zod';
import { snapshotDirectory } from './directory-snapshot.js';
import { listDirectoryChanges } from './directory-delivery.js';
import { validateRoot } from './directory-path.js';
import {
  resolveWorkspace,
  WorkspaceMode,
  WorkspaceAccessError,
  type ResolvedWorkspace,
} from './workspace.js';
import type { RegisteredTask } from './task-state.js';

type SessionContext = NonNullable<
  Parameters<typeof generateTaskCandidate>[0]['session']
>;
export type RunObserver = Pick<
  Parameters<typeof generateTaskCandidate>[0],
  'onEvent' | 'onToolTarget' | 'references'
>;
export type RunTask = (
  goal: string,
  signal: AbortSignal,
  previous?: RegisteredTask,
  progress?: (label: string) => void,
  reserve?: (root: string, id: string, tree: string) => void,
  context?: TaskReplyContext,
  selectedModel?: string,
  onReply?: (delta: string | null) => void,
  onInputTokens?: (count: number | null) => void,
  session?: SessionContext,
  observer?: RunObserver,
) => Promise<{
  taskId: string;
  task: RegisteredTask;
  reply?: string;
  turnChanges?: { path: string; kind: string }[];
  trimmed?: boolean;
}>;

const settings = z.object({
  workspace: z.string().min(1),
  contextLength: z.coerce.number().int().min(2048).max(1_048_576),
});

export class WorkspaceSnapshotError extends Error {}

export function configuredTaskRunner(
  state: string,
  env = process.env,
  selected?: ResolvedWorkspace,
  options?: { forceDirectorySnapshot?: boolean; provider?: ModelProvider },
): RunTask | undefined {
  if (!env.AGENT_UI_WORKSPACE) {
    return undefined;
  }
  const config = settings.parse({
    workspace: env.AGENT_UI_WORKSPACE,
    contextLength: env.AGENT_CONTEXT_LENGTH ?? 8192,
  });
  const ollama = readOllamaSettings(env);
  const provider =
    options?.provider ??
    new OllamaProvider({
      baseUrl: ollama.baseUrl,
      timeoutMs: 120_000,
    });
  return async (
    goal,
    signal,
    previous,
    progress,
    reserve,
    context,
    selectedModel,
    onReply,
    onInputTokens,
    session,
    observer,
  ) => {
    progress?.('正在读取工作区');
    const workspace = selected ?? (await resolveWorkspace(config.workspace));
    try {
      validateRoot(workspace);
    } catch (cause) {
      throw new WorkspaceAccessError(
        'Workspace was replaced or is unavailable.',
        { cause },
      );
    }
    if (
      previous &&
      workspace.path !== (previous.directory?.path ?? previous.root)
    ) {
      throw new CandidateGenerationError(
        CandidateFailureReason.WORKSPACE_MISMATCH,
      );
    }
    if (previous?.directory) {
      validateRoot(previous.directory);
    }
    const captured =
      !previous &&
      (workspace.mode === WorkspaceMode.DIRECTORY ||
        options?.forceDirectorySnapshot)
        ? await snapshotDirectory(
            workspace.path,
            state,
            signal,
            workspace.identity,
            options?.forceDirectorySnapshot ? ['.venv'] : [],
          ).catch((cause: unknown) => {
            throw new WorkspaceSnapshotError('Workspace snapshot failed.', {
              cause,
            });
          })
        : undefined;
    const directory = previous?.directory ?? captured?.directory;
    const root = previous?.root ?? captured?.root ?? workspace.path;
    const parent =
      previous?.parent ??
      captured?.parent ??
      (await resolveRepositoryHead(root, signal).catch((cause: unknown) => {
        throw new CandidateGenerationError(
          CandidateFailureReason.BASELINE,
          undefined,
          { cause },
        );
      }));
    const taskId = 'task-' + randomUUID();
    let mcp: Awaited<ReturnType<typeof openMcpTools>> | undefined;
    try {
      if (env.AGENT_MCP_CONFIG !== undefined) {
        mcp = await openMcpTools(env.AGENT_MCP_CONFIG, signal);
      }
      const candidate = await generateTaskCandidate({
        externalTools: mcp?.tools,
        root,
        parent,
        sourceTree: previous?.snapshot.tree,
        candidateId: taskId,
        goal,
        session,
        references: observer?.references,
        direct: options?.forceDirectorySnapshot,
        context,
        provider,
        model: selectedModel ?? ollama.model,
        stream: Boolean(onReply),
        contextLength: config.contextLength,
        signal,
        beforeUpdate: (tree) => reserve?.(root, taskId, tree),
        ...(observer?.onToolTarget
          ? { onToolTarget: observer.onToolTarget }
          : {}),
        onEvent(event) {
          observer?.onEvent?.(event);
          switch (event.type) {
            case EAgentEventType.MODEL_STARTED:
              onReply?.(null);
              progress?.('模型正在生成回复 · 第 ' + event.step + ' 步');
              break;
            case EAgentEventType.MODEL_FINISHED:
              onInputTokens?.(event.usage.inputTokens ?? null);
              break;
            case EAgentEventType.TEXT_DELTA:
              onReply?.(event.text);
              break;
            case EAgentEventType.TOOL_CALL_STARTED:
              onReply?.(null);
              progress?.(
                event.toolName === CandidateTool.LIST
                  ? '正在查找工作区文件'
                  : event.toolName === CandidateTool.READ
                    ? '正在读取文件'
                    : mcp?.tools.some((tool) => tool.name === event.toolName)
                      ? '正在调用外部只读工具 · ' + event.toolName
                      : '正在检查模型提交的修改',
              );
              break;
          }
        },
      });
      progress?.('正在准备可审阅的差异');
      if (candidate.turnChanges.length === 0) {
        throw new CandidateGenerationError(CandidateFailureReason.NO_CHANGES);
      }
      if (directory) {
        try {
          await listDirectoryChanges(
            root,
            parent,
            candidate.tree,
            directory,
            signal,
          );
        } catch (error) {
          await releaseCandidate(root, taskId, candidate.tree).catch(
            () => undefined,
          );
          throw new CandidateGenerationError(
            CandidateFailureReason.DIFF,
            undefined,
            { cause: error },
          );
        }
      }
      return {
        taskId,
        reply: candidate.reply,
        trimmed: candidate.trimmed,
        turnChanges: candidate.turnChanges,
        task: {
          root,
          parent,
          expected: null,
          ...(directory ? { directory } : {}),
          snapshot: {
            revision: 0,
            candidateId: taskId,
            tree: candidate.tree,
            reviewItemIds: candidate.reviewDetails.map(({ id }) => id),
            reviewDetails: candidate.reviewDetails,
            patchDigest: candidate.patchDigest,
            reviewedItemIds: [],
            policyId: 'local-verification-v1',
            requiredCheckIds: ['isolated-validation'],
            verification: null,
            unresolvedConflict: false,
          },
        },
      };
    } catch (error) {
      if (captured) {
        await rm(captured.root, { recursive: true, force: true });
      }
      throw error;
    } finally {
      await mcp?.close().catch(() => progress?.('MCP 连接关闭失败'));
    }
  };
}
