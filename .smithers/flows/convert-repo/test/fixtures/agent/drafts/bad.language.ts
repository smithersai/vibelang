// A draft the gate rejects: a field names a type that does not exist, and a rule code is outside the prefix.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "chatops", extension: ".chat", codes: "CH", runtime: { module: "chatops" },
  enums: { Role: ["user", "assistant"] },
  forms: {},
  ontology: {
    objects: {
      Thread: { key: "id", fields: { id: { type: "string", required: true }, provider: { type: "Provider", required: true } } },
      Turn: { key: "id", fields: { id: { type: "string", required: true }, thread: { type: "Thread", required: true }, role: { type: "Role", required: true } } },
    },
    actions: {
      sendTurn: {
        on: "Turn", tier: "compensable", capabilities: ["model:call:*"],
        allowedWhen: [{ code: "XX2101", at: "role", require: { path: "role", equals: "user" }, message: "Only a user turn is sent to the provider." }],
      },
    },
  },
})
