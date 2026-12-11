import { expect, it, vi } from 'vitest';
import { configuredModelCatalog } from './model-catalog.js';

it('lists all installed model names and prefers the configured installed model', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      models: [
        { name: 'small:latest' },
        { model: 'embed:latest' },
        { name: 'large:latest' },
        { name: 'small:latest' },
      ],
    }),
  );
  const catalog = configuredModelCatalog(
    {
      AGENT_BASE_URL: 'http://127.0.0.1:11434',
      AGENT_MODEL: 'large',
    },
    fetcher,
  );
  await expect(catalog(AbortSignal.timeout(1000))).resolves.toEqual({
    models: ['small:latest', 'embed:latest', 'large:latest'],
    defaultModel: 'large:latest',
  });
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(
    'http://127.0.0.1:11434/api/tags',
  );
});
