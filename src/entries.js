/**
 * Dynamic lorebook entry schema and lifecycle.
 *
 * Entries are lightweight background lore records owned by this companion
 * extension. They never clone or rewrite SillyTavern world-info books.
 */

export const CATEGORIES = Object.freeze(['lore', 'rumor', 'news', 'note', 'event']);
export const STATES = Object.freeze(['pinned', 'active', 'dormant', 'archived']);

const MAX_TITLE = 160;
const MAX_SUMMARY = 4000;
const MAX_TERM = 80;
const MAX_TERMS = 24;
let idCounter = 0;

export function clamp01(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
}

/** Same whitespace/bracket-insensitive comparison used by LPE. */
export function normalizeNameKey(name) {
    return String(name ?? '')
        .trim()
        .replace(/^\[(.*)\]$/, '$1')
        .replace(/\s+/g, ' ')
        .toLowerCase();
}

/** Exclude the human player / active user persona from generic lore matching. */
export function isPlayerPersonaName(candidate, userName = '') {
    const key = normalizeNameKey(candidate);
    if (!key) return false;
    if (/^(?:you|player|pc|user|\{\{user\}\})$/i.test(key)) return true;
    const userKey = normalizeNameKey(userName);
    if (!userKey || userKey === '{{user}}') return false;
    if (key === userKey) return true;
    const stripped = key
        .replace(/\s*\((?:you|player|pc|user)\)\s*$/i, '')
        .replace(/[’']s$/i, '')
        .trim();
    return Boolean(stripped && stripped === userKey);
}

export function sanitizeText(value, maxLength = MAX_SUMMARY) {
    return String(value ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .trim()
        .slice(0, maxLength);
}

export function normalizeTerms(raw, { lowercase = false } = {}) {
    const out = [];
    const seen = new Set();
    const push = (value) => {
        if (Array.isArray(value)) {
            for (const item of value) push(item);
            return;
        }
        if (typeof value !== 'string') return;
        for (const part of value.split(/[,|;]+/)) {
            const term = sanitizeText(part, MAX_TERM);
            const key = lowercase ? term.toLowerCase() : term;
            if (!term || seen.has(key)) continue;
            seen.add(key);
            out.push(key);
            if (out.length >= MAX_TERMS) return;
        }
    };
    push(raw);
    return out;
}

export function normalizeCategory(value) {
    const category = String(value ?? '').trim().toLowerCase();
    return CATEGORIES.includes(category) ? category : 'lore';
}

export function normalizeIdFactory(factory) {
    if (typeof factory === 'function') return factory;
    return (prefix = 'dm') => {
        idCounter += 1;
        return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
    };
}

function makeId(idFactory) {
    const make = normalizeIdFactory(idFactory);
    const value = sanitizeText(make('dm'), 120).replace(/[^a-zA-Z0-9_.:-]+/g, '_');
    return value || `dm_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

/** Create a fresh dynamic-lore entry. Throws when required fields are missing. */
export function createEntry(draft = {}, {
    currentTurn = 0,
    branchKey = '',
    idFactory = null,
    defaultDecayRate = 0.82,
    activeThreshold = 0.5,
    dormantThreshold = 0.25,
    archiveThreshold = 0.08,
} = {}) {
    const title = sanitizeText(draft.title, MAX_TITLE);
    if (!title) throw new Error('Entry title is required.');
    const summary = sanitizeText(draft.summary ?? draft.content ?? draft.description);
    if (!summary) throw new Error('Entry summary is required.');
    const nowTurn = Math.max(0, Math.round(Number(currentTurn) || 0));
    const salience = clamp01(draft.salience ?? draft.initialSalience ?? 1);
    const entry = {
        id: sanitizeText(draft.id, 120) || makeId(idFactory),
        title,
        summary,
        keywords: normalizeTerms(draft.keywords ?? draft.keys),
        tags: normalizeTerms(draft.tags ?? draft.labels, { lowercase: true }),
        category: normalizeCategory(draft.category ?? draft.kind),
        state: 'active',
        pinned: Boolean(draft.pinned),
        salience,
        decayRate: Math.min(0.99, Math.max(0.5, Number(draft.decayRate) || defaultDecayRate)),
        createdAtTurn: nowTurn,
        updatedAtTurn: nowTurn,
        lastDecayTurn: nowTurn,
        lastMatchedTurn: null,
        lastUsedTurn: null,
        hitCount: 0,
        missCount: 0,
        branchKey: String(branchKey || ''),
        createdAt: new Date().toISOString(),
        source: draft.source === 'overlay' ? 'overlay' : 'manual',
        ...overlayFields(draft),
    };
    return applyLifecycle(entry, { activeThreshold, dormantThreshold, archiveThreshold });
}

/** Provenance kept on overlay entries: proposal id and source turns. */
function overlayFields(raw) {
    if (raw?.source !== 'overlay') return {};
    const turns = (Array.isArray(raw.sourceTurns) ? raw.sourceTurns : [])
        .map((t) => Math.round(Number(t))).filter((t) => Number.isFinite(t) && t >= 0).slice(0, 12);
    return { proposalId: sanitizeText(raw.proposalId, 120), sourceTurns: turns };
}

/** Normalize a persisted entry, returning null for unusable records. */
export function normalizeEntry(raw, {
    currentTurn = 0,
    branchKey = '',
    idFactory = null,
    defaultDecayRate = 0.82,
    activeThreshold = 0.5,
    dormantThreshold = 0.25,
    archiveThreshold = 0.08,
} = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const title = sanitizeText(raw.title, MAX_TITLE);
    const summary = sanitizeText(raw.summary ?? raw.content ?? raw.description);
    if (!title || !summary) return null;
    const nowTurn = Math.max(0, Math.round(Number(currentTurn) || 0));
    const entry = {
        id: sanitizeText(raw.id, 120) || makeId(idFactory),
        title,
        summary,
        keywords: normalizeTerms(raw.keywords ?? raw.keys),
        tags: normalizeTerms(raw.tags ?? raw.labels, { lowercase: true }),
        category: normalizeCategory(raw.category ?? raw.kind),
        state: STATES.includes(raw.state) ? raw.state : 'active',
        pinned: Boolean(raw.pinned),
        salience: clamp01(raw.salience ?? 1),
        decayRate: Math.min(0.99, Math.max(0.5, Number(raw.decayRate) || defaultDecayRate)),
        createdAtTurn: Math.max(0, Math.round(Number(raw.createdAtTurn) || nowTurn)),
        updatedAtTurn: Math.max(0, Math.round(Number(raw.updatedAtTurn) || nowTurn)),
        lastDecayTurn: Math.max(0, Math.round(Number(raw.lastDecayTurn) || nowTurn)),
        lastMatchedTurn: Number.isFinite(Number(raw.lastMatchedTurn)) ? Math.round(Number(raw.lastMatchedTurn)) : null,
        lastUsedTurn: Number.isFinite(Number(raw.lastUsedTurn)) ? Math.round(Number(raw.lastUsedTurn)) : null,
        hitCount: Math.max(0, Math.round(Number(raw.hitCount) || 0)),
        missCount: Math.max(0, Math.round(Number(raw.missCount) || 0)),
        branchKey: String(raw.branchKey || branchKey || ''),
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
        source: ['import', 'overlay'].includes(raw.source) ? raw.source : 'manual',
        ...overlayFields(raw),
    };
    if (entry.state === 'archived') return entry;
    return applyLifecycle(entry, { activeThreshold, dormantThreshold, archiveThreshold });
}

/** Apply pinned/active/dormant/archived lifecycle from salience and manual flags. */
export function applyLifecycle(entry, settings = {}) {
    if (!entry) return entry;
    if (entry.state === 'archived' && !entry.pinned) return { ...entry, state: 'archived', pinned: false };
    if (entry.pinned) return { ...entry, pinned: true, state: 'pinned', salience: Math.max(entry.salience, 0.8) };
    const activeThreshold = Number(settings.activeThreshold ?? 0.5);
    const dormantThreshold = Number(settings.dormantThreshold ?? 0.25);
    const archiveThreshold = Number(settings.archiveThreshold ?? 0.08);
    let state = 'active';
    if (entry.salience <= archiveThreshold) state = 'archived';
    else if (entry.salience <= dormantThreshold) state = 'dormant';
    else if (entry.salience < activeThreshold) state = 'dormant';
    return { ...entry, pinned: false, state };
}

export function pinEntry(entry) {
    if (!entry) return entry;
    return { ...entry, pinned: true, state: 'pinned', salience: Math.max(entry.salience, 0.8) };
}

export function unpinEntry(entry, settings = {}) {
    if (!entry) return entry;
    return applyLifecycle({ ...entry, pinned: false, state: 'active' }, settings);
}

export function archiveEntry(entry) {
    if (!entry) return entry;
    return { ...entry, pinned: false, state: 'archived', salience: 0 };
}

export function restoreEntry(entry, settings = {}) {
    if (!entry) return entry;
    const activeThreshold = Number(settings.activeThreshold ?? 0.5);
    return applyLifecycle({
        ...entry,
        pinned: false,
        state: 'active',
        salience: Math.max(activeThreshold + 0.05, Number(entry.salience) || 0),
    }, settings);
}

export function updateEntry(entry, patch = {}, { currentTurn = 0, settings = {} } = {}) {
    if (!entry) return entry;
    const next = { ...entry };
    if (patch.title !== undefined) {
        const title = sanitizeText(patch.title, MAX_TITLE);
        if (title) next.title = title;
    }
    if (patch.summary !== undefined || patch.content !== undefined) {
        const summary = sanitizeText(patch.summary ?? patch.content);
        if (summary) next.summary = summary;
    }
    if (patch.keywords !== undefined || patch.keys !== undefined) {
        next.keywords = normalizeTerms(patch.keywords ?? patch.keys);
    }
    if (patch.tags !== undefined) next.tags = normalizeTerms(patch.tags, { lowercase: true });
    if (patch.category !== undefined) next.category = normalizeCategory(patch.category);
    if (patch.salience !== undefined) next.salience = clamp01(patch.salience);
    if (patch.decayRate !== undefined) next.decayRate = Math.min(0.99, Math.max(0.5, Number(patch.decayRate) || next.decayRate));
    next.updatedAtTurn = Math.max(0, Math.round(Number(currentTurn) || next.updatedAtTurn || 0));
    return applyLifecycle(next, settings);
}

export function sortEntries(entries = []) {
    const rank = { pinned: 0, active: 1, dormant: 2, archived: 3 };
    return [...entries].sort((a, b) => {
        const stateDelta = (rank[a.state] ?? 9) - (rank[b.state] ?? 9);
        if (stateDelta) return stateDelta;
        return (Number(b.salience) || 0) - (Number(a.salience) || 0);
    });
}
