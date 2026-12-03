// The effect pack's lower hook: the Go mapper's projection (vibelangmapper Project) of the effect forms. It reads
// the source (source.ts, bang.ts), walks the parsed file recording a plan (projector.ts and the form modules),
// renders the plan behind the prelude import line, and hands lang-lower the result as splice edits.
import type { ts } from "vibelang-lang-mapper"
import type { LowerContext } from "vibelang-lang-mapper"
import { readBangTypes } from "./bang.ts"
import { catchForm, checkCatchPlacement, isCatch } from "./catch.ts"
import { errorForm, mutableMember } from "./errors.ts"
import { checkPlainContract, checkSyntax, hatchForms, inHatch } from "./hatch.ts"
import { fiberForms, isPreludeForkCall } from "./fibers.ts"
import { functionForms } from "./functions.ts"
import { effectForms, retainedForms, voidForms } from "./control.ts"
import { render, splices, withoutKeywords } from "./plan.ts"
import { CodeUnprojectedForm, Projector } from "./projector.ts"
import { readSource, skipTrivia, type SourceToken } from "./source.ts"
import { parseExpressionAt, parseVibe, type DoCalls } from "./parse.ts"
import { throwForm, tryForms } from "./try.ts"
import { nestedNamespaceForms, retiredForms } from "./retired.ts"
import { bangOf, typeForms } from "./types.ts"
import { doForm, prepareDos } from "./dos.ts"
import { checkThrowLookahead } from "./lookahead.ts"
import { catchParts } from "./catch.ts"
import { fiberOf } from "./fibers.ts"
import { holdsScope, isLoopStatementRegion, maskWord, ownsForks } from "./regions.ts"

export const PreludeModule = "vibelang-ts-mapper/prelude"

/** Builds the projector of a source text: the reading, the parse and the registered forms. */
export function project(t: typeof ts, source: string, tokens: readonly SourceToken[], jsx: boolean, prior: ReadonlyMap<string, string> = new Map()): Projector {
  const helpers = new Set([prior.get("$task"), prior.get("$workflow")].filter((name): name is string => !!name))
  const reading = readSource(t, source, tokens, jsx, helpers)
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
  // Node positions read against the parsed text, with the limits the parser saw as spaces restored.
  let positions = bangs.text
  for (const loop of reading.loops.values()) {
    if (loop.limit) positions = positions.slice(0, loop.limit[0]) + reading.limitParse.slice(loop.limit[0], loop.limit[1]) + positions.slice(loop.limit[1])
  }
  const p = new Projector(t, file, reading, bangs.types, positions)
  p.doCalls = doCalls
  // A for concurrent limit is blanked for the parser; parse it on its own, under its loop.
  for (const node of forOfs(t, file)) {
    const at = p.tokenStart(node), loop = reading.loops.get(at)
    if (loop?.kind !== "concurrent" || !loop.limit) continue
    const limit = parseExpressionAt(t, positions, loop.limit[0], loop.limit[1], reading.dos, jsx, doCalls)
    if (!limit) continue
    Object.defineProperty(limit, "parent", { value: node, writable: true, configurable: true })
    p.markParsed(limit)
    p.limits.set(at, limit)
  }
  for (const mark of reading.fibers.values()) {
    if (mark.kind !== "forkIn" || mark.open === undefined || mark.close === undefined) continue
    const scope = parseExpressionAt(t, reading.base, mark.open + 1, mark.close, reading.dos, jsx, doCalls)
    if (scope) { p.forkScopes.set(mark.at, scope); p.frames.push([mark.open + 1, mark.close]); p.markParsed(scope) }
  }
  p.forms.push(retiredForms, nestedNamespaceForms, tryForms, retainedForms, voidForms, errorForm, mutableMember, (q, node) => typeForms(q, node), catchForm, fiberForms, hatchForms, doForm, functionForms)
  p.effectForms.push(effectForms, throwForm)
  p.isPreludeForkCall = node => isPreludeForkCall(p, node)
  p.isRegionTransparent = node => p.doArrow(node)
  p.checkPlainContract = fn => checkPlainContract(p, fn)
  p.maskWordOf = node => maskWord(p, node)
  p.isSpannedForm = node => !!p.tryValueHelper(node) || !!catchParts(p, node) || (fiberOf(p, node) !== undefined && fiberOf(p, node)!.kind !== "fork") ||
    t.isForOfStatement(node) && p.reading.loops.get(p.tokenStart(node))?.kind === "concurrent"
  p.isSynthesizedNode = node => !!p.tryValueHelper(node) || !!catchParts(p, node) || (fiberOf(p, node) !== undefined && fiberOf(p, node)!.kind !== "fork") ||
    !!bangOf(p, node) || p.doCallAt(node) || t.isVoidExpression(node) && (p.reading.throws.has(p.tokenStart(node)) || p.reading.retiredAwaits.has(p.tokenStart(node))) ||
    (fiberOf(p, node)?.kind === "join") || p.completions_.has(node) ||
    t.isClassDeclaration(node) && !!node.name && p.reading.errorDeclarations.has(p.tokenStart(node.name))
  p.isScopeRegion = (node, e) => {
    if (!e.effect || e.producer || !ownsForks(p, node)) return false
    if (t.isBlock(node)) { const start = p.tokenStart(node); return p.text[start] === "{" && holdsScope(p, node.statements) }
    return isLoopStatementRegion(p, node)
  }
  // The keyword fork's callee is a source identifier naming the prelude's fork.
  if ([...p.reading.fibers.values()].some(m => m.kind === "fork") && !p.names.topLevel.has("fork")) p.names.imports.set("fork", "fork")
  // Helpers earlier stages wrote (ctx.prelude.take), under the local names they chose.
  for (const [key, local] of prior) {
    const exported = key.replace(/^type /, "")
    if (key.startsWith("type ")) p.names.typeOnly.add(exported)
    p.names.imports.set(exported, local)
  }
  for (const [at, next] of reading.dropped) p.plan.replace(at, next, "")
  prepareDos(p)
  checkThrowLookahead(p)
  checkCatchPlacement(p)
  const unlowered = [...reading.unlowered]
  for (const statement of file.statements) {
    p.statement = statement
    while (unlowered.length && unlowered[0][0] < statement.end) { const [at, end] = unlowered.shift()!; p.unprojectedAt(at, end) }
    p.visit(statement, {})
  }
  checkSyntax(p)
  // checkCatchExpressionHatches (D239): a catch expression in a hatch body, reported after the do diagnostics.
  const hatched = (node: ts.Node): void => {
    if (isCatch(p, node) && inHatch(p, node)) p.lateDiagnostics.push({ start: p.tokenStart(node.questionToken), length: 5, code: 2114,
      message: "A catch expression is VibeLang syntax, but a hatch body is plain TypeScript. Move the catch out of the hatch, or use a try statement inside it." })
    t.forEachChild(node, hatched)
  }
  t.forEachChild(file, hatched)
  return p
}

export function lower(ctx: LowerContext): void {
  const t = ctx.ts
  const jsx = ctx.file.virtualExtension === ".tsx"
  const module = typeof ctx.options.preludeModule === "string" ? ctx.options.preludeModule : PreludeModule
  const p = project(t, ctx.source, ctx.tokens, jsx, ctx.prelude.take(module))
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
  for (const d of [...p.diagnostics, ...p.doDiagnostics, ...p.lateDiagnostics]) ctx.report({ start: d.start, length: d.length, code: d.code, message: d.message })
}

function forOfs(t: typeof ts, file: ts.SourceFile): ts.ForOfStatement[] {
  const out: ts.ForOfStatement[] = []
  const visit = (node: ts.Node): void => { if (t.isForOfStatement(node)) out.push(node); t.forEachChild(node, visit) }
  visit(file)
  return out
}
