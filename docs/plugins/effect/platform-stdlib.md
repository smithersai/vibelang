# Platform standard library and host-call policy

- **Plugin:** `effect`
- **Feature:** Platform standard library and host-call policy
- **Lowered via:** contentMapper prelude + `checkFile`
- **Status:** Active
- **Origin:** migrated from VIP-33

## Specification

```ts
import { NodeServices } from "@effect/platform-node"   // a platform package: imported, not in scope
effect function readConfig(path: string) {
  const fs = try FileSystem.FileSystem             // Effect's platform service, injected by a layer
  return try fs.readFileString(path)
}
effect function main() {
  provide NodeServices.layer { try readConfig("app.json") }   // the platform layer is chosen at the edge
}
```

- Platform packages such as `@effect/platform-node` are imported explicitly (they are not added to scope by [Effect modules in scope](effect-modules-in-scope.md)), and platform layers are supplied explicitly with [`provide`](../service/provide.md) inside effect code — there is no implicit `NodeServices` wrapper around `main` (see [Top-level `await` and explicit entry points](top-level-and-main.md)).
- Effect modules are namespaces whose service tags are exported inside them (for example `FileSystem.FileSystem` and `Path.Path`; in Effect 4, yielding the namespace itself is a defect). There is no service-call shorthand, so service methods are invoked on the acquired service (e.g. `(try Path.Path).join(…)`).

### Scope of platform-access restrictions

- The host-call restrictions below apply to VibeLang code (`.vibe` / `.vibex`). A named top-level `module` body follows the rules of a sibling `.ts` file (see [`module` declarations](../syntax/module-declarations.md)).
- Platform access in VibeLang code goes exclusively through injected Effect services (`FileSystem`, `Path`, `ChildProcess`, `HttpClient`, …), each provided by a per-platform layer. Outside a TypeScript `module` body, `.vibe` files disallow `node:*` value imports and direct Node or host I/O globals (`process`, `Buffer`, `fetch`, etc.). Code requiring direct host APIs lives in a sibling `.ts` file or a named top-level `module` body.
- **No exception inside `Effect.try` / `tryPromise` callbacks:** A host call inside an arrow passed to `Effect.try` or `tryPromise` (such as `tryPromise(() => fetch(url))`) produces the same compile error as anywhere else in `.vibe`. Move the host call into a sibling `.ts` file or `module` body, or use the Effect service (`HttpClient` for `fetch`).

### Effect subpath namespaces and `Experimental`

- **Subpath namespaces in scope:** Subpath namespaces from Effect's subpath packages — such as `HttpClient` (`effect/http`), `ChildProcess` (`effect/process`), and the remaining 23 subpaths listed in [The platform standard library](../../design/src/005-services.md#the-platform-standard-library) — are in scope via the `effect` plugin prelude with the precedence rules of [Effect modules in scope](effect-modules-in-scope.md). Root modules of `effect` such as `FileSystem` and `Path` are likewise in scope via [Effect modules in scope](effect-modules-in-scope.md).
- **`Experimental.X` extensions:** Platform capabilities that Effect does not yet supply live under `Experimental.X`, named after the Effect module they extend and written to be upstreamable (no per-project wrappers, and nothing duplicating what Effect already provides).
  - Examples include `Experimental.Dns` (extending `effect/net/Dns` only with TXT queries sent directly to a supplied authority: Node queries only the supplied server for TXT, while Worker uses TCP with recursion disabled and requires AA, or fails with typed `Unsupported` when the host lacks that transport; NS/A discovery and all existing DNS members and records remain Effect's, with Worker using recursive DoH only for discovery) and `Experimental.Encoding.decodeBase64Lenient` (pure `Result`, no service or layer; Effect already provides strict `Base64` and `Base64Url`, so only Node-compatible leniency is added). See [Experimental platform APIs](../../user/src/vibelang-features/118-experimental-platform-apis.md) for layers and guarantees.
- **`Experimental` is in scope with no import:** Bare `Experimental` is in scope in every `.vibe` and `.vibex` file, resolving to `vibelang-runtime`'s `Experimental` namespace; emitted code imports it as `import { Experimental } from "vibelang-runtime"`. A local value declaration or import named `Experimental` shadows it, as with any global; a local type alias or interface of that name keeps its type meaning without hiding the namespace. Because `Experimental` is VibeLang's own namespace rather than an Effect module, `vibe.effectModules: false` and `vibe.effectGlobals: false` leave it in scope.

### Host-global and platform-member checking (`EK4402`)

Enforced in the plugin's `checkFile` + `queryType` pass:

- **Derived banned-global rule:** A value reference in `.vibe` code reports `EK4402` when the symbol it resolves to is declared in `lib.dom*.d.ts`, `lib.webworker*.d.ts`, `lib.scripthost.d.ts`, or `@types/node`, is not declared in `lib.es*.d.ts` or `lib.decorators*.d.ts`, and is not on the closed allowlist. A local binding, import, or in-scope Effect module shadows the global first. An unresolved name reports TypeScript's `TS2304`.
- **Examples of banned globals** (reporting `EK4402` with guidance to use an Effect service or move to `.ts`):
  - **Node globals:** `process`, `Buffer`, `global`, `__dirname`, `__filename`, `require`, `module`, `exports`, `setImmediate`, `clearImmediate`
  - **Web I/O and host-state globals:** `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `localStorage`, `sessionStorage`, `indexedDB`, `caches`, `navigator`, `location`, `document`, `window`, `self`, `Worker` (host binding), `SharedWorker`, `BroadcastChannel`, `postMessage`, `alert`, `confirm`, `prompt`, `crypto`, `performance`
  - **Console and timers:** `console`, `setTimeout`, `setInterval`, `clearTimeout`, `clearInterval`, `queueMicrotask`
- **Closed allowlist:** ECMAScript library globals (including `Intl`) and non-I/O web data utilities remain allowed: `URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `structuredClone`, `atob`, `btoa`, `AbortController`, and `AbortSignal` (passed by Effect to `Effect.tryPromise` callbacks).
- **Unified platform-member rule:** `EK4402` asks a single question of any statically named value (an identifier, `.name`, `?.name`, a literal key, or a destructured property): does the resolved symbol reach the platform by doing I/O, starting a timer, or reading/mutating host state? This covers every banned global as well as host-reaching members of allowlisted globals: `AbortSignal.timeout`, `URL.createObjectURL`, and `URL.revokeObjectURL`. Aliases retain the underlying symbol, while keys that are not statically known remain unchecked. The generated inventory in `docs/design/inventory/platform-globals.json` records the banned globals, the allowlist, and the classification of every allowlisted member (guarded by a test that fails if any member is unclassified).
- **Bare `Worker`:** Bare `Worker` resolves to Effect's `effect/workers` namespace (just as `Headers`, `Response`, and `Event` resolve to Effect namespaces). The banned `Worker` entry covers only the host binding (`globalThis.Worker`, `self.Worker`).
- **Members of an injected page:** A banned global read as a member reports `EK4402` only through a host receiver — a chain of member reads rooted at a host global binding (`globalThis`, `window`, `self`). A member of an injected value (such as the page injected by `Experimental.Window.current`, a parameter, or an import) belongs to that value, allowing patterns such as `new page.KeyboardEvent(...)` and `page.Element.prototype.scrollIntoView` in component tests. `Experimental.Window.current` is typed as `Window & typeof globalThis`, exported as `Experimental.Window.Page`.

### `globalThis`, dynamic `import()`, and `import.meta`

- **`globalThis`:** May appear in `.vibe` code only as the object of a statically named member access. A banned platform member reports `EK4402`; `eval` and `Function` follow [`effect` and `async` functions](effect-and-async-functions.md) (including the `Function` exemptions for the right operand of `instanceof` and a statically named `prototype` access). Every other use of `globalThis` reports `EK0107`.
- **Dynamic `import()`:** `import(expr)` with a computed specifier stays unchecked; a string-literal `data:` or `blob:` specifier reports `EK0107`.
- **`import.meta`:** Follows standard TypeScript with no additional VibeLang restrictions. Members are checked against the program's `ImportMeta` declarations (for example, `vite/client` supplies `glob`, `env`, and `hot`; `@types/node` supplies `dirname` and `filename`). An undeclared member receives TypeScript's ordinary diagnostic, never `EK4402`. Aliases, destructuring, computed access, arguments, spreads, and `import.meta.url` retain standard TypeScript behavior. (See also the separate open proposal [Consistent platform code](../tooling/consistent-platform-code.md).)
