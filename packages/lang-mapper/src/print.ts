// `vibelang-lang-mapper --print composition file`: one projection in vibelang-mapper --print's format
// (UTF-8 byte offsets), so test/parity.mjs can diff the two mappers line for line.
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { codesOf, Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
import { codecFor } from "vibelang-lang-lower"

export async function print(compositionPath: string, file: string, diagnosticSource = "EK"): Promise<string> {
  const { composition } = loadComposition(resolve(compositionPath))
  const engine = new Engine(composition, await loadPacks(composition))
  const fileName = resolve(file)
  const content = readFileSync(fileName, "utf8")
  const projection = engine.project(fileName, content)
  const text = projection?.text ?? content
  const virtual = codecFor(text, "utf-8"), original = codecFor(content, "utf-8")
  const lines = [text, "\n// --- segments [virtualStart, virtualEnd) <- [originalStart, originalEnd)\n"]
  for (const s of projection?.segments ?? []) {
    lines.push(`// [${virtual.toWire(s.virtualStart)}, ${virtual.toWire(s.virtualEnd)}) <- [${original.toWire(s.originalStart)}, ${original.toWire(s.originalEnd)})\n`)
  }
  for (const d of projection?.diagnostics ?? []) {
    const codes = codesOf(composition.languages[d.pack]) ?? diagnosticSource
    lines.push(`// ${codes}${String(d.code).padStart(4, "0")} at [${original.toWire(d.start)}, ${original.toWire(d.start + d.length)}): ${d.message}\n`)
  }
  return lines.join("")
}
