import test from 'node:test';
import assert from 'node:assert/strict';
import { createPodcastBgmStore } from '../podcast-bgm-store.mjs';

function createMemoryStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    const storage = {
        writes: 0,
        removes: 0,
        map,
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            storage.writes += 1;
            map.set(key, String(value));
        },
        removeItem(key) {
            storage.removes += 1;
            map.delete(key);
        },
    };
    return storage;
}

function makeClock(start = 1700000000000) {
    let t = start;
    return {
        now: () => t,
        advance(ms) {
            t += ms;
            return t;
        },
    };
}

test('episode CRUD, validation, trimming, upsert, and clone isolation', () => {
    const storage = createMemoryStorage();
    const clock = makeClock(1000);
    const store = createPodcastBgmStore({ storage, now: clock.now });

    assert.equal(store.isDegraded(), false);
    assert.deepEqual(store.listEpisodes(), []);

    assert.throws(() => store.addEpisode({ url: '' }), TypeError);
    assert.throws(() => store.addEpisode({ url: '   ' }), TypeError);
    assert.throws(() => store.addEpisode({ url: 123 }), TypeError);
    assert.throws(() => store.addEpisode({ url: 'https://example.invalid/a.mp3', mode: 'bad' }), TypeError);

    const longTitle = '  ' + '字'.repeat(150) + '  ';
    const ep1 = store.addEpisode({ title: longTitle, url: ' https://example.invalid/1.mp3 ' });
    assert.ok(ep1.id.startsWith('ep_'));
    assert.equal(ep1.title.length, 120);
    assert.equal(ep1.url, 'https://example.invalid/1.mp3');
    assert.equal(ep1.mode, 'direct');
    assert.equal(ep1.isSignedExpiring, false);
    assert.equal(ep1.ephemeral, false);
    assert.equal(ep1.createdAt, 1000);

    // Mutating returned object must not affect store state.
    ep1.title = 'mutated';
    assert.notEqual(store.listEpisodes()[0].title, 'mutated');

    const ep2 = store.addEpisode({ id: 'ep-custom', title: '   ', url: 'https://example.invalid/2.mp3', mode: 'external' });
    assert.equal(ep2.id, 'ep-custom');
    assert.equal(ep2.title, '未命名单集');
    assert.equal(ep2.mode, 'external');
    assert.notEqual(ep1.id, ep2.id);

    clock.advance(500);
    const updated = store.addEpisode({ id: 'ep-custom', title: '第二集', url: 'https://example.invalid/2b.mp3', mode: 'direct' });
    assert.equal(updated.createdAt, 1000);
    assert.equal(updated.title, '第二集');
    assert.equal(updated.mode, 'direct');
    assert.equal(store.listEpisodes().length, 2);

    const raw = JSON.parse(storage.getItem('hmt:media:v1'));
    assert.equal(raw.version, 1);
    assert.equal(raw.episodes.length, 2);
});

test('bookmark rules enforce <=5s ignore, integer floor, <15s tail delete, ended delete, and 3s rewind clamp', () => {
    const storage = createMemoryStorage();
    const clock = makeClock(5000);
    const store = createPodcastBgmStore({ storage, now: clock.now });
    store.addEpisode({ id: 'ep1', title: 'Ep 1', url: 'https://example.invalid/1.mp3' });
    const writesBefore = storage.writes;

    // Invalid inputs and <= 5s do not save or write.
    assert.equal(store.saveBookmark('', 30, 100), null);
    assert.equal(store.saveBookmark('ep1', 30, 0), null);
    assert.equal(store.saveBookmark('ep1', 30, -10), null);
    assert.equal(store.saveBookmark('ep1', NaN, 100), null);
    assert.equal(store.saveBookmark('ep1', 30, Infinity), null);
    assert.equal(store.saveBookmark('ep1', -2, 100), null);
    assert.equal(store.saveBookmark('ep1', 0, 100), null);
    assert.equal(store.saveBookmark('ep1', 5, 100), null);
    assert.equal(storage.writes, writesBefore);
    assert.equal(store.getBookmark('ep1'), null);
    assert.equal(store.getResumePosition('ep1', 100), 0);

    // > 5s saves integer seconds.
    const bm = store.saveBookmark('ep1', 5.9, 100.8);
    assert.deepEqual(bm, { position: 5, duration: 100, updatedAt: 5000 });
    bm.position = 99;
    assert.equal(store.getBookmark('ep1').position, 5);
    assert.equal(store.getResumePosition('ep1', 100), 2);

    // Exactly 15s remaining saves; 14.9s remaining deletes existing bookmark.
    clock.advance(1000);
    const atBoundary = store.saveBookmark('ep1', 85, 100);
    assert.deepEqual(atBoundary, { position: 85, duration: 100, updatedAt: 6000 });
    assert.equal(store.getResumePosition('ep1', 100), 82);
    assert.equal(store.getResumePosition('ep1', 70), 70);
    assert.equal(store.getResumePosition('ep1', undefined), 82);
    assert.equal(store.getResumePosition('ep1', NaN), 82);

    assert.equal(store.saveBookmark('ep1', 85.1, 100), null);
    assert.equal(store.getBookmark('ep1'), null);

    // ended: true deletes existing bookmark and persists.
    store.saveBookmark('ep1', 40, 120);
    assert.equal(store.getBookmark('ep1').position, 40);
    const writesBeforeEnd = storage.writes;
    assert.equal(store.saveBookmark('ep1', 40, 120, { ended: true }), null);
    assert.equal(store.getBookmark('ep1'), null);
    assert.equal(storage.writes, writesBeforeEnd + 1);

    // clearBookmark & clearAllBookmarks
    store.saveBookmark('ep1', 20, 100);
    assert.equal(store.clearBookmark('missing'), false);
    assert.equal(store.clearBookmark('ep1'), true);
    assert.equal(store.getBookmark('ep1'), null);

    store.saveBookmark('ep1', 25, 100);
    store.clearAllBookmarks();
    assert.equal(store.getBookmark('ep1'), null);
    assert.deepEqual(JSON.parse(storage.getItem('hmt:media:v1')).bookmarks, {});
});

test('canBookmark false and ephemeral/signed items NEVER write to persistent storage', () => {
    const storage = createMemoryStorage();
    const store = createPodcastBgmStore({ storage });

    const epSigned = store.addEpisode({
        id: 'ep-signed',
        title: 'Signed Ep',
        url: 'https://example.invalid/signed.mp3?sig=temp',
        isSignedExpiring: true,
    });
    assert.equal(epSigned.isSignedExpiring, true);
    assert.equal(epSigned.ephemeral, true);

    const epEphemeral = store.addEpisode({
        id: 'ep-eph',
        title: 'Ephemeral Ep',
        url: 'https://example.invalid/eph.mp3',
        ephemeral: true,
    });
    assert.equal(epEphemeral.ephemeral, true);

    const bgmSigned = store.addBgm({
        id: 'bgm-signed',
        title: 'Signed BGM',
        url: 'https://example.invalid/bgm.mp3?sig=temp',
        isSignedExpiring: true,
    });
    assert.equal(bgmSigned.isSignedExpiring, true);
    assert.equal(bgmSigned.ephemeral, true);

    assert.equal(store.saveBookmark('ep-signed', 30, 120), null);
    assert.equal(store.saveBookmark('ep-eph', 30, 120), null);
    assert.equal(store.saveBookmark('ep-normal', 30, 120, { canBookmark: false }), null);
    assert.equal(store.saveBookmark('ep-normal', 30, 120, { ephemeral: true }), null);

    assert.equal(storage.writes, 0);
    assert.equal(storage.getItem('hmt:media:v1'), null);

    // Persisted episode with bookmark downgraded to signed expiring purges storage copy + bookmark.
    store.addEpisode({ id: 'ep-p', title: 'Normal', url: 'https://example.invalid/n.mp3' });
    store.saveBookmark('ep-p', 30, 120);
    assert.equal(JSON.parse(storage.getItem('hmt:media:v1')).episodes.length, 1);
    assert.equal(JSON.parse(storage.getItem('hmt:media:v1')).bookmarks['ep-p'].position, 30);

    store.addEpisode({ id: 'ep-p', title: 'Now Signed', url: 'https://example.invalid/n.mp3?sig=1', isSignedExpiring: true });
    assert.equal(store.getBookmark('ep-p'), null);
    const persisted = JSON.parse(storage.getItem('hmt:media:v1'));
    assert.deepEqual(persisted.episodes, []);
    assert.deepEqual(persisted.bookmarks, {});
    assert.deepEqual(persisted.bgm, []);
});

test('removeEpisode cascades bookmark deletion and clearEpisodes clears bookmarks', () => {
    const storage = createMemoryStorage();
    const store = createPodcastBgmStore({ storage });

    store.addEpisode({ id: 'ep1', url: 'https://example.invalid/1.mp3' });
    store.addEpisode({ id: 'ep2', url: 'https://example.invalid/2.mp3' });
    store.saveBookmark('ep1', 30, 200);
    store.saveBookmark('ep2', 45, 200);

    assert.equal(store.removeEpisode('nonexistent'), false);
    assert.equal(store.removeEpisode('ep1'), true);
    assert.equal(store.getBookmark('ep1'), null);
    assert.equal(store.getBookmark('ep2').position, 45);
    assert.deepEqual(store.listEpisodes().map(e => e.id), ['ep2']);

    store.clearEpisodes();
    assert.deepEqual(store.listEpisodes(), []);
    assert.equal(store.getBookmark('ep2'), null);
    const persisted = JSON.parse(storage.getItem('hmt:media:v1'));
    assert.deepEqual(persisted.episodes, []);
    assert.deepEqual(persisted.bookmarks, {});
});

test('BGM add, remove, moveBgm reorder, modes, and pickNextBgm', () => {
    const storage = createMemoryStorage();
    const store = createPodcastBgmStore({ storage });

    assert.equal(store.getBgmMode(), 'list');
    assert.equal(store.pickNextBgm(null), null);
    assert.throws(() => store.addBgm({ url: '' }), TypeError);
    assert.throws(() => store.setBgmMode('random'), TypeError);

    const only = store.addBgm({ id: 'b1', title: '   ', url: 'https://example.invalid/b1.mp3' });
    assert.equal(only.title, '未命名曲目');
    assert.equal(store.pickNextBgm('b1').id, 'b1');

    store.addBgm({ id: 'b2', title: 'Track 2', url: 'https://example.invalid/b2.mp3' });
    store.addBgm({ id: 'eph', title: 'Temp', url: 'https://example.invalid/eph.mp3', isSignedExpiring: true });
    store.addBgm({ id: 'b3', title: 'Track 3', url: 'https://example.invalid/b3.mp3' });

    // Clamping and invalid deltas.
    assert.equal(store.moveBgm('b1', -1), false);
    assert.equal(store.moveBgm('b3', 1), false);
    assert.equal(store.moveBgm('b1', 0), false);
    assert.equal(store.moveBgm('b1', 1.5), false);
    assert.equal(store.moveBgm('missing', 1), false);

    // Moving ephemeral item without changing persisted order should not write.
    const writesBeforeEphMove = storage.writes;
    assert.equal(store.moveBgm('eph', -1), true);
    assert.deepEqual(store.listBgm().map(b => b.id), ['b1', 'eph', 'b2', 'b3']);
    assert.equal(storage.writes, writesBeforeEphMove);

    // Moving persisted item past another persisted item persists new order.
    assert.equal(store.moveBgm('b3', -99), true);
    assert.deepEqual(store.listBgm().map(b => b.id), ['b3', 'b1', 'eph', 'b2']);
    assert.deepEqual(
        JSON.parse(storage.getItem('hmt:media:v1')).bgm.map(b => b.id),
        ['b3', 'b1', 'b2'],
    );

    // List mode wraps forward and backward.
    assert.equal(store.pickNextBgm('b2', 1).id, 'b3');
    assert.equal(store.pickNextBgm('b3', -1).id, 'b2');
    assert.equal(store.pickNextBgm('unknown', 1).id, 'b3');
    assert.equal(store.pickNextBgm('unknown', -1).id, 'b2');

    // Single mode repeats current if found, else first.
    assert.equal(store.setBgmMode('single'), 'single');
    assert.equal(store.pickNextBgm('b1', 1).id, 'b1');
    assert.equal(store.pickNextBgm('unknown', 1).id, 'b3');

    // Shuffle never repeats currentId with >1 items, even at rng boundaries.
    assert.equal(store.setBgmMode('shuffle'), 'shuffle');
    for (const r of [0, 0.25, 0.5, 0.75, 0.999999, 1]) {
        const next = store.pickNextBgm('b1', 1, () => r);
        assert.ok(next);
        assert.notEqual(next.id, 'b1');
    }

    assert.equal(store.removeBgm('missing'), false);
    assert.equal(store.removeBgm('eph'), true);
    assert.equal(store.removeBgm('b1'), true);
    assert.deepEqual(store.listBgm().map(b => b.id), ['b3', 'b2']);

    store.clearBgm();
    assert.deepEqual(store.listBgm(), []);
});

test('re-instantiating store restores persisted state and mode without ephemeral items', () => {
    const storage = createMemoryStorage();
    const store1 = createPodcastBgmStore({ storage });

    store1.addEpisode({ id: 'ep1', title: 'Persisted Ep', url: 'https://example.invalid/ep1.mp3' });
    store1.addEpisode({ id: 'ep-tmp', title: 'Temp Ep', url: 'https://example.invalid/tmp.mp3', isSignedExpiring: true });
    store1.saveBookmark('ep1', 50, 300);
    store1.saveBookmark('ep-tmp', 50, 300);
    store1.addBgm({ id: 'b1', title: 'B1', url: 'https://example.invalid/b1.mp3' });
    store1.addBgm({ id: 'b-tmp', title: 'BT', url: 'https://example.invalid/bt.mp3', isSignedExpiring: true });
    store1.addBgm({ id: 'b2', title: 'B2', url: 'https://example.invalid/b2.mp3' });
    store1.moveBgm('b2', -2);
    store1.setBgmMode('shuffle');

    const store2 = createPodcastBgmStore({ storage });
    assert.equal(store2.isDegraded(), false);
    assert.deepEqual(store2.listEpisodes().map(e => e.id), ['ep1']);
    assert.equal(store2.getBookmark('ep1').position, 50);
    assert.equal(store2.getBookmark('ep-tmp'), null);
    assert.deepEqual(store2.listBgm().map(b => b.id), ['b2', 'b1']);
    assert.equal(store2.getBgmMode(), 'shuffle');
});

test('storage errors degrade cleanly to in-memory mode and corrupted JSON does not throw', () => {
    // Missing storage.
    const noStorage = createPodcastBgmStore({ storage: null });
    assert.equal(noStorage.isDegraded(), true);
    noStorage.addEpisode({ id: 'ep1', url: 'https://example.invalid/1.mp3' });
    assert.equal(noStorage.listEpisodes().length, 1);

    // SecurityError on getItem.
    const secStorage = {
        getItem() {
            const err = new Error('blocked');
            err.name = 'SecurityError';
            throw err;
        },
        setItem() {},
        removeItem() {},
    };
    const secStore = createPodcastBgmStore({ storage: secStorage });
    assert.equal(secStore.isDegraded(), true);
    secStore.addBgm({ id: 'b1', url: 'https://example.invalid/b1.mp3' });
    assert.equal(secStore.listBgm().length, 1);

    // QuotaExceededError on setItem.
    const quotaStorage = {
        getItem() { return null; },
        setItem() {
            const err = new Error('full');
            err.name = 'QuotaExceededError';
            throw err;
        },
        removeItem() {},
    };
    const quotaStore = createPodcastBgmStore({ storage: quotaStorage });
    assert.equal(quotaStore.isDegraded(), false);
    quotaStore.addEpisode({ id: 'ep1', url: 'https://example.invalid/1.mp3' });
    assert.equal(quotaStore.isDegraded(), true);
    assert.equal(quotaStore.listEpisodes().length, 1);

    // Corrupted JSON and unexpected schema version do not throw or degrade.
    for (const raw of ['{not json', '[]', 'null', JSON.stringify({ version: 99, episodes: [{ id: 'x', url: 'https://example.invalid/x.mp3' }] })]) {
        const corruptStorage = createMemoryStorage({ 'hmt:media:v1': raw });
        const s = createPodcastBgmStore({ storage: corruptStorage });
        assert.equal(s.isDegraded(), false);
        assert.deepEqual(s.listEpisodes(), []);
        assert.deepEqual(s.listBgm(), []);
        assert.equal(s.getBgmMode(), 'list');
    }

    // Tampered storage containing ephemeral item and its bookmark is skipped during hydration.
    const tamperedStorage = createMemoryStorage({
        'hmt:media:v1': JSON.stringify({
            version: 1,
            episodes: [
                { id: 'keep', title: 'Keep', url: 'https://example.invalid/keep.mp3', mode: 'direct' },
                { id: 'drop', title: 'Drop', url: 'https://example.invalid/drop.mp3', isSignedExpiring: true },
            ],
            bookmarks: {
                keep: { position: 20, duration: 100, updatedAt: 1 },
                drop: { position: 20, duration: 100, updatedAt: 1 },
            },
            bgm: [
                { id: 'b-keep', title: 'Keep', url: 'https://example.invalid/k.mp3' },
                { id: 'b-drop', title: 'Drop', url: 'https://example.invalid/d.mp3', ephemeral: true },
            ],
            bgmMode: 'single',
        }),
    });
    const sanitized = createPodcastBgmStore({ storage: tamperedStorage });
    assert.deepEqual(sanitized.listEpisodes().map(e => e.id), ['keep']);
    assert.equal(sanitized.getBookmark('keep').position, 20);
    assert.equal(sanitized.getBookmark('drop'), null);
    assert.deepEqual(sanitized.listBgm().map(b => b.id), ['b-keep']);
    assert.equal(sanitized.getBgmMode(), 'single');
});

test('clearAll clears all state, resets mode, and removes namespace key', () => {
    const storage = createMemoryStorage();
    const store = createPodcastBgmStore({ storage });

    store.addEpisode({ id: 'ep1', url: 'https://example.invalid/1.mp3' });
    store.saveBookmark('ep1', 30, 120);
    store.addBgm({ id: 'b1', url: 'https://example.invalid/b1.mp3' });
    store.setBgmMode('shuffle');

    assert.ok(storage.map.has('hmt:media:v1'));
    store.clearAll();
    assert.equal(storage.map.has('hmt:media:v1'), false);
    assert.equal(storage.removes, 1);
    assert.deepEqual(store.listEpisodes(), []);
    assert.equal(store.getBookmark('ep1'), null);
    assert.deepEqual(store.listBgm(), []);
    assert.equal(store.getBgmMode(), 'list');

    // removeItem throwing degrades cleanly.
    const badRemove = {
        getItem() { return null; },
        setItem() {},
        removeItem() { throw new Error('denied'); },
    };
    const s = createPodcastBgmStore({ storage: badRemove });
    s.clearAll();
    assert.equal(s.isDegraded(), true);
});
