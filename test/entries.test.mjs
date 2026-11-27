import test from 'node:test';
import assert from 'node:assert/strict';

import {
    CATEGORIES,
    archiveEntry,
    createEntry,
    isPlayerPersonaName,
    normalizeEntry,
    pinEntry,
    restoreEntry,
    unpinEntry,
    updateEntry,
} from '../src/entries.js';

const idFactory = () => 'dm_test';

test('createEntry validates and normalizes the dynamic lore schema', () => {
    const entry = createEntry({
        title: 'Northgate Rumor',
        summary: 'Smugglers have been bribing the north gate watch.',
        keywords: 'Northgate, smugglers',
        tags: 'Harbor, RUMOR',
        category: 'rumor',
    }, { currentTurn: 3, branchKey: 'chat-1', idFactory });
    assert.equal(entry.id, 'dm_test');
    assert.equal(entry.title, 'Northgate Rumor');
    assert.equal(entry.category, 'rumor');
    assert.deepEqual(entry.keywords, ['Northgate', 'smugglers']);
    assert.deepEqual(entry.tags, ['harbor', 'rumor']);
    assert.equal(entry.state, 'active');
    assert.equal(entry.salience, 1);
    assert.equal(entry.branchKey, 'chat-1');
    assert.equal(entry.createdAtTurn, 3);
    assert.ok(CATEGORIES.includes(entry.category));

    assert.throws(() => createEntry({ summary: 'missing title' }), /title/i);
    assert.throws(() => createEntry({ title: 'missing summary' }), /summary/i);
});

test('entry lifecycle supports pin, unpin, archive, restore, and update', () => {
    let entry = createEntry({ title: 'Old News', summary: 'The bridge reopened.', salience: 0.1 }, { idFactory });
    assert.equal(entry.state, 'dormant');
    entry = pinEntry(entry);
    assert.equal(entry.pinned, true);
    assert.equal(entry.state, 'pinned');
    assert.ok(entry.salience >= 0.8);
    entry = unpinEntry(entry, { activeThreshold: 0.5, dormantThreshold: 0.25, archiveThreshold: 0.08 });
    assert.equal(entry.pinned, false);
    assert.notEqual(entry.state, 'pinned');
    entry = archiveEntry(entry);
    assert.equal(entry.state, 'archived');
    assert.equal(entry.salience, 0);
    entry = restoreEntry(entry, { activeThreshold: 0.5, dormantThreshold: 0.25, archiveThreshold: 0.08 });
    assert.equal(entry.state, 'active');
    assert.ok(entry.salience > 0.5);
    entry = updateEntry(entry, { title: 'Updated News', keywords: 'bridge, river' }, { currentTurn: 7 });
    assert.equal(entry.title, 'Updated News');
    assert.deepEqual(entry.keywords, ['bridge', 'river']);
    assert.equal(entry.updatedAtTurn, 7);
});

test('normalizeEntry rejects malformed records and persona matching helpers are strict', () => {
    assert.equal(normalizeEntry({ summary: 'no title' }), null);
    assert.equal(normalizeEntry({ title: 'No summary' }), null);
    const entry = normalizeEntry({ id: 'x', title: 'X', summary: 'Y', state: 'weird', salience: 9 }, { idFactory });
    assert.equal(entry.state, 'active');
    assert.equal(entry.salience, 1);

    assert.equal(isPlayerPersonaName('{{user}}', 'Isolde'), true);
    assert.equal(isPlayerPersonaName('Isolde', 'Isolde'), true);
    assert.equal(isPlayerPersonaName('[Isolde]', 'Isolde'), true);
    assert.equal(isPlayerPersonaName('Isolde (you)', 'Isolde'), true);
    assert.equal(isPlayerPersonaName("Isolde's", 'Isolde'), true);
    assert.equal(isPlayerPersonaName('Isolde’s', 'Isolde'), true);
    assert.equal(isPlayerPersonaName('Guard', 'Isolde'), false);
});

test('restoreEntry and applyLifecycle clear stale pinned flags when entries decay or restore', () => {
    let entry = createEntry({ title: 'Stale Pin', summary: 'Body', salience: 0.01 }, { idFactory });
    assert.equal(entry.state, 'archived');
    assert.equal(entry.pinned, false);

    const restored = restoreEntry({ ...entry, pinned: true, state: 'archived', salience: 0 }, {
        activeThreshold: 0.5,
        dormantThreshold: 0.25,
        archiveThreshold: 0.08,
    });
    assert.equal(restored.state, 'active');
    assert.equal(restored.pinned, false);
});
