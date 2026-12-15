# Modular compiler development

The development compiler uses the unmodified TypeScript 6.0.3 npm package. The core carries zero patches to TypeScript. This version supplies the JavaScript compiler and language-service APIs used for configured projects. The previous native 7.x fork, its acceptance corpus, build workflows and released integrations are preserved in [maintenance/0.0.x](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x). The two compiler lines have different feature sets. Keep existing applications on their pinned version until their plugins support the syntax they use.

## Build and check

From the repository root, run:

```sh
npm run setup
npm test
npm run test:install
```

The install test packs both npm packages, scaffolds a clean project, installs the packed compiler, checks the dependency tree, verifies both runtime entry points and checks that a deliberate type error fails.

## Language ownership

The core owns plugin discovery and ordering, TypeScript project configuration, mapping between author and generated positions, and forwarding editor and runtime requests. It implements no domain grammar or prelude. A plugin owns its syntax, checker, runtime dependencies, examples, version and tests. Core contributors can use synthetic local plugins to test the host contract.

With all three plugin checkouts available and Z3 on PATH, run:

```sh
python3 scripts/check-plugin-composition.py \
  --effect ../vibelang-effect --proofs ../vibelang-proofs --smithers ../vibelang-smithers
```

The matrix packs all four repositories, installs each subset into a clean project, and compiles and runs all 16 orderings. It also checks that omitted syntax and a false theorem fail. Each plugin repository lists its supported historical forms and remaining migration limits.

The private development package set uses these plugin revisions:

| Package | Revision |
| --- | --- |
| vibelang-effect | [0f0492ec](https://github.com/smithersai/vibelang-effect/commit/0f0492ec67bac678231b49471c560a01920b6a21) |
| vibelang-proofs | [52c2229b](https://github.com/smithersai/vibelang-proofs/commit/52c2229b92a6accfdee545954aff54200035841f) |
| vibelang-smithers | [3e6a2d8e](https://github.com/smithersai/vibelang-smithers/commit/3e6a2d8ee05eb383ad52b91a9d46321cfa98a11e) |

The Smithers cases check the emitted `Action.make` and `Flow.make` calls, inspect the plan with `Node.isNode` and replay one execution ID. The [plugin suite](https://github.com/smithersai/vibelang-smithers/blob/main/test/integration.test.mjs) also exercises Smithers SQLite, human waits and an offline model. Keep its Smithers and Effect pins in sync with the composition script.

## 0.0.x projects

The modular starter emits `src/index.ts`. Existing `.ts` sources and a normal `tsconfig.json` are a starting point. Replace any implicit runtime imports with the documented imports for the plugin that owns them. Check emitted declarations and tests for your project, especially if it used the 7.x native checker, `.vibex`, build-tool adapters or a 0.0.x compiler subpath. Historical compatibility claims in the archived specification apply to the maintenance compiler.

## Release status

The modular compiler and starter are private development manifests that can be packed and installed locally. The existing published packages remain available. A public release requires a separate maintainer decision.
