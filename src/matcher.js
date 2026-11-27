/**
 * Deterministic keyword / entity / location matching for dynamic lore entries.
 */

import { isPlayerPersonaName, normalizeNameKey, sanitizeText } from './entries.js';

const SPLIT = /[\s/|、,，;；·・:：()（）【】[\]「」『』<>《》"'“”‘’!！?？.。\-_]+/u;
const STOPWORDS = new Set([
    'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'any', 'can', 'had', 'her', 'was',
    'one', 'our', 'out', 'day', 'get', 'has', 'him', 'his', 'how', 'its', 'may', 'new', 'now',
    'old', 'see', 'two', 'who', 'did', 'let', 'put', 'say', 'she', 'too', 'use', 'way', 'why',
    'with', 'from', 'that', 'this', 'they', 'have', 'will', 'what', 'when', 'where', 'which',
    'there', 'their', 'about', 'into', 'over', 'after', 'under', 'between', 'through', 'during',
    'before', 'without', 'within', 'along', 'following', 'across', 'behind', 'beyond', 'plus',
    'except', 'around', 'down', 'near', 'upon', 'some', 'such', 'than', 'then', 'them', 'these',
    'those', 'very', 'just', 'also', 'more', 'most', 'other', 'only', 'same', 'each', 'been',
    'were', 'being', 'would', 'could', 'should', 'lore', 'rumor', 'news', 'note', 'event',
]);

function isCjkText(text) {
    return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(text);
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function usefulTerm(term, { fromTitle = false } = {}) {
    const text = String(term ?? '').trim();
    if (!text) return false;
    const lower = text.toLocaleLowerCase();
    if (fromTitle && STOPWORDS.has(lower)) return false;
    const chars = [...text];
    if (isCjkText(text)) return chars.length >= 1;
    if (fromTitle) return chars.length >= 3;
    return chars.length >= 2;
}

/** Filter out the active player persona and generic self labels from matching. */
export function filterPersonaTerms(terms, userName = '') {
    const userKey = normalizeNameKey(userName);
    const userTokens = new Set(
        userKey && userKey !== '{{user}}'
            ? userKey.split(SPLIT).map((part) => part.trim()).filter((part) => part.length >= 2)
            : [],
    );
    const out = [];
    const seen = new Set();
    for (const rawTerm of terms || []) {
        const term = String(rawTerm ?? '').trim();
        if (!usefulTerm(term)) continue;
        if (isPlayerPersonaName(term, userName)) continue;
        const key = normalizeNameKey(term);
        if (!key || /^(?:you|player|pc|user|\{\{user\}\})$/i.test(key)) continue;
        const stripped = key.replace(/[’']s$/i, '').trim();
        if (userTokens.has(key) || (stripped && userTokens.has(stripped))) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(term);
    }
    return out;
}

/** Extract title words plus explicit keywords/tags for an entry. */
export function extractEntryTerms(entry, { userName = '' } = {}) {
    const terms = [];
    const push = (value) => {
        if (Array.isArray(value)) {
            for (const item of value) push(item);
            return;
        }
        if (typeof value !== 'string') return;
        for (const part of value.split(/[,|;]+/)) {
            const text = sanitizeText(part, 80);
            if (text && usefulTerm(text)) terms.push(text);
        }
    };
    push(entry?.keywords);
    push(entry?.tags);
    const fullTitle = sanitizeText(entry?.title, 160);
    if (fullTitle && usefulTerm(fullTitle, { fromTitle: true }) && !isPlayerPersonaName(fullTitle, userName)) {
        for (const part of fullTitle.split(SPLIT)) {
            if (usefulTerm(part, { fromTitle: true })) terms.push(part);
        }
    }
    return filterPersonaTerms(terms, userName);
}

/** Build the current text used for lore reactivation from recent story + input. */
export function buildMatchText({ messages = [], userInput = '', scanRecentMessages = 4 } = {}) {
    const recent = (Array.isArray(messages) ? messages : [])
        .filter((message) => {
            const text = String(message?.content ?? message?.mes ?? message ?? '');
            return !text.includes('<lpe_dynamic_memory>');
        })
        .slice(-Math.max(1, Math.round(Number(scanRecentMessages) || 4)))
        .map((message) => String(message?.content ?? message?.mes ?? message ?? ''));
    return [userInput ?? '', ...recent].join('\n').trim();
}

function addName(terms, value) {
    if (typeof value !== 'string') return;
    const key = sanitizeText(value, 160);
    if (!key) return;
    terms.add(key);
    for (const part of key.split(SPLIT)) {
        if (usefulTerm(part)) terms.add(part);
    }
}

/** Collect names/places from LPE state without importing LPE internals. */
export function collectContextTerms(lpeState, { userName = '' } = {}) {
    const terms = new Set();
    if (!lpeState || typeof lpeState !== 'object') return terms;
    const world = lpeState.world && typeof lpeState.world === 'object' ? lpeState.world : {};
    for (const key of ['loc', 'room', 'region', 'zone', 'area', 'district']) addName(terms, world[key]);
    for (const key of ['onscreen', 'offscreen_agendas', 'entity_state']) {
        const list = lpeState[key];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            for (const field of ['name', 'loc', 'location', 'zone', 'room']) addName(terms, item[field]);
        }
    }
    const locations = lpeState.locations;
    if (Array.isArray(locations)) {
        for (const loc of locations) {
            if (!loc || typeof loc !== 'object') continue;
            for (const field of ['name', 'id', 'label', 'title', 'room', 'zone']) addName(terms, loc[field]);
        }
    } else if (locations && typeof locations === 'object') {
        for (const [id, loc] of Object.entries(locations)) {
            addName(terms, id);
            if (loc && typeof loc === 'object') {
                for (const field of ['name', 'label', 'title', 'room', 'zone']) addName(terms, loc[field]);
            }
        }
    }
    const inventory = lpeState.inv ?? lpeState.inventory;
    if (Array.isArray(inventory)) {
        for (const item of inventory) {
            if (typeof item === 'string') addName(terms, item);
            else if (item && typeof item === 'object') addName(terms, item.name ?? item.label);
        }
    }
    return new Set(filterPersonaTerms([...terms], userName));
}

function textContainsTerm(haystackLower, termLower) {
    if (!haystackLower || !termLower) return false;
    if (isCjkText(termLower)) return haystackLower.includes(termLower);
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(termLower)}(?![\\p{L}\\p{N}_])`, 'u');
    return pattern.test(haystackLower);
}

/** Score one entry against current text and LPE context. */
export function matchEntry(entry, {
    text = '',
    contextTerms = new Set(),
    userName = '',
} = {}) {
    const terms = extractEntryTerms(entry, { userName });
    if (!terms.length) return { matched: false, keywordHits: 0, contextHits: 0, score: 0, terms };
    const haystack = String(text ?? '').toLocaleLowerCase();
    const rawContext = contextTerms instanceof Set ? [...contextTerms] : (contextTerms || []);
    const filteredContext = filterPersonaTerms(rawContext, userName);
    const contextLower = new Set(filteredContext.map((term) => String(term).toLocaleLowerCase()));
    let keywordHits = 0;
    let contextHits = 0;
    for (const term of terms) {
        const lower = term.toLocaleLowerCase();
        if (textContainsTerm(haystack, lower)) keywordHits += 1;
        if (contextLower.has(lower)) contextHits += 1;
    }
    const score = keywordHits * 2 + contextHits * 1.5;
    return {
        matched: keywordHits > 0 || contextHits > 0,
        keywordHits,
        contextHits,
        score,
        terms,
    };
}
