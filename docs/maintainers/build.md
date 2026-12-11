# Build and check the development compiler

Install a supported Node version and npm. From the repository root, run `npm run setup`, then `npm test`. Run `npm run test:install` to check that a new app works from locally packed packages.

## Repository build graph

Maintainers can also run the repository's Smithers targets. The compiler and starter have their own npm commands, and a new application does not install the repository build system.

| Target | Verification |
| --- | --- |
| `//:core-suite` | Development compiler, starter and docs checks |
| `//packages:compiler-test` | Compiler, language server, runtime and watch tests |
| `//packages:starter-test` | Project creation |
| `//:docs-check` | Development documentation |
| `//.smithers:factory-suite` | Repository factory configuration and governance |

The [modular compiler notes](modular-compiler.md) describe the independent plugin tests, supported TypeScript version and migration requirements. The [0.0.x build guide](https://github.com/smithersai/vibelang/blob/maintenance/0.0.x/docs/maintainers/build.md) accompanies the original fork and its build graph.
