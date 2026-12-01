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
