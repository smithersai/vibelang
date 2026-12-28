# Resourceful Streams

A stream can own a file handle, database cursor, or network subscription for the exact duration of its consumption. Acquire the resource lazily with `acquireRelease` inside the stream and close its lifetime with `Stream.scoped`: normal completion, early termination (`Stream.take`), failure, and interruption all trigger release deterministically.

## Acquiring for the stream lifetime

```vibe
// run: { const jsonValue = try readLines(); try Console.log(try Effect.try(() => JSON.stringify(jsonValue))) }
effect function openReader() {
  try Console.log("reader opened")
  return { lines: ["header", "entry-a", "entry-b"] }
}

const lines = Stream.fromEffect(acquireRelease(
  openReader(),
  () => Console.log("reader closed")
)).pipe(
  Stream.flatMap((reader) => Stream.fromArray(reader.lines)),
  Stream.scoped
)

effect function readLines() {
  return try Stream.runCollect(lines)
}
// Output: reader opened
// Output: reader closed
// Output: ["header","entry-a","entry-b"]
```

Three pieces cooperate here:
1. `acquireRelease(open, close)` pairs acquisition with cleanup in the active `Scope`.
2. `Stream.fromEffect(...)` defers acquisition until a consumer pulls. Defining `lines` opens nothing, and each consumption acquires a fresh handle.
3. `Stream.scoped` provides and closes that `Scope` around the entire downstream pipeline, so every stage using `reader` stays inside the resource's lifetime.

## Release after stopping or interruption

```vibe
// run: { const jsonValue = try readHeader(); try Console.log(try Effect.try(() => JSON.stringify(jsonValue))) }; const outcome = try result(readWithDeadline()); if (Result.isFailure(outcome)) try Console.log(outcome.failure._tag)
effect function readHeader() {
  return try Stream.runCollect(Stream.take(lines, 1))
}
// Returns ["header"] and closes the reader.

effect function readWithDeadline() {
  return try timeout(
    Stream.runForEach(lines, effect (line) => {
      try sleep("1 second")
      try Console.log(line)
    }),
    "100 millis"
  )
}
// Output: reader opened
// Output: reader closed
// Output: ["header"]
// Output: reader opened
// Output: reader closed
// Output: TimeoutError
```

Whether consumption stops early after one line (`Stream.take(lines, 1)`) or is interrupted by `timeout`, the runtime runs the release finalizer before returning or reporting `TimeoutError`.

Avoid acquiring a resource inside an outer `scoped(effect { ... })` that merely *returns* a lazy `Stream`: that outer scope closes as soon as the Effect returns, releasing the resource before the stream is ever pulled. Acquire stream-owned resources *inside* the stream.

## Registering finalizers

```vibe
// run: { const jsonValue = try readAudited(); try Console.log(try Effect.try(() => JSON.stringify(jsonValue))) }
const audited = Stream.ensuring(lines, effect {
  try Console.log("reader resources released")
  try Console.log("consumption finished")
})

effect function readAudited() {
  return try Stream.runCollect(audited)
}
// Output: reader opened
// Output: reader closed
// Output: reader resources released
// Output: consumption finished
// Output: ["header","entry-a","entry-b"]
```

`Stream.ensuring` runs an infallible Effect (`E = never`) after the wrapped stream's own finalizers on every exit. Wrap the cleanup in `effect { ... }` so it executes at finalization rather than stream construction. Handle expected cleanup errors inside the finalizer; a defect joins the exit `Cause`, except in work that a timeout or a lost race interrupts, where it is dropped.

## Coming from Effect

- Keep `Stream.fromEffect`, `Stream.scoped`, and `Stream.ensuring` to bind resource lifetimes to stream execution.
- Use `try scoped(effect { ... })` for resources owned by the consuming function itself; use `Stream.fromEffect(acquireRelease(...))` + `Stream.scoped` for resources owned by the stream.
