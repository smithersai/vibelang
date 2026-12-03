// checkFile and transformEmit dispatch (tsgo-contentmappers-ext.patch): each pack of the file's main virtual
// that exports `check` or `emit` runs in composition order; rule severities and project overrides apply.
import type { Engine, Projection, ProjectedDiagnostic } from "vibelang-lang-dag"
import type ts from "typescript"
import { hostTypeScript, parse, virtualToOriginalSpan, type CheckDiagnostic, type CheckFileDiagnostic, type DiagnosticFix, type QueryTypeRequest,
  type QueryTypeResult, type VirtualView } from "vibelang-lang-lower"
import { executableScript, type EmitOptions } from "./exec.ts"

export interface WireCheckDiagnostic {
  readonly messageText: string
  readonly start: number
  readonly length: number
  readonly code: number
  readonly category?: string
  readonly fixes?: readonly DiagnosticFix[]
}

export interface WireCheckResult {
  diagnostics?: WireCheckDiagnostic[]
  replaceDiagnostics?: { index: number; replacement: WireCheckDiagnostic | null }[]
}

export interface CheckRequest {
  readonly engine: Engine
  readonly projection: Projection
  readonly fileName: string
  readonly originalText: string
  readonly projectFileNames: readonly string[]
  readonly diagnostics: readonly CheckDiagnostic[]
  /** Lowering diagnostics that transform could not carry (warnings, suggestions, fixes). */
  readonly deferred: readonly ProjectedDiagnostic[]
  readonly queryType: (request: QueryTypeRequest) => Promise<QueryTypeResult>
  readonly message: (pack: string, code: number, message: string) => string
}

/** The main virtual a check hook reads: its text, a lazily parsed AST and the map back to the source. */
export function virtualView(fileName: string, projection: Projection): VirtualView {
  let ast: ts.SourceFile | undefined
  return {
    text: projection.text,
    get ast() { return ast ??= parse(fileName.replace(/\.[^./]*$/, "") + projection.extension, projection.text, projection.extension === ".tsx") },
    toOriginal(start, end) {
      const [from, to, fidelity] = virtualToOriginalSpan(projection.segments, start, end)
      return { start: from, end: to, fidelity }
    },
  }
}

export async function checkFile(request: CheckRequest): Promise<WireCheckResult> {
  const { engine, projection } = request
  const virtual = virtualView(request.fileName, projection)
  const diagnostics: WireCheckDiagnostic[] = request.deferred.map(d => ({ messageText: request.message(d.pack, d.code, d.message),
    start: d.start, length: d.length, code: d.code, category: d.category, ...d.fixes ? { fixes: d.fixes } : {} }))
  const replaced = new Map<number, WireCheckDiagnostic | null>()
  const finish = (pack: string, d: CheckFileDiagnostic): WireCheckDiagnostic | undefined => {
    const category = engine.severity(pack, d.code, d.rule, d.category)
    if (category === "off") return undefined
    return { messageText: request.message(pack, d.code, d.messageText), start: d.start, length: d.length, code: d.code,
      category, ...d.fixes?.length ? { fixes: d.fixes } : {} }
  }
  for (const name of projection.packs) {
    const pack = engine.packs.get(name)
    if (!pack?.hooks.check) continue
    const result = await pack.hooks.check({ fileName: request.fileName, language: name, originalText: request.originalText,
      projectFileNames: request.projectFileNames, diagnostics: request.diagnostics, options: pack.language.options ?? {},
      queryType: request.queryType, ts: hostTypeScript, virtual })
    for (const d of result?.diagnostics ?? []) {
      const out = finish(name, d)
      if (out) diagnostics.push(out)
    }
    for (const { index, replacement } of result?.replaceDiagnostics ?? []) {
      if (replaced.has(index)) continue
      replaced.set(index, replacement ? finish(name, replacement) ?? null : null)
    }
  }
  const result: WireCheckResult = {}
  if (diagnostics.length) result.diagnostics = diagnostics
  if (replaced.size) result.replaceDiagnostics = [...replaced].map(([index, replacement]) => ({ index, replacement }))
  return result
}

export interface EmitRequest {
  readonly engine: Engine
  readonly projection: Projection
  readonly fileName: string
  readonly outputFileName: string
  readonly kind: "js" | "dts"
  readonly text: string
  readonly sourceMap?: string
  readonly originalText?: string
  readonly options?: EmitOptions
}

/** Runs the executable rendering for JavaScript, then chains the packs' emit hooks; undefined keeps the host's output. */
export async function transformEmit(request: EmitRequest): Promise<{ text: string; sourceMap?: string } | undefined> {
  let text = request.text, sourceMap = request.sourceMap, changed = false
  if (request.kind === "js" && request.originalText !== undefined) {
    const script = executableScript({ engine: request.engine, fileName: request.fileName, outputFileName: request.outputFileName,
      originalText: request.originalText, text, sourceMap, options: request.options ?? {} })
    if (script) { changed = true; text = script.text; sourceMap = script.sourceMap ?? sourceMap }
  }
  for (const name of request.projection.packs) {
    const pack = request.engine.packs.get(name)
    if (!pack?.hooks.emit) continue
    const result = await pack.hooks.emit({ fileName: request.fileName, outputFileName: request.outputFileName,
      kind: request.kind, language: name, text, sourceMap, options: pack.language.options ?? {}, virtualText: request.projection.text })
    if (!result) continue
    changed = true
    text = result.text
    sourceMap = result.sourceMap ?? sourceMap
  }
  return changed ? { text, ...sourceMap ? { sourceMap } : {} } : undefined
}
