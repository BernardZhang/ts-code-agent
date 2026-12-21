import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  captureCodeTaskWorkspace,
  configuredCandidateVerifier,
  deliverReviewedCodeTask,
  journalCodeTaskVerifier,
  type CandidateVerifier,
} from '@ts-code-agent/agent-host/code-task';
import {
  CandidateGenerationError,
  CandidateProposalMissing,
  generateTaskCandidate,
  hashReviewPatch,
  MAX_CANDIDATE_REPAIRS,
  readCandidateDiff,
  resolveCommitTree,
  verifyAndRepairCandidate,
} from '@ts-code-agent/code-agent';
import {
  EAgentEventType,
  ModelError,
  ModelErrorCode,
} from '@ts-code-agent/core';
import { bootstrap } from '../bootstrap.js';
import type { Config } from '../config.js';

export interface CodeTaskOptions {
  traceTools?: boolean;
  verify?: boolean;
  deliver?: boolean;
  maxRepairs?: string;
}

function validationError(message: string, cause?: unknown) {
  return new ModelError(ModelErrorCode.VALIDATION, message, { cause });
}

function terminalText(text: string) {
  // Keep line structure, but render terminal and directional controls visibly.
  return text.replace(
    /[^\n\t\P{C}]/gu,
    (c) => '\\u{' + c.codePointAt(0)?.toString(16) + '}',
  );
}

async function confirmDelivery(
  tree: string,
  destination: string,
  signal: AbortSignal,
) {
  const token = tree.slice(0, 12);
  const input = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const answer = await input.question(
      '已审阅整个 Diff 并批准交付到 ' +
        terminalText(destination) +
        '，请输入 ' +
        token +
        '；其他输入放弃：',
      { signal },
    );
    return answer.trim() === token;
  } finally {
    input.close();
  }
}

interface CodeTaskIO {
  stdout(message: string): void;
  stderr(message: string): void;
  interactive: boolean;
  confirm: typeof confirmDelivery;
}

export async function codeTask(
  goal: string,
  workspace: string,
  config: Config,
  signal: AbortSignal,
  options: CodeTaskOptions = {},
  readVerifier: () => CandidateVerifier | undefined = () => undefined,
  io: CodeTaskIO = {
    stdout: (s) => {
      process.stdout.write(s);
    },
    stderr: (s) => {
      process.stderr.write(s);
    },
    interactive: Boolean(
      process.stdin.isTTY && process.stderr.isTTY && process.stdout.isTTY,
    ),
    confirm: confirmDelivery,
  },
) {
  const verify = Boolean(options.verify || options.deliver);
  const maxRepairs = Number(options.maxRepairs ?? 0);
  if (
    (options.maxRepairs !== undefined &&
      (!verify || !/^\d+$/u.test(options.maxRepairs))) ||
    !Number.isSafeInteger(maxRepairs) ||
    maxRepairs > MAX_CANDIDATE_REPAIRS
  ) {
    throw validationError(
      '自动修复需要 --verify 或 --deliver，次数须在 0 到 ' +
        MAX_CANDIDATE_REPAIRS +
        ' 之间。',
    );
  }
  if (options.deliver && !io.interactive) {
    throw validationError('--deliver 需要在交互终端审阅并确认最终 Diff。');
  }
  let verifier: CandidateVerifier | undefined;
  if (verify) {
    try {
      verifier = readVerifier();
    } catch (cause) {
      throw validationError(
        '隔离验证策略配置无效，请核对镜像摘要、参数数组及 Docker 套接字。',
        cause,
      );
    }
    if (!verifier) {
      throw validationError(
        '请在启动 CLI 的进程环境设置 AGENT_UI_VERIFY_IMAGE 和 AGENT_UI_VERIFY_ARGV。',
      );
    }
  }
  const state = await mkdtemp(join(tmpdir(), 'agent-code-task-'));
  let keepState = false;
  try {
    const selected = await captureCodeTaskWorkspace(workspace, state, signal);
    const { root, parent } = selected;
    const base = await resolveCommitTree(root, parent, signal);
    const task: Parameters<typeof generateTaskCandidate>[0] = {
      root,
      parent,
      candidateId: 'cli-' + randomUUID(),
      goal,
      provider: bootstrap(config, signal).provider,
      model: config.model,
      contextLength: config.contextLength,
      signal,
      ...(options.traceTools && {
        onEvent(event) {
          if (event.type === EAgentEventType.TOOL_CALL_FINISHED) {
            const outcome = event.success ? 'ok' : event.errorCode;
            io.stderr(
              `step=${event.step} tool=${terminalText(event.toolName)} result=${outcome}\n`,
            );
          }
        },
      }),
    };
    let candidate = await generateTaskCandidate(task);
    if (verifier || selected.directory) {
      keepState = true;
      io.stderr('任务状态目录：' + state + '\n');
    }
    io.stderr('基线提交：' + parent + '\n候选引用：' + candidate.ref + '\n');
    if (selected.directory) {
      io.stderr('候选快照仓库：' + root + '\n');
    }

    const result = verifier
      ? await verifyAndRepairCandidate(
          task,
          candidate,
          journalCodeTaskVerifier(state, verifier),
          maxRepairs,
        )
      : undefined;
    candidate = result?.candidate ?? candidate;
    for (const attempt of result?.attempts ?? []) {
      io.stderr(
        `隔离验证：${attempt.ref} exit=${attempt.exitCode} elapsedMs=${attempt.elapsedMs} policy=${attempt.policyId}\n`,
      );
    }
    const diff = await readCandidateDiff(root, base, candidate.tree, {
      signal,
    });
    io.stdout(options.deliver ? terminalText(diff) : diff);
    const last = result?.attempts.at(-1);
    if (!last) {
      io.stderr('验证状态：未运行\n');
      return;
    }
    if (last.exitCode !== 0) {
      throw validationError(
        '验证失败，退出码 ' +
          last.exitCode +
          '。\n' +
          terminalText(last.output.slice(-2048)),
      );
    }
    io.stderr('验证状态：通过\n');
    if (options.deliver) {
      const destination =
        selected.directory?.path ?? 'refs/heads/agent/' + candidate.candidateId;
      const digest = hashReviewPatch(diff);
      if (!(await io.confirm(candidate.tree, destination, signal))) {
        io.stderr('已放弃交付。\n');
        return;
      }
      const delivered = await deliverReviewedCodeTask(
        state,
        selected,
        candidate,
        last,
        digest,
        signal,
      );
      io.stderr('已交付：' + terminalText(delivered) + '\n');
    }
  } catch (cause) {
    signal.throwIfAborted();
    if (cause instanceof ModelError) {
      throw cause;
    }
    const detail =
      cause instanceof CandidateProposalMissing
        ? terminalText(cause.reply) || '模型没有提交候选修改。'
        : cause instanceof CandidateGenerationError
          ? '候选生成失败（' + cause.reason + '）。'
          : '代码任务中止：' +
            (cause instanceof Error
              ? terminalText(cause.message).slice(0, 500)
              : '未知错误');
    throw validationError(detail, cause);
  } finally {
    if (!keepState) {
      await rm(state, { recursive: true, force: true });
    }
  }
}

/** Capture before loading a workspace .env; verifier policy comes from the launching process. */
export function codeTaskVerifierFromEnvironment(env: NodeJS.ProcessEnv) {
  const {
    AGENT_UI_VERIFY_IMAGE,
    AGENT_UI_VERIFY_ARGV,
    AGENT_UI_DOCKER_SOCKET,
  } = env;
  return () =>
    configuredCandidateVerifier({
      AGENT_UI_VERIFY_IMAGE,
      AGENT_UI_VERIFY_ARGV,
      AGENT_UI_DOCKER_SOCKET,
    });
}
