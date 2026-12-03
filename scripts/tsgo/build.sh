#!/bin/sh
# build.sh: build stock TypeScript 7 (microsoft/TypeScript at the pinned commit)
# plus patches/tsgo-contentmappers-ext.patch, with no VibeLang code in it.
#
#   sh scripts/tsgo/build.sh            fetch, patch, build (skips the build when
#                                       the binary is current)
#   sh scripts/tsgo/build.sh --check    fetch and verify the patch applies; build nothing
#   sh scripts/tsgo/build.sh --force    rebuild even when the binary is current
#   sh scripts/tsgo/build.sh --print-path
#                                       print the output path and exit
#
# Environment:
#   TSGO_CACHE  upstream checkout (default .cache/typescript-go, gitignored)
#   TSGO_OUT    output binary (default packages/tsgo/native/tsgo-<platform>-<arch>,
#               Node's process.platform and process.arch names)
#
# The checkout is reset to the pinned commit before every apply, so repeated
# runs give the same tree. A stamp beside the binary records the commit and
# the patch hash; a matching stamp skips the build.
set -eu

TSGO_SHA=257e87406c6a8be277cb8cd5ef8d7b458a650390
TSGO_REMOTE=https://github.com/microsoft/TypeScript.git

root=$(cd "$(dirname "$0")/../.." && pwd)
patch="$root/patches/tsgo-contentmappers-ext.patch"
cache=${TSGO_CACHE:-$root/.cache/typescript-go}

mode=build
for arg in "$@"; do
	case $arg in
	--check) mode=check ;;
	--force) mode=force ;;
	--print-path) mode=print ;;
	*) echo "usage: build.sh [--check | --force | --print-path]" >&2; exit 2 ;;
	esac
done

node_platform() {
	case $(go env GOOS) in
	windows) echo win32 ;;
	*) go env GOOS ;;
	esac
}
node_arch() {
	case $(go env GOARCH) in
	amd64) echo x64 ;;
	386) echo ia32 ;;
	*) go env GOARCH ;;
	esac
}
exe=""
[ "$(go env GOOS)" = windows ] && exe=.exe
out=${TSGO_OUT:-$root/packages/tsgo/native/tsgo-$(node_platform)-$(node_arch)$exe}
if [ "$mode" = print ]; then
	echo "$out"
	exit 0
fi

# Fetch the pinned commit once, shallow and without the 349 MB of test baselines.
if [ "$(git -C "$cache" rev-parse -q --verify "$TSGO_SHA^{commit}" 2>/dev/null)" != "$TSGO_SHA" ]; then
	echo "tsgo: fetching microsoft/TypeScript@$TSGO_SHA into $cache" >&2
	mkdir -p "$cache"
	git -C "$cache" init -q
	git -C "$cache" config core.sparseCheckout true
	printf '/*\n!/tsc/testdata/\n!/tests/\n' > "$cache/.git/info/sparse-checkout"
	git -C "$cache" fetch -q --depth 1 --filter=blob:none "$TSGO_REMOTE" "$TSGO_SHA"
fi

# Reset to pristine upstream, then apply the patch.
git -C "$cache" -c advice.detachedHead=false checkout -q -f "$TSGO_SHA"
git -C "$cache" clean -q -fd -- tsc
git -C "$cache" apply --check --directory=tsc "$patch"
if [ "$mode" = check ]; then
	echo "tsgo: patch applies cleanly to $TSGO_SHA"
	exit 0
fi
git -C "$cache" apply --directory=tsc "$patch"

stamp="$out.stamp"
want="$TSGO_SHA $(git hash-object "$patch")"
if [ "$mode" = build ] && [ -x "$out" ] && [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$want" ]; then
	echo "tsgo: $out is current"
	exit 0
fi
mkdir -p "$(dirname "$out")"
echo "tsgo: building $out" >&2
(cd "$cache/tsc" && CGO_ENABLED=0 go build -trimpath -o "$out.tmp" ./cmd/tsc)
mv "$out.tmp" "$out"
echo "$want" > "$stamp"
echo "tsgo: built $out"
