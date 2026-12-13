/**
 * Scoped settings-panel rendering for ST-LPE-Dynamic-Memory.
 */

import { CATEGORIES, isPlayerPersonaName } from './entries.js';

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function categoryOptions(selected = 'lore') {
    return CATEGORIES.map((category) => `<option value="${category}" ${category === selected ? 'selected' : ''}>${category}</option>`).join('');
}

export function entryCounts(entries = []) {
    const counts = { pinned: 0, active: 0, dormant: 0, archived: 0, total: 0 };
    for (const entry of entries) {
        counts.total += 1;
        if (Object.hasOwn(counts, entry.state)) counts[entry.state] += 1;
    }
    return counts;
}

function saliencePercent(entry) {
    return Math.max(0, Math.min(100, Math.round((Number(entry.salience) || 0) * 100)));
}

export function renderEntryRows(entries = [], { currentTurn = 0, userName = '' } = {}) {
    if (!entries.length) {
        return '<div class="lpe-dm-empty">No dynamic lore yet. Add background lore, rumors, news, or notes below.</div>';
    }
    return entries.map((entry) => {
        const pct = saliencePercent(entry);
        const archived = entry.state === 'archived';
        const pinned = entry.pinned || entry.state === 'pinned';
        const lastUsed = Number.isFinite(Number(entry.lastUsedTurn)) ? Number(entry.lastUsedTurn) : null;
        const age = lastUsed === null ? 'never' : `${Math.max(0, Number(currentTurn) - lastUsed)} turn(s) ago`;
        const persona = isPlayerPersonaName(entry.title, userName)
            ? '<span class="lpe-dm-chip persona" title="Player persona terms are excluded from matching">persona</span>'
            : '';
        return `
            <div class="lpe-dm-row" data-dm-id="${escapeHtml(entry.id)}">
                <div class="lpe-dm-row-head">
                    <span class="lpe-dm-chip cat">${escapeHtml(entry.category)}</span>
                    <span class="lpe-dm-row-title">${escapeHtml(entry.title)}</span>
                    <span class="lpe-dm-chip state ${escapeHtml(entry.state)}">${escapeHtml(entry.state)}</span>
                    ${persona}
                    <span class="lpe-dm-salience lpe-dm-nums">${pct}%</span>
                </div>
                <div class="lpe-dm-bar"><span style="width:${pct}%"></span></div>
                <div class="lpe-dm-row-meta">
                    <span>${escapeHtml(entry.summary)}</span>
                </div>
                <div class="lpe-dm-row-sub lpe-dm-nums">
                    <span>hits ${escapeHtml(entry.hitCount)}</span>
                    <span>misses ${escapeHtml(entry.missCount)}</span>
                    <span>last used ${escapeHtml(age)}</span>
                    <span>decay ${escapeHtml(Number(entry.decayRate).toFixed(2))}/turn</span>
                </div>
                <div class="lpe-dm-row-actions">
                    ${pinned
                        ? `<button type="button" class="lpe-dm-btn" data-dm-action="unpin" data-dm-id="${escapeHtml(entry.id)}">✦ Unpin</button>`
                        : `<button type="button" class="lpe-dm-btn" data-dm-action="pin" data-dm-id="${escapeHtml(entry.id)}">✦ Pin</button>`}
                    ${archived
                        ? `<button type="button" class="lpe-dm-btn" data-dm-action="restore" data-dm-id="${escapeHtml(entry.id)}">Restore</button>`
                        : `<button type="button" class="lpe-dm-btn" data-dm-action="archive" data-dm-id="${escapeHtml(entry.id)}">Archive</button>`}
                    <button type="button" class="lpe-dm-btn danger" data-dm-action="delete" data-dm-id="${escapeHtml(entry.id)}">Delete</button>
                </div>
            </div>
        `;
    }).join('');
}

/** Review list for branch-local worldbook overlay proposals. */
export function renderOverlay(overlay = null) {
    const proposals = overlay?.proposals || [];
    const pending = proposals.filter((p) => p.status === 'pending');
    const resolved = proposals.filter((p) => p.status !== 'pending').slice(-5);
    const row = (p) => {
        const turns = p.sourceTurns?.length ? `turn ${p.sourceTurns.join(', ')}` : 'no source turn';
        const id = escapeHtml(p.id);
        const actions = p.status === 'pending'
            ? `<button type="button" class="lpe-dm-btn primary" data-dm-overlay="accept" data-dm-id="${id}">Accept</button>
               <button type="button" class="lpe-dm-btn danger" data-dm-overlay="reject" data-dm-id="${id}">Reject</button>`
            : '';
        return `
            <div class="lpe-dm-row lpe-dm-proposal" data-dm-proposal="${id}">
                <div class="lpe-dm-row-head">
                    <span class="lpe-dm-chip cat">${escapeHtml(p.op)}</span>
                    <span class="lpe-dm-row-title">${escapeHtml(p.title || p.targetId)}</span>
                    <span class="lpe-dm-chip state ${escapeHtml(p.status)}">${escapeHtml(p.status)}</span>
                </div>
                <div class="lpe-dm-row-meta"><span>${escapeHtml(p.summary)}</span></div>
                <div class="lpe-dm-row-sub lpe-dm-nums"><span>source: ${escapeHtml(turns)}</span></div>
                <div class="lpe-dm-row-actions">${actions}</div>
            </div>`;
    };
    const body = [...pending, ...resolved].map(row).join('')
        || '<div class="lpe-dm-empty">No proposed changes. Proposals from this branch appear here for review.</div>';
    return `
        <div class="lpe-dm-overlay-head">
            <strong>Worldbook overlay</strong>
            <span class="lpe-dm-count lpe-dm-nums">${pending.length} pending · undo ${Number(overlay?.undoDepth) || 0}</span>
            <button type="button" class="lpe-dm-btn" data-dm-overlay="undo">Undo last</button>
            <button type="button" class="lpe-dm-btn" data-dm-overlay="migrate"${overlay?.migratedAt ? ' disabled' : ''}>Migrate legacy entries</button>
        </div>
        ${body}`;
}

export function settingsHtml({ settings, entries = [], currentTurn = 0, userName = '', overlay = null } = {}) {
    const counts = entryCounts(entries);
    const rows = renderEntryRows(entries, { currentTurn, userName });
    return `
        <div id="lpe_dm_settings" class="lpe-dm" aria-label="LPE Dynamic Memory">
            <div class="lpe-dm-head">
                <span class="lpe-dm-star" aria-hidden="true">✦</span>
                <div class="lpe-dm-titles">
                    <div class="lpe-dm-title">LPE Dynamic Memory</div>
                    <div class="lpe-dm-sub">Fading background lore · turn ${escapeHtml(currentTurn)}</div>
                </div>
                <span id="lpe_dm_count" class="lpe-dm-count lpe-dm-nums">${counts.total} entries · ${counts.dormant} dormant</span>
            </div>

            <div class="lpe-dm-settings-grid">
                <label class="lpe-dm-check">
                    <input type="checkbox" id="lpe_dm_enabled" ${settings.enabled ? 'checked' : ''} />
                    <span>Enable dynamic lorebook</span>
                </label>
                <label class="lpe-dm-check">
                    <input type="checkbox" id="lpe_dm_injection" ${settings.injectionEnabled ? 'checked' : ''} />
                    <span>Inject bounded prompt block</span>
                </label>
                <label class="lpe-dm-field">
                    <span>Decay per turn</span>
                    <input type="number" id="lpe_dm_decay_rate" class="lpe-dm-nums" min="0.5" max="0.99" step="0.01" value="${escapeHtml(settings.decayRate)}" />
                </label>
                <label class="lpe-dm-field">
                    <span>Max entries</span>
                    <input type="number" id="lpe_dm_max_entries" class="lpe-dm-nums" min="1" max="30" step="1" value="${escapeHtml(settings.maxEntries)}" />
                </label>
                <label class="lpe-dm-field">
                    <span>Max chars</span>
                    <input type="number" id="lpe_dm_max_chars" class="lpe-dm-nums" min="200" max="12000" step="100" value="${escapeHtml(settings.maxChars)}" />
                </label>
                <label class="lpe-dm-field">
                    <span>Inject depth</span>
                    <input type="number" id="lpe_dm_depth" class="lpe-dm-nums" min="0" max="100" step="1" value="${escapeHtml(settings.injectionDepth)}" />
                </label>
            </div>

            <div class="lpe-dm-add">
                <div class="lpe-dm-add-row">
                    <input type="text" id="lpe_dm_add_title" placeholder="Lore title (e.g. Northgate rumor)" maxlength="160" />
                    <select id="lpe_dm_add_category" aria-label="Lore category">${categoryOptions('lore')}</select>
                </div>
                <textarea id="lpe_dm_add_summary" rows="2" placeholder="Background lore, rumor, news, or side detail..." maxlength="4000"></textarea>
                <div class="lpe-dm-add-row">
                    <input type="text" id="lpe_dm_add_keywords" placeholder="Keywords / aliases, comma-separated" maxlength="600" />
                    <input type="text" id="lpe_dm_add_tags" placeholder="Tags/entities, comma-separated" maxlength="300" />
                    <button type="button" id="lpe_dm_add_btn" class="lpe-dm-btn primary">✦ Add Lore</button>
                </div>
            </div>

            <div id="lpe_dm_overlay" class="lpe-dm-list">${renderOverlay(overlay)}</div>
            <div id="lpe_dm_list" class="lpe-dm-list" aria-live="polite">${rows}</div>
            <div class="lpe-dm-hint">
                Unmentioned lore fades over LPE turns and resurfaces on keyword, location, or entity matches.
                Pinned entries stay in context; archived entries stay asleep until restored.
            </div>
        </div>
    `;
}
