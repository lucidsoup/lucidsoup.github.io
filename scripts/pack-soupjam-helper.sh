#!/bin/sh
# Makes the SoupJam folder that people download.
# Usage: scripts/pack-soupjam-helper.sh windows|mac|linux <program> <output folder>
set -eu
OS=$1 BIN=$2 OUT=$3/SoupJam
cd "$(dirname "$0")/.."
rm -rf "$OUT"
mkdir -p "$OUT/pluginhost" "$OUT/licenses"
cp -R soupjam vendor fonts "$OUT/"
cp lucid.css splat.css secure.js fonts.css lucid-chrome.css "$OUT/"
cp pluginhost/page.html pluginhost/page.js "$OUT/pluginhost/"
cp pluginhost/clap/LICENSE "$OUT/licenses/CLAP.txt"
cp pluginhost/vst3/LICENSE.txt "$OUT/licenses/VST3-C-API.txt"

if [ "$OS" = windows ]; then
   cp "$BIN" "$OUT/pluginhost/pluginhost.exe"
   sed 's/$/\r/' scripts/soupjam-helper/start.bat > "$OUT/Start SoupJam.bat"
   sed 's/$/\r/' scripts/soupjam-helper/windows.txt > "$OUT/START-HERE.txt"
else
   cp "$BIN" "$OUT/pluginhost/pluginhost"
   if [ "$OS" = mac ]; then START="Start SoupJam.command"; else START="start-soupjam.sh"; fi
   cp scripts/soupjam-helper/start.sh "$OUT/$START"
   cp "scripts/soupjam-helper/$OS.txt" "$OUT/START-HERE.txt"
   chmod 755 "$OUT/pluginhost/pluginhost" "$OUT/$START"
fi
