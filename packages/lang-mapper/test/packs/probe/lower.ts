import type { LowerContext } from "vibelang-lang-mapper"

/** `twice NAME = EXPR` at a statement start, through the end of its line. */
export function lower(ctx: LowerContext): void {
  const starts = ctx.keywords.get("twice") ?? []
  if (!starts.length) return
  const { source } = ctx
  for (const start of starts) {
    const eq = source.indexOf("=", start)
    const lineEnd = source.indexOf("\n", start) < 0 ? source.length : source.indexOf("\n", start)
    if (eq < 0 || eq > lineEnd) {
      ctx.report({ start, length: 5, code: 9003, rule: "TwiceNoisy", message: "`twice` needs `= value`." })
      continue
    }
    let valueStart = eq + 1
    while (source[valueStart] === " ") valueStart++
    ctx.edit.replace(start, start + 5, "const", { navigation: false, completion: false })
    ctx.edit.insert(valueStart, "[")
    ctx.edit.insert(lineEnd, [", ", { from: valueStart, to: lineEnd, features: { navigation: false } }, "] as const"])
    const helper = ctx.scope.fresh("__probe")
    ctx.edit.insert(lineEnd, `; let ${helper}: number = "verify:false hides this TS2322"`, { verify: false })
  }
  if (ctx.options.prelude) ctx.prelude.use("./probe-runtime.js", "probeTag")
  ctx.supplemental("view.ts", ["// view of ", { from: starts[0], to: starts[0] + 5 }, "\n"])
}
