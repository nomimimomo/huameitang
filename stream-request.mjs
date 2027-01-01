import { extractStreamReasoning, stripStreamingThink } from './reasoning-guard.mjs';

export function isAbort(err, signal) {
    return err?.name === 'AbortError' || err?.cause?.name === 'AbortError' || !!signal?.aborted;
}

export function formatRequestError(err, fallback = '请求失败') {
    if (typeof err === 'string' && err.trim()) return err.trim();
    for (const message of [err?.cause?.error?.message, err?.cause?.message, err?.error?.message, err?.message]) {
        if (typeof message === 'string' && message.trim()) return message.trim();
    }
    return fallback;
}

// Pass service.sendRequest.bind(service) because ST uses static methods via this.
// onUpdate(text, images) receives snapshots, including the non-streaming fallback.
export async function runStreamRequest({ sendRequest, profileId, messages, maxTokens, signal, onUpdate, custom }) {
    let accText = '';
    let images = [];
    let stateReasoning = '';
    let reasoning = '';
    let text = '';
    const result = aborted => {
        const snapshot = aborted ? { aborted, text } : { aborted, text, images };
        // Preserve legacy enumerable keys for responses without reasoning.
        if (reasoning) return { ...snapshot, reasoning };
        return Object.defineProperty(snapshot, 'reasoning', { value: '' });
    };
    const stopped = () => result(true);
    const update = streaming => {
        const clean = stripStreamingThink(accText, { streaming });
        text = clean.text;
        reasoning = stateReasoning || clean.reasoning;
        return reasoning ? onUpdate?.(text, images, { reasoning }) : onUpdate?.(text, images);
    };
    if (signal?.aborted) return stopped();

    try {
        const res = await sendRequest(profileId, messages, maxTokens, { ...custom, stream: true, signal });
        if (signal?.aborted) return stopped();
        if (typeof res === 'function') {
            for await (const chunk of res()) {
                if (signal?.aborted) return stopped();
                accText = chunk?.text ?? accText;
                const state = chunk?.state;
                if (state) images = state.images ?? (state.image ? [state.image] : []);
                stateReasoning = extractStreamReasoning(chunk) || stateReasoning;
                await update(true);
                if (signal?.aborted) return stopped();
            }
        } else {
            accText = typeof res === 'string' ? res : res?.content ?? res?.text ?? '';
            const state = res?.state ?? res ?? {};
            images = state.images ?? (state.image ? [state.image] : []);
            stateReasoning = typeof res?.reasoning === 'string' ? res.reasoning : '';
            await update(false);
        }
    } catch (err) {
        if (isAbort(err, signal)) return stopped();
        throw err;
    }
    return result(!!signal?.aborted);
}
