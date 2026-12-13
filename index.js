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
import { entryCounts, renderEntryRows, renderOverlay, settingsHtml, escapeHtml } from './src/ui.js';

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
let ccRegistered = false;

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

/** Best-effort read of MemoryBooks summaries so overlay/injection avoid repeating them. */
export function getMemoryBookSummaries() {
    try {
        const api = globalThis.__stmbApi || globalThis.STMemoryBooks;
        const fromApi = api?.getSummaries?.() ?? api?.getMemories?.();
        if (Array.isArray(fromApi)) return fromApi;
        const meta = getContextSafe().chatMetadata?.STMemoryBooks;
        const list = meta?.summaries ?? meta?.memories;
        return Array.isArray(list) ? list : [];
    } catch { return []; }
}

export function createController() {
    return new DynamicMemoryController({
        getMemoryBookSummaries,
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

function shortcutHtml({ settings = {}, counts = { total: 0, dormant: 0 }, currentTurn = 0 } = {}) {
    const statusText = settings.enabled === false ? ' · Paused' : '';
    return `
        <div id="lpe_dm_cc_shortcut" class="lpe-dm-shortcut lpe-cc-shortcut-row">
            <div class="lpe-cc-shortcut-meta">
                <span class="lpe-dm-star" aria-hidden="true">✦</span>
                <div class="lpe-dm-titles">
                    <div class="lpe-dm-title">Dynamic Memory</div>
                    <div id="lpe_dm_shortcut_count" class="lpe-dm-sub lpe-dm-nums">${counts.total} entries · ${counts.dormant} dormant · turn ${currentTurn}${statusText}</div>
                </div>
            </div>
            <button type="button" id="lpe_dm_open_cc_btn" class="menu_button">Open</button>
        </div>
    `;
}

function attachControlCenter() {
    const api = globalThis.__lpeApi;
    if (typeof api?.registerControlCenterTab !== 'function') return false;
    if (!ccRegistered) {
        const registered = api.registerControlCenterTab({
            id: 'dynamic-memory',
            label: 'Dynamic Memory',
            title: 'Dynamic Memory',
            sub: 'Slow-moving fading lore, salience decay, pinned facts, and contextual resurfacing.',
            icon: 'fa-brain',
            railTab: 'narrative',
            railLabel: 'Memory',
            order: 40,
            render: ({ container }) => {
                const $ = globalThis.jQuery;
                if (!$ || !container) return null;
                const $host = $(container);
                $host.html(settingsHtml({
                    settings: controller?.getSettings?.() || readSettings(),
                    entries: currentEntries(),
                    currentTurn: controller?.currentTurn() || 0,
                    userName: getUserName(),
                }));
                bindPanel($host);
                renderPanel($host);
                return () => {
                    try {
                        $host.off('.lpeDm').empty();
                    } catch { /* ignore */ }
                };
            },
        });
        if (!registered) return false;
        ccRegistered = true;
    }
    if (globalThis.jQuery) {
        const $ = globalThis.jQuery;
        const $legacy = $('#extensions_settings2 #lpe_dm_settings, #extensions_settings #lpe_dm_settings');
        if ($legacy.length) {
            $legacy.remove();
            injectSettingsUI();
        }
    }
    return true;
}

function injectSettingsUI() {
    if (!globalThis.jQuery) return;
    const $ = globalThis.jQuery;
    const $container = $('#extensions_settings2').length
        ? $('#extensions_settings2')
        : $('#extensions_settings');
    if (!$container.length) return;

    if (attachControlCenter()) {
        $('#extensions_settings2 #lpe_dm_settings, #extensions_settings #lpe_dm_settings').remove();
        if (!$('#lpe_dm_cc_shortcut').length) {
            const entries = currentEntries();
            $container.append(shortcutHtml({
                settings: controller?.getSettings?.() || readSettings(),
                counts: entryCounts(entries),
                currentTurn: controller?.currentTurn() || 0,
            }));
            $('#lpe_dm_open_cc_btn').off('click.lpeDm').on('click.lpeDm', () => {
                globalThis.__lpeApi?.openControlCenter?.('dynamic-memory');
            });
        }
        renderPanel();
        return;
    }

    $('#lpe_dm_cc_shortcut').remove();
    if ($('#lpe_dm_settings').length) {
        renderPanel();
        return;
    }
    $container.append(settingsHtml({
        settings: readSettings(),
        entries: currentEntries(),
        currentTurn: controller?.currentTurn() || 0,
        userName: getUserName(),
    }));
    bindPanel($('#lpe_dm_settings'));
    renderPanel();
}

function resolveDmRoot($, $scope) {
    const $target = $scope?.length ? $scope : $('#lpe_dm_settings');
    if (!$target || !$target.length) return null;
    if (typeof $target.is === 'function' && $target.is('#lpe_dm_settings')) return $target;
    if (typeof $target.find === 'function') {
        const $found = $target.find('#lpe_dm_settings');
        return $found?.length ? $found : null;
    }
    return $target;
}

function bindPanel($scope = null) {
    const $ = globalThis.jQuery;
    if (!$) return;
    const $root = resolveDmRoot($, $scope);
    if (!$root) return;

    $root.off('.lpeDm');
    $root.on('change.lpeDm', '#lpe_dm_enabled, #lpe_dm_injection, #lpe_dm_decay_rate, #lpe_dm_max_entries, #lpe_dm_max_chars, #lpe_dm_depth', () => {
        if (!controller) return;
        controller.updateSettings({
            enabled: $root.find('#lpe_dm_enabled').prop('checked'),
            injectionEnabled: $root.find('#lpe_dm_injection').prop('checked'),
            decayRate: Number($root.find('#lpe_dm_decay_rate').val()),
            maxEntries: Number($root.find('#lpe_dm_max_entries').val()),
            maxChars: Number($root.find('#lpe_dm_max_chars').val()),
            injectionDepth: Number($root.find('#lpe_dm_depth').val()),
        });
        renderPanel($root);
    });

    $root.on('click.lpeDm', '#lpe_dm_add_btn', () => addFromForm($root));
    $root.on('keydown.lpeDm', '#lpe_dm_add_title, #lpe_dm_add_keywords, #lpe_dm_add_tags', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            addFromForm($root);
        }
    });

    $root.on('click.lpeDm', '[data-dm-overlay]', function onOverlay() {
        if (!controller) return;
        const action = String($(this).data('dm-overlay') || '');
        const id = String($(this).data('dm-id') || '');
        if (action === 'accept') controller.acceptProposal(id);
        else if (action === 'reject') controller.rejectProposal(id);
        else if (action === 'undo') controller.undoLastOverlay();
        else if (action === 'migrate') controller.migrateLegacyEntries();
        renderPanel($root);
    });

    $root.on('click.lpeDm', '[data-dm-action]', function onAction() {
        if (!controller) return;
        const action = String($(this).data('dm-action') || '');
        const id = String($(this).data('dm-id') || '');
        if (!id) return;
        if (action === 'pin') controller.setPinnedById(id, true);
        else if (action === 'unpin') controller.setPinnedById(id, false);
        else if (action === 'archive') controller.archiveEntryById(id);
        else if (action === 'restore') controller.restoreEntryById(id);
        else if (action === 'delete') controller.removeEntryById(id);
        renderPanel($root);
    });
}

function addFromForm($scope = null) {
    const $ = globalThis.jQuery;
    if (!controller || !$) return;
    const $root = $scope?.length ? $scope : $('#lpe_dm_settings');
    const title = String($root.find('#lpe_dm_add_title').val() || '').trim();
    const summary = String($root.find('#lpe_dm_add_summary').val() || '').trim();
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
        keywords: String($root.find('#lpe_dm_add_keywords').val() || ''),
        tags: String($root.find('#lpe_dm_add_tags').val() || ''),
        category: String($root.find('#lpe_dm_add_category').val() || 'lore'),
    });
    if (result.ok) {
        $root.find('#lpe_dm_add_title').val('');
        $root.find('#lpe_dm_add_summary').val('');
        $root.find('#lpe_dm_add_keywords').val('');
        $root.find('#lpe_dm_add_tags').val('');
    }
    renderPanel($root);
}

function renderPanel($scope = null) {
    if (!controller) return;
    const $ = globalThis.jQuery;
    if (!$) return;
    const settings = controller.getSettings();
    const entries = currentEntries();
    const counts = entryCounts(entries);
    const turn = controller.currentTurn();
    const $shortcutCount = $('#lpe_dm_shortcut_count');
    if ($shortcutCount?.length) {
        const statusText = settings.enabled === false ? ' · Paused' : '';
        $shortcutCount.text(`${counts.total} entries · ${counts.dormant} dormant · turn ${turn}${statusText}`);
    }
    const $root = resolveDmRoot($, $scope);
    if (!$root) return;
    $root.find('#lpe_dm_count').text(`${counts.total} entries · ${counts.dormant} dormant`);
    $root.find('.lpe-dm-sub').text(`Fading background lore · turn ${turn}`);
    $root.find('#lpe_dm_enabled').prop('checked', settings.enabled);
    $root.find('#lpe_dm_injection').prop('checked', settings.injectionEnabled);
    $root.find('#lpe_dm_decay_rate').val(String(settings.decayRate));
    $root.find('#lpe_dm_max_entries').val(String(settings.maxEntries));
    $root.find('#lpe_dm_max_chars').val(String(settings.maxChars));
    $root.find('#lpe_dm_depth').val(String(settings.injectionDepth));
    $root.find('#lpe_dm_overlay').html(renderOverlay(controller.getOverlay()));
    $root.find('#lpe_dm_list').html(renderEntryRows(entries, {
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
            getOverlay: () => controller?.getOverlay() || null,
            proposeChange: (draft) => {
                const result = controller?.proposeChange(draft) || { ok: false };
                renderPanel();
                return result;
            },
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
        attachControlCenter();
        globalThis.addEventListener?.('lpe:control-center-ready', attachControlCenter);

        const interval = globalThis.__lpeDmInterval ?? setInterval(() => {
            if (!controller) return;
            const turn = controller.currentTurn();
            if (turn > Number(controller.getState().lastTurn || 0)) scheduleSync(0);
        }, 5000);
        globalThis.__lpeDmInterval = interval;

        globalThis.__lpeDmDispose = () => {
            globalThis.removeEventListener?.('lpe:control-center-ready', attachControlCenter);
            if (ccRegistered) {
                try { globalThis.__lpeApi?.unregisterControlCenterTab?.('dynamic-memory'); } catch { /* ignore */ }
                ccRegistered = false;
            }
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
            globalThis.jQuery?.('#lpe_dm_cc_shortcut')?.remove?.();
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
    attachControlCenter,
    shortcutHtml,
    renderPanel,
    settingsHtml,
    renderEntryRows,
    getLpeState,
    getUserName,
    escapeHtml,
};
