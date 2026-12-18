'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { ExportQueue } = require('../experiments/offline-export/queue.cjs');
const resource = require('../experiments/offline-export/task-resources.cjs');
const still = 'assets/images/content/support_idols/card/2040210180.jpg';
const movie = 'assets/movies/idols/card/1040020010.mp4';
// Structural fixtures, not decoder-quality fixtures: full browser decoding is
// deliberately still required by preflight after these cheap file checks.
const jpg = Buffer.from('ffd8ffe000100000000000000000000000000000ffc00011080002000203012200021101031101ffda0008010100003f0000ffd9', 'hex');
const box = (kind, payload = Buffer.alloc(8)) => { const b = Buffer.alloc(8 + payload.length); b.writeUInt32BE(b.length); b.write(kind,4); payload.copy(b,8); return b; };
const mp4 = Buffer.concat([box('ftyp'), box('moov'), box('mdat')]);
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ssv-resource-'));
    const q = new ExportQueue(root, { runtime: () => ({ available: true, missing: [] }), fork: () => { throw new Error('Must not start'); } });
    const content = JSON.stringify([{id:'1',stillType:'support_idols',stillId:'2040210180'}, {id:'2',movie:'1040020010'},
        {id:'3',stillType:'produce_idols',stillId:'1040020010'}, {id:'4',stillType:'game_event_communications',stillId:'1234'}]);
    const id = q.submit([{eventId:'302102601', eventType:'produce_events', content}]).ids[0];
    const put = (relative, bytes) => { const file = path.join(root,relative); fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file,bytes); return file; };
    const stage = (bytes, jobId = id) => { const stagingId = jobId + '-'+ 'a'.repeat(32); put('exports/offline-resource-staging/'+stagingId,bytes); return stagingId; };
    t.after(() => { const actual = fs.realpathSync(root); assert(actual.startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(actual,{recursive:true}); });
    return {root,q,id,put,stage,content};
}
test('resource list uses actual snapshot IDs, shared local cache and worker resolution precedence', t => {
    const {root,q,id,put} = fixture(t); let result=q.resources(id);
    assert.equal(q.list().taskResourceImport,true); assert.equal(result.editable,true); assert.equal(result.items.length,3);
    assert(result.items.every(i=>i.status==='missing'));
    put(still,jpg); result=q.resources(id); assert.equal(result.items[0].status,'present'); assert.match(result.items[0].source,/共享/);
    put(`exports/offline-proof/302102601/cache/${still}`,Buffer.from('<html>bad cached page</html>'));
    assert.equal(q.resources(id).items[0].status,'invalid','invalid higher-priority cache is not hidden by good shared cache');
    put(`exports/offline-jobs/${id}/cache/${still}`,jpg);
    assert.equal(q.resources(id).items[0].status,'present'); assert.match(q.resources(id).items[0].source,/任务缓存/);
    assert(!fs.existsSync(path.join(root,'assets/movies')),'no downloads on inspection');
});
test('native idols P-card still path matches the production converter exactly', t => {
    const {q} = fixture(t);
    const track={id:'1',stillType:'idols',stillId:'1040020010'};
    const id=q.submit([{eventId:'200200101',eventType:'produce_events',content:JSON.stringify([track])}]).ids[0];
    const vm=require('node:vm'), scope=vm.createContext({});
    for(const name of ['Constants.js','AdvResourceConverter.js']) vm.runInContext(fs.readFileSync(path.join(__dirname,'../scripts',name),'utf8'),scope);
    const converted=vm.runInContext(`new AdvResourceConverter().convertResourcePaths(${JSON.stringify([track])})`,scope);
    assert.equal(q.resources(id).items[0].path,converted[0].charStill.replace(/^\.\//,''));
    assert.equal(q.resources(id).items[0].path,'assets/images/content/idols/card/1040020010.jpg');
});
test('task import repairs only private cache, keeps JSON exact and never starts or changes queue order', t => {
    const {root,q,id,put,stage,content}=fixture(t); put(still,jpg);
    const before=fs.readFileSync(path.join(root,still)); const original=q.get(id).createdAt;
    const result=q.importResource(id,still,stage(jpg)); assert.equal(result.saved,still); assert.equal(result.items[0].status,'present');
    assert.match(result.items[0].source,/导入/); assert.equal(q.get(id).state,'pending'); assert.equal(q.get(id).createdAt,original);
    assert.deepEqual(fs.readFileSync(path.join(root,still)),before);
    assert.equal(fs.readFileSync(path.join(root,'exports/offline-jobs',id,'302102601.json'),'utf8'),content);
    assert.equal(q.workers.size,0); assert.equal(q.importResource(id,movie,stage(mp4)).items[1].status,'present');
});
test('import refuses every running, queued, paused or terminal nonrepairable state and active workers', t => {
    const {q,id,stage}=fixture(t); const upload=stage(jpg);
    for(const state of ['running','queued','paused','pausing','resuming','cancelling','complete','cancelled']) {
        q.get(id).state=state; assert.equal(q.resources(id).editable,false); assert.throws(()=>q.importResource(id,still,upload),/不能替换/);
    }
    q.get(id).state='pending';q.workers.set(id,{});assert.throws(()=>q.importResource(id,still,upload),/不能替换/);
    q.workers.clear();for(const state of ['pending','failed','interrupted']) { q.get(id).state=state;assert.equal(q.importResource(id,still,upload).items[0].status,'present'); }
});
test('cross-task staging, path traversal, unrelated assets and invalid media are rejected', t => {
    const {root,q,id,stage}=fixture(t);const upload=stage(jpg);
    for(const relative of ['../x.jpg','assets/images/content/support_idols/card/unknown.jpg',movie+'?x',still.replaceAll('/','\\')])
        assert.throws(()=>q.importResource(id,relative,upload),/不是此任务/);
    for(const token of ['../bad', 'b'.repeat(32)+'-'+'a'.repeat(32)]) assert.throws(()=>q.importResource(id,still,token),/暂存编号/);
    for(const bytes of [Buffer.from('<html>not a card</html>'), Buffer.alloc(100), jpg.subarray(0,jpg.length-2)])
        assert.throws(()=>q.importResource(id,still,stage(bytes)),/JPEG|文件/);
    for(const bytes of [Buffer.from('<html>not a video</html>'),Buffer.concat([box('ftyp'),box('mdat')]),mp4.subarray(0,mp4.length-1)])
        assert.throws(()=>q.importResource(id,movie,stage(bytes)),/MP4|文件/);
    assert(!fs.existsSync(path.join(root,'exports/offline-jobs',id,'cache')));
});
test('retry inherits only explicit manual resources and leaves unrelated cache out', t => {
    const {root,q,id,put,stage}=fixture(t);q.importResource(id,still,stage(jpg));
    put(`exports/offline-jobs/${id}/cache/assets/sounds/other.m4a`,Buffer.alloc(50));
    q.get(id).state='failed';q.persist(q.get(id));const retried=q.retry(id).ids[0];assert.notEqual(retried,id);
    assert.equal(q.resources(retried).items[0].status,'present');assert.match(q.resources(retried).items[0].source,/导入/);
    assert(!fs.existsSync(path.join(root,'exports/offline-jobs',retried,'cache/assets/sounds/other.m4a')));
    assert.equal(q.get(retried).state,'pending');assert.equal(q.workers.size,0);
    assert.equal(q.retry(id).ids[0],retried,'duplicate retry remains the same pending task');
});
test('unsafe import manifests fail before retry creates a pending task',t=>{
    const {q,id,put}=fixture(t);q.get(id).state='failed';
    put(`exports/offline-jobs/${id}/manual-resources.json`,JSON.stringify(['../outside.jpg']));
    assert.throws(()=>q.retry(id),/无关路径/);assert.equal(q.jobs.length,1);
});
test('production JSON bridge carries resource inspect/import through its operation allowlist', async t=>{
    const {root,q,id,stage}=fixture(t), vm=require('node:vm');
    const code=fs.readFileSync(path.join(__dirname,'../experiments/offline-export/bridge.cjs'),'utf8');
    async function bridge(route,payload) {
        let finish;const done=new Promise(resolve=>{finish=resolve;});
        const entryModule = { exports: {} };
        const loader = name => name==='node:fs'?{readFileSync:()=>JSON.stringify({port:12345,pid:123,token:'c'.repeat(64)})}
            : name==='node:child_process'?{spawn:()=>{throw new Error('Must not launch a service');}}
            : name==='./service-diagnostics.cjs'?require('../experiments/offline-export/service-diagnostics.cjs'):require(name);
        loader.main = entryModule;
        const scope=vm.createContext({Buffer,URL,AbortSignal,setTimeout,module:entryModule,
            __dirname:path.join(root,'experiments/offline-export'),
            require:loader,
            process:{kill:(pid,sig)=>{assert.equal(pid,123);assert.equal(sig,0);},stdin:{async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify({method:'POST',route,payload}));}},stdout:{write:value=>finish(JSON.parse(value))}},
            fetch:async(url,options)=>{
                assert.equal(options.headers.Authorization,'Bearer '+'c'.repeat(64));
                const target=new URL(url).pathname, body=options.body?JSON.parse(options.body):{};
                let result;
                if(target==='/jobs') result=q.list();
                else if(target==='/resources') result=q.resources(body.id);
                else if(target==='/resource-import') result=q.importResource(body.id,body.path,body.stagingId);
                else throw new Error('Unexpected route');
                return {ok:true,json:async()=>result};
            }});
        vm.runInContext(code,scope);return done;
    }
    assert.equal((await bridge('/resources',{id})).items[0].status,'missing');
    assert.equal((await bridge('/resource-import',{id,path:still,stagingId:stage(jpg)})).items[0].status,'present');
    assert.equal(q.get(id).state,'pending');assert.equal(q.workers.size,0);
});
test('symlinked staging files are refused',t=>{
    const {root,q,id,put,stage}=fixture(t);const upload=stage(jpg), outside=put('outside.jpg',jpg);
    const staged=path.join(root,'exports/offline-resource-staging',upload);fs.unlinkSync(staged);
    try {fs.symlinkSync(outside,staged,'file');}catch(error){if(error.code==='EPERM'){t.skip('symlink privilege unavailable');return;}throw error;}
    assert.throws(()=>q.importResource(id,still,upload),/Linked/);
});
test('junction cache directories are refused without touching their target',t=>{
    const {root,q,id,put,stage}=fixture(t);const upload=stage(jpg), outside=put('outside.jpg',jpg);
    const cache=path.join(root,'exports/offline-jobs',id,'cache');
    fs.symlinkSync(path.dirname(outside),cache,'junction');assert.throws(()=>q.importResource(id,still,upload),/Linked/);
    assert.deepEqual(fs.readFileSync(outside),jpg);
});

