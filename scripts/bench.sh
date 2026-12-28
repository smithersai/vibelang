#!/bin/sh
# Run the standalone API identity benchmark after npm run setup.
# sh scripts/bench.sh [--no-cache] [--save-baseline]
# The historical multi-suite Smithers graph belongs to maintenance/0.0.x.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"

if [ ! -f scripts/bench/PACKAGE.ts ]; then
  save=false
  for arg in "$@"; do
    case "$arg" in
      --save-baseline) save=true ;;
      --no-cache) ;; # Standalone runs always measure the current checkout.
      -h|--help) sed -n '2,4p' "$0"; exit 0 ;;
      *) echo "bench.sh: $arg requires the maintenance/0.0.x benchmark graph" >&2; exit 2 ;;
    esac
  done
  results=.cache/bench
  mkdir -p "$results"
  node scripts/bench/suites/api-identity.bench.mjs --out "$results/api-identity.json"
  set -- "$results/api-identity.json" --print --md "$results/report.md" --html "$results/report.html" --json "$results/report.json"
  if $save; then
    set -- "$@" --save-baseline "$results/baseline.json"
  elif [ -f "$results/baseline.json" ]; then
    set -- "$@" --baseline "$results/baseline.json"
  fi
  exec node scripts/bench/report.mjs "$@"
fi

smthrs="$root/.smithers/node_modules/.bin/smthrs"
if [ ! -x "$smthrs" ]; then
  echo "bench.sh: missing $smthrs; prepare the maintenance/0.0.x Smithers workspace first" >&2
  exit 1
fi

no_cache=0
save_baseline=0
run_all=0
targets=""
for arg in "$@"; do
  case "$arg" in
    --no-cache) no_cache=1 ;;
    --save-baseline) save_baseline=1 ;;
    --all) run_all=1 ;;
    -h|--help)
      echo "sh scripts/bench.sh [--no-cache] [--save-baseline] [--all] [targets...]"
      exit 0
      ;;
    *) targets="$targets $arg" ;;
  esac
done

extra_flags=""
[ "$no_cache" -eq 1 ] && extra_flags="$extra_flags --no-cache"

if [ -n "$targets" ]; then
  # shellcheck disable=SC2086
  "$smthrs" ci $targets --workspace "$root" --jobs 1 --ui plain $extra_flags
else
  # Default: build the full incremental report (runs only invalidated benchmarks, replays rest).
  # --jobs 1 avoids CPU contention across benchmarks for cleaner measurements.
  # shellcheck disable=SC2086
  "$smthrs" build //scripts/bench:report --workspace "$root" --jobs 1 --ui plain $extra_flags
  if [ "$run_all" -eq 1 ]; then
    # shellcheck disable=SC2086
    "$smthrs" test //scripts/bench/... --include-exclusive --workspace "$root" --jobs 1 --ui plain $extra_flags
  fi
  if [ "$save_baseline" -eq 1 ]; then
    node scripts/bench/report.mjs --results-dir .cache/bench/results --no-baseline --save-baseline scripts/bench/baseline.json
    echo "Saved baseline to scripts/bench/baseline.json"
  fi
  if [ -f .cache/bench/report.md ]; then
    echo
    cat .cache/bench/report.md
    echo "HTML dashboard: $root/.cache/bench/report.html"
  fi
fi
