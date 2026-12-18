'use strict';
(function expose(root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.OfflinePreflightProgress = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function build() {
    const labels = Object.freeze({
        'runtime-file': '检查播放器文件', 'runtime-tool': '检查运行工具',
        'resource-check': '检查本地资源', 'resource-shared': '检查共享 BGM 缓存', 'resource-download': '联网下载未缓存资源',
        'font-decode': '检查字体', 'image-decode': '解码检查图片',
        'movie-decode': '解码检查视频', 'audio-context': '准备音频解码器',
        'audio-cache': '检查音频缓存', 'audio-decode': '解码音频',
        'audio-cache-read': '读取音频缓存', 'audio-cache-write': '保存音频缓存',
        'audio-transfer': '传输已解码音频',
        'encoder-support': '检查视频编码器',
    });
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const clean = (value, length) => typeof value === 'string'
        ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, length) : '';
    const audioPhases = new Set(['audio-cache', 'audio-decode', 'audio-cache-read', 'audio-cache-write', 'audio-transfer']);
    const label = (p = {}) => labels[p.preflightPhase] || '准备资源';
    const fraction = (p = {}) => audioPhases.has(p.preflightPhase) && Number.isFinite(p.currentResourceRatio)
        && p.currentResourceRatio >= 0 && p.currentResourceRatio <= 1 ? p.currentResourceRatio : 0;
    function duration(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return '';
        const total = Math.floor(seconds), minutes = Math.floor(total / 60);
        return minutes ? `${minutes} 分 ${total % 60} 秒` : `${total} 秒`;
    }
    function ratio(p = {}) {
        const total = count(p.preflightTotal);
        if (!labels[p.preflightPhase] || !total || !Number.isSafeInteger(p.preflightDone) || p.preflightDone < 0) return null;
        return Math.min(1, (p.preflightDone + fraction(p)) / total);
    }
    function describe(p = {}) {
        const phase = labels[p.preflightPhase];
        const total = count(p.preflightTotal);
        let text = phase ? phase + (total ? ` · ${Math.min(count(p.preflightDone), total)}/${total} 项` : '…')
            : `已检查 ${count(p.resources)} 项资源`;
        if (/^resource-/.test(p.preflightPhase) && p.assetCounts) {
            text += `（已核验：本地 ${count(p.assetCounts.local)}、共享 BGM ${count(p.assetCounts.shared)}、本次下载 ${count(p.assetCounts.downloaded)}）`;
        }
        if (audioPhases.has(p.preflightPhase)) {
            text += `（缓存复用 ${count(p.audioCacheHits)} 项，已解码 ${count(p.audioDecodedCount)} 项）`;
            text += ' · 本地处理，不下载';
            if (fraction(p) > 0 && count(p.preflightDone) < total) text += ` · 当前音频 ${Math.floor(fraction(p) * 100)}%`;
        }
        const phaseTime = duration(p.preflightPhaseElapsedSeconds), totalTime = duration(p.preflightElapsedSeconds);
        const elapsedLabel = audioPhases.has(p.preflightPhase) ? '音频准备累计'
            : ['image-decode', 'movie-decode'].includes(p.preflightPhase) ? '图像视频检查累计' : '本阶段';
        if (phaseTime) text += ' · ' + elapsedLabel + ' ' + phaseTime;
        if (totalTime) text += ' · 预检累计 ' + totalTime;
        if (p.waiting) text += ' · ' + (clean(p.waitReason, 160) || '等待另一任务释放共享处理通道')
            + '（已等待 ' + (duration(p.waitSeconds) || '0 秒') + '）';
        const resource = clean(p.currentResource, 220);
        if (resource) text += ' · 当前：' + resource.replace(/^\.\//, '');
        const failed = count(p.resourceFailureCount);
        if (failed) text += ` · 已确认 ${failed} 项资源检查失败`;
        return text;
    }
    function failures(p = {}) {
        if (!Array.isArray(p.resourceFailures)) return [];
        return p.resourceFailures.filter(item => item && typeof item === 'object' && typeof item.resource === 'string' && item.resource.trim())
            .slice(0, 20).map(item => ({
                resource: clean(item.resource, 300), stage: clean(item.stage, 60), error: clean(item.error, 400),
            }));
    }
    function jobError(job = {}) {
        // Older queues wrote the same RAM-checkpoint message for everything, including a pending preflight.
        if (job.state === 'interrupted' && String(job.error || '').startsWith('上次后台服务中断，内存中的断点已失效')) {
            const p = job.progress || {}, phase = labels[p.preflightPhase];
            return '上次后台直出服务中断；旧版未记录退出原因。'
                + (phase ? '最后上报：' + phase + (p.preflightTotal > 0 ? '（' + count(p.preflightDone) + '/' + count(p.preflightTotal) + '）' : '') + '。' : '')
                + '可重新加入待导出。';
        }
        return typeof job.error === 'string' ? job.error : '';
    }
    function storageWarning(job = {}) {
        return [job.persistenceWarning, job.workLogWarning].filter(v => typeof v === 'string' && v.trim())
            .map(v => clean(v, 360)).join('；');
    }
    return Object.freeze({ describe, ratio, label, failures, jobError, storageWarning });
});

