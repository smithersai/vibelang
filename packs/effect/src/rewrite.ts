// Host diagnostics the lowering's helpers draw, replaced by the VibeLang diagnostic the Go checker reported for the
// source form: `await` in effect code (TS1308, TS2311, TS2524 … -> EK0102), a jump out of an effect block (TS1107 …
// -> EK0202), and `try` on something that is not an Effect (TS2345/TS2769 inside `$try(x)` -> EK0502).
import type ts from "typescript"
import { bodyGenerator, File, format, inEffectCode, inEffectParameter, isGenerator, isHelper, nearestFunction, short, skipParens } from "./code.ts"

const EK0102 = "Await, for await or await using in effect code. Use the matching effect or async function form; move legacy JavaScript to a .ts file."
const EK0202 = "{0} cannot leave an effect block: the block builds its own Effect, which runs later, so a loop or switch outside it is not in reach. Move the loop into the block, or return a value from the block and jump outside it."
const EK0502 = "try runs an Effect, but {0} is {1}."

const AWAIT = new Set([1103, 1308, 1375, 1378, 1431, 1432, 2311, 2523, 2524, 2852])
const JUMP = new Set([1104, 1105, 1107, 1116])
const OPERAND = new Set([2322, 2345, 2769])

function awaitAt(t: typeof ts, node: ts.Node | undefined): ts.Node | undefined {
  for (let n = node; n && !t.isSourceFile(n); n = n.parent) {
    if (t.isAwaitExpression(n) || t.isIdentifier(n) && n.text === "await" || t.isForOfStatement(n) && n.awaitModifier) return n
    if (t.isStatement(n)) return undefined
  }
  return undefined
}

/**
 * The operand of the `$try(x)` or `$run(x)` a host diagnostic is about: one at the operand's start, or at the helper
 * call itself ("No overload matches this call" on `$run`). A diagnostic inside the operand is the operand's own.
 */
function triedOperand(t: typeof ts, node: ts.Node | undefined, at: number, file: ts.SourceFile): ts.Expression | undefined {
  // The host reports `yield* $run(…)` at the yield.
  if (node && t.isYieldExpression(node) && node.expression) node = skipParens(t, node.expression)
  for (let n = node; n && !t.isSourceFile(n); n = n.parent) {
    if (!t.isCallExpression(n) || n.arguments.length !== 1) continue
    const run = isHelper(t, n.expression, "$run"), tried = isHelper(t, n.expression, "$try")
    if (!run && !tried) continue
    let operand = n.arguments[0]
    if (run && t.isCallExpression(operand) && isHelper(t, operand.expression, "$try") && operand.arguments.length === 1) operand = operand.arguments[0]
    const start = skipParens(t, operand).getStart(file)
    return at < operand.getStart(file) || at === start ? operand : undefined
  }
  return undefined
}

/** The operand's type: asked of the host, else read from the host's message, else a literal's own. */
async function operandType(f: File, operand: ts.Expression, message: string): Promise<string | undefined> {
  const t = f.t, e = skipParens(f.t, operand)
  const asked = await f.expressionType(e)
  if (asked && asked !== "never" && asked !== "any") return asked
  const said = /Argument of type '(.+?)' is not assignable to parameter of type '[^']*Effect/.exec(message)?.[1]
  if (said) return said
  return t.isNumericLiteral(e) ? "number" : t.isStringLiteral(e) || t.isNoSubstitutionTemplateLiteral(e) ? "string" : undefined
}

export async function rewrite(f: File): Promise<void> {
  const t = f.t
  const seen = new Set<string>()
  for (const d of f.ctx.diagnostics) {
    if (d.virtualStart === undefined) continue
    const node = f.nodeAt(d.virtualStart, d.virtualStart + (d.virtualLength ?? 0))
    if (AWAIT.has(d.code)) {
      const at = awaitAt(t, node)
      if (!at || !(inEffectCode(t, at) || inEffectParameter(t, at))) continue
      const key = `0102:${d.start}`
      f.replacements.set(d.index, seen.has(key) ? null : { start: d.start, length: Math.min(d.length, 5) || 5, code: 102, messageText: EK0102 })
      seen.add(key)
    } else if (JUMP.has(d.code)) {
      let jump = node
      while (jump && !t.isBreakOrContinueStatement(jump)) jump = jump.parent
      const fn = jump && nearestFunction(t, jump)
      // Only an effect block: not an effect function's body, nor a `do` expression's immediately run `$run($gen(…))`.
      const run = fn && isGenerator(t, fn) && fn.parent.parent && t.isCallExpression(fn.parent.parent) && isHelper(t, fn.parent.parent.expression, "$run")
      if (!jump || !fn || !isGenerator(t, fn) || bodyGenerator(t, fn) || run) continue
      f.replacements.set(d.index, { start: d.start, length: d.length, code: 202, messageText: format(EK0202, f.text(jump).replace(/;$/, "")) })
    } else if (OPERAND.has(d.code)) {
      const operand = triedOperand(t, node, d.virtualStart, f.ast)
      if (!operand) continue
      const type = await operandType(f, operand, d.messageText)
      // The host rejected the operand where `$run`/`$try` takes it; a type that prints as an Effect says nothing more.
      const text = short(f.text(operand), "the operand")
      const span = f.span(operand)
      f.replacements.set(d.index, { start: span.start, length: span.end - span.start, code: 502, messageText: format(EK0502, text, type && !/^(Effect\.)?Effect</.test(type) ? "not an Effect: " + type : "not an Effect") +
        (type && /^Promise</.test(type) ? ` Wrap the promise: try Effect.tryPromise(() => ${f.text(operand)}).` : "") })
    }
  }
}
