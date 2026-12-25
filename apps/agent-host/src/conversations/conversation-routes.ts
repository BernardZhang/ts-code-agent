import { z } from 'zod';
import { json } from '../task-service.js';
import { HOST_REQUEST_BODY_LIMIT } from '../workspace-contract.js';
import {
  ConversationErrorCode,
  createConversationInputSchema,
  startTurnInputSchema,
  cancelTurnInputSchema,
  actionInputSchema,
} from './contract.js';
import type { createConversationService } from './conversation-service.js';

export function conversationRoutes(
  service: ReturnType<typeof createConversationService>,
  method: string,
  path: string,
  contentType?: string,
  body?: string,
) {
  const url = new URL(path, 'http://localhost');
  const match =
    /^\/api\/conversations(?:\/([^/?]+)(?:\/(turns)(?:\/([^/?]+)\/(cancel|actions))?)?)?$/u.exec(
      url.pathname,
    );
  if (!match) {
    return service.failure(404, ConversationErrorCode.NOT_FOUND);
  }
  const [, id, turns, turnId, operation] = match;
  if (
    (id && !z.uuid().safeParse(id).success) ||
    (turnId && !z.uuid().safeParse(turnId).success)
  ) {
    return service.failure(400, ConversationErrorCode.INVALID);
  }
  if (method === 'GET' && !id) {
    const cursor = url.searchParams.get('cursor') ?? undefined;
    if (cursor && !z.uuid().safeParse(cursor).success) {
      return service.failure(400, ConversationErrorCode.INVALID);
    }
    return json(200, service.list(cursor));
  }
  if (method === 'GET' && id && !turns) {
    const before = url.searchParams.get('before');
    if (
      before &&
      (!Number.isSafeInteger(Number(before)) || Number(before) < 1)
    ) {
      return service.failure(400, ConversationErrorCode.INVALID);
    }
    const snapshot = service.read(id, before ? Number(before) : undefined);
    return snapshot
      ? json(200, snapshot)
      : service.failure(404, ConversationErrorCode.NOT_FOUND);
  }
  if (method !== 'POST' || contentType !== 'application/json' || !body) {
    return service.failure(400, ConversationErrorCode.INVALID);
  }
  if (Buffer.byteLength(body) > HOST_REQUEST_BODY_LIMIT) {
    return service.failure(413, ConversationErrorCode.TOO_LARGE);
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return service.failure(400, ConversationErrorCode.INVALID);
  }
  if (!id) {
    const input = createConversationInputSchema.safeParse(data);
    if (input.success) {
      return service.create(input.data);
    }
  } else if (turnId && operation === 'actions') {
    const input = actionInputSchema.safeParse(data);
    if (input.success) {
      return service.action(id, turnId, input.data);
    }
  } else if (turnId) {
    const input = cancelTurnInputSchema.safeParse(data);
    if (input.success) {
      return service.cancel(id, turnId, input.data.requestId);
    }
  } else if (turns) {
    const input = startTurnInputSchema.safeParse(data);
    if (input.success) {
      return service.start(id, input.data);
    }
  }
  return service.failure(400, ConversationErrorCode.INVALID);
}
