import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresMemoryStore } from './memory-store.js';

const connectionString = process.env.AGENT_TEST_DATABASE_URL;
describe.skipIf(!connectionString)('MemoryStore 真实 pgvector 数据库', () => {
  const options = {
    connectionString: connectionString ?? 'postgresql://localhost/unused',
    dimensions: 2,
  };
  const writer = new PostgresMemoryStore(options);
  const reader = new PostgresMemoryStore(options);
  const scopeId = randomUUID();
  const otherScope = randomUUID();
  const memory = {
    scopeId,
    id: 'test-service',
    text: '集成测试需要 Redis',
    model: 'test:v1',
    embedding: [1, 0],
  };
  const request = {
    scopeId,
    model: memory.model,
    embedding: memory.embedding,
    limit: 3,
    maxDistance: 0.25,
  };

  beforeAll(async () => {
    await Promise.all([writer.initialize(), reader.initialize()]);
  });

  afterAll(async () => {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      await client.query(
        'DELETE FROM agent_memories WHERE scope_id IN ($1, $2)',
        [scopeId, otherScope],
      );
    } finally {
      await client.end();
    }
  });

  it('跨实例检索，隔离其他作用域，更新向量并删除', async () => {
    await writer.save(memory);
    await writer.save({ ...memory, text: '重复保存' });
    await writer.save({
      ...memory,
      scopeId: otherScope,
      text: '使用 PostgreSQL',
    });
    await expect(reader.search(request)).resolves.toEqual([
      { scopeId, id: memory.id, text: memory.text, distance: 0 },
    ]);
    await expect(
      reader.search({ ...request, model: 'other' }),
    ).resolves.toEqual([]);
    await expect(
      reader.update({ ...memory, scopeId: 'missing-' + scopeId }),
    ).resolves.toBe(false);
    await expect(reader.delete({ scopeId, id: 'unknown' })).resolves.toBe(
      false,
    );
    await expect(
      reader.update({ ...memory, text: '改用 Valkey', embedding: [0, 1] }),
    ).resolves.toBe(true);
    await expect(writer.search(request)).resolves.toEqual([]);
    await expect(
      writer.search({ ...request, embedding: [0, 1] }),
    ).resolves.toEqual([
      { scopeId, id: memory.id, text: '改用 Valkey', distance: 0 },
    ]);
    await expect(reader.delete(memory)).resolves.toBe(true);
    await expect(
      reader.search({ ...request, embedding: [0, 1] }),
    ).resolves.toEqual([]);
    await expect(
      reader.search({ ...request, scopeId: otherScope }),
    ).resolves.toEqual([
      {
        scopeId: otherScope,
        id: memory.id,
        text: '使用 PostgreSQL',
        distance: 0,
      },
    ]);
  });
});
