import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readJournal } from '../journal-reader.mjs';

test('active branch, book, ordered SHA-256, exclusions and edits', async () => {
    const chat = ['one','two'].map(mes => ({mes,extra:{storyJournalId:mes}}));
    const hash = chat.map(m => createHash('sha256').update(m.mes).digest('hex')).join('+');
    const r = {bookId:'b',branchId:'x',sourceIds:['one','two'],text:'ok',valid:true,contentVersion:hash};
    const db = {activeBranchId:'x',bookId:'b',records:[r,...[
        {branchId:'y'},{bookId:'c'},{retired:true},{imported:true},{displayOnly:true},
        {contentVersion:'wrong'},{valid:false},{sourceIds:['two','one']},{sourceState:'partial'},
    ].map(x => ({...r,...x}))]};
    const ctx = {chat,chatMetadata:{storyJournal:db}};
    const before = JSON.stringify(ctx);
    assert.deepEqual(await readJournal(ctx),['ok']);
    assert.equal(JSON.stringify(ctx),before);
    db.settings = {excludedSourceIds:['one']};
    assert.deepEqual(await readJournal(ctx),[]);
    db.settings = {};
    chat[1].mes = 'edited';
    assert.deepEqual(await readJournal(ctx),[]);
});