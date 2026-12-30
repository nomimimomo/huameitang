export function isAbort(err, signal) {
    return err?.name === 'AbortError' || err?.cause?.name === 'AbortError' || !!signal?.aborted;
}

export function formatRequestError(err, fallback = '请求失败') {
    if (typeof err === 'string' && err.trim()) return err.trim();
    if (err instanceof Error && err.message?.trim()) return err.message.trim();
    const nested = err?.error?.message ?? err?.message;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
    return fallback;
}

// Pass service.sendRequest.bind(service) because ST uses static methods via this.
// onUpdate(text, images) receives snapshots, including the non-streaming fallback.
export async function runStreamRequest({ sendRequest, profileId, messages, maxTokens, signal, onUpdate, custom }) {
    let accText = '';
    let images = [];
    const stopped = () => ({ aborted: true, text: accText });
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
                await onUpdate?.(accText, images);
                if (signal?.aborted) return stopped();
            }
        } else {
            accText = typeof res === 'string' ? res : res?.content ?? res?.text ?? '';
            const state = res?.state ?? res ?? {};
            images = state.images ?? (state.image ? [state.image] : []);
            await onUpdate?.(accText, images);
        }
    } catch (err) {
        if (isAbort(err, signal)) return stopped();
        throw err;
    }
    return signal?.aborted ? stopped() : { aborted: false, text: accText, images };
}
