#!/bin/sh
# Run npm run setup once before checking the modular compiler on each Node.
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
for version in ${NODE_TEST_VERSIONS:-22.24.0 24.24.0 26.15.1}; do
  npx -y -p "node@$version" -c '
    set -eu
    node --version
    npm test --prefix packages/compiler
  '
done
