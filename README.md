# VibeLang

VibeLang starts with TypeScript. Existing TypeScript projects can use their own source files, compiler options, and runtime. A project that needs extra syntax installs a language plugin and enables it in its configuration.

## Try the development compiler

The modular compiler is under development. The public 0.0.x release predates it. From this checkout:

```sh
npm ci --prefix packages/compiler
node packages/compiler/bin/vibelang --version
node packages/create-vibelang/bin/create-vibelang.mjs my-app --no-install
node packages/compiler/bin/vibelang -p my-app
node my-app/dist/index.js
```

The starter prints `Hello, world!`. Its TypeScript entry point is `my-app/src/index.ts`.

## Language plugins

A plugin is a package that contributes syntax to projects that select it. The [plugin guide](docs/user/src/setup/language-plugins.md) explains configuration, composition, and diagnostics. The [compiler](packages/compiler) and the [project starter](packages/create-vibelang) can both be installed from local npm tarballs.

## Licensing

The project uses the [MIT license](LICENSE). The compiler package uses the [Apache License 2.0](packages/compiler/LICENSE). Upstream TypeScript retains its own license and notices.

## Developing the compiler

Run `npm run setup`, `npm test` and `npm run test:install` from the repository root. The core uses unmodified TypeScript 6.0.3. The [maintainer notes](docs/maintainers/modular-compiler.md) describe the boundary, compatibility and cross-repository checks. The previous native compiler remains available on [maintenance/0.0.x](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x).

<sub>414 tokens (o200k_base, js-tiktoken 1.0.21), counted by the [docs flow](.smithers/flows/docs/flow.ts).</sub>
