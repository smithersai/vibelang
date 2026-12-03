// Inline `module name { ... }` declarations (VIP-40, docs/plugins/syntax/module-declarations.md).
// Each top-level module body is standalone TypeScript (TSX in `.vibex`), checked via a supplemental virtual file
// whose text blanks everything outside the body so offsets match the source, and referenced from the main module
// through its canonical injective specifier `./<basename>.<encoded>.js`.
import { basename } from "node:path"
import type { LowerContext, Token, ts } from "vibelang-lang-mapper"
import { blankText, checkModuleBody, checkModuleValueUses, collectTopLevelValueBindings, decodeIdentifier, isIdentifierToken, isWord } from "./module-check.ts"
export { decodeIdentifier } from "./module-check.ts"

export const CodeModulePlacement = 4001
export const CodeModuleExport = 4002
export const CodeModuleExpression = 4003
export const CodeModuleRedeclared = 4005
export const CodeModuleSpecifier = 4006

const MSG_PLACEMENT = "A module declaration stands at the top level of a .vibe file. Move it to the top level."
const MSG_EXPORT = "A module declaration is not exported; re-export its members with export { … } from name."
const MSG_EXPRESSION = "A module expression is not supported. Write module name { … } at the top level and import from name."
const MSG_ATTRS = "An identifier module specifier cannot carry import attributes. Use a string specifier for a file or package."

const EXPR_CONTINUATIONS = new Set(["as", "satisfies", "is", "of"])

/** Canonical injective module filename part (vibelang_modules.go:moduleDeclarationFileNamePart). */
export function encodeModuleName(name: string): string {
  let out = ""
  for (const ch of decodeIdentifier(name)) {
    const cp = ch.codePointAt(0)!
    if ((cp >= 0x61 && cp <= 0x7a) || (cp >= 0x30 && cp <= 0x39) || cp === 0x5f) out += ch
    else out += `-${cp.toString(16)}-`
  }
  return out
}

export function moduleFileSuffix(name: string, jsx: boolean): string {
  return `.${encodeModuleName(name)}.${jsx ? "tsx" : "ts"}`
}

export function moduleSpecifier(fileName: string, name: string): string {
  return `./${basename(fileName) || "module.vibe"}.${encodeModuleName(name)}.js`
}

interface ModuleDecl {
  readonly start: number
  readonly end: number
  readonly keyword: Token
  readonly name?: Token
  readonly decodedName: string
  readonly bodyStart: number
  readonly bodyEnd: number
  readonly kind: "valid" | "nested" | "exported" | "expression" | "defaultExport" | "anonymous"
  readonly exportToken?: Token
}

interface ModuleRef {
  readonly token: Token
  readonly decodedName: string
  readonly hasAttributes: boolean
}

function isStatementStart(t: typeof ts, tokens: readonly Token[], i: number): boolean {
  if (i === 0) return true
  const K = t.SyntaxKind, prev = tokens[i - 1]
  if (prev.kind === K.SemicolonToken || prev.kind === K.OpenBraceToken || prev.kind === K.CloseBraceToken || prev.kind === K.ExportKeyword) return true
  if (prev.kind === K.ColonToken && !prev.lineBreak) {
    const before = tokens[i - 2]
    if (before && (before.kind === K.DefaultKeyword || (isIdentifierToken(t, before) && isStatementStart(t, tokens, i - 2)))) return true
  }
  if (tokens[i].lineBreak) {
    const continues = new Set([
      K.EqualsToken, K.PlusEqualsToken, K.MinusEqualsToken, K.OpenParenToken, K.OpenBracketToken, K.CommaToken,
      K.ColonToken, K.QuestionToken, K.EqualsGreaterThanToken, K.DotToken, K.QuestionDotToken,
      K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken, K.PlusToken, K.MinusToken,
      K.AsteriskToken, K.SlashToken, K.PercentToken, K.BarToken, K.AmpersandToken, K.CaretToken,
      K.ReturnKeyword, K.ThrowKeyword, K.YieldKeyword, K.AwaitKeyword, K.DefaultKeyword, K.NewKeyword,
      K.TypeOfKeyword, K.VoidKeyword, K.DeleteKeyword, K.InKeyword, K.InstanceOfKeyword,
    ])
    if (!continues.has(prev.kind)) return true
  }
  return false
}

function findModuleDecls(t: typeof ts, tokens: readonly Token[], sourceLength: number): ModuleDecl[] {
  const K = t.SyntaxKind, out: ModuleDecl[] = []
  let braceDepth = 0, parenDepth = 0, bracketDepth = 0
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.kind === K.OpenBraceToken) { braceDepth++; continue }
    if (tok.kind === K.CloseBraceToken) { braceDepth = Math.max(0, braceDepth - 1); continue }
    if (tok.kind === K.OpenParenToken) { parenDepth++; continue }
    if (tok.kind === K.CloseParenToken) { parenDepth = Math.max(0, parenDepth - 1); continue }
    if (tok.kind === K.OpenBracketToken) { bracketDepth++; continue }
    if (tok.kind === K.CloseBracketToken) { bracketDepth = Math.max(0, bracketDepth - 1); continue }
    if (tok.text !== "module" || !isWord(t, tok)) continue
    const prev = tokens[i - 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken || prev.kind === K.DeclareKeyword)) continue
    const next = tokens[i + 1]
    if (!next || next.lineBreak) continue
    let nameTok: Token | undefined, openIdx = -1
    if (next.kind === K.OpenBraceToken) openIdx = i + 1
    else if (isIdentifierToken(t, next) && tokens[i + 2]?.kind === K.OpenBraceToken) { nameTok = next; openIdx = i + 2 }
    else continue
    const isDefaultExport = prev?.kind === K.DefaultKeyword && tokens[i - 2]?.kind === K.ExportKeyword
    const isExport = !isDefaultExport && prev?.kind === K.ExportKeyword
    const stmtStart = isExport || (!isDefaultExport && isStatementStart(t, tokens, i))
    if (!stmtStart && nameTok && EXPR_CONTINUATIONS.has(nameTok.text)) continue
    const openTok = tokens[openIdx], closeIdx = openTok.match, closeTok = closeIdx >= 0 ? tokens[closeIdx] : undefined
    const bodyStart = openTok.end, bodyEnd = closeTok ? closeTok.start : sourceLength, declEnd = closeTok ? closeTok.end : sourceLength
    const decodedName = nameTok ? decodeIdentifier(nameTok.text) : ""
    let kind: ModuleDecl["kind"], start = tok.start, exportToken: Token | undefined
    if (isDefaultExport) { kind = "defaultExport"; exportToken = tokens[i - 2] }
    else if (!stmtStart) kind = "expression"
    else if (!nameTok) kind = "anonymous"
    else if (braceDepth > 0 || parenDepth > 0 || bracketDepth > 0) kind = "nested"
    else if (isExport) { kind = "exported"; exportToken = prev; start = prev.start }
    else kind = "valid"
    out.push({ start, end: declEnd, keyword: tok, name: nameTok, decodedName, bodyStart, bodyEnd, kind, exportToken })
    if (closeIdx >= 0) i = closeIdx
    else break
  }
  return out
}

function findModuleRefs(t: typeof ts, tokens: readonly Token[], from: number, to: number, excluded: readonly [number, number][]): ModuleRef[] {
  const K = t.SyntaxKind, out: ModuleRef[] = []
  const inExcluded = (pos: number): boolean => excluded.some(([a, b]) => pos >= a && pos < b)
  let braceDepth = 0
  for (let i = from; i < to; i++) {
    const tok = tokens[i]
    if (inExcluded(tok.start)) continue
    if (tok.kind === K.OpenBraceToken) { braceDepth++; continue }
    if (tok.kind === K.CloseBraceToken) { braceDepth = Math.max(0, braceDepth - 1); continue }
    if (braceDepth > 0) continue
    if (tok.kind !== K.ImportKeyword && tok.kind !== K.ExportKeyword) continue
    const next = tokens[i + 1]
    if (!next) continue
    if (tok.kind === K.ImportKeyword && (next.kind === K.OpenParenToken || next.kind === K.DotToken)) continue
    if (tok.kind === K.ImportKeyword && isIdentifierToken(t, next)) {
      const after = tokens[i + 2]
      if ((next.text === "defer" || next.text === "source") && (!after || after.kind === K.SemicolonToken || after.kind === K.CloseBraceToken)) {
        out.push({ token: next, decodedName: decodeIdentifier(next.text), hasAttributes: false }); continue
      }
      if (next.kind !== K.TypeKeyword && next.text !== "defer" && next.text !== "source" &&
        (!after || (after.kind !== K.EqualsToken && after.kind !== K.CommaToken && after.kind !== K.FromKeyword &&
          (after.kind === K.SemicolonToken || after.kind === K.CloseBraceToken || after.lineBreak ||
            after.kind === K.WithKeyword || after.kind === K.AssertKeyword)))) {
        const hasAttributes = !!after && (after.kind === K.WithKeyword || after.kind === K.AssertKeyword) && tokens[i + 3]?.kind === K.OpenBraceToken
        out.push({ token: next, decodedName: decodeIdentifier(next.text), hasAttributes }); continue
      }
    }
    let j = i + 1
    if (j < to && (tokens[j].kind === K.TypeKeyword || tokens[j].text === "defer" || tokens[j].text === "source")) j++
    let hasClause = false
    while (j < to) {
      const cur = tokens[j]
      if (cur.kind === K.SemicolonToken) break
      if (cur.kind === K.OpenBraceToken && cur.match >= 0) { hasClause = true; j = cur.match + 1; continue }
      if (cur.kind === K.AsteriskToken) { hasClause = true; j++; continue }
      if (cur.kind === K.FromKeyword && (hasClause || (tok.kind === K.ImportKeyword && j > i + 1))) {
        const spec = tokens[j + 1]
        if (spec && isIdentifierToken(t, spec)) {
          if (spec.kind === K.FromKeyword && isIdentifierToken(t, tokens[j + 2])) { j++; continue }
          const afterSpec = tokens[j + 2]
          const hasAttributes = !!afterSpec && !afterSpec.lineBreak &&
            (afterSpec.kind === K.WithKeyword || afterSpec.kind === K.AssertKeyword) &&
            tokens[j + 3]?.kind === K.OpenBraceToken
          out.push({ token: spec, decodedName: decodeIdentifier(spec.text), hasAttributes })
        }
        break
      }
      if (cur.kind === K.EqualsToken || cur.kind === K.FunctionKeyword || cur.kind === K.ClassKeyword ||
        cur.kind === K.ConstKeyword || cur.kind === K.LetKeyword || cur.kind === K.VarKeyword ||
        cur.kind === K.InterfaceKeyword || cur.kind === K.EnumKeyword || cur.kind === K.DefaultKeyword) break
      if (cur.lineBreak && !hasClause && tokens[j - 1]?.kind !== K.CommaToken) break
      if (isIdentifierToken(t, cur)) hasClause = true
      j++
    }
  }
  return out
}

/** Lowers inline `module` declarations and identifier module specifiers (VIP-40). Returns excluded module ranges. */
export function lowerModules(ctx: LowerContext): [number, number][] {
  if (!/\.vibex?$/.test(ctx.file.fileName)) return []
  const t = ctx.ts, source = ctx.source, tokens = ctx.tokens
  const jsx = ctx.file.virtualExtension === ".tsx"
  const decls = findModuleDecls(t, tokens, source.length)
  const excluded: [number, number][] = decls.map(d => [d.start, d.end])
  const refs = findModuleRefs(t, tokens, 0, tokens.length, excluded)
  if (!decls.length && !refs.length) return []

  const topLevelBindings = decls.some(d => d.kind === "valid")
    ? collectTopLevelValueBindings(t, source, tokens, jsx, excluded)
    : new Set<string>()
  const declaredModules = new Set<string>()
  const valueCheckNames = new Set<string>()
  const seenSuffix = new Set<string>()

  for (const d of decls) {
    if (d.kind === "defaultExport") {
      ctx.report({ start: d.keyword.start, length: d.keyword.end - d.keyword.start, code: CodeModuleExport, message: MSG_EXPORT })
      ctx.edit.replace(d.start, d.end, "null"); continue
    }
    if (d.kind === "expression" || d.kind === "anonymous") {
      ctx.report({ start: d.keyword.start, length: d.keyword.end - d.keyword.start, code: CodeModuleExpression, message: MSG_EXPRESSION })
      ctx.edit.replace(d.start, d.end, d.kind === "expression" ? "null" : blankText(source.slice(d.start, d.end))); continue
    }
    if (d.kind === "nested") {
      ctx.report({ start: d.name!.start, length: d.name!.end - d.name!.start, code: CodeModulePlacement, message: MSG_PLACEMENT })
      ctx.edit.replace(d.start, d.end, blankText(source.slice(d.start, d.end))); continue
    }
    if (d.kind === "exported") {
      const target = d.exportToken ?? d.keyword
      ctx.report({ start: target.start, length: target.end - target.start, code: CodeModuleExport, message: MSG_EXPORT })
      ctx.edit.replace(d.start, d.end, blankText(source.slice(d.start, d.end))); continue
    }
    const name = d.decodedName
    const dup = declaredModules.has(name), collides = topLevelBindings.has(name)
    if (dup || collides) {
      ctx.report({
        start: d.name!.start, length: d.name!.end - d.name!.start, code: CodeModuleRedeclared,
        message: `A module named ${name} redeclares a binding of this file. Rename one of the bindings.`,
      })
    }
    declaredModules.add(name)
    if (!collides) valueCheckNames.add(name)
    const suffix = moduleFileSuffix(name, jsx)
    if (!ctx.file.supplemental && !seenSuffix.has(suffix)) {
      seenSuffix.add(suffix)
      const isExternal = checkModuleBody(ctx, d.bodyStart, d.bodyEnd, jsx, findModuleRefs)
      const virtualName = `${basename(ctx.file.fileName) || "module.vibe"}${suffix}`
      const parts: (string | { from: number; to: number })[] = [
        blankText(source.slice(0, d.bodyStart)),
        { from: d.bodyStart, to: d.bodyEnd },
      ]
      if (!isExternal) parts.push("\nexport {}")
      ctx.supplemental(virtualName, parts)
    }
    ctx.edit.replace(d.start, d.end, blankText(source.slice(d.start, d.end)))
  }

  const refEdits: [number, number, string][] = []
  for (const ref of refs) {
    if (ref.hasAttributes) {
      ctx.report({ start: ref.token.start, length: ref.token.end - ref.token.start, code: CodeModuleSpecifier, message: MSG_ATTRS })
      refEdits.push([ref.token.start, ref.token.end, '""'])
      continue
    }
    if (!declaredModules.has(ref.decodedName)) {
      ctx.report({
        start: ref.token.start, length: ref.token.end - ref.token.start, code: CodeModuleSpecifier,
        message: `This file declares no module named ${ref.decodedName}: write module ${ref.decodedName} { … } at its top level, or import a file with a string specifier.`,
      })
      continue
    }
    const spec = JSON.stringify(moduleSpecifier(ctx.file.fileName, ref.decodedName))
    ctx.edit.replace(ref.token.start, ref.token.end, spec)
    refEdits.push([ref.token.start, ref.token.end, spec])
  }

  if (valueCheckNames.size && !ctx.file.supplemental) {
    const patches: [number, number, string][] = [
      ...decls.map(d => [d.start, d.end, d.kind === "expression" || d.kind === "defaultExport" ? "null" : blankText(source.slice(d.start, d.end))] as [number, number, string]),
      ...refEdits,
    ].sort((a, b) => a[0] - b[0])
    let clean = "", cursor = 0
    for (const [a, b, rep] of patches) {
      if (a < cursor) continue
      clean += source.slice(cursor, a) + rep
      cursor = b
    }
    clean += source.slice(cursor)
    checkModuleValueUses(ctx, valueCheckNames, jsx, clean)
  }

  return excluded
}
