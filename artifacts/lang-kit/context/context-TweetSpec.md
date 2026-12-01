# context --focus TweetSpec --budget 600 (tweet fixture)

Produced by `node scripts/lang-kit/proof/context.mjs`, which ran
`vibe-lang context --focus TweetSpec --budget 600` in `packages/lang-cli/test/fixtures/tweet` (exit 0).
The slice below is the command's stdout, byte for byte.

```text
context TweetSpec (type) in tweet-fixture cb9ddb240fee, budget 600 tokens

type TweetSpec (form tweet: tweet, thread; key name): One post (tweet) or a chain of self-replies (thread) composed from a thought.
  thought: { key: false, type: "Thought", required: true }
  voice: { type: "Voice", default: { const: "DEFAULT_VOICE" } }
  format: { type: "Format", default: { keyword: { tweet: "single", thread: "thread" } } }  // Format: single | thread | long
  max: { type: "int", default: { when: { format: "long" }, then: 25000, else: 280 } }
  variants: { type: "int", default: 6 }
  rubric: { type: "Rubric", default: { const: "DEFAULT_RUBRIC" } }
  model: { type: "string", default: { const: "DEFAULT_MODEL" } }
  search: { type: "SearchSource", list: true, default: [] }  // SearchSource: x | web
  posts: { type: "int" }
  stages: { type: "Stage", list: true }  // Stage: draft | lint | judge | humanize | gate
rule FitsFormat (TW2101) on TweetSpec: format == "long" or max <= 280. A single post or thread post holds at most 280 characters; only `format long` goes to 25000. Because: X rejects longer posts unless the post is long-form.
link TweetSpec.thought -> Thought (required): Thought { text: string, context?: string }
link TweetSpec.voice -> Voice: Voice { handle?: string, about: string, soundsLike?: string, never: string[], examples: string[] }
link TweetSpec.rubric -> Rubric: Rubric { gates: (<dimension: Dimension> >=|<= <value: number>)[] }
action publish on Scheduled (via Scheduled.spec; tier irreversible; capabilities net:post:https://api.x.com/**): Put the post on X at its instant.
  allowed when TW2201: spec.rubric.gates some (dimension == "slop" and op == "<="). Publish is allowed only when the rubric caps `slop`.
  allowed when TW2203: spec.stages is absent or spec.stages includes "gate". A scheduled post must run the gate stage.
  also TW2202 on other fields

omitted: 10 items (signature:TweetSpec, signature:compose, inverse-link:Scheduled.spec, instance:B, instance:Post, instance:Short, instance:LaunchThread, instance:ParkingLines, instance:CacheDelete, synopsis:tweet)
```
