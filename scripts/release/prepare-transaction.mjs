// The file transaction behind prepare.mjs. A bump edits dozens of files and
// consumes the change entries; this module makes that all-or-nothing, also
// across a killed process:
//
//   claim    renames each change entry into the staging directory, so the bytes
//            the bump folds are the bytes it later deletes. A save that lands at
//            the entry's original path afterwards is a new file and survives.
//   apply    records every planned file's old and new text in the journal
//            before the first write, writes each file by rename, then commits by
//            renaming the staging directory away.
//   recover  undoes a transaction that did not commit: files the bump wrote get
//            their old text back and claimed entries return to their paths.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

/** The directory, at the checkout root, that holds a bump in progress. */
export const stagingName = ".vibelang-prepare"
const committedName = stagingName + ".done"
const claimed = root => join(root, stagingName, "claimed")
const journal = root => join(root, stagingName, "journal.json")

/**
 * Moves the regular files of `root/dir` (except those `keep` names) into the
 * staging directory.
 * @returns {string} a root that mirrors `dir`, holding only the claimed files
 * @throws {Error} when an entry of `dir` is not a regular file
 */
export function claim(root, dir, keep = []) {
  const target = join(claimed(root), dir)
  mkdirSync(target, { recursive: true })
  if (!existsSync(join(root, dir))) return claimed(root)
  const entries = readdirSync(join(root, dir), { withFileTypes: true })
  for (const entry of entries) if (!entry.isFile()) throw new Error(dir + "/" + entry.name + ": expected a regular file")
  for (const entry of entries) if (!keep.includes(entry.name)) renameSync(join(root, dir, entry.name), join(target, entry.name))
  return claimed(root)
}

/**
 * Writes the planned files and commits, which discards the claimed entries.
 * A failure or a kill at any point leaves a transaction `recover` undoes.
 * @param {string} root
 * @param {Map<string, { before: string, after: string }>} planned root-relative paths
 * @param {(path: string) => void} [onWrite] called before each file is written
 */
export function apply(root, planned, onWrite = () => {}) {
  mkdirSync(join(root, stagingName), { recursive: true })
  const scratch = join(root, stagingName, "write")
  writeFileSync(scratch, JSON.stringify([...planned].map(([path, texts]) => ({ path, ...texts }))))
  renameSync(scratch, journal(root))
  for (const [path, { after }] of planned) {
    onWrite(path)
    writeFileSync(scratch, after, { mode: statSync(join(root, path)).mode })
    renameSync(scratch, join(root, path))
  }
  renameSync(join(root, stagingName), join(root, committedName))
  rmSync(join(root, committedName), { recursive: true, force: true })
}

/**
 * Undoes a transaction that did not commit, and clears one that did.
 * A file that no longer holds the text the bump wrote is left as it is, and a
 * claimed entry whose path holds a newer file gives way to that file.
 * @returns {{ restored: string[], returned: string[] }} root-relative paths
 */
export function recover(root) {
  rmSync(join(root, committedName), { recursive: true, force: true })
  const restored = [], returned = []
  if (!existsSync(join(root, stagingName))) return { restored, returned }
  if (existsSync(journal(root))) {
    const scratch = join(root, stagingName, "restore")
    for (const { path, before, after } of JSON.parse(readFileSync(journal(root), "utf8"))) {
      const target = join(root, path)
      if (!existsSync(target) || readFileSync(target, "utf8") !== after) continue
      writeFileSync(scratch, before, { mode: statSync(target).mode })
      renameSync(scratch, target)
      restored.push(path)
    }
  }
  for (const path of files(claimed(root))) {
    if (existsSync(join(root, path))) continue
    mkdirSync(dirname(join(root, path)), { recursive: true })
    renameSync(join(claimed(root), path), join(root, path))
    returned.push(path)
  }
  rmSync(join(root, stagingName), { recursive: true, force: true })
  return { restored, returned }
}

function files(root, dir = "") {
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? files(root, join(dir, entry.name)) : [join(dir, entry.name)])
}
