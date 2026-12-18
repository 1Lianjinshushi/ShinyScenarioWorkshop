param([Parameter(Mandatory=$true)][string]$Project, [Parameter(Mandatory=$true)][string]$FixtureRoot)
$ErrorActionPreference = 'Stop'
# Load function definitions only: no server startup, network or production state.
$errors = $null; $tokens = $null
$tree = [Management.Automation.Language.Parser]::ParseFile((Join-Path $Project 'serve-viewer.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
foreach ($fn in $tree.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]}, $false)) {
    . ([ScriptBlock]::Create($fn.Extent.Text))
}
. ([ScriptBlock]::Create([IO.File]::ReadAllText((Join-Path $Project 'scripts/PortableMetadata.ps1'), [Text.Encoding]::UTF8)))
$ProjectRoot = $FixtureRoot
$AssetRoot = Join-Path $FixtureRoot 'assets'
$MetadataRoot = Join-Path $FixtureRoot 'metadata'
$MonitorState = Join-Path $FixtureRoot 'monitor/state.json'
$MonitorStateVersion = 7
$MaxExternalCardSize = 32MB; $MaxExternalMovieSize = 192MB; $MaxBodySize = 128MB
$AllowedAssetRoots = @('images', 'json', 'movies', 'particles', 'sounds', 'spine')
$Utf8 = New-Object Text.UTF8Encoding($false)
function Check([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
$card = '1050020010'; $kind = 'produce-movie'; $key = "$kind/$card"; $relative = "movies/idols/card/$card.mp4"
$state = New-MonitorState
$state.lastObservedAt = [DateTime]::UtcNow.ToString('o')
$state.entries['produce_events/200202301'] = @{cardId=$card; cardType='Produce'; firstSeenAt='2026-10-20'; updateDetectedAt='2026-10-20'; unread=$false; dynamicCardMirrorStatus='missing'}
Write-MonitorState $state
$first = Request-OfficialCardResource $kind $card
$second = Request-OfficialCardResource $kind $card
Check ($second.deduplicated -and $first.requestedAt -eq $second.requestedAt) 'Duplicate request reset timestamp'
$public = Get-OfficialCardResourceRequests
Check ($public.count -eq 1 -and $public.requests[0].status -eq 'pending' -and $public.listenerActive) 'Pending contract mismatch'
Check ($public.items[0].path -eq $relative) 'Noncanonical pending path'
$null = Save-OfficialResourceAttempt ([PSCustomObject]@{kind=$kind; cardId=$card; phase='resolve'; result='retry'; errorCode='hash-missing'; httpStatus=404; reason='https://unsafe/?token=secret'; attemptedAt='2026-10-20T12:00:00Z'; nextRetryAt='2026-10-20T12:01:00Z'})
$public = Get-OfficialCardResourceRequests
Check ($public.requests[0].lastAttempt.errorCode -eq 'hash-missing') 'Retry details absent'
Check (($public | ConvertTo-Json -Depth 20) -notmatch 'secret') 'Unsafe diagnostics exposed'
$movie = New-Object byte[] 1024
$movie[3] = 24; [Text.Encoding]::ASCII.GetBytes('ftyp').CopyTo($movie, 4)
$null = Import-OfficialCardResource $kind $card $movie ''
$public = Get-OfficialCardResourceRequests
Check ($public.count -eq 0 -and $public.requests[0].status -eq 'ready') 'Ready polling failed'
$row = (Read-MonitorState).entries['produce_events/200202301']
Check ($row.dynamicCardSyncStatus -eq 'synced' -and $row.dynamicCardMirrorStatus -eq 'missing') 'Library synchronization/source distinction failed'
Check ($row.updateDetectedAt -eq '2026-10-20' -and -not $row.unread) 'History changed'
$local = Save-LocalCachedResource $relative $movie
Check ($local.source -eq 'local-import') 'Local import source wrong'
$row = (Read-MonitorState).entries['produce_events/200202301']
Check ($row.dynamicCardSource -eq 'local-import') 'Local import state missing'
$otherMovie = New-Object byte[] 1025; $movie.CopyTo($otherMovie, 0); $otherMovie[1024] = 42
$late = Receive-OfficialCardResource $kind $card $otherMovie 'video/mp4'
Check ($late.retainedLocal -and $late.source -eq 'local-import') 'Late official response overwrote local choice'
Check (([IO.FileInfo](Resolve-AssetDestination $relative)).Length -eq 1024) 'Retained local bytes changed'
$row = (Read-MonitorState).entries['produce_events/200202301']
Check ($row.dynamicCardSource -eq 'local-import') 'Late official response changed provenance'
$null = Save-LocalCachedResource $relative $otherMovie
Check (([IO.FileInfo](Resolve-AssetDestination $relative)).Length -eq 1025) 'Explicit local replacement was blocked'
Write-AtomicBytes (Resolve-AssetDestination $relative) ([Text.Encoding]::UTF8.GetBytes('<html>' + ('x' * 1024)))
$official = Receive-OfficialCardResource $kind $card $movie 'video/mp4'
Check ($official.source -eq 'official-game-session') 'Invalid local file prevented official recovery'
$row = (Read-MonitorState).entries['produce_events/200202301']
Check ($row.dynamicCardSource -eq 'official-game-session' -and $row.dynamicCardMirrorStatus -eq 'missing') 'Official source incorrectly marks mirror'
$state = Read-MonitorState; $state.lastObservedAt = ''; Write-MonitorState $state
Check (-not (Request-OfficialCardResource $kind $card).listenerActive) 'Cached ready invented active listener'
foreach ($invalid in @('123', '../bad', 'abcdefghij')) {
    $failed = $false
    try { $null = Request-OfficialCardResource $kind $invalid } catch { $failed = $true }
    Check $failed 'Invalid ID accepted'
}
$bad = [Text.Encoding]::UTF8.GetBytes('<html>' + ('x' * 1024)); $failed = $false
try { $null = Save-LocalCachedResource $relative $bad } catch { $failed = $true }
Check $failed 'HTML accepted as movie'
Check (Test-CardResourceFile (Resolve-AssetDestination $relative) $true) 'Invalid import replaced valid media'
Write-Output 'OFFICIAL_REQUEST_CONTRACT_OK'

# The legacy host must read/write the same per-kind discovery history as the
# Python service. Re-read from the fixture disk between *every* observation.
$MaxMonitorEntries = 25000
$LibraryGroupMetadataCache = Join-Path $MetadataRoot 'groups.json'
Write-MonitorState (New-MonitorState)
$p = @{cardType='Produce'; cardId=$card; implementationSource='official-game-asset-map'; staticCardStatus='listed';
       staticCardPath="images/content/idols/card/$card.jpg"; dynamicCardStatus='missing'}
$s = @{cardType='Support'; cardId='2040280100'; implementationSource='official-game-asset-map'; staticCardStatus='listed';
       staticCardPath='images/content/support_idols/card/2040280100.jpg'}
function Submit-Receipt($Rows, [int]$Id) {
    Save-GameUpdateObservation @{entries=@(); resources=$Rows; metadata=@(); compactResponse=$true; inventoryReceiptId=$Id.ToString('x32'); assetVersion=[string]$Id}
}
$r = Submit-Receipt @($p) 1
Check ($r.newCardResourceKeys.Count -eq 0) 'Fresh baseline was noisy'
$updated = $p.Clone(); $updated.dynamicCardPath=$relative; $updated.dynamicCardStatus='listed'
$r = Submit-Receipt @($updated,$s) 2
$expected = "produce-movie/$card,support-still/2040280100"
Check (($r.newCardResourceKeys -join ',') -eq $expected) 'Did not report exact kind deltas'
Check ($r.inventoryReceiptId -eq ('0'*31 + '2')) 'Wrong receipt ID'
$r = Submit-Receipt @($p) 3
$r = Submit-Receipt @($s,$updated) 4
Check ($r.newCardResourceKeys.Count -eq 0) 'Old paths reappeared as new'
$priorState = [IO.File]::ReadAllText($MonitorState)
$r = Submit-Receipt @($s,$updated) 2
Check (($r.newCardResourceKeys -join ',') -eq $expected) 'Dropped receipt was not replayed'
Check ([IO.File]::ReadAllText($MonitorState) -ceq $priorState) 'Late retry overwrote newer asset version or discovery'
$r = Get-MonitorPublicState (Read-MonitorState)
Check (($r.lastCardResourceDiscovery.keys -join ',') -eq $expected) 'Last discovery erased by empty delta'
Check (-not $r.Contains('cardResourceReceiptCache')) 'Private receipt IDs escaped GET'
Write-Output 'CARD_ART_RECEIPT_OK'
