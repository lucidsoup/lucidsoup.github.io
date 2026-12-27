#!/bin/sh
# Builds nothing: `make test` has already done that. Runs both suites, and
# fails if either does.
HERE=$(dirname "$0")
node "$HERE/suite.mjs" "$@" || exit 1
exec node "$HERE/control.mjs" "$@"
