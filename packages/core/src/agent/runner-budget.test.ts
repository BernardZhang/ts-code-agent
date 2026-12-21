import { expect, it, vi } from 'vitest';
import { BudgetManager, BudgetStopReason } from '../budget/manager.js';
import { EMessageRole, type ModelMessage } from '../model/messages.js';
import type { ModelProvider } from '../model/provider.js';
import { ToolExecutor } from '../tools/executor.js';
import { ToolRegistry } from '../tools/registry.js';
import { AgentRunner, EAgentEventType, EAgentRunFailure } from './runner.js';

const messages: ModelMessage[] = [{ role: EMessageRole.USER, content: 'test' }];
const request = { model: 'fake', messages };
const estimate = () => ({ input: 1, output: 1 });

function createRunner(generate: ModelProvider['generate']) {
  const executor = new ToolExecutor(new ToolRegistry());
  const execute = vi.spyOn(executor, 'execute');
  const runner = new AgentRunner(
    {
      capabilities: { structuredOutput: false },
      generate,
      stream() {
        throw new Error('Streaming is unused');
      },
    },
    executor,
  );
  return { runner, execute };
}

it('rejects unaffordable input before invoking the provider', async () => {
  const generate = vi.fn<ModelProvider['generate']>();
  const { runner } = createRunner(generate);
  await expect(
    runner.run({
      request,
      maxSteps: 3,
      budget: { maxTokens: 1, estimate },
    }),
  ).rejects.toMatchObject({ code: BudgetStopReason.TOKENS });
  expect(generate).not.toHaveBeenCalled();
});

it('settles actual usage and prevents tool execution after overshoot', async () => {
  const generate = vi.fn<ModelProvider['generate']>().mockResolvedValue({
    text: '',
    toolCalls: [{ name: 'test', arguments: {} }],
    usage: { inputTokens: 1, outputTokens: 2 },
  });
  const { runner, execute } = createRunner(generate);
  const onEvent = vi.fn();
  await expect(
    runner.run({
      request,
      maxSteps: 3,
      budget: { maxTokens: 2, estimate },
      onEvent,
    }),
  ).rejects.toMatchObject({ code: BudgetStopReason.TOKENS });
  expect(generate).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
  expect(onEvent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: EAgentEventType.RUN_FINISHED,
      status: EAgentRunFailure.FAILED,
      steps: 1,
      errorCode: BudgetStopReason.TOKENS,
    }),
  );
});

it('aborts a provider waiting for the run deadline', async () => {
  const generate = vi.fn<ModelProvider['generate']>(
    ({ signal }) =>
      new Promise((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      }),
  );
  const { runner } = createRunner(generate);
  await expect(
    runner.run({
      request,
      maxSteps: 3,
      budget: { maxElapsedMs: 50, estimate },
    }),
  ).rejects.toMatchObject({ code: BudgetStopReason.TIME });
  expect(generate).toHaveBeenCalledTimes(1);
});

it('includes already settled plan generation in the execution budget', async () => {
  const ledger = new BudgetManager({ maxSteps: 3, maxTokens: 3 });
  expect(ledger.admit(estimate())).toBeUndefined();
  ledger.settle({ inputTokens: 1, outputTokens: 1 });

  const generate = vi.fn<ModelProvider['generate']>();
  const { runner } = createRunner(generate);
  await expect(
    runner.run({
      request,
      maxSteps: 3,
      budgetLedger: ledger,
      budget: { maxTokens: 3, estimate },
    }),
  ).rejects.toMatchObject({ code: BudgetStopReason.TOKENS });
  expect(generate).not.toHaveBeenCalled();
  expect(ledger.snapshot).toMatchObject({ steps: 1, tokens: 2 });
});

it('runs the current tool batch at exact token limit and blocks the next model request', async () => {
  const generate = vi.fn<ModelProvider['generate']>().mockResolvedValueOnce({
    text: '',
    toolCalls: [{ name: 'fixture', arguments: {} }],
    usage: { inputTokens: 1, outputTokens: 1 },
  });
  const { runner, execute } = createRunner(generate);
  execute.mockResolvedValueOnce({ success: true, output: 'fixture result' });
  const onEvent = vi.fn();
  await expect(
    runner.run({
      request,
      maxSteps: 3,
      budget: { maxTokens: 2, estimate },
      onEvent,
    }),
  ).rejects.toMatchObject({ code: BudgetStopReason.TOKENS });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(onEvent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: EAgentEventType.RUN_FINISHED,
      steps: 1,
      errorCode: BudgetStopReason.TOKENS,
    }),
  );
});
