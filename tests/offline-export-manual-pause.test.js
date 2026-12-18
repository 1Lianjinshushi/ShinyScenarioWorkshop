'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { ManualPause } = require('../experiments/offline-export/manual-pause.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const token = n => String(n).padStart(32, '0');

test('manual pause preserves deterministic frame clock/output and rechecks before unpark', async () => {
    const frames = [], messages = []; let safe = false, slots = 1, completed = false;
    const gate = new ManualPause({ check: async () => { if (!safe) throw new Error('memory'); },
        park: () => { slots--; }, unpark: slot => { assert.equal(slot, 2); slots++; }, notify: m => messages.push(m) });
    const work = (async () => {
        for (let frame = 0; frame < 20; frame++) {
            if (frame === 7) gate.request(token(1));
            await gate.checkpoint('render'); frames.push({ frame, timestamp: Math.round(frame * 1000000 / 60) });
        }
        completed = true;
    })();
    await tick(); assert.equal(frames.length, 7); assert.equal(slots, 0); assert(!completed);
    assert.equal(messages[0].type, 'manual-paused');
    assert(gate.resume(token(2), 2)); await tick();
    assert.equal(messages.at(-1).resumed, false); assert.equal(frames.length, 7); assert.equal(slots, 0);
    safe = true; assert(gate.resume(token(3), 2)); await work;
    assert.equal(messages.at(-1).resumed, true); assert.equal(slots, 1);
    assert.deepEqual(frames, Array.from({ length: 20 }, (_, frame) => ({ frame, timestamp: Math.round(frame * 1000000 / 60) })));
});

test('critical work finishes and releases shared resources before manual parking; cancel wakes it', async () => {
    let held = false, parked = false;
    const gate = new ManualPause({ check: async () => {}, park: () => { assert(!held); parked = true; }, unpark: () => {}, notify: () => {} });
    gate.request(token(1));
    await gate.critical(async () => { held = true; await gate.checkpoint('ffmpeg'); assert(!parked); held = false; });
    const waiting = gate.checkpoint('ffmpeg'); const rejected = assert.rejects(waiting, /cancelled/);
    await tick(); assert(parked); gate.cancel(); await rejected;
});

test('invalid or duplicate manual control cannot wake a producer', async () => {
    const gate = new ManualPause({ check: async () => {}, park: () => {}, unpark: () => {}, notify: () => {} });
    assert(!gate.request('wrong')); assert(!gate.resume(token(1), 1));
    assert(gate.request(token(1))); assert(!gate.request(token(2)));
    const work = gate.checkpoint('audio-mixing'); await tick();
    assert(!gate.resume(token(2), 3)); assert(gate.resume(token(2), 1)); assert(!gate.resume(token(2), 1)); await work;
});
