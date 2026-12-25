import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  MessageSquarePlus,
  PanelLeft,
  Pencil,
  Plus,
  Send,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useStore } from 'zustand';
import {
  ExecutionMode,
  TurnIntent,
  TurnStatus,
} from '../../src/ui-contract.js';
import type { ProjectSummary } from '../../src/workspace-contract.js';
import { PromptInput } from '../components/ai-elements/index.js';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Select,
} from '../components/ui/index.js';
import {
  WebConversationPage,
  client,
  host,
} from '../features/conversation/WebConversationPage.js';
import {
  InspectorTab,
  type Selection,
} from '../features/inspector/Inspector.js';
import { ModelSelector } from '../features/models/index.js';
import { ProjectDialog } from '../features/projects/ProjectDialog.js';
import { cn } from '../lib/utils.js';
import { createModelPreferenceStore } from '../stores/index.js';

const ROOT_GROUP_KEY = '__root__';

export function ConversationWorkbench() {
  const cache = useQueryClient();
  const modelStore = useMemo(() => createModelPreferenceStore(), []);
  const selectedModel = useStore(modelStore, (state) => state.selectedModel);

  const [id, setId] = useState(
    () =>
      new URLSearchParams(location.search).get('conversation') ??
      (window.agentDesktop
        ? sessionStorage.getItem('active-conversation')
        : null) ??
      '',
  );
  const [projectId, setProjectId] = useState<string | null>(null);
  const [mode, setMode] = useState<ExecutionMode>(
    ExecutionMode.ISOLATED_REVIEW,
  );
  const [showSidebar, setShowSidebar] = useState(
    () => window.innerWidth >= 800,
  );
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [inspectorSelection, setInspectorSelection] =
    useState<Selection | null>(null);
  const [streamConnected, setStreamConnected] = useState(true);
  const [editing, setEditing] = useState<ProjectSummary | null>(null);
  const [dialog, setDialog] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const narrow = window.matchMedia('(width < 800px)');
    const collapse = () => {
      if (narrow.matches) {
        setShowSidebar(false);
      }
    };
    narrow.addEventListener('change', collapse);
    return () => narrow.removeEventListener('change', collapse);
  }, []);

  const projects = useQuery({
    queryKey: ['projects'],
    queryFn: () => host.listProjects(),
  });
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: () => host.getOverview(),
  });
  const list = useQuery({
    queryKey: ['conversation-list'],
    queryFn: client.list,
  });
  const settings = useQuery({
    queryKey: ['projectExecution', projectId],
    enabled: Boolean(projectId),
    queryFn: () => host.getProjectExecution(projectId!),
  });

  const groups = projects.data ?? [];
  const current = list.data?.conversations.find((c) => c.conversationId === id);
  const workspace = overview.data?.workspace ?? null;
  const activeProject =
    groups.find((p) => p.id === (current?.projectId ?? projectId)) ?? null;
  const activeWorkspace = activeProject?.workspace ?? workspace;
  const effectiveMode =
    current?.executionMode ??
    (projectId ? mode : ExecutionMode.ISOLATED_REVIEW);
  const listReady = Boolean(list.data);

  useEffect(() => {
    if (!listReady) {
      return;
    }
    const stop = client.subscribeList(
      () => void cache.invalidateQueries({ queryKey: ['conversation-list'] }),
      () => void cache.invalidateQueries({ queryKey: ['conversation-list'] }),
    );
    return stop;
  }, [cache, listReady]);

  useEffect(() => {
    setMode(settings.data?.executionMode ?? ExecutionMode.ISOLATED_REVIEW);
  }, [settings.data?.executionMode, projectId]);

  function toggleGroup(groupKey: string) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  }

  function navigate(next: string, project: string | null) {
    setId(next);
    setProjectId(project);
    setInspectorSelection(null);
    setError('');
    setText('');
    if (window.innerWidth < 800) {
      setShowSidebar(false);
    }
    if (window.agentDesktop) {
      sessionStorage.setItem('active-conversation', next);
    }
    if (!window.agentDesktop) {
      history.replaceState(null, '', next ? '?conversation=' + next : '/');
    }
  }

  async function create() {
    const identity = projectId
      ? settings.data?.workspaceIdentity
      : overview.data?.workspaceIdentity;
    if (!identity) {
      setError('请先选择工作区');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const result = await client.create({
        conversationId: crypto.randomUUID(),
        projectId,
        executionMode: projectId ? mode : ExecutionMode.ISOLATED_REVIEW,
        configRevision: settings.data?.configRevision ?? 0,
        workspaceIdentity: identity,
      });
      if (text.trim()) {
        await client.start(result.conversationId, {
          requestId: crypto.randomUUID(),
          text: text.trim(),
          references: [],
          model: selectedModel ?? null,
          intent: TurnIntent.AUTO,
          expected: null,
        });
      }
      navigate(result.conversationId, projectId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法创建会话');
    } finally {
      setCreating(false);
    }
  }

  function toggleInspectorTab(tab: InspectorTab) {
    setInspectorSelection((prev) => (prev?.tab === tab ? null : { tab }));
  }

  const renderGroup = (project: ProjectSummary | null) => {
    const key = project?.id ?? null;
    const groupKey = key ?? ROOT_GROUP_KEY;
    const collapsed = collapsedGroups.has(groupKey);
    const items =
      list.data?.conversations.filter((c) => c.projectId === key) ?? [];

    return (
      <section key={groupKey} className="space-y-1">
        <div className="flex items-center justify-between gap-1 rounded-md px-1 py-1 hover:bg-surface-subtle">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-foreground"
            onClick={() => toggleGroup(groupKey)}
          >
            {collapsed ? (
              <ChevronRight
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
              />
            ) : (
              <ChevronDown
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
              />
            )}
            <Folder
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 text-accent"
            />
            <span className="truncate">{project?.name ?? '默认工作区'}</span>
          </button>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5"
              aria-label={`在${project?.name ?? '默认工作区'}新建会话`}
              onClick={() => navigate('', key)}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            </Button>
            {project ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5"
                aria-label={`编辑项目 ${project.name}`}
                onClick={() => {
                  setEditing(project);
                  setDialog(true);
                }}
              >
                <Pencil aria-hidden="true" className="h-3 w-3" />
              </Button>
            ) : null}
          </div>
        </div>
        {!collapsed ? (
          <div className="space-y-0.5 pl-4">
            {items.length === 0 ? (
              <p className="px-2 py-1 text-[11px] text-muted-foreground">
                暂无会话
              </p>
            ) : (
              items.map((c) => {
                const isActive = id === c.conversationId;
                return (
                  <button
                    key={c.conversationId}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => navigate(c.conversationId, key)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
                      isActive
                        ? 'bg-surface-muted font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
                    )}
                  >
                    <span className="truncate">{c.title}</span>
                    {c.active ? (
                      <Badge
                        variant={
                          c.active.status === TurnStatus.WAITING_AUTHORIZATION
                            ? 'warning'
                            : 'default'
                        }
                      >
                        {c.active.status === TurnStatus.WAITING_AUTHORIZATION
                          ? '待授权'
                          : '运行中'}
                      </Badge>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        ) : null}
      </section>
    );
  };

  const orphanedConversations =
    list.data?.conversations.filter(
      (c) => c.projectId && !groups.some((p) => p.id === c.projectId),
    ) ?? [];

  const connectionBadge =
    overview.isError || list.isError
      ? { label: '连接异常', variant: 'destructive' as const }
      : id && !streamConnected
        ? { label: '重连中', variant: 'warning' as const }
        : { label: '已连接', variant: 'success' as const };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="rounded bg-primary px-2 py-0.5 font-mono text-xs font-semibold text-primary-foreground">
            ts-code-agent
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {activeWorkspace?.path ?? '尚未选择工作区'}
          </span>
          <Badge
            variant={
              effectiveMode === ExecutionMode.DIRECT ? 'secondary' : 'outline'
            }
          >
            {effectiveMode === ExecutionMode.DIRECT ? '直写模式' : '审阅隔离'}
          </Badge>
          {window.agentDesktop ? (
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                await host.selectWorkspace();
                await Promise.all([
                  cache.invalidateQueries({ queryKey: ['overview'] }),
                  cache.invalidateQueries({ queryKey: ['projects'] }),
                ]);
              }}
            >
              <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" />
              切换目录
            </Button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            role="group"
            aria-label="面板展示切换"
            className="flex items-center gap-1"
          >
            <Button
              size="sm"
              variant={showSidebar ? 'secondary' : 'ghost'}
              aria-pressed={showSidebar}
              onClick={() => setShowSidebar((prev) => !prev)}
            >
              <PanelLeft aria-hidden="true" className="h-3.5 w-3.5" />
              项目栏
            </Button>
            <Button
              size="sm"
              variant={
                inspectorSelection?.tab === InspectorTab.FILES
                  ? 'secondary'
                  : 'ghost'
              }
              aria-pressed={inspectorSelection?.tab === InspectorTab.FILES}
              disabled={!id}
              onClick={() => toggleInspectorTab(InspectorTab.FILES)}
            >
              <FolderTree aria-hidden="true" className="h-3.5 w-3.5" />
              文件
            </Button>
            <Button
              size="sm"
              variant={
                inspectorSelection?.tab === InspectorTab.DIFF
                  ? 'secondary'
                  : 'ghost'
              }
              aria-pressed={inspectorSelection?.tab === InspectorTab.DIFF}
              disabled={!id}
              onClick={() => toggleInspectorTab(InspectorTab.DIFF)}
            >
              <ClipboardCheck aria-hidden="true" className="h-3.5 w-3.5" />
              变更与审阅
            </Button>
          </div>
          <Badge variant={connectionBadge.variant}>
            {connectionBadge.label}
          </Badge>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {showSidebar ? (
          <aside
            aria-label="项目与会话导航"
            className="workbench-sidebar flex h-full w-68 shrink-0 flex-col gap-3 overflow-y-auto border-r border-border bg-surface p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                工作区与会话
              </span>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => navigate('', null)}
                  aria-label="新建会话"
                >
                  <MessageSquarePlus
                    aria-hidden="true"
                    className="h-3.5 w-3.5"
                  />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setEditing(null);
                    setDialog(true);
                  }}
                  aria-label="添加项目"
                >
                  <FolderPlus aria-hidden="true" className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            {renderGroup(null)}
            {groups.map(renderGroup)}

            {orphanedConversations.length > 0 ? (
              <section className="space-y-1 border-t border-border pt-2">
                <span className="px-2 text-[11px] font-medium text-muted-foreground">
                  已移除项目
                </span>
                {orphanedConversations.map((c) => (
                  <button
                    key={c.conversationId}
                    type="button"
                    onClick={() => navigate(c.conversationId, c.projectId)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
                      id === c.conversationId
                        ? 'bg-surface-muted font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
                    )}
                  >
                    <span className="truncate">{c.title}</span>
                    <Badge variant="outline">只读</Badge>
                  </button>
                ))}
              </section>
            ) : null}
          </aside>
        ) : null}

        {id ? (
          <WebConversationPage
            key={id}
            id={id}
            modelStore={modelStore}
            workspace={activeWorkspace}
            inspectorSelection={inspectorSelection}
            onSelectInspector={setInspectorSelection}
            onConnectionChange={setStreamConnected}
          />
        ) : (
          <main className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center overflow-y-auto p-6">
            <Card className="w-full max-w-2xl">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      {activeProject?.name ?? '默认工作区'}
                    </CardTitle>
                    <CardDescription className="mt-1 font-mono text-xs">
                      {activeWorkspace?.path ?? '尚未选择工作区'}
                    </CardDescription>
                  </div>
                  <Select
                    aria-label="执行模式"
                    disabled={!projectId}
                    value={projectId ? mode : ExecutionMode.ISOLATED_REVIEW}
                    onValueChange={(value) =>
                      setMode(
                        value === ExecutionMode.DIRECT
                          ? ExecutionMode.DIRECT
                          : ExecutionMode.ISOLATED_REVIEW,
                      )
                    }
                    options={[
                      {
                        value: ExecutionMode.ISOLATED_REVIEW,
                        label: '审阅隔离',
                      },
                      {
                        value: ExecutionMode.DIRECT,
                        label: '直写模式',
                      },
                    ]}
                    className="h-8 w-32 text-xs"
                  />
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <PromptInput
                  ariaLabel="消息"
                  value={text}
                  onChange={setText}
                  onSubmit={() => void create()}
                  disabled={creating || Boolean(projectId && !settings.data)}
                  placeholder="描述要完成的任务或问题…"
                  footer={
                    <>
                      <div className="flex items-center gap-2">
                        <ModelSelector
                          client={host}
                          modelStore={modelStore}
                          disabled={creating}
                        />
                        <span className="text-[11px] text-muted-foreground">
                          Cmd/Ctrl + Enter 发送
                        </span>
                      </div>
                      <Button
                        size="sm"
                        disabled={
                          creating ||
                          !text.trim() ||
                          Boolean(projectId && !settings.data)
                        }
                        onClick={() => void create()}
                      >
                        <Send aria-hidden="true" className="h-3.5 w-3.5" />
                        发送
                      </Button>
                    </>
                  }
                />
                {error || list.error || overview.error ? (
                  <p
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive-surface px-3 py-2 text-xs text-destructive"
                  >
                    {error || list.error?.message || overview.error?.message}
                  </p>
                ) : null}
              </CardContent>
            </Card>
          </main>
        )}
      </div>

      <ProjectDialog
        open={dialog}
        onOpenChange={(open) => {
          setDialog(open);
          if (!open) {
            setEditing(null);
          }
        }}
        client={host}
        workspace={workspace}
        isDesktop={Boolean(window.agentDesktop)}
        editingProject={editing}
        onCreated={(project) => navigate('', project.id)}
      />
    </div>
  );
}
