import test from 'node:test';
import assert from 'node:assert/strict';

import { createEntry, pinEntry, archiveEntry } from '../src/entries.js';
import { advanceEntries, decayEntry, reactivateEntry } from '../src/salience.js';

const settings = {
    decayRate: 0.5,
    activeThreshold: 0.5,
    dormantThreshold: 0.25,
    archiveThreshold: 0.08,
    matchBoost: 0.35,
    contextBoost: 0.2,
};

const idFactory = (() => { let i = 0; return () => `dm_${++i}`; })();

test('unmentioned lore fades into dormant and eventually archived', () => {
    let entry = createEntry({
        title: 'Old Harbor Rumor',
        summary: 'A wreck was seen beyond the reef.',
        decayRate: 0.5,
    }, { idFactory });
    assert.equal(entry.state, 'active');

    entry = decayEntry(entry, { turns: 1, settings, currentTurn: 1 });
    assert.equal(entry.salience, 0.5);
    assert.equal(entry.state, 'active');

    entry = decayEntry(entry, { turns: 1, settings, currentTurn: 2 });
    assert.equal(entry.salience, 0.25);
    assert.equal(entry.state, 'dormant');

    entry = decayEntry(entry, { turns: 2, settings, currentTurn: 4 });
    assert.ok(entry.salience <= settings.archiveThreshold);
    assert.equal(entry.state, 'archived');
});

test('keyword/context matches reactivate dormant lore without resurrecting archives', () => {
    let entry = createEntry({
        title: 'Silver Key Rumor',
        summary: 'The silver key opens the east chapel.',
        keywords: 'silver key, chapel',
        salience: 0.2,
        decayRate: 0.5,
    }, { idFactory });
    assert.equal(entry.state, 'dormant');

    entry = reactivateEntry(entry, {
        match: { keywordHits: 2, contextHits: 1 },
        settings,
        currentTurn: 9,
    });
    assert.equal(entry.state, 'active');
    assert.ok(entry.salience > settings.activeThreshold);
    assert.equal(entry.lastMatchedTurn, 9);
    assert.equal(entry.hitCount, 1);

    let archived = archiveEntry(entry);
    archived = reactivateEntry(archived, {
        match: { keywordHits: 9, contextHits: 9 },
        settings,
        currentTurn: 10,
    });
    assert.equal(archived.state, 'archived');
});

test('pinned lore keeps a salience floor and advanceEntries applies turn deltas', () => {
    let entry = pinEntry(createEntry({ title: 'Pinned Lore', summary: 'Always known.' }, { idFactory }));
    entry = decayEntry(entry, { turns: 50, settings, currentTurn: 50 });
    assert.equal(entry.state, 'pinned');
    assert.ok(entry.salience >= 0.8);

    const entries = [
        createEntry({ title: 'A', summary: 'A', decayRate: 0.5 }, { idFactory }),
        createEntry({ title: 'B', summary: 'B', decayRate: 0.5 }, { idFactory }),
    ];
    const decayed = advanceEntries(entries, { fromTurn: 0, toTurn: 2, settings });
    assert.equal(decayed[0].salience, 0.25);
    assert.equal(decayed[1].salience, 0.25);
    assert.equal(decayed[0].missCount, 2);
    assert.equal(advanceEntries(entries, { fromTurn: 3, toTurn: 3, settings })[0].salience, 1);
});

test('reactivateEntry applies distinct matchBoost vs contextBoost and ignores zero-hit matches', () => {
    const base = createEntry({
        title: 'Context vs Keyword',
        summary: 'Testing distinct boost paths.',
        salience: 0.2,
    }, { idFactory });

    const noHit = reactivateEntry(base, {
        match: { keywordHits: 0, contextHits: 0 },
        settings,
        currentTurn: 4,
    });
    assert.equal(noHit.salience, 0.2);
    assert.equal(noHit.hitCount, 0);
    assert.equal(noHit.lastMatchedTurn, null);

    const contextOnly = reactivateEntry(base, {
        match: { keywordHits: 0, contextHits: 1 },
        settings: { ...settings, matchBoost: 0.4, contextBoost: 0.15 },
        currentTurn: 4,
    });
    const keywordOnly = reactivateEntry(base, {
        match: { keywordHits: 1, contextHits: 0 },
        settings: { ...settings, matchBoost: 0.4, contextBoost: 0.15 },
        currentTurn: 4,
    });
    assert.ok(keywordOnly.salience > contextOnly.salience);
    assert.equal(contextOnly.hitCount, 1);
    assert.equal(keywordOnly.hitCount, 1);
});
