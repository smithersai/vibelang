// The effect pack's lower hook: the Go mapper's projection (vibelangmapper Project) of the effect forms. It reads
// the source (source.ts, bang.ts), walks the parsed file recording a plan (projector.ts and the form modules),
// renders the plan behind the prelude import line, and hands lang-lower the result as splice edits.
import type { ts } from "vibelang-lang-mapper"
import type { LowerContext } from "vibelang-lang-mapper"
import { readBangTypes } from "./bang.ts"
import { catchForm, checkCatchPlacement } from "./catch.ts"
import { errorForm } from "./errors.ts"
import { fiberForms, isPreludeForkCall } from "./fibers.ts"
import { functionForms } from "./functions.ts"
import { effectForms, retainedForms } from "./control.ts"
import { render, splices, withoutKeywords } from "./plan.ts"
import { CodeUnprojectedForm, Projector } from "./projector.ts"
import { readSource, skipTrivia, type SourceToken } from "./source.ts"
import { parseVibe, type DoCalls } from "./parse.ts"
import { throwForm, tryForms } from "./try.ts"
import { bangOf, typeForms } from "./types.ts"
import { doForm, prepareDos } from "./dos.ts"
import { catchParts } from "./catch.ts"
import { fiberOf } from "./fibers.ts"
import { holdsScope, isLoopStatementRegion, maskWord, ownsForks } from "./regions.ts"

export const PreludeModule = "vibelang-ts-mapper/prelude"

/** Builds the projector of a source text: the reading, the parse and the registered forms. */
/** An earlier stage's prelude line (ctx.prelude.use) from the module: its length and its specifiers. */
export function priorPrelude(source: string, module: string): { length: number; specifiers: string[] } | undefined {
  const tail = `} from ${JSON.stringify(module)};\n`
  if (!source.startsWith("import { ")) return undefined
  const end = source.indexOf(tail)
  if (end < 0 || source.slice(0, end).includes("\n")) return undefined
  return { length: end + tail.length, specifiers: source.slice(9, end).split(",").map(s => s.trim()).filter(Boolean) }
}

export function project(t: typeof ts, source: string, tokens: readonly SourceToken[], jsx: boolean, prior: readonly string[] = []): Projector {
  const reading = readSource(t, source, tokens, jsx)
  const bangs = readBangTypes(t, reading.parse, tokens, jsx, reading.dos)
  const doCalls: DoCalls = new Map()
  const file = parseVibe(t, bangs.text, reading.dos, jsx, doCalls)
  // An effect block parenthesized for the parser only starts where its word does, as the mapper's arrow does.
  const unwrap = (node: ts.Node): void => {
    if (t.isParenthesizedExpression(node) && reading.standInParens.has(node.pos === 0 ? 0 : skipTrivia(bangs.text, node.pos)) && t.isArrowFunction(node.expression)) {
      Object.defineProperty(node.expression, "pos", { value: skipTrivia(bangs.text, node.pos), writable: true, configurable: true, enumerable: true })
    }
    t.forEachChild(node, unwrap)
  }
  if (reading.standInParens.size) unwrap(file)
  const p = new Projector(t, file, reading, bangs.types, bangs.text)
  p.doCalls = doCalls
  p.forms.push(tryForms, retainedForms, errorForm, (q, node) => typeForms(q, node), catchForm, fiberForms, doForm, functionForms)
  p.effectForms.push(effectForms, throwForm)
  p.isPreludeForkCall = node => isPreludeForkCall(p, node)
  p.isRegionTransparent = node => p.doArrow(node)
  p.maskWordOf = node => maskWord(p, node)
  p.isSpannedForm = node => !!p.tryValueHelper(node) || !!catchParts(p, node) || (fiberOf(p, node) !== undefined && fiberOf(p, node)!.kind !== "fork") ||
    t.isForOfStatement(node) && p.reading.loops.get(p.tokenStart(node))?.kind === "concurrent"
  p.isSynthesizedNode = node => !!p.tryValueHelper(node) || !!catchParts(p, node) || (fiberOf(p, node) !== undefined && fiberOf(p, node)!.kind !== "fork") ||
    !!bangOf(p, node) || p.doCallAt(node) || p.completions_.has(node) ||
    t.isClassDeclaration(node) && !!node.name && p.reading.errorDeclarations.has(p.tokenStart(node.name))
  p.isScopeRegion = (node, e) => {
    if (!e.effect || e.producer || !ownsForks(p, node)) return false
    if (t.isBlock(node)) { const start = p.tokenStart(node); return p.text[start] === "{" && holdsScope(p, node.statements) }
    return isLoopStatementRegion(p, node)
  }
  // The keyword fork's callee is a source identifier naming the prelude's fork.
  if ([...p.reading.fibers.values()].some(m => m.kind === "fork") && !p.names.topLevel.has("fork")) p.names.imports.set("fork", "fork")
  for (const specifier of prior) {
    const bare = specifier.replace(/^type /, "")
    const [exported, local] = bare.split(/ as /)
    p.names.imports.set(exported, local ?? exported)
  }
  prepareDos(p)
  checkCatchPlacement(p)
  for (const statement of file.statements) {
    p.statement = statement
    p.visit(statement, {})
  }
  return p
}

export function lower(ctx: LowerContext): void {
  const t = ctx.ts
  const jsx = ctx.file.virtualExtension === ".tsx"
  const module = typeof ctx.options.preludeModule === "string" ? ctx.options.preludeModule : PreludeModule
  const prior = priorPrelude(ctx.source, module)
  const p = project(t, ctx.source, ctx.tokens, jsx, prior?.specifiers)
  if (prior) p.plan.replace(0, prior.length, "")
  // A supplemental virtual (the proofs file) imports the prelude only when it uses a name of it.
  const head = (): string => ctx.file.supplemental && !p.names.imports.size ? "" : p.names.importLine(module)
  let rendered = render(p.plan.edits, p.text, p.names, head)
  let keywords = p.keywords
  if (rendered.overlap >= 0) {
    const overlap = rendered.overlap
    rendered = render([], ctx.source, p.names, () => "")
    keywords = []
    p.diagnostics.push({ start: overlap, length: 0, code: CodeUnprojectedForm,
      message: "The TypeScript 7 mapper produced invalid or overlapping edits here; the file is passed through unchanged." })
  }
  const segments = withoutKeywords(rendered.segments, keywords)
  for (const s of splices(rendered.text, segments, ctx.source)) {
    const parts = s.parts.map(part => typeof part === "string" ? part : { from: part.from, to: part.to })
    if (s.atom) ctx.edit.replace(s.start, s.end, parts, {})
    else if (s.start === s.end) ctx.edit.insert(s.start, parts)
    else ctx.edit.replace(s.start, s.end, parts)
  }
  // The supplemental view's projection reports nothing: its diagnostics are the main view's (Go: proofMode).
  if (ctx.file.supplemental) return
  for (const d of [...p.diagnostics, ...p.doDiagnostics]) ctx.report({ start: d.start, length: d.length, code: d.code, message: d.message })
}
