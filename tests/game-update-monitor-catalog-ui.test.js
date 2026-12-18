'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname, '..');

// A routed, synthetic workshop. No game, catalogue, local worker or live
// monitor is contacted, including when the link opens the second tab.
test('monitor distinguishes catalogue candidates, manual checks and official receipts',
    { skip: process.env.SSV_RUN_BROWSER_CONTROL_TEST !== '1', timeout: 45000 }, async t => {
    const browser = await require(process.env.SSV_PLAYWRIGHT).chromium.launch({ executablePath: process.env.SSV_CHROMIUM, headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    const base = 'http://127.0.0.1:9876', posts = [];
    const row = { eventType: 'produce_events', eventId: '200202301', cardName: '测试卡', storyTitle: '测试标题',
        cardId: '1050020010', officialScenarioConfirmed: false, discoverySource: 'shinycolors.moe', staticCardVerification: 'verified',
        firstSeenAt: '2026-11-01T00:00:00Z', updateDetectedAt: '2026-11-01T00:00:00Z', updateKind: 'catalog-candidate' };
    const state = { initialized: true, lastFullObservationAt: new Date(Date.now() - 3600000).toISOString(),
        enrichmentStatus: { state: 'partial', errors: ['缺少详情'] }, totalCount: 1, unreadCount: 0, items: [row] };
    const html = fs.readFileSync(path.join(root, 'app.html'), 'utf8');
    const library = html.slice(html.indexOf('<section id="game-update-monitor"'), html.indexOf('<!-- LOCAL_MONITOR_END -->')).replace(' hidden>', '>');
    let receiptFails = false;
    await context.route('**/*', route => {
        const request = route.request(), url = new URL(request.url());
        if (url.origin === 'https://shinycolors.enza.fun') return route.fulfill({ contentType: 'text/html', body: 'synthetic game tab' });
        if (url.origin !== base) return route.abort();
        if (request.method() !== 'GET') posts.push(url.pathname);
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: library });
        if (url.pathname.endsWith('game-update-monitor')) return route.fulfill({ json: state });
        if (url.pathname.endsWith('scenario-library-labels')) return route.fulfill({ json: {} });
        if (url.pathname.endsWith('official-card-resource-requests')) return route.fulfill({ json: { requests: [] } });
        if (url.pathname.endsWith('game-update-catalog-check')) {
            assert.equal(request.method(), 'POST');
            assert.ok(!request.postData());
            state.enrichmentRunning = !receiptFails;
            return route.fulfill(receiptFails ? { status: 503, json: { error: '模拟目录拒绝' } }
                : { json: { started: true, running: true } });
        }
        return route.abort();
    });
    await page.goto(base);
    for (const file of ['GameUpdateMonitorCore.js', 'GameCardResources.js', 'GameUpdateMonitorApp.js'])
        await page.addScriptTag({ path: path.join(root, 'scripts', file) });
    const read = async () => {
        await page.locator('#game-update-refresh').click();
        await page.waitForFunction(() => !document.getElementById('game-update-refresh').disabled);
    };
    await page.waitForFunction(() => document.getElementById('game-update-badge').textContent.includes('过期'));
    assert.equal(await page.locator('#game-update-check').getAttribute('href'), 'https://shinycolors.enza.fun/#ssv-workshop-port=9876');
    assert.match(await page.locator('#game-update-catalog-status').textContent(), /仅部分完成/);
    await read();
    assert.deepEqual(posts, [], 'initial load and manual refresh are read-only');
    const discovery = page.locator('#game-update-card-discovery');
    assert.equal(await discovery.isVisible(), false);
    state.lastCardResourceDiscovery = { observedAt: new Date().toISOString(), keys: [
        'produce-still/1040030150', 'produce-movie/1040030150', 'support-still/2040280100', 'bad/payload'] };
    await read();
    await discovery.locator('summary').click();
    assert.equal(await discovery.locator('li').count(), 2);
    assert.match(await discovery.locator('li').first().textContent(), /八宫巡.*静态卡图＋动态卡图 MP4/);
    assert.match(await discovery.locator('li').last().textContent(), /阳希.*2040280100/);
    await page.locator('#library-pane-updates .monitor-update-log-days > details > summary').click();
    const group = page.locator('#library-pane-updates .monitor-tree-scenario-group');
    assert.match(await group.locator(':scope > summary').textContent(), /候选 · 待页游确认/);
    assert.doesNotMatch(await group.locator(':scope > summary').textContent(), /已实装/);
    await group.locator(':scope > summary').click();
    await group.locator('.monitor-row').waitFor();
    assert.match(await group.locator('.monitor-row').textContent(), /尚未经页游剧情清单确认/);
    assert.equal(await group.locator('.monitor-card-resources').count(), 0);
    const openCheck = async () => {
        const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('#game-update-check').click()]);
        await popup.close();
    };
    await openCheck();
    await page.waitForFunction(() => document.getElementById('game-update-catalog-status').textContent.includes('目录核对中'));
    assert.deepEqual(posts, ['/api/game-update-catalog-check']);
    assert.match(await page.locator('#game-update-badge').textContent(), /等待本次页游回传/);
    state.enrichmentRunning = false;
    state.enrichmentStatus = { state: 'complete', reportedAt: new Date().toISOString(), checkedCards: 1, updatedStories: 1, newCandidates: 1 };
    state.listenerStatus = { stage: 'local-http-error', message: '模拟回传失败', reportedAt: new Date().toISOString() };
    await read();
    assert.match(await page.locator('#game-update-catalog-status').textContent(), /核对完成.*新增 1 话候选/);
    assert.match(await page.locator('#game-update-note').textContent(), /页游检查失败.*模拟回传失败/);
    row.officialScenarioConfirmed = true;
    await read();
    assert.match(await group.locator(':scope > summary').textContent(), /已实装/);
    assert.match(await group.locator('.monitor-row').textContent(), /页游剧情清单已确认/);
    assert.deepEqual(posts, ['/api/game-update-catalog-check'], 'reading a promotion does not start another job');
    receiptFails = true;
    await openCheck();
    await page.waitForFunction(() => document.getElementById('game-update-catalog-status').textContent.includes('未取得受理回执：模拟目录拒绝'));
    assert.equal(posts.length, 2);
});
