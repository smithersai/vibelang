#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
npm run setup
if [ "${1:-}" = "--prepare-only" ]; then exit 0; fi
npm test
npm run test:install
