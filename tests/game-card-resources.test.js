'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const { describe, resourceDefinition } = require('../scripts/GameCardResources.js');
const card = { cardId: '1050020010', cardType: 'Produce', dynamicCardStatus: 'listed' };
test('official listed paths are not confused with downloaded or released files', () => {
    assert.match(describe(card, 'produce-movie').text, /官方清单已列出.*尚未下载校验/);
    assert.equal(describe(card, 'produce-movie').local, undefined);
    assert.equal(resourceDefinition('produce-movie', card.cardId).path, 'movies/idols/card/1050020010.mp4');
    assert.equal(resourceDefinition('produce-movie', '../bad'), null);
    assert.equal(resourceDefinition('unsupported', card.cardId), null);
});
test('pending, inactive listener, retry and local provenance have distinct messages', () => {
    const pending = { status: 'pending', lastAttempt: { result: 'retry', reason: '官方地址返回 HTML', nextRetryAt: '2026-10-21T10:00:00Z' } };
    const retry = describe(card, 'produce-movie', pending, null, false);
    assert.equal(retry.disabled, true); assert.match(retry.text, /HTML.*下次尝试.*HOME/);
    const home = describe(card, 'produce-movie', { status: 'pending', lastAttempt: { result: 'retry', errorCode: 'hash-not-ready' } });
    assert.equal(home.button, '等待页游 HOME');
    assert.match(home.text, /尚未发起文件下载/);
    assert.doesNotMatch(home.text, /不早于/);
    for (const [source, text] of [['official-game-session', '页游官方获取'], ['local-import', '手动载入'], ['community-mirror', '资源站镜像']]) {
        assert.match(describe({ ...card, dynamicCardSyncStatus: 'synced', dynamicCardSource: source }, 'produce-movie').text, new RegExp(text));
    }
    assert.equal(describe({ ...card, dynamicCardSyncStatus: 'synced' }, 'produce-movie', { status: 'pending' }).local, undefined,
        'live server validation must override stale local-cache flags');
});
test('workshop loads resource controls before its app and portable builder includes scripts', () => {
    const html = fs.readFileSync(path.join(root, 'app.html'), 'utf8');
    assert(html.indexOf('scripts/GameCardResources.js') < html.indexOf('scripts/GameUpdateMonitorApp.js'));
    assert.match(fs.readFileSync(path.join(root, 'build-portable.ps1'), 'utf8'), /'GameCardResources\.js'/);
});
test('real browser official request, completion refresh, retry, local import and no mirror fallback',
    { skip: process.env.SSV_RUN_BROWSER_CONTROL_TEST !== '1', timeout: 60000 }, async t => {
    const browser = await require(process.env.SSV_PLAYWRIGHT).chromium.launch({ executablePath: process.env.SSV_CHROMIUM, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1250, height: 950 } });
    const requests = new Map(), calls = [], errors = [], external = [];
    let failSubmit = false, failState = false, active = false, monitorReads = 0, immediateReady = false, uncertainReady = false;
    const row = {
        eventType: 'produce_events', eventId: '200202301', key: 'produce_events/200202301', cardId: card.cardId,
        cardType: 'Produce', cardName: '【胸の奥に灯る】風野 灯織', storyTitle: '一歩踏み出した先には', metadataSource: 'official-game-api',
        firstSeenAt: '2026-10-20T12:00:00+08:00', updateDetectedAt: '2026-10-20T12:00:00+08:00', unread: true,
        staticCardStatus: 'available', staticCardSyncStatus: 'synced', staticCardSource: 'official-game-session', dynamicCardStatus: 'listed',
    };
    const state = () => ({ initialized: true, totalCount: 1, unreadCount: 1, lastObservedAt: '2026-10-20T12:00:00+08:00', items: [row] });
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== 'http://127.0.0.1:9876') { external.push(url.origin); return route.abort(); }
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<html><meta charset="utf-8"><body><main style="max-width:1120px;margin:24px auto"><span id="game-update-badge"></span><p id="game-update-note"></p><button id="game-update-refresh">刷新列表</button><button id="game-update-acknowledge">全部已读</button><div id="game-update-list"></div></main></body></html>' });
        if (url.pathname === '/api/game-update-monitor') { monitorReads++; return route.fulfill({ json: state() }); }
        if (url.pathname === '/api/scenario-library-labels') return route.fulfill({ json: {} });
        if (url.pathname === '/api/official-card-resource-requests') {
            if (failState) return route.fulfill({ status: 503, json: { error: '临时断开' } });
            return route.fulfill({ json: { requests: [...requests.values()], items: [...requests.values()].filter(item => item.status === 'pending'), listenerActive: active } });
        }
        if (url.pathname === '/api/request-official-card-resource') {
            calls.push({ method: req.method(), path: url.pathname, kind: url.searchParams.get('kind'), id: url.searchParams.get('id') });
            if (failSubmit) return route.fulfill({ status: 503, json: { error: '测试拒绝' } });
            const kind = url.searchParams.get('kind'), id = url.searchParams.get('id'), key = `${kind}/${id}`;
            if (!requests.has(key)) requests.set(key, { kind, cardId: id, status: 'pending', requestedAt: '2026-10-21T10:00:00Z' });
            if (immediateReady || uncertainReady) {
                requests.get(key).status = 'ready'; row.dynamicCardSyncStatus = 'synced'; row.dynamicCardSource = 'official-game-session';
                if (uncertainReady) return route.fulfill({ status: 503, json: { error: '响应丢失模拟' } });
                return route.fulfill({ json: { kind, cardId: id, status: 'pending', listenerActive: active } });
            }
            return route.fulfill({ json: { ...requests.get(key), listenerActive: active } });
        }
        if (url.pathname === '/api/cache-resource') {
            calls.push({ path: url.pathname });
            row.dynamicCardSyncStatus = 'synced'; row.dynamicCardSource = 'local-import';
            requests.set(`produce-movie/${card.cardId}`, { kind: 'produce-movie', cardId: card.cardId, status: 'ready' });
            return route.fulfill({ json: { saved: `assets/movies/idols/card/${card.cardId}.mp4` } });
        }
        if (url.pathname.startsWith('/fonts/')) return route.fulfill({ contentType: 'font/ttf', body: fs.readFileSync(path.join(root, 'fonts/FZFWQINGYINTIJWB.TTF')) });
        return route.abort();
    });
    await page.goto('http://127.0.0.1:9876/');
    for (const file of ['app.css', 'ui-button-font.css']) await page.addStyleTag({ path: path.join(root, file) });
    for (const file of ['GameUpdateMonitorCore.js', 'GameCardResources.js', 'GameUpdateMonitorApp.js']) await page.addScriptTag({ path: path.join(root, 'scripts', file) });
    await page.waitForSelector('.monitor-tree-node');
    // Open only the update date and the single card, not the full library.
    await page.locator('#library-pane-updates > .monitor-update-log-days > details > summary').click();
    await page.locator('#library-pane-updates .monitor-tree-scenario-group > summary').click();
    const movie = page.locator('#library-pane-updates [data-resource-kind="produce-movie"]');
    const staticImage = page.locator('#library-pane-updates [data-resource-kind="produce-still"]');
    assert.match(await staticImage.textContent(), /页游官方获取/);
    assert.match(await movie.textContent(), /官方清单已列出/);
    assert.equal(await movie.locator('.monitor-resource-mirror').isVisible(), false);
    assert.equal(calls.length, 0, 'opening the card must not automatically fetch any media');
    await movie.getByRole('button', { name: '从页游获取 MP4' }).click();
    await page.waitForFunction(() => document.querySelector('[data-resource-kind="produce-movie"]')?.textContent.includes('HOME'));
    assert.equal(calls.length, 1); assert.equal(calls[0].kind, 'produce-movie'); assert.equal(calls[0].id, card.cardId);
    assert.equal(await movie.getByRole('button').isDisabled(), true);
    active = true;
    requests.get(`produce-movie/${card.cardId}`).lastAttempt = { result: 'retry', reason: '官方地址返回 HTML', nextRetryAt: '2026-10-21T10:01:00Z' };
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-resource-kind="produce-movie"]')?.textContent.includes('HTML'));
    assert.equal(await movie.getByRole('button', { name: '等待自动重试' }).isDisabled(), true);
    failState = true;
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[data-resource-kind="produce-movie"]')?.textContent.includes('本地状态暂时无法读取'));
    assert.equal(await movie.getByRole('button').isDisabled(), true);
    failState = false;
    row.dynamicCardSyncStatus = 'synced'; row.dynamicCardSource = 'official-game-session';
    requests.get(`produce-movie/${card.cardId}`).status = 'ready';
    const before = monitorReads;
    await movie.getByRole('link', { name: '打开本地 MP4', exact: true }).waitFor({ timeout: 15000 });
    assert(monitorReads > before, 'completion triggers one full-library refresh without a page reload');
    assert.equal(await page.locator('#library-pane-updates .monitor-tree-scenario-group').evaluate(el => el.open), true);
    assert.match(await movie.textContent(), /页游官方获取/);
    assert.equal(await movie.getByRole('link', { name: '下载 MP4', exact: true }).getAttribute('href'), `./assets/movies/idols/card/${card.cardId}.mp4`);
    // Reset the fixture to exercise explicit request errors and local import.
    requests.clear(); delete row.dynamicCardSyncStatus; delete row.dynamicCardSource; failSubmit = true;
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await movie.getByRole('button', { name: '从页游获取 MP4' }).click();
    await page.waitForFunction(() => document.querySelector('[data-resource-kind="produce-movie"]')?.textContent.includes('测试拒绝'));
    assert.equal(calls.length, 2); assert.equal(external.length, 0, 'failure must not fall back to a mirror');
    failSubmit = false; immediateReady = true;
    const immediateReads = monitorReads;
    await movie.getByRole('button', { name: '重试官方获取' }).click();
    await movie.getByRole('link', { name: '打开本地 MP4', exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-resource-kind="produce-movie"]')?.textContent.includes('页游官方获取'));
    assert(monitorReads > immediateReads, 'pending -> first GET ready still refreshes the outer library');
    requests.clear(); delete row.dynamicCardSyncStatus; delete row.dynamicCardSource; immediateReady = false; uncertainReady = true;
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    const uncertainReads = monitorReads;
    await movie.getByRole('button', { name: '从页游获取 MP4' }).click();
    await movie.getByRole('link', { name: '打开本地 MP4', exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-resource-kind="produce-movie"]')?.textContent.includes('页游官方获取'));
    assert(monitorReads > uncertainReads, 'an uncertain POST resolved as ready refreshes the outer library');
    requests.clear(); delete row.dynamicCardSyncStatus; delete row.dynamicCardSource; uncertainReady = false;
    await page.getByRole('button', { name: '刷新列表', exact: true }).click();
    await movie.getByRole('button', { name: '从页游获取 MP4' }).click();
    await movie.getByRole('button', { name: '等待页游获取' }).waitFor();
    await movie.locator('summary').click();
    assert.equal(await movie.locator('input[type=file]').isEnabled(), true, 'pending official downloads must not lock out manual MP4 import');
    await movie.locator('input[type=file]').setInputFiles({ name: 'fixture.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(1024) });
    await movie.getByRole('link', { name: '打开本地 MP4', exact: true }).waitFor();
    assert.match(await movie.textContent(), /手动载入/);
    assert.equal(calls.at(-1).path, '/api/cache-resource');
    await page.evaluate(() => document.fonts.ready);
    const output = path.join(process.env.TEMP || require('node:os').tmpdir(), 'official-card-resources.png');
    await page.screenshot({ path: output, fullPage: true }); console.log('Resource UI screenshot=' + output);
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    assert.deepEqual(errors, []); assert.deepEqual(external, []);
});
