(function () {
    'use strict';

    const core = window.GameUpdateMonitorCore;
    const badge = document.getElementById('game-update-badge');
    const note = document.getElementById('game-update-note');
    const list = document.getElementById('game-update-list');
    const refreshButton = document.getElementById('game-update-refresh');
    const checkLink = document.getElementById('game-update-check');
    const catalogNote = document.getElementById('game-update-catalog-status');
    const cardDiscovery = document.getElementById('game-update-card-discovery');
    let discoverySignature = '';
    const acknowledgeButton = document.getElementById('game-update-acknowledge');
    const rebuildLabelsButton = document.getElementById('game-update-rebuild-labels');
    const portableSnapshotMode = Boolean(globalThis.SSV_PORTABLE_LIBRARY_SNAPSHOT);
    if (!core || !badge || !note || !list || !refreshButton || !acknowledgeButton) return;
    let libraryLabels = { cards: {}, activities: {}, stories: {}, stats: {} };
    let rebuildingLabels = false;
    let lastExpandedRoot = null;
    let lastTreeSignature = '';
    let monitorVisible = typeof IntersectionObserver !== 'function';
    let loadPromise = null;
    let checkRequestedAt = 0;
    let catalogRequestPending = false;
    let catalogRequestError = '';
    let catalogAcceptedAt = 0;
    let lastMonitorData = null;
    const cardResources = window.GameCardResources.create({ container: list, onReady: () => load(), portable: portableSnapshotMode });
    const collapseAllButton = document.createElement('button');
    collapseAllButton.type = 'button';
    collapseAllButton.className = 'monitor-collapse-float';
    collapseAllButton.hidden = true;
    collapseAllButton.innerHTML = '<span class="monitor-collapse-icon" aria-hidden="true">↑</span><span>收起</span>';
    collapseAllButton.setAttribute('aria-label', '收起全部已展开项目并返回当前大类标题');
    document.body.appendChild(collapseAllButton);

    function topLevelDetails(details) {
        if (!details || !details.isConnected) return null;
        if (details.matches('.monitor-update-log')) return details;
        return details.closest('.monitor-tree-node[data-depth="0"]') || details;
    }

    function syncCollapseAllButton() {
        collapseAllButton.hidden = !monitorVisible || Boolean(list.closest('[hidden]'))
            || !Array.from(list.querySelectorAll('details[open]')).some(node => !node.closest('[hidden]'));
    }
    window.addEventListener('ssv-workspace-view-changed', syncCollapseAllButton);
    window.addEventListener('ssv-workspace-library-changed', syncCollapseAllButton);

    if (typeof IntersectionObserver === 'function') {
        new IntersectionObserver(entries => {
            monitorVisible = entries.some(entry => entry.isIntersecting);
            syncCollapseAllButton();
        }).observe(list);
    }

    collapseAllButton.addEventListener('click', () => {
        const anchor = lastExpandedRoot && lastExpandedRoot.isConnected && !lastExpandedRoot.closest('[hidden]')
            ? lastExpandedRoot
            : Array.from(list.querySelectorAll('.monitor-tree-node[data-depth="0"][open]')).find(node => !node.closest('[hidden]'));
        const summary = anchor && anchor.querySelector(':scope > summary');
        Array.from(list.querySelectorAll('details[open]')).reverse().forEach(details => {
            if (!details.closest('[hidden]')) details.open = false;
        });
        lastExpandedRoot = null;
        collapseAllButton.hidden = true;
        requestAnimationFrame(() => summary && summary.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    });

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    function localTime(value) {
        if (!value) return '尚未扫描';
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
    }

    function applyLibraryLabels(items) {
        const cards = libraryLabels && libraryLabels.cards || {};
        const activities = libraryLabels && libraryLabels.activities || {};
        const stories = libraryLabels && libraryLabels.stories || {};
        return (Array.isArray(items) ? items : []).map(item => {
            const row = Object.assign({}, item);
            const story = stories[`${row.eventType || ''}/${row.eventId || ''}`];
            // Listener metadata comes from the page game itself. A cached
            // catalogue title is only a fallback and must never downgrade or
            // replace a newer official value.
            if (!row.storyTitle && story && story.storyTitle) {
                row.storyTitle = story.storyTitle;
                row.metadataSource = story.source || row.metadataSource;
            }
            if (row.eventType === 'produce_events' && /^[23]\d{8}$/.test(String(row.eventId || ''))) {
                const metadata = cards[String(row.eventId).slice(0, 7)];
                if (!row.cardName && metadata && metadata.cardName) row.cardName = metadata.cardName;
            } else if (row.eventType === 'game_event_communications') {
                const match = String(row.eventId || '').match(/^4001(\d{3})\d{2}$/);
                const metadata = match && activities[match[1]];
                if (!row.activityLabel && metadata && metadata.label) row.activityLabel = metadata.label;
            }
            return row;
        });
    }

    function statusChipMarkup(chip) {
        return `<span class="monitor-status-chip ${escapeHtml(chip.tone || '')}"><b>${escapeHtml(chip.label)}</b>${escapeHtml(chip.text)}</span>`;
    }

    function implementationMarkup(node) {
        if (!node || !['produce-card', 'support-card', 'game-event'].includes(node.category)) return '';
        const rows = Array.isArray(node.children) ? node.children : [];
        const candidates = rows.filter(row => row.officialScenarioConfirmed === false).length;
        const provenance = candidates ? statusChipMarkup({ label: '公开目录', text: candidates === rows.length
            ? '候选 · 待页游确认' : `${candidates} 话待页游确认`, tone: 'pending' }) : '';
        if (candidates && candidates === rows.length) return provenance;
        const statuses = rows.map(row => node.category === 'game-event'
            ? row.activityImplementationStatus || (row.updateKind === 'preload' ? 'missing' : 'pending')
            : core.cardImplementationStatus(row));
        const implemented = statuses.some(status => status === 'available');
        const unimplemented = statuses.some(status => status === 'missing');
        const status = implemented ? '已实装' : unimplemented ? '未实装' : '待检测';
        const tone = implemented ? 'good' : unimplemented ? 'missing' : 'pending';
        return provenance + statusChipMarkup({ label: '页游实装状态', text: status, tone });
    }

    function childMarkup(row) {
        const source = row.officialScenarioConfirmed === false
            ? '公开目录候选（shinycolors.moe）· 尚未经页游剧情清单确认'
            : row.storyTitle
            ? row.metadataSource === 'official-game-api'
                ? '名称已由页游主数据补齐'
                : '名称已由 shinycolors.moe 自动补齐'
            : `${row.categoryLabel || '剧情'} · 根据资源编号自动分类`;
        const isCard = row.eventType === 'produce_events' && /^[23]\d{8}$/.test(String(row.eventId || ''));
        const changeText = row.implementationChanges && row.officialScenarioConfirmed !== false
            ? ` · 本次更新：${isCard ? '卡片资料或页游实装状态变更' : row.implementationChanges}`
            : '';
        return `<article class="monitor-row monitor-child${row.unread ? ' unread' : ''}" data-event-type="${escapeHtml(row.eventType)}" data-event-id="${escapeHtml(row.eventId)}">
            <div class="monitor-copy">
                <strong>${escapeHtml(core.childDisplayLine(row))}</strong>
                <span>${row.officialScenarioConfirmed === true ? '页游剧情清单已确认 · ' : ''}${escapeHtml(source)} · 首次发现 ${escapeHtml(localTime(row.firstSeenAt))}${escapeHtml(changeText)}</span>
            </div>
            <button class="monitor-use" type="button">填入工坊</button>
        </article>`;
    }

    function bindUseButtons(container) {
        container.querySelectorAll('.monitor-use').forEach(button => {
            button.addEventListener('click', () => {
                const row = button.closest('.monitor-row');
                const type = document.getElementById('event-type');
                const id = document.getElementById('event-id');
                if (type && Array.from(type.options).some(option => option.value === row.dataset.eventType)) {
                    type.value = row.dataset.eventType;
                }
                if (id) id.value = row.dataset.eventId;
                window.SSVWorkspace?.show('workbench', { focus: true });
                const fetchById = document.getElementById('fetch-by-id');
                if (fetchById) fetchById.open = true;
                document.querySelector('.fetch-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        });
    }

    function downloadFilename(response, fallback) {
        const disposition = response.headers.get('Content-Disposition') || '';
        const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
        if (encoded) {
            try { return decodeURIComponent(encoded[1]); } catch (_) {}
        }
        return fallback;
    }

    async function exportScenarioGroup(node, button) {
        const eventIds = (node.children || []).map(row => row.eventId).filter(Boolean);
        if (!node.eventType || !eventIds.length) return;
        button.disabled = true;
        const oldText = button.textContent;
        button.textContent = '正在抓取并打包…';
        note.textContent = `正在获取 ${node.label} 的 ${eventIds.length} 话日文 JSON，并转换为可翻译 CSV。`;
        try {
            const response = await fetch('./api/export-scenario-group', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    eventType: node.eventType,
                    eventIds,
                    groupLabel: node.label,
                    updateDetectedAt: (node.children || []).map(row => row.updateDetectedAt).find(Boolean) || '',
                    translator: window.SSVWorkshopSettings
                        ? window.SSVWorkshopSettings.translatorName()
                        : '',
                }),
            });
            if (!response.ok) {
                const body = await response.json().catch(() => ({}));
                throw new Error(body.error || `HTTP ${response.status}`);
            }
            const blob = await response.blob();
            // A proxy/error page may arrive with HTTP 200; it is not a text pack.
            const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
            if (header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 3 || header[3] !== 4)
                throw new Error('服务未返回有效的剧情 ZIP，请重新检查。');
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = downloadFilename(response, `${String(node.code || 'scenario-group').replace(/_/g, '')}.zip`);
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            note.textContent = `已导出 ${node.label}：${eventIds.length} 份 CSV；文件内已按每话标题自动命名。`;
        } catch (error) {
            globalThis.SSVFeedbackCapture?.record('text-pack', 'SSV-TXT-ZIP', 'zip');
            note.textContent = `整组 CSV 导出失败：${error.message}`;
        } finally {
            button.disabled = false;
            button.textContent = oldText;
        }
    }

    function groupExportMarkup(node) {
        if (!node.trainingGroup && !['produce-card', 'support-card', 'game-event', 'special'].includes(node.category)) return '';
        const candidate = node.children.some(row => row.officialScenarioConfirmed === false);
        return `<div class="monitor-group-actions">
            <span>${candidate ? '本组含公开目录候选；页游剧情尚未全部确认，整组 CSV 可能暂时无法取得。' : '整组操作会抓取当前分组全部日文剧情，并生成可直接翻译／回灌的 CSV。'}</span>
            <button class="monitor-group-export" type="button">获取整组 CSV（ZIP）</button>
        </div>`;
    }

    function bindGroupExport(container, node) {
        const button = container.querySelector('.monitor-group-export');
        if (button) button.addEventListener('click', () => exportScenarioGroup(node, button));
    }

    function countText(node) {
        const total = Number(node.totalCount || 0);
        if (node.kind === 'scenario-group') {
            return `${total} 话`;
        }
        if (node.kind === 'character-type' && (node.label === 'P卡' || node.label === 'S卡')) {
            const cards = Array.isArray(node.children) ? node.children.length : 0;
            return `${cards} 张卡`;
        }
        if (node.kind === 'update-day') return `${Array.isArray(node.children) ? node.children.length : 0} 组`;
        return `${total} 条`;
    }

    function treeMarkup(node, depth, openKeys) {
        const open = openKeys.has(node.treeKey);
        // Implementation belongs to the card/activity as a whole. Do not
        // repeat resource-state chips on every child story.
        const implementation = implementationMarkup(node);
        return `<details class="monitor-tree-node monitor-tree-${escapeHtml(node.kind)}" data-tree-key="${escapeHtml(node.treeKey)}" data-depth="${depth}"${open ? ' open' : ''}>
            <summary class="monitor-tree-summary">
                <div class="monitor-copy">
                    <strong>${escapeHtml(node.label)}</strong>
                    <span>${node.code ? `<code class="monitor-group-code">${escapeHtml(node.code)}</code> · ` : ''}${escapeHtml(node.description || '')}</span>
                </div>
                <div class="monitor-tree-meta">${implementation}<span class="monitor-group-count">${escapeHtml(countText(node))}</span></div>
            </summary>
            <div class="monitor-tree-children"><div class="monitor-lazy-note">展开后加载下一级内容。</div></div>
        </details>`;
    }

    function indexTree(nodes, target) {
        for (const node of nodes) {
            target.set(node.treeKey, node);
            if (node.kind !== 'scenario-group') indexTree(node.children || [], target);
        }
    }

    function bindTreeNodes(container, nodeMap, openKeys) {
        Array.from(container.children).forEach(details => {
            if (!details.matches || !details.matches('.monitor-tree-node')) return;
            const node = nodeMap.get(details.dataset.treeKey);
            if (!node || details.dataset.treeBound === 'true') return;
            details.dataset.treeBound = 'true';
            const materialize = () => {
                if (details.dataset.childrenRendered === 'true') return;
                const childContainer = details.querySelector(':scope > .monitor-tree-children');
                const depth = Number(details.dataset.depth || 0) + 1;
                if (node.kind === 'scenario-group') {
                    const confirmed = node.children.filter(row => row.officialScenarioConfirmed !== false);
                    childContainer.innerHTML = (confirmed.length ? cardResources.markup({ ...node, children: confirmed }) : '') + groupExportMarkup(node)
                        + node.children.map(row => childMarkup(row)).join('');
                    bindUseButtons(childContainer);
                    bindGroupExport(childContainer, node);
                    cardResources.bind(childContainer);
                } else {
                    childContainer.innerHTML = node.children.length
                        ? node.children.map(child => treeMarkup(child, depth, openKeys)).join('')
                        : '<div class="monitor-lazy-note">此分类暂时没有剧情。</div>';
                    bindTreeNodes(childContainer, nodeMap, openKeys);
                }
                details.dataset.childrenRendered = 'true';
            };
            details.addEventListener('toggle', () => {
                if (details.open) {
                    lastExpandedRoot = topLevelDetails(details);
                    materialize();
                }
                requestAnimationFrame(syncCollapseAllButton);
            });
            if (details.open) {
                lastExpandedRoot = topLevelDetails(details);
                materialize();
            }
        });
    }

    function contentSignature(data, rows) {
        const stableRows = rows.map(row => [
            row.eventType || '', row.eventId || '', Boolean(row.unread),
            row.updateDetectedAt || '', row.updateKind || '', row.officialScenarioConfirmed ?? null, row.metadataSource || '',
            row.cardName || '', row.storyTitle || '', row.activityLabel || '',
            row.pageImplementationStatus || '', row.activityImplementationStatus || '',
            row.cardId || '', row.staticCardStatus || '', row.dynamicCardStatus || '',
            row.staticCardVerification || '', row.cardReleaseAt || '',
            row.staticCardSyncStatus || '', row.dynamicCardSyncStatus || '',
            row.staticCardSaved || '', row.dynamicCardSaved || '',
            row.staticCardSource || '', row.dynamicCardSource || '',
        ]);
        return JSON.stringify({
            initialized: Boolean(data.initialized),
            rows: stableRows,
        });
    }

    function renderMonitorStatus(data) {
        const unread = Number(data.unreadCount || 0);
        const total = Number(data.totalCount || 0);
        const listener = data.listenerStatus || {};
        acknowledgeButton.disabled = unread === 0;
        const counts = `${unread} 条未读 / ${total} 条记录`;
        if (portableSnapshotMode) {
            badge.textContent = data.initialized || total ? counts : '资源库快照尚未建立';
            badge.className = unread ? 'badge warn' : 'badge';
            note.textContent = data.initialized || total
                ? `便携包内置资源库快照：${localTime(data.lastObservedAt)}。刷新列表只读取包内现有记录。`
                : '当前便携包没有可读取的资源库快照。';
            if (catalogNote) catalogNote.hidden = true;
            return;
        }
        const status = core.monitorCheckStatus(data, Date.now(), checkRequestedAt);
        const officialText = {
            fresh: '页游清单已回传', stale: '页游清单已过期', failed: '页游检查失败',
            waiting: '等待本次页游回传', unconfirmed: '尚无完整清单回执',
        }[status.official];
        const officialHint = {
            fresh: '', stale: '超过 20 分钟未收到新的完整清单；这不代表没有更新。',
            failed: '本次未能确认完整清单已同步。', waiting: '打开页游不等于已同步。',
            unconfirmed: '请在已登录的页游 HOME 启用监听脚本。',
        }[status.official];
        const fullAt = data.lastFullObservationAt ? `最近完整回传：${localTime(data.lastFullObservationAt)}。`
            : data.lastObservedAt ? `历史回传：${localTime(data.lastObservedAt)}（不能据此确认是完整清单）。` : '';
        const listenerText = listener.message ? `监听：${listener.message}（${localTime(listener.reportedAt)}，脚本 ${listener.scriptVersion || '未知版本'}）。` : '';
        badge.textContent = `${officialText} · ${counts}`;
        const catalogProblem = ['partial', 'error'].includes(status.catalog) || catalogRequestError;
        badge.className = status.official !== 'fresh' || unread || catalogProblem ? 'badge warn' : 'badge good';
        note.textContent = `${officialText}。${officialHint}${fullAt}${listenerText}${data.assetVersion ? '资源版本：' + data.assetVersion + '。' : ''}`;
        if (!catalogNote) return;
        const result = data.enrichmentStatus || {};
        const when = status.checkedAt ? `（${localTime(status.checkedAt)}${status.catalogStale ? '，历史结果' : ''}）` : '';
        const resultCounts = `检查 ${Number(result.checkedCards || 0)} 张卡、${Number(result.updatedStories || 0)} 话；新增 ${Number(result.newCandidates || 0)} 话候选。`;
        const waitingForCatalog = catalogAcceptedAt && !(Date.parse(status.checkedAt) >= Math.floor(catalogAcceptedAt / 1000) * 1000);
        let catalogText;
        if (catalogRequestPending) catalogText = '正在向本地工坊提交目录检查。';
        else if (status.catalog === 'running') catalogText = '目录核对中，尚未收到本次结果；列表每 30 秒自动读取。';
        else if (waitingForCatalog) catalogText = '已受理检查，尚无本次结果；列表每 30 秒自动读取。';
        else if (status.catalog === 'error') catalogText = `检查失败${when}：${result.message || result.errors?.[0] || '未能读取目录'}。`;
        else if (status.catalog === 'partial') catalogText = `仅部分完成${when}：${resultCounts}未能核对全部条目。`;
        else if (status.catalog === 'complete') catalogText = `核对完成${when}：${resultCounts}`;
        else catalogText = '尚无目录检查结果。';
        const requestProblem = catalogRequestError ? `本次请求未取得受理回执：${catalogRequestError}。以下是服务端已有状态：` : '';
        catalogNote.textContent = `公开目录（shinycolors.moe）：${requestProblem}${catalogText}目录候选不代表页游已实装。`;
    }

    function renderCardDiscovery(batch) {
        if (!cardDiscovery) return;
        const keys = Array.isArray(batch?.keys) ? batch.keys : [];
        const signature = JSON.stringify([batch?.observedAt, keys]);
        if (signature === discoverySignature) return;
        discoverySignature = signature;
        const groups = new Map();
        for (const key of new Set(keys)) {
            const m = /^(produce-still|support-still|produce-movie)\/(\d{10})$/.exec(key);
            if (!m) continue;
            if (!groups.has(m[2])) groups.set(m[2], []);
            groups.get(m[2]).push(m[1] === 'produce-movie' ? '动态卡图 MP4' : '静态卡图');
        }
        cardDiscovery.hidden = !groups.size;
        const ul = cardDiscovery.querySelector('ul');
        ul.replaceChildren();
        if (!groups.size) return;
        cardDiscovery.querySelector('summary').textContent = `最近一次新增卡图路径 · ${groups.size} 张卡（${localTime(batch.observedAt)}）`;
        for (const [id, kinds] of groups) {
            const li = document.createElement('li');
            li.textContent = `${core.CHARACTERS[id.slice(3, 6)]?.zh || '角色待确认'} · ${id} · ${kinds.join('＋')}`;
            ul.appendChild(li);
        }
    }

    function render(data) {
        lastMonitorData = data;
        renderCardDiscovery(data.lastCardResourceDiscovery);
        renderMonitorStatus(data);
        const unread = Number(data.unreadCount || 0);
        const total = Number(data.totalCount || 0);

        const rows = applyLibraryLabels(data.items);
        const signature = contentSignature(data, rows);
        if (signature === lastTreeSignature && list.childElementCount) {
            cardResources.repaint();
            syncCollapseAllButton();
            return;
        }
        lastTreeSignature = signature;
        lastExpandedRoot = null;
        if (!rows.length) {
            list.innerHTML = `<div class="empty-state">${data.initialized ? '基线已建立，目前没有记录。' : portableSnapshotMode ? '此便携包没有内置资源库记录。' : '等待页游监听脚本送来第一份资源清单。'}</div>`;
            return;
        }
        const openTreeKeys = new Set(Array.from(
            list.querySelectorAll('.monitor-tree-node[open]'), item => item.dataset.treeKey
        ));
        const hierarchy = core.buildScenarioHierarchy(rows);
        const updateLog = core.buildUpdateLog(rows);
        const nodeMap = new Map();
        indexTree(hierarchy, nodeMap);
        indexTree(updateLog, nodeMap);
        const updateLogBody = updateLog.length
            ? updateLog.map(node => treeMarkup(node, 0, openTreeKeys)).join('')
            : '<div class="monitor-lazy-note">升级后的新发现会按日期保存在这里；旧基线不会被误报为更新。</div>';
        list.innerHTML = `<section id="library-pane-updates" class="monitor-update-log${unread ? ' unread' : ''}" role="tabpanel" aria-labelledby="library-tab-updates">
            <p class="workspace-hint">${unread ? `${unread} 条未读` : `${updateLog.length} 个日期`} · 按发现日期整理；标记已读后历史记录仍会保留。</p>
            <div class="monitor-update-log-days">${updateLogBody}</div>
        </section>
        <section id="library-pane-all" class="monitor-library" role="tabpanel" aria-labelledby="library-tab-all">
            <div class="monitor-library-heading">
                <div><strong>完整资源库</strong><span>按活动、育成、特殊剧情以及组合／角色／卡片分层浏览</span></div>
                <span>${total} 条剧情</span>
            </div>
            <div class="monitor-library-tree">${hierarchy.map(node => treeMarkup(node, 0, openTreeKeys)).join('')}</div>
        </section>`;
        const logDays = list.querySelector('.monitor-update-log-days');
        const libraryTree = list.querySelector('.monitor-library-tree');
        if (logDays) bindTreeNodes(logDays, nodeMap, openTreeKeys);
        if (libraryTree) bindTreeNodes(libraryTree, nodeMap, openTreeKeys);
        window.SSVWorkspace?.applyLibraryTab();
        syncCollapseAllButton();
    }

    async function load() {
        if (rebuildingLabels) return;
        if (loadPromise) return loadPromise;
        loadPromise = loadCurrentState();
        try { await loadPromise; } finally { loadPromise = null; }
    }

    async function startCatalogCheck() {
        // Keep the link's ordinary new-tab navigation. Only this explicit
        // action submits a check; initial load, refresh and polling stay GETs.
        if (portableSnapshotMode || catalogRequestPending) return;
        checkRequestedAt = Date.now();
        catalogAcceptedAt = 0;
        catalogRequestPending = true;
        catalogRequestError = '';
        renderMonitorStatus(lastMonitorData || {});
        try {
            const response = await fetch('./api/game-update-catalog-check', {
                method: 'POST', body: '', signal: AbortSignal.timeout(15000),
            });
            const receipt = await response.json().catch(() => null);
            if ([404, 501].includes(response.status)) throw new Error('当前服务不支持独立目录检查；确认没有直出任务后，用新版工坊重新启动服务。');
            if (!response.ok) throw new Error(receipt?.error || `HTTP ${response.status}`);
            if (receipt?.started !== true && receipt?.running !== true) throw new Error('未返回已启动或进行中的检查');
            catalogAcceptedAt = checkRequestedAt;
        } catch (error) {
            catalogRequestError = error.message || '请求失败';
        } finally {
            catalogRequestPending = false;
            renderMonitorStatus(lastMonitorData || {});
            void load();
        }
    }

    async function loadCurrentState() {
        refreshButton.disabled = true;
        try {
            await cardResources.sync();
            const [response, labelsResponse] = await Promise.all([
                fetch('./api/game-update-monitor', { cache: 'no-store', signal: AbortSignal.timeout(20000) }),
                fetch('./api/scenario-library-labels', { cache: 'no-store', signal: AbortSignal.timeout(20000) }).catch(() => null),
            ]);
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            if (!Array.isArray(data.items)) throw new Error('资源库接口未返回有效的记录列表');
            if (labelsResponse && labelsResponse.ok) {
                libraryLabels = await labelsResponse.json().catch(() => libraryLabels);
            }
            render(data);
        } catch (error) {
            badge.textContent = '监听接口不可用';
            badge.className = 'badge warn';
            note.textContent = `暂时无法刷新资源库：${error.message}。请确认本地服务仍运行，再点“刷新列表”；不要为此中断正在直出的任务。`;
        } finally {
            refreshButton.disabled = false;
        }
    }

    async function rebuildLibraryLabels() {
        if (!rebuildLabelsButton || rebuildingLabels) return;
        rebuildingLabels = true;
        rebuildLabelsButton.disabled = true;
        refreshButton.disabled = true;
        const oldText = rebuildLabelsButton.textContent;
        rebuildLabelsButton.textContent = '正在扫描全库名称…';
        note.textContent = '正在批量读取角色卡列表，并扫描各期活动的实际发言人。首次补全可能需要数分钟；完成后结果会保存在本地。';
        try {
            const response = await fetch('./api/rebuild-scenario-library-labels', {
                method: 'POST',
                body: '',
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
            libraryLabels = result;
            lastTreeSignature = '';
            const stats = result.stats || {};
            const monitorResponse = await fetch('./api/game-update-monitor', { cache: 'no-store' });
            const monitorData = await monitorResponse.json().catch(() => ({}));
            if (!monitorResponse.ok) throw new Error(monitorData.error || `HTTP ${monitorResponse.status}`);
            render(monitorData);
            note.textContent = `资料库名称已补全：角色卡 ${stats.namedCardGroups || 0}/${stats.knownCardGroups || 0} 张，活动 ${stats.namedActivityGroups || 0}/${stats.knownActivityGroups || 0} 期。未命中的新卡会在资料站更新或页游主数据到达后自动补入。`;
        } catch (error) {
            note.textContent = `全库名称补全失败：${error.message}`;
        } finally {
            rebuildingLabels = false;
            rebuildLabelsButton.disabled = false;
            rebuildLabelsButton.textContent = oldText;
            refreshButton.disabled = false;
        }
    }

    async function acknowledge() {
        acknowledgeButton.disabled = true;
        try {
            const response = await fetch('./api/game-update-acknowledge', { method: 'POST', body: '' });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            render(data);
        } catch (error) {
            note.textContent = `标记已读失败：${error.message}`;
        }
    }

    if (checkLink && !portableSnapshotMode) {
        const port = core.localWorkshopPort(window.location);
        // A fragment is not included in the site's HTTP request. Pass only
        // the port number, never the workshop URL, path or query string.
        if (port) checkLink.hash = `ssv-workshop-port=${port}`;
        checkLink.addEventListener('click', startCatalogCheck);
    }
    refreshButton.addEventListener('click', load);
    acknowledgeButton.addEventListener('click', acknowledge);
    if (rebuildLabelsButton) rebuildLabelsButton.addEventListener('click', rebuildLibraryLabels);
    load();
    setInterval(load, 30000);
})();
