import type { QueryClient } from '@tanstack/react-query';
import type { TaskDetail } from '../../src/ui-contract.js';
import type { HostClient } from './host-client.js';
import { queryKeys } from './query-keys.js';

export interface TaskDetailRecord {
  taskId: string;
  epoch: number;
  readSeq: number;
  detail: TaskDetail;
}

export function mergeTaskDetail(
  previous: TaskDetailRecord | undefined,
  incoming: TaskDetailRecord,
  activeEpoch: number,
): TaskDetailRecord | undefined {
  if (
    incoming.epoch !== activeEpoch ||
    incoming.detail.taskId !== incoming.taskId
  ) {
    return previous && previous.epoch === activeEpoch ? previous : undefined;
  }
  if (
    !previous ||
    previous.epoch !== activeEpoch ||
    previous.taskId !== incoming.taskId
  ) {
    return incoming;
  }
  const prevRev = previous.detail.snapshot.revision;
  const nextRev = incoming.detail.snapshot.revision;
  if (nextRev > prevRev) {
    return incoming;
  }
  if (nextRev < prevRev) {
    return previous;
  }
  return incoming.readSeq > previous.readSeq ? incoming : previous;
}

export class TaskCacheCoordinator {
  private epoch = 1;
  private readonly readSeqByTask = new Map<string, number>();
  private readonly acceptedByTask = new Map<string, TaskDetailRecord>();

  get activeEpoch(): number {
    return this.epoch;
  }

  allocateRead(taskId: string): { epoch: number; readSeq: number } {
    const readSeq = (this.readSeqByTask.get(taskId) ?? 0) + 1;
    this.readSeqByTask.set(taskId, readSeq);
    return { epoch: this.epoch, readSeq };
  }

  getAccepted(taskId: string): TaskDetailRecord | undefined {
    const record = this.acceptedByTask.get(taskId);
    return record && record.epoch === this.epoch ? record : undefined;
  }

  commit(
    queryClient: QueryClient,
    incoming: TaskDetailRecord,
  ): TaskDetailRecord | undefined {
    const previous = this.getAccepted(incoming.taskId);
    const merged = mergeTaskDetail(previous, incoming, this.epoch);
    if (!merged) {
      return undefined;
    }
    if (merged !== previous) {
      this.acceptedByTask.set(incoming.taskId, merged);
      queryClient.setQueryData<TaskDetail>(
        queryKeys.task(incoming.taskId),
        merged.detail,
      );
    }
    return merged;
  }

  async fetchTask(
    queryClient: QueryClient,
    client: Pick<HostClient, 'getTask'>,
    taskId: string,
    signal?: AbortSignal,
  ): Promise<TaskDetail> {
    const { epoch, readSeq } = this.allocateRead(taskId);
    const detail = await client.getTask(taskId, signal);
    if (signal?.aborted) {
      throw (
        signal.reason ??
        new DOMException('The operation was aborted.', 'AbortError')
      );
    }
    const merged = this.commit(queryClient, {
      taskId,
      epoch,
      readSeq,
      detail,
    });
    return merged?.detail ?? detail;
  }

  async refreshTask(
    queryClient: QueryClient,
    client: Pick<HostClient, 'getTask'>,
    taskId: string,
    signal?: AbortSignal,
  ): Promise<TaskDetail> {
    await queryClient.cancelQueries({
      queryKey: queryKeys.task(taskId),
      exact: true,
    });
    return this.fetchTask(queryClient, client, taskId, signal);
  }

  resetEpoch(queryClient?: QueryClient): number {
    this.epoch += 1;
    this.readSeqByTask.clear();
    this.acceptedByTask.clear();
    if (queryClient) {
      queryClient.removeQueries({ queryKey: ['task'] });
    }
    return this.epoch;
  }
}
