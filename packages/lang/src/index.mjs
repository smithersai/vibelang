// vibelang-lang: the browser-safe core of the language kit (design 10.1). The scanner, parser, lowerer, position
// maps and diagnostic formatting live in vibelang-lang-syntax and are re-exported here unchanged.
export { canonicalJson, compileDefinition, defineLanguage, definitionJsonSchema, DefinitionError, validateDefinition } from "./definition.mjs"
export { codeOf, locateKeys } from "./locate.mjs"
export { sha256 } from "./sha256.mjs"
export { formatDiagnostic, lower, offsetAt, parse, positionAt, sortDiagnostics, toLowered, toSource } from "vibelang-lang-syntax"
export { composeSourceMaps, decodeMappings, encodeMappings, remapDiagnostic, sourceMap } from "./sourcemap.mjs"
export { satisfies, validateRegistryField } from "./registry.mjs"
export { declarationScopes } from "./bindings.mjs"
