import { Folder, FolderPlus, MessageSquarePlus, Plus } from 'lucide-react';
import { useStore } from 'zustand';
import type { HostClient } from '../../api/index.js';
import { Badge, Button } from '../../components/ui/index.js';
import { cn } from '../../lib/utils.js';
import {
  ScopeKind,
  scopeKey,
  type ConversationStore,
  type NavigationStore,
} from '../../stores/index.js';
import { useOverviewQuery } from '../tasks/queries.js';
import { useProjectsQuery } from './queries.js';

export interface ProjectSidebarProps {
  client: HostClient;
  navigationStore: NavigationStore;
  conversationStore: ConversationStore;
  onRequestCreateProject: () => void;
  className?: string;
}

export function ProjectSidebar({
  client,
  navigationStore,
  conversationStore,
  onRequestCreateProject,
  className,
}: ProjectSidebarProps) {
  const overviewQuery = useOverviewQuery(client);
  const projectsQuery = useProjectsQuery(client);

  const location = useStore(navigationStore, (state) => state.location);
  const drafts = useStore(navigationStore, (state) => state.drafts);
  const openDraft = useStore(navigationStore, (state) => state.openDraft);
  const openTask = useStore(navigationStore, (state) => state.openTask);
  const conversationByScope = useStore(
    conversationStore,
    (state) => state.byScope,
  );

  const overview = overviewQuery.data;
  const projects = projectsQuery.data ?? [];
  const tasks = overview?.tasks ?? [];

  const rootTasks = tasks.filter((task) => !task.projectId);
  const rootDrafts = drafts.filter((draft) => draft.projectId === null);

  function renderDraftButton(draftId: string, projectId: string | null) {
    const key = scopeKey({ kind: ScopeKind.DRAFT, projectId, draftId });
    const conv = conversationByScope[key];
    const isActive =
      location.kind === ScopeKind.DRAFT && location.draftId === draftId;
    const isRunning =
      conv?.activeRequestId !== null && conv?.activeRequestId !== undefined;
    const label =
      conv?.input.trim() || conv?.sending?.text.trim() || '新对话草稿';

    return (
      <button
        key={draftId}
        type="button"
        onClick={() => openDraft(projectId, draftId)}
        className={cn(
          'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
          isActive
            ? 'bg-surface-muted font-medium text-foreground'
            : 'text-muted-foreground hover:bg-surface-subtle hover:text-foreground',
        )}
      >
        <span className="truncate">{label}</span>
        {isRunning ? <Badge variant="default">运行中</Badge> : null}
      </button>
    );
  }

  return (
    <aside
      aria-label="项目与任务导航"
      className={cn(
        'flex h-full min-h-0 flex-col gap-3 overflow-y-auto border-r border-border bg-surface p-3',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          工作区与项目
        </span>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            onClick={() => openDraft(null)}
            aria-label="新建草稿"
          >
            <MessageSquarePlus aria-hidden="true" className="h-3.5 w-3.5" />
            新草稿
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={onRequestCreateProject}
            aria-label="新建项目"
          >
            <FolderPlus aria-hidden="true" className="h-3.5 w-3.5" />
            项目
          </Button>
        </div>
      </div>

      {overview?.workspaceUnavailable ? (
        <div
          role="alert"
          className="rounded-md border border-warning/30 bg-warning-surface px-2.5 py-2 text-xs text-warning"
        >
          工作目录不可访问，请重新选择或检查目录权限。
        </div>
      ) : null}

      <section className="flex flex-col gap-1">
        <div className="px-1 text-[11px] font-medium text-muted-foreground">
          默认工作区
          {overview?.workspace ? ` · ${overview.workspace.path}` : ''}
        </div>
        {rootDrafts.map((draft) => renderDraftButton(draft.id, null))}
        {rootTasks.map((task) => {
          const active =
            location.kind === ScopeKind.TASK && location.taskId === task.taskId;
          return (
            <button
              key={task.taskId}
              type="button"
              onClick={() => openTask(task.taskId, null)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'text-foreground hover:bg-surface-subtle',
              )}
            >
              <span className="truncate">{task.goal || task.taskId}</span>
            </button>
          );
        })}
      </section>

      {projects.map((project) => {
        const projectTasks = tasks.filter(
          (task) => task.projectId === project.id,
        );
        const projectDrafts = drafts.filter(
          (draft) => draft.projectId === project.id,
        );
        return (
          <section
            key={project.id}
            className="flex flex-col gap-1 border-t border-border pt-2"
          >
            <div className="flex items-center justify-between gap-1 px-1">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                <Folder
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-accent"
                />
                <span className="truncate">{project.name}</span>
              </span>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`${project.name} 新建草稿`}
                onClick={() => openDraft(project.id)}
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              </Button>
            </div>
            {projectDrafts.map((draft) =>
              renderDraftButton(draft.id, project.id),
            )}
            {projectTasks.map((task) => {
              const active =
                location.kind === ScopeKind.TASK &&
                location.taskId === task.taskId;
              return (
                <button
                  key={task.taskId}
                  type="button"
                  onClick={() => openTask(task.taskId, project.id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'text-foreground hover:bg-surface-subtle',
                  )}
                >
                  <span className="truncate">{task.goal || task.taskId}</span>
                </button>
              );
            })}
          </section>
        );
      })}
    </aside>
  );
}
