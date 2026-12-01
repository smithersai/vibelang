// EK0701 (#690): an arm with no separator at all reports at the empty range
// after the arm, and the program still emits JavaScript that parses. The
// error's statement used to print as `();`, which no engine loads.
import assert from "node:assert/strict"
import { project, baseOptions } from "../_tooling-witness.mjs"

const source = `export function newline(x: "a" | "b"): number {
  return match (x) {
    when "a": 1
    when "b": 2;
  }
}
export function last(x: "a"): number {
  return match (x) { when "a": 1 }
}
export function comma(x: "a" | "b"): number {
  return match (x) { when "a": 1, when "b": 2; }
}
`
project(({ put, read, invoke, run }) => {
  put("tsconfig.json", { compilerOptions: baseOptions(), include: ["main.vibe"] })
  put("main.vibe", source)
  const built = invoke("-p", ".", "--pretty", "false")
  const reported = built.text.split("\n").filter(line => /error EK0701/.test(line)).map(line => line.replace(/:.*$/, ""))
  assert.deepEqual(reported, ["main.vibe(3,16)", "main.vibe(8,33)", "main.vibe(11,33)"], built.text)
  assert.equal(built.text.split("\n").filter(line => /error/.test(line)).length, 3, built.text)
  console.log("EK0701 at the end of each arm that has no ;, and at the comma")
  const emitted = read("out/main.js")
  assert.ok(!/^\s*\(\);/m.test(emitted), emitted)
  const checked = run(process.execPath, ["--check", "out/main.js"])
  assert.equal(checked.status, 0, checked.text + emitted)
  console.log("the emitted JavaScript parses")
})
