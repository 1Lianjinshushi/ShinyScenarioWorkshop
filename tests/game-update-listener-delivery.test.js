'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = readFileSync(path.join(__dirname, '../scripts/ShinyScenarioUpdateMonitor.user.js'), 'utf8');
const knownKey = 'shiny-scenario-monitor-known-v1';
const flush = () => new Promise(resolve => setImmediate(resolve));
const ack = xhr => xhr.onload({ status: 200, responseText: '{"pendingImplementationCount":0,"newCount":0}' });

// Exercise only the local delivery pipeline. No real page, network or server.
function harness(session = new Map(), clock = Date.now()) {
    const h = { posts: [], statuses: [], notices: [], timers: new Map(), values: new Map(),
        ready: true, now: clock, reads: 0, urls: ['json/special_communications/101.json'], version: 'v1' };
    let timerId = 0;
    const context = vm.createContext({
        console: { info() {}, warn() {} }, location: { href: 'https://example.invalid/' },
        Date: class extends Date { static now() { return h.now; } },
        window: { sessionStorage: {
            setItem: (k, v) => session.set(k, v), getItem: k => session.get(k) ?? null,
            removeItem: k => session.delete(k),
        } },
        fixtureReady: () => h.ready,
        fixtureManager: {
            async fetchHashMap() { h.reads++; },
            getUrls: () => h.urls, getLatestVersion: () => h.version,
        },
        setTimeout(fn, ms) { h.timers.set(++timerId, { fn, ms }); return timerId; },
        clearTimeout(id) { h.timers.delete(id); },
        GM_getValue(key, fallback) { return h.values.has(key) ? h.values.get(key) : fallback; },
        GM_setValue(key, value) { h.values.set(key, value); },
        GM_notification(data) { h.notices.push(data); },
        GM_xmlhttpRequest(xhr) {
            assert.equal(new URL(xhr.url).origin, 'http://127.0.0.1:8000');
            if (xhr.url.endsWith('/api/game-update-status')) {
                h.statuses.push(JSON.parse(xhr.data));
                return;
            }
            assert(xhr.url.endsWith('/api/game-update-observation'));
            h.posts.push(xhr);
            h.reply?.(xhr);
            return { abort() { xhr.onabort(); } };
        },
    });
    const start = "    reportStatus('script-started'";
    assert(source.includes(start));
    vm.runInContext(source.replace(start, `
        findAssetMap = () => fixtureReady() ? fixtureManager : null;
        processOfficialTitleQueue = () => {};
        processPendingOfficialResourceRequests = () => {};
        checkDatasiteUpdates = () => {};
        globalThis.check = checkForUpdates; globalThis.manual = forceImplementationCheck;
        globalThis.resume = resumeManualInventoryWait;
        return;
    ` + start), context);
    return Object.assign(h, { check: context.check, manual: context.manual, resume: context.resume,
        async tickRetry() {
            const timers = [...h.timers].filter(([, timer]) => timer.ms === 15000);
            assert.equal(timers.length, 1, 'only one 15-second retry timer across all triggers');
            const [id, { fn, ms }] = timers[0];
            h.timers.delete(id); h.now += ms; fn(); await flush();
        } });
}

const failures = [
    ['HTTP', xhr => xhr.onload({ status: 503, responseText: '{"items":[]}' }), /HTTP 503/],
    ['HTML', xhr => xhr.onload({ status: 200, responseText: '<html>login</html>' }), /有效的写入回执/],
    ['unrelated list', xhr => xhr.onload({ status: 200, responseText: '{"items":[]}' }), /有效的写入回执/],
    ['JSON error despite items', xhr => xhr.onload({ status: 200, responseText: '{"error":"x","items":[]}' }), /有效的写入回执/],
    ['bad count', xhr => xhr.onload({ status: 200, responseText: '{"pendingImplementationCount":-1}' }), /有效的写入回执/],
    ['network', xhr => xhr.onerror(), /无法连接/],
    ['abort', xhr => xhr.onabort(), /已中止/],
    ['timeout', xhr => xhr.ontimeout(), /超时/],
];
for (const [name, failure, reason] of failures) {
    test(name + ': preserve the unacknowledged snapshot and retry locally without rereading', async () => {
        const h = harness();
        h.reply = failure;
        assert.equal((await h.check()).ok, false);
        assert.equal(h.values.has(knownKey), false);
        assert.equal(h.notices.length, 1);
        assert.match(h.notices[0].text, reason);
        assert.equal(h.statuses.at(-1).stage, 'local-http-error');
        assert.equal((await h.check()).ok, false);
        assert.equal(h.notices.length, 1, 'no repeated offline popup');
        h.urls = null; // Page state is deliberately unusable while the workshop recovers.
        h.reply = ack;
        assert.equal((await h.check()).ok, true);
        assert.equal(h.reads, 1);
        assert.deepEqual(h.posts.map(xhr => xhr.data), Array(3).fill(h.posts[0].data));
        assert.deepEqual(Array.from(h.values.get(knownKey)), ['special_communications/101']);
        assert.equal(h.notices.length, 2);
        assert.match(h.notices[1].text, /已确认收到 1 段剧情/);
        assert.equal(h.statuses.at(-1).stage, 'baseline-sent');
    });
}

test('legacy full write receipt with items and a change count is accepted', async () => {
    const h = harness();
    h.reply = xhr => xhr.onload({ status: 200, responseText: '{"items":[],"newCount":0}' });
    await h.manual();
    assert.equal(h.values.get(knownKey).length, 1);
    assert.match(h.notices[0].text, /本次新增 0 段/);
});

test('missing terminal event releases the single-flight; a late success cannot commit or notify', async () => {
    const h = harness();
    const first = h.check();
    await flush();
    const stalled = h.posts[0];
    assert(stalled.timeout >= 60000);
    const watchdog = [...h.timers.values()].find(timer => timer.ms === stalled.timeout + 1000);
    assert(watchdog);
    watchdog.fn();
    assert.equal((await first).ok, false);
    ack(stalled);
    await flush();
    assert.equal(h.values.has(knownKey), false);
    assert.equal(h.statuses.some(row => row.stage === 'baseline-sent'), false);
    h.reply = ack;
    await h.check();
    assert.equal(h.reads, 1);
    assert.equal(h.statuses.filter(row => row.stage === 'baseline-sent').length, 1);
});

test('manual check queued behind an active scan runs once and reports only after its receipt', async () => {
    const h = harness();
    const regular = h.check();
    await flush();
    const manual = h.manual();
    assert.equal(h.manual(), manual);
    assert.equal(h.check(), regular);
    assert.equal(h.posts.length, 1);
    assert.equal(h.notices.length, 0);
    ack(h.posts[0]);
    await flush();
    assert.equal(h.posts.length, 2, 'manual check must bypass unchanged-version skip');
    assert.equal(h.notices.length, 0);
    ack(h.posts[1]);
    await Promise.all([regular, manual]);
    assert.equal(h.reads, 2);
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0].text, /本次新增 0 段/);
});

test('wrong inventory format fails immediately and never erases the previous baseline', async () => {
    const h = harness();
    h.reply = ack;
    await h.check();
    const old = h.values.get(knownKey);
    for (const urls of [{ urls: h.urls }, [h.urls[0], {}], ['']]) {
        h.urls = urls;
        await h.manual();
        assert.equal(h.posts.length, 1);
        assert.equal(h.values.get(knownKey), old);
        assert.match(h.notices.at(-1).text, /格式异常/);
    }
});

test('one shared manual wait survives discovery callbacks; success requires an actual receipt', async () => {
    const h = harness();
    h.ready = false;
    const request = h.manual();
    assert.equal(h.manual(), request);
    await flush();
    assert.equal((await h.check()).waiting, 'asset-map-missing');
    assert.deepEqual(h.notices.map(n => n.title), ['页游清单准备中']);
    assert.equal(h.statuses.at(-1).stage, 'inventory-waiting');
    assert.equal(h.posts.length, 0);
    await h.tickRetry();
    h.ready = true;
    const discovery = h.check();
    await flush();
    assert.equal(h.posts.length, 1);
    assert(![...h.timers.values()].some(t => t.ms === 15000), 'stale retry cancelled');
    assert.equal(h.notices.length, 1, 'starting delivery is not confirmation');
    assert.equal(h.values.has(knownKey), false);
    ack(h.posts[0]);
    assert.equal((await request).ok, true);
    await discovery;
    assert.deepEqual(h.notices.map(n => n.title), ['页游清单准备中', '剧情清单已同步']);
});

for (const [label, ready, urls, stage] of [
    ['absent', false, [], 'asset-map-missing'], ['empty', true, [], 'empty-asset-map'],
    ['unrecognized', true, ['other/path.json'], 'empty-asset-map'],
]) test(label + ': one explicit timeout, no submitted data, and no false baseline', async () => {
    const h = harness();
    h.reply = ack; await h.check();
    const old = h.values.get(knownKey);
    h.ready = ready; h.urls = urls;
    const waiting = h.manual(); await flush();
    for (let i = 0; i < 6; i++) await h.tickRetry();
    const result = await waiting;
    assert.equal(result.ok, false);
    assert.match(result.message, /本次手动等待已结束/);
    assert.equal(h.statuses.at(-1).stage, stage);
    await h.check();
    assert.deepEqual(h.notices.map(n => n.title), ['页游清单准备中', '剧情清单尚未确认同步']);
    assert.equal(h.values.get(knownKey), old);
    assert.equal(h.posts.length, 1);
    h.ready = true; h.urls = ['json/special_communications/101.json']; h.reply = xhr => xhr.onerror();
    assert.equal((await h.manual()).ok, false, 'a real delivery error is not another readiness wait');
    assert.equal(h.notices.at(-1).title, '剧情清单尚未确认同步');
    assert.match(h.notices.at(-1).text, /无法连接/);
});

test('same-tab reload resumes a pending manual check but does not repeat the preparation notice', async () => {
    const session = new Map();
    const old = harness(session); old.ready = false; old.manual(); await flush();
    assert.equal(session.size, 1);
    const h = harness(session, old.now + 5000);
    h.ready = false; h.resume(); await flush();
    assert.equal(h.notices.length, 0);
    h.ready = true; h.reply = ack; await h.tickRetry();
    assert.deepEqual(h.notices.map(n => n.title), ['剧情清单已同步']);
    assert.equal(session.size, 0);
    h.resume(); await flush();
    assert.equal(h.posts.length, 1);
});
