// The executable rendering behind transformEmit's JavaScript. The virtual file a composition projects is for type
// checking; a pack whose runnable code differs exports an `exec` hook, which lowers the file in place of `lower`
// for this rendering (packs without one lower both renderings alike). The JavaScript the host emitted from the
// checking projection is replaced by this rendering with its types erased by TypeScript's single-file transpiler,
// and its source map is composed back onto the original file through the rendering's segments.
import ts from "typescript"
import { Engine, type Output } from "vibelang-lang-dag"
import type { Pack, Segment } from "vibelang-lang-lower"

/** The compiler options the rendering's transpile follows (the mapper's declared compilerOptions). */
export interface EmitOptions {
  readonly target?: number
  readonly jsx?: number
  readonly jsxFactory?: string
  readonly jsxFragmentFactory?: string
  readonly jsxImportSource?: string
}

/** Diagnostics an exec hook reports when its rendering has no JavaScript (overlapping edits). */
const NO_SCRIPT = "The executable rendering produced invalid or overlapping edits"

const execEngines = new WeakMap<Engine, Engine | null>()

/** The engine whose packs lower with their exec hooks, or null when no pack of the composition has one. */
function execEngine(engine: Engine): Engine | null {
  let cached = execEngines.get(engine)
  if (cached !== undefined) return cached
  const packs = new Map<string, Pack>()
  let any = false
  for (const [name, pack] of engine.packs) {
    any ||= !!pack.hooks.exec
    packs.set(name, pack.hooks.exec ? { ...pack, hooks: { ...pack.hooks, lower: pack.hooks.exec } } : pack)
  }
  cached = any ? new Engine(engine.composition, packs, engine.rules) : null
  execEngines.set(engine, cached)
  return cached
}

/** The executable rendering of a file, or undefined when no pack renders one or a pack could not. */
export function executable(engine: Engine, fileName: string, content: string): Output | undefined {
  const exec = execEngine(engine)
  if (!exec) return undefined
  const projection = exec.project(fileName, content)
  if (!projection || projection.diagnostics.some(d => d.message.startsWith(NO_SCRIPT))) return undefined
  return projection
}

/** Whether host JavaScript is a CommonJS module (the project's module setting for this file). */
const isCommonJS = (js: string): boolean => /^(?:"use strict";\s*)?Object\.defineProperty\(exports, "__esModule"/m.test(js) || /\bexports\.\w+ = |\brequire\("/.test(js) && !/^\s*(?:import|export)\s/m.test(js)

export interface ScriptRequest {
  readonly engine: Engine
  readonly fileName: string
  readonly outputFileName: string
  readonly originalText: string
  /** The JavaScript and source map the host emitted from the checking projection. */
  readonly text: string
  readonly sourceMap?: string
  readonly options: EmitOptions
}

/** The JavaScript of the executable rendering, with a source map onto the original file when the host wrote one. */
export function executableScript(request: ScriptRequest): { text: string; sourceMap?: string } | undefined {
  const rendering = executable(request.engine, request.fileName, request.originalText)
  if (!rendering) return undefined
  const o = request.options
  const tsx = rendering.extension === ".tsx"
  const preserve = o.jsx === undefined || o.jsx === ts.JsxEmit.Preserve || o.jsx === ts.JsxEmit.None
  const out = ts.transpileModule(rendering.text, {
    fileName: "/module" + rendering.extension,
    reportDiagnostics: true,
    compilerOptions: {
      target: o.target || ts.ScriptTarget.ES2022,
      module: isCommonJS(request.text) ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext,
      sourceMap: true,
      ...tsx ? { jsx: preserve ? ts.JsxEmit.Preserve : o.jsx, ...o.jsxFactory ? { jsxFactory: o.jsxFactory } : {},
        ...o.jsxFragmentFactory ? { jsxFragmentFactory: o.jsxFragmentFactory } : {}, ...o.jsxImportSource ? { jsxImportSource: o.jsxImportSource } : {} } : {},
    },
  })
  // Text that does not parse is VibeLang syntax the packs did not lower: the host's output stays.
  if (out.diagnostics?.some(d => d.category === ts.DiagnosticCategory.Error)) return undefined
  let js = out.outputText.replace(/\n?\/\/# sourceMappingURL=\S*\s*$/, "\n")
  const hostUrl = /\/\/# sourceMappingURL=\S*\s*$/.exec(request.text)?.[0]
  if (hostUrl) js += hostUrl.trimEnd() + "\n"
  if (!request.sourceMap || !out.sourceMapText) return { text: js }
  return { text: js, sourceMap: composeSourceMap(out.sourceMapText, rendering, request.originalText, request.sourceMap) }
}

// ── source maps ────────────────────────────────────────────────────────────────────────────────────────────

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

function decodeVlq(segment: string): number[] {
  const out: number[] = []
  let value = 0, shift = 0
  for (const c of segment) {
    const digit = B64.indexOf(c)
    value += (digit & 31) << shift
    if (digit & 32) { shift += 5; continue }
    out.push(value & 1 ? -(value >>> 1) : value >>> 1)
    value = 0
    shift = 0
  }
  return out
}

function encodeVlq(values: readonly number[]): string {
  let out = ""
  for (const v of values) {
    let n = v < 0 ? (-v << 1) | 1 : v << 1
    do { let digit = n & 31; n >>>= 5; if (n) digit |= 32; out += B64[digit] } while (n)
  }
  return out
}

const lineStarts = (text: string): number[] => { const s = [0]; for (let i = 0; i < text.length; i++) if (text[i] === "\n") s.push(i + 1); return s }

/** A rendering position in the original text: through the verbatim segment that holds it, else where its edit starts. */
function originalPosition(segments: readonly Segment[], pos: number): number {
  let lo = 0, hi = segments.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (segments[mid].virtualEnd > pos) hi = mid; else lo = mid + 1 }
  const s = segments[lo]
  if (s && s.virtualStart <= pos) return s.originalStart + Math.min(pos - s.virtualStart, s.originalEnd - s.originalStart)
  return lo > 0 ? segments[lo - 1].originalEnd : 0
}

/** Each mapping of the transpiler's map (JavaScript to the rendering) moved to the original file through segments. */
function composeSourceMap(tsMap: string, rendering: Output, original: string, hostMap: string): string | undefined {
  let raw: { mappings: string }, host: { file?: string; sourceRoot?: string; sources?: string[] }
  try { raw = JSON.parse(tsMap); host = JSON.parse(hostMap) } catch { return undefined }
  const segments = [...rendering.segments].sort((a, b) => a.virtualStart - b.virtualStart)
  const execLines = lineStarts(rendering.text), originalLines = lineStarts(original)
  const lines = raw.mappings.split(";")
  let sourceLine = 0, sourceColumn = 0, prevLine = 0, prevColumn = 0
  const outLines = lines.map(line => {
    let generated = 0, prevGenerated = 0
    const out: string[] = []
    for (const segment of line ? line.split(",") : []) {
      const v = decodeVlq(segment)
      generated += v[0]
      if (v.length < 4) { out.push(encodeVlq([generated - prevGenerated])); prevGenerated = generated; continue }
      sourceLine += v[2]
      sourceColumn += v[3]
      const pos = Math.min((execLines[sourceLine] ?? rendering.text.length) + sourceColumn, rendering.text.length)
      const at = Math.min(Math.max(originalPosition(segments, pos), 0), original.length)
      let l = 0, h = originalLines.length
      while (l < h) { const m = (l + h) >> 1; if (originalLines[m] > at) h = m; else l = m + 1 }
      const line0 = Math.max(l - 1, 0), column = at - originalLines[line0]
      out.push(encodeVlq([generated - prevGenerated, 0, line0 - prevLine, column - prevColumn]))
      prevGenerated = generated
      prevLine = line0
      prevColumn = column
    }
    return out.join(",")
  })
  return JSON.stringify({ version: 3, file: host.file, ...host.sourceRoot ? { sourceRoot: host.sourceRoot } : {},
    sources: host.sources ?? [], sourcesContent: [original], names: [], mappings: outLines.join(";") })
}
