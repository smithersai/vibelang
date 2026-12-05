# Agent loop

A code reviewer that remembers. `review(path)` runs `Experimental.Agent.run`:
each turn the model writes a short JavaScript cell, the cell runs in a
sandbox, and it reaches the world only through the tools it was handed. The
run ends when a cell calls `done(answer)` with an answer the `Review` schema
decodes.

The reviewer is handed two toolkits, joined with `Experimental.Tools.merge`:

- `Experimental.Tools.readOnly`: read, list and search files. No write, no shell.
- `Experimental.Memory.tools("agent-reviewer")`: `remember` and `recall`, bound to one memory bank.

`teach` writes a convention into that bank with `Experimental.Memory.remember`,
and the next review recalls it.

It needs `vibelang-runtime` 0.0.16 or later: `Experimental.Tools.merge` is new
in that release, and with 0.0.15 the build stops at `Tools.merge` (TS2339).
`package.json` pins the version this repository is at, as every example does.
From this directory, with `vibelang` on `PATH`:

```sh
bun install
bun run build
bun run start
bun run test
```

`bun run start` reviews `fixtures/counter.js` twice: once with an empty
memory, and once after the reviewer is taught that the team never uses `var`.
Run it from this directory so the fixture path resolves.

## The model

The model is a requirement of `review`, chosen where the program is run.

- With `AGENT_SEAT` set, `src/entry.vibe` provides
  `Experimental.Model.use(seat)`. A seat is `provider:modelId`, such as
  `anthropic:claude-sonnet-5-5`; its key comes from the provider's config
  variable (`ANTHROPIC_API_KEY`), never from the program.
- Without it, and in the tests, `src/scripted.vibe` provides a model with no
  network that answers each turn with the next cell of a script. Everything
  after the model is real: the sandbox, the tools, the file system and the
  memory store.

Memory here is `Experimental.Memory.test`, which lasts as long as the process.
Replace it with `Experimental.Memory.sqlite({ filename: ".vibe/memory.db" })`
and the reviewer keeps what it learned between runs.

Features: `Experimental.Agent.run` with a typed `output`, `Experimental.Tools`,
`Experimental.Memory` (`vibe.experimental: ["builtins"]`), `Experimental.Model`,
and a `LanguageModel` written in `.vibe` for tests.
