/**
 * Controller for ST-LPE-Dynamic-Memory.
 *
 * All host dependencies are injected so the dynamic lorebook can be exercised
 * in Node without SillyTavern while keeping LPE Core untouched.
 */

import {
    archiveEntry,
    createEntry,
    pinEntry,
    restoreEntry,
    sortEntries,
    unpinEntry,
    updateEntry,
} from './entries.js';
import { buildMatchText, collectContextTerms } from './matcher.js';
import { advanceEntries, markUsed, reactivateEntry } from './salience.js';
import { fitSelectedToBudget, selectEntries } from './selector.js';
import { sanitizeSettings } from './settings.js';
import {
    captureCheckpoint as captureStoreCheckpoint,
    createEmptyState,
    normalizeState,
    rollbackToCheckpoint,
    serializeState,
} from './store.js';

export class DynamicMemoryController {
    constructor({
        settings = {},
        state = null,
        branchKey = '',
        getLpeState = () => null,
        getUserName = () => '',
        getTurn = null,
        saveSettings = null,
        saveState = null,
        notify = null,
        idFactory = null,
    } = {}) {
        this.settings = sanitizeSettings(settings);
        this.branchKey = String(branchKey || '');
        this.getLpeState = getLpeState;
        this.getUserName = getUserName;
        this.getTurn = getTurn;
        this.saveSettingsFn = saveSettings;
        this.saveStateFn = saveState;
        this.notify = notify;
        this.idFactory = idFactory;
        this.state = normalizeState(state, {
            branchKey: this.branchKey,
            currentTurn: this.currentTurn(),
            idFactory,
            defaultDecayRate: this.settings.decayRate,
            activeThreshold: this.settings.activeThreshold,
            dormantThreshold: this.settings.dormantThreshold,
            archiveThreshold: this.settings.archiveThreshold,
            maxStoredEntries: this.settings.maxStoredEntries,
            checkpointLimit: this.settings.checkpointLimit,
        });
    }

    getSettings() {
        return { ...this.settings };
    }

    getState() {
        return {
            ...serializeState(this.state),
            entries: this.getEntries(),
        };
    }

    getEntries() {
        return sortEntries((this.state.entries || []).map((entry) => ({ ...entry })));
    }

    getCounts() {
        const counts = { pinned: 0, active: 0, dormant: 0, archived: 0, total: 0 };
        for (const entry of this.state.entries || []) {
            counts.total += 1;
            if (Object.hasOwn(counts, entry.state)) counts[entry.state] += 1;
        }
        return counts;
    }

    lpeState() {
        try { return this.getLpeState?.() || null; } catch { return null; }
    }

    userName() {
        try { return String(this.getUserName?.() || ''); } catch { return ''; }
    }

    currentTurn() {
        try {
            if (typeof this.getTurn === 'function') {
                const explicit = Number(this.getTurn());
                if (Number.isFinite(explicit)) return Math.max(0, Math.round(explicit));
            }
        } catch { /* ignore */ }
        const ct = Number(this.lpeState()?.world?.ct);
        if (Number.isFinite(ct)) return Math.max(0, Math.round(ct));
        return Math.max(0, Math.round(Number(this.state?.lastTurn) || 0));
    }

    persist() {
        this.state.updatedAt = new Date().toISOString();
        this.saveStateFn?.(serializeState(this.state));
        return this.state;
    }

    loadState(packet, { branchKey = this.branchKey, currentTurn = null } = {}) {
        this.branchKey = String(branchKey || '');
        this.state = normalizeState(packet, {
            branchKey: this.branchKey,
            currentTurn: currentTurn === null ? this.currentTurn() : currentTurn,
            idFactory: this.idFactory,
            defaultDecayRate: this.settings.decayRate,
            activeThreshold: this.settings.activeThreshold,
            dormantThreshold: this.settings.dormantThreshold,
            archiveThreshold: this.settings.archiveThreshold,
            maxStoredEntries: this.settings.maxStoredEntries,
            checkpointLimit: this.settings.checkpointLimit,
        });
        return this.getState();
    }

    clearState() {
        this.state = createEmptyState({ branchKey: this.branchKey, currentTurn: this.currentTurn() });
        this.persist();
        return this.getState();
    }

    primeCursor(turn = null) {
        const nextTurn = turn === null ? this.currentTurn() : Math.max(0, Math.round(Number(turn) || 0));
        this.state.lastTurn = Math.max(Number(this.state.lastTurn) || 0, nextTurn);
        this.persist();
        return { primed: true, turn: this.state.lastTurn };
    }

    updateSettings(patch = {}) {
        this.settings = sanitizeSettings({ ...this.settings, ...patch });
        this.state.entries = (this.state.entries || []).map((entry) => {
            if (entry.state === 'archived') return entry;
            if (entry.pinned) return pinEntry(entry);
            return unpinEntry({ ...entry, pinned: false }, this.settings);
        });
        this.saveSettingsFn?.(this.getSettings());
        this.persist();
        return this.getSettings();
    }

    trimEntries() {
        const sorted = sortEntries(this.state.entries || []);
        if (sorted.length > this.settings.maxStoredEntries) {
            this.state.entries = sorted.slice(0, this.settings.maxStoredEntries);
        }
    }

    addEntry(draft = {}) {
        try {
            const entry = createEntry(draft, {
                currentTurn: this.currentTurn(),
                branchKey: this.branchKey,
                idFactory: this.idFactory,
                defaultDecayRate: this.settings.decayRate,
                activeThreshold: this.settings.activeThreshold,
                dormantThreshold: this.settings.dormantThreshold,
                archiveThreshold: this.settings.archiveThreshold,
            });
            this.state.entries.push(entry);
            this.trimEntries();
            this.persist();
            this.notify?.('success', `Added dynamic lore "${entry.title}".`);
            return { ok: true, entry };
        } catch (error) {
            this.notify?.('warning', String(error?.message || error));
            return { ok: false, error: String(error?.message || error) };
        }
    }

    updateEntryById(id, patch = {}) {
        const index = (this.state.entries || []).findIndex((entry) => entry.id === id);
        if (index < 0) return { ok: false, error: 'not-found' };
        this.state.entries[index] = updateEntry(this.state.entries[index], patch, {
            currentTurn: this.currentTurn(),
            settings: this.settings,
        });
        this.persist();
        return { ok: true, entry: this.state.entries[index] };
    }

    removeEntryById(id) {
        const before = this.state.entries.length;
        this.state.entries = this.state.entries.filter((entry) => entry.id !== id);
        if (this.state.entries.length === before) return { ok: false, error: 'not-found' };
        this.persist();
        return { ok: true };
    }

    setPinnedById(id, pinned = true) {
        const index = (this.state.entries || []).findIndex((entry) => entry.id === id);
        if (index < 0) return { ok: false, error: 'not-found' };
        const entry = this.state.entries[index];
        this.state.entries[index] = pinned ? pinEntry(entry) : unpinEntry({ ...entry, pinned: false }, this.settings);
        this.persist();
        return { ok: true, entry: this.state.entries[index] };
    }

    archiveEntryById(id) {
        const index = (this.state.entries || []).findIndex((entry) => entry.id === id);
        if (index < 0) return { ok: false, error: 'not-found' };
        this.state.entries[index] = archiveEntry(this.state.entries[index]);
        this.persist();
        return { ok: true, entry: this.state.entries[index] };
    }

    restoreEntryById(id) {
        const index = (this.state.entries || []).findIndex((entry) => entry.id === id);
        if (index < 0) return { ok: false, error: 'not-found' };
        this.state.entries[index] = restoreEntry(this.state.entries[index], this.settings);
        this.persist();
        return { ok: true, entry: this.state.entries[index] };
    }

    captureCheckpoint(key, turn = this.currentTurn()) {
        this.state = captureStoreCheckpoint(this.state, {
            key,
            turn,
            limit: this.settings.checkpointLimit,
        });
        return { ok: true, key, turn };
    }

    syncTurn({ turn = null, messageKey = null } = {}) {
        const target = turn === null ? this.currentTurn() : Math.max(0, Math.round(Number(turn) || 0));
        const previous = Math.max(0, Math.round(Number(this.state.lastTurn) || 0));
        if (messageKey) this.captureCheckpoint(messageKey, target);
        if (target > previous) {
            this.state.entries = advanceEntries(this.state.entries, {
                fromTurn: previous,
                toTurn: target,
                settings: this.settings,
            });
        }
        this.state.lastTurn = Math.max(previous, target);
        this.persist();
        return {
            advanced: target > previous,
            fromTurn: previous,
            toTurn: this.state.lastTurn,
            counts: this.getCounts(),
        };
    }

    handleMessageMutation({ messageKey = '', turn = null, fallbackKey = '' } = {}) {
        const targetTurn = turn === null ? this.currentTurn() : Math.max(0, Math.round(Number(turn) || 0));
        const result = rollbackToCheckpoint(this.state, {
            key: messageKey,
            turn: targetTurn,
            fallbackKey,
        });
        this.state = result.state;
        if (!result.rolledBack) this.state.lastTurn = Math.min(Number(this.state.lastTurn) || 0, targetTurn);
        this.persist();
        return { rolledBack: result.rolledBack, turn: this.state.lastTurn, counts: this.getCounts() };
    }

    evaluate({ messages = [], userInput = '', lpeState = null, turn = null, readOnly = false,
        entries = this.state.entries, settings = this.settings } = {}) {
        const selectionSettings = readOnly ? sanitizeSettings(settings) : this.settings;
        if (!selectionSettings.enabled) return { selected: [], block: '', disabled: true };
        const currentTurn = turn === null ? this.currentTurn() : Math.max(0, Math.round(Number(turn) || 0));
        const text = buildMatchText({
            messages,
            userInput,
            scanRecentMessages: selectionSettings.scanRecentMessages,
        });
        const userName = this.userName();
        const contextTerms = collectContextTerms(lpeState ?? this.lpeState(), { userName });
        const selected = selectEntries(readOnly ? entries : this.state.entries, {
            text,
            contextTerms,
            userName,
            currentTurn,
        });
        const { included, block: fittedBlock } = fitSelectedToBudget(selected, {
            maxEntries: selectionSettings.maxEntries,
            maxChars: selectionSettings.maxChars,
        });
        if (readOnly) return {
            selected: selected.map(item => ({ ...item.entry })),
            included: included.map(item => ({ ...(item.entry || item) })),
            block: selectionSettings.injectionEnabled ? fittedBlock : '',
            currentTurn,
        };
        const includedIds = new Set(included.map((item) => (item.entry || item).id));
        const byId = new Map(this.state.entries.map((entry) => [entry.id, entry]));
        for (const item of selected) {
            const original = byId.get(item.entry.id);
            if (!original) continue;
            let next = reactivateEntry(original, {
                match: item.match,
                settings: this.settings,
                currentTurn,
            });
            if (this.settings.injectionEnabled && includedIds.has(original.id)) {
                next = markUsed(next, { currentTurn });
            }
            const index = this.state.entries.findIndex((entry) => entry.id === original.id);
            if (index >= 0) this.state.entries[index] = next;
        }
        this.persist();
        const block = this.settings.injectionEnabled ? fittedBlock : '';
        return {
            selected: selected.map((item) => ({ ...item.entry })),
            included: included.map((item) => ({ ...(item.entry || item) })),
            block,
            currentTurn,
            counts: this.getCounts(),
        };
    }
}
