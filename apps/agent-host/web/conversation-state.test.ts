import { expect, it } from 'vitest';
import { showWelcome } from './conversation-state.js';

it('keeps the task conversation visible after the first candidate request fails', () => {
  expect(
    showWelcome({
      selection: '',
      sending: false,
      replyCount: 0,
      failedSend: 'Update the timeout',
    }),
  ).toBe(false);
});
