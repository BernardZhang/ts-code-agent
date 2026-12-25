import {
  conversationFrameSchema,
  type ConversationFrame,
} from './conversations/contract.js';
import type { StreamMessage } from './conversations/desktop-stream.js';
import { fileURLToPath } from 'node:url';
import { utilityProcess } from 'electron';
import { z } from 'zod';

type Message =
  | {
      type: 'request';
      path: string;
      method: 'GET' | 'POST';
      body?: string | undefined;
    }
  | { type: 'selectWorkspace'; root: string; forProject: boolean };

const responseSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready') }),
  z.strictObject({
    type: z.literal('streamFrame'),
    subscriptionId: z.uuid(),
    frame: conversationFrameSchema,
  }),
  z.strictObject({ type: z.literal('streamClosed'), subscriptionId: z.uuid() }),
  z.strictObject({
    type: z.literal('result'),
    id: z.number().int(),
    status: z.number().int(),
    body: z.string(),
  }),
]);
type Reply = { status: number; body: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

export async function startDesktopHost(path: string, workspace?: string) {
  const child = utilityProcess.fork(
    fileURLToPath(new URL('./desktop-host-process.js', import.meta.url)),
    [path],
    {
      serviceName: 'Code Agent Task Host',
      env: { ...process.env, AGENT_UI_WORKSPACE: workspace ?? '' },
    },
  );
  let id = 0;
  let running = true;
  const pending = new Map<
    number,
    {
      resolve(reply: Reply): void;
      reject(error: Error): void;
    }
  >();
  const listeners = new Map<
    string,
    (frame: ConversationFrame | null) => void
  >();
  const ready = deferred<void>();
  const exited = deferred<number>();
  child.once('exit', (code) => {
    running = false;
    const error = new Error('Desktop Host disconnected.');
    ready.reject(error);
    for (const entry of pending.values()) {
      entry.reject(error);
    }
    pending.clear();
    for (const listener of listeners.values()) {
      listener(null);
    }
    listeners.clear();
    exited.resolve(code);
  });
  child.on('message', (data: unknown) => {
    const response = responseSchema.safeParse(data);
    if (!response.success) {
      return;
    }
    const value = response.data;
    if (value.type === 'ready') {
      ready.resolve();
      return;
    }
    if (value.type === 'streamFrame' || value.type === 'streamClosed') {
      const listener = listeners.get(value.subscriptionId);
      if (value.type === 'streamClosed') {
        listeners.delete(value.subscriptionId);
      }
      listener?.(value.type === 'streamFrame' ? value.frame : null);
      return;
    }
    const entry = pending.get(value.id);
    if (entry) {
      pending.delete(value.id);
      entry.resolve({ status: value.status, body: value.body });
    }
  });
  const startupTimeout = setTimeout(() => {
    ready.reject(new Error('Desktop Host startup timed out.'));
    child.kill();
  }, 15_000);
  try {
    await ready.promise;
  } finally {
    clearTimeout(startupTimeout);
  }

  function send(message: Message): Promise<Reply> {
    if (!running) {
      return Promise.reject(new Error('Desktop Host disconnected.'));
    }
    if (pending.size >= 32) {
      return Promise.reject(new Error('Desktop Host request limit exceeded.'));
    }
    const request = deferred<Reply>();
    const messageId = ++id;
    pending.set(messageId, request);
    child.postMessage({ ...message, id: messageId });
    return request.promise;
  }

  return {
    exited:exited.promise,
    stream(
      message: StreamMessage,
      listener?: (frame: ConversationFrame | null) => void,
    ) {
      if (!running) {
        throw new Error('Desktop Host disconnected.');
      }
      if (message.type === 'subscribe' && listener) {
        listeners.set(message.subscriptionId, listener);
      }
      if (message.type === 'unsubscribe') {
        listeners.delete(message.subscriptionId);
      }
      child.postMessage(message);
    },
    request: (path: string, method: 'GET' | 'POST', body?: string) =>
      send({ type: 'request', path, method, body }),
    async selectWorkspace(root: string, forProject = false) {
      const result = await send({ type: 'selectWorkspace', root, forProject });
      if (result.status !== 200) {
        throw new Error('Desktop Host rejected the workspace.');
      }
    },
    async close() {
      if (running) {
        child.postMessage({ type: 'close', id: ++id });
      }
      const timer = setTimeout(() => child.kill(), 8000);
      try {
        const code = await exited.promise;
        if (code !== 0) {
          throw new Error('Desktop Host did not close cleanly.');
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
