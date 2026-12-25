import { randomUUID } from 'node:crypto';
import { EAgentEventType, type AgentEvent } from '@ts-code-agent/core';
import type { RunObserver } from '../run-task.js';
import {
  ConversationEventKind,
  CONVERSATION_CONTRACT_VERSION,
  CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT,
  TurnItemKind,
  TurnItemStatus,
  type TurnItem,
} from './contract.js';
import type { ConversationLedger } from './conversation-ledger.js';

type ToolItem = Extract<TurnItem, { kind: TurnItemKind.TOOL }>;
type TextItem = Extract<TurnItem, { kind: TurnItemKind.ASSISTANT }>;

export class TurnObserver implements RunObserver {
  private readonly tools = new Map<string, { item: ToolItem; start: number }>();
  private readonly texts = new Map<string, TextItem>();
  private ordinal = 1;
  private lastText?: TextItem;
  private pending = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failure: unknown;
  constructor(
    private readonly ledger: ConversationLedger,
    private readonly conversationId: string,
    private readonly turnId: string,
  ) {}
  private emit(
    item: TurnItem,
    kind:
      | ConversationEventKind.ITEM_STARTED
      | ConversationEventKind.ITEM_COMPLETED,
  ) {
    this.flush();
    this.ledger.transaction((tx) =>
      this.ledger.append(tx, {
        version: CONVERSATION_CONTRACT_VERSION,
        conversationId: this.conversationId,
        turnId: this.turnId,
        seq: this.ledger.cursor(this.conversationId).seq + 1,
        at: Date.now(),
        kind,
        itemId: item.itemId,
        payload: item,
      }),
    );
  }
  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.failure) {
      throw this.failure;
    }
    if (!this.pending || !this.lastText) {
      return;
    }
    const text = this.pending;
    const itemId = this.lastText.itemId;
    this.ledger.transaction((tx) =>
      this.ledger.append(tx, {
        version: CONVERSATION_CONTRACT_VERSION,
        conversationId: this.conversationId,
        turnId: this.turnId,
        seq: this.ledger.cursor(this.conversationId).seq + 1,
        at: Date.now(),
        kind: ConversationEventKind.ITEM_DELTA,
        itemId,
        payload: { text },
      }),
    );
    this.pending = '';
  }
  onToolTarget: NonNullable<RunObserver['onToolTarget']> = (target) => {
    const tool = this.tools.get(target.runId + ':' + target.toolCallId);
    if (tool) {
      tool.item.data.paths = target.paths;
      tool.item.data.count = target.count;
    }
  };
  onEvent = (event: AgentEvent) => {
    if (event.type === EAgentEventType.TOOL_CALL_STARTED) {
      const item: ToolItem = {
        itemId: randomUUID(),
        ordinal: ++this.ordinal,
        status: TurnItemStatus.RUNNING,
        kind: TurnItemKind.TOOL,
        data: {
          runId: event.runId,
          toolCallId: event.toolCallId,
          name: event.toolName,
          paths: [],
          count: null,
          elapsedMs: null,
          errorCode: null,
        },
      };
      this.tools.set(event.runId + ':' + event.toolCallId, {
        item,
        start: event.elapsedMs,
      });
      this.emit(item, ConversationEventKind.ITEM_STARTED);
    } else if (event.type === EAgentEventType.TOOL_CALL_FINISHED) {
      const key = event.runId + ':' + event.toolCallId;
      const tool = this.tools.get(key);
      if (!tool) {
        return;
      }
      tool.item.status = event.success
        ? TurnItemStatus.SUCCEEDED
        : TurnItemStatus.FAILED;
      tool.item.data.elapsedMs = Math.round(event.elapsedMs - tool.start);
      tool.item.data.errorCode = event.success ? null : event.errorCode;
      this.emit(tool.item, ConversationEventKind.ITEM_COMPLETED);
      this.tools.delete(key);
    } else if (event.type === EAgentEventType.TEXT_DELTA) {
      const key = event.runId + ':' + event.step;
      let item = this.texts.get(key);
      if (!item) {
        item = {
          itemId: randomUUID(),
          ordinal: ++this.ordinal,
          status: TurnItemStatus.RUNNING,
          kind: TurnItemKind.ASSISTANT,
          data: {
            runId: event.runId,
            step: event.step,
            text: '',
            final: false,
            truncated: false,
            inputTokens: null,
            outputTokens: null,
          },
        };
        this.emit(item, ConversationEventKind.ITEM_STARTED);
        this.texts.set(key, item);
      }
      if (item !== this.lastText) {
        this.flush();
      }
      this.lastText = item;
      if (item.data.truncated) {
        return;
      }
      const remaining =
        CONVERSATION_ASSISTANT_SEGMENT_BYTE_LIMIT -
        Buffer.byteLength(item.data.text);
      let delta = event.text;
      if (Buffer.byteLength(delta) > remaining) {
        let bytes = 0;
        let end = 0;
        for (const char of delta) {
          bytes += Buffer.byteLength(char);
          if (bytes > remaining) {
            break;
          }
          end += char.length;
        }
        delta = delta.slice(0, end);
        item.data.truncated = true;
      }
      this.pending += delta;
      item.data.text += delta;
      if (Buffer.byteLength(this.pending) >= 4096) {
        this.flush();
      } else {
        this.timer ??= setTimeout(() => {
          try {
            this.flush();
          } catch (error) {
            this.failure = error;
          }
        }, 80);
      }
    } else if (event.type === EAgentEventType.MODEL_FINISHED) {
      const item = this.texts.get(event.runId + ':' + event.step);
      if (item) {
        item.data.inputTokens = event.usage.inputTokens ?? null;
        item.data.outputTokens = event.usage.outputTokens ?? null;
        item.status = TurnItemStatus.SUCCEEDED;
        this.emit(item, ConversationEventKind.ITEM_COMPLETED);
      }
    } else {
      this.flush();
    }
  };
  finish(status: TurnItemStatus, reply?: string) {
    this.flush();
    const final = reply
      ? [...this.texts.values()]
          .reverse()
          .find((item) => item.data.text.trim() === reply)
      : undefined;
    for (const item of this.texts.values()) {
      if (final && item !== final && item.data.text.trim() === reply) {
        item.data.text = '';
        this.emit(item, ConversationEventKind.ITEM_COMPLETED);
      }
      if (item === final || item.status === TurnItemStatus.RUNNING) {
        item.status = status;
        item.data.final = item === final;
        this.emit(item, ConversationEventKind.ITEM_COMPLETED);
      }
    }
    for (const { item } of this.tools.values()) {
      item.status = status;
      this.emit(item, ConversationEventKind.ITEM_COMPLETED);
    }
    return { ordinal: this.ordinal + 1, hasFinal: Boolean(final) };
  }
}
