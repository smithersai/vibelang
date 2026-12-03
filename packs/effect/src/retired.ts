// Retired continuation forms (vibelangmapper retired_controls.go): `control Name { … }`, `try { … } handle … { … }`
// (EK3501) and `select { … }` (EK4607). Recovery keeps the source for the CLI migration, but neither rendering
// turns a rejected form into code: the projection writes nothing in its place. The parser reads each as an empty
// block over the same range, so the walk finds it where it stands.
import type { ts } from "vibelang-lang-mapper"
import type { Keyword } from "./plan.ts"
import type { Env, Projector } from "./projector.ts"
import { startsDeclaration } from "./words.ts"
import type { SourceToken } from "./source.ts"

export interface RetiredMark {
  readonly end: number
  readonly word: number
  readonly code: number
  /** The free names the form spells (not after a dot): the fork's tree holds them, so the import line does. */
  readonly names: readonly string[]
}

const controlMessage = "Handlers are outside the first release."
const selectMessage = "select is outside the first release. Choose explicit Effect selection for the intended behavior."

/** The retired forms by their first token's position, and the parse-only empty blocks over them. */
export function retiredWords(t: typeof ts, tokens: readonly SourceToken[], text: string): { marks: Map<number, RetiredMark>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const marks = new Map<number, RetiredMark>()
  const parseOnly: Keyword[] = []
  const closeOf = (i: number): number => tokens[i]?.kind === K.OpenBraceToken && tokens[i].match > i ? tokens[i].match : -1
  const add = (i: number, close: number, code: number): void => {
    const at = tokens[i].start, end = tokens[close].end
    const names: string[] = []
    for (let j = i + 1; j < close; j++) {
      const prev = tokens[j - 1].kind
      if (tokens[j].kind === K.Identifier && prev !== K.DotToken && prev !== K.QuestionDotToken) names.push(tokens[j].text)
    }
    marks.set(at, { end, word: tokens[i].end - at, code, names })
    parseOnly.push({ at, with: "{" + text.slice(at + 1, end - 1).replace(/[^\r\n]/g, " ") + "}" })
  }
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1]
    if (next.lineBreak) continue
    if (token.kind === K.Identifier && token.text === "control" && startsDeclaration(t, tokens, i)) {
      let j = i + 1
      if (tokens[j].kind === K.ClassKeyword) j++
      if (tokens[j]?.kind !== K.Identifier) continue
      j++
      while (j < tokens.length && tokens[j].kind !== K.OpenBraceToken && tokens[j].kind !== K.SemicolonToken && !tokens[j].lineBreak) j++
      const close = closeOf(j)
      if (close > 0) { add(i, close, 3501); i = close }
      continue
    }
    if (token.kind === K.Identifier && token.text === "select" && next.kind === K.OpenBraceToken && startsDeclaration(t, tokens, i)) {
      const close = closeOf(i + 1)
      if (close > 0) { add(i, close, 4607); i = close }
      continue
    }
    if (token.kind === K.TryKeyword && next.kind === K.OpenBraceToken) {
      let close = closeOf(i + 1)
      if (close < 0 || tokens[close + 1]?.text !== "handle") continue
      while (tokens[close + 1]?.text === "handle") {
        let j = close + 2
        while (j < tokens.length && tokens[j].kind !== K.OpenBraceToken) j = tokens[j].kind === K.OpenParenToken && tokens[j].match > j ? tokens[j].match + 1 : j + 1
        const c = closeOf(j)
        if (c < 0) break
        close = c
      }
      add(i, close, 3501)
      i = close
    }
  }
  return { marks, parseOnly }
}

/** rejectRetiredControlSyntax: the form goes, with its diagnostic at its first token. */
export function retiredForms(p: Projector, node: ts.Node, _e: Env): boolean {
  if (!p.t.isBlock(node)) return false
  const at = p.tokenStart(node), mark = p.reading.retired.get(at)
  if (!mark || node.end !== mark.end) return false
  p.diagnostics.push({ start: at, length: mark.word, code: mark.code, message: mark.code === 4607 ? selectMessage : controlMessage })
  p.plan.replace(at, mark.end, "")
  return true
}

/** A dotted namespace's inner declaration carries the parser's synthesized export modifier, which the mapper
 * reports as a reparsed node (EK9001, empty, at the inner name). The walk goes on into the declaration. */
export function nestedNamespaceForms(p: Projector, node: ts.Node, _e: Env): boolean {
  const t = p.t
  if (t.isModuleDeclaration(node) && node.parent && t.isModuleDeclaration(node.parent)) {
    const at = p.tokenStart(node.name)
    p.unprojectedAt(at, at)
  }
  return false
}
