// A port the PortSlice gate refuses: it checks, but it moves sendTurn to another tier with other capabilities, so it no
// longer keeps the ontology the gate accepted.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "chatops", extension: ".chat", codes: "CH",
  doc: "Declare providers, threads and turns of a chat client.",
  runtime: { module: "chatops", dev: "./src/index.vibe" },
  enums: { Role: ["user", "assistant"] },
  forms: {
    provider: { type: "Provider", doc: "A model provider.", fields: { model: { type: "string", required: true, doc: "The model the provider calls." } } },
    thread: { type: "Thread", doc: "A conversation.", fields: { title: { type: "string", doc: "What the thread is about." }, provider: { key: "via", type: "Provider", required: true, doc: "The provider that answers." } } },
    turn: { type: "Turn", doc: "One message in a thread.", fields: { thread: { key: "in", type: "Thread", required: true, doc: "The thread it belongs to." }, role: { type: "Role", required: true, doc: "Who speaks." }, text: { type: "string", required: true, doc: "What is said." } } },
  },
  ontology: {
    actions: {
      sendTurn: {
        on: "Turn", tier: "irreversible", capabilities: ["net:post:https://api.example.com/**"],
        allowedWhen: [{ code: "CH2101", at: "role", require: { path: "role", equals: "user" }, message: "Only a user turn is sent to the provider." }],
      },
    },
  },
})
