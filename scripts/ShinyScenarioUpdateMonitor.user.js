// ==UserScript==
// @name         Shiny Colors 剧情更新监听器
// @namespace    shiny-scenario-workshop
// @version      0.9.12
// @updateURL    https://raw.githubusercontent.com/1Lianjinshushi/ShinyScenarioWorkshop/main/scripts/ShinyScenarioUpdateMonitor.meta.js
// @downloadURL  https://raw.githubusercontent.com/1Lianjinshushi/ShinyScenarioWorkshop/main/scripts/ShinyScenarioUpdateMonitor.user.js
// @description  轻量监听剧情清单与卡资源；HOME 页通过原生队列低频补全官方卡名与小标题，无需打开卡剧情。
// @match        https://shinycolors.enza.fun/*
// @run-at       document-start
// @sandbox      raw
// @inject-into  page
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_notification
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// @connect      api.shinycolors.moe
// ==/UserScript==

(function () {
    'use strict';

    const PORT_KEY = 'shiny-scenario-workshop-local-port';
    function portNumber(text) {
        const digits = String(text ?? '').trim();
        if (!/^\d{1,5}$/.test(digits)) return 0;
        const value = Number(digits);
        return value >= 1 && value <= 65535 ? value : 0;
    }
    const port = portNumber(GM_getValue(PORT_KEY, 8000)) || 8000;
    // Only a port number may be suggested. Never take a hostname, full URL,
    // query string or callback from the game. No game data is sent by this check.
    async function switchLocalPort(next) {
        const health = 'http://127.0.0.1:' + next + '/api/health';
        const verified = await new Promise(resolve => {
            try { GM_xmlhttpRequest({
                method: 'GET', url: health, anonymous: true, redirect: 'error', timeout: 4000,
                onload: r => {
                    try {
                        const identity = JSON.parse(r.responseText);
                        resolve(r.status === 200 && (!r.finalUrl || r.finalUrl === health)
                            && identity.service === 'shiny-scenario-workshop' && identity.protocol === 1);
                    } catch (_) { resolve(false); }
                },
                onerror: () => resolve(false), onabort: () => resolve(false), ontimeout: () => resolve(false),
            }); } catch (_) { resolve(false); }
        });
        if (!verified) {
            window.alert('端口 ' + next + ' 没有返回工坊身份。未更改设置；请确认工坊启动窗口中的地址。');
            return;
        }
        GM_setValue(PORT_KEY, next);
        if (portHint && portNumber(portHint[1]) !== next) {
            history.replaceState(history.state, '', location.pathname + location.search);
        }
        location.reload();
    }
    const portHint = /^#ssv-workshop-port=(\d{1,5})$/.exec(location.hash || '');
    const suggestedPort = portNumber(portHint?.[1]);
    if (suggestedPort && suggestedPort !== port) {
        const choose = () => {
            if (window.confirm('工坊链接指定本机端口 ' + suggestedPort + '，当前监听端口为 ' + port
                + '。确认与工坊地址栏一致后，是否验证并切换？成功后会刷新本页。')) {
                void switchLocalPort(suggestedPort);
            }
        };
        GM_registerMenuCommand('确认工坊回传端口 ' + suggestedPort, choose);
        choose();
        return; // Never fall back to writing the inventory to a different service.
    }
    const LOCAL_BASE = 'http://127.0.0.1:' + port;
    // Preserve existing discoveries on upgrade; don't share acknowledgements across installations.
    const stateKey = key => port === 8000 ? key : key + ':port:' + port;
    const LOCAL_OBSERVATION_URL = LOCAL_BASE + '/api/game-update-observation';
    const LOCAL_STATUS_URL = LOCAL_BASE + '/api/game-update-status';
    const LOCAL_OFFICIAL_RESOURCE_URL = LOCAL_BASE + '/api/import-official-card-resource';
    const LOCAL_OFFICIAL_REQUESTS_URL = LOCAL_BASE + '/api/official-card-resource-requests';
    const LOCAL_ATTEMPTS_URL = LOCAL_BASE + '/api/official-card-resource-attempts';
    const LOCAL_WORKSHOP_URL = LOCAL_BASE + '/app.html#game-update-monitor';
    const KNOWN_KEY = stateKey('shiny-scenario-monitor-known-v1');
    const KNOWN_RESOURCES_KEY = stateKey('shiny-scenario-monitor-card-resources-v1');
    const RESOURCE_RECEIPTS_KEY = stateKey('shiny-scenario-monitor-resource-notices-v1');
    const NOTIFIED_DOWNLOADS_KEY = stateKey('shiny-scenario-monitor-card-downloads-v1');
    const DATASITE_CHECK_KEY = stateKey('shiny-scenario-monitor-datasite-check-v1');
    const METADATA_CACHE_KEY = stateKey('shiny-scenario-monitor-metadata-v1');
    const PENDING_CARD_COUNT_KEY = stateKey('shiny-scenario-monitor-pending-card-count-v1');
    const NIGHTLY_CHECK_KEY = stateKey('shiny-scenario-monitor-nightly-check-v1');
    const DATASITE_API_ROOT = 'https://api.shinycolors.moe';
    const CHECK_INTERVAL = 10 * 60 * 1000;
    const INVENTORY_INTERVAL = 60 * 1000;
    const RESOURCE_POLL_INTERVAL = 10 * 1000;
    const RETRY_INTERVAL = 15 * 1000;
    const MAX_RETRIES = 20;
    const MANUAL_READY_WAIT = 90 * 1000;
    const MANUAL_WAIT_KEY = stateKey('shiny-scenario-monitor-manual-inventory-wait-v1');
    const SCRIPT_VERSION = '0.9.12';
    const LOCAL_OBSERVATION_TIMEOUT = 120000;
    const OFFICIAL_TITLES_KEY = stateKey('shiny-scenario-monitor-official-titles-v1');
    const TITLE_CACHE_TTL = 6 * 60 * 60 * 1000;
    const TITLE_QUEUE_LIMIT = 80;
    const TITLE_PROBE_KEY = stateKey('shiny-scenario-monitor-title-probe-v1');
    const TITLE_PROBE_CARD = '1050020010';
    const TITLE_PROBE_HASH = '#ssv-title-probe';
    const ASSET_MODULE_HINT = 5431;
    const SCENARIO_TYPES = new Set([
        'business_unit_communication',
        'produce_communication_auditions',
        'produce_communication_promise_results',
        'produce_communication_televisions',
        'support_skills',
        'game_event_communications',
        'produce_communication_cheers',
        'produce_communications',
        'produce_events',
        'mypage_communications',
        'produce_communication_judges',
        'produce_communications_promises',
        'special_communications',
    ]);
    const CHARACTER_NAMES = Object.freeze({
        '001': ['樱木真乃', '櫻木真乃'], '002': ['风野灯织', '風野灯織'],
        '003': ['八宫巡', '八宮めぐる'], '004': ['月冈恋钟', '月岡恋鐘'],
        '005': ['田中摩美美', '田中摩美々'], '006': ['白濑咲耶', '白瀬咲耶'],
        '007': ['三峰结华', '三峰結華'], '008': ['幽谷雾子', '幽谷霧子'],
        '009': ['小宫果穗', '小宮果穂'], '010': ['园田智代子', '園田智代子'],
        '011': ['西城树里', '西城樹里'], '012': ['杜野凛世', '杜野凛世'],
        '013': ['有栖川夏叶', '有栖川夏葉'], '014': ['大崎甘奈', '大崎甘奈'],
        '015': ['大崎甜花', '大崎甜花'], '016': ['桑山千雪', '桑山千雪'],
        '017': ['芹泽朝日', '芹沢あさひ'], '018': ['黛冬优子', '黛冬優子'],
        '019': ['和泉爱依', '和泉愛依'], '020': ['浅仓透', '浅倉透'],
        '021': ['樋口圆香', '樋口円香'], '022': ['福丸小糸', '福丸小糸'],
        '023': ['市川雏菜', '市川雛菜'], '024': ['七草日花', '七草にちか'],
        '025': ['绯田美琴', '緋田美琴'], '026': ['斑鸠路加', '斑鳩ルカ'],
        '027': ['铃木羽那', '鈴木羽那'], '028': ['郁田阳希', '郁田はるき'],
        '091': ['七草叶月', '七草はづき'],
    });

    let webpackRequire = null;
    const webpackRequires = [];
    let assetMap = null;
    const unavailableAssetMaps = new WeakMap();
    let retryCount = 0;
    let inventoryRetryTimer = null;
    let syncTimer = 0;
    let discoveryTimer = 0;
    let nightlyTimer = 0;
    let releaseTimer = 0;
    let resolverProbeTimer = 0;
    let restoreModuleCallHook = null;
    let assetUrlTransformer = null;
    let assetUrlTransformerSearched = false;
    let transformerSearchAt = 0;
    let resourceHashClient = null;
    let resourceHashSearchAt = -Infinity;
    let resourceHashes = new Map();
    let resourceHashVersion = null;
    let resourceHashReadAt = -Infinity;
    let resourceHashInFlight = null;
    let titleProbeInFlight = null;
    let titleProbeView = null;
    let nativeTitleInFlight = null;
    let titlePumpInFlight = false;
    let titleCommitInFlight = false;
    let titleRequestAfter = 0;
    let titleCommitAfter = 0;
    let observationTail = Promise.resolve();
    let knownScenarioKeys = new Set();
    const titleJobs = new Map();
    const titleCache = new Map();
    const titlePendingRows = new Map();
    const committedTitleCards = new Set();
    let scanInFlight = null;
    let queuedForcedScan = false;
    let manualCheck = null;
    let manualWait = null;
    let pendingInventory = null;
    let warnedInventoryDelivery = false;
    let resourceSyncInFlight = false;
    let waitingForResourceLogin = false;
    let readyRouteDuringResourcePoll = false;
    let datasiteInFlight = false;
    let inventoryVersion = null;
    let inventoryResources = [];
    let lastObservationAt = 0;
    let metadataDirty = false;
    const resourceRetries = new Map();
    const metadata = new Map();
    let lastStatusStage = '';

    const cachedMetadataRows = GM_getValue(METADATA_CACHE_KEY, []);
    for (const row of Array.isArray(cachedMetadataRows) ? cachedMetadataRows : []) {
        if (row && row.eventType && row.eventId) metadata.set(`${row.eventType}/${row.eventId}`, row);
    }
    restoreOfficialTitleState();

    function sendLocal(url, payload, callbacks = {}) {
        try {
            return GM_xmlhttpRequest({
                method: 'POST',
                url,
                headers: { 'Content-Type': 'application/json' },
                data: JSON.stringify(payload),
                timeout: callbacks.timeout || 10000,
                onload: callbacks.onload || (() => {}),
                onerror: callbacks.onerror || (() => {}),
                ontimeout: callbacks.ontimeout || callbacks.onerror || (() => {}),
                onabort: callbacks.onabort || callbacks.onerror || (() => {}),
            });
        } catch (_) {
            callbacks.onerror?.();
            console.warn('[ShinyScenarioMonitor] local request failed');
        }
    }

    function requestJson(url, options = {}) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: options.method || 'GET',
                url,
                headers: options.headers || { Accept: 'application/json' },
                data: options.data,
                timeout: options.timeout || 30000,
                onload: response => {
                    if (response.status < 200 || response.status >= 300) {
                        reject(new Error(`HTTP ${response.status}`));
                        return;
                    }
                    try { resolve(JSON.parse(response.responseText || '{}')); }
                    catch (error) { reject(error); }
                },
                onerror: () => reject(new Error('network error')),
                ontimeout: () => reject(new Error('request timeout')),
            });
        });
    }

    async function syncCommunityResource(kind, cardId) {
        return requestJson(
            `${LOCAL_BASE}/api/fetch-card-resource?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(cardId)}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                data: '{}',
                timeout: 120000,
            },
        );
    }

    function uploadOfficialResource(kind, cardId, buffer, contentType) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'POST',
                url: `${LOCAL_OFFICIAL_RESOURCE_URL}?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(cardId)}`,
                headers: { 'Content-Type': contentType || 'application/octet-stream' },
                data: buffer,
                timeout: 120000,
                onload: response => {
                    if (response.status < 200 || response.status >= 300) {
                        reject(new Error(`local HTTP ${response.status}`));
                        return;
                    }
                    try { resolve(JSON.parse(response.responseText || '{}')); }
                    catch (error) { reject(error); }
                },
                onerror: () => reject(new Error('local upload failed')),
                ontimeout: () => reject(new Error('local upload timeout')),
            });
        });
    }

    function rememberMetadata(rows) {
        let changed = false;
        for (const row of Array.isArray(rows) ? rows : []) {
            if (!row || !row.eventType || !row.eventId) continue;
            const key = `${row.eventType}/${row.eventId}`;
            const old = metadata.get(key) || {};
            const merged = Object.assign({}, old, row);
            if (old.metadataSource === 'official-game-api' && row.metadataSource !== 'official-game-api') {
                merged.metadataSource = 'official-game-api';
                for (const field of ['cardName', 'storyTitle', 'cardId', 'cardType', 'cardRarity']) {
                    if (old[field]) merged[field] = old[field];
                }
            }
            // A partial later response must not erase a previously verified title.
            if (old.metadataSource === 'official-game-api') {
                for (const field of ['cardName', 'storyTitle']) {
                    if (!merged[field] && old[field]) merged[field] = old[field];
                }
                merged.cardNameStatus = merged.cardName ? 'available' : 'pending';
                merged.storyTitleStatus = merged.storyTitle ? 'available' : 'pending';
                merged.metadataStatus = merged.cardName && merged.storyTitle ? 'available' : 'partial';
            }
            if (JSON.stringify(old) !== JSON.stringify(merged)) {
                metadata.set(key, merged);
                changed = true;
            }
        }
        if (changed) {
            const cached = Array.from(metadata.values())
                .sort((a, b) => String(b.eventId || '').localeCompare(String(a.eventId || '')))
                .slice(0, 800);
            GM_setValue(METADATA_CACHE_KEY, cached);
        }
        return changed;
    }

    function reportStatus(stage, message, details = {}) {
        if (stage === lastStatusStage && !details.force) return;
        lastStatusStage = stage;
        console.info(`[ShinyScenarioMonitor] ${stage}: ${message}`);
        sendLocal(LOCAL_STATUS_URL, {
            stage,
            message,
            scriptVersion: SCRIPT_VERSION,
            pageUrl: location.href,
            details,
        });
    }

    function parseScenarioPath(value) {
        const path = String(value || '').replace(/\\/g, '/').replace(/[?#].*$/, '').replace(/^\/+/, '');
        const match = path.match(/(?:^|\/)json\/([a-z0-9_-]+)\/([a-z0-9_-]+)\.json$/i);
        if (!match || !SCENARIO_TYPES.has(match[1].toLowerCase())) return null;
        const eventType = match[1].toLowerCase();
        const eventId = match[2];
        const entry = {
            key: `${eventType}/${eventId}`,
            eventType,
            eventId,
            path: `json/${eventType}/${eventId}.json`,
        };
        if (eventType === 'produce_events' && /^[23]\d{8}$/.test(eventId)) {
            const characterId = eventId.slice(1, 4);
            const names = CHARACTER_NAMES[characterId] || [];
            Object.assign(entry, {
                characterId,
                characterName: names[0] || '',
                characterNameJp: names[1] || '',
                cardType: eventId[0] === '2' ? 'Produce' : 'Support',
                cardSequence: eventId.slice(4, 7),
                storySequence: eventId.slice(7, 9),
            });
        }
        return entry;
    }

    function entriesFromUrls(urls) {
        const found = new Map();
        for (const url of Array.isArray(urls) ? urls : []) {
            const entry = parseScenarioPath(url);
            if (entry && !found.has(entry.key)) found.set(entry.key, entry);
        }
        return Array.from(found.values()).sort((a, b) => a.key.localeCompare(b.key));
    }

    function normalizeAssetPath(value) {
        const clean = String(value || '').replace(/\\/g, '/').replace(/[?#].*$/, '').replace(/^\/+/, '');
        const marker = clean.match(/(?:^|\/)((?:images|movies)\/content\/.*)$/i);
        return marker ? marker[1] : clean;
    }

    function cardResourcePaths(cardType, cardId) {
        const safeId = String(cardId || '').trim();
        if (!safeId) return { staticPath: '', dynamicPath: '' };
        if (cardType === 'Produce') {
            return {
                staticPath: `images/content/idols/card/${safeId}.jpg`,
                dynamicPath: `movies/idols/card/${safeId}.mp4`,
            };
        }
        if (cardType === 'Support') {
            return {
                staticPath: `images/content/support_idols/card/${safeId}.jpg`,
                dynamicPath: '',
            };
        }
        return { staticPath: '', dynamicPath: '' };
    }

    function extractCardResources(urls) {
        const found = new Map();
        const ensure = (cardType, cardId) => {
            const key = `${cardType}/${cardId}`;
            if (!found.has(key)) {
                found.set(key, {
                    key, cardType, cardId,
                    staticCardStatus: 'missing',
                    dynamicCardStatus: cardType === 'Produce' ? 'missing' : 'not-applicable',
                    implementationSource: 'official-game-asset-map',
                });
            }
            return found.get(key);
        };
        for (const value of Array.isArray(urls) ? urls : []) {
            const path = normalizeAssetPath(value);
            let match = path.match(/^images\/content\/idols\/card\/([A-Za-z0-9_-]+)\.jpg$/i);
            if (match) {
                const row = ensure('Produce', match[1]);
                row.staticCardStatus = 'listed';
                row.staticCardPath = path;
                continue;
            }
            match = path.match(/^images\/content\/support_idols\/card\/([A-Za-z0-9_-]+)\.jpg$/i);
            if (match) {
                const row = ensure('Support', match[1]);
                row.staticCardStatus = 'listed';
                row.staticCardPath = path;
                continue;
            }
            match = path.match(/^movies\/idols\/card\/([A-Za-z0-9_-]+)\.mp4$/i);
            if (match) {
                const row = ensure('Produce', match[1]);
                row.dynamicCardStatus = 'listed';
                row.dynamicCardPath = path;
            }
        }
        return Array.from(found.values()).sort((a, b) => a.key.localeCompare(b.key));
    }

    function applyImplementationStatus(entries, urls) {
        const assetPaths = new Set((Array.isArray(urls) ? urls : []).map(normalizeAssetPath));
        return entries.map(value => {
            const row = Object.assign({}, value, metadata.get(value.key) || {});
            row.scenarioStatus = 'available';
            const isCard = row.eventType === 'produce_events' && /^[23]\d{8}$/.test(String(row.eventId || ''));
            if (!isCard) {
                row.metadataStatus = 'not-applicable';
                row.staticCardStatus = 'not-applicable';
                row.dynamicCardStatus = 'not-applicable';
                return row;
            }
            row.metadataStatus = row.cardName && row.storyTitle
                ? 'available'
                : row.cardId ? 'partial' : 'pending';
            const paths = cardResourcePaths(row.cardType, row.cardId);
            row.staticCardPath = paths.staticPath;
            row.dynamicCardPath = paths.dynamicPath;
            row.staticCardStatus = paths.staticPath
                ? (assetPaths.has(paths.staticPath) ? 'listed' : 'missing')
                : 'pending';
            row.dynamicCardStatus = row.cardType === 'Support'
                ? 'not-applicable'
                : paths.dynamicPath
                    ? (assetPaths.has(paths.dynamicPath) ? 'listed' : 'missing')
                    : 'pending';
            row.implementationSource = 'official-game-asset-map';
            // Inventory membership proves a path only. The local server owns
            // byte verification and release constraints; never grant green here.
            row.pageImplementationStatus = row.staticCardStatus === 'missing' ? 'missing' : 'pending';
            return row;
        });
    }

    function stopModuleCallHook() {
        clearTimeout(resolverProbeTimer);
        resolverProbeTimer = 0;
        if (typeof restoreModuleCallHook !== 'function') return;
        const restore = restoreModuleCallHook;
        restoreModuleCallHook = null;
        restore();
    }

    function scheduleDiscoveryCheck() {
        clearTimeout(discoveryTimer);
        discoveryTimer = setTimeout(() => {
            discoveryTimer = 0;
            checkForUpdates();
        }, 0);
    }

    function managerFromExport(exported) {
        const queue = [exported];
        const seen = new Set();
        while (queue.length && seen.size < 24) {
            const candidate = queue.shift();
            if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function') || seen.has(candidate)) continue;
            seen.add(candidate);
            if (typeof candidate.fetchHashMap === 'function' && typeof candidate.getUrls === 'function') {
                const unavailableUntil = Number(unavailableAssetMaps.get(candidate) || 0);
                if (unavailableUntil <= Date.now()) return candidate;
            }
            for (const key of ['A', 'default']) {
                try {
                    if (candidate[key]) queue.push(candidate[key]);
                } catch (_) {}
            }
        }
        return null;
    }

    function rememberAssetMap(exported, moduleId, discovery) {
        const manager = managerFromExport(exported);
        if (!manager) return null;
        assetMap = manager;
        // The CDN resolver can load just AFTER the map, even when the private
        // webpack loader exposes no registry. Keep a bounded startup-only probe
        // until both are captured; never leave the global hook active in play.
        if (assetUrlTransformer || findAssetUrlTransformer()) stopModuleCallHook();
        else if (restoreModuleCallHook && !resolverProbeTimer) resolverProbeTimer = setTimeout(stopModuleCallHook, 10000);
        reportStatus('asset-map-found', '已找到页游资源清单模块，准备读取资源。', {
            moduleId: String(moduleId == null ? '' : moduleId),
            discovery,
        });
        scheduleDiscoveryCheck();
        return assetMap;
    }

    function factorySource(factory) {
        try { return typeof factory === 'function' ? String(factory) : ''; } catch (_) { return ''; }
    }

    function exportedFunction(value) {
        const queue = [value];
        const seen = new Set();
        while (queue.length && seen.size < 12) {
            const candidate = queue.shift();
            if (!candidate || seen.has(candidate)) continue;
            seen.add(candidate);
            if (typeof candidate === 'function') return candidate;
            if (typeof candidate !== 'object') continue;
            for (const key of ['A', 'default']) {
                try { if (candidate[key]) queue.push(candidate[key]); } catch (_) {}
            }
        }
        return null;
    }

    function isNativeResourceClientFactory(source) {
        return source.includes('x-sessionid') && source.includes('decodeResponse')
            && source.includes('_addQueue') && source.includes('_encryptRequest');
    }

    function rememberResourceHashClient(exported) {
        const candidate = exported && (exported.A || exported.default || exported);
        if (candidate && typeof candidate.get === 'function' && typeof candidate._addQueue === 'function') {
            resourceHashClient = candidate;
        }
    }

    function findResourceHashClient() {
        if (resourceHashClient) return resourceHashClient;
        if (Date.now() - resourceHashSearchAt < INVENTORY_INTERVAL) return null;
        resourceHashSearchAt = Date.now();
        for (const loader of [...webpackRequires].reverse()) {
            for (const id of Reflect.ownKeys(loader.m || {})) {
                if (!isNativeResourceClientFactory(factorySource(loader.m[id]))) continue;
                try { rememberResourceHashClient(loader(id)); } catch (_) {}
                if (resourceHashClient) return resourceHashClient;
            }
        }
        return null;
    }

    function resourceError(code, message) {
        const error = new Error(message);
        error.resourceCode = code;
        return error;
    }

    function titleCardKey(cardType, cardId) {
        return (cardType === 'Produce' && /^1\d{9}$/.test(String(cardId))
            || cardType === 'Support' && /^2\d{9}$/.test(String(cardId)))
            ? `${cardType}/${cardId}` : '';
    }

    function cleanOfficialTitle(value) {
        return typeof value === 'string' ? value.trim().slice(0, 200) : '';
    }

    // Direct native GET, not action modules: those modules mutate game objects.
    // Only these public fields leave the response. Never persist hashes/session/account data.
    function extractOfficialCardTitles(response, cardType, cardId) {
        const produce = cardType === 'Produce';
        const card = produce ? response?.body?.idol : response?.body?.supportIdol;
        if (!titleCardKey(cardType, cardId) || !card || String(card.id) !== String(cardId)) {
            throw resourceError('title-card-mismatch', '官方返回未包含目标卡片，未采纳任何名称。');
        }
        const events = [];
        const collections = [];
        const fields = produce ? ['produceIdolEvents', 'produceAfterEvents'] : ['produceSupportIdolEvents'];
        const seen = new Map();
        for (const field of fields) {
            const rows = Array.isArray(card[field]) ? card[field] : [];
            collections.push({ field, count: rows.length,
                fields: Object.keys(rows[0] || {}).filter(key => /^[a-zA-Z0-9_]{1,50}$/.test(key)).slice(0, 30) });
            if (rows.length > 64) throw resourceError('title-schema-invalid', '官方标题结构超出已验证范围。');
            for (const row of rows) {
                const eventId = String(row?.eventId ?? row?.id ?? '');
                const title = cleanOfficialTitle(row?.title) || cleanOfficialTitle(row?.name)
                    || cleanOfficialTitle(row?.eventTitle) || cleanOfficialTitle(row?.eventName);
                // Prefix/character are sanity checks only, never a story-to-card join.
                if (!(produce ? /^2\d{8}$/ : /^3\d{8}$/).test(eventId)
                    || eventId.slice(1, 4) !== String(cardId).slice(3, 6)
                    || seen.has(eventId) && seen.get(eventId) !== title) {
                    throw resourceError('title-schema-invalid', '官方剧情标识不一致，未采纳该响应。');
                }
                if (!seen.has(eventId)) events.push({ eventId, title, collection: field });
                seen.set(eventId, title);
            }
        }
        if (!events.length) throw resourceError('title-schema-invalid', '官方响应尚无可核对的卡片剧情列表。');
        return { state: 'received', source: 'official-native-api',
            endpoint: produce ? 'userIdols/statusMax' : 'userSupportIdols/statusMax', cardType, cardId: String(cardId),
            cardName: cleanOfficialTitle(card.name), characterName: cleanOfficialTitle(card.character?.name),
            events, collections, checkedAt: new Date().toISOString() };
    }

    function extractOfficialTitleProbe(response) {
        return { ...extractOfficialCardTitles(response, 'Produce', TITLE_PROBE_CARD),
            note: '单次官方响应；未写入资源库。空字段不代表未发布。' };
    }

    function onGameHome() {
        const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        return String(targetWindow.location?.pathname || '').replace(/\/$/, '') === '/home';
    }

    function onResourceLoginRoute() {
        const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const route = String(targetWindow.location?.pathname || '');
        return !route || route === '/' || /(?:^|\/)(?:login|login_callback)(?:\/|$)/.test(route);
    }

    function persistOfficialTitleState() {
        GM_setValue(OFFICIAL_TITLES_KEY, {
            jobs: [...titleJobs.values()],
            cache: [...titleCache.values()].slice(-TITLE_QUEUE_LIMIT),
            pendingRows: [...titlePendingRows.values()].slice(-800),
            requestAfter: titleRequestAfter,
        });
    }

    function restoreOfficialTitleState() {
        const saved = GM_getValue(OFFICIAL_TITLES_KEY, {}) || {};
        titleRequestAfter = Math.min(Date.now() + TITLE_CACHE_TTL, Number(saved.requestAfter) || 0);
        for (const job of (Array.isArray(saved.jobs) ? saved.jobs : []).slice(0, TITLE_QUEUE_LIMIT)) {
            const key = titleCardKey(job?.cardType, job?.cardId);
            if (key) titleJobs.set(key, { cardType: job.cardType, cardId: String(job.cardId),
                attempts: Math.max(0, Math.min(8, Number(job.attempts) || 0)),
                after: Math.min(Date.now() + TITLE_CACHE_TTL, Number(job.after) || 0) });
        }
        for (const item of (Array.isArray(saved.cache) ? saved.cache : []).slice(-TITLE_QUEUE_LIMIT)) {
            const key = titleCardKey(item?.cardType, item?.cardId);
            if (!key) continue;
            // Revalidate the whitelist, including event/card character agreement.
            const card = { id: item.cardId, name: item.cardName, character: { name: item.characterName } };
            const fields = item.cardType === 'Produce' ? ['produceIdolEvents', 'produceAfterEvents'] : ['produceSupportIdolEvents'];
            for (const field of fields) card[field] = (Array.isArray(item.events) ? item.events : [])
                .filter(row => row?.collection === field).map(row => ({ id: row.eventId, title: row.title }));
            try {
                const result = extractOfficialCardTitles({ body: {
                    [item.cardType === 'Produce' ? 'idol' : 'supportIdol']: card,
                } }, item.cardType, item.cardId);
                result.checkedAt = new Date(Math.min(Date.now(), Date.parse(item.checkedAt) || 0)).toISOString();
                titleCache.set(key, result);
            } catch (_) {}
        }
        // Rebuild pending rows from sanitized caches after the inventory is known.
        // Keep their IDs only; never trust arbitrary persisted metadata fields.
        for (const row of Array.isArray(saved.pendingRows) ? saved.pendingRows.slice(-800) : []) {
            const cached = titleCache.get(titleCardKey(row?.cardType, row?.cardId));
            if (cached?.events.some(event => event.eventId === row?.eventId)) {
                titleJobs.set(`${cached.cardType}/${cached.cardId}`, {
                    cardType: cached.cardType, cardId: cached.cardId, attempts: 0, after: 0,
                });
            }
        }
    }

    function enqueueOfficialTitle(cardType, cardId, force = false) {
        const key = titleCardKey(cardType, cardId);
        if (!key || titleJobs.has(key)) return;
        const cached = titleCache.get(key);
        const complete = cached?.cardName && cached.events.every(row => row.title);
        if (!force && complete && Date.now() - Date.parse(cached.checkedAt) < TITLE_CACHE_TTL
            && committedTitleCards.has(key)) return;
        if (titleJobs.size >= TITLE_QUEUE_LIMIT) return;
        titleJobs.set(key, { cardType, cardId: String(cardId), attempts: 0, after: 0, force });
        persistOfficialTitleState();
    }

    function officialMetadataRows(result) {
        const characterId = result.cardId.slice(3, 6);
        const names = CHARACTER_NAMES[characterId] || [];
        return result.events.filter(event => knownScenarioKeys.has(`produce_events/${event.eventId}`))
            .map(event => ({
                eventType: 'produce_events', eventId: event.eventId,
                cardType: result.cardType, cardId: result.cardId,
                characterId, characterName: names[0] || '', characterNameJp: result.characterName || names[1] || '',
                ...(result.cardName ? { cardName: result.cardName } : {}),
                ...(event.title ? { storyTitle: event.title } : {}),
                metadataSource: 'official-game-api',
                metadataStatus: result.cardName && event.title ? 'available' : 'partial',
                cardNameStatus: result.cardName ? 'available' : 'pending',
                storyTitleStatus: event.title ? 'available' : 'pending',
            }));
    }

    function stageOfficialTitles(result) {
        const key = `${result.cardType}/${result.cardId}`;
        titleCache.delete(key);
        titleCache.set(key, result);
        while (titleCache.size > TITLE_QUEUE_LIMIT) titleCache.delete(titleCache.keys().next().value);
        const rows = officialMetadataRows(result);
        const changed = rememberMetadata(rows);
        if (changed || !committedTitleCards.has(key)) {
            committedTitleCards.delete(key);
            for (const row of rows) titlePendingRows.set(`${row.eventType}/${row.eventId}`, row);
        }
        persistOfficialTitleState();
        return rows;
    }

    async function flushOfficialTitles() {
        if (titleCommitInFlight || !titlePendingRows.size || Date.now() < titleCommitAfter) return false;
        titleCommitInFlight = true;
        const rows = [...titlePendingRows.values()];
        try {
            const saved = await postObservation({ observedAt: new Date().toISOString(),
                assetVersion: inventoryVersion || '', metadataOnly: true,
                entries: [], resources: [], metadata: rows });
            if (!saved) { titleCommitAfter = Date.now() + INVENTORY_INTERVAL; return false; }
            const cards = new Set();
            for (const row of rows) {
                const key = `${row.eventType}/${row.eventId}`;
                if (titlePendingRows.get(key) === row) titlePendingRows.delete(key);
                cards.add(`${row.cardType}/${row.cardId}`);
            }
            for (const key of cards) {
                if (![...titlePendingRows.values()].some(row => `${row.cardType}/${row.cardId}` === key)) {
                    committedTitleCards.add(key);
                }
            }
            persistOfficialTitleState();
            GM_notification({
                title: `闪耀色彩 ${cards.size} 张卡片官方标题已同步`,
                text: `已写入工坊 ${rows.length} 话的官方资料，刷新资源库即可查看。缺失标题仍显示待补；不代表卡图已实装。`,
                timeout: 0, onclick: () => window.open(LOCAL_WORKSHOP_URL, '_blank'),
            });
            return true;
        } finally { titleCommitInFlight = false; }
    }

    function beginNativeTitleRequest(cardType, cardId) {
        if (nativeTitleInFlight || titleProbeInFlight || !onGameHome()) return null;
        const client = findResourceHashClient();
        if (!client) return null;
        const produce = cardType === 'Produce';
        const pending = Promise.resolve().then(() => client.get(
            produce ? 'userIdols/statusMax' : 'userSupportIdols/statusMax',
            produce ? { idolId: cardId } : { supportIdolId: cardId },
        )).then(response => extractOfficialCardTitles(response, cardType, cardId))
            .catch(error => ({ state: 'failed', cardType, cardId,
                code: ['title-card-mismatch', 'title-schema-invalid'].includes(error?.resourceCode)
                    ? error.resourceCode : 'title-native-request-failed' }));
        nativeTitleInFlight = pending;
        pending.then(() => { if (nativeTitleInFlight === pending) nativeTitleInFlight = null; });
        return pending;
    }

    async function processOfficialTitleQueue() {
        if (titlePumpInFlight) return;
        titlePumpInFlight = true;
        let timer;
        try {
            await flushOfficialTitles();
            if (!onGameHome() || nativeTitleInFlight || titleProbeInFlight || !knownScenarioKeys.size) return;
            const pair = [...titleJobs].find(([, job]) => Date.now() >= job.after);
            if (!pair) return;
            const [key, job] = pair;
            const cached = titleCache.get(key);
            if (!job.force && cached?.cardName && cached.events.every(row => row.title)
                && Date.now() - Date.parse(cached.checkedAt) < TITLE_CACHE_TTL) {
                stageOfficialTitles(cached);
                titleJobs.delete(key);
                persistOfficialTitleState();
                await flushOfficialTitles();
                return;
            }
            if (Date.now() < titleRequestAfter) return;
            const pending = beginNativeTitleRequest(job.cardType, job.cardId);
            if (!pending) return;
            titleRequestAfter = Date.now() + INVENTORY_INTERVAL;
            persistOfficialTitleState();
            // A timeout never unlocks the native request. Late success still commits.
            const finished = pending.then(async result => {
                if (result.state === 'received') {
                    stageOfficialTitles(result);
                    if (result.cardName && result.events.every(event => event.title)) titleJobs.delete(key);
                    else {
                        job.attempts++;
                        job.after = Date.now() + Math.min(TITLE_CACHE_TTL, CHECK_INTERVAL * 2 ** Math.min(job.attempts - 1, 5));
                    }
                    await flushOfficialTitles();
                } else {
                    job.attempts++;
                    job.after = Date.now() + Math.min(TITLE_CACHE_TTL, CHECK_INTERVAL * 2 ** Math.min(job.attempts - 1, 5));
                    // Auth/network failures stop other title requests too. No session retry loop.
                    if (result.code === 'title-native-request-failed') titleRequestAfter = Date.now() + 15 * 60 * 1000;
                    console.info(`[ShinyScenarioMonitor] 官方标题待补 ${key}: ${result.code}`);
                }
                persistOfficialTitleState();
            });
            await Promise.race([finished, new Promise(resolve => { timer = setTimeout(resolve, 20000); })]);
        } finally { clearTimeout(timer); titlePumpInFlight = false; }
    }

    function showTitleProbeResult(result) {
        if (!titleProbeView) return;
        titleProbeView.output.value = JSON.stringify(result, null, 2);
        titleProbeView.query.disabled = Boolean(titleProbeInFlight);
    }

    async function probeOfficialCardTitles() {
        if (titleProbeInFlight || nativeTitleInFlight) return { state: 'waiting', message: '上一请求尚未结束，不会叠加查询。' };
        const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (String(targetWindow.location?.pathname || '').replace(/\/$/, '') !== '/home') {
            return { state: 'not-ready', message: '请登录并停在页游 home 首页，再点击查询。' };
        }
        const client = findResourceHashClient();
        if (!client) return { state: 'not-ready', message: '尚未捕获页游原生请求队列；刷新首页后再试。' };
        const pending = Promise.resolve().then(() => client.get('userIdols/statusMax', { idolId: TITLE_PROBE_CARD }))
            .then(extractOfficialTitleProbe).catch(error => ({
                state: 'failed', code: error?.resourceCode || 'title-native-request-failed',
                message: error?.resourceCode === 'title-card-mismatch'
                    ? '官方返回未包含目标卡片，未采纳任何名称。' : '官方单卡查询未成功；未保存原始响应或会话信息。',
                cardId: TITLE_PROBE_CARD, checkedAt: new Date().toISOString(),
            }));
        titleProbeInFlight = pending;
        pending.then(result => {
            titleProbeInFlight = null;
            try { GM_setValue(TITLE_PROBE_KEY, result); } catch (_) {}
            showTitleProbeResult(result);
        });
        let timer;
        try {
            return await Promise.race([pending, new Promise(resolve => {
                timer = setTimeout(() => resolve({ state: 'waiting',
                    message: '等待官方响应超过 20 秒；原生请求仍受单路保护，不会自动重试。' }), 20000);
            })]);
        } finally { clearTimeout(timer); }
    }

    function openOfficialTitleProbe() {
        if (typeof document === 'undefined' || !document.body) return;
        if (titleProbeView?.panel.isConnected) return;
        const panel = document.createElement('section');
        panel.id = 'ssv-title-probe';
        panel.setAttribute('aria-label', '官方标题单卡核验');
        panel.style.cssText = 'position:fixed;z-index:2147483647;right:16px;top:16px;width:min(580px,90vw);max-height:90vh;overflow:auto;background:#18151f;color:#fff;padding:20px;border:2px solid #db83b5;border-radius:12px;font:16px/1.5 sans-serif;box-sizing:border-box';
        const title = document.createElement('h2');
        title.textContent = '灯织新 P 卡：官方标题单卡核验';
        const description = document.createElement('p');
        description.textContent = '停在 home 首页，点击后仅查询一次。无需打开卡剧情；不抽卡、不解锁、不修改资源库。';
        const query = document.createElement('button');
        query.textContent = '查询灯织新 P 卡（一次）';
        query.style.cssText = 'padding:10px;margin:0 12px 12px 0;font:inherit';
        query.disabled = Boolean(titleProbeInFlight);
        const close = document.createElement('button');
        close.textContent = '关闭核验面板';
        close.style.cssText = 'padding:10px;font:inherit';
        const output = document.createElement('textarea');
        output.setAttribute('aria-label', '官方标题核验结果');
        output.readOnly = true;
        output.style.cssText = 'box-sizing:border-box;width:100%;height:52vh;background:#fff;color:#111;font:14px/1.5 monospace;padding:10px';
        panel.append(title, description, query, close, output);
        document.body.append(panel);
        titleProbeView = { panel, query, output };
        showTitleProbeResult(GM_getValue(TITLE_PROBE_KEY, { state: 'idle', cardId: TITLE_PROBE_CARD }));
        query.addEventListener('click', async () => {
            query.disabled = true;
            output.value = '正在通过页游原生队列查询……';
            showTitleProbeResult(await probeOfficialCardTitles());
        });
        close.addEventListener('click', () => { panel.remove(); titleProbeView = null; });
    }

    function initializeOfficialTitleProbe() {
        if (typeof document === 'undefined') return;
        const openIfRequested = () => {
            if (window.location?.hash === TITLE_PROBE_HASH) openOfficialTitleProbe();
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', openIfRequested, { once: true });
        else openIfRequested();
        window.addEventListener('hashchange', openIfRequested);
    }

    async function ensureResourceHash(row) {
        const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (!targetWindow.primEnv?.ENABLE_CRYPTO) return '';
        const key = `${row.cardType}/${row.cardId}`;
        if (resourceHashVersion === inventoryVersion && resourceHashes.has(key)) return resourceHashes.get(key);
        // The game's own GET queue owns encryption, session rotation and ordering.
        // Never duplicate its headers, wrap its responses, or call ownership APIs.
        if (onResourceLoginRoute()) {
            throw resourceError('hash-not-ready', '等待页游进入已登录页面后读取全局资源 hash');
        }
        const client = findResourceHashClient();
        if (!client) throw resourceError('hash-client-missing', '尚未找到页游原生资源索引请求队列');
        if (!resourceHashInFlight && Date.now() - resourceHashReadAt >= INVENTORY_INTERVAL) {
            resourceHashReadAt = Date.now();
            const version = inventoryVersion;
            resourceHashInFlight = Promise.resolve().then(() => client.get('hashResources')).then(response => {
                const body = response && response.body;
                if (!body || !Array.isArray(body.idols) || !Array.isArray(body.supportIdols)) {
                    throw resourceError('hash-response-invalid', '全局资源 hash 索引结构无效');
                }
                const hashes = new Map();
                for (const [field, type] of [['idols', 'Produce'], ['supportIdols', 'Support']]) {
                    for (const card of body[field]) {
                        const id = String(card && card.id || ''), hash = card && card.hash;
                        if (/^\d{10}$/.test(id) && typeof hash === 'string' && /^(?:[a-f0-9]{32})?$/i.test(hash)) {
                            hashes.set(`${type}/${id}`, hash);
                        }
                    }
                }
                resourceHashes = hashes;
                resourceHashVersion = version;
            }).catch(error => {
                throw error.resourceCode ? error : resourceError('hash-request-failed', '页游全局资源 hash 请求未完成');
            }).finally(() => { resourceHashInFlight = null; });
        }
        if (resourceHashInFlight) {
            let timer;
            try {
                await Promise.race([resourceHashInFlight, new Promise((_, reject) => {
                    timer = setTimeout(() => reject(resourceError('hash-timeout', '等待读取全局资源 hash 超时；不会叠加请求')), 15000);
                })]);
            } finally { clearTimeout(timer); }
        }
        // A timed-out native request remains single-flight until it settles.
        if (resourceHashVersion !== inventoryVersion || !resourceHashes.has(key)) {
            throw resourceError('hash-missing', '全局资源索引尚未提供本卡 hash，稍后复查');
        }
        return resourceHashes.get(key);
    }

    function findAssetUrlTransformer() {
        if (assetUrlTransformer) return assetUrlTransformer;
        // A failed early lookup is not permanent: the resolver may be in a later chunk.
        if (assetUrlTransformerSearched && Date.now() - transformerSearchAt < INVENTORY_INTERVAL) return null;
        assetUrlTransformerSearched = true;
        transformerSearchAt = Date.now();
        for (let loaderIndex = webpackRequires.length - 1; loaderIndex >= 0; loaderIndex--) {
            const loader = webpackRequires[loaderIndex];
            let ids = [];
            try { ids = loader && loader.m ? Reflect.ownKeys(loader.m) : []; } catch (_) {}
            for (const id of ids) {
                const source = factorySource(loader.m[id]);
                if (!source.includes('invalid path') || !source.includes('encryptPath')
                    || !source.includes('ENABLE_CRYPTO')) continue;
                try {
                    const resolver = exportedFunction(loader(id));
                    if (resolver) {
                        assetUrlTransformer = resolver;
                        return assetUrlTransformer;
                    }
                } catch (_) {}
            }
        }
        return null;
    }

    function officialAssetUrl(manager, relativePath, cardHash = '') {
        const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const root = String(targetWindow.primEnv && targetWindow.primEnv.ASSET_ROOT || '').replace(/\/+$/, '');
        if (!root) throw new Error('页游资源根地址尚未就绪');
        const path = normalizeAssetPath(relativePath);
        // Native createImagePath/createMoviePath prefix the *card hash* before
        // encryptPath. The asset-map ?v= hash is different and cannot replace it.
        const prefixedPath = cardHash ? path.replace(/([^/]+)$/, `${cardHash}_$1`) : path;
        const plainUrl = `${root}/${prefixedPath}`;
        const resolver = findAssetUrlTransformer();
        let resolvedUrl = plainUrl;
        if (resolver) resolvedUrl = String(resolver(plainUrl));
        else if (targetWindow.primEnv && targetWindow.primEnv.ENABLE_CRYPTO) {
            throw new Error('页游加密资源地址解析器尚未就绪');
        }
        if (resolvedUrl.startsWith('//')) resolvedUrl = `${location.protocol}${resolvedUrl}`;
        const query = typeof manager.getQueryString === 'function'
            ? manager.getQueryString(plainUrl) || manager.getQueryString(path) || ''
            : '';
        if (query && !resolvedUrl.includes('?')) resolvedUrl += query;
        return { url: resolvedUrl, signature: `${path}${query}`, hashPrefixed: Boolean(cardHash) };
    }

    function resourceJobs(row) {
        const jobs = [];
        if (['available', 'listed'].includes(row.staticCardStatus) && row.staticCardPath) {
            jobs.push({
                kind: row.cardType === 'Produce' ? 'produce-still' : 'support-still',
                path: row.staticCardPath,
                syncField: 'staticCardSyncStatus',
                savedField: 'staticCardSaved',
            });
        }
        if (row.cardType === 'Produce' && ['available', 'listed'].includes(row.dynamicCardStatus) && row.dynamicCardPath) {
            jobs.push({
                kind: 'produce-movie', path: row.dynamicCardPath,
                syncField: 'dynamicCardSyncStatus', savedField: 'dynamicCardSaved',
            });
        }
        return jobs;
    }

    async function fetchOfficialResource(manager, row, job) {
        let phase = 'resolve', httpStatus = 0, bytes = 0, hashPrefixed = false, responseKind = '';
        try {
            const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
            const cardHash = await ensureResourceHash(row);
            const resolved = officialAssetUrl(manager, job.path, cardHash);
            hashPrefixed = resolved.hashPrefixed;
            const controller = new targetWindow.AbortController();
            const timer = setTimeout(() => controller.abort(), job.kind.includes('movie') ? 120000 : 30000);
            let buffer, contentType;
            phase = 'download';
            try {
                const response = await targetWindow.fetch(resolved.url, {
                    // Preloaded paths may have returned a cacheable 404 before release.
                    method: 'GET', credentials: 'include', cache: 'no-store', signal: controller.signal,
                });
                httpStatus = response.status;
                if (!response.ok) {
                    const error = resourceError('http-error', `官方资源 HTTP ${response.status}`);
                    const retryAfter = response.headers && response.headers.get('Retry-After');
                    if (retryAfter) {
                        const seconds = Number(retryAfter);
                        error.retryAfterMs = Number.isFinite(seconds) ? Math.max(0, seconds * 1000)
                            : Math.max(0, Date.parse(retryAfter) - Date.now());
                    }
                    if (response.status === 429) error.retryAfterMs = Math.max(60000, error.retryAfterMs || 0);
                    throw error;
                }
                contentType = response.headers.get('Content-Type') || 'application/octet-stream';
                responseKind = contentType.toLowerCase().includes('text/html') ? 'html'
                    : contentType.toLowerCase().startsWith('image/') ? 'image'
                        : contentType.toLowerCase().startsWith('video/') ? 'video' : 'other';
                if (responseKind === 'html') throw resourceError('html-response', '官方地址返回了 HTML 页面，不是图片或视频');
                buffer = await response.arrayBuffer();
                bytes = buffer.byteLength;
            } finally { clearTimeout(timer); }
            if (buffer.byteLength < 512 || buffer.byteLength > 128 * 1024 * 1024) {
                throw resourceError('invalid-size', '官方资源文件大小无效');
            }
            phase = 'import';
            const saved = await uploadOfficialResource(job.kind, row.cardId, buffer, contentType);
            return { ...saved, signature: resolved.signature, bytes, httpStatus, hashPrefixed, responseKind };
        } catch (error) {
            error.phase = phase; error.httpStatus = httpStatus;
            error.bytes = Math.min(bytes, 128 * 1024 * 1024);
            error.hashPrefixed = hashPrefixed; error.responseKind = responseKind;
            if (!error.resourceCode) {
                error.resourceCode = error.name === 'AbortError' ? 'download-timeout'
                    : phase === 'import' ? 'import-failed' : phase === 'resolve' ? 'resolver-failed' : 'network-error';
            }
            throw error;
        }
    }

    function directResourceJob(resources, request) {
        if (!/^\d{10}$/.test(String(request.cardId || ''))) return null;
        const cardType = request.kind === 'support-still' ? 'Support' : 'Produce';
        const paths = cardResourcePaths(cardType, request.cardId);
        const definition = request.kind === 'produce-movie'
            ? { path: paths.dynamicPath, syncField: 'dynamicCardSyncStatus', savedField: 'dynamicCardSaved' }
            : ['produce-still', 'support-still'].includes(request.kind)
                ? { path: paths.staticPath, syncField: 'staticCardSyncStatus', savedField: 'staticCardSaved' } : null;
        if (!definition || (request.path && normalizeAssetPath(request.path) !== definition.path)) return null;
        // Only exact IDs already queued by the workshop; never enumerate guessed IDs.
        const row = resources.find(item => item.cardId === request.cardId && item.cardType === cardType)
            || { cardId: request.cardId, cardType };
        return { row, job: { kind: request.kind, ...definition } };
    }

    function recordResourceAttempt(request, details) {
        sendLocal(LOCAL_ATTEMPTS_URL, { scriptVersion: SCRIPT_VERSION,
            cardId: request.cardId, kind: request.kind, attemptedAt: new Date().toISOString(),
            source: 'official-cdn-direct', ...details });
    }

    async function syncRequestedOfficialCardResources(resources, manager, requests) {
        const pending = (Array.isArray(requests) ? [...requests] : []).sort((a, b) =>
            Number(b.kind.endsWith('-still')) - Number(a.kind.endsWith('-still'))
            || (resourceRetries.get(`${a.kind}/${a.cardId}`)?.at || 0) - (resourceRetries.get(`${b.kind}/${b.cardId}`)?.at || 0));
        let anyCompleted = false;
        let attempts = 0;
        for (const request of pending) {
            const key = `${request.kind}/${request.cardId}`;
            const retry = resourceRetries.get(key);
            const release = releaseWindow();
            const rapid = release.active && request.kind.endsWith('-still');
            // A long on-demand movie must not start in front of release stills.
            if (release.warm && request.kind.includes('movie')) continue;
            if (retry && Date.now() < (retry.serverAfter || 0)) continue;
            if (retry && !retry.waitingForLogin && retry.requestedAt === request.requestedAt
                && Date.now() < (rapid
                    ? (retry.at < release.start ? release.start : retry.at + RESOURCE_POLL_INTERVAL)
                    : retry.after)) continue;
            const target = directResourceJob(resources, request);
            if (!target) continue;
            const { row, job } = target;
            if (attempts++ >= 2) break;
            const startedAt = Date.now();
            try {
                const saved = await fetchOfficialResource(manager, row, job);
                row[job.syncField] = 'synced';
                row[job.savedField] = String(saved.saved || `assets/${job.path}`);
                row.implementationSource = 'official-game-direct-on-demand';
                resourceRetries.delete(key);
                anyCompleted = true;
                enqueueOfficialTitle(row.cardType, row.cardId);
                recordResourceAttempt(request, { phase: 'complete', result: 'ready', path: job.path,
                    attemptedAt: new Date(startedAt).toISOString(),
                    httpStatus: saved.httpStatus, bytes: saved.bytes, elapsedMs: Date.now() - startedAt,
                    hashPrefixed: saved.hashPrefixed, responseKind: saved.responseKind,
                    releaseWindow: rapid, assetVersion: inventoryVersion || '' });
                // The verified local write is the readiness boundary. Do not make
                // a still wait for the next movie in this batch or for title lookup.
                try { notifyDownloadedResources([{ ...row, kind: job.kind, key }]); } catch (_) {}
            } catch (error) {
                if (error.resourceCode === 'hash-not-ready') {
                    // No network failure happened. Preserve the previous network failure count
                    // and queue priority; one login gate suffices for this whole page.
                    waitingForResourceLogin = true;
                    resourceRetries.set(key, { ...retry, waitingForLogin: true, at: retry?.at || 0,
                        failures: retry?.failures || 0, requestedAt: request.requestedAt });
                    recordResourceAttempt(request, { phase: 'resolve', result: 'retry', path: job.path,
                        attemptedAt: new Date(startedAt).toISOString(), errorCode: error.resourceCode,
                        reason: '等待页游完成登录；进入 HOME 后继续', elapsedMs: Date.now() - startedAt,
                        nextRetryAt: '', releaseWindow: rapid, assetVersion: inventoryVersion || '' });
                    break;
                }
                const failures = (retry ? retry.failures : 0) + 1;
                const now = Date.now();
                const after = now + (rapid ? RESOURCE_POLL_INTERVAL
                    : Math.min(CHECK_INTERVAL, INVENTORY_INTERVAL * 2 ** Math.min(failures - 1, 4)));
                const serverAfter = now + (Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : 0);
                resourceRetries.set(key, { failures, requestedAt: request.requestedAt, at: now,
                    after: Math.max(after, serverAfter), serverAfter });
                recordResourceAttempt(request, { phase: error.phase || 'resolve', result: 'retry', path: job.path,
                    attemptedAt: new Date(startedAt).toISOString(),
                    httpStatus: error.httpStatus || 0, elapsedMs: now - startedAt,
                    bytes: error.bytes || 0, errorCode: error.resourceCode,
                    hashPrefixed: error.hashPrefixed, responseKind: error.responseKind,
                    reason: error.resourceCode === 'html-response' ? '官方地址返回 HTML 页面，并非图片或视频'
                        : error.resourceCode.startsWith('hash-') ? ({
                            'hash-client-missing': '页游原生资源索引队列尚未就绪',
                            'hash-response-invalid': '全局资源 hash 索引结构无效',
                            'hash-request-failed': '全局资源 hash 请求失败',
                            'hash-timeout': '全局资源 hash 请求仍在等待，不叠加请求',
                            'hash-missing': '索引尚无本卡 hash，不能构造正确官方地址',
                        }[error.resourceCode] || '全局资源 hash 尚未就绪')
                        : error.phase === 'resolve' ? '资源根地址或地址转换器尚未就绪'
                        : error.phase === 'import' ? '本地导入或文件校验失败' : '官方下载失败、超时或返回非资源内容',
                    nextRetryAt: new Date(Math.max(after, serverAfter)).toISOString(), releaseWindow: rapid,
                    assetVersion: inventoryVersion || '' });
                console.warn(`[ShinyScenarioMonitor] on-demand ${request.kind}/${request.cardId} sync failed`, error);
            }
        }
        if (anyCompleted) void processOfficialTitleQueue();
        return resources;
    }

    async function processPendingOfficialResourceRequests(managerHint, resourceHint) {
        if (resourceSyncInFlight) return resourceHint || inventoryResources;
        const manager = managerHint || assetMap;
        const resources = resourceHint || inventoryResources;
        const startedAtLogin = onResourceLoginRoute();
        if (!manager || (waitingForResourceLogin && startedAtLogin)) return resources;
        resourceSyncInFlight = true;
        waitingForResourceLogin = false;
        readyRouteDuringResourcePoll = false;
        try {
            const payload = await requestJson(LOCAL_OFFICIAL_REQUESTS_URL, { timeout: 5000 });
            const requests = payload && Array.isArray(payload.items) ? payload.items : [];
            for (const row of requests) {
                if (['produce-still', 'produce-movie', 'support-still'].includes(row.kind)) {
                    enqueueOfficialTitle(row.kind.startsWith('produce-') ? 'Produce' : 'Support', row.cardId);
                }
            }
            // Separate, bounded queue: a title lookup must not block media downloading.
            void processOfficialTitleQueue();
            // The minute scan owns the inventory. Queue polling must not refresh/reparse it.
            return await syncRequestedOfficialCardResources(resources, manager, requests);
        } catch (error) {
            console.warn('[ShinyScenarioMonitor] on-demand resource queue failed', error);
            return resources;
        } finally {
            resourceSyncInFlight = false;
            // Navigation can commit between the page-state check and its async rejection.
            // Retry once after that transition, not after ordinary network errors.
            if ((startedAtLogin || readyRouteDuringResourcePoll) && waitingForResourceLogin && !onResourceLoginRoute()) {
                void processPendingOfficialResourceRequests(manager, resources);
            }
        }
    }

    function installResourceLoginWake() {
        const wake = () => {
            if (onResourceLoginRoute()) return;
            if (resourceSyncInFlight) readyRouteDuringResourcePoll = true;
            else if (waitingForResourceLogin) void processPendingOfficialResourceRequests();
        };
        // Covers SPA push/replaceState on Chromium. The normal bounded queue poll
        // remains the fallback; don't hook history or start another interval.
        window.navigation?.addEventListener?.('currententrychange', wake);
        window.addEventListener?.('popstate', wake);
        window.addEventListener?.('pageshow', wake);
    }

    function loaderDiagnostics(loader, index) {
        let ids = [];
        try { ids = loader && loader.m ? Reflect.ownKeys(loader.m) : []; } catch (_) {}
        let requireKeys = [];
        try { requireKeys = loader ? Reflect.ownKeys(loader).map(String).slice(0, 30) : []; } catch (_) {}
        return {
            index,
            hasRegistry: Boolean(loader && loader.m),
            moduleCount: ids.length,
            hintPresent: ids.some(id => String(id) === String(ASSET_MODULE_HINT)),
            requireKeys,
        };
    }

    function moduleRegistryDiagnostics() {
        return {
            loaderCount: webpackRequires.length,
            loaders: webpackRequires.map((loader, index) => loaderDiagnostics(loader, index + 1)),
        };
    }

    function registerWebpackRequire(candidate) {
        if (webpackRequires.includes(candidate)) return false;
        webpackRequires.push(candidate);
        webpackRequire = candidate;
        const details = loaderDiagnostics(candidate, webpackRequires.length);
        details.loaderCount = webpackRequires.length;
        details.force = true;
        reportStatus('webpack-captured', `已捕获第 ${webpackRequires.length} 个页面模块加载器，正在查找资源清单。`, details);
        scheduleDiscoveryCheck();
        return true;
    }

    function findAssetMap() {
        if (assetMap && typeof assetMap.getUrls === 'function') return assetMap;
        if (!webpackRequires.length) return null;
        for (let loaderIndex = webpackRequires.length - 1; loaderIndex >= 0; loaderIndex--) {
            const loader = webpackRequires[loaderIndex];
            const registry = loader.m;
            const ids = [];
            try {
                if (registry) {
                    const allIds = Reflect.ownKeys(registry);
                    const hinted = allIds.find(id => String(id) === String(ASSET_MODULE_HINT));
                    if (hinted != null) ids.push(hinted);
                    for (const id of allIds) {
                        if (ids.some(existing => String(existing) === String(id))) continue;
                        const source = factorySource(registry[id]);
                        if (source.includes('asset-map.json') && source.includes('fetchHashMap')) ids.push(id);
                    }
                }
            } catch (_) {}
            for (const id of ids) {
                try {
                    const manager = rememberAssetMap(loader(id), id, `module-registry-${loaderIndex + 1}`);
                    if (manager) return manager;
                } catch (_) {}
            }
        }
        return null;
    }

    function captureWebpackRequire() {
        const targetWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const previousCall = targetWindow.Function.prototype.call;
        const requirePattern = /^function\s\w\((\w)\)\{var\s(\w)=(\w)\[\1\];if\(void\s0!==\2\)return\s\2\.exports;var\s(\w)=\3\[\1\]=\{id:\1,loaded:!1,exports:\{\}\};return\s\w\[\1\]\.call\(\4\.exports,\4,\4\.exports,\w\),\4\.loaded=!0,\4\.exports\}$/;
        const callProxy = new Proxy(previousCall, {
            apply(target, self, args) {
                let moduleRecord = null;
                let moduleId = null;
                let source = '';
                let possibleAssetFactory = false;
                let possibleAssetTransformer = false;
                let possibleResourceClient = false;
                try {
                    const candidate = args && args[3];
                    if (typeof candidate === 'function' && !webpackRequires.includes(candidate)) {
                        let candidateSource = '';
                        try { candidateSource = candidate.toString(); } catch (_) {}
                        if (requirePattern.test(candidateSource) || candidate.m || candidate.c) {
                            registerWebpackRequire(candidate);
                        }
                    }
                    moduleRecord = args && args[1];
                    // Inspect real webpack factory calls only, not every game
                    // function invoking .call during the bounded startup probe.
                    if (!moduleRecord || typeof moduleRecord !== 'object' || moduleRecord.id == null
                        || moduleRecord.exports !== args[2]) moduleRecord = null;
                    moduleId = moduleRecord && moduleRecord.id;
                    possibleAssetFactory = String(moduleId) === String(ASSET_MODULE_HINT);
                    if (moduleRecord && typeof self === 'function') {
                        source = factorySource(self);
                        if (!possibleAssetFactory) {
                            possibleAssetFactory = source.includes('asset-map.json')
                                && (source.includes('fetchHashMap') || source.includes('getUrls'));
                        }
                        possibleAssetTransformer = source.includes('invalid path')
                            && source.includes('encryptPath') && source.includes('ENABLE_CRYPTO');
                        possibleResourceClient = isNativeResourceClientFactory(source);
                    }
                } catch (_) {}

                const result = targetWindow.Reflect.apply(target, self, args);
                try {
                    if (possibleResourceClient && moduleRecord) rememberResourceHashClient(moduleRecord.exports);
                    if (possibleAssetTransformer && moduleRecord) {
                        const resolver = exportedFunction(moduleRecord.exports);
                        if (resolver) {
                            assetUrlTransformer = resolver;
                            assetUrlTransformerSearched = true;
                            if (assetMap) stopModuleCallHook();
                        }
                    }
                    if (possibleAssetFactory && moduleRecord) {
                        rememberAssetMap(moduleRecord.exports, moduleId, source ? 'factory-signature' : 'module-hint');
                    }
                } catch (_) {}
                return result;
            },
        });
        targetWindow.Function.prototype.call = callProxy;
        restoreModuleCallHook = () => {
            if (targetWindow.Function.prototype.call === callProxy) targetWindow.Function.prototype.call = previousCall;
        };
        setTimeout(() => {
            if (!webpackRequires.length) {
                stopModuleCallHook();
                // The bounded manual check owns its waiting/terminal status.
                if (!manualWait) reportStatus('webpack-missed', '没有捕获到页游模块加载器；请确认脚本在页游刷新前已经启用。');
            } else {
                stopModuleCallHook();
            }
        }, 60000);
    }

    async function datasiteCardRows(card, knownScenarioKeys) {
        const rawType = String(card && card.cardType || '');
        const produce = rawType.startsWith('P_');
        if (!produce && !rawType.startsWith('S_')) return [];
        const cardId = String(card.enzaId || '');
        const cardUuid = String(card.cardUuid || '');
        if (!cardId || !cardUuid) return [];
        const endpoint = produce ? 'pCardInfo' : 'sCardInfo';
        const eventField = produce ? 'cardIdolEvents' : 'cardSupportEvents';
        const detail = await requestJson(`${DATASITE_API_ROOT}/info/${endpoint}?cardId=${encodeURIComponent(cardUuid)}`);
        const events = Array.isArray(detail[eventField]) ? detail[eventField] : [];
        const relevant = events.filter(item => item && item.eventId
            && knownScenarioKeys.has(`produce_events/${String(item.eventId)}`));
        if (!relevant.length) return [];

        const cardType = produce ? 'Produce' : 'Support';
        // Metadata polling only reads names. Media goes through the single-flight
        // official queue; mirror failures must never overwrite a successful download.

        const characterId = String(card.idolId || '').padStart(3, '0');
        const names = CHARACTER_NAMES[characterId] || [];
        const cardName = String(detail.cardName || card.cardName || '');
        return relevant.map(item => {
            const storyTitle = String(item.eventTitle || item.eventName || '');
            const row = {
                eventType: 'produce_events', eventId: String(item.eventId),
                characterId, characterName: names[0] || '', characterNameJp: names[1] || '',
                cardType, cardId, cardName, cardRarity: rawType,
                metadataStatus: cardName && storyTitle ? 'available' : 'partial',
                cardNameStatus: cardName ? 'available' : 'pending',
                storyTitleStatus: storyTitle ? 'available' : 'pending',
                metadataSource: 'shinycolors.moe', implementationSource: 'shinycolors.moe',
            };
            if (storyTitle) row.storyTitle = storyTitle;
            return row;
        });
    }

    async function checkDatasiteUpdates(knownScenarioKeys, force = false) {
        if (datasiteInFlight) return;
        const lastCheck = Number(GM_getValue(DATASITE_CHECK_KEY, 0) || 0);
        if (!force && Date.now() - lastCheck < CHECK_INTERVAL) return;
        GM_setValue(DATASITE_CHECK_KEY, Date.now());
        datasiteInFlight = true;
        try {
            const recent = await requestJson(`${DATASITE_API_ROOT}/info/recentUpdate`);
            const rows = [];
            for (const card of (Array.isArray(recent) ? recent : []).slice(0, 24)) {
                const cardType = String(card?.cardType || '').startsWith('P_') ? 'Produce'
                    : String(card?.cardType || '').startsWith('S_') ? 'Support' : '';
                enqueueOfficialTitle(cardType, String(card?.enzaId || ''), force);
                void processOfficialTitleQueue();
                try { rows.push(...await datasiteCardRows(card, knownScenarioKeys)); } catch (_) {}
            }
            if (rememberMetadata(rows)) scheduleSync();
        } catch (error) {
            console.warn('[ShinyScenarioMonitor] shinycolors.moe metadata check failed', error);
        } finally { datasiteInFlight = false; }
    }

    function pendingImplementationCount(state) {
        return (state && Array.isArray(state.items) ? state.items : []).filter(row => {
            if (!row || row.eventType !== 'produce_events' || !/^[23]\d{8}$/.test(String(row.eventId || ''))
                || !row.updateDetectedAt) return false;
            if (!row.cardName || !row.storyTitle) return true;
            if (row.staticCardStatus !== 'available') return true;
            return row.cardType === 'Produce'
                && row.dynamicCardStatus !== 'available'
                && row.dynamicCardStatus !== 'not-applicable';
        }).length;
    }

    function localDateKey(date = new Date()) {
        return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    }

    function releaseWindow(now = Date.now()) {
        const start = Date.parse(`${localDateKey(new Date(now))}T23:00:00+08:00`);
        return { start, end: start + 5 * 60 * 1000,
            active: now >= start && now < start + 5 * 60 * 1000,
            warm: now >= start - 30000 && now < start + 5 * 60 * 1000 };
    }

    function scheduleReleaseCheck() {
        clearTimeout(releaseTimer);
        const now = Date.now(), window = releaseWindow(now);
        // Wake exactly at Beijing 23:00, regardless of the computer's timezone.
        const target = now < window.start ? window.start : window.start + 24 * 60 * 60 * 1000;
        releaseTimer = setTimeout(async () => {
            metadataDirty = true;
            // Do not reset a CDN Retry-After / 429 cooldown at the boundary.
            await checkForUpdates(false);
            await processPendingOfficialResourceRequests();
            scheduleReleaseCheck();
        }, Math.max(1, target - now));
    }

    function scheduleNightlyImplementationCheck() {
        clearTimeout(nightlyTimer);
        nightlyTimer = 0;
        if (Number(GM_getValue(PENDING_CARD_COUNT_KEY, 0) || 0) < 1) return;
        const now = new Date();
        const todayKey = localDateKey(now);
        const lastCheck = String(GM_getValue(NIGHTLY_CHECK_KEY, '') || '');
        let target = new Date(`${todayKey}T23:02:00+08:00`);
        if (now >= target) {
            if (lastCheck !== todayKey) target = new Date(now.getTime() + 5000);
            else target = new Date(target.getTime() + 24 * 60 * 60 * 1000);
        }
        nightlyTimer = setTimeout(async () => {
            GM_setValue(NIGHTLY_CHECK_KEY, localDateKey());
            await checkForUpdates(true);
            scheduleNightlyImplementationCheck();
        }, Math.max(1000, target.getTime() - Date.now()));
    }

    function updatePendingSchedule(state) {
        try {
            GM_setValue(PENDING_CARD_COUNT_KEY, Number.isFinite(state.pendingImplementationCount)
                ? state.pendingImplementationCount : pendingImplementationCount(state));
            scheduleNightlyImplementationCheck();
            if (Number(state.implementationChangeCount || 0) > 0) {
                const changed = new Set(Array.isArray(state.implementationChangeKeys)
                    ? state.implementationChangeKeys : []);
                const rows = (Array.isArray(state.items) ? state.items : [])
                    .filter(row => changed.has(row.key)).slice(0, 4);
                const text = rows.map(row => {
                    const card = row.cardName || `${row.characterName || '角色待确认'}-${row.cardType || '卡片'}`;
                    return `${card}：${row.implementationChanges || '卡片资料已更新'}`;
                }).join('\n');
                GM_notification({
                    title: `闪耀色彩有 ${state.implementationChangeCount} 项卡片资料更新`,
                    text: text || '卡名、单话名或卡图状态有更新；是否实装仍以资源库的文件校验状态为准。',
                    timeout: 0,
                    onclick: () => window.open(LOCAL_WORKSHOP_URL, '_blank'),
                });
            }
        } catch (_) {}
    }

    function requestObservationReceipt(body) {
        return new Promise((resolve, reject) => {
            let settled = false, request;
            const finish = (message, receipt) => {
                if (settled) return;
                settled = true;
                clearTimeout(deadline);
                if (message) reject(new Error(message)); else resolve(receipt);
            };
            const timedOut = '等待本地工坊回执超时，尚未确认是否写入。';
            // Some userscript managers fail to dispatch a terminal event. Do not
            // block later observations or accept a late callback as a second receipt.
            const deadline = setTimeout(() => {
                finish(timedOut);
                try { request?.abort?.(); } catch (_) {}
            }, LOCAL_OBSERVATION_TIMEOUT + 1000);
            request = sendLocal(LOCAL_OBSERVATION_URL, body, {
                timeout: LOCAL_OBSERVATION_TIMEOUT,
                onload: response => {
                    if (settled) return;
                    if (!(response?.status >= 200 && response.status < 300)) {
                        finish(`本地工坊未确认写入（HTTP ${response?.status || 0}）。`); return;
                    }
                    let receipt;
                    try { receipt = JSON.parse(response.responseText); } catch (_) {}
                    const count = receipt?.pendingImplementationCount;
                    const validCount = Number.isSafeInteger(count) && count >= 0;
                    // An unrelated local GET/list endpoint may also return {items: []}.
                    // The legacy full-state POST response additionally carries its newCount.
                    const validFull = Array.isArray(receipt?.items)
                        && Number.isSafeInteger(receipt.newCount) && receipt.newCount >= 0;
                    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
                        || 'error' in receipt || receipt.ok === false || receipt.success === false
                        || (count !== undefined ? !validCount : !validFull)) {
                        finish('本地工坊返回的不是有效的写入回执。'); return;
                    }
                    if (body.inventoryReceiptId && receipt.inventoryReceiptId !== undefined
                        && receipt.inventoryReceiptId !== body.inventoryReceiptId) {
                        finish('工坊回执不属于本次清单，尚未确认同步。'); return;
                    }
                    finish(null, receipt);
                },
                onerror: () => finish(`无法连接本地工坊 ${LOCAL_BASE}，请核对启动窗口中的端口。`),
                onabort: () => finish('与本地工坊的请求已中止，尚未确认是否写入。'),
                ontimeout: () => finish(timedOut),
            });
        });
    }

    function postObservation(payload, onFailure) {
        // Serialize local observations; rebase title metadata at actual send time.
        const send = async () => {
            const body = { scriptVersion: SCRIPT_VERSION, pageUrl: location.href, compactResponse: true, ...payload };
            body.metadata = (payload.metadata || []).map(row => {
                const current = metadata.get(`${row.eventType}/${row.eventId}`);
                return current?.metadataSource === 'official-game-api' ? current : row;
            });
            let receipt;
            try { receipt = await requestObservationReceipt(body); }
            catch (error) {
                const message = error.message + (payload.metadataOnly ? ' 官方标题待重送。' : ' 清单已保留，保持页游打开即可重试。');
                reportStatus('local-http-error', message, { force: true });
                onFailure?.(message);
                return false;
            }
            if (!payload.metadataOnly) {
                updatePendingSchedule(receipt);
                void processPendingOfficialResourceRequests();
            }
            reportStatus('baseline-sent', payload.metadataOnly
                ? `已同步 ${payload.metadata.length} 话的官方卡片资料；未返回的名称继续待补。`
                : `资源清单已送达本地工坊，共 ${payload.entries.length} 段剧情。`, {
                count: payload.entries.length, assetVersion: payload.assetVersion, force: true,
            });
            return receipt;
        };
        const result = observationTail.then(send, send);
        observationTail = result.then(() => {}, () => {});
        return result;
    }

    function notifyNewEntries(rows) {
        if (!rows.length) return;
        const preview = rows.slice(0, 3).map(row => {
            const name = row.characterName || '角色待确认';
            const card = row.cardName || `${row.cardType || '卡片'} #${row.cardSequence || '?'}`;
            const title = row.storyTitle || `剧情 #${row.storySequence || '?'}（待主数据）`;
            return `${name} - ${card} - ${row.eventId} - ${title}`;
        }).join('\n');
        GM_notification({
            title: `闪耀色彩发现 ${rows.length} 段新剧情`,
            text: preview + (rows.length > 3 ? `\n……另有 ${rows.length - 3} 段` : ''),
            timeout: 0,
            onclick: () => window.open(LOCAL_WORKSHOP_URL, '_blank'),
        });
    }

    function cardResourceLabel(row) {
        const characterId = String(row.cardId || '').slice(3, 6);
        const names = CHARACTER_NAMES[characterId] || [];
        return `${names[0] || '角色待确认'} · ${row.cardId} · ${row.kind.includes('movie') ? '动态卡图 MP4' : '静态卡图'}`;
    }

    function rememberObservedKeys(storageKey, keys) {
        const previous = GM_getValue(storageKey, null);
        const known = new Set(Array.isArray(previous) ? previous : []);
        const before = known.size;
        for (const key of keys) known.add(key);
        if (!Array.isArray(previous) || known.size !== before) GM_setValue(storageKey, [...known]);
    }

    function createInventoryReceiptId() {
        const bytes = new Uint8Array(16);
        if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
        // Correlation only, never an authentication token.
        else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }

    function notifyNewCardResources(resources, receipt, receiptId) {
        const listed = new Map();
        for (const row of resources) {
            if (!/^\d{10}$/.test(row.cardId)) continue;
            for (const job of resourceJobs(row)) listed.set(`${job.kind}/${row.cardId}`, row.cardId);
        }
        rememberObservedKeys(KNOWN_RESOURCES_KEY, listed.keys());
        // Only the local workshop can compare against the durable history, including
        // the baseline shipped with the app. Never guess a delta from a browser snapshot.
        if (!receiptId || receipt?.inventoryReceiptId !== receiptId || !Array.isArray(receipt.newCardResourceKeys)) return;
        const notified = GM_getValue(RESOURCE_RECEIPTS_KEY, []);
        if (Array.isArray(notified) && notified.includes(receiptId)) return;
        const keys = [...new Set(receipt.newCardResourceKeys)].filter(key => listed.has(key));
        if (!keys.length) return;
        const groups = new Map();
        for (const key of keys) {
            const id = String(listed.get(key));
            if (!groups.has(id)) groups.set(id, []);
            groups.get(id).push(key.startsWith('produce-movie/') ? 'MP4' : '静态图');
        }
        const preview = [...groups].slice(0, 4).map(([id, kinds]) =>
            `${CHARACTER_NAMES[id.slice(3, 6)]?.[0] || '角色待确认'} · ${id} · ${kinds.join('＋')}`);
        try {
            GM_notification({
                title: `工坊首次记录：${groups.size} 张卡 · ${keys.length} 项官方卡图路径`,
                text: preview.join('\n') + (groups.size > 4 ? `\n另有 ${groups.size - 4} 张卡。` : '')
                    + '\n仅表示首次记录路径，不等于新卡实装或文件可下载。完整名单见剧情资源库。',
                timeout: 0, onclick: () => window.open(LOCAL_WORKSHOP_URL, '_blank'),
            });
            GM_setValue(RESOURCE_RECEIPTS_KEY, [...(Array.isArray(notified) ? notified : []), receiptId].slice(-32));
        } catch (_) { /* The workshop still has the full list if notifications are disabled. */ }
    }

    function notifyDownloadedResources(rows) {
        const known = new Set(GM_getValue(NOTIFIED_DOWNLOADS_KEY, []));
        const added = rows.filter(row => !known.has(row.key));
        if (!added.length) return;
        const namesReady = added.every(row => {
            const key = `${row.cardType}/${row.cardId}`, cached = titleCache.get(key);
            return committedTitleCards.has(key) && cached?.cardName
                && officialMetadataRows(cached).length > 0 && cached.events.every(event => event.title);
        });
        GM_notification({
            title: `闪耀色彩 ${added.length} 项卡图已可用`,
            text: added.map(cardResourceLabel).join('\n') + '\n实际文件已下载并通过工坊校验；已同步原日志中的资源状态。'
                + (namesReady ? '\n官方卡名和对应小标题也已写入，刷新资源库即可查看。'
                    : '\n官方名称尚待补全或确认；这条通知只确认卡图。标题写入成功后会另行提醒。'),
            timeout: 0, onclick: () => window.open(LOCAL_WORKSHOP_URL, '_blank'),
        });
        for (const row of added) known.add(row.key);
        GM_setValue(NOTIFIED_DOWNLOADS_KEY, [...known]);
    }

    function checkForUpdates(forceDatasite = false) {
        if (scanInFlight) {
            if (forceDatasite) queuedForcedScan = true;
            return scanInFlight;
        }
        // A retry for an explicit user check must not silently skip an unchanged version.
        let force = Boolean(forceDatasite || manualWait);
        scanInFlight = Promise.resolve().then(async () => {
            try {
                let result;
                do {
                    result = await scanInventory(force);
                    force = queuedForcedScan;
                    queuedForcedScan = false;
                } while (force);
                finishManualInventoryAttempt(result);
                return result;
            } catch (error) {
                const result = { ok: false, message: `读取页游资源清单失败：${error?.message || error}` };
                reportStatus('scan-error', result.message, { force: true });
                finishManualInventoryAttempt(result);
                return result;
            } finally {
                scanInFlight = null;
                void processOfficialTitleQueue();
            }
        });
        return scanInFlight;
    }

    function notifyCheckResult(ok, message) {
        try {
            GM_notification({ title: ok ? '剧情清单已同步' : '剧情清单尚未确认同步', text: message,
                timeout: 10000, onclick: () => window.open(LOCAL_WORKSHOP_URL, '_blank') });
        } catch (_) {}
    }

    function inventoryNotReady(stage, message) {
        if (inventoryRetryTimer === null && retryCount < MAX_RETRIES) {
            retryCount++;
            inventoryRetryTimer = setTimeout(() => {
                inventoryRetryTimer = null;
                void checkForUpdates();
            }, RETRY_INTERVAL);
        }
        if (inventoryRetryTimer !== null) {
            const details = retryCount === 1 && webpackRequire && lastStatusStage !== 'inventory-waiting'
                ? moduleRegistryDiagnostics() : {};
            reportStatus('inventory-waiting', message + ' 正等待页游加载，稍后自动复查。', { ...details, retryCount });
        } else {
            reportStatus(stage, message + ' 短时重试已结束；仍会定期检查。');
        }
        return { ok: false, waiting: stage, message };
    }

    function finishManualInventoryAttempt(result) {
        if (!manualWait || !result) return;
        const wait = manualWait;
        if (result.waiting && Date.now() < wait.deadline) {
            if (!wait.announced) {
                wait.announced = true;
                // Keep only an expiring timestamp in this tab, never inventory or credentials.
                try { window.sessionStorage.setItem(MANUAL_WAIT_KEY, String(wait.deadline)); } catch (_) {}
                try { GM_notification({ title: '页游清单准备中',
                    text: '请保持页游 HOME 打开；最多等待约 90 秒，获取清单后会自动提交并告知结果，无需重复点击。',
                    timeout: 7000 }); } catch (_) {}
            }
            return;
        }
        if (result.waiting) {
            const stage = result.waiting;
            clearTimeout(inventoryRetryTimer);
            inventoryRetryTimer = null;
            retryCount = MAX_RETRIES; // fall back to periodic checks until a new manual request
            result = { ok: false, message: result.message + ' 本次手动等待已结束；请确认已进入页游 HOME，可刷新页游后重新检查。后台仍会定期检查。' };
            reportStatus(stage, result.message, { force: true });
        }
        manualWait = null;
        manualCheck = null;
        try { window.sessionStorage.removeItem(MANUAL_WAIT_KEY); } catch (_) {}
        notifyCheckResult(result.ok, result.message);
        wait.resolve(result);
    }

    async function deliverPendingInventory() {
        const { payload, currentKeys, newEntries } = pendingInventory;
        let message;
        const receipt = await postObservation(payload, why => { message = why; });
        if (!receipt) {
            if (!manualCheck && !warnedInventoryDelivery) notifyCheckResult(false, message);
            warnedInventoryDelivery = true;
            return { ok: false, message };
        }
        pendingInventory = null;
        lastObservationAt = Date.now();
        rememberObservedKeys(KNOWN_KEY, currentKeys);
        try { notifyNewEntries(newEntries); } catch (_) {}
        notifyNewCardResources(payload.resources, receipt, payload.inventoryReceiptId);
        message = `本地工坊已确认收到 ${currentKeys.length} 段剧情`
            + (Number.isSafeInteger(receipt.newCount) ? `，本次新增 ${receipt.newCount} 段。` : '。');
        if (!Array.isArray(receipt.newCardResourceKeys) || !receipt.inventoryReceiptId) {
            message += ' 当前服务未提供卡图历史回执，不推测新增卡图；请在直出结束后更新并重开本地工坊。';
        }
        if (warnedInventoryDelivery && !manualCheck) notifyCheckResult(true, message);
        warnedInventoryDelivery = false;
        return { ok: true, message };
    }

    async function scanInventory(forceDatasite) {
        // Keep one exact snapshot until localhost acknowledges it. A normal retry
        // resends it without re-reading the game or losing transient discoveries.
        if (pendingInventory) {
            const result = await deliverPendingInventory();
            if (!result.ok || !forceDatasite) return result;
        }
        const manager = findAssetMap();
        if (!manager) {
            return inventoryNotReady('asset-map-missing', '页游资源清单尚未就绪，未向本地工坊提交。');
        }
        try {
            await manager.fetchHashMap();
            const version = typeof manager.getLatestVersion === 'function' ? String(manager.getLatestVersion()) : '';
            // Native fetchHashMap checks the manifest and only fetches changed chunks.
            // Unchanged versions must not walk/serialize the complete URL inventory again.
            if (version && inventoryVersion === version && !forceDatasite && !retryCount && !metadataDirty
                && Date.now() - lastObservationAt < CHECK_INTERVAL) return;
            const assetUrls = manager.getUrls();
            if (!Array.isArray(assetUrls) || assetUrls.some(url => typeof url !== 'string' || !url.trim())) {
                metadataDirty = true;
                const message = '页游资源清单格式异常（预期为路径字符串数组），未提交，也未覆盖上次基线。';
                reportStatus('scan-error', message, { force: true });
                return { ok: false, message };
            }
            const entries = applyImplementationStatus(entriesFromUrls(assetUrls), assetUrls);
            if (!entries.length) {
                unavailableAssetMaps.set(manager, Date.now() + 30000);
                if (assetMap === manager) assetMap = null;
                return inventoryNotReady('empty-asset-map', '当前清单中没有可识别的剧情路径，未提交，也未覆盖上次基线。');
            }
            clearTimeout(inventoryRetryTimer);
            inventoryRetryTimer = null;
            retryCount = 0;
            const currentKeys = entries.map(entry => entry.key);
            knownScenarioKeys = new Set(currentKeys);
            const oldKeys = GM_getValue(KNOWN_KEY, null);
            const oldSet = new Set(Array.isArray(oldKeys) ? oldKeys : []);
            const newEntries = Array.isArray(oldKeys) ? entries.filter(entry => !oldSet.has(entry.key)) : [];
            // A new official release is a reason to retry preloaded files now,
            // rather than waiting out the previous version's failure cooldown.
            if (forceDatasite || (inventoryVersion !== null && inventoryVersion !== version)) {
                for (const [key, retry] of resourceRetries) {
                    if (!retry.waitingForLogin && (!retry.serverAfter || retry.serverAfter <= Date.now())) resourceRetries.delete(key);
                }
            }
            inventoryVersion = version;
            inventoryResources = extractCardResources(assetUrls);
            const oldResources = GM_getValue(KNOWN_RESOURCES_KEY, null);
            if (Array.isArray(oldResources)) {
                const knownResources = new Set(oldResources);
                for (const row of inventoryResources) {
                    if (resourceJobs(row).some(job => !knownResources.has(`${job.kind}/${row.cardId}`))) {
                        enqueueOfficialTitle(row.cardType, row.cardId);
                    }
                }
            }
            // Upgrade the already verified diagnostic card, without importing the diagnostic's payload.
            const probe = GM_getValue(TITLE_PROBE_KEY, null);
            if (probe?.state === 'received' && probe.cardId === TITLE_PROBE_CARD
                && inventoryResources.some(row => row.cardId === TITLE_PROBE_CARD)) {
                enqueueOfficialTitle('Produce', TITLE_PROBE_CARD, forceDatasite);
            }
            // Newly discovered stories can use a previously exact mapping. No ID arithmetic.
            for (const entry of newEntries) {
                const row = metadata.get(entry.key);
                if (row) enqueueOfficialTitle(row.cardType, row.cardId);
            }
            // New story IDs may appear after a card's title response; reuse only exact cached IDs.
            for (const cached of titleCache.values()) {
                if (cached.events.some(row => newEntries.some(entry => entry.eventId === row.eventId))) stageOfficialTitles(cached);
            }
            metadataDirty = false;
            pendingInventory = { currentKeys, newEntries, payload: {
                inventoryReceiptId: createInventoryReceiptId(),
                observedAt: new Date().toISOString(),
                assetVersion: version,
                entries,
                metadata: Array.from(metadata.values()),
                resources: inventoryResources,
            } };
            const result = await deliverPendingInventory();
            checkDatasiteUpdates(new Set(currentKeys), forceDatasite);
            return result;
        } catch (error) {
            const message = `读取页游资源清单失败：${error && error.message || error}`;
            reportStatus('scan-error', message, { force: true });
            return { ok: false, message };
        }
    }

    function scheduleSync() {
        metadataDirty = true;
        clearTimeout(syncTimer);
        syncTimer = setTimeout(checkForUpdates, 1500);
    }

    function startManualInventoryCheck(deadline, announced) {
        if (manualCheck) return manualCheck;
        retryCount = 0;
        manualCheck = new Promise(resolve => { manualWait = { resolve, deadline, announced }; });
        GM_setValue(DATASITE_CHECK_KEY, 0);
        void checkForUpdates(true);
        return manualCheck;
    }

    function forceImplementationCheck() {
        return startManualInventoryCheck(Date.now() + MANUAL_READY_WAIT, false);
    }

    function resumeManualInventoryWait() {
        try {
            const value = window.sessionStorage.getItem(MANUAL_WAIT_KEY);
            if (!value) return;
            const remaining = Number(value) - Date.now();
            // A reload around the deadline still gets its final check; never revive an old request.
            if (remaining > -RETRY_INTERVAL && remaining <= MANUAL_READY_WAIT) {
                startManualInventoryCheck(Number(value), true);
            } else {
                window.sessionStorage.removeItem(MANUAL_WAIT_KEY);
            }
        } catch (_) {}
    }

    reportStatus('script-started', '监听脚本已经在页游中启动。', { force: true });
    installResourceLoginWake();
    captureWebpackRequire();
    resumeManualInventoryWait();
    scheduleNightlyImplementationCheck();
    scheduleReleaseCheck();
    setInterval(checkForUpdates, INVENTORY_INTERVAL);
    setInterval(() => processPendingOfficialResourceRequests(), RESOURCE_POLL_INTERVAL);
    GM_registerMenuCommand('立即检查剧情与页游实装状态', forceImplementationCheck);
    GM_registerMenuCommand('打开剧情整理工坊', () => window.open(LOCAL_WORKSHOP_URL, '_blank'));
    GM_registerMenuCommand('设置本地工坊回传端口（当前 ' + port + '）', () => {
        const input = window.prompt('请输入工坊启动窗口中的本机端口号（默认 8000）。保存后请刷新页游标签页。', String(port));
        if (input === null) return;
        const next = portNumber(input);
        if (!next) { window.alert('端口必须是 1 至 65535 的整数；未更改设置。'); return; }
        if (next !== port) void switchLocalPort(next);
    });
    GM_registerMenuCommand('查看官方卡图抓取记录', () => window.open(LOCAL_ATTEMPTS_URL, '_blank'));
    GM_registerMenuCommand('核验灯织新 P 卡官方标题（手动）', openOfficialTitleProbe);
    initializeOfficialTitleProbe();
})();
