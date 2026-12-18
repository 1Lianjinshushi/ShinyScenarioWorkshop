'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('editor, workshop, and progress controls share bundled QingYin without changing body text', () => {
    for (const page of ['index.html', 'app.html', 'offline-progress.html']) {
        const html = read(page);
        assert.match(html, /href="\.\/ui-button-font\.css"/);
        assert.ok(html.indexOf('ui-button-font.css') > Math.max(html.lastIndexOf('main.css'), html.lastIndexOf('app-workspace.css'), html.lastIndexOf('</style>')));
    }
    const css = read('ui-button-font.css');
    assert.match(css, /fonts\/FZFWQINGYINTIJWB\.TTF/);
    assert.match(css, /#scenario-edit-panel button/);
    assert.match(css, /font-synthesis: none/);
    assert.ok(fs.statSync(path.join(root, 'fonts/FZFWQINGYINTIJWB.TTF')).size > 0);
    assert.match(read('build-portable.ps1'), /'ui-button-font\.css'/);
    assert.ok(JSON.parse(read('portable-runtime-assets.json')).files.includes('fonts/FZFWQINGYINTIJWB.TTF'));
    assert.match(read('app.css'), /font-family: "AlimamaShuHeiTi"/);
});

test('real browser resolves QingYin from the packaged font for each page button',
    { skip: process.env.SSV_RUN_BROWSER_CONTROL_TEST !== '1', timeout: 30000 }, async t => {
    const browser = await require(process.env.SSV_PLAYWRIGHT).chromium.launch({ executablePath: process.env.SSV_CHROMIUM, headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 950 } });
    await page.route('**/*', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' });
        const allowed = ['app.css', 'app-related.css', 'app-workspace.css', 'main.css', 'ui-button-font.css', 'fonts/FZFWQINGYINTIJWB.TTF', 'fonts/AlimamaShuHeiTi.ttf'];
        const file = pathname.slice(1);
        if (!allowed.includes(file)) return route.abort();
        return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : 'font/ttf', body: fs.readFileSync(path.join(root, file)) });
    });
    const samples = [
        ['app.html', '#offline-export-zh', null],
        ['offline-progress.html', '.header-actions button', null],
        ['index.html', '.scenario-edit-queue', '<aside id="scenario-edit-panel"><div class="scenario-edit-export-actions"><button class="scenario-edit-export">导出 CSV</button><button class="scenario-edit-queue">加入直出队列</button></div></aside>'],
    ];
    for (const [file, selector, extra] of samples) {
        await page.goto('http://127.0.0.1:9876/');
        let html = read(file).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/\s+onload="[^"]*"/g, '');
        if (extra) html = html.replace('</body>', extra + '</body>');
        await page.setContent(html);
        await page.evaluate(async () => {
            document.querySelectorAll('[hidden]').forEach(el => { el.hidden = false; });
            await document.fonts.load('14px "SSV QingYin UI"', '加入直出队列');
        });
        const computed = await page.locator(selector).first().evaluate(el => ({ family: getComputedStyle(el).fontFamily, weight: getComputedStyle(el).fontWeight, synthesis: getComputedStyle(el).fontSynthesis }));
        assert.match(computed.family, /^"SSV QingYin UI"/); assert.equal(computed.weight, '400'); assert.equal(computed.synthesis, 'none');
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
        const { root: documentNode } = await cdp.send('DOM.getDocument');
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: documentNode.nodeId, selector });
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
        assert.ok(fonts.some(font => font.isCustomFont && font.glyphCount > 0), file + ' must render actual local font glyphs, not only name it in CSS');
        console.log(file + ': ' + fonts.filter(font => font.glyphCount).map(font => font.familyName).join(', '));
        await cdp.detach();
    }
});
