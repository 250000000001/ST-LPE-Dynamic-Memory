import test from 'node:test';
import assert from 'node:assert/strict';
import { createHost } from '../../ST-LapisPhilosophorumEngine/src/v2/index.js';
import { DynamicMemoryController } from '../src/controller.js';
import { buildPromptContribution, createDynamicMemoryV2Bridge, DM_PACKAGE_MANIFEST } from '../src/v2Adapter.js';

const left = { chatId: 'lore', messageId: 'turn', swipeId: 'left' };
const right = { ...left, swipeId: 'right' };
const messages = Object.freeze([
    Object.freeze({ role: 'user', content: 'Do you recall the ford?' }),
    Object.freeze({ role: 'assistant', content: 'The ford was flooded.' }),
]);
const owner = DM_PACKAGE_MANIFEST.id;

function setup({ observe = true } = {}) {
    let saveCalls = 0;
    const controller = new DynamicMemoryController({
        settings: { enabled: true, injectionEnabled: true, injectionDepth: 1, maxChars: 600, decayRate: 0.2 },
        saveState: () => saveCalls++, idFactory: () => 'ford',
    });
    const { entry } = controller.addEntry({ title: 'The ford', summary: 'Cross after the water falls.', keywords: ['ford'] });
    const host = createHost();
    const receipts = [];
    const bridge = createDynamicMemoryV2Bridge({ v2Api: host.api, controller,
        resolveIdentity: () => left, ...(observe ? { onReceipt: receipt => receipts.push(receipt) } : {}) });
    host.api.grant(owner, 'state.write');
    host.api.open(left);
    host.api.open(right, left);
    assert.equal(bridge.commitSnapshot(left, { entries: [entry], lastTurn: 0, branchCursor: '' }, { key: 'seed' }).ok, true);
    return { ...host, bridge, controller, receipts, saves: () => saveCalls };
}

function accept(api, identity, generationId, mode = 'story') {
    const { generation } = api;
    generation.beginGeneration({ identity, generationId, mode });
    const { textHash } = generation.processOutput({ generationId, text: 'The water is falling.' });
    return generation.acceptGeneration(generationId, { textHash });
}

test('a read-only contribution composes at depth with dedupe and budget and does not mutate history or salience', async () => {
    const { api, bridge, controller, saves } = setup();
    await Promise.resolve();
    const before = structuredClone(controller.state);
    const previousSaves = saves();
    const raw = buildPromptContribution({ controller, messages, turn: 2 });
    const contribution = bridge.composeContribution({ identity: left, messages, turn: 2 });
    assert.deepEqual(contribution, raw);
    assert.deepEqual(contribution, { id: 'dynamic-memory', source: owner, slot: 'at_depth', priority: 10, order: 0,
        role: 'system', depth: 1, content: raw.content, dedupeKey: owner + ':prompt-block', maxChars: 600 });
    assert.match(contribution.content, /^<lpe_dynamic_memory>/);
    const prompt = api.generation.composePrompt({ identity: left, messages, contributions: [
        { ...contribution, priority: 1, id: 'losing-duplicate', content: 'duplicate' }, contribution,
    ], maxChars: 4096, maxTokens: 1024 });
    assert.equal(prompt.messages.at(-2).content, contribution.content);
    assert.equal(prompt.messages.at(-1).content, messages[1].content);
    assert.equal(prompt.blocks.filter(block => block.source === owner).length, 1);
    const small = api.generation.composePrompt({ identity: left, messages, contributions: [contribution],
        maxChars: 50, maxTokens: 16 });
    assert(!small.blocks.some(block => block.source === owner));
    assert(small.budget.usedChars <= 50 && small.budget.usedTokens <= 16);
    assert.deepEqual(controller.state, before);
    assert.equal(saves(), previousSaves);
    assert.deepEqual(messages.map(message => message.content), ['Do you recall the ford?', 'The ford was flooded.']);
    bridge.dispose();
});

test('accepted story advances only the target swipe and rollback restores salience and entries', async () => {
    const { api, bridge, controller, lifecycle, receipts } = setup();
    const baselineRevision = api.revision(left);
    const before = api.read(left, 'swipe', '/memory');
    const accepted = accept(api, left, 'memory-turn');
    assert.equal(accepted.ok, true);
    assert.equal(api.read(left, 'swipe', '/memory/lastTurn'), 0);
    await Promise.resolve();
    assert.equal(receipts[0].ok, true);
    const advanced = api.read(left, 'swipe', '/memory');
    assert.equal(advanced.lastTurn, 1);
    assert.equal(advanced.branchCursor, 'memory-turn');
    assert(advanced.entries[0].salience < before.entries[0].salience);
    assert.deepEqual(api.read(right, 'swipe', '/memory/entries'), []);
    lifecycle('MESSAGE_SWIPED', { identity: right, revision: api.revision(right) });
    await Promise.resolve();
    assert.deepEqual(controller.getEntries(), []);
    lifecycle('MESSAGE_SWIPED', { identity: left, revision: api.revision(left) });
    assert.equal(api.rollback(left, { expectedRevision: api.revision(left), toRevision: baselineRevision, key: 'rewind' }).ok, true);
    await Promise.resolve();
    assert.deepEqual(api.read(left, 'swipe', '/memory'), before);
    assert.equal(controller.getEntries()[0].salience, before.entries[0].salience);
    bridge.dispose();
});

test('memory persists without a receipt observer and an immediate rollback cancels queued work', async () => {
    const { api, bridge } = setup({ observe: false });
    const before = api.revision(left);
    assert.equal(accept(api, left, 'cancelled-follow-up').ok, true);
    assert.equal(api.rollback(left, { expectedRevision: api.revision(left), toRevision: before, key: 'fast-undo' }).ok, true);
    await Promise.resolve();
    assert.equal(api.read(left, 'swipe', '/memory/lastTurn'), 0);
    assert.equal(accept(api, left, 'accepted-follow-up').ok, true);
    await Promise.resolve();
    assert.equal(api.read(left, 'swipe', '/memory/lastTurn'), 1);
    bridge.dispose();
});

test('quiet reviews, ephemeral writes and disposed listeners do not advance memory', async () => {
    const { api, bridge } = setup();
    assert.equal(accept(api, left, 'review', 'quiet_review').code, 'MODE_EXCLUDED');
    api.registerPackage({ ...DM_PACKAGE_MANIFEST, id: 'preview-widget', provides: [], scopes: ['ephemeral'],
        schemas: [{ version: 1, paths: { '/preview': { scope: 'ephemeral', type: 'integer', default: 0 } } }] });
    api.grant('preview-widget', 'state.write');
    assert.equal(api.propose({ identity: left, owner: 'preview-widget', key: 'widget',
        expectedRevision: api.revision(left), scope: 'ephemeral',
        commands: { op: 'set', path: '/preview', value: 1 } }).ok, true);
    await Promise.resolve();
    assert.equal(api.read(left, 'swipe', '/memory/lastTurn'), 0);
    bridge.dispose();
    assert.equal(accept(api, left, 'after-disposal').ok, true);
    await Promise.resolve();
    assert.equal(api.read(left, 'swipe', '/memory/lastTurn'), 0);
    assert.equal(createDynamicMemoryV2Bridge({ v2Api: null }), null);
});

test('the legacy prompt-ready listener yields to a v2 composed prompt', async () => {
    const { EventEmitter } = await import('node:events');
    const eventSource = new EventEmitter();
    const ctx = { chatId: 'test-yield', chat: [], chatMetadata: {},
        extensionSettings: { lpe_dynamic_memory: { enabled: true, injectionEnabled: true } },
        eventSource, event_types: { CHAT_COMPLETION_PROMPT_READY: 'prompt-ready' } };
    const beforeWindow = globalThis.window;
    const beforeJQuery = globalThis.jQuery;
    globalThis.window = { SillyTavern: { getContext: () => ctx } };
    globalThis.jQuery = arg => typeof arg === 'function' ? arg() : { length: 0 };
    try {
        await import('../index.js?cutover-yield');
        assert.equal(window.__lpeDmApi.addEntry({ title: 'Ford', summary: 'Take the north path.', keywords: ['ford'] }).ok, true);
        const untouched = { __lpeV2Composed: true,
            chat: [{ role: 'system', content: '<lpe_dynamic_memory>already composed</lpe_dynamic_memory>' }] };
        const original = structuredClone(untouched);
        eventSource.emit('prompt-ready', untouched);
        assert.deepEqual(untouched, original);
        const legacy = { chat: [{ role: 'user', content: 'The ford is near.' }] };
        eventSource.emit('prompt-ready', legacy);
        assert.equal(legacy.chat.filter(message => message.content.includes('<lpe_dynamic_memory>')).length, 1);
    } finally {
        globalThis.__lpeDmDispose?.();
        if (beforeWindow === undefined) delete globalThis.window;
        else globalThis.window = beforeWindow;
        if (beforeJQuery === undefined) delete globalThis.jQuery;
        else globalThis.jQuery = beforeJQuery;
    }
});
