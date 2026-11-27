/**
 * Bounded selection and prompt-block construction for dynamic lore.
 */

import { matchEntry } from './matcher.js';

export const PROMPT_HEADER = '<lpe_dynamic_memory>\n✦ Dynamic lorebook (fading memory)\n';
export const PROMPT_FOOTER = '\n</lpe_dynamic_memory>';

function lineFor(entry) {
    const summary = String(entry.summary ?? '').replace(/<\/?lpe_dynamic_memory>/gi, '').replace(/\s+/g, ' ').trim();
    return `- [${entry.category || 'lore'}] ${entry.title}: ${summary}`;
}

/** Select pinned and currently relevant entries, ranked deterministically. */
export function selectEntries(entries = [], {
    text = '',
    contextTerms = new Set(),
    userName = '',
    currentTurn = 0,
} = {}) {
    const selected = [];
    for (const entry of entries || []) {
        if (!entry || entry.state === 'archived') continue;
        const match = matchEntry(entry, { text, contextTerms, userName });
        if (entry.pinned || entry.state === 'pinned') {
            selected.push({
                entry,
                match,
                score: Number.MAX_SAFE_INTEGER,
                reason: 'pinned',
            });
            continue;
        }
        if (!match.matched) continue;
        const recency = Number.isFinite(Number(entry.lastUsedTurn))
            ? Math.max(0, 1 - Math.abs(Number(currentTurn) - Number(entry.lastUsedTurn)) / 50)
            : 0;
        selected.push({
            entry,
            match,
            score: match.score + (Number(entry.salience) || 0) * 2 + recency * 0.1,
            reason: match.keywordHits ? 'keyword' : 'context',
        });
    }
    selected.sort((a, b) => {
        if (a.reason === 'pinned' && b.reason !== 'pinned') return -1;
        if (b.reason === 'pinned' && a.reason !== 'pinned') return 1;
        if (b.score !== a.score) return b.score - a.score;
        return (Number(b.entry.salience) || 0) - (Number(a.entry.salience) || 0);
    });
    return selected;
}

/** Build a bounded prompt block and return both the block and included subset. */
export function fitSelectedToBudget(selected = [], {
    maxEntries = 8,
    maxChars = 3500,
} = {}) {
    const capEntries = Math.max(0, Math.round(Number(maxEntries) || 0));
    const capChars = Math.max(0, Math.round(Number(maxChars) || 0));
    if (!capEntries || capChars <= PROMPT_HEADER.length + PROMPT_FOOTER.length + 16) {
        return { included: [], block: '' };
    }
    const chosen = selected.slice(0, capEntries);
    if (!chosen.length) return { included: [], block: '' };
    let body = '';
    const included = [];
    for (const item of chosen) {
        const entry = item.entry || item;
        const line = lineFor(entry);
        const candidate = `${body}${line}\n`;
        if (PROMPT_HEADER.length + candidate.length + PROMPT_FOOTER.length <= capChars) {
            body = candidate;
            included.push(item);
            continue;
        }
        const available = capChars - PROMPT_HEADER.length - PROMPT_FOOTER.length - body.length - 2;
        if (available > 24) {
            body += `${line.slice(0, available)}…\n`;
            included.push(item);
        }
        break;
    }
    if (!body.trim()) return { included: [], block: '' };
    return {
        included,
        block: `${PROMPT_HEADER}${body.trimEnd()}${PROMPT_FOOTER}`,
    };
}

/** Build exactly one bounded prompt block, or '' when nothing qualifies. */
export function buildPromptBlock(selected = [], options = {}) {
    return fitSelectedToBudget(selected, options).block;
}

/** Full selection + block in one call. */
export function buildBoundedPrompt(entries, options = {}) {
    const selected = selectEntries(entries, options);
    const { included, block } = fitSelectedToBudget(selected, options);
    return { selected, included, block };
}
