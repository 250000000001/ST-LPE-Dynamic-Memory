import test from 'node:test';
import assert from 'node:assert/strict';

import { DynamicMemoryController } from '../src/controller.js';
import { normalizeState } from '../src/store.js';
import { renderOverlay } from '../src/ui.js';

function make(memory = []) {
    let n = 0;
    return new DynamicMemoryController({
        settings: { maxEntries: 5, maxChars: 2000 },
        branchKey: 'c::b',
        getTurn: () => 4,
        getMemoryBookSummaries: () => memory,
        idFactory: () => `id_${++n}`,
    });
}

test('proposal carries source turns, accepts into injected entry, and undoes', () => {
    const c = make();
    const r = c.proposeChange({ title: 'Harbor Toll', summary: 'The harbor charges a toll.', keywords: 'toll', sourceTurns: [3, 2, 3] });
    assert.equal(r.ok, true);
    assert.deepEqual(r.proposal.sourceTurns, [2, 3]);
    assert.equal(c.getEntries().length, 0);

    const acc = c.acceptProposal(r.proposal.id);
    assert.equal(acc.ok, true);
    const entry = c.getEntries()[0];
    assert.equal(entry.source, 'overlay');
    assert.deepEqual(entry.sourceTurns, [2, 3]);
    assert.match(c.evaluate({ userInput: 'pay the toll', turn: 4 }).block, /Harbor Toll/);

    assert.equal(c.undoLastOverlay().ok, true);
    assert.equal(c.getEntries().length, 0);
    assert.equal(c.getOverlay().proposals[0].status, 'pending');
});

test('update/disable proposals are reversible and reject works', () => {
    const c = make();
    const { entry } = c.addEntry({ title: 'Gate', summary: 'Gate is open.', keywords: 'gate' });
    const up = c.proposeChange({ op: 'update', targetId: entry.id, summary: 'Gate is sealed.' });
    c.acceptProposal(up.proposal.id);
    assert.equal(c.getEntries()[0].summary, 'Gate is sealed.');
    c.undoLastOverlay();
    assert.equal(c.getEntries()[0].summary, 'Gate is open.');

    const dis = c.proposeChange({ op: 'disable', targetId: entry.id });
    c.acceptProposal(dis.proposal.id);
    assert.equal(c.getEntries()[0].state, 'archived');
    c.undoLastOverlay();
    assert.notEqual(c.getEntries()[0].state, 'archived');

    const rej = c.proposeChange({ title: 'X', summary: 'Something new here.' });
    assert.equal(c.rejectProposal(rej.proposal.id).ok, true);
    assert.equal(c.acceptProposal(rej.proposal.id).ok, false);
    assert.equal(c.proposeChange({ op: 'update', targetId: 'nope', title: 'T' }).reason, 'target-not-found');
});

test('MemoryBooks duplicates are skipped for proposals and injection', () => {
    const memory = ['The silver key opens the east chapel door.'];
    const c = make(memory);
    const r = c.proposeChange({ title: 'Key', summary: 'The silver key opens the east chapel door.' });
    assert.equal(r.skipped, true);
    assert.equal(r.reason, 'memorybooks-duplicate');

    c.addEntry({ title: 'Key', summary: 'The silver key opens the east chapel door.', keywords: 'key' });
    c.addEntry({ title: 'Bell', summary: 'The bell tolls at dusk.', keywords: 'bell' });
    const out = c.evaluate({ userInput: 'key and bell', turn: 4 });
    assert.doesNotMatch(out.block, /silver key/);
    assert.match(out.block, /Bell/);
});

test('v1 state migrates to overlay and legacy entries are adopted with source turns', () => {
    const state = normalizeState({ version: 1, branchKey: 'c::b', entries: [{ title: 'Old', summary: 'Legacy lore.', createdAtTurn: 2 }] },
        { branchKey: 'c::b' });
    assert.equal(state.version, 2);
    assert.deepEqual(state.overlay.proposals, []);

    const c = make();
    c.loadState(state, { branchKey: 'c::b' });
    assert.equal(c.migrateLegacyEntries().migrated, 1);
    const e = c.getEntries()[0];
    assert.equal(e.source, 'overlay');
    assert.deepEqual(e.sourceTurns, [2]);
    assert.ok(c.getOverlay().migratedAt);
});

test('overlay state is branch-local and review UI escapes content', () => {
    const c = make();
    c.proposeChange({ title: '<b>x</b>', summary: 'Branch only lore text.', sourceTurns: [1] });
    const packet = c.getState();
    c.loadState(packet, { branchKey: 'c::other' });
    assert.equal(c.getOverlay().proposals.length, 0);
    c.loadState(packet, { branchKey: 'c::b' });
    const html = renderOverlay(c.getOverlay());
    assert.match(html, /data-dm-overlay="accept"/);
    assert.match(html, /turn 1/);
    assert.match(html, /&lt;b&gt;x/);
});
