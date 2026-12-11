import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ActivityStatus, RunActivity } from './run-activity.js';

it('keeps one live Host per database and records a crashed run as interrupted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'activity-crash-'));
  const database = join(dir, 'host.db');
  const module = new URL('../dist/run-activity.js', import.meta.url).href;
  const worker = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      [
        'const { RunActivity } = await import(process.argv[1]);',
        'const activity = new RunActivity(process.argv[2]);',
        "activity.begin('生成候选', new AbortController());",
        'console.log(JSON.stringify(activity.snapshot()));',
        'setInterval(() => {}, 1000);',
      ].join('\n'),
      module,
      database,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const exit = once(worker, 'exit');
  try {
    const [message] = await Promise.race([
      once(worker.stdout, 'data'),
      exit.then(() => {
        throw new Error('Child Host exited before recording a run.');
      }),
    ]);
    const initial = JSON.parse(String(message));
    expect(initial.active).toHaveLength(1);
    expect(() => new RunActivity(database)).toThrow(/already in use/u);
    worker.kill('SIGKILL');
    await exit;

    const recovered = new RunActivity(database);
    try {
      const snapshot = recovered.snapshot();
      expect(snapshot.hostId).not.toBe(initial.hostId);
      expect(snapshot.seq).toBeGreaterThan(initial.seq);
      expect(snapshot.active).toEqual([]);
      expect(snapshot.events.at(-1)).toMatchObject({
        id: initial.active[0].id,
        status: ActivityStatus.INTERRUPTED,
      });
    } finally {
      recovered.close();
    }
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) {
      worker.kill('SIGKILL');
    }
    await exit;
    await rm(dir, { recursive: true, force: true });
  }
});

it('publishes public answer deltas without writing them into activity history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'activity-reply-'));
  const activity = new RunActivity(join(dir, 'host.db'));
  try {
    const snapshots: string[] = [];
    activity.subscribe((snapshot) => snapshots.push(JSON.stringify(snapshot)));
    const id = activity.begin('生成候选', new AbortController(), 'request-1');
    activity.recordInputTokens(id, 23);
    activity.recordInputTokens(id, null);
    activity.recordInputTokens(id, 0);
    activity.reply(id, 'first');
    activity.reply(id, ' second');
    expect(activity.snapshot().active[0]).toMatchObject({
      requestId: 'request-1',
      reply: 'first second',
      inputTokens: [23, null, 0],
    });
    expect(snapshots.some((snapshot) => snapshot.includes('first'))).toBe(true);
    activity.finish(id, true);
    expect(JSON.stringify(activity.snapshot())).not.toContain('first');
  } finally {
    activity.close();
    await rm(dir, { recursive: true, force: true });
  }
});
