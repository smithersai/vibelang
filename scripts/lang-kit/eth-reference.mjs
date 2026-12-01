// Runs eth-lang's own built lowerer read-only as the reference for the kit's eth slice (design 5.6).
//
//   node scripts/lang-kit/eth-reference.mjs --write   regenerate packages/lang-cli/test/fixtures/eth/reference/
//   node scripts/lang-kit/eth-reference.mjs           compare a fresh run with the committed files; exit 1 on drift
//   options: --json <file> writes a summary (commit, input sha256s, drift) for a proof
//
// The repository is LANG_KIT_ETH_REPO, else ../../evmts/eth-lang relative to this checkout. The script imports
// <eth-lang>/dist/compiler/{Lower,Compiler}.js with eth-lang's own `effect`, provides a scripted Compiler layer (a
// fixed artifact per contract name; a scripted diagnostic when a contract body asks for one), refuses to run when a
// built module is older than its source, and never builds, installs or writes anything in that repository.
// Exit codes: 0 ok, 1 drift, 2 usage, 3 eth-lang (or its dist) absent or stale.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const fixture = join(repoRoot, "packages/lang-cli/test/fixtures/eth")
const referenceDir = join(fixture, "reference")
const args = process.argv.slice(2)
const write = args.includes("--write")
const jsonAt = args.indexOf("--json")
const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : undefined
if (args.some((a, i) => !["--write", "--json"].includes(a) && args[i - 1] !== "--json")) {
  console.error("usage: node scripts/lang-kit/eth-reference.mjs [--write] [--json <file>]")
  process.exit(2)
}
const sha = (text) => createHash("sha256").update(text).digest("hex")
const summary = (extra) => {
  if (jsonOut) writeFileSync(resolve(jsonOut), JSON.stringify(extra, null, 2) + "\n")
}

const ethRepo = resolve(process.env.LANG_KIT_ETH_REPO ?? join(repoRoot, "../../evmts/eth-lang"))
function unavailable(reason) {
  console.error(`eth-reference: ${reason}`)
  summary({ status: "not-run", reason, committed: existsSync(join(referenceDir, "reference.json")) })
  process.exit(3)
}
if (!existsSync(join(ethRepo, "package.json"))) unavailable("eth-lang repository not found (set LANG_KIT_ETH_REPO)")
const compilerSources = ["Lower", "Compiler", "Scan"]
for (const name of compilerSources) {
  const src = join(ethRepo, "src/compiler", `${name}.vibe`), built = join(ethRepo, "dist/compiler", `${name}.js`)
  if (!existsSync(built)) unavailable(`dist/compiler/${name}.js is missing; eth-lang has not been built`)
  if (statSync(built).mtimeMs < statSync(src).mtimeMs) unavailable(`dist/compiler/${name}.js is older than src/compiler/${name}.vibe; refusing a stale build`)
}

const ethRequire = createRequire(join(ethRepo, "package.json"))
const { Effect, Layer } = await import(pathToFileURL(ethRequire.resolve("effect")).href)
const { Compiler } = await import(pathToFileURL(join(ethRepo, "dist/compiler/Compiler.js")).href)
const { lower } = await import(pathToFileURL(join(ethRepo, "dist/compiler/Lower.js")).href)

// The scripted Compiler: one deterministic artifact per contract name found in the sources; a body containing
// `// scripted-error: <line>:<column> <text>` yields that diagnostic instead (positions in the compiled text).
const SCRIPT = { abi: [], bytecode: "0x00", deployedBytecode: "0x00" }
function output(text, names) {
  const marker = /\/\/ scripted-error: (\d+):(\d+) (.*)/.exec(text)
  if (marker) return { artifacts: [], diagnostics: [{ severity: "error", message: marker[3], line: Number(marker[1]), column: Number(marker[2]) }] }
  return { artifacts: names.map((name) => ({ name, ...SCRIPT })), diagnostics: [] }
}
const contractNames = (text) => [...text.matchAll(/\bcontract\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1])
const Scripted = Layer.succeed(Compiler, {
  solidity: (set) => Effect.succeed(output(Object.values(set.sources).join("\n"), contractNames(Object.values(set.sources).join("\n")))),
  solidityFile: (path) => Effect.succeed(output("", [path.replace(/^.*\//, "").replace(/\.sol$/, "")])),
  vyper: (name, source) => Effect.succeed(output(source, [name])),
  read: () => Effect.succeed("[]"),
})

// Inputs: eth-lang's examples, its fuzz generator's form cases (named Case<n>), and kit-written negative cases.
const examples = ["counter", "ontology", "vault", "mainnet", "workflow"]
const formCases = [
  "chain C1",
  "chain C2 {\n  id 5\n  rpc \"https://x.invalid\"\n}",
  "abi C3 {\n  function f(address a) view returns (uint256)\n  event E(uint256 n)\n}",
  "contract C4 solidity {\n  uint256 public n; // }\n  string s = \"}\";\n}",
  "contract C5 vyper {\n  n: public(uint256)  # }\n}",
  "object C6 {\n  key address\n  prop a: bigint = Eth.balance(self.key)\n  prop b: string = effect {\n    return \"}\"\n  }\n  link c: Account = self.key\n}",
  "action C7 (a: bigint,\n  b: string = \"{\") {\n  require a > 0n else \"no\"\n  return `${a} }`\n}",
  "query C8 on Mainnet (a: bigint = 1 ether) {\n  const o = { k: [1, 2] } // }\n  return o\n}",
  "query C9 {\n  return 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48\n}",
  "const fee = 1.5 ether + 30 gwei\nconst week = 7 days\nconst usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48\nquery Ledger on Mainnet (who: Address, floor: bigint = 1 ether) {\n  require floor > 0n else \"floor must be positive\" // why\n  return `${1 ether} of ${who}`\n}",
]
const negative = {
  "bad-checksum": "const usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49\n",
  "bad-days": "const later = 1.5 days\n",
  "bad-duplicate-member": "object Twice {\n  key address\n  prop a: bigint = 1n\n  prop a: bigint = 2n\n}\n",
  "bad-missing-key": "object Keyless {\n  prop a: bigint = 1n\n}\n",
  "bad-unclosed-body": "query Open {\n  return 1n\n",
  "bad-solidity-error": "// A scripted Solidity diagnostic at line 3, column 5 of the inline body.\ncontract Broken solidity {\n  uint256 public n;\n  // scripted-error: 3:5 ParserError: Expected ';' but got identifier\n}\n",
}
const inputs = {
  ...Object.fromEntries(examples.map((name) => [name, readFileSync(join(ethRepo, "examples", `${name}.eth`), "utf8")])),
  ...Object.fromEntries(formCases.map((text, i) => [`form-${i + 1}`, `${text}\n`])),
  ...negative,
}

function runOne(source) {
  const exit = Effect.runSync(Effect.result(Effect.provide(lower(source), Scripted)))
  if (exit._tag === "Success") {
    const v = exit.success
    return { lowered: v.code, json: { ok: true, declarations: v.declarations, preludeLength: v.preludeLength, warnings: v.warnings } }
  }
  const failure = exit.failure
  return { json: { ok: false, diagnostics: (failure.diagnostics ?? []).map((d) => ({ line: d.line, column: d.column, source: d.source, message: d.message })) } }
}

let commit = "unknown"
try {
  commit = execFileSync("git", ["-C", ethRepo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
} catch {}
const fresh = { files: {} }
for (const [name, source] of Object.entries(inputs)) {
  const r = runOne(source)
  fresh.files[`inputs/${name}.eth`] = source
  if (r.lowered !== undefined) fresh.files[`${name}.lowered.vibe`] = r.lowered
  fresh.files[`${name}.json`] = JSON.stringify(r.json, null, 2) + "\n"
}
const compilerFiles = readdirSync(join(ethRepo, "src/compiler")).filter((f) => !f.includes(".test.")).sort()
const reference = {
  "//": "Written by scripts/lang-kit/eth-reference.mjs --write from eth-lang's built lowerer. Do not edit.",
  repository: "evmts/eth-lang",
  commit,
  compiler: Object.fromEntries(compilerFiles.map((f) => [`src/compiler/${f}`, sha(readFileSync(join(ethRepo, "src/compiler", f)))])),
  inputs: Object.fromEntries(Object.entries(inputs).map(([name, text]) => [`inputs/${name}.eth`, sha(text)])),
  scripted: { artifact: SCRIPT, rule: "one artifact per contract name in the sources; `// scripted-error: <line>:<column> <text>` yields that diagnostic" },
}
fresh.files["reference.json"] = JSON.stringify(reference, null, 2) + "\n"
const license = join(ethRepo, "LICENSE")
fresh.files.LICENSE = `The files under inputs/ named after eth-lang's examples (${examples.map((e) => `${e}.eth`).join(", ")}) and the\nform cases are copied from evmts/eth-lang (commit ${commit}); the *.lowered.vibe and *.json files are its lowerer's\noutput. They are distributed under eth-lang's license, reproduced below.\n\n${existsSync(license) ? readFileSync(license, "utf8") : "(eth-lang's LICENSE file was not found)\n"}`

const compared = Object.keys(fresh.files).filter((p) => p !== "reference.json" && p !== "LICENSE")
if (write) {
  rmSync(referenceDir, { recursive: true, force: true })
  for (const [path, text] of Object.entries(fresh.files)) {
    mkdirSync(dirname(join(referenceDir, path)), { recursive: true })
    writeFileSync(join(referenceDir, path), text)
  }
  console.log(`eth-reference: wrote ${Object.keys(fresh.files).length} files from eth-lang ${commit.slice(0, 12)} (${Object.keys(inputs).length} inputs)`)
  summary({ status: "written", commit, inputs: reference.inputs, files: Object.keys(fresh.files).length, drift: [] })
  process.exit(0)
}
const drift = []
for (const path of compared) {
  const at = join(referenceDir, path)
  if (!existsSync(at)) drift.push({ path, reason: "missing from the committed reference" })
  else if (readFileSync(at, "utf8") !== fresh.files[path]) drift.push({ path, reason: "differs from a fresh run of eth-lang's lowerer" })
}
const committedJson = existsSync(join(referenceDir, "reference.json")) ? JSON.parse(readFileSync(join(referenceDir, "reference.json"), "utf8")) : undefined
if (committedJson && JSON.stringify(committedJson.compiler) !== JSON.stringify(reference.compiler)) drift.push({ path: "reference.json", reason: `eth-lang's compiler sources changed since commit ${committedJson.commit}` })
for (const path of drift) console.log(`drift: ${path.path}: ${path.reason}`)
console.log(`eth-reference: compared ${compared.length} files with eth-lang ${commit.slice(0, 12)}: ${drift.length ? `${drift.length} drifted` : "no drift"}`)
summary({ status: drift.length ? "drift" : "ok", commit, inputs: reference.inputs, compared: compared.length, drift })
process.exit(drift.length ? 1 : 0)
