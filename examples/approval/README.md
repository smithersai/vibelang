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
bun run test
```

`bun run start` runs both releases in one process on the in-memory store.
With `APPROVAL_DIR` set, each process takes one durable step over the SQLite
file `$APPROVAL_DIR/runs.db`, so a release outlives the process that started
it:

```sh
export APPROVAL_DIR=.approval
node dist/entry.js park v3                  # parked: deploy v3 to staging
node dist/entry.js answer v3 staging yes    # parked: deploy v3 to production
node dist/entry.js answer v3 production yes # result: released v3
```

`answer` looks the release up without starting one, so answering a version
that was never parked is refused and stores nothing.

`test/restart.mjs` does this with the first process held at its parked line
(`test/hold-parked.mjs`) and killed there by SIGKILL, and checks that a later
process resumes it, that an approval cannot be answered twice, that a release
declined at staging never asks for production, and that answering an unknown
release is refused.

Features: experimental `task` and `workflow` declarations (`vibe.experimental: ["builtins"]`),
VIP-56 durable human approval waits (`Experimental.Human.confirm` and
`Experimental.Human.answer`), and `Experimental.Durable.memory` / `layerSql` / `waiting` / `spawn` / `run`.

The example runs two durable releases: `v1` approves both staging and
production and runs `Deploy`, while `v2` approves staging and declines
production.
