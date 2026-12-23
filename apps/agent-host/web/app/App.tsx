import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ClipboardCheck,
  FolderOpen,
  FolderTree,
  PanelLeft,
} from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
import { ExecutionMode } from '../../src/ui-contract.js';
import type { ProjectSummary } from '../../src/workspace-contract.js';
import { queryKeys } from '../api/index.js';
import { Badge, Button } from '../components/ui/index.js';
import {
  ConnectionStatus,
  useActivityStatus,
} from '../features/activity/index.js';
import { ConversationPanel } from '../features/conversation/index.js';
import { ExplorerPanel } from '../features/explorer/index.js';
import {
  ProjectDialog,
  ProjectSidebar,
  useProjectsQuery,
} from '../features/projects/index.js';
import { ReviewPanel } from '../features/review/index.js';
import {
  useOverviewQuery,
  useTaskDetailQuery,
} from '../features/tasks/index.js';
import { ScopeKind, scopeKey } from '../stores/index.js';
import { useWorkbench } from './AppProviders.js';
import { WorkbenchLayout } from './WorkbenchLayout.js';

const CONNECTION_BADGE: Record<
  ConnectionStatus,
  { label: string; variant: 'success' | 'warning' | 'secondary' }
> = {
  [ConnectionStatus.CONNECTED]: { label: '已连接', variant: 'success' },
  [ConnectionStatus.CONNECTING]: { label: '连接中', variant: 'secondary' },
  [ConnectionStatus.RECONNECTING]: { label: '重连中', variant: 'warning' },
};

export function App() {
  const {
    client,
    taskCache,
    navigationStore,
    conversationStore,
    modelStore,
    isDesktop,
  } = useWorkbench();
  const queryClient = useQueryClient();

  const location = useStore(navigationStore, (state) => state.location);
  const openDraft = useStore(navigationStore, (state) => state.openDraft);
  const { connectionStatus, restarted } = useActivityStatus();

  const [showSidebar, setShowSidebar] = useState(true);
  const [showExplorer, setShowExplorer] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectSummary | null>(
    null,
  );

  const overviewQuery = useOverviewQuery(client);
  const projectsQuery = useProjectsQuery(client);
  const activeTaskId =
    location.kind === ScopeKind.TASK ? location.taskId : null;
  const taskDetailQuery = useTaskDetailQuery(client, taskCache, activeTaskId);

  const overview = overviewQuery.data;
  const projects = projectsQuery.data ?? [];
  const activeProject = location.projectId
    ? (projects.find((item) => item.id === location.projectId) ?? null)
    : null;
  const projectExecutionQuery = useQuery({
    queryKey: activeProject
      ? queryKeys.projectExecution(activeProject.id)
      : ['projectExecution', 'none'],
    enabled: Boolean(activeProject?.id),
    queryFn: ({ signal }) =>
      client.getProjectExecution(activeProject!.id, signal),
  });
  const effectiveMode =
    taskDetailQuery.data?.executionMode ??
    projectExecutionQuery.data?.executionMode ??
    null;
  const activeWorkspace =
    taskDetailQuery.data?.workspace ??
    activeProject?.workspace ??
    overview?.workspace ??
    null;
  const canStart = Boolean(overview?.canStart || activeProject);

  const conn = CONNECTION_BADGE[connectionStatus];

  async function handleSelectWorkspace() {
    const selected = await client.selectWorkspace();
    if (selected) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects() }),
      ]);
    }
  }

  return (
    <>
      <WorkbenchLayout
        header={
          <>
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="rounded bg-primary px-2 py-0.5 font-mono text-xs font-semibold text-primary-foreground">
                ts-code-agent
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {activeWorkspace?.path ?? '尚未选择工作区'}
              </span>
              {effectiveMode ? (
                <Badge
                  variant={
                    effectiveMode === ExecutionMode.DIRECT
                      ? 'secondary'
                      : 'outline'
                  }
                >
                  {effectiveMode === ExecutionMode.DIRECT
                    ? '直写模式'
                    : '审阅隔离'}
                </Badge>
              ) : null}
              {isDesktop ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleSelectWorkspace()}
                >
                  <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" />
                  切换目录
                </Button>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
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
                  variant={showExplorer ? 'secondary' : 'ghost'}
                  aria-pressed={showExplorer}
                  onClick={() => setShowExplorer((prev) => !prev)}
                >
                  <FolderTree aria-hidden="true" className="h-3.5 w-3.5" />
                  文件与差异
                </Button>
                <Button
                  size="sm"
                  variant={showReview ? 'secondary' : 'ghost'}
                  aria-pressed={showReview}
                  disabled={!taskDetailQuery.data}
                  onClick={() => setShowReview((prev) => !prev)}
                >
                  <ClipboardCheck aria-hidden="true" className="h-3.5 w-3.5" />
                  {taskDetailQuery.data?.executionMode === ExecutionMode.DIRECT
                    ? '直写与验证'
                    : '审阅与交付'}
                </Button>
              </div>
              <Badge variant={conn.variant}>{conn.label}</Badge>
              {restarted ? <Badge variant="warning">Host 已重启</Badge> : null}
            </div>
          </>
        }
        leftPane={
          showSidebar ? (
            <ProjectSidebar
              client={client}
              navigationStore={navigationStore}
              conversationStore={conversationStore}
              onRequestCreateProject={() => {
                setEditingProject(null);
                setProjectDialogOpen(true);
              }}
              onRequestEditProject={(project) => {
                setEditingProject(project);
                setProjectDialogOpen(true);
              }}
            />
          ) : null
        }
        centerPane={
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {overviewQuery.isError ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 border-b border-destructive/30 bg-destructive-surface px-4 py-2 text-xs text-destructive"
              >
                <span>
                  无法连接 Host 或会话鉴权已失效，请重新打开登录链接或重试。
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void overviewQuery.refetch()}
                >
                  重试连接
                </Button>
              </div>
            ) : !canStart && !overviewQuery.isLoading ? (
              <div
                role="status"
                className="flex items-center justify-between gap-2 border-b border-warning/30 bg-warning-surface px-4 py-2 text-xs text-warning"
              >
                <span>
                  当前未配置可执行工作目录，请先在顶部切换目录或新建/选择一个项目。
                </span>
              </div>
            ) : null}
            <ConversationPanel
              client={client}
              taskCache={taskCache}
              navigationStore={navigationStore}
              conversationStore={conversationStore}
              modelStore={modelStore}
              taskDetail={taskDetailQuery.data ?? null}
              canStart={canStart}
              onOpenExplorer={() => setShowExplorer(true)}
              onOpenReview={() => setShowReview(true)}
            />
          </div>
        }
        explorerPane={
          showExplorer ? (
            <ExplorerPanel
              client={client}
              workspace={activeWorkspace}
              projectId={location.projectId}
              taskId={activeTaskId}
              candidateId={taskDetailQuery.data?.snapshot.candidateId ?? null}
              selectedFile={selectedFile}
              onSelectFile={setSelectedFile}
            />
          ) : null
        }
        reviewPane={
          showReview && taskDetailQuery.data ? (
            <ReviewPanel
              client={client}
              taskCache={taskCache}
              detail={taskDetailQuery.data}
              canVerify={overview?.canVerify ?? false}
              onLocateReviewItem={(path) => {
                setSelectedFile(path);
                setShowExplorer(true);
              }}
              onUseFailureForRevision={(text) => {
                conversationStore
                  .getState()
                  .editInput(scopeKey(location), text);
              }}
            />
          ) : null
        }
      />

      <ProjectDialog
        open={projectDialogOpen}
        onOpenChange={(open) => {
          setProjectDialogOpen(open);
          if (!open) {
            setEditingProject(null);
          }
        }}
        client={client}
        isDesktop={isDesktop}
        workspace={overview?.workspace ?? null}
        editingProject={editingProject}
        onCreated={(project) => {
          openDraft(project.id);
        }}
      />
    </>
  );
}
