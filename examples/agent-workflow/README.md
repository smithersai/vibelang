# Durable agent workflow

One `AgentRun` workflow with three tasks before an irreversible fourth, a retry, a durable
timer and a signal wait:

```text
Outline ──► Research ──► Durable.sleep ──► Draft ──► reviewed.wait() ──► Publish
            fails once,   parks: timer               parks: event         irreversible,
            retried                                  woken by a send      runs once
```

From this directory, with `vibelang` on `PATH`:

```sh
bun install
bun run build
bun run start        # the whole story in one process, on the in-memory engine
bun run test         # kills the process twice with SIGKILL and resumes it
```

## Kill it and resume it

`run` keeps its runs in one SQLite file, `.agent-workflow/runs.db`, through
`Experimental.Durable.layerSql`. Each attempt of `Outline`, `Research` and `Draft` appends
one line to `.agent-workflow/effects.log`, so you can count how often it really ran.
`Publish` writes one file per publication under `.agent-workflow/published/`.

```sh
node dist/entry.js run "write the release notes"      # press Ctrl-C at "waiting: timer until …"
node dist/entry.js run "write the release notes"      # resumes; press Ctrl-C at "waiting: event reviewed"
node dist/entry.js journal "write the release notes"  # every recorded step and the timer's wake time
node dist/entry.js approve "write the release notes" grace   # another process delivers the signal
node dist/entry.js run "write the release notes"      # joins the finished run and runs nothing
cat .agent-workflow/effects.log
```

The second `run` skips `Outline` and `Research`, whose results are in the journal, and
prints the same `waiting: timer until …` line as the first: the timer keeps the wake time
it recorded before the kill. No run id is saved anywhere: equal input names one run.
`hold` in place of `approve` ends the run without publishing. `AGENT_WORKFLOW_DIR` moves
the directory and `AGENT_WORKFLOW_COOLDOWN_MS` sets the timer of a new run (1500). Delete
the directory to start over.

`approve` and `hold` decide a publication, so they need the goal and the reviewer in full
and act only on a run that is parked on the review. A mistyped goal, a missing reviewer or
an unknown command prints the reason, starts nothing and exits with status 1.

## What a restart guarantees

- A task that finished is never run again: its result is read from the journal.
- A task that fails is retried by its `retryPolicy`. `Research` fails once for each goal,
  so its line appears twice in `effects.log`: one failed attempt and one retry.
- A task that was killed before it returned has no result in the journal, so the engine
  runs it again. Delivery is at-least-once, not exactly-once. `Publish` cannot be undone,
  so its destination deduplicates: `deliver` creates the file named by the task's
  idempotency key in one step that fails when the file exists, and a second delivery
  reads back the first. Give every irreversible task a destination that does the same.

`test/kill-resume.mjs` kills the process three times with `SIGKILL`: inside the timer, on
the signal wait, and inside `Publish` after the publication was written
(`AGENT_WORKFLOW_FAULT=after-publish` stalls the task there). It asserts that the resumed
run waits for the wake time recorded before the kill and starts `Draft` no earlier, that
`Research` retried once, that no completed task repeated across those restarts, that the
goal was published once, and that a second goal in the same directory gets its own retry.

Features: experimental `task` and `workflow` declarations (`vibe.experimental: ["builtins"]`),
`static readonly retryPolicy`, `tier` and `idempotencyKey`, `Experimental.Durable.sleep`,
`Experimental.Durable.signal`, `spawn`, `run`, `runs`, `waiting`, `history` and run handles, and the
`Experimental.Durable.memory` and `layerSql` engines.

The engine is VibeLang's own `Experimental.Durable` in `vibelang-runtime`, a journal over
Effect's `WorkflowEngine`. It is not yet the reference engine that VIP-55 and VIP-60 specify.
