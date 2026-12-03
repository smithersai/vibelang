// The contentMapper protocol over stdio, driven by packages/ts-mapper's protocol client (stock methods)
// and by a client that answers the reverse queryType request (checkFile).
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { client } from "../../ts-mapper/test/protocol-client.mjs"
import { encodeFrame, FrameDecoder } from "../../../typescript/vibelang/lsp-framing.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
const bin = join(here, "../bin/vibelang-lang-mapper.mjs")
const brandLang = join(here, "packs/vibe-prelude/vibe.lang")
const probeLang = join(here, "packs/probe/probe.lang")
let work, rpc

before(() => {
  work = mkdtempSync(join(tmpdir(), "lang-mapper-protocol-"))
  mkdirSync(join(work, "src"))
  writeFileSync(join(work, "package.json"), `{ "name": "app" }`)
  writeFileSync(join(work, "tsconfig.json"), "{}")
  rpc = client(process.execPath, [bin], work)
})
after(async () => { await rpc?.close(); rmSync(work, { recursive: true, force: true }) })

/** A client whose handler answers mapper-to-host requests (queryType). */
function hostClient(onRequest) {
  const child = spawn(process.execPath, [bin], { cwd: work, stdio: ["pipe", "pipe", "inherit"] })
  const decoder = new FrameDecoder({ maxBytes: 8 << 20 })
  const pending = new Map()
  let nextId = 0
  child.stdout.on("data", chunk => {
    for (const message of decoder.push(chunk)) {
      if (message.method) child.stdin.write(encodeFrame({ jsonrpc: "2.0", id: message.id, result: onRequest(message.method, message.params) }))
      else { pending.get(message.id)?.(message); pending.delete(message.id) }
    }
  })
  return {
    request: (method, params) => new Promise((resolve, reject) => {
      const id = ++nextId
      pending.set(id, m => m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result))
      child.stdin.write(encodeFrame({ jsonrpc: "2.0", id, method, params }))
    }),
    close: () => { child.stdin.end(); return new Promise(resolve => child.once("close", resolve)) },
  }
}

test("initialize prefers utf-16 and falls back to utf-8", async () => {
  assert.deepEqual(await rpc.request("initialize", { positionEncodings: ["utf-8", "utf-16"] }), { positionEncoding: "utf-16", diagnosticSource: "EK" })
  const other = client(process.execPath, [bin], work)
  try {
    assert.equal((await other.request("initialize", { positionEncodings: ["utf-8"] })).positionEncoding, "utf-8")
    await assert.rejects(other.request("initialize", { positionEncodings: ["utf-32"] }), /neither utf-8 nor utf-16/)
  } finally { await other.close() }
})

test("openProject reports configIdentity, watched files and option diagnostics", async () => {
  const opened = await rpc.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "p1",
    options: { composition: brandLang }, compilerOptions: {} })
  assert.match(opened.configIdentity, /^[0-9a-f]{32}$/)
  assert.ok(opened.watchedFiles.includes(brandLang))
  assert.ok(opened.watchedFiles.some(f => f.endsWith("packs/brand/brand.lang")))
  assert.ok(opened.watchedFiles.some(f => f.endsWith("packs/brand/src/lower.ts")))
  assert.ok(opened.watchedFiles.includes(join(work, "package.json")))
  assert.equal(opened.optionDiagnostics, undefined)
  const again = await rpc.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "p2",
    options: { composition: brandLang }, compilerOptions: {} })
  assert.equal(again.configIdentity, opened.configIdentity, "identity is a pure function of the composition")
  const bad = await rpc.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "bad",
    options: { composition: brandLang, stray: 1, rules: { X: "loud" } }, compilerOptions: {} })
  assert.deepEqual(bad.optionDiagnostics.map(d => d.path), [["stray"], ["rules", "X"]])
  const defaulted = await rpc.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "none", compilerOptions: {} })
  assert.equal(defaulted.optionDiagnostics, undefined, "no options.composition loads packs/vibelang/vibelang.lang")
  assert.ok(defaulted.watchedFiles.some(f => f.endsWith("packs/vibelang/vibelang.lang")))
  assert.ok(defaulted.watchedFiles.some(f => f.endsWith("packs/effect/effect.lang")))
  const wrong = await rpc.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "wrong", options: { composition: 1 }, compilerOptions: {} })
  assert.match(wrong.optionDiagnostics[0].messageText, /options\.composition/)
  const broken = await rpc.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "broken",
    options: { composition: "./nope.json" }, compilerOptions: {} })
  assert.deepEqual(broken.optionDiagnostics[0].path, ["composition"])
  const passthrough = await rpc.request("transform", { fileName: join(work, "src/x.vibe"), content: "brand A = string\n", projectHandle: "broken" })
  assert.equal(passthrough.text, "brand A = string\n")
  assert.match(passthrough.diagnostics[0].messageText, /could not be loaded/)
})

test("transform projects a brand file with UTF-16 mappings and diagnostics", async () => {
  const content = "brand UserId = string\nconst é = \"🎉\"\nfunction f(x: string) { return x is UserId }\n"
  const result = await rpc.request("transform", { fileName: join(work, "src/main.vibe"), content, projectHandle: "p1" })
  assert.equal(result.extension, ".ts")
  assert.match(result.text, /^import \{ type \$PreludeLoaded, Brand \} from "vibelang-ts-mapper\/prelude";/)
  assert.match(result.text, /type UserId = Brand\.Branded<string, "app\/src\/main#UserId">/)
  for (const [vs, vl, os, ol, kind] of result.mappings) {
    if (kind === 0) assert.equal(result.text.slice(vs, vs + vl), content.slice(os, os + ol))
  }
  assert.equal(result.diagnostics.length, 1)
  assert.equal(result.diagnostics[0].code, 8301)
  const d = result.diagnostics[0]
  assert.equal(content.slice(d.start, d.start + d.length), "x is UserId")
  const plain = await rpc.request("transform", { fileName: join(work, "src/plain.ts"), content: "export {}\n", projectHandle: "p1" })
  assert.deepEqual(plain.mappings, [[0, 10, 0, 10, 0]], "an unrouted file passes through")
  assert.equal(await rpc.request("closeProject", { projectHandle: "p2" }), null)
  await assert.rejects(rpc.request("transform", { fileName: "/x.vibe", content: "", projectHandle: "p2" }), /unknown project/)
})

test("utf-8 hosts get byte offsets", async () => {
  const other = client(process.execPath, [bin], work)
  try {
    await other.request("initialize", { positionEncodings: ["utf-8"] })
    await other.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "u", options: { composition: brandLang }, compilerOptions: {} })
    const content = "const é = 1\nbrand UserId = string\n"
    const result = await other.request("transform", { fileName: join(work, "src/main.vibe"), content, projectHandle: "u" })
    const bytes = Buffer.from(content), text = Buffer.from(result.text)
    for (const [vs, vl, os, ol] of result.mappings) assert.deepEqual(text.subarray(vs, vs + vl), bytes.subarray(os, os + ol))
  } finally { await other.close() }
})

test("checkFile dispatches pack checks with queryType, severities and fixes; transformEmit chains emits", async () => {
  const queries = []
  const host = hostClient((method, params) => { queries.push({ method, params }); return { found: true, typeString: "readonly [3, 3]" } })
  try {
    await host.request("initialize", { positionEncodings: ["utf-16"] })
    await host.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "c",
      options: { composition: probeLang, rules: { TwiceReplaced: "suggestion" } }, compilerOptions: {} })
    const fileName = join(work, "src/a.probe")
    const content = "twice pair = 1 + 2\nexport const y: number = \"s\"\n"
    const transformed = await host.request("transform", { fileName, content, projectHandle: "c" })
    assert.match(transformed.text, /^const pair = \[1 \+ 2, 1 \+ 2\] as const; let __probe: number = /)
    assert.equal(transformed.diagnosticDirectives.directives.length, 1)
    assert.equal(transformed.supplemental.length, 1)
    const at = content.indexOf("\"s\"")
    const result = await host.request("checkFile", { fileName, projectHandle: "c", projectFileNames: ["/a", "/b"],
      diagnostics: [{ index: 0, code: 2322, start: at, length: 3, messageText: "Type 'string' is not assignable to type 'number'.", category: "error" }] })
    assert.deepEqual(queries, [{ method: "queryType", params: { fileName, projectHandle: "c", kind: "typeAtOffset", offset: 6, originalOffset: true } }])
    assert.deepEqual(result.diagnostics, [{ messageText: "twice: type readonly [3, 3] (2 project files)", start: 6, length: 1, code: 9001,
      category: "warning", fixes: [{ description: "Spell it const", edits: [{ start: 0, length: 5, newText: "const" }] }] }])
    assert.deepEqual(result.replaceDiagnostics, [{ index: 0, replacement: { messageText: "checkFile replaced TS2322: Type 'string' is not assignable to type 'number'.",
      start: at, length: 3, code: 9002, category: "suggestion" } }])
    const emitted = await host.request("transformEmit", { fileName, projectHandle: "c", outputFileName: "/out/a.d.probe.ts", kind: "dts", text: "export {}\n" })
    assert.deepEqual(emitted, { text: "// transformEmit: a.d.probe.ts\nexport {}\n" })
    assert.equal(await host.request("transformEmit", { fileName, projectHandle: "c", outputFileName: "/out/a.probe.js", kind: "js", text: "x" }), null)
  } finally { await host.close() }
})

test("a lowering error with a rule severity of warning reaches checkFile, not transform", async () => {
  const host = hostClient(() => ({ found: false }))
  try {
    await host.request("initialize", { positionEncodings: ["utf-16"] })
    await host.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "w",
      options: { composition: probeLang, rules: { TwiceNoisy: "warning" } }, compilerOptions: {} })
    const fileName = join(work, "src/b.probe")
    const transformed = await host.request("transform", { fileName, content: "twice oops\n", projectHandle: "w" })
    assert.equal(transformed.diagnostics, undefined)
    const checked = await host.request("checkFile", { fileName, projectHandle: "w", diagnostics: [] })
    assert.ok(checked.diagnostics.some(d => d.code === 9003 && d.category === "warning" && d.start === 0 && d.length === 5))
  } finally { await host.close() }
})

test("the manifest declares the content mapper and its capabilities", () => {
  const manifest = JSON.parse(readFileSync(join(here, "../package.json"), "utf8"))
  assert.equal(manifest.name, "vibelang-lang-mapper")
  assert.equal(manifest.bin["vibelang-lang-mapper"], "./bin/vibelang-lang-mapper.mjs")
  assert.deepEqual(manifest.typescript.contentMapper.capabilities, ["check", "emit"])
  assert.equal(manifest.typescript.contentMapper.dynamicConfig, true)
})

test("checkFile converts virtual offsets (inbound virtualStart, outbound queryType) in the host's encoding", async () => {
  const dir = join(work, "utf8")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "u.lang"), `language u {\n  target typescript\n  codes "EK"\n  hooks {\n    check via "./check.ts"\n  }\n}\nfile "*.u" {\n  virtual main.ts = u(self)\n}\n`)
  writeFileSync(join(dir, "check.ts"), `export async function check(ctx) {
  const at = ctx.virtual.text.indexOf("x =")
  const type = await ctx.queryType({ kind: "typeAtOffset", offset: at, originalOffset: false })
  const d = ctx.diagnostics[0]
  return { diagnostics: [{ start: 0, length: 1, code: 1, messageText: type.typeString + " " + ctx.virtual.text.slice(d.virtualStart, d.virtualStart + d.virtualLength) }] }
}\n`)
  const queries = []
  const host = hostClient((method, params) => { queries.push(params); return { found: true, typeString: "number" } })
  try {
    await host.request("initialize", { positionEncodings: ["utf-8"] })
    await host.request("openProject", { configFileName: join(work, "tsconfig.json"), projectHandle: "e", options: { composition: join(dir, "u.lang") }, compilerOptions: {} })
    const fileName = join(work, "src/e.u"), content = "// é\nconst x = 1\n"
    await host.request("transform", { fileName, content, projectHandle: "e" })
    const bytes = Buffer.byteLength("// é\nconst ")
    const result = await host.request("checkFile", { fileName, projectHandle: "e",
      diagnostics: [{ index: 0, code: 2322, start: bytes, length: 1, virtualStart: bytes, virtualLength: 1, messageText: "m", category: "error" }] })
    assert.equal(queries[0].offset, bytes)
    assert.equal(result.diagnostics[0].messageText, "number x")
  } finally { await host.close() }
})
