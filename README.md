<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>VibeLang brings project-selected syntax to TypeScript.</strong></p>

<p align="center">
  <a href="https://vibelang.sh/">Docs</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/user/src/setup/language-plugins.md">Language plugins</a> ·
  <a href="docs/maintainers/modular-compiler.md">Compiler internals</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

## Overview

VibeLang is a TypeScript compiler with optional language plugins. You can start with your existing `.ts` files, `tsconfig.json` and runtime.

With no plugins selected, the compiler uses unmodified TypeScript 6.0.3. To add syntax, install a plugin and select it in `vibe.config.json`. The plugin translates its syntax into TypeScript for checking and emission.

That lets one project try a language feature while other projects in the same repository keep their usual build and dependencies.

## Quick start

From this checkout, use Node.js 26.15.1 or later and npm.

```sh
npm run setup
node packages/compiler/bin/vibelang --version
node packages/create-vibelang/bin/create-vibelang.mjs my-app --no-install
node packages/compiler/bin/vibelang -p my-app
node my-app/dist/index.js
```

The starter compiles `my-app/src/index.ts` and prints `Hello, world!`. For an existing project, follow the [setup guide](docs/user/src/setup/existing-project.md).

## Legacy releases

The published 0.0.x packages predate the modular compiler. Use this checkout for the commands above. The [maintenance branch](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x) contains the previous native compiler and its documentation. Historical Effect and TSRX examples need their original tooling.

## Tests

After setup, run `npm test` for the compiler suite and `npm run test:install` to exercise the packaged compiler and starter. To check the docs, run `npm ci --prefix site` followed by `npm run docs:build`.

## Licensing

VibeLang uses the [MIT license](LICENSE). The [compiler package](packages/compiler) uses the [Apache License 2.0](packages/compiler/LICENSE). Upstream TypeScript retains its own license and notices.

<sub>817 tokens (o200k_base, js-tiktoken 1.0.21), counted by the [docs flow](.smithers/flows/docs/flow.ts).</sub>
