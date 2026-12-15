<#
.SYNOPSIS
    Connects to https://lucidsoup.github.io/soupcontrol/latest.json and installs or updates SoupControl on Windows.
.EXAMPLE
    irm https://lucidsoup.github.io/soupcontrol/update.ps1 | iex
.EXAMPLE
    .\update.ps1 -TargetPath "C:\Users\Me\Desktop\SoupControl.exe" -Force
#>
param(
    [string]$TargetPath = "",
    [switch]$Force,
    [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ManifestUrl = "https://lucidsoup.github.io/soupcontrol/latest.json?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"

function Test-AllowedDownloadUrl([string]$Url) {
    $uri = $null
    if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$uri)) { return $false }
    if ($uri.Scheme -ne "https") { return $false }
    $h = $uri.Host.ToLowerInvariant()
    return ($h -eq "lucidsoup.github.io" -or
            $h -eq "www.lucidsoup.com" -or
            $h -eq "lucidsoup.com" -or
            $h -eq "github.com" -or
            $h.EndsWith(".githubusercontent.com"))
}

function Find-InstalledSoupControl {
    $proc = Get-Process -Name "SoupControl" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($proc) {
        try {
            if ($proc.Path -and (Test-Path $proc.Path)) { return $proc.Path }
        } catch {}
    }

    try {
        $runVal = (Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "SoupControl" -ErrorAction SilentlyContinue).SoupControl
        if ($runVal) {
            $clean = $runVal.Trim('"')
            if (Test-Path $clean) { return $clean }
        }
    } catch {}

    $candidates = @(
        (Join-Path $env:ProgramFiles "SoupControl\SoupControl.exe"),
        (Join-Path $env:LOCALAPPDATA "SoupControl\SoupControl.exe"),
        (Join-Path ([Environment]::GetFolderPath("Desktop")) "SoupControl.exe"),
        (Join-Path $env:USERPROFILE "Downloads\SoupControl.exe")
    )
    foreach ($c in $candidates) {
        if (Test-Path $c) { return $c }
    }
    return (Join-Path $env:LOCALAPPDATA "SoupControl\SoupControl.exe")
}

function Test-DirectoryWritable([string]$Dir) {
    try {
        if (-not (Test-Path $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }
        $probe = Join-Path $Dir (".sc-write-" + [Guid]::NewGuid().ToString("N"))
        [IO.File]::WriteAllBytes($probe, @())
        Remove-Item $probe -Force
        return $true
    } catch {
        return $false
    }
}

Write-Host "Checking lucidsoup.github.io for the latest SoupControl..." -ForegroundColor Cyan
$manifest = Invoke-RestMethod -Uri $ManifestUrl -Headers @{ "Cache-Control" = "no-cache"; "User-Agent" = "SoupControl-PSUpdater/1.0" }

if (-not $manifest.version -or -not $manifest.downloadUrl) {
    throw "Invalid update manifest from lucidsoup.github.io."
}
if (-not (Test-AllowedDownloadUrl $manifest.downloadUrl)) {
    throw "Refusing untrusted download URL: $($manifest.downloadUrl)"
}

if ([string]::IsNullOrWhiteSpace($TargetPath)) {
    $TargetPath = Find-InstalledSoupControl
}
$TargetPath = [IO.Path]::GetFullPath($TargetPath)
$TargetDir  = Split-Path -Parent $TargetPath
$SignInExe  = Join-Path $env:ProgramFiles "SoupControl\SoupControl.exe"

$remoteVer = [Version](($manifest.version -replace '^[vV]', '').Split('+')[0].Split('-')[0])
$localVer  = $null
if (Test-Path $TargetPath) {
    try {
        $vi = (Get-Item $TargetPath).VersionInfo
        $raw = if ($vi.ProductVersion) { $vi.ProductVersion } else { $vi.FileVersion }
        if ($raw) {
            $localVer = [Version](($raw -replace '^[vV]', '').Split('+')[0].Split('-')[0])
        }
    } catch {}
}

Write-Host "Target: $TargetPath"
if ($localVer) {
    Write-Host "Installed: v$localVer   Latest: v$remoteVer"
    if (-not $Force -and $localVer -ge $remoteVer) {
        Write-Host "SoupControl is already up to date (v$localVer)." -ForegroundColor Green
        return
    }
} else {
    Write-Host "Installing SoupControl v$remoteVer..."
}

$tempExe = Join-Path $env:TEMP ("SoupControl-update-" + $manifest.version + "-" + [Guid]::NewGuid().ToString("N") + ".exe")
try {
    Write-Host "Downloading $($manifest.downloadUrl)..." -ForegroundColor Cyan
    $ProgressPreference = 'Continue'
    Invoke-WebRequest -Uri $manifest.downloadUrl -OutFile $tempExe -UseBasicParsing -Headers @{ "User-Agent" = "SoupControl-PSUpdater/1.0" }

    if ($manifest.sha256) {
        Write-Host "Verifying SHA-256 checksum..." -ForegroundColor Cyan
        $actual = (Get-FileHash -Path $tempExe -Algorithm SHA256).Hash
        if ($actual -ine $manifest.sha256.Trim()) {
            throw "SHA-256 mismatch! Expected $($manifest.sha256), got $actual."
        }
        Write-Host "Checksum verified." -ForegroundColor Green
    }

    $running = Get-Process -Name "SoupControl" -ErrorAction SilentlyContinue
    if ($running) {
        Write-Host "Closing running SoupControl..."
        $running | ForEach-Object { try { $_.CloseMainWindow() | Out-Null } catch {} }
        $running | Wait-Process -Timeout 8 -ErrorAction SilentlyContinue
        $still = Get-Process -Name "SoupControl" -ErrorAction SilentlyContinue
        if ($still) { $still | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 400 }
    }

    $needsAlsoSignIn = (Test-Path $SignInExe) -and ($SignInExe -ine $TargetPath)
    $writable = Test-DirectoryWritable $TargetDir

    if ((-not $writable) -or $needsAlsoSignIn) {
        Write-Host "Requesting administrator approval to update Program Files..." -ForegroundColor Yellow
        $argList = @("--apply-update", "0", "`"$TargetPath`"")
        if ($needsAlsoSignIn) {
            $argList += @("--also-update", "`"$SignInExe`"")
        }
        Start-Process -FilePath $tempExe -ArgumentList $argList -Verb RunAs -Wait
        Write-Host "SoupControl updated to v$remoteVer." -ForegroundColor Green
        return
    }

    $staging = "$TargetPath.updating"
    Copy-Item -Path $tempExe -Destination $staging -Force
    Move-Item -Path $staging -Destination $TargetPath -Force
    Remove-Item -Path $tempExe -Force -ErrorAction SilentlyContinue

    Write-Host "SoupControl updated to v$remoteVer at $TargetPath" -ForegroundColor Green
    if (-not $NoLaunch) {
        Write-Host "Launching SoupControl..."
        Start-Process -FilePath $TargetPath -WorkingDirectory $TargetDir
    }
} catch {
    if (Test-Path $tempExe) { Remove-Item $tempExe -Force -ErrorAction SilentlyContinue }
    throw
}
