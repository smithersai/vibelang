import type ts from "typescript"

/** Project-level compiler settings supplied to language plugins during transform. */
export interface ProjectContext {
  compilerOptions?: ts.CompilerOptions
  configFileName?: string
  projectCheck?: boolean
}

/** A single half-open UTF-16 replacement `[start, end)` against the plugin's input source. */
export interface SourceEdit {
  start: number
  end: number
  text: string
}

/** A diagnostic anchored at a UTF-16 range `[start, start + length)` in the plugin's input source. */
export interface PluginDiagnostic {
  start: number
  length: number
  message: string
  code?: string | number
}

/** The exact text a plugin saw during transform together with a mapper back to authored coordinates. */
export interface PluginStageInput {
  source: string
  originalPosition(position: number, atEnd?: boolean): number
}

/** Inputs provided to a plugin's whole-project `checkProject` hook before emission. */
export interface ProjectCheckInput {
  program: ts.Program
  typescript: typeof ts
  sources: ReadonlyMap<string, string>
  options: unknown
  sourcePath(fileName: string): string | undefined
  stageInput(fileName: string): PluginStageInput | undefined
}

/** Contract implemented by a VibeLang project-selected language plugin. */
export interface LanguagePlugin {
  name: string
  phase?: "syntax" | "validation"
  forms: string[]
  /** Markdown for each keyword an author types, or a function that returns it for the project's
   *  options. The editor completes these keywords, and shows the text on hover where one of the
   *  plugin's edits replaces the source from the keyword or from modifiers such as `export`. */
  keywords?: Record<string, string> | ((options: unknown) => Record<string, string>)
  before?: string[]
  after?: string[]
  checkProject?(input: ProjectCheckInput): (PluginDiagnostic & { fileName: string })[]
  transform(input: ProjectContext & { fileName: string; source: string; typescript: typeof ts; options: unknown }): {
    edits: SourceEdit[]
    diagnostics?: PluginDiagnostic[]
  }
}

/** A loaded plugin paired with any per-project options from `vibe.config.json`. */
export interface ConfiguredPlugin {
  plugin: LanguagePlugin
  options?: unknown
}

/** Result of applying an ordered plugin pipeline to a single source file. */
export interface TransformResult {
  source: string
  readonly hasEdits: boolean
  diagnostics: (PluginDiagnostic & { plugin: string })[]
  originalPosition(position: number, atEnd?: boolean): number
  generatedPosition(position: number, atEnd?: boolean): number
  isEditableSpan(start: number, length: number): boolean
  /** The start of the authored range that a plugin replaced or deleted at `position`, if any. */
  replacedFrom(position: number): number | undefined
}

/** Validate and return a VibeLang language plugin definition. */
export function definePlugin<T extends LanguagePlugin>(plugin: T): T

/** Return whether `configPath` (or any preset it extends) enables at least one plugin. */
export function hasConfiguredPlugins(configPath: string | undefined, observeConfig?: (path: string) => void): boolean

/** Load, validate, check for syntax form conflicts, and topologically order plugins from `configPath`. */
export function loadPlugins(configPath: string, observeConfig?: (path: string) => void): Promise<ConfiguredPlugin[]>

/** Apply an ordered list of plugins to `source` and return the projected TypeScript with coordinate mappers. */
export function transformSource(
  fileName: string,
  source: string,
  plugins: ConfiguredPlugin[],
  context?: ProjectContext
): TransformResult
