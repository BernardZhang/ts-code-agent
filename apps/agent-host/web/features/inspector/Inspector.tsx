import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  ExecutionMode,
  TurnItemKind,
  type ConversationSnapshot,
  type TaskDetail,
  type TurnItem,
} from '../../../src/ui-contract.js';
import type { Workspace } from '../../../src/workspace-contract.js';
import type { HostClient } from '../../api/host-client.js';
import { CodeBlock } from '../../components/ai-elements/index.js';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/index.js';
import { cn } from '../../lib/utils.js';
import { ExplorerPanel } from '../explorer/ExplorerPanel.js';

export enum InspectorTab {
  DIFF = '变更 Diff',
  FILES = '文件',
  VALIDATION = '验证',
}

export interface Selection {
  tab: InspectorTab;
  item?: TurnItem;
  path?: string;
}

export interface InspectorProps {
  host: HostClient;
  workspace: Workspace | null;
  snapshot: ConversationSnapshot;
  selection: Selection;
  select: (value: Selection) => void;
  close: () => void;
  loadOutput: (
    taskId: string,
    attemptId: string,
  ) => Promise<{ output: string }>;
  approve: (
    patchDigest: string,
    attemptId: string | null,
    allowUnverified: boolean,
  ) => void;
}

export function Inspector({
  host,
  workspace,
  snapshot,
  selection,
  select,
  close,
  approve,
  loadOutput,
}: InspectorProps) {
  const cache = useQueryClient();
  const { conversation } = snapshot;
  const { item, tab } = selection;
  const binding =
    item && 'candidateId' in item.data ? item.data : conversation.current;
  const current = Boolean(
    binding &&
      binding.candidateId === conversation.current?.candidateId &&
      binding.taskId === conversation.current.taskId,
  );
  const taskId = binding?.taskId;
  const candidateId = binding?.candidateId;
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [selectedFile, setSelectedFile] = useState<string | null>(
    selection.path ?? null,
  );
  const [confirm, setConfirm] = useState(false);
  const panel = useRef<HTMLElement>(null);

  const task = useQuery<TaskDetail>({
    queryKey: ['inspect-task', taskId, snapshot.seq],
    placeholderData: (previous) =>
      previous?.snapshot.candidateId === candidateId ? previous : undefined,
    enabled: Boolean(taskId && current),
    queryFn: ({ signal }) => host.getTask(taskId!, signal),
  });

  const files = useQuery({
    queryKey: ['inspect-diff', taskId, candidateId, current],
    enabled: Boolean(taskId && tab === InspectorTab.DIFF),
    queryFn: async ({ signal }) => {
      if (!current) {
        return {
          patch: await host.getHistoricalDiff(taskId!, candidateId!, signal),
          files: [],
          candidateId: candidateId!,
        };
      }
      const diff = await host.getCandidateFiles(taskId!, signal);
      if (diff.candidateId !== candidateId) {
        throw new Error('候选已更新，请重新打开差异');
      }
      return diff;
    },
  });

  const diff = files.data;
  const details =
    diff && 'reviewDetails' in diff ? diff.reviewDetails : undefined;
  const taskDetail = task.data;
  const reviewable =
    current &&
    conversation.executionMode === ExecutionMode.ISOLATED_REVIEW &&
    Boolean(taskDetail) &&
    !conversation.active &&
    conversation.writable;

  const toggle = async (reviewId: string) => {
    if (!taskDetail || pending) {
      return;
    }
    setPending(reviewId);
    setError('');
    try {
      await host.review(
        taskDetail.taskId,
        taskDetail.snapshot.revision,
        reviewId,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '审阅失败');
    } finally {
      await cache.invalidateQueries({ queryKey: ['inspect-task', taskId] });
      setPending(null);
    }
  };

  useEffect(() => {
    if (selection.path && diff) {
      const start = diff.files.find(
        (entry) => entry.path === selection.path,
      )?.start;
      if (start !== undefined) {
        panel.current
          ?.querySelector(`[data-line="${start}"]`)
          ?.scrollIntoView({ block: 'start' });
      }
    }
  }, [selection.path, diff]);

  const report = item?.kind === TurnItemKind.VALIDATION ? item.data : null;
  const output = useQuery({
    queryKey: ['validation', report?.taskId, report?.attemptId],
    enabled: Boolean(report && tab === InspectorTab.VALIDATION),
    queryFn: () => loadOutput(report!.taskId, report!.attemptId),
    retry: false,
  });

  const verification = taskDetail?.snapshot.verification;
  const readiness = taskDetail?.deliveryReadiness;
  const errorMessage = error || files.error?.message || task.error?.message;
  const effectiveWorkspace = taskDetail?.workspace ?? workspace;

  return (
    <aside
      ref={panel}
      aria-label="详情"
      className="workbench-inspector flex min-h-0 flex-col border-l border-border bg-surface"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          close();
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border bg-surface-subtle px-3 py-2">
        <div
          role="tablist"
          aria-label="检查器视图"
          className="flex items-center gap-1"
        >
          {Object.values(InspectorTab).map((value) => (
            <Button
              key={value}
              size="sm"
              variant={tab === value ? 'secondary' : 'ghost'}
              aria-pressed={tab === value}
              onClick={() => select({ ...selection, tab: value })}
            >
              {value}
            </Button>
          ))}
        </div>
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          aria-label="关闭检查器"
          onClick={close}
        >
          <X aria-hidden="true" className="h-3.5 w-3.5" />
          关闭
        </Button>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="border-b border-destructive/30 bg-destructive-surface px-3 py-2 text-xs text-destructive"
        >
          {errorMessage}
        </div>
      ) : null}

      {tab === InspectorTab.FILES ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ExplorerPanel
            client={host}
            workspace={effectiveWorkspace}
            projectId={conversation.projectId}
            taskId={taskId ?? null}
            candidateId={candidateId ?? null}
            selectedFile={selectedFile}
            onSelectFile={setSelectedFile}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          {tab === InspectorTab.DIFF ? (
            <div className="space-y-2">
              {!binding ? (
                <p className="rounded-lg border border-dashed border-border bg-surface-subtle p-4 text-center text-xs text-muted-foreground">
                  选择一轮变更以查看差异
                </p>
              ) : null}
              {binding && !current ? (
                <div className="flex items-center gap-2">
                  <Badge variant="outline">历史候选 · 只读</Badge>
                </div>
              ) : null}
              {diff ? (
                <div className="overflow-x-auto rounded-lg border border-border bg-surface font-mono text-xs leading-5">
                  {diff.patch.split('\n').map((line, index) => {
                    const hunk = details?.find((entry) => entry.line === index);
                    const legacy = diff.files.find(
                      (entry) => entry.start === index,
                    );
                    const reviewId =
                      hunk?.id ??
                      (!details &&
                      legacy &&
                      taskDetail?.snapshot.reviewItemIds.includes(legacy.path)
                        ? legacy.path
                        : undefined);
                    const isReviewed =
                      reviewId && taskDetail
                        ? pending === reviewId
                          ? !taskDetail.snapshot.reviewedItemIds.includes(
                              reviewId,
                            )
                          : taskDetail.snapshot.reviewedItemIds.includes(
                              reviewId,
                            )
                        : false;
                    return (
                      <div
                        data-line={index}
                        key={index}
                        className={cn(
                          'flex items-start gap-2 whitespace-pre px-2.5 py-0.5',
                          line.startsWith('+') && !line.startsWith('+++')
                            ? 'bg-success-surface/70 text-success'
                            : line.startsWith('-') && !line.startsWith('---')
                              ? 'bg-destructive-surface/70 text-destructive'
                              : line.startsWith('@@')
                                ? 'bg-surface-muted font-medium text-accent'
                                : 'text-foreground',
                        )}
                      >
                        {reviewable && reviewId && taskDetail ? (
                          <input
                            type="checkbox"
                            className="mt-1 shrink-0 accent-primary"
                            aria-label={`审阅 ${hunk?.path ?? legacy?.path ?? ''} ${hunk?.header ?? '文件'}`}
                            disabled={Boolean(pending)}
                            checked={isReviewed}
                            onChange={() => void toggle(reviewId)}
                          />
                        ) : null}
                        <span>{line || ' '}</span>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === InspectorTab.VALIDATION ? (
            <div className="space-y-3">
              {report ? (
                <Card>
                  <CardHeader className="px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-xs font-semibold">
                        {report.summary}
                      </CardTitle>
                      <Badge
                        variant={
                          report.exitCode === 0 ? 'success' : 'destructive'
                        }
                      >
                        退出码 {report.exitCode ?? '—'}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-2 border-t border-border px-3.5 py-2.5 text-xs text-muted-foreground">
                    <p className="font-mono">
                      {report.channel} · {report.argv.join(' ')}
                    </p>
                    <p>耗时：{report.elapsedMs ?? '—'} ms</p>
                  </CardContent>
                </Card>
              ) : null}
              {report && output.data?.output ? (
                <CodeBlock title="验证输出">{output.data.output}</CodeBlock>
              ) : null}
              {current &&
              !report &&
              (verification?.report?.output || taskDetail?.direct?.output) ? (
                <CodeBlock title="当前验证输出">
                  {verification?.report?.output ?? taskDetail?.direct?.output}
                </CodeBlock>
              ) : null}
              {!report && !verification && !taskDetail?.direct ? (
                <p className="rounded-lg border border-dashed border-border bg-surface-subtle p-4 text-center text-xs text-muted-foreground">
                  尚无验证结果
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {reviewable && readiness && taskDetail ? (
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-surface-subtle px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">已审阅</span>
            <Badge
              variant={
                taskDetail.snapshot.reviewedItemIds.length ===
                taskDetail.snapshot.reviewItemIds.length
                  ? 'success'
                  : 'secondary'
              }
            >
              {taskDetail.snapshot.reviewedItemIds.length} /{' '}
              {taskDetail.snapshot.reviewItemIds.length}
            </Badge>
          </div>
          <Button
            size="sm"
            disabled={
              !taskDetail.snapshot.patchDigest ||
              !readiness.ready ||
              Boolean(pending)
            }
            onClick={() => setConfirm(true)}
          >
            批准交付
          </Button>
          <Dialog open={confirm} onOpenChange={setConfirm}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>确认批准交付</DialogTitle>
                <DialogDescription>
                  即将交付当前候选 {candidateId}，请确认已完成变更审阅。
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setConfirm(false)}>
                  取消
                </Button>
                <Button
                  onClick={() => {
                    setConfirm(false);
                    if (taskDetail.snapshot.patchDigest) {
                      approve(
                        taskDetail.snapshot.patchDigest,
                        verification?.attemptId ?? null,
                        !verification,
                      );
                    }
                  }}
                >
                  确认交付
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </footer>
      ) : null}
    </aside>
  );
}
