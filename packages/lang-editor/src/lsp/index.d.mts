// vibelang-lang-editor/lsp (design 10.6), implemented by package lsp.
import type { LoadedLanguage } from "vibelang-lang-cli"
/** The parts of a Node stream the proxy uses, written structurally so this file needs no @types/node (process.stdin and process.stdout fit). */
export interface LspStreams { readonly input: AsyncIterable<Uint8Array | string>; readonly output: { write(chunk: Uint8Array | string): unknown } }
/** Runs the proxy on the given streams until the client exits. Spawns `findBinary() --lsp --stdio`. */
export function serveLsp(loaded: LoadedLanguage, streams?: LspStreams): Promise<void>

/** The server capabilities the proxy advertises: sync, hover, completion, definition, references, formatting and pull diagnostics; no code actions, rename or commands. */
export const CAPABILITIES: Readonly<Record<string, unknown>>

export interface LspPosition { readonly line: number; readonly character: number }
export interface LspTextEdit { readonly range: { readonly start: LspPosition; readonly end: LspPosition }; readonly newText: string }
/** Line-based edits that turn `before` into `after` (formatProgram's output); lines that do not change are not inside any edit. */
export function formatEdits(before: string, after: string): LspTextEdit[]
