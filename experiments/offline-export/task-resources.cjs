'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { checkedDirectory } = require('./naming.cjs');
const EDITABLE = new Set(['pending', 'failed', 'interrupted']);
const MiB = 1024 * 1024;
const manifestName = 'manual-resources.json';
const bgmPath = /^assets\/sounds\/bgm\/[A-Za-z0-9_-]{1,128}\.m4a$/;
const validatingBgm = new Set();
function timedOutBgm(job) {
    const pause = job.pause, p = pause?.details?.path;
    return job.state === 'paused' && pause?.code === 'RESOURCE_TIMEOUT' && pause.inMemory === false
        && pause.stage === 'preflight' && typeof p === 'string' && bgmPath.test(p)
        && !/\/(?:con|prn|aux|nul|(?:com|lpt)[1-9])\./i.test(p) ? p : null;
}
function safe(root, target) { return checkedDirectory(root, target); }
function jobDir(root, job) {
    if (!/^[a-f0-9]{32}$/.test(job.id || '') || !/^\d{6,14}$/.test(job.eventId || '')) throw new Error('任务编号无效');
    return safe(root, path.join(root, 'exports/offline-jobs', job.id));
}
function definitions(root, job) {
    const dir = jobDir(root, job), file = safe(root, path.join(dir, job.eventId + '.json'));
    const tracks = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(tracks)) throw new Error('任务剧情快照无效');
    const items = new Map();
    for (const track of tracks) {
        if (!track || typeof track !== 'object') continue;
        // These are the actual AdvResourceConverter / Constants templates, not
        // guessed scenario-id-to-card-id mappings. Event movies are not cards.
        if (['idols', 'produce_idols', 'support_idols'].includes(track.stillType)
                && /^[A-Za-z0-9_-]+$/.test(String(track.stillId || ''))) {
            const relative = `assets/images/content/${track.stillType}/card/${track.stillId}.jpg`;
            items.set(relative, { path: relative, kind: 'image' });
        }
        if (/^\d+$/.test(String(track.movie || ''))) {
            const relative = `assets/movies/idols/card/${track.movie}.mp4`;
            items.set(relative, { path: relative, kind: 'movie' });
        }
    }
    return [...items.values()];
}
function readManifest(root, job) {
    const file = safe(root, path.join(jobDir(root, job), manifestName));
    if (!fs.existsSync(file)) return [];
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data) || data.length > 20000) throw new Error('任务本地资源清单无效');
    const allowed = new Set(definitions(root, job).map(item => item.path));
    if (data.some(relative => !allowed.has(relative))) throw new Error('任务本地资源清单含无关路径');
    return [...new Set(data)];
}
function atomic(root, file, content) {
    safe(root, file); fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = safe(root, file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp');
    try { fs.writeFileSync(temporary, content, { flag: 'wx' }); fs.renameSync(temporary, file); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
function validateFile(file, kind) {
    const stat = fs.lstatSync(file), max = (kind === 'movie' ? 120 : kind === 'bgm' ? 32 : 20) * MiB;
    if (!stat.isFile() || stat.size < 32 || stat.size > max) throw new Error(`文件为空、过小或超过 ${max / MiB} MiB`);
    const fd = fs.openSync(file, 'r');
    try {
        if (kind === 'image') {
            const data = Buffer.alloc(stat.size); fs.readSync(fd, data);
            if (data[0] !== 0xff || data[1] !== 0xd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) throw new Error('不是完整的 JPEG 图片，请重新选择本地图片');
            let position = 2, dimensions = false;
            while (position + 4 <= data.length) {
                if (data[position++] !== 0xff) throw new Error('JPEG 段结构无效');
                while (data[position] === 0xff) position++;
                const marker = data[position++];
                if (marker === 0xda) break;
                const size = data.readUInt16BE(position);
                if (size < 2 || position + size > data.length) throw new Error('JPEG 数据已截断');
                if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
                    if (size < 8) throw new Error('JPEG 尺寸数据无效');
                    const height = data.readUInt16BE(position + 3), width = data.readUInt16BE(position + 5);
                    if (!height || !width || height * width > 16777216) throw new Error('JPEG 尺寸过大或无效');
                    dimensions = true;
                }
                position += size;
            }
            if (!dimensions) throw new Error('JPEG 缺少有效尺寸信息');
        } else {
            let position = 0, count = 0; const boxes = new Set(), header = Buffer.alloc(16);
            while (position + 8 <= stat.size) {
                if (kind === 'bgm' && ++count > 4096) throw new Error('M4A 媒体结构过于复杂');
                fs.readSync(fd, header, 0, Math.min(16, stat.size - position), position);
                let size = header.readUInt32BE(0); const type = header.toString('ascii', 4, 8);
                if (size === 1) {
                    if (stat.size - position < 16) throw new Error('MP4 盒头已截断');
                    const large = header.readBigUInt64BE(8);
                    if (large > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('MP4 盒大小无效');
                    size = Number(large);
                    if (size < 16) throw new Error('MP4 盒大小无效');
                } else if (size === 0) size = stat.size - position;
                if (size < 8 || position + size > stat.size) throw new Error('MP4 文件已截断');
                if (!position && type !== 'ftyp') throw new Error('不是 MP4 文件（可能是网页错误页）');
                if (!position && kind === 'bgm') {
                    // The MOV/MP4 demuxer shares one format_name for QuickTime,
                    // 3GP and MPEG-4; verify the declared MPEG-4 brands too.
                    const headerBytes = header.readUInt32BE(0) === 1 ? 16 : 8;
                    const bytes = size - headerBytes;
                    if (bytes < 8 || bytes > 4096 || bytes % 4) throw new Error('无效的 M4A 文件类型声明');
                    const brands = Buffer.alloc(bytes); fs.readSync(fd, brands, 0, bytes, headerBytes);
                    const compatible = [brands.toString('latin1', 0, 4)];
                    for (let i = 8; i < bytes; i += 4) compatible.push(brands.toString('latin1', i, i + 4));
                    if (!compatible.some(b => /^(?:M4A |M4B |isom|iso[2-9]|mp4[12]|dash)$/.test(b)))
                        throw new Error('文件未声明兼容 M4A／MPEG-4 容器');
                }
                boxes.add(type); position += size;
            }
            if (position !== stat.size || !['ftyp','moov','mdat'].every(box => boxes.has(box))) throw new Error('MP4 缺少完整媒体结构');
        }
    } finally { fs.closeSync(fd); }
    return stat.size;
}
function listResources(root, job, hasWorker = false) {
    const dir = jobDir(root, job), imported = new Set(readManifest(root, job));
    const items = definitions(root, job).map(item => {
        const candidates = [
            [path.join(dir, 'cache', item.path), imported.has(item.path) ? '任务本地导入' : '任务缓存'],
            [path.join(root, 'exports/offline-proof', job.eventId, 'cache', item.path), '历史资源缓存'],
            [path.join(root, item.path), '工作台／共享本地缓存'],
        ];
        try {
            for (const [target, source] of candidates) {
                const file = safe(root, target);
                if (!fs.existsSync(file)) continue;
                try { return { ...item, source, status: 'present', bytes: validateFile(file, item.kind) }; }
                catch (error) { return { ...item, source, status: 'invalid', error: error.message }; }
            }
            return { ...item, status: 'missing', source: '' };
        } catch (error) { return { ...item, status: 'invalid', source: '', error: error.message }; }
    });
    return { id: job.id, items, editable: EDITABLE.has(job.state) && !hasWorker,
        validation: '文件结构检查；完整解码仍在导出前执行' };
}
// A timeout is not a missing-resource report. Only its exact current path is
// repairable, only while its worker is gone. Do not add it to the shared card
// manifest: BGM is private to this job and its same-ID preflight restart.
async function importPausedBgm(root, job, relative, staged, runtime) {
    const pause = job.pause;
    if (validatingBgm.has(job.id) || validatingBgm.size >= 2) throw new Error('已有本地音频正在校验，请稍后再试');
    if (!runtime?.SSV_FFPROBE || !runtime?.SSV_FFMPEG) throw new Error('缺少 FFprobe 或 FFmpeg，无法校验 M4A 音频');
    validatingBgm.add(job.id);
    try {
        const size = validateFile(staged, 'bgm');
        const input = ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', staged];
        const opts = { windowsHide: true, maxBuffer: 256 * 1024 };
        let metadata;
        try {
            const { stdout } = await execFile(runtime.SSV_FFPROBE, ['-v', 'error', ...input, '-show_entries',
                'format=format_name,duration:stream=codec_type,codec_name,sample_rate,channels', '-of', 'json'], { ...opts, timeout: 6000 });
            metadata = JSON.parse(stdout);
        } catch (_) { throw new Error('M4A 媒体信息读取失败，文件可能损坏或不完整'); }
        const [stream] = metadata.streams || [], duration = Number(metadata.format?.duration);
        if (!metadata.format?.format_name?.split(',').includes('mp4') || !Number.isFinite(duration) || duration <= 0 || duration > 3600
            || metadata.streams?.length !== 1 || stream?.codec_type !== 'audio' || stream.codec_name !== 'aac'
            || !(stream.channels >= 1 && stream.channels <= 8) || !(Number(stream.sample_rate) > 0 && Number(stream.sample_rate) <= 192000))
            throw new Error('请选择只含一条 AAC 音轨且时长不超过一小时的 M4A 文件');
        try {
            const { stdout } = await execFile(runtime.SSV_FFMPEG, ['-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode',
                '-threads', '1', ...input, '-map', '0:a:0', '-f', 'null', '-', '-progress', 'pipe:1'],
                { ...opts, timeout: 30000 });
            if (![...stdout.matchAll(/^out_time_us=(\d+)/gm)].some(m => Number(m[1]) > 0)) throw new Error();
        } catch (_) { throw new Error('M4A 未能在时限内完整解码为有效音频，请检查文件'); }
        // Cancel/retry/another timeout can happen during either subprocess.
        // Publish only while the *same* pause is still current. There is no
        // await between this guard and the same-volume atomic rename.
        if (pause !== job.pause || timedOutBgm(job) !== relative) throw new Error('任务状态已改变，未保存此次导入');
        const dest = safe(root, path.join(jobDir(root, job), 'cache', relative));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(safe(root, staged), dest);
        return { id: job.id, saved: relative, bytes: size };
    } finally { validatingBgm.delete(job.id); }
}
function importResource(root, job, relative, stagingId, hasWorker = false, runtime) {
    if (!hasWorker && timedOutBgm(job) && timedOutBgm(job) === relative) {
        if (typeof stagingId !== 'string' || !new RegExp(`^${job.id}-[a-f0-9]{32}$`).test(stagingId)) throw new Error('上传暂存编号无效');
        return importPausedBgm(root, job, relative, safe(root, path.join(root, 'exports/offline-resource-staging', stagingId)), runtime);
    }
    if (!EDITABLE.has(job.state) || hasWorker) throw new Error('任务正在排队、运行或保留断点，不能替换资源；请等任务结束或移除后重新加入');
    const item = definitions(root, job).find(item => item.path === relative);
    if (!item) throw new Error('该路径不是此任务使用的卡图或动态卡图');
    if (typeof stagingId !== 'string' || !new RegExp(`^${job.id}-[a-f0-9]{32}$`).test(stagingId)) throw new Error('上传暂存编号无效');
    const staged = safe(root, path.join(root, 'exports/offline-resource-staging', stagingId));
    const destination = safe(root, path.join(jobDir(root, job), 'cache', item.path));
    const imported = new Set(readManifest(root, job));
    validateFile(staged, item.kind);
    // Queue mutations are synchronous, so a start request cannot interleave
    // between the state check and this atomic publication.
    atomic(root, destination, fs.readFileSync(staged));
    imported.add(relative);
    atomic(root, path.join(jobDir(root, job), manifestName), JSON.stringify([...imported]));
    return { saved: relative, ...listResources(root, job, hasWorker) };
}
function inheritImports(root, from, to) {
    if (from.id === to.id) return;
    if (!EDITABLE.has(to.state)) throw new Error('目标任务已开始，不能替换资源');
    const existing = new Set(readManifest(root, to)), allowed = new Map(definitions(root, to).map(item => [item.path, item]));
    const files = readManifest(root, from).filter(relative => !existing.has(relative)).map(relative => {
        const item = allowed.get(relative); if (!item) throw new Error('重试任务资源不匹配');
        const file = safe(root, path.join(jobDir(root, from), 'cache', relative)); validateFile(file, item.kind);
        return { relative, file };
    });
    for (const { relative, file } of files) {
        atomic(root, path.join(jobDir(root, to), 'cache', relative), fs.readFileSync(file)); existing.add(relative);
    }
    if (existing.size) atomic(root, path.join(jobDir(root, to), manifestName), JSON.stringify([...existing]));
}
function validateImports(root, job) {
    const allowed = new Map(definitions(root, job).map(item => [item.path, item]));
    for (const relative of readManifest(root, job)) {
        validateFile(safe(root, path.join(jobDir(root, job), 'cache', relative)), allowed.get(relative).kind);
    }
}
module.exports = { definitions, listResources, importResource, inheritImports, validateImports, validateFile };

