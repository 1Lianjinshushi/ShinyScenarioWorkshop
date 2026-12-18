/* Installed by the portable builder before WorkspaceNavigation; never an uploader. */
(() => {
    'use strict';
    const share = window.SSV_SHARE_FEEDBACK;
    const nav = document.querySelector('.workspace-nav');
    const content = document.querySelector('.workspace-content');
    if (!share?.version || !nav || !content || document.getElementById('share-feedback')) return;
    const capture = window.SSVFeedbackCapture;
    const issueUrl = 'https://github.com/1Lianjinshushi/ShinyScenarioWorkshop/issues/new';
    const areaNames = { export: '后台直出', 'text-pack': '提取文本包', translation: '翻译／编辑', player: '播放器', workshop: '其他工坊操作' };
    const MAX_IMAGES = 3, MAX_BYTES = 8 * 1024 * 1024, MAX_PIXELS = 16000000;
    const empty = { available: false, active: false, events: [] };
    const snap = () => { try { return capture?.snapshot() || empty; } catch (_) { return empty; } };
    const btn = document.createElement('button');
    btn.type = 'button'; btn.dataset.goWorkspace = 'feedback'; btn.setAttribute('aria-controls', 'share-feedback');
    btn.innerHTML = '<span class="nav-index">05</span><span>线上反馈箱<small>查漏 · 预览 · 自愿提交</small></span>';
    nav.appendChild(btn); nav.classList.add('share-navigation');
    const panel = document.createElement('section');
    panel.id = 'share-feedback'; panel.className = 'panel'; panel.hidden = true;
    panel.dataset.workspaceView = 'feedback'; panel.setAttribute('aria-labelledby', 'feedback-title');
    panel.innerHTML = `<div class="panel-body">
      <div class="section-heading"><div><p class="workspace-kicker">SHARE EDITION · FEEDBACK</p><h2 id="feedback-title" tabindex="-1">线上反馈箱</h2><p>在出错处再做一次刚才的操作，整理成一份维护者能核对的报告。默认关闭，只在本机查漏。</p></div><span class="badge" data-fb="state">未开启</span></div>
      <section class="workspace-section" aria-labelledby="feedback-capture-heading">
        <h3 id="feedback-capture-heading">01 · 开启查漏，重现问题</h3>
        <p class="workspace-hint">只记录本次查漏期间工坊识别的错误类别、阶段，以及已知的 HTTP 状态或进程退出码；不收集台词、CSV、文件名、网址、账号或原始日志。切换板块不会停止查漏。页游及其他网站不受监听。</p>
        <div class="fb-toolbar"><label class="fb-area">出错的环节<select data-fb="area">
          <option value="export">后台直出</option><option value="text-pack">提取文本包</option><option value="translation">翻译／编辑</option><option value="player">播放器</option><option value="workshop">其他工坊操作</option>
        </select></label><button type="button" class="primary" data-fb="start">开始查漏</button><button type="button" data-fb="reproduce">回到对应板块 →</button></div>
        <p class="workspace-hint" data-fb="capture-status" role="status"></p>
      </section>
      <section class="workspace-section" aria-labelledby="feedback-report-heading">
        <h3 id="feedback-report-heading">02 · 整理并检查反馈</h3>
        <div class="fb-toolbar"><button type="button" data-fb="prepare">整理报告</button><button type="button" data-fb="stop" hidden>仅停止查漏</button><button type="button" data-fb="clear">清除本次反馈</button></div>
        <label class="fb-field">反馈正文（可删改）<textarea data-fb="report" rows="9" maxlength="16000" autocomplete="off" spellcheck="false" placeholder="点击「整理报告」生成正文，也可直接填写。请说明点击了哪里、预期结果和实际现象，不必粘贴完整日志。"></textarea></label>
        <div class="fb-attachments">
          <label class="fb-field" for="feedback-file">补充截图（无错误码时优先附图）</label>
          <p class="workspace-hint">没有错误码时，请截取工坊窗口，保留操作位置、完整报错及前后状态；必要时分成几张。请先裁掉桌面并遮住账号、译稿、私人路径及其他窗口。工坊不会自动截屏。</p>
          <div class="fb-drop" data-fb="drop" tabindex="0" aria-label="截图区域，聚焦后可粘贴截图"><input id="feedback-file" data-fb="files" type="file" accept="image/png,image/jpeg" multiple><span>或点此区域按 Ctrl+V 粘贴 · 最多 3 张 PNG／JPG，每张 8 MiB、1600 万像素以内</span></div>
          <div data-fb="images" class="fb-images"></div>
        </div>
      </section>
      <section class="workspace-section" aria-labelledby="feedback-send-heading">
        <h3 id="feedback-send-heading">03 · 保存，或前往公开反馈库</h3>
        <p class="workspace-hint">先复制正文。前往 GitHub 后，标题以「[工坊反馈]」开头，粘贴正文，按需附上已脱敏的截图，最后由你点提交。<strong>把图片拖入 GitHub 草稿时就会上传</strong>，不必等 Issue 提交。不想公开时，只保存到本机即可。</p>
        <div class="fb-toolbar"><button type="button" data-fb="copy">复制正文</button><button type="button" data-fb="download">保存报告 .txt</button></div>
        <label class="fb-consent"><input type="checkbox" data-fb="consent">我已检查正文和截图，知道目标仓库公开，任何人都可能看到我决定提交的内容。</label>
        <a class="button-link" data-fb="github" aria-disabled="true" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">打开 GitHub 新反馈 ↗</a>
      </section>
      <p data-fb="note" class="workspace-hint" role="status" aria-live="polite"></p>
    </div>`;
    content.appendChild(panel);
    const el = k => panel.querySelector('[data-fb="' + k + '"]');
    const returnButton = document.createElement('button');
    returnButton.type = 'button'; returnButton.dataset.goWorkspace = 'feedback';
    returnButton.className = 'fb-recording-link'; returnButton.hidden = true;
    returnButton.textContent = '查漏中 · 返回反馈箱';
    document.querySelector('.workspace-context')?.appendChild(returnButton);
    const images = [];
    let pending = 0, generation = 0, imageId = 0, timer = null, previousStatus = '', emptyTemplate = '';
    const say = text => { el('note').textContent = text; };
    const resetConsent = () => { el('consent').checked = false; syncActions(); };
    const time = ms => Number.isFinite(ms) ? (Math.max(0, ms) / 1000).toFixed(1) + 's' : '—';
    function syncActions() {
        const text = el('report').value.trim(), body = Boolean(text);
        const evidence = body && (images.length || text !== emptyTemplate);
        const link = el('github'), enabled = evidence && el('consent').checked && !pending;
        el('copy').disabled = el('download').disabled = !body;
        el('consent').disabled = !evidence || Boolean(pending);
        if (enabled) link.href = issueUrl; else link.removeAttribute('href');
        link.setAttribute('aria-disabled', String(!enabled));
        if (enabled) link.removeAttribute('tabindex'); else link.tabIndex = -1;
    }
    function showState() {
        const s = snap(), n = s.events?.length || 0;
        el('start').disabled = !s.available || s.active;
        el('stop').hidden = !s.active;
        el('state').textContent = s.active ? '本机查漏中' : s.startedAt ? '查漏已停止' : '未开启';
        el('state').className = s.active ? 'badge good' : 'badge';
        el('prepare').textContent = s.active ? '结束查漏并整理报告' : '整理报告';
        btn.querySelector('small').textContent = s.active ? '正在本机查漏 · ' + n + ' 条' : '查漏 · 预览 · 自愿提交';
        returnButton.hidden = !s.active || !panel.hidden;
        const text = !s.available ? '当前环境无法保存查漏记录；仍可手写报告或添加已打码的截图。'
            : s.active ? '查漏中（最多 15 分钟）· 已记录 ' + n + ' 条。回到原操作复现，再回这里结束查漏。'
            : s.startedAt ? '查漏已结束 · 已记录 ' + n + ' 条。可整理或修改正文；查漏记录最多保留 24 小时。'
            : '未记录操作。开始后只需重现一次；不要重复支付、覆盖文件等不可逆操作。';
        if (text !== previousStatus) { el('capture-status').textContent = text; previousStatus = text; }
        if (s.active && timer === null) timer = window.setInterval(showState, 10000);
        if (!s.active && timer !== null) { window.clearInterval(timer); timer = null; }
        syncActions();
    }
    function reportText(s) {
        const events = (s.events || []).map(e => {
            const status = Number.isInteger(e.status) && e.status >= 100 && e.status <= 599 ? ' · HTTP ' + e.status : '';
            const exit = Number.isInteger(e.exitCode) && e.exitCode >= -2147483648 && e.exitCode <= 4294967295 ? ' · 进程退出码 ' + e.exitCode : '';
            return '- +' + time(e.elapsedMs) + ' · ' + (areaNames[e.area] || '工坊') + ' · ' + e.code + (e.stage ? ' · ' + e.stage : '') + status + exit;
        });
        return ['SSV-FEEDBACK/1', '分享包：' + share.version, '操作环节：' + areaNames[el('area').value],
            '', '我做了什么：', '预期结果：', '实际现象：', '', '工坊诊断（归类码不等于页游官方错误码）：',
            ...(events.length ? events : ['未取得诊断码；请描述现场，或附上已打码的窗口截图。'])].join('\n');
    }
    function build() {
        if (el('report').value.trim() && !window.confirm('重新整理会替换当前正文。要用查漏结果重新生成吗？')) return;
        let s = snap();
        if (s.active) { try { s = capture.stop(); } catch (_) { s = snap(); } }
        el('report').value = reportText(s);
        emptyTemplate = s.events?.length ? '' : el('report').value.trim();
        resetConsent(); showState();
        say(s.events?.length ? '正文已在本机生成，请补充复现步骤并检查隐私。未上传任何内容。'
            : '这次没有取得错误码。请附上已打码的截图；如果不方便截图，请在正文说明实际现象后再反馈。');
    }
    function download(blob, name) {
        const url = URL.createObjectURL(blob), a = document.createElement('a');
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
    function drawImages() {
        const holder = el('images'); holder.replaceChildren();
        for (const item of images) {
            const card = document.createElement('div'); card.className = 'fb-image';
            const img = document.createElement('img'); img.src = item.url; img.alt = '本机截图预览 ' + item.id;
            const preview = document.createElement('a'); preview.href = item.url; preview.target = '_blank'; preview.rel = 'noopener noreferrer';
            preview.title = '打开本机截图检查细节'; preview.appendChild(img);
            const info = document.createElement('small'); info.textContent = '截图 ' + item.id + ' · ' + item.w + ' × ' + item.h;
            const bar = document.createElement('div'); bar.className = 'fb-toolbar';
            const save = document.createElement('a'); save.className = 'button-link'; save.textContent = '保存截图'; save.download = item.name; save.href = item.url;
            const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '移除';
            remove.addEventListener('click', () => {
                images.splice(images.indexOf(item), 1); URL.revokeObjectURL(item.url); resetConsent(); drawImages(); say('截图已从反馈中移除。');
            });
            bar.append(save, remove); card.append(preview, info, bar); holder.appendChild(card);
        }
        el('files').disabled = images.length + pending >= MAX_IMAGES;
    }
    async function addImage(file) {
        if (!['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > MAX_BYTES) {
            throw new Error('请使用 8 MiB 以内的 PNG 或 JPG。');
        }
        if (images.length + pending >= MAX_IMAGES) throw new Error('最多保留 3 张截图，请先移除不需要的图片。');
        const batch = generation; pending++; resetConsent(); drawImages();
        let bitmap;
        try {
            bitmap = await createImageBitmap(file);
            if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > MAX_PIXELS || bitmap.width > 8192 || bitmap.height > 8192) {
                throw new Error('图片尺寸过大，请裁切成只含工坊窗口的截图。');
            }
            // Re-encode only visible pixels; the original filename, metadata and
            // file contents never enter the report, URLs or persisted storage.
            const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
            canvas.getContext('2d').drawImage(bitmap, 0, 0);
            const blob = await new Promise(resolve => canvas.toBlob(resolve, file.type, 0.94));
            if (!blob || blob.size > MAX_BYTES) throw new Error('去除元数据后的截图仍太大，请先裁切或另存为 JPG。');
            if (batch !== generation) return;
            const id = ++imageId, name = 'workshop-feedback-' + id + (blob.type === 'image/jpeg' ? '.jpg' : '.png');
            images.push({ id, name, url: URL.createObjectURL(blob), w: bitmap.width, h: bitmap.height });
        } catch (error) {
            if (error instanceof DOMException) throw new Error('图片读取失败，请重新保存为普通 PNG 或 JPG。');
            throw error;
        } finally {
            bitmap?.close(); pending--; drawImages(); syncActions();
        }
    }
    async function acceptFiles(files) {
        const selected = Array.from(files), batch = generation, errors = [];
        for (const file of selected.slice(0, MAX_IMAGES)) {
            if (batch !== generation) return;
            try { await addImage(file); } catch (e) { errors.push(e.message); }
        }
        if (selected.length > MAX_IMAGES) errors.push('仅处理前 3 张。');
        if (batch === generation) say([images.length + ' 张截图仅在本页预览。', ...new Set(errors)].join(' '));
    }
    el('files').addEventListener('change', e => { const files = Array.from(e.target.files); e.target.value = ''; void acceptFiles(files); });
    panel.addEventListener('paste', e => {
        const files = Array.from(e.clipboardData?.items || []).filter(x => x.kind === 'file').map(x => x.getAsFile()).filter(Boolean);
        if (!files.length) return; e.preventDefault(); void acceptFiles(files);
    });
    el('area').addEventListener('change', () => { resetConsent(); });
    el('report').addEventListener('input', resetConsent);
    el('consent').addEventListener('change', syncActions);
    el('start').addEventListener('click', () => {
        if (snap().startedAt && !window.confirm('开始新一轮查漏会替换上一次采集的记录，已经编辑的正文和截图不会删除。继续吗？')) return;
        try { capture?.start(); } catch (_) {}
        showState(); say(snap().active ? '已开启本机查漏，没有上传。' : '未能开启查漏，可以手写反馈。');
    });
    el('reproduce').addEventListener('click', () => {
        const key = el('area').value;
        if (key === 'player') { window.open('./', '_blank', 'noopener,noreferrer'); return; }
        window.SSVWorkspace?.show(({ export: 'export', 'text-pack': 'library', translation: 'workbench', workshop: 'library' })[key],
            { focus: true });
    });
    el('prepare').addEventListener('click', build);
    el('stop').addEventListener('click', () => {
        try { capture?.stop(); } catch (_) {}
        showState(); say('查漏已停止，当前正文未更动。');
    });
    el('clear').addEventListener('click', () => {
        if (!window.confirm('停止查漏并清除本机这次的诊断记录、正文和截图？不会删除已下载的文件或 GitHub 内容。')) return;
        try { capture?.clear(); } catch (_) {}
        generation++;
        for (const i of images.splice(0)) URL.revokeObjectURL(i.url);
        imageId = 0; emptyTemplate = ''; el('report').value = ''; resetConsent(); drawImages(); showState(); say('本次反馈已清除。');
    });
    el('copy').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(el('report').value); say('已复制正文；没有发送到 GitHub。'); }
        catch (_) { el('report').focus(); el('report').select(); say('浏览器未允许自动复制，已选中正文，请按 Ctrl+C 复制。'); }
    });
    el('download').addEventListener('click', () => download(new Blob([el('report').value], {type:'text/plain;charset=utf-8'}), 'workshop-feedback.txt'));
    el('github').addEventListener('click', e => {
        if (el('github').getAttribute('aria-disabled') !== 'false') { e.preventDefault(); return; }
        say('请在 GitHub 新建反馈页填写标题、粘贴正文并按需附图。工坊无法确认你是否已提交。');
    });
    window.addEventListener('ssv-feedback-changed', showState);
    window.addEventListener('ssv-workspace-view-changed', showState);
    window.addEventListener('focus', showState);
    showState();
})();
