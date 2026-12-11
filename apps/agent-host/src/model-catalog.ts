import { z } from 'zod';
import type { ModelCatalog } from './workspace-contract.js';

const modelName = z.string().trim().min(1).max(256);
const entryName = z
  .object({
    model: modelName.optional(),
    name: modelName.optional(),
  })
  .transform(({ model, name }) => model ?? name);
const catalogSchema = z.object({ models: z.array(entryName) });
const settingsSchema = z.object({
  model: modelName,
  baseUrl: z
    .url()
    .refine((url) => ['http:', 'https:'].includes(new URL(url).protocol)),
});

export function readOllamaSettings(env = process.env) {
  return settingsSchema.parse({
    model: env.AGENT_MODEL ?? 'qwen3:8b',
    baseUrl: env.AGENT_BASE_URL ?? 'http://127.0.0.1:11434',
  });
}

export type ReadModelCatalog = (signal: AbortSignal) => Promise<ModelCatalog>;

export function configuredModelCatalog(
  env = process.env,
  fetcher = fetch,
): ReadModelCatalog {
  return async (signal) => {
    const { model, baseUrl } = readOllamaSettings(env);
    const response = await fetcher(baseUrl.replace(/\/$/u, '') + '/api/tags', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      redirect: 'error',
    });
    if (!response.ok) {
      throw new Error('Ollama model list request failed: ' + response.status);
    }
    const entries = catalogSchema.parse(await response.json()).models;
    const models = [...new Set(entries.filter((name) => name !== undefined))];
    const candidate = models.includes(model) ? model : model + ':latest';
    return {
      models,
      defaultModel: models.includes(candidate)
        ? candidate
        : (models[0] ?? null),
    };
  };
}
