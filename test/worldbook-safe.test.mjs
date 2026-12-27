import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorldbook } from '../worldbook-safe.mjs';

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