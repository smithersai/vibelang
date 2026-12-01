// The shared tweet fixture language (design 5.3): fucorytweetlang's six keywords, renamed tweet-fixture.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1,
  name: "tweet-fixture",
  extension: ".tweet",
  doc: "Compose, judge and schedule posts on X from shower thoughts.",
  codes: "TW",
  runtime: { module: "tweet-fixture", dev: "./src/index.vibe" },
  exportAll: true,
  enums: {
    Dimension: ["specificity", "hook", "insight", "voice", "clarity", "slop", "overall"],
    Format: ["single", "thread", "long"],
    SearchSource: ["x", "web"],
    Stage: ["draft", "lint", "judge", "humanize", "gate"],
  },
  forms: {
    voice: {
      type: "Voice",
      doc: "Who is talking. The model drafts as this person.",
      fields: {
        handle: { type: "string" },
        about: { type: "string", required: true },
        soundsLike: { key: "sounds like", type: "string" },
        never: { type: "string", list: true, repeat: true, default: [] },
        examples: { key: ["example", "examples"], type: "string", list: true, repeat: true, default: [] },
      },
    },
    thought: {
      type: "Thought",
      doc: "The raw input: a shower thought.",
      header: { inline: "text" },
      positional: "text",
      body: "optional",
      fields: {
        text: { type: "string", required: true },
        context: { type: "string" },
      },
    },
    rubric: {
      type: "Rubric",
      doc: "Score gates a draft must meet.",
      fields: {
        gates: {
          key: false, repeat: true, default: [],
          pattern: [
            { name: "dimension", type: "Dimension" },
            { name: "op", type: [">=", "<="] },
            { name: "value", type: "number" },
          ],
          error: "A gate is `<dimension> >= n` or `<dimension> <= n`.",
        },
      },
    },
    tweet: {
      keywords: ["tweet", "thread"],
      type: "TweetSpec",
      doc: "One post (tweet) or a chain of self-replies (thread) composed from a thought.",
      header: { from: "thought", inline: "thought" },
      fields: {
        thought: { key: false, type: "Thought", required: true },
        voice: { type: "Voice", default: { const: "DEFAULT_VOICE" } },
        format: { type: "Format", default: { keyword: { tweet: "single", thread: "thread" } } },
        max: { type: "int", default: { when: { format: "long" }, then: 25000, else: 280 } },
        variants: { type: "int", default: 6 },
        rubric: { type: "Rubric", default: { const: "DEFAULT_RUBRIC" } },
        model: { type: "string", default: { const: "DEFAULT_MODEL" } },
        search: { type: "SearchSource", list: true, default: [] },
        posts: { type: "int" },
        stages: { type: "Stage", list: true },
      },
    },
    schedule: {
      type: "Scheduled",
      doc: "Post a spec at an instant.",
      fields: {
        spec: { key: ["post", "tweet", "thread"], type: "TweetSpec", required: true },
        at: { type: "string", required: true },
      },
    },
  },
  ontology: {
    rules: {
      FitsFormat: {
        on: "TweetSpec", code: "TW2101", at: "max",
        require: { any: [{ path: "format", equals: "long" }, { path: "max", lte: 280 }] },
        message: "A single post or thread post holds at most 280 characters; only `format long` goes to 25000.",
        because: "X rejects longer posts unless the post is long-form.",
      },
    },
    actions: {
      publish: {
        on: "Scheduled",
        doc: "Put the post on X at its instant.",
        tier: "irreversible",
        capabilities: ["net:post:https://api.x.com/**"],
        allowedWhen: [
          {
            code: "TW2201", at: "spec",
            require: { path: "spec.rubric.gates", some: { all: [{ path: "dimension", equals: "slop" }, { path: "op", equals: "<=" }] } },
            message: "Publish is allowed only when the rubric caps `slop`.",
            because: "A scheduled post publishes unattended, so the slop gate is the last check.",
          },
          {
            code: "TW2202", at: "at",
            require: { path: "at", matches: "^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} \\S+$" },
            message: "`at` is a date and time such as \"2026-12-02 09:00 America/Los_Angeles\".",
          },
          {
            code: "TW2203", at: "spec",
            require: { any: [{ path: "spec.stages", exists: false }, { path: "spec.stages", includes: "gate" }] },
            message: "A scheduled post must run the gate stage.",
          },
        ],
      },
    },
  },
  run: {
    call: "runProgram",
    provide: "live",
    options: { only: "string", schedule: "boolean", json: "boolean" },
    provideOptions: { dryRun: { flag: "live", type: "boolean", negate: true }, storePath: { flag: "store", type: "string" } },
    effects: ["Grok", "Poster"],
  },
  skill: {
    budget: 1800,
    donts: ["Do not write `never hashtags`; list items are quoted strings."],
    examples: { voice: "examples/shower-thought.tweet#Will", schedule: "examples/launch-thread.tweet#LaunchTuesday" },
  },
  cli: {
    bin: "tweet-fixture",
    commands: {
      draft: { summary: "Draft posts from a thought given on the command line.", flags: ["voice", "variants", "max", "thread", "long", "model", "search", "context", "name", "json"] },
      lint: { summary: "Lint one post.", flags: ["max", "allow-links"] },
      schedule: { summary: "Manage the local schedule queue.", subcommands: ["add", "list", "cancel"], flags: ["at", "name", "force"] },
      "publish-due": { summary: "Publish every scheduled post that is due.", flags: ["live"] },
      daemon: { summary: "Run publish-due on an interval.", flags: ["every", "live"] },
      post: { summary: "Post now.", flags: ["force", "live"] },
      tweets: { summary: "Import, pull or summarise past posts.", subcommands: ["import", "pull", "stats"], flags: ["handle", "limit"] },
      voice: { summary: "Derive or show a voice.", subcommands: ["derive", "show"], flags: ["name", "examples", "out"] },
      deck: { summary: "Serve the review deck.", flags: ["host", "port", "live"] },
      prompt: { summary: "Print the skill." },
    },
  },
})
