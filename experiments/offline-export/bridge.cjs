'use strict';
// Same bridge used by Python and PowerShell hosts. No client-supplied command,
// executable path, output path or remote URL is accepted.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const { viewerRoot, newSession } = require('./service-diagnostics.cjs');
const root = viewerRoot(__dirname), endpoint = path.join(root, 'exports/.offline-service.json');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function request(settings, method, route, payload, timeout = 4000) {
    if (!Number.isSafeInteger(settings.port) || settings.port < 1 || settings.port > 65535 || !/^[a-f0-9]{64}$/.test(settings.token)) throw new Error('Invalid local endpoint');
    const response = await fetch(`http://127.0.0.1:${settings.port}${route}`, { method,
        headers: { Authorization: 'Bearer ' + settings.token, 'Content-Type': 'application/json' },
        body: method === 'POST' ? JSON.stringify(payload) : undefined, signal: AbortSignal.timeout(timeout), redirect:'error' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Local service HTTP ${response.status}`);
    if (method === 'GET' && !Array.isArray(data.jobs)) throw new Error('Invalid local service response');
    return data;
}
function alive(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; }
}
function tryJson(file) { try { return JSON.parse(fs.readFileSync(file,'utf8')); } catch (_) { return null; } }
async function findService({readEndpoint = () => tryJson(endpoint),
    readLock = () => tryJson(path.join(root,'exports/.offline-service.lock')), isAlive = alive,
    launch = () => cp.spawn(process.execPath, [path.join(__dirname, 'service-diagnostics.cjs'), '--observe', newSession()],
        { cwd:root, windowsHide:true, detached:true, stdio:'ignore' }).unref(),
    deadlineMs = 5500, pollMs = 100 } = {}) {
    // A slow /jobs is not an absence test. A running lease holder may be
    // starting, blocked on disk, or busy. Never launch a competing service.
    let launched = false, busy = false;
    const end = Date.now() + deadlineMs;
    do {
        const current = readEndpoint(), lock = readLock();
        const liveLock = isAlive(lock?.pid), liveEndpoint = isAlive(current?.pid);
        busy = liveLock || liveEndpoint;
        if (liveEndpoint && (!liveLock || lock.pid === current.pid)
            && Number.isInteger(current.port) && current.port > 0 && current.port <= 65535 && /^[a-f0-9]{64}$/.test(current.token)) return current;
        if (!busy && !launched) { launch(); launched = true; }
        await sleep(pollMs);
    } while (Date.now() < end);
    throw new Error(busy ? '后台直出服务仍在启动或忙碌，未重启；请稍后刷新进度。' : '后台直出服务未能启动；请检查 Node 与本地运行依赖');
}
async function main() {
    let bytes = 0, chunks = [];
    for await (const chunk of process.stdin) { bytes += chunk.length; if (bytes > 32 * 1024 * 1024) throw new Error('请求过大'); chunks.push(chunk); }
    const { method, route, payload } = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
    if (!((method === 'GET' && route === '/jobs') || (method === 'POST' && ['/jobs', '/start', '/settings', '/resume', '/pause', '/pause-all', '/start-all', '/retry', '/cancel', '/open', '/open-root', '/resources', '/resource-import'].includes(route)))) throw new Error('Invalid bridge operation');
    const settings = await findService();
    // Do not retry a POST after an uncertain response; avoid duplicate actions.
    try {
        process.stdout.write(JSON.stringify(await request(settings, method, route, payload,
            ['/resume', '/start-all'].includes(route) ? 35000 : route === '/resource-import' ? 50000 : 5000)));
    } catch (err) {
        if (err.name === 'TimeoutError') throw new Error(method === 'GET'
            ? '后台直出服务未及时返回进度；未重启，请稍后刷新。'
            : '后台直出操作未及时返回；未重复提交，请先刷新核对任务状态。');
        throw err;
    }
}
if (require.main === module) main().catch(error => { process.stdout.write(JSON.stringify({ error: error.message })); process.exitCode = 1; });
module.exports = {findService, request};
