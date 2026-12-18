'use strict';
// Exercises the installed service + journal + queue together. Only two disk
// snapshots are synthetic; both Node services really run, in our private temp root.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { once } = require('node:events'), { setTimeout: sleep } = require('node:timers/promises');
test('two interrupted stories retain the same witnessed service exit but their own last audio stages', async t => {
    const src = path.resolve(process.env.SSV_TEST_INSTALLED_ROOT || path.join(__dirname,'..'),'experiments/offline-export');
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'ssv-r22-installed-')), dst = path.join(root,'experiments/offline-export');
    const children=[];
    t.after(async () => {
        for (const child of children) if (child.exitCode === null && child.signalCode === null) {
            const done=once(child,'close'); child.kill('SIGKILL'); await done;
        }
        assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
        assert.match(path.basename(root),/^ssv-r22-installed-/);
        fs.rmSync(root,{recursive:true,maxRetries:4,retryDelay:60});
    });
    fs.mkdirSync(dst,{recursive:true});
    fs.cpSync(path.resolve(src,'../../scripts'),path.join(root,'scripts'),{recursive:true});
    for(const n of fs.readdirSync(src)) if(n.endsWith('.cjs')) fs.copyFileSync(path.join(src,n),path.join(dst,n));
    const {newSession,supervise} = require(path.join(dst,'service-diagnostics.cjs'));
    async function launch(session) {
        const child = supervise(root,session,{command:process.execPath}); children.push(child);
        for(let i=0;i<100;i++){
            let entry;
            try { entry=JSON.parse(fs.readFileSync(path.join(root,'exports/.offline-service.json'),'utf8')); } catch {}
            if(entry?.pid === child.pid) {
                const r=await fetch('http://127.0.0.1:'+entry.port+'/jobs',{
                    headers:{Authorization:'Bearer '+entry.token}, redirect:'error',signal:AbortSignal.timeout(3000)});
                assert.equal(r.status,200); return {child, data:await r.json()};
            }
            if(child.exitCode!==null || child.signalCode!==null) break;
            await sleep(50);
        }
        throw new Error('Isolated service did not become ready');
    }
    const prior = newSession(), first=await launch(prior);
    assert.deepEqual(first.data.jobs,[]);
    const ids=['a'.repeat(32),'b'.repeat(32)];
    const phases=['audio-cache-write','audio-cache-read'];
    for(let i=0; i<2; i++) {
        const id=ids[i], dir=path.join(root,'exports/offline-jobs',id);
        fs.mkdirSync(dir,{recursive:true});
        fs.writeFileSync(path.join(dir,'job.json'),JSON.stringify({id,serviceSession:prior,eventId:String(301602901+i),
            state:'running',stage:'preflight',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
            progress:{stage:'preflight',preflightPhase:phases[i],preflightDone:25+i,preflightTotal:54+i}}));
    }
    const closed=once(first.child,'close'); first.child.kill('SIGKILL'); await closed;
    const second=await launch(newSession());
    assert.equal(second.data.activeWorkers,0);
    assert.equal(second.data.jobs.length,2);
    for(let i=0; i<2;i++){
        const j=second.data.jobs.find(j=>j.id===ids[i]); assert.equal(j.state,'interrupted');
        assert.equal(j.interruption.cause,'observed-exit');
        assert.match(j.error,new RegExp((25+i)+'/'+(54+i)));
    }
});
