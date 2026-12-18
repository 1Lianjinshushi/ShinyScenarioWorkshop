'use strict';
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), crypto = require('node:crypto');
const { acquireLock } = require('./lease.cjs');
const { viewerRoot, startDiagnostics, idleGuard } = require('./service-diagnostics.cjs');
const root = viewerRoot(__dirname), exportsDir = path.join(root, 'exports');
fs.mkdirSync(exportsDir, { recursive: true });
const release = acquireLock(path.join(exportsDir, '.offline-service.lock'));
let queue;
const diagnostics = startDiagnostics(root, process.env.SSV_EXPORT_SERVICE_SESSION, {getQueue:() => queue});
// Only the lease owner gets a journal. Install it before loading the worker
// dependency graph, so a broken runtime module is diagnosable on startup too.
const { ExportQueue } = require('./queue.cjs');
const token = crypto.randomBytes(32).toString('hex');
queue = new ExportQueue(root, {serviceSession:diagnostics.sessionId, previousServiceExit:diagnostics.evidenceFor});
const endpoint = path.join(exportsDir, '.offline-service.json');
const lifecycle = idleGuard();
const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
    let leave;
    try {
        if (req.headers.authorization !== `Bearer ${token}`) { res.statusCode = 403; return res.end('{}'); }
        leave = lifecycle.enter();
        if (!leave) { res.statusCode = 503; return res.end(JSON.stringify({error:'服务正在空闲退出；本次请求未执行。'})); }
        let chunks = [], bytes = 0;
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 32 * 1024 * 1024) throw new Error('请求过大'); chunks.push(chunk); }
        const payload = bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        let result;
        if (req.method === 'GET' && req.url === '/jobs') result = queue.list();
        else if (req.method === 'POST' && req.url === '/jobs') result = queue.submit(payload.items);
        else if (req.method === 'POST' && req.url === '/start') result = queue.start(payload.ids, payload.settings, payload.speedMode, payload.concurrency, payload.verificationMode);
        else if (req.method === 'POST' && req.url === '/settings') result = await queue.updateSettings(payload.ids, payload.settings);
        else if (req.method === 'POST' && req.url === '/resume') {
            // A late file-picker or second workshop window must not resume
            // a different pause that appeared between upload and continue.
            if (payload.resourcePause) {
                const j = queue.get(payload.id), expected = payload.resourcePause;
                if (j.state !== 'paused' || j.pause?.code !== 'RESOURCE_TIMEOUT' || j.pause.since !== expected.since
                    || j.pause.details?.path !== expected.path) throw new Error('任务暂停原因已改变，未重复继续。');
            }
            result = await queue.resume(payload.id);
        }
        else if (req.method === 'POST' && req.url === '/pause') result = queue.pause(payload.id);
        else if (req.method === 'POST' && req.url === '/retry') result = queue.retry(payload.id);
        else if (req.method === 'POST' && req.url === '/resources') result = queue.resources(payload.id);
        else if (req.method === 'POST' && req.url === '/resource-import') result = await queue.importResource(payload.id, payload.path, payload.stagingId);
        else if (req.method === 'POST' && req.url === '/pause-all') result = queue.pauseAll();
        else if (req.method === 'POST' && req.url === '/start-all') result = await queue.startAll(payload.settings, payload.speedMode, payload.concurrency, payload.verificationMode);
        else if (req.method === 'POST' && req.url === '/open-root') result = queue.openRoot();
        else if (req.method === 'POST' && req.url === '/cancel') result = queue.cancel(payload.id);
        else if (req.method === 'POST' && req.url === '/open') result = queue.open(payload.id);
        else throw new Error('未知直出操作');
        res.end(JSON.stringify(result));
    } catch (error) { res.statusCode = 400; res.end(JSON.stringify({ error: error.message })); }
    finally { leave?.(); }
});
server.listen(0, '127.0.0.1', () => {
    fs.writeFileSync(endpoint + '.tmp', JSON.stringify({ port: server.address().port, token, pid: process.pid }));
    fs.renameSync(endpoint + '.tmp', endpoint);
    diagnostics.listening();
});
const idle = setInterval(() => {
    if (lifecycle.startClosing(queue.active))
        server.close(() => { diagnostics.idle(); process.exit(0); });
}, 10000); idle.unref();
process.on('exit', () => {
    // Never race a newly acquired owner replacing this endpoint.
    try { if (JSON.parse(fs.readFileSync(endpoint)).token === token) fs.unlinkSync(endpoint); } catch (_) {}
    release();
});
