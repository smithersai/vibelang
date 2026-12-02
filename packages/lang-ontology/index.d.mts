// Types of vibelang-lang-ontology (design 10.4).
import type { Language, Program, Diagnostic, Predicate, ObjectType, Link, Action } from "vibelang-lang"

export interface OntologyResult { readonly diagnostics: readonly Diagnostic[]; readonly undecided: ReadonlyArray<{ readonly rule: string; readonly file?: string; readonly declaration: string; readonly reason: string; readonly line: number; readonly column: number }> }
/** Structure checks (LK0210, LK0211) and rules over the instance graph of all given programs. */
export function checkOntology(language: Language, programs: readonly Program[], options?: { readonly strictRules?: boolean }): OntologyResult
/** The shared interpreter. `resolve` turns a path into a value or the UNKNOWN / ABSENT symbols. */
export const UNKNOWN: unique symbol
export const ABSENT: unique symbol
/** Additive (reconcile-2): the key of a graph element that resolves its own path steps (a declaration, an inline record, a pattern record); `name` is its scalar value in comparisons. Lets another package build elements `evaluatePredicate` can walk. */
export const RESOLVE: unique symbol
/** Additive (reconcile-2): one path through plain objects and RESOLVE elements; UNKNOWN and ABSENT propagate. */
export function plainPath(value: unknown, path: string): unknown
/** `visit` (additive) sees every top-level leaf with its value and verdict. */
export function evaluatePredicate(predicate: Predicate, resolve: (path: string) => unknown, visit?: (leaf: Predicate, value: unknown, verdict: true | false | typeof UNKNOWN) => void): true | false | typeof UNKNOWN
export interface DeclaredAction extends Action { readonly declared: true; readonly params: readonly string[]; readonly runtimeRules: ReadonlyArray<{ readonly condition: string; readonly message: string; readonly line: number }> }
/** Object types, links and actions declared in source by lazy-emission forms (9.7), merged with the definition's. Wave 0 returns the definition's graph only; ontology-runtime adds the declared part. */
export function declaredOntology(language: Language, programs: readonly Program[]): { readonly objects: readonly ObjectType[]; readonly links: readonly Link[]; readonly actions: ReadonlyArray<Action | DeclaredAction>; readonly diagnostics: readonly Diagnostic[] }

/** Additive (ontology-runtime): an object type declared in source by a lazy-emission form (9.7). Its props are fields of kind "code" whose `type` is the type text; its links are fields of kind "ref". */
export interface DeclaredObjectType extends ObjectType { readonly declared: true; readonly form: string; readonly backing?: string }
/** Additive: the runtime rules of a declared action carry the statement rule's keyword (`require`). */
export interface RuntimeRule { readonly kind: "runtime"; readonly keyword: string; readonly condition: string; readonly message: string; readonly line: number }
