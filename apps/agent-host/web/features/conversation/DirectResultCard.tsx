import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, RotateCcw, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import {
  DirectAction,
  DirectCheckpointStatus,
  DirectValidationStatus,
  GrantScope,
  ValidationChannel,
  type TaskDetail,
} from '../../../src/ui-contract.js';
import {
  HostRequestError,
  queryKeys,
  type HostClient,
  type TaskCacheCoordinator,
} from '../../api/index.js';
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
import { ConnectionStatus, useActivityStatus } from '../activity/index.js';

function createDirectRequestId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `direct-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const CHANNEL_LABEL: Record<ValidationChannel, string> = {
  [ValidationChannel.STATIC]: '静态直出',
  [ValidationChannel.LOCAL_SANDBOX]: '本机工作区检查',
  [ValidationChannel.DOCKER]: 'Docker 候选树验证',
};

const VALIDATION_BADGE: Record<
  DirectValidationStatus,
  {
    label: string;
    variant: 'success' | 'warning' | 'destructive' | 'secondary';
  }
> = {
  [DirectValidationStatus.IDLE]: { label: '未验证', variant: 'secondary' },
  [DirectValidationStatus.AWAITING_AUTHORIZATION]: {
    label: '等待命令授权',
    variant: 'warning',
  },
  [DirectValidationStatus.RUNNING]: { label: '验证中', variant: 'secondary' },
  [DirectValidationStatus.PASSED]: { label: '验证通过', variant: 'success' },
  [DirectValidationStatus.FAILED]: {
    label: '验证失败',
    variant: 'destructive',
  },
  [DirectValidationStatus.ENVIRONMENT_ERROR]: {
    label: '环境异常',
    variant: 'warning',
  },
  [DirectValidationStatus.STALE]: { label: '工作区已变化', variant: 'warning' },
};

export interface DirectResultCardProps {
  client: HostClient;
  taskCache: TaskCacheCoordinator;
  taskDetail: TaskDetail;
  onOpenExplorer?: (() => void) | undefined;
  onOpenReview?: (() => void) | undefined;
}

export function DirectResultCard({
  client,
  taskCache,
  taskDetail,
  onOpenExplorer,
  onOpenReview,
}: DirectResultCardProps) {
  const direct = taskDetail.direct;
  const queryClient = useQueryClient();
  const { connectionStatus } = useActivityStatus();
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [showFallbackPath, setShowFallbackPath] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const refreshDirectState = async () => {
    await Promise.all([
      taskCache.refreshTask(queryClient, client, taskDetail.taskId),
      queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
      queryClient.invalidateQueries({ queryKey: ['workspaceFiles'] }),
      queryClient.invalidateQueries({ queryKey: ['preview'] }),
      ...(taskDetail.projectId
        ? [
            queryClient.invalidateQueries({
              queryKey: queryKeys.projectExecution(taskDetail.projectId),
            }),
          ]
        : []),
    ]);
  };

  const directMutation = useMutation({
    mutationFn: (input: {
      action: DirectAction;
      scope?: GrantScope;
      challengeId?: string;
      checkpointId?: string;
    }) =>
      client.actOnDirectTask(taskDetail.taskId, {
        action: input.action,
        revision: taskDetail.snapshot.revision,
        requestId: createDirectRequestId(),
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.challengeId ? { challengeId: input.challengeId } : {}),
        ...(input.checkpointId ? { checkpointId: input.checkpointId } : {}),
      }),
    retry: false,
    onSuccess: async () => {
      setActionError(null);
      setAuthDialogOpen(false);
      await refreshDirectState();
    },
    onError: async (error) => {
      setActionError(
        error instanceof HostRequestError
          ? error.detail || error.message
          : '直写动作执行失败',
      );
      await refreshDirectState();
    },
  });

  if (!direct) {
    return null;
  }

  const disconnected = connectionStatus !== ConnectionStatus.CONNECTED;
  const badge = VALIDATION_BADGE[direct.validationStatus];
  const fullEntryPath = direct.entryPath
    ? `${taskDetail.workspace.path.replace(/\/$/u, '')}/${direct.entryPath}`
    : null;

  async function handleCopyEntryPath() {
    if (!fullEntryPath) {
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullEntryPath);
        setCopyMessage('已复制文件路径');
        setShowFallbackPath(false);
        return;
      }
    } catch {
      // Fall through to selectable full path display.
    }
    setShowFallbackPath(true);
    setCopyMessage('剪贴板不可用，请手动复制下方路径');
  }

  const challenge = direct.pendingChallenge;

  return (
    <div
      data-testid="direct-result-card"
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-subtle p-3 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">直写模式</Badge>
        {direct.validationChannel ? (
          <Badge variant="outline">
            {CHANNEL_LABEL[direct.validationChannel]}
          </Badge>
        ) : null}
        <Badge variant={badge.variant}>{badge.label}</Badge>
        {direct.checkpointStatus === DirectCheckpointStatus.UNDONE ? (
          <Badge variant="warning">已撤销</Badge>
        ) : null}
        {direct.checkpointStatus === DirectCheckpointStatus.CONFLICT ? (
          <Badge variant="destructive">
            冲突：{direct.conflictPath ?? '未知路径'}
          </Badge>
        ) : null}
      </div>

      <p className="m-0 text-foreground">{direct.validationSummary}</p>

      {direct.writtenPaths.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
          <span>已写入：</span>
          {direct.writtenPaths.slice(0, 6).map((filePath) => (
            <code
              key={filePath}
              className="rounded bg-background px-1.5 py-0.5 font-mono text-xs text-foreground"
            >
              {filePath}
            </code>
          ))}
          {direct.writtenPaths.length > 6 ? (
            <span>等 {direct.writtenPaths.length} 个文件</span>
          ) : null}
        </div>
      ) : null}

      {copyMessage ? (
        <p role="status" className="m-0 text-muted-foreground">
          {copyMessage}
        </p>
      ) : null}

      {showFallbackPath && fullEntryPath ? (
        <code className="select-all break-all rounded bg-background px-2 py-1 font-mono text-xs text-foreground">
          {fullEntryPath}
        </code>
      ) : null}

      {actionError ? (
        <p role="alert" className="m-0 text-destructive">
          {actionError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {challenge ? (
          <Button
            size="sm"
            variant="default"
            disabled={disconnected || directMutation.isPending}
            onClick={() => setAuthDialogOpen(true)}
          >
            <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
            授权并运行验证
          </Button>
        ) : null}
        {fullEntryPath ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleCopyEntryPath()}
          >
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
            复制文件路径
          </Button>
        ) : null}
        {onOpenExplorer ? (
          <Button size="sm" variant="outline" onClick={onOpenExplorer}>
            查看变更
          </Button>
        ) : null}
        {onOpenReview ? (
          <Button size="sm" variant="ghost" onClick={onOpenReview}>
            验证详情
          </Button>
        ) : null}
        {direct.canUndo ? (
          <Button
            size="sm"
            variant="outline"
            disabled={disconnected || directMutation.isPending}
            onClick={() =>
              directMutation.mutate({
                action: DirectAction.UNDO,
                ...(direct.checkpointId
                  ? { checkpointId: direct.checkpointId }
                  : {}),
              })
            }
          >
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            撤销本次修改
          </Button>
        ) : null}
      </div>

      {challenge ? (
        <Dialog open={authDialogOpen} onOpenChange={setAuthDialogOpen}>
          <DialogContent aria-label="授权运行验证命令">
            <DialogHeader>
              <DialogTitle>授权运行验证命令</DialogTitle>
              <DialogDescription>
                {CHANNEL_LABEL[challenge.channel]}{' '}
                将在项目目录只读运行以下命令（禁网、限时 60 秒）。按 Esc
                关闭不会授予权限。
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2 text-xs">
              <div>
                <span className="font-medium text-muted-foreground">
                  工作目录：
                </span>
                <code className="break-all font-mono">{challenge.cwd}</code>
              </div>
              <div>
                <span className="font-medium text-muted-foreground">
                  精确命令：
                </span>
                <code className="block rounded bg-surface-subtle p-2 font-mono text-foreground">
                  {challenge.argv.join(' ')}
                </code>
              </div>
              {challenge.scriptPreview ? (
                <div>
                  <span className="font-medium text-muted-foreground">
                    脚本内容：
                  </span>
                  <code className="block whitespace-pre-wrap rounded bg-surface-subtle p-2 font-mono text-foreground">
                    {challenge.scriptPreview}
                  </code>
                </div>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={directMutation.isPending}
                onClick={() =>
                  directMutation.mutate({
                    action: DirectAction.DECLINE,
                    challengeId: challenge.challengeId,
                  })
                }
              >
                拒绝
              </Button>
              <Button
                variant="secondary"
                disabled={directMutation.isPending}
                onClick={() =>
                  directMutation.mutate({
                    action: DirectAction.AUTHORIZE,
                    scope: GrantScope.ONCE,
                    challengeId: challenge.challengeId,
                  })
                }
              >
                单次授权
              </Button>
              <Button
                variant="default"
                disabled={directMutation.isPending}
                onClick={() =>
                  directMutation.mutate({
                    action: DirectAction.AUTHORIZE,
                    scope: GrantScope.PROJECT,
                    challengeId: challenge.challengeId,
                  })
                }
              >
                记住本项目
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
