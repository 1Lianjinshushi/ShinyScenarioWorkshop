'use strict';

(function wireRelatedScenarioSearch() {
    const remoteRoot = 'https://service.sc-viewer.top/custom';
    const remoteJsonFallback = 'https://service.sc-viewer.top/convert/cache/json';
    const standardTypes = [
        'produce_events',
        'special_communications',
        'game_event_communications',
    ];
    const button = document.getElementById('fetch-related');
    const panel = document.getElementById('related-results');
    const badge = document.getElementById('related-badge');
    const list = document.getElementById('related-list');

    async function requestScenario(eventType, eventId) {
        const candidates = [
            `./assets/json/${eventType}/${eventId}.json`,
            `${remoteRoot}/json/${eventType}/${eventId}.json`,
            `${remoteJsonFallback}/${eventType}/${eventId}.json`,
        ];
        const errors = [];
        for (const url of candidates) {
            try {
                const response = await fetch(url, { cache: 'no-store', mode: 'cors', signal: AbortSignal.timeout(30000) });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const rawJson = await response.text();
                const tracks = JSON.parse(rawJson);
                if (!Array.isArray(tracks) || tracks.length === 0) {
                    throw new Error('返回内容不是非空剧情轨道数组');
                }
                return { tracks, rawJson, sourceUrl: url };
            } catch (error) {
                errors.push(`${url}: ${error.message}`);
            }
        }
        throw new Error(errors.join(' | '));
    }

    function summarize(hit) {
        const speakers = Array.from(new Set(hit.tracks
            .map(track => track && typeof track.speaker === 'string' ? track.speaker.trim() : '')
            .filter(name => name && name !== 'off')));
        const unknown = speakers.filter(name => !state.speakerMap.has(name));
        const dialogueCount = hit.tracks.filter(track => track && (
            typeof track.text === 'string' || typeof track.select === 'string'
        )).length;
        return { speakers, unknown, dialogueCount };
    }

    function renderResult(result) {
        list.replaceChildren();
        if (result.hits.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            empty.textContent = `共探测 ${result.tested} 个编号，没有取得可用剧情。`;
            list.appendChild(empty);
            badge.textContent = '没有命中';
            badge.className = 'badge warn';
            if (!result.indexed) return;
        }

        result.hits.forEach((hit) => {
            const summary = summarize(hit);
            const row = document.createElement('div');
            row.className = 'related-row';

            const id = document.createElement('div');
            id.className = 'related-id';
            id.textContent = hit.eventId;

            const meta = document.createElement('div');
            meta.className = 'related-meta';
            const unknownText = summary.unknown.length
                ? ` · 缺失发言人 ${summary.unknown.join('、')}`
                : ' · 发言人均已留档';
            meta.textContent = `${hit.eventType} · ${hit.tracks.length} 轨道 · ${summary.dialogueCount} 对白${unknownText}`;

            const load = document.createElement('button');
            load.type = 'button';
            load.textContent = '载入此段';
            load.addEventListener('click', () => {
                document.getElementById('event-type').value = hit.eventType;
                document.getElementById('event-id').value = hit.eventId;
                fetchScenario();
            });
            row.append(id, meta, load);
            list.appendChild(row);
        });
        if (result.indexed) {
            for (const miss of result.misses) {
                const row = document.createElement('p'); row.className = 'bad';
                row.textContent = `${miss.eventId} 未取得：${miss.errors.join('；')}`;
                list.appendChild(row);
            }
        }
        badge.textContent = result.indexed ? `已取得 ${result.hits.length}/${result.total} 段 · 失败 ${result.misses.length}` : `命中 ${result.hits.length} 段（号段探测）`;
        badge.className = result.indexed && result.misses.length ? 'badge warn' : 'badge good';
    }

    async function fetchRelatedScenarios() {
        let keys;
        try {
            keys = validateScenarioInput();
            RelatedScenarioSearch.buildGroups(keys.eventId);
        } catch (error) {
            setGlobalStatus(error.message, 'error');
            return;
        }

        button.disabled = true;
        panel.hidden = false;
        const resultsDetails = document.getElementById('related-details');
        if (resultsDetails) resultsDetails.open = true;
        list.replaceChildren();
        badge.textContent = '正在检索…';
        badge.className = 'badge warn';
        setGlobalStatus(`正在查找 ${keys.eventId} 所属资源库完整分组…`);

        const eventTypes = [keys.eventType, ...standardTypes];
        try {
            const response = await fetch('./api/game-update-monitor', { cache: 'no-store', signal: AbortSignal.timeout(30000) });
            if (!response.ok) throw new Error('无法读取资源库完整索引：HTTP ' + response.status);
            const index = await response.json();
            if (!Array.isArray(index.items)) throw new Error('资源库索引格式无效，未开始抓取');
            if (index.totalCount > index.items?.length) throw new Error('资源库索引返回不完整，未开始抓取以免漏篇');
            const candidates = RelatedScenarioSearch.indexedCandidates(index.items, keys.eventType, keys.eventId, GameUpdateMonitorCore.classifyScenario);
            const options = {
                seedId: keys.eventId,
                eventTypes,
                tensCount: 2,
                unitsCount: 9,
                maxConsecutiveMisses: 2,
                fetchOne: async (eventType, eventId) => {
                    const hit = await requestScenario(eventType, eventId);
                    await apiPost('./api/save-export', {
                        kind: 'japanese',
                        eventType,
                        eventId,
                        content: hit.rawJson,
                    });
                    return hit;
                },
                onProgress: (progress) => {
                    if (progress.phase === 'testing') {
                        badge.textContent = progress.total ? `已检查 ${progress.completed}/${progress.total}` : `探测 ${progress.eventId}`;
                        setGlobalStatus(`关联检索：${progress.total ? '完整分组 ' + progress.total + ' 篇' : '索引未收录，使用有限号段探测'} · 正在取得 ${progress.eventId} · 已命中 ${progress.hits} 段`);
                    }
                },
            };
            const result = candidates.length ? await RelatedScenarioSearch.scanCandidates({ ...options, candidates })
                : await RelatedScenarioSearch.scan(options);
            let storageWarning = '';
            try { RelatedScenarioSearch.saveManifest(result); } catch (error) { storageWarning = '；关联列表保存失败：' + error.message; }
            renderResult(result);
            if (result.indexed && result.misses.length) globalThis.SSVFeedbackCapture?.record('text-pack', 'SSV-TXT-PARTIAL', 'group');
            window.dispatchEvent(new CustomEvent('ssv-related-manifest-updated', { detail: result }));
            setGlobalStatus(
                `关联检索完成：${result.indexed ? '完整分组' : '有限号段探测（不保证全篇）'} ${result.tested} 个编号，已留档 ${result.hits.length} 段日文 JSON。`
                    + (result.indexed && result.misses.length ? `仍有 ${result.misses.length} 段未取得，详情见下方，可再次检索补齐。` : '') + storageWarning,
                result.hits.length && !(result.indexed && result.misses.length) && !storageWarning ? 'good' : 'error',
            );
        } catch (error) {
            globalThis.SSVFeedbackCapture?.record('text-pack', 'SSV-TXT-EXTRACT', 'group');
            badge.textContent = '检索失败';
            badge.className = 'badge warn';
            setGlobalStatus(`关联检索失败：${error.message}`, 'error');
        } finally {
            button.disabled = false;
        }
    }

    button.addEventListener('click', fetchRelatedScenarios);
    window.fetchRelatedScenarios = fetchRelatedScenarios;
}());
