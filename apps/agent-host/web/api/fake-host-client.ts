import type { DeliverySnapshot } from '@ts-code-agent/code-agent';
import {
  ActivityStatus,
  CandidateCommandKind,
  ExecutionMode,
  IntentStatus,
  WorkspaceMode,
  type ActivitySnapshot,
  type CandidateCommandResult,
  type CandidateFiles,
  type CreateProjectInput,
  type CreateTaskInput,
  type DeliveryResult,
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
import type { HostClient } from './host-client.js';
import type {
  ActivityObserver,
  ActivityTransport,
} from './transports/transport.js';

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface FakeHostClientControls {
  client: HostClient;
  calls: { method: keyof HostClient; args: unknown[] }[];
  setOverview(overview: HostOverview): void;
  setTask(detail: TaskDetail): void;
  setProjects(projects: ProjectSummary[]): void;
  setProjectExecution(settings: ProjectExecutionSettings): void;
  setModels(catalog: ModelCatalog): void;
  setActivity(snapshot: ActivitySnapshot): void;
  override<K extends keyof HostClient>(method: K, impl: HostClient[K]): void;
}

export function createFakeHostClient(
  initial: {
    overview?: HostOverview;
    tasks?: Record<string, TaskDetail>;
    projects?: ProjectSummary[];
    models?: ModelCatalog;
    activity?: ActivitySnapshot;
  } = {},
): FakeHostClientControls {
  const calls: { method: keyof HostClient; args: unknown[] }[] = [];
  let overview: HostOverview = initial.overview ?? {
    taskIds: [],
    tasks: [],
    canStart: true,
    canVerify: false,
    workspace: { path: '/workspace', mode: WorkspaceMode.DIRECTORY },
    workspaceUnavailable: false,
  };
  const taskMap = new Map<string, TaskDetail>(
    Object.entries(initial.tasks ?? {}),
  );
  let projects: ProjectSummary[] = [...(initial.projects ?? [])];
  const projectExecutions = new Map<string, ProjectExecutionSettings>();
  let models: ModelCatalog = initial.models ?? {
    models: ['qwen3:8b'],
    defaultModel: 'qwen3:8b',
  };
  let activity: ActivitySnapshot = initial.activity ?? {
    hostId: '00000000-0000-4000-8000-000000000001',
    seq: 0,
    active: [],
    events: [],
  };

  const overrides: Partial<HostClient> = {};

  function record<K extends keyof HostClient>(method: K, args: unknown[]) {
    calls.push({ method, args });
  }

  const defaults: HostClient = {
    async getOverview() {
      return overview;
    },
    async listProjects() {
      return projects;
    },
    async createProject(input: CreateProjectInput): Promise<ProjectSummary> {
      const created: ProjectSummary = {
        id: '00000000-0000-4000-8000-000000000010',
        name: input.name,
        workspace: {
          path: input.folder
            ? `${input.workspace}/${input.folder}`
            : input.workspace,
          mode: WorkspaceMode.DIRECTORY,
        },
      };
      projects = [...projects, created];
      return created;
    },
    async updateProject(
      projectId: string,
      input: UpdateProjectInput,
    ): Promise<ProjectSummary> {
      const target = projects.find((item) => item.id === projectId);
      if (!target) {
        throw new Error(`Fake project not found: ${projectId}`);
      }
      const updated: ProjectSummary = {
        ...target,
        name: input.name,
        workspace:
          input.workspace !== undefined
            ? {
                path: input.folder
                  ? `${input.workspace}/${input.folder}`
                  : input.workspace,
                mode: target.workspace.mode,
              }
            : target.workspace,
      };
      projects = projects.map((item) =>
        item.id === projectId ? updated : item,
      );
      return updated;
    },
    async deleteProject(projectId: string): Promise<void> {
      projects = projects.filter((item) => item.id !== projectId);
      projectExecutions.delete(projectId);
    },
    async getProjectExecution(
      projectId: string,
    ): Promise<ProjectExecutionSettings> {
      const existing = projectExecutions.get(projectId);
      if (existing) {
        return existing;
      }
      const created: ProjectExecutionSettings = {
        projectId,
        executionMode: ExecutionMode.ISOLATED_REVIEW,
        configRevision: 0,
        maxRepairs: 1,
        preset: null,
        detectedOptions: [],
        grantSummary: null,
        capabilities: {
          staticAvailable: true,
          localSandboxAvailable: true,
          dockerAvailable: false,
        },
      };
      projectExecutions.set(projectId, created);
      return created;
    },
    async updateProjectExecution(
      projectId: string,
      input: UpdateProjectExecutionInput,
    ): Promise<ProjectExecutionSettings> {
      const current = await defaults.getProjectExecution(projectId);
      const next: ProjectExecutionSettings = {
        ...current,
        executionMode: input.executionMode ?? current.executionMode,
        configRevision: current.configRevision + 1,
        maxRepairs: input.maxRepairs ?? current.maxRepairs,
        preset: input.preset !== undefined ? input.preset : current.preset,
        grantSummary: input.revokeGrant ? null : current.grantSummary,
      };
      projectExecutions.set(projectId, next);
      return next;
    },
    async actOnDirectTask(): Promise<void> {
      return undefined;
    },
    async selectWorkspace() {
      return null;
    },
    async selectProjectFolder() {
      return null;
    },
    async getTask(taskId: string) {
      const detail = taskMap.get(taskId);
      if (!detail) {
        throw new Error(`Fake task not found: ${taskId}`);
      }
      return detail;
    },
    async getModels() {
      return models;
    },
    async createTask(input: CreateTaskInput): Promise<CandidateCommandResult> {
      void input;
      return {
        kind: CandidateCommandKind.CANDIDATE,
        taskId: 'task-created',
      };
    },
    async reviseTask(
      taskId: string,
      input: ReviseTaskInput,
    ): Promise<CandidateCommandResult> {
      void input;
      return {
        kind: CandidateCommandKind.CANDIDATE,
        taskId,
        candidateId: 'cand-revised',
      };
    },
    async getActivity() {
      return activity;
    },
    async cancelRun() {
      return undefined;
    },
    async getWorkspaceFiles(): Promise<WorkspaceFiles> {
      return { root: '/workspace', entries: [], partial: false };
    },
    async getCandidateFiles(): Promise<CandidateFiles> {
      return { candidateId: 'cand-1', patch: '', files: [] };
    },
    async getPreview(input: PreviewInput): Promise<FilePreview> {
      return {
        path: input.path,
        size: 0,
        text: '',
        binary: false,
        truncated: false,
      };
    },
    async getHistory(): Promise<readonly DeliverySnapshot[]> {
      return [];
    },
    async getHistoricalDiff() {
      return '';
    },
    async review() {
      return undefined;
    },
    async verify() {
      return undefined;
    },
    async approve(): Promise<DeliveryResult> {
      return { status: IntentStatus.PUBLISHED };
    },
    async resumeDelivery(): Promise<DeliveryResult> {
      return { status: IntentStatus.PUBLISHED };
    },
    async withdrawDelivery(): Promise<DeliveryResult> {
      return { status: IntentStatus.WITHDRAWN };
    },
  };

  const client: HostClient = {
    getOverview(signal) {
      record('getOverview', [signal]);
      return (overrides.getOverview ?? defaults.getOverview)(signal);
    },
    listProjects(signal) {
      record('listProjects', [signal]);
      return (overrides.listProjects ?? defaults.listProjects)(signal);
    },
    createProject(input) {
      record('createProject', [input]);
      return (overrides.createProject ?? defaults.createProject)(input);
    },
    updateProject(projectId, input) {
      record('updateProject', [projectId, input]);
      return (overrides.updateProject ?? defaults.updateProject)(
        projectId,
        input,
      );
    },
    deleteProject(projectId) {
      record('deleteProject', [projectId]);
      return (overrides.deleteProject ?? defaults.deleteProject)(projectId);
    },
    getProjectExecution(projectId, signal) {
      record('getProjectExecution', [projectId, signal]);
      return (overrides.getProjectExecution ?? defaults.getProjectExecution)(
        projectId,
        signal,
      );
    },
    updateProjectExecution(projectId, input) {
      record('updateProjectExecution', [projectId, input]);
      return (
        overrides.updateProjectExecution ?? defaults.updateProjectExecution
      )(projectId, input);
    },
    actOnDirectTask(taskId, input) {
      record('actOnDirectTask', [taskId, input]);
      return (overrides.actOnDirectTask ?? defaults.actOnDirectTask)(
        taskId,
        input,
      );
    },
    selectWorkspace() {
      record('selectWorkspace', []);
      return (overrides.selectWorkspace ?? defaults.selectWorkspace)();
    },
    selectProjectFolder() {
      record('selectProjectFolder', []);
      return (overrides.selectProjectFolder ?? defaults.selectProjectFolder)();
    },
    getTask(taskId, signal) {
      record('getTask', [taskId, signal]);
      return (overrides.getTask ?? defaults.getTask)(taskId, signal);
    },
    getModels(signal) {
      record('getModels', [signal]);
      return (overrides.getModels ?? defaults.getModels)(signal);
    },
    createTask(input) {
      record('createTask', [input]);
      return (overrides.createTask ?? defaults.createTask)(input);
    },
    reviseTask(taskId, input) {
      record('reviseTask', [taskId, input]);
      return (overrides.reviseTask ?? defaults.reviseTask)(taskId, input);
    },
    getActivity(signal) {
      record('getActivity', [signal]);
      return (overrides.getActivity ?? defaults.getActivity)(signal);
    },
    cancelRun(runId) {
      record('cancelRun', [runId]);
      return (overrides.cancelRun ?? defaults.cancelRun)(runId);
    },
    getWorkspaceFiles(projectId, signal) {
      record('getWorkspaceFiles', [projectId, signal]);
      return (overrides.getWorkspaceFiles ?? defaults.getWorkspaceFiles)(
        projectId,
        signal,
      );
    },
    getCandidateFiles(taskId, signal) {
      record('getCandidateFiles', [taskId, signal]);
      return (overrides.getCandidateFiles ?? defaults.getCandidateFiles)(
        taskId,
        signal,
      );
    },
    getPreview(input, signal) {
      record('getPreview', [input, signal]);
      return (overrides.getPreview ?? defaults.getPreview)(input, signal);
    },
    getHistory(taskId, signal) {
      record('getHistory', [taskId, signal]);
      return (overrides.getHistory ?? defaults.getHistory)(taskId, signal);
    },
    getHistoricalDiff(taskId, candidateId, signal) {
      record('getHistoricalDiff', [taskId, candidateId, signal]);
      return (overrides.getHistoricalDiff ?? defaults.getHistoricalDiff)(
        taskId,
        candidateId,
        signal,
      );
    },
    review(taskId, revision, itemId) {
      record('review', [taskId, revision, itemId]);
      return (overrides.review ?? defaults.review)(taskId, revision, itemId);
    },
    verify(taskId, revision) {
      record('verify', [taskId, revision]);
      return (overrides.verify ?? defaults.verify)(taskId, revision);
    },
    approve(taskId, revision, requestId, options) {
      record('approve', [taskId, revision, requestId, options]);
      return (overrides.approve ?? defaults.approve)(
        taskId,
        revision,
        requestId,
        options,
      );
    },
    resumeDelivery(taskId, revision) {
      record('resumeDelivery', [taskId, revision]);
      return (overrides.resumeDelivery ?? defaults.resumeDelivery)(
        taskId,
        revision,
      );
    },
    withdrawDelivery(taskId, revision) {
      record('withdrawDelivery', [taskId, revision]);
      return (overrides.withdrawDelivery ?? defaults.withdrawDelivery)(
        taskId,
        revision,
      );
    },
  };

  return {
    client,
    calls,
    setOverview(next) {
      overview = next;
    },
    setTask(detail) {
      taskMap.set(detail.taskId, detail);
    },
    setProjects(next) {
      projects = [...next];
    },
    setProjectExecution(settings) {
      projectExecutions.set(settings.projectId, settings);
    },
    setModels(next) {
      models = next;
    },
    setActivity(next) {
      activity = next;
    },
    override(method, impl) {
      overrides[method] = impl;
    },
  };
}

export interface FakeActivityTransportControls {
  transport: ActivityTransport;
  subscriberCount(): number;
  emitSnapshot(snapshot: ActivitySnapshot): void;
  emitDisconnect(error?: unknown): void;
  makeSnapshot(overrides?: Partial<ActivitySnapshot>): ActivitySnapshot;
}

export function createFakeActivityTransport(): FakeActivityTransportControls {
  const observers = new Set<ActivityObserver>();
  let hostId = '00000000-0000-4000-8000-000000000001';
  let seq = 0;

  return {
    transport: {
      subscribe(observer, signal) {
        if (signal.aborted) {
          return () => undefined;
        }
        observers.add(observer);
        const cleanup = () => {
          observers.delete(observer);
          signal.removeEventListener('abort', cleanup);
        };
        signal.addEventListener('abort', cleanup, { once: true });
        return cleanup;
      },
    },
    subscriberCount() {
      return observers.size;
    },
    emitSnapshot(snapshot) {
      for (const observer of [...observers]) {
        observer.onSnapshot(snapshot);
      }
    },
    emitDisconnect(error = new Error('disconnected')) {
      for (const observer of [...observers]) {
        observer.onDisconnect(error);
      }
    },
    makeSnapshot(overrides = {}) {
      if (overrides.hostId) {
        hostId = overrides.hostId;
      }
      seq = overrides.seq ?? seq + 1;
      return {
        hostId,
        seq,
        active: overrides.active ?? [],
        events: overrides.events ?? [
          {
            seq,
            id: '00000000-0000-4000-8000-000000000099',
            label: 'step',
            status: ActivityStatus.RUNNING,
            at: Date.now(),
          },
        ],
      };
    },
  };
}
