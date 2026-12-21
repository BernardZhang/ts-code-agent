import { expect, it } from 'vitest';

import { BudgetManager, BudgetStopReason } from './manager.js';

it('admits an exact estimate and accounts for reported overshoot', () => {
  const budget = new BudgetManager({ maxSteps: 2, maxTokens: 10 });
  expect(budget.admit({ input: 8, output: 2 })).toBeUndefined();
  budget.settle({ inputTokens: 8, outputTokens: 3 });
  expect(budget.snapshot.tokens).toBe(11);
  expect(budget.admit({ input: 0, output: 0 })).toBe(BudgetStopReason.TOKENS);
});

it('uses explicit prices and stops on unknown usage', () => {
  const budget = new BudgetManager({
    maxSteps: 2,
    maxCostMicros: 10,
    priceMicrosPerToken: { input: 1, output: 2 },
  });
  expect(budget.admit({ input: 9, output: 1 })).toBe(BudgetStopReason.COST);
  expect(budget.admit({ input: 8, output: 1 })).toBeUndefined();
  budget.settle({ inputTokens: 8 });
  expect(budget.admit({ input: 0, output: 0 })).toBe(
    BudgetStopReason.UNKNOWN_USAGE,
  );
});

it('checks the step count and elapsed deadline', () => {
  let now = 0;
  const estimate = { input: 0, output: 0 };
  const steps = new BudgetManager({ maxSteps: 1 });
  const time = new BudgetManager({ maxSteps: 1, maxElapsedMs: 10 }, () => now);
  expect(steps.admit(estimate)).toBeUndefined();
  steps.settle({ inputTokens: 0, outputTokens: 0 });
  expect(steps.admit(estimate)).toBe(BudgetStopReason.STEPS);
  now = 10;
  expect(time.admit(estimate)).toBe(BudgetStopReason.TIME);
});
