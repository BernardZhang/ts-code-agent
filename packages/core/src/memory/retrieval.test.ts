import { BudgetManager, BudgetStopReason } from '../budget/manager.js';
import { expect, it, vi } from 'vitest';
import type { MemoryStore } from './store.js';
import { RetrievalMemory } from './retrieval.js';

function setup() {
  const store = {
    save: vi.fn<MemoryStore['save']>().mockResolvedValue(undefined),
    update: vi.fn<MemoryStore['update']>().mockResolvedValue(true),
    delete: vi.fn<MemoryStore['delete']>().mockResolvedValue(true),
    search: vi.fn<MemoryStore['search']>().mockResolvedValue([]),
  };
  const embed = vi
    .fn()
    .mockResolvedValue({ model: 'actual:model', embeddings: [[1, 0]] });
  return {
    memory: new RetrievalMemory(store, { embed }, 'configured:model', 'repo-a'),
    store,
    embed,
  };
}

it('保存、更新和搜索使用同一作用域及实际向量模型，删除无需向量化', async () => {
  const { memory, store, embed } = setup();
  const signal = new AbortController().signal;
  await memory.save('test-service', '需要 Redis', signal);
  await expect(
    memory.update('test-service', '改用 Valkey', signal),
  ).resolves.toBe(true);
  await expect(memory.recall('需要启动哪个服务？', signal)).resolves.toEqual(
    [],
  );
  await expect(memory.delete('test-service', signal)).resolves.toBe(true);
  expect(store.save).toHaveBeenCalledWith(
    {
      scopeId: 'repo-a',
      id: 'test-service',
      text: '需要 Redis',
      model: 'actual:model',
      embedding: [1, 0],
    },
    signal,
  );
  expect(store.update).toHaveBeenCalledWith(
    expect.objectContaining({
      scopeId: 'repo-a',
      text: '改用 Valkey',
      model: 'actual:model',
    }),
    signal,
  );
  expect(store.search).toHaveBeenCalledWith(
    expect.objectContaining({
      scopeId: 'repo-a',
      model: 'actual:model',
      signal,
    }),
  );
  expect(store.delete).toHaveBeenCalledWith(
    { scopeId: 'repo-a', id: 'test-service' },
    signal,
  );
  expect(embed).toHaveBeenCalledTimes(3);
});

it('向量化结束后已取消时不写入', async () => {
  const { memory, store, embed } = setup();
  const controller = new AbortController();
  embed.mockImplementationOnce(async () => {
    controller.abort();
    return { model: 'actual:model', embeddings: [[1, 0]] };
  });
  await expect(
    memory.save('test-service', '需要 Redis', controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(store.save).not.toHaveBeenCalled();
});

it('rejects before embedding and before subsequent stores when actual usage exceeds the budget', async () => {
  const { memory, store, embed } = setup();
  const signal = new AbortController().signal;
  const denied = new BudgetManager({ maxSteps: 2, maxTokens: 0 });
  await expect(memory.recall('a', signal, denied)).rejects.toMatchObject({
    code: BudgetStopReason.TOKENS,
  });
  expect(embed).not.toHaveBeenCalled();
  const ledger = new BudgetManager({
    maxSteps: 3,
    maxTokens: 4,
    maxCostMicros: 8,
    priceMicrosPerToken: { input: 2, output: 9 },
  });
  embed.mockResolvedValueOnce({
    model: 'actual:model',
    embeddings: [[1, 0]],
    inputTokens: 3,
  });
  await memory.recall('a', signal, ledger);
  expect(ledger.snapshot).toMatchObject({ steps: 1, tokens: 3, costMicros: 6 });
  embed.mockResolvedValueOnce({
    model: 'actual:model',
    embeddings: [[1, 0]],
    inputTokens: 2,
  });
  await expect(memory.save('id', 'a', signal, ledger)).rejects.toMatchObject({
    code: BudgetStopReason.TOKENS,
  });
  expect(store.save).not.toHaveBeenCalled();
  expect(ledger.snapshot).toMatchObject({
    steps: 2,
    tokens: 5,
    costMicros: 10,
  });
});

it('fails closed when embedding usage is unavailable', async () => {
  const { memory, store } = setup();
  const ledger = new BudgetManager({ maxSteps: 2, maxTokens: 10 });
  await expect(
    memory.update('id', 'a', new AbortController().signal, ledger),
  ).rejects.toMatchObject({ code: BudgetStopReason.UNKNOWN_USAGE });
  expect(store.update).not.toHaveBeenCalled();
  expect(ledger.snapshot.tokens).toBeUndefined();
});
