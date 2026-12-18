// Lightweight timed-callback scheduler driven by AdvPlayer.update(delta).
// Mirrors the original game's schedule helper: register(callback, ms),
// completeAll(), update(delta) — delta in PIXI ticker units (~16.67ms at 60fps).
class Schedule {
    constructor() {
        this._events = [];   // { fn, remaining }
    }

    get hasEvents() { return this._events.length > 0; }

    register(fn, ms) {
        if (typeof fn !== 'function') return;
        const event = { fn, remaining: Math.max(0, ms || 0) };
        this._events.push(event);
        return () => {
            event.cancelled = true;
            const i = this._events.indexOf(event);
            if (i >= 0) this._events.splice(i, 1);
        };
    }

    cancelAll() {
        this._events.length = 0;
    }

    completeAll() {
        // A callback can enter a new row. Never drain its fresh timers too.
        for (const event of this._events.splice(0)) {
            if (event.cancelled) continue;
            try {
                event.fn();
            } catch (err) {
                console.error('[Schedule] callback failed', err);
                throw err;
            }
        }
    }

    update(deltaTicks) {
        if (this._events.length === 0) return;
        const deltaMs = deltaTicks * (1000 / 60);
        const ready = [];
        this._events = this._events.filter(e => {
            e.remaining -= deltaMs;
            if (e.remaining <= 0) { ready.push(e); return false; }
            return true;
        });
        ready.forEach(e => {
            if (e.cancelled) return;
            try {
                e.fn();
            } catch (err) {
                console.error('[Schedule] callback failed', err);
                throw err;
            }
        });
    }

    destroy() {
        this._events.length = 0;
    }
}
