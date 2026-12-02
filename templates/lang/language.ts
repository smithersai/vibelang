// The definition of the __LANG__ language: one form, one enum, one action with a rule, the run entry and the bin.
// `vibe-lang build` turns it into generated/ (the grammars, the editors, the SKILL, the explainer and playground).
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1,
  name: "__LANG__",
  extension: ".__EXT__",
  doc: "Greet people by name, in the tone you choose.",
  codes: "GR",
  runtime: { module: "__LANG__", dev: "./src/index.vibe" },
  // A fixed namespace keeps the lowered text, and so the committed goldens, the same whatever the language is called.
  prelude: { namespace: "__lang" },
  enums: {
    Tone: ["warm", "formal", "brief"],
  },
  forms: {
    greeting: {
      keywords: ["greet"],
      type: "Greeting",
      doc: "Someone to greet, and how.",
      fields: {
        who: { type: "string", required: true, doc: "The name to greet." },
        tone: { type: "Tone", default: "warm", doc: "How the greeting sounds." },
        times: { type: "int", default: 1, doc: "How many times to say it." },
      },
    },
  },
  ontology: {
    actions: {
      send: {
        on: "Greeting",
        doc: "Say the greeting through the Greeter service.",
        allowedWhen: [
          {
            code: "GR2001",
            at: "times",
            require: { path: "times", lte: 3 },
            message: "A greeting is said at most 3 times.",
            because: "Saying it more often stops being friendly.",
          },
        ],
      },
    },
  },
  run: {
    call: "runProgram",
    provide: "live",
    options: { only: "string" },
    effects: ["Greeter"],
  },
  cli: { bin: "__LANG__" },
})
