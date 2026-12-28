import { describe, expect, it } from 'vitest';
import {
  ApprovalDecision,
  ApprovalMode,
  ApprovalRuleKind,
  ValidationChannel,
  type ApprovalRule,
  type DirectChallenge,
} from '../../../src/ui-contract.js';
import {
  APPROVAL_POLICY_STORAGE_KEY,
  createApprovalPolicyStore,
} from '../../stores/approval-policy-store.js';
import {
  evaluateApprovalPolicy,
  parseCommandPrefixInput,
} from './approval-policy.js';

function makeChallenge(
  argv: string[],
  channel: ValidationChannel = ValidationChannel.LOCAL_SANDBOX,
): DirectChallenge {
  return {
    challengeId: 'challenge-1',
    channel,
    argv,
    cwd: '/work/demo',
    policyId: 'policy-1',
  };
}

describe('evaluateApprovalPolicy', () => {
  it('always asks in MANUAL mode regardless of rules', () => {
    const allowAll: ApprovalRule[] = [
      {
        id: 'allow-test',
        kind: ApprovalRuleKind.COMMAND_PREFIX,
        pattern: ['pnpm', 'test'],
        decision: ApprovalDecision.ALLOW,
      },
    ];
    const result = evaluateApprovalPolicy(
      ApprovalMode.MANUAL,
      allowAll,
      makeChallenge(['pnpm', 'test']),
    );
    expect(result.decision).toBe(ApprovalDecision.ASK);
  });

  it('allows conservative safe prefixes in AUTO mode and asks for unknown commands', () => {
    expect(
      evaluateApprovalPolicy(
        ApprovalMode.AUTO,
        [],
        makeChallenge(['pnpm', 'test', '--run']),
      ).decision,
    ).toBe(ApprovalDecision.ALLOW);

    expect(
      evaluateApprovalPolicy(
        ApprovalMode.AUTO,
        [],
        makeChallenge(['git', 'status']),
      ).decision,
    ).toBe(ApprovalDecision.ALLOW);

    expect(
      evaluateApprovalPolicy(
        ApprovalMode.AUTO,
        [],
        makeChallenge(['rm', '-rf', 'dist']),
      ).decision,
    ).toBe(ApprovalDecision.ASK);

    expect(
      evaluateApprovalPolicy(
        ApprovalMode.AUTO,
        [],
        makeChallenge(['node', 'scripts/deploy.mjs']),
      ).decision,
    ).toBe(ApprovalDecision.ASK);
  });

  it('allows commands in FULL_ACCESS mode', () => {
    const result = evaluateApprovalPolicy(
      ApprovalMode.FULL_ACCESS,
      [],
      makeChallenge(['node', 'scripts/migrate.mjs']),
    );
    expect(result.decision).toBe(ApprovalDecision.ALLOW);
  });

  it('enforces deny > ask > allow priority and defaults to ask in CUSTOM mode', () => {
    const rules: ApprovalRule[] = [
      {
        id: 'allow-pnpm',
        kind: ApprovalRuleKind.COMMAND_PREFIX,
        pattern: ['pnpm'],
        decision: ApprovalDecision.ALLOW,
      },
      {
        id: 'ask-pnpm-publish',
        kind: ApprovalRuleKind.COMMAND_PREFIX,
        pattern: ['pnpm', 'publish'],
        decision: ApprovalDecision.ASK,
      },
      {
        id: 'deny-docker',
        kind: ApprovalRuleKind.CHANNEL,
        pattern: ValidationChannel.DOCKER,
        decision: ApprovalDecision.DENY,
        note: '禁止 Docker 通道',
      },
    ];

    expect(
      evaluateApprovalPolicy(
        ApprovalMode.CUSTOM,
        rules,
        makeChallenge(['pnpm', 'build'], ValidationChannel.LOCAL_SANDBOX),
      ),
    ).toMatchObject({
      decision: ApprovalDecision.ALLOW,
      matchedRuleId: 'allow-pnpm',
    });

    expect(
      evaluateApprovalPolicy(
        ApprovalMode.CUSTOM,
        rules,
        makeChallenge(['pnpm', 'publish'], ValidationChannel.LOCAL_SANDBOX),
      ),
    ).toMatchObject({
      decision: ApprovalDecision.ASK,
      matchedRuleId: 'ask-pnpm-publish',
    });

    expect(
      evaluateApprovalPolicy(
        ApprovalMode.CUSTOM,
        rules,
        makeChallenge(['pnpm', 'test'], ValidationChannel.DOCKER),
      ),
    ).toMatchObject({
      decision: ApprovalDecision.DENY,
      matchedRuleId: 'deny-docker',
      reason: '禁止 Docker 通道',
    });

    expect(
      evaluateApprovalPolicy(
        ApprovalMode.CUSTOM,
        rules,
        makeChallenge(['python3', 'main.py'], ValidationChannel.LOCAL_SANDBOX),
      ).decision,
    ).toBe(ApprovalDecision.ASK);
  });

  it('parses custom command prefix inputs safely', () => {
    expect(parseCommandPrefixInput('  pnpm   typecheck  ')).toEqual([
      'pnpm',
      'typecheck',
    ]);
    expect(parseCommandPrefixInput('   ')).toBeNull();
    expect(parseCommandPrefixInput('a b c d e f g h i')).toBeNull();
    expect(parseCommandPrefixInput('bad\0arg')).toBeNull();
  });
});

describe('createApprovalPolicyStore', () => {
  it('persists mode and rules to storage and recovers cleanly from corrupted data', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };

    const store = createApprovalPolicyStore({ storage });
    expect(store.getState().mode).toBe(ApprovalMode.MANUAL);

    store.getState().setMode(ApprovalMode.CUSTOM);
    store.getState().addRule({
      id: 'custom-1',
      kind: ApprovalRuleKind.COMMAND_PREFIX,
      pattern: ['pnpm', 'build'],
      decision: ApprovalDecision.ALLOW,
    });

    const reloaded = createApprovalPolicyStore({ storage });
    expect(reloaded.getState().mode).toBe(ApprovalMode.CUSTOM);
    expect(
      reloaded.getState().rules.some((rule) => rule.id === 'custom-1'),
    ).toBe(true);

    map.set(APPROVAL_POLICY_STORAGE_KEY, '{not-valid-json');
    const recovered = createApprovalPolicyStore({ storage });
    expect(recovered.getState().mode).toBe(ApprovalMode.MANUAL);
  });
});
