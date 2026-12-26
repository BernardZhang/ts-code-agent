import { expect, it } from 'vitest';
import { createModelPreferenceStore } from './model-preference-store.js';

it('keeps valid selected model and falls back cleanly when catalog removes it', () => {
  const models = createModelPreferenceStore();
  expect(
    models.getState().reconcileWithCatalog({
      models: ['m1', 'm2'],
      defaultModel: 'm1',
    }),
  ).toBe('m1');

  models.getState().selectModel('m2');
  expect(
    models.getState().reconcileWithCatalog({
      models: ['m1', 'm2'],
      defaultModel: 'm1',
    }),
  ).toBe('m2');

  // m2 removed -> falls back to defaultModel m1.
  expect(
    models.getState().reconcileWithCatalog({
      models: ['m1', 'm3'],
      defaultModel: 'm1',
    }),
  ).toBe('m1');

  // Empty catalog -> null.
  expect(
    models.getState().reconcileWithCatalog({
      models: [],
      defaultModel: null,
    }),
  ).toBeNull();
});
