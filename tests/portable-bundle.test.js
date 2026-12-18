'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const builder = read('build-portable.ps1');
const launcher = read('start-portable.cmd');

test('portable metadata adapter and clean cache flags ship with the server', () => {
    assert.match(read('serve-viewer.ps1'), /scripts\/PortableMetadata.ps1/);
    assert.match(read('serve-viewer.ps1'), /\/api\/official-card-resource-requests/);
    assert.match(read('serve-viewer.ps1'), /Update-PortableLibraryLabels/);
    for (const name of ['staticCardSyncStatus', 'dynamicCardSyncStatus', 'staticCardSaved', 'dynamicCardSaved', 'staticCardSource', 'dynamicCardSource']) {
        assert.ok(builder.includes(name));
    }
    assert.match(builder, /@\('PACKAGE-CONTENTS.txt'\)/);
});

test('r24 portable builder cannot silently replace r12 or an existing package', () => {
    assert.match(builder, /\$Version = '20261218-r24'/);
    assert.match(builder, /\$Version -eq '20260907-r12'/);
    assert.match(builder, /Package target already exists/);
    assert.doesNotMatch(builder, /Remove-Item -LiteralPath \$PackageRoot/);
    assert.doesNotMatch(builder, /Remove-Item -LiteralPath \$ZipPath/);
});

test('feedback capture and UI are opt-in share-only package entry points', () => {
    for (const name of ['WorkshopFeedbackConfig.js','WorkshopFeedbackCapture.js','WorkshopFeedbackApp.js'])
        assert.ok(builder.includes(name), name);
    for (const name of ['app.html','index.html','index.local-only.html','offline-progress.html'])
        assert.doesNotMatch(read(name), /<script\b[^>]*\bsrc="[^"]*WorkshopFeedback/i, name);
    const app = read('app.html');
    const marker = '<!-- SHARE_FEEDBACK_UI -->';
    assert.equal(app.split(marker).length, 2);
    assert.ok(app.indexOf(marker) < app.indexOf('src="./scripts/WorkspaceNavigation.js"'));
    assert.match(builder, /Object\.freeze\(\{version:/);
    assert.doesNotMatch(read('index.html'), /SSV_SHARE_FEEDBACK\s*=/);
});

test('public package excludes personal traces and offers online and bundled script installation', () => {
    assert.match(builder, /Copy-RequiredFile 'monitor\\game-update-state\.json'/);
    assert.doesNotMatch(builder, /'metadata', 'monitor'/);
    assert.match(builder, /Userscript metadata mismatch/);
    assert.match(read('app.html'), /https:\/\/raw\.githubusercontent\.com\/1Lianjinshushi\/ShinyScenarioWorkshop\/main\/scripts\/ShinyScenarioUpdateMonitor\.user\.js/);
    assert.match(read('app.html'), /href="\.\/scripts\/ShinyScenarioUpdateMonitor\.user\.js"/);
});

test('complete portable build includes the game listener and its UI entry', () => {
    const section = builder.match(/\$portableScripts = @\(([\s\S]*?)\n\)/);
    assert.ok(section);
    const scripts = new Set([...section[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
    for (const page of ['app.html','offline-progress.html','index.html','index.local-only.html']) {
        for (const ref of read(page).matchAll(/(?:src|href)="(?:\.\/)?scripts\/([^"?#]+)"/g)) assert.ok(scripts.has(ref[1]), page + ': ' + ref[1]);
    }
    for (const file of ['ShinyScenarioUpdateMonitor.user.js','ShinyScenarioUpdateMonitor.meta.js','PortableMetadata.ps1','OfflineExportResources.js']) assert.ok(scripts.has(file), file);
    for (const file of scripts) assert.ok(fs.existsSync(path.join(root, 'scripts', file)), file);
    assert.doesNotMatch(builder, /Copy-RequiredDirectory 'scripts'/);
    assert.match(builder, /missing the game-update userscript/);
    assert.match(builder, /missing the userscript installation entry/);
    assert.doesNotMatch(builder, /SSV_PORTABLE_LIBRARY_SNAPSHOT = true/);
});

test('portable bundle includes the standalone offline-export PDF guide', () => {
    assert.match(builder, /Copy-RequiredFile 'output\\pdf\\ShinyScenarioWorkshop-Offline-Export-Guide\.pdf' 'Offline-Export-Guide-ZH\.pdf'/);
    assert.ok(fs.statSync(path.join(root, 'output/pdf/ShinyScenarioWorkshop-Offline-Export-Guide.pdf')).size > 0);
});

test('offline experiment inclusion is a fixed production dependency list', () => {
    const match = builder.match(/\$offlineRuntimeFiles = @\(([\s\S]*?)\n\)/);
    assert.ok(match);
    const files = [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]);
    assert.deepEqual(files.sort(), [
        'audio-master.js', 'audio-merge.cjs', 'bridge.cjs', 'cleanup.cjs',
        'clock.js', 'flow.js', 'governor.cjs', 'lease.cjs', 'memory-sampler.cjs', 'manual-pause.cjs', 'language.cjs', 'movies.js', 'decoded-cache.cjs', 'frame-pipeline.js', 'verify.cjs',
        'naming.cjs', 'page.js', 'text-filter.js', 'preflight.cjs', 'profile.cjs', 'queue.cjs', 'task-resources.cjs', 'asset-transfer.cjs',
        'run.cjs', 'service.cjs', 'service-diagnostics.cjs', 'queue-storage.cjs',
    ].sort());
    for (const file of files) assert.ok(fs.statSync(path.join(root, 'experiments/offline-export', file)).isFile());
    assert.doesNotMatch(builder, /Copy-RequiredDirectory 'experiments\/offline-export'/);
    assert.ok(!files.includes('README.md'));
    // verify.cjs is the production output inspector, not a developer benchmark.
    assert.ok(!files.some(file => file !== 'verify.cjs' && /^(?:audit|diagnose|verify)/.test(file)));
});

test('runtime manifest carries workshop font and both 016 dialogue frames', () => {
    const files = new Set(JSON.parse(read('portable-runtime-assets.json')).files);
    for (const file of [
        'fonts/AlimamaShuHeiTi.ttf',
        'assets/images/event/text_frame/016.png',
        'assets/images/event/log_text_frame/016.png',
    ]) {
        assert.ok(files.has(file), file);
        assert.ok(fs.statSync(path.join(root, file)).size > 0, file);
    }
});

test('trusted local tool sources, license notices, and explicit FFmpeg opt-in are wired', () => {
    assert.match(builder, /\[switch\]\$BundleOfflineRuntime/);
    assert.match(builder, /Assert-ExternalFile \$NodeExecutable/);
    assert.match(builder, /Copy-ExternalFile \$NodeExecutable 'tools\/node\.exe'/);
    assert.match(builder, /Copy-ExternalDirectory \(Join-Path \$PlaywrightModules \$name\) "tools\/node_modules\/\$name"/);
    assert.match(builder, /playwrightPackage\.dependencies\.'playwright-core' -ne \$playwrightCorePackage\.version/);
    assert.match(builder, /if \(\$BundleOfflineRuntime\) \{\s+Copy-ExternalFile \(Join-Path \$FFmpegDirectory 'bin\\ffmpeg\.exe'\)/);
    assert.match(builder, /tools\/licenses\/node-LICENSE\.txt/);
    assert.match(builder, /tools\/licenses\/ffmpeg-LICENSE\.txt/);
    assert.match(builder, /FFmpeg was included without -BundleOfflineRuntime/);
});

test('launcher binds package tools and prefers Edge before Chrome', () => {
    assert.match(launcher, /set "SSV_NODE=%~dp0tools\\node\.exe"/);
    assert.match(launcher, /set "SSV_PLAYWRIGHT=%~dp0tools\\node_modules\\playwright"/);
    assert.match(launcher, /set "SSV_FFMPEG=%~dp0tools\\ffmpeg\.exe"/);
    assert.match(launcher, /set "SSV_FFPROBE=%~dp0tools\\ffprobe\.exe"/);
    assert.ok(launcher.indexOf('Microsoft\\Edge') < launcher.indexOf('Google\\Chrome'));
    assert.match(launcher, /Microsoft Edge and Google Chrome were not found/);
    assert.match(launcher, /FFmpeg is not bundled/);
});

test('portable uses pinned isolated Python and packages the complete server dependency graph', () => {
    assert.match(launcher, /set "SSV_PYTHON=%~dp0tools\\python\\python\.exe"/);
    assert.match(launcher, /"%SSV_PYTHON%" -X utf8 -B "%~dp0serve-viewer\.py"/);
    assert.doesNotMatch(launcher, /-File "%~dp0serve-viewer\.ps1"/);
    for (const name of ['workshop_server.py', 'obs_export.py', 'obs_controller.py']) {
        assert.ok(builder.includes(`'${name}'`), name);
    }
    assert.match(builder, /97dae5274cc54867065e8d5a3226e48c35017ed332a0fdb0e27d5b5821961297/);
    assert.match(builder, /tools\\python\\python313\._pth/);
    assert.match(builder, /tools\/python\/LICENSE\.txt/);
    assert.match(builder, /Packaged Python server dependency validation failed/);
});
