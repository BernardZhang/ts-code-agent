# 工作台会话协议 v1

T0 冻结本页。Host、IPC 和 Web 共用 `apps/agent-host/src/conversations/contract.ts` 的严格 Zod schema、枚举和推导类型，由 `ui-contract.ts` 导出。下列 TypeScript 定义线上的字段，SQL 定义落库约束。新增字段或变更语义先更新本页和双端回放夹具。

```ts
enum TurnStatus {
  RUNNING = 'running',
  WAITING_AUTHORIZATION = 'waiting_authorization',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  INTERRUPTED = 'interrupted',
}
enum TurnItemKind {
  USER = 'user',
  ASSISTANT = 'assistant',
  TOOL = 'tool',
  CHANGE = 'change',
  WRITE = 'write',
  VALIDATION = 'validation',
  AUTHORIZATION = 'authorization',
  DELIVERY = 'delivery',
  UNDO = 'undo',
  ERROR = 'error',
  LEGACY = 'legacy',
}
enum TurnItemStatus {
  RUNNING = 'running',
  WAITING = 'waiting',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  INTERRUPTED = 'interrupted',
  DECLINED = 'declined',
  EXPIRED = 'expired',
}
enum ConversationEventKind {
  TURN_STARTED = 'turn_started',
  TURN_UPDATED = 'turn_updated',
  TURN_FINISHED = 'turn_finished',
  ITEM_STARTED = 'item_started',
  ITEM_DELTA = 'item_delta',
  ITEM_COMPLETED = 'item_completed',
}
enum TurnIntent {
  AUTO = 'auto',
  NEW_TASK = 'new_task',
  REVISE = 'revise',
  ACTION = 'action',
  LEGACY = 'legacy',
}
enum ActionKind {
  AUTHORIZE = 'authorize',
  DECLINE = 'decline',
  VERIFY = 'verify',
  UNDO = 'undo',
  APPROVE = 'approve',
  RESUME = 'resume',
  RESUME_DELIVERY = 'resume_delivery',
  WITHDRAW_DELIVERY = 'withdraw_delivery',
}
enum FrameKind {
  EVENTS = 'events',
  RESYNC = 'resync',
  LIST_CHANGED = 'list_changed',
}
enum ConversationErrorCode {
  INVALID = 'invalid',
  NOT_FOUND = 'not_found',
  BUSY = 'busy',
  REQUEST_CONFLICT = 'request_conflict',
  STALE_BINDING = 'stale_binding',
  STALE_REVISION = 'stale_revision',
  EXPIRED = 'expired',
  UNAVAILABLE = 'unavailable',
  TOO_LARGE = 'too_large',
  STORAGE = 'storage',
}
type Id = string;
type Binding = { taskId: Id; revision: number; candidateId: Id };
type Conversation = {
  conversationId: Id;
  projectId: Id | null;
  workspaceIdentity: string;
  executionMode: ExecutionMode;
  configRevision: number;
  title: string;
  updatedAt: number;
  current: Binding | null;
  active: { turnId: Id; status: TurnStatus } | null;
  writable: boolean;
};
type Turn = {
  turnId: Id;
  ordinal: number;
  requestId: Id;
  intent: TurnIntent;
  status: TurnStatus;
  binding: Binding | null;
  model: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  sourceItemId: Id | null;
};
type FileChange = {
  path: string;
  kind: ChangeKind;
  added: number | null;
  removed: number | null;
};
type ItemData = {
  [TurnItemKind.USER]: { text: string; references: string[] };
  [TurnItemKind.ASSISTANT]: {
    runId: Id;
    step: number;
    text: string;
    final: boolean;
    truncated: boolean;
    inputTokens: number | null;
    outputTokens: number | null;
  };
  [TurnItemKind.TOOL]: {
    runId: Id;
    toolCallId: Id;
    name: string;
    paths: string[];
    count: number | null;
    elapsedMs: number | null;
    errorCode: string | null;
  };
  [TurnItemKind.CHANGE]: Binding & {
    beforeTree: string;
    afterTree: string;
    files: FileChange[];
  };
  [TurnItemKind.WRITE]: Binding & {
    checkpointId: Id;
    writtenPaths: string[];
    conflictPath: string | null;
  };
  [TurnItemKind.VALIDATION]: Binding & {
    attemptId: Id;
    checkpointId: Id | null;
    channel: ValidationChannel;
    argv: string[];
    exitCode: number | null;
    elapsedMs: number | null;
    summary: string;
    truncated: boolean;
  };
  [TurnItemKind.AUTHORIZATION]: Binding & {
    challenge: DirectChallenge;
    checkpointId: Id;
    attemptId: Id;
    scope: GrantScope | null;
  };
  [TurnItemKind.DELIVERY]: Binding & { deliveryId: Id; status: IntentStatus };
  [TurnItemKind.UNDO]: Binding & {
    checkpointIds: Id[];
    restoredPaths: string[];
    conflictPath: string | null;
  };
  [TurnItemKind.ERROR]: { code: string; detail: string };
  [TurnItemKind.LEGACY]: {
    text: string | null;
    binding: Binding | null;
    inputTokens: (number | null)[];
  };
};
type Item = {
  [K in TurnItemKind]: {
    itemId: Id;
    ordinal: number;
    status: TurnItemStatus;
    kind: K;
    data: ItemData[K];
  };
}[TurnItemKind];
type Event = {
  version: 1;
  conversationId: Id;
  seq: number;
  turnId: Id;
  at: number;
} & (
  | {
      kind:
        | ConversationEventKind.TURN_STARTED
        | ConversationEventKind.TURN_UPDATED
        | ConversationEventKind.TURN_FINISHED;
      payload: { turn: Turn; conversation: Conversation };
    }
  | {
      kind:
        | ConversationEventKind.ITEM_STARTED
        | ConversationEventKind.ITEM_COMPLETED;
      itemId: Id;
      payload: Item;
    }
  | {
      kind: ConversationEventKind.ITEM_DELTA;
      itemId: Id;
      payload: { text: string };
    }
);
type Frame = { hostId: Id; version: 1 } & (
  | {
      kind: FrameKind.EVENTS;
      conversationId: Id;
      streamId: Id;
      events: Event[];
    }
  | { kind: FrameKind.RESYNC; conversationId: Id; streamId: Id }
  | { kind: FrameKind.LIST_CHANGED }
);
```

复用现有 ExecutionMode、ChangeKind、ValidationChannel、GrantScope、IntentStatus、DirectChallenge。新会话、轮、条目、请求和流 ID 用 UUID，旧领域 ID 沿用原 schema。序号从 1 起，时间用 Unix 毫秒，数值均为安全整数，退出码允许负数。工具错误码复用 Core，错误项复用 Host/候选错误码。仅 ASSISTANT 允许追加文本，完成事件以完整条目替换临时投影。单次结果可直接发 ITEM_COMPLETED。等待中的授权项由 ITEM_STARTED 创建，消费、拒绝或过期时原位完成。轮状态变化同步携带会话摘要。

## 请求和响应

```ts
type ReferenceQuery = {
  projectId: Id | null;
  workspaceIdentity: string;
  executionMode: ExecutionMode;
  expected: Binding | null;
  prefix: string;
  cursor: string | null;
};
type ReferencePage = { paths: string[]; nextCursor: string | null };
type CreateConversation = {
  conversationId: Id;
  projectId: Id | null;
  workspaceIdentity: string;
  executionMode: ExecutionMode;
  configRevision: number;
};
type StartTurn = {
  requestId: Id;
  text: string;
  references: string[];
  model: string | null;
  intent: TurnIntent.AUTO | TurnIntent.NEW_TASK | TurnIntent.REVISE;
  expected: Binding | null;
};
type Action = { requestId: Id; sourceItemId: Id; expected: Binding } & (
  | { kind: ActionKind.AUTHORIZE; challengeId: Id; scope: GrantScope }
  | { kind: ActionKind.DECLINE; challengeId: Id }
  | { kind: ActionKind.VERIFY }
  | { kind: ActionKind.UNDO | ActionKind.RESUME; checkpointId: Id }
  | {
      kind: ActionKind.APPROVE;
      patchDigest: string;
      attemptId: Id | null;
      allowUnverified: boolean;
    }
  | {
      kind: ActionKind.RESUME_DELIVERY | ActionKind.WITHDRAW_DELIVERY;
      deliveryId: Id;
    }
);
type Receipt = {
  conversationId: Id;
  turnId: Id;
  requestId: Id;
  status: TurnStatus;
  seq: number;
};
type Snapshot = {
  version: 1;
  hostId: Id;
  streamId: Id;
  seq: number;
  conversation: Conversation;
  turns: (Turn & { items: Item[] })[];
  nextBefore: number | null;
};
type Failure = {
  code: ConversationErrorCode;
  detail: string;
  activeTurnId: Id | null;
  current: Binding | null;
};
```

| 方法与路径（相对 /api）                       | 输入                           | 成功响应                                                                      |
| --------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------- |
| POST /conversation-references                 | ReferenceQuery                 | 200 ReferencePage，最多 50 条                                                 |
| POST /conversations                           | CreateConversation             | 201 Conversation，重试 200                                                    |
| GET /conversations                            | 可选 cursor，Host 签发的分页键 | 200 { conversations: Conversation[], nextCursor: string 或 null }，每页 50 条 |
| GET /conversations/:id                        | 可选 before，独占轮序号        | 200 Snapshot，最近 20 轮按升序，nextBefore 为最早序号                         |
| POST /conversations/:id/turns                 | StartTurn                      | 202 Receipt                                                                   |
| POST /conversations/:id/turns/:turnId/actions | Action                         | 202 Receipt，授权和拒绝返回原轮，其余返回操作轮                               |
| POST /conversations/:id/turns/:turnId/cancel  | { requestId: Id }              | 202 Receipt，已结束返回 200                                                   |
| GET /conversations/:id/events                 | streamId、afterSeq 必填        | 200 SSE Frame，首帧允许空批次，每批最多 100 条                                |
| GET /conversations/events                     | 无参数                         | 200 SSE LIST_CHANGED，连接后先发一次                                          |

路径建议只查有权读取的当前候选清单或所选工作区文件列表，首次发送前即可调用。按路径排序，游标绑定查询及版本，提交时按真实生成树复核。正文和引用均用 UTF-8 计量，正文非空、最多 32 KiB，引用最多 8 个不同相对路径。model 沿用 256 字符上限。无项目时 configRevision 为 0。

桌面读取和命令同表，两个 SSE 入口由专用订阅 IPC 实现。先验证路由归属和输入，再查幂等记录，最后校验当前状态。相同请求返回原受理结果，跨路径或载荷变化返回 409。摘要取规范化 DTO、方法与路径的 SHA-256。错误体用 Failure，非法输入 400、未知资源 404、并发或过期 409、超限 413、存储失败 500、能力不可用 503。鉴权沿用本机 HTTP 规则。

expected 必须匹配当前绑定，REVISE 要求非空。AUTO 继续可修订任务，交付或撤销后从新基线开始。model 为 null 时取 Host 默认值。授权必须绑定当前等待项；批准复验原候选、审阅集、策略及 attempt，沿用现有未验证例外。所有动作按服务端记录解析目标。审阅修改推进 revision 时同步发送 TURN_UPDATED，保留原条目的候选身份。直写验证的 sourceItemId 指向 WRITE，审阅验证及批准指向 CHANGE，交付恢复指向 DELIVERY，撤销和直写恢复指向 WRITE，授权或拒绝指向 AUTHORIZATION。历史页的 seq 仅表示读取时刻，合并旧页时保留实时游标，已加载轮按新版本优先。操作涉及未加载轮时按序号加载旧页或刷新快照。

## SQLite 迁移

五张主表和一张请求回执表。授权、拒绝和取消可以共用一轮，所以独立保存每次命令的幂等结果。启用外键，所有 JSON 由对应 schema 校验。旧任务的历史轮使用确定性 UUID，时间未知为 NULL。

```sql
CREATE TABLE conversations (
  conversationId TEXT PRIMARY KEY, projectId TEXT, workspaceIdentity TEXT NOT NULL,
  executionMode TEXT NOT NULL CHECK(executionMode IN ('isolated_review','direct')),
  configRevision INTEGER NOT NULL CHECK(configRevision>=0), createDigest TEXT NOT NULL,
  title TEXT NOT NULL, updatedAt INTEGER NOT NULL, streamId TEXT NOT NULL UNIQUE,
  seq INTEGER NOT NULL DEFAULT 0, prunedThrough INTEGER NOT NULL DEFAULT 0,
  CHECK(prunedThrough BETWEEN 0 AND seq)
) STRICT;
CREATE TABLE conversation_tasks (
  taskId TEXT PRIMARY KEY REFERENCES tasks(id), conversationId TEXT NOT NULL REFERENCES conversations,
  isCurrent INTEGER NOT NULL CHECK(isCurrent IN (0,1)), UNIQUE(conversationId,taskId)
) STRICT;
CREATE UNIQUE INDEX one_current ON conversation_tasks(conversationId) WHERE isCurrent=1;
CREATE TABLE turns (
  turnId TEXT PRIMARY KEY, conversationId TEXT NOT NULL REFERENCES conversations,
  ordinal INTEGER NOT NULL CHECK(ordinal>0), requestId TEXT NOT NULL UNIQUE,
  intent TEXT NOT NULL CHECK(intent IN ('auto','new_task','revise','action','legacy')),
  status TEXT NOT NULL CHECK(status IN ('running','waiting_authorization','completed','failed','cancelled','interrupted')),
  taskId TEXT, revision INTEGER CHECK(revision>=0), candidateId TEXT, model TEXT,
  startedAt INTEGER, finishedAt INTEGER, sourceItemId TEXT REFERENCES turn_items(itemId),
  UNIQUE(conversationId,ordinal), UNIQUE(conversationId,turnId),
  FOREIGN KEY(conversationId,taskId) REFERENCES conversation_tasks(conversationId,taskId),
  CHECK((taskId IS NULL AND revision IS NULL AND candidateId IS NULL) OR
        (taskId IS NOT NULL AND revision IS NOT NULL AND candidateId IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX one_active ON turns(conversationId) WHERE status IN ('running','waiting_authorization');
CREATE TABLE turn_items (
  itemId TEXT PRIMARY KEY, turnId TEXT NOT NULL REFERENCES turns,
  ordinal INTEGER NOT NULL CHECK(ordinal>0),
  kind TEXT NOT NULL CHECK(kind IN ('user','assistant','tool','change','write','validation','authorization','delivery','undo','error','legacy')),
  status TEXT NOT NULL CHECK(status IN ('running','waiting','succeeded','failed','cancelled','interrupted','declined','expired')),
  dataJson TEXT NOT NULL CHECK(json_valid(dataJson)), UNIQUE(turnId,ordinal), UNIQUE(turnId,itemId)
) STRICT;
CREATE TABLE conversation_events (
  conversationId TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0), version INTEGER NOT NULL CHECK(version=1),
  turnId TEXT NOT NULL, itemId TEXT, at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('turn_started','turn_updated','turn_finished','item_started','item_delta','item_completed')),
  payloadJson TEXT NOT NULL CHECK(json_valid(payloadJson)), PRIMARY KEY(conversationId,seq),
  FOREIGN KEY(conversationId,turnId) REFERENCES turns(conversationId,turnId),
  FOREIGN KEY(turnId,itemId) REFERENCES turn_items(turnId,itemId),
  CHECK((itemId IS NULL)=(kind IN ('turn_started','turn_updated','turn_finished')))
) STRICT;
CREATE TABLE conversation_requests (
  requestId TEXT PRIMARY KEY, conversationId TEXT NOT NULL, turnId TEXT NOT NULL,
  digest TEXT NOT NULL, receiptJson TEXT NOT NULL CHECK(json_valid(receiptJson)),
  FOREIGN KEY(conversationId,turnId) REFERENCES turns(conversationId,turnId)
) STRICT;
```

在同一写事务内校验源条目归属、更新投影、分配 seq、追加事件和保存回执。项目 ID 留作历史归属，删除或换根后按身份校验禁止写入。旧库回填不模拟实时事件。校验通过后更新迁移版本。直写报告另按 attempt 保存原始证据，条目仅引用摘要。授权消费与 challenge 状态、预算及请求回执同时提交。
