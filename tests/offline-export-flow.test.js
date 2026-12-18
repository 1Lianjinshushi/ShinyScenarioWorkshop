'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('../experiments/offline-export/flow.js');

test('story progress counts each branch node once and ignores return transitions', () => {
    const tracks = [{ bg: 'scene' }, { text: 'intro' }, { select: 'middle' }, { select: 'left' },
        { select: 'right' }, { label: 'middle', text: 'middle line' }, { movie: 'return' },
        { label: 'left', text: 'left line' }, { label: 'right', text: 'right line' }, { bg: '00000' }];
    const nodes = new Set(flow.storyNodeIndices(tracks));
    assert.deepEqual([...nodes], [1, 2, 3, 4, 5, 6, 7, 8]);
    const visited = new Set();
    for (const index of [1, 2, 3, 4, 5, 6, 2, 3, 4, 7, 2, 3, 4, 8]) {
        if (nodes.has(index)) visited.add(index);
    }
    assert.equal(visited.size, nodes.size);
});

test('choices are ordered by actual screen position, not assumed source order', () => {
    const left = { x: 212 }, mid = { x: 564 }, right = { x: 912 };
    assert.deepEqual(flow.choiceOrder([right, mid, left]), [mid, left, right]);
    assert.deepEqual(flow.choiceOrder([left]), [left]);
    assert.throws(() => flow.choiceOrder([left, right]), /exactly one or three/);
});
test('preview begins at the second preceding text, retaining intervening silent nodes', () => {
    assert.equal(flow.previewStart([{ text: 'a' }, {}, { text: 'b' }, {}, { text: 'c' }, { select: '1' }]), 2);
});
test('only final silent fade is omitted, never a story movie or intermediate scene fade', () => {
    const tracks = [{ text: 'a' }, { bg: '00000', bgEffect: 'fade' }, { movie: 'x' },
        { text: 'b' }, { bg: '00000', bgEffect: 'fade', waitTime: 4000 }, { label: 'end' }];
    assert.equal(flow.terminalOutro(tracks), 4);
    assert.equal(flow.terminalOutro([{ text: 'a' }, { bg: '00000', bgEffect: 'fade', se: 'x' }, { label: 'end' }]), -1);
});
test('movie frames follow source timestamps including repeated 30fps frames in 60fps output', () => {
    const pts = [0, 1 / 30, 2 / 30, 0.12];
    assert.deepEqual([0, 1/60, 2/60, 3/60, 4/60, 6/60].map(t => flow.movieFrame(pts, t)), [0, 0, 1, 1, 2, 2]);
    assert.equal(flow.movieFrame(pts, 2), 3);
});

test('final dialogue is held before terminal hiding/removal/fade, along the actual route', () => {
    const tracks = [{ text: 'last' },
        { charLabel: 'idol', charAnim1: 'wait', charEffect: { type: 'to', alpha: 0, time: 100 } },
        { textFrame: 'off', bg: '00000', bgEffect: 'fade', waitType: 'time', waitTime: 4000,
            bgEffectTime: 2000, bgmFadeTime: 4000, se: 'outro', nextLabel: 'end' },
        { text: 'another branch' }, { label: 'end', textFrame: 'off' }];
    const before = JSON.stringify(tracks);
    assert.equal(flow.terminalDialogue(tracks, 0), true);
    assert.equal(flow.terminalDialogue(tracks, 0, 'end'), true);
    assert.equal(flow.terminalDialogue(tracks, 0, 'missing'), false);
    assert.equal(JSON.stringify(tracks), before);
    assert.equal(flow.terminalDialogue([{ text: 'last' }], 0), true);
});

test('terminal detection never skips new dialogue, silent story actions, movies or standalone sound', () => {
    for (const next of [{ text: 'more' }, { select: 'choice' }, { movie: 'movie' },
        { charAnim1: 'happy' }, { waitTime: 3000 }, { se: 'story' }, { bg: '00001' },
        { bg: '00000', bgEffect: 'fade', voice: 'story' }, { textFrame: '001' }]) {
        assert.equal(flow.terminalDialogue([{ text: 'line' }, next, { label: 'end' }], 0), false);
    }
    assert.equal(flow.terminalDialogue([{ text: 'line' }, { label: 'loop', nextLabel: 'loop' }], 0), false);
    assert.equal(flow.terminalDialogue([{ textFrame: 'off' }, { label: 'end' }], 0), false);
});

function rectangleTail() {
    // Native 302102601 ending shape, not a rewritten source track list.
    return [{ text: 'last', voice: 'last-voice' }, {
        textFrame: 'off', effectLabel: 'black',
        effectTarget: { type: 'rect', width: 1136, height: 640, color: '000000' },
        effectValue: { type: 'from', alpha: 0, time: 5000, easing: 'easeOutQuart' }, waitType: 'effect',
    }, { textFrame: 'off', stillCtrl: 'off' }, {
        textFrame: 'off', effectLabel: 'black', effectValue: { type: 'to', alpha: 0, time: 240 }, waitType: 'effect',
    }, { textFrame: 'off', waitType: 'time', waitTime: 500 }, { label: 'end', textFrame: 'off' }];
}

test('native full-screen black rectangle cleanup is omitted before still removal/reveal and final wait', () => {
    const tracks = rectangleTail(), original = JSON.stringify(tracks);
    assert.equal(flow.terminalDialogue(tracks, 0), true);
    assert.equal(flow.terminalOutro(tracks), 1);
    assert.equal(JSON.stringify(tracks), original, 'tail matching never mutates the source');
    tracks[1].effectValue = { type: 'to', alpha: 1, time: 5000 };
    assert.equal(flow.terminalDialogue(tracks, 0), true);
});

test('only a full-screen opaque black rectangle and its pure alpha tween qualify', () => {
    const targets = [{ color: 'ffffff' }, { color: '000001' }, { alpha: 0.5 }, { width: 1135 },
        { height: 639 }, { type: 'circle' }, { x: 1 }, { width: Infinity }];
    const values = [{ type: 'from', alpha: 0.5 }, { type: 'to', alpha: 0 }, { x: 2 },
        { scale: 0.5 }, { time: -1 }];
    for (const target of targets) {
        const tracks = rectangleTail(); Object.assign(tracks[1].effectTarget, target);
        assert.equal(flow.terminalDialogue(tracks, 0), false, JSON.stringify(target));
        assert.equal(flow.terminalOutro(tracks), -1);
    }
    for (const value of values) {
        const tracks = rectangleTail(); Object.assign(tracks[1].effectValue, value);
        assert.equal(flow.terminalDialogue(tracks, 0), false, JSON.stringify(value));
    }
});

test('rectangle tail cannot swallow sounds, movies, new poses, non-off still commands or later dialogue', () => {
    const additions = [{ voice: 'voice' }, { se: 'sound' }, { bgm: 'new-bgm' }, { movie: 'movie' },
        { charAnim1: 'happy' }, { text: 'more' }, { select: 'choice' }, { bg: '00001' }];
    for (const addition of additions) {
        const tracks = rectangleTail(); Object.assign(tracks[1], addition);
        assert.equal(flow.terminalDialogue(tracks, 0), false, JSON.stringify(addition));
    }
    const wrongStill = rectangleTail(); wrongStill[2].stillCtrl = 'on';
    assert.equal(flow.terminalDialogue(wrongStill, 0), false);
    const more = rectangleTail(); more.push({ text: 'more' });
    assert.equal(flow.terminalDialogue(more, 0), false);
    assert.equal(flow.terminalOutro(more), -1, 'intermediate black rectangles remain');
});

test('rectangle removal must target the same fresh label and cannot transform or reveal other story actions', () => {
    for (const change of [{ effectLabel: 'white' }, { effectValue: { type: 'to', alpha: 0, x: 40 } },
        { effectTarget: { type: 'rect', color: 'ffffff' } }]) {
        const tracks = rectangleTail(); Object.assign(tracks[3], change);
        assert.equal(flow.terminalDialogue(tracks, 0), false);
    }
    const reused = rectangleTail();
    reused.unshift({ effectLabel: 'black', effectTarget: { type: 'rect', color: 'ffffff' }, effectValue: { type: 'from', alpha: 0 } });
    assert.equal(flow.terminalDialogue(reused, 1), false, 'EffectLayer ignores a redeclared target, so uncertain labels are preserved');
    const lateRemoval = rectangleTail(); [lateRemoval[2], lateRemoval[3]] = [lateRemoval[3], lateRemoval[2]];
    assert.equal(flow.terminalDialogue(lateRemoval, 0), false, 'after uncovering the scene, a removal is not proven silent cleanup');
});

test('rectangle tail follows the selected route, rejects loops and preserves unrelated silent pauses', () => {
    const tracks = rectangleTail(); tracks[1].label = 'outro';
    tracks.splice(1, 0, { text: 'another branch' });
    assert.equal(flow.terminalDialogue(tracks, 0, 'outro'), true);
    assert.equal(flow.terminalDialogue(tracks, 0), false);
    tracks.at(-1).nextLabel = 'outro';
    assert.equal(flow.terminalDialogue(tracks, 0, 'outro'), false);
    const pause = rectangleTail(); pause.splice(1, 0, { textFrame: 'off', waitType: 'time', waitTime: 1000 });
    assert.equal(flow.terminalDialogue(pause, 0), false, 'pre-outro silence is not assumed disposable');
});
