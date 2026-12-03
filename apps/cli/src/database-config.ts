import { ModelError, ModelErrorCode } from '@ts-code-agent/core';
import { z } from 'zod';

const connectionSchema = z.url().pipe(
  z.string().refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === 'postgres:' || protocol === 'postgresql:';
  }),
);

export function readDatabaseUrl(): string {
  const connection = connectionSchema.safeParse(process.env.AGENT_DATABASE_URL);
  if (!connection.success) {
    // 不输出连接串，避免将其中的数据库密码写入终端日志。
    throw new ModelError(
      ModelErrorCode.VALIDATION,
      '请设置 AGENT_DATABASE_URL 为有效的 PostgreSQL 连接串，例如 postgresql://用户:密码@127.0.0.1:15432/agent_rag。',
    );
  }
  return connection.data;
}
