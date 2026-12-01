// Runtime signatures (design 10.8, feature 9): exported declarations of `runtime.dev` and of the files it re-exports
// relatively (one level), located with the compiler's own parser (`--estree`) and cut to their headers.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, relative, resolve } from "node:path"
import { compilerInfo } from "vibelang-lang-cli"
import { findTopLevel } from "vibelang-lang/scan"

function estree(file, source) {
  const r = spawnSync(compilerInfo().binary, ["--estree", file], { input: source, encoding: "utf8", maxBuffer: 1 << 28 })
  let out = {}
  try {
    out = JSON.parse(r.stdout)
  } catch {}
  if (!out.ast) throw new Error(out.error ? `${out.error.message} (line ${out.error.lineNumber})` : r.error?.code ?? `exit ${r.status}, no AST`)
  return out.ast.body
}

/** The declaration's text up to its body (`{`, `=>` or `=`), whitespace collapsed; a service keeps its members. */
function header(source, node, d) {
  const init = d.declarations?.[0]?.init, at = ((/Function/.test(init?.type) && init.body) || d.body || init || d.typeAnnotation)?.range?.[0]
  const text = source.slice(node.range[0], at ?? node.range[1]), cut = at ? -1 : findTopLevel(text, 0, (t, i) => t[i] === "{" || t[i] === "=")
  const head = text.slice(0, cut < 0 ? undefined : cut).replace(/\s+/g, " ").trim().replace(/\s*=>?$/, "")
  // A service's members are its signature (reconcile-1: what a declared type's bodies call, `Ledger.transfer(...)`).
  const members = /^export service /.test(head) ? (d.body?.body ?? []).map((m) => source.slice(...m.range).replace(/\s+/g, " ").trim()) : []
  return members.length ? `${head} { ${members.join("; ")} }` : head
}

/** `{ signatures, reason? }`: `reason` says why some or all signatures could not be read. Never rejects. */
export async function signatureSource(loaded) {
  const dev = loaded.language.definition.runtime?.dev, main = dev && resolve(loaded.root, dev)
  if (!dev || !existsSync(main)) return { signatures: [], reason: dev ? `${dev} does not exist` : "runtime.dev is not set" }
  const signatures = [], failed = [], rel = (f) => relative(loaded.root, f).split("\\").join("/")
  const read = (file, only, depth) => {
    const source = readFileSync(file, "utf8")
    let body
    try {
      body = estree(file, source)
    } catch (error) {
      return failed.push(`${rel(file)}: ${error.message}`)
    }
    for (const node of body) {
      const d = node.declaration, name = d && (d.id ?? d.declarations?.[0]?.id)?.name, from = node.source?.value
      if (name && (!only || only.has(name)) && !signatures.some((s) => s.name === name)) signatures.push({ name, file: rel(file), text: header(source, node, d) })
      if (depth || !from?.startsWith(".")) continue
      const target = resolve(dirname(file), from)
      if (!existsSync(target)) failed.push(`${rel(target)} does not exist`)
      else if (!node.exported) read(target, node.specifiers && new Set(node.specifiers.map((s) => s.local.name)), 1)
    }
  }
  read(main, undefined, 0)
  return { signatures, ...(failed.length ? { reason: `--estree failed on ${failed.join("; ")}` } : {}) }
}

export const runtimeSignatures = async (loaded) => (await signatureSource(loaded)).signatures
