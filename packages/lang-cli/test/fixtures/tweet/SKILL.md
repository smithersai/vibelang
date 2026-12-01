---
name: fucorytweetlang
description: Write, run and schedule posts on X with fucorytweetlang, a VibeLang superset. Use for any .tweet file, for turning a shower thought into a post, for linting a draft against the anti-slop rules, or for scheduling and publishing posts.
---

# fucorytweetlang

You are using fucorytweetlang, a small language and CLI for composing posts on X that do not read as machine-written. It is VibeLang (Effect in TypeScript syntax) plus six declaration forms. A `.tweet` file lowers to a `.vibe` file; the runtime drafts with Grok, lints deterministically, judges against a rubric, rewrites in the author's voice, and only then lets a post into the schedule. Nothing is posted unless a command is run with `--live`.

## Setup

```sh
npm install fucorytweetlang        # or: bun add fucorytweetlang
export XAI_API_KEY=...             # Grok, from console.x.ai
export X_ACCESS_TOKEN=...          # only for --live: OAuth 2.0 user token with tweet.read tweet.write users.read offline.access
export X_HANDLE=yourhandle         # only for the URLs printed after posting
```

Check the install with `npx fucorytweetlang help`.

## Start with the person's own posts

The voice is the biggest lever against slop, and the best voice comes from their real posts. Ask for the X archive (Settings → Your account → Download an archive of your data; it arrives as a zip within a day) or an `X_ACCESS_TOKEN`, then:

```sh
npx fucorytweetlang tweets import ~/Downloads/twitter-2026-11-30.zip --handle theirhandle   # or data/tweets.js, or the folder
npx fucorytweetlang tweets pull --limit 1000                                                 # the API route instead
npx fucorytweetlang tweets stats                                                             # what came in, and the ten best posts
npx fucorytweetlang voice derive --name Will                                                 # Grok writes about / sounds like / never from the evidence
```

`voice derive` saves the voice into the workspace (`.fucory/workspace.json`), so `draft` and the deck use it without `--voice` (and attach the corpus's best posts as examples automatically).

## The deck

`npx fucorytweetlang deck` serves a dashboard at http://127.0.0.1:4040 (pass `--host` or `--port` to override). Columns: thoughts, drafts (text, seven scores, lint issues, verdict, fix, regenerate, edit, schedule, post), schedule, and the person's own posts by engagement. The agent panel edits the voice, the settings (model, variants, format, search, rubric gates) and the three system prompt templates (`{{voice}}`, `{{rules}}`, `{{format}}`, `{{banned}}`, `{{limit}}`, `{{dimensions}}`, `{{gate}}`), with regenerate to compare. Point the person at it when they want to steer the prompts themselves. Start it with `--live` only when they want the Post buttons to be real.

## The fastest path: shower thought to post

```sh
npx fucorytweetlang draft "parking lots are the only place where everyone agrees the lines are the law" \
  --voice voice.json --variants 6 --max 240
```

The output is the best candidate, its angle, weighted length, the judge's scores (specificity, hook, insight, voice, clarity, slop, overall, each 1 to 5), the verdict, one fix, and whether it passed the gate. Exit code 0 means it passed, 2 means it did not. Read the `fix` line and the lint lines; rerun with `--context "<what the thought is really about>"` or edit the voice when the drafts miss. Add `--thread 4` for a thread, `--long` for a Premium long post, `--search x` to let Grok read what is being said on X first, `--json` for the full result.

A voice file is JSON with this shape. Always give the author's own past posts as `examples`; they are the single biggest lever against slop.

```json
{
  "name": "Will",
  "handle": "@fucory",
  "about": "Builds compilers and developer tools. Posts about what he shipped, measured or broke this week.",
  "soundsLike": "a senior engineer talking to peers, lowercase, dry, specific",
  "never": ["hashtags", "emoji", "engagement bait", "announcement voice"],
  "examples": ["spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."]
}
```

## The language

A `.tweet` file is a VibeLang module. These six forms are added; everything else is VibeLang and passes through. Statements inside a body end at a newline or `;`. Strings in bodies and inline headers (`thought`, `tweet`, `thread`) may use double, single or backtick quotes.

```tweet
voice Will {
  handle "@fucory"
  about "Builds compilers and developer tools."
  sounds like "a senior engineer talking to peers, lowercase, dry, specific"
  never "hashtags", "emoji", "engagement bait"
  example "spent 3 weeks making the compiler 40% faster. 38 of those points came from deleting one cache."
  example "every DSL is a confession about what the team couldn't agree on in plain code."
}

thought Parking {
  "parking lots are the only place where everyone agrees that the lines are the law"
  context "probably about conventions beating enforcement"
}

rubric Strict {
  specificity >= 4
  hook >= 4
  slop <= 1
  overall >= 4
}

tweet ParkingLines from Parking {
  voice Will            // a voice name; omitted means a plain engineer voice
  format single         // single | thread | long
  max 240               // weighted characters, default 280 (25000 for long)
  variants 6            // candidates Grok drafts, default 6
  rubric Strict         // default: specificity >= 4, hook >= 4, slop <= 1, overall >= 4
  model "grok-4.7"      // default grok-4.7; grok-4.3 is the cheap fast one
  search x              // x, web, or both; default none
  stages draft, lint, judge, humanize, gate   // default: all five, in this order
}

thread Launch "an inline thought works too" {
  voice Will
  posts 4
}

schedule Tuesday {
  post ParkingLines
  at "2026-12-02 09:00 America/Los_Angeles"   // or an ISO instant with an offset
}
```

Each form lowers to one typed constant: `voice` to `Voice`, `thought` to `Thought`, `rubric` to `Rubric`, `tweet` and `thread` to `TweetSpec`, `schedule` to `Scheduled`. Lowered lines keep their source line numbers, so a compiler diagnostic on line 12 means line 12 of the `.tweet` file. Because the constants are plain VibeLang values, a program can also `import { compose, live } from "fucorytweetlang"` and write its own `main`.

## Commands

```sh
fucorytweetlang compile <file.tweet> [--out <file.vibe>] [--runtime <module>]   # lower only
fucorytweetlang run <file.tweet> [--only Name] [--schedule] [--json] [--runtime <module>] [--live]
fucorytweetlang draft "<thought>" [--voice v.json] [--variants 6] [--max 280] [--thread 4] [--long] [--model grok-4.7] [--search x,web] [--context "..."] [--name Name] [--json]
fucorytweetlang lint "<text>" [--max 280] [--allow-links]                       # exit 1 on errors
fucorytweetlang schedule add --at "<when>" "<post>" ["<post 2>" ...] [--name Name] [--force]
fucorytweetlang schedule list
fucorytweetlang schedule cancel <id>
fucorytweetlang publish-due [--live]
fucorytweetlang daemon [--every 60] [--live]
fucorytweetlang post "<post>" ["<post 2>" ...] [--force] [--live]
fucorytweetlang tweets import <data/tweets.js | archive.zip | folder> [--handle you]
fucorytweetlang tweets pull [--limit 1000] | stats
fucorytweetlang voice derive [--name Will] [--examples 12] [--out voice.json] | show
fucorytweetlang deck [--host 127.0.0.1] [--port 4040] [--live]
fucorytweetlang prompt                                                          # prints this file
```

`run` composes every `tweet` and `thread` the file exports and prints each result. With `--schedule` it also enqueues every `schedule` whose tweet passed the gate. State lives in `.fucory/` (`--store <path>`, `--workspace <path>`, `--corpus <path>` to move each file). `publish-due` posts everything whose instant has passed; run it from cron, launchd, a Claude Code routine, or keep `daemon` running. Several posts given to `schedule add` or `post` become a thread of self-replies.

Without `--live`, posting prints `[dry-run]` and nothing leaves the machine. Always do a dry run first and show the person the text before adding `--live`.

## How to work

1. Get their posts in first (`tweets import` or `tweets pull`), then `voice derive`. If they have no archive yet, ask for three to five real posts and write the voice by hand.
2. Get the thought in the person's words. Do not polish it; the pipeline needs the raw idea.
3. `draft` it. Read the scorecard, not just the text. If `slop` is above 1 or `specificity` below 4, the drafts lack a concrete anchor: ask the person for the number, the name, the thing that actually happened, and pass it as `--context`.
4. `lint` any text a person hands you before scheduling it. Fix every `error`; weigh each `warning`.
5. Schedule for when the audience is awake. Tuesday to Thursday mornings in the audience's zone do best in the data; weekend evenings do worst. Write the instant with an IANA zone.
6. Show the person the exact text and time, then `publish-due --live` or `post --live` only when they say so.

## What the linter and judge enforce

The craft rules, from the research in docs/craft.md:

- The first line is the whole hook. The surprising claim goes in the first clause. No "here's the thing", no "hot take:", no "so,".
- One idea per post. Specific nouns, numbers and names; no "experts say", no "studies show".
- Spoken register. Short words the author would say to a friend. No delve, leverage, robust, tapestry, landscape, unlock, elevate, seamless.
- End on the strongest line. Never on a question, a moral, a summary or a call to action. Soliciting engagement ("agree?", "RT if", "thoughts?") is ranked down by X and fails the linter.
- No hashtags, emoji, em dashes, markdown, curly quotes, thread markers ("1/", the thread emoji), or "it's not X, it's Y".
- No link in the body. Link posts get near-zero median engagement for non-Premium accounts and cost 13x more to post through the API. Put the link in the first reply.
- Threads: 3 to 7 posts, the first one stands alone. Long posts only when the idea needs the room and will be read to the end.

## Don'ts

- Do not post, or run anything with `--live`, without showing the person the exact text first.
- Do not pass `--force` to skip the linter unless the person asked for exactly that text.
- Do not reply to or quote other people's posts through this tool; the X API blocks programmatic replies to others on self-serve tiers, and quote posts need an Enterprise plan.
- Do not put secrets in a `.tweet` file. Keys come from the environment.
