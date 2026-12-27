# Migrating an existing project

For the current compiler, start with [Use VibeLang in an existing project](src/setup/existing-project.md).
Install the compiler in the target project and run `npx --no-install vibe --noEmit`
from the directory containing its `tsconfig.json`. Check the diagnostics before
changing any source files.

- To enable additional syntax, install the relevant package and update the
  [language configuration](src/setup/language-plugins.md).
- To replace syntax the compiler has retired, follow the diagnostic at each
  reported site and the [migration examples](src/setup/migrating-retired-forms.md).
- Run the project's type checks, tests and build after each batch. For a
  published package, compare its exports and declarations with the baseline.

## Earlier Effect migration workflow

The batch converter for the 0.0.x toolchain lives on
[`maintenance/0.0.x`](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/.smithers/flows/migrate).
The current checkout does not include `.smithers/flows/migrate/step.mjs`.

To reproduce an earlier conversion, use a separate checkout of that branch.
Follow its [setup and command sequence](https://github.com/smithersai/vibelang/blob/maintenance/0.0.x/.smithers/flows/migrate/README.md#step-by-step)
and [migration rules](https://github.com/smithersai/vibelang/blob/maintenance/0.0.x/.smithers/flows/migrate/rules.md).
Keep the target checkout clean, choose a dedicated Jujutsu bookmark and keep
the run directory outside the target. Review the recorded test and build
results before accepting each batch.
