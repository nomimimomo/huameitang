// Shared ST entry template plus uid. Never spread host-specific fields into a save.
export function normalizeSafeEntry(entry) {
    const safe = {
        uid: 0, key: [], keysecondary: [], comment: '', content: '',
        constant: false, vectorized: false, selective: true, selectiveLogic: 3,
        addMemo: false, order: 100, position: 0, disable: false, ignoreBudget: false,
        excludeRecursion: true, preventRecursion: true,
        matchPersonaDescription: false, matchCharacterDescription: false,
        matchCharacterPersonality: false, matchCharacterDepthPrompt: false,
        matchScenario: false, matchCreatorNotes: false,
        delayUntilRecursion: 0, probability: 100, useProbability: true, depth: 4,
        group: '', groupOverride: false, groupWeight: 100, scanDepth: 2,
        caseSensitive: null, matchWholeWords: true, useGroupScoring: null,
        automationId: '', role: 0, sticky: null, cooldown: null, delay: null, triggers: [],
    };
    for (const key of Object.keys(safe)) {
        if (entry && Object.hasOwn(entry, key) && entry[key] != null) safe[key] = entry[key];
    }
    const position = Number(safe.position);
    safe.position = Number.isFinite(position) ? Math.max(0, Math.min(6, Math.trunc(position))) : 0;
    if (safe.constant && safe.vectorized) safe.vectorized = false;
    return structuredClone(safe);
}

// Serialize creation within the plugin. The host has no atomic create-only API.
let queue = Promise.resolve();
export function createWorldbook(host, title, entries = {}) {
    const task = queue.then(async () => {
        const base = title.trim();
        if (!base || /[<>:"/\\|?*\x00-\x1f]|\.$/.test(base)) throw Error('世界书名称无效');
        const previous = host.world_names;
        const refreshed = await host.updateWorldInfoList();
        const names = Array.isArray(refreshed) ? refreshed : host.world_names;
        if (refreshed === false || (!Array.isArray(refreshed) && names === previous))
            throw Error('无法刷新世界书列表');
        if (!Array.isArray(names) || typeof host.equalsIgnoreCaseAndAccents !== 'function')
            throw Error('无法核对世界书名称');
        let name = base;
        let suffix = 2;
        while (names.some(old => host.equalsIgnoreCaseAndAccents(old, name))) {
            name = base + ' (' + suffix++ + ')';
        }
        const copy = Object.fromEntries(Object.entries(entries).map(([id, entry]) => {
            const safe = normalizeSafeEntry(entry);
            // AU builds complete entries with uid. Preserve sparse legacy payloads
            // without adding fields, while still applying the same whitelist.
            if (entry?.uid == null) {
                for (const key of Object.keys(safe)) {
                    if (!Object.hasOwn(entry, key)) delete safe[key];
                }
            }
            return [id, safe];
        }));
        const saved = await host.saveWorldInfo(name, { entries: copy }, true);
        const updated = await host.updateWorldInfoList();
        if (saved === false || !(host.world_names ?? updated)?.includes(name))
            throw Error('无法确认世界书已保存');
        return name;
    });
    queue = task.catch(() => {});
    return task;
}
