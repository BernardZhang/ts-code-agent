import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Columns2, Maximize2, Minimize2, X } from 'lucide-react';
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
import { queryKeys } from '../../api/query-keys.js';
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
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  ResizeDirection,
  ResizeHandle,
} from '../../components/ui/index.js';
import {
  getInspectorWidthClass,
  INSPECTOR_WIDTH_DEFAULT,
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  INSPECTOR_WIDTH_STEP,
  readInspectorWidth,
  saveInspectorWidth,
} from '../../lib/pane-widths.js';
import { cn } from '../../lib/utils.js';
import { ExplorerPanel } from '../explorer/ExplorerPanel.js';
import { formatTabLabel } from '../explorer/patch-stats.js';
import { useCandidateFilesQuery } from '../explorer/queries.js';
import { DiffViewer, SpotlightState } from './DiffViewer.js';

export { SpotlightState };

export enum InspectorTab {
  DIFF = '变更',
  FILES = '文件',
  VALIDATION = '验证',
}

enum InspectorWidthMode {
  STANDARD = 'standard',
  WIDE = 'wide',
  FULL = 'full',
}

const NEXT_WIDTH_MODE: Record<InspectorWidthMode, InspectorWidthMode> = {
  [InspectorWidthMode.STANDARD]: InspectorWidthMode.WIDE,
  [InspectorWidthMode.WIDE]: InspectorWidthMode.FULL,
  [InspectorWidthMode.FULL]: InspectorWidthMode.STANDARD,
};

const WIDTH_MODE_LABEL: Record<InspectorWidthMode, string> = {
  [InspectorWidthMode.STANDARD]: '切换宽屏检查器',
  [InspectorWidthMode.WIDE]: '最大化检查器',
  [InspectorWidthMode.FULL]: '恢复标准宽度检查器',
};

export interface Selection {
  tab: InspectorTab;
  item?: TurnItem;
  path?: string;
  spotlightToken?: string;
}

export interface InspectorProps {
  host: HostClient;
  workspace: Workspace | null;
  snapshot: ConversationSnapshot;
  selection: Selection | null;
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

const FILE_TAB_PREFIX = 'path:';
export function Inspector(props: InspectorProps) {
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const { selection } = props;
  if (!selection) {
    return null;
  }
  if (
    selection.tab === InspectorTab.FILES &&
    selection.path &&
    !openTabs.includes(selection.path)
  ) {
    setOpenTabs([...openTabs, selection.path]);
  }
  return (
    <InspectorView
      {...props}
      selection={selection}
      openTabs={openTabs}
      setOpenTabs={setOpenTabs}
    />
  );
}

function InspectorView({
  openTabs,
  setOpenTabs,
  host,
  workspace,
  snapshot,
  selection,
  select,
  close,
  approve,
  loadOutput,
}: InspectorProps & {
  selection: Selection;
  openTabs: string[];
  setOpenTabs: (paths: string[]) => void;
}) {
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
  const selectedFile =
    tab === InspectorTab.FILES ? (selection.path ?? null) : null;
  function selectFile(path: string | null) {
    select({ tab: InspectorTab.FILES, ...(path ? { path } : {}) });
  }
  function closeFile(path: string) {
    const next = openTabs.filter((value) => value !== path);
    setOpenTabs(next);
    if (selectedFile === path) {
      selectFile(
        next[Math.min(openTabs.indexOf(path), next.length - 1)] ?? null,
      );
    }
  }
  const activeTab = selectedFile ? FILE_TAB_PREFIX + selectedFile : tab;
  const [confirm, setConfirm] = useState(false);
  const [widthMode, setWidthMode] = useState<InspectorWidthMode>(
    InspectorWidthMode.STANDARD,
  );
  const [inspectorWidth, setInspectorWidth] = useState<number>(() =>
    readInspectorWidth(),
  );
  const [activeSpotlightToken, setActiveSpotlightToken] = useState<
    string | null
  >(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const token = selection.spotlightToken;
    if (!token || !selection.path) {
      setActiveSpotlightToken(null);
      return;
    }
    setActiveSpotlightToken(token);
    const timer = window.setTimeout(() => {
      setActiveSpotlightToken((currentToken) =>
        currentToken === token ? null : currentToken,
      );
    }, 1200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [selection.spotlightToken, selection.path, tab]);

  const task = useQuery<TaskDetail>({
    queryKey: queryKeys.inspectTask(taskId, snapshot.seq),
    placeholderData: (previous) =>
      previous?.snapshot.candidateId === candidateId ? previous : undefined,
    enabled: Boolean(taskId && current),
    queryFn: ({ signal }) => host.getTask(taskId!, signal),
  });

  const currentFiles = useCandidateFilesQuery(
    host,
    current ? taskId : null,
    candidateId,
  );
  const historical = useQuery({
    queryKey: queryKeys.inspectDiff(taskId, candidateId, current),
    enabled: Boolean(
      taskId && candidateId && !current && tab === InspectorTab.DIFF,
    ),
    queryFn: async ({ signal }) => ({
      patch: await host.getHistoricalDiff(taskId!, candidateId!, signal),
      files: [],
      candidateId,
    }),
  });
  const diff = current ? currentFiles.data : historical.data;
  const details = current ? currentFiles.data?.reviewDetails : undefined;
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
      await cache.invalidateQueries({
        queryKey: queryKeys.inspectTask(taskId),
      });
      setPending(null);
    }
  };

  useEffect(() => {
    if (tab === InspectorTab.DIFF && selection.path && diff) {
      const start = diff.files.find(
        (entry) => entry.path === selection.path,
      )?.start;
      if (start !== undefined) {
        panel.current
          ?.querySelector(`[data-line="${start}"]`)
          ?.scrollIntoView({ block: 'start' });
      }
    }
  }, [selection.path, selection.spotlightToken, diff, tab]);

  const validationItem =
    item?.kind === TurnItemKind.VALIDATION
      ? item
      : snapshot.turns
          .flatMap((turn) => turn.items)
          .reverse()
          .find(
            (entry) =>
              entry.kind === TurnItemKind.VALIDATION &&
              entry.data.taskId === taskId &&
              entry.data.candidateId === candidateId,
          );
  const report =
    validationItem?.kind === TurnItemKind.VALIDATION
      ? validationItem.data
      : null;
  const fileCount =
    currentFiles.data?.files.length ??
    (item?.kind === TurnItemKind.CHANGE ? item.data.files.length : 0);
  const output = useQuery({
    queryKey: queryKeys.validationOutput(report?.taskId, report?.attemptId),
    enabled: Boolean(report && tab === InspectorTab.VALIDATION),
    queryFn: () => loadOutput(report!.taskId, report!.attemptId),
    retry: false,
  });

  const verification = taskDetail?.snapshot.verification;
  const readiness = taskDetail?.deliveryReadiness;
  const errorMessage =
    error ||
    (current ? currentFiles.error : historical.error)?.message ||
    task.error?.message;
  const effectiveWorkspace = taskDetail?.workspace ?? workspace;

  return (
    <>
      {widthMode !== InspectorWidthMode.FULL ? (
        <ResizeHandle
          label="调整检查器宽度"
          value={inspectorWidth}
          min={INSPECTOR_WIDTH_MIN}
          max={INSPECTOR_WIDTH_MAX}
          step={INSPECTOR_WIDTH_STEP}
          defaultValue={INSPECTOR_WIDTH_DEFAULT}
          direction={ResizeDirection.LEFT}
          onChange={(next) => {
            if (widthMode !== InspectorWidthMode.STANDARD) {
              setWidthMode(InspectorWidthMode.STANDARD);
            }
            setInspectorWidth(next);
          }}
          onCommit={saveInspectorWidth}
          className="hidden xl:flex"
        />
      ) : null}
      <aside
        ref={panel}
        aria-label="详情"
        className={cn(
          'workbench-inspector flex min-h-0 flex-col border-l border-border bg-surface xl:border-l-0',
          widthMode === InspectorWidthMode.STANDARD &&
            getInspectorWidthClass(inspectorWidth),
          widthMode === InspectorWidthMode.WIDE && 'workbench-inspector--wide',
          widthMode === InspectorWidthMode.FULL && 'workbench-inspector--full',
        )}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            close();
          }
        }}
      >
        <Tabs
          value={activeTab}
          className="min-h-0 flex-1"
          onValueChange={(value) => {
            if (value.startsWith(FILE_TAB_PREFIX)) {
              selectFile(value.slice(FILE_TAB_PREFIX.length));
            } else if (value === InspectorTab.FILES) {
              selectFile(null);
            } else if (
              value === InspectorTab.DIFF ||
              value === InspectorTab.VALIDATION
            ) {
              select({ tab: value, ...(item ? { item } : {}) });
            }
          }}
        >
          <div className="flex shrink-0 items-center gap-1 border-b border-border px-2">
            <TabsList aria-label="检查器视图" className="min-w-0 border-0">
              <TabsTrigger value={InspectorTab.DIFF}>
                {InspectorTab.DIFF}
                {fileCount > 0 && (
                  <Badge variant="secondary">{fileCount}</Badge>
                )}
              </TabsTrigger>
              {(tab === InspectorTab.VALIDATION ||
                report ||
                verification?.report ||
                taskDetail?.direct?.output) && (
                <TabsTrigger value={InspectorTab.VALIDATION}>
                  {InspectorTab.VALIDATION}
                </TabsTrigger>
              )}
              {openTabs.length === 0 && (
                <TabsTrigger value={InspectorTab.FILES}>
                  {InspectorTab.FILES}
                </TabsTrigger>
              )}
              {openTabs.map((path) => (
                <TabsTrigger
                  key={path}
                  value={FILE_TAB_PREFIX + path}
                  title={path}
                  closeLabel={`关闭 ${path}`}
                  onClose={() => closeFile(path)}
                >
                  {formatTabLabel(path, openTabs)}
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="ml-auto flex items-center gap-1">
              <Button
                size="icon"
                variant="ghost"
                aria-label={WIDTH_MODE_LABEL[widthMode]}
                title={WIDTH_MODE_LABEL[widthMode]}
                onClick={() => setWidthMode((prev) => NEXT_WIDTH_MODE[prev])}
              >
                {widthMode === InspectorWidthMode.FULL ? (
                  <Minimize2 aria-hidden="true" className="h-3.5 w-3.5" />
                ) : widthMode === InspectorWidthMode.WIDE ? (
                  <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
                ) : (
                  <Columns2 aria-hidden="true" className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label="关闭检查器"
                onClick={close}
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
                关闭
              </Button>
            </div>
          </div>

          {errorMessage ? (
            <div
              role="alert"
              className="border-b border-destructive/30 bg-destructive-surface px-3 py-2 text-xs text-destructive"
            >
              {errorMessage}
            </div>
          ) : null}

          <TabsContent
            value={activeTab}
            className="flex flex-col overflow-hidden"
          >
            {tab === InspectorTab.FILES ? (
              <div
                data-spotlight={
                  selectedFile &&
                  activeSpotlightToken !== null &&
                  activeSpotlightToken === selection.spotlightToken
                    ? SpotlightState.ACTIVE
                    : undefined
                }
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <ExplorerPanel
                  client={host}
                  workspace={effectiveWorkspace}
                  projectId={conversation.projectId}
                  taskId={taskId ?? null}
                  candidateId={candidateId ?? null}
                  selectedFile={selectedFile}
                  hideTabs
                  onSelectFile={selectFile}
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
                      <DiffViewer
                        patch={diff.patch}
                        files={diff.files}
                        reviewDetails={details}
                        reviewable={reviewable}
                        reviewItemIds={taskDetail?.snapshot.reviewItemIds}
                        reviewedItemIds={taskDetail?.snapshot.reviewedItemIds}
                        pendingReviewId={pending}
                        spotlightPath={
                          activeSpotlightToken !== null &&
                          activeSpotlightToken === selection.spotlightToken
                            ? (selection.path ?? null)
                            : null
                        }
                        spotlightToken={
                          activeSpotlightToken !== null &&
                          activeSpotlightToken === selection.spotlightToken
                            ? activeSpotlightToken
                            : null
                        }
                        onToggleReview={(reviewId) => void toggle(reviewId)}
                        onJumpToLine={(line) => {
                          panel.current
                            ?.querySelector(`[data-line="${line}"]`)
                            ?.scrollIntoView({ block: 'start' });
                        }}
                      />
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
                                report.exitCode === 0
                                  ? 'success'
                                  : 'destructive'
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
                      <CodeBlock title="验证输出">
                        {output.data.output}
                      </CodeBlock>
                    ) : null}
                    {current &&
                    !report &&
                    (verification?.report?.output ||
                      taskDetail?.direct?.output) ? (
                      <CodeBlock title="当前验证输出">
                        {verification?.report?.output ??
                          taskDetail?.direct?.output}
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
          </TabsContent>
        </Tabs>
        {tab === InspectorTab.DIFF && reviewable && readiness && taskDetail ? (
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
    </>
  );
}
