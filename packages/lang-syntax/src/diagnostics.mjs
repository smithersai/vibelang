// Diagnostic text (design 8): message templates, `file:line:column - error CODE: text` and the terse form.
import M from "./messages.json" with { type: "json" }
import { positionAt } from "./map.mjs"

export const say = (key, v = {}) => M[key].replace(/%(\w+)/g, (_, k) => v[k] ?? "")

export function kitDiagnostic(file, source, code, s, e, text, category = "error") {
  const a = positionAt(source, s), b = positionAt(source, e)
  return { file, line: a.line, column: a.column, endLine: b.line, endColumn: b.column, category, code, text, origin: "kit" }
}

export function formatDiagnostic(d, mode = "default") {
  const [first, ...advice] = d.text.split("\n")
  const where = d.file === undefined ? "" : d.line === undefined ? d.file : `${d.file}:${d.line}:${d.column}`
  if (mode === "terse") return `${where} ${d.code} ${first.replace(/([.!?])\s.*$/, "$1")}`.trim()
  return [`${where ? `${where} - ` : ""}${d.category} ${d.code}: ${first}`, ...advice.map((l) => `  ${l.trimStart()}`)].join("\n")
}

export const sortDiagnostics = (ds) => [...ds].sort((a, b) => (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0) || a.code.localeCompare(b.code))
