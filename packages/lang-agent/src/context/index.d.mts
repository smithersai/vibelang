// vibelang-lang-agent/context (design 10.8), implemented by package context.
import type { LoadedLanguage } from "vibelang-lang-cli"
export type ContextItemKind = "focus" | "field" | "rule" | "link" | "action" | "synopsis" | "inverse-link" | "instance" | "signature"
/** `id` is `<kind>:<name>`, e.g. "signature:compose", "instance:DslJoke", "link:TweetSpec.voice". */
export interface ContextItem { readonly id: string; readonly kind: ContextItemKind; readonly weight: number; readonly tokens: number }
export interface ContextSlice { readonly text: string; readonly tokens: number; readonly included: readonly ContextItem[]; readonly omitted: readonly ContextItem[] }
/**
 * `focus` is a type name (including a type declared in source, 9.7), an action name, a rule id or code, or a declared
 * instance name. An instance may be named as its item id is written, `instance:<name>` and `<name>@<file>:<line>`; a
 * name several declarations share rejects with code "ambiguous-focus" listing them, an unknown one with "unknown-focus".
 * `files` (relative to the language root, or absolute) default to its source files outside test-input directories
 * (cases/, corpus/, fixtures/, testdata/). A reference resolves within its own file. Items rank by weight, then in
 * definition order; instances by their form's definition order, then by name. Deterministic for a given hash and file
 * set. Default budget 1500.
 */
export function contextSlice(loaded: LoadedLanguage, options: { readonly focus: string; readonly budget?: number; readonly files?: readonly string[] }): Promise<ContextSlice>
/**
 * Exported declarations of the runtime module, as one-line signatures (feature 9). Source: the file named by
 * `runtime.dev` and the files it re-exports with a relative `export ... from`, one level deep. Top-level export
 * ranges come from `findBinary() --estree <file>`; the signature is the declaration's source text up to its body
 * (`{`, `=>` or `=`), whitespace collapsed. Returns [] when `runtime.dev` is not set or the file is missing.
 */
export function runtimeSignatures(loaded: LoadedLanguage): Promise<ReadonlyArray<{ readonly name: string; readonly file: string; readonly text: string }>>
/** runtimeSignatures plus `reason` when some or all of them could not be read (runtime.dev unset or missing, `--estree` failed); the slice prints it as its last line. Never rejects. */
export function signatureSource(loaded: LoadedLanguage): Promise<{ readonly signatures: ReadonlyArray<{ readonly name: string; readonly file: string; readonly text: string }>; readonly reason?: string }>
