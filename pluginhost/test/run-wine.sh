#!/bin/sh
# Runs the node suite against pluginhost.exe and the Windows fixtures, under
# Wine. `make test-win` builds both first.
#
# TMPDIR is removed from the environment on purpose: Ubuntu's Wine 9.0 aborts at
# start-up ("free(): invalid pointer") when TMPDIR is set, before it runs any
# Windows code at all.
HERE=$(cd "$(dirname "$0")" && pwd)
WINE=${WINE:-$(command -v wine64 || command -v wine || echo /usr/lib/wine/wine64)}
export WINEPREFIX="${WINEPREFIX:-$HOME/.wine-pluginhost}"
export WINEDEBUG=-all
unset TMPDIR
export PLUGINHOST_CMD="$WINE $HERE/../pluginhost.exe"
export PLUGINHOST_SCAN="$HERE/../wintest"
export PLUGINHOST_START_MS=120000
PORT="${PORT:-7792}" node "$HERE/suite.mjs" "$@" && node "$HERE/control.mjs" "$@"
status=$?
wineserver -k 2>/dev/null || /usr/lib/wine/wineserver -k 2>/dev/null
exit $status
