#!/usr/bin/env node
// List the 0.0.x syntax in a project's .vibe and .vibex modules, in the order
// to port them: a module comes after every legacy module it imports. Reads
// files and changes nothing.
//
//   node scripts/legacy-forms.mjs [directory]
import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const ts = createRequire(new URL("../packages/compiler/package.json", import.meta.url))("typescript")
const K = ts.SyntaxKind

// Words that begin a 0.0.x form when a name follows on the same line. TypeScript
// never puts two names side by side, except around the operators in `infix`.
const declarations = new Set(["api", "brand", "data", "error", "layer", "schema", "service", "task", "workflow"])
const statements = new Set(["defer", "fork", "join", "provide"])
const blocks = new Map([["uninterruptible", "uninterruptible"], ["interruptible", "uninterruptible"],
  ["restore", "uninterruptible"], ["unint", "uninterruptible"], ["intr", "uninterruptible"], ["defer", "defer"]])
const infix = new Set(["as", "extends", "from", "implements", "in", "instanceof", "is", "of", "satisfies"])
const naming = new Set(["class", "enum", "extends", "implements", "interface", "module", "namespace"])
const typeWords = new Set(["any", "bigint", "boolean", "never", "null", "number", "object", "string", "symbol", "undefined", "unknown", "void"])

function tokenize(source, jsx) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, jsx ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard, source)
  const tokens = [], braces = []
  for (let kind = scanner.scan(); kind !== K.EndOfFileToken; kind = scanner.scan()) {
    const last = tokens.at(-1)
    if ((kind === K.SlashToken || kind === K.SlashEqualsToken) && !(last && endsExpression(last))) kind = scanner.reScanSlashToken()
    if (kind === K.OpenBraceToken || kind === K.TemplateHead) braces.push(kind)
    if (kind === K.CloseBraceToken && braces.pop() === K.TemplateHead) {
      kind = scanner.reScanTemplateToken(false)
      if (kind === K.TemplateMiddle) braces.push(K.TemplateHead)
    }
    tokens.push({ kind, text: scanner.getTokenText(), start: scanner.getTokenStart(), end: scanner.getTokenEnd(), newline: scanner.hasPrecedingLineBreak() })
  }
  return tokens
}

// Blank the text and attribute names of each JSX element that TypeScript parses, because
// the scanner would read them as code. Text beside an unparsed 0.0.x form stays.
function withoutJsxText(source, errors) {
  let text = source
  const visit = node => {
    const { parent } = node
    if ((ts.isJsxText(node) || ts.isIdentifier(node) && ts.isJsxAttribute(parent)) && !errors.some(({ start }) => start >= parent.pos && start <= parent.end)) {
      text = text.slice(0, node.pos) + node.getFullText().replace(/[^\r\n]/g, " ") + text.slice(node.end)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile("module.tsx", source, ts.ScriptTarget.Latest, true))
  return text
}

const isName = token => token.kind >= K.Identifier && ts.isIdentifierStart(token.text.codePointAt(0), ts.ScriptTarget.Latest)
// Contextual keywords such as `type` and `from` are ordinary names in an expression.
const endsExpression = token => token.kind === K.Identifier || token.kind > K.LastReservedWord && isName(token) || token.kind === K.ThisKeyword || token.kind === K.SuperKeyword ||
  token.kind >= K.NumericLiteral && token.kind <= K.NoSubstitutionTemplateLiteral || token.kind === K.TemplateTail ||
  [")", "]", "}"].includes(token.text)

/** Every 0.0.x form in `source`, as `{ form, start }` in source order. */
export function legacyForms(source, fileName = "module.vibe") {
  const jsx = fileName.endsWith("x")
  const { diagnostics } = ts.transpileModule(source, { fileName: jsx ? "module.tsx" : "module.ts", reportDiagnostics: true })
  const tokens = tokenize(jsx ? withoutJsxText(source, diagnostics) : source, jsx)
  const found = [], asserted = new Set()
  const close = (open) => {
    const pairs = { "(": ")", "{": "}" }, start = tokens[open].text
    for (let i = open, depth = 0; i < tokens.length; i++) {
      if (tokens[i].text === start) depth++
      else if (tokens[i].text === pairs[start] && --depth === 0) return i
    }
    return tokens.length
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], { text } = token
    const add = form => found.push({ form, start: token.start })
    const last = tokens[i - 1]
    const next = tokens[i + 1]?.newline === false ? tokens[i + 1] : undefined
    const name = next && isName(next) && !infix.has(next.text)
    const block = next?.text === "{" && !naming.has(last?.text)
    // The token after `(...)` that starts at the next token.
    const after = next?.text === "(" ? tokens[close(i + 1) + 1] : undefined

    if (text === "|" && next?.text === ">" && next.start === token.end) add("|>")
    if (text === "!" && last?.end === token.start && next) {
      const type = typeWords.has(last.text)
      // `value!!` is also a doubled assertion, so an identifier counts only after a colon.
      if (next.text === "!" ? type || last.kind === K.Identifier && tokens[i - 2]?.text === ":" :
        isName(next) && !infix.has(next.text) && (type || last.kind === K.Identifier || ["]", ">", ")", "}"].includes(last.text))) {
        add("A!E!R")
        if (next.text === "!") {
          asserted.add(found.at(-1))
          i++
        }
      }
    }
    if (!isName(token) || last?.text === "." || last?.text === "?.") continue

    if (text === "schema" && name && ["data", "database", "error"].includes(next.text) && tokens[i + 2] && isName(tokens[i + 2])) {
      add("schema " + next.text)
      i++
    } else if (declarations.has(text) && name || statements.has(text) && name) add(text)
    else if ((text === "effect" || text === "ef") && (name || block || after?.text === "=>")) add("effect")
    else if (text === "fork" && next?.text === "." && ["detached", "in", "scoped"].includes(tokens[i + 2]?.text)) add("fork")
    else if (blocks.has(text) && block) add(blocks.get(text))
    else if (text === "try" && next && !["{", ":", ",", "}", "?", "=", "<"].includes(next.text) && after?.text !== "{" && after?.text !== ":") add("try")
    else if (text === "catch" && (name || after?.text === "=>" || block && ["default", "when"].includes(tokens[i + 2]?.text))) add("catch")
    else if (text === "for" && (next?.text === "try" || next?.text === "concurrent")) add("for " + next.text)
    else if (text === "match" && after?.text === "{" && ["default", "when"].includes(tokens[close(i + 1) + 2]?.text)) add("match")
    else if (text === "do" && block && tokens[close(i + 1) + 1]?.text !== "while") add("do")
    else if (text === "module" && name && tokens[i + 2]?.text === "{") add("module")
    else if (text === "from" && next?.kind === K.Identifier && (last?.text === "}" || ["as", "import", "type"].includes(tokens[i - 2]?.text))) add("module")
    else if (text === "foreign" && next?.kind === K.StringLiteral) add("foreign")
  }
  // TypeScript parses inline modules and `A!!` too. Any other match in a file it accepts is an ordinary name.
  if (diagnostics.length === 0) return found.filter(match => match.form === "module" || asserted.has(match))
  return found.length > 0 ? found : [{ form: "other", start: diagnostics[0].start }]
}

function* modules(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) yield* modules(path)
    else if (/\.vibex?$/.test(entry.name)) yield path
  }
}

/** The project's legacy modules, dependencies first. `needs` lists the legacy modules each one imports. */
export function portingOrder(directory) {
  const all = new Map()
  let total = 0
  for (const path of modules(resolve(directory))) {
    total++
    const source = readFileSync(path, "utf8"), forms = legacyForms(source, path)
    if (forms.length > 0) all.set(path, { path, source, forms, needs: [] })
  }
  for (const module of all.values()) {
    for (const [, specifier] of module.source.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const base = resolve(dirname(module.path), specifier), bare = base.replace(/\.(?:[cm]?[jt]sx?|vibex?)$/, "")
      const target = [base, bare + ".vibe", bare + ".vibex", join(base, "index.vibe")].find(path => all.has(path))
      if (target && target !== module.path && !module.needs.includes(target)) module.needs.push(target)
    }
  }
  const order = [], visited = new Set()
  const visit = module => {
    if (visited.has(module)) return
    visited.add(module)
    for (const path of module.needs) visit(all.get(path))
    order.push(module)
  }
  for (const path of [...all.keys()].sort()) visit(all.get(path))
  return { total, order }
}

function report(directory) {
  const { total, order } = portingOrder(directory)
  const lines = [`${order.length} of ${total} .vibe modules use 0.0.x syntax.${order.length ? " Port them in this order." : ""}`]
  for (const { path, source, forms, needs } of order) {
    const starts = ts.computeLineStarts(source), byForm = new Map()
    for (const { form, start } of forms) {
      const line = ts.computeLineAndCharacterOfPosition(starts, start).line + 1
      byForm.set(form, (byForm.get(form) ?? new Set()).add(line))
    }
    lines.push("", relative(directory, path) + (needs.length ? `  imports ${needs.map(need => relative(directory, need)).join(", ")}` : ""))
    for (const [form, at] of [...byForm].sort(([a], [b]) => a < b ? -1 : 1)) lines.push(`  ${form.padEnd(16)} line ${[...at].join(", ")}`)
  }
  return lines.join("\n")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(report(resolve(process.argv[2] ?? ".")))
