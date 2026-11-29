<#
.SYNOPSIS
    Makes an OS X El Capitan installer USB stick on Windows, for Macs that
    start from it natively (Mac mini 2009 A1283 and similar).

.DESCRIPTION
    1. Download InstallMacOSX.dmg (OS X El Capitan) from Apple's support page
       "How to download macOS".
    2. Install 7-Zip from https://www.7-zip.org
    3. Double-click Make-ElCapitanUSB.cmd (or run this script).

    The stick gets two partitions:
      1  "OS X Base System"  Mac (HFS+) partition, copied byte for byte from
                             Apple's image. The Mac starts from it.
      2  ELCAPPKG            exFAT, holds Apple's install packages.

    Only the USB stick you choose is erased. Nothing is sent anywhere.

    https://www.lucidsoup.com/usb/
#>
[CmdletBinding()]
param(
    [string]$Dmg,
    [int]$Disk = -1
)

$ErrorActionPreference = 'Stop'

trap {
    Write-Host ''
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "(line $($_.InvocationInfo.ScriptLineNumber))" -ForegroundColor DarkGray
    Write-Host ''
    Read-Host 'Press Enter to close' | Out-Null
    exit 1
}

function Say([string]$m) { Write-Host ">> $m" -ForegroundColor Cyan }
function Die([string]$m) {
    Write-Host ''
    Write-Host "ERROR: $m" -ForegroundColor Red
    Write-Host ''
    Read-Host 'Press Enter to close' | Out-Null
    exit 1
}

# ---- administrator rights (needed to write a disk) ----
$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
    if ($Dmg) { $argList += @('-Dmg', "`"$Dmg`"") }
    Start-Process powershell -Verb RunAs -ArgumentList $argList
    exit
}

Write-Host ''
Write-Host '  EL CAPITAN USB MAKER' -ForegroundColor Magenta
Write-Host '  for Macs that run up to OS X 10.11 (Mac mini 2009 and others)' -ForegroundColor DarkGray
Write-Host ''

# ---- tools ----
$sevenZip = @("$env:ProgramFiles\7-Zip\7z.exe", "${env:ProgramFiles(x86)}\7-Zip\7z.exe") |
    Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $sevenZip) { Die '7-Zip is not installed. Install it from https://www.7-zip.org and run this again.' }

# ---- the Apple download ----
if (-not $Dmg) {
    Add-Type -AssemblyName System.Windows.Forms
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Title = 'Select InstallMacOSX.dmg (OS X El Capitan, from Apple)'
    $dlg.Filter = 'Apple disk image (*.dmg)|*.dmg'
    $dlg.InitialDirectory = Join-Path $env:USERPROFILE 'Downloads'
    if ($dlg.ShowDialog() -ne 'OK') { Die 'No file selected.' }
    $Dmg = $dlg.FileName
}
if (-not (Test-Path $Dmg)) { Die "No file at $Dmg" }
$dmgItem = Get-Item $Dmg
# The full El Capitan download is about 6.2 billion bytes: Windows shows that as 5.77 GB.
$sizeText = "{0:N2} GB as Windows shows it ({1:N0} bytes)" -f ($dmgItem.Length / 1GB), $dmgItem.Length
if ($dmgItem.Length -lt 4GB) { Die "$($dmgItem.Name) is $sizeText. The full El Capitan download is about 5.77 GB in Windows. The download is not complete: download it again from Apple." }
Say "Apple file: $($dmgItem.Name), $sizeText."

$work = Join-Path $dmgItem.DirectoryName 'elcap-work'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$free = (New-Object System.IO.DriveInfo ([System.IO.Path]::GetPathRoot($work))).AvailableFreeSpace
if ($free -lt 15GB) { Die ("Need 15 GB free on drive {0} for unpacking. It has {1:N0} GB." -f [System.IO.Path]::GetPathRoot($work), ($free / 1GB)) }

# ---- the USB stick ----
$usb = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' -and -not $_.IsBoot -and -not $_.IsSystem })
if ($usb.Count -eq 0) { Die 'No USB stick found. Plug one in (8 GB or more) and run this again.' }
Write-Host '  USB disks:' -ForegroundColor Gray
foreach ($d in $usb) {
    Write-Host ("    {0}   {1,6:N1} GB   {2}" -f $d.Number, ($d.Size / 1GB), $d.FriendlyName) -ForegroundColor White
}
Write-Host ''
if ($Disk -lt 0) {
    if ($usb.Count -eq 1) { $Disk = $usb[0].Number }
    else { $Disk = [int](Read-Host '  Number of the stick to use') }
}
$target = $usb | Where-Object { $_.Number -eq $Disk } | Select-Object -First 1
if (-not $target) { Die "Disk $Disk is not one of the USB disks listed. Refusing." }
if ($target.Size -lt 7.5GB) { Die 'That stick is too small. Use 8 GB or more (16 GB is safer).' }

Write-Host ("  This ERASES everything on disk {0}: {1}, {2:N1} GB." -f $target.Number, $target.FriendlyName, ($target.Size / 1GB)) -ForegroundColor Yellow
$answer = Read-Host "  Type ERASE $Disk to continue"
if ($answer -ne "ERASE $Disk") { Die 'Stopped. Nothing was changed.' }

function Expand-7z([string]$archive, [string]$dest, [string]$type) {
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    $a = @('x', '-y', '-bso0', '-bsp0', "-o$dest")
    if ($type) { $a += "-t$type" }
    $a += $archive
    & $sevenZip @a 2>$null | Out-Null
}
function Find-One([string]$root, [string]$name) {
    Get-ChildItem -LiteralPath $root -Recurse -Force -Filter $name -ErrorAction SilentlyContinue | Select-Object -First 1
}
function Expand-Hfs([string]$dir) {
    Get-ChildItem -LiteralPath $dir -Force -Filter '*.hfs' -ErrorAction SilentlyContinue |
        ForEach-Object { Expand-7z $_.FullName $dir '' }
}

# ---- 1. InstallMacOSX.dmg -> InstallMacOSX.pkg ----
Say 'Unpacking Apple''s disk image (1 of 4). This takes a few minutes.'
$a = Join-Path $work 'a'; Remove-Item -Recurse -Force $a -ErrorAction SilentlyContinue
Expand-7z $dmgItem.FullName $a ''
$pkg = Find-One $a 'InstallMacOSX.pkg'
if (-not $pkg) { Expand-Hfs $a; $pkg = Find-One $a 'InstallMacOSX.pkg' }
if (-not $pkg) { Die 'InstallMacOSX.pkg was not found. Is this the El Capitan download from Apple?' }

# ---- 2. InstallMacOSX.pkg -> InstallESD.dmg ----
Say 'Unpacking the installer package (2 of 4).'
if ($pkg.PSIsContainer) {
    $esd = Find-One $pkg.FullName 'InstallESD.dmg'
} else {
    $b = Join-Path $work 'b'; Remove-Item -Recurse -Force $b -ErrorAction SilentlyContinue
    Expand-7z $pkg.FullName $b ''
    $esd = Find-One $b 'InstallESD.dmg'
}
if (-not $esd) { Die 'InstallESD.dmg was not found inside the package.' }
$esdPath = Join-Path $work 'InstallESD.dmg'
Move-Item -Force $esd.FullName $esdPath
Remove-Item -Recurse -Force $a, (Join-Path $work 'b') -ErrorAction SilentlyContinue

# ---- 3. InstallESD.dmg -> BaseSystem.dmg + Packages ----
Say 'Unpacking the install image (3 of 4).'
$c = Join-Path $work 'c'; Remove-Item -Recurse -Force $c -ErrorAction SilentlyContinue
Expand-7z $esdPath $c ''
$base = Find-One $c 'BaseSystem.dmg'
if (-not $base) { Expand-Hfs $c; $base = Find-One $c 'BaseSystem.dmg' }
if (-not $base) { Die 'BaseSystem.dmg was not found in InstallESD.dmg.' }
$osinstall = Find-One $c 'OSInstall.mpkg'
if (-not $osinstall) { Die 'The install packages (OSInstall.mpkg) were not found in InstallESD.dmg.' }
$packages = $osinstall.Directory.FullName
Remove-Item -Force $esdPath

# ---- 4. BaseSystem.dmg -> raw Mac volume ----
Say 'Getting the bootable Mac volume (4 of 4).'
$dd = Join-Path $work 'd'; Remove-Item -Recurse -Force $dd -ErrorAction SilentlyContinue
Expand-7z $base.FullName $dd 'dmg'
$hfs = Get-ChildItem -LiteralPath $dd -Recurse -Force -File | Sort-Object Length -Descending | Select-Object -First 1
if (-not $hfs) { Die 'No volume image came out of BaseSystem.dmg.' }
$fs = [System.IO.File]::OpenRead($hfs.FullName)
try {
    $null = $fs.Seek(1024, 'Begin')
    $sigBytes = New-Object byte[] 2
    $null = $fs.Read($sigBytes, 0, 2)
    $sig = [System.Text.Encoding]::ASCII.GetString($sigBytes)
} finally { $fs.Close() }
if ($sig -ne 'H+' -and $sig -ne 'HX') { Die "The volume image is not a Mac (HFS+) volume (found '$sig')." }
Say ("Bootable volume: {0:N0} MB" -f ($hfs.Length / 1MB))

# ---- raw writer ----
if (-not ('LucidSoup.ElCap.RawDisk' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Raw disk writer for Make-ElCapitanUSB.ps1. C# 5 (Windows PowerShell 5.1).
namespace LucidSoup.ElCap
{
    public static class RawDisk
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

        const uint GENERIC_READ = 0x80000000;
        const uint GENERIC_WRITE = 0x40000000;
        const uint FILE_SHARE_READ_WRITE = 3;
        const uint OPEN_EXISTING = 3;
        const uint FILE_FLAG_WRITE_THROUGH = 0x80000000;
        const int Sector = 4096;

        static FileStream Open(int disk, bool write)
        {
            SafeFileHandle h = CreateFile(@"\\.\PhysicalDrive" + disk,
                write ? (GENERIC_READ | GENERIC_WRITE) : GENERIC_READ,
                FILE_SHARE_READ_WRITE, IntPtr.Zero, OPEN_EXISTING,
                write ? FILE_FLAG_WRITE_THROUGH : 0, IntPtr.Zero);
            if (h.IsInvalid)
                throw new IOException("Cannot open disk " + disk + " (Windows error " + Marshal.GetLastWin32Error() + ").");
            return new FileStream(h, write ? FileAccess.ReadWrite : FileAccess.Read, Sector, false);
        }

        /// Copies an image file to the disk at a byte offset (sector aligned).
        public static void WriteImage(int disk, long offset, string image)
        {
            if (offset % Sector != 0) throw new ArgumentException("Partition offset is not aligned.");
            const int chunk = 4 * 1024 * 1024;
            byte[] buf = new byte[chunk];
            using (FileStream src = File.OpenRead(image))
            using (FileStream dst = Open(disk, true))
            {
                dst.Seek(offset, SeekOrigin.Begin);
                long total = src.Length, done = 0, next = 0;
                while (true)
                {
                    int n = 0;
                    while (n < chunk)
                    {
                        int r = src.Read(buf, n, chunk - n);
                        if (r <= 0) break;
                        n += r;
                    }
                    if (n == 0) break;
                    int len = n;
                    if (len % Sector != 0)
                    {
                        int pad = Sector - len % Sector;
                        Array.Clear(buf, len, pad);
                        len += pad;
                    }
                    dst.Write(buf, 0, len);
                    done += n;
                    if (done >= next)
                    {
                        Console.Write("\r   " + (done * 100 / total) + " %   ");
                        next += 64L * 1024 * 1024;
                    }
                    if (n < chunk) break;
                }
                dst.Flush();
                Console.WriteLine("\r   100 %   ");
            }
        }

        /// Reads the volume signature: "H+" or "HX" for HFS+.
        public static string Signature(int disk, long offset)
        {
            byte[] b = new byte[Sector];
            using (FileStream s = Open(disk, false))
            {
                s.Seek(offset, SeekOrigin.Begin);
                int got = 0;
                while (got < Sector)
                {
                    int r = s.Read(b, got, Sector - got);
                    if (r <= 0) break;
                    got += r;
                }
            }
            return System.Text.Encoding.ASCII.GetString(b, 1024, 2);
        }
    }
}
'@ -Language CSharp
}

# ---- partition and write the stick ----
Say "Erasing disk $Disk and creating the partitions."
Clear-Disk -Number $Disk -RemoveData -RemoveOEM -Confirm:$false
if ((Get-Disk -Number $Disk).PartitionStyle -eq 'RAW') { Initialize-Disk -Number $Disk -PartitionStyle GPT }
else { Set-Disk -Number $Disk -PartitionStyle GPT }

$hfsType = '{48465300-0000-11aa-aa11-00306543ecac}'
$p1Size = [long]([math]::Ceiling(($hfs.Length + 64MB) / 1MB)) * 1MB
try {
    $p1 = New-Partition -DiskNumber $Disk -Size $p1Size -GptType $hfsType
} catch {
    $p1 = New-Partition -DiskNumber $Disk -Size $p1Size
    "select disk $Disk`r`nselect partition $($p1.PartitionNumber)`r`nset id=48465300-0000-11aa-aa11-00306543ecac override`r`nexit" |
        Out-File -Encoding ascii (Join-Path $work 'diskpart.txt')
    diskpart /s (Join-Path $work 'diskpart.txt') | Out-Null
    $p1 = Get-Partition -DiskNumber $Disk -PartitionNumber $p1.PartitionNumber
}
$p1 | Get-Partition | Where-Object { $_.DriveLetter } | ForEach-Object {
    Remove-PartitionAccessPath -DiskNumber $Disk -PartitionNumber $_.PartitionNumber -AccessPath "$($_.DriveLetter):\" -ErrorAction SilentlyContinue
}

Say 'Writing the bootable Mac volume.'
[LucidSoup.ElCap.RawDisk]::WriteImage($Disk, $p1.Offset, $hfs.FullName)
$check = [LucidSoup.ElCap.RawDisk]::Signature($Disk, $p1.Offset)
if ($check -ne 'H+' -and $check -ne 'HX') { Die "The write did not stick (read back '$check'). Try another USB port or stick." }

Say 'Creating the package partition.'
$p2 = New-Partition -DiskNumber $Disk -UseMaximumSize -AssignDriveLetter
Format-Volume -Partition $p2 -FileSystem exFAT -NewFileSystemLabel 'ELCAPPKG' -Confirm:$false | Out-Null
$p2 = Get-Partition -DiskNumber $Disk -PartitionNumber $p2.PartitionNumber
if (-not $p2.DriveLetter) { Die 'The package partition got no drive letter.' }
$dest = "$($p2.DriveLetter):\Packages"

Say 'Copying the install packages (5 to 15 minutes).'
robocopy $packages $dest /E /NFL /NDL /NJH /NJS /NP | Out-Null
if (-not (Test-Path (Join-Path $dest 'OSInstall.mpkg'))) { Die 'Copy failed: OSInstall.mpkg is missing on the stick.' }

Remove-Item -Recurse -Force $c, $dd -ErrorAction SilentlyContinue

Write-Host ''
Write-Host '  Done. The stick is ready.' -ForegroundColor Green
Write-Host '  If Windows asks to format a disk, select Cancel: that is the Mac partition.' -ForegroundColor Yellow
Write-Host ''
Write-Host '  On the Mac:' -ForegroundColor Magenta
Write-Host '   1. Plug in the stick. Power on and hold Alt (Option).'
Write-Host '   2. Select "OS X Base System".'
Write-Host '   3. Disk Utility > select the internal drive > Erase:'
Write-Host '        Name: Macintosh HD   Format: OS X Extended (Journaled)   Scheme: GUID Partition Map'
Write-Host '      Quit Disk Utility.'
Write-Host '   4. Utilities menu > Terminal, and type:'
Write-Host '        installer -pkg /Volumes/ELCAPPKG/Packages/OSInstall.mpkg -target "/Volumes/Macintosh HD"' -ForegroundColor White
Write-Host '      It takes 20 to 40 minutes. When it says "The install was successful", type: reboot'
Write-Host ''
Read-Host 'Press Enter to close' | Out-Null
