import type { DeliverySnapshot } from '@ts-code-agent/code-agent';
import { z } from 'zod';
import {
  activitySnapshotSchema,
  CandidateCommandKind,
  candidateCreatedPayloadSchema,
  candidateFilesSchema,
  candidateHistoryResponseSchema,
  candidateReplyPayloadSchema,
  deliveryResultSchema,
  DIRECT_ARGV_BYTE_LIMIT,
  filePreviewSchema,
  HOST_REQUEST_BODY_LIMIT,
  HostErrorCode,
  hostOverviewSchema,
  modelCatalogSchema,
  projectExecutionSettingsSchema,
  projectListResponseSchema,
  projectSummarySchema,
  taskDetailSchema,
  workspaceFilesSchema,
  type ActivitySnapshot,
  type CandidateCommandResult,
  type CandidateFiles,
  type CreateProjectInput,
  type CreateTaskInput,
  type DeliveryResult,
  type DirectTaskActionInput,
  type FilePreview,
  type HostOverview,
  type ModelCatalog,
  type PreviewInput,
  type ProjectExecutionSettings,
  type ProjectSummary,
  type ReviseTaskInput,
  type TaskDetail,
  type UpdateProjectExecutionInput,
  type UpdateProjectInput,
  type WorkspaceFiles,
} from '../../src/ui-contract.js';
import { HostRequestError, parseHostError } from './host-error.js';
import type { HostTransport } from './transports/transport.js';

export interface HostClient {
  getOverview(signal?: AbortSignal): Promise<HostOverview>;
  listProjects(signal?: AbortSignal): Promise<ProjectSummary[]>;
  createProject(input: CreateProjectInput): Promise<ProjectSummary>;
  updateProject(
    projectId: string,
    input: UpdateProjectInput,
  ): Promise<ProjectSummary>;
  deleteProject(projectId: string): Promise<void>;
  getProjectExecution(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<ProjectExecutionSettings>;
  updateProjectExecution(
    projectId: string,
    input: UpdateProjectExecutionInput,
  ): Promise<ProjectExecutionSettings>;
  actOnDirectTask(taskId: string, input: DirectTaskActionInput): Promise<void>;
  selectWorkspace(): Promise<string | null>;
  selectProjectFolder(): Promise<string | null>;
  getTask(taskId: string, signal?: AbortSignal): Promise<TaskDetail>;
  getModels(signal?: AbortSignal): Promise<ModelCatalog>;
  createTask(input: CreateTaskInput): Promise<CandidateCommandResult>;
  reviseTask(
    taskId: string,
    input: ReviseTaskInput,
  ): Promise<CandidateCommandResult>;
  getActivity(signal?: AbortSignal): Promise<ActivitySnapshot>;
  cancelRun(runId: string): Promise<void>;
  getWorkspaceFiles(
    projectId?: string,
    signal?: AbortSignal,
  ): Promise<WorkspaceFiles>;
  getCandidateFiles(
    taskId: string,
    signal?: AbortSignal,
  ): Promise<CandidateFiles>;
  getPreview(input: PreviewInput, signal?: AbortSignal): Promise<FilePreview>;
  getHistory(
    taskId: string,
    signal?: AbortSignal,
  ): Promise<readonly DeliverySnapshot[]>;
  getHistoricalDiff(
    taskId: string,
    candidateId: string,
    signal?: AbortSignal,
  ): Promise<string>;
  review(taskId: string, revision: number, itemId: string): Promise<void>;
  verify(taskId: string, revision: number): Promise<void>;
  approve(
    taskId: string,
    revision: number,
    requestId: string,
    options?: { allowUnverified?: boolean },
  ): Promise<DeliveryResult>;
  resumeDelivery(taskId: string, revision: number): Promise<DeliveryResult>;
  withdrawDelivery(taskId: string, revision: number): Promise<DeliveryResult>;
}

const utf8Encoder = new TextEncoder();

function encodeJsonBody(payload: unknown): string {
  const encoded = JSON.stringify(payload);
  if (utf8Encoder.encode(encoded).byteLength > HOST_REQUEST_BODY_LIMIT) {
    throw new HostRequestError({
      status: 400,
      code: HostErrorCode.INVALID_TASK,
      detail: '请求体超过长度上限。',
    });
  }
  return encoded;
}

function parseJson<T>(
  status: number,
  rawBody: string,
  schema: z.ZodType<T>,
): T {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawBody);
  } catch (cause) {
    throw new HostRequestError({
      status,
      code: HostErrorCode.HOST_ERROR,
      cause,
    });
  }
  const parsed = schema.safeParse(decoded);
  if (!parsed.success) {
    throw new HostRequestError({
      status,
      code: HostErrorCode.HOST_ERROR,
      cause: parsed.error,
    });
  }
  return parsed.data;
}

function parseCandidateCommandResult(
  status: number,
  rawBody: string,
): CandidateCommandResult {
  if (status === 200) {
    const payload = parseJson(status, rawBody, candidateReplyPayloadSchema);
    return {
      kind: CandidateCommandKind.REPLY,
      reply: payload.reply,
      ...(payload.inputTokens ? { inputTokens: payload.inputTokens } : {}),
    };
  }
  if (status === 201) {
    const payload = parseJson(status, rawBody, candidateCreatedPayloadSchema);
    return {
      kind: CandidateCommandKind.CANDIDATE,
      taskId: payload.taskId,
      ...(payload.candidateId ? { candidateId: payload.candidateId } : {}),
    };
  }
  throw parseHostError(status, rawBody);
}

export function createHostClient(transport: HostTransport): HostClient {
  async function sendJson<T>(
    path: string,
    schema: z.ZodType<T>,
    options: {
      method: 'GET' | 'POST';
      payload?: unknown;
      signal?: AbortSignal | undefined;
    },
  ): Promise<T> {
    const response = await transport.request(path, {
      method: options.method,
      ...(options.payload !== undefined
        ? { body: encodeJsonBody(options.payload) }
        : {}),
      signal: options.signal,
    });
    if (response.status < 200 || response.status >= 300) {
      throw parseHostError(response.status, response.body);
    }
    return parseJson(response.status, response.body, schema);
  }

  async function sendOk(
    path: string,
    payload: unknown,
  ): Promise<{ status: number; body: string }> {
    const response = await transport.request(path, {
      method: 'POST',
      body: encodeJsonBody(payload),
    });
    if (response.status < 200 || response.status >= 300) {
      throw parseHostError(response.status, response.body);
    }
    return response;
  }

  return {
    getOverview(signal) {
      return sendJson('/tasks', hostOverviewSchema, { method: 'GET', signal });
    },
    async listProjects(signal) {
      const response = await sendJson('/projects', projectListResponseSchema, {
        method: 'GET',
        signal,
      });
      return response.projects;
    },
    createProject(input) {
      return sendJson('/projects', projectSummarySchema, {
        method: 'POST',
        payload: input,
      });
    },
    updateProject(projectId, input) {
      return sendJson(`/projects/${projectId}/update`, projectSummarySchema, {
        method: 'POST',
        payload: input,
      });
    },
    async deleteProject(projectId) {
      await sendOk(`/projects/${projectId}/delete`, {});
    },
    getProjectExecution(projectId, signal) {
      return sendJson(
        `/projects/${projectId}/execution`,
        projectExecutionSettingsSchema,
        { method: 'GET', signal },
      );
    },
    updateProjectExecution(projectId, input) {
      if (
        input.preset?.argv &&
        utf8Encoder.encode(JSON.stringify(input.preset.argv)).byteLength >
          DIRECT_ARGV_BYTE_LIMIT
      ) {
        return Promise.reject(
          new HostRequestError({
            status: 400,
            code: HostErrorCode.INVALID_PROJECT,
            detail: '验证命令参数超过 2048 字节上限。',
          }),
        );
      }
      return sendJson(
        `/projects/${projectId}/execution`,
        projectExecutionSettingsSchema,
        { method: 'POST', payload: input },
      );
    },
    async actOnDirectTask(taskId, input) {
      await sendOk(`/tasks/${taskId}/direct`, input);
    },
    async selectWorkspace() {
      if (!transport.selectWorkspace) {
        return null;
      }
      return transport.selectWorkspace();
    },
    async selectProjectFolder() {
      if (!transport.selectProjectFolder) {
        return null;
      }
      return transport.selectProjectFolder();
    },
    getTask(taskId, signal) {
      return sendJson('/tasks/' + taskId, taskDetailSchema, {
        method: 'GET',
        signal,
      });
    },
    getModels(signal) {
      return sendJson('/models', modelCatalogSchema, { method: 'GET', signal });
    },
    async createTask(input) {
      const response = await sendOk('/tasks', input);
      return parseCandidateCommandResult(response.status, response.body);
    },
    async reviseTask(taskId, input) {
      const response = await sendOk('/tasks/' + taskId + '/revise', input);
      return parseCandidateCommandResult(response.status, response.body);
    },
    getActivity(signal) {
      return sendJson('/activity', activitySnapshotSchema, {
        method: 'GET',
        signal,
      });
    },
    async cancelRun(runId) {
      await sendOk('/activity/cancel', { id: runId });
    },
    getWorkspaceFiles(projectId, signal) {
      const path = projectId
        ? '/projects/' + projectId + '/files'
        : '/workspace/files';
      return sendJson(path, workspaceFilesSchema, { method: 'GET', signal });
    },
    getCandidateFiles(taskId, signal) {
      return sendJson('/tasks/' + taskId + '/files', candidateFilesSchema, {
        method: 'GET',
        signal,
      });
    },
    getPreview(input, signal) {
      return sendJson('/workspace/preview', filePreviewSchema, {
        method: 'POST',
        payload: input,
        signal,
      });
    },
    async getHistory(taskId, signal) {
      const response = await sendJson(
        '/tasks/' + taskId + '/history',
        candidateHistoryResponseSchema,
        { method: 'GET', signal },
      );
      return response.candidates;
    },
    async getHistoricalDiff(taskId, candidateId, signal) {
      const response = await transport.request(
        '/tasks/' + taskId + '/history/' + candidateId + '/diff',
        { method: 'GET', signal },
      );
      if (response.status < 200 || response.status >= 300) {
        throw parseHostError(response.status, response.body);
      }
      return response.body;
    },
    async review(taskId, revision, itemId) {
      await sendOk('/tasks/' + taskId + '/review', { revision, item: itemId });
    },
    async verify(taskId, revision) {
      await sendOk('/tasks/' + taskId + '/verify', { revision });
    },
    approve(taskId, revision, requestId, options) {
      return sendJson('/tasks/' + taskId + '/approve', deliveryResultSchema, {
        method: 'POST',
        payload: {
          revision,
          requestId,
          ...(options?.allowUnverified ? { allowUnverified: true } : {}),
        },
      });
    },
    resumeDelivery(taskId, revision) {
      return sendJson(
        '/tasks/' + taskId + '/resume-delivery',
        deliveryResultSchema,
        { method: 'POST', payload: { revision } },
      );
    },
    withdrawDelivery(taskId, revision) {
      return sendJson(
        '/tasks/' + taskId + '/withdraw-delivery',
        deliveryResultSchema,
        { method: 'POST', payload: { revision } },
      );
    },
  };
}
