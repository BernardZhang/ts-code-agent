import { expect, it } from 'vitest';
import { CONVERSATION_REPLAY_FIXTURES as fixture } from '../../../src/conversations/replay-fixtures.js';
import { reduceConversation } from './conversation-reducer.js';

it('applies only contiguous events and ignores duplicate frames', () => {
  const [one, two] = fixture.frames;
  const initial = fixture.initialSnapshot;
  expect(reduceConversation(initial, two!)).toBeNull();
  const first = reduceConversation(initial, one!)!;
  expect(reduceConversation(first, one!)).toEqual(first);
  expect(reduceConversation(first, two!)).toEqual(
    fixture.expectedFinalSnapshot,
  );
});
