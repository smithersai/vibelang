#!/usr/bin/env node
// prepare writes the hand-maintained half of a release bump, the way the
// 0.0.15 and 0.0.16 bumps were made, so the bump can be made again on top of
// whatever has landed since:
//
//   node scripts/release/prepare.mjs <version>
//   (cd .smithers && bun run docs:generate)   # docs, site pages and example pins follow
//
// It moves every occurrence of the current compiler version (identity.go) to
// <version> in the compiler identity, the package manifests and their
// lockfiles' workspace pins, the starter templates, the examples and the editor
// extensions; gives vibelang-typescript its 7.1.<patch>; opens the VS Code
// changelog's <version> section; folds docs/user/changes/ into the release
// notes; and drops "(unreleased)" from their <version> heading. Release history
// (notes, changelog entries, "Implemented in" rows) keeps the versions it names.
import { typescriptShimPatch } from "../../docs/tools/release-docs.mjs"
import { foldChanges, notesPath } from "../../docs/tools/release-changes.mjs"
import { compareVersions } from "./plan.mjs"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
// Names of the packages a release publishes or pins: vibelang, vibelang-*, create-vibelang, @smthrs/cli-win32-*, @vibelang/*.
const family = String.raw`(?:(?:create-)?vibelang(?:-[a-z0-9-]+)?|@smthrs\/cli-win32-[a-z0-9]+|@vibelang\/[a-z0-9-]+)`

/**
 * Moves the checkout at `root` from its compiler version to `version`.
 * @returns {{ from: string, to: string, files: string[], folded: number }}
 * @throws {Error} when `version` is not ahead of the current version, or the
 *   release notes have no `## <version> (unreleased)` section to finalize.
 */
export function prepare(root, version) {
  const identityPath = "typescript/tsc/internal/vibelang/identity.go"
  const from = /^const Version = "([^"]+)"$/m.exec(read(root, identityPath))?.[1]
  if (!from) throw new Error(identityPath + ": no Version constant")
  if (!/^\d+\.\d+\.\d+$/.test(version) || compareVersions(version, from) <= 0) throw new Error(`prepare: ${version} is not a release ahead of ${from}`)
  const heading = new RegExp(String.raw`^## ${escape(version)} \(unreleased\)$`, "m")
  if (!heading.test(read(root, notesPath))) throw new Error(`${notesPath}: no "## ${version} (unreleased)" section to finalize`)
  const old = escape(from)
  const pins = text => text.replace(new RegExp(String.raw`("${family}"\s*:\s*")${old}(")`, "g"), `$1${version}$2`)
  const files = []
  const edit = (path, change) => {
    if (!existsSync(join(root, path))) return
    const before = read(root, path), after = change(before)
    if (after !== before) { writeFileSync(join(root, path), after); files.push(path) }
  }
  edit(identityPath, text => text.replaceAll(from, version))
  for (const name of list(root, "packages")) {
    const shim = name === "typescript-shim"
    edit(`packages/${name}/package.json`, text => pins(text).replace(
      shim ? /("version"\s*:\s*")\d+\.\d+\.\d+(")/ : new RegExp(String.raw`("version"\s*:\s*")${old}(")`),
      (_, open, close) => open + (shim ? shimVersion(text, version) : version) + close))
    edit(`packages/${name}/bun.lock`, pins)
  }
  for (const dir of ["templates", "examples"]) for (const name of list(root, dir)) edit(`${dir}/${name}/package.json`, pins)
  edit("editors/vscode/package.json", text => text.replace(new RegExp(String.raw`("version"\s*:\s*")${old}(")`), `$1${version}$2`))
  for (const path of ["editors/zed/Cargo.toml", "editors/zed/extension.toml", "editors/zed/README.md"]) {
    edit(path, text => text.replace(new RegExp(String.raw`^(version = ")${old}(")`, "m"), `$1${version}$2`))
  }
  edit("editors/vscode/CHANGELOG.md", text => text.includes(`\n## ${version}\n`) ? text : text.replace(/\n## /,
    `\n## ${version}\n\n- Updated language server integration for Vibe ${version}; the [Vibe ${version} release notes](https://vibelang.sh/setup/release-notes) list the language and tooling changes.\n\n## `))
  edit("docs/user/src/setup/alpha.md", text => text.replace(new RegExp(String.raw`^Vibe ${old} \(published`, "m"), `Vibe ${version} (published`))
  const folded = foldChanges(root).length
  edit(notesPath, text => text.replace(heading, `## ${version}`))
  return { from, to: version, files, folded }
}

function shimVersion(text, version) {
  const [major, minor] = JSON.parse(text).version.split(".")
  return [major, minor, typescriptShimPatch(version)].join(".")
}

function read(root, path) {
  return readFileSync(join(root, path), "utf8")
}

function list(root, dir) {
  return existsSync(join(root, dir)) ? readdirSync(join(root, dir), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort() : []
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [version, ...rest] = process.argv.slice(2)
  if (!version || rest.length) {
    console.error("usage: node scripts/release/prepare.mjs <version>")
    process.exitCode = 2
  } else {
    try {
      const result = prepare(fileURLToPath(new URL("../../", import.meta.url)), version)
      console.log(`prepare: ${result.from} -> ${result.to} in ${result.files.length} files; folded ${result.folded} change entries`)
      console.log("prepare: next, (cd .smithers && bun run docs:generate), then bun run docs:check")
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  }
}
