'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root,'scripts/WorkshopFeedbackCapture.js'), 'utf8');
function fixture() {
    const items = new Map(), tabs = [];
    let now = Date.UTC(2026,10,23,5,42);
    class Clock extends Date { static now() { return now; } }
    function tab({host='127.0.0.1', enabled=true, pathname='app.html', fetch=async () => ({status:200})}={}) {
        const handlers = new Map();
        const c = { URL, Event, Date:Clock, crypto:webcrypto, location:new URL('http://' + host + ':8222/' + pathname), fetch,
            setTimeout() { return 1; }, clearTimeout() {}, addEventListener(type, f) { handlers.set(type, f); },
            dispatchEvent(e) {handlers.get(e.type)?.(e);},
            localStorage:{
                getItem(k) {return items.get(k) ?? null;},
                setItem(k,v) {items.set(k,v); for(const t of tabs) if(t!==c) t.dispatchEvent({type:'storage',key:k});},
                removeItem(k) {if(items.delete(k)) for(const t of tabs) if(t!==c) t.dispatchEvent({type:'storage',key:k});},
            },
        };
        if(enabled)c.SSV_SHARE_FEEDBACK={version:'20261123-r23'};
        c.window = c; tabs.push(c); vm.runInNewContext(source,c); return c;
    }
    return {tab, items, advance(ms){now+=ms;}, stamp:() => new Date(now).toISOString()};
}
test('requires share marker and loopback, disabled by default; startup does not write storage', () => {
    const f=fixture();
    assert.equal(f.tab({enabled:false}).SSVFeedbackCapture,undefined);
    assert.equal(f.tab({host:'public.example'}).SSVFeedbackCapture,undefined);
    const c=f.tab(); c.SSVFeedbackCapture.record('translation','SSV-TR-IMPORT','csv');
    assert.equal(c.SSVFeedbackCapture.snapshot().active,false); assert.equal(f.items.size,0);
});
test('independent pages cooperate; fixed typed slots cannot inject text; stop, expiry and clear work', () => {
    const f=fixture(), a=f.tab().SSVFeedbackCapture, b=f.tab({pathname:'index.html'}).SSVFeedbackCapture;
    a.start(); assert(b.snapshot().active);
    b.record('translation','SSV-TR-SAVE','save'); b.record('translation','SECRET','save');
    a.record('text-pack','SSV-TXT-ZIP','zip'); a.record('translation','SSV-TR-SAVE','save');
    assert.equal(a.snapshot().events.length,2); assert(!JSON.stringify([...f.items]).includes('SECRET'));
    a.stop(); b.record('player','SSV-PLAY-LOAD','index'); assert.equal(b.snapshot().events.length,2);
    b.start(); assert.equal(a.snapshot().events.length,0); f.advance(15*60000);
    a.record('text-pack','SSV-TXT-ZIP','zip'); assert.equal(a.snapshot().active,false);
    b.start(); b.record('text-pack','SSV-TXT-ZIP','zip'); f.advance(24*3600000);
    assert.equal(a.snapshot().events.length,0); assert.equal(f.items.size,0);
    b.start(); b.clear(); assert.equal(f.items.size,0);
});
test('only whitelisted failing loopback route, numeric HTTP or transport status; fetch never reads headers/body', async () => {
    const f=fixture(), secret='SECRET-user@example.com', resp = {status:503,
        get headers() { throw Error('must not read headers'); }, get json(){throw Error('must not read body');}};
    let late, waiting=false, throwing=false, total=0;
    const c=f.tab({fetch() {total++;
        if(waiting)return new Promise(r=>{late=r;});
        if(throwing)return Promise.reject(Error(secret)); return Promise.resolve(resp);
    }}), api=c.SSVFeedbackCapture;
    const endpoint='./api/export-scenario-group?token='+secret;
    await c.fetch(endpoint); api.start();
    assert.equal(await c.fetch('https://external.example/api/export-scenario-group?'+secret),resp);
    await c.fetch('./api/'+secret);
    assert.equal(api.snapshot().events.length,0);
    assert.equal(await c.fetch(endpoint,{body:secret}),resp);
    let e=api.snapshot().events[0]; assert.equal(e.status,503); assert.equal(e.area,'text-pack');
    throwing=true;
    await assert.rejects(c.fetch('./api/save-translation'),new RegExp(secret));
    const before=api.snapshot().events.length;
    waiting=true; const p=c.fetch('./api/offline-export/jobs'); api.stop(); api.start(); late(resp); await p;
    assert.equal(api.snapshot().events.length,0,'old in-flight request is not from the new session');
    assert.equal(before,2); assert.equal(total,6);
    assert(!JSON.stringify([...f.items]).includes(secret));
});
test('200 queue poll: ignore history and manual pause, retain real failure stage and validated process exit code only', () => {
    const f=fixture(), c=f.tab().SSVFeedbackCapture; const old=f.stamp(); f.advance(10000); c.start();
    const secret='PRIVATE-CARD-AND-JOB';
    c.observeJob({state:'failed',updatedAt:old,error:secret});
    c.observeJob({state:'failed',updatedAt:'invalid'});
    c.observeJob({state:'paused',updatedAt:f.stamp(),pause:{code:'MANUAL_PAUSE'}});
    assert.equal(c.snapshot().events.length,0);
    c.observeJob({id:secret,state:'interrupted',updatedAt:f.stamp(),error:secret,workerExit:{lastPhase:'audio-decode', exitCode:3221225477, sessionId:secret}});
    c.observeJob({state:'failed',updatedAt:f.stamp(),workerExit:{exitCode:-9},progress:{stage:'mux',text:secret}});
    c.observeJob({state:'failed',updatedAt:f.stamp(),workerExit:{exitCode:4294967296, lastPhase:secret}});
    c.observeJob({state:'failed',updatedAt:f.stamp(),workerExit:{exitCode:'400', lastPhase:'verify'}});
    c.observeJob({state:'paused',updatedAt:f.stamp(),pause:{code:'RESOURCE_TIMEOUT',details:{path:secret}}});
    c.observeJob({state:'paused',updatedAt:f.stamp(),pause:{code:'MEMORY_BUDGET_PAUSE',reason:secret}});
    const e=c.snapshot().events;
    assert.equal(e.find(x=>x.stage==='audio-decode').exitCode,3221225477);
    assert.equal(e.find(x=>x.stage==='mux').exitCode,-9);
    assert(!('exitCode' in e.find(x=>x.stage==='verify')));
    assert(!('exitCode' in e.find(x=>x.stage==='job' && x.code==='SSV-EXP-FAILED')));
    assert(e.some(x=>x.code==='SSV-EXP-TIMEOUT')); assert(e.some(x=>x.code==='SSV-EXP-MEMORY'));
    assert(!JSON.stringify([...f.items]).includes(secret)); assert(!JSON.stringify(e).includes(secret));
});
