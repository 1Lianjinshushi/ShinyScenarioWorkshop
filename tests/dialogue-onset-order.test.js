'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { ExportClock } = require('../experiments/offline-export/clock.js');

function harness() {
    const clock = new ExportClock(), timers = [], sounds = [], schedule = [], State = {
        FREE: 'FREE', PLAYING: 'PLAYING', WAITING: 'WAITING', LOCKED: 'LOCKED',
    };
    const context = { console, PIXI: { utils: { EventEmitter } }, State,
        SpeedMode: { MANUAL: 1, AUTO: 2 }, WaitType: { TIME: 'time', EFFECT: 'effect' },
        PRODUCER_BUBBLE_KEY: 'bubble',
        TextCtrl: { p: { lock: true, beforePlay: 'clear' }, n: { lock: false, beforePlay: 'none' },
            r: { lock: false, beforePlay: 'addLine' }, cm: { lock: false, beforePlay: 'clear' } },
        setTimeout(fn, ms) { timers.push(fn); return clock.setTimeout(fn, ms); },
        clearTimeout: clock.clearTimeout.bind(clock),
    };
    vm.createContext(context);
    for (const name of ['TextPlayer', 'ScenarioPlayer', 'AdvPlayer']) vm.runInContext(
        fs.readFileSync(path.join(__dirname, '../scripts', name + '.js'), 'utf8') + `\nthis.${name} = ${name};`, context);
    const dialogue = Object.create(context.ScenarioPlayer.prototype);
    Object.assign(dialogue, {
        _textObj: { text: '', visible: false, style: {} }, _speakerObj: { text: '', visible: false },
        _frameObj: { visible: false }, _textControl: null, _pendingPlayTimer: null, _pendingPlay: null,
        _ensureSpeakerObj() {}, _hideArrow() {}, _showArrow() {}, hideIndicators() {},
        controlVoicePlayingAnimation() {}, _updateVoicePlayingAnimation() {}, _updateArrowAnimation() {},
        _switchFrame() { this._frameObj.visible = true; this._textObj.visible = true; },
    });
    dialogue._textPlayer = new context.TextPlayer({ text: dialogue._textObj });
    dialogue._textPlayer.on('end', () => dialogue._onTextEnd());
    const player = Object.create(context.AdvPlayer.prototype);
    Object.assign(player, { _scenarioPlayer: dialogue, _playHistory: [], _mode: 1, _effectSpeed: 1,
        _state: State.FREE, _selectList: { active: false }, _currentVoice: null, _waitTime: 800,
        _trackManager: { currentIndex: 0, currentTrack: null },
        _soundController: {
            disabled: false, stops: 0,
            control(type, key, fade, loop) {
                if (this.disabled) return null;
                const voice = new EventEmitter(); voice.duration = 1;
                sounds.push({ type, key, loop, at: clock.ms, text: dialogue._textObj.text,
                    frameVisible: dialogue._frameObj.visible, textVisible: dialogue._textObj.visible,
                    speaker: dialogue._speakerObj.text, voice }); return voice;
            },
            removeVoice() { this.stops++; }, removeSe() {},
        },
        _scenarioLogLayer: { stackTrack() {} }, _handleCommand() { return false; },
        _characterStage: { control() { return Promise.resolve(); } },
        _schedule: { register(fn, delay) { schedule.push({ fn, delay }); } },
        _addDeferredTask() {}, _forward() { this.forwards = (this.forwards || 0) + 1; },
    });
    dialogue.on('play', visit => player._onPlayText(visit));
    dialogue.on('endText', (ctrl, visit) => player._onEndText(ctrl, visit));
    const play = track => { player._trackManager.currentTrack = track; player._playTrack(track); };
    return { clock, timers, sounds, schedule, player, dialogue, play };
}

for (const [speaker, voice, key] of [['圆香', 'voice001', 'voice001'], ['制作人', undefined, 'bubble']]) {
    test(`${speaker}: name, frame and first glyph are ready when sound starts, without a time offset`, () => {
        const h = harness(); h.play({ speaker, voice, text: '你好', textFrame: 'frame001' });
        assert.equal(h.sounds.length, 1); const s = h.sounds[0];
        assert.deepEqual([s.at, s.key, s.text, s.speaker, s.frameVisible], [0, key, '你', speaker, true]);
        assert.equal(h.player._state, 'PLAYING'); assert.equal(h.player.forwards, undefined);
    });
}

test('single-character nonlocking text cannot end/re-enter before its frame and voice are configured', () => {
    const h = harness(); h.play({ speaker: '制作人', text: '啊', textCtrl: 'n', textFrame: 'frame' });
    assert.equal(h.player.forwards, undefined); assert.equal(h.sounds[0].text, '啊');
    h.dialogue.update(1);
    assert.equal(h.player.forwards, 1); assert.equal(h.player._soundController.stops, 1);
    h.dialogue.update(1); assert.equal(h.player.forwards, 1);
});

test('authored textWait holds the track and starts producer bubble only when text appears', () => {
    const h = harness(); h.play({ speaker: '制作人', text: '你好', textFrame: 'frame', textWait: 250 });
    assert.equal(h.sounds.length, 0); assert.equal(h.dialogue.playing, true);
    assert.equal(h.player._state, 'PLAYING'); assert.equal(h.player.forwards, undefined);
    h.clock.advanceTo(249); assert.equal(h.sounds.length, 0);
    h.clock.advanceTo(250); assert.equal(h.sounds[0].at, 250); assert.equal(h.sounds[0].text, '你');
    h.dialogue.update(6); assert.equal(h.player._soundController.stops, 1);
});

test('clicking all text during its delay starts then stops the bubble once, never again from a stale timer', () => {
    const h = harness(); h.play({ speaker: '制作人', text: '你好', textWait: 250 });
    h.dialogue.endText();
    assert.equal(h.sounds.length, 1); assert.equal(h.player._soundController.stops, 1);
    assert.equal(h.dialogue._textObj.text, '你好');
    h.clock.advanceTo(500); h.timers[0]();
    assert.equal(h.sounds.length, 1); assert.equal(h.dialogue.playing, false);
});

test('reset or a new track cancels the old delayed text and bubble even if its callback was queued', () => {
    for (const mode of ['reset', 'new-track']) {
        const h = harness(); h.play({ speaker: '制作人', text: '旧句', textWait: 250 });
        if (mode === 'reset') h.dialogue.reset(); else h.play({ speaker: '圆香', text: '新句' });
        h.clock.advanceTo(500); h.timers[0]();
        assert.equal(h.sounds.length, 0, mode);
        assert.equal(h.dialogue._textObj.text, mode === 'reset' ? '' : '新', mode);
    }
});

test('pending text and bubble cannot start while paused/log is open; resume starts them once', () => {
    const h = harness(); h.play({ speaker: '制作人', text: '暂停测试', textWait: 250 });
    h.player.pause(); h.clock.advanceTo(500);
    assert.equal(h.sounds.length, 0); assert.equal(h.dialogue._textObj.text, '');
    assert.equal(h.dialogue.playing, true);
    h.player.resume();
    assert.equal(h.sounds.length, 1); assert.equal(h.sounds[0].at, 500);
    assert.equal(h.sounds[0].text, '暂');
    h.player.resume(); assert.equal(h.sounds.length, 1);
});

test('reset during a paused delay prevents a ghost start after resume', () => {
    const h = harness(); h.play({ speaker: '制作人', text: '旧句', textWait: 250 });
    h.player.pause(); h.clock.advanceTo(500); h.dialogue.reset(); h.player.resume(); h.timers[0]();
    assert.equal(h.sounds.length, 0); assert.equal(h.dialogue._textObj.text, '');
});

test('voice-only cues, recorded voice textWait, voiceKeep and explicit lip duration keep existing semantics', () => {
    const a = harness(); a.play({ voice: 'voice-only' }); assert.equal(a.sounds[0].at, 0);
    const b = harness(); b.play({ voice: 'voice-delay-text', text: '延迟', textWait: 500 });
    assert.equal(b.sounds[0].at, 0); assert.equal(b.sounds[0].text, '');
    const c = harness(), retained = new EventEmitter(); c.player._currentVoice = retained;
    c.play({ speaker: '圆香', text: '续句', voiceKeep: true });
    assert.equal(c.player._currentVoice, retained); assert.equal(c.sounds.length, 0);
    const d = harness(); d.play({ voice: 'voice', text: '测试', lipAnimDuration: 2 });
    assert.equal(d.sounds.length, 0);
});

test('speaker-only producer tracks and disabled FAST audio cannot start a stray bubble', () => {
    const h = harness(); h.play({ speaker: '制作人' }); assert.equal(h.sounds.length, 0);
    h.player._soundController.disabled = true;
    h.play({ speaker: '制作人', text: '你好', textWait: 250 }); h.clock.advanceTo(250);
    assert.equal(h.sounds.length, 0);
});

test('explicit frame off/on is respected both immediately and after delayed text starts', () => {
    for (const frame of ['off', 'on', 'frame001']) for (const delay of [0, 250]) {
        const h = harness(); h.play({ speaker: '制作人', text: '测试', textFrame: frame, textWait: delay });
        h.clock.advanceTo(250);
        assert.equal(h.dialogue._textObj.visible, frame !== 'off', `${frame}/${delay}`);
        assert.equal(h.sounds[0].textVisible, frame !== 'off', `${frame}/${delay}`);
    }
});

test('authored autoWait and waitType locks remain registered on a delayed line', () => {
    const h = harness(); h.player._mode = 2;
    h.play({ speaker: '制作人', text: '测试', textWait: 250, autoWaitTime: 1000, waitType: 'time', waitTime: 600 });
    assert.equal(h.player._state, 'LOCKED'); assert.equal(h.player.forwards, undefined);
    assert.equal(h.schedule.length, 2);
    assert.deepEqual(h.schedule.map(s => s.delay), [1800, 600]);
});

test('delayed timed page keeps its lock and reads the whole translation even when its deadline fires first',()=>{
    const h=harness(); h.player._mode=2;
    const text='……圣诞礼物\r\n有什么想要的吗…………？';
    h.play({speaker:'制作人',text,textWait:1500,autoWaitTime:200});
    h.clock.advanceTo(1000);h.schedule[0].fn();
    assert.equal(h.player.forwards,undefined);
    h.clock.advanceTo(1500);assert.equal(h.player._state,'LOCKED');
    h.dialogue.update(45);
    assert.equal(h.dialogue._textObj.text,'……圣诞礼物\n有');
    assert.equal(h.player.forwards,undefined);
    h.dialogue.update(100);
    assert.equal(h.dialogue._textObj.text,text.replace('\r',''));
    assert.equal(h.player.forwards,undefined);
    assert.equal(h.schedule[1].delay,800);
    h.schedule[1].fn();assert.equal(h.player.forwards,1);
});
test('a stale inline end cannot stop the new producer bubble or advance the replacement',()=>{
    const h=harness();h.play({speaker:'羽那',text:'旧句',textCtrl:'n'});
    const old=h.player._trackVisit;
    h.play({speaker:'制作人',text:'本次'});h.dialogue.emit('endText',{lock:false},old);
    assert.equal(h.player.forwards,undefined);assert.equal(h.player._state,'PLAYING');
    assert.equal(h.player._currentVoiceIsLooping,true);
});
test('manual arrow returns exactly once when the main voice callback runs before the indicator callback',()=>{
    const h=harness(), d=h.dialogue;
    delete d.controlVoicePlayingAnimation;
    let arrows=0;
    d._showArrow=()=>{arrows++;};d._playVoicePlayingAnimation=()=>{};d._isNeedTextSE=()=>false;
    h.play({text:'好',speaker:'羽那',voice:'voice001'});d.update(1);arrows=0;
    const v=h.sounds[0].voice;
    v.emit('end');v.emit('ended');assert.equal(arrows,1);
});
