'use strict';
const fs = require('node:fs');
const { trustedTopLink } = require('./service-diagnostics.cjs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

const MiB = 1024 ** 2, MAX_TRANSFER = 128 * MiB;
const DEFAULTS = Object.freeze({ idleMs: 30_000, totalMs: 180_000, attempts: 3, backoffMs: 400 });
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function failure(code, message, permanent = false, fields = {}) {
    return Object.assign(new Error(message), { code, permanent }, fields);
}
function timeout(kind, ms, url) {
    return failure('RESOURCE_TIMEOUT', `Resource timeout (${kind}, ${ms} ms): ${url}`, false,
        { timeoutKind: kind, timeoutMs: ms });
}
function bounded(n, min, max, option) {
    if (!Number.isSafeInteger(n) || n < min || n > max) throw new RangeError(`Invalid ${option}`);
    return n;
}
function check(signal) { if (signal?.aborted) throw signal.reason; }
async function delay(ms, signal) {
    try { await sleep(ms, undefined, { signal }); } catch (error) { check(signal); throw error; }
}
function settings(opts) {
    return {
        idleMs: bounded(opts.idleMs ?? DEFAULTS.idleMs, 1, 3_600_000, 'idle timeout'),
        totalMs: bounded(opts.totalMs ?? DEFAULTS.totalMs, 1, 3_600_000, 'total timeout'),
        attempts: bounded(opts.attempts ?? DEFAULTS.attempts, 1, 5, 'attempt count'),
        backoffMs: bounded(opts.backoffMs ?? DEFAULTS.backoffMs, 0, 10_000, 'retry backoff'),
        maxBytes: bounded(opts.maxBytes ?? MAX_TRANSFER, 1, MAX_TRANSFER, 'transfer size'),
    };
}
async function downloadBytes(url, opts = {}) {
    check(opts.signal);
    if (opts.offline) throw failure('RESOURCE_OFFLINE', `Offline preflight: not cached (${url})`, true);
    const { idleMs, totalMs, attempts, backoffMs, maxBytes } = settings(opts);
    const started = performance.now(), until = started + totalMs;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        const attemptStarted = performance.now(), remaining = until - attemptStarted;
        if (remaining <= 0) throw timeout('total', totalMs, url);
        check(opts.signal);
        const controller = new AbortController();
        const abortFromCaller = () => controller.abort(opts.signal.reason);
        opts.signal?.addEventListener('abort', abortFromCaller, { once: true });
        const total = setTimeout(() => controller.abort(timeout('total', totalMs, url)), remaining);
        let idle, bytes = 0, error;
        const progress = () => {
            clearTimeout(idle);
            idle = setTimeout(() => controller.abort(timeout('idle', idleMs, url)), idleMs);
        };
        try {
            progress(); // DNS/TLS, response headers and body stalls all have an idle clock.
            opts.onFetch?.({ attempt });
            const response = await fetch(url, { signal: controller.signal, redirect: opts.redirect || 'follow' });
            if (!response.ok) {
                const status = response.status, permanent = status >= 400 && status < 500 && ![408, 425, 429].includes(status);
                if (status === 408 || status === 504)
                    throw failure('RESOURCE_TIMEOUT', `HTTP ${status} upstream timeout: ${url}`, false,
                        { status, timeoutKind: 'http', timeoutMs: Math.ceil(performance.now() - attemptStarted) });
                throw failure('RESOURCE_HTTP', `HTTP ${status}: ${url}`, permanent, { status });
            }
            if (response.status !== 200)
                throw failure('RESOURCE_INVALID', `Unexpected partial/empty response (HTTP ${response.status}): ${url}`, true);
            if (/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type') || ''))
                throw failure('RESOURCE_HTML', `HTML error page instead of resource: ${url}`, true);
            const length = response.headers.get('content-length'), encoded = response.headers.get('content-encoding');
            const expected = length === null || (encoded && encoded !== 'identity') ? null : Number(length);
            if (expected !== null && (!Number.isSafeInteger(expected) || expected < 0 || expected > maxBytes))
                throw failure('RESOURCE_SIZE', `Invalid/oversized download (limit ${maxBytes}): ${url}`, true);
            const chunks = [];
            for await (const chunk of response.body || []) {
                if (!chunk.length) continue;
                progress();
                bytes += chunk.length;
                if (bytes > maxBytes) throw failure('RESOURCE_SIZE', `Download exceeds ${maxBytes} bytes: ${url}`, true);
                chunks.push(chunk);
            }
            if (expected !== null && bytes !== expected)
                throw failure('RESOURCE_TRUNCATED', `Incomplete download (${bytes}/${expected} bytes): ${url}`);
            if (!bytes) throw failure('RESOURCE_INVALID', `Empty resource: ${url}`, true);
            const result = Buffer.concat(chunks, bytes);
            if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(result.toString('utf8', 0, 512)))
                throw failure('RESOURCE_HTML', `HTML error page instead of resource: ${url}`, true);
            check(opts.signal); check(controller.signal);
            if (performance.now() >= until) throw timeout('total', totalMs, url);
            return result;
        } catch (cause) {
            check(opts.signal);
            error = controller.signal.aborted ? controller.signal.reason : cause;
            if (['ETIMEDOUT', 'ERR_SOCKET_CONNECTION_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
                'UND_ERR_BODY_TIMEOUT'].some(code => error.code === code || error.cause?.code === code))
                error = timeout('network', Math.ceil(performance.now() - attemptStarted), url);
            if (!error?.code?.startsWith?.('RESOURCE_'))
                error = failure('RESOURCE_NETWORK', `Network error after ${bytes} bytes: ${url} (${cause.message})`, false, { cause });
            error.attempts = attempt;
        } finally {
            clearTimeout(idle); clearTimeout(total);
            opts.signal?.removeEventListener('abort', abortFromCaller);
            controller.abort(); // Also releases response bodies rejected before reading.
        }
        if (error.permanent || error.timeoutKind === 'total' || attempt === attempts) throw error;
        await delay(Math.min(backoffMs * 2 ** (attempt - 1), 3000, Math.max(0, until - performance.now())), opts.signal);
    }
}

function trustedBgmUrl(relative) {
    return typeof relative === 'string' && /^assets\/sounds\/bgm\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}\.m4a$/.test(relative)
        && !/[\r\n]/.test(relative)
        ? 'https://service.sc-viewer.top/custom/' + relative.slice('assets/'.length) : null;
}

// Parse box boundaries, not a search for magic strings in arbitrary data.
// This is container/integrity validation; the normal decoder remains the codec authority.
function validateBgm(bytes) {
    const bad = () => { throw failure('RESOURCE_INVALID', 'Invalid or incomplete AAC/M4A BGM container', true); };
    let count = 0, ftyp = false, audio = false, payload = false;
    const boxes = (start, end, visit) => {
        for (let p = start; p < end;) {
            if (++count > 100_000 || end - p < 8) bad();
            let size = bytes.readUInt32BE(p), head = 8;
            if (size === 1) {
                if (end - p < 16) bad();
                const wide = bytes.readBigUInt64BE(p + 8);
                if (wide > BigInt(end - p)) bad();
                size = Number(wide); head = 16;
            } else if (size === 0) size = end - p;
            if (size < head || size > end - p) bad();
            visit(bytes.toString('latin1', p + 4, p + 8), p + head, p + size); p += size;
        }
    };
    boxes(0, bytes.length, (kind, start, end) => {
        if (kind === 'ftyp' && start === 8 && end - start >= 8) ftyp = true;
        if (kind === 'mdat' && end > start) payload = true;
        if (kind !== 'moov') return;
        boxes(start, end, (k, s, e) => {
            if (k !== 'trak') return;
            boxes(s, e, (k, s, e) => {
                if (k !== 'mdia') return;
                let sound = false, aac = false;
                boxes(s, e, (k, s, e) => {
                    if (k === 'hdlr' && e - s >= 12 && bytes.toString('latin1', s + 8, s + 12) === 'soun') sound = true;
                    if (k !== 'minf') return;
                    boxes(s, e, (k, s, e) => {
                        if (k !== 'stbl') return;
                        boxes(s, e, (k, s, e) => {
                            if (k === 'stsd' && e - s >= 8 && bytes.readUInt32BE(s + 4) > 0)
                                boxes(s + 8, e, (k, s, e) => { if (k === 'mp4a' && e - s >= 28) aac = true; });
                        });
                    });
                });
                audio ||= sound && aac;
            });
        });
    });
    if (!ftyp || !audio || !payload) bad();
}

const ENTRY = /^([a-f0-9]{64})\.([a-f0-9]{64})\.(\d{13})\.m4a$/;
const PART = /^\.stage-[a-f0-9]{32}\.part$/;
function safeDir(dir) {
    const parent = path.dirname(dir);
    if (dir !== parent) safeDir(parent);
    let stat; try { stat = fs.lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink()) && !trustedTopLink(dir)) throw failure('RESOURCE_CACHE', 'Unsafe BGM cache directory', true);
}
function regular(file) {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1)
        throw failure('RESOURCE_CACHE', 'Unexpected linked/non-regular BGM cache entry', true);
    return stat;
}

// OS-owned mutex: exit (including a killed worker) releases the name. There is no PID
// file, stale-lock unlink race, or stale TTL that can evict a slow but healthy owner.
// The exporter targets Windows; Linux uses the equivalent abstract Unix socket
// (Node >=20.8). No socket is placed in the filesystem.
async function locked(key, signal, waitMs, work) {
    const addr = process.platform === 'win32' ? '\\\\.\\pipe\\ssv-bgm-' + key
        : process.platform === 'linux' ? '\0ssv-bgm-' + key : null;
    if (!addr) throw failure('RESOURCE_CACHE', 'Shared BGM cache requires Windows or Linux', true);
    const until = performance.now() + waitMs;
    for (;;) {
        check(signal);
        const server = net.createServer(socket => socket.destroy());
        try {
            await new Promise((resolve, reject) => { server.once('error', reject); server.listen(addr, resolve); });
        } catch (error) {
            if (error.code !== 'EADDRINUSE') throw error;
            if (performance.now() >= until) throw timeout('cache-wait', waitMs, 'shared BGM');
            await delay(Math.min(80, until - performance.now()), signal);
            continue;
        }
        try { check(signal); return await work(); }
        finally { await new Promise(resolve => server.close(resolve)); }
    }
}

class SharedBgmCache {
    constructor(root, { maxBytes = 512 * MiB, maxEntries = 512 } = {}) {
        this.root = path.resolve(root);
        this.maxBytes = bounded(maxBytes, 1, 16 * 1024 ** 3, 'cache size');
        this.maxEntries = bounded(maxEntries, 1, 8192, 'cache entries');
    }
    async get(relative, opts = {}) {
        const source = trustedBgmUrl(relative);
        if (!source) throw failure('RESOURCE_INVALID', 'Not a canonical shared BGM path', true);
        check(opts.signal);
        const { totalMs } = settings(opts);
        const waitMs = bounded(opts.waitMs ?? (totalMs + 15_000), 1, 7_200_000, 'cache wait');
        safeDir(this.root);
        fs.mkdirSync(this.root, { recursive: true });
        // Normalize the actual directory, including case variants on Windows.
        let identity = fs.realpathSync.native(this.root);
        if (process.platform === 'win32') identity = identity.toLowerCase();
        const key = digest('bgm-original-v1\n' + source);
        const exclusive = (name, work) => locked(digest(identity + '\n' + name), opts.signal, waitMs, work);
        return exclusive(key, async () => {
            const cached = await exclusive('index', () => this.restore(key));
            if (cached) return { bytes: cached, source, cacheHit: true };
            const bytes = await downloadBytes(source, { ...opts, redirect: 'error' });
            validateBgm(bytes); check(opts.signal);
            await exclusive('index', () => this.publish(key, bytes));
            return { bytes, source, cacheHit: false };
        });
    }
    records() {
        safeDir(this.root);
        const records = [];
        for (const name of fs.readdirSync(this.root)) {
            const fields = ENTRY.exec(name);
            if (!fields && !PART.test(name)) continue; // Never delete unknown files.
            const file = path.join(this.root, name), stat = regular(file);
            // Staging and rename happen under the index mutex. A leftover is from a dead owner.
            if (!fields || Date.now() - Number(fields[3]) > 30 * 86400_000) { fs.unlinkSync(file); continue; }
            records.push({ key: fields[1], hash: fields[2], file, stat });
        }
        return records;
    }
    restore(key) {
        for (const r of this.records().filter(r => r.key === key)) {
            if (r.stat.size > 0 && r.stat.size <= Math.min(MAX_TRANSFER, this.maxBytes)) {
                const bytes = fs.readFileSync(r.file);
                if (digest(bytes) === r.hash) {
                    try { validateBgm(bytes); }
                    catch (error) { if (error.code !== 'RESOURCE_INVALID') throw error; fs.unlinkSync(r.file); continue; }
                    const now = new Date(); fs.utimesSync(r.file, now, now);
                    return bytes;
                }
            }
            fs.unlinkSync(r.file); // The only names reachable here are ours, inside the cache.
        }
        return null;
    }
    publish(key, bytes) {
        if (bytes.length > this.maxBytes) return;
        const records = this.records().sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs);
        let total = records.reduce((n, r) => n + r.stat.size, 0);
        while (records.length >= this.maxEntries || total + bytes.length > this.maxBytes) {
            const oldest = records.shift(); fs.unlinkSync(oldest.file); total -= oldest.stat.size;
        }
        const target = path.join(this.root, `${key}.${digest(bytes)}.${Date.now()}.m4a`);
        const part = path.join(this.root, '.stage-' + crypto.randomBytes(16).toString('hex') + '.part');
        const fd = fs.openSync(part, 'wx'); // Only remove staging files this call created.
        try {
            try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
            fs.renameSync(part, target); // One raw file; name binds its source, hash and age.
        } finally {
            try { fs.unlinkSync(part); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        }
    }
}
module.exports = { downloadBytes, trustedBgmUrl, SharedBgmCache };
