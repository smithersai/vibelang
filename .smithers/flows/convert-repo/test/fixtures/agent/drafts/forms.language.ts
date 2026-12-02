// A draft the gate rejects although it is a valid definition: DraftOntology writes no surface forms.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "chatops", extension: ".chat", codes: "CH", runtime: { module: "chatops" },
  forms: {
    thread: { type: "Thread", fields: { title: { type: "string" } } },
  },
})
