// What the proxy answers from the definition itself, on language-file positions: hover on keywords and keys,
// completion of keys, enum words and reference names, definition and references of declared names, and the
// formatting edits. Pure; positions are offsets into the language file.
import { declarationScopes, positionAt } from "vibelang-lang"

export const toLsp = (p) => ({ line: p.line - 1, character: p.column - 1 })
export const fromLsp = (p) => ({ line: p.line + 1, column: p.character + 1 })
export const spanRange = (text, s) => ({ start: toLsp(positionAt(text, s.start)), end: toLsp(positionAt(text, s.end)) })
const within = (s, off) => s !== undefined && off >= s.start && off <= s.end
const declarationAt = (program, off) => program.declarations.find((d) => within(d, off))
const formOf = (language, d) => language.forms.find((f) => f.id === d.form)
const typeName = (f) => `${["enum", "ref", "code"].includes(f.kind) ? f.type : f.kind}${f.list ? "[]" : ""}`
const code = (s) => `\`${s}\``

function fieldDoc(language, form, f) {
  return [
    `**${f.keys[0]}**: ${code(typeName(f))}${f.required ? ", required" : ""}${f.repeat ? ", repeatable" : ""}. Field ${code(f.name)} of ${code(form.keywords[0])} (${code(form.type)}).`,
    f.definition.doc,
    f.kind === "enum" && `One of ${language.enums[f.type].map(code).join(", ")}.`,
    f.keys.length > 1 && `Also written ${f.keys.slice(1).map(code).join(", ")}.`,
  ].filter(Boolean).join("\n\n")
}

/** The statement whose key tokens hold `off`, with the span of those tokens. */
export function keyAt(program, off) {
  const statement = declarationAt(program, off)?.statements.find((s) => s.key.length && off >= s.key[0].start && off <= s.key.at(-1).end)
  return statement && { statement, span: { start: statement.key[0].start, end: statement.key.at(-1).end } }
}

/** Markdown for the form keyword or the statement key at `off`; undefined elsewhere. */
export function hoverText(language, program, off) {
  const d = declarationAt(program, off)
  if (!d) return undefined
  const form = formOf(language, d), keyed = form.fields.filter((f) => f.keys.length)
  if (within(d.keywordSpan, off)) {
    return [`**${d.keyword}** ${code(form.type)}: a form of ${language.name}.`, form.definition.doc, keyed.length && `Keys: ${keyed.map((f) => `${code(f.keys[0])}${f.required ? " (required)" : ""}`).join(", ")}.`].filter(Boolean).join("\n\n")
  }
  const statement = keyAt(program, off)?.statement
  const field = statement && form.fields.find((f) => f.name === statement.field)
  return field ? fieldDoc(language, form, field) : undefined
}

const bindings = (language, scope) => declarationScopes(language, scope.map((s) => s.program))

/** Kit completions at `off`: keys at a statement start, enum words after an enum key, names after a reference key. */
export function completions(language, scope, text, off) {
  const d = declarationAt(scope[0].program, off)
  if (!d?.body || off <= d.body.start || off >= d.body.end) return undefined
  const prefix = text.slice(Math.max(text.lastIndexOf("\n", off - 1) + 1, d.body.start + 1), off).trimStart()
  const form = formOf(language, d), keyed = form.fields.filter((f) => f.keys.length)
  const item = (label, kind, detail, doc, typed) => ({
    label, kind, detail, ...(doc ? { documentation: { kind: "markdown", value: doc } } : {}),
    textEdit: { range: { start: toLsp(positionAt(text, off - typed.length)), end: toLsp(positionAt(text, off)) }, newText: label }, data: { kit: true },
  })
  if (/^[\w$-]*$/.test(prefix) || keyed.some((f) => f.keys.some((k) => k.startsWith(prefix)))) {
    const set = new Set(d.statements.map((s) => s.field).filter(Boolean))
    return keyed.filter((f) => f.repeat || !set.has(f.name)).map((f) => item(f.keys[0], 10, typeName(f), fieldDoc(language, form, f), prefix))
  }
  const field = keyed.find((f) => f.keys.some((k) => prefix.startsWith(`${k} `)))
  const typed = /[\w$-]*$/.exec(prefix)[0]
  if (field?.kind === "enum") return language.enums[field.type].map((w) => item(w, 20, field.type, undefined, typed))
  if (field?.kind === "ref") {
    const visible = bindings(language, scope).get(scope[0].program)
    return [...visible].filter(([, { d }]) => d.type === field.type).map(([name, { d }]) => item(name, 21, `${d.keyword} ${name}`, undefined, typed))
  }
  return undefined
}

/** The declared name at `off`: a reference value, or the name of a declaration. */
function nameAt(program, off) {
  const d = declarationAt(program, off)
  if (!d) return undefined
  for (const state of Object.values(d.fields)) {
    const i = state.state === "ref" ? state.spans.findIndex((s) => within(s, off)) : -1
    if (i >= 0) return state.names[i]
  }
  return within(d.nameSpan, off) ? d.name : undefined
}

/** The declaration a reference at `off` names, searched through `scope` ({ path, program }[], the file first). */
export function definitionOf(language, scope, off) {
  const program = scope[0].program, hit = bindings(language, scope).get(program).get(nameAt(program, off))
  return hit ? [{ ...scope.find((s) => s.program === hit.program), span: hit.d.nameSpan }] : []
}

/** Every reference to the same declaration, including uses through a local alias. */
export function referencesOf(language, scope, off, includeDeclaration) {
  const scopes = bindings(language, scope), program = scope[0].program
  const hit = scopes.get(program).get(nameAt(program, off)), out = []
  if (!hit) return out
  for (const s of scope) {
    const visible = scopes.get(s.program)
    for (const d of s.program.declarations) {
      if (includeDeclaration && d === hit.d) out.push({ ...s, span: d.nameSpan })
      for (const state of Object.values(d.fields)) if (state.state === "ref") state.names.forEach((n, i) => visible.get(n) === hit && out.push({ ...s, span: state.spans[i] }))
    }
  }
  return out
}

/** Line-based edits that turn `before` into `after` (the formatter's output); unchanged lines are never touched. */
export function formatEdits(before, after) {
  if (before === after) return []
  const a = before.split("\n"), b = after.split("\n")
  let s = 0, e = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++
  const whole = [{ range: { start: { line: 0, character: 0 }, end: { line: a.length - 1, character: a.at(-1).length } }, newText: after }]
  const n = a.length - s - e, m = b.length - s - e
  if (e === 0 || n * m > 4_000_000) return whole
  // Longest common subsequence of the changed middle, then one edit per run of changed lines.
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[s + i] === b[s + j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const edits = []
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[s + i] === b[s + j]) (i++, j++)
    else {
      const from = i, to = j
      while ((i < n || j < m) && !(i < n && j < m && a[s + i] === b[s + j])) j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j]) ? j++ : i++
      edits.push({ range: { start: { line: s + from, character: 0 }, end: { line: s + i, character: 0 } }, newText: b.slice(s + to, s + j).map((l) => `${l}\n`).join("") })
    }
  }
  return edits
}
