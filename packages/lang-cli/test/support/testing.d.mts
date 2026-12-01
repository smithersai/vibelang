// vibelang-lang-cli/testing: test helpers (design 10.2). Not for production code.
import type { Io } from "../../index.d.mts"
/** Absolute roots of the two shared fixture languages. Read-only. */
export function tweetFixture(): string
export function ethFixture(): string
/** Both, for tests and proofs that must cover two languages (D28). */
export function fixtures(): Readonly<Record<"tweet" | "eth", string>>
/**
 * Creates a temporary project (under the OS temp dir, realpath'd) whose `node_modules` holds a symlink per entry of
 * packages/lang-cli/node_modules. `from` copies a directory first; `files` writes path -> text. `runtime: "next"`
 * points its `vibelang-runtime` at the overlay that `install.sh --runtime-next` (or `--runtime`) builds;
 * `runtime: "published"` at the published 0.0.15 copy (without Test.recordService) that `install.sh --runtime` keeps.
 */
export function scratchProject(options?: { readonly from?: string; readonly files?: Readonly<Record<string, string>>; readonly runtime?: "shared" | "next" | "published" }): { readonly root: string; cleanup(): void }
/** An Io that captures output. */
export function captureIo(cwd: string, env?: Readonly<Record<string, string | undefined>>): Io & { readonly out: string[]; readonly err: string[] }
