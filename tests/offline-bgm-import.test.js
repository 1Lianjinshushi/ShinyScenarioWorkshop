'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { execFileSync } = require('node:child_process');
const { ExportQueue } = require('../experiments/offline-export/queue.cjs');
const ui = require('../scripts/OfflineExportResources.js');
const crypto = require('node:crypto');
const bgm = 'assets/sounds/bgm/095.m4a';
const pause = () => ({ code: 'RESOURCE_TIMEOUT', stage: 'preflight', inMemory: false, since: 'first',
    details: { path: bgm, timeoutMs: 30000 } });
const tools = {
    SSV_FFMPEG: process.env.SSV_FFMPEG || 'ffmpeg', SSV_FFPROBE: process.env.SSV_FFPROBE || 'ffprobe',
};
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssv-bgm-import-'));
    t.after(() => { assert.equal(path.dirname(root), os.tmpdir()); fs.rmSync(root, { recursive: true }); });
    const q = new ExportQueue(root, { runtime: () => ({ available: true, env: tools }),
        fork: () => { throw new Error('Unexpected real worker'); } });
    const id = q.submit([{ eventId:'302102601', eventType:'produce_events', content:'[{"bgm":"095"}]' }]).ids[0];
    const job = q.get(id); job.state = 'paused'; job.pause = pause();
    const staging = path.join(root, 'exports/offline-resource-staging'); fs.mkdirSync(staging);
    const put = bytes => { const token = id + '-' + crypto.randomUUID().replaceAll('-', ''); fs.writeFileSync(path.join(staging, token), bytes); return token; };
    const media = (codec = 'aac') => {
        const output = path.join(root, codec + '.m4a');
        execFileSync(tools.SSV_FFMPEG, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=0.15', '-c:a', codec, output], { windowsHide: true });
        return fs.readFileSync(output);
    };
    return { q, job, id, root, put, media, dest:path.join(root, 'exports/offline-jobs', id, 'cache', bgm) };
}
function codecs(t) {
    try { for (const tool of Object.values(tools)) execFileSync(tool, ['-version'], { windowsHide: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; t.skip('FFmpeg/FFprobe not installed'); return false; }
    return true;
}
test('only the reported BGM of this paused workerless job can be imported', t => {
    const { q, id, job, put, dest } = fixture(t), token = put(Buffer.alloc(40));
    for (const unrelated of [bgm.replace('095','001'), bgm + '?x', '../' + bgm, bgm.replace('bgm','voice'), bgm.replaceAll('/','\\')])
        assert.throws(() => q.importResource(id, unrelated, token), /不能替换/);
    assert.throws(() => q.importResource(id, bgm, 'b'.repeat(32) + '-' + 'c'.repeat(32)), /暂存/);
    for (const state of ['running', 'queued', 'cancelled']) { job.state = state; assert.throws(() => q.importResource(id, bgm, token)); }
    job.state = 'paused'; job.pause = { ...pause(), code: 'MEMORY_BUDGET_PAUSE' };
    assert.throws(() => q.importResource(id, bgm, token), /不能替换/);
    job.pause = pause(); q.workers.set(id, {}); assert.throws(() => q.importResource(id, bgm, token), /不能替换/);
    assert(!fs.existsSync(dest));
});
test('real AAC is atomically published in the private cache; bad or wrong audio never replaces it', async t => {
    if (!codecs(t)) return;
    const { q, id, job, root, put, media, dest } = fixture(t), valid = media(), wrong = media('alac');
    const result = await q.importResource(id, bgm, put(valid));
    assert.deepEqual(result, { id, saved: bgm, bytes:valid.length }); assert.equal(job.state, 'paused');
    assert.deepEqual(fs.readFileSync(dest), valid);
    const broken = Buffer.from(valid), payload = broken.indexOf('mdat') + 4;
    assert(payload >= 8); broken.fill(0xff, payload, payload + broken.readUInt32BE(payload - 8) - 8);
    const wrongContainer = Buffer.from(valid);
    for (let i = 8; i < wrongContainer.readUInt32BE(0); i += 4) wrongContainer.write('qt  ', i);
    for (const bytes of [wrongContainer, wrong, broken, valid.subarray(0, valid.length - 4), Buffer.from('<html>not audio</html>')]) {
        await assert.rejects(q.importResource(id, bgm, put(bytes)));
        assert.deepEqual(fs.readFileSync(dest), valid); assert.equal(job.state, 'paused');
    }
    assert(!fs.existsSync(path.join(root, bgm)));
    assert(!fs.existsSync(path.join(root, 'exports/offline-proof')));
});
test('cancelling during asynchronous validation prevents late publication', async t => {
    if (!codecs(t)) return;
    const { q, id, dest, put, media } = fixture(t);
    const checking = q.importResource(id, bgm, put(media()));
    q.cancel(id);
    await assert.rejects(checking, /任务状态已改变/); assert(!fs.existsSync(dest));
});
function picker(job, options = {}) {
    let input; const calls = [], messages = [];
    const document = { createElement:() => (input = { click() {}, remove() {} }), body:{ append() {} } };
    ui.chooseBgm({ document, job, current:() => job, refresh:() => {}, feedback:(text,error) => messages.push([text,error]),
        upload:async (id, path, file) => { calls.push(['upload',id,path]); return { id, saved:path }; },
        resume:async id => calls.push(['resume',id]), ...options });
    return { input, calls, messages };
}
test('UI targets the exact path, rejects invalid file selection and resumes once only after confirmation', async () => {
    const job = { id:'a'.repeat(32), state:'paused', pause:pause() };
    assert.equal(ui.bgmPath(job), bgm); assert.match(ui.timeoutDescription(job), /下载超时.*095\.m4a/);
    const choose = async (file, options) => { const r = picker(job, options); r.input.files = [file]; await r.input.onchange(); return r; };
    const file = { name:'local.m4a', size:100 };
    assert.deepEqual((await choose(file)).calls, [['upload',job.id,bgm],['resume',job.id]]);
    assert.deepEqual((await choose({ ...file, name:'oops.mp3' })).calls, []);
    for (const change of [{error:'bad media'}, {saved:bgm,id:'other'}]) assert.deepEqual((await choose(file,{upload:async()=>change})).calls, []);
    const race = picker(job);
    job.pause = { ...job.pause, details:{ path:'assets/sounds/bgm/002.m4a' } }; race.input.files = [file]; await race.input.onchange();
    assert.deepEqual(race.calls, []);
    job.pause = { ...pause(), details:{ path:'assets/images/something.png' } };
    assert.equal(ui.bgmPath(job), null); assert.equal(picker(job).input, undefined);
});
test('both production pages offer retry, scoped file import and cancellation without implicitly starting other jobs',
    { skip: process.env.SSV_RUN_BROWSER_CONTROL_TEST !== '1', timeout: 45000 }, async t => {
    const browser = await require(process.env.SSV_PLAYWRIGHT).chromium.launch({ executablePath:process.env.SSV_CHROMIUM, headless:true });
    t.after(() => browser.close());
    const root = path.resolve(__dirname, '..'), id = 'b'.repeat(32);
    for (const workshop of [true, false]) {
        const page = await browser.newPage(); t.after(() => page.close());
        const calls = [], errors = [], job = { id, eventId:'200902204', state:'paused', stage:'paused', pause:pause() };
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', async route => {
            const req = route.request(), url = new URL(req.url()), name = url.pathname.split('/').pop();
            if (url.pathname === '/') return route.fulfill({ contentType:'text/html', body:'<!doctype html><body></body>' });
            if (!url.pathname.startsWith('/api/offline-export/')) return route.abort();
            const base = { jobs:[job], available:true, manualStart:true, manualPause:true, taskResourceImport:true,
                speedModes:['low-load','high-speed'], concurrencyModes:[1,2], verificationModes:['auto','quick','full'],
                policyDefaults:{memoryMiB:3072,reserveMiB:2048}, queueLimit:50 };
            let result = base;
            if (name === 'resource-import') {
                calls.push(name); assert.equal(req.headers()['x-ssv-offline'], '1'); assert.equal(url.searchParams.get('id'), id);
                assert.equal(url.searchParams.get('path'), bgm); result = { id, saved:bgm };
            } else if (name === 'resume') {
                calls.push(name); assert.deepEqual(req.postDataJSON(), { id, resourcePause:{path:bgm,since:'first'} });
                job.state = job.stage = 'queued'; result = { ...base, queued:true };
            } else if (!['jobs','attention'].includes(name)) throw new Error('unexpected API action ' + name);
            return route.fulfill({ contentType:'application/json', body:JSON.stringify(result) });
        });
        await page.goto('http://127.0.0.1:9876/');
        const html = fs.readFileSync(path.join(root, workshop ? 'app.html' : 'offline-progress.html'),'utf8');
        await page.evaluate(({workshop,html}) => {
            const source = new DOMParser().parseFromString(html, 'text/html');
            const target = workshop ? source.getElementById('offline-export-panel') : source.querySelector('main');
            target.hidden = false; document.body.append(target); window.state = { tracks:null };
        }, {workshop,html});
        for (const script of ['OfflinePreflightProgress','OfflineExportResources',workshop ? 'AppOfflineExport' : 'OfflineProgress'])
            await page.addScriptTag({ path:path.join(root,'scripts',script+'.js') });
        const card = page.locator(workshop ? '[data-job-id="'+id+'"]' : '#jobs > article');
        await card.getByRole('button',{name:'重试下载'}).waitFor();
        assert(await card.getByRole('button',{name:'取消', exact:true}).isEnabled());
        assert.match(await card.textContent(), /下载超时.*095\.m4a/);
        const chooser = page.waitForEvent('filechooser');
        await card.getByRole('button',{name:'导入 M4A 并继续'}).click();
        await (await chooser).setFiles({ name:'local.m4a', mimeType:'audio/mp4', buffer:Buffer.from('test bytes; server mocked') });
        await page.waitForFunction(() => document.body.textContent.includes('已导入本任务的 BGM'));
        assert.deepEqual(calls,['resource-import','resume']); assert.deepEqual(errors,[]);
    }
});
