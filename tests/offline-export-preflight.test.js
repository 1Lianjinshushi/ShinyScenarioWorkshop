'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Preflight, safeRelative, dependency, inspect, hashFile } = require('../experiments/offline-export/preflight.cjs');
function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ssv-preflight-'));
    const resolve = name => path.join(dir, name);
    const write = (name, value) => { fs.mkdirSync(path.dirname(resolve(name)), { recursive: true }); fs.writeFileSync(resolve(name), value); };
    return { dir, resolve, write, clean: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAvsAAAAASUVORK5CYII=', 'base64');
test('a download timeout identifies the exact child and yields before any further acquisition', async () => {
    const f = fixture(), calls = [];
    try {
        f.write('assets/sheet.json', JSON.stringify({meta:{image:'first.png'}}));
        const p = new Preflight({ resolve:f.resolve, acquire:async file => {
            calls.push(file);
            throw Object.assign(new Error('stall'), { code:'RESOURCE_TIMEOUT', timeoutMs:30000, timeoutKind:'idle' });
        }});
        await assert.rejects(p.ensureAll(['assets/sheet.json','assets/other.png']), e =>
            e.code === 'RESOURCE_TIMEOUT' && e.resourcePath === 'assets/first.png');
        assert.deepEqual(calls, ['assets/first.png']);
        assert.equal(p.report().failures.length, 0);
        assert.equal(p.report().status, 'waiting-resource');
        assert.equal(p.report().assetCounts.local, 1);
        assert.throws(() => p.assert(), /first.png/);
    } finally { f.clean(); }
});
test('an actual 404 is not masked by a later timeout; operation timeouts after acquisition are not download pauses', async () => {
    const f = fixture();
    try {
        const p = new Preflight({ resolve:f.resolve, acquire:async file => {
            throw Object.assign(new Error(file.endsWith('1') ? 'HTTP 404' : 'stall'),
                {code:file.endsWith('1') ? 'RESOURCE_HTTP' : 'RESOURCE_TIMEOUT'});
        }});
        await p.ensureAll(['assets/1','assets/2']);
        assert.equal(p.report().status, 'failed'); assert.equal(p.report().waitingResource, undefined);
        assert.throws(() => p.assert(), /HTTP 404/);
        const after = new Preflight({resolve:f.resolve, acquire:async () => {}});
        await after.stage('assets/3','audio-decode', async () => { throw Object.assign(new Error('decode'), {code:'RESOURCE_TIMEOUT'}); });
        assert.equal(after.report().status, 'failed');
    } finally { f.clean(); }
});
test('Spine atlas companions and spritesheet images are all checked and hashed once', async () => {
    const f = fixture(); let acquired = 0;
    try {
        f.write('assets/model/data.json', JSON.stringify({ bones: [{}] }));
        f.write('assets/model/data.atlas', 'a.png\nsize: 1,1\n\nb.png\nsize: 1,1\n');
        f.write('assets/model/a.png', png); f.write('assets/model/b.png', png);
        f.write('assets/ui.json', JSON.stringify({ meta: { image: ['ui.png'] } })); f.write('assets/ui.png', png);
        const p = new Preflight({ resolve: f.resolve, acquire: async () => { acquired++; throw new Error('missing'); } });
        assert.equal(p.report().status, 'incomplete');
        await p.ensure('assets/model/data.json'); await p.ensure('assets/ui.json'); await p.ensure('assets/model/data.json');
        p.assert(); assert.equal(p.inventory.size, 6); assert.equal(acquired, 0);
        p.finished = true; assert.equal(p.report().status, 'passed');
        assert.equal(p.inventory.get('assets/ui.png').sha256, await hashFile(f.resolve('assets/ui.png')));
    } finally { f.clean(); }
});
test('reports missing model pages, voice and movie together before encoding', async () => {
    const f = fixture();
    try {
        f.write('assets/model/data.json', JSON.stringify({ bones: [{}] }));
        f.write('assets/model/data.atlas', 'missing.png\nsize: 1,1\n\nmissing2.png\nsize: 1,1\n');
        const p = new Preflight({ resolve: f.resolve, acquire: async () => { throw new Error('HTTP 404'); } });
        for (const file of ['assets/model/data.json', 'assets/voice.m4a', 'assets/card.mp4']) await p.ensure(file);
        assert.equal(p.failures.length, 4); assert.equal(p.report().ok, false);
        assert.throws(() => p.assert(), /missing.png[\s\S]*missing2.png[\s\S]*voice.m4a[\s\S]*card.mp4/);
    } finally { f.clean(); }
});
test('bad cached HTML, JSON and image fail without silently replacing user cache', async () => {
    const f = fixture();
    try {
        f.write('assets/fake.m4a', '<html>unavailable</html>'); f.write('assets/bad.json', '{'); f.write('assets/bad.png', 'bad');
        const p = new Preflight({ resolve: f.resolve, acquire: async () => { throw new Error('must not replace'); } });
        for (const name of ['fake.m4a', 'bad.json', 'bad.png']) await p.ensure('assets/' + name);
        assert.equal(p.failures.length, 3);
        assert.equal(fs.readFileSync(f.resolve('assets/bad.png'), 'utf8'), 'bad');
        await p.stage('font', 'decode', async () => { throw new Error('cannot decode'); });
        assert.equal(p.failures.at(-1).stage, 'decode');
    } finally { f.clean(); }
});
test('resource paths cannot escape cache/root via dependencies', () => {
    for (const value of ['../assets/a', '/assets/a', 'assets/../private', 'assets\\a', 'assets/a?x=1']) assert.throws(() => safeRelative(value));
    for (const value of ['../a.png', '/a.png', 'https://example/a.png', '..\\a.png']) assert.throws(() => dependency('assets/ui/data.json', value));
    assert.equal(dependency('assets/ui/data.json', 'sheet.png'), 'assets/ui/sheet.png');
});
test('oversized PNG rejected from header before decode allocation', () => {
    const f = fixture();
    try {
        const bytes = Buffer.from(png); bytes.writeUInt32BE(100000, 16); bytes.writeUInt32BE(100000, 20);
        f.write('assets/huge.png', bytes);
        assert.throws(() => inspect(f.resolve('assets/huge.png'), 'assets/huge.png'), /dimensions/);
    } finally { f.clean(); }
});

test('live progress includes downloads, discovered dependencies and exact completion counts', async () => {
    const f = fixture(), events = [];
    try {
        f.write('assets/model/data.json', JSON.stringify({ bones: [{}] }));
        f.write('assets/model/data.atlas', 'a.png\nsize: 1,1\n\nb.png\nsize: 1,1\n');
        f.write('assets/model/a.png', png);
        const p = new Preflight({ resolve: f.resolve, acquire: async relative => {
            assert.equal(relative, 'assets/model/b.png'); throw new Error('HTTP 404');
        }, onProgress: (detail, force) => events.push({ ...detail, force }) });
        await p.ensureAll(['assets/model/data.json', 'assets/model/a.png', 'assets/model/data.json']);
        const last = events.at(-1);
        assert.equal(last.preflightDone, 4); assert.equal(last.preflightTotal, 4);
        assert.equal(last.resources, 3); assert.equal(last.resourceFailureCount, 1);
        assert.ok(events.some(e => e.preflightPhase === 'resource-download' && e.currentResource === 'assets/model/b.png'));
        assert.ok(events.some(e => e.force && e.resourceFailures[0]?.resource === 'assets/model/b.png'));
        assert.equal(last.resourceFailures[0].error, 'HTTP 404');
        assert.throws(() => p.assert(), /b.png/);
    } finally { f.clean(); }
});

test('live failure preview is bounded but full report retains all actionable failures', async () => {
    const f = fixture(), events = [];
    try {
        const p = new Preflight({ resolve: f.resolve, acquire: async () => { throw new Error('x'.repeat(2000)); },
            onProgress: detail => events.push(detail) });
        await p.ensureAll(Array.from({ length: 25 }, (_, i) => `assets/${i}.jpg`));
        const last = events.at(-1);
        assert.equal(last.resourceFailureCount, 25); assert.equal(last.resourceFailures.length, 20);
        assert.equal(last.resourceFailures[0].error.length, 600);
        assert.equal(p.report().failures.length, 25); assert.equal(p.report().failures[0].error.length, 2000);
        assert.equal(last.preflightDone, 25); assert.equal(last.preflightTotal, 25);
    } finally { f.clean(); }
});

test('audio cache and decode share one item count and report cache hits separately', async () => {
    const events = [], p = new Preflight({ resolve: () => '', acquire: async () => {}, onProgress: d => events.push(d) });
    p.beginPhase('audio-cache', 2);
    await p.stage('assets/cached.m4a', 'audio-decode', async () => {
        p.update({ preflightPhase: 'audio-cache', audioCacheHits: 1, audioDecodedCount: 0 });
    });
    await p.stage('assets/new.m4a', 'audio-decode', async () => {
        p.update({ preflightPhase: 'audio-cache' });
        p.update({ preflightPhase: 'audio-decode', currentResourceRatio: 0.5 });
        p.update({ audioDecodedCount: 1, currentResourceRatio: 0 });
    });
    assert.equal(events.at(-1).preflightDone, 2); assert.equal(events.at(-1).preflightTotal, 2);
    assert.equal(events.at(-1).audioCacheHits, 1); assert.equal(events.at(-1).audioDecodedCount, 1);
    assert.ok(events.some(e => e.preflightDone === 1 && e.currentResource === 'assets/new.m4a' && e.currentResourceRatio === 0.5));
});

test('cancel and safety abort inside preprocessing are not mislabeled missing resources', async () => {
    for (const error of [new Error('Export cancelled'), Object.assign(new Error('disk safety'), { fatal: true })]) {
        const p = new Preflight({ resolve: () => '', acquire: async () => {} });
        p.beginPhase('audio-decode', 2);
        await assert.rejects(p.stage('assets/a.m4a', 'audio-decode', async () => { throw error; }), e => e === error);
        assert.equal(p.failures.length, 0); assert.equal(p.progressDetail.preflightDone, 0);
    }
    const f = fixture();
    try {
        f.write('assets/model/data.json', JSON.stringify({ bones: [{}] }));
        let calls = 0;
        const p = new Preflight({ resolve: f.resolve, acquire: async () => {}, checkpoint: async () => {
            if (++calls === 2) throw new Error('Export cancelled');
        } });
        await assert.rejects(p.ensureAll(['assets/model/data.json']), /cancelled/);
        assert.equal(p.failures.length, 0);
    } finally { f.clean(); }
});

test('worker stops before audio preprocessing for missing files and invalid images', async () => {
    const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '../experiments/offline-export/run.cjs'), 'utf8');
    const start = source.indexOf('        const resources = await page.evaluate');
    const end = source.indexOf('        // Report an unavailable shared decoder', start);
    assert.ok(start > 0 && end > start);
    for (const bad of ['missing', 'invalid-image']) {
        const f = fixture();
        try {
            if (bad === 'invalid-image') f.write('assets/card.jpg', 'not an image');
            const p = new Preflight({ resolve: f.resolve, acquire: async () => { throw new Error('HTTP 404'); } });
            let evaluations = 0, reachedAudio = false;
            const context = { raw: [], options: {}, preflight: p, inventory: p.inventory,
                resourcePath: url => url.replace(/^\.\//, ''), json: () => {}, assertPreflight: () => p.assert(),
                prepareMovies: async () => { throw new Error('must not process movies'); },
                page: { evaluate: async () => {
                    evaluations++;
                    if (evaluations === 1) return [['image', './assets/card.jpg']];
                    if (evaluations === 2) return; // font check
                    throw new Error('Image could not be decoded');
                } }, markAudio: () => { reachedAudio = true; } };
            await assert.rejects(vm.runInNewContext(`(async () => { ${source.slice(start, end)}; markAudio(); })()`, context), /导出前检查未通过/);
            assert.equal(reachedAudio, false);
            assert.equal(evaluations, bad === 'missing' ? 1 : 3);
            assert.equal(p.failures[0].stage, bad === 'missing' ? 'resource' : 'image-decode');
        } finally { f.clean(); }
    }
});

test('preflight clocks cover cache/decode/transfer/writes as one audio group without resetting item progress', async () => {
    let now = 0;
    const events = [], p = new Preflight({ resolve: () => '', acquire: async () => {}, now: () => now,
        onProgress: d => events.push(d) });
    p.beginPhase('resource-check', 1); now = 1500;
    p.update({ preflightPhase: 'resource-download' });
    assert.equal(p.timing().preflightPhaseElapsedSeconds, 1.5);
    now = 2000; p.beginPhase('audio-cache', 2);
    await p.stage('a.m4a', 'audio-decode', async () => {
        await p.measure('audio-cache-read', async () => { now = 2500; });
        await p.measure('audio-decode', async () => {
            now = 3000; p.update({ preflightPhase: 'audio-transfer', currentResourceRatio: .5 }); now = 5000;
        });
        await p.measure('audio-cache-write', async () => { now = 6000; });
    });
    assert.equal(p.progressDetail.preflightDone, 1);
    assert.equal(p.progressDetail.currentResourceRatio, 0);
    assert.equal(p.timing().preflightPhaseElapsedSeconds, 4);
    assert.equal(p.timing().preflightElapsedSeconds, 6);
    now = 7000; // wait heartbeat can query these clocks without resetting them
    assert.equal(p.timing().preflightPhaseElapsedSeconds, 5);
    assert.deepEqual(p.report().operationTimings, {
        'audio-cache-read': { count: 1, seconds: .5 },
        'audio-decode': { count: 1, seconds: 2.5 },
        'audio-cache-write': { count: 1, seconds: 1 },
    });
    p.beginPhase('encoder-support', 1);
    assert.equal(p.timing().preflightPhaseElapsedSeconds, 0);
    assert.equal(p.timing().preflightElapsedSeconds, 7);
    await assert.rejects(p.measure('encoder-support', async () => { now = 8000; throw new Error('test'); }), /test/);
    assert.equal(p.report().operationTimings['encoder-support'].seconds, 1);
});
