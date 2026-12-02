#!/usr/bin/env node
// The example entry of vibelang.sh/languages, ingested from a built copy of the tweet fixture.
//
//   node scripts/lang-kit/languages-example.mjs           # rewrite the entry in site/languages.json and the page
//   node scripts/lang-kit/languages-example.mjs --check   # exit 1 when the committed entry differs
//
// The fixture in the repository is not built (its generated/ holds only language.json), so its package.json names
// none of the files a listing links. This copies the fixture to a scratch directory, runs `vibe-lang build` (the
// registry-field generator fills in skill, grammars, explainer, playground and the MCP command) and
// `vibe-lang health --write` (the badge), then ingests that package.json with
// `site/scripts/languages-docs.mjs --add <package.json> --example`. Nothing in the fixture directory is written.
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { scratchProject, tweetFixture } from "../../packages/lang-cli/test/support/testing.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const BIN = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const DOCS = join(ROOT, "site/scripts/languages-docs.mjs")
const REGISTRY = join(ROOT, "site/languages.json"), PAGE = join(ROOT, "site/src/pages/languages.mdx")

function run(args, cwd) {
  const r = spawnSync(process.execPath, args, { cwd, encoding: "utf8" })
  if (r.status !== 0) throw new Error(`${args.slice(1).join(" ")} exited ${r.status}\n${r.stdout}${r.stderr}`)
  return r.stdout
}

/** Builds a scratch copy of the tweet fixture and adds it as the example entry to `registry`, rewriting `page`. */
export function addExample({ registry = REGISTRY, page = PAGE } = {}) {
  const project = scratchProject({ from: tweetFixture() })
  try {
    run([BIN, "build"], project.root)
    run([BIN, "health", "--write"], project.root)
    return run([DOCS, "--add", join(project.root, "package.json"), "--example", "--registry", registry, "--page", page], ROOT)
  } finally { project.cleanup() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes("--check")) {
      const dir = mkdtempSync(join(tmpdir(), "vibelang-languages-example-"))
      try {
        const registry = join(dir, "languages.json")
        copyFileSync(REGISTRY, registry)
        addExample({ registry, page: join(dir, "languages.mdx") })
        const same = readFileSync(registry, "utf8") === readFileSync(REGISTRY, "utf8")
        console.log(same ? "languages-example: the committed example entry is current" : "languages-example: site/languages.json's example entry is stale; run node scripts/lang-kit/languages-example.mjs")
        process.exitCode = same ? 0 : 1
      } finally { rmSync(dir, { recursive: true, force: true }) }
    } else process.stdout.write(addExample())
  } catch (error) {
    console.error(`languages-example: ${error.message}`)
    process.exitCode = 1
  }
}
