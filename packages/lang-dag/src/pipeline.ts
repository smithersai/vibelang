// The target DAG for one file: route it to a `file` binding, run each virtual's packs stage by stage (the
// deepest `target` chain first), and compose every stage's span map back onto the source file.
import { existsSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { codesOf, depth, HOOK_KINDS, hooksOf, keywordsOf, packsOf, ruleSeverity, type Composition, type VirtualFile } from "./composition.ts"
import { composeSegments, FeatureAll, KindVerbatim, runStage, virtualToOriginalSpan, type Category, type PreludeUses, type Range, type DiagnosticFix,
  type Directive, type FileInfo, type Pack, type PackHooks, type Segment } from "vibelang-lang-lower"
import { moduleKey, route } from "./route.ts"

export interface ProjectedDiagnostic {
  readonly start: number
  readonly length: number
  readonly code: number
  readonly message: string
  readonly pack: string
  readonly category: Category
  readonly fixes?: readonly DiagnosticFix[]
}

export interface Output {
  readonly text: string
  readonly extension: string
  readonly segments: readonly Segment[]
  readonly directives: readonly Directive[]
}

export interface Projection extends Output {
  readonly diagnostics: readonly ProjectedDiagnostic[]
  readonly supplemental: readonly Output[]
  /** The packs that ran for the main virtual; checkFile and transformEmit dispatch to their hooks. */
  readonly packs: readonly string[]
}

export type SeverityOverrides = Readonly<Record<string, string>>

const extensionOf = (name: string): string => /\.[^.]+$/.exec(name)?.[0] ?? ".ts"
const identity = (text: string): Segment[] => text ? [{ virtualStart: 0, virtualEnd: text.length, originalStart: 0,
  originalEnd: text.length, kind: KindVerbatim, features: FeatureAll }] : []

/**
 * Loads every hook module of the composition. Hook modules are ESM; `.ts` runs through Node's type stripping.
 * A hook module that does not exist yet (a pack skeleton not ported) is skipped: that pack contributes nothing.
 */
export async function loadPacks(composition: Composition): Promise<Map<string, Pack>> {
  const packs = new Map<string, Pack>()
  for (const name of composition.order) {
    const language = composition.languages[name]
    const paths = hooksOf(language)
    if (!language || !Object.keys(paths).length) continue
    const hooks: { -readonly [K in keyof PackHooks]: PackHooks[K] } = {}
    for (const kind of HOOK_KINDS) {
      const path = paths[kind]
      if (!path || !existsSync(path)) continue
      const module = await import(pathToFileURL(path).href) as Record<string, unknown>
      const hook = module[kind] ?? (module.default as Record<string, unknown> | undefined)?.[kind]
      if (typeof hook !== "function") throw new Error(`${path} exports no ${kind} hook for language ${name}`)
      Object.assign(hooks, { [kind]: hook })
    }
    if (!Object.keys(hooks).length) continue
    const options = language.options && typeof language.options === "object" ? language.options as Record<string, unknown> : undefined
    packs.set(name, { name, language: { name, codes: codesOf(language), keywords: keywordsOf(composition, name), ...options ? { options } : {} }, hooks })
  }
  return packs
}

/** Moves a directive of the previous stage's output through this stage's map, if that text survived verbatim. */
function forward(segments: readonly Segment[], d: Directive): Directive[] {
  const seg = segments.find(s => s.kind === KindVerbatim && s.originalStart <= d.virtualStart && d.virtualEnd <= s.originalEnd)
  if (!seg) return []
  const delta = seg.virtualStart - seg.originalStart
  return [{ ...d, virtualStart: d.virtualStart + delta, virtualEnd: d.virtualEnd + delta }]
}

export class Engine {
  readonly composition: Composition
  readonly packs: ReadonlyMap<string, Pack>
  readonly rules: SeverityOverrides
  private readonly packageNames = new Map<string, string | null>()

  constructor(composition: Composition, packs: ReadonlyMap<string, Pack>, rules: SeverityOverrides = {}) {
    this.composition = composition
    this.packs = packs
    this.rules = rules
  }

  /** Effective category of a pack diagnostic: project override, then the rule's severity, then its own. */
  severity(pack: string, code: number, rule: string | undefined, category: Category | "off" | undefined): Category | "off" {
    const key = `${codesOf(this.composition.languages[pack]) ?? ""}${String(code).padStart(4, "0")}`
    const override = (rule && this.rules[rule]) || this.rules[key]
    const severity = override ?? (rule ? ruleSeverity(this.composition, pack, rule) : undefined) ?? category ?? "error"
    return severity === "off" || severity === "warning" || severity === "suggestion" ? severity : "error"
  }

  /** Stages of a virtual: its packs grouped by distance to typescript, the farthest first. */
  stages(language: string): Pack[][] {
    const byDepth = new Map<number, Pack[]>()
    for (const name of packsOf(this.composition, language)) {
      const pack = this.packs.get(name)
      if (!pack?.hooks.lower) continue
      const d = depth(name, this.composition.languages)
      byDepth.set(d, [...byDepth.get(d) ?? [], pack])
    }
    return [...byDepth].sort((a, b) => b[0] - a[0]).map(([, packs]) => packs)
  }

  project(fileName: string, content: string): Projection | undefined {
    const binding = route(this.composition, fileName, content)
    if (!binding?.virtuals.length) return undefined
    const key = moduleKey(fileName, this.packageNames)
    const diagnostics: ProjectedDiagnostic[] = []
    const supplemental: Output[] = []
    const run = (virtual: VirtualFile): Output | undefined => {
      const file: FileInfo = { fileName, moduleKey: key, virtualExtension: extensionOf(virtual.name), virtual: virtual.name,
        supplemental: virtual.supplemental === true }
      let text = content, map: Segment[] | undefined
      let directives: Directive[] = []
      const taken = new Set<string>()
      const own = virtual.language ?? this.composition.root
      let owned = false
      const stages = this.stages(own)
      let inherited: PreludeUses | undefined, frozen: readonly Range[] = []
      const lists: ProjectedDiagnostic[][] = []
      for (const [i, packs] of stages.entries()) {
        const out = runStage({ input: text, file, packs, taken, inherited, frozen, forward: i < stages.length - 1 })
        inherited = out.prelude
        frozen = out.frozen
        owned ||= this.packs.has(own) ? out.edited.includes(own) : out.edited.length > 0
        const toSource = (start: number, end: number): [number, number] => {
          if (!map) return [start, end]
          const [from, to] = virtualToOriginalSpan(map, start, end)
          return [from, Math.max(from, to)]
        }
        const stageDiagnostics: ProjectedDiagnostic[] = []
        lists.push(stageDiagnostics)
        for (const d of out.diagnostics) {
          const category = this.severity(d.pack, d.code, d.rule, d.category)
          if (category === "off") continue
          const [start, end] = toSource(d.start, d.start + d.length)
          stageDiagnostics.push({ start, length: end - start, code: d.code, message: d.message, pack: d.pack, category,
            ...d.fixes ? { fixes: d.fixes } : {} })
        }
        for (const s of out.supplemental) {
          const sourced = s.directives.map(d => { const [o, e] = toSource(d.originalStart, d.originalEnd); return { ...d, originalStart: o, originalEnd: e } })
          supplemental.push({ text: s.text, extension: extensionOf(s.name), segments: composeSegments(s.segments, map), directives: sourced })
        }
        if (out.text === text && out.segments.length <= 1 && !out.directives.length) continue
        directives = directives.flatMap(d => forward(out.segments, d))
        for (const d of out.directives) {
          const [originalStart, originalEnd] = toSource(d.originalStart, d.originalEnd)
          directives.push({ ...d, originalStart, originalEnd })
        }
        map = composeSegments(out.segments, map)
        text = out.text
      }
      diagnostics.push(...mergeByStart(lists))
      // A supplemental virtual its own language did not lower adds nothing to type-check (no proofs, no proofs.ts).
      if (virtual.supplemental && !owned) return undefined
      return { text, extension: file.virtualExtension, segments: map ?? identity(text), directives }
    }
    const [main, ...rest] = binding.virtuals
    const output = run(main) ?? { text: content, extension: extensionOf(main.name), segments: identity(content), directives: [] }
    for (const virtual of rest) {
      const out = run(virtual)
      if (out) supplemental.push(out)
    }
    return { ...output, diagnostics, supplemental, packs: packsOf(this.composition, main.language ?? this.composition.root) }
  }
}

/**
 * The stages' diagnostics in source order, as one walk of the file reports them: each stage's list keeps its own
 * order, and the lists merge by start (an earlier stage first at the same start).
 */
function mergeByStart(lists: readonly (readonly ProjectedDiagnostic[])[]): ProjectedDiagnostic[] {
  const at = lists.map(() => 0), out: ProjectedDiagnostic[] = []
  for (;;) {
    let best = -1
    lists.forEach((list, i) => { if (at[i] < list.length && (best < 0 || list[at[i]].start < lists[best][at[best]].start)) best = i })
    if (best < 0) return out
    out.push(lists[best][at[best]++])
  }
}
