'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
test('real browser shows pause controls, retained failures, and no implicit export on CSV import',
    { skip: process.env.SSV_RUN_BROWSER_CONTROL_TEST !== '1', timeout: 30000 }, async t => {
    const root = path.resolve(__dirname, '..');
    const browser = await require(process.env.SSV_PLAYWRIGHT).chromium.launch({ executablePath: process.env.SSV_CHROMIUM, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } }), errors = [], calls = [];
    page.on('pageerror', error => errors.push(error.message));
    const jobs = [
        { id: 'a'.repeat(32), eventId: '490280001', state: 'running', stage: 'render', progress: { stage: 'render', videoSeconds: 2, encodedFrames: 120 } },
        { id: 'b'.repeat(32), eventId: '490280002', state: 'paused', stage: 'paused', pause: { code: 'MANUAL_PAUSE', reason: '已保留断点；等待手动继续。' } },
        { id: 'c'.repeat(32), eventId: '490280003', state: 'pending', stage: 'pending' },
        { id: 'd'.repeat(32), eventId: '490280004', state: 'failed', stage: 'failed', retryable: true, updatedAt: '2026-09-17T15:24:12Z',
            error: '导出前检查未通过（36 项）：\n' + 'This proof expects a 48 kHz decoder\n'.repeat(100) },
        { id: 'e'.repeat(32), eventId: '490280005', state: 'interrupted', stage: 'interrupted', retryable: true, updatedAt: '2026-09-17T15:30:12Z', error: '旧任务中断' },
    ];
    let queuePaused = false;
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith('/api/offline-export/')) {
            const name = url.pathname.split('/').pop(); calls.push(name);
            if (name === 'pause-all') queuePaused = true;
            if (name === 'start-all') queuePaused = false;
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jobs, available: true, manualStart: true,
                manualPause: true, queuePaused, speedModes: ['low-load', 'high-speed'], concurrencyModes: [1, 2],
                verificationModes: ['auto', 'quick', 'full'], policyDefaults: { memoryMiB: 3072, reserveMiB: 2048 } }) });
        }
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' });
        return route.abort();
    });
    async function mount() {
        await page.goto('http://127.0.0.1:9876/');
        await page.evaluate(html => {
            const parsed = new DOMParser().parseFromString(html, 'text/html');
            const panel = parsed.getElementById('offline-export-panel'); panel.hidden = false; document.body.append(panel);
            window.state = { tracks: null, csvText: '', eventId: '', eventType: '' };
        }, fs.readFileSync(path.join(root, 'app.html'), 'utf8'));
        await page.addStyleTag({ path: path.join(root, 'app.css') });
        await page.addScriptTag({ path: path.join(root, 'scripts/AppOfflineExport.js') });
        await page.waitForFunction(() => !document.getElementById('offline-export-pause-all').disabled);
    }
    await mount();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('ssv-translation-batch-imported', { detail: { items: [{ eventId: '490280001', eventType: 'special_communications', text: 'fixture' }] } })));
    assert(!calls.includes('start') && !calls.includes('start-all'));
    assert.equal(await page.locator('#offline-export-add-batch').isEnabled(), true);
    assert.equal(await page.locator('#offline-export-failed-jobs article').count(), 2);
    assert.equal(await page.locator('#offline-export-active-jobs article').count(), 2);
    await page.getByRole('button', { name: '暂停全部', exact: true }).click();
    await page.waitForFunction(() => document.getElementById('offline-export-queue-state').textContent.includes('队列已全部暂停'));
    await page.getByRole('button', { name: '全部开始', exact: true }).click();
    await page.waitForFunction(() => !document.getElementById('offline-export-queue-state').textContent.includes('队列已全部暂停'));
    assert(calls.includes('pause-all') && calls.includes('start-all')); assert.deepEqual(errors, []);
    assert.equal(await page.locator('#offline-export-failed-section').evaluate(el => el.open), false, 'historic failures start collapsed');
    await page.locator('#offline-export-failed-section > summary').click();
    const failure = page.locator('[data-job-id="' + 'd'.repeat(32) + '"]');
    assert.match(await failure.locator('.offline-export-failure-time').textContent(), /2026\/9\/17/);
    assert((await failure.locator('.offline-export-job-content > p').textContent()).length < 200);
    assert.equal(await failure.locator('pre').isVisible(), false);
    await failure.getByText('查看完整报错', { exact: true }).click();
    assert.equal(await failure.locator('pre').isVisible(), true);
    assert((await failure.locator('pre').evaluate(el => el.getBoundingClientRect().height)) <= 260);
    await failure.getByText('查看完整报错', { exact: true }).click();
    const output = path.join(os.tmpdir(), 'manual-export-controls.png');
    await page.screenshot({ path: output, fullPage: true }); console.log('UI screenshot=' + output);
    await failure.getByRole('button', { name: '移除记录', exact: true }).click();
    assert.equal(await page.locator('#offline-export-failed-jobs article').count(), 1);
    assert.equal(await page.locator('#offline-export-active-jobs article').count(), 2);
    await mount();
    assert.equal(await page.locator('#offline-export-failed-jobs article').count(), 1, 'dismissal survives reload');
    await page.locator('#offline-export-failed-section > summary').click();
    await page.getByRole('button', { name: '清空这些记录', exact: true }).click();
    assert.equal(await page.locator('#offline-export-failed-section').isVisible(), false);
    await mount();
    assert.equal(await page.locator('#offline-export-failed-jobs article').count(), 0);
    assert.equal(await page.locator('#offline-export-active-jobs article').count(), 2);
    assert(!calls.includes('cancel') && !calls.includes('retry'), 'dismissal never cancels, deletes, or retries jobs');
    Object.assign(jobs[2], { state: 'failed', stage: 'failed', retryable: true, updatedAt: '2026-10-21T11:00:00Z', error: '这是本次新失败\n' + 'detail\n'.repeat(100) });
    await page.waitForFunction(() => document.querySelectorAll('#offline-export-failed-jobs article').length === 1);
    assert.equal(await page.locator('#offline-export-failed-section').evaluate(el => el.open), true, 'a new failure is not hidden');
    assert.match(await page.locator('#offline-export-message').textContent(), /这是本次新失败/);
    assert((await page.locator('#offline-export-message').textContent()).length < 250);
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('storage denied'); }; });
    await page.getByRole('button', { name: '清空这些记录', exact: true }).click();
    assert.equal(await page.locator('#offline-export-failed-jobs article').count(), 1);
    assert.match(await page.locator('#offline-export-message').textContent(), /未能保存清除状态/);
    assert.deepEqual(errors, []);
});
