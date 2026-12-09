function Invoke-Orca([string[]]$ArgumentList, [switch]$AllowFailure) {
    # Preserve the nested command quotes used by `bot tools add` in PowerShell 5.1.
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo.FileName = $OrcaPath
    $process.StartInfo.Arguments = ((@('--environment', 'local') + $ArgumentList + '--json') | ForEach-Object {
        '"' + [regex]::Replace([regex]::Replace($_, '(\\*)"', '$1$1\"'), '(\\+)$', '$1$1') + '"'
    }) -join ' '
    $process.StartInfo.UseShellExecute = $false
    $process.StartInfo.CreateNoWindow = $true
    $process.StartInfo.RedirectStandardOutput = $true
    $process.StartInfo.StandardOutputEncoding = [Text.Encoding]::UTF8
    try {
        [void]$process.Start()
        $output = $process.StandardOutput.ReadToEnd()
        $process.WaitForExit()
        try { $reply = ConvertFrom-Json -InputObject $output } catch { throw "Orca 返回无法解析的结果：$($ArgumentList[0..1] -join ' ')" }
        if (!$reply.ok -and !$AllowFailure) { throw "Orca：$($reply.error.message)" }
        return $reply
    } finally { $process.Dispose() }
}

function Connect-Dispatcher([string]$Root, [string]$BotName, [string]$OrcaPath, [string]$Node) {
    $bots = (Invoke-Orca @('bot', 'list')).result.bots
    $found = @($bots | Where-Object { $_.name -eq $BotName -or $_.id -eq $BotName })
    if ($found.Count -gt 1) { throw '找到了同名 Bot。请用 -BotName 指定唯一的 Bot ID。' }
    if (!$found.Count) { return }
    $bot = $found[0]
    $botDir = Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.orca\bots') -Directory | Where-Object {
        $metadata = Join-Path $_.FullName 'bot.json'
        (Test-Path -LiteralPath $metadata) -and
            ((Get-Content -LiteralPath $metadata -Raw -Encoding UTF8 | ConvertFrom-Json).id -eq $bot.id)
    } | Select-Object -First 1
    if (!$botDir) { throw 'Orca 识别到这个 Bot，但本机配置目录尚未准备好。' }

    $name = 'super-agent-local-queue'
    $target = Join-Path $Root 'queue-target.txt'
    $bridge = Join-Path $Root 'orca-super-agent\queue-mcp.mjs'
    $tools = (Invoke-Orca @('bot','tools','--bot',$bot.id)).result.own
    $matching = @($tools | Where-Object name -in $name,'super-agent-queue','super-agent-dag')
    $botTools = Join-Path $botDir.FullName '.orca\bot-tools.json'
    if ($matching.Count) {
        $servers = (Get-Content -LiteralPath $botTools -Raw -Encoding UTF8 | ConvertFrom-Json).servers
        foreach ($tool in $matching) {
            $server = @($servers | Where-Object name -eq $tool.name)
            if ($server.Count -ne 1 -or @($server[0].args).Count -ne 2 -or $server[0].args[0] -ne $bridge -or $server[0].args[1] -ne $target) {
                throw '这个 Bot 已绑定其他队列。请通过 -BotName 指定专用 Bot。'
            }
        }
    } else {
        $command = '"{0}" "{1}" "{2}"' -f $Node,$bridge,$target
        Invoke-Orca @('bot','tools','add',$command,'--name',$name,'--bot',$bot.id) | Out-Null
        $server = @((Get-Content -LiteralPath $botTools -Raw -Encoding UTF8 | ConvertFrom-Json).servers | Where-Object name -eq $name)
        if ($server.Count -ne 1 -or $server[0].command -ne $Node -or @($server[0].args).Count -ne 2 -or
            $server[0].args[0] -ne $bridge -or $server[0].args[1] -ne $target) { throw 'Orca 保存的调度者工具与此安装不符。' }
    }

    $soul = Join-Path $botDir.FullName 'SOUL.md'
    $marker = '<!-- orca-super-agent-installer -->'
    $end = '<!-- /orca-super-agent-installer -->'
    $body = if (Test-Path -LiteralPath $soul) { Get-Content -LiteralPath $soul -Raw -Encoding UTF8 } else { '' }
    $prompt = Get-Content -LiteralPath (Join-Path $Root 'dispatcher.md') -Raw -Encoding UTF8
    if ($matching.Count -and $name -notin $matching.name) { $prompt = $prompt.Replace($name, [string]$matching[0].name) }
    $tail = [regex]::Match([string]$body, '(?s)\A' + [regex]::Escape($marker) + '\r?\n.*?' + [regex]::Escape($end))
    if (!$tail.Success) {
        $legacyEnd = '- 需要建仓时，仅在用户明确要求涉及 GitHub 仓库的工作中设置 requiresGitHub。遵循本机配置和用户授权。'
        $tail = [regex]::Match([string]$body, '(?s)\A' + [regex]::Escape($marker) + '\r?\n你是本机 Super-agent 的调度者。.*?' + [regex]::Escape($legacyEnd))
    }
    $rest = if ($tail.Success) { $body.Substring($tail.Length).TrimStart("`r", "`n") } else { [string]$body }
    $updated = "$marker`n$($prompt.TrimEnd())`n$end`n`n$rest"
    if ($updated -cne $body) { [IO.File]::WriteAllText($soul, $updated, [Text.UTF8Encoding]::new($false)) }
    return $bot
}
