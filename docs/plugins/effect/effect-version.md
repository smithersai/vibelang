# Effect runtime version compatibility

- **Plugin:** `effect`
- **Feature:** Effect runtime version compatibility
- **Lowered via:** runtime / package contract
- **Status:** Active
- **Origin:** migrated from VIP-32

## Specification

### Supported semver range (`^4.1.0`)

- VibeLang supports any stable Effect release in the semver range `^4.1.0` (`>=4.1.0 <5.0.0`), with a tested repository dev baseline of `4.1.6` (matching `@effect/ui`, whose peer dependency is `^4.1.4`).
- Core `effect` plugin runtime constructs (`$catch`, `$catchExpression`, `$catchCause`, `uninterruptible`, `restore`, `$settle`/`$fast`) are decoupled from private `FiberImpl` internals (`_stack`, `_interruptedCause`) and delegate strictly to public Effect 4 APIs (`Effect.catch`, `Effect.catchCause`, `Effect.uninterruptibleMask`, `Effect.gen`, `Exit.isExit`).
- Published `vibelang`, `vibelang-runtime`, and `vibelang-ts-mapper` packages declare `"effect": "^4.1.0"` (and optional platform peers `"^4.1.0"`) in `peerDependencies`.
- Because patch and minor versions within `^4.1.0` are accepted, user projects do not need `@effect/platform-node-shared` overrides or resolutions to force an exact transitive patch match.
- `@effect/ui`, `@effect/ui-kit`, `@effect/ui-devtools`, and `@effect/ui-opentui` version independently from Effect core and are exempt from the Effect core range lock.

### Compiler and runtime validation (`EK3201`)

- Both the compiler check (`EK3201`, validated against the resolved `effect/package.json` in CLI and editor) and the runtime load guard accept any stable `effect` and `@effect/platform-*` version `>=4.1.0 <5.0.0` (for example `4.1.0`, `4.1.1`, `4.1.4`, `4.1.6`, `4.2.0`).
- `3.x`, `4.0.x`, `5.x`, and prerelease versions (such as `4.1.1-next.1` or `4.1.6-next.1`) are rejected as a project-level compile error (`EK3201`) and at runtime load.

### Migration order

- When migrating an existing repository to VibeLang, upgrade the repository to a supported Effect `^4.1.0` release (such as the tested baseline `4.1.6`) first, resolve any Effect upgrade breakage, and land that commit with passing tests before converting files to `.vibe`. Separating the Effect upgrade from syntax migration keeps the root cause of any breakage clear.
