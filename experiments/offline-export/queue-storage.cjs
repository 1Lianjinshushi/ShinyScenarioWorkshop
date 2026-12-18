'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

// Never truncate a known-good state. Each writer owns its temporary file;
// a failed rename (e.g. a Windows sharing violation) leaves the old JSON valid.
function atomicRecord(file, value) {
    const tmp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    let fd, ownTemp = false;
    try {
        fd = fs.openSync(tmp, 'wx'); ownTemp = true;
        try { fs.writeFileSync(fd, JSON.stringify(value, null, 2)); }
        finally { fs.closeSync(fd); fd = undefined; }
        // On Windows even a completed scanner/read handle can briefly prevent
        // replacement. Give the *same* completed temp a short bounded retry
        // before failing a critical start record; never truncate the old file.
        for (let n=0; ; n++) {
            try { fs.renameSync(tmp, file); break; }
            catch (e) {
                if (process.platform !== 'win32' || n >= 2 || !['EPERM','EACCES','EBUSY'].includes(e.code)) throw e;
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, n === 0 ? 5 : 15);
            }
        }
        ownTemp = false;
    } finally {
        if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
        if (ownTemp) try { fs.unlinkSync(tmp); } catch (_) {}
    }
}
function errorCode(error) {
    return /^[A-Z][A-Z0-9_]{0,39}$/.test(error?.code || '') ? error.code : 'IO_ERROR';
}
class JobStore {
    constructor(fileFor, options = {}) {
        this.fileFor = fileFor; this.write = options.write || atomicRecord;
        this.pending = new Map();
        this.retryDelays = options.retryDelays || [150, 500, 1500, 4000, 12000, 30000];
        this.now = options.now || Date.now;
        this.reprobeMs = options.reprobeMs ?? 60000;
    }
    // A progress callback must never throw a disk error up into the queue
    // service. Retry only the newest in-memory state, never an old queued JSON.
    save(job, { progress = false, retry = true } = {}) {
        const current = this.pending.get(job.id);
        // Once the short retry series is exhausted, a long render must still
        // recover if the disk becomes writable later. Probe on progress only,
        // at most once per minute; do not leave a perpetual timer behind.
        if (progress && current && (current.timer || this.now() < current.reprobeAt)) return false;
        if (current?.timer) clearTimeout(current.timer);
        const { persistenceWarning, ...record } = job;
        try {
            this.write(this.fileFor(job), record);
            this.pending.delete(job.id); delete job.persistenceWarning;
            return true;
        } catch (error) {
            const code = errorCode(error), attempts = (current?.attempts || 0) + 1;
            job.lastPersistenceIssue = { at: new Date().toISOString(), code };
            job.persistenceWarning = '任务状态暂未写入磁盘（' + code + '）；请检查磁盘空间、目录权限或文件占用。';
            const next = { attempts, reprobeAt: this.now() + this.reprobeMs };
            if (retry && attempts <= this.retryDelays.length) {
                next.timer = setTimeout(() => this.save(job), this.retryDelays[attempts - 1]); next.timer.unref();
            }
            if (retry) this.pending.set(job.id, next); else this.pending.delete(job.id);
            return false;
        }
    }
}
module.exports = { atomicRecord, errorCode, JobStore };
