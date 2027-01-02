// Local identifiers only. getRandomValues is also available on LAN HTTP.
export function localId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(bytes, (v,i) => ([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('');
}

export function bindEntry(shell) {
    const entry = document.createElement('button');
    entry.id = 'hmt-launch';
    entry.type = 'button';
    entry.className = 'list-group-item flex-container flexGap5';
    entry.textContent = '话梅糖 · Huameitang';
    entry.onmousedown = e => e.preventDefault();
    entry.onclick = () => shell.open('home');
    function attach() {
        if (entry.isConnected) return;
        const menu = document.getElementById('extensionsMenu');
        if (menu) menu.append(entry);
    }
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(document.body, {childList:true, subtree:true});
    return () => { observer.disconnect(); entry.remove(); };
}
