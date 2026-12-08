#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
npm ci --prefix "$root/packages/compiler"
node "$root/packages/compiler/bin/vibelang" --version
printf '%s\n' 'Development compiler ready. Run sh scripts/e2e.sh to check the packed starter.'
