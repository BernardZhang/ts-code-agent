import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  ActionKind,
  ExecutionMode,
  TurnIntent,
  TurnItemKind,
  TurnItemStatus,
  TurnStatus,
  type ActionInput,
  type ConversationSnapshot,
} from '../../../src/ui-contract.js';
import type { Workspace } from '../../../src/workspace-contract.js';
import { createConversationClient } from '../../api/conversation-client.js';
import { createHostClient } from '../../api/host-client.js';
import { createDesktopTransport } from '../../api/transports/desktop.js';
import { createWebTransport } from '../../api/transports/web.js';
import {
  Message,
  MessageRole,
  MessageScroller,
  TraceBlock,
  type TraceBlockStatus,
} from '../../components/ai-elements/index.js';
import { Badge, Button, Textarea } from '../../components/ui/index.js';
import { MarkdownContent } from '../../markdown-content.js';
import type { ModelPreferenceStore } from '../../stores/index.js';
import { Inspector, type Selection } from '../inspector/Inspector.js';
import { ModelSelector } from '../models/index.js';
import { ConversationMap } from './ConversationMap.js';
import { reduceConversation } from './conversation-reducer.js';
import { TurnEvidence } from './TurnEvidence.js';

const transport = window.agentDesktop
  ? createDesktopTransport(window.agentDesktop)
  : createWebTransport();
export const client = createConversationClient(transport);
export const host = createHostClient(transport);

function mapToolStatus(status: TurnItemStatus): TraceBlockStatus {
  if (status === TurnItemStatus.RUNNING || status === TurnItemStatus.WAITING) {
    return 'running';
  }
  if (status === TurnItemStatus.FAILED || status === TurnItemStatus.DECLINED) {
    return 'failed';
  }
  if (status === TurnItemStatus.SUCCEEDED) {
    return 'completed';
  }
  return 'idle';
}

export interface WebConversationPageProps {
  id: string;
  modelStore: ModelPreferenceStore;
  workspace: Workspace | null;
  inspectorSelection: Selection | null;
  onSelectInspector: (value: Selection | null) => void;
  onConnectionChange?: (connected: boolean) => void;
}

export function WebConversationPage({
  id,
  modelStore,
  workspace,
  inspectorSelection,
  onSelectInspector,
  onConnectionChange,
}: WebConversationPageProps) {
  const cache = useQueryClient();
  const selectedModel = useStore(modelStore, (state) => state.selectedModel);
  const scroller = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const composingRef = useRef(false);

  const openInspector = (value: Selection) => {
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    onSelectInspector(value);
  };
  const closeInspector = () => {
    onSelectInspector(null);
    trigger.current?.focus();
  };

  const key = ['conversation', id];
  const [text, setText] = useState(
    () => cache.getQueryData<{ text: string }>(['draft', id])?.text ?? '',
  );
  const [references, setReferences] = useState<string[]>(
    () =>
      cache.getQueryData<{ references: string[] }>(['draft', id])?.references ??
      [],
  );
  useEffect(() => {
    cache.setQueryData(['draft', id], { text, references });
  }, [cache, id, text, references]);

  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [connected, setConnected] = useState(false);
  const [generation, setGeneration] = useState(0);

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
  const match = /(?:^|\s)@([^\s]*)$/u.exec(text);
  const prefix = match?.[1];

  const suggestions = useQuery({
    queryKey: ['referencePaths', id, snapshot?.conversation.current, prefix],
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
  const selectPath = (path: string) => {
    if (references.length >= 8 && !references.includes(path)) {
      setError('最多引用 8 个文件');
      return;
    }
    setReferences([...new Set([...references, path])]);
    setText(text.replace(/@[^\s]*$/u, ''));
    setDismissed(true);
  };

  useEffect(() => {
    if (!streamId || id === 'new') {
      return;
    }
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const queryKey = ['conversation', id];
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
  }, [cache, id, streamId, generation]);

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

  const active = snapshot.conversation.active;

  const act = async (turnId: string, input: ActionInput) => {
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
  };

  const submit = async () => {
    if (!text.trim() || sending || active || !connected) {
      return;
    }
    setSending(true);
    setError('');
    try {
      await client.start(id, {
        requestId: crypto.randomUUID(),
        text: text.trim(),
        references,
        model: selectedModel ?? null,
        intent: TurnIntent.AUTO,
        expected: snapshot.conversation.current,
      });
      setText('');
      setReferences([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-subtle px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-foreground">
              {snapshot.conversation.title}
            </h1>
            <Badge
              variant={
                snapshot.conversation.executionMode === ExecutionMode.DIRECT
                  ? 'secondary'
                  : 'outline'
              }
            >
              {snapshot.conversation.executionMode === ExecutionMode.DIRECT
                ? '直写模式'
                : '审阅隔离'}
            </Badge>
            {!snapshot.conversation.writable ? (
              <Badge variant="outline">只读</Badge>
            ) : null}
          </div>
          {!connected ? <Badge variant="warning">正在重连…</Badge> : null}
        </div>

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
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
                <div key={turn.turnId} className="flex flex-col gap-3">
                  {turn.items.map((item) => {
                    if (item.kind === TurnItemKind.USER) {
                      return (
                        <Message key={item.itemId} role={MessageRole.USER}>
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
                      return (
                        <Message key={item.itemId} role={MessageRole.ASSISTANT}>
                          <MarkdownContent
                            text={item.data.text}
                            className="markdown-content"
                          />
                        </Message>
                      );
                    }
                    if (item.kind === TurnItemKind.TOOL) {
                      const details = [
                        item.data.paths.length > 0
                          ? `路径：${item.data.paths.join('、')}`
                          : null,
                        item.data.errorCode
                          ? `错误码：${item.data.errorCode}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join('\n');
                      return (
                        <TraceBlock
                          key={item.itemId}
                          title={`工具 · ${item.data.name}`}
                          status={mapToolStatus(item.status)}
                        >
                          {details || '无附加路径信息'}
                        </TraceBlock>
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
                        open={openInspector}
                        act={(input) => void act(turn.turnId, input)}
                      />
                    );
                  })}

                  {turn.status === TurnStatus.RUNNING ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant="default">运行中</Badge>
                      <span>正在处理…</span>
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
          <ConversationMap
            scope={id}
            visible={snapshot.turns.length > 0}
            scrollerRef={scroller}
            threadRef={thread}
          />
        </div>

        <div className="shrink-0 border-t border-border bg-surface-subtle px-5 py-3">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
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

            <div className="flex flex-col gap-2 rounded-lg border border-border-strong bg-surface p-2.5">
              <Textarea
                aria-label="消息"
                value={text}
                placeholder="输入问题或修改要求，输入 @ 可引用工作区文件…"
                rows={3}
                className="min-h-16 resize-y border-0 bg-transparent p-1 focus-visible:outline-none"
                onChange={(event) => {
                  setText(event.target.value);
                  setDismissed(false);
                  setHighlight(0);
                }}
                onCompositionStart={() => {
                  composingRef.current = true;
                }}
                onCompositionEnd={() => {
                  composingRef.current = false;
                }}
                disabled={sending || Boolean(active)}
                onKeyDown={(event) => {
                  if (composingRef.current || event.nativeEvent.isComposing) {
                    return;
                  }
                  if (match && !dismissed && paths.length) {
                    if (event.key === 'Escape') {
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
                      !event.ctrlKey &&
                      !event.metaKey
                    ) {
                      event.preventDefault();
                      selectPath(paths[highlight] ?? paths[0]!);
                      return;
                    }
                  }
                  if (
                    event.key === 'Enter' &&
                    (event.ctrlKey || event.metaKey)
                  ) {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                <div className="flex items-center gap-2">
                  <ModelSelector
                    client={host}
                    modelStore={modelStore}
                    disabled={sending || Boolean(active)}
                  />
                  <span className="text-[11px] text-muted-foreground">
                    Cmd/Ctrl + Enter 发送
                  </span>
                </div>
                <div className="flex items-center gap-2">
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
              </div>
            </div>
          </div>
        </div>
      </div>

      {inspectorSelection ? (
        <Inspector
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
      ) : null}
    </div>
  );
}
