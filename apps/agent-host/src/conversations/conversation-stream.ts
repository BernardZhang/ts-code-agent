import {
  CONVERSATION_CONTRACT_VERSION,
  CONVERSATION_EVENT_BATCH_LIMIT,
  FrameKind,
  type ConversationFrame,
} from './contract.js';
import type { ConversationLedger } from './conversation-ledger.js';

export class ConversationStream {
  constructor(private readonly ledger: ConversationLedger) {}
  subscribe(
    id: string,
    cursor: { streamId: string; afterSeq: number },
    listener: (frame: ConversationFrame) => void,
  ) {
    let afterSeq = cursor.afterSeq;
    let stopped = false;
    let sending = false;
    let wake = false;
    const stop = () => {
      stopped = true;
      unsubscribe();
    };
    const pump = () => {
      if (stopped) {
        return;
      }
      if (sending) {
        wake = true;
        return;
      }
      sending = true;
      try {
        do {
          wake = false;
          const state = this.ledger.cursor(id);
          const base = {
            version: CONVERSATION_CONTRACT_VERSION,
            hostId: this.ledger.hostId,
            conversationId: id,
            streamId: state.streamId,
          };
          if (
            cursor.streamId !== state.streamId ||
            afterSeq > state.seq ||
            afterSeq < state.prunedThrough
          ) {
            listener({ ...base, kind: FrameKind.RESYNC });
            stop();
            return;
          }
          const events = this.ledger.readAfter(
            id,
            afterSeq,
            CONVERSATION_EVENT_BATCH_LIMIT,
          );
          if (events.length || first) {
            listener({ ...base, kind: FrameKind.EVENTS, events });
            first = false;
            afterSeq = events.at(-1)?.seq ?? afterSeq;
          }
          if (afterSeq < state.seq && !events.length) {
            throw new Error('Incomplete event history');
          }
          wake ||= afterSeq < state.seq;
        } while (wake && !stopped);
      } catch (error) {
        stop();
        throw error;
      } finally {
        sending = false;
      }
    };
    let first = true;
    const unsubscribe = this.ledger.watch((changed) => {
      if (changed === id) {
        pump();
      }
    });
    pump();
    return stop;
  }
  subscribeList(listener: (frame: ConversationFrame) => void) {
    const send = () =>
      listener({
        version: CONVERSATION_CONTRACT_VERSION,
        hostId: this.ledger.hostId,
        kind: FrameKind.LIST_CHANGED,
      });
    const stop = this.ledger.watch(send);
    try {
      send();
    } catch (error) {
      stop();
      throw error;
    }
    return stop;
  }
}
