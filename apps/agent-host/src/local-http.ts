import { z } from 'zod';
import { FrameKind, type ConversationFrame } from './conversations/contract.js';
import type { ReadModelCatalog } from './model-catalog.js';
import type { ResolvedWorkspace, WorkspaceAccessError } from './workspace.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createTaskHost } from './task-host.js';
import type { RunTask } from './run-task.js';
import type { CandidateVerifier } from './isolated-validation.js';
import {
  isSpeechTranscribeRoute,
  SPEECH_MAX_AUDIO_BYTES,
} from './speech/speech-contract.js';
import type { SpeechProvider } from './speech/speech-provider.js';
import { HOST_REQUEST_BODY_LIMIT, HostErrorCode } from './ui-contract.js';

const LOOPBACK = '127.0.0.1';
function tokenMatches(actual: string | undefined, expected: string): boolean {
  if (actual === undefined) {
    return false;
  }
  const supplied = Buffer.from(actual);
  const secret = Buffer.from(expected);
  return supplied.length === secret.length && timingSafeEqual(supplied, secret);
}

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(
  req: IncomingMessage,
  limit = HOST_REQUEST_BODY_LIMIT,
): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of req.iterator({
    destroyOnReturn: false,
  }) as AsyncIterable<Buffer>) {
    received += chunk.length;
    if (received > limit) {
      return undefined;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function startAgentHost(
  databasePath: string,
  webRoot?: string,
  runTask?: RunTask,
  verifier?: CandidateVerifier,
  canRunTask = () => Boolean(runTask),
  publishLocalLogin?: (url: string) => void,
  workspace?: () => ResolvedWorkspace | WorkspaceAccessError | undefined,
  readModelCatalog?: ReadModelCatalog,
  speechProvider?: SpeechProvider,
): Promise<{
  origin: string;
  bootstrapToken: string;
  close: () => Promise<void>;
}> {
  const host = await createTaskHost(
    databasePath,
    runTask,
    verifier,
    canRunTask,
    workspace,
    readModelCatalog,
    undefined,
    undefined,
    undefined,
    undefined,
    speechProvider,
  );

  const bootstrapToken = randomBytes(32).toString('hex');
  const session = randomBytes(32).toString('hex');
  let currentBootstrap: string | undefined = bootstrapToken;
  const streams = new Set<ServerResponse>();
  let address = '';
  let origin = '';
  let cookieKey = '';
  const server = createServer({ requestTimeout: 10_000 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (res.headersSent) {
        res.destroy();
      } else {
        json(res, 500, { code: HostErrorCode.HOST_ERROR });
      }
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'",
    );
    if (
      req.headers.host !== address ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.method === 'POST' && req.headers.origin !== origin)
    ) {
      return json(res, 403, { code: HostErrorCode.ORIGIN_REJECTED });
    }
    const pathname = req.url?.split('?')[0] ?? '';
    if (
      webRoot &&
      req.method === 'GET' &&
      (pathname === '/' ||
        /^\/assets\/[a-zA-Z0-9_-]+\.(?:js|css)$/u.test(pathname))
    ) {
      const asset = pathname === '/' ? 'index.html' : pathname.slice(1);
      try {
        const body = await readFile(join(webRoot, asset));
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        );
        const type =
          pathname === '/'
            ? 'text/html'
            : asset.endsWith('.js')
              ? 'text/javascript'
              : 'text/css';
        res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
        return res.end(body);
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === 'ENOENT'
        ) {
          return json(res, 404, { code: HostErrorCode.ASSET_NOT_FOUND });
        }
        throw error;
      }
    }
    if (req.method === 'POST' && req.url === '/api/session') {
      if (
        !currentBootstrap ||
        !tokenMatches(req.headers.authorization, 'Bearer ' + currentBootstrap)
      ) {
        return json(res, 401, { code: HostErrorCode.AUTHENTICATION_REQUIRED });
      }
      // Publish synchronously so concurrent exchanges cannot both claim a key.
      if (publishLocalLogin) {
        const next = randomBytes(32).toString('hex');
        publishLocalLogin(origin + '/#key=' + next);
        currentBootstrap = next;
      } else {
        currentBootstrap = undefined;
      }
      res.writeHead(204, {
        'Set-Cookie':
          cookieKey + '=' + session + '; HttpOnly; SameSite=Strict; Path=/api',
      });
      return res.end();
    }

    const cookie = req.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(cookieKey + '='))
      ?.slice(cookieKey.length + 1);
    if (!tokenMatches(cookie, session)) {
      return json(res, 401, { code: HostErrorCode.AUTHENTICATION_REQUIRED });
    }

    const events = /^\/api\/conversations(?:\/([^/]+))?\/events$/u.exec(
      pathname,
    );
    if (req.method === 'GET' && events) {
      const id = events[1];
      const query = new URL(req.url ?? '', origin).searchParams;
      const streamId = query.get('streamId');
      const afterSeq = query.get('afterSeq');
      if (
        id
          ? !z.uuid().safeParse(id).success ||
            !streamId ||
            !z.uuid().safeParse(streamId).success ||
            !afterSeq ||
            !/^\d+$/u.test(afterSeq) ||
            !Number.isSafeInteger(Number(afterSeq)) ||
            query.size !== 2
          : query.size !== 0
      ) {
        return json(res, 400, { code: HostErrorCode.INVALID_TASK });
      }
      if (id && !host.ledger.creationDigest(id)) {
        return json(res, 404, { code: HostErrorCode.ROUTE_NOT_FOUND });
      }
      if (streams.size >= 8) {
        return json(res, 503, {
          code: HostErrorCode.TOO_MANY_ACTIVITY_STREAMS,
        });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      streams.add(res);

      const heartbeat = setInterval(() => {
        if (!res.write(': heartbeat\n\n')) {
          res.destroy();
        }
      }, 15000);
      res.once('close', () => {
        clearInterval(heartbeat);
        streams.delete(res);
        stop?.();
      });
      const send = (frame: ConversationFrame) => {
        const seq =
          frame.kind === FrameKind.EVENTS
            ? frame.events.at(-1)?.seq
            : undefined;
        const label =
          seq === undefined ? '' : 'id: ' + streamId + ':' + seq + '\n';
        res.write(label + 'data: ' + JSON.stringify(frame) + '\n\n');
        if (res.writableLength > 256 * 1024) {
          res.destroy();
          throw new Error('Slow consumer');
        }
        if (frame.kind === FrameKind.RESYNC) {
          res.end();
        }
      };
      const stop =
        id && streamId
          ? host.stream.subscribe(
              id,
              { streamId, afterSeq: Number(afterSeq) },
              send,
            )
          : host.stream.subscribeList(send);
      return;
    }

    if (req.method === 'GET' && req.url === '/api/activity/stream') {
      if (streams.size >= 8) {
        return json(res, 503, {
          code: HostErrorCode.TOO_MANY_ACTIVITY_STREAMS,
        });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      streams.add(res);
      const send = (snapshot: ReturnType<typeof host.activity.snapshot>) => {
        const packet =
          'id: ' +
          snapshot.hostId +
          ':' +
          snapshot.seq +
          '\ndata: ' +
          JSON.stringify(snapshot) +
          '\n\n';
        res.write(packet);
        if (res.writableLength > 256 * 1024) {
          res.destroy();
        }
      };
      const unsubscribe = host.activity.subscribe(send);
      const heartbeat = setInterval(() => {
        if (!res.write(': heartbeat\n\n')) {
          res.destroy();
        }
      }, 15_000);
      res.once('close', () => {
        streams.delete(res);
        unsubscribe();
        clearInterval(heartbeat);
      });
      send(host.activity.snapshot());
      return;
    }

    const isSpeechTranscribe = isSpeechTranscribeRoute(
      req.method ?? '',
      pathname,
    );
    if (isSpeechTranscribe) {
      req.setTimeout(0);
    }
    const bodyLimit = isSpeechTranscribe
      ? SPEECH_MAX_AUDIO_BYTES
      : HOST_REQUEST_BODY_LIMIT;
    const body =
      req.method === 'POST' ? await readBody(req, bodyLimit) : undefined;
    const requestAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        requestAbort.abort();
      }
    };
    res.once('close', onClose);
    const result = await host
      .request(
        req.method ?? '',
        req.url ?? '',
        req.headers['content-type']?.split(';')[0],
        body,
        requestAbort.signal,
      )
      .finally(() => {
        res.off('close', onClose);
      });
    if (!res.destroyed) {
      res.writeHead(result.status, { 'Content-Type': result.contentType });
      res.end(result.body);
    }
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, LOOPBACK, () => {
        server.off('error', reject);
        const bound = server.address();
        if (!bound || typeof bound === 'string') {
          return reject(new Error('Unexpected Host address.'));
        }
        address = LOOPBACK + ':' + bound.port;
        origin = 'http://' + address;
        cookieKey = 'agent_session_' + bound.port;
        resolve();
      });
    });
    publishLocalLogin?.(origin + '/#key=' + bootstrapToken);
  } catch (error) {
    server.close();
    await host.close();
    throw error;
  }

  return {
    origin,
    bootstrapToken,
    close: async () => {
      for (const stream of streams) {
        stream.end();
      }
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
      await Promise.all([closed, host.close()]);
    },
  };
}
