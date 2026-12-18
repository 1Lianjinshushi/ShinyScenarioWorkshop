'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const crypto = require('node:crypto'), assert = require('node:assert/strict'), test = require('node:test');
const { Preflight } = require('../experiments/offline-export/preflight.cjs');
const { SharedBgmCache, trustedBgmUrl } = require('../experiments/offline-export/asset-transfer.cjs');
const project = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(project, 'experiments/offline-export/run.cjs'), 'utf8');
// Use the worker's actual path resolver / loader without starting a real export or requesting an external URL.
const code = source.slice(source.indexOf('function checked('), source.indexOf('const preflight = new Preflight'));
const fixture = name => path.join(project,'assets/sounds/bgm', name + '.m4a');
test('workshop original → preflight → shared remote fallback → private import; no accidental second download', {
    skip: !fs.existsSync(fixture('090')) || !fs.existsSync(fixture('0383')),
}, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'ssv-bgm-workshop-'));
    t.after(() => fs.rmSync(root,{recursive:true,force:true}));
    const relative = 'assets/sounds/bgm/090.m4a', original = fs.readFileSync(fixture('090'));
    const other = fs.readFileSync(fixture('0383')), bgmCache = new SharedBgmCache(path.join(root,'shared'));
    const hash = b => crypto.createHash('sha256').update(b).digest('hex');
    async function inspect(job, offline) {
        const context = { fs, path, crypto, root, baseOutput:path.join(root,'proof'), output:path.join(root,job),
            bgmCache, trustedBgmUrl, downloadOptions:{offline}, preflight:{update(){}}, log(){},
            network:new AbortController(), downloadBytes:() => assert.fail('must not fetch this local/shared track') };
        const { resolve, acquire } = vm.runInNewContext(code + '\n({resolve:localAsset, acquire:acquireAsset})',context);
        const p = new Preflight({resolve,acquire}); await p.ensureAll([relative]); p.assert();
        return { hash:p.inventory.get(relative).sha256, counts:p.assetCounts };
    }
    function write(file, bytes) { fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,bytes); }
    const work = path.join(root,relative);
    write(work,original);
    assert.deepEqual(await inspect('first',true), { hash:hash(original), counts:{local:1,shared:0,downloaded:0} });
    assert.equal(fs.existsSync(path.join(root,'shared')),false,'workshop-original hit never enters the network cache');
    fs.unlinkSync(work);
    let requests = 0;
    t.mock.method(globalThis,'fetch',async url => {
        assert.equal(url,trustedBgmUrl(relative)); requests++;
        return new Response(original,{status:200,headers:{'content-type':'audio/mp4'}});
    });
    assert.deepEqual(await inspect('second',false), {hash:hash(original),counts:{local:0,shared:0,downloaded:1}});
    assert.deepEqual(await inspect('third',true), {hash:hash(original),counts:{local:0,shared:1,downloaded:0}});
    write(path.join(root,'fourth','cache',relative),other);
    assert.deepEqual(await inspect('fourth',true), {hash:hash(other),counts:{local:1,shared:0,downloaded:0}});
    assert.equal((await inspect('fifth',true)).hash,hash(original),'private override is not published');
    assert.equal(requests,1);
});
