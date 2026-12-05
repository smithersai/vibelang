#!/usr/bin/env bash
set -euo pipefail

# Reproduce the vibelang aot benchmark table in
# docs/user/src/vibelang-features/aot.md on this machine:
#   effect-jit       effect-baseline.ts (Effect 4) under `bun run`
#   effect-compiled  effect-baseline.ts under `bun build --compile`
#   aot-bun          bench_suite.vibe under `vibelang aot` (Bun target)
#   aot-native       bench_suite.vibe under `vibelang aot --target=native --preview-native`
#                    (only when clang or cc is on PATH)
# Every runner must print the same sample and checksum for every benchmark,
# or the script fails. It prints the median ns/op of RUNS runs per runner.
#
# Usage: bash experiments/bench/aot/run.sh [RUNS]   (default 3)
#   BUN_AOT_BIN   Bun to use (default: bun)
#   VIBELANG_BINARY  vibelang/tsc to use (default: typescript/built/local/tsc)

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DIR="$ROOT/experiments/bench/aot"
RUNS="${1:-3}"
BUN_BIN="${BUN_AOT_BIN:-bun}"
VIBE_BIN="${VIBELANG_BINARY:-$ROOT/typescript/built/local/tsc}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cp "$DIR/bench_suite.vibe" "$DIR/effect-baseline.ts" "$DIR/summarize.ts" "$TMP/"
ln -s "$ROOT/experiments/node_modules" "$TMP/node_modules"
cd "$TMP"
echo "Bun:      $("$BUN_BIN" --version)"
echo "VibeLang: $("$VIBE_BIN" --version | head -1)"
echo "CPU:      $(nproc 2>/dev/null || sysctl -n hw.ncpu) cores, $(uname -sm)"

"$BUN_BIN" build --compile effect-baseline.ts --outfile effect_compiled >/dev/null
"$VIBE_BIN" aot bench_suite.vibe --bun "$BUN_BIN" -o aot_bun >/dev/null
runners="effect-jit effect-compiled aot-bun"
if command -v clang >/dev/null 2>&1 || command -v cc >/dev/null 2>&1; then
  "$VIBE_BIN" aot bench_suite.vibe --target=native --preview-native -o aot_native >/dev/null
  runners="$runners aot-native"
fi

for i in $(seq 1 "$RUNS"); do
  for r in $runners; do
    case $r in
      effect-jit) "$BUN_BIN" run effect-baseline.ts > "$r.$i.txt" ;;
      effect-compiled) ./effect_compiled > "$r.$i.txt" ;;
      aot-bun) ./aot_bun > "$r.$i.txt" ;;
      aot-native) ./aot_native > "$r.$i.txt" ;;
    esac
  done
done
"$BUN_BIN" summarize.ts "$RUNS" $runners
