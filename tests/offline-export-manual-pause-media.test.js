'use strict';
// Opt-in local media check. Uses the production export clock and encoder on a
// deterministic canvas, not game assets or the user's running export service.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const { ManualPause } = require('../experiments/offline-export/manual-pause.cjs');
test('real H264/AAC output keeps every frame and audio sample across a manual pause',
    { skip: process.env.SSV_RUN_MEDIA_PAUSE_TEST !== '1', timeout: 120000 }, async t => {
    const root = path.resolve(__dirname, '..'), out = fs.mkdtempSync(path.join(os.tmpdir(), 'ssv-pause-media-'));
    const pw = require(process.env.SSV_PLAYWRIGHT);
    const browser = await pw.chromium.launch({ executablePath: process.env.SSV_CHROMIUM, headless: true,
        args: ['--disable-extensions', '--disable-background-networking'] });
    t.after(async () => { await browser.close(); });
    const ff = args => cp.execFileSync(process.env.SSV_FFMPEG, ['-v', 'error', '-nostdin', ...args],
        { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    const totals = [];
    for (const paused of [false, true]) {
        const name = paused ? 'paused' : 'baseline', page = await browser.newPage();
        // A loopback origin is required for WebCodecs; serve only this fixture.
        await page.route('http://127.0.0.1:9876/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><canvas width="1920" height="1080"></canvas>' }));
        await page.goto('http://127.0.0.1:9876/fixture');
        await page.evaluate(() => { window.PIXI = { utils: { EventEmitter: class {} } }; });
        await page.addScriptTag({ path: path.join(root, 'experiments/offline-export/clock.js') });
        await page.addScriptTag({ path: path.join(root, 'experiments/offline-export/page.js') });
        await page.evaluate(async () => { proof.app = { view: document.querySelector('canvas') }; await proof.prepareEncoder(); });
        let resumeNotice;
        const gate = new ManualPause({ check: async () => {}, park: () => {}, unpark: () => {},
            notify: m => { if (m.type === 'manual-paused') resumeNotice?.(); } });
        const packets = [], pcm = Buffer.alloc(96000 * 4);
        for (let frame = 0; frame < 120; frame++) {
            if (paused && frame === 47) {
                const parked = new Promise(resolve => { resumeNotice = resolve; });
                gate.request('a'.repeat(32)); const waiting = gate.checkpoint('render'); await parked;
                const before = await page.evaluate(() => ({ ms: exportClock.ms, frames: proof.encodedCount }));
                await new Promise(resolve => setTimeout(resolve, 300));
                assert.deepEqual(await page.evaluate(() => ({ ms: exportClock.ms, frames: proof.encodedCount })), before);
                gate.resume('b'.repeat(32), 1); await waiting;
            }
            await gate.checkpoint('render');
            const packet = await page.evaluate(async frame => {
                exportClock.advanceTo(frame * 1000 / 60);
                const ctx = proof.app.view.getContext('2d');
                ctx.fillStyle = '#212335'; ctx.fillRect(0, 0, 1920, 1080);
                ctx.fillStyle = '#e477bd'; ctx.fillRect(frame * 11, 230, 180, 510);
                return proof.encodeFrame(frame);
            }, frame);
            assert.equal(packet.timestamp, Math.round(frame * 1000000 / 60));
            packets.push(Buffer.from(packet.data, 'base64'));
            for (let sample = frame * 800; sample < (frame + 1) * 800; sample++) pcm.writeFloatLE(Math.sin(sample * Math.PI * 2 * 440 / 48000) * .1, sample * 4);
        }
        assert.equal(await page.evaluate(() => proof.finishEncoder()), 120); await page.close();
        const video = path.join(out, name + '.h264'), audio = path.join(out, name + '.f32'), mp4 = path.join(out, name + '.mp4');
        fs.writeFileSync(video, Buffer.concat(packets)); fs.writeFileSync(audio, pcm);
        ff(['-r', '60', '-i', video, '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', audio,
            '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-t', '2', '-y', mp4]);
        totals.push({ video: ff(['-i', mp4, '-map', '0:v', '-f', 'framemd5', '-']),
            audio: ff(['-i', mp4, '-map', '0:a', '-f', 'md5', '-']) });
    }
    assert.equal(totals[0].video, totals[1].video, 'all 120 decoded frames including timestamps match');
    assert.equal(totals[0].audio, totals[1].audio, 'decoded audio samples match');
    console.log('Media proof: 120 frames at 1080p60 and decoded AAC identical; output=' + out);
});
