'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function safeRelative(relative) {
    if (typeof relative !== 'string' || !relative.startsWith('assets/') || /[\\?#\x00]/.test(relative)
        || relative.split('/').some(p => !p || p === '.' || p === '..')) throw new Error(`Invalid resource path: ${relative}`);
    return relative;
}
function dependency(parent, child) {
    if (typeof child !== 'string' || child.startsWith('/') || /[:\\?#]/.test(child) || child.split('/').includes('..'))
        throw new Error(`Invalid dependency in ${parent}: ${child}`);
    return safeRelative(path.posix.join(path.posix.dirname(parent), child));
}
function inspect(file, relative) {
    const size = fs.statSync(file).size;
    if (!size || size > 512 * 1024 * 1024) throw new Error(`Empty/oversized resource: ${relative}`);
    const fd = fs.openSync(file, 'r'), head = Buffer.alloc(Math.min(size, 256));
    try { fs.readSync(fd, head); } finally { fs.closeSync(fd); }
    if (/^\s*(?:<!doctype|<html)/i.test(head.toString())) throw new Error('HTML error page instead of resource');
    const ext = path.extname(relative).toLowerCase();
    if (ext === '.png' && !head.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('Invalid PNG signature');
    if (ext === '.png' && (head.length < 24 || !head.readUInt32BE(16) || !head.readUInt32BE(20)
        || head.readUInt32BE(16) * head.readUInt32BE(20) > 16777216)) throw new Error('Unsupported PNG dimensions');
    if (['.mp4', '.m4a'].includes(ext) && head.subarray(4, 8).toString() !== 'ftyp') throw new Error('Invalid MP4/M4A container');
    const deps = [];
    if (ext === '.json') {
        if (size > 64 * 1024 * 1024) throw new Error('Oversized JSON');
        const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
        if (!data || typeof data !== 'object') throw new Error('Invalid resource JSON');
        const images = data.meta?.image;
        for (const image of images ? (Array.isArray(images) ? images : [images]) : []) deps.push(dependency(relative, image));
        if (/\/data\.json$/.test(relative)) {
            if (!Array.isArray(data.bones) || !data.bones.length) throw new Error('Spine JSON missing bones');
            deps.push(relative.replace(/data\.json$/, 'data.atlas'));
        }
    }
    if (ext === '.atlas') {
        if (size > 4 * 1024 * 1024) throw new Error('Oversized atlas');
        const pages = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => /^[^\s].*\.(png|jpg|webp)\s*$/i.test(l));
        if (!pages.length) throw new Error('Spine atlas has no texture pages');
        for (const image of pages) deps.push(dependency(relative, image.trim()));
    }
    return { bytes: size, dependencies: deps };
}
async function hashFile(file) {
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}
// Only the download layer may request this kind of pause. A decoder/probe
// timeout, a corrupt file or a missing local executable remains a failure.
class ResourceDownloadPause extends Error {
    constructor(relative, cause) {
        super(`资源下载等待超时：${relative}。已取得的文件已保留，可稍后重试。`, { cause });
        this.code = 'RESOURCE_TIMEOUT'; this.resourcePath = relative;
        this.timeoutMs = Number.isFinite(cause.timeoutMs) ? cause.timeoutMs : 0;
        this.timeoutKind = cause.timeoutKind || 'idle';
    }
}
class Preflight {
    constructor({ resolve, acquire, checkpoint = async () => {}, onProgress = () => {},
        isControlError = error => !!error?.fatal || /^Export cancelled$/.test(error?.message || ''),
        now = () => performance.now(), acquisitionPhase = () => 'resource-download' }) {
        this.resolve = resolve; this.acquire = acquire; this.checkpoint = checkpoint;
        this.onProgress = onProgress; this.isControlError = isControlError;
        this.inventory = new Map(); this.seen = new Set(); this.failures = []; this.stages = []; this.finished = false;
        this.plannedResources = new Set(); this.completedResources = new Set(); this.progressDetail = {};
        this.now = now; this.startedAt = null; this.groupStartedAt = null; this.timingGroup = '';
        this.operationTimings = {}; this.acquisitionPhase = acquisitionPhase;
        this.assetCounts = { local: 0, shared: 0, downloaded: 0 };
    }
    beginPhase(name, total) {
        this.update({ preflightPhase: name, preflightDone: 0, preflightTotal: total, currentResource: '', currentResourceRatio: 0 }, true);
    }
    update(detail = {}, force = false) {
        this.progressDetail = { ...this.progressDetail, ...detail };
        const phase = this.progressDetail.preflightPhase || '';
        const group = phase.startsWith('audio-') ? 'audio' : phase.startsWith('resource-') ? 'resources'
            : phase.startsWith('runtime-') ? 'runtime' : ['font-decode', 'image-decode', 'movie-decode'].includes(phase) ? 'visuals' : phase;
        if (this.startedAt == null) this.startedAt = this.now();
        if (group !== this.timingGroup || this.groupStartedAt == null) {
            this.timingGroup = group; this.groupStartedAt = this.now();
        }
        // IPC is deliberately bounded; the full diagnostic remains in report().
        this.onProgress({ ...this.progressDetail, ...this.timing(), resources: this.inventory.size, assetCounts: { ...this.assetCounts },
            resourceFailureCount: this.failures.length,
            resourceFailures: this.failures.slice(0, 20).map(f => ({ resource: String(f.resource).slice(0, 512),
                stage: f.stage, error: String(f.error).slice(0, 600) })) }, force);
    }
    timing() {
        const now = this.now();
        return { preflightElapsedSeconds: this.startedAt == null ? 0 : Math.max(0, (now - this.startedAt) / 1000),
            preflightPhaseElapsedSeconds: this.groupStartedAt == null ? 0 : Math.max(0, (now - this.groupStartedAt) / 1000) };
    }
    async measure(phase, action, displayPhase = phase) {
        this.update({ preflightPhase: displayPhase });
        const start = this.now();
        try { return await action(); }
        finally {
            const entry = this.operationTimings[phase] ||= { count: 0, seconds: 0 };
            entry.count++; entry.seconds += Math.max(0, (this.now() - start) / 1000);
        }
    }
    failure(resource, stage, error) {
        if (this.isControlError(error)) throw error;
        this.failures.push({ resource, stage, error: error.message });
        this.update({}, true);
    }
    async ensureAll(paths) {
        for (const relative of paths) this.plannedResources.add(relative);
        this.beginPhase('resource-check', this.plannedResources.size);
        for (const relative of this.plannedResources) await this.ensure(relative);
    }
    async ensure(relative) {
        if (this.seen.has(relative)) return;
        this.plannedResources.add(relative);
        this.seen.add(relative);
        this.update({ preflightPhase: 'resource-check', currentResource: relative,
            preflightDone: this.completedResources.size, preflightTotal: this.plannedResources.size });
        await this.checkpoint();
        try {
            safeRelative(relative);
            let file = this.resolve(relative), source = 'existing local player cache', origin = 'local';
            if (!fs.existsSync(file)) {
                this.update({ preflightPhase: this.acquisitionPhase(relative) }, true);
                try {
                    const asset = await this.acquire(relative);
                    ({ file, source } = asset); origin = asset.cacheHit ? 'shared' : 'downloaded';
                }
                catch (error) {
                    if (error?.code !== 'RESOURCE_TIMEOUT' || this.isControlError(error)) throw error;
                    // A later timeout must not hide an already confirmed bad dependency.
                    if (this.failures.length) throw error;
                    this.waitingResource = new ResourceDownloadPause(relative, error);
                    throw this.waitingResource;
                }
                this.update({ preflightPhase: 'resource-check' });
            }
            const details = inspect(file, relative);
            this.inventory.set(relative, { file, source, bytes: details.bytes, sha256: await hashFile(file) });
            this.assetCounts[origin]++;
            // A bad child must not prevent checking the other children/resources.
            for (const child of details.dependencies) this.plannedResources.add(child);
            for (const child of details.dependencies) await this.ensure(child);
        } catch (error) {
            if (error instanceof ResourceDownloadPause) throw error;
            this.failure(relative, 'resource', error);
        }
        this.completedResources.add(relative);
        this.update({ preflightPhase: 'resource-check', currentResource: relative,
            preflightDone: this.completedResources.size, preflightTotal: this.plannedResources.size });
    }
    async stage(resource, name, action) {
        this.update({ preflightPhase: name, currentResource: resource, currentResourceRatio: 0 });
        await this.checkpoint();
        let result;
        try { result = await action(); this.stages.push({ resource, stage: name, ok: true }); }
        catch (error) { this.failure(resource, name, error); }
        this.update({ preflightDone: (this.progressDetail.preflightDone || 0) + 1, currentResourceRatio: 0 });
        return result;
    }
    report() { return { ok: this.finished && !this.failures.length && !this.waitingResource,
        status: this.failures.length ? 'failed' : this.waitingResource ? 'waiting-resource' : this.finished ? 'passed' : 'incomplete',
        ...(this.waitingResource ? { waitingResource: { path: this.waitingResource.resourcePath,
            timeoutMs: this.waitingResource.timeoutMs, timeoutKind: this.waitingResource.timeoutKind } } : {}),
        resources: this.inventory.size, assetCounts: { ...this.assetCounts }, failures: this.failures, stages: this.stages, operationTimings: this.operationTimings,
        operationTimingScope: 'Wall-clock inclusive spans, not CPU times; nested spans overlap. audio-decode includes allocation waits, browser decode, transfer and pause boundaries.' }; }
    assert() {
        if (this.waitingResource && !this.failures.length) throw this.waitingResource;
        if (this.failures.length) throw new Error(`导出前检查未通过（${this.failures.length} 项）：\n`
            + this.failures.map(f => `${f.resource} [${f.stage}] ${f.error}`).join('\n'));
    }
}
module.exports = { safeRelative, dependency, inspect, hashFile, Preflight, ResourceDownloadPause };
