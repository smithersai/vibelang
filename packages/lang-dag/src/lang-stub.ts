// A stand-in `.lang` reader covering the subset lang-mapper needs (language, target, codes, runtime,
// compose, form syntax keyword + `lower via`, monad keywords, hooks, rule code/severity, file/virtual),
// used until vibelang-lang-dsl's compileComposition lands. Only composition.ts imports it.
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { ComposedLanguage, Composition, FileBinding, KeywordDefinition, RuleDefinition, VirtualBinding } from "./composition.ts"
import type { Severity } from "vibelang-lang-lower"

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

function tokenize(text: string): string[] {
  const out: string[] = []
  const re = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|[A-Za-z_$@*.][\w$@*.\-/]*|[0-9]+|->|\S/g
  for (const match of text.matchAll(re)) if (!match[0].startsWith("//") && !match[0].startsWith("/*")) out.push(match[0])
  return out
}

const unquote = (token: string | undefined): string => token?.startsWith("\"") ? JSON.parse(token) as string : token ?? ""

class Reader {
  i = 0
  readonly tokens: string[]
  constructor(text: string) { this.tokens = tokenize(text) }
  peek(): string | undefined { return this.tokens[this.i] }
  next(): string { return this.tokens[this.i++] ?? "" }
  /** Index just past the `}` matching the `{` at the current position. */
  skipBlock(): void {
    let depth = 0
    do {
      const token = this.next()
      if (token === "{") depth++
      else if (token === "}") depth--
    } while (depth > 0 && this.i < this.tokens.length)
  }
}

function readLanguage(r: Reader, dir: string): ComposedLanguage {
  const language: Mutable<ComposedLanguage> = { name: r.next(), target: "typescript", dir }
  const keywords: KeywordDefinition[] = []
  const hooks: { lower?: string; check?: string; emit?: string } = {}
  const rules: Record<string, RuleDefinition> = {}
  r.next() // {
  const body = (end: number): void => {
    while (r.i < end) {
      const token = r.next()
      if (token === "target") language.target = r.next()
      else if (token === "codes") language.codes = unquote(r.next())
      else if (token === "runtime") language.runtime = unquote(r.next())
      else if (token === "compose") {
        const names = [r.next()]
        while (r.peek() === ",") { r.next(); names.push(r.next()) }
        language.compose = names
      } else if (token === "syntax" && r.peek()?.startsWith("\"")) {
        keywords.push({ word: unquote(r.next()), slot: "declaration" })
      } else if (token === "monad") {
        keywords.push({ word: r.next(), slot: "modifier" })
      } else if (token === "bind" && r.tokens[r.i - 2] !== ",") {
        keywords.push({ word: r.next(), slot: "prefix" })
      } else if ((token === "lower" || token === "check" || token === "emit") && r.peek() === "via") {
        r.next()
        hooks[token] = unquote(r.next())
      } else if (token === "rule") {
        const name = r.next()
        let code = 0, severity: Severity = "error"
        while (r.peek() !== "{") r.next()
        const start = r.i
        r.skipBlock()
        const block = r.tokens.slice(start, r.i)
        const codeAt = block.indexOf("code"), severityAt = block.indexOf("severity")
        if (codeAt >= 0) code = Number((block[codeAt + 1] ?? "").replace(/^[A-Z]+/, ""))
        if (severityAt >= 0) severity = block[severityAt + 1] as Severity
        rules[name] = { code, severity }
      }
    }
  }
  const start = r.i - 1
  r.i = start
  r.skipBlock()
  const end = r.i - 1
  r.i = start + 1
  body(end)
  r.i = end + 1
  if (keywords.length) language.keywords = keywords
  if (Object.keys(hooks).length) language.hooks = hooks
  if (Object.keys(rules).length) language.rules = rules
  return language
}

function readFileBinding(r: Reader): FileBinding {
  const pattern = unquote(r.next())
  let directive: string | undefined
  if (r.peek() === "when") { r.next(); r.next(); directive = unquote(r.next()) }
  r.next() // {
  const virtuals: VirtualBinding[] = []
  while (r.peek() !== "}" && r.i < r.tokens.length) {
    if (r.next() !== "virtual") continue
    const name = r.next()
    r.next() // =
    const language = r.next()
    while (r.peek() !== ")") r.next()
    r.next()
    const supplemental = r.peek() === "supplemental"
    if (supplemental) r.next()
    virtuals.push({ name, language, ...supplemental ? { supplemental } : {} })
  }
  r.next()
  return { pattern, directive, virtuals }
}

function findLang(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    for (const candidate of [join(dir, `${name}.lang`), join(dir, name, `${name}.lang`), join(dir, "packs", name, `${name}.lang`)]) {
      if (existsSync(candidate)) return candidate
    }
    if (dirname(dir) === dir) return undefined
  }
}

/** Reads `path` and every `.lang` file its languages compose or target, found beside it or under `packs/`. */
export function readLang(path: string): { composition: Composition; files: string[] } {
  const languages: Record<string, ComposedLanguage> = {}
  const files: FileBinding[] = []
  const read: string[] = []
  let root = ""
  const load = (file: string): void => {
    read.push(file)
    const r = new Reader(readFileSync(file, "utf8"))
    while (r.i < r.tokens.length) {
      const token = r.next()
      if (token === "language") {
        const language = readLanguage(r, dirname(file))
        languages[language.name] = language
        if (!root) root = language.name
      } else if (token === "file") files.push(readFileBinding(r))
      else if (r.peek() === "{") r.skipBlock()
    }
  }
  load(resolve(path))
  for (let changed = true; changed;) {
    changed = false
    for (const language of Object.values(languages)) {
      for (const name of [...language.compose ?? [], language.target]) {
        if (name === "typescript" || languages[name]) continue
        const file = findLang(name, language.dir ?? dirname(path))
        if (!file || read.includes(file)) continue
        load(file)
        changed = true
      }
    }
  }
  const diagnosticPrefixes: Record<string, string> = {}
  for (const language of Object.values(languages)) if (language.codes) diagnosticPrefixes[language.codes] ??= language.name
  return { composition: { name: root, order: [], languages, bridge: {}, files, monadLattice: [], diagnosticPrefixes }, files: read }
}
