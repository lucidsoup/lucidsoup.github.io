#!/bin/sh
# Starts SoupJam with your plug-ins. Give a folder to look for plug-ins there too.
cd "$(dirname "$0")" || exit 1
echo "Starting SoupJam with your plug-ins. Keep this window open while you jam."
echo "Close it to stop."
if [ $# -gt 0 ]; then set -- --add-folder "$1"; fi
while :; do
   ./pluginhost/pluginhost "$@"
   code=$?
   # Above 128 a signal ended it: a plug-in crashed. Start again.
   [ $code -gt 128 ] || exit $code
   echo "A plug-in crashed. Starting the helper again. Then reload the SoupJam page."
   set -- --no-open
   sleep 2
done
