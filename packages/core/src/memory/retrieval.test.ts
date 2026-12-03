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
