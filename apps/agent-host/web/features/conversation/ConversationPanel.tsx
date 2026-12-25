import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  TaskTurnKind,
  ExecutionMode,
  type TaskDetail,
} from '../../../src/ui-contract.js';
import type { HostClient, TaskCacheCoordinator } from '../../api/index.js';
import {
  Message,
  MessageRole,
  MessageScroller,
  TraceBlock,
} from '../../components/ai-elements/index.js';
import { Badge, Button } from '../../components/ui/index.js';
import { MarkdownContent } from '../../markdown-content.js';
import {
  ScopeKind,
  scopeKey,
  selectScopeConversation,
  type ConversationStore,
  type ModelPreferenceStore,
  type NavigationStore,
} from '../../stores/index.js';
import { useActiveRun, useCancelRun } from '../activity/index.js';
import { ConversationMap } from './ConversationMap.js';
import { DirectResultCard } from './DirectResultCard.js';
import { PromptComposer } from './PromptComposer.js';
import { useTaskCommands } from './use-task-commands.js';

export interface ConversationPanelProps {
  client: HostClient;
  taskCache: TaskCacheCoordinator;
  navigationStore: NavigationStore;
  conversationStore: ConversationStore;
  modelStore: ModelPreferenceStore;
  taskDetail?: TaskDetail | null;
  canStart: boolean;
  onOpenExplorer?: (() => void) | undefined;
  onOpenReview?: (() => void) | undefined;
}

export function ConversationPanel({
  client,
  taskCache,
  navigationStore,
  conversationStore,
  modelStore,
  taskDetail,
  canStart,
  onOpenExplorer,
  onOpenReview,
}: ConversationPanelProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const [cancellingRequestId, setCancellingRequestId] = useState<string | null>(
    null,
  );

  const location = useStore(navigationStore, (state) => state.location);
  const scope = scopeKey(location);
  const conv = useStore(conversationStore, (state) =>
    selectScopeConversation(state, scope),
  );
  const editInput = useStore(conversationStore, (state) => state.editInput);

  const activeRun = useActiveRun(conv.activeRequestId);
  const cancelRun = useCancelRun();
  const { submitPrompt } = useTaskCommands({
    client,
    taskCache,
    navigationStore,
    conversationStore,
    modelStore,
  });

  const isRunning = conv.activeRequestId !== null;
  const isCancelling =
    isRunning && cancellingRequestId === conv.activeRequestId;

  useEffect(() => {
    if (!conv.activeRequestId) {
      setCancellingRequestId(null);
      return;
    }
    if (cancellingRequestId === conv.activeRequestId && activeRun?.id) {
      void cancelRun(activeRun.id).catch(() => {});
    }
  }, [activeRun?.id, cancelRun, cancellingRequestId, conv.activeRequestId]);

  const handleCancel = useCallback(async () => {
    const requestId = conv.activeRequestId;
    if (!requestId) {
      return;
    }
    setCancellingRequestId(requestId);
    if (activeRun?.id) {
      await cancelRun(activeRun.id).catch(() => {});
      return;
    }
    try {
      const snapshot = await client.getActivity();
      const matched = snapshot.active.find(
        (run) => run.requestId === requestId,
      );
      if (matched) {
        await cancelRun(matched.id).catch(() => {});
      }
    } catch {
      // Keep cancellingRequestId armed so the effect cancels as soon as activeRun arrives.
    }
  }, [activeRun?.id, cancelRun, client, conv.activeRequestId]);

  const [patch, setPatch] = useState<{
    scope: string;
    id: string;
    text: string;
  } | null>(null);
  const followKey = `${scope}:${conv.replies.length}:${taskDetail?.turns?.length ?? taskDetail?.feedback.length ?? 0}:${activeRun?.reply?.length ?? 0}`;

  return (
    <section
      aria-label="对话面板"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <MessageScroller followKey={followKey} viewportRef={scrollerRef}>
          <div
            ref={threadRef}
            className="mx-auto flex w-full max-w-3xl flex-col gap-3"
          >
            {location.kind === ScopeKind.TASK && taskDetail?.turns ? (
              <>
                {taskDetail.turns.map((turn) => {
                  const current =
                    taskDetail.snapshot.candidateId === turn.candidateId;
                  const evidence = (
                    <>
                      {turn.reply && (
                        <MarkdownContent
                          text={turn.reply}
                          className="markdown-content text-sm"
                        />
                      )}
                      {turn.inputTokens.length > 0 && (
                        <Badge variant="outline">
                          输入 Token：{turn.inputTokens.join(' / ')}
                        </Badge>
                      )}
                      {turn.turnChanges.map((c) => (
                        <Badge key={c.path} variant="secondary">
                          {c.kind} · {c.path}
                        </Badge>
                      ))}
                      {turn.trimmed && (
                        <p className="text-xs text-muted-foreground">
                          较早轮次已按上下文预算压缩。
                        </p>
                      )}
                      {turn.candidateId &&
                        (current ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={onOpenReview}
                          >
                            打开审阅
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              const id = turn.candidateId!;
                              try {
                                setPatch({
                                  scope,
                                  id,
                                  text: await client.getHistoricalDiff(
                                    taskDetail.taskId,
                                    id,
                                  ),
                                });
                              } catch {
                                setPatch({
                                  scope,
                                  id,
                                  text: '此候选的历史差异暂不可用。',
                                });
                              }
                            }}
                          >
                            查看历史 Diff
                          </Button>
                        ))}
                      {patch?.scope === scope &&
                        patch.id === turn.candidateId && (
                          <pre className="overflow-auto whitespace-pre-wrap">
                            {patch.text}
                          </pre>
                        )}
                    </>
                  );
                  if (turn.kind === TaskTurnKind.TIMELINE_EVENT) {
                    return (
                      <p
                        key={turn.turnSeq}
                        className="text-xs text-muted-foreground"
                      >
                        {turn.text}
                      </p>
                    );
                  }
                  if (turn.kind === TaskTurnKind.AUTO_REPAIR) {
                    return (
                      <TraceBlock
                        key={turn.turnSeq}
                        title={'自动修复 · r' + turn.revision}
                        status="completed"
                      >
                        {turn.text}
                        {evidence}
                      </TraceBlock>
                    );
                  }
                  return (
                    <div key={turn.turnSeq} className="flex flex-col gap-2">
                      <Message role={MessageRole.USER}>{turn.text}</Message>
                      <Message
                        role={MessageRole.ASSISTANT}
                        header={
                          <span>
                            Code Agent{' '}
                            {turn.candidateId ? '· r' + turn.revision : ''}
                          </span>
                        }
                      >
                        {evidence}
                      </Message>
                    </div>
                  );
                })}
                {taskDetail.executionMode === ExecutionMode.DIRECT &&
                  taskDetail.direct && (
                    <DirectResultCard
                      client={client}
                      taskCache={taskCache}
                      taskDetail={taskDetail}
                      onOpenExplorer={onOpenExplorer}
                      onOpenReview={onOpenReview}
                    />
                  )}
              </>
            ) : location.kind === ScopeKind.TASK && taskDetail ? (
              <>
                {taskDetail.goal ? (
                  <div className="flex flex-col gap-2.5">
                    <Message
                      role={MessageRole.USER}
                      header={<span>任务目标</span>}
                    >
                      <p className="m-0 whitespace-pre-wrap">
                        {taskDetail.goal}
                      </p>
                    </Message>
                    <Message
                      role={MessageRole.ASSISTANT}
                      header={
                        <>
                          <span>Code Agent</span>
                          {taskDetail.inputTokens ? (
                            <Badge variant="outline">
                              输入 Token：{taskDetail.inputTokens.join(' / ')}
                            </Badge>
                          ) : null}
                        </>
                      }
                    >
                      <div className="flex flex-col gap-2">
                        <p className="m-0">
                          {taskDetail.feedback.length > 0
                            ? '已生成初始候选。'
                            : '已生成可审阅的代码变更。'}
                        </p>
                        {taskDetail.feedback.length === 0 ? (
                          taskDetail.executionMode === ExecutionMode.DIRECT &&
                          taskDetail.direct ? (
                            <DirectResultCard
                              client={client}
                              taskCache={taskCache}
                              taskDetail={taskDetail}
                              onOpenExplorer={onOpenExplorer}
                              onOpenReview={onOpenReview}
                            />
                          ) : (
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <Badge variant="secondary">
                                候选 {taskDetail.snapshot.candidateId} · r
                                {taskDetail.snapshot.revision}
                              </Badge>
                              <Badge variant="outline">
                                审阅{' '}
                                {taskDetail.snapshot.reviewedItemIds.length} /{' '}
                                {taskDetail.snapshot.reviewItemIds.length}
                              </Badge>
                              {taskDetail.changes &&
                              taskDetail.changes.length > 0 ? (
                                <span>
                                  变更文件：
                                  {taskDetail.changes
                                    .map((change) => change.path)
                                    .join('、')}
                                </span>
                              ) : null}
                              {onOpenExplorer ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={onOpenExplorer}
                                >
                                  查看文件变更
                                </Button>
                              ) : null}
                              {onOpenReview ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={onOpenReview}
                                >
                                  打开审阅
                                </Button>
                              ) : null}
                            </div>
                          )
                        ) : null}
                      </div>
                    </Message>
                  </div>
                ) : null}
                {taskDetail.feedback.map((item, idx) => {
                  const isLatest = idx === taskDetail.feedback.length - 1;
                  return (
                    <div
                      key={`${item.candidateId}-${idx}`}
                      className="flex flex-col gap-2.5"
                    >
                      <Message
                        role={MessageRole.USER}
                        header={<span>返工反馈 #{idx + 1}</span>}
                      >
                        <p className="m-0 whitespace-pre-wrap">{item.text}</p>
                      </Message>
                      <Message
                        role={MessageRole.ASSISTANT}
                        header={
                          <>
                            <span>Code Agent</span>
                            {item.inputTokens ? (
                              <Badge variant="outline">
                                输入 Token：{item.inputTokens.join(' / ')}
                              </Badge>
                            ) : null}
                          </>
                        }
                      >
                        <div className="flex flex-col gap-2">
                          <p className="m-0">已根据这条要求生成修订候选。</p>
                          {isLatest ? (
                            taskDetail.executionMode === ExecutionMode.DIRECT &&
                            taskDetail.direct ? (
                              <DirectResultCard
                                client={client}
                                taskCache={taskCache}
                                taskDetail={taskDetail}
                                onOpenExplorer={onOpenExplorer}
                                onOpenReview={onOpenReview}
                              />
                            ) : (
                              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <Badge variant="secondary">
                                  候选 {taskDetail.snapshot.candidateId} · r
                                  {taskDetail.snapshot.revision}
                                </Badge>
                                <Badge variant="outline">
                                  审阅{' '}
                                  {taskDetail.snapshot.reviewedItemIds.length} /{' '}
                                  {taskDetail.snapshot.reviewItemIds.length}
                                </Badge>
                                {onOpenExplorer ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={onOpenExplorer}
                                  >
                                    查看文件变更
                                  </Button>
                                ) : null}
                                {onOpenReview ? (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={onOpenReview}
                                  >
                                    打开审阅
                                  </Button>
                                ) : null}
                              </div>
                            )
                          ) : null}
                        </div>
                      </Message>
                    </div>
                  );
                })}
              </>
            ) : null}

            {(location.kind === ScopeKind.DRAFT || !taskDetail?.turns) &&
              conv.replies.map((turn, idx) => (
                <div key={idx} className="flex flex-col gap-2.5">
                  <Message role={MessageRole.USER} header={<span>我</span>}>
                    <p className="m-0 whitespace-pre-wrap">{turn.prompt}</p>
                  </Message>
                  <Message
                    role={MessageRole.ASSISTANT}
                    header={<span>Code Agent</span>}
                  >
                    <MarkdownContent
                      text={turn.reply}
                      className="markdown-content text-sm"
                    />
                  </Message>
                </div>
              ))}

            {conv.sending ? (
              <Message
                role={MessageRole.USER}
                header={<span>我 · 发送中</span>}
              >
                <p className="m-0 whitespace-pre-wrap">{conv.sending.text}</p>
              </Message>
            ) : null}

            {isRunning ? (
              <Message
                role={MessageRole.ASSISTANT}
                header={
                  <>
                    <span>Code Agent · 生成中</span>
                    {activeRun ? (
                      <Badge variant="default">{activeRun.label}</Badge>
                    ) : null}
                  </>
                }
              >
                {activeRun?.reply ? (
                  <MarkdownContent
                    text={activeRun.reply}
                    className="markdown-content text-sm"
                  />
                ) : (
                  <TraceBlock title="运行活动" status="running" defaultOpen>
                    {activeRun?.label || '正在等待模型响应...'}
                  </TraceBlock>
                )}
              </Message>
            ) : null}

            {conv.error ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/30 bg-destructive-surface px-3.5 py-2.5 text-xs text-destructive"
              >
                <strong>请求失败（{conv.error.code}）</strong>
                {conv.error.detail ? `：${conv.error.detail}` : ''}
                {conv.error.inputTokens ? (
                  <div className="mt-1">
                    输入 Token：{conv.error.inputTokens.join(' / ')}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </MessageScroller>

        <ConversationMap
          scrollerRef={scrollerRef}
          threadRef={threadRef}
          scope={scope}
          visible
        />
      </div>

      <div className="border-t border-border bg-surface p-3">
        <div className="mx-auto w-full max-w-3xl">
          <PromptComposer
            client={client}
            modelStore={modelStore}
            value={conv.input}
            onChange={(text) => editInput(scope, text)}
            onSubmit={() => void submitPrompt(location, taskDetail)}
            onCancel={
              isRunning
                ? () => {
                    void handleCancel();
                  }
                : undefined
            }
            isRunning={isRunning}
            isCancelling={isCancelling}
            canStart={canStart}
            placeholder={
              location.kind === ScopeKind.TASK
                ? '输入返工意见或追问...'
                : '描述你要完成的代码任务或问题...'
            }
          />
        </div>
      </div>
    </section>
  );
}
