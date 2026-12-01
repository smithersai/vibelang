// bun-types merges its own Promise.try signature into the global
// PromiseConstructor, so a Bun project's call resolves to this one first.
interface PromiseConstructor {
  try<T, A extends any[] = []>(fn: (...args: A) => T | PromiseLike<T>, ...args: A): Promise<T>
}
