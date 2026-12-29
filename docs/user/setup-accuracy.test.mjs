import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const root = fileURLToPath(new URL("./src/", import.meta.url))
const read = page => readFileSync(join(root, page), "utf8")
const pages = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = join(dir, entry.name)
  return entry.isDirectory() ? pages(path) : entry.name.endsWith(".md") ? [relative(root, path)] : []
})
const guides = pages(root).filter(page => page !== "setup/release-notes.md")

test("published examples have no pending headers", () => {
  const marker = /^[ \t]*\/\/ pending(?:-decision)?:/m
  assert.deepEqual(guides.filter(page => marker.test(read(page))), [])
})

test("published guides keep checkout automation and VibeLang quick fixes out of user instructions", () => {
  const internal = /\b(?:the (?:repository )?migrat(?:e|ion) flow|migration setup)\b|--route-bundled-imports|--emitted-project|\.vibelang\/toolchain-publication\.json/i
  const fix = /\beditor action\b|\bthe (?:fixer|repair) (?:writes|captures|preserves)\b|\bApply its repair\b/i
  assert.deepEqual(guides.filter(page => internal.test(read(page)) || fix.test(read(page))), [])
})

test("setup uses Bun 1.4.2 as the minimum when Bun is optional", () => {
  for (const page of ["013-getting-started.md", "getting-started/004-installation.md"]) {
    const text = read(page)
    assert.match(text, /1\.4\.2/, page)
    assert.doesNotMatch(text, /\b1\.4(?:\.[01])?`? or later\b/, page)
  }
})

test("modular onboarding matches the packaged TypeScript starter and compiler", () => {
  const starter = new URL("../../packages/create-vibelang/template/", import.meta.url)
  const { scripts } = JSON.parse(readFileSync(new URL("package.json", starter), "utf8"))
  const { compilerOptions } = JSON.parse(readFileSync(new URL("tsconfig.json", starter), "utf8"))
  const source = readFileSync(new URL("src/index.ts", starter), "utf8")
  const page = read("001-onboarding.md")
  assert.ok(page.includes(source.trim()))
  for (const command of [scripts.check, scripts.build, scripts.start]) assert.ok(page.includes(command))
  assert.equal(scripts.start, "node " + compilerOptions.outDir + "/index.js")
  const compiler = JSON.parse(readFileSync(new URL("../../packages/compiler/package.json", import.meta.url), "utf8"))
  assert.ok(read("setup.md").includes("TypeScript " + compiler.dependencies.typescript))
  for (const version of compiler.engines.node.match(/\d+\.\d+\.\d+/g)) assert.ok(read("setup.md").includes(version))
})

test("legacy installation and Devtools examples agree on their Vitest project", () => {
  const devtools = read("getting-started/012-devtools.md")
  const starter = read("getting-started/004-installation.md")
  const config = starter.match(/vibelang\(\{ project: "tsconfig\.test\.json" \}\)/)?.[0]
  assert.ok(config, "expected the starter to select its test project")
  assert.ok(devtools.includes(config), "the Devtools example must select the test project")
  assert.match(devtools, /vibelang\/oxlint/)
})

test("setup links distinguish the current compiler from the published 0.0.16 guides", () => {
  // These headings belong to the tagged guides. The current pages describe
  // the modular compiler and no longer contain these installation steps.
  const published = "https://github.com/smithersai/vibelang/blob/v0.0.16/docs/user/src/setup/"
  const sections = new Set([
    "existing-project.md#2-install-the-packages",
    "vibelang-cli.md#1-configure-tsconfigjson",
    "vibelang-cli.md#3-compile-a-first-module",
    "vibelang-cli.md#diagnostic-severities",
    "vibelang-cli.md#keep-the-sidecars-in-one-directory",
    "vibelang-cli.md#let-typescript-tools-read-vibe-modules",
    "vibelang-cli.md#lint-effect-code",
    "vibelang-cli.md#run-sources-with-bun",
  ])
  for (const page of pages(root)) {
    for (const [, href] of read(page).matchAll(/\]\(([^)\s]+\.md#[^)\s]+)\)/g)) {
      if (href.startsWith(published)) {
        assert.ok(sections.has(href.slice(published.length)), page + ": unknown release section " + href)
      } else if (!href.includes("://")) {
        const target = href.split("/").at(-1)
        assert.ok(!sections.has(target), page + ": link to the published guide for " + href)
      }
    }
  }
})
