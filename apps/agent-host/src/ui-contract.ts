import type { DeliverySnapshot } from '@ts-code-agent/code-agent';
import { z } from 'zod';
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
};

export const VERIFY_CHECK = 'isolated-validation';

export enum IntentStatus {
  PENDING = 'pending',
  PUBLISHED = 'published',
  CONFLICT = 'conflict',
  WITHDRAWN = 'withdrawn',
}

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
  UNKNOWN = 'unknownHostError',
}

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
  selectWorkspace(): Promise<string | null>;
  selectProjectFolder(): Promise<string | null>;
  request(
    path: string,
    method: 'GET' | 'POST',
    body?: string,
  ): Promise<{ status: number; body: string }>;
}

const idSchema = z.string().min(1).max(128);
const oidSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
const revisionSchema = z.number().int().nonnegative();
const inputTokensSchema = z.array(z.number().int().nonnegative().nullable());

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

export const taskDetailSchema = z.strictObject({
  taskId: idSchema,
  projectId: z.uuid().optional(),
  parent: oidSchema,
  workspace: workspaceSchema,
  changes: z.array(directoryChangeSchema).optional(),
  goal: z.string().nullable(),
  inputTokens: inputTokensSchema.optional(),
  feedback: z.array(taskFeedbackSchema),
  snapshot: deliverySnapshotSchema,
  delivery: taskDeliverySchema.nullable(),
  currentPolicyId: z.string().nullable(),
  deliveryReadiness: deliveryReadinessSchema.optional(),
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
}

export interface CreateTaskInput {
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
