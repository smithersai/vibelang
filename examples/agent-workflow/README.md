# Durable agent workflow

One `AgentRun` workflow with three tasks before an irreversible fourth, a retry, a durable
timer and a signal wait:

```text
Outline ──► Research ──► Durable.sleep ──► Draft ──► reviewed.wait() ──► Publish
            fails once,   parks: timer               parks: event         irreversible,
            retried                                  woken by a send      publishes once
```

From this directory, with `vibelang` on `PATH`:

```sh
bun install
bun run build
bun run start        # the whole story in one process, on the in-memory engine
bun run test         # kills the process with SIGKILL at three points and resumes it
```

`start` prints the run's journal in the order it was recorded, then one line for each
attempt of a task: `Research` appears twice, a rate-limited attempt and its retry.

## Kill it and resume it

`run` keeps its runs in one SQLite file, `.agent-workflow/runs.db`, through
`Experimental.Durable.layerSql`. Each attempt of a task appends one JSON line to
`.agent-workflow/effects.log`, so you can count how often it really ran. `Publish` writes
one receipt per publication under `.agent-workflow/published/`.

```sh
node dist/entry.js run "write the release notes"      # press Ctrl-C after "ClockScheduled Durable.sleep#1 until …"
node dist/entry.js run "write the release notes"      # resumes; press Ctrl-C after "StepStarted Durable.signal/reviewed/wait"
node dist/entry.js journal "write the release notes"  # every recorded step and the timer's wake time
node dist/entry.js approve "write the release notes" grace   # another process delivers the signal
node dist/entry.js run "write the release notes"      # joins the finished run and runs nothing
cat .agent-workflow/effects.log
```

`run` prints `run <id>` and then the journal as it grows, from its first entry. The second
`run` therefore prints the entries the first one recorded, with the same
`StepStarted Durable.sleep#1 until …` wake time, and continues after them: `Outline` and
`Research` are not started again. No run id has to be saved: equal input names one run.
`hold` in place of `approve` ends the run without publishing. `AGENT_WORKFLOW_DIR` moves
the directory and `AGENT_WORKFLOW_COOLDOWN_MS` sets the timer of a new run (1500). Delete
the directory to start over.

The cooldown is part of the input, so `run` with the same goal and another cooldown is a
second run. `approve`, `hold` and `journal` take a goal or a run id. `approve` and `hold`
decide a publication, so they need the reviewer in full and act only when exactly one run
that is parked on the review answers to the name. If two parked runs share the goal, the
command lists their ids and sends nothing; repeat it with one id. A mistyped goal, a
missing reviewer or an unknown command prints the reason, starts nothing and exits with
status 1.

## What a restart guarantees

- A task that finished is never run again: its result is read from the journal.
- A task that fails is retried by its `retryPolicy`. `Research` fails once for each run,
  so it has two lines in `effects.log`: one failed attempt and one retry.
- A task that was killed before it returned has no result in the journal, so the engine
  runs it again. Delivery is at-least-once, not exactly-once. `Publish` cannot be undone,
  so its destination deduplicates: `deliver` creates the file named by the SHA-256 of the
  task's idempotency key in one step that fails when the file exists, and a second
  delivery reads back the first. A run killed inside `Publish` therefore has two
  `Publish` attempts and one publication. Give every irreversible task a destination
  that does the same.

`test/kill-resume.mjs` kills the primary run three times with `SIGKILL`:

1. inside the timer, after the journal recorded its wake time;
2. on the signal wait;
3. inside `Publish`, after the publication was written and before the task returned
   (`AGENT_WORKFLOW_FAULT=after-publish` stalls the task there).

It asserts from the journal that the resumed run kept the one timer recorded before the
kill, that the timer ended and `Draft` started no earlier than its wake time, that
`Research` retried once and no completed task repeated, and that the two `Publish`
attempts left one publication. It then checks, in the same directory, that a second goal
gets its own retry, that a goal two parked runs share is refused until a run id is given,
that goals whose keys differ only in punctuation are both published, and that a goal and
a reviewer containing a newline are recorded and published unchanged. Exact wake-time
arithmetic is tested on a controlled clock in `typescript/vibelang/cases/`.

Features: experimental `task` and `workflow` declarations (`vibe.experimental: ["builtins"]`),
`static readonly retryPolicy`, `tier` and `idempotencyKey`, `Experimental.Durable.sleep`,
`Experimental.Durable.signal`, `spawn`, `run`, `runs`, `waiting`, `history` and run handles, and the
`Experimental.Durable.memory` and `layerSql` engines.

The engine is VibeLang's own `Experimental.Durable` in `vibelang-runtime`, a journal over
Effect's `WorkflowEngine`. It is not yet the reference engine that VIP-55 and VIP-60 specify.
