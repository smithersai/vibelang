#!/bin/sh
# Installs the twelve VibeLang language-kit packages from their committed lockfiles and links them for the
# vibe-lang bin, scratch projects and `bun run` scripts inside scratch projects (design section 2).
#
# Usage: sh scripts/lang-kit/install.sh [--link-only] [--runtime] [--runtime-next]
#   --link-only     skip the installs; only make the links (CI runs its own install loop first)
#   --runtime       build the checkout runtime (tsc) and replace the shared vibelang-runtime copy with it
#   --runtime-next  build the checkout runtime and copy it to node_modules/.runtime-next/vibelang-runtime instead
# Idempotent. Only packages that run alone may pass --runtime (the copy is shared by every kit package).
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
packages="lang-syntax lang lang-code lang-ontology lang-cli lang-dev lang-grammar lang-editor lang-skill lang-agent lang-pages lang-quality"
link_only=0 runtime=0 runtime_next=0
for arg in "$@"; do
  case "$arg" in
    --link-only) link_only=1 ;;
    --runtime) runtime=1 ;;
    --runtime-next) runtime_next=1 ;;
    *) echo "usage: sh scripts/lang-kit/install.sh [--link-only] [--runtime] [--runtime-next]" >&2; exit 2 ;;
  esac
done

if [ "$link_only" -eq 0 ]; then
  for p in $packages; do
    echo "install: packages/$p"
    (cd "$root/packages/$p" && bun install --frozen-lockfile >/dev/null)
  done
fi

modules="$root/packages/lang-cli/node_modules"
[ -d "$modules" ] || { echo "install: $modules is missing; run without --link-only first" >&2; exit 1; }
count=0
for p in $packages; do
  count=$((count + 1))
  name=$(node -p "require('$root/packages/$p/package.json').name")
  rm -rf "$modules/$name"
  ln -s "../../$p" "$modules/$name"
done
mkdir -p "$modules/.bin"
rm -f "$modules/.bin/vibe-lang"
ln -s ../../bin/vibe-lang.mjs "$modules/.bin/vibe-lang"
echo "link: packages/lang-cli/node_modules ($count kit packages, .bin/vibe-lang)"

build_runtime() {
  echo "build: packages/runtime (bun install --frozen-lockfile && bun run build)"
  (cd "$root/packages/runtime" && bun install --frozen-lockfile >/dev/null && bun run build >/dev/null)
}
copy_runtime() {
  rm -rf "$1"
  mkdir -p "$1"
  cp "$root/packages/runtime/package.json" "$1/package.json"
  cp -R "$root/packages/runtime/dist" "$1/dist"
}
if [ "$runtime" -eq 1 ]; then
  build_runtime
  copy_runtime "$modules/vibelang-runtime"
  echo "runtime: packages/lang-cli/node_modules/vibelang-runtime is the checkout build"
fi
if [ "$runtime_next" -eq 1 ]; then
  build_runtime
  copy_runtime "$modules/.runtime-next/vibelang-runtime"
  echo "runtime: packages/lang-cli/node_modules/.runtime-next/vibelang-runtime is the checkout build"
fi
