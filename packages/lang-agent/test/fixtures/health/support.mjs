// Shared by the health-*.test.mjs files and scripts/lang-kit/proof/health.mjs: built scratch copies of the two fixture
// languages, the seeded claims of seeded.json, and a fixed extension list so results do not depend on which kit
// packages other work happens to have installed.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { build, kitContext, loadExtensions, loadLanguage } from "vibelang-lang-cli"
import { captureIo, fixtures, scratchProject } from "vibelang-lang-cli/testing"

export const HERE = dirname(fileURLToPath(import.meta.url))
export const EXTENSIONS = ["vibelang-lang-code", "vibelang-lang-ontology", "vibelang-lang-grammar", "skill"]
export const DOMAIN_COMMANDS = ["draft", "lint", "schedule add", "publish-due", "daemon", "post", "tweets import", "voice derive", "deck", "prompt"]
export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))

/** A scratch copy of a fixture language (`tweet` or `eth`), with `overlay` (a directory) copied over it. */
export async function copy(fixture, options = {}) {
  const p = scratchProject({ from: fixtures()[fixture] })
  if (options.overlay) cpSync(options.overlay, p.root, { recursive: true })
  const extensions = (await loadExtensions(p.root)).filter((e) => (options.extensions ?? EXTENSIONS).includes(e.id))
  const missing = (options.extensions ?? EXTENSIONS).filter((id) => !extensions.some((e) => e.id === id))
  if (missing.length) throw new Error(`extensions not installed: ${missing.join(", ")} (run sh scripts/lang-kit/install.sh)`)
  const self = {
    root: p.root, extensions, cleanup: p.cleanup,
    async load() {
      const loaded = await loadLanguage({ cwd: p.root })
      return { loaded, context: await kitContext(loaded, { extensions }) }
    },
    async build() {
      const { loaded, context } = await self.load(), io = captureIo(p.root)
      const r = await build({ loaded, io, ...context }, { write: true })
      return { ...r, stderr: io.err.join("") }
    },
    read: (file) => readFileSync(join(p.root, file), "utf8"),
    write: (file, text) => (mkdirSync(dirname(join(p.root, file)), { recursive: true }), writeFileSync(join(p.root, file), text)),
  }
  if (options.build !== false) await self.build()
  return self
}

/** Replaces `from` with `to` exactly once in a file of the copy; throws when `from` does not occur exactly once. */
export function replaceOnce(project, file, from, to) {
  const text = project.read(file), parts = text.split(from)
  if (parts.length !== 2) throw new Error(`${file}: expected exactly one occurrence of ${JSON.stringify(from)}, found ${parts.length - 1}`)
  project.write(file, parts.join(to))
}

export const seed = (project, claims) => claims.forEach((c) => replaceOnce(project, c.file, c.seed.replace, c.seed.with))
export const unseed = (project, claims) => [...claims].reverse().forEach((c) => replaceOnce(project, c.file, c.seed.with, c.seed.replace))

/** Where each seeded claim really is: `text` must be on `line` of the seeded file (whole-file claims have no text). */
export function verifySeededLines(project, claims) {
  return claims.filter((c) => c.text !== undefined && !(project.read(c.file).split("\n")[c.line - 1] ?? "").includes(c.text)).map((c) => c.id)
}

/** The failures matched against the seeded list: each failure to one claim by code, file and line (and `cause`). */
export function matchSeeded(failures, claims) {
  const left = [...failures], matched = [], missing = []
  for (const c of claims) {
    const i = left.findIndex((d) => d.code === c.expect && d.file === c.file && d.line === c.line && (!c.cause || d.cause === c.cause))
    if (i < 0) missing.push(c.id)
    else matched.push({ id: c.id, claim: c.claim, expect: c.expect, ...(c.cause ? { cause: c.cause } : {}), failure: left.splice(i, 1)[0] })
  }
  return { matched, missing, unexpected: left }
}
