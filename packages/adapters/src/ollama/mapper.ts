import { ModelErrorCode } from '@ts-code-agent/core';
import { ModelError, type ModelUsage } from '@ts-code-agent/core';
import { z } from 'zod';

const toolArgumentsSchema = z
  .union([z.record(z.string(), z.unknown()), z.string()])
  .transform((value, ctx): Record<string, unknown> => {
    if (typeof value !== 'string') {
      return value;
    }
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Fall through to Zod issue.
    }
    ctx.addIssue({
      code: 'custom',
      message: 'Tool arguments string must be a valid JSON object.',
    });
    return z.NEVER;
  });

const responseSchema = z.object({
  done: z.boolean(),
  message: z.object({
    role: z.literal('assistant'),
    content: z
      .string()
      .nullish()
      .transform((value) => value ?? ''),
    tool_calls: z
      .array(
        z.object({
          function: z.object({
            name: z.string().min(1),
            arguments: toolArgumentsSchema,
          }),
        }),
      )
      .nullish()
      .transform((value) => value ?? undefined),
  }),
  done_reason: z.string().optional(),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});

export function mapResponse(raw: unknown) {
  const serviceError = z.object({ error: z.string() }).safeParse(raw);
  if (serviceError.success) {
    throw new ModelError(
      ModelErrorCode.PROTOCOL,
      `Ollama: ${serviceError.data.error}`,
    );
  }
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? issue.path.join('.') : 'root';
    throw new ModelError(
      ModelErrorCode.PROTOCOL,
      `Ollama 响应格式不合法（${path}: ${issue?.message ?? 'invalid'}）。`,
      {
        cause: parsed.error,
      },
    );
  }
  const data = parsed.data;
  const usage: ModelUsage = {};
  if (data.prompt_eval_count !== undefined) {
    usage.inputTokens = data.prompt_eval_count;
  }
  if (data.eval_count !== undefined) {
    usage.outputTokens = data.eval_count;
  }
  return {
    text: data.message.content,
    done: data.done,
    usage,
    finishReason: data.done_reason,
    toolCalls: data.message.tool_calls?.map((tool) => ({
      name: tool.function.name,
      arguments: tool.function.arguments,
    })),
  };
}
