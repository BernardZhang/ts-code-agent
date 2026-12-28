import {
  AlertTriangle,
  CheckCircle2,
  FileDiff,
  PackageCheck,
  Play,
  ShieldAlert,
  Undo2,
} from 'lucide-react';
import {
  ActionKind,
  ExecutionMode,
  GrantScope,
  TurnItemKind,
  TurnItemStatus,
  TurnStatus,
  type ActionInput,
  type ConversationSnapshot,
  type TurnItem,
} from '../../../src/ui-contract.js';
import { CodeBlock } from '../../components/ai-elements/index.js';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '../../components/ui/index.js';
import { writeDraggedReferencePath } from '../../lib/drag-reference.js';
import { InspectorTab, type Selection } from '../inspector/Inspector.js';

const SAFE_SHELL_ARG_RE = /^[A-Za-z0-9_./:=,@%+-]+$/u;

function formatShellCommand(argv: readonly string[]): string {
  return argv
    .map((arg) => {
      if (arg.length === 0) {
        return "''";
      }
      if (SAFE_SHELL_ARG_RE.test(arg)) {
        return arg;
      }
      return `'${arg.replaceAll("'", "'\\''")}'`;
    })
    .join(' ');
}

export interface TurnEvidenceProps {
  snapshot: ConversationSnapshot;
  item: TurnItem;
  activeSelection?: Selection | null;
  open: (selection: Selection) => void;
  act: (input: ActionInput) => void;
}

export function TurnEvidence({
  snapshot,
  item,
  activeSelection,
  open,
  act,
}: TurnEvidenceProps) {
  const { current, active, executionMode, writable } = snapshot.conversation;
  if (!current || !('candidateId' in item.data)) {
    return null;
  }
  const same =
    current.taskId === item.data.taskId &&
    current.candidateId === item.data.candidateId;
  const enabled = same && writable && !active;
  const command = {
    requestId: crypto.randomUUID(),
    sourceItemId: item.itemId,
    expected: current,
  };

  switch (item.kind) {
    case TurnItemKind.CHANGE: {
      const isChangeCardActive =
        activeSelection?.tab === InspectorTab.DIFF &&
        activeSelection.item?.itemId === item.itemId &&
        !activeSelection.path;
      return (
        <Card
          data-evidence-active={isChangeCardActive ? 'true' : undefined}
          className="border-border bg-surface-subtle transition-colors"
        >
          <CardHeader className="flex flex-row items-center justify-between gap-2 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <FileDiff
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-accent"
              />
              <CardTitle className="text-xs font-semibold">
                候选变更 · {item.data.files.length} 个文件
              </CardTitle>
              {!same ? <Badge variant="outline">历史候选</Badge> : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => open({ tab: InspectorTab.DIFF, item })}
              >
                查看变更
              </Button>
              {enabled && executionMode === ExecutionMode.ISOLATED_REVIEW ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => act({ ...command, kind: ActionKind.VERIFY })}
                >
                  <Play aria-hidden="true" className="h-3 w-3" />
                  验证
                </Button>
              ) : null}
            </div>
          </CardHeader>
          {item.data.files.length > 0 ? (
            <CardContent className="border-t border-border px-2 py-1.5">
              <div className="flex flex-col gap-0.5">
                {item.data.files.map((file) => {
                  const isFileActive =
                    activeSelection?.tab === InspectorTab.DIFF &&
                    activeSelection.path === file.path &&
                    (!activeSelection.item ||
                      activeSelection.item.itemId === item.itemId);
                  return (
                    <button
                      key={file.path}
                      type="button"
                      draggable
                      onDragStart={(event) =>
                        writeDraggedReferencePath(event.dataTransfer, file.path)
                      }
                      data-evidence-active={isFileActive ? 'true' : undefined}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left font-mono text-xs transition-colors hover:bg-surface-muted"
                      onClick={() =>
                        open({ tab: InspectorTab.DIFF, item, path: file.path })
                      }
                    >
                      <span className="flex-1 truncate text-foreground">
                        {file.path}
                      </span>
                      <span className="text-success">
                        {file.added === null ? '—' : `+${file.added}`}
                      </span>
                      <span className="text-destructive">
                        {file.removed === null ? '—' : `−${file.removed}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          ) : null}
        </Card>
      );
    }

    case TurnItemKind.WRITE: {
      const { checkpointId, writtenPaths, conflictPath } = item.data;
      const undone = snapshot.turns.some((turn) =>
        turn.items.some(
          (entry) =>
            entry.kind === TurnItemKind.UNDO &&
            entry.status === TurnItemStatus.SUCCEEDED &&
            entry.data.checkpointIds.includes(checkpointId),
        ),
      );
      return (
        <div
          className={
            conflictPath
              ? 'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive-surface px-3.5 py-2.5 text-xs text-destructive'
              : 'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-subtle px-3.5 py-2.5 text-xs text-foreground'
          }
        >
          <div className="flex min-w-0 items-center gap-2">
            {conflictPath ? (
              <AlertTriangle
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0"
              />
            ) : (
              <CheckCircle2
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-success"
              />
            )}
            <Badge
              variant={
                conflictPath ? 'destructive' : undone ? 'outline' : 'success'
              }
            >
              {conflictPath ? '写入冲突' : undone ? '已撤销' : '已写入'}
            </Badge>
            <span className="truncate font-mono">
              {conflictPath ? conflictPath : writtenPaths.join('、')}
            </span>
          </div>
          {enabled && !undone && !conflictPath ? (
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  act({ ...command, kind: ActionKind.UNDO, checkpointId })
                }
              >
                <Undo2 aria-hidden="true" className="h-3 w-3" />
                撤销本轮
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => act({ ...command, kind: ActionKind.VERIFY })}
              >
                <Play aria-hidden="true" className="h-3 w-3" />
                重新验证
              </Button>
            </div>
          ) : null}
        </div>
      );
    }

    case TurnItemKind.AUTHORIZATION: {
      const { challenge } = item.data;
      const awaiting =
        same &&
        writable &&
        active?.status === TurnStatus.WAITING_AUTHORIZATION &&
        item.status === TurnItemStatus.WAITING;
      return (
        <Card className="border-warning/40 bg-warning-surface">
          <CardHeader className="flex flex-row items-center justify-between gap-2 px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <ShieldAlert
                aria-hidden="true"
                className="h-4 w-4 text-warning"
              />
              <CardTitle className="text-xs font-semibold text-foreground">
                命令执行授权
              </CardTitle>
              <Badge variant="outline">{challenge.channel}</Badge>
            </div>
            {!awaiting ? (
              <Badge
                variant={
                  item.status === TurnItemStatus.SUCCEEDED
                    ? 'success'
                    : item.status === TurnItemStatus.DECLINED
                      ? 'destructive'
                      : 'secondary'
                }
              >
                {item.status === TurnItemStatus.DECLINED
                  ? '已拒绝'
                  : item.status === TurnItemStatus.SUCCEEDED
                    ? '已授权'
                    : '授权已失效'}
              </Badge>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-2 px-3.5 pb-3 text-xs">
            <p className="font-mono text-muted-foreground">
              目录：{challenge.cwd}
            </p>
            <CodeBlock title="执行命令" language="sh">
              {formatShellCommand(challenge.argv)}
            </CodeBlock>
            {challenge.scriptPreview ? (
              <CodeBlock title="脚本预览">{challenge.scriptPreview}</CodeBlock>
            ) : null}
            {awaiting ? (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  size="sm"
                  onClick={() =>
                    act({
                      ...command,
                      kind: ActionKind.AUTHORIZE,
                      challengeId: challenge.challengeId,
                      scope: GrantScope.ONCE,
                    })
                  }
                >
                  单次授权
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    act({
                      ...command,
                      kind: ActionKind.AUTHORIZE,
                      challengeId: challenge.challengeId,
                      scope: GrantScope.PROJECT,
                    })
                  }
                >
                  记住本项目
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    act({
                      ...command,
                      kind: ActionKind.DECLINE,
                      challengeId: challenge.challengeId,
                    })
                  }
                >
                  拒绝
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      );
    }

    case TurnItemKind.VALIDATION: {
      const passed = item.data.exitCode === 0;
      return (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-subtle px-3.5 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Badge
              variant={
                item.data.exitCode === null
                  ? 'secondary'
                  : passed
                    ? 'success'
                    : 'destructive'
              }
            >
              {item.data.exitCode === null
                ? '验证'
                : passed
                  ? '验证通过'
                  : `退出码 ${item.data.exitCode}`}
            </Badge>
            <span className="truncate text-foreground">
              {item.data.summary}
            </span>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => open({ tab: InspectorTab.VALIDATION, item })}
          >
            查看验证
          </Button>
        </div>
      );
    }

    case TurnItemKind.UNDO:
      return (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-subtle px-3 py-2 text-xs">
          <Undo2
            aria-hidden="true"
            className="h-3.5 w-3.5 text-muted-foreground"
          />
          <Badge variant={item.data.conflictPath ? 'destructive' : 'secondary'}>
            {item.data.conflictPath ? '撤销冲突' : '已撤销'}
          </Badge>
          <span className="truncate font-mono text-muted-foreground">
            {item.data.conflictPath
              ? item.data.conflictPath
              : item.data.restoredPaths.join('、')}
          </span>
        </div>
      );

    case TurnItemKind.DELIVERY:
      return (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-subtle px-3 py-2 text-xs">
          <PackageCheck
            aria-hidden="true"
            className="h-3.5 w-3.5 text-success"
          />
          <Badge variant="success">交付状态</Badge>
          <span className="font-mono text-foreground">{item.data.status}</span>
        </div>
      );

    default:
      return null;
  }
}
