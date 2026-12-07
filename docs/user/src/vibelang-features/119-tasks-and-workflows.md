# Durable tasks and workflows

> **Experimental (accepted [VIP-55](https://vibelang.sh/vips/0055-durable-tasks-workflows), [VIP-60](https://vibelang.sh/vips/0060-std-durable)).** Requires `"vibe": { "experimental": ["builtins"] }` in `tsconfig.json` or `vibe.config.json`; without it the compiler reports `EK3013`. Any release may change or remove it.

A `task` is one journaled step of a durable run, and a `workflow` is a deterministic plan over tasks. Both have a class-shaped body with one `effect call` method and `static readonly` options. They run on `Experimental.Durable`, so crashed runs resume where they stopped and finished steps never run twice.

This page is the reference for both declarations. To learn them step by step, with timers, signals, human answers and a crash that resumes, read the [Durable workflows](122-durable-workflows.md) guide.

```vibe
// experimental: builtins
schema Issue { number: number; title: string }

task FetchIssues {
  static readonly retryPolicy = { initialMs: 1000, factor: 2, maxMs: 4000, maxAttempts: 3 }
  effect call(repo: string): ReadonlyArray<Issue>!string {
    if (repo === "") throw "no repository"
    return [{ number: 1, title: repo }]
  }
}

export workflow Triage {
  effect call(repo: string) {
    const issues = try FetchIssues(repo)
    return issues.length
  }
}
```

Run a workflow inside its layer and an engine. A second call with equal input joins the first run instead of rerunning the task:

```vibe
// experimental: builtins
schema Ticket { number: number; title: string }

task ListIssues {
  effect call(repo: string): ReadonlyArray<Ticket>!string { return [{ number: 1, title: repo }] }
}

export workflow CountIssues {
  effect call(repo: string) { return (try ListIssues(repo)).length }
}

export effect function main() {
  provide Layer.provideMerge(CountIssues.layer, Experimental.Durable.memory) {
    const first = try CountIssues("smithersai/vibelang")
    const again = try CountIssues("smithersai/vibelang")
    return first + again
  }
}
```

`Experimental.Durable.memory` keeps state in-process; `layerSql` persists runs in a database across restarts.

## Surviving a restart

Provide `Experimental.Durable.layerSql` over one of Effect's SQL clients, such as `SqliteClient.layer({ filename })` from `@effect/sql-sqlite-node`, in place of `Experimental.Durable.memory`. Nothing else changes. Kill the process and start the program again with the same input: equal input names one run, so the run resumes with no saved run id, finished tasks are read from the journal and not run again, and a timer keeps the wake time it recorded.

A task that was running when the process died has no result in the journal, so it runs again: a task's outside effect is delivered at least once, not exactly once. Give a task whose effect must not repeat an `idempotencyKey`, and make its destination refuse a second delivery of that key. The engine does not do this for you.

Two examples in the repository do this and test it with `SIGKILL`:

- [`examples/agent-workflow`](https://github.com/smithersai/vibelang/tree/main/examples/agent-workflow): three tasks before an irreversible fourth, a retry, a durable timer and a signal wait. Its test kills the process inside the timer, on the signal wait and inside the irreversible task, whose destination deduplicates by key.
- [`examples/approval`](https://github.com/smithersai/vibelang/tree/main/examples/approval): a release that parks on `Experimental.Human.confirm` and resumes when another process calls `Experimental.Human.answer`.

```sh
node dist/entry.js run "write the release notes"             # kill it while it waits
node dist/entry.js run "write the release notes"             # resumes the same run
node dist/entry.js approve "write the release notes" grace   # another process sends the signal
```

**Which engine runs it.** In this release `task` and `workflow` run on `Experimental.Durable`, VibeLang's own journal over Effect's `WorkflowEngine`, in `vibelang-runtime`. [VIP-55](https://vibelang.sh/vips/0055-durable-tasks-workflows) and [VIP-60](https://vibelang.sh/vips/0060-std-durable) specify the reference engine's flow packages instead. That change is not in this release, because the reference engine's published packages do not load on the Effect version VibeLang pins. When it lands, the workflow body is compiled to a plan that can be inspected before a run, and runs recorded by this release's engine are not carried over.

## Tasks

- **Signature boundary:** Every parameter and an `A!E` return type must be annotated (never write `R`). The body checks against `A` and `E`; services read by the body belong to the task's implementation, not callers. Omit the body to declare a step implemented separately via `Charge.toLayer(effect (order) => …)`.
- **Schema types:** Parameter, `A`, and `E` types must have a schema form (`string`, `schema` declarations, `Date`, `ReadonlySet<T>`, and other mapped types). Unmappable types (`Set<string>`, `unknown`, plain type aliases) report `EK2109`. Derived schemas live on `TaskName.schemas` (`payload`, `success`, `error`).
- **Options and tags:** `static readonly` members pass through as options. The durable tag that a run stores is the declaration's name, keeping runs valid if the file moves; `static readonly key = "billing/Charge"` overrides it. [VIP-55](https://vibelang.sh/vips/0055-durable-tasks-workflows) specifies `<package>#<Name>`, and this release does not add the package name. Duplicate tags in a package report `EK5503`.
- **Call site:** Tasks run only as workflow steps. Calling one outside a workflow (even inside an `effect` block within a workflow) reports `EK5502`.

## Workflows

- **Deterministic plan:** `call` may omit its return type (inferred from its steps). Inside it, `try` may run only steps: a task, another workflow, `W.child(…)` (runs a child workflow and awaits it), or `try.all`/`try.race`/`try.any` over steps (`EK5504`). Reading clocks, randomness, or module-level `let` reports `EK5505`; loops and reassignments report `EK5506`; reaching itself through steps reports `EK5507`. Put non-deterministic or looping work in a task.
- **Retries and handoffs:** A `retryPolicy` lacking both `maxAttempts` and `expirationMs` warns `EK5509` (suppressed if a spread or computed property may supply a bound). `return Fix.to(issue, attempt + 1)` ends the current round and starts the next in the same run (bounded by `static readonly maxRounds`; needs no return annotation for self-handoff; valid only directly after `return`, else `EK5508`).
- **Execution and layers:** `try Triage("smithersai/vibelang")` runs to completion and requires Effect's `WorkflowEngine` (provided by `Experimental.Durable.memory` or `layerSql`). `Triage.layer` bundles the workflow and its tasks.

## Rules and diagnostics

`task` and `workflow` are contextual keywords, recognized only at statement start when followed on the same line by a name, so `const task = 1`, `task as Job`, and `workflow.run()` stay valid TypeScript.

| Code | Condition |
| --- | --- |
| `EK5501` | Body contains anything besides one non-static `effect call` and `static readonly` initializers (e.g., second `call`, instance field, type parameter) |
| `EK5502` | Task called outside a workflow step |
| `EK5503` | Duplicate durable tag in the same package |
| `EK5504` | Workflow `try` operand is not a step or step combinator |
| `EK5505` | Workflow reads clock, randomness, or module-level `let` |
| `EK5506` | Workflow contains a loop or reassignment |
| `EK5507` | Workflow recursively reaches itself through steps |
| `EK5508` | `.to(...)` handoff used outside a `return` |
| `EK5509` | Warning: `retryPolicy` omits both `maxAttempts` and `expirationMs` |
| `EK5801` | Warning: a task requiring `HttpClient` or `ChildProcessSpawner` omits `static readonly tier`. It defaults to `"sealed"`. Declare the tier that describes the task’s effects. |
| `EK2109` | Task parameter, success, or error type lacks a schema form |
