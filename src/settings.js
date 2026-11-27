/**
 * Settings defaults and validation for ST-LPE-Dynamic-Memory.
 * Pure module; safe to import in Node tests.
 */

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    injectionEnabled: true,
    decayRate: 0.82,
    activeThreshold: 0.5,
    dormantThreshold: 0.25,
    archiveThreshold: 0.08,
    matchBoost: 0.35,
    contextBoost: 0.2,
    maxEntries: 8,
    maxChars: 3500,
    injectionDepth: 4,
    scanRecentMessages: 4,
    maxStoredEntries: 300,
    checkpointLimit: 30,
});

function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function clampInt(value, min, max, fallback) {
    return Math.round(clampNumber(value, min, max, fallback));
}

/** Sanitize persisted or user-provided settings into safe bounded values. */
export function sanitizeSettings(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const decayRate = clampNumber(src.decayRate, 0.5, 0.99, DEFAULT_SETTINGS.decayRate);
    const dormantThreshold = clampNumber(src.dormantThreshold, 0.01, 0.95, DEFAULT_SETTINGS.dormantThreshold);
    const activeThreshold = clampNumber(
        src.activeThreshold,
        dormantThreshold,
        0.99,
        Math.max(dormantThreshold, DEFAULT_SETTINGS.activeThreshold),
    );
    const archiveThreshold = clampNumber(
        src.archiveThreshold,
        0,
        dormantThreshold,
        Math.min(dormantThreshold, DEFAULT_SETTINGS.archiveThreshold),
    );
    return {
        enabled: src.enabled !== false,
        injectionEnabled: src.injectionEnabled !== false,
        decayRate,
        activeThreshold,
        dormantThreshold,
        archiveThreshold,
        matchBoost: clampNumber(src.matchBoost, 0.05, 1, DEFAULT_SETTINGS.matchBoost),
        contextBoost: clampNumber(src.contextBoost, 0.05, 1, DEFAULT_SETTINGS.contextBoost),
        maxEntries: clampInt(src.maxEntries, 1, 30, DEFAULT_SETTINGS.maxEntries),
        maxChars: clampInt(src.maxChars, 200, 12000, DEFAULT_SETTINGS.maxChars),
        injectionDepth: clampInt(src.injectionDepth, 0, 100, DEFAULT_SETTINGS.injectionDepth),
        scanRecentMessages: clampInt(src.scanRecentMessages, 1, 20, DEFAULT_SETTINGS.scanRecentMessages),
        maxStoredEntries: clampInt(src.maxStoredEntries, 10, 1000, DEFAULT_SETTINGS.maxStoredEntries),
        checkpointLimit: clampInt(src.checkpointLimit, 5, 100, DEFAULT_SETTINGS.checkpointLimit),
    };
}
