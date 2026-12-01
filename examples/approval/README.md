# Durable approval workflow

One `Release` workflow parks on durable staging and production approval waits
(`Experimental.Human.confirm`), then runs the `Deploy` task once both are
approved. `reviewRelease` spawns a run with `Experimental.Durable.spawn`,
reads each open approval from `Experimental.Durable.waiting`, and resumes the
workflow with `Experimental.Human.answer`.

From this directory, with `vibelang` on `PATH`:

```sh
bun install
bun run build
bun run start
```

Features: experimental `task` and `workflow` declarations (`vibe.experimental: ["builtins"]`),
VIP-56 durable human approval waits (`Experimental.Human.confirm` and
`Experimental.Human.answer`), and `Experimental.Durable.memory` / `layerSql` / `waiting` / `spawn`.

## Survive a restart

`park` and `answer` keep the run in one SQLite file, `.approval/runs.db`, through
`Experimental.Durable.layerSql`, so the process that asks and the process that
answers need not be the same one:

```sh
node dist/entry.js park v3                    # prints the staging question; kill it with Ctrl-C
node dist/entry.js answer v3 staging yes      # a new process; the run parks on production
node dist/entry.js answer v3 production yes   # result: released v3
```

An answer approves or declines a release, so nothing in it has a default. `answer` needs
a version, `staging` or `production`, and `yes` or `no`, each spelled in full, and the
release must be parked on that question. Anything else, such as `answer v3 production`,
`answer v3 production yse` or an unknown command, prints the reason, records nothing,
starts nothing and exits with status 1.

`bun run test` (after `bun run build`) does this with `SIGKILL` between the steps, and
checks that each refused answer leaves the same question pending.
`APPROVAL_DIR` moves the directory.

`bun run start` runs two durable releases in one process: `v1` approves both staging and
production and runs `Deploy`, while `v2` approves staging and declines
production.
