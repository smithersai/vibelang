// The ontology-only draft for eth-lang (the real repository): contract definitions, object types keyed by an
// address, hash, number or string and backed by a contract, and the rule that a contract-backed object is keyed by
// address. The port is the kit's eth slice fixture, which keeps all of it.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "eth-slice", extension: ".eth", codes: "ES", runtime: { module: "eth-slice" },
  doc: "Contracts and the object types of an Ethereum chain.",
  enums: { KeyKind: ["address", "hash", "number", "string"], ContractLanguage: ["solidity", "vyper", "abi"] },
  forms: {},
  ontology: {
    objects: {
      ContractDef: { key: "name", fields: { name: { type: "string", required: true }, language: { type: "ContractLanguage" }, source: { type: "string" } } },
      ObjectType: { key: "name", fields: { name: { type: "string", required: true }, key: { type: "KeyKind", required: true }, backing: { type: "ContractDef" } } },
    },
    rules: {
      BackedByAddress: {
        on: "ObjectType", code: "ES2101",
        when: { path: "backing", exists: true }, require: { path: "key", equals: "address" },
        message: "An object that implements a contract is keyed by address.",
      },
    },
  },
})
