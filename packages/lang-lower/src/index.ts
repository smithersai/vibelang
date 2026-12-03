// vibelang-lang-lower: the pack hook API and the lowering engine lang-mapper runs (host parser, splice
// rendering, span maps).
export type * from "./types.ts"
export { runStage, render, CodeEditCollision, CodeHookFailure, type Pack, type Directive, type Rendered, type StageOutput, type StageDiagnostic, type PreludeUses, type Range } from "./lower.ts"
export { appendSegment, composeSegments, encodeSegments, featureMask, virtualToOriginalSpan, virtualToOriginalPosition, FeatureAll, KindVerbatim, KindAtom, KindAlias, type Segment } from "./spanmap.ts"
export { scanTokens, findKeywords, mask, parse, hostTypeScript, wordsOf, isContextual, isIdentifier, isBlockBrace } from "./host.ts"
export { codecFor, type OffsetCodec } from "./encoding.ts"
