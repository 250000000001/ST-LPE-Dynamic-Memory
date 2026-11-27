import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createController,
    getFallbackTurn,
    readSettings,
    renderEntryRows,
    settingsHtml,
    escapeHtml,
} from '../index.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

test('index module exports a safe standalone surface without SillyTavern', () => {
    assert.equal(typeof createController, 'function');
    assert.equal(typeof getFallbackTurn, 'function');
    assert.equal(typeof renderEntryRows, 'function');
    assert.equal(typeof settingsHtml, 'function');
    assert.equal(typeof escapeHtml, 'function');
    const settings = readSettings();
    assert.equal(settings.maxEntries, DEFAULT_SETTINGS.maxEntries);
    assert.equal(getFallbackTurn(), 0);
});
