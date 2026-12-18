'use strict';
// Run against the final share directory. All browser requests are routed to
// local files or fixtures; no workshop service, account or GitHub issue is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const pkg = process.env.SSV_FEEDBACK_PACKAGE;
test('packed workshop: group export failure is captured only by consent and never leaks the response body',
    {skip: !pkg, timeout: 60000}, async t => {
    const {chromium} = require(process.env.SSV_PLAYWRIGHT);
    const browser = await chromium.launch({executablePath: process.env.SSV_CHROMIUM, headless: true});
    t.after(() => browser.close());
    const ctx = await browser.newContext({serviceWorkers: 'block'});
    const base = 'http://127.0.0.1:19823';
    const remote = [], sensitive = 'PRIVATE_TRANSLATION_FIXTURE_DO_NOT_SEND';
    let tries = 0;
    const row = {eventType:'produce_events',eventId:'200202301',cardType:'Produce',cardId:'1050020010',
        firstSeenAt:'2026-11-23T08:00:00Z',updateDetectedAt:'2026-11-23T08:00:00Z',updateKind:'scenario',
        unread:true,officialScenarioConfirmed:true,storyTitle:sensitive};
    await ctx.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== base) {remote.push(url.origin); return route.abort();}
        if (url.pathname.startsWith('/api/')) {
            const api = url.pathname.slice(5);
            if (api === 'export-scenario-group') {
                tries++;
                return route.fulfill({status:503, json:{error:sensitive}});
            }
            const bodies = {
                'game-update-monitor': {initialized:true, totalCount:1, unreadCount:1,items:[row]},
                'official-card-resource-requests': {requests:[], items:[]},
                'offline-export/jobs': {available:true,jobs:[]}, 'scenario-types': {eventTypes:['produce_events']},
            };
            return route.fulfill({json:bodies[api] || {}});
        }
        const file = path.resolve(pkg, '.' + url.pathname);
        if (!file.startsWith(path.resolve(pkg) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile())
            return route.fulfill({status:404, body:''});
        return route.fulfill({path:file});
    });
    const page = await ctx.newPage();
    await page.goto(base + '/app.html#library');
    await page.waitForFunction(() => Boolean(window.SSVFeedbackCapture?.snapshot));
    const section = page.locator('#library-pane-updates');
    await section.locator('.monitor-update-log-days > details > summary').first().click();
    await section.locator('.monitor-tree-scenario-group > summary').first().click();
    const button = section.getByRole('button',{name:'获取整组 CSV（ZIP）'});
    async function failGroup() {
        const sent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/export-scenario-group');
        await button.first().click(); await sent;
        await page.waitForFunction(secret => document.querySelector('#game-update-note')?.textContent.includes(secret), sensitive);
    }
    await failGroup();
    assert.equal(await page.evaluate(() => SSVFeedbackCapture.snapshot().events.length), 0);
    await page.evaluate(() => SSVFeedbackCapture.start());
    await failGroup();
    await page.waitForFunction(() => SSVFeedbackCapture.snapshot().events.some(e => e.area === 'text-pack'));
    assert.equal(tries, 2, 'capture does not repeat the action itself');
    const snapshot = await page.evaluate(() => SSVFeedbackCapture.stop());
    const capture = JSON.stringify(snapshot);
    assert(!capture.includes(sensitive));
    assert(!capture.includes(row.eventId));
    assert(!capture.includes(base));
    assert(snapshot.events.some(e => e.area === 'text-pack' && e.code === 'SSV-TXT-REQUEST' && e.status === 503));
    const second = await ctx.newPage();
    await second.goto(base + '/offline-progress.html');
    await second.waitForFunction(() => Boolean(window.SSVFeedbackCapture));
    const shared = await second.evaluate(() => SSVFeedbackCapture.snapshot());
    assert.equal(shared.active, false); assert(shared.events.some(e => e.area === 'text-pack'));
    await page.evaluate(() => SSVFeedbackCapture.clear());
    await second.waitForFunction(() => SSVFeedbackCapture.snapshot().events.length === 0);
    assert.deepEqual(remote.filter(origin => /github|uploads/.test(origin)), [], 'no automatic public submission');
});
