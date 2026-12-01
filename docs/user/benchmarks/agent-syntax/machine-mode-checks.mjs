// Pure checks behind verify-machine-mode.mjs. Each returns null when the check
// holds and a short reason when it does not, so the verifier records a failure
// for every check that did not positively pass.

import { isDeepStrictEqual } from "node:util"

/** A compile that must be rejected with EK3014 (a spelling the active `--syntax` mode forbids). */
export function rejectionFailure(run) {
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`
  if (run.status === 0) return "the compiler accepted source the syntax mode forbids"
  if (!output.includes("EK3014")) return `the compiler failed without EK3014 (exit ${run.status})`
  return null
}

/** Emitted files must be the same bytes: no whitespace or punctuation normalization. */
export function emitFailure(expected, actual) {
  if (expected === actual) return null
  let at = 0
  while (at < expected.length && at < actual.length && expected[at] === actual[at]) at++
  return `emit differs at byte ${at}: ${JSON.stringify(expected.slice(at, at + 40))} vs ${JSON.stringify(actual.slice(at, at + 40))}`
}

/** A run must exit 0 and print JSON equal to the task's expected output. */
export function runtimeFailure(run, expectedOutput) {
  if (run.status !== 0) return `run exited ${run.status}: ${String(run.stderr ?? "").slice(0, 300)}`
  let value
  try {
    value = JSON.parse(run.stdout)
  } catch {
    return `run printed no JSON: ${JSON.stringify(String(run.stdout).slice(0, 120))}`
  }
  if (!isDeepStrictEqual(value, expectedOutput)) {
    return `run printed ${JSON.stringify(value)}, expected ${JSON.stringify(expectedOutput)}`
  }
  return null
}

/**
 * True when the human source holds a form the machine mode forbids: `effect function`,
 * `effect function*`, `uninterruptible {` or `interruptible {`. The forms are read from the
 * tokens of the human source alone, so text inside a string, template or comment never
 * counts and the result does not depend on what the converter printed.
 */
export function hasHumanOnlyForm(ts, human) {
  const file = ts.createSourceFile("main.ts", human, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS)
  const tokens = []
  const visit = (node) => {
    const children = node.getChildren(file)
    if (children.length === 0) {
      if (node.getWidth(file) > 0) tokens.push(node)
      return
    }
    children.forEach(visit)
  }
  visit(file)
  tokens.sort((a, b) => a.getStart(file) - b.getStart(file))
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (tokens[i].kind !== ts.SyntaxKind.Identifier) continue
    const word = tokens[i].getText(file)
    const next = tokens[i + 1].kind
    if (word === "effect" && next === ts.SyntaxKind.FunctionKeyword) return true
    if ((word === "uninterruptible" || word === "interruptible") && next === ts.SyntaxKind.OpenBraceToken) return true
  }
  return false
}

/** The exact text of every token of a JavaScript file: only layout between tokens is dropped. */
export function jsTokens(ts, text) {
  const file = ts.createSourceFile("main.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS)
  const tokens = []
  const visit = (node) => {
    const children = node.getChildren(file)
    if (children.length === 0) {
      if (node.kind !== ts.SyntaxKind.EndOfFileToken) tokens.push(node.getText(file))
      return
    }
    children.forEach(visit)
  }
  visit(file)
  return tokens
}

/** Two JavaScript files must hold the same tokens, literal text included. */
export function tokenFailure(ts, expected, actual) {
  const a = jsTokens(ts, expected)
  const b = jsTokens(ts, actual)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) return `token ${i} differs: ${JSON.stringify(a[i])} vs ${JSON.stringify(b[i])}`
  }
  return null
}

/** Drops a trailing comma: a `,` token directly before a closing bracket. */
function withoutTrailingCommas(tokens) {
  return tokens.filter((token, i) => !(token === "," && [")", "]", "}"].includes(tokens[i + 1])))
}

/**
 * VIP-82 guarantee 3 for JavaScript: the two files hold the same tokens, literal text
 * included, once layout between tokens and trailing commas are set aside. The TypeScript
 * printer copies both from the source layout, which machine mode changes.
 */
export function equivalentJsFailure(ts, expected, actual) {
  const a = withoutTrailingCommas(jsTokens(ts, expected))
  const b = withoutTrailingCommas(jsTokens(ts, actual))
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) return `token ${i} differs: ${JSON.stringify(a[i])} vs ${JSON.stringify(b[i])}`
  }
  return null
}
