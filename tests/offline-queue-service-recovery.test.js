'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
const { ExportQueue } = require('../experiments/offline-export/queue.cjs');
const { atomicRecord } = require('../experiments/offline-export/queue-storage.cjs');
const oldSession = '1'.repeat(32), nextSession = '2'.repeat(32);
async function until(check) {
    const till = Date.now() + 2200;
    while (!check() && Date.now() < till) await new Promise(r => setTimeout(r, 12));
    assert.ok(check());
}
function fixture(t, options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssv-durable-'));
    const children = [];
    const base = { serviceSession: oldSession, runtime: () => ({available: true, missing: [], env: {}}),
        fork: (_, [infile]) => {
            const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), connected: true });
            child.finish = () => { fs.writeFileSync(infile.replace(/\.json$/, '.offline.mp4'), 'worker-output-fixture'); child.emit('close', 0, null); };
            children.push(child); return child;
        }, ...options };
    t.after(async () => {
        for (const child of children) { child.stdout.destroy(); child.stderr.destroy(); }
        await new Promise(r => setTimeout(r, 50));
        const target = fs.realpathSync(root);
        assert.equal(fs.realpathSync(os.tmpdir()), path.dirname(target)); assert(path.basename(target).startsWith('ssv-durable-'));
        fs.rmSync(target, {recursive: true, maxRetries: 3, retryDelay: 50});
    });
    const q = new ExportQueue(root, base);
    const submit = n => q.submit(Array.from({length:n}, (_, i)=>({eventId:''+(301602901+i),eventType:'produce_events',
        language:'ja',content:'[{"text":"fixture"}]'}))).ids;
    const restart = opts => new ExportQueue(root, {...base, serviceSession: nextSession, ...opts});
    return {root, q, submit, restart, children, read: id => JSON.parse(fs.readFileSync(path.join(q.location(q.get(id)), 'job.json'))) };
}
const report = n => ({type:'progress', stage:'preflight', preflightPhase:'audio-cache-read', preflightDone:n, preflightTotal:57});
test('brief Windows rename lock does not discard a critical start record', {skip:process.platform!=='win32'}, t => {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ssv-record-')), f=path.join(dir,'job.json');
    const rename=fs.renameSync; let held=true;
    t.mock.method(fs,'renameSync',function(tmp,dest){
        if(held && dest===f){held=false; throw Object.assign(new Error('sharing'),{code:'EPERM'});}
        return rename(tmp,dest);
    });
    try {
        atomicRecord(f,{state:'running'});
        assert.equal(held,false); assert.deepEqual(JSON.parse(fs.readFileSync(f)),{state:'running'});
        assert.deepEqual(fs.readdirSync(dir),['job.json']);
    } finally { if(fs.existsSync(f)) fs.unlinkSync(f); fs.rmdirSync(dir); }
});
test('progress recovers after the short retry series, without a retry storm', () => {
    const {JobStore} = require('../experiments/offline-export/queue-storage.cjs');
    let now=100, blocked=true, writes=0, last;
    const store=new JobStore(()=>'fixture', {retryDelays:[], now:()=>now, reprobeMs:60, write:(_,j)=>{
        writes++; if (blocked) throw Object.assign(new Error('read-only'), {code:'EPERM'}); last=j.progress;
    }});
    const job={id:'mock',progress:0};
    assert.equal(store.save(job,{progress:true}),false);
    blocked=false; now=159; job.progress=23;
    assert.equal(store.save(job,{progress:true}),false); assert.equal(writes,1);
    now=160; assert.equal(store.save(job,{progress:true}),true);
    assert.equal(last,23); assert.equal(job.persistenceWarning,undefined);
});
test('progress write errors never escape IPC and retry the latest value; a sibling completes', async t => {
    let blocked = '', writes = 0;
    const {q, submit, children, read} = fixture(t, { storage: {retryDelays:[40,70,110], write: (f, value) => {
        if (value.id === blocked) { writes++; throw Object.assign(new Error('sharing violation'), {code:'EPERM'}); }
        atomicRecord(f, value);
    }}});
    const [a,b] = submit(2); q.start([a,b], undefined, 'high-speed', 2);
    children[0].emit('message', report(1)); blocked = a;
    for (let i=2; i<=32; i++) children[0].emit('message', report(i));
    assert.equal(writes,1); assert.strictEqual(read(a).progress.preflightDone,1);
    assert.match(q.get(a).persistenceWarning,/EPERM/);
    children[1].finish(); assert.equal(read(b).state,'complete');
    blocked = ''; await until(() => read(a).progress.preflightDone === 32);
    assert.equal(q.get(a).persistenceWarning,undefined); assert.equal(read(a).lastPersistenceIssue.code,'EPERM');
    children[0].finish(); assert.equal(read(a).state,'complete');
});
test('never launch a worker whose start record could not commit; preserve terminal status over pending retry', async t => {
    let rejectStart=''; const { q, submit, children, read } = fixture(t,{storage:{retryDelays:[40],write(f,job){
        if (job.id===rejectStart && job.state==='running') throw Object.assign(new Error(),{code:'ENOSPC'}); atomicRecord(f,job);
    }}});
    const [a,b] = submit(2); rejectStart=a; q.start([a,b],undefined,'high-speed',2);
    assert.equal(children.length,1); assert.equal(read(a).state,'failed'); assert.match(read(a).error,/ENOSPC/);
    children[0].finish(); assert.equal(read(b).state,'complete');
    await new Promise(r=>setTimeout(r,100)); assert.equal(read(a).state,'failed');
});
test('unwritable worker.log does not crash the service or affect sibling; signal is a worker-level diagnosis', async t => {
    const {q, submit, children, read} = fixture(t); const [a,b] = submit(2);
    fs.mkdirSync(path.join(q.location(q.get(a)), 'worker.log'));
    q.start([a,b], undefined, 'high-speed', 2);
    await until(()=>Boolean(q.get(a).workLogWarning));
    children[0].emit('message',report(25)); children[0].emit('close',null,'SIGTERM'); children[1].finish();
    assert.equal(read(b).state,'complete');
    assert.match(read(a).error,/SIGTERM/); assert.match(read(a).error,/25\/57/); assert.equal(read(a).workerExit.exitCode,null);
    assert.equal(read(a).workerExit.signal,'SIGTERM'); assert.equal(read(a).interruption,undefined);
});
test('recovery links only the matching service evidence; preserves per-story phases and never autostarts', t => {
    const {q, submit, children, read, restart} = fixture(t); const [a,b] = submit(2);
    q.start([a,b],undefined,'high-speed',2); children[0].emit('message',report(25)); children[1].emit('message',report(26));
    assert.equal(read(a).serviceSession,oldSession);
    const prev = j=>({sessionId:j.id===a?oldSession:nextSession,kind:'exception', summary:'服务异常退出：EIO'});
    const next=restart({previousServiceExit:prev}); assert.equal(children.length,2);
    assert.equal(next.get(a).state,'interrupted'); assert.match(next.get(a).error,/25\/57/); assert.match(next.get(a).error,/EIO/);
    assert.match(next.get(b).error,/26\/57/); assert.match(next.get(b).error,/没有可核实/); assert.doesNotMatch(next.get(b).error,/EIO|内存断点/);
    assert.equal(next.get(a).interruption.cause,'exception');
    children[0].emit('close',1); children[1].emit('close',1);
});
