// Test helpers shared by every kit package (exported as vibelang-lang-cli/testing). Not for production code.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(here, "..", "..")
const modules = join(packageRoot, "node_modules")

/** Absolute roots of the two shared fixture languages. Read-only. */
export const tweetFixture = () => join(packageRoot, "test", "fixtures", "tweet")
export const ethFixture = () => join(packageRoot, "test", "fixtures", "eth")
export const fixtures = () => ({ tweet: tweetFixture(), eth: ethFixture() })

const SKIP = new Set(["node_modules", ".vibelang"])
const generatedSibling = (name) => /\.vibe\.map$/.test(name) || /\.(tweet|eth|ops|kody|chat)\.vibe$/.test(name) || name.endsWith(".d.vibe.ts") || /^\.vibelang-(sidecar|run)-/.test(name)

/** A temporary project whose node_modules links every entry of packages/lang-cli/node_modules. */
export function scratchProject(options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibe-lang-")))
  if (options.from) cpSync(options.from, root, { recursive: true, filter: (src) => !SKIP.has(src.split(/[\\/]/).pop()) && !generatedSibling(src.split(/[\\/]/).pop()) })
  mkdirSync(join(root, "node_modules"), { recursive: true })
  for (const name of readdirSync(modules)) {
    if (name === ".runtime-next" || name === ".runtime-published" || name === ".cache") continue
    if (name === "vibelang-runtime" && (options.runtime === "next" || options.runtime === "published")) symlinkSync(join(modules, `.runtime-${options.runtime}`, "vibelang-runtime"), join(root, "node_modules", name))
    else symlinkSync(join(modules, name), join(root, "node_modules", name))
  }
  for (const [path, text] of Object.entries(options.files ?? {})) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** An Io that captures output. */
export function captureIo(cwd, env = process.env) {
  const out = [], err = []
  return { cwd, env, out, err, stdout: (t) => out.push(t), stderr: (t) => err.push(t) }
}
