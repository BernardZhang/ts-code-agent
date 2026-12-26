import { z } from 'zod';
import {
  conversationSchema,
  referencePageSchema,
  type ReferenceQuery,
  type ActionInput,
  conversationFrameSchema,
  conversationSnapshotSchema,
  turnReceiptSchema,
  conversationListResponseSchema,
  type CreateConversationInput,
  type StartTurnInput,
  type ConversationFrame,
} from '../../src/conversations/contract.js';
import { HOST_REQUEST_BODY_LIMIT } from '../../src/workspace-contract.js';
import { parseHostError } from './host-error.js';
import type { HostTransport } from './transports/transport.js';

export function createConversationClient(transport: HostTransport) {
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    payload?: object,
    signal?: AbortSignal,
  ) {
    const body = payload ? JSON.stringify(payload) : undefined;
    if (
      body &&
      new TextEncoder().encode(body).byteLength > HOST_REQUEST_BODY_LIMIT
    ) {
      throw new Error('请求超过 32 KiB');
    }
    const response = await transport.request(path, {
      method: payload ? 'POST' : 'GET',
      body,
      signal,
    });
    if (response.status >= 400) {
      throw parseHostError(response.status, response.body);
    }
    return schema.parse(JSON.parse(response.body));
  }
  return {
    validation: (taskId: string, attemptId: string) =>
      request(
        '/tasks/' + taskId + '/validation/' + attemptId,
        z.strictObject({ output: z.string() }),
      ),
    references: (input: ReferenceQuery) =>
      request('/conversation-references', referencePageSchema, input),
    list: () => request('/conversations', conversationListResponseSchema),
    create: (input: CreateConversationInput) =>
      request('/conversations', conversationSchema, input),
    get: (id: string, signal?: AbortSignal, before?: number) =>
      request(
        '/conversations/' + id + (before ? '?before=' + before : ''),
        conversationSnapshotSchema,
        undefined,
        signal,
      ),
    start: (id: string, input: StartTurnInput) =>
      request('/conversations/' + id + '/turns', turnReceiptSchema, input),
    action: (id: string, turnId: string, input: ActionInput) =>
      request(
        '/conversations/' + id + '/turns/' + turnId + '/actions',
        turnReceiptSchema,
        input,
      ),
    subscribeList(receive: () => void, disconnect: () => void) {
      if (transport.observeConversation) {
        return transport.observeConversation(null, (frame) =>
          frame ? receive() : disconnect(),
        );
      }
      const source = new EventSource('/api/conversations/events');
      source.onmessage = receive;
      source.onerror = disconnect;
      return () => source.close();
    },
    cancel: (id: string, turnId: string) =>
      request(
        '/conversations/' + id + '/turns/' + turnId + '/cancel',
        turnReceiptSchema,
        { requestId: crypto.randomUUID() },
      ),
    subscribe(
      id: string,
      streamId: string,
      afterSeq: number,
      receive: (frame: ConversationFrame) => void,
      disconnect: () => void,
    ) {
      if (transport.observeConversation) {
        return transport.observeConversation(
          { conversationId: id, streamId, afterSeq },
          (raw) => {
            const frame = conversationFrameSchema.safeParse(raw);
            if (frame.success) {
              receive(frame.data);
            } else {
              disconnect();
            }
          },
        );
      }
      const source = new EventSource(
        '/api/conversations/' +
          id +
          '/events?streamId=' +
          streamId +
          '&afterSeq=' +
          afterSeq,
      );
      const close = () => {
        source.close();
        disconnect();
      };
      source.onmessage = (event) => {
        try {
          receive(conversationFrameSchema.parse(JSON.parse(event.data)));
        } catch {
          close();
        }
      };
      source.onerror = close;
      return () => source.close();
    },
  };
}

export type ConversationClient = ReturnType<typeof createConversationClient>;
