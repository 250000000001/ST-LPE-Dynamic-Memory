/**
 * Deterministic salience decay and reactivation.
 */

import { applyLifecycle, clamp01 } from './entries.js';

/** Decay one unpinned entry over a number of turns, preserving archived state. */
export function decayEntry(entry, {
    turns = 1,
    settings = {},
    currentTurn = null,
} = {}) {
    if (!entry || entry.state === 'archived') return entry;
    const delta = Math.max(0, Math.round(Number(turns) || 0));
    if (!delta) return entry;
    if (entry.pinned) {
        return {
            ...entry,
            state: 'pinned',
            salience: Math.max(entry.salience, 0.8),
            lastDecayTurn: Number.isFinite(Number(currentTurn)) ? Math.round(Number(currentTurn)) : entry.lastDecayTurn,
        };
    }
    const rate = Math.min(0.99, Math.max(0.5, Number(entry.decayRate) || Number(settings.decayRate) || 0.82));
    const salience = clamp01(Number(entry.salience) * Math.pow(rate, delta));
    return applyLifecycle({
        ...entry,
        salience,
        missCount: Math.max(0, Math.round(Number(entry.missCount) || 0) + delta),
        lastDecayTurn: Number.isFinite(Number(currentTurn)) ? Math.round(Number(currentTurn)) : entry.lastDecayTurn,
    }, settings);
}

/** Reactivate an entry after a keyword/context hit. Manual archives stay inert. */
export function reactivateEntry(entry, {
    match = null,
    settings = {},
    currentTurn = 0,
} = {}) {
    if (!entry || entry.state === 'archived') return entry;
    const matchBoost = Number(settings.matchBoost ?? 0.35);
    const contextBoost = Number(settings.contextBoost ?? 0.2);
    const keywordHits = Math.max(0, Number(match?.keywordHits) || 0);
    const contextHits = Math.max(0, Number(match?.contextHits) || 0);
    if (!keywordHits && !contextHits) {
        return applyLifecycle({
            ...entry,
            pinned: Boolean(entry.pinned),
        }, settings);
    }
    const baseBoost = keywordHits > 0 ? matchBoost : contextBoost;
    const gain = baseBoost + Math.min(0.4, keywordHits * 0.08 + contextHits * Math.max(0.04, contextBoost * 0.6));
    const salience = clamp01((Number(entry.salience) || 0) + gain);
    return applyLifecycle({
        ...entry,
        salience,
        pinned: Boolean(entry.pinned),
        hitCount: Math.max(0, Math.round(Number(entry.hitCount) || 0) + 1),
        lastMatchedTurn: Math.round(Number(currentTurn) || 0),
    }, settings);
}

/** Mark an entry as used in the injected prompt. */
export function markUsed(entry, { currentTurn = 0 } = {}) {
    if (!entry) return entry;
    return {
        ...entry,
        lastUsedTurn: Math.round(Number(currentTurn) || 0),
        salience: clamp01((Number(entry.salience) || 0) + 0.04),
    };
}

/** Apply decay from one turn to another. */
export function advanceEntries(entries, {
    fromTurn = 0,
    toTurn = 0,
    settings = {},
} = {}) {
    const delta = Math.max(0, Math.round(Number(toTurn) || 0) - Math.round(Number(fromTurn) || 0));
    if (!delta) return Array.isArray(entries) ? entries : [];
    return (entries || []).map((entry) => decayEntry(entry, {
        turns: delta,
        settings,
        currentTurn: toTurn,
    }));
}
