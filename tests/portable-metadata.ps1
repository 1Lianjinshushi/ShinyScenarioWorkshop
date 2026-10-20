param([string]$Root = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$Utf8 = New-Object Text.UTF8Encoding($false)
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $Root 'serve-viewer.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
foreach ($fn in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]}, $false)) {
    . ([ScriptBlock]::Create($fn.Extent.Text))
}
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $Root 'scripts/PortableMetadata.ps1'), [Text.Encoding]::UTF8)))
$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ('ssv-portable-metadata-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tempRoot)
$AssetRoot = Join-Path $tempRoot 'assets'
$MetadataRoot = Join-Path $tempRoot 'metadata'
$ScenarioMetadataCache = Join-Path $MetadataRoot 'titles.json'
$LibraryGroupMetadataCache = Join-Path $MetadataRoot 'groups.json'
$CardIdentityCache = Join-Path $MetadataRoot 'cards.json'
$MonitorRoot = Join-Path $tempRoot 'monitor'
$MonitorState = Join-Path $MonitorRoot 'state.json'
$MonitorStateVersion=7; $MaxMonitorEntries=20000; $AllowedAssetRoots=@('images','movies')
function Assert($Value, $Message) { if (-not $Value) { throw $Message } }
$state = New-MonitorState
$state.initialized=$true
$state.lastObservedAt=[DateTime]::UtcNow.ToString('o')
$state.entries['produce_events/200602001'] = @{eventType='produce_events'; eventId='200602001'; cardId='1040060200'; cardType='Produce'; firstSeenAt='2026-09-29'; unread=$false}
Write-MonitorState $state
function Get-PublicCardJson([string]$Relative) {
    if ($Relative -like 'idolInfo*') { return @{cardLists=@(@{cardType='P_SSR'; cardUuid='correct'; enzaId='1040060200'}, @{cardType='P_SSR'; cardUuid='wrong'; enzaId='1040060210'})} }
    Assert ($Relative -eq 'pCardInfo?cardId=correct') 'Exact card id must constrain lookup'
    return @{cardName='Test card'; enzaId='1040060200'; cardIdolEvents=@(@{eventId='200602001'; eventName='Episode one'}, @{eventId='200602002'; eventTitle='Episode two'})}
}
$result = Update-PortableLibraryLabels
Assert ($result.stories['produce_events/200602001'].storyTitle -eq 'Episode one') 'eventName title missing'
Assert ($result.stories['produce_events/200602002'].storyTitle -eq 'Episode two') 'eventTitle fallback missing'
Assert ($result.cards.'2006020'.cardId -eq '1040060200') 'Exact card identity missing'
Assert ((Read-MonitorState).entries['produce_events/200602001'].firstSeenAt -eq '2026-09-29') 'Title completion changed update history'
Save-MonitorOfficialMetadata @(@{eventType='produce_events'; eventId='200602001'; cardName='Official'; storyTitle='Official title'; metadataSource='official-game-api'; cardId='1040060200'})
Save-MonitorOfficialMetadata @(@{eventType='produce_events'; eventId='200602001'; cardName='Lower priority'; storyTitle='Wrong title'; metadataSource='shinycolors.moe'; cardId='1040060200'})
Assert ((Get-ScenarioMetadataEntries)['produce_events/200602001'].storyTitle -eq 'Official title') 'Official precedence lost'
$request = Request-OfficialCardResource 'produce-still' '1040060200'
Assert ($request.status -eq 'pending' -and $request.listenerActive) 'Pending resource request failed'
Assert ((Get-OfficialCardResourceRequests).count -eq 1) 'Request polling failed'
$relative = Get-OfficialResourceRelative 'produce-still' '1040060200'
$validJpeg = New-Object byte[] 600; $validJpeg[0]=255; $validJpeg[1]=216
Write-AtomicBytes (Resolve-AssetDestination $relative) $validJpeg
Assert ((Get-OfficialCardResourceRequests).count -eq 0) 'Ready resource not removed from pending queue'
Assert ((Read-MonitorState).entries['produce_events/200602001'].staticCardSyncStatus -eq 'synced') 'Resource completion not reflected in library'
$unsafeRejected=$false
try { Request-OfficialCardResource 'produce-still' '../escape' | Out-Null } catch { $unsafeRejected=$true }
Assert $unsafeRejected 'Unsafe card id accepted'
$rows=@(@{eventType='produce_events'; eventId='300602501'; characterId='006'; cardType='Support'; key='produce_events/300602501'})
$resources=@{'Support/2040060210'=@{cardId='2040060210'; cardType='Support'; staticCardStatus='available'}}
$matched=Get-MonitorResourceCorrelations @{} $rows $resources @('Support/2040060210')
Assert ($matched['3006025'] -eq '2040060210') 'Unique resource correlation failed'
$rows += @{eventType='produce_events'; eventId='300602601'; characterId='006'; cardType='Support'; key='produce_events/300602601'}
Assert ((Get-MonitorResourceCorrelations @{} $rows $resources @('Support/2040060210')).Count -eq 0) 'Ambiguous resource guessed'
$urRows = @(@{eventType='produce_events';eventId='302601401';characterId='026';cardType='Support';key='produce_events/302601401'})
$urResources = @{
    'Support/2040260120'=@{cardId='2040260120';cardType='Support';staticCardStatus='listed'}
    'Support/2050260010'=@{cardId='2050260010';cardType='Support';staticCardStatus='listed'}
}
Assert ((Get-MonitorResourceCorrelations @{} $urRows $urResources @($urResources.Keys)).Count -eq 0) 'UR omission caused false SSR correlation'
Assert ((Get-MonitorResourceCorrelations @{} $urRows $urResources @('Support/2050260010'))['3026014'] -eq '2050260010') 'Support UR identity missing'
$observation = Save-GameUpdateObservation @{assetVersion='test-version'; entries=@(@{eventType='produce_events'; eventId='300602501'; characterId='006'; cardType='Support'}); metadata=@(); resources=@(@{cardId='2040060210'; cardType='Support'; staticCardStatus='available'; dynamicCardStatus='not-applicable'})}
Assert ($observation.resourceCorrelationCount -eq 1) 'Observation did not correlate new card resources'
Assert ((Get-OfficialCardResourceRequests).count -eq 1) 'Correlated still not queued for local cache'
Assert ((Read-MonitorState).entries['produce_events/300602501'].pageImplementationStatus -eq 'pending') 'Inventory presence must not claim implementation'
Write-Output 'PASS: portable metadata, exact IDs, official precedence, requests, completion, safety and ambiguous correlation'

# A later nameless inventory observation must keep the earlier card identity,
# reconcile real cached bytes and not create another update-log date.
$state = Read-MonitorState
$key = 'produce_events/309100901'
$state.entries[$key] = @{key=$key; eventType='produce_events'; eventId='309100901'; cardType='Support'; cardId='2040910100';
    updateDetectedAt=[DateTime]::UtcNow.ToString('o'); firstSeenAt='2026-10-08'; updateKind='scenario'; unread=$false}
$state.cardResources['Support/2040910100'] = @{key='Support/2040910100'; cardType='Support'; cardId='2040910100'; staticCardStatus='available'; staticCardSyncStatus='failed'}
Write-MonitorState $state
$resource = @{cardType='Support'; cardId='2040910100'; staticCardStatus='available'; staticCardSyncStatus='failed'}
$payload = @{entries=@(@{eventType='produce_events'; eventId='309100901'; cardType='Support'; staticCardStatus='pending'});
    metadata=@(); resources=@($resource); compactResponse=$true}
$result = Save-GameUpdateObservation $payload
Assert ($result.automaticStaticRequests -eq 1) 'Existing recent card without new correlation must auto-queue'
Assert (-not $result.Contains('items')) 'Compact response must not return full library'
$jpeg = New-Object byte[] 600; $jpeg[0]=255; $jpeg[1]=216
Write-AtomicBytes (Resolve-AssetDestination (Get-OfficialResourceRelative 'support-still' '2040910100')) $jpeg
$null = Save-GameUpdateObservation $payload
$row = (Read-MonitorState).entries[$key]
Assert ($row.key -eq $key -and $row.cardId -eq '2040910100') 'Card identity/story key was lost'
Assert ($row.staticCardSyncStatus -eq 'synced' -and $row.pageImplementationStatus -eq 'available') 'Local valid card downgraded by stale metadata'
Assert ($row.firstSeenAt -eq '2026-10-08' -and -not $row.unread) 'Resource update changed original log history'
Write-Output 'PASS: existing card auto-queue, valid local resource reconciliation, quiet history and compact response'

# Known exact identity must be probeable before its path appears in the map.
$state = Read-MonitorState
$state.entries['produce_events/301202801'] = @{eventType='produce_events'; eventId='301202801'; cardType='Support';
    cardId='2040120200'; updateDetectedAt=[DateTime]::UtcNow.ToString('o')}
Write-MonitorState $state
$null = Save-GameUpdateObservation @{entries=@(); metadata=@(); resources=@(); compactResponse=$true}
$state = Read-MonitorState
Assert ($state.resourceRequests['support-still/2040120200'].path -eq 'images/content/support_idols/card/2040120200.jpg') 'Known Rinze ID absent from map was not queued'
Assert ($state.cardResources['Support/2040120200'].staticCardStatus -eq 'pending') 'A queued probe must not claim availability'
$traceFile = Join-Path $MonitorRoot 'official-resource-attempts.json'
Write-AtomicText $traceFile (@{items=@(0..199 | ForEach-Object { @{index=$_} })} | ConvertTo-Json -Depth 5)
$null = Save-OfficialResourceAttempt @{cardId='2040120200'; kind='support-still'; phase='download'; result='retry';
    httpStatus=404; releaseWindow=$true; url='https://do-not-store.invalid/?token=secret'; headers=@{Cookie='secret'};
    error=@{message='secret'}; path='../invalid'; source='wrong'}
$rows = (Get-OfficialResourceAttempts).items
Assert ($rows.Count -eq 200 -and $rows[0].index -eq 1) 'Attempt retention must be bounded'
Assert ($rows[-1].path -eq 'images/content/support_idols/card/2040120200.jpg' -and $rows[-1].source -eq 'official-cdn-direct') 'Trace path/source must be canonical'
Assert (($rows[-1] | ConvertTo-Json -Depth 5) -notmatch 'secret') 'Trace leaked non-whitelisted request data'
$rejected=$false
try { Save-OfficialResourceAttempt @{cardId='../bad'; kind='support-still'; phase='download'; result='retry'} | Out-Null } catch { $rejected=$true }
Assert $rejected 'Trace accepted an invalid ID'
Write-Output 'PASS: exact identity before inventory publication and bounded whitelisted download traces'

# State v6 falsely marked paths green. A user-confirmed future release must win
# even when real image bytes are already cached, and dates/read flags stay put.
$scheduleFile = Join-Path $MetadataRoot 'card-release-schedule.json'
Write-AtomicText $scheduleFile '{"cards":{"2040120200":{"notBefore":"2099-10-18T23:00:00+08:00"}}}'
$state = Read-MonitorState; $state.version=6
$state.entries['produce_events/301202801'].pageImplementationStatus='available'
$state.entries['produce_events/301202801'].updateDetectedAt='2026-10-08'
$state.entries['produce_events/301202801'].firstSeenAt='2026-10-08'
$state.entries['produce_events/301202801'].unread=$false
$state.cardResources['Support/2040120200'].staticCardStatus='available'
$state.cardResources['Support/2040120200'].firstSeenAt='2099-01-01'
Write-MonitorState $state
$row = (Read-MonitorState).entries['produce_events/301202801']
Assert ($row.pageImplementationStatus -eq 'missing' -and $row.staticCardVerification -eq 'unverified') 'Migration retained false green'
Assert ($row.firstSeenAt -eq '2026-10-08') 'Resource discovery date overwrote story date'
$relative = Get-OfficialResourceRelative 'support-still' '2040120200'
$html = [Text.Encoding]::UTF8.GetBytes(('<!DOCTYPE html>' + ('x' * 600)))
Write-AtomicBytes (Resolve-AssetDestination $relative) $html
$request = Request-OfficialCardResource 'support-still' '2040120200'
Assert ($request.status -eq 'pending') 'HTML cache was accepted as an image'
$rejected=$false
try { Complete-OfficialResourceRequest 'support-still' '2040120200' } catch { $rejected=$true }
Assert $rejected 'HTML resource completion should fail'
Write-AtomicBytes (Resolve-AssetDestination $relative) $validJpeg
Complete-OfficialResourceRequest 'support-still' '2040120200'
$row = (Read-MonitorState).entries['produce_events/301202801']
Assert ($row.staticCardVerification -eq 'verified' -and $row.pageImplementationStatus -eq 'missing') 'Early image overrode release time'
Assert ($row.updateDetectedAt -eq '2026-10-08' -and -not $row.unread) 'Status repair changed history'
Assert ((Get-MonitorCardReleaseFields @{cardId='9999999999'; cardReleaseAt='2000-01-01T00:00:00Z'; staticCardVerification='unverified'}).pageImplementationStatus -eq 'pending') 'Passing release time cannot verify bytes'
Assert ((Get-MonitorCardReleaseFields @{cardId='9999999999'; cardReleaseAt='2000-01-01T00:00:00Z'; staticCardVerification='verified'}).pageImplementationStatus -eq 'available') 'Valid released resource should turn green'
Write-Output 'PASS: legacy green migration, HTML rejection, future release guard and valid post-release availability'

# The same metadata-only receipt used by listener 0.9.9 must persist titles
# before reporting success, without a new dated update or resource availability.
$state = Read-MonitorState
$state.entries['produce_events/200202301'] = @{key='produce_events/200202301';eventType='produce_events';eventId='200202301';
    cardType='Produce';firstSeenAt='2026-10-19';updateDetectedAt='2026-10-19';updateKind='scenario';unread=$false}
Write-MonitorState $state
$official = @{eventType='produce_events';eventId='200202301';cardType='Produce';cardId='1050020010';
    cardName='Official Hiori card';storyTitle='Official Hiori subtitle';metadataSource='official-game-api'}
$receipt = Save-GameUpdateObservation @{entries=@();resources=@();metadata=@($official);metadataOnly=$true;compactResponse=$true;assetVersion='fixture'}
Assert ($receipt.newCount -eq 0) 'Title-only receipt created a new update'
$row = (Read-MonitorState).entries['produce_events/200202301']
Assert ($row.storyTitle -eq $official.storyTitle -and $row.cardId -eq '1050020010') 'Title-only payload did not reach monitor'
Assert ($row.updateDetectedAt -eq '2026-10-19' -and -not $row.unread) 'Title-only update changed history'
Assert ($row.pageImplementationStatus -ne 'available') 'Title was treated as verified media'
Assert ((Get-ScenarioMetadataEntries)['produce_events/200202301'].storyTitle -eq $official.storyTitle) 'Title receipt preceded persistent cache write'
Assert ((Read-JsonDataFile $LibraryGroupMetadataCache).cards.'2002023'.cardId -eq '1050020010') 'Official identity cache not written'
Write-Output 'PASS: metadata-only title commit, exact card cache, history and resource gates'
