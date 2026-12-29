@echo off
rem Brings an installed SoupJam (the app, or the helper folder this file is in) up to date,
rem without the installer. It downloads from SoupJam's own release page on GitHub, checks the
rem download, and swaps the files. Songs and settings are kept somewhere else and stay.
title Update SoupJam
set "SOUPJAM_SELF=%~f0"
set "SOUPJAM_DIR=%~1"
powershell -NoProfile -Command "$s=[IO.File]::ReadAllText($env:SOUPJAM_SELF); & ([scriptblock]::Create($s.Substring($s.IndexOf('#'+'PS1#'))))"
set "R=%ERRORLEVEL%"
if not defined SOUPJAM_QUIET pause
exit /b %R%
#PS1#
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$from = 'https://github.com/lucidsoup/lucidsoup.github.io/releases/download/soupjam-app/'

function Get-Build($root) {
    try { [int](Get-Content -LiteralPath (Join-Path $root 'version.json') -Raw | ConvertFrom-Json).build } catch { 0 }
}
function Test-Helper($d) { $d -and (Test-Path -LiteralPath (Join-Path $d 'pluginhost\pluginhost.exe')) -and (Test-Path -LiteralPath (Join-Path $d 'soupjam\index.html')) }
function Test-App($d) { $d -and (Test-Path -LiteralPath (Join-Path $d 'SoupJam.exe')) -and (Test-Helper (Join-Path $d 'resources\SoupJam')) }

$stage = $null
try {
    # ---- what is there to update? The installed app, and a helper folder this file lies in.
    $here = Split-Path -Parent $env:SOUPJAM_SELF
    $given = "$env:SOUPJAM_DIR".Trim('"').TrimEnd('\')
    $places = if ($given) { @($given) } else {
        Join-Path $env:LOCALAPPDATA 'Programs\soupjam'
        Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
            Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like 'SoupJam *' -and $_.PSObject.Properties['DisplayIcon'] } |
            ForEach-Object { Split-Path -Parent ($_.DisplayIcon -replace ',\d+$', '') }
        $here
    }
    $targets = @(); $seen = @()
    foreach ($d in $places) {
        if ($seen -contains $d) { continue }
        $seen += $d
        if (Test-App $d) { $targets += [pscustomobject]@{ app = $true; top = $d; root = (Join-Path $d 'resources\SoupJam') } }
        elseif (Test-Helper $d) { $targets += [pscustomobject]@{ app = $false; top = $d; root = $d } }
    }
    if (-not $targets) { throw 'SoupJam was not found on this computer. If it is in another folder, drag that folder onto this file.' }

    # ---- the newest version
    Write-Host 'Looking for the newest SoupJam...'
    $m = (New-Object Net.WebClient).DownloadString($from + 'update-windows.json') | ConvertFrom-Json
    $build = [int]$m.build; $size = [long]$m.size; $sha = [string]$m.sha256
    if ($build -lt 1 -or $m.file -cne "SoupJam-update-windows-$build.gz" -or $size -lt 1 -or $size -gt 150MB -or $sha -cnotmatch '^[a-f0-9]{64}$') { throw 'The list of updates could not be read.' }

    # An app that updated itself keeps the newer version in its settings folder.
    $own = 0
    try { $own = [int](Get-Content -LiteralPath (Join-Path $env:APPDATA 'SoupJam\updates\state.json') -Raw | ConvertFrom-Json).build } catch { }
    $todo = @($targets | Where-Object { $b = Get-Build $_.root; if ($_.app -and -not $given -and $own -gt $b) { $b = $own }; $b -lt $build })
    if (-not $todo) { Write-Host "You already have the newest version (build $build)." -ForegroundColor Green; exit 0 }

    # ---- get it and check it
    Write-Host ('Getting build {0} ({1:N1} MB)...' -f $build, ($size / 1MB))
    $data = (New-Object Net.WebClient).DownloadData($from + $m.file)
    $hash = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($data) | ForEach-Object { $_.ToString('x2') })
    if ($data.Length -ne $size -or $hash -cne $sha) { throw 'The download is damaged. Nothing was changed. Try again.' }
    $gz = New-Object IO.Compression.GZipStream((New-Object IO.MemoryStream(, $data)), [IO.Compression.CompressionMode]::Decompress)
    $open = New-Object IO.MemoryStream
    $gz.CopyTo($open)
    $raw = $open.ToArray()

    foreach ($t in $todo) {
        $what = if ($t.app) { 'the SoupJam app' } else { 'the SoupJam helper' }
        # ---- unpack beside the old files. Layout: 4 bytes length, a list of files as JSON, the files.
        $stage = $t.root + '.new'
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
        $n = [BitConverter]::ToInt32($raw, 0); $at = 4 + $n
        $list = [Text.Encoding]::UTF8.GetString($raw, 4, $n) | ConvertFrom-Json
        foreach ($f in $list) {
            $parts = ([string]$f.path).Split('/'); $len = [int]$f.size
            if (@($parts | Where-Object { $_ -in '', '.', '..' -or $_ -match '[\\:\x00]' }).Count -or $len -lt 0 -or $at + $len -gt $raw.Length) { throw 'The download is damaged. Nothing was changed.' }
            $out = Join-Path $stage ($parts -join '\')
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $out))
            $fs = [IO.File]::Create($out)
            try { $fs.Write($raw, $at, $len) } finally { $fs.Dispose() }
            $at += $len
        }
        if ($at -ne $raw.Length -or (Get-Build $stage) -ne $build -or -not (Test-Helper $stage)) { throw 'The download is damaged. Nothing was changed.' }

        if ($t.app) {
            # The very first apps cannot update themselves: the page there asks for this script.
            $asar = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes((Join-Path $t.top 'resources\app.asar')))
            $loader = if ($asar -match 'const LOADER = (\d+)') { [int]$Matches[1] } else { 0 }
            if ($loader -and $loader -lt [int]$m.loader) { throw 'This update needs the new installer. Get it at https://www.lucidsoup.com/soupjam/' }
            if (-not $loader) { [IO.File]::WriteAllText((Join-Path $stage 'version.json'), "{`"build`":$build,`"script`":true}") }
        }

        # ---- it must not run while its files change
        $running = { @(Get-Process -Name SoupJam, pluginhost -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($t.top + '\', 'OrdinalIgnoreCase') }).Count }
        if (& $running) {
            Write-Host "Please close $what now. The update goes on by itself." -ForegroundColor Yellow
            $until = (Get-Date).AddMinutes(10)
            while (& $running) { if ((Get-Date) -gt $until) { throw 'SoupJam is still open. Close it and try again.' }; Start-Sleep -Milliseconds 500 }
            Start-Sleep -Seconds 1
        }

        # ---- swap
        if ($t.app) {
            $old = $t.root + '.old'
            if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
            Move-Item -LiteralPath $t.root -Destination $old
            try { Move-Item -LiteralPath $stage -Destination $t.root }
            catch { if (Test-Path -LiteralPath $t.root) { Remove-Item -LiteralPath $t.root -Recurse -Force }; Move-Item -LiteralPath $old -Destination $t.root; throw }
            Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
        } else {
            # Other things may lie in this folder: only SoupJam's own files are written over.
            Get-ChildItem -LiteralPath $stage | Where-Object { $_.Name -notin 'app', 'version.json' } | Copy-Item -Destination $t.root -Recurse -Force
            Copy-Item -LiteralPath (Join-Path $stage 'version.json') -Destination $t.root -Force     # last: now it counts as updated
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
        $stage = $null
        Write-Host "Done: $what is now build $build." -ForegroundColor Green
    }
    Write-Host 'Start SoupJam as always. Your songs and settings are still there.'
    exit 0
} catch {
    if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    Write-Host ''
    Write-Host ('It did not work: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
