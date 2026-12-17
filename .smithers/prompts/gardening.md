# Repository gardening

Run the active compiler and starter tests, check the repository factory projection and wiki, and review the current Uphill measurements. Resolve failures at their source and report the changed files and verification results. Follow the project's maintainer approval and cache trust policies.

- Run `npm test --prefix packages/compiler` and `npm test --prefix packages/create-vibelang`.
- Run `bun .smithers/scripts/project-factory.ts --check` and `bun .smithers/scripts/wiki.ts --check`.
- Run `uphill check` and `bun scripts/audit/run-audit.ts --ci` for the core and factory metrics.
- Verify documentation and tests agree with plain TypeScript behavior and project-selected plugins.

The scheduled jobs and their timings are declared in `.smithers/FACTORY.ts`. Record failed checks, working revisions and outstanding blockers. The 0.0.x compiler maintenance flows are on [maintenance/0.0.x](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/.smithers/flows).
