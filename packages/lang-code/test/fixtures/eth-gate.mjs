// The differential gate of design 5.6, shared by code-gate.test.mjs and scripts/lang-kit/proof/code-forms.mjs:
// every committed eth-lang reference input is lowered by lowerAsync with the same scripted loaders that
// scripts/lang-kit/eth-reference.mjs gave eth-lang's own lowerer, and compared byte for byte.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { compileDefinition } from "vibelang-lang"
import { lowerAsync } from "../../src/index.mjs"
import { readDefinition } from "../../../lang-dsl/src/node.mjs"

export const ethDir = new URL("../../../lang-cli/test/fixtures/eth/", import.meta.url)
export const referenceDir = new URL("reference/", ethDir)
/** eth-lang's runtime specifier and prelude names (src/compiler/Lower.vibe), substituted into the slice definition. */
export const ETH_LANG = {
  module: "eth-lang",
  values: ["Eth", "Tevm", "Local", "Mainnet", "Sepolia", "Base", "Optimism", "Arbitrum", "ERC20", "ERC721", "ERC4626", "WETH", "Account", "Token", "Block", "Reverted", "ChainError", "RequireFailed"],
  types: ["Address", "Hex", "Receipt", "EventLog", "Instance", "Fx"],
}
export const FORMS = ["chain", "contract", "abi", "object", "action", "query"]

export async function sliceDefinition() {
  return readDefinition(new URL("language.lang", ethDir).href)
}
export async function sliceHooks() {
  return (await import(new URL("language.hooks.mjs", ethDir).href)).default
}
/**
 * eth-lang's `chain` form in the definition format. It is not in the shared slice (the foundation's tests pin the
 * slice's four form ids); the gate adds it for the inputs that use it, to record whether it fits.
 */
export const CHAIN_FORM = {
  type: "ChainDef",
  doc: "Where a program runs: a chain id, an RPC URL (or the environment variable that holds one) and a fork block.",
  body: "optional",
  emit: { call: "chain" },
  fields: {
    id: { type: "int" },
    rpc: { type: "string" },
    rpcEnv: { key: "rpc env", type: "string" },
    block: { key: ["fork", "block"], type: "int", as: "BigInt($value)" },
  },
}
/** The slice definition with eth-lang's runtime specifier and prelude, the one substitution the gate allows. */
export async function gateLanguage(options = {}) {
  const d = await sliceDefinition()
  return compileDefinition({ ...d, runtime: { module: ETH_LANG.module }, prelude: { ...d.prelude, values: ETH_LANG.values, types: ETH_LANG.types }, ...(options.chain && { forms: { chain: CHAIN_FORM, ...d.forms } }) })
}

// The scripted Compiler of eth-reference.mjs as kit loaders: one fixed artifact, or the scripted diagnostic.
const SCRIPT = { abi: [], bytecode: "0x00", deployedBytecode: "0x00" }
export function scriptedLoader(code) {
  return (input) => {
    const marker = /\/\/ scripted-error: (\d+):(\d+) (.*)/.exec(input.text)
    if (marker) return { value: null, diagnostics: [{ line: Number(marker[1]), column: Number(marker[2]), category: "error", code, text: marker[3] }] }
    return { value: SCRIPT }
  }
}
export async function gateServices() {
  const hooks = await sliceHooks()
  return { loaders: { ...hooks.loaders, solidity: scriptedLoader("SOL"), vyper: scriptedLoader("VYP") } }
}

const ORIGIN = { eth: "kit", solidity: "loader", vyper: "loader" }
// The code prefix by language: kit codes (LK) or the slice's own (ES) for eth-lang's `eth` source; the scripted
// loaders' codes for solidity and vyper.
const PREFIX = { eth: /^(LK|ES)\d{4}$/, solidity: /^SOL/, vyper: /^VYP/ }
const lineOf = (source, at) => source.slice(0, at).split("\n").length
/**
 * Recovery (design 5.6, section 6 rule 10): the output keeps the source's lines, and a declaration whose body was
 * never closed is a placeholder: every line it took lowers to an empty line, so no body text reaches the compiler.
 */
function recovery(source, lowered) {
  const out = lowered.code.slice(lowered.preludeLength).split("\n"), failed = lowered.program.declarations.filter((d) => !d.ok && !d.body)
  const placeholders = failed.map((d) => {
    const from = lineOf(source, d.start), to = lineOf(source, Math.max(d.start, d.end - 1)), lines = out.slice(from - 1, to)
    return { declaration: `${d.keyword} ${d.name}`, lines: [from, to], blank: lines.every((l) => l.trim() === ""), ...(lines.some((l) => l.trim()) && { kit: lines }) }
  })
  const sourceLines = source.split("\n").length
  return { sourceLines, kitLines: out.length, ok: out.length === sourceLines && placeholders.every((p) => p.blank), placeholders }
}
const firstDifference = (a, b) => {
  const x = a.split("\n"), y = b.split("\n")
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return { line: i + 1, kit: x[i] ?? null, ethLang: y[i] ?? null }
  return undefined
}

/** Runs the gate over every committed reference input. Throws when the committed reference is missing. */
export async function runGate() {
  if (!existsSync(new URL("reference.json", referenceDir))) throw new Error("the committed eth-lang reference is missing (run scripts/lang-kit/eth-reference.mjs --write)")
  const L = await gateLanguage(), withChain = await gateLanguage({ chain: true }), services = await gateServices(), hooks = await sliceHooks()
  const inputs = readdirSync(new URL("inputs/", referenceDir)).filter((f) => f.endsWith(".eth")).sort()
  const results = []
  for (const file of inputs) {
    const name = file.slice(0, -4), source = readFileSync(new URL(`inputs/${file}`, referenceDir), "utf8")
    const ref = JSON.parse(readFileSync(new URL(`${name}.json`, referenceDir), "utf8"))
    const kinds = [...new Set((ref.declarations ?? []).map((d) => d.kind).filter((k) => FORMS.includes(k)))], inSlice = kinds.every((k) => k in L.keywords)
    const lowered = await lowerAsync(inSlice ? L : withChain, source, { file: `inputs/${file}`, hooks, services })
    const errors = lowered.diagnostics.filter((d) => d.category === "error")
    if (ref.ok) {
      const expected = readFileSync(new URL(`${name}.lowered.vibe`, referenceDir), "utf8")
      const want = ref.declarations.filter((d) => FORMS.includes(d.kind)).map((d) => ({ kind: d.kind, name: d.name, line: d.line }))
      const got = lowered.declarations.map((d) => ({ kind: d.kind, name: d.name, line: d.line }))
      const diff = firstDifference(lowered.code, expected)
      results.push({
        input: `inputs/${file}`, kind: "lowered", forms: kinds, inSlice, ...(!inSlice && { lowerer: "slice + the gate's chain form" }), bytes: expected.length, equal: lowered.code === expected, ...(diff && { firstDifference: diff }),
        preludeLength: { kit: lowered.preludeLength, ethLang: ref.preludeLength, equal: lowered.preludeLength === ref.preludeLength },
        declarations: { equal: JSON.stringify(got) === JSON.stringify(want), kit: got, ethLang: want },
        kitErrors: errors.map((d) => ({ line: d.line, column: d.column, code: d.code, text: d.text })),
        ok: lowered.code === expected && lowered.preludeLength === ref.preludeLength && JSON.stringify(got) === JSON.stringify(want) && errors.length === 0,
      })
    } else {
      const lines = ref.diagnostics.map((e) => {
        const hit = errors.find((d) => d.line === e.line && d.origin === ORIGIN[e.source] && PREFIX[e.source].test(d.code) && (e.source === "eth" || d.loader === e.source))
        return { line: e.line, column: e.column ?? null, source: e.source, ethLang: e.message, kit: hit ? { line: hit.line, column: hit.column, code: hit.code, origin: hit.origin, ...(hit.loader && { loader: hit.loader }), text: hit.text } : null }
      })
      const kept = recovery(source, lowered)
      results.push({ input: `inputs/${file}`, kind: "failing", inSlice: true, ok: lines.every((l) => l.kit) && kept.ok, lines, recovery: kept, kitErrors: errors.map((d) => ({ line: d.line, column: d.column, code: d.code, origin: d.origin, text: d.text })) })
    }
  }
  return results
}
