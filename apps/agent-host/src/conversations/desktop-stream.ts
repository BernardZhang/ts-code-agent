import { z } from 'zod';
import {
  DesktopStreamCommandType,
  FrameKind,
  streamCursorSchema,
  type ConversationFrame,
  type StreamCursor,
} from './contract.js';
import type { ConversationStream } from './conversation-stream.js';

export { DesktopStreamCommandType, streamCursorSchema, type StreamCursor };

export const streamMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal(DesktopStreamCommandType.SUBSCRIBE),
    subscriptionId: z.uuid(),
    cursor: streamCursorSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal(DesktopStreamCommandType.UNSUBSCRIBE),
    subscriptionId: z.uuid(),
  }),
  z.strictObject({
    type: z.literal(DesktopStreamCommandType.ACK),
    subscriptionId: z.uuid(),
    seq: z.number().int().nonnegative(),
  }),
]);
export type StreamMessage = z.infer<typeof streamMessageSchema>;

export function createDesktopStreamHandler(
  stream: ConversationStream,
  send: (message: unknown) => void,
) {
  const subscriptions = new Map<
    string,
    { stop: () => void; pending: number[] }
  >();
  const remove = (subscriptionId: string) => {
    subscriptions.get(subscriptionId)?.stop();
    subscriptions.delete(subscriptionId);
  };
  return (raw: unknown) => {
    const parsed = streamMessageSchema.safeParse(raw);
    if (!parsed.success) {
      return false;
    }
    const { subscriptionId } = parsed.data;
    if (parsed.data.type === DesktopStreamCommandType.UNSUBSCRIBE) {
      remove(subscriptionId);
      return true;
    }
    if (parsed.data.type === DesktopStreamCommandType.ACK) {
      const sub = subscriptions.get(subscriptionId);
      if (sub) {
        const seq = parsed.data.seq;
        sub.pending = sub.pending.filter((value) => value > seq);
      }
      return true;
    }
    const { cursor } = parsed.data;
    remove(subscriptionId);
    const sub = { stop: () => {}, pending: [] as number[] };
    subscriptions.set(subscriptionId, sub);
    const disconnect = () => {
      remove(subscriptionId);
      send({ type: 'streamClosed', subscriptionId });
    };
    const listener = (frame: ConversationFrame) => {
      if (!subscriptions.has(subscriptionId)) {
        return;
      }
      if (frame.kind === FrameKind.EVENTS && frame.events.length) {
        if (sub.pending.length >= 8) {
          disconnect();
          return;
        }
        sub.pending.push(frame.events.at(-1)!.seq);
      }
      send({ type: 'streamFrame', subscriptionId, frame });
    };
    try {
      sub.stop = cursor
        ? stream.subscribe(cursor.conversationId, cursor, listener)
        : stream.subscribeList(listener);
      if (!subscriptions.has(subscriptionId)) {
        sub.stop();
      }
    } catch {
      disconnect();
    }
    return true;
  };
}
