#!/bin/bash
# make-elcapitan-usb.sh: builds an OS X El Capitan installer stick on Linux,
# for Macs that start from it natively (Mac mini 2009 A1283 and similar).
#
#   https://www.lucidsoup.com/usb/
#
# Use:
#   1. Download InstallMacOSX.dmg (OS X El Capitan) from Apple's page
#      "How to download macOS" (support.apple.com).
#   2. Install the tools:  sudo pacman -S --needed 7zip gptfdisk exfatprogs
#   3. Run:                sudo bash make-elcapitan-usb.sh ~/Downloads/InstallMacOSX.dmg /dev/sdX
#
# The stick gets two partitions:
#   1  "OS X Base System"  HFS+, copied byte for byte from Apple's image. The Mac
#                          starts from this one (hold Alt/Option at power-on).
#   2  ELCAPPKG            exFAT, holds Apple's install packages.
#
# Everything on the stick is erased. Nothing else is changed. Nothing is sent
# anywhere; the only input is the Apple file you downloaded.

set -euo pipefail

die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo ">> $*"; }

[ "$(id -u)" = 0 ] || die "Run with sudo: sudo bash $0 <InstallMacOSX.dmg> /dev/sdX"
[ $# -eq 2 ] || die "Use: sudo bash $0 <InstallMacOSX.dmg> /dev/sdX"

DMG="$(readlink -f "$1")"
DEV="$2"

for t in 7z sgdisk mkfs.exfat lsblk partprobe dd; do
    command -v "$t" >/dev/null || die "Missing '$t'. Install: sudo pacman -S --needed 7zip gptfdisk exfatprogs"
done

# ---- check the input file ----
[ -f "$DMG" ] || die "No file at $DMG"
dmg_size=$(stat -c %s "$DMG")
[ "$dmg_size" -gt 4000000000 ] || die "$DMG is $dmg_size bytes. The full El Capitan download is about 6.2 billion bytes (5.77 GiB). The download is not complete: download it again from Apple."

# ---- check the stick: must be a whole USB disk, not the system disk ----
[ -b "$DEV" ] || die "$DEV is not a disk."
[ "$(lsblk -dno TYPE "$DEV")" = disk ] || die "$DEV is a partition. Give the whole disk, for example /dev/sdb, not /dev/sdb1."
tran="$(lsblk -dno TRAN "$DEV" | tr -d ' ')"
[ "$tran" = usb ] || die "$DEV is not a USB disk (it is '$tran'). Refusing, to protect your internal drive."
root_disk="$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" 2>/dev/null | head -1)"
[ "/dev/$root_disk" != "$DEV" ] || die "$DEV holds the running system. Refusing."
size=$(lsblk -bdno SIZE "$DEV")
[ "$size" -ge 7500000000 ] || die "$DEV is too small. Use a stick of 8 GB or more (16 GB is safer)."

# ---- work space ----
WORK="${WORK:-$(dirname "$DMG")/elcap-work}"
mkdir -p "$WORK"
free=$(df -B1 --output=avail "$WORK" | tail -1)
[ "$free" -gt 15000000000 ] || die "Need 15 GB free next to the download for unpacking ($WORK has $((free / 1000000000)) GB)."
trap 'umount "$WORK/mnt" 2>/dev/null || true' EXIT

echo ""
lsblk -o NAME,SIZE,TRAN,MODEL "$DEV"
echo ""
echo "This ERASES everything on $DEV ($(( size / 1000000000 )) GB, $(lsblk -dno MODEL "$DEV" | sed 's/ *$//'))."
name="$(basename "$DEV")"
read -r -p "Type ERASE $name to continue: " answer
[ "$answer" = "ERASE $name" ] || die "Stopped. Nothing was changed."

# Finds a file by name under a folder (first match).
find_one() { find "$1" -iname "$2" -print -quit 2>/dev/null; }

# ---- 1. InstallMacOSX.dmg -> InstallMacOSX.pkg ----
say "Unpacking Apple's disk image (1 of 4)..."
rm -rf "$WORK/a"; mkdir -p "$WORK/a"
7z x -y -bso0 -bsp0 -o"$WORK/a" "$DMG" >/dev/null || true
pkg="$(find_one "$WORK/a" 'InstallMacOSX.pkg')"
if [ -z "$pkg" ]; then
    # Some 7-Zip versions give the partition image first: open that too.
    for h in "$WORK"/a/*.hfs; do [ -f "$h" ] && 7z x -y -bso0 -bsp0 -o"$WORK/a" "$h" >/dev/null || true; done
    pkg="$(find_one "$WORK/a" 'InstallMacOSX.pkg')"
fi
[ -n "$pkg" ] || die "InstallMacOSX.pkg not found in $DMG. Is this the El Capitan download from Apple?"

# ---- 2. InstallMacOSX.pkg -> InstallESD.dmg ----
say "Unpacking the installer package (2 of 4)..."
rm -rf "$WORK/b"; mkdir -p "$WORK/b"
if [ -d "$pkg" ]; then
    esd="$(find_one "$pkg" 'InstallESD.dmg')"
else
    7z x -y -bso0 -bsp0 -o"$WORK/b" "$pkg" >/dev/null || true
    esd="$(find_one "$WORK/b" 'InstallESD.dmg')"
fi
[ -n "$esd" ] || die "InstallESD.dmg not found inside the package."
rm -rf "$WORK/a.keep"; mv "$esd" "$WORK/InstallESD.dmg"; esd="$WORK/InstallESD.dmg"
rm -rf "$WORK/a" "$WORK/b"

# ---- 3. InstallESD.dmg -> BaseSystem.dmg + Packages ----
say "Unpacking the install image (3 of 4)..."
rm -rf "$WORK/c"; mkdir -p "$WORK/c"
7z x -y -bso0 -bsp0 -o"$WORK/c" "$esd" >/dev/null || true
base="$(find_one "$WORK/c" 'BaseSystem.dmg')"
if [ -z "$base" ]; then
    for h in "$WORK"/c/*.hfs; do [ -f "$h" ] && 7z x -y -bso0 -bsp0 -o"$WORK/c" "$h" >/dev/null || true; done
    base="$(find_one "$WORK/c" 'BaseSystem.dmg')"
fi
[ -n "$base" ] || die "BaseSystem.dmg not found in InstallESD.dmg."
pkgs="$(find "$WORK/c" -type d -name Packages -exec test -e '{}/OSInstall.mpkg' ';' -print -quit)"
[ -n "$pkgs" ] || die "The Packages folder (with OSInstall.mpkg) was not found in InstallESD.dmg."
rm -f "$esd"

# ---- 4. BaseSystem.dmg -> raw HFS+ volume image ----
say "Getting the bootable volume (4 of 4)..."
rm -rf "$WORK/d"; mkdir -p "$WORK/d"
# -tdmg: take the partitions out as images; do not open the HFS+ inside.
7z x -tdmg -y -bso0 -bsp0 -o"$WORK/d" "$base" >/dev/null || die "Could not read BaseSystem.dmg."
hfs="$(find "$WORK/d" -type f -printf '%s %p\n' | sort -n | tail -1 | cut -d' ' -f2-)"
[ -n "$hfs" ] || die "No volume image in BaseSystem.dmg."
sig="$(dd if="$hfs" bs=1 skip=1024 count=2 2>/dev/null)"
[ "$sig" = "H+" ] || [ "$sig" = "HX" ] || die "The volume image is not HFS+ (found '$sig')."
hfs_size=$(stat -c %s "$hfs")
say "Bootable volume: $(( hfs_size / 1000000 )) MB"

# ---- write the stick ----
say "Erasing and partitioning $DEV..."
for p in $(lsblk -nlo NAME "$DEV" | tail -n +2); do umount "/dev/$p" 2>/dev/null || true; done
sgdisk --zap-all "$DEV" >/dev/null
p1_mib=$(( hfs_size / 1048576 + 64 ))
sgdisk -n 1:2048:+${p1_mib}M -t 1:AF00 -c 1:"OS X Base System" \
       -n 2:0:0             -t 2:0700 -c 2:"ELCAPPKG" "$DEV" >/dev/null
partprobe "$DEV"; sleep 2
case "$DEV" in *[0-9]) P1="${DEV}p1"; P2="${DEV}p2" ;; *) P1="${DEV}1"; P2="${DEV}2" ;; esac
[ -b "$P1" ] && [ -b "$P2" ] || die "The new partitions did not appear. Unplug the stick, plug it in, and run again."

say "Writing the bootable volume (a few minutes)..."
dd if="$hfs" of="$P1" bs=4M conv=fsync status=progress

say "Copying the install packages (5 to 15 minutes)..."
mkfs.exfat -q -L ELCAPPKG "$P2" >/dev/null 2>&1 || mkfs.exfat -n ELCAPPKG "$P2" >/dev/null
mkdir -p "$WORK/mnt"
mount "$P2" "$WORK/mnt"
cp -r "$pkgs" "$WORK/mnt/Packages"
cp "$base" "$WORK/mnt/" 2>/dev/null || true
sync
[ -e "$WORK/mnt/Packages/OSInstall.mpkg" ] || die "Copy failed: OSInstall.mpkg is missing on the stick."
umount "$WORK/mnt"
rm -rf "$WORK/c" "$WORK/d"

echo ""
echo "Done. The stick is ready."
echo ""
echo "On the Mac:"
echo "  1. Plug in the stick. Power on and hold Alt (Option)."
echo "  2. Select 'OS X Base System'."
echo "  3. Disk Utility > select the internal drive > Erase:"
echo "       Name: Macintosh HD   Format: OS X Extended (Journaled)   Scheme: GUID Partition Map"
echo "     Then quit Disk Utility."
echo "  4. Utilities menu > Terminal, and type:"
echo "       installer -pkg /Volumes/ELCAPPKG/Packages/OSInstall.mpkg -target \"/Volumes/Macintosh HD\""
echo "     It takes 20 to 40 minutes. When it says 'The install was successful', type: reboot"
echo ""
