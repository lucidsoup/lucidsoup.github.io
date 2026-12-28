# A small desktop for the test: a window manager, and a window to see.
openbox & wm=$!
sleep 1
xdpyinfo | grep -E "dimensions|depth of root|RANDR|MIT-SHM|Composite"
xmessage "a window" >/dev/null 2>&1 &
"$@"
code=$?
kill $wm
exit $code
