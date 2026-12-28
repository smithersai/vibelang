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

With all three plugins enabled, the editor check changes an unsaved helper through a renamed export. It checks the exact proof and TypeScript error ranges after a line shift, then verifies that both errors clear. A second project emits JavaScript and declarations. Stock TypeScript checks the declarations and rejects five invalid uses. Node runs the generated code and must return 42 from the ordinary function, the Effect and the workflow.

To test the runner without the private packages, run `python3 -O scripts/test_plugin_composition.py`. The full `npm run verify` command also runs this test and requires Python 3.8 or newer. The test supplies incorrect output from each runtime in turn and checks that the runner fails before reporting success.

The matrix passed with the following plugin revisions.

| Package | Revision |
| --- | --- |
| vibelang-effect | [487a8a6b](https://github.com/smithersai/vibelang-effect/commit/487a8a6b9a7e5824fb3db1ee2d493e9faf81a8da) |
| vibelang-proofs | [cfd445fa](https://github.com/smithersai/vibelang-proofs/commit/cfd445fa2325b2425e59fcf278f03ab94786b821) |
| vibelang-smithers | [47628c17](https://github.com/smithersai/vibelang-smithers/commit/47628c17002bcb870747b3f3e64ac625603303b7) |

The Smithers cases check the emitted `Action.make` and `Flow.make` calls, inspect the plan with `Node.isNode` and replay one execution ID. The [plugin suite](https://github.com/smithersai/vibelang-smithers/blob/main/test/integration.test.mjs) also exercises Smithers SQLite, human waits and an offline model. Keep its Smithers and Effect pins in sync with the composition script.

## 0.0.x projects

The modular starter emits `src/index.ts`. Existing `.ts` sources and a normal `tsconfig.json` are a starting point. Replace any implicit runtime imports with the documented imports for the plugin that owns them. Check emitted declarations and tests for your project, especially if it used the 7.x native checker, `.vibex`, build-tool adapters or a 0.0.x compiler subpath. Historical compatibility claims in the archived specification apply to the maintenance compiler.

## Release status

The modular compiler and starter are private development manifests that can be packed and installed locally. The existing published packages remain available. A public release requires a separate maintainer decision.

## Documentation deployment

Every push to `main` builds the [development preview](https://vibelang-docs-main.willcory10.workers.dev/). To promote the guides to [vibelang.sh](https://vibelang.sh/), run `gh workflow run docs-production.yml --ref main`. The workflow builds the current tip with the production origin, deploys the existing Cloudflare site, and compares the live setup guide, agent index and compiler skill with the build. The preview's noindex header stays on the preview.

The docs workflow has no package publication step. Keep `npm latest` labeled as legacy 0.0.x until the modular packages are released.
