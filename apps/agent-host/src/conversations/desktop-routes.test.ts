import { expect, it } from 'vitest';
import { isConversationRoute } from './desktop-routes.js';
import { randomUUID } from 'node:crypto';

it('limits conversation commands to supported methods, UUID paths and known pagination keys', () => {
  const id = randomUUID();
  const path = '/conversations/' + id;
  expect(isConversationRoute('GET', path + '?before=20')).toBe(true);
  expect(isConversationRoute('GET', '/conversations?cursor=' + id)).toBe(true);
  expect(isConversationRoute('POST', path + '/turns')).toBe(true);
  expect(isConversationRoute('POST', path + '/turns/' + id + '/cancel')).toBe(
    true,
  );
  expect(isConversationRoute('POST', '/conversation-references')).toBe(true);
  for (const invalid of [
    path + '/events',
    path + '/turns',
    path + '?before=-1',
    path + '?before=1&before=2',
    path + '?auth=1',
    path + '%2Fturns',
    '/conversations/../tasks',
  ]) {
    expect(isConversationRoute('GET', invalid)).toBe(false);
  }
  expect(isConversationRoute('POST', path + '/turns?before=1')).toBe(false);
});
