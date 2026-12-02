// Effectful lowering through injected loaders (design 5.6): loader requests, diagnostics moved to the language
// file, and lowerAsync, which never rejects.
import { lower, parse, positionAt, sortDiagnostics } from "vibelang-lang"
import { diagnostic } from "./rewrite.mjs"
import { plugin } from "./emit.mjs"

const dirname = (p) => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "."
function join(dir, path) {
  const out = []
  for (const part of `${path.startsWith("/") ? "" : `${dir}/`}${path}`.split("/")) part === ".." && out.length && out.at(-1) !== ".." ? out.pop() : part !== "." && (part || !out.length) && out.push(part)
  return out.join("/") || "."
}

/**
 * Every loader input of a parsed program, in source order: code:foreign fields with a loader, and `from "file"` headers.
 * A `from` path is resolved against the file's directory; with `root` (the directory `file` is relative to) it is absolute.
 */
export function loaderRequests(language, program, options = {}) {
  const file = options.file ?? program.file, root = options.root, out = []
  for (const d of program.declarations) {
    const form = language.forms.find((f) => f.id === d.form), header = {}
    for (const [k, v] of Object.entries(d.header.parts)) header[k] = v.text
    // A body whose dialect is chosen by another field (`language`) is also compiled by the loader of that name.
    const by = d.fields[form.fields.find((x) => x.definition.dialect?.by)?.definition.dialect.by]?.value
    for (const f of form.fields.filter((x) => x.definition.loader)) {
      const s = d.fields[f.name], loader = language.definition.loaders?.[by] ? by : f.definition.loader
      const base = { loader, header, ...(file !== undefined && { file }), declaration: d.name, field: f.name, options: language.definition.loaders?.[loader]?.options ?? {} }
      if (s?.state === "code") out.push({ ...base, text: s.island.text, line: positionAt(program.source, s.island.start).line })
      else if (d.header.from?.kind === "string" && form.definition.header?.from === f.name) out.push({ ...base, text: "", line: d.line, path: join(root ?? ".", join(dirname(file ?? "."), d.header.from.value)) })
    }
  }
  return out
}

/** Loader diagnostics on the language file: line -> input.line + line - 1; first-line columns minus prefixLength. */
export function mapLoaderDiagnostics(input, output, program) {
  const d = program.declarations.find((x) => x.name === input.declaration), island = d?.fields[input.field]?.island
  return (output.diagnostics ?? []).map((x) => {
    let at = d?.nameSpan.start ?? 0, exact = false
    if (island && input.path === undefined && (x.offset !== undefined || x.line !== undefined)) {
      exact = true
      if (x.offset !== undefined) at = island.start + x.offset
      else {
        let lineStart = island.start
        for (let i = 1; i < x.line; i++) lineStart = program.source.indexOf("\n", lineStart) + 1 || program.source.length
        at = lineStart + Math.max(0, (x.column ?? 1) - 1 - (x.line === 1 ? output.prefixLength ?? 0 : 0))
      }
    }
    const end = exact && x.length ? at + x.length : exact ? at : d?.nameSpan.end ?? at
    return { ...diagnostic(program, x.code, at, end, x.text, x.category), origin: "loader", loader: input.loader, ...(!exact && { exact: false }) }
  })
}

/** Parses, runs every loader request through services.loaders, then lowers with `plugin`. Never rejects. */
export async function lowerAsync(language, source, options) {
  const { services, ...rest } = options ?? {}, diagnostics = []
  try {
    const program = rest.program ?? parse(language, source, rest), loaded = { ...rest.loaded }
    const at = (name) => program.declarations.find((d) => d.name === name)?.nameSpan ?? { start: 0, end: 0 }
    const fail = (r, code, text) => ((loaded[`${r.declaration}.${r.field}`] = { value: undefined, failed: true }), diagnostics.push(diagnostic(program, code, at(r.declaration).start, at(r.declaration).end, text)))
    for (const r of loaderRequests(language, program, { file: rest.file, root: rest.root })) {
      if (`${r.declaration}.${r.field}` in loaded) continue
      // The header as written: the resolved path would show an untrusted caller the server's directories.
      const from = program.declarations.find((d) => d.name === r.declaration)?.header.from?.value ?? r.path
      if (r.path !== undefined && rest.noFiles) { fail(r, "LK0111", `\`from "${from}"\` is not available here: the source is untrusted. Write it inline.`); continue }
      const run = services?.loaders?.[r.loader]
      if (!run) { fail(r, "LK0109", `The loader \`${r.loader}\` has no implementation.`); continue }
      try {
        const output = await run(r), mapped = mapLoaderDiagnostics(r, output, program)
        diagnostics.push(...mapped)
        loaded[`${r.declaration}.${r.field}`] = mapped.some((x) => x.category === "error") ? { ...output, failed: true } : output
      } catch (error) {
        fail(r, "LK0109", `The loader \`${r.loader}\` failed: ${error?.message ?? error}`)
      }
    }
    const lowered = lower(language, source, { ...rest, program, loaded, plugins: [plugin] })
    return { ...lowered, diagnostics: sortDiagnostics([...lowered.diagnostics, ...diagnostics]) }
  } catch (error) {
    const lowered = lower(language, source, rest)
    return { ...lowered, diagnostics: sortDiagnostics([...lowered.diagnostics, ...diagnostics, { line: 1, column: 1, category: "error", code: "LK0109", text: `Lowering failed: ${error?.message ?? error}`, origin: "kit" }]) }
  }
}
