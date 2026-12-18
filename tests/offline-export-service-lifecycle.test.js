'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const {once} = require('node:events');
const modulePath = require.resolve('../experiments/offline-export/service-diagnostics.cjs');
const {supervise, describe, newSession, idleGuard} = require(modulePath);
const {findService, request} = require('../experiments/offline-export/bridge.cjs');
const wait = ms => new Promise(r => setTimeout(r,ms));
async function withFixture(run) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'ssv-svc-lifecycle-'));
    try { await run(root); } finally { fs.rmSync(root, {recursive:true, force:true}); }
}
function fixtureChild(root, id, action) {
    const js = "const d=require(" + JSON.stringify(modulePath) + ").startDiagnostics(process.cwd(),process.env.SSV_EXPORT_SERVICE_SESSION,{getQueue:()=>({jobs:[{id:'a'.repeat(32),eventId:'301602902',state:'running',stage:'preflight',progress:{preflightPhase:'audio-decode',unrelated:'DO_NOT_WRITE'}}]})});d.listening();" + action;
    const child = supervise(root,id,{args:['-e',js]});
    return {child, closed:once(child,'close')};
}
test('fatal JS exceptions and promise rejection retain session-attributed filtered cause; never continue a fatal process', () => withFixture(async root => {
    for (const rejection of [false,true]) {
        const id = newSession(), {closed} = fixtureChild(root, id, "const err=new Error('DO_NOT_WRITE:raw token');err.code='EBUSY';"
            + (rejection ? "Promise.reject(err);" : "throw err;"));
        const [code] = await closed;
        assert.notEqual(code,0);
        const result = describe(root,id); assert.equal(result.kind, rejection ? 'rejection' : 'exception');
        assert.equal(result.exitCode,code); assert.match(result.summary,/EBUSY/);
        const dir = path.join(root,'exports/diagnostics/offline-service');
        const bytes = fs.readdirSync(dir).map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('');
        assert.doesNotMatch(bytes,/DO_NOT_WRITE/); assert.match(bytes,/301602902/);
    }
    assert.equal(describe(root,newSession()), null);
}));
test('forced child exit is identified only to the extent actually observed (no invented OOM)', () => withFixture(async root => {
    const id = newSession(), {child,closed} = fixtureChild(root,id,"setInterval(()=>{},1000);");
    try {
        const end = Date.now()+6000;
        while (!describe(root,id) && Date.now()<end) await wait(25);
        const orphan = describe(root,id); assert.equal(orphan.kind,'unclean');
        assert.equal(child.kill('SIGKILL'),true); await closed;
        const result = describe(root,id);
        assert.equal(result.kind,'observed-exit');
        assert.ok(Number.isInteger(result.exitCode) || result.signal === 'SIGKILL');
        assert.doesNotMatch(result.summary,/内存耗尽/);
    } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await closed; } }
}));
test('idle/exit codes distinguish orderly shutdown; synthetic native fatal marker is classified without retaining stderr', () => withFixture(async root => {
    const idle = newSession(); await fixtureChild(root,idle,"d.idle();").closed;
    assert.equal(describe(root,idle).kind,'idle');
    const fatal = newSession();
    await fixtureChild(root,fatal,"console.error('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory DO_NOT_WRITE');process.exitCode=42;").closed;
    const result = describe(root,fatal);
    assert.equal(result.kind,'js-oom'); assert.equal(result.exitCode,42);
    assert.doesNotMatch(fs.readFileSync(path.join(root,'exports/diagnostics/offline-service',fatal+'.observed.json'),'utf8'),/DO_NOT_WRITE/);
}));
test('a slow healthy service receives exactly one request, without a probe or service spawn', async () => {
    let received=0, launched=0;
    const server = http.createServer((req,res) => { received++; setTimeout(()=>res.end(JSON.stringify({jobs:[]})),750); });
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    try {
        const settings={pid:process.pid,port:server.address().port,token:'1'.repeat(64)};
        const got = await findService({readEndpoint:()=>settings, readLock:()=>({pid:process.pid}),launch:()=>{launched++;}});
        assert.deepEqual(await request(got,'GET','/jobs',undefined,1800),{jobs:[]});
        assert.equal(received,1); assert.equal(launched,0);
    } finally { server.closeAllConnections(); await new Promise(r=>server.close(r)); }
});
test('starting/live owner with no published endpoint is never replaced; truly dead owner can be launched once', async () => {
    let launched=0, settings=null;
    const configured={pid:process.pid,port:43127,token:'2'.repeat(64)};
    await assert.rejects(findService({readEndpoint:()=>null,readLock:()=>({pid:process.pid}),
        launch:()=>launched++,deadlineMs:30,pollMs:2}), /未重启/);
    assert.equal(launched,0);
    const out=await findService({readEndpoint:()=>settings,readLock:()=>null,
        launch:()=>{ launched++; settings=configured; },deadlineMs:150,pollMs:4});
    assert.deepEqual(out,configured); assert.equal(launched,1);
});
test('idle shutdown cannot cut across an in-flight request/active worker or accept a late start while draining', () => {
    let clock=0; const guard=idleGuard({now:()=>clock,timeoutMs:30});
    const finish=guard.enter(); clock=800; assert.equal(guard.startClosing(false),false);
    finish(); clock=815; assert.equal(guard.startClosing(false),false);
    clock=900; assert.equal(guard.startClosing(true),false); assert.equal(guard.startClosing(false),true);
    assert.equal(guard.enter(),null); assert.equal(guard.startClosing(false),false);
});
