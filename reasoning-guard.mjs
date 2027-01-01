export function stripStreamingThink(rawText, { streaming = false } = {}) {
    const blocks = [];
    let thinking = false;
    let text = String(rawText ?? '').replace(/<think\b[^>]*>([\s\S]*?)<\/think>/gi, (_, body) => {
        blocks.push(body);
        return '';
    });
    if (streaming) {
        const open = /<think\b[^>]*>/i.exec(text);
        if (open) {
            thinking = true;
            text = text.slice(0, open.index);
        }
        text = text.replace(/<(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$/i, '');
    }
    return { text, reasoning: blocks.join('\n'), thinking };
}

export function extractStreamReasoning(chunk) {
    const value = chunk?.state?.reasoning;
    return typeof value === 'string' ? value : '';
}

const encoder = new TextEncoder();
export function estimateLocalTokens(input) {
    return Math.ceil(encoder.encode(String(input ?? '')).length / 3.35);
}

export async function countTokensSafe(text, { getTokenCountAsync, timeoutMs = 800 } = {}) {
    const input = String(text ?? '');
    if (input.length <= 256 || typeof getTokenCountAsync !== 'function') return estimateLocalTokens(input);
    let timer;
    try {
        const count = await Promise.race([
            getTokenCountAsync(input),
            new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
        ]);
        if (Number.isFinite(count) && count > 0) return count;
    } catch {
        // Offline tokenizers may reject instead of returning a count.
    } finally {
        clearTimeout(timer);
    }
    return estimateLocalTokens(input);
}
