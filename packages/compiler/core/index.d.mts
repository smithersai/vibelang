import type ts from "typescript"

export interface ProjectContext { compilerOptions?: ts.CompilerOptions; configFileName?: string; projectCheck?: boolean }
export interface SourceEdit { start: number; end: number; text: string }
export interface PluginDiagnostic { start: number; length: number; message: string; code?: string | number }
export interface PluginStageInput {
  source: string
  originalPosition(position: number, atEnd?: boolean): number
}
export interface ProjectCheckInput {
  program: ts.Program
  typescript: typeof ts
  sources: ReadonlyMap<string, string>
  options: unknown
  sourcePath(fileName: string): string | undefined
  stageInput(fileName: string): PluginStageInput | undefined
}
export interface LanguagePlugin {
  name: string
  phase?: "syntax" | "validation"
  forms: string[]
  before?: string[]
  after?: string[]
  checkProject?(input: ProjectCheckInput): (PluginDiagnostic & {fileName: string})[]
  transform(input: ProjectContext & { fileName: string; source: string; typescript: typeof ts; options: unknown }): {
    edits: SourceEdit[]
    diagnostics?: PluginDiagnostic[]
  }
}
export interface ConfiguredPlugin { plugin: LanguagePlugin; options?: unknown }
export function definePlugin<T extends LanguagePlugin>(plugin: T): T
export function hasConfiguredPlugins(configPath: string | undefined): boolean
export function loadPlugins(configPath: string, observeConfig?: (path: string) => void): Promise<ConfiguredPlugin[]>
export function transformSource(fileName: string, source: string, plugins: ConfiguredPlugin[], context?: ProjectContext): {
  source: string
  diagnostics: (PluginDiagnostic & { plugin: string })[]
  originalPosition(position: number, atEnd?: boolean): number
  generatedPosition(position: number, atEnd?: boolean): number
  isEditableSpan(start: number, length: number): boolean
}
