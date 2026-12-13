/**
 * Chat/branch persistence helpers and swipe checkpoints.
 */

import { normalizeEntry } from './entries.js';
import { createEmptyOverlay, normalizeOverlay } from './overlay.js';

export const STATE_VERSION = 2;

function clone(value) {
    if (value === null || value === undefined) return value;
    if (typeof structuredClone === 'function') {
        try { return structuredClone(value); } catch { /* fall through */ }
    }
    return JSON.parse(JSON.stringify(value));
}

/** Build a stable branch key from SillyTavern context fields. */
export function branchKeyFor({ chatId = '', branchId = '', characterId = '' } = {}) {
    return [String(chatId || ''), String(branchId || ''), String(characterId || '')].filter(Boolean).join('::');
}

/** Derive a stable message key without depending on ST internals. */
export function messageKey(message, index = 0) {
    if (message && typeof message === 'object') {
        if (message.send_date) return String(message.send_date);
        if (message.id !== undefined && message.id !== null) return String(message.id);
        if (message.key) return String(message.key);
        const role = String(message.is_user === false ? 'assistant' : (message.role || 'user'));
        return `${role}:${index}:${String(message.content || message.mes || '').slice(0, 40)}`;
    }
    return `${index}:${String(message ?? '').slice(0, 40)}`;
}

export function createEmptyState({ branchKey = '', currentTurn = 0 } = {}) {
    return {
        version: STATE_VERSION,
        branchKey: String(branchKey || ''),
        entries: [],
        checkpoints: [],
        overlay: createEmptyOverlay(),
        lastTurn: Math.max(0, Math.round(Number(currentTurn) || 0)),
        updatedAt: new Date().toISOString(),
    };
}

/** Normalize persisted state and enforce branch isolation. */
export function normalizeState(raw, {
    branchKey = '',
    currentTurn = 0,
    idFactory = null,
    defaultDecayRate = 0.82,
    activeThreshold = 0.5,
    dormantThreshold = 0.25,
    archiveThreshold = 0.08,
    maxStoredEntries = 300,
    checkpointLimit = 30,
} = {}) {
    if (!raw || typeof raw !== 'object') return createEmptyState({ branchKey, currentTurn });
    const savedBranch = String(raw.branchKey || '');
    if (savedBranch && branchKey && savedBranch !== branchKey) {
        return createEmptyState({ branchKey, currentTurn });
    }
    const entriesRaw = Array.isArray(raw.entries)
        ? raw.entries
        : (raw.entries && typeof raw.entries === 'object' ? Object.values(raw.entries) : []);
    const entries = [];
    const seen = new Set();
    for (const item of entriesRaw) {
        const entry = normalizeEntry(item, {
            currentTurn,
            branchKey,
            idFactory,
            defaultDecayRate,
            activeThreshold,
            dormantThreshold,
            archiveThreshold,
        });
        if (!entry || seen.has(entry.id)) continue;
        seen.add(entry.id);
        entries.push(entry);
        if (entries.length >= maxStoredEntries) break;
    }
    const checkpoints = Array.isArray(raw.checkpoints)
        ? raw.checkpoints.filter((item) => item && typeof item === 'object' && item.key).slice(-checkpointLimit).map((item) => ({
            key: String(item.key),
            turn: Math.max(0, Math.round(Number(item.turn) || 0)),
            entries: clone(Array.isArray(item.entries) ? item.entries : []),
            at: typeof item.at === 'string' ? item.at : new Date().toISOString(),
        }))
        : [];
    return {
        version: STATE_VERSION,
        branchKey: String(branchKey || savedBranch || ''),
        entries,
        checkpoints,
        // v1 -> v2 migration: older packets carry no overlay; start it empty.
        overlay: normalizeOverlay(raw.overlay, { idFactory }),
        lastTurn: Math.max(0, Math.round(Number(raw.lastTurn) || Number(currentTurn) || 0)),
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    };
}

/** Capture the current entries before applying a message/turn. */
export function captureCheckpoint(state, {
    key = '',
    turn = 0,
    limit = 30,
} = {}) {
    const base = state && typeof state === 'object' ? state : createEmptyState();
    const checkpointKey = String(key || '');
    if (!checkpointKey) return { ...base, entries: clone(base.entries || []) };
    let checkpoints = Array.isArray(base.checkpoints) ? [...base.checkpoints] : [];
    const existing = checkpoints.findIndex((item) => item.key === checkpointKey);
    if (existing >= 0) checkpoints = checkpoints.slice(0, existing);
    checkpoints.push({
        key: checkpointKey,
        turn: Math.max(0, Math.round(Number(turn) || 0)),
        entries: clone(base.entries || []),
        at: new Date().toISOString(),
    });
    const cap = Math.max(1, Math.round(Number(limit) || 30));
    if (checkpoints.length > cap) checkpoints = checkpoints.slice(-cap);
    return {
        ...base,
        entries: clone(base.entries || []),
        checkpoints,
        updatedAt: new Date().toISOString(),
    };
}

/** Roll back to the snapshot captured before a message key or turn. */
export function rollbackToCheckpoint(state, {
    key = '',
    turn = null,
    fallbackKey = '',
} = {}) {
    const base = state && typeof state === 'object' ? state : createEmptyState();
    const checkpoints = Array.isArray(base.checkpoints) ? base.checkpoints : [];
    if (!checkpoints.length) return { state: { ...base, entries: clone(base.entries || []) }, rolledBack: false };
    let index = key ? checkpoints.findIndex((item) => item.key === String(key)) : -1;
    if (index < 0 && fallbackKey) {
        const fbIndex = checkpoints.findIndex((item) => item.key === String(fallbackKey));
        if (fbIndex >= 0 && fbIndex + 1 < checkpoints.length) {
            index = fbIndex + 1;
        }
    }
    if (index < 0 && Number.isFinite(Number(turn))) {
        const targetTurn = Number(turn);
        for (let i = checkpoints.length - 1; i >= 0; i--) {
            if (checkpoints[i].turn <= targetTurn) { index = i; break; }
        }
        if (index < 0) index = 0;
    }
    if (index < 0) return { state: { ...base, entries: clone(base.entries || []) }, rolledBack: false };
    const checkpoint = checkpoints[index];
    const targetTurn = Number.isFinite(Number(turn)) ? Math.max(0, Math.round(Number(turn))) : Number(checkpoint.turn) || 0;
    const nextLastTurn = Math.min(Number(base.lastTurn) || 0, Number(checkpoint.turn) || 0, targetTurn);
    return {
        state: {
            ...base,
            entries: clone(checkpoint.entries || []),
            lastTurn: nextLastTurn,
            checkpoints: checkpoints.slice(0, index + 1),
            updatedAt: new Date().toISOString(),
        },
        rolledBack: true,
    };
}

/** Return a detached state snapshot safe to persist. */
export function serializeState(state) {
    return clone({
        version: STATE_VERSION,
        branchKey: state?.branchKey || '',
        entries: state?.entries || [],
        checkpoints: state?.checkpoints || [],
        overlay: state?.overlay || createEmptyOverlay(),
        lastTurn: state?.lastTurn || 0,
        updatedAt: new Date().toISOString(),
    });
}
