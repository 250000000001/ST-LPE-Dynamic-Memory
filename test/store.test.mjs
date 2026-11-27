import test from 'node:test';
import assert from 'node:assert/strict';

import { createEntry } from '../src/entries.js';
import {
    branchKeyFor,
    captureCheckpoint,
    createEmptyState,
    messageKey,
    normalizeState,
    rollbackToCheckpoint,
    serializeState,
} from '../src/store.js';

const idFactory = (() => { let i = 0; return () => `dm_${++i}`; })();

test('branch keys and message keys are stable and simple', () => {
    assert.equal(branchKeyFor({ chatId: 'c1', branchId: 'b2', characterId: 4 }), 'c1::b2::4');
    assert.equal(branchKeyFor({ chatId: 'c1' }), 'c1');
    assert.equal(messageKey({ send_date: '123' }, 0), '123');
    assert.equal(messageKey({ is_user: false, content: 'hello' }, 2), 'assistant:2:hello');
    assert.equal(messageKey({ role: 'user', content: 'hi' }, 3), 'user:3:hi');
});

test('state normalization enforces branch isolation and clamps stored entries', () => {
    const entry = createEntry({ title: 'A', summary: 'B' }, { idFactory });
    const raw = {
        version: 1,
        branchKey: 'chat-a::branch-1',
        entries: [entry],
        lastTurn: 3,
    };
    const sameBranch = normalizeState(raw, { branchKey: 'chat-a::branch-1', currentTurn: 3 });
    assert.equal(sameBranch.entries.length, 1);
    assert.equal(sameBranch.lastTurn, 3);

    const otherBranch = normalizeState(raw, { branchKey: 'chat-a::branch-2', currentTurn: 4 });
    assert.equal(otherBranch.entries.length, 0);
    assert.equal(otherBranch.branchKey, 'chat-a::branch-2');

    const tooMany = normalizeState({
        entries: Array.from({ length: 5 }, (_, index) => createEntry({ title: `T${index}`, summary: 'S' }, { idFactory })),
    }, { currentTurn: 0, maxStoredEntries: 2 });
    assert.equal(tooMany.entries.length, 2);
});

test('checkpoints restore entries after swipe/edit/delete style rollbacks', () => {
    let state = createEmptyState({ branchKey: 'c1', currentTurn: 0 });
    state.entries = [createEntry({ title: 'Original', summary: 'Original lore' }, { idFactory })];

    state = captureCheckpoint(state, { key: 'm1', turn: 1, limit: 10 });
    state.entries.push(createEntry({ title: 'Added', summary: 'Later lore' }, { idFactory }));
    state.lastTurn = 2;

    const exact = rollbackToCheckpoint(state, { key: 'm1', turn: 2 });
    assert.equal(exact.rolledBack, true);
    assert.deepEqual(exact.state.entries.map((entry) => entry.title), ['Original']);
    assert.equal(exact.state.lastTurn, 1);

    state = captureCheckpoint(state, { key: 'm2', turn: 2, limit: 10 });
    state.entries.push(createEntry({ title: 'Second', summary: 'More lore' }, { idFactory }));
    const byTurn = rollbackToCheckpoint(state, { key: 'missing', turn: 1 });
    assert.equal(byTurn.rolledBack, true);
    assert.deepEqual(byTurn.state.entries.map((entry) => entry.title), ['Original']);

    const byFallbackKey = rollbackToCheckpoint(state, { key: '', fallbackKey: 'm1', turn: 2 });
    assert.equal(byFallbackKey.rolledBack, true);
    assert.deepEqual(byFallbackKey.state.entries.map((entry) => entry.title), ['Original', 'Added']);

    const earlierThanFirst = rollbackToCheckpoint(state, { key: 'missing', turn: 0 });
    assert.equal(earlierThanFirst.rolledBack, true);
    assert.equal(earlierThanFirst.state.lastTurn, 0);

    const none = rollbackToCheckpoint(createEmptyState(), { key: 'x', turn: 2 });
    assert.equal(none.rolledBack, false);
});

test('serializeState returns a detached snapshot', () => {
    const state = createEmptyState({ branchKey: 'c1', currentTurn: 2 });
    state.entries = [createEntry({ title: 'Detached', summary: 'Body' }, { idFactory })];
    const snapshot = serializeState(state);
    snapshot.entries[0].title = 'Changed';
    assert.equal(state.entries[0].title, 'Detached');
    assert.equal(snapshot.branchKey, 'c1');
});
