'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const { Preflight } = require('../experiments/offline-export/preflight.cjs');
const format = require('../experiments/offline-export/profile.cjs');
const source = fs.readFileSync(path.join(__dirname, '../experiments/offline-export/run.cjs'), 'utf8');
const start = source.indexOf('        const audioMetadata = {};');
const end = source.indexOf('        assertPreflight();', start);
assert.ok(start > 0 && end > start);
const program = `(async () => { ${source.slice(start, end)}; assertPreflight(); return audioMetadata; })()`;

for (const cacheState of ['hit', 'miss', 'invalid', 'truncated-transfer', 'short-write', 'cancelled']) {
    test(`audio preparation ${cacheState}: validated hits avoid republishing, others decode and publish`, async () => {
        const output = fs.mkdtempSync(path.join(os.tmpdir(), 'ssv-audio-prep-'));
        let published = 0, probes = 0, decoded = 0, allocations = 0;
        const transfers = [], expected = Buffer.alloc(192001 * 8, 17);
        const preflight = new Preflight({ resolve: () => '', acquire: async () => {} });
        const context = { fs: cacheState === 'short-write' ? { ...fs, writeSync(fd, bytes) { return fs.writeSync(fd, bytes) - 8; } } : fs,
            path, Buffer, output, ...format, preflight, inventory: new Map([['assets/a.m4a', { sha256: 'fixture-hash' }]]),
            resources: [['audio', './assets/a.m4a']], movieMetadata: {}, resourcePath: s => s.replace(/^\.\//, ''),
            sha: () => '1234567890abcdef', json() {}, log() {}, ffprobe: 'mock', localAsset: s => s,
            assertPreflight: () => preflight.assert(),
            cp: { execFileSync() { probes++; return JSON.stringify({ streams: [{ codec_type: 'audio', channels: 2 }], format: { duration: 5 } }); } },
            governor: { async checkpoint() { if (cacheState === 'cancelled') throw new Error('Export cancelled'); } },
            withAllocation: async (bytes, phase, work) => { allocations++; assert.equal(phase, 'audio-decode'); return work(); },
            decodedCache: { stats: {},
                async restore(kind, hash, targets) {
                    if (cacheState === 'miss') return false;
                    fs.writeFileSync(targets['audio.f32'], cacheState === 'hit' ? expected : Buffer.alloc(1));
                    fs.writeFileSync(targets['audio.json'], JSON.stringify({ ...format.AUDIO_PCM_FORMAT, sourceHash: hash, samples: expected.length / 8 }));
                    return true;
                },
                async publish(kind, hash, targets) { published++; assert.deepEqual(fs.readFileSync(targets['audio.f32']), expected); },
            },
            page: { async evaluate(fn, arg) {
                if (String(fn).includes('proof.decodeAudio')) { decoded++; return { samples: expected.length / 8, duration: expected.length / 8 / 48000, channels: 2, sampleRate: 48000 }; }
                if (String(fn).includes('proof.audioChunk')) {
                    transfers.push(arg);
                    const bytes = expected.subarray(arg * 8, (arg + 48000) * 8);
                    return (cacheState === 'truncated-transfer' ? bytes.subarray(0, bytes.length - 8) : bytes).toString('base64');
                }
            } },
        };
        try {
            if (['truncated-transfer', 'short-write', 'cancelled'].includes(cacheState)) {
                const pattern = cacheState === 'cancelled' ? /Export cancelled/ : /Incomplete decoded PCM/;
                await assert.rejects(vm.runInNewContext(program, context), pattern);
                assert.equal(published, 0);
                assert.equal(preflight.failures.length, cacheState === 'cancelled' ? 0 : 1);
                return;
            }
            const metadata = await vm.runInNewContext(program, context);
            assert.deepEqual(fs.readFileSync(metadata['./assets/a.m4a'].pcm), expected);
            assert.equal(preflight.progressDetail.preflightDone, 1);
            assert.equal(preflight.progressDetail.preflightTotal, 1);
            if (cacheState === 'hit') {
                assert.equal(published, 0); assert.equal(probes, 0); assert.equal(decoded, 0); assert.equal(allocations, 0);
                assert.equal(preflight.progressDetail.audioCacheHits, 1);
            } else {
                assert.equal(published, 1); assert.equal(probes, 1); assert.equal(decoded, 1); assert.equal(allocations, 1);
                assert.equal(preflight.progressDetail.audioDecodedCount, 1);
                assert.deepEqual(transfers, [0, 48000, 96000, 144000, 192000]);
            }
        } finally { fs.rmSync(output, { recursive: true, force: true }); }
    });
}
