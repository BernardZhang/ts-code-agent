import { expect, it, vi } from 'vitest';
import { rewriteRetrievalQuery } from './rag-query-rewrite.js';

const config = { model: 'test', contextLength: 8192 };
const signal = new AbortController().signal;

it('将改写后的主题短语用于语义检索和词项检索', async () => {
  const generate = vi.fn().mockResolvedValue({
    text: '{"terms":["模型切换优先级","模型参数覆盖规则"]}',
  });
  await expect(
    rewriteRetrievalQuery(
      '临时换模型，最终听谁的？',
      { generate },
      config,
      signal,
    ),
  ).resolves.toMatchObject({
    query: '模型切换优先级 模型参数覆盖规则',
    terms: expect.arrayContaining(['模型', '覆盖']),
  });
  expect(generate.mock.calls[0]?.[0]).toMatchObject({ think: false, signal });
});

it('拒绝无法校验的改写结果', async () => {
  const generate = vi.fn().mockResolvedValue({ text: '{"terms":["  "]}' });
  await expect(
    rewriteRetrievalQuery('测试', { generate }, config, signal),
  ).rejects.toThrow();
});
