import { Client } from 'pg';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_DIMENSIONS = 16_000;
const VECTOR_FLOAT_MAX = 3.4028234663852886e38;

export interface PostgresVectorOptions {
  connectionString: string;
  dimensions: number;
  timeoutMs?: number;
}

export class PostgresVectorConnection {
  private readonly timeoutMs: number;

  constructor(protected readonly options: PostgresVectorOptions) {
    const url = new URL(options.connectionString);
    if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
      throw new TypeError('数据库地址必须使用 PostgreSQL 协议。');
    }
    if (
      !Number.isSafeInteger(options.dimensions) ||
      options.dimensions < 1 ||
      options.dimensions > MAX_DIMENSIONS
    ) {
      throw new RangeError('向量维度必须为 1 到 16000 的整数。');
    }
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(this.timeoutMs) ||
      this.timeoutMs < 1 ||
      this.timeoutMs > 2_147_483_647
    ) {
      throw new RangeError('数据库超时必须为合法正整数毫秒数。');
    }
  }

  protected validateVector(vector: readonly number[]): void {
    if (
      vector.length !== this.options.dimensions ||
      vector.some(
        (value) =>
          !Number.isFinite(value) || Math.abs(value) > VECTOR_FLOAT_MAX,
      ) ||
      !vector.some((value) => Math.fround(value) !== 0)
    ) {
      throw new TypeError(
        '向量必须维度匹配、分量为有限 float32，且不能为零向量。',
      );
    }
  }

  protected async withClient<T>(
    signal: AbortSignal | undefined,
    operation: (client: Client) => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted();
    const client = new Client({
      connectionString: this.options.connectionString,
      connectionTimeoutMillis: this.timeoutMs,
      statement_timeout: this.timeoutMs,
      query_timeout: this.timeoutMs,
    });
    // 关闭本次专属连接会终止在途查询，未提交事务由服务器回滚。
    const cancel = () => {
      void client.end().catch(() => {});
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      signal?.throwIfAborted();
      await client.connect();
      signal?.throwIfAborted();
      return await operation(client);
    } catch (cause) {
      signal?.throwIfAborted();
      throw new Error('向量数据库操作失败，请检查连接、扩展、权限及表结构。', {
        cause,
      });
    } finally {
      signal?.removeEventListener('abort', cancel);
      await client.end();
    }
  }
}
