# Loaded explicitly as UTF-8 by serve-viewer.ps1 (including Windows PowerShell 5.1).
# Public, unauthenticated metadata only. Never call game-session APIs here.
function Save-MonitorOfficialMetadata([object[]]$Rows) {
    $titles = Get-ScenarioMetadataEntries
    $groups = ConvertTo-MonitorHashtable (Read-JsonDataFile $LibraryGroupMetadataCache)
    $cards = ConvertTo-MonitorHashtable $groups.cards
    $identities = ConvertTo-MonitorHashtable (Read-JsonDataFile $CardIdentityCache)
    $identityCards = ConvertTo-MonitorHashtable $identities.cards
    $changed = $false
    foreach ($value in $Rows) {
        $row = ConvertTo-MonitorHashtable $value
        $id = [string]$row.eventId
        if ($row.eventType -ne 'produce_events' -or $id -notmatch '^[23]\d{8}$') { continue }
        $source = [string]$row.metadataSource
        if (-not $source) { $source = [string]$row.source }
        if ($source -notin @('official-game-api', 'shinycolors.moe', 'shinycolors.moe/card-event-id')) { continue }
        $key = "produce_events/$id"
        $old = $titles[$key]
        if ($row.storyTitle -and -not ($old.source -eq 'official-game-api' -and $source -ne 'official-game-api')) {
            $titles[$key] = @{eventType='produce_events'; eventId=$id; storyTitle=[string]$row.storyTitle; cardName=[string]$row.cardName; cardId=[string]$row.cardId; source=$source}
            $changed = $true
        }
        $prefix = $id.Substring(0,7)
        $oldCard = $cards[$prefix]
        if (-not $row.cardName -or ($oldCard.source -eq 'official-game-api' -and $source -ne 'official-game-api')) { continue }
        $character = $id.Substring(1,3)
        $shortNames = @('','真乃','灯织','巡','恋钟','摩美美','咲耶','结华','雾子','果穗','智代子','树里','凛世','夏叶','甘奈','甜花','千雪','朝日','冬优子','爱依','透','圆香','小糸','雏菜','日花','美琴','路加','羽那','阳希')
        $shortName = if ([int]$character -lt $shortNames.Count) { $shortNames[[int]$character] } else { "角色$character" }
        $title = [string]$row.cardName
        if ($title -match '【[^】]+】') { $title = $Matches[0] }
        $type = if ($id[0] -eq '2') { 'Produce' } else { 'Support' }
        $typeLabel = if ($type -eq 'Produce') { 'P卡' } else { 'S卡' }
        $cards[$prefix] = @{cardName=$title; rawCardName=[string]$row.cardName; characterId=$character; characterName=$shortName; cardType=$type; cardId=[string]$row.cardId; label="$shortName$typeLabel・$title"; source=$source}
        if ($row.cardId) { $identityCards[[string]$row.cardId] = @{cardId=[string]$row.cardId; rawCardName=[string]$row.cardName} }
        $changed = $true
    }
    if (-not $changed) { return }
    $now = [DateTime]::UtcNow.ToString('o')
    Write-AtomicText $ScenarioMetadataCache ((@{version=1; entries=$titles; updatedAt=$now} | ConvertTo-Json -Depth 64) + "`n")
    $groups.version = 1; $groups.cards = $cards; $groups.generatedAt = $now
    if (-not $groups.activities) { $groups.activities = @{} }
    Write-AtomicText $LibraryGroupMetadataCache (($groups | ConvertTo-Json -Depth 64) + "`n")
    $identities.version = 1; $identities.cards = $identityCards
    Write-AtomicText $CardIdentityCache (($identities | ConvertTo-Json -Depth 64) + "`n")
}

function Get-PublicCardJson([string]$Relative) {
    $url = 'https://api.shinycolors.moe/info/' + $Relative
    $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 15 -Headers @{Accept='application/json'}
    return $response.Content | ConvertFrom-Json
}

function Find-PublicCardMetadata([string]$EventId, [string]$ExactId) {
    if ($EventId -notmatch '^([23])(\d{3})(\d{3})(\d{2})$') { return @() }
    $produce = $Matches[1] -eq '2'; $character = [int]$Matches[2]; $sequence = [int]$Matches[3]
    $info = Get-PublicCardJson "idolInfo?idolId=$character"
    $candidates = @($info.cardLists | Where-Object {
        $_.cardUuid -and $(if ($produce) { $_.cardType -like 'P_*' -and $_.cardType -ne 'P_R' } else { $_.cardType -like 'S_*' -and $_.cardType -notin @('S_N','S_R') })
    } | Sort-Object releaseDate, cardIndex)
    if ($ExactId) { $candidates = @($candidates | Where-Object { [string]$_.enzaId -eq $ExactId }) }
    else {
        # Sequence is only query priority, NEVER evidence for matching a card.
        $ranked = for ($i=0; $i -lt $candidates.Count; $i++) { @{card=$candidates[$i]; distance=[Math]::Abs($i-($sequence-1))} }
        $candidates = @($ranked | Sort-Object distance | ForEach-Object { $_.card })
    }
    $endpoint = if ($produce) { 'pCardInfo' } else { 'sCardInfo' }
    $field = if ($produce) { 'cardIdolEvents' } else { 'cardSupportEvents' }
    foreach ($card in $candidates) {
        $detail = Get-PublicCardJson "$endpoint`?cardId=$([Uri]::EscapeDataString([string]$card.cardUuid))"
        if (-not @($detail.$field | Where-Object { [string]$_.eventId -eq $EventId }).Count) { continue }
        $rows = @($detail.$field | ForEach-Object {
            $title = if ($_.eventTitle) { [string]$_.eventTitle } else { [string]$_.eventName }
            if ([string]$_.eventId -match '^[23]\d{8}$' -and $title) {
                @{eventType='produce_events'; eventId=[string]$_.eventId; storyTitle=$title; cardName=$(if ($detail.cardName) { [string]$detail.cardName } else { [string]$card.cardName }); cardId=$(if ($detail.enzaId) { [string]$detail.enzaId } else { [string]$card.enzaId }); metadataSource='shinycolors.moe/card-event-id'}
            }
        })
        Save-MonitorOfficialMetadata $rows
        return $rows
    }
    return @()
}

function Update-PortableLibraryLabels {
    $state = Read-MonitorState
    Save-MonitorOfficialMetadata @($state.metadata.Values + $state.entries.Values)
    $titles = Get-ScenarioMetadataEntries
    $groups = @{}
    foreach ($entry in $state.entries.Values) {
        $id = [string]$entry.eventId
        if ($entry.eventType -ne 'produce_events' -or $id -notmatch '^[23]\d{8}$') { continue }
        $prefix = $id.Substring(0,7)
        if (-not $groups.ContainsKey($prefix)) { $groups[$prefix] = @{ids=@(); cardIds=@(); date=''} }
        $group = $groups[$prefix]; $group.ids += $id
        if ($entry.cardId) { $group.cardIds += [string]$entry.cardId }
        if ([string]$entry.firstSeenAt -gt $group.date) { $group.date = [string]$entry.firstSeenAt }
    }
    $errors = @(); $count = 0
    foreach ($group in @($groups.Values | Sort-Object { $_.date } -Descending)) {
        $missing = @($group.ids | Sort-Object -Unique | Where-Object { -not $titles["produce_events/$_"].storyTitle })
        if (-not $missing.Count) { continue }
        if ($count++ -ge 12) { break }
        $exactIds = @($group.cardIds | Sort-Object -Unique)
        if ($exactIds.Count -gt 1) { $errors += "$($missing[0]): 卡号证据冲突，未猜测"; continue }
        $exact = if ($exactIds.Count) { $exactIds[0] } else { '' }
        try { $null = Find-PublicCardMetadata $missing[0] $exact }
        catch { $errors += "$($missing[0]): $($_.Exception.Message)" }
    }
    $result = Get-ScenarioLibraryLabels
    $result.errors = $errors
    $result.stats.knownCardGroups = $groups.Count
    $cards = ConvertTo-MonitorHashtable $result.cards
    $result.stats.namedCardGroups = @($groups.Keys | Where-Object { $cards.ContainsKey($_) }).Count
    return $result
}

function Get-OfficialResourceRelative([string]$Kind, [string]$CardId) {
    $safeId = Test-SafeKey $CardId 'card id'
    if ($safeId -notmatch '^[0-9]{10}$') { throw 'Invalid card ID' }
    switch ($Kind) {
        'produce-still' { return "images/content/idols/card/$safeId.jpg" }
        'support-still' { return "images/content/support_idols/card/$safeId.jpg" }
        'produce-movie' { return "movies/idols/card/$safeId.mp4" }
        'produce-costume-movie' { return "movies/idols/card_costume/$safeId.mp4" }
        default { throw 'Unsupported official card resource kind' }
    }
}

function Test-MonitorListenerActive([object]$State) {
    try {
        $stamp = $State.lastObservedAt
        $utc = if ($stamp -is [DateTime]) { $stamp.ToUniversalTime() } else { [DateTimeOffset]::Parse([string]$stamp).UtcDateTime }
        $age = ([DateTime]::UtcNow - $utc).TotalMinutes
        return $age -ge 0 -and $age -le 20
    } catch { return $false }
}

function Get-PublicOfficialResourceAttempt([object]$Value) {
    $phase = if ($Value.phase -in @('resolve', 'download', 'import', 'complete')) { [string]$Value.phase } else { '' }
    $result = if ($Value.result -in @('ready', 'retry')) { [string]$Value.result } else { '' }
    $code = if ([string]$Value.errorCode -cmatch '^[a-z-]{0,48}$') { [string]$Value.errorCode } else { '' }
    $reasons = @{
        'html-response' = '官方地址返回 HTML 页面，并非图片或视频'
        'hash-not-ready' = '等待页游进入已登录页面'
        'hash-client-missing' = '页游原生资源索引队列尚未就绪'
        'hash-response-invalid' = '全局资源 hash 索引结构无效'
        'hash-request-failed' = '全局资源 hash 请求失败'
        'hash-timeout' = '全局资源 hash 请求仍在等待，不叠加请求'
        'hash-missing' = '索引尚无本卡 hash，等待页游资源更新'
    }
    $reason = if ($result -eq 'ready') { '已下载并通过本地校验' }
        elseif ($reasons.ContainsKey($code)) { $reasons[$code] }
        elseif ($phase -eq 'resolve') { '资源地址解析尚未就绪' }
        elseif ($phase -eq 'import') { '本地导入或文件校验失败' }
        else { '官方下载未成功，等待重试' }
    $public = @{phase=$phase; result=$result; errorCode=$code; reason=$reason; httpStatus=0}
    foreach ($name in @('attemptedAt', 'nextRetryAt')) {
        try { $public[$name] = [DateTimeOffset]::Parse([string]$Value.$name).ToString('o') }
        catch { $public[$name] = '' }
    }
    try { $status = [int]$Value.httpStatus; if ($status -ge 0 -and $status -le 599) { $public.httpStatus = $status } } catch {}
    return $public
}

function Sync-CompletedCardResource([object]$State, [string]$Kind, [string]$CardId, [string]$Relative, [string]$Source = '') {
    $key = "$Kind/$CardId"; $saved = "assets/$Relative"
    if (-not $State.resourceRequests.ContainsKey($key)) {
        $State.resourceRequests[$key] = @{key=$key; kind=$Kind; cardId=$CardId; path=$Relative; requestedAt=''}
    }
    $request = $State.resourceRequests[$key]
    $request.status = 'ready'; $request.saved = $saved
    if (-not $request.completedAt) { $request.completedAt = [DateTime]::UtcNow.ToString('o') }
    if ($Source) { $request.source = $Source }
    $prefix = if ($Kind -like '*-still') { 'staticCard' } else { 'dynamicCard' }
    $cardType = if ($Kind -eq 'support-still') { 'Support' } else { 'Produce' }
    $resourceKey = "$cardType/$CardId"
    if (-not $State.cardResources.ContainsKey($resourceKey)) {
        $State.cardResources[$resourceKey] = @{key=$resourceKey; cardId=$CardId; cardType=$cardType}
    }
    foreach ($row in @($State.cardResources[$resourceKey]) + @($State.entries.Values)) {
        if ([string]$row.cardId -ne $CardId) { continue }
        $row["${prefix}SyncStatus"] = 'synced'; $row["${prefix}Saved"] = $saved
        $row["${prefix}Status"] = 'available'; $row["${prefix}Path"] = $Relative
        $row["${prefix}Verification"] = 'verified'
        if ($Source) { $row["${prefix}Source"] = $Source }
        if ($Source -eq 'community-mirror') { $row["${prefix}MirrorStatus"] = 'available' }
        $releaseFields = Get-MonitorCardReleaseFields $row
        foreach ($field in $releaseFields.Keys) { $row[$field] = $releaseFields[$field] }
    }
}

function Complete-OfficialResourceRequest([string]$Kind, [string]$CardId, [string]$Source = '') {
    $relative = Get-OfficialResourceRelative $Kind $CardId
    $destination = Resolve-AssetDestination $relative
    if (-not (Test-CardResourceFile $destination ($Kind -like '*movie*'))) { throw 'Card resource has not passed file validation' }
    $state = Read-MonitorState
    Sync-CompletedCardResource $state $Kind $CardId $relative $Source
    Write-MonitorState $state
}

function Sync-MissingCardResource([object]$State, [string]$Kind, [string]$CardId) {
    $prefix = if ($Kind -like '*-still') { 'staticCard' } else { 'dynamicCard' }
    foreach ($row in @($State.cardResources.Values) + @($State.entries.Values)) {
        if ([string]$row.cardId -ne $CardId) { continue }
        $row["${prefix}SyncStatus"] = 'missing'; $row["${prefix}Verification"] = 'unverified'
        $row.Remove("${prefix}Saved")
        if ($row["${prefix}Status"] -eq 'available') { $row["${prefix}Status"] = 'listed' }
        $releaseFields = Get-MonitorCardReleaseFields $row
        foreach ($field in $releaseFields.Keys) { $row[$field] = $releaseFields[$field] }
    }
}

function Request-OfficialCardResource([string]$Kind, [string]$CardId) {
    $relative = Get-OfficialResourceRelative $Kind $CardId
    $destination = Resolve-AssetDestination $relative
    $ready = Test-CardResourceFile $destination ($Kind -like '*movie*')
    $state = Read-MonitorState
    $active = Test-MonitorListenerActive $state
    $key = "$Kind/$CardId"
    $deduplicated = -not $ready -and $state.resourceRequests.ContainsKey($key) -and $state.resourceRequests[$key].status -eq 'pending'
    if ($ready) {
        Sync-CompletedCardResource $state $Kind $CardId $relative
        Write-MonitorState $state
    } elseif (-not $deduplicated) {
        if ($state.resourceRequests.ContainsKey($key) -and $state.resourceRequests[$key].status -eq 'ready') {
            Sync-MissingCardResource $state $Kind $CardId
        }
        $state.resourceRequests[$key] = @{key=$key; kind=$Kind; cardId=$CardId; path=$relative; status='pending'; requestedAt=[DateTime]::UtcNow.ToString('o')}
        Write-MonitorState $state
    }
    return @{status=$(if ($ready) { 'ready' } else { 'pending' }); kind=$Kind; cardId=$CardId; path=$relative;
        saved=$(if ($ready) { "assets/$relative" } else { '' }); listenerActive=$active;
        deduplicated=$deduplicated; requestedAt=[string]$state.resourceRequests[$key].requestedAt}
}

function Get-OfficialCardResourceRequests {
    $state = Read-MonitorState; $items = @(); $requests = @(); $changed = $false; $attempts = @{}
    foreach ($attempt in (Get-OfficialResourceAttempts).items) {
        $attempts["$($attempt.kind)/$($attempt.cardId)"] = Get-PublicOfficialResourceAttempt $attempt
    }
    foreach ($key in @($state.resourceRequests.Keys)) {
        $row = $state.resourceRequests[$key]
        try {
            $relative = Get-OfficialResourceRelative $row.kind $row.cardId
            if ($key -ne "$($row.kind)/$($row.cardId)") { throw 'Invalid request key' }
            $destination = Resolve-AssetDestination $relative
        } catch { $state.resourceRequests.Remove($key); $changed = $true; continue }
        $ready = Test-CardResourceFile $destination ($row.kind -like '*movie*')
        $prefix = if ($row.kind -like '*-still') { 'staticCard' } else { 'dynamicCard' }
        $cardType = if ($row.kind -eq 'support-still') { 'Support' } else { 'Produce' }
        $resource = $state.cardResources["$cardType/$($row.cardId)"]
        if ($ready -and ($row.status -ne 'ready' -or -not $resource -or
            $resource["${prefix}SyncStatus"] -ne 'synced' -or $resource["${prefix}Saved"] -ne "assets/$relative")) {
            Sync-CompletedCardResource $state $row.kind $row.cardId $relative
            $changed = $true
        } elseif (-not $ready -and $row.status -eq 'ready') {
            $row.status = 'pending'; $row.requestedAt = [DateTime]::UtcNow.ToString('o')
            $row.Remove('completedAt'); $row.Remove('saved'); $changed = $true
            Sync-MissingCardResource $state $row.kind $row.cardId
        }
        if (-not $ready) { $items += @{kind=$row.kind; cardId=$row.cardId; path=$relative; requestedAt=[string]$row.requestedAt} }
        $requests += @{kind=$row.kind; cardId=$row.cardId; path=$relative; requestedAt=[string]$row.requestedAt;
            status=$(if ($ready) { 'ready' } else { 'pending' }); saved=$(if ($ready) { "assets/$relative" } else { '' });
            completedAt=$(if ($ready) { [string]$row.completedAt } else { '' });
            lastAttempt=$(if ($attempts.ContainsKey($key)) { $attempts[$key] } else { @{} })}
    }
    if ($changed) { Write-MonitorState $state }
    return @{items=@($items | Sort-Object requestedAt -Descending); count=$items.Count;
        requests=$requests; listenerActive=(Test-MonitorListenerActive $state)}
}

function Save-LocalCachedResource([string]$Relative, [byte[]]$Bytes) {
    $destination = Resolve-AssetDestination $Relative
    $normalized = $destination.Substring([IO.Path]::GetFullPath($AssetRoot).TrimEnd([IO.Path]::DirectorySeparatorChar).Length + 1).Replace('\', '/')
    $cardId = [IO.Path]::GetFileNameWithoutExtension($destination)
    foreach ($kind in @('produce-still', 'support-still', 'produce-movie', 'produce-costume-movie')) {
        if ($cardId -match '^[0-9]{10}$' -and (Get-OfficialResourceRelative $kind $cardId) -eq $normalized) {
            $result = Import-OfficialCardResource $kind $cardId $Bytes ''
            $result.source = 'local-import'
            Complete-OfficialResourceRequest $kind $cardId 'local-import'
            return $result
        }
    }
    Write-AtomicBytes $destination $Bytes
    return @{saved="assets/$normalized"; bytes=$Bytes.Length}
}

function Receive-OfficialCardResource([string]$Kind, [string]$CardId, [byte[]]$Bytes, [string]$ContentType) {
    # The portable service handles requests serially. Match Python's atomic
    # check/write contract without touching a user-selected replacement file.
    $relative = Get-OfficialResourceRelative $Kind $CardId
    $destination = Resolve-AssetDestination $relative
    $state = Read-MonitorState; $request = $state.resourceRequests["$Kind/$CardId"]
    if ($request -and $request.status -eq 'ready' -and $request.source -eq 'local-import' -and
        (Test-CardResourceFile $destination ($Kind -like '*movie*'))) {
        return @{saved="assets/$relative"; bytes=([IO.FileInfo]$destination).Length;
            source='local-import'; kind=$Kind; cardId=$CardId; cached=$true; retainedLocal=$true}
    }
    $result = Import-OfficialCardResource $Kind $CardId $Bytes $ContentType
    Sync-CompletedCardResource $state $Kind $CardId $relative 'official-game-session'
    Write-MonitorState $state
    return $result
}

function Get-OfficialResourceAttempts {
    $file = Join-Path (Split-Path -Parent $MonitorState) 'official-resource-attempts.json'
    $data = Read-JsonDataFile $file
    return @{items=@($data.items | Where-Object { $null -ne $_ } | Select-Object -Last 200)}
}

function Save-OfficialResourceAttempt([object]$Payload) {
    $id = [string]$Payload.cardId; $kind = [string]$Payload.kind
    if ($id -notmatch '^\d{10}$') { throw 'Invalid card ID' }
    $relative = Get-OfficialResourceRelative $kind $id
    if ($Payload.phase -notin @('resolve', 'download', 'import', 'complete') -or $Payload.result -notin @('ready', 'retry')) { throw 'Invalid attempt result' }
    $row = @{cardId=$id; kind=$kind; path=$relative; source='official-cdn-direct';
        receivedAt=[DateTime]::UtcNow.ToString('o'); releaseWindow=($Payload.releaseWindow -eq $true)}
    $code = [string]$Payload.errorCode
    $row.errorCode = if ($code -cmatch '^[a-z-]{0,48}$') { $code } else { '' }
    $row.responseKind = if ($Payload.responseKind -in @('html', 'image', 'video', 'other')) { [string]$Payload.responseKind } else { '' }
    $row.hashPrefixed = ($Payload.hashPrefixed -eq $true)
    foreach ($name in @('scriptVersion', 'attemptedAt', 'phase', 'result', 'reason', 'nextRetryAt', 'assetVersion')) {
        $value = [string]$Payload.$name
        $row[$name] = $value.Substring(0, [Math]::Min(180, $value.Length))
    }
    foreach ($pair in @(@('httpStatus', 599), @('bytes', 134217728), @('elapsedMs', 3600000))) {
        $name = $pair[0]; [long]$value = $Payload.$name
        if ($value -lt 0 -or $value -gt $pair[1]) { throw 'Invalid attempt metric' }
        $row[$name] = $value
    }
    # Whitelist only: no raw URLs, request headers, cookies or error objects.
    $items = @((Get-OfficialResourceAttempts).items) + @($row)
    $file = Join-Path (Split-Path -Parent $MonitorState) 'official-resource-attempts.json'
    Write-AtomicText $file ((@{items=@($items | Select-Object -Last 200)} | ConvertTo-Json -Depth 8) + "`n")
    return @{recorded=$true}
}
