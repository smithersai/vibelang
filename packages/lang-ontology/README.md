# vibelang-lang-ontology

The ontology layer of the VibeLang language kit: object types and links from a language definition, structure checks, and rules evaluated three-valued (True, False, Unknown) over the declarations of a program. One predicate interpreter serves compile time and run time. At run time numbers and BigInts compare with each other by value, so a rule written with a number literal holds for a BigInt amount.

Ontology lowering has two built-in strategies.

- **Static.** An object is a plain value typed by the runtime's own type (checked two ways by `generated/conformance.vibe`) or by an emitted `schema` (`generated/ontology.vibe`). Rules are decided at compile time where they can be. An action is a guarded durable task that the program builds with `action(...)`; at run time its guard decides the action's rules and the invariants of the value it acts on and of the objects that value links to, so a rule left undecided at compile time is decided there. Nothing else checks rules at run time unless the language's runtime calls `evaluateRules`, as a form lowered by a hook can (below).
- **Lazy.** Object and action types are declared in the program. An object is a handle whose properties and links are Effects evaluated on demand; an action checks its `require` rules when it is called.

A third strategy can be supplied by a form hook (`emit: { hook }`): the hooks module lowers each declaration, for example to a call of a runtime constructor that decides the definition's rules over the value when it is made (`evaluateRules`), so a rule left undecided at compile time is decided for every declaration when the program runs.

No ontology construct emits a `service` declaration. Existing runtime services are only referenced, through `run.effects`.

## Entry points

| Subpath | What it holds |
| --- | --- |
| `.` | `checkOntology` (LK0210, LK0211, rule codes, LK0202 under `--strict-rules`), `evaluatePredicate`, `UNKNOWN`, `ABSENT`, and `declaredOntology`: object types, links and actions declared in source by forms with `emit: { ontology }`, read from role-tagged fields and merged with the definition's graph (LK0211 for a name declared both ways, LK0102 for a reserved member name). Browser-safe. |
| `./runtime` | `evaluateAction`, `evaluateRules`, `guard` (fails with the tagged `ActionNotAllowed` when a rule of the action, or an invariant of its subject or of an object the subject links to, is false) and `action(language, name, { payload: { subject }, success?, error? })`: a `Durable.task` named `<language>/<action>` whose tier, capability ceiling and effects come from the definition and whose handler runs the guard first. It has the shape of a declared `task`, so a `workflow` runs it with `try Action(subject)` and its plan lists the tier and capabilities. Needs `effect`; `action` also needs `vibelang-runtime`. Both are imported as the running program's project resolves them (from its entry file, then the working directory), so a linked checkout of this package shares the program's copies. |
| `./lazy` | A generic lazy runtime for a language with none of its own: `objectType`, `prop`, `link`, `actionType`, `RequireFailed`, `ActionContext` and the types `ObjectRef`, `ObjectType`, `PropBody`, `LinkBody`, `Fx`. A property is evaluated when asked for and cached per reference (concurrent requests share one evaluation; a failure is not cached); a link resolves to references of the target type; `Action(...args)` takes its lead argument from `ActionContext`, `Action.as(lead)(...args)` fixes it. |
| `./conformance` | `conformanceModule`, `conformanceChecks` and `ontologyModule`: the text of the two generated files. Objects on a cycle of links are written with the Schema API and `Schema.suspend` thunks. |
| `./ext` | The `conformance` generator of `vibe-lang build`, and checks for `vibe-lang check`: the conformance module compiled with the published compiler (LK0507, naming the form, field or enum; an enum is checked only when the runtime exports a type of that name) and every capability and effect pattern validated with `Capability.parsePattern` (LK0203). |

## Example

```ts
import { action } from "vibelang-lang-ontology/runtime"

// shopops: refund is irreversible, capped at net:post:https://api.stripe.com/**, and allowed only for a paid order
export const Refund = action(shop, "refund", { payload: { subject: RefundRecord }, success: Schema.String })
```

A workflow that calls `try Refund(subject)` fails with `ActionNotAllowed` before the handler runs when a rule is false, and its handler cannot reach a capability outside the ceiling.

This package is private (version 0.0.1) and is not published yet. It is one of the packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

License: Apache-2.0.
