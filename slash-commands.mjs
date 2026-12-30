// SillyTavern slash command registration (compatible with ST 1.13.4 through 1.20.2).
// Reads parser classes exclusively from getCtx() and never imports ST internals.

const OPEN_PAGES = Object.freeze([
    'home',
    'conversation',
    'role',
    'music',
    'create',
    'settings',
    'manage',
]);
const OPEN_ENUM = Object.freeze([...OPEN_PAGES, 'close']);
const OPEN_PAGE_SET = new Set(OPEN_PAGES);

const BGM_ACTIONS = Object.freeze([
    'status',
    'toggle',
    'play',
    'pause',
    'next',
    'prev',
    'stop',
]);
const BGM_ACTION_SET = new Set(BGM_ACTIONS);

const COMMAND_DEFS = Object.freeze([
    Object.freeze({
        name: 'hmt-open',
        argDescription: 'target page or close',
        enumList: OPEN_ENUM,
        returns: 'opened page name, closed, invalid, or unavailable',
        helpString: 'Open Huameitang on a page (home, conversation, role, music, create, settings, manage) or close it (close).',
        createCallback(slot) {
            return (_namedArgs, value) => {
                const active = slot.current;
                if (!active) return 'unavailable';
                const raw = typeof value === 'string' ? value : String(value ?? '');
                const page = raw.trim().toLowerCase();
                if (page === 'close') {
                    active.onClose?.();
                    return 'closed';
                }
                if (!page || page === 'home') {
                    active.onOpen?.('home');
                    return 'home';
                }
                if (OPEN_PAGE_SET.has(page)) {
                    active.onOpen?.(page);
                    return page;
                }
                return 'invalid';
            };
        },
    }),
    Object.freeze({
        name: 'hmt-unread',
        argDescription: '',
        enumList: null,
        returns: 'unread count as a non-negative integer string',
        helpString: 'Return the current Huameitang unread message count.',
        createCallback(slot) {
            return () => {
                const active = slot.current;
                if (!active) return '0';
                const count = Number(active.getUnreadCount?.() ?? 0);
                return String(Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0);
            };
        },
    }),
    Object.freeze({
        name: 'hmt-bgm',
        argDescription: 'bgm action',
        enumList: BGM_ACTIONS,
        returns: 'bgm state string, invalid, or unavailable',
        helpString: 'Control or inspect Huameitang background music (status, toggle, play, pause, next, prev, stop).',
        createCallback(slot) {
            return async (_namedArgs, value) => {
                const active = slot.current;
                if (!active) return 'unavailable';
                const raw = typeof value === 'string' ? value : String(value ?? '');
                const action = raw.trim().toLowerCase() || 'status';
                if (!BGM_ACTION_SET.has(action)) return 'invalid';
                const res = await active.onBgmAction?.(action);
                return String(res ?? 'idle');
            };
        },
    }),
]);

// One persistent slot per command name so hot-reloads never trigger ST duplicate warnings.
const activeSlots = new Map();

function noopHandle() {
    return { registered: [], dispose() {} };
}

function buildUnnamedArgs(def, SlashCommandArgument, ARGUMENT_TYPE) {
    if (!def.enumList || typeof SlashCommandArgument?.fromProps !== 'function') {
        return [];
    }
    const typeList = ARGUMENT_TYPE?.STRING ? [ARGUMENT_TYPE.STRING] : [];
    return [
        SlashCommandArgument.fromProps({
            description: def.argDescription,
            typeList,
            enumList: [...def.enumList],
            isRequired: false,
        }),
    ];
}

export function registerHuameitangCommands({ getCtx, onOpen, onClose, getUnreadCount, onBgmAction } = {}) {
    let SlashCommandParser;
    let SlashCommand;
    let SlashCommandArgument;
    let ARGUMENT_TYPE;
    try {
        const ctx = typeof getCtx === 'function' ? getCtx() : undefined;
        SlashCommandParser = ctx?.SlashCommandParser;
        SlashCommand = ctx?.SlashCommand;
        SlashCommandArgument = ctx?.SlashCommandArgument;
        ARGUMENT_TYPE = ctx?.ARGUMENT_TYPE;
    } catch {
        return noopHandle();
    }

    if (
        typeof SlashCommandParser?.addCommandObject !== 'function'
        || typeof SlashCommand?.fromProps !== 'function'
    ) {
        return noopHandle();
    }

    const handler = { onOpen, onClose, getUnreadCount, onBgmAction };
    const registered = [];
    const boundSlots = [];

    for (const def of COMMAND_DEFS) {
        let slot = activeSlots.get(def.name);
        if (!slot) {
            slot = { current: null };
            activeSlots.set(def.name, slot);
        }

        const alreadyRegistered = Object.hasOwn(SlashCommandParser.commands ?? {}, def.name);
        if (!alreadyRegistered) {
            try {
                const command = SlashCommand.fromProps({
                    name: def.name,
                    callback: def.createCallback(slot),
                    namedArgumentList: [],
                    unnamedArgumentList: buildUnnamedArgs(def, SlashCommandArgument, ARGUMENT_TYPE),
                    returns: def.returns,
                    helpString: def.helpString,
                });
                SlashCommandParser.addCommandObject(command);
            } catch {
                continue;
            }
        }

        slot.current = handler;
        boundSlots.push(slot);
        registered.push(def.name);
    }

    let disposed = false;
    return {
        registered,
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const slot of boundSlots) {
                if (slot.current === handler) {
                    slot.current = null;
                }
            }
        },
    };
}
