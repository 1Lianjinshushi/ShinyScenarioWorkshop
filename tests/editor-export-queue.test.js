'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const tracks = () => [
    { id: '4902800010001', speaker: '櫻木 真乃', text: 'こんにちは', charAnim1: 'idle', still: 'not-cached-card' },
    { select: 'その意気だ！', nextLabel: '1' },
];
const csv = text => `id,name,text,trans\n4902800010001,櫻木 真乃,こんにちは,${text}\nselect,,その意気だ！,就是这个劲头！`;
function fixture(options = {}) {
    const calls = [], id = 'a'.repeat(32);
    const context = vm.createContext({ Map, AbortSignal, TextEncoder });
    context.fetch = async (url, init = {}) => {
        calls.push({ url, init });
        if (init.method === 'POST' && init.headers?.['X-SSV-Offline'] !== '1') {
            return { ok: false, status: 403, json: async () => ({ error: 'Only the local workshop may submit export jobs' }) };
        }
        if (options.fetch) return options.fetch(url, init);
        return { ok: true, json: async () => init.method === 'POST'
            ? { ids: [id], jobs: [{ id, state: options.state || 'pending' }] }
            : { available: true, manualStart: options.manualStart !== false } };
    };
    for (const name of ['CsvTranslation', 'OfflineBatchCsvQueue', 'ScenarioEditMode'])
        vm.runInContext(read(`scripts/${name}.js`), context);
    // Production ScenarioFetchFix decorates this same merger with speaker names.
    const merge = context.ScenarioCsvTranslation.mergeScenarioTranslation;
    context.ScenarioCsvTranslation.mergeScenarioTranslation = (source, text) => {
        const result = merge(source, text);
        for (const track of result.tracks) if (track.speaker === '櫻木 真乃')
            Object.assign(track, { speaker_ja: track.speaker, speaker_cn: '真乃', speaker: '真乃' });
        return result;
    };
    const editor = Object.assign(Object.create(context.ScenarioEditMode.prototype), {
        _sourceTracks: tracks(), _csvText: csv('旧译文'), _eventType: 'special_communications', _eventId: '490280001',
        _queueButton: { disabled: false }, _queueStatus: { hidden: true, dataset: {} }, _dirty: false,
        save: async function () { this._csvText = csv('刚改好的最新译文'); if (options.saveFails) this._dirty = true; },
    });
    return { editor, calls, context };
}
test('editor adds only an explicit latest saved Chinese snapshot with untouched media/actions', async () => {
    const { editor, calls } = fixture();
    const original = JSON.stringify(editor._sourceTracks);
    assert.equal(calls.length, 0);
    await editor.addToExportQueue();
    assert.deepEqual(calls.map(call => [call.url, call.init.method || 'GET']), [
        ['./api/offline-export/jobs', 'GET'], ['./api/offline-export/jobs', 'POST'],
    ]);
    assert.equal(calls[1].init.headers['X-SSV-Offline'], '1', 'editor must use the same local-workshop guard as the main page');
    const { items: [item] } = JSON.parse(calls[1].init.body), output = JSON.parse(item.content);
    assert.equal(item.language, 'zh-cn'); assert.equal(item.mode, 'offline');
    assert.equal(output[0].text, '刚改好的最新译文'); assert.equal(output[0].text_ja, 'こんにちは');
    assert.equal(output[0].speaker, '真乃'); assert.equal(output[0].charAnim1, 'idle');
    assert.equal(output[0].still, 'not-cached-card');
    assert.equal(output[1].select, '就是这个劲头！'); assert.equal(output[1].nextLabel, '1');
    assert.equal(JSON.stringify(editor._sourceTracks), original);
    assert.equal(editor._queueButton.disabled, false);
    assert.match(editor._queueStatus.textContent, /已加入待导出/);
});
test('failed save never submits or probes the queue', async () => {
    const { editor, calls } = fixture({ saveFails: true });
    await editor.addToExportQueue();
    assert.equal(calls.length, 0); assert.match(editor._queueStatus.textContent, /尚未成功保存/);
    assert.equal(editor._queueButton.disabled, false);
});
test('old auto-start backends cannot receive an editor snapshot', async () => {
    const { editor, calls } = fixture({ manualStart: false });
    await editor.addToExportQueue();
    assert.equal(calls.length, 1); assert.match(editor._queueStatus.textContent, /版本过旧/);
});
test('rapid repeated clicks submit once and keep the immutable click-time snapshot', async () => {
    let release;
    const { editor, calls } = fixture({ fetch: async (url, init) => {
        if (!init.method) await new Promise(resolve => { release = resolve; });
        return { ok: true, json: async () => init.method
            ? { ids: ['a'], jobs: [{ id: 'a', state: 'pending' }] } : { available: true, manualStart: true } };
    } });
    const first = editor.addToExportQueue();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(editor._queueButton.disabled, true);
    await editor.addToExportQueue(); editor._csvText = csv('入队之后的修改'); release(); await first;
    assert.equal(calls.filter(call => call.init.method === 'POST').length, 1);
    const item = JSON.parse(calls[1].init.body).items[0];
    assert.equal(JSON.parse(item.content)[0].text, '刚改好的最新译文');
});
test('server rejection and uncertain network response never auto-retry', async () => {
    for (const uncertain of [false, true]) {
        const { editor, calls } = fixture({ fetch: async (url, init) => {
            if (!init.method) return { ok: true, json: async () => ({ available: true, manualStart: true }) };
            if (uncertain) throw new Error('network timeout');
            return { ok: false, json: async () => ({ error: '队列已满' }) };
        } });
        await editor.addToExportQueue(); assert.equal(calls.length, 2);
        assert.match(editor._queueStatus.textContent, uncertain ? /请先到工坊核对/ : /队列已满/);
        assert.equal(editor._queueButton.disabled, false);
    }
});
test('deduplicated running job is reported without starting another task', async () => {
    const { editor, calls } = fixture({ state: 'running' }); await editor.addToExportQueue();
    assert.match(editor._queueStatus.textContent, /没有重复添加/); assert.equal(calls.length, 2);
});
test('player wires unmodified source and the shared snapshot builder, with adjacent buttons', () => {
    const html = read('index.html'), source = read('scripts/ScenarioEditMode.js');
    assert.ok(html.indexOf('scripts/OfflineBatchCsvQueue.js') < html.indexOf('scripts/ScenarioEditMode.js'));
    assert.match(read('remote-main.js'), /sourceTracks: source\.tracks/);
    assert.match(source, /JSON\.parse\(JSON\.stringify\(options\.sourceTracks\)\)/);
    assert.match(source, /scenario-edit-export-actions[\s\S]*?导出 CSV<\/button>\s*<button class="scenario-edit-queue"/);
    assert.doesNotMatch(source, /scenario-edit-save|_saveButton/);
    assert.match(source, /this\._queueButton\.addEventListener\('click', \(\) => this\.addToExportQueue\(\)\)/);
});
test('real browser editor autosaves without a save button and keeps balanced export actions',
    { skip: process.env.SSV_RUN_BROWSER_CONTROL_TEST !== '1', timeout: 30000 }, async t => {
    const browser = await require(process.env.SSV_PLAYWRIGHT).chromium.launch({ executablePath: process.env.SSV_CHROMIUM, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1200, height: 950 } });
    const requests = [], errors = []; let failSave = false;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' });
        if (url.pathname === '/fonts/FZFWQINGYINTIJWB.TTF') return route.fulfill({ contentType: 'font/ttf', body: fs.readFileSync(path.join(root, 'fonts/FZFWQINGYINTIJWB.TTF')) });
        if (url.pathname === '/api/save-translation') {
            requests.push({ name: 'save', body: request.postDataJSON() });
            if (failSave) return route.fulfill({ status: 503, json: { error: '临时不可用' } });
            return route.fulfill({ json: { saved: 'fixture' } });
        }
        if (url.pathname === '/api/offline-export/jobs') {
            if (request.method() === 'POST') {
                const headers = await request.allHeaders();
                if (headers['x-ssv-offline'] !== '1' || headers.origin !== url.origin) {
                    return route.fulfill({ status: 403, json: { error: 'Only the local workshop may submit export jobs' } });
                }
                requests.push({ name: 'queue', body: request.postDataJSON() });
                return route.fulfill({ json: { ids: ['fixture'], jobs: [{ id: 'fixture', state: 'pending' }] } });
            }
            return route.fulfill({ json: { available: true, manualStart: true } });
        }
        return route.abort();
    });
    await page.goto('http://127.0.0.1:9876/');
    const denied = await page.evaluate(async () => {
        const response = await fetch('./api/offline-export/jobs', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        return response.status;
    });
    assert.equal(denied, 403, 'missing verification marker must not pass the test server');
    assert.deepEqual(requests, [], 'rejected requests must not create queue entries');
    await page.addStyleTag({ path: path.join(root, 'main.css') });
    await page.addStyleTag({ path: path.join(root, 'ui-button-font.css') });
    for (const name of ['CsvTranslation', 'OfflineBatchCsvQueue', 'ScenarioEditMode'])
        await page.addScriptTag({ path: path.join(root, `scripts/${name}.js`) });
    await page.evaluate(({ source, text }) => {
        ScenarioEditMode.prepareLayout();
        const advPlayer = { on() {}, scenarioPlayer: { replaceCurrentText() {} } };
        window.editor = new ScenarioEditMode({ eventType: 'special_communications', eventId: '490280001', csvText: text, sourceTracks: source, advPlayer });
        const merged = ScenarioCsvTranslation.mergeScenarioTranslation(source, text), binding = merged.report.bindings[0];
        editor._onTrack({ track: { ...merged.tracks[0], __ssvEditBinding: binding }, index: 0 });
        source[0].still = 'removed-in-preview';
    }, { source: tracks(), text: csv('原来译文') });
    await page.evaluate(async () => {
        await document.fonts.load('16px "SSV QingYin UI"', '加入直出队列');
        await document.fonts.ready;
    });
    const exportBox = await page.locator('.scenario-edit-export').boundingBox(), queueBox = await page.locator('.scenario-edit-queue').boundingBox();
    assert.equal(await page.locator('.scenario-edit-save').count(), 0);
    assert.equal(exportBox.y, queueBox.y);
    assert.equal(exportBox.width, queueBox.width); assert.equal(exportBox.height, queueBox.height);
    assert(exportBox.height >= 48); assert.equal(queueBox.x - exportBox.x - exportBox.width, 12);
    assert.deepEqual(requests, []);
    const translation = page.locator('.scenario-edit-translation');
    await translation.fill('不用按钮也会自动保存');
    await page.waitForFunction(() => document.querySelector('.scenario-edit-status').textContent.startsWith('已保存'));
    assert.equal(requests.length, 1); assert.match(requests[0].body.content, /不用按钮也会自动保存/);
    failSave = true;
    await translation.fill('失败后用快捷键重试');
    await page.waitForFunction(() => document.querySelector('.scenario-edit-status').textContent.includes('保存失败'));
    assert.match(await page.locator('.scenario-edit-status').textContent(), /Ctrl\+S 重试/);
    assert.equal(await page.evaluate(() => editor._dirty), true);
    failSave = false;
    await translation.press('Control+s');
    await page.waitForFunction(() => document.querySelector('.scenario-edit-status').textContent.startsWith('已保存'));
    assert.equal(await page.evaluate(() => editor._dirty), false);
    assert.match(requests.at(-1).body.content, /失败后用快捷键重试/);
    assert.equal(requests.filter(item => item.name === 'queue').length, 0);
    await page.locator('.scenario-edit-translation').fill('刚翻完的一句');
    await page.getByRole('button', { name: '加入直出队列', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.scenario-edit-queue-status').textContent.includes('已加入待导出'));
    assert.equal(requests.at(-1).name, 'queue');
    assert.equal(requests.filter(item => item.name === 'queue').length, 1);
    const snapshot = JSON.parse(requests.at(-1).body.items[0].content);
    assert.equal(snapshot[0].text, '刚翻完的一句'); assert.equal(snapshot[0].still, 'not-cached-card');
    assert.match(requests.filter(item => item.name === 'save').at(-1).body.content, /刚翻完的一句/);
    await translation.fill('最新下载译文');
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出 CSV', exact: true }).click();
    const download = await downloaded;
    assert.match(fs.readFileSync(await download.path(), 'utf8'), /最新下载译文/);
    assert.equal(requests.filter(item => item.name === 'queue').length, 1, 'CSV download must not enqueue');
    assert.deepEqual(errors, []);
    const output = path.join(process.env.TEMP || require('node:os').tmpdir(), 'editor-export-queue.png');
    await page.screenshot({ path: output }); console.log('Editor screenshot=' + output);
    for (const viewport of [{ width: 1200, height: 720 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(viewport);
        await page.locator('.scenario-edit-export-actions').scrollIntoViewIfNeeded();
        const left = await page.locator('.scenario-edit-export').boundingBox();
        const right = await page.locator('.scenario-edit-queue').boundingBox();
        assert.equal(left.y, right.y); assert.equal(left.width, right.width);
        assert.equal(left.height, right.height); assert(left.height >= 48);
        assert(left.x >= 0 && right.x + right.width <= viewport.width);
        assert(left.y >= 0 && left.y + left.height <= viewport.height);
        assert(await page.locator('#scenario-edit-panel').evaluate(el => el.scrollWidth === el.clientWidth));
    }
});
