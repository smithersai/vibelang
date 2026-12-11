#!/bin/sh
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
compiler=${VIBELANG:-"$here/../../packages/compiler/bin/vibelang"}
project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT
mkdir -p "$project/node_modules/.bin" "$project/src"
ln -s "$compiler" "$project/node_modules/.bin/vibelang"
echo '{"compilerOptions":{"module":"NodeNext","strict":true},"include":["src"]}' > "$project/tsconfig.json"
echo '{"plugins":[]}' > "$project/vibe.config.json"
echo 'export const n: number = "oops"' > "$project/src/main.vibe"
nvim --clean --headless -l "$here/filetype.test.lua" "$here/vibelang.lua"
nvim --clean --headless -l "$here/test.lua" "$project" "$here/vibelang.lua"
