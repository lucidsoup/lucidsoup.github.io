#!/bin/bash
# elcap-fix.sh: finishes an OS X El Capitan install from the "OS X Base System"
# stick. Run it in Utilities > Terminal:   bash /Volumes/<stick>/elcap-fix.sh
#
# What it does, in order, and only what is still needed:
#   1. Sets the clock (Apple's package signatures fail with a wrong date).
#   2. Finds the internal drive and names its volume "Macintosh HD".
#      If the drive has no usable volume, it asks before it erases it.
#   3. Puts Apple's "Install OS X El Capitan.app" on Macintosh HD, from
#      InstallMacOSX.dmg on any connected drive.
#   4. Makes a genuine Apple installer with Apple's createinstallmedia on the
#      second partition of the stick you started from (it asks first).
# Then you restart holding Alt and pick "Install OS X El Capitan".
#
# https://www.lucidsoup.com/usb/   Sends nothing anywhere. Bash 3.2.

APP_NAME="Install OS X El Capitan.app"
TARGET_NAME="Macintosh HD"
LOG="/tmp/elcap-fix.log"

say()  { echo ""; echo ">> $*"; echo ">> $*" >> "$LOG"; }
info() { echo "   $*"; echo "   $*" >> "$LOG"; }
fail() {
    echo ""; echo "!! STOPPED: $*"; echo "!! STOPPED: $*" >> "$LOG"
    echo ""
    echo "Take a photo of this screen and send it. The full log is in $LOG"
    [ -n "$TARGET" ] && [ -d "$TARGET" ] && cp "$LOG" "$TARGET/elcap-fix.log" 2>/dev/null
    exit 1
}
ask() {  # ask "question" "WORD": true only if the person types WORD
    echo ""; printf '%s\nType %s to continue: ' "$1" "$2"
    read -r a </dev/tty
    [ "$a" = "$2" ]
}

# Run from a copy in memory (/tmp): the stick partition this file is on may be
# erased in step 4, and bash reads a script while it runs.
if [ "${ELCAP_FROM_TMP:-}" != 1 ]; then
    cp "$0" /tmp/elcap-fix.sh || { echo "Cannot copy the script to /tmp."; exit 1; }
    ELCAP_FROM_TMP=1 ELCAP_SELF="$0" exec bash /tmp/elcap-fix.sh "$@"
fi
SELF="${ELCAP_SELF:-$0}"
echo "El Capitan fix $(date)" > "$LOG"

# ---------------------------------------------------------------- 1. clock
say "1. Clock"
year=$(date +%Y)
if [ "$year" -lt 2020 ]; then
    # The script file's own date is when you copied it on the PC: close enough.
    stamp=$(stat -f %m "$SELF" 2>/dev/null)
    if [ -n "$stamp" ] && [ "$stamp" -gt 1577836800 ]; then
        date "$(date -r "$stamp" +%m%d%H%M%y)" >/dev/null
    else
        date 1129120026 >/dev/null
    fi
    info "Clock was $year. Now: $(date)"
else
    info "OK: $(date)"
fi

# ---------------------------------------------------------------- disks
boot_disk=$(diskutil info / 2>/dev/null | awk -F': *' '/Part of Whole/ {print $2}')
[ -n "$boot_disk" ] || fail "Cannot tell which disk the Mac started from."
info "Started from: $boot_disk"

internal=""
for d in $(diskutil list 2>/dev/null | awk '/^\/dev\/disk[0-9]+/ {sub("/dev/", "", $1); print $1}'); do
    [ "$d" = "$boot_disk" ] && continue
    di=$(diskutil info "$d" 2>/dev/null)
    echo "$di" | grep -q -E 'Internal: +Yes|Device Location: +Internal' || continue
    echo "$di" | grep -q -E 'Optical|CD|DVD' && continue
    echo "$di" | grep -q -E 'Virtual: +Yes|Disk Image' && continue
    internal="$d"; break
done
[ -n "$internal" ] || fail "No internal drive found. Is the drive connected? (diskutil list shows all disks.)"
size=$(diskutil info "$internal" | awk -F': *' '/Total Size|Disk Size/ {print $2; exit}')
info "Internal drive: $internal, $size"

# ---------------------------------------------------------------- 2. volume
say "2. Internal volume"
TARGET=""
for p in $(diskutil list "$internal" | awk '/Apple_HFS/ {print $NF}'); do
    mp=$(diskutil info "$p" | awk -F': *' '/Mount Point/ {print $2}')
    if [ -z "$mp" ]; then diskutil mount "$p" >/dev/null 2>&1; mp=$(diskutil info "$p" | awk -F': *' '/Mount Point/ {print $2}'); fi
    if [ -n "$mp" ]; then TARGET_DEV="$p"; TARGET="$mp"; break; fi
done
if [ -z "$TARGET" ]; then
    diskutil list "$internal" | tee -a "$LOG"
    ask "The internal drive $internal ($size) has no Mac volume. Erase it as \"$TARGET_NAME\"? Everything on it is deleted." "ERASE" \
        || fail "Stopped before erasing. Nothing changed."
    diskutil eraseDisk JHFS+ "$TARGET_NAME" GPT "$internal" | tee -a "$LOG" || fail "Erase failed."
    TARGET="/Volumes/$TARGET_NAME"
else
    name=$(basename "$TARGET")
    if [ "$name" != "$TARGET_NAME" ]; then
        diskutil rename "$TARGET_DEV" "$TARGET_NAME" >>"$LOG" 2>&1 && info "Renamed \"$name\" to \"$TARGET_NAME\"."
        TARGET=$(diskutil info "$TARGET_DEV" | awk -F': *' '/Mount Point/ {print $2}')
    fi
fi
[ -d "$TARGET" ] || fail "The internal volume is not mounted."
info "OK: $TARGET"

# ---------------------------------------------------------------- 3. app
say "3. Apple's installer app"
APP="$TARGET/Applications/$APP_NAME"
if [ -d "$APP/Contents/SharedSupport" ] && [ -f "$APP/Contents/SharedSupport/InstallESD.dmg" ]; then
    info "Already on $TARGET."
else
    dmg=""
    for v in /Volumes/*; do
        for f in "$v/InstallMacOSX.dmg" "$v"/*/InstallMacOSX.dmg; do
            [ -f "$f" ] && { dmg="$f"; break 2; }
        done
    done
    [ -n "$dmg" ] || fail "InstallMacOSX.dmg is not on any connected drive. Copy it from the PC to a USB stick, plug it in, and run this again."
    info "Using $dmg"
    hdiutil attach -nobrowse "$dmg" >>"$LOG" 2>&1 || fail "Could not open $dmg (it may be damaged: copy it again)."
    pkg=$(ls -d /Volumes/Install\ OS\ X*/InstallMacOSX.pkg 2>/dev/null | head -1)
    [ -n "$pkg" ] || fail "InstallMacOSX.pkg not found inside the download."
    info "Unpacking the installer app (a few minutes)..."
    installer -pkg "$pkg" -target "$TARGET" 2>&1 | tee -a "$LOG"
    [ -f "$APP/Contents/SharedSupport/InstallESD.dmg" ] || fail "The installer app did not appear on $TARGET."
    hdiutil detach "$(dirname "$pkg")" >/dev/null 2>&1
    info "OK: $APP"
fi

# ---------------------------------------------------------------- 4. media
say "4. Genuine Apple installer on the stick"
dest=""
for p in $(diskutil list "$boot_disk" | awk '/disk[0-9]+s[0-9]+$/ {print $NF}'); do
    [ "$p" = "$(diskutil info / | awk -F': *' '/Device Identifier/ {print $2}')" ] && continue
    t=$(diskutil info "$p" | awk -F': *' '/Partition Type|Type \(Bundle\)/ {print $2}' | head -1)
    echo "$t" | grep -q -i 'EFI' && continue
    dest="$p"
done
[ -n "$dest" ] || fail "The stick has no second partition to use."
bytes=$(diskutil info "$dest" | sed -n -E 's/.*Total Size:.*\(([0-9]+) Bytes\).*/\1/p' | head -1)
[ -z "$bytes" ] && bytes=$(diskutil info "$dest" | sed -n -E 's/.*Size:.*\(([0-9]+) Bytes\).*/\1/p' | head -1)
info "Stick partition: $dest, ${bytes:-unknown} bytes"
if [ -n "$bytes" ] && [ "$bytes" -lt 6800000000 ]; then
    fail "The stick's second partition is too small for Apple's installer (needs about 7 GB). Use a 16 GB stick."
fi
ask "Erase the stick's second partition ($dest) and make Apple's installer on it? The InstallMacOSX.dmg copy on it is no longer needed." "ERASE" \
    || fail "Stopped before erasing the stick. The installer app is on $TARGET."
diskutil eraseVolume JHFS+ ELCAP "$dest" >>"$LOG" 2>&1 || fail "Could not erase $dest."
info "Running Apple's createinstallmedia (10 to 20 minutes)..."
"$APP/Contents/Resources/createinstallmedia" --volume /Volumes/ELCAP --applicationpath "$APP" --nointeraction 2>&1 | tee -a "$LOG"
[ -d "/Volumes/Install OS X El Capitan" ] || fail "createinstallmedia did not finish. See the lines above."

cp "$LOG" "$TARGET/elcap-fix.log" 2>/dev/null
echo ""
echo "================================================================"
echo " Done. Apple's installer is on the stick."
echo ""
echo " 1. Type:  reboot   and hold Alt (Option) while it restarts."
echo " 2. Choose \"Install OS X El Capitan\"."
echo " 3. Install onto \"Macintosh HD\". (No erase needed: it is ready.)"
echo "================================================================"
