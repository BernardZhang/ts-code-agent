import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AudioLines,
  Check,
  Copy,
  FileCode2,
  Loader2,
  Mic,
  Send,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  ActionKind,
  ApprovalDecision,
  ExecutionMode,
  GrantScope,
  TurnIntent,
  TurnItemKind,
  TurnItemStatus,
  TurnStatus,
  type ActionInput,
  type ConversationSnapshot,
  type TurnItem,
} from '../../../src/ui-contract.js';
import type { Workspace } from '../../../src/workspace-contract.js';
import { queryKeys } from '../../api/query-keys.js';
import { useWorkbenchServices } from '../../app/WorkbenchProvider.js';
import {
  Message,
  MessageRole,
  MessageScroller,
  PromptInput,
} from '../../components/ai-elements/index.js';
import { Badge, Button } from '../../components/ui/index.js';
import { MarkdownContent } from '../../markdown-content.js';
import {
  Inspector,
  InspectorTab,
  type Selection,
} from '../inspector/Inspector.js';
import { ModelSelector } from '../models/index.js';
import { ApprovalModeSelector } from './ApprovalModeSelector.js';
import {
  ComposerPlusMenu,
  applyComposerMenuAction,
} from './ComposerPlusMenu.js';
import { ConversationMap, TurnSemantic } from './ConversationMap.js';
import {
  hasDraggedReferencePath,
  readDraggedReferencePath,
} from '../../lib/drag-reference.js';
import { evaluateApprovalPolicy } from './approval-policy.js';
import { reduceConversation } from './conversation-reducer.js';
import {
  ToolTimeline,
  TurnRenderSegmentKind,
  groupTurnItems,
} from './ToolTimeline.js';
import { TurnEvidence } from './TurnEvidence.js';
import { VoiceMode, VoicePhase, useVoiceInput } from './use-voice-input.js';

function CopyReplyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  async function handleCopy() {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
    } catch {
      // Ignore clipboard failures in restricted contexts.
    }
  }

  return (
    <button
      type="button"
      aria-label={copied ? '已复制回复' : '复制回复'}
      onClick={() => void handleCopy()}
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
    >
      {copied ? (
        <>
          <Check aria-hidden="true" className="h-3 w-3 text-success" />
          <span>已复制</span>
        </>
      ) : (
        <>
          <Copy aria-hidden="true" className="h-3 w-3" />
          <span>复制</span>
        </>
      )}
    </button>
  );
}

function describeRunningPhase(items: readonly TurnItem[]): string {
  const runningTool = [...items]
    .reverse()
    .find(
      (item) =>
        item.kind === TurnItemKind.TOOL &&
        (item.status === TurnItemStatus.RUNNING ||
          item.status === TurnItemStatus.WAITING),
    );
  if (runningTool && runningTool.kind === TurnItemKind.TOOL) {
    return `正在执行 ${runningTool.data.name}…`;
  }
  const waitingAuth = items.some(
    (item) =>
      item.kind === TurnItemKind.AUTHORIZATION &&
      item.status === TurnItemStatus.WAITING,
  );
  if (waitingAuth) {
    return '等待命令执行授权…';
  }
  return '正在思考与生成…';
}

function formatDurationMmSs(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function classifyTurnSemantic(
  status: TurnStatus,
  items: readonly TurnItem[],
): TurnSemantic {
  if (
    status === TurnStatus.FAILED ||
    status === TurnStatus.INTERRUPTED ||
    status === TurnStatus.WAITING_AUTHORIZATION ||
    items.some(
      (item) =>
        item.kind === TurnItemKind.ERROR ||
        item.status === TurnItemStatus.FAILED ||
        item.status === TurnItemStatus.DECLINED ||
        (item.kind === TurnItemKind.AUTHORIZATION &&
          item.status === TurnItemStatus.WAITING),
    )
  ) {
    return TurnSemantic.ALERT;
  }
  if (
    items.some(
      (item) =>
        item.kind === TurnItemKind.CHANGE || item.kind === TurnItemKind.WRITE,
    )
  ) {
    return TurnSemantic.CHANGE;
  }
  if (items.some((item) => item.kind === TurnItemKind.TOOL)) {
    return TurnSemantic.TOOL;
  }
  return TurnSemantic.CHAT;
}

export interface WebConversationPageProps {
  id: string;
  workspace: Workspace | null;
  inspectorSelection: Selection | null;
  onSelectInspector: (value: Selection | null) => void;
  onConnectionChange?: (connected: boolean) => void;
  onMetaChange?: (meta: { title: string; writable: boolean }) => void;
  onActiveTurnStatusChange?: (status: TurnStatus | null) => void;
}

export function WebConversationPage({
  id,
  workspace,
  inspectorSelection,
  onSelectInspector,
  onConnectionChange,
  onMetaChange,
  onActiveTurnStatusChange,
}: WebConversationPageProps) {
  const {
    host,
    conversationClient: client,
    speechClient,
    modelStore,
    approvalPolicyStore,
    isDesktop,
  } = useWorkbenchServices();
  const cache = useQueryClient();
  const selectedModel = useStore(modelStore, (state) => state.selectedModel);
  const approvalMode = useStore(approvalPolicyStore, (state) => state.mode);
  const approvalRules = useStore(approvalPolicyStore, (state) => state.rules);
  const scroller = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const handledChallengesRef = useRef<Set<string>>(new Set());

  const openInspector = (value: Selection) => {
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    onSelectInspector({
      ...value,
      spotlightToken: value.spotlightToken ?? crypto.randomUUID(),
    });
  };
  const closeInspector = () => {
    onSelectInspector(null);
    trigger.current?.focus();
  };

  const key = queryKeys.conversation(id);
  const [text, setText] = useState(
    () =>
      cache.getQueryData<{ text: string }>(queryKeys.conversationDraft(id))
        ?.text ?? '',
  );
  const [references, setReferences] = useState<string[]>(
    () =>
      cache.getQueryData<{ references: string[] }>(
        queryKeys.conversationDraft(id),
      )?.references ?? [],
  );
  useEffect(() => {
    cache.setQueryData(queryKeys.conversationDraft(id), { text, references });
  }, [cache, id, text, references]);

  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState('');
  const [approvalNotice, setApprovalNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [connected, setConnected] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    onConnectionChange?.(connected);
  }, [connected, onConnectionChange]);

  const query = useQuery<ConversationSnapshot>({
    queryKey: key,
    queryFn: async ({ signal }) => {
      if (id === 'new') {
        const overview = await host.getOverview(signal);
        if (!overview.workspaceIdentity) {
          throw new Error('请先选择工作区');
        }
        const conversation = await client.create({
          conversationId: crypto.randomUUID(),
          projectId: null,
          executionMode: ExecutionMode.ISOLATED_REVIEW,
          configRevision: 0,
          workspaceIdentity: overview.workspaceIdentity,
        });
        window.location.replace('?conversation=' + conversation.conversationId);
        return client.get(conversation.conversationId, signal);
      }
      return client.get(id, signal);
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const snapshot = query.data;
  const streamId = snapshot?.streamId;
  const conversationTitle = snapshot?.conversation.title;
  const conversationWritable = snapshot?.conversation.writable;
  useEffect(() => {
    if (conversationTitle !== undefined && conversationWritable !== undefined) {
      onMetaChange?.({
        title: conversationTitle,
        writable: conversationWritable,
      });
    }
  }, [conversationTitle, conversationWritable, onMetaChange]);
  const match = /(?:^|\s)@([^\s]*)$/u.exec(text);
  const prefix = match?.[1];

  const suggestions = useQuery({
    queryKey: queryKeys.referencePaths(
      id,
      snapshot?.conversation.current,
      prefix,
    ),
    enabled: Boolean(snapshot && prefix !== undefined && !dismissed),
    queryFn: () =>
      client.references({
        projectId: snapshot!.conversation.projectId,
        workspaceIdentity: snapshot!.conversation.workspaceIdentity,
        executionMode: snapshot!.conversation.executionMode,
        expected: snapshot!.conversation.current,
        prefix: prefix ?? '',
        cursor: null,
      }),
    retry: false,
  });

  const paths = suggestions.data?.paths ?? [];
  const addReferencePath = (path: string) => {
    if (references.length >= 8 && !references.includes(path)) {
      setError('最多引用 8 个文件');
      return false;
    }
    setReferences((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setError('');
    return true;
  };
  const selectPath = (path: string) => {
    if (!addReferencePath(path)) {
      return;
    }
    setText(text.replace(/@[^\s]*$/u, ''));
    setDismissed(true);
  };

  useEffect(() => {
    if (!streamId || id === 'new') {
      return;
    }
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const queryKey = queryKeys.conversation(id);
    const current = cache.getQueryData<ConversationSnapshot>(queryKey);
    if (!current) {
      return;
    }
    const reconnect = () => {
      if (closed || timer) {
        return;
      }
      setConnected(false);
      timer = setTimeout(() => {
        void cache
          .fetchQuery({
            queryKey,
            queryFn: ({ signal }) => client.get(id, signal),
            staleTime: 0,
          })
          .then(() => {
            if (!closed) {
              setGeneration((value) => value + 1);
            }
          })
          .catch(() => {
            timer = undefined;
            reconnect();
          });
      }, 500);
    };
    const stop = client.subscribe(
      id,
      streamId,
      current.seq,
      (frame) => {
        if (closed || timer) {
          return;
        }
        const old = cache.getQueryData<ConversationSnapshot>(queryKey);
        const next = old && reduceConversation(old, frame);
        if (!next) {
          reconnect();
          return;
        }
        cache.setQueryData(queryKey, next);
        setConnected(true);
      },
      reconnect,
    );
    return () => {
      closed = true;
      clearTimeout(timer);
      stop();
    };
  }, [cache, client, id, streamId, generation]);

  const active = snapshot?.conversation.active ?? null;
  const activeTurnStatus = active?.status ?? null;

  useEffect(() => {
    onActiveTurnStatusChange?.(activeTurnStatus);
    return () => {
      onActiveTurnStatusChange?.(null);
    };
  }, [activeTurnStatus, onActiveTurnStatusChange]);

  const latestAssistantReply = useMemo(() => {
    if (!snapshot) {
      return null;
    }
    for (let t = snapshot.turns.length - 1; t >= 0; t -= 1) {
      const turn = snapshot.turns[t]!;
      if (turn.status !== TurnStatus.COMPLETED) {
        continue;
      }
      const assistantSegments = turn.items
        .filter(
          (item): item is Extract<TurnItem, { kind: TurnItemKind.ASSISTANT }> =>
            item.kind === TurnItemKind.ASSISTANT &&
            item.data.text.trim().length > 0,
        )
        .map((item) => item.data.text.trim());
      if (assistantSegments.length > 0) {
        return {
          id: turn.turnId,
          text: assistantSegments.join('\n\n'),
        };
      }
    }
    return null;
  }, [snapshot]);

  const act = useCallback(
    async (turnId: string, input: ActionInput) => {
      if (!connected || sending) {
        return;
      }
      setSending(true);
      setError('');
      try {
        await client.action(id, turnId, input);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '操作失败');
      } finally {
        setSending(false);
      }
    },
    [client, connected, id, sending],
  );

  // Safe single-shot auto-approval / auto-decline based on current approval policy.
  useEffect(() => {
    if (
      !snapshot ||
      !connected ||
      sending ||
      !snapshot.conversation.writable ||
      !snapshot.conversation.current ||
      snapshot.conversation.active?.status !== TurnStatus.WAITING_AUTHORIZATION
    ) {
      return;
    }
    const activeTurnId = snapshot.conversation.active.turnId;
    const activeTurn = snapshot.turns.find(
      (turn) => turn.turnId === activeTurnId,
    );
    if (!activeTurn) {
      return;
    }
    const waitingAuthItem = activeTurn.items.find(
      (item): item is Extract<TurnItem, { kind: TurnItemKind.AUTHORIZATION }> =>
        item.kind === TurnItemKind.AUTHORIZATION &&
        item.status === TurnItemStatus.WAITING,
    );
    if (!waitingAuthItem) {
      return;
    }
    const { challenge } = waitingAuthItem.data;
    if (handledChallengesRef.current.has(challenge.challengeId)) {
      return;
    }

    const evaluation = evaluateApprovalPolicy(
      approvalMode,
      approvalRules,
      challenge,
    );
    if (evaluation.decision === ApprovalDecision.ASK) {
      return;
    }

    handledChallengesRef.current.add(challenge.challengeId);
    const baseCommand = {
      requestId: crypto.randomUUID(),
      sourceItemId: waitingAuthItem.itemId,
      expected: snapshot.conversation.current,
    };

    if (evaluation.decision === ApprovalDecision.ALLOW) {
      setApprovalNotice(`已自动授权命令：${evaluation.reason}`);
      void act(activeTurn.turnId, {
        ...baseCommand,
        kind: ActionKind.AUTHORIZE,
        challengeId: challenge.challengeId,
        scope: GrantScope.ONCE,
      });
    } else if (evaluation.decision === ApprovalDecision.DENY) {
      setApprovalNotice(`已按审批规则拒绝命令：${evaluation.reason}`);
      void act(activeTurn.turnId, {
        ...baseCommand,
        kind: ActionKind.DECLINE,
        challengeId: challenge.challengeId,
      });
    }
  }, [act, approvalMode, approvalRules, connected, sending, snapshot]);

  const submitMessage = useCallback(
    async (rawText: string, clearComposer: boolean): Promise<boolean> => {
      const trimmed = rawText.trim();
      if (
        !snapshot ||
        !trimmed ||
        sending ||
        snapshot.conversation.active ||
        !connected ||
        !snapshot.conversation.writable
      ) {
        return false;
      }
      setSending(true);
      setError('');
      try {
        await client.start(id, {
          requestId: crypto.randomUUID(),
          text: trimmed,
          references: clearComposer ? references : [],
          model: selectedModel ?? null,
          intent: TurnIntent.AUTO,
          expected: snapshot.conversation.current,
        });
        if (clearComposer) {
          setText('');
          setReferences([]);
        }
        return true;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '发送失败');
        return false;
      } finally {
        setSending(false);
      }
    },
    [client, connected, id, references, selectedModel, sending, snapshot],
  );

  const handleDictationResult = useCallback((transcript: string) => {
    const clean = transcript.trim();
    if (!clean) {
      return;
    }
    const element = textareaRef.current;
    setText((prev) => {
      if (
        element &&
        typeof element.selectionStart === 'number' &&
        typeof element.selectionEnd === 'number' &&
        element.selectionStart <= prev.length &&
        element.selectionEnd <= prev.length
      ) {
        const before = prev.slice(0, element.selectionStart);
        const after = prev.slice(element.selectionEnd);
        const needSpaceBefore = before.length > 0 && !/\s$/u.test(before);
        const needSpaceAfter = after.length > 0 && !/^\s/u.test(after);
        return `${before}${needSpaceBefore ? ' ' : ''}${clean}${needSpaceAfter ? ' ' : ''}${after}`;
      }
      if (!prev) {
        return clean;
      }
      return /\s$/u.test(prev) ? `${prev}${clean}` : `${prev} ${clean}`;
    });
    setDismissed(false);
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);
  }, []);

  const handleVoiceChatSubmit = useCallback(
    (transcript: string) => submitMessage(transcript, false),
    [submitMessage],
  );

  const voice = useVoiceInput({
    speechClient,
    isTurnActive: Boolean(active),
    latestAssistantReply,
    onDictationResult: handleDictationResult,
    onVoiceChatSubmit: handleVoiceChatSubmit,
  });

  if (query.error) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive-surface px-4 py-3 text-sm text-destructive"
        >
          {query.error.message}
        </div>
      </div>
    );
  }

  if (!snapshot || id === 'new') {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        正在打开会话…
      </div>
    );
  }

  const submit = async () => {
    await submitMessage(text, true);
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <ConversationMap
            scope={id}
            visible={snapshot.turns.length > 0 && !inspectorSelection}
            isStreaming={Boolean(active)}
            preferSystemAudio={isDesktop}
            scrollerRef={scroller}
            threadRef={thread}
          />
          <MessageScroller
            viewportRef={scroller}
            followKey={String(snapshot.seq)}
            className="flex-1"
          >
            <section
              ref={thread}
              className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-5"
              aria-label="会话记录"
            >
              {snapshot.nextBefore ? (
                <div className="flex justify-center">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const page = await client.get(
                        id,
                        undefined,
                        snapshot.nextBefore!,
                      );
                      const old = cache.getQueryData<ConversationSnapshot>(key);
                      if (old) {
                        cache.setQueryData(key, {
                          ...old,
                          turns: [...page.turns, ...old.turns],
                          nextBefore: page.nextBefore,
                        });
                      }
                    }}
                  >
                    加载更早记录
                  </Button>
                </div>
              ) : null}

              {snapshot.turns.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-surface p-8 text-center text-sm text-muted-foreground">
                  会话已就绪，在下方输入问题或代码任务即可开始。
                </div>
              ) : null}

              {snapshot.turns.map((turn) => (
                <div
                  key={turn.turnId}
                  data-turn-semantic={classifyTurnSemantic(
                    turn.status,
                    turn.items,
                  )}
                  className="flex flex-col gap-3"
                >
                  {groupTurnItems(turn.items).map((segment) => {
                    if (segment.kind === TurnRenderSegmentKind.TOOL_GROUP) {
                      return (
                        <ToolTimeline key={segment.key} items={segment.items} />
                      );
                    }
                    const { item } = segment;
                    if (item.kind === TurnItemKind.USER) {
                      return (
                        <Message key={item.itemId} role={MessageRole.USER}>
                          {item.data.references.length > 0 ? (
                            <div className="mb-1.5 flex flex-wrap gap-1.5">
                              {item.data.references.map((refPath) => {
                                const isActiveRef =
                                  inspectorSelection?.tab ===
                                    InspectorTab.FILES &&
                                  inspectorSelection.path === refPath;
                                return (
                                  <button
                                    key={refPath}
                                    type="button"
                                    data-evidence-active={
                                      isActiveRef ? 'true' : undefined
                                    }
                                    onClick={() =>
                                      openInspector({
                                        tab: InspectorTab.FILES,
                                        path: refPath,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-accent transition-colors hover:bg-surface-muted"
                                  >
                                    <FileCode2
                                      aria-hidden="true"
                                      className="h-3 w-3 shrink-0"
                                    />
                                    <span>@{refPath}</span>
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                          <p className="m-0 whitespace-pre-wrap">
                            {item.data.text}
                          </p>
                        </Message>
                      );
                    }
                    if (item.kind === TurnItemKind.ASSISTANT) {
                      if (!item.data.text) {
                        return null;
                      }
                      const hasTokens =
                        item.data.inputTokens !== null ||
                        item.data.outputTokens !== null;
                      return (
                        <Message
                          key={item.itemId}
                          role={MessageRole.ASSISTANT}
                          className="group"
                        >
                          <MarkdownContent
                            text={item.data.text}
                            className="markdown-content"
                          />
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <div className="flex items-center gap-2">
                              {item.data.truncated ? (
                                <Badge variant="warning">输出已截断</Badge>
                              ) : null}
                              {hasTokens ? (
                                <span className="font-mono tabular-nums opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                                  {item.data.inputTokens !== null
                                    ? `输入 ${item.data.inputTokens}`
                                    : ''}
                                  {item.data.inputTokens !== null &&
                                  item.data.outputTokens !== null
                                    ? ' · '
                                    : ''}
                                  {item.data.outputTokens !== null
                                    ? `输出 ${item.data.outputTokens}`
                                    : ''}{' '}
                                  tokens
                                </span>
                              ) : null}
                            </div>
                            <div className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                              <CopyReplyButton text={item.data.text} />
                            </div>
                          </div>
                        </Message>
                      );
                    }
                    if (item.kind === TurnItemKind.ERROR) {
                      return (
                        <Message
                          key={item.itemId}
                          role={MessageRole.SYSTEM}
                          className="border-destructive/30 bg-destructive-surface text-destructive"
                        >
                          <p role="alert" className="m-0 text-xs">
                            {item.data.detail}
                          </p>
                        </Message>
                      );
                    }
                    if (item.kind === TurnItemKind.LEGACY) {
                      return (
                        <Message
                          key={item.itemId}
                          role={MessageRole.ASSISTANT}
                          header={<span>历史记录</span>}
                        >
                          <p className="m-0 whitespace-pre-wrap">
                            {item.data.text}
                          </p>
                        </Message>
                      );
                    }
                    return (
                      <TurnEvidence
                        key={item.itemId}
                        snapshot={snapshot}
                        item={item}
                        activeSelection={inspectorSelection}
                        open={openInspector}
                        act={(input) => void act(turn.turnId, input)}
                      />
                    );
                  })}

                  {turn.status === TurnStatus.RUNNING ? (
                    <div
                      role="status"
                      className="inline-flex w-fit items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-xs text-muted-foreground shadow-2xs"
                    >
                      <Loader2
                        aria-hidden="true"
                        className="h-3.5 w-3.5 animate-spin text-accent"
                      />
                      <span>{describeRunningPhase(turn.items)}</span>
                    </div>
                  ) : null}
                  {turn.status === TurnStatus.INTERRUPTED ? (
                    <div className="flex items-center gap-2 text-xs text-warning">
                      <Badge variant="warning">已中断</Badge>
                      <span>运行已中断</span>
                    </div>
                  ) : null}
                  {turn.status === TurnStatus.CANCELLED ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant="secondary">已停止</Badge>
                    </div>
                  ) : null}
                </div>
              ))}
            </section>
          </MessageScroller>
        </div>

        <div
          data-composer-dropzone="true"
          data-drop-active={dragActive ? 'true' : 'false'}
          onDragEnter={(event) => {
            if (!hasDraggedReferencePath(event.dataTransfer)) {
              return;
            }
            event.preventDefault();
            setDragActive(true);
          }}
          onDragOver={(event) => {
            if (!hasDraggedReferencePath(event.dataTransfer)) {
              return;
            }
            event.preventDefault();
            if (event.dataTransfer) {
              event.dataTransfer.dropEffect = 'copy';
            }
            if (!dragActive) {
              setDragActive(true);
            }
          }}
          onDragLeave={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            ) {
              setDragActive(false);
            }
          }}
          onDrop={(event) => {
            const droppedPath = readDraggedReferencePath(event.dataTransfer);
            setDragActive(false);
            if (!droppedPath) {
              return;
            }
            event.preventDefault();
            addReferencePath(droppedPath);
          }}
          className="composer-dropzone shrink-0 border-t border-border bg-surface-subtle px-5 py-3 transition-colors"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
            {dragActive ? (
              <div
                role="status"
                className="flex items-center justify-center rounded-lg border border-dashed border-accent bg-surface px-3 py-1.5 text-xs font-medium text-accent"
              >
                松开以添加 @文件引用
              </div>
            ) : null}
            {error ? (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive-surface px-3 py-1.5 text-xs text-destructive"
              >
                {error}
              </div>
            ) : null}

            {references.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {references.map((path) => (
                  <span
                    key={path}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-xs text-foreground"
                  >
                    <span>@{path}</span>
                    <button
                      type="button"
                      aria-label={`移除引用 ${path}`}
                      className="rounded p-0.5 text-muted-foreground hover:bg-surface-muted hover:text-foreground"
                      onClick={() =>
                        setReferences(
                          references.filter((value) => value !== path),
                        )
                      }
                    >
                      <X aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            {match && !dismissed && paths.length > 0 ? (
              <div
                className="max-h-40 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-sm"
                role="listbox"
                aria-label="引用文件"
              >
                {paths.map((path, index) => (
                  <button
                    key={path}
                    type="button"
                    role="option"
                    aria-selected={index === highlight}
                    className="block w-full truncate rounded px-2.5 py-1.5 text-left font-mono text-xs text-foreground hover:bg-surface-muted aria-selected:bg-surface-muted aria-selected:font-medium"
                    onClick={() => selectPath(path)}
                  >
                    {path}
                  </button>
                ))}
              </div>
            ) : null}

            {approvalNotice ? (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground"
              >
                <span>{approvalNotice}</span>
                <button
                  type="button"
                  aria-label="关闭审批提示"
                  onClick={() => setApprovalNotice('')}
                  className="rounded p-0.5 hover:bg-surface-muted hover:text-foreground"
                >
                  <X aria-hidden="true" className="h-3 w-3" />
                </button>
              </div>
            ) : null}

            <PromptInput
              ariaLabel="消息"
              textareaRef={textareaRef}
              value={text}
              placeholder="输入问题或修改要求，输入 @ 可引用工作区文件…"
              disabled={sending || Boolean(active)}
              header={
                voice.mode !== VoiceMode.IDLE ||
                voice.phase === VoicePhase.ERROR ? (
                  <div
                    role="status"
                    aria-label="语音状态栏"
                    className="flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {voice.phase === VoicePhase.TRANSCRIBING ||
                      voice.phase === VoicePhase.LOADING_MODEL ||
                      voice.phase === VoicePhase.SENDING ? (
                        <Loader2
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0 animate-spin text-accent"
                        />
                      ) : voice.mode === VoiceMode.VOICE_CHAT ? (
                        <AudioLines
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0 text-accent"
                        />
                      ) : (
                        <Mic
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0 text-accent"
                        />
                      )}
                      <span
                        className={
                          voice.phase === VoicePhase.ERROR
                            ? 'truncate text-destructive'
                            : 'truncate text-foreground'
                        }
                      >
                        {voice.phase === VoicePhase.ERROR
                          ? voice.errorMessage
                          : voice.statusMessage}
                      </span>
                      {voice.phase === VoicePhase.LISTENING ? (
                        <>
                          <div
                            aria-hidden="true"
                            className="flex h-4 items-end gap-0.5 px-1"
                          >
                            {voice.waveLevels.map((level, index) => (
                              <span
                                key={index}
                                className="voice-wave-bar"
                                data-audio-level={String(level)}
                              />
                            ))}
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                            {formatDurationMmSs(voice.elapsedSeconds)}
                          </span>
                        </>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {voice.mode === VoiceMode.DICTATION &&
                      voice.phase === VoicePhase.LISTENING ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => void voice.finishDictation()}
                          >
                            完成
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={voice.stopVoice}
                          >
                            取消
                          </Button>
                        </>
                      ) : null}

                      {voice.mode === VoiceMode.VOICE_CHAT ? (
                        <>
                          {voice.phase === VoicePhase.SPEAKING ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void voice.interruptSpeaking()}
                            >
                              打断并说话
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-pressed={voice.mutedTts}
                            onClick={voice.toggleMuteTts}
                          >
                            {voice.mutedTts ? (
                              <>
                                <VolumeX
                                  aria-hidden="true"
                                  className="h-3.5 w-3.5"
                                />
                                已静音
                              </>
                            ) : (
                              <>
                                <Volume2
                                  aria-hidden="true"
                                  className="h-3.5 w-3.5"
                                />
                                静音朗读
                              </>
                            )}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            onClick={voice.stopVoice}
                          >
                            结束语音
                          </Button>
                        </>
                      ) : null}

                      {voice.phase === VoicePhase.ERROR ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={voice.clearError}
                        >
                          关闭
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : undefined
              }
              onChange={(nextValue) => {
                setText(nextValue);
                setDismissed(false);
                setHighlight(0);
              }}
              onKeyDown={(event) => {
                if (match && !dismissed && paths.length > 0) {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setDismissed(true);
                    return;
                  }
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    setHighlight(
                      (highlight +
                        paths.length +
                        (event.key === 'ArrowDown' ? 1 : -1)) %
                        paths.length,
                    );
                    return;
                  }
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.ctrlKey &&
                    !event.metaKey
                  ) {
                    event.preventDefault();
                    selectPath(paths[highlight] ?? paths[0]!);
                  }
                }
              }}
              onSubmit={() => void submit()}
              footer={
                <>
                  <div className="flex items-center gap-1.5">
                    <ComposerPlusMenu
                      disabled={sending || Boolean(active)}
                      onSelect={(item) => {
                        setText((prev) =>
                          applyComposerMenuAction(prev, item.action),
                        );
                        setDismissed(false);
                        setHighlight(0);
                        setTimeout(() => {
                          textareaRef.current?.focus();
                        }, 0);
                      }}
                    />
                    <ApprovalModeSelector
                      store={approvalPolicyStore}
                      executionMode={snapshot.conversation.executionMode}
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <ModelSelector
                      client={host}
                      modelStore={modelStore}
                      disabled={sending || Boolean(active)}
                    />
                    <button
                      type="button"
                      title={
                        voice.mode === VoiceMode.DICTATION
                          ? '完成听写'
                          : '语音听写'
                      }
                      aria-label="语音听写"
                      aria-pressed={voice.mode === VoiceMode.DICTATION}
                      onClick={() => void voice.toggleDictation()}
                      className={
                        voice.mode === VoiceMode.DICTATION
                          ? 'inline-flex h-8 w-8 items-center justify-center rounded-md border border-accent bg-accent text-accent-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'
                          : 'inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface-subtle text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'
                      }
                    >
                      <Mic aria-hidden="true" className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title={
                        voice.mode === VoiceMode.VOICE_CHAT
                          ? '结束语音对话'
                          : '连续语音对话'
                      }
                      aria-label="连续语音对话"
                      aria-pressed={voice.mode === VoiceMode.VOICE_CHAT}
                      onClick={() => void voice.toggleVoiceChat()}
                      className={
                        voice.mode === VoiceMode.VOICE_CHAT
                          ? 'inline-flex h-8 w-8 items-center justify-center rounded-md border border-accent bg-accent text-accent-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'
                          : 'inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface-subtle text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring'
                      }
                    >
                      <AudioLines aria-hidden="true" className="h-4 w-4" />
                    </button>
                    {active ? (
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() =>
                          void client
                            .cancel(id, active.turnId)
                            .catch((cause) => setError(String(cause)))
                        }
                      >
                        <Square aria-hidden="true" className="h-3.5 w-3.5" />
                        停止
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        disabled={
                          !connected ||
                          Boolean(active) ||
                          sending ||
                          !text.trim() ||
                          !snapshot.conversation.writable
                        }
                        onClick={() => void submit()}
                      >
                        <Send aria-hidden="true" className="h-3.5 w-3.5" />
                        发送
                      </Button>
                    )}
                  </div>
                </>
              }
            />
          </div>
        </div>
      </div>

      <Inspector
        key={id}
        host={host}
        workspace={workspace}
        loadOutput={client.validation}
        snapshot={snapshot}
        selection={inspectorSelection}
        select={onSelectInspector}
        close={closeInspector}
        approve={(patchDigest, attemptId, allowUnverified) => {
          const current = snapshot.conversation.current;
          if (!current) {
            return;
          }
          const turn = snapshot.turns.find((t) =>
            t.items.some(
              (item) =>
                item.kind === TurnItemKind.CHANGE &&
                item.data.candidateId === current.candidateId,
            ),
          );
          const change = turn?.items.find(
            (item) => item.kind === TurnItemKind.CHANGE,
          );
          if (turn && change) {
            void act(turn.turnId, {
              kind: ActionKind.APPROVE,
              sourceItemId: change.itemId,
              requestId: crypto.randomUUID(),
              expected: current,
              patchDigest,
              attemptId,
              allowUnverified,
            });
          }
        }}
      />
    </div>
  );
}
