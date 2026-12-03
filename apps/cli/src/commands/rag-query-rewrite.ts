import {
  EMessageRole,
  type ModelProvider,
  type ModelRequest,
} from '@ts-code-agent/core';
import { z } from 'zod';

const rewriteSchema = z
  .object({
    terms: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(80)
          .refine((term) => !term.includes('\0')),
      )
      .min(2)
      .max(5),
  })
  .strict();
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

export async function rewriteRetrievalQuery(
  question: string,
  provider: Pick<ModelProvider, 'generate'>,
  config: Pick<ModelRequest, 'model' | 'contextLength'>,
  signal: AbortSignal,
) {
  const response = await provider.generate({
    ...config,
    signal,
    think: false,
    jsonSchema: z.toJSONSchema(rewriteSchema),
    messages: [
      {
        role: EMessageRole.SYSTEM,
        content:
          '为软件项目文档检索生成 2 到 5 个适合字面匹配的搜索词或短语。优先使用文档可能出现的技术术语、CLI 参数、配置文件名和主题短语。保留主题，提炼隐含意图，跳过问句里常见的口语词。无需回答问题，不要搜索外部信息。',
      },
      { role: EMessageRole.USER, content: question },
    ],
  });
  signal.throwIfAborted();
  const value: unknown = JSON.parse(response.text);
  const { terms } = rewriteSchema.parse(value);
  const query = terms.join(' ');
  const words = [...segmenter.segment(query)]
    .filter(({ isWordLike, segment }) => isWordLike && segment.length > 1)
    .map(({ segment }) => segment);
  return { query, terms: [...new Set(words.length ? words : terms)] };
}
