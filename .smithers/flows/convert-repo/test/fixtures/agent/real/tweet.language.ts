// The ontology-only draft for fucorytweetlang (the real repository): thoughts, voices, tweet specs and scheduled
// posts, the 280-character rule and the publish action. The port is the kit's tweet fixture, which keeps all of it.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1, name: "tweet-fixture", extension: ".tweet", codes: "TW", runtime: { module: "tweet-fixture" },
  doc: "Compose, judge and schedule posts on X from shower thoughts.",
  enums: { Format: ["single", "thread", "long"] },
  forms: {},
  ontology: {
    objects: {
      Thought: { key: "name", fields: { name: { type: "string", required: true }, text: { type: "string", required: true }, context: { type: "string" } } },
      Voice: { key: "name", fields: { name: { type: "string", required: true }, handle: { type: "string" }, about: { type: "string", required: true } } },
      TweetSpec: { key: "name", fields: { name: { type: "string", required: true }, thought: { type: "Thought", required: true }, voice: { type: "Voice" }, format: { type: "Format" }, max: { type: "int" } } },
      Scheduled: { key: "name", fields: { name: { type: "string", required: true }, spec: { type: "TweetSpec", required: true }, at: { type: "string", required: true } } },
    },
    rules: {
      FitsFormat: {
        on: "TweetSpec", code: "TW2101", at: "max",
        require: { any: [{ path: "format", equals: "long" }, { path: "max", lte: 280 }] },
        message: "A single post or thread post holds at most 280 characters; only `format long` goes to 25000.",
      },
    },
    actions: {
      publish: {
        on: "Scheduled", tier: "irreversible", capabilities: ["net:post:https://api.x.com/**"],
        allowedWhen: [{ code: "TW2202", at: "at", require: { path: "at", matches: "^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} \\S+$" }, message: "`at` is a date and time such as \"2026-12-02 09:00 America/Los_Angeles\"." }],
      },
    },
  },
})
