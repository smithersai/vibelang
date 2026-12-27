#!/bin/sh
# Full local verification. Keep the fast Node-only test commands independent.
set -eu
cd "$(dirname "$0")/.."
(cd verify/lean && lake build)
VIBELANG_CHECK_PROJECT_PROOF=1 npm test
VIBELANG_CHECK_STARTER_PROOF=1 npm test --prefix packages/create-vibelang
node packages/compiler/test/core/remap.bench.mjs
sh scripts/e2e.sh
