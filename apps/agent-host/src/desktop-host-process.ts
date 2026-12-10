import { configuredModelCatalog } from './model-catalog.js';
import { dirname } from 'node:path';
import {
  resolveConfiguredWorkspace,
  resolveWorkspace,
  WorkspaceAccessError,
  type ResolvedWorkspace,
} from './workspace.js';
import { z } from 'zod';
import { configuredCandidateVerifier } from './isolated-validation.js';
import { configuredTaskRunner } from './run-task.js';
import { createTaskHost } from './task-host.js';

const messageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    id: z.number().int(),
    type: z.literal('request'),
    method: z.enum(['GET', 'POST']),
    path: z.string().max(256),
    body: z.string().max(4096).optional(),
  }),
  z.strictObject({
    id: z.number().int(),
    type: z.literal('selectWorkspace'),
    root: z.string().min(1).max(8192),
    forProject: z.boolean(),
  }),
  z.strictObject({ id: z.number().int(), type: z.literal('close') }),
]);
const parent = process.parentPort;
const dbPath = process.argv[2];

if (!parent || !dbPath) {
  throw new Error('Desktop Host must start with a parent and a database.');
}

const state = dirname(dbPath);
let projectWorkspace: ResolvedWorkspace | undefined;
let workspace = await resolveConfiguredWorkspace(
  process.env.AGENT_UI_WORKSPACE,
);
let runner =
  workspace instanceof WorkspaceAccessError
    ? undefined
    : configuredTaskRunner(state, process.env, workspace);
const host = await createTaskHost(
  dbPath,
  (
    goal,
    signal,
    previous,
    progress,
    reserve,
    context,
    selectedModel,
    onReply,
  ) => {
    if (!runner) {
      throw new Error('No workspace selected.');
    }
    return runner(
      goal,
      signal,
      previous,
      progress,
      reserve,
      context,
      selectedModel,
      onReply,
    );
  },
  configuredCandidateVerifier(),
  () => Boolean(runner),
  () => workspace,
  configuredModelCatalog(),
  () => projectWorkspace,
);
let closing = false;
parent.on('message', ({ data }: { data: unknown }) => {
  const parsed = messageSchema.safeParse(data);
  if (!parsed.success || closing) {
    return;
  }
  const message = parsed.data;
  void (async () => {
    if (message.type === 'close') {
      closing = true;
      await host.close();
      process.exit(0);
    }
    if (message.type === 'selectWorkspace') {
      const selected = await resolveWorkspace(message.root);
      if (message.forProject) {
        projectWorkspace = selected;
      } else {
        runner = configuredTaskRunner(
          state,
          {
            ...process.env,
            AGENT_UI_WORKSPACE: selected.path,
          },
          selected,
        );
        workspace = selected;
      }
      parent.postMessage({
        type: 'result',
        id: message.id,
        status: 200,
        body: '',
      });
      return;
    }
    const result = await host.request(
      message.method,
      '/api' + message.path,
      'application/json',
      message.body,
    );
    parent.postMessage({
      type: 'result',
      id: message.id,
      status: result.status,
      body: result.body,
    });
  })().catch(() => {
    parent.postMessage({
      type: 'result',
      id: message.id,
      status: 500,
      body: '{"code":"hostError"}',
    });
    if (closing) {
      process.exit(1);
    }
  });
});
parent.postMessage({ type: 'ready' });
