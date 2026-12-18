param([Parameter(Mandatory=$true)][string]$ZipPath, [int]$Port=18016, [string]$BrowserExecutable)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipItem = Get-Item -LiteralPath $ZipPath -ErrorAction Stop
$hashLine = [IO.File]::ReadAllText("$($zipItem.FullName).sha256.txt").TrimEnd()
$expectedLine = (Get-FileHash -LiteralPath $zipItem.FullName -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $zipItem.Name
if ($hashLine -cne $expectedLine) { throw 'ZIP does not match its SHA-256 file' }
$testRoot=Join-Path ([IO.Path]::GetTempPath()) ('ssv-release-smoke-' + [Guid]::NewGuid().ToString('N'))
[IO.Compression.ZipFile]::ExtractToDirectory($ZipPath,$testRoot)
$package=(Get-ChildItem -LiteralPath $testRoot -Directory | Select-Object -First 1).FullName
$state=Get-Content -LiteralPath (Join-Path $package 'monitor/game-update-state.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach($collection in @('entries','metadata','cardResources')) {
    foreach($row in $state.$collection.PSObject.Properties) {
        foreach($field in @('staticCardSaved','dynamicCardSaved','staticCardSyncStatus','dynamicCardSyncStatus','staticCardVerification','dynamicCardVerification','staticCardSource','dynamicCardSource')) {
            if($row.Value.PSObject.Properties[$field]) { throw "Leaked local resource flag: $field" }
        }
    }
}
if (@($state.resourceRequests.PSObject.Properties).Count -or @($state.listenerStatus.PSObject.Properties).Count) { throw 'Live personal state leaked' }
if ($state.PSObject.Properties['cardResourceReceiptCache'] -or $state.PSObject.Properties['lastCardResourceDiscovery']) { throw 'Personal card discovery/receipt data leaked' }
$manifest=Get-Content -LiteralPath (Join-Path $package 'PACKAGE-CONTENTS.txt')
$releaseVersion = (Split-Path -Leaf $package) -replace '^ShinyScenarioViewer-Portable-', ''
$cfg = [IO.File]::ReadAllText((Join-Path $package 'scripts/WorkshopFeedbackConfig.js')).Trim()
if ($cfg -cne "window.SSV_SHARE_FEEDBACK = Object.freeze({version:'$releaseVersion'});") { throw 'Invalid version-only share feedback config' }
$captureScript = '<script src="./scripts/WorkshopFeedbackCapture.js"></script>'
$configScript = '<script src="./scripts/WorkshopFeedbackConfig.js"></script>'
$panelScript = '<script src="./scripts/WorkshopFeedbackApp.js"></script>'
foreach($page in @('app.html','index.html','index.local-only.html','offline-progress.html')) {
    $pageText = [IO.File]::ReadAllText((Join-Path $package $page))
    if ($pageText.IndexOf($configScript) -lt 0 -or $pageText.IndexOf($configScript) -gt $pageText.IndexOf($captureScript) -or
        $pageText.IndexOf($captureScript) -gt $pageText.IndexOf('</head>')) { throw "Share feedback bootstrap missing/misordered in $page" }
    if ($page -eq 'app.html') {
        if ($pageText.Contains('<!-- SHARE_FEEDBACK_UI -->') -or $pageText.IndexOf($panelScript) -lt 0 -or
            $pageText.IndexOf($panelScript) -gt $pageText.IndexOf('src="./scripts/WorkspaceNavigation.js"')) { throw 'Missing share feedback navigation bootstrap' }
    } elseif ($pageText.Contains($panelScript)) { throw "Unexpected feedback UI outside workshop: $page" }
}
$actual=@(Get-ChildItem -LiteralPath $package -File -Recurse | ForEach-Object { $_.FullName.Substring($package.Length+1).Replace('\','/') })
if (Compare-Object $manifest $actual) { throw 'Package manifest does not match contents' }
foreach($forbidden in @('tools/ffmpeg.exe','tools/ffprobe.exe','config.json')) {
    if(Test-Path -LiteralPath (Join-Path $package $forbidden)) { throw "Unexpected private or unlicensed file: $forbidden" }
}
foreach($file in $actual) {
    if (($file -match '^(exports|translations)/' -and $file -notmatch '/README\.txt$') -or
        $file -match '(^|/)(\.git|__pycache__)(/|$)' -or $file -match '^scripts/[^/]*\.(py|log|bak|zip)$') {
        throw "Private data or development file found in package: $file"
    }
}
if ((Get-ChildItem -LiteralPath (Join-Path $package 'monitor') -File).Name | Where-Object { $_ -ne 'game-update-state.json' }) { throw 'Personal monitor traces leaked' }
$oldPort=$env:SSV_PORT
$oldNoBrowser=$env:SSV_NO_BROWSER
$oldPath=$env:PATH
$env:SSV_PORT=[string]$Port
$env:SSV_NO_BROWSER='1'
# Deliberately hide system Python/Node and launch from outside the package.
$env:PATH="$env:SystemRoot\System32;$env:SystemRoot"
$args=@('-X','utf8','-B',('"'+(Join-Path $package 'serve-viewer.py')+'"'))
$server=Start-Process (Join-Path $package 'tools/python/python.exe') -ArgumentList $args -WorkingDirectory $env:SystemRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $testRoot 'server.log') -RedirectStandardError (Join-Path $testRoot 'server-error.log')
try {
    $base="http://127.0.0.1:$Port"
    $ready=$false
    for($i=0;$i -lt 40;$i++) {
        if($server.HasExited) { throw 'Packaged test server exited before readiness; do not use another service on this port' }
        try { $response=Invoke-WebRequest "$base/app.html" -UseBasicParsing -TimeoutSec 2; $ready=$true; break } catch { Start-Sleep -Milliseconds 250 }
    }
    if(-not $ready) { throw 'Packaged server did not start' }
    $health=Invoke-RestMethod "$base/api/health"
    if($health.serverMode -ne 'bounded-threaded' -or $health.httpWorkers -ne 24 -or $health.slowRequestWorkers -ne 4) { throw 'Concurrent portable server not active' }
    $duplicate=Start-Process "$env:SystemRoot\System32\cmd.exe" -ArgumentList @('/d','/c',('"'+(Join-Path $package 'start-viewer.cmd')+'"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $testRoot 'duplicate.log') -RedirectStandardError (Join-Path $testRoot 'duplicate-error.log')
    $null=$duplicate.Handle
    if(-not $duplicate.WaitForExit(10000)) { throw 'Duplicate launcher did not exit' }
    $duplicate.Refresh()
    if($duplicate.ExitCode -ne 0) { throw 'Duplicate launcher failed' }
    if((Get-Content -LiteralPath (Join-Path $testRoot 'duplicate.log') -Raw) -notmatch 'already running from this folder') { throw 'Duplicate launcher did not identify the same workspace' }
    if($response.Content -notmatch 'ShinyScenarioUpdateMonitor.user.js') { throw 'Install entry missing' }
    foreach($view in @('library','workbench','export','maintenance')) {
        if($response.Content -notmatch ('data-workspace-view="'+$view+'"')) { throw "Workspace view missing: $view" }
    }
    foreach($file in @('app-workspace.css','scripts/WorkspaceNavigation.js','scripts/GameCardResources.js','experiments/offline-export/text-filter.js',
                       'scripts/WorkshopFeedbackCapture.js','scripts/WorkshopFeedbackConfig.js','scripts/WorkshopFeedbackApp.js')) {
        $ui=Invoke-WebRequest "$base/$file" -UseBasicParsing -TimeoutSec 10
        if($ui.StatusCode -ne 200 -or $ui.RawContentLength -le 0) { throw "Missing layout file: $file" }
    }
    $script=Invoke-WebRequest "$base/scripts/ShinyScenarioUpdateMonitor.user.js" -UseBasicParsing
    if($script.Headers['Content-Type'] -notmatch '^(application|text)/javascript; charset=utf-8$') { throw 'Userscript MIME/encoding incorrect' }
    if($script.Content -notmatch '@version\s+0\.9\.13\b') { throw 'Old userscript bundled' }
    $meta=Invoke-WebRequest "$base/scripts/ShinyScenarioUpdateMonitor.meta.js" -UseBasicParsing
    if($meta.Content -notmatch '@version\s+0\.9\.13\b' -or $script.Content -notmatch '@updateURL\s+https://raw.githubusercontent.com/') { throw 'Online updater metadata missing' }
    foreach($route in @('scenario-library-labels','official-card-resource-requests','scenario-metadata?eventType=produce_events&eventId=200602001')) {
        $null=(Invoke-WebRequest "$base/api/$route" -UseBasicParsing -TimeoutSec 30).Content | ConvertFrom-Json
    }
    $requestState=Invoke-RestMethod "$base/api/official-card-resource-requests"
    if(-not $requestState.PSObject.Properties['requests'] -or -not $requestState.PSObject.Properties['listenerActive']) { throw 'Official resource status contract missing' }
    $runtime=Get-Content -LiteralPath (Join-Path $package 'portable-runtime-assets.json') -Raw | ConvertFrom-Json
    Add-Type -AssemblyName System.Drawing
    foreach($file in $runtime.files) {
        $resource=Invoke-WebRequest "$base/$file" -UseBasicParsing -TimeoutSec 10
        if($resource.StatusCode -ne 200 -or $resource.RawContentLength -le 0) { throw "Missing runtime file: $file" }
        if($file.EndsWith('.png')) {
            $png = [Drawing.Image]::FromFile((Join-Path $package $file))
            try { if($png.RawFormat.Guid -ne [Drawing.Imaging.ImageFormat]::Png.Guid) { throw "Not a PNG image: $file" } }
            finally { $png.Dispose() }
        }
    }
    $node=Join-Path $package 'tools/node.exe'
    & $node --check (Join-Path $package 'experiments/offline-export/run.cjs')
    if($LASTEXITCODE) { throw 'Packaged Node runtime failed' }
    & $node -e "const f=require(process.argv[1]); const input='\u2014\u2014\u201c\u201d~ '; const expected='\u2500\u2500\u300e\u300f\uff5e\u3000'; if(f.normalize(input)!==expected) process.exit(1); console.log('Packaged export punctuation filter OK')" (Join-Path $package 'experiments/offline-export/text-filter.js')
    if($LASTEXITCODE) { throw 'Packaged punctuation filter failed' }
    & $node -e "for(const name of ['queue','queue-storage','service-diagnostics','asset-transfer','governor','profile','lease','memory-sampler','decoded-cache','verify']) require(process.argv[1]+'/'+name+'.cjs'); console.log('Export dependency graph OK')" (Join-Path $package 'experiments/offline-export')
    if($LASTEXITCODE) { throw 'Packaged export dependencies failed' }
    & $node -e "const p=require(process.argv[1]); if(!p.chromium) process.exit(1); console.log('Playwright import OK')" (Join-Path $package 'tools/node_modules/playwright')
    if($LASTEXITCODE) { throw 'Packaged Playwright runtime failed' }
    if($BrowserExecutable) {
        & $node (Join-Path $PSScriptRoot 'feedback-share-smoke.cjs') $package $base $releaseVersion $BrowserExecutable
        if($LASTEXITCODE) { throw 'Feedback smoke failed on extracted share pages' }
    }
    Write-Output "PASS: isolated embedded Python (no system tools on PATH), duplicate CMD launch, extracted ZIP, clean state, $($actual.Count) manifest files, $($runtime.files.Count) runtime assets, UTF-8 userscript, API routes and bundled Node/Playwright"
} finally {
    if(-not $server.HasExited) { Stop-Process -Id $server.Id }
    if($duplicate -and -not $duplicate.HasExited) { Stop-Process -Id $duplicate.Id }
    $env:SSV_PORT=$oldPort
    $env:SSV_NO_BROWSER=$oldNoBrowser
    $env:PATH=$oldPath
}
