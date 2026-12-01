// vibelang-lang-editor/lsp (design 10.6), implemented by package lsp.
import type { LoadedLanguage } from "vibelang-lang-cli"
/** Runs the proxy on the given streams until the client exits. Spawns `findBinary() --lsp --stdio`. */
/** The parts of a Node stream the proxy uses, written structurally so this file needs no @types/node (process.stdin and process.stdout fit). */
export interface LspStreams { readonly input: AsyncIterable<Uint8Array | string>; readonly output: { write(chunk: Uint8Array | string): unknown } }
export function serveLsp(loaded: LoadedLanguage, streams?: LspStreams): Promise<void>
