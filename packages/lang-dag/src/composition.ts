// The composition adapter: the ONE place lang-mapper learns a compiled `.lang` composition. `.lang` files are
// read by vibelang-lang-dsl and composed (and checked, LK07xx) by vibelang-lang-compose; the Composition is
// theirs. This file adds what the pipeline reads off it: absolute hook paths, keyword slots, rule severities.
import { existsSync, readFileSync } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { compileComposition, CompositionError, type Composition, type HooksDefinition, type LangDefinition, type LangDocument } from "vibelang-lang-compose"
import { readLang } from "vibelang-lang-dsl/node"
import type { KeywordDefinition, KeywordSlot, Severity } from "vibelang-lang-lower"

export type { Composition, FileBinding, HooksDefinition, LangDefinition, VirtualFile } from "vibelang-lang-compose"
export type { KeywordDefinition, KeywordSlot } from "vibelang-lang-lower"
export { compileComposition, CompositionError }

/** The default composition: VibeLang, every pack. */
export const DEFAULT_COMPOSITION: string = fileURLToPath(new URL("../../../packs/vibelang/vibelang.lang", import.meta.url))

export type HookKind = "lower" | "exec" | "check" | "emit"
export const HOOK_KINDS: readonly HookKind[] = ["lower", "exec", "check", "emit"]

/** The pack hooks of a language: `hooks { lower via ... }`, else a form's `lower via`. A string `hooks` is the kit's module. */
export function hooksOf(language: LangDefinition | undefined): { readonly lower?: string; readonly exec?: string; readonly check?: string; readonly emit?: string } {
  const hooks: HooksDefinition = typeof language?.hooks === "object" ? language.hooks : {}
  const formLower = Object.values(language?.syntaxForms ?? {}).find(form => form.lower)?.lower
  const lower = hooks.lower ?? formLower
  return { ...lower ? { lower } : {}, ...hooks.exec ? { exec: hooks.exec } : {}, ...hooks.check ? { check: hooks.check } : {}, ...hooks.emit ? { emit: hooks.emit } : {} }
}

export const targetOf = (language: LangDefinition | undefined): string => language?.target ?? "typescript"
export const codesOf = (language: LangDefinition | undefined): string | undefined =>
  typeof language?.codes === "string" ? language.codes : undefined

/** Hook module paths made absolute against `dir` (the `.lang` file's directory), in hooks and syntax forms. */
function absolute(language: LangDefinition, dir: string): LangDefinition {
  const at = (path: string): string => isAbsolute(path) ? path : resolve(dir, path)
  const hooks = typeof language.hooks === "object"
    ? Object.fromEntries(Object.entries(language.hooks).map(([kind, path]) => [kind, typeof path === "string" ? at(path) : path]))
    : typeof language.hooks === "string" ? at(language.hooks) : undefined
  const syntaxForms = language.syntaxForms && Object.fromEntries(Object.entries(language.syntaxForms)
    .map(([id, form]) => [id, form.lower ? { ...form, lower: at(form.lower) } : form]))
  return { ...language, ...hooks ? { hooks } : {}, ...syntaxForms ? { syntaxForms } : {} }
}

/** A `.lang` file for `name`, beside `from` or under an ancestor's `packs/<name>/`. */
function findLang(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    for (const candidate of [join(dir, `${name}.lang`), join(dir, name, `${name}.lang`), join(dir, "packs", name, `${name}.lang`)]) {
      if (existsSync(candidate)) return candidate
    }
    if (dirname(dir) === dir) return undefined
  }
}

/**
 * Loads a composition: compiled JSON (hook paths relative to the JSON file), or a `.lang` file plus every `.lang`
 * file its languages compose or target, found beside it or under `packs/`. Throws CompositionError (LK07xx) or
 * LangError (LK06xx). Hook paths come back absolute.
 */
export function loadComposition(path: string): { composition: Composition; files: string[] } {
  path = resolve(path)
  if (path.endsWith(".json")) {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Composition
    return { composition: withDirs(raw, () => dirname(path)), files: [path] }
  }
  const documents: LangDocument[] = [], files: string[] = [], dirs = new Map<string, string>()
  const load = (file: string): void => {
    const document = readLang(file)
    files.push(file)
    documents.push(document)
    for (const language of document.languages) if (!dirs.has(language.name)) dirs.set(language.name, dirname(file))
  }
  load(path)
  for (let i = 0; i < documents.length; i++) {
    for (const language of documents[i].languages) {
      for (const name of [...language.compose ?? [], targetOf(language)]) {
        if (name === "typescript" || dirs.has(name)) continue
        const file = findLang(name, dirs.get(language.name) ?? dirname(path))
        if (file && !files.includes(file)) load(file)
      }
    }
  }
  const root = documents[0]?.languages[0]?.name
  const composition = compileComposition(documents, root ? { root } : {})
  return { composition: withDirs(composition, name => dirs.get(name) ?? dirname(path)), files }
}

function withDirs(composition: Composition, dirOf: (name: string) => string): Composition {
  const languages = Object.fromEntries(Object.entries(composition.languages).map(([name, l]) => [name, absolute(l, dirOf(name))]))
  return { ...composition, languages }
}

/** Distance from `name` to typescript along `target` edges (compileComposition already rejected cycles, LK0702). */
export function depth(name: string, languages: Readonly<Record<string, LangDefinition>>, seen = new Set<string>()): number {
  const language = languages[name]
  if (!language) return 0
  if (targetOf(language) === "typescript") return 1
  if (seen.has(name)) throw new CompositionError(`target cycle through ${[...seen, name].join(" -> ")}`)
  seen.add(name)
  const below = depth(targetOf(language), languages, seen)
  seen.delete(name)
  return below + 1
}

/** The packs (languages with a pack hook) a virtual of `root` runs, expanding `compose` transitively, in `order`. */
export function packsOf(composition: Composition, root: string): string[] {
  const out = new Set<string>()
  const visit = (name: string, seen: Set<string>): void => {
    if (name === "typescript" || seen.has(name)) return
    seen.add(name)
    const language = composition.languages[name]
    if (!language) throw new CompositionError(`unknown language ${name}`)
    for (const child of language.compose ?? []) visit(child, seen)
    visit(targetOf(language), seen)
    if (Object.keys(hooksOf(language)).length) out.add(name)
  }
  visit(root, new Set())
  return composition.order.filter(name => out.has(name))
}

const SLOT_KINDS: Readonly<Record<string, KeywordSlot>> = { declaration: "declaration", statement: "declaration", expression: "prefix", bind: "prefix", color: "modifier" }

/** The keywords a language claims (composition.slots, after bridge renames): word tokens of word-shaped slots. */
export function keywordsOf(composition: Composition, name: string): KeywordDefinition[] {
  const out = new Map<string, KeywordSlot>()
  for (const entry of composition.slots ?? []) {
    const slot = SLOT_KINDS[entry.slot]
    if (entry.language === name && slot && /^[A-Za-z_$][\w$]*$/.test(entry.token) && !out.has(entry.token)) out.set(entry.token, slot)
  }
  return [...out].map(([word, slot]) => ({ word, slot }))
}

/** The `.lang` severity of a rule (`ontology { rule R on T { severity ... } }`) of language `name`. */
export function ruleSeverity(composition: Composition, name: string, rule: string): Severity | undefined {
  const entry = composition.ontology?.rules?.[rule]
  return entry && entry.language === name ? entry.severity : undefined
}
