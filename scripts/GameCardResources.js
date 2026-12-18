(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.GameCardResources = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';
    const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g,
        ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch]));
    const keyOf = (kind, id) => `${kind}/${id}`;
    function resourceDefinition(kind, id) {
        if (!/^\d{10}$/.test(String(id))) return null;
        const paths = {
            'produce-still': `images/content/idols/card/${id}.jpg`,
            'support-still': `images/content/support_idols/card/${id}.jpg`,
            'produce-movie': `movies/idols/card/${id}.mp4`,
        };
        if (!paths[kind]) return null;
        return { path: paths[kind], movie: kind === 'produce-movie', prefix: kind === 'produce-movie' ? 'dynamicCard' : 'staticCard' };
    }
    function describe(row, kind, request, action, listenerActive) {
        const definition = resourceDefinition(kind, row.cardId);
        const local = request ? request.status === 'ready' : row[definition.prefix + 'SyncStatus'] === 'synced';
        if (local) {
            const source = row[definition.prefix + 'Source'];
            const sourceText = { 'official-game-session': '页游官方获取', 'local-import': '手动载入', 'community-mirror': '资源站镜像' }[source] || '来源未记录';
            return { local: true, text: action?.error || `本地文件可用（${sourceText}）；播放和直出优先使用本地缓存`, tone: action?.error ? 'warn' : 'good' };
        }
        if (action?.busy) return { disabled: true, text: '正在提交官方获取请求……', button: '正在提交…' };
        if (request?.status === 'pending') {
            const attempt = request.lastAttempt || {};
            const retry = attempt.result === 'retry';
            const waitingHome = retry && attempt.errorCode === 'hash-not-ready' && !attempt.nextRetryAt;
            let text = waitingHome ? '等待进入已登录的页游 HOME，届时自动继续；尚未发起文件下载。'
                : retry ? `官方获取暂未成功：${attempt.reason || '网络或资源暂不可用'}。` : '已排队，等待页游监听脚本获取。';
            if (retry && !waitingHome && attempt.nextRetryAt) {
                const time = new Date(attempt.nextRetryAt);
                if (!Number.isNaN(time.getTime())) text += ` 下次尝试不早于 ${time.toLocaleTimeString('zh-CN', { hour12: false })}。`;
            }
            if (listenerActive === false) text += ' 尚未检测到活跃监听，请登录页游 HOME 并启用脚本，勿让该标签休眠。';
            else text += ' 无需打开卡剧情；完成后这里会自动刷新。';
            const beijingSeconds = Math.floor((Date.now() / 1000 + 8 * 3600) % 86400);
            if (definition.movie && beijingSeconds >= 22 * 3600 + 59 * 60 + 30 && beijingSeconds < 23 * 3600 + 5 * 60)
                text += ' 当前为更新窗口，脚本优先静态卡图，MP4 会延后至 23:05 后尝试。';
            if (action?.error) text += ` ${action.error}`;
            return { disabled: true, text, button: waitingHome ? '等待页游 HOME' : retry ? '等待自动重试' : '等待页游获取', tone: retry ? 'warn' : '' };
        }
        if (action?.error) return { text: action.error, button: '重试官方获取', tone: 'warn' };
        const status = row[definition.prefix + 'Status'];
        return { text: ['listed', 'available'].includes(status)
            ? '官方清单已列出；尚未下载校验，不代表本地已有文件'
            : '官方文件尚未验证；可请求页游直取，未开放时会等待重试' };
    }
    function create({ container, onReady, portable = false }) {
        const rows = new Map(), actions = new Map();
        let requests = new Map(), listenerActive = null, timer = 0, syncing = null;
        const requestJson = async (url, init = {}) => {
            const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000), ...init });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
            return result;
        };
        function resourceMarkup(row, kind) {
            const definition = resourceDefinition(kind, row.cardId), key = keyOf(kind, row.cardId);
            const state = describe(row, kind, requests.get(key), actions.get(key), listenerActive);
            const format = definition.movie ? 'MP4' : 'JPG', label = definition.movie ? '动态卡图 MP4' : '静态卡图 JPG';
            const primary = state.local
                ? `<a class="button-link monitor-resource-local" href="./assets/${definition.path}" target="_blank" rel="noopener noreferrer">打开本地 ${format}</a>`
                : `<button class="monitor-resource-official" type="button" ${state.disabled || portable ? 'disabled' : ''}>${escape(state.button || `从页游获取 ${format}`)}</button>`;
            return `<div class="monitor-card-resource" data-resource-kind="${kind}" data-resource-path="${definition.path}">
                <div class="monitor-resource-info"><b>${label}</b><span class="monitor-resource-state ${escape(state.tone || '')}" role="status">${escape(state.text)}</span></div>
                <div class="monitor-card-resource-actions">${primary}${state.local ? `<a class="monitor-resource-download" href="./assets/${definition.path}" download="${row.cardId}.${format.toLowerCase()}">下载 ${format}</a>` : ''}
                    <details class="monitor-resource-alternatives"><summary>备用${definition.movie ? '与导入' : '下载'}</summary>
                        <div><a class="button-link monitor-resource-mirror" href="https://cf-static.shinycolors.moe/${definition.path}" target="_blank" rel="noopener noreferrer" title="第三方 shinycolors.moe 镜像，不是页游官方来源">资源站镜像（非官方）</a>
                        ${definition.movie ? `<label class="monitor-resource-upload"><input type="file" accept=".mp4,video/mp4" ${actions.get(key)?.busy ? 'disabled' : ''}><span>载入本地 MP4</span></label>` : ''}</div>
                    </details>
                </div>
            </div>`;
        }
        function markup(node) {
            if (!['produce-card', 'support-card'].includes(node.category)) return '';
            const row = (node.children || []).find(item => item.cardId) || {};
            const id = String(row.cardId || '');
            if (!/^\d{10}$/.test(id)) return '<section class="monitor-card-resources pending"><strong>本卡资源</strong><span>尚未取得有效卡资源 ID；剧情仍可先行翻译。</span></section>';
            const produce = node.category === 'produce-card';
            rows.set(id, { ...row, cardId: id, cardType: produce ? 'Produce' : 'Support' });
            return cardMarkup(rows.get(id));
        }
        function cardMarkup(row) {
            const produce = row.cardType === 'Produce';
            return `<section class="monitor-card-resources" data-card-id="${row.cardId}">
                <div class="monitor-card-resource-heading"><strong>本卡资源</strong><code>${row.cardId}</code></div>
                ${resourceMarkup(row, produce ? 'produce-still' : 'support-still')}${produce ? resourceMarkup(row, 'produce-movie') : ''}
                <p class="monitor-resource-help">${portable ? '当前为离线资源库快照；官方获取需使用带监听功能的完整工坊。' : '官方获取需登录页游 HOME 并启用监听脚本；无需持卡或打开卡剧情。视频仅在点击后下载，失败不会自动改用资源站。'}</p>
            </section>`;
        }
        function repaint() {
            for (const section of container.querySelectorAll('.monitor-card-resources[data-card-id]')) {
                const row = rows.get(section.dataset.cardId);
                if (!row) continue;
                const html = cardMarkup(row);
                if (section._resourceMarkup === html) continue;
                const open = new Set(Array.from(section.querySelectorAll('.monitor-resource-alternatives[open]'), el => el.closest('[data-resource-kind]').dataset.resourceKind));
                const template = document.createElement('template'); template.innerHTML = html;
                const replacement = template.content.firstElementChild;
                replacement._resourceMarkup = html;
                for (const details of replacement.querySelectorAll('.monitor-resource-alternatives'))
                    details.open = open.has(details.closest('[data-resource-kind]').dataset.resourceKind);
                section.replaceWith(replacement); bind(replacement);
            }
            schedule();
        }
        function schedule() {
            clearTimeout(timer);
            if (!portable && !document.hidden && Array.from(requests.values()).some(request => request.status === 'pending' && rows.has(request.cardId)))
                timer = setTimeout(() => sync(true), 5000);
        }
        async function sync(notify = false) {
            if (portable) return;
            if (syncing) return syncing;
            syncing = (async () => {
                try {
                    const result = await requestJson('./api/official-card-resource-requests');
                    if (!Array.isArray(result.requests) && !Array.isArray(result.items)) throw new Error('官方资源状态接口返回无效内容');
                    const next = new Map((result.requests || result.items.map(item => ({ ...item, status: 'pending' })))
                        .filter(item => resourceDefinition(item.kind, item.cardId)).map(item => [keyOf(item.kind, item.cardId), item]));
                    const completed = Array.from(next).some(([key, request]) => request.status === 'ready' && (requests.get(key)?.status === 'pending' || actions.has(key)))
                        || (!Array.isArray(result.requests) && Array.from(requests).some(([key, request]) => request.status === 'pending' && !next.has(key)));
                    requests = next;
                    if (typeof result.listenerActive === 'boolean') listenerActive = result.listenerActive;
                    for (const [key, action] of actions) if (!action.busy && next.has(key)) actions.delete(key);
                    repaint();
                    return completed;
                } catch (error) {
                    // Keep pending requests intact: a temporary local failure must
                    // not re-enable the button and submit a duplicate automatically.
                    for (const [key, request] of requests) if (request.status === 'pending')
                        actions.set(key, { error: `本地状态暂时无法读取：${error.message}；请求仍保留，稍后自动核对。` });
                    repaint();
                } finally { syncing = null; schedule(); }
            })();
            const completed = await syncing;
            if (completed && notify) await onReady();
        }
        async function submit(kind, id) {
            const key = keyOf(kind, id);
            if (actions.get(key)?.busy || requests.get(key)?.status === 'pending' || portable) return;
            actions.set(key, { busy: true }); repaint();
            try {
                const result = await requestJson(`./api/request-official-card-resource?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`, { method: 'POST', body: '' });
                if (!['pending', 'ready'].includes(result.status)) throw new Error('后台未确认资源请求，请刷新列表核对');
                requests.set(key, { ...result, kind, cardId: id });
                listenerActive = result.listenerActive === true;
                actions.delete(key);
                if (result.status === 'ready') await onReady();
                else await sync(true);
            } catch (error) {
                actions.set(key, { error: `官方获取请求未确认：${error.message}。请刷新列表核对或手动重试；不会自动重复提交。` });
                await sync(true);
            } finally { actions.get(key)?.busy && actions.delete(key); repaint(); }
        }
        async function upload(input, kind, id) {
            const file = input.files?.[0]; if (!file) return;
            const definition = resourceDefinition(kind, id), key = keyOf(kind, id);
            if (actions.get(key)?.busy) return;
            actions.set(key, { busy: true }); repaint();
            try {
                if (!/\.mp4$/i.test(file.name) && file.type !== 'video/mp4') throw new Error('请选择 MP4 文件');
                if (!file.size || file.size > 120 * 1024 * 1024) throw new Error('MP4 必须小于 120 MB');
                await requestJson(`./api/cache-resource?path=${encodeURIComponent(definition.path)}`, {
                    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
                    signal: AbortSignal.timeout(120000),
                });
                requests.set(key, { kind, cardId: id, status: 'ready' }); actions.delete(key);
                await onReady();
            } catch (error) { actions.set(key, { error: `本地 MP4 载入失败：${error.message}` }); }
            finally { repaint(); }
        }
        function bind(parent) {
            parent.querySelectorAll('[data-resource-kind]').forEach(resource => {
                const kind = resource.dataset.resourceKind, id = resource.closest('[data-card-id]').dataset.cardId;
                const button = resource.querySelector('.monitor-resource-official');
                if (button) button.onclick = () => submit(kind, id);
                const input = resource.querySelector('.monitor-resource-upload input');
                if (input) input.onchange = () => upload(input, kind, id);
            });
            schedule();
        }
        document.addEventListener('visibilitychange', () => { if (!document.hidden) void sync(true); else clearTimeout(timer); });
        return { markup, bind, sync, repaint };
    }
    return { create, describe, resourceDefinition };
});
