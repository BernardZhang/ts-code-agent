import {
  ConversationEventKind,
  FrameKind,
  TurnItemKind,
  type ConversationSnapshot,
  type ConversationFrame,
} from '../../../src/conversations/contract.js';

export function reduceConversation(
  snapshot: ConversationSnapshot,
  frame: ConversationFrame,
): ConversationSnapshot | null {
  if (
    frame.kind !== FrameKind.EVENTS ||
    frame.streamId !== snapshot.streamId ||
    frame.hostId !== snapshot.hostId ||
    frame.conversationId !== snapshot.conversation.conversationId
  ) {
    return null;
  }
  const next = structuredClone(snapshot);
  for (const event of frame.events) {
    if (event.seq <= next.seq) {
      continue;
    }
    if (event.seq !== next.seq + 1) {
      return null;
    }
    const index = next.turns.findIndex((t) => t.turnId === event.turnId);
    const turn = next.turns[index];
    if (!('itemId' in event)) {
      const { conversation, turn: incoming } = event.payload;
      next.conversation = conversation;
      if (event.kind === ConversationEventKind.TURN_STARTED) {
        if (turn) {
          return null;
        }
        next.turns.push({ ...incoming, items: [] });
      } else {
        if (!turn) {
          return null;
        }
        next.turns[index] = { ...incoming, items: turn.items };
      }
    } else {
      if (!turn) {
        return null;
      }
      const position = turn.items.findIndex(
        (item) => item.itemId === event.itemId,
      );
      if (event.kind === ConversationEventKind.ITEM_DELTA) {
        const item = turn.items[position];
        if (item?.kind !== TurnItemKind.ASSISTANT) {
          return null;
        }
        item.data.text += event.payload.text;
      } else if (position < 0) {
        turn.items.push(event.payload);
      } else {
        turn.items[position] = event.payload;
      }
    }
    next.seq = event.seq;
  }
  return next;
}
