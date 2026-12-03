// The few prelude names the fixture's projection imports, standing in for
// packages/ts-mapper/prelude.d.ts so the test needs no effect install.
export type $PreludeLoaded = true
export declare namespace Effect {
  interface Effect<A, E = never, R = never> {
    readonly "~A": A
    readonly "~E": E
    readonly "~R": R
  }
}
export declare function $gen<A>(body: () => Generator<never, A, unknown>): Effect.Effect<A>
