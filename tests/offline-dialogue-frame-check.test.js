'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const fs = require('node:fs'), vm = require('node:vm'), { EventEmitter } = require('node:events');
const filter = require('../experiments/offline-export/text-filter.js');
const src = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
function harness(raw, preview = false) {
    const x = vm.createContext({ window: {}, PIXI: { utils: { EventEmitter } }, OfflineTextFilter: filter,
        exportOffline: true, exportClock: { ms: 0 }, OfflineFlow: { terminalDialogue: () => false } });
    vm.runInContext(src('scripts/TextPlayer.js'), x);
    vm.runInContext(src('experiments/offline-export/page.js'), x);
    const body = { text: '', visible: true, worldVisible: true }, Writer = vm.runInContext('TextPlayer', x);
    const writer = new Writer({ text: body });
    const dialogue = { _textObj: body, _textPlayer: writer, _pendingPlay: null,
        get playing() { return this._pendingPlay !== null || writer.playing; } };
    x.raw = raw; x.preview = preview;
    const proof = x.window.proof, guard = vm.runInContext('new DialogueFrameCheck(raw, preview)', x);
    const manager = { currentIndex: 3 };
    const player = Object.assign(new EventEmitter(), { _trackManager: manager, _selectList: new EventEmitter(),
        _scenarioPlayer: dialogue, _forward() {}, pause() {},
        _playTrack(t) { if (t.text) writer.play(filter.normalize(t.text)); } });
    Object.assign(proof, { player, options: {}, captureStartFrame: 0, frame: 221, dialogueCheck: guard,
        outroIndex: -1, progressNodes: new Set(), events: [] });
    proof.installFlow();
    return { proof, player, guard, body, writer, dialogue, manager };
}
test('490290054: cutting before the second line finishes fails before playing the next track', () => {
    const { proof,player,guard,writer,dialogue,manager } = harness();
    const text='……圣诞礼物\r\n有什么想要的吗…………？';
    player._playTrack({text});writer.update(45);
    guard.rendered(dialogue,268);assert.equal(guard.current.full,null);
    manager.currentIndex++;proof.frame=269;
    assert.throws(()=>player._playTrack({text:'啊哈'}),/DIALOGUE_INCOMPLETE.*下标 3.*3\.683–4\.483.*预期.*切走前实显/);
    assert.equal(guard.report.failure.shown,'……圣诞礼物\n有');
    assert.equal(guard.report.complete.length,0);
    assert.equal(proof.events.length,1);
});
test('normalized dialogue passes once; repeated visit to same index/text needs its own displayed frame', () => {
    const { proof,player,guard,writer,dialogue }=harness();
    const t={text:'“新 句”\r\n~',id:123};player._playTrack(t);writer.update(600);
    for(let f=260; f<272; f++) guard.rendered(dialogue,f);
    proof.frame=280;player._playTrack(t);assert.equal(guard.report.complete.length,1);
    assert.equal(guard.report.complete[0].fullFrame,260);
    assert.throws(()=>proof.complete('scenario-end'),/DIALOGUE_INCOMPLETE/);
});
test('a finished typewriter or the whole script in memory is not proof of the rendered segment', () => {
    for(const why of ['partial','wrong-prefix','hidden','no-render']){
        const {proof,player,guard,body,writer,dialogue}=harness();
        player._playTrack({text:'本句'});writer.update(60);
        if(why==='partial')body.text='本';
        if(why==='wrong-prefix')body.text='别句本句';
        if(why==='hidden')body.worldVisible=false;
        if(why!=='no-render')for(let f=222;f<240;f++)guard.rendered(dialogue,f);
        assert.throws(()=>proof.complete('scenario-end'),/DIALOGUE_INCOMPLETE/,why);
    }
});
test('l control checks only the new segment while preserving prior text and real line breaks', () => {
    const {guard,writer,dialogue}=harness();writer.play('上一行');writer.update(60);writer.addLineBreak();
    guard.enter({text:'下一行',textCtrl:'l'},5,12); writer.play('下一行',false);writer.update(60);
    for(let f=40;f<52;f++) guard.rendered(dialogue,f);
    guard.leave(dialogue,90);assert.equal(guard.report.complete[0].fullFrame,40);
});
test('zero end hold still gives the last page a bounded readable interval', () => {
    const {proof,player,guard,writer,dialogue}=harness();
    proof.options.endHoldSeconds=0;player._playTrack({text:'嗯'});writer.update(1);
    proof.beginEnding('final');
    for(let i=0;i<12;i++) {
        assert.equal(proof.endedAt,null);guard.rendered(dialogue,proof.frame);
        proof.frame++;proof.advanceEnding();
    }
    assert.equal(guard.report.complete.length,1);assert.notEqual(proof.endedAt,null);
});
test('only explicit non-ordinary instructions exempt a text row; ordinary textWait must still display', () => {
    const {guard,dialogue}=harness();
    for(const t of [{textFrame:'off'},{waitType:'time',autoWaitTime:500},{waitType:'effect'},{movie:'x'},
        {gameEventCommunicationMovie:'x'},{select:['s']},{textCtrl:'n'},{textCtrl:'r'},{textCtrl:'cm'}]){
        guard.enter({text:'对白',...t},2,1);guard.leave(dialogue,60);
    }
    assert.equal(guard.report.checked,0);
    guard.enter({text:'对白',textWait:500,autoWaitTime:0},2,61);
    assert.throws(()=>guard.leave(dialogue,75),/DIALOGUE_INCOMPLETE/);
});
test('ordinary timed pages cannot flash, vanish, or reuse an identical stale segment', () => {
    for(const why of ['flash','alpha','worldAlpha','interrupted','stale','same-frame']) {
        const {guard,writer,body,dialogue}=harness();
        writer.play('相同');writer.update(60);
        guard.enter({text:'相同',autoWaitTime:400},2,60,dialogue);
        if (why!=='stale') {writer.play('相同');writer.update(60);}
        for(let i=0;i<20;i++){
            if(why==='alpha'||why==='worldAlpha')body[why]=0;
            if(why==='interrupted')body.visible=i!==10;
            if(why==='flash')body.visible=i===0;
            guard.rendered(dialogue,why==='same-frame'?60:60+i);
        }
        assert.throws(()=>guard.leave(dialogue,80),/DIALOGUE_INCOMPLETE/,why);
    }
});
test('source order catches a whole page not visited, including a missing first or final line',()=>{
    const raw=[{}, {text:'同句'}, {text:'同句',autoWaitTime:800}, {text:'末句'}];
    for (const next of [1,3,null]){
        const {guard,dialogue,writer}=harness(raw);
        guard.enter(raw[1],1,0,dialogue);writer.play('同句');writer.update(60);
        for(let i=0;i<12;i++)guard.rendered(dialogue,i);
        guard.leave(dialogue,12);
        assert.throws(()=>guard.checkOrder(next,12),/DIALOGUE_INCOMPLETE.*下标 2/);
    }
    assert.throws(()=>harness(raw).guard.enter(raw[2],2,12),/DIALOGUE_INCOMPLETE.*下标 1/);
    for(const h of [harness(raw,true),harness([...raw,{select:'x'}]),harness([...raw,{nextLabel:'end'}])]){
        assert.equal(h.guard.report.expectedPages,null);
        h.guard.enter(raw[3],3,1);
        assert.throws(()=>h.guard.leave(h.dialogue,3),/DIALOGUE_INCOMPLETE/);
    }
});
