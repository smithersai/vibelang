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

/** The `$try(x)` or `$run(x)` whose operand holds node, with that operand. */
function triedOperand(t: typeof ts, node: ts.Node | undefined): ts.Expression | undefined {
  for (let n = node; n && !t.isSourceFile(n); n = n.parent) {
    const p = n.parent
    if (p && t.isCallExpression(p) && p.arguments.length === 1 && p.arguments[0] === n && (isHelper(t, p.expression, "$try") ||
      isHelper(t, p.expression, "$run") && !(t.isCallExpression(n) && isHelper(t, n.expression, "$try")))) return n as ts.Expression
    if (t.isStatement(n) || t.isFunctionLike(n)) return undefined
  }
  return undefined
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
      if (!jump || !fn || !isGenerator(t, fn) || bodyGenerator(t, fn)) continue
      f.replacements.set(d.index, { start: d.start, length: d.length, code: 202, messageText: format(EK0202, f.text(jump).replace(/;$/, "")) })
    } else if (OPERAND.has(d.code)) {
      const operand = triedOperand(t, node)
      if (!operand) continue
      const type = await f.typeOf(skipParens(t, operand))
      if (!type || /^Effect</.test(type)) continue
      const text = short(f.text(operand), "the operand")
      const span = f.span(operand)
      f.replacements.set(d.index, { start: span.start, length: span.end - span.start, code: 502, messageText: format(EK0502, text, "not an Effect: " + type) +
        (/^Promise</.test(type) ? ` Wrap the promise: try Effect.tryPromise(() => ${f.text(operand)}).` : "") })
    }
  }
}
