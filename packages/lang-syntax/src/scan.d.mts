// Types of vibelang-lang/scan, the one masking scanner of the kit (design 6.1).
export type DialectName = "vibe" | "c" | "python"
/** When a string, comment, template or regex literal starts at `index`, the index just past it; otherwise -1 (the character is code). Total: never throws, never returns past text.length. */
export function skipNonCode(text: string, index: number, dialect?: DialectName): number
/** Index of the bracket that closes the one at `open` (`(`, `[` or `{`), counting code characters only; -1 when unclosed. */
export function matchClose(text: string, open: number, dialect?: DialectName): number
/** Bracket depth at the end of `text` (negative when it closes more than it opens). */
export function openDepth(text: string, dialect?: DialectName): number
/** Every maximal run of the text with its class, in order, covering the text exactly once. A template's `${ }` hole is a "code" run inside it. */
export interface Run { readonly start: number; readonly end: number; readonly kind: "code" | "string" | "template" | "comment" | "regex" }
export function runs(text: string, dialect?: DialectName): readonly Run[]
/** Start of a block comment at or after `from` that never closes, so it hides the rest of `text`; -1 when there is none. */
export function unclosedComment(text: string, from?: number, dialect?: DialectName): number
/** First index >= from, at depth 0 in code, where `find` holds; -1 otherwise. */
export function findTopLevel(text: string, from: number, find: (text: string, index: number) => boolean): number
export function splitTopLevel(text: string, separator: string, dialect?: DialectName): readonly string[]
/** [code, trailing `//` comment] of one line, the comment found by the scanner (a `//` inside a string is not one). */
export function splitTrailingComment(line: string): readonly [code: string, comment: string]
/**
 * The parameters of a `code:params` island (with or without its parentheses), read from code only: `<` and commas
 * inside strings, templates and comments do not count, a comparison default (`a<b`) is not a type argument list, and a
 * destructured parameter is named by its pattern. `type` is "unknown" when none is written; `optional` is `?` or a
 * default. The one reader shared by the lowering (vibelang-lang-code) and the declared graph (vibelang-lang-ontology).
 */
export function parameters(source: string): ReadonlyArray<{ readonly name: string; readonly type: string; readonly optional: boolean }>
export function lineAt(text: string, index: number): number
export function countNewlines(text: string): number
/** A double-quoted string literal of `text`; equal to JSON.stringify(text) for every string, so `\n`, `\r`, `\t`, other control characters, `"` and `\` are all escaped. */
export function quote(text: string): string
