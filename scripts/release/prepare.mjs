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
import { assembleReleaseNotes, changesDir, notesPath, readChanges } from "../../docs/tools/release-changes.mjs"
import { compareVersions } from "./plan.mjs"
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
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
  // Every edit is planned in memory first, so a malformed file stops the bump
  // before it writes anything.
  const changes = readChanges(root)
  const planned = new Map()
  const plan = (path, change) => {
    if (!existsSync(join(root, path))) return
    const before = planned.get(path)?.after ?? read(root, path), after = change(before)
    if (after !== before) planned.set(path, { before: planned.get(path)?.before ?? before, after })
    return after
  }
  planVersions(root, plan, from, version)
  plan(notesPath, text => assembleReleaseNotes(text, changes).replace(heading, `## ${version}`))
  const removed = changes.map(change => ({ path: join(root, changesDir, change.name), text: read(root, join(changesDir, change.name)) }))
  apply(root, planned, removed)
  return { from, to: version, files: [...planned.keys()], folded: changes.length }
}

// planVersions plans the version moves outside the release notes.
function planVersions(root, plan, from, version) {
  const old = escape(from)
  const pins = text => text.replace(new RegExp(String.raw`("${family}"\s*:\s*")${old}(")`, "g"), `$1${version}$2`)
  plan("typescript/tsc/internal/vibelang/identity.go", text => text.replaceAll(from, version))
  for (const name of list(root, "packages")) {
    const shim = name === "typescript-shim", manifest = `packages/${name}/package.json`
    const planned = plan(manifest, text => pins(text).replace(
      shim ? /("version"\s*:\s*")\d+\.\d+\.\d+(")/ : new RegExp(String.raw`("version"\s*:\s*")${old}(")`),
      (_, open, close) => open + (shim ? shimVersion(text, version) : version) + close))
    if (planned !== undefined) plan(`packages/${name}/bun.lock`, lockPins(JSON.parse(planned)))
  }
  for (const dir of ["templates", "examples"]) for (const name of list(root, dir)) plan(`${dir}/${name}/package.json`, pins)
  plan("editors/vscode/package.json", text => text.replace(new RegExp(String.raw`("version"\s*:\s*")${old}(")`), `$1${version}$2`))
  for (const path of ["editors/zed/Cargo.toml", "editors/zed/extension.toml", "editors/zed/README.md"]) {
    plan(path, text => text.replace(new RegExp(String.raw`^(version = ")${old}(")`, "m"), `$1${version}$2`))
  }
  plan("editors/vscode/CHANGELOG.md", text => text.includes(`\n## ${version}\n`) ? text : text.replace(/\n## /,
    `\n## ${version}\n\n- Updated language server integration for Vibe ${version}; the [Vibe ${version} release notes](https://vibelang.sh/setup/release-notes) list the language and tooling changes.\n\n## `))
  plan("docs/user/src/setup/alpha.md", text => text.replace(new RegExp(String.raw`^Vibe ${old} \(published`, "m"), `Vibe ${version} (published`))
}

// lockPins sets each release-family workspace pin in a bun.lock to the value
// the (already planned) manifest gives it, so a pin a past bump missed catches
// up. Resolved "packages" entries keep the versions they resolved.
function lockPins(manifest) {
  const wanted = Object.assign({}, ...["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].map(key => manifest[key] ?? {}))
  return text => {
    const split = text.indexOf('\n  "packages"')
    const head = split < 0 ? text : text.slice(0, split)
    const pinned = head.replace(new RegExp(String.raw`("(${family})"\s*:\s*")([^"]*)(")`, "g"),
      (match, open, name, _, close) => typeof wanted[name] === "string" ? open + wanted[name] + close : match)
    return pinned + (split < 0 ? "" : text.slice(split))
  }
}

/**
 * Writes the planned files, then removes the folded change entries. If any
 * step fails it restores every file it touched, so a retry starts clean.
 * @param {string} root
 * @param {Map<string, { before: string, after: string }>} planned root-relative paths
 * @param {{ path: string, text: string }[]} removed absolute paths
 */
export function apply(root, planned, removed) {
  const done = []
  try {
    for (const [path, { before, after }] of planned) { done.push([path, () => writeFileSync(join(root, path), before)]); writeFileSync(join(root, path), after) }
    for (const { path, text } of removed) { done.push([path, () => writeFileSync(path, text)]); rmSync(path) }
  } catch (error) {
    const unrestored = []
    for (const [path, undo] of done.reverse()) try { undo() } catch { unrestored.push(path) }
    if (unrestored.length) error.message += "; could not restore " + unrestored.join(", ")
    throw error
  }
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

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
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
