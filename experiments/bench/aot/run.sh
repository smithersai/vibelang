#!/usr/bin/env bash
set -euo pipefail

# Reproduce the 4-way VibeLang Effect-Aware AOT benchmark suite:
#   1. Vanilla Effect 4.1.6 on Bun JIT (`bun run`)
#   2. Vanilla Effect 4.1.6 on Vanilla Bun AOT (`bun compile --trim`)
#   3. VibeLang Effect-Aware AOT -> Bun AOT (`vibelang aot --target=bun`, Effect runtime eliminated + multi-core Worker pool)
#   4. VibeLang Effect-Aware AOT -> Native ARM64/x86_64 (`vibelang aot --target=native`, C23 + M:N pthread pool)
#
# Usage:
#   BUN_AOT_BIN=/path/to/bun-1.4.6-canary bash experiments/bench/aot/run.sh

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DIR="$ROOT/experiments/bench/aot"
BUN_BIN="${BUN_AOT_BIN:-bun}"
VIBE_BIN="${VIBELANG_BINARY:-$ROOT/typescript/built/local/tsc}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cp "$DIR/bench_suite.vibe" "$DIR/effect-baseline.ts" "$DIR/hello.vibe" "$DIR/hello-effect.ts" "$TMP/"
ln -s "$ROOT/experiments/node_modules" "$TMP/node_modules"

cd "$TMP"
echo "Bun version: $("$BUN_BIN" --version) ($("$BUN_BIN" --revision))"
echo "VibeLang:    $("$VIBE_BIN" --version)"

echo ""
echo "=== Building executables ==="
"$BUN_BIN" compile effect-baseline.ts --trim --outfile vanilla_aot
"$VIBE_BIN" aot bench_suite.vibe --target=bun --bun "$BUN_BIN" --report -o vibe_bun
"$VIBE_BIN" aot bench_suite.vibe --target=native --preview-native -o vibe_native
ls -lh vanilla_aot vibe_bun vibe_native

echo ""
echo "=== 1. Vanilla Effect 4 (Bun JIT) ==="
/usr/bin/time -l "$BUN_BIN" run effect-baseline.ts 2>&1 | grep -E 'B[1-5]|maximum resident set size|real'

echo ""
echo "=== 2. Vanilla Effect 4 (Vanilla Bun AOT) ==="
/usr/bin/time -l ./vanilla_aot 2>&1 | grep -E 'B[1-5]|maximum resident set size|real'

echo ""
echo "=== 3. VibeLang Effect-Aware AOT (--target=bun) ==="
/usr/bin/time -l ./vibe_bun 2>&1 | grep -E 'B[1-5]|maximum resident set size|real'

echo ""
echo "=== 4. VibeLang Effect-Aware AOT (--target=native) ==="
/usr/bin/time -l ./vibe_native 2>&1 | grep -E 'B[1-5]|maximum resident set size|real'
