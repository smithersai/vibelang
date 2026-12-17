# Rules

Uphill writes these rules from each metric's `description`. Write code that meets them. `uphill` scores each metric against its target, and `uphill --compare HEAD --compact` lists what a change made worse.

## Language core

Measure the core package, default starter and documentation of the TypeScript-first compiler.

- Use a pinned registry TypeScript compiler.
- Keep language plugins and their runtimes outside the default compiler install.
- Ship the compiler frontend, CLI and Node registration module.
- A new project starts with a TypeScript source file and an empty plugin selection.
- Introduce TypeScript before explaining project-selected plugins.

## Factory & Trust

Enforce Smithers Cloud factory projection parity, shared object store split-credential trust, and untrusted PR isolation.

- Keep .smithers/factory.json and .smithers/home.json projected cleanly from .smithers/FACTORY.ts.
- Enforce split read/write credentials on https://build.smithers.sh so untrusted runs can never poison trunk cache.
- Keep pull_request workflows isolated from SMITHERS_CACHE_WRITE_TOKEN and forbid pull_request_target.
- Declare explicit maintainers, protectedPaths trust roots, and two-way issue sync in .smithers/FACTORY.ts.
- Keep all Obsidian Wiki and Mythical History notes under docs/wiki/ valid with zero broken wikilinks.
