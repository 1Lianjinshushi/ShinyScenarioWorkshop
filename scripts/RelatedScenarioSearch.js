'use strict';

(function exposeRelatedScenarioSearch(root) {
    const MANIFEST_PREFIX = 'shinymaster.related-scenarios.v1';

    function manifestKey(eventType, eventId) {
        return `${MANIFEST_PREFIX}.${String(eventType || '')}.${String(eventId || '')}`;
    }

    function normalizeManifestHits(hits) {
        const seen = new Set();
        return (hits || []).map((hit) => ({
            eventType: String(hit && hit.eventType || '').trim(),
            eventId: String(hit && hit.eventId || '').trim(),
            trackCount: Number(hit && (hit.trackCount || (Array.isArray(hit.tracks) ? hit.tracks.length : 0))) || 0,
            source: String(hit && hit.source || 'remote'),
        })).filter((hit) => {
            const key = `${hit.eventType}/${hit.eventId}`;
            if (!/^[a-z0-9_-]+$/i.test(hit.eventType)
                || !/^[a-z0-9_-]+$/i.test(hit.eventId)
                || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    function saveManifest(result, storage = root.localStorage) {
        if (!storage || typeof storage.setItem !== 'function') return null;
        const hits = normalizeManifestHits(result && result.hits);
        if (!hits.length) return null;
        const manifest = {
            version: 1,
            savedAt: Date.now(),
            hits,
        };
        const serialized = JSON.stringify(manifest);
        // Store the large manifest once, not N copies (112 stories was O(N²)).
        let hash = 2166136261;
        for (const char of hits.map(hit => `${hit.eventType}/${hit.eventId}`).sort().join('|')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
        const base = `${MANIFEST_PREFIX}.group.${(hash >>> 0).toString(16)}`;
        let key = base, suffix = 0;
        while (storage.getItem(key)) {
            try {
                const old = JSON.parse(storage.getItem(key));
                if (old.hits?.map(hit => `${hit.eventType}/${hit.eventId}`).sort().join('|') === hits.map(hit => `${hit.eventType}/${hit.eventId}`).sort().join('|')) break;
            } catch (_) { /* Preserve unknown old data by choosing a new key. */ }
            key = `${base}.${++suffix}`;
        }
        storage.setItem(key, serialized);
        const pointer = JSON.stringify({ version: 2, ref: key });
        hits.forEach(hit => storage.setItem(manifestKey(hit.eventType, hit.eventId), pointer));
        return manifest;
    }

    function loadManifest(eventType, eventId, storage = root.localStorage) {
        if (!storage || typeof storage.getItem !== 'function') return null;
        let parsed;
        try {
            parsed = JSON.parse(storage.getItem(manifestKey(eventType, eventId)) || 'null');
            if (parsed?.version === 2 && String(parsed.ref || '').startsWith(MANIFEST_PREFIX + '.group.'))
                parsed = JSON.parse(storage.getItem(parsed.ref) || 'null');
        } catch (_) {
            return null;
        }
        if (!parsed || parsed.version !== 1) return null;
        const hits = normalizeManifestHits(parsed.hits);
        const containsCurrent = hits.some(hit => hit.eventType === eventType && hit.eventId === eventId);
        return containsCurrent ? Object.assign({}, parsed, { hits }) : null;
    }

    function buildGroups(seedId, tensCount = 2, unitsCount = 9) {
        const value = String(seedId || '').trim();
        if (!/^\d{3,}$/.test(value)) {
            throw new Error('关联检索只支持至少三位的数字序列号。');
        }
        const prefix = value.slice(0, -2);
        const startTens = Number(value.slice(-2, -1));
        const groups = [];
        for (let offset = 0; offset < tensCount; offset++) {
            const tens = startTens + offset;
            if (tens > 9) break;
            const ids = [];
            for (let unit = 1; unit <= unitsCount; unit++) {
                ids.push(`${prefix}${tens}${unit}`);
            }
            groups.push({ label: `${prefix}${tens}X`, ids });
        }
        return groups;
    }

    async function scan(options) {
        const {
            seedId,
            eventTypes,
            fetchOne,
            onProgress = () => {},
            tensCount = 2,
            unitsCount = 9,
            maxConsecutiveMisses = 2,
        } = options || {};
        if (typeof fetchOne !== 'function') throw new Error('缺少剧情抓取函数。');
        const types = Array.from(new Set((eventTypes || []).filter(Boolean)));
        if (types.length === 0) throw new Error('至少需要一个剧情分类。');

        const hits = [];
        const misses = [];
        const groups = buildGroups(seedId, tensCount, unitsCount);
        let tested = 0;

        for (const group of groups) {
            let consecutiveMisses = 0;
            for (const eventId of group.ids) {
                if (consecutiveMisses >= maxConsecutiveMisses) break;
                tested++;
                onProgress({ phase: 'testing', eventId, group: group.label, tested, hits: hits.length });
                let found = null;
                const errors = [];
                for (const eventType of types) {
                    try {
                        found = await fetchOne(eventType, eventId);
                        found.eventType = eventType;
                        found.eventId = eventId;
                        break;
                    } catch (error) {
                        errors.push(`${eventType}: ${error.message}`);
                    }
                }
                if (found) {
                    consecutiveMisses = 0;
                    hits.push(found);
                    onProgress({ phase: 'hit', eventId, group: group.label, tested, hits: hits.length, found });
                } else {
                    consecutiveMisses++;
                    misses.push({ eventId, group: group.label, errors });
                    onProgress({
                        phase: 'miss', eventId, group: group.label, tested, hits: hits.length,
                        consecutiveMisses, maxConsecutiveMisses,
                    });
                }
            }
        }
        return { hits, misses, groups, tested };
    }

    function indexedCandidates(entries, eventType, eventId, classify) {
        const key = classify(eventType, eventId).groupKey;
        return normalizeManifestHits(entries).filter(hit => hit.eventType === eventType
            && classify(hit.eventType, hit.eventId).groupKey === key)
            .sort((a, b) => a.eventId.localeCompare(b.eventId, undefined, { numeric: true }));
    }

    async function scanCandidates({ candidates, fetchOne, onProgress = () => {}, concurrency = 4 }) {
        const items = normalizeManifestHits(candidates), results = new Array(items.length);
        let cursor = 0, completed = 0, hits = 0;
        async function worker() {
            while (cursor < items.length) {
                const index = cursor++, item = items[index];
                onProgress({ phase: 'testing', ...item, total: items.length, completed, hits });
                let error;
                for (let attempt = 0; attempt < 2; attempt++) {
                    try {
                        const found = await fetchOne(item.eventType, item.eventId);
                        results[index] = { hit: { ...found, eventType: item.eventType, eventId: item.eventId } };
                        hits++; break;
                    } catch (failure) { error = failure; }
                }
                if (!results[index]) results[index] = { miss: { ...item, errors: [String(error?.message || error)] } };
                completed++;
                onProgress({ phase: results[index].hit ? 'hit' : 'miss', ...item, total: items.length, completed, hits });
            }
        }
        await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, Math.min(4, Math.floor(concurrency) || 1))) }, worker));
        return { hits: results.filter(r => r.hit).map(r => r.hit), misses: results.filter(r => r.miss).map(r => r.miss),
            tested: items.length, total: items.length, indexed: true, groups: [] };
    }

    const api = { buildGroups, scan, scanCandidates, indexedCandidates, manifestKey, saveManifest, loadManifest, normalizeManifestHits };
    root.RelatedScenarioSearch = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof globalThis !== 'undefined' ? globalThis : window));
