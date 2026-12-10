import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DeliverySnapshot } from '@ts-code-agent/code-agent';
import {
  ChangeKind,
  HOST_REQUEST_BODY_LIMIT,
  TASK_REPLY_CONTEXT_LIMIT,
  type TaskReplyContext,
  WorkspaceMode,
  type CandidateFiles,
  type ModelCatalog,
  type ProjectSummary,
  type FilePreview,
  type Workspace,
  type WorkspaceFiles,
} from '../src/workspace-contract.js';
import './workbench.css';
import './chat.css';
import { MarkdownContent } from './markdown-content.js';
import './projects.css';
import { ProjectDialog } from './project-dialog.js';
import { FileReviewPanel } from './file-review-panel.js';

interface ProjectTaskDraft {
  id: string;
  projectId: string;
  title: string;
  input: string;
  replies: TaskReplyContext[];
}

interface TaskSummary {
  taskId: string;
  projectId?: string;
  goal: string | null;
}
interface Task {
  goal: string | null;
  feedback: { text: string; candidateId: string }[];
  taskId: string;
  parent: string;
  snapshot: DeliverySnapshot;
  currentPolicyId: string | null;
  workspace: Workspace;
  changes?: { path: string; kind: ChangeKind }[];
  delivery: {
    status: 'published' | 'conflict' | 'pending' | 'withdrawn';
    ref: string | null;
    conflictPath?: string | null;
    writeStarted?: boolean;
    commit: string | null;
  } | null;
}
type View = 'diff' | 'verify' | 'history' | 'activity';
interface ActivitySnapshot {
  hostId: string;
  seq: number;
  active: {
    id: string;
    label: string;
    stopping: boolean;
    requestId?: string;
    reply?: string;
  }[];
  events: {
    id: string;
    seq: number;
    label: string;
    status: string;
    at: number;
  }[];
}
const activityLabels: Record<string, string> = {
  running: '运行中',
  stopping: '正在停止',
  completed: '已完成',
  failed: '未通过',
  cancelled: '已取消',
  interrupted: '已中断',
};
const errorMessages: Readonly<Record<string, string>> = {
  authenticationRequired:
    '此浏览器尚未登录。请从本机打开启动终端列出的 open-agent.html 进入工作台。',
  candidateProposalMissing:
    '模型没有提出可审阅的文件变更。输入已保留，请补充要修改的文件或期望行为后重试。',
  candidateGenerationFailed:
    '候选生成失败。输入已保留，可以重试或在运行活动中查看停在哪一步。',
  workspaceAccessFailed: '所选工作目录已被替换或无法访问，请重新选择。',
  workspaceSnapshotFailed:
    '无法创建工作目录快照。请检查目录访问权限、文件大小及数量。',
  directoryWriteStarted: '部分文件可能已应用。请查看目标目录及冲突文件。',
  ollamaModelsUnavailable: '无法读取 Ollama 模型列表，请检查服务后刷新。',
  ollamaModelUnavailable: '所选模型已不在 Ollama 中，请刷新后重新选择。',
  candidateGenerationCancelled: '已停止候选生成。输入已保留。',
};

declare global {
  interface Window {
    agentDesktop?: {
      selectWorkspace(): Promise<string | null>;
      selectProjectFolder(): Promise<string | null>;
      request(
        path: string,
        method: string,
        body?: string,
      ): Promise<{ status: number; body: string }>;
    };
  }
}
const desktop = window.agentDesktop;

class HostRequestError extends Error {
  constructor(
    code: string,
    readonly detail?: string,
  ) {
    super(code);
  }
}

async function response(path: string, init?: RequestInit) {
  const reply = desktop
    ? await desktop.request(
        path,
        init?.method ?? 'GET',
        typeof init?.body === 'string' ? init.body : undefined,
      )
    : undefined;
  const result = reply
    ? new Response(reply.body, { status: reply.status })
    : await fetch('/api' + path, init);
  if (!result.ok) {
    const error = await result.json();
    throw new HostRequestError(
      error.code,
      typeof error.detail === 'string' ? error.detail : undefined,
    );
  }
  return result;
}

async function loadWorkspaceFiles(
  signal: AbortSignal,
): Promise<WorkspaceFiles> {
  return (await response('/workspace/files', { signal })).json();
}

let startup:
  | Promise<{
      taskIds: string[];
      tasks: TaskSummary[];
      canStart: boolean;
      canVerify: boolean;
      workspace: Workspace | null;
      workspaceUnavailable?: boolean;
    }>
  | undefined;

function connect() {
  startup ??= (async () => {
    const key = new URLSearchParams(location.hash.slice(1)).get('key');
    if (key && !desktop) {
      try {
        await response('/session', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + key },
        });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error.message !== 'authenticationRequired'
        ) {
          throw error;
        }
        // A used link can still be opened by an already authorized browser.
      }
      history.replaceState(null, '', location.pathname + location.search);
    }
    return (await response('/tasks')).json();
  })();
  return startup;
}

function App() {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectId, setProjectId] = useState('');
  const [projectDrafts, setProjectDrafts] = useState<ProjectTaskDraft[]>([]);
  const [selectedDraftId, setSelectedDraftId] = useState('');
  const [projectDialog, setProjectDialog] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [sending, setSending] = useState<{
    text: string;
    id: string;
    at: number;
  }>();
  const [elapsed, setElapsed] = useState(0);
  const [replies, setReplies] = useState<TaskReplyContext[]>([]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [canStart, setCanStart] = useState(false);
  const [models, setModels] = useState<string[]>();
  const [selectedModel, setSelectedModel] = useState('');
  const [modelsUnavailable, setModelsUnavailable] = useState(false);
  const [modelRefresh, setModelRefresh] = useState(0);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [workspaceUnavailable, setWorkspaceUnavailable] = useState(false);
  const [canVerify, setCanVerify] = useState(false);
  const [goal, setGoal] = useState('');
  const [feedback, setFeedback] = useState('');
  const [history, setHistory] = useState<DeliverySnapshot[]>([]);
  const [pastPatch, setPastPatch] = useState<{
    candidateId: string;
    text: string;
  }>();
  const [selection, setSelection] = useState('');
  const [view, setView] = useState<View>('diff');
  const [task, setTask] = useState<Task>();
  const [selectedFile, setSelectedFile] = useState('');
  const project = projects.find((item) => item.id === projectId);
  const currentWorkspace = project?.workspace ?? workspace;
  const candidateId = task?.snapshot.candidateId;
  const panelRoot = task?.workspace.path ?? currentWorkspace?.path ?? '';
  const canBrowseFiles = Boolean(
    currentWorkspace?.path && panelRoot === currentWorkspace.path,
  );
  const loadCandidateFiles = useCallback(
    async (signal: AbortSignal): Promise<CandidateFiles> => {
      return (
        await response('/tasks/' + selection + '/files', { signal })
      ).json();
    },
    [selection],
  );
  const loadProjectFiles = useCallback(
    async (signal: AbortSignal): Promise<WorkspaceFiles> =>
      (
        await response(
          projectId ? '/projects/' + projectId + '/files' : '/workspace/files',
          { signal },
        )
      ).json(),
    [projectId],
  );
  const loadPreview = useCallback(
    async (path: string, signal: AbortSignal): Promise<FilePreview> => {
      return (
        await response('/workspace/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspace: panelRoot,
            path,
            ...(projectId ? { projectId } : {}),
          }),
          signal,
        })
      ).json();
    },
    [panelRoot, projectId],
  );
  useEffect(() => {
    setSelectedFile('');
  }, [candidateId, panelRoot, workspace?.path]);
  const [error, setError] = useState('');
  const [errorDetail, setErrorDetail] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setWorking] = useState(false);
  const [activity, setActivity] = useState<ActivitySnapshot>();
  const lastActivity = useRef<ActivitySnapshot | undefined>(undefined);
  const reconnecting = useRef(false);
  const [restarted, setRestarted] = useState(false);
  const [connected, setConnected] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const working = busy || !connected;

  const showError = (reason: unknown) => {
    if (reason instanceof HostRequestError && reason.detail) {
      setError(reason.message);
      setErrorDetail(reason.detail);
      return;
    }
    setError(reason instanceof Error ? reason.message : 'hostError');
    setErrorDetail('');
  };

  async function readTask(id: string) {
    return { details: (await (await response('/tasks/' + id)).json()) as Task };
  }

  useEffect(() => {
    void connect().then(
      ({
        taskIds,
        tasks,
        canStart,
        canVerify,
        workspace,
        workspaceUnavailable,
      }) => {
        setConnected(true);
        setCanStart(canStart);
        setWorkspace(workspace);
        setWorkspaceUnavailable(Boolean(workspaceUnavailable));
        setCanVerify(canVerify);
        setTasks(tasks);
        setSelection(taskIds[0] ?? '');
        setProjectId(tasks[0]?.projectId ?? '');
      },
      showError,
    );
  }, []);

  useEffect(() => {
    let active = true;
    void connect()
      .then(async () => {
        const data: { projects: ProjectSummary[] } = await (
          await response('/projects')
        ).json();
        if (active) {
          setProjects(data.projects);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          showError(error);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setTask(undefined);
    setConfirmed(false);
    setWithdrawing(false);
    setFeedback('');
    setHistory([]);
    setPastPatch(undefined);
    setError('');
    setErrorDetail('');
    setNotice('');
    setSelectedFile('');
    if (!selection) {
      return;
    }
    void readTask(selection).then(
      ({ details }) => {
        if (!active) {
          return;
        }
        setTask(details);
      },
      (reason: unknown) => {
        if (active) {
          showError(reason);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [selection]);

  useEffect(() => {
    if (!startup) {
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | undefined;
    let queue = Promise.resolve();
    function disconnected() {
      if (!stopped) {
        reconnecting.current = true;
        setConnected(false);
      }
    }
    async function consume(next: ActivitySnapshot) {
      if (stopped) {
        return;
      }
      const previous = lastActivity.current;
      lastActivity.current = next;
      setActivity(next);
      if (previous && previous.hostId !== next.hostId) {
        setRestarted(true);
      }
      const settled = next.events.some(
        (event) =>
          ['completed', 'failed', 'cancelled', 'interrupted'].includes(
            event.status,
          ) && event.seq > (previous?.seq ?? 0),
      );
      const gap = previous && (next.events[0]?.seq ?? 0) > previous.seq + 1;
      if (
        settled ||
        gap ||
        reconnecting.current ||
        previous?.hostId !== next.hostId
      ) {
        const data = await (await response('/tasks')).json();
        if (!stopped) {
          setTasks(data.tasks);
          setCanStart(data.canStart);
          setWorkspace(data.workspace);
          setWorkspaceUnavailable(Boolean(data.workspaceUnavailable));
          if (selection && !busy) {
            const { details } = await readTask(selection);
            if (!stopped) {
              setTask(details);
            }
          }
        }
      }
      if (!stopped) {
        reconnecting.current = false;
        setConnected(true);
      }
    }
    async function poll() {
      try {
        await startup;
        await consume(
          (await (await response('/activity')).json()) as ActivitySnapshot,
        );
      } catch {
        disconnected();
      } finally {
        if (!stopped) {
          timer = setTimeout(() => void poll(), busy ? 180 : 800);
        }
      }
    }
    function connectStream() {
      if (stopped) {
        return;
      }
      source?.close();
      source = new EventSource('/api/activity/stream');
      source.onerror = disconnected;
      source.onmessage = (event) => {
        queue = queue
          .then(() => consume(JSON.parse(event.data) as ActivitySnapshot))
          .catch(disconnected);
      };
    }
    if (desktop) {
      void poll();
    } else {
      void startup.then(connectStream, disconnected);
      window.addEventListener('online', connectStream);
    }
    window.addEventListener('offline', disconnected);
    return () => {
      stopped = true;
      window.removeEventListener('offline', disconnected);
      window.removeEventListener('online', connectStream);
      source?.close();
      clearTimeout(timer);
    };
  }, [selection, busy]);

  async function cancelRun(id: string) {
    try {
      await response('/activity/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
    } catch (reason) {
      showError(reason);
    }
  }

  const snapshot = task?.snapshot;
  const reviewDetails = new Map(
    snapshot?.reviewDetails?.map((item) => [item.id, item]),
  );
  const verification = snapshot?.verification;
  const delivered = task?.delivery?.status === 'published';
  const deliveryPending = task?.delivery?.status === 'pending';
  const policyChanged =
    snapshot?.requiredCheckIds.includes('isolated-validation') &&
    snapshot.policyId !== task?.currentPolicyId;
  const directoryTask = task?.workspace.mode === WorkspaceMode.DIRECTORY;
  const directoryConflict =
    directoryTask && task?.delivery?.status === 'conflict';
  const updatesLocked =
    delivered ||
    deliveryPending ||
    Boolean(directoryConflict && task.delivery?.writeStarted);
  const evidenceMatches =
    snapshot &&
    verification &&
    !verification.running &&
    verification.tree === snapshot.tree &&
    verification.candidateId === snapshot.candidateId &&
    verification.policyId === snapshot.policyId;
  const reviewed =
    snapshot?.reviewItemIds.filter((item) =>
      snapshot.reviewedItemIds.includes(item),
    ).length ?? 0;
  const checks = evidenceMatches
    ? snapshot.requiredCheckIds.filter((check) =>
        verification.passedCheckIds.includes(check),
      ).length
    : 0;
  const canDeliver = Boolean(
    snapshot &&
      evidenceMatches &&
      !policyChanged &&
      !updatesLocked &&
      !snapshot.unresolvedConflict &&
      reviewed > 0 &&
      reviewed === snapshot.reviewItemIds.length &&
      checks === snapshot.requiredCheckIds.length,
  );

  async function act(
    kind:
      | 'review'
      | 'approve'
      | 'verify'
      | 'resume-delivery'
      | 'withdraw-delivery',
    item?: string,
  ) {
    if (!task) {
      return;
    }
    setWorking(true);
    setError('');
    setErrorDetail('');
    setNotice('');
    try {
      const result = await response('/tasks/' + task.taskId + '/' + kind, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          kind === 'review'
            ? { revision: task.snapshot.revision, item }
            : {
                revision: task.snapshot.revision,
                ...(kind === 'approve'
                  ? { requestId: crypto.randomUUID() }
                  : {}),
              },
        ),
      });
      const { details } = await readTask(task.taskId);
      setTask(details);
      if (
        (kind === 'approve' || kind === 'resume-delivery') &&
        !details.delivery
      ) {
        const { status } = await result.json();
        setNotice(
          (
            {
              published: '已写入本地任务分支',
              pending: '交付等待对账',
              conflict: '目标分支发生冲突',
            } as Record<string, string>
          )[status] ?? status,
        );
      }
    } catch (reason) {
      showError(reason);
    } finally {
      setConfirmed(false);
      setWithdrawing(false);
      setWorking(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void connect()
      .then(async () => {
        if (controller.signal.aborted) {
          return;
        }
        const result: ModelCatalog = await (
          await response('/models', { signal: controller.signal })
        ).json();
        if (!controller.signal.aborted) {
          setModels(result.models);
          setSelectedModel((previous) =>
            result.models.includes(previous)
              ? previous
              : (result.defaultModel ?? ''),
          );
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setModelsUnavailable(true);
        }
      });
    return () => controller.abort();
  }, [modelRefresh]);

  function refreshModels() {
    setModels(undefined);
    setModelsUnavailable(false);
    setModelRefresh((previous) => previous + 1);
  }

  function conversationBody(fields: Record<string, string | number>) {
    const input = models?.includes(selectedModel)
      ? { ...fields, model: selectedModel }
      : fields;
    const previous = replies.at(-1);
    if (previous) {
      const context = {
        prompt: previous.prompt.slice(0, TASK_REPLY_CONTEXT_LIMIT),
        reply: previous.reply.slice(0, TASK_REPLY_CONTEXT_LIMIT),
      };
      const body = JSON.stringify({ ...input, context });
      if (new TextEncoder().encode(body).length <= HOST_REQUEST_BODY_LIMIT) {
        return body;
      }
    }
    return JSON.stringify(input);
  }

  async function revise() {
    if (!task || !feedback.trim()) {
      return;
    }
    const runRequestId = crypto.randomUUID();
    setSending({ text: feedback, id: runRequestId, at: Date.now() });
    setElapsed(0);
    setFeedback('');
    setWorking(true);
    setError('');
    setErrorDetail('');
    setNotice('');
    try {
      const result = await response('/tasks/' + task.taskId + '/revise', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: conversationBody({
          revision: task.snapshot.revision,
          feedback,
          runRequestId,
        }),
      });
      if (result.status === 200) {
        const { reply } = (await result.json()) as { reply: string };
        setReplies((previous) =>
          [...previous, { prompt: feedback, reply }].slice(-12),
        );
        return;
      }
      setReplies([]);
      const { details } = await readTask(task.taskId);
      setTask(details);
      setConfirmed(false);
      setView('diff');
    } catch (reason) {
      setFeedback(feedback);
      showError(reason);
    } finally {
      setWorking(false);
      setSending(undefined);
    }
  }

  async function showHistory() {
    if (!task) {
      return;
    }
    setWorking(true);
    setError('');
    setErrorDetail('');
    try {
      const data = await (
        await response('/tasks/' + task.taskId + '/history')
      ).json();
      setHistory(data.candidates);
      setView('history');
    } catch (reason) {
      showError(reason);
    } finally {
      setWorking(false);
    }
  }

  async function showHistoricalDiff(candidateId: string) {
    if (!task) {
      return;
    }
    setWorking(true);
    setError('');
    setErrorDetail('');
    try {
      const result = await response(
        '/tasks/' + task.taskId + '/history/' + candidateId + '/diff',
      );
      setPastPatch({ candidateId, text: await result.text() });
    } catch (reason) {
      showError(reason);
    } finally {
      setWorking(false);
    }
  }

  async function selectWorkspace() {
    if (!desktop) {
      return;
    }
    setWorking(true);
    setError('');
    setErrorDetail('');
    try {
      const workspace = await desktop.selectWorkspace();
      if (workspace) {
        setCanStart(true);
        setReplies([]);
        const status = await (await response('/tasks')).json();
        setWorkspace(status.workspace);
        setWorkspaceUnavailable(Boolean(status.workspaceUnavailable));
        setNotice('');
      }
    } catch (reason) {
      showError(reason);
    } finally {
      setWorking(false);
    }
  }

  async function createTask() {
    const runRequestId = crypto.randomUUID();
    const submittedDraftId = projectId
      ? selectedDraftId || crypto.randomUUID()
      : '';
    setSending({ text: goal, id: runRequestId, at: Date.now() });
    setElapsed(0);
    setGoal('');
    setWorking(true);
    if (submittedDraftId) {
      setSelectedDraftId(submittedDraftId);
      setProjectDrafts((current) =>
        current.some((item) => item.id === submittedDraftId)
          ? current.map((item) =>
              item.id === submittedDraftId
                ? { ...item, title: item.title || goal.trim() }
                : item,
            )
          : [
              {
                id: submittedDraftId,
                projectId,
                title: goal.trim(),
                input: '',
                replies: [],
              },
              ...current,
            ],
      );
    }
    setError('');
    setErrorDetail('');
    try {
      const result = await response('/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: conversationBody({
          goal,
          runRequestId,
          ...(projectId ? { projectId } : {}),
        }),
      });
      if (result.status === 200) {
        const { reply } = (await result.json()) as { reply: string };
        setReplies((previous) =>
          [...previous, { prompt: goal, reply }].slice(-12),
        );
        return;
      }
      setReplies([]);
      const { taskId } = await result.json();
      setTasks((current) => [
        { taskId, goal, ...(projectId ? { projectId } : {}) },
        ...current.filter((item) => item.taskId !== taskId),
      ]);
      setSelection(taskId);
      if (submittedDraftId) {
        setProjectDrafts((current) =>
          current.filter((item) => item.id !== submittedDraftId),
        );
        setSelectedDraftId('');
      }
      setView('diff');
    } catch (reason) {
      setGoal(goal);
      showError(reason);
    } finally {
      setNotice('');
      setWorking(false);
      setSending(undefined);
    }
  }

  const activeSend = activity?.active.find(
    (run) => run.requestId === sending?.id && Boolean(sending),
  );
  const sendProgress = activeSend
    ? activity?.events
        .slice()
        .reverse()
        .find((event) => event.id === activeSend.id)?.label
    : undefined;
  const home = !selection && !sending && replies.length === 0;
  const draft = selection ? feedback : goal;
  const changeDraft = selection ? setFeedback : setGoal;
  const title =
    task?.goal ?? tasks.find((item) => item.taskId === selection)?.goal;
  const sendDisabled =
    working ||
    !(canStart || project) ||
    (!modelsUnavailable && !models?.includes(selectedModel)) ||
    Boolean(selection && (!task || updatesLocked));
  function chooseTask(
    id: string,
    targetProject = tasks.find((item) => item.taskId === id)?.projectId ?? '',
    nextDraft?: ProjectTaskDraft,
  ) {
    if (selectedDraftId) {
      setProjectDrafts((current) =>
        current.map((item) =>
          item.id === selectedDraftId
            ? { ...item, input: goal, replies }
            : item,
        ),
      );
    }
    if (nextDraft || selectedDraftId || targetProject !== projectId) {
      setGoal(nextDraft?.input ?? '');
    }
    setProjectId(targetProject);
    setSelectedDraftId(nextDraft?.id ?? '');
    setReplies(nextDraft?.replies ?? []);
    if (id !== selection) {
      setTask(undefined);
    }
    setSelection(id);
    setNavOpen(false);
    setActivityOpen(false);
    setView('diff');
    setError('');
    setErrorDetail('');
    if (!id) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }

  function startProjectTask(id: string) {
    const draft: ProjectTaskDraft = {
      id: crypto.randomUUID(),
      projectId: id,
      title: '',
      input: '',
      replies: [],
    };
    setProjectDrafts((current) => [draft, ...current]);
    chooseTask('', id, draft);
  }

  async function createProject(data: {
    name: string;
    workspace: string;
    folder?: string;
  }): Promise<ProjectSummary> {
    return (
      await response('/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, ...(desktop ? { picked: true } : {}) }),
      })
    ).json();
  }

  function renderTask(item: TaskSummary) {
    return (
      <button
        key={item.taskId}
        aria-current={selection === item.taskId ? 'page' : undefined}
        disabled={busy}
        onClick={() => chooseTask(item.taskId)}
        title={item.goal ?? item.taskId}
      >
        {item.goal ?? '任务 ' + item.taskId.slice(-8)}
      </button>
    );
  }

  useEffect(() => {
    if (sending) {
      document
        .getElementById('pending-turn')
        ?.scrollIntoView({ block: 'nearest' });
      const timer = setInterval(
        () => setElapsed(Math.floor((Date.now() - sending.at) / 1000)),
        1000,
      );
      return () => clearInterval(timer);
    }
  }, [sending]);
  const composer = (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (!sendDisabled && draft.trim()) {
          void (selection ? revise() : createTask());
        }
      }}
    >
      <textarea
        ref={inputRef}
        aria-label={selection ? '继续调整' : '新任务'}
        rows={3}
        value={draft}
        maxLength={2048}
        disabled={sendDisabled}
        placeholder={
          selection ? '说明接下来希望如何调整…' : '描述你想修改的代码或行为…'
        }
        onChange={(event) => changeDraft(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' &&
            (event.metaKey || event.ctrlKey) &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <div className="composer-tools">
        <span>
          {selection
            ? '基于当前候选'
            : currentWorkspace?.mode === WorkspaceMode.DIRECTORY
              ? '基于当前目录快照'
              : currentWorkspace
                ? '从仓库 HEAD 开始'
                : ''}
        </span>
        <div className="composer-model">
          <select
            aria-label="Ollama 模型"
            value={models?.includes(selectedModel) ? selectedModel : ''}
            disabled={working || !models?.length}
            onChange={(event) => setSelectedModel(event.target.value)}
          >
            {!models?.length && (
              <option value="">
                {modelsUnavailable
                  ? '使用已配置模型'
                  : models
                    ? '暂无已安装模型'
                    : '正在读取模型…'}
              </option>
            )}
            {models?.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            type="button"
            title="刷新模型列表"
            aria-label="刷新模型列表"
            onClick={refreshModels}
            disabled={working || (!models && !modelsUnavailable)}
          >
            ↻
          </button>
        </div>
        <button
          className="send"
          type="submit"
          disabled={sendDisabled || !draft.trim()}
          aria-label={selection ? '发送调整要求' : '发送任务'}
          aria-busy={Boolean(sending)}
          title={sending ? '发送中' : '发送 · ⌘ / Ctrl + Enter'}
        >
          {sending ? <span className="send-spinner" aria-hidden="true" /> : '↑'}
        </button>
      </div>
      {modelsUnavailable && (
        <p className="composer-model-note" role="status">
          无法读取 Ollama 模型列表，发送时使用已配置模型。
        </p>
      )}
      {models?.length === 0 && (
        <p className="composer-model-note" role="status">
          Ollama 暂无已安装模型。
        </p>
      )}
    </form>
  );
  return (
    <div
      className={
        'studio' +
        (navOpen ? ' nav-open' : '') +
        (reviewOpen && panelRoot ? ' with-file-review' : '')
      }
    >
      <aside className="sidebar" aria-label="任务导航">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ⌁
          </span>{' '}
          Code Agent
        </div>
        <button
          className="new-chat"
          disabled={working}
          onClick={() => chooseTask('')}
        >
          ＋ 新任务
        </button>
        <div className="project-heading">
          <span className="group-label">项目</span>
          <button
            type="button"
            disabled={working}
            onClick={() => setProjectDialog(true)}
          >
            ＋ 新建项目
          </button>
        </div>
        <div className="history-list">
          {projects.map((item) => {
            const projectTasks = tasks.filter(
              (entry) => entry.projectId === item.id,
            );
            const active = item.id === projectId;
            const drafts = projectDrafts.filter(
              (draft) => draft.projectId === item.id,
            );
            return (
              <section
                className="sidebar-project"
                key={item.id}
                aria-label={item.name}
              >
                <div className="sidebar-project-row" data-active={active}>
                  <button
                    type="button"
                    disabled={busy}
                    aria-expanded={active}
                    title={item.workspace.path}
                    onClick={() => {
                      const first = projectTasks[0];
                      chooseTask(
                        first?.taskId ?? '',
                        item.id,
                        first ? undefined : drafts[0],
                      );
                    }}
                  >
                    <span aria-hidden="true">{active ? '▾' : '▸'}</span>{' '}
                    {item.name}
                  </button>
                  <button
                    type="button"
                    disabled={working}
                    aria-label={'在' + item.name + '中新建任务'}
                    title="新建任务"
                    onClick={() => startProjectTask(item.id)}
                  >
                    ＋
                  </button>
                </div>
                {active && (
                  <div className="sidebar-project-tasks">
                    {drafts.map((draft) => {
                      const focused =
                        !selection && draft.id === selectedDraftId;
                      const title =
                        draft.title ||
                        (focused ? goal.trim() : draft.input.trim()) ||
                        '新任务';
                      return (
                        <button
                          key={draft.id}
                          type="button"
                          className="sidebar-pending-task"
                          aria-current={focused ? 'page' : undefined}
                          disabled={busy}
                          onClick={() => {
                            if (focused) {
                              inputRef.current?.focus();
                            } else {
                              chooseTask('', item.id, draft);
                            }
                          }}
                          title={title}
                        >
                          <span>{title}</span>
                          {sending && focused && <small>处理中</small>}
                        </button>
                      );
                    })}
                    {projectTasks.map(renderTask)}
                    {!drafts.length && !projectTasks.length && <p>暂无任务</p>}
                  </div>
                )}
              </section>
            );
          })}
          <div className="group-label">未归类任务</div>
          {tasks.filter((item) => !item.projectId).map(renderTask)}
        </div>
        <div className="workspace-tools">
          <span>{desktop ? '桌面客户端' : 'PC Web'} · 本机 Host</span>
          {desktop && (
            <button disabled={working} onClick={() => void selectWorkspace()}>
              {canStart ? '更换工作目录' : '选择工作目录'}
            </button>
          )}
        </div>
      </aside>
      <div className="workspace">
        <header className="workspace-bar">
          <button
            className="mobile-nav"
            aria-label="切换任务列表"
            aria-expanded={navOpen}
            onClick={() => setNavOpen(!navOpen)}
          >
            ☰
          </button>
          <strong className="chat-title">
            {selection
              ? (title ?? '代码任务')
              : project
                ? project.name + ' · 新任务'
                : '新任务'}
          </strong>
          <span className="connection" data-connected={connected}>
            {connected ? 'Host 已连接' : '正在连接 Host'}
          </span>
          <button
            className="activity-toggle"
            aria-expanded={activityOpen}
            onClick={() => setActivityOpen(!activityOpen)}
          >
            运行活动
          </button>
          <button
            className="activity-toggle"
            type="button"
            disabled={!panelRoot}
            aria-expanded={reviewOpen}
            onClick={() => setReviewOpen(!reviewOpen)}
          >
            文件与变更
          </button>
        </header>
        <main className={'conversation' + (home ? ' is-empty' : '')}>
          {activityOpen && (
            <section className="card activity-panel">
              <h2>Host 运行活动</h2>
              <ol className="checks">
                {activity?.events.length ? (
                  [...activity.events].reverse().map((ev) => (
                    <li key={ev.seq}>
                      <span>{ev.label}</span>
                      <small>{activityLabels[ev.status] ?? ev.status}</small>
                    </li>
                  ))
                ) : (
                  <li>暂无运行记录。</li>
                )}
              </ol>
            </section>
          )}
          {restarted && (
            <p className="message" role="status">
              Host 已重启，请核对最近的运行结果。
            </p>
          )}
          {activity?.active.map((run) => (
            <div className="run-strip" key={run.id}>
              <strong>{run.label}</strong>
              <span>{activity.events.at(-1)?.label}</span>
              <button
                disabled={!connected || run.stopping}
                onClick={() => void cancelRun(run.id)}
              >
                {run.stopping ? '正在停止' : '停止运行'}
              </button>
            </div>
          ))}
          {error && (
            <div className="message error" role="alert">
              {errorDetail ? (
                <>
                  <strong>任务未完成</strong>
                  <p>{errorDetail}</p>
                  <button type="button" onClick={() => setActivityOpen(true)}>
                    查看运行活动
                  </button>
                </>
              ) : (
                (errorMessages[error] ?? '操作失败 · ' + error)
              )}
            </div>
          )}
          {notice && (
            <p className="message" role="status">
              {notice}
            </p>
          )}
          {home ? (
            <section className="welcome">
              <div className="agent-mark" aria-hidden="true">
                ⌁
              </div>
              <h1>从哪里开始修改？</h1>
              <p>
                {canStart || project
                  ? '描述目标，让 Agent 在当前目录生成可审阅的修改。'
                  : desktop
                    ? '选择工作目录，开始第一项代码任务。'
                    : connected
                      ? '启动 Host 时设置 AGENT_UI_WORKSPACE，随后即可发起任务。'
                      : '正在连接本机工作区…'}
              </p>
              {workspaceUnavailable && !project && (
                <p role="alert">{errorMessages.workspaceAccessFailed}</p>
              )}
              {currentWorkspace && (
                <p>
                  <code>{currentWorkspace.path}</code> ·{' '}
                  {currentWorkspace.mode === WorkspaceMode.DIRECTORY
                    ? '应用到目录'
                    : 'Git 分支交付'}
                </p>
              )}
              {desktop && !canStart && !project && (
                <button
                  disabled={working}
                  onClick={() => void selectWorkspace()}
                >
                  选择工作目录
                </button>
              )}
              {composer}
              {(canStart || project) && (
                <div className="starters">
                  {['修复一个问题', '补充测试', '调整现有实现'].map(
                    (label, i) => (
                      <button
                        key={label}
                        onClick={() => {
                          setGoal(
                            [
                              '请修复以下问题：',
                              '请为以下行为补充测试：',
                              '请调整以下实现：',
                            ][i] ?? '',
                          );
                          inputRef.current?.focus();
                        }}
                      >
                        {label}
                      </button>
                    ),
                  )}
                </div>
              )}
            </section>
          ) : (
            <section className="thread" aria-label="当前任务对话">
              {task?.goal && <p className="user-turn">{task.goal}</p>}
              {task && (
                <div className="agent-turn">
                  <strong>Code Agent</strong>
                  <p>
                    {task.feedback?.length
                      ? '已生成初始候选。'
                      : '已生成可审阅的代码变更。'}
                  </p>
                </div>
              )}
              {task?.feedback?.map((turn) => (
                <React.Fragment key={turn.candidateId}>
                  <p className="user-turn">{turn.text}</p>
                  <div className="agent-turn">
                    <strong>Code Agent</strong>
                    <p>已根据这条要求生成修订候选。</p>
                  </div>
                </React.Fragment>
              ))}
              {replies.map(({ prompt, reply }, index) => (
                <React.Fragment key={index}>
                  <p className="user-turn">{prompt}</p>
                  <div className="agent-turn">
                    <strong>Code Agent</strong>
                    <MarkdownContent
                      className="agent-reply-text"
                      text={reply}
                    />
                  </div>
                </React.Fragment>
              ))}
              {sending && (
                <>
                  <p id="pending-turn" className="user-turn">
                    {sending.text}
                  </p>
                  <div className="agent-turn">
                    <strong>Code Agent</strong>
                    <p className="agent-live-status">
                      <span role="status">
                        {activeSend?.stopping
                          ? '正在停止'
                          : (sendProgress ?? '正在发送请求')}
                      </span>
                      <span> · {elapsed} 秒</span>
                    </p>
                    {activeSend?.reply && (
                      <MarkdownContent
                        className="agent-reply-text"
                        label="正在输出的助手回复"
                        text={activeSend.reply}
                      />
                    )}
                  </div>
                </>
              )}
              {task && snapshot && (
                <section className="review-area">
                  <button
                    className="artifact-toggle"
                    aria-expanded={reviewOpen}
                    onClick={() => {
                      setView('diff');
                      setReviewOpen(true);
                    }}
                  >
                    <strong>候选变更</strong>{' '}
                    <code>{snapshot.tree.slice(0, 10)}</code>{' '}
                    <span>
                      审阅 {reviewed}/{snapshot.reviewItemIds.length}
                      打开审阅
                    </span>
                  </button>
                </section>
              )}
              {selection && !task && !error && (
                <p role="status">正在读取任务…</p>
              )}
              {(!selection || (task && !updatesLocked)) && composer}
            </section>
          )}
        </main>
      </div>
      {reviewOpen && panelRoot && (
        <FileReviewPanel
          key={JSON.stringify([
            selection,
            candidateId,
            panelRoot,
            canBrowseFiles,
          ])}
          root={panelRoot}
          canBrowse={canBrowseFiles}
          showContent={view === 'diff'}
          candidateId={candidateId}
          selected={selectedFile}
          onSelect={(path) => {
            setSelectedFile(path);
            setView('diff');
          }}
          onClose={() => setReviewOpen(false)}
          loadFiles={loadProjectFiles}
          loadCandidate={loadCandidateFiles}
          loadPreview={loadPreview}
        >
          {task && snapshot && (
            <section className="review-area file-review-controls">
              <nav className="tabs" aria-label="任务视图">
                <button
                  aria-pressed={view === 'diff'}
                  onClick={() => setView('diff')}
                >
                  变更审阅
                </button>
                <button
                  aria-pressed={view === 'verify'}
                  onClick={() => setView('verify')}
                >
                  验证证据
                </button>
                <button
                  type="button"
                  aria-pressed={view === 'history'}
                  disabled={working}
                  onClick={() => void showHistory()}
                >
                  历史候选
                </button>
              </nav>
              <div className="layout">
                <section className="card primary" hidden={view === 'diff'}>
                  {view !== 'diff' && (
                    <h2>
                      {
                        {
                          diff: '候选差异',
                          verify: '验证证据',
                          history: '历史候选',
                          activity: '运行活动',
                        }[view]
                      }
                    </h2>
                  )}
                  {view === 'history' &&
                    (history.length === 0 ? (
                      <p className="empty">暂无被替换的候选。</p>
                    ) : (
                      <ul className="checks">
                        {history.map((candidate) => (
                          <li key={candidate.candidateId}>
                            <div>
                              <strong>
                                候选 <code>{candidate.tree.slice(0, 12)}</code>
                              </strong>
                              <p>
                                审阅 {candidate.reviewedItemIds.length} /{' '}
                                {candidate.reviewItemIds.length} ·
                                {candidate.verification?.report?.exitCode === 0
                                  ? ' 验证通过'
                                  : typeof candidate.verification?.report
                                        ?.exitCode === 'number'
                                    ? ' 验证失败'
                                    : ' 无可用验证结果'}
                              </p>
                              <button
                                type="button"
                                disabled={working}
                                onClick={() =>
                                  void showHistoricalDiff(candidate.candidateId)
                                }
                              >
                                查看历史差异
                              </button>
                              {pastPatch?.candidateId ===
                                candidate.candidateId && (
                                <pre
                                  tabIndex={0}
                                  aria-label="历史候选 Git 差异"
                                >
                                  {pastPatch.text}
                                </pre>
                              )}
                              {candidate.verification?.report?.output && (
                                <details>
                                  <summary>查看历史验证输出</summary>
                                  <pre>
                                    {candidate.verification.report.output}
                                  </pre>
                                </details>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ))}
                  {view === 'verify' && !canVerify && (
                    <p className="message">
                      此 Host 尚未配置隔离验证镜像和检查命令。
                    </p>
                  )}
                  {view === 'verify' && canVerify && (
                    <div className="actions">
                      <button
                        className="action"
                        disabled={working || updatesLocked || Boolean(notice)}
                        onClick={() => void act('verify')}
                      >
                        {working ? '正在验证…' : '运行隔离验证'}
                      </button>
                    </div>
                  )}
                  {view === 'verify' && verification?.report && (
                    <div className="verification-report">
                      <p>
                        {verification.report.exitCode === null
                          ? '验证未取得可信结果'
                          : '退出码 ' + verification.report.exitCode}
                        {verification.report.elapsedMs !== null &&
                          ' · ' + verification.report.elapsedMs + ' ms'}
                      </p>
                      {verification.report.output && (
                        <pre aria-label="隔离验证输出">
                          {verification.report.output}
                        </pre>
                      )}
                    </div>
                  )}
                  {view === 'verify' ? (
                    <ul className="checks">
                      {snapshot.requiredCheckIds.map((id) => (
                        <li key={id}>
                          <code>{id}</code>
                          <span>
                            {evidenceMatches &&
                            verification.passedCheckIds.includes(id)
                              ? '通过'
                              : '当前候选无通过记录'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
                <aside className="rail">
                  <section className="card">
                    <h2>审阅记录</h2>
                    <ul className="checks">
                      {snapshot.reviewItemIds
                        .filter(
                          (item) =>
                            !selectedFile ||
                            reviewDetails.get(item)?.path === selectedFile,
                        )
                        .map((item) => {
                          const details = reviewDetails.get(item);
                          const description = details
                            ? details.path +
                              ' · ' +
                              (details.header ?? '文件级差异')
                            : item;
                          return (
                            <li key={item}>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={snapshot.reviewedItemIds.includes(
                                    item,
                                  )}
                                  disabled={
                                    working || updatesLocked || Boolean(notice)
                                  }
                                  onChange={() => void act('review', item)}
                                />{' '}
                                {description}
                              </label>
                              {details && selectedFile && view === 'diff' && (
                                <button
                                  type="button"
                                  aria-label={'查看 ' + description}
                                  onClick={() => {
                                    const line = document.getElementById(
                                      'patch-line-' + details.line,
                                    );
                                    line?.focus({ preventScroll: true });
                                    line?.scrollIntoView({
                                      block: 'nearest',
                                    });
                                  }}
                                >
                                  定位
                                </button>
                              )}
                            </li>
                          );
                        })}
                    </ul>
                  </section>
                  <section className="card">
                    <h2>本地交付</h2>
                    {task.delivery && (
                      <p className="message" role="status">
                        {delivered
                          ? directoryTask
                            ? '已应用到目录'
                            : '已写入本地任务分支'
                          : deliveryPending
                            ? '交付等待对账'
                            : task.delivery.status === 'withdrawn'
                              ? '已撤回待处理交付'
                              : directoryTask
                                ? '目录文件发生冲突'
                                : '目标分支发生冲突'}
                        {' · '}
                        {task.delivery.ref ?? task.workspace.path}
                        {task.delivery.conflictPath && (
                          <>
                            {' '}
                            · <code>{task.delivery.conflictPath}</code>
                          </>
                        )}
                        {task.delivery.commit && (
                          <>
                            {' '}
                            · <code>{task.delivery.commit}</code>
                          </>
                        )}
                      </p>
                    )}
                    {policyChanged && !delivered && (
                      <p className="message">
                        验证策略已经变化，请重新运行检查。
                      </p>
                    )}
                    <dl>
                      <dt>局部审阅</dt>
                      <dd>
                        {reviewed} / {snapshot.reviewItemIds.length}
                      </dd>
                      <dt>必需检查</dt>
                      <dd>
                        {checks} / {snapshot.requiredCheckIds.length}
                      </dd>
                      <dt>目标</dt>
                      <dd>
                        <code>
                          {directoryTask
                            ? task.workspace.path
                            : 'agent/' + task.taskId}
                        </code>
                      </dd>
                    </dl>
                    {deliveryPending &&
                      !task.delivery?.writeStarted &&
                      !confirmed && (
                        <div className="actions">
                          {withdrawing ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setWithdrawing(false)}
                              >
                                取消撤回
                              </button>
                              <button
                                type="button"
                                disabled={working}
                                onClick={() => void act('withdraw-delivery')}
                              >
                                确认撤回
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={working}
                              onClick={() => setWithdrawing(true)}
                            >
                              撤回待处理交付
                            </button>
                          )}
                        </div>
                      )}
                    {deliveryPending &&
                      !policyChanged &&
                      !confirmed &&
                      !withdrawing && (
                        <button
                          className="action"
                          type="button"
                          disabled={working}
                          onClick={() => setConfirmed(true)}
                        >
                          继续待处理交付
                        </button>
                      )}
                    {confirmed && directoryTask && (
                      <ul aria-label="待应用文件">
                        {task.changes?.map(({ path, kind }) => (
                          <li key={path}>
                            {
                              {
                                [ChangeKind.ADD]: '新增',
                                [ChangeKind.MODIFY]: '修改',
                                [ChangeKind.DELETE]: '删除',
                              }[kind]
                            }{' '}
                            · <code>{path}</code>
                          </li>
                        ))}
                      </ul>
                    )}
                    {!confirmed ? (
                      <button
                        className="action"
                        disabled={!canDeliver || working || Boolean(notice)}
                        onClick={() => setConfirmed(true)}
                      >
                        {directoryTask
                          ? '批准并应用到目录'
                          : '批准并写入本地分支'}
                      </button>
                    ) : (
                      <div className="actions">
                        <button onClick={() => setConfirmed(false)}>
                          取消
                        </button>
                        <button
                          className="action"
                          disabled={
                            working ||
                            (!canDeliver &&
                              !(deliveryPending && !policyChanged))
                          }
                          onClick={() =>
                            void act(
                              deliveryPending ? 'resume-delivery' : 'approve',
                            )
                          }
                        >
                          确认写入
                        </button>
                      </div>
                    )}
                  </section>
                </aside>
              </div>
            </section>
          )}
        </FileReviewPanel>
      )}
      {projectDialog && (
        <ProjectDialog
          workspace={workspace}
          pickFolder={desktop?.selectProjectFolder}
          listFolders={loadWorkspaceFiles}
          create={createProject}
          close={(created) => {
            setProjectDialog(false);
            if (created) {
              setProjects((previous) => [...previous, created]);
              chooseTask('', created.id);
            }
          }}
        />
      )}
    </div>
  );
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(<App />);
}
