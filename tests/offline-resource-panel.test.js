'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { validateFile } = require('../scripts/OfflineExportResources.js');
test('task resource file chooser accepts bounded image/MP4 and rejects wrong or empty files', () => {
    for (const name of ['card.jpg', 'card.jpeg', 'card.PNG', 'card.webp']) validateFile({ name, size: 100 }, 'image');
    validateFile({ name: 'card.mp4', size: 120 * 1024 * 1024 }, 'movie');
    for (const file of [{ name: 'x.mp4', size: 0 }, { name: 'x.html', size: 500 }, { name: 'x.mp4', size: 120 * 1024 * 1024 + 1 }])
        assert.throws(() => validateFile(file, 'movie'));
    assert.throws(() => validateFile({ name: 'x.jpg', size: 41 * 1024 * 1024 }, 'image'));
    assert.throws(() => validateFile({ name: 'x.mp4', size: 10 }, 'image'));
    assert.throws(() => validateFile({ name: 'x.jpg', size: 10 }, 'script'));
});

test('real workshop shows audio progress, lazy per-job import and missing details without implicit start',
    { skip: process.env.SSV_RUN_BROWSER_CONTROL_TEST !== '1', timeout: 45000 }, async t => {
    const root = path.resolve(__dirname, '..');
    const browser = await require(process.env.SSV_PLAYWRIGHT).chromium.launch({ executablePath: process.env.SSV_CHROMIUM, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1400, height: 1100 } });
    const calls = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const pendingId = 'a'.repeat(32), runningId = 'b'.repeat(32), failedId = 'c'.repeat(32);
    const asset = 'assets/images/content/support_idols/card/2040210180.jpg';
    const movie = 'assets/movies/idols/card/1020210180.mp4';
    const jobs = [
        { id: pendingId, eventId: '302102601', displayTitle: '圆香 S 卡 · 补图测试', state: 'pending', stage: 'pending' },
        { id: runningId, eventId: '302102602', displayTitle: '音频预处理进度', state: 'running', stage: 'preflight', progress: {
            stage: 'preflight', resources: 75, preflightPhase: 'audio-transfer', preflightDone: 12, preflightTotal: 44,
            currentResource: './assets/sounds/voice/012.m4a', audioCacheHits: 8, audioDecodedCount: 4,
            currentResourceRatio: 0.5, preflightElapsedSeconds: 270, preflightPhaseElapsedSeconds: 72,
            waiting: true, waitReason: '等待另一任务完成缓存读写', waitSeconds: 12,
        } },
        { id: failedId, eventId: '302102603', displayTitle: '缺项提示测试', state: 'failed', stage: 'failed', retryable: true,
            error: '导出前检查未通过（1 项）', progress: { stage: 'preflight', resourceFailureCount: 1, resourceFailures: [
                { resource: 'assets/images/missing.jpg', stage: 'resource', error: 'HTTP 404 <img src=x onerror=alert(1)>' },
            ] } },
    ];
    let uploaded = false, imageUploaded = false, capability = true;
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' });
        if (!url.pathname.startsWith('/api/offline-export/')) return route.abort();
        const name = url.pathname.split('/').pop(); calls.push(name);
        const base = { jobs, available: true, manualStart: true, manualPause: true, taskResourceImport: capability,
            speedModes: ['low-load', 'high-speed'], concurrencyModes: [1, 2], verificationModes: ['auto', 'quick', 'full'],
            policyDefaults: { memoryMiB: 3072, reserveMiB: 2048 } };
        if (name === 'resources') {
            const id = req.postDataJSON().id;
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ editable: id !== runningId, items: [
                { path: asset, kind: 'image', status: 'present', source: uploaded ? '本任务手动导入' : '工作台共用缓存' },
                { path: movie, kind: 'movie', status: uploaded ? 'present' : 'missing', source: '本任务手动导入' },
            ] }) });
        }
        if (name === 'resource-import') {
            assert.equal(req.headers()['x-ssv-offline'], '1'); assert.equal(url.searchParams.get('id'), pendingId);
            if (url.searchParams.get('path') === movie) {
                assert.equal(req.postDataBuffer().subarray(4, 8).toString(), 'ftyp'); uploaded = true;
            } else {
                assert.equal(url.searchParams.get('path'), asset);
                const body = req.postDataBuffer(); assert.equal(body.readUInt16BE(0), 0xffd8);
                assert.equal(body.readUInt16BE(body.length - 2), 0xffd9); imageUploaded = true;
            }
            return route.fulfill({ contentType: 'application/json', body: '{"saved":true}' });
        }
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(base) });
    });
    await page.goto('http://127.0.0.1:9876/');
    await page.evaluate(html => {
        const panel = new DOMParser().parseFromString(html, 'text/html').getElementById('offline-export-panel');
        const wrapper = document.createElement('main'); wrapper.className = 'workspace-content';
        panel.hidden = false; wrapper.append(panel); document.body.append(wrapper); window.state = { tracks: null };
    }, fs.readFileSync(path.join(root, 'app.html'), 'utf8'));
    await page.addStyleTag({ path: path.join(root, 'app.css') });
    await page.addStyleTag({ path: path.join(root, 'app-workspace.css') });
    const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    await page.addScriptTag({ content: app.slice(app.indexOf('async function decodeScreenshot('), app.indexOf('async function saveSupportStillScreenshot(')) });
    for (const name of ['OfflinePreflightProgress.js', 'OfflineExportResources.js', 'AppOfflineExport.js'])
        await page.addScriptTag({ path: path.join(root, 'scripts', name) });
    await page.waitForFunction(() => document.querySelectorAll('.offline-export-job').length === 3);
    assert(!calls.includes('resources'), 'resource panel is lazy, not polled for each task');
    const running = page.locator(`[data-job-id="${runningId}"]`), pending = page.locator(`[data-job-id="${pendingId}"]`);
    assert.match(await running.locator('.offline-export-job-content > p').textContent(), /12.*44/);
    assert.equal(await running.locator('progress').evaluate(e => e.value), 12.5 / 44);
    assert.equal(await running.locator('.offline-export-job-status').textContent(), '传输已解码音频');
    assert.match(await running.textContent(), /当前音频 50%/);
    assert.match(await running.textContent(), /音频准备累计 1 分 12 秒 · 预检累计 4 分 30 秒/);
    assert.match(await running.textContent(), /等待另一任务完成缓存读写（已等待 12 秒）/);
    await pending.locator('.offline-export-resources > summary').click();
    await page.waitForFunction(() => document.querySelector('.offline-resource-row'));
    assert.match(await pending.textContent(), /工作台共用缓存/);
    assert.match(await pending.textContent(), /本地尚未缓存/);
    await pending.locator('input[type=file]').nth(1).setInputFiles({ name: 'movie.mp4', mimeType: 'video/mp4', buffer: Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]) });
    await page.waitForFunction(() => [...document.querySelectorAll('[role=status]')].some(e => e.textContent.includes('已保存并重新检查')));
    assert(uploaded); assert(!calls.some(c => ['start', 'start-all', 'retry'].includes(c)));
    const uploadCount = calls.filter(c => c === 'resource-import').length;
    const png = Buffer.from(await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 4; canvas.height = 4;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#705070'; ctx.fillRect(0, 0, 4, 4);
        return canvas.toDataURL('image/png').split(',')[1];
    }), 'base64');
    await pending.locator('input[type=file]').first().setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: png });
    await page.waitForFunction(() => [...document.querySelectorAll('[role=status]')].some(e => e.textContent.includes('已保存并重新检查')));
    assert(imageUploaded); assert.equal(calls.filter(c => c === 'resource-import').length, uploadCount + 1);
    assert(!calls.some(c => ['start', 'start-all', 'retry'].includes(c)));
    await running.locator('.offline-export-resources > summary').click();
    await running.locator('.offline-resource-row > button').first().waitFor();
    assert.equal(await running.locator('.offline-resource-row > button').first().isDisabled(), true);
    await page.locator('#offline-export-failed-section > summary').click();
    const failure = page.locator(`[data-job-id="${failedId}"] .offline-resource-failures`);
    assert.match(await failure.textContent(), /missing.jpg.*HTTP 404/);
    assert.equal(await failure.locator('img').count(), 0, 'failures must be plain text, never markup');
    const screenshots = path.join(root, 'exports/diagnostics/resource-panel-tests');
    fs.mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: path.join(screenshots, 'resource-panel-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 540, height: 1000 });
    await page.screenshot({ path: path.join(screenshots, 'resource-panel-mobile.png'), fullPage: true });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    capability = false;
    await page.waitForFunction(() => [...document.querySelectorAll('.offline-export-resources > p')].some(e => e.textContent.includes('尚未支持')));
    assert.equal(await pending.locator('.offline-resource-row > button').first().isDisabled(), true);
    assert.deepEqual(errors, []);
});

