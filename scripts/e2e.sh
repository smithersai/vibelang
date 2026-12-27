#!/bin/sh
# Exercise the two packed development packages from a clean consumer project.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
core=$(npm pack "$root/packages/compiler" --silent)
starter=$(npm pack "$root/packages/create-vibelang" --silent)
npm install --prefix tools --no-audit --no-fund "./$starter"
VIBELANG_PACKED_STARTER="tools/node_modules/create-vibelang/bin/create-vibelang.mjs" \
  node --test "$root/packages/create-vibelang/test/starter-regressions.test.mjs"
node tools/node_modules/create-vibelang/bin/create-vibelang.mjs app --no-install
cd app
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const pkg = JSON.parse(fs.readFileSync('package.json'))
assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [])
assert.deepEqual(Object.keys(pkg.devDependencies), ['vibelang'])
assert.equal(fs.existsSync('vibe.config.json'), false)
JS
npm install --save-dev --no-fund --no-audit "../$core"
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const lock = JSON.parse(fs.readFileSync('package-lock.json'))
for (const path of Object.keys(lock.packages)) {
  assert.doesNotMatch(path, /node_modules\/(?:effect|@effect\/[^/]+|@smthrs\/[^/]+|vibelang-(?:runtime|effect|proofs|smithers))$/)
}
JS
# Type-check and execute the same consumer through both package conditions.
cat >src/probe.cts <<'TS'
import { definePlugin, transformSource } from "vibelang"
const plugin = definePlugin({
  name: "probe", forms: ["TOKEN"],
  transform({ source }) {
    const start = source.indexOf("TOKEN")
    return { edits: [{ start, end: start + 5, text: "42" }] }
  }
})
const result = transformSource("input.ts", "let value = TOKEN", [{ plugin }])
console.log(result.source, result.originalPosition(result.source.length, true))
TS
cp src/probe.cts src/probe.mts
printf '%s\n' 'await import("vibelang/register")' >>src/probe.mts
npm run check
npm run build
for consumer in dist/probe.cjs dist/probe.mjs; do
  output=$(node "$consumer")
  test "$output" = "let value = 42 17"
done
output=$(npm run --silent start)
test "$output" = 'Hello, world!'
output=$(node node_modules/vibelang/bin/vibelang run src/index.ts)
test "$output" = 'Hello, world!'
output=$(node --import vibelang/register src/index.ts)
test "$output" = 'Hello, world!'
printf '%s\n' 'export const broken: number = "wrong"' >>src/index.ts
if npm run check >diagnostics.txt 2>&1; then
  echo 'Expected an assignment error' >&2
  exit 1
fi
grep -F 'TS2322' diagnostics.txt
printf '%s\n' 'PASS packed starter, isolated dependencies, type checks, build and both runtime entry points'
