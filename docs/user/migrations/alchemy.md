# Migrating alchemy to VibeLang

Project: [smithersai/alchemy](https://github.com/smithersai/alchemy), a fork of
[alchemy-run/alchemy](https://github.com/alchemy-run/alchemy), an Effect TypeScript
infrastructure-as-code library. The migration lives on the fork's `vibe-alpha` branch.

Status: baseline in progress. Numbers below come from `git ls-files` on `vibe-alpha`
at `215a4569`; test results follow once the toolchain built from this repository is installed.

| Source | Files | Lines |
| --- | ---: | ---: |
| `.vibe` / `.vibex` | 10,309 | 1,359,501 |
| TypeScript (`.ts`, `.tsx`, without `.d.ts`) | 7,966 | 1,074,446 |

## Baseline on the fork's pinned toolchain (0.0.14-pre.56c503966164)

`packages/alchemy` type-checks (`vibelang -p packages/alchemy/tsconfig.json --noEmit`, exit 0).
Its own suite (`cd packages/alchemy && bun alchemy-test`): 2,019 passed, 20 failed, 12 skipped
in 108 files. All 20 failures are environmental: 14 need `docker buildx`, 5 need `lsof`, and one
expects `chmod 000` to deny reads, which root ignores (it passes as an unprivileged user).

## On VibeLang 0.0.15 built from this repository (in progress)

The fork moved to tarballs built here (`make-packages.mjs --rehearsal`). 0.0.15 enforces the pinned
built-in throws tables (#430, #433) and rejects the empty requirement slot `A!E!` (TS17019), so
about 2,000 call sites across the workspace changed; each change is listed by package in the fork's
`vibe-alpha` commits. Every workspace package project type-checks with `vibelang -p <package>`
(exit 0), as do 155 of the 157 other projects; `website` needs generated inputs (`docs:gen`).
