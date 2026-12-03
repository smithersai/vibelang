#!/bin/sh
# Tests vibelang/eslint (packages/compiler/eslint.mjs) against ESLint,
# typescript-eslint, and the plugins Smithers lints with, at the versions
# package.json pins.
#
# Usage: sh packages/compiler/test/eslint/run.sh [node --test options]
#
# Environment:
#   VIBELANG_BINARY  a native vibelang compiler; skips the Go build
set -eu

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../.." && pwd)

if [ -z "${VIBELANG_BINARY:-}" ]; then
	sh "$repo/scripts/build-vibelang.sh"
	VIBELANG_BINARY=$repo/packages/compiler/bin/vibelang
fi
export VIBELANG_BINARY

cd "$here"
# --no-cache keeps bunfig.toml's minimumReleaseAge in force (bunfig.toml).
bun install --frozen-lockfile --no-cache
node --test "$@" ./*.test.mjs
