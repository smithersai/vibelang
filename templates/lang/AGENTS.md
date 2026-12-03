# __LANG__ language

`bun run build`; `bun run test`. Read `generated/skills/__LANG__/SKILL.md` before editing `.__EXT__` files, and `node_modules/vibelang/skills/vibelang/SKILL.md` before editing `.vibe` files.

- `language.lang` is the single source of the language (the `.lang` DSL). After changing it, or anything under `examples/`, run `bun run build` and commit `generated/` with the change. Never edit `generated/` by hand.
- `vibe-lang check` names every error with its code; `vibe-lang explain <code>` says what it means and how to fix it. Fix the source; there is no fix command.
- Rules are data in `language.lang` (`ontology`). Give a new rule a new `GR` code; never renumber one.
- A new service a program calls goes in `src/index.vibe` and in `run.effects`. Record an example with `vibe-lang replay examples/<name>.__EXT__ --record --live` and commit `test/replay/<name>.replay.json` and `<name>.stdout.txt`. Recordings refuse credentials; keep live layers free of secrets.
- Change a golden only on purpose: `vibe-lang test --update` rewrites `test/cases/*.golden.json`; review the diff.
- `*.__EXT__.vibe` and `*.__EXT__.vibe.map` beside the sources are lowered copies the kit writes; they are ignored by git.
