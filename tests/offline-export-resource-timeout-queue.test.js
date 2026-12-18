'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { PassThrough } = require('node:stream'), { EventEmitter } = require('node:events');
const { ExportQueue } = require('../experiments/offline-export/queue.cjs');
const { acquireLock } = require('../experiments/offline-export/lease.cjs');

const asset = 'assets/sounds/bgm/test.m4a';
const timeout = { code: 'RESOURCE_TIMEOUT', path: asset, timeoutMs: 30000, phase: 'preflight', message: 'timeout' };
function sandbox(t, count = 1, concurrency = 1) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssv-resource-queue-'));
    const children = [];
    const options = {
        runtime: () => ({ available: true, missing: [], env: {} }),
        fork: (_, [snapshot], { env }) => {
            const child = new EventEmitter();
            Object.assign(child, { dir: path.dirname(snapshot), snapshot, env, connected: true, send() {},
                stderr: new PassThrough(), stdout: new PassThrough() });
            child.close = (code = 1) => { child.connected = false; child.emit('close', code); };
            child.report = (fields = timeout) => fs.writeFileSync(path.join(child.dir, 'failure.json'),
                JSON.stringify({ ...fields, attemptId: env.SSV_PROOF_ATTEMPT_ID }));
            child.succeed = () => {
                fs.writeFileSync(path.join(child.dir, path.basename(snapshot, '.json') + '.offline.mp4'), 'test-only worker output');
                child.close(0);
            };
            children.push(child); return child;
        },
        kill: () => assert.fail('not a live worker'),
    };
    const q = new ExportQueue(root, options);
    t.after(async () => {
        // Let write streams from the faked synchronous close events drain on Windows.
        for (const child of children) { child.stdout.destroy(); child.stderr.destroy(); }
        await new Promise(resolve => setTimeout(resolve, 50));
        const resolved = fs.realpathSync(root);
        assert.equal(path.dirname(resolved), fs.realpathSync(os.tmpdir()));
        assert(path.basename(resolved).startsWith('ssv-resource-queue-'));
        fs.rmSync(resolved, { recursive: true });
    });
    const { ids } = q.submit(Array.from({ length: count }, (_, i) => ({
        eventId: String(490280001 + i), eventType: 'special_communications', language: 'ja',
        content: JSON.stringify([{ id: '1', text: 'fixture' }]),
    })));
    q.start(ids, undefined, 'high-speed', concurrency, 'quick');
    return { q, ids, children, restart: () => new ExportQueue(root, options) };
}

test('many timeouts in two slots release every worker after close; next story completes', t => {
    const { q, ids, children } = sandbox(t, 9, 2);
    for (let i = 0; i < ids.length - 1; i++) {
        const child = children[i], count = children.length;
        child.emit('message', { type: 'resource-timeout', ...timeout });
        assert.equal(q.get(ids[i]).state, 'running');
        assert.equal(children.length, count, 'no slot released on IPC alone');
        child.report(); child.close();
        const job = q.get(ids[i]);
        assert.equal(job.state, 'paused'); assert.equal(job.pause.code, timeout.code);
        assert.equal(job.pause.inMemory, false);
        assert.deepEqual(job.pause.details, { path: asset, timeoutMs: 30000 });
        assert(!q.workers.has(ids[i])); assert(q.executions().length <= 2);
    }
    children.at(-1).succeed();
    assert.equal(q.get(ids.at(-1)).state, 'complete');
    assert.equal(q.list().activeWorkers, 0); assert.equal(q.list().parkedWorkers, 0);
    assert.equal(q.groupLease, null);
});

test('explicit retry is FIFO, reuses snapshot/cache/settings, and may wait again without duplicate jobs', async t => {
    const { q, ids, children, restart } = sandbox(t, 3);
    const original = children[0], savedCache = path.join(original.dir, 'cache/assets/images');
    fs.mkdirSync(savedCache, { recursive: true }); fs.writeFileSync(path.join(savedCache, 'already.png'), 'cached');
    original.report(); original.close();
    await q.resume(ids[0]); assert.equal(q.get(ids[0]).state, 'queued');
    await assert.rejects(q.resume(ids[0]));
    assert.equal(restart().get(ids[0]).state, 'paused', 'service restart never silently starts a scheduled resource retry');
    children[1].succeed(); assert.equal(q.get(ids[2]).state, 'running');
    children[2].succeed();
    const retried = children[3];
    assert.equal(retried.snapshot, original.snapshot);
    assert.notEqual(retried.env.SSV_PROOF_ATTEMPT_ID, original.env.SSV_PROOF_ATTEMPT_ID);
    for (const key of ['SSV_PROOF_MEMORY_MIB', 'SSV_PROOF_SPEED_MODE', 'SSV_PROOF_VERIFICATION'])
        assert.equal(retried.env[key], original.env[key]);
    assert.equal(fs.readFileSync(path.join(savedCache, 'already.png'), 'utf8'), 'cached');
    retried.report(); retried.close();
    const recovered = restart();
    assert.equal(recovered.list().parkedWorkers, 0); assert.equal(recovered.get(ids[0]).pause.details.path, asset);
    recovered.pauseAll(); await assert.rejects(recovered.resume(ids[0]), /全部开始/);
    await recovered.startAll();
    assert.equal(recovered.get(ids[0]).state, 'paused'); assert.equal(children.length, 4);
    await recovered.resume(ids[0]); children[4].succeed();
    assert.equal(recovered.get(ids[0]).state, 'complete'); assert.equal(recovered.jobs.length, 3);
});

test('service death after writing timeout evidence recovers a disk-backed wait, not other failures', t => {
    const { q, ids, children, restart } = sandbox(t, 2, 2);
    children[0].report();
    children[1].report({ ...timeout, code: 'HTTP_ERROR' });
    const recovered = restart();
    assert.equal(recovered.get(ids[0]).pause.code, 'RESOURCE_TIMEOUT');
    assert.equal(recovered.get(ids[1]).state, 'interrupted');
    children[0].close(); children[1].close();
    assert.equal(q.get(ids[1]).state, 'failed');
});

test('restart during worker teardown waits for lifetime release before allowing imports or dispatch', async t => {
    const { ids, children, restart } = sandbox(t, 2, 2);
    const releases = children.map((child, i) => {
        child.report();
        return acquireLock(path.join(child.dir, '../..', `.offline-lifetime-${ids[i]}.lock`));
    });
    const recovered = restart();
    try {
        assert.equal(recovered.list().activeWorkers, 2);
        assert.equal(recovered.get(ids[0]).state, 'pausing'); assert(!recovered.resources(ids[0]).editable);
        await assert.rejects(recovered.resume(ids[0]));
        recovered.cancel(ids[1]); assert.equal(recovered.get(ids[1]).state, 'cancelling');
        const extra = recovered.submit([{ eventId: '490289000', eventType: 'special_communications',
            content: '[{"text":"test"}]' }]).ids[0];
        await recovered.startAll(); assert.equal(recovered.get(extra).state, 'queued'); assert.equal(children.length, 2);
        releases.forEach(release => release()); children[0].close(); children[1].close();
        const deadline = Date.now() + 5000;
        while (children.length < 3 && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
        assert.equal(recovered.get(ids[0]).state, 'paused'); assert.equal(recovered.get(ids[1]).state, 'cancelled');
        assert.equal(recovered.get(extra).state, 'running'); children[2].succeed();
    } finally { releases.forEach(release => release()); }
});

test('stale report, invalid paths, and timeouts outside acquisition never pause a new attempt', async t => {
    const { q, ids, children, restart } = sandbox(t, 4);
    children[0].report(); children[0].close();
    await q.resume(ids[0]);
    for (const [i, fields] of [[1, { phase: 'render' }], [2, { path: 'assets/../x' }], [3, { code: 'HTTP_ERROR' }]]) {
        children[i].report({ ...timeout, ...fields }); children[i].close(); assert.equal(q.get(ids[i]).state, 'failed');
    }
    assert.equal(restart().get(ids[0]).state, 'interrupted', 'old failure.json is not restart evidence for the new attempt');
    children[4].stderr.write('fresh unrelated failure'); children[4].close();
    assert.equal(q.get(ids[0]).state, 'failed'); assert.match(q.get(ids[0]).error, /fresh unrelated failure/);
});

test('cancellation wins whether a timed-out worker is closing or already gone', t => {
    const { q, ids, children, restart } = sandbox(t, 2, 2);
    children[0].report(); children[0].emit('message', { type: 'resource-timeout', ...timeout });
    q.cancel(ids[0]); children[0].close();
    children[1].report(); children[1].close();
    assert.equal(q.get(ids[1]).state, 'paused'); q.cancel(ids[1]);
    const restored = restart();
    for (const id of ids) { assert.equal(restored.get(id).state, 'cancelled'); assert.equal(restored.get(id).pause, undefined); }
    assert.equal(q.workers.size, 0);
});
