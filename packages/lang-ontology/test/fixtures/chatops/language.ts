// The ontology-only language of design 5.5: no forms, three object types and one guarded action.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1,
  name: "chatops",
  extension: ".chat",
  codes: "CH",
  runtime: { module: "chatops", dev: "./src/index.vibe" },
  enums: { Role: ["user", "assistant"] },
  forms: {},
  ontology: {
    objects: {
      Provider: { key: "id", fields: { id: { type: "string", required: true }, model: { type: "string", required: true } } },
      Thread: { key: "id", title: "title", fields: { id: { type: "string", required: true }, title: { type: "string" }, provider: { type: "Provider", required: true } } },
      Turn: { key: "id", fields: { id: { type: "string", required: true }, thread: { type: "Thread", required: true }, role: { type: "Role", required: true }, text: { type: "string", required: true } } },
    },
    actions: {
      sendTurn: {
        on: "Turn", tier: "compensable", capabilities: ["model:call:*"],
        allowedWhen: [{ code: "CH2101", at: "role", require: { path: "role", equals: "user" }, message: "Only a user turn is sent to the provider." }],
      },
    },
  },
})
