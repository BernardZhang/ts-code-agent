import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  PanelRight,
  MessageSquarePlus,
  Moon,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  Send,
  Sparkles,
  Sun,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import {
  ExecutionMode,
  TurnIntent,
  TurnStatus,
} from '../../src/ui-contract.js';
import type { ProjectSummary } from '../../src/workspace-contract.js';
import { queryKeys } from '../api/query-keys.js';
import { PromptInput } from '../components/ai-elements/index.js';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Collapsible,
  ResizeDirection,
  ResizeHandle,
  Select,
} from '../components/ui/index.js';
import { WebConversationPage } from '../features/conversation/WebConversationPage.js';
import {
  InspectorTab,
  type Selection,
} from '../features/inspector/Inspector.js';
import { ModelSelector } from '../features/models/index.js';
import { ProjectDialog } from '../features/projects/ProjectDialog.js';
import {
  getSidebarWidthClass,
  readSidebarWidth,
  saveSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
} from '../lib/pane-widths.js';
import { applyTheme, readInitialTheme, ThemeMode } from '../lib/theme.js';
import { cn } from '../lib/utils.js';
import { CommandPalette } from './CommandPalette.js';
import { deriveWorkbenchAmbientState } from './workbench-ambient.js';
import { useWorkbenchServices } from './WorkbenchProvider.js';

const ROOT_GROUP_KEY = '__root__';

const WEB_WORKSPACE_START_COMMAND =
  'AGENT_UI_WORKSPACE=/path/to/repo pnpm agent-ui:web';

const STARTER_PROMPTS = [
  '梳理当前仓库的目录结构与核心入口',
  '检查最近改动中可能遗漏的边界条件或类型问题',
  '为关键模块补充高价值单元测试',
  '审查当前实现并给出可落地的重构建议',
] as const;

function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) {
    return '刚刚';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m`;
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return `${diffHour}h`;
  }
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) {
    return `${diffDay}d`;
  }
  return new Date(timestampMs).toLocaleDateString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
  });
}

export function ConversationWorkbench() {
  const {
    host,
    conversationClient: client,
    modelStore,
    isDesktop,
  } = useWorkbenchServices();
  const cache = useQueryClient();
  const selectedModel = useStore(modelStore, (state) => state.selectedModel);

  const [id, setId] = useState(
    () =>
      new URLSearchParams(location.search).get('conversation') ??
      (isDesktop ? sessionStorage.getItem('active-conversation') : null) ??
      '',
  );
  const [projectId, setProjectId] = useState<string | null>(null);
  const [mode, setMode] = useState<ExecutionMode>(
    ExecutionMode.ISOLATED_REVIEW,
  );
  const [showSidebar, setShowSidebar] = useState(
    () => window.innerWidth >= 800,
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
    readSidebarWidth(),
  );
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [inspectorSelection, setInspectorSelection] =
    useState<Selection | null>(null);
  const lastSelection = useRef<Selection>({ tab: InspectorTab.FILES });
  const [streamConnected, setStreamConnected] = useState(true);
  const [activeTurnStatus, setActiveTurnStatus] = useState<TurnStatus | null>(
    null,
  );
  const [conversationMeta, setConversationMeta] = useState<{
    id: string;
    title: string;
    writable: boolean;
  } | null>(null);
  const [editing, setEditing] = useState<ProjectSummary | null>(null);
  const [dialog, setDialog] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => readInitialTheme());
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (key === 'b') {
        event.preventDefault();
        setShowSidebar((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
    queryKey: queryKeys.projects(),
    queryFn: () => host.listProjects(),
  });
  const overview = useQuery({
    queryKey: queryKeys.overview(),
    queryFn: () => host.getOverview(),
  });
  const list = useQuery({
    queryKey: queryKeys.conversations(),
    queryFn: client.list,
  });
  const settings = useQuery({
    queryKey: projectId
      ? queryKeys.projectExecution(projectId)
      : (['projectExecution', null] as const),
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
      () =>
        void cache.invalidateQueries({ queryKey: queryKeys.conversations() }),
      () =>
        void cache.invalidateQueries({ queryKey: queryKeys.conversations() }),
    );
    return stop;
  }, [cache, client, listReady]);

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
    setActiveTurnStatus(null);
    lastSelection.current = { tab: InspectorTab.FILES };
    setInspectorSelection(null);
    setError('');
    setText('');
    if (window.innerWidth < 800) {
      setShowSidebar(false);
    }
    if (isDesktop) {
      sessionStorage.setItem('active-conversation', next);
    } else {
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

  function selectInspector(selection: Selection | null) {
    if (selection) {
      lastSelection.current = selection;
    }
    setInspectorSelection(selection);
  }

  const renderGroup = (project: ProjectSummary | null) => {
    const key = project?.id ?? null;
    const groupKey = key ?? ROOT_GROUP_KEY;
    const collapsed = collapsedGroups.has(groupKey);
    const items =
      list.data?.conversations.filter((c) => c.projectId === key) ?? [];

    return (
      <section key={groupKey} className="space-y-1">
        <div className="group flex items-center justify-between gap-1 rounded-md px-1 py-1 hover:bg-surface-subtle">
          <button
            type="button"
            aria-expanded={!collapsed}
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
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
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
        <Collapsible open={!collapsed}>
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
                    <span className="flex min-w-0 items-center gap-1.5">
                      {c.active ? (
                        <span
                          aria-label={
                            c.active.status === TurnStatus.WAITING_AUTHORIZATION
                              ? '待授权'
                              : '运行中'
                          }
                          className={cn(
                            'h-2 w-2 shrink-0 rounded-full',
                            c.active.status === TurnStatus.WAITING_AUTHORIZATION
                              ? 'bg-warning'
                              : 'animate-pulse bg-accent',
                          )}
                        />
                      ) : null}
                      <span className="truncate">{c.title}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                      {c.active
                        ? c.active.status === TurnStatus.WAITING_AUTHORIZATION
                          ? '待授权'
                          : '运行中'
                        : formatRelativeTime(c.updatedAt)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </Collapsible>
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

  const ambientState = deriveWorkbenchAmbientState({
    hasConnectionError: overview.isError || list.isError,
    hasActiveConversation: Boolean(id),
    streamConnected,
    activeTurnStatus: id ? activeTurnStatus : null,
  });

  const handleMetaChange = useCallback(
    (meta: { title: string; writable: boolean }) => {
      setConversationMeta((prev) =>
        prev &&
        prev.id === id &&
        prev.title === meta.title &&
        prev.writable === meta.writable
          ? prev
          : { id, title: meta.title, writable: meta.writable },
      );
    },
    [id],
  );

  const activeTitle =
    (conversationMeta?.id === id ? conversationMeta.title : null) ??
    current?.title ??
    null;
  const activeWritable =
    conversationMeta?.id === id
      ? conversationMeta.writable
      : (current?.writable ?? true);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <header className="relative flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            size="icon"
            variant="ghost"
            aria-label={showSidebar ? '收起项目栏' : '展开项目栏'}
            aria-pressed={showSidebar}
            onClick={() => setShowSidebar(!showSidebar)}
          >
            <PanelLeft />
          </Button>
          <span className="shrink-0 rounded bg-primary px-2 py-0.5 font-mono text-xs font-semibold text-primary-foreground">
            ts-code-agent
          </span>
          {id && activeTitle ? (
            <>
              <span
                title={activeWorkspace?.path ?? undefined}
                className="hidden max-w-44 truncate text-xs text-muted-foreground sm:inline"
              >
                {activeProject?.name ?? activeWorkspace?.path ?? '默认工作区'}
              </span>
              <span
                aria-hidden="true"
                className="hidden text-xs text-border-strong sm:inline"
              >
                /
              </span>
              <h1 className="m-0 truncate text-sm font-semibold text-foreground">
                {activeTitle}
              </h1>
            </>
          ) : (
            <span className="truncate text-xs text-muted-foreground">
              {activeWorkspace?.path ?? '尚未选择工作区'}
            </span>
          )}
          <Badge
            variant={
              effectiveMode === ExecutionMode.DIRECT ? 'secondary' : 'outline'
            }
          >
            {effectiveMode === ExecutionMode.DIRECT ? '直写模式' : '审阅隔离'}
          </Badge>
          {id && !activeWritable ? <Badge variant="outline">只读</Badge> : null}
          {isDesktop ? (
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                await host.selectWorkspace();
                await Promise.all([
                  cache.invalidateQueries({ queryKey: queryKeys.overview() }),
                  cache.invalidateQueries({ queryKey: queryKeys.projects() }),
                ]);
              }}
            >
              <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" />
              切换目录
            </Button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            aria-label="打开快捷命令面板"
            onClick={() => setPaletteOpen(true)}
            className="hidden gap-1.5 text-muted-foreground md:inline-flex"
          >
            <Search aria-hidden="true" className="h-3.5 w-3.5" />
            <span>快捷跳转</span>
            <kbd className="rounded bg-surface-muted px-1 font-mono text-[10px] text-foreground">
              ⌘K
            </kbd>
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={
              theme === ThemeMode.DARK ? '切换浅色主题' : '切换深色主题'
            }
            aria-pressed={theme === ThemeMode.DARK}
            onClick={() =>
              setTheme((prev) =>
                prev === ThemeMode.DARK ? ThemeMode.LIGHT : ThemeMode.DARK,
              )
            }
          >
            {theme === ThemeMode.DARK ? (
              <Sun aria-hidden="true" className="h-3.5 w-3.5" />
            ) : (
              <Moon aria-hidden="true" className="h-3.5 w-3.5" />
            )}
          </Button>
          <Badge variant={connectionBadge.variant}>
            {connectionBadge.label}
          </Badge>
          <Button
            size="icon"
            variant="ghost"
            aria-label={inspectorSelection ? '收起右侧面板' : '展开右侧面板'}
            aria-pressed={Boolean(inspectorSelection)}
            disabled={!id}
            onClick={() =>
              selectInspector(inspectorSelection ? null : lastSelection.current)
            }
          >
            <PanelRight />
          </Button>
        </div>
        <div
          aria-hidden="true"
          data-ambient-state={ambientState}
          className="workbench-ambient-ribbon"
        />
      </header>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {showSidebar ? (
          <>
            <aside
              aria-label="项目与会话导航"
              className={cn(
                'workbench-sidebar flex h-full shrink-0 flex-col gap-3 overflow-y-auto bg-surface p-3',
                getSidebarWidthClass(sidebarWidth),
              )}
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
            <ResizeHandle
              label="调整项目栏宽度"
              value={sidebarWidth}
              min={SIDEBAR_WIDTH_MIN}
              max={SIDEBAR_WIDTH_MAX}
              step={SIDEBAR_WIDTH_STEP}
              defaultValue={SIDEBAR_WIDTH_DEFAULT}
              direction={ResizeDirection.RIGHT}
              onChange={setSidebarWidth}
              onCommit={saveSidebarWidth}
              className="hidden md:flex"
            />
          </>
        ) : null}

        {id ? (
          <WebConversationPage
            key={id}
            id={id}
            workspace={activeWorkspace}
            inspectorSelection={inspectorSelection}
            onSelectInspector={selectInspector}
            onConnectionChange={setStreamConnected}
            onMetaChange={handleMetaChange}
            onActiveTurnStatusChange={setActiveTurnStatus}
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
                {!isDesktop &&
                !activeWorkspace &&
                !overview.isPending &&
                !overview.isError ? (
                  <div
                    role="status"
                    className="space-y-1.5 rounded-lg border border-warning/40 bg-warning-surface px-3 py-2.5 text-xs text-foreground"
                  >
                    <p className="m-0 font-medium text-warning">
                      Web 端尚未授权默认工作区
                    </p>
                    <p className="m-0 text-muted-foreground">
                      Web 端通过本机 Host
                      在显式授权的目录内读写文件。请在终端通过环境变量指定项目路径后重启：
                    </p>
                    <pre className="m-0 overflow-x-auto rounded border border-border bg-surface px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                      <code>{WEB_WORKSPACE_START_COMMAND}</code>
                    </pre>
                  </div>
                ) : null}
                <p className="m-0 rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs text-muted-foreground">
                  {effectiveMode === ExecutionMode.DIRECT
                    ? '直写模式：修改将直接写入工作区，并支持一键撤销本轮与自动验证。'
                    : '审阅隔离：变更先在隔离候选区生成，你可以在审阅 Diff 并完成验证后再批准落盘。'}
                </p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {STARTER_PROMPTS.map((starter) => (
                    <button
                      key={starter}
                      type="button"
                      disabled={creating || !activeWorkspace}
                      onClick={() => setText(starter)}
                      className="flex items-center gap-2 rounded-lg border border-border bg-surface-subtle px-3 py-2 text-left text-xs text-foreground transition-colors hover:border-border-strong hover:bg-surface-muted disabled:opacity-50"
                    >
                      <Sparkles
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 text-accent"
                      />
                      <span className="truncate">{starter}</span>
                    </button>
                  ))}
                </div>
                <PromptInput
                  ariaLabel="消息"
                  value={text}
                  onChange={setText}
                  onSubmit={() => void create()}
                  disabled={
                    creating ||
                    !activeWorkspace ||
                    Boolean(projectId && !settings.data)
                  }
                  placeholder={
                    activeWorkspace
                      ? '描述要完成的任务或问题…'
                      : '请先配置工作区后再发起会话…'
                  }
                  footer={
                    <>
                      <div className="flex items-center gap-2">
                        <ModelSelector
                          client={host}
                          modelStore={modelStore}
                          disabled={creating}
                        />
                        <span className="text-[11px] text-muted-foreground">
                          Enter 发送 · Shift+Enter 换行
                        </span>
                      </div>
                      <Button
                        size="sm"
                        disabled={
                          creating ||
                          !activeWorkspace ||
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
        isDesktop={isDesktop}
        editingProject={editing}
        onCreated={(project) => navigate('', project.id)}
      />

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        theme={theme}
        conversations={(list.data?.conversations ?? []).map((c) => ({
          conversationId: c.conversationId,
          projectId: c.projectId,
          projectName:
            groups.find((p) => p.id === c.projectId)?.name ?? '默认工作区',
          title: c.title,
        }))}
        onNewConversation={() => navigate('', projectId)}
        onSelectConversation={(convId, convProjectId) =>
          navigate(convId, convProjectId)
        }
        onToggleSidebar={() => setShowSidebar((prev) => !prev)}
        onToggleTheme={() =>
          setTheme((prev) =>
            prev === ThemeMode.DARK ? ThemeMode.LIGHT : ThemeMode.DARK,
          )
        }
      />
    </div>
  );
}
