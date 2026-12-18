'use strict';
// One small, private journal per service session. Never persist raw error
// messages/stderr, request bodies, URLs, authorization headers or environment.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

const installed = false, original = null, relocated = null;
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function trustedTopLink(dir) {
    if (!installed) return false;
    const leaf = path.basename(dir).toLowerCase();
    if (!['experiments', 'assets', 'exports'].includes(leaf) ||
        !samePath(dir, path.join(original, leaf))) return false;
    const expected = path.join(relocated, leaf);
    try {
        const target = fs.readlinkSync(dir);
        return path.isAbsolute(target) && samePath(target, expected) &&
            samePath(fs.realpathSync.native(original), original) &&
            samePath(fs.realpathSync.native(dir), expected) &&
            fs.lstatSync(expected).isDirectory();
    } catch { return false; }
}

function viewerRoot(moduleDir) {
    const root = path.resolve(moduleDir, '../..');
    if (!installed || (!samePath(root, relocated) && !samePath(root, original))) return root;
    for (const leaf of ['experiments', 'assets', 'exports']) {
        const dir = path.join(original, leaf);
        const needed = leaf === 'experiments' && samePath(root, relocated);
        if ((needed || fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) &&
            !trustedTopLink(dir)) throw new Error('Unexpected viewer directory link: ' + leaf);
    }
    return original;
}

const ID = /^[a-f0-9]{32}$/;
const LIMIT = 16;
const stamp = () => new Date().toISOString();
const newSession = () => crypto.randomBytes(16).toString('hex');
const directory = root => path.join(root, 'exports', 'diagnostics', 'offline-service');
const file = (root, id, observed = false) => path.join(directory(root), id + (observed ? '.observed.json' : '.json'));
const text = Object.freeze({
    idle: '空闲且无运行任务，服务正常退出',
    signal: '服务收到了系统终止信号',
    exception: '服务发生未捕获异常', rejection: '服务发生未处理的异步异常',
    'js-oom': 'Node 运行时报告 JavaScript 堆内存耗尽', 'native-fatal': 'Node 报告原生致命错误',
    'observed-exit': '外部观察进程确认服务退出', 'exit-code': '服务退出，未记录更具体原因',
    unclean: '上次服务未留下退出记录，不能确定是外部终止、系统断电或其他原因'
});
const validKind = k => Object.hasOwn(text, k);
const safeCode = c => typeof c === 'string' && /^(?:E[A-Z0-9_]{1,22}|ERR_[A-Z0-9_]{1,46})$/.test(c) ? c : undefined;
const safeSignal = s => ['SIGHUP', 'SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGKILL', 'SIGABRT', 'SIGSEGV'].includes(s) ? s : undefined;
function read(p) {
    try {
        const info = fs.lstatSync(p);
        if (!info.isFile() || info.size > 32768) return;
        return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (_) {}
}
function put(p, data) {
    // Diagnostics are strictly best effort: a read-only/full/locked disk
    // must never become a second cause of queue interruption.
    const temp = p + '.' + process.pid + '.tmp';
    try {
        fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
        fs.renameSync(temp, p);
    } catch (_) { try { fs.unlinkSync(temp); } catch (_) {} }
}
function prune(root) {
    try {
        const dir = directory(root), entries = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile());
        const names = entries.map(e => e.name);
        const ended = names.filter(n => /^[a-f0-9]{32}\.json$/.test(n)).map(name => ({
            name, mtime:fs.statSync(path.join(dir, name)).mtimeMs
        })).sort((a, b) => b.mtime - a.mtime).slice(LIMIT);
        for (const item of ended) {
            const id = item.name.slice(0,32);
            for (const p of [file(root,id), file(root,id,true)]) { try { fs.unlinkSync(p); } catch (_) {} }
        }
        // A hard kill can leave an unfinished atomic write. Only stale files
        // with this module's exact private name are eligible for cleanup.
        for (const name of names.filter(n => /^[a-f0-9]{32}(?:\.observed)?\.json\.\d+\.tmp$/.test(n))) {
            const p = path.join(dir, name);
            if (Date.now() - fs.statSync(p).mtimeMs > 86400000) try { fs.unlinkSync(p); } catch (_) {}
        }
    } catch (_) {}
}
const safeStage = s => typeof s === 'string' && /^[a-z][a-z-]{0,36}$/.test(s) ? s : undefined;
function activeJobs(queue) {
    if (!Array.isArray(queue?.jobs)) return [];
    return queue.jobs.filter(j => ['running','pausing','paused','resuming','cancelling'].includes(j.state))
        .slice(0, 12).map(j => ({
            id: ID.test(j.id) ? j.id : undefined,
            eventId: /^\d{5,15}$/.test(j.eventId) ? j.eventId : undefined,
            state: safeStage(j.state), stage: safeStage(j.stage), phase: safeStage(j.progress?.preflightPhase)
        }));
}
function describe(root, id) {
    if (!ID.test(id)) return null;
    const main = read(file(root, id)), seen = read(file(root, id, true));
    if (!main || main.sessionId !== id) return null;
    const native = seen?.sessionId === id && validKind(seen.kind) ? seen : null;
    const last = main.exit && validKind(main.exit.kind) ? main.exit : null;
    const explicitlyCaught = last && ['exception','rejection','signal','idle'].includes(last.kind);
    const picked = explicitlyCaught ? last : native && ['js-oom','native-fatal'].includes(native.kind) ? native : last || native;
    const kind = picked?.kind || 'unclean', signal = safeSignal(native?.signal) || safeSignal(last?.signal);
    const exitCode = Number.isInteger(native?.exitCode) ? native.exitCode : Number.isInteger(last?.exitCode) ? last.exitCode : null;
    const code = safeCode(last?.code), site = last?.site;
    const notes = [code, typeof site === 'string' && /^(?:[a-z0-9-]{1,40}\.cjs):\d{1,6}:\d{1,5}$/.test(site) ? site : null,
        signal, exitCode === null ? null : '退出码 ' + exitCode + (exitCode >= 0x80000000 || exitCode < 0 ? ' / 0x' + (exitCode >>> 0).toString(16).toUpperCase() : '')].filter(Boolean);
    return { sessionId:id, kind, at:picked?.at || main.heartbeatAt || main.startedAt,
        summary:text[kind] + (notes.length ? '（' + notes.join('；') + '）' : ''),
        ...(signal ? { signal } : {}), ...(exitCode !== null ? { exitCode } : {}) };
}
function startDiagnostics(root, id, { getQueue, heartbeatMs = 15000 } = {}) {
    const sessionId = ID.test(id || '') ? id : newSession(), startedAt = stamp(), p = file(root,sessionId);
    let exit = null, final = false, lastJobs = [], listening = false;
    try { fs.mkdirSync(directory(root), { recursive:true }); } catch (_) {}
    function record() {
        try { const q = getQueue?.(); if (q) lastJobs = activeJobs(q); } catch (_) {}
        put(p, { schema:1, sessionId, pid:process.pid, startedAt, heartbeatAt:stamp(), listening, activeJobs:lastJobs, exit });
    }
    function note(kind, values = {}) {
        // First cause wins; enrich it later with a real exit code if available.
        if (!exit) exit = { kind, at:stamp(), ...values };
        else if (Number.isInteger(values.exitCode)) exit.exitCode = values.exitCode;
        record();
    }
    function onFatal(err, origin) {
        // Do not intercept the normal crash behavior. Limit location to a
        // known runtime filename and numeric location, not a full stack/path.
        let site, code;
        try {
            code = safeCode(err?.code);
            const frame = String(err?.stack || '').split(/\r?\n/).filter(s => /^\s*at /.test(s))
                .map(s => /[\\/]offline-export[\\/]([a-z0-9-]{1,40}\.cjs:\d{1,6}:\d{1,5})\)?$/.exec(s)).find(Boolean);
            if (frame) site = frame[1];
        } catch (_) {}
        note(origin === 'unhandledRejection' ? 'rejection' : 'exception', { code, site });
    }
    record(); prune(root);
    const t = setInterval(record, heartbeatMs); t.unref();
    function onExit(code) {
        if (final) return;
        final = true; clearInterval(t); note('exit-code', { exitCode:code });
    }
    process.on('uncaughtExceptionMonitor', onFatal); process.once('exit', onExit);
    // Ctrl+C/TERM/HUP can be delivered as signals; TerminateProcess on
    // Windows cannot in general be caught and is handled by the observer.
    const signals = process.platform === 'win32' ? ['SIGINT','SIGTERM','SIGHUP','SIGBREAK'] : ['SIGINT','SIGTERM','SIGHUP'];
    for (const sig of signals) {
        try { process.once(sig, () => { note('signal', {signal:sig}); process.exit(128 + ({SIGINT:2,SIGTERM:15,SIGHUP:1,SIGBREAK:21}[sig])); }); }
        catch (_) {}
    }
    return { sessionId, listening() { listening = true; record(); }, idle() { note('idle'); },
        evidenceFor(job) {
            if (!job || job.serviceSession === sessionId) return null;
            return describe(root, job.serviceSession);
        } };
}
function supervise(root, id, { command = process.execPath, args = [path.join(__dirname,'service.cjs')], env = process.env } = {}) {
    if (!ID.test(id)) throw new Error('Invalid session identifier');
    const child = require('node:child_process').spawn(command, args, { cwd:root, env:{ ...env, SSV_EXPORT_SERVICE_SESSION:id },
        windowsHide:true, stdio:['ignore','ignore','pipe'] });
    let nativeKind, last = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
        // Chunk boundaries may split a marker. Never write this stream to disk.
        const s = last + chunk;
        if (/FATAL ERROR:[^\r\n]*(?:heap out of memory|allocation failed[^\r\n]*heap)/i.test(s)) nativeKind = 'js-oom';
        else if (!nativeKind && /(?:^|\n)\s*(?:FATAL ERROR:|# Fatal error in )/i.test(s)) nativeKind = 'native-fatal';
        last = s.slice(-384);
    });
    child.on('error', () => {}); // launch failure has no acquired queue/lease
    child.on('close', (code, sig) => {
        // A second contender giving up the lock must never blame the owner.
        if (read(file(root,id))?.sessionId !== id) return;
        put(file(root,id,true), { sessionId:id, kind:nativeKind || 'observed-exit', at:stamp(),
            ...(Number.isInteger(code) ? { exitCode:code } : {}), ...(safeSignal(sig) ? { signal:sig } : {}) });
    });
    return child;
}
if (require.main === module && process.argv[2] === '--observe') supervise(viewerRoot(__dirname), process.argv[3]);
function idleGuard({now = Date.now, timeoutMs = 10 * 60 * 1000} = {}) {
    let last = now(), inFlight = 0, closing = false;
    return { enter() {
        if (closing) return null;
        inFlight++; last = now(); return () => { inFlight--; last = now(); };
    }, startClosing(active) {
        if (closing || active || inFlight || now() - last <= timeoutMs) return false;
        return closing = true;
    }};
}
module.exports = { viewerRoot, trustedTopLink, startDiagnostics, supervise, describe, newSession, idleGuard };
