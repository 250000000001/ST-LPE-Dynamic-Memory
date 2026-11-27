import test from 'node:test';
import assert from 'node:assert/strict';

import { createEntry, pinEntry } from '../src/entries.js';
import {
    buildMatchText,
    collectContextTerms,
    extractEntryTerms,
    matchEntry,
} from '../src/matcher.js';
import {
    PROMPT_HEADER,
    buildBoundedPrompt,
    buildPromptBlock,
    selectEntries,
} from '../src/selector.js';

let counter = 0;
const idFactory = () => `dm_${++counter}`;

const settings = {
    decayRate: 0.82,
    activeThreshold: 0.5,
    dormantThreshold: 0.25,
    archiveThreshold: 0.08,
};

test('keywords, title words, location and entity context reactivate lore', () => {
    const entry = createEntry({
        title: 'Northgate Rumor',
        summary: 'Smugglers bribe the watch.',
        keywords: 'smugglers, night watch',
        tags: 'harbor',
    }, { idFactory });
    const terms = extractEntryTerms(entry);
    assert.ok(terms.includes('smugglers'));
    assert.ok(terms.includes('Northgate'));

    const byKeyword = matchEntry(entry, { text: 'I ask about the SMUGGLERS.' });
    assert.equal(byKeyword.matched, true);
    assert.ok(byKeyword.keywordHits >= 1);

    const context = collectContextTerms({
        world: { loc: 'Northgate', room: 'Harbor' },
        onscreen: [{ name: 'Gate Captain' }],
        entity_state: [{ name: 'Harbor Master' }],
        locations: { dock: { name: 'Old Dock' } },
        inv: [{ name: 'Harbor Map' }],
    });
    assert.ok(context.has('Northgate'));
    assert.ok(context.has('Harbor Master'));
    const byContext = matchEntry(entry, { text: 'Nothing obvious.', contextTerms: context });
    assert.equal(byContext.matched, true);
    assert.ok(byContext.contextHits >= 1);

    const text = buildMatchText({
        messages: [{ content: 'first' }, { content: 'second' }, { content: 'third' }],
        userInput: 'latest input',
        scanRecentMessages: 2,
    });
    assert.match(text, /latest input/);
    assert.match(text, /third/);
    assert.doesNotMatch(text, /first/);
});

test('player persona terms are excluded from generic lore matching', () => {
    const entry = createEntry({
        title: 'Isolde Secret',
        summary: 'A secret about the player.',
        keywords: 'Isolde, player, {{user}}',
    }, { idFactory });
    const terms = extractEntryTerms(entry, { userName: 'Isolde' });
    assert.ok(!terms.some((term) => /isolde/i.test(term)));
    const match = matchEntry(entry, { text: 'Isolde asks about Isolde.', userName: 'Isolde' });
    assert.equal(match.matched, false);

    const multiTokenPersona = createEntry({
        title: 'Isolde Vane Secret',
        summary: 'Compound player persona tokens should be excluded.',
        keywords: 'Isolde, Vane, Isolde Vane',
    }, { idFactory });
    const multiTerms = extractEntryTerms(multiTokenPersona, { userName: 'Isolde Vane' });
    assert.ok(!multiTerms.some((term) => /isolde|vane/i.test(term)));

    const lpeContext = collectContextTerms({
        onscreen: [{ name: 'Isolde Vane' }, { name: 'Captain Vance' }],
    }, { userName: 'Isolde Vane' });
    assert.equal(lpeContext.has('Isolde'), false);
    assert.equal(lpeContext.has('Vane'), false);
    assert.equal(lpeContext.has('Captain Vance'), true);
});

test('matcher enforces word boundaries, filters title stopwords, and ignores old injected prompt blocks', () => {
    const entry = createEntry({
        title: 'Rumors of the Cat at the Inn',
        summary: 'A stray cat guards the cellar.',
        keywords: 'cat, inn',
    }, { idFactory });
    const terms = extractEntryTerms(entry);
    assert.equal(terms.includes('of'), false);
    assert.equal(terms.includes('the'), false);
    assert.equal(terms.includes('at'), false);
    assert.equal(terms.includes('cat'), true);

    const substringFalsePositive = matchEntry(entry, {
        text: 'We scatter the leaves and begin spinning yarn.',
    });
    assert.equal(substringFalsePositive.matched, false);

    const exactWordMatch = matchEntry(entry, {
        text: 'A black cat sits outside the inn.',
    });
    assert.equal(exactWordMatch.matched, true);

    const cjkEntry = createEntry({
        title: '北門の噂',
        summary: '密輸業者が夜警を買収している。',
        keywords: '北門, 密輸',
    }, { idFactory });
    assert.equal(matchEntry(cjkEntry, { text: '我々は北門へ向かう。' }).matched, true);

    const matchText = buildMatchText({
        messages: [
            { content: '<lpe_dynamic_memory>\n- [lore] Cat: old block\n</lpe_dynamic_memory>' },
            { mes: 'Plain story line without keywords.' },
        ],
        userInput: 'Hello there.',
        scanRecentMessages: 4,
    });
    assert.doesNotMatch(matchText, /<lpe_dynamic_memory>/);
    assert.match(matchText, /Plain story line/);
});

test('selection is deterministic, bounded by entries and characters, and skippable', () => {
    const pinned = pinEntry(createEntry({
        title: 'Pinned Fact',
        summary: 'The duke is dead.',
        salience: 0.9,
    }, { idFactory }));
    const match = createEntry({
        title: 'Harbor Rumor',
        summary: 'Smugglers move at midnight. '.repeat(200),
        keywords: 'smugglers',
        salience: 0.25,
    }, { idFactory });
    const irrelevant = createEntry({
        title: 'Mountain Note',
        summary: 'Snow on the pass.',
        keywords: 'mountain',
    }, { idFactory });

    const selected = selectEntries([pinned, match, irrelevant], {
        text: 'We follow the smugglers.',
        currentTurn: 4,
    });
    assert.equal(selected[0].entry.id, pinned.id);
    assert.equal(selected.some((item) => item.entry.id === match.id), true);
    assert.equal(selected.some((item) => item.entry.id === irrelevant.id), false);

    const one = buildPromptBlock(selected, { maxEntries: 1, maxChars: 3500 });
    assert.ok(one.startsWith(PROMPT_HEADER));
    assert.match(one, /Pinned Fact/);
    assert.doesNotMatch(one, /Harbor Rumor/);

    const bounded = buildPromptBlock(selected, { maxEntries: 8, maxChars: 420 });
    assert.ok(bounded.length <= 420, `block length ${bounded.length}`);
    assert.ok(bounded.endsWith('</lpe_dynamic_memory>'));

    const empty = buildBoundedPrompt([irrelevant], {
        text: 'nothing relevant here',
        maxEntries: 8,
        maxChars: 3500,
    });
    assert.equal(empty.block, '');
    assert.deepEqual(empty.selected, []);
});
