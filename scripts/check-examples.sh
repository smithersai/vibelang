#!/bin/sh
# Compile all examples, then compare finite programs with their output fixtures.
# After sh scripts/setup.sh (or building the compiler and installing runtime deps):
# VIBELANG=/absolute/path/to/native/vibelang \
#   VIBELANG_BINARY=/absolute/path/to/native/vibelang sh scripts/check-examples.sh
# VIBELANG selects the direct checks; VIBELANG_BINARY also selects the native
# compiler used by example package scripts, Vite and Vitest.
# Without VIBELANG, use the native build in this checkout, then PATH, then the legacy
# typescript/built/local/tsc build.
# Detailed diagnostics and output remain in .cache/check-examples/.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
logs="$root/.cache/check-examples"
mkdir -p "$logs"
compiler=${VIBELANG:-}
if [ -z "$compiler" ]; then
  native=vibelang
  case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) native=vibelang.exe ;; esac
  if [ -x "$root/packages/compiler/native/$native" ]; then
    compiler="$root/packages/compiler/native/$native"
  elif command -v vibelang >/dev/null 2>&1; then
    compiler=$(command -v vibelang)
  else
    compiler="$root/typescript/built/local/tsc"
  fi
fi
# Resolve a caller-supplied relative path before changing into an example.
case "$compiler" in
  /*) ;;
  */*) compiler="$(pwd)/$compiler" ;;
esac
work=$(mktemp -d "${TMPDIR:-/tmp}/vibelang-examples.XXXXXX")
trap 'rm -rf "$work"' EXIT HUP INT TERM
# Pack the built runtime so the example and runtime resolve the same Effect.
runtime=$(cd "$root/packages/runtime" && npm pack --pack-destination "$work" --ignore-scripts --silent)
node "$root/scripts/prepare-examples.mjs" "$root" "$work" "$work/$runtime"
failed=0
for name in hello users http-api file-tree resilience approval agent-workflow pipeline agent-loop react-vite vue-vite svelte-vite foldkit-app alchemy-stack effect-ui-domains effect-ui-uploads effect-ui-snake; do
  dir="$work/$name"
  log="$logs/$name.log"
  if ! (cd "$dir" && bun install --no-cache) >"$log" 2>&1; then
    printf 'FAIL %-10s install (see .cache/check-examples/%s.log)\n' "$name" "$name"
    failed=1
    continue
  fi
  case "$name" in
    *-vite|effect-ui-*)
      if (cd "$dir" && bun run test) >>"$log" 2>&1; then
        if grep -qE 'warning EK[0-9]+' "$log"; then
          printf 'FAIL %-10s compiler warning in log (see .cache/check-examples/%s.log)\n' "$name" "$name"
          grep -E 'warning EK[0-9]+' "$log" >&2 || true
          failed=1
        else
          printf 'OK   %-10s typecheck, tests and production build\n' "$name"
        fi
      else
        printf 'FAIL %-10s typecheck, tests or build (see .cache/check-examples/%s.log)\n' "$name" "$name"
        failed=1
      fi
      continue ;;
    # Each framework project tests its VibeLang source and its Effect
    # TypeScript original with one suite; alchemy-stack never deploys.
    foldkit-app|alchemy-stack)
      if (cd "$dir" && bun run test) >>"$log" 2>&1; then
        if grep -qE 'warning EK[0-9]+' "$log"; then
          printf 'FAIL %-10s compiler warning in log (see .cache/check-examples/%s.log)\n' "$name" "$name"
          grep -E 'warning EK[0-9]+' "$log" >&2 || true
          failed=1
        else
          printf 'OK   %-10s bun run test over both versions\n' "$name"
        fi
      else
        printf 'FAIL %-10s bun run test (see .cache/check-examples/%s.log)\n' "$name" "$name"
        failed=1
      fi
      continue ;;
  esac
  if (cd "$dir" && "$compiler" -p .) >>"$log" 2>&1; then
    if grep -qE 'warning EK[0-9]+' "$log"; then
      printf 'FAIL %-10s compiler warning in log (see .cache/check-examples/%s.log)\n' "$name" "$name"
      grep -E 'warning EK[0-9]+' "$log" >&2 || true
      failed=1
      continue
    fi
  else
    compiler_status=$?
    printf 'FAIL %-10s compile (exit %s; see .cache/check-examples/%s.log)\n' "$name" "$compiler_status" "$name"
    printf 'check-examples: %s compile exited %s; last 40 log lines (up to 8192 bytes):\n' "$name" "$compiler_status" >&2
    tail -c 8192 "$log" | tail -n 40 >&2 || true
    failed=1
    continue
  fi
  # A missing script is valid; a failed manifest read must not skip tests.
  if test_script=$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1])).scripts?.test ? "yes" : "no")' "$dir/package.json" 2>>"$log"); then
    :
  else
    status=$?
    printf 'check-examples: test script discovery exited %s\n' "$status" >>"$log"
    printf 'FAIL %-10s test script discovery (see .cache/check-examples/%s.log)\n' "$name" "$name"
    failed=1
    continue
  fi
  if [ "$test_script" = yes ]; then
    if ! (cd "$dir" && bun run test) >>"$log" 2>&1; then
      printf 'FAIL %-10s tests (see .cache/check-examples/%s.log)\n' "$name" "$name"
      failed=1
      continue
    fi
  fi
  if [ ! -f "$dir/expected-output.txt" ]; then
    printf 'OK   %-10s compile (long-running server; use bun run test)\n' "$name"
    continue
  fi
  # Each Node application has a written runner in src/entry.vibe.
  entry=dist/entry.js
  # Bound execution so an incorrect producer or fiber lifetime cannot hang CI.
  if ! (cd "$dir" && node --input-type=module - "$entry" <<'JS'
import { spawnSync } from "node:child_process"
const result = spawnSync(process.execPath, [process.argv[2]], {
  encoding: "utf8", timeout: 15000, killSignal: "SIGKILL"
})
process.stdout.write(result.stdout ?? "")
process.stderr.write(result.stderr ?? "")
if (result.error) console.error(result.error.message)
process.exit(result.status ?? 1)
JS
  ) >"$logs/$name.output" 2>&1; then
    printf 'FAIL %-10s run (see .cache/check-examples/%s.output)\n' "$name" "$name"
    failed=1
  elif ! diff -u "$dir/expected-output.txt" "$logs/$name.output" >"$logs/$name.diff"; then
    printf 'FAIL %-10s output (see .cache/check-examples/%s.diff)\n' "$name" "$name"
    failed=1
  else
    printf 'OK   %-10s compile and output\n' "$name"
  fi
done
exit "$failed"
