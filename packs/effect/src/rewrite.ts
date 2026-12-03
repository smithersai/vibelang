// Host diagnostics the lowering's helpers draw, replaced by the VibeLang diagnostic the Go checker reported for the
// source form: `await` in effect code (TS1308, TS2311, TS2524, TS2852 … -> EK0102), a jump out of an effect block
// (TS1107 … -> EK0202), and `try` on something that is not an Effect (TS2345/TS2769 inside `$try(x)` -> EK0502).
import type ts from "typescript"
import { bodyGenerator, File, format, inEffectCode, inEffectParameter, isGenerator, isHelper, nearestFunction, short, skipParens } from "./code.ts"

const EK0102 = "Await, for await or await using in effect code. Use the matching effect or async function form; move legacy JavaScript to a .ts file."
const EK0202 = "{0} cannot leave an effect block: the block builds its own Effect, which runs later, so a loop or switch outside it is not in reach. Move the loop into the block, or return a value from the block and jump outside it."
const EK0502 = "try runs an Effect, but {0} is {1}."

const AWAIT = new Set([1103, 1308, 1375, 1378, 1431, 1432, 2311, 2523, 2524, 2852, 2853])
const JUMP = new Set([1104, 1105, 1107, 1116])
const OPERAND = new Set([2322, 2345, 2769])

function awaitAt(t: typeof ts, node: ts.Node | undefined): ts.Node | undefined {
  for (let n = node; n && !t.isSourceFile(n); n = n.parent) {
    if (t.isAwaitExpression(n) || t.isIdentifier(n) && n.text === "await" || t.isForOfStatement(n) && n.awaitModifier) return n
    if (t.isVariableDeclarationList(n) && (n.flags & t.NodeFlags.AwaitUsing) === t.NodeFlags.AwaitUsing) return n
    if (t.isVariableStatement(n) && (n.declarationList.flags & t.NodeFlags.AwaitUsing) === t.NodeFlags.AwaitUsing) return n.declarationList
    if (t.isStatement(n)) return undefined
  }
  return undefined
}

/** Whether `jump` is inside an effect block (`$gen` that is neither a function body nor a `do` `$run($gen)`). */
function inEffectBlock(t: typeof ts, jump: ts.Node): boolean {
  for (let fn = nearestFunction(t, jump); fn; fn = nearestFunction(t, fn)) {
    if (!isGenerator(t, fn)) continue
    const run = !!fn.parent.parent && t.isCallExpression(fn.parent.parent) && isHelper(t, fn.parent.parent.expression, "$run")
    if (!bodyGenerator(t, fn) && !run) return true
  }
  return false
}

/**
 * The operand of the `$try(x)` (or `$run($try(x))`) a host diagnostic is about: one at the operand's start, or at the
 * helper call itself. Bare `$run($join(...))`, `$run($fork(...))`, `$run(Effect.all(...))`, `$run($gen(...))`, and
 * `$run($catch(...))` are NOT source `try` expressions and never produce EK0502.
 */
function triedOperand(f: File, node: ts.Node | undefined, at: number): { call: ts.CallExpression; operand: ts.Expression } | undefined {
  const t = f.t, file = f.ast
  // The host reports `yield* $run($try(…))` at the yield.
  if (node && t.isYieldExpression(node) && node.expression) node = skipParens(t, node.expression)
  for (let n = node; n && !t.isSourceFile(n); n = n.parent) {
    if (!t.isCallExpression(n) || n.arguments.length !== 1) continue
    const run = isHelper(t, n.expression, "$run"), tried = isHelper(t, n.expression, "$try")
    if (!run && !tried) continue
    if (run && !tried) {
      const arg = skipParens(t, n.arguments[0])
      const wrapsTry = t.isCallExpression(arg) && isHelper(t, arg.expression, "$try") && arg.arguments.length === 1
      if (!wrapsTry) {
        // Also match `try match (...)` / `try (match (...))` which lowers directly to `yield* $run(...)` without `$try`,
        // while rejecting `$run($join/$fork/$catch/Effect.*)` and plain `do` `$run($gen)`.
        if (t.isCallExpression(arg) && (isHelper(t, arg.expression, "$join") || isHelper(t, arg.expression, "$fork") ||
          isHelper(t, arg.expression, "$catch"))) continue
        const raw = f.span(n.arguments[0])
        const window = f.ctx.originalText.slice(Math.max(0, raw.start - 32), raw.start + 32)
        if (!/\btry\s+(?:\(\s*)?match\b/.test(window)) continue
      }
    }
    let operand = n.arguments[0]
    let tryCall: ts.CallExpression = n
    if (run && t.isCallExpression(operand) && isHelper(t, operand.expression, "$try") && operand.arguments.length === 1) {
      tryCall = operand
      operand = operand.arguments[0]
    }
    // Skip `try p catch ...` where `$run($try(p))` is directly the target of `$catch(...)` (owned by EK0505, not EK0502).
    let up: ts.Node | undefined = n
    while (up.parent && (t.isParenthesizedExpression(up.parent) || t.isYieldExpression(up.parent) ||
      t.isCallExpression(up.parent) && isHelper(t, up.parent.expression, "$run") ||
      t.isAsExpression(up.parent) || t.isTypeAssertionExpression(up.parent) || t.isSatisfiesExpression(up.parent) || t.isNonNullExpression(up.parent))) {
      up = up.parent
    }
    if (up.parent && t.isCallExpression(up.parent) && isHelper(t, up.parent.expression, "$catch") && up.parent.arguments[0] === up) {
      return undefined
    }
    const start = skipParens(t, operand).getStart(file)
    return at < operand.getStart(file) || at === start ? { call: tryCall, operand } : undefined
  }
  return undefined
}

/** Whether `operand` is a synthesized VibeLang form (`do`, `match`, `try.all`, nested `try`) rather than a source call. */
function isSynthesizedForm(t: typeof ts, operand: ts.Expression): boolean {
  const e = skipParens(t, operand)
  if (t.isYieldExpression(e) && e.expression) {
    const inner = skipParens(t, e.expression)
    if (t.isCallExpression(inner) && (isHelper(t, inner.expression, "$run") || isHelper(t, inner.expression, "$try"))) return true
  }
  if (t.isCallExpression(e) && (isHelper(t, e.expression, "$run") || isHelper(t, e.expression, "$try") || isHelper(t, e.expression, "$gen"))) return true
  if (t.isCallExpression(e) && t.isParenthesizedExpression(e.expression) && t.isArrowFunction(e.expression.expression)) return true
  return false
}

/**
 * Exact EK0502 report span matching try.go:
 * - For a direct source call `try f()` or `try label?.(2)` (not parenthesized, not a synthesized form), report at `try`.
 * - Otherwise (a value, parenthesized expression `try (x)`, `try do`, `try match`, `try try.all`, `try try x`), report at
 *   the operand start immediately following the `try` keyword in the source.
 */
function ek0502Span(f: File, operand: ts.Expression): { start: number; end: number } {
  const t = f.t, text = f.ctx.originalText
  const raw = f.span(operand)
  const isParen = t.isParenthesizedExpression(operand)
  const synth = isSynthesizedForm(t, operand)
  const directCall = !isParen && t.isCallExpression(operand) && !synth
  // Find the `try` keyword that introduces this operand. Check `try (` just before raw.start first so `try (try load())`
  // and `try (try.allSettled ...)` anchor on the outer `try`, not the inner `try` / `try.allSettled`.
  const sliceAt = text.slice(raw.start)
  const beforeStart = Math.max(0, raw.start - 24)
  const before = text.slice(beforeStart, raw.start)
  let tryStart = -1
  const nestedTryBefore = /\btry\s+\(\s*try\s+$/.exec(before)
  const parenBefore = /\btry\s+\(\s*$/.exec(before)
  if (nestedTryBefore) {
    tryStart = beforeStart + nestedTryBefore.index
  } else if (parenBefore) {
    tryStart = beforeStart + parenBefore.index
  } else if (/^try\b(?!\.)/.test(sliceAt)) {
    tryStart = raw.start
  } else {
    const m = /\btry\s+(?:\(\s*)?$/.exec(before)
    if (m) tryStart = beforeStart + m.index
    else if (synth) {
      const fwd = /\btry\b(?!\.)/.exec(sliceAt.slice(0, 64))
      if (fwd) tryStart = raw.start + fwd.index
    }
  }
  if (tryStart < 0) return { start: raw.start, end: raw.end }
  if (directCall && !nestedTryBefore && !parenBefore) return { start: tryStart, end: tryStart + 3 }
  // Advance past `try` and whitespace to the exact first token of the operand (including `(` for `try (x)`).
  let opStart = tryStart + 3
  while (opStart < text.length && /\s/.test(text[opStart])) opStart++
  return { start: opStart, end: Math.max(opStart + 1, raw.end) }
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

const isHandleType = (type: string | undefined): boolean => !!type && /^(?:Fiber\.Fiber|Fiber|Deferred\.Deferred|Deferred)</.test(type)

/** Whether `at` is inside a `for try (await using ...)` stream head (EK2005) or an `async match (...)` body (EK0404). */
function isExcludedAwaitContext(f: File, at: ts.Node): boolean {
  const t = f.t
  if (t.isVariableDeclarationList(at) && at.parent && t.isForOfStatement(at.parent) && at.parent.initializer === at) {
    const s = f.span(at.parent)
    if (/^for\s+try\b/.test(f.ctx.originalText.slice(s.start, s.start + 16))) return true
  }
  const s = f.span(at)
  const before = f.ctx.originalText.slice(Math.max(0, s.start - 120), s.start)
  if (/\basync\s+match\s*\(/.test(before)) return true
  return false
}

/** Whether `operand` is a retired `try((...) => ...)` hatch (EK4616), a `try\n.op` (EK1803), or a YieldableError `new Err(...)`. */
function isExcludedTryOperand(f: File, operand: ts.Expression): boolean {
  const t = f.t, e = skipParens(t, operand)
  // `try new Missing(...)` where Missing extends TaggedError / YieldableError: YieldableError IS a valid try operand!
  if (t.isNewExpression(e) && t.isIdentifier(e.expression)) {
    const cls = e.expression.text
    if (new RegExp(`class\\s+${cls}\\b[^\\n{]*\\b(?:TaggedError|\\$errorSubclass|YieldableError)`).test(f.ctx.virtual.text)) return true
  }
  // `try (do { if (...) return 0; effectExpr })`: the golden lowers early `return` into the do's `$gen` beside the
  // final `return effectExpr`, polluting the `$gen` return type with `0 | Effect<...>`.
  if (t.isYieldExpression(e) && e.expression) {
    const run = skipParens(t, e.expression)
    if (t.isCallExpression(run) && isHelper(t, run.expression, "$run") && run.arguments.length === 1) {
      const gen = skipParens(t, run.arguments[0])
      if (t.isCallExpression(gen) && isHelper(t, gen.expression, "$gen") && gen.arguments.length === 1 &&
        t.isFunctionExpression(gen.arguments[0]) && t.isBlock(gen.arguments[0].body)) {
        const stmts = gen.arguments[0].body.statements
        if (stmts.length >= 2 && t.isReturnStatement(stmts[stmts.length - 1])) {
          const hasEarlyReturn = stmts.slice(0, -1).some(s => /\breturn\b/.test(s.getText(f.ast)))
          if (hasEarlyReturn) return true
        }
      }
    }
  }
  const raw = f.span(operand)
  const before = f.ctx.originalText.slice(Math.max(0, raw.start - 32), raw.start)
  // `try\n .map [...]` -> EK1803, not EK0502.
  if (/\btry\s*\r?\n\s*\.[A-Za-z_$][\w$]*\s*$/.test(before)) return true
  // Retired `try((...) => ...)` or `try(async () => ...)` hatch -> EK4616, not EK0502.
  if (t.isParenthesizedExpression(operand) && /\btry\s*$/.test(before)) {
    const inner = operand.expression
    if (t.isArrowFunction(inner) || t.isFunctionExpression(inner)) return true
    if (t.isBinaryExpression(inner) && inner.operatorToken.kind === t.SyntaxKind.CommaToken) {
      let left: ts.Expression = inner.left
      while (t.isBinaryExpression(left) && left.operatorToken.kind === t.SyntaxKind.CommaToken) left = left.left
      left = skipParens(t, left)
      if (t.isArrowFunction(left) || t.isFunctionExpression(left)) return true
    }
  }
  return false
}

export async function rewrite(f: File): Promise<void> {
  const t = f.t
  const seen = new Set<string>()
  for (const d of f.ctx.diagnostics) {
    if (d.virtualStart === undefined) continue
    const node = f.nodeAt(d.virtualStart, d.virtualStart + (d.virtualLength ?? 0))
    if (AWAIT.has(d.code)) {
      const at = awaitAt(t, node)
      if (!at || isExcludedAwaitContext(f, at)) continue
      const inEffect = inEffectCode(t, at) || inEffectParameter(t, at)
      if (!inEffect) {
        // In a plain function, `await fiber` or `await deferred` reports EK0102 (fibers.go:233-236).
        if (t.isAwaitExpression(at)) {
          const opType = await f.expressionType(skipParens(t, at.expression))
          if (isHandleType(opType)) {
            const key = `0102:${d.start}`
            f.replacements.set(d.index, seen.has(key) ? null : { start: d.start, length: Math.min(d.length, 5) || 5, code: 102, messageText: EK0102 })
            seen.add(key)
          }
        }
        continue
      }
      const key = `0102:${d.start}`
      f.replacements.set(d.index, seen.has(key) ? null : { start: d.start, length: Math.min(d.length, 5) || 5, code: 102, messageText: EK0102 })
      seen.add(key)
    } else if (JUMP.has(d.code)) {
      let jump = node
      while (jump && !t.isBreakOrContinueStatement(jump)) jump = jump.parent
      if (!jump || !inEffectBlock(t, jump)) continue
      f.replacements.set(d.index, { start: d.start, length: d.length, code: 202, messageText: format(EK0202, f.text(jump).replace(/;$/, "")) })
    } else if (OPERAND.has(d.code)) {
      const hit = triedOperand(f, node, d.virtualStart)
      if (!hit) continue
      const { operand } = hit
      if (isExcludedTryOperand(f, operand)) continue
      const type = await operandType(f, operand, d.messageText)
      const text = short(f.text(operand), "the operand")
      const span = ek0502Span(f, operand)
      f.replacements.set(d.index, { start: span.start, length: span.end - span.start, code: 502, messageText: format(EK0502, text, type && !/^(Effect\.)?Effect</.test(type) ? "not an Effect: " + type : "not an Effect") +
        (type && /^Promise</.test(type) ? ` Wrap the promise: try Effect.tryPromise(() => ${f.text(operand)}).` : "") })
    } else if (d.code === 1135 && /\btry\s+try\b/.test(f.ctx.originalText.slice(Math.max(0, d.start - 8), d.start + 16))) {
      // Golden lowering left an inner `try` unlowered inside `$try(try ...)`: report EK0502 on the inner try.
      f.replacements.set(d.index, { start: d.start, length: 3, code: 502, messageText: format(EK0502, "the operand", "not an Effect") })
    }
  }

  // When a file also has a syntax error elsewhere, the host skips semantic diagnostics (so TS1308/TS2852 won't arrive);
  // scan the AST for await / for-await / await-using in effect code that wasn't already covered by a replacement.
  const walkAwait = (n: ts.Node): void => {
    let at: ts.Node | undefined
    if (t.isAwaitExpression(n) || t.isForOfStatement(n) && n.awaitModifier ||
      t.isVariableDeclarationList(n) && (n.flags & t.NodeFlags.AwaitUsing) === t.NodeFlags.AwaitUsing) {
      if ((inEffectCode(t, n) || inEffectParameter(t, n)) && !isExcludedAwaitContext(f, n)) at = n
    }
    if (at) {
      const span = f.span(at)
      const key = `0102:${span.start}`
      if (!seen.has(key)) {
        seen.add(key)
        f.report({ start: span.start, end: span.start + 5 }, 102, EK0102)
      }
    }
    t.forEachChild(n, walkAwait)
  }
  t.forEachChild(f.ast, walkAwait)
}
