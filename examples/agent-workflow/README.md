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
`Experimental.Durable.layerSql`. Each task appends one line to
`.agent-workflow/effects.log`, so you can count how often it really ran.

```sh
node dist/entry.js run "write the release notes"      # press Ctrl-C at "waiting: timer"
node dist/entry.js run "write the release notes"      # resumes; press Ctrl-C at "waiting: event reviewed"
node dist/entry.js approve "write the release notes" grace   # another process delivers the signal
node dist/entry.js run "write the release notes"      # joins the finished run and runs nothing
cat .agent-workflow/effects.log
```

The second `run` skips `Outline` and `Research`, whose results are in the journal, and
the timer keeps the wake time it recorded before the kill. No run id is saved anywhere:
equal input names one run. `hold` in place of `approve` ends the run without publishing.
`AGENT_WORKFLOW_DIR` moves the directory. Delete it to start over.

`test/kill-resume.mjs` does the same with `SIGKILL` and asserts that every task ran
exactly once across four processes.

Features: experimental `task` and `workflow` declarations (`vibe.experimental: ["builtins"]`),
`static readonly retryPolicy`, `tier` and `idempotencyKey`, `Experimental.Durable.sleep`,
`Experimental.Durable.signal`, `spawn`, `waiting` and run handles, and the
`Experimental.Durable.memory` and `layerSql` engines.

The engine is VibeLang's own `Experimental.Durable` in `vibelang-runtime`, a journal over
Effect's `WorkflowEngine`. It is not yet the reference engine that VIP-55 and VIP-60 specify.
