# Clean up with defer

A `defer` statement registers cleanup that runs when the enclosing scope closes: on success, on a typed failure, on a defect and on interruption. Finalizers run in reverse order of registration, and none of them can be interrupted. Use it where you would write `Effect.addFinalizer`. [VIP-79](https://vibelang.sh/vips/0079-defer-finalizers) defines the form.

```vibe
// run: try Console.log(try scoped(copy("report.txt")))
const events: string[] = []

effect function open(name: string) {
  events.push(`open ${name}`)
  return name
}

effect function close(name: string) {
  events.push(`close ${name}`)
}

effect function copy(name: string) {
  const source = try open(name)
  defer try close(source)
  const target = try open(`${name}.bak`)
  defer (exit) {
    events.push(`exit ${exit._tag}`)
    try close(target)
  }
  events.push("copy")
  return events
}
```

```output
[
  'open report.txt',
  'open report.txt.bak',
  'copy',
  'exit Success',
  'close report.txt.bak',
  'close report.txt'
]
```

`copy` registers two finalizers. When `scoped(...)` closes the scope, the second runs first and closes the backup, then the first closes the source.

## The three forms

| Form | Runs |
| --- | --- |
| `defer expr` | One expression, which may use `try` |
| `defer { … }` | A block of effect code |
| `defer (exit) { … }` | A block that reads the scope's `Exit`, such as `exit._tag` |

To defer an expression that starts with `(`, `[`, a template literal, `+`, `-`, `/` or `<`, use the block form: `defer { (conn).close() }`. Outside effect code `defer` stays an ordinary identifier, so `defer(x)` still calls a function named `defer`.

## The scope

A `defer` adds `Scope.Scope` to the requirements of the Effect that contains it, so the compiler makes sure some caller closes it. Close it with `scoped(...)` (`Effect.scoped`), or let an enclosing scope, such as a layer's, own it. A loop body that defers registers one finalizer per iteration, all released when the scope closes.

## Rules

| Mistake | Code |
| --- | --- |
| `defer` outside effect code, including a class field initializer or a static block | `EK7901` |
| `return`, `break`, `continue` or an outer `yield` inside a `defer` body | `EK7902` |
| A finalizer that can fail with a typed error | `EK7903` |
| `await` inside a `defer` body | `EK0102` |

A finalizer cannot fail, so handle its errors where you register it: `defer try orDie(close(source))` turns a failure into a defect, and `defer try ignore(close(source))` drops it.

```vibe
// expect-error: EK7903
error CloseFailed { name: string }

effect function release(name: string): void!CloseFailed {
  if (name === "") throw new CloseFailed({ name })
}

effect function work(name: string) {
  defer try release(name)
  return name
}
```

```vibe
error FlushFailed { name: string }

effect function flush(name: string): void!FlushFailed {
  if (name === "") throw new FlushFailed({ name })
}

effect function save(name: string) {
  defer try orDie(flush(name))
  defer try ignore(flush(`${name}.log`))
  return name
}
```
