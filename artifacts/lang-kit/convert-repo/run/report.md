# chatops: a language for <repo>/.smithers/flows/convert-repo/test/fixtures/chat-client

Declare support threads and the turns sent to a model provider.

A durable conversion flow read the repository, drafted its ontology, gated the draft, scaffolded the language, ported the slice "threads" and verified it. This is the pull request body; the explainer page the language's build generated is `explainer.html` beside it.

## Before

- 4 files; 4 types, 1 schema, 1 service, 1 error, 2 functions exported (.vibe read with vibelang --estree; .ts with an export-line pass).
- Entry points: `src/threads.ts` (main).
- `node --test test/*.test.mjs` exited 0 before any change, over 1 test file.

The slice "threads" in the code:

| Kind | Name | Where |
| --- | --- | --- |
| schema | `StoredThread` | src/store.vibe:3 |
| service | `ThreadStore` | src/store.vibe:9 |
| type | `Role` | src/threads.ts:3 |
| type | `Provider` | src/threads.ts:5 |
| type | `Thread` | src/threads.ts:10 |
| type | `Turn` | src/threads.ts:16 |
| error | `TurnRejected` | src/threads.ts:23 |
| function | `sendTurn` | src/threads.ts:26 |

## After

- Language `chatops`, files `*.chat`, rule codes `CH`: 3 forms (provider, thread, turn), 3 object types, 2 links, 1 action, 1 rule.
- Ontology accepted on draft 2 of at most 3; rejected drafts: 1 (LK0302, LK0308).
- Slice ported on attempt 1: `node --test test/*.test.mjs` still exits 0 and 1 of 1 test files are byte for byte unchanged.
- Verified with the language's own scripts: `build` exit 0, `test` exit 0.
- Recorded: skipped: jj is not installed on this host; Record commits to a bookmark with jj.

`examples/support.chat`:

```chatops
// The support slice of the chat client: one provider, one thread and the user's first turn.

provider Scripted {
  model "scripted-echo"
}

thread Billing {
  title "Billing help"
  via Scripted
}

turn Opening {
  in Billing
  role user
  text "My invoice shows the wrong month."
}
```

Last lines of the test script:

```
ok   examples/support.chat
test: 1 golden passed, 0 failed; 0 extension steps passed, 0 failed.
generated/skills/chatops/SKILL.md: 4 blocks ok, 0 failed, 0 not checked, 736 tokens
health chatops: passing; 8 claims checked; corpus 0 (0 ok, 0 gaps, 0 pending, 0 failing)
```

This flow commits to a bookmark and never pushes; the pull request is opened from that bookmark.
