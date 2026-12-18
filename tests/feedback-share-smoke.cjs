'use strict';

// Run against ONLY the freshly extracted package's temporary loopback server.
// Reject outside origins and writes: this check cannot upload a real report.
const assert = require('node:assert/strict');
const path = require('node:path');
const [pkg, base, version, executablePath] = process.argv.slice(2);
assert.equal(new URL(base).hostname, '127.0.0.1');
const { chromium } = require(path.join(pkg, 'tools/node_modules/playwright'));

(async () => {
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
        const context = await browser.newContext({ serviceWorkers: 'block' });
        await context.route(/^https?:/, r => {
            const req = r.request();
            const url = new URL(req.url());
            if (url.origin !== base || req.method() !== 'GET') return r.abort();
            if (url.pathname.startsWith('/api/')) return r.fulfill({ json: {} });
            return r.continue();
        });
        const page = await context.newPage();
        await page.goto(base + '/app.html', { waitUntil: 'domcontentloaded' });
        assert.equal(await page.evaluate(() => window.SSV_SHARE_FEEDBACK?.version), version);
        assert.equal(await page.evaluate(() => typeof window.SSVFeedbackCapture?.start), 'function');
        const feedback = page.locator('.workspace-nav button[data-go-workspace="feedback"]');
        assert.match(await feedback.innerText(), /05[^]*线上反馈箱/);
        await feedback.click();
        assert.equal(await page.locator('[data-workspace-view="feedback"]').isVisible(), true);
        await page.locator('button[data-go-workspace="library"]').click();
        assert.equal(await page.locator('[data-workspace-view="feedback"]').isVisible(), false);
        for (const name of ['index.html','index.local-only.html','offline-progress.html']) {
            await page.goto(base + '/' + name, { waitUntil: 'domcontentloaded' });
            assert.equal(await page.evaluate(() => window.SSV_SHARE_FEEDBACK?.version), version, name);
            assert.equal(await page.evaluate(() => typeof window.SSVFeedbackCapture?.start), 'function', name);
            assert.equal(await page.locator('button[data-go-workspace="feedback"]').count(), 0, name);
        }
        console.log('PASS: 05 feedback navigates in the actual packaged workshop; version and opt-in recorder load on all four share pages');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
