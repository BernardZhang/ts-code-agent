import { expect, it } from 'vitest';
import { CandidateCommandKind, HostErrorCode } from '../../src/ui-contract.js';
import {
  createConversationStore,
  selectScopeConversation,
} from './conversation-store.js';
import { createModelPreferenceStore } from './model-preference-store.js';
import {
  createNavigationStore,
  ScopeKind,
  scopeKey,
} from './navigation-store.js';

it('keeps parallel A/B drafts isolated and does not steal focus when background draft promotes', () => {
  const nav = createNavigationStore('draft-a');
  const conv = createConversationStore();

  const locA = nav.getState().openDraft('proj-a', 'draft-a');
  const scopeA = scopeKey(locA);
  conv.getState().editInput(scopeA, 'Fix project A');
  expect(
    conv
      .getState()
      .beginSend(scopeA, 'req-a1', 'Fix project A', 'qwen3:8b', 100),
  ).toBe(true);
  // Second concurrent send on same scope is rejected while active.
  expect(
    conv.getState().beginSend(scopeA, 'req-a2', 'Duplicate', 'qwen3:8b', 101),
  ).toBe(false);

  // Switch to project B draft.
  const locB = nav.getState().openDraft('proj-b');
  const scopeB = scopeKey(locB);
  conv.getState().editInput(scopeB, 'Fix project B');
  expect(
    conv
      .getState()
      .beginSend(scopeB, 'req-b1', 'Fix project B', 'qwen3:8b', 200),
  ).toBe(true);

  // Project A finishes while user is still on project B.
  conv.getState().completeSend(scopeA, 'req-a1', {
    kind: CandidateCommandKind.CANDIDATE,
    taskId: 'task-a',
  });
  expect(nav.getState().promoteDraft('draft-a', 'task-a', 'proj-a')).toBe(
    false,
  );
  expect(nav.getState().location).toEqual(locB);
  expect(nav.getState().drafts.map((d) => d.id)).not.toContain('draft-a');

  // Project B completes while focused -> promotes to persistent task.
  conv.getState().completeSend(scopeB, 'req-b1', {
    kind: CandidateCommandKind.CANDIDATE,
    taskId: 'task-b',
  });
  expect(
    nav
      .getState()
      .promoteDraft(
        locB.kind === ScopeKind.DRAFT ? locB.draftId : '',
        'task-b',
        'proj-b',
      ),
  ).toBe(true);
  expect(nav.getState().location).toEqual({
    kind: ScopeKind.TASK,
    projectId: 'proj-b',
    taskId: 'task-b',
  });
});

it('ignores late failures from stale requestIds and preserves input on failure or cancel', () => {
  const conv = createConversationStore();
  const scope = 'draft:draft-1';

  expect(
    conv.getState().beginSend(scope, 'req-1', 'First attempt', 'm1', 10),
  ).toBe(true);
  // User cancels req-1 -> input restored and scope unlocked.
  conv.getState().settleSend(scope, 'req-1');
  expect(selectScopeConversation(conv.getState(), scope).input).toBe(
    'First attempt',
  );
  expect(
    selectScopeConversation(conv.getState(), scope).activeRequestId,
  ).toBeNull();

  // User edits and submits req-2.
  conv.getState().editInput(scope, 'Second attempt');
  expect(
    conv.getState().beginSend(scope, 'req-2', 'Second attempt', 'm2', 20),
  ).toBe(true);

  // Late failure from req-1 must NOT disturb req-2.
  conv.getState().failSend(scope, 'req-1', {
    code: HostErrorCode.CANDIDATE_MODEL_NETWORK,
    detail: 'stale failure',
  });
  expect(selectScopeConversation(conv.getState(), scope).activeRequestId).toBe(
    'req-2',
  );
  expect(selectScopeConversation(conv.getState(), scope).error).toBeNull();

  // Failure on req-2 preserves editable text and stores error.
  conv.getState().failSend(scope, 'req-2', {
    code: HostErrorCode.CANDIDATE_MODEL_TIMEOUT,
    detail: 'timeout',
    inputTokens: [42],
  });
  const afterFail = selectScopeConversation(conv.getState(), scope);
  expect(afterFail.input).toBe('Second attempt');
  expect(afterFail.activeRequestId).toBeNull();
  expect(afterFail.error?.code).toBe(HostErrorCode.CANDIDATE_MODEL_TIMEOUT);
  expect(afterFail.error?.inputTokens).toEqual([42]);

  // Reply turn appends without creating a task.
  expect(
    conv.getState().beginSend(scope, 'req-3', 'Explain file', 'm2', 30),
  ).toBe(true);
  conv.getState().completeSend(scope, 'req-3', {
    kind: CandidateCommandKind.REPLY,
    reply: 'Here is the summary.',
    inputTokens: [15],
  });
  expect(selectScopeConversation(conv.getState(), scope).replies).toEqual([
    {
      prompt: 'Explain file',
      reply: 'Here is the summary.',
      inputTokens: [15],
    },
  ]);
});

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
