// Share build only. This collector has no reporting endpoint; all data stays on loopback.
(() => {
    'use strict';
    if (!window.SSV_SHARE_FEEDBACK || window.SSVFeedbackCapture || location.protocol !== 'http:'
        || !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;
    const prefix = 'ssv.share.feedback.v1.', stateKey = prefix + 'session';
    const windowMs = 15 * 60000, retainMs = 24 * 3600000;
    // No messages, URLs, filenames, stacks, identifiers or opaque upstream error codes.
    const rules = new Map();
    function allow(area, code, stages) {
        for (const stage of stages.split(' ')) rules.set([area, code, stage].join('/'), { area, code, stage });
    }
    allow('workshop', 'SSV-WS-REQUEST', 'library resources service');
    allow('workshop', 'SSV-WS-CACHE', 'resources');
    allow('text-pack', 'SSV-TXT-REQUEST', 'extract zip archive');
    allow('text-pack', 'SSV-TXT-EXTRACT', 'extract group');
    allow('text-pack', 'SSV-TXT-PARTIAL', 'group');
    allow('text-pack', 'SSV-TXT-ZIP', 'zip');
    allow('translation', 'SSV-TR-REQUEST', 'save archive speaker');
    allow('translation', 'SSV-TR-SAVE', 'save');
    allow('translation', 'SSV-TR-IMPORT', 'csv batch');
    allow('translation', 'SSV-TR-BUILD', 'merge');
    allow('translation', 'SSV-TR-PREVIEW', 'preview editor');
    allow('export', 'SSV-EXP-REQUEST', 'submit queue control resource');
    allow('export', 'SSV-EXP-SUBMIT', 'submit');
    allow('export', 'SSV-EXP-CONTROL', 'control');
    const phases = 'job preflight preroll runtime-file runtime-tool resource-check resource-shared resource-download font-decode image-decode movie-decode audio-context audio-cache audio-decode audio-cache-read audio-cache-write audio-transfer encoder-support render rendering audio finalize encode mux verify verification final-check cleanup';
    allow('export', 'SSV-EXP-FAILED', phases);
    allow('export', 'SSV-EXP-INTERRUPTED', phases);
    allow('export', 'SSV-EXP-TIMEOUT', 'resource-download');
    allow('export', 'SSV-EXP-MEMORY', 'job');
    allow('player', 'SSV-PLAY-LOAD', 'index');
    for (const area of ['workshop', 'player', 'export']) allow(area, 'SSV-JS-ERROR', 'runtime promise');
    let storageReady = true, timer, current = null;
    const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { storageReady = false; return null; } };
    const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { storageReady = false; } };
    const del = k => { try { localStorage.removeItem(k); } catch (_) { storageReady = false; } };
    const signal = () => { try { window.dispatchEvent(new Event('ssv-feedback-changed')); } catch (_) {} };
    const validSession = v => v && Number.isSafeInteger(v.start) && v.start > 0
        && /^[a-f0-9]{32}$/.test(v.id) && typeof v.stopped === 'boolean';
    const active = v => validSession(v) && !v.stopped && Date.now() >= v.start && Date.now() < v.start + windowMs;
    const slot = key => prefix + 'event.' + key;
    const validExit = n => Number.isInteger(n) && n >= -2147483648 && n <= 4294967295;
    const purge = () => { del(stateKey); for (const key of rules.keys()) del(slot(key)); };
    function sync() {
        current = read(stateKey);
        if (!validSession(current)) { current = null; return; }
        if (Date.now() >= current.start + retainMs) { purge(); current = null; }
    }
    function arm() {
        clearTimeout(timer);
        if (!current) return;
        const next = current.start + (active(current) ? windowMs : retainMs);
        timer = setTimeout(() => { sync(); arm(); signal(); }, Math.min(retainMs, Math.max(1, next - Date.now())));
    }
    function snapshot() {
        sync();
        const events = [];
        if (current) for (const [key, fields] of rules) {
            const e = read(slot(key));
            if (e?.id !== current.id || !Number.isSafeInteger(e.ms) || e.ms < 0 || e.ms >= windowMs) continue;
            events.push({ ...fields, elapsedMs:e.ms, ...(Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? { status:e.status } : {}),
                ...(fields.area === 'export' && ['SSV-EXP-FAILED','SSV-EXP-INTERRUPTED'].includes(fields.code) && validExit(e.exitCode) ? { exitCode:e.exitCode } : {}) });
        }
        return { available:storageReady, active:!!active(current), startedAt:current?.start || 0,
            expiresAt:current ? current.start + windowMs : 0, events:events.sort((a,b) => a.elapsedMs - b.elapsedMs).slice(-32) };
    }
    function start() {
        sync();
        if (active(current)) return snapshot();
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2, '0')).join('');
        purge(); current = { id, start:Date.now(), stopped:false }; put(stateKey, current);
        arm(); signal(); return snapshot();
    }
    function stop() {
        sync(); if (current && !current.stopped) { current.stopped = true; put(stateKey, current); }
        arm(); signal(); return snapshot();
    }
    function clear() { purge(); current = null; arm(); signal(); return snapshot(); }
    function record(area, code, stage, status, token, exitCode) {
        if (!active(current)) return;
        const key = [area, code, stage].join('/'); if (!rules.has(key)) return;
        // Read the switch again before writing: a sibling tab might already have stopped capture.
        const previousId = current.id;
        sync(); if (!active(current) || current.id !== previousId || token && token !== current.id) return;
        const k = slot(key), previous = read(k);
        const safeStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 0;
        // One fixed slot per known type/phase. Independent tabs cannot erase other types.
        const safeExit = area === 'export' && ['SSV-EXP-FAILED','SSV-EXP-INTERRUPTED'].includes(code) && validExit(exitCode) ? exitCode : undefined;
        if (previous?.id === current.id && (!safeStatus || previous.status === safeStatus) && (safeExit === undefined || previous.exitCode === safeExit)) return;
        put(k, { id:current.id, ms:Date.now()-current.start, status:safeStatus, exitCode:safeExit }); signal();
    }
    function observeJob(job) {
        if (!active(current) || !job) return;
        const stamp = Date.parse(job.updatedAt);
        // Polls include old failures. Never infer a fresh failure simply from its presence.
        if (!(stamp >= current.start && stamp <= Date.now() + 1000)) return;
        if (job.state === 'paused') {
            if (job.pause?.code === 'RESOURCE_TIMEOUT') record('export', 'SSV-EXP-TIMEOUT', 'resource-download');
            if (job.pause?.code === 'MEMORY_BUDGET_PAUSE') record('export', 'SSV-EXP-MEMORY', 'job');
            return;
        }
        const code = job.state === 'failed' ? 'SSV-EXP-FAILED' : job.state === 'interrupted' ? 'SSV-EXP-INTERRUPTED' : '';
        if (!code) return;
        const phase = [job.workerExit?.lastPhase, job.interruption?.lastPhase, job.progress?.preflightPhase, job.progress?.stage, job.stage]
            .find(value => rules.has('export/' + code + '/' + value)) || 'job';
        record('export', code, phase, 0, null, job.workerExit?.exitCode);
    }
    const routes = new Map();
    function route(paths, area, code, stage) { for (const path of paths.split(' ')) routes.set('/api/' + path, [area, code, stage]); }
    route('state', 'workshop', 'SSV-WS-REQUEST', 'service');
    route('game-update-monitor scenario-library-labels game-update-catalog-check scenario-types', 'workshop', 'SSV-WS-REQUEST', 'library');
    route('resource-cache-status cache-resource request-official-card-resource', 'workshop', 'SSV-WS-REQUEST', 'resources');
    route('export-scenario-group', 'text-pack', 'SSV-TXT-REQUEST', 'zip');
    route('save-export', 'text-pack', 'SSV-TXT-REQUEST', 'archive');
    route('save-translation', 'translation', 'SSV-TR-REQUEST', 'save');
    route('speakers', 'translation', 'SSV-TR-REQUEST', 'speaker');
    for (const p of ['jobs','start','resume','retry','cancel','pause','pause-all','start-all','remove']) {
        route('offline-export/' + p, 'export', 'SSV-EXP-REQUEST', p === 'jobs' ? 'queue' : 'control');
    }
    // Observe only failed same-origin, known local APIs. Never clone/read a body,
    // query parameters, headers, or a user's third-party activity.
    if (typeof window.fetch === 'function') {
        const original = window.fetch;
        window.fetch = function(input, init) {
            const p = original.apply(this, arguments);
            if (!active(current)) return p;
            let fields;
            try {
                const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
                if (url.origin === location.origin) fields = routes.get(url.pathname);
            } catch (_) {}
            if (!fields) return p;
            const id = current.id;
            return p.then(response => {
                if (response.status >= 400) record(...fields, response.status, id);
                return response;
            }, error => { record(...fields, 0, id); throw error; });
        };
    }
    window.addEventListener('storage', event => {
        if (event.key === null || event.key === stateKey) { sync(); arm(); signal(); }
        else if (typeof event.key === 'string' && event.key.startsWith(prefix+'event.')) signal();
    });
    const pageArea = location.pathname.endsWith('/app.html') ? 'workshop'
        : location.pathname.endsWith('/offline-progress.html') ? 'export' : 'player';
    window.addEventListener('error', () => record(pageArea, 'SSV-JS-ERROR', 'runtime'));
    window.addEventListener('unhandledrejection', () => record(pageArea, 'SSV-JS-ERROR', 'promise'));
    window.SSVFeedbackCapture = Object.freeze({ start, stop, clear, snapshot, record, observeJob });
    sync(); arm();
})();
