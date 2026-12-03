// The brand pack's lower hook (VIP-83): `brand Name = Base [where pred]` declarations and `expr is Name`
// narrowing, as splice edits. It reproduces vibelangmapper.rewriteBrands byte for byte: the same text, the
// same verbatim segments and the same diagnostics, renumbered BR83xx (EK83xx in the Go mapper, packs/brand/codes.json).
import type { EditText, LowerContext, PackDiagnostic, Token } from "vibelang-lang-mapper"
import { findIsExpressionLHSStart, isTypeScriptTypePredicate, markTypeContextTokens } from "./narrow.ts"
import { CodeBrandIncompatibleComposition, CodeBrandNominalIs, isIdent, K, parseDecl, isDeclStart, useKinds, type Decl } from "./parse.ts"

interface IsRewrite { startPos: number; endPos: number; lhsEnd: number; nameStart: number; nameEnd: number }

type Brands = Map<string, Decl>

const isKnownLocalBrand = (baseText: string, brands: Brands, self: string): boolean => baseText !== self && brands.has(baseText)

function rootBaseType(d: Decl | undefined, brands: Brands, seen: Set<string>): string {
  if (!d || seen.has(d.name)) return ""
  seen.add(d.name)
  if (d.kind === "composed") {
    let common = ""
    for (const op of d.operands) {
      const r = rootBaseType(brands.get(op.name), brands, seen)
      if (!brands.has(op.name) || r === "") return ""
      if (common === "") common = r
      else if (common !== r) return ""
    }
    return common
  }
  const parent = brands.get(d.baseText)
  return parent ? rootBaseType(parent, brands, seen) : d.baseText.trim()
}

function checkComposedBaseCompatibility(d: Decl, brands: Brands, diagnostics: PackDiagnostic[]): void {
  let firstBase = "", firstName = ""
  for (const op of d.operands) {
    const b = brands.get(op.name)
    if (!b) continue
    const base = rootBaseType(b, brands, new Set())
    if (base === "") continue
    if (firstBase === "") { firstBase = base; firstName = op.name }
    else if (base !== firstBase) {
      diagnostics.push({ start: d.baseStart, length: d.baseEnd - d.baseStart, code: CodeBrandIncompatibleComposition,
        message: "Composed brand `" + d.name + "` combines `" + firstName + "` (base `" + firstBase + "`) and `" + op.name + "` (base `" + base + "`), which do not share a common base type." })
      return
    }
  }
}

function isNominalOnly(b: Decl | undefined, brands: Brands, seen = new Set<string>()): boolean {
  if (!b || seen.has(b.name)) return true
  seen.add(b.name)
  switch (b.kind) {
    case "refined": return false
    case "nominal": case "subtype": return true
    case "composed": return b.operands.every(op => brands.has(op.name) && isNominalOnly(brands.get(op.name), brands, seen))
  }
}

/** Spaces for every UTF-8 byte of text except line breaks: vibelangmapper.erasedText. */
const erased = (text: string): string => text.replace(/[^\n\r]/g, c => " ".repeat(Buffer.byteLength(c)))

/** Go's strconv.Quote for the keys a brand writes (JSON's quoting agrees on printable text). */
const quote = (s: string): string => JSON.stringify(s)

function findDecls(tokens: readonly Token[], text: string, diagnostics: PackDiagnostic[]): Decl[] {
  const decls: Decl[] = []
  let parenDepth = 0, bracketDepth = 0
  for (let i = 0; i < tokens.length;) {
    if (parenDepth === 0 && bracketDepth === 0 && isDeclStart(tokens, i)) {
      const parsed = parseDecl(tokens, i, text)
      if (parsed) { decls.push(parsed[0]); diagnostics.push(...parsed[2]); i = parsed[1]; continue }
    }
    switch (tokens[i].kind) {
      case K.OpenParenToken: parenDepth++; break
      case K.CloseParenToken: if (parenDepth > 0) parenDepth--; break
      case K.OpenBracketToken: bracketDepth++; break
      case K.CloseBracketToken: if (bracketDepth > 0) bracketDepth--; break
    }
    i++
  }
  return decls
}

function findIsRewrites(tokens: readonly Token[], decls: readonly Decl[], brands: Brands, jsx: boolean, diagnostics: PackDiagnostic[]): IsRewrite[] {
  const rewrites: IsRewrite[] = []
  if (!brands.size) return rewrites
  const inBrandHead: boolean[] = new Array(tokens.length).fill(false)
  for (const d of decls) {
    const headEnd = d.hasWhere && d.predStartIdx > 0 ? d.predStartIdx : d.endTokIdx
    for (let k = d.startTokIdx; k < headEnd && k < tokens.length; k++) inBrandHead[k] = true
  }
  const typeCtx = markTypeContextTokens(tokens)
  for (let i = 1; i + 1 < tokens.length; i++) {
    if (inBrandHead[i] || typeCtx[i]) continue
    const tok = tokens[i], next = tokens[i + 1]
    if (tok.kind !== K.IsKeyword || tok.lineBreak || !isIdent(next) || next.lineBreak) continue
    if (i + 2 < tokens.length && tokens[i + 2].kind === K.OpenParenToken) continue
    if (tokens[i - 1].kind === K.DotToken || tokens[i - 1].kind === K.QuestionDotToken) continue
    const brand = brands.get(next.text)
    if (!brand) continue
    const lhsIdx = findIsExpressionLHSStart(tokens, i)
    if (lhsIdx < 0 || isTypeScriptTypePredicate(tokens, lhsIdx, typeCtx)) continue
    if (jsx && lhsIdx > 0 && tokens[lhsIdx - 1].kind === K.GreaterThanToken) continue
    if (isNominalOnly(brand, brands)) {
      diagnostics.push({ start: tokens[lhsIdx].start, length: next.end - tokens[lhsIdx].start, code: CodeBrandNominalIs,
        message: "Cannot narrow with `is` on nominal brand `" + brand.name + "`; nominal brands have no runtime predicate — construct explicitly with `" + brand.name + "(x)`." })
      continue
    }
    rewrites.push({ startPos: tokens[lhsIdx].start, endPos: next.end, lhsEnd: tokens[i - 1].end, nameStart: next.start, nameEnd: next.end })
  }
  return rewrites.sort((a, b) => a.startPos - b.startPos || b.endPos - a.endPos)
}

export function lower(ctx: LowerContext): void {
  const text = ctx.source
  if (!text.includes("brand")) return
  useKinds(ctx.ts.SyntaxKind)
  const tokens = ctx.tokens
  if (!tokens.length) return
  const diagnostics: PackDiagnostic[] = []
  const decls = findDecls(tokens, text, diagnostics)
  if (!decls.length && !diagnostics.length) return
  const brands: Brands = new Map()
  for (const d of decls) if (!d.invalid) brands.set(d.name, d)
  for (const d of decls) {
    if (d.invalid) continue
    if (d.hasWhere) d.kind = "refined"
    else if (d.operands.length >= 2) { d.kind = "composed"; checkComposedBaseCompatibility(d, brands, diagnostics) }
    else d.kind = isKnownLocalBrand(d.baseText, brands, d.name) ? "subtype" : "nominal"
  }
  const rewrites = findIsRewrites(tokens, decls, brands, ctx.file.virtualExtension === ".tsx", diagnostics)
  const { replace, insert } = ctx.edit
  const copy = (from: number, to: number): { from: number; to: number } => ({ from, to })

  /** brandEmitter.emitRange: applies the `is` rewrites wholly inside [from, to), nested ones included. */
  const emitRange = (from: number, to: number): void => {
    let cursor = from, lo = 0, hi = rewrites.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (rewrites[mid].startPos < from) lo = mid + 1; else hi = mid }
    for (let r = lo; r < rewrites.length; r++) {
      const rw = rewrites[r]
      if (rw.startPos < cursor) continue
      if (rw.startPos >= to) break
      if (rw.endPos > to) continue
      insert(rw.startPos, [copy(rw.nameStart, rw.nameEnd), ".is("])
      emitRange(rw.startPos, rw.lhsEnd)
      replace(rw.lhsEnd, rw.endPos, ")")
      cursor = rw.endPos
    }
  }

  const emitDecl = (d: Decl): void => {
    if (d.invalid) { replace(d.startPos, d.endPos, erased(text.slice(d.startPos, d.endPos))); return }
    const exportValue = d.exported && !d.defaultExport
    const exportAgain = exportValue ? "export " : ""
    const key = quote(ctx.file.moduleKey ? `${ctx.file.moduleKey}#${d.name}` : d.name)
    const n = d.name
    // `[export ]type Name` replaces everything from the declaration start to the name, keeping `export`.
    if (exportValue) replace(d.exportEnd, d.nameStart, " type ")
    else replace(d.startPos, d.nameStart, "type ")
    const tail = (rest: EditText): EditText => [...typeof rest === "string" ? [rest] : rest]
    const objectAssign = (helper: string, param: string): string =>
      ` = Object.assign((value: ${param}) => Effect.fromResult(${helper}.result(value)), { is: ${helper}.is, option: ${helper}.option, result: ${helper}.result, unsafe: ${helper}, brand: ${helper} });`
    switch (d.kind) {
      case "nominal":
        replace(d.nameEnd, d.baseStart, " = Brand.Branded<")
        replace(d.baseEnd, d.endPos, [`, ${key}>; ${exportAgain}const `, copy(d.nameStart, d.nameEnd), ` = Brand.nominal<${n}>();`])
        break
      case "subtype": {
        const helper = ctx.scope.fresh("__" + n)
        replace(d.nameEnd, d.baseStart, " = ")
        replace(d.baseEnd, d.endPos, [` & Brand.Brand<${key}>; const ${helper} = Brand.nominal<${n}>(); ${exportAgain}const `,
          copy(d.nameStart, d.nameEnd), `: { (value: ${d.baseText}): ${n}; readonly brand: Brand.Constructor<${n}> } = Object.assign((value: ${d.baseText}): ${n} => value as ${n}, { brand: ${helper} });`])
        break
      }
      case "refined": {
        const helper = ctx.scope.fresh("__" + n)
        const local = isKnownLocalBrand(d.baseText, brands, n)
        replace(d.nameEnd, d.baseStart, local ? " = " : " = Brand.Branded<")
        replace(d.baseEnd, d.predStart, `${local ? ` & Brand.Brand<${key}>; ` : `, ${key}>; `}const ${helper}: Brand.Constructor<${n}> = Brand.make<${n}>(`)
        emitRange(d.predStart, d.predEnd)
        replace(d.predEnd, d.endPos, tail([`); ${exportAgain}const `, copy(d.nameStart, d.nameEnd), objectAssign(helper, d.baseText)]))
        break
      }
      case "composed": {
        const helper = ctx.scope.fresh("__" + n)
        const parts: (string | { from: number; to: number })[] = [`; const ${helper}: Brand.Constructor<${n}> = Brand.all(`]
        d.operands.forEach((op, i) => {
          if (i > 0) parts.push(", ")
          parts.push(copy(op.start, op.end))
          if (brands.get(op.name)?.kind !== "nominal") parts.push(".brand")
        })
        parts.push(`); ${exportAgain}const `, copy(d.nameStart, d.nameEnd))
        const base = rootBaseType(d, brands, new Set())
        const param = base || `Brand.Unbranded<${n}>`
        parts.push(isNominalOnly(d, brands)
          ? ` = Object.assign((value: ${param}): ${n} => value as ${n}, { brand: ${helper} });`
          : objectAssign(helper, param))
        replace(d.nameEnd, d.baseStart, " = ")
        replace(d.baseEnd, d.endPos, parts)
        break
      }
    }
  }

  let cursor = 0
  for (const d of decls) {
    if (d.startPos < cursor) continue
    emitRange(cursor, d.startPos)
    emitDecl(d)
    cursor = d.endPos
  }
  emitRange(cursor, text.length)
  diagnostics.sort((a, b) => a.start - b.start)
  for (const d of diagnostics) ctx.report(d)
}
