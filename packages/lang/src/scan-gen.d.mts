// Types of vibelang-lang/scan-gen: the tagged program generator shared by the scanner fuzz test and the quality suite.
export interface ScanPiece { readonly text: string; readonly kind: "code" | "string" | "comment" | "template" | "regex" }
export type ScanAtom = "string" | "regex" | "line" | "block" | "template"
export interface ScanGenerator {
  /** One atom (a string, regex, line or block comment, or template literal with holes) as classified pieces. */
  atom(kind: ScanAtom): ScanPiece[]
  /** One host statement ending in a newline. */
  statement(): ScanPiece[]
  /** `count` statements (default 1 to 8, chosen). */
  program(count?: number): { text: string; pieces: ScanPiece[] }
}
/** `choose(n)` returns an integer in [0, n). `header` is added to string, comment and template text. */
export function scanGenerator(choose: (n: number) => number, options?: { readonly header?: string }): ScanGenerator
