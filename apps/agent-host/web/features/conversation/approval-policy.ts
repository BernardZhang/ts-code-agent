import {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRuleKind,
  type ApprovalRule,
  type DirectChallenge,
} from '../../../src/ui-contract.js';

export interface ApprovalEvaluationResult {
  readonly decision: ApprovalDecision;
  readonly reason: string;
  readonly matchedRuleId?: string;
}

export interface ApprovalModeOptionMeta {
  readonly mode: ApprovalMode;
  readonly title: string;
  readonly subtitle: string;
  readonly dangerous?: boolean;
}

export const APPROVAL_MODE_OPTIONS: readonly ApprovalModeOptionMeta[] = [
  {
    mode: ApprovalMode.MANUAL,
    title: '手动审批',
    subtitle: '重要操作由你确认',
  },
  {
    mode: ApprovalMode.AUTO,
    title: '自动审批',
    subtitle: '由规则与安全审核判断，必要时再询问你',
  },
  {
    mode: ApprovalMode.FULL_ACCESS,
    title: '完全访问',
    subtitle: '不经审批，直接在本机运行',
    dangerous: true,
  },
  {
    mode: ApprovalMode.CUSTOM,
    title: '自定义',
    subtitle: '通过配置文件或规则设置审批策略',
  },
];

export const AUTO_SAFE_COMMAND_PREFIXES: readonly (readonly string[])[] = [
  ['pnpm', 'test'],
  ['pnpm', 'typecheck'],
  ['pnpm', 'lint'],
  ['pnpm', 'format:check'],
  ['pnpm', 'vitest'],
  ['npm', 'test'],
  ['vitest'],
  ['tsc', '--noEmit'],
  ['eslint'],
  ['git', 'status'],
  ['git', 'diff'],
  ['git', 'log'],
];

export const PRESET_APPROVAL_RULES: readonly ApprovalRule[] = [
  {
    id: 'preset-allow-pnpm-test',
    kind: ApprovalRuleKind.COMMAND_PREFIX,
    pattern: ['pnpm', 'test'],
    decision: ApprovalDecision.ALLOW,
    note: '自动允许 pnpm test',
  },
  {
    id: 'preset-allow-pnpm-typecheck',
    kind: ApprovalRuleKind.COMMAND_PREFIX,
    pattern: ['pnpm', 'typecheck'],
    decision: ApprovalDecision.ALLOW,
    note: '自动允许 pnpm typecheck',
  },
  {
    id: 'preset-allow-pnpm-lint',
    kind: ApprovalRuleKind.COMMAND_PREFIX,
    pattern: ['pnpm', 'lint'],
    decision: ApprovalDecision.ALLOW,
    note: '自动允许 pnpm lint',
  },
  {
    id: 'preset-deny-rm-rf',
    kind: ApprovalRuleKind.COMMAND_PREFIX,
    pattern: ['rm', '-rf'],
    decision: ApprovalDecision.DENY,
    note: '拒绝高危删除 rm -rf',
  },
];

export function matchesCommandPrefix(
  argv: readonly string[],
  prefix: readonly string[],
): boolean {
  if (prefix.length === 0 || argv.length < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (argv[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

export function matchesApprovalRule(
  rule: ApprovalRule,
  challenge: DirectChallenge,
): boolean {
  if (rule.kind === ApprovalRuleKind.COMMAND_PREFIX) {
    return (
      Array.isArray(rule.pattern) &&
      matchesCommandPrefix(challenge.argv, rule.pattern)
    );
  }
  return !Array.isArray(rule.pattern) && challenge.channel === rule.pattern;
}

export function formatRulePattern(rule: ApprovalRule): string {
  return Array.isArray(rule.pattern) ? rule.pattern.join(' ') : rule.pattern;
}

export function parseCommandPrefixInput(raw: string): string[] | null {
  const tokens = raw
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  if (tokens.length === 0 || tokens.length > 8) {
    return null;
  }
  if (tokens.some((token) => token.length > 128 || token.includes('\0'))) {
    return null;
  }
  return tokens;
}

export function evaluateApprovalPolicy(
  mode: ApprovalMode,
  rules: readonly ApprovalRule[],
  challenge: DirectChallenge,
): ApprovalEvaluationResult {
  if (mode === ApprovalMode.MANUAL) {
    return {
      decision: ApprovalDecision.ASK,
      reason: '手动审批模式：等待人工确认',
    };
  }

  if (mode === ApprovalMode.FULL_ACCESS) {
    return {
      decision: ApprovalDecision.ALLOW,
      reason: '完全访问模式：自动放行命令执行授权',
    };
  }

  if (mode === ApprovalMode.AUTO) {
    const matchedPrefix = AUTO_SAFE_COMMAND_PREFIXES.find((prefix) =>
      matchesCommandPrefix(challenge.argv, prefix),
    );
    if (matchedPrefix) {
      return {
        decision: ApprovalDecision.ALLOW,
        reason: `自动审批白名单命中：${matchedPrefix.join(' ')}`,
      };
    }
    return {
      decision: ApprovalDecision.ASK,
      reason: '自动审批模式：未命中安全白名单，需人工确认',
    };
  }

  let matchedAsk: ApprovalRule | undefined;
  let matchedAllow: ApprovalRule | undefined;

  for (const rule of rules) {
    if (!matchesApprovalRule(rule, challenge)) {
      continue;
    }
    if (rule.decision === ApprovalDecision.DENY) {
      return {
        decision: ApprovalDecision.DENY,
        reason: rule.note ?? `自定义规则拒绝：${formatRulePattern(rule)}`,
        matchedRuleId: rule.id,
      };
    }
    if (rule.decision === ApprovalDecision.ASK && !matchedAsk) {
      matchedAsk = rule;
    }
    if (rule.decision === ApprovalDecision.ALLOW && !matchedAllow) {
      matchedAllow = rule;
    }
  }

  if (matchedAsk) {
    return {
      decision: ApprovalDecision.ASK,
      reason:
        matchedAsk.note ??
        `自定义规则要求确认：${formatRulePattern(matchedAsk)}`,
      matchedRuleId: matchedAsk.id,
    };
  }

  if (matchedAllow) {
    return {
      decision: ApprovalDecision.ALLOW,
      reason:
        matchedAllow.note ??
        `自定义规则允许：${formatRulePattern(matchedAllow)}`,
      matchedRuleId: matchedAllow.id,
    };
  }

  return {
    decision: ApprovalDecision.ASK,
    reason: '自定义模式：未命中规则，默认询问确认',
  };
}
