'use strict';
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const script = readFileSync(join(__dirname, '../scripts/ShinyScenarioUpdateMonitor.user.js'), 'utf8');
const until = script.indexOf('    const DATASITE_API_ROOT');
assert(until > 0);
const init = script.slice(0, until) +
    ' globalThis.chosen = [LOCAL_OBSERVATION_URL, LOCAL_ATTEMPTS_URL, KNOWN_KEY]; })();';
function start({ current = 8000, hash = '', consent = true, response } = {}) {
    const fixture = { sent: [], writes: [], alerts: [], reloads: 0 };
    vm.runInNewContext(init, Object.assign(fixture, {
        location: { hash, reload: () => fixture.reloads++ },
        GM_getValue: () => current,
        GM_setValue: (k, v) => fixture.writes.push([k,v]),
        window: { confirm: () => consent, alert: text => fixture.alerts.push(text) },
        GM_registerMenuCommand() {},
        GM_xmlhttpRequest(req) {
            fixture.sent.push([req.method, req.url, req.data]);
            req.onload(response || { status: 200, responseText: '{"service":"shiny-scenario-workshop","protocol":1}' });
        }
    }));
    return fixture;
}
const tick = () => new Promise(r => setImmediate(r));
test('explicit port change verifies only the loopback health route before saving', async () => {
    const f = start({ hash: '#ssv-workshop-port=8010' }); await tick();
    assert.deepEqual(f.sent, [['GET', 'http://127.0.0.1:8010/api/health', undefined]]);
    assert.deepEqual(f.writes, [['shiny-scenario-workshop-local-port', 8010]]);
    assert.equal(f.reloads, 1);
    const next = start({ current: 8010, hash: '#ssv-workshop-port=8010' });
    assert.equal(next.chosen[0], 'http://127.0.0.1:8010/api/game-update-observation');
    assert.match(next.chosen[2], /:port:8010$/);
    assert.equal(next.sent.length, 0);
    assert.equal(start().chosen[2], 'shiny-scenario-monitor-known-v1');
});
test('cancel, non-workshop, redirects and invalid hints cannot switch the target', async () => {
    const hash = '#ssv-workshop-port=8010';
    const no = start({ hash, consent: false }); assert.equal(no.sent.length, 0); assert.equal(no.chosen, undefined);
    for (const response of [
        { status:404, responseText:'Not Found' }, { status:200, responseText:'{"service":"other","protocol":1}' },
        { status:200, finalUrl:'http://example.invalid', responseText:'{"service":"shiny-scenario-workshop","protocol":1}' }
    ]) {
        const f = start({ hash, response }); await tick();
        assert.equal(f.writes.length, 0); assert.equal(f.reloads, 0); assert.equal(f.chosen, undefined);
    }
    for (const bad of ['65536','0','8001@example.invalid','https://localhost:8000']) {
        const f = start({ hash:'#ssv-workshop-port=' + bad });
        assert.equal(f.sent.length, 0); assert.match(f.chosen[0], /^http:\/\/127\.0\.0\.1:8000\//);
    }
});
