// Loaders (design 5.6): requests, diagnostics moved to the language file, and lowerAsync, which never rejects
// (LK0109 for a failing or missing loader, LK0111 for a file input under noFiles).
import assert from "node:assert/strict"
import { test } from "node:test"
import { parse } from "vibelang-lang"
import { loaderRequests, lowerAsync, mapLoaderDiagnostics } from "../src/index.mjs"
import { at, eth, hooks } from "./fixtures/support.mjs"

const source = "contract C solidity {\n  uint n;\n}\ncontract V vyper {\n  n: uint256\n}\nabi A {\n  function f() view returns (uint256)\n}\ncontract F from \"../sol/F.sol\"\n"

test("loaderRequests lists inline bodies and from-file headers in source order, with the loader the language picks", () => {
  const program = parse(eth, source, { file: "src/x.eth" })
  assert.deepEqual(loaderRequests(eth, program).map((r) => [r.declaration, r.field, r.loader, r.line, r.text, r.path, r.header]), [
    ["C", "artifact", "solidity", 1, "\n  uint n;\n", undefined, { language: "solidity" }],
    ["V", "artifact", "vyper", 4, "\n  n: uint256\n", undefined, { language: "vyper" }],
    ["A", "artifact", "abi", 7, "\n  function f() view returns (uint256)\n", undefined, {}],
    ["F", "source", "solidity", 10, "", "sol/F.sol", {}],
  ])
  assert.deepEqual(loaderRequests(eth, program, { file: "x.eth" })[3].path, "../sol/F.sol")
  assert.deepEqual(loaderRequests(eth, program, { root: "/repo/lang" })[3].path, "/repo/lang/sol/F.sol", "with root the path is absolute")
  assert.deepEqual(loaderRequests(eth, program, { file: "/elsewhere/src/x.eth", root: "/repo/lang" })[3].path, "/elsewhere/sol/F.sol", "an absolute file keeps its own directory")
})

test("mapLoaderDiagnostics: line offset, the wrapper width on the first line, offsets, the declaration as fallback, warnings kept", () => {
  const src = "// one\ncontract Broken solidity { uint256 n;\n  uint256 m\n}\n"
  const program = parse(eth, src, { file: "b.eth" }), [input] = loaderRequests(eth, program)
  const wrapper = "pragma solidity ^0.8.20; contract Broken {"
  const output = { value: null, prefixLength: wrapper.length, diagnostics: [
    { line: 1, column: wrapper.length + 2, category: "error", code: "SOL", text: "first line" },
    { line: 2, column: 12, category: "error", code: "SOL", text: "second line" },
    { offset: 3, category: "warning", code: "SOL", text: "by offset" },
    { category: "warning", code: "SOL", text: "no position" },
  ] }
  assert.deepEqual(mapLoaderDiagnostics(input, output, program).map((d) => [d.line, d.column, d.category, d.origin, d.loader, d.file, d.exact]), [
    [2, 28, "error", "loader", "solidity", "b.eth", undefined],
    [3, 12, "error", "loader", "solidity", "b.eth", undefined],
    [2, 30, "warning", "loader", "solidity", "b.eth", undefined],
    [2, 10, "warning", "loader", "solidity", "b.eth", false],
  ])
})

test("a loader error blanks its declaration; a warning does not stop lowering", async () => {
  const src = "contract C solidity {\n  uint n;\n}\n"
  const failed = await lowerAsync(eth, src, { hooks, services: { loaders: { solidity: () => ({ value: null, diagnostics: [{ line: 2, column: 3, category: "error", code: "SOL", text: "bad" }] }) } } })
  assert.deepEqual(failed.diagnostics.map(at), ["SOL 2:3"])
  assert.equal(failed.code.slice(failed.preludeLength), "\n\n\n")
  const warned = await lowerAsync(eth, src, { hooks, services: { loaders: { solidity: () => ({ value: { abi: [] }, diagnostics: [{ line: 2, column: 3, category: "warning", code: "SOL", text: "meh" }] }) } } })
  assert.deepEqual(warned.diagnostics.map((d) => [d.code, d.category]), [["SOL", "warning"]])
  assert.match(warned.code, /__eth\.contract\(\{ name: "C", language: "solidity", abi: \[\] as const \}\)/)
})

test("lowerAsync never rejects: a throwing, rejecting or missing loader is LK0109 at the declaration", async () => {
  const src = "contract C solidity {\n  uint n;\n}\n"
  for (const loaders of [{ solidity: () => { throw new Error("solc crashed") } }, { solidity: () => Promise.reject(new Error("solc crashed")) }, {}]) {
    const l = await lowerAsync(eth, src, { hooks, services: { loaders } })
    assert.deepEqual(l.diagnostics.map(at), ["LK0109 1:10"])
    assert.match(l.diagnostics[0].text, loaders.solidity ? /solc crashed/ : /has no implementation/)
    assert.equal(l.code.slice(l.preludeLength), "\n\n\n")
  }
  const broken = await lowerAsync(eth, src, { services: { get loaders() { throw new Error("no services") } } })
  assert.ok(broken.diagnostics.some((d) => d.code === "LK0109" && /no services/.test(d.text)), JSON.stringify(broken.diagnostics))
})

test("noFiles: a from-file input is LK0111 and its loader is never called", async () => {
  let called = 0
  const l = await lowerAsync(eth, "contract F from \"./F.sol\"\nconst x = 1\n", { noFiles: true, hooks, services: { loaders: { solidity: () => (called++, { value: { abi: [] } }) } } })
  assert.equal(called, 0)
  assert.deepEqual(l.diagnostics.map(at), ["LK0111 1:10"])
  // The message quotes the header as written, never the resolved path (an untrusted caller is not shown the server's
  // directories, and a repair loop finds the text it has to replace).
  assert.match(l.diagnostics[0].text, /^`from "\.\/F\.sol"` is not available here/)
  const rooted = await lowerAsync(eth, "contract F from \"./F.sol\"\n", { noFiles: true, hooks, file: "src/x.eth", root: "/srv/secret" })
  assert.deepEqual(rooted.diagnostics.map((d) => d.text), [l.diagnostics[0].text])
  assert.equal(l.code.slice(l.preludeLength), "\nconst x = 1\n")
  const allowed = await lowerAsync(eth, "contract F from \"./F.sol\"\n", { hooks, services: { loaders: { solidity: (input) => (called++, { value: { abi: [], path: input.path } }) } } })
  assert.equal(called, 1)
  assert.match(allowed.code, /__eth\.contract\(\{ name: "F", language: "solidity", abi: \[\] as const, path: "F\.sol" \}\)/)
})

test("results already loaded (a prepare step) are used as they are and not run again", async () => {
  const l = await lowerAsync(eth, "contract C solidity {\n}\n", { loaded: { "C.artifact": { value: { abi: ["cached"] } } }, services: { loaders: { solidity: () => { throw new Error("must not run") } } } })
  assert.deepEqual(l.diagnostics, [])
  assert.match(l.code, /abi: \["cached"\] as const/)
})
