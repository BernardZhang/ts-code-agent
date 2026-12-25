export const ledgerSchema = `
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
`;
