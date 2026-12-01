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

/** True when the machine source holds a spelling that differs from the human one. */
export function hasMachineForm(human, machine) {
  return machine !== human && /\b(?:ef|unint|intr)\b/.test(machine)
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
