// `test [--update] [--live]` (design 11.2, 13.4): every file of examples/ and test/cases/*<ext> against
// test/cases/<name>.golden.json ({ lowered, declarations, diagnostics }), then every extension's `tests` hook.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { check } from "vibelang-lang-cli"
import { lineDiff } from "./diff.mjs"
import { plural, row, slash } from "./row.mjs"

// A golden that differs is shown as a line diff of the lowered text, then of the rest of the JSON.
function explainDiff(old, fresh) {
  let before
  try {
    before = JSON.parse(old)
  } catch {
    return lineDiff(old, fresh).text
  }
  const after = JSON.parse(fresh), rest = (g) => JSON.stringify({ ...g, lowered: undefined }, null, 2)
  return [before.lowered !== after.lowered && `lowered:\n${lineDiff(String(before.lowered), after.lowered).text}`, rest(before) !== rest(after) && lineDiff(rest(before), rest(after)).text].filter(Boolean).join("\n")
}
const indent = (text) => text.split("\n").map((l) => `  ${l}`).join("\n")
function files(dir, ext, deep) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (deep && !e.name.startsWith(".") ? files(join(dir, e.name), ext, deep) : []) : e.name.endsWith(ext) ? [join(dir, e.name)] : []).sort()
}

/** The golden of every example and test case, compared with (or, with `update`, written to) test/cases. */
export async function goldens(loaded, options) {
  const { root } = loaded, ext = loaded.language.extension, cases = join(root, "test", "cases"), rel = (f) => slash(relative(root, f))
  const entries = [...files(join(root, "examples"), ext, true).map((f) => [join(root, "examples"), f]), ...files(cases, ext, false).map((f) => [cases, f])]
    .map(([dir, file]) => ({ file, name: slash(relative(dir, file)).slice(0, -ext.length).replaceAll("/", ".") }))
  const clash = entries.find((e, i) => entries.findIndex((x) => x.name === e.name) !== i)
  if (clash) return { error: `Two files would share the golden test/cases/${clash.name}.golden.json; rename one of them.` }
  const result = entries.length ? await check(loaded, { files: entries.map((e) => e.file), extensions: options.extensions }) : { diagnostics: [], lowered: {} }
  const steps = result.diagnostics.filter((d) => d.file === undefined).map((d) => ({ id: "compiler", ok: false, detail: `${d.code}: ${d.text}` }))
  for (const { file, name } of entries) {
    const l = result.lowered[file], golden = join(cases, `${name}.golden.json`), id = rel(file)
    const fresh = JSON.stringify({ lowered: l.code, declarations: l.declarations, diagnostics: result.diagnostics.filter((d) => d.file === id) }, null, 2).split(root).join("<root>") + "\n"
    const old = existsSync(golden) ? readFileSync(golden, "utf8") : undefined
    if (old === fresh) steps.push({ id, ok: true })
    else if (options.update) {
      mkdirSync(cases, { recursive: true })
      writeFileSync(golden, fresh)
      steps.push({ id, ok: true, updated: rel(golden) })
    } else steps.push({ id, ok: false, detail: old === undefined ? `no golden ${rel(golden)}; write it with \`test --update\`` : `differs from ${rel(golden)}:\n${explainDiff(old, fresh)}` })
  }
  return { steps }
}

export const test = row("test", async ({ io, flags, load, extensions, bin }) => {
  const loaded = await load(), update = !!flags.update, live = !!flags.live
  let run
  try {
    run = await goldens(loaded, { update, extensions })
  } catch (error) {
    return (io.stderr(`test: the golden check could not run: ${error.message}\n`), 2)
  }
  if (run.error) return (io.stderr(`test: ${run.error}\n`), 2)
  const report = (s) => io.stdout(s.ok ? `${s.updated ? `updated ${s.updated} (` : "ok   "}${s.id}${s.updated ? ")" : ""}\n` : `FAIL ${s.id}${s.detail ? `\n${indent(s.detail)}` : ""}\n`)
  run.steps.forEach(report)
  const hooked = []
  for (const extension of extensions) {
    if (typeof extension.tests !== "function") continue
    try {
      hooked.push(...(await extension.tests({ loaded, io, update, live })))
    } catch (error) {
      hooked.push({ id: `${extension.id}: tests`, ok: false, detail: String(error?.stack ?? error) })
    }
  }
  hooked.forEach(report)
  const failed = (xs) => xs.filter((s) => !s.ok).length
  const g = failed(run.steps), h = failed(hooked)
  io.stdout(`test: ${plural(run.steps.length - g, "golden")} passed, ${g} failed; ${plural(hooked.length - h, "extension step")} passed, ${h} failed.${g && !update ? ` \`${bin} test --update\` rewrites the goldens.` : ""}\n`)
  return g || h ? 1 : 0
})
