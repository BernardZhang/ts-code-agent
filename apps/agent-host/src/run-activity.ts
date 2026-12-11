import { randomUUID } from 'node:crypto';

import { ActivityJournal, ActivityStatus } from './activity-journal.js';
export { ActivityStatus } from './activity-journal.js';

export class RunActivity {
  private readonly journal: ActivityJournal;
  private readonly active = new Map<
    string,
    {
      controller: AbortController;
      label: string;
      requestId?: string;
      reply: string;
      inputTokens: (number | null)[];
      lastPublished: number;
    }
  >();
  constructor(databasePath: string) {
    this.journal = new ActivityJournal(databasePath);
  }

  private readonly watchers = new Set<
    (snapshot: ReturnType<RunActivity['snapshot']>) => void
  >();

  subscribe(watcher: (snapshot: ReturnType<RunActivity['snapshot']>) => void) {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  }

  private push(
    id: string,
    label: string,
    status: ActivityStatus,
    lifecycle?: 'begin' | 'end',
  ) {
    this.journal.write(id, label, status, lifecycle);
    this.publish();
  }

  private publish() {
    if (this.watchers.size > 0) {
      const snapshot = this.snapshot();
      for (const watcher of this.watchers) {
        try {
          watcher(snapshot);
        } catch {
          this.watchers.delete(watcher);
        }
      }
    }
  }

  begin(label: string, controller: AbortController, requestId?: string) {
    const id = randomUUID();
    this.active.set(id, {
      controller,
      label,
      ...(requestId ? { requestId } : {}),
      reply: '',
      inputTokens: [],
      lastPublished: 0,
    });
    this.push(id, label, ActivityStatus.RUNNING, 'begin');
    return id;
  }

  progress(id: string, label: string) {
    const run = this.active.get(id);
    if (run && !run.controller.signal.aborted) {
      this.push(id, label, ActivityStatus.RUNNING);
    }
  }

  reply(id: string, delta: string | null) {
    const run = this.active.get(id);
    if (!run?.requestId || run.controller.signal.aborted) {
      return;
    }
    run.reply = delta === null ? '' : (run.reply + delta).slice(0, 8192);
    const now = Date.now();
    if (delta === null || now - run.lastPublished >= 80) {
      run.lastPublished = now;
      this.publish();
    }
  }

  recordInputTokens(id: string, count: number | null) {
    const run = this.active.get(id);
    if (run && !run.controller.signal.aborted) {
      run.inputTokens.push(count);
      this.publish();
    }
  }

  inputTokens(id: string) {
    return this.active.get(id)?.inputTokens.slice() ?? [];
  }

  finish(id: string, success: boolean, detail?: string) {
    const run = this.active.get(id);
    if (!run) {
      return;
    }
    this.active.delete(id);
    this.push(
      id,
      detail && !success ? run.label + ' · ' + detail : run.label,
      success
        ? ActivityStatus.COMPLETED
        : run.controller.signal.aborted
          ? ActivityStatus.CANCELLED
          : ActivityStatus.FAILED,
      'end',
    );
  }

  cancel(id: string) {
    const run = this.active.get(id);
    if (!run) {
      return false;
    }
    if (!run.controller.signal.aborted) {
      run.controller.abort();
      this.push(id, run.label, ActivityStatus.STOPPING);
    }
    return true;
  }

  snapshot() {
    const events = this.journal.events();
    return {
      hostId: this.journal.hostId,
      seq: events.at(-1)?.seq ?? 0,
      active: [...this.active].map(
        ([id, { label, controller, requestId, reply, inputTokens }]) => ({
          id,
          label,
          stopping: controller.signal.aborted,
          ...(requestId
            ? { requestId, reply, inputTokens: inputTokens.slice() }
            : {}),
        }),
      ),
      events,
    };
  }
  close() {
    this.watchers.clear();
    this.journal.close();
  }
}
