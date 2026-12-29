import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldbook, normalizeSafeEntry } from '../worldbook-safe.mjs';

test('serialized, accent insensitive and no editor or activation calls', async () => {
    const names = ['Café'];
    const log = [];
    const host = {
        updateWorldInfoList() { log.push('refresh'); this.world_names = [...names]; },
        equalsIgnoreCaseAndAccents: (a,b) => !a.localeCompare(b,'en',{sensitivity:'base'}),
        saveWorldInfo(name,data,immediate) {
            assert.deepEqual(data,{entries:{}});
            assert.equal(immediate,true);
            names.push(name);
            log.push(name);
        },
    };
    assert.deepEqual(await Promise.all([1,2].map(() => createWorldbook(host,'CAFE'))),
        ['CAFE (2)','CAFE (3)']);
    assert.deepEqual(log,['refresh','CAFE (2)','refresh','refresh','CAFE (3)','refresh']);
    host.updateWorldInfoList = () => {};
    await assert.rejects(createWorldbook(host,'other'));
    assert.equal(names.length,3);
});
test('exact shared entry keys and safe defaults', () => {
    const keys = `uid key keysecondary comment content constant selective selectiveLogic addMemo order
        position disable excludeRecursion preventRecursion delayUntilRecursion probability useProbability
        depth group groupOverride groupWeight scanDepth caseSensitive matchWholeWords useGroupScoring
        automationId role vectorized sticky cooldown delay triggers ignoreBudget matchPersonaDescription
        matchCharacterDescription matchCharacterPersonality matchCharacterDepthPrompt matchScenario matchCreatorNotes`.split(/\s+/);
    const input = Object.assign(Object.create({ constant: true }), {
        characterFilter: {}, characterFilterNames: [], characterFilterFuture: true,
        outletName: 'x', unknown: 1, scanDepth: null, matchWholeWords: null,
    });
    const entry = normalizeSafeEntry(input);
    assert.equal(keys.length, 39);
    assert.deepEqual(Object.keys(entry).sort(), keys.sort());
    assert.equal(entry.selectiveLogic, 3);
    assert.equal(entry.scanDepth, 2);
    for (const key of ['selective', 'matchWholeWords', 'excludeRecursion', 'preventRecursion'])
        assert.equal(entry[key], true);
    for (const key of ['constant', 'ignoreBudget', ...keys.filter(k => /^match(?!WholeWords)/.test(k))])
        assert.equal(entry[key], false);
});

test('position is an integer in 0..6 and arrays are isolated', () => {
    for (const [position, expected] of [[7,6], [-1,0], [4,4], [3.9,3], ['7',6], [NaN,0]]) {
        const input = Object.freeze({ position, key: ['k'], probability: 0, constant: true });
        const safe = normalizeSafeEntry(input);
        assert.equal(safe.position, expected);
        assert.equal(safe.probability, 0);
        assert.equal(safe.constant, true);
        safe.key.push('new');
        assert.deepEqual(input.key, ['k']);
    }
});

test('creation saves normalized entries without modifying the source', async () => {
    const input = { 8: { uid: 8, content: 'demo', position: 7, outletName: 'x', characterFilterTags: ['x'] } };
    const names = [];
    await createWorldbook({
        updateWorldInfoList: () => names,
        equalsIgnoreCaseAndAccents: (a,b) => a === b,
        saveWorldInfo(name, data) {
            assert.deepEqual(data.entries[8], normalizeSafeEntry({ uid: 8, content: 'demo', position: 6 }));
            names.push(name);
        },
    }, 'demo', input);
    assert.equal(input[8].position, 7);
    assert.equal(input[8].outletName, 'x');
});
