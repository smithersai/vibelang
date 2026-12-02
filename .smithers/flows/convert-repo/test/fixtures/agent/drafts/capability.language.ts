// A draft that validates but fails `vibe-lang check`: its capability pattern is not one of the VIP-58 vocabulary.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "chatops", extension: ".chat", codes: "CH", runtime: { module: "chatops" },
  forms: {},
  ontology: {
    objects: {
      Turn: { key: "id", fields: { id: { type: "string", required: true }, text: { type: "string", required: true } } },
    },
    actions: {
      sendTurn: { on: "Turn", tier: "compensable", capabilities: ["send everything"] },
    },
  },
})
