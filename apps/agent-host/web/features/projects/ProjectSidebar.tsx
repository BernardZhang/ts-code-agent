import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  MessageSquarePlus,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
import type { ProjectSummary } from '../../../src/workspace-contract.js';
import type { HostClient } from '../../api/index.js';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/index.js';
import { cn } from '../../lib/utils.js';
import {
  ScopeKind,
  scopeKey,
  type ConversationStore,
  type NavigationStore,
} from '../../stores/index.js';
import { useOverviewQuery } from '../tasks/queries.js';
import { useDeleteProjectMutation, useProjectsQuery } from './queries.js';

const ROOT_GROUP_KEY = '__root__';

export interface ProjectSidebarProps {
  client: HostClient;
  navigationStore: NavigationStore;
  conversationStore: ConversationStore;
  onRequestCreateProject: () => void;
  onRequestEditProject?: ((project: ProjectSummary) => void) | undefined;
  className?: string;
}

export function ProjectSidebar({
  client,
  navigationStore,
  conversationStore,
  onRequestCreateProject,
  onRequestEditProject,
  className,
}: ProjectSidebarProps) {
  const overviewQuery = useOverviewQuery(client);
  const projectsQuery = useProjectsQuery(client);
  const deleteProject = useDeleteProjectMutation(client);

  const location = useStore(navigationStore, (state) => state.location);
  const drafts = useStore(navigationStore, (state) => state.drafts);
  const openDraft = useStore(navigationStore, (state) => state.openDraft);
  const openTask = useStore(navigationStore, (state) => state.openTask);
  const conversationByScope = useStore(
    conversationStore,
    (state) => state.byScope,
  );

  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [deletingProject, setDeletingProject] = useState<ProjectSummary | null>(
    null,
  );
  const [deleteError, setDeleteError] = useState('');

  const overview = overviewQuery.data;
  const projects = projectsQuery.data ?? [];
  const tasks = overview?.tasks ?? [];

  const rootTasks = tasks.filter((task) => !task.projectId);
  const rootDrafts = drafts.filter((draft) => draft.projectId === null);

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

  async function confirmDeleteProject() {
    if (!deletingProject) {
      return;
    }
    setDeleteError('');
    try {
      const deletedId = deletingProject.id;
      await deleteProject.mutateAsync(deletedId);
      if (location.projectId === deletedId) {
        openDraft(null);
      }
      setDeletingProject(null);
    } catch {
      setDeleteError('删除项目失败，请稍后重试。');
    }
  }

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

  const rootCollapsed = collapsedGroups.has(ROOT_GROUP_KEY);

  return (
    <>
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
          <button
            type="button"
            aria-expanded={!rootCollapsed}
            aria-label={
              rootCollapsed ? '展开默认工作区对话' : '折叠默认工作区对话'
            }
            onClick={() => toggleGroup(ROOT_GROUP_KEY)}
            className="flex w-full items-center justify-between gap-1 rounded px-1 py-1 text-left text-[11px] font-medium text-muted-foreground hover:bg-surface-subtle hover:text-foreground"
          >
            <span className="flex min-w-0 items-center gap-1">
              {rootCollapsed ? (
                <ChevronRight
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0"
                />
              ) : (
                <ChevronDown
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0"
                />
              )}
              <span className="truncate">
                默认工作区
                {overview?.workspace ? ` · ${overview.workspace.path}` : ''}
              </span>
            </span>
            <Badge variant="outline" className="text-[10px]">
              {rootDrafts.length + rootTasks.length}
            </Badge>
          </button>

          {!rootCollapsed ? (
            <div className="flex flex-col gap-1 pl-2">
              {rootDrafts.map((draft) => renderDraftButton(draft.id, null))}
              {rootTasks.map((task) => {
                const active =
                  location.kind === ScopeKind.TASK &&
                  location.taskId === task.taskId;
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
            </div>
          ) : null}
        </section>

        {projects.map((project) => {
          const projectTasks = tasks.filter(
            (task) => task.projectId === project.id,
          );
          const projectDrafts = drafts.filter(
            (draft) => draft.projectId === project.id,
          );
          const collapsed = collapsedGroups.has(project.id);
          return (
            <section
              key={project.id}
              className="flex flex-col gap-1 border-t border-border pt-2"
            >
              <div className="flex items-center justify-between gap-1 px-1">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  aria-label={
                    collapsed
                      ? `展开 ${project.name} 对话`
                      : `折叠 ${project.name} 对话`
                  }
                  onClick={() => toggleGroup(project.id)}
                  className="flex min-w-0 flex-1 items-center gap-1 rounded py-0.5 text-left text-xs font-medium text-foreground hover:bg-surface-subtle"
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
                  <span className="truncate">{project.name}</span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`${project.name} 新建草稿`}
                    onClick={() => {
                      if (collapsed) {
                        toggleGroup(project.id);
                      }
                      openDraft(project.id);
                    }}
                    className="h-6 w-6"
                  >
                    <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                  </Button>
                  {onRequestEditProject ? (
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`编辑项目 ${project.name}`}
                      onClick={() => onRequestEditProject(project)}
                      className="h-6 w-6"
                    >
                      <Pencil aria-hidden="true" className="h-3 w-3" />
                    </Button>
                  ) : null}
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`删除项目 ${project.name}`}
                    onClick={() => {
                      setDeleteError('');
                      setDeletingProject(project);
                    }}
                    className="h-6 w-6 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 aria-hidden="true" className="h-3 w-3" />
                  </Button>
                </div>
              </div>

              {!collapsed ? (
                <div className="flex flex-col gap-1 pl-2">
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
                        <span className="truncate">
                          {task.goal || task.taskId}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </section>
          );
        })}
      </aside>

      <Dialog
        open={deletingProject !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleteProject.isPending) {
            setDeletingProject(null);
          }
        }}
      >
        <DialogContent aria-label="确认删除项目">
          <DialogHeader>
            <DialogTitle>删除项目</DialogTitle>
            <DialogDescription>
              确认删除项目「{deletingProject?.name}
              」？原有历史任务记录将保留在默认工作区中，不会删除本地目录文件。
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <p
              role="alert"
              className="m-0 rounded border border-destructive/30 bg-destructive-surface px-3 py-2 text-xs text-destructive"
            >
              {deleteError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={deleteProject.isPending}
              onClick={() => setDeletingProject(null)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={deleteProject.isPending}
              onClick={() => void confirmDeleteProject()}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
