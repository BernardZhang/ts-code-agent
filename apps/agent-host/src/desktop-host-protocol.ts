import { z } from 'zod';
import {
  isSpeechTranscribeRoute,
  SPEECH_MAX_AUDIO_BYTES,
} from './speech/speech-contract.js';
import { HOST_REQUEST_BODY_LIMIT, HostErrorCode } from './ui-contract.js';

export interface DesktopHostPort {
  postMessage(message: unknown): void;
}

const requestMessageSchema = z.strictObject({
  id: z.number().int(),
  type: z.literal('request'),
  method: z.enum(['GET', 'POST']),
  path: z.string().min(1).max(256),
  body: z.string().optional(),
});

const selectWorkspaceMessageSchema = z.strictObject({
  id: z.number().int(),
  type: z.literal('selectWorkspace'),
  root: z.string().min(1).max(8192),
  forProject: z.boolean(),
});

const closeMessageSchema = z.strictObject({
  id: z.number().int(),
  type: z.literal('close'),
});

const messageSchema = z.discriminatedUnion('type', [
  requestMessageSchema,
  selectWorkspaceMessageSchema,
  closeMessageSchema,
]);

function extractMessageId(data: unknown): number | null {
  if (
    typeof data === 'object' &&
    data !== null &&
    'id' in data &&
    typeof data.id === 'number' &&
    Number.isSafeInteger(data.id)
  ) {
    return data.id;
  }
  return null;
}

export interface DesktopHostHandlerDeps {
  port: DesktopHostPort;
  hostRequest: (
    method: 'GET' | 'POST',
    path: string,
    contentType: string,
    body: string | undefined,
  ) => Promise<{ status: number; contentType: string; body: string }>;
  selectWorkspace: (root: string, forProject: boolean) => Promise<void>;
  closeHost: () => Promise<void>;
  exit: (code: number) => void;
}

export function createDesktopHostMessageHandler(
  deps: DesktopHostHandlerDeps,
): (data: unknown) => Promise<void> {
  let closing = false;

  return async (data: unknown) => {
    const rawId = extractMessageId(data);
    if (closing) {
      if (rawId !== null) {
        deps.port.postMessage({
          type: 'result',
          id: rawId,
          status: 503,
          body: JSON.stringify({ code: HostErrorCode.HOST_CLOSING }),
        });
      }
      return;
    }

    const parsed = messageSchema.safeParse(data);
    if (!parsed.success) {
      if (rawId !== null) {
        deps.port.postMessage({
          type: 'result',
          id: rawId,
          status: 400,
          body: JSON.stringify({
            code: HostErrorCode.INVALID_TASK,
            detail: 'Invalid desktop IPC request.',
          }),
        });
      }
      return;
    }

    const message = parsed.data;
    if (message.type === 'request' && message.body !== undefined) {
      const limit = isSpeechTranscribeRoute(message.method, message.path)
        ? SPEECH_MAX_AUDIO_BYTES
        : HOST_REQUEST_BODY_LIMIT;
      if (Buffer.byteLength(message.body, 'utf8') > limit) {
        deps.port.postMessage({
          type: 'result',
          id: message.id,
          status: 413,
          body: JSON.stringify({
            code: HostErrorCode.INVALID_TASK,
            detail: `Request body exceeds ${limit} UTF-8 bytes.`,
          }),
        });
        return;
      }
    }

    try {
      if (message.type === 'close') {
        closing = true;
        await deps.closeHost();
        deps.exit(0);
        return;
      }
      if (message.type === 'selectWorkspace') {
        await deps.selectWorkspace(message.root, message.forProject);
        deps.port.postMessage({
          type: 'result',
          id: message.id,
          status: 200,
          body: '',
        });
        return;
      }
      const result = await deps.hostRequest(
        message.method,
        '/api' + message.path,
        'application/json',
        message.body,
      );
      deps.port.postMessage({
        type: 'result',
        id: message.id,
        status: result.status,
        body: result.body,
      });
    } catch {
      deps.port.postMessage({
        type: 'result',
        id: message.id,
        status: 500,
        body: JSON.stringify({ code: HostErrorCode.HOST_ERROR }),
      });
      if (closing) {
        deps.exit(1);
      }
    }
  };
}
