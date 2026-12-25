import { randomUUID } from 'node:crypto';
import {
  readCandidateDiffSummary,
  resolveCommitTree,
  runCandidateGit,
} from '@ts-code-agent/code-agent';
import { ChangeKind } from '../workspace-contract.js';
import {
  DirectAction,
  DirectCheckpointStatus,
  DirectValidationStatus,
  ExecutionMode,
  IntentStatus,
  ValidationChannel,
} from '../ui-contract.js';
import type { TaskStateStore } from '../task-state.js';
import type { DeliveryIntentStore } from '../delivery-intents.js';
import {
  ActionKind,
  TurnItemKind,
  TurnItemStatus,
  type ActionInput,
  type Binding,
  type TurnItem,
} from './contract.js';

export function actionCommand(
  input: ActionInput,
  item: TurnItem,
  tasks: TaskStateStore,
  intents: DeliveryIntentStore,
) {
  const { taskId, revision, candidateId } = input.expected;
  if (
    !('candidateId' in item.data) ||
    item.data.taskId !== taskId ||
    item.data.candidateId !== candidateId
  ) {
    return;
  }
  const task = tasks.read(taskId);
  const direct =
    tasks.getTaskExecutionMode(taskId).executionMode === ExecutionMode.DIRECT;
  const base = '/api/tasks/' + taskId + '/';
  const payload = { requestId: input.requestId, revision };
  switch (input.kind) {
    case ActionKind.AUTHORIZE:
    case ActionKind.DECLINE:
      if (
        !direct ||
        item.kind !== TurnItemKind.AUTHORIZATION ||
        item.status !== TurnItemStatus.WAITING ||
        item.data.challenge.challengeId !== input.challengeId ||
        tasks.getDirectValidationReport(taskId)?.challenge?.challengeId !==
          input.challengeId
      ) {
        return;
      }
      return {
        path: base + 'direct',
        body: {
          ...payload,
          action:
            input.kind === ActionKind.AUTHORIZE
              ? DirectAction.AUTHORIZE
              : DirectAction.DECLINE,
          challengeId: input.challengeId,
          ...(input.kind === ActionKind.AUTHORIZE
            ? { scope: input.scope }
            : {}),
        },
      };
    case ActionKind.UNDO:
    case ActionKind.RESUME:
      if (
        !direct ||
        item.kind !== TurnItemKind.WRITE ||
        item.data.checkpointId !== input.checkpointId ||
        tasks.latestDirectCheckpoint(taskId)?.checkpointId !==
          input.checkpointId
      ) {
        return;
      }
      return {
        path: base + 'direct',
        body: {
          ...payload,
          action:
            input.kind === ActionKind.UNDO
              ? DirectAction.UNDO
              : DirectAction.RESUME,
          checkpointId: input.checkpointId,
        },
      };
    case ActionKind.VERIFY:
      if (
        direct
          ? item.kind !== TurnItemKind.WRITE ||
            item.data.checkpointId !==
              tasks.latestDirectCheckpoint(taskId)?.checkpointId
          : item.kind !== TurnItemKind.CHANGE
      ) {
        return;
      }
      return direct
        ? {
            path: base + 'direct',
            body: { ...payload, action: DirectAction.VERIFY },
          }
        : { path: base + 'verify', body: { revision } };
    case ActionKind.APPROVE:
      if (
        direct ||
        item.kind !== TurnItemKind.CHANGE ||
        task.snapshot.patchDigest !== input.patchDigest ||
        (task.snapshot.verification?.attemptId ?? null) !== input.attemptId
      ) {
        return;
      }
      return {
        path: base + 'approve',
        body: { ...payload, allowUnverified: input.allowUnverified },
      };
    case ActionKind.RESUME_DELIVERY:
    case ActionKind.WITHDRAW_DELIVERY:
      if (
        direct ||
        item.kind !== TurnItemKind.DELIVERY ||
        item.data.deliveryId !== input.deliveryId ||
        intents.latest(taskId)?.requestId !== input.deliveryId
      ) {
        return;
      }
      return {
        path:
          base +
          (input.kind === ActionKind.RESUME_DELIVERY
            ? 'resume-delivery'
            : 'withdraw-delivery'),
        body: { revision },
      };
  }
}

export async function changeEvidence(
  tasks: TaskStateStore,
  binding: Binding,
  previousTree?: string,
): Promise<TurnItem> {
  const task = tasks.read(binding.taskId);
  const checkpoint = tasks.latestDirectCheckpoint(binding.taskId);
  const afterTree = task.snapshot.tree;
  const beforeTree =
    (checkpoint
      ? (
          await runCandidateGit(
            task.root,
            ['rev-parse', '--verify', checkpoint.beforeTree + '^{tree}'],
            { maxBuffer: 1024 },
          )
        )
          .toString('ascii')
          .trim()
      : undefined) ??
    previousTree ??
    (await resolveCommitTree(task.root, task.parent));
  const changes = await readCandidateDiffSummary(
    task.root,
    beforeTree,
    afterTree,
  );
  const stats = await runCandidateGit(
    task.root,
    [
      'diff',
      '--numstat',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      beforeTree,
      afterTree,
      '--',
    ],
    { maxBuffer: 2 * 1024 * 1024 },
  );
  const counts = new Map<string, [number | null, number | null]>();
  for (const entry of stats.toString('utf8').split('\0')) {
    const fields = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/u.exec(entry);
    if (fields) {
      counts.set(fields[3]!, [
        fields[1] === '-' ? null : Number(fields[1]),
        fields[2] === '-' ? null : Number(fields[2]),
      ]);
    }
  }
  return {
    itemId: randomUUID(),
    ordinal: 1,
    kind: TurnItemKind.CHANGE,
    status: TurnItemStatus.SUCCEEDED,
    data: {
      ...binding,
      beforeTree,
      afterTree,
      files: changes.map((file) => {
        const [added, removed] = counts.get(file.path) ?? [null, null];
        return {
          path: file.path,
          kind: !file.before
            ? ChangeKind.ADD
            : !file.after
              ? ChangeKind.DELETE
              : ChangeKind.MODIFY,
          added,
          removed,
        };
      }),
    },
  };
}

export function directEvidence(
  tasks: TaskStateStore,
  binding: Binding,
  known: TurnItem[],
): TurnItem[] {
  const checkpoint = tasks.latestDirectCheckpoint(binding.taskId);
  if (!checkpoint) {
    return [];
  }
  const items: TurnItem[] = [];
  if (
    !known.some(
      (item) =>
        item.kind === TurnItemKind.WRITE &&
        item.data.checkpointId === checkpoint.checkpointId,
    )
  ) {
    items.push({
      itemId: randomUUID(),
      ordinal: 1,
      kind: TurnItemKind.WRITE,
      status:
        checkpoint.status === DirectCheckpointStatus.APPLIED
          ? TurnItemStatus.SUCCEEDED
          : TurnItemStatus.FAILED,
      data: {
        ...binding,
        checkpointId: checkpoint.checkpointId,
        writtenPaths: checkpoint.files
          .filter((file) => file.applied)
          .map((file) => file.path),
        conflictPath: checkpoint.conflictPath,
      },
    });
  }
  const report = tasks.getDirectValidationReport(binding.taskId);
  const group = tasks.undoGroup(checkpoint) ?? [checkpoint];
  for (const attempt of group.flatMap((record) =>
    tasks.validationAttempts(binding.taskId, record.checkpointId),
  )) {
    const original = known.find(
      (entry) =>
        entry.kind === TurnItemKind.WRITE &&
        entry.data.checkpointId === attempt.checkpointId,
    );
    const attemptBinding =
      original?.kind === TurnItemKind.WRITE
        ? {
            taskId: original.data.taskId,
            candidateId: original.data.candidateId,
            revision: original.data.revision,
          }
        : binding;
    if (
      !attempt.attemptId ||
      attempt.challenge ||
      attempt.status === DirectValidationStatus.RUNNING ||
      known.some(
        (item) =>
          item.kind === TurnItemKind.VALIDATION &&
          item.data.attemptId === attempt.attemptId,
      )
    ) {
      continue;
    }
    items.push({
      itemId: randomUUID(),
      ordinal: 1,
      kind: TurnItemKind.VALIDATION,
      status:
        attempt.status === DirectValidationStatus.PASSED
          ? TurnItemStatus.SUCCEEDED
          : attempt.status === DirectValidationStatus.IDLE
            ? TurnItemStatus.DECLINED
            : TurnItemStatus.FAILED,
      data: {
        ...attemptBinding,
        attemptId: attempt.attemptId,
        checkpointId: attempt.checkpointId,
        channel: attempt.channel,
        argv: attempt.argv ?? [],
        exitCode: attempt.exitCode,
        elapsedMs: attempt.elapsedMs,
        summary: attempt.summary.slice(0, 4096),
        truncated: attempt.truncated,
      },
    });
  }
  if (report?.challenge && report.checkpointId === checkpoint.checkpointId) {
    items.push({
      itemId: randomUUID(),
      ordinal: 1,
      kind: TurnItemKind.AUTHORIZATION,
      status: TurnItemStatus.WAITING,
      data: {
        ...binding,
        challenge: report.challenge,
        checkpointId: checkpoint.checkpointId,
        attemptId: report.challenge.challengeId,
        scope: null,
      },
    });
  }
  return items;
}

export function reviewEvidence(
  tasks: TaskStateStore,
  intents: DeliveryIntentStore,
  binding: Binding,
  action: ActionInput,
): TurnItem[] {
  const task = tasks.read(binding.taskId);
  const verification = task.snapshot.verification;
  if (action.kind === ActionKind.VERIFY && verification?.report) {
    const report = verification.report;
    return [
      {
        itemId: randomUUID(),
        ordinal: 1,
        kind: TurnItemKind.VALIDATION,
        status:
          report.exitCode === 0
            ? TurnItemStatus.SUCCEEDED
            : TurnItemStatus.FAILED,
        data: {
          ...binding,
          attemptId: verification.attemptId,
          checkpointId: null,
          channel: ValidationChannel.DOCKER,
          argv: [],
          exitCode: report.exitCode,
          elapsedMs: report.elapsedMs,
          summary: report.exitCode === 0 ? '隔离验证通过' : '隔离验证失败',
          truncated: false,
        },
      },
    ];
  }
  const delivery = intents.latest(binding.taskId);
  if (delivery && action.kind !== ActionKind.VERIFY) {
    return [
      {
        itemId: randomUUID(),
        ordinal: 1,
        kind: TurnItemKind.DELIVERY,
        status:
          delivery.status === IntentStatus.PUBLISHED
            ? TurnItemStatus.SUCCEEDED
            : TurnItemStatus.FAILED,
        data: {
          ...binding,
          deliveryId: delivery.requestId,
          status: delivery.status,
        },
      },
    ];
  }
  return [];
}
