// The proofs pack's lower hook (VIP-43, vibelangmapper/proofs.go). In the main virtual it erases every theorem,
// spec function and proof block (line breaks kept, `;` first where the next statement would continue the one before,
// `{}` where a proof block stands alone in a statement slot). In the `supplemental` virtual it writes them as
// TypeScript for the checker: `theorem T(…)` is `function T(…): void {…}; void T;`, `spec` and `proof` go, proof
// statements call hygienic ambient helpers, exports go, and everything outside proof syntax maps nothing and has
// its diagnostics ignored.
import type { LowerContext, SpanFeatures } from "vibelang-lang-mapper"
import { findWords, scan, type Form, type Scan } from "./scan.ts"
import { blankText, erasedText, supplementalBlanks, type Blank } from "./exports.ts"

/** Text that maps nothing and has its TypeScript diagnostics ignored. */
const IGNORED: SpanFeatures = { verify: false, navigation: false, completion: false, semantic: false }


const LIST_HOMES = new Set(["SourceFile", "Block", "ModuleBlock", "CaseClause", "DefaultClause"])

function erase(ctx: LowerContext, forms: readonly Form[]): void {
  for (const form of forms) {
    if (!form.outer || form.start >= form.end) continue
    const parent = form.node.parent && ctx.ts.SyntaxKind[form.node.parent.kind]
    if (form.kind === "proof" && !LIST_HOMES.has(parent)) {
      const text = blankText(ctx.source.slice(form.start, form.end))
      ctx.edit.replace(form.start, form.end, text.length >= 2 ? "{" + text.slice(1, -1) + "}" : text)
    } else ctx.edit.replace(form.start, form.end, erasedText(ctx, form.start, form.end))
  }
}

/** The five ambient helpers, declared with the Appendix F signatures and referenced so noUnusedLocals stays quiet. */
function header(h: Readonly<Record<string, string>>): string {
  return `declare function ${h.assume}(condition: boolean): void;\n` +
    `declare function ${h.assert}(condition: boolean): void;\n` +
    `declare function ${h.ensures}<R>(postcondition: (r: R) => boolean): void;\n` +
    `declare function ${h.invariant}(condition: boolean): void;\n` +
    `declare function ${h.decreases}(measure: number | bigint): void;\n` +
    `void [${h.assume}, ${h.assert}, ${h.ensures}, ${h.invariant}, ${h.decreases}];\n`
}

interface Edit { start: number; end: number; text: string; mapped: boolean }

/** The supplemental edits inside proof syntax: words become TypeScript, proof calls name the helpers. */
function proofEdits(ctx: LowerContext, s: Scan, helpers: Readonly<Record<string, string>>): Edit[] {
  const t = ctx.ts, edits: Edit[] = []
  for (const form of s.forms) {
    if (form.kind === "proof") { edits.push({ start: form.word.at, end: form.word.end, text: "", mapped: false }); continue }
    if (form.kind === "spec") {
      for (const [from, to] of form.word.blanks) edits.push({ start: from, end: to, text: blankText(ctx.source.slice(from, to)), mapped: false })
      continue
    }
    const fn = form.node as import("typescript").FunctionDeclaration
    edits.push({ start: form.word.at, end: form.word.end, text: "function", mapped: true })
    const async = t.getModifiers(fn)?.some(m => m.kind === t.SyntaxKind.AsyncKeyword)
    if (!fn.type && fn.body && !async) { const at = s.start(fn.body); edits.push({ start: at, end: at, text: ": void ", mapped: false }) }
    if (fn.name && fn.body) edits.push({ start: form.end, end: form.end, text: `; void ${fn.name.text};`, mapped: false })
  }
  for (const call of s.calls) {
    const helper = helpers[call.name]
    edits.push({ start: call.start, end: call.end, text: call.ensures ? `${helper}<${call.ensures}>` : helper, mapped: true })
  }
  return edits
}

/** The mapped core of a proof region: its first to last mapped output (filterProofSegments' bounds). */
function core(start: number, end: number, unmapped: readonly Edit[]): [number, number] {
  let from = start, to = end
  for (let moved = true; moved;) {
    moved = false
    for (const e of unmapped) {
      if (e.start === from && e.end > e.start && e.end <= to) { from = e.end; moved = true }
      if (e.end === to && e.end > e.start && e.start >= from) { to = e.start; moved = true }
    }
  }
  return [from, to]
}

function supplemental(ctx: LowerContext, s: Scan): void {
  const helpers = Object.fromEntries(["assume", "assert", "ensures", "invariant", "decreases"].map(n => [n, ctx.scope.fresh("$" + n)]))
  const blanks: Blank[] = supplementalBlanks(ctx, s)
  const edits = [...proofEdits(ctx, s, helpers), ...blanks.map(b => ({ ...b, mapped: false }))]
  const regions = s.forms.filter(f => f.outer && f.start < f.end).map(f => core(f.start, f.end, edits.filter(e => !e.mapped)))
    .filter(([a, b]) => a < b).sort((a, b) => a[0] - b[0])
  const inside = (e: Edit): boolean => regions.some(([a, b]) => a <= e.start && e.end <= b && !(e.start === e.end && (e.start === a || e.start === b)))
  const gapText = (from: number, to: number): string => {
    let out = "", cursor = from
    for (const e of edits.filter(e => !inside(e) && from <= e.start && e.end <= to).sort((a, b) => a.start - b.start || a.end - b.end)) {
      if (e.start < cursor) continue
      out += ctx.source.slice(cursor, e.start) + e.text
      cursor = e.end
    }
    return out + ctx.source.slice(cursor, to)
  }
  let cursor = 0
  regions.forEach(([a, b], i) => {
    const text = (i === 0 ? header(helpers) : "") + gapText(cursor, a)
    if (a > cursor || text) ctx.edit.replace(cursor, a, text, IGNORED)
    cursor = b
  })
  ctx.edit.replace(cursor, ctx.source.length, gapText(cursor, ctx.source.length) + "\nexport {};\n", IGNORED)
  for (const e of edits) if (inside(e)) ctx.edit.replace(e.start, e.end, e.text, e.mapped ? {} : undefined)
}

export function lower(ctx: LowerContext): void {
  const words = findWords(ctx.ts, ctx.tokens)
  if (!words.length) return
  const s = scan(ctx, words)
  if (!s.forms.some(f => f.outer)) return
  if (ctx.file.supplemental) supplemental(ctx, s)
  else erase(ctx, s.forms)
}
