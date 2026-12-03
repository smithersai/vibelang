// One lowering stage: every pack of the stage reads the same input through a LowerContext and records splice
// edits; the engine checks them for collisions, renders the output (untouched text is copied, never
// reprinted) and builds the stage's segments, diagnostic directives and supplemental outputs.
import ts from "typescript"
import { findKeywords, mask, parse, scanTokens, wordsOf } from "./host.ts"
import { appendSegment, featureMask, FeatureAll, KindAtom, KindVerbatim, type Segment } from "./spanmap.ts"
import type { EditText, FileInfo, LowerContext, PackDiagnostic, PackHooks, PackLanguage, SourceCopy, SpanFeatures, Token } from "./types.ts"

export interface Pack {
  readonly name: string
  readonly language: PackLanguage
  readonly hooks: PackHooks
}

/** A diagnostic directive in stage coordinates: ignore TypeScript diagnostics in [virtualStart, virtualEnd). */
export interface Directive {
  originalStart: number
  originalEnd: number
  virtualStart: number
  virtualEnd: number
}

export interface Rendered {
  readonly text: string
  readonly segments: Segment[]
  readonly directives: Directive[]
}

export interface StageDiagnostic extends PackDiagnostic {
  readonly pack: string
}

/** Prelude imports by module: export name -> local name. */
export type PreludeUses = Map<string, Map<string, string>>

export interface StageOutput extends Rendered {
  readonly diagnostics: StageDiagnostic[]
  /** The packs whose edits apply. */
  readonly edited: string[]
  readonly supplemental: (Rendered & { readonly name: string })[]
  /** With `forward`, the prelude names this stage used and did not render, for the next stage. */
  readonly prelude: PreludeUses
}

interface Edit {
  readonly start: number
  readonly end: number
  readonly parts: readonly (string | SourceCopy)[]
  readonly features?: SpanFeatures
  readonly pack: string
}

/** Mapper-own diagnostic codes, under the process's diagnostic source. */
export const CodeEditCollision = 9901
export const CodeHookFailure = 9902

const partsOf = (text: EditText): readonly (string | SourceCopy)[] => typeof text === "string" ? [text] : text

/** Renders edits over input; edits must be sorted and disjoint (inserts may share a position). */
export function render(input: string, edits: readonly Edit[]): Rendered {
  let out = ""
  const segments: Segment[] = [], directives: Directive[] = []
  let cursor = 0
  const verbatim = (from: number, to: number, features: number): void => {
    if (to <= from) return
    appendSegment(segments, { virtualStart: out.length, virtualEnd: out.length + to - from, originalStart: from,
      originalEnd: to, kind: KindVerbatim, features })
    out += input.slice(from, to)
  }
  const suppress = (virtualStart: number, originalStart: number, originalEnd: number): void => {
    if (out.length > virtualStart) directives.push({ originalStart, originalEnd, virtualStart, virtualEnd: out.length })
  }
  for (const edit of edits) {
    verbatim(cursor, edit.start, FeatureAll)
    const editStart = out.length
    // An edit whose features are all off but verify maps nothing: its text has no original span.
    const mapped = !edit.features || featureMask(edit.features) !== 0
    for (const part of edit.parts) {
      if (typeof part === "string") {
        if (edit.features && mapped && part && edit.end > edit.start) {
          segments.push({ virtualStart: out.length, virtualEnd: out.length + part.length, originalStart: edit.start,
            originalEnd: edit.end, kind: KindAtom, features: featureMask(edit.features) })
        }
        out += part
        continue
      }
      const copyStart = out.length
      verbatim(part.from, part.to, featureMask(part.features))
      if (part.features?.verify === false) suppress(copyStart, part.from, part.to)
    }
    if (edit.features?.verify === false) suppress(editStart, mapped ? edit.start : 0, mapped ? edit.end : 0)
    cursor = Math.max(cursor, edit.end)
  }
  verbatim(cursor, input.length, FeatureAll)
  return { text: out, segments, directives }
}

/** Sorts edits stably by start, inserts before replacements at one position (plan.render's order). */
function sortEdits(edits: Edit[]): Edit[] {
  return edits.map((edit, i) => [edit, i] as const).sort(([a, i], [b, j]) =>
    a.start - b.start || Number(b.start === b.end) - Number(a.start === a.end) || i - j).map(([edit]) => edit)
}

/** Drops each edit inside another pack's replacement that copies no source: the replacement already removed its text. */
export function subsumed(sorted: readonly Edit[]): Edit[] {
  // One sweep: the covering replacement reaching farthest, and the farthest of another pack than that one.
  let best: Edit | undefined, other: Edit | undefined
  return sorted.filter(e => {
    const c = best && best.pack !== e.pack ? best : other
    const moot = !!c && c.start <= e.start && (e.start === e.end ? c.start < e.start && e.start < c.end
      : e.end <= c.end && (c.start < e.start || e.end < c.end))
    if (e.end > e.start && e.parts.every(part => typeof part === "string")) {
      if (!best || e.end > best.end) { if (best && best.pack !== e.pack) other = best; best = e }
      else if (e.pack !== best.pack && (!other || e.end > other.end)) other = e
    }
    return !moot
  })
}

/** Packs whose edits overlap an earlier edit; the later pack of each overlapping pair loses. */
export function collisions(sorted: readonly Edit[], order: readonly string[]): Map<string, [string, number]> {
  const losers = new Map<string, [string, number]>()
  let reach = 0, owner = ""
  for (const edit of sorted) {
    if (edit.start < reach) {
      const loser = order.indexOf(edit.pack) >= order.indexOf(owner) ? edit.pack : owner
      if (!losers.has(loser)) losers.set(loser, [loser === edit.pack ? owner : edit.pack, edit.start])
    }
    if (edit.end > reach) { reach = edit.end; owner = edit.pack }
  }
  return losers
}

export interface StageRun {
  readonly input: string
  readonly file: FileInfo
  readonly packs: readonly Pack[]
  /** Fresh names already taken by earlier stages. */
  readonly taken: Set<string>
  /** Prelude names earlier stages used: this stage's packs may `take` them, the rest stay this stage's own. */
  readonly inherited?: PreludeUses
  /** A later stage follows: hand the prelude on in `StageOutput.prelude` instead of rendering import lines. */
  readonly forward?: boolean
}

/** Runs the lower hooks of one stage and renders their merged edits. */
export function runStage({ input, file, packs, taken, inherited, forward }: StageRun): StageOutput {
  const jsx = file.virtualExtension === ".tsx"
  let tokens: Token[] | undefined, ast: ts.SourceFile | undefined
  const allTokens = (): Token[] => tokens ??= scanTokens(input, jsx)
  const keywordsByPack = new Map<string, Map<string, number[]>>()
  const keywordsOf = (pack: Pack): Map<string, number[]> => {
    let found = keywordsByPack.get(pack.name)
    if (!found) keywordsByPack.set(pack.name, found = findKeywords(allTokens(), pack.language.keywords ?? []))
    return found
  }
  const words = wordsOf(input)
  const fresh = (name: string): string => {
    let candidate = name
    for (let n = 1; words.has(candidate) || taken.has(candidate); n++) candidate = `${name}_${n}`
    taken.add(candidate)
    return candidate
  }
  const prelude: PreludeUses = new Map([...inherited ?? []].map(([module, names]) => [module, new Map(names)]))
  const edits: Edit[] = [], diagnostics: StageDiagnostic[] = []
  const supplementalParts: { name: string; parts: readonly (string | SourceCopy)[] }[] = []
  for (const pack of packs) {
    const lower = pack.hooks.lower
    if (!lower) continue
    const packEdits: Edit[] = [], packDiagnostics: StageDiagnostic[] = []
    const ctx: LowerContext = {
      ts, source: input, file, language: pack.name, options: pack.language.options ?? {},
      get ast() {
        return ast ??= parse(file.fileName + file.virtualExtension,
          mask(input, packs.flatMap(p => [...keywordsOf(p)])), jsx)
      },
      get tokens() { return allTokens() },
      get keywords() { return keywordsOf(pack) },
      edit: {
        replace: (start, end, text, features) => { packEdits.push({ start, end, parts: partsOf(text), features, pack: pack.name }) },
        insert: (at, text, features) => { packEdits.push({ start: at, end: at, parts: partsOf(text), features, pack: pack.name }) },
      },
      report: diagnostic => { packDiagnostics.push({ ...diagnostic, pack: diagnostic.owner ?? pack.name }) },
      supplemental: (name, text) => { supplementalParts.push({ name, parts: partsOf(text) }) },
      scope: { fresh },
      prelude: {
        use(module, name, options) {
          const { type = false, as } = typeof options === "string" ? { as: options } : options ?? {}
          const names = prelude.get(module) ?? new Map<string, string>()
          prelude.set(module, names)
          const key = type ? `type ${name}` : name
          let local = names.get(key)
          if (!local) names.set(key, local = as ?? (words.has(name) ? fresh(name) : name))
          return local
        },
        take(module) {
          const names = prelude.get(module) ?? new Map<string, string>()
          prelude.delete(module)
          return names
        },
      },
    }
    try {
      lower(ctx)
    } catch (error) {
      diagnostics.push({ pack: pack.name, start: 0, length: 0, code: CodeHookFailure,
        message: `The ${pack.name} lowering failed and was skipped: ${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    for (const edit of packEdits) {
      if (edit.start < 0 || edit.end < edit.start || edit.end > input.length) throw new RangeError(`${pack.name}: edit [${edit.start}, ${edit.end}) is outside the input`)
    }
    edits.push(...packEdits)
    diagnostics.push(...packDiagnostics)
  }
  let sorted = subsumed(sortEdits(edits))
  const losers = collisions(sorted, packs.map(p => p.name))
  for (const [loser, [winner, at]] of losers) {
    diagnostics.push({ pack: loser, start: at, length: 0, code: CodeEditCollision,
      message: `The ${loser} and ${winner} lowerings edit overlapping text here; ${loser}'s edits are dropped. Disambiguate them in a bridge.` })
  }
  if (losers.size) sorted = sorted.filter(edit => !losers.has(edit.pack))
  const body = render(input, sorted)
  const head = forward ? "" : [...prelude].map(([module, names]) => `import { ${[...names].map(([name, local]) =>
    name.endsWith(` ${local}`) || name === local ? name : `${name} as ${local}`).join(", ")} } from ${JSON.stringify(module)};\n`).join("")
  const shift = head.length
  for (const s of body.segments) { s.virtualStart += shift; s.virtualEnd += shift }
  for (const d of body.directives) { d.virtualStart += shift; d.virtualEnd += shift }
  const supplemental = supplementalParts.map(({ name, parts }) => ({ name, ...render(input, [{ start: 0, end: input.length, parts, pack: "" }]) }))
  const edited = [...new Set(sorted.map(edit => edit.pack))]
  return { text: head + body.text, segments: body.segments, directives: body.directives, diagnostics, supplemental, edited,
    prelude: forward ? prelude : new Map() }
}
