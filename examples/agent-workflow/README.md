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
node dist/entry.js journal "write the release notes"  # every recorded step, the timer's wake time and the open wait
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
second run, and each line of `effects.log` carries both. `approve`, `hold` and `journal`
take a goal or a run id. A word that is the id of a stored run names that run alone,
finished or not; only a word that is no run's id is read as a goal. `approve` and `hold`
decide a publication, so they need the reviewer in full and act only when exactly one run
that is parked on the review answers to the name. If two parked runs share the goal, the
command lists their ids and sends nothing; repeat it with one id. The id of a finished run
is refused, even when another run was started with that id as its goal. A mistyped goal, a
missing reviewer or an unknown command prints the reason, starts nothing and exits with
status 1. `journal` ends with a `waiting:` line for each wait the run is parked on.

## What a restart guarantees

- A task that finished is never run again: its result is read from the journal.
- A task that fails is retried by its `retryPolicy`. `Research` fails once for each run,
  so it has two lines in `effects.log`: one failed attempt and one retry.
- A task that was killed before it returned has no result in the journal, so the engine
  runs it again. Delivery is at-least-once, not exactly-once. `Publish` cannot be undone,
  so its destination deduplicates: `deliver` writes the receipt to a draft file that it
  creates exclusively, then links the draft to the file named by the SHA-256 of the
  task's idempotency key, a step that fails when that file exists. A second delivery
  reads back the first. A run killed inside `Publish` therefore has two `Publish`
  attempts and one publication. Give every irreversible task a destination that does
  the same.
- An earlier build keyed a receipt by the report alone. A run resumed inside `Publish`
  looks for that receipt first: when no other stored run shares its goal, the receipt is
  the run's own publication and nothing is delivered again; when another does, the
  receipt's owner cannot be told and the run fails instead of publishing a second time.
  `test/legacy-receipt.property.mjs` generates those interruptions.

`test/kill-resume.mjs` kills the primary run three times with `SIGKILL`:

1. inside the timer, after the journal recorded its wake time. The timer is an hour
   long, so it cannot fire before the kill; the test then reads the store and checks
   that the timer is open and `Draft` has not started. The process that recovers the
   run, and each one after it, has its clock moved forward to one second before the
   wake time (`AGENT_WORKFLOW_CLOCK_SKEW_MS`);
2. on the signal wait;
3. inside `Publish`, after the publication was written and before the task returned
   (`AGENT_WORKFLOW_FAULT=after-publish` stalls the task there).

It asserts from the journal that the resumed run kept the one timer recorded before the
kill, that the timer ended and `Draft` started no earlier than its wake time, that
`Research` retried once and no completed task repeated, and that the two `Publish`
attempts left one publication. It then checks, in the same directory, that a second goal
and a second run of one goal each get their own retry, that a goal two parked runs share
is refused until a run id is given, that two approved runs of one goal each publish under
their own key with their own reviewer, that the id of a finished run is refused when a
parked run has it as its goal, that goals whose keys differ only in punctuation are both
published, and that a goal and a reviewer containing a newline are recorded and published
unchanged. Exact wake-time arithmetic is tested on a controlled clock in
`typescript/vibelang/cases/`.

`test/deliver.mjs` calls `deliver` directly: a delivery whose draft name is already taken
by a link to the stored receipt picks another name and leaves the receipt as it was, and
sixteen deliveries of one key at once leave one publication.

Features: experimental `task` and `workflow` declarations (`vibe.experimental: ["builtins"]`),
`static readonly retryPolicy`, `tier` and `idempotencyKey`, `Experimental.Durable.sleep`,
`Experimental.Durable.signal`, `spawn`, `run`, `runs`, `waiting`, `history` and run handles, and the
`Experimental.Durable.memory` and `layerSql` engines.

The engine is VibeLang's own `Experimental.Durable` in `vibelang-runtime`, a journal over
Effect's `WorkflowEngine`. It is not yet the reference engine that VIP-55 and VIP-60 specify.
