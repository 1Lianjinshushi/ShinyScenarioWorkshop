'use strict';

// Pause the deterministic producer, not its virtual clock or encoded output.
// Critical sections finish before parking so no shared allocation/cache lease
// or running FFmpeg command can strand the next task.
class ManualPause {
    constructor({ check, park, unpark, notify }) {
        Object.assign(this, { check, park, unpark, notify });
        this.depth = 0; this.requested = null; this.waiter = null;
        this.cancelled = false; this.parked = false;
    }
    request(requestId) {
        if (this.requested || this.cancelled || !/^[a-f0-9]{32}$/.test(requestId || '')) return false;
        this.requested = requestId;
        return true;
    }
    resume(requestId, slot) {
        if (!this.parked || !this.waiter || !/^[a-f0-9]{32}$/.test(requestId || '') || ![1, 2].includes(slot)) return false;
        const wake = this.waiter; this.waiter = null; wake({ requestId, slot });
        return true;
    }
    cancel() {
        this.cancelled = true;
        const wake = this.waiter; this.waiter = null; wake?.({ cancelled: true });
    }
    async critical(work) {
        this.depth++;
        try { return await work(); } finally { this.depth--; }
    }
    async checkpoint(phase) {
        if (this.cancelled) throw new Error('Export cancelled');
        if (!this.requested || this.depth) return;
        const pauseId = this.requested;
        // Register the wait first so a fast parent resume cannot be lost.
        const wait = () => new Promise(resolve => { this.waiter = resolve; });
        let next = wait();
        await this.park();
        this.parked = true;
        this.notify({ type: 'manual-paused', requestId: pauseId, phase });
        try {
            for (;;) {
                const signal = await next;
                if (this.cancelled || signal.cancelled) throw new Error('Export cancelled');
                next = wait();
                try {
                    await this.check();
                    if (this.cancelled) throw new Error('Export cancelled');
                    await this.unpark(signal.slot);
                    if (this.cancelled) throw new Error('Export cancelled');
                } catch (error) {
                    if (this.cancelled || error.fatal) throw error;
                    this.notify({ type: 'manual-resume-result', requestId: signal.requestId,
                        resumed: false, reason: error.message });
                    continue;
                }
                this.requested = null; this.parked = false; this.waiter = null;
                this.notify({ type: 'manual-resume-result', requestId: signal.requestId, resumed: true, phase });
                return;
            }
        } finally { this.waiter = null; }
    }
}
module.exports = { ManualPause };
