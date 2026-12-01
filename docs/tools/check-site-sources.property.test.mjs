// Property tests for two races the site freshness check once had with a
// contributor who saves a file while it runs:
//
//   1. check-site-sources.mjs regenerated the site inside the checkout and
//      "restored" it afterwards, deleting a page saved meanwhile and writing
//      old bytes over an edited one.
//   2. docs-freshness-generated.test.mjs planted its drift in the checkout's
//      own alpha.md and put the old contents back in a `finally`.
//
// Each run generates a small checkout, the saves (which file, what bytes,
// create, overwrite or delete) and the moment each lands while the generator
// runs. The generator is a stub `bun` on PATH, so a run costs a shell, not a
// site build. Afterwards the checkout must hold exactly the contributor's
// bytes.
import assert from "node:assert/strict"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { checkProperty } from "../../scripts/testing/property.mjs"
import { checkSiteSources, difference } from "./check-site-sources.mjs"

const require = createRequire(new URL("../../packages/runtime/package.json", import.meta.url))
const fc = require("fast-check")
const env = { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261130" }
const here = dirname(fileURLToPath(import.meta.url))
const command = "node --test docs/tools/check-site-sources.property.test.mjs"
const sidebar = "export default []\n"
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"

// The stub generator: every docs/user/src/setup/<name>.md becomes
// site/src/pages/setup/<name>.mdx, and pages without a source go. It runs in
// whatever directory the check starts it in, which is the point.
const generate = [
  ["rm -rf site/src/pages"],
  [
    "mkdir -p site/src/pages/setup",
    "for f in docs/user/src/setup/*.md; do [ -f \"$f\" ] || continue; b=${f##*/}; cp \"$f\" \"site/src/pages/setup/${b%.md}.mdx\"; done",
    "printf 'export default []\\n' > site/sidebar.ts"
  ]
]

const name = fc.constantFrom("alpha", "beta", "gamma", "planted-orphan", "my-new-page")
const text = fc.string({ maxLength: 40 }).map(body => body + "\n")
const save = fc.record({
  path: fc.oneof(
    name.map(page => `site/src/pages/setup/${page}.mdx`),
    name.map(page => `docs/user/src/setup/${page}.md`),
    fc.constantFrom("site/sidebar.ts", "README.md")
  ),
  bytes: fc.option(text, { nil: undefined }),
  moment: fc.integer({ min: 0, max: generate.length })
})
const saves = fc.array(save, { minLength: 1, maxLength: 4 })

/** A stub `bun` in a new directory. It runs the plan the test writes beside it. */
function stubGenerator() {
  const directory = mkdtempSync(join(tmpdir(), "site-sources-stub-"))
  writeFileSync(join(directory, "bun"), "#!/bin/sh\n. \"$(dirname \"$0\")/plan.sh\"\n")
  chmodSync(join(directory, "bun"), 0o755)
  return directory
}

/** Writes the plan: the generator's steps, with each save landing in `checkout` at its moment. */
function plan(stub, checkout, edits, status = 0) {
  const lines = []
  for (let moment = 0; moment <= generate.length; moment++) {
    for (const [index, edit] of edits.entries()) {
      if (edit.moment !== moment) continue
      const target = join(checkout, edit.path)
      if (edit.bytes === undefined) lines.push(`rm -f ${quote(target)}`)
      else {
        writeFileSync(join(stub, "save-" + index), edit.bytes)
        lines.push(`mkdir -p ${quote(dirname(target))}`, `cp ${quote(join(stub, "save-" + index))} ${quote(target)}`)
      }
    }
    lines.push(...(generate[moment] ?? []))
  }
  writeFileSync(join(stub, "plan.sh"), lines.join("\n") + `\nexit ${status}\n`)
}

/** The checkout as the contributor must find it: `files` with the saves applied in the order they landed. */
function afterSaves(files, edits) {
  const expected = new Map(files)
  for (const edit of [...edits].sort((left, right) => left.moment - right.moment)) {
    if (edit.bytes === undefined) expected.delete(edit.path)
    else expected.set(edit.path, edit.bytes)
  }
  return expected
}

function writeTree(root, files) {
  for (const [path, content] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

/** Every file under root, by path, with its text. */
function readTree(root, directory = "") {
  const files = new Map()
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = directory ? directory + "/" + entry.name : entry.name
    if (entry.isDirectory()) for (const [inner, content] of readTree(root, path)) files.set(inner, content)
    else files.set(path, readFileSync(join(root, path), "utf8"))
  }
  return files
}

const sorted = files => [...files].sort(([left], [right]) => left < right ? -1 : 1)

/** Runs body with the stub generator first on PATH. Body is synchronous, so nothing else sees the changed PATH. */
function withGenerator(stub, body) {
  const path = process.env.PATH
  process.env.PATH = stub + delimiter + path
  try { return body() } finally { process.env.PATH = path }
}

test("the site check leaves every file a contributor saves while it runs", { timeout: 120_000 }, async () => {
  const stub = stubGenerator()
  try {
    await checkProperty(fc, {
      name: "SiteCheckKeepsConcurrentSaves",
      rule: "check-site-sources.mjs only reads the checkout: a file created, edited or deleted there while the generator runs is exactly as the contributor left it.",
      command, env, numRuns: 200,
      arbitrary: fc.record({
        pages: fc.uniqueArray(fc.constantFrom("alpha", "beta", "gamma"), { minLength: 1 }),
        drifted: fc.option(text, { nil: undefined }),
        orphan: fc.boolean(),
        edits: saves
      }),
      check({ pages, drifted, orphan, edits }) {
        const files = new Map([["README.md", "# Fixture\n"], ["site/sidebar.ts", sidebar]])
        for (const page of pages) {
          files.set(`docs/user/src/setup/${page}.md`, `# ${page}\n`)
          files.set(`site/src/pages/setup/${page}.mdx`, `# ${page}\n`)
        }
        const generated = new Map([...files].filter(([path]) => path.startsWith("site/")))
        if (drifted !== undefined) files.set(`site/src/pages/setup/${pages[0]}.mdx`, `# ${pages[0]}\n` + drifted)
        if (orphan) files.set("site/src/pages/setup/orphan.mdx", "# No source\n")
        const checkout = mkdtempSync(join(tmpdir(), "site-sources-checkout-"))
        try {
          writeTree(checkout, files)
          plan(stub, checkout, edits)
          const stale = withGenerator(stub, () => checkSiteSources(checkout))
          const expected = afterSaves(files, edits)
          assert.deepEqual(sorted(readTree(checkout)), sorted(expected), "the checkout holds the contributor's saves and nothing else changed")
          const bytes = tree => new Map([...tree].filter(([path]) => path.startsWith("site/")).map(([path, content]) => [path, Buffer.from(content)]))
          assert.deepEqual(stale, difference(bytes(expected), bytes(generated)), "stale pages are the checkout's, compared with what its sources generate")
        } finally {
          rmSync(checkout, { recursive: true, force: true })
        }
      }
    })
  } finally {
    rmSync(stub, { recursive: true, force: true })
  }
})

/**
 * A checkout that holds copies of the site check and its planted-drift test.
 * Both find "the repository" from their own location, so the copies treat this
 * checkout as the live one. The copy of the test registers its tests with a
 * recorder instead of node:test, so each can be called.
 */
async function plantedDriftTests(checkout) {
  const tools = join(checkout, "docs/tools")
  mkdirSync(tools, { recursive: true })
  cpSync(join(here, "check-site-sources.mjs"), join(tools, "check-site-sources.mjs"))
  const source = readFileSync(join(here, "docs-freshness-generated.test.mjs"), "utf8")
  const recorded = source.replace('import test from "node:test"', 'import test from "./recorded-tests.mjs"')
  assert.notEqual(recorded, source, "docs-freshness-generated.test.mjs imports test from node:test")
  writeFileSync(join(tools, "docs-freshness-generated.test.mjs"), recorded)
  writeFileSync(join(tools, "recorded-tests.mjs"), "export const tests = []\nexport default function test(name, ...rest) { tests.push({ name, body: rest.at(-1) }) }\n")
  await import(pathToFileURL(join(tools, "docs-freshness-generated.test.mjs")).href)
  const { tests } = await import(pathToFileURL(join(tools, "recorded-tests.mjs")).href)
  return tests.filter(({ body }) => String(body).includes("checkSiteSources"))
}

test("the planted-drift test leaves every file a contributor saves while it runs", { timeout: 120_000 }, async () => {
  const stub = stubGenerator()
  const checkout = mkdtempSync(join(tmpdir(), "planted-drift-checkout-"))
  try {
    const tests = await plantedDriftTests(checkout)
    assert.ok(tests.length >= 1, "docs-freshness-generated.test.mjs has a test that runs checkSiteSources")
    const tools = readTree(checkout)
    await checkProperty(fc, {
      name: "PlantedDriftKeepsConcurrentSaves",
      rule: "docs-freshness-generated.test.mjs plants its drift in a temporary copy: whatever a contributor saves in the checkout while it runs, alpha.md included, stays, also when the generator fails.",
      command, env, numRuns: 200,
      arbitrary: fc.record({
        others: fc.subarray(["beta", "gamma"]),
        edits: saves,
        // Bias the saves to the page the test plants its sentence in.
        alpha: fc.option(fc.record({ bytes: text, moment: fc.integer({ min: 0, max: generate.length }) }), { nil: undefined }),
        status: fc.constantFrom(0, 0, 0, 1),
        which: fc.nat()
      }),
      check({ others, edits, alpha, status, which }) {
        const all = alpha ? [...edits, { path: "docs/user/src/setup/alpha.md", ...alpha }] : edits
        const files = new Map([...tools, ["README.md", "# Fixture\n"], ["site/sidebar.ts", sidebar]])
        for (const page of ["alpha", ...others]) {
          files.set(`docs/user/src/setup/${page}.md`, `# ${page}\n`)
          files.set(`site/src/pages/setup/${page}.mdx`, `# ${page}\n`)
        }
        for (const directory of ["site", "docs/user", "README.md"]) rmSync(join(checkout, directory), { recursive: true, force: true })
        writeTree(checkout, files)
        plan(stub, checkout, all, status)
        const planted = tests[which % tests.length]
        let failure
        try { withGenerator(stub, () => planted.body()) } catch (error) { failure = error }
        assert.deepEqual(sorted(readTree(checkout)), sorted(afterSaves(files, all)), `"${planted.name}" leaves the checkout to the contributor`)
        // The stub is a faithful enough generator that the real test passes on it.
        if (status === 0) assert.equal(failure, undefined, `"${planted.name}" passes with the stub generator`)
        else assert.match(String(failure), /build-docs\.ts --sources failed/)
      }
    })
    assert.ok(existsSync(join(checkout, "docs/tools/check-site-sources.mjs")) && statSync(checkout).isDirectory())
  } finally {
    rmSync(checkout, { recursive: true, force: true })
    rmSync(stub, { recursive: true, force: true })
  }
})
