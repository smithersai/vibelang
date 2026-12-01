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

/**
 * The parsed structure of a JavaScript file: every node as its kind and its children, every
 * token as its kind and exact text. Layout between tokens is not in it. A trailing comma, the
 * `,` that closes a list after its last element, is left out; the comma after an elision is
 * not trailing in that sense, because `[,]` holds one element and `[]` holds none.
 */
export function jsStructure(ts, text) {
  const file = ts.createSourceFile("main.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS)
  const build = (node) => {
    const kind = ts.SyntaxKind[node.kind]
    let children = node.getChildren(file)
    if (children.length === 0) return { kind, text: node.getText(file), children: [] }
    if (node.kind === ts.SyntaxKind.SyntaxList && children.at(-1).kind === ts.SyntaxKind.CommaToken) {
      children = children.slice(0, -1)
    }
    return { kind, text: null, children: children.map(build) }
  }
  return build(file)
}

function structureFailure(a, b, path) {
  if (a === undefined || b === undefined) {
    const present = a ?? b
    return `structure differs at ${path}: ${a === undefined ? "missing" : "extra"} ${present.kind}${present.text === null ? "" : ` ${JSON.stringify(present.text)}`}`
  }
  if (a.kind !== b.kind) return `structure differs at ${path}: ${a.kind} vs ${b.kind}`
  if (a.text !== b.text) return `token differs at ${path}: ${JSON.stringify(a.text)} vs ${JSON.stringify(b.text)}`
  for (let i = 0; i < Math.max(a.children.length, b.children.length); i++) {
    const failure = structureFailure(a.children[i], b.children[i], `${path}/${a.kind}[${i}]`)
    if (failure !== null) return failure
  }
  return null
}

/**
 * VIP-82 guarantee 3 for JavaScript: the two files parse to the same structure with the same
 * tokens, literal text included. Only layout that does not change the parse and trailing
 * commas are set aside; the TypeScript printer copies both from the source layout, which
 * machine mode changes. A line break that ends a statement (`return` then a newline) changes
 * the parse, so it is a difference even though the tokens are the same.
 */
export function equivalentJsFailure(ts, expected, actual) {
  return structureFailure(jsStructure(ts, expected), jsStructure(ts, actual), "")
}
