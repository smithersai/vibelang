// Host helpers that must throw, kept in TypeScript (a .vibe file may not throw at top level).

/** Throws an Error: the boom cases call it from a language-file host line to prove the source-map chain. */
export function failHere(message: string): never {
  throw new Error(message)
}
