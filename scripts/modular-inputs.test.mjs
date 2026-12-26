import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, matchesGlob } from "node:path"
import test from "node:test"

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8")
const root = read("PACKAGE.ts")
const packages = read("packages/PACKAGE.ts")

function covers(source, group, inputs) {
  const body = source.split("const " + group + " = S.Filegroup({")[1].split("\n})")[0]
  const patterns = [...body.matchAll(/"([^"]+)"/g)].map(match => match[1])
  for (const file of inputs) assert.ok(patterns.some(pattern => matchesGlob(file, pattern)), group + " misses " + file)
}

test("docs-check tracks sync inputs, site configuration and the compiler used for views", () => {
  covers(root, "docs", ["package.json", "LICENSE", "docs/design/0.0.x-kernel-facts.json",
    "docs/design/src/000-intro.md", "docs/design/vips/README.md", "docs/user/inventory.md",
    "site/vibe.tmLanguage.json", "site/tsconfig.views.json"])
  assert.match(root, /const docsCheck = [^]*?data: \[docs, Packages\["compiler-sources"\]\]/)
  covers(packages, "compiler", ["compiler/core/index.mjs", "compiler/skills/vibelang/SKILL.md"])
})

test("packed-install and package tests track the template and shared test helpers", () => {
  assert.match(root, /const packedInstall = [^]*?data: \[S.file\("scripts\/e2e.sh"\), Packages\["compiler-sources"\], Packages\["starter-sources"\]\]/)
  covers(packages, "starter", ["create-vibelang/template/src/index.ts", "//scripts/testing/property.mjs",
    "//scripts/testing/property-slice.mjs"])
  covers(packages, "compiler", ["//scripts/release/npm-pack.mjs"])
})

test("retrying an older preview cannot replace the current main preview", () => {
  const workflow = read(".github/workflows/docs-preview.yml")
  const script = workflow.match(/id: freshness[^]*?run: \|\n([^]*?)\n      - name: Deploy/)[1]
  assert.match(workflow, /Deploy and verify[^\n]*\n +if: steps.freshness.outputs.current == 'true'/)
  const dir = mkdtempSync(join(tmpdir(), "docs-preview-"))
  try {
    mkdirSync(join(dir, "site/dist/public"), { recursive: true })
    let preview
    for (const [sha, main] of [["A", "A"], ["B", "B"], ["A", "B"]]) {
      const output = join(dir, "output")
      writeFileSync(output, "")
      writeFileSync(join(dir, "site/dist/public/preview-commit.txt"), sha)
      const run = spawnSync("sh", ["-ec", 'gh() { test "$2" = repos/example/commits/main && echo "$MAIN"; }\n' + script], {
        cwd: dir, env: { MAIN: main, GITHUB_REPOSITORY: "example", GITHUB_SHA: sha, GITHUB_OUTPUT: output }, encoding: "utf8"
      })
      assert.equal(run.status, 0, run.stderr)
      if (readFileSync(output, "utf8").trim() === "current=true") preview = sha
      assert.equal(preview, main)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
