'use strict';
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.OfflineExportResources = api;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
    const editableStates = new Set(['pending', 'failed', 'interrupted']);
    const importing = new Set();
    function isTimeout(job) { return job?.state === 'paused' && job.pause?.code === 'RESOURCE_TIMEOUT' && job.pause.inMemory === false; }
    function bgmPath(job) {
        const path = job?.pause?.details?.path;
        return isTimeout(job) && job.pause.stage === 'preflight' && typeof path === 'string'
            && /^assets\/sounds\/bgm\/[A-Za-z0-9_-]{1,128}\.m4a$/.test(path)
            && !/\/(?:con|prn|aux|nul|(?:com|lpt)[1-9])\./i.test(path) ? path : null;
    }
    function timeoutDescription(job) {
        return '下载超时：' + (job.pause.details?.path || '当前资源') + '。已让出导出名额，已取得的资源保留。'
            + (bgmPath(job) ? '可重试下载，或为本任务导入对应的 M4A。' : '可稍后重试下载。')
            + '继续后会复检其余资源。';
    }
    function validateFile(file, kind) {
        if (!file || !file.size) throw new Error('请选择非空的本地文件。');
        if (kind === 'bgm') {
            if (!/\.m4a$/i.test(file.name || '') || file.size > 32 * 1024 * 1024)
                throw new Error('请选择不超过 32 MiB 的 M4A（AAC 音频）文件。');
        } else if (kind === 'movie') {
            if (!/\.mp4$/i.test(file.name || '') || file.size > 120 * 1024 * 1024)
                throw new Error('请选择不超过 120 MiB 的 MP4 文件。');
        } else if (kind === 'image') {
            if (!/\.(?:jpe?g|png|webp)$/i.test(file.name || '') || file.size > 40 * 1024 * 1024)
                throw new Error('请选择不超过 40 MiB 的 JPG、PNG 或 WebP 卡图。');
        } else throw new Error('不支持此类资源导入。');
    }
    async function uploadTaskResource(id, path, body) {
        const response = await fetch('./api/offline-export/resource-import?id=' + encodeURIComponent(id) + '&path=' + encodeURIComponent(path), {
            method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-SSV-Offline': '1' },
            body, signal: AbortSignal.timeout(120000),
        });
        if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('任务资源导入接口尚未载入，请等导出结束后重启工坊。');
        const result = await response.json();
        if (!response.ok || result.error) throw new Error(result.error || '资源保存失败：HTTP ' + response.status);
        return result;
    }
    function chooseBgm({ document, job, current, resume, feedback, refresh, upload = uploadTaskResource }) {
        const path = bgmPath(job), since = job?.pause?.since;
        if (!path || importing.has(job.id)) return;
        // The progress popup rebuilds its cards on poll. Keep the chooser
        // outside the card, so its change event survives the native dialog.
        const input = document.createElement('input'); input.type = 'file'; input.hidden = true; input.accept = '.m4a,audio/mp4';
        input.oncancel = () => input.remove();
        input.onchange = async () => {
            const file = input.files?.[0]; input.remove();
            if (!file || importing.has(job.id)) return;
            let saved = false;
            importing.add(job.id); refresh();
            try {
                validateFile(file, 'bgm');
                const same = () => { const j = current(); return bgmPath(j) === path && j?.pause?.since === since; };
                if (!same()) throw new Error('任务已改变，未提交文件。');
                feedback('正在校验 ' + path + ' 的 AAC 音轨和完整解码…');
                const result = await upload(job.id, path, file);
                if (result.saved !== path || result.id !== job.id) throw new Error('后台未确认保存到当前任务，未请求继续。');
                saved = true;
                if (!same()) throw new Error('任务状态已改变，未重复发出继续指令。');
                await resume(job.id, { path, since });
                feedback('已导入本任务的 BGM，原任务已重新加入预检队列。');
            } catch (error) { feedback((saved ? '文件已保存。' : '') + error.message, true); }
            finally { importing.delete(job.id); refresh(); }
        };
        document.body.append(input); input.click();
    }
    function create({ document, job, request, upload, normalizeImage }) {
        const panel = document.createElement('details'); panel.className = 'offline-export-resources';
        const title = document.createElement('summary'); title.textContent = '卡图与动态卡图 · 检查／导入';
        const note = document.createElement('p');
        const recheck = document.createElement('button'); recheck.type = 'button'; recheck.textContent = '重新检查本地资源';
        const status = document.createElement('p'); status.setAttribute('role', 'status');
        const list = document.createElement('div'); list.className = 'offline-resource-list';
        panel.append(title, note, recheck, status, list);
        let current = job, enabled = false, parentBusy = false, working = false, loaded = false, editable = false, disposed = false;
        const controls = [];
        function refresh() {
            const canEdit = enabled && editable && editableStates.has(current.state);
            recheck.disabled = working || parentBusy || !enabled;
            for (const control of controls) control.disabled = working || parentBusy || !canEdit;
            note.textContent = !enabled ? '此服务尚未支持任务内补图；请等所有导出结束后再重启工坊。'
                : !editableStates.has(current.state) ? '运行、排队及断点暂停中的任务只读，避免替换已加载的画面。待任务结束后可补图并重新加入。'
                : '读取本任务加入队列时的内容。工作台已导入的图片可直接复用；这里补图只用于本任务及其重试，不改原剧情，也不会自动开始。';
        }
        function feedback(text, error = false) { status.textContent = text; status.dataset.tone = error ? 'error' : 'normal'; }
        function show(data) {
            editable = data.editable === true; controls.length = 0; list.replaceChildren();
            const items = Array.isArray(data.items) ? data.items : [];
            for (const item of items) {
                const row = document.createElement('div'); row.className = 'offline-resource-row';
                const info = document.createElement('div');
                const name = document.createElement('span'); name.className = 'offline-resource-path';
                name.textContent = (item.kind === 'movie' ? '动态卡图 MP4 · ' : '静态卡图 · ') + item.path;
                const state = document.createElement('p');
                state.textContent = item.status === 'present' ? '已在本地找到 · ' + (item.source || '本地缓存')
                    : item.status === 'invalid' ? '本地文件无效：' + (item.error || '未通过文件检查')
                    : '本地尚未缓存，导出时会尝试下载；也可在此导入。';
                state.dataset.tone = item.status === 'invalid' ? 'error' : item.status === 'missing' ? 'warn' : 'normal';
                info.append(name, state);
                const input = document.createElement('input'); input.type = 'file'; input.hidden = true;
                input.accept = item.kind === 'movie' ? '.mp4,video/mp4' : '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';
                const button = document.createElement('button'); button.type = 'button';
                button.textContent = item.kind === 'movie' ? '导入本地 MP4' : '导入本地卡图';
                button.setAttribute('aria-label', button.textContent + ' ' + item.path);
                button.onclick = () => input.click(); controls.push(button, input);
                input.onchange = async () => {
                    const file = input.files?.[0]; input.value = '';
                    if (!file || working || parentBusy || !enabled || !editable || !editableStates.has(current.state)) return;
                    working = true; refresh();
                    try {
                        validateFile(file, item.kind);
                        feedback('正在校验并保存本地资源…');
                        const body = item.kind === 'image' ? await normalizeImage(file) : file;
                        // The service rechecks state after the upload; the UI is not the write guard.
                        await upload(current.id, item.path, body);
                        if (disposed) return;
                        show(await request('resources', { id: current.id })); loaded = true;
                        feedback('已保存并重新检查本地文件。正式导出仍会做解码校验；请手动开始或重新加入待导出。');
                    } catch (error) { if (!disposed) feedback(error.message, true); }
                    finally { working = false; if (!disposed) refresh(); }
                };
                row.append(info, button, input); list.append(row);
            }
            if (!items.length) feedback('本任务没有需要手动导入的卡图或动态卡图。其他缺项请查看预检提示。');
            else feedback('本地已找到 ' + items.filter(i => i.status === 'present').length + '/' + items.length + ' 项卡图资源。此检查不联网、不执行音频解码。');
            refresh();
        }
        async function load() {
            if (working || parentBusy || !enabled || disposed) return;
            working = true; refresh(); feedback('正在读取本任务的卡图清单…');
            try {
                const result = await request('resources', { id: current.id });
                if (!disposed) { loaded = true; show(result); }
            } catch (error) { if (!disposed) feedback(error.message, true); }
            finally { working = false; if (!disposed) refresh(); }
        }
        recheck.onclick = load;
        panel.ontoggle = () => { if (panel.open && !loaded) load(); };
        return {
            element: panel,
            update(next, capability, isBusy) {
                current = next; enabled = capability === true; parentBusy = !!isBusy; refresh();
            },
            destroy() { disposed = true; },
        };
    }
    return { create, validateFile, isTimeout, bgmPath, timeoutDescription, chooseBgm, uploadTaskResource,
        isImporting: id => importing.has(id) };
});

