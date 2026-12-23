import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import {
  WorkspaceEntryKind,
  type ProjectSummary,
  type Workspace,
} from '../../../src/workspace-contract.js';
import { queryKeys, type HostClient } from '../../api/index.js';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
} from '../../components/ui/index.js';
import {
  useCreateProjectMutation,
  useUpdateProjectMutation,
} from './queries.js';

export interface ProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: HostClient;
  isDesktop: boolean;
  workspace: Workspace | null;
  editingProject?: ProjectSummary | null | undefined;
  onCreated?: (project: ProjectSummary) => void;
  onUpdated?: (project: ProjectSummary) => void;
}

export function ProjectDialog({
  open,
  onOpenChange,
  client,
  isDesktop,
  workspace,
  editingProject = null,
  onCreated,
  onUpdated,
}: ProjectDialogProps) {
  const isEditing = editingProject !== null;
  const [name, setName] = useState(editingProject?.name ?? '');
  const [desktopPath, setDesktopPath] = useState(
    editingProject?.workspace.path ?? '',
  );
  const [desktopPicked, setDesktopPicked] = useState(false);
  const [folder, setFolder] = useState('');
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      return;
    }
    setName(editingProject?.name ?? '');
    setDesktopPath(editingProject?.workspace.path ?? '');
    setDesktopPicked(false);
    setFolder('');
    setError('');
  }, [editingProject, open]);

  const createProject = useCreateProjectMutation(client);
  const updateProject = useUpdateProjectMutation(client);
  const rootPath = workspace?.path ?? '';
  const selectedPath = isDesktop
    ? desktopPath
    : isEditing
      ? editingProject.workspace.path
      : rootPath;

  const foldersQuery = useQuery({
    queryKey: queryKeys.workspaceFiles(rootPath),
    enabled: open && !isDesktop && Boolean(rootPath),
    queryFn: ({ signal }) => client.getWorkspaceFiles(undefined, signal),
  });

  const busy = picking || createProject.isPending || updateProject.isPending;

  async function handlePickFolder() {
    setPicking(true);
    setError('');
    try {
      const picked = await client.selectProjectFolder();
      if (picked) {
        setDesktopPath(picked);
        setDesktopPicked(true);
      }
    } catch {
      setError('无法选择此目录，请重试。');
    } finally {
      setPicking(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || !name.trim() || (!isEditing && !selectedPath)) {
      return;
    }
    setError('');
    try {
      if (isEditing) {
        const updated = await updateProject.mutateAsync({
          projectId: editingProject.id,
          input: {
            name: name.trim(),
            ...(isDesktop && desktopPicked && desktopPath
              ? { workspace: desktopPath, picked: true }
              : !isDesktop && folder && rootPath
                ? { workspace: rootPath, folder }
                : {}),
          },
        });
        onUpdated?.(updated);
        onOpenChange(false);
        return;
      }

      const project = await createProject.mutateAsync({
        name: name.trim(),
        workspace: selectedPath,
        ...(isDesktop ? { picked: true } : folder ? { folder } : {}),
      });
      setName('');
      setDesktopPath('');
      setDesktopPicked(false);
      setFolder('');
      onCreated?.(project);
      onOpenChange(false);
    } catch {
      setError(
        isEditing
          ? '无法保存项目修改，请检查目录是否可访问。'
          : '无法创建项目，请检查目录是否可访问。',
      );
    }
  }

  const folderOptions = [
    {
      value: '',
      label: isEditing
        ? `保持当前目录（${editingProject.workspace.path}）`
        : rootPath || '尚未配置 Host 工作目录',
    },
    ...(foldersQuery.data?.entries
      .filter((entry) => entry.kind === WorkspaceEntryKind.DIRECTORY)
      .map((entry) => ({ value: entry.path, label: entry.path })) ?? []),
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!busy) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <DialogContent aria-label={isEditing ? '编辑项目' : '新建项目'}>
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>{isEditing ? '编辑项目' : '新建项目'}</DialogTitle>
            <DialogDescription>
              {isEditing
                ? '修改项目名称或调整项目绑定的目录。'
                : isDesktop
                  ? '选择本地文件夹创建独立项目工作区。'
                  : '从受授权的工作目录中选择子目录或根目录。'}
            </DialogDescription>
          </DialogHeader>

          <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
            <span>项目名称</span>
            <Input
              required
              maxLength={120}
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>

          {isDesktop ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handlePickFolder()}
                >
                  选择本地文件夹
                </Button>
                {desktopPath ? (
                  <code
                    title={desktopPath}
                    className="truncate rounded bg-surface-subtle px-2 py-1 font-mono text-xs text-muted-foreground"
                  >
                    {desktopPath}
                  </code>
                ) : null}
              </div>
            </div>
          ) : (
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>项目文件夹</span>
              <Select
                aria-label="项目文件夹"
                disabled={busy || (!isEditing && !rootPath)}
                value={folder}
                onValueChange={setFolder}
                options={folderOptions}
              />
              {foldersQuery.isError ? (
                <small className="text-xs text-muted-foreground">
                  暂时无法列出子目录，仍可使用工作目录根目录。
                </small>
              ) : null}
              {foldersQuery.data?.partial ? (
                <small className="text-xs text-muted-foreground">
                  仅显示已扫描的子目录。
                </small>
              ) : null}
            </label>
          )}

          {error ? (
            <p
              role="alert"
              className="m-0 rounded-md border border-destructive/30 bg-destructive-surface px-3 py-2 text-xs text-destructive"
            >
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={busy || !name.trim() || (!isEditing && !selectedPath)}
            >
              {isEditing ? '保存修改' : '创建项目'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
