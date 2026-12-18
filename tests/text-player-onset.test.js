'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const context = { PIXI: { utils: { EventEmitter } } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../scripts/TextPlayer.js'), 'utf8')
    + '\nthis.TextPlayer = TextPlayer;', context);

function runtime(speed = 100) {
    const text = { text: '' };
    const player = new context.TextPlayer({ text, speed });
    let ends = 0;
    player.on('end', () => ends++);
    return { player, text, ends: () => ends };
}

test('first character is synchronous, then normal typing reveals one every 100ms', () => {
    const { player, text, ends } = runtime();
    player.play('甲乙丙');
    assert.equal(text.text, '甲');
    assert.equal(player.playing, true);
    assert.equal(ends(), 0);
    player.update(3);
    assert.equal(text.text, '甲');
    player.update(3);
    assert.equal(text.text, '甲乙');
    assert.equal(ends(), 0);
    player.update(6);
    assert.equal(text.text, '甲乙丙');
    assert.equal(player.playing, false);
    assert.equal(ends(), 1);
    player.update(600);
    assert.equal(ends(), 1);
});

for (const content of ['甲', '']) {
    test(`${content ? 'single-character' : 'empty'} segment finishes only on the next update`, () => {
        const { player, text, ends } = runtime();
        player.play(content);
        assert.equal(text.text, content);
        assert.equal(player.playing, true);
        assert.equal(ends(), 0);
        player.update(0);
        assert.equal(player.playing, false);
        assert.equal(ends(), 1);
        player.update(6);
        player.showAll();
        assert.equal(ends(), 1);
    });
}

test('inline continuation keeps its prefix and starts a fresh segment clock', () => {
    const { player, text, ends } = runtime();
    player.play('甲乙');
    player.update(9); // Complete with 50ms of excess time.
    assert.equal(ends(), 1);
    player.play('丙丁戊', false);
    assert.equal(text.text, '甲乙丙');
    player.update(3);
    assert.equal(text.text, '甲乙丙');
    player.update(3);
    assert.equal(text.text, '甲乙丙丁');
    player.update(6);
    assert.equal(text.text, '甲乙丙丁戊');
    assert.equal(ends(), 2);
});

test('line continuation immediately shows the newline and first new character', () => {
    const { player, text, ends } = runtime();
    player.play('甲乙');
    player.showAll();
    player.addLineBreak();
    player.play('丙丁', false);
    assert.equal(text.text, '甲乙\n丙');
    player.update(3);
    assert.equal(text.text, '甲乙\n丙');
    player.update(3);
    assert.equal(text.text, '甲乙\n丙丁');
    assert.equal(ends(), 2);
    player.play('', false);
    assert.equal(text.text, '甲乙\n丙丁');
    assert.equal(ends(), 2);
    player.update(0);
    assert.equal(ends(), 3);
});

test('a large delta completes once without carrying elapsed time into the next segment', () => {
    const { player, text, ends } = runtime();
    player.play('甲乙丙丁戊');
    player.update(6000);
    assert.equal(text.text, '甲乙丙丁戊');
    assert.equal(ends(), 1);
    player.play('己庚', false);
    assert.equal(text.text, '甲乙丙丁戊己');
    player.update(3);
    assert.equal(text.text, '甲乙丙丁戊己');
    player.update(3);
    assert.equal(text.text, '甲乙丙丁戊己庚');
    assert.equal(ends(), 2);
});

test('speed presets change the interval without delaying the synchronous first character', () => {
    const fast = runtime(8000);
    fast.player.play('甲乙丙丁');
    assert.equal(fast.text.text, '甲');
    fast.player.update(1);
    assert.equal(fast.text.text, '甲乙丙丁');
    assert.equal(fast.ends(), 1);

    const slow = runtime(50);
    slow.player.play('甲乙丙');
    slow.player.update(6);
    assert.equal(slow.text.text, '甲');
    slow.player.update(6);
    assert.equal(slow.text.text, '甲乙');
});

test('changing speed preserves visible text and fractional character progress', () => {
    const { player, text } = runtime();
    player.play('甲乙丙丁');
    player.update(9); // One complete interval plus one half interval.
    assert.equal(text.text, '甲乙');
    player.speed = 50;
    player.update(3);
    assert.equal(text.text, '甲乙');
    player.update(3);
    assert.equal(text.text, '甲乙丙');
    player.speed = 200;
    player.update(3);
    assert.equal(text.text, '甲乙丙丁');
});

test('showAll finishes once, and a following continuation reveals only its first character', () => {
    const { player, text, ends } = runtime();
    player.play('甲乙丙');
    player.showAll();
    assert.equal(text.text, '甲乙丙');
    assert.equal(player.playing, false);
    assert.equal(ends(), 1);
    player.showAll();
    player.update(60);
    assert.equal(ends(), 1);
    player.play('丁戊', false);
    assert.equal(text.text, '甲乙丙丁');
    player.update(6);
    assert.equal(text.text, '甲乙丙丁戊');
    assert.equal(ends(), 2);
});

test('replacement keeps the prefix, normalizes line breaks and ends active text only once', () => {
    const { player, text, ends } = runtime();
    player.play('前文');
    player.showAll();
    player.addLineBreak();
    player.play('旧内容', false);
    player.replaceCurrentSegment('新\r\n内容\r末');
    assert.equal(text.text, '前文\n新\n内容\n末');
    assert.equal(player.content, text.text);
    assert.equal(player.playing, false);
    assert.equal(ends(), 2);
    player.replaceCurrentSegment('再修订');
    player.showAll();
    player.update(60);
    assert.equal(text.text, '前文\n再修订');
    assert.equal(ends(), 2);
    player.play('追加', false);
    assert.equal(text.text, '前文\n再修订追');
});

test('clearing active or deferred-completion text resets state without emitting a stale end', () => {
    const { player, text, ends } = runtime();
    for (const content of ['甲乙丙', '甲', '']) {
        player.play(content);
        player.clear();
        player.update(600);
        player.showAll();
        assert.equal(text.text, '');
        assert.equal(player.content, '');
        assert.equal(player.playing, false);
        assert.equal(ends(), 0);
    }
    player.play('新段', false);
    assert.equal(text.text, '新');
    player.update(6);
    assert.equal(text.text, '新段');
    assert.equal(ends(), 1);
});

test('an end listener may start the next segment without the old update overwriting it', () => {
    const { player, text, ends } = runtime();
    let setupComplete = false;
    player.once('end', () => {
        assert.equal(setupComplete, true);
        player.play('乙丙', false);
    });
    player.play('甲');
    setupComplete = true;
    player.update(1);
    assert.equal(text.text, '甲乙');
    assert.equal(player.playing, true);
    assert.equal(ends(), 1);
    player.update(6);
    assert.equal(text.text, '甲乙丙');
    assert.equal(ends(), 2);
});
