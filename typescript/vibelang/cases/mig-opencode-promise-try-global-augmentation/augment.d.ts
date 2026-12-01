// A module declaration file merges its Promise.try signature into the global
// PromiseConstructor through declare global, as some runtime typings do.
export {}
declare global {
  interface PromiseConstructor {
    try<T>(fn: () => T | PromiseLike<T>): Promise<T>
  }
}
