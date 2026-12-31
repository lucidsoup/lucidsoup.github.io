#!/bin/bash
# Installs the SoupJam app on a Mac, or puts the newest one in its place.
#   curl -fsSL https://www.lucidsoup.com/soupjam/install-mac.sh | bash
# It gets the disk image for this Mac's processor from SoupJam's own releases, checks
# that the app in it is whole, and copies it to Applications. SoupJam is not registered
# with Apple, so macOS blocks the one a browser downloads until you allow it by hand.
# Your songs and settings are kept somewhere else and stay.
set -euo pipefail

main() {
   say() { printf '%s\n' "$*"; }
   stop() { printf 'SoupJam was not installed: %s\n' "$*" >&2; exit 1; }
   [ "$(uname -s)" = Darwin ] || stop "this is for a Mac."
   local os chip url tmp app to
   os=$(sw_vers -productVersion)
   [ "${os%%.*}" -ge 12 ] || stop "it needs macOS 12 or newer, and this Mac has $os."
   chip=x64
   if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then chip=arm64; fi
   url="${SOUPJAM_FROM:-https://github.com/lucidsoup/lucidsoup.github.io/releases/download/soupjam-app}/SoupJam-mac-$chip.dmg"

   if pgrep -xq SoupJam; then stop "SoupJam is running. Quit it, then try again."; fi

   tmp=$(mktemp -d)
   trap 'hdiutil detach -quiet "'"$tmp"'/disk" 2>/dev/null || true; rm -rf "'"$tmp"'"' EXIT
   say "Getting SoupJam for this Mac (about 130 MB)..."
   curl -fL --retry 3 --progress-bar -o "$tmp/SoupJam.dmg" "$url" || stop "the download did not work. Check the connection."
   hdiutil attach -quiet -nobrowse -readonly -mountpoint "$tmp/disk" "$tmp/SoupJam.dmg" || stop "the download is damaged. Try again."
   app="$tmp/disk/SoupJam.app"
   codesign --verify --deep --strict "$app" 2>/dev/null || stop "the download is damaged. Try again."

   to=/Applications
   if [ ! -w "$to" ] || { [ -e "$to/SoupJam.app" ] && [ ! -w "$to/SoupJam.app" ]; }; then to="$HOME/Applications"; mkdir -p "$to"; fi
   say "Putting it in $to..."
   rm -rf "$to/.SoupJam.new"
   ditto "$app" "$to/.SoupJam.new"
   rm -rf "$to/SoupJam.app"
   mv "$to/.SoupJam.new" "$to/SoupJam.app"
   say "Done. SoupJam is in $to."
   if [ -z "${SOUPJAM_QUIET:-}" ]; then open "$to/SoupJam.app"; fi
}
main
