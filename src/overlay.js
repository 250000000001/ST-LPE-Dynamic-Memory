/**
 * Branch-local worldbook overlay.
 *
 * The overlay never edits SillyTavern world-info books. Proposed changes
 * (add / update / disable) carry their source turns, wait for review, and once
 * accepted become ordinary Dynamic Memory entries (source: 'overlay') so the
 * existing selector and bounded injection serve them. Every acceptance records
 * an undo step. Summaries that MemoryBooks already holds are treated as
 * duplicates and skipped.
 */

import { normalizeCategory, normalizeTerms, sanitizeText } from './entries.js';

export const OVERLAY_OPS = Object.freeze(['add', 'update', 'disable']);
export const PROPOSAL_STATUSES = Object.freeze(['pending', 'accepted', 'rejected']);
const MAX_PROPOSALS = 100;
const MAX_UNDO = 50;
const MAX_SOURCE_TURNS = 12;
const DUPLICATE_SIMILARITY = 0.85;
let proposalCounter = 0;

function clone(value) {
    return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

export function createEmptyOverlay() {
    return { proposals: [], undo: [], migratedAt: null };
}

/** Normalized text used for duplicate detection. */
export function fingerprintText(...parts) {
    return parts.map((p) => String(p ?? '')).join(' ')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function tokenSet(text) {
    return new Set(fingerprintText(text).split(' ').filter((t) => t.length > 1));
}

/** Jaccard similarity of word sets. */
export function textSimilarity(a, b) {
    const x = tokenSet(a);
    const y = tokenSet(b);
    if (!x.size || !y.size) return 0;
    let shared = 0;
    for (const t of x) if (y.has(t)) shared += 1;
    return shared / (x.size + y.size - shared);
}

/** True when `summary` matches (or is contained in) any MemoryBooks summary. */
export function isDuplicateOfMemoryBook(summary, memorySummaries = []) {
    const fp = fingerprintText(summary);
    if (!fp) return false;
    for (const raw of memorySummaries || []) {
        const other = fingerprintText(typeof raw === 'string' ? raw : (raw?.summary ?? raw?.content ?? ''));
        if (!other) continue;
        if (other === fp || (fp.length > 24 && other.includes(fp))) return true;
        if (textSimilarity(fp, other) >= DUPLICATE_SIMILARITY) return true;
    }
    return false;
}

export function normalizeSourceTurns(raw) {
    const list = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? [] : [raw]);
    const out = [];
    for (const item of list) {
        const n = Number(item);
        if (!Number.isFinite(n) || n < 0) continue;
        const turn = Math.round(n);
        if (!out.includes(turn)) out.push(turn);
        if (out.length >= MAX_SOURCE_TURNS) break;
    }
    return out.sort((a, b) => a - b);
}

function makeProposalId(idFactory) {
    if (typeof idFactory === 'function') {
        const id = sanitizeText(idFactory('op'), 120).replace(/[^a-zA-Z0-9_.:-]+/g, '_');
        if (id) return id;
    }
    proposalCounter += 1;
    return `op_${Date.now().toString(36)}_${proposalCounter.toString(36)}`;
}

export function normalizeProposal(raw, { idFactory = null } = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const op = OVERLAY_OPS.includes(raw.op) ? raw.op : 'add';
    const targetId = sanitizeText(raw.targetId, 120);
    const title = sanitizeText(raw.title, 160);
    const summary = sanitizeText(raw.summary ?? raw.content);
    if (op === 'add' && (!title || !summary)) return null;
    if (op !== 'add' && !targetId) return null;
    if (op === 'update' && !title && !summary && raw.keywords === undefined) return null;
    return {
        id: sanitizeText(raw.id, 120) || makeProposalId(idFactory),
        op,
        targetId,
        title,
        summary,
        keywords: normalizeTerms(raw.keywords ?? raw.keys),
        tags: normalizeTerms(raw.tags, { lowercase: true }),
        category: normalizeCategory(raw.category),
        sourceTurns: normalizeSourceTurns(raw.sourceTurns ?? raw.sourceTurn),
        status: PROPOSAL_STATUSES.includes(raw.status) ? raw.status : 'pending',
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
        resolvedAt: typeof raw.resolvedAt === 'string' ? raw.resolvedAt : null,
    };
}

export function normalizeOverlay(raw, { idFactory = null } = {}) {
    if (!raw || typeof raw !== 'object') return createEmptyOverlay();
    const proposals = [];
    const seen = new Set();
    for (const item of Array.isArray(raw.proposals) ? raw.proposals : []) {
        const p = normalizeProposal(item, { idFactory });
        if (!p || seen.has(p.id)) continue;
        seen.add(p.id);
        proposals.push(p);
    }
    const undo = (Array.isArray(raw.undo) ? raw.undo : [])
        .filter((u) => u && typeof u === 'object' && u.proposalId && u.entryId)
        .map((u) => ({
            proposalId: String(u.proposalId),
            entryId: String(u.entryId),
            before: u.before && typeof u.before === 'object' ? clone(u.before) : null,
            at: typeof u.at === 'string' ? u.at : new Date().toISOString(),
        }))
        .slice(-MAX_UNDO);
    return {
        proposals: proposals.slice(-MAX_PROPOSALS),
        undo,
        migratedAt: typeof raw.migratedAt === 'string' ? raw.migratedAt : null,
    };
}

/**
 * Pure proposal builder. Returns { proposal } or { skipped, reason } when the
 * summary duplicates MemoryBooks, an existing entry, or a pending proposal.
 */
export function buildProposal(draft, { overlay, entries = [], memorySummaries = [], idFactory = null } = {}) {
    const proposal = normalizeProposal({ ...draft, status: 'pending' }, { idFactory });
    if (!proposal) return { skipped: true, reason: 'invalid' };
    if (proposal.op !== 'disable' && proposal.summary
        && isDuplicateOfMemoryBook(proposal.summary, memorySummaries)) {
        return { skipped: true, reason: 'memorybooks-duplicate' };
    }
    const same = (a, b) => textSimilarity(`${a.title} ${a.summary}`, `${b.title} ${b.summary}`) >= DUPLICATE_SIMILARITY;
    if (proposal.op === 'add') {
        const dup = entries.find((e) => e.state !== 'archived' && same(e, proposal));
        if (dup) return { skipped: true, reason: 'entry-duplicate', duplicateOf: dup.id };
    }
    const pendingDup = (overlay?.proposals || []).find((p) => p.status === 'pending'
        && p.op === proposal.op && p.targetId === proposal.targetId && same(p, proposal));
    if (pendingDup) return { skipped: true, reason: 'proposal-duplicate', duplicateOf: pendingDup.id };
    return { proposal };
}
