// vibelang-lang-dag: the composition adapter (vibelang-lang-compose's Composition, read with vibelang-lang-dsl),
// file routing and the target-DAG pipeline that runs a file's packs stage by stage.
export type { Composition, FileBinding, HooksDefinition, LangDefinition, VirtualFile, KeywordDefinition, KeywordSlot, HookKind } from "./composition.ts"
export { compileComposition, CompositionError, DEFAULT_COMPOSITION, HOOK_KINDS, codesOf, depth, hooksOf, keywordsOf, loadComposition, packsOf, ruleSeverity, targetOf } from "./composition.ts"
export { Engine, loadPacks, type Projection, type Output, type ProjectedDiagnostic, type SeverityOverrides } from "./pipeline.ts"
export { globMatches, hasDirective, moduleKey, route } from "./route.ts"
