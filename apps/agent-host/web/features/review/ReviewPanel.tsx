import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  DeliveryReadinessReason,
  DirectAction,
  DirectCheckpointStatus,
  DirectValidationStatus,
  ExecutionMode,
  IntentStatus,
  ValidationChannel,
  WorkspaceMode,
  type TaskDetail,
} from '../../../src/ui-contract.js';
import {
  HostRequestError,
  queryKeys,
  type HostClient,
  type TaskCacheCoordinator,
} from '../../api/index.js';
import { CodeBlock, TraceBlock } from '../../components/ai-elements/index.js';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/index.js';
import { ConnectionStatus, useActivityStatus } from '../activity/index.js';
import { DELIVERY_READINESS_LABELS } from './readiness-labels.js';

function createApproveRequestId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `approve-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const MAX_FAILURE_REVISION_CHARS = 1500;
const TRUNCATION_SUFFIX = '\n...(输出已截断)';

function buildFailureRevisionPrompt(
  exitCode: number | null | undefined,
  rawOutput: string | null | undefined,
): string {
  const codeLabel =
    typeof exitCode === 'number' ? `退出码 ${exitCode}` : '未知退出码';
  const normalized = (rawOutput ?? '').trim();
  if (!normalized) {
    return `隔离验证失败（${codeLabel}），请排查并修复。`;
  }
  const prefix = `隔离验证失败（${codeLabel}），请修复以下报错：\n`;
  const full = `${prefix}${normalized}`;
  if (full.length <= MAX_FAILURE_REVISION_CHARS) {
    return full;
  }
  const allowedOutputLen = Math.max(
    0,
    MAX_FAILURE_REVISION_CHARS - prefix.length - TRUNCATION_SUFFIX.length,
  );
  return `${prefix}${normalized.slice(0, allowedOutputLen)}${TRUNCATION_SUFFIX}`;
}

export interface ReviewPanelProps {
  client: HostClient;
  taskCache: TaskCacheCoordinator;
  detail: TaskDetail;
  canVerify: boolean;
  selectedFile?: string | null | undefined;
  onLocateReviewItem?: ((path: string) => void) | undefined;
  onUseFailureForRevision?: ((output: string) => void) | undefined;
}

export function ReviewPanel({
  client,
  taskCache,
  detail,
  canVerify,
  selectedFile,
  onLocateReviewItem,
  onUseFailureForRevision,
}: ReviewPanelProps) {
  const queryClient = useQueryClient();
  const { connectionStatus } = useActivityStatus();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [allowManualUnverified, setAllowManualUnverified] = useState(false);
  const [selectedHistoryCandidateId, setSelectedHistoryCandidateId] = useState<
    string | null
  >(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const approveKey = `${detail.taskId}:${detail.snapshot.candidateId}:${detail.snapshot.revision}`;
  const approveRequestRef = useRef<{ key: string; requestId: string } | null>(
    null,
  );

  function getStableApproveRequestId(): string {
    if (approveRequestRef.current?.key === approveKey) {
      return approveRequestRef.current.requestId;
    }
    const next = { key: approveKey, requestId: createApproveRequestId() };
    approveRequestRef.current = next;
    return next.requestId;
  }

  const refreshAfterAction = async () => {
    await Promise.all([
      taskCache.refreshTask(queryClient, client, detail.taskId),
      queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
    ]);
  };

  const refreshAfterDelivery = async () => {
    await Promise.all([
      taskCache.refreshTask(queryClient, client, detail.taskId),
      queryClient.invalidateQueries({ queryKey: queryKeys.overview() }),
      queryClient.invalidateQueries({ queryKey: ['workspaceFiles'] }),
      queryClient.invalidateQueries({ queryKey: ['preview'] }),
    ]);
  };

  const reviewMutation = useMutation({
    mutationFn: (itemId: string) =>
      client.review(detail.taskId, detail.snapshot.revision, itemId),
    retry: false,
    onSuccess: async () => {
      setActionError(null);
      await refreshAfterAction();
    },
    onError: async (error) => {
      setActionError(
        error instanceof HostRequestError
          ? error.detail || error.message
          : '审阅提交失败',
      );
      await refreshAfterAction();
    },
  });

  const verifyMutation = useMutation({
    mutationFn: () => client.verify(detail.taskId, detail.snapshot.revision),
    retry: false,
    onSuccess: async () => {
      setActionError(null);
      await refreshAfterAction();
    },
    onError: async (error) => {
      setActionError(
        error instanceof HostRequestError
          ? error.detail || error.message
          : '验证启动失败',
      );
      await refreshAfterAction();
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (allowUnverified: boolean) => {
      const requestId = getStableApproveRequestId();
      return client.approve(
        detail.taskId,
        detail.snapshot.revision,
        requestId,
        allowUnverified ? { allowUnverified: true } : undefined,
      );
    },
    retry: false,
    onSuccess: async () => {
      setActionError(null);
      setConfirmOpen(false);
      approveRequestRef.current = null;
      await refreshAfterDelivery();
    },
    onError: async (error) => {
      setConfirmOpen(false);
      setActionError(
        error instanceof HostRequestError
          ? error.detail || error.message
          : '审批写入失败',
      );
      await refreshAfterAction();
    },
  });

  const resumeMutation = useMutation({
    mutationFn: () =>
      client.resumeDelivery(detail.taskId, detail.snapshot.revision),
    retry: false,
    onSuccess: async () => {
      setActionError(null);
      await refreshAfterDelivery();
    },
    onError: async (error) => {
      setActionError(
        error instanceof HostRequestError
          ? error.detail || error.message
          : '恢复交付失败',
      );
      await refreshAfterAction();
    },
  });

  const withdrawMutation = useMutation({
    mutationFn: () =>
      client.withdrawDelivery(detail.taskId, detail.snapshot.revision),
    retry: false,
    onSuccess: async () => {
      setActionError(null);
      await refreshAfterAction();
    },
    onError: async (error) => {
      setActionError(
        error instanceof HostRequestError
          ? error.detail || error.message
          : '撤回交付失败',
      );
      await refreshAfterAction();
    },
  });

  const directActionMutation = useMutation({
    mutationFn: (action: DirectAction) =>
      client.actOnDirectTask(detail.taskId, {
        action,
        revision: detail.snapshot.revision,
        requestId: createApproveRequestId(),
        ...(detail.direct?.checkpointId
          ? { checkpointId: detail.direct.checkpointId }
          : {}),
      }),
    retry: false,
    onSuccess: async () => {
      setActionError(null);
      await refreshAfterDelivery();
    },
    onError: async (error) => {
      setActionError(
        error instanceof HostRequestError
          ? error.detail || error.message
          : '直写动作执行失败',
      );
      await refreshAfterDelivery();
    },
  });

  const historyQuery = useQuery({
    queryKey: queryKeys.history(detail.taskId),
    queryFn: ({ signal }) => client.getHistory(detail.taskId, signal),
  });

  const historicalDiffQuery = useQuery({
    queryKey: selectedHistoryCandidateId
      ? queryKeys.historicalDiff(detail.taskId, selectedHistoryCandidateId)
      : (['historicalDiff', detail.taskId, null] as const),
    enabled: Boolean(selectedHistoryCandidateId),
    queryFn: ({ signal }) => {
      if (!selectedHistoryCandidateId) {
        throw new Error('candidateId required');
      }
      return client.getHistoricalDiff(
        detail.taskId,
        selectedHistoryCandidateId,
        signal,
      );
    },
  });

  const readiness = detail.deliveryReadiness;
  const reasons = readiness?.reasons ?? [];
  const disconnected = connectionStatus === ConnectionStatus.RECONNECTING;
  const submitting =
    reviewMutation.isPending ||
    verifyMutation.isPending ||
    approveMutation.isPending ||
    resumeMutation.isPending ||
    withdrawMutation.isPending;

  const onlyMissingVerifier =
    !readiness?.ready &&
    reasons.length === 1 &&
    reasons[0] === DeliveryReadinessReason.VERIFICATION_NOT_CONFIGURED;

  const canApproveNow =
    !disconnected &&
    !submitting &&
    Boolean(readiness?.ready || (onlyMissingVerifier && allowManualUnverified));

  const isPendingDelivery = detail.delivery?.status === IntentStatus.PENDING;
  const writeStarted =
    Boolean(detail.delivery?.writeStarted) ||
    reasons.includes(DeliveryReadinessReason.DIRECTORY_WRITE_STARTED);

  if (detail.executionMode === ExecutionMode.DIRECT && detail.direct) {
    const direct = detail.direct;
    const channelLabel =
      direct.validationChannel === ValidationChannel.STATIC
        ? '静态直出'
        : direct.validationChannel === ValidationChannel.LOCAL_SANDBOX
          ? '本机工作区检查'
          : direct.validationChannel === ValidationChannel.DOCKER
            ? 'Docker 候选树验证'
            : '未配置通道';

    return (
      <section
        aria-label="直写与验证面板"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-background p-4"
      >
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between gap-2">
              <span>直写状态</span>
              <Badge variant="secondary">{channelLabel}</Badge>
            </CardTitle>
            <CardDescription>{direct.validationSummary}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">
                检查点：{direct.checkpointStatus ?? '无'}
              </Badge>
              <Badge variant="outline">
                剩余自动修复：{direct.remainingRepairs}
              </Badge>
              {direct.exitCode !== null ? (
                <Badge
                  variant={direct.exitCode === 0 ? 'success' : 'destructive'}
                >
                  退出码 {direct.exitCode}
                </Badge>
              ) : null}
            </div>

            {direct.conflictPath ? (
              <p role="alert" className="m-0 text-destructive">
                冲突路径：{direct.conflictPath}
              </p>
            ) : null}

            {direct.writtenPaths.length > 0 ? (
              <div className="flex flex-col gap-1">
                <span className="font-medium text-muted-foreground">
                  已写入文件（{direct.writtenPaths.length}）
                </span>
                <ul className="m-0 flex flex-col gap-1 pl-4">
                  {direct.writtenPaths.map((p) => (
                    <li key={p}>
                      <button
                        type="button"
                        className="font-mono text-left text-xs text-primary underline-offset-2 hover:underline"
                        onClick={() => onLocateReviewItem?.(p)}
                      >
                        {p}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {actionError ? (
              <p role="alert" className="m-0 text-destructive">
                {actionError}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              {direct.canVerify ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disconnected || directActionMutation.isPending}
                  onClick={() =>
                    directActionMutation.mutate(DirectAction.VERIFY)
                  }
                >
                  重新验证
                </Button>
              ) : null}
              {direct.canResume ? (
                <Button
                  size="sm"
                  variant="default"
                  disabled={disconnected || directActionMutation.isPending}
                  onClick={() =>
                    directActionMutation.mutate(DirectAction.RESUME)
                  }
                >
                  恢复挂起写入
                </Button>
              ) : null}
              {direct.canUndo ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disconnected || directActionMutation.isPending}
                  onClick={() => directActionMutation.mutate(DirectAction.UNDO)}
                >
                  撤销本次修改
                </Button>
              ) : null}
              {direct.validationStatus === DirectValidationStatus.FAILED &&
              onUseFailureForRevision ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onUseFailureForRevision(
                      buildFailureRevisionPrompt(
                        direct.exitCode,
                        direct.output,
                      ),
                    )
                  }
                >
                  将报错填入返工输入
                </Button>
              ) : null}
            </div>

            {direct.output ? (
              <div className="flex flex-col gap-1">
                <span className="font-medium text-muted-foreground">
                  验证输出{direct.truncated ? '（已截断至 64 KiB）' : ''}
                </span>
                <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-surface-subtle p-2 font-mono text-xs text-foreground">
                  {direct.output}
                </pre>
              </div>
            ) : null}

            {direct.checkpointStatus === DirectCheckpointStatus.UNDONE ? (
              <p className="m-0 text-muted-foreground">
                本次直写修改已撤销并恢复原工作区内容。
              </p>
            ) : null}
          </CardContent>
        </Card>
      </section>
    );
  }

  const reviewedSet = new Set(detail.snapshot.reviewedItemIds);
  const visibleReviewItemIds = selectedFile
    ? detail.snapshot.reviewItemIds.filter(
        (id) =>
          id === selectedFile ||
          id.startsWith(`${selectedFile}#`) ||
          id.startsWith(`${selectedFile}:`),
      )
    : detail.snapshot.reviewItemIds;

  return (
    <section
      aria-label="审阅与交付面板"
      className="flex min-h-0 flex-col gap-3 overflow-y-auto p-3"
    >
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle>交付就绪状态</CardTitle>
            <Badge variant={readiness?.ready ? 'success' : 'warning'}>
              {readiness?.ready ? '可交付' : '待满足条件'}
            </Badge>
          </div>
          <CardDescription>
            候选 {detail.snapshot.candidateId} · 版本 r
            {detail.snapshot.revision} ·{' '}
            {detail.workspace.mode === WorkspaceMode.GIT
              ? 'Git 本地分支交付'
              : '工作目录直接写回'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          {readiness ? (
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">
                审阅进度：{readiness.reviewedCount} /{' '}
                {readiness.reviewItemCount}
              </Badge>
              <Badge variant="outline">
                必需验证：{readiness.passedRequiredCheckCount} /{' '}
                {readiness.requiredCheckCount}
              </Badge>
            </div>
          ) : null}

          <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-muted-foreground">
            {reasons.map((reason) => (
              <li key={reason}>{DELIVERY_READINESS_LABELS[reason]}</li>
            ))}
            {disconnected ? (
              <li className="text-destructive">
                Host 连接已断开，暂不可提交。
              </li>
            ) : null}
          </ul>

          {detail.delivery?.conflictPath ? (
            <p
              role="alert"
              className="m-0 rounded border border-destructive/30 bg-destructive-surface px-2.5 py-1.5 text-destructive"
            >
              冲突路径：{detail.delivery.conflictPath}
            </p>
          ) : null}

          {onlyMissingVerifier ? (
            <label className="flex items-center gap-2 rounded border border-warning/30 bg-warning-surface px-2.5 py-2 text-warning">
              <input
                type="checkbox"
                checked={allowManualUnverified}
                onChange={(event) =>
                  setAllowManualUnverified(event.target.checked)
                }
              />
              <span>我已完成人工审阅，无自动验证时仍批准写入</span>
            </label>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={!canVerify || disconnected || submitting}
              onClick={() => verifyMutation.mutate()}
            >
              运行隔离验证
            </Button>
            <Button
              size="sm"
              disabled={!canApproveNow}
              onClick={() => setConfirmOpen(true)}
            >
              批准并写入
            </Button>
            {isPendingDelivery ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disconnected || submitting}
                  onClick={() => resumeMutation.mutate()}
                >
                  继续完成写入
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disconnected || submitting || writeStarted}
                  onClick={() => withdrawMutation.mutate()}
                >
                  撤回待交付
                </Button>
              </>
            ) : null}
          </div>

          {actionError ? (
            <p
              role="alert"
              className="m-0 rounded border border-destructive/30 bg-destructive-surface px-2.5 py-1.5 text-destructive"
            >
              {actionError}
            </p>
          ) : null}
        </CardContent>
      </Card>

      {detail.snapshot.verification ? (
        <div className="flex flex-col gap-2">
          <TraceBlock
            title={`隔离验证 · ${detail.snapshot.verification.policyId}`}
            status={
              detail.snapshot.verification.running
                ? 'running'
                : detail.snapshot.verification.report?.exitCode === 0
                  ? 'completed'
                  : 'failed'
            }
          >
            {detail.snapshot.verification.report?.output ||
              (detail.snapshot.verification.running
                ? '验证容器运行中...'
                : '无额外输出')}
          </TraceBlock>
          {!detail.snapshot.verification.running &&
          detail.snapshot.verification.report?.exitCode !== 0 &&
          onUseFailureForRevision ? (
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  onUseFailureForRevision(
                    buildFailureRevisionPrompt(
                      detail.snapshot.verification?.report?.exitCode,
                      detail.snapshot.verification?.report?.output,
                    ),
                  )
                }
              >
                将报错填入返工输入
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>逐块审阅清单（{visibleReviewItemIds.length}）</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {visibleReviewItemIds.length === 0 ? (
            <p className="m-0 text-xs text-muted-foreground">
              当前范围内没有待审阅变更项。
            </p>
          ) : (
            visibleReviewItemIds.map((itemId) => {
              const reviewed = reviewedSet.has(itemId);
              const targetPath = itemId.split(/[#:]/u)[0] ?? itemId;
              return (
                <div
                  key={itemId}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => onLocateReviewItem?.(targetPath)}
                    className="min-w-0 flex-1 truncate text-left font-mono font-medium text-foreground underline-offset-2 hover:underline"
                  >
                    {itemId}
                  </button>
                  {reviewed ? (
                    <Badge variant="success">已审阅</Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disconnected || submitting}
                      onClick={() => reviewMutation.mutate(itemId)}
                    >
                      标记已审阅
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {historyQuery.data && historyQuery.data.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>历史候选（只读）</CardTitle>
            <CardDescription>
              仅支持查看历史差异，不可直接审批。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-1.5">
              {historyQuery.data.map((candidate) => (
                <Button
                  key={candidate.candidateId}
                  size="sm"
                  variant={
                    selectedHistoryCandidateId === candidate.candidateId
                      ? 'default'
                      : 'outline'
                  }
                  onClick={() =>
                    setSelectedHistoryCandidateId(candidate.candidateId)
                  }
                >
                  {candidate.candidateId} (r{candidate.revision})
                </Button>
              ))}
            </div>
            {selectedHistoryCandidateId ? (
              historicalDiffQuery.isLoading ? (
                <p className="m-0 text-xs text-muted-foreground">
                  正在读取历史差异...
                </p>
              ) : historicalDiffQuery.data !== undefined ? (
                <CodeBlock
                  title={`只读历史差异 · ${selectedHistoryCandidateId}`}
                  language="diff"
                >
                  {historicalDiffQuery.data || '(空差异)'}
                </CodeBlock>
              ) : null
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent aria-label="确认批准写入">
          <DialogHeader>
            <DialogTitle>确认批准并写入</DialogTitle>
            <DialogDescription>
              即将把候选 {detail.snapshot.candidateId}（版本 r
              {detail.snapshot.revision}）写入目标工作区：
              {detail.workspace.path}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={approveMutation.isPending}
              onClick={() => setConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              disabled={approveMutation.isPending}
              onClick={() =>
                approveMutation.mutate(
                  onlyMissingVerifier && allowManualUnverified,
                )
              }
            >
              确认写入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
