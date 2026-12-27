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
        const copy = structuredClone(entries);
        for (const entry of Object.values(copy)) {
            for (const key of Object.keys(entry ?? {}))
                if (key.startsWith('characterFilter')) delete entry[key];
        }
        const saved = await host.saveWorldInfo(name, { entries: copy }, true);
        const updated = await host.updateWorldInfoList();
        if (saved === false || !(host.world_names ?? updated)?.includes(name))
            throw Error('无法确认世界书已保存');
        return name;
    });
    queue = task.catch(() => {});
    return task;
}
