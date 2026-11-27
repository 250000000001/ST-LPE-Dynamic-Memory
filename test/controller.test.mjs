import test from 'node:test';
import assert from 'node:assert/strict';

import { DynamicMemoryController } from '../src/controller.js';

function makeController({ turn = 0, userName = 'Isolde', branchKey = 'chat-1::main' } = {}) {
    let currentTurn = turn;
    let lpeState = {
        world: { ct: currentTurn, loc: 'Harbor', room: 'Old Dock' },
        onscreen: [{ name: 'Gate Captain' }],
        entity_state: [{ name: 'Harbor Master' }],
        inv: [{ name: 'Harbor Map' }],
    };
    let saveCount = 0;
    const controller = new DynamicMemoryController({
        settings: {
            decayRate: 0.5,
            activeThreshold: 0.5,
            dormantThreshold: 0.25,
            archiveThreshold: 0.08,
            matchBoost: 0.35,
            maxEntries: 4,
            maxChars: 1200,
        },
        branchKey,
        getLpeState: () => lpeState,
        getUserName: () => userName,
        getTurn: () => currentTurn,
        saveSettings: () => { saveCount += 1; },
        saveState: () => { saveCount += 1; },
        idFactory: (() => { let i = 0; return () => `dm_${++i}`; })(),
    });
    return {
        controller,
        setTurn(next) { currentTurn = next; lpeState.world.ct = next; },
        setLpe(next) { lpeState = next; },
        get saveCount() { return saveCount; },
    };
}

test('controller adds, decays, resurfaces, pins, and archives lore', () => {
    const harness = makeController();
    const { controller } = harness;
    const added = controller.addEntry({
        title: 'Silver Key Rumor',
        summary: 'The silver key opens the east chapel.',
        keywords: 'silver key, chapel',
        category: 'rumor',
    });
    assert.equal(added.ok, true);
    assert.equal(controller.getCounts().active, 1);

    harness.setTurn(2);
    const advanced = controller.syncTurn({ turn: 2 });
    assert.equal(advanced.advanced, true);
    const dormant = controller.getEntries()[0];
    assert.equal(dormant.state, 'dormant');
    assert.equal(dormant.salience, 0.25);

    const revived = controller.evaluate({
        userInput: 'I ask about the silver key.',
        turn: 2,
    });
    assert.match(revived.block, /Silver Key Rumor/);
    assert.equal(controller.getEntries()[0].state, 'active');
    assert.equal(controller.getEntries()[0].hitCount, 1);

    const unrelated = controller.evaluate({ userInput: 'Nothing relevant here.', turn: 2 });
    assert.equal(unrelated.block, '');

    const pinned = controller.setPinnedById(added.entry.id, true);
    assert.equal(pinned.entry.state, 'pinned');
    const pinnedBlock = controller.evaluate({ userInput: 'Nothing relevant here.', turn: 2 });
    assert.match(pinnedBlock.block, /Silver Key Rumor/);

    controller.setPinnedById(added.entry.id, false);
    controller.archiveEntryById(added.entry.id);
    const archived = controller.evaluate({ userInput: 'silver key', turn: 2 });
    assert.equal(archived.block, '');
    assert.equal(controller.getEntries()[0].state, 'archived');

    controller.restoreEntryById(added.entry.id);
    assert.equal(controller.getEntries()[0].state, 'active');
});

test('controller resurfacing uses LPE location/entity context', () => {
    const harness = makeController();
    const { controller } = harness;
    const added = controller.addEntry({
        title: 'Dock Ledger',
        summary: 'The Harbor Master keeps a second ledger.',
        keywords: 'ledger',
    });
    assert.equal(added.ok, true);
    harness.setTurn(2);
    controller.syncTurn({ turn: 2 });
    assert.equal(controller.getEntries()[0].state, 'dormant');

    const result = controller.evaluate({ userInput: 'We look around.', turn: 2 });
    assert.match(result.block, /Dock Ledger/);
    assert.equal(controller.getEntries()[0].state, 'active');
});

test('controller excludes the player persona from generic matching', () => {
    const harness = makeController({ userName: 'Isolde' });
    const { controller } = harness;
    controller.addEntry({
        title: 'Isolde',
        summary: 'The player character.',
        keywords: 'Isolde, {{user}}, player',
    });
    const result = controller.evaluate({ userInput: 'Isolde asks a question.', turn: 0 });
    assert.equal(result.block, '');
    assert.equal(result.selected.length, 0);
});

test('controller rollback restores lore after swipe/edit/delete and keeps branches isolated', () => {
    const harness = makeController();
    const { controller } = harness;
    controller.addEntry({ title: 'Before Swipe', summary: 'Original state.' });
    controller.captureCheckpoint('m1', 0);
    controller.addEntry({ title: 'After Swipe', summary: 'Should roll back.' });
    assert.equal(controller.getEntries().length, 2);

    const rollback = controller.handleMessageMutation({ messageKey: 'm1', turn: 0 });
    assert.equal(rollback.rolledBack, true);
    assert.deepEqual(controller.getEntries().map((entry) => entry.title), ['Before Swipe']);

    const packet = controller.getState();
    controller.loadState(packet, { branchKey: 'chat-1::other', currentTurn: 0 });
    assert.equal(controller.getEntries().length, 0);

    controller.loadState(packet, { branchKey: 'chat-1::main', currentTurn: 0 });
    assert.equal(controller.getEntries().length, 1);
});

test('controller settings clamp and update lifecycle thresholds', () => {
    const harness = makeController();
    const { controller } = harness;
    const settings = controller.updateSettings({ maxEntries: 999, maxChars: 5, decayRate: 0.1 });
    assert.equal(settings.maxEntries, 30);
    assert.equal(settings.maxChars, 200);
    assert.equal(settings.decayRate, 0.5);
    assert.equal(controller.getSettings().injectionEnabled, true);
});

test('controller only marks entries as used when they fit within maxEntries/maxChars budget and injection is enabled', () => {
    const harness = makeController();
    const { controller } = harness;
    controller.updateSettings({ maxEntries: 1, maxChars: 1200 });

    const high = controller.addEntry({
        title: 'High Priority Harbor Lore',
        summary: 'The harbor bell tolls at dusk.',
        keywords: 'harbor, bell',
        salience: 0.9,
    });
    const low = controller.addEntry({
        title: 'Low Priority Harbor Note',
        summary: 'Old crates sit by the pier.',
        keywords: 'harbor',
        salience: 0.6,
    });

    const evalRes = controller.evaluate({
        userInput: 'We hear the harbor bell.',
        turn: 3,
    });
    assert.equal(evalRes.selected.length, 2);
    assert.equal(evalRes.included.length, 1);
    assert.equal(evalRes.included[0].id, high.entry.id);

    const entriesAfter = new Map(controller.getEntries().map((e) => [e.id, e]));
    assert.equal(entriesAfter.get(high.entry.id).lastUsedTurn, 3);
    assert.equal(entriesAfter.get(low.entry.id).lastUsedTurn, null);
    assert.equal(entriesAfter.get(low.entry.id).lastMatchedTurn, 3);
});
