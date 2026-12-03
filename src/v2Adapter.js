import { advanceEntries } from './salience.js';

const owner = 'st-lpe-dynamic-memory';

export const DM_PACKAGE_MANIFEST = {
    id: owner, version: '1.0.0', digest: 'sha256:' + '0'.repeat(64), engine: '^2.0.0-beta.1',
    provides: ['memory.dynamic'], requires: {}, conflicts: [], capabilities: ['state.write'],
    scopes: ['swipe', 'chat'],
    schemas: [{
        version: 1,
        paths: {
            '/memory': { scope: 'swipe', type: 'object' },
            '/memory/entries': { scope: 'swipe', type: 'array', default: [] },
            '/memory/entries/*': { scope: 'swipe', type: 'json' },
            '/memory/lastTurn': { scope: 'swipe', type: 'integer', min: 0, default: 0 },
            '/memory/branchCursor': { scope: 'swipe', type: 'string', default: '' },
            '/memory/pinnedIds': { scope: 'chat', type: 'array', default: [] },
            '/memory/pinnedIds/*': { scope: 'chat', type: 'string' },
        },
    }],
    overlays: [], uiMounts: [],
};

export function buildPromptContribution({ controller, messages, lpeState, turn,
    settings = controller?.getSettings?.(), entries } = {}) {
    if (!controller || !settings?.enabled || !settings.injectionEnabled) return null;
    const result = controller.evaluate({ messages, lpeState, turn, settings, entries, readOnly: true });
    if (!result.block) return null;
    return {
        id: 'dynamic-memory', source: owner, slot: 'at_depth', priority: 10, order: 0, role: 'system',
        depth: settings.injectionDepth, content: result.block,
        dedupeKey: owner + ':prompt-block', maxChars: settings.maxChars,
    };
}

const branchKey = identity => identity ? JSON.stringify([identity.chatId, identity.messageId, identity.swipeId]) : '';
const write = (field, value, scope = 'swipe') => ({ op: 'set', path: '/memory/' + field, scope, value });

export function createDynamicMemoryV2Bridge({ v2Api, controller, resolveIdentity, onReceipt, getSettings = () => controller.getSettings() } = {}) {
    if (v2Api?.version !== 2) return null;
    v2Api.registerPackage(DM_PACKAGE_MANIFEST);
    const pending = new Set();
    const unsubscribers = [];
    let activeIdentity;
    let disposed = false;
    let refreshQueued = false;

    function memory(identity) {
        if (disposed || !identity) return null;
        try { return v2Api.read(identity, 'resolved', '/memory'); }
        catch (error) {
            if (['TOMBSTONED', 'UNKNOWN_BRANCH'].includes(error.code)) return null;
            throw error;
        }
    }

    function entriesFor(memory) {
        const pins = new Set(memory.pinnedIds);
        return memory.entries.map(entry => pins.has(entry.id) ? { ...entry, pinned: true, state: 'pinned' } : entry);
    }

    function syncFromV2(identity = activeIdentity ?? resolveIdentity?.()) {
        const state = memory(identity);
        if (disposed) return null;
        controller.loadState(state
            ? { version: 1, entries: entriesFor(state), lastTurn: state.lastTurn }
            : { version: 1, entries: [], lastTurn: 0 },
        { branchKey: branchKey(identity), currentTurn: state?.lastTurn ?? 0 });
        return state;
    }

    function composeContribution({ identity = activeIdentity ?? resolveIdentity?.(), messages, lpeState,
        turn, settings = getSettings() } = {}) {
        const state = memory(identity);
        if (!state) return null;
        return buildPromptContribution({ controller, messages, lpeState: lpeState ?? v2Api.read(identity, 'resolved'),
            turn: turn ?? state.lastTurn, settings, entries: entriesFor(state) });
    }

    function commitSnapshot(identity, { entries, lastTurn, branchCursor, pinnedIds }, { key } = {}) {
        if (disposed) return { ok: false, code: 'DISPOSED' };
        const expectedRevision = v2Api.revision(identity);
        const commands = [write('entries', entries), write('lastTurn', lastTurn), write('branchCursor', branchCursor)];
        const expectedScopeRevisions = {};
        if (pinnedIds !== undefined) {
            expectedScopeRevisions.chat = v2Api.scopeRevision(identity, 'chat');
            commands.push(write('pinnedIds', pinnedIds, 'chat'));
        }
        return v2Api.propose({ identity, owner, key, expectedRevision, expectedScopeRevisions, commands });
    }

    function refresh() {
        if (refreshQueued || disposed) return;
        refreshQueued = true;
        queueMicrotask(() => {
            refreshQueued = false;
            if (disposed) return;
            try { syncFromV2(); }
            catch (error) { console.warn('[LPE-DM] v2 synchronization failed:', error.message); }
        });
    }

    function queueAcceptedTurn(event) {
        const job = { event, branch: branchKey(event.identity) };
        pending.add(job);
        queueMicrotask(() => {
            if (!pending.delete(job) || disposed) return;
            try {
                const { identity, generationId } = job.event;
                const state = memory(identity);
                const settings = getSettings();
                if (!settings.enabled || !state || state.branchCursor === generationId) return;
                const lastTurn = state.lastTurn + 1;
                const entries = advanceEntries(entriesFor(state), { fromTurn: state.lastTurn, toTurn: lastTurn, settings });
                const receipt = commitSnapshot(identity, { entries, lastTurn, branchCursor: generationId },
                    { key: 'dm:generation:' + generationId });
                onReceipt?.(receipt, event);
            } catch (error) { console.warn('[LPE-DM] v2 accepted turn failed:', error.message); }
        });
    }

    function cancel(identity) {
        const key = branchKey(identity);
        for (const job of pending) if (job.branch === key) pending.delete(job);
    }

    function onLifecycle(event) {
        if (event.type === 'CHAT_LOADED' && event.identity) {
            for (const job of pending) if (job.event.identity.chatId !== event.identity.chatId) pending.delete(job);
        }
        if (['CHAT_LOADED', 'MESSAGE_SWIPED', 'MESSAGE_RECEIVED'].includes(event.type)) {
            activeIdentity = event.identity;
        }
        if (event.type === 'MESSAGE_DELETED') {
            cancel(event.identity);
            if (branchKey(activeIdentity) === branchKey(event.identity)) activeIdentity = undefined;
        }
        if (event.type === 'TRANSACTION_COMMITTED') {
            if (event.kind === 'rollback' || event.kind === 'tombstone') cancel(event.identity);
            // Core stamps only accepted story/retry transactions with generationId.
            if (event.kind === 'commit' && event.generationId) queueAcceptedTurn(event);
        }
        refresh();
    }

    for (const type of ['CHAT_LOADED', 'MESSAGE_SWIPED', 'MESSAGE_RECEIVED', 'MESSAGE_DELETED', 'TRANSACTION_COMMITTED']) {
        unsubscribers.push(v2Api.on(type, onLifecycle));
    }

    return Object.freeze({
        syncFromV2, composeContribution, commitSnapshot,
        dispose() {
            disposed = true;
            pending.clear();
            for (const off of unsubscribers.splice(0)) off();
        },
    });
}
