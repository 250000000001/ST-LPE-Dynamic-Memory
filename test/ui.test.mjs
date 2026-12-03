import test from 'node:test';
import assert from 'node:assert/strict';

import { createEntry, pinEntry } from '../src/entries.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/settings.js';
import { entryCounts, renderEntryRows, settingsHtml, escapeHtml } from '../src/ui.js';
import { attachControlCenter, shortcutHtml } from '../index.js';

let counter = 0;
const idFactory = () => `dm_${++counter}`;

test('settings panel renders scoped controls, add form, and bounded defaults', () => {
    const settings = sanitizeSettings(DEFAULT_SETTINGS);
    const html = settingsHtml({ settings, entries: [], currentTurn: 4, userName: 'Isolde' });
    assert.match(html, /id="lpe_dm_settings"/);
    assert.match(html, /class="lpe-dm"/);
    assert.match(html, /lpe-dm-nums/);
    assert.match(html, /✦/);
    assert.match(html, /id="lpe_dm_add_title"/);
    assert.match(html, /id="lpe_dm_add_summary"/);
    assert.match(html, /id="lpe_dm_add_keywords"/);
    assert.match(html, /id="lpe_dm_decay_rate"/);
    assert.match(html, /id="lpe_dm_max_entries"/);
    assert.match(html, /id="lpe_dm_max_chars"/);
    assert.match(html, /No dynamic lore yet/);
});

test('entry rows expose lifecycle actions, salience bars, and persona hint', () => {
    const entries = [
        createEntry({
            title: 'Northgate Rumor',
            summary: 'Smugglers bribe the watch.',
            keywords: 'smugglers',
            category: 'rumor',
            salience: 0.42,
        }, { idFactory }),
        pinEntry(createEntry({
            title: 'Pinned Fact',
            summary: 'The duke is dead.',
        }, { idFactory })),
        createEntry({
            title: 'Isolde',
            summary: 'Player lore.',
            salience: 0.1,
        }, { idFactory }),
    ];
    const rows = renderEntryRows(entries, { currentTurn: 5, userName: 'Isolde' });
    assert.match(rows, /Northgate Rumor/);
    assert.match(rows, /data-dm-action="archive"/);
    assert.match(rows, /data-dm-action="pin"/);
    assert.match(rows, /data-dm-action="unpin"/);
    assert.match(rows, /data-dm-action="delete"/);
    assert.match(rows, /lpe-dm-bar/);
    assert.match(rows, /persona/);
    assert.match(rows, /42%/);

    const counts = entryCounts(entries);
    assert.equal(counts.total, 3);
    assert.equal(counts.pinned, 1);
    assert.equal(counts.dormant, 2);
});

test('escapeHtml and archived action rendering are safe', () => {
    assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
    const archived = createEntry({ title: 'Archived', summary: 'Sleeping.' }, { idFactory });
    archived.state = 'archived';
    const rows = renderEntryRows([archived], { currentTurn: 1, userName: '' });
    assert.match(rows, /data-dm-action="restore"/);
    assert.doesNotMatch(rows, /data-dm-action="archive"/);
});

test('Control Center registration and slim shortcut output integrate cleanly', () => {
    const html = shortcutHtml({ settings: { enabled: true }, counts: { total: 4, dormant: 1 }, currentTurn: 7 });
    assert.match(html, /id="lpe_dm_cc_shortcut"/);
    assert.match(html, /id="lpe_dm_open_cc_btn"/);
    assert.match(html, /4 entries · 1 dormant · turn 7/);

    const registeredTabs = [];
    const prevApi = globalThis.__lpeApi;
    globalThis.__lpeApi = {
        registerControlCenterTab: (spec) => {
            registeredTabs.push(spec);
            return true;
        },
    };
    try {
        assert.equal(attachControlCenter(), true);
        assert.equal(registeredTabs.length, 1);
        assert.equal(registeredTabs[0].id, 'dynamic-memory');
        assert.equal(registeredTabs[0].railTab, 'narrative');
        assert.equal(registeredTabs[0].railLabel, 'Memory');
    } finally {
        if (prevApi === undefined) delete globalThis.__lpeApi;
        else globalThis.__lpeApi = prevApi;
    }
});
