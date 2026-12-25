import { createDesktopStreamHandler } from './conversations/desktop-stream.js';
import { configuredModelCatalog } from './model-catalog.js';
import { dirname } from 'node:path';
import {
  resolveConfiguredWorkspace,
  resolveWorkspace,
  WorkspaceAccessError,
  type ResolvedWorkspace,
} from './workspace.js';
import { configuredCandidateVerifier } from './isolated-validation.js';
import { configuredTaskRunner } from './run-task.js';
import { createTaskHost } from './task-host.js';
import { createDesktopHostMessageHandler } from './desktop-host-protocol.js';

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
  undefined,
  configuredCandidateVerifier(),
  () => Boolean(runner),
  () => workspace,
  configuredModelCatalog(),
  () => projectWorkspace,
  () => runner,
);

const handleMessage = createDesktopHostMessageHandler({
  port: parent,
  hostRequest: (method, path, contentType, body) =>
    host.request(method, path, contentType, body),
  selectWorkspace: async (root, forProject) => {
    const selected = await resolveWorkspace(root);
    if (forProject) {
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
  },
  closeHost: () => host.close(),
  exit: (code) => process.exit(code),
});

const handleStream = createDesktopStreamHandler(host.stream, (message) =>
  parent.postMessage(message),
);
parent.on('message', ({ data }: { data: unknown }) => {
  if (!handleStream(data)) {
    void handleMessage(data);
  }
});
parent.postMessage({ type: 'ready' });
