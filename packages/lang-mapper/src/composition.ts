// The composition adapter: the ONE place lang-mapper learns a compiled `.lang` composition. Until
// `packages/lang-dsl` (work item C) lands, the Composition type is declared here from the plan and spec, and
// `.lang` text goes through the stub reader in lang-stub.ts. Swapping in the real compiler means replacing
// `readLang` with `compileComposition` from `vibelang-lang-dsl` and deleting lang-stub.ts.
import { readFileSync } from "node:fs"
import { dirname, isAbsolute, resolve } from "node:path"
import { readLang } from "./lang-stub.ts"
import type { Severity } from "./types.ts"

/** Where a recognized keyword may stand (spec 3, invariant 1 "typed syntactic slot"). */
export type KeywordSlot = "declaration" | "modifier" | "prefix"

export interface KeywordDefinition {
  readonly word: string
  readonly slot: KeywordSlot
}

export interface RuleDefinition {
  readonly code: number
  readonly severity: Severity
}

export interface ComposedLanguage {
  readonly name: string
  /** The language this one lowers into; "typescript" ends the DAG. */
  readonly target: string
  readonly compose?: readonly string[]
  readonly codes?: string
  readonly runtime?: string
  readonly keywords?: readonly KeywordDefinition[]
  /** Hook module paths, absolute or relative to `dir`. */
  readonly hooks?: { readonly lower?: string; readonly check?: string; readonly emit?: string }
  readonly dir?: string
  /** Rules by name. */
  readonly rules?: Readonly<Record<string, RuleDefinition>>
  readonly options?: Readonly<Record<string, unknown>>
}

export interface VirtualBinding {
  /** `main.ts`, `proofs.ts`, ... The extension of the first virtual picks the canonical output's syntax. */
  readonly name: string
  readonly language: string
  readonly supplemental?: boolean
}

export interface FileBinding {
  /** A glob over the file's base name or path: `*.vibe`, `**\/*.eth`. */
  readonly pattern: string
  /** Opt-in directive for stock extensions (`@vibe`), matched in the file's leading comments. */
  readonly directive?: string
  readonly virtuals: readonly VirtualBinding[]
}

export interface Bridge {
  readonly renames?: Readonly<Record<string, string>>
  readonly scopes?: Readonly<Record<string, string>>
  readonly extends?: readonly (readonly [string, string])[]
  readonly lifts?: readonly { readonly from: string; readonly to: string; readonly via: string }[]
}

export interface Composition {
  readonly name: string
  /** Topological order: every language before the language it targets. */
  readonly order: readonly string[]
  readonly languages: Readonly<Record<string, ComposedLanguage>>
  readonly bridge: Bridge
  readonly files: readonly FileBinding[]
  readonly monadLattice: readonly (readonly [string, string])[]
  /** Diagnostic prefix → language. */
  readonly diagnosticPrefixes: Readonly<Record<string, string>>
}

export class CompositionError extends Error {}

/** Loads a composition from a compiled JSON file or `.lang` text. Hook paths come back absolute. */
export function loadComposition(path: string): { composition: Composition; files: string[] } {
  if (path.endsWith(".json")) {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"))
    return { composition: normalize(raw as Composition, dirname(path)), files: [path] }
  }
  const { composition, files } = readLang(path)
  return { composition: normalize(composition, dirname(path)), files }
}

/** Fills `order` when absent, makes hook paths absolute, and checks the target DAG is acyclic. */
export function normalize(input: Composition, base: string): Composition {
  const languages: Record<string, ComposedLanguage> = {}
  for (const [name, language] of Object.entries(input.languages ?? {})) {
    const dir = language.dir ? resolve(base, language.dir) : base
    const hooks = language.hooks && Object.fromEntries(Object.entries(language.hooks)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .map(([kind, file]) => [kind, isAbsolute(file) ? file : resolve(dir, file)]))
    languages[name] = { ...language, name, target: language.target ?? "typescript", dir, hooks }
  }
  const order = input.order?.length ? input.order : topologicalOrder(languages)
  for (const name of Object.keys(languages)) depth(name, languages, new Set())
  return { name: input.name, order, languages, bridge: input.bridge ?? {}, files: input.files ?? [],
    monadLattice: input.monadLattice ?? [], diagnosticPrefixes: input.diagnosticPrefixes ?? {} }
}

/** Distance from `name` to typescript along `target` edges; throws on a cycle (invariant 2). */
export function depth(name: string, languages: Readonly<Record<string, ComposedLanguage>>, seen: Set<string>): number {
  const language = languages[name]
  if (!language || language.target === "typescript") return language ? 1 : 0
  if (seen.has(name)) throw new CompositionError(`target cycle through ${[...seen, name].join(" -> ")}`)
  seen.add(name)
  const below = depth(language.target, languages, seen)
  seen.delete(name)
  return below + 1
}

function topologicalOrder(languages: Readonly<Record<string, ComposedLanguage>>): string[] {
  return Object.keys(languages).sort((a, b) => depth(b, languages, new Set()) - depth(a, languages, new Set()))
}

/** The packs (languages with a lower hook) a virtual of `root` runs, expanding `compose` transitively. */
export function packsOf(composition: Composition, root: string): string[] {
  const out = new Set<string>()
  const visit = (name: string, seen: Set<string>): void => {
    if (seen.has(name)) return
    seen.add(name)
    const language = composition.languages[name]
    if (!language) throw new CompositionError(`unknown language ${name}`)
    for (const child of language.compose ?? []) visit(child, seen)
    if (language.target !== "typescript") visit(language.target, seen)
    if (language.hooks?.lower || language.hooks?.check || language.hooks?.emit) out.add(name)
  }
  visit(root, new Set())
  return composition.order.filter(name => out.has(name))
}
