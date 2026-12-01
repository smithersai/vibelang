// The shared eth-lang slice (design 5.6): five of eth-lang's six forms (`abi` is a second keyword of `contract`),
// its three literal kinds, `require`, a named prelude, the Compiler service as three loaders and lazy ontology.
// eth-lang's `chain` form fits the format too; it is kept out of this shared fixture (the code-forms gate adds it,
// packages/lang-code/test/fixtures/eth-gate.mjs). Each code field's doc holds one `backticked` example, which the
// sampler (vibelang-lang-quality/sample) uses as island text; nothing else in those docs is backticked.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1,
  name: "eth-slice",
  extension: ".eth",
  doc: "Contracts, ledger queries and an ontology over an in-memory ledger, after eth-lang.",
  codes: "ES",
  runtime: { module: "eth-slice", dev: "./src/index.vibe" },
  hooks: "./language.hooks.mjs",
  prelude: { namespace: "__eth", values: ["Eth", "Local", "Mainnet", "RequireFailed"], types: ["Address", "Hex", "Fx"] },
  enums: { KeyKind: ["address", "hash", "number", "string"], ContractLanguage: ["solidity", "vyper", "abi"] },
  rewrite: {
    literals: [
      { kind: "match", id: "address", match: "0x[0-9a-fA-F]{40}", as: "$lower.str", hook: "checksum" },
      { kind: "match", id: "hash", match: "0x[0-9a-fA-F]{64}", as: "$lower.str" },
      {
        kind: "unit", type: "bigint", units: {
          wei: { decimals: 0 }, gwei: { decimals: 9 }, ether: { decimals: 18 },
          seconds: { times: "1" }, minutes: { times: "60" }, hours: { times: "3600" }, days: { times: "86400" }, weeks: { times: "604800" },
        },
      },
    ],
    statements: [
      {
        keyword: "require", forms: ["action", "query"],
        pattern: [{ name: "cond", type: "code:expression" }, { lit: "else" }, { name: "message", type: "string" }],
        as: "if (!($cond)) throw new $ns.RequireFailed({ where: $name.str, rule: $cond.str, message: $message.raw })",
      },
    ],
  },
  loaders: { solidity: { hook: "solidity", version: "0.8.30" }, vyper: { hook: "vyper", version: "0.4.3" }, abi: { hook: "abi", version: "1" } },
  forms: {
    contract: {
      keywords: ["contract", "abi"],
      type: "ContractDef",
      doc: "A contract written inline in Solidity or Vyper and compiled by a loader, or (`abi`) an interface in human-readable signatures.",
      body: "optional",
      emit: { call: "contract", meta: "{ name: $name.str, language: $language.str, $artifact?, $source? }" },
      header: { from: "source", parts: [{ field: "language" }] },
      fields: {
        language: { key: false, type: "ContractLanguage", default: { keyword: { contract: "solidity", abi: "abi" } } },
        source: { key: false, type: "string", loader: "solidity" },
        artifact: {
          key: false, type: "code:foreign", loader: "solidity", dialect: { by: "language", of: { solidity: "c", vyper: "python", abi: "c" } },
          doc: "The body in the contract's language, for example `uint256 public total;` in Solidity.",
        },
      },
    },
    object: {
      type: "ObjectType",
      doc: "An object type: a key, an optional backing contract, and properties and links evaluated on demand.",
      emit: { ontology: "object", backing: "typeof $value.abi" },
      fields: {
        key: { type: "KeyKind", required: true, role: "key" },
        backing: { key: "implements", type: "ContractDef", role: "backing" },
        title: { type: "word", role: "title" },
        props: {
          key: "prop", repeat: true, role: "prop",
          pattern: [{ name: "name", type: "word" }, { lit: ":" }, { name: "type", type: "code:type" }, { lit: "=" }, { name: "body", type: "code:expression" }],
          doc: "A property, evaluated on demand: `supply: bigint = 1000 ether`",
        },
        links: {
          key: "link", repeat: true, role: "link",
          pattern: [{ name: "name", type: "word" }, { lit: ":" }, { name: "to", type: "ObjectType" }, { optional: [{ lit: "[]" }] }, { lit: "=" }, { name: "body", type: "code:expression" }],
          doc: "A link to another object type, by key: `treasury: Holder = \"0x00000000000000000000000000000000000000a1\"`",
        },
      },
    },
    action: {
      type: "ActionType",
      doc: "An action on an object type: parameters, `require` rules checked when it is called, and a body.",
      emit: { ontology: "action", lead: "sender: $ns.Address" },
      header: { parts: [{ lead: "on", field: "target" }, { field: "params" }] },
      fields: {
        target: { key: false, type: "ObjectType", role: "on" },
        params: { key: false, type: "code:params", role: "params", doc: "Parameters, for example `to: Address, amount: bigint`" },
        run: { key: false, type: "code:block", role: "body", doc: "The body; require rules come first: `require amount > 0n else \"amount must be positive\"; return amount`" },
      },
    },
    query: {
      type: "Query",
      doc: "A named effect over the ledger, with typed parameters.",
      emit: { call: "query", meta: "{ name: $name.str, chain: $chain?, params: [$params.specs] }", body: "run", prefix: "effect ($params) =>" },
      header: { parts: [{ lead: "on", field: "chain" }, { field: "params" }] },
      fields: {
        chain: { key: false, type: "word", doc: "The chain it runs on, for example `Local`" },
        params: { key: false, type: "code:params", doc: "Parameters, for example `floor: bigint = 1n`" },
        run: { key: false, type: "code:block", doc: "The body: `require floor > 0n else \"no floor\"; return floor`" },
      },
    },
  },
  ontology: {
    reserved: ["key", "type", "load", "toJSON", "address", "read", "write", "simulate", "events", "with"],
    rules: {
      BackedByAddress: {
        on: "ObjectType", code: "ES2101",
        when: { path: "backing", exists: true }, require: { path: "key", equals: "address" },
        message: "An object that implements a contract is keyed by address.",
      },
    },
  },
  run: { call: "runProgram", provide: "live", options: { only: "string" }, effects: [{ service: "Ledger", schema: "LedgerSchema" }] },
  skill: { budget: 2400 },
  cli: { bin: "eth-slice" },
})
