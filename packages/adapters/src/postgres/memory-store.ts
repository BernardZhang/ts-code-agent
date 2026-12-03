import { z } from 'zod';
import type {
  IndexedMemory,
  MemoryKey,
  MemorySearchHit,
  MemorySearchRequest,
  MemoryStore,
} from '@ts-code-agent/core';
import {
  PostgresVectorConnection,
  type PostgresVectorOptions,
} from './vector-connection.js';

export type PostgresMemoryStoreOptions = PostgresVectorOptions;

const nonBlankText = z
  .string()
  .refine((value) => value.trim().length > 0 && !value.includes('\0'));
const keySchema = z.object({ scopeId: nonBlankText, id: nonBlankText });
const hitSchema = keySchema.extend({
  text: nonBlankText,
  distance: z.number(),
});

export class PostgresMemoryStore
  extends PostgresVectorConnection
  implements MemoryStore
{
  async initialize(signal?: AbortSignal): Promise<void> {
    await this.withClient(signal, async (client) => {
      await client.query('BEGIN');
      // 与文档检索共用 schema 锁，串行初始化 vector 扩展。
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('ts-code-agent-rag-schema-v1', 0))",
      );
      await client.query('CREATE EXTENSION IF NOT EXISTS vector');
      await client.query(`CREATE TABLE IF NOT EXISTS agent_memories (
        scope_id text NOT NULL,
        id text NOT NULL,
        text text NOT NULL,
        model text NOT NULL,
        dimensions integer NOT NULL CHECK (dimensions BETWEEN 1 AND 16000),
        embedding vector NOT NULL CHECK (vector_dims(embedding) = dimensions),
        PRIMARY KEY (scope_id, id)
      )`);
      signal?.throwIfAborted();
      await client.query('COMMIT');
    });
  }

  async save(memory: IndexedMemory, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const values = this.writeParameters(memory);
    await this.withClient(signal, async (client) => {
      await client.query(
        `INSERT INTO agent_memories (scope_id, id, text, model, dimensions, embedding)
        VALUES ($1, $2, $3, $4, $5, $6::vector)
        ON CONFLICT (scope_id, id) DO NOTHING`,
        values,
      );
    });
  }

  async update(memory: IndexedMemory, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    const values = this.writeParameters(memory);
    return this.withClient(signal, async (client) => {
      const result = await client.query(
        `UPDATE agent_memories
        SET text=$3, model=$4, dimensions=$5, embedding=$6::vector
        WHERE scope_id=$1 AND id=$2`,
        values,
      );
      return result.rowCount === 1;
    });
  }

  async delete(key: MemoryKey, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    const { scopeId, id } = keySchema.parse(key);
    return this.withClient(signal, async (client) => {
      const result = await client.query(
        'DELETE FROM agent_memories WHERE scope_id=$1 AND id=$2',
        [scopeId, id],
      );
      return result.rowCount === 1;
    });
  }

  async search(
    request: MemorySearchRequest,
  ): Promise<readonly MemorySearchHit[]> {
    const { signal, scopeId, model, embedding, limit, maxDistance } = request;
    signal?.throwIfAborted();
    nonBlankText.parse(scopeId);
    nonBlankText.parse(model);
    this.validateVector(embedding);
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isFinite(maxDistance) ||
      maxDistance < 0 ||
      maxDistance > 2
    ) {
      throw new RangeError(
        'limit 必须为 1 到 100 的整数，最大余弦距离须在 0 到 2 之间。',
      );
    }

    return this.withClient(signal, async (client) => {
      // 先物化同维度候选，再计算距离，避免给其他模型的向量计算余弦距离。
      const result = await client.query(
        `WITH scoped AS MATERIALIZED (
          SELECT scope_id, id, text, embedding FROM agent_memories
          WHERE scope_id=$2 AND model=$3 AND dimensions=$4
        ), ranked AS (
          SELECT scope_id AS "scopeId", id, text, embedding <=> $1::vector AS distance
          FROM scoped
        )
        SELECT * FROM ranked WHERE distance <= $6
        ORDER BY distance, id LIMIT $5`,
        [
          JSON.stringify(embedding),
          scopeId,
          model,
          this.options.dimensions,
          limit,
          maxDistance,
        ],
      );
      signal?.throwIfAborted();
      return result.rows.map((row: unknown) => hitSchema.parse(row));
    });
  }

  private writeParameters(memory: IndexedMemory): unknown[] {
    const { scopeId, id } = keySchema.parse(memory);
    const text = nonBlankText.parse(memory.text);
    const model = nonBlankText.parse(memory.model);
    this.validateVector(memory.embedding);
    return [
      scopeId,
      id,
      text,
      model,
      this.options.dimensions,
      JSON.stringify(memory.embedding),
    ];
  }
}
