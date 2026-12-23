import { useQueryClient } from '@tanstack/react-query';
import { FolderOpen, PanelLeft } from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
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
import { ScopeKind } from '../stores/index.js';
import { useWorkbench } from './AppProviders.js';
import { SidebarDensity, WorkbenchLayout } from './WorkbenchLayout.js';

export enum WorkbenchPane {
  CONVERSATION = 'conversation',
  EXPLORER = 'explorer',
  REVIEW = 'review',
}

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

  const [pane, setPane] = useState<WorkbenchPane>(WorkbenchPane.CONVERSATION);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [density, setDensity] = useState<SidebarDensity>(
    SidebarDensity.STANDARD,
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
  const activeWorkspace =
    taskDetailQuery.data?.workspace ??
    activeProject?.workspace ??
    overview?.workspace ??
    null;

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
        density={density}
        header={
          <>
            <div className="flex min-w-0 items-center gap-2.5">
              <Button
                size="icon"
                variant="ghost"
                aria-label="切换侧栏宽度"
                onClick={() =>
                  setDensity((prev) =>
                    prev === SidebarDensity.STANDARD
                      ? SidebarDensity.COMPACT
                      : SidebarDensity.STANDARD,
                  )
                }
              >
                <PanelLeft aria-hidden="true" className="h-4 w-4" />
              </Button>
              <span className="rounded bg-primary px-2 py-0.5 font-mono text-xs font-semibold text-primary-foreground">
                ts-code-agent
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {activeWorkspace?.path ?? '尚未选择工作区'}
              </span>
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
                aria-label="主视图切换"
                className="flex items-center gap-1"
              >
                <Button
                  size="sm"
                  variant={
                    pane === WorkbenchPane.CONVERSATION ? 'default' : 'ghost'
                  }
                  onClick={() => setPane(WorkbenchPane.CONVERSATION)}
                >
                  对话
                </Button>
                <Button
                  size="sm"
                  variant={
                    pane === WorkbenchPane.EXPLORER ? 'default' : 'ghost'
                  }
                  onClick={() => setPane(WorkbenchPane.EXPLORER)}
                >
                  文件与差异
                </Button>
                <Button
                  size="sm"
                  variant={pane === WorkbenchPane.REVIEW ? 'default' : 'ghost'}
                  disabled={!taskDetailQuery.data}
                  onClick={() => setPane(WorkbenchPane.REVIEW)}
                >
                  审阅与交付
                </Button>
              </div>
              <Badge variant={conn.variant}>{conn.label}</Badge>
              {restarted ? <Badge variant="warning">Host 已重启</Badge> : null}
            </div>
          </>
        }
        sidebar={
          <ProjectSidebar
            client={client}
            navigationStore={navigationStore}
            conversationStore={conversationStore}
            onRequestCreateProject={() => setProjectDialogOpen(true)}
          />
        }
        main={
          <>
            {pane === WorkbenchPane.CONVERSATION ? (
              <ConversationPanel
                client={client}
                taskCache={taskCache}
                navigationStore={navigationStore}
                conversationStore={conversationStore}
                modelStore={modelStore}
                taskDetail={taskDetailQuery.data ?? null}
                canStart={overview?.canStart ?? false}
              />
            ) : null}

            {pane === WorkbenchPane.EXPLORER ? (
              <ExplorerPanel
                client={client}
                workspace={activeWorkspace}
                projectId={location.projectId}
                taskId={activeTaskId}
                candidateId={taskDetailQuery.data?.snapshot.candidateId ?? null}
                selectedFile={selectedFile}
                onSelectFile={setSelectedFile}
                reviewSlot={
                  taskDetailQuery.data ? (
                    <ReviewPanel
                      client={client}
                      taskCache={taskCache}
                      detail={taskDetailQuery.data}
                      canVerify={overview?.canVerify ?? false}
                      selectedFile={selectedFile}
                      onLocateReviewItem={(path) => setSelectedFile(path)}
                    />
                  ) : null
                }
              />
            ) : null}

            {pane === WorkbenchPane.REVIEW && taskDetailQuery.data ? (
              <ReviewPanel
                client={client}
                taskCache={taskCache}
                detail={taskDetailQuery.data}
                canVerify={overview?.canVerify ?? false}
                onLocateReviewItem={(path) => {
                  setSelectedFile(path);
                  setPane(WorkbenchPane.EXPLORER);
                }}
              />
            ) : null}
          </>
        }
      />

      <ProjectDialog
        open={projectDialogOpen}
        onOpenChange={setProjectDialogOpen}
        client={client}
        isDesktop={isDesktop}
        workspace={overview?.workspace ?? null}
        onCreated={(project) => {
          openDraft(project.id);
        }}
      />
    </>
  );
}
