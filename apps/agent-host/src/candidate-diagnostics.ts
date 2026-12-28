import {
  CandidateFailureReason,
  CandidateGenerationError,
  CandidateProposalMissing,
} from '@ts-code-agent/code-agent';
import {
  ContextError,
  EContextErrorCode,
  ModelError,
  ModelErrorCode,
} from '@ts-code-agent/core';
import { WorkspaceSnapshotError } from './run-task.js';
import { HostErrorCode } from './ui-contract.js';
import { WorkspaceAccessError } from './workspace.js';

interface Failure {
  code: string;
  detail: string;
}

const generationDetails = {
  [CandidateFailureReason.OUTPUT_LIMIT]:
    '模型输出达到长度上限，回复或提案被截断。',
  [CandidateFailureReason.INVALID_PROPOSAL]:
    '模型提交了无效的修改提案（例如缺少参数或路径重复），且未成功纠正。',
  [CandidateFailureReason.NO_CHANGES]:
    '模型提交了提案，但最终文件内容没有形成可审阅的改动。',
  [CandidateFailureReason.BASELINE]:
    '无法读取 Git 基线或候选所需的文件列表。请检查工作目录和 Git 状态。',
  [CandidateFailureReason.WORKSPACE_MISMATCH]:
    '当前目录与原任务目录不同。请选择原工作目录后再调整候选。',
  [CandidateFailureReason.SEAL]:
    '无法将提案保存为候选。请检查目标文件和 Git 工作目录。',
  [CandidateFailureReason.DIFF]:
    '无法生成可审阅的文件差异。可能存在不支持的路径、文件类型或差异大小超限。',
};

const modelFailures: Record<ModelErrorCode, Failure> = {
  [ModelErrorCode.CANCELLED]: {
    code: HostErrorCode.CANDIDATE_GENERATION_CANCELLED,
    detail: '候选运行已取消。',
  },
  [ModelErrorCode.TIMEOUT]: {
    code: HostErrorCode.CANDIDATE_MODEL_TIMEOUT,
    detail: '等待 Ollama 响应超时。可重试或换一个响应更快的模型。',
  },
  [ModelErrorCode.NETWORK]: {
    code: HostErrorCode.CANDIDATE_MODEL_NETWORK,
    detail: '无法连接或读取 Ollama 服务。请检查服务是否运行。',
  },
  [ModelErrorCode.HTTP]: {
    code: HostErrorCode.CANDIDATE_MODEL_HTTP,
    detail: 'Ollama 拒绝了模型请求。请检查所选模型及服务状态。',
  },
  [ModelErrorCode.PROTOCOL]: {
    code: HostErrorCode.CANDIDATE_MODEL_PROTOCOL,
    detail: 'Ollama 返回了不完整或不符合协议的响应。',
  },
  [ModelErrorCode.JSON]: {
    code: HostErrorCode.CANDIDATE_MODEL_PROTOCOL,
    detail: '模型返回了无法解析的数据。',
  },
  [ModelErrorCode.VALIDATION]: {
    code: HostErrorCode.CANDIDATE_MODEL_PROTOCOL,
    detail: '模型响应未通过协议校验。',
  },
  [ModelErrorCode.UNSUPPORTED]: {
    code: HostErrorCode.CANDIDATE_MODEL_UNSUPPORTED,
    detail: '当前模型或服务不支持这次请求需要的能力。',
  },
};

export function diagnoseCandidateFailure(
  error: unknown,
  signal: AbortSignal,
): Failure {
  if (signal.aborted) {
    return modelFailures[ModelErrorCode.CANCELLED];
  }
  if (error instanceof ModelError) {
    const failure = modelFailures[error.code];
    if (error.code === ModelErrorCode.HTTP) {
      const status = /^Ollama HTTP ([1-5]\d\d)；/u.exec(error.message)?.[1];
      return status
        ? { ...failure, detail: 'HTTP ' + status + ' · ' + failure.detail }
        : failure;
    }
    if (error.code === ModelErrorCode.PROTOCOL && error.message.trim()) {
      const reason = error.message
        .replace(/[\r\n]+/gu, ' ')
        .trim()
        .slice(0, 240);
      return {
        ...failure,
        detail: `${failure.detail}（${reason}）`,
      };
    }
    return failure;
  }
  if (error instanceof ContextError) {
    return error.code === EContextErrorCode.BUDGET_EXCEEDED
      ? {
          code: HostErrorCode.CANDIDATE_CONTEXT_LIMIT,
          detail:
            '输入和工具结果超过模型上下文预算。请缩小任务范围或增大上下文。',
        }
      : {
          code: HostErrorCode.CANDIDATE_CONTEXT_INVALID,
          detail:
            '任务上下文无法构建。请检查 Host 的上下文配置或重新发起任务。',
        };
  }
  if (error instanceof WorkspaceAccessError) {
    return {
      code: HostErrorCode.WORKSPACE_ACCESS_FAILED,
      detail: '所选工作目录已被替换或无法访问，请重新选择。',
    };
  }
  if (error instanceof WorkspaceSnapshotError) {
    return {
      code: HostErrorCode.WORKSPACE_SNAPSHOT_FAILED,
      detail: '无法创建目录快照。请检查访问权限、文件大小和文件数量。',
    };
  }
  if (error instanceof CandidateProposalMissing) {
    return {
      code: HostErrorCode.CANDIDATE_PROPOSAL_MISSING,
      detail: '模型结束了任务，但没有提交可审阅的文件改动。',
    };
  }
  if (error instanceof CandidateGenerationError) {
    return {
      code: error.reason,
      detail:
        error.reason === CandidateFailureReason.STEP_LIMIT
          ? '已达到本次任务的模型请求上限（' +
            error.limit +
            ' 次），Agent 尚未完成。请缩小范围或指定相关文件。'
          : generationDetails[error.reason],
    };
  }
  return {
    code: HostErrorCode.CANDIDATE_GENERATION_FAILED,
    detail: '候选生成遇到未分类的内部错误。请查看运行活动中的最后一步。',
  };
}
