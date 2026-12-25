import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';
import { ActivityStatus as JournalActivityStatus } from '../../src/activity-journal.js';
import { IntentStatus as DeliveryIntentStatus } from '../../src/delivery-intents.js';
import {
  ActivityStatus,
  CandidateCommandKind,
  HOST_REQUEST_BODY_LIMIT,
  HostErrorCode,
  IntentStatus,
  VERIFY_CHECK,
  type AgentDesktop,
} from '../../src/ui-contract.js';
import { VERIFY_CHECK as VerifyTaskCheck } from '../../src/verify-task.js';
import { createHostClient } from './host-client.js';
import { HostRequestError, parseHostError } from './host-error.js';
import {
  createDesktopActivityTransport,
  createDesktopTransport,
} from './transports/desktop.js';
import {
  createWebActivityTransport,
  createWebTransport,
  type EventSourceLike,
} from './transports/web.js';
import type { HostTransport } from './transports/transport.js';

it('re-exports browser-safe enums and constants identically from backend modules', () => {
  expect(DeliveryIntentStatus).toBe(IntentStatus);
  expect(JournalActivityStatus).toBe(ActivityStatus);
  expect(VerifyTaskCheck).toBe(VERIFY_CHECK);
});

it('parses known, unknown, non-JSON, and 422 inputToken error payloads', () => {
  const known = parseHostError(
    422,
    JSON.stringify({
      code: HostErrorCode.CANDIDATE_PROPOSAL_MISSING,
      detail: 'no diff',
      inputTokens: [10, null],
    }),
  );
  expect(known).toBeInstanceOf(HostRequestError);
  expect(known.status).toBe(422);
  expect(known.code).toBe(HostErrorCode.CANDIDATE_PROPOSAL_MISSING);
  expect(known.rawCode).toBeUndefined();
  expect(known.detail).toBe('no diff');
  expect(known.inputTokens).toEqual([10, null]);

  const unknown = parseHostError(
    409,
    JSON.stringify({ code: 'futureServerCode', detail: 'custom' }),
  );
  expect(unknown.code).toBe(HostErrorCode.UNKNOWN);
  expect(unknown.rawCode).toBe('futureServerCode');

  const nonJson = parseHostError(502, '<html>Bad Gateway</html>');
  expect(nonJson.status).toBe(502);
  expect(nonJson.code).toBe(HostErrorCode.HOST_ERROR);

  const emptyAuth = parseHostError(401, '');
  expect(emptyAuth.code).toBe(HostErrorCode.AUTHENTICATION_REQUIRED);
});

it('distinguishes HTTP 200 reply vs 201 candidate, text/plain diff, and body size limit', async () => {
  const transport: HostTransport = {
    async request(path, options) {
      if (path === '/tasks' && options?.method === 'POST') {
        const body = JSON.parse(options.body ?? '{}') as { goal?: string };
        if (body.goal === 'ask') {
          return {
            status: 200,
            body: JSON.stringify({ reply: 'Need info', inputTokens: [12, 0] }),
          };
        }
        return {
          status: 201,
          body: JSON.stringify({ taskId: 'task-1' }),
        };
      }
      if (path === '/tasks/task-1/history/cand-1/diff') {
        return { status: 200, body: 'diff --git a/a.ts b/a.ts\n' };
      }
      return {
        status: 409,
        body: JSON.stringify({ code: HostErrorCode.STALE_REVISION }),
      };
    },
  };
  const client = createHostClient(transport);

  expect(await client.createTask({ goal: 'ask' })).toEqual({
    kind: CandidateCommandKind.REPLY,
    reply: 'Need info',
    inputTokens: [12, 0],
  });
  expect(await client.createTask({ goal: 'edit' })).toEqual({
    kind: CandidateCommandKind.CANDIDATE,
    taskId: 'task-1',
  });
  expect(await client.getHistoricalDiff('task-1', 'cand-1')).toBe(
    'diff --git a/a.ts b/a.ts\n',
  );
  await expect(client.review('task-1', 0, 'item-1')).rejects.toMatchObject({
    status: 409,
    code: HostErrorCode.STALE_REVISION,
  });
  await expect(
    client.createTask({ goal: 'x'.repeat(HOST_REQUEST_BODY_LIMIT + 10) }),
  ).rejects.toMatchObject({
    status: 400,
    code: HostErrorCode.INVALID_TASK,
  });

  // Verify exact 32 KiB UTF-8 boundary with Chinese and escaped characters
  expect(HOST_REQUEST_BODY_LIMIT).toBe(32 * 1024);
  const encoder = new TextEncoder();
  const baseOverhead = encoder.encode(JSON.stringify({ goal: '' })).byteLength;
  const escapedOverhead = encoder.encode(JSON.stringify({ goal: '"' })).byteLength - baseOverhead; // 2 bytes for \"
  const exactGoal = 'a'.repeat(HOST_REQUEST_BODY_LIMIT - baseOverhead - escapedOverhead) + '"';
  expect(encoder.encode(JSON.stringify({ goal: exactGoal })).byteLength).toBe(
    HOST_REQUEST_BODY_LIMIT,
  );
  await expect(client.createTask({ goal: exactGoal })).resolves.toMatchObject({
    kind: CandidateCommandKind.CANDIDATE,
  });
  await expect(
    client.createTask({ goal: exactGoal + 'a' }),
  ).rejects.toMatchObject({
    status: 400,
    code: HostErrorCode.INVALID_TASK,
  });
});

it('recovers after an initial Web session exchange failure without caching the rejection', async () => {
  let hash = '#key=secret-token';
  let sessionAttempts = 0;
  const fetchImpl = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url === '/api/session') {
      sessionAttempts += 1;
      if (sessionAttempts === 1) {
        return new Response(
          JSON.stringify({ code: HostErrorCode.HOST_ERROR }),
          { status: 503 },
        );
      }
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ projects: [] }), { status: 200 });
  });

  const transport = createWebTransport({
    fetchImpl,
    readLocationHash: () => hash,
    clearLocationHash: () => {
      hash = '';
    },
  });
  const client = createHostClient(transport);

  await expect(client.listProjects()).rejects.toMatchObject({
    status: 503,
    code: HostErrorCode.HOST_ERROR,
  });
  expect(hash).toBe('');
  expect(await client.listProjects()).toEqual([]);
  expect(sessionAttempts).toBe(2);
});

it('discards aborted Desktop IPC responses and cleans up both activity transports idempotently', async () => {
  let resolveIpc!: (value: { status: number; body: string }) => void;
  const desktop: AgentDesktop = {
    selectWorkspace: vi.fn(async () => '/repo'),
    selectProjectFolder: vi.fn(async () => '/repo/sub'),
    request: vi.fn(
      () =>
        new Promise<{ status: number; body: string }>((resolve) => {
          resolveIpc = resolve;
        }),
    ),
  };
  const transport = createDesktopTransport(desktop);
  const controller = new AbortController();
  const pending = transport.request('/tasks', { signal: controller.signal });
  controller.abort();
  resolveIpc({ status: 200, body: '{}' });
  await expect(pending).rejects.toThrow();

  const onSnapshot = vi.fn();
  const onDisconnect = vi.fn();
  const pollAbort = new AbortController();
  const desktopActivity = createDesktopActivityTransport(
    {
      async request() {
        return {
          status: 200,
          body: JSON.stringify({
            hostId: '00000000-0000-4000-8000-000000000001',
            seq: 1,
            active: [],
            events: [],
          }),
        };
      },
    },
    { idleIntervalMs: 5_000 },
  );
  const stopDesktop = desktopActivity.subscribe(
    { onSnapshot, onDisconnect },
    pollAbort.signal,
  );
  await vi.waitFor(() => expect(onSnapshot).toHaveBeenCalledTimes(1));
  stopDesktop();
  stopDesktop();
  pollAbort.abort();

  let lastSource: EventSourceLike | undefined;
  const closeSpy = vi.fn();
  const webActivity = createWebActivityTransport({
    createEventSource() {
      const source: EventSourceLike = {
        onmessage: null,
        onerror: null,
        close: closeSpy,
      };
      lastSource = source;
      return source;
    },
    windowTarget: null,
    reconnectDelayMs: 5_000,
  });
  const sseAbort = new AbortController();
  const sseSnapshots = vi.fn();
  const sseDisconnects = vi.fn();
  const stopWeb = webActivity.subscribe(
    { onSnapshot: sseSnapshots, onDisconnect: sseDisconnects },
    sseAbort.signal,
  );
  await vi.waitFor(() => expect(lastSource).toBeDefined());
  lastSource?.onmessage?.({
    data: JSON.stringify({
      hostId: '00000000-0000-4000-8000-000000000001',
      seq: 2,
      active: [],
      events: [],
    }),
  });
  expect(sseSnapshots).toHaveBeenCalledTimes(1);
  stopWeb();
  stopWeb();
  expect(closeSpy).toHaveBeenCalledTimes(1);
  lastSource?.onmessage?.({
    data: JSON.stringify({
      hostId: '00000000-0000-4000-8000-000000000001',
      seq: 3,
      active: [],
      events: [],
    }),
  });
  expect(sseSnapshots).toHaveBeenCalledTimes(1);
});

it('matches the packaged CJS desktop-preload.cjs bridge contract', async () => {
  const preloadPath = fileURLToPath(
    new URL('../../src/desktop-preload.cjs', import.meta.url),
  );
  const source = await readFile(preloadPath, 'utf8');
  let exposedName = '';
  let exposedApi: AgentDesktop | undefined;
  const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'agent:select-workspace') {
      return args[0] === true ? '/repo/project' : '/repo';
    }
    return { status: 200, body: JSON.stringify({ ok: true }) };
  });
  const fakeRequire = (specifier: string) => {
    if (specifier === 'electron') {
      return {
        contextBridge: {
          exposeInMainWorld(name: string, api: AgentDesktop) {
            exposedName = name;
            exposedApi = api;
          },
        },
        ipcRenderer: { invoke },
      };
    }
    return createRequire(preloadPath)(specifier);
  };
  vm.runInNewContext(source, { require: fakeRequire });

  expect(exposedName).toBe('agentDesktop');
  expect(exposedApi).toBeDefined();
  expect(await exposedApi!.selectWorkspace()).toBe('/repo');
  expect(await exposedApi!.selectProjectFolder()).toBe('/repo/project');
  expect(await exposedApi!.request('/tasks', 'GET')).toEqual({
    status: 200,
    body: '{"ok":true}',
  });
  expect(invoke).toHaveBeenNthCalledWith(1, 'agent:select-workspace');
  expect(invoke).toHaveBeenNthCalledWith(2, 'agent:select-workspace', true);
  expect(invoke).toHaveBeenNthCalledWith(
    3,
    'agent:task-request',
    '/tasks',
    'GET',
    undefined,
  );
});

it('does not abort the shared /api/session exchange when the first caller signal aborts', async () => {
  let hash = '#key=once-only-token';
  let sessionCalls = 0;
  let resolveSession!: () => void;
  const sessionGate = new Promise<void>((resolve) => {
    resolveSession = resolve;
  });

  const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
    const url = String(input);
    if (url === '/api/session') {
      sessionCalls += 1;
      expect(init?.signal).toBeUndefined();
      await sessionGate;
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });

  const transport = createWebTransport({
    fetchImpl,
    readLocationHash: () => hash,
    clearLocationHash: () => {
      hash = '';
    },
  });

  const firstController = new AbortController();
  const firstReq = transport.request('/tasks', {
    signal: firstController.signal,
  });
  const secondReq = transport.request('/models');

  firstController.abort();
  resolveSession();

  await expect(firstReq).rejects.toThrow();
  const secondRes = await secondReq;
  expect(secondRes.status).toBe(200);
  expect(sessionCalls).toBe(1);
});

it('logs Desktop IPC traffic only when agent.debug.ipc is enabled', async () => {
  const storage = new Map<string, string>();
  const fakeLocalStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  };
  vi.stubGlobal('localStorage', fakeLocalStorage);
  const groupSpy = vi
    .spyOn(console, 'groupCollapsed')
    .mockImplementation(() => {});
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const endSpy = vi.spyOn(console, 'groupEnd').mockImplementation(() => {});

  try {
    const transport = createDesktopTransport({
      selectWorkspace: async () => null,
      selectProjectFolder: async () => null,
      request: async () => ({ status: 200, body: '{"ok":true}' }),
    });

    await transport.request('/models', { method: 'GET' });
    expect(groupSpy).not.toHaveBeenCalled();

    storage.set('agent.debug.ipc', '1');
    await transport.request('/activity', { method: 'GET' });
    expect(groupSpy).not.toHaveBeenCalled();

    await transport.request('/tasks', {
      method: 'POST',
      body: '{"goal":"hi"}',
    });
    expect(groupSpy).toHaveBeenCalledTimes(1);
    expect(groupSpy.mock.calls[0]?.[0]).toContain('[IPC] POST /tasks → 200');
  } finally {
    vi.unstubAllGlobals();
    groupSpy.mockRestore();
    logSpy.mockRestore();
    endSpy.mockRestore();
  }
});
