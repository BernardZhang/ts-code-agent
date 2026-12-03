import { afterEach, expect, it, vi } from 'vitest';
import { PostgresMemoryStore } from './memory-store.js';

const { connect, query, end } = vi.hoisted(() => ({
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
}));
vi.mock('pg', () => ({
  Client: class {
    connect = connect;
    query = query;
    end = end;
  },
}));
afterEach(() => vi.resetAllMocks());

const store = () =>
  new PostgresMemoryStore({
    connectionString: 'postgresql://localhost/test',
    dimensions: 2,
  });
const memory = {
  scopeId: 'repo-a',
  id: 'testing',
  text: '集成测试需要 Redis',
  model: 'test:v1',
  embedding: [1, 0],
};

it('保存可按同一作用域和 ID 重试', async () => {
  await store().save(memory);
  expect(query).toHaveBeenCalledWith(
    expect.stringContaining('ON CONFLICT (scope_id, id) DO NOTHING'),
    ['repo-a', 'testing', memory.text, memory.model, 2, '[1,0]'],
  );
});

it('更新原子替换文本和向量，更新和删除均限定作用域与 ID', async () => {
  query
    .mockResolvedValueOnce({ rowCount: 1 })
    .mockResolvedValueOnce({ rowCount: 0 });
  await expect(
    store().update({ ...memory, text: '改用 Valkey', embedding: [0, 1] }),
  ).resolves.toBe(true);
  await expect(
    store().delete({ scopeId: 'repo-b', id: memory.id }),
  ).resolves.toBe(false);
  expect(query).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining('WHERE scope_id=$1 AND id=$2'),
    ['repo-a', 'testing', '改用 Valkey', memory.model, 2, '[0,1]'],
  );
  expect(query).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining('WHERE scope_id=$1 AND id=$2'),
    ['repo-b', 'testing'],
  );
});

it('按作用域和模型查询并允许无匹配', async () => {
  query.mockResolvedValue({ rows: [] });
  await expect(
    store().search({
      scopeId: memory.scopeId,
      model: memory.model,
      embedding: memory.embedding,
      limit: 3,
      maxDistance: 0.25,
    }),
  ).resolves.toEqual([]);
  const [sql, parameters] = query.mock.calls[0]!;
  expect(sql).toContain('WHERE scope_id=$2 AND model=$3 AND dimensions=$4');
  expect(sql).toContain('distance <= $6');
  expect(parameters).toEqual(['[1,0]', 'repo-a', memory.model, 2, 3, 0.25]);
});

it('拒绝空作用域、零向量和已取消写入', async () => {
  await expect(store().save({ ...memory, scopeId: ' ' })).rejects.toThrow();
  await expect(
    store().update({ ...memory, embedding: [0, 0] }),
  ).rejects.toThrow();
  const reason = new Error('cancelled');
  await expect(store().save(memory, AbortSignal.abort(reason))).rejects.toBe(
    reason,
  );
  expect(connect).not.toHaveBeenCalled();
});
