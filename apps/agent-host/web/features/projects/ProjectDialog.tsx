import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import {
  ExecutionMode,
  type ValidationPreset,
} from '../../../src/ui-contract.js';
import {
  WorkspaceEntryKind,
  type ProjectSummary,
  type Workspace,
} from '../../../src/workspace-contract.js';
import { queryKeys, type HostClient } from '../../api/index.js';
import {
  Badge,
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
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(
    ExecutionMode.ISOLATED_REVIEW,
  );
  const [maxRepairs, setMaxRepairs] = useState<string>('1');
  const [selectedPresetIndex, setSelectedPresetIndex] = useState<string>('');
  const queryClient = useQueryClient();

  const executionQuery = useQuery({
    queryKey: editingProject
      ? queryKeys.projectExecution(editingProject.id)
      : ['projectExecution', 'none'],
    enabled: open && isEditing && Boolean(editingProject?.id),
    queryFn: ({ signal }) =>
      client.getProjectExecution(editingProject!.id, signal),
  });

  const updateExecution = useMutation({
    mutationFn: (input: {
      projectId: string;
      expectedConfigRevision: number;
      executionMode?: ExecutionMode;
      maxRepairs?: number;
      preset?: ValidationPreset | null;
      revokeGrant?: boolean;
    }) =>
      client.updateProjectExecution(input.projectId, {
        expectedConfigRevision: input.expectedConfigRevision,
        ...(input.executionMode ? { executionMode: input.executionMode } : {}),
        ...(input.maxRepairs !== undefined
          ? { maxRepairs: input.maxRepairs }
          : {}),
        ...(input.preset !== undefined ? { preset: input.preset } : {}),
        ...(input.revokeGrant ? { revokeGrant: true } : {}),
      }),
    onSuccess: async (_data, vars) => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.projectExecution(vars.projectId),
      });
    },
  });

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

  useEffect(() => {
    const data = executionQuery.data;
    if (!data) {
      return;
    }
    setExecutionMode(data.executionMode);
    setMaxRepairs(String(data.maxRepairs));
    if (!data.preset) {
      setSelectedPresetIndex('');
    } else {
      const idx = data.detectedOptions.findIndex(
        (opt) =>
          opt.channel === data.preset?.channel &&
          JSON.stringify(opt.argv ?? null) ===
            JSON.stringify(data.preset?.argv ?? null) &&
          (opt.entryPath ?? null) === (data.preset?.entryPath ?? null),
      );
      setSelectedPresetIndex(idx >= 0 ? String(idx) : 'current');
    }
  }, [executionQuery.data]);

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

  const busy =
    picking ||
    createProject.isPending ||
    updateProject.isPending ||
    updateExecution.isPending;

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
        const execData = executionQuery.data;
        if (execData) {
          let nextPreset: ValidationPreset | null | undefined;
          if (selectedPresetIndex === '') {
            nextPreset = null;
          } else if (selectedPresetIndex === 'current') {
            nextPreset = execData.preset;
          } else {
            const opt = execData.detectedOptions[Number(selectedPresetIndex)];
            if (opt) {
              nextPreset = {
                channel: opt.channel,
                label: opt.label,
                ...(opt.argv ? { argv: opt.argv } : {}),
                ...(opt.entryPath ? { entryPath: opt.entryPath } : {}),
                ...(opt.image ? { image: opt.image } : {}),
              };
            }
          }
          const parsedRepairs = Number(maxRepairs);
          await updateExecution.mutateAsync({
            projectId: editingProject.id,
            expectedConfigRevision: execData.configRevision,
            executionMode,
            ...(Number.isInteger(parsedRepairs)
              ? { maxRepairs: parsedRepairs }
              : {}),
            ...(nextPreset !== undefined ? { preset: nextPreset } : {}),
          });
        }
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

          {isEditing && executionQuery.data ? (
            <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-subtle p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  执行模式与验证设置
                </span>
                <div className="flex items-center gap-1">
                  <Badge
                    variant={
                      executionQuery.data.capabilities.localSandboxAvailable
                        ? 'success'
                        : 'secondary'
                    }
                  >
                    本机沙箱
                    {executionQuery.data.capabilities.localSandboxAvailable
                      ? '可用'
                      : '不可用'}
                  </Badge>
                  <Badge
                    variant={
                      executionQuery.data.capabilities.dockerAvailable
                        ? 'success'
                        : 'secondary'
                    }
                  >
                    Docker
                    {executionQuery.data.capabilities.dockerAvailable
                      ? '可用'
                      : '不可用'}
                  </Badge>
                </div>
              </div>

              <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                <span>执行模式</span>
                <Select
                  aria-label="执行模式"
                  disabled={busy}
                  value={executionMode}
                  onValueChange={(val) =>
                    setExecutionMode(val as ExecutionMode)
                  }
                  options={[
                    {
                      value: ExecutionMode.ISOLATED_REVIEW,
                      label: '审阅隔离（默认，需审阅批准后写入）',
                    },
                    {
                      value: ExecutionMode.DIRECT,
                      label: '直写模式（直接落盘，支持一键 Undo 与验证）',
                    },
                  ]}
                />
                <small className="text-xs text-muted-foreground">
                  切换模式仅影响后续新任务，已创建的任务保持原模式。
                </small>
              </label>

              {executionMode === ExecutionMode.DIRECT ? (
                <>
                  <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                    <span>验证预设</span>
                    <Select
                      aria-label="验证预设"
                      disabled={busy}
                      value={selectedPresetIndex}
                      onValueChange={setSelectedPresetIndex}
                      options={[
                        {
                          value: '',
                          label: '自动（静态 HTML 直出 / 不自动运行命令）',
                        },
                        ...(executionQuery.data.preset &&
                        selectedPresetIndex === 'current'
                          ? [
                              {
                                value: 'current',
                                label:
                                  executionQuery.data.preset.label ??
                                  `${executionQuery.data.preset.channel}: ${executionQuery.data.preset.argv?.join(' ') ?? executionQuery.data.preset.entryPath ?? ''}`,
                              },
                            ]
                          : []),
                        ...executionQuery.data.detectedOptions.map(
                          (opt, index) => ({
                            value: String(index),
                            label: `${opt.label} · ${opt.reason}`,
                          }),
                        ),
                      ]}
                    />
                  </label>

                  <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                    <span>失败自动修复轮数</span>
                    <Select
                      aria-label="失败自动修复轮数"
                      disabled={busy}
                      value={maxRepairs}
                      onValueChange={setMaxRepairs}
                      options={[
                        { value: '0', label: '0 次（不自动修复）' },
                        { value: '1', label: '1 次（默认）' },
                        { value: '2', label: '2 次' },
                        { value: '3', label: '3 次（上限）' },
                      ]}
                    />
                  </label>

                  {executionQuery.data.grantSummary ? (
                    <div className="flex items-center justify-between gap-2 rounded border border-border bg-background px-2.5 py-1.5 text-xs">
                      <span className="truncate text-muted-foreground">
                        已记住命令：
                        <code className="font-mono text-foreground">
                          {executionQuery.data.grantSummary.argv.join(' ')}
                        </code>
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          updateExecution.mutate({
                            projectId: editingProject.id,
                            expectedConfigRevision:
                              executionQuery.data!.configRevision,
                            revokeGrant: true,
                          })
                        }
                      >
                        撤销项目授权
                      </Button>
                    </div>
                  ) : null}

                  {!executionQuery.data.capabilities.localSandboxAvailable &&
                  executionQuery.data.capabilities.localSandboxReason ? (
                    <small className="text-xs text-muted-foreground">
                      {executionQuery.data.capabilities.localSandboxReason}
                    </small>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}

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
