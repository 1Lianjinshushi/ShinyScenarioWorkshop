param(
    [string]$Version = '20261218-r24',
    [string]$OutputDirectory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'release'),
    [string]$NodeExecutable = (Join-Path $PSScriptRoot 'tools\node.exe'),
    [string]$NodeLicense = (Join-Path $PSScriptRoot 'tools\licenses\node-LICENSE.txt'),
    [string]$PlaywrightModules = (Join-Path $PSScriptRoot 'tools\node_modules'),
    [string]$FFmpegDirectory = (Join-Path $PSScriptRoot 'tools\ffmpeg'),
    [string]$PythonEmbedArchive = (Join-Path $PSScriptRoot 'tools\python-3.13.16-embed-amd64.zip'),
    [switch]$BundleOfflineRuntime
)

$ErrorActionPreference = 'Stop'
$SourceRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$OutputRoot = [IO.Path]::GetFullPath($OutputDirectory)
$PackageName = "ShinyScenarioViewer-Portable-$Version"
$PackageRoot = Join-Path $OutputRoot $PackageName
$ZipPath = Join-Path $OutputRoot "$PackageName.zip"
$Utf8 = New-Object Text.UTF8Encoding($false)

if ($Version -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "Unsafe package version: $Version" }
if ($Version -eq '20260907-r12') { throw 'The published r12 package must never be replaced.' }
foreach ($existing in @($PackageRoot, $ZipPath, "$ZipPath.sha256.txt")) {
    if ([IO.File]::Exists($existing) -or [IO.Directory]::Exists($existing)) {
        throw "Package target already exists; choose a new version or output directory: $existing"
    }
}

function Assert-ExternalFile([string]$Path, [string]$Label) {
    if (-not [IO.Path]::IsPathRooted($Path) -or -not [IO.File]::Exists($Path)) {
        throw "Missing trusted local $Label source: $Path"
    }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Length -le 0 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Invalid trusted local $Label source: $Path"
    }
}

function Assert-ExternalDirectory([string]$Path, [string]$Label, [bool]$InspectChildren = $true) {
    if (-not [IO.Path]::IsPathRooted($Path) -or -not [IO.Directory]::Exists($Path)) {
        throw "Missing trusted local $Label source: $Path"
    }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Linked trusted local $Label source is not allowed: $Path"
    }
    if ($InspectChildren -and (Get-ChildItem -LiteralPath $Path -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1)) {
        throw "Linked content in trusted local $Label source is not allowed: $Path"
    }
}

Assert-ExternalFile $NodeExecutable 'Node.js executable'
Assert-ExternalFile $NodeLicense 'Node.js license'
Assert-ExternalFile $PythonEmbedArchive 'official CPython 3.13.16 embedded archive'
# Pinned to https://www.python.org/downloads/release/python-31316/
# Obtain this input separately; the build never silently downloads tools.
$PythonEmbedSha256 = '97dae5274cc54867065e8d5a3226e48c35017ed332a0fdb0e27d5b5821961297'
if ((Get-FileHash -LiteralPath $PythonEmbedArchive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $PythonEmbedSha256) {
    throw 'Embedded Python archive SHA-256 does not match the pinned official distribution.'
}
Assert-ExternalDirectory $PlaywrightModules 'Playwright modules' $false
foreach ($name in @('playwright', 'playwright-core')) {
    Assert-ExternalDirectory (Join-Path $PlaywrightModules $name) "$name package"
    Assert-ExternalFile (Join-Path (Join-Path $PlaywrightModules $name) 'package.json') "$name manifest"
    Assert-ExternalFile (Join-Path (Join-Path $PlaywrightModules $name) 'LICENSE') "$name license"
}
$playwrightPackage = Get-Content -LiteralPath (Join-Path $PlaywrightModules 'playwright\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$playwrightCorePackage = Get-Content -LiteralPath (Join-Path $PlaywrightModules 'playwright-core\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($playwrightPackage.dependencies.'playwright-core' -ne $playwrightCorePackage.version) {
    throw 'Playwright and playwright-core versions do not match.'
}
if ($BundleOfflineRuntime) {
    Assert-ExternalDirectory $FFmpegDirectory 'FFmpeg distribution' $false
    foreach ($name in @('ffmpeg.exe', 'ffprobe.exe')) {
        Assert-ExternalFile (Join-Path (Join-Path $FFmpegDirectory 'bin') $name) "$name executable"
    }
    foreach ($name in @('LICENSE', 'README.txt')) {
        Assert-ExternalFile (Join-Path $FFmpegDirectory $name) "FFmpeg $name"
    }
}

function Copy-RequiredFile([string]$RelativePath, [string]$DestinationRelativePath = '') {
    $source = Join-Path $SourceRoot $RelativePath
    if (-not [IO.File]::Exists($source)) { throw "Missing package file: $RelativePath" }
    if (-not $DestinationRelativePath) { $DestinationRelativePath = $RelativePath }
    $destination = Join-Path $PackageRoot $DestinationRelativePath
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
    Copy-Item -LiteralPath $source -Destination $destination -Force
}

function Copy-ExternalFile([string]$SourcePath, [string]$DestinationRelativePath) {
    $destination = Join-Path $PackageRoot $DestinationRelativePath
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
    Copy-Item -LiteralPath $SourcePath -Destination $destination
}

function Copy-ExternalDirectory([string]$SourcePath, [string]$DestinationRelativePath) {
    $destination = Join-Path $PackageRoot $DestinationRelativePath
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
    Copy-Item -LiteralPath $SourcePath -Destination $destination -Recurse
}

function Write-PackageText([string]$RelativePath, [string]$Text) {
    $destination = Join-Path $PackageRoot $RelativePath
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination)) | Out-Null
    [IO.File]::WriteAllText($destination, $Text, $Utf8)
}

[IO.Directory]::CreateDirectory($OutputRoot) | Out-Null
[IO.Directory]::CreateDirectory($PackageRoot) | Out-Null

$files = @(
    '.gitignore',
    'app-related.css', 'app.css', 'app-workspace.css', 'app.html', 'app.js', 'offline-progress.html',
    'CHANGELOG.md',
    'config.example.json',
    'DISTRIBUTION-NOTICE.md',
    'index.html', 'index.local-only.html',
    'LICENSE',
    'main.css', 'main.js', 'ui-button-font.css',
    'portable-runtime-assets.json',
    'README.md', 'README.upstream.md',
    'SHARING-GUIDE-ZH.md',
    'remote-main.js',
    'serve-viewer.py', 'serve-viewer.ps1',
    'workshop_server.py', 'obs_export.py', 'obs_controller.py',
    'offline_export_bridge.py', 'offline-export-bridge.ps1',
    'THIRD-PARTY-NOTICES.md',
    'UPSTREAM-ATTRIBUTION.md'
)
foreach ($file in $files) { Copy-RequiredFile $file }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$pythonRoot = Join-Path $PackageRoot 'tools\python'
[IO.Compression.ZipFile]::ExtractToDirectory($PythonEmbedArchive, $pythonRoot)
# Only add the package root. Ignore machine Python, registry and user site-packages.
Write-PackageText 'tools\python\python313._pth' "python313.zip`r`n.`r`n..\..`r`n"
Write-PackageText 'tools\python\WORKSHOP-RUNTIME.txt' @"
CPython 3.13.16 Windows x64 embeddable distribution
Source: https://www.python.org/ftp/python/3.13.16/python-3.13.16-embed-amd64.zip
Official archive SHA-256: $PythonEmbedSha256
License and third-party terms: LICENSE.txt in this directory.
Only python313._pth was changed: add the package root; keep site imports disabled.
"@
foreach ($file in @('lib/fontfaceobserver.js', 'lib/gsap.min.js', 'lib/pixi-sound.js',
    'lib/pixi-spine.umd.js', 'lib/pixi.js', 'lib/PixiPlugin.min.js', 'speaker/speaker.csv',
    'metadata/card-identities.json', 'metadata/card-release-schedule.json',
    'metadata/scenario-library-groups.json', 'metadata/scenario-titles.json')) { Copy-RequiredFile $file }
# Only the sanitized public baseline is distributable, never local request traces.
Copy-RequiredFile 'monitor\game-update-state.json'
# Ship only reviewed production files. A local cache, log or authoring utility added
# beside a UI script must not silently become part of an externally shared ZIP.
$portableScripts = @(
    'AdvPlayer.js', 'AdvResourceConverter.js', 'AppOfflineExport.js', 'AppRelatedScenario.js', 'BgLayer.js',
    'CharacterFadeOrderFix.js', 'CharacterStage.js', 'Constants.js', 'CsvTranslation.js',
    'DebugController.js', 'EditModeResourceFallback.js', 'EffectLayer.js', 'EndRelatedScenario.js',
    'EventTitlePopup.js', 'FgLayer.js', 'GameCardResources.js', 'GameUpdateMonitorApp.js',
    'GameUpdateMonitorCore.js', 'MainController.js', 'MiddleFgLayer.js', 'MovieLayer.js',
    'OfflineBatchCsvQueue.js', 'OfflineExportResources.js', 'OfflinePreflightProgress.js', 'OfflineProgress.js',
    'PixiPointerCompat.js', 'PixiSignalCompat.js', 'PortableMetadata.ps1', 'RelatedScenarioSearch.js',
    'RenderQuality.js', 'RuntimeDiagnostics.js', 'ScenarioEditMode.js', 'ScenarioFetchFix.js',
    'ScenarioLogLayer.js', 'ScenarioMetaIndex.js', 'ScenarioObsExport.js', 'ScenarioPlayer.js',
    'ScenarioStoryMetadata.js', 'ScenarioVideoExport.js', 'Schedule.js', 'SelectList.js',
    'SelectListHitFix.js', 'ShinyScenarioUpdateMonitor.meta.js', 'ShinyScenarioUpdateMonitor.user.js',
    'SoundController.js', 'StillLayer.js', 'SupportStillFallback.js', 'TapEffectLayer.js',
    'TextPlayer.js', 'TrackManager.js', 'WorkspaceNavigation.js',
    'WorkshopFeedbackCapture.js', 'WorkshopFeedbackApp.js'
)
foreach ($file in $portableScripts) { Copy-RequiredFile "scripts/$file" }

# The local development pages never enable the feedback UI or its recorder.
# Instrument only the four end-user entry pages in the share copy. Do not
# instrument the headless export renderer, tests, or external game pages.
Write-PackageText 'scripts/WorkshopFeedbackConfig.js' "window.SSV_SHARE_FEEDBACK = Object.freeze({version:'$Version'});`r`n"
$feedbackHead = '<script src="./scripts/WorkshopFeedbackConfig.js"></script><script src="./scripts/WorkshopFeedbackCapture.js"></script>'
$feedbackUi = '<script src="./scripts/WorkshopFeedbackApp.js"></script>'
$uiMarker = '<!-- SHARE_FEEDBACK_UI -->'
foreach ($pageName in @('app.html', 'index.html', 'index.local-only.html', 'offline-progress.html')) {
    $pagePath = Join-Path $PackageRoot $pageName
    $html = [IO.File]::ReadAllText($pagePath)
    $charset = [regex]::Matches($html, '(?i)<meta\s+charset="utf-8"\s*/?>')
    if ($charset.Count -ne 1 -or $html -match '<script\b[^>]*\bsrc="[^"]*WorkshopFeedback') {
        throw "Expected one charset and an uninstrumented source page: $pageName"
    }
    $html = $html.Insert($charset[0].Index + $charset[0].Length, "`r`n    " + $feedbackHead)
    if ($pageName -eq 'app.html') {
        if ([regex]::Matches($html, [regex]::Escape($uiMarker)).Count -ne 1 -or
            $html.IndexOf($uiMarker) -gt $html.IndexOf('src="./scripts/WorkspaceNavigation.js"')) {
            throw 'Missing unique pre-navigation feedback UI marker; refusing to build an incomplete share version.'
        }
        $html = $html.Replace($uiMarker, $feedbackUi)
    }
    [IO.File]::WriteAllText($pagePath, $html, $Utf8)
}

# Only the production worker dependency graph belongs in a portable build.
# The experiment README, local diagnostics, proof runners, and developer paths
# are intentionally excluded.
$offlineRuntimeFiles = @(
    'audio-master.js', 'audio-merge.cjs', 'bridge.cjs', 'cleanup.cjs',
    'clock.js', 'flow.js', 'governor.cjs', 'lease.cjs', 'memory-sampler.cjs', 'manual-pause.cjs', 'language.cjs', 'movies.js', 'decoded-cache.cjs', 'frame-pipeline.js', 'verify.cjs',
    'naming.cjs', 'page.js', 'text-filter.js', 'preflight.cjs', 'profile.cjs', 'queue.cjs', 'task-resources.cjs', 'asset-transfer.cjs',
    'run.cjs', 'service.cjs', 'service-diagnostics.cjs', 'queue-storage.cjs'
)
foreach ($file in $offlineRuntimeFiles) { Copy-RequiredFile "experiments/offline-export/$file" }

Copy-ExternalFile $NodeExecutable 'tools/node.exe'
Copy-ExternalFile $NodeLicense 'tools/licenses/node-LICENSE.txt'
foreach ($name in @('playwright', 'playwright-core')) {
    Copy-ExternalDirectory (Join-Path $PlaywrightModules $name) "tools/node_modules/$name"
}
if ($BundleOfflineRuntime) {
    Copy-ExternalFile (Join-Path $FFmpegDirectory 'bin\ffmpeg.exe') 'tools/ffmpeg.exe'
    Copy-ExternalFile (Join-Path $FFmpegDirectory 'bin\ffprobe.exe') 'tools/ffprobe.exe'
    Copy-ExternalFile (Join-Path $FFmpegDirectory 'LICENSE') 'tools/licenses/ffmpeg-LICENSE.txt'
    Copy-ExternalFile (Join-Path $FFmpegDirectory 'README.txt') 'tools/licenses/ffmpeg-README.txt'
}

# Keep the public resource-library/update-log baseline while removing the
# developer machine's live listener status, pending official-resource queue,
# unread markers and any old snapshot-only flag. Each recipient starts clean,
# then the bundled userscript can maintain that recipient's own live state.
$portableMonitorStatePath = Join-Path $PackageRoot 'monitor\game-update-state.json'
if ([IO.File]::Exists($portableMonitorStatePath)) {
    try {
        $portableMonitorState = Get-Content -LiteralPath $portableMonitorStatePath -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        throw 'Copied monitor baseline is not valid UTF-8 JSON; aborting without dumping personal state.'
    }
    if ($portableMonitorState.entries) {
        foreach ($entry in $portableMonitorState.entries.PSObject.Properties) {
            if ($entry.Value.PSObject.Properties['unread']) { $entry.Value.unread = $false }
        }
    }
    foreach ($collectionName in @('entries', 'metadata', 'cardResources')) {
        foreach ($entry in $portableMonitorState.$collectionName.PSObject.Properties) {
            foreach ($field in @('staticCardSyncStatus', 'dynamicCardSyncStatus', 'staticCardSaved', 'dynamicCardSaved', 'staticCardVerification', 'dynamicCardVerification', 'staticCardSource', 'dynamicCardSource')) {
                $entry.Value.PSObject.Properties.Remove($field)
            }
        }
    }
    $portableMonitorState.listenerStatus = [PSCustomObject]@{}
    $portableMonitorState.resourceRequests = [PSCustomObject]@{}
    $portableMonitorState.lastEnrichmentAt = ''
    $portableMonitorState.enrichmentStatus = [PSCustomObject]@{}
    # Keep cardResourceHistoryKeys (public paths, needed for quiet upgrades), not
    # this installation's replay tokens or the sender's most recent alert.
    $portableMonitorState.PSObject.Properties.Remove('cardResourceReceiptCache')
    $portableMonitorState.PSObject.Properties.Remove('lastCardResourceDiscovery')
    $portableMonitorState.PSObject.Properties.Remove('portableSnapshot')
    [IO.File]::WriteAllText(
        $portableMonitorStatePath,
        (($portableMonitorState | ConvertTo-Json -Depth 100 -Compress) + "`n"),
        $Utf8
    )
}

$runtimeManifestPath = Join-Path $SourceRoot 'portable-runtime-assets.json'
$runtimeManifest = Get-Content -LiteralPath $runtimeManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $runtimeManifest.files -or $runtimeManifest.files.Count -eq 0) {
    throw 'portable-runtime-assets.json does not contain any runtime files.'
}
foreach ($required in @('fonts/AlimamaShuHeiTi.ttf', 'assets/images/event/text_frame/016.png', 'assets/images/event/log_text_frame/016.png')) {
    if ($runtimeManifest.files -cnotcontains $required) { throw "Required portable runtime asset missing from manifest: $required" }
}
Add-Type -AssemblyName System.Drawing
function Test-RuntimePng([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return $false }
    $stream = [IO.File]::OpenRead($Path)
    $img = $null
    try {
        $header = New-Object byte[] 8
        if ($stream.Read($header, 0, 8) -ne 8 -or [BitConverter]::ToString($header) -ne '89-50-4E-47-0D-0A-1A-0A') { return $false }
        $stream.Position = 0
        $img = [Drawing.Image]::FromStream($stream, $false, $true)
        return $img.RawFormat.Guid -eq [Drawing.Imaging.ImageFormat]::Png.Guid -and $img.Width -gt 0 -and $img.Height -gt 0
    } catch { return $false } finally {
        if ($null -ne $img) { $img.Dispose() }
        $stream.Dispose()
    }
}
$fallbacksUsed = @()
$defaultLogFrame = 'assets/images/event/log_text_frame/001.png'
foreach ($runtimeFile in $runtimeManifest.files) {
    $relativePath = [string]$runtimeFile
    if ([IO.Path]::IsPathRooted($relativePath) -or $relativePath -match '(^|[\\/])\.\.([\\/]|$)') {
        throw "Unsafe runtime asset path: $relativePath"
    }
    if ($relativePath.EndsWith('.png') -and -not (Test-RuntimePng (Join-Path $SourceRoot $relativePath))) {
        # A few log-only decorations can be HTML error pages with a .png name.
        # The default backlog frame is safe for reading. Never substitute the
        # actual dialogue/video frame, card artwork, or an unknown asset.
        if ($relativePath -notin @('assets/images/event/log_text_frame/016.png', 'assets/images/event/log_text_frame/0022.png') -or
            -not (Test-RuntimePng (Join-Path $SourceRoot $defaultLogFrame))) { throw "Invalid PNG in runtime manifest: $relativePath" }
        Copy-RequiredFile $defaultLogFrame $relativePath
        $fallbacksUsed += "$relativePath <- $defaultLogFrame"
    } else {
        Copy-RequiredFile $relativePath
    }
}
if ($fallbacksUsed.Count) {
    Write-PackageText 'PORTABLE-ASSET-FALLBACKS.txt' ("以下两侧按「目标 <- 来源」排列。包内这些剧情回看日志装饰框采用默认 001 号日志框，并非同 ID 原图。不替换对话框或成片素材，不改开发机器的缓存。`r`n" + ($fallbacksUsed -join "`r`n") + "`r`n")
}

Copy-RequiredFile 'start-portable.cmd' 'start-viewer.cmd'
Copy-RequiredFile 'output\pdf\ShinyScenarioWorkshop-Quick-Guide.pdf' 'Quick-Guide-ZH.pdf'
Copy-RequiredFile 'output\pdf\ShinyScenarioWorkshop-Offline-Export-Guide.pdf' 'Offline-Export-Guide-ZH.pdf'

$offlineToolNotice = if ($BundleOfflineRuntime) {
    'FFmpeg and FFprobe are also bundled in tools/ for experimental background export.'
} else {
    'FFmpeg and FFprobe are NOT bundled. Experimental background export needs a user-supplied compatible FFmpeg/FFprobe installation.'
}

$portableAppHtmlPath = Join-Path $PackageRoot 'app.html'

Write-PackageText 'PORTABLE-README.txt' @"
Shiny Scenario Workshop Portable Edition $Version

分享版专用：05 线上反馈箱。若工坊完全打不开，请先裁剪启动报错截图并遮住敏感信息，
再到 https://github.com/1Lianjinshushi/ShinyScenarioWorkshop/issues/new 自行新建公开 Issue，附版本号 $Version；请勿上传整份日志。

1. Extract the ZIP completely. Do not run it inside the ZIP preview window.
2. Double-click start-viewer.cmd.
3. Your browser opens http://127.0.0.1:8000/app.html automatically.
4. Enter the scenario category and event ID, import one or more translated CSV files, or choose a story from the included resource library.
   The workshop can fetch resources, play the Japanese original, merge translations, and open the editing mode.
   Loading a scenario starts a background local cache automatically. Playback uses local files first and downloads only missing resources.
   If a Support-card still is missing upstream, select a local game screenshot in the repair panel.
5. The resource library baseline and the game-update userscript are included. Install Tampermonkey first, then use the workshop's Install/Update Listener Script button and open the game once to establish this computer's baseline.
6. Keep both the workshop server and the game tab running when official game-session resource checks are needed.
7. Close the server window to stop the application.
8. Share edition only: use section 05 to start a short local diagnostic session before reproducing an error.
   Preview the report before copying it to a public GitHub issue. Nothing is uploaded automatically.

For a short illustrated Chinese guide and the version maintenance log, open Quick-Guide-ZH.pdf in this folder.
For FFmpeg/FFprobe setup and background video export, open Offline-Export-Guide-ZH.pdf.
For sharing, first launch and upgrading without losing cached resources, open SHARING-GUIDE-ZH.md.

No Python installation is required. This launcher uses the isolated CPython
runtime included in tools/python/ (Windows 10/11 x64), not a system Python.
Local files, saves and progress run concurrently with remote metadata requests.
The service listens only on this computer's 127.0.0.1.
The player foundation is self-contained: the required fonts, common UI atlases,
dialogue/select frames, log portraits, interaction sounds, and tap effects are included.
Experimental background video export includes Node.js and Playwright in tools/.
$offlineToolNotice
It prefers Microsoft Edge on this computer and falls back to
Google Chrome; if neither is installed, background export is unavailable. Browser H.264
WebCodecs support, memory and performance vary by computer and are not guaranteed.
Fetching a scenario still requires an Internet connection because story-specific
backgrounds, characters, voices, music, card art, movies, and Spine data are loaded on demand.
Downloaded resources and generated files stay inside this folder.

For redistribution, this package does not bundle scenario JSON, story-specific audio,
backgrounds, character art, card art, video, Spine data, or user translations.
It does include the small common runtime asset set listed in portable-runtime-assets.json.

See LICENSE, DISTRIBUTION-NOTICE.md, and THIRD-PARTY-NOTICES.md.
"@

Write-PackageText 'assets\README.txt' @"
This folder contains the common player UI/runtime files listed in portable-runtime-assets.json.
Scenario-specific resources fetched by the user are also stored below this folder.
"@
Write-PackageText 'exports\README.txt' "This directory stores JSON exported or merged by the workshop.`r`n"
Write-PackageText 'translations\README.txt' "Place local translation CSV files in category subfolders, or select them in the workshop.`r`n"
Write-PackageText 'fonts\README.txt' @"
The portable build includes these font files used by the workshop and player:
- FOT-HummingPro-B.OTF
- FZFWQINGYINTIJWB.TTF
- AlimamaShuHeiTi.ttf

See THIRD-PARTY-NOTICES.md and DISTRIBUTION-NOTICE.md before redistributing them.
"@

foreach ($runtimeFile in $runtimeManifest.files) {
    $packagedRuntimeFile = Join-Path $PackageRoot ([string]$runtimeFile)
    if (-not [IO.File]::Exists($packagedRuntimeFile) -or (Get-Item -LiteralPath $packagedRuntimeFile).Length -le 0) {
        throw "Portable runtime file was not packaged correctly: $runtimeFile"
    }
}
foreach ($runtimeTool in @(
    'tools/python/python.exe',
    'tools/python/python313.dll',
    'tools/python/python313.zip',
    'tools/python/python313._pth',
    'tools/python/LICENSE.txt',
    'tools/node.exe',
    'tools/node_modules/playwright/package.json',
    'tools/node_modules/playwright-core/package.json',
    'tools/licenses/node-LICENSE.txt'
)) {
    $packagedTool = Join-Path $PackageRoot $runtimeTool
    if (-not [IO.File]::Exists($packagedTool) -or (Get-Item -LiteralPath $packagedTool).Length -le 0) {
        throw "Portable tool was not packaged correctly: $runtimeTool"
    }
}
& (Join-Path $pythonRoot 'python.exe') -X utf8 -B -c "import runpy, ssl, sys; runpy.run_path(sys.argv[1], run_name='package_validation'); print('Packaged Python server imports OK')" (Join-Path $PackageRoot 'serve-viewer.py')
if ($LASTEXITCODE -ne 0) { throw 'Packaged Python server dependency validation failed.' }
if ($BundleOfflineRuntime) {
    foreach ($runtimeTool in @('tools/ffmpeg.exe', 'tools/ffprobe.exe', 'tools/licenses/ffmpeg-LICENSE.txt', 'tools/licenses/ffmpeg-README.txt')) {
        $packagedTool = Join-Path $PackageRoot $runtimeTool
        if (-not [IO.File]::Exists($packagedTool) -or (Get-Item -LiteralPath $packagedTool).Length -le 0) {
            throw "Portable offline tool was not packaged correctly: $runtimeTool"
        }
    }
} elseif ([IO.File]::Exists((Join-Path $PackageRoot 'tools\ffmpeg.exe')) -or [IO.File]::Exists((Join-Path $PackageRoot 'tools\ffprobe.exe'))) {
    throw 'FFmpeg was included without -BundleOfflineRuntime.'
}
if ((Get-ChildItem -LiteralPath (Join-Path $PackageRoot 'experiments\offline-export') -File).Name |
        Where-Object { $offlineRuntimeFiles -cnotcontains $_ }) {
    throw 'Non-runtime experiment files were included in the portable build.'
}
if (-not [IO.File]::Exists((Join-Path $PackageRoot 'scripts\ShinyScenarioUpdateMonitor.user.js'))) {
    throw 'The complete portable build is missing the game-update userscript.'
}
$listenerSource = [IO.File]::ReadAllText((Join-Path $PackageRoot 'scripts\ShinyScenarioUpdateMonitor.user.js'))
$listenerMetadata = [IO.File]::ReadAllText((Join-Path $PackageRoot 'scripts\ShinyScenarioUpdateMonitor.meta.js'))
foreach ($field in @('name', 'namespace', 'version', 'updateURL', 'downloadURL')) {
    $pattern = "(?m)^//\s*@$field\s+([^\r\n]+)"
    $sourceValue = [regex]::Match($listenerSource, $pattern).Groups[1].Value
    $metadataValue = [regex]::Match($listenerMetadata, $pattern).Groups[1].Value
    if (-not $sourceValue -or $sourceValue -cne $metadataValue) { throw "Userscript metadata mismatch: $field" }
}
if ((Get-ChildItem -LiteralPath (Join-Path $PackageRoot 'monitor') -File).Name | Where-Object { $_ -ne 'game-update-state.json' }) {
    throw 'Personal monitor traces were included in the portable build.'
}
if ([IO.File]::ReadAllText($portableAppHtmlPath).Contains('SSV_PORTABLE_LIBRARY_SNAPSHOT')) {
    throw 'The complete portable build must not enable snapshot-only mode.'
}
if (-not [IO.File]::ReadAllText($portableAppHtmlPath).Contains('./scripts/ShinyScenarioUpdateMonitor.user.js')) {
    throw 'The complete portable build is missing the userscript installation entry.'
}

$manifest = Get-ChildItem -LiteralPath $PackageRoot -Recurse -File |
    ForEach-Object { $_.FullName.Substring($PackageRoot.Length + 1).Replace('\', '/') } |
    Sort-Object
$manifest = @($manifest) + @('PACKAGE-CONTENTS.txt') | Sort-Object -Unique
Write-PackageText 'PACKAGE-CONTENTS.txt' (($manifest -join "`r`n") + "`r`n")

# A portable build must never retain the developer machine's absolute paths.
# Runtime output is intentionally rooted at the extracted package directory by
# serve-viewer.py; browser downloads still use the recipient's browser setting.
$portableTextExtensions = @('.cmd', '.css', '.html', '.js', '.cjs', '.json', '.md', '.ps1', '.py', '.txt')
$leakedPaths = New-Object Collections.Generic.List[string]
Get-ChildItem -LiteralPath $PackageRoot -Recurse -File | ForEach-Object {
    if ($portableTextExtensions -contains $_.Extension.ToLowerInvariant()) {
        $content = [IO.File]::ReadAllText($_.FullName)
        if ($content -match '(?i)\b[A-Z]:[\\/]+(?:Users|AIData)[\\/]' -or $content.Contains($SourceRoot)) {
            $leakedPaths.Add($_.FullName.Substring($PackageRoot.Length + 1))
        }
    }
}
if ($leakedPaths.Count) {
    throw "Portable package contains developer-machine paths: $($leakedPaths -join ', ')"
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory(
    $PackageRoot,
    $ZipPath,
    [IO.Compression.CompressionLevel]::Optimal,
    $true
)

$hash = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$hashPath = "$ZipPath.sha256.txt"
[IO.File]::WriteAllText($hashPath, "$hash  $([IO.Path]::GetFileName($ZipPath))`r`n", $Utf8)

Write-Host "Package directory: $PackageRoot"
Write-Host "ZIP: $ZipPath"
Write-Host "SHA256: $hash"
