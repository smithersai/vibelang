// Source-text helpers shared by the schema pack's modules.
import type { Span } from "./ir.ts"

/** The offset of the first token at or after pos: skips whitespace and comments (scanner.SkipTrivia). */
export function skipTrivia(text: string, pos: number): number {
  for (let i = pos; i < text.length;) {
    const c = text.charCodeAt(i)
    if (c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 || c === 0xa0 || c === 0xfeff || c === 0x2028 || c === 0x2029) { i++; continue }
    if (c === 47 && text[i + 1] === "/") { const n = text.indexOf("\n", i); i = n < 0 ? text.length : n; continue }
    if (c === 47 && text[i + 1] === "*") { const n = text.indexOf("*/", i + 2); i = n < 0 ? text.length : n + 2; continue }
    return i
  }
  return text.length
}

/**
 * vibelangCalleeAnchor: where a synthesized `Schema.<name>` stands for the source at anchor: the blanks before its
 * first token on the token's line, else all the trivia before it, else the anchor itself.
 */
export function calleeAnchor(text: string, anchor: Span): Span {
  const start = skipTrivia(text, anchor.pos)
  if (start > anchor.end) return anchor
  let blanks = start
  while (blanks > anchor.pos && (text[blanks - 1] === " " || text[blanks - 1] === "\t")) blanks--
  if (blanks === start) blanks = anchor.pos
  if (blanks >= start) return anchor
  return { pos: blanks, end: start }
}

/** Spaces for every character of text except line breaks, so offsets and lines stay. */
export const blank = (text: string): string => text.replace(/[^\n\r]/g, " ")
