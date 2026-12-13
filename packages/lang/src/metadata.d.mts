import type { Language, RegistryField } from "../index.mjs"

export interface FlagSpec { readonly name: string; readonly type: "boolean" | "string" | "number" | "strings"; readonly summary: string; readonly placeholder?: string }
export interface CommandSpec {
  readonly name: string
  readonly summary: string
  /** Without the bin name: "check [files...] [--json | --terse] [--strict-rules]". */
  readonly usage: string
  readonly flags: readonly FlagSpec[]
  /** Default true. false for commands that work without a language (schema, explain LK codes, skills get). */
  readonly needsLanguage?: boolean
  /** npm package that implements the command ("vibelang-lang-cli", "vibelang-lang-agent", ...). */
  readonly home?: string
}

export function languageCommands(language: Language): readonly CommandSpec[]
export function splitArgs(argv: readonly string[]): {
  readonly lang?: string
  readonly help: boolean
  readonly version: boolean
  readonly command?: string
  readonly args: readonly string[]
}
export function parseArgs(spec: CommandSpec, argv: readonly string[]): { readonly flags: Readonly<Record<string, string | number | boolean | readonly string[]>>; readonly positionals: readonly string[]; readonly rest: readonly string[] } | { readonly error: string }
export function parseCommand(spec: CommandSpec, argv: readonly string[], language?: Language): ReturnType<typeof parseArgs>
export function registryField(language: Language, options: {
  readonly definition: string
  readonly compiler: string
  readonly files: readonly { readonly path: string }[]
  readonly bin: string
  readonly mcp: boolean
  readonly old?: Partial<RegistryField>
}): RegistryField
export function unavailableImport(source: string, supplied: (specifier: string) => boolean): string | undefined
export function invalidVirtualName(names: readonly string[], extension: string): string | undefined
