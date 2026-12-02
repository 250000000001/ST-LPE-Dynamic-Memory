/**
 * ST-LPE-Dynamic-Memory
 *
 * Standalone companion sub-extension for Lapis Philosophorum Engine (LPE).
 * Owns slow-moving dynamic lore, deterministic salience decay, contextual
 * resurfacing, and one bounded prompt block. LPE remains the source of truth
 * for canonical cast, health, Atlas, turn state, and swipe isolation.
 */

import { DynamicMemoryController } from './src/controller.js';
import { createDynamicMemoryV2Bridge } from './src/v2Adapter.js';
import { isPlayerPersonaName } from './src/entries.js';
import { sanitizeSettings } from './src/settings.js';
import { branchKeyFor, messageKey } from './src/store.js';
import { entryCounts, renderEntryRows, settingsHtml, escapeHtml } from './src/ui.js';

const MODULE_NAME = 'lpe_dynamic_memory';
const META_KEY = 'lpe_dynamic_memory';
const PROMPT_KEY = 'lpe_dynamic_memory_prompt';
const DISPLAY_TITLE = 'LPE Dynamic Memory';
const LOG_PREFIX = '[LPE-DM]';
const INJECTION_POSITION_IN_CHAT = 1;
const INJECTION_ROLE_SYSTEM = 0;

let controller = null;
const syncTimers = new Set();
let injectedBlock = '';

function getContextSafe() {
    try {
        return window.SillyTavern?.getContext?.() || {};
    } catch {
        return {};
    }
}

function getSettingsStore() {
    const ctx = getContextSafe();
    if (!ctx.extensionSettings) return sanitizeSettings({});
    if (!ctx.extensionSettings[MODULE_NAME]) {
        ctx.extensionSettings[MODULE_NAME] = sanitizeSettings({});
    }
    return ctx.extensionSettings[MODULE_NAME];
}

export function readSettings() {
    return sanitizeSettings(getSettingsStore());
}

function persistSettings(next) {
    const store = getSettingsStore();
    Object.assign(store, sanitizeSettings(next));
    getContextSafe().saveSettingsDebounced?.();
}

function readMeta() {
    const ctx = getContextSafe();
    const meta = ctx.chatMetadata;
    if (!meta || typeof meta !== 'object') return null;
    return meta[META_KEY] || null;
}

function writeMeta(state) {
    const ctx = getContextSafe();
    if (!ctx.chatMetadata || typeof ctx.chatMetadata !== 'object') return;
    ctx.chatMetadata[META_KEY] = state;
    ctx.saveMetadataDebounced?.();
}

function getLpeApi() {
    const api = window.__lpeApi;
    return api && typeof api === 'object' ? api : null;
}

function getLpeState() {
    try { return getLpeApi()?.getState?.() || null; } catch { return null; }
}

function getUserName() {
    try {
        const fromApi = getLpeApi()?.getUserName?.();
        if (fromApi) return String(fromApi);
    } catch { /* ignore */ }
    return String(getContextSafe().name1 || '');
}

function getBranchKey() {
    const ctx = getContextSafe();
    const meta = ctx.chatMetadata || {};
    return branchKeyFor({
        chatId: ctx.chatId || meta.chat_id || '',
        branchId: meta.lpe_dm_branch || meta.branch || '',
        characterId: ctx.characterId ?? '',
    });
}

function getFallbackTurn() {
    const lpeTurn = Number(getLpeState()?.world?.ct);
    if (Number.isFinite(lpeTurn)) return Math.max(0, Math.round(lpeTurn));
    const chat = Array.isArray(getContextSafe().chat) ? getContextSafe().chat : [];
    return chat.filter((message) => message && message.is_user === false).length;
}

function toast(type, message) {
    const fn = window.toastr?.[type] || window.toastr?.info;
    try { fn?.(message, DISPLAY_TITLE); } catch { /* ignore */ }
}

export function createController() {
    return new DynamicMemoryController({
        settings: readSettings(),
        state: readMeta(),
        branchKey: getBranchKey(),
        getLpeState,
        getUserName,
        getTurn: getFallbackTurn,
        saveSettings: persistSettings,
        saveState: writeMeta,
        notify: toast,
    });
}

function currentEntries() {
    return controller?.getEntries() || [];
}

function injectSettingsUI() {
    if (!globalThis.jQuery) return;
    const $ = globalThis.jQuery;
    if ($('#lpe_dm_settings').length) {
        renderPanel();
        return;
    }
    const $container = $('#extensions_settings2').length
        ? $('#extensions_settings2')
        : $('#extensions_settings');
    if (!$container.length) return;
    $container.append(settingsHtml({
        settings: readSettings(),
        entries: currentEntries(),
        currentTurn: controller?.currentTurn() || 0,
        userName: getUserName(),
    }));
    bindPanel();
    renderPanel();
}

function bindPanel() {
    const $ = globalThis.jQuery;
    const $root = $('#lpe_dm_settings');
    if (!$root.length) return;

    $root.on('change', '#lpe_dm_enabled, #lpe_dm_injection, #lpe_dm_decay_rate, #lpe_dm_max_entries, #lpe_dm_max_chars, #lpe_dm_depth', () => {
        if (!controller) return;
        controller.updateSettings({
            enabled: $('#lpe_dm_enabled').prop('checked'),
            injectionEnabled: $('#lpe_dm_injection').prop('checked'),
            decayRate: Number($('#lpe_dm_decay_rate').val()),
            maxEntries: Number($('#lpe_dm_max_entries').val()),
            maxChars: Number($('#lpe_dm_max_chars').val()),
            injectionDepth: Number($('#lpe_dm_depth').val()),
        });
        renderPanel();
    });

    $root.on('click', '#lpe_dm_add_btn', () => addFromForm());
    $root.on('keydown', '#lpe_dm_add_title, #lpe_dm_add_keywords, #lpe_dm_add_tags', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            addFromForm();
        }
    });

    $root.on('click', '[data-dm-action]', function onAction() {
        if (!controller) return;
        const action = String($(this).data('dm-action') || '');
        const id = String($(this).data('dm-id') || '');
        if (!id) return;
        if (action === 'pin') controller.setPinnedById(id, true);
        else if (action === 'unpin') controller.setPinnedById(id, false);
        else if (action === 'archive') controller.archiveEntryById(id);
        else if (action === 'restore') controller.restoreEntryById(id);
        else if (action === 'delete') controller.removeEntryById(id);
        renderPanel();
    });
}

function addFromForm() {
    const $ = globalThis.jQuery;
    if (!controller) return;
    const title = String($('#lpe_dm_add_title').val() || '').trim();
    const summary = String($('#lpe_dm_add_summary').val() || '').trim();
    if (!title || !summary) {
        toast('warning', 'Enter both a lore title and summary.');
        return;
    }
    if (isPlayerPersonaName(title, getUserName())) {
        toast('warning', 'The player persona name cannot be used as a generic lore title.');
        return;
    }
    const result = controller.addEntry({
        title,
        summary,
        keywords: String($('#lpe_dm_add_keywords').val() || ''),
        tags: String($('#lpe_dm_add_tags').val() || ''),
        category: String($('#lpe_dm_add_category').val() || 'lore'),
    });
    if (result.ok) {
        $('#lpe_dm_add_title').val('');
        $('#lpe_dm_add_summary').val('');
        $('#lpe_dm_add_keywords').val('');
        $('#lpe_dm_add_tags').val('');
    }
    renderPanel();
}

function renderPanel() {
    if (!controller) return;
    const $ = globalThis.jQuery;
    const $root = $('#lpe_dm_settings');
    if (!$root.length) return;
    const settings = controller.getSettings();
    const entries = currentEntries();
    const counts = entryCounts(entries);
    const turn = controller.currentTurn();
    $('#lpe_dm_count').text(`${counts.total} entries · ${counts.dormant} dormant`);
    $root.find('.lpe-dm-sub').text(`Fading background lore · turn ${turn}`);
    $('#lpe_dm_enabled').prop('checked', settings.enabled);
    $('#lpe_dm_injection').prop('checked', settings.injectionEnabled);
    $('#lpe_dm_decay_rate').val(String(settings.decayRate));
    $('#lpe_dm_max_entries').val(String(settings.maxEntries));
    $('#lpe_dm_max_chars').val(String(settings.maxChars));
    $('#lpe_dm_depth').val(String(settings.injectionDepth));
    $('#lpe_dm_list').html(renderEntryRows(entries, {
        currentTurn: turn,
        userName: getUserName(),
    }));
}

function latestMessageKey() {
    const chat = Array.isArray(getContextSafe().chat) ? getContextSafe().chat : [];
    const index = chat.length - 1;
    return index >= 0 ? messageKey(chat[index], index) : '';
}

function scheduleSync(delayMs = 1200) {
    const handle = setTimeout(() => {
        syncTimers.delete(handle);
        if (!controller) return;
        const res = controller.syncTurn({
            turn: controller.currentTurn(),
            messageKey: latestMessageKey(),
        });
        if (res.advanced) renderPanel();
    }, delayMs);
    syncTimers.add(handle);
}

function onChatChanged() {
    if (!controller) return;
    controller.loadState(readMeta(), { branchKey: getBranchKey(), currentTurn: controller.currentTurn() });
    controller.primeCursor();
    renderPanel();
}

function readPromptMessages(data) {
    const ctx = getContextSafe();
    if (Array.isArray(data?.chat)) return data.chat;
    if (Array.isArray(ctx.chat)) return ctx.chat;
    return [];
}

function injectPrompt(data, block) {
    const ctx = getContextSafe();
    injectedBlock = block || '';
    const depth = Math.max(0, Number(controller?.getSettings?.().injectionDepth) || 0);

    // CHAT_COMPLETION_PROMPT_READY is the final chat-completion prompt, so the
    // current request must be mutated directly. Keep the extension prompt slot
    // empty to avoid a duplicate block on the next assembled request.
    if (Array.isArray(data?.chat)) {
        data.chat = data.chat.filter((message) => !String(message?.content ?? '').includes('<lpe_dynamic_memory>'));
        if (injectedBlock) {
            const index = Math.max(0, data.chat.length - depth);
            data.chat.splice(index, 0, { role: 'system', content: injectedBlock });
        }
        if (typeof ctx.setExtensionPrompt === 'function') {
            try {
                ctx.setExtensionPrompt(PROMPT_KEY, '', INJECTION_POSITION_IN_CHAT, 0, false, INJECTION_ROLE_SYSTEM);
            } catch { /* optional host API */ }
        }
        return;
    }

    if (typeof ctx.setExtensionPrompt === 'function') {
        try {
            ctx.setExtensionPrompt(
                PROMPT_KEY,
                injectedBlock,
                INJECTION_POSITION_IN_CHAT,
                depth,
                false,
                INJECTION_ROLE_SYSTEM,
            );
        } catch { /* ignore optional host API failure */ }
    }
}

function evaluatePrompt(data) {
    if (data?.__lpeV2Composed) return '';
    if (!controller) return '';
    const messages = readPromptMessages(data);
    const key = latestMessageKey();
    const turn = controller.currentTurn();
    if (key) controller.captureCheckpoint(key, turn);
    const result = controller.evaluate({ messages, lpeState: getLpeState(), turn });
    injectPrompt(data, result.block);
    renderPanel();
    return result.block;
}

function onMessageMutation(messageId, label) {
    if (!controller) return;
    const ctx = getContextSafe();
    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    const index = Number(messageId);
    const key = Number.isInteger(index) && chat[index] ? messageKey(chat[index], index) : '';
    const res = controller.handleMessageMutation({
        messageKey: key,
        turn: controller.currentTurn(),
        fallbackKey: latestMessageKey(),
    });
    if (res.rolledBack) {
        console.debug(`${LOG_PREFIX} rolled back ${label || 'message change'} for ${key || 'latest checkpoint'}`);
    }
    renderPanel();
}

if (globalThis.jQuery) {
    globalThis.jQuery(() => {
        const ctx = getContextSafe();
        const { eventSource, event_types } = ctx;
        if (!eventSource || !event_types) {
            console.error(`${LOG_PREFIX} SillyTavern eventSource unavailable.`);
            return;
        }
        globalThis.__lpeDmDispose?.();
        controller = createController();
        controller.loadState(readMeta(), { branchKey: getBranchKey(), currentTurn: controller.currentTurn() });
        controller.primeCursor();
        injectSettingsUI();

        let v2Bridge;
        const v2Api = globalThis.__lpeV2Api;
        if (v2Api?.version === 2) {
            try {
                // Keep the legacy UI and prompt driver on their own controller.
                const v2Controller = new DynamicMemoryController({ settings: readSettings(), getUserName });
                v2Bridge = createDynamicMemoryV2Bridge({ v2Api, controller: v2Controller, getSettings: readSettings,
                    resolveIdentity() {
                        const chat = getContextSafe().chat;
                        if (Array.isArray(chat) && chat.length) return v2Api.bindMessage?.(chat.length - 1);
                    },
                });
            } catch (error) { console.warn(`${LOG_PREFIX} v2 initialization failed:`, error.message); }
        }

        window.__lpeDmApi = {
            version: 1,
            ...(v2Bridge ? { v2: v2Bridge, buildPromptContribution: options => v2Bridge.composeContribution(options) } : {}),
            getSettings: () => controller?.getSettings() || null,
            getEntries: () => controller?.getEntries() || [],
            getCounts: () => controller?.getCounts() || null,
            addEntry: (draft) => {
                const result = controller?.addEntry(draft) || { ok: false };
                renderPanel();
                return result;
            },
            evaluate: (payload) => controller?.evaluate(payload || {}) || { selected: [], block: '' },
            syncTurn: (payload) => {
                const result = controller?.syncTurn(payload || {});
                renderPanel();
                return result;
            },
        };

        const listeners = [];
        function on(name, handler) {
            if (!name) return;
            eventSource.on(name, handler);
            listeners.push([name, handler]);
        }

        on(event_types.MESSAGE_RECEIVED, () => scheduleSync(1200));
        on(event_types.GENERATION_ENDED, () => scheduleSync(1600));
        // Core v2 callers compose explicitly through buildPromptContribution.
        // The SillyTavern v1 driver still uses its prompt-ready event.
        on(event_types.CHAT_COMPLETION_PROMPT_READY, data => evaluatePrompt(data));
        on(event_types.CHAT_CHANGED, onChatChanged);
        on(event_types.CHAT_DELETED, onChatChanged);
        on(event_types.MESSAGE_SWIPED, id => onMessageMutation(id, 'swipe'));
        on(event_types.MESSAGE_SWIPE_DELETED, data => onMessageMutation(data?.mesId ?? data?.messageId, 'swipe delete'));
        on(event_types.MESSAGE_DELETED, id => onMessageMutation(id, 'delete'));
        on(event_types.MESSAGE_EDITED, id => onMessageMutation(id, 'edit'));
        on(event_types.APP_READY, () => {
            injectSettingsUI();
            scheduleSync(900);
        });

        const interval = globalThis.__lpeDmInterval ?? setInterval(() => {
            if (!controller) return;
            const turn = controller.currentTurn();
            if (turn > Number(controller.getState().lastTurn || 0)) scheduleSync(0);
        }, 5000);
        globalThis.__lpeDmInterval = interval;

        globalThis.__lpeDmDispose = () => {
            v2Bridge?.dispose();
            for (const [name, handler] of listeners.splice(0)) {
                (eventSource.removeListener ?? eventSource.off)?.call(eventSource, name, handler);
            }
            for (const timer of syncTimers) clearTimeout(timer);
            syncTimers.clear();
            clearInterval(interval);
            if (globalThis.__lpeDmInterval === interval) delete globalThis.__lpeDmInterval;
            if (injectedBlock) injectPrompt(null, '');
            injectedBlock = '';
            controller = null;
            globalThis.jQuery?.('#lpe_dm_settings')?.remove?.();
            delete window.__lpeDmApi;
            delete globalThis.__lpeDmDispose;
        };
    });
}

export {
    getSettingsStore,
    getBranchKey,
    getFallbackTurn,
    injectSettingsUI,
    renderPanel,
    settingsHtml,
    renderEntryRows,
    getLpeState,
    getUserName,
    escapeHtml,
};
