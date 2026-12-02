# tweet-fixture

A friend joked on X that a DSL composed my tweet. This repository makes the joke true.

tweet-fixture is a superset of [VibeLang](https://vibelang.sh) for composing posts on X. A `.tweet` file is a VibeLang module plus six declaration forms: `voice`, `thought`, `rubric`, `tweet`, `thread` and `schedule`. The compiler lowers them to typed VibeLang constants. The runtime turns a shower thought into drafts with [Grok](https://docs.x.ai), drops the ones that trip a deterministic anti-slop linter, has Grok judge the rest against a rubric, rewrites the winner in your voice, and only lets a post into the schedule if it passes the gate. [Smithers](https://github.com/smithersai/smithers) flows make the whole thing a durable workflow. Nothing is posted unless you say `--live`.

```tweet
voice Will {
  handle "@fucory"
  about "Builds compilers and developer tools. Posts about what he shipped, measured or broke this week."
  sounds like "a senior engineer talking to peers, lowercase, dry, specific"
  never "hashtags", "emoji", "engagement bait"
  example "spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."
}

thought Parking {
  "parking lots are the only place where everyone agrees that the lines are the law"
}

tweet ParkingLines from Parking {
  voice Will
  max 240
  variants 6
}

schedule Tuesday {
  post ParkingLines
  at "2026-12-02 09:00 America/Los_Angeles"
}
```

```sh
tweet-fixture run parking.tweet --schedule    # compose, score, enqueue if it passes
tweet-fixture publish-due --live              # from cron, when the time comes
```

> **Status.** v0. VibeLang itself is alpha and will change in breaking ways; so will this. The pipeline, linter and compiler are tested; the live Grok and X calls follow the current documentation and are not covered by tests.

## Evidence

[docs/evidence](docs/evidence/README.md) has a recording of the CLI and a recording of the deck in Chrome, with screenshots, plus the test and check output and the commands to reproduce them. The model in the recordings is `scripts/mock-xai.mjs`, a local stand-in for the xAI Responses API, so they prove the plumbing rather than Grok's writing.

![The deck](docs/evidence/06-scheduled.png)

## For agents

The way to use tweet-fixture is to hand your coding agent the prompt and let it learn the language:

```sh
npx tweet-fixture prompt | pbcopy     # or read SKILL.md
```

The pieces fit together like this:

```
your X archive ──tweets import──▶ corpus ──voice derive──▶ voice ─┐
                                                                  ▼
shower thought ──▶ draft ──▶ lint ──▶ judge ──▶ humanize ──▶ gate ──▶ schedule ──▶ publish-due
                 (Grok)   (rules)   (Grok)     (Grok)    (rubric)   (.fucory)     (X API)
                                      ▲
                       deck: edit voice, prompts, settings; regenerate
```

[SKILL.md](SKILL.md) teaches the forms, the commands, the workflow (thought, voice, draft, read the scorecard, lint, schedule, show the person, then `--live`), and the rules the linter and judge enforce. Claude Code, Codex, Cursor and friends can take it as a skill file as is.

## Install

```sh
bun add tweet-fixture      # or npm install tweet-fixture
export XAI_API_KEY=...        # Grok, from console.x.ai
```

For posting: `X_ACCESS_TOKEN` (an OAuth 2.0 user token with `tweet.read tweet.write users.read offline.access`) and `X_HANDLE` for the printed URLs. Node 22.22 or 24.11 and later.

## What you get

**A language.** Six forms that lower to exact VibeLang, line for line, so `vibe` diagnostics point at your `.tweet` lines. See [docs/language.md](docs/language.md). Because the lowered values are plain constants, a `.tweet` file can also write its own `main` in VibeLang and use `compose`, `enqueue` and the rest directly ([examples/with-main.tweet](examples/with-main.tweet)).

**A pipeline.** `draft`, `lint`, `judge`, `humanize`, `gate`. Grok drafts N candidates as structured JSON in your voice. The linter applies 25 deterministic rules nobody should have to argue about again: hashtags, "here's the thing", em dashes, "it's not X, it's Y", engagement bait, thread markers, announcement voice, model vocabulary, links in the body, and so on, each with the reason. The judge scores seven dimensions 1 to 5 (specificity, hook, insight, voice, clarity, slop, overall) and names one fix. The winner gets one careful rewrite, is re-linted and re-judged, and the rubric decides. [docs/craft.md](docs/craft.md) has the research every rule is built on: the open-sourced X ranking weights, Buffer's 18.8M-post studies, Paul Graham, Julian Shapiro, Nicolas Cole, Visakan Veerasamy, and Wikipedia's catalogue of machine tells.

**Your posts as data.** `tweets import` reads `data/tweets.js` from your X archive (or the zip, or the unzipped folder); `tweets pull` reads your timeline through the X API. The corpus is scored by engagement, filtered to posts worth imitating (original, no link, clean under the linter), and feeds the voice: `voice derive` has Grok write `about`, `sounds like` and `never` from your best posts, which also become the examples the drafter imitates and the judge scores against.

**The deck.** `tweet-fixture deck` serves a dashboard at `127.0.0.1:4040`: TweetDeck columns for thoughts, drafts with scorecards and lint, the schedule, and your own posts by engagement, plus an agent panel where the voice, the settings (model, variants, format, search, rubric gates) and the three system prompt templates are editable. Change a prompt, hit regenerate, compare. Import the archive by picking the file in the browser. Nothing posts unless the deck was started with `--live`.

**Scheduling.** X has no scheduling API, so tweet-fixture keeps the queue in `.fucory/schedule.json`. `schedule add`, `schedule list`, `schedule cancel`, `publish-due` and `daemon` run it. Threads are chains of self-replies.

**Smithers flows.** `ComposeFlow`, `ScheduleFlow` and `PublishDueFlow` in [src/flows/Flows.ts](src/flows/Flows.ts) wrap the runtime as journaled actions on a Smithers engine, so a run is resumable and every step is cached by payload. Import them from `tweet-fixture/flows`.

**A CLI.**

```
tweet-fixture compile <file.tweet> [--out <file.vibe>] [--runtime <module>]
tweet-fixture run <file.tweet> [--only Name] [--schedule] [--json] [--runtime <module>] [--live]
tweet-fixture draft "<thought>" [--voice v.json] [--variants 6] [--max 280] [--thread 4] [--long] [--model grok-4.7] [--search x,web] [--context "..."] [--name Name] [--json]
tweet-fixture lint "<text>" [--max 280] [--allow-links]
tweet-fixture schedule add --at "<when>" "<post>" ["<post 2>" ...] [--name Name] [--force]
tweet-fixture schedule list | cancel <id>
tweet-fixture publish-due [--live]
tweet-fixture daemon [--every 60] [--live]
tweet-fixture post "<post>" ["<post 2>" ...] [--force] [--live]
tweet-fixture tweets import <data/tweets.js | archive.zip | folder> [--handle you]
tweet-fixture tweets pull [--limit 1000]
tweet-fixture tweets stats
tweet-fixture voice derive [--name Will] [--examples 12] [--out voice.json] | show
tweet-fixture deck [--host 127.0.0.1] [--port 4040] [--live]
tweet-fixture prompt
```

## Why Grok

Grok is the one frontier model that can read X while it works: the Responses API's `x_search` server-side tool. `search x` in a `tweet` turns it on, so the drafts know what is being said about the topic today. `grok-4.7` is the default; `model "grok-4.3"` is the cheap, fast one. The client is a hundred lines over Effect's `HttpClient` with structured outputs, so another provider is a layer away.

## How it is built

- The compiler, runtime and CLI are written in VibeLang. Effect services for everything that touches the host, typed errors everywhere, `.ts` only for the two host calls no service covers.
- Effect 4.1.1, pinned because the Smithers packages require it exactly.
- Tests run with `@effect/vitest` through `vibelang-vite`, with a scripted model and a recording poster. No test calls xAI or X.

```sh
bun install
bun run build       # vibe
bun run test        # vitest
bun run check       # format and lint
bun run examples    # lower and type-check examples/*.tweet
```

## Why a language

VibeLang exists so that a company's domain can have syntax: a readable surface, a compiler that checks it, and Effect underneath. tweet-fixture is that idea applied to the smallest domain with real rules, as a demonstration and a joke that works. If you want one for your domain, that is what [Smithers](https://github.com/smithersai/smithers) does for a living.

## License

[MIT](LICENSE).
