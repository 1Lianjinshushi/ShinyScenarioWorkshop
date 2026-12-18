'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const helper = require('../scripts/OfflinePreflightProgress.js');
test('legacy interruption distinguishes last reported work from the unknown cause; real exit evidence is preserved', () => {
    const old = {state:'interrupted',error:'上次后台服务中断，内存中的断点已失效；请重新提交。',progress:{preflightPhase:'audio-cache-read',preflightDone:26,preflightTotal:57}};
    assert.match(helper.jobError(old), /旧版未记录退出原因.*读取音频缓存（26\/57）/);
    assert.equal(helper.jobError({...old, error:'异常退出（退出码 17）'}),'异常退出（退出码 17）');
    assert.equal(helper.storageWarning({persistenceWarning:'状态未保存',workLogWarning:'日志无法写入'}),'状态未保存；日志无法写入');
    assert.equal(helper.storageWarning({}), '');
});
test('the labels distinguish local work, shared-original reuse and real downloads', () => {
    assert.match(helper.describe({preflightPhase:'resource-shared', assetCounts:{local:12,shared:3,downloaded:1}}),
        /本地 12、共享 BGM 3、本次下载 1/);
    assert.match(helper.label({preflightPhase:'resource-download'}), /联网下载/);
    assert.match(helper.describe({preflightPhase:'audio-decode'}), /本地处理，不下载/);
});

test('phase progress counts completed items, not total video percent', () => {
    const p = { preflightPhase: 'audio-decode', preflightDone: 8, preflightTotal: 44,
        currentResource: './assets/sounds/test.m4a', audioCacheHits: 8, audioDecodedCount: 0 };
    assert.equal(helper.ratio(p), 8 / 44);
    assert.match(helper.describe(p), /解码音频 · 8\/44 项/);
    assert.match(helper.describe(p), /缓存复用 8 项，已解码 0 项/);
    assert.match(helper.describe(p), /assets\/sounds\/test\.m4a/);
    assert.doesNotMatch(helper.describe(p), /缺失|失败/);
});

test('every worker phase has a readable label and handles no work safely', () => {
    for (const phase of ['runtime-file', 'runtime-tool', 'resource-check', 'resource-download',
        'font-decode', 'image-decode', 'movie-decode', 'audio-context', 'audio-cache', 'audio-decode',
        'audio-cache-read', 'audio-cache-write', 'audio-transfer', 'encoder-support']) {
        assert.notEqual(helper.describe({ preflightPhase: phase }), '已检查 0 项资源');
        assert.equal(helper.ratio({ preflightPhase: phase, preflightDone: 0, preflightTotal: 0 }), null);
    }
    assert.equal(helper.ratio({ preflightPhase: 'image-decode', preflightDone: 99, preflightTotal: 1 }), 1);
    assert.equal(helper.ratio({ preflightPhase: 'image-decode', preflightDone: -2, preflightTotal: 1 }), null);
    assert.equal(helper.ratio({ preflightPhase: 'image-decode', preflightDone: 2, preflightTotal: Infinity }), null);
    assert.equal(helper.ratio({ preflightDone: 2, preflightTotal: 3 }), null);
    assert.equal(helper.describe({ resources: 75 }), '已检查 75 项资源');
    assert.equal(helper.label({}), '准备资源');
});

test('audio transfer shows fractional progress with bounded inputs and compatible legacy fields', () => {
    const p = { preflightPhase: 'audio-transfer', preflightDone: 8, preflightTotal: 44, currentResourceRatio: 0.5 };
    assert.equal(helper.ratio(p), 8.5 / 44);
    assert.match(helper.describe(p), /当前音频 50%/);
    for (const invalid of [-1, 2, NaN, Infinity, '0.5', null, undefined]) {
        assert.equal(helper.ratio({ ...p, currentResourceRatio: invalid }), 8 / 44);
        assert.doesNotMatch(helper.describe({ ...p, currentResourceRatio: invalid }), /当前音频/);
    }
    assert.equal(helper.ratio({ ...p, preflightDone: 44, currentResourceRatio: 1 }), 1);
    assert.equal(helper.ratio({ ...p, preflightPhase: 'resource-check' }), 8 / 44);
});

test('waiting preserves phase, counters and safe elapsed times instead of hiding useful progress', () => {
    const p = { preflightPhase: 'audio-cache-write', preflightDone: 26, preflightTotal: 58,
        audioCacheHits: 18, audioDecodedCount: 8, preflightPhaseElapsedSeconds: 72.8,
        preflightElapsedSeconds: 270.1, waiting: true, waitReason: '等待另一任务完成缓存读写', waitSeconds: 12.9 };
    const message = helper.describe(p);
    assert.equal(helper.label(p), '保存音频缓存');
    assert.match(message, /保存音频缓存 · 26\/58 项/);
    assert.match(message, /缓存复用 18 项，已解码 8 项/);
    assert.match(message, /音频准备累计 1 分 12 秒 · 预检累计 4 分 30 秒/);
    assert.match(message, /等待另一任务完成缓存读写（已等待 12 秒）/);
    assert.equal(helper.ratio(p), 26 / 58);
    assert.doesNotMatch(helper.describe({ ...p, preflightPhaseElapsedSeconds: NaN, preflightElapsedSeconds: -1 }), /音频准备累计|预检累计/);
    assert.doesNotMatch(helper.describe({ ...p, preflightPhaseElapsedSeconds: '3', preflightElapsedSeconds: Infinity }), /音频准备累计|预检累计/);
    assert.match(helper.describe({ waiting: true, waitSeconds: Infinity }), /已等待 0 秒/);
});

test('elapsed time names the cumulative group rather than the current cache substep', () => {
    for (const phase of ['audio-cache', 'audio-cache-read', 'audio-cache-write', 'audio-decode', 'audio-transfer']) {
        assert.match(helper.describe({ preflightPhase: phase, preflightPhaseElapsedSeconds: 72 }), /音频准备累计 1 分 12 秒/);
    }
    for (const phase of ['image-decode', 'movie-decode']) {
        assert.match(helper.describe({ preflightPhase: phase, preflightPhaseElapsedSeconds: 13 }), /图像视频检查累计 13 秒/);
    }
    assert.match(helper.describe({ preflightPhase: 'resource-check', preflightPhaseElapsedSeconds: 9 }), /本阶段 9 秒/);
});

test('only explicit failures are exposed, bounded and without source mutation', () => {
    const source = Array.from({ length: 25 }, (_, i) => ({ resource: 'assets/' + i + '\u0000.png', stage: 'resource', error: '<img onerror=alert(1)>' + 'x'.repeat(600) }));
    const items = helper.failures({ resourceFailures: [null, {}, { resource: '' }, ...source], resourceFailureCount: 25 });
    assert.equal(items.length, 20);
    assert.equal(items[0].resource, 'assets/0 .png');
    assert.equal(items[0].error.length, 400);
    assert.equal(source[0].resource, 'assets/0\u0000.png');
    assert.deepEqual(helper.failures({ audioCacheHits: 0, preflightDone: 0 }), []);
    assert.match(helper.describe({ preflightPhase: 'resource-check', resourceFailureCount: 25 }), /已确认 25 项/);
});

test('browser global is available without CommonJS', () => {
    const context = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../scripts/OfflinePreflightProgress.js'), 'utf8'), context);
    assert.equal(typeof context.OfflinePreflightProgress.describe, 'function');
    assert.equal(context.OfflinePreflightProgress.ratio({ preflightPhase: 'font-decode', preflightDone: 1, preflightTotal: 2 }), 0.5);
});

test('popup loads the helper before renderer and uses textContent for resource errors', () => {
    const html = fs.readFileSync(path.join(__dirname, '../offline-progress.html'), 'utf8');
    const source = fs.readFileSync(path.join(__dirname, '../scripts/OfflineProgress.js'), 'utf8');
    assert.ok(html.indexOf('scripts/OfflinePreflightProgress.js') < html.indexOf('scripts/OfflineProgress.js'));
    assert.match(source, /OfflinePreflightProgress\.describe\(p\)/);
    assert.match(source, /OfflinePreflightProgress\.ratio\(p\)/);
    assert.match(source, /item\.textContent = failure\.resource/);
    assert.doesNotMatch(source, /innerHTML|createElement\(['"](?:video|img|audio)/);
    const workshop = fs.readFileSync(path.join(__dirname, '../scripts/AppOfflineExport.js'), 'utf8');
    assert.match(workshop, /job\.state === 'running' && job\.stage === 'preflight'/);
    assert.match(workshop, /OfflinePreflightProgress\?\.label\(p\)/);
    assert.match(workshop, /p\.waiting && preflightRatio == null/);
    assert.match(workshop, /p\.waiting \? \(p\.stage === 'preflight' && window\.OfflinePreflightProgress/);
});

for (const phase of ['audio-decode', 'audio-transfer', 'audio-cache-read', 'audio-cache-write'])
test(`popup renders ${phase}, live errors and pause controls with one poll`, async () => {
    class Element {
        constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.textContent = ''; this.listeners = {}; }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        setAttribute(name, value) { this[name] = value; }
        addEventListener(name, listener) { this.listeners[name] = listener; }
    }
    const ids = new Map();
    const element = id => { if (!ids.has(id)) ids.set(id, new Element(id)); return ids.get(id); };
    let requests = 0, scheduled = 0;
    const context = {
        document: { getElementById: element, createElement: tag => new Element(tag), hasFocus: () => true, hidden: false },
        window: { opener: null, addEventListener() {} },
        location: { search: '', href: 'http://127.0.0.1:8000/offline-progress.html' },
        URL, URLSearchParams, Set, AbortSignal, OfflinePreflightProgress: helper,
        setTimeout() { scheduled++; },
        fetch: async () => {
            requests++;
            return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({
                manualPause: true, queueLimit: 500, jobs: [
                    { id: 'a'.repeat(32), state: 'running', stage: 'preflight', eventId: '302102601', progress: {
                        stage: 'preflight', preflightPhase: phase, preflightDone: 8, preflightTotal: 44,
                        currentResourceRatio: 0.5, waiting: true, waitReason: '等待另一任务完成缓存读写', waitSeconds: 12,
                        preflightElapsedSeconds: 270, preflightPhaseElapsedSeconds: 72,
                        resourceFailureCount: 1, resourceFailures: [{ resource: 'assets/card.jpg', stage: 'image-decode', error: '<img onerror=x>' }],
                    } },
                    { id: 'b'.repeat(32), state: 'paused', stage: 'paused', eventId: '2', pause: { code: 'MANUAL_PAUSE', reason: '已保留断点' } },
                ],
            }) };
        },
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../scripts/OfflineProgress.js'), 'utf8'), context);
    await new Promise(resolve => setImmediate(resolve));
    const descendants = node => [node, ...node.children.flatMap(descendants)];
    const rendered = descendants(element('jobs'));
    const bar = rendered.find(item => item.tag === 'progress');
    assert.equal(bar.value, 8.5 / 44);
    assert.ok(rendered.some(item => item.textContent.includes(helper.label({ preflightPhase: phase }) + ' · 8/44 项')));
    assert.ok(rendered.some(item => item.className === 'job-stage' && item.textContent === helper.label({ preflightPhase: phase })));
    assert.ok(rendered.some(item => /预检累计 4 分 30 秒/.test(item.textContent) && /已等待 12 秒/.test(item.textContent)));
    assert.ok(rendered.some(item => item.className === 'job-stage' && item.textContent === '已暂停'));
    assert.ok(rendered.some(item => item.tag === 'li' && item.textContent === 'assets/card.jpg：<img onerror=x>'));
    assert.ok(rendered.some(item => item.tag === 'button' && item.textContent === '暂停'));
    assert.ok(rendered.some(item => item.tag === 'button' && item.textContent === '继续任务'));
    assert.equal(requests, 1);
    assert.equal(scheduled, 1);
});

