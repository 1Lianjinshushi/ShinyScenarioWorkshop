'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const original = fs.readFileSync(path.join(__dirname, '../scripts/ShinyScenarioUpdateMonitor.user.js'), 'utf8');

function harness(initialTime = Date.UTC(2026, 9, 10, 12), initialValues = []) {
    let now = initialTime, sequence = 0;
    const timers = new Map(), values = new Map(initialValues), notifications = [], calls = [], payloads = [];
    const h = { pending: [], fetches: 0, maps: 0, walks: 0, version: '448',
        urls: ['json/produce_events/309100901.json', 'images/content/support_idols/card/2040910100.jpg'] };
    class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
    const context = vm.createContext({
        console: { info() {}, warn() {} }, Date: Clock, AbortController,
        setTimeout(fn, ms) { const id = ++sequence; timers.set(id, { fn, ms }); return id; },
        clearTimeout(id) { timers.delete(id); }, setInterval() {},
        location: { href: 'https://shinycolors.enza.fun/home', pathname: '/home', protocol: 'https:' },
        primEnv: { ASSET_ROOT: 'https://assets.example.test', ENABLE_CRYPTO: false },
        fetch: async (...args) => { h.fetches++; return h.fetch(...args); },
        GM_getValue: (key, fallback) => values.has(key) ? values.get(key) : fallback,
        GM_setValue: (key, value) => values.set(key, value),
        GM_notification: value => notifications.push(value), GM_registerMenuCommand() {},
        GM_xmlhttpRequest(options) {
            calls.push(options.url);
            if (typeof options.data === 'string') payloads.push({ url: options.url, data: JSON.parse(options.data) });
            if (h.xhr?.(options)) return;
            let result = {};
            if (options.url.endsWith('/api/official-card-resource-requests')) result = { items: h.pending };
            if (options.url.endsWith('/api/game-update-observation')) result = { pendingImplementationCount: 0 };
            if (options.url.includes('/api/import-official-card-resource')) result = { saved: 'assets/test.jpg' };
            if (options.url.includes('/info/sCardInfo')) result = h.cardDetail || {};
            options.onload?.({ status: 200, responseText: JSON.stringify(result) });
        },
    });
    vm.runInContext('window=this; unsafeWindow=this; window.open=()=>{};', context);
    const exposed = `globalThis.api = { checkForUpdates, processPendingOfficialResourceRequests,
        notifyNewCardResources, notifyDownloadedResources, extractCardResources, findAssetUrlTransformer,
        releaseWindow, scheduleReleaseCheck, directResourceJob, captureWebpackRequire, rememberAssetMap,
        ensureResourceHash, officialAssetUrl, rememberResourceHashClient, datasiteCardRows,
        extractOfficialCardTitles, enqueueOfficialTitle, processOfficialTitleQueue, flushOfficialTitles,
        postObservation, rememberMetadata, installResourceLoginWake,
        useMediaTransport(transport) { fetchOfficialResource=transport; },
        titleState() { return { jobs: [...titleJobs.values()], pending: [...titlePendingRows.values()],
            cache: [...titleCache.values()], metadata: [...metadata.values()] }; },
        setManager(manager) { assetMap=manager; }, addLoader(loader) { webpackRequires.push(loader); } }; return;\n`;
    vm.runInContext(original.replace("    reportStatus('script-started'", exposed + "    reportStatus('script-started'"), context);
    h.api = context.api;
    h.api.setManager({ async fetchHashMap() { h.maps++; }, getUrls() { h.walks++; return h.urls; }, getLatestVersion() { return h.version; } });
    h.fetch = async () => ({ ok: false, status: 404 });
    Object.assign(h, { timers, values, notifications, calls, payloads, run: source => vm.runInContext(source, context),
        advance(ms) { now += ms; }, setTime(ms) { now = ms; } });
    return h;
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

const titleStateKey = 'shiny-scenario-monitor-official-titles-v1';
const hioriCard = '1050020010';
const hioriNative = () => ({ private: 'never-export', body: { session: 'never-export', idol: {
    id: hioriCard, name: '【胸の奥に灯る】風野 灯織', hash: 'never-export',
    character: { id: '002', name: '風野灯織', private: 'never-export' },
    produceIdolEvents: [
        { id: 200202301, title: '一歩踏み出した先には', hash: 'never-export' },
        { id: 200202302, title: '手探りの正解は' },
    ],
    produceAfterEvents: [{ id: 200202311, title: '心が軽くなる魔法は' }],
} } });
const titlePosts = h => h.payloads.filter(row => row.url.endsWith('/api/game-update-observation') && row.data.metadataOnly);
const titleNotices = h => h.notifications.filter(row => row.title.includes('官方标题已同步'));
async function titleHarness(initialValues = []) {
    const h = harness(undefined, initialValues);
    h.urls = ['json/produce_events/200202301.json', 'json/produce_events/200202311.json'];
    await h.api.checkForUpdates(); await flush();
    return h;
}

test('new official card paths trigger native HOME titles, exact event IDs only, without mirror or card navigation', async () => {
    const h = await titleHarness();
    let queries = 0;
    h.api.rememberResourceHashClient({ _addQueue() {}, async get(route, args) {
        queries++;
        assert.equal(route, 'userIdols/statusMax'); assert.equal(args.idolId, hioriCard);
        return hioriNative();
    } });
    assert.equal(queries, 0, 'historical baseline is quiet');
    h.urls.push(`images/content/idols/card/${hioriCard}.jpg`);
    h.version = '449';
    await h.api.checkForUpdates(); await flush(); await h.api.processOfficialTitleQueue(); await flush();
    assert.equal(queries, 1);
    const post = titlePosts(h)[0].data;
    assert.equal(post.entries.length, 0);
    assert.equal(post.resources.length, 0);
    assert.deepEqual(Array.from(post.metadata, row => row.eventId), ['200202301', '200202311']);
    assert.equal(post.metadata[0].cardName, '【胸の奥に灯る】風野 灯織');
    assert(post.metadata.every(row => row.metadataSource === 'official-game-api'));
    assert(!JSON.stringify(post).includes('never-export'));
    assert(!JSON.stringify([...h.values]).includes('never-export'));
    assert(!JSON.stringify(post).includes('pageImplementationStatus'));
    assert.equal(titleNotices(h).length, 1);
    assert.equal(h.fetches, 0, 'title completion must not start bulk media downloads');
});

test('official-title notification waits for actual workshop receipt; HTML success is not a receipt', async () => {
    const h = await titleHarness();
    let receipt;
    h.xhr = options => {
        if (options.url.endsWith('/api/game-update-observation') && JSON.parse(options.data).metadataOnly) {
            receipt = options; return true;
        }
    };
    h.api.rememberResourceHashClient({ _addQueue() {}, async get() { return hioriNative(); } });
    h.api.enqueueOfficialTitle('Produce', hioriCard);
    const work = h.api.processOfficialTitleQueue(); await flush();
    assert(receipt); assert.equal(titleNotices(h).length, 0);
    receipt.onload({ status: 200, responseText: '<html>not a receipt</html>' });
    await work;
    assert.equal(titleNotices(h).length, 0);
    assert(h.api.titleState().pending.length > 0);
    h.advance(60000);
    const retry = h.api.flushOfficialTitles(); await flush();
    receipt.onload({ status: 200, responseText: '{"pendingImplementationCount":0}' });
    await retry;
    assert.equal(titleNotices(h).length, 1);
    assert.equal(h.api.titleState().pending.length, 0);
});

test('failed local title commit survives reload and retries without another native GET', async () => {
    const h = await titleHarness();
    h.xhr = options => {
        if (options.url.endsWith('/api/game-update-observation') && JSON.parse(options.data).metadataOnly) {
            options.onerror(); return true;
        }
    };
    h.api.rememberResourceHashClient({ _addQueue() {}, async get() { return hioriNative(); } });
    h.api.enqueueOfficialTitle('Produce', hioriCard);
    await h.api.processOfficialTitleQueue();
    assert.equal(h.values.get(titleStateKey).pendingRows.length, 2);
    const restored = await titleHarness([...h.values]);
    let queries = 0;
    restored.api.rememberResourceHashClient({ _addQueue() {}, async get() { queries++; throw Error('unexpected'); } });
    await restored.api.processOfficialTitleQueue(); await flush();
    assert.equal(queries, 0);
    assert.equal(titlePosts(restored).length, 1);
    assert.equal(titleNotices(restored).length, 1);
    assert.equal(restored.api.titleState().pending.length, 0);
});

test('official support UR schema is explicit, wrong IDs and mixed/contradictory event identities fail closed', () => {
    const h = harness();
    const response = { body: { supportIdol: {
        id: '2050260010', name: 'fixture UR', produceSupportIdolEvents: [
            { id: '302601401', title: 'fixture subtitle' },
        ],
    } } };
    const parsed = h.api.extractOfficialCardTitles(response, 'Support', '2050260010');
    assert.equal(parsed.events[0].title, 'fixture subtitle');
    assert.equal(parsed.endpoint, 'userSupportIdols/statusMax');
    assert.throws(() => h.api.extractOfficialCardTitles(response, 'Support', '2040260120'), /目标卡片/);
    response.body.supportIdol.produceSupportIdolEvents.push({ id: '302601401', title: 'contradiction' });
    assert.throws(() => h.api.extractOfficialCardTitles(response, 'Support', '2050260010'), /不一致/);
    response.body.supportIdol.produceSupportIdolEvents = [{ id: '300602001', title: 'another character' }];
    assert.throws(() => h.api.extractOfficialCardTitles(response, 'Support', '2050260010'), /不一致/);
    assert.throws(() => h.api.extractOfficialCardTitles({ body: { idol: {
        id: hioriCard, name: 'schema changed', unknownEvents: [{ id: '200202301', title: 'no guessing' }],
    } } }, 'Produce', hioriCard), /列表/);
});

test('automatic native title queue is HOME-only, one per minute, bounded and does not flood historical inventory', async () => {
    const h = await titleHarness();
    const routes = [];
    h.api.rememberResourceHashClient({ _addQueue() {}, async get(route, args) {
        routes.push(route);
        if (args.idolId) return hioriNative();
        return { body: { supportIdol: { id: args.supportIdolId, name: 'fixture',
            produceSupportIdolEvents: [{ id: '302601401', title: 'fixture' }] } } };
    } });
    h.api.enqueueOfficialTitle('Produce', hioriCard);
    h.api.enqueueOfficialTitle('Support', '2050260010');
    h.run("location.pathname='/produce/communication'");
    await h.api.processOfficialTitleQueue(); assert.equal(routes.length, 0);
    h.run("location.pathname='/home'");
    await h.api.processOfficialTitleQueue();
    await h.api.processOfficialTitleQueue();
    assert.equal(routes.length, 1);
    h.advance(60000); await h.api.processOfficialTitleQueue();
    assert.equal(routes[1], 'userSupportIdols/statusMax');
    for (let i = 0; i < 200; i++) h.api.enqueueOfficialTitle('Support', String(2040000000 + i));
    assert.equal(h.api.titleState().jobs.length, 80);
    h.api.enqueueOfficialTitle('Produce', '../../no');
    assert.equal(h.api.titleState().jobs.length, 80);
});

test('automatic title timeout keeps native lock; late success commits and does not trigger parallel retries', async () => {
    const h = await titleHarness(); let complete, reads = 0;
    h.api.rememberResourceHashClient({ _addQueue() {}, get() {
        reads++; return new Promise(resolve => { complete = resolve; });
    } });
    h.api.enqueueOfficialTitle('Produce', hioriCard);
    const task = h.api.processOfficialTitleQueue(); await flush();
    [...h.timers.values()].find(timer => timer.ms === 20000).fn(); await task;
    h.advance(120000);
    await h.api.processOfficialTitleQueue();
    assert.equal(reads, 1);
    complete(hioriNative()); await flush(); await flush();
    assert.equal(titlePosts(h).length, 1);
    assert.equal(titleNotices(h).length, 1);
});

test('native failure uses per-card backoff plus a global circuit delay; force cannot defeat it', async () => {
    const h = await titleHarness(); let reads = 0;
    h.api.rememberResourceHashClient({ _addQueue() {}, async get() { reads++; throw Error('private-session'); } });
    h.api.enqueueOfficialTitle('Produce', hioriCard);
    h.api.enqueueOfficialTitle('Support', '2050260010');
    await h.api.processOfficialTitleQueue();
    h.advance(60000); h.api.enqueueOfficialTitle('Produce', hioriCard, true);
    await h.api.processOfficialTitleQueue(); assert.equal(reads, 1);
    assert(!JSON.stringify([...h.values]).includes('private-session'));
    h.advance(14 * 60000); await h.api.processOfficialTitleQueue(); assert.equal(reads, 2);
});

test('mirror fallback and partial official rows cannot erase verified names; stale snapshots are rebased before POST', async () => {
    const h = await titleHarness();
    h.api.rememberResourceHashClient({ _addQueue() {}, async get() { return hioriNative(); } });
    h.api.enqueueOfficialTitle('Produce', hioriCard); await h.api.processOfficialTitleQueue();
    const mirror = { eventType: 'produce_events', eventId: '200202301', cardId: '1040020990',
        cardName: 'wrong mirror', storyTitle: 'wrong subtitle', metadataSource: 'shinycolors.moe' };
    h.api.rememberMetadata([mirror]);
    h.api.rememberMetadata([{ eventType: 'produce_events', eventId: '200202301',
        cardName: '', storyTitle: '', metadataSource: 'official-game-api' }]);
    await h.api.postObservation({ entries: [], resources: [], metadata: [mirror] });
    const row = h.payloads.filter(item => item.url.endsWith('/api/game-update-observation')).at(-1).data.metadata[0];
    assert.equal(row.cardId, hioriCard);
    assert.equal(row.cardName, '【胸の奥に灯る】風野 灯織');
    assert.equal(row.storyTitle, '一歩踏み出した先には');
    assert.equal(row.metadataStatus, 'available');
});

test('image-ready notification never claims that pending titles are complete', () => {
    const h = harness();
    h.api.notifyDownloadedResources([{ cardType: 'Produce', cardId: hioriCard, kind: 'produce-still', key: 'x' }]);
    assert.match(h.notifications[0].text, /这条通知只确认卡图/);
});

test('a retired single-card bookmark and old saved result cannot enqueue a card', async () => {
    const h = harness(undefined, [['shiny-scenario-monitor-title-probe-v1', { state: 'received', cardId: hioriCard }]]);
    const art = 'images/content/idols/card/' + hioriCard + '.jpg';
    h.urls.push(art);
    assert.ok(h.api.extractCardResources([art]).some(r => r.cardId === hioriCard));
    h.run("location.hash='#ssv-title-probe'");
    await h.api.checkForUpdates();
    assert.ok(!h.api.titleState().jobs.some(j => j.cardId === hioriCard));
    assert.doesNotMatch(original, /ssv-title-probe|核验灯织|1050020010/);
    assert.match(original, /GM_registerMenuCommand\('立即检查剧情与页游实装状态'/);
    assert.match(original, /GM_registerMenuCommand\('查看官方卡图抓取记录'/);
});

test('support UR titles use eventName and retain the exact story-to-card identity', async () => {
    const h = harness();
    h.cardDetail = { cardName: '【CoMEDY】斑鳩ルカ', cardSupportEvents: [
        { eventId: 302601401, eventName: 'おにぎりのけじめ' },
        { eventId: 302601402, eventTitle: 'legacy-title', eventName: 'alternate' },
        { eventId: 302601403, eventName: 'not-in-inventory' },
    ] };
    const rows = await h.api.datasiteCardRows(
        { cardType: 'S_UR', enzaId: '2050260010', cardUuid: 'fixture', idolId: 26 },
        new Set(['produce_events/302601401', 'produce_events/302601402']));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].cardId, '2050260010');
    assert.equal(rows[0].storyTitle, 'おにぎりのけじめ');
    assert.equal(rows[0].metadataStatus, 'available');
    assert.equal(rows[1].storyTitle, 'legacy-title');
});

test('minute checks reuse unchanged inventory; queue never refreshes the map', async () => {
    const h = harness();
    await h.api.checkForUpdates(); await flush();
    for (let i = 0; i < 60; i++) { h.advance(60000); await h.api.checkForUpdates(); await flush(); }
    assert.equal(h.maps, 61);
    assert.equal(h.walks, 7, 'only initial scan and ten-minute heartbeat walk full URLs');
    const before = h.maps;
    for (let i = 0; i < 20; i++) await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.maps, before);
    assert.equal(h.fetches, 0, 'baseline cannot bulk-download historical media');
    assert.equal(h.notifications.length, 0);
});

test('failed downloads back off, explicit new request bypasses cooldown, polls are single-flight', async () => {
    const h = harness(); await h.api.checkForUpdates(); await flush();
    h.pending = [{ kind: 'support-still', cardId: '2040910100', requestedAt: 'first' }];
    await h.api.processPendingOfficialResourceRequests();
    for (let i = 0; i < 5; i++) { h.advance(10000); await h.api.processPendingOfficialResourceRequests(); }
    assert.equal(h.fetches, 1);
    h.advance(10000); await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 2);
    h.pending[0].requestedAt = 'manual';
    let release;
    h.fetch = () => new Promise(resolve => { release = resolve; });
    const first = h.api.processPendingOfficialResourceRequests(); await flush();
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 3, 'second poll cannot overlap unfinished download');
    release({ ok: false, status: 403 }); await first;
});

test('hung media request is aborted and releases queue; HTML is rejected before upload', async () => {
    const h = harness(); await h.api.checkForUpdates(); await flush();
    h.pending = [{ kind: 'support-still', cardId: '2040910100', requestedAt: 'one' }];
    h.fetch = (_, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const task = h.api.processPendingOfficialResourceRequests(); await flush();
    const timer = [...h.timers.values()].find(timer => timer.ms === 30000);
    assert(timer); timer.fn(); await task;
    h.pending[0].requestedAt = 'two';
    h.fetch = async () => ({ ok: true, headers: { get: () => 'text/html' } });
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 2);
    assert(!h.calls.some(url => url.includes('/api/import-official-card-resource')));
});

test('new still/movie discovery and actual-download notifications are distinct and deduplicated', async () => {
    const h = harness(); await h.api.checkForUpdates(); await flush();
    let delta = ['produce-still/1040060140', 'produce-movie/1040060140'];
    h.xhr = options => {
        if (!options.url.endsWith('/api/game-update-observation')) return;
        const id = JSON.parse(options.data).inventoryReceiptId;
        options.onload({ status: 200, responseText: JSON.stringify({ pendingImplementationCount: 0,
            inventoryReceiptId: id, newCardResourceKeys: delta }) });
        delta = [];
        return true;
    };
    h.urls.push('images/content/idols/card/1040060140.jpg', 'movies/idols/card/1040060140.mp4'); h.version = '449';
    await h.api.checkForUpdates(); await flush();
    assert.equal(h.notifications.length, 1);
    assert.match(h.notifications[0].title, /首次记录：1 张卡 · 2 项官方卡图路径/);
    assert.match(h.notifications[0].text, /静态图＋MP4/);
    await h.api.checkForUpdates(true); await flush();
    assert.equal(h.notifications.length, 1);
    const rows = [{ cardId: '2040910100', kind: 'support-still', key: 'support-still/2040910100' }];
    h.api.notifyDownloadedResources(rows); h.api.notifyDownloadedResources(rows);
    assert.equal(h.notifications.length, 2);
    assert.match(h.notifications[1].text, /叶月/);
});

test('old Meguru and Tenka keys reappearing after a partial scan are not new, while Haruki is', () => {
    const h = harness(), saved = 'shiny-scenario-monitor-card-resources-v1';
    const ids = ['1040030150', '1040150140'];
    const rows = h.api.extractCardResources(ids.flatMap(id => [
        `images/content/idols/card/${id}.jpg`, `movies/idols/card/${id}.mp4`]));
    const current = h.api.extractCardResources(['images/content/support_idols/card/2040280100.jpg']);
    const first = '1'.repeat(32), next = '2'.repeat(32);
    const notice = (r, id, keys) => h.api.notifyNewCardResources(r, { inventoryReceiptId: id, newCardResourceKeys: keys }, id);
    notice(rows, first, []); // installed/shared baseline
    notice([], first, []);
    assert.equal(h.values.get(saved).length, 4);
    h.api.notifyNewCardResources([...rows, ...current], {}, first); // older server: never guess
    assert.equal(h.notifications.length, 0);
    const keys = ['support-still/2040280100', 'support-still/2040280100', 'produce-movie/1999999999'];
    notice([...rows, ...current], next, keys);
    notice([...rows, ...current], next, keys); // duplicate ACK
    assert.equal(h.notifications.length, 1);
    assert.match(h.notifications[0].title, /1 张卡 · 1 项/);
    assert.match(h.notifications[0].text, /阳希.*2040280100/);
    assert.doesNotMatch(h.notifications[0].text, /1040030150|1040150140|1999999999/);
    assert.equal(h.values.get(saved).length, 5);
});

test('lost or mismatched reply reuses the exact inventory receipt until accepted', async () => {
    const h = harness(), correlation = [];
    h.urls.push('images/content/support_idols/card/2040280100.jpg');
    h.xhr = options => {
        if (!options.url.endsWith('/api/game-update-observation')) return;
        const id = JSON.parse(options.data).inventoryReceiptId;
        correlation.push(id);
        if (correlation.length === 1) { options.ontimeout(); return true; }
        options.onload({ status: 200, responseText: JSON.stringify({
            pendingImplementationCount: 0, newCardResourceKeys: ['support-still/2040280100'],
            inventoryReceiptId: correlation.length === 2 ? 'wrong' : id }) });
        return true;
    };
    assert.equal((await h.api.checkForUpdates()).ok, false);
    assert.equal((await h.api.checkForUpdates()).ok, false);
    assert.equal(h.notifications.some(n => /首次记录/.test(n.title)), false);
    assert.equal((await h.api.checkForUpdates()).ok, true);
    assert.equal(h.walks, 1);
    assert.match(correlation[0], /^[a-f0-9]{32}$/);
    assert.equal(new Set(correlation).size, 1);
    assert.equal(h.notifications.filter(n => /首次记录/.test(n.title)).length, 1);
});

test('late-loaded resource resolver can be found after an initially empty registry', () => {
    const h = harness(); const loader = id => loader.m[id](); loader.m = {};
    h.api.addLoader(loader); assert.equal(h.api.findAssetUrlTransformer(), null);
    loader.m.resolve = function () { 'invalid path'; 'encryptPath'; 'ENABLE_CRYPTO'; return { A: value => value }; };
    h.advance(60000);
    assert.equal(typeof h.api.findAssetUrlTransformer(), 'function');
});

test('startup call probe restores itself after ten seconds even if resolver never loads', () => {
    const h = harness();
    h.run('nativeCall = Function.prototype.call');
    h.api.captureWebpackRequire();
    assert.equal(h.run('Function.prototype.call === nativeCall'), false);
    h.api.rememberAssetMap({ fetchHashMap() {}, getUrls() { return []; } }, 'test', 'test');
    const bounded = [...h.timers.values()].find(timer => timer.ms === 10000);
    assert(bounded); bounded.fn();
    assert.equal(h.run('Function.prototype.call === nativeCall'), true);
});

const rinze = { kind: 'support-still', cardId: '2040120200', requestedAt: '2026-10-08T07:55:52Z',
    path: 'images/content/support_idols/card/2040120200.jpg' };
const successfulImage = () => ({ ok: true, status: 200, headers: { get: () => 'image/jpeg' },
    arrayBuffer: async () => new Uint8Array(1024).buffer });
const attempts = h => h.payloads.filter(row => row.url.endsWith('/api/official-card-resource-attempts')).map(row => row.data);

function loginFixture() {
    const h = harness(), events = new Map(), transfers = [];
    const route = pathname => h.run('location.pathname=' + JSON.stringify(pathname));
    const listen = (type, fn) => events.set(type, fn);
    h.run('window').addEventListener = listen;
    h.run('window').navigation = { addEventListener: listen };
    h.api.installResourceLoginWake();
    const gated = async (_manager, row) => {
        if (h.run("location.pathname!='/home'")) {
            throw Object.assign(Error('fixture: waiting for login'), { resourceCode: 'hash-not-ready' });
        }
        h.beforeMedia?.(row);
        transfers.push(row.cardId);
        h.pending = h.pending.filter(item => item.cardId !== row.cardId);
        return { saved: 'assets/test.jpg', httpStatus: 200, bytes: 1000 };
    };
    h.api.useMediaTransport(gated);
    const support = id => ({ kind: 'support-still', cardId: id, requestedAt: '2026-11-23T00:00:00Z' });
    return { h, events, transfers, route, support, gated };
}

test('an already verified still is reported while another file in the same poll is unfinished', async () => {
    const { h, support } = loginFixture();
    h.pending = ['2040280100', '2040160190'].map(support);
    let release;
    h.api.useMediaTransport((_m, row) => row.cardId === '2040280100'
        ? Promise.resolve({ saved: 'assets/test.jpg' })
        : new Promise(resolve => { release = () => resolve({ saved: 'assets/test2.jpg' }); }));
    const work = h.api.processPendingOfficialResourceRequests();
    await flush();
    assert.equal(typeof release, 'function');
    assert(h.notifications.some(n => /已可用/.test(n.title) && /2040280100/.test(n.text)));
    release();
    await work;
});

test('entry/login waits once; HOME wakes Haruki immediately, deduplicates navigation, and respects batch limits', async () => {
    const { h, route, transfers, events, support } = loginFixture();
    const ids = ['2040280100','2040160190','2040120200'];
    h.pending = ids.map(support);
    route('/');
    await h.api.processPendingOfficialResourceRequests();
    h.advance(3000); route('/login_callback'); events.get('currententrychange')();
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(attempts(h).length, 1);
    assert.equal(attempts(h)[0].errorCode, 'hash-not-ready');
    assert.equal(attempts(h)[0].nextRetryAt, '', 'login is not an HTTP failure with a cooldown');
    const polls = () => h.calls.filter(url => url.endsWith('/api/official-card-resource-requests')).length;
    assert.equal(polls(), 1);
    route('/home'); events.get('currententrychange')(); events.get('pageshow')(); events.get('popstate')();
    await new Promise(setImmediate);
    assert.deepEqual(transfers, ids.slice(0, 2));
    assert.equal(polls(), 2);
    assert.equal(h.walks, 0, 'navigation should not rescan the inventory');
    h.advance(10000); await h.api.processPendingOfficialResourceRequests();
    assert.deepEqual(transfers, ids);
});

test('HOME wake cannot bypass a concurrent item’s real HTTP Retry-After', async () => {
    const { h, route, transfers, events, support } = loginFixture();
    const limited = '2040160190', haruki = '2040280100';
    h.pending = [support(limited)];
    h.beforeMedia = row => {
        if (row.cardId === limited) throw Object.assign(Error('fixture: retry later'),
            { resourceCode: 'http-error', phase: 'download', httpStatus: 429, retryAfterMs: 120000 });
    };
    await h.api.processPendingOfficialResourceRequests();
    h.pending.push(support(haruki));
    route('/login'); h.advance(1000); await h.api.processPendingOfficialResourceRequests();
    assert.equal(attempts(h).at(-1).errorCode, 'hash-not-ready');
    h.beforeMedia = null; route('/home'); events.get('currententrychange')();
    await new Promise(setImmediate);
    assert.deepEqual(transfers, [haruki]);
    h.advance(118999); await h.api.processPendingOfficialResourceRequests();
    assert.deepEqual(transfers, [haruki]);
    h.advance(1); await h.api.processPendingOfficialResourceRequests();
    assert.deepEqual(transfers, [haruki, limited]);
});

test('login gate resolves across navigation/failed-attempt race and without Navigation API notifications', async () => {
    for (const race of [false, true]) {
        const { h, route, transfers, events, support, gated } = loginFixture();
        const haruki = '2040280100'; h.pending = [support(haruki)]; route('/');
        let rejectLogin;
        h.api.useMediaTransport(() => new Promise((_resolve, reject) => { rejectLogin = reject; }));
        const pump = h.api.processPendingOfficialResourceRequests();
        await flush();
        if (race) { route('/home'); events.get('currententrychange')(); }
        h.api.useMediaTransport(gated);
        rejectLogin(Object.assign(Error('login fixture'), { resourceCode:'hash-not-ready' }));
        await pump; await new Promise(setImmediate);
        if (!race) { route('/home'); await h.api.processPendingOfficialResourceRequests(); }
        assert.deepEqual(transfers, [haruki]);
        assert.equal(attempts(h).filter(row => row.result === 'ready').length, 1);
    }
});

test('waiting for login neither increments nor erases prior network failures', async () => {
    const { h, route, events, support } = loginFixture();
    h.pending = [support('2040280100')];
    h.beforeMedia = () => { throw Object.assign(Error('fixture: not released'),
        { resourceCode:'http-error', phase:'download', httpStatus:404 }); };
    await h.api.processPendingOfficialResourceRequests();
    const first = attempts(h).at(-1);
    assert.equal(Date.parse(first.nextRetryAt) - Date.parse(first.attemptedAt), 60000);
    route('/'); h.advance(60000); await h.api.processPendingOfficialResourceRequests();
    assert.equal(attempts(h).at(-1).errorCode, 'hash-not-ready');
    h.advance(1000); route('/home'); events.get('currententrychange')(); await new Promise(setImmediate);
    const second = attempts(h).at(-1);
    assert.equal(second.httpStatus, 404);
    assert.equal(Date.parse(second.nextRetryAt) - Date.parse(second.attemptedAt), 120000);
});

test('Beijing release window and exact wakeup are independent of host timezone', () => {
    const start = Date.UTC(2026, 9, 18, 15);
    const h = harness(start - 15000);
    assert.equal(h.api.releaseWindow(start - 30001).warm, false);
    assert.equal(h.api.releaseWindow(start - 30000).warm, true);
    assert.equal(h.api.releaseWindow(start - 1).active, false);
    assert.equal(h.api.releaseWindow(start).active, true);
    assert.equal(h.api.releaseWindow(start + 299999).active, true);
    assert.equal(h.api.releaseWindow(start + 300000).active, false);
    h.api.scheduleReleaseCheck();
    assert.equal([...h.timers.values()][0].ms, 15000);
});

test('preloaded Rinze 404 becomes downloadable at release with unchanged map, no card view or ownership API', async () => {
    const start = Date.UTC(2026, 9, 18, 15);
    const h = harness(start - 5000);
    // Deliberately do NOT put Rinze's card image in the asset map.
    await h.api.checkForUpdates(); await flush();
    h.pending = [{ ...rinze }];
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 1);
    assert.equal(attempts(h)[0].httpStatus, 404);
    h.api.scheduleReleaseCheck();
    const wakeup = [...h.timers.values()].find(timer => timer.ms === 5000);
    assert(wakeup);
    h.fetch = async (url, options) => {
        assert.equal(url, 'https://assets.example.test/' + rinze.path);
        assert.equal(options.cache, 'no-store');
        return successfulImage();
    };
    h.setTime(start);
    await wakeup.fn(); await flush();
    assert(h.calls.some(url => url.includes('import-official-card-resource?kind=support-still&id=2040120200')));
    const ready = attempts(h).find(row => row.result === 'ready');
    assert.equal(ready.attemptedAt, '2026-10-18T15:00:00.000Z');
    assert.equal(ready.releaseWindow, true);
    assert.equal(ready.assetVersion, '448');
    assert(!h.calls.some(url => /userIdols|userSupportIdols|characterAlbums|session/.test(url)));
    assert(h.notifications.some(row => /凛世/.test(row.text)));
});

test('release retries small stills every ten seconds, then returns to normal backoff', async () => {
    const start = Date.UTC(2026, 9, 18, 15), h = harness(start);
    h.pending = [{ ...rinze }];
    await h.api.processPendingOfficialResourceRequests();
    h.advance(9999); await h.api.processPendingOfficialResourceRequests(); assert.equal(h.fetches, 1);
    h.advance(1); await h.api.processPendingOfficialResourceRequests(); assert.equal(h.fetches, 2);
    h.setTime(start + 300000); await h.api.processPendingOfficialResourceRequests();
    const normalCount = h.fetches;
    h.advance(10000); await h.api.processPendingOfficialResourceRequests(); assert.equal(h.fetches, normalCount);
});

test('CDN Retry-After survives release boundary, manual checks and asset version changes', async () => {
    const start = Date.UTC(2026, 9, 18, 15), h = harness(start - 1000);
    await h.api.checkForUpdates(); await flush();
    h.pending = [{ ...rinze }];
    h.fetch = async () => ({ ok: false, status: 429, headers: { get: () => '120' } });
    await h.api.processPendingOfficialResourceRequests();
    h.advance(1000); h.version = '449';
    await h.api.checkForUpdates(true); await flush();
    h.pending[0].requestedAt = 'manual';
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 1);
    h.advance(118999); await h.api.processPendingOfficialResourceRequests(); assert.equal(h.fetches, 1);
    h.advance(1); await h.api.processPendingOfficialResourceRequests(); assert.equal(h.fetches, 2);
    assert.equal(attempts(h)[0].nextRetryAt, '2026-10-18T15:01:59.000Z');
});

test('only exact queued IDs/canonical paths are accepted; warm window defers movies and rotates stills fairly', async () => {
    const start = Date.UTC(2026, 9, 18, 15), h = harness(start - 20000);
    assert.equal(h.api.directResourceJob([], { ...rinze, cardId: '../bad' }), null);
    assert.equal(h.api.directResourceJob([], { ...rinze, path: 'images/other.jpg' }), null);
    assert.equal(h.api.directResourceJob([], { ...rinze, kind: 'arbitrary' }), null);
    assert.equal(h.api.directResourceJob([], rinze).job.path, rinze.path);
    h.pending = [{ kind: 'produce-movie', cardId: '1040060140' }, { ...rinze },
        { kind: 'support-still', cardId: '2040910100' }, { kind: 'produce-still', cardId: '1040060140' }];
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 2);
    assert(attempts(h).every(row => row.kind.endsWith('-still')));
    h.advance(10000); await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 3);
    assert.equal(attempts(h)[2].cardId, '1040060140', 'third still cannot be starved by two older failures');
    h.pending = h.pending.slice(0, 1);
    h.setTime(start + 300000); await h.api.processPendingOfficialResourceRequests();
    assert.equal(attempts(h).at(-1).kind, 'produce-movie');
});

function enableNativeHashIndex(h, read) {
    h.run('primEnv.ENABLE_CRYPTO=true');
    const resolver = value => value.replace('/card/', '/resolved-card/');
    const loader = () => ({ A: resolver });
    loader.m = { resolve: function () { 'invalid path'; 'encryptPath'; 'ENABLE_CRYPTO'; } };
    h.api.addLoader(loader);
    h.api.rememberResourceHashClient({ A: { _addQueue() {}, get: read } });
}

const rinzeHash = '1234567890abcdef1234567890abcdef';
const hashBody = () => ({ body: { idols: [], supportIdols: [{ id: rinze.cardId, hash: rinzeHash }] } });

test('native card hash is inserted BEFORE URL encryption; version query is independent', async () => {
    const h = harness(); let reads = 0;
    enableNativeHashIndex(h, async route => { assert.equal(route, 'hashResources'); reads++; return hashBody(); });
    await h.api.checkForUpdates(); await flush();
    h.pending = [{ ...rinze }];
    h.fetch = async url => {
        assert.equal(url, `https://assets.example.test/images/content/support_idols/resolved-card/${rinzeHash}_2040120200.jpg`);
        return successfulImage();
    };
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(reads, 1);
    assert.equal(attempts(h).at(-1).result, 'ready');
    assert.equal(attempts(h).at(-1).hashPrefixed, true);
    const resolved = h.api.officialAssetUrl({ getQueryString: () => '?v=separate-version' }, rinze.path, rinzeHash);
    assert(resolved.url.endsWith(`${rinzeHash}_2040120200.jpg?v=separate-version`));
    assert.equal(resolved.signature, rinze.path + '?v=separate-version');
    // Existing path becoming downloadable gets exactly one readiness notification.
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(reads, 1);
    assert.equal(h.notifications.filter(row => /已可用/.test(row.title)).length, 1);
    assert(!JSON.stringify(attempts(h)).includes(rinzeHash), 'do not persist hash or final CDN URLs');
});

test('missing hash does not send a fabricated CDN request; later index refresh resolves it', async () => {
    const h = harness(); let ready = false, reads = 0;
    enableNativeHashIndex(h, async route => { assert.equal(route, 'hashResources'); reads++; return ready ? hashBody() : { body: { idols: [], supportIdols: [] } }; });
    h.pending = [{ ...rinze }];
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(h.fetches, 0);
    assert.equal(attempts(h).at(-1).errorCode, 'hash-missing');
    ready = true; h.fetch = async () => successfulImage(); h.advance(60000);
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(reads, 2); assert.equal(h.fetches, 1);
    assert.equal(attempts(h).at(-1).result, 'ready');
});

test('native hash timeout stays single-flight and never touches ownership/session methods', async () => {
    const h = harness(); let finish, reads = 0;
    enableNativeHashIndex(h, route => { assert.equal(route, 'hashResources'); reads++; return new Promise(resolve => { finish = resolve; }); });
    h.pending = [{ ...rinze }];
    const task = h.api.processPendingOfficialResourceRequests(); await flush();
    [...h.timers.values()].find(timer => timer.ms === 15000).fn(); await task;
    assert.equal(attempts(h).at(-1).errorCode, 'hash-timeout');
    h.advance(60000);
    const second = h.api.processPendingOfficialResourceRequests(); await flush();
    assert.equal(reads, 1);
    h.fetch = async () => successfulImage(); finish(hashBody()); await second;
    assert.equal(attempts(h).at(-1).result, 'ready');
});

test('hash metadata is not queried on title/login page and refreshes after manifest changes', async () => {
    const h = harness(); let reads = 0;
    enableNativeHashIndex(h, async route => {
        if (route !== 'hashResources') return { body: {} }; // Independent title queue, not a hash read.
        reads++; return hashBody();
    });
    h.run("location.pathname='/'"); h.pending = [{ ...rinze }];
    await h.api.processPendingOfficialResourceRequests();
    assert.equal(reads, 0); assert.equal(h.fetches, 0);
    h.run("location.pathname='/home'"); h.advance(60000);
    h.fetch = async () => successfulImage();
    await h.api.checkForUpdates(); await flush(); await h.api.processPendingOfficialResourceRequests();
    assert.equal(reads, 1);
    h.version = '450'; h.advance(60000);
    await flush(); await h.api.checkForUpdates(); await flush(); await h.api.processPendingOfficialResourceRequests();
    assert.equal(reads, 2);
});

test('HTTP 200 HTML is identified precisely without logging response text or credentials', async () => {
    const h = harness();
    enableNativeHashIndex(h, async () => hashBody());
    h.pending = [{ ...rinze }];
    h.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'text/html;charset=utf-8' } });
    await h.api.processPendingOfficialResourceRequests();
    const error = attempts(h).at(-1);
    assert.equal(error.errorCode, 'html-response'); assert.equal(error.responseKind, 'html');
    assert.equal(error.hashPrefixed, true); assert.equal(error.httpStatus, 200);
    assert.match(error.reason, /HTML/);
    assert.equal(h.notifications.length, 0);
    assert(!h.calls.some(url => url.includes('/api/import-official-card-resource')));
});
