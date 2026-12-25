import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CandidateVerifier } from './isolated-validation.js';
import {
  probeLocalSandboxCapability,
  runLocalSandboxCheck,
  type LocalSandboxCapability,
  type LocalSandboxRunOptions,
  type LocalSandboxRunResult,
} from './local-sandbox.js';
import {
  computeDirectPolicyFingerprint,
  readScriptPreview,
} from './project-detection.js';
import type {
  DirectValidationReportRecord,
  TaskStateStore,
} from './task-state.js';
import {
  DirectValidationStatus,
  ValidationChannel,
  type DirectChallenge,
  type ProjectGrantSummary,
  type ValidationPreset,
} from './ui-contract.js';

export const DIRECT_ACTIVE_RUN_BUDGET_MS = 5 * 60_000;

export interface DirectValidationRuntime {
  probeLocalSandbox?: () => Promise<LocalSandboxCapability>;
  runLocalSandbox?: (
    options: LocalSandboxRunOptions,
  ) => Promise<LocalSandboxRunResult>;
  dockerVerifier?: CandidateVerifier;
  hostStateDir?: string;
}

export interface DirectRepairAttemptResult {
  checkpointId: string;
  afterTree: string;
  revision: number;
  conflictPath?: string | null;
}

export type DirectRepairCallback = (diagnostic: {
  exitCode: number | null;
  output: string;
  attempt: number;
}) => Promise<DirectRepairAttemptResult | null>;

function pickStaticEntryPath(
  writtenPaths: string[],
  presetEntryPath?: string,
): string | null {
  if (presetEntryPath) {
    return presetEntryPath;
  }
  const htmlWritten = writtenPaths.find((p) => /\.html?$/iu.test(p));
  if (htmlWritten) {
    return htmlWritten;
  }
  return null;
}

export async function runStaticDirectValidation(options: {
  store: TaskStateStore;
  taskId: string;
  checkpointId: string;
  projectRoot: string;
  writtenPaths: string[];
  presetEntryPath?: string;
}): Promise<DirectValidationReportRecord> {
  const entryPath = pickStaticEntryPath(
    options.writtenPaths,
    options.presetEntryPath,
  );
  const now = Date.now();
  if (!entryPath) {
    const report: DirectValidationReportRecord = {
      taskId: options.taskId,
      checkpointId: options.checkpointId,
      channel: ValidationChannel.STATIC,
      status: DirectValidationStatus.PASSED,
      summary:
        options.writtenPaths.length > 0
          ? `已写入 ${options.writtenPaths[0]} 等 ${options.writtenPaths.length} 个文件；未运行行为测试。`
          : '已写入工作区；未运行行为测试。',
      exitCode: 0,
      elapsedMs: 0,
      output: '',
      truncated: false,
      remainingRepairs: 0,
      entryPath: null,
      challenge: null,
      updatedAt: now,
    };
    options.store.saveDirectValidationReport(report);
    return report;
  }

  let exists = false;
  try {
    const info = await stat(join(options.projectRoot, entryPath));
    exists = info.isFile();
  } catch {
    exists = false;
  }

  const report: DirectValidationReportRecord = {
    taskId: options.taskId,
    checkpointId: options.checkpointId,
    channel: ValidationChannel.STATIC,
    status: exists
      ? DirectValidationStatus.PASSED
      : DirectValidationStatus.FAILED,
    summary: exists
      ? `已写入 ${entryPath}，可在浏览器打开；未运行行为测试。`
      : `静态入口文件不存在：${entryPath}`,
    exitCode: exists ? 0 : 1,
    elapsedMs: 0,
    output: '',
    truncated: false,
    remainingRepairs: 0,
    entryPath: exists ? entryPath : null,
    challenge: null,
    updatedAt: now,
  };
  options.store.saveDirectValidationReport(report);
  return report;
}

export function grantMatchesCommand(
  grant: ProjectGrantSummary | null,
  channel: ValidationChannel,
  argv: string[],
  policyId: string,
): boolean {
  if (!grant) {
    return false;
  }
  return (
    grant.channel === channel &&
    grant.policyId === policyId &&
    JSON.stringify(grant.argv) === JSON.stringify(argv)
  );
}

export async function prepareDirectValidation(options: {
  store: TaskStateStore;
  projectId: string;
  taskId: string;
  checkpointId: string;
  storeRoot: string;
  afterTree: string;
  projectRoot: string;
  writtenPaths: string[];
  preset: ValidationPreset | null;
  grantSummary: ProjectGrantSummary | null;
  maxRepairs: number;
  signal: AbortSignal;
  runtime?: DirectValidationRuntime;
  repairCallback?: DirectRepairCallback;
}): Promise<DirectValidationReportRecord> {
  // Default to STATIC when no preset is configured and HTML files were written
  if (!options.preset) {
    const htmlEntry = pickStaticEntryPath(options.writtenPaths);
    if (htmlEntry) {
      return runStaticDirectValidation({
        store: options.store,
        taskId: options.taskId,
        checkpointId: options.checkpointId,
        projectRoot: options.projectRoot,
        writtenPaths: options.writtenPaths,
        presetEntryPath: htmlEntry,
      });
    }
    const idleReport: DirectValidationReportRecord = {
      taskId: options.taskId,
      checkpointId: options.checkpointId,
      channel: ValidationChannel.STATIC,
      status: DirectValidationStatus.IDLE,
      summary: '已写入工作区；尚未配置项目验证命令。',
      exitCode: null,
      elapsedMs: null,
      output: '',
      truncated: false,
      remainingRepairs: options.maxRepairs,
      entryPath: null,
      challenge: null,
      updatedAt: Date.now(),
    };
    options.store.saveDirectValidationReport(idleReport);
    return idleReport;
  }

  if (options.preset.channel === ValidationChannel.STATIC) {
    return runStaticDirectValidation({
      store: options.store,
      taskId: options.taskId,
      checkpointId: options.checkpointId,
      projectRoot: options.projectRoot,
      writtenPaths: options.writtenPaths,
      ...(options.preset.entryPath
        ? { presetEntryPath: options.preset.entryPath }
        : {}),
    });
  }

  const argv = options.preset.argv;
  if (!argv || argv.length === 0) {
    const report: DirectValidationReportRecord = {
      taskId: options.taskId,
      checkpointId: options.checkpointId,
      channel: options.preset.channel,
      status: DirectValidationStatus.ENVIRONMENT_ERROR,
      summary: '验证预设缺少可执行命令参数。',
      exitCode: null,
      elapsedMs: null,
      output: '',
      truncated: false,
      remainingRepairs: options.maxRepairs,
      entryPath: null,
      challenge: null,
      updatedAt: Date.now(),
    };
    options.store.saveDirectValidationReport(report);
    return report;
  }

  // Check channel availability
  if (options.preset.channel === ValidationChannel.LOCAL_SANDBOX) {
    const probe =
      options.runtime?.probeLocalSandbox ?? probeLocalSandboxCapability;
    const cap = await probe();
    if (!cap.available) {
      const report: DirectValidationReportRecord = {
        taskId: options.taskId,
        checkpointId: options.checkpointId,
        channel: ValidationChannel.LOCAL_SANDBOX,
        status: DirectValidationStatus.ENVIRONMENT_ERROR,
        summary: cap.reason ?? '本机沙箱通道当前不可用。',
        exitCode: null,
        elapsedMs: null,
        output: '',
        truncated: false,
        remainingRepairs: options.maxRepairs,
        entryPath: null,
        challenge: null,
        updatedAt: Date.now(),
      };
      options.store.saveDirectValidationReport(report);
      return report;
    }
  } else if (
    options.preset.channel === ValidationChannel.DOCKER &&
    !options.runtime?.dockerVerifier
  ) {
    const report: DirectValidationReportRecord = {
      taskId: options.taskId,
      checkpointId: options.checkpointId,
      channel: ValidationChannel.DOCKER,
      status: DirectValidationStatus.ENVIRONMENT_ERROR,
      summary: 'Docker 隔离验证当前未配置或不可用。',
      exitCode: null,
      elapsedMs: null,
      output: '',
      truncated: false,
      remainingRepairs: options.maxRepairs,
      entryPath: null,
      challenge: null,
      updatedAt: Date.now(),
    };
    options.store.saveDirectValidationReport(report);
    return report;
  }

  const policyId = await computeDirectPolicyFingerprint(
    options.projectRoot,
    options.preset.channel,
    argv,
    options.preset.image,
  );
  const scriptPreview = await readScriptPreview(options.projectRoot, argv);
  const challenge: DirectChallenge = {
    challengeId: `chg-${randomUUID()}`,
    channel: options.preset.channel,
    argv,
    cwd: options.projectRoot,
    ...(scriptPreview ? { scriptPreview } : {}),
    policyId,
  };

  if (
    grantMatchesCommand(
      options.grantSummary,
      options.preset.channel,
      argv,
      policyId,
    )
  ) {
    return runDirectValidationWithAutoRepair({
      store: options.store,
      taskId: options.taskId,
      checkpointId: options.checkpointId,
      storeRoot: options.storeRoot,
      afterTree: options.afterTree,
      projectRoot: options.projectRoot,
      challenge,
      hasProjectGrant: true,
      remainingRepairs: options.maxRepairs,
      signal: options.signal,
      ...(options.runtime ? { runtime: options.runtime } : {}),
      ...(options.repairCallback
        ? { repairCallback: options.repairCallback }
        : {}),
    });
  }

  const awaiting: DirectValidationReportRecord = {
    taskId: options.taskId,
    checkpointId: options.checkpointId,
    channel: options.preset.channel,
    status: DirectValidationStatus.AWAITING_AUTHORIZATION,
    summary: `已写入工作区，等待授权运行验证命令：${argv.join(' ')}`,
    exitCode: null,
    elapsedMs: null,
    output: '',
    truncated: false,
    remainingRepairs: options.maxRepairs,
    entryPath: null,
    challenge,
    updatedAt: Date.now(),
  };
  options.store.saveDirectValidationReport(awaiting);
  return awaiting;
}

export async function runDirectValidationWithAutoRepair(options: {
  store: TaskStateStore;
  taskId: string;
  checkpointId: string;
  storeRoot: string;
  afterTree: string;
  projectRoot: string;
  challenge: DirectChallenge;
  hasProjectGrant: boolean;
  remainingRepairs: number;
  signal: AbortSignal;
  runtime?: DirectValidationRuntime;
  repairCallback?: DirectRepairCallback;
}): Promise<DirectValidationReportRecord> {
  const runStartedAt = Date.now();
  let currentCheckpointId = options.checkpointId;
  let currentTree = options.afterTree;
  let remainingRepairs = options.remainingRepairs;
  let attempt = 0;

  while (true) {
    attempt += 1;
    const attemptId = `att-${randomUUID()}`;

    let report: DirectValidationReportRecord;
    let canAutoRepair = false;

    if (options.challenge.channel === ValidationChannel.LOCAL_SANDBOX) {
      const runner = options.runtime?.runLocalSandbox ?? runLocalSandboxCheck;
      const res = await runner({
        projectRoot: options.projectRoot,
        attemptId,
        argv: options.challenge.argv,
        signal: options.signal,
        ...(options.runtime?.hostStateDir
          ? { hostStateDir: options.runtime.hostStateDir }
          : {}),
      });

      if (res.workspaceDrifted) {
        report = {
          taskId: options.taskId,
          checkpointId: currentCheckpointId,
          channel: ValidationChannel.LOCAL_SANDBOX,
          status: DirectValidationStatus.STALE,
          summary:
            '本机工作区检查期间检测到文件被外部修改，已保留输出并停止自动修复。',
          exitCode: res.exitCode,
          elapsedMs: res.elapsedMs,
          output: res.output,
          truncated: res.truncated,
          remainingRepairs,
          entryPath: null,
          challenge: null,
          updatedAt: Date.now(),
        };
      } else if (res.cancelled) {
        report = {
          taskId: options.taskId,
          checkpointId: currentCheckpointId,
          channel: ValidationChannel.LOCAL_SANDBOX,
          status: DirectValidationStatus.FAILED,
          summary: '本机工作区检查已取消。',
          exitCode: res.exitCode,
          elapsedMs: res.elapsedMs,
          output: res.output,
          truncated: res.truncated,
          remainingRepairs,
          entryPath: null,
          challenge: null,
          updatedAt: Date.now(),
        };
      } else if (res.exitCode === 0) {
        report = {
          taskId: options.taskId,
          checkpointId: currentCheckpointId,
          channel: ValidationChannel.LOCAL_SANDBOX,
          status: DirectValidationStatus.PASSED,
          summary: `本机工作区检查通过 (${res.elapsedMs}ms)。`,
          exitCode: 0,
          elapsedMs: res.elapsedMs,
          output: res.output,
          truncated: res.truncated,
          remainingRepairs,
          entryPath: null,
          challenge: null,
          updatedAt: Date.now(),
        };
      } else if (res.isEnvironmentError || res.timedOut) {
        report = {
          taskId: options.taskId,
          checkpointId: currentCheckpointId,
          channel: ValidationChannel.LOCAL_SANDBOX,
          status: DirectValidationStatus.ENVIRONMENT_ERROR,
          summary:
            res.environmentReason ??
            `本机工作区检查因环境或超时失败 (exit=${res.exitCode ?? 'null'})。`,
          exitCode: res.exitCode,
          elapsedMs: res.elapsedMs,
          output: res.output,
          truncated: res.truncated,
          remainingRepairs,
          entryPath: null,
          challenge: null,
          updatedAt: Date.now(),
        };
      } else {
        canAutoRepair = true;
        report = {
          taskId: options.taskId,
          checkpointId: currentCheckpointId,
          channel: ValidationChannel.LOCAL_SANDBOX,
          status: DirectValidationStatus.FAILED,
          summary: `本机工作区检查失败 (exit=${res.exitCode ?? 'null'})。`,
          exitCode: res.exitCode,
          elapsedMs: res.elapsedMs,
          output: res.output,
          truncated: res.truncated,
          remainingRepairs,
          entryPath: null,
          challenge: null,
          updatedAt: Date.now(),
        };
      }
    } else if (
      options.challenge.channel === ValidationChannel.DOCKER &&
      options.runtime?.dockerVerifier
    ) {
      const started = Date.now();
      const result = await options.runtime.dockerVerifier.check(
        options.storeRoot,
        currentTree,
        options.signal,
      );
      const elapsedMs = Date.now() - started;
      const passed = result.exitCode === 0;
      canAutoRepair = !passed && !options.signal.aborted;
      report = {
        taskId: options.taskId,
        checkpointId: currentCheckpointId,
        channel: ValidationChannel.DOCKER,
        status: passed
          ? DirectValidationStatus.PASSED
          : DirectValidationStatus.FAILED,
        summary: passed
          ? `Docker 候选树验证通过 (${elapsedMs}ms)。`
          : `Docker 候选树验证失败 (exit=${result.exitCode ?? 'null'})。`,
        exitCode: result.exitCode,
        elapsedMs,
        output: result.output.slice(0, 65536),
        truncated: result.output.length > 65536,
        remainingRepairs,
        entryPath: null,
        challenge: null,
        updatedAt: Date.now(),
      };
    } else {
      report = {
        taskId: options.taskId,
        checkpointId: currentCheckpointId,
        channel: options.challenge.channel,
        status: DirectValidationStatus.ENVIRONMENT_ERROR,
        summary: '所选验证通道当前不可用。',
        exitCode: null,
        elapsedMs: null,
        output: '',
        truncated: false,
        remainingRepairs,
        entryPath: null,
        challenge: null,
        updatedAt: Date.now(),
      };
    }

    report.attemptId = attemptId;
    report.argv = options.challenge.argv;
    options.store.saveDirectValidationReport(report);

    // Decide whether to auto-repair
    if (
      !canAutoRepair ||
      remainingRepairs <= 0 ||
      !options.repairCallback ||
      options.signal.aborted ||
      Date.now() - runStartedAt >= DIRECT_ACTIVE_RUN_BUDGET_MS
    ) {
      return report;
    }

    const repaired = await options.repairCallback({
      exitCode: report.exitCode,
      output: report.output.slice(0, 1024),
      attempt,
    });
    if (
      !repaired ||
      repaired.conflictPath ||
      repaired.afterTree === currentTree
    ) {
      return report;
    }

    remainingRepairs -= 1;
    currentCheckpointId = repaired.checkpointId;
    currentTree = repaired.afterTree;

    // If only ONCE grant was used, pause and request a fresh authorization challenge
    if (!options.hasProjectGrant) {
      const nextChallenge: DirectChallenge = {
        ...options.challenge,
        challengeId: `chg-${randomUUID()}`,
      };
      const awaiting: DirectValidationReportRecord = {
        taskId: options.taskId,
        checkpointId: currentCheckpointId,
        channel: options.challenge.channel,
        status: DirectValidationStatus.AWAITING_AUTHORIZATION,
        summary: `已自动修复并写入新版本，等待再次授权运行验证命令：${options.challenge.argv.join(' ')}`,
        exitCode: report.exitCode,
        elapsedMs: report.elapsedMs,
        output: report.output,
        truncated: report.truncated,
        remainingRepairs,
        entryPath: null,
        challenge: nextChallenge,
        updatedAt: Date.now(),
      };
      options.store.saveDirectValidationReport(awaiting);
      return awaiting;
    }
  }
}
