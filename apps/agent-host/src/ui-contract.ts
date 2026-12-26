import type { DeliverySnapshot } from '@ts-code-agent/code-agent';
import { z } from 'zod';
import {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRuleKind,
  approvalRuleSchema,
  DIRECT_ARGV_BYTE_LIMIT,
  directArgvSchema,
  directChallengeSchema,
  ExecutionMode,
  GrantScope,
  idSchema,
  inputTokensSchema,
  IntentStatus,
  oidSchema,
  revisionSchema,
  ValidationChannel,
  type ApprovalRule,
  type DirectChallenge,
} from './shared-contract.js';
import {
  ChangeKind,
  HOST_REQUEST_BODY_LIMIT,
  TASK_REPLY_CONTEXT_LIMIT,
  WorkspaceEntryKind,
  WorkspaceMode,
  type CandidateFiles,
  type FilePreview,
  type ModelCatalog,
  type ProjectSummary,
  type TaskReplyContext,
  type Workspace,
  type WorkspaceFiles,
} from './workspace-contract.js';

export {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRuleKind,
  approvalRuleSchema,
  ChangeKind,
  DIRECT_ARGV_BYTE_LIMIT,
  directArgvSchema,
  directChallengeSchema,
  ExecutionMode,
  GrantScope,
  HOST_REQUEST_BODY_LIMIT,
  IntentStatus,
  TASK_REPLY_CONTEXT_LIMIT,
  ValidationChannel,
  WorkspaceEntryKind,
  WorkspaceMode,
  type ApprovalRule,
  type CandidateFiles,
  type DirectChallenge,
  type FilePreview,
  type ModelCatalog,
  type ProjectSummary,
  type TaskReplyContext,
  type Workspace,
  type WorkspaceFiles,
};

export * from './conversations/contract.js';
export * from './speech/speech-contract.js';

export const VERIFY_CHECK = 'isolated-validation';

export enum ActivityStatus {
  RUNNING = 'running',
  STOPPING = 'stopping',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  INTERRUPTED = 'interrupted',
}

export enum HostErrorCode {
  AUTHENTICATION_REQUIRED = 'authenticationRequired',
  ORIGIN_REJECTED = 'originRejected',
  ASSET_NOT_FOUND = 'assetNotFound',
  TOO_MANY_ACTIVITY_STREAMS = 'tooManyActivityStreams',
  HOST_ERROR = 'hostError',
  HOST_CLOSING = 'hostClosing',
  ROUTE_NOT_FOUND = 'routeNotFound',
  JSON_REQUIRED = 'jsonRequired',
  RUN_NOT_ACTIVE = 'runNotActive',
  INVALID_PROJECT = 'invalidProject',
  PROJECT_NOT_FOUND = 'projectNotFound',
  WORKSPACE_CHANGED = 'workspaceChanged',
  WORKSPACE_NOT_CONFIGURED = 'workspaceNotConfigured',
  WORKSPACE_ACCESS_FAILED = 'workspaceAccessFailed',
  WORKSPACE_SNAPSHOT_FAILED = 'workspaceSnapshotFailed',
  INVALID_PREVIEW_PATH = 'invalidPreviewPath',
  INVALID_TASK = 'invalidTask',
  INVALID_REVISION = 'invalidRevision',
  INVALID_REVIEW = 'invalidReview',
  INVALID_REVIEW_REVISION = 'invalidReviewRevision',
  INVALID_VERIFICATION = 'invalidVerification',
  INVALID_APPROVAL = 'invalidApproval',
  INVALID_RECORDED_APPROVAL = 'invalidRecordedApproval',
  CANDIDATE_NOT_FOUND = 'candidateNotFound',
  REVIEW_ARTIFACT_CHANGED = 'reviewArtifactChanged',
  STALE_REVISION = 'staleRevision',
  REVISION_LIMIT_REACHED = 'revisionLimitReached',
  DIRECTORY_WRITE_STARTED = 'directoryWriteStarted',
  VERIFICATION_POLICY_CHANGED = 'verificationPolicyChanged',
  VERIFICATION_NOT_CONFIGURED = 'verificationNotConfigured',
  VERIFICATION_RUNNING = 'verificationRunning',
  VERIFICATION_CANCELLED = 'verificationCancelled',
  VERIFICATION_FAILED = 'verificationFailed',
  TASK_RUNNING = 'taskRunning',
  DELIVERY_IN_PROGRESS = 'deliveryInProgress',
  ALREADY_DELIVERED = 'alreadyDelivered',
  OLLAMA_MODEL_UNAVAILABLE = 'ollamaModelUnavailable',
  OLLAMA_MODELS_UNAVAILABLE = 'ollamaModelsUnavailable',
  CANDIDATE_GENERATION_CANCELLED = 'candidateGenerationCancelled',
  CANDIDATE_MODEL_TIMEOUT = 'candidateModelTimeout',
  CANDIDATE_MODEL_NETWORK = 'candidateModelNetwork',
  CANDIDATE_MODEL_HTTP = 'candidateModelHttp',
  CANDIDATE_MODEL_PROTOCOL = 'candidateModelProtocol',
  CANDIDATE_MODEL_UNSUPPORTED = 'candidateModelUnsupported',
  CANDIDATE_CONTEXT_LIMIT = 'candidateContextLimit',
  CANDIDATE_CONTEXT_INVALID = 'candidateContextInvalid',
  CANDIDATE_PROPOSAL_MISSING = 'candidateProposalMissing',
  CANDIDATE_GENERATION_FAILED = 'candidateGenerationFailed',
  EXECUTION_MODE_MISMATCH = 'executionModeMismatch',
  CHECKPOINT_CONFLICT = 'checkpointConflict',
  GRANT_EXPIRED = 'grantExpired',
  VALIDATION_CHANNEL_UNAVAILABLE = 'validationChannelUnavailable',
  RUN_REQUEST_ID_REQUIRED = 'runRequestIdRequired',
  PENDING_OPERATION_EXISTS = 'pendingOperationExists',
  UNKNOWN = 'unknownHostError',
}

export enum DirectAction {
  AUTHORIZE = 'authorize',
  DECLINE = 'decline',
  VERIFY = 'verify',
  UNDO = 'undo',
  RESUME = 'resume',
}

export enum DirectCheckpointStatus {
  PENDING = 'pending',
  APPLIED = 'applied',
  CONFLICT = 'conflict',
  UNDONE = 'undone',
}

export enum DirectValidationStatus {
  IDLE = 'idle',
  AWAITING_AUTHORIZATION = 'awaiting_authorization',
  RUNNING = 'running',
  PASSED = 'passed',
  FAILED = 'failed',
  ENVIRONMENT_ERROR = 'environment_error',
  STALE = 'stale',
}

export const DIRECT_MAX_REPAIRS_LIMIT = 3;

export enum DeliveryReadinessReason {
  READY = 'ready',
  NO_REVIEW_ITEMS = 'no_review_items',
  REVIEW_REQUIRED = 'review_required',
  VERIFICATION_NOT_CONFIGURED = 'verification_not_configured',
  VERIFICATION_REQUIRED = 'verification_required',
  VERIFICATION_RUNNING = 'verification_running',
  VERIFICATION_POLICY_CHANGED = 'verification_policy_changed',
  CONFLICT = 'conflict',
  DELIVERY_PENDING = 'delivery_pending',
  DELIVERED = 'delivered',
  DIRECTORY_WRITE_STARTED = 'directory_write_started',
}

export interface AgentDesktop {
  observeConversation?(
    cursor: import('./conversations/contract.js').StreamCursor | null,
    listener: (frame: unknown) => void,
  ): () => void;
  selectWorkspace(): Promise<string | null>;
  selectProjectFolder(): Promise<string | null>;
  request(
    path: string,
    method: 'GET' | 'POST',
    body?: string,
  ): Promise<{ status: number; body: string }>;
}

export const workspaceSchema: z.ZodType<Workspace> = z.strictObject({
  path: z.string().min(1),
  mode: z.enum(WorkspaceMode),
});

export const projectSummarySchema: z.ZodType<ProjectSummary> = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).max(120),
  workspace: workspaceSchema,
});

export const projectListResponseSchema = z.strictObject({
  projects: z.array(projectSummarySchema),
});

export const modelCatalogSchema: z.ZodType<ModelCatalog> = z.strictObject({
  models: z.array(z.string().min(1)),
  defaultModel: z.string().min(1).nullable(),
});

export const workspaceFilesSchema: z.ZodType<WorkspaceFiles> = z.strictObject({
  root: z.string().min(1),
  entries: z.array(
    z.strictObject({
      path: z.string().min(1),
      kind: z.enum(WorkspaceEntryKind),
    }),
  ),
  partial: z.boolean(),
});

export const candidateFilesSchema: z.ZodType<CandidateFiles> = z.strictObject({
  candidateId: idSchema,
  patch: z.string(),
  patchDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  reviewDetails: z
    .array(
      z.strictObject({
        id: idSchema,
        path: z.string(),
        line: revisionSchema,
        header: z.string().nullable(),
      }),
    )
    .optional(),
  files: z.array(
    z.strictObject({
      path: z.string().min(1),
      kind: z.enum(ChangeKind),
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    }),
  ),
});

export const filePreviewSchema: z.ZodType<FilePreview> = z.strictObject({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
  text: z.string(),
  binary: z.boolean(),
  truncated: z.boolean(),
});

export const deliverySnapshotSchema: z.ZodType<DeliverySnapshot> =
  z.strictObject({
    revision: revisionSchema,
    candidateId: idSchema,
    tree: oidSchema,
    reviewItemIds: z.array(idSchema),
    reviewDetails: z
      .array(
        z.strictObject({
          id: idSchema,
          path: z.string().min(1).max(4096),
          header: z.string().max(512).nullable(),
          line: revisionSchema,
        }),
      )
      .optional(),
    patchDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    reviewedItemIds: z.array(idSchema),
    policyId: idSchema,
    requiredCheckIds: z.array(idSchema),
    verification: z
      .strictObject({
        candidateId: idSchema,
        tree: oidSchema,
        policyId: idSchema,
        attemptId: idSchema,
        running: z.boolean(),
        passedCheckIds: z.array(idSchema),
        report: z
          .strictObject({
            exitCode: z.number().int().nullable(),
            elapsedMs: z.number().int().nonnegative().nullable(),
            output: z.string().max(65536),
          })
          .optional(),
      })
      .nullable(),
    unresolvedConflict: z.boolean(),
  });

export const deliveryReadinessSchema = z.strictObject({
  ready: z.boolean(),
  reasons: z.array(z.enum(DeliveryReadinessReason)).min(1),
  candidateId: idSchema,
  revision: revisionSchema,
  reviewedCount: z.number().int().nonnegative(),
  reviewItemCount: z.number().int().nonnegative(),
  passedRequiredCheckCount: z.number().int().nonnegative(),
  requiredCheckCount: z.number().int().nonnegative(),
});

export type DeliveryReadiness = z.infer<typeof deliveryReadinessSchema>;

export const taskSummarySchema = z.strictObject({
  taskId: idSchema,
  goal: z.string().nullable(),
  projectId: z.uuid().optional(),
});

export type TaskSummary = z.infer<typeof taskSummarySchema>;

export const hostOverviewSchema = z.strictObject({
  taskIds: z.array(idSchema),
  tasks: z.array(taskSummarySchema),
  canStart: z.boolean(),
  canVerify: z.boolean(),
  workspace: workspaceSchema.nullable().optional(),
  workspaceUnavailable: z.boolean().optional(),
  workspaceIdentity: z.string().nullable().optional(),
});

export type HostOverview = z.infer<typeof hostOverviewSchema>;

export const taskDeliverySchema = z.strictObject({
  status: z.enum(IntentStatus),
  ref: z.string().nullable(),
  commit: z.string().nullable(),
  conflictPath: z.string().nullable().optional(),
  writeStarted: z.boolean().optional(),
});

export type TaskDelivery = z.infer<typeof taskDeliverySchema>;

export const taskFeedbackSchema = z.strictObject({
  candidateId: idSchema,
  text: z.string(),
  inputTokens: inputTokensSchema.optional(),
});

export type TaskFeedback = z.infer<typeof taskFeedbackSchema>;

export const directoryChangeSchema = z.strictObject({
  path: z.string().min(1),
  kind: z.enum(ChangeKind),
});

export const validationPresetSchema = z.strictObject({
  channel: z.enum(ValidationChannel),
  entryPath: z.string().min(1).max(1024).optional(),
  argv: directArgvSchema.optional(),
  image: z.string().min(1).max(512).optional(),
  label: z.string().min(1).max(200).optional(),
  policyId: z.string().min(1).max(128).optional(),
});

export type ValidationPreset = z.infer<typeof validationPresetSchema>;

export const detectedValidationOptionSchema = z.strictObject({
  channel: z.enum(ValidationChannel),
  label: z.string().min(1).max(200),
  reason: z.string().min(1).max(400),
  entryPath: z.string().min(1).max(1024).optional(),
  argv: directArgvSchema.optional(),
  image: z.string().min(1).max(512).optional(),
});

export type DetectedValidationOption = z.infer<
  typeof detectedValidationOptionSchema
>;

export const projectGrantSummarySchema = z.strictObject({
  channel: z.enum(ValidationChannel),
  argv: directArgvSchema,
  policyId: z.string().min(1).max(128),
  grantedAt: z.number().int().nonnegative(),
});

export type ProjectGrantSummary = z.infer<typeof projectGrantSummarySchema>;

export const projectExecutionSettingsSchema = z.strictObject({
  workspaceIdentity: z.string().optional(),
  projectId: z.uuid(),
  executionMode: z.enum(ExecutionMode),
  configRevision: revisionSchema,
  maxRepairs: z.number().int().min(0).max(DIRECT_MAX_REPAIRS_LIMIT),
  preset: validationPresetSchema.nullable(),
  detectedOptions: z.array(detectedValidationOptionSchema),
  grantSummary: projectGrantSummarySchema.nullable(),
  capabilities: z.strictObject({
    staticAvailable: z.boolean(),
    localSandboxAvailable: z.boolean(),
    localSandboxReason: z.string().optional(),
    dockerAvailable: z.boolean(),
  }),
});

export type ProjectExecutionSettings = z.infer<
  typeof projectExecutionSettingsSchema
>;

export const updateProjectExecutionInputSchema = z.strictObject({
  expectedConfigRevision: revisionSchema,
  executionMode: z.enum(ExecutionMode).optional(),
  maxRepairs: z.number().int().min(0).max(DIRECT_MAX_REPAIRS_LIMIT).optional(),
  preset: validationPresetSchema.nullable().optional(),
  revokeGrant: z.boolean().optional(),
});

export type UpdateProjectExecutionInput = z.infer<
  typeof updateProjectExecutionInputSchema
>;

export const directRunDetailSchema = z.strictObject({
  checkpointId: idSchema.nullable(),
  checkpointStatus: z.enum(DirectCheckpointStatus).nullable(),
  writtenPaths: z.array(z.string().min(1)),
  conflictPath: z.string().nullable(),
  validationChannel: z.enum(ValidationChannel).nullable(),
  validationStatus: z.enum(DirectValidationStatus),
  validationSummary: z.string(),
  exitCode: z.number().int().nullable(),
  elapsedMs: z.number().int().nonnegative().nullable(),
  output: z.string().max(65536),
  truncated: z.boolean(),
  remainingRepairs: z.number().int().nonnegative(),
  entryPath: z.string().nullable(),
  canUndo: z.boolean(),
  canResume: z.boolean(),
  canVerify: z.boolean(),
  pendingChallenge: directChallengeSchema.nullable(),
});

export type DirectRunDetail = z.infer<typeof directRunDetailSchema>;

export const directTaskActionInputSchema = z.strictObject({
  action: z.enum(DirectAction),
  revision: revisionSchema,
  requestId: idSchema,
  scope: z.enum(GrantScope).optional(),
  challengeId: idSchema.optional(),
  checkpointId: idSchema.optional(),
});

export type DirectTaskActionInput = z.infer<typeof directTaskActionInputSchema>;

export enum TaskTurnKind {
  USER_GOAL = 'user_goal',
  USER_REVISION = 'user_revision',
  CLARIFICATION = 'clarification',
  AUTO_REPAIR = 'auto_repair',
  TIMELINE_EVENT = 'timeline_event',
}

export const taskTurnSchema = z.object({
  turnSeq: z.number().int(),
  kind: z.enum(TaskTurnKind),
  text: z.string(),
  reply: z.string(),
  revision: revisionSchema.nullable(),
  candidateId: z.string().nullable(),
  turnChanges: z.array(z.object({ path: z.string(), kind: z.string() })),
  inputTokens: inputTokensSchema,
  createdAt: z.number(),
  trimmed: z.boolean().optional(),
});
export type TaskTurn = z.infer<typeof taskTurnSchema>;
export const taskDetailSchema = z.strictObject({
  taskId: idSchema,
  projectId: z.uuid().optional(),
  executionMode: z.enum(ExecutionMode).optional(),
  parent: oidSchema,
  workspace: workspaceSchema,
  changes: z.array(directoryChangeSchema).optional(),
  goal: z.string().nullable(),
  inputTokens: inputTokensSchema.optional(),
  feedback: z.array(taskFeedbackSchema),
  turns: z.array(taskTurnSchema).optional(),
  snapshot: deliverySnapshotSchema,
  delivery: taskDeliverySchema.nullable(),
  currentPolicyId: z.string().nullable(),
  deliveryReadiness: deliveryReadinessSchema.optional(),
  direct: directRunDetailSchema.nullable().optional(),
});

export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const candidateHistoryResponseSchema = z.strictObject({
  candidates: z.array(deliverySnapshotSchema),
});

export const candidateReplyPayloadSchema = z.strictObject({
  reply: z.string(),
  inputTokens: inputTokensSchema.optional(),
});

export const candidateCreatedPayloadSchema = z.strictObject({
  taskId: idSchema,
  candidateId: idSchema.optional(),
});

export enum CandidateCommandKind {
  REPLY = 'reply',
  CANDIDATE = 'candidate',
}

export type CandidateCommandResult =
  | {
      kind: CandidateCommandKind.REPLY;
      reply: string;
      inputTokens?: (number | null)[];
    }
  | {
      kind: CandidateCommandKind.CANDIDATE;
      taskId: string;
      candidateId?: string;
    };

export const deliveryResultSchema = z.strictObject({
  status: z.enum(IntentStatus),
});

export type DeliveryResult = z.infer<typeof deliveryResultSchema>;

export const activeRunSchema = z.strictObject({
  id: z.uuid(),
  label: z.string(),
  status: z.enum(ActivityStatus),
  startedAt: z.number().int(),
  requestId: z.uuid().optional(),
  reply: z.string().optional(),
});

export type ActiveRun = z.infer<typeof activeRunSchema>;

export const activityEventSchema = z.strictObject({
  seq: z.number().int(),
  id: z.uuid(),
  label: z.string(),
  status: z.enum(ActivityStatus),
  at: z.number().int(),
});

export type ActivityEvent = z.infer<typeof activityEventSchema>;

export const activitySnapshotSchema = z.strictObject({
  hostId: z.uuid(),
  seq: z.number().int().nonnegative(),
  active: z.array(activeRunSchema),
  events: z.array(activityEventSchema),
});

export type ActivitySnapshot = z.infer<typeof activitySnapshotSchema>;

export const hostErrorPayloadSchema = z.object({
  code: z.string().optional(),
  detail: z.string().optional(),
  inputTokens: inputTokensSchema.optional(),
});

export interface CreateProjectInput {
  name: string;
  workspace: string;
  folder?: string;
  picked?: boolean;
}

export interface UpdateProjectInput {
  name: string;
  workspace?: string;
  folder?: string;
  picked?: boolean;
  expectedConfigRevision?: number;
}

export interface CreateTaskInput {
  draftId?: string;
  goal: string;
  projectId?: string;
  context?: TaskReplyContext;
  model?: string;
  runRequestId?: string;
}

export interface ReviseTaskInput {
  revision: number;
  feedback: string;
  context?: TaskReplyContext;
  model?: string;
  runRequestId?: string;
}

export interface PreviewInput {
  workspace: string;
  path: string;
  projectId?: string;
}

const KNOWN_HOST_ERROR_CODES = new Set<string>(Object.values(HostErrorCode));

export function normalizeHostErrorCode(code: string | undefined): {
  code: HostErrorCode;
  rawCode?: string;
} {
  if (!code) {
    return { code: HostErrorCode.HOST_ERROR };
  }
  if (KNOWN_HOST_ERROR_CODES.has(code)) {
    return { code: code as HostErrorCode };
  }
  return { code: HostErrorCode.UNKNOWN, rawCode: code };
}
