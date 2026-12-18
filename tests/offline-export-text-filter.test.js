'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const filter = require('../experiments/offline-export/text-filter.js');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('normalizes exactly the requested characters and preserves length', () => {
    const source = '“等一下—— A B~”  ————';
    const expected = '『等一下──　A　B～』\u3000\u3000────';
    assert.equal(filter.normalize(source), expected);
    assert.equal(filter.normalize(source).length, source.length);
    assert.equal(filter.normalize('—'), '─');
    assert.equal(filter.normalize('“'), '『');
    assert.equal(filter.normalize('”'), '』');
});

test('normalization is idempotent and does not collapse whitespace or touch other punctuation', () => {
    const untouched = '──『』～　\n\r\n\t\\n\u00a0，、。！「」‘’"\'--…';
    assert.equal(filter.normalize(untouched), untouched);
    assert.equal(filter.normalize('  A  '), '　　A　　');
    const once = filter.normalize('“ ——~ ”');
    assert.equal(filter.normalize(once), once);
    for (const value of [null, undefined, 0, false]) assert.equal(filter.normalize(value), value);
});

function stubPlayer() {
    const calls = [];
    const dialogue = {
        _speakerObj: { text: '', visible: false },
        play(...args) { calls.push({ method: 'play', self: this, args }); return 'played'; },
        replaceCurrentText(...args) { calls.push({ method: 'replace', self: this, args }); return 'replaced'; },
        controlSpeaker(speaker) {
            calls.push({ method: 'speaker', self: this, args: [speaker] });
            this._speakerObj.visible = !!speaker && speaker !== 'off';
            this._speakerObj.text = this._speakerObj.visible ? speaker : '';
            return 'speaker';
        },
    };
    const choices = {
        addItem(...args) { calls.push({ method: 'choice', self: this, args }); return 'added'; },
        updateItemText(...args) { calls.push({ method: 'choice-update', self: this, args }); return true; },
    };
    return { player: { _scenarioPlayer: dialogue, _selectList: choices }, dialogue, choices, calls };
}

test('instance hooks preserve controls, labels, original data, this, extra arguments and return values', () => {
    const { player, dialogue, choices, calls } = stubPlayer();
    const track = Object.freeze({ id: 'id ~', text: '“等—— A~”', select: '“选 B~”',
        speaker: '“名 字”', speaker_ja: '名 字', nextLabel: 'label ~ “—”',
        voice: './assets/voice A~.m4a', textCtrl: 'cm', textWait: 120 });
    const metadata = Object.freeze({ sourceTrack: track, trackIndex: 3, historyPosition: 7 });
    const before = JSON.stringify(track);
    filter.install(player);
    assert.equal(dialogue.play(track.text, track.textWait, metadata), 'played');
    assert.equal(dialogue.replaceCurrentText(track.text), 'replaced');
    assert.equal(choices.addItem(track.select, track.nextLabel, metadata), 'added');
    assert.equal(choices.updateItemText(3, 7, track.select, metadata), true);
    assert.equal(dialogue.controlSpeaker(track.speaker), 'speaker');
    assert.deepEqual(calls[0].args, ['『等──　A～』', 120, metadata]);
    assert.equal(calls[0].self, dialogue);
    assert.deepEqual(calls[1].args, ['『等──　A～』']);
    assert.deepEqual(calls[2].args, ['『选　B～』', track.nextLabel, metadata]);
    assert.equal(calls[2].self, choices);
    assert.deepEqual(calls[3].args, [3, 7, '『选　B～』', metadata]);
    assert.deepEqual(calls[4].args, [track.speaker]);
    assert.equal(dialogue._speakerObj.text, '『名　字』');
    for (const command of ['off', '', null, undefined]) {
        dialogue.controlSpeaker(command);
        assert.equal(dialogue._speakerObj.visible, false);
        assert.equal(dialogue._speakerObj.text, '');
    }
    assert.equal(JSON.stringify(track), before);
});

test('install is idempotent and never changes an unfiltered editor/player instance', () => {
    const a = stubPlayer(), b = stubPlayer();
    filter.install(a.player);
    const play = a.dialogue.play, add = a.choices.addItem;
    filter.install(a.player);
    assert.equal(a.dialogue.play, play);
    assert.equal(a.choices.addItem, add);
    b.dialogue.play('“ A~——”', 0);
    assert.equal(b.calls[0].args[0], '“ A~——”');
});

function runtime() {
    class Container extends EventEmitter {
        constructor() {
            super(); this.children = [];
            this.anchor = { set() {} }; this.scale = { set() {} }; this.position = { set() {} };
        }
        addChild(...children) { this.children.push(...children); }
        removeChildren() { this.children = []; }
    }
    class Sprite extends Container { constructor(texture) { super(); this.texture = texture; } }
    class Text extends Container { constructor(text) { super(); this.text = text; } }
    const timers = [];
    const context = { PIXI: { utils: { EventEmitter }, Container, Sprite, Text }, USED_FONT: ['test'],
        setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
        clearTimeout() {}, console };
    vm.createContext(context);
    for (const file of ['TextPlayer', 'ScenarioPlayer', 'SelectList'])
        vm.runInContext(read(`scripts/${file}.js`) + `\nthis.${file} = ${file};`, context);
    // Actual production text and choice methods, with rendering primitives
    // stubbed only to make this deterministic and independent of game assets.
    const dialogue = Object.create(context.ScenarioPlayer.prototype);
    dialogue._textObj = { text: '', visible: false };
    dialogue._speakerObj = { text: '', visible: false };
    dialogue._textPlayer = new context.TextPlayer({ text: dialogue._textObj });
    dialogue._hideArrow = () => {};
    dialogue._ensureSpeakerObj = () => {};
    const choices = Object.create(context.SelectList.prototype);
    choices._loader = { resources: Object.fromEntries([1, 2, 3].map(i => [`selectFrame${i}`, { texture: {} }])) };
    choices._itemsContainer = new Container(); choices._items = []; choices._frameIdx = 1;
    return { player: { _scenarioPlayer: dialogue, _selectList: choices }, dialogue, choices, timers };
}

test('production typewriter, delayed dialogue, append, replacement, speaker and choice display are filtered', () => {
    const { player, dialogue, choices, timers } = runtime();
    filter.install(player);
    dialogue.play('“等—— A~”', 120);
    assert.equal(timers[0].delay, 120);
    assert.equal(dialogue._textObj.text, '');
    timers[0].callback(); dialogue.endText();
    assert.equal(dialogue._textObj.text, '『等──　A～』');
    dialogue._textPlayer.addLineBreak();
    dialogue.play(' “第二句”'); dialogue.endText();
    assert.equal(dialogue._textObj.text, '『等──　A～』\n　『第二句』');
    dialogue.replaceCurrentText('“修改 ~”');
    assert.equal(dialogue._textObj.text, '『等──　A～』\n『修改　～』');
    dialogue.controlSpeaker('名 字');
    assert.equal(dialogue._speakerObj.text, '名　字');
    dialogue.controlSpeaker('off');
    assert.equal(dialogue._speakerObj.visible, false);
    const metadata = Object.freeze({ trackIndex: 4, historyPosition: 9 });
    choices.addItem('“去 A~”', 'label ~', metadata);
    const item = choices._items[0];
    assert.equal(item._textObj.text, '『去　A～』');
    assert.equal(item._metadata, metadata);
    assert.equal(choices.updateItemText(4, 9, '“去 B——”'), true);
    assert.equal(item._textObj.text, '『去　B──』');
    assert.equal(item._ssvChoiceText, '『去　B──』');
});

test('worker loads and preflights the filter before page code, only in the export instance', () => {
    const worker = read('experiments/offline-export/run.cjs');
    const page = read('experiments/offline-export/page.js');
    assert.match(worker, /'\.\/experiments\/offline-export\/text-filter\.js'/);
    assert.ok(worker.indexOf('src="/experiments/offline-export/text-filter.js"')
        < worker.indexOf('src="/experiments/offline-export/page.js"'));
    assert.match(page, /proof\.player = new AdvPlayer\(proof\.app, \{\}\);\s+OfflineTextFilter\.install\(proof\.player\);/);
    assert.match(page, /textFilter: OfflineTextFilter\.version/);
    for (const file of ['index.html', 'app.html'])
        assert.doesNotMatch(read(file), /src="[^"\n]*text-filter\.js/);
});
