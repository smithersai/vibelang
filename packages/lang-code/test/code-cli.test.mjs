// Both fixture languages through the kit's CLI with vibelang-lang-code installed (D28): the eth slice's examples
// lower, type-check against the slice runtime and run; boom-forms.eth names its own frame; a scripted Solidity
// diagnostic lands on its .eth line and column (also on the body's first line, behind the wrapper); `from` files are
// read relative to their source file; compile --stdout shares the loader cache; the tweet fixture lowers exactly as
// without the plug-in.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { lower } from "vibelang-lang"
import { loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { plugin } from "../src/index.mjs"

const bin = fileURLToPath(new URL("../../lang-cli/bin/vibe-lang.mjs", import.meta.url))
const eth = scratchProject({ from: ethFixture() })
after(() => eth.cleanup())
const vibeLang = async (cwd, ...args) => {
  const io = captureIo(cwd)
  const code = await main(args, io)
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("compile --stdout prints the lowered ledger example (no file is written)", () => {
  const r = spawnSync(process.execPath, [bin, "--lang", ethFixture(), "compile", "--stdout", join(ethFixture(), "examples/ledger.eth")], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stderr, "")
  const lines = r.stdout.split("\n")
  assert.equal(lines.length, readFileSync(join(ethFixture(), "examples/ledger.eth"), "utf8").split("\n").length)
  assert.match(lines[3], /^export const Coin = __eth\.contract\(\{ name: "Coin", language: "solidity", abi: \[\] as const/)
  assert.match(lines[12], /^export interface Holder\$Ref extends __eth\.ObjectRef<"Holder", "address", \{ balance: bigint \}, undefined>/)
  assert.match(lines[26], /if \(!\(amount <= 500000000000000000000n\)\) throw new __eth\.RequireFailed\(\{ where: "Pay", rule: "amount <= 500 ether"/)
  assert.ok(!readdirSync(join(ethFixture(), "examples")).some((f) => f.endsWith(".vibe")))
})

test("the slice's examples type-check against the slice runtime with the published compiler, and run", async () => {
  const checked = await vibeLang(eth.root, "check", "examples/ledger.eth", "examples/units.eth", "cases/boom-forms.eth")
  assert.equal(checked.code, 0, checked.err)
  const ledger = await vibeLang(eth.root, "run", "examples/ledger.eth")
  assert.equal(ledger.code, 0, ledger.err)
  const who = "0x00000000000000000000000000000000000000a1"
  const units = await vibeLang(eth.root, "run", "examples/units.eth", "--", `who=${who}`)
  assert.equal(units.code, 0, units.err)
  assert.equal(units.out, `Units: "1500000030000000000 wei, 604800 seconds, 0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48, 0x88e96d45 for ${who} above 1000000000000000000"\n`)
  const floor = await vibeLang(eth.root, "run", "examples/units.eth", "--", `who=${who}`, "floor=5")
  assert.match(floor.out, / above 5"\n$/)
})

test("run never calls a query with a required parameter left undefined: it names the parameter and exits 1", async () => {
  const units = await vibeLang(eth.root, "run", "examples/units.eth")
  assert.equal(units.code, 1, units.out)
  assert.doesNotMatch(units.out, /undefined/)
  assert.match(units.out + units.err, /Units needs `who: Address`; pass it after `--`/)
  const bad = await vibeLang(eth.root, "run", "examples/units.eth", "--", "who=0xabc", "floor=ten")
  assert.equal(bad.code, 1)
  assert.match(bad.out + bad.err, /Units: `floor` takes a bigint, not `ten`\./)
})

test("boom-forms.eth: a throw inside a lowered query body names boom-forms.eth:14:51, not the .vibe sibling", () => {
  const r = spawnSync(process.execPath, [bin, "run", "cases/boom-forms.eth"], { cwd: eth.root, encoding: "utf8" })
  assert.notEqual(r.status, 0)
  assert.match(r.stdout + r.stderr, /cases\/boom-forms\.eth:14:51\)?$/m)
  assert.doesNotMatch(r.stdout + r.stderr, /boom-forms\.eth\.vibe:/)
})

test("cases/bad.eth: one diagnostic per defect, the scripted Solidity error on its .eth line and column", async () => {
  const r = await vibeLang(eth.root, "check", "cases/bad.eth", "--json", "--no-typecheck")
  const { diagnostics } = JSON.parse(r.out)
  const kit = diagnostics.filter((d) => d.origin !== "vibe").map((d) => `${d.code} ${d.line}:${d.column} ${d.origin}${d.loader ? `/${d.loader}` : ""}`)
  for (const want of ["LK0110 3:14 kit", "LK0110 4:15 kit", "LK0104 9:8 kit", "LK0105 12:8 kit", "SOL 18:5 loader/solidity", "LK0006 26:12 kit"]) assert.ok(kit.includes(want), `${want} in ${kit.join(", ")}`)
})

test("a scripted Solidity error on the body's first line: the loader reports it behind eth-lang's wrapper and check moves it back", async () => {
  // The slice's solidity loader wraps like eth-lang (`pragma solidity ^0.8.20; contract Wrapped {`) and returns its
  // width as prefixLength; the body starts at .eth column 28, so body column 12 of line 1 is .eth column 39.
  writeFileSync(join(eth.root, "wrapped.eth"), "contract Wrapped solidity { uint256 n; // scripted-error: 1:12 boom\n}\n")
  const r = await vibeLang(eth.root, "check", "wrapped.eth", "--json", "--no-typecheck")
  const sol = JSON.parse(r.out).diagnostics.filter((d) => d.origin === "loader").map((d) => `${d.code} ${d.line}:${d.column} ${d.text}`)
  assert.deepEqual(sol, ["SOL 1:39 boom"])
  const loaded = await loadLanguage({ cwd: eth.root })
  const raw = loaded.hooks.loaders.solidity({ declaration: "Wrapped", text: " uint256 n; // scripted-error: 1:12 boom\n" })
  assert.deepEqual([raw.prefixLength, raw.diagnostics[0].column], ["pragma solidity ^0.8.20; contract Wrapped {".length, "pragma solidity ^0.8.20; contract Wrapped {".length + 12])
})

test("a from-file input is read relative to its source file whatever the working directory, and a changed file is read again", () => {
  const abi = (name) => JSON.stringify([{ type: "function", name, inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" }])
  mkdirSync(join(eth.root, "probe"), { recursive: true })
  writeFileSync(join(eth.root, "probe", "erc.json"), abi("totalSupply"))
  writeFileSync(join(eth.root, "probe", "c.eth"), "abi Erc from \"./erc.json\"\nexport const n: number = Erc.abi.length\n")
  for (const [cwd, args] of [[dirname(eth.root), ["--lang", eth.root, "check", join(eth.root, "probe", "c.eth")]], [join(eth.root, "probe"), ["check", "c.eth"]], [eth.root, ["check", "probe/c.eth"]]]) {
    const r = spawnSync(process.execPath, [bin, ...args, "--no-typecheck"], { cwd, encoding: "utf8" })
    assert.equal(r.status, 0, `${cwd}: ${r.stdout}${r.stderr}`)
    assert.match(readFileSync(join(eth.root, "probe", "c.eth.vibe"), "utf8"), /"name":"totalSupply"/)
  }
  writeFileSync(join(eth.root, "probe", "erc.json"), abi("decimals"))
  const again = spawnSync(process.execPath, [bin, "compile", "--stdout", "c.eth"], { cwd: join(eth.root, "probe"), encoding: "utf8" })
  assert.equal(again.status, 0, again.stderr)
  assert.match(again.stdout, /"name":"decimals"/)
})

test("compile --stdout goes through the same loader cache as compile and check", () => {
  writeFileSync(join(eth.root, "stdout.eth"), "contract Out solidity {\n  uint256 public n;\n}\n")
  const cache = join(eth.root, ".vibelang", "cache", "loaders"), before = new Set(existsSync(cache) ? readdirSync(cache) : [])
  const first = spawnSync(process.execPath, [bin, "compile", "--stdout", "stdout.eth"], { cwd: eth.root, encoding: "utf8" })
  assert.equal(first.status, 0, first.stderr)
  const added = readdirSync(cache).filter((f) => !before.has(f))
  assert.equal(added.length, 1, "the first run writes one entry")
  const entry = join(cache, added[0]), cached = JSON.parse(readFileSync(entry, "utf8"))
  writeFileSync(entry, JSON.stringify({ ...cached, output: { ...cached.output, value: { ...cached.output.value, bytecode: "0xcafe" } } }))
  const second = spawnSync(process.execPath, [bin, "compile", "--stdout", "stdout.eth"], { cwd: eth.root, encoding: "utf8" })
  assert.match(second.stdout, /bytecode: "0xcafe"/, "the second run reads the entry instead of calling the loader")
})

test("check with the compiler: several defects in code-bearing forms give one kit error each and no compiler cascade", async () => {
  const source = [
    "const ok: bigint = 1 ether",
    "query A on Mainnet (x: bigint) {",
    "  return 1.5 days",
    "}",
    "query B on Mainnet (y: bigint) {",
    "  require y > 0n",
    "  require y > 1n else `big ${y}`",
    "  return 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49",
    "}",
    "query C on Mainnet (z: bigint) {",
    "  return z",
    "const after: bigint = ok",
    "",
  ].join("\n")
  writeFileSync(join(eth.root, "multi.eth"), source)
  const r = await vibeLang(eth.root, "check", "multi.eth", "--json")
  assert.equal(r.code, 1, r.err)
  const got = JSON.parse(r.out).diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.origin}`)
  assert.deepEqual(got, ["LK0110 3:10 kit", "LK0103 6:17 kit", "LK0103 7:23 kit", "LK0110 8:10 kit", "LK0006 10:32 kit"])
})

test("tweet: with the plug-in installed every example and case lowers exactly as without it", async () => {
  const loaded = await loadLanguage({ cwd: tweetFixture() })
  for (const dir of ["examples", "cases"]) for (const f of readdirSync(join(tweetFixture(), dir)).filter((x) => x.endsWith(".tweet"))) {
    const source = readFileSync(join(tweetFixture(), dir, f), "utf8")
    assert.deepEqual(lower(loaded.language, source, { plugins: [plugin] }), lower(loaded.language, source), `${dir}/${f}`)
  }
  const r = spawnSync(process.execPath, [bin, "--lang", tweetFixture(), "compile", "--stdout", join(tweetFixture(), "examples/shower-thought.tweet")], { encoding: "utf8" })
  assert.equal(r.status, 0)
  assert.equal(r.stdout, lower(loaded.language, readFileSync(join(tweetFixture(), "examples/shower-thought.tweet"), "utf8"), { runtime: "../src/index.vibe", file: "examples/shower-thought.tweet" }).code)
})
