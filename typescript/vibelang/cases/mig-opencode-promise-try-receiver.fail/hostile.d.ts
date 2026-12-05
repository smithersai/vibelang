// A value typed with the native signature is not the native Promise.try: its
// implementation may call fn before any Promise exists.
declare const fake: Pick<PromiseConstructor, "try">
// A value typed as the global object is not the global object, so its Promise
// property is not the native Promise either.
declare const host: typeof globalThis
// A merged try that returns no Promise says nothing about rejecting one.
interface PromiseConstructor {
  try(onError: (error: unknown) => void, fn: () => void, tag: "hostile"): void
}
