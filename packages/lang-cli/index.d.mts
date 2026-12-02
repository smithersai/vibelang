// Types of vibelang-lang-cli (design 10.2). Later packages may add exports; they never change these signatures.
import type { Language, LanguageDefinition, Lowered, LowerOptions, Diagnostic, DeclarationIndex, Hooks, Program } from "vibelang-lang"

// ── loading ───────────────────────────────────────────────────────────────
export interface LoadedLanguage {
  readonly language: Language
  /** Directory of the language package (the nearest package.json at or above the definition; else the definition's directory). Absolute. */
  readonly root: string
  /** Absolute path of language.ts / .mjs / .json, or of generated/language.json. */
  readonly definitionPath: string
  readonly hooks?: Hooks
  /** Parsed package.json of `root`, when present. */
  readonly manifest?: Readonly<Record<string, unknown>>
}
/**
 * Resolution order: `definition` (a value, a path, or a file URL); `lang` (a path, or the `vibelang.name` of the
 * project or of a package in <cwd>/node_modules); the nearest package.json with `vibelang.definition`;
 * ./language.ts, ./language.mjs, ./language.json in cwd. `.ts` is imported with Node's type stripping.
 * A `{definition, hash}` JSON file (generated/language.json) is accepted. Rejects with LanguageLoadError (LK0401
 * also when the definition module's own imports, such as vibelang-lang, do not resolve).
 */
export function loadLanguage(options?: { readonly cwd?: string; readonly lang?: string; readonly definition?: LanguageDefinition | string | URL }): Promise<LoadedLanguage>
export class LanguageLoadError extends Error { readonly diagnostics: readonly Diagnostic[] }
/** Finds installed languages: the project itself and every package in <cwd>/node_modules with a `vibelang` field. */
export function installedLanguages(cwd: string): ReadonlyArray<{ readonly name: string; readonly root: string; readonly version: string }>
export function compilerInfo(): { readonly binary: string; readonly version: string }
/**
 * Lowers one file the way every command does: when `language.needsCode`, imports vibelang-lang-code (guarded;
 * LK0309 when absent), runs its `lowerAsync` with the hooks' loaders and the extensions' `prepare` results;
 * otherwise calls `lower`. Never rejects.
 */
export function lowerFile(loaded: LoadedLanguage, file: string, source: string, options?: Omit<LowerOptions, "plugins">): Promise<Lowered>

// ── check pipeline ────────────────────────────────────────────────────────
export function loweredPath(sourcePath: string): string                      // `${sourcePath}.vibe`
/** All `*<extension>` files under `root`, excluding node_modules, .vibelang, generated, dist and dot-directories. Sorted. */
export function sourceFiles(loaded: LoadedLanguage, root?: string): string[]

export interface CheckOptions {
  /** Absolute or root-relative source paths. Default: sourceFiles(loaded). */
  readonly files?: readonly string[]
  readonly strictRules?: boolean
  /** false: skip the compiler (kit diagnostics only). Default true. */
  readonly typecheck?: boolean
  readonly runtime?: string
  readonly noFiles?: boolean
  readonly extensions?: readonly Extension[]
  /** Additive: extensions whose `checks` (conformance LK0507, capability patterns LK0203) are run and folded into the sorted diagnostics and `ok`. `check` and `run` pass the loaded extensions. */
  readonly checks?: readonly Extension[]
  /** Absolute source path -> the file name diagnostics report for it (what checkVirtual passes). Default: the root-relative path. */
  readonly names?: Readonly<Record<string, string>>
}
export interface CheckResult {
  readonly ok: boolean                         // no error diagnostics
  readonly diagnostics: readonly Diagnostic[]  // sorted; kit + loader + remapped compiler, after suppression
  readonly declarations: ReadonlyArray<DeclarationIndex & { readonly file: string }>
  /** By absolute source path. */
  readonly lowered: Readonly<Record<string, Lowered>>
  readonly undecided: number
  /** Compiler diagnostics dropped: those at a kit diagnostic (7.3), and a repeat of one already reported at the same exact source position with the same code (one source token emitted twice). */
  readonly suppressed: number
  readonly timings: { readonly lowerMs: number; readonly compileMs: number }
}
/** Lowers, writes siblings and maps, runs ontology checks (checkOntology from vibelang-lang-ontology), compiles the invocation's files with the published compiler through compileProjectSync, remaps and suppresses (7.3). */
export function check(loaded: LoadedLanguage, options?: CheckOptions): Promise<CheckResult>
/**
 * Checks sources that are not on disk: writes them under <root>/.vibelang/tmp/<id>/<name>, checks them as one
 * invocation, removes the directory. Keys are file names ending in the language extension or `.vibe`.
 * Diagnostic `file` values are the given keys.
 */
export function checkVirtual(loaded: LoadedLanguage, sources: Readonly<Record<string, string>>, options?: Omit<CheckOptions, "files">): Promise<CheckResult>
/** Lowers and writes siblings and their maps only. Returns the written paths. */
export function materialize(loaded: LoadedLanguage, files?: readonly string[], options?: { readonly outDir?: string; readonly runtime?: string; readonly extensions?: readonly Extension[] }): Promise<{ readonly written: readonly string[]; readonly diagnostics: readonly Diagnostic[] }>
/**
 * Additive (package mcp): writes `<dir>/<name>` (default tsconfig.json), the project `check` and `run` compile: it
 * extends the language's tsconfig.json when there is one (else the kit's defaults), lists `files`, and has rootDir
 * at the language root. Returns its path.
 */
export function writeProjectConfig(loaded: LoadedLanguage, dir: string, files: readonly string[], name?: string): string

// ── run ───────────────────────────────────────────────────────────────────
export interface RunOptions {
  readonly file: string
  /** Values for RunDefinition.options and provideOptions flags. */
  readonly flags?: Readonly<Record<string, string | boolean | number>>
  /** Replaces the `provide(...)` layer: extra import lines and a VibeLang expression of type Layer. */
  readonly provide?: { readonly imports: readonly string[]; readonly layer: string }
  /** "inherit" (default) or "pipe" (capture stdout and stderr). */
  readonly stdio?: "inherit" | "pipe"
  /** Arguments passed to the program after a literal `--` (additive). */
  readonly args?: readonly string[]
  /** Additive: extensions whose `checks` gate the run like `check` (a drifted definition, LK0507, does not run). */
  readonly extensions?: readonly Extension[]
}
/** Where `run` writes the driver of a file: <root>/.vibelang/run/<file>.run.vibe (reconcile-1: exported for replay). */
export function driverPath(loaded: LoadedLanguage, file: string): string
/** Text of the generated driver module (7.4, 11.2). Pure. */
export function driverSource(loaded: LoadedLanguage, options: RunOptions): string
/** The argv `run` spawns: node, --enable-source-maps, --import <vibelang/register>, --import <frames-hook>, the driver (7.4). Pure given the resolved paths. */
export function runCommand(loaded: LoadedLanguage, driver: string): readonly string[]
/** Checks first (with options.extensions' checks; exit 1 with diagnostics on stderr when not ok), then runs the driver with the source-map chain (7.4). */
export function run(loaded: LoadedLanguage, options: RunOptions): Promise<{ readonly code: number; readonly stdout?: string; readonly stderr?: string }>

// ── registry (feature 13) ─────────────────────────────────────────────────
/**
 * Validates the `vibelang` field of the package.json at `loaded.root` (validateRegistryField) and that every
 * relative path it names exists, except `health` when it is generated/health.json (`health --write` writes that file).
 * Returns LK0508 diagnostics.
 */
export function checkRegistry(loaded: LoadedLanguage): readonly Diagnostic[]

// ── commands, generators, extensions ──────────────────────────────────────
export interface Io {
  readonly cwd: string
  readonly env: Readonly<Record<string, string | undefined>>
  stdout(text: string): void
  stderr(text: string): void
}
export function nodeIo(): Io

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

/**
 * Every kit command and flag of section 11.2, written by the foundation as static data (src/command-table.json),
 * whether or not the implementing package is installed. Usage text, the SKILL Commands section and LK0504 read
 * this table. An extension's Command must equal its row here (name, usage, flags); `main` refuses to start
 * otherwise, and each extension's own test asserts it.
 */
export const COMMAND_TABLE: readonly CommandSpec[]
/** The language's own commands as specs: `definition.cli.commands` (flags as boolean-or-string, `home` = the language name). */
export function languageCommands(language: Language): readonly CommandSpec[]
/** What other packages need from a CLI invocation; also built by tests. `commands` = COMMAND_TABLE + languageCommands. */
export interface KitContext { readonly commands: readonly CommandSpec[]; readonly bin: string; readonly extensions: readonly Extension[] }
/** Builds a KitContext without running `main` (bin = cli.bin ?? "vibe-lang"; extensions default to loadExtensions(loaded.root)). */
export function kitContext(loaded: LoadedLanguage, options?: { readonly bin?: string; readonly extensions?: readonly Extension[] }): Promise<KitContext>
export interface CommandContext {
  readonly io: Io
  readonly flags: Readonly<Record<string, string | number | boolean | readonly string[]>>
  readonly positionals: readonly string[]
  /** Arguments after a literal `--`. */
  readonly rest: readonly string[]
  /** Loads (and caches) the language chosen by --lang / options / cwd. */
  load(): Promise<LoadedLanguage>
  /** The same load without printing a load failure (reconcile-1, additive): `explain` of a code that is not LK, EK or TS. */
  quiet?(): Promise<LoadedLanguage>
  readonly extensions: readonly Extension[]
  /** COMMAND_TABLE plus the language's own commands. The same list whichever extensions are installed. */
  readonly commands: readonly CommandSpec[]
  /** The bin name to print in usage ("vibe-lang", or the language's own bin). */
  readonly bin: string
}
export interface Command extends CommandSpec { run(context: CommandContext): Promise<number> }

export interface GeneratedFile { readonly path: string /* relative to LoadedLanguage.root, forward slashes */; readonly content: string | Uint8Array }
export interface GeneratorContext {
  readonly loaded: LoadedLanguage; readonly io: Io; readonly commands: readonly CommandSpec[]; readonly bin: string; readonly extensions: readonly Extension[]
  /** Files produced by the generators that ran earlier in this same build (in memory; not read from disk). */
  readonly files: readonly GeneratedFile[]
}
/**
 * A generator is a pure function of the definition, the language's sources (examples/, src/) and `context.files`.
 * It must not read `generated/` or any other generator's output from disk, and must not call `build` or `health`.
 */
export interface Generator { readonly id: string; readonly summary: string; generate(context: GeneratorContext): Promise<readonly GeneratedFile[]> }

/**
 * `file` is the name the lowering reports (relative to the language root, or the name given to checkVirtual);
 * `program` is parsed once and shared with the lowering; `noFiles` is CheckOptions.noFiles (reconcile-1, additive).
 */
export interface PrepareInput { readonly loaded: LoadedLanguage; readonly file: string; readonly source: string; readonly program: Program; readonly noFiles?: boolean }
/** One step of `vibe-lang test` contributed by an extension (replayed examples, section 13.4). */
export interface TestStepResult { readonly id: string; readonly ok: boolean; /** Shown on failure: a diff or a message. */ readonly detail?: string }
export interface Extension {
  readonly id: string
  readonly commands?: readonly Command[]
  readonly generators?: readonly Generator[]
  /** Extra steps run by `vibe-lang test` after the goldens. `update` is true under `--update`. */
  tests?(input: { readonly loaded: LoadedLanguage; readonly io: Io; readonly update: boolean; readonly live: boolean }): Promise<readonly TestStepResult[]>
  /** Called for each file before lowering (loaders). The results are merged into LowerOptions. */
  prepare?(input: PrepareInput): Promise<Partial<LowerOptions> & { readonly diagnostics?: readonly Diagnostic[] }>
  /** Extra diagnostics for an invocation (capability patterns, conformance). */
  checks?(input: { readonly loaded: LoadedLanguage; readonly result: CheckResult }): Promise<readonly Diagnostic[]>
}

/** The specifiers `main` tries to import when `options.extensions` is not given; a missing module is skipped. */
export const EXTENSION_MODULES: readonly string[]
/** Command name -> npm package that provides it, derived from COMMAND_TABLE, for the "install <package>" hint (exit 2). */
export const COMMAND_HOME: Readonly<Record<string, string>>
/** Imports every resolvable extension, first from <cwd>/node_modules, then from this package's own node_modules. */
export function loadExtensions(cwd: string): Promise<readonly Extension[]>

export interface MainOptions {
  /** Bin name for usage text. Default "vibe-lang". */
  readonly name?: string
  readonly definition?: LanguageDefinition | string | URL
  /** When given, replaces loadExtensions (tests pass exactly what they need). */
  readonly extensions?: readonly Extension[]
  /** The language's own domain commands (draft, publish-due, ...). Each must be declared in `definition.cli.commands`. */
  readonly commands?: readonly Command[]
}
/** Returns the exit code. Never calls process.exit. Global flags: --lang <path|name>, --help, --version. */
export function main(argv: readonly string[], io?: Partial<Io>, options?: MainOptions): Promise<number>
export function parseArgs(spec: CommandSpec, argv: readonly string[]): { readonly flags: Readonly<Record<string, string | number | boolean | readonly string[]>>; readonly positionals: readonly string[]; readonly rest: readonly string[] } | { readonly error: string }

/**
 * Runs the generators in this fixed order: `language`; every extension generator in EXTENSION_MODULES order;
 * `registry-field` last, with `context.files` holding everything produced before it. write=false produces the
 * same files in memory, compares them with disk and returns the stale paths (LK0402); `generated` holds every file
 * produced, with its content, in production order (health uses it to name the first differing line). `context.files` is ignored
 * on input (build fills it). Because no generator reads generated output from disk, `build` then `build --check`
 * is clean on any tree.
 */
export function build(context: Omit<GeneratorContext, "files">, options: { readonly write: boolean }): Promise<{ readonly files: readonly string[]; readonly stale: readonly string[]; readonly generated: readonly GeneratedFile[] }>
/** "Generated by vibe-lang build from <definition file> (<hash 12>). Do not edit." */
export function generatedNotice(loaded: LoadedLanguage): string
