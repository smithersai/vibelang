// The third ontology strategy of design D23, supplied by a hook: `gauge` declarations are lowered by hooks.mjs to a
// call of the runtime's `gauge`, which decides the definition's rules when the value is made. A reading left to its
// default (the runtime constant BASELINE) is unknown at compile time, so WithinLimit is decided there.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1,
  name: "hooked",
  extension: ".gauge",
  codes: "HK",
  runtime: { module: "hooked", dev: "./src/index.vibe" },
  hooks: "./hooks.mjs",
  prelude: { values: ["BASELINE"] },
  forms: {
    gauge: {
      type: "Gauge",
      emit: { hook: "gauge" },
      fields: {
        limit: { type: "int", required: true },
        reading: { type: "int", default: { const: "BASELINE" } },
      },
    },
  },
  ontology: {
    rules: {
      WithinLimit: { on: "Gauge", code: "HK2001", at: "reading", require: { path: "reading", lte: { path: "limit" } }, message: "A reading is at most the limit." },
    },
  },
  run: { call: "runProgram" },
})
