'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { ExportClock } = require('../experiments/offline-export/clock.js');

function fixture() {
    const clock = new ExportClock();
    const context = vm.createContext({console, PIXI:{utils:{EventEmitter}},
        State:{FREE:'FREE', LOCKED:'LOCKED', PLAYING:'PLAYING', WAITING:'WAITING'},
        SpeedMode:{AUTO:'AUTO', MANUAL:'MANUAL'}, WaitType:{TIME:'time', EFFECT:'effect'}, PRODUCER_BUBBLE_KEY:'bubble',
        setTimeout:clock.setTimeout.bind(clock), clearTimeout:clock.clearTimeout.bind(clock)});
    for (const name of ['Schedule','AdvPlayer']) vm.runInContext(
        fs.readFileSync(path.join(__dirname,'../scripts',name+'.js'),'utf8')+'\nthis.'+name+' = '+name,context);
    const p = Object.create(context.AdvPlayer.prototype), sound = new EventEmitter(), advances=[];
    sound.duration = .4826041666666664;
    const row={text:'？',speaker:'羽那',voice:'actual-short-question'}, next={text:'……圣诞礼物\n有什么想要的吗…………？',speaker:'制作人'};
    Object.assign(p,{
        _mode:'AUTO',_effectSpeed:1,_playHistory:[],_waitTime:800,_deferredTasks:[],_isFast4Mode:false,
        _schedule:new context.Schedule(),_selectList:{active:false},_characterStage:{stopLipAnimations(){}},
        _trackManager:{currentIndex:2,currentTrack:row,forward(){advances.push(clock.ms);
            this.currentIndex++;return this.currentTrack=next;}},
        _scenarioPlayer:{play(){ p._changeToPlaying(); },applyTextControl(){},setTextControl(){},controlSpeaker(){},
            controlVoicePlayingAnimation(){},hideIndicators(){}},
        _scenarioLogLayer:{stackTrack(){}},_soundController:{removeVoice(){},removeSe(){},control(){return sound;}}
    });
    function enter(track=row){p._trackManager.currentTrack=track;p._playTrack(track);}
    const tick=f=>{clock.advanceTo(f*1000/60);p._schedule.update(1);p._runDeferredTasks();};
    function run(lo,hi){for(let f=lo;f<=hi;f++)tick(f);}
    return {p,sound,advances,row,clock,enter,run};
}
test('490290054: question voice end and watchdog cannot both cut the following producer line',()=>{
    const {p,sound,clock,advances,enter,run}=fixture();
    clock.advanceTo(2400);enter();p._changeToWaiting();
    const stray=p._voiceEndListener.fn;
    p._changeToWaiting();assert.equal(sound.listenerCount('end'),2); // normal lip animation plus one AUTO listener
    clock.setTimeout(()=>sound.emit('end'),sound.duration*1000);
    run(145,220);assert.equal(advances.length,0);
    assert.equal(p._voiceEndListener,null);stray();run(221,320);
    assert.deepEqual(advances,[221*1000/60]);assert.equal(p._state,'PLAYING');
});
test('missing audio end: watchdog still advances exactly once, even if a late end arrives',()=>{
    const {p,sound,clock,advances,enter,run}=fixture();enter();p._changeToWaiting();
    const late=p._voiceEndListener.fn;run(1,80);assert.equal(advances.length,0);
    sound.emit('end');late();run(81,220);assert.equal(advances.length,1);
    assert.ok(advances[0]>=2000 && advances[0]<2150);assert.ok(clock.ms>advances[0]);
});
test('a new visit of the very same row and same sound rejects an already queued page and old timer',()=>{
    const {p,sound,row,advances,enter,run}=fixture();enter();p._changeToWaiting();
    const stale=p._voiceEndListener.fn;sound.emit('end');assert.ok(p._schedule.hasEvents);
    enter(row);p._changeToWaiting();const current=p._voiceEndListener;
    stale();assert.equal(p._voiceEndListener,current);
    run(1,65);assert.deepEqual(advances,[]);sound.emit('end');run(66,180);assert.equal(advances.length,1);
});
test('manual, fast auto, and authored autoWait keep their distinct timing',()=>{
    const a=fixture();a.p._mode='MANUAL';a.enter();a.p._changeToWaiting();a.run(1,120);
    assert.deepEqual(a.advances,[]);a.p._onTap();assert.equal(a.advances.length,1);
    const b=fixture();b.p._isFast4Mode=true;b.enter();b.p._changeToWaiting();b.run(1,60);
    assert.equal(b.advances.length,1);
    const c=fixture();c.enter({...c.row,autoWaitTime:1100});c.run(1,110);assert.equal(c.advances.length,0);
    c.run(111,120);assert.equal(c.advances.length,1);assert.ok(c.advances[0]>=1900-1e-6);
});
test('a completed effect or time wait cannot asynchronously unlock the next visit',()=>{
    const {p,row,advances,enter}=fixture();enter();const old=p._trackVisit;
    p._handleWaitEnd(old);enter(row);p._handleWaitEnd(old);p._runDeferredTasks();
    assert.deepEqual(advances,[]);assert.equal(p._state,'PLAYING');
});
test('an open choice is not bypassed by the waiting row and its ticket cannot bleed through selection',()=>{
    const h=fixture();h.enter();h.p._changeToWaiting();h.sound.emit('end');
    h.p._selectList.active=true;h.run(1,60);assert.equal(h.advances.length,0);
    h.p._selectList.active=false;h.p._forward();h.run(61,160);assert.equal(h.advances.length,1);
});
test('the end of a story retires both sound and outstanding scheduling authority',()=>{
    const h=fixture();h.enter();h.p._changeToWaiting();
    const stale=h.p._voiceEndListener.fn;h.sound.emit('end');
    let ends=0;h.p._trackManager.forward=()=>null;h.p.on('end',()=>ends++);
    h.p._forward();stale();h.run(1,160);
    assert.equal(ends,1);assert.equal(h.p._state,'LOCKED');
});
test('voice ending before the final glyph does not wait for a second end or a stale watchdog',()=>{
    for (const event of ['end','ended']) {
        const h=fixture(); h.enter();h.sound.emit(event);
        h.p._changeToWaiting();h.run(1,50);assert.equal(h.advances.length,1);
        h.run(51,220);assert.equal(h.advances.length,1);
    }
});
test('paused time cannot expire a playing voice and an old instance handler cannot retire its replacement',()=>{
    const h=fixture();h.enter();const old=h.p._currentVoiceEndHandler.fn;
    h.enter({...h.row,voiceKeep:true});h.p._changeToWaiting();
    const current=h.p._currentVoiceEndHandler;
    old();assert.equal(h.p._currentVoiceEndHandler,current);assert.equal(h.p._currentVoiceKeepActive,true);
    h.p.pause();h.clock.advanceTo(50000);h.p.resume();h.run(3001,3050);
    assert.equal(h.advances.length,0);h.sound.emit('ended');h.run(3051,3100);
    assert.equal(h.advances.length,1);assert.equal(h.p._voiceEndListener,null);
    // The producer bubble uses the same fixture emitter. Only its own
    // lifetime listener may remain; a late end cannot remove it.
    const bubble=h.p._currentVoiceEndHandler;current.fn();
    assert.ok(h.p._currentVoiceIsLooping);assert.equal(h.p._currentVoiceEndHandler,bubble);
    assert.equal(h.sound.listenerCount('end'),1);
});
test('timed translation waits for the final glyph plus normal dwell, not a second full deadline',()=>{
    for(const endFrame of [10,100,140]){
        const h=fixture();h.enter({...h.row,autoWaitTime:1100});
        h.p._scenarioPlayer.playing=true;h.run(1,endFrame);
        assert.equal(h.advances.length,0);
        h.p._scenarioPlayer.playing=false;
        const old=h.p._trackVisit;
        h.p._onEndText({lock:true},old);
        h.p._onEndText({lock:true},old);
        const first=Math.max(114,endFrame+48);
        h.run(endFrame+1,first-1);assert.equal(h.advances.length,0);
        h.run(first,first+2);assert.equal(h.advances.length,1);
        h.p._onEndText({lock:false},old);h.run(first+3,320);
        assert.equal(h.advances.length,1);
    }
});
test('AUTO off and duplicate mode requests cannot act like taps or inherit the previous schedule',()=>{
    const h=fixture();h.enter();h.p._bgLayer={};h.p._isFast4Mode=false;
    h.p._changeToWaiting();h.sound.emit('end');h.run(1,45);
    const auto={mode:'AUTO',waitTime:800,effectSpeed:1,speed:100};
    h.p._onControl(auto);h.p._onControl({...auto,mode:'MANUAL',waitTime:180});
    h.run(46,110);assert.deepEqual(h.advances,[]);
    h.p._onControl(auto);h.run(111,150);assert.deepEqual(h.advances,[]);
    h.p._onControl(auto);h.run(151,162);assert.equal(h.advances.length,1);
});
test('instant waits do not consume timers registered by an advancing callback',()=>{
    const h=fixture(), events=[];
    h.p._schedule.register(()=>{events.push('first');h.p._schedule.register(()=>events.push('second'),800);},1500);
    h.p._schedule.completeAll();assert.deepEqual(events,['first']);
    h.run(1,50);assert.deepEqual(events,['first','second']);
});
test('leaving AUTO cancels timed pages while typing, during dwell, and after the deadline',()=>{
    for(const phase of ['typing','dwell','overdue']){
        const h=fixture();h.p._bgLayer={};
        h.enter({...h.row,autoWaitTime:300});
        h.p._scenarioPlayer.playing=true;
        h.run(1,phase==='overdue'?90:30);
        const finish=()=>{
            h.p._scenarioPlayer.playing=false;
            h.p._onEndText({lock:true},h.p._trackVisit);
        };
        if(phase!=='typing')finish();
        h.p._onControl({mode:'MANUAL',speed:100,effectSpeed:1,waitTime:180});
        if(phase==='typing')finish();
        h.run(91,280);assert.equal(h.advances.length,0,phase);
        assert.equal(h.p._state,'WAITING');h.p._onTap();assert.equal(h.advances.length,1);
    }
});
test('movie cleanup runs before the next row and is ignored after a jump',async()=>{
    for(const jump of [false,true]){
        const h=fixture(),log=[];h.enter();
        h.p._interactionLayer={};h.p._mainController={stageObj:{}};
        h.p._movieLayer={control:async()=>{},reset(){log.push('clear');}};
        h.p._forward=()=>log.push('next');h.p._controlMovie('first');
        await new Promise(resolve=>setImmediate(resolve));
        if(jump)h.enter();
        h.p._runDeferredTasks();assert.deepEqual(log,jump?[]:['clear','next']);
    }
});
test('resetting a choice while its confirmation resolves cannot select or clear the new menu',async()=>{
    const context=vm.createContext({PIXI:{utils:{EventEmitter}},TweenMax:{to(){}}});
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../scripts/SelectList.js'),'utf8')+'\nthis.List=SelectList',context);
    const list=Object.create(context.List.prototype),first={},second={},selections=[],resolves=[];
    Object.assign(list,{_active:true,_items:[first],_itemsContainer:{removeChildren(){}},
        _container:{},_floatTweens:[],_animateSelected:()=>new Promise(resolve=>resolves.push(resolve))});
    list.on('select',e=>selections.push(e.text));
    list._onSelectItem(first,'old','old');list.reset();
    list._items=[second];list._active=true;
    list._onSelectItem(first,'old','old');list._onSelectItem(second,'new','new');
    resolves[0]();await new Promise(r=>setImmediate(r));
    assert.ok(list.active);assert.equal(list._items[0],second);assert.deepEqual(selections,[]);
    resolves[1]();await new Promise(r=>setImmediate(r));
    assert.deepEqual(selections,['new']);
});
