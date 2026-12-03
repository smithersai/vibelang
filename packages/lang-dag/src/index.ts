// vibelang-lang-dag: the composition adapter (Composition, until vibelang-lang-dsl lands), file routing and
// the target-DAG pipeline that runs a file's packs stage by stage.
export type { Composition, ComposedLanguage, FileBinding, VirtualBinding, KeywordDefinition, KeywordSlot, RuleDefinition, Bridge } from "./composition.ts"
export { loadComposition, normalize, packsOf, depth, CompositionError } from "./composition.ts"
export { Engine, loadPacks, type Projection, type Output, type ProjectedDiagnostic, type SeverityOverrides } from "./pipeline.ts"
export { globMatches, hasDirective, moduleKey, route } from "./route.ts"
