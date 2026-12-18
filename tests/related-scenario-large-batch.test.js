'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const search = require('../scripts/RelatedScenarioSearch.js');
const core = require('../scripts/GameUpdateMonitorCore.js');
const batch = require('../scripts/OfflineBatchCsvQueue.js');
const entries = Array.from({ length: 112 }, (_, i) => ({ eventType: 'special_communications', eventId: String(490280001 + i) }));

test('full indexed group covers 112 holiday stories including suffix 00 and gaps without crossing groups', async () => {
    const candidates = search.indexedCandidates([...entries, { eventType: 'produce_events', eventId: '202601401' }],
        'special_communications', '490280099', core.classifyScenario);
    assert.equal(candidates.length, 112); assert(candidates.some(x => x.eventId === '490280100'));
    let inflight = 0, peak = 0; const calls = new Map();
    const result = await search.scanCandidates({ candidates, fetchOne: async (type, id) => {
        calls.set(id, (calls.get(id) || 0) + 1);
        inflight++; peak = Math.max(peak, inflight); await new Promise(resolve => setImmediate(resolve)); inflight--;
        if (['490280022', '490280099'].includes(id)) throw new Error('HTTP 502');
        if (id === '490280010' && calls.get(id) === 1) throw new Error('transient');
        return { tracks: [{ id, text: 'fixture' }] };
    } });
    assert.equal(result.hits.length, 110); assert.equal(result.tested, 112); assert(peak <= 4);
    assert.deepEqual(result.misses.map(x => x.eventId), ['490280022', '490280099']);
    assert.equal(calls.get('490280010'), 2); assert.equal(result.hits.at(-1).eventId, '490280112');
});

test('large manifest is stored once, retains all IDs and reads legacy manifests', () => {
    const values = new Map(), storage = { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v) };
    search.saveManifest({ hits: entries }, storage);
    assert.equal(search.loadManifest('special_communications', '490280100', storage).hits.length, 112);
    assert([...values.values()].reduce((n, s) => n + s.length, 0) < 60000);
    search.saveManifest({ hits: entries }, storage); assert.equal(values.size, 113);
    storage.setItem(search.manifestKey('produce_events', '200702001'), JSON.stringify({ version: 1, hits: [{ eventType: 'produce_events', eventId: '200702001' }] }));
    assert.equal(search.loadManifest('produce_events', '200702001', storage).hits.length, 1);
});

for (const count of [28, 112]) test(`${count} export snapshots are chunked without truncation or reordering`, () => {
    const items = Array.from({ length: count }, (_, id) => ({ id, content: '测试' }));
    const groups = batch.submissionChunks(items);
    assert.deepEqual(groups.flat(), items); assert(groups.every(group => group.length <= 20));
});
