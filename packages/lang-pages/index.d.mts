// Types of vibelang-lang-pages (design 10.9), implemented by package pages.
import type { Action, Link, ObjectType, Program, Rule } from "vibelang-lang"
import type { LoadedLanguage } from "vibelang-lang-cli"
import type { DeclaredAction } from "vibelang-lang-ontology"
export function explainerHtml(loaded: LoadedLanguage): Promise<string>
/** The page bundles vibelang-lang, vibelang-lang-ontology and, for a code-bearing language, vibelang-lang-code's browser-safe entry; lowering in the page uses `noFiles: true` and the definition's literal hooks only when the hooks module is browser-safe (else the page says which rewrites it cannot run). */
export function playgroundHtml(loaded: LoadedLanguage): Promise<string>

// Added by package pages (additive).

/** The graph the explainer draws: the definition's ontology merged with the types declared in examples/ (design 9.7), and the parsed example programs. */
export interface ExplainerGraph {
  readonly objects: readonly ObjectType[]
  readonly links: readonly Link[]
  readonly actions: ReadonlyArray<Action | DeclaredAction>
  /** The definition's invariant rules, drawn on the box of the type they are on. */
  readonly invariants: readonly Rule[]
  /** For each type that `implements` a declaration whose form's type is drawn: a dashed arrow from `from` to `to`. */
  readonly backings: ReadonlyArray<{ readonly from: string; readonly to: string; readonly name: string }>
  readonly programs: readonly Program[]
}
export function explainerGraph(loaded: LoadedLanguage, files?: ReadonlyArray<{ readonly file: string; readonly source: string }>): ExplainerGraph
/** The SVG ontology diagram (deterministic layered layout): one `g.node` per object type, one `g.edge` per link, one `g.edge.backing` per backing; a line longer than a box holds is wrapped, never cut. */
export function diagram(graph: Pick<ExplainerGraph, "objects" | "links" | "actions"> & Partial<Pick<ExplainerGraph, "invariants" | "backings">>): string
/**
 * The kit bundled for the browser with `bun build --target browser --format esm --minify` (sets `globalThis.vibelangKit`).
 * `hooks` says whether the language's hooks module went in: it does only when its static imports need nothing from Node.
 * Throws when bun is not installed or the build fails.
 */
export function playgroundBundle(loaded: LoadedLanguage): { readonly code: string; readonly hooks: "none" | "bundled" | "not browser-safe"; readonly hooksFile?: string; readonly hooksProblem?: string }
