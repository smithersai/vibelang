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
// extensions, and in the README's alpha notice; gives vibelang-typescript its 7.1.<patch>; opens the VS Code
// changelog's <version> section; folds docs/user/changes/ into the release
// notes; and drops "(unreleased)" from their <version> heading. Release history
// (notes, changelog entries, "Implemented in" rows) keeps the versions it names.
//
// A bump is all or nothing (prepare-transaction.mjs). If a run is killed, delete
// the .vibelang-prepare.lock it left and run the same command again: it rolls
// the half-made bump back before it starts.
import { typescriptShimPatch } from "../../docs/tools/release-docs.mjs"
import { assembleReleaseNotes, changesDir, notesPath, readChanges } from "../../docs/tools/release-changes.mjs"
import { compareVersions } from "./plan.mjs"
import { apply, claim, recover } from "./prepare-transaction.mjs"
import { closeSync, existsSync, openSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
// Names of the packages a release publishes or pins: vibelang, vibelang-*, create-vibelang, @smthrs/cli-win32-*, @vibelang/*.
const family = String.raw`(?:(?:create-)?vibelang(?:-[a-z0-9-]+)?|@smthrs\/cli-win32-[a-z0-9]+|@vibelang\/[a-z0-9-]+)`

/**
 * Moves the checkout at `root` from its compiler version to `version`.
 * A bump that was killed part-way is rolled back first, so the same command
 * can simply be run again.
 * @param {string} root
 * @param {string} version
 * @param {(path: string) => void} [onWrite] called before each file is written
 * @returns {{ from: string, to: string, files: string[], folded: number, recovered: number }}
 * @throws {Error} when another prepare holds the checkout, `version` is not
 *   ahead of the current version, or the release notes have no
 *   `## <version> (unreleased)` section to finalize.
 */
export function prepare(root, version, onWrite) {
  // Two runs that both read the old version before either writes would both
  // bump, and the loser's rollback would undo the winner. The lock serializes
  // them; the second then reads the new version and refuses.
  const lock = join(root, lockName)
  let held
  try { held = openSync(lock, "wx") } catch (error) {
    if (error.code === "EEXIST") throw new Error(`prepare: another prepare holds ${lock}; delete it if no prepare is running`)
    throw error
  }
  try {
    const undone = recover(root)
    return { ...prepareLocked(root, version, onWrite), recovered: undone.restored.length + undone.returned.length }
  } finally { closeSync(held); rmSync(lock, { force: true }) }
}

/** The file prepare creates exclusively at the checkout root while it runs. */
export const lockName = ".vibelang-prepare.lock"
const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/

function prepareLocked(root, version, onWrite) {
  const identityPath = "typescript/tsc/internal/vibelang/identity.go"
  const from = /^const Version = "([^"]+)"$/m.exec(read(root, identityPath))?.[1]
  if (!from) throw new Error(identityPath + ": no Version constant")
  if (!release.test(version) || compareVersions(version, from) <= 0) throw new Error(`prepare: ${version} is not a release ahead of ${from}`)
  const heading = new RegExp(String.raw`^## ${escape(version)} \(unreleased\)$`, "m")
  if (!heading.test(read(root, notesPath))) throw new Error(`${notesPath}: no "## ${version} (unreleased)" section to finalize`)
  try {
    // The change entries are claimed before they are read, and every edit is
    // planned in memory, so a malformed file stops the bump before it writes.
    const changes = readChanges(claim(root, changesDir, ["README.md"]))
    const planned = new Map()
    const plan = (path, change) => {
      if (!existsSync(join(root, path))) return
      const before = planned.get(path)?.after ?? read(root, path), after = change(before)
      if (after !== before) planned.set(path, { before: planned.get(path)?.before ?? before, after })
      return after
    }
    planVersions(root, plan, from, version)
    plan(notesPath, text => assembleReleaseNotes(text, changes).replace(heading, `## ${version}`))
    apply(root, planned, onWrite)
    return { from, to: version, files: [...planned.keys()], folded: changes.length }
  } catch (error) {
    try { recover(root) } catch (failure) { error.message += "; the rollback failed too (" + failure.message + "), rerun prepare to finish it" }
    throw error
  }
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
  // The Effect UI guide's manual-install package.json always names the release being made.
  plan("docs/user/src/setup/effect-ui.md", text => text.replace(new RegExp(String.raw`("${family}"\s*:\s*")\d+\.\d+\.\d+(")`, "g"), `$1${version}$2`))
  plan("README.md", text => text.replace(/^(> Vibe )\d+\.\d+\.\d+( is in early alpha\.)/m, `$1${version}$2`))
  plan("docs/user/src/setup/alpha.md", text => text.replace(new RegExp(String.raw`^Vibe ${old} \(published`, "m"), `Vibe ${version} (published`))
}

// lockPins sets each release-family pin in each dependency section of a
// bun.lock's root workspace to the value the same section of the (already
// planned) manifest gives it, so a pin a past bump missed catches up. Other
// workspaces and the resolved "packages" entries keep their versions.
function lockPins(manifest) {
  return text => {
    const { start, end } = rootWorkspace(text)
    const workspace = text.slice(start, end).replace(/("(dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:\s*\{)([^}]*)(\})/g,
      (_, head, section, body, tail) => head + body.replace(new RegExp(String.raw`("(${family})"\s*:\s*")([^"]*)(")`, "g"),
        (match, before, name, _, after) => typeof manifest[section]?.[name] === "string" ? before + manifest[section][name] + after : match) + tail)
    return text.slice(0, start) + workspace + text.slice(end)
  }
}

// rootWorkspace returns the body of the "" member of a bun.lock's "workspaces"
// object, wherever it stands among the other workspaces.
function rootWorkspace(text) {
  const open = /"workspaces"\s*:\s*\{/.exec(text)
  const member = /[\s,]*("(?:[^"\\]|\\.)*")\s*:\s*\{/y
  for (let at = open ? open.index + open[0].length : text.length; ;) {
    member.lastIndex = at
    const key = member.exec(text)
    if (!key) throw new Error('prepare: a bun.lock has no root ("") workspace to pin')
    const start = member.lastIndex, end = closing(text, start)
    if (key[1] === '""') return { start, end }
    at = end + 1
  }
}

// closing returns the index of the brace that closes the object whose body
// starts at `start`, skipping braces inside strings.
function closing(text, start) {
  let depth = 1
  for (let at = start; at < text.length; at++) {
    const char = text[at]
    if (char === '"') { at++; while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1 }
    else if (char === "{") depth++
    else if (char === "}" && --depth === 0) return at
  }
  throw new Error("prepare: a bun.lock root workspace has no closing brace")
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
      if (result.recovered) console.log(`prepare: rolled back an interrupted bump first (${result.recovered} files)`)
      console.log(`prepare: ${result.from} -> ${result.to} in ${result.files.length} files; folded ${result.folded} change entries`)
      console.log("prepare: next, (cd .smithers && bun run docs:generate), then bun run docs:check")
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  }
}
