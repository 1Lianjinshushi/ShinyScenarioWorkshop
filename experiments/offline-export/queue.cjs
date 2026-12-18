'use strict';
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), crypto = require('node:crypto'), os = require('node:os');
const terminal = new Set(['complete', 'failed', 'cancelled', 'interrupted']);
const { publishVideo, checkedDirectory, resolveNames } = require('./naming.cjs');
const { limits, SPEED_MODES, validateSpeedMode } = require('./governor.cjs');
const { acquireExportGroup } = require('./lease.cjs');
const { VERIFICATION_MODES, validateVerificationMode } = require('./verify.cjs');
const taskResources = require('./task-resources.cjs');
const { safeRelative } = require('./preflight.cjs');
const { JobStore, atomicRecord, errorCode } = require('./queue-storage.cjs');
const MiB = 1024 * 1024;
const MAX_SUBMIT_BATCH = 20, MAX_UNFINISHED_JOBS = 500;
const RESOURCE_TIMEOUT = 'RESOURCE_TIMEOUT';
const legacyInterruption = '上次后台服务中断，内存中的断点已失效；请重新提交。不会自动恢复未确认的任务。';
const phaseLabels = { preflight: '资源预检', 'audio-cache-write': '写入本地音频缓存', 'audio-cache-read': '读取本地音频缓存',
    'audio-decode': '解码音频', 'audio-transfer': '传输已解码音频', 'resource-download': '下载资源',
    'resource-check': '检查本地资源', 'resource-shared': '检查共享缓存', render: '渲染画面', rendering: '渲染画面',
    encoding: '编码', mux: '封装成片', verify: '成片检查', cleanup: '整理文件' };
function lastPhase(job) {
    const progress = job.progress || {}, observed = progress.stage || job.pause?.stage || job.stage || '';
    const phase = (observed === 'preflight' && progress.preflightPhase) || observed;
    if (!/^[a-z][a-z0-9_-]{0,55}$/i.test(phase) || ['interrupted','running','failed'].includes(phase)) return '未记录';
    const done = progress.preflightDone, total = progress.preflightTotal;
    return (phaseLabels[phase] || phase) + (observed === 'preflight' && Number.isSafeInteger(done)
        && Number.isSafeInteger(total) && done >= 0 && done <= total && total > 0 ? '（' + done + '/' + total + '）' : '');
}
function recoverInterruption(job, evidenceFor, legacy) {
    const phase = lastPhase(job), wasParked = job.pause?.inMemory === true;
    let previous;
    if (/^[0-9a-f]{32}$/.test(job.serviceSession || '') && typeof evidenceFor === 'function') {
        try {
            const ev = evidenceFor(job);
            if (ev?.sessionId === job.serviceSession && typeof ev.summary === 'string') previous = ev;
        } catch (_) { /* absent or unreadable diagnostics are not proof of a specific exit */ }
    }
    job.interruption = { lastPhase: phase, ...(legacy ? {} : { lastUpdate: job.updatedAt }),
        cause: previous ? String(previous.kind).slice(0,48) : 'unknown', ...(previous ? { sessionId: previous.sessionId } : {}) };
    job.error = '后台直出服务已中断。' + (previous ? previous.summary.slice(0,330) : '没有可核实的上次退出原因。')
        + ' 最后记录：' + phase + '。' + (wasParked ? '内存断点已失效。' : '') + '可重新加入待导出；不会自动重跑。';
    if (!legacy) job.updatedAt = new Date().toISOString();
    job.state = job.stage = 'interrupted'; delete job.pause;
}
function resourcePause(report) {
    if (report?.code !== RESOURCE_TIMEOUT || report.phase !== 'preflight' || report.cancelled
        || !Number.isSafeInteger(report.timeoutMs) || report.timeoutMs <= 0
        || typeof report.path !== 'string' || report.path.length > 1024 || /[:\x00-\x1f]/.test(report.path)) return null;
    try { safeRelative(report.path); } catch (_) { return null; }
    return { code: RESOURCE_TIMEOUT, inMemory: false, stage: 'preflight',
        details: { path: report.path, timeoutMs: report.timeoutMs },
        reason: `资源下载超时：${report.path}。任务已让出运行名额；重试将复用本任务已缓存的资源。`,
        since: new Date().toISOString() };
}
function policyDefaults() {
    const { memoryMiB, reserveMiB } = limits();
    return { memoryMiB, reserveMiB };
}
function policyBounds() {
    return { memoryMiB: { min: 512, max: 8192 },
        reserveMiB: { min: 1024, max: Math.min(8192, Math.floor(os.totalmem() / MiB) - 512) } };
}
function validateSettings(raw) {
    const defaults = policyDefaults();
    if (raw == null) return defaults;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)
        || Object.keys(raw).some(key => !['memoryMiB', 'reserveMiB'].includes(key)))
        throw new Error('直出内存设置无效');
    const bounds = policyBounds();
    for (const [key, label] of [['memoryMiB', '直出进程内存上限'], ['reserveMiB', '系统保留内存']]) {
        const value = raw[key], { min, max } = bounds[key];
        if (!Number.isSafeInteger(value) || value < min || value > max)
            throw new Error(`${label}须为 ${min}～${max} MiB 的整数`);
    }
    return { memoryMiB: raw.memoryMiB, reserveMiB: raw.reserveMiB };
}
function validateRequest(item) {
    if (!item || !/^\d{6,14}$/.test(item.eventId || '') || !/^[a-z_]{2,80}$/.test(item.eventType || '')) throw new Error('剧情编号或分类不正确');
    const mode = item.mode || 'offline';
    if (mode !== 'offline') throw new Error('工坊仅导出完整剧情');
    if (!['ja', 'zh-cn'].includes(item.language || 'ja')) throw new Error('不支持的语言');
    if (typeof item.content !== 'string' || Buffer.byteLength(item.content) > 12 * 1024 * 1024) throw new Error('剧情 JSON 过大或为空');
    const tracks = JSON.parse(item.content.replace(/^\uFEFF/, ''));
    if (!Array.isArray(tracks) || !tracks.length || tracks.length > 20000 || tracks.some(t => !t || typeof t !== 'object' || Array.isArray(t))) throw new Error('不是有效的剧情轨道数组');
    const choices = tracks.filter(t => t.select);
    if (choices.length !== 0 && choices.length !== 1 && choices.length !== 3) throw new Error('试验版目前仅支持单选项或一组三选项；两选项、嵌套或多组选项暂不支持');
    return { eventId: item.eventId, eventType: item.eventType, language: item.language || 'ja', mode,
        content: item.content, fingerprint: crypto.createHash('sha256').update(JSON.stringify([item.content, mode, item.language || 'ja', item.eventType])).digest('hex') };
}
function runtime(root) {
    const pick = candidates => candidates.filter(Boolean).find(f => fs.existsSync(f));
    const ffmpeg = pick([process.env.SSV_FFMPEG, path.join(root, 'tools/ffmpeg.exe'), 'D:/ffmpeg/bin/ffmpeg.exe']);
    const ffprobe = pick([process.env.SSV_FFPROBE, ffmpeg && path.join(path.dirname(ffmpeg), 'ffprobe.exe')]);
    const chromium = pick([process.env.SSV_CHROMIUM, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']);
    const playwright = pick([process.env.SSV_PLAYWRIGHT, path.join(root, 'tools/node_modules/playwright'),
        path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')]);
    const missing = Object.entries({ FFmpeg: ffmpeg, FFprobe: ffprobe, Chromium: chromium, Playwright: playwright }).filter(([, v]) => !v).map(([k]) => k);
    if (process.platform !== 'win32') missing.push('Windows 进程预算支持');
    return { available: !missing.length, missing, env: { SSV_FFMPEG: ffmpeg, SSV_FFPROBE: ffprobe, SSV_CHROMIUM: chromium, SSV_PLAYWRIGHT: playwright } };
}
class ExportQueue {
    constructor(root, options = {}) {
        this.root = path.resolve(root); this.dir = path.join(this.root, 'exports/offline-jobs');
        fs.mkdirSync(this.dir, { recursive: true }); this.jobs = []; this.workers = new Map(); this.groupLease = null;
        this.recoveringTimeouts = new Map();
        this.serviceSession = /^[a-f0-9]{32}$/.test(options.serviceSession || '') ? options.serviceSession : null;
        this.store = new JobStore(job => path.join(this.location(job), 'job.json'), options.storage);
        this.queuePaused = false;
        try { this.queuePaused = JSON.parse(fs.readFileSync(path.join(this.dir, 'control.json'), 'utf8')).paused === true; } catch (_) {}
        this.runtime = options.runtime || (() => runtime(this.root));
        this.resumeAckTimeoutMs = options.resumeAckTimeoutMs ?? 30000;
        this.fork = options.fork || ((file, args, settings) => cp.fork(file, args, settings));
        this.kill = options.kill || (child => cp.execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}));
        for (const name of fs.readdirSync(this.dir)) {
            if (!/^[a-f0-9]{32}$/.test(name)) continue;
            try {
                const j = JSON.parse(fs.readFileSync(path.join(this.dir, name, 'job.json'), 'utf8'));
                if (j.id !== name) continue;
                const before = j.state, legacy = j.state === 'interrupted' && !j.interruption && j.error === legacyInterruption;
                const wait = ['running', 'pausing', 'cancelling'].includes(j.state) && resourcePause(this.attemptFailure(j));
                if (wait) {
                    // The old service may have died between the worker's report and browser/lease teardown.
                    if (this.lifetimeActive(j)) {
                        if (j.state !== 'cancelling') { j.state = 'pausing'; j.stage = 'cleanup'; }
                        this.recoveringTimeouts.set(j.id, wait);
                    } else this.finishResourceWait(j, wait);
                }
                else if (['paused', 'queued'].includes(j.state) && j.pause?.code === RESOURCE_TIMEOUT && j.pause.inMemory === false) {
                    // A confirmed retry may have been queued, but never dispatch it silently after a restart.
                    j.state = j.stage = 'paused';
                }
                else if (j.state === 'paused' && j.pause?.code === 'MANUAL_PAUSE' && !j.pause.inMemory) { /* unstarted snapshot */ }
                else if (j.state === 'queued' && !j.pause?.inMemory) { j.state = j.stage = 'pending'; }
                else if (j.state !== 'pending' && !terminal.has(j.state)) {
                    recoverInterruption(j, options.previousServiceExit, false);
                }
                else if (legacy) recoverInterruption(j, options.previousServiceExit, true);
                this.jobs.push(j);
                if (j.state !== before || wait || legacy) this.persist(j);
            } catch (_) {}
        }
        this.jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        if (this.recoveringTimeouts.size) this.checkRecoveringTimeouts();
    }
    get active() { return this.workers.values().next().value || this.recoveringTimeouts.values().next().value || null; }
    executions() { return [...this.workers.values()].filter(w => w.slot != null); }
    saveControl() {
        const file = path.join(this.dir, 'control.json');
        atomicRecord(file, { paused: this.queuePaused });
    }
    location(job) { return path.join(this.dir, job.id); }
    lifetimeActive(job) {
        const lease = path.join(this.dir, '..', `.offline-lifetime-${job.id}.lock`);
        try {
            const { pid } = JSON.parse(fs.readFileSync(lease, 'utf8'));
            if (!Number.isSafeInteger(pid) || pid <= 0) return true;
            process.kill(pid, 0); return true; // read-only liveness check; never signal or remove an orphan
        } catch (error) { return !['ENOENT', 'ESRCH'].includes(error.code); }
    }
    finishResourceWait(job, wait) {
        if (job.state === 'cancelling') { job.state = job.stage = 'cancelled'; delete job.pause; }
        else { job.state = job.stage = 'paused'; job.pause = wait; }
        job.updatedAt = new Date().toISOString();
    }
    checkRecoveringTimeouts() {
        for (const [id, wait] of this.recoveringTimeouts) {
            const job = this.get(id);
            if (this.lifetimeActive(job)) continue;
            this.finishResourceWait(job, wait); this.persist(job); this.recoveringTimeouts.delete(id);
        }
        if (this.recoveringTimeouts.size) {
            setTimeout(() => this.checkRecoveringTimeouts(), 500).unref();
        } else this.pump();
    }
    attemptFailure(job) {
        if (!/^[a-f0-9]{32}$/.test(job.attemptId || '')) return null;
        try {
            const report = JSON.parse(fs.readFileSync(path.join(this.location(job), 'failure.json'), 'utf8'));
            return report?.attemptId === job.attemptId ? report : null;
        } catch (_) { return null; }
    }
    persist(job, options) { return this.store.save(job, options); }
    list() {
        const r = this.runtime();
        const key = job => `${job.eventId}:${job.fingerprint}`;
        const resolved = new Set(this.jobs.filter(job => !terminal.has(job.state) || job.state === 'complete').map(key));
        const lastFailure = new Map(this.jobs.filter(job => ['failed', 'interrupted'].includes(job.state)).map(job => [key(job), job.id]));
        const retryable = job => lastFailure.get(key(job)) === job.id && !resolved.has(key(job));
        const recent = new Set(this.jobs.slice(-100));
        return { available: r.available, missing: r.missing, experimental: true, manualStart: true,
            policyDefaults: policyDefaults(), policyBounds: policyBounds(), queueLimit: MAX_UNFINISHED_JOBS,
            speedModes: [...SPEED_MODES], defaultSpeedMode: 'low-load',
            concurrencyModes: [1, 2], defaultConcurrency: 2, activeWorkers: this.executions().length + this.recoveringTimeouts.size,
            manualPause: true, taskResourceImport: true, resourceTimeoutPause: true, queuePaused: this.queuePaused,
            parkedWorkers: [...this.workers.values()].filter(w => w.parked).length,
            verificationModes: [...VERIFICATION_MODES], defaultVerificationMode: 'auto',
            jobs: this.jobs.filter(j => !terminal.has(j.state) || recent.has(j) || retryable(j))
                .map(job => { const { fingerprint, attemptId, serviceSession, ...j } = job; return { ...j, retryable: retryable(job) }; }) };
    }
    submit(items) {
        if (!Array.isArray(items) || !items.length || items.length > MAX_SUBMIT_BATCH) throw new Error(`一次请提交 1～${MAX_SUBMIT_BATCH} 段剧情`);
        const r = this.runtime(); if (!r.available) throw new Error('缺少直出依赖：' + r.missing.join('、'));
        const parsed = items.map(validateRequest), ids = [];
        const active = this.jobs.filter(j => !terminal.has(j.state));
        const activeKeys = new Set(active.map(j => `${j.eventId}:${j.fingerprint}`));
        const newKeys = new Set(parsed.map(j => `${j.eventId}:${j.fingerprint}`).filter(key => !activeKeys.has(key)));
        if (active.length + newKeys.size > MAX_UNFINISHED_JOBS) throw new Error(`队列最多容纳 ${MAX_UNFINISHED_JOBS} 段未完成剧情`);
        for (const item of parsed) {
            const existing = this.jobs.find(j => !terminal.has(j.state) && j.eventId === item.eventId && j.fingerprint === item.fingerprint);
            if (existing) { ids.push(existing.id); continue; }
            const id = crypto.randomBytes(16).toString('hex');
            const job = { id, eventId: item.eventId, eventType: item.eventType, language: item.language,
                mode: item.mode, fingerprint: item.fingerprint, state: 'pending', stage: 'pending',
                createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
            fs.mkdirSync(this.location(job));
            fs.writeFileSync(path.join(this.location(job), item.eventId + '.json'), item.content);
            try { const names = resolveNames(this.root, job); job.displayTitle = names.title; job.displayGroup = names.folder; } catch (_) {}
            if (!this.persist(job, { retry: false })) throw new Error(job.persistenceWarning + ' 未加入任务。');
            this.jobs.push(job); ids.push(id);
        }
        return { ids, ...this.list() };
    }
    start(ids, settings, speedMode = 'low-load', concurrency = 1, verificationMode = 'auto') {
        if (!Array.isArray(ids) || !ids.length || ids.length > MAX_UNFINISHED_JOBS || new Set(ids).size !== ids.length) throw new Error('请勾选要导出的剧情');
        const jobs = ids.map(id => this.get(id));
        if (jobs.some(j => j.state !== 'pending')) throw new Error('部分剧情已开始或已移除，请刷新列表后重新选择');
        const r = this.runtime(); if (!r.available) throw new Error('缺少直出依赖：' + r.missing.join('、'));
        const memorySettings = validateSettings(settings);
        validateSpeedMode(speedMode);
        validateVerificationMode(verificationMode);
        if (![1, 2].includes(concurrency)) throw new Error('同时导出任务数只能为 1 或 2');
        let order = Math.max(0, ...this.jobs.map(j => j.startOrder || 0));
        for (const job of jobs) {
            job.state = job.stage = 'queued'; job.startOrder = ++order;
            job.settings = { ...memorySettings };
            job.speedMode = speedMode;
            job.concurrency = concurrency;
            job.verificationMode = verificationMode;
            job.updatedAt = new Date().toISOString(); this.persist(job);
        }
        this.pump(); return this.list();
    }
    async updateSettings(ids, settings) {
        if (!Array.isArray(ids) || !ids.length || ids.length > MAX_UNFINISHED_JOBS
            || new Set(ids).size !== ids.length) throw new Error('请选择要调整内存设置的任务');
        if (settings == null) throw new Error('请提供完整的直出内存设置');
        const jobs = ids.map(id => this.get(id));
        const memorySettings = validateSettings(settings);
        this.settingsUpdates = (this.settingsUpdates || 0) + 1;
        try {
        const runningJobs = jobs.filter(job => this.workers.has(job.id) && !terminal.has(job.state));
        // Validate all channels before sending any changes; then acknowledge each
        // independently. Never claim both workers changed after just one ACK.
        for (const running of runningJobs) {
            const active = this.workers.get(running.id);
            if (!active || active.job !== running || !active.child.connected)
                throw new Error('运行任务的控制通道不可用，内存设置未确认生效');
            if (active.pendingSettings) throw new Error('运行任务的上一项内存调整尚未确认');
            if (active.pendingResume) throw new Error('运行任务正在复检内存，请稍后调整设置');
            if (active.manualResumeToken) throw new Error('运行任务正在恢复断点，请稍后调整设置');
        }
        const results = await Promise.allSettled(runningJobs.map(async running => {
            const active = this.workers.get(running.id);
            const token = crypto.randomBytes(16).toString('hex');
            await new Promise((resolve, reject) => {
                const pending = { token, settings: memorySettings, resolve, reject, timer: null };
                active.pendingSettings = pending;
                const fail = error => {
                    if (active.pendingSettings !== pending) return;
                    clearTimeout(pending.timer); active.pendingSettings = null;
                    reject(error);
                };
                pending.timer = setTimeout(() => fail(new Error('运行进程未确认内存调整；请刷新任务状态后重试')), 2500);
                try {
                    active.child.send({ type: 'memory-settings', token, settings: memorySettings }, error => {
                        if (error) fail(new Error('运行进程未接收内存调整：' + error.message));
                    });
                } catch (error) { fail(new Error('无法调整运行任务内存：' + error.message)); }
            });
            if (!terminal.has(running.state) && running.state !== 'cancelling') {
                running.settings = { ...memorySettings }; running.updatedAt = new Date().toISOString(); this.persist(running);
            }
        }));
        const rejected = results.filter(result => result.status === 'rejected');
        if (rejected.length) throw new Error('部分运行任务未确认调整；已确认的任务设置已保存，请刷新核对。' + rejected.map(r => r.reason.message).join('；'));
        const updatedIds = [], ignoredIds = [];
        for (const job of jobs) {
            if (!['queued', 'running', 'paused', 'pausing', 'resuming'].includes(job.state)) { ignoredIds.push(job.id); continue; }
            job.settings = { ...memorySettings }; job.updatedAt = new Date().toISOString();
            this.persist(job); updatedIds.push(job.id);
        }
        return { updatedIds, ignoredIds, ...this.list() };
        } finally { this.settingsUpdates--; this.pump(); }
    }
    pump() {
        if (!this.workers.size && this.groupLease) { this.groupLease(); this.groupLease = null; }
        if (this.settingsUpdates || this.queuePaused || this.schedulingHold || this.recoveringTimeouts.size) return;
        const executing = this.executions();
        if (executing.length >= 2 || executing.some(w => ['paused', 'cancelling'].includes(w.job.state) || w.job.concurrency !== 2)) return;
        const job = this.jobs.filter(j => j.state === 'queued').sort((a, b) => (a.startOrder || 0) - (b.startOrder || 0))[0]; if (!job) return;
        if (executing.length && job.concurrency !== 2) return;
        const slot = [1, 2].find(value => !executing.some(w => w.slot === value));
        const parked = this.workers.get(job.id);
        if (parked) {
            if (!parked.parked || !parked.child.connected) return;
            parked.slot = slot;
            parked.manualResumeToken = crypto.randomBytes(16).toString('hex');
            job.state = job.stage = 'resuming'; this.persist(job);
            const failed = error => {
                if (!error || !parked.manualResumeToken) return;
                if (job.state === 'cancelling' || terminal.has(job.state)) return;
                parked.manualResumeToken = null; parked.slot = null;
                job.state = job.stage = 'paused';
                job.pause.reason = '断点继续指令未送达：' + error.message;
                this.persist(job); this.pump();
            };
            try { parked.child.send({ type: 'manual-resume', requestId: parked.manualResumeToken, slot }, failed); }
            catch (error) { failed(error); }
            this.pump(); return;
        }
        job.attemptId = crypto.randomBytes(16).toString('hex');
        if (this.serviceSession) job.serviceSession = this.serviceSession;
        delete job.pause; delete job.progress;
        job.state = 'running'; job.stage = 'preflight';
        if (!this.persist(job)) {
            job.error = job.persistenceWarning + ' 未启动这篇直出。';
            job.state = job.stage = 'failed'; this.persist(job); return this.pump();
        }
        const r = this.runtime(), dir = this.location(job);
        let child;
        try {
            this.groupLease ||= acquireExportGroup(this.root);
            child = this.fork(path.join(this.root, 'experiments/offline-export/run.cjs'), [path.join(dir, job.eventId + '.json'), job.mode], {
                cwd: this.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
                env: { ...process.env, ...r.env, SSV_PROOF_JOB_ID: job.id, SSV_PROOF_ATTEMPT_ID: job.attemptId, SSV_PROOF_LANGUAGE: job.language,
                    SSV_PROOF_SLOT: String(slot), SSV_PROOF_QUEUE_TOKEN: this.groupLease.token,
                    SSV_PROOF_CLEANUP: '1', SSV_PROOF_DIAGNOSTICS: '0', SSV_PROOF_FAST_PREROLL: '1',
                    SSV_PROOF_SPEED_MODE: job.speedMode || 'low-load',
                    SSV_PROOF_VERIFICATION: job.verificationMode || 'auto',
                    SSV_PROOF_WALL_FPS: job.speedMode === 'high-speed' ? '60' : '18',
                    SSV_PROOF_MEMORY_MIB: String(job.settings.memoryMiB),
                    SSV_PROOF_RESERVE_MIB: String(job.settings.reserveMiB) },
            });
        } catch (error) { job.state = 'failed'; job.error = error.message; this.persist(job); return this.pump(); }
        const active = { job, child, slot, pendingSettings: null, pendingResume: null, resumeRequestIds: new Set() };
        this.workers.set(job.id, active); let tail = '', timer;
        const log = fs.createWriteStream(path.join(dir, 'worker.log'));
        // Logging is ancillary: e.g. ENOSPC on this stream must not emit an
        // unhandled 'error' and take down the service and the sibling worker.
        const logFailure = e => {
            job.workLogWarning = '本篇运行日志写入或读取失败（' + errorCode(e) + '）；详细记录可能不完整。';
            this.persist(job, {progress: true});
        };
        log.on('error', logFailure);
        child.stdout.on('error', logFailure); child.stderr.on('error', logFailure);
        const append = data => {
            tail = (tail + data.toString()).slice(-4000);
            if (!log.destroyed && !log.writableEnded) log.write(data);
        };
        child.stdout.on('data', append); child.stderr.on('data', append);
        child.on('message', m => {
            if (this.workers.get(job.id) !== active) return;
            if (m?.type === 'resource-timeout') {
                // Notice only. The worker may still own its browser/slot/files while it shuts down.
                active.resourcePause = resourcePause({ phase: 'preflight', ...m, code: RESOURCE_TIMEOUT });
                return;
            }
            if (m?.type === 'manual-paused' && m.requestId === active.manualPauseToken) {
                active.manualPauseToken = null; active.parked = true;
                if (job.state !== 'cancelling') {
                    active.slot = null;
                    job.state = job.stage = 'paused';
                    job.pause = { code: 'MANUAL_PAUSE', inMemory: true, stage: m.phase,
                        reason: '已保留当前进度并释放运行名额。继续时从断点恢复；请勿退出后台服务。',
                        since: new Date().toISOString() };
                    job.updatedAt = new Date().toISOString(); this.persist(job);
                    if (active.resumeAfterPause && !this.queuePaused) {
                        active.resumeAfterPause = false;
                        job.state = job.stage = 'queued'; this.persist(job);
                    }
                }
                this.pump(); return;
            }
            if (m?.type === 'manual-resume-result' && m.requestId === active.manualResumeToken) {
                active.manualResumeToken = null;
                if (job.state === 'cancelling') return;
                if (m.resumed === true) {
                    active.parked = false;
                    job.state = 'running'; job.stage = job.pause?.stage || 'preflight'; delete job.pause;
                    this.persist(job);
                    if (this.queuePaused || active.pauseAfterResume) {
                        active.pauseAfterResume = false; this.pause(job.id);
                    }
                } else {
                    active.pauseAfterResume = false;
                    active.slot = null;
                    job.state = job.stage = 'paused';
                    job.pause.reason = '断点已保留，安全复检未通过：' + String(m.reason || '请清理内存后再继续');
                    this.persist(job);
                }
                this.pump(); return;
            }
            const pending = active.pendingSettings;
            if (pending && m?.token === pending.token
                && (m.type === 'memory-settings-ack' || m.type === 'memory-settings-rejected')) {
                clearTimeout(pending.timer); active.pendingSettings = null;
                if (m.type === 'memory-settings-ack' && m.settings?.memoryMiB === pending.settings.memoryMiB
                    && m.settings?.reserveMiB === pending.settings.reserveMiB) pending.resolve();
                else if (m.type === 'memory-settings-ack') pending.reject(new Error('运行进程返回的内存设置与请求不一致'));
                else pending.reject(new Error('运行进程拒绝内存调整：' + (m.error || '未知原因')));
                return;
            }
            if (m?.type === 'memory-pause') {
                if (job.state === 'cancelling') return;
                job.state = job.stage = 'paused';
                job.pause = {
                    code: 'MEMORY_BUDGET_PAUSE',
                    reason: String(m.message || m.reason || '系统可用内存不足，已暂停当前任务。'),
                    stage: String(m.phase || 'memory'),
                    details: { requiredMiB: Number.isFinite(m.requiredMiB) ? m.requiredMiB : null },
                    since: new Date().toISOString(),
                };
                job.updatedAt = new Date().toISOString(); this.persist(job);
                return;
            }
            const resume = active.pendingResume;
            if (m?.type === 'memory-resume-result' && active.resumeRequestIds.has(m.requestId)) {
                // A slow Windows memory sample can outlive the HTTP request.
                // A late, authenticated child ACK must still reconcile persisted
                // state, or the UI could show "paused" while frames are encoding.
                active.resumeRequestIds.delete(m.requestId);
                const resumed = m.resumed === true;
                const completeRequest = resume && resume.requestId === m.requestId;
                if (completeRequest) { clearTimeout(resume.timer); active.pendingResume = null; }
                if (job.state === 'cancelling') {
                    if (completeRequest && !resume.timedOut) resume.reject(new Error('任务已取消，无法继续'));
                    return;
                }
                if (resumed) {
                    job.state = active.manualPauseToken ? 'pausing' : 'running';
                    job.stage = active.manualPauseToken ? 'pausing' : job.pause?.stage || job.progress?.stage || 'preflight';
                    delete job.pause;
                } else if (job.state === 'paused') {
                    job.pause = { ...(job.pause || {}), code: 'MEMORY_BUDGET_PAUSE',
                        reason: String(m.message || m.reason || job.pause?.reason || '内存仍不足，任务保持暂停。') };
                }
                job.updatedAt = new Date().toISOString(); this.persist(job);
                if (completeRequest && !resume.timedOut) resume.resolve({ resumed,
                    reason: resumed ? undefined : job.pause?.reason });
                if (resumed) {
                    if (this.queuePaused && job.state === 'running') this.pause(job.id);
                    this.pump();
                }
                return;
            }
            if (m?.type !== 'progress') return;
            const { type, outputPath, ...progress } = m;
            job.progress = progress; if (!['cancelling', 'paused', 'pausing', 'resuming'].includes(job.state)) job.stage = progress.stage;
            job.updatedAt = new Date().toISOString(); this.persist(job, {progress: true});
        });
        child.on('error', error => { tail += '\n' + error.message; });
        child.once('close', (code, signal) => {
            if (active.pendingSettings) {
                clearTimeout(active.pendingSettings.timer);
                active.pendingSettings.reject(new Error('运行进程已结束，内存调整未确认生效'));
                active.pendingSettings = null;
            }
            if (active.pendingResume) {
                clearTimeout(active.pendingResume.timer);
                if (!active.pendingResume.timedOut)
                    active.pendingResume.reject(new Error('运行进程已结束，内存复检未完成'));
                active.pendingResume = null;
            }
            clearTimeout(timer); log.end();
            const video = path.join(dir, `${job.eventId}.offline.mp4`);
            const failure = this.attemptFailure(job);
            const wait = Number.isInteger(code) && code !== 0 && (failure ? resourcePause(failure) : active.resourcePause);
            const phaseAtExit = lastPhase(job);
            job.state = job.state === 'cancelling' ? 'cancelled' : wait ? 'paused' : code === 0 && fs.existsSync(video) ? 'complete' : 'failed';
            job.stage = job.state; job.updatedAt = new Date().toISOString();
            delete job.pause;
            if (job.state === 'complete') {
                try {
                    const check = JSON.parse(fs.readFileSync(path.join(dir, 'verification-report.json'), 'utf8'));
                    job.verification = { mode: check.mode, requestedMode: check.requestedMode, upgraded: check.upgraded === true,
                        reasons: Array.isArray(check.reasons) ? check.reasons : [], passed: check.passed === true };
                } catch (_) {}
                job.outputUrl = `/exports/offline-jobs/${job.id}/${job.eventId}.offline.mp4`;
                job.outputPath = video;
                try { Object.assign(job, publishVideo(this.root, job, video)); }
                catch (error) { job.namingWarning = '按名称整理失败，成片仍保留在任务目录：' + error.message; }
                try { job.cleanupWarning = JSON.parse(fs.readFileSync(path.join(dir, 'cleanup-warning.json'), 'utf8')).message; } catch (_) {}
            } else if (job.state === 'paused') {
                job.pause = wait;
            } else if (job.state === 'failed') {
                const exitCode = Number.isSafeInteger(code) ? code : null;
                const exitSignal = /^SIG[A-Z0-9]{1,15}$/.test(signal || '') ? signal : null;
                job.workerExit = { exitCode, signal: exitSignal, lastPhase: phaseAtExit, at: job.updatedAt };
                job.error = failure?.message || ('本篇导出进程已退出（' + (exitCode != null ? '退出码 ' + exitCode : '未报告退出码')
                    + (exitSignal ? '，信号 ' + exitSignal : '') + '），最后记录：' + phaseAtExit + '。'
                    + (tail.trim() ? '\n运行日志末尾：' + tail.trim().slice(-1100) : '未留下具体失败报告。'));
            }
            // Forced termination can leave only disposable partials. Never
            // remove source snapshots, final outputs or cached assets here.
            try { const { cleanup } = require('./cleanup.cjs');
                if (job.state !== 'complete' && !fs.existsSync(path.join(dir, 'cleanup-report.json'))) cleanup(dir, { success: false, managed: true }); }
            catch (e) { job.cleanupWarning = e.message; }
            const recorded = this.persist(job);
            if (recorded && job.state === 'complete' && job.outputPath !== video) {
                // The named file exists and its location is persisted before
                // retiring this worker-owned intermediate name.
                try { fs.unlinkSync(video); }
                catch (error) { job.namingWarning = '成片已整理，任务目录中的重复文件未能清理：' + error.message; this.persist(job); }
            }
            this.workers.delete(job.id); this.pump();
        });
        active.cancel = () => {
            if (child.connected) child.send({ type: 'cancel' });
            timer = setTimeout(() => this.kill(child), 30000); timer.unref?.();
        };
        this.pump();
    }
    get(id) {
        if (!/^[a-f0-9]{32}$/.test(id || '')) throw new Error('任务编号无效');
        const job = this.jobs.find(j => j.id === id); if (!job) throw new Error('找不到该任务'); return job;
    }
    retry(id) {
        const job = this.get(id);
        if (!['failed', 'interrupted'].includes(job.state)) throw new Error('只有失败或中断的任务可以重新加入');
        const content = fs.readFileSync(path.join(this.location(job), job.eventId + '.json'), 'utf8');
        taskResources.validateImports(this.root, job);
        const result = this.submit([{ eventId: job.eventId, eventType: job.eventType, language: job.language, mode: job.mode, content }]);
        taskResources.inheritImports(this.root, job, this.get(result.ids[0]));
        return result;
    }
    resources(id) { const job = this.get(id); return taskResources.listResources(this.root, job, this.workers.has(id)); }
    importResource(id, relative, stagingId) {
        const job = this.get(id);
        return taskResources.importResource(this.root, job, relative, stagingId, this.workers.has(id), this.runtime().env);
    }
    async resume(id) {
        const job = this.get(id);
        if (job.state === 'paused' && ['MANUAL_PAUSE', RESOURCE_TIMEOUT].includes(job.pause?.code)) {
            if (this.queuePaused) throw new Error('队列已全部暂停，请先点击“全部开始”');
            if (job.pause.code === RESOURCE_TIMEOUT) {
                if (this.workers.has(id)) throw new Error('资源任务尚未释放运行进程，请稍后重试');
                const r = this.runtime(); if (!r.available) throw new Error('缺少直出依赖：' + r.missing.join('、'));
            }
            job.state = job.stage = 'queued';
            job.startOrder = Math.max(0, ...this.jobs.map(j => j.startOrder || 0)) + 1;
            job.updatedAt = new Date().toISOString();
            this.persist(job); this.pump();
            return { queued: true, ...this.list() };
        }
        if (this.queuePaused) throw new Error('队列已全部暂停，请先点击“全部开始”');
        if (job.state !== 'paused') throw new Error('只有因内存安全预算暂停的任务可以继续');
        const active = this.workers.get(id);
        if (!active || active.job !== job || !active.child.connected)
            throw new Error('暂停任务的运行进程不可用，请刷新状态');
        if (active.pendingResume) throw new Error('上一次内存复检尚未完成');
        if (active.pendingSettings) throw new Error('内存设置尚未确认，请稍后再试');
        const requestId = crypto.randomBytes(16).toString('hex');
        const result = await new Promise((resolve, reject) => {
            const pending = { requestId, resolve, reject, timer: null, timedOut: false };
            active.pendingResume = pending;
            const fail = error => {
                if (active.pendingResume !== pending) return;
                clearTimeout(pending.timer); active.pendingResume = null; reject(error);
            };
            pending.timer = setTimeout(() => {
                // The HTTP caller must not wait forever, but the worker may
                // still be sampling memory. Keep this token in flight so a
                // second click cannot queue a duplicate wake-up.
                pending.timedOut = true;
                reject(new Error('内存复检仍在进行，请等待状态更新后重试'));
            }, this.resumeAckTimeoutMs);
            try {
                active.resumeRequestIds.add(requestId);
                active.child.send({ type: 'memory-resume', requestId }, error => {
                    if (error) {
                        active.resumeRequestIds.delete(requestId);
                        fail(new Error('无法向运行进程发送继续指令：' + error.message));
                    }
                });
            } catch (error) {
                active.resumeRequestIds.delete(requestId);
                fail(new Error('无法继续任务：' + error.message));
            }
        });
        return { ...result, ...this.list() };
    }
    pause(id) {
        const job = this.get(id), active = this.workers.get(id);
        if (active) active.resumeAfterPause = false;
        if (terminal.has(job.state) || ['pending', 'paused', 'pausing', 'cancelling'].includes(job.state)) return this.list();
        if (job.state === 'resuming') { active.pauseAfterResume = true; return this.list(); }
        if (job.state === 'queued') {
            job.state = job.stage = 'paused';
            job.pause = { ...(job.pause || {}), code: 'MANUAL_PAUSE', inMemory: !!active,
                reason: active ? '断点已保留，暂不参与调度。' : '已暂停排队，尚未开始生成。', since: new Date().toISOString() };
        } else {
            if (!active?.child.connected) throw new Error('任务控制通道不可用，未暂停');
            const requestId = crypto.randomBytes(16).toString('hex');
            active.manualPauseToken = requestId;
            job.state = job.stage = 'pausing';
            const failed = error => {
                if (!error || active.manualPauseToken !== requestId) return;
                active.manualPauseToken = null;
                if (job.state === 'pausing') {
                    job.state = 'running'; job.stage = job.progress?.stage || 'preflight';
                    job.controlError = '暂停指令未送达：' + error.message; this.persist(job);
                }
            };
            try { active.child.send({ type: 'manual-pause', requestId }, failed); } catch (error) { failed(error); }
        }
        job.updatedAt = new Date().toISOString(); this.persist(job); this.pump();
        return this.list();
    }
    pauseAll() {
        this.queuePaused = true; this.saveControl();
        for (const worker of this.workers.values()) worker.resumeAfterPause = false;
        for (const job of this.jobs) if (['queued', 'running', 'resuming'].includes(job.state)) this.pause(job.id);
        return this.list();
    }
    async startAll(settings, speedMode = 'low-load', concurrency = 1, verificationMode = 'auto') {
        if (this.schedulingHold) throw new Error('全部开始的安全复检仍在进行，请稍候');
        // Validate everything before clearing the persistent dispatch stop.
        const memorySettings = validateSettings(settings);
        validateSpeedMode(speedMode); validateVerificationMode(verificationMode);
        if (![1, 2].includes(concurrency)) throw new Error('同时导出任务数只能为 1 或 2');
        const r = this.runtime(); if (!r.available) throw new Error('缺少直出依赖：' + r.missing.join('、'));
        this.schedulingHold = true;
        const errors = [];
        try {
            this.queuePaused = false; this.saveControl();
            const ids = this.jobs.filter(j => j.state === 'pending').map(j => j.id);
            if (ids.length) this.start(ids, memorySettings, speedMode, concurrency, verificationMode);
            const safetyChecks = [];
            for (const job of this.jobs) {
                if (job.state === 'paused' && job.pause?.code === 'MANUAL_PAUSE') {
                    job.state = job.stage = 'queued'; this.persist(job);
                } else if (job.state === 'paused' && job.pause?.code !== RESOURCE_TIMEOUT) {
                    safetyChecks.push(this.resume(job.id).catch(error => errors.push(job.eventId + '：' + error.message)));
                } else if (job.state === 'pausing' && this.workers.has(job.id)) {
                    this.workers.get(job.id).resumeAfterPause = true;
                } else if (job.state === 'resuming') {
                    this.workers.get(job.id).pauseAfterResume = false;
                }
            }
            await Promise.all(safetyChecks);
        } finally { this.schedulingHold = false; this.pump(); }
        return { controlErrors: errors, ...this.list() };
    }
    cancel(id) {
        const job = this.get(id);
        if (terminal.has(job.state) || job.state === 'cancelling') return this.list();
        if (this.recoveringTimeouts.has(id)) job.state = job.stage = 'cancelling';
        else if (!this.workers.has(id)) { job.state = job.stage = 'cancelled'; delete job.pause; }
        else {
            const active = this.workers.get(id);
            job.state = job.stage = 'cancelling';
            if (active?.pendingResume) {
                clearTimeout(active.pendingResume.timer);
                if (!active.pendingResume.timedOut)
                    active.pendingResume.reject(new Error('任务已取消，内存复检终止'));
                active.pendingResume = null;
            }
            active?.cancel();
        }
        job.updatedAt = new Date().toISOString(); this.persist(job); this.pump(); return this.list();
    }
    open(id) {
        const job = this.get(id); if (job.state !== 'complete') throw new Error('视频尚未完成');
        const directory = job.outputPath ? path.dirname(job.outputPath) : this.location(job);
        checkedDirectory(path.join(this.root, 'exports'), directory);
        if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) throw new Error('输出目录已不存在');
        // The interactive workshop host opens Explorer, not this detached worker.
        // Returning a target is not a claim that Windows opened it successfully.
        return { directory };
    }
    openRoot() {
        const directory = checkedDirectory(path.join(this.root, 'exports'), path.join(this.root, 'exports/offline-videos'));
        fs.mkdirSync(directory, { recursive: true });
        return { directory };
    }
}
module.exports = { ExportQueue, validateRequest, validateSettings, policyDefaults, policyBounds, runtime };
