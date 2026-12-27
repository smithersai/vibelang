# Local verification

Use the Node version declared in `packages/compiler/package.json` and install the Lean toolchain in `verify/lean/lean-toolchain` through elan. From the repository root run

```sh
npm ci --prefix packages/compiler
npm ci --prefix packages/create-vibelang
npm run verify
```

This builds all default Lake targets, runs both Node suites with their Lean comparisons enabled and exercises the packed consumer. A missing tool, failed proof or disagreement between a model trace and an observed result fails the command. The compiler and starter keep their normal Node-only test commands.

To repeat just one comparison suite, use `VIBELANG_CHECK_PROJECT_PROOF=1 npm test` or `VIBELANG_CHECK_STARTER_PROOF=1 npm test --prefix packages/create-vibelang`.

## What the comparisons establish

* `Project.lean` checks a model of diagnostic identity, publication of complete builds, independent import and require bindings, and project reference redirects. The Node fixtures compare counts, output revisions, loaded values and diagnostic results to model traces.
* `Starter.lean` checks a model of directory handling, escaping, naming, metadata and installation steps. The kernel also checks the text of the starter README. The Node suite compares the projected decisions to the same expectations used for real CLI runs.

Each proof applies to its model under the stated assumptions. The comparisons are sampled checks of the JavaScript implementation.
